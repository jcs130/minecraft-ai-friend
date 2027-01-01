import { ShowPacer, withShowPacer } from './show.ts';
import { nativeFoodId, ordinaryFullMeal, poisonMealWarning } from './nutrition.ts';
import { portableStorageAdvice } from './storage-relief.ts';
import { confirmMeal, mealScope, mealVariant, mealExcluded, reservedFoodOnly, RESERVED_MEAL_NOTE, namedMealBlocked, namedMealKey, namedMealRetryMs, noteMealTrial, pauseAutomaticMeal, usableMealStacks } from './auto-meal.ts';
/**
 * 合成、吃喝与换装:craft、eat、equip。
 *
 * 配方只认服务端给的那一份;吃喝与换装都等服务端回话再报。
 */
import type { Bot } from 'mineflayer';
import { craftItemDef, craftNeeds, registeredCraftItem } from './craft-product.ts';
export { craftItemDef, craftNeeds } from './craft-product.ts';
import { worldDimensionOf } from './world-scope.ts';
import { Aborted, SkillBlocked, SkillNoop, checkAbort, sleep, type SkillContext } from './skill-context.ts';
import { type SkillCall } from './skills.ts';
import { zhEffect, zhName } from './names.ts';
import { gridText, zhErrorText } from './receipt.ts';
import {
  CRAFT_SETTLE_MS, INVENTORY_SLOTS, awaitCraftGain, invCount, invCountById, invGains,
  invItemNamed, invSnapshot, invVariantGains, invVariantSnapshot,
  itemsInReach, namedLike, noSuchItem, offHandItem, playerInvIn, type InvItem,
} from './inventory.ts';
import { Vec3 } from 'vec3';
import { currentEyeHeight } from './perception-sight.ts';
import { CRAFTING_STATION, ensureStation, isGroundedFacilityBlock, type Station } from './placement.ts';
import { assertBlockVisibleForInteraction } from './travel.ts';
import {
  WINDOW_SETTLE_MS, openStationWindow, putIntoStation, stationItemFacts,
} from './containers.ts';
import { HANDHELD_SUFFIXES, equipDestOf, equippedAlready } from './tools.ts';
import { DRINKABLES, maxDurabilityOf, readDamage, readEnchants } from './item-facts.ts';
import { noteAte } from './placed-ledger.ts';
import { edibleInBag, notFoodText, recipeShortageText, unknownCraftItemText } from './precheck.ts';
import { pickLabel, pickTargetOf } from './item-pick.ts';
import { itemCustomName } from './item-display.ts';
import { planTaggedCraft, taggedCraftChoice } from './tagged-crafting.ts';
import { isInventoryClickError, resumeInventoryCursor } from './inventory-click-sync.ts';
import { inventoryReadConfirmed } from './inventory-window-sync.ts';
import { clearOffHandConfirmed, equipHandConfirmed, equipSlotConfirmed } from './equipment.ts';
import { takeWornItem } from './equipment-access.ts';
import { restorePersonalCraftInputs } from './mineflayer-fixes.ts';
import { CraftResultSlotTimeout, observeCraftGrid } from './craft-grid-observation.ts';
import { beginViewerInteraction, finishViewerInteraction } from './viewer-interaction.ts';
import { bodyInWater } from './terrain.ts';
import { isAnyBoatEntityName } from './boat-entities.ts';
import { carriedBoatItems, carriedBoatUseHint, isPlainBoatItemName, visibleEmptyBoatsNear } from './water-voyage.ts';

/**
 * `bot.craft` 吃的配方数据面(见 mineflayer-fixes 的覆写版):
 * 只是"哪一格放哪个 id"的摆位指令,**不是许可证** —— 产出由服务端裁决。
 */
export interface CraftRecipeLike {
  result: { id: number | null; count: number };
  inShape?: Array<Array<{ id: number } | null>> | null;
  ingredients?: Array<{ id: number }> | null;
  requiresTable: boolean;
  /** Optional ordered inventory slots to draw ingredients from (e.g. most-damaged plain tools for 2x2 repair). */
  preferredSlots?: Map<number, number[]>;
}

/** A missing crafting recipe is independent of inventory or earlier queued work. */
export function missingCraftRecipeText(item: string): string {
  return `当前客户端的合成配方表里没有${zhName(item)}的做法。`
    + '若需要烧炼，用 smelt 的 input/fuel 指定实际原料和燃料 ID，先用 mc_help 核对参数及熔炉条件；'
    + 'grid 仅用于已知的合成格配方，不能代替烧炼。';
}

/** 她自己摆的格子 → 摆位指令。产物不预设:产出槽出什么就是什么 */
export function recipeFromGrid(bot: Bot, grid: string[][]): CraftRecipeLike {
  const width = Math.max(...grid.map((r) => r.length));
  const inShape = grid.map((row) => {
    const cells: Array<{ id: number } | null> = [];
    for (let x = 0; x < width; x++) {
      const name = row[x] ?? '';
      if (!name) { cells.push(null); continue; }
      const def = registeredCraftItem(bot, name);
      if (!def) throw new SkillBlocked(unknownCraftItemText(bot, name));
      cells.push({ id: def.id });
    }
    return cells;
  });
  return {
    result: { id: null, count: 1 },
    inShape,
    // 2x2 徒手放得下,再大就要工作台
    requiresTable: grid.length > 2 || width > 2,
  };
}

export function itemDamageUsed(item: { name: string; durabilityUsed?: unknown; componentMap?: Map<string, { data?: unknown }>; components?: Array<{ type?: string; data?: unknown }>; nbt?: unknown }): number {
  const d = readDamage(item as never);
  if (d !== null) return Math.max(0, d);
  return typeof item.durabilityUsed === 'number' && Number.isFinite(item.durabilityUsed)
    ? Math.max(0, item.durabilityUsed)
    : 0;
}

/**
 * Finds unenchanted, unnamed durability item types in the player's inventory
 * that have at least 2 damaged copies eligible for safe 2x2 bare-hand merge repair.
 */
export function listBotRepairableDuplicates(
  bot: Bot,
): Array<{ itemId: number; itemName: string; damagedCount: number }> {
  const byType = new Map<number, { itemId: number; itemName: string; damagedCount: number }>();
  for (const item of playerInvIn(bot, bot.currentWindow).items()) {
    if (item.count <= 0) continue;
    if (maxDurabilityOf(item.name) === null) continue;
    if (readEnchants(item as never, bot.registry as never).length > 0) continue;
    if (itemCustomName(item as never) !== null) continue;
    if (itemDamageUsed(item) <= 0) continue;
    const entry = byType.get(item.type) ?? { itemId: item.type, itemName: item.name, damagedCount: 0 };
    entry.damagedCount += item.count;
    byType.set(item.type, entry);
  }
  return [...byType.values()]
    .filter((entry) => entry.damagedCount >= 2)
    .sort((a, b) => b.damagedCount - a.damagedCount || a.itemName.localeCompare(b.itemName));
}

interface RepairCombineInfo {
  itemId: number;
  itemName: string;
  preferredSlots: Map<number, number[]>;
  beforeCount: number;
  beforeTotalDamage: number;
}

/**
 * Safely selects the 2 most-damaged unenchanted, unnamed copies when merging
 * duplicate durability items in a bare-hand 2x2 grid, refusing to strip
 * enchantments/custom names or waste full-durability tools.
 */
