/**
 * 前置试算以纯读判据判断步骤当前是否可执行。
 *
 * 受理时检查全部步骤，hard/soft 否定结果均进入回执，全通过则静默。
 * 执行器仅对即时首步、稳定起点可证的通道几何错误及明确土格错误在入队前拒收；
 * 其他试算提示不改变执行，未来起点不能当成当前事实。
 * 出队时在每步动手前重查；hard 命中即停在该步，soft 只报告。
 * hard 表示当前可证失败的材料、几何等条件；区块未加载或活物暂不在场归 soft。
 *
 * 不 equip、place、寻路或发包；goto 的路线试算成本较高，只由 dryRun 显式调用。
 */
import { isAnyBoatEntityName, isChestBoatEntityName } from './boat-entities.ts';
import type { Bot } from 'mineflayer';
import { craftItemDef, craftNeeds, type RecipeInputs, registeredCraftItem } from './craft-product.ts';
import type { SkillCall } from './skills.ts';
import type { BlockFace, Cell } from './geometry.ts';
import { findNearbyFoodChests, matchItemName, type ChestBook } from './chests.ts';
import { botMaxHealth } from './entity-threat.ts';
import { equipDestOf, equippedAlready } from './tools.ts';
import { itemsInReach, offHandItem, playerInvIn, wornItemNamed } from './inventory.ts';
import { DRINKABLES } from './item-facts.ts';
import { mealExcluded, reservedFoodOnly, RESERVED_MEAL_NOTE, namedMealBlocked, namedMealRetryMs, pausedMeals } from './auto-meal.ts';
import { RISKY_FOODS, SPECIAL_FOODS, foodRiskReference, nativeFoodId, ordinaryFullMeal, poisonMealWarning, routineHungerFull } from './nutrition.ts';
import { FOOD_COOKING } from './vanilla-food.ts';
import { itemMatchesPick, pickMissText, pickTargetOf } from './item-pick.ts';
import { entityCustomName } from './entity-facts.ts';
import { zhDimension, zhEntity, zhName } from './names.ts';
import { heldInventoryCursor, invItemNamed, missingTossItem, noSuchItem, storageSelectorHint } from './inventory.ts';
import { itemCustomName } from './item-display.ts';
import { hasRangedLos, hasReadyRangedWeapon, selectRangedWeapon, type RangedTarget } from './ranged.ts';
import { attackIdentity } from './registry-target.ts';
import { attackTargetRadius, bestWeapon } from './melee.ts';
import { planTaggedCraft } from './tagged-crafting.ts';
import { personalCraftReturn } from './craft-grid-observation.ts';
import { inventoryReadConfirmed } from './inventory-window-sync.ts';
import { personalDepositText, type PersonalDepositHint } from './goal-materials.ts';
import { inventoryIdentityText } from './item-identities.ts';
import { blockStateItem, HOE_TILLED } from './blueprint-registry.ts';
import { farmingClickCell, floodedCropSpace, isHoeUseItem } from './farming-target.ts';
import { SEED_CROP } from './placed-ledger.ts';
import { AIR_NAMES, LIQUIDS, PLACE_REACH, cellText, floorCoverIssue, isFloorCover } from './cell-facts.ts';
import { openSkyTowerIssue, spiralAlignmentError } from './tunnel-alignment.ts';

type PrecheckLevel = 'hard' | 'soft';

interface PrecheckNote {
  level: PrecheckLevel;
  /** 给她看的一句话;不带「没做成」这类完成体措辞,因为还没动工 */
  text: string;
  /** 判据代号,给台架与日志对账用 */
  rule: string;
}

/** 背包里这件东西有几个。名字口径复用 chests.matchItemName,不自造第二套 */
function hasItem(bot: Bot, name: string, pick?: string): number {
  let n = 0;
  for (const it of bot.inventory.items()) {
    if (matchItemName(name, it.name, bot?.registry)
      && itemMatchesPick(pick, it, bot.registry as never)) n += it.count;
  }
  return n;
}

/** 副手挂着的那件合不合这个名字与挑选词;equip 能把它换到主手 */
function offHandHas(bot: Bot, name: string, pick?: string): boolean {
  const off = offHandItem(bot);
  return !!off && matchItemName(name, off.name, bot?.registry)
    && itemMatchesPick(pick, off, bot.registry as never);
}

/**
 * 读方块经 deps.blockAt 调用执行器的 blockAtCell，由它构造 Vec3。
 * Mineflayer 要求坐标具有 floored()，不能传普通坐标对象。
 */
type BlockLike = { name: string; boundingBox?: string } | null | undefined;

/** 缺口并列时最多列几条配方;超出的只报条数,不糊一屏 */
const CRAFT_TIED_MAX = 3;

/** An unknown registry identity is not a zero quantity of a known ingredient. */
export function unknownCraftItemText(bot: Bot, name: string): string {
  // Tool families are valid search terms but are not necessarily registered outputs.
  if (['hoe', 'pickaxe', 'axe', 'shovel', 'sword'].includes(name)) {
    const ids = ['wooden', 'stone', 'iron', 'diamond', 'golden', 'copper']
      .map(material => material + '_' + name)
      .filter(id => bot.registry?.itemsByName?.[id]?.name === id);
    if (ids.length) {
      const carried = inventoryReadConfirmed(bot) && !bot.currentWindow && !bot.inventory.selectedItem
        ? bot.inventory.items().find(it => it.count > 0 && it.name.endsWith('_' + name)
          && bot.registry.itemsByName[it.name]?.name === it.name) : undefined;
      return `未知物品 ID「${name}」。${carried ? '随身已有 ' + carried.name + '，先核对是否还要制作。' : ''}`
        + `当前物品表可查 ${ids.slice(0,3).join('、')}，名称不证明有材料。用 mc_knowledge `
        + JSON.stringify({ kind: 'recipe', query: ids[0] }) + ' 查配方。';
    }
  }
  const current = inventoryReadConfirmed(bot)
    ? inventoryIdentityText(bot.inventory.items()) : '';
  return `未知物品 ID「${name}」：当前连接的物品表没有此 ID，不能据此判断已知物品的库存为零。`
    + (current ? `当前随身物品 ID：${current}。` : '先用 mc_bag 查询已确认的物品 ID。')
    + '用 mc_knowledge {"kind":"recipe","query":"目标产物的名称"} 查本服或原版配方返回的精确 ID。';
}

/**
 * If a craft is only short on planks but the bag already has matching logs or stems,
 * tell the agent to craft those planks first instead of listing unrelated wood types.
 */
export function plankSourceHint(items: Array<{ name: string; count: number }>, nameOf: (n: string) => string = zhName,
  requiredPlanks?: ReadonlySet<string>): string {
  const logs = new Map<string, number>();
  for (const it of items) {
    const m = /^(?:stripped_)?(.+)_(?:log|stem|wood|hyphae)$/.exec(it.name);
    if (!m || it.count <= 0 || (requiredPlanks && !requiredPlanks.has(m[1] + '_planks'))) continue;
    logs.set(it.name, (logs.get(it.name) ?? 0) + it.count);
  }
  if (!logs.size) return '';
  const list = [...logs.entries()].map(([n, c]) => `${nameOf(n)}×${c}`).join('、');
  return `；包里已有${list}，可先 craft 成对应木板`;
}

/**
 * craft:配方齐不齐。与 skillCraft 问的是同一份数据(标签配方或 recipesAll + 背包),
 * 所以它说凑不齐,真跑也一定凑不齐 —— 台架 `bench-precheck.ts` 锁死这条蕴含。
 */
export function precheckCraft(bot: Bot, call: Extract<SkillCall, { skill: 'craft' }>,
  chests?: ChestBook, deliveryStock?: PrecheckDeps['deliveryStock']): PrecheckNote | null {
  if (!bot.registry?.itemsByName) return null;
  if (call.grid) {
    const unknown = call.grid.flat().find(name => name && !registeredCraftItem(bot, name));
    return unknown ? { level: 'hard', text: unknownCraftItemText(bot, unknown), rule: 'craft.unknownItem' } : null;
  } // 自摆配方不预判产物
  const item = call.item ?? '';
  const def = craftItemDef(bot, item);
  if (!def) return { level: 'hard', text: unknownCraftItemText(bot, item), rule: 'craft.unknownItem' };
  if (!inventoryReadConfirmed(bot) || (bot.currentWindow ?? bot.inventory).selectedItem) {
    return { level: 'soft', text: '背包快照仍在同步中，暂略过合成材料预检；同步完成后自动恢复正常。', rule: 'craft.inventorySync' };
  }
  const grid = personalCraftReturn(bot);
  if (grid) return { level: grid.canStart ? 'soft' : 'hard', text: grid.text,
    rule: grid.canStart ? 'craft.gridReturn' : 'craft.gridSpace' };
  const label = zhName(def.name);
  const tagged = planTaggedCraft(bot, def.name, call.count, deliveryStock?.());
  if (tagged) {
    if (tagged.recipe) return null;
    return { level: 'hard', text: `做${label}需要 ${tagged.needs},包里凑不齐${tagged.shortfall ? '；' + tagged.shortfall : ''}`, rule: 'craft.short' };
  }
  let all: RecipeInputs[] = [];
  try {
    all = (bot.recipesAll?.(def.id, null, true as never) ?? []) as never;
  } catch { return null; }
  if (all.length === 0) return null; // 没配方是另一类受阻,交给技能自己说
  const have = new Map<number, number>();
  const stacks = playerInvIn(bot, bot.currentWindow).items();
  for (const it of stacks) have.set(it.type, (have.get(it.type) ?? 0) + it.count);
  if (all.some(r => [...craftNeeds(r)].every(([id, n]) => (have.get(id) ?? 0) >= n))) return null;
  return { level: 'hard', text: recipeShortageText(bot, label, call.count, all, stacks, have, chests), rule: 'craft.short' };
}

