import type { Bot } from 'mineflayer';
import { qualifiedItemKey } from './chests.ts';

/** A recipe ingredient/output is a registry identity, including real vanilla resource IDs. */
export function registeredCraftItem(bot: Pick<Bot, 'registry'>, name: string) {
  const items = bot.registry?.itemsByName;
  const key = qualifiedItemKey(bot.registry, name) ?? name;
  return items && Object.hasOwn(items, key) ? items[key] : undefined;
}

/** 名字 → 物品定义;planks/bed 这两个类别词按包里的树种/羊毛色落地 */
export function craftItemDef(bot: Bot, item: string): { id: number; name: string } | undefined {
  const registry = bot.registry;
  let def = registeredCraftItem(bot, item);
  if (!def && item === 'planks') {
    const log = bot.inventory.items().find((i) => i.name.endsWith('_log'));
    def = registry.itemsByName[log ? log.name.replace('_log', '_planks') : 'oak_planks'];
  }
  if (!def && item === 'bed') {
    const wool = bot.inventory.items().find((i) => i.name.endsWith('_wool'));
    def = registry.itemsByName[wool ? wool.name.replace('_wool', '_bed') : 'white_bed'];
  }
  return def;
}

/** Inputs consumed by one recipe application. Use physical cells when
 * available and the negative inventory deltas for delta-only providers. */
export interface RecipeInputs {
  inShape?: ReadonlyArray<ReadonlyArray<{ id: number } | null>> | null;
  ingredients?: ReadonlyArray<{ id: number }> | null;
  delta?: ReadonlyArray<{ id: number; count: number }>;
  result?: { count: number };
}

export function craftNeeds(recipe: RecipeInputs): Map<number, number> {
  const need = new Map<number, number>();
  const add = (id: number, n = 1): void => {
    if (id >= 0) need.set(id, (need.get(id) ?? 0) + n);
  };
  if (recipe.inShape) {
    for (const row of recipe.inShape) for (const cell of row) if (cell) add(cell.id);
  } else if (recipe.ingredients) {
    for (const item of recipe.ingredients) add(item.id);
  } else {
    for (const d of recipe.delta ?? []) if (d.count < 0) add(d.id, -d.count);
  }
  return need;
}