function repairCombineSelection(
  bot: Bot,
  grid: string[][],
  count: number,
): RepairCombineInfo | null {
  const width = Math.max(...grid.map((r) => r.length));
  if (grid.length > 2 || width > 2) return null;
  const cells = grid.flatMap((row) => row).filter((name): name is string => typeof name === 'string' && name.length > 0);
  if (cells.length !== 2) return null;
  const firstDef = registeredCraftItem(bot, cells[0]!);
  const secondDef = registeredCraftItem(bot, cells[1]!);
  if (!firstDef || !secondDef || firstDef.id !== secondDef.id) return null;
  if (maxDurabilityOf(firstDef.name) === null) return null;
  if (count !== 1) {
    throw new SkillBlocked('徒手 2×2 合并修理每次只合成 1 件，请在结果确认后再决定是否继续合并。');
  }

  const label = zhName(firstDef.name);
  const matches = playerInvIn(bot, bot.currentWindow).items().filter((item) => item.type === firstDef.id && item.count > 0);
  const totalCount = matches.reduce((sum, item) => sum + item.count, 0);
  if (totalCount < 2) {
    throw new SkillBlocked(`合并修理${label}至少需要 2 把同类工具，当前包里只有 ${totalCount} 把。`);
  }

  const plain: typeof matches = [];
  for (const item of matches) {
    const enchanted = readEnchants(item as never, bot.registry as never).length > 0;
    const named = itemCustomName(item as never) !== null;
    if (!enchanted && !named) plain.push(item);
  }
  const plainCount = plain.reduce((sum, item) => sum + item.count, 0);
  if (plainCount < 2) {
    throw new SkillBlocked(
      `包里的${label}含附魔或自定义命名（徒手 2×2 合并会清空附魔和名字，且至少需要 2 把普通未附魔的受损工具）；请用铁砧 anvil {"op":"repair",...} 修理，避免损失附魔。`,
    );
  }

  const ranked = [...plain].sort((a, b) => itemDamageUsed(b) - itemDamageUsed(a));
  const pickedSlots: number[] = [];
  let anyDamaged = false;
  for (const item of ranked) {
    if (itemDamageUsed(item) > 0) anyDamaged = true;
    for (let k = 0; k < item.count && pickedSlots.length < 2; k++) {
      pickedSlots.push(item.slot);
    }
    if (pickedSlots.length >= 2) break;
  }
  if (!anyDamaged) {
    throw new SkillBlocked(`包里的普通${label}均为满耐久，无需合并修理。`);
  }
  const beforeTotalDamage = matches.reduce((sum, item) => sum + itemDamageUsed(item) * item.count, 0);
  return {
    itemId: firstDef.id,
    itemName: firstDef.name,
    preferredSlots: new Map([[firstDef.id, pickedSlots]]),
    beforeCount: totalCount,
    beforeTotalDamage,
  };
}

// Track confirmed station gains, never an accepted task or merely having the item.
// A consumption or world change invalidates the hint. Explicit counts stay additive.
const stations = new WeakMap<Bot, Map<string,{world:string; at:number; stock:number}>>();
export function recordStationGain(bot:Bot, name:string, stock:number, now=Date.now()) {
  if (!/^(?:anvil|enchanting_table|smithing_table|grindstone|stonecutter|brewing_stand)$/.test(name) || stock<1) return;
  let recent=stations.get(bot);
  if(!recent) stations.set(bot,recent=new Map());
  recent.set(name,{world:worldDimensionOf(bot),at:now,stock});
}
export function stationInBag(bot:Bot,name:string,now=Date.now()):string|null {
  const recent=stations.get(bot), entry=recent?.get(name);
  if(!entry)return null;
  if(entry.world!==worldDimensionOf(bot)||now<entry.at||now-entry.at>=90_000){
    recent?.delete(name);return null;
  }
  if(!inventoryReadConfirmed(bot))return null;
  const stock=invCount(bot,n=>n===name);
  if(stock<entry.stock){recent?.delete(name);return null;}
  return '刚已合成'+zhName(name)+'，背包核实共 '+stock+' 个。放置用 build 的 material="'+name+'" 和目标 anchors。';
}

/** Check the selected input grid. Never spend a promised item on evidence
 * that its output might later restore it. The player inventory excludes the
 * other side of an open container. */
function deliveryConflict(bot: Bot, recipe: CraftRecipeLike, keep?: ReadonlyMap<string,number>, repetitions=1) {
  if (!keep?.size) return;
  for (const [id, units] of craftNeeds(recipe)) {
    const item = bot.registry.items[id]?.name;
    if (!item) continue;
    const floor = keep.get(item);
    if (!floor) continue;
    const carried = invCountById(bot,id);
    const free = Math.max(0,carried-floor);
    if (units*repetitions > free) {
      return '待交付 '+item+' 要留 '+floor+'，随身 '+carried+'，可用 '+free+'，本配方要消耗 '+units*repetitions+
        '。换原料或先核对交付计划；仓库线索不算随身余量。';
    }
  }
}

export function craftShortageWithStock(bot: Bot, ctx: Pick<SkillContext, 'materialFloor' | 'deliveryStock'>,
  product: { id: number; name: string }, count: number, gap: string): string {
  const held = invCountById(bot, product.id);
  if (held < count) return gap;
  const storage = product.name === 'chest' || product.name === 'barrel' ? portableStorageAdvice(bot, ctx) : '';
  const reuse = maxDurabilityOf(product.name)
    ? '若只为使用，先核对耐久和预留再用现有装备。' : '';
  return gap + '；包里虽有 ' + held + ' 个成品，但未现场合成。持有≠任务制作进度。' + reuse + storage;
}

