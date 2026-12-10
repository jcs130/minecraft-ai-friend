import { describe, expect, it, vi } from 'vitest';
import { Vec3 } from 'vec3';
import { buildChatAdvisory } from '../core/chat-classifier.ts';
import { MINECRAFT_DEFAULTS } from '../core/config.ts';
import { canInventoryAcceptDrops, placeIntoCell } from '../core/placement.ts';
import { PlacementRetryDeferred } from '../core/placement-miss-state.ts';
import { worldDelta } from '../core/terrain.ts';
import { MinecraftWorld } from '../core/world.ts';
import type { DecisionPort } from '../src/contracts/decision.ts';
import { methodHarness } from './method-harness.ts';

describe('responsiveness and wait-stall fixes', () => {
  it('wakes on inventory gain when idle or following a player, but piggybacks during active gathering or losses', () => {
    const baseSnap = {
      dimension: 'minecraft:world_new',
      position: { x: 0, y: 64, z: 0 },
      biome: 'jungle',
      raining: false,
      timeOfDay: 6000,
      health: 20,
      food: 20,
      xpLevel: 1,
      invSynced: true,
      inventory: [{ name: 'oak_planks', count: 10 }],
    } as any;
    const gainedSnap = {
      ...baseSnap,
      inventory: [{ name: 'oak_planks', count: 10 }, { name: 'white_wool', count: 64 }],
    } as any;
    const lostSnap = {
      ...baseSnap,
      inventory: [{ name: 'oak_planks', count: 5 }],
    } as any;

    expect(worldDelta(baseSnap, gainedSnap, 8)).toMatchObject({ inventoryOnly: true, inventoryGained: true });
    expect(worldDelta(baseSnap, lostSnap, 8)).toMatchObject({ inventoryOnly: true, inventoryGained: false });

    const r = methodHarness('1.21.1', () => new MinecraftWorld({ cfg: structuredClone(MINECRAFT_DEFAULTS) }));
    try {
      const world = r.world as any;
      world.bridge.connectionState = { ready: true, phase: 'ready', protocolState: 'play' };
      world.lastReported = baseSnap;

      // 1) Idle body receives player-dropped wool -> debounce wake (no trigger:'piggyback')
      vi.spyOn(world, 'snapshot').mockReturnValue(gainedSnap);
      const idxIdle = r.host.events.length;
      world.reportWorldDelta();
      expect(r.host.events[idxIdle]?.text).toContain('白色羊毛');
      expect(r.host.pushOpts[idxIdle]?.trigger).not.toBe('piggyback');

      // 2) Running passive 'follow' receives player-dropped planks -> debounce wake
      world.lastReported = baseSnap;
      world.executor = { currentTask: { id: 18 }, status: () => ({ running: { skill: 'follow' } }) };
      const idxFollow = r.host.events.length;
      world.reportWorldDelta();
      expect(r.host.pushOpts[idxFollow]?.trigger).not.toBe('piggyback');

      // 3) Running 'collect' gains items -> remains piggyback so digging does not spam wakes
      world.lastReported = baseSnap;
      world.executor = { currentTask: { id: 19 }, status: () => ({ running: { skill: 'collect' } }) };
      const idxCollect = r.host.events.length;
      world.reportWorldDelta();
      expect(r.host.pushOpts[idxCollect]).toMatchObject({ trigger: 'piggyback' });

      // 4) Idle body loses an item (no gain) -> remains piggyback
      world.lastReported = baseSnap;
      world.executor = { currentTask: null, status: () => ({ running: null }) };
      vi.spyOn(world, 'snapshot').mockReturnValue(lostSnap);
      const idxLost = r.host.events.length;
      world.reportWorldDelta();
      expect(r.host.pushOpts[idxLost]).toMatchObject({ trigger: 'piggyback' });
    } finally {
      r.close();
    }
  });

  it('wakes via debounce on conversational borderline chat (bot_just_spoke / active_conversation) without hijack or piggyback freeze', async () => {
    expect(buildChatAdvisory({ route: 'ignore', triggerReason: 'bot_just_spoke', respondProbability: 0.41 }))
      .toMatchObject({ deliveryTier: 'wake', advisoryKind: 'borderline' });
    expect(buildChatAdvisory({ route: 'ignore', triggerReason: 'active_conversation', respondProbability: 0.45 }))
      .toMatchObject({ deliveryTier: 'wake', advisoryKind: 'borderline' });
    expect(buildChatAdvisory({ route: 'ignore', triggerReason: 'nearby_player', respondProbability: 0.48 }))
      .toMatchObject({ deliveryTier: 'piggyback_advisory', advisoryKind: 'borderline' });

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
          1: { type: 'player', username: 'KangQiang', isValid: true, position: { x: 0, y: 64, z: 4 }, yaw: 0 },
        },
        players: {
          ag_cormy: { username: 'ag_cormy', uuid: 'u-self' },
          KangQiang: { username: 'KangQiang', uuid: 'u-kang', entity: { isValid: true, position: { x: 0, y: 64, z: 4 } } },
        },
        chat: vi.fn(),
      });
      world.hookMessageEvents(r.bot);
      const mcPolicy = world.tools().find((t: any) => t.name === 'mc_policy')!;
      const mcChat = world.tools().find((t: any) => t.name === 'mc_chat')!;
      await mcPolicy.handler({ chatListen: 'mentioned' }, { role: 'test', log: r.host.log });

      // Bot asks KangQiang a question -> opens bot_just_spoke window
      await mcChat.handler({ text: '扛枪，还差玻璃！你那边有吗？' }, { role: 'test', log: r.host.log, callId: 'c0' });

      // KangQiang replies with borderline pRespond=0.41 -> must wake via debounce (not piggyback, not flush)
      request.mockResolvedValueOnce({
        answers: {
          chat_route: { choice: 'ignore', confidence: 0.59, probabilities: { ignore: 0.59, reply_public: 0.31, action_request: 0.10 } },
          replying_to_other_player: { choice: 'no', confidence: 0.95, probabilities: { yes: 0.05, no: 0.95 } },
        },
      });
      const idx = r.host.events.length;
      r.bot.emit('chat', 'KangQiang', '你自己可以做呀 别啥都要', '', { toString: () => '<KangQiang> 你自己可以做呀 别啥都要' });
      await new Promise(res => setTimeout(res, 25));
      expect(r.host.pushOpts[idx]?.deliver).not.toBe(false);
      expect(r.host.pushOpts[idx]?.trigger).not.toBe('piggyback');
      expect(r.host.pushOpts[idx]?.trigger).not.toBe('flush');
      expect(r.host.events[idx]?.text).toContain('旁听参考：不确定是否在找你');
    } finally {
      r.close();
    }
  });

  it('spaces proactive public chat near a companion and caps it at four messages', async () => {
    const r = methodHarness('1.21.1', () => new MinecraftWorld({ cfg: structuredClone(MINECRAFT_DEFAULTS) }));
    try {
      const world = r.world as any;
      world.bridge.connectionState = { ready: true, phase: 'ready', protocolState: 'play' };
      r.bot.entity.position.set(0, 64, 0);
      Object.assign(r.bot, {
        username: 'Agent',
        players: {
          Agent: { username: 'Agent', uuid: 'u-self' },
          Alex: { username: 'Alex', uuid: 'u-alex', entity: { isValid: true, position: { x: 3, y: 64, z: 0 } } },
        },
      });
      world.hookMessageEvents(r.bot);
      const mcPolicy = world.tools().find((t: any) => t.name === 'mc_policy')!;
      const mcChat = world.tools().find((t: any) => t.name === 'mc_chat')!;
      const ctx = { role: 'test', log: r.host.log, callId: 'c1' };
      await mcPolicy.handler({ chatListen: 'mentioned' }, ctx);

      const baseNow = Date.now();
      const now = vi.spyOn(Date, 'now');
      try {
        const lines = ['我去拿橡木门', '屋顶用深板岩', '留个位置放床', '路标做好就走'];
        const send = (text: string) => mcChat.handler({ text, proactive: true }, ctx);
        now.mockReturnValue(baseNow);
        expect((await send(lines[0]!)).failed).not.toBe(true);

        now.mockReturnValue(baseNow + 15_000);
        expect(await send(lines[1]!)).toMatchObject({ failed: true, text: expect.stringContaining('主动发言冷却') });

        for (let i = 1; i < lines.length; i++) {
          now.mockReturnValue(baseNow + i * 60_000);
          expect((await send(lines[i]!)).failed).not.toBe(true);
        }
        now.mockReturnValue(baseNow + 240_000);
        expect(await send('帮我看一下梯子')).toMatchObject({ failed: true, text: expect.stringContaining('4 条') });
        expect(r.said).toEqual(lines);
      } finally {
        now.mockRestore();
      }
    } finally {
      r.close();
    }
  });

  it('skips drop chase when inventory is 36/36 full without stackable room and stops face iteration on PlacementRetryDeferred', async () => {
    const fullItems = Array.from({ length: 36 }, (_, idx) => ({ name: idx === 0 ? 'cobblestone' : `item_${idx}`, count: 64, stackSize: 64 }));
    const botFull = { inventory: { items: () => fullItems } } as any;
    expect(canInventoryAcceptDrops(botFull, ['sand'])).toBe(false);
    expect(canInventoryAcceptDrops(botFull, ['cobblestone'])).toBe(false);

    const partialItems = [...fullItems];
    partialItems[0] = { name: 'sand', count: 12, stackSize: 64 };
    const botPartial = { inventory: { items: () => partialItems } } as any;
    expect(canInventoryAcceptDrops(botPartial, ['sand'])).toBe(true);

    const botWithEmpty = { inventory: { items: () => fullItems.slice(0, 35) } } as any;
    expect(canInventoryAcceptDrops(botWithEmpty, ['sand'])).toBe(true);

    // tryPlaceIntoCell should break immediately after the first PlacementRetryDeferred instead of retrying all 6 faces
    const solid = { name: 'stone', boundingBox: 'block', position: new Vec3(0, 63, 0) };
    const air = { name: 'air', boundingBox: 'empty', position: new Vec3(0, 64, 0) };
    let placeCalls = 0;
    const mockBot = {
      entity: { position: new Vec3(0, 64, 2) },
      blockAt: (p: Vec3) => (p.x === 0 && p.y === 64 && p.z === 0 ? air : solid),
      setControlState: vi.fn(),
      placeBlock: vi.fn(async () => {
        placeCalls++;
        throw new PlacementRetryDeferred({ x: 0, y: 64, z: 0 }, 500, 179_500);
      }),
      registry: { blocksByName: {} },
    } as any;
    const deferredErrors: PlacementRetryDeferred[] = [];
    const landed = await placeIntoCell(
      mockBot,
      { x: 0, y: 64, z: 0 },
      'oak_planks',
      { aborted: () => false } as any,
      undefined,
      (err) => deferredErrors.push(err),
    );
    expect(landed).toBeNull();
    expect(placeCalls).toBe(1);
    expect(deferredErrors).toHaveLength(1);
  });
});
