import type { Bot } from 'mineflayer';
import { itemsInReach } from './inventory.ts';
import { inventoryReadConfirmed } from './inventory-window-sync.ts';
import { chooseRoutineFood, type FoodStack } from './nutrition.ts';
import type { SkillCall } from './skills.ts';

// The same native action serves explicit meals, combat and routine checkpoints.
// This evidence affects automatic selection and advice, never an explicit use.
type Reading = { count: number; hunger: number };
const unconfirmed = new WeakMap<Bot, Map<string, Reading | null>>();

function amount(stacks: readonly FoodStack[], item: string): number {
  return stacks.reduce((n, s) => n + (s.name === item ? s.count : 0), 0);
}

function canRead(bot: Bot): boolean {
  return !bot.currentWindow && !bot.inventory.selectedItem && inventoryReadConfirmed(bot)
    && Number.isFinite(bot.food) && bot.food >= 0 && bot.food <= 20 && !(bot.health <= 0);
}

export function pauseAutomaticMeal(bot: Bot, item: string): void {
  const held = unconfirmed.get(bot) ?? new Map<string, Reading | null>();
  // Use the final synchronized totals, including offhand. Ambiguous loss itself
  // must not unlock the next use, and moving a stack between slots changes nothing.
  held.set(item, canRead(bot) ? { count: amount(itemsInReach(bot), item), hunger: bot.food } : null);
  unconfirmed.set(bot, held);
}

export function confirmMeal(bot: Bot, item: string): void {
  unconfirmed.get(bot)?.delete(item);
}

export function pausedMeals(bot: Bot, stacks: readonly FoodStack[], options?: { readOnly: boolean }): Set<string> {
  const saved = unconfirmed.get(bot);
  if (!saved?.size) return new Set();
  // A dry run can describe the current pause without committing a new baseline or clearing evidence.
  const held = options?.readOnly ? new Map(saved) : saved;
  if (canRead(bot)) {
    for (const [item, read] of held) {
      const count = amount(stacks, item);
      // After a window interruption the first usable read establishes the baseline.
      if (!read) held.set(item, { count, hunger: bot.food });
      else if (read.hunger !== bot.food || read.count !== count) held.delete(item);
    }
  }
  return new Set(held.keys());
}

export function routineMeal(bot: Bot): string | null {
  if (!canRead(bot)) return null;
  const stacks = itemsInReach(bot);
  const held = pausedMeals(bot, stacks);
  return chooseRoutineFood(bot.food, stacks.filter(s => !held.has(s.name)), bot.registry?.foodsByName ?? {});
}

// Preserve the public eat call shape. A combat meal or policy change while
// waiting for the checkpoint can invalidate this automatic request before use.
const checks = new WeakMap<SkillCall, () => boolean>();

export function automaticMealStep(item: string, current: () => boolean): SkillCall {
  const step: SkillCall = { skill: 'eat', item };
  checks.set(step, current);
  return step;
}

export function mealStillNeeded(step: SkillCall): boolean {
  return checks.get(step)?.() ?? true;
}