/** Render the same deficit at admission and execution from the inventory at that point.
 * Precondition: recipes exist and none can complete even a single batch. */
export function recipeShortageText(bot: Bot, label: string, count: number, all: readonly RecipeInputs[],
  stacks: Array<{ name: string; count: number }>, have: ReadonlyMap<number, number>, chests?: ChestBook): string {
  const options = all.map((r) => {
    const need = craftNeeds(r);
    // Keep the old one-batch bound for providers that omit their output yield.
    const batches = r.result && r.result.count > 0 ? Math.ceil(count / r.result.count) : 1;
    const miss = [...need]
      .map(([id, n]) => ({ id, gap: n * batches - (have.get(id) ?? 0) }))
      .filter((x) => x.gap > 0);
    return { miss, total: miss.reduce((a, b) => a + b.gap, 0) };
  });
  const gapsOf = (o: { miss: Array<{ id: number; gap: number }> }): string => o.miss
    .map((x) => `${zhName(bot.registry.items[x.id]?.name ?? String(x.id))}×${x.gap}`)
    .join('、');
  // 最小缺口并列时列出所有并列配方，与 skillCraft 使用相同的“或”连接语义。
  const min = Math.min(...options.map((o) => o.total));
  const closest = options.filter((o) => o.total === min);
  const tied = [...new Set(closest.map(gapsOf))];
  const more = tied.length > CRAFT_TIED_MAX
    ? `;这些只是缺口并列的配方示例，不是仅允许这些材料；还有 ${tied.length - CRAFT_TIED_MAX} 条配方缺口一样多` : '';
  const gaps = tied.slice(0, CRAFT_TIED_MAX).join(' 或 ');
  const planks = new Set(closest.flatMap(o => o.miss.map(x => bot.registry.items[x.id]?.name)
    .filter((name): name is string => !!name && name.endsWith('_planks'))));
  const logHint = planks.size ? plankSourceHint(stacks, zhName, planks) : '';
  const scope = count <= 1 ? '' : all.every(r => r.result && r.result.count > 0)
    ? `×${count}` : '（至少）';
  const shortage = `做${label}${scope}还差 ${gaps}${more}${logHint}`;
  if (!chests?.depositHint || bot.currentWindow || bot.inventory?.selectedItem || !inventoryReadConfirmed(bot)) {
    return shortage;
  }
  // A deposit is only a place to check. Never subtract it from the deficit or
  // choose a recipe for the caller when equally close alternatives disagree.
  const missing = (closest[0]?.miss ?? []).filter(({id}) => !have.get(id)
    && closest.every(o => o.miss.some(m => m.id === id)));
  const hints: PersonalDepositHint[] = [];
  try {
    for (const {id} of missing.slice(0, 2)) {
      const item = bot.registry.items[id]?.name;
      if (!item) continue;
      const hint = chests.depositHint(item, dimensionOf(bot));
      if (hint?.item === item) hints.push(hint);
    }
    return hints.length ? shortage + '。' + personalDepositText(hints) : shortage;
  } catch {
    return shortage; // An unavailable storage index must not bypass craft.short.
  }
}

const FULL_RATION_ADVICE = '饱食度已满 20/20，不用改吃其他普通口粮或去取食物。';

function nearbyFoodStorageNote(bot: Bot, deps: PrecheckDeps): string {
  if (routineHungerFull(bot.food, bot.game?.gameMode)) return '';
  const pos = bot.entity?.position;
  const foods = (bot.registry?.foodsByName ?? {}) as Record<string, { foodPoints?: number } | undefined>;
  if (!deps?.chests || !pos || !Object.keys(foods).length) return '';
  try {
    const dim = dimensionOf(bot);
    const { texts } = findNearbyFoodChests(deps.chests.chestsIn(dim), foods, pos, {
      maxDistance: 64, limit: 3, nameOf: zhName,
    });
    return texts.length > 0
      ? `；已知附近容器曾记录口粮：${texts.join('、')}（历史读数，核对归属与权限、当前存量及变体后再 take+eat）`
      : '';
  } catch {
    return '';
  }
}

/** eat:点名的食物是否存在。与 skillEat 共用精确物品 id 口径。 */
function precheckEat(
  bot: Bot,
  call: Extract<SkillCall, { skill: 'eat' }>,
  deps: PrecheckDeps,
): PrecheckNote | null {
  call = { ...call, item: nativeFoodId(call.item) };
  const foods = (bot.registry?.foodsByName ?? {}) as Record<string, unknown>;
  // 牛奶桶不给饱食度、不在 foods 表里,但它是喝得掉的(见 DRINKABLES)
  if (!foods[call.item] && !DRINKABLES[call.item]) {
    return { level: 'hard', text: notFoodText(bot, call.item) + nearbyFoodStorageNote(bot, deps), rule: 'eat.notFood' };
  }
  const stacks = itemsInReach(bot);
  if (!stacks.some((i) => i.name === call.item && i.count > 0)) {
    if (DRINKABLES[call.item]) {
      return { level: 'hard', text: `包里没有点名的${zhName(call.item)}（${call.item}）`, rule: 'eat.noStock' };
    }
    if (ordinaryFullMeal(call.item, bot.food, bot.registry?.foodsByName ?? {}, bot.game?.gameMode, call.confirm)) {
      return { level: 'hard', text: '包里没有点名的' + zhName(call.item) + '。' + FULL_RATION_ADVICE, rule: 'eat.noStock' };
    }
    const edible = edibleInBag(bot);
    return edible
      ? { level: 'hard', text: `包里没有点名的${zhName(call.item)};${edible}`, rule: 'eat.noStock' }
      : { level: 'hard', text: rationText(bot, deps), rule: 'eat.none' };
  }
  // 饮品不依赖饥饿值，不建议用其他口粮替代。
  if (DRINKABLES[call.item]) return null;
  if (bot.food >= 20) return null;
  const paused = pausedMeals(bot, stacks, { readOnly: true });
  if (reservedFoodOnly(bot,call.item,stacks))
    return { level:'hard',rule:'eat.unavailable',text:RESERVED_MEAL_NOTE+nearbyFoodStorageNote(bot,deps) };
  if (!call.confirm && namedMealBlocked(bot, call.item, stacks))
    return { level:'hard',rule:'eat.namedUnconfirmed',
      text:'同一命名变体未扣减且无进食信号；数量变化不证明可食。换普通口粮，不必关闭自动进食。'
        + (edibleInBag(bot) ?? '') + nearbyFoodStorageNote(bot,deps) };
  const retryMs = namedMealRetryMs(bot, call.item, stacks);
  if (retryMs > 0) return { level: 'hard', rule: 'eat.namedUnconfirmed',
    text: `命名 ${call.item} 连续未扣减，未再次使用；优先换其他口粮或补给。相同存量冷却 ${Math.ceil(retryMs / 1000)} 秒。` + (edibleInBag(bot) ?? '') };
  const caution = paused.has(call.item) ? `上次${zhName(call.item)}进食未确认，请核对背包和饥饿读数；` : '';
  const cooked = FOOD_COOKING[call.item];
  if (cooked && foods[cooked] && !paused.has(cooked) && stacks.some(item => item.count > 0 && item.name === cooked)) {
    return { level: 'soft', rule: 'eat.cookedAvailable',
      text: caution + `包里已有${zhName(cooked)}，通常比${zhName(call.item)}补更多饥饿与饱和；仍按点名物品进食，不自动替换。生熟对比可查 mc_knowledge get food/${call.item}` };
  }
  if (RISKY_FOODS.has(call.item)) {
    const safer = stacks.find((item) => item.count > 0 && foods[item.name] && !paused.has(item.name)
      && !RISKY_FOODS.has(item.name) && !SPECIAL_FOODS.has(item.name));
    const reference = foodRiskReference(call.item)!;
    const hunger = Math.ceil(bot.food ?? 20);
    const poisonSelfHarm = hunger >= 6 && reference.effects.some(ef => ef.effect === 'poison')
      ? `；⚠当前饥饿 ${hunger}/20 尚不危急，食用中毒食物只会扣血无法回血（河豚还会因饥饿 III 倒扣饱食并中毒掉至 1 血），无特殊验证目的请勿食用`
      : '';
    const reject = poisonMealWarning(call.item, call.confirm);
    return { level: reject ? 'hard' : 'soft', rule: safer ? 'eat.riskyWithSafe' : 'eat.risky',
      text: caution + `${reference.caution}（Java ${reference.source.version} 原版参考，服务器/物品组件可能覆盖）。`
        + (safer ? `包里还有${zhName(safer.name)}；` : '未见常规安全替代口粮；')
        + (reject ? `未确认中毒风险，不进食；` : `仍会按点名物品进食，不自动替换；`) + `详情查 mc_knowledge ${reference.knowledgeId}，事后核对状态效果${poisonSelfHarm}` };
  }
  return caution ? { level: 'soft', rule: 'eat.unconfirmed', text: caution + '仍按点名物品进食，不自动替换。' } : null;
}

