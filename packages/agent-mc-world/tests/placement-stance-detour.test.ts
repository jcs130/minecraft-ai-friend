import type { Bot } from 'mineflayer';
import pathfinder from 'mineflayer-pathfinder';
import { afterEach, expect, it, vi } from 'vitest';
import { Vec3 } from 'vec3';
import { methodHarness } from './method-harness.ts';
import { gotoPlaceable, usableVisibleReference } from '../core/placement.ts';
import { placementApproach } from '../core/placement-approach.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { skillBuild } from '../core/skills-build.ts';
import type { SkillContext } from '../core/skill-context.ts';

const rigs: ReturnType<typeof methodHarness>[] = [];
afterEach(() => {
  for (const h of rigs.splice(0)) { h.close(); h.bot.emit('end', 'fixture'); }
  vi.useRealTimers();
});

function scenario(version = '1.21.1', material = 'crafting_table') {
  vi.useFakeTimers();
  const h = methodHarness(version); rigs.push(h);
  const bot = h.bot as unknown as Bot;
  const click = vi.fn(async (ref: { position: Vec3 }, face: Vec3) => {
    const target = ref.position.plus(face);
    h.set(target.x, target.y, target.z, material);
  });
  const item = { name: material, type: bot.registry.itemsByName[material].id, count: 1 };
  Object.assign(bot, { supportFeature: (name: string) => bot.registry.supportFeature(name),
    heldItem: item, placeBlock: click, dig: vi.fn(), _cortiPlaceGuarded: true });
  bot.inventory.items = (() => [item]) as never;
  Object.assign(bot.game, { minY: -64, height: 384 });
  Object.assign(bot.world, { getBlockStateId: (at: Vec3) => bot.blockAt(at)!.stateId, getColumn: () => ({}) });
  h.set(0, 64, 1, 'cobblestone');
  h.set(0, 65, 1, 'cobblestone');
  pathfinder.pathfinder(bot);
  const target = { x: 0, y: 64, z: 2 };
  const diag = vi.fn();
  const ctx = { aborted: () => false, diag: { write: diag } } as unknown as SkillContext;
  const run = () => skillBuild(bot, { skill: 'build', anchors: [[0, 64, 2]], material }, ctx);
  return { h, bot, target, click, diag, run, ctx };
}

it.each(['1.21.1', '1.21.11'])('walks around an occluding wall and clicks once on the stable floor (%s)', async version => {
  const { h, bot, target, click, diag, run } = scenario(version);
  if (version === '1.21.11') h.set(0, 65, 1, 'air'); // A single low wall also hides the floor face.
  expect(usableVisibleReference(bot, target, 'up')).toBeNull();
  const work = run().catch(err => err);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(await work).toContain('放下了工作台');
  expect(diag).toHaveBeenCalledWith(expect.objectContaining({ event: 'build-stance-detour' }));
  expect(bot.dig).not.toHaveBeenCalled();
  expect(click).toHaveBeenCalledTimes(1);
  expect(click.mock.calls[0][1]).toEqual(new Vec3(0, 1, 0));
  expect(bot.blockAt(new Vec3(0, 64, 1))?.name).toBe('cobblestone');
  expect(bot.blockAt(new Vec3(0, 64, 2))?.name).toBe('crafting_table');
  expect(bot.pathfinder.movements.canDig).toBe(true);
});

it('retains the explicit requested face in a blueprint and never digs the occluder', async () => {
  const { bot, click, diag, ctx } = scenario();
  const work = skillBuild(bot, { skill: 'build', on: [{ at: [0, 63, 2], face: 'up' }], material: 'crafting_table' },
    ctx, undefined, { inBlueprint: true }).catch(err => err);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(await work).toContain('放下了工作台');
  expect(diag).toHaveBeenCalledWith(expect.objectContaining({ event: 'build-stance-detour' }));
  expect(click).toHaveBeenCalledTimes(1);
  expect(click.mock.calls[0][1]).toEqual(new Vec3(0, 1, 0));
  expect(bot.dig).not.toHaveBeenCalled();
});

