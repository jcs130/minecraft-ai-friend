/**
 * 挖开与挖穿:excavate 按形状挖,tunnel 挖一条能走的通道、竖井、塔或螺旋楼梯。
 *
 * 通道以走得通为终态判据,不以挖够格数为准。
 */
import { pavingConflict } from './paved-space.ts';
import type { Bot } from 'mineflayer';
import pathfinderPkg from 'mineflayer-pathfinder';
import { type SkillCall } from './skills.ts';
import { Aborted, SkillBlocked, SkillNoop, checkAbort, sleep, type SkillContext } from './skill-context.ts';
import {
  AIR_NAMES, EXCAVATE_CELL_CAP, LIQUIDS, SHAPE_ZH, blockAtCell, cellKeyOf, cellText, dimensionOf,
  feetOf, nearLavaAt, readRegion, resolveAt, shapeCells, type RegionReading,
} from './cell-facts.ts';
import { compositionText, noDropMaterials } from './receipt.ts';
import {
  Upkeep, hitboxBlocks, permittedStockFor, placeReferenceFace, scaffoldNames, stationNotes, towerStockGap,
  standableCell, stepOffCandidates, sweepDrops,
} from './placement.ts';
import { worksNote } from './works.ts';
import { zhName } from './names.ts';
import { inventoryReadConfirmed } from './inventory-window-sync.ts';
import { craftNeeds } from './craft-product.ts';
import { itemCustomName } from './item-display.ts';
import { taggedCraftChoice, taggedRecipeIngredients } from './tagged-crafting.ts';
import { heldInventoryCursor, invCount, invSnapshot, itemsInReach, lootNote } from './inventory.ts';
import { rasterize, type Cell } from './geometry.ts';
import { breakPermissionNote, digBlock, GoalVisibleDigReach, gotoGoal, gotoGoalOnce, settleOnGround, walkOnlyPath } from './travel.ts';
import { corridorSafe } from './idle-actions.ts';
import { LEDGER_GUARD_BLOCKS, ledgerBlockFact } from './placed-ledger.ts';
import { CONTAINER_FIND, FURNACE_KINDS } from './chests.ts';
import { blockToolData, chooseTool, equipToolFor, harvestToolNames, miningToolPlan, nearBreak, reservedBy } from './tools.ts';
import { skillCraft } from './skills-craft.ts';
import {
  UNTIL_DIG_RADIUS, type UntilHit, formatUntilVeinSummary, summarizeUntilHits,
  untilBlockIds, untilUnknownNote, visibleUntilHits,
} from './until.ts';
import { isOnIsolatedPillar, openSkyTowerIssue, spiralAlignmentError } from './tunnel-alignment.ts';
import { currentEyeHeight, firstBlockingBlock, interactionBlockVisible, observedBlock, observationView } from './perception-sight.ts';
import { chestPartnerCell } from './skills-container.ts';
import { readWorldIdentity } from './world-scope.ts';
import { storageRecoveryNote, isStorageBlock, storageRemovalDropNote, withStorageRemoval } from './storage-removal.ts';
import { isSpawnAnchorBlock } from './policy.ts';
import { UndergroundDiscoveryTracker } from './underground-discovery.ts';
import { isAirState, isStructureVoidState } from './blueprint.ts';
import { structureProtectionEvidence, structureProtectionNote } from './navigation-stewardship.ts';
import type { StepDecision } from './step-decision.ts';

const { goals } = pathfinderPkg;
const EXCAVATION_VISIBILITY_PASSES = 3;
const EXCAVATION_APPROACHES_WITHOUT_DIG = 2;
const WOOD_DEMOLITION_AXE_THRESHOLD = 4;
const WOOD_STRUCTURE_RE = /(?:_planks|_log|_wood|_stairs|_slab|_fence|_fence_gate|_door|_trapdoor|_sign|_stem|_hyphae|crafting_table|bookshelf|barrel|chest|composter|lectern|loom|cartography_table|fletching_table|smithing_table|jukebox|note_block)$/u;
const NON_WOOD_AXE_RE = /(?:_leaves$|vine|melon|pumpkin|bamboo|cocoa|mushroom|moss|lily|carpet|banner|bed$)/u;

export function isWoodDemolitionBlock(bot: Bot, blockName: string): boolean {
  const clean = blockName.replace(/^minecraft:/u, '').toLowerCase();
  if (AIR_NAMES.has(clean) || LIQUIDS.has(clean) || NON_WOOD_AXE_RE.test(clean)) return false;
  if (WOOD_STRUCTURE_RE.test(clean)) return true;
  if (!bot?.registry?.blocksByName) return false;
  const def = blockToolData(bot, clean);
  return Boolean(def?.material?.includes('mineable/axe') && !def.harvestTools);
}

/**
 * 非紧急大面积拆木质建筑（>=4 格）且包里暂无可用斧头时，若随身材料与工作台条件满足则先自动合成 1 把斧头提速；
 * 材料不足或场地受限时绝不卡死，仅返回提示继续执行。
 */
export async function ensureAxeForWoodWork(
  bot: Bot,
  targets: readonly Cell[],
  ctx: SkillContext,
  explicitTool?: string,
): Promise<string | null> {
  const plan = miningToolPlan(explicitTool);
  if (plan.mode === 'hand' || plan.mode === 'exact') return null;
  let woodCount = 0;
  for (const cell of targets) {
    const b = blockAtCell(bot, cell);
    if (b && isWoodDemolitionBlock(bot, b.name)) woodCount++;
  }
  if (woodCount < WOOD_DEMOLITION_AXE_THRESHOLD) return null;
  const items = itemsInReach(bot);
  const hasUsableAxe = items.some((item) =>
    item.count > 0
    && item.name.endsWith('_axe')
    && !reservedBy(ctx, item.name)
    && (plan.mode !== 'economy' || nearBreak(item) === null),
  );
  if (hasUsableAxe) return null;
  if (typeof bot.craft !== 'function' || !bot.registry?.itemsByName?.wooden_axe) return null;

  const bag = bot.inventory?.items?.() ?? [];
  const countOf = (name: string) => bag.filter((i) => i.name === name).reduce((s, i) => s + i.count, 0);
  const countMatch = (re: RegExp) => bag.filter((i) => re.test(i.name)).reduce((s, i) => s + i.count, 0);
  const iron = countOf('iron_ingot');
  const stone = countOf('cobblestone') + countOf('cobbled_deepslate') + countOf('blackstone');
  const sticks = countOf('stick');
  const planks = countMatch(/_planks$/u);
  const logs = countMatch(/(?:_log|_wood|_stem|_hyphae)$/u);
  const totalPlankBudget = planks + logs * 4;
  const hasTableInBag = countOf('crafting_table') > 0;
  const nearbyTable = typeof bot.findBlock === 'function'
    ? bot.findBlock({
        matching: (b) => b?.name === 'crafting_table',
        maxDistance: 6,
      })
    : null;

  const targetAxe = iron >= 3 ? 'iron_axe'
    : stone >= 3 ? 'stone_axe'
      : totalPlankBudget >= 3 ? 'wooden_axe'
        : null;
  const headPlanks = targetAxe === 'wooden_axe' ? 3 : 0;
  const stickPlanks = sticks >= 2 ? 0 : 2;
  const tablePlanks = (nearbyTable || hasTableInBag) ? 0 : 4;
  const freeSlots = typeof bot.inventory?.emptySlotCount === 'function' ? bot.inventory.emptySlotCount() : 1;

  if (!targetAxe || totalPlankBudget < headPlanks + stickPlanks + tablePlanks || (freeSlots <= 0 && !hasTableInBag && sticks < 2)) {
    return `本批含 ${woodCount} 格木质方块且包里暂无可用斧头，当前徒手拆较慢；非紧急拆房建议先补把石斧或铁斧`;
  }

  try {
    checkAbort(ctx);
    const needPlanks = headPlanks + stickPlanks + tablePlanks;
    if (planks < needPlanks && logs > 0) {
      const logItem = bag.find((i) => /(?:_log|_wood|_stem|_hyphae)$/u.test(i.name));
      if (logItem) {
        const species = logItem.name.replace(/^stripped_/u, '').replace(/(?:_log|_wood|_stem|_hyphae)$/u, '');
        const plankName = `${species}_planks`;
        if (bot.registry.itemsByName[plankName]) {
          const craftBatches = Math.ceil((needPlanks - planks) / 4);
          await skillCraft(bot, { skill: 'craft', item: plankName, count: craftBatches * 4 }, ctx);
        }
      }
    }
    if (invCount(bot, (n) => n === 'stick') < 2) {
      await skillCraft(bot, { skill: 'craft', item: 'stick', count: 4 }, ctx);
    }
    await skillCraft(bot, { skill: 'craft', item: targetAxe, count: 1 }, ctx);
    return `本批含 ${woodCount} 格木质方块，拆除前已自动合成 1 把${zhName(targetAxe)}提速`;
  } catch (err) {
    if (err instanceof Aborted) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    return `本批含 ${woodCount} 格木质方块且包里暂无斧头（自动合成未成：${msg.slice(0, 60)}），当前暂徒手继续`;
  }
}

function canApproachWalkOnly(bot: Bot): boolean {
  return Boolean(bot.pathfinder?.movements && typeof bot.pathfinder.goto === 'function');
}

function firstProtectedBreak(bot: Bot, cells: readonly Cell[]): string | null {
  for (const cell of cells) {
    if (!observedBlock(bot, cell)) continue;
    const block = blockAtCell(bot, cell);
    if (!block || AIR_NAMES.has(block.name) || LIQUIDS.has(block.name)) continue;
    const note = breakPermissionNote(bot, block);
    if (note) return note;
  }
  return null;
}

function isBoundBlueprintProtectedCell(ctx: SkillContext, pos: Cell): boolean {
  const desk = ctx.blueprints?.();
  if (!desk) return false;
  for (const key of desk.keys()) {
    const site = desk.get(key);
    if (!site?.anchor) continue;
    const [ax, ay, az] = site.anchor;
    const [sx, sy, sz] = site.blueprint.size_xyz;
    if (pos.x < ax || pos.x >= ax + sx || pos.z < az || pos.z >= az + sz) continue;
    if (pos.y === ay - 1) {
      const base = site.blueprint.layers[0]?.[pos.z - az]?.[pos.x - ax];
      if (base && !isAirState(base) && !isStructureVoidState(base)) return true;
      continue;
    }
    if (pos.y < ay || pos.y >= ay + sy) continue;
    const st = site.blueprint.layers[pos.y - ay]?.[pos.z - az]?.[pos.x - ax];
    if (st && !isAirState(st) && !isStructureVoidState(st)) return true;
  }
  return false;
}

