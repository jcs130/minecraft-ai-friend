import type { Bot } from 'mineflayer';
import type { MinecraftGoal } from './goal-board.ts';
import type { GoalProbeContext } from './goal-plan.ts';
import type { CraftRecipeLike } from './skills-craft.ts';
import { craftNeeds } from './craft-product.ts';
import { taggedCraftChoice } from './tagged-crafting.ts';
import { itemCustomName } from './item-display.ts';
import { matchItemName } from './chests.ts';
import type { PersonalDepositHint } from './goal-materials.ts';
import { zhName } from './names.ts';

interface RecipeBalance {
  source: 'version-recipe';
  slot: number;
  revision: number;
  step: number;
  item: string;
  carried: number;
  required: number;
  input: { item: string; carried: number; available: number; consume: number };
  output: number;
}

export type GoalCraftOption = RecipeBalance & (
  | { status: 'candidate'; skillCall: { skill: 'craft'; item: string; count: number } }
  | { status: 'check-space' }
  | { status: 'check-storage'; shortBy: number; deposit: PersonalDepositHint }
);

interface Holds {
  delivery: ReadonlyMap<string, number>;
  reservedStock(): readonly { item: string; required: number }[];
  protectedNames: readonly string[];
  sources(items: readonly string[]): readonly PersonalDepositHint[];
}

/** Only inventory predicates can identify a shortfall. One local, directly
 * affordable conversion is a choice, never evidence for a field visit,
 * authorization to spend supplies or a reason to unblock another step. */