it('finds an entrance beyond the short straight-line radius without cutting the wall', async () => {
  const { bot, click, diag, ctx, h } = scenario();
  for (let x=-5; x<=5; x++) for (const y of [64,65]) h.set(x,y,1,'cobblestone');
  const work = skillBuild(bot,{skill:'build',on:[{at:[0,63,2],face:'up'}],material:'crafting_table'},
    ctx, undefined, {inBlueprint:true}).catch(err => err);
  await vi.advanceTimersByTimeAsync(8_000);
  expect(await work).toContain('放下了工作台');
  const detour = diag.mock.calls.find(([row])=>row.event==='build-stance-detour')?.[0];
  expect(detour.data.steps).toBeGreaterThan(6);
  expect(detour.data.steps).toBeLessThanOrEqual(16);
  expect(detour.data.stance.z).toBeGreaterThan(1);
  expect(bot.dig).not.toHaveBeenCalled();
  expect(click).toHaveBeenCalledTimes(1);
  expect(bot.pathfinder.movements.canDig).toBe(true);
});

it.each([
  ['air', 63, '施工换位后实测仍无可点击面'],
  ['crafting_table', 64, '施工换位时目标格已变化'],
] as const)('checks the live site again after moving when the grid changes to %s', async (name, y, hint) => {
  const { bot, click, run, h } = scenario();
  vi.spyOn(bot.pathfinder, 'goto').mockImplementation(async goal => {
    expect(goal).toBeInstanceOf(pathfinder.goals.GoalBlock);
    const cell = goal as InstanceType<typeof pathfinder.goals.GoalBlock>;
    bot.entity.position = new Vec3(cell.x + .5, cell.y, cell.z + .5);
    h.set(0, y, 2, name);
  });
  await expect(run()).rejects.toThrow(hint);
  expect(click).not.toHaveBeenCalled();
  expect(bot.pathfinder.movements.canDig).toBe(true);
});

it('drops the walk-only lease after cancellation and sends no placement', async () => {
  const { bot, click, run, ctx } = scenario();
  let cancelled = false;
  ctx.aborted = () => cancelled;
  vi.spyOn(bot.pathfinder, 'goto').mockImplementation(async () => {
    expect(bot.pathfinder.movements.canDig).toBe(false);
    expect(bot.pathfinder.movements.scafoldingBlocks).toEqual([]);
    cancelled = true;
  });
  await expect(run()).rejects.toThrow();
  expect(click).not.toHaveBeenCalled();
  expect(bot.pathfinder.movements.canDig).toBe(true);
  expect(bot.pathfinder.movements.scafoldingBlocks.length).toBeGreaterThan(0);
});

it.each([false, true])('excludes a failed stance across independent tasks (first attempt blueprint=%s)', async blueprint => {
  const { bot, run, ctx, target, click, diag } = scenario('1.21.11');
  const savedParkour = bot.pathfinder.movements.allowParkour;
  const go = vi.spyOn(bot.pathfinder, 'goto').mockImplementationOnce(async () => {
    expect(bot.pathfinder.movements.canDig).toBe(false);
    expect(bot.pathfinder.movements.allowParkour).toBe(false);
    throw new Error('route obstructed');
  });
  const step = () => skillBuild(bot, { skill: 'build', on: [{ at: [0, 63, 2], face: 'up' }],
    material: 'crafting_table' }, { ...ctx, taskId: 2 }, undefined, { inBlueprint: true });
  await expect((blueprint ? step : run)()).rejects.toThrow('重新探查其他站位');
  expect(click).not.toHaveBeenCalled();
  const first = go.mock.calls[0][0] as InstanceType<typeof pathfinder.goals.GoalBlock>;
  expect(placementApproach(bot, target, 'crafting_table').excluded(first)).toBe(true);
  const second = (blueprint ? run : step)().catch(error => error);
  await vi.advanceTimersByTimeAsync(7_000);
  expect(await second).toContain('放下了工作台');
  const stances = diag.mock.calls.filter(([row]) => row.event === 'build-stance-detour').map(([row]) => row.data);
  expect(stances.map(s => s.replan)).toEqual([false, true]);
  expect(stances[0].stance).not.toEqual(stances[1].stance);
  expect(bot.pathfinder.movements.allowParkour).toBe(savedParkour);
  expect(bot.dig).not.toHaveBeenCalled();
  expect(click).toHaveBeenCalledTimes(1);
});

