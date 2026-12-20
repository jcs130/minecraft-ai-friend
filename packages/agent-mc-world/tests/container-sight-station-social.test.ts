import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import type { Block } from 'prismarine-block';
import { assertBlockVisibleForInteraction, canObserveCellFromFeet, reachCell } from '../core/travel.ts';
import { observedBlock } from '../core/perception-sight.ts';
import { skillTakeAt } from '../core/skills-container.ts';
import { skillBuild } from '../core/skills-build.ts';
import { CRAFTING_STATION, ensureStation, placeBlockNearby } from '../core/placement.ts';
import { armTemporaryScaffoldPlacement, prepareTemporaryScaffoldPlacement, recordTemporaryScaffold, reclaimPendingTemporaryScaffold } from '../core/temporary-scaffold.ts';
import { PLAYER_OBSERVATION_LIMITS, PlayerObservations } from '../core/player-observation.ts';
import { configureChatDedup, noteChatInput } from '../core/chat-dedup.ts';
import { methodHarness } from './method-harness.ts';

const require = createRequire(import.meta.url);
const dependency = createRequire(require.resolve('mineflayer'));
const registry = require('minecraft-data')('1.21.1') as Bot['registry'];
const Blocks = dependency('prismarine-block')('1.21.1') as typeof Block;

function makeBlock(name: string, pos: Vec3): Block {
  const def = registry.blocksByName[name];
  const b = Blocks.fromStateId(def.minStateId, 0);
  b.position = pos.clone();
  return b;
}

describe('close interaction after a planner stall', () => {
  function scene(allowSide: boolean) {
    const target = { x: 0, y: 64, z: 2 };
    const movements = { canDig: true, scafoldingBlocks: [1] };
    let covered = true;
    let facing: Vec3;
    let finish: (() => void) | undefined;
    const pf = {
      goal: null as unknown, movements, isMoving: () => false,
      goto: vi.fn((goal: unknown) => { pf.goal = goal; return new Promise<void>(resolve => { finish = resolve; }); }),
      setGoal(goal: unknown) { pf.goal = goal; if (!goal) finish?.(); },
    };
    const goto = pf.goto;
    const entity = { id: 1, position: new Vec3(0.5, 64, 0.5), onGround: true, height: 1.8, eyeHeight: 1.62 };
    const lookAt = vi.fn(async (pos: Vec3) => { facing = pos; });
    const bot = Object.assign(new EventEmitter(), {
      registry, version: '1.21.1', entity, entities: {}, game: { dimension: 'overworld' },
      pathfinder: pf, controlState: { forward:false,back:false,left:false,right:false,jump:false },
      lookAt, clearControlStates() {}, setControlState(k: string, on: boolean) {
        if (k === 'forward' && on) entity.position = new Vec3(facing.x, 64, facing.z);
      },
      blockAt(p: Vec3) {
        const cell = p.floored();
        const {x, y, z} = cell;
        const ground = y === 63 && (allowSide || (x === 0 && z === 0));
        const wall = covered && z === 1 && x === 0 && (y === 64 || y === 65);
        return makeBlock(ground || wall ? 'stone' : x === 0 && z === 2 && y === 64 ? 'chest' : 'air', cell);
      },
    }) as unknown as Bot;
    const run = (taskId: number) => reachCell(bot, target, { aborted: () => false, taskId } as never, { preserveTerrainWhenObstructed: true });
    return { run, bot, target, goto, movements, lookAt, uncover: () => { covered = false; } };
  }
  it('does not replan into the same blind corner under another task ID, and actual exposure wins immediately', async () => {
    const s = scene(false);
    await expect(s.run(1)).rejects.toMatchObject({code:'target-not-visible'});
    await expect(s.run(2)).rejects.toMatchObject({code:'target-not-visible'});
    expect(s.goto).toHaveBeenCalledTimes(1);
    expect(s.lookAt).not.toHaveBeenCalled();
    s.uncover();
    await s.run(3);
    expect(s.goto).toHaveBeenCalledTimes(1);
    expect(s.movements).toEqual({canDig:true,scafoldingBlocks:[1]});
  }, 15_000);
  it('steps to an exposed face on dry footing and verifies the view before opening', async () => {
    const s = scene(true);
    await s.run(1);
    expect(s.goto).toHaveBeenCalledTimes(1);
    expect(s.lookAt).toHaveBeenCalledTimes(1);
    expect(() => assertBlockVisibleForInteraction(s.bot, s.target)).not.toThrow();
    expect(s.movements).toEqual({canDig:true,scafoldingBlocks:[1]});
  }, 15_000);
});

