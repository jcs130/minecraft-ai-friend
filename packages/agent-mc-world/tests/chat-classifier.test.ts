import { describe, expect, it, vi } from 'vitest';
import { buildChatAdvisory, classifyPublicChat, PublicChatFloorTracker } from '../core/chat-classifier.ts';
import { MINECRAFT_DEFAULTS } from '../core/config.ts';
import { MinecraftWorld } from '../core/world.ts';
import type { DecisionPort } from '../src/contracts/decision.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { methodHarness } from './method-harness.ts';

describe('PublicChatFloorTracker & 3-tier soft advisory', () => {
  it('opens active floor only on confirmed exchanges or System-2 override, caps ambient piggyback flood, and breaks floor on transfer', () => {
    const tracker = new PublicChatFloorTracker();
    const base = 1_700_000_000_000;
    const distantBusy = { distanceBlocks: 85, speakerLookingAtMe: false, otherPlayersNearSpeaker: 0, onlineOtherPlayers: 5 };

    // Cold-start distant unmentioned message -> fast-path ambient (no System-1 call needed)
    expect(tracker.evaluateCandidate({ speaker: 'Alice', heuristicAddress: 'none', spatial: distantBusy, now: base }))
      .toMatchObject({ admit: false, reason: 'unmentioned_ambient' });

    // Rolling 60s ambient piggyback anti-flood budget (6/min allowed, 7th degraded to archive_only)
    for (let i = 0; i < 6; i++) {
      expect(tracker.consumeAmbientPiggybackBudget(base + i * 1000)).toBe(true);
    }
    expect(tracker.consumeAmbientPiggybackBudget(base + 7000)).toBe(false);
    // After 61s window rolls over -> allowed again
    expect(tracker.consumeAmbientPiggybackBudget(base + 62_000)).toBe(true);

    // 3rd-person mention classified as ignore -> must NOT open active floor!
    tracker.recordPlayerPublic('erwt', '可米魔了', base + 70_000);
    tracker.recordClassification('erwt', { route: 'ignore', advisoryKind: 'mention_gossip' }, base + 70_100);
    expect(tracker.evaluateCandidate({ speaker: 'erwt', heuristicAddress: 'none', spatial: distantBusy, now: base + 75_000 }))
      .toMatchObject({ admit: false, reason: 'unmentioned_ambient' });

    // Confirmed Turn 1 mention opens active dialogue floor for LittleFish
    tracker.recordPlayerPublic('LittleFish', '可米你在哪呀', base + 80_000);
    tracker.recordClassification('LittleFish', { route: 'reply_public', advisoryKind: 'direct_or_followup' }, base + 80_200);

    // Bot replies publicly (recorded outbound + echoed 1s later -> deduped to 1 turn!)
    tracker.recordBotPublic('我在北边海滩找村子呢，你要过来吗？', base + 84_000);
    tracker.recordBotPublic('我在北边海滩找村子呢，你要过来吗？', base + 85_000);

    // Distant unmentioned Turn 2 from LittleFish -> ADMITTED as active_conversation!
    const eval2 = tracker.evaluateCandidate({ speaker: 'LittleFish', heuristicAddress: 'none', spatial: distantBusy, now: base + 96_000 });
    expect(eval2.admit).toBe(true);
    expect(eval2.reason).toBe('active_conversation');
    expect(eval2.activeDialogue).toMatchObject({ active: true, turns: 1, lastMyReplySecAgo: 12 });

    // Transcript contains both LittleFish's Turn 1 and CorMy's deduped reply
    const snap1 = tracker.snapshotTranscript('LittleFish', base + 96_000);
    expect(snap1.recentTranscript).toEqual([
      '[26秒前] erwt: 可米魔了',
      '[16秒前] LittleFish: 可米你在哪呀',
      '[12秒前] 我: 我在北边海滩找村子呢，你要过来吗？',
    ]);
    expect(snap1.thirdPartySpeakers).toEqual(['erwt']);

    // LittleFish replies to another player -> closes LittleFish's active floor immediately
    tracker.recordClassification('LittleFish', { route: 'ignore', repliedToOtherPlayer: true, advisoryKind: 'reply_to_other' }, base + 102_000);
    expect(tracker.evaluateCandidate({ speaker: 'LittleFish', heuristicAddress: 'none', spatial: distantBusy, now: base + 165_000 }))
      .toMatchObject({ admit: false, reason: 'unmentioned_ambient' });

    // System-2 override promotion: borderline advisory followed by bot public reply opens active floor for Bob!
    tracker.recordPlayerPublic('Bob', '缺种子吗', base + 170_000);
    tracker.recordClassification('Bob', { route: 'ignore', advisoryKind: 'borderline' }, base + 170_100);
    tracker.recordBotPublic('有点缺呀，你有多的吗？', base + 175_000);
    expect(tracker.evaluateCandidate({ speaker: 'Bob', heuristicAddress: 'none', spatial: distantBusy, now: base + 185_000 }))
      .toMatchObject({ admit: true, reason: 'active_conversation' });
  });

  it('produces clear 3-tier soft advisory suffixes without raw probabilities or system jargon', () => {
    expect(buildChatAdvisory({ route: 'action_request' })).toMatchObject({
      deliveryTier: 'wake',
      advisoryKind: 'action_request',
      adviceSuffix: '（提示：似乎在请你执行游戏动作）',
    });
    expect(buildChatAdvisory({ route: 'ignore', triggerReason: 'explicit_mention' })).toMatchObject({
      deliveryTier: 'piggyback_advisory',
      advisoryKind: 'mention_gossip',
    });
    expect(buildChatAdvisory({ route: 'ignore', respondProbability: 0.48 })).toMatchObject({
      deliveryTier: 'piggyback_advisory',
      advisoryKind: 'borderline',
    });
    expect(buildChatAdvisory({ route: 'ignore', respondProbability: 0.12, allowAmbientPiggyback: true })).toMatchObject({
      deliveryTier: 'piggyback_advisory',
      advisoryKind: 'ambient',
      adviceSuffix: '（旁听｜建议不回公屏）',
    });
    expect(buildChatAdvisory({ route: 'ignore', respondProbability: 0.12, allowAmbientPiggyback: false })).toMatchObject({
      deliveryTier: 'archive_only',
      advisoryKind: 'ambient',
      adviceSuffix: '',
    });
  });
});

