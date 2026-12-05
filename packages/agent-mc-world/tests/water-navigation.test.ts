import '../core/dependency-patches.ts';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { performance } from 'node:perf_hooks';
import pathfinderPkg from 'mineflayer-pathfinder';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installPathfinderPerf } from '../core/pathfinder-perf.ts';
import { installPartialBlockStartRepair } from '../core/pathfinder-start.ts';
import { installDoorWaypointRepair } from '../core/path-waypoints.ts';
import { goals, installTreadWater, writeStallProbe } from '../core/travel.ts';
import { repairWaterWaypoints } from '../core/water-navigation.ts';
import { methodHarness } from './method-harness.ts';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
const fixtures: ReturnType<typeof methodHarness>[] = [];
afterEach(() => { for (const h of fixtures.splice(0)) h.close(); });

/** The same 1.21.1 registry, pinned pathfinder and collision physics as the client. */
function pool(plant: 'water' | 'kelp' | 'tall_seagrass') {
  const h = methodHarness('1.21.1'); fixtures.push(h);
  for (let x = -2; x <= 2; x++) for (let z = -7; z <= 2; z++) {
    h.set(x, 64, z, plant === 'water' ? 'water' : plant === 'kelp' ? 'kelp_plant' : 'tall_seagrass');
    h.set(x, 65, z, plant);
  }
  for (let x = -3; x <= 3; x++) for (let z = -8; z <= 3; z++) {
    if (Math.abs(x) !== 3 && z !== -8 && z !== 3) continue;
    for (let y = 64; y <= 67; y++) h.set(x, y, z, 'stone');
  }
  Object.assign(h.bot, { supportFeature: (name: string) => h.bot.registry.supportFeature(name),
    getControlState: (key: string) => h.keys[key], isAlive: true });
  Object.assign(h.bot.game, { minY: -64, height: 384 });
  Object.assign(h.bot.world, { getBlockStateId: (at: Vec3) => h.bot.blockAt(at).stateId,
    getColumn: () => ({}) });
  h.bot.entity.position = new Vec3(.5, 65.3, .5); h.bot.entity.onGround = false;
  const bot = h.bot as unknown as Bot;
  pathfinderPkg.pathfinder(bot); installPathfinderPerf(); installPartialBlockStartRepair(bot);
  const movements = bot.pathfinder.movements;
  movements.canDig = false; movements.allowParkour = false; movements.allow1by1towers = false;
  movements.scafoldingBlocks = []; bot.pathfinder.thinkTimeout = 250; bot.pathfinder.tickTimeout = 5;
  installTreadWater(bot); installDoorWaypointRepair(bot);
  return { ...h, bot, movements };
}

it.each(['water', 'kelp', 'tall_seagrass'] as const)('plans %s as a water route without lowering executable waypoints or inventing support', plant => {
  const h = pool(plant);
  let result: ReturnType<typeof h.bot.pathfinder.getPathTo> | undefined;
  for (const probe of h.bot.pathfinder.getPathFromTo(h.movements, h.bot.entity.position,
    new pathfinderPkg.goals.GoalBlock(0, 65, -5), { timeout: 500, tickTimeout: 10 })) result = probe.result;
  expect(result).toBeDefined();
  if (!result) return;
  expect(result.status, JSON.stringify({ status: result.status, time: result.time,
    visitedNodes: result.visitedNodes, generatedNodes: result.generatedNodes, path: result.path })).toBe('success');
  expect(result.path.length).toBeGreaterThan(0);
  expect(result.path.every(p => p.y === 65 && !p.toBreak.length && !p.toPlace.length), JSON.stringify(result.path)).toBe(true);
});

it.each(['water', 'kelp', 'tall_seagrass'] as const)('crosses the actual %s pool with passive treading installed', async plant => {
  const h = pool(plant), from = h.bot.entity.position.clone();
  let reached = false;
  h.bot.on('goal_reached', () => { reached = true; });
  h.bot.pathfinder.setGoal(new pathfinderPkg.goals.GoalBlock(0, 65, -5));
  for (let i = 0; i < 200 && !reached; i++) await vi.advanceTimersByTimeAsync(50);
  expect(reached, JSON.stringify({ from, at: h.bot.entity.position, keys: h.keys })).toBe(true);
  expect(h.bot.entity.position.z).toBeLessThan(-4);
  // Reaching the path cell can coincide with a surface bob slightly below y=65.
  // Verify the actual breathing space, rather than an arbitrary phase of that bob.
  expect(h.bot.blockAt(h.bot.entity.position.offset(0, 1.62, 0)).name).toBe('air');
  expect(h.bot.physicsEnabled).toBe(true);
});

