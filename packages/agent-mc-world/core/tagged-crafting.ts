/**
 * 按确切版本读取官方配方的物品标签。minecraft-data 的 recipesAll 把标签压成
 * 一种代表材料（例如所有木板都变成橡木木板）；这里在现有背包中展开标签，
 * 只产生摆格方案。合成结果仍以服务端实际回包为准。
 */
import type { Bot } from 'mineflayer';
import legacy from './data/crafting-tags-1.20.6.json' with { type: 'json' };
import current from './data/crafting-tags-1.21.1.json' with { type: 'json' };
import modern from './data/crafting-tags-1.21.11.json' with { type: 'json' };
import type { CraftRecipeLike } from './skills-craft.ts';
import { zhName } from './names.ts';
import { furnaceSources } from './craft-product.ts';
import { playerInvIn } from './inventory.ts';

type Ingredient = { item?: string; tag?: string } | Array<{ item?: string; tag?: string }>;
type TaggedRecipe = {
  type: string;
  pattern?: string[];
  key?: Record<string, Ingredient>;
  ingredients?: Ingredient[];
  result: { count: number; id: string };
};
type TaggedData = { version: string; recipes: Record<string, TaggedRecipe[]>; tags: Record<string, string[]> };
const versions: Record<string, TaggedData> = { [legacy.version]: legacy as TaggedData, [current.version]: current as TaggedData,
  [modern.version]: modern as TaggedData };

const unnamespace = (id: string): string => id.startsWith('minecraft:') ? id.slice(10) : id;

function expand(spec: Ingredient, tags: TaggedData['tags'], seen = new Set<string>()): string[] {
  if (Array.isArray(spec)) return [...new Set(spec.flatMap((entry) => expand(entry, tags, seen)))];
  if (spec.item) return [unnamespace(spec.item)];
  if (!spec.tag || seen.has(spec.tag)) return [];
  const next = new Set(seen);
  next.add(spec.tag);
  return [...new Set((tags[spec.tag] ?? []).flatMap((entry) => entry.startsWith('#')
    ? expand({ tag: entry.slice(1) }, tags, next) : [unnamespace(entry)]))];
}

/** Prefer actual registry ids to legacy aliases, and only expose members
 * of the matching Java version's vanilla plank tag. */
export function registeredPlanks(bot: Bot): readonly string[] | undefined {
  const items = bot.registry?.itemsByName;
  const version = bot.registry?.version?.minecraftVersion;
  if (!version || !items || Object.hasOwn(items,'planks') || !Object.hasOwn(versions,version)) return;
  return expand({tag:'minecraft:planks'},versions[version]!.tags).filter(id=>Object.hasOwn(items,id));
}

function cellsOf(recipe: TaggedRecipe): { rows: Array<Array<Ingredient | null>>; shaped: boolean } {
  if (recipe.type === 'minecraft:crafting_shaped' && recipe.pattern && recipe.key) {
    return { rows: recipe.pattern.map((row) => [...row].map((char) => char === ' ' ? null : recipe.key?.[char] ?? null)), shaped: true };
  }
  return { rows: [(recipe.ingredients ?? [])], shaped: false };
}

/** Expand only tags present in the requested recipe, not the whole registry.
 * A flattened minecraft-data ingredient can be one example of the set. */
export function taggedRecipeReference(version: string, item: string) {
  const data = Object.hasOwn(versions,version) ? versions[version] : undefined;
  if (!data || !Object.hasOwn(data.recipes,item)) return {};
  const ingredientGroups: Record<string,string[]> = {};
  for (const recipe of data.recipes[item]!) {
    for (const spec of cellsOf(recipe).rows.flat()) {
      for (const part of Array.isArray(spec) ? spec : [spec]) {
        if (part?.tag && !ingredientGroups[part.tag]) ingredientGroups[part.tag] = expand(part,data.tags);
      }
    }
  }
  return { ingredientGroups, ingredientSource: 'Java ' + version + ' vanilla item tags',
    ingredientNote: '同一标签内的材料可以替换。注册表中的代表材料并非唯一选择，实际以服务器产出为准。' };
}