export async function skillCraft(
  bot: Bot, call: Extract<SkillCall, { skill: 'craft' }>, ctx: SkillContext,
): Promise<string> {
  // A late authoritative snapshot can leave materials on the cursor. Restore
  // them before selecting a recipe, rather than misdiagnosing them as missing.
  try {
    await resumeInventoryCursor(bot, typeof ctx.aborted === 'function' ? () => checkAbort(ctx) : undefined);
    await restorePersonalCraftInputs(bot, ctx);
  } catch (err) {
    if (!isInventoryClickError(err)) throw err;
    throw new SkillBlocked(`合成前归还游标物品未完成，合成格或游标仍待确认: ${(err as Error).message}`, [], 'server', 'inventory-click-sync');
  }
  const nameOf = (id: number): string => {
    const raw = (bot.registry.items as Record<number, { name: string }>)[id]?.name;
    return raw ? zhName(raw) : `#${id}`;
  };
  const registry = bot.registry;

  const keep = ctx.deliveryStock?.();
  let recipe: CraftRecipeLike;
  let taggedProduct: string | undefined;
  let label: string;
  let targetId: number | null = null;
  let repairInfo: RepairCombineInfo | null = null;
  if (call.grid) {
    recipe = recipeFromGrid(bot, call.grid);
    repairInfo = repairCombineSelection(bot, call.grid, call.count);
    if (repairInfo) recipe.preferredSlots = repairInfo.preferredSlots;
    label = gridText(call.grid);
  } else {
    const def = craftItemDef(bot, call.item ?? '');
    if (!def) throw new SkillBlocked(unknownCraftItemText(bot, call.item ?? ''));
    const prior = call.implicitSingle && call.count===1 && stationInBag(bot,def.name);
    if(prior)throw new SkillBlocked(prior+'本次未再次合成。确需额外制作请显式传 count:1。',[], 'local');
    targetId = def.id;
    label = zhName(def.name);
    if (isPlainBoatItemName(def.name)) {
      const mounted = (bot as Bot & { vehicle?: { name?: string; id?: number } }).vehicle;
      if (mounted && isAnyBoatEntityName(mounted.name)) {
        throw new SkillBlocked(
          `当前已经坐在船上（${mounted.name}#${mounted.id ?? '?'}），继续 ride.to 划行即可，无需再造船。`,
        );
      }
      if (call.count === 1) {
        const carriedBoats = carriedBoatItems(bot, true);
        if (carriedBoats.length > 0) {
          const list = carriedBoats.map((b) => `${zhName(b.name)}×${b.count}`).join('、');
          throw new SkillBlocked(
            `背包里已有可用船只（${list}），无需重复造船；长距离水路请在岸边直接用 {"skill":"use","item":"${carriedBoats[0]!.name}","at":[水面坐标]} 放船再 ride，小水沟不用船。若确需多造备用，请明确指定 count≥2。`,
          );
        }
        const nearbyBoats = visibleEmptyBoatsNear(bot, 8, true);
        if (nearbyBoats.length > 0) {
          const near = nearbyBoats[0]!;
          throw new SkillBlocked(
            `身旁 ${near.distance} 格已有可见空船 ${near.name}#${near.entityId}（[${near.at.join(', ')}]），优先直接 ride 上船或回收复用，无需重复造船；若确需多造备用，请明确指定 count≥2。`,
          );
        }
      }
    }
    const smithing = smithingInputs(def.name);
    if (smithing) return smithNetherite(bot, def.name, smithing, call.count, ctx);
    // 配方表里同一样东西可能有好几种摆法(木棍:竹子/木板)。挑手上材料齐的那一种;
    // 都不齐就把配方要的直接材料照实说出来 —— 不再往下递归找"材料的材料"。
    const shortage = (message: string) => inventoryReadConfirmed(bot) && !(bot.currentWindow ?? bot.inventory).selectedItem
      ? new SkillBlocked(message, [], 'local', 'craft-ingredients-short')
      : new SkillBlocked('背包尚未确认，无法判定配方缺料。等同步后核对库存。', [], 'server', 'inventory-read-unconfirmed');
    const tagged = planTaggedCraft(bot, def.name, call.count, keep);
    if (tagged?.recipe) {
      taggedProduct = def.name;
      recipe = tagged.recipe;
    } else if (tagged) {
      const needed = `${label}的官方配方需要 ${tagged.needs};包里凑不齐${tagged.shortfall ? '；' + tagged.shortfall : ''}`;
      throw shortage(craftShortageWithStock(bot, ctx, def, call.count, needed));
    } else {
      const all = bot.recipesAll(def.id, null, true as never) as unknown as CraftRecipeLike[];
      if (all.length === 0) throw new SkillBlocked(missingCraftRecipeText(def.name));
      const have = new Map<number, number>();
      const stacks = playerInvIn(bot, bot.currentWindow).items();
      for (const it of stacks) have.set(it.type, (have.get(it.type) ?? 0) + it.count);
      const available = (r: CraftRecipeLike) => [...craftNeeds(r)].every(([id, n]) => (have.get(id) ?? 0) >= n);
      const ready = (keep?.size && all.find(r=>available(r) &&
        !deliveryConflict(bot,r,keep,Math.ceil(call.count/Math.max(1,r.result.count))))) || all.find(available);
      if (!ready) {
        const gap = recipeShortageText(bot, label, call.count, all, stacks, have, ctx.chests);
        throw shortage(craftShortageWithStock(bot, ctx, def, call.count, gap));
      }
      recipe = ready;
    }
  }

  const needs = craftNeeds(recipe);
  if (call.grid && inventoryReadConfirmed(bot) && !(bot.currentWindow ?? bot.inventory).selectedItem) {
    const have = new Map<number, number>();
    for (const item of playerInvIn(bot, bot.currentWindow).items()) {
      have.set(item.type, (have.get(item.type) ?? 0) + item.count);
    }
    const short = [...needs].filter(([id, need]) => (have.get(id) ?? 0) < need);
    if (short.length > 0) {
      throw new SkillBlocked(
        `合成 ${label}: 第一次摆格缺材料（${short.map(([id, need]) => `${nameOf(id)}需 ${need}、有 ${have.get(id) ?? 0}`).join('，')}），未动合成格。`,
        [], 'local', 'craft-grid-shortage',
      );
    }
  }

  const tableDef = registry.blocksByName['crafting_table'];
  const tableNear = recipe.requiresTable ? bot.findBlocks({ matching: tableDef.id, maxDistance: 32, count: 1 }) : [];
  const times = call.grid
    ? call.count
    : Math.ceil(call.count / Math.max(1, recipe.result.count));
  const conflict = deliveryConflict(bot,recipe,keep,taggedProduct ? 1 : times);
  if (conflict) throw new SkillBlocked(conflict);
  ctx.diag?.write({
    lane: 'craft', event: call.grid ? 'grid' : 'recipe', taskId: ctx.taskId,
    msg: `合成 ${label} ${times} 次` +
      `(${recipe.requiresTable
        ? `要工作台:包里 ${invCount(bot, (n) => n === 'crafting_table')} 个,32 格内${tableNear.length > 0 ? '有' : '没有'}现成的`
        : '徒手'})`,
    data: {
      grid: call.grid ?? null, expect: call.item ?? null, count: call.count, times,
      requiresTable: recipe.requiresTable, tableNearby: tableNear.length > 0,
      needs: [...needs].map(([id, n]) => ({ item: nameOf(id), per: n })),
    },
  });

  const made: string[] = [];
  const doneSoFar = (): string => (made.length > 0 ? `已完成: ${made.join('、')}。` : '');
  let table: ReturnType<Bot['blockAt']> = null;
  if (recipe.requiresTable) {
    if (bodyInWater(bot)) {
      const reachableTable = tableNear.find((p) => p.distanceTo(bot.entity.position) <= 4.5);
      if (!reachableTable) {
        throw new SkillBlocked(
          `当前泡在水里且伸手范围内没有岸上工作台，无法在水中放置工作台合成${label}；请勿在水里 excavate/build 或反复重试，先返回已确认的干燥岸点站稳后再合成。`,
        );
      }
    }
    const station = await ensureStation(bot, CRAFTING_STATION, ctx);
    made.push(station.note);
    table = station.block;
  }

  // 产量一律按库存净增算:服务端给了什么就报什么,不照配方表复述。
  const before = invSnapshot(bot);
  const variantsBefore = invVariantSnapshot(bot);
  const targetBefore = targetId === null ? 0 : invCountById(bot, targetId);
  /** 当场没读到入包的是第几次:槽位回灌会迟到,这是现场事实,不是判据(见下) */
  const lateRounds: number[] = [];
  const show = new ShowPacer(() => {
    const tempo = ctx.showTempo?.() ?? null;
    return recipe.requiresTable || tempo?.inventory ? tempo : null;
  }, { bot, ctx });
  const inputs = recipe.inShape
    ? recipe.inShape.flat().filter(cell => cell && cell.id !== -1).length
    : recipe.ingredients?.length ?? 0;
  show.planBeats({ open: times, close: times, result: times, click: inputs * times });
  const gridSize = recipe.requiresTable ? 3 : 2;
  const grid = Array.from({ length: gridSize ** 2 }, (_, index) => {
    const ingredient = recipe.inShape ? recipe.inShape[Math.floor(index / gridSize)]?.[index % gridSize]
      : recipe.ingredients?.[index];
    return ingredient && ingredient.id >= 0 ? zhName(nameOfId(bot, ingredient.id)) : null;
  });
  const view = beginViewerInteraction(bot, { kind: 'craft', title: targetId === null ? '自定义配方' : label,
    gridSize, grid, shaped: !!recipe.inShape });
  let blockedRound: string | undefined;
  let confirmedTargetGain = 0;
  try {
    for (let n = 0; n < times; n++) {
      checkAbort(ctx);
      // A successful round can exhaust e.g. logs while bark blocks still
      // satisfy the very same recipe. Never change yield or table mid-plan.
      if (n > 0 && taggedProduct && inventoryReadConfirmed(bot)
          && !(bot.currentWindow ?? bot.inventory).selectedItem) {
        const next = taggedCraftChoice(bot, taggedProduct, 1, ctx.deliveryStock?.())?.recipe;
        if (next && next.result.id === recipe.result.id && next.result.count === recipe.result.count
            && next.requiresTable === recipe.requiresTable) recipe = next;
      }
      // Stop before another click when earlier rounds already yielded items
      // and a confirmed bag no longer covers this recipe. Custom grids and
      // tagged substitutions use their normal path.
      if (n > 0 && confirmedTargetGain > 0 && !call.grid && !taggedProduct && !bot.currentWindow
          && inventoryReadConfirmed(bot) && !bot.inventory.selectedItem) {
        const missing = [...craftNeeds(recipe)].flatMap(([id, per]) => {
          const have = invCountById(bot, id);
          return have < per ? [nameOf(id)+'×'+(per-have)] : [];
        });
        if (missing.length) {
          blockedRound = '按当前配方再做一轮还缺' + missing.join('、') + '，补齐后只做差额';
          break;
        }
      }
      const beforeOne = targetId === null ? null : invCountById(bot, targetId);
      try {
        await withShowPacer(bot, show, () => {
          // A table approach, the previous craft or viewer pacing can all
          // change the available stock or the active goal before this send.
          const blocked = deliveryConflict(bot, recipe, ctx.deliveryStock?.());
          if (blocked) throw new SkillBlocked(blocked);
          if (table) assertBlockVisibleForInteraction(bot, table.position, '使用工作台');
          if (n === 0 && ctx.noteCraftAttempt && targetId !== null && recipe.result.id === targetId
              && !call.grid && !bot.currentWindow && !bot.inventory.selectedItem && inventoryReadConfirmed(bot)) {
            checkAbort(ctx);
            ctx.noteCraftAttempt(nameOfId(bot, targetId), invCountById(bot, targetId));
          }
          return bot.craft(recipe as never, 1, recipe.requiresTable ? table ?? undefined : undefined);
        });
      } catch (err) {
        if (err instanceof Aborted) throw err;
        const emptyGrid = !!call.grid && err instanceof CraftResultSlotTimeout;
        if (emptyGrid && call.grid) observeCraftGrid(bot, call.grid, 'empty');
        const msg = zhErrorText((err as Error).message) + (emptyGrid
          ? '。想做原版物品，可用 craft 的 item 指定产物英文 ID 和目标数量，让配方表选材料。自定义配方请先核对本服摆法。' : '');
        blockedRound = n === 0
          ? `合成 ${label}: ${msg}` : `合成 ${label} 做到第 ${n + 1} 次时: ${msg}。${doneSoFar()}`;
        const scene = err instanceof SkillBlocked ? err.scene : [];
        const uncertain = isInventoryClickError(err) || !inventoryReadConfirmed(bot);
        if (uncertain || confirmedTargetGain === 0) {
          throw new SkillBlocked(blockedRound,
            confirmedTargetGain > 0 ? [...scene, `此前轮次已确认入包 ${label}×${confirmedTargetGain}`] : scene,
            'server', isInventoryClickError(err) ? 'inventory-click-sync' : undefined);
        }
        break;
      }
      if (targetId !== null && beforeOne !== null) {
        const got = await awaitCraftGain(bot, targetId, beforeOne, ctx);
        if (inventoryReadConfirmed(bot)) {
          confirmedTargetGain = Math.max(confirmedTargetGain, invCountById(bot, targetId) - targetBefore);
        }
        if (got === 0) lateRounds.push(n + 1);
        ctx.diag?.write({
          lane: 'craft', event: got === 0 ? 'no-gain' : 'gain', taskId: ctx.taskId,
          msg: `合成 ${label} 第 ${n + 1}/${times} 次,入包 ${got} 个`,
          data: { item: label, before: beforeOne, got, requiresTable: recipe.requiresTable },
        });
      } else {
        await sleep(CRAFT_SETTLE_MS);
      }
    }

    if (repairInfo) {
      const afterMatches = playerInvIn(bot, bot.currentWindow).items().filter((item) => item.type === repairInfo!.itemId && item.count > 0);
      const afterCount = afterMatches.reduce((sum, item) => sum + item.count, 0);
      const afterTotalDamage = afterMatches.reduce((sum, item) => sum + itemDamageUsed(item) * item.count, 0);
      if (afterCount === repairInfo.beforeCount - 1 && afterTotalDamage < repairInfo.beforeTotalDamage) {
        observeCraftGrid(bot, call.grid!, 'produced');
        finishViewerInteraction(bot, view, 'confirmed', `合并修理 ${zhName(repairInfo.itemName)}×1`);
        return `徒手 2×2 合并修理了 1 把${zhName(repairInfo.itemName)}（2 把受损合一，当前包里共有 ${afterCount} 把）`;
      }
    }

    // 名字没净增时看同名换新(放大地图的产物还是地图);有名字净增就不另报
    const named = invGains(before, bot);
    const gains = named.length > 0 || targetId !== null ? named : invVariantGains(variantsBefore, bot);
    const targetGain = targetId === null ? 0 : invCountById(bot, targetId) - targetBefore;
    ctx.diag?.write({
      lane: 'craft', event: 'verify', taskId: ctx.taskId,
      msg: gains.length > 0 ? `净增 ${gains.join('、')}` : '一样都没多出来',
      data: { label, times, gains, targetGain, lateRounds },
    });
    /**
     * 单次 no-gain 只记现场，槽位回灌可能落入下一次等待窗口。
     * 合成以目标物品总净增裁决，不因某一次尚未入包立即停止。
     */
    const late = lateRounds.length > 0
      ? `(第 ${lateRounds.join('、')} 次当场没读到入包,服务端槽位回灌迟到)`
      : '';
    if (gains.length === 0 || (targetId !== null && targetGain <= 0)) {
      throw new SkillBlocked(
        `摆了 ${times} 次${label},包里${targetId !== null && gains.length > 0
          ? `${label}一个都没多` : '一样都没多出来'}${late}。${doneSoFar()}`,
        gains.length > 0 ? [`这一步包里多出来的是:${gains.join('、')}`] : [], 'server',
      );
    }
    if(targetId!==null && targetGain>0)recordStationGain(bot,nameOfId(bot,targetId),targetBefore+targetGain);
    // 合成出来的手持工具和武器立即拿上;运输用的方块不动。
    // count in item mode requests *new* units. A partial production is
    // neither an empty craft nor a match against pre-owned stock.
    const producedItem = targetId !== null && !call.grid && targetGain > 0 ? nameOfId(bot, targetId) : null;
    const remaining = producedItem !== null ? Math.max(0, call.count - targetGain) : 0;
    if (producedItem !== null) {
      ctx.recordDecision?.({unit:'items', completed:targetGain, remaining, producedItem,
        status:remaining ? 'partial' : 'completed', retryable:false,
        ...(remaining && blockedRound ? {continue_when:blockedRound} : {})});
    }
    if (blockedRound || remaining) ctx.partial?.(blockedRound ?? '新增产物还差 '+remaining+' 个');
    const held = !blockedRound && targetId !== null ? await equipIfHandheld(bot, nameOfId(bot, targetId)) : false;
    // Returning old grid materials is an inventory gain, not a crafted product.
    const product = targetId === null ? gains : [`${zhName(nameOfId(bot, targetId))}×${targetGain}`];
    if (call.grid) observeCraftGrid(bot, call.grid, 'produced');
    finishViewerInteraction(bot, view, 'confirmed', targetId === null ? '库存净增 ' + product.join('、') : product.join('、'));
    const otherGains = targetId === null ? [] : gains.filter((gain) => !product.includes(gain));
    const station = targetId !== null && stations.get(bot)?.has(nameOfId(bot,targetId)) ? nameOfId(bot,targetId) : undefined;
    // A recipe count is a gain, not the total held. Recheck after any equipment change.
    const stock = producedItem && !remaining && targetId !== null && !bot.currentWindow
      && !bot.inventory.selectedItem && inventoryReadConfirmed(bot)
      && invCountById(bot, targetId) === targetBefore + targetGain
      ? '；随身 ' + producedItem + ' ' + targetBefore + '→' + (targetBefore + targetGain) + '。' + carriedBoatUseHint(producedItem)
      : '';
    return `${made.length > 0 ? `${made.join('、')};` : ''}合成出来:${product.join('、')}` + stock +
      (station ? '。放置成品用 build 的 material="'+station+'" 和 anchors，勿放配方原料' : '') +
      (otherGains.length ? `;此外库存净增:${otherGains.join('、')}(不计作本次产物)` : '') +
      (targetId !== null && targetGain < call.count ? `(要 ${call.count} 个,只多出 ${targetGain} 个)${late}` : '') +
      (remaining ? '；随身'+targetBefore+'→'+(targetBefore+targetGain)+'，本次新增还差'+remaining+' 个'
        + (blockedRound ? '；'+blockedRound : '') : '') +
      (held ? ',已经拿在手上' : '');
  } finally {
    finishViewerInteraction(bot, view, 'unconfirmed');
  }
}