/** Keep explicit choices visible, separately from routine recovery suggestions. */
export function edibleInBag(bot: Bot): string | null {
  const foods = (bot.registry?.foodsByName ?? {}) as Record<string, unknown>;
  const bag = bot.inventory.items();
  const off = offHandItem(bot);
  const paused = pausedMeals(bot, off ? [...bag, off] : bag, { readOnly: true });
  // Registry food IDs can also back special server items. Keep plain and
  // named stacks separate even when their base ID is the same.
  const counts = new Map<string, number>(), variants = new Map<string, number>();
  const excluded = new Map<string, number>();
  for (const it of bag) {
    if (!(it.count > 0 && foods[it.name])) continue;
    const group = mealExcluded(bot,it) ? excluded : itemCustomName(it) ? variants : counts;
    group.set(it.name, (group.get(it.name) ?? 0) + it.count);
  }
  // eat takes exact registry IDs. Recovery feedback must expose those IDs,
  // otherwise copying our localized observation repeats the same failed call.
  const label = (name: string): string => zhName(name) === name ? name : `${zhName(name)}(${name})`;
  const parts: string[] = [], other: string[] = [];
  const describe = (where: string, entries: Iterable<[string, number]>, named = false): void => {
    const routine: string[] = [];
    for (const [name, count] of entries) {
      const notes = [];
      if (paused.has(name)) notes.push('进食未确认，先核对');
      if (named) notes.push('命名变体，能否进食待核对');
      if (RISKY_FOODS.has(name)) notes.push('有风险');
      if (SPECIAL_FOODS.has(name)) notes.push('特殊补给');
      const item = `${label(name)}×${count}`;
      if (notes.length) other.push(`${where}${item}（${notes.join('，')}）`);
      else routine.push(item);
    }
    if (routine.length) parts.push(`${where}能吃的有:${routine.join('、')}`);
  };
  describe('包里', counts);
  describe('包里', variants, true);
  if (off && off.count > 0 && foods[off.name]) {
    if (mealExcluded(bot,off)) excluded.set(off.name,(excluded.get(off.name) ?? 0) + off.count);
    else describe('副手', [[off.name, off.count]], !!itemCustomName(off));
  }
  if (excluded.size) parts.push('本服不可食用：' + [...excluded].map(([name,n]) => label(name)+'×'+n).join('、'));
  if (other.length) parts.push(`不建议作常规口粮：${other.join('、')}`);
  return parts.length > 0 ? parts.join(';') : null;
}

/** 未知物品 id 的受阻说明，同时列出背包内词根相同的候选。 */
export function notFoodText(bot: Bot, item: string): string {
  const known = (bot.registry?.itemsByName ?? {}) as Record<string, unknown>;
  const foods = (bot.registry?.foodsByName ?? {}) as Record<string, unknown>;
  const named = known[item] ? [] : [...new Set(itemsInReach(bot)
    .filter(i => i.count > 0 && (foods[i.name] || DRINKABLES[i.name])
      && (zhName(i.name) === item || itemCustomName(i) === item))
    .map(i => i.name))];
  // 物品表没装出来时认不出"这个 id 不存在",退回旧说法:宁可少说不说错
  const head = named.length > 0
    ? `eat.item 需要完整物品 ID；当前显示名「${item}」对应 ${named.join('、')}，请按 ID 选择；未使用或替换任何物品`
    : Object.keys(known).length === 0 || known[item]
      ? `${zhName(item)}不是可进食物品`
      : `没有 ${item} 这样的物品`;
  // A wheat error must not turn into an immediately impossible carrot
  // request. Keep the ID diagnostic and all normal bag inspection APIs.
  if (routineHungerFull(bot.food, bot.game?.gameMode)) return head + '。' + FULL_RATION_ADVICE;
  // Similar names are not edible substitutes (wheat -> wheat_seeds caused a
  // repeated failed meal queue). Only offer registry-confirmed carried food.
  const food = edibleInBag(bot);
  return `${head}；${food ?? '未见已确认可直接进食的随身食物；原料须先按真实配方加工'}`;
}

/** 无食物时的事实读数，由 renderPrecheckNotes 渲染为独立的 [口粮] 行。 */
function rationText(bot: Bot, deps: PrecheckDeps): string {
  const ate = deps.lastAte?.() ?? null;
  const since = ate === null ? '这一场还没吃过东西' : `上次进食 ${Math.round((Date.now() - ate) / 60_000)} 分钟前`;
  return `包里没有任何食物;${since};饱食度 ${Math.round(bot.food ?? 0)}/20;生命 ${Math.ceil(bot.health ?? 0)}/${botMaxHealth(bot)}${nearbyFoodStorageNote(bot, deps)}`;
}

/** 玩家主物品栏格数:9 格快捷栏 + 27 格背包。盔甲四槽与副手不在其中 */
export const PLAYER_SLOTS = 36;

/**
 * 空格数。按**槽位**数,不按名字合并 —— 附魔件与工具堆叠上限是 1,每件各占一格,
 * 合并名字会把「三把镐」算成一格。
 */
function freeSlots(bot: Bot): number {
  return Math.max(0, PLAYER_SLOTS - bot.inventory.items().length);
}

/** 这件东西一格能摞几个;registry 读不到时按 64(原版多数如此) */
function stackMaxOf(bot: Bot, name: string): number {
  return (bot.registry?.itemsByName?.[name]?.stackSize as number | undefined) ?? 64;
}

/**
 * 再进 `count` 个 `name` 还要几格空位:先填包里已有的未满栈,剩下的按堆叠上限分格。
 * 纯算术,不问世界。
 */
function slotsNeeded(bot: Bot, name: string, count: number): number {
  const stackMax = stackMaxOf(bot, name);
  let room = 0;
  for (const it of bot.inventory.items()) {
    if (matchItemName(name, it.name, bot?.registry)) room += Math.max(0, stackMax - it.count);
  }
  return Math.ceil(Math.max(0, count - room) / stackMax);
}

/**
 * 报告背包剩余格数与本步所需格数，不自动插入 toss。
 * collect/pickup 的掉落种类在试算时未知，仅在背包无空格时报。
 */
function precheckSlots(bot: Bot, call: SkillCall): PrecheckNote | null {
  const free = freeSlots(bot);
  const count = Math.max(1, Number((call as { count?: number }).count ?? 1));
  const item = (call as { item?: string }).item;
  if (item) {
    const need = slotsNeeded(bot, item, count);
    if (need <= free) return null;
    const craftFullHint = free === 0 && call.skill === 'craft'
      ? '；这是合成前估计，放工作台或用尽原料也能腾格，等结算后再核对。若仍缺格先 stow，确需丢时整组丢弃至少 1 格杂物'
      : '';
    return {
      level: 'soft',
      text: `包里剩 ${free} 格空位,这一步${zhName(item)}×${count} 预计要占 ${need} 格${craftFullHint}`,
      rule: `${call.skill}.slots`,
    };
  }
  if (free > 0) return null;
  return {
    level: 'soft',
    text: `包里 ${PLAYER_SLOTS} 格全满了,这一步是往包里装东西`,
    rule: `${call.skill}.slotsFull`,
  };
}

/**
 * 背包里有没有这件东西:equip / use item / stow / toss 共用。
 * 已注册 ID 不替代成其他 ID；类别或显示名按执行器的同一选择口径查询。
 * 提示语也照抄技能的模糊命中那一句 —— 同一件事只有一个说法。
 */
