import type { Bot } from 'mineflayer';
import pathfinder from 'mineflayer-pathfinder';
import { createRequire } from 'node:module';
import { Vec3 } from 'vec3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearParkedBoat, recentParkedBoat, recordParkedBoat } from '../core/boat-docking.ts';
import { installNavigationFallCosts } from '../core/navigation-fall.ts';
import { compactOptionsForText, minecraftOptionsFromSnapshot, readMinecraftOptions, renderMinecraftTravelOptions } from '../core/options.ts';
import { installPathfinderPerf } from '../core/pathfinder-perf.ts';
import type { SkillContext } from '../core/skill-context.ts';
import { skillLook } from '../core/skills-look.ts';
import { skillSwim } from '../core/swim-route.ts';
import { assessShoreEmbarkation, shouldBlockShoreEmbarkation } from '../core/water-voyage.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { methodEnded, methodHarness } from './method-harness.ts';

const require = createRequire(import.meta.url);
const Move = createRequire(require.resolve('mineflayer-pathfinder/package.json'))('./lib/move.js');

const rigs: ReturnType<typeof methodHarness>[] = [];
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  rigs.splice(0).forEach(r => r.close());
});

describe('closure-mainline-74 boat, swim, seated-look, cliff-drop & mc.state fixes', () => {
  it('remembers last parked boat berth across a treeless island, guides back to it, and exposes it in mc_options', () => {
    const h = methodHarness('1.21.1');
    rigs.push(h);
    const bot = h.bot as unknown as Bot;
    const detach = installWorldIdentity(bot);
    try {
      h.bot._client.emit('login', { worldState: { name: 'minecraft:world_new' } });
      // Build dry island shore at x=-4..1 and open ocean at x=2..30
      for (let x = -4; x <= 32; x++) {
        for (let z = -3; z <= 3; z++) {
          if (x <= 1) {
            h.set(x, 62, z, 'dirt');
            h.set(x, 63, z, 'grass_block');
            h.set(x, 64, z, 'air');
            h.set(x, 65, z, 'air');
          } else {
            h.set(x, 60, z, 'sand');
            h.set(x, 61, z, 'water');
            h.set(x, 62, z, 'water');
            h.set(x, 63, z, 'water');
            h.set(x, 64, z, 'air');
            h.set(x, 65, z, 'air');
          }
        }
      }
      h.bot.entity.position = new Vec3(0.5, 64, 0.5);
      h.bot.entity.onGround = true;
      h.bot.inventory.items = (() => [{ name: 'oak_planks', count: 4 }]) as never;

      // Record an unrecovered boat left 50 blocks west on the opposite side of the island
      const parkedHull = { id: 1255856, name: 'oak_boat', isValid: true, position: new Vec3(-50, 62, 0), passengers: [] };
      recordParkedBoat(bot, parkedHull);

      const remembered = recentParkedBoat(bot, 160);
      expect(remembered).toMatchObject({
        entityId: 1255856,
        name: 'oak_boat',
        at: [-50, 62, 0],
        loaded: false,
      });
      expect(remembered!.distance).toBeGreaterThan(48);

      // Trying to walk into open sea east now points back to the parked boat instead of demanding wood on a treeless island
      const embark = assessShoreEmbarkation(bot, { x: 45, y: 64, z: 0 });
      expect(embark.action).toBe('use_nearby_boat');
      expect(shouldBlockShoreEmbarkation(embark)).toBe(true);
      if (embark.action === 'use_nearby_boat') {
        expect(embark.boat.entityId).toBe(1255856);
        expect(embark.message).toContain('[-50, 62, 0]');
        expect(embark.message).toContain('不要在无树岛上盲目找木头造船');
        expect(embark.message).toContain('未加载');
        expect(embark.message).not.toContain('"skill":"ride"');
      }

      // Walking back toward the parked boat is allowed
      const goBack = assessShoreEmbarkation(bot, { x: -50, y: 63, z: 0 });
      expect(goBack.action).toBe('proceed');

      // mc_options(water) and travel banner expose parkedBoat
      const opts = minecraftOptionsFromSnapshot({
        realTime: '2026-12-09T11:00:00Z', dimension: 'overworld', position: { x: 0.5, y: 64, z: 0.5 },
        health: 20, food: 20, oxygen: 20, inWater: false, invSynced: true,
        inventory: [{ name: 'oak_planks', count: 4 }], equipment: [], entities: [], vehicle: null,
      } as never, {}, {
        freeSlots: 5, task: null, travelling: false, restriction: null,
        waterCrossing: 'long_water', parkedBoat: remembered,
      });
      const compactWater = compactOptionsForText(readMinecraftOptions(opts, { intent: 'water' })) as any;
      expect(compactWater.context.parkedBoat).toMatchObject({ entityId: 1255856, at: [-50, 62, 0] });
      const banner = renderMinecraftTravelOptions(opts);
      expect(banner).toContain('oak_boat#1255856');
      expect(banner).toContain('[-50, 62, 0]');
      expect(banner).toContain('未加载');

      clearParkedBoat(bot, 1255856);
      expect(recentParkedBoat(bot, 160)).toBeNull();
    } finally {
      detach();
    }
  });

  it('completes skillLook cleanly while mounted without hanging on suspended waitForTicks', async () => {
    vi.useFakeTimers();
    const h = methodHarness('1.21.1');
    rigs.push(h);
    const bot = h.bot as unknown as Bot;
    const lookAt = vi.fn(async () => {});
    const waitForTicks = vi.fn(async () => { throw new Error('waitForTicks should not be called while mounted'); });
    Object.assign(bot, {
      lookAt,
      waitForTicks,
      vehicle: { id: 1255856, name: 'oak_boat' },
    });
    const ctx = { aborted: () => false } as SkillContext;

    const task = skillLook(bot, { skill: 'look', at: [5, 64, 5] }, ctx);
    await vi.advanceTimersByTimeAsync(100);
    const text = await task;
    expect(text).toContain('已原地转头朝向');
    expect(lookAt).toHaveBeenCalledOnce();
    expect(waitForTicks).not.toHaveBeenCalled();

    // Unmounted look still calls waitForTicks(1)
    Object.assign(bot, { vehicle: null, waitForTicks: vi.fn(async () => {}) });
    const standing = await skillLook(bot, { skill: 'look', at: [5, 64, 5] }, ctx);
    expect(standing).toContain('已原地转头朝向');
    expect((bot as any).waitForTicks).toHaveBeenCalledWith(1);
  });

  it('absorbs small water buoyancy forcedMove micro-corrections in skillSwim while aborting on real teleports', async () => {
    vi.useFakeTimers();
    const makePool = () => {
      const h = methodHarness('1.21.1');
      rigs.push(h);
      for (let x = -3; x <= 5; x++) {
        for (let z = -3; z <= 3; z++) {
          h.set(x, 62, z, 'stone');
          for (let y = 63; y <= 65; y++) h.set(x, y, z, 'water');
          h.set(x, 66, z, 'air');
        }
      }
      h.bot.entity.position = new Vec3(0.5, 65.2, 0.5);
      h.bot.entity.onGround = false;
      return h;
    };

    // Case 1: tiny Paper buoyancy correction (0.25 blocks) -> absorbed & swim finishes cleanly
    const h1 = makePool();
    const bot1 = h1.bot as unknown as Bot;
    let done1 = false;
    const swim1 = skillSwim(bot1, { at: [2, 65, 0], maxDurationMs: 12_000 }, { aborted: () => false } as SkillContext)
      .finally(() => { done1 = true; });
    await vi.advanceTimersByTimeAsync(50);
    h1.bot.entity.position.y -= 0.25;
    h1.bot.emit('forcedMove');
    for (let i = 0; i < 260 && !done1; i++) await vi.advanceTimersByTimeAsync(50);
    const receipt = await swim1;
    expect(receipt).toContain('水路');
    expect(h1.bot.entity.position.x).toBeGreaterThan(1.5);

    // Case 2: real server teleport (4 blocks away) -> must abort immediately
    const h2 = makePool();
    const bot2 = h2.bot as unknown as Bot;
    const swim2 = skillSwim(bot2, { at: [3, 65, 0], maxDurationMs: 12_000 }, { aborted: () => false } as SkillContext)
      .then(() => null, (err: Error) => err);
    await vi.advanceTimersByTimeAsync(50);
    h2.bot.entity.position.x -= 4.0;
    h2.bot.emit('forcedMove');
    await vi.advanceTimersByTimeAsync(200);
    const err = await swim2;
    expect(err).toBeInstanceOf(Error);
    expect(err!.message).toContain('服务端修正了位置');
  });

  it('prevents pathfinder from planning >5-block coastal cliff dives into water while preserving <=5-block water entries', () => {
    const h = methodHarness('1.21.1');
    rigs.push(h);
    const bot = h.bot as unknown as Bot;
    Object.assign(bot, {
      supportFeature: (n: string) => bot.registry.supportFeature(n),
      getControlState: (k: string) => h.keys[k],
      isAlive: true,
      health: 20,
    });
    Object.assign(bot.game, { minY: -64, height: 384 });
    Object.assign(bot.world, { getBlockStateId: (p: Vec3) => h.bot.blockAt(p).stateId, getColumn: () => ({}) });

    // 10-block cliff at x=0, y=74 overlooking ocean at x=1, y=64
    h.set(0, 73, 0, 'grass_block');
    for (let y = 65; y <= 76; y++) h.set(1, y, 0, 'air');
    h.set(1, 64, 0, 'water');
    h.set(1, 63, 0, 'water');
    // 4-block drop at x=-1, y=70 into water
    for (let y = 71; y <= 76; y++) h.set(-1, y, 0, 'air');
    h.set(-1, 70, 0, 'water');
    h.set(-1, 69, 0, 'water');

    pathfinder.pathfinder(bot);
    installPathfinderPerf();
    const m = new pathfinder.Movements(bot);
    installNavigationFallCosts(bot, m);

    const cliffDive = (m as any).getLandingBlock(new Move(0, 74, 0, 0, 0), { x: 1, z: 0 });
    expect(cliffDive).toBeNull();

    const safeEntry = (m as any).getLandingBlock(new Move(0, 74, 0, 0, 0), { x: -1, z: 0 });
    expect(safeEntry?.position.y).toBe(70);
  });

  it('exposes top-level position alias on mc.state() alongside snapshot.position', async () => {
    const h = methodHarness('1.21.1');
    rigs.push(h);
    h.bot.entity.position = new Vec3(-170.5, 73, 1160.5);
    const run = h.runner.start({
      name: 'state-position-alias',
      code: 'const s = await mc.state(); return { top: s.position, nested: s.snapshot.position };',
    });
    const end = await methodEnded(h, run.id);
    expect(end.status).toBe('completed');
    const val = end.result as { top: { x: number; y: number; z: number }; nested: { x: number; y: number; z: number } };
    expect(val.top).toEqual(val.nested);
    expect(val.top.x).toBe(-170.5);
    expect(val.top.z).toBe(1160.5);
  });
});