describe('container occlusion & station support & player observation debounce', () => {
  it.each(['dirt', 'glass'])('blocks opening a furnace behind %s and reuses it after approaching an exposed face', async (obstacle) => {
    const cells = new Map<string, Block>();
    const set = (x: number, y: number, z: number, name: string) => {
      const p = new Vec3(x, y, z);
      cells.set(p.toString(), makeBlock(name, p));
    };
    // The roof blocks interaction even when its material is optically transparent.
    set(-683, 63, 430, 'furnace');
    set(-683, 62, 430, obstacle);
    set(-684, 62, 430, obstacle);
    set(-682, 62, 430, obstacle);
    set(-683, 62, 429, obstacle);
    set(-683, 62, 431, obstacle);
    const openFurnace = vi.fn();
    const movements = { canDig: true, scafoldingBlocks: [registry.blocksByName.dirt.id] };
    let failedRouteProfile: typeof movements | undefined;
    const goto = vi.fn(async (): Promise<void> => {
      failedRouteProfile = { canDig: movements.canDig, scafoldingBlocks: [...movements.scafoldingBlocks] };
      throw new Error('No walking route');
    });
    const bot = Object.assign(new EventEmitter(), {
      registry,
      version: '1.21.1',
      entity: { id: 1, position: new Vec3(-683 + 0.5, 60, 430 + 0.5), height: 1.8, eyeHeight: 1.62 },
      entities: {},
      game: { dimension: 'overworld' },
      blockAt: (p: Vec3) => cells.get(new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)).toString()) ?? makeBlock('air', p),
      canSeeBlock: () => false,
      canDigBlock: () => true,
      openFurnace,
      pathfinder: { goal: null, goto, movements, setGoal() {}, isMoving: () => false },
      inventory: { items: () => [], slots: [] },
    }) as unknown as Bot;
    const ctx = { aborted: () => false } as never;

    expect(observedBlock(bot, { x: -683, y: 63, z: 430 })).toBe(obstacle === 'glass');
    expect(() => assertBlockVisibleForInteraction(bot, { x: -683, y: 63, z: 430 }, '打开熔炉')).toThrow(/挡住视线/);
    try {
      await skillTakeAt(bot, { skill: 'take', at: [-683, 63, 430], item: 'copper_ingot', count: 1 }, ctx);
      throw new Error('Expected skillTakeAt to reject while occluded');
    } catch (err: any) {
      expect(err?.code === 'target-not-visible' || /走不过去/.test(String(err?.message))).toBe(true);
    }
    expect(openFurnace).not.toHaveBeenCalled();
    expect(goto).toHaveBeenCalledTimes(1);
    expect(failedRouteProfile).toEqual({ canDig: false, scafoldingBlocks: [] });
    expect(movements).toEqual({ canDig: true, scafoldingBlocks: [registry.blocksByName.dirt.id] });

    // Above on (-682, 63, 430) the furnace IS visible, whereas directly beneath at (-683, 60, 430) it is NOT
    expect(canObserveCellFromFeet(bot, { x: -683, y: 60, z: 430 }, { x: -683, y: 63, z: 430 })).toBe(false);
    expect(canObserveCellFromFeet(bot, { x: -682, y: 63, z: 430 }, { x: -683, y: 63, z: 430 })).toBe(true);

    // If navigation moves to the exposed face, the guarded approach succeeds and restores the policy.
    goto.mockClear();
    goto.mockImplementationOnce(async () => {
      expect(movements.canDig).toBe(false);
      bot.entity.position = new Vec3(-682 + 0.5, 63, 430 + 0.5);
    });
    await reachCell(bot, { x: -683, y: 63, z: 430 }, ctx, { preserveTerrainWhenObstructed: true });
    expect(goto).toHaveBeenCalledTimes(1);
    expect(movements).toEqual({ canDig: true, scafoldingBlocks: [registry.blocksByName.dirt.id] });
  });

  it('refuses placing stations on temporary scaffolds, prevents midair padAdjacent for stations, and forbids floating non-blueprint chests', async () => {
    const cells = new Map<string, Block>();
    const events = new EventEmitter();
    const set = (x: number, y: number, z: number, name: string) => {
      const p = new Vec3(x, y, z);
      const b = makeBlock(name, p);
      cells.set(p.toString(), b);
      return b;
    };
    const furnaceItem = { name: 'furnace', count: 1, type: registry.itemsByName.furnace.id };
    const chestItem = { name: 'chest', count: 1, type: registry.itemsByName.chest.id };
    const stock = [furnaceItem, chestItem];
    const placeBlock = vi.fn<(ref: Block, face: Vec3) => Promise<void>>();
    const writePlacement = vi.fn();
    const bot = Object.assign(events, {
      registry,
      version: '1.21.1',
      game: { dimension: 'overworld' },
      entity: { id: 1, position: new Vec3(0.5, 65, 0.5), width: 0.6, eyeHeight: 1.62, onGround: true },
      entities: {},
      heldItem: chestItem,
      inventory: { items: () => stock, slots: [] },
      blockAt: (p: Vec3) => cells.get(new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)).toString()) ?? makeBlock('air', p),
      findBlocks: () => [],
      canDigBlock: () => true,
      canSeeBlock: () => true,
      world: { raycast: () => null },
      equip: vi.fn(async (item: any) => { bot.heldItem = item; }),
      placeBlock,
      _client: { write: writePlacement },
      setControlState: vi.fn(),
      pathfinder: { goal: null, goto: vi.fn(async () => undefined), setGoal() {}, isMoving: () => false },
    }) as unknown as Bot;
    const ctx = { aborted: () => false, policy: { get: () => ({}), defaults: () => ({ scaffold: ['dirt'] }) } } as never;

    // Permanent floor under bot only, adjacent y=64 has ONE dirt block marked temporary scaffold and air everywhere else
    set(0, 64, 0, 'stone');
    const prevAir = makeBlock('air', new Vec3(1, 64, 0));
    const proof = prepareTemporaryScaffoldPlacement(bot, prevAir);
    armTemporaryScaffoldPlacement(bot, new Vec3(1, 64, 0));
    const scaf = set(1, 64, 0, 'dirt');
    recordTemporaryScaffold(bot, proof, scaf);

    await expect(placeBlockNearby(bot, 'furnace', ctx, true, CRAFTING_STATION))
      .rejects.toThrow(/不在临时垫脚上放工作站/);
    expect(placeBlock).not.toHaveBeenCalled();

    // skillBuild chest over air with only a side wall (x=2, y=65, z=0) must refuse without hanging on the wall
    set(-1, 65, 0, 'stone');
    set(0, 64, 0, 'stone');
    await expect(skillBuild(bot, { skill: 'build', material: 'chest', anchors: [[-2, 65, 0]] }, ctx))
      .rejects.toThrow(/不能把.*悬空或放到临时支撑上/);
    await expect(skillBuild(bot, { skill: 'build', material: 'chest', on: [{ at: [-1, 65, 0], face: 'west' }] }, ctx))
      .rejects.toThrow(/不能把.*悬空或放到临时支撑上/);
    // Also refuse chest over the recorded temporary scaffold at (1, 64, 0)
    await expect(skillBuild(bot, { skill: 'build', material: 'chest', anchors: [[1, 65, 0]] }, ctx))
      .rejects.toThrow(/不能把.*悬空或放到临时支撑上/);
    await expect(skillBuild(bot, { skill: 'build', material: 'chest', temporary: true, on: [{ at: [1, 64, 0], face: 'up' }] }, ctx))
      .rejects.toThrow(/不能把.*悬空或放到临时支撑上/);
    expect(placeBlock).not.toHaveBeenCalled();

    set(-2, 64, 0, 'stone');
    placeBlock.mockImplementationOnce(async (ref) => {
      await Promise.resolve(); // Mineflayer adjusts its look before writing the packet.
      set(-2, 64, 0, 'air');
      (bot._client as any).write('block_place', { location: ref.position, direction: 1 });
    });
    await expect(skillBuild(bot, { skill: 'build', material: 'chest', on: [{ at: [-2, 64, 0], face: 'up' }] }, ctx))
      .rejects.toThrow(/不能把.*悬空或放到临时支撑上/);
    expect(writePlacement).not.toHaveBeenCalled();

    set(-2, 64, 0, 'stone');
    placeBlock.mockImplementationOnce(async (ref) => {
      (bot._client as any).write('block_place', { location: ref.position, direction: 1 });
      set(-2, 65, 0, 'chest');
    });
    await expect(skillBuild(bot, { skill: 'build', material: 'chest', on: [{ at: [-2, 64, 0], face: 'up' }] }, ctx))
      .resolves.toContain('放下了箱子');
    expect(writePlacement).toHaveBeenCalledTimes(1);

    // Cleanup keeps the temporary dirt if a furnace is placed on top of it and explains why explicitly
    set(1, 65, 0, 'furnace');
    const cleanupReport = await reclaimPendingTemporaryScaffold(bot, ctx, undefined, true);
    expect(cleanupReport).toContain('上方承托着熔炉');
    // Unused ensureStation fails cleanly when surrounded by air rather than placing floating dirt
    cells.clear();
    set(0, 64, 0, 'stone');
    await expect(ensureStation(bot, { kinds: ['furnace'], label: '炉子', hint: '先放炉子' }, ctx))
      .rejects.toThrow(/没有稳定的永久实心落脚地面/);
  });

  it('debounces brief player occlusion flicker and close-threshold jitter in PlayerObservations', () => {
    let blocked = false;
    const self = { id: 1, position: new Vec3(0, 64, 0), height: 1.8, eyeHeight: 1.62 };
    const peer = { id: 2, username: 'LittleFish0510', type: 'player', position: new Vec3(7, 64, 0), height: 1.8, yaw: Math.PI / 2, headYaw: Math.PI / 2, pitch: 0 };
    const bot = {
      entity: self,
      entities: { 1: self, 2: peer },
      world: { raycast: () => (blocked ? { position: new Vec3(3, 65, 0) } : null) },
      blockAt: (p: Vec3) => blocked && Math.floor(p.x) === 3 && Math.floor(p.y) === 65 && Math.floor(p.z) === 0
        ? { name: 'oak_log', position: p, shapes: [[0, 0, 0, 1, 1, 1]] }
        : { name: 'air', position: p, shapes: [] },
    };
    const obs = new PlayerObservations();
    // Initial appearance
    expect(obs.sample(bot as never, () => false, 1000).map(e => e.kind)).toEqual(['appearance']);

    // Brief 3s occlusion behind a tree trunk then stepping back out must NOT emit another approach
    blocked = true;
    expect(obs.sample(bot as never, () => false, 3000)).toEqual([]);
    blocked = false;
    expect(obs.sample(bot as never, () => false, 6000)).toEqual([]);

    // Stepping to close=3.5m emits first close approach, then stepping back to 5m and 3.5m within cooldown must NOT spam
    peer.position = new Vec3(3.5, 64, 0);
    expect(obs.sample(bot as never, () => false, 8000).map(e => [e.kind, e.close])).toEqual([['approach', true]]);
    peer.position = new Vec3(6.5, 64, 0);
    obs.sample(bot as never, () => false, 10_000);
    peer.position = new Vec3(3.5, 64, 0);
    expect(obs.sample(bot as never, () => false, 15_000)).toEqual([]);

    // Only after >= occlusionResurfaceMs hidden AND >= approachNoticeMs cooldown should a fresh resurface fire
    blocked = true;
    obs.sample(bot as never, () => false, 45_000);
    blocked = false;
    peer.position = new Vec3(8, 64, 0);
    const later = obs.sample(bot as never, () => false, 45_000 + PLAYER_OBSERVATION_LIMITS.occlusionResurfaceMs + PLAYER_OBSERVATION_LIMITS.approachNoticeMs);
    expect(later.some(e => e.kind === 'approach')).toBe(true);
  });

  it('deduplicates identical mc_chat calls as non-failed informational receipts instead of triggering error retries', async () => {
    const r = methodHarness('1.21.1');
    try {
      const world = r.world as any;
      world.bridge.connectionState = { ready: true };
      configureChatDedup(r.bot, () => 120_000);
      const mcChat = world.tools().find((t: any) => t.name === 'mc_chat')!;
      const ctx = { role: 'test', log: r.host.log, callId: 'c1' };

      const first = await mcChat.handler({ text: '南边地形有点乱，我先看看' }, ctx);
      expect(first.failed).toBeUndefined();
      expect(r.said).toEqual(['南边地形有点乱，我先看看']);

      const dup = await mcChat.handler({ text: '南边地形有点乱，我先看看' }, ctx);
      // Dedup suppresses wire send AND returns a non-failed receipt so the planner doesn't retry on error
      expect(dup.failed).toBeUndefined();
      expect(dup.text).toContain('勿重试 mc_chat');
      expect(r.said).toEqual(['南边地形有点乱，我先看看']);

      // Receiving a new incoming player message resets the epoch and allows replying again
      noteChatInput(world.bridge.bot, 'DemoRiver', false);
      const afterIncoming = await mcChat.handler({ text: '南边地形有点乱，我先看看' }, ctx);
      expect(afterIncoming.failed).toBeUndefined();
      expect(r.said).toHaveLength(2);
    } finally {
      r.close();
    }
  });
});