function precheckHasItem(
  bot: Bot, item: string, verb: string, rule: string, pick?: string, allowCustomName = false,
): PrecheckNote | null {
  if (!item) return null;
  if (allowCustomName ? invItemNamed(bot, item, pick) : hasItem(bot, item, pick) > 0) return null;
  if (!inventoryReadConfirmed(bot)) {
    return { level: 'soft', text: `背包玩家槽还没完整同步，${verb}之前需确认有没有${zhName(item)}`, rule: `${rule}.inventorySync` };
  }
  // 有同 id 的几件而挑选词一件没中:那几件各自是什么,当场摆出来
  if (pick && hasItem(bot, item) > 0) {
    const same = bot.inventory.items()
      .filter((i) => matchItemName(item, i.name, bot?.registry))
      .map((i) => pickTargetOf(i, bot.registry as never));
    return { level: 'hard', text: pickMissText('包里', item, pick, same), rule };
  }
  const near = bot.inventory.items().filter((i) => i.name.includes(item)).map((i) => zhName(i.name));
  const hint = near.length > 0 ? `;名字带这几个字的有:${near.join('、')}` : '';
  const custom = allowCustomName ? [...new Set(bot.inventory.items().map((i) => itemCustomName(i)).filter(Boolean))].slice(0, 4) : [];
  const customHint = custom.length > 0 ? `;自定义物品请用背包显示名:${custom.join('、')}` : '';
  return { level: 'hard', text: `${allowCustomName ? noSuchItem(bot, item, pick).message : `包里没有${zhName(item)},${verb}不了`}${hint}${customHint}`, rule };
}

/** 五个「从包里拿东西下手」的技能:判据同一条,只有动词不同 */
function precheckItemStep(bot: Bot, call: SkillCall, verb: string): PrecheckNote | null {
  // The action revalidates the live cursor. A prior step may have returned it already.
  if (call.skill === 'toss' && (call.cursor || heldInventoryCursor(bot))) return null;
  const c = call as { item?: string; pick?: string };
  const note = precheckHasItem(bot, c.item ?? '', verb, `${call.skill}.noStock`, c.pick, call.skill === 'equip');
  return note && call.skill === 'toss' ? { ...note, text: missingTossItem(bot, call.item, call.pick).message } : note;
}

/** An empty hand cannot activate nearby air or liquid; item-directed uses remain uncovered. */
export function precheckEmptyUseTarget(
  bot: Bot, call: Extract<SkillCall, { skill: 'use' }>, deps: PrecheckDeps,
): PrecheckNote | null {
  if (call.at === undefined || call.item || call.target) return null;
  if (!Array.isArray(call.at) || call.at.length !== 3
    || !call.at.every((axis) => typeof axis === 'number' && Number.isFinite(axis))) return null;
  const position = bot.entity?.position;
  if (!position) return null;
  const cell = deps.resolve(call.at);
  if (!cell || Math.hypot(position.x - cell.x - 0.5,
    position.y - cell.y - 0.5, position.z - cell.z - 0.5) > PLACE_REACH) return null;
  const target = deps.blockAt(cell);
  if (!target || (!AIR_NAMES.has(target.name) && !LIQUIDS.has(target.name))) return null;
  return { level: 'hard', rule: 'use.emptyTarget',
    text: `${cellText(cell)} 是${AIR_NAMES.has(target.name) ? '空气' : zhName(target.name)}，空手右键不产生动作。`
      + '先探查目标格，确认可交互方块及坐标；不要靠相邻坐标试点来定位。' };
}

/** 拿可放置方块对空气格调用 use 不会放置方块；受理刻直接给出等价 build 写法，避免反复对着空气右键。 */
export function precheckPlaceableUseOnAir(
  bot: Bot, call: Extract<SkillCall, { skill: 'use' }>, deps: PrecheckDeps,
): PrecheckNote | null {
  if (call.at === undefined || !call.item || call.target) return null;
  if (!Array.isArray(call.at) || call.at.length !== 3
    || !call.at.every((axis) => typeof axis === 'number' && Number.isFinite(axis))) return null;
  const item = call.item.replace(/^minecraft:/u, '');
  if (!bot.registry?.blocksByName?.[item] || SEEDS.has(item)) return null;
  const cell = deps.resolve(call.at);
  if (!cell) return null;
  const target = deps.blockAt(cell);
  if (!target || !AIR_NAMES.has(target.name)) return null;
  const suggestion = JSON.stringify({ skill: 'build', material: item, anchors: [[cell.x, cell.y, cell.z]] });
  return {
    level: 'hard',
    rule: 'use.placeableOnAir',
    text: `${cellText(cell)} 是空气，不能用 use 右键空气格放置${zhName(item)}；放方块请改用 ${suggestion}（use.at 只用于点击已有实心方块）`,
  };
}

/** 点名物品缺货但目标格已是该方块时，受阻文案与执行器一致。 */
function precheckUseItemAt(
  bot: Bot,
  call: { item?: string; at?: unknown },
  deps: PrecheckDeps,
): PrecheckNote | null {
  const item = String(call.item ?? '');
  if (!item || invItemNamed(bot, item)) return null;
  const cell = call.at === undefined ? null : deps.resolve(call.at);
  const b = (cell ? deps.blockAt(cell) : null) as BlockLike;
  if (b && cell && matchItemName(item, b.name, bot?.registry)) {
    return {
      level: 'hard',
      text: `包里没有${zhName(item)};不过 (${cell.x},${cell.y},${cell.z}) 那一格本身就是${zhName(b.name)}——要右键它不用带 item`,
      rule: 'use.itemIsTheBlock',
    };
  }
  const note = precheckHasItem(bot, item, '用', 'use.noStock', undefined, true);
  if (note && !isAnyBoatEntityName(item.replace(/^minecraft:/, ''))) note.text += ';item 指背包里拿在手上使用的物品，不是世界里的点击对象。点击已有方块用现场确认的 at，不填同名 item；缺货不代表附近没有该方块';
  return note;
}

/** 人在哪个维度。与执行器 dimensionOf 同一条读法;一行属性读,不为它牵一条跨文件的线 */
function dimensionOf(bot: Bot): string {
  return String(bot.game?.dimension ?? 'overworld');
}

/**
 * surface 在下界不成立:顶上到 y=127 全是基岩,「露天」这件事不存在。
 * 执行器本来就当场驳回(skillSurface 的下界闸),这里只是把同一条判据提到受理刻说,
 * 终态不变 —— 省掉的是她排好一整单、跑到这一步才发现。
 */
function precheckSurfaceHere(bot: Bot): PrecheckNote | null {
  if (!dimensionOf(bot).includes('nether')) return null;
  return {
    level: 'hard',
    text: '在下界用不了 surface:顶上到 y=127 全是基岩,没有露天可去',
    rule: 'surface.nether',
  };
}

/**
 * 床只在主世界能睡,在下界/末地点它当场爆炸。
 *
 * **soft 不 hard**:执行器有意不拦这一下(打末影龙就是拿床当伤害手段,见 skillUse 的
 * bedBoom 注释),这里跟着不闸,只把后果提前到受理刻说清 —— 现有回执要等炸完才有
 * 一句解释,而炸掉的可能是自己脚边那道传送门。
 */
function precheckBedHere(
  bot: Bot,
  call: { at?: unknown },
  deps: PrecheckDeps,
): PrecheckNote | null {
  if (call.at === undefined) return null;
  const dim = dimensionOf(bot);
  if (dim.includes('overworld')) return null;
  const cell = deps.resolve(call.at);
  if (!cell) return null;
  const b = deps.blockAt(cell) as BlockLike;
  if (!b || !b.name.endsWith('_bed')) return null;
  return {
    level: 'soft',
    text: `(${cell.x},${cell.y},${cell.z}) 是${zhName(b.name)};床在${zhDimension(dim)}点下去会当场爆炸`
      + '(炸伤自己,也炸掉旁边的方块),躺不下',
    rule: 'use.bedExplodes',
  };
}

/** 种子族:锄地/种地的目标格口径判据认这些(与执行器的 SEED_CROP 同一批 id) */
const SEEDS = new Set([
  'wheat_seeds', 'beetroot_seeds', 'carrot', 'potato', 'melon_seeds', 'pumpkin_seeds',
  'torchflower_seeds', 'pitcher_pod', 'nether_wart',
]);