export function taggedRecipeIngredients(bot: Bot, item: string): {slots:string[][]; output:number}[] {
  const version=bot.registry.version?.minecraftVersion;
  const data=version ? versions[version] : undefined;
  if (!data || !Object.hasOwn(data.recipes,item)) return [];
  return data.recipes[item]!.map(recipe=>({
    slots:cellsOf(recipe).rows.flat().filter((cell): cell is Ingredient=>cell!==null).map(cell=>expand(cell,data.tags)),
    output:recipe.result.count,
  })).filter(recipe=>recipe.slots.every(slot=>slot.length>0));
}

export interface TaggedCraftChoice {
  recipe: CraftRecipeLike | null;
  /** 配方表中要求的直接材料，失败时供 Agent 改计划，不把标签错写成橡木。 */
  needs: string;
  shortfall?: string;
}

/** Offer one real conversion without changing the requested output or spending any input. */
function plankHint(bot: Bot, data: TaggedData, have: ReadonlyMap<number, number>, item: string, gap: number):
  { text: string; yieldCount: number } | undefined {
  if (!gap && !item.endsWith('_planks')) return;
  const planks = expand({ tag: 'minecraft:planks' }, data.tags);
  if (!gap && !planks.includes(item)) return;
  const defs = bot.registry.itemsByName;
  for (const product of planks) {
    if (product === item || !defs[product]) continue;
    for (const { slots, output } of taggedRecipeIngredients(bot, product)) {
      if (slots.length !== 1 || output <= 0) continue;
      for (const source of slots[0]) {
        const held = defs[source] && have.get(defs[source].id);
        if (!held) continue;
        const batches = gap ? Math.min(held, Math.ceil(gap / output), Math.floor(64 / output)) : 1;
        const condition = gap ? '可先' : `其他木板不能替代指定的 ${item}。若只需任意木板（如做箱子），可另`;
        const yieldCount = batches * output;
        return { yieldCount, text: `；${condition}用随身 ${source}×${batches} 合成 `
          + JSON.stringify({ skill: 'craft', item: product, count: yieldCount }) + '，入包后再核对。' };
      }
    }
  }
}

// Show concrete alternatives only on a shortage. A furnace input is not a
// member of the requested tag and must never affect ingredient allocation.
function toolInputHint(bot: Bot, have: ReadonlyMap<number, number>, names: readonly string[], gap: number): string {
  if (!names.length) return '';
  if (names.length > 1) return '（可用 ' + names.slice(0, 3).join(' / ') + (names.length > 3 ? ' 等' : '') + '）';
  const product = names[0]!;
  const hint = '（需 ' + product + '）';
  for (const input of furnaceSources(product)) {
    const source = bot.registry.itemsByName[input];
    const count = source && have.get(source.id);
    if (!count) continue;
    const enough = count >= gap ? '，仅补这项不必再取原料' : '';
    return hint + `；${input}×${count} 是原料，不计作${zhName(product)}${enough}`
      + `。核对预留、炉子和燃料后可用 smelt 先烧 ${Math.min(gap, count, 64)} 个，取出再核对`;
  }
  return hint;
}

/** Explain one independently craftable prerequisite after the selected
 * recipe fails. Keep all possible outer inputs out of this calculation.
 * Never change eligibility or assume anything will be crafted successfully. */
function componentHint(bot: Bot, data: TaggedData, have: ReadonlyMap<number,number>, id: number,
  excluded: ReadonlySet<number>): string {
  const part=bot.registry.items?.[id]?.name;
  if (!part) return '';
  const defs=bot.registry.itemsByName;
  const recipes=taggedRecipeIngredients(bot,part);
  if (!recipes.length) return '';
  // Limit the advice to a single homogeneous input (e.g. sticks made
  // from two planks). Overlapping ingredients need a full allocation.
  const free=new Map([...have].filter(([key])=>!excluded.has(key)));
  let plan='';
  const planks=registeredPlanks(bot);
  for (const {slots,output} of recipes) {
    const options=slots[0];
    if (!options?.length || output<1 || output>64 || slots.some(s=>s.length!==options.length ||
        s.some((name,i)=>name!==options[i]))) continue;
    const ids=[...new Set(options.map(name=>defs[name]?.id).filter((n):n is number=>n!==undefined))];
    if (!ids.length || ids.some(n=>excluded.has(n))) continue;
    const count=ids.reduce((n,k)=>n+(free.get(k)??0),0);
    if (count>=slots.length) {
      return '；可先单做一批 '+JSON.stringify({skill:'craft',item:part,count:output})+'，入包后再核对';
    }
    if (planks?.length && planks.length===ids.length && planks.every(name=>options.includes(name))) {
      const convert=plankHint(bot,data,free,part,slots.length-count);
      plan='；单做一批'+zhName(part)+'×'+output+'的木板配方需'+slots.length+'块，随身可用'+count+
        (convert?.text??'。先补木料或查其他配方');
    }
  }
  return plan;
}