/** 原版锻造台的升级配方只有下界合金这一族:钻石件 + 下界合金锭 + 下界合金升级模板 */
const NETHERITE_UPGRADES = [
  'sword', 'axe', 'pickaxe', 'shovel', 'hoe', 'helmet', 'chestplate', 'leggings', 'boots',
];
const NETHERITE_TEMPLATE = 'netherite_upgrade_smithing_template';
const NETHERITE_INGOT = 'netherite_ingot';

export const SMITHING_STATION: Station = {
  kinds: ['smithing_table'], label: '锻造台', hint: '先 craft 一个锻造台(2 个铁锭 + 4 块木板)',
};
/** 1.20 起锻造台的槽位:模板 0、底料 1、添料 2、产出 3 */
const SMITH_SLOTS = { template: 0, base: 1, addition: 2, result: 3 } as const;

/** netherite_X 在锻造台上的三样材料(模板、底料 diamond_X、锭);不是锻造升级产物时返回 null */
export function smithingInputs(item: string): string[] | null {
  const kind = item.startsWith('netherite_') ? item.slice('netherite_'.length) : '';
  return NETHERITE_UPGRADES.includes(kind) ? [NETHERITE_TEMPLATE, `diamond_${kind}`, NETHERITE_INGOT] : null;
}