/** 已加载且适用的下方土格沿用执行器的点击口径。 */
function precheckSoilCell(
  bot: Bot,
  call: { item?: string; at?: unknown; face?: BlockFace },
  deps: PrecheckDeps,
): PrecheckNote | null {
  const item = String(call.item ?? '');
  if (call.at === undefined) return null;
  const hoe = isHoeUseItem(item);
  if (!hoe && !SEEDS.has(item)) return null;
  const cell = deps.resolve(call.at);
  if (!cell) return null;
  const b = deps.blockAt(cell) as BlockLike;
  if (!b) return null;
  // A composter consumes its block interaction before a held crop can plant.
  // Keep this as use on the requested block; no soil target is implied.
  if (b.name === 'composter') return null;
  if (hoe && !AIR_NAMES.has(b.name) && HOE_TILLED[b.name] === undefined) {
    const below = deps.blockAt({ x: cell.x, y: cell.y - 1, z: cell.z }) as BlockLike | null;
    const soilHint = below && HOE_TILLED[below.name] !== undefined
      ? `下方 (${cell.x},${cell.y - 1},${cell.z}) 是${zhName(below.name)}；先清空当前格的遮挡物，再对下方土格用锄头`
      : '先探查下方或相邻土格';
    return {
      level: 'hard',
      text: `(${cell.x},${cell.y},${cell.z}) 是${zhName(b.name)}，不是锄头能翻的土格；${soilHint}`,
      rule: 'use.hoeWrongBlock',
    };
  }
  if (hoe && HOE_TILLED[b.name] !== undefined
    && b.name !== 'rooted_dirt' && b.name !== 'farmland') {
    const above = deps.blockAt({ x: cell.x, y: cell.y + 1, z: cell.z }) as BlockLike | null;
    if (above && !AIR_NAMES.has(above.name)) return {
      level: 'hard',
      text: `(${cell.x},${cell.y},${cell.z}) 上方 (${cell.x},${cell.y + 1},${cell.z}) 是${zhName(above.name)}，当前不能锄地；先清除遮挡或换一格`,
      rule: 'use.hoeCovered',
    };
  }
  if (SEEDS.has(item) && !AIR_NAMES.has(b.name)) {
    const soil = item === 'nether_wart' ? 'soul_sand' : 'farmland';
    if (b.name !== soil) return {
      level: 'hard',
      text: `(${cell.x},${cell.y},${cell.z}) 是${zhName(b.name)}，${zhName(item)}要对${zhName(soil)}使用；先探查正确土格与上方空间`,
      rule: 'use.seedWrongBlock',
    };
    const flooding = floodedCropSpace(bot, cell, item);
    if (flooding) return { level: 'hard', text: flooding, rule: 'use.seedFlooded' };
  }
  if (!AIR_NAMES.has(b.name)) return null;
  if (farmingClickCell(bot, cell, item, call.face)) return null;
  const what = hoe ? '锄头' : '种子';
  const belowCell = { x: cell.x, y: cell.y - 1, z: cell.z };
  const below = deps.blockAt(belowCell) as BlockLike;
  const reading = below
    ? `下方 (${belowCell.x},${belowCell.y},${belowCell.z}) 是${zhName(below.name)}`
    : `下方 (${belowCell.x},${belowCell.y},${belowCell.z}) 未加载，无法确认`;
  return {
    level: 'soft',
    text: `(${cell.x},${cell.y},${cell.z}) 是空气；${reading}；${what}当前没有可用的点击面，先探查可用土格再修正目标和点击面`,
    rule: below ? 'use.soilCell' : 'use.soilUnloaded',
  };
}

/** tunnel 坡度判据与 skillTunnel 一致：Math.abs(rise) > run 表示超过 45°。 */
function precheckTunnel(bot: Bot, call: Extract<SkillCall, { skill: 'tunnel' }>, resolve: (a: unknown) => Cell | null,
  projectedStart?: Cell | null): PrecheckNote | null {
  // A preceding movement step has not run yet. With an unknown landing cell,
  // checking slope from the *current* position would falsely reject the plan.
  if (projectedStart === null) return null;
  const p = bot.entity?.position;
  if (!p) return null;
  const start = projectedStart ?? { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) };
  const target = resolve(call.at);
  if (!target) return null;
  const run = Math.max(Math.abs(target.x - start.x), Math.abs(target.z - start.z));
  const rise = target.y - start.y;
  // A previous queued step may already have reached this cell. Let the skill
  // report a no-op from its fresh position instead of inventing a blocked route.
  if (run === 0 && rise === 0) return null;
  const alignment = call.spiral ? spiralAlignmentError(start, target, projectedStart !== undefined) : null;
  if (alignment) return { level: 'hard', text: alignment, rule: 'tunnel.spiralAlignment' };
  if (run !== 0 && Math.abs(rise) > run) {
    return { level: 'hard', text: `坡度超过 45°:横 ${run} 格要升降 ${Math.abs(rise)} 格`, rule: 'tunnel.slope' };
  }
  const skyTower = openSkyTowerIssue(bot, start, target, call.spiral === true);
  if (skyTower) {
    return { level: 'hard', text: skyTower, rule: 'tunnel.openSkyTower' };
  }
  return null;
}

/** 深层作业判据线:目标 y 在这以下就是深板岩层,岩浆湖密度陡增 */
const DEEP_KIT_Y = 0;

/**
 * tunnel/excavate 的目标深度或 collect 的当前深度 y ≤ 0 且缺水桶时，
 * 以 soft 报告深度和缺失事实，不阻断执行。
 */
function precheckDeepKit(bot: Bot, call: SkillCall, deps: PrecheckDeps): PrecheckNote | null {
  let y: number | null = null;
  if (call.skill === 'tunnel') {
    y = deps.resolve((call as { at?: unknown }).at)?.y ?? null;
  } else if (call.skill === 'excavate') {
    const cells = deps.cellsOf(call);
    if (cells && cells.length > 0) y = Math.min(...cells.map((c) => c.y));
  } else if (call.skill === 'collect') {
    // collect 没有目标坐标,就地找块:看她现在站的深度
    y = bot.entity?.position ? Math.floor(bot.entity.position.y) : null;
  }
  if (y === null || y > DEEP_KIT_Y) return null;
  if (hasItem(bot, 'water_bucket') > 0) return null;
  return {
    level: 'soft',
    text: `这一步在 y=${y}(深板岩层),包里没有水桶;还没动工`,
    rule: `${call.skill}.deepNoWater`,
  };
}

function precheckBuild(
  bot: Bot,
  call: Extract<SkillCall, { skill: 'build' }>,
  deps: PrecheckDeps,
): PrecheckNote | null {
  // 蓝图允许盖到料尽，不适用单一材料的缺料判据。
  if ('blueprint' in call) return null;
  const mat = call.material;
  // BoatItem 通过使用物品并由服务端沿玩家视线做射线放置，不响应 use_item_on。
  // 船和竹筏应走 useBoat，不能按普通方块逐面放置。
  if (/_(boat|raft)$/.test(mat)) {
    return {
      level: 'hard',
      text: `${zhName(mat)}不是方块,build 放不出来(服务端按视线射线生成,只认「使用物品」);`
        + `改用 {"skill":"use","item":"${mat}","at":[x,y,z]} 指一格水面/地面`,
      rule: 'build.notBlock',
    };
  }
  const have = hasItem(bot, mat);
  // 贴面形态:参照方块不实心 ⇒ 那一处根本贴不上
  if ('on' in call && Array.isArray(call.on)) {
    const bad: Cell[] = [];
    let unloaded = 0;
    for (const spot of call.on) {
      const ref = deps.resolve(spot.at);
      if (!ref) continue;
      const rb = deps.blockAt(ref) as BlockLike;
      if (!rb) { unloaded++; continue; }
      if (rb.boundingBox !== 'block') bad.push(ref);
    }
    if (bad.length > 0) {
      const list = bad.slice(0, 3).map((c) => `(${c.x},${c.y},${c.z})`).join('、');
      return { level: 'hard', text: `${bad.length} 处贴不住(${list} 不是实心方块)`, rule: 'build.noRef' };
    }
    if (have === 0) return { level: 'hard', text: `包里没有${zhName(mat)}`, rule: 'build.noStock' };
    if (unloaded > 0) return { level: 'soft', text: `${unloaded} 处的区块没加载,读不到`, rule: 'build.unloaded' };
    return null;
  }
  // 锚点形态:先看料
  const cells = deps.cellsOf(call);
  if (have === 0) return { level: 'hard', text: `包里没有${zhName(mat)}`, rule: 'build.noStock' };
  if (cells && cells.length > 0) {
    // 只数还需要动手的格(已经是该方块/被占的不算)
    let todo = 0;
    let unloaded = 0;
    let supportIssue: string | null = null;
    const cover = isFloorCover(mat);
    for (const c of cells) {
      const b = deps.blockAt(c) as BlockLike;
      if (!b) { unloaded++; continue; }
      if (b.name === mat || (cover && b.name === 'leaf_litter')) continue;
      if (b.boundingBox === 'block') continue;
      if (cover) {
        const base = deps.blockAt({ x: c.x, y: c.y - 1, z: c.z });
        if (!base) { unloaded++; continue; }
        const issue = floorCoverIssue(c, base);
        if (issue) { supportIssue ??= issue; continue; }
      }
      todo++;
    }
    // An impossible cell must not consume stock needed by a valid sibling.
    // Unknown support is not a proven failure, and mixed plans can make progress.
    if (supportIssue && !todo && !unloaded) {
      return { level: 'hard', text: supportIssue, rule: 'build.missingSupport' };
    }
    if (todo > have) {
      return { level: 'hard', text: `要放 ${todo} 块${zhName(mat)},包里只有 ${have} 个,差 ${todo - have}`, rule: 'build.short' };
    }
    if (unloaded > 0) return { level: 'soft', text: `${unloaded} 格区块没加载,读不到`, rule: 'build.unloaded' };
    if (supportIssue) return { level: 'soft', text: supportIssue, rule: 'build.missingSupport' };
  }
  return null;
}