export function goalCraftOption(
  bot: Bot | null | undefined, ctx: GoalProbeContext | undefined, goals: readonly MinecraftGoal[],
  holds: () => Holds, onlyItem?: string,
): GoalCraftOption | undefined {
  if (!bot?.inventory?.slots || !goals.length || !ctx?.realm || !ctx.dimension ||
      ctx.inventoryReady?.() !== true ||
      ctx.world.inventoryReady?.() === false || bot.currentWindow || ctx.cursorClear?.() !== true ||
      bot.inventory.slots.slice(0, 5).some(Boolean)) return;
  const empty = ctx.freeInventorySlots?.();
  if (empty == null || !Number.isInteger(empty) || empty < 0 || empty > 36) return;

  const registry = bot.registry.itemsByName;
  const tried = new Set<string>();
  const deferred: (RecipeBalance & { shortBy: number })[] = [];
  let bag: ReadonlyMap<string, number> | undefined, limits: Holds | undefined;
  // A route may leave several old plans blocked. Their inventory predicates
  // must not propose recreating ingredients spent by the current plan.
  // When no active plan exists the parked goals can still offer a way out.
  const hasActive = goals.some(g => g.status === 'active');
  for (const goal of goals) {
    if (hasActive && goal.status !== 'active') continue;
    if (!goal.plan?.steps?.length || goal.status === 'paused' || goal.recheckHold ||
        goal.materialHold || goal.evidenceScope ||
        goal.blueprint || goal.projectId || goal.siteId || goal.structureId) continue;
    if (goal.target?.includes(':') && goal.target !== ctx.dimension &&
        !Object.hasOwn(registry, goal.target.replace(/^minecraft:/u,''))) continue;
    for (const [i, step] of goal.plan.steps.entries()) {
      if (step.state !== 'pending' || step.verify?.length !== 1 || step.dependsOn?.length) continue;
      const test = step.verify[0]!;
      if (test.source !== 'inventory' || test.count.op !== '>=' || !Number.isSafeInteger(test.count.n)) continue;
      const item = test.item.replace(/^minecraft:/u, '');
      if (!Object.hasOwn(registry, item) || (onlyItem && onlyItem !== item) || tried.has(item)) continue;
      bag ??= ctx.world.inventory();
      const carried = bag.get(item) ?? 0;
      const missing = test.count.n - carried;
      const product = registry[item];
      if (!product || !Number.isSafeInteger(product.stackSize) || !Number.isSafeInteger(carried) || carried < 0 || missing < 1 || missing > product.stackSize) continue;
      if (tried.size >= 3) return;
      tried.add(item);
      limits ??= holds();

      // Use the same version's ingredients as skillCraft. A shortfall in
      // an authoritative tag must not fall through to a different recipe.
      const heldCounts = bag;
      const have = (id: number) => heldCounts.get(bot.registry.items[id]?.name ?? '') ?? 0;
      let recipe: CraftRecipeLike | null | undefined;
      try {
        const tagged = taggedCraftChoice(bot, item, missing, limits.delivery);
        if (tagged) recipe = tagged.recipe;
        else {
          const choices = bot.recipesAll?.(product.id, null, true as never) as CraftRecipeLike[] | undefined;
          recipe = choices?.find(r => [...craftNeeds(r)].every(([id,n]) => have(id) >= n))
            ?? choices?.find(r => r.requiresTable === false && craftNeeds(r).size === 1);
        }
      } catch {
        // Recipe plugins can lag behind a protocol update. Keep the stock reading.
        continue;
      }
      if (!recipe || recipe.requiresTable !== false || recipe.result?.id !== product.id ||
          !Number.isSafeInteger(recipe.result.count) || recipe.result.count < 1) continue;
      const needs = craftNeeds(recipe);
      if (needs.size !== 1) continue;
      const [id, units] = [...needs][0]!;
      const name = bot.registry.items[id]?.name;
      if (!name || name === item || !Number.isSafeInteger(units) || units < 1 || units > 4 ||
          limits.protectedNames.some(rule => matchItemName(rule, name))) continue;
      const batches = Math.ceil(missing / recipe.result.count);
      const output = batches * recipe.result.count;
      const consume = batches * units;
      const held = have(id);
      if (!Number.isSafeInteger(held) || held < 0) continue;
      const floor = Math.max(limits.delivery.get(name) ?? 0,
        ...limits.reservedStock().filter(r => r.item === name).map(r => r.required));
      if (!Number.isSafeInteger(floor) || floor < 0 || output > product.stackSize) continue;
      const available = Math.max(0, held - floor);
      // The executor picks slots. Do not assume it will spare a named stack
      // of the same material, or spend anything outside the 36 player slots.
      const inputs = bot.inventory.slots.slice(9, 45)
        .filter((s): s is NonNullable<typeof s> => s?.type === id);
      if (inputs.some(s => itemCustomName(s)) || inputs.reduce((sum, s) => sum + s.count, 0) !== held) continue;
      const balance: RecipeBalance = {
        source: 'version-recipe',
        slot: goal.slot, revision: goal.revision ?? 1, step: i + 1, item, required: test.count.n, carried,
        input: { item: name, carried: held, available, consume }, output,
      };
      if (available < consume) {
        deferred.push({ ...balance, shortBy: consume + floor - held });
        continue;
      }
      return {
        ...balance,
        ...(empty ? { status: 'candidate' as const, skillCall:{skill:'craft' as const, item, count:missing} }
          : { status: 'check-space' as const }),
      };
    }
  }
  // One ledger pass at most, and only after exhausting in-hand candidates.
  if (!deferred.length || !limits) return;
  const sources = limits.sources(deferred.map(row => row.input.item));
  for (const row of deferred) {
    const deposit = sources.find(d => d.item === row.input.item && d.deposited >= row.shortBy);
    if (deposit) return { ...row, status:'check-storage', deposit };
  }
}

export function goalCraftText(option?: GoalCraftOption): string {
  if (!option) return '';
  const { slot, item, carried, required, output, input } = option;
  if (option.status === 'check-storage') {
    const { deposit,shortBy } = option;
    return '合成线索 #' + slot + ' ' + zhName(item) + ' ' + carried + '/' + required +
      '。按本版配方，' + zhName(input.item) + '×' + input.consume + '→' + zhName(item) + '×' + output +
      '。扣除预留还缺' + shortBy + '，本人曾存' + zhName(input.item) + '×' + deposit.deposited +
      '@[' + deposit.at.join(',') + ']。先核箱内现量和权限，未计入库存。';
  }
  return '随身合成备选 #' + slot + ' ' + zhName(item) + ' ' + carried + '/' + required +
    '。按本版配方，' + zhName(input.item) + '×' + input.consume + '（可用' + input.available + '）→' +
    zhName(item) + '×' + output +
    (option.status === 'check-space' ? '。满包，先腾格再核对' : '，craft ' + item + ' count=' + option.skillCall.count) +
    '。以实际入包为准，找寻、采集另验。';
}
