import { describe, expect, it, vi } from 'vitest';
import { classifyPublicChat } from '../core/chat-classifier.ts';
import { MINECRAFT_DEFAULTS } from '../core/config.ts';
import { MinecraftWorld } from '../core/world.ts';
import type { DecisionPort } from '../src/contracts/decision.ts';
import { methodHarness } from './method-harness.ts';

describe('System-1 Decisions Chat Classifier', () => {
  it('suppresses 3rd-person gossip and low-confidence chatter while routing high-confidence direct/action messages', async () => {
    const request = vi.fn<DecisionPort['request']>();
    const decisions: DecisionPort = { request };

    // 1) Third-person gossip ("erwt: 可米魔了") -> ignore
    request.mockResolvedValueOnce({
      answers: { chat_route: { choice: 'ignore', confidence: 0.72, probabilities: { ignore: 0.81, reply_public: 0.17, action_request: 0.02 } } },
    });
    const gossip = await classifyPublicChat(decisions, {
      selfNames: ['可米', 'ag_cormy'],
      recentPublicChat: [],
      speaker: 'erwt',
      text: '可米魔了',
      distanceBlocks: 4,
      heuristicAddress: 'self',
    });
    expect(gossip).toMatchObject({ route: 'ignore', source: 'system1' });

    // 2) Ambiguous low-confidence chatter ("QFjian: 放哪") -> clamped to ignore (< 0.65)
    request.mockResolvedValueOnce({
      answers: { chat_route: { choice: 'action_request', confidence: 0.12, probabilities: { ignore: 0.37, reply_public: 0.22, action_request: 0.41 } } },
    });
    const lowConf = await classifyPublicChat(decisions, {
      selfNames: ['可米', 'ag_cormy'],
      recentPublicChat: ['LittleFish0510: 怎么不把楼移走'],
      speaker: 'QFjian',
      text: '放哪',
      distanceBlocks: null,
      heuristicAddress: 'none',
    });
    expect(lowConf).toMatchObject({ route: 'ignore', source: 'system1' });

    // 3) Clear action request ("erwt: 可米开船") -> action_request
    request.mockResolvedValueOnce({
      answers: { chat_route: { choice: 'action_request', confidence: 0.98, probabilities: { ignore: 0.004, reply_public: 0.012, action_request: 0.984 } } },
    });
    const act = await classifyPublicChat(decisions, {
      selfNames: ['可米', 'ag_cormy'],
      recentPublicChat: [],
      speaker: 'erwt',
      text: '可米开船',
      distanceBlocks: 4,
      heuristicAddress: 'self',
    });
    expect(act).toMatchObject({ route: 'action_request', source: 'system1' });

    // 4) Graceful fallback on timeout / error
    request.mockRejectedValueOnce(new Error('timeout'));
    const fb = await classifyPublicChat(decisions, {
      selfNames: ['可米', 'ag_cormy'],
      recentPublicChat: [],
      speaker: 'LittleFish0510',
      text: '可米你在哪',
      distanceBlocks: null,
      heuristicAddress: 'self',
    });
    expect(fb).toMatchObject({ route: 'reply_public', source: 'fallback' });
  });

  it('gates incoming public chat in MinecraftWorld using host.decisions and suppresses 3rd-person mentions', async () => {
    const r = methodHarness('1.21.1', () => new MinecraftWorld({ cfg: structuredClone(MINECRAFT_DEFAULTS) }));
    try {
      const world = r.world as any;
      world.bridge.connectionState = { ready: true, phase: 'ready', protocolState: 'play' };
      const request = vi.fn<DecisionPort['request']>();
      Object.assign(r.host, { decisions: { request } });
      Object.assign(r.bot, {
        username: 'ag_cormy',
        players: {
          ag_cormy: { username: 'ag_cormy', uuid: 'u-self' },
          erwt: { username: 'erwt', uuid: 'u-erwt' },
        },
      });
      world.hookMessageEvents(r.bot);

      const mcPolicy = world.tools().find((t: any) => t.name === 'mc_policy')!;
      await mcPolicy.handler({ chatListen: 'mentioned' }, { role: 'test', log: r.host.log });

      // Classifier says ignore on 3rd-person mention -> deliver: false!
      request.mockResolvedValueOnce({
        answers: { chat_route: { choice: 'ignore', confidence: 0.75, probabilities: { ignore: 0.85, reply_public: 0.13, action_request: 0.02 } } },
      });
      const idx1 = r.host.events.length;
      r.bot.emit('chat', 'erwt', '@ag_cormy 魔了', '', { toString: () => '<erwt> @ag_cormy 魔了' });
      await new Promise(res => setTimeout(res, 20));
      expect(r.host.pushOpts[idx1]).toMatchObject({ deliver: false });

      // Classifier says action_request -> delivered urgently!
      request.mockResolvedValueOnce({
        answers: { chat_route: { choice: 'action_request', confidence: 0.97, probabilities: { ignore: 0.01, reply_public: 0.02, action_request: 0.97 } } },
      });
      const idx2 = r.host.events.length;
      r.bot.emit('chat', 'erwt', '@ag_cormy 开船', '', { toString: () => '<erwt> @ag_cormy 开船' });
      await new Promise(res => setTimeout(res, 20));
      expect(r.host.pushOpts[idx2]?.deliver).not.toBe(false);
      expect(r.host.events[idx2]?.meta?.chatClassifier).toMatchObject({ route: 'action_request', source: 'system1' });
    } finally {
      r.close();
    }
  });
});