/** 活物当前不在目标半径内仅报告 soft；指定 entityId 若为另一类型（如 player 型 NPC）则直接指明。 */
function precheckTarget(bot: Bot, target: string, radius: number, rule: string, entityId?: number): PrecheckNote | null {
  if (!target) return null;
  const want = String(target).toLowerCase();
  const p = bot.entity?.position;
  if (!p) return null;
  if (entityId !== undefined) {
    const direct = bot.entities?.[entityId] as {
      id?: number; name?: string; username?: string; type?: string; isValid?: boolean;
      position?: { x: number; y: number; z: number };
    } | undefined;
    if (direct && direct !== bot.entity && direct.isValid !== false && direct.position) {
      const dist = Math.hypot(direct.position.x - p.x, direct.position.y - p.y, direct.position.z - p.z);
      if (dist <= radius) {
        const matched = want === 'chest_boat'
          ? isChestBoatEntityName(direct.name)
          : want === 'player'
            ? direct.type === 'player'
            : (direct.type === 'player' ? direct.username : direct.name)?.toLowerCase() === want;
        if (matched) return null;
        const actualType = direct.type === 'player' ? 'player' : (direct.name || direct.type || 'unknown');
        const displayName = (direct.type === 'player' ? direct.username : null) || entityCustomName(bot as never, direct as never);
        return {
          level: 'soft',
          rule: `${rule}.typeMismatch`,
          text: `entityId=${entityId}${displayName ? `（${displayName}）` : ''} 的实际实体类型为 ${actualType}，不是${zhEntity(target)}；`
            + `若要交互请改用 {"skill":"use","target":"${actualType}","entityId":${entityId}}`,
        };
      }
    }
  }
  let near = 0;
  for (const e of Object.values(bot.entities ?? {})) {
    const rec = e as { name?: string; username?: string; type?: string; position?: { x: number; y: number; z: number } };
    if (e === bot.entity) continue;
    const matched = want === 'player'
      ? rec.type === 'player' || String(rec.name ?? '').toLowerCase() === 'player'
      : String(rec.name ?? '').toLowerCase() === want
        || (rec.type === 'player' && String(rec.username ?? '').toLowerCase() === want);
    if (!matched) continue;
    const q = rec.position;
    if (!q) continue;
    if (Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z) <= radius) near++;
  }
  if (near > 0) return null;
  return { level: 'soft', text: `${radius} 格内这会儿没有${zhEntity(target)}`, rule };
}

function attackEntity(bot: Bot, target: string, entityId?: number): RangedTarget | null {
  const kind = attackIdentity(bot, target);
  if (!kind) return null;
  const want = kind.name.toLowerCase();
  const p = bot.entity?.position;
  if (!p) return null;
  let best: { target: RangedTarget; distance: number } | null = null;
  for (const entity of Object.values(bot.entities ?? {})) {
    const e = entity as {
      id?: number; name?: string; username?: string; type?: string; isValid?: boolean;
      position?: { x: number; y: number; z: number }; height?: number; width?: number;
    };
    const label = e.type === 'player' ? e.username : e.name;
    if (entity === bot.entity || e.isValid === false || (kind.entityOnly && e.type === 'player') || typeof e.id !== 'number' || !e.position
        || label?.toLowerCase() !== want || (entityId !== undefined && e.id !== entityId)) continue;
    const distance = Math.hypot(e.position.x - p.x, e.position.y - p.y, e.position.z - p.z);
    if (distance > attackTargetRadius(target) || (best && best.distance <= distance)) continue;
    best = {
      target: {
        id: e.id, position: e.position,
        ...(e.height === undefined ? {} : { height: e.height }),
        ...(e.width === undefined ? {} : { width: e.width }),
      },
      distance,
    };
  }
  return best?.target ?? null;
}

/** Reuse a late attack receipt only on positive evidence of an empty
 * selector. Even a currently occluded candidate leaves combat in charge. */
export function absentMobTarget(bot: Bot, call: Extract<SkillCall, { skill:'attack' }>): boolean {
  const id = attackIdentity(bot, call.target);
  const p = bot.entity?.position;
  const registry = bot.registry?.entitiesByName;
  if (!p || ![p.x,p.y,p.z].every(Number.isFinite) || !bot.entities || !registry || !id
      || id.name === 'player' || !Object.hasOwn(registry, id.name) || !registry[id.name]) return false;
  if (!id.entityOnly && Object.keys(bot.players ?? {}).some(name => name.toLowerCase() === id.name.toLowerCase())) return false;
  return !attackEntity(bot, call.target, call.entityId);
}

function precheckAttackTarget(bot: Bot, call: Extract<SkillCall, { skill: 'attack' }>): PrecheckNote | null {
  if (!bot.entity?.position || attackEntity(bot, call.target, call.entityId)) return null;
  return { level: 'soft', rule: 'attack.noTarget', text: `${attackTargetRadius(call.target)} 格内当前没有${zhEntity(call.target)}`
    + (call.entityId === undefined ? '' : ` entityId=${call.entityId}；没有改选同类，执行时仍需重新核对当前身份与视线`) };
}

/** Report the requested mode's current equipment without selecting a different mode. */
function precheckAttack(bot: Bot, call: Extract<SkillCall, { skill: 'attack' }>): PrecheckNote | null {
  const target = attackEntity(bot, call.target, call.entityId);
  if (call.weapon === 'unarmed' || (target && bot.entities[target.id]?.type === 'player' && !call.weapon && call.mode !== 'ranged' && call.mode !== 'kite'))
    return precheckAttackTarget(bot, call);
  if ((!call.mode || call.mode === 'auto') && inventoryReadConfirmed(bot) && !bestWeapon(bot)
    && !hasReadyRangedWeapon(bot)) {
    const target = precheckAttackTarget(bot, call);
    if (target) return target;
    return { level: 'soft', rule: 'attack.autoLoadout', text: `当前没有可用近战或远程武器，主手为 ${bot.heldItem?.name ?? '空手'}；`
      + 'auto 不会降级为空手挥击。若前序步骤取到武器，执行时重查；否则本步会明确受阻，法术与避险不受此检查限制。' };
  }
  if (call.mode === 'melee' && inventoryReadConfirmed(bot) && !bestWeapon(bot)) {
    const target = precheckAttackTarget(bot, call);
    if (target) return target;
    const ranged = selectRangedWeapon(bot);
    return { level: 'soft', rule: 'attack.meleeLoadout',
      text: `当前随身没有执行器可自动选用的近战武器，主手为 ${bot.heldItem?.name ?? '空'}；`
        + '本步明确指定 melee，只会近战挥击，不会射箭或投掷。'
        + (ranged ? `当前有可用的 ${ranged.item.name}${ranged.kind === 'bow' ? ' 和普通箭' : ''}；远程命中与安全位置尚未验证。` : '')
        + '这是受理时库存，执行前会重查；未改写模式或代为补给。' };
  }
  if (call.mode !== 'ranged' && call.mode !== 'kite') return precheckAttackTarget(bot, call);
  if (inventoryReadConfirmed(bot) && !hasReadyRangedWeapon(bot, call.weapon)) {
    const weapon = call.weapon ? `指定远程武器 ${call.weapon}` : '自动远程武器';
    return { level: 'hard', text: `当前${weapon}不可用；强制远程不会改用其他模式`, rule: 'attack.noRangedWeapon' };
  }
  if (!target) return precheckAttackTarget(bot, call);
  if (!hasRangedLos(bot, target)) {
    return { level: 'hard', text: `现在看不见${zhEntity(call.target)}的射线;强制远程不会改用近战`, rule: 'attack.noLos' };
  }
  return null;
}

export interface PrecheckDeps {
  /** Read only for a confirmed craft. Do not spend a delivery reservation in a hint. */
  deliveryStock?: () => ReadonlyMap<string,number>;
  /** 锚点 → 绝对格(执行器的 resolveAt) */
  resolve: (a: unknown) => Cell | null;
  /** 形状 → 格清单(执行器的 shapeCells);拿不到就返回 null,那一条判据跳过 */
  cellsOf: (c: SkillCall) => Cell[] | null;
  /** 读一格方块(执行器的 blockAtCell —— 它内部 new Vec3,不能直接传普通对象) */
  blockAt: (cell: Cell) => { name: string; boundingBox?: string } | null | undefined;
  /** 这一场上次吃东西的时刻(epoch ms);这一场还没吃过为 null。`[口粮]` 那行的四个数之一 */
  lastAte?: () => number | null;
  /** 容器上次开窗读数；只用于提示可能已满，不能代替这次开窗确认。 */
  chests?: ChestBook;
  /** 服务端声明过的方块保护区；返回范围说明，区外返回 null。不授予也不否决权限。 */
  protectedRegion?: (cell: Cell) => string | null;
}

