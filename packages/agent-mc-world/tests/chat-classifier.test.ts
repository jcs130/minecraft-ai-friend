import { describe, expect, it, vi } from 'vitest';
import { classifyPublicChat, PublicChatFloorTracker } from '../core/chat-classifier.ts';
import { MINECRAFT_DEFAULTS } from '../core/config.ts';
import { MinecraftWorld } from '../core/world.ts';
import type { DecisionPort } from '../src/contracts/decision.ts';
import { methodHarness } from './method-harness.ts';

describe('PublicChatFloorTracker', () => {
  it('opens active floor only on confirmed exchanges, tracks bot replies with dedup, and breaks floor on transfer/other-reply', () => {
    const tracker = new PublicChatFloorTracker();
    const base = 1_700_000_000_000;
    const distantBusy = { distanceBlocks: 85, speakerLookingAtMe: false, otherPlayersNearSpeaker: 0, onlineOtherPlayers: 5 };

    // Cold-start distant unmentioned message -> fast reject (0ms)
    expect(tracker.evaluateCandidate({ speaker: 'Alice', heuristicAddress: 'none', spatial: distantBusy, now: base }))
      .toMatchObject({ admit: false, reason: 'unmentioned_ambient' });

    // 3rd-person mention classified as ignore -> must NOT open active floor!
    tracker.recordPlayerPublic('erwt', '可米魔了', base + 1000);
    tracker.recordClassification('erwt', { route: 'ignore' }, base + 1100);
    expect(tracker.evaluateCandidate({ speaker: 'erwt', heuristicAddress: 'none', spatial: distantBusy, now: base + 5000 }))
      .toMatchObject({ admit: false, reason: 'unmentioned_ambient' });

    // Confirmed Turn 1 mention opens active dialogue floor for LittleFish
    tracker.recordPlayerPublic('LittleFish', '可米你在哪呀', base + 10_000);
    tracker.recordClassification('LittleFish', { route: 'reply_public' }, base + 10_200);

    // Bot replies publicly (recorded outbound + echoed 1s later -> deduped to 1 turn!)
    tracker.recordBotPublic('我在北边海滩找村子呢，你要过来吗？', base + 14_000);
    tracker.recordBotPublic('我在北边海滩找村子呢，你要过来吗？', base + 15_000);

    // Distant unmentioned Turn 2 from LittleFish -> ADMITTED as active_conversation!
    const eval2 = tracker.evaluateCandidate({ speaker: 'LittleFish', heuristicAddress: 'none', spatial: distantBusy, now: base + 26_000 });
    expect(eval2.admit).toBe(true);
    expect(eval2.reason).toBe('active_conversation');
    expect(eval2.activeDialogue).toMatchObject({ active: true, turns: 1, lastMyReplySecAgo: 12 });

    // Transcript contains both LittleFish's Turn 1 and CorMy's deduped reply, with 0 third parties
    const snap1 = tracker.snapshotTranscript('LittleFish', base + 26_000);
    expect(snap1.recentTranscript).toEqual([
      '[25秒前] erwt: 可米魔了',
      '[16秒前] LittleFish: 可米你在哪呀',
      '[12秒前] 可米(我): 我在北边海滩找村子呢，你要过来吗？',
    ]);
    expect(snap1.thirdPartySpeakers).toEqual(['erwt']);

    // Stranger within 60s of bot public utterance -> admitted as bot_just_spoke
    const evalStranger = tracker.evaluateCandidate({ speaker: 'QFjian', heuristicAddress: 'none', spatial: distantBusy, now: base + 30_000 });
    expect(evalStranger).toMatchObject({ admit: true, reason: 'bot_just_spoke' });

    // LittleFish replies to another player -> closes LittleFish's active floor immediately
    tracker.recordClassification('LittleFish', { route: 'ignore', repliedToOtherPlayer: true }, base + 32_000);
    const evalAfterSwitch = tracker.evaluateCandidate({ speaker: 'LittleFish', heuristicAddress: 'none', spatial: distantBusy, now: base + 95_000 });
    expect(evalAfterSwitch).toMatchObject({ admit: false, reason: 'unmentioned_ambient' });

    // Solo other player on server -> admitted as solo_other_player
    const solo = { distanceBlocks: 60, speakerLookingAtMe: false, otherPlayersNearSpeaker: 0, onlineOtherPlayers: 1 };
    expect(tracker.evaluateCandidate({ speaker: 'LittleFish', heuristicAddress: 'none', spatial: solo, now: base + 100_000 }))
      .toMatchObject({ admit: true, reason: 'solo_other_player' });

    // Explicitly addressing another player breaks active floor immediately
    tracker.recordClassification('LittleFish', { route: 'reply_public' }, base + 101_000);
    expect(tracker.evaluateCandidate({ speaker: 'LittleFish', heuristicAddress: 'other', spatial: distantBusy, now: base + 105_000 }))
      .toMatchObject({ admit: false, reason: 'addressed_other' });
    expect(tracker.evaluateCandidate({ speaker: 'LittleFish', heuristicAddress: 'none', spatial: distantBusy, now: base + 106_000 }))
      .toMatchObject({ admit: false, reason: 'unmentioned_ambient' });
  });
});

