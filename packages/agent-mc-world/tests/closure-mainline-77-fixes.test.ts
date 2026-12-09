import { describe, expect, it, vi } from 'vitest';
import { buildChatAdvisory, classifyPublicChat } from '../core/chat-classifier.ts';
import type { DecisionPort } from '../core/support/host-contract.ts';
import { MinecraftWorld } from '../core/world.ts';
import { MINECRAFT_DEFAULTS } from '../core/config.ts';
import { parseDecision } from '../src/client/task-model.ts';
import { runMinecraftTask, type MinecraftTaskBodyPort } from '../src/client/task-agent.ts';

describe('closure-mainline-77 fixes', () => {
  it('routes solo_other_player public chat to wake reply_public instead of piggyback ignore', async () => {
    const request = vi.fn<DecisionPort['request']>();
    const decisions: DecisionPort = { request };

    // Case 1: KangQiang saying "我在帮你把最上面的这个大平台拆了" with low System-1 reply prob (0.39)
    request.mockResolvedValueOnce({
      answers: { chat_route: { choice: 'ignore', confidence: 0.61, probabilities: { ignore: 0.61, reply_public: 0.39, action_request: 0 } } },
    });
    const res1 = await classifyPublicChat(decisions, {
      selfNames: ['可米', 'ag_cormy'],
      recentTranscript: ['[79秒前] KangQiang: 这不是林间木屋吧 这是城堡'],
      speaker: 'KangQiang',
      text: '我在帮你把最上面的这个大平台拆了',
      distanceBlocks: 18,
      spatial: { distanceBlocks: 18, speakerLookingAtMe: false, otherPlayersNearSpeaker: 0, onlineOtherPlayers: 1 },
      heuristicAddress: 'none',
      triggerReason: 'solo_other_player',
    });
    expect(res1.route).toBe('reply_public');
    expect(res1.deliveryTier).toBe('wake');
    expect(res1.adviceSuffix).not.toContain('建议不回公屏');

    // Case 2: KangQiang asking "这个平台都是及做的？" with 0.20 reply prob
    request.mockResolvedValueOnce({
      answers: { chat_route: { choice: 'ignore', confidence: 0.80, probabilities: { ignore: 0.80, reply_public: 0.20, action_request: 0 } } },
    });
    const res2 = await classifyPublicChat(decisions, {
      selfNames: ['可米', 'ag_cormy'],
      recentTranscript: [],
      speaker: 'KangQiang',
      text: '这个平台都是及做的？',
      distanceBlocks: 16,
      spatial: { distanceBlocks: 16, speakerLookingAtMe: false, otherPlayersNearSpeaker: 0, onlineOtherPlayers: 1 },
      heuristicAddress: 'none',
      triggerReason: 'solo_other_player',
    });
    expect(res2.route).toBe('reply_public');
    expect(res2.deliveryTier).toBe('wake');
    expect(res2.adviceSuffix).not.toContain('建议不回公屏');

    // Even an explicit ignore advisory for solo_other_player never stamps 建议不回公屏
    const adv = buildChatAdvisory({ route: 'ignore', triggerReason: 'solo_other_player', respondProbability: 0.16 });
    expect(adv.deliveryTier).toBe('wake');
    expect(adv.adviceSuffix).toContain('mc_chat');
    expect(adv.adviceSuffix).not.toContain('建议不回公屏');
  });

  it('parses fenced or slightly relaxed worker JSON and retries invalid decisions instead of aborting immediately', async () => {
    expect(parseDecision('```json\n{"tool":"mc_bag"}\n```')).toEqual({
      type: 'call', tool: 'mc_bag', args: {},
    });
    expect(parseDecision('{"type":"finish","message":"全部清理完毕"}')).toEqual({
      type: 'finish', summary: '全部清理完毕',
    });

    const body: MinecraftTaskBodyPort = {
      journal: { run: 'run-77' },
      toolPrefix: 'mc',
      executionState: () => ({ run: 'run-77', generation: 1, phase: 'started', activeCount: 0, detachedCount: 0, pendingCalls: 0, pendingTactics: 0 }),
      status: () => ({ phase: 'started', connection: { ready: true }, latestCursor: 1 }),
      tools: () => [{ name: 'mc_bag', description: 'bag', parameters: { type: 'object', properties: {} } }],
      refreshFacts: async () => {},
      currentFacts: () => ({ text: 'ok', parts: [] }),
      call: async () => ({ text: 'bag ok', failed: false }),
      task: () => null,
      events: async () => ({ nextCursor: 1 }),
      pendingBarrier: () => null,
      acknowledgeBarrier: () => {},
    };
    let attempts = 0;
    const result = await runMinecraftTask(body, '检查背包', {
      maxTurns: 4,
      decide: async (input) => {
        attempts += 1;
        if (attempts === 1) throw new Error('Minecraft task model returned an invalid decision.');
        expect(input.scratchpad).toContain('格式修正#1');
        return { type: 'finish', summary: '已恢复并完成' };
      },
    });
    expect(attempts).toBe(2);
    expect(result.status).toBe('reported');
    expect(result.summary).toBe('已恢复并完成');
  });

  it('rejects self-contradictory 0-blocks-cleared milestone completion judgments in mc_goal', () => {
    const world = new MinecraftWorld({ cfg: structuredClone(MINECRAFT_DEFAULTS) }) as any;
    world.setGoal({
      add: {
        text: '清理白菊石堡上方平台',
        kind: 'build',
        plan: [{ id: 's1', do: '拆掉空中木板平台', verify: '确认拆除完成' }],
      },
    });
    const blocked = world.setGoal({
      milestone: { slot: 1, step: 's1', judgment: 'cleanup 已执行但拆除 0 块，需改用定向挖除' },
    });
    expect(blocked).toContain('判断自相矛盾');
    const ok = world.setGoal({
      milestone: { slot: 1, step: 's1', judgment: '已用石斧拆除全部空中木板并清空火把，实测均为空气' },
    });
    expect(ok).toContain('这次登记 #1 第 1/1 项现场判断');
  });
});
