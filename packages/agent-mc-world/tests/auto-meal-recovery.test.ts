import type { Bot } from 'mineflayer';
import { afterEach, expect, it, vi } from 'vitest';
import { CombatSession } from '../core/combat.ts';
import { automaticMealStep, routineMeal } from '../core/auto-meal.ts';
import { consumeHeldFood } from '../core/skills-craft.ts';
import { methodHarness } from './method-harness.ts';

const close: Array<() => void> = [];
afterEach(() => {
  for (const fn of close.splice(0)) fn();
  vi.useRealTimers();
});

function rig(food = 15) {
  vi.useFakeTimers();
  const h = methodHarness('1.21.1');
  close.push(h.close);
  const bot = h.bot as unknown as Bot;
  const world = h.world as unknown as { autoEatTick(b: Bot): void; nutritionTick(b: Bot): void };
  const stack = (name: string, count = 1) => ({ name, count, type: bot.registry.itemsByName[name].id });
  const cod = stack('cod', 2), unrelated = stack('stone');
  const bag = [cod, unrelated];
  const consume = vi.fn(async () => {});
  Object.assign(bot, { food, consume, equip: async (item: unknown) => { h.bot.heldItem = item as never; } });
  h.bot.inventory.items = () => bag.filter(s => s.count > 0) as never;
  const tick = () => world.autoEatTick(bot);
  return { ...h, bot, cod, unrelated, bag, stack, consume, tick, observe: () => world.nutritionTick(bot) };
}

it('does not replay unchanged cod across 348 checkpoints, inventory noise, stack splitting and travel', async () => {
  const r = rig();
  r.tick();
  await vi.advanceTimersByTimeAsync(3_000);
  expect(r.consume).toHaveBeenCalledTimes(1);
  r.cod.count = 1;
  r.bag.push(r.stack('cod'));
  for (let i = 0; i < 348; i++) {
    vi.setSystemTime(Date.now() + 30_180);
    r.unrelated.count = 1 + i % 64;
    r.bot.entity.position.x++;
    r.tick();
    r.observe();
  }
  await vi.advanceTimersByTimeAsync(100);
  expect(r.consume).toHaveBeenCalledTimes(1);
  expect(r.exec.status()).toMatchObject({ running: null, waiting: [] });
  const needs = r.host.events.filter(e => e.meta?.nutritionNeed);
  expect(needs).toHaveLength(1);
  expect(needs[0].meta?.nutritionNeed).toMatchObject({ urgency: 'low', routineUnits: 2, pausedRoutineUnits: 2 });
  expect(routineMeal(rig().bot)).toBe('cod');
});

it.each(['quantity', 'hunger'])('resumes on fresh %s evidence and keeps original manual requests usable', async change => {
  const r = rig();
  r.tick();
  await vi.advanceTimersByTimeAsync(3_000);
  expect(routineMeal(r.bot)).toBeNull();
  r.consume.mockImplementationOnce(async () => { r.cod.count--; r.bot.food += 2; });
  const manual = r.exec.submitDetailed([{ skill: 'eat', item: 'cod' }], 'append');
  expect(manual.accepted).toBe(true);
  await vi.advanceTimersByTimeAsync(500);
  expect(r.bot.food).toBe(17);
  r.cod.count = 2;
  r.bot.food = 15;
  expect(routineMeal(r.bot)).toBe('cod');
  vi.setSystemTime(Date.now() + 31_000);
  r.tick();
  await vi.advanceTimersByTimeAsync(3_000);
  expect(routineMeal(r.bot)).toBeNull();
  if (change === 'quantity') r.cod.count++;
  else r.bot.food--;
  vi.setSystemTime(Date.now() + 31_000);
  r.tick();
  await vi.advanceTimersByTimeAsync(100);
  expect(r.consume).toHaveBeenCalledTimes(4);
});

it('changes food promptly in an emergency and shares native rejection evidence with combat', async () => {
  const r = rig(0);
  r.consume.mockRejectedValueOnce(new Error('native timeout'));
  r.tick();
  await vi.advanceTimersByTimeAsync(500);
  const combat = Object.create(CombatSession.prototype) as { combatFood(bot: Bot): { name: string } | null };
  expect(combat.combatFood(r.bot)).toBeNull();
  r.bag.push(r.stack('bread'));
  expect(combat.combatFood(r.bot)?.name).toBe('bread');
  await vi.advanceTimersByTimeAsync(4_500);
  r.tick();
  await vi.advanceTimersByTimeAsync(100);
  expect(r.consume).toHaveBeenCalledTimes(2);
  expect(r.bot.heldItem?.name).toBe('bread');
});

it('does not turn an uncorroborated lost item into permission to consume the remainder', async () => {
  const r = rig();
  r.consume.mockImplementationOnce(async () => { r.cod.count--; });
  r.tick();
  await vi.advanceTimersByTimeAsync(3_000);
  expect(r.cod.count).toBe(1);
  expect(routineMeal(r.bot)).toBeNull();
  r.bag.push(r.stack('pufferfish'));
  expect(routineMeal(r.bot)).toBeNull();
});

it('waits for a stable post-window read before comparing later inventory evidence', async () => {
  const r = rig();
  Object.assign(r.bot, { heldItem: r.cod });
  r.consume.mockImplementationOnce(async () => {
    Object.assign(r.bot, { currentWindow: {} });
    r.cod.count = 0;
  });
  await expect(consumeHeldFood(r.bot, 'cod')).rejects.toMatchObject({ code: 'food-consumption-unconfirmed' });
  r.cod.count = 1;
  Object.assign(r.bot, { currentWindow: null });
  expect(routineMeal(r.bot)).toBeNull();
  r.cod.count++;
  expect(routineMeal(r.bot)).toBe('cod');
});

it('finds a meal behind another checkpoint and rechecks its eligibility before dispatch', async () => {
  const r = rig();
  const hold = r.exec.pauseForEnvironment('test');
  r.exec.submit([{ skill: 'chat', text: '/test' }], 'afterCheckpoint');
  let current = true;
  r.exec.submit([automaticMealStep('cod', () => current)], 'afterCheckpoint');
  expect(r.exec.hasPendingEat()).toBe(true);
  current = false;
  r.exec.resumeAfterEnvironment(hold);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(r.consume).not.toHaveBeenCalled();
  expect(r.exec.status().waiting).toHaveLength(0);
  expect(routineMeal(r.bot)).toBe('cod');
});
