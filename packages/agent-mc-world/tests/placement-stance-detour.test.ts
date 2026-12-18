import type { Bot } from 'mineflayer';
import pathfinder from 'mineflayer-pathfinder';
import { afterEach, expect, it, vi } from 'vitest';
import { Vec3 } from 'vec3';
import { methodHarness } from './method-harness.ts';
import { usableVisibleReference } from '../core/placement.ts';
import { skillBuild } from '../core/skills-build.ts';
import type { SkillContext } from '../core/skill-context.ts';

const rigs: ReturnType<typeof methodHarness>[] = [];
afterEach(() => {
  for (const h of rigs.splice(0)) { h.close(); h.bot.emit('end', 'fixture'); }
  vi.useRealTimers();
});

function scenario(version = '1.21.1') {
  vi.useFakeTimers();
  const h = methodHarness(version); rigs.push(h);
  const bot = h.bot as unknown as Bot;
  const click = vi.fn(async (ref: { position: Vec3 }, face: Vec3) => {
    const target = ref.position.plus(face);
    h.set(target.x, target.y, target.z, 'crafting_table');
  });
  const item = { name: 'crafting_table', type: bot.registry.itemsByName.crafting_table.id, count: 1 };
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
  const run = () => skillBuild(bot, { skill: 'build', anchors: [[0, 64, 2]], material: 'crafting_table' }, ctx);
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