it.each([true, false])('releases only the passive jump when a route takes over before the next tick (%s)', moving => {
  const h = pool('water');
  h.set(0, 66, 0, 'water');
  h.bot.entity.position.y = 65.1;
  installTreadWater(h.bot)();
  let stopOnTick = false;
  const stop = () => {
    if (!stopOnTick) return;
    // Pathfinder has already run in this emission. The old listener is still in
    // EventEmitter's dispatch snapshot even after dispose() removes it.
    expect(h.bot.pathfinder.isMoving()).toBe(moving);
    if (moving) h.bot.setControlState('jump', true);
    dispose();
    expect(h.keys.jump).toBe(moving);
  };
  h.bot.on('physicsTick', stop);
  const dispose = installTreadWater(h.bot, () => true);
  h.bot.emit('physicsTick');
  expect(h.keys.jump).toBe(true);
  if (moving) h.bot.pathfinder.setGoal(new pathfinderPkg.goals.GoalBlock(0, 65, -5));
  stopOnTick = true;
  h.bot.emit('physicsTick');
  h.bot.off('physicsTick', stop);
  expect(h.keys.jump).toBe(moving);
});

it('keeps a partial executable water path separate from the live A* frontier across compute slices', () => {
  const h = pool('water'), neighbors = h.movements.getNeighbors.bind(h.movements);
  h.movements.getNeighbors = node => {
    const result = neighbors(node), until = performance.now() + 2;
    // Force real time slicing rather than relying on machine load to expose it.
    while (performance.now() < until) { /* one short search slice */ }
    return result;
  };
  let partials = 0, status = '';
  for (const { result, astarContext } of h.bot.pathfinder.getPathFromTo(h.movements, h.bot.entity.position,
    new pathfinderPkg.goals.GoalBlock(0, 65, -5), { timeout: 1000, tickTimeout: 1 })) {
    status = result.status;
    if (status !== 'partial' || !result.path.length) continue;
    partials++;
    const node = (astarContext as unknown as { bestNode: { data: { x:number;y:number;z:number } } }).bestNode.data;
    expect([node.x, node.y, node.z].every(Number.isInteger)).toBe(true);
    expect(result.path.at(-1)).not.toBe(node);
  }
  expect(partials).toBeGreaterThan(0);
  expect(status).toBe('success');
});

it('does not infer an original water cell from a missing hash or future construction', () => {
  const h = pool('kelp');
  const unknown = { x:.5, y:64, z:.5 };
  const future = { x:.5, y:64, z:.5, hash:'0,65,0', toPlace:[{}] };
  const after = { x:.5, y:64, z:-.5, hash:'0,65,-1' };
  expect(repairWaterWaypoints(h.bot,[unknown,future,after])).toBe(0);
  expect(after.y).toBe(64);
});

it('captures actual accessor-backed movement keys in the stalled-water evidence', () => {
  const h = pool('water'), keys = {};
  Object.defineProperty(keys,'jump',{get:()=>true,enumerable:false});
  Object.defineProperty(keys,'forward',{get:()=>false,enumerable:false});
  Object.assign(h.bot,{controlState:keys});
  let captured: Record<string,unknown> | undefined;
  writeStallProbe(h.bot,{taskId:1,diag:{write:(row: {data:Record<string,unknown>})=>{captured=row.data;}}} as never,
    new goals.GoalBlock(0,66,-5),'stall');
  expect(captured?.controlState).toMatchObject({jump:true,forward:false,sneak:null});
});

it.each([false, true])('retains the planned swim height when live A* resumes (passive ascent %s)', async enabled => {
  const h = pool('tall_seagrass');
  installTreadWater(h.bot, () => enabled);
  const neighbors = h.movements.getNeighbors.bind(h.movements);
  let first = true;
  h.movements.getNeighbors = node => {
    const result = neighbors(node);
    if (first) {
      first = false;
      const until = performance.now() + 12;
      while (performance.now() < until) { /* exceed the real 5ms search slice once */ }
    }
    return result;
  };
  const updates: Array<{ status: string; y?: number }> = [];
  h.bot.on('path_update', result => updates.push({ status: result.status, y: result.path.at(-1)?.y }));
  let reached = false;
  h.bot.on('goal_reached', () => { reached = true; });
  h.bot.pathfinder.setGoal(new pathfinderPkg.goals.GoalBlock(0, 65, -5));
  for (let i = 0; i < 200 && !reached; i++) await vi.advanceTimersByTimeAsync(50);
  expect(updates.some(p => p.status === 'partial')).toBe(true);
  expect(updates.at(-1)).toEqual({ status: 'success', y: 65 });
  expect(reached).toBe(true);
  expect(h.bot.blockAt(h.bot.entity.position.offset(0, 1.62, 0)).name).toBe('air');
});

it('repairs only the original wet cell, including intentional descent, and leaves unloaded cells alone', () => {
  const h = pool('kelp');
  const dive = { x:.5, y:63, z:.5, hash:'0,64,0' };
  expect(repairWaterWaypoints(h.bot, [dive])).toBe(1);
  expect(dive.y).toBe(64);
  const unknown = { x:.5, y:63, z:.5, hash:'0,64,0' };
  expect(repairWaterWaypoints({ blockAt: () => null }, [unknown])).toBe(0);
  expect(unknown.y).toBe(63);
});