/**
 * 下界合金装备不在合成配方表里,要在锻造台上升级钻石件。每件消耗模板、钻石件、锭各一个,
 * 钻石件的附魔与耐久跟到产物上。产量按包里净增算。
 */
async function smithNetherite(
  bot: Bot, item: string, parts: string[], count: number, ctx: SkillContext,
): Promise<string> {
  const label = zhName(item);
  const [template, base, ingot] = parts;
  const have = parts.map((name) => ({ name, n: invCount(bot, (x) => x === name) }));
  const short = have.filter((h) => h.n < count);
  if (short.length > 0) {
    const bag = have.map((h) => `${zhName(h.name)} ${h.n} 个`).join('、');
    const stock = invCount(bot, (x) => x === item);
    if (stock >= count) {
      throw new SkillBlocked(
        `没现做${label}:锻造台升级要的材料不齐(包里${bag});` +
        `包里虽有 ${stock} 个成品，但未现场升级。持有≠任务制作进度，请凑齐材料后重试`,
      );
    }
    throw new SkillBlocked(
      `${label}要在锻造台上升级:${parts.map((p) => zhName(p)).join(' + ')} 各 1 个出 1 件,` +
        `做 ${count} 件各要 ${count} 个;包里${bag}`,
    );
  }
  const station = await ensureStation(bot, SMITHING_STATION, ctx);
  const cell = { x: station.x, y: station.y, z: station.z };
  const before = invCount(bot, (x) => x === item);
  const { win } = await openStationWindow(bot, ctx, cell, SMITHING_STATION.kinds, SMITHING_STATION.label);
  let done = 0;
  try {
    for (let n = 0; n < count; n++) {
      checkAbort(ctx);
      await putIntoStation(bot, win, (x) => x === template, SMITH_SLOTS.template, zhName(template));
      await putIntoStation(bot, win, (x) => x === base, SMITH_SLOTS.base, zhName(base));
      await putIntoStation(bot, win, (x) => x === ingot, SMITH_SLOTS.addition, zhName(ingot));
      await sleep(WINDOW_SETTLE_MS);
      if (!win.slots[SMITH_SLOTS.result]) {
        throw new SkillBlocked(
          `${station.note};锻造台的产出槽没出东西:${parts.map((p) => zhName(p)).join(' + ')} 都放进去了` +
            (done > 0 ? `(之前已升级 ${done} 件)` : ''),
          [], 'server',
        );
      }
      await (bot as unknown as { clickWindow(s: number, b: number, m: number): Promise<void> })
        .clickWindow(SMITH_SLOTS.result, 0, 1);
      await sleep(WINDOW_SETTLE_MS);
      done += 1;
    }
  } finally {
    try { bot.closeWindow(win as never); } catch { /* 已关 */ }
  }
  const gained = invCount(bot, (x) => x === item) - before;
  if (gained <= 0) {
    throw new SkillBlocked(`${station.note};在锻造台上升级了 ${done} 次,包里${label}一个都没多`, [], 'server');
  }
  const result = bot.inventory.items().find((i) => i.name === item) ?? null;
  const held = await equipIfHandheld(bot, item);
  return `${station.note};在锻造台上升级出 ${gained} 件${label}(${stationItemFacts(bot, result)})` +
    (gained < count ? `(要 ${count} 件,只多出 ${gained} 件)` : '') +
    (held ? ',已经拿在手上' : '');
}

export function nameOfId(bot: Bot, id: number): string {
  return (bot.registry.items as Record<number, { name: string }>)[id]?.name ?? '';
}

/**
 * 合成的工具或武器自动切换到主手。
 * 换手失败不回滚已完成的合成,并通过返回值报告。
 */