/** 按形状清空间:自上而下、近的先;液体不按方块挖。 */
export async function skillExcavate(bot: Bot, call: Extract<SkillCall, { skill: 'excavate' }>, ctx: SkillContext,
  { approachOccluded = true, stillTarget }: {
    approachOccluded?: boolean;
    /** Only the surveyed obstruction may be removed, including after a walk or a tool swap. */
    stillTarget?: (cell: Cell) => boolean;
  } = {}): Promise<string> {
  const cells = shapeCells(bot, call.shape, call.anchors, call.fill, EXCAVATE_CELL_CAP);
  if (call.storage === 'remove' && cells.length !== 1) throw new SkillBlocked('主动拆除储物容器必须指定一格');
  if (call.storage === 'remove' && cells.length === 1) {
    const single = blockAtCell(bot, cells[0]);
    if (single && !AIR_NAMES.has(single.name) && !LIQUIDS.has(single.name) && !isStorageBlock(single.name)) {
      throw new SkillBlocked(
        `${cellText(cells[0])} 的${zhName(single.name)}不是储物容器，不能用 storage:"remove"；若是工作台/自建方块，请改用 {"skill":"excavate","at":[${cells[0].x},${cells[0].y},${cells[0].z}],"built":"remove"}`,
      );
    }
  }
  const dim = dimensionOf(bot);
  const worldKey = readWorldIdentity(bot).key;
  const preserveStructure = (block: NonNullable<ReturnType<Bot['blockAt']>>) => {
    const removingStorage = call.storage === 'remove' && isStorageBlock(block.name);
    if (pavingConflict(bot,'break',block.position,block.name))
      return { at: block.position, name: block.name, role: 'material' as const };
    // 区域开挖不能用 built:remove 一次抹掉绑定工地；单格显式拆改仍可用。
    if (!ctx.clearing && (call.built !== 'remove' || cells.length > 1) && !removingStorage && isBoundBlueprintProtectedCell(ctx, block.position)) {
      return { at: block.position, name: block.name, role: 'material' as const };
    }
    const evidence = structureProtectionEvidence(bot, block, removingStorage);
    if (!evidence) return null;
    if (removingStorage
      && (evidence.role === 'fixture-attached' || evidence.role === 'fixture-above')
      && !isStorageBlock(evidence.name)
      && !isSpawnAnchorBlock(evidence.name)
      && (call.built === 'remove'
        || ctx.works?.isVerifiedOwn(dim, evidence.at.x, evidence.at.y, evidence.at.z, evidence.name, worldKey))) {
      return null;
    }
    if (call.built === 'remove'
      && !isStorageBlock(block.name)
      && !isSpawnAnchorBlock(block.name)
      && !isStorageBlock(evidence.name)
      && !isSpawnAnchorBlock(evidence.name)) {
      return null;
    }
    const ownSelfPlacedStation = !isStorageBlock(block.name)
      && !isSpawnAnchorBlock(block.name)
      && ctx.chests?.get(dim, block.position)?.placedAt !== undefined;
    const isOwnProtectedWork = (evidence.role === 'material' || evidence.role === 'built-log')
      && !isStorageBlock(block.name)
      && !isSpawnAnchorBlock(block.name)
      && (
        ownSelfPlacedStation
        || ctx.works?.isVerifiedOwn(dim, block.position.x, block.position.y, block.position.z, block.name, worldKey)
        || (ctx.clearingSite
          && ctx.works?.isSiteWork(dim, block.position.x, block.position.y, block.position.z, ctx.clearingSite, worldKey))
        || (ctx.clearing && ctx.confirmedBlueprintClear === true)
      );
    if (isOwnProtectedWork) return null;
    return evidence;
  };
  if (call.dryRun) {
    const reading = readRegion(observationView(bot), cells);
    const lines = [`试算${SHAPE_ZH[call.shape]}(共 ${cells.length} 格): ${compositionText(reading)}。`];
    const permission = firstProtectedBreak(bot, cells);
    if (permission) lines.push(`${permission}。`);
    for (const cell of cells) {
      const block = blockAtCell(bot, cell);
      if (!block || AIR_NAMES.has(block.name) || LIQUIDS.has(block.name)) continue;
      const preservation = preserveStructure(block);
      if (!preservation) continue;
      lines.push(`${structureProtectionNote(preservation)}。`);
      break;
    }
    const noDrop = noDropMaterials(bot, reading);
    if (noDrop.length > 0) lines.push(`现在的家伙挖 ${noDrop.join('、')} 不掉东西,挖碎就没了。`);
    lines.push(...miningToolPlanNotes(bot, reading, ctx, call.tool));
    lines.push(...stationNotes(bot, ctx, cells));
    const hit = worksNote(
      ctx.works?.inCells(dimensionOf(bot), cells) ?? [],
      (ms) => ctx.clock?.(ms) ?? new Date(ms).toISOString().slice(11, 19),
    );
    if (hit) lines.push(`${hit}。`);
    if (reading.unloaded > 0) lines.push(`${reading.unloaded} 格区块没加载。`);
    return lines.join('') + '没动工';
  }
  const me = bot.entity.position;
  const targets = cells
    .filter((c) => {
      const block = blockAtCell(bot, c);
      return block !== null && !AIR_NAMES.has(block.name) && !LIQUIDS.has(block.name);
    })
    .sort((a, b) => b.y - a.y
      || (Math.hypot(a.x - me.x, a.z - me.z) - Math.hypot(b.x - me.x, b.z - me.z)));
  const permission = firstProtectedBreak(bot, targets);
  if (permission) throw new SkillBlocked(permission);
  if (targets.length === 0) {
    // 先核对真实已加载区块状态：若目标格均已加载且确为空气（例如树干砍倒后自然枯萎的树叶），
    // 直接按已清空返回，避免 observationView 视线遮挡把空空气误报为「区块没加载」。
    const realReading = readRegion(bot, cells);
    if (realReading.counts.size === 0 && realReading.unloaded === 0) {
      return `那片 ${cells.length} 格本来就是空的,不用挖`;
    }
    // 液体不是挖掘目标；整片只有液体或真实未加载区块时必须明确受阻，不能报已经清空。
    const obsReading = readRegion(observationView(bot), cells);
    const bits: string[] = [];
    if (obsReading.counts.size > 0) bits.push(compositionText(obsReading));
    else if (realReading.counts.size > 0) bits.push(compositionText(realReading));
    if (realReading.unloaded > 0) bits.push(`${realReading.unloaded} 格区块没加载`);
    else if (obsReading.unloaded > 0 && obsReading.counts.size === 0) bits.push(`${obsReading.unloaded} 格被遮挡未直接看到`);
    if (bits.length === 0) bits.push('什么都没有');
    const detailCounts = obsReading.counts.size > 0 ? obsReading.counts : realReading.counts;
    throw new SkillBlocked(
      `一块都没挖:那片 ${cells.length} 格里没有挖得动的方块,但也不是空的(${bits.join(';')})`,
      [...detailCounts].slice(0, 3).map(([n, e]) => `${zhName(n)}×${e.n},最近的在 ${cellText(e.nearest)}`),
    );
  }
  // 不接受沿自身站立列连续下挖；单格支撑仍须满足下方实心判据。
  // 原地下降使用逐格等待落稳的 tunnel 竖井。
  const feetAtStart = feetOf(bot);
  const ownColumn = targets.filter((c) => c.x === feetAtStart.x && c.z === feetAtStart.z && c.y < feetAtStart.y);
  if (ownColumn.length >= 2 && ownColumn.some((c) => c.y === feetAtStart.y - 1)) {
    const bottom = Math.min(...ownColumn.map((c) => c.y));
    throw new SkillBlocked(
      `这列在你脚下(人在 ${cellText(feetAtStart)},要挖的 ${ownColumn.length} 格从脚下一直到 y${bottom}),先站到旁边再挖;要就地往下挖用 tunnel 竖井`,
    );
  }

  const axePrepNote = call.storage === 'remove'
    ? null
    : await ensureAxeForWoodWork(bot, targets, ctx, call.tool);
  const keep = new Upkeep(bot, ctx);
  let invBefore = invSnapshot(bot);
  let removalNote: (() => string) | undefined;
  const underground = call.storage === 'remove' ? null : new UndergroundDiscoveryTracker(bot);
  const newCuts = new Set<string>();
  let lastSurveyAt = cellKeyOf(feetAtStart);
  // 仍有物料的工作站保留；储物容器以原生方块身份为准。
  const ledgered = new Set(
    (ctx.chests?.inCells(dimensionOf(bot), targets) ?? [])
      .filter((r) => r.items.length > 0)
      .map((r) => `${r.x},${r.y},${r.z}`),
  );
  // 成果登记只补充回执，不改变显式指定格的挖掘去留。
  const worksHit = ctx.works?.inCells(dimensionOf(bot), targets) ?? [];
  let guarded = 0;
  let guardedSample = '';
  /** 护住的里面有没有 take 掏不了的工作站(工作台):出路跟箱/炉不是同一条 */
  let guardedStation = false;
  let guardedAt: Cell | null = null;
  let preserved = 0;
  let preservedExample = '';
  let preservedCell: Cell | null = null;
  let preservedCanOptIn = false;
  const recordPreserved = (value: NonNullable<ReturnType<typeof preserveStructure>>, cell?: Cell) => {
    preserved++;
    if (!preservedExample) {
      const pavement=pavingConflict(bot,'break',value.at,value.name);
      preservedExample = pavement ?? structureProtectionNote(value);
      const isAttachedFixture = value.role === 'fixture-above' || value.role === 'fixture-attached';
      preservedCell = isAttachedFixture ? value.at : (cell ?? value.at);
      const targetName = isAttachedFixture ? value.name : (cell ? (blockAtCell(bot, cell)?.name ?? value.name) : value.name);
      preservedCanOptIn = !pavement && !isStorageBlock(targetName) && !isSpawnAnchorBlock(targetName);
    }
    return 'skipped' as const;
  };
  let dug = 0;
  let noDrop = 0;
  let noDropSample = '';
  let undiggable = 0;
  let undiggableSample = '';
  let nearLava = 0;
  let underfoot = 0;
  let underfootBelow = '';
  const unreachable: Cell[] = [];
  let approachesSinceDig = 0;
  let approachBudgetDeferred = 0;
  // 这一片里的格子火把一律不贴:还没挖的贴上去回头连火把一起挖掉,已经挖空的那些
  // 本来就该空着,贴进去等于自己给自己造障碍
  const inRegion = new Set(targets.map(cellKeyOf));
  const attempt = async (c: Cell, allowMoveForOccluded = false): Promise<'dug' | 'occluded' | 'skipped'> => {
    checkAbort(ctx);
    await settleOnGround(bot, ctx, 1_500);
    let b = blockAtCell(bot, c);
    if (!b) return 'occluded';
    if (AIR_NAMES.has(b.name) || LIQUIDS.has(b.name)) return 'skipped'; // 挖别处时已经塌了/通了
    if (stillTarget && !stillTarget(c)) return 'skipped';
    const canWalkOnly = canApproachWalkOnly(bot);
    const initiallyVisible = interactionBlockVisible(bot, c);
    if (!initiallyVisible && (!allowMoveForOccluded || !canWalkOnly)) return 'occluded';
    const retainStorage = isStorageBlock(b.name) && call.storage !== 'remove';
    if (retainStorage || (call.storage !== 'remove' && ledgered.has(cellKeyOf(c)) && LEDGER_GUARD_BLOCKS.has(b.name))) {
      guarded++;
      const contents = ctx.chests?.get(dimensionOf(bot), c)?.items;
      const reading = contents?.length
        ? `，最近记录有 ${contents.slice(0, 3).map(item => `${zhName(item.name)}×${item.count}`).join('、')}`
        : '，当前内容未知';
      guardedSample = `(${c.x}, ${c.y}, ${c.z}) 的${zhName(b.name)}${retainStorage ? reading : ''}`;
      guardedAt = c;
      if (!retainStorage && !FURNACE_KINDS.has(b.name) && !CONTAINER_FIND.includes(b.name)) guardedStation = true;
      return 'skipped';
    }
    const initiallyPreserved = initiallyVisible ? preserveStructure(b) : null;
    if (initiallyPreserved) return recordPreserved(initiallyPreserved, c);
    if (b.diggable === false) { undiggable++; undiggableSample = b.name; return 'skipped'; }
    // 邻接危险闸只检查岩浆，不因相邻水格阻断。
    if (nearLavaAt(bot, c)) { nearLava++; return 'skipped'; }
    if (!initiallyVisible || !bot.canDigBlock(b)) {
      // A large visible wall must not keep ownership of the body by starting
      // a fresh route to each out-of-reach cell after consecutive stalls.
      if (approachesSinceDig >= EXCAVATION_APPROACHES_WITHOUT_DIG) {
        if (initiallyVisible) approachBudgetDeferred++;
        return initiallyVisible ? 'skipped' : 'occluded';
      }
      approachesSinceDig++;
      let reached = false;
      if (canWalkOnly) {
        const releaseWalkOnly = walkOnlyPath(bot);
        try {
          await gotoGoalOnce(bot, new GoalVisibleDigReach(bot, c), ctx, 3_000);
          reached = true;
        } catch (err) {
          if (err instanceof Aborted) throw err;
        } finally {
          releaseWalkOnly();
        }
      }
      const postWalkBlock = blockAtCell(bot, c);
      if (!reached || !postWalkBlock || !interactionBlockVisible(bot, c) || !bot.canDigBlock(postWalkBlock)) {
        // An unobserved target can only be approached over existing terrain.
        if (!initiallyVisible) return 'occluded';
        try {
          await gotoGoal(bot, new GoalVisibleDigReach(bot, c), ctx, 5_000);
        } catch (err) {
          if (err instanceof Aborted) throw err;
          unreachable.push(c);
          return 'skipped';
        }
      }
      b = blockAtCell(bot, c);
      if (!b) return 'occluded';
      if (AIR_NAMES.has(b.name) || LIQUIDS.has(b.name)) return 'skipped';
      if (!interactionBlockVisible(bot, c)) return 'occluded';
      if (nearLavaAt(bot, c)) { nearLava++; return 'skipped'; }
      if (!bot.canDigBlock(b)) { unreachable.push(c); return 'skipped'; }
    }
    // 接近后也可能站到了目标上；开挖前按实际脚格保护当前支撑。
    const feetNow = feetOf(bot);
    if (c.x === feetNow.x && c.y === feetNow.y - 1 && c.z === feetNow.z) {
      const below = blockAtCell(bot, { x: c.x, y: c.y - 1, z: c.z });
      if (!below || below.boundingBox !== 'block') {
        underfoot++;
        underfootBelow = below ? zhName(below.name) : '没加载的区块';
        return 'skipped';
      }
    }
    await equipToolFor(bot, b, ctx, miningToolPlan(call.tool));
    const losesDrop = typeof b.canHarvest === 'function' && !b.canHarvest(bot.heldItem?.type ?? null);
    checkAbort(ctx);
    if (stillTarget && !stillTarget(c)) return 'skipped';
    const currentlyPreserved = preserveStructure(b);
    if (currentlyPreserved) return recordPreserved(currentlyPreserved, c);
    try {
      if (call.storage === 'remove') {
        const beforeIds = new Set(Object.keys(bot.entities ?? {}));
        invBefore = invSnapshot(bot);
        const identity = readWorldIdentity(bot);
        const dimension = dimensionOf(bot);
        const name = b.name;
        const partner = ['chest', 'trapped_chest'].includes(name) ? chestPartnerCell(bot, c) : null;
        const record = ctx.chests?.get(dimension, c) ?? (partner ? ctx.chests?.get(dimension, partner) : undefined);
        await withStorageRemoval(bot, b, ctx, () => digBlock(bot, b!, ctx, true));
        await sleep(100);
        const now = readWorldIdentity(bot);
        const after = blockAtCell(bot, c);
        if (identity.revision !== now.revision || identity.key !== now.key || identity.dimensionType !== now.dimensionType
          || !after || after.name === name) {
          throw new SkillBlocked('拆除后未能在原世界确认容器消失，保留旧账待核对，先查看原位再决定是否重试');
        }
        ctx.chests?.removedStorage(dimension, c, partner);
        const drops = storageRemovalDropNote(bot, c, beforeIds);
        removalNote = () => storageRecoveryNote(name, record, partner, invBefore, invSnapshot(bot)) + '。' + drops;
      } else await digBlock(bot, b, ctx);
    } catch (err) {
      // A physics tick or another player can block the ray after preflight.
      if (err instanceof SkillBlocked && err.code === 'target-not-visible') return 'occluded';
      throw err;
    }
    if (losesDrop) {
      noDrop++;
      noDropSample = b.name;
    }
    // 挖掉了就从登记上划掉:留着它下一趟会拿一格空气冒充她的成果
    ctx.works?.forget(dimensionOf(bot), c.x, c.y, c.z);
    dug++;
    approachesSinceDig = 0;
    ctx.progress?.(dug, targets.length);
    if (underground) {
      newCuts.add(cellKeyOf(c));
      const from = cellKeyOf(feetNow);
      if (dug % 4 === 0 || from !== lastSurveyAt) {
        underground.sample(newCuts);
        lastSurveyAt = from;
      }
    }
    await keep.light((cc) => inRegion.has(cellKeyOf(cc)));
    return 'dug';
  };
  let pending: Cell[] = targets;
  let triedOccludedMove = false;
  for (let pass = 0; pass < EXCAVATION_VISIBILITY_PASSES && pending.length > 0; pass++) {
    const deferred: Cell[] = [];
    const before = dug;
    for (const [index, cell] of pending.entries()) {
      const result = await attempt(cell, false);
      if (result === 'occluded') deferred.push(cell);
      if (result === 'dug' && (index + 1 < pending.length || deferred.length > 0)) {
        await ctx.checkpoint?.(async () => {
          await sweepDrops(bot, { ...ctx, checkpoint: undefined });
          await settleOnGround(bot, ctx, 1_500);
        });
      }
    }
    pending = deferred;
    if (dug === before && pending.length > 0 && !triedOccludedMove && approachOccluded && canApproachWalkOnly(bot)) {
      triedOccludedMove = true;
      approachesSinceDig = 0;
      const afterMoveDeferred: Cell[] = [];
      for (const [index, cell] of pending.entries()) {
        const result = await attempt(cell, true);
        if (result === 'occluded') afterMoveDeferred.push(cell);
        if (result === 'dug' && (index + 1 < pending.length || afterMoveDeferred.length > 0)) {
          await ctx.checkpoint?.(async () => {
            await sweepDrops(bot, { ...ctx, checkpoint: undefined });
            await settleOnGround(bot, ctx, 1_500);
          });
        }
      }
      pending = afterMoveDeferred;
    }
    if (dug === before) break;
  }
  const invisible = pending.length;
  if (dug > 0) underground?.sample(newCuts);
  // 收尾走一趟掉落物:挖是站在坑外挖的,东西落进坑里没人捡。不扫的话 5×5×5 那种体量
  // 只有七成进包 —— 挖掉了不等于到手,而回执报的是到手那个数。
  if (dug > 0) await sweepDrops(bot, ctx);
  const notes: string[] = [];
  if (axePrepNote) notes.push(axePrepNote);
  const discovery = underground?.receiptNote();
  if (discovery) notes.push(discovery);
  if (dug > 0) notes.push(lootNote(invBefore, bot));
  if (removalNote) notes.push(removalNote());
  if (noDrop > 0) notes.push(`其中 ${noDrop} 块(如${zhName(noDropSample)})手上的工具挖了不掉东西,挖碎了就没了`);
  if (guarded > 0) {
    // 工作台不适用 take/collect（collect 同样受建筑保护拦截）；显式拆除用 built:"remove"，容器先 take 再单格 storage:"remove"。
    const firstGuarded = guardedAt as Cell | null;
    const how = guardedStation && firstGuarded
      ? `要拆的话可用 {"skill":"excavate","at":[${firstGuarded.x},${firstGuarded.y},${firstGuarded.z}],"built":"remove"} 主动拆除`
      : '搬家可先 take 分批转存，核对新址后用单格 {"skill":"excavate","at":[x,y,z],"storage":"remove"} 主动拆除';
    notes.push(`${guarded} 格是保留的容器或工作站(${guardedSample}),没动它;${how}`);
  }
  if (preserved > 0) {
    const firstPreserved = preservedCell as Cell | null;
    const optInHint = preservedCanOptIn && firstPreserved
      ? `（本地防误拆保留，非服务端禁挖；确认归属自己或需拆除挡路格时，可用 {"skill":"excavate","at":[${firstPreserved.x},${firstPreserved.y},${firstPreserved.z}],"built":"remove"} 主动拆除）`
      : '';
    notes.push(`保留 ${preserved} 格（${preservedExample}）${optInHint}。沿现有通路绕开，必要时用 mc_observe sites 核对`);
  }
  const worksLine = worksNote(worksHit, (ms) => ctx.clock?.(ms) ?? new Date(ms).toISOString().slice(11, 19));
  if (worksLine) notes.push(worksLine);
  if (nearLava > 0) notes.push(`${nearLava} 块紧贴着岩浆,没动`);
  if (underfoot > 0) notes.push(`${underfoot} 格是我此刻站着的支撑(它下面是${underfootBelow}),没动`);
  if (undiggable > 0) notes.push(`${undiggable} 块是${zhName(undiggableSample)},根本挖不动`);
  if (invisible > 0) {
    const sampleCell = pending[0];
    const sampleLoaded = sampleCell ? Boolean(blockAtCell(bot, sampleCell)) : false;
    const blocker = sampleCell && sampleLoaded ? firstBlockingBlock(bot, sampleCell, true) : null;
    const detail = blocker && sampleCell
      ? `（${cellText(sampleCell)} 视线被 ${cellText(blocker.cell)} 的${zhName(blocker.name)}挡住，先清理该挡路格或换站位再继续）`
      : '，先清理可见面或换位置再继续';
    notes.push(`${invisible} 格施工时被遮挡或未加载${detail}`);
  }
  if (unreachable.length > 0) notes.push(`${unreachable.length} 块够不着(最近的在 ${cellText(unreachable[0])})`);
  if (approachBudgetDeferred > 0) notes.push(`连续 ${EXCAVATION_APPROACHES_WITHOUT_DIG} 次接近仍没有挖成；暂留 ${approachBudgetDeferred} 块超出手边够格范围，先换站位或切小施工面`);
  notes.push(...keep.tally());
  const tail = `${notes.length > 0 ? `${notes.join(';')}。` : ''}挖完人在 ${cellText(feetOf(bot))}`;
  if (dug === 0) {
    const visibilityOnly = invisible > 0 && guarded + preserved + undiggable + nearLava + underfoot + unreachable.length + approachBudgetDeferred === 0;
    throw new SkillBlocked(`一块都没挖成:${notes.join(';') || '全都够不着'}`, [], 'local',
      visibilityOnly ? 'target-not-visible' : preserved > 0 ? 'protection-denied' : undefined);
  }
  if (invisible + approachBudgetDeferred + guarded + preserved > 0) {
    ctx.partial?.(`挖开了 ${dug}/${targets.length} 块，仍有 ${invisible + approachBudgetDeferred} 格待换站位或重查视线，保留 ${guarded + preserved} 格设施或结构`);
  }
  return `挖开了 ${dug}/${targets.length} 块。${tail}`;
}

