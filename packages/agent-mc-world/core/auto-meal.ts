import type { Bot } from 'mineflayer';
import { carriedItemVariant } from './carried-inventory.ts';
import { itemsInReach } from './inventory.ts';
import { inventoryReadConfirmed } from './inventory-window-sync.ts';
import { itemCustomName } from './item-display.ts';
import { chooseRoutineFood, isRoutineFoodStack, type FoodStack } from './nutrition.ts';
import type { SkillCall } from './skills.ts';

// The same native action serves explicit meals, combat and routine checkpoints.
// A server item can share a vanilla food id without being consumable. A hunger
// change alone does not make a previously refused custom stack usable.
type Reading = { stock: string; hunger: number; hungerChanged?: boolean;
  namedNoDebit?: { attempts: number; at: number } };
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

export function pauseAutomaticMeal(bot: Bot, item: string, noDebit = false): void {
  const held = unconfirmed.get(bot) ?? new Map<string, Reading | null>();
  // Use the final synchronized totals, including offhand. Ambiguous loss itself
  // must not unlock the next use, and moving a stack between slots changes nothing.
  if (canRead(bot)) {
    const stacks = itemsInReach(bot);
    const stock = stockOf(stacks, item);
    const matching = stacks.filter(s => s.name === item && s.count > 0);
    const prior = held.get(item);
    const refusal = prior?.stock === stock ? prior.namedNoDebit : undefined;
    const namedNoDebit = noDebit && matching.length && matching.every(s => itemCustomName(s))
      ? { attempts: 1 + (refusal?.attempts ?? 0), at: Date.now() } : refusal;
    held.set(item, { stock, hunger: bot.food, ...(namedNoDebit ? { namedNoDebit } : {}) });
  } else held.set(item, null);
  unconfirmed.set(bot, held);
}

/** A new explicit attempt is possible after a short backoff. Never infer
 * permanent inedibility. A new stock fingerprint opens it immediately. */
export function namedMealRetryMs(bot: Bot, item: string, stacks: readonly FoodStack[], now = Date.now()): number {
  const read = unconfirmed.get(bot)?.get(item);
  if (!read?.namedNoDebit || read.namedNoDebit.attempts < 2 || now < read.namedNoDebit.at ||
      !canRead(bot) || read.stock !== stockOf(stacks, item)) return 0;
  return Math.max(0, read.namedNoDebit.at + 60_000 - now);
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
      if (read?.namedNoDebit || !read?.hungerChanged || (alternative && ordinary.has(item))) paused.add(item);
    }
    return paused;
  }
  return new Set(held.keys());
}

/** A confirmed inventory is evidence of stock only. A routine item is not a consumption receipt. */
export function mealSnapshot(bot: Bot, synced: boolean) {
  if (!synced || !bot.inventory || !Number.isInteger(bot.food) || bot.food < 0 || bot.food > 17 || !canRead(bot)) return;
  const foods = bot.registry?.foodsByName;
  if (!foods || !Object.keys(foods).length) return;
  const stacks = itemsInReach(bot), held = pausedMeals(bot, stacks, { readOnly: true });
  let candidates = 0, paused = 0;
  const routine: FoodStack[] = [];
  for (const stack of stacks) {
    if (!Number.isSafeInteger(stack.count) || stack.count < 1 || !isRoutineFoodStack(stack, foods)) continue;
    if (held.has(stack.name)) paused += stack.count;
    else {
      candidates += stack.count;
      if (/^[a-z_]{1,26}$/.test(stack.name) && !itemCustomName(stack)) routine.push(stack);
    }
  }
  // Never ask the emergency selector to pick from the full inventory here.
  const item = chooseRoutineFood(bot.food, routine, foods) ?? routine[0]?.name;
  return { food: bot.food, candidates, paused, item };
}

/** Keep the low-food wake independent of the optional live stock hint. */
export function mealReadiness(bot: Bot, synced: boolean) {
  if (bot.food > 6) return;
  const sample = mealSnapshot(bot, synced);
  return sample && { food: sample.food, candidates: sample.candidates, paused: sample.paused };
}

export function routineMeal(bot: Bot, recovering = false, reserve?: ReadonlyMap<string,number>): string | null {
  if (!canRead(bot)) return null;
  const stacks = itemsInReach(bot);
  const held = pausedMeals(bot, stacks);
  const foods = bot.registry?.foodsByName ?? {};
  const available=stacks.filter(s=>!held.has(s.name));
  // At 17/20 an injured player still cannot regenerate naturally. Prefer
  // spare food, but a goal must not prevent a life-saving meal.
  const hunger = recovering && bot.food===17 ? 16 : bot.food;
  if (reserve?.size) {
    const counts = new Map<string, number>();
    for (const s of available) counts.set(s.name,(counts.get(s.name)??0)+s.count);
    const spare=available.filter(s=>isRoutineFoodStack(s,foods) && counts.get(s.name)!>(reserve.get(s.name)??0));
    const preferred = chooseRoutineFood(hunger,spare,foods);
    if (preferred) return preferred;
    if (bot.food>6 && !recovering) return null;
  }
  return chooseRoutineFood(hunger,available,foods);
}

/**
 * Last-resort automatic starvation rescue when food hits 0/20 and zero routine/rotten-flesh food exists:
 * allows unpaused plain `golden_apple` (safe, +4 food + Regen II + Absorption) to stop starvation damage.
 * Never selects poisonous/debuff foods (`pufferfish`, `spider_eye`, `poisonous_potato`, etc.) or enchanted apples.
 */
export function emergencyStarvationMeal(bot: Bot): string | null {
  if (!canRead(bot) || bot.food > 0) return null;
  const foods = bot.registry?.foodsByName ?? {};
  if (!foods.golden_apple) return null;
  const stacks = itemsInReach(bot);
  const held = pausedMeals(bot, stacks);
  if (held.has('golden_apple')) return null;
  const apple = stacks.find(s => s.name === 'golden_apple' && s.count > 0 && !itemCustomName(s));
  return apple ? 'golden_apple' : null;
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