function precheckStow(bot: Bot, call: Extract<SkillCall, { skill: 'stow' }>, deps: PrecheckDeps): PrecheckNote | null {
  const stock = precheckItemStep(bot, call, '存');
  if (stock?.rule === 'stow.noStock') {
    const hint = storageSelectorHint(bot, call.item);
    if (hint) return { ...stock, text: hint };
  }
  if (stock || !call.at || !deps.chests) return stock;
  const cell = deps.resolve(call.at);
  if (!cell) return null;
  const rec = deps.chests.get(dimensionOf(bot), cell);
  if (!rec || rec.usedSlots < rec.slots || rec.items.some((it) => matchItemName(call.item, it.name, bot?.registry))) return null;
  return {
    level: 'soft', rule: 'stow.lastSeenFull',
    text: `指定箱子 (${cell.x},${cell.y},${cell.z}) 上次开窗已占满 ${rec.usedSlots}/${rec.slots} 格，且没有${zhName(call.item)}可并堆；出发前考虑别的仓库，到场仍以重新开箱为准`,
  };
}

type MiningCall = Extract<SkillCall, { skill: 'collect' | 'excavate' | 'tunnel' | 'harvest' }>;

/** 已知目标的挖掘步骤在动工前排除缺工具与必然无掉落。 */
/**
 * lead 的三条:拴上那一下要包里真有绳(hard,缺了这一步一定驳回);要拴的那只这会儿
 * 在不在身边(soft,活物会自己走过来);`tie` 指的那一格是不是栅栏(hard —— 只有栅栏
 * 系得住绳,栅栏门和墙都不行,这条现在就可证)。
 */
function precheckLead(
  bot: Bot,
  call: { target?: string; tie?: unknown; off?: true },
  deps: PrecheckDeps,
): PrecheckNote | null {
  if (call.off) return null;
  if (call.target) {
    const stock = precheckHasItem(bot, 'lead', '拴', 'lead.noStock');
    if (stock) return stock;
  }
  if (call.tie !== undefined) {
    const cell = deps.resolve(call.tie);
    const b = cell ? (deps.blockAt(cell) as BlockLike) : null;
    if (cell && b && !(b.name.endsWith('_fence') || b.name === 'nether_brick_fence')) {
      return {
        level: 'hard',
        text: `(${cell.x},${cell.y},${cell.z}) 是${zhName(b.name)},绳系不上去——只有栅栏系得住(栅栏门不行)`,
        rule: 'lead.notFence',
      };
    }
  }
  return call.target ? precheckTarget(bot, call.target, 32, 'lead.noTarget') : null;
}

function precheckMiningTool(bot: Bot, call: SkillCall, deps: PrecheckDeps): PrecheckNote | null {
  if (call.skill !== 'collect' && call.skill !== 'excavate' && call.skill !== 'tunnel' && call.skill !== 'harvest') return null;
  const tool = (call as MiningCall).tool;
  // tool:"hand" 显式表示徒手强挖（不保掉落，也不要求背包有同名物品），与 tools.ts miningToolPlan 一致。
  if (tool === 'hand') return null;
  // 与执行器 chooseTool 同一个范围:包里加副手
  const inventory = itemsInReach(bot);
  const exact = tool && tool !== 'fastest'
    ? inventory.find((entry) => entry.name === tool && entry.count > 0)
    : null;
  if (tool && tool !== 'fastest' && !exact) {
    return {
      level: 'hard',
      text: `包里没有本步指定的${zhName(tool)};不会改用别的工具`,
      rule: `${call.skill}.toolNoStock`,
    };
  }
  const blocks = new Set<string>();
  if (call.skill === 'collect' || call.skill === 'harvest') blocks.add(call.block);
  if (call.skill === 'excavate') {
    for (const cell of deps.cellsOf(call) ?? []) {
      const block = deps.blockAt(cell);
      if (block && block.name !== 'air' && block.name !== 'water' && block.name !== 'lava') blocks.add(block.name);
    }
  }
  const registry = bot.registry as unknown as {
    blocksByName?: Record<string, { harvestTools?: Record<string, unknown> } | undefined>;
    items?: Record<number, { name?: string } | undefined>;
  };
  for (const block of blocks) {
    const harvest = Object.keys(registry.blocksByName?.[block]?.harvestTools ?? {});
    if (harvest.length === 0) continue;
    const names = harvest.map((id) => registry.items?.[Number(id)]?.name).filter((name): name is string => !!name);
    const rank = ['wooden', 'golden', 'stone', 'iron', 'diamond', 'netherite'];
    const required = rank.flatMap((tier) => names.filter((name) => name.startsWith(tier)))[0] ?? names[0];
    if (!exact && inventory.some((item) => harvest.includes(String(item.type)))) continue;
    if (!exact) {
      return {
        level: 'hard',
        text: `包里没有能保住${zhName(block)}掉落的工具${required ? `,要${zhName(required)}及以上` : ''};还没动方块`,
        rule: `${call.skill}.toolNoDrop`,
      };
    }
    if (harvest.includes(String(exact.type))) continue;
    return {
      level: 'hard',
      text: `本步指定的${zhName(exact.name)}挖${zhName(block)}不掉东西${required ? `,要${zhName(required)}及以上` : ''};不会改用别的工具`,
      rule: `${call.skill}.toolNoDrop`,
    };
  }
  return null;
}

/**
 * 单步试算；全部通过或未覆盖时返回 null。goto 路线试算由 dryRun 单独处理。
 * 每步至多返回一条，hard 优先于 soft。
 */
export function precheckStep(bot: Bot, call: SkillCall, deps: PrecheckDeps,
  projectedStart?: Cell | null): PrecheckNote | null {
  if (!bot?.inventory) return null;
  if ((call as { dryRun?: boolean }).dryRun) return null; // 试算本身不用再试算
  try {
    const region = precheckProtectedRegion(call, deps);
    if (region) return region;
    const tool = precheckMiningTool(bot, call, deps);
    if (tool) return tool;
    switch (call.skill) {
      case 'craft': return precheckCraft(bot, call as never, deps.chests, deps.deliveryStock) ?? precheckSlots(bot, call);
      case 'eat': return precheckEat(bot, call, deps);
      case 'build': return precheckBuild(bot, call as never, deps);
      case 'tunnel': return precheckTunnel(bot, call as never, deps.resolve, projectedStart) ?? precheckDeepKit(bot, call, deps);
      case 'excavate': return precheckDeepKit(bot, call, deps);
      case 'equip':
        return call.item && (equippedAlready(bot, call.item, call.hand, call.pick) || offHandHas(bot, call.item, call.pick)
          || (call.hand && wornItemNamed(bot, call.item, call.pick)))
          ? null : precheckItemStep(bot, call, '拿');
      case 'toss': return precheckItemStep(bot, call, '扔');
      case 'stow': return precheckStow(bot, call, deps);
      case 'anvil': return precheckItemStep(bot, call, '用');
      case 'grindstone': return precheckItemStep(bot, call, '磨');
      case 'take': {
        // Exact block-only identifiers cannot select an inventory stack. Never
        // silently withdraw an alternative (especially from shared storage).
        const item=call.item?.replace(/^minecraft:/u,'');
        const items=bot.registry?.itemsByName,blocks=bot.registry?.blocksByName;
        if (item && /^[a-z0-9_]+$/u.test(item) && items && blocks
            && Object.hasOwn(blocks,item) && !Object.hasOwn(items,item)
            && !Object.hasOwn(items,call.item!)) {
          const alt=blockStateItem('minecraft:'+item).item;
          if (alt && alt!==item && Object.hasOwn(items,alt)) {
            const count=hasItem(bot,alt);
            return {level:'hard',rule:'take.blockOnly',
              text:item+' 是方块标识，不能从箱子拿。对应物品 '+alt+'（当前随身同类 '+count+'）。'
                +'先核对所需数量，只有实际不足时再取差额。'};
          }
        }
        const capacity = precheckSlots(bot,call);
        if (capacity || !call.item) return capacity;
        const hint = storageSelectorHint(bot, call.item);
        return hint ? { level: 'soft', rule: 'take.itemId', text: hint } : null;
      }
      case 'collect': return precheckSlots(bot, call) ?? precheckDeepKit(bot, call, deps);
      case 'harvest': return precheckSlots(bot, call);
      case 'pickup': return precheckSlots(bot, call);
      case 'surface': return precheckSurfaceHere(bot);
      case 'lead': return precheckLead(bot, call as never, deps);
      case 'use': {
        const empty = precheckEmptyUseTarget(bot, call, deps);
        if (empty) return empty;
        const item = (call as { item?: string }).item;
        if (item) {
          return precheckUseItemAt(bot, call as { item?: string; at?: unknown }, deps)
            ?? precheckPlaceableUseOnAir(bot, call, deps)
            ?? precheckSoilCell(bot, call as { item?: string; at?: unknown }, deps)
            ?? precheckBedHere(bot, call as { at?: unknown }, deps);
        }
        const tgt = (call as { target?: string }).target;
        const eid = (call as { entityId?: number }).entityId;
        if (tgt) return precheckTarget(bot, tgt, 32, 'use.noTarget', eid);
        return precheckBedHere(bot, call as { at?: unknown }, deps);
      }
      case 'attack': return precheckAttack(bot, call);
      default: return null;
    }
  } catch {
    return null; // 试算自己不许成为故障源
  }
}