/**
 * tunnel 施工 1 格宽、2 格高的可通行通道；斜向坡度不得超过 45°。
 * 水平位移为零时，向下为竖井、向上为垫脚塔；三种形态均以通行为终态判据。
 */
/**
 * 螺旋楼梯第 i 步(1 起)的落脚格:绕「脚下这格 + 它的 +x/+z 邻格」组成的 2×2
 * 井筒转,每步升降 1。四步一圈,同一根角柱两次落脚差 4 格。落脚和头部
 * 各需一格,跳跃/下阶的第三格在较低的一侧。两圈之间留一格实心地板。
 */
/** 2×2 井筒的四种摆法:脚下这一格当井筒的哪个角(井筒最小角相对脚下的偏移) */
export type SpiralCorner = readonly [number, number];
export const SPIRAL_CORNERS: readonly SpiralCorner[] = [[0, 0], [-1, 0], [0, -1], [-1, -1]];

/** 井筒的四根角柱,按绕行顺序排,脚下这一格排在第 0 位 */
export function spiralQuad(start: Cell, corner: SpiralCorner): Array<{ x: number; z: number }> {
  const [bx, bz] = [start.x + corner[0], start.z + corner[1]];
  const ring = [{ x: bx, z: bz }, { x: bx + 1, z: bz }, { x: bx + 1, z: bz + 1 }, { x: bx, z: bz + 1 }];
  const at = ring.findIndex((c) => c.x === start.x && c.z === start.z);
  return [...ring.slice(at), ...ring.slice(0, at)];
}