/** Admission and execution share the same shortage explanation. If only
 * reserved ingredients can complete the outer recipe, keep that recipe for
 * the execution-time delivery guard to identify the exact held stack.
 * Never offer a conversion calculated from the full physical inventory. */
export function planTaggedCraft(bot:Bot, item:string, count:number, keep?:ReadonlyMap<string,number>) {
  const free=taggedCraftChoice(bot,item,count,keep);
  if (!keep?.size || !free || free.recipe) return free;
  const physical=taggedCraftChoice(bot,item,count);
  if (physical?.recipe) return physical;
  return free.shortfall && free.shortfall!==physical?.shortfall
    ? {...free,shortfall:'扣除待交付预留后的可用量，'+free.shortfall}
    : free;
}

/** null:此版本/物品没有带标签的官方配方，应使用通常的 recipesAll。 */
export function taggedCraftChoice(bot: Bot, item: string, requestedOutput = 1, keep?: ReadonlyMap<string, number>): TaggedCraftChoice | null {
  const version = (bot.registry.version as { minecraftVersion?: string } | undefined)?.minecraftVersion;
  const vanilla = version ? versions[version] : undefined;
  if (!vanilla || !Object.hasOwn(vanilla.recipes,item) || !bot.registry.itemsByName[item]) return null;
  const recipes = vanilla.recipes[item];
  if (!recipes?.length) return null;
  const have = new Map<number, number>();
  for (const stack of playerInvIn(bot, bot.currentWindow).items()) have.set(stack.type, (have.get(stack.type) ?? 0) + stack.count);
  const itemDefs = bot.registry.itemsByName as Record<string, { id: number } | undefined>;
  // Resolve interchangeable tags against the spendable share of each
  // stack type. Do not turn a held ingredient into a fake shortage.
  if (keep) for (const [name, n] of keep) {
    const id = itemDefs[name]?.id;
    if (id !== undefined && n > 0) have.set(id, Math.max(0, (have.get(id) ?? 0) - n));
  }
  let fallback: { score: number; needs: string; shortfall?: string; component?: () => string } | undefined;
  for (const source of recipes) {
    const { rows, shaped } = cellsOf(source);
    const width = Math.max(0, ...rows.map((row) => row.length));
    const options = rows.flat().map((spec) => spec === null ? [null] : expand(spec, vanilla.tags)
      .map((name) => itemDefs[name]?.id).filter((id): id is number => id !== undefined));
    const required = new Map<string, { count: number; ids: ReadonlyArray<number | null>; tag?: string }>();
    for (const [index, spec] of rows.flat().entries()) {
      if (!spec) continue;
      const parts = Array.isArray(spec) ? spec : [spec];
      const label = parts.map((part) => part.tag === 'minecraft:planks'
        ? '任意木板' : part.tag ? `#${part.tag}` : zhName(unnamespace(part.item ?? ''))).join(' 或 ');
      const group = required.get(label);
      if (group) group.count++;
      else required.set(label, { count: 1, ids: options[index]!,
        tag: parts.length === 1 ? parts[0]?.tag : undefined });
    }
    const needs = [...required].map(([name, group]) => `${name}×${group.count}`).join(' + ');
    const selected: Array<number | null> = [];
    const choose = (index: number): boolean => {
      if (index === options.length) return true;
      const ids = options[index] ?? [];
      for (const id of ids) {
        if (id !== null && (have.get(id) ?? 0) <= 0) continue;
        selected.push(id);
        if (id !== null) have.set(id, (have.get(id) ?? 0) - 1);
        if (choose(index + 1)) return true;
        if (id !== null) have.set(id, (have.get(id) ?? 0) + 1);
        selected.pop();
      }
      return false;
    };
    // Don't enumerate permutations of e.g. seven distinct planks for an
    // eight-slot chest. A group shortfall alone is sufficient for rejection.
    const lacksOneBatch = [...required.values()].some(group => group.ids.reduce<number>(
      (sum,id) => sum + (id === null ? 0 : have.get(id) ?? 0), 0) < group.count);
    if (lacksOneBatch || !choose(0)) {
      const batches = Math.ceil(requestedOutput / source.result.count);
      // A tag can overlap another ingredient. Per-group shortfalls are lower bounds,
      // never a claim that independently counted groups can all spend the same stack.
      let plankGap = 0, gaps = 0;
      let soleId: number | undefined;
      const missing = [...required].flatMap(([label, group]) => {
        const held = group.ids.reduce<number>((sum, id) => sum + (id === null ? 0 : have.get(id) ?? 0), 0);
        const need = group.count * batches;
        if (held >= need) return [];
        const gap = need - held;
        gaps += gap;
        if (!group.tag && group.ids.length===1 && group.ids[0]!=null) soleId=group.ids[0];
        const tag = group.tag;
        // Some versions refer to planks through a second tag. Only accept
        // that equivalence when this version declares the exact alias.
        const alias = tag ? vanilla.tags[tag] : undefined;
        const planks = tag === 'minecraft:planks' || (alias?.length === 1 && alias[0] === '#minecraft:planks');
        if (planks) plankGap = gap;
        let optionsText = '';
        if (planks && tag !== 'minecraft:planks') optionsText = '（任意木板）';
        else if (tag?.endsWith('_tool_materials')) {
          const names = expand({tag}, vanilla.tags).filter(name => Object.hasOwn(itemDefs, name));
          optionsText = toolInputHint(bot, have, names, gap);
        }
        return [`${label}需${need}、随身${held}、至少差${gap}${optionsText}`];
      });
      // Pick one complete explanation, not the last recipe in registry order.
      // Compare missing units for the requested output, not units per craft.
      // An unsatisfied overlapping allocation may have no measurable gap.
      const convert = plankHint(bot, vanilla, have, item, plankGap);
      // A direct plank conversion can cover the only missing input. Its
      // ingredients are not themselves planks; still report the live gap.
      const score = gaps === 0 ? Infinity : (gaps === plankGap && convert && plankGap <= convert.yieldCount ? 0 : gaps);
      if (!fallback || score < fallback.score) {
        const shortfall = missing.length
          ? `${recipes.length > 1 ? '本配方示例，' : ''}目标产物×${requestedOutput}：${missing.join('；')}`
            + (convert?.text ?? '')
          : undefined;
        const id=soleId;
        const component = missing.length===1 && id!==undefined && id!==itemDefs[item]?.id
          ? () => componentHint(bot,vanilla,have,id,new Set([...required.values()].flatMap(g =>
            g.ids.filter((n): n is number => n!==null))))
          : undefined;
        fallback = { score, needs, shortfall, component };
      }
      continue;
    }
    const needsTable = shaped ? rows.length > 2 || width > 2 : selected.length > 4;
    const recipe: CraftRecipeLike = {
      result: { id: bot.registry.itemsByName[item]?.id ?? null, count: source.result.count },
      requiresTable: needsTable,
      ...(shaped
        ? { inShape: rows.map((row, y) => row.map((_cell, x) => {
          const id = selected[y * width + x];
          return id === null || id === undefined ? null : { id };
        })) }
        : { ingredients: selected.filter((id): id is number => id !== null).map((id) => ({ id })) }),
    };
    return { recipe, needs };
  }
  if (fallback?.shortfall && fallback.component) fallback.shortfall+=fallback.component();
  return { recipe: null, needs: fallback?.needs ?? '', shortfall: fallback?.shortfall };
}