/** 改方块的步骤落在服务端声明的保护区内时提前说明；行走、开门和使用按钮不受限，执行刻仍以服务端逐格回执为准。 */
function precheckProtectedRegion(call: SkillCall, deps: PrecheckDeps): PrecheckNote | null {
  if (!deps.protectedRegion || ('dryRun' in call && call.dryRun)) return null;
  if (call.skill !== 'build' && call.skill !== 'excavate' && call.skill !== 'tunnel' && call.skill !== 'harvest') return null;
  const anchors: Cell[] = [];
  const add = (anchor: unknown) => { if (anchor !== undefined) { const cell = deps.resolve(anchor); if (cell) anchors.push(cell); } };
  if ('at' in call) add(call.at);
  if ('anchors' in call && Array.isArray(call.anchors)) call.anchors.forEach(add);
  if ('on' in call && Array.isArray(call.on)) call.on.forEach(face => add(face?.at));
  const shaped = call.skill === 'build' ? deps.cellsOf(call) : null;
  const cells = shaped?.length ? shaped : anchors;
  let first: string | null = null, inside = 0;
  for (const cell of cells) {
    const region = deps.protectedRegion(cell);
    if (region) { first ??= region; inside++; }
  }
  if (!first) return null;
  return { level: 'hard', rule: 'terrain.protectedRegion',
    text: `${call.skill} 有 ${inside}/${cells.length} 个目标格落在${first}；区内采集、建造会被服务端拒绝，换到范围外再提交` };
}

/**
 * 整单试算(受理刻)。只收否定,全通返回空数组 —— 1418 次受理都挂一段试算,
 * 她会调不动也会读吐;只报否定才让信号稀缺、token 成本近零。
 */
export function precheckSteps(bot: Bot, steps: SkillCall[], deps: PrecheckDeps): Array<{ index: number; note: PrecheckNote }> {
  const out: Array<{ index: number; note: PrecheckNote }> = [];
  let projectedStart: Cell | null | undefined;
  for (let i = 0; i < steps.length; i++) {
    const current = steps[i];
    const previous = steps[i - 1];
    if (current.skill === 'use' && current.at !== undefined && !current.item
      && previous?.skill === 'equip' && previous.item && previous.hand !== 'off'
      && (previous.hand === 'main' || equipDestOf(previous.item, bot.registry) === 'hand')) {
      out.push({ index: i, note: { level: 'soft', rule: 'use.clearsEquippedHand',
        text: `use.at 省略 item 会先清空主手，不会沿用前一步装备的「${previous.item}」。`
          + `若要拿它右键，本步显式填写 item:"${previous.item}"；空手交互可保留原写法。` } });
    }
    const relativeTunnelAfterMove = current.skill === 'tunnel' && projectedStart !== undefined
      && (!Array.isArray(current.at) || !current.at.every((n) => typeof n === 'number'));
    if (current.skill === 'tunnel' && current.spiral && !current.dryRun
      && previous?.skill === 'goto' && !previous.exact && !previous.dryRun) {
      out.push({ index: i, note: { level: 'soft', rule: 'tunnel.nearApproach',
        text: '前一步 goto 允许在目标邻域结束，尚未确认螺旋起点的 X/Z 对齐；'
          + '执行时核对实际脚格。相同目标列、同一高度的安全邻格可步行对齐；需严格站位可用 exact:true。' } });
    }
    const note = precheckStep(bot, current, deps, relativeTunnelAfterMove ? null : projectedStart);
    if ((note?.rule === 'use.emptyTarget' || note?.rule === 'use.placeableOnAir') && i > 0) continue; // Earlier steps may change hand or cell.
    if (current.skill === 'goto' && !current.dryRun) {
      const at = current.at;
      projectedStart = current.exact && !current.groundY && Array.isArray(at) && at.length === 3 && at.every((n) => Number.isInteger(n))
        ? deps.resolve(at) : null;
    } else if (current.skill === 'tunnel' && !current.dryRun) {
      // A spiral rotates through its shaft, and until may stop any tunnel early.
      // The requested endpoint is not a verified next starting cell.
      projectedStart = null;
    }
    if (note?.rule === 'terrain.protectedRegion') { out.push({ index: i, note }); continue; }
    if (!note) continue;
    // 受理刻只看得见当前背包；同单前面的取物/制作成功后才会有的材料，
    // 不能在这里误报「手里没有」。执行时的因果闸仍会处理上游落空。
    const neededItem = 'item' in current && typeof current.item === 'string' ? current.item : null;
    if (note.rule.endsWith('.noStock') && neededItem !== null
      && steps.slice(0, i).some((earlier) =>
        (earlier.skill === 'take' || earlier.skill === 'pickup' || earlier.skill === 'craft')
        && 'item' in earlier && typeof earlier.item === 'string'
        && (matchItemName(neededItem, earlier.item, bot?.registry) || matchItemName(earlier.item, neededItem, bot?.registry)))) continue;
    // 同单先锄后种时，受理刻看见的是锄地前的草方块；种子的执行刻会重读耕地。
    // 相对落点前面若还有 goto，也不能把当前站位误当作将来的目标格。
    if (current.skill === 'use' && ['use.seedWrongBlock', 'use.seedFlooded', 'use.hoeWrongBlock', 'use.hoeCovered', 'use.soilCell'].includes(note.rule)
      && current.at !== undefined) {
      const relative = Array.isArray(current.at) && current.at.some((n) => typeof n !== 'number');
      if (relative && steps.slice(0, i).some((earlier) => earlier.skill === 'goto')) continue;
      if (['use.seedWrongBlock', 'use.soilCell'].includes(note.rule) && current.item && SEED_CROP[current.item]
        && (!current.face || current.face === 'up')) {
        const requested = deps.resolve(current.at);
        const currentBlock = requested ? deps.blockAt(requested) : null;
        const soil = requested && currentBlock && AIR_NAMES.has(currentBlock.name)
          ? { x: requested.x, y: requested.y - 1, z: requested.z } : requested;
        if (soil && steps.slice(0, i).some((earlier) => {
          if (earlier.skill !== 'use' || !earlier.item || !isHoeUseItem(earlier.item) || earlier.at === undefined) return false;
          const target = deps.resolve(earlier.at);
          if (!target) return false;
          const aligned = farmingClickCell(bot, target, earlier.item, earlier.face) ?? target;
          return aligned.x === soil.x && aligned.y === soil.y && aligned.z === soil.z;
        })) continue;
      }
    }
    out.push({ index: i, note });
  }
  return out;
}

/** 受理回执注明“还没动工”，区分预检与执行结果；只报事实，不修改任务。 */
export function renderPrecheckNotes(hits: Array<{ index: number; note: PrecheckNote }>): string | null {
  if (hits.length === 0) return null;
  // 「包里没有任何食物」不与「你没有锄头」同排版:它是全场最高频的一条,混排三场
  // 无人升级。拎成独立前缀行,格式照 `[现场]`——那句是水桶 25 次失败里唯一没让她跑偏的。
  const ration = hits.find((h) => h.note.rule === 'eat.none');
  const rest = hits.filter((h) => h.note.rule !== 'eat.none');
  const hard = rest.filter((h) => h.note.level === 'hard');
  const soft = rest.filter((h) => h.note.level === 'soft');
  const one = (h: { index: number; note: PrecheckNote }): string => `第 ${h.index + 1} 步${h.note.text}`;
  const parts: string[] = [];
  if (hits.some((h) => h.note.rule === 'craft.short')) {
    parts.push('合成试算仅按受理时当前已确认库存，未计入前面尚未执行步骤的产出或消耗；实际动工时会按当时库存重查');
  }
  if (hard.length > 0) parts.push(`试算(还没动工):${hard.map(one).join(';')}`);
  if (soft.length > 0) parts.push(`另外:${soft.map(one).join(';')}`);
  const body = parts.join('。');
  if (!ration) return body;
  const line = `[口粮] ${ration.note.text}`;
  return body ? `${line}\n${body}` : line;
}