it('never repeats the failed generic approach through a wall, but probes a new entrance immediately', async () => {
  const { h, bot, run, click } = scenario();
  // Only a single enclosed pocket has a view of the target.
  for (const [x, z] of [[-1,2],[1,2],[-1,3],[1,3],[0,4]]) {
    for (const y of [64,65,66]) h.set(x, y, z, 'cobblestone');
  }
  for (const z of [2,3]) h.set(0,67,z,'cobblestone');
  const go = vi.spyOn(bot.pathfinder, 'goto').mockRejectedValueOnce(new Error('no progress'));
  await expect(run()).rejects.toThrow('当前路线');
  await expect(run()).rejects.toThrow('已跳过原失败路线');
  expect(go).toHaveBeenCalledTimes(1);
  expect(click).not.toHaveBeenCalled();
  h.set(0,64,4,'air'); h.set(0,65,4,'air');
  const third = run().catch(error => error);
  await vi.advanceTimersByTimeAsync(7_000);
  expect(await third).toContain('放下了工作台');
  expect(go.mock.calls[1][0]).toBeInstanceOf(pathfinder.goals.GoalBlock);
  expect(click).toHaveBeenCalledTimes(1);
  expect(bot.dig).not.toHaveBeenCalled();
});

it('forgets approach failures after terrain changes, expiry or a change of actual world', async () => {
  const { h, bot, target } = scenario();
  const dispose = installWorldIdentity(bot);
  bot._client.emit('login', { worldName: 'minecraft:one' });
  const attempt = () => placementApproach(bot, target, 'furnace');
  const feet = { x: 2, y: 64, z: 2 };
  attempt().failed(feet);
  expect(attempt().excluded(feet)).toBe(true);
  expect(placementApproach(bot, target, 'chest').retry).toBe(false);
  h.set(2, 63, 2, 'dirt');
  expect(attempt().excluded(feet)).toBe(false);
  attempt().failed(feet);
  h.set(0, 63, 2, 'dirt');
  expect(attempt().retry).toBe(false);
  attempt().failed(feet);
  vi.setSystemTime(Date.now() + 59_000);
  expect(attempt().retry).toBe(true);
  attempt().failed(feet);
  vi.setSystemTime(Date.now() + 2_000);
  expect(attempt().retry).toBe(false);
  attempt().failed(feet);
  const inFlight = attempt();
  bot._client.emit('respawn', { worldName: 'minecraft:two' });
  expect(inFlight.failed(feet)).toBe(false);
  expect(attempt().retry).toBe(false);
  dispose();
});

it('places a furnace inside a raised room via its side entrance after a failed direct approach', async () => {
  const { h, bot, ctx, diag, click } = scenario('1.21.11', 'furnace');
  for (let x = -4; x <= 4; x++) for (let z = 1; z <= 7; z++) {
    const wall = (Math.abs(x) === 4 || z === 1 || z === 7) && !(x === 4 && z === 4);
    h.set(x, 64, z, 'stone');
    if (wall) for (const y of [65, 66, 67]) h.set(x, y, z, 'cobblestone');
  }
  const target = { x: 0, y: 65, z: 2 };
  expect(usableVisibleReference(bot, target, 'up')).toBeNull();
  placementApproach(bot, target, 'furnace').failed();
  const work = skillBuild(bot, { skill: 'build', anchors: [[0,65,2]], material: 'furnace' }, ctx)
    .catch(err => err);
  await vi.advanceTimersByTimeAsync(9_000);
  expect(await work).toContain('放下了熔炉');
  const stance = diag.mock.calls.find(([row]) => row.event === 'build-stance-detour')?.[0].data.stance;
  expect(stance.y).toBe(65);
  expect(stance.z).toBeGreaterThan(1);
  expect(stance.x).toBeLessThanOrEqual(4);
  expect(click).toHaveBeenCalledTimes(1);
  expect(click.mock.calls[0][1]).toEqual(new Vec3(0, 1, 0));
  expect(bot.blockAt(new Vec3(0,65,2))?.name).toBe('furnace');
  expect(bot.dig).not.toHaveBeenCalled();
});