export async function equipIfHandheld(bot: Bot, itemName: string): Promise<boolean> {
  if (!HANDHELD_SUFFIXES.some((s) => itemName.endsWith(s))) return false;
  const item = bot.inventory.items().find((i) => i.name === itemName);
  if (!item) return false;
  try {
    await bot.equip(item, 'hand');
    return true;
  } catch {
    return false;
  }
}

/** 等背包扣掉那一个食物的上限:原版进食动画 1.61 秒,余量给背包同步 */
export const EAT_SETTLE_MS = 2_500;

type ActiveEffect = { id: number; amplifier: number; duration: number };

function activeEffects(bot: Bot): Map<number, ActiveEffect> {
  const effects = bot.entity?.effects as unknown as Record<string, ActiveEffect | undefined> | undefined;
  const out = new Map<number, ActiveEffect>();
  for (const effect of Object.values(effects ?? {})) {
    if (effect && Number.isInteger(effect.id) && effect.duration > 0) out.set(effect.id, effect);
  }
  return out;
}

function newEffectText(bot: Bot, before: Map<number, ActiveEffect>): string {
  const names = bot.registry.effects as Record<number, { name: string }>;
  const changed: string[] = [];
  for (const effect of activeEffects(bot).values()) {
    const old = before.get(effect.id);
    // 服务端可能刷新已有状态的时长；小于一秒的网络与计时误差不算新结果。
    if (old && effect.amplifier <= old.amplifier && effect.duration <= old.duration + 20) continue;
    const name = zhEffect(names?.[effect.id]?.name ?? `effect_${effect.id}`);
    changed.push(`${name}${effect.amplifier > 0 ? ` ${effect.amplifier + 1} 级` : ''}约 ${Math.ceil(effect.duration / 20)} 秒`);
  }
  return changed.length ? `;进食后观察到状态:${changed.join('、')}` : '';
}

// A number-key swap can be refused by the server (e.g. a bound hotbar item).
// Use the existing offhand directly. Never infer consumption from use_item.
export async function eatStack(bot: Bot, food: InvItem, checkActive?: () => void, clearTarget = false, confirm?: boolean): Promise<string> {
  checkActive?.();
  guardPoisonMeal(food.name, confirm);
  const off = food === offHandItem(bot) && typeof bot.activateItem === 'function'
    && bot.supportFeature?.('useItemWithOwnPacket') && !bot.supportFeature?.('useItemWithBlockPlace');
  if (!off) {
    try { await equipHandConfirmed(bot, food, checkActive); }
    catch (error) {
      checkActive?.();
      if ((isInventoryClickError(error) || (error instanceof SkillBlocked && error.code === 'inventory-click-sync'))
        && !DRINKABLES[food.name]) pauseAutomaticMeal(bot, food.name);
      throw error;
    }
  }
  if (clearTarget) await clearMealTarget(bot, checkActive);
  return consumeHeldFood(bot, food.name, checkActive, off ? food : undefined, confirm);
}

export async function consumeHeldFood(bot: Bot, foodName: string, checkActive?: () => void, off?: InvItem, confirm?: boolean): Promise<string> {
  foodName = nativeFoodId(foodName);
  guardPoisonMeal(foodName, confirm);
  // 牛奶这类东西不给饱食度,拿 food 读数当结果就是编:它的结果是状态效果没了、
  // 手里剩个空桶(见 DRINKABLES)。判成没成仍用同一条「包里少了一个」的因果事实。
  const drink = DRINKABLES[foodName] ?? null;
  const before = bot.food;
  const saturationBefore = bot.foodSaturation;
  const effectsBefore = activeEffects(bot);
  const held = () => off ? offHandItem(bot) : bot.heldItem;
  const count = (name: string) => itemsInReach(bot).reduce((n, s) => n + (s.name === name ? s.count : 0), 0);
  const bagBefore = count(foodName);
  const scope = mealScope(bot);
  let namedNoDebit = false;
  const emptyBefore = drink ? count(drink.empty) : 0;
  const entityBefore = bot.entity;
  let windowChanged = Boolean(bot.currentWindow), completed = false;
  const unconfirmed = (detail: string): SkillBlocked => new SkillBlocked(
    `进食未确认：${detail}；先核对当前背包、主手和饥饿读数，不重复使用结果未知的食物`,
    [], 'server', 'food-consumption-unconfirmed');
  const checkState = (): void => {
    checkActive?.();
    if (mealScope(bot) !== scope) throw unconfirmed('期间已切换世界');
    if (windowChanged || bot.currentWindow || !inventoryReadConfirmed(bot)) {
      throw unconfirmed('期间打开了容器或背包读数尚未同步');
    }
    if (bot.health <= 0 || bot.entity !== entityBefore) throw unconfirmed('生命或身体实例已变化');
  };
  checkState();
  if (held()?.name !== foodName || bagBefore <= 0
    || (off && (off !== offHandItem(bot) || bot.usingHeldItem || bot.inventory.selectedItem))) {
    throw new SkillBlocked(`进食前${off ? '副手' : '主手'}没有确认拿着${zhName(foodName)}，未使用物品`, [], 'server', 'use-hand-changed');
  }
  if (!drink && held() && mealExcluded(bot,held()!))
    throw new SkillBlocked('当前堆叠在本服不能作为口粮，未使用。请换普通食物。', [], 'local', 'food-not-consumable');
  const mealKey = !drink && held() ? namedMealKey(held()!) : undefined;
  if (mealKey && !confirm && mealVariant(bot, held()!) === 'unchanged')
    throw unconfirmed('此命名变体上次未扣减且无进食信号，本次未使用；换普通口粮');
  // Native consume also resolves on heldItemChanged. Only the matching own
  // consume status, nutrition or returned drink container can corroborate loss.
  const onStatus = (packet: { entityId: number; entityStatus: number }): void => {
    if (packet.entityId === entityBefore?.id && packet.entityStatus === 9) completed = true;
  };
  const onWindow = (): void => { windowChanged = true; };
  bot._client?.on('entity_status', onStatus);
  bot.on('windowOpen', onWindow);
  try {
    try {
      if (off) bot.activateItem(true);
      else await bot.consume();
    } catch (err) {
      checkState();
      const message = (err as Error).message;
      if (message === 'Food is full' && bot.food === 20) throw new SkillNoop('饱食度已满 20/20，未进食。');
      if (!drink) pauseAutomaticMeal(bot, foodName);
      throw new SkillBlocked(`吃不下去: ${zhErrorText(message)}`);
    }
    const confirmed = (): boolean => completed || bot.food > before
      || bot.foodSaturation > saturationBefore || Boolean(drink && count(drink.empty) > emptyBefore);
    const settle = Date.now() + EAT_SETTLE_MS;
    while (Date.now() < settle) {
      checkState();
      const removed = bagBefore - count(foodName);
      if (removed !== 0 && (removed !== 1 || confirmed())) break;
      await sleep(50);
    }
    // Inventory, health and effects arrive in separate server packets.
    await sleep(200);
    checkState();
    const bagAfter = count(foodName), removed = bagBefore - bagAfter;
    if (removed !== 1) {
      const remaining = held();
      namedNoDebit = removed === 0 && remaining?.name === foodName && !!itemCustomName(remaining);
      if (namedNoDebit && remaining && mealKey && namedMealKey(remaining) === mealKey
          && !confirmed() && bot.food === before && bot.foodSaturation === saturationBefore)
        noteMealTrial(bot, mealKey, 'unchanged');
      const qualifier = namedNoDebit ? '命名变体未扣减，原版 ID 不能证明可食；换其他口粮或补给。' : '';
      throw unconfirmed(`${qualifier}${zhName(foodName)}随身数量 ${bagBefore} → ${bagAfter}，一次应只消耗一个；饥饿 ${before} → ${bot.food}/20`);
    }
    if (!confirmed()) throw unconfirmed(`食物少了一个，但未收到本人进食完成或营养变化，饥饿 ${before} → ${bot.food}/20`);
    if (drink) {
      // 空桶回没回包里也照报；喝奶不记入「上次进食」。
      const emptyAfter = count(drink.empty);
      const back = emptyAfter > emptyBefore
        ? `,${zhName(drink.empty)}回到包里(现在 ${emptyAfter} 个)`
        : `,但包里的${zhName(drink.empty)}还是 ${emptyAfter} 个`;
      return `喝了${drink.label},${drink.effect}${back}`;
    }
    noteMealTrial(bot, mealKey, 'ate');
    confirmMeal(bot, foodName);
    noteAte(bot);
    return `吃了一个${zhName(foodName)},饥饿 ${before} → ${bot.food}/20${newEffectText(bot, effectsBefore)}`;
  } catch (error) {
    if (!drink && error instanceof SkillBlocked && error.code === 'food-consumption-unconfirmed'
      && bot.entity === entityBefore && !(bot.health <= 0) && mealScope(bot) === scope) pauseAutomaticMeal(bot, foodName, namedNoDebit);
    throw error;
  } finally {
    bot._client?.removeListener('entity_status', onStatus);
    bot.removeListener('windowOpen', onWindow);
    if (off && !completed && bot.usingHeldItem && bot.entity === entityBefore && offHandItem(bot) === off) {
      // Never release a newer owner's shield/bow when this meal was cancelled.
      try { checkActive?.(); bot.deactivateItem(); } catch { /* keep original result */ }
    }
  }
}

