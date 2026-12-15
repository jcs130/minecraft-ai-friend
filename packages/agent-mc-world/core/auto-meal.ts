import type { Bot } from 'mineflayer';
import { carriedItemVariant } from './carried-inventory.ts';
import { itemsInReach } from './inventory.ts';
import { inventoryReadConfirmed } from './inventory-window-sync.ts';
import { itemCustomName } from './item-display.ts';
import { chooseRoutineFood, isRoutineFoodStack, type FoodStack } from './nutrition.ts';
import type { SkillCall } from './skills.ts';

// The same native action serves explicit meals, combat and routine checkpoints.
// This evidence affects automatic selection and advice, never an explicit use.
type Reading = { stock: string; hunger: number; hungerChanged?: boolean };
const unconfirmed = new WeakMap<Bot, Map<string, Reading | null>>();

// A different component variant is new evidence even at the same total count.
// Splitting stacks or moving them between hands is not.
function stockOf(stacks: readonly FoodStack[], item: string): string {
  const totals = new Map<string, number>();
  for (const stack of stacks) {
    if (stack.name !== item || stack.count <= 0) continue;
    const variant = carriedItemVariant(stack, itemCustomName(stack)) ?? '';
    totals.set(variant, (totals.get(variant) ?? 0) + stack.count);
  }
  return JSON.stringify([...totals].sort());
}

function canRead(bot: Bot): boolean {
  return !bot.currentWindow && !bot.inventory.selectedItem && inventoryReadConfirmed(bot)
    && Number.isFinite(bot.food) && bot.food >= 0 && bot.food <= 20 && !(bot.health <= 0);
}

export function pauseAutomaticMeal(bot: Bot, item: string): void {
  const held = unconfirmed.get(bot) ?? new Map<string, Reading | null>();
  // Use the final synchronized totals, including offhand. Ambiguous loss itself
  // must not unlock the next use, and moving a stack between slots changes nothing.
  held.set(item, canRead(bot) ? { stock: stockOf(itemsInReach(bot), item), hunger: bot.food } : null);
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
      const stock = stockOf(stacks, item);
      // After a window interruption the first usable read establishes the baseline.
      if (!read) held.set(item, { stock, hunger: bot.food });
      else if (read.stock !== stock) held.delete(item);
      else if (!read.hungerChanged && read.hunger !== bot.food) held.set(item, { ...read, hungerChanged: true });
    }
    // Hunger can change because another meal succeeded. Keep the failed stock
    // behind fresh ordinary food for both routine and combat selection.
    // Special supplies such as a low-health golden apple serve a different need.
    const foods = bot.registry?.foodsByName ?? {};
    const ordinary = new Set(stacks.filter(stack => isRoutineFoodStack(stack, foods)).map(stack => stack.name));
    const alternative = [...ordinary].some(name => !held.has(name));
    const paused = new Set<string>();
    for (const [item, read] of held) {
      if (!read?.hungerChanged || (alternative && ordinary.has(item))) paused.add(item);
    }
    return paused;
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