describe('System-1 Decisions Chat Classifier', () => {
  it('uses summed response probability (reply+action) and adaptively attaches replying_to_other_player when third parties spoke', async () => {
    const request = vi.fn<DecisionPort['request']>();
    const decisions: DecisionPort = { request };

    // 1) Split probability mass across reply_public (0.42) + action_request (0.54) = 0.96 -> action_request (NOT clamped!)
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
    expect(split).toMatchObject({ route: 'action_request', source: 'system1' });
    // No 3rd-party speakers -> replying_to_other_player question must NOT be sent
    expect(Object.keys(request.mock.calls[0]![0].questions)).toEqual(['chat_route']);

    // 2) Third-party player spoke recently -> attaches replying_to_other_player and suppresses when pToOther >= 0.65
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
        '[15秒前] 可米(我): 对呀在北边海边',
        '[4秒前] erwt: 喂我掉了半组圆石你帮我捡一下',
      ],
      speaker: 'LittleFish',
      text: '捡到了，丢你脚下了',
      distanceBlocks: 80,
      heuristicAddress: 'none',
      triggerReason: 'active_conversation',
      thirdPartySpeakers: ['erwt'],
    });
    expect(Object.keys(request.mock.calls[1]![0].questions)).toEqual(['chat_route', 'replying_to_other_player']);
    expect(toOther).toMatchObject({ route: 'ignore', repliedToOtherPlayer: true, source: 'system1' });

    // 3) Low summed probability (0.22 + 0.30 = 0.52 < 0.62) -> ignore
    request.mockResolvedValueOnce({
      answers: { chat_route: { choice: 'reply_public', confidence: 0.30, probabilities: { ignore: 0.48, reply_public: 0.30, action_request: 0.22 } } },
    });
    const lowSum = await classifyPublicChat(decisions, {
      selfNames: ['可米', 'ag_cormy'],
      recentTranscript: [],
      speaker: 'QFjian',
      text: '放哪',
      distanceBlocks: null,
      heuristicAddress: 'none',
    });
    expect(lowSum).toMatchObject({ route: 'ignore', source: 'system1' });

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
    expect(fb).toMatchObject({ route: 'reply_public', source: 'fallback' });
  });

  it('maintains multi-turn conversation floor in MinecraftWorld (distant follow-up without name, rapid split burst, and gossip isolation)', async () => {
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

      // 1) 3rd-person gossip mention ("erwt: @ag_cormy 魔了") -> ignored and must NOT open floor!
      request.mockResolvedValueOnce({
        answers: { chat_route: { choice: 'ignore', confidence: 0.85, probabilities: { ignore: 0.90, reply_public: 0.08, action_request: 0.02 } } },
      });
      const idxGossip1 = r.host.events.length;
      r.bot.emit('chat', 'erwt', '@ag_cormy 魔了', '', { toString: () => '<erwt> @ag_cormy 魔了' });
      await new Promise(res => setTimeout(res, 25));
      expect(r.host.pushOpts[idxGossip1]).toMatchObject({ deliver: false });

      // Follow-up distant line from erwt without name -> 0ms fast-ignored WITHOUT calling decisions!
      const callsBefore = request.mock.calls.length;
      const idxGossip2 = r.host.events.length;
      r.bot.emit('chat', 'erwt', '哈哈好搞笑', '', { toString: () => '<erwt> 哈哈好搞笑' });
      await new Promise(res => setTimeout(res, 25));
      expect(request.mock.calls.length).toBe(callsBefore);
      expect(r.host.pushOpts[idxGossip2]).toMatchObject({ deliver: false });

      // 2) Turn 1 from distant LittleFish (not in bot.entities -> >64 blocks away) calling name
      request.mockResolvedValueOnce({
        answers: { chat_route: { choice: 'reply_public', confidence: 0.95, probabilities: { ignore: 0.03, reply_public: 0.94, action_request: 0.03 } } },
      });
      const idxTurn1 = r.host.events.length;
      r.bot.emit('chat', 'LittleFish', '@ag_cormy 你在哪呀', '', { toString: () => '<LittleFish> @ag_cormy 你在哪呀' });
      await new Promise(res => setTimeout(res, 25));
      expect(r.host.pushOpts[idxTurn1]?.deliver).not.toBe(false);
      expect(r.host.events[idxTurn1]?.meta?.address).toBe('self');

      // CorMy replies publicly via mc_chat -> automatically recorded into floor transcript!
      const replyRes = await mcChat.handler({ text: '我在北边海滩上找村子呢，你要过来吗？' }, { role: 'test', log: r.host.log, callId: 'c1' });
      expect(replyRes.failed).not.toBe(true);

      // 3) Turn 2 from distant LittleFish WITHOUT repeating bot's name!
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
      expect(r.host.events[idxTurn2]?.meta?.address).toBe('self');
      expect(r.host.events[idxTurn2]?.meta?.chatClassifier).toMatchObject({ route: 'action_request', triggerReason: 'active_conversation' });
      // Verify System-1 received BOTH CorMy's own reply and activeDialogueWithSpeaker.active === true!
      const turn2Req = request.mock.calls[request.mock.calls.length - 1]![0].state as any;
      expect(turn2Req.activeDialogueWithSpeaker.active).toBe(true);
      expect(turn2Req.recentTranscript.some((l: string) => l.includes('可米(我): 我在北边海滩上找村子呢'))).toBe(true);

      // 4) Verify spatial facing cue for NearFriend (at z=4 facing yaw=0 -> -Z toward bot at z=0)
      request.mockResolvedValueOnce({
        answers: {
          chat_route: { choice: 'action_request', confidence: 0.90, probabilities: { ignore: 0.08, reply_public: 0.22, action_request: 0.70 } },
          replying_to_other_player: { choice: 'no', confidence: 0.96, probabilities: { yes: 0.04, no: 0.96 } },
        },
      });
      r.bot.emit('chat', 'NearFriend', '跟我来一下', '', { toString: () => '<NearFriend> 跟我来一下' });
      await new Promise(res => setTimeout(res, 25));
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
      expect(r.host.events[idxBurst1 + 1]?.meta?.chatClassifier).toMatchObject({ route: 'action_request', triggerReason: 'active_conversation' });
    } finally {
      r.close();
    }
  });
});
