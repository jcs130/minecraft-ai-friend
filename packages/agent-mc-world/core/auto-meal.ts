import type { Bot } from 'mineflayer';
import { carriedItemVariant } from './carried-inventory.ts';
import { itemsInReach } from './inventory.ts';
import { inventoryReadConfirmed } from './inventory-window-sync.ts';
import { itemCustomName } from './item-display.ts';
import { chooseRoutineFood, isRoutineFoodStack, type FoodStack } from './nutrition.ts';
import { readWorldIdentity } from './world-scope.ts';
import type { SkillCall } from './skills.ts';

// The same native action serves explicit meals, combat and routine checkpoints.
// A server item can share a vanilla food id without being consumable. A hunger
// change alone does not make a previously refused custom stack usable.
type Reading = { stock: string; hunger: number; hungerChanged?: boolean;
  namedNoDebit?: { attempts: number; at: number } };
// A count delta, hand swap, hunger tick or a different item with the same
// base id does not change the outcome of a particular component variant.
type Trial = 'ate' | 'unchanged';
interface Meals {
  scope: string;
  pending: Map<string, Reading | null>;
  trials: Map<string, Trial>;
}
const sessions = new WeakMap<Bot, Meals>();
const exclusions = new WeakMap<Bot, (stack:FoodStack)=>boolean>();
/** A pack can exclude a positively identified collectible on this connection.
 * No display string is interpreted as a server rule by the generic client. */
export function registerMealExclusion(bot:Bot, excludes:(stack:FoodStack)=>boolean) {
  exclusions.set(bot,excludes);
}
export function mealExcluded(bot:Bot, stack:FoodStack):boolean {
  return exclusions.get(bot)?.(stack)===true;
}
export const RESERVED_MEAL_NOTE = '当前同名物品都是受保护的特殊变体，在本服不能作为口粮，只限这批。换普通食物。';
export function reservedFoodOnly(bot:Bot, name:string, stacks:readonly FoodStack[]):boolean {
  if(!exclusions.has(bot))return false;
  const matches=stacks.filter(s=>s.name===name&&s.count>0);
  return matches.length>0&&matches.every(s=>mealExcluded(bot,s));
}
export function mealScope(bot: Bot): string {
  const w = readWorldIdentity(bot);
  return JSON.stringify([w.key ?? w.dimensionType, w.revision, bot.username]);
}
function history(bot: Bot, write: true): Meals;
function history(bot: Bot, write?: false): Meals | undefined;
function history(bot: Bot, write = false): Meals | undefined {
  const h = sessions.get(bot);
  if (!h && !write) return;
  const scope = mealScope(bot);
  if (h?.scope === scope) return h;
  if (!write) return;
  const next: Meals = { scope, pending: new Map(), trials: new Map() };
  sessions.set(bot, next);
  return next;
}

export function namedMealKey(stack: FoodStack): string | undefined {
  const name = itemCustomName(stack);
  return name ? stack.name + '/' + carriedItemVariant(stack, name) : undefined;
}

/** Called only after checking both the same hand and synchronized server totals. */
export function noteMealTrial(bot: Bot, key: string | undefined, result: Trial): void {
  if (!key || !canRead(bot)) return;
  const { trials } = history(bot, true);
  trials.delete(key);
  if (trials.size >= 96) trials.delete(trials.keys().next().value!);
  trials.set(key, result);
}

export function mealVariant(bot: Bot, stack: FoodStack): 'plain' | 'unknown' | Trial {
  const key = namedMealKey(stack);
  if (!key) return 'plain';
  return history(bot)?.trials.get(key) ?? 'unknown';
}

/** A modded stack sharing a vanilla id is a possible probe, not a food reserve.
 * Keep per-stack evidence so one failed variant cannot hide an ordinary stack. */
export function mealReserveStock(bot: Bot, stacks: readonly FoodStack[]): FoodStack[] {
  const foods = bot.registry?.foodsByName ?? {};
  return stacks.map(stack => {
    if (!foods[stack.name] || (!mealExcluded(bot,stack) && (!itemCustomName(stack) || mealVariant(bot, stack) === 'ate'))) return stack;
    return { name: stack.name, count: stack.count, unconfirmedFood: true };
  });
}

export function namedMealBlocked(bot: Bot, item: string, stacks: readonly FoodStack[]): boolean {
  const matching = stacks.filter(s => s.name === item && s.count > 0);
  return !!matching.length && matching.every(s => mealVariant(bot, s) === 'unchanged');
}