// A use-item packet can also interact with the block in the crosshair.
// Only adjust an explicit meal, before any use, never retry a lost receipt.
// No movement/sneak input and no turn-back racing a subsequent body action.
async function clearMealTarget(bot: Bot, checkActive?: () => void): Promise<void> {
  const body = bot.entity;
  if (!body?.position?.offset || !bot.world?.raycast || typeof bot.look !== 'function'
    || !Number.isFinite(body.yaw) || !Number.isFinite(body.pitch)) return;
  // A sign can accept a right-click even where its collision shape is empty.
  // Treat just this cell as unsafe for eating, never as solid for walking.
  const sign = (name: string) => name === 'sign' || name?.endsWith('_sign');
  const blocked = (pitch: number, yaw = body.yaw) => {
    const eye = body.position.offset(0, currentEyeHeight(bot), 0);
    const c = Math.cos(pitch);
    const direction = new Vec3(-Math.sin(yaw) * c, Math.sin(pitch), -Math.cos(yaw) * c);
    const hit = bot.world.raycast(eye, direction, 5,
      (block, ray?: { intersect(shapes: typeof block.shapes, at: Vec3): unknown }) =>
        sign(block.name) || (ray ? ray.intersect(block.shapes, block.position) != null : block.shapes.length > 0));
    if (!hit) return false;
    const name = 'name' in hit ? hit.name :
      'position' in hit ? bot.blockAt(hit.position as Vec3)?.name : undefined;
    return typeof name === 'string' && (sign(name) || isGroundedFacilityBlock(name));
  };
  if (!blocked(body.pitch)) return;
  // A stack of chests may occupy every pitch along the current heading.
  // Probe alternatives before looking, so this still uses at most one turn.
  let yaw = body.yaw;
  let pitch: number | undefined;
  for (const delta of [0, Math.PI / 4, -Math.PI / 4, Math.PI / 2, -Math.PI / 2, Math.PI]) {
    yaw = body.yaw + delta;
    pitch = [0.18, 0.5, 0.95, -0.7].find(p => !blocked(p, yaw));
    if (pitch !== undefined) break;
  }
  if (pitch === undefined) throw new SkillBlocked('准星对着交互方块，先看向空处或走开另一格再吃，未使用物品', [], 'local', 'target-not-ready');
  checkActive?.();
  await bot.look(yaw, pitch, true);
  await sleep(60);
  checkActive?.();
  if (body !== bot.entity || bot.currentWindow || blocked(body.pitch)) {
    throw new SkillBlocked('进食前方块或窗口变化，未使用物品；离开交互方块再核对', [], 'local', 'target-not-ready');
  }
}

function guardPoisonMeal(item: string, confirm?: boolean) {
  const risk = poisonMealWarning(item, confirm);
  if (risk) throw new SkillBlocked(risk, [], 'local', 'target-not-ready');
}

export async function skillEat(bot: Bot, itemName: string, checkActive?: () => void, confirm?: boolean): Promise<string> {
  itemName = nativeFoodId(itemName);
  guardPoisonMeal(itemName, confirm);
  checkActive?.();
  // The previous step (or a checkpoint meal) may have fed us. A no-op
  // neither closes a container nor changes hands, nor blocks later steps.
  if (ordinaryFullMeal(itemName, bot.food, bot.registry.foodsByName ?? {}, bot.game?.gameMode, confirm)) {
    throw new SkillNoop('饱食度已满 20/20，跳过这一步，未换手、未进食。');
  }
  const foods = (bot.registry.foodsByName ?? {}) as Record<string, unknown>;
  if (!foods[itemName] && !DRINKABLES[itemName]) {
    throw new SkillBlocked(notFoodText(bot, itemName));
  }
  if (bot.currentWindow) {
    if (!inventoryReadConfirmed(bot)) {
      throw new SkillBlocked('进食前容器与背包尚未同步，未关窗或使用食物', [], 'server', 'inventory-click-sync');
    }
    try { await resumeInventoryCursor(bot, checkActive); }
    catch (err) {
      if (!isInventoryClickError(err)) throw err;
      throw new SkillBlocked(`进食前归还游标物品未完成: ${(err as Error).message}`, [], 'server', 'inventory-click-sync');
    }
    bot.closeWindow(bot.currentWindow);
    if (bot.currentWindow || !inventoryReadConfirmed(bot)) {
      throw new SkillBlocked('进食前容器未关闭或背包尚未同步，未使用食物', [], 'server', 'inventory-click-sync');
    }
  }
  // eat 的 item 是完整物品 id。这里不做后缀或模糊匹配，避免把另一样食物替换进来。
  const stacks = itemsInReach(bot);
  if (!DRINKABLES[itemName] && reservedFoodOnly(bot,itemName,stacks))
    throw new SkillBlocked(RESERVED_MEAL_NOTE, [], 'local', 'food-not-consumable');
  if (!confirm && !DRINKABLES[itemName] && namedMealBlocked(bot, itemName, stacks))
    throw new SkillBlocked('该命名变体上次未扣减且无进食信号，未重试；换普通口粮。'+(edibleInBag(bot)??''),
      [], 'local', 'food-consumption-unconfirmed');
  const retryMs = namedMealRetryMs(bot, itemName, stacks);
  if (retryMs) throw new SkillBlocked(`命名 ${itemName} 连续未扣减，未再次使用；换其他口粮或补给。相同存量冷却 ${Math.ceil(retryMs / 1000)} 秒`,
    [], 'server', 'food-consumption-unconfirmed');
  const matching = usableMealStacks(bot, stacks.filter(item => item.name === itemName && item.count > 0), confirm);
  const plain = matching.filter(item => !itemCustomName(item));
  const food = plain.find(item => item === bot.heldItem) ?? plain.find(item => item === offHandItem(bot))
    ?? plain[0] ?? matching[0];
  if (!food) {
    // 手边还有什么能吃是她下一单要用的事实;一样都没有就是「包里没有任何食物」那一句
    if (!inventoryReadConfirmed(bot)) throw noSuchItem(bot, itemName);
    throw new SkillBlocked(`包里没有点名的${zhName(itemName)};${edibleInBag(bot) ?? '包里没有任何食物'}`,
      [], 'local', 'inventory-selector-unmatched');
  }
  return eatStack(bot, food, checkActive, true, confirm);
}

