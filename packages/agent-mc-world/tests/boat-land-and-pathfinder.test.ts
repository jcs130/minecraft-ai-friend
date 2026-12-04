import '../core/dependency-patches.ts';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import pathfinderPkg, { Movements } from 'mineflayer-pathfinder';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Bridge } from '../core/bridge.ts';
import { installPathfinderPerf } from '../core/pathfinder-perf.ts';
import { installPartialBlockStartRepair } from '../core/pathfinder-start.ts';
import { installDoorWaypointRepair } from '../core/path-waypoints.ts';
import { describeSkill } from '../core/receipt.ts';
import { parseSteps } from '../core/skills.ts';
import { boatSurfaceSupport, rideDrive, skillRide } from '../core/skills-interact.ts';
import { stallBlocked, unwedgeBody } from '../core/travel.ts';
import type { SkillContext } from '../core/skill-context.ts';
import { methodHarness } from './method-harness.ts';

afterEach(() => vi.useRealTimers());

function makeCtx(): SkillContext {
  return { aborted: () => false } as SkillContext;
}

describe('boat land guard, explicit allowLand opt-in, and pathfinder boat optimization', () => {
  it('stops default rideDrive at dry land shoreline without climbing ashore and explains options', async () => {
    vi.useFakeTimers();
    const h = methodHarness('1.21.1');
    const bot = h.bot as unknown as Bot;
    h.bot.physicsEnabled = false;
    for (let x = -2; x <= 2; x++) {
      for (let z = -2; z <= 2; z++) h.set(x, 63, z, 'water');
    }
    for (let x = 3; x <= 10; x++) {
      for (let z = -2; z <= 2; z++) h.set(x, 63, z, 'grass_block');
    }
    const vehicle = { id: 21, name: 'jungle_boat', isValid: true, position: new Vec3(0.5, 64, 0.5), width: 1.4, height: 0.6 };
    Object.assign(h.bot, { vehicle });
    try {
      const pending = rideDrive(bot, makeCtx(), { x: 8, y: 64, z: 0 }).catch(err => err);
      await vi.advanceTimersByTimeAsync(10_000);
      const err = await pending;
      expect(err).toBeInstanceOf(Error);
      const msg = String((err as Error).message);
      expect(msg).toContain('默认只在水面和冰面行驶');
      expect(msg).toContain('off":true');
      expect(msg).toContain('recover":true');
      expect(msg).toContain('allowLand:true');
      expect(vehicle.position.x).toBeLessThan(3);
      expect((h.bot as unknown as { vehicle?: unknown }).vehicle).toBe(vehicle);
      expect(boatSurfaceSupport(bot, vehicle.position.x, vehicle.position.y, vehicle.position.z).kind).toBe('water');
    } finally {
      h.close();
    }
  });

  it('allows boats on packed_ice and blue_ice without allowLand', async () => {
    vi.useFakeTimers();
    const h = methodHarness('1.21.1');
    const bot = h.bot as unknown as Bot;
    h.bot.physicsEnabled = false;
    for (let x = -2; x <= 10; x++) {
      for (let z = -2; z <= 2; z++) h.set(x, 63, z, x < 4 ? 'packed_ice' : 'blue_ice');
    }
    const vehicle = { id: 22, name: 'spruce_boat', isValid: true, position: new Vec3(0.5, 64, 0.5), width: 1.4, height: 0.6 };
    Object.assign(h.bot, { vehicle });
    try {
      const pending = rideDrive(bot, makeCtx(), { x: 8, y: 64, z: 0 });
      await vi.advanceTimersByTimeAsync(5_000);
      const res = await pending;
      expect(res).toContain('云杉船');
      expect(vehicle.position.x).toBeGreaterThan(6);
      expect(boatSurfaceSupport(bot, vehicle.position.x, vehicle.position.y, vehicle.position.z).kind).toBe('ice');
    } finally {
      h.close();
    }
  });

  it('supports explicit allowLand:true on flat ground while still refusing 1-block steps', async () => {
    vi.useFakeTimers();
    const h = methodHarness('1.21.1');
    const bot = h.bot as unknown as Bot;
    h.bot.physicsEnabled = false;
    for (let x = -2; x <= 8; x++) {
      for (let z = -2; z <= 2; z++) h.set(x, 63, z, 'grass_block');
    }
    const vehicle = { id: 23, name: 'oak_boat', isValid: true, position: new Vec3(0.5, 64, 0.5), width: 1.4, height: 0.6 };
    Object.assign(h.bot, { vehicle });
    try {
      const flatPending = skillRide(bot, { skill: 'ride', to: [4, 64, 0], allowLand: true }, makeCtx());
      await vi.advanceTimersByTimeAsync(10_000);
      const flatRes = await flatPending;
      expect(flatRes).toContain('停在陆地上');
      expect(flatRes).toContain('entityId=23');
      expect(vehicle.position.x).toBeGreaterThan(1.5);

      // Add a 1-block dirt step across the whole corridor at x=6, y=64
      for (let z = -2; z <= 2; z++) h.set(6, 64, z, 'dirt');
      const climbPending = rideDrive(bot, makeCtx(), { x: 8, y: 65, z: 0 }, { allowLand: true }).catch(err => err);
      await vi.advanceTimersByTimeAsync(10_000);
      const climbErr = await climbPending;
      expect(climbErr).toBeInstanceOf(Error);
      expect(vehicle.position.x).toBeLessThan(6);
    } finally {
      h.close();
    }
  });

  it('validates ride.allowLand in parseSteps and describes it in describeSkill', () => {
    const ok = parseSteps([{ skill: 'ride', to: [10, 64, 10], allowLand: true }], new Set(), new Map());
    expect('error' in ok).toBe(false);
    if (!('error' in ok)) {
      expect(ok.steps[0]).toMatchObject({ skill: 'ride', to: [10, 64, 10], allowLand: true });
      expect(describeSkill(ok.steps[0]!)).toContain('(允许陆地)');
    }

    const badVal = parseSteps([{ skill: 'ride', to: [10, 64, 10], allowLand: false }], new Set(), new Map());
    expect('error' in badVal).toBe(true);

    const badWithOff = parseSteps([{ skill: 'ride', off: true, allowLand: true }], new Set(), new Map());
    expect('error' in badWithOff).toBe(true);

    const badWithoutTo = parseSteps([{ skill: 'ride', target: 'boat', allowLand: true }], new Set(), new Map());
    expect('error' in badWithoutTo).toBe(true);
  });

  it('routes A* around grounded boats while allowing stepping away when already overlapping and ignoring own vehicle', () => {
    const h = methodHarness('1.21.1');
    try {
      const bot = h.bot as unknown as Bot & { world: Record<string, unknown>; game: { minY?: number; height?: number } };
      bot.entity.position = new Vec3(0.5, 64, 0.5);
      Object.assign(bot, {
        isAlive: true,
        supportFeature: (name: string) => h.bot.registry.supportFeature(name),
      });
      Object.assign(bot.game, { minY: -64, height: 384 });
      Object.assign(bot.world, {
        getBlockStateId: (at: Vec3) => h.bot.blockAt(at)!.stateId,
        getColumn: () => ({}),
        raycast: () => null,
      });
      pathfinderPkg.pathfinder(bot);
      installPathfinderPerf();
      installPartialBlockStartRepair(bot);
      installDoorWaypointRepair(bot);

      class TestBridge extends Bridge {
        attach() { (this as unknown as { _bot: Bot })._bot = bot; }
      }
      const bridge = new TestBridge({
        host: 'fixture.test',
        port: 25565,
        username: 'Tester',
        version: '1.21.1',
        viewerPort: 0,
        log: { info() {}, warn() {}, error() {}, debug() {} } as never,
        onSpawn() {},
        onDisconnect() {},
      });
      bridge.attach();

      const boat = {
        id: 88,
        name: 'jungle_boat',
        isValid: true,
        position: new Vec3(4.5, 64, 0.5),
        width: 1.375,
        height: 0.5625,
      };
      bot.entities[88] = boat as never;

      const mv = new Movements(bot);
      mv.canDig = false;
      (bridge as unknown as { applyTuning: (b: Bot, m: Movements) => void }).applyTuning(bot, mv);

      const goal = new pathfinderPkg.goals.GoalBlock(8, 64, 0);
      let path: Array<{ x: number; y: number; z: number }> = [];
      for (const step of bot.pathfinder.getPathFromTo(mv, bot.entity.position, goal, { timeout: 300, tickTimeout: 60 })) {
        if (step?.result?.status === 'success') {
          path = step.result.path;
          break;
        }
      }
      expect(path.length).toBeGreaterThan(0);
      expect(path.some(p => Math.hypot(p.x + 0.5 - 4.5, p.z + 0.5 - 0.5) < 1.0)).toBe(false);

      // Stepping away from an overlapping boat should not be blocked by penalty
      bot.entity.position.set(4.5, 64, 0.5);
      const stepPenalty = (mv as unknown as { exclusionStep: (b: { position: Vec3 }) => number }).exclusionStep;
      const awayCost = stepPenalty.call(mv, { position: new Vec3(3, 64, 0) });
      const towardCost = stepPenalty.call(mv, { position: new Vec3(4, 64, 0) });
      expect(awayCost).toBe(0);
      expect(towardCost).toBeGreaterThan(0);

      // Mounted own vehicle should not trigger avoidance penalty
      (bot as unknown as { vehicle: unknown }).vehicle = boat;
      expect(stepPenalty.call(mv, { position: new Vec3(4, 64, 0) })).toBe(0);
      (bot as unknown as { vehicle: unknown }).vehicle = null;
      expect(stepPenalty.call(mv, { position: new Vec3(4, 64, 0) })).toBeGreaterThan(0);

      // A boat whose keel is over water should not penalize the adjoining dry step.
      h.set(4, 63, 0, 'water');
      boat.position.y = 63.8;
      vi.useFakeTimers();
      vi.advanceTimersByTime(60);
      expect(stepPenalty.call(mv, { position: new Vec3(4, 64, 0) })).toBe(0);
    } finally {
      h.close();
    }
  });

  it('escapes grounded boat during unwedgeBody and includes actionable boat entity info in stallBlocked', async () => {
    const h = methodHarness('1.21.1');
    try {
      for (let x = -2; x <= 2; x++) {
        for (let z = -2; z <= 2; z++) h.set(x, 63, z, 'grass_block');
      }
      h.bot.entity.position.set(0.5, 64.56, 0.5);
      h.bot.entity.onGround = true;
      h.bot.entity.yaw = 0;

      h.bot.entities[301] = {
        id: 301,
        name: 'jungle_boat',
        isValid: true,
        position: new Vec3(0.5, 64, 0.5),
        width: 1.375,
        height: 0.5625,
        passengers: [],
      } as never;

      const pressed: string[] = [];
      const origSetControl = h.bot.setControlState.bind(h.bot);
      h.bot.setControlState = (key: string, value: boolean) => {
        if (value) pressed.push(key);
        origSetControl(key, value);
      };

      const moved = await unwedgeBody(h.bot as unknown as Bot, { aborted: () => false });
      expect(moved).toBeGreaterThan(0.2);
      expect(pressed).not.toContain('sneak');

      h.bot.entity.position.set(0.5, 64, 0.5);
      const errPlain = stallBlocked(
        h.bot as unknown as Bot,
        {
          best: 10,
          now: 10,
          at: { x: 0, y: 64, z: 0 },
          ms: 10_000,
          metric: '水平',
          gate: 'idle',
          wedged: true,
          leg: null,
        },
        0,
      );
      expect(errPlain.message).toContain('entityId=301');
      expect(errPlain.message).toContain('"recover":true');

      h.bot.entities[301] = {
        id: 301,
        name: 'oak_chest_boat',
        isValid: true,
        position: new Vec3(0.5, 64, 0.5),
        width: 1.375,
        height: 0.5625,
        passengers: [],
      } as never;
      const errChest = stallBlocked(
        h.bot as unknown as Bot,
        {
          best: 10,
          now: 10,
          at: { x: 0, y: 64, z: 0 },
          ms: 10_000,
          metric: '水平',
          gate: 'idle',
          wedged: true,
          leg: null,
        },
        0,
      );
      expect(errChest.message).toContain('entityId=301');
      expect(errChest.message).not.toContain('"recover":true');
      Object.assign(h.bot.entities[301]!, { name: 'jungle_boat', passengers: undefined });
      expect(stallBlocked(h.bot as unknown as Bot, {
        best: 10, now: 10, at: { x: 0, y: 64, z: 0 }, ms: 10_000, metric: '水平',
        gate: 'idle', wedged: true, leg: null,
      }).message).not.toContain('"recover":true');
    } finally {
      h.close();
    }
  });

  it('keeps shape-aware clearance when stepping from a boat and the ordinary crouch beside a nonoverlapping one', async () => {
    const h = methodHarness('1.21.1');
    try {
      const controls: string[] = [];
      const setControl = h.bot.setControlState.bind(h.bot);
      h.bot.setControlState = (key: string, value: boolean) => {
        if (value) controls.push(key);
        setControl(key, value);
      };
      h.bot.entity.onGround = true;
      h.bot.entity.position.set(0.5, 64.56, 0.5);
      const hull = { id: 302, name: 'jungle_boat', isValid: true, position: new Vec3(0.5, 64, 0.5), width: 1.375, height: 0.5625 };
      h.bot.entities[302] = hull as never;
      for (let x = -1; x <= 1; x++) {
        for (let z = -1; z <= 1; z++) h.set(x, 66, z, 'stone');
      }
      expect(await unwedgeBody(h.bot as unknown as Bot, { aborted: () => false })).toBe(0);
      expect(controls).toEqual([]);

      h.bot.entity.position.set(0.5, 64, 0.5);
      hull.position.x = 1.8;
      await unwedgeBody(h.bot as unknown as Bot, { aborted: () => false });
      expect(controls).toContain('sneak');
      expect(controls).not.toContain('jump');
    } finally {
      h.close();
    }
  });
});