/** Prefer ordinary stock, then a proven variant. Only an intentional explicit
 * probe may retry the same variant after an observed zero-effect use. */
export function usableMealStacks<T extends FoodStack>(bot: Bot, stacks: readonly T[], explicitProbe = false): T[] {
  const plain: T[] = [], proven: T[] = [], unknown: T[] = [], unchanged: T[] = [];
  for (const s of stacks) {
    if (s.count <= 0 || mealExcluded(bot,s)) continue;
    switch (mealVariant(bot, s)) {
      case 'plain': plain.push(s); break;
      case 'ate': proven.push(s); break;
      case 'unknown': unknown.push(s); break;
      case 'unchanged': if (explicitProbe) unchanged.push(s); break;
    }
  }
  return [...plain, ...proven, ...unknown, ...unchanged];
}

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
  const held = history(bot, true).pending;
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
}

/** A new explicit attempt is possible after a short backoff. Never infer
 * permanent inedibility. A new stock fingerprint opens it immediately. */
export function namedMealRetryMs(bot: Bot, item: string, stacks: readonly FoodStack[], now = Date.now()): number {
  const read = history(bot)?.pending.get(item);
  if (!read?.namedNoDebit || read.namedNoDebit.attempts < 2 || now < read.namedNoDebit.at ||
      !canRead(bot) || read.stock !== stockOf(stacks, item)) return 0;
  return Math.max(0, read.namedNoDebit.at + 60_000 - now);
}

export function confirmMeal(bot: Bot, item: string): void {
  history(bot)?.pending.delete(item);
}

export function pausedMeals(bot: Bot, stacks: readonly FoodStack[], options?: { readOnly: boolean }): Set<string> {
  const record = history(bot);
  if (!record && !exclusions.has(bot)) return new Set();
  const saved = record?.pending;
  const excluded = new Set<string>();
  if (record?.trials.size || exclusions.has(bot)) {
    const usable = new Set<string>();
    for (const s of stacks) if (s.count > 0) {
      if (bot.registry?.foodsByName?.[s.name] && (mealExcluded(bot,s) || mealVariant(bot, s) === 'unchanged')) excluded.add(s.name);
      else usable.add(s.name);
    }
    for (const id of usable) excluded.delete(id);
  }
  if (!saved?.size) return excluded;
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
    const ordinary = new Set(stacks.filter(stack => isRoutineFoodStack(stack, foods)
      && mealVariant(bot, stack) !== 'unchanged').map(stack => stack.name));
    const alternative = [...ordinary].some(name => !held.has(name));
    const paused = excluded;
    for (const [item, read] of held) {
      if (read?.namedNoDebit || !read?.hungerChanged || (alternative && ordinary.has(item))) paused.add(item);
    }
    return paused;
  }
  return new Set([...held.keys(), ...excluded]);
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
    const variant = mealVariant(bot, stack);
    if (held.has(stack.name) || mealExcluded(bot,stack) || variant === 'unchanged') paused += stack.count;
    else if (variant !== 'unknown') {
      candidates += stack.count;
      if (/^[a-z_]{1,26}$/.test(stack.name)) routine.push(stack);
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
  const available = usableMealStacks(bot, stacks.filter(s => !held.has(s.name) && !!foods[s.name]));
  const pick = (list: readonly FoodStack[]) => {
    // A server collectible can have a better vanilla score than real food.
    const ordinary = list.filter(s => isRoutineFoodStack(s, foods) && mealVariant(bot,s) !== 'unknown');
    return chooseRoutineFood(hunger, ordinary.length ? ordinary : list, foods);
  };
  // At 17/20 an injured player still cannot regenerate naturally. Prefer
  // spare food, but a goal must not prevent a life-saving meal.
  const hunger = recovering && bot.food===17 ? 16 : bot.food;
  if (reserve?.size) {
    const counts = new Map<string, number>();
    for (const s of available) counts.set(s.name,(counts.get(s.name)??0)+s.count);
    const spare=available.filter(s=>isRoutineFoodStack(s,foods) && counts.get(s.name)!>(reserve.get(s.name)??0));
    const preferred = pick(spare);
    if (preferred) return preferred;
    if (bot.food>6 && !recovering) return null;
  }
  return pick(available);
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
  const apple = stacks.find(s => s.name === 'golden_apple' && s.count > 0 && !mealExcluded(bot,s) && !itemCustomName(s));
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