/** 按名字拿到手上 */
export async function equipNamed(bot: Bot, name: string, checkActive?: () => void): Promise<string> {
  const item = invItemNamed(bot, name);
  if (!item) throw noSuchItem(bot, name);
  await equipHandConfirmed(bot, item, checkActive);
  return item.name;
}

/**
 * mineflayer 的 unequip('hand') 在没有空位时会直接丢弃主手物品。
 * 先核对快捷栏和背包空位，避免把武器或专属物品扔到地上。
 */
export async function emptyHand(bot: Bot): Promise<string> {
  const held = bot.heldItem;
  if (!held) return '主手本来就是空的';
  const label = itemCustomName(held) ?? zhName(held.name);
  const slots = bot.inventory.slots;
  if (Array.isArray(slots) && typeof bot.setQuickBarSlot === 'function') {
    for (let i = 0; i < 9; i++) {
      if (!slots[36 + i]) {
        bot.setQuickBarSlot(i);
        if (!bot.heldItem) return `主手腾空了(原来拿的是${label})`;
      }
    }
  }
  const emptyQuickBar = slots.slice(36, 45).some((item) => !item);
  if (!emptyQuickBar && bot.inventory.firstEmptyInventorySlot() == null) {
    throw new SkillBlocked(
      `主手拿着${label}，快捷栏和背包都没有空格；先把其他物品存入箱子，再腾空主手`,
    );
  }
  const before = invCount(bot, (n) => n === held.name);
  await bot.unequip('hand');
  const left = invCount(bot, (n) => n === held.name);
  if (left < before) {
    return `主手腾空了;包是满的,${label}×${before - left}被扔在了脚下`;
  }
  return `主手腾空了(原来拿的是${label})`;
}

/**
 * 副手腾空:副手物品挪回背包。mineflayer 的 unequip 在包里既没空格、也没有能并进去的
 * 同种未满一摞时把它扔到地上,这种包况下不腾,受阻说明;并进去一部分后余下的被扔掉时照实报。
 */
async function emptyOffHand(bot: Bot): Promise<string> {
  const held = offHandItem(bot);
  if (!held) return '副手本来就是空的';
  const label = itemCustomName(held) ?? zhName(held.name);
  const bag = bot.inventory.items();
  if (bag.length >= INVENTORY_SLOTS && !bag.some((i) => i.type === held.type && i.count < i.stackSize)) {
    throw new SkillBlocked(
      `包里 ${INVENTORY_SLOTS} 格全满,副手的${pickLabel(pickTargetOf(held, bot.registry as never))}放不回包里;` +
      '没腾,它还挂在副手',
    );
  }
  const before = invCount(bot, (n) => n === held.name);
  await clearOffHandConfirmed(bot);
  const left = invCount(bot, (n) => n === held.name);
  if (left < before + held.count) {
    return `副手腾空了;包是满的,${label}×${before + held.count - left}被扔在了脚下`;
  }
  return `副手腾空了(原来挂的是${label})`;
}

/** item 缺省时腾空 hand 指的那只手(默认主手)；air 别名由 parseEquip 归一化。 */
export async function skillEquip(bot: Bot, call: Extract<SkillCall, { skill: 'equip' }>, ctx?: SkillContext): Promise<string> {
  const want = call.item;
  if (!want) return call.hand === 'off' ? emptyOffHand(bot) : emptyHand(bot);
  // 精确名优先;退而求其次才用后缀(iron→iron_pickaxe),`includes` 会让
  // equip "iron" 命中哪一件全看物品栏顺序,那不是她说的意思
  const items = bot.inventory.items();
  let item = invItemNamed(bot, want, call.pick);
  if (!item && call.hand) {
    const access = await takeWornItem(bot, want, call.pick, ctx ? () => checkAbort(ctx) : undefined);
    if (access.status === 'blocked' || access.status === 'unknown') throw new SkillBlocked(access.reason!, [], access.status === 'unknown' ? 'server' : 'local');
    if (access.status === 'moved') item = invItemNamed(bot, want, call.pick);
  }
  if (ctx) checkAbort(ctx);
  const fromOffHand = !!item && item === offHandItem(bot);
  const worn = item && !fromOffHand ? null : equippedAlready(bot, want, call.hand, call.pick);
  if (worn) return `${worn.displayName ?? zhName(worn.name)}本来就${worn.where}`;
  if (!item) {
    const same = items.filter((i) => namedLike(want, i.name, bot?.registry));
    if (call.pick && same.length > 0) throw noSuchItem(bot, want, call.pick, same);
    const near = items.filter((i) => i.name.includes(want)).map((i) => zhName(i.name));
    throw new SkillBlocked(noSuchItem(bot, want).message
      + (near.length > 0 ? `;名字带这几个字的有:${near.join('、')}` : ''));
  }
  const dest = call.hand === 'off' ? 'off-hand' : call.hand === 'main' ? 'hand' : equipDestOf(item.name, bot.registry);
  const previousOffhand = dest === 'off-hand' ? offHandItem(bot) : null;
  const previousOffhandLabel = previousOffhand ? itemCustomName(previousOffhand) ?? zhName(previousOffhand.name) : null;
  const checkActive = ctx ? () => checkAbort(ctx) : undefined;
  if (dest === 'hand') await equipHandConfirmed(bot, item, checkActive);
  else await equipSlotConfirmed(bot, item, dest, checkActive);
  checkActive?.();
  // 点名拿的时候回执念全标签:「拿起了弓」答不了「拿的是无限那把吗」
  const what = call.pick ? pickLabel(pickTargetOf(item, bot.registry as never)) : itemCustomName(item) ?? zhName(item.name);
  if (dest === 'hand' && fromOffHand) {
    // 从副手挪到快捷栏时,目标格原有的东西会被换进副手
    const nowOff = offHandItem(bot);
    return `把副手的${what}换到了主手;` +
      (nowOff ? `快捷栏那格原来的${pickLabel(pickTargetOf(nowOff, bot.registry as never))}换进了副手` : '副手空了');
  }
  if (dest === 'hand') return `手里拿起了${what}`;
  if (dest === 'off-hand') return `${what}挂上了副手`
    + (previousOffhandLabel ? `；原副手${previousOffhandLabel}已不再装备` : '')
    + (previousOffhand?.name === 'shield' && item.name !== 'shield' ? '；当前未装备盾，不能举盾防御' : '')
    + (item.name === 'arrow' ? '；普通箭放在背包即可供本核心弓箭使用，不要求副手持箭' : '');
  return `穿上了${what}`;
}