export function spiralFoot(start: Cell, i: number, up: boolean, corner: SpiralCorner): Cell {
  const col = spiralQuad(start, corner)[i % 4];
  return { x: col.x, y: start.y + (up ? i : -i), z: col.z };
}

/** A one-block ascent needs space above the take-off, not above the far landing. */
function spiralStepCells(start: Cell, i: number, up: boolean, corner: SpiralCorner): Cell[] {
  const next = spiralFoot(start, i, up, corner);
  const head = { ...next, y: next.y + 1 };
  const lower = up ? spiralFoot(start, i - 1, up, corner) : next;
  const clearance = { ...lower, y: lower.y + 2 };
  return up ? [clearance, next, head] : [next, head, clearance];
}

/** 螺旋楼梯全程要挖的格子(每步 3 格),供试算与「接下来要挖的格子」名单用 */
export function spiralCells(start: Cell, steps: number, up: boolean, corner: SpiralCorner): Cell[] {
  const out: Cell[] = [];
  for (let i = 1; i <= steps; i++) {
    out.push(...spiralStepCells(start, i, up, corner));
  }
  return out;
}

/** 第一圈按已有实心、可垫脚、液体或身体占位排序选择井筒方向；同分取 +x/+z。 */
export function pickSpiralCorner(bot: Bot, start: Cell, up: boolean, steps: number): SpiralCorner {
  const turn = Math.min(4, steps);
  const score = (corner: SpiralCorner): number => {
    let s = 0;
    for (let i = 1; i <= turn; i++) {
      const f = spiralFoot(start, i, up, corner);
      for (const c of spiralStepCells(start, i, up, corner)) {
        const b = blockAtCell(bot, c);
        if (!b) s -= 2;
        else if (LIQUIDS.has(b.name)) s -= 4;
      }
      const under = { x: f.x, y: f.y - 1, z: f.z };
      const below = blockAtCell(bot, under);
      if (!below) s -= 2;
      else if (LIQUIDS.has(below.name)) s -= 4;
      else if (below.boundingBox === 'block') s += 2;
      else if (placeReferenceFace(bot, under) !== null) s += 1;
      if (i === 1 && hitboxBlocks(bot, under)) s -= 1;
    }
    return s;
  };
  let best = SPIRAL_CORNERS[0];
  let bestScore = score(best);
  for (const corner of SPIRAL_CORNERS.slice(1)) {
    const s = score(corner);
    if (s > bestScore) { best = corner; bestScore = s; }
  }
  return best;
}

/** dryRun 的工具预案；只读背包与方块数据，不换手。 */
export function miningToolPlanNotes(
  bot: Bot,
  reading: RegionReading,
  ctx: SkillContext,
  requested: string | undefined,
): string[] {
  const plan = miningToolPlan(requested);
  if (plan.mode === 'exact'
    && !bot.inventory.items().some((item) => item.name === plan.item && item.count > 0)) {
    return [`工具预案:包里没有本步指定的${zhName(plan.item)},不会改用别的工具。`];
  }
  const notes = new Set<string>();
  for (const [name, entry] of reading.counts) {
    if (LIQUIDS.has(name)) continue;
    const decision = chooseTool(bot, entry.sample, ctx, plan);
    if (decision.error) {
      notes.add(`工具预案:${decision.error}。`);
      continue;
    }
    if (!decision.pick) {
      notes.add(decision.need
        ? `工具预案:包里没有能保住${zhName(name)}掉落的${zhName(decision.need)}。`
        : `工具预案:${zhName(name)}无需工具,会换下手上的耐久工具。`);
      continue;
    }
    const mode = plan.mode === 'economy' ? '节约模式'
      : plan.mode === 'fastest' ? '本步 fastest'
        : '本步精确指定';
    const durability = nearBreak(decision.pick);
    const drop = decision.canDrop
      ? ''
      : `,挖碎不掉东西${decision.need ? `(要${zhName(decision.need)}及以上)` : ''}`;
    const worn = durability ? `,只剩 ${durability.left}/${durability.max} 耐久` : '';
    const reserve = decision.reserve?.reason === 'override' ? ',会覆盖 reserve'
      : decision.reserve ? ',只有动用 reserve 里的它才能保住掉落' : '';
    notes.add(`工具预案:${mode}用${zhName(decision.pick.name)}挖${zhName(name)}${drop}${worn}${reserve}。`);
    if (notes.size >= 6) break;
  }
  return [...notes];
}

/**
 * tunnel 不挖传送面或门框，维度通道由 transit 处理。
 * 普通黑曜石不属于维度通道边界，单独按材料限制报告。
 */
export const TRANSIT_BOUNDARY_BLOCKS = new Set([
  'nether_portal', 'end_portal', 'end_gateway', 'end_portal_frame',
]);

/** 挖不动(或慢到不值当)就停下的硬块。只陈述挖不动这件事,不冒充维度语义。 */
export const TUNNEL_HARD_BLOCKS = new Set(['obsidian', 'crying_obsidian']);

/** 原版生存模式完全无法破坏的方块。 */
export const TUNNEL_UNBREAKABLE_BLOCKS = new Set([
  'bedrock', 'reinforced_deepslate', 'barrier',
  'command_block', 'chain_command_block', 'repeating_command_block',
  'structure_block', 'jigsaw', 'end_portal_frame',
]);

/** 若目标格为不可破坏方块则返回提示语，否则返回 null。 */
export function tunnelUnbreakableWord(
  b: { name: string; boundingBox?: string; diggable?: boolean } | null | undefined,
  cc: Cell,
): string | null {
  if (!b || b.boundingBox !== 'block') return null;
  if (b.diggable === false || TUNNEL_UNBREAKABLE_BLOCKS.has(b.name)) {
    return `挖到 (${cc.x}, ${cc.y}, ${cc.z}) 的${zhName(b.name)}跟前,这是不可破坏方块,停在这。`;
  }
  return null;
}

/** tunnel 撞上这一格该说的那句话;不该停就是 null */
export function tunnelStopWord(name: string, cc: Cell): string | null {
  if (TRANSIT_BOUNDARY_BLOCKS.has(name)) {
    return `挖到 (${cc.x}, ${cc.y}, ${cc.z}) 的${zhName(name)}跟前,这是维度通道边界,停在这。`;
  }
  if (TUNNEL_HARD_BLOCKS.has(name)) {
    return `挖到 (${cc.x}, ${cc.y}, ${cc.z}) 的${zhName(name)}跟前,当前这把家伙挖不动它,停在这。`;
  }
  return null;
}

/** A one-cell-wide diagonal raster leaves solid corners that a player cannot pass. */
function connectedTunnelFloor(line: Cell[]): Cell[] {
  const floor: Cell[] = [];
  for (const next of line) {
    const prev = floor.at(-1);
    if (prev && next.x !== prev.x && next.z !== prev.z) {
      // Turn on a cardinal cell before changing height. It goes through the same
      // support, liquid, permission and container checks as every other step.
      floor.push({ x: next.x, y: prev.y, z: prev.z });
    }
    floor.push(next);
  }
  return floor;
}