describe('System-1 Decisions Chat Classifier', () => {
  it('uses summed response probability (reply+action) and classifies borderline vs 3rd-party replies cleanly', async () => {
    const request = vi.fn<DecisionPort['request']>();
    const decisions: DecisionPort = { request };

    // 1) Split probability mass across reply_public (0.42) + action_request (0.54) = 0.96 -> wake action_request
    request.mockResolvedValueOnce({
      answers: { chat_route: { choice: 'action_request', confidence: 0.54, probabilities: { ignore: 0.04, reply_public: 0.42, action_request: 0.54 } } },
    });
    const split = await classifyPublicChat(decisions, {
      selfNames: ['可米', 'ag_cormy'],
      recentTranscript: ['[2秒前] erwt: 可米在吗'],
      speaker: 'erwt',
      text: '帮我把门口那艘船开过来一下',
      distanceBlocks: 28,
      heuristicAddress: 'none',
      triggerReason: 'active_conversation',
      thirdPartySpeakers: [],
    });
    expect(split).toMatchObject({ route: 'action_request', deliveryTier: 'wake', advisoryKind: 'action_request', source: 'system1' });
    expect(Object.keys(request.mock.calls[0]![0].questions)).toEqual(['chat_route']);

    // 2) Third-party player spoke recently -> attaches replying_to_other_player and downgrades to piggyback_advisory (reply_to_other)
    request.mockResolvedValueOnce({
      answers: {
        chat_route: { choice: 'reply_public', confidence: 0.65, probabilities: { ignore: 0.35, reply_public: 0.50, action_request: 0.15 } },
        replying_to_other_player: { choice: 'yes', confidence: 0.84, probabilities: { yes: 0.84, no: 0.16 } },
      },
    });
    const toOther = await classifyPublicChat(decisions, {
      selfNames: ['可米', 'ag_cormy'],
      recentTranscript: [
        '[20秒前] LittleFish: 可米你在海边吗',
        '[15秒前] 我: 对呀在北边海边',
        '[4秒前] erwt: 喂我掉了半组圆石你帮我捡一下',
      ],
      speaker: 'LittleFish',
      text: '捡到了，丢你脚下了',
      distanceBlocks: 80,
      heuristicAddress: 'none',
      triggerReason: 'active_conversation',
      lastThirdPartyMessage: { speaker: 'erwt', secAgo: 4, text: '喂我掉了半组圆石你帮我捡一下' },
    });
    expect(Object.keys(request.mock.calls[1]![0].questions)).toEqual(['chat_route', 'replying_to_other_player']);
    expect(toOther).toMatchObject({ route: 'ignore', deliveryTier: 'piggyback_advisory', advisoryKind: 'reply_to_other', repliedToOtherPlayer: true });

    // 3) Borderline summed probability (0.30 + 0.22 = 0.52) -> piggyback_advisory (borderline) so System 2 can decide!
    request.mockResolvedValueOnce({
      answers: { chat_route: { choice: 'reply_public', confidence: 0.30, probabilities: { ignore: 0.48, reply_public: 0.30, action_request: 0.22 } } },
    });
    const borderline = await classifyPublicChat(decisions, {
      selfNames: ['可米', 'ag_cormy'],
      recentTranscript: [],
      speaker: 'QFjian',
      text: '缺种子吗',
      distanceBlocks: null,
      heuristicAddress: 'none',
    });
    expect(borderline).toMatchObject({ route: 'ignore', deliveryTier: 'piggyback_advisory', advisoryKind: 'borderline', source: 'system1' });

    // 4) Graceful fallback on timeout / error
    request.mockRejectedValueOnce(new Error('timeout'));
    const fb = await classifyPublicChat(decisions, {
      selfNames: ['可米', 'ag_cormy'],
      recentTranscript: [],
      speaker: 'LittleFish0510',
      text: '可米你在哪',
      distanceBlocks: null,
      heuristicAddress: 'self',
    });
    expect(fb).toMatchObject({ route: 'reply_public', deliveryTier: 'wake', source: 'fallback' });
  });

  it('routes 3-tier soft advisories in MinecraftWorld: wake for confirmed multi-turn, piggyback with advice for gossip/borderline/ambient, and System-2 override', async () => {
    const r = methodHarness('1.21.1', () => new MinecraftWorld({ cfg: structuredClone(MINECRAFT_DEFAULTS) }));
    try {
      const world = r.world as any;
      world.bridge.connectionState = { ready: true, phase: 'ready', protocolState: 'play' };
      const request = vi.fn<DecisionPort['request']>();
      Object.assign(r.host, { decisions: { request } });
      r.bot.entity.position.set(0, 64, 0);
      Object.assign(r.bot, {
        username: 'ag_cormy',
        entities: {
          1: { type: 'player', username: 'NearFriend', isValid: true, position: { x: 0, y: 64, z: 4 }, yaw: 0 }, // facing -Z toward bot at z=0!
        },
        players: {
          ag_cormy: { username: 'ag_cormy', uuid: 'u-self' },
          LittleFish: { username: 'LittleFish', uuid: 'u-fish' },
          erwt: { username: 'erwt', uuid: 'u-erwt' },
          NearFriend: { username: 'NearFriend', uuid: 'u-near' },
        },
        chat: vi.fn(),
      });
      world.hookMessageEvents(r.bot);

      const mcPolicy = world.tools().find((t: any) => t.name === 'mc_policy')!;
      const mcChat = world.tools().find((t: any) => t.name === 'mc_chat')!;
      await mcPolicy.handler({ chatListen: 'mentioned' }, { role: 'test', log: r.host.log });

      // 1) 3rd-person gossip mention ("erwt: @ag_cormy 魔了") -> piggyback_advisory (enters context silently, NO wakeup, NO active floor!)
      request.mockResolvedValueOnce({
        answers: { chat_route: { choice: 'ignore', confidence: 0.85, probabilities: { ignore: 0.90, reply_public: 0.08, action_request: 0.02 } } },
      });
      const idxGossip1 = r.host.events.length;
      r.bot.emit('chat', 'erwt', '@ag_cormy 魔了', '', { toString: () => '<erwt> @ag_cormy 魔了' });
      await new Promise(res => setTimeout(res, 25));
      expect(r.host.pushOpts[idxGossip1]).toMatchObject({ trigger: 'piggyback' });
      expect(r.host.events[idxGossip1]?.text).toContain('旁听参考：提到了你但更像第三人称议论');

      // Follow-up distant ambient line from erwt -> 0ms fast-path WITHOUT calling decisions, piggybacked with compact ambient tag
      const callsBefore = request.mock.calls.length;
      const idxGossip2 = r.host.events.length;
      r.bot.emit('chat', 'erwt', '哈哈好搞笑', '', { toString: () => '<erwt> 哈哈好搞笑' });
      await new Promise(res => setTimeout(res, 25));
      expect(request.mock.calls.length).toBe(callsBefore);
      expect(r.host.pushOpts[idxGossip2]).toMatchObject({ trigger: 'piggyback' });
      expect(r.host.events[idxGossip2]?.text).toContain('（旁听｜建议不回公屏）');

      // 2) Turn 1 from distant LittleFish calling name -> Tier 1 WAKE
      request.mockResolvedValueOnce({
        answers: { chat_route: { choice: 'reply_public', confidence: 0.95, probabilities: { ignore: 0.03, reply_public: 0.94, action_request: 0.03 } } },
      });
      const idxTurn1 = r.host.events.length;
      r.bot.emit('chat', 'LittleFish', '@ag_cormy 你在哪呀', '', { toString: () => '<LittleFish> @ag_cormy 你在哪呀' });
      await new Promise(res => setTimeout(res, 25));
      expect(r.host.pushOpts[idxTurn1]?.deliver).not.toBe(false);
      expect(r.host.pushOpts[idxTurn1]?.trigger).toBe('flush');
      expect(r.host.events[idxTurn1]?.meta?.address).toBe('self');

      // CorMy replies publicly via mc_chat -> automatically recorded into floor transcript!
      const replyRes = await mcChat.handler({ text: '我在北边海滩上找村子呢，你要过来吗？' }, { role: 'test', log: r.host.log, callId: 'c1' });
      expect(replyRes.failed).not.toBe(true);

      // 3) Turn 2 from distant LittleFish WITHOUT repeating bot's name -> Tier 1 WAKE (active_conversation)
      request.mockResolvedValueOnce({
        answers: {
          chat_route: { choice: 'action_request', confidence: 0.92, probabilities: { ignore: 0.04, reply_public: 0.35, action_request: 0.61 } },
          replying_to_other_player: { choice: 'no', confidence: 0.95, probabilities: { yes: 0.05, no: 0.95 } },
        },
      });
      const idxTurn2 = r.host.events.length;
      r.bot.emit('chat', 'LittleFish', '好呀，坐标发我一下', '', { toString: () => '<LittleFish> 好呀，坐标发我一下' });
      await new Promise(res => setTimeout(res, 25));
      expect(r.host.pushOpts[idxTurn2]?.deliver).not.toBe(false);
      expect(r.host.pushOpts[idxTurn2]?.trigger).toBe('flush');
      expect(r.host.events[idxTurn2]?.meta?.address).toBe('self');
      expect(r.host.events[idxTurn2]?.text).toContain('（提示：似乎在请你执行游戏动作）');
      const turn2Req = request.mock.calls[request.mock.calls.length - 1]![0].state as any;
      expect(turn2Req.activeDialogueWithSpeaker.active).toBe(true);
      expect(turn2Req.recentTranscript.some((l: string) => l.includes('我: 我在北边海滩上找村子呢'))).toBe(true);

      // 4) Borderline message from NearFriend (pResp = 0.48) right after bot_just_spoke -> wakes via debounce (not flush) with neutral advisory so System 2 decides without 60s freeze
      request.mockResolvedValueOnce({
        answers: {
          chat_route: { choice: 'reply_public', confidence: 0.48, probabilities: { ignore: 0.52, reply_public: 0.38, action_request: 0.10 } },
          replying_to_other_player: { choice: 'no', confidence: 0.96, probabilities: { yes: 0.04, no: 0.96 } },
        },
      });
      const idxNear = r.host.events.length;
      r.bot.emit('chat', 'NearFriend', '缺种子吗', '', { toString: () => '<NearFriend> 缺种子吗' });
      await new Promise(res => setTimeout(res, 25));
      expect(r.host.pushOpts[idxNear]).toMatchObject({ trigger: 'debounce' });
      expect(r.host.events[idxNear]?.text).toContain('旁听参考：不确定是否在找你');
      const nearReq = request.mock.calls[request.mock.calls.length - 1]![0].state as any;
      expect(nearReq.spatial).toMatchObject({ distanceBlocks: 4, speakerLookingAtMe: true, otherPlayersNearSpeaker: 0, onlineOtherPlayers: 3 });

      // 5) Rapid split messages from erwt ("@ag_cormy" then immediately "帮我开船" before first resolves)
      let resolveFirst!: (v: any) => void;
      request.mockImplementationOnce(() => new Promise(res => { resolveFirst = res; }));
      request.mockResolvedValueOnce({
        answers: {
          chat_route: { choice: 'action_request', confidence: 0.95, probabilities: { ignore: 0.03, reply_public: 0.12, action_request: 0.85 } },
          replying_to_other_player: { choice: 'no', confidence: 0.95, probabilities: { yes: 0.05, no: 0.95 } },
        },
      });
      const idxBurst1 = r.host.events.length;
      r.bot.emit('chat', 'erwt', '@ag_cormy', '', { toString: () => '<erwt> @ag_cormy' });
      r.bot.emit('chat', 'erwt', '帮我开船', '', { toString: () => '<erwt> 帮我开船' });
      await new Promise(res => setTimeout(res, 15));
      resolveFirst({ answers: { chat_route: { choice: 'reply_public', confidence: 0.9, probabilities: { ignore: 0.05, reply_public: 0.90, action_request: 0.05 } } } });
      await new Promise(res => setTimeout(res, 30));
      expect(r.host.pushOpts[idxBurst1]?.deliver).not.toBe(false);
      expect(r.host.pushOpts[idxBurst1 + 1]?.deliver).not.toBe(false);
      expect(r.host.events[idxBurst1 + 1]?.meta?.chatClassifier).toMatchObject({ route: 'action_request', deliveryTier: 'wake', triggerReason: 'active_conversation' });
    } finally {
      r.close();
    }
  });
});