function farDoorRoom(door: boolean) {
  const fixture = scenario('1.21.11', 'furnace');
  for (let x = -4; x <= 4; x++) for (let z = 1; z <= 10; z++) {
    if (Math.abs(x) < 4 && z > 1 && z < 10) continue;
    for (const y of [64, 65, 66]) {
      if (door && x === 0 && z === 10 && y < 66) continue;
      fixture.h.set(x, y, z, 'cobblestone');
    }
  }
  return fixture;
}

it('routes to the opposite doorway on the first blueprint furniture attempt', async () => {
  const { bot, target, ctx, diag, click } = farDoorRoom(true);
  const go = vi.spyOn(bot.pathfinder, 'goto');
  const work = gotoPlaceable(bot, { cell: target, face: 'up', inBlueprint: true }, ctx, undefined, 'furnace');
  await vi.advanceTimersByTimeAsync(11_000);
  expect(await work).toBe(true);
  const route = diag.mock.calls.find(([row]) => row.event === 'build-stance-detour')?.[0].data;
  expect(route.steps).toBeGreaterThan(16);
  expect(route.steps).toBeLessThanOrEqual(28);
  expect(route.stance.z).toBeGreaterThan(1);
  expect(route.replan).toBe(false);
  expect(go).toHaveBeenCalledTimes(1);
  expect(go.mock.calls[0][0]).toBeInstanceOf(pathfinder.goals.GoalBlock);
  expect(usableVisibleReference(bot, target, 'up')).not.toBeNull();
  expect(bot.dig).not.toHaveBeenCalled();
  expect(click).not.toHaveBeenCalled();
});

it('does not walk to a generic exterior ray when the room has no entrance', async () => {
  const { bot, target, ctx, click } = farDoorRoom(false);
  const go = vi.spyOn(bot.pathfinder, 'goto');
  const blocked = vi.fn();
  await expect(gotoPlaceable(bot, { cell: target, face: 'up', inBlueprint: true }, ctx, blocked, 'barrel'))
    .resolves.toBe(false);
  expect(blocked.mock.calls[0][0].message).toContain('未找到能走到并看清指定贴面的室内站位');
  expect(go).not.toHaveBeenCalled();
  expect(bot.dig).not.toHaveBeenCalled();
  expect(click).not.toHaveBeenCalled();
  expect(bot.pathfinder.movements.canDig).toBe(true);
});

it('drops a room approach on a world change without saving the stale endpoint', async () => {
  const { bot, target, ctx, click } = scenario('1.21.11', 'barrel');
  const dispose = installWorldIdentity(bot);
  try {
    bot._client.emit('login', { worldName: 'minecraft:one' });
    const go = vi.spyOn(bot.pathfinder, 'goto').mockImplementation(async () => {
      expect(bot.pathfinder.movements.canDig).toBe(false);
      bot._client.emit('respawn', { worldName: 'minecraft:two' });
      throw new Error('original route interrupted by world transfer');
    });
    await expect(gotoPlaceable(bot, { cell: target, face: 'up', inBlueprint: true }, ctx, undefined, 'barrel'))
      .rejects.toMatchObject({ code: expect.stringMatching(/^(execution-context-changed|navigation-location-changed)$/) });
    expect(go).toHaveBeenCalledTimes(1);
    expect(placementApproach(bot, target, 'barrel').retry).toBe(false);
    expect(bot.pathfinder.movements.canDig).toBe(true);
    expect(click).not.toHaveBeenCalled();
  } finally {
    dispose();
  }
});