/** Inspect the same support cells the corridor will check, including its cardinal turns. */
function previewTunnelFooting(bot: Bot, floor: readonly Cell[], ctx: SkillContext): string {
  const view = observationView(bot);
  let gaps = 0, liquids = 0, unknown = 0;
  let firstGap = '', firstLiquid = '', firstUnknown = '';
  for (let i = 1; i < floor.length; i++) {
    const foot = floor[i];
    const under = { ...foot, y: foot.y - 1 };
    const support = blockAtCell(view, under);
    if (!support) {
      unknown++;
      if (!firstUnknown) firstUnknown = `第${i}步 ${cellText(under)}`;
    } else if (LIQUIDS.has(support.name)) {
      liquids++;
      if (!firstLiquid) firstLiquid = `第${i}步 ${cellText(under)} 是${zhName(support.name)}`;
    } else if (support.boundingBox !== 'block') {
      gaps++;
      if (!firstGap) {
        const lower = { ...under, y: under.y - 1 };
        const below = blockAtCell(view, lower);
        firstGap = `第${i}步预定脚格 ${cellText(foot)}，支撑格 ${cellText(under)} 是${zhName(support.name)}`
          + `，再下一格 ${cellText(lower)} ${below ? '是' + zhName(below.name) : '未读到'}`;
      }
    }
  }
  const steps = floor.length - 1;
  const parts = [`原计划 ${steps} 个落脚点中，${steps - gaps - liquids - unknown} 处脚下已有支撑`];
  if (gaps) {
    parts.push(`${gaps} 处缺支撑，首处在${firstGap}`);
    const stock = permittedStockFor(bot, scaffoldNames(ctx, bot), '垫脚', ctx, true);
    parts.push('why' in stock ? stock.why
      : `当前可选垫材${zhName(stock.item.name)}，背包有 ${invCount(bot, n => n === stock.item.name)} 块，实际放置待确认`);
  }
  if (liquids) parts.push(`${liquids} 处脚下为液体，首处在${firstLiquid}，按当前读数不能落脚`);
  if (unknown) parts.push(`${unknown} 处支撑格未读到，首处在${firstUnknown}，能否落脚未知`);
  return parts.join('。') + '。';
}

/** A recommendation, never permission to spend stock. Resolve a real recipe
 * against confirmed player slots, including substitutes and reserved units.
 * Check the station separately: materials for a pick do not imply a table. */
function tunnelPickAdvice(bot: Bot, ctx: SkillContext, block: NonNullable<ReturnType<Bot['blockAt']>>): string | null {
  if (ctx.inventorySynced?.() === false || !inventoryReadConfirmed(bot) || bot.currentWindow || heldInventoryCursor(bot)) return null;
  const usable = harvestToolNames(bot, blockToolData(bot, block.name));
  if (!usable.some(name => name.endsWith('_pickaxe'))) return null;
  const pick = chooseTool(bot, block, ctx, { mode: 'economy' });
  if (pick.pick && pick.canDrop && !pick.reserve) return '随身有可用 ' + pick.pick.name + '，去掉 tool 再按需施工。';

  const held = new Map<string, number>();
  const keep = new Map(ctx.deliveryStock?.());
  for (const item of bot.inventory.items()) {
    held.set(item.name, (held.get(item.name) ?? 0) + item.count);
    // A recipe consumes by item ID, not by stack. Do not recommend it if
    // selecting an ordinary stack over a named keepsake is not guaranteed.
    if (itemCustomName(item) || reservedBy(ctx, item.name)) keep.set(item.name, Infinity);
  }
  const checked = new Set<string>();
  const free = (name: string) => {
    if (!held.has(name)) return 0;
    if (!checked.has(name)) {
      const floor = Math.max(keep.get(name) ?? 0, ctx.materialFloor?.(name) ?? 0);
      if (floor) keep.set(name, floor);
      checked.add(name);
    }
    return Math.max(0, held.get(name)! - (keep.get(name) ?? 0));
  };
  // Mirror skillCraft's version-specific tag resolution and registry fallback.
  const available = (name: string) => {
    const product = bot.registry.itemsByName[name];
    if (!product) return null;
    for (const group of taggedRecipeIngredients(bot, name)) {
      for (const names of group.slots) for (const input of names) free(input);
    }
    const tagged = taggedCraftChoice(bot, name, 1, keep);
    const recipes = tagged ? (tagged.recipe ? [tagged.recipe] : [])
      : bot.recipesAll?.(product.id, null, true as never) ?? [];
    for (const recipe of recipes) {
      const needs = craftNeeds(recipe);
      const inputs: string[] = [];
      for (const [id, count] of needs) {
        const input = bot.registry.items[id]?.name;
        if (!input || count <= 0 || free(input) < count) break;
        inputs.push(input + ' ' + free(input) + '/' + count);
      }
      if (needs.size && needs.size === inputs.length) return { needs, inputs };
    }
    return null;
  };
  // Prefer a common stone tool over metal. Never suggest a lower mining
  // tier just because it can be crafted.
  for (const name of ['stone_pickaxe', 'wooden_pickaxe', 'iron_pickaxe']) {
    const id = bot.registry.itemsByName[name]?.id;
    if (id == null || !usable.includes(name) || reservedBy(ctx, name)
      || (typeof block.canHarvest === 'function' && !block.canHarvest(id))) continue;
    const recipe = available(name);
    if (!recipe) continue;
    for (const [id, count] of recipe.needs) {
      const material = bot.registry.items[id]!.name;
      keep.set(material, (keep.get(material) ?? 0) + count);
    }
    const station = free('crafting_table') ? '随身有工作台' : available('crafting_table')
      ? '回已有工作台，或余料可先做 crafting_table' : '先找可用工作台';
    return '随身可用/配方需 ' + recipe.inputs.join('、') + '。' + station
      + '，按需 craft ' + name + ' ×1，进包后去掉 tool 再施工。';
  }
  return null;
}