it('times out even a port ignoring cancellation and keeps chat text out of instructions', async () => {
  const request = vi.fn<DecisionPort['request']>(() => new Promise(() => {}));
  const result = await classifyPublicChat({ request }, {
    selfNames: ['Alex'], speaker: 'Kai', text: 'player-payload', heuristicAddress: 'self', distanceBlocks: 2,
  }, { timeoutMs: 15 });
  expect(result).toMatchObject({ source: 'fallback', route: 'reply_public' });
  expect(request.mock.calls[0]![1]!.signal!.aborted).toBe(true);
  expect(JSON.stringify(request.mock.calls[0]![0].questions)).not.toMatch(/可米|player-payload/);
});

it('discards delayed chat classification after an actual world change of the same dimension type', async () => {
  const r = methodHarness('1.21.11');
  const world = r.world as any;
  const bot = r.bot as any;
  const detach = installWorldIdentity(bot);
  try {
    bot._client.emit('login', { worldState: { name: 'minecraft:overworld' } });
    let finish!: (answer: { answers: { chat_route: string } }) => void;
    const request = vi.fn(() => new Promise<{ answers: { chat_route: string } }>(resolve => { finish = resolve; }));
    Object.assign(r.host, { decisions: { request } });
    await world.tools().find((t: any) => t.name === 'mc_policy').handler({ chatListen: 'mentioned' }, { role: 'test', log: r.host.log });
    const emit = vi.fn();
    world.enqueueContextualPublicChat(bot, 'Alex', '过来', 'self', emit);
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
    bot._client.emit('respawn', { worldState: { name: 'minecraft:world_new' } });
    finish({ answers: { chat_route: 'reply_public' } });
    await world.chatClassifierQueue;
    expect(emit).not.toHaveBeenCalled();
  } finally { detach(); r.close(); }
});