export async function skillTunnel(bot: Bot, call: Extract<SkillCall, { skill: 'tunnel' }>, ctx: SkillContext): Promise<string> {
  const origin = readWorldIdentity(bot);
  const tunnelDim = dimensionOf(bot);
  let start = feetOf(bot);
  const target = resolveAt(bot, call.at);
  const runFrom = (from: Cell) => Math.max(Math.abs(target.x - from.x), Math.abs(target.z - from.z));
  let run = runFrom(start);
  let rise = target.y - start.y;
  let vertical = run === 0;
  // Only a completed approach in this task can supply the intended shaft column.
  const approach = ctx.spiralApproach;
  if (call.spiral === true && !call.dryRun && run === 1 && rise !== 0
    && approach?.x === target.x && approach.y === start.y && approach.z === target.z) {
    const alignCell = { x: target.x, y: start.y, z: target.z };
    const from = bot.entity.position;
    const center = { x: alignCell.x + 0.5, y: from.y, z: alignCell.z + 0.5 };
    const safeToStep = standableCell(bot, alignCell) && !nearLavaAt(bot, alignCell)
      && corridorSafe(bot, from, center);
    if (safeToStep) {
      const releaseWalkOnly = walkOnlyPath(bot);
      try {
        await gotoGoalOnce(bot, new goals.GoalBlock(alignCell.x, alignCell.y, alignCell.z), ctx);
        await settleOnGround(bot, ctx, 500);
        checkAbort(ctx);
      } finally {
        releaseWalkOnly();
      }
      start = feetOf(bot);
      if (!bot.entity.onGround || start.x !== alignCell.x || start.y !== alignCell.y || start.z !== alignCell.z) {
        throw new SkillBlocked(`未在对齐格 ${cellText(alignCell)} 确认落脚；未开始挖螺旋楼梯`);
      }
      run = runFrom(start);
      rise = target.y - start.y;
      vertical = run === 0;
    }
  }
  const spiral = call.spiral === true && vertical;
  const kind = spiral ? '螺旋楼梯' : !vertical ? '通道' : rise > 0 ? '塔' : '竖井';
  if (vertical && rise === 0) {
    checkAbort(ctx);
    throw new SkillNoop(`当前脚格已是终点 ${cellText(target)}；本次未挖掘、未移动，未验证此前整条通道`);
  }
  if (call.spiral === true && !vertical) {
    throw new SkillBlocked(spiralAlignmentError(start, target)!);
  }
  if (!vertical && Math.abs(rise) > run) {
    throw new SkillBlocked(
      `坡度超过 45°:横 ${run} 格要升降 ${Math.abs(rise)} 格。` +
      '基本垂直的升降可以把 at 放正上/正下,加 "spiral":true 挖成上下都能走的螺旋楼梯',
    );
  }
  const skyTowerIssue = openSkyTowerIssue(bot, start, target, spiral);
  if (skyTowerIssue && !call.dryRun) {
    throw new SkillBlocked(skyTowerIssue);
  }
  const floorRaw = rasterize('line', [start, target], 'solid');
  if (!Array.isArray(floorRaw)) throw new SkillBlocked(floorRaw.error);
  const floor = vertical ? floorRaw : connectedTunnelFloor(floorRaw);
  const planned = floor.length - 1;
  const corner: SpiralCorner = spiral
    ? pickSpiralCorner(bot, start, rise > 0, planned)
    : SPIRAL_CORNERS[0];
  // A record of who placed a block is evidence to preserve the work.
  // A passage order, even with confirm, is not a remodel order.
  const tunnelProtection = (b: NonNullable<ReturnType<Bot['blockAt']>>) => {
    const c = b.position;
    const permission = breakPermissionNote(bot, b);
    if (permission) return permission;
    const pavement=pavingConflict(bot,'break',b.position,b.name);
    if (pavement) return pavement;

    const bound = isBoundBlueprintProtectedCell(ctx, c);
    const work = ctx.works?.at?.(tunnelDim, c.x, c.y, c.z);
    if (bound || ((work?.kind === 'built' || work?.kind === 'blueprint')
      && ctx.works?.isVerifiedOwn(tunnelDim, c.x, c.y, c.z, b.name, origin.key))) {
      return `${cellText(c)} 是${bound ? '绑定蓝图的施工格或地基' : '已登记的自建成果'}，通道保留该格。先找门、楼梯或其他出口，绕开墙体。仅明确改建时另下单格拆改并核对权限。`;
    }
    const preservation = structureProtectionEvidence(bot, b);
    if (preservation) {
      const canRemove = !isStorageBlock(b.name) && !isSpawnAnchorBlock(b.name)
        && !isStorageBlock(preservation.name) && !isSpawnAnchorBlock(preservation.name);
      const hint = canRemove
        ? `（本地防误拆保留，非服务端禁挖）。确认归属自己或需拆掉挡路块时，先用 {"skill":"excavate","at":[${c.x},${c.y},${c.z}],"built":"remove"} 拆该格，否则沿现有通路绕行或另选开挖面`
        : '。沿现有通路绕行或另选开挖面';
      return `${structureProtectionNote(preservation)}${hint}`;
    }
  };
  const visibleProtection = (cells: readonly Cell[]) => {
    for (const c of cells) {
      const b = blockAtCell(bot, c);
      if (!b || b.boundingBox !== 'block' || !interactionBlockVisible(bot, c)) continue;
      const why = tunnelProtection(b);
      if (why) return why;
    }
  };

  if (call.dryRun) {
    if (spiral) {
      const carve = spiralCells(start, planned, rise > 0, corner);
      const reading = readRegion(observationView(bot), carve);
      const shaft = spiralQuad(start, corner);
      const xs = shaft.map((c) => c.x);
      const zs = shaft.map((c) => c.z);
      const lines = [`试算螺旋楼梯(${rise > 0 ? '升' : '降'} ${planned} 格,` +
        `绕 (${Math.min(...xs)}..${Math.max(...xs)}, ${Math.min(...zs)}..${Math.max(...zs)}) 的 2×2 井筒转,` +
        `终点 ${cellText(target)}，要挖 ${carve.length} 格)` +
        `: ${compositionText(reading)}。`];
      const permission = firstProtectedBreak(bot, carve);
      if (permission) lines.push(`${permission}。`);
      const protectedCut = visibleProtection(carve);
      if (protectedCut) lines.push(protectedCut);
      const noDrop = noDropMaterials(bot, reading);
      if (noDrop.length > 0) lines.push(`现在的家伙挖 ${noDrop.join('、')} 不掉东西。`);
      lines.push(...miningToolPlanNotes(bot, reading, ctx, call.tool));
      lines.push(...stationNotes(bot, ctx, carve));
      return lines.join('') + '没动工';
    }
    // 塔要挖的是每一格的头顶(脚下那条是垫出来的),竖井挖脚下那条,斜通道两条都挖
    const carve = vertical
      ? floor.slice(1).map((c) => ({ x: c.x, y: rise > 0 ? c.y + 1 : c.y, z: c.z }))
      : [...new Map(floor.flatMap((c, i) => [c, { x: c.x, y: c.y + 1, z: c.z },
        ...(i > 0 && c.y > floor[i - 1].y ? [{ ...floor[i - 1], y: floor[i - 1].y + 2 }] : []),
      ]).map(c => [cellKeyOf(c), c])).values()];
    const reading = readRegion(observationView(bot), carve);
    const head = vertical
      ? `试算${kind}(${planned} 格,要挖 ${carve.length} 格)`
      : `试算通道(${planned} 步,连头顶共 ${carve.length} 格)`;
    const lines = [`${head}，终点 ${cellText(target)}: ${compositionText(reading)}。`];
    if (skyTowerIssue) lines.push(`${skyTowerIssue}。`);
    if (!vertical) lines.push(previewTunnelFooting(bot, floor, ctx));
    const permission = firstProtectedBreak(bot, carve);
    if (permission) lines.push(`${permission}。`);
    const protectedCut = visibleProtection(carve);
    if (protectedCut) lines.push(protectedCut);
    if (rise > 0 && vertical) {
      const gap = towerStockGap(bot, ctx, start, planned);
      if (gap) lines.push(gap);
      else {
        const stock = permittedStockFor(bot, scaffoldNames(ctx, bot), '垫脚', ctx, true);
        if ('why' in stock) {
          lines.push(`要垫 ${planned} 格,${stock.why}。`);
        } else {
          await stock.permit.finish(false);
          lines.push(`要垫 ${planned} 格,包里有 ${invCount(bot, (n) => n === stock.item.name)} 个${zhName(stock.item.name)}。`);
        }
      }
    }
    const noDrop = noDropMaterials(bot, reading);
    if (noDrop.length > 0) lines.push(`现在的家伙挖 ${noDrop.join('、')} 不掉东西。`);
    lines.push(...miningToolPlanNotes(bot, reading, ctx, call.tool));
    lines.push(...stationNotes(bot, ctx, carve));
    return lines.join('') + '没动工';
  }

  const keep = new Upkeep(bot, ctx);
  const invBefore = invSnapshot(bot);
  let steps = 0;
  let lastLossStep = -1;
  let noDrop = 0;
  let noDropSample = '';
  const explicitUntil = call.until !== undefined && call.until.length > 0;
  // 下行通道/螺旋楼梯省略 until 时默认遇新矿石(#ores)停步；显式传 until:[] 时才跳过矿石直挖到底。
  const autoOreWatch = call.until === undefined && rise < 0;
  const oreWatch = bot.registry?.blocksByName ? untilBlockIds(bot, ['#ores']) : { ids: [], unknown: [] };
  const oreIdSet = new Set(oreWatch.ids);
  const stop2 = explicitUntil
    ? untilBlockIds(bot, call.until!)
    : autoOreWatch && oreWatch.ids.length > 0
      ? oreWatch
      : null;
  const stopIdSet = new Set(stop2?.ids ?? []);
  const stopNote = explicitUntil && stop2 ? untilUnknownNote(stop2.unknown) : '';
  const initialVisibleWatchKeys = stop2 && stop2.ids.length > 0
    ? new Set(visibleUntilHits(bot, stop2.ids, UNTIL_DIG_RADIUS).map(cellKeyOf))
    : new Set<string>();
  const underground = vertical && !spiral && rise > 0 ? null : new UndergroundDiscoveryTracker(bot);
  const newCuts = new Set<string>();
  const dugOres: UntilHit[] = [];
  let stepDugWatchHits: UntilHit[] = [];
  const toolPlan = miningToolPlan(call.tool);
  let lateralApproachUsed = false;

  const digCell = async (c: Cell): Promise<void> => {
    const b = blockAtCell(bot, c);
    if (!b) return stop(`${cellText(c)} 的区块已不可读，停在这。`);
    if (LIQUIDS.has(b.name)) return stop(`${cellText(c)} 碰上${zhName(b.name)}，停在这。`);
    if (b.boundingBox !== 'block') return;
    const protection = tunnelProtection(b);
    if (protection) return stop(protection, 'protection-denied');
    // Equipment changes and the mining budget can yield. A late retry must
    // not apply the first cell's permission to a replacement or a new world.
    const guardCut = () => {
      const here = readWorldIdentity(bot);
      if (origin.key !== here.key || origin.revision !== here.revision || tunnelDim !== dimensionOf(bot))
        return stop('世界已变化，停止原通道。', 'protection-denied');
      const live = blockAtCell(bot, c);
      if (!live || live.name !== b.name || live.stateId !== b.stateId)
        return stop('开挖格已经变化，未沿用旧许可，先复查通路。', 'protection-denied');
      const why = tunnelProtection(live);
      if (why) stop(why, 'protection-denied');
    };
    // 挖开前检查六个正邻格的岩浆，覆盖侧面和后方。
    if (nearLavaAt(bot, c)) stop(`(${c.x}, ${c.y}, ${c.z}) 紧贴着岩浆,不敢挖,停在这。`);
    // A straight shaft relies on a block underfoot for each step back up.
    // Probe only the face already in reach. Digging a harvestable ceiling can
    // itself produce footing. Previewing this decision consumes no permit.
    if (vertical && !spiral && (rise > 0 || (planned > 1 && steps === 0))
      && !ctx.escape?.active && toolPlan.mode !== 'exact' && bot.game?.gameMode !== 'creative') {
      const cut = chooseTool(bot, b, ctx, toolPlan);
      if (!cut.canDrop && !cut.pick) {
        const support = permittedStockFor(bot, scaffoldNames(ctx, bot), '垫脚', ctx, true);
        if ('why' in support) {
          const route = rise > 0 ? '向上每格都要垫脚，先不凿顶' : '向下直挖超过一格会失去原路，先不挖脚下';
          const remedy = '换到能走的出口，或先备镐和可垫材料。被困且本服允许时可用 mc_escape 脱困';
          return stop(`${route}。${zhName(b.name)}按当前工具方案无掉落。${support.why}。${remedy}`,
            'resource-unavailable', undefined, { retryable: false, continue_when: remedy });
        }
        await support.permit.finish(false);
      }
    }
    // Only the currently reachable face counts. Do not infer a whole wall
    // from the route, stop halfway through cutting a step, or limit escape.
    if (toolPlan.mode === 'hand' && planned > 2 && noDrop >= 2 && lastLossStep < steps
      && call.confirm !== true && !ctx.escape?.active && bot.game?.gameMode !== 'creative'
      && typeof b.canHarvest === 'function' && !b.canHarvest(null)
      && chooseTool(bot, b, ctx, toolPlan).need?.endsWith('_pickaxe')) {
      const remedy = tunnelPickAdvice(bot, ctx, b) ?? '优先原路退出或绕行，继续挖前先备合适的镐。';
      return stop(`已徒手挖掉 ${noDrop} 块无掉落，下一处 ${cellText(c)} ${zhName(b.name)} 仍需镐，停在已走通的位置。`
        + remedy + '应急可短挖或用本服允许的 mc_escape。确需长距离无掉落施工才加 confirm:true。',
        'resource-unavailable', undefined, { retryable: false, continue_when: remedy });
    }
    try {
      await equipToolFor(bot, b, ctx, toolPlan);
    } catch (error) {
      if (!(error instanceof SkillBlocked)) throw error;
      const tool = chooseTool(bot, b, ctx, toolPlan);
      if (!tool.error || tool.error !== error.message) throw error;
      const required = toolPlan.mode === 'exact' ? toolPlan.item : tool.need;
      const alternative = toolPlan.mode === 'exact' ? null : tunnelPickAdvice(bot, ctx, b);
      const remedy = alternative ?? (required
        ? `先到安全落脚点补充 ${required}${toolPlan.mode === 'exact' ? '' : ' 或能保住掉落的更高等级工具'}；需合成时核对工作台及材料。`
        : '先到安全落脚点检查工具耐久和装备。');
      return stop(`${cellText(c)}：${error.message}；${remedy}`, 'resource-unavailable', undefined, {
        continue_when: remedy,
        next_safe_read: { tool: 'mc_bag', arguments: { detail: 'slots' } },
      });
    }
    if (typeof b.canHarvest === 'function' && !b.canHarvest(bot.heldItem?.type ?? null)) {
      noDrop++;
      lastLossStep = steps;
      noDropSample = b.name;
    }
    const dugName = b.name;
    const dugType = b.type;
    try {
      await digBlock(bot, b, ctx, false, guardCut);
    } catch (digErr) {
      const msg = digErr instanceof Error ? digErr.message : String(digErr);
      const transientLag = msg.includes('服务端没认这一下') && !msg.includes('失败后保护查询');
      if (!transientLag) throw digErr;
      await sleep(250);
      checkAbort(ctx);
      const retryBlock = blockAtCell(bot, c);
      if (retryBlock && !AIR_NAMES.has(retryBlock.name) && !LIQUIDS.has(retryBlock.name) && bot.canDigBlock(retryBlock)) {
        guardCut();
        await equipToolFor(bot, retryBlock, ctx, toolPlan);
        await digBlock(bot, retryBlock, ctx, false, guardCut);
      }
    }
    if (underground) newCuts.add(cellKeyOf(c));
    if (oreIdSet.has(dugType)) {
      dugOres.push({ x: c.x, y: c.y, z: c.z, what: zhName(dugName), name: dugName });
    }
    if (stopIdSet.has(dugType)) {
      stepDugWatchHits.push({ x: c.x, y: c.y, z: c.z, what: zhName(dugName), name: dugName });
    }
  };
  /** 挖到哪一格、维持条件补了什么、掉了什么、沿途/壁面矿脉:挖通与没挖通两边共用的现场事实 */
  const facts = (includeOreSightings = true): string[] => {
    // 塔的每一格是垫出来的,不是挖出来的;单位也跟着换,免得读成"挖了几步"
    // (螺旋楼梯往上也是挖出来的,只有塌空那几格才垫)
    const did = !spiral && vertical && rise > 0 ? '垫了' : '挖了';
    const notes = [`${kind}${did} ${steps}/${planned} ${vertical ? '格' : '步'},人在 ${cellText(feetOf(bot))}`];
    const discovery = underground?.receiptNote();
    if (discovery) notes.push(discovery);
    if (steps > 0) notes.push(lootNote(invBefore, bot));
    if (noDrop > 0) notes.push(`其中 ${noDrop} 块(如${zhName(noDropSample)})挖了不掉东西`);
    if (toolPlan.mode === 'hand' && noDrop > 1 && !ctx.escape?.active && call.confirm !== true)
      notes.push('徒手清出的路程不代表补到材料或找到出口。续挖前核对退路和镐，若本服支持可用 mc_escape 脱困');
    if (includeOreSightings && dugOres.length > 0) {
      notes.push(`沿途挖过矿石:${formatUntilVeinSummary(summarizeUntilHits(bot, dugOres))}`);
    }
    if (includeOreSightings && steps > 0 && oreWatch.ids.length > 0) {
      const exposed = visibleUntilHits(bot, oreWatch.ids, UNTIL_DIG_RADIUS);
      if (exposed.length > 0) {
        notes.push(`当前壁面露出矿石:${formatUntilVeinSummary(summarizeUntilHits(bot, exposed))}`);
      }
    }
    notes.push(...keep.tally());
    return notes;
  };
  /** 走到终点那一格叫什么:三种形状各一个说法,成句与受阻句共用 */
  const arrive = !vertical ? '挖通' : rise > 0 ? '到顶' : '到底';
  const through = (): string => `${facts().join(';')}。${arrive}了`;
  /**
   * 早停名单:每挖完一格看一眼周身（包含本步通道内直接挖到的目标与壁面新露出的目标）。
   * 只认与 collect 一致的可见性判据；区块索引能查到的埋藏矿石不能当成已经碰到。
   */
  const checkEarlyStop = async (): Promise<string | null> => {
    if (!stop2) return null;
    const visible = visibleUntilHits(
      bot,
      stop2.ids,
      UNTIL_DIG_RADIUS,
      initialVisibleWatchKeys,
    );
    if (visible.length === 0 && stepDugWatchHits.length === 0) return null;
    if (bot.entities && Object.keys(bot.entities).length > 0) {
      await sweepDrops(bot, ctx);
    }
    const primary = visible[0] ?? stepDugWatchHits[0];
    const details: string[] = [];
    const visibleSummary = visible.length > 0 ? summarizeUntilHits(bot, visible) : [];
    const dugSummary = stepDugWatchHits.length > 0 ? summarizeUntilHits(bot, stepDugWatchHits) : [];
    if (visibleSummary.length > 0) {
      details.push(`壁面露出:${formatUntilVeinSummary(visibleSummary)}`);
    }
    if (dugSummary.length > 0) {
      details.push(
        `本步通道内已挖到:${formatUntilVeinSummary(dugSummary)}`
        + (visibleSummary.length === 0 ? '，周围壁面暂未露出更多同类矿石，可留意周边一格是否还有矿脉延伸' : ''),
      );
    }
    let collectHint = '';
    if (visibleSummary.length > 0) {
      const harvestable = visibleSummary.find((g) => !g.needTool);
      if (harvestable?.name) {
        collectHint = `；可用 collect 指定方块英文 id(如 ${harvestable.name})顺手把露出的矿脉挖干净`;
      } else {
        collectHint = '；当前随身镐等级不够采集所露矿石，先记下坐标或换高一级镐再来挖';
      }
    }
    const tailTag = autoOreWatch
      ? `(没${arrive},下行默认遇新矿停步;要跳过矿石直挖到底可传 until:[])`
      : `(没${arrive},until 说到这儿为止)${stopNote}`;
    return `${facts(false).join(';')}。在 (${primary.x}, ${primary.y}, ${primary.z}) 碰到了${primary.what}`
      + (details.length > 0 ? `;${details.join(';')}` : '')
      + `${collectHint}，停在这${tailTag}`;
  };
  /** 未到终点即受阻，分别报告实际挖掘位置、垫脚量和停止原因。 */
  const stop = (why: string, code?: SkillBlocked['code'], blockedFooting?: Cell,
    decision?: Partial<StepDecision>): never => {
    if (newCuts.size > 0 || blockedFooting) underground?.sample(newCuts, blockedFooting);
    const discovery = underground?.receiptNote();
    const reason = `${kind}没${arrive}:${why}`;
    const progress = { completed: steps, remaining: planned - steps, unit: 'cells' as const, ...decision };
    if (!discovery) throw new SkillBlocked(reason, facts(), 'local', code, progress);
    const [sighting, followUp] = discovery.split('\n');
    throw new SkillBlocked(`${sighting}\n${reason}\n${followUp}`, facts(), 'local', code, progress);
  };
  const repositionForSpiralFace = async (pending: readonly Cell[]): Promise<boolean> => {
    if (lateralApproachUsed || !canApproachWalkOnly(bot) || !bot.entity.onGround) return false;
    const from = bot.entity.position;
    const eyeHeight = currentEyeHeight(bot);
    const first = pending[0];
    const spot = stepOffCandidates(bot, first).find((candidate) => {
      const center = { x: candidate.x + 0.5, y: candidate.y, z: candidate.z + 0.5 };
      const eye = { ...center, y: center.y + eyeHeight };
      return !nearLavaAt(bot, candidate) && corridorSafe(bot, from, center)
        && pending.some(cell => interactionBlockVisible(bot, cell, eye));
    });
    if (!spot) return false;
    lateralApproachUsed = true;
    const releaseWalkOnly = walkOnlyPath(bot);
    try {
      await gotoGoalOnce(bot, new goals.GoalBlock(spot.x, spot.y, spot.z), ctx, 2_000);
      await settleOnGround(bot, ctx, 500);
    } catch (error) {
      if (error instanceof Aborted || error instanceof SkillBlocked && error.code === 'navigation-location-changed') throw error;
      return false;
    } finally {
      releaseWalkOnly();
    }
    checkAbort(ctx);
    return bot.entity.onGround && cellKeyOf(feetOf(bot)) === cellKeyOf(spot);
  };
  const carveExposedFaces = async (cells: readonly Cell[], allowReposition = false): Promise<void> => {
    const pending = [...cells];
    while (pending.length > 0) {
      checkAbort(ctx);
      // Inspect the *visible* slice before opening the top half of a wall.
      const protectedCut = visibleProtection(pending);
      if (protectedCut) return stop(protectedCut, 'protection-denied');
      // A stair's lower cell can be hidden by the lip at head height. Only
      // cut the current cross-section, in the order physically exposed.
      const index = pending.findIndex(cell => {
        const block = blockAtCell(bot, cell);
        return block && (block.boundingBox !== 'block'
          || (interactionBlockVisible(bot, cell) && bot.canDigBlock(block)));
      });
      if (index !== -1) {
        const cell = pending[index];
        try {
          await digCell(cell);
          pending.splice(index, 1);
          continue;
        } catch (error) {
          if (!allowReposition || !(error instanceof SkillBlocked) || error.code !== 'target-not-visible') throw error;
        }
      }
      if (allowReposition && await repositionForSpiralFace(pending)) continue;
      for (const cell of pending) {
        const unbreakable = tunnelUnbreakableWord(blockAtCell(bot, cell), cell);
        if (unbreakable) return stop(unbreakable, 'unbreakable-block');
      }
      const blocker = firstBlockingBlock(bot, pending[0], true);
      const remedy = blocker
        ? `可见遮挡：${cellText(blocker.cell)} 的${zhName(blocker.name)}。先选安全站位或核对能否移除遮挡格。`
        : '先核对当前落脚和可见断面，再选择新开挖面或沿现成通路绕行。';
      return stop(
        `下一步 ${pending.map(cellText).join('、')} 没有可见且够得着的施工面；${remedy}未对不可见方块发包。`,
        'target-not-visible', undefined, { continue_when: remedy },
      );
    }
  };
  /**
   * 前方无支撑时，先尝试在有正交实心参照的缺口垫脚。
   * 无法垫脚则先平移一步，再从新落点重铺剩余路线；不得反转此顺序。
   */
  const footing = async (next: Cell, cur: Cell): Promise<Cell | null> => {
    const under = { x: next.x, y: next.y - 1, z: next.z };
    if (await keep.footing(under)) return next;
    if (next.y >= cur.y) return null;
    const level = { x: next.x, y: cur.y, z: next.z };
    // 重铺也要遵守起步时的坡度限制。否则纵轴成为最长轴，栅格会生成
    // 原地下降的一步，走平又退回同一脚格，反复把原地到达计作进度。
    const remainingRun = runFrom(level);
    const drop = level.y - target.y;
    if (drop > remainingRun) {
      return stop(`前面 ${cellText(next)} 脚下悬空,垫脚也没垫上(${keep.why('footing')})。` +
        `走平后只剩横向 ${remainingRun} 格要下降 ${drop} 格，坡度超过 45°，请补齐支撑或改走更长的路线。`,
        undefined, next);
    }
    const below = blockAtCell(bot, { x: level.x, y: level.y - 1, z: level.z });
    if (below?.boundingBox === 'block') return level;
    if (await keep.footing({ x: level.x, y: level.y - 1, z: level.z })) return level;
    return null;
  };

  /**
   * 螺旋楼梯:一步一格绕井筒转,判据仍是走到终点那一格(y 到位即到,水平位置
   * 在井筒的四根角柱里)。每步先验落脚——底下塌空就垫,垫不上路就断在这一格;
   * 往上一样是挖(地板通常就是原生石头),只有塌空那几格才动垫脚料。
   */
  if (spiral) {
    const up = rise > 0;
    const all = spiralCells(start, planned, up, corner);
    while (steps < planned) {
      checkAbort(ctx);
      const i = steps + 1;
      const next = spiralFoot(start, i, up, corner);
      const carve = all.slice(steps * 3, i * 3);
      for (const cc of carve) {
        const b = blockAtCell(bot, cc);
        if (!b) return stop(`(${cc.x}, ${cc.y}, ${cc.z}) 的区块还没加载出来。`);
        if (LIQUIDS.has(b.name)) return stop(`挖到 (${cc.x}, ${cc.y}, ${cc.z}) 碰上${zhName(b.name)},停在这。`);
        const boundary = tunnelStopWord(b.name, cc);
        if (boundary) return stop(boundary);
        const unbreakable = tunnelUnbreakableWord(b, cc);
        if (unbreakable) return stop(unbreakable, 'unbreakable-block');
        const guard = ledgerBlockFact(bot, ctx, cc);
        if (guard) return stop(`挖到${guard}跟前,里头的东西不能跟着挖没,停在这。`);
      }
      const permission = firstProtectedBreak(bot, carve);
      if (permission) return stop(permission);
      const under = { x: next.x, y: next.y - 1, z: next.z };
      const below = blockAtCell(bot, under);
      if (!below) return stop(`落脚 (${under.x}, ${under.y}, ${under.z}) 的区块还没加载出来。`);
      if (LIQUIDS.has(below.name)) return stop(`下一级台阶底下 (${under.x}, ${under.y}, ${under.z}) 碰上${zhName(below.name)},停在这。`);
      if (below.boundingBox !== 'block' && !(await keep.footing(under,
        '若脚下有实心支撑，可另行试算直塔（at 放正上方、不带 spiral）'))) {
        return stop(`下一级台阶 (${next.x}, ${next.y}, ${next.z}) 底下塌空,垫也没垫上(${keep.why('footing')})，楼梯断在这一格。`,
          undefined, next);
      }
      stepDugWatchHits = [];
      await carveExposedFaces(carve, true);
      try {
        await gotoGoal(bot, new goals.GoalBlock(next.x, next.y, next.z), ctx);
      } catch (err) {
        if (err instanceof Aborted) throw err;
        return stop(`挖开了却${up ? '跳不上去' : '下不去'}(${(err as Error).message})。`);
      }
      steps++;
      ctx.progress?.(steps, planned);
      underground?.sample(newCuts);
      const hitText = await checkEarlyStop();
      if (hitText) return hitText;
      // 火把不贴在接下来要挖的格子上(与斜通道同一条教训)
      const ahead = new Set(all.slice(steps * 3).map(cellKeyOf));
      await keep.light((c) => ahead.has(cellKeyOf(c)));
    }
    const feet = feetOf(bot);
    if (feet.y !== target.y) return stop(`该到 y=${target.y},人在 ${cellText(feet)}。`);
    return through();
  }

  /**
   * 竖井与塔:一格一格,判据仍是走到终点那一格。
   *
   * 往下先看要挖的那一格底下还有没有底 —— 没有就是挖穿进了空腔,再挖就是往下掉,
   * 停在这里报事实(竖井是单程的,回来靠往上的塔;要能走回头路,发单时用 spiral)。
   * 往上没有路可走,每一格由 `climb` 垫出来,垫不上就是没到顶。
   */
  if (vertical) {
    const up = rise > 0;
    // 每一格按当下脚底重算,不照发车时那张表:塔是靠垫脚往上挪的,人挪没挪到位当场就得知道
    while (steps < planned) {
      checkAbort(ctx);
      const here = feetOf(bot);
      const next = { x: target.x, y: here.y + (up ? 1 : -1), z: target.z };
      const carve: Cell[] = [next, { x: next.x, y: next.y + 1, z: next.z }];
      for (const cc of carve) {
        const b = blockAtCell(bot, cc);
        if (!b) return stop(`(${cc.x}, ${cc.y}, ${cc.z}) 的区块还没加载出来。`);
        if (LIQUIDS.has(b.name)) return stop(`挖到 (${cc.x}, ${cc.y}, ${cc.z}) 碰上${zhName(b.name)},停在这。`);
        const boundary = tunnelStopWord(b.name, cc);
        if (boundary) return stop(boundary);
        const unbreakable = tunnelUnbreakableWord(b, cc);
        if (unbreakable) return stop(unbreakable, 'unbreakable-block');
        const guard = ledgerBlockFact(bot, ctx, cc);
        if (guard) return stop(`挖到${guard}跟前,里头的东西不能跟着挖没,停在这。`);
      }
      const permission = firstProtectedBreak(bot, carve);
      if (permission) return stop(permission);
      if (up) {
        const gap = towerStockGap(bot, ctx, here, target.y - here.y);
        if (gap) return stop(gap, 'resource-unavailable', undefined, {
          retryable:false, continue_when:'补齐垫脚材料，改走出口或明确缩短上升目标',
        });
      }
      if (!up) {
        const under = { x: next.x, y: next.y - 1, z: next.z };
        const below = blockAtCell(bot, under);
        if (!below) return stop(`再往下 (${under.x}, ${under.y}, ${under.z}) 的区块还没加载出来。`);
        if (LIQUIDS.has(below.name)) return stop(`再往下 (${under.x}, ${under.y}, ${under.z}) 碰上${zhName(below.name)},停在这。`);
        if (below.boundingBox !== 'block' && !(await keep.footing(under))) {
          return stop(`挖开 (${next.x}, ${next.y}, ${next.z}) 下面就是空的,垫也没垫上(${keep.why('footing')}),再挖就是往下掉。`,
            undefined, next);
        }
      }
      stepDugWatchHits = [];
      await carveExposedFaces(carve);
      if (up) {
        // 上升前检查新脚格和头格的正邻岩浆；原为空气时 digCell 不会检查它们。
        for (const cc of carve) {
          if (nearLavaAt(bot, cc)) return stop(`(${cc.x}, ${cc.y}, ${cc.z}) 紧贴着岩浆,不敢上去,停在这。`);
        }
        if (!(await keep.climb())) return stop(`${keep.why('climb')},上不去了。`);
        await settleOnGround(bot, ctx, 1_500);
        const feet = feetOf(bot);
        if (feet.x !== next.x || feet.y !== next.y || feet.z !== next.z) {
          return stop(`垫上了却没站上去:该在 ${cellText(next)},人在 ${cellText(feet)}。`);
        }
      } else {
        try {
          await gotoGoal(bot, new goals.GoalBlock(next.x, next.y, next.z), ctx);
        } catch (err) {
          if (err instanceof Aborted) throw err;
          return stop(`挖开了却下不去(${(err as Error).message})。`);
        }
      }
      steps++;
      ctx.progress?.(steps, planned);
      underground?.sample(newCuts);
      const hitText = await checkEarlyStop();
      if (hitText) return hitText;
      // 塔不插:下一格垫的正是现在脚底这一格,插在这儿就是自己占住自己的垫脚格
      if (!up) await keep.light();
    }
    const feet = feetOf(bot);
    if (feet.y !== target.y) return stop(`该到 ${cellText(target)},人在 ${cellText(feet)}。`);
    return through();
  }

  let cur = start;
  let plan = floor;
  let i = 1;
  while (i < plan.length) {
    checkAbort(ctx);
    let next = plan[i];
    const support = blockAtCell(bot, { x: next.x, y: next.y - 1, z: next.z });
    if (!support) return stop('前面的区块还没加载出来。');
    if (LIQUIDS.has(support.name)) return stop(`再往前脚下就是${zhName(support.name)},停在这。`);
    let replanned = false;
    if (support.boundingBox !== 'block') {
      const fixed = await footing(next, cur);
      if (!fixed) {
        const pillarHint = isOnIsolatedPillar(bot, cur)
          ? '；你正站在孤立高柱顶，四周悬空无法水平开通道，切勿继续向上垫塔，请直接用 mc_escape 返回安全地面'
          : '';
        return stop(`前面 (${next.x}, ${next.y}, ${next.z}) 脚下悬空,垫脚也没垫上(${keep.why('footing')}),路断在这一格${pillarHint}。`,
          undefined, next);
      }
      replanned = fixed.y !== next.y;
      next = fixed;
    }
    const carve: Cell[] = [next, { x: next.x, y: next.y + 1, z: next.z }];
    if (next.y > cur.y) carve.push({ x: cur.x, y: cur.y + 2, z: cur.z }); // 上台阶要跳,头顶留一格
    for (const cc of carve) {
      const b = blockAtCell(bot, cc);
      if (b && LIQUIDS.has(b.name)) return stop(`挖到 (${cc.x}, ${cc.y}, ${cc.z}) 碰上${zhName(b.name)},停在这。`);
      const boundary = b ? tunnelStopWord(b.name, cc) : null;
      if (boundary) return stop(boundary);
      const unbreakable = tunnelUnbreakableWord(b, cc);
      if (unbreakable) return stop(unbreakable, 'unbreakable-block');
      const guard = ledgerBlockFact(bot, ctx, cc);
      if (guard) return stop(`挖到${guard}跟前,里头的东西不能跟着挖没,停在这。`);
    }
    const permission = firstProtectedBreak(bot, carve);
    if (permission) return stop(permission);
    stepDugWatchHits = [];
    await carveExposedFaces(carve);
    try {
      await gotoGoal(bot, new goals.GoalBlock(next.x, next.y, next.z), ctx);
    } catch (err) {
      if (err instanceof Aborted) throw err;
      return stop(`挖开了却走不过去(${(err as Error).message})。`);
    }
    cur = next;
    steps++;
    ctx.progress?.(steps, planned);
    underground?.sample(newCuts);
    const hitText = await checkEarlyStop();
    if (hitText) return hitText;
    if (replanned) {
      const rest = rasterize('line', [cur, target], 'solid');
      if (!Array.isArray(rest)) return stop(rest.error);
      plan = connectedTunnelFloor(rest);
      i = 1;
    } else i++;
    // 路线重铺后再收集后续脚格和头格，避免将它们用作火把支撑。
    const ahead = new Set(plan.slice(i)
      .flatMap((c) => [cellKeyOf(c), cellKeyOf({ x: c.x, y: c.y + 1, z: c.z })]));
    await keep.light((c) => ahead.has(cellKeyOf(c)));
  }
  return through();
}

