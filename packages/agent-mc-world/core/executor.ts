/**
 * 异步执行器:任务队列 + 逐步派发 + 自保反射。
 *
 * mc_do 的契约在这里落地:排队立即返回,技能后台跑,完成/受阻/被抢占一律经
 * report 回调交给 World 转成 minecraft.task 事件。一件做完接着做下一件;
 * 反射不经 LLM,做了什么事后汇报。技能一律经 `getBot()` 现取 bot(重连后实例会换)。
 *
 * 技能的契约面(SkillCall/parseSteps/SKILL_DOC/schema)住在 skills.ts 的注册表里,
 * 实现分在 skills-*.ts 各族,`runSkill` 是唯一派发口。公共面经本文件转口,
 * 调用方不必分辨两处。
 */
import { isDeepStrictEqual } from 'node:util';
import type { Bot } from 'mineflayer';
import { nativeBodyBlockedReason, nativeBodyReadiness } from './body-readiness.ts';
import { localHazardExit } from './hazard-exit.ts';
import { planSwim, progressingSwim, skillSwim } from './swim-route.ts';
import { findWaterReflexBankCell, findWaterReflexBreathingCell, loadedDryBankCell } from './water-reflex-route.ts';
import { assessShoreEmbarkation, shouldBlockShoreEmbarkation, WATER_RETRY_KEY, waterRetryKey } from './water-voyage.ts';
import { boatRecoveryHold } from './boat-recovery.ts';
import { isAnyBoatEntityName } from './boat-entities.ts';
import { breathingReadout } from './breathing.ts';
import { observeDamage, type DamageEvidence } from './damage-evidence.ts';
import pathfinderPkg from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { eyeObstruction } from './eye-obstruction.ts';
import { botMaxHealth } from './entity-threat.ts';
import { readFallRecoverySurface } from './fall-recovery.ts';
import { clearNavigationDrop, hasApprovedNavigationDrop } from './navigation-fall.ts';
import type { Logger } from './support/host-contract.ts';
import { nowIso, SYSTEM_TIMEZONE } from './support/runtime.mjs';
import type { MinecraftLog } from './log.ts';
import {
  BLOCK_FACES, cellOnFace, rasterize, resolveAnchors,
  type Anchor, type AnchorCoord, type BlockFace, type BoxFill, type Cell, type ShapeName,
} from './geometry.ts';
import {
  CHEST_BLOCKS, ChestBook, FURNACE_BLOCKS, chestBlockName,
  hasItem, hasRoom, matchItemName, matchMaterialName, type ChestRecord,
} from './chests.ts';
import { worksNote, WorksBook, type WorkHit } from './works.ts';
import {
  DRINKABLES, maxDurabilityOf, readDurability, readEnchants, readPotionId,
  type EnchantRegistry, type ItemEnchant, type ItemLike,
} from './item-facts.ts';
import {
  itemMatchesPick, pickLabel, pickMissText, pickTargetOf, pickedText, type PickTarget,
} from './item-pick.ts';
import {
  FEED_ITEMS, TAME_ITEMS, dyeColorOf, readHorseTamed, readSaddled, readSheepColor, readSitting, readTamedBy, tamedByMe,
} from './entity-facts.ts';
import { roman, zhDimension, zhEnchant, zhEntity, zhName } from './names.ts';
import {
  CROP_MAX_AGE, DIRECTIONS, DIRECTION_ZH, bearing, biomeAt, canSeeBlockAt,
  ESCAPE_SAFE_GAP, bodyInWater, cropAgeAt, droppedStackOf, findEscapeCell, hazardTouch, hazardsWithin, headInWater,
  isDark, isNight, narrateInventory, nearestHazard, pocketScan, sampleLight, villagerNote, WATER_BLOCKS, wetNote,
  type Direction, type HazardCell, type ItemStack,
} from './terrain.ts';
import { looseTossIssue } from './discard-policy.ts';
import {
  chatInputError, storageTransferConflict, FIND_STATIC_MAX, NEAR_DEFAULT, PROBE_WHERE_SHOWN, UNTIL_CATEGORIES, UNTIL_CATEGORY_DOC,
  type AttackMode, type Expectation, type QueueMode, type SkillCall,
} from './skills.ts';
import {
  FALLBACK_DEFAULTS, isGravityBlock, isSpawnAnchorBlock,
  type MovementPosture, type PolicyDefaults, type PolicySettings,
} from './policy.ts';
import { HOE_TILLED, SHOVEL_PATH, blockStateItem } from './blueprint-registry.ts';
import { ShowPacer, type ShowTempo } from './show.ts';
import {
  PLAYER_SLOTS, edibleInBag, notFoodText, precheckSteps, renderPrecheckNotes, unknownCraftItemText, type PrecheckDeps,
} from './precheck.ts';
import { normalizeDimension } from './escape.ts';
import { LocalDestinationHistory } from './local-destination-history.ts';
import { nativeWorldEpoch, readWorldIdentity, worldDimensionOf } from './world-scope.ts';
import { InspectionGuard } from './inspection-guard.ts';
import { DirectionalSweepBook } from './directional-sweeps.ts';
import { adjacentFarmFaceHint, farmingClickCell, isHoeUseItem } from './farming-target.ts';
import { publishViewerCastCommand } from './command-events.ts';
import { skillGesture } from './skills-social.ts';
import { skillMenuClick, skillMenuClose, skillSwapHands } from './skills-menu.ts';
import { skillLook } from './skills-look.ts';
import { movementReadout, skillControl, waterControlActive, surfacePauseReady, surfacePause } from './skills-control.ts';
import {followRoute} from './follow-route.ts';
import {crossFire,fireRoutes,fireRouteGeometryCurrent,intentionalFireCrossing,type FireRoute} from './fire-route.ts';
import { sendDeduplicatedChat } from './chat-dedup.ts';
import { needsCommandPacingWait, withCommandPacing } from './server-profiles.ts';
import { taggedCraftChoice, taggedRecipeIngredients } from './tagged-crafting.ts';
import { flyToLanding, flyToPosition, landFlight, flightState, previewFlight, missingLandingFloor, unsupportedLanding } from './flight.ts';
import { promoteTemporaryScaffold, reclaimPendingTemporaryScaffold, reclaimBambooTower,
  temporaryScaffoldReadout, scaffoldCleanupCheckpoint } from './temporary-scaffold.ts';
import type { ScaffoldBook } from './scaffold-book.ts';
import { recentlyEmptyCraftGrid } from './craft-grid-observation.ts';
import { inventoryReadConfirmed } from './inventory-window-sync.ts';
import { missingStationStep } from './station-dependency.ts';
import { ManualBuildApproach } from './build-evidence.ts';
import { LocalRetreatSeries, type UnarmedInterruption } from './local-route-loop.ts';
import { mealStillNeeded } from './auto-meal.ts';
import { nativeFoodId, poisonMealWarning, SPECIAL_FOODS } from './nutrition.ts';
import { sampleEffect, observedEffect } from './observed-effect.ts';
import { taskEffectProgress, type TaskEffectProgress } from './task-effect-progress.ts';
import { NoEffectPlanBook, type NoEffectPlanReview } from './no-effect-plans.ts';
import { captureDeathTarget, matchesDeathTarget, type DeathTargetIdentity } from './entity-death-identity.ts';
import type { ObservedEffect } from '../src/contracts/observed-effect.ts';
import { assertInventoryClicksReady, InventoryClickSyncError, isInventoryClickError } from './inventory-click-sync.ts';
import { ContainerWindowOwnership } from './container-window-ownership.ts';
import { isBabyPiglin, piglinIsHostile } from './piglin.ts';
import {
  blockIdOf, normalizeBlockName, renderLayerMap,
  type NormalizedBlueprint, type PositionXYZ,
} from './blueprint.ts';
import {
  billForSteps, blueprintProgress, blueprintStepStateMatches, diffBlueprint, renderBlueprintAdvisories,
  stepCountThroughLayer, stepToBuildCall, summarizeReadback, toWorld,
  type BlueprintCheckCell, type BlueprintConflict, type BlueprintDiff, type BlueprintPlan, type BlueprintStep,
  type ItemTally, type ReadbackEntry,
} from './blueprint-plan.ts';
import { blueprintCompanionConflictText } from './blueprint-submission.ts';
import {
  HYBRID_MELEE_AT, KITE_MAX_RANGE, KITE_MIN_RANGE,
  bestRangedWeapon, chooseHybridWeapon, hasRangedLos, hasUsableArrows,
  type BowEvent, type BowShotResult, type HybridWeapon, type RangedTarget,
} from './ranged.ts';
import { FindObservationCache, type FindKind, type SearchScope } from './search-observation.ts';
import {
  Aborted, Yielded, SkillBlocked, SkillNoop, checkAbort, dangerNoteText, sleep,
  type BlueprintDesk, type BlueprintSite, type BlueprintSurvey, type BodyStateProbe,
  type MarkDesk, type ProbeMemo, type ReserveHit, type ResourcePlacementGate,
  type ResourcePlacementPermit, type ResourcePlacementPreview, type RouteProbe,
  type SkillContext, type TargetDiag, type TaskAttackLease, type TaskRangedActions,
  type ToolTrace,
} from './skill-context.ts';

const { goals } = pathfinderPkg;

export {
  NEAR_DEFAULT, parseNoteText, parseQueueMode, parseScoutSteps, parseSteps,
  QUEUE_MODES, QUEUE_SCHEMA,
  SCOUT_SKILL_DOC, SCOUT_SKILL_NAMES, SCOUT_STEP_SCHEMA,
  SKILL_DOC, SKILL_NAMES, SKILL_STEP_SCHEMA,
} from './skills.ts';
export type {
  Expectation, MarkLookup, ParseNote, QueueMode, SkillCall, StepBounds,
} from './skills.ts';
export { dangerNoteText } from './skill-context.ts';
import { skillBook } from './skills-book.ts';

type UsedBlockState = { name: string; stateId: number; open: string | null };

/** 开关门是双向操作：关门不能抹掉刚记录的寻路失败。 */
export function useChangeMayClearRouteFailure(before: UsedBlockState | null, after: UsedBlockState | null): boolean {
  if (!before || !after || before.stateId === after.stateId) return false;
  const isDoor = before.name.endsWith('_door') || before.name.endsWith('_fence_gate');
  if (isDoor && before.name === after.name) return before.open === 'false' && after.open === 'true';
  return true;
}
export { describeSkill, zhErrorText } from './receipt.ts';
export { dropOwnedGoal, goalOwnerKind, releaseBody, renderRouteMenu, setOwnedGoal } from './travel.ts';
export { HOSTILE, bestWeapon, meleeCooldownMs } from './melee.ts';
export {
  findFishingSpot, fishWaitMs, isOpenFishingWater, planFishingCasts,
} from './skills-gather.ts';
export type {
  BlueprintDesk, BlueprintSurvey, MarkDesk, ResourcePlacementGate, ResourcePlacementPermit,
  RouteProbe, TargetDiag,
} from './skill-context.ts';
import {
  AIR_NAMES, BUILD_CELL_CAP, EXCAVATE_CELL_CAP, FACE_TRY_ORDER, FACE_ZH, LIQUIDS, NEIGHBORS6,
  NO_PLACE_REFERENCE, PLACE_REACH, PROBE_CELLWISE_MAX, PROBE_CELL_CAP, PROBE_WHERE_CELL_CAP,
  SHAPE_ZH, blockAtCell, blockNamesOf, cellKeyOf, cellText, chebyshev, cropAgeOfCell, faceText,
  feetOf, fnv32, nearLavaAt, readRegion, resolveAt, shapeCells, skyVisibleAt, unloadedApproachNote,
  solidAt, type RegionReading,
} from './cell-facts.ts';
import {
  CRAFT_SETTLE_MS, INVENTORY_SLOTS, PICKUP_SETTLE_MS, askedLabel, awaitCraftGain, awaitInvConfirm,
  dropNamesOf, invCount, invCountIn, invGains, invGainsSplit, invItemNamed,
  invLosses, invSnapshot, itemAsked, itemPredOf, itemsInReach, lootNote, moveExactSlot, namedLike, noSuchItem,
  playerInvIn, probabilisticDropsOf, type InvItem, type InvPred,
} from './inventory.ts';
import {
  chooseTool, equipToolFor, harvestFact, minHarvestTool, miningToolPlan, nearBreak, reserveNote,
  toolTraceNote,
} from './tools.ts';
import {
  BAG_LOW_FREE, SIGN_RE, bagNow, blockedOnItems, blockedSourceOf, blockedText, describeSkill,
  gridText, signLinesText, type BlueprintCall, type ExpectVerdict, type PlaceCall, verdictNote,
  zhErrorText, zhThing,
} from './receipt.ts';
import { HANDHELD_SUFFIXES, equipDestOf } from './tools.ts';
import { dimensionOf } from './cell-facts.ts';
import { installNavigationBoundaryGuard, navigationBoundaryFailureOf } from './navigation-boundary.ts';
import { fmtDur, serverCommandView } from './receipt.ts';
import { inspectionDetail, merchantInspection, closedMerchantHint, indexedTradeWindowIssue } from './merchant-interaction.ts';
import {
  FLEE_DEADLINE_MS, clearEscapeGoalOwner, diagText, digBackoffScene, digBlock, dropGoal, escapeIntent,
  findEntity, fmtDist, gotoGoal, gotoGoalOnce, holdTreadWater, localStallFailureCount, pocketExit, stalledPathBudget, onEscapeGoal, goalOwnerKind, goalOwnerOf, levelTravelGoal, nextLongTravelLeg, matchBlockIds, recordLocalStall, releaseBody,
  renderRouteMenu, repeatedBlockedOrigin, repeatedSilentStart, routeNote, setOwnedGoal, travelGoalReached, tryAlternateEntryStaging, type DistanceMetric, walkOnlyPath, withRouteScene, underwaterRouteNote, preferExistingRoute,
  passiveWaterAscentBlocked, forwardDetours, TravelLoopBlocked,
} from './travel.ts';
import {
  HOSTILE, MELEE_CHASE, MELEE_REACH,
  STRAFE_MS, aimAt,
  attackCooldownMs, attackStats, bestWeapon, forcedRangedIssue, hostilesAround, meleeSwing,
  nearestHostileTo, pressMelee, pressRanged, rangedBlockedText,
  rangedTargetOf, releaseMelee, type HostileRead, underwaterOxygenNote,
} from './melee.ts';
import {
  LEDGER_GUARD_BLOCKS, SEED_CROP, forgetPlaced, lastAteOf, ledgerBlockFact, noteAte, noteTilled,
  noteWork, placeMarksOf, placedLedgerOf, placedNote,
} from './placed-ledger.ts';
import {
  CRAFTING_STATION, FURNACE_STATION, Upkeep, buildSpots, dropCapacityIssue, ensureHolding, ensureStation, footprintOf,
  footprintScene, gotoPlaceable, hitboxBlocks, inBox, jumpPlaceBelow, matchPlacedMaterialName,
  materialCollides, nearestBoat, occupantOf, occupantText, occupiedByMe, permitPlacement,
  permittedStockFor, placeIntoCell, placeReferenceFace, pushPocketLine, scaffoldNames,
  siteAtCellAnywhere, siteBox, standableCell, stationNotes, stepOffCell, sweepDrops,
  type BuildSpot, type Station, type StationAt,
} from './placement.ts';
import { contentsText } from './receipt.ts';
import { itemCustomName } from './item-display.ts';
import { consumesOpenWindow, consumesStorageWindow, isEntityMenu, selectionMenuTitle, storageWindow, viewOnlyWindow, VIEW_ONLY_NOTE } from './window-semantics.ts';
import {
  UNTIL_DIG_RADIUS, UNTIL_TRAVEL_RADIUS, type UntilHit, untilBlockIds, untilHit, untilUnknownNote,
} from './until.ts';
import { blockProp } from './cell-facts.ts';
import { isObservedAir } from './block-evidence.ts';
import { compositionText, noDropMaterials } from './receipt.ts';
import { settleOnGround } from './travel.ts';
import {
  collectVisible, skillCollect, skillFind, skillFish, skillProbe, skillTrade,
} from './skills-gather.ts';
import { spatialObservationText } from './spatial-observation.ts';
import { stepDecision, type StepDecision } from './step-decision.ts';
import { CONTAINER_FIND, FURNACE_KINDS } from './chests.ts';
import { observedBlock } from './perception-sight.ts';
import { skillExcavate, skillTunnel } from './skills-dig.ts';
import { skillHarvest, REPLANT_SEEDS } from './skills-harvest.ts';
import { floatingBoatUnderfoot } from './boat-entities.ts';
import { reachCell, sneakDeparture, sneakEdgeHint, withMovementPosture } from './travel.ts';
import {
  ANVIL_BLOCKS, STATION_FIND_R, WINDOW_SETTLE_MS, containerStacks, findContainers, findStationCell,
  furnaceDoneAt, knownChestNote, takeMissRemaining, takeShortageText, noContainerNearby, openNearbyContainer, openStationWindow,
  openWindowGuarded, orderForStow, orderForTake, putIntoStation, rememberChest, rememberWindow,
  readOnlyObserved, recentStorageRouteFailure, storageHistoryNote,
  slotStack, smeltPerItemMs, stationItemFacts, type GenericWindow,
} from './containers.ts';
import {
  consumeHeldFood, craftItemDef, craftNeeds, craftShortageWithStock, stationInBag, equipNamed, missingCraftRecipeText, skillCraft, skillEat, skillEquip, smithingInputs,
  type CraftRecipeLike,
} from './skills-craft.ts';
import { registeredCraftItem } from './craft-product.ts';
import { isKnownTarget, unknownUseTargetText } from './entity-facts.ts';
import { inPlayerRound } from './sparring.ts';
import { skillAttack, visibleAttackTarget } from './melee.ts';
import { attackIdentity } from './registry-target.ts';
import {
  LEAD_ITEM, USE_SETTLE_MS, aimThenUse, isBoat, skillAnvil, skillGrindstone, skillLead, skillRide, skillUse, vehicleOf,
} from './skills-interact.ts';
import { skillOrganize } from './skills-organize.ts';
import {
  LAPIS, carriedTakeNote, cursorTossIssue, goalSurplusIssue, protectedTossItem, reacquiredTossNote, skillBrew, skillCompact, skillEnchant, skillPickup, skillSmelt, skillStow, skillTake, skillToss,
  skillTransit, PORTAL_BLOCKS,
} from './skills-container.ts';
import {
  hasDryFooting, skillBuild, skillBuildBlueprint, skillLevelSite, skillSurfaceLand, stableDryFooting,
  surfaceStateText, withBlueprintGain,
} from './skills-build.ts';
/**
 * 评估一步的 expect:读包、位置或方块,报达成与实测值。
 * 锚点以评估时刻脚下为原点解析;解析不出的锚点按落空处理,实测值写解析错误。
 * 物品/方块名与技能同一口径(类别名 log/planks/ore 也认)。
 */
function evaluateExpect(bot: Bot, e: Expectation, gainBase?: number): ExpectVerdict {
  if ('has' in e) {
    const n = invCountIn(playerInvIn(bot, bot.currentWindow), (name) => matchItemName(e.has.item, name, bot?.registry));
    if (gainBase !== undefined) {
      const got = n - gainBase;
      return {
        met: got >= e.has.count,
        actual: `这一步进包${zhName(e.has.item)}×${got}(包里现在 ${n} 个)`,
        measured: String(got),
        gain: true,
      };
    }
    return { met: n >= e.has.count, actual: `包里${zhName(e.has.item)}×${n}`, measured: String(n) };
  }
  if ('holding' in e) {
    const held = bot.heldItem?.name ?? null;
    return {
      met: held !== null && matchItemName(e.holding.item, held, bot?.registry),
      actual: held ? `手上是${zhName(held)}` : '手上是空的',
      measured: held ? zhName(held) : '空手',
    };
  }
  const resolved = resolveAnchors(['near' in e ? e.near : e.at], feetOf(bot));
  if (!Array.isArray(resolved)) return { met: false, actual: resolved.error, measured: resolved.error };
  const cell = resolved[0];
  if ('near' in e) {
    const feet = feetOf(bot);
    const dist = Math.hypot(feet.x - cell.x, feet.y - cell.y, feet.z - cell.z);
    // 锚点与脚下同高时报告水平距离，否则报告三维直线距离；单位为格。
    const metric: DistanceMetric = feet.y === cell.y ? '水平' : '直线';
    const shown = `${metric} ${fmtDist(Math.round(dist * 10) / 10)} 格`;
    return {
      met: dist <= (e.within ?? NEAR_DEFAULT),
      actual: `我在 ${cellText(feet)},离 ${cellText(cell)} 还有 ${shown}`,
      measured: shown,
    };
  }
  const block = blockAtCell(bot, cell);
  if (!block) return { met: false, actual: `${cellText(cell)} 那里区块没加载`, measured: '区块未加载' };
  return {
    // A clear-cell postcondition concerns terrain, not a placeable item.
    met: isObservedAir(e.block) ? isObservedAir(block.name) : matchPlacedMaterialName(bot, e.block, block.name),
    actual: `${cellText(cell)} 那一格是${zhName(block.name)}`,
    measured: zhName(block.name),
  };
}

/**
 * 技能的产出与入料:一张表,两个消费者 —— 裁决按产出推后置状态(deriveExpect),
 * 依赖闸按「后一步的入料 ∩ 前一步的产出」判因果。两半各自单独查得到。
 *
 * 名字一律是**物品 id 口径**:collect 给的是掉落物名(挖 stone 进包的是 cobblestone,
 * 按方块名去数永远数出 0)。只有服务端才知道的一律给空表 —— smelt 的产物名要等
 * 输出槽第一次出东西、craft 摆格子的产出槽出什么算什么、fish 钓上来什么不定。
 * `bot` 为 null 时只回调用里写得出的那些(掉落表与配方表都在 registry 上)。
 */
export function skillProduces(call: SkillCall, bot: Bot | null): string[] {
  switch (call.skill) {
    case 'harvest':
    case 'collect': {
      const item = bot ? collectDropName(bot, call.block) : call.block;
      return item ? [item] : [];
    }
    case 'craft': return !call.grid && call.item ? [call.item] : [];
    // at 形态是掏空那一格容器,取出来什么开窗才知道
    case 'take': return call.item ? [call.item] : [];
    case 'pickup': return call.item ? [call.item] : [];
    default: return [];
  }
}

/** 同上的另一半:这一步要消耗的东西。craft 的直接材料在配方表里,没有 bot 就报不出 */
export function skillNeeds(call: SkillCall, bot: Bot | null): string[] {
  switch (call.skill) {
    case 'harvest': return call.replant && REPLANT_SEEDS[call.block] ? [REPLANT_SEEDS[call.block]] : [];
    // 蓝图形态要哪些料由图说了算(一整张图十几样),不进因果闸这张窄表
    case 'build': return 'material' in call ? [call.material] : [];
    case 'craft': {
      if (call.grid) return [...new Set(call.grid.flat().filter((n) => n !== ''))];
      return bot && call.item ? craftInputNames(bot, call.item) : [];
    }
    case 'smelt': return [call.input, call.fuel];
    case 'brew': return [call.input, call.bottle, call.fuel];
    case 'enchant': return [call.item, LAPIS];
    case 'anvil': return call.with ? [call.item, call.with] : [call.item];
    case 'grindstone': return call.with ? [call.item, call.with] : [call.item];
    // 驾猪要手持胡萝卜钓竿(不消耗,但没有它这一步走不了)
    case 'ride': return call.to && call.target === 'pig' ? ['carrot_on_a_stick'] : [];
    // 拴上那一下要包里有绳(会被消耗成拴在它身上的那根);松开／牵着走都不再要
    case 'lead': return call.target ? [LEAD_ITEM] : [];
    case 'use': return call.item ? [call.item] : [];
    case 'equip': return call.item ? [call.item] : [];
    case 'tunnel': {
      const plan = miningToolPlan(call.tool);
      return !call.dryRun && plan.mode === 'exact' ? [plan.item] : [];
    }
    case 'eat': return [call.item];
    case 'toss': case 'stow': return [call.item];
    default: return [];
  }
}

/**
 * collect 一块 `block` 可能进包的所有掉落名;只给因果闸用。裁决用的 collectDropName
 * 在多样掉落时报 null(数不准就不数),而「后一步要不要用这一步的产出」只问有没有:
 * 小麦掉小麦+种子,搓面包用的正是那份小麦。
 */
function collectDropNamesAll(bot: Bot, block: string): string[] {
  const byName = bot.registry.blocksByName as unknown as
    Record<string, { name?: string; drops?: unknown[] } | undefined> | undefined;
  if (!byName) return [];
  const items = bot.registry.items as unknown as Record<number, { name: string } | undefined>;
  const dropsOf = (def: { drops?: unknown[] } | undefined): string[] => (def?.drops ?? [])
    .map((d) => (typeof d === 'number' ? d : (d as { drop?: number } | null)?.drop))
    .map((id) => (id === undefined ? null : items[id]?.name ?? null))
    .filter((n): n is string => n !== null);
  const def = byName[block];
  if (def) return [...new Set(dropsOf(def))];
  const names = new Set<string>();
  for (const d of Object.values(byName)) {
    if (d?.name && matchItemName(block, d.name, bot?.registry)) for (const n of dropsOf(d)) names.add(n);
  }
  return [...names];
}

/**
 * 未声明 needs 时，依赖本步消耗与更早步骤产出有交集的那些步骤。
 * 物品名经 matchItemName 双向匹配，兼容类别名与具体名称。
 */
export function causalNeeds(
  steps: readonly SkillCall[],
  index: number,
  bot: Bot | null,
): Array<{ step: number; items: string[] }> {
  const needs = skillNeeds(steps[index], bot);
  if (needs.length === 0) return [];
  const out: Array<{ step: number; items: string[] }> = [];
  for (let j = 0; j < index; j++) {
    const prev = steps[j];
    const produces = prev.skill === 'collect' && bot ? collectDropNamesAll(bot, prev.block) : skillProduces(prev, bot);
    const meet = [...new Set(needs.filter((n) =>
      produces.some((p) => matchItemName(n, p, bot?.registry) || matchItemName(p, n, bot?.registry))))];
    if (meet.length > 0) out.push({ step: j + 1, items: meet });
  }
  return out;
}

/**
 * collect 一块 `block` 进包的是什么。照 minecraft-data 自己的掉落表正向查,
 * 不写死 cobblestone→stone 这类映射。掉落表为空(草掉种子这类概率掉落)或不止一样时
 * 返回 null —— 数不准就不数。
 *
 * 类别名(log/ore/wool)不在方块表里,**只有整类都掉自己时**才按类别名数:`log` 掉的是
 * `oak_log`(matchItemName 认得出),而 `ore` 掉的是煤与原矿、`leaves` 干脆什么都不掉,
 * 拿类别名去数它们永远数出 0。
 */
function collectDropName(bot: Bot, block: string): string | null {
  // 推导不许抛:裁决点有一处在 catch 分支里,从那儿抛出去就是整条任务再不回执
  const byName = bot.registry.blocksByName as unknown as
    Record<string, { name?: string; drops?: unknown[] } | undefined> | undefined;
  if (!byName) return null;
  const soleDrop = (def: { drops?: unknown[] } | undefined): string | null => {
    const drops = def?.drops ?? [];
    if (drops.length !== 1) return null;
    const d = drops[0];
    const id = typeof d === 'number' ? d : (d as { drop?: number } | null)?.drop;
    if (id === undefined) return null;
    return (bot.registry.items as unknown as Record<number, { name: string } | undefined>)[id]?.name ?? null;
  };
  const def = byName[block];
  if (def) return soleDrop(def);
  const members = Object.values(byName)
    .filter((d): d is { name: string; drops?: unknown[] } => !!d?.name && matchItemName(block, d.name, bot?.registry));
  if (members.length === 0) return null;
  return members.every((m) => {
    const name = soleDrop(m);
    return name !== null && matchItemName(block, name, bot?.registry);
  }) ? block : null;
}

/** craft 的直接材料:同一样东西的几种摆法各要什么,取并集(哪一条走得通由技能自己挑) */
function craftInputNames(bot: Bot, item: string): string[] {
  const def = craftItemDef(bot, item);
  if (!def) return [];
  const smithing = smithingInputs(def.name);
  if (smithing) return smithing;
  const variants = taggedRecipeIngredients(bot,def.name);
  if (variants.length) return [...new Set(variants.flatMap(r => r.slots.flat()))];
  const items = bot.registry.items as unknown as Record<number, { name: string } | undefined>;
  const all = bot.recipesAll(def.id, null, true as never) as unknown as CraftRecipeLike[];
  const names = new Set<string>();
  for (const r of all) for (const [id] of craftNeeds(r)) {
    const n = items[id]?.name;
    if (n) names.add(n);
  }
  return [...names];
}

// A material check, an item count or proximity cannot attest geometry.
// The build skill checks the full state; extra expectations can only tighten it.
function requiresPlacementState(call: SkillCall): boolean {
  return call.skill === 'build' && 'state' in call && !!call.state;
}

/**
 * 未声明 expect 时按技能推导后置状态；推不准返回 null，交给技能裁决。
 * 相对锚点不推导，因开工与核验时的位置可能不同。
 * 当前期望形态无法表达的状态不推导；equip 的 holding 只覆盖手持，不覆盖盔甲和盾。
 */
export function deriveExpect(bot: Bot, call: SkillCall): Expectation | null {
  if ('dryRun' in call && call.dryRun) return null; // 试算不动世界,没有后置状态
  switch (call.skill) {
    // goto 已按寻路目标核验到达，不另推位置判据。
    case 'goto': return null;
    case 'tunnel': {
      // 声明了 until:终点不再是判据 —— 碰到名单里的东西提前收束是这一单的正常结局,
      // 拿「人到终点」去核验会把她要的那个结果判成落空
      if (call.until && call.until.length > 0) return null;
      if (!absAnchor(call.at)) return null;
      // 终点为当前脚下格时，near 恒真，不能用于核验是否挖通；冻结后的相对锚点也适用。
      const c = anchorCell(call.at);
      const p = bot.entity?.position;
      // 下行隧道省略 until 时默认遇新矿石(#ores)早停，因此同样不再拿「必须到达终点」作后置否决判据。
      if (call.until === undefined && p && c.y < Math.floor(p.y)) return null;
      // 终点已在 near 默认容差内时，near 恒真，不能用于核验是否挖通；冻结后的相对锚点也适用。
      if (p && Math.hypot(Math.floor(p.x) - c.x, Math.floor(p.y) - c.y, Math.floor(p.z) - c.z) <= NEAR_DEFAULT) return null;
      return { near: call.at };
    }
    // collect.count 计方块，掉落数量、名称及归属均可能不同，因此不推导物品存量期望。
    // 技能按块数与入包数回报；craft.count 计产出物品，可在下方推导。
    case 'collect': case 'harvest': return null;
    case 'craft': {
      const item = skillProduces(call, bot)[0];
      return item ? { has: { item, count: call.count } } : null;
    }
    case 'build': {
      if (requiresPlacementState(call)) return null;
      const cell = soleBuildCell(call);
      if (!cell || !('material' in call)) return null;
      // 落地的方块名不一定等于材料名(火把贴墙成 wall_torch),matchItemName 收得住;
      // 但材料本身得是个方块 —— 种子放下去长出来的是 wheat,按 wheat_seeds 比对必然落空
      if (!(bot.registry.blocksByName as unknown as Record<string, unknown> | undefined)?.[call.material]) return null;
      return { block: call.material, at: [cell.x, cell.y, cell.z] };
    }
    case 'excavate': {
      // 锚点全同才推:那时候不论什么形状都只有这一格,不必栅格化(受阻分支上还要再算一遍,
      // 一个大 box 在这儿铺开就是白烧)。多格的挖不完是正常结局,技能自己按块数报
      const cell = soleAnchorCell(call.anchors);
      return cell ? { block: 'air', at: [cell.x, cell.y, cell.z] } : null;
    }
    // use 的判据是 (item, 目标方块) → 后置读数那张表,住在 use 自己那儿
    case 'use': return null;
    case 'equip': {
      // 腾手(不写 item)不推:副手与装备槽不动的语义由技能自己说
      if (!call.item) return null;
      const found = invItemNamed(bot, call.item);
      // 落在装备槽的(盔甲/鞘翅/盾)不在手上,holding 判不了;包里没有的也不推,
      // 让「包里没有X」自己说话
      const dest = call.hand === 'off' ? 'off-hand' : call.hand === 'main' ? 'hand' : equipDestOf(found?.name ?? '', bot.registry);
      if (!found || dest !== 'hand') return null;
      return { holding: { item: found.name } };
    }
    default: return null;
  }
}

/** 这一步点名的那一格(三个数的 at / 第一个锚点);交给踩水判断,见 holdTreadWater */
function stepTargetCell(bot: Bot, call: SkillCall): Cell | null {
  // groundY stores an internal zero placeholder. Neither water control nor the
  // observed effect may read this as an actual block at y=0.
  if (call.skill === 'goto' && call.groundY) return null;
  const c = call as { at?: unknown; anchors?: unknown[] };
  const anchor = [c.at, c.anchors?.[0]].find((a) => Array.isArray(a) && a.length === 3) as Anchor | undefined;
  if (!anchor) return null;
  try {
    return resolveAt(bot, anchor);
  } catch {
    return null; // 锚点解不开由技能自己受阻说清,这里只是不登记
  }
}

/** 采集开工前的库存基线，用于核验本步增量；显式 expect 按其声明语义处理。 */
function collectGainBase(bot: Bot, call: SkillCall): number | null {
  if (call.skill !== 'collect' || call.expect !== undefined) return null;
  const e = deriveExpect(bot, call);
  return e && 'has' in e ? invCount(bot, (name) => matchItemName(e.has.item, name, bot?.registry)) : null;
}

/**
 * 推导的 near/block 状态可将技能受阻改判为完成；has 存量不能证明本步增量。
 * 显式声明的 expect 按调用方判据裁决。
 */
function mayOverturnBlocked(e: Expectation): boolean {
  return !('has' in e);
}

/** 三个分量都是数字 = 绝对坐标,两次解析指的是同一格 */
function absAnchor(a: Anchor): boolean {
  return a.every((c) => typeof c === 'number');
}

function anchorCell(a: Anchor): Cell {
  return { x: a[0] as number, y: a[1] as number, z: a[2] as number };
}

/** 只有一处、且是绝对坐标时的那一格;否则 null */
function soleAnchorCell(anchors: readonly Anchor[]): Cell | null {
  if (anchors.length === 0 || !anchors.every(absAnchor)) return null;
  const first = anchorCell(anchors[0]);
  return anchors.every((a) => {
    const c = anchorCell(a);
    return c.x === first.x && c.y === first.y && c.z === first.z;
  }) ? first : null;
}

/**
 * build 这一单只落一格时,落在哪。贴面形态的落点是「参照方块 + 面向量」,
 * 格子形态的落点就是锚点本身;形状形态与多格形态都不推 —— 搭了多少报多少是
 * 它的正常结局(README「一块都没放上才是受阻」)。
 */
function soleBuildCell(call: Extract<SkillCall, { skill: 'build' }>): Cell | null {
  // 蓝图形态一单就是几十上百步,「只落一格」这个前提根本不成立
  if ('blueprint' in call) return null;
  if ('on' in call) {
    if (call.on.length !== 1 || !absAnchor(call.on[0].at)) return null;
    return cellOnFace(anchorCell(call.on[0].at), call.on[0].face);
  }
  if (call.shape) return null;
  return soleAnchorCell(call.anchors);
}

/** 运行中步骤的周期进度间隔;每份带位置与净位移,agent 据此自行判断有没有卡住 */
const PROGRESS_EVERY_MS = 30_000;

/** 「同一件事上次什么下场」的有效期:再往前的账她多半已经换了打法 */
const PRIOR_OUTCOME_WINDOW_MS = 15 * 60_000;
const MAX_REPEAT_SUCCESS_WINDOW_MS = 60 * 60_000;
const EXACT_FAILURE_WINDOW_MS = 10 * 60_000;
const EXACT_FAILURE_RETRY_DISTANCE = 4;
const TARGET_CLUSTER_FAILURE_WINDOW_MS = 60 * 60_000;
const TARGET_CLUSTER_RADIUS = 8;
const TARGET_CLUSTER_REFUSE_COUNT = 3;
const NAVIGATION_BURST_WINDOW_MS = 120_000;
const NAVIGATION_BURST_COOLDOWN_MS = 45_000;
const NAVIGATION_BURST_RESET_DISTANCE = 12;
const EMPTY_FIND_WINDOW_MS = 180_000;
const EMPTY_FIND_HOLD_MS = 5 * 60_000;
const EMPTY_FIND_REGION_DISTANCE = 32;
const DIRECTIONAL_SWEEP_HOLD_MS = 24 * 60 * 60_000;
const DIRECTIONAL_SWEEP_REPEAT_MS = 2 * 60_000;
const DIRECTIONAL_SWEEP_EVIDENCE_RADIUS = 64;
const IMMATURE_FIND_HOLD_MS = 120_000;
const LOCAL_FARM_FAILURE_WINDOW_MS = 90_000;
const LOCAL_FARM_FAILURE_DISTANCE = 8;
const NEARBY_GOAL_DISTANCE = 4;
const PROVEN_TARGET_DISTANCE = 1.5;
const GOAL_PROGRESS_SAMPLE_MS = 2_000;
const STALLED_CANCEL_MS = 15_000;
const retryGuardApplies = (steps: readonly SkillCall[]): boolean => steps.some((step) =>
  step.skill === 'goto' || step.skill === 'tunnel' || step.skill === 'stow'
  || step.skill === 'craft'
  || (step.skill === 'take' && (step.from === 'open' || Boolean(step.at))));
function lastAbsoluteGoto(steps: readonly SkillCall[]): { x: number; y: number; z: number } | null {
  const step = [...steps].reverse().find((item) => item.skill === 'goto' && !item.dryRun);
  if (!step || step.skill !== 'goto' || !Array.isArray(step.at)
    || step.at.length !== 3 || !step.at.every((value) => typeof value === 'number' && Number.isFinite(value))) return null;
  return { x: step.at[0] as number, y: step.at[1] as number, z: step.at[2] as number };
}

/** Same evidence at admission and dispatch. A new world, tile or terrain
 * invalidates the observation in localStallFailureCount, without a second timer. */
function stalledDeparture(bot:Bot, target:{x:number;y?:number;z:number}, posture?:MovementPosture): string|null {
  if (flightState(bot).flying) return null;
  const now = Date.now();
  const hint = sneakEdgeHint(bot, posture);
  const origin = repeatedBlockedOrigin(bot,target,now,posture);
  if (origin) return hint + origin;
  if(repeatedSilentStart(bot,target,now,posture))return hint + '这个出口到同一远处目标已两次有路却未起步，换任务编号也不会改变路线。先走到三格外的可达侧路或换交通方式；原目标保留。';
  const n=localStallFailureCount(bot,target,now,posture);
  if (n<2) return null;
  const pocket=pocketExit(bot,target);
  if(pocket)return hint+'同一方向连续受阻，未重复发出。'+pocket;
  const p=feetOf(bot);
  return hint + `在同一位置 (${p.x},${p.y},${p.z}) 朝该方向已连续 ${n} 次零位移受阻（已尝试重新居中与相邻干地换路）；暂缓原地重试，先换方向走到可达干地，保留原目标。站位或地形改变后再续行。`;
}

function firstAbsoluteGoto(steps: readonly SkillCall[]): { x: number; y: number; z: number } | null {
  const step = steps[0];
  if (step?.skill !== 'goto') return null;
  return step ? lastAbsoluteGoto([step]) : null;
}

/** 已开的门不会改变通路；跳过这类前置 use，仍需核对后面的同一路线。 */
function firstRouteAfterOpenDoors(steps: readonly SkillCall[], bot: Bot): { x: number; y: number; z: number } | null {
  let skippedOpenDoor = false;
  for (const step of steps) {
    if (step.skill === 'goto') return skippedOpenDoor ? lastAbsoluteGoto([step]) : null;
    if (step.skill !== 'use' || !step.at || step.item || step.target) return null;
    const cell = targetCellOf(bot, step);
    const block = cell ? blockAtCell(bot, cell) : null;
    if (!block || (!block.name.endsWith('_door') && !block.name.endsWith('_fence_gate'))
      || blockProp(block, 'open') !== 'true') return null;
    skippedOpenDoor = true;
  }
  return null;
}

/** 受阻头名的统计窗口与起报门槛(见 Executor.blockedHeadline) */
const BLOCKED_HEADLINE_WINDOW_MS = 60 * 60_000;
const BLOCKED_HEADLINE_MIN = 5;

const FLEE_THREAT_RADIUS = 18;

/** Flee is relative to threats. A large requested distance is a budget, not
 * a destination to keep chasing after the threat is gone. No extra timer. */
export function escapeClearProbe(bot: Bot, from: { x: number; z: number }): (now: number) => boolean {
  let clearSince: number | undefined;
  let lastSample = 0;
  return now => {
    if (now - lastSample > 600 || now < lastSample) clearSince = undefined;
    lastSample = now;
    try {
      const entity = bot.entity;
      const p = entity.position;
      const hazard = hazardTouch(bot);
      if (!entity.onGround || bodyInWater(bot) || hazard.touching || hazard.onFire || hazard.submerged
        || Math.hypot(p.x - from.x, p.z - from.z) < 12 || !standableCell(bot, feetOf(bot))
        || (nearestHostileTo(bot, p)?.d ?? Infinity) <= FLEE_THREAT_RADIUS) {
        clearSince = undefined;
        return false;
      }
      clearSince ??= now;
      return now - clearSince >= 1000;
    } catch {
      // Unloaded chunks or a changing body cannot prove a safe exit.
      clearSince = undefined;
      return false;
    }
  };
}

/** flee 的自身时限那一路。定时器 unref,不拖住进程退出 */
function fleeDeadline(startedAt: number): Promise<'timeout'> {
  return new Promise<'timeout'>((resolve) => {
    const left = Math.max(0, FLEE_DEADLINE_MS - (Date.now() - startedAt));
    const timer = setTimeout(() => resolve('timeout'), left);
    timer.unref?.();
  });
}

/**
 * flee 超时那一条受阻文案。全是读数:逃了多久、离出发点多远(离要求的还差多少)、
 * 当初那只现在多远、身边此刻还剩几只。
 *
 * 不写"逃不掉""换个法子"这类结论 —— 换不换招是她的决定(IO 回报三原则)。
 */
function fleeTimeoutText(
  bot: Bot,
  want: number,
  started: HostileRead,
  from: { x: number; y: number; z: number },
  startedAt: number,
): string {
  const at = bot.entity.position;
  const moved = Math.hypot(at.x - from.x, at.z - from.z);
  const secs = Math.round((Date.now() - startedAt) / 1000);
  const chaser = started.e.isValid === false || !started.e.position
    ? `当初那只${zhEntity(started.e.name ?? '它')}已经不在实体表里`
    : `当初那只${zhEntity(started.e.name ?? '它')}起手 ${Math.round(started.d)} 格、现在 `
      + `${Math.round(started.e.position.distanceTo(at))} 格`;
  const foes = hostilesAround(bot, at);
  const around = foes.length === 0
    ? '此刻 32 格内没有敌对生物了'
    : `此刻 32 格内还有 ${foes.length} 只:`
      + foes.slice(0, 3).map((f) => `${zhEntity(f.e.name ?? '它')} ${Math.round(f.d)} 格`).join('、')
      + (foes.length > 3 ? '……' : '');
  return `没拉开:逃了 ${secs} 秒,离出发那儿 ${Math.round(moved)} 格(这一单要的是 ${want} 格),`
    + `人在 ${cellText(feetOf(bot))};${chaser};${around}`;
}

/** Observe the synchronous transport boundary, after validation and deduplication. */
export interface ChatDispatchContext { taskId?: number; stepIndex?: number; callId?: string; voiceRequestId?: string }
export type ChatDispatch = (text: string, send: () => void, context?: ChatDispatchContext) => void;

export function sendChat(bot: Bot, text: string, dispatch?: ChatDispatch, context?: ChatDispatchContext): void {
  const error = chatInputError(text);
  if (error) throw new SkillBlocked(error);
  const result = sendDeduplicatedChat(bot, text, () => {
    if (dispatch) dispatch(text, () => bot.chat(text), context);
    else bot.chat(text);
  });
  if (!result.sent) throw new SkillNoop(`相同接收范围和内容已于 ${new Date(result.previousAt!).toISOString()} 发送；期间没有新的对方消息，本次未重复发送。去重窗口 ${result.windowMs} 毫秒，可由 chatDuplicateWindowMs 配置。`);
}

/** Check the dimension supplied by this connection, never assume vanilla heights.
 * Feet may stand on the upper face of the highest block. Near goals also
 * accept the adjacent cell. Flying and horizontal travel have no such limit. */
function gotoHeightIssue(bot: Bot, call: Extract<SkillCall, { skill: 'goto' }>, y: number): string | null {
  if (call.groundY || !Number.isSafeInteger(y)) return null;
  const game = bot.game as { minY?: number; height?: number; gameMode?: string } | undefined;
  const { minY, height } = game ?? {};
  if (typeof minY !== 'number' || !Number.isSafeInteger(minY)
    || typeof height !== 'number' || !Number.isSafeInteger(height) || height <= 0) return null;
  const top = minY + height, margin = call.exact ? 0 : 1;
  if (y + margin >= minY && y - margin <= top) return null;
  if (game?.gameMode === 'spectator' || flightState(bot).flying) return null;
  return `步行目标 Y=${y} 超出当前世界的落脚高度 ${minY}…${top}（含顶层方块上表面）。`
    + '请核对 [x,y,z] 的顺序与高度，只需水平接近时用 [x,z]。';
}

function gotoArrivalGoal(call: Extract<SkillCall, { skill: 'goto' }>, target: Cell): InstanceType<typeof goals.Goal> {
  return call.groundY
    ? levelTravelGoal(target.x, target.z)
    : call.exact ? new goals.GoalBlock(target.x, target.y, target.z)
      : new goals.GoalNear(target.x, target.y, target.z, call.within ?? 1);
}

function gotoArrivalNote(call: Extract<SkillCall, { skill: 'goto' }>, target: Cell, actual: Cell): string {
  if (call.groundY) return ';本次只满足水平接近条件，高度未作为到达条件';
  if (call.exact) return ';已满足精确落脚格到达条件';
  if (call.within && call.within > 1) {
    return `;已到目标 ${cellText(target)} 的 ${call.within} 格范围；仅确认距离，交互和交付另看回执`;
  }
  return actual.x !== target.x || actual.y !== target.y || actual.z !== target.z
    ? `;本次满足目标 ${cellText(target)} 的 1 格邻域条件，未精确站上目标格；精确站位用 exact:true` : '';
}

export async function runSkill(bot: Bot, call: SkillCall, ctx: SkillContext, chatDispatch?: ChatDispatch,
  inventoryCommand?: import('./command-inventory-arrival.ts').InventoryCommandDispatch): Promise<string> {
  const bodyBlocked = nativeBodyBlockedReason(bot, call.skill);
  if (bodyBlocked) throw new SkillBlocked(bodyBlocked);
  // A dispatched travel can change worlds within one task. Freeze each operation, not the whole task.
  if (ctx.getChests) ctx = { ...ctx, chests: ctx.getChests() };
  // An unresolved click is a protocol transaction barrier, independent of item
  // dependencies. Observing, walking and speaking remain available; the lower
  // click guard also covers inventory changes initiated by background actions.
  let inventoryMutation = false;
  switch (call.skill) {
    case 'craft': case 'take': case 'stow': case 'compact': case 'organize': case 'toss':
    case 'equip': case 'eat': case 'smelt': case 'brew': case 'enchant':
    case 'anvil': case 'grindstone': case 'harvest': case 'book':
      inventoryMutation = true;
      break;
    case 'use':
      inventoryMutation = call.index !== undefined || call.item !== undefined;
      break;
  }
  if (inventoryMutation) {
    try { assertInventoryClicksReady(bot); }
    catch (err) {
      if (!isInventoryClickError(err)) throw err;
      throw new SkillBlocked((err as Error).message, [], err instanceof InventoryClickSyncError ? err.source : 'local', 'inventory-click-sync');
    }
  }
  switch (call.skill) {
    case 'goto': {
      const currentWorld = worldDimensionOf(bot);
      if (call.dimension
        && currentWorld !== normalizeDimension(call.dimension)) {
        throw new SkillBlocked(
          `这处坐标属于 ${zhDimension(call.dimension)}（${normalizeDimension(call.dimension)}）,我当前在 ${currentWorld};`
          + '不同世界/维度坐标不通用，先穿门或传送切世界，不能把两边坐标直接拿来算路',
        );
      }
      const resolved = resolveAt(bot, call.at);
      const heightIssue = gotoHeightIssue(bot, call, resolved.y);
      if (heightIssue) throw new SkillBlocked(heightIssue, [], 'local', 'target-not-ready');
      // Horizontal goals have no destination height. The current feet Y is only
      // a diagnostic reference; unloaded destination columns do not prevent travel.
      const target = call.groundY ? { ...resolved, y: feetOf(bot).y } : resolved;
      const portalKind = !call.groundY ? blockAtCell(bot, target)?.name : undefined;
      const portalNote = portalKind && PORTAL_BLOCKS.has(portalKind) && observedBlock(bot, target)
        ? `目标格实读为${zhName(portalKind)}；goto 只负责普通走路并避开传送面，不证明穿门。`
          + `需要穿过时使用 {"skill":"transit","at":[${target.x},${target.y},${target.z}]}，以实际维度或折跃落点变化验收；无需用定时前进替代。`
        : null;
      // Exact portal cells are excluded from walking. Put the alternative in
      // the step reason (also delivered by compact clients), never auto-cross.
      if (portalNote && call.exact && !call.dryRun) throw new SkillBlocked(portalNote, [], 'local', 'target-not-ready');
      const finalGoal = gotoArrivalGoal(call, target);
      const diagnoseCentre = !call.groundY && !call.exact && !call.within;
      // An area goal never requires occupying the centre. In a multi-action
      // batch a previous step may already have reached it before this dispatch.
      if (call.within && !call.dryRun && travelGoalReached(bot, finalGoal)) {
        const here = feetOf(bot);
        return `当前位置 ${cellText(here)}${gotoArrivalNote(call, target, here)}；本步未移动`;
      }
      const waterLegFor = (at: Cell, goal: InstanceType<typeof goals.Goal>) => {
        if (!bodyInWater(bot) || bot.physicsEnabled !== true || flightState(bot).flying) return null;
        const movement = movementReadout(bot);
        if (movement.vehicleAttached) return null;
        // A directed surface journey can choose a boat and expose regular
        // surface checkpoints. A nearby bank must not divert that journey.
        const me = bot.entity.position;
        if (movement.headWet !== true && Math.hypot(me.x-at.x,me.z-at.z)>32) return null;
        const waterTarget = !(goal instanceof goals.GoalNearXZ) && WATER_BLOCKS.has(blockAtCell(bot, at)?.name ?? '');
        if (waterTarget && travelGoalReached(bot, goal)) return null;
        return { at: [at.x, at.y, at.z] as [number, number, number], seekBank: !waterTarget, submerged: movement.headWet === true };
      };
      const planWaterLeg = async (water:NonNullable<ReturnType<typeof waterLegFor>>) => {
        if (water.seekBank && !water.submerged && !ctx.escape?.active && !sneakDeparture(bot) && !floatingBoatUnderfoot(bot)) {
          // A cheap breathable exit towards the destination wins over
          // climbing the ledge we just left. Never forbid a rescue exit.
          const forward = await planSwim(bot,water.at,undefined,ctx.aborted,{seekBank:true,forwardBank:true});
          checkAbort(ctx);
          if (forward.complete) return {plan:forward, forwardBank:true};
        }
        return {plan:await planSwim(bot,water.at,undefined,ctx.aborted,water), forwardBank:false};
      };
      const dryBankFallback = (at: Cell, goal: InstanceType<typeof goals.Goal>, plan: Awaited<ReturnType<typeof planSwim>>) =>
        !(goal instanceof goals.GoalNearXZ) && !plan.complete
        && (plan.reason === 'oxygen_unknown' || plan.reason === 'low_oxygen' || plan.reason === 'no_route')
        && (ctx.policy?.get().emergencyDrown === 'off'
          || bot.entity.position.distanceTo(new Vec3(at.x + 0.5, at.y, at.z + 0.5)) <= 8)
        && loadedDryBankCell(bot, at);
      const dryBankGoal = (at: Cell) => new goals.GoalBlock(at.x, at.y, at.z);
      const probe = async (at: Cell, goal?: InstanceType<typeof goals.Goal>, profiles?: readonly RouteProbe['profile'][]) => {
        const selected: readonly RouteProbe['profile'][] | undefined = call.walkOnly ? ['walk'] : profiles;
        const callProbe = async () => ctx.probeRoutesAsync
          ? await ctx.probeRoutesAsync(at, goal, selected, ctx.aborted)
          : ctx.probeRoutes?.(at, goal, selected) ?? null;
        const worldBefore = readWorldIdentity(bot);
        const posBefore = bot.entity.position.clone();
        let rows: RouteProbe[] | null;
        try {
          rows = await callProbe();
        } catch (err) {
          if (!(err instanceof SkillBlocked) || err.code !== 'navigation-location-changed' || !ctx.probeRoutesAsync) {
            throw err;
          }
          await sleep(80);
          checkAbort(ctx);
          const worldAfter = readWorldIdentity(bot);
          const posAfter = bot.entity?.position;
          const sameWorld = (!bot._client?.state || bot._client.state === 'play')
            && Boolean(posAfter)
            && worldAfter.key === worldBefore.key
            && worldAfter.revision === worldBefore.revision
            && worldAfter.dimensionType === worldBefore.dimensionType
            && posAfter.distanceTo(posBefore) <= 6;
          if (!sameWorld) throw err;
          rows = await callProbe();
        }
        checkAbort(ctx);
        return rows && selected ? rows.filter(row => selected.includes(row.profile)) : rows;
      };
      if (call.dryRun) {
        const water = waterLegFor(target, finalGoal);
        if (water) {
          const {plan} = await planWaterLeg(water);
          checkAbort(ctx);
          if (water.submerged && dryBankFallback(target, finalGoal, plan)) {
            const probes = await probe(target, dryBankGoal(target), ['walk']);
            if (!probes?.length) throw new SkillBlocked('沿现有通路登岸的探路器不可用');
            return renderRouteMenu(probes, target, {
              startDist: bot.entity.position.distanceTo(new Vec3(target.x + 0.5, target.y, target.z + 0.5)),
              diag: null,
            });
          }
          if (plan.complete || water.submerged) {
            return JSON.stringify({ ...plan, scope: water.seekBank ? 'water_to_bank_only' : 'swim_to_target',
              note: water.seekBank ? '仅试算出水段；站稳后另算到原目标的陆路' : '仅试算到水中目标；执行以实际坐标为准' });
          }
        }
        const probes = await probe(target, finalGoal);
        if (!probes || probes.length === 0) throw new SkillBlocked('探路器不可用(没连上服务器)');
        const me = bot.entity.position;
        const startDist = call.groundY
          ? Math.hypot(me.x - target.x, me.z - target.z)
          : Math.hypot(me.x - target.x, me.y - target.y, me.z - target.z);
        const waterNote = underwaterRouteNote(bot, target, finalGoal);
        return [portalNote, waterNote, renderRouteMenu(probes, target, {
          startDist, diag: call.groundY || call.within || waterNote ? null : ctx.probeTarget?.(target, call.exact ? {exact:true} : undefined) ?? null,
        })].filter(Boolean).join('\n');
      }
      if (!call.dryRun && !call.walkOnly && !flightState(bot).flying) {
        const embark = assessShoreEmbarkation(bot, target);
        if (shouldBlockShoreEmbarkation(embark)) {
          throw new SkillBlocked(embark.message, [], 'local', 'shore-boat-prep-required');
        }
      }
      const releasePosture = withMovementPosture(bot, call.posture);
      try {
      const startedAt = Date.now();
      let sceneTarget = target;
      const departure = bot.entity.position.clone();
      let note: string | null = null;
      let waterNote: string | null = null;
      let configuredLegs = 0;
      let dryBankPathAttempted = false;
      let triedSurfaceExit = false;
      let sceneProbes: RouteProbe[] | null = null;
      let detourBudget = 3;
      let recoveredLoop = false;
      const runLeg = async (at: Cell, goal: InstanceType<typeof goals.Goal>, diagnoseTarget = false,
        correction?: TravelLoopBlocked): Promise<void> => {
        sceneProbes = null;
        if (!ctx.escape?.active && !flightState(bot).flying) {
          const blocked = ctx.blockOpenWaterTravel?.(at);
          if (blocked) throw new SkillBlocked(blocked, [], 'local', 'water-open-sea-no-boat');
        }
        let justLeftWaterAt: SkillContext['justLeftWaterAt'];
        const water = waterLegFor(at, goal);
        if (water) {
          // This substep never excavates or places. An actual bank landing
          // is a checkpoint; the requested destination remains the goal.
          const priorWorld=readWorldIdentity(bot);
          const {plan,forwardBank} = await planWaterLeg(water);
          checkAbort(ctx);
          const afterPlan=readWorldIdentity(bot);
          if (priorWorld.key!==afterPlan.key || priorWorld.revision!==afterPlan.revision) {
            throw new SkillBlocked('出水试算时所在世界改变，按当前位置重算', [], 'server', 'navigation-location-changed');
          }
          if (water.submerged && dryBankFallback(at, goal, plan)) {
            // Native pathfinder may resolve a proximity goal while still in
            // water. Target the confirmed dry cell and check live footing.
            const bank = dryBankGoal(at);
            dryBankPathAttempted = true;
            const release = walkOnlyPath(bot);
            try {
              await gotoGoalOnce(bot, bank, ctx, 8_000);
              if (!await stableDryFooting(bot, ctx) || !travelGoalReached(bot, bank)) {
                throw new SkillBlocked(`寻路停止在 ${cellText(feetOf(bot))}，未确认在 ${cellText(at)} 干地站稳`);
              }
            } finally {
              release();
            }
            waterNote = `沿现有通路登岸，在 ${cellText(at)} 站稳`;
            return;
          }
          if (plan.complete || water.submerged) {
            const swimWorld = readWorldIdentity(bot);
            try {
              await skillSwim(bot, { ...water, forwardBank, maxDurationMs: water.seekBank ? 18_000 : 45_000 }, ctx, plan);
            } catch (error) {
              if (!water.seekBank || !(error instanceof SkillBlocked)
                || (error.code !== 'control-left-water' && error.code !== 'swim-left-water')) throw error;
              if (!await stableDryFooting(bot, ctx)) throw error;
              const landed = readWorldIdentity(bot);
              if (landed.key !== swimWorld.key || landed.revision !== swimWorld.revision) {
                throw new SkillBlocked('出水时所在世界改变，须按新位置重新选择路线', [], 'server', 'navigation-location-changed');
              }
              // Passing onto a dry bank can happen before the planned shoreline
              // node. Preserve the parent goto and analyze walking from live footing.
              ctx.diag?.write({ lane: 'path', event: 'goto-landed-before-bank', taskId: ctx.taskId,
                msg: '已核实提前登岸，保留原目的地继续走陆路', data: { from: feetOf(bot), target: at } });
            }
            const actual = feetOf(bot);
            if (water.seekBank) justLeftWaterAt = plan.from;
            waterNote = water.seekBank ? `先从水里游到 ${cellText(actual)} 并站稳` : `水路推进至 ${cellText(actual)}`;
            if (travelGoalReached(bot, goal)) return;
            if (!water.seekBank) throw new SkillBlocked(`已游至 ${cellText(actual)}，尚未满足原目标的落脚条件`);
            await ctx.checkpoint?.(async () => { await settleOnGround(bot, ctx, 1_500); });
            checkAbort(ctx);
          }
        }
        const movements = bot.pathfinder?.movements;
        const permitsTerrain = movements?.canDig === true || (movements?.scafoldingBlocks?.length ?? 0) > 0;
        if (goal instanceof goals.GoalBlock && !flightState(bot).flying) {
          const diag = ctx.probeTarget?.(at, { exact: true });
          if (diag?.kind === 'occupied') {
            const block = blockAtCell(bot, diag.at);
            if (call.walkOnly || movements?.canDig === false
              || (block?.name === diag.block && (block.diggable === false || movements?.blocksCantBreak?.has(block.type)))) {
              throw new SkillBlocked(diagText(diag) ?? '精确落脚格被占用', [], 'local', 'noStand');
            }
          }
        }
        const stalled=ctx.escape?.active?null:stalledDeparture(bot,at);
        if (stalled) throw new SkillBlocked(stalled, [], 'local','control-no-progress');
        let walkProbes = correction ? null : await probe(at, goal, ['walk']);
        // A straight-line intermediate column is not a mandatory destination.
        // Prefer a verified forward branch over a long backtrack across floors.
        const from = bot.entity.position.clone();
        const distance = Math.hypot(at.x-from.x,at.z-from.z);
        const planned = walkProbes?.[0]?.steps ?? 0;
        let diverted = false;
        if (at !== target && detourBudget > 0 && distance >= 18 && (correction || planned >= distance*2.5)
            && !ctx.escape?.active && !flightState(bot).flying && !bodyInWater(bot) && bot.entity.onGround) {
          detourBudget--;
          for (const via of forwardDetours(from,at)) {
            if (ctx.blockOpenWaterTravel?.(via) || shouldBlockShoreEmbarkation(assessShoreEmbarkation(bot,via))) continue;
            const next = levelTravelGoal(via.x,via.z);
            const rows = await probe(via,next,['walk']);
            const route = rows?.[0];
            if (!route || route.status !== 'complete' || route.breaks !== 0 || route.place !== 0 ||
                !(route.steps > 0 && route.steps <= distance*1.5)) continue;
            ctx.diag?.write({lane:'path',event:'goto-forward-detour',taskId:ctx.taskId,
              msg:'只换中途航点，沿已试算的现有通路继续',data:{at,via,planned,steps:route.steps,loop:!!correction}});
            at = sceneTarget = via;
            goal = next;
            walkProbes = rows;
            diverted = true;
            break;
          }
        }
        if (correction && !diverted) throw correction;
        sceneProbes = walkProbes;
        const preference = preferExistingRoute(walkProbes);
        let evidence: string = preference.evidence;
        let walk = call.walkOnly === true || !permitsTerrain || preference.walkOnly;
        let fallbackUsed = false;
        let walkControlStalled = false;
        let lastWalkError: SkillBlocked | undefined;
        let stagingTried = false;
        let failedWalk: { signature: string; error: SkillBlocked } | undefined;
        let configuredProbes: RouteProbe[] | null | undefined;
        const readConfigured = async () => {
          if (configuredProbes !== undefined) return configuredProbes;
          const earlierWalk = !fallbackUsed && walkProbes?.length ? walkProbes : null;
          const alternatives = await probe(at, goal, earlierWalk ? ['style', 'dig'] : undefined);
          configuredProbes = earlierWalk ? [...(alternatives ?? []), ...earlierWalk] : alternatives;
          sceneProbes = configuredProbes;
          return configuredProbes;
        };
        for (;;) {
          checkAbort(ctx);
          let probes = walk ? walkProbes : await readConfigured();
          const freshPreference = !walk ? preferExistingRoute(probes) : null;
          if (freshPreference?.evidence === 'complete' || freshPreference?.evidence === 'partial') {
            const nextWalk = probes?.find(probe => probe.profile === 'walk');
            if ((failedWalk && nextWalk?.routeSignature === failedWalk.signature)
              || (walkControlStalled && (!failedWalk || !nextWalk?.routeSignature || nextWalk.routeSignature === failedWalk.signature))) {
              const configured = probes?.find(probe => (probe.profile === 'style' || probe.profile === 'dig')
                && probe.status === 'complete' && Boolean(probe.routeSignature)
                && (!failedWalk || probe.routeSignature !== failedWalk.signature));
              if (!configured) {
                throw failedWalk?.error ?? lastWalkError!;
              }
            } else {
              walk = true; walkProbes = nextWalk ? [nextWalk] : null; probes = walkProbes;
              evidence = 'existing-route-refreshed';
            }
          }
          if (!walk) configuredLegs += 1;
          const planning = { ...ctx, probeRoutes: () => probes };
          try {
            note = routeNote(bot, planning, at, diagnoseTarget ? undefined : goal);
          } catch (error) {
            // The preferred walking probe can time out at a landing which needs
            // digging/support. Its static rejection must not hide a complete
            // route under the caller's already configured movement abilities.
            // An incomplete search alone still never grants a terrain fallback.
            if (!walk || fallbackUsed || call.walkOnly || !permitsTerrain || !(error instanceof SkillBlocked)
              || error.code === 'navigation-location-changed') throw error;
            const configured = await readConfigured();
            if (!configured?.some(p => p.profile === 'style' && p.status === 'complete')) throw error;
            checkAbort(ctx);
            walk = false;
            fallbackUsed = true;
            evidence = 'configured-route-proven';
            continue;
          }
          ctx.diag?.write({ lane: 'path', event: 'route-choice', taskId: ctx.taskId,
            msg: walk ? '本段优先走现有通路，不挖掘或垫脚'
              : evidence === 'configured-route-proven' ? '步行落脚预检受阻，但已配置能力下有完整路线，按该能力继续'
                : '本段现有通路搜索无路，按已配置移动能力继续',
            data: { target: at, strategy: walk ? 'existing' : 'configured', evidence,
              walkStatus: walkProbes?.[0]?.status ?? null, walkSteps: walkProbes?.[0]?.steps ?? null,
              permitsTerrain, strictWalkOnly: call.walkOnly === true } });
          const release = walk ? walkOnlyPath(bot) : undefined;
          try {
            if(stalledPathBudget(bot,ctx.taskId,false)>=2)throw new SkillBlocked(
              sneakEdgeHint(bot) +
              '当前起点已两次有路线但未发出移动键，已停止这段重复规划。保留目标，改从可见开口或安全侧路接近。',[], 'local','control-no-progress');
            const tentative = walk && at!==target && !recoveredLoop && !diverted && detourBudget>0 &&
              (walkProbes?.[0]?.status==='partial' || walkProbes?.[0]?.status==='timeout');
            const travelContext = justLeftWaterAt ? { ...ctx, justLeftWaterAt } : ctx;
            await gotoGoal(bot, goal, travelContext,undefined,tentative?'unconfirmed-waypoint':true);
            return;
          } catch (error) {
            if (error instanceof TravelLoopBlocked || diverted ||
                (error instanceof SkillBlocked && error.code === 'storage-approach-only')) throw error;
            if (error instanceof SkillBlocked && error.code === 'control-no-progress' && !flightState(bot).flying) {
              if (bodyInWater(bot) && !ctx.escape?.active && bot.physicsEnabled === true && !sneakDeparture(bot)
                && !movementReadout(bot).vehicleAttached && !floatingBoatUnderfoot(bot)
                && (goal instanceof goals.GoalNearXZ || !WATER_BLOCKS.has(blockAtCell(bot,at)?.name ?? ''))) {
                if (triedSurfaceExit || movementReadout(bot).headWet !== false) throw error;
                triedSurfaceExit = true;
                const direction = [at.x,at.y,at.z] as [number,number,number];
                const route = {at:direction,seekBank:true,forwardBank:true,maxDurationMs:5_000};
                const initial = readWorldIdentity(bot);
                const checkWaterScope = () => {
                  checkAbort(ctx);
                  const world = readWorldIdentity(bot);
                  if (initial.key !== world.key || initial.revision !== world.revision) {
                    throw new SkillBlocked('出水时所在世界改变，须按新位置重新选择路线', [], 'server', 'navigation-location-changed');
                  }
                };
                const plan = await planSwim(bot,direction,undefined,ctx.aborted,route);
                checkWaterScope();
                if (!plan.complete) throw error;
                const p = bot.entity.position;
                if (Math.hypot(p.x-plan.from.x,p.y-plan.from.y,p.z-plan.from.z) > .75) {
                  throw new SkillBlocked('出水计划的起点已变化，按实际位置重算', [], 'server', 'navigation-location-changed');
                }
                try {
                  await skillSwim(bot,route,ctx,plan);
                } catch (exit) {
                  if (!(exit instanceof SkillBlocked) || !['control-left-water','swim-left-water'].includes(exit.code ?? '')
                    || !await stableDryFooting(bot,ctx)) throw exit;
                }
                checkWaterScope();
                const actual = feetOf(bot);
                justLeftWaterAt = plan.from;
                waterNote = `在 ${cellText(actual)} 出水站稳，继续原路线`;
                ctx.diag?.write({lane:'path',event:'goto-forward-bank',taskId:ctx.taskId,
                  msg:waterNote,data:{from:plan.from,bank:actual,target:at}});
                if (travelGoalReached(bot,goal)) return;
                configuredProbes = undefined;
                walkProbes = await probe(at,goal,['walk']);
                sceneProbes = walkProbes;
                continue;
              }
              const fails = recordLocalStall(bot, at);
              if(stalledPathBudget(bot,ctx.taskId,false)>=2)throw error;
              if (!stagingTried && fails === 1) {
                stagingTried = true;
                if (await tryAlternateEntryStaging(bot, at, ctx)) {
                  if(travelGoalReached(bot,goal))return;
                  configuredProbes = undefined;
                  walkProbes = await probe(at, goal, ['walk']);
                  sceneProbes = walkProbes;
                  continue;
                }
              }
            }
            if (!walk || fallbackUsed || call.walkOnly || !permitsTerrain || !(error instanceof SkillBlocked)
              || error.code === 'navigation-location-changed') throw error;
            const noPathError = error.code === 'pathfinder-no-path';
            const controlStallError = error.code === 'control-no-progress';
            if (controlStallError) {
              walkControlStalled = true;
              lastWalkError = error;
            }
            // The native walking attempt can move the body or change the scene.
            // Never reuse the pre-departure route to authorize terrain changes.
            configuredProbes = await probe(at, goal);
            sceneProbes = configuredProbes;
            const walkSig = walkProbes?.[0]?.routeSignature;
            const provenTerrain = !noPathError
              && (configuredProbes?.some(p => (p.profile === 'style' || p.profile === 'dig')
                && p.status === 'complete'
                && (!controlStallError || (Boolean(p.routeSignature) && p.routeSignature !== walkSig))) ?? false);
            if (!noPathError && !provenTerrain) throw error;
            checkAbort(ctx);
            if (walkSig) failedWalk = { signature: walkSig, error };
            walk = false;
            fallbackUsed = true;
            evidence = noPathError ? 'execution-no-path' : 'configured-route-proven';
          } finally { release?.(); }
        }
      };
      try {
        let legs = 0;
        const runDirectionalLegs = async (legBlocks: number, directBlocks: number): Promise<void> => {
          for (;;) {
            if (!call.walkOnly && !flightState(bot).flying) {
              const embark = assessShoreEmbarkation(bot, target);
              if (shouldBlockShoreEmbarkation(embark)) {
                throw new SkillBlocked(embark.message, [], 'local', 'shore-boat-prep-required');
              }
            }
            const from = { x: bot.entity.position.x, y: bot.entity.position.y, z: bot.entity.position.z };
            const leg = nextLongTravelLeg(from, target, legBlocks, directBlocks);
            if (!leg) break;
            if (++legs > 96) throw new SkillBlocked('长途分段超过 96 段仍未到目标附近，停止这条路线');
            sceneTarget = { x: leg.x, y: Math.floor(from.y), z: leg.z };
            try {
              await runLeg(sceneTarget, levelTravelGoal(leg.x, leg.z));
            } catch (error) {
              if (!(error instanceof TravelLoopBlocked) || recoveredLoop || ctx.escape?.active) throw error;
              checkAbort(ctx);
              recoveredLoop = true;
              const retry = nextLongTravelLeg(bot.entity.position,target,legBlocks,directBlocks);
              if (!retry) break;
              sceneTarget = {x:retry.x,y:feetOf(bot).y,z:retry.z};
              await runLeg(sceneTarget,levelTravelGoal(retry.x,retry.z),false,error);
            }
            const moved = Math.hypot(bot.entity.position.x - from.x, bot.entity.position.z - from.z);
            if (moved < 4) throw new SkillBlocked('长途这一段没有足够位移，停止原路线');
            // A leg can settle before navigateWithCheckpoints polls pending work.
            // Offer that completed boundary without reviving the released path.
            await ctx.checkpoint?.(async() => {if(!surfacePauseReady(bot))await settleOnGround(bot, ctx, 1_500);});
            checkAbort(ctx);
          }
        };
        await runDirectionalLegs(48, 96);
        sceneTarget = target;
        try {
          await runLeg(target, finalGoal, diagnoseCentre);
        } catch (err) {
          const from = { x: bot.entity.position.x, z: bot.entity.position.z };
          const rem = Math.hypot(target.x - from.x, target.z - from.z);
          // Native relocation invalidates this original request, not just its current leg.
          if (!(err instanceof SkillBlocked) || err.code === 'navigation-location-changed'
            || err.code === 'water-open-sea-no-boat' || dryBankPathAttempted
            || !Number.isFinite(rem) || rem <= 28) throw err;
          checkAbort(ctx);
          await runDirectionalLegs(24, 28);
          sceneTarget = target;
          await runLeg(target, finalGoal, diagnoseCentre);
        }
      } catch (err) {
        if (err instanceof SkillBlocked && (err.code === 'navigation-location-changed'
          || err.code === 'storage-approach-only' || err.code === 'shore-boat-prep-required' || err.code === 'water-open-sea-no-boat')) throw err;
        if (sceneTarget !== target) {
          ctx.recordObservation?.({kind:'navigation-leg', destinationChecked:false,
            waypoint:[sceneTarget.x, sceneTarget.y, sceneTarget.z]});
        }
        // 长途失败只试算当前短段，避免再次用远处终点耗尽寻路预算。
        throw withRouteScene(
          bot, { ...ctx, probeRoutes: () => sceneProbes }, err, sceneTarget,
          [...digBackoffScene(ctx, startedAt), ...(portalNote ? [portalNote] : []), ...(note ? [note] : []),
            ...(waterNote ? [waterNote] : []),
            ...(sceneTarget !== target ? [
              `长途最终目标 ${cellText(target)}，这一段先去 ${cellText(sceneTarget)}`,
              "本次受阻发生在途中，尚未核实最终目标的落脚条件",
            ] : [])],
          sceneTarget !== target ? levelTravelGoal(sceneTarget.x, sceneTarget.z)
            : diagnoseCentre ? undefined : finalGoal,
          call,
          // Account for stationary terminal failures, never intermediate probes.
          bot.entity.position.distanceTo(departure)<.35
            && !flightState(bot).flying,
        );
      }
      const water = headInWater(bot) || bodyInWater(bot);
      const actual = feetOf(bot);
      const arrival = gotoArrivalNote(call, target, actual);
      const footing = water ? ';仍在水中，未确认登岸' : '';
      const route = configuredLegs === 0 ? ';沿现有通路到达，未挖掘或垫脚'
        : ';部分路段根据完整路线试算或现有通路失败，按配置允许的挖掘/垫脚能力继续；不代表这些动作实际发生';
      return `到了 ${cellText(actual)}${arrival}${footing}${route}${waterNote ? `；${waterNote}` : ''}${note ? `。\n${note}` : ''}${portalNote ? `。\n${portalNote}` : ''}`;
      } finally {
        releasePosture();
      }
    }
    case 'swim': {
      if(call.dimension && worldDimensionOf(bot)!==normalizeDimension(call.dimension))throw new SkillBlocked('swim 维度或世界不符，先穿门或传送切世界再重新观察');
      const at=resolveAt(bot,call.at);
      return skillSwim(bot,{...call,at:[at.x,at.y,at.z]},ctx);
    }
    case 'transit': {
      const endTransition = ctx.beginDimensionTransition?.();
      try { return await skillTransit(bot, call, ctx); }
      finally { endTransition?.(); }
    }
    case 'find': return skillFind(bot, call.target, call.direction, call.distance, ctx, call.until);
    case 'goto_player': {
      if (!isKnownTarget(bot, call.name)) throw new SkillBlocked(`${call.name} 不在线`);
      const e = findEntity(bot, call.name, 128);
      if (!e) throw new SkillBlocked(`${call.name} 在线但不在附近 128 格内`);
      const releasePosture = withMovementPosture(bot, call.posture);
      try {
        await gotoGoal(bot, new goals.GoalFollow(e, 2), ctx);
      } finally {
        releasePosture();
      }
      return `到 ${call.name} 身边了`;
    }
    case 'follow': {
      if (!isKnownTarget(bot, call.name)) throw new SkillBlocked(`${call.name} 不在线`);
      const e = findEntity(bot, call.name, 128);
      if (!e) throw new SkillBlocked(`${call.name} 在线但不在附近 128 格内`);
      const goal = new goals.GoalFollow(e, 3);
      installNavigationBoundaryGuard(bot, ctx.diag);
      const boundarySequence = navigationBoundaryFailureOf(bot)?.sequence ?? 0;
      const releasePosture = withMovementPosture(bot, call.posture);
      const releaseWalkOnly = walkOnlyPath(bot);
      setOwnedGoal(bot, goal, 'task', `跟着 ${call.name}`, { dynamic: true, diag: ctx.diag });
      try {
        // 战斗会挂起本步并原样续做。旧实例醒来时不能撤掉新持有者的目标。
        while (!ctx.aborted() && e.isValid) {
          await sleep(100);
          checkAbort(ctx);
          const boundary = navigationBoundaryFailureOf(bot);
          if (boundary && boundary.sequence > boundarySequence && boundary.goal === goal) {
            throw new SkillBlocked(boundary.reason, [], 'local', 'navigation-location-changed');
          }
          if (!e.isValid) break;
          let stopped = false;
          await ctx.checkpoint?.(async () => {
            const owner = goalOwnerOf(bot);
            if (owner?.kind !== 'task' || owner.goal !== goal || bot.pathfinder.goal !== goal) {
              throw new Aborted('跟随目标已由其他动作接管');
            }
            dropGoal(bot, 'task', '安全检查点暂停跟随', ctx.diag);
            stopped = true;
            await settleOnGround(bot, ctx, 1_500);
          });
          if (stopped) {
            checkAbort(ctx); // Successful yields unwind this instance before another task starts.
            if (bot.pathfinder.goal || goalOwnerKind(bot)) throw new Aborted('检查点收尾期间跟随已被接管');
            // A changed safety condition can defer the handoff after its path was stopped.
            if (e.isValid) setOwnedGoal(bot, goal, 'task', `继续跟着 ${call.name}`, { dynamic: true, diag: ctx.diag });
          }
        }
      } finally {
        if (goalOwnerOf(bot)?.goal === goal) dropGoal(bot, 'task', '跟随结束', ctx.diag);
        releaseWalkOnly();
        releasePosture();
      }
      checkAbort(ctx);
      // Losing a tracked entity says nothing about arrival or the party's
      // intent. In particular, do not run steps that depend on a rendezvous.
      if (!e.isValid) throw new SkillBlocked(
        call.name+' 已离开追踪范围，跟随中断，未核实会合。先核对同伴的当前位置或联系对方，勿按旧地标推测去向。',
        [], 'local', 'target-not-visible');
      throw new Aborted(ctx.abortedBy?.() ?? null);
    }
    case 'flee': {
      if (isAnyBoatEntityName(vehicleOf(bot)?.name)) {
        throw new SkillBlocked('仍在船上。水中脱险用 ride.to 朝开阔水面划离；有干岸才下船后步行脱险。');
      }
      const me = bot.entity.position;
      const nearest = nearestHostileTo(bot, me);
      if (!nearest) throw new SkillNoop('附近 32 格内没有敌对生物,不用逃');
      if (nearest.d > FLEE_THREAT_RADIUS) {
        throw new SkillNoop(`最近敌对生物(${zhEntity(nearest.e.name ?? '')})已在 ${Math.round(nearest.d)} 格外，暂无近身威胁，无需盲目逃跑`);
      }
      ctx.escape.active = true;
      const from = { x: me.x, y: me.y, z: me.z };
      const startedAt = Date.now();
      const away = me.minus(nearest.e.position);
      const flat = Math.hypot(away.x, away.z) || 1;
      const ux = away.x / flat;
      const uz = away.z / flat;
      const candidates: Array<{ x: number; z: number }> = [0, Math.PI / 4, -Math.PI / 4, Math.PI / 2, -Math.PI / 2]
        .map((angle) => {
          const cos = Math.cos(angle);
          const sin = Math.sin(angle);
          return {
            x: Math.round(me.x + (ux * cos - uz * sin) * call.distance),
            z: Math.round(me.z + (ux * sin + uz * cos) * call.distance),
          };
        });
      if (call.distance > 12) {
        const half = Math.max(10, Math.round(call.distance * 0.5));
        candidates.push({ x: Math.round(me.x + ux * half), z: Math.round(me.z + uz * half) });
      }
      // 脱险只沿现有通路移动。边跑边挖/搭会在保护区反复预检，
      // 还会让寻路器停在原地换工具，正好耽误逃命。
      const releasePosture = withMovementPosture(bot, call.posture);
      const releaseWalkOnly = walkOnlyPath(bot);
      let lastGoal = levelTravelGoal(candidates[0]!.x, candidates[0]!.z);
      let lastTarget = candidates[0]!;
      try {
        let escaped = false;
        let lastErr: unknown = null;
        for (const cand of candidates) {
          if (ctx.aborted()) throw new Aborted(ctx.abortedBy?.() ?? null);
          lastTarget = cand;
          lastGoal = levelTravelGoal(cand.x, cand.z);
          // 这一步自己的时限(见 FLEE_DEADLINE_MS):到点撤目标、按事实收工,
          // 不熬满 gotoGoal 借来的两分钟。迟到的 gotoGoal 拒绝单独接住,
          // 不让它在超时胜出之后变成未捕获拒绝。
          let routeError: unknown = null;
          const travel = gotoGoal(bot, lastGoal, call.distance > 24
            ? { ...ctx, escapeClear: escapeClearProbe(bot, from) } : ctx)
            .then(() => 'arrived' as const)
            .catch((err: unknown) => {
              routeError = err;
              return 'error' as const;
            });
          const outcome = await Promise.race([travel, fleeDeadline(startedAt)]);
          if (outcome === 'arrived') {
            escaped = true;
            break;
          }
          if (outcome === 'timeout') {
            dropGoal(bot, 'task', 'flee 到了自身时限', ctx.diag);
            throw new SkillBlocked(fleeTimeoutText(bot, call.distance, nearest, from, startedAt));
          }
          if (routeError instanceof Aborted) throw routeError;
          lastErr = routeError;
        }
        if (!escaped) {
          throw lastErr ?? new SkillBlocked('找不到可行逃离路线');
        }
      } catch (err) {
        // 试算与行军判同一个目标(见 levelTravelGoal):逃跑受阻的现场要说得出
        // 这条路到底能推进到哪儿
        throw withRouteScene(bot, ctx, err, { x: lastTarget.x, y: feetOf(bot).y, z: lastTarget.z }, [], lastGoal);
      } finally {
        releaseWalkOnly();
        releasePosture();
      }
      const at = bot.entity.position;
      const remaining = nearestHostileTo(bot, at);
      const result = remaining && remaining.d <= FLEE_THREAT_RADIUS
        ? `附近仍有${zhEntity(remaining.e.name ?? '敌对生物')}（${Math.round(remaining.d)} 格），未确认安全`
        : '周围18格暂未发现敌对生物';
      return `实际移动${Math.round(Math.hypot(at.x - from.x, at.z - from.z))}格，${result}，现在在 (${Math.round(at.x)}, ${Math.round(at.y)}, ${Math.round(at.z)})`;
    }
    case 'surface': {
      // 下界 y=127 是基岩顶,「露天」这件事不存在;不拦她耗满 8 秒跳键才发现
      if (dimensionOf(bot).includes('nether')) {
        throw new SkillBlocked('下界没有露天,这个技能在这儿用不了(顶上到 y=127 全是基岩)');
      }
      if (!headInWater(bot) && !bodyInWater(bot)) return skillSurfaceLand(bot, ctx);
      ctx.escape.active = true;
      // 换气与寻找落脚点分别裁决；循环重申 jump，避免被顶替任务迟到的 finally 清掉。
      const breathe = Date.now() + 8_000;
      while (headInWater(bot) && Date.now() < breathe && !ctx.aborted()) {
        bot.setControlState('jump', true);
        await sleep(200);
      }
      checkAbort(ctx);
      // 只有实际出水才能报告浮上水面；超时时保留 jump，交给随后的登岸寻路。
      const surfaced = !headInWater(bot);
      if (surfaced) bot.setControlState('jump', false);
      const head = surfaced
        ? '我浮上了水面'
        : `按着上浮 8 秒还没出水,人在 ${cellText(feetOf(bot))}(氧气 ${bot.oxygenLevel ?? 20}/20)`;
      // 跳键不许漏出这个技能:它会污染后续所有任务。松开推迟到登岸这一程走完为止,
      // 超时那条出口正靠它继续上浮。
      try {
        const lands = [...nearbyAirColumns(bot, 32, landSearchUp(bot))];
        if (!lands.length) {
          throw new SkillBlocked(`${head},但 32 格内没找到可站立的岸;只换到气,还没有脱离液体`);
        }
        try {
          // Geometry identifies candidates, not an attainable shore. One search
          // chooses among them; never spend a whole surface task on the first
          // dry cliff top while a reachable bank exists in another direction.
          await gotoGoal(bot, new goals.GoalCompositeAny(lands.map(land => new goals.GoalBlock(land.x, land.y, land.z))), ctx);
        } catch (err) {
          if (err instanceof Aborted) throw err;
          throw new SkillBlocked(`${head},但游不到看见的那处岸(${(err as Error).message});还没有脱离液体`);
        }
        // 到岸就松跳键:按着它人一着地下一 tick 又起跳,落脚永远读不到
        bot.setControlState('jump', false);
        if (!(await stableDryFooting(bot, ctx))) {
          throw new SkillBlocked(
            `${head};我游到了岸边但没有稳定站上干燥落脚格,还没有脱离液体;${surfaceStateText(bot)}`,
          );
        }
        const feet = feetOf(bot);
        const skyVisible = skyVisibleAt(bot, feet.x, feet.y + 2, feet.z);
        const state = surfaceStateText(bot);
        if (skyVisible === null) return `我脱离液体并站稳了,头顶柱未加载完,天空读数未知;${state}`;
        return skyVisible
          ? `我脱离液体并站稳了,这里能看见天空;${state}`
          : `我脱离液体并站稳了,这里仍有遮盖,没有回到露天;${state}`;
      } finally {
        bot.setControlState('jump', false);
      }
    }
    case 'look': return skillLook(bot, call, ctx);
    case 'follow_route': {
      if(!call.dryRun)dropGoal(bot,'task','模型指定的精确地面路线',ctx.diag);
      return followRoute(bot,call,ctx);
    }
    case 'cross_fire': {
      if(!call.dryRun)dropGoal(bot,'task','模型选择的短距离穿火路线',ctx.diag);
      return crossFire(bot,call,ctx);
    }
    case 'control': {
      dropGoal(bot, 'task', '短时直接控制', ctx.diag);
      return skillControl(bot, call, ctx);
    }
    case 'flight': {
      const at = resolveAt(bot, call.at);
      if (call.dryRun) return `飞行试算（未移动、未施法；仅核对当前已加载地形，执行时重验；timing.source为nominal时未校准运行调度，为runtime时使用近期实际控制周期；标称速度不保证耗时，排队、模型和截图等待另计；allowed只表示采样时是否已有飞行许可，false不表示几何试算失败，remainingMs/timeEnough为null表示未知）：${JSON.stringify(previewFlight(
        bot, { x: at.x + 0.5, y: at.y, z: at.z + 0.5 }, { land: call.land !== false },
      ))}`;
      return call.land === false
        ? flyToPosition(bot, { x: at.x + 0.5, y: at.y, z: at.z + 0.5 }, () => ctx.aborted())
        : flyToLanding(bot, at, () => ctx.aborted());
    }
    case 'land': return landFlight(bot, () => ctx.aborted());
    case 'collect':
      return withBlueprintGain(bot, ctx, () =>
        skillCollect(bot, call.block, call.count, ctx, call.buried === true, call.mature === true, call.tool));
    case 'harvest': return withBlueprintGain(bot, ctx, () => skillHarvest(bot, call, ctx));
    case 'fish': return skillFish(bot, call, ctx);
    case 'build':
      return 'blueprint' in call ? skillBuildBlueprint(bot, call, ctx) : skillBuild(bot, call, ctx);
    case 'excavate': return skillExcavate(bot, call, ctx);
    case 'level': return skillLevelSite(bot, call, ctx);
    case 'tunnel': return skillTunnel(bot, call, ctx);
    case 'probe': return skillProbe(bot, call, ctx);
    case 'observe': return spatialObservationText(bot, call);
    case 'cleanup': {
      if (call.tower) {
        if (!call.dryRun && flightState(bot).flying) throw new SkillBlocked('清理脚手架前先安全落地');
        return reclaimBambooTower(bot, ctx, call.tower, call.dryRun);
      }
      if (call.dryRun) return temporaryScaffoldReadout(bot, 12, ctx.scaffolds);
      if (flightState(bot).flying) throw new SkillBlocked('清理垫脚前先安全落地');
      const result = await reclaimPendingTemporaryScaffold(bot, ctx, {
        move: Boolean((bot as { pathfinder?: unknown }).pathfinder),
        stepOff: Boolean((bot as { pathfinder?: unknown }).pathfinder),
        includePersisted: true,
        allowUnderBlueprintSolid: true,
        allowBambooScaffolding: true,
        maxRadius: 40,
      });
      return result || temporaryScaffoldReadout(bot, 12, ctx.scaffolds);
    }
    case 'use': return skillUse(bot, call, ctx);
    case 'ride': return skillRide(bot, call, ctx);
    case 'anvil': return skillAnvil(bot, call, ctx);
    case 'book': return skillBook(bot, call, ctx);
    case 'grindstone': return skillGrindstone(bot, call, ctx);
    case 'craft': return skillCraft(bot, call, ctx);
    case 'smelt': return skillSmelt(bot, call.input, call.count, call.fuel, ctx, call.at);
    case 'brew': return skillBrew(bot, call, ctx);
    case 'enchant': return skillEnchant(bot, call, ctx);
    case 'eat': return surfacePause(bot,ctx,check=>{
      if (!mealStillNeeded(call)) throw new SkillNoop('检查点复核后不再需要这次自动进食，未使用物品');
      return skillEat(bot, call.item, check, call.confirm);
    });
    case 'attack': return skillAttack(bot, call.target, call.mode ?? 'auto', ctx, call.entityId, call.weapon, call.times, call.noRetreat);
    case 'equip': return skillEquip(bot, call, ctx);
    case 'pickup': return withBlueprintGain(bot, ctx, () => skillPickup(bot, ctx, call.item));
    case 'toss': return skillToss(bot, call, ctx);
    case 'lead': return skillLead(bot, call, ctx);
    case 'stow': return skillStow(bot, call, ctx);
    case 'compact': return skillCompact(bot, ctx);
    case 'organize': return skillOrganize(bot, call, ctx);
    case 'take': return withBlueprintGain(bot, ctx, () => skillTake(bot, call, ctx));
    case 'server_travel': {
      if (!call.command.startsWith('/')) throw new SkillBlocked('server_travel 只接受 / 开头的服务端命令');
      const target = resolveAt(bot, call.at);
      const distance = (): number => bot.entity.position.distanceTo(new Vec3(target.x, target.y, target.z));
      const destination = call.dimension ? normalizeDimension(call.dimension) : null;
      const arrived = (): boolean => (!destination || worldDimensionOf(bot) === destination)
        && distance() <= call.within;
      if (arrived()) return `命令未发送：已在服务端传送落点 ${cellText(target)} 附近，无需重复传送；本步只确认位置，不证明命令已执行。需要发送非传送命令时用 chat.text，结果以服务端回执为准`;
      const origin = bot.entity.position.clone();
      const originWorld = worldDimensionOf(bot);
      // Own the transition only for the actual dispatched command, not for an
      // accepted or waiting step. Synchronous game events from chat are covered.
      const endTransition = ctx.beginDimensionTransition?.(destination ?? undefined);
      try {
        sendChat(bot, call.command, chatDispatch);
        const until = Date.now() + 6_000;
        while (Date.now() < until) {
          checkAbort(ctx);
          if (arrived()) return `服务端传送已核验:来到${zhDimension(worldDimensionOf(bot))} ${cellText(feetOf(bot))}`;
          await sleep(100);
        }
        if (bot.entity.position.distanceTo(origin) > 0.5 || worldDimensionOf(bot) !== originWorld) {
          throw new SkillBlocked(`已发 ${call.command}，观察到位置变化：当前在${zhDimension(worldDimensionOf(bot))} ${cellText(feetOf(bot))}，距指定落点 ${distance().toFixed(1)} 格。未满足本步落点条件（${call.within} 格内及指定世界/维度）；先核对实际地点和服务端状态，不要盲目重发`);
        }
        throw new SkillBlocked(`已发 ${call.command}，但 6 秒内没有抵达 ${destination ? zhDimension(destination) : ''}${cellText(target)} 附近；查看服务端回执再决定下一步`);
      } finally {
        endTransition?.();
      }
    }
    case 'gesture': return skillGesture(bot, call, ctx);
    case 'menu_click': return skillMenuClick(bot, call, ctx);
    case 'menu_close': return skillMenuClose(bot);
    case 'swap_hands': return skillSwapHands(bot, ctx);
    case 'chat': {
      const next = ctx.batch?.steps[(ctx.batch.index ?? 0) + 1];
      const command = call.text.trimStart().startsWith('/');
      const needsWindow = command && consumesOpenWindow(next);
      const beforeWindow = bot.currentWindow;
      const send = () => sendChat(bot, call.text, chatDispatch, ctx.batch ? { taskId: ctx.batch.taskId, stepIndex: ctx.batch.index } : undefined);
      // Arm transfer correlation only in the actual send slot. The pacing FIFO
      // releases the slot synchronously even if the inventory receipt is pending.
      const dispatch = () => {
        if (command && (ctx.signal?.aborted || ctx.aborted?.())) throw new Aborted(ctx.abortedBy?.());
        const arrival = command ? inventoryCommand?.(bot, call.text, send, ctx.signal) : undefined;
        if (arrival) return arrival;
        send();
        publishViewerCastCommand(bot, call.text);
      };
      try {
        if (command && needsCommandPacingWait(bot)) {
          const client = bot._client, world = readWorldIdentity(bot), scope = ctx.search?.scope();
          const arrival = await withCommandPacing(bot, ctx.signal, () => {
            const current = ctx.search?.scope(), identity = readWorldIdentity(bot);
            if (client !== bot._client || (client?.state != null && client.state !== 'play')
              || world.revision !== identity.revision || world.dimensionType !== identity.dimensionType
              || current?.connectionGeneration !== scope?.connectionGeneration || current?.realm !== scope?.realm
              || current?.dimension !== scope?.dimension || bot.currentWindow !== beforeWindow
              || nativeBodyBlockedReason(bot, 'chat')) {
              throw new SkillBlocked('排队期间连接、世界或窗口状态已变，命令未发送。', [], 'local', 'execution-context-changed');
            }
            return dispatch();
          });
          if (arrival !== undefined) return arrival;
        } else {
          const arrival = dispatch();
          if (arrival) return await arrival;
        }
      } catch (err) {
        if (err instanceof Error && /^LOCAL_(?:COMMAND|PRIVATE_MESSAGE|CHAT|PUBLIC_CHAT)_/.test(err.message)) {
          throw new SkillBlocked(err.message);
        }
        throw err;
      }
      if (needsWindow && bot.currentWindow !== beforeWindow && storageWindow(bot.currentWindow)) {
        ctx.holdWindow?.(bot.currentWindow!);
      }
      if (needsWindow) {
        const until = Date.now() + 2_000;
        while ((!bot.currentWindow || bot.currentWindow === beforeWindow) && Date.now() < until) {
          checkAbort(ctx);
          await sleep(50);
          if (!ctx.aborted() && bot.currentWindow !== beforeWindow && storageWindow(bot.currentWindow)) {
            ctx.holdWindow?.(bot.currentWindow!);
          }
        }
      }
      let windowNote = '';
      if (needsWindow) {
        const win = bot.currentWindow !== beforeWindow ? bot.currentWindow : null;
        const menu = win && selectionMenuTitle(win.title, win);
        if (win && viewOnlyWindow(win.title)) windowNote = '。' + VIEW_ONLY_NOTE;
        else if (menu) windowNote = `；服务端打开的是${menu}选择菜单，不能当储物箱`;
        else if (win) {
          const snap = containerStacks(win);
          windowNote = `；服务端已打开容器窗口，${snap.usedSlots}/${snap.slots} 格占用，内容:${contentsText(snap.items.slice(0, 12), true)}`
            + (snap.items.length > 12 ? `等 ${snap.items.length} 类` : '');
        } else windowNote = '；2 秒内未打开窗口';
      }
      if (serverCommandView(call)) return `仅确认指令已发出${windowNote}，效果待查原操作回执`;
      return `已向游戏聊天发送: ${call.text}${windowNote}；实际广播、命令或私聊结果以服务端回执为准`;
    }
  }
}

import { recoveryInput, type RecoveryInput, rideSubject, type RideEvidence } from './recovery-input.ts';

function isTemporaryBuild(s:SkillCall|undefined) {
  return s?.skill==='build' && 'temporary' in s && s.temporary===true;
}

/** 执行器 → World 的汇报。text 已渲染好,World 包成 minecraft.task 事件。 */
export interface TaskReport {
  /** Current inventory when a chain ended. Never a source or acquisition claim. */
  craftStock?: { state: 'confirmed'; carried: Record<string, number> } | { state: 'unconfirmed' };
  [WATER_RETRY_KEY]?: string | null;
  /** partial 表示动作已有成果，但声明的量未完成。 */
  /** cancelled 表示被叫停、顶替或停机取消，未经过正常 finish 的任务终态。 */
  kind: 'done' | 'partial' | 'blocked' | 'superseded' | 'reflex' | 'cancelled' | 'suspended' | 'resumed';
  text: string;
  /** 这条汇报说的是哪个任务;反射不属于任何任务,没有 */
  taskId?: number;
  /** Task completion alone is not evidence that the intended game state changed. */
  progress?: TaskEffectProgress;
  /** Last completed step of a successful task. */
  lastSkill?: SkillCall['skill'];
  steps?: Array<{ step: number; temporaryBuild?: true; code?: SkillBlocked['code']; practiceInput?: RecoveryInput; skill?: SkillCall['skill']; what?: string; outcome: StepOutcome | 'cut'; why: string | null;
    detail?: { text: string; chars: number; truncated: boolean }; observedEffect?: ObservedEffect; rideEvidence?: RideEvidence;
    decision?: StepDecision; observation?: Record<string,unknown> }>;
  /** 同形状任务在短时间内再次未达整体目标时，附上上一回的受阻事实。 */
  repeatFailure?: { attempts: number; previousReceipt: string; scope: 'target' | 'shape'; observation: 'changed' | 'unchanged' | 'unavailable' };
  /** 这条汇报已经讲明了掉血的来由;World 据此不再复述一遍掉血播报 */
  hurt?: boolean;
  /** Observed terrain when an environment reflex cannot produce a route. */
  environmentBlock?: {
    reason: 'no-water-exit';
    dimension: string;
    at: { x: number; y: number; z: number };
    oxygen: number | null;
    radius: number;
    verticalRange: number;
    terrain: Record<'below' | 'above' | 'north' | 'east' | 'south' | 'west', string | null>;
  };
}

/** 中止标记；设置 aborted 的调用方同时记录抢占来源 by。 */
interface AbortFlag {
  controller: AbortController;
  aborted: boolean;
  by: string | null;
  /** 死亡边界推进后，旧异步执行即使迟到也不能写回或继续泵队列。 */
  epoch: number;
}

/** 已落地步骤的终态；供未运行 finish 的取消路径通过 reportCancelled 回报各步结果。 */
/** The old plan ended because its inputs changed. Preserve the blocked
 * receipt, but do not learn that either the old or the new terrain is bad. */
function planInvalidated(code?: SkillBlocked['code']): boolean {
  return code === 'navigation-location-changed' || code === 'execution-context-changed';
}

interface StepLanding {
  rideEvidence?: RideEvidence;
  siteCheck?:RecoveryInput['site'];
  decision?: StepDecision;
  observation?: Record<string,unknown>;
  observedEffect?: ObservedEffect;
  /** 1 起的步号 */
  step: number;
  /** 这一步是什么(describeSkill 的说法,与受理回执同一口径) */
  what: string;
  /** 与 needs 闸门读的 outcomes 同一套判词 */
  outcome: StepOutcome;
  /** 一句原因(截短);做成的那几步没有 */
  why: string | null;
  /** Bounded native result or reason, including dispatch limits and recovery conditions. */
  detail?: { text: string; chars: number; truncated: boolean };
  /** 技能给出的确定原因；资源许可拒绝不作为空间放置失败。 */
  code?: SkillBlocked['code'];
  /**
   * 结局回执里这一步那一行,完整。断点续做的单靠它把断点之前的步原样摆回 finish()
   * 的回执 —— 那几步没在别处报过,续做后的结局回执是它们唯一的出口。
   */
  line: string;
}

/** 一步落地的终态。闸门、账本、结局回执三处同一套判词 */
export type StepOutcome = 'ok' | 'noop' | 'partial' | 'fail' | 'skip';

/** 被切断那一刻补的一条:正在跑的那一步。只出现在终态回投里,不进账本 */
interface CutLanding {
  step: number;
  what: string;
  outcome: 'cut';
  why: string | null;
}

/** 一条回投里最多列几步。多出来的只报个数 —— 12 步的单不该把上下文吃掉 */
const STEP_LANDING_CAP = 6;

/** 一步终态的判词。与 priorOutcomes 的 kind 同一套说法,两处不再各说各的 */
const STEP_LANDING_ZH: Readonly<Record<StepOutcome | 'cut', string>> = {
  ok: '做成了',
  partial: '做了一部分',
  noop: '没什么可做的',
  fail: '没做成',
  skip: '跳过了',
  cut: '做到一半被撤',
};

/**
 * 步骤终态回投那一段。跟着 `cancelled`/`superseded` 那条报告走 —— 它们本来就
 * 不唤醒(World 侧 `r.kind !== 'cancelled'`)、按攒批投递,所以这一段不新增任何一次
 * 唤醒,只是把已经发生过的事实塞进同一条事件里。
 */
function renderStepLandings(landings: readonly (StepLanding | CutLanding)[], stepCount: number): string {
  if (landings.length === 0) return '';
  const shown = landings.slice(-STEP_LANDING_CAP);
  const omitted = landings.length - shown.length;
  const one = (l: StepLanding | CutLanding): string =>
    `第 ${l.step}/${stepCount} 步 ${l.what}:${STEP_LANDING_ZH[l.outcome]}`
    + (l.why ? `(${l.why})` : '');
  return `各步下场:${omitted > 0 ? `前 ${omitted} 步略;` : ''}${shown.map(one).join(';')}。`;
}

/** 回投里的原因只留一句;整段受阻文案进这里会把回执撑爆 */
function shortWhy(why: string | null | undefined): string | null {
  if (!why) return null;
  const head = why.split('\n')[0].trim();
  return head.length > 40 ? `${head.slice(0, 40)}…` : head;
}

interface TaskObservation {
  key: string;
  scope: 'target' | 'shape';
  dimension: string;
  position: { x: number; y: number; z: number } | null;
  orientationOnly: boolean;
  rotation: { yaw: number; pitch: number } | null;
  inventory: string | null;
  targetBlock: string | null;
}

function isObservationStep(step: SkillCall): boolean {
  return step.skill === 'probe' || step.skill === 'observe' || ('dryRun' in step && step.dryRun === true);
}

/** Local to an unresolved, named recipe on the same player inventory. */
interface CraftBaseline {
  index: number;
  item: string;
  before: number;
  inventory: WeakRef<object>;
  epoch: number;
  dimension: string;
  revision: number;
}

function resumeCraftStock(bot: Bot, start: CraftBaseline | undefined, index: number, epoch: number): StepDecision['interruptedStock'] {
  if (!start || start.index !== index || start.epoch !== epoch || start.inventory.deref() !== bot.inventory
      || start.revision !== readWorldIdentity(bot).revision || !start.dimension || start.dimension !== worldDimensionOf(bot)
      || bot.currentWindow || bot.inventory.selectedItem || !inventoryReadConfirmed(bot)) return;
  const {item, before} = start;
  const held = invCount(bot, name => name === item);
  return {item, before, held, delta: held - before};
}

/** 排着队还没轮到的一件事 */
interface QueuedTask {
  id: number;
  /** An original, explicit one-step request, never an appended future meal. */
  rescueMeal?: true;
  /** Extra comparison key, never applied to the original call or persisted. */
  approachKey?: string;
  unarmedWalk?: LocalRetreatSeries;
  unarmedContactResume?: true;
  steps: SkillCall[];
  /** A queued mc_scout job can observe while another controller owns game input. */
  scout?: true;
  program?: ExecutorProgram;
  /** 受理时的维度、站位和完整参数；失败回顾不能借用另一地点或方法的原因。 */
  priorContext?: string;
  startObservation?: TaskObservation;
  /** 每个定向 find 真正开跑的位置；前面的 goto 完成后才知道起点。 */
  findOrigins?: Map<number, Cell>;
  findContinuations?: Map<number, NonNullable<SkillContext['findContinuation']>>;
  /**
   * 已经落地的各步终态。挂在任务上而不是 ctx 上:战斗/环境挂起会重建 RunningTask,
   * 挂在 ctx 上的话断点续做之后前半程的账就没了。
   */
  stepLog?: StepLanding[];
  /** 尾步空队列提示每单至多一次；战斗/环境挂起后不重新唤醒。 */
  queueTailNotified?: boolean;
  /** 受理那一刻;与 startedAt 之差就是排队等了多久,结局回执分开报两段 */
  enqueuedAt: number;
  /** 首次开跑时刻。断点续做的单带着它:结局回执的时刻段与排队时长按第一次开跑算 */
  startedAt?: number;
  /**
   * 战斗/环境挂起后续做:从这一步开始跑。之前的步不重跑,终态与回执行都照 stepLog
   * 里记的,进闸门、进结局回执。
   */
  resumeFrom?: number;
  /** 做到一半被打断且不可重跑的那一步(craft/smelt 这类);恢复时按没做成算 */
  interrupted?: number | null;
  /** Only the most recent, in-flight recipe. No bot reference or inferred achievement. */
  craftBaseline?: CraftBaseline;
  /** One interrupted manual build step. Resume still reads each target in the current world. */
  buildBaseline?: Omit<CraftBaseline, 'item' | 'before'> & { cells: Set<string>; approach: ManualBuildApproach };
  /**
   * 挂起那一刻正在跑的那一步(1 起)与它的计数进度。只有 `suspend()` 冻的断点有,
   * 步边界冻结时没有步在跑。续做的 collect 按它扣掉已挖的数(见 resumedCollect),
   * 断点被撤时进终态回投。
   */
  progress?: { step: number; count: { done: number; total: number } | null };
  /** 这一单有意放下的落点(build 逐格登记;见 run 里的说明)。跟着任务走,续做不丢 */
  intended?: Set<string>;
  /** 建造入步时解析的目标格，相对坐标不能在后续交互时按新站位重算。 */
  buildTargets?: Map<number, { dimension: string; cells: Set<string> }>;
  /**
   * 被更早一步顺手做掉的步 → 那一步的回执。挂在任务上而不是 ctx 上,是因为战斗
   * 挂起会重建 ctx:东西已经进箱子了,恢复后那一步再跑一遍只会报「包里没有X」。
   */
  absorbed?: Map<number, { receipt: string; ok: boolean; decision?: Partial<StepDecision> }>;
  /** 冻结断点的拥有者；仅同一组可恢复。战斗通过 busyWith 持有断点，深坠 hold 的释放不得恢复它。 */
  frozenBy?: QueueFreezeOwner;
  /** 等待这个逻辑任务的安全检查点；排队请求不立即夺手。 */
  checkpointOwnerId?: number;
  /** afterCheckpoint 优先队列成员，包括身体空闲但环境冻结时受理的请求。 */
  checkpointRequest?: boolean;
  /** 检查点让位保存的原任务；queue:now 可单独撤销该断点。 */
  checkpointContinuation?: boolean;
  /** 断点坐标属于让位时的维度，短任务不能把它改投另一维度。 */
  resumeDimension?: string;
}

/** A program holds the same body as a skill task; cancellation revokes its host capability. */
export interface ExecutorProgram {
  name: string;
  run(bot: Bot, context: SkillContext): Promise<void>;
  cancel(reason: string): void;
}

/**
 * 队列断点的冻结者组。
 *
 * `queue` = 环境危机与深坠:两者各持**自己**的 queueHold 槽(见 QueueHoldSlot),
 * 但断点只有一个,归组不归槽 —— 谁先把当前任务挂起,断点就是这一组的,另一槽
 * 的释放不会替它解冻(队列要两槽都空才开闸,所以先后并不改变结果)。
 * `combat` = 战斗:它不持 queueHold,走 busyWith 闸。环境接管或身体受限终止战斗时，旧断点随之移交给 queue。
 */
export type QueueFreezeOwner = 'combat' | 'queue';

/**
 * environment/fall 各持自己的冻结令牌，各自释放并独立计时。
 * 两槽都空后才恢复队列。
 */
type QueueHoldSlot = 'environment' | 'fall' | 'external';

/**
 * 这一步被打断后能不能从头重跑。goto/collect/build/excavate 这类幂等(build 重放
 * 已放好的格是 no-op、collect 按打断前的进度扣掉已挖的数续采,见 resumedCollect);
 * craft/smelt/toss/stow/take 重跑会重复扣料/重复转移,use 带 times>1 或商人成交
 * 同理——不重跑,按没做成算,下游按 needs 闸门自然处置。
 */
function reRunnable(call: SkillCall | undefined): boolean {
  if (!call) return true;
  switch (call.skill) {
    case 'craft': case 'smelt': case 'toss': case 'stow': case 'take': case 'brew': case 'transit': case 'control': case 'follow_route': case 'cross_fire': case 'harvest': case 'swim': return false;
    // 只看报价那一形没有副作用,重跑无妨;下过手的那一形扣了等级与青金石,不重跑
    case 'enchant': return call.index === undefined;
    case 'use': return (call.times ?? 1) <= 1 && call.index === undefined;
    default: return true;
  }
}

/**
 * 断点续做时 collect 这一步实际要跑的形态。collect 的 count 是"这一趟挖几块",从进门
 * 那一刻起算,原样重进会把打断前挖到的再挖一遍(6/10 被打断,续做再挖 10 块)。
 * build/excavate/tunnel 的进度按几何续做,已挖已放的格重放是 no-op,不在此列。
 * 返回 null = 这一步不按剩余数续做。
 */
function resumedCollect(
  task: QueuedTask,
  i: number,
): { call: SkillCall; done: number; total: number; remaining: number; note: string } | null {
  const call = task.steps[i];
  const p = task.progress;
  if (call?.skill !== 'collect' || !p || p.step !== i + 1 || !p.count) return null;
  const { done, total } = p.count;
  const remaining = total - done;
  return {
    call: { ...call, count: remaining },
    done, total, remaining,
    note: remaining > 0
      ? `打断前已挖到 ${done}/${total} 块,接着挖剩下的 ${remaining} 块`
      : `打断前已挖够 ${total} 块`,
  };
}

interface RunningTask extends QueuedTask {
  /** One travel step owns a single transition; queued old-world work is never covered. */
  dimensionTransition?: { stepIndex: number; from: string; destination?: string; observed: boolean };
  /** 当前执行实例的尾步提示；恢复后的新实例不继承旧提示。 */
  queueTailNotice?: TaskQueueTail;
  /** 在跑的那一件账本一定在场(pump 建的时候补齐) */
  stepLog: StepLanding[];
  flag: AbortFlag;
  /** 由技能置位(flee/surface/战斗撤退):正在逃的任务反射不抢占 */
  escape: { active: boolean };
  startedAt: number;
  /** 做到第几步(0 起);进心跳那行,让agent知道一件事走到哪了 */
  stepIndex: number;
  /** 当前这一步是什么时候开始的 */
  stepStartedAt: number;
  /** 当前 goto 最近一次让目标距离至少缩短一格的时刻。 */
  goalProgressAt?: number;
  bestGoalDistance?: number;
  /** 当前步骤的计数进度(collect/build/excavate/tunnel);非计数类为 null */
  count: { done: number; total: number } | null;
}

interface CheckpointDrain {
  task: RunningTask;
  bot: Bot;
  resumeFrom: number;
  boundary: boolean;
  phase: 'settling' | 'yielded';
  continuation: QueuedTask | null;
}

/** 按固定空间目标、可重新核验的跟随对象，或实际采集计数恢复当前步骤。 */
function checkpointReplayable(call: SkillCall): boolean {
  const fixed = (at: readonly unknown[] | undefined): boolean =>
    at !== undefined && at.every((value) => typeof value === 'number' && Number.isFinite(value));
  switch (call.skill) {
    case 'collect': return true;
    case 'follow': return true; // Re-resolve the explicitly named target when resuming.
    case 'goto': return fixed(call.at);
    case 'excavate': return call.anchors.every(fixed);
    case 'level': return call.blueprint ? true : (call.anchors ? call.anchors.every(fixed) : false);
    case 'build':
      return 'blueprint' in call ? fixed(call.at)
        : 'on' in call ? call.on.every((point) => fixed(point.at))
          : call.anchors.every(fixed);
    default: return false;
  }
}

/**
 * 首步相对锚点入队即冻结，只解析带 ~ 的分量；无效表达式留给执行时报错。
 * 后续步骤和 expect 锚点仍在各自执行或评估时解析。
 */
export function freezeFirstStep(
  steps: readonly SkillCall[],
  origin: Cell,
): { steps: SkillCall[]; changed: boolean; origin: Cell } {
  if (steps.length === 0) return { steps: [...steps], changed: false, origin };
  let changed = false;
  const fz = (a: Anchor): Anchor => {
    if (a.every((c) => typeof c === 'number')) return a;
    const r = resolveAnchors([a], origin);
    if (!Array.isArray(r)) return a;
    changed = true;
    return [r[0].x, r[0].y, r[0].z];
  };
  const s0 = steps[0];
  let head: SkillCall = s0;
  switch (s0.skill) {
    case 'goto': case 'transit': case 'tunnel': case 'harvest': case 'swim':
      head = { ...s0, at: fz(s0.at) };
      break;
    case 'fish':
      head = s0.at ? { ...s0, at: fz(s0.at) } : s0;
      break;
    case 'use':
      head = s0.at ? { ...s0, at: fz(s0.at) } : s0;
      break;
    case 'take':
      head = s0.at ? { ...s0, at: fz(s0.at) } : s0;
      break;
    case 'build':
      // 蓝图形态的 at 是锚点(蓝图 [0,0,0] 落哪儿),同样按下单那一刻的位置冻结
      head = 'blueprint' in s0
        ? (s0.at ? { ...s0, at: fz(s0.at) } : s0)
        : 'on' in s0
          ? { ...s0, on: s0.on.map((p) => ({ ...p, at: fz(p.at) })) }
          : { ...s0, anchors: s0.anchors.map(fz) };
      break;
    case 'excavate':
      head = { ...s0, anchors: s0.anchors.map(fz) };
      break;
    case 'level':
      head = s0.anchors ? { ...s0, anchors: [fz(s0.anchors[0]), fz(s0.anchors[1])] } : s0;
      break;
    case 'probe':
      // 找块形态(radius)没有锚点,没什么可冻结的
      head = s0.anchors !== undefined ? { ...s0, anchors: s0.anchors.map(fz) } : s0;
      break;
    default:
      break;
  }
  if (!changed) return { steps: [...steps], changed: false, origin };
  return { steps: [head, ...steps.slice(1)], changed: true, origin };
}

/** 技能序列渲染成的一句话,回执与心跳里都用它指代这件事 */
function labelOf(task: QueuedTask): string {
  if (task.program) return task.program.name;
  return task.steps.map((c) => describeSkill(c)).join(';');
}

function waitingStep(task: QueuedTask, bot?: Bot | null) {
  const call = task.program ? undefined : task.steps[task.resumeFrom ?? 0];
  // Project only a concrete destination in the current world. A queued
  // operation may contain labels, expressions or a later dimension switch.
  const destination = bot && call?.skill === 'goto' &&
    (!call.dimension || normalizeDimension(call.dimension) === normalizeDimension(worldDimensionOf(bot))) &&
    call.at.length === 3 && call.at.every(n=>typeof n==='number' && Number.isFinite(n))
      ? (call.groundY ? [call.at[0],call.at[2]] : [...call.at]) as number[] : undefined;
  const next = call && task.steps[(task.resumeFrom ?? 0) + 1];
  return { id: task.id, ...(call ? { skill:call.skill } : {}), ...(next ? {nextSkill:next.skill} : {}), ...(destination ? {destination} : {}) };
}

/** 步骤尚未结束时，账本不能用于断言这一步没有发生效果。 */
function cancelledNote(
  who: string,
  task: QueuedTask,
  step: number | null,
  phase: 'running' | 'frozen',
): string {
  if (task.program) return `已叫停${who}「${task.program.name}」；原生程序不自动重放`;
  const done = (task.stepLog ?? []).filter((entry) => entry.outcome === 'ok').length;
  const head = `已叫停${who},已做成 ${done}/${task.steps.length} 步`;
  if (step === null) return head;
  const where = phase === 'running' ? '叫停前正在执行' : '断点记录在';
  return `${head};${where}第 ${step}/${task.steps.length} 步「${describeSkill(task.steps[step - 1])}」`;
}

/** 任务同类签名由技能名和主目标原始 id 组成，不含坐标与数量。 */
function taskSignature(steps: readonly SkillCall[]): string {
  return steps.map((c) => {
    const o = c as unknown as Record<string, unknown>;
    const what = ['target', 'block', 'item', 'material', 'input', 'name']
      .map((k) => o[k])
      .find((v) => typeof v === 'string');
    return what ? `${c.skill}:${what as string}` : c.skill;
  }).join('>');
}

/** Repeated short approaches share a budget, but adding an approach changes a stationary search. */
function navigationIntentKey(steps: readonly SkillCall[]): string {
  const firstFind = steps.findIndex((step) => step.skill === 'find');
  const approach = firstFind > 0 && steps.slice(0, firstFind).some((step) => step.skill === 'goto');
  const search = steps.some((step) => step.skill === 'find')
    && steps.every((step) => step.skill === 'find' || step.skill === 'goto')
    ? steps.filter((step) => step.skill === 'find') : steps;
  return JSON.stringify({ approach, steps: search.map((step) => step.skill === 'find'
    ? { ...step, direction: undefined, distance: undefined } : step) });
}

/** 与失败归并签名不同：在途去重必须包含坐标、数量和选项。 */
function exactTaskKey(steps: readonly SkillCall[]): string {
  return JSON.stringify(steps.map((step) =>
    Object.keys(step).sort().map((key) => [key, (step as unknown as Record<string, unknown>)[key]])));
}

// The current world is implicit only for an initial absolute approach. A later
// step can cross a portal. Never rewrite the submitted actions or infer the
// scope from a dimension type, and keep every trailing effect in the key.
function approachKey(bot: Bot | null, steps: readonly SkillCall[]): string | undefined {
  const call = steps[0];
  if (!bot || call?.skill !== 'goto' || call.dryRun
      || !Array.isArray(call.at) || call.at.length !== 3 || !call.at.every(Number.isSafeInteger)) return;
  const epoch = nativeWorldEpoch(bot);
  if (!epoch) return;
  const world = worldDimensionOf(bot);
  if (call.dimension && normalizeDimension(call.dimension) !== world) return;
  const action = actionSemanticKey([{ ...call, dimension: world }, ...steps.slice(1)]);
  return action === null ? undefined : JSON.stringify([epoch, action]);
}

const READ_ONLY_TRAILING_SKILLS = new Set(['observe', 'look', 'probe']);

/** Strip trailing read-only observation steps to isolate the physical action core. */
export function actionCoreSteps(steps: readonly SkillCall[]): SkillCall[] {
  let end = steps.length;
  while (end > 0 && READ_ONLY_TRAILING_SKILLS.has(steps[end - 1]!.skill)) end--;
  return steps.slice(0, end);
}

/**
 * Semantic key for the non-empty physical action core of a batch, ignoring trailing
 * read-only `observe`/`look`/`probe` parameter tweaks (e.g. changing voxel bounds) and
 * normalizing equivalent default-omitted flags. Returns null for pure read-only or dryRun batches.
 */
export function actionSemanticKey(steps: readonly SkillCall[]): string | null {
  if (steps.some((step) => (step as { dryRun?: boolean }).dryRun === true)) return null;
  const core = actionCoreSteps(steps);
  if (core.length === 0) return null;
  const normalized = core.map((step) => {
    const rec: Record<string, unknown> = {};
    for (const key of Object.keys(step).sort()) {
      const val = (step as unknown as Record<string, unknown>)[key];
      if (val === undefined) continue;
      if (step.skill === 'goto' && (key === 'exact' || key === 'walkOnly' || key === 'groundY') && val === false) continue;
      // Automatic and explicit meals share one native item ID. Leave other
      // namespaces, confirmation flags and the rest of the action untouched.
      rec[key] = step.skill === 'eat' && key === 'item' && typeof val === 'string' ? nativeFoodId(val) : val;
    }
    if (step.skill === 'goto' && rec.groundY === true && Array.isArray(rec.at) && rec.at.length === 3) {
      rec.at = [rec.at[0], rec.at[2]];
    }
    return rec;
  });
  return JSON.stringify(normalized);
}

/** 同一来源窗口取同一物品，前面是否多了一段赶路不改变失败原因。 */
function openTakeRetryKey(steps: readonly SkillCall[]): string | null {
  const take = steps.at(-1);
  if (!take || take.skill !== 'take' || take.from !== 'open') return null;
  const opener = [...steps.slice(0, -1)].reverse().find((step) => step.skill === 'chat' || step.skill === 'use');
  return opener ? `open-take:${JSON.stringify({ opener, take })}` : null;
}

/** Pointed takes keep the same source when count or an earlier route changes. */
function namedTakeRetryKey(steps: readonly SkillCall[], bot: Bot | null): string | null {
  const take = steps.at(-1);
  if (!bot || !take || take.skill !== 'take' || !take.at || !take.item) return null;
  if (steps.slice(0, -1).some((step) => step.skill !== 'goto')) return null;
  try {
    const cell = resolveAt(bot, take.at);
    return JSON.stringify(['take-at', dimensionOf(bot), cell.x, cell.y, cell.z, take.item]);
  } catch { return null; }
}

/** 同类任务的上次未达成终态：blocked、partial 或 noop。 */
interface PriorOutcome {
  kind: 'blocked' | 'partial' | 'noop';
  why: string;
  at: number;
  context: string;
  taskId: number;
  label: string;
}

/** 跨形状统计的短摘要隐藏坐标；带来源的同现场历史回执保留原文。 */
function maskCoords(why: string): string {
  return why.replace(/\(\s*-?\d+\s*,\s*-?\d+\s*,\s*-?\d+\s*\)/g, '那一处');
}

/** 打转账的一份快照:这一签名下过几次、跨了多久、其中几次真开跑过第 1 步 */
interface RoundaboutSnapshot {
  times: number;
  spanMs: number;
  ranBefore: number;
  samePlaceAndSteps: number;
}

function priorOutcomeNote(prev: PriorOutcome, now: number, round: RoundaboutSnapshot | null): string {
  const mins = Math.round((now - prev.at) / 60_000);
  const when = mins <= 1 ? '刚才' : `${mins} 分钟前`;
  const how = prev.kind === 'partial' ? '当时只做成了一部分'
    : prev.kind === 'noop' ? '当时没什么可做的'
      : '当时没做成';
  /* 报告窗口内同类任务的提交与实际开跑次数，不推荐行动。 */
  const spanMin = round ? Math.round(round.spanMs / 60_000) : 0;
  const span = spanMin >= 1 ? `${spanMin} 分钟内` : '这几分钟里';
  const tail = round && round.times >= 2
    ? `;这是${span}第 ${round.times} 次下同形状的单,`
      + (round.ranBefore === 0
        ? `前 ${round.times - 1} 次一步都没跑过`
        : `前 ${round.times - 1} 次里有 ${round.ranBefore} 次跑过第 1 步`)
    : '';
  return `${when}下过同类的单；历史任务#${prev.taskId}「${prev.label}」${how}:${prev.why}${tail}。这是历史结果，本次现场以新试算和执行回执为准`;
}

/** 成功的同类任务没有失败旧账，仍把重复提交次数交给模型判断。 */
function repeatedSubmissionNote(round: RoundaboutSnapshot): string | null {
  if (round.samePlaceAndSteps < 6) return null;
  const spanMin = Math.round(round.spanMs / 60_000);
  const span = spanMin >= 1 ? `${spanMin} 分钟内` : '这几分钟里';
  return `这是${span}第 ${round.samePlaceAndSteps} 次提交同类任务(起点格和整单参数相同，进展以实际回执为准)`;
}

/** 拦截重生锚破坏后，在此窗口内原样重发同一任务视为确认。 */

/** 重力方块头顶保护高度，单位为格；只限制自身列贴近身体的这一段。 */
const GRAVITY_OVERHEAD = 3;

/**
 * 这一步的形状会动到哪些格。只覆盖几何族(build/excavate/tunnel):
 * 别的技能没有"一片格子"这个概念,返回 null 表示这道闸不管它。
 * 算不出来(锚点写错、超规模)也返回 null —— 闸不许成为第二个报错源,
 * 那些错由技能自己在出队刻照原样说。
 */
/**
 * 一段行军走满时的落点(方向单位向量 × distance)。这是**上界**,不是预测:
 * 路上碰到早停名单就正常收束,真走满才到这儿。坐标不取整 —— 它本来就是估算,
 * 取整只会让"约 130 格"看起来比它实际有的精度更硬。
 */
function marchEnd(feet: Cell, direction: Direction, distance: number): { x: number; y: number; z: number } {
  const [dx, dz] = DIRECTIONS[direction];
  const norm = Math.hypot(dx, dz) || 1;
  return { x: feet.x + (dx / norm) * distance, y: feet.y, z: feet.z + (dz / norm) * distance };
}

/**
 * 一步的代表性目标格(危险区陈述用):她写的 `at`,或形状族的第一个锚点。
 * 算不出来返回 null —— 陈述缺一句无所谓,报错才是问题。
 */
function targetCellOf(bot: Bot, call: SkillCall): Cell | null {
  try {
    const at = (call as { at?: unknown }).at;
    if (at !== undefined && at !== null) return resolveAt(bot, at as Anchor);
    const anchors = (call as { anchors?: unknown }).anchors;
    if (Array.isArray(anchors) && anchors.length > 0) return resolveAt(bot, anchors[0] as Anchor);
  } catch {
    return null;
  }
  return null;
}

function shapeFootprint(bot: Bot, call: SkillCall, desk?: BlueprintDesk | null): Cell[] | null {
  // 试算一格都不动:两道受理刻的闸都不该拦它(与 precheckStep 同一条豁免)
  if ((call as { dryRun?: boolean }).dryRun) return null;
  try {
    if (call.skill === 'excavate') {
      return shapeCells(bot, call.shape, call.anchors, call.fill, EXCAVATE_CELL_CAP);
    }
    if (call.skill === 'build') {
      if ('blueprint' in call) return blueprintFootprint(bot, call, desk).map((c) => c.cell);
      if ('on' in call) {
        return call.on.map((spot) => cellOnFace(resolveAt(bot, spot.at), spot.face));
      }
      return shapeCells(bot, call.shape, call.anchors, call.fill, BUILD_CELL_CAP);
    }
    if (call.skill === 'tunnel') {
      // 与 skillTunnel 同源:塔挖头顶那条、竖井挖脚下那条、斜通道两条都挖
      const start = feetOf(bot);
      const target = resolveAt(bot, call.at);
      const line = rasterize('line', [start, target], 'solid');
      if (!Array.isArray(line)) return null;
      const rise = target.y - start.y;
      const vertical = Math.max(Math.abs(target.x - start.x), Math.abs(target.z - start.z)) === 0;
      return vertical
        ? line.slice(1).map((c) => ({ x: c.x, y: rise > 0 ? c.y + 1 : c.y, z: c.z }))
        : line.flatMap((c) => [c, { x: c.x, y: c.y + 1, z: c.z }]);
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * 一张蓝图这一单会动到哪些格、每格放的是什么物品。
 *
 * 两道受理刻的闸(重生锚、重力方块)按它算 —— 蓝图那一单的落点全在图里,
 * 闸不认识图就等于对这条路整个失效:一张把床罩进去的图会一路盖到重生点作废。
 * 锚点取她这一单给的 `at`,没给就取本世界的施工绑定;两者都没有(第一次盖又忘了
 * 给锚点)时返回空 —— 那一单本来就跑不起来,由技能自己在出队刻说清。
 */
function blueprintFootprint(
  bot: Bot,
  call: BlueprintCall,
  desk?: BlueprintDesk | null,
): Array<{ cell: Cell; item: string }> {
  const site = desk?.get(call.blueprint) ?? null;
  if (!site) return [];
  const anchor: PositionXYZ | null = call.at
    ? (() => { const c = resolveAt(bot, call.at as Anchor); return [c.x, c.y, c.z] as PositionXYZ; })()
    : site.anchor;
  if (!anchor) return [];
  const limit = call.stopAfter === undefined
    ? site.plan.steps.length
    : stepCountThroughLayer(site.plan.steps, call.stopAfter);
  const out: Array<{ cell: Cell; item: string }> = [];
  for (const step of site.plan.steps) {
    if (step.index >= limit) break;
    for (let y = step.from[1]; y <= step.to[1]; y++) {
      for (let z = step.from[2]; z <= step.to[2]; z++) {
        for (let x = step.from[0]; x <= step.to[0]; x++) {
          const pos = toWorld(anchor, [x, y, z]);
          out.push({ cell: { x: pos[0], y: pos[1], z: pos[2] }, item: step.item });
        }
      }
    }
  }
  return out;
}

/** 重生锚保护格包括锚点、下方支撑，以及可读取的另一半床。 */
function spawnGuardCells(bot: Bot, anchor: { x: number; y: number; z: number }): Cell[] {
  const at: Cell = { x: Math.floor(anchor.x), y: Math.floor(anchor.y), z: Math.floor(anchor.z) };
  const cells: Cell[] = [at, { x: at.x, y: at.y - 1, z: at.z }];
  for (const [dx, , dz] of NEIGHBORS6) {
    if (dx === 0 && dz === 0) continue;
    const c = { x: at.x + dx, y: at.y, z: at.z + dz };
    const b = blockAtCell(bot, c);
    if (b && isSpawnAnchorBlock(b.name)) cells.push(c);
  }
  return cells;
}

/** 识别自身头顶的相对锚点表达式，不依赖当前位置。 */
function isOverheadAnchor(a: Anchor): boolean {
  const rel = (v: AnchorCoord): number | null => {
    if (typeof v !== 'string' || !/^~-?\d*$/.test(v)) return null;
    return v === '~' ? 0 : Number(v.slice(1));
  };
  const dy = rel(a[1]);
  return rel(a[0]) === 0 && rel(a[2]) === 0 && dy !== null && dy > 0 && dy <= GRAVITY_OVERHEAD;
}

/** 这一单是不是「显式指名对重生锚那一格动手」——那条路给确认,不是驳回 */
function namesSpawnAnchor(bot: Bot, call: SkillCall, guard: readonly Cell[]): boolean {
  // collect 按名字点名床/重生锚:她说的就是这个东西,不是顺带罩上的
  if (call.skill === 'collect') return isSpawnAnchorBlock(call.block);
  if (call.skill !== 'excavate') return false;
  const cells = shapeFootprint(bot, call, null);
  // 就那一格:形状语言里"指名"只有这一种写法
  return cells !== null && cells.length === 1
    && guard.some((g) => g.x === cells[0].x && g.y === cells[0].y && g.z === cells[0].z);
}

/** 一个对象里"真写了"的键:值是 undefined/null 的不算(schema 是扁平字段池,填 null 是照 schema 写的) */
function liveKeys(o: Record<string, unknown>): string[] {
  return Object.keys(o).filter((k) => o[k] !== undefined && o[k] !== null);
}

/** 语义相等：对象忽略键序，数组按序，标量按值比较。 */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b)
      && a.length === b.length && a.every((v, i) => sameValue(v, b[i]));
  }
  if (typeof a === 'object' && a !== null && typeof b === 'object' && b !== null) {
    const oa = a as Record<string, unknown>;
    const ob = b as Record<string, unknown>;
    const ka = liveKeys(oa);
    const kb = liveKeys(ob);
    return ka.length === kb.length && ka.every((k) => kb.includes(k) && sameValue(oa[k], ob[k]));
  }
  return false;
}

/**
 * 受理回念只显示解析、冻结后与原输入不同的字段；被丢弃字段由 parseNoteText 报告。
 * 无原输入可比较时回念完整步骤。
 */
/** 这个值是不是「相对锚点」写法(带 `~` 的那种) */
function isRelativeAnchor(v: unknown): boolean {
  return Array.isArray(v) && v.some((c) => typeof c === 'string' && c.startsWith('~'));
}

/** 这个值是不是一串纯数坐标 */
function isAbsoluteAnchor(v: unknown): boolean {
  return Array.isArray(v) && v.length > 0 && v.every((c) => typeof c === 'number');
}

/**
 * 相对锚点冻结的差异提到首句；补默认值注明按该值理解。
 * 路标解析结果置尾段；其他差异并列显示原输入与实际值。
 */
interface EchoParts {
  /** 提首句的那一类 */
  hoist: string | null;
  /** 留在尾段的那些 */
  tail: string | null;
}

/** Receipts use public goto coordinates while execution retains its normalized anchor. */
function receiptStep(step: SkillCall): Record<string, unknown> {
  if (step.skill !== 'goto' || !step.groundY) return step as unknown as Record<string, unknown>;
  const publicStep: Record<string, unknown> = { ...step, at: [step.at[0], step.at[2]] };
  delete publicStep.groundY;
  return publicStep;
}

function echoDiff(steps: readonly SkillCall[], wrote: unknown): EchoParts {
  if (!Array.isArray(wrote) || wrote.length !== steps.length) {
    const publicSteps = steps.map(step=>serverCommandView(step) ?? receiptStep(step));
    return { hoist: null, tail: JSON.stringify(publicSteps.length === 1 ? publicSteps[0] : publicSteps) };
  }
  const hoisted: string[] = [];
  const parts: string[] = [];
  const marks: string[] = [];
  for (const [i, step] of steps.entries()) {
    const raw = wrote[i];
    const one = typeof raw === 'object' && raw !== null && !Array.isArray(raw)
      ? raw as Record<string, unknown>
      : {};
    const at = steps.length > 1 ? `第 ${i + 1} 步的 ` : '';
    const fields: string[] = [];
    for (const [key, val] of Object.entries(receiptStep(step))) {
      // skill 名必须一字不差才解析得出这一步,不可能有差别
      if (val === undefined || key === 'skill') continue;
      const hers = one[key];
      if (hers === undefined || hers === null) {
        fields.push(`${key} 你没写,我按 ${JSON.stringify(val)} 理解`);
      } else if (sameValue(val, hers)) {
        continue;
      } else if (isRelativeAnchor(hers) && isAbsoluteAnchor(val)) {
        hoisted.push(`${at}${key} 你写 ${JSON.stringify(hers)}、我按 ${JSON.stringify(val)} 跑`);
      } else if (typeof hers === 'string' && isAbsoluteAnchor(val)) {
        marks.push(`${at}${key} 路标「${hers}」= ${JSON.stringify(val)}`);
      } else {
        fields.push(`${key} 你写 ${JSON.stringify(hers)}、我按 ${JSON.stringify(val)} 跑`);
      }
    }
    if (fields.length > 0) parts.push(`${at}${fields.join(',')}`);
  }
  const tailBits = [
    parts.length > 0 ? `跟你写的不一样:${parts.join(';')}` : null,
    marks.length > 0 ? marks.join(';') : null,
  ].filter(Boolean);
  return {
    hoist: hoisted.length > 0 ? `相对锚点已折成绝对坐标:${hoisted.join(';')}` : null,
    tail: tailBits.length > 0 ? tailBits.join('。') : null,
  };
}

/**
 * 步行速度,格/秒。原版玩家平地走路 4.317 格/秒(疾跑 5.612,寻路器默认的
 * `Movements` 走的是走路姿态)。用这个固定值而不是本场均速:均速把绕路、挖掘、
 * 卡住全算了进去,拿它乘直线距离得到的既不是直线时长也不是实走时长。
 */
const WALK_BLOCKS_PER_SEC = 4.317;

/** 长途 goto 的距离阈值，单位为格。 */
const LONG_GOTO_BLOCKS = 100;

/** 直线距离 → 步行时长的人读写法 */
function fmtWalk(blocks: number): string {
  const sec = blocks / WALK_BLOCKS_PER_SEC;
  return sec < 90 ? `${Math.round(sec)} 秒` : `${Math.round(sec / 60)} 分钟`;
}

/** 队列此刻的样子。世界快照末行与任务结局回执都读它;没有"查队列"的工具 */
/**
 * 一步没做成的原文记录。四个字段全是**已经写好的那几句**原样搬过来,
 * 不改写、不归因(worlds-report-facts)。
 */
export interface BlockedRecord {
  /** 发生时刻(epoch ms);渲染成 HH:MM:SS 由调用方按自己的时区做 */
  at: number;
  /** 哪一单:`任务#12「造墙」` 这样的标签 */
  task: string;
  /** 哪一步:多步任务带步号;单步任务就是那一步本身 */
  step: string;
  /** 技能自己报的那句原话 */
  why: string;
}

/** 受阻原文账留几条。只读原语一次报 5 条,留一倍余量给「上一屏」 */
const BLOCKED_LOG_MAX = 10;

export interface QueueStatus {
  /** elapsedMs 是**这一步**跑了多久;整条任务的那份另给 taskElapsedMs */
  running: {
    id: number; label: string; step: string; stepIndex: number; stepCount: number; elapsedMs: number;
    /** Structured current intent; never infer control ownership by parsing the label. */
    skill?: SkillCall['skill'];
    /** Optional next declared action, not evidence of execution. */
    nextSkill?: SkillCall['skill'];
    /** This exact step can be suspended and resumed without replaying a side effect. */
    resumable?: boolean;
    /** Original current goto intent; no inference from a label or a partial local path. */
    travel?: {destination:number[];dimension:string};
    followTarget?: string;
    /** 受理到现在。只看步骤耗时读不出「这一单已经磨了二十分钟」 */
    taskElapsedMs: number;
    count: { done: number; total: number } | null;
    pos: { x: number; y: number; z: number } | null;
  } | null;
  waiting: Array<{ id: number; label: string; skill?: string; nextSkill?: string; destination?: number[] }>;
  /** 身体当前被反射或战斗持有的原因；未占用时为 null，供受理及队列回执共用。 */
  hold?: string | null;
}

/**
 * 队列渲染成一句话。给agent的每一处都用同一句:两处措辞不同的同一件事读起来
 * 就像两件事。
 */
export function renderQueue(q: QueueStatus): string {
  const r = q.running;
  // 两个耗时只在走起来之后才有读数:受理刻(replace 下单占 976/1338)两个数恒为
  // 「已跑 0s,整单已跑 0.0s」,印出来只是把「刚开跑」说第二遍
  const stepS = r ? Math.round(r.elapsedMs / 1000) : 0;
  const sameSingleStep = Boolean(r && r.stepCount === 1 && r.step === r.label);
  const head = r
    ? `正在做任务#${r.id}「${r.label}」` +
      `(${sameSingleStep ? '第 1/1 步' : `第 ${r.stepIndex + 1}/${r.stepCount} 步:${r.step}`}` +
      `${stepS > 0 ? `,已跑 ${stepS}s` : ''}` +
      `${r.taskElapsedMs >= 1000 ? `,整单已跑 ${fmtDur(r.taskElapsedMs)}` : ''}` +
      `${r.count ? `,进度 ${r.count.done}/${r.count.total}` : ''})` +
      `${r.pos ? `,我在 (${r.pos.x}, ${r.pos.y}, ${r.pos.z})` : ''}`
    // 手上没有**任务**不等于手空着:反射/战斗持身时照实点名占着它的是谁
    : q.hold
      ? `手上是${q.hold}(不是任务),队列头空着`
      : '手上没有在做的事';
  if (q.waiting.length === 0) return `${head};后面没有排着的了`;
  return `${head};后面排着 ${q.waiting.map((t) => `任务#${t.id}「${t.label}」`).join('、')}`;
}

/** 当前任务已开跑尾步且后面没有待办；只描述队列，不安排下一件事。 */
export interface TaskQueueTail {
  taskId: number;
  stepIndex: number;
  stepCount: number;
}

interface CraftCheckFailure {
  text: string;
  kind: 'correction';
  rule: 'craft.invalid';
  cause: {
    code: 'craft.recentStock' | 'craft.short' | 'craft.unknownItem' | 'craft.conflict' | 'craft.emptyGrid' | 'craft.recipeMissing' | 'eat.notFood';
    /** Zero-based index into the checked steps, not a count of executed steps. */
    step: number;
  };
}
function craftCheckFailure(step: number, code: CraftCheckFailure['cause']['code'], text: string): CraftCheckFailure {
  return { text, kind:'correction', rule:'craft.invalid', cause:{code, step} };
}

export interface TaskAdmissionRejection {
  /** Keeps the stable admission rule while distinguishing stock from bad ids or process. */
  cause?: CraftCheckFailure['cause'];
  /** A fresh correction permits replanning; known refusals and waits end this turn. */
  kind: 'correction' | 'repeat' | 'wait';
  rule: string;
  review?: NoEffectPlanReview;
  existingTask?: { id:number; phase:'running'|'waiting' };
  /** Only identical physical work, never a partial overlap or a fresh dispatch. */
  sameAction?: true;
}

export interface TaskAdmissionDecision {
  receipt: string;
  accepted: boolean;
  taskId?: number;
  retryAfterMs?: number;
  completedImmediately?: true;
  sameShapeCount?: number;
  repeatWarning?: true;
  rejection?: TaskAdmissionRejection;
}

/** 运行中任务的一份进度(周期捎带投递;计数过半那份升为常规攒批) */
export interface TaskProgress {
  taskId: number;
  label: string;
  stepIndex: number;
  stepCount: number;
  step: string;
  elapsedS: number;
  pos: { x: number; y: number; z: number } | null;
  /** 距上一份进度的净位移(格);第一份从步骤起点算。原地打转时这个数接近 0 */
  movedBlocks: number | null;
  count: { done: number; total: number } | null;
  /** 技能提供的当前阶段与现场读数。 */
  detail?: string;
  /** 计数刚过半的那一份 */
  half: boolean;
  /** 这一刻人正躺在床上等醒:进度文案换一句说,别把"没挪窝"报成卡住 */
  sleeping?: boolean;
}

interface ExecutorOptions {
  getBot: () => Bot | null;
  admissionCheck?: (steps: readonly SkillCall[]) => string | null;
  report: (r: TaskReport) => void;
  log: Logger;
  /** 任务号发号器 */
  nextId: () => number;
  /** 回执里 HH:MM:SS 按哪个时区渲染;不给按本机时区(与世界快照的现实时间同一默认) */
  timezone?: string;
  /** 战斗中生命跌破此值就收手撤退(与反射的脱战血线同源);不给 = 不撤 */
  fleeHealth?: () => number;
  /** 主动 attack 与被动战斗层共用的弓控制器出口；租约由执行器单独持有。 */
  ranged?: TaskRangedActions;
  /**
   * 前置试算开关(默认开)。返回 false 时受理刻不试算、出队刻不闸 —— 台架做 A/B 用,
   * 也留给控制台在判据出问题时一键退回旧行为。
   */
  precheck?: () => boolean;
  /**
   * 受理回执里捎带「上一次同样这一单是什么下场」(默认开)。
   * 它补的是**已经滑出上下文**的那一段——同一单隔了几十轮再下,上一次的终态
   * 早被交接压掉了。关掉退回旧行为(受理单只说这一单)。
   */
  priorOutcome?: () => boolean;
  /** 可选的同类成功任务兜底；在每个步骤开跑前现读，排队任务也遵守热配置。 */
  repeatSuccessFallback?: () => {
    enabled: boolean; skillsCsv: string; maxSuccesses: number; windowMinutes: number;
  };
  /** World 日志;不给就不记 */
  diag?: MinecraftLog;
  /** 运行中步骤的进度快照(30s 周期 + 计数过半) */
  onProgress?: (p: TaskProgress) => void;
  /** 尾步开始且等待队列为空时至多一次；World 在投递时重新核验当前状态。 */
  onQueueTail?: (p: TaskQueueTail) => void;
  /** 常驻规矩(mc_policy;World 持有并落盘) */
  policy?: SkillContext['policy'];
  /** 普通放置逐块取得许可；用于执行器外部持有的数量保留账。 */
  permitResourcePlacement?: ResourcePlacementGate;
  inventorySynced?: SkillContext['inventorySynced'];
  /** 试算的只读材料判据;不占串行闸 */
  previewResourcePlacement?: ResourcePlacementPreview;
  /** 路线试算(goto 的 dryRun 与受阻现场的三种走法用) */
  probeRoutes?: SkillContext['probeRoutes'];
  probeRoutesAsync?: SkillContext['probeRoutesAsync'];
  blockOpenWaterTravel?: SkillContext['blockOpenWaterTravel'];
  /** 服务端声明过的方块保护区范围说明；区外返回 null。只用于受理刻试算提示。 */
  protectedRegion?: (cell: { x: number; y: number; z: number }) => string | null;
  allowPlacementHint?: SkillContext['allowPlacementHint'];
  /** 目标点分诊(探路误诊断的另一半) */
  probeTarget?: SkillContext['probeTarget'];
  /** 挖掘失败退避账的取用面(桥持有);不接 = 这个部署没有退避(台架) */
  digBackoffSince?: SkillContext['digBackoffSince'];
  /**
   * 零位移探针里 World 那一半(战斗会话、环境 owner)。只读;不接 = 那两格记 null。
   * 队列冻结与断点由执行器自己补进去,见 `run()` 里的 `bodyState`。
   */
  bodyState?: () => Pick<BodyStateProbe, 'combatActive' | 'environmentOwnerKind'>;
  /** 清空冻结两槽后通知反射作废旧令牌；危机持续时需重新申请租约。 */
  onHoldsReleased?: () => void;
  /** 开过的箱子账本 */
  chests?: ChestBook;
  /** A frozen world-scoped view for each precheck or operation. */
  getChests?: () => ChestBook;
  materialFloor?: SkillContext['materialFloor'];
  transferRule?: SkillContext['transferRule'];
  deliveryStock?: SkillContext['deliveryStock'];
  missingGoalStock?: SkillContext['missingGoalStock'];
  /** Persist completed empty directional routes across World restarts. */
  directionalSweeps?: DirectionalSweepBook;
  /** 成果登记(World 持久化) */
  works?: WorksBook;
  /** 跨区块卸载/重连保留的自建临时垫脚账本(World 持久化) */
  scaffolds?: ScaffoldBook;
  /** 探索覆盖账本落账(World 持久化) */
  explored?: SkillContext['explored'];
  /**
   * 身体现在被谁占着(战斗会话):非 null 时 pump 不开新任务,受理回执照实说
   * 「排上了,腾出手就做」。返回的字符串就是那个"在忙什么"。
   */
  busyWith?: () => string | null;
  /** 容器 GUI 演出节拍(SkillContext 同名字段的来源) */
  showTempo?: SkillContext['showTempo'];
  /** 任务做完且队列空了:兜底关掉忘关的容器窗口(GUI 演出的窗口卫生) */
  onDrain?: (info?: { lastSkill?: SkillCall['skill'] }) => void;
  /** 白天点床时重生点已经悄悄搬走了没有(World 持有 set_spawn 的时刻) */
  spawnNote?: SkillContext['spawnNote'];
  serverFeedbackSince?: SkillContext['serverFeedbackSince'];
  /** Called only at actual chat transport dispatch, never while merely queued. */
  chatDispatch?: ChatDispatch;
  inventoryCommand?: import('./command-inventory-arrival.ts').InventoryCommandDispatch;
  /** 个人重生点那一格(World 持有);受理刻的重生锚闸与技能回执共读一份 */
  spawnAnchor?: SkillContext['spawnAnchor'];
  /** 蓝图施工面(World 持有);build 的蓝图形态、两道受理刻的闸与采集搭车共读一份 */
  blueprints?: SkillContext['blueprints'];
  /**
   * 路标表的取用面(World 持有 mc_map);不接 = 这个部署没有路标(台架),
   * 受理回执里那两句相对化与危险区陈述整段不出现。
   */
  marks?: () => MarkDesk;
  /**
   * `queue:"now"` 夺手时让战斗会话当场交还身体(CombatSession.standDown)。
   * 首步交给战斗层判断是否为进食或撤离；返回刚才在做什么。
   */
  stopCombat?: (firstStep: SkillCall) => string | null;
  /** 检查当前活跃的自主战斗是否已经在迎战与该 attack 相同的目标，避免自抢占中断挥砍与挂起任务。 */
  activeCombatMatch?: (firstStep: SkillCall) => { targetName: string; targetId: number } | null;
  /** Only true while automatic retreat still has a fresh, live body owner. */
  activeRetreat?: () => boolean;
  /** Search cache namespace. A realm or connection-generation change invalidates all sightings. */
  searchContext?: () => { connectionGeneration: number; realm: string };
}

export interface QueueHoldToken {
  readonly owner: symbol;
}

export interface QueueResumeResult {
  released: boolean;
  note: string | null;
  /** 这一槽解了、另一槽还冻着时那一槽的理由;队列这时不开闸 */
  stillHeld?: string;
}

/**
 * 队列按提交顺序执行，步骤依赖规则见 StepBounds。
 * 单步受阻不撤后续任务，撤单由队列操作、自保抢占或生命周期处理决定。
 */
export class Executor {
  private task: RunningTask | null = null;
  private queue: QueuedTask[] = [];
  /**
   * 独立冻结槽(见 QueueHoldSlot):环境危机、深坠、外部身体限制，各自释放,
   * **都空了**队列才开闸。队列内容在冻结期间原样保留。
   */
  private readonly queueHolds: Record<QueueHoldSlot, { token: QueueHoldToken; reason: string } | null> = {
    environment: null,
    fall: null,
    external: null,
  };
  private stopped = false;
  private executionEpoch = 0;
  private activeAttack: TaskAttackLease | null = null;
  private activeAttackTarget: DeathTargetIdentity | null = null;
  /** 战斗挂起中的任务(断点冻结,战后 resume 放回队头续做) */
  private frozen: QueuedTask | null = null;
  /** 让位收尾涵盖整个旧 run；清请求不能提前解除这道执行屏障。 */
  private checkpointDrain: CheckpointDrain | null = null;
  private readonly runningInstances = new Map<RunningTask, Bot | null>();
  /** probe 差分单槽:mc_stop 不清,换执行器(重启)才清 */
  private readonly probeMemo: { last: ProbeMemo | null; entries: Map<number, ProbeMemo> } = {
    last: null, entries: new Map(),
  };
  private readonly emptyProbeReads = new Map<string, {
    at: number; dimension: string; from: Cell;
  }>();
  /**
   * 每种技能+目标类型最近一次未达成的结果，引用前另核对受理时的完整现场和参数。
   * 成功清除相同现场的旧账；不同现场的原因不会转交给新尝试。
   */
  private readonly priorOutcomes = new Map<string, PriorOutcome>();
  private readonly noEffectPlans = new NoEffectPlanBook();
  private noEffectBot: Bot | null = null;
  private readonly unresolvedIntents = new Map<string, {
    attempts: number; at: number; evidence: string; after: TaskObservation | null;
  }>();
  /** 同类签名在 15 分钟内的提交时刻及开跑首步次数，不据此推断目标未推进。 */
  private readonly roundabout = new Map<string, { submits: Array<{ id: number; at: number; started: boolean; context?: string }> }>();
  /** 实际成功的步骤按目标技能归并；启用 fallback 前也保留窗口内事实。 */
  private readonly successfulIntents = new Map<string, number[]>();
  /** 原样重试的失败账；换目标、站位或维度后重新计数。 */
  private readonly exactFailures = new Map<string, {
    count: number; at: number; why: string;
    from: { x: number; y: number; z: number; dimension: string } | null;
    inventoryStamp: string | null;
    takeProof?: 'not-container' | 'missing-item' | 'recent-miss';
    admissionRule?: string;
    admissionInventoryStamp?: string | null;
    admissionTargetBlock?: string | null;
  }>();
  /** 同一片区域反复采集不可见目标的短期账；仅由结构化受阻码写入。 */
  private readonly unseenCollects = new Map<string, {
    count: number; at: number; from: Cell;
  }>();
  /** 每片农田分别记账；在家与远处田之间往返不能覆盖上一片的未成熟观察。 */
  private readonly immatureCollects = new Map<string, Array<{ at: number; from: Cell }>>();
  private tunnelLiquidStops: Array<{
    at: number; dimension: string; cell: Cell; name: 'water' | 'lava';
  }> = [];
  private tunnelSupportStops: Array<{ at: number; dimension: string; cell: Cell }> = [];
  /** 已实际走完的竖向通道：允许首次折返，但拦住同段反复上下来回。 */
  private verticalTunnelTraversals: Array<{
    at: number; dimension: string; from: Cell; to: Cell;
  }> = [];
  /** Full virtual/open containers: a successful stow of another item does not free a slot. */
  private readonly fullOpenStorageFailures = new Map<string, { count: number; at: number; why: string }>();
  /** 已知耕种操作在同片区域的失败账；换地点或找到可核验土格后放行。 */
  private localFarmFailures: Array<{
    at: number; why: string; from: { x: number; y: number; z: number; dimension: string };
  }> = [];
  /** 相邻目标从同一站位反复走不通；不可站的目标格跨站位记忆。 */
  private spatialFailures: Array<{
    count: number; at: number; why: string; dimension: string;
    target: { x: number; y: number; z: number };
    from: { x: number; y: number; z: number };
  }> = [];
  /** 跨天跨轮次的目标聚类熔断账：同一 8x8x8 区域在 60 分钟内同类 goto/tunnel 连续受阻 >=3 次后暂停重复受理。 */
  private readonly targetClusterFailures = new Map<string, {
    count: number;
    firstAt: number;
    lastAt: number;
    dimension: string;
    skill: 'goto' | 'tunnel';
    heightOnly: boolean;
    groundY: boolean;
    sampleTarget: { x: number; y: number; z: number };
    lastWhy: string;
  }>();
  /** 位置与移动状态未变时，重复提交同一个单步 goto 的短窗口。 */
  private readonly recentGotoRequests = new Map<string, number>();
  private readonly recentGear = new Map<string, { start: CraftBaseline; held: number; at: number }>();
  private readonly destinations = new LocalDestinationHistory();
  private readonly inspections = new InspectionGuard();
  /** 定向 find 在起点命中同一可见物、实际未行军时，不让同地重复观测刷成进展。 */
  private readonly unmovedFindHits = new Map<string, {
    at: number; dimension: string; from: { x: number; y: number; z: number };
  }>();
  /** 已看见但尚未成熟的同一片作物；龄期变化或移动到新田地便重新观察。 */
  private readonly immatureFindHits = new Map<string, {
    at: number; stamp: string; from: { x: number; y: number; z: number };
  }>();
  private readonly navigationBursts = new Map<string, {
    times: number[]; dimension: string; from: { x: number; y: number; z: number }; lastAlertAt: number;
  }>();
  /** Repeated negative observations are evidence that a nearby search area is exhausted. */
  private readonly emptyFinds = new Map<string, {
    count: number; at: number; until: number; from: { x: number; y: number; z: number };
  }>();
  /** Tests and deployments without a data directory keep the same in-memory guard. */
  private readonly directionalSweeps: DirectionalSweepBook;
  /** 同一目的地反复快速自停的短期账；仅限制再次受理，不妨碍 mc_stop 本身。 */
  private readonly rapidStops = new Map<string, { times: number[]; until: number }>();
  /** 同一容器同种物品的反向转移账。 */
  private storageIntents: Array<{ kind: 'take' | 'stow'; item: string; source: string; at: number; x: number; y: number; z: number; dimension: string }> = [];
  /** 受阻理由的滚动账:归并键 → 发生时刻(见 blockedHeadline;头条只报次数,不留原文) */
  private readonly blockedReasons = new Map<string, { at: number[] }>();
  /**
   * 受阻原文按新到旧保留最近 BLOCKED_LOG_MAX 条，供只读查询使用。
   * blockedReasons 使用去坐标的归并键计数，此处保留完整原因。
   */
  private readonly blockedRecords: BlockedRecord[] = [];
  /** Real sightings are short-lived context, not PWSR or persisted memory. */
  private readonly findHistory = new FindObservationCache();
  /**
   * 「包快满了」这条提醒的击发状态:true = 还没报过,跌破就报;报完置 false,
   * 空位回到 BAG_LOW_FREE 以上再重新上膛(见 `bagLowNote`)。
   */
  private bagLowArmed = true;

  constructor(private readonly opts: ExecutorOptions) {
    this.directionalSweeps = opts.directionalSweeps ?? new DirectionalSweepBook(null);
  }

  private chestBook(): ChestBook | undefined {
    return this.opts.getChests?.() ?? this.opts.chests;
  }

  /** 当前任务在做什么;空闲为 null */
  get current(): string | null {
    return this.task ? labelOf(this.task) : null;
  }

  /** 当前任务(带任务号与已跑时长);空闲为 null */
  get currentTask(): { id: number; label: string; elapsedMs: number } | null {
    const t = this.task;
    return t ? { id: t.id, label: labelOf(t), elapsedMs: Date.now() - t.startedAt } : null;
  }

  /** Read synchronously after cancelForDimensionChange, before the next step starts. */
  get verifyingArrival(): { id: number; step: number; portalAt?: number[] } | undefined {
    const t = this.task;
    if (!t || t.flag.aborted || t.flag.epoch !== this.executionEpoch) return;
    const skill = t.steps[t.stepIndex]?.skill;
    const transfer = t.dimensionTransition;
    if ((skill === 'transit' || skill === 'server_travel') && transfer?.observed && transfer.stepIndex === t.stepIndex) {
      const call=t.steps[t.stepIndex];
      const at=call?.skill==='transit'?call.at:undefined;
      return { id: t.id, step: t.stepIndex + 1,
        ...(at?.every(n=>typeof n==='number'&&Number.isSafeInteger(n))?{portalAt:at.map(Number)}:{}) };
    }
  }

  /** A running placement still holds its own blueprint snapshot and may write progress. */
  isBuildingBlueprint(key: string): boolean {
    const step = this.task?.steps[this.task.stepIndex];
    return step?.skill === 'build' && 'blueprint' in step && step.blueprint === key;
  }

  /** A snapshot taken in this step is valid as a count, not a transfer
   * outcome. Don't turn a proposal, held queue or old-world task into a lock. */
  inventoryInFlight() {
    const t=this.task;
    if (!t || t.program || this.stopped || t.flag.aborted || t.flag.epoch!==this.executionEpoch ||
        this.frozen===t || !Number.isSafeInteger(t.id)) return;
    const call=t.steps[t.stepIndex];
    if (!call || ('dryRun' in call && call.dryRun)) return;
    switch (call.skill) {
      case 'take': case 'stow': case 'toss': case 'pickup': case 'collect': case 'harvest': case 'craft':
        return {taskId:t.id, step:t.stepIndex+1, skill:call.skill};
    }
  }

  /** An unexpired cast is work in progress even if its packet already went out. */
  castingLine(): boolean {
    const t=this.task;
    return !!t && !t.program && !this.stopped && !t.flag.aborted && t.flag.epoch===this.executionEpoch
      && t.steps[t.stepIndex]?.skill==='fish';
  }

  /** A future acquisition is only an intention. Never infer an item from a
   * route label, another queued task, an old world or a running interaction. */
  pendingSupply(): string | undefined {
    const t = this.task;
    if (!t || t.program || this.stopped || t.flag.aborted || t.flag.epoch !== this.executionEpoch) return;
    const current = t.steps[t.stepIndex];
    if (!current || (current.skill !== 'goto' && current.skill !== 'swim' && current.skill !== 'follow_route')
      || ('dryRun' in current && current.dryRun)) return;
    const next = t.steps[t.stepIndex + 1];
    if (next?.skill === 'collect' || next?.skill === 'harvest') return next.block;
    if (next?.skill === 'take' || next?.skill === 'pickup' || next?.skill === 'craft') return next.item;
  }

  /** Only current consumption or an executable checkpoint meal reserves nutrition.
   * Future/past steps and frozen work are proposals, not a claim on the held item.
   * Actual handoff still goes through the native checkpoint/ownership barriers.
   */
  hasPendingEat(): boolean {
    const bot = this.opts.getBot();
    if (!bot) return false;
    const edible = (step: SkillCall | undefined): step is Extract<SkillCall, { skill: 'eat' }> =>
      step?.skill === 'eat' && Boolean(bot.registry?.foodsByName?.[nativeFoodId(step.item)] || DRINKABLES[nativeFoodId(step.item)]);
    const current = this.task?.steps[this.task.stepIndex];
    // Keep ownership through receipt settlement, even if the last item was consumed.
    if (this.task && !this.task.flag.aborted && edible(current)) return true;
    // Another checkpoint request may be ahead of the meal for many ticks.
    return this.queue.some((next, index) => {
      if (!next.checkpointRequest && (index !== 0 || this.task || this.frozen)) return false;
      const step = next.steps[next.resumeFrom ?? 0];
      return edible(step) && mealStillNeeded(step)
        && itemsInReach(bot).some(item => item.name === nativeFoodId(step.item) && item.count > 0);
    });
  }

  /** Coalesce only identical short-lived requests, never a changed route or a queue flush. */
  matchingFreshGoto(call: SkillCall, now = Date.now()): number | null {
    const task = this.task;
    if (call.skill !== 'goto' || !task || task.program || task.flag.aborted || task.escape.active
      || task.steps.length !== 1 || task.stepIndex !== 0 || this.queue.length || this.frozen
      || task.startedAt > now || now - task.startedAt >= 6000) return null;
    return isDeepStrictEqual(call, task.steps[0]) ? task.id : null;
  }

  private findScope(bot: Bot): SearchScope {
    const external = this.opts.searchContext?.();
    return {
      connectionGeneration: external?.connectionGeneration ?? this.executionEpoch,
      realm: external?.realm ?? 'current',
      dimension: worldDimensionOf(bot),
    };
  }

  /** Only a positive, in-scope find. An empty scan also completes normally. */
  observedBlockSince(target: string, since: number): boolean {
    const bot = this.opts.getBot();
    if (!bot || !Number.isFinite(since)) return false;
    const now = Date.now();
    const hit = this.findHistory.recall(this.findScope(bot), target, 'block', now);
    return !!hit && hit.observedAt >= since && hit.observedAt <= now;
  }

  status(): QueueStatus {
    const t = this.task;
    const bot=this.opts.getBot(),p=bot?.entity?.position,call=t?.steps[t.stepIndex];
    const travel=bot&&!t?.program&&call?.skill==='goto'&&call.at.every(c=>typeof c==='number'&&Number.isFinite(c))
      ?{destination:(call.groundY?[call.at[0],call.at[2]]:[...call.at]) as number[],dimension:normalizeDimension(call.dimension??worldDimensionOf(bot))}:null;
    return {
      running: t
        ? {
            id: t.id,
            label: labelOf(t),
            step: t.program?.name ?? describeSkill(t.steps[Math.min(t.stepIndex, t.steps.length - 1)]),
            ...(!t.program ? { skill: t.steps[t.stepIndex]?.skill, resumable: reRunnable(t.steps[t.stepIndex]),
              ...(call && t.steps[t.stepIndex+1] ? {nextSkill:t.steps[t.stepIndex+1]!.skill} : {}),
              ...(travel?{travel}:{}),
              ...(t.steps[t.stepIndex]?.skill === 'follow'
                ? { followTarget: (t.steps[t.stepIndex] as Extract<SkillCall, {skill:'follow'}>).name } : {}) } : {}),
            stepIndex: t.stepIndex,
            stepCount: t.program ? 1 : t.steps.length,
            elapsedMs: Date.now() - t.stepStartedAt,
            taskElapsedMs: Date.now() - t.startedAt,
            count: t.count,
            // Queue positions identify the occupied feet cell, as do task
            // terminals and world snapshots. Rounding points at a neighboring
            // cell at x/z >= .5 and may make a supported player appear over air.
            pos: p ? { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) } : null,
          }
        : null,
      waiting: [
        ...(this.frozen ? [{ ...waitingStep(this.frozen,bot), label: `${labelOf(this.frozen)}(被打断,待续)` }] : []),
        ...this.queue.map((q) => ({ ...waitingStep(q,bot), label: labelOf(q)
          + (q.checkpointContinuation ? '(检查点待续)' : q.checkpointOwnerId !== undefined ? '(等待检查点)' : '') })),
        ...(this.checkpointDrain?.continuation
          ? [{ ...waitingStep(this.checkpointDrain.continuation,bot),
            label: `${labelOf(this.checkpointDrain.continuation)}(检查点收尾后待续)` }] : []),
      ],
      // 与受理句读同一份来源(见 submit 里的 hold),两处不再各说各的
      hold: this.holdReason() ?? this.opts.busyWith?.() ?? null,
    };
  }

  /** 延迟提示只属于原执行实例；完工、追加、冻结或取消后旧提示失效。 */
  queueTailStatus(notice: TaskQueueTail): QueueStatus | null {
    const task = this.task;
    if (this.stopped || !task || task.queueTailNotice !== notice || task.flag.aborted
      || task.flag.epoch !== this.executionEpoch || task.stepIndex !== task.steps.length - 1
      || this.queue.length > 0 || this.frozen || this.holdReason() !== null || this.opts.busyWith?.()) return null;
    return this.status();
  }

  /** 挂钟时刻 HH:MM:SS。一场就是一天,不带日期 */
  private clock(ms: number): string {
    return nowIso(this.opts.timezone ?? SYSTEM_TIMEZONE, new Date(ms)).slice(11, 19);
  }

  /** Legacy entry for repeated-success history; never blocks or changes queued work. */
  repeatSuccessHold(steps: readonly SkillCall[], config: {
    enabled: boolean; skillsCsv: string; maxSuccesses: number; windowMinutes: number;
  }, now = Date.now()): string | null {
    if (!config.enabled || typeof config.skillsCsv !== 'string'
      || !Number.isFinite(config.windowMinutes) || config.windowMinutes <= 0
      || !Number.isFinite(config.maxSuccesses) || config.maxSuccesses < 1) return null;
    const allowed = new Set(config.skillsCsv.split(',').map((skill) => skill.trim()));
    const windowMs = config.windowMinutes * 60_000;
    for (const target of steps) {
      if (!allowed.has(target.skill)
        || ['attack', 'flee', 'surface', 'eat', 'chat'].includes(target.skill)
        || ('dryRun' in target && target.dryRun === true)) continue;
      const recent = (this.successfulIntents.get(taskSignature([target])) ?? [])
        .filter((at) => now - at < windowMs);
      if (recent.length < config.maxSuccesses) continue;
      return `${config.windowMinutes} 分钟内同类目标技能「${describeSkill(target)}」有 ${recent.length} 次成功终态；终态次数不证明当前目标已完成，本次仍照常核验`;
    }
    return null;
  }

  private noteSuccessfulIntent(step: SkillCall, at: number): void {
    for (const [key, times] of this.successfulIntents) {
      const recent = times.filter((time) => at - time < MAX_REPEAT_SUCCESS_WINDOW_MS);
      if (recent.length > 0) this.successfulIntents.set(key, recent);
      else this.successfulIntents.delete(key);
    }
    if ('dryRun' in step && step.dryRun === true) return;
    const key = taskSignature([step]);
    this.successfulIntents.set(key, [...(this.successfulIntents.get(key) ?? []), at]);
  }

  /** Records a proven admission failure without modifying or starting queued work. */
  noteAdmissionRejection(steps: readonly SkillCall[], rule: string, text: string): TaskAdmissionRejection {
    const p = this.opts.getBot()?.entity?.position;
    const calls = p ? freezeFirstStep([...steps], {
      x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z),
    })?.steps ?? steps : steps;
    const count = this.recordExactOutcome(calls, true, text, rule);
    return { kind: count && count > 1 ? 'repeat' : 'correction', rule };
  }

  /**
   * replace 撤销待办并接在当前任务后；append 排尾；now 中断当前任务并排首。
   * afterCheckpoint 在原子动作检查点让位，短任务之后以原任务 ID 续做。
   * 回执说明撤销与中断对象；身体仍被自保持有时继续排队。
   * wrote 仅用于与解析、冻结后的步骤比较，差异按字段回念，无原文则完整回念。
   */
  submit(steps: SkillCall[], mode: QueueMode = 'replace', wrote?: unknown,
    onDecision?: (accepted: boolean, retryAfterMs?: number, completedImmediately?: true,
      rejection?: TaskAdmissionRejection, taskId?: number, count?: number, repeatWarning?: true) => void, beforeEnqueue?: () => void,
    source: 'mc_do' | 'mc_scout' = 'mc_do', implicitQueue = false): string {
    const decision = this.submitDetailed(steps, mode, wrote, beforeEnqueue, source, implicitQueue);
    onDecision?.(decision.accepted, decision.retryAfterMs, decision.completedImmediately, decision.rejection, decision.taskId, decision.sameShapeCount, decision.repeatWarning);
    return decision.receipt;
  }

  enqueueProgram(program: ExecutorProgram): number {
    if (this.stopped) throw new Error('World 未启动');
    const id = this.opts.nextId();
    this.queue.push({ id, steps: [], program, enqueuedAt: Date.now() });
    this.opts.diag?.write({ lane: 'task', event: 'enqueue', taskId: id,
      msg: `受理原生程序「${program.name}」`, data: { mode: 'append' } });
    this.pump();
    return id;
  }

  submitDetailed(steps: SkillCall[], mode: QueueMode = 'replace', wrote?: unknown,
    beforeEnqueue?: () => void, source: 'mc_do' | 'mc_scout' = 'mc_do', implicitQueue = false): TaskAdmissionDecision {
    if (this.stopped) return { receipt: '[mc_do 失败] World 未启动', accepted: false,
      rejection: { kind: 'wait', rule: 'world.stopped' } };
    const scout = source === 'mc_scout';
    if (scout && (mode !== 'append' || !steps.every(isObservationStep))) {
      return { receipt: 'mc_scout 仅接受加入队尾的观察或试算。', accepted: false,
        rejection: { kind: 'correction', rule: 'scout.observations' } };
    }
    const looseToss = looseTossIssue(steps);
    if (looseToss) return { receipt: looseToss, accepted: false,
      rejection: { kind: 'correction', rule: 'toss.batch-budget' } };
    const invalidTrade = indexedTradeWindowIssue(steps);
    if (invalidTrade) return { receipt: invalidTrade, accepted: false,
      rejection: { kind: 'correction', rule: 'trade.closed-window' } };
    const ambiguousStorage = storageTransferConflict(steps);
    if (ambiguousStorage) return { receipt: ambiguousStorage, accepted: false,
      rejection: { kind: 'correction', rule: 'storage.ambiguous-transfer' } };
    // Check every step before queue:now can cancel a retreat or a safe meal.
    for (const [index, step] of steps.entries()) {
      if (step.skill !== 'eat') continue;
      const risk = poisonMealWarning(step.item, step.confirm);
      if (risk) return { receipt: '第 '+(index+1)+' 步 '+step.item+'：'+risk+' 本单未入队，原队列保留。', accepted:false,
        rejection: { kind:'correction', rule:'eat.poison' } };
    }
    for (const call of steps) {
      if (call.skill !== 'build' || !('blueprint' in call)) continue;
      const site = this.opts.blueprints?.()?.get(call.blueprint);
      const conflict = site ? blueprintCompanionConflictText(site.key, site.plan) : null;
      if (conflict) return {
        receipt: conflict, accepted: false,
        rejection: this.noteAdmissionRejection(steps, 'blueprint.companion-conflict', conflict),
      };
    }
    const at = Date.now();
    const bot = this.opts.getBot();
    const first = steps[0];
    if (bot && first?.skill === 'ride' && first.recover && first.entityId !== undefined) {
      const hold = boatRecoveryHold(bot, first.entityId);
      if (hold) return {
        receipt: `[${this.clock(at)}] ${hold} 原队列保留。`, accepted: false,
        rejection: { kind: 'repeat', rule: 'boat.recovery-deferred' },
      };
    }
    // 首步的相对锚点按受理位置冻结；后续步骤仍按各自执行时的位置解析。
    if (bot && !scout && steps.length===1 && first?.skill==='goto' && first.groundY) {
      const repeated = mode !== 'now' && !this.task && !this.frozen && !this.queue.length
        && !this.checkpointDrain && bot.health > 12 && !flightState(bot).flying
        && this.destinations.waterReentry(bot, first, at);
      if (repeated) return { receipt: repeated, accepted: false,
        rejection: { kind: 'correction', rule: 'navigation.repeated-water-landing' } };
      const correction=this.destinations.correction(bot,first,at);
      if (correction) return {receipt:correction,accepted:false,
        rejection:{kind:'correction',rule:'navigation.height-as-z'}};
    }
    const p = bot?.entity?.position;
    const frozen = p ? freezeFirstStep(steps, { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }) : null;
    const calls = frozen?.steps ?? steps;
    const noEffect = this.noEffectPlans.review(this.noEffectKey(calls), this.noEffectContext(calls));
    if (noEffect) return {
      receipt: `[${this.clock(at)}] 同一选择已有 ${noEffect.completedNoopTasks} 次完成回执，但可比的现场和背包均未改变，且有 noop 步骤。`
        + `原任务#${noEffect.latestTaskId} 已结束；这次没有新派发，原队列和目标保留。`
        + '请读取原终态并重新选择；如果是在守点等待掉落物，应等待新的相关物体或现场变化，而不是重复制造同一组 goto/pickup。'
        + '新掉落物、位置、背包或相关现场改变后会重新核验；这是客户端可见读数，不是目标完成判断。',
      accepted: false, rejection: { kind: 'repeat', rule: 'task.no-observed-effect', review: noEffect },
    };
    const satisfiedGoto = this.satisfiedGotoReceipt(calls);
    if (satisfiedGoto) {
      // The first no-movement arrival is useful evidence. Repeating it must
      // not bypass the same-position guard and manufacture successful work.
      // This branch is only reached after fresh arrival verification while
      // idle; it never changes or interrupts an owned task/queue.
      const repeat = this.repeatStationaryGotoNote(calls, this.opts.getBot(), at);
      if (repeat) return {
        receipt: `[${this.clock(at)}] ${satisfiedGoto}\n[重复无效移动] ${repeat}。`
          + '到达条件已满足，本单未派发。请根据原回执选择后续动作或真实等待条件；重发相同 goto 不会增加位移，也不证明长期目标完成。',
        accepted: false, rejection: { kind: 'repeat', rule: 'navigation.already-satisfied' },
      };
      return { receipt: `[${this.clock(at)}] ${satisfiedGoto}`, accepted: true, completedImmediately: true };
    }
    const id = this.opts.nextId();
    const task: QueuedTask = { id, steps: [...calls], enqueuedAt: at, ...(scout ? {scout: true} : {}),
      ...(mode !== 'append' && mode !== 'afterCheckpoint' && !scout && calls.length === 1
        && calls[0]?.skill === 'eat' && SPECIAL_FOODS.has(nativeFoodId(calls[0].item)) ? {rescueMeal:true as const} : {}),
      approachKey: approachKey(this.opts.getBot(), calls),
      priorContext: this.priorOutcomeContext(calls) ?? undefined };
    const emptyFindHold = this.emptyFindNote(task.steps, at);
    const directionalSweep = this.directionalSweepNote(task.steps, at);
    const directionalSweepHold = directionalSweep?.refuse ? directionalSweep.text : null;
    const immatureFindHold = this.immatureFindNote(task.steps, at);
    const unmovedFindHold = this.unmovedFindNote(task.steps, at);
    const navigationBurst = emptyFindHold || directionalSweepHold || immatureFindHold || unmovedFindHold
      ? null : this.navigationBurstNote(task.steps, at);
    const botForInspection = this.opts.getBot();
    const inspectionHold = botForInspection
      ? this.inspections.block(task.steps, worldDimensionOf(botForInspection), at) : null;
    const farmingHold = this.localFarmFailureNote(task.steps, at);
    // 对当前已加载且不会被前置步骤改变的土格，试算已有确定的否定结论。
    // 直接拒收，避免把一次已知必败的锄地+种地拆成两条零秒失败，再驱动快速重试。
    const soilPrecheckHold = this.definiteSoilPrecheckNote(task.steps);
    const tunnelPrecheckHold = this.immediateTunnelPrecheckNote(task.steps, mode);
    const takeEvidenceHold = this.takeEvidenceNote(task.steps, at);
    const storageCycleHold = this.storageCycleNote(task.steps);
    const storageAccessHold = this.storageAccessNote(task.steps);
    const history = [
      emptyFindHold?.text, directionalSweep?.text, immatureFindHold, unmovedFindHold,
      navigationBurst, inspectionHold?.text, farmingHold,
      takeEvidenceHold?.proof === 'missing-item' ? takeEvidenceHold.text : null,
      storageCycleHold, this.storageOscillationNote(task.steps, at),
      this.fullOpenStorageNote(task.steps, at), this.spawnGuardNote(task.steps, at),
      this.gravityGuardNote(task.steps), this.rapidStopNote(task.steps, at),
      this.repeatStationaryGotoNote(task.steps, botForInspection, at),
      this.spatialFailureNote(task.steps, at), storageAccessHold,
      this.staleKnownContainerUseNote(task.steps), this.reacquiredTossNote(task.steps),
      this.tunnelLiquidStopNote(task.steps, at), this.tunnelSupportStopNote(task.steps, at),
      this.verticalTunnelOscillationNote(task.steps, at), this.repeatEmptyProbeNote(task.steps, at),
      this.unseenCollectNote(task.steps.slice(0, 1), at), this.immatureCollectNote(task.steps, at),
      this.repeatFailedTaskNote(task.steps, at),
    ].filter((note): note is string => Boolean(note));
    // 受理刻驳回排在入队之前：队列一个字都不动；前置试算只报现场否定，不改变执行。
    const refusal = (text: string | null | undefined, rule: string,
      kind: TaskAdmissionRejection['kind'] = 'wait'): (TaskAdmissionRejection & {text:string}) | null => text ? { text, rule, kind } : null;
    const duplicate=this.duplicatePendingNote(task.steps, mode, task.approachKey);
    // Only reject a definite error in the immediate first step. A queued
    // predecessor may cross dimensions. Resolve relative Y when the step runs.
    const firstMove = task.steps[0];
    const immediate = this.opts.precheck?.() !== false
      && (mode === 'now' || (!this.task && !this.frozen && !this.queue.length && !this.checkpointDrain));
    // Do not reject a future click from an earlier location, or cancel a valid
    // trip for a stale 'now' click. Items may be ranged (bow, thrown items).
    const simpleClick = firstMove?.skill === 'take' && firstMove.from !== 'open'
      || firstMove?.skill === 'use' && !firstMove.target && !firstMove.item && !firstMove.sleep;
    const clickCell = immediate && simpleClick && botForInspection ? targetCellOf(botForInspection, firstMove) : null;
    const heightHold = firstMove?.skill === 'goto' && typeof firstMove.at[1] === 'number'
      && botForInspection && immediate
      && (!firstMove.dimension || normalizeDimension(firstMove.dimension) === worldDimensionOf(botForInspection))
      ? gotoHeightIssue(botForInspection, firstMove, firstMove.at[1]) : null;
    const refused = refusal(heightHold, 'goto.height', 'correction')
      ?? refusal(clickCell && botForInspection ? unloadedApproachNote(botForInspection, clickCell) : null,
        'interaction.unloaded-distance', 'correction')
      ?? refusal(tunnelPrecheckHold?.text, tunnelPrecheckHold?.rule ?? 'tunnel.geometry', 'correction')
      ?? refusal(soilPrecheckHold?.text, 'farm.soil', 'correction')
      ?? refusal(takeEvidenceHold?.proof === 'not-container' ? takeEvidenceHold.text : null, 'take.not-container', 'correction')
      ?? refusal(takeEvidenceHold?.proof === 'recent-miss' ? takeEvidenceHold.text : null, 'take.recent-miss', 'wait')
      ?? refusal(duplicate?.text, 'queue.pending')
      ?? refusal(this.tripOrderNote(task.steps,mode,implicitQueue), 'queue.route-order')
      // A queued landing may follow a future flight. Only preflight an immediate takeover.
      ?? refusal(mode === 'now' && task.steps[0]?.skill === 'land' && botForInspection
        ? unsupportedLanding(botForInspection) : null, 'flight.landing-unavailable', 'correction')
      ?? refusal(this.knownEmptyLanding(task.steps[0], botForInspection), 'flight.unsupported-target', 'correction')
      ?? refusal(this.duplicateEscapeNote(task.steps), 'combat.already-escaping', 'wait')
      ?? refusal(this.expiredFleeNote(task.steps,mode), 'combat.expired-flee', 'correction')
      ?? refusal(this.immediateDepartureNote(task.steps,mode), 'navigation.stalled-departure', 'repeat')
      ?? refusal(this.impossibleDropNote(task.steps, mode), 'inventory.drop-capacity', 'correction')
      ?? this.impossibleMealNote(task.steps,mode)
      ?? refusal(this.repeatedShoreDeparture(task.steps, mode, at), 'navigation.shore-supplies', 'correction')
      ?? refusal(this.repeatedBlockedTargetNote(task.steps, at), 'navigation.repeated-blocked-target', 'repeat')
      ?? refusal(this.duplicateActiveCombatAttackNote(task.steps), 'combat.already-engaging', 'wait')
      ?? refusal(this.immediateAttackTargetNote(task.steps, mode), 'attack.noTarget', 'correction')
      ?? refusal(this.storageWindowNote(task.steps), 'storage.access', 'correction')
      ?? refusal(this.opts.admissionCheck?.(task.steps) ?? null, 'extension.admission', 'correction')
      ?? refusal(this.immediateCursorTossNote(task.steps, mode), 'toss.cursor', 'correction')
      ?? refusal(this.protectedTossNote(task.steps), 'toss.protected')
      ?? refusal(this.reservedStowNote(task.steps, mode), 'stow.goalReserve', 'correction')
      ?? refusal(this.missingStowItemNote(task.steps), 'stow.missingItem', 'correction')
      ?? refusal(this.missingUseItemNote(task.steps, mode), 'use.missingItem', 'correction')
      ?? refusal(this.missingBuildMaterialNote(task.steps, mode), 'build.missingMaterial', 'correction')
      ?? this.impossibleCraftStartNote(task.steps, mode)
      ?? refusal(this.fullInventoryGridCraftNote(task.steps), 'craft.capacity', 'correction')
      ?? refusal(this.fullInventoryTakeNote(task.steps), 'take.capacity', 'correction');
    const echo = echoDiff(task.steps, wrote);
    const echoText = [echo.hoist, echo.tail].filter(Boolean).join('。');
    if (refused) {
      let kind = refused.kind;
      if (kind === 'correction') {
        const evidenceSteps = soilPrecheckHold && refused.rule === 'farm.soil'
          ? [soilPrecheckHold.step]
          : takeEvidenceHold && refused.rule === `take.${takeEvidenceHold.proof}`
            ? [takeEvidenceHold.step] : task.steps;
        kind = this.noteAdmissionRejection(evidenceSteps, refused.rule, refused.text).kind;
      }
      return {
      receipt: `[${this.clock(at)}] 这一单我没接:${refused.text}${echoText ? `\n${echoText}` : ''}`,
      accepted: false,
      rejection: { kind, rule: refused.rule, ...(refused.cause ? {cause:refused.cause} : {}), ...(refused.rule==='queue.pending' && duplicate ? { existingTask:duplicate.existingTask, ...(duplicate.sameAction ? {sameAction:true as const} : {}) } : {}) },
      };
    }
    // 受理了才进打转账;没接的那几单不算她"下过一次"。快照要在 pump 之前取
    const sig = taskSignature(task.steps);
    const round = this.noteSubmitted(sig, at, id, task.priorContext);
    this.noteStorageIntent(task.steps, at);
    if ([6, 10, 15].includes(round.times)) {
      this.opts.diag?.write({ lane: 'task', event: 'repeated-intent', taskId: id,
        msg: `15 分钟内第 ${round.times} 次提交同类任务，保留现场供复盘`, incident: true,
        data: { signature: sig, times: round.times, spanMs: round.spanMs,
          ranBefore: round.ranBefore, position: p ? { x: p.x, y: p.y, z: p.z } : null } });
    }
    // 受理刻试算必须冻结在开工前。equip 会同步把装备移出背包，开工后重读会误报缺货。
    const precheck = this.precheckNote(task.steps);
    if (history.length) this.opts.diag?.write({ lane: 'task', event: 'admission-advice', taskId: id,
      msg: '复核历史与现场提示后受理任务', data: { advice: history } });
    // Release an idle body only after admission, before the new task can start.
    beforeEnqueue?.();
    const dropped = mode === 'replace' ? this.queue.splice(0) : [];
    // queue:"now" = 手上的事全放下,战斗也一样。先让战斗交还身体(挂起的那件会被
    // resume 放回队头),再 interrupt 掐掉手上这件,最后这一单插到队头 —— 顺序反了
    // 就会是"刚解冻的旧任务排在急件前面"。
    const combatCut = mode === 'now' ? this.opts.stopCombat?.(task.steps[0]) ?? null : null;
    const cut = mode === 'now' ? this.interrupt() : null;
    if (mode === 'afterCheckpoint') {
      const owner = this.task ?? this.frozen;
      task.checkpointRequest = true;
      task.checkpointOwnerId = owner?.id;
      const last = this.queue.reduce((found, queued, index) => queued.checkpointRequest ? index : found, -1);
      this.queue.splice(last + 1, 0, task);
      if (owner) this.opts.diag?.write({ lane: 'task', event: 'yield-pending', taskId: owner.id,
        msg: `任务#${id} 等待任务#${owner.id} 的安全检查点`,
        data: { requestId: id, ownerTaskId: owner.id } });
    } else if (mode === 'now') this.queue.unshift(task);
    else this.queue.push(task);
    const ahead = this.queue.indexOf(task) + (this.task ? 1 : 0) + (this.frozen ? 1 : 0);
    this.opts.diag?.write({
      lane: 'task', event: 'enqueue', taskId: id,
      msg: `受理任务#${id}「${labelOf(task)}」(${mode},前面还有 ${ahead} 件)`,
      data: {
        steps, mode, ahead, cut,
        dropped: dropped.map((d) => ({ id: d.id, label: labelOf(d) })),
      },
    });
    // 缺省的 replace 撤掉的那几件各补一条结局:受理回执点名只活在这一个上下文窗口里
    for (const d of dropped) this.reportCancelled(d, `新任务#${id} 顶替`, Executor.frozenProgress(d));
    this.pump();
    // 身体被战斗占着时如实说"排上了":此刻队列闸着,说"已开始"就是说假话。
    // 普通急件不能夺走低血自保；即时进食或撤离可由战斗层交还身体。
    // 交还动作之后重读 busyWith，避免把实际仍在排队的急件说成已经开跑。
    const hold = this.holdReason() ?? this.opts.busyWith?.() ?? null;
    /* 受理回执只说明收下或排队状态，不宣称完成，也不估计无依据的任务时长。 */
    const place = task.checkpointOwnerId !== undefined
      ? `任务#${id} 收下了,等待任务#${task.checkpointOwnerId} 的安全检查点;短任务之后原任务续做`
      : hold !== null
      ? `任务#${id} 排上了(${hold},腾出手就做${ahead > 0 ? `,前面还有 ${ahead} 件` : ''})`
      : ahead === 0
        // 入队回执注明首步内容；各步实际结果由后续事件报告。
        ? `任务#${id} 收下了,排在第 1/${task.steps.length} 步:${describeSkill(task.steps[0])}`
        : mode === 'now'
          ? `任务#${id} 插到队头,前面只剩 ${ahead} 件`
          : `任务#${id} 排进队尾,前面还有 ${ahead} 件`;
    const notes = [
      mode === 'replace' && (this.task && this.task.id !== id || this.frozen)
        ? `本单尚未执行：queue:"replace" 只替换待执行队列，当前任务#${this.task?.id ?? this.frozen!.id}仍会继续；原单勿重交。仅插入不同的紧急动作才用 queue:"now"`
        : null,
      // 她自己圈过的危险区排在这一组最前面:这是关于世界的事实,别的几句是关于队列的
      this.dangerNote(task.steps),
      // 战斗被这一单打断了:照实说一句,别让"怎么突然不打了"成为她要自己解释的事
      combatCut ? `战斗被这单打断了(刚才${combatCut},已经放开手)` : null,
      mode !== 'now' && !this.holdReason() && this.opts.busyWith?.()
        ? '本单已排队，尚未执行。等原回执，原单改 now 仍会被拒。仅新紧急动作可用 queue:"now" 插队（如进食或撤离）；默认 replace 撤销旧待办，append 继续等待'
        : null,
      cut,
      cut && mode === 'now'
        && !['flee', 'eat', 'attack', 'surface', 'flight', 'land'].includes(task.steps[0]?.skill ?? '')
        ? '提示：非紧急插曲（如插火把/查看/整平/顺路取物）请用 queue:"afterCheckpoint" 暂停续做或省略 queue/用 append 排队，或合并到同一单 steps，勿频繁用 queue:"now" 掐断正在进行的工程'
        : null,
      dropped.length > 0
        ? `撤掉了排在后面的 ${dropped.map((d) => `任务#${d.id}「${labelOf(d)}」`
          + (dropped.every((queued) => queued.startedAt === undefined) ? ''
            : d.startedAt === undefined ? '(还没轮到跑第 1 步)' : '(已执行断点已撤)')).join('、')}`
          + (dropped.every((queued) => queued.startedAt === undefined) ? '(都还没轮到跑第 1 步)' : '')
        : null,
      // 差异回念之外，注明首步冻结所用原点及后续步骤仍延迟解析。
      frozen?.changed
        ? `第 1 步的 ~ 是按你下这一单时站的地方 ${cellText(frozen.origin)} 算的(后面各步还是到做那一刻再算)`
        : null,
      // 带 direction 的 find 会行军；受理时报告距离及走满后的重生点距离。
      this.marchNote(task.steps),
      // 长途 goto 的空间代价:直线多远、走路要多久。原点用她下这一单时站的那一格
      // (与第 1 步锚点冻结同源),不是 pump 之后的位置
      this.hikeNote(task.steps, frozen?.origin ?? null),
    ].filter(Boolean);
    /** 回执先列重要现场事实和警告，受理状态置后。 */
    const prior = this.priorNote(task, at, round);
    const repeat = prior ? null : repeatedSubmissionNote(round);
    const warn = [
      // 受理试算只读并报告否定结果，不改变执行。
      precheck,
      history.length ? `复核提示（本单照常受理）：${history.slice(0, 4).join('；')}` : null,
      // 同一件事上次的下场:补的是已经滑出上下文的那一段
      prior ?? repeat,
      // 相对锚点转为绝对坐标的差异优先呈现。
      echo.hoist,
    ].filter(Boolean);
    const receipt = `[${this.clock(at)}] ${warn.length > 0 ? `⚠ ${warn.join(';')} → ` : ''}` +
      `${place}。${echo.tail ?? ''}` +
      `${notes.length > 0 ? `\n${notes.join(';')}。` : ''}`;
    return { receipt, accepted: true, taskId: id, sameShapeCount: round.times,
      ...(repeat || (prior && round.samePlaceAndSteps >= 2) ? { repeatWarning: true as const } : {}) };
  }

  /** 同一整单已经在途时不再入队；换坐标或数量的修正计划照常受理。 */
  private knownEmptyLanding(step: SkillCall | undefined, bot: Bot | null): string | null {
    if (!bot || step?.skill !== 'flight' || step.land === false || step.dryRun || !Array.isArray(step.at)) return null;
    // An earlier build, script or transfer can invalidate the current sighting.
    const transit = (work: QueuedTask | null) => !work || (!work.program && work.steps.every(s =>
      s.skill === 'goto' || s.skill === 'swim' || s.skill === 'look' || s.skill === 'flight' || s.skill === 'land'));
    if (!transit(this.task) || !transit(this.frozen) || !this.queue.every(transit)) return null;
    if (!missingLandingFloor(bot, step.at)) return null;
    return '未排队。飞行落点正下方可见为空气。若只需到附近，用 goto [x,z] 自动找地面，已有同向行程就等它到达。落地需先核实支撑，确需悬停才用 land:false。';
  }

  private duplicatePendingNote(steps: readonly SkillCall[], mode: QueueMode, approach?: string) {
    const keep=(id:number,text:string,sameAction=false)=>({text:text+'。终态由事件流送达，无新需求可结束本轮，无需轮询或重交。',
      ...(sameAction ? {sameAction:true as const} : {}),
      existingTask:{id,phase:this.task?.id===id?'running' as const:'waiting' as const}});
    const key = exactTaskKey(steps);
    const active = this.task;
    if (active && !active.flag.aborted && exactTaskKey(active.steps) === key) {
      return keep(active.id,`任务#${active.id} 正在做同一整单；原任务与队列保留`,actionSemanticKey(steps)!==null);
    }
    const pending = [this.frozen, this.checkpointDrain?.continuation, ...this.queue]
      .find((task) => task && exactTaskKey(task.steps) === key);
    if (pending) return keep(pending.id,`任务#${pending.id} 已在队列里；原任务与队列保留`,actionSemanticKey(steps)!==null);
    // Semantic action deduplication: changing only trailing read-only observe/look/probe
    // parameters while the exact same physical actions are already running or queued must
    // NOT enqueue a duplicate copy (which previously triggered self-cancelling mc_stop loops).
    const semKey = actionSemanticKey(steps);
    if (semKey !== null) {
      // A new read tail cannot preempt the same live effects, even with "now".
      // A handoff often resubmits just the uncompleted suffix of a batch.
      if (active && !active.program && !active.flag.aborted && ((approach && active.approachKey === approach)
        || actionSemanticKey(active.steps) === semKey
        || (active.stepIndex > 0 && actionSemanticKey(active.steps.slice(active.stepIndex)) === semKey))) {
        return keep(active.id,`任务#${active.id} 正在执行相同的实际行动步骤；原任务与队列保留，未重复入队。观察范围可另查，勿用 mc_stop 叫停`,true);
      }
      // Repeating the tail of the sole running task would schedule it twice.
      // A nonempty replacement queue is a real plan change (e.g. replan
      // after a tunnel opens). Preserve existing replace/cancel semantics.
      if (mode === 'replace' && active && !this.queue.length && !this.frozen && !this.checkpointDrain
        && !active.program && !active.scout
        && !active.flag.aborted && !active.checkpointRequest && !active.resumeFrom
        && !steps.some(s => s.skill === 'control')) {
        const tail = actionCoreSteps(active.steps);
        const count = actionCoreSteps(steps).length;
        const offset = tail.length - count;
        if (offset > active.stepIndex && count > 0 &&
            actionSemanticKey(tail.slice(offset)) === semKey) {
          return keep(active.id, `第 ${offset+1} 步起的相同行动已在任务#${active.id} 中，尚未执行。原任务保留，未追加副本`, true);
        }
      }
      if (mode !== 'now') {
        const waiting = [this.frozen, this.checkpointDrain?.continuation, ...this.queue]
          .find(t => t && !t.program && ((approach && t.approachKey === approach)
            || actionSemanticKey(t.steps) === semKey));
        if (waiting) return keep(waiting.id,`任务#${waiting.id} 已排入相同的实际行动步骤；未重复入队`,true);
      }
    }
    // A stationary scan followed by an attack is already the requested strike.
    // Only protect an untouched, sole pending order from a default replacement.
    // Never strip a march, infer an enemy, or suppress an emergency or a new tactic.
    if (mode === 'replace' && this.queue.length === 1 && steps.length === 1 && steps[0]?.skill === 'attack') {
      const prior = this.queue[0]!;
      const [scan, strike] = prior.steps;
      if (!prior.program && !prior.scout && !prior.resumeFrom && !prior.checkpointRequest && prior.steps.length === 2
        && scan?.skill === 'find' && !scan.direction && !scan.until && !scan.needs && !scan.expect
        && strike?.skill === 'attack' && !strike.needs && !strike.expect
        && exactTaskKey([strike]) === key) {
        const bot = this.opts.getBot();
        const kind = bot && attackIdentity(bot, strike.target);
        if (kind && (scan.target === kind.name || scan.target === strike.target)
          && Object.hasOwn(bot?.registry?.entitiesByName ?? {}, kind.name) && kind.name !== 'player') {
          return keep(prior.id, `任务#${prior.id} 已排队原地找目标并按同一条件攻击，保留原单`, true);
        }
      }
    }
    // Reordering generic mob types while a combat session owns the body
    // used to cancel the same waiting batch on every observation. Keep
    // deliberate changes of target, cardinality, tactics and immediate orders.
    if (mode === 'replace' && steps.length > 1 && this.queue.length === 1
      && this.opts.bodyState?.().combatActive && steps.every(s => s.skill === 'attack'
        && !s.weapon && !s.noRetreat && s.entityId === undefined && s.times === undefined
        && this.opts.getBot()?.registry?.entitiesByName?.[s.target]?.type === 'hostile')) {
      const waiting = this.queue[0]!;
      if (!waiting.program && !waiting.checkpointRequest && !waiting.resumeFrom && waiting.steps.length === steps.length) {
        const signature = (batch: readonly SkillCall[]) => JSON.stringify(batch.map(s => exactTaskKey([s])).sort());
        if (signature(waiting.steps) === signature(steps)) return keep(waiting.id,
          `自主战斗仍在进行，任务#${waiting.id} 已排入相同目标和打法，仅顺序不同，保留原单。确需立即变更顺序可用 queue:"now"`);
      }
    }
    // Replace may revise an unstarted task. It cannot replace the running
    // task, so resubmitting that route with one extra stop would walk it twice.
    const predecessor = mode === 'append' ? this.queue.at(-1) ?? active : active;
    if (mode !== 'now' && predecessor && steps[0]?.skill === 'goto' && !steps[0].dryRun) {
      const predCore = actionCoreSteps(predecessor.steps);
      const nextCore = actionCoreSteps(steps);
      const exactPrefix = predecessor.steps.length < steps.length
        && exactTaskKey(predecessor.steps) === exactTaskKey(steps.slice(0, predecessor.steps.length));
      const semanticPrefix = !exactPrefix && predCore.length > 0 && predCore.length < nextCore.length
        && actionSemanticKey(predCore) !== null
        && actionSemanticKey(predCore) === actionSemanticKey(nextCore.slice(0, predCore.length));
      if (exactPrefix || semanticPrefix) {
        const count = exactPrefix ? predecessor.steps.length : predCore.length;
        return keep(predecessor.id,`前 ${count} 步已在任务#${predecessor.id} 中。本批未入队；要接着做，可只追加第 ${count + 1} 步及以后，或等原任务终态后调整。原任务与队列保留`);
      }
    }
    return null;
  }

  private navigationBurstNote(steps: readonly SkillCall[], now: number): string | null {
    if (!steps.some((step) => step.skill === 'find')) return null;
    const bot = this.opts.getBot();
    const pos = bot?.entity?.position;
    if (!bot || !pos) return null;
    const planned = lastAbsoluteGoto(steps);
    if (planned && Math.hypot(planned.x - pos.x, planned.y - pos.y, planned.z - pos.z)
      >= NAVIGATION_BURST_RESET_DISTANCE) return null;
    for (const [key, entry] of this.navigationBursts) {
      if (now - entry.times.at(-1)! > NAVIGATION_BURST_WINDOW_MS) this.navigationBursts.delete(key);
    }
    const key = navigationIntentKey(steps);
    const dimension = worldDimensionOf(bot);
    let entry = this.navigationBursts.get(key);
    if (!entry || entry.dimension !== dimension
      || Math.hypot(pos.x - entry.from.x, pos.y - entry.from.y, pos.z - entry.from.z) >= NAVIGATION_BURST_RESET_DISTANCE) {
      entry = { times: [], dimension, from: { x: pos.x, y: pos.y, z: pos.z }, lastAlertAt: 0 };
      this.navigationBursts.set(key, entry);
    }
    entry.times = entry.times.filter((time) => now - time <= NAVIGATION_BURST_WINDOW_MS);
    entry.times.push(now);
    const rapid = entry.times.filter((time) => now - time <= 20_000).length;
    if (rapid < 3 && entry.times.length < 6) return null;
    if (now - entry.lastAlertAt > NAVIGATION_BURST_COOLDOWN_MS) {
      entry.lastAlertAt = now;
      this.opts.diag?.write({ lane: 'task', event: 'navigation-burst', incident: true,
        msg: '同一位置连续提交同类寻路或观察计划',
        data: { key, attempts: entry.times.length, rapid, position: entry.from, dimension } });
    }
    return `同一寻路或观察计划从这片区域已提交 ${entry.times.length} 次，位置仍未移动 ${NAVIGATION_BURST_RESET_DISTANCE} 格；这是提交历史，未据此判定当前路线不可达`;
  }

  private emptyFindKey(target: string, dimension: string): string {
    return `${dimension}\0${target.trim().toLowerCase()}`;
  }

  /** 搜索历史注明实际路线，不限制同起点或同方向的复查。 */
  private directionalSweepNote(steps: readonly SkillCall[], now: number): { text: string; refuse: boolean } | null {
    const i = steps.findIndex((step) => step.skill === 'find');
    if (i < 0 || steps.slice(0, i).some((step) => step.skill !== 'goto')) return null;
    const find = steps[i];
    const bot = this.opts.getBot();
    if (!bot?.entity || find.skill !== 'find') return null;
    const prefix = steps.slice(0, i);
    const precedingGoto = [...prefix].reverse().find((step) => step.skill === 'goto');
    const from = i === 0 ? feetOf(bot)
      : precedingGoto?.skill === 'goto' && !precedingGoto.groundY ? lastAbsoluteGoto(prefix) : null;
    // 后续相对锚点和二维目的地的到达位置尚未确定，不能套用当前位置的历史。
    if (!from) return null;
    const recent = this.directionalSweeps.recent(now, DIRECTIONAL_SWEEP_HOLD_MS);
    const nearby = recent.filter((entry) =>
      entry.dimension === worldDimensionOf(bot)
      && entry.target === find.target.trim().toLowerCase()
      && Math.hypot(from.x - entry.from.x, from.z - entry.from.z) <= DIRECTIONAL_SWEEP_EVIDENCE_RADIUS);
    if (nearby.length === 0) return null;
    const stamp = (at: number): string => nowIso(this.opts.timezone ?? SYSTEM_TIMEZONE, new Date(at))
      .replace('T', ' ').slice(0, 19);
    const evidence = (entry: typeof nearby[number]): string =>
      `${stamp(entry.at)} 从 ${cellText(entry.from)} 朝${DIRECTION_ZH[entry.direction]}走满 ${entry.distance} 格，未命中${zhEntity(find.target)}`;
    const prior = [...nearby].reverse().find((entry) =>
      now - entry.at < DIRECTIONAL_SWEEP_REPEAT_MS
      && entry.direction === find.direction
      && find.distance <= entry.distance
      && from.x === entry.from.x && from.y === entry.from.y && from.z === entry.from.z);
    if (prior) return { refuse: true,
      text: `计划起点 ${cellText(from)}；${evidence(prior)}。本次同起点、同方向且声明距离未扩大，`
        + `这是先前走查结果，当前目标是否出现仍需现场核验` };
    const shown = [...nearby].reverse().slice(0, 3);
    return { refuse: false,
      text: `搜索历史（计划起点 ${cellText(from)}，附近 ${nearby.length} 条记录${nearby.length > shown.length ? '，列最近 3 条' : ''}）：`
        + shown.map(evidence).join('；') + '。这些是已完成路线的历史读数' };
  }

  private recordDirectionalSweeps(task: RunningTask): void {
    const bot = this.opts.getBot();
    if (!bot) return;
    const now = Date.now();
    for (const landed of task.stepLog) {
      const i = landed.step - 1;
      const step = task.steps[i];
      const from = task.findOrigins?.get(i);
      if (step?.skill !== 'find' || !step.direction || !from || landed.outcome !== 'ok'
        || !landed.line.includes('走满了') || !landed.line.includes('一路没看见')) continue;
      this.directionalSweeps.record({
        at: now, dimension: worldDimensionOf(bot), target: step.target.trim().toLowerCase(),
        direction: step.direction, from, distance: step.distance,
      }, now, DIRECTIONAL_SWEEP_HOLD_MS);
    }
  }

  private emptyFindNote(steps: readonly SkillCall[], now: number): { text: string; retryAfterMs: number } | null {
    const find = steps.find((step): step is Extract<SkillCall, { skill: 'find' }> => step.skill === 'find');
    const bot = this.opts.getBot();
    const pos = bot?.entity?.position;
    if (!find || !bot || !pos) return null;
    const key = this.emptyFindKey(find.target, worldDimensionOf(bot));
    const entry = this.emptyFinds.get(key);
    if (!entry || entry.until <= now) return null;
    const outside = (point: { x: number; y: number; z: number }): boolean =>
      Math.hypot(point.x - entry.from.x, point.y - entry.from.y, point.z - entry.from.z)
      >= EMPTY_FIND_REGION_DISTANCE;
    const planned = lastAbsoluteGoto(steps);
    if (outside(pos) || (planned && outside(planned))) return null;
    // This timestamp scopes the historical note; it does not schedule a retry.
    const retryAfterMs = Math.min(entry.until - now, 8_000);
    return {
      text: `这片区域先前 ${entry.count} 次搜索未命中${zhEntity(find.target)}。`
        + `历史未命中不证明当前不存在；是否复查或换范围由调用方决定`,
      retryAfterMs,
    };
  }

  private recordEmptyFindOutcomes(task: RunningTask): void {
    const bot = this.opts.getBot();
    if (!bot?.entity?.position) return;
    const now = Date.now();
    const dimension = worldDimensionOf(bot);
    for (const landed of task.stepLog) {
      const stepIndex = landed.step - 1;
      const step = task.steps[stepIndex];
      if (step?.skill !== 'find' || landed.outcome !== 'ok') continue;
      const key = this.emptyFindKey(step.target, dimension);
      if (!landed.line.includes('没看见')) {
        this.emptyFinds.delete(key);
        continue;
      }
      // A directional find may finish 64 blocks from its start. Count searches
      // from the origin so returning home does not erase the failed sweep.
      const pos = task.findOrigins?.get(stepIndex) ?? bot.entity.position;
      const prior = this.emptyFinds.get(key);
      const nearby = prior && now - prior.at <= EMPTY_FIND_WINDOW_MS
        && Math.hypot(pos.x - prior.from.x, pos.y - prior.from.y, pos.z - prior.from.z)
          < EMPTY_FIND_REGION_DISTANCE;
      const count = nearby ? prior.count + 1 : 1;
      this.emptyFinds.set(key, {
        count, at: now, until: count >= 3 ? now + EMPTY_FIND_HOLD_MS : 0,
        from: nearby ? prior.from : { x: pos.x, y: pos.y, z: pos.z },
      });
      if (this.emptyFinds.size > 64) this.emptyFinds.delete(this.emptyFinds.keys().next().value!);
    }
  }

  private storageIntentsOf(steps: readonly SkillCall[], at: number) {
    // 开窗前可以有 goto，开窗后也可能连续存多样物品；逐步找实际来源，
    // 才能识别「开包→取出→开包→存回」及夹着其他存物步骤的倒货循环。
    const bot = this.opts.getBot();
    const pos = bot?.entity?.position;
    if (!bot || !pos) return [];
    let source = 'local';
    const intents: typeof this.storageIntents = [];
    for (const step of steps) {
      if (step.skill === 'use') {
        source = step.item ? `item:${step.item.toLowerCase()}`
          : step.at ? `block:${JSON.stringify(step.at)}` : 'local';
      } else if (step.skill === 'chat' && step.text.startsWith('/')) {
        source = `command:${step.text.toLowerCase()}`;
      } else if ((step.skill === 'take' || step.skill === 'stow') && step.item) {
        const fromOpen = step.skill === 'take' ? step.from === 'open' : step.into === 'open';
        if (fromOpen && source === 'local') continue;
        intents.push({ kind: step.skill, item: step.item, source: fromOpen ? source : 'local',
          at, x: pos.x, y: pos.y, z: pos.z, dimension: normalizeDimension(dimensionOf(bot)) });
      }
    }
    return intents;
  }

  /** A take followed by an equal or smaller stow into the same container frees no bag slot. */
  private storageCycleNote(steps: readonly SkillCall[]): string | null {
    const bot = this.opts.getBot();
    if (!bot || steps.some((step) => step.skill === 'compact')) return null;
    const containerAt = (at: Anchor): string | null => {
      try {
        const p = resolveAt(bot, at);
        return `block:${normalizeDimension(dimensionOf(bot))}:${p.x},${p.y},${p.z}`;
      } catch { return null; }
    };
    let opened: string | null = null;
    const taken = new Map<string, Array<{ source: string; count: number }>>();
    for (const step of steps) {
      if (step.skill === 'use') {
        opened = step.at ? containerAt(step.at) : step.item ? `item:${step.item.toLowerCase()}` : null;
      } else if (step.skill === 'chat' && step.text.startsWith('/')) {
        opened = `command:${step.text.toLowerCase()}`;
      } else if (step.skill === 'take' && step.item) {
        const source = step.at ? containerAt(step.at) : step.from === 'open' ? opened : null;
        if (source) taken.set(step.item, [...(taken.get(step.item) ?? []),
          { source, count: step.count ?? 1 }]);
      } else if (step.skill === 'stow') {
        const destination = step.at ? containerAt(step.at) : step.into === 'open' ? opened : null;
        const prior = taken.get(step.item) ?? [];
        if (destination && prior.length > 0 && prior.every((part) => part.source === destination)
          && prior.reduce((sum, part) => sum + part.count, 0) >= step.count) {
          return `本单从同一容器取出${zhName(step.item)}又存回不多于取出的数量，无法保证随身净腾出一格。取存也可能用于核对、重新分堆或整理；实际空槽变化须在执行后核验`;
        }
      }
    }
    return null;
  }

  private storageOscillationNote(steps: readonly SkillCall[], at: number): string | null {
    for (const next of this.storageIntentsOf(steps, at)) {
      const recent = this.storageIntents.filter(entry => at - entry.at < 30_000
        && entry.item === next.item && entry.source === next.source
        && entry.dimension === next.dimension
        && Math.hypot(entry.x - next.x, entry.y - next.y, entry.z - next.z) <= 5);
      if (recent.at(-1)?.kind === 'take' && next.kind === 'stow') {
        return `同一来源的${zhName(next.item)}最近提交过取出后存回的意图；这不证明已经执行或没有整理用途，实际空格变化在执行后核验`;
      }
    }
    return null;
  }

  private noteStorageIntent(steps: readonly SkillCall[], at: number): void {
    const intents = this.storageIntentsOf(steps, at);
    if (intents.length === 0) return;
    this.storageIntents = this.storageIntents.filter((entry) => at - entry.at < 30_000);
    this.storageIntents.push(...intents);
    if (this.storageIntents.length > 32) this.storageIntents.splice(0, this.storageIntents.length - 32);
  }

  /** A solitary immediate flee must have the same threat as its first
   * execution tick. An expired alert cannot cancel unfinished work. */
  private expiredFleeNote(steps:readonly SkillCall[],mode:QueueMode):string|null {
    const first=steps[0];
    if(mode!=='now'||steps.length!==1||first?.skill!=='flee'||(first.posture&&first.posture!=='auto'))return null;
    if(!this.task&&!this.frozen&&!this.queue.length&&!this.checkpointDrain)return null;
    const bot=this.opts.getBot();
    if(!bot?.entity?.position||!bot.entities||isAnyBoatEntityName(vehicleOf(bot)?.name))return null;
    const nearest=nearestHostileTo(bot,bot.entity.position);
    if(nearest&&nearest.d<=FLEE_THREAT_RADIUS)return null;
    return '眼下没有满足 flee 距离的敌人，当前任务和队列保留。遇到新的近身威胁可立即避险。';
  }

  private duplicateEscapeNote(steps: readonly SkillCall[]): string | null {
    const first = steps[0];
    if (steps.length !== 1 || first?.skill !== 'flee' || (first.posture && first.posture !== 'auto')) return null;
    const task = this.task;
    if (task && !task.flag.aborted && task.escape.active && task.steps[task.stepIndex]?.skill === 'flee') {
      return `任务 #${task.id} 已在撤离，保留原路线与时限，不追加或重启 flee。等原任务回执再判断。`;
    }
    if (!this.opts.activeRetreat?.()) return null;
    return '自动撤离正在执行，未重启 flee，挂起任务保留。待脱离或受阻再判断，不用逐次加大距离。';
  }

  /** 自主战斗已在实际交战同一目标时，不接受多余的单步 attack 自抢占当前挥砍与挂起任务。 */
  private duplicateActiveCombatAttackNote(steps: readonly SkillCall[]): string | null {
    if (steps.length !== 1) return null;
    const first = steps[0];
    if (first?.skill !== 'attack') return null;
    const match = this.opts.activeCombatMatch?.(first) ?? null;
    if (!match) return null;
    return `自主战斗已在与${zhEntity(match.targetName)}(#${match.targetId})交战中，保留当前动作与挂起任务。相同打法无需重发 attack；战后按原断点续做并送达回执。`;
  }

  /** An immediate attack needs a current target before it may cancel unrelated work. */
  private immediateAttackTargetNote(steps: readonly SkillCall[], mode: QueueMode): string | null {
    const first = steps[0];
    if (mode !== 'now' || first?.skill !== 'attack') return null;
    const bot = this.opts.getBot();
    if (!bot?.entity) return null;
    const target = visibleAttackTarget(bot, first.target, first.entityId, 32);
    if (!target && /^(?:nearest[_-]?(?:hostile|enemy|mob)|@e|@p)$/i.test(first.target)) {
      return 'target 是可见实体的实际类型或玩家名，不解析选择器。用现场精确英文类型，可另传 entityId；未执行，保留当前任务。';
    }
    return target ? null : `附近 32 格内没看见${zhEntity(first.target)}；即时攻击没有可执行目标，本次不打断当前任务或撤销待办。目标出现后再按现场决定`;
  }

  /** Candidates identify visible containers only. Never open one or infer its contents. */
  private storageAlternativeNote(bot: Bot, wrong: Cell, intent: 'take' | 'stow' = 'stow'): string {
    const visible: string[] = [];
    const range = intent === 'take' ? 6 : 32;
    try {
      for (const spot of findContainers(bot, range)) {
        if (spot.d > range || (spot.x === wrong.x && spot.y === wrong.y && spot.z === wrong.z)
          || !CONTAINER_FIND.includes(spot.name) || !observedBlock(bot, spot)) continue;
        visible.push(`${zhName(spot.name)}(${spot.x},${spot.y},${spot.z})`);
        if (visible.length === 3) break;
      }
    } catch { return '本次无法确认附近容器，稍后用 find target:"chest" 核对实际方块坐标'; }
    if (visible.length) return `附近实际看见的容器: ${visible.join('、')}；请先核验${intent === 'take' ? '物品' : '容量'}与访问权限，不要逐格猜坐标`;
    if (intent === 'take') return '先用 find target:"chest" 核对实际方块坐标，勿逐格猜';
    const known = knownChestNote(bot, this.chestBook());
    return known
      ? `32 格内没观察到容器；${known}。先去现场核验，不要逐格猜坐标`
      : '32 格内没观察到容器；先寻找或制作并放置储物箱，不要逐格猜坐标';
  }

  private storageWindowNote(steps: readonly SkillCall[]): string | null {
    const bot = this.opts.getBot();
    if (!bot) return null;
    let canHaveOpenWindow = Boolean(bot.currentWindow);
    let current = bot.currentWindow;
    // Guard only a directly named, unchanged block or a still-open view. A
    // fresh standalone use remains available for checking changed permissions.
    const first = steps[0];
    if (first && (first.skill === 'take' || first.skill === 'stow'
      || (first.skill === 'use' && consumesStorageWindow(steps[1])))
      && first.at && absAnchor(first.at) && readOnlyObserved(bot, anchorCell(first.at), 30_000))
      return '刚核实该' + VIEW_ONLY_NOTE + '权限变化可单独 use 再看。原队列保留。';
    for (const step of steps) {
      if (current && (consumesStorageWindow(step) || step.skill === 'menu_click') && viewOnlyWindow(current.title))
        return VIEW_ONLY_NOTE + '原队列保留。';
      if (step.skill === 'stow' && step.at !== undefined && step.into === 'open') {
        return 'stow 的 at 与 into:open 只能选一个；原队列保留';
      }
      if (consumesStorageWindow(step) && !canHaveOpenWindow) {
        return '当前没有打开容器窗口；关箱按坐标直接 take/stow 加 at，省略 from/into。单独 use 后窗口会关闭；要用 "open" 则在同一单连续 use 和存取/整理；原队列保留';
      }
      if (step.skill === 'use' || (step.skill === 'chat' && step.text.startsWith('/'))) {
        canHaveOpenWindow = true;
        current = null;
      }
    }
    return null;
  }

  private storageAccessNote(steps: readonly SkillCall[]): string | null {
    const bot = this.opts.getBot();
    if (!bot || !steps.some((step) => step.skill === 'stow')) return null;
    let openedAt: { x: number; y: number; z: number } | null = null;
    for (const [stepIndex, step] of steps.entries()) {
      if (step.skill === 'use' && step.at) {
        try { openedAt = resolveAt(bot, step.at); }
        catch { openedAt = null; }
      }
      if (step.skill !== 'stow') continue;
      if (step.at !== undefined && step.into === 'open') {
        return 'stow 的 at 与 into:open 只能选一个';
      }
      if (step.at !== undefined) {
        try {
          const target = resolveAt(bot, step.at);
          const position = new Vec3(target.x, target.y, target.z);
          // 目标已在身边时先看真实方块；不要为了一个不可确认的箱子反复穿门寻路。
          // 若本单会先造容器，执行时再核验，不能用施工前的空气误拒收。
          if (!steps.some((part) => part.skill === 'build')
            && bot.entity?.position?.distanceTo(position) <= 16
            && typeof bot.blockAt === 'function') {
            const block = bot.blockAt(position);
            if (!block) {
              return `指定位置 (${target.x},${target.y},${target.z}) 附近方块尚不可读，容器是否存在仍未知；${this.storageAlternativeNote(bot, target)}`;
            }
            if (!CONTAINER_FIND.includes(block.name)) {
              this.chestBook()?.forget(dimensionOf(bot), target);
              return `指定位置 (${target.x},${target.y},${target.z}) 实际是${zhName(block.name)}，不是储物箱；${this.storageAlternativeNote(bot, target)}`;
            }
          }
          const earlier = steps.slice(0, stepIndex);
          const full = this.recentFullChestNote(bot, target, step.item, step.count, earlier);
          if (full) return full;
          const reason = storageHistoryNote(bot, target,
            this.plannedFreeSlots(bot, target, earlier) > 0 ? undefined : step.item);
          if (reason) return `指定容器历史：${reason}；本次重新核验${zhName(step.item)}的存入条件`;
        } catch { /* 坐标读数待执行时确认 */ }
        continue;
      }
      if (step.into === 'open' && openedAt) {
        const earlier = steps.slice(0, stepIndex);
        const full = this.recentFullChestNote(bot, openedAt, step.item, step.count, earlier);
        if (full) return full;
        const reason = storageHistoryNote(bot, openedAt,
          this.plannedFreeSlots(bot, openedAt, earlier) > 0 ? undefined : step.item);
        if (reason) return `指定容器历史：${reason}；本次重新核验${zhName(step.item)}的存入条件`;
      }
      if (step.into !== 'open') {
        const found = findContainers(bot, 32);
        if (found.length > 0 && found.every((spot) => storageHistoryNote(bot, spot, step.item))) {
          return `附近容器都有访问或存入失败历史；记录只用于安排尝试顺序，本次仍可重新开窗核验`;
        }
      }
    }
    return null;
  }

  /** 开旧箱前核对现场，避免账本残影把空手右键引向已经消失的容器。 */
  private staleKnownContainerUseNote(steps: readonly SkillCall[]): string | null {
    const bot = this.opts.getBot();
    if (!bot?.entity?.position || typeof bot.blockAt !== 'function') return null;
    for (const step of steps) {
      if (step.skill !== 'use' || !step.at || step.item) continue;
      let target: { x: number; y: number; z: number };
      try { target = resolveAt(bot, step.at); }
      catch { continue; }
      const dimension = dimensionOf(bot);
      const chests = this.chestBook();
      if (!chests?.get(dimension, target)) continue;
      const position = new Vec3(target.x, target.y, target.z);
      if (bot.entity.position.distanceTo(position) > 16) continue;
      const block = bot.blockAt(position);
      if (!block || CONTAINER_FIND.includes(block.name) || FURNACE_KINDS.has(block.name)) continue;
      chests.forget(dimension, target);
      return `账本里的容器 (${target.x},${target.y},${target.z}) 现场已是${zhName(block.name)}；已清除过期记录；当前操作仍按实际方块核验`;
    }
    return null;
  }

  /** A named take target must agree with loaded block data and a fresh window read. */
  private takeEvidenceNote(steps: readonly SkillCall[], now: number): {
    text: string; retryAfterMs: number; step: Extract<SkillCall, { skill: 'take' }>;
    proof: 'not-container' | 'missing-item' | 'recent-miss';
  } | null {
    const bot = this.opts.getBot();
    if (!bot?.entity?.position || typeof bot.blockAt !== 'function') return null;
    for (const [index, step] of steps.entries()) {
      if (step.skill !== 'take' || !step.at) continue;
      // Earlier construction or item use may change this block or its contents.
      if (steps.slice(0, index).some((before) => before.skill === 'build'
        || before.skill === 'excavate' || before.skill === 'tunnel'
        || (before.skill === 'use' && Boolean(before.item))
        || before.skill === 'stow')) continue;
      let target: Cell;
      try { target = resolveAt(bot, step.at); }
      catch { continue; }
      if (Math.hypot(bot.entity.position.x - target.x, bot.entity.position.y - target.y,
        bot.entity.position.z - target.z) > 16) continue;
      const block = bot.blockAt(new Vec3(target.x, target.y, target.z));
      if (!block) continue; // An unloaded chunk is unknown, not proof of absence.
      if (!CONTAINER_FIND.includes(block.name) && !FURNACE_KINDS.has(block.name)
        && block.name !== 'brewing_stand') {
        this.chestBook()?.forget(dimensionOf(bot), target);
        const pos = bot.entity.position;
        const feet = target.x === Math.floor(pos.x) && target.y === Math.floor(pos.y) && target.z === Math.floor(pos.z);
        const cue = feet ? '这里是自己脚下的格子。query_anchor 是观察原点，不能据此认定箱位。' : '';
        return { text: `目标格 (${target.x},${target.y},${target.z}) 当前是${zhName(block.name)}，不是可取物容器。${index === 0 ? carriedTakeNote(bot, step.item, step.pick) : ''}${cue}${this.storageAlternativeNote(bot, target, 'take')}；本单不入队，原队列保留`,
          retryAfterMs: 8_000, step, proof: 'not-container' };
      }
      if (!step.item) continue;
      const book = this.chestBook();
      const rec = book?.latestContents?.(dimensionOf(bot),target) ?? book?.get(dimensionOf(bot),target);
      const explicitSourceOnly = !step.pick && !bot.currentWindow && steps.slice(0,index).every(s=>s.skill==='goto')
        && Array.isArray(step.at) && step.at.length === 3 && step.at.every(Number.isSafeInteger);
      // An earlier step in a plan can outlast the next furnace unit.
      if (rec?.furnace && index > 0) continue;
      const remaining = explicitSourceOnly && rec?.name === block.name ? takeMissRemaining(bot,rec,step.item,now) : 0;
      if (remaining && rec?.furnace) return {
        proof:'recent-miss', retryAfterMs:remaining, step,
        text:`刚核对过炉子 (${target.x},${target.y},${target.z})，当时输出槽空。按当时炉火和进度，约 ${Math.ceil(remaining / 1000)} 秒后再核对下一件。`
          + '未重开、未取物，保留原队列。先做别的，不要重复投料；已有新情况可用 use（不加 open）复查。'
      };
      if (remaining) return {
        proof:'recent-miss', retryAfterMs:remaining, step,
        text:'刚开窗核对过该箱，未取到 '+step.item+'。未重走或重开，原队列保留。'
          +takeShortageText(bot,book,step.item,now)+'若已补货，可单独 use 开箱复查；窗口更新即可取。'
      };
      if (!rec?.observedAt || now - rec.observedAt > 30_000 || hasItem(rec, step.item, bot?.registry)) continue;
      return { text: `容器 (${target.x},${target.y},${target.z}) 上次开窗未见${zhName(step.item)}；这不是当前内容的确认，本次开窗会重新核验`,
        retryAfterMs: 8_000, step, proof: 'missing-item' };
    }
    return null;
  }

  /** Only reject proven recipe/identity errors throughout a batch; stock may change before execution. */
  private impossibleCraftStartNote(steps: readonly SkillCall[], mode: QueueMode): CraftCheckFailure | null {
    const bot = this.opts.getBot();
    for (const [index, step] of steps.entries()) {
      if (bot && step.skill === 'eat' && step.item && this.opts.precheck?.() !== false
        && Object.keys(bot.registry?.foodsByName ?? {}).length > 0
        && bot.registry?.itemsByName?.[nativeFoodId(step.item)] && !bot.registry?.foodsByName?.[nativeFoodId(step.item)]
        && !DRINKABLES[nativeFoodId(step.item)]) {
        return craftCheckFailure(index,'eat.notFood',`第 ${index + 1} 步${notFoodText(bot, nativeFoodId(step.item))}；本单未入队，原队列保留`);
      }
      if (step.skill === 'craft' && step.grid && step.item) {
        return craftCheckFailure(index,'craft.conflict',`合成同时写了 item 和 grid；实际只会按 grid 摆，item 会被忽略。若要做${zhName(step.item)}，只写 item 走官方配方；若要试自摆配方，只写 grid。原队列保留`);
      }
      if (bot?.registry?.itemsByName && this.opts.precheck?.() !== false && step.skill === 'craft' && step.grid) {
        const unknown = step.grid.flat().find(name => name && !registeredCraftItem(bot, name));
        if (unknown) return craftCheckFailure(index,'craft.unknownItem',`${unknownCraftItemText(bot, unknown)}先核对 ID 再提交；原队列保留`);
      }
      if (bot?.registry?.itemsByName && this.opts.precheck?.() !== false && step.skill === 'craft' && !step.grid) {
        const def = craftItemDef(bot, step.item ?? '');
        if (!def) return craftCheckFailure(index,'craft.unknownItem',`第 ${index + 1} 步${unknownCraftItemText(bot, step.item ?? '')}先核对 ID 再提交；原队列保留`);
        // Smithing has its own station path; tagged crafting can supply a
        // recipe absent from minecraft-data. A custom grid has no assumed
        // output. None of these is a missing ordinary crafting recipe.
        if (!smithingInputs(def.name) && !taggedCraftChoice(bot, def.name) && typeof bot.recipesAll === 'function') {
          try {
            const all = bot.recipesAll(def.id, null, true as never);
            if (Array.isArray(all) && all.length === 0) {
              return craftCheckFailure(index,'craft.recipeMissing',`第 ${index + 1} 步${missingCraftRecipeText(def.name)}本单未入队，前面的步骤也未执行；原队列保留`);
            }
          } catch { /* An unavailable recipe reader is unknown, not an empty recipe table. */ }
        }
      }
    }
    const waitsForPriorTask = mode !== 'now' && !!(this.task || this.frozen ||
      (mode === 'append' && this.queue.length) || this.checkpointDrain);
    if (!waitsForPriorTask) {
      const reuse = this.recentGearNote(steps);
      if (reuse) return craftCheckFailure(0, 'craft.recentStock', reuse);
    }
    return this.craftStockStartNote(steps, waitsForPriorTask);
  }

  // A positive bag delta can satisfy a need without proving who crafted
  // anything. Keep that distinction even across a combat interruption.
  private rememberReusableCraft(bot: Bot, start: CraftBaseline | undefined, index: number, step: SkillCall): void {
    if (step.skill !== 'craft' || step.grid || !step.item || step.count !== 1 || !start
        || this.opts.inventorySynced?.() !== true || this.opts.getBot() !== bot) return;
    const stock = resumeCraftStock(bot, start, index, this.executionEpoch);
    if (!stock || stock.delta < 1 || (stock.item !== 'crafting_table' && !maxDurabilityOf(stock.item))) return;
    this.recentGear.delete(stock.item);
    this.recentGear.set(stock.item, { start, held: stock.held, at: Date.now() });
    if (this.recentGear.size > 8) this.recentGear.delete(this.recentGear.keys().next().value!);
  }

  private recentGearNote(steps: readonly SkillCall[]): string | null {
    const step = steps[0];
    if (!this.recentGear.size || steps.length !== 1 || step?.skill !== 'craft' || !step.item || step.grid
        || step.count !== 1 || this.opts.precheck?.() === false) return null;
    const bot = this.opts.getBot();
    if (!bot?.inventory || this.opts.inventorySynced?.() !== true) return null;
    const name = craftItemDef(bot, step.item)?.name;
    if (!name) return null;
    const prior = this.recentGear.get(name);
    if (!prior) return null;
    const elapsed = Date.now() - prior.at;
    const stock = resumeCraftStock(bot, prior.start, prior.start.index, this.executionEpoch);
    if (elapsed < 0 || elapsed > 180_000 || (stock && stock.held < prior.held)) {
      this.recentGear.delete(name);
      return null;
    }
    if (!stock) return null;
    if (step.expect && 'has' in step.expect && step.expect.has.count > stock.held
        && craftItemDef(bot, step.expect.has.item)?.name === name) return null;
    let reserved: number;
    try {
      // The goal floor may already include the delivery requirement.
      reserved = Math.max(0, this.opts.materialFloor?.(name) ?? 0, this.opts.deliveryStock?.().get(name) ?? 0);
    } catch { return null; } // an optional ledger cannot establish free stock
    const available = bot.inventory.items().reduce((n, stack) => {
      if (stack.name !== name) return n;
      const d = readDurability(stack);
      return n + (d && d.left <= d.max / 4 ? 0 : stack.count);
    }, 0);
    if (!(available > reserved)) return null;
    const need = JSON.stringify({ has: { item: name, count: stock.held + 1 } });
    return zhName(name) + '（' + name + '）刚有入包记录，当前随身 ' + stock.held
      + '，扣除预留及低耐久后可用 ' + (available - reserved)
      + '。先用现成的，未再扣料或记制作进度。若确要另外做一件，在 craft 步里加 expect:' + need + '。';
  }

  private craftStockStartNote(steps: readonly SkillCall[], waitsForPriorTask: boolean): CraftCheckFailure | null {
    const bot = this.opts.getBot();
    // Discarding cannot supply a missing ingredient. Check the dependent craft before
    // starting irreversible discards. Other prefixes may acquire materials.
    const index = steps.findIndex(step => step.skill !== 'toss');
    const first = steps[index];
    if (!bot || first?.skill !== 'craft' || this.opts.precheck?.() === false) return null;
    const afterDiscard = index > 0;
    if (afterDiscard && steps.slice(0, index).some(step => step.skill === 'toss' && (step.target || step.at))) return null;
    if (afterDiscard && (waitsForPriorTask ||
      !inventoryReadConfirmed(bot) || (bot.currentWindow ?? bot.inventory).selectedItem)) return null;
    const position = afterDiscard ? `第 ${index + 1} 步（前面的丢弃未执行）` : '第一步';
    if (first.grid) {
      if (!inventoryReadConfirmed(bot) || (bot.currentWindow ?? bot.inventory).selectedItem) return null;
      // A queued task may still supply ingredients before this task starts.
      if (waitsForPriorTask) return null;
      if (afterDiscard && recentlyEmptyCraftGrid(bot, first.grid)) {
        return craftCheckFailure(index,'craft.emptyGrid',`${position}自摆合成：这个摆法刚才在本世界的产出槽没有返回物品。换一种丢弃物不会改变摆法；先查配方，若有新依据也可以单独试摆。原队列保留`);
      }
      const needed = new Map<string, number>();
      for (const name of first.grid.flat()) {
        if (!name) continue;
        const key = registeredCraftItem(bot, name)?.name ?? name;
        needed.set(key, (needed.get(key) ?? 0) + 1);
      }
      const stock = playerInvIn(bot, bot.currentWindow).items();
      const countOf = (name: string) => stock.reduce((sum, item) => sum + (item.name === name ? item.count : 0), 0);
      const missing = [...needed].filter(([name, count]) => countOf(name) < count)
        .map(([name, count]) => `${zhName(name)}要 ${count} 个,包里 ${countOf(name)} 个`);
      return missing.length > 0
        ? craftCheckFailure(index,'craft.short',`${position}自摆合成当前做不了：${missing.join('；')}。先取得材料或换格子，再提交整单；原队列保留`)
        : null;
    }
    const hit = precheckSteps(bot, [first], this.precheckDeps(bot))[0]?.note;
    if (hit?.level !== 'hard' || !['craft.short', 'craft.unknownItem'].includes(hit.rule)) return null;
    const product = first.item ? craftItemDef(bot, first.item) : null;
    if (hit.rule === 'craft.short' && product) {
      // A preceding job may still supply missing inputs. Do not let ownership
      // of the output bypass the check for an immediate replacement.
      if (waitsForPriorTask) return null;
      const why = craftShortageWithStock(bot, this.opts, product, first.count, hit.text);
      return craftCheckFailure(index, 'craft.short', `${position}合成当前做不了：${why.replace(/[。；]$/u, '')}。原队列保留`);
    }
    return craftCheckFailure(index, hit.rule === 'craft.short' ? 'craft.short' : 'craft.unknownItem', `${position}合成当前做不了：${hit.text}。先取得材料或换配方，再提交整单；原队列保留`);
  }

  /** 账本合并了同类槽位；仅计入能保证腾出的格数，再扣除本单先前存物。 */
  private plannedFreeSlots(bot: Bot, target: { x: number; y: number; z: number },
    earlierSteps: readonly SkillCall[]): number {
    const rec = this.chestBook()?.get(dimensionOf(bot), target);
    if (!rec?.observedAt || Date.now() - rec.observedAt > 120_000) return 0;
    let openedAt: { x: number; y: number; z: number } | null = null;
    const taken = new Map<string, number>();
    const credited = new Map<string, number>();
    let free = 0;
    for (const step of earlierSteps) {
      if (step.skill === 'use' && step.at) {
        try { openedAt = resolveAt(bot, step.at); }
        catch { openedAt = null; }
      }
      let from: { x: number; y: number; z: number } | null = null;
      if ('at' in step && step.at) {
        try { from = resolveAt(bot, step.at); }
        catch { /* not a known container yet */ }
      } else if ((step.skill === 'take' && step.from === 'open')
        || (step.skill === 'stow' && step.into === 'open')) from = openedAt;
      if (!from || from.x !== target.x || from.y !== target.y || from.z !== target.z) continue;
      if (step.skill === 'take' && step.item) {
        const total = rec.items.filter((stack) => matchItemName(step.item!, stack.name, bot?.registry))
          .reduce((sum, stack) => sum + stack.count, 0);
        if (total <= 0) continue;
        const stackMax = bot.registry.itemsByName?.[step.item]?.stackSize ?? 64;
        const next = Math.min(total, (taken.get(step.item) ?? 0) + (step.count ?? 1));
        taken.set(step.item, next);
        const guaranteed = stackMax === 1 ? next
          : next >= total ? Math.ceil(total / stackMax) : 0;
        free += guaranteed - (credited.get(step.item) ?? 0);
        credited.set(step.item, guaranteed);
      } else if (step.skill === 'stow' && step.item) {
        const stackMax = bot.registry.itemsByName?.[step.item]?.stackSize ?? 64;
        free -= Math.ceil((step.count ?? 1) / stackMax);
      }
    }
    return free;
  }

  /** 刚开窗证实已满的箱子，只有同一单保证腾格时才允许接着存。 */
  private recentFullChestNote(bot: Bot, target: { x: number; y: number; z: number },
    item: string, count: number, earlierSteps: readonly SkillCall[]): string | null {
    if (earlierSteps.some((step) => step.skill === 'build')) return null;
    const rec = this.chestBook()?.get(dimensionOf(bot), target);
    if (!rec?.observedAt || Date.now() - rec.observedAt > 120_000
      || rec.slots <= 0) return null;
    // A cross-container transfer first increases the carried count. Do not take
    // that stack out when a recent destination snapshot proves the requested
    // amount cannot fit, even if a smaller partial merge would still succeed.
    const transfer = earlierSteps.some((step) => step.skill === 'take'
      && !!step.item && matchItemName(step.item, item, bot?.registry));
    if (transfer && this.plannedFreeSlots(bot, target, earlierSteps) <= 0) {
      const stackMax = bot.registry.itemsByName?.[item]?.stackSize ?? 64;
      const otherMinSlots = rec.items.filter((stack) => !matchItemName(item, stack.name, bot?.registry))
        .reduce((slots, stack) => slots + Math.ceil(stack.count
          / (bot.registry.itemsByName?.[stack.name]?.stackSize ?? 64)), 0);
      const itemCount = rec.items.filter((stack) => matchItemName(item, stack.name, bot?.registry))
        .reduce((sum, stack) => sum + stack.count, 0);
      // Merged records may hide several partial stacks. This is an upper bound
      // on possible room, so rejecting below it cannot mistake a usable box for full.
      const upperRoom = Math.max(0, (rec.slots - otherMinSlots) * stackMax - itemCount);
      if (upperRoom < count) {
        return `目标箱子 (${target.x},${target.y},${target.z}) 最近开窗读数最多只能再容纳${zhName(item)}×${upperRoom}，本单计划从别处取出后存入×${count}；旧读数不足以保证能容纳整批，本次执行仍需重新开窗核验`;
      }
    }
    if (rec.usedSlots < rec.slots) return null;
    // 同名物品可能有可并堆的槽；无法确认 NBT 相同时保守放行，执行时再核对。
    const stackMax = bot.registry.itemsByName?.[item]?.stackSize ?? 64;
    if (hasRoom(rec, item, stackMax, bot?.registry)) return null;
    const free = this.plannedFreeSlots(bot, target, earlierSteps);
    const needed = Math.ceil(count / stackMax);
    if (free >= needed) return null;
    const before = earlierSteps.filter((step) => step.skill === 'take');
    const hint = before.length > 0
      ? `本单前序取物扣除已计划存物后只保证空出 ${Math.max(0, free)} 格，本步至少需 ${needed} 格；只从一堆取走一件通常仍占原格。`
      : '只从一堆取走一件通常仍占原格。';
    return `指定箱子 (${target.x},${target.y},${target.z}) 最近开窗证实已满 ${rec.usedSlots}/${rec.slots} 格，且没有${zhName(item)}可并堆；${hint}这些是上次容量与本单计划，不能替代本次开窗读数`;
  }

  private openStorageKey(steps: readonly SkillCall[]): string | null {
    if (!steps.some((step) => step.skill === 'stow' && step.into === 'open')) return null;
    const opener = steps.find((step) => step.skill === 'chat' && step.text.startsWith('/'))
      ?? steps.find((step) => step.skill === 'use');
    return JSON.stringify(opener ?? { skill: 'open' });
  }

  private fullOpenStorageNote(steps: readonly SkillCall[], now: number): string | null {
    for (const [key, entry] of this.fullOpenStorageFailures) {
      if (now - entry.at >= 120_000) this.fullOpenStorageFailures.delete(key);
    }
    const key = this.openStorageKey(steps);
    const entry = key ? this.fullOpenStorageFailures.get(key) : null;
    if (!entry || entry.count < 2) return null;
    const firstStow = steps.findIndex((step) => step.skill === 'stow' && step.into === 'open');
    const before = steps.slice(0, firstStow);
    const opener = before.reduce((last, step, index) => step.skill === 'use'
      || (step.skill === 'chat' && step.text.startsWith('/')) ? index : last, -1);
    // Earlier changes to this window invalidate its old capacity failure.
    // The transfer still checks the live slots and reports insufficient room.
    if (before.slice(opener + 1).some((step) => step.skill === 'compact'
      || (step.skill === 'organize' && step.target === 'open')
      || (step.skill === 'take' && step.from === 'open'))) return null;
    return `同一打开方式的容器最近 ${entry.count} 次存入都因没有空位失败；换物品不会腾出格子。本次开窗仍须重读容量，先前失败不证明现在仍满。上次:${entry.why}`;
  }

  /** Toss cannot select safely among ambiguous custom variants. */
  private protectedTossNote(steps: readonly SkillCall[]): string | null {
    const bot = this.opts.getBot();
    if (!bot) return null;
    for (const step of steps) {
      if (step.skill !== 'toss') continue;
      const note = protectedTossItem(bot, step.item, step.pick, step.count);
      if (note) return `${note}；原队列保留`;
    }
    return null;
  }

  /** Validate the urgent first step before it can interrupt a retreat or task. */
  private immediateCursorTossNote(steps: readonly SkillCall[], mode: QueueMode): string | null {
    const step = steps[0];
    if (mode !== 'now' || step?.skill !== 'toss' || step.cursor !== true) return null;
    const bot = this.opts.getBot();
    return bot ? cursorTossIssue(bot, step) : null;
  }

  private reacquiredTossNote(steps: readonly SkillCall[]): string | null {
    const bot = this.opts.getBot();
    if (!bot) return null;
    for (const step of steps) {
      if (step.skill !== 'toss' || step.target || step.at!==undefined || step.pick || step.cursor) continue;
      const note = reacquiredTossNote(bot, step.item);
      if (note) return `${note}；原队列保留`;
    }
    return null;
  }

  /** 空闲时已达成的单步 goto 直接返回事实，不创建任务或投递完成事件。 */
  private satisfiedGotoReceipt(steps: readonly SkillCall[]): string | null {
    if (this.task || this.frozen || this.queue.length > 0
      || this.holdReason() !== null || this.opts.busyWith?.()) return null;
    const call = steps.length === 1 ? steps[0] : undefined;
    const bot = this.opts.getBot();
    if (!bot?.entity?.position || call?.skill !== 'goto' || call.dryRun || call.expect
      || (call.dimension && worldDimensionOf(bot) !== normalizeDimension(call.dimension))) return null;
    const p = bot.entity.position;
    const here = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) };
    const resolved = resolveAnchors([call.at], here);
    if (!Array.isArray(resolved)) return null;
    const target = resolved[0];
    if (!travelGoalReached(bot, gotoArrivalGoal(call, target))) return null;
    const where = call.groundY ? `水平 (${target.x},${target.z})` : cellText(target);
    return `goto 已达成：当前位置已满足目标 ${where} 的寻路到达条件，实测脚下 ${cellText(here)}${gotoArrivalNote(call, target, here)}；`
      + '本次无移动、未创建新任务。' + (call.groundY ? '要站上指定格，核对安全脚位后用三维 at:[x,y,z] 和 exact:true。' : '');
  }

  /** 同目标、位置与移动前提未变时，十五秒内重复提交不会增加位移。 */
  private repeatStationaryGotoNote(
    steps: readonly SkillCall[],
    bot: Bot | null,
    now: number,
  ): string | null {
    for (const [key, at] of this.recentGotoRequests) {
      if (now - at >= 15_000) this.recentGotoRequests.delete(key);
    }
    if (steps.length !== 1 || steps[0].skill !== 'goto') return null;
    const same = [this.task, this.frozen, ...this.queue].find(
      (task) => task !== null && task.steps.length === 1
        && task.steps[0].skill === 'goto'
        && JSON.stringify(task.steps[0]) === JSON.stringify(steps[0]),
    );
    if (same) {
      return `同一个 goto 已在任务#${same.id} 执行或排队；新单未接，原队列保留。等那单的结局再判断`;
    }
    const pos = bot?.entity?.position;
    if (!bot || !pos) return null;
    const here = `${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`;
    const movement = flightState(bot).flying ? 'flying' : 'ground';
    const key = `${JSON.stringify(steps[0])}@${worldDimensionOf(bot)}:${here}:${movement}:${sneakDeparture(bot, steps[0].posture)}`;
    if (this.recentGotoRequests.has(key)) {
      return `同一个 goto 刚从 (${here}) 提交过，目前仍在同一格；这只记录请求和位置，未证明本次路径或现场仍相同`;
    }
    this.recentGotoRequests.set(key, now);
    return null;
  }

  private unmovedFindKey(step: Extract<SkillCall, { skill: 'find' }>, dimension: string): string {
    return JSON.stringify({ target: step.target, direction: step.direction, dimension });
  }

  private unmovedFindNote(steps: readonly SkillCall[], now: number): string | null {
    const bot = this.opts.getBot();
    const pos = bot?.entity?.position;
    if (!bot || !pos) return null;
    for (const [key, entry] of this.unmovedFindHits) {
      if (now - entry.at > 120_000) this.unmovedFindHits.delete(key);
    }
    const i = steps.findIndex((step) => step.skill === 'find' && step.direction !== undefined);
    if (i < 0) return null;
    const find = steps[i] as Extract<SkillCall, { skill: 'find' }>;
    const prior = this.unmovedFindHits.get(this.unmovedFindKey(find, worldDimensionOf(bot)));
    if (!prior || Math.hypot(pos.x - prior.from.x, pos.z - prior.from.z) > 4
      || Math.abs(pos.y - prior.from.y) > 3) return null;
    // 前序移动可能改变观察现场；只有已满足实际到达条件的 goto 才能当成原地重找。
    if (steps.slice(0, i).some((step) => {
      if (step.skill === 'server_travel') return true;
      if (step.skill !== 'goto' || step.dryRun
        || (step.dimension && worldDimensionOf(bot) !== normalizeDimension(step.dimension))) return false;
      const resolved = resolveAnchors([step.at], { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) });
      return Array.isArray(resolved) && !travelGoalReached(bot, gotoArrivalGoal(step, resolved[0]));
    })) return null;
    return `刚才从这里朝${DIRECTION_ZH[find.direction!]}找${zhEntity(find.target)}时，出发点就命中同一可见目标，人并未沿指定方向走；上次没有行军进展，是否原地复查由调用方决定`;
  }

  private recordUnmovedFindHits(task: RunningTask): void {
    const bot = this.opts.getBot();
    const pos = bot?.entity?.position;
    if (!bot || !pos) return;
    for (const landed of task.stepLog) {
      const step = task.steps[landed.step - 1];
      if (step?.skill !== 'find' || !step.direction || landed.outcome !== 'ok'
        || !landed.line.includes('行军尚未发生')) continue;
      this.unmovedFindHits.set(this.unmovedFindKey(step, worldDimensionOf(bot)), {
        at: Date.now(), dimension: worldDimensionOf(bot),
        from: { x: pos.x, y: pos.y, z: pos.z },
      });
    }
    while (this.unmovedFindHits.size > 32) this.unmovedFindHits.delete(this.unmovedFindHits.keys().next().value!);
  }

  /** 从客户端当前可见的作物读坐标和 age；任何读不到的格都不推断为未成熟。 */
  private cropFindStamp(bot: Bot, step: Extract<SkillCall, { skill: 'find' }>): string | null {
    if (step.direction || CROP_MAX_AGE[step.target] === undefined) return null;
    const id = bot.registry?.blocksByName?.[step.target]?.id;
    if (id === undefined) return null;
    try {
      const radius = Math.min(step.distance ?? FIND_STATIC_MAX, FIND_STATIC_MAX);
      const hits = bot.findBlocks({ matching: [id], maxDistance: radius, count: 64 })
        .filter((p) => canSeeBlockAt(bot, p));
      if (hits.length === 0) return null;
      const reads = hits.map((p) => ({ p, age: cropAgeAt(bot, p) }));
      if (reads.some(({ age }) => !age || age.value >= age.max)) return null;
      return reads.map(({ p, age }) => `${p.x},${p.y},${p.z}:${age!.value}`)
        .sort().join(';');
    } catch { return null; }
  }

  private immatureFindKey(bot: Bot, step: Extract<SkillCall, { skill: 'find' }>): string {
    return `${worldDimensionOf(bot)}/${step.target}/${Math.min(step.distance ?? FIND_STATIC_MAX, FIND_STATIC_MAX)}`;
  }

  private immatureFindNote(steps: readonly SkillCall[], now: number): string | null {
    const i = steps.findIndex((step) => step.skill === 'find' && !step.direction
      && CROP_MAX_AGE[step.target] !== undefined);
    if (i < 0 || steps.slice(0, i).some((step) => step.skill !== 'goto')) return null;
    const bot = this.opts.getBot();
    const pos = bot?.entity?.position;
    const step = steps[i];
    if (!bot || !pos || step.skill !== 'find') return null;
    const key = this.immatureFindKey(bot, step);
    const prior = this.immatureFindHits.get(key);
    if (!prior || now - prior.at >= IMMATURE_FIND_HOLD_MS) return null;
    const intended = steps.slice(0, i).find((s): s is Extract<SkillCall, { skill: 'goto' }> => s.skill === 'goto');
    if (intended && Array.isArray(intended.at) && intended.at.every((n) => typeof n === 'number')
      && Math.hypot(Number(intended.at[0]) - prior.from.x, Number(intended.at[2]) - prior.from.z) >= 8) return null;
    if (Math.hypot(pos.x - prior.from.x, pos.z - prior.from.z) >= 8) return null;
    const current = this.cropFindStamp(bot, step);
    if (current !== prior.stamp) {
      this.immatureFindHits.delete(key);
      return null;
    }
    return `这片${zhName(step.target)}上次已看见，但都未成熟；坐标和生长阶段仍相同，本次可重读；此记录不禁止等待、观察或改用其他操作`;
  }

  private recordImmatureFindHits(task: RunningTask): void {
    const bot = this.opts.getBot();
    const pos = bot?.entity?.position;
    if (!bot || !pos) return;
    for (const landed of task.stepLog) {
      const step = task.steps[landed.step - 1];
      if (step?.skill !== 'find' || step.direction || CROP_MAX_AGE[step.target] === undefined
        || landed.outcome !== 'ok') continue;
      const key = this.immatureFindKey(bot, step);
      const stamp = this.cropFindStamp(bot, step);
      if (stamp) this.immatureFindHits.set(key, {
        at: Date.now(), stamp, from: { x: pos.x, y: pos.y, z: pos.z },
      });
      else this.immatureFindHits.delete(key);
    }
    while (this.immatureFindHits.size > 32) this.immatureFindHits.delete(this.immatureFindHits.keys().next().value!);
  }

  /** 对连续快速自停作限时受理兜底；坐标变化中的同一目的地也计入。 */
  private rapidStopKey(steps: readonly SkillCall[]): string {
    const lastGoto = [...steps].reverse().find(
      (step): step is Extract<SkillCall, { skill: 'goto' }> => step.skill === 'goto',
    );
    return lastGoto
      ? JSON.stringify({ skill: 'goto', at: lastGoto.at, dimension: lastGoto.dimension ?? null })
      : JSON.stringify(steps);
  }

  private rapidStopNote(steps: readonly SkillCall[], now: number): string | null {
    for (const [key, entry] of this.rapidStops) {
      if (entry.until <= now && entry.times.every((at) => now - at >= 20_000)) this.rapidStops.delete(key);
    }
    const entry = this.rapidStops.get(this.rapidStopKey(steps));
    if (!entry || entry.until <= now) return null;
    return `同一目的地最近被你连续快速叫停 ${entry.times.length} 次，停止记录不证明当前目的地无效，新的计划照常核验`;
  }

  private noteRapidStop(task: RunningTask, now: number): void {
    if (now - task.startedAt > 3_000) return;
    const key = this.rapidStopKey(task.steps);
    const prior = this.rapidStops.get(key);
    const times = [...(prior?.times ?? []).filter((at) => now - at < 20_000), now];
    this.rapidStops.set(key, { times, until: times.length >= 6 ? now + 120_000 : prior?.until ?? 0 });
  }

  /** 背包已同步确认且明确没有该建造材料时，在受理刻拒收必败的单材质 build，避免无谓抢占/取消原队列或零秒受阻。 */
  private missingBuildMaterialNote(steps: readonly SkillCall[], mode: QueueMode): string | null {
    if (mode !== 'now' && (this.task || this.frozen || this.queue.length > 0)) return null;
    const direct = steps.length === 1 && steps[0]?.skill === 'build' && !('blueprint' in steps[0]) ? steps[0] : null;
    const travelBuild = !direct && steps.length > 1
      && steps.at(-1)?.skill === 'build' && !('blueprint' in steps.at(-1)!)
      && steps.slice(0, -1).every((step) => step.skill === 'goto' || step.skill === 'server_travel')
      ? steps.at(-1) as Extract<SkillCall, { skill: 'build' }> & { material: string }
      : null;
    const planned = direct ?? travelBuild;
    if (!planned || planned.dryRun || /_(boat|raft)$/.test(planned.material)) return null;
    const bot = this.opts.getBot();
    if (!bot?.inventory?.items || !inventoryReadConfirmed(bot)) return null;
    if (invCount(bot, (name) => matchMaterialName(bot.registry, planned.material, name)) > 0) return null;
    const cells = shapeFootprint(bot, planned, this.opts.blueprints?.() ?? null);
    if (cells && cells.length > 0 && cells.every((cell) => {
      const block = blockAtCell(bot, cell);
      return !!block && matchPlacedMaterialName(bot, planned.material, block.name);
    })) return null;
    const finished = /^(?:minecraft:)?iron_block$/.test(planned.material) && stationInBag(bot,'anvil');
    if (finished) return '铁块已不在包里，本次未放置。'+finished+'若确需铁块，另行取材。';
    return `包里没有${zhName(planned.material)}，无法放置；原任务与队列保留。请先从箱子取料、合成或换现有材料后再提交`;
  }

  /** Resolve the same item as equipNamed, before a failed use can preempt work or leave a half-built support. */
  private missingUseItemNote(steps: readonly SkillCall[], mode: QueueMode): string | null {
    const first = steps[0];
    const paired = steps.length === 2 && first?.skill === 'build' && !('blueprint' in first) && !first.dryRun && !first.temporary;
    const use = paired ? steps[1] : first;
    if (use?.skill !== 'use' || !use.item || use.target || use.entityId !== undefined) return null;
    if (mode !== 'now' && (this.task || this.frozen || this.queue.length || this.checkpointDrain)) return null;
    const bot = this.opts.getBot();
    if (!bot?.inventory?.items || bot.currentWindow || bot.inventory.selectedItem || !inventoryReadConfirmed(bot)
      || invItemNamed(bot, use.item)) return null;

    if (!use.at) return paired ? null : `包里没有${use.item}，第一步无法使用；原队列保留。先核对背包，改用仍在身上的物品`;
    // Keep boat recovery hints and broader batches on their own execution paths.
    if (isAnyBoatEntityName(use.item.replace(/^minecraft:/, '')) || (!paired && steps.length !== 1)) return null;
    if (paired) {
      const cell = targetCellOf(bot, use);
      if (!cell) return null;
      // The existing build→use dependency covers the same cell. A relative click
      // may move with the builder. Explicitly independent steps must still run.
      if (use.needs?.length === 0 || !Array.isArray(use.at) || !use.at.every(Number.isInteger)
        || !shapeFootprint(bot, first)?.some(placed => cellKeyOf(placed) === cellKeyOf(cell))) return null;
      return `第 2 步要在同一格使用${zhName(use.item)}，包里没有，第一步未放置，原队列保留。先取料或合成；若只想先搭底座，可单独提交建造`;
    }
    return `包里没有${zhName(use.item)}，未点击，原队列保留。先取料或改用随身物品；若只想空手右键已有方块，不用带 item`;
  }

  /** Stock, not the selected chest, determines what can leave the bag.
   * Only reason over an immediate, single transfer with a navigation/open
   * prefix. A producer, dimension change or pending task can change the bill. */
  private reservedStowNote(steps: readonly SkillCall[], mode: QueueMode): string | null {
    const stow = steps.at(-1);
    if (!this.opts.materialFloor || stow?.skill !== 'stow' || stow.pick || stow.into === 'open') return null;
    if (mode !== 'now' && (this.task || this.frozen || this.queue.length || this.checkpointDrain)) return null;
    const prefix = steps.slice(0,-1);
    if (!prefix.every((s,i) => s.skill === 'goto' ? !s.dryRun && !s.dimension
      : i === prefix.length - 1 && s.skill === 'use' && s.at != null && !s.item && !s.target
        && s.entityId == null && s.index == null && (s.times ?? 1) === 1)) return null;
    const bot = this.opts.getBot();
    if (!bot?.inventory?.items || bot.currentWindow || bot.inventory.selectedItem || !inventoryReadConfirmed(bot)) return null;
    const matches = itemPredOf(bot, stow.item);
    const stack = bot.inventory.items().filter(s => matches(s.name,s));
    if (!stack.length || stack.some(s => s.name !== stack[0].name)) return null;
    const issue = goalSurplusIssue(stack, stow.count, this.opts);
    return issue && '存入 '+stow.count+' 个超出可动用量，换箱无效。'+issue+'未执行本单，原队列保留。';
  }

  /** 没有点名包里物品的存物计划在受理时驳回。 */
  private missingStowItemNote(steps: readonly SkillCall[]): string | null {
    const stow = steps.length === 1 && steps[0].skill === 'stow' ? steps[0]
      : steps.length === 2 && steps[0].skill === 'use' && steps[1].skill === 'stow' ? steps[1] : null;
    // 只赶路再存物也不会凭空得到东西；在出发前拒收，避免白走到另一口箱子。
    const travelStow = steps.length > 1 && steps.at(-1)?.skill === 'stow'
      && steps.slice(0, -1).every((step) => step.skill === 'goto' || step.skill === 'server_travel')
      ? steps.at(-1) as Extract<SkillCall, { skill: 'stow' }> : null;
    const planned = stow ?? travelStow;
    if (!planned) return null;
    const bot = this.opts.getBot();
    if (!bot?.inventory?.items || bot.inventory.items().length === 0) return null;
    if (invCount(bot, itemPredOf(bot, planned.item, planned.pick)) > 0) return null;
    return `${noSuchItem(bot, planned.item, planned.pick).message}；先用背包读数里的工具物品名核对，原单未入队`;
  }

  private fullInventoryTakeNote(steps: readonly SkillCall[]): string | null {
    // Earlier queued work may change the inventory before this task starts.
    if (this.task || this.queue.length > 0 || this.frozen) return null;
    const bot = this.opts.getBot();
    const held = bot?.inventory?.items();
    if (!bot || !held || held.length < 36 || bot.currentWindow || bot.inventory.selectedItem || !inventoryReadConfirmed(bot)) return null;
    const preservesCapacity = (part: SkillCall): boolean => {
      if ('dryRun' in part && part.dryRun) return true;
      if (part.skill === 'chat') return !part.text.trimStart().startsWith('/');
      return part.skill === 'probe' || part.skill === 'observe' || part.skill === 'gesture';
    };
    for (const [index, step] of steps.entries()) {
      if (step.skill !== 'take' || !step.item) continue;
      // A consuming, moving or custom-item operation makes later capacity unknown.
      // Its success does not promise a free slot; the actual transfer checks the window.
      if (steps.slice(0, index).some((part) => !preservesCapacity(part))) continue;
      const canMerge = held.some((item) => matchItemName(step.item!, item.name, bot.registry)
        && item.count < (item.stackSize ?? bot.registry?.itemsByName?.[item.name]?.stackSize ?? 1));
      if (!canMerge) {
        const carried = carriedTakeNote(bot, step.item, step.pick);
        if (carried) return `随身 36/36 格已满，${carried}若确定还要另取，先存放或用完一格。第 ${index + 1} 步没有可合并的堆，本单不入队，原队列保留。`;
        return `随身 36/36 格已满，${zhName(step.item)}没有可合并的现有堆；第 ${index + 1} 步取物一定放不进背包。先存放、用完或整堆丢弃一格低价值物品，确认出现空格后再单独开窗取物；只丢一件堆叠物不会腾格。原队列保留`;
      }
    }
    return null;
  }

  /** 满包自摆配方若第一轮不会耗尽任何材料栈，未知产物没有可验证的落袋空间。 */
  private fullInventoryGridCraftNote(steps: readonly SkillCall[]): string | null {
    const first = steps[0];
    if (first?.skill !== 'craft' || !first.grid) return null;
    const held = this.opts.getBot()?.inventory?.items();
    if (!held || held.length < 36) return null;
    const needed = new Map<string, number>();
    for (const row of first.grid) for (const name of row) {
      if (name) needed.set(name, (needed.get(name) ?? 0) + 1);
    }
    if (needed.size === 0) return null;
    // 一轮材料全部耗尽某一堆才可能空出原位；其他步骤尚未执行，不能预支其空位。
    for (const [name, count] of needed) {
      if (held.some((item) => item.name === name && item.count <= count)) return null;
    }
    return '随身 36/36 格已满，这次自摆配方的第一轮不会耗尽任何材料堆，产物没有可验证的空格。先存放、用完或整堆丢弃一格低价值物品；只丢一件圆石之类的堆叠物仍占一格。空格出现后再合成，原队列保留';
  }

  /** 同一整单在相同现场连续失败后报告反例；调用方仍可选择重试。 */
  private repeatFailedTaskNote(steps: readonly SkillCall[], now: number): string | null {
    // 施工前置步骤会改变支撑与占位；失败历史不能冻结修正后的整单。
    if (steps.some((step) => step.skill === 'build') || !retryGuardApplies(steps)) return null;
    for (const [key, entry] of this.exactFailures) {
      if (now - entry.at >= EXACT_FAILURE_WINDOW_MS) this.exactFailures.delete(key);
    }
    const bot = this.opts.getBot();
    const namedTake = namedTakeRetryKey(steps, bot);
    const key = namedTake ?? openTakeRetryKey(steps) ?? JSON.stringify(steps);
    const entry = this.exactFailures.get(key);
    if (!entry || entry.count < 2) return null;
    if (entry.admissionRule && (entry.admissionInventoryStamp !== this.retryInventoryStamp(bot)
      || entry.admissionTargetBlock !== this.admissionBlockStamp(steps))) {
      this.exactFailures.delete(key);
      return null;
    }
    if (namedTake && bot && typeof bot.blockAt === 'function') {
      const take = steps.at(-1);
      if (take?.skill === 'take' && take.at && take.item) {
        const cell = resolveAt(bot, take.at);
        const block = bot.blockAt(new Vec3(cell.x, cell.y, cell.z));
        const isContainer = block && (CONTAINER_FIND.includes(block.name)
          || FURNACE_KINDS.has(block.name) || block.name === 'brewing_stand');
        const rec = this.chestBook()?.get(dimensionOf(bot), cell);
        const evidence = entry.admissionRule ? this.takeEvidenceNote(steps, now) : null;
        if ((evidence && entry.admissionRule !== `take.${evidence.proof}`)
          || (entry.takeProof === 'not-container' && isContainer)
          || (rec?.observedAt && rec.observedAt >= entry.at && hasItem(rec, take.item, bot?.registry))) {
          this.exactFailures.delete(key);
          return null;
        }
      }
    }
    if (steps.some((step) => step.skill === 'craft')
      && entry.inventoryStamp !== this.retryInventoryStamp(bot)) {
      this.exactFailures.delete(key);
      return null;
    }
    const here = bot?.entity?.position;
    // 取当前打开的服务端容器取不到东西，换站位不会让同一窗口凭空添货。
    const windowTake = Boolean(namedTake) || steps.some((step) => step.skill === 'take' && step.from === 'open');
    if (!windowTake && entry.from && here && (entry.from.dimension !== worldDimensionOf(bot!)
      || Math.hypot(here.x - entry.from.x, here.y - entry.from.y, here.z - entry.from.z) >= EXACT_FAILURE_RETRY_DISTANCE)) {
      this.exactFailures.delete(key);
      return null;
    }
    if (namedTake) {
      return `同一目标取同一物品已经连续失败 ${entry.count} 次；本次仍可重新核验。上次卡在:${entry.why}。先换来源或重新核验目标内容`;
    }
    if (windowTake) {
      return `同一来源窗口取同一物品已经连续失败 ${entry.count} 次；这不是对当前窗口内容的确认。上次卡在:${entry.why}。先核对窗口实际内容，改取现有物品或换来源`;
    }
    return `同一整单已经连续失败 ${entry.count} 次，现场位置没明显变化；本次是否重试由调用方决定。上次卡在:${entry.why}。请换站位、目标或做法`;
  }

  /** 首步可附上历史未命中记录；collect 在执行到该步时重新读现场。 */
  private unseenCollectNote(steps: readonly SkillCall[], now: number): string | null {
    const bot = this.opts.getBot();
    if (!bot?.entity) return null;
    for (const call of steps) {
      if (call.skill !== 'collect') continue;
      const key = `${worldDimensionOf(bot)}/${call.block}`;
      const miss = this.unseenCollects.get(key);
      if (!miss || miss.count < 2 || now - miss.at >= 90_000) continue;
      const here = feetOf(bot);
      if (Math.hypot(here.x - miss.from.x, here.y - miss.from.y, here.z - miss.from.z) > 16) continue;
      try {
        const ids = matchBlockIds(bot, call.block);
        if (ids.length > 0 && bot.findBlocks({ matching: ids, maxDistance: 48, count: 16 })
          .some((p) => collectVisible(bot, p))) {
          this.unseenCollects.delete(key);
          continue;
        }
      } catch { continue; } // 感知读数不可用时交给技能本身裁决
      return `附近连续 ${miss.count} 次没有看得见的${zhName(call.block)}，现在仍未露出；`
        + '这些是此前观察与本次可见范围，未证明遮挡后或未加载区块没有目标；执行时仍重读。';
    }
    return null;
  }

  private noteUnseenCollect(block: string, bot: Bot): void {
    const key = `${worldDimensionOf(bot)}/${block}`;
    const now = Date.now();
    const from = feetOf(bot);
    const previous = this.unseenCollects.get(key);
    const nearby = previous && now - previous.at < 90_000
      && Math.hypot(from.x - previous.from.x, from.y - previous.from.y, from.z - previous.from.z) <= 16;
    this.unseenCollects.set(key, { count: nearby ? previous.count + 1 : 1, at: now, from });
  }

  private clearUnseenCollect(block: string, bot: Bot): void {
    this.unseenCollects.delete(`${worldDimensionOf(bot)}/${block}`);
  }

  private immatureCollectNote(steps: readonly SkillCall[], now: number): string | null {
    const bot = this.opts.getBot();
    if (!bot?.entity) return null;
    const holdMs = 5 * 60_000;
    for (const [key, entries] of this.immatureCollects) {
      const fresh = entries.filter((entry) => now - entry.at < holdMs);
      if (fresh.length) this.immatureCollects.set(key, fresh);
      else this.immatureCollects.delete(key);
    }
    for (const step of steps) {
      if (step.skill !== 'collect' || (!step.mature && CROP_MAX_AGE[step.block] === undefined)) continue;
      const key = `${worldDimensionOf(bot)}/${step.block}`;
      const destination = lastAbsoluteGoto(steps) ?? bot.entity.position;
      const prior = this.immatureCollects.get(key)?.find((entry) =>
        Math.hypot(destination.x - entry.from.x, destination.z - entry.from.z) <= 32);
      if (!prior) continue;
    // 当前确实可见、且属于这片田的成熟作物会使旧记录不再适用；远处田的作物
      // 或走向另一片田之前看到的成熟作物，不能证明目标农田已成熟。
      try {
        const ids = matchBlockIds(bot, step.block);
        if (ids.length > 0 && bot.findBlocks({ matching: ids, maxDistance: 48, count: 64 })
          .some((p) => {
            if (Math.hypot(p.x - prior.from.x, p.z - prior.from.z) > 32 || !collectVisible(bot, p)) return false;
            const age = cropAgeAt(bot, p);
            return age !== null && age.value >= age.max;
          })) {
          const fresh = (this.immatureCollects.get(key) ?? []).filter((entry) => entry !== prior);
          if (fresh.length) this.immatureCollects.set(key, fresh);
          else this.immatureCollects.delete(key);
          continue;
        }
      } catch { /* 现场读不到时仅保留历史失败，不声称当前仍失败 */ }
      return `这片区域的${zhName(step.block)}刚核实都未成熟；这是对先前作物的读数，当前成熟度仍需核验。`
        + '是否复查、等待或换操作由调用方决定';
    }
    return null;
  }

  private noteImmatureCollect(block: string, bot: Bot): void {
    const key = `${worldDimensionOf(bot)}/${block}`;
    const from = feetOf(bot);
    const entries = (this.immatureCollects.get(key) ?? []).filter((entry) =>
      Math.hypot(from.x - entry.from.x, from.z - entry.from.z) > 32);
    entries.push({ at: Date.now(), from });
    this.immatureCollects.set(key, entries.slice(-16));
  }

  private tunnelLiquidStopNote(steps: readonly SkillCall[], now: number): string | null {
    const bot = this.opts.getBot();
    const pos = bot?.entity?.position;
    if (!bot || !pos) return null;
    const dimension = dimensionOf(bot);
    this.tunnelLiquidStops = this.tunnelLiquidStops.filter((stop) => now - stop.at < EXACT_FAILURE_WINDOW_MS);
    let start = { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) };
    for (const step of steps) {
      if (step.skill === 'goto') {
        const goal = lastAbsoluteGoto([step]);
        if (goal) start = goal;
        continue;
      }
      if (step.skill !== 'tunnel' || step.dryRun) continue;
      const resolved = resolveAnchors([step.at], start);
      if (!Array.isArray(resolved)) continue;
      const end = resolved[0];
      if (end.y >= start.y) continue;
      for (const stop of this.tunnelLiquidStops) {
        if (stop.dimension !== dimension || stop.cell.y < end.y || stop.cell.y > start.y + 2
          || Math.hypot(stop.cell.x - start.x, stop.cell.z - start.z) > 4) continue;
        const block = bot.blockAt(new Vec3(stop.cell.x, stop.cell.y, stop.cell.z));
        if (block?.name !== stop.name) {
          if (block) this.tunnelLiquidStops = this.tunnelLiquidStops.filter((entry) => entry !== stop);
          continue;
        }
        return `这片井筒刚在 (${stop.cell.x},${stop.cell.y},${stop.cell.z}) 遇到${zhName(stop.name)}，该格现在仍是${zhName(stop.name)}；附近下行通道会再碰上它。是否处理液体或换路线由调用方决定；执行仍核对停工条件与支撑`;
      }
    }
    return null;
  }

  private verticalTunnelOscillationNote(steps: readonly SkillCall[], now: number): string | null {
    const bot = this.opts.getBot();
    const pos = bot?.entity?.position;
    if (!bot || !pos) return null;
    const dimension = worldDimensionOf(bot);
    this.verticalTunnelTraversals = this.verticalTunnelTraversals.filter((row) => now - row.at < 180_000);
    let start = { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) };
    const near = (a: Cell, b: Cell): boolean => Math.abs(a.y - b.y) <= 1
      && Math.hypot(a.x - b.x, a.z - b.z) <= 2;
    for (const step of steps) {
      if (step.skill === 'goto') {
        const goal = lastAbsoluteGoto([step]);
        if (goal) start = goal;
        continue;
      }
      if (step.skill !== 'tunnel' || step.dryRun) continue;
      const resolved = resolveAnchors([step.at], start);
      if (!Array.isArray(resolved)) continue;
      const end = resolved[0];
      if (Math.abs(end.y - start.y) < 3 || Math.hypot(end.x - start.x, end.z - start.z) > 2) continue;
      const traversals = this.verticalTunnelTraversals.filter((row) => row.dimension === dimension);
      const went = traversals.find((row) => near(row.from, start) && near(row.to, end));
      const returned = traversals.find((row) => row !== went && row.at >= (went?.at ?? Infinity)
        && near(row.from, end) && near(row.to, start));
      if (went && returned) {
        return `这段竖向通道刚走过 (${went.from.x},${went.from.y},${went.from.z}) → (${went.to.x},${went.to.y},${went.to.z})，又原路折回；再次往返的用途由调用方判断，不能仅凭往返次数断言无效`;
      }
    }
    return null;
  }

  private noteVerticalTunnelTraversal(from: Cell, to: Cell, dimension: string): void {
    if (Math.abs(to.y - from.y) < 3 || Math.hypot(to.x - from.x, to.z - from.z) > 2) return;
    this.verticalTunnelTraversals.push({ at: Date.now(), dimension, from, to });
    if (this.verticalTunnelTraversals.length > 16) this.verticalTunnelTraversals.shift();
  }

  private repeatEmptyProbeNote(steps: readonly SkillCall[], now: number): string | null {
    if (steps.length === 0 || !steps.every((step) => step.skill === 'probe' && step.where?.length)) return null;
    const bot = this.opts.getBot();
    const pos = bot?.entity?.position;
    if (!bot || !pos) return null;
    for (const [key, entry] of this.emptyProbeReads) {
      if (now - entry.at >= 30_000) this.emptyProbeReads.delete(key);
    }
    const dimension = dimensionOf(bot);
    const repeated = steps.every((step) => {
      const entry = this.emptyProbeReads.get(exactTaskKey([step]));
      return entry && entry.dimension === dimension && now - entry.at < 30_000
        && Math.hypot(pos.x - entry.from.x, pos.y - entry.from.y, pos.z - entry.from.z) < 3;
    });
    return repeated ? '同一范围的点名探查刚在全部已观察格内未命中指定方块，站位也没有明显变化；这是上次探查结论，不覆盖范围外、隐藏内容或之后的世界变化' : null;
  }

  private recordEmptyProbeReads(steps: readonly SkillCall[], landings: readonly StepLanding[]): void {
    const bot = this.opts.getBot();
    const pos = bot?.entity?.position;
    if (!bot || !pos) return;
    const from = { x: pos.x, y: pos.y, z: pos.z };
    for (const landing of landings) {
      const step = steps[landing.step - 1];
      if (step?.skill !== 'probe' || !step.where?.length || landing.outcome !== 'ok'
        || !/:已观察全部 [1-9]\d* 格，未命中指定方块/.test(landing.line)
        || landing.line.includes('认不出来') || landing.line.includes('实体')) continue;
      this.emptyProbeReads.set(exactTaskKey([step]), { at: Date.now(), dimension: dimensionOf(bot), from });
    }
  }

  private recordTunnelLiquidStop(steps: readonly SkillCall[], landings: readonly StepLanding[]): void {
    const bot = this.opts.getBot();
    if (!bot) return;
    const dimension = dimensionOf(bot);
    for (const landing of landings) {
      if (landing.outcome !== 'fail' || steps[landing.step - 1]?.skill !== 'tunnel') continue;
      const match = /\((-?\d+),\s*(-?\d+),\s*(-?\d+)\) 碰上(水|岩浆)/.exec(landing.why ?? '');
      if (!match) continue;
      const cell = { x: Number(match[1]), y: Number(match[2]), z: Number(match[3]) };
      const name = match[4] === '水' ? 'water' : 'lava';
      this.tunnelLiquidStops = this.tunnelLiquidStops.filter((entry) => entry.dimension !== dimension
        || entry.cell.x !== cell.x || entry.cell.y !== cell.y || entry.cell.z !== cell.z);
      this.tunnelLiquidStops.push({ at: Date.now(), dimension, cell, name });
    }
  }

  private tunnelSupportStopNote(steps: readonly SkillCall[], now: number): string | null {
    const bot = this.opts.getBot();
    const pos = bot?.entity?.position;
    if (!bot || !pos) return null;
    const dimension = dimensionOf(bot);
    this.tunnelSupportStops = this.tunnelSupportStops.filter((row) => now - row.at < EXACT_FAILURE_WINDOW_MS);
    let start = { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) };
    const plannedSupports = new Set<string>();
    for (const step of steps) {
      if (step.skill === 'build' && !step.dryRun && !('blueprint' in step)) {
        const anchors = 'on' in step ? step.on.map((row) => row.at) : step.anchors;
        const material = bot.registry.blocksByName[step.material.replace(/^minecraft:/, '')];
        // Only explicit cells with a known solid material can change this premise.
        // Relative anchors depend on the actual future position, not a predicted goto.
        if (material?.boundingBox === 'block' && anchors.every(absAnchor)) {
          try {
            for (const { cell } of buildSpots(bot, step)) {
              plannedSupports.add(`${cell.x},${cell.y},${cell.z}`);
            }
          } catch { /* Invalid/unresolved geometry does not waive the repeat guard. */ }
        }
      }
      if (step.skill === 'goto') {
        const goal = lastAbsoluteGoto([step]);
        if (goal) start = goal;
        continue;
      }
      if (step.skill !== 'tunnel' || step.dryRun) continue;
      const resolved = resolveAnchors([step.at], start);
      if (!Array.isArray(resolved)) continue;
      const end = resolved[0];
      const dx = end.x - start.x, dy = end.y - start.y, dz = end.z - start.z;
      const len2 = dx * dx + dy * dy + dz * dz;
      if (len2 < 1) continue;
      for (const stop of this.tunnelSupportStops) {
        if (stop.dimension !== dimension) continue;
        const support = bot.blockAt(new Vec3(stop.cell.x, stop.cell.y - 1, stop.cell.z));
        if (!support) continue;
        if (support.boundingBox === 'block') {
          this.tunnelSupportStops = this.tunnelSupportStops.filter((row) => row !== stop);
          continue;
        }
        // Admit a concrete repair before traversal; do not erase failure evidence
        // or credit the planned placement. Dependency gates and skillTunnel still
        // check the actual result and footing when these steps execute.
        if (plannedSupports.has(`${stop.cell.x},${stop.cell.y - 1},${stop.cell.z}`)) continue;
        const t = Math.max(0, Math.min(1, ((stop.cell.x - start.x) * dx
          + (stop.cell.y - start.y) * dy + (stop.cell.z - start.z) * dz) / len2));
        if (t <= 0.1) continue;
        const distance = Math.hypot(stop.cell.x - (start.x + dx * t),
          stop.cell.y - (start.y + dy * t), stop.cell.z - (start.z + dz * t));
        if (distance > 1.5) continue;
        return `这条通道会经过 (${stop.cell.x},${stop.cell.y},${stop.cell.z})，那里刚因脚下悬空且垫脚未获服务端确认而停工，底下仍没有实心支撑。本次执行仍逐格核验真实支撑，不把过去失败或计划放置当成现在事实`;
      }
      start = end;
    }
    return null;
  }

  private recordTunnelSupportStop(steps: readonly SkillCall[], landings: readonly StepLanding[]): void {
    const bot = this.opts.getBot();
    if (!bot) return;
    const dimension = dimensionOf(bot);
    for (const landing of landings) {
      if (landing.outcome !== 'fail' || steps[landing.step - 1]?.skill !== 'tunnel') continue;
      const match = /(?:前面|下一级台阶|挖开) \((-?\d+),\s*(-?\d+),\s*(-?\d+)\) (?:脚下悬空|底下塌空|下面就是空的)/.exec(landing.why ?? '');
      if (!match) continue;
      const cell = { x: Number(match[1]), y: Number(match[2]), z: Number(match[3]) };
      this.tunnelSupportStops = this.tunnelSupportStops.filter((row) => row.dimension !== dimension
        || row.cell.x !== cell.x || row.cell.y !== cell.y || row.cell.z !== cell.z);
      this.tunnelSupportStops.push({ at: Date.now(), dimension, cell });
    }
  }

  /** 只覆盖原版锄地/种植：真实可用的土格立即放行，不因附近坏格阻断修正方案。 */
  private localFarmFailureNote(steps: readonly SkillCall[], now: number): string | null {
    const index = steps.findIndex((step) => step.skill === 'use' && !!step.at
      && !!step.item && (isHoeUseItem(step.item) || !!SEED_CROP[step.item] || step.item === 'nether_wart'));
    if (index < 0 || steps.slice(0, index).some((step) => step.skill !== 'goto')) return null;
    const bot = this.opts.getBot();
    const pos = bot?.entity?.position;
    const step = steps[index];
    if (!bot || !pos || step.skill !== 'use' || !step.at || !step.item) return null;
    this.localFarmFailures = this.localFarmFailures.filter((entry) => now - entry.at < LOCAL_FARM_FAILURE_WINDOW_MS);
    const nearby = this.localFarmFailures.filter((entry) => entry.from.dimension === worldDimensionOf(bot)
      && Math.hypot(pos.x - entry.from.x, pos.y - entry.from.y, pos.z - entry.from.z) < LOCAL_FARM_FAILURE_DISTANCE);
    if (nearby.length < 3) return null;
    // 新目标在已加载区块里确实具备种植条件，就让执行层现场核验；不靠倒计时妨碍纠错。
    try {
      const requested = resolveAt(bot, step.at);
      const cell = farmingClickCell(bot, requested, step.item) ?? requested;
      const target = blockAtCell(bot, cell);
      const above = blockAtCell(bot, { x: cell.x, y: cell.y + 1, z: cell.z });
      if (target && above && AIR_NAMES.has(above.name)
        && (isHoeUseItem(step.item) ? HOE_TILLED[target.name] !== undefined
          : target.name === (step.item === 'nether_wart' ? 'soul_sand' : 'farmland'))) return null;
    } catch { /* 锚点暂不可读时沿用本地冷却。 */ }
    const last = nearby.at(-1)!;
    return `这片区域的锄地/种植已连续失败 ${nearby.length} 次，本次仍可核对或改变前提；上次卡在:${last.why}。先探查已加载的土格及其上方空间，找到可用耕地或换一件事`;
  }

  private recordLocalFarmOutcome(steps: readonly SkillCall[], landings: readonly StepLanding[]): void {
    const bot = this.opts.getBot();
    const pos = bot?.entity?.position;
    if (!bot || !pos) return;
    const now = Date.now();
    this.localFarmFailures = this.localFarmFailures.filter((entry) => now - entry.at < LOCAL_FARM_FAILURE_WINDOW_MS);
    for (const landing of landings) {
      const step = steps[landing.step - 1];
      if (step?.skill !== 'use' || !step.at || !step.item
        || (!isHoeUseItem(step.item) && !SEED_CROP[step.item] && step.item !== 'nether_wart')) continue;
      if (landing.outcome === 'ok') {
        this.localFarmFailures = this.localFarmFailures.filter((entry) => entry.from.dimension !== worldDimensionOf(bot)
          || Math.hypot(pos.x - entry.from.x, pos.y - entry.from.y, pos.z - entry.from.z) >= LOCAL_FARM_FAILURE_DISTANCE);
      } else if (landing.outcome === 'fail') {
        this.localFarmFailures.push({ at: now, why: maskCoords(landing.why ?? '没说清为什么').slice(0, 180),
          from: { x: pos.x, y: pos.y, z: pos.z, dimension: worldDimensionOf(bot) } });
      }
    }
  }

  private spatialFailureNote(steps: readonly SkillCall[], now: number): string | null {
    // 入队时只检查第一段将要执行的路。前置航点或开门可能改变后段的起点与地形；
    // 拿整单最后的目的地在这里拒绝，会让「先去门边、开门、再走」永远无法开跑。
    const bot = this.opts.getBot();
    const target = firstAbsoluteGoto(steps) ?? (bot ? firstRouteAfterOpenDoors(steps, bot) : null);
    const pos = bot?.entity?.position;
    if (!target || !bot || !pos) return null;
    const dim = worldDimensionOf(bot);
    const storageRoute = recentStorageRouteFailure(bot, target);
    if (storageRoute) return `这处容器刚才寻路失败，这是旧路线回执，本次仍须重新核验。上次卡在:${storageRoute}`;
    this.spatialFailures = this.spatialFailures.filter((entry) => now - entry.at < EXACT_FAILURE_WINDOW_MS);
    const occupied = this.spatialFailures.find((entry) => normalizeDimension(entry.dimension) === dim
      && entry.why.includes('目标那一格站不进人')
      && entry.target.x === target.x && entry.target.y === target.y && entry.target.z === target.z);
    if (occupied) {
      const diag = this.opts.probeTarget?.(target);
      const stillOccupied = !this.opts.probeTarget || diag?.kind === 'noStand';
      if (stillOccupied) return `目标格 (${target.x},${target.y},${target.z}) 上次读数不可站；该历史不能证明当前所有路线不可达。上次卡在:${occupied.why}${this.nearbyRouteHint(bot, target)}`;
      this.spatialFailures = this.spatialFailures.filter((entry) => entry !== occupied);
    }
    // A pinned body proves a failure at its departure, including a fall in the same column.
    // A different horizontal departure needs a fresh route assessment.
    const samePinnedDeparture = (entry: (typeof this.spatialFailures)[number]): boolean =>
      Math.hypot(pos.x - entry.from.x, pos.z - entry.from.z) < EXACT_FAILURE_RETRY_DISTANCE;
    const targetFailures = this.spatialFailures.filter((entry) => normalizeDimension(entry.dimension) === dim
      && /走不过去|找不到可行路线|钉在原地|没有接近目标/.test(entry.why)
      && (!entry.why.includes('钉在原地') || samePinnedDeparture(entry))
      && Math.hypot(target.x - entry.target.x, target.y - entry.target.y, target.z - entry.target.z) <= PROVEN_TARGET_DISTANCE);
    const targetAttempts = targetFailures.reduce((count, entry) => count + entry.count, 0);
    if (targetAttempts >= 3) {
      const exhausted = targetAttempts >= 4
        ? '同一无路/无支撑失败已达上限痕迹；先换站位、开门或改目标，不要对同一路线反复提交。'
        : '本次路线仍按实际现场核验。';
      return `目标格 (${target.x},${target.y},${target.z}) 已连续走不通 ${targetAttempts} 次；${exhausted}上次卡在:${targetFailures.at(-1)!.why}${this.nearbyRouteHint(bot, target)}`;
    }
    const pinned = this.spatialFailures.find((entry) => normalizeDimension(entry.dimension) === dim
      && entry.why.includes('钉在原地')
      && samePinnedDeparture(entry)
      && entry.target.x === target.x && entry.target.y === target.y && entry.target.z === target.z
      // Falling away from the goal is movement, but it is not route progress.
      && Math.hypot(pos.x - target.x, pos.y - target.y, pos.z - target.z)
        >= Math.hypot(entry.from.x - target.x, entry.from.y - target.y, entry.from.z - target.z) - 1);
    if (pinned) return `刚才走向同一目标时人被钉在原地，此后也没有接近目标；这是旧位置与执行记录，新的路线仍可尝试。上次卡在:${pinned.why}`;
    const stalled = this.spatialFailures.find((entry) => entry.count >= 2 && normalizeDimension(entry.dimension) === dim
      && Math.hypot(target.x - entry.target.x, target.y - entry.target.y, target.z - entry.target.z) <= NEARBY_GOAL_DISTANCE
      && Math.hypot(pos.x - entry.from.x, pos.y - entry.from.y, pos.z - entry.from.z) < EXACT_FAILURE_RETRY_DISTANCE);
    if (!stalled) return null;
    return `这片目标区域从当前站位已经连续走不通 ${stalled.count} 次；先前失败不证明本次会失败。上次卡在:${stalled.why}${this.nearbyRouteHint(bot, target)}`;
  }

  /** 只给当前可读的入口线索；避免让模型在实心目标格上不断平移坐标。 */
  private nearbyRouteHint(bot: Bot, target: { x: number; y: number; z: number }): string {
    const here = bot.entity?.position;
    if (!here || typeof bot.blockAt !== 'function') return '';
    const hints: string[] = [];
    const known = [-1, 0, 1].map((dy) => this.chestBook()?.get(dimensionOf(bot),
      { x: target.x, y: target.y + dy, z: target.z })).find(Boolean);
    if (known) hints.push(`账本记有容器 (${known.x},${known.y},${known.z})；那是方块坐标，goto 应选附近可站立格，开箱用 use at`);
    const cx = Math.floor(here.x), cy = Math.floor(here.y), cz = Math.floor(here.z);
    const doors: Array<{ x: number; y: number; z: number; distance: number }> = [];
    for (let dx = -3; dx <= 3; dx++) for (let dz = -3; dz <= 3; dz++) for (let dy = -1; dy <= 2; dy++) {
      const x = cx + dx, y = cy + dy, z = cz + dz;
      const block = bot.blockAt(new Vec3(x, y, z));
      if (!block || (!block.name.endsWith('_door') && !block.name.endsWith('_fence_gate'))
        || block.name.startsWith('iron_')) continue;
      const props = block.getProperties?.() ?? {};
      if (props.open !== false && props.open !== 'false') continue;
      if (block.name.endsWith('_door') && props.half === 'upper') continue;
      doors.push({ x, y, z, distance: Math.hypot(dx, dy, dz) });
    }
    doors.sort((a, b) => a.distance - b.distance);
    if (doors[0]) {
      const d = doors[0];
      hints.push(`身边还有一扇关闭的门 (${d.x},${d.y},${d.z})；若它是入口，可先 use at 打开，再重探路线`);
    }
    return hints.length ? `。现场线索:${hints.join('；')}` : '';
  }

  private findTargetClusterEntry(
    dimension: string,
    skill: 'goto' | 'tunnel',
    target: { x: number; y: number; z: number },
    heightOnly?: boolean,
    groundY = false,
  ) {
    const dim = normalizeDimension(dimension);
    let best;
    for (const entry of this.targetClusterFailures.values()) {
      if (entry.dimension !== dim || entry.skill !== skill || entry.groundY !== groundY) continue;
      // A failed landing cell says nothing about access to the surface above it.
      // Record these separately so a route failure cannot inherit their count.
      if (heightOnly !== undefined && entry.heightOnly !== heightOnly) continue;
      if (entry.heightOnly && entry.sampleTarget.y !== target.y) continue;
      if (Math.hypot(entry.sampleTarget.x - target.x, entry.sampleTarget.y - target.y, entry.sampleTarget.z - target.z) <= TARGET_CLUSTER_RADIUS) {
        if (!best || entry.count > best.count) best = entry;
      }
    }
    return best;
  }

  private pruneTargetClusterFailures(now: number): void {
    for (const [key, entry] of this.targetClusterFailures) {
      if (now - entry.lastAt >= TARGET_CLUSTER_FAILURE_WINDOW_MS) {
        this.targetClusterFailures.delete(key);
      }
    }
  }

  private recordTargetClusterOutcome(
    skill: 'goto' | 'tunnel',
    target: { x: number; y: number; z: number },
    dimension: string,
    failed: boolean,
    why: string,
    now = Date.now(),
    groundY = false,
  ): void {
    this.pruneTargetClusterFailures(now);
    const dim = normalizeDimension(dimension);
    const heightOnly = skill === 'goto' && !groundY && /目标那一格站不进人|脚下缺少支撑|\b(?:noStand|noSupport)\b/u.test(why);
    if (!failed) {
      const match = this.findTargetClusterEntry(dim, skill, target, false, groundY);
      const landing = skill === 'goto' && !groundY && this.findTargetClusterEntry(dim, skill, target, true);
      for (const [k, entry] of this.targetClusterFailures) {
        if (entry === match || entry === landing || (skill === 'tunnel' && entry.dimension === dim
          && Math.hypot(entry.sampleTarget.x - target.x, entry.sampleTarget.y - target.y, entry.sampleTarget.z - target.z) <= 16)) {
          this.targetClusterFailures.delete(k);
        }
      }
      return;
    }
    if (/(?:mc_stop|顶替|World 停止|自保反射|当前已经乘坐载具|前方为长距离水路)/.test(why)) return;
    const match = this.findTargetClusterEntry(dim, skill, target, heightOnly, groundY);
    const sanitizedWhy = maskCoords(why).slice(0, 160);
    if (match) {
      match.count++;
      match.lastAt = now;
      match.sampleTarget = { ...target };
      match.lastWhy = sanitizedWhy;
      return;
    }
    const key = `${dim}:${skill}:${groundY}:${heightOnly}:${target.x},${target.y},${target.z}:${now}`;
    this.targetClusterFailures.set(key, {
      count: 1,
      firstAt: now,
      lastAt: now,
      dimension: dim,
      skill,
      heightOnly, groundY,
      sampleTarget: { ...target },
      lastWhy: sanitizedWhy,
    });
    if (this.targetClusterFailures.size > 48) {
      let oldestKey: string | null = null;
      let oldestAt = Infinity;
      for (const [k, entry] of this.targetClusterFailures) {
        if (entry.lastAt < oldestAt) {
          oldestAt = entry.lastAt;
          oldestKey = k;
        }
      }
      if (oldestKey) this.targetClusterFailures.delete(oldestKey);
    }
  }

  /** Clear cached spatial/target-cluster failure blocks after navigation policy or terrain changes. */
  clearNavigationFailures(): void {
    this.spatialFailures.length = 0;
    this.targetClusterFailures.clear();
    this.recentGotoRequests.clear();
    this.rapidStops.clear();
  }

  private clearTargetClusterNear(cell: { x: number; y: number; z: number }, dimension: string, radius = 12): void {
    const dim = normalizeDimension(dimension);
    for (const [key, entry] of this.targetClusterFailures) {
      if (entry.dimension !== dim) continue;
      if (Math.hypot(entry.sampleTarget.x - cell.x, entry.groundY ? 0 : entry.sampleTarget.y - cell.y, entry.sampleTarget.z - cell.z) <= radius) {
        this.targetClusterFailures.delete(key);
      }
    }
  }

  // A future queued action may start with a different inventory and position.
  /** A separate mc_do with an omitted queue follows the current leg. Do not
   * silently schedule a long empty trip back to its origin before the caller
   * has seen arrival, or leave a local inventory click behind that departure.
   * No reordering, automatic interruption, extra action or invented receipt. */
  private tripOrderNote(steps:readonly SkillCall[],mode:QueueMode,implicit:boolean):string|null {
    const tail=implicit && mode==='replace';
    if (!tail && mode!=='afterCheckpoint') return null;
    const active=this.task, first=steps[0];
    if (!active || !first || active.flag?.aborted || active.program || active.scout
      || active.checkpointRequest || active.checkpointContinuation || this.frozen || this.checkpointDrain
      || this.queue.length || this.opts.precheck?.()===false) return null;
    const start=active.startObservation, bot=this.opts.getBot();
    if (!start?.position || !bot?.entity?.position || start.dimension!==worldDimensionOf(bot)) return null;
    const plainTrip=(calls:readonly SkillCall[])=>calls.length>0 && calls.every(s=>
      s.skill==='goto' && !s.dryRun && (!s.dimension || normalizeDimension(s.dimension)===start.dimension)
      && firstAbsoluteGoto([s])!==null);
    if (!plainTrip(active.steps)) return null;
    const end=lastAbsoluteGoto(active.steps)!;
    const origin=start.position;
    if (Math.hypot(end.x-origin.x,end.z-origin.z)<64) return null;
    if (tail && plainTrip(steps) && steps.every(s=>{
      const p=firstAbsoluteGoto([s])!;
      return Math.hypot(p.x-origin.x,p.z-origin.z)<=8
        && ((s.skill==='goto' && s.groundY) || Math.abs(p.y-origin.y)<=6);
    })) return `任务#${active.id} 正在远行，尚未到达。此时单排返程会越过到站后的操作。原路程继续，等终态后先办事再返回；确需空跑往返可显式 queue:"append"`;
    if (first.skill!=='take' && first.skill!=='stow') return null;
    if ((first.skill==='take' ? first.from==='open' : first.into==='open') || !Array.isArray(first.at)
      || first.at.length!==3 || !first.at.every(Number.isSafeInteger)) return null;
    const cell=targetCellOf(bot,first);
    if (!cell || Math.hypot(end.x-cell.x,end.z-cell.z)<=64) return null;
    if (tail) {
      if (Math.hypot(cell.x-bot.entity.position.x,cell.z-bot.entity.position.z)>6) return null;
      return `任务#${active.id} 正离开这处容器，排在它后面将相距超过 64 格。原路程继续；要就地存取，仍在触及范围时用 afterCheckpoint，否则到达再核对来源`;
    }
    // A checkpoint could be anywhere on the remaining route. Leave any
    // plausibly on-route, loaded or relative interaction to normal dispatch.
    const route=[bot.entity.position,...active.steps.slice(active.stepIndex).map(s=>firstAbsoluteGoto([s])!)];
    const outside=(axis:'x'|'z')=>route.every(p=>p[axis]>cell[axis]+64)
      || route.every(p=>p[axis]<cell[axis]-64);
    if (!(outside('x') || outside('z')) || !unloadedApproachNote(bot,cell)) return null;
    return `任务#${active.id} 的剩余路点均离该容器很远，且区块未加载。原路程继续，等到站后用同一单先走近再存取`;
  }

  private immediateDepartureNote(steps:readonly SkillCall[],mode:QueueMode):string|null {
    const target=firstAbsoluteGoto(steps);
    if (!target || (mode!=='now' && (this.task || this.frozen || this.queue.length || this.checkpointDrain))) return null;
    const bot=this.opts.getBot();
    if (!bot?.entity?.position || !bot.entity.onGround || (bot as Bot & {vehicle?:unknown}).vehicle || bodyInWater(bot)) return null;
    return stalledDeparture(bot,target,steps[0]?.skill === 'goto' ? steps[0].posture : undefined);
  }

  private impossibleDropNote(steps: readonly SkillCall[], mode: QueueMode): string | null {
    const first = steps[0];
    if (first?.skill !== 'collect' && first?.skill !== 'pickup') return null;
    // A previous step/queued task may make room. Its successor rechecks at execution.
    if (mode !== 'now' && (this.task || this.frozen || this.queue.length || this.checkpointDrain)) return null;
    const bot = this.opts.getBot();
    if (!bot?.inventory?.items || !bot.registry || bot.inventory.items().length < INVENTORY_SLOTS) return null;
    if (first.skill === 'pickup') {
      const item = first.item;
      if (!item || !bot.registry.itemsByName?.[item]) return null;
      return dropCapacityIssue(bot, [item], this.opts.inventorySynced);
    }
    if (!bot.registry.blocksByName || !bot.registry.blocks || !bot.registry.items) return null;
    const ids = matchBlockIds(bot, first.block);
    return dropCapacityIssue(bot, dropNamesOf(bot, ids, first.tool), this.opts.inventorySynced);
  }

  private impossibleMealNote(steps:readonly SkillCall[], mode:QueueMode): (TaskAdmissionRejection & {text:string}) | null {
    const first=steps[0];
    if (first?.skill!=='eat') return null;
    // A checkpoint interrupts this leg before any pending supply steps.
    // Preserve ordinary deferred meals after a pickup, craft or transfer.
    const deferred=mode!=='now' && !!(this.task || this.frozen || this.queue.length || this.checkpointDrain);
    if (deferred && !(mode==='afterCheckpoint' && this.task && !this.task.program &&
        !this.frozen && !this.checkpointDrain && !this.queue.length &&
        ['goto','follow','swim','follow_route'].includes(this.task.steps[this.task.stepIndex]?.skill??''))) return null;
    const bot=this.opts.getBot();
    if (!bot?.inventory || bot.currentWindow || !inventoryReadConfirmed(bot)) return null;
    const note=precheckSteps(bot,[first],this.precheckDeps(bot))[0]?.note;
    if (!note || note.level !== 'hard') return null;
    if (deferred && note.rule!=='eat.unavailable' && note.rule!=='eat.notFood') return null;
    if (note.rule === 'eat.notFood' && !bot.registry?.foodsByName) return null;
    if (note.rule === 'eat.unavailable' || note.rule === 'eat.namedUnconfirmed' || note.rule === 'eat.notFood')
      return {rule:note.rule,kind:'correction',text:note.text+' 本单未入队，不打断当前动作。'};
    if (!['eat.noStock','eat.none'].includes(note.rule)) return null;
    return {rule:'eat.missingItem',kind:'correction',
      text:note.text+'。口粮尚未到手，不打断当前动作；先脱险或找安全食物，可在同一单先取再吃。'};
  }

  /** Remember only that a check is worthwhile. Re-probe the actual new route,
   * shoreline, inventory and boats; a failure on one heading never bans another. */
  private readonly shoreRecheck = new WeakMap<Bot,{world:string;at:number}>();
  private repeatedShoreDeparture(steps:readonly SkillCall[],mode:QueueMode,now:number):string|null {
    const move=steps[0];
    if (move?.skill!=='goto' || move.walkOnly || move.dryRun || move.dimension || !this.shoreRecheck
      || (mode!=='now' && (this.task || this.frozen || this.queue.length || this.checkpointDrain))) return null;
    const bot=this.opts.getBot(), target=firstAbsoluteGoto(steps);
    const previous=bot && this.shoreRecheck.get(bot);
    if (!previous || !bot?.entity?.position || !target || now<previous.at || now-previous.at>30_000
        || bot.currentWindow || !inventoryReadConfirmed(bot) || previous.world!==worldDimensionOf(bot)
        || flightState(bot).flying) return null;
    const departure=assessShoreEmbarkation(bot,move.groundY ? {...target,y:feetOf(bot).y} : target);
    if(departure.action!=='warn_no_wood' || !shouldBlockShoreEmbarkation(departure)) return null;
    return '已重查新路线，仍须备船。本单未派发，原队列保留。'+departure.message;
  }

  private repeatedBlockedTargetNote(steps: readonly SkillCall[], now: number): string | null {
    const first = steps[0];
    const bot = this.opts.getBot();
    const pos = bot?.entity?.position;
    if (!first || !bot || !pos) return null;
    if ('dryRun' in first && first.dryRun === true) return null;
    let skill: 'goto' | 'tunnel' | null = null;
    let target: { x: number; y: number; z: number } | null = null;
    if (first.skill === 'goto') {
      skill = 'goto';
      target = firstAbsoluteGoto([first]);
    } else if (first.skill === 'tunnel') {
      skill = 'tunnel';
      if ('at' in first && first.at !== undefined && first.at !== null) {
        try {
          const resolved = resolveAt(bot, first.at as Anchor);
          target = { x: resolved.x, y: resolved.y, z: resolved.z };
        } catch {
          target = null;
        }
      }
      if (!target) {
        target = { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) };
      }
    }
    if (!skill || !target) return null;
    this.pruneTargetClusterFailures(now);
    // The parser stores [x,z] as [x,0,z] + groundY. That zero is not a requested height.
    const groundY = first.skill === 'goto' && !!first.groundY;
    const entry = this.findTargetClusterEntry(worldDimensionOf(bot), skill, target, groundY ? false : undefined, groundY);
    const closeRange = Math.hypot(target.x - pos.x, groundY ? 0 : target.y - pos.y, target.z - pos.z) < 10;
    const limit = closeRange ? TARGET_CLUSTER_REFUSE_COUNT + 2 : TARGET_CLUSTER_REFUSE_COUNT;
    if (!entry || entry.count < limit) return null;
    const destination = groundY ? `[${target.x},${target.z}]` : `(${target.x},${target.y},${target.z})`;
    return `目标区域 ${destination} 附近在过去 60 分钟内 ${skill} 已连续受阻 ${entry.count} 次（最近卡在：${entry.lastWhy}），本单不再重复派发。`
      + '勿在同一片区域微调坐标重试。先沿已走过的安全落脚点退回，或换入口；若困在地下，确认能安全施工才考虑 surface，或核实本服允许的返程方式。按实际高度与位移验收。';
  }

  private recordSpatialOutcome(steps: readonly SkillCall[], failed: boolean, why: string, code?: StepLanding['code']): void {
    if (planInvalidated(code)) return;
    const target = lastAbsoluteGoto(steps);
    const bot = this.opts.getBot();
    const pos = bot?.entity?.position;
    if (!target || !bot || !pos) return;
    const now = Date.now();
    const dim = worldDimensionOf(bot);
    const step = [...steps].reverse().find(s => s.skill === 'goto' && !s.dryRun);
    // Crouch-specific start failures already have a local retry budget. They
    // give no evidence that a nearby destination is unreachable on foot.
    if (failed && code === 'control-no-progress' && step?.skill === 'goto'
      && sneakDeparture(bot, step.posture) && !bodyInWater(bot)) return;
    // Exact occupancy is a constraint on a single feet cell, not evidence about
    // routes to a nearby entrance. The exact request ledger and live collision
    // preflight still apply. Never count this as a failure of the whole area.
    if (failed && step?.skill === 'goto' && step.exact
      && /精确落脚格(?:的身体空间被|被占用)/u.test(why)) return;
    this.recordTargetClusterOutcome('goto', target, dim, failed, why, now, step?.skill === 'goto' && !!step.groundY);
    const occupied = why.includes('目标那一格站不进人');
    const near = (entry: (typeof this.spatialFailures)[number]): boolean => normalizeDimension(entry.dimension) === dim
      && (occupied || entry.why.includes('目标那一格站不进人')
        ? entry.target.x === target.x && entry.target.y === target.y && entry.target.z === target.z
        : Math.hypot(target.x - entry.target.x, target.y - entry.target.y, target.z - entry.target.z) <= NEARBY_GOAL_DISTANCE
          && Math.hypot(pos.x - entry.from.x, pos.y - entry.from.y, pos.z - entry.from.z) < EXACT_FAILURE_RETRY_DISTANCE);
    this.spatialFailures = this.spatialFailures.filter((entry) => now - entry.at < EXACT_FAILURE_WINDOW_MS);
    if (!failed) {
      // Reaching an already-satisfied GoalNear can succeed without moving at all.
      // Keep the short-lived request keyed by its starting cell so another
      // identical goto from that cell is refused; real movement naturally
      // changes the next request's key.
      this.spatialFailures = this.spatialFailures.filter((entry) => normalizeDimension(entry.dimension) !== dim
        || Math.hypot(target.x - entry.target.x, target.y - entry.target.y, target.z - entry.target.z) > PROVEN_TARGET_DISTANCE);
      return;
    }
    const prior = this.spatialFailures.find(near);
    if (prior) {
      prior.count++;
      prior.at = now;
      prior.why = maskCoords(why).slice(0, 180);
      return;
    }
    this.spatialFailures.push({ count: 1, at: now, why: maskCoords(why).slice(0, 180), dimension: dim,
      target, from: { x: pos.x, y: pos.y, z: pos.z } });
    if (this.spatialFailures.length > 32) this.spatialFailures.shift();
  }

  private clearSpatialFailuresForChangedBlock(cell: Cell, dimension: string): void {
    this.spatialFailures = this.spatialFailures.filter((entry) => normalizeDimension(entry.dimension) !== dimension
      || (Math.hypot(cell.x - entry.from.x, cell.y - entry.from.y, cell.z - entry.from.z) > 5
        && Math.hypot(cell.x - entry.target.x, cell.y - entry.target.y, cell.z - entry.target.z) > PROVEN_TARGET_DISTANCE));
    for (const [key, entry] of this.exactFailures) {
      if (key.includes('"skill":"goto"') && entry.from?.dimension === dimension
        && Math.hypot(cell.x - entry.from.x, cell.y - entry.from.y, cell.z - entry.from.z) <= 5) {
        this.exactFailures.delete(key);
      }
    }
    this.recentGotoRequests.clear();
    this.clearTargetClusterNear(cell, dimension, 12);
  }

  private recordStalledCancel(task: RunningTask, now: number): void {
    if (task.steps[task.stepIndex]?.skill !== 'goto' || task.goalProgressAt === undefined
      || now - task.goalProgressAt < STALLED_CANCEL_MS || now - task.stepStartedAt < STALLED_CANCEL_MS) return;
    const why = `叫停前 ${Math.round((now - task.goalProgressAt) / 1000)} 秒没有接近目标`;
    this.recordSpatialOutcome([task.steps[task.stepIndex]], true, why);
    this.opts.diag?.write({ lane: 'task', event: 'stalled-navigation-cancelled', taskId: task.id,
      msg: why, data: { step: task.stepIndex + 1, goal: lastAbsoluteGoto([task.steps[task.stepIndex]]) }, incident: true });
  }

  private recordExactOutcome(steps: readonly SkillCall[], failed: boolean, why: string,
    admissionRule?: string): number | undefined {
    const openStorage = this.openStorageKey(steps);
    if (!failed && steps.some((step) => step.skill === 'take' || step.skill === 'compact')) {
      this.fullOpenStorageFailures.clear();
    }
    if (failed && openStorage && /当前窗口没有存进|那一边没空位了/.test(why)) {
      const prior = this.fullOpenStorageFailures.get(openStorage);
      const now = Date.now();
      this.fullOpenStorageFailures.set(openStorage, {
        count: prior && now - prior.at < 120_000 ? prior.count + 1 : 1,
        at: now, why: maskCoords(why).slice(0, 160),
      });
    }
    if (!retryGuardApplies(steps) && !admissionRule) return;
    const exactKey = JSON.stringify(steps);
    const sourceKey = openTakeRetryKey(steps);
    const bot = this.opts.getBot();
    const namedKey = steps.length === 1 ? namedTakeRetryKey(steps, bot) : null;
    if (!failed) {
      this.exactFailures.delete(exactKey);
      if (sourceKey) this.exactFailures.delete(sourceKey);
      if (namedKey) this.exactFailures.delete(namedKey);
      return;
    }
    const key = namedKey ?? (sourceKey && /当前窗口没取到|当前没有打开可取东西的容器窗口/.test(why)
      ? sourceKey : exactKey);
    const now = Date.now();
    for (const [entryKey, entry] of this.exactFailures) {
      if (now - entry.at >= EXACT_FAILURE_WINDOW_MS) this.exactFailures.delete(entryKey);
    }
    const prior = this.exactFailures.get(key);
    const inventoryStamp = steps.some((step) => step.skill === 'craft')
      ? this.retryInventoryStamp(bot) : null;
    const at = bot?.entity?.position;
    const from = at && bot ? { x: at.x, y: at.y, z: at.z, dimension: worldDimensionOf(bot) } : null;
    const windowTake = Boolean(namedKey) || steps.some((step) => step.skill === 'take' && step.from === 'open');
    const samePlace = windowTake || !prior?.from || !from || (prior.from.dimension === from.dimension
      && Math.hypot(from.x - prior.from.x, from.y - prior.from.y, from.z - prior.from.z) < EXACT_FAILURE_RETRY_DISTANCE);
    const admissionInventoryStamp = admissionRule ? this.retryInventoryStamp(bot) : undefined;
    const admissionTargetBlock = admissionRule ? this.admissionBlockStamp(steps) : undefined;
    const changedAdmission = admissionRule && prior?.admissionRule
      && (prior.admissionRule !== admissionRule || prior.admissionInventoryStamp !== admissionInventoryStamp
        || prior.admissionTargetBlock !== admissionTargetBlock);
    const count = prior && now - prior.at < EXACT_FAILURE_WINDOW_MS && samePlace
      && prior.inventoryStamp === inventoryStamp && !changedAdmission ? prior.count + 1 : 1;
    const evidence = namedKey ? this.takeEvidenceNote(steps, now) : null;
    const takeProof = evidence?.proof;
    this.exactFailures.set(key, { count, at: now, why: maskCoords(why).slice(0, 180), from, inventoryStamp,
      ...(takeProof ? { takeProof } : {}),
      ...(admissionRule ? { admissionRule, admissionInventoryStamp, admissionTargetBlock } : {}) });
    return count;
  }

  private retryInventoryStamp(bot: Bot | null): string | null {
    if (!bot?.inventory?.items) return null;
    return bot.inventory.items()
      .map((item) => `${item.type}:${item.count}`)
      .sort().join('|');
  }

  /** Farming validity also depends on the loaded support and cover cells. */
  private admissionBlockStamp(steps: readonly SkillCall[]): string | null {
    const bot = this.opts.getBot();
    if (!bot) return null;
    const readings: string[] = [];
    for (const step of steps) {
      if (step.skill !== 'use' || !step.at || !step.item) continue;
      if (!isHoeUseItem(step.item) && !SEED_CROP[step.item] && step.item !== 'nether_wart') continue;
      const cell = this.precheckDeps(bot).resolve(step.at);
      if (!cell) continue;
      for (const dy of [-1, 0, 1]) {
        const at = { ...cell, y: cell.y + dy };
        const block = blockAtCell(bot, at);
        readings.push(`${at.x},${at.y},${at.z}:${block ? `${block.name}:${block.stateId}` : 'unloaded'}`);
      }
    }
    return readings.length ? readings.join('|') : this.observeTask(steps)?.targetBlock ?? null;
  }

  /**
   * 带 direction 的 `find` 是一个真实的行军循环(见 skillFind),不是原地扫一眼。
   * 受理刻把这一步的空间代价当场说出来:朝哪走、最多几格、走满时离重生点多远。
   *
   * 只报读数,不劝阻也不拦 —— 走不走是她的权衡(「出发前试算只拦事实,不拦权衡」)。
   * 重生点距离按**走满**算(方向单位向量 × distance),那是这一步的上界。
   *
   * 重生点之外再附一句离最近路标多远(「离『家』约 130 格」):重生点是系统给的
   * 一个点,路标是她自己命名的地方 —— 后者才是她盘算"走这一趟离家多远"时用的尺子。
   */
  private marchNote(steps: SkillCall[]): string | null {
    const legs = steps.filter(
      (c): c is Extract<SkillCall, { skill: 'find' }> => c.skill === 'find' && c.direction !== undefined,
    );
    if (legs.length === 0) return null;
    const anchor = this.opts.spawnAnchor?.();
    const spawnNote = anchor === null ? '你现在没有重生点' : '你的个人重生点尚未核实';
    const bot = this.opts.getBot();
    const feet = bot?.entity ? feetOf(bot) : null;
    /** 成对报告行军前后距出发点最近路标的距离。 */
    const drift = (at: Cell, end: Cell): string | null => {
      const from = this.opts.marks?.().nearest(at) ?? null;
      if (!from) return null;
      const was = Math.round(Math.hypot(at.x - from.x, at.z - from.z));
      const will = Math.round(Math.hypot(end.x - from.x, end.z - from.z));
      return `离「${from.name}」从 ${was} 格变成约 ${will} 格`;
    };
    const one = (c: Extract<SkillCall, { skill: 'find' }>): string => {
      const head = `这一步会朝${DIRECTION_ZH[c.direction!]}走最多 ${c.distance} 格`;
      if (!feet) {
        return anchor ? `${head}(离重生点多远算不出来:还没连上服务器)` : `${head},${spawnNote}`;
      }
      const end = marchEnd(feet, c.direction!, c.distance);
      // 上界估算:是估算这件事必须写在字面上(「约」)
      const near = drift(feet, end) ?? this.opts.marks?.().near(end, true) ?? null;
      if (!anchor) {
        return near ? `${head},走满时${near}(${spawnNote})` : `${head},${spawnNote}`;
      }
      if (anchor.dimension
        && normalizeDimension(anchor.dimension) !== worldDimensionOf(bot)) {
        return `${head},重生点在${zhDimension(anchor.dimension)},不和当前维度计算直线距离${near ? `;走满时${near}` : ''}`;
      }
      const away = Math.round(Math.hypot(end.x - anchor.x, end.z - anchor.z));
      return `${head},走满时离重生点 ${cellText(anchor)} 约 ${away} 格${near ? `、${near}` : ''}`;
    };
    return [...new Set(legs.map(one))].join(';');
  }

  /** 受理时报告长途 goto 的直线距离和步行估时，不自动拆航点或阻断。 */
  private hikeNote(steps: SkillCall[], origin: Cell | null): string | null {
    if (origin === null) return null;
    const out: string[] = [];
    const bot = this.opts.getBot();
    const dimension = bot ? worldDimensionOf(bot) : null;
    for (const c of steps) {
      if (c.skill !== 'goto') continue;
      if (dimension && c.dimension && normalizeDimension(c.dimension) !== dimension) continue;
      const resolved = resolveAnchors([c.at], origin);
      if (!Array.isArray(resolved)) continue;
      // 水平距离:goto [x,z] 的 y 要到执行那一刻才解,竖直分量在受理刻本来就是假的
      const dist = Math.hypot(resolved[0].x - origin.x, resolved[0].z - origin.z);
      if (dist <= LONG_GOTO_BLOCKS) continue;
      out.push(`这一步直线 ${Math.round(dist)} 格,步行约 ${fmtWalk(dist)}(平地不绕路、不挖不垫的下限)`);
    }
    return out.length > 0 ? out.join(';') : null;
  }

  /**
   * 受理刻的危险区陈述:这一单的目标点/行军终点落进了**她自己圈的**危险区。
   *
   * **措辞铁律(PWSR 主客观纪律):** 只说「你标记的危险区」这个事实,永远不写成
   * 系统的判断(不出现"危险""建议"这类词),也不拦不劝 —— 走不走是她的权衡。
   * 圈是她画的,她比系统更清楚圈里为什么危险,以及这一趟值不值。
   */
  private dangerNote(steps: SkillCall[]): string | null {
    try {
      const desk = this.opts.marks?.();
      if (!desk) return null;
      const bot = this.opts.getBot();
      if (!bot?.entity) return null;
      const target = new Set<string>();
      const march = new Set<string>();
      const feet = feetOf(bot);
      for (const call of steps) {
        if (call.skill === 'find' && call.direction !== undefined) {
          for (const n of desk.danger(marchEnd(feet, call.direction, call.distance))) march.add(n);
          continue;
        }
        const cell = targetCellOf(bot, call);
        if (cell) for (const n of desk.danger(cell)) target.add(n);
      }
      return [
        dangerNoteText([...target], '目标'),
        dangerNoteText([...march], '走满时的行军终点'),
      ].filter(Boolean).join(';') || null;
    } catch {
      return null; // 陈述不许成为故障源:算不出来就不说
    }
  }

  /**
   * 前置试算使用执行器的锚点解析、形状展开、方块读取与进食记录。
   * 全部包成不抛的形式:试算自己绝不许成为故障源。
   */
  private precheckDeps(bot: Bot): PrecheckDeps {
    return {
      resolve: (a) => { try { return resolveAt(bot, a as Anchor); } catch { return null; } },
      cellsOf: (c) => {
        try {
          const b = c as PlaceCall;
          if (!('anchors' in b)) return null;
          return shapeCells(bot, b.shape, b.anchors, b.fill, BUILD_CELL_CAP);
        } catch { return null; }
      },
      blockAt: (cell) => blockAtCell(bot, cell),
      lastAte: () => lastAteOf(bot),
      chests: this.chestBook(),
      deliveryStock: this.opts.deliveryStock,
      protectedRegion: this.opts.protectedRegion,
    };
  }

  /**
   * 受理回执里的「上次这一单什么下场」那一句;没有旧账、旧账太老或开关关着时静默。
   *
   * 15 分钟窗口:再往前的账她多半已经换了打法,拿出来只会误导。
   * 顺手清掉过期项——这张表按签名开条目,一场几百种,不清会一直长。
   */
  private priorOutcomeContext(steps: readonly SkillCall[]): string | null {
    const bot = this.opts.getBot();
    const position = bot?.entity?.position;
    if (!bot || !position || ![position.x, position.y, position.z].every(Number.isFinite)) return null;
    const from = { x: Math.floor(position.x), y: Math.floor(position.y), z: Math.floor(position.z) };
    return JSON.stringify([worldDimensionOf(bot), from, exactTaskKey(steps)]);
  }

  private priorNote(task: QueuedTask, now: number, round: RoundaboutSnapshot | null): string | null {
    if (this.opts.priorOutcome?.() === false) return null;
    for (const [k, v] of this.priorOutcomes) if (now - v.at > PRIOR_OUTCOME_WINDOW_MS) this.priorOutcomes.delete(k);
    const prev = this.priorOutcomes.get(taskSignature(task.steps));
    return task.priorContext && prev?.context === task.priorContext ? priorOutcomeNote(prev, now, round) : null;
  }

  /**
   * 记录窗口内同类签名的提交与首步开跑次数，仅报告事实。
   * 必须在 pump() 前取快照，避免将本次开跑计入先前尝试。
   */
  private noteSubmitted(sig: string, at: number, id: number, context?: string): RoundaboutSnapshot {
    for (const [k, v] of this.roundabout) {
      v.submits = v.submits.filter((submission) => at - submission.at <= PRIOR_OUTCOME_WINDOW_MS);
      if (v.submits.length === 0) this.roundabout.delete(k);
    }
    const entry = this.roundabout.get(sig) ?? { submits: [] };
    const ranBefore = entry.submits.filter((submission) => submission.started).length;
    const first = entry.submits[0]?.at ?? at;
    entry.submits.push({ id, at, started: false, context });
    this.roundabout.set(sig, entry);
    return { times: entry.submits.length, spanMs: at - first, ranBefore,
      samePlaceAndSteps: context ? entry.submits.filter(v => v.context === context).length : 0 };
  }

  /** 这一签名的单真开跑了(第 1 步进了执行循环) */
  private noteStarted(sig: string, id: number): void {
    const submission = this.roundabout.get(sig)?.submits.find((item) => item.id === id);
    if (submission) submission.started = true;
  }

  /**
   * Report the observed respawn anchor affected by the plan.
   * Moving the anchor is a host decision; no repeated-submission confirmation is required.
   * 寻路保护由 bridge 处理，拾取后的状态由 pickup 回报。
   */
  private spawnGuardNote(steps: SkillCall[], now: number): string | null {
    try {
      return this.spawnGuardVerdict(steps, now);
    } catch {
      return null; // 闸不许成为第二个故障源:算不出来就放行,由技能自己在出队刻说
    }
  }

  private spawnGuardVerdict(steps: SkillCall[], now: number): string | null {
    const anchor = this.opts.spawnAnchor?.();
    if (!anchor) return null;
    const bot = this.opts.getBot();
    if (!bot?.entity) return null;
    if (anchor.dimension
      && normalizeDimension(anchor.dimension) !== worldDimensionOf(bot)) return null;
    const guard = spawnGuardCells(bot, anchor);
    const at = cellText(guard[0]);
    for (let i = 0; i < steps.length; i++) {
      const call = steps[i];
      const where = steps.length > 1 ? `第 ${i + 1} 步` : '这一单';
      if (namesSpawnAnchor(bot, call, guard)) {
        return `${where}明确指向重生锚 ${at}；移走可能使当前重生点失效，是否搬迁由调用方决定，结果以服务端读数为准`;
      }
      const cells = shapeFootprint(bot, call, this.opts.blueprints?.() ?? null);
      const hit = cells?.find((c) => guard.some((g) => g.x === c.x && g.y === c.y && g.z === c.z));
      if (!hit) continue;
      this.opts.diag?.write({
        lane: 'task', event: 'spawn-anchor-observed',
        msg: `重生锚 ${at}:形状覆盖 ${cellText(hit)}`,
        data: { step: i + 1, hit, anchor, steps },
      });
      return `${where}的形状罩住了 ${cellText(hit)} —— 你的重生锚在 ${at},` +
        '可能影响当前重生点；是否调整范围或搬迁由调用方决定，结果以服务端读数为准。';
    }
    return null;
  }

  /**
   * Report a planned gravity block above the current body position.
   * Earlier movement or construction can change the eventual risk.
   */
  private gravityGuardNote(steps: SkillCall[]): string | null {
    try {
      return this.gravityGuardVerdict(steps);
    } catch {
      return null; // 同上:闸算不出来就放行
    }
  }

  private gravityGuardVerdict(steps: SkillCall[]): string | null {
    if (!steps.some((c) => c.skill === 'build' && ('blueprint' in c || isGravityBlock(c.material)))) {
      return null;
    }
    const bot = this.opts.getBot();
    if (!bot?.entity) return null;
    const desk = this.opts.blueprints?.() ?? null;
    const feet = feetOf(bot);
    const overheadCell = (c: Cell): boolean =>
      c.x === feet.x && c.z === feet.z && c.y > feet.y && c.y <= feet.y + GRAVITY_OVERHEAD;
    for (let i = 0; i < steps.length; i++) {
      const call = steps[i];
      if (call.skill !== 'build') continue;
      // 蓝图形态:哪一格放的是沙砾这类由 IR 步自己说,闸认的还是「落点在不在我头顶」
      if ('blueprint' in call) {
        const bad = blueprintFootprint(bot, call, desk)
          .find((c) => isGravityBlock(c.item) && overheadCell(c.cell));
        if (!bad) continue;
        this.opts.diag?.write({
          lane: 'task', event: 'gravity-overhead-observed',
          msg: `蓝图「${call.blueprint}」要把 ${bad.item} 计划放在当前站位上方 ${cellText(bad.cell)}`,
          data: { step: i + 1, blueprint: call.blueprint, material: bad.item, hit: bad.cell, feet },
        });
        return `${steps.length > 1 ? `第 ${i + 1} 步` : '这一单'}那张图会把${zhName(bad.item)}放在 `
          + `${cellText(bad.cell)},那是我头顶这一柱上的格子。${zhName(bad.item)}下面没有支撑就整块掉下来,`
          + '无支撑时有掩埋风险；本单前置步骤可能改变支撑或站位，实际施工仍按现场核验。';
      }
      if (!isGravityBlock(call.material)) continue;
      const overhead = 'anchors' in call && call.anchors.some((a) => isOverheadAnchor(a));
      const hit = overhead
        ? { x: feet.x, y: feet.y + 1, z: feet.z }
        : shapeFootprint(bot, call, desk)?.find(overheadCell);
      if (!hit) continue;
      this.opts.diag?.write({
        lane: 'task', event: 'gravity-overhead-observed',
        msg: `${call.material} 计划放在当前站位上方 ${cellText(hit)}`,
        data: { step: i + 1, material: call.material, hit, feet },
      });
      return `${steps.length > 1 ? `第 ${i + 1} 步` : '这一单'}要把${zhName(call.material)}放在 ${cellText(hit)},` +
        `那是我头顶这一柱上的格子。${zhName(call.material)}下面没有支撑就整块掉下来,` +
        '无支撑时有掩埋风险；本单前置步骤可能改变支撑或站位，实际施工仍按现场核验。';
    }
    return null;
  }

  /** 已知目标格错误且此前没有改地形的步骤时，拒绝必败的耕种任务。 */
  private definiteSoilPrecheckNote(steps: readonly SkillCall[]): { text: string; step: SkillCall } | null {
    if (this.opts.precheck?.() === false) return null;
    const bot = this.opts.getBot();
    if (!bot) return null;
    try {
      const deps = this.precheckDeps(bot);
      const hit = precheckSteps(bot, [...steps], deps).find(({ index, note }) =>
        ['use.hoeWrongBlock', 'use.hoeCovered', 'use.seedWrongBlock', 'use.seedFlooded', 'use.soilCell'].includes(note.rule)
        // 之前若已有挖掘、放置等动作，目标方块可能改变，仍交给执行刻判定。
        && steps.slice(0, index).every((step) => step.skill === 'goto'
          || (note.rule === 'use.seedWrongBlock' && step.skill === 'use' && !!step.item
            && isHoeUseItem(step.item))));
      if (!hit) return null;
      const step = steps[hit.index];
      let hint = '';
      if (hit.index === 0 && step.skill === 'use' && step.item && step.at !== undefined
        && (!step.face || step.face === 'up')) {
        const cell = deps.resolve(step.at);
        if (cell) hint = adjacentFarmFaceHint(bot, cell, step.item, deps.protectedRegion);
      }
      return {
        text: `第 ${hit.index + 1} 步的目标格已确认不适合耕种：${hit.note.text}。这单未入队；`
          + (hint || '按现场读数修正后可立即提交，不需要等待'),
        step,
      };
    } catch { return null; }
  }

  /** Reject only a first tunnel whose immediate, stable start already proves its geometry invalid. */
  private immediateTunnelPrecheckNote(steps: readonly SkillCall[], mode: QueueMode): { text: string; rule: string } | null {
    const first = steps[0];
    if (this.opts.precheck?.() === false || first?.skill !== 'tunnel' || first.dryRun) return null;
    // A queued predecessor, checkpoint, combat or environment owner can change the starting cell.
    // Keep those plans admissible and recheck from the real position when their step starts.
    if ((mode !== 'now' && (this.task || this.frozen || this.queue.length > 0))
      || this.checkpointDrain || this.escaping || this.holdReason() !== null || this.opts.busyWith?.()) return null;
    const body = this.opts.bodyState?.();
    if (body?.combatActive || body?.environmentOwnerKind) return null;
    const bot = this.opts.getBot();
    if (!bot || bot.entity?.onGround !== true || bodyInWater(bot) || flightState(bot).flying
      || bot.pathfinder?.isMoving?.() || goalOwnerKind(bot) !== null) return null;
    try {
      const hit = precheckSteps(bot, [first], this.precheckDeps(bot)).find(({ note }) =>
        note.level === 'hard' && ['tunnel.slope', 'tunnel.spiralAlignment', 'tunnel.openSkyTower'].includes(note.rule));
      if (!hit) return null;
      return { rule: hit.note.rule,
        text: `第 1 步的通道几何与当前脚格不符：${hit.note.text}。这单未入队，原任务与待办保留；按实际起点修正后可立即提交` };
    } catch { return null; }
  }

  /** 受理回执里的试算那一句;全通返回 null(静默) */
  private precheckNote(steps: SkillCall[]): string | null {
    if (this.opts.precheck?.() === false) return null;
    const bot = this.opts.getBot();
    if (!bot) return null;
    const hits = precheckSteps(bot, steps, this.precheckDeps(bot));
    if (hits.length > 0) {
      this.opts.diag?.write({
        lane: 'task', event: 'precheck',
        msg: `受理刻试算命中 ${hits.length} 条`,
        data: { hits: hits.map((h) => ({ step: h.index + 1, ...h.note })) },
      });
    }
    return renderPrecheckNotes(hits);
  }

  private takeDrainingContinuation(): QueuedTask | null {
    const drain = this.checkpointDrain;
    const continuation = drain?.continuation ?? null;
    if (drain) drain.continuation = null;
    return continuation && continuation.id !== this.task?.id ? continuation : null;
  }

  /** 撤销新机械原语保存的工作，不改变原有普通队列任务。 */
  private removeCheckpointWork(): QueuedTask[] {
    const dropped = this.queue.filter((task) => task.checkpointRequest || task.checkpointContinuation);
    this.queue = this.queue.filter((task) => !task.checkpointRequest && !task.checkpointContinuation);
    const continuation = this.takeDrainingContinuation();
    if (continuation && !dropped.some((task) => task.id === continuation.id)) dropped.push(continuation);
    return dropped;
  }

  private detachCheckpointOwner(taskId: number): void {
    for (const queued of this.queue) {
      if (queued.checkpointOwnerId === taskId) queued.checkpointOwnerId = undefined;
    }
  }

  private checkpointReady(task: RunningTask, bot: Bot, stable = true, boundary = false, navigation = false): boolean {
    if (this.task !== task || task.flag.aborted || this.stopped
      || task.flag.epoch !== this.executionEpoch || this.opts.getBot() !== bot) return false;
    if (!this.queue.some((queued) => queued.checkpointOwnerId === task.id)) return false;
    if (this.holdReason() !== null || this.opts.busyWith?.() || task.escape.active || (this.escaping && !boundary)
      || this.opts.bodyState?.().combatActive || this.opts.bodyState?.().environmentOwnerKind) return false;
    const owner = goalOwnerKind(bot);
    if (owner !== null && owner !== 'task') return false;
    if (bot.currentWindow || bot.inventory?.selectedItem || !inventoryReadConfirmed(bot)) return false;
    // Only pending meals can yield on a measured breathing surface. Inventory,
    // construction and opaque programs still require their original dry boundary.
    const surfaceMeal=surfacePauseReady(bot)&&this.queue.filter(q=>q.checkpointOwnerId===task.id)
      .every(q=>q.steps.length===1&&q.steps[0]?.skill==='eat');
    if (stable && bot.entity?.onGround !== true && !flightState(bot).flying && !surfaceMeal) return false;
    if ((!navigation && bot.pathfinder?.isMoving?.()) || bot.pathfinder?.isMining?.() || bot.pathfinder?.isBuilding?.()) return false;
    if (typeof bot.blockAt !== 'function' || !bot.entity?.position) return false;
    const foot = bot.blockAt(bot.entity.position.floored());
    const head = bot.blockAt(bot.entity.position.offset(0, 1.62, 0).floored());
    if (!foot || !head || (bodyInWater(bot)&&!surfaceMeal) || headInWater(bot)) return false;
    const hazard = hazardTouch(bot);
    return !hazard.touching && !hazard.submerged && !hazard.onFire;
  }

  private async checkpointTask(
    task: RunningTask, bot: Bot, resumeFrom: number, boundary: boolean, settle?: () => Promise<void>,
  ): Promise<void> {
    const call = task.steps[resumeFrom];
    // Native programs own an opaque continuation, not replayable skill steps.
    if (!boundary && (!call || !checkpointReplayable(call)
      || (call.skill === 'collect' && !task.count))) return;
    // A fixed goto or explicit follow can stop its owned path at a grounded checkpoint. Other work
    // retains its existing atomic boundaries; settling never interrupts a dig,
    // placement, container operation or another body owner.
    const navigation = !boundary && !!settle && (call?.skill === 'goto' || call?.skill === 'follow');
    if (this.checkpointDrain || !this.checkpointReady(task, bot, navigation || !settle, boundary, navigation)) return;
    const drain: CheckpointDrain = { task, bot, resumeFrom, boundary, phase: 'settling', continuation: null };
    this.checkpointDrain = drain;
    try {
      await settle?.();
    } catch (err) {
      if (err instanceof Aborted || task.flag.aborted || task.flag.epoch !== this.executionEpoch || this.stopped) {
        throw err instanceof Aborted ? err : new Aborted(task.flag.by);
      }
      this.checkpointDrain = null;
      this.opts.diag?.write({ lane: 'task', event: 'yield-deferred', taskId: task.id,
        msg: '检查点收尾未完成，继续原任务', data: { reason: (err as Error).message } });
      return;
    }
    if (task.flag.aborted || task.flag.epoch !== this.executionEpoch || this.stopped || this.opts.getBot() !== bot) {
      throw new Aborted(task.flag.by);
    }
    if (!this.checkpointReady(task, bot, true, boundary)) {
      this.checkpointDrain = null;
      return;
    }
    drain.continuation = {
      ...task,
      resumeFrom,
      interrupted: null,
      progress: boundary
        ? task.progress?.step === resumeFrom + 1 ? task.progress : undefined
        : { step: resumeFrom + 1, count: task.count },
      checkpointOwnerId: undefined,
      checkpointRequest: undefined,
      checkpointContinuation: true,
      resumeDimension: worldDimensionOf(bot),
    };
    drain.phase = 'yielded';
    task.flag.aborted = true;
    task.flag.by = '安全检查点让位';
    task.flag.controller.abort();
    this.opts.diag?.write({ lane: 'task', event: 'yield-draining', taskId: task.id,
      msg: '已保存检查点断点，等待当前执行实例完成收尾',
      data: { resumeFrom, boundary, count: task.count,
        requestIds: this.queue.filter((queued) => queued.checkpointOwnerId === task.id).map((queued) => queued.id) } });
    throw new Yielded();
  }

  /** 此回调在技能与执行器所有 finally 返回之后运行。 */
  private completeCheckpointDrain(task: RunningTask): void {
    const drain = this.checkpointDrain;
    if (!drain || drain.task !== task) return;
    this.checkpointDrain = null;
    if (this.task === task) this.task = null;
    const continuation = drain.continuation;
    if (continuation && !this.stopped && task.flag.epoch === this.executionEpoch && this.opts.getBot() === drain.bot) {
      const requested = this.queue.filter((queued) => queued.checkpointOwnerId === task.id);
      const last = this.queue.reduce((found, queued, index) => queued.checkpointOwnerId === task.id ? index : found, -1);
      this.queue.splice(last + 1, 0, continuation);
      const body = this.opts.bodyState?.();
      const goalOwner = goalOwnerKind(drain.bot);
      if (!task.scout && !this.opts.busyWith?.() && this.holdReason() === null && !this.escaping && !task.escape.active
        && !body?.combatActive && !body?.environmentOwnerKind && (goalOwner === null || goalOwner === 'task')) {
        releaseBody(drain.bot, '检查点收尾完成', this.opts.diag);
      }
      this.opts.report({ kind: 'suspended', taskId: task.id,
        text: `任务#${task.id} 已在安全检查点挂起，第 ${(continuation.resumeFrom ?? 0) + 1}/${task.steps.length} 步待续；`
          + (requested.length > 0 ? `先执行${requested.map((queued) => `任务#${queued.id}`).join('、')}，随后以原任务 ID 续做。`
            : '检查点请求已撤销，继续原任务。') });
      this.opts.diag?.write({ lane: 'task', event: 'yield-suspended', taskId: task.id,
        msg: '旧执行实例已退出，检查点断点进入队列',
        data: { resumeFrom: continuation.resumeFrom, requestIds: requested.map((queued) => queued.id) } });
    }
    this.pump();
  }

  /**
   * `queue:"now"` 的中断路径:掐掉手上这件(结局由受理回执点名,不另发汇报)。
   * 正在逃的任务不抢——逃岩浆的时候不插火把,急件在队头等它逃完。
   */
  private interrupt(): string | null {
    const checkpointDropped = this.removeCheckpointWork();
    for (const dropped of checkpointDropped) {
      this.reportCancelled(dropped, 'queue:"now" 的新任务顶替', Executor.frozenProgress(dropped));
    }
    const droppedNote = checkpointDropped.length > 0
      ? `撤掉了检查点待办 ${checkpointDropped.map((dropped) => `任务#${dropped.id}`).join('、')}` : null;
    const t = this.task;
    const frozen = this.frozen;
    if (!t && !frozen) return droppedNote;
    if (t && this.escaping) {
      return `${droppedNote ? `${droppedNote};` : ''}`
        + `手上这件正在自保(任务#${t.id}「${labelOf(t)}」),不抢它;它脱身之后立刻做这件`;
    }
    const notes: string[] = droppedNote ? [droppedNote] : [];
    if (t) {
      const at = this.progressOf(t);
      this.recordStalledCancel(t, Date.now());
      this.abortTask(t, '被 queue:"now" 的新任务顶替');
      this.reportCancelled(t, 'queue:"now" 的新任务顶替', at);
      notes.push(cancelledNote(
        `任务#${t.id}「${labelOf(t)}」`,
        t,
        at.step,
        'running',
      ) + `${t.count ? `(进度 ${t.count.done}/${t.count.total})` : ''}`);
    }
    if (frozen) {
      this.frozen = null;
      // suspend 的旧 RunningTask 可能还在同一调用栈里；同一个任务只补一条终态。
      if (!t || t.id !== frozen.id) {
        const at = Executor.frozenProgress(frozen);
        this.reportCancelled(frozen, 'queue:"now" 的新任务顶替', at);
        notes.push(cancelledNote(
          `战斗中待续的任务#${frozen.id}「${labelOf(frozen)}」`,
          frozen,
          at?.step ?? null,
          'frozen',
        ));
      }
    }
    return notes.join(';');
  }

  get rescueMealQueued(): boolean {
    return this.queue[0]?.rescueMeal === true && this.queue[0]?.startedAt === undefined;
  }

  /** First aid explicitly requested as a one-step replacement, not an
   * automatic decision to spend a rare item. Borrow only the landed fall
   * hold, for the original task. Movement and every other lease stay held. */
  wakeRescueMeal(bot: Bot, release: (step: SkillCall) => boolean): boolean {
    const head = this.queue[0];
    if (!head?.rescueMeal || this.task || this.stopped || this.checkpointDrain || head.startedAt !== undefined
        || this.queueHolds.external || this.queueHolds.environment || this.opts.getBot() !== bot) return false;
    const fall = this.queueHolds.fall?.token;
    const body = this.opts.bodyState?.();
    if ((!fall && !body?.combatActive) || body?.environmentOwnerKind || !(bot.health > 0)
        || bot.health > botMaxHealth(bot) / 2 || bot._client?.state !== 'play'
        || (bot as Bot & {isAlive?:boolean}).isAlive === false || nativeBodyBlockedReason(bot)
        || bot.currentWindow || bot.inventory.selectedItem || !inventoryReadConfirmed(bot)
        || !bot.entity?.onGround || readFallRecoverySurface(bot) !== 'dry'
        || this.queue.some(q => q.checkpointRequest || q.checkpointContinuation)
        || [...this.runningInstances.values()].includes(bot)) return false;
    const step = head.steps[0];
    if (step?.skill !== 'eat' || head.steps.length !== 1 || head.scout || head.program
        || !SPECIAL_FOODS.has(nativeFoodId(step.item))
        || !itemsInReach(bot).some(s => s.name === nativeFoodId(step.item) && s.count > 0)) return false;
    if (body?.combatActive && !release(step)) return false;
    // The owner may have synchronously invalidated the bot or cancelled work.
    if (this.opts.getBot() !== bot || this.queue[0] !== head || this.queueHolds.fall?.token !== fall
        || this.holdReason(fall) !== null || this.opts.busyWith?.()) return false;
    this.opts.diag?.write({lane:'task',event:'queued-rescue-meal',taskId:head.id,
      msg:'已落脚，原单先吃救急食物，保留其他动作的安全限制',
      data:{health:bot.health,fall:!!fall,combat:!!body?.combatActive,waitedMs:Date.now()-head.enqueuedAt}});
    this.pump(fall);
    // standDown(preempt) intentionally leaves the old suspended owner alone.
    // Requeue that checkpoint behind the meal without cancelling its identity.
    if (body?.combatActive && this.frozen?.frozenBy === 'combat') this.resume('combat');
    return true;
  }

  /** A transient movement owner released the body without holding a queue token. */
  wakeCheckpointQueue(bot: Bot): void {
    if (this.opts.getBot() !== bot || bot._client.state !== 'play' || (bot as Bot & { isAlive?: boolean }).isAlive === false
      || !(bot.health > 0) || nativeBodyBlockedReason(bot)) return;
    if (this.queue.some(task => task.checkpointRequest || task.checkpointContinuation)) this.pump();
  }

  /** 队列空着且没在做事就开下一件;身体被战斗占着时闸住(resume 时再泵) */
  private pump(mealFall?: QueueHoldToken): void {
    const bot = this.opts.getBot();
    // A disconnected native promise may never return. Its finally belongs to the old Bot,
    // while same-Bot abort/death must still drain before sharing that body's controls.
    if (this.checkpointDrain && this.checkpointDrain.bot !== bot) this.checkpointDrain = null;
    if (this.stopped || this.task || this.checkpointDrain || this.holdReason(mealFall) !== null) return;
    if (this.opts.busyWith?.()) return;
    if (this.queue.some((queued) => queued.checkpointRequest || queued.checkpointContinuation)) {
      const body = this.opts.bodyState?.();
      const owner = goalOwnerKind(this.opts.getBot());
      if (body?.combatActive || body?.environmentOwnerKind || this.escaping
        || (owner !== null && owner !== 'task')
        || [...this.runningInstances].some(([running, instance]) => instance === bot && running.flag.aborted)) return;
    }
    const next = this.queue.shift();
    if (!next) return;
    // 反射自保时会在没有任务的情况下下寻路目标;新任务一律接管,否则一边合成
    // 一边被上一轮的逃跑路线带着走
    if (!next.scout) {
      dropGoal(this.opts.getBot(), 'task', `新任务#${next.id}接管身体`, this.opts.diag);
    }
    const flag: AbortFlag = { controller: new AbortController(), aborted: false, by: null, epoch: this.executionEpoch };
    const now = Date.now();
    // 打转账只记第一次开跑:断点续做是同一单接着跑,不是又下了一单
    if (next.startedAt === undefined) this.noteStarted(taskSignature(next.steps), next.id);
    this.task = {
      ...next, startObservation: next.startObservation ?? this.observeTask(next.steps) ?? undefined,
      stepLog: next.stepLog ?? [], flag, escape: { active: false },
      startedAt: next.startedAt ?? now, stepIndex: 0, stepStartedAt: now, count: null,
    };
    this.opts.diag?.write({
      lane: 'task', event: 'start', taskId: next.id,
      msg: `开始任务#${next.id}「${labelOf(next)}」`,
      data: { steps: next.steps, waiting: this.queue.length },
    });
    const running = this.task;
    if (next.checkpointContinuation) {
      this.opts.report({ kind: 'resumed', taskId: next.id,
        text: `任务#${next.id} 从安全检查点续做，第 ${(next.resumeFrom ?? 0) + 1}/${next.steps.length} 步。` });
      this.opts.diag?.write({ lane: 'task', event: 'yield-resumed', taskId: next.id,
        msg: '检查点断点以原任务 ID 续做',
        data: { resumeFrom: next.resumeFrom, count: next.progress?.count ?? null } });
    }
    this.runningInstances.set(running, bot);
    void this.run(running, flag, mealFall).finally(() => {
      this.runningInstances.delete(running);
      this.completeCheckpointDrain(running);
      if (!this.task && this.queue.some((queued) => queued.checkpointRequest || queued.checkpointContinuation)) this.pump();
    });
  }

  /**
   * 可恢复夺手:当前任务断点挂起,不是抢占——preempt 会撤空整条队列。当前步骤走
   * checkAbort 通道中止;不可重跑的步(reRunnable)恢复时按没做成算。战斗由 busyWith
   * 闸住，环境危机另持 queueHold，二者都在安全交还后续做。
   */
  suspend(by = '战斗', owner: QueueFreezeOwner = 'combat', cause?: UnarmedInterruption): void {
    if (this.stopped || this.frozen) return;
    const t = this.task;
    if (!t) return;
    if (this.checkpointDrain?.task === t && this.checkpointDrain.phase === 'yielded') return;
    const boundary = this.checkpointDrain?.task === t && this.checkpointDrain.boundary
      ? this.checkpointDrain.resumeFrom : null;
    const find = t.findContinuations?.get(t.stepIndex);
    if (find) find.interrupted = true;
    this.abortTask(t, by);
    if (t.program) { this.reportCancelled(t, by, null); return; }
    const idem = reRunnable(t.steps[t.stepIndex]);
    if (owner === 'combat' && cause === 'unarmed-hit' && boundary === null && idem && t.buildBaseline?.index === t.stepIndex) {
      t.buildBaseline.approach.interruptedUnarmed(Date.now());
    }
    // Unarmed retaliation and retreat both suspend a walk. Contact alone
    // is not a retreat from a build site or a reason to interrupt a checkpoint.
    const unarmedWalk = owner === 'combat' && (cause === 'unarmed-hit' || cause === 'unarmed-contact') && boundary === null && idem
      ? t.unarmedWalk : undefined;
    this.frozen = {
      id: t.id, steps: t.steps, scout: t.scout, enqueuedAt: t.enqueuedAt, startedAt: t.startedAt,
      resumeFrom: boundary ?? (idem ? t.stepIndex : t.stepIndex + 1),
      interrupted: boundary !== null || idem ? null : t.stepIndex,
      craftBaseline: t.craftBaseline?.index === t.stepIndex ? t.craftBaseline : undefined,
      buildBaseline: t.buildBaseline?.index === t.stepIndex ? t.buildBaseline : undefined,
      unarmedWalk,
      unarmedContactResume: unarmedWalk && cause === 'unarmed-contact' ? true : undefined,
      progress: boundary !== null ? t.progress : { step: t.stepIndex + 1, count: t.count },
      // 已经做掉的步跟着任务走:重建 ctx 会丢,重跑会报假失败
      absorbed: t.absorbed,
      findOrigins: t.findOrigins,
      findContinuations: t.findContinuations,
      // 各步终态的账同理:挂起前跑成的那几步,断点被撤时还得说得出来
      stepLog: t.stepLog,
      queueTailNotified: t.queueTailNotified,
      intended: t.intended,
      frozenBy: owner,
      checkpointOwnerId: t.checkpointOwnerId,
      checkpointRequest: t.checkpointRequest,
      checkpointContinuation: t.checkpointContinuation,
      resumeDimension: t.resumeDimension,
    };
    this.opts.diag?.write({
      lane: 'task', event: 'suspend', taskId: t.id,
      msg: `任务#${t.id}「${labelOf(t)}」在第 ${t.stepIndex + 1} 步被挂起(${by}),交还身体后续做`,
      data: { stepIndex: t.stepIndex, reRunnable: idem, by },
    });
  }

  /**
   * 步边界上的冻结:这一步**还没开跑**,断点就落在它自己身上。
   *
   * 与 `suspend()` 的差别只在断点算法:那一条是"跑到一半被夺手",非幂等步按做了一半
   * 算(`resumeFrom = stepIndex + 1`、记 `interrupted`);这一条是"还没开工就被拦下",
   * 无论幂等与否都从这一步原样重来。
   */
  private freezeBeforeStep(t: RunningTask, i: number, why: string): boolean {
    // 断点只有一个槽。已经被别人(战斗)占着时不抢,照旧往下跑 —— 抢了等于把那一单丢掉
    if (this.stopped || this.frozen) return false;
    this.frozen = {
      id: t.id, steps: t.steps, scout: t.scout, enqueuedAt: t.enqueuedAt, startedAt: t.startedAt,
      resumeFrom: i, interrupted: null,
      queueTailNotified: t.queueTailNotified,
      absorbed: t.absorbed, stepLog: t.stepLog, intended: t.intended,
      findOrigins: t.findOrigins, frozenBy: 'queue',
      findContinuations: t.findContinuations,
      checkpointOwnerId: t.checkpointOwnerId,
      checkpointRequest: t.checkpointRequest,
      checkpointContinuation: t.checkpointContinuation,
      resumeDimension: t.resumeDimension,
    };
    this.abortTask(t, why);
    this.opts.diag?.write({
      lane: 'task', event: 'hold-step-boundary', taskId: t.id,
      msg: `任务#${t.id}「${labelOf(t)}」的第 ${i + 1} 步没开工:队列还冻着(${why}),等安全了再从这一步接着做`,
      data: { stepIndex: i, why },
    });
    return true;
  }

  /**
   * 战斗收工:解冻,挂起的任务放回队头从断点续做。返回给她的一句说明。
   *
   * `owner` 是解冻者组。断点归哪一组冻就只由哪一组解:别人的断点原样冻着,
   * 只把队列推一下。
   */
  resume(owner: QueueFreezeOwner = 'combat'): string | null {
    const f = this.frozen;
    if (f && f.frozenBy !== undefined && f.frozenBy !== owner) {
      this.pump();
      return null;
    }
    this.frozen = null;
    if (f) {
      const lastRequest = this.queue.reduce((last, queued, index) =>
        queued.checkpointRequest && queued.checkpointOwnerId === f.id ? index : last, -1);
      this.queue.splice(lastRequest + 1, 0, f);
    }
    this.pump();
    if (!f) return null;
    const at = f.resumeFrom ?? 0;
    const step = describeSkill(f.steps[Math.min(at, f.steps.length - 1)]);
    const carried = resumedCollect(f, at);
    return f.interrupted !== null && f.interrupted !== undefined
      ? `刚才任务#${f.id} 的第 ${f.interrupted + 1} 步做到一半被打断,那一步不重做(${f.steps[f.interrupted]?.skill === 'control' ? '重放会重复移动，需重新观察' : '重做会再扣一次料'}),后面的接着来`
      : `刚才做到一半的任务#${f.id} 接着做(第 ${at + 1} 步:${step}${carried ? `,${carried.note}` : ''})`;
  }

  /**
   * mc_stop：停止当前任务、撤销队列(挂起待续的也算)；全空返回 null。
   */
  clear(_force = false): string | null {
    const t = this.task;
    const now = Date.now();
    const dropped = this.queue.splice(0);
    const continuation = this.takeDrainingContinuation();
    if (continuation) dropped.unshift(continuation);
    if (this.frozen) {
      dropped.unshift(this.frozen);
      this.frozen = null;
    }
    // 撤空队列时同时作废深坠与环境冻结令牌；旧持有者的恢复调用随之失效。
    const held = this.holdReason();
    this.releaseAllHolds();
    if (!t && dropped.length === 0) {
      if (held === null) return null;
      this.opts.diag?.write({
        lane: 'task', event: 'cleared',
        msg: `mc_stop 解除了队列冻结(${held})`,
        data: { dropped: [], releasedHold: held },
      });
      return `队列本来就空着;顺带解除了队列冻结(${held})`;
    }
    if (t) {
      const at = this.progressOf(t);
      this.noteRapidStop(t, now);
      this.recordStalledCancel(t, now);
      this.abortTask(t, 'mc_stop');
      this.reportCancelled(t, 'mc_stop 叫停', at);
    }
    // 被撤销的排队任务各自投递终态，供后续轮次读取。
    for (const d of dropped) {
      this.reportCancelled(d, 'mc_stop 撤单', Executor.frozenProgress(d));
    }
    this.opts.diag?.write({
      lane: 'task', event: 'cleared', taskId: t?.id,
      msg: `叫停${t ? `任务#${t.id}「${labelOf(t)}」` : ''}${dropped.length > 0 ? `,撤掉排着的 ${dropped.length} 件` : ''}`
        + (held !== null ? `,并解除队列冻结(${held})` : ''),
      data: { dropped: dropped.map((d) => ({ id: d.id, label: labelOf(d) })), releasedHold: held },
    });
    return [
      t ? `已叫停任务#${t.id}「${labelOf(t)}」` : null,
      dropped.length > 0 ? `撤掉了排在后面的 ${dropped.map((d) => `任务#${d.id}「${labelOf(d)}」`).join('、')}` : null,
      held !== null ? `队列冻结(${held})也解除了` : null,
    ].filter(Boolean).join(';');
  }

  /** Revoke only a caller-owned task, preserving unrelated work and rescue holds. */
  cancelTask(id: number, reason: string): boolean {
    const current = this.task?.id === id ? this.task : null;
    let pending: QueuedTask | null = null;
    if (this.frozen?.id === id) { pending = this.frozen; this.frozen = null; }
    if (this.checkpointDrain?.continuation?.id === id) pending = this.takeDrainingContinuation();
    const index = this.queue.findIndex((task) => task.id === id);
    if (index >= 0) pending = this.queue.splice(index, 1)[0];
    if (current) {
      const progress = this.progressOf(current);
      this.abortTask(current, reason);
      this.detachCheckpointOwner(id);
      this.reportCancelled(current, reason, progress);
    } else if (pending) this.reportCancelled(pending, reason, Executor.frozenProgress(pending));
    else return false;
    this.pump();
    return true;
  }

  /** 服务端明确拒绝当前动作时，终止这单并保留原话；后续排队任务照常排队。 */
  blockCurrentFromServer(reason: string): boolean {
    const task = this.task;
    if (!task) return false;
    const at = Date.now();
    const step = task.program?.name ?? describeSkill(task.steps[Math.min(task.stepIndex, task.steps.length - 1)]);
    const label = labelOf(task);
    const text = `[场上拒绝] 任务#${task.id}「${label}」第 ${task.stepIndex + 1}/${task.steps.length} 步「${step}」没做成:服务端提示 ${reason}；后续步骤未执行。`;
    this.abortTask(task, reason);
    this.detachCheckpointOwner(task.id);
    this.noteBlockedReason(reason, at, { task: `任务#${task.id}「${label}」`, step });
    this.notePriorOutcome(task, 'blocked', reason, at);
    const repeatFailure = this.noteRepeatOutcome(task, 'blocked', at);
    this.recordExactOutcome(task.steps, true, reason);
    const failedCall = task.steps[task.stepIndex];
    if (task.steps.length > 1 && failedCall?.skill === 'take' && failedCall.at) {
      this.recordExactOutcome([failedCall], true, reason);
    }
    if (task.steps[task.stepIndex]?.skill === 'goto') this.recordSpatialOutcome([task.steps[task.stepIndex]], true, reason);
    this.opts.diag?.write({ lane: 'task', event: 'blocked', taskId: task.id, msg: text,
      data: { reason, step }, incident: true });
    this.opts.report({ kind: 'blocked', text, taskId: task.id, ...(repeatFailure ? { repeatFailure } : {}) });
    this.cleanupDrainedBody(task);
    this.pump();
    return true;
  }

  /** 各槽合起来的一句冻结理由；都空着为 null。 */
  private holdReason(mealFall?: QueueHoldToken): string | null {
    const {environment, fall, external} = this.queueHolds;
    const bits = [environment?.reason, fall?.token === mealFall ? null : fall?.reason, external?.reason].filter(Boolean);
    return bits.length > 0 ? bits.join('、') : null;
  }

  /** 全部清空(mc_stop / 抢占 / 死亡 / 断线 / 停机)，旧令牌不能再恢复任务。 */
  private releaseAllHolds(): void {
    const had = Object.values(this.queueHolds).some(Boolean);
    this.queueHolds.environment = null;
    this.queueHolds.fall = null;
    this.queueHolds.external = null;
    // 回边:反射那边的令牌已经作废,别让它拿着旧票挡住这一轮危机的重新冻结
    if (had) this.opts.onHoldsReleased?.();
  }

  /**
   * 一槽释放。**另一槽还握着就不解冻断点** —— 两件事的解冻条件不同(环境要危险
   * 解除,深坠要稳定落脚),先满足的那一条不替另一条作数。两槽都空了才 `resume`。
   */
  private releaseHold(slot: QueueHoldSlot, token: QueueHoldToken): QueueResumeResult {
    if (this.queueHolds[slot]?.token !== token) return { released: false, note: null };
    this.queueHolds[slot] = null;
    const other = this.holdReason();
    if (other !== null) {
      this.opts.diag?.write({
        lane: 'task', event: 'hold-partial-release',
        msg: `${slot}那一槽解了,其他状态还冻着(${other}),队列不开闸`,
        data: { slot, stillHeld: other, frozenId: this.frozen?.id ?? null },
      });
      return { released: true, note: null, stillHeld: other };
    }
    return { released: true, note: this.resume('queue') };
  }

  /** 终止当前危险任务并保留排队计划；恢复由安全状态事件显式触发。 */
  stopCurrent(reason: string): QueueHoldToken {
    const token: QueueHoldToken = { owner: Symbol('queue-hold') };
    this.queueHolds.fall = { token, reason };
    const task = this.task;
    if (!task) return token;
    const progress = this.progressOf(task);
    this.abortTask(task, reason);
    this.detachCheckpointOwner(task.id);
    this.reportCancelled(task, reason, progress);
    return token;
  }

  /** Environment and external holds end combat without its normal resume callback.
   * Transfer the existing checkpoint in place. A release of only one hold must
   * neither start this work nor allow later work to jump ahead of it. */
  private suspendForBodyHold(reason: string): void {
    this.suspend(reason, 'queue');
    if (this.frozen?.frozenBy === 'combat') {
      this.frozen.frozenBy = 'queue';
      this.opts.diag?.write({ lane: 'task', event: 'combat-checkpoint-transfer', taskId: this.frozen.id,
        msg: '战斗断点已移交，等待身体安全后按原单恢复', data: { reason, resumeFrom: this.frozen.resumeFrom } });
    }
  }

  /** 环境危机冻结当前断点和整条队列；逃逸技能本身继续完成脱身。 */
  pauseForEnvironment(reason: string): QueueHoldToken {
    const token: QueueHoldToken = { owner: Symbol('environment-hold') };
    this.queueHolds.environment = { token, reason };
    const task = this.task;
    if (!task?.escape.active) this.suspendForBodyHold(`环境:${reason}`);
    const selfRescue = task?.escape.active === true;
    const msg = task && selfRescue
      ? `环境危机接管(${reason}),任务#${task.id}正在自救,后续队列冻结到安全落脚`
      : task
        ? `环境危机接管(${reason}),任务#${task.id}与队列冻结到安全落脚`
      : `环境危机接管(${reason}),队列冻结到安全落脚`;
    this.opts.diag?.write({
      lane: 'task', event: 'environment-hold', taskId: task?.id ?? this.frozen?.id,
      msg,
      data: { reason, taskId: task?.id ?? null, frozenId: this.frozen?.id ?? null, selfRescue },
    });
    this.opts.report({ kind: 'reflex', text: `[反射] ${msg};冻结期间新排的任务只排队不开跑。` });
    return token;
  }

  /** 只接受当前环境租约；有效释放会把冻结断点放回队首(除非深坠那一槽还冻着)。 */
  resumeAfterEnvironment(token: QueueHoldToken): QueueResumeResult {
    const out = this.releaseHold('environment', token);
    if (!out.released) return out;
    this.opts.diag?.write({
      lane: 'task', event: 'environment-resume',
      msg: out.note ?? '环境安全租约已释放,队列可以继续',
      data: { resumedTask: out.note !== null, stillHeld: this.holdReason() },
    });
    return out;
  }

  /** An explicit body restriction freezes even escape tasks; never replay an interrupted non-idempotent step. */
  pauseForExternal(reason: string, pose: 'downed' | null = null): QueueHoldToken {
    const token: QueueHoldToken = { owner: Symbol('external-hold') };
    this.queueHolds.external = { token, reason };
    this.suspendForBodyHold(reason);
    if (pose === 'downed') {
      // Escape is tied to the threat and position before incapacitation. Do not replay
      // a delayed escape into a new encounter (or move away from a pending rescue).
      // Snapshot the IDs under the external hold; a terminal callback can submit
      // fresh work. Never splice a step out of a chain and run its dependants.
      const stale = new Set<number>();
      for (const pending of [this.frozen, this.checkpointDrain?.continuation, ...this.queue]) {
        if (pending?.steps.some((s, i) => i >= (pending.resumeFrom ?? 0) && s.skill === 'flee')) {
          stale.add(pending.id);
        }
      }
      for (const id of stale) this.cancelTask(id, '倒地前的撤退计划已过期，恢复后按当前危险重新判断');
    }
    return token;
  }

  resumeAfterExternal(token: QueueHoldToken): QueueResumeResult {
    return this.releaseHold('external', token);
  }

  /** 坠落危险解除后继续仍在队列中的计划(除非环境那一槽还冻着)。 */
  resumeQueue(token: QueueHoldToken): boolean {
    return this.releaseHold('fall', token).released;
  }

  /** 主动 attack 正持有身体；被动三格巡检与受击接管据此让位。 */
  get attacking(): boolean {
    const step = this.task?.steps[this.task.stepIndex];
    return this.task !== null && (this.activeAttack !== null || step?.skill === 'attack');
  }

  ownsRanged(ownerToken: unknown): boolean {
    return this.attacking && this.activeAttack?.dead === false &&
      this.activeAttack.disconnected === false && ownerToken === this.activeAttack.token;
  }

  acceptsRangedHit(targetId: number, at = Date.now()): boolean {
    const attack = this.activeAttack;
    return attack !== null && attack.targetId === targetId && this.ownsRanged(attack.token) && !(
      attack.lastSwingTargetId === targetId && at - attack.lastSwingAt <= 1_500
    );
  }

  onBowEvent(event: BowEvent): void {
    if (event.kind !== 'hit' || !this.ownsRanged(event.ownerToken)) return;
    const attack = this.activeAttack!;
    if (event.targetId === attack.targetId) attack.rangedHits += 1;
  }

  noteCombatTargetHurt(targetId: number): void {
    const attack = this.activeAttack;
    if (!attack || targetId !== attack.lastSwingTargetId) return;
    if (Date.now() - attack.lastSwingAt > 1_500) return;
    attack.meleeHits += 1;
    attack.lastSwingTargetId = -1;
  }

  noteCombatTargetDead(target: number | { id?: number; uuid?: string }, fatalDamage?: TaskAttackLease['fatalDamage']): void {
    const attack = this.activeAttack;
    const selected = this.activeAttackTarget;
    if (!attack || !selected || attack.disconnected) return;
    // Keep the selected entity/UUID identity through despawn and asynchronous
    // preparation. A new entity reusing the numeric ID is not this target's death.
    if (!matchesDeathTarget(this.opts.getBot()?.entities, selected, target)) return;
    if (fatalDamage) {
      if (fatalDamage.victim.entityId !== selected.entity.id || fatalDamage.victim.uuid !== selected.uuid?.toLowerCase()) return;
      attack.fatalDamage = fatalDamage;
    }
    if (attack.dead) return;
    attack.dead = true;
    attack.deathObservedAt ??= Date.now();
    this.opts.ranged?.abort();
    dropGoal(this.opts.getBot(), 'task', '交战目标死了', this.opts.diag);
  }

  /** 连接消失会使旧 Bot 上的当前、冻结和排队工作全部失效。 */
  onConnectionLost(reason = 'Minecraft 连接断开'): void {
    this.executionEpoch += 1;
    this.destinations.clear();
    this.findHistory.clear();
    const current = this.task;
    const frozen = this.frozen;
    const queued = this.queue.splice(0);
    const continuation = this.takeDrainingContinuation();
    if (continuation) queued.push(continuation);
    if (current) {
      current.flag.aborted = true;
      current.flag.by = reason;
      current.flag.controller.abort();
    }
    if (this.activeAttack) this.activeAttack.disconnected = true;
    this.cancelActiveAttack();
    this.task = null;
    this.frozen = null;
    this.releaseAllHolds();
    dropGoal(this.opts.getBot(), 'link', '连接断开', this.opts.diag);

    const reported = new Set<number>();
    if (current) {
      reported.add(current.id);
      this.reportCancelled(current, reason, this.progressOf(current));
    }
    if (frozen && !reported.has(frozen.id)) {
      reported.add(frozen.id);
      this.reportCancelled(frozen, reason, Executor.frozenProgress(frozen));
    }
    for (const task of queued) {
      if (reported.has(task.id)) continue;
      reported.add(task.id);
      this.reportCancelled(task, reason, Executor.frozenProgress(task));
    }
    this.opts.diag?.write({
      lane: 'task', event: 'connection-cancelled', taskId: current?.id ?? frozen?.id ?? queued[0]?.id,
      msg: `${reason}，取消旧连接上的工作(${current ? 1 : 0} 当前、${frozen ? 1 : 0} 冻结、${queued.length} 排队)`,
      data: {
        epoch: this.executionEpoch,
        current: current?.id ?? null,
        frozen: frozen?.id ?? null,
        queued: queued.map((task) => task.id),
      },
    });
  }

  claimsCombat(targetId: number): boolean {
    return this.activeAttack?.targetId === targetId;
  }

  /** 受击仍归当前主动 attack；返回 true 让反射与被动会话不要再开第二套动作。 */
  onCombatHurt(attackerId: number, _name: string): boolean {
    const attack = this.activeAttack;
    if (!this.task || this.task.steps[this.task.stepIndex]?.skill !== 'attack') return false;
    if (!attack) {
      this.opts.diag?.write({
        lane: 'skill', event: 'attack-hurt', taskId: this.task.id,
        msg: `主动攻击起步时受击,归任务#${this.task.id}处理`,
        data: { attackerId, targetId: null, hurts: 1 },
      });
      return true;
    }
    attack.hurts += 1;
    attack.lastHurtAt = Date.now();
    this.opts.diag?.write({
      lane: 'skill', event: 'attack-hurt', taskId: this.task.id,
      msg: `主动攻击中受击,归任务#${this.task.id}处理`,
      data: { attackerId, targetId: attack.targetId, hurts: attack.hurts },
    });
    return true;
  }

  private acquireAttack(targetId: number): TaskAttackLease {
    this.cancelActiveAttack();
    const lease: TaskAttackLease = {
      token: {}, targetId,
      swings: 0, meleeHits: 0, arrows: 0, rangedHits: 0,
      hurts: 0, lastHurtAt: 0, lastSwingAt: 0, lastSwingTargetId: -1,
      dead: false, disconnected: false,
      deathObservedAt: null,
    };
    this.activeAttack = lease;
    const entity = this.opts.getBot()?.entities[targetId];
    this.activeAttackTarget = entity ? captureDeathTarget(entity) : null;
    return lease;
  }

  private releaseAttack(lease: TaskAttackLease): void {
    if (this.activeAttack !== lease) return;
    this.opts.ranged?.abort();
    this.activeAttack = null;
    this.activeAttackTarget = null;
  }

  private cancelActiveAttack(): void {
    if (!this.activeAttack) return;
    this.opts.ranged?.abort();
    this.activeAttack = null;
    this.activeAttackTarget = null;
  }

  /** 死亡是执行边界：旧身体上的当前、冻结和排队工作全部失效。 */
  cancelForDeath(): void {
    this.executionEpoch += 1;
    this.destinations.clear();
    this.findHistory.clear();
    this.cancelActiveAttack();
    const current = this.task;
    const frozen = this.frozen;
    const queued = this.queue.splice(0);
    const continuation = this.takeDrainingContinuation();
    if (continuation) queued.push(continuation);
    if (current) {
      current.flag.aborted = true;
      current.flag.by = '死亡';
      current.flag.controller.abort();
    }
    this.task = null;
    this.frozen = null;
    // 深坠/环境冻结的令牌随死亡作废;它单独出一句,泛化的 death-cancelled 对不上账
    // (「任务受理了却永不开跑」与「死亡撤单」在案卷里长得一模一样)
    const held = this.holdReason();
    this.releaseAllHolds();
    releaseBody(this.opts.getBot(), '死亡', this.opts.diag, 'link');
    const holdText = held ? `;当时队列还冻结着(${held}),那份排队计划因死亡作废` : '';
    // Accepted work must reach a real terminal receipt even when it never
    // started. Queue clearing alone leaves external coordinators waiting on
    // the old task forever after respawn. Keep the same identity/step ledger
    // contract used for connection loss; late old-body work stays epoch-fenced.
    const reported = new Set<number>();
    const reason = `死亡撤单${holdText}`;
    if (current) {
      reported.add(current.id);
      this.reportCancelled(current, reason, this.progressOf(current));
    }
    if (frozen && !reported.has(frozen.id)) {
      reported.add(frozen.id);
      this.reportCancelled(frozen, reason, Executor.frozenProgress(frozen));
    }
    for (const task of queued) {
      if (reported.has(task.id)) continue;
      reported.add(task.id);
      this.reportCancelled(task, reason, Executor.frozenProgress(task));
    }
    this.opts.diag?.write({
      lane: 'task', event: 'death-cancelled', taskId: current?.id ?? frozen?.id ?? queued[0]?.id,
      msg: `死亡取消了当前与待执行工作(${current ? 1 : 0} 当前、${frozen ? 1 : 0} 冻结、${queued.length} 排队)`
        + holdText,
      data: {
        epoch: this.executionEpoch,
        current: current?.id ?? null,
        frozen: frozen?.id ?? null,
        queued: queued.map((task) => task.id),
        releasedHold: held,
      },
    });
  }

  /**
   * 非预期维度变化撤销旧坐标计划；已发出的 server_travel 只保留自身并继续核验。
   * 当刻撤单并撤掉寻路目标(包括逃生目标),每一件各自投递取消终态。
   * 返回给 bot 的说明;没有可撤的东西时为 null。
   */
  cancelForDimensionChange(from: string, to: string, worlds?: { from: string | null; to: string | null }): string | null {
    // The world restarts Reflexes on this boundary, so its old tokens cannot
    // recover, even if no task was running. Invalidate them without resuming
    // old-coordinate work. An external body owner keeps its own lease.
    if (this.queueHolds.fall || this.queueHolds.environment) {
      this.queueHolds.fall = null;
      this.queueHolds.environment = null;
      this.opts.onHoldsReleased?.();
    }
    const t = this.task;
    const portal = t?.steps[t.stepIndex]?.skill === 'transit';
    const transition = t?.dimensionTransition;
    const expected = !!t && !t.flag.aborted && t.flag.epoch === this.executionEpoch
      && (portal || t.steps[t.stepIndex]?.skill === 'server_travel')
      && !!transition && transition.stepIndex === t.stepIndex && !transition.observed
      && transition.from === normalizeDimension(worlds?.from ?? from)
      && (!transition.destination || transition.destination === normalizeDimension(worlds?.to ?? to));
    const bot = this.opts.getBot();
    const goal = bot?.pathfinder?.goal ?? null;
    // 寻路目标的坐标同样属于旧维度,不管是谁下的都作废
    if (goal) dropGoal(bot, 'task', `维度从${zhDimension(from)}变成${zhDimension(to)}`, this.opts.diag);
    const dropped = this.queue.splice(0);
    if (this.frozen) {
      dropped.unshift(this.frozen);
      this.frozen = null;
    }
    if (!t && dropped.length === 0) return goal ? '旧维度的寻路目标已撤' : null;
    const by = worlds
      ? `世界变化中止(从${worlds.from ?? '未核实世界'}进入${worlds.to ?? '未核实世界'}，旧坐标需要重新观察)`
      : `维度变化中止(从${zhDimension(from)}进入了${zhDimension(to)},计划里的坐标是按${zhDimension(from)}写的)`;
    if (expected) {
      transition!.observed = true;
      for (const d of dropped) this.reportCancelled(d, by, Executor.frozenProgress(d));
      const travel = portal ? '穿门' : '服务端传送';
      this.opts.diag?.write({ lane: 'task', event: 'dimension-transition-observed', taskId: t!.id,
        msg: travel + '发生维度变化，当前任务继续核验落点；其他旧维度排队任务已撤',
        data: { from, to, taskId: t!.id, dropped: dropped.map(d => d.id) } });
      return `任务#${t!.id}的${travel}正在核验落点`
        + (dropped.length ? `；旧维度排队的 ${dropped.map(d => `任务#${d.id}`).join('、')} 已撤` : '');
    }
    if (t) {
      const at = this.progressOf(t);
      this.abortTask(t, by);
      this.reportCancelled(t, by, at);
    }
    for (const d of dropped) this.reportCancelled(d, by, Executor.frozenProgress(d));
    this.opts.diag?.write({
      lane: 'task', event: 'dimension-cancelled', taskId: t?.id ?? dropped[0]?.id,
      msg: `维度从${zhDimension(from)}变成${zhDimension(to)},撤了${t ? `任务#${t.id}` : ''}`
        + `${dropped.length > 0 ? `${t ? '和' : ''}排着的 ${dropped.length} 件` : ''},寻路目标已撤`,
      data: { from, to, current: t?.id ?? null, dropped: dropped.map((d) => d.id), hadGoal: goal !== null },
    });
    return [
      t ? `任务#${t.id}「${labelOf(t)}」已中止` : null,
      dropped.length > 0 ? `排着的 ${dropped.map((d) => `任务#${d.id}`).join('、')} 也撤了` : null,
      '寻路目标已撤,想在这边做事要按这边的坐标重新排',
    ].filter(Boolean).join(';');
  }

  /** 当前任务占用逃逸路径时为 true;反射层据此避免重复抢占。 */
  get escaping(): boolean {
    const t = this.task;
    if (!t) return false;
    // eat 属于回血自救，低血反射不得抢占。
    return t.escape.active || t.steps[t.stepIndex]?.skill === 'eat';
  }

  /** 进食占用主手直到消费回执或失败，战斗不能中途换武器。 */
  get eating(): boolean {
    return this.task?.steps[this.task.stepIndex]?.skill === 'eat';
  }

  /** Explicit equipment changes and cursor-recovery tosses own inventory slots until confirmation or failure. */
  get equipping(): boolean {
    const step = this.task?.steps[this.task.stepIndex];
    return step?.skill === 'equip' || (step?.skill === 'toss' && step.cursor === true);
  }

  /**
   * 自保反射接管寻路前终止当前任务及其排队任务;已处于逃逸状态的任务不被抢占。
   * 本方法不清除寻路目标,由紧随其后的反射 setGoal 替换旧目标。
   */
  preempt(reason: string): void {
    if (this.stopped) return;
    const t = this.task;
    if (t?.escape.active) return;
    const continuation = this.takeDrainingContinuation();
    // 抢占撤空队列时作废两种冻结令牌；旧令牌的恢复调用无效。
    const held = this.holdReason();
    this.releaseAllHolds();
    // 战斗窗口里没有"当前任务",但挂起待续的与排着的照样要撤:
    // 环境自保夺权(岩浆/溺水)之后,按原地写的计划已经不知道自己在哪了
    if (!t && !this.frozen && !continuation && this.queue.length === 0) {
      if (held !== null) {
        this.opts.diag?.write({
          lane: 'task', event: 'preempted',
          msg: `自保反射接管(${reason}),队列空着,顺带解除了队列冻结(${held})`,
          data: { reason, dropped: 0, releasedHold: held },
        });
      }
      return;
    }
    // 寻路目标由紧随其后的反射 setGoal 替换,这里不撤(见方法头注)
    if (t) {
      t.flag.aborted = true;
      t.flag.by = `自保反射:${reason}`;
      t.flag.controller.abort();
      this.cancelActiveAttack();
      this.task = null;
    }
    const dropped = this.queue.splice(0);
    if (continuation) dropped.unshift(continuation);
    if (this.frozen) {
      dropped.unshift(this.frozen);
      this.frozen = null;
    }
    // 抢占绕过 finish()，须在此投递各步骤终态。
    const landings = t ? Executor.landingsAtCut(t, this.progressOf(t)) : [];
    const text = (t
      ? `任务#${t.id}「${labelOf(t)}」被自保反射抢占(${reason}),已中断。`
      : `自保反射接管了(${reason})。`) +
      (dropped.length > 0 ? `排在后面的 ${dropped.length} 件也撤了,想接着做要重新排。` : '') +
      (t ? renderStepLandings(landings, t.steps.length) : '') +
      this.furnaceNote();
    this.opts.diag?.write({
      lane: 'task', event: 'preempted', taskId: t?.id ?? dropped[0]?.id, msg: text,
      data: { reason, dropped: dropped.length, releasedHold: held, landings },
    });
    const primary = t?.id ?? dropped[0]?.id;
    this.opts.report({ kind: 'superseded', text, taskId: primary });
    // Each accepted queue identity needs its own terminal. The aggregate notice
    // covers only the primary task; omitted IDs would remain accepted forever.
    for (const task of dropped) if (task.id !== primary)
      this.reportCancelled(task, `自保反射:${reason}`, Executor.frozenProgress(task));
  }

  /** 抢占回执附带账上仍有原料或成品的炉子，并标明是上次看见的数量。 */
  private furnaceNote(): string {
    const bot = this.opts.getBot();
    if (!bot?.game) return '';
    const cooking = this.chestBook()?.loadedFurnaces(String(bot.game.dimension ?? 'overworld')) ?? [];
    if (cooking.length === 0) return '';
    const one = (r: (typeof cooking)[number]): string => {
      const f = r.furnace!;
      const bits = [
        f.input ? `${zhName(f.input.name)}×${f.input.count} 没烧完` : null,
        f.output ? `输出槽有${zhName(f.output.name)}×${f.output.count}` : null,
      ].filter(Boolean);
      return `(${r.x}, ${r.y}, ${r.z}) 的${zhName(r.name ?? 'furnace')}里账上还有:${bits.join('、')}`;
    };
    return `另外,${cooking.map(one).join(';')}。`;
  }

  /**
   * 主动撤销任务时投递 cancelled 终态及各步骤结果，不改变队列或启动 pump。
   * 此同步路径绕过 finish() 的迟到回调保护，由清空、顶替和停机入口调用。
   * progress 为 null 表示任务尚未开始；结果按批投递，不单独唤醒模型。
   */
  private reportCancelled(
    task: QueuedTask,
    by: string,
    progress: { step: number; count: { done: number; total: number } | null } | null,
  ): void {
    task.program?.cancel(by);
    const head = task.steps.length > 1 ? `任务#${task.id}「${labelOf(task)}」` : `任务#${task.id}`;
    const where = task.program ? '原生程序已撤销，不自动重放' : progress
      ? `做到第 ${progress.step}/${task.steps.length} 步` +
        `${progress.count ? `(进度 ${progress.count.done}/${progress.count.total})` : ''}`
      : '一步都没开始';
    const landings = Executor.landingsAtCut(task, progress);
    const ledger = renderStepLandings(landings, task.steps.length);
    const text = `${head}没做完:${where},被${by}。${ledger}`;
    this.opts.diag?.write({
      lane: 'task', event: 'cancelled', taskId: task.id, msg: text,
      data: { by, landings },
    });
    this.opts.report({ kind: 'cancelled', text, taskId: task.id,
      steps: landings.map(landing => ({ step: landing.step, skill: task.steps[landing.step - 1]?.skill,
        what: landing.what, outcome: landing.outcome, why: landing.why,
        decision: 'decision' in landing && landing.decision ? landing.decision
          : stepDecision(landing.outcome, undefined, landing.outcome === 'cut' ? progress?.count ?? undefined : undefined),
        ...('observation' in landing && landing.observation ? { observation: landing.observation } : {}),
        ...('detail' in landing && landing.detail ? { detail: landing.detail } : {}),
        ...('observedEffect' in landing && landing.observedEffect ? { observedEffect: landing.observedEffect } : {}) })) });
  }

  /**
   * 断点被撤时的进度读数(reportCancelled 用)。`suspend()` 冻的断点带着正在跑的那一步
   * 与它的计数进度;步边界冻的没有步在跑,只报已落地的步数。
   */
  private static frozenProgress(
    f: QueuedTask,
  ): { step: number; count: { done: number; total: number } | null } | null {
    if (f.progress) return f.progress;
    const landed = f.resumeFrom ?? 0;
    return landed > 0 ? { step: landed, count: null } : null;
  }

  /**
   * 被切断那一刻的各步终态。已落地的照抄,**正在跑的那一步**补一条「做到一半被撤」
   * —— 它确实开跑过,说成"跳过"或干脆不提都不是事实。
   *
   * 只有"紧接着已落地那几步的下一步"才算正在跑的那一步(`step === 已落地数 + 1`)。
   * 非幂等步被战斗挂起时 `resumeFrom` 会跨过它,`progress.step` 因此指向一个**还没
   * 开跑**的步 —— 那一格不许编,被打断的那一步由 `interrupted` 自己认领。
   */
  private static landingsAtCut(
    task: QueuedTask,
    progress: { step: number; count: { done: number; total: number } | null } | null,
  ): Array<StepLanding | CutLanding> {
    const log: Array<StepLanding | CutLanding> = [...(task.stepLog ?? [])];
    const cut = (step: number, why: string | null): void => {
      const call = task.steps[step - 1];
      if (!call || log.some((l) => l.step === step)) return;
      log.push({ step, what: describeSkill(call), outcome: 'cut', why });
    };
    if (typeof task.interrupted === 'number') {
      cut(task.interrupted + 1, task.steps[task.interrupted]?.skill === 'control'
        ? '按键做到一半被打断，重放会重复移动，需重新观察' : '做到一半被打断,重做会重复扣料');
    }
    if (progress && progress.step === log.length + 1) {
      cut(progress.step, progress.count ? `进度 ${progress.count.done}/${progress.count.total}` : null);
    }
    return log;
  }

  /** 正在跑的那一单当下的进度读数(reportCancelled 用) */
  private progressOf(t: RunningTask): { step: number; count: { done: number; total: number } | null } {
    return { step: t.stepIndex + 1, count: t.count };
  }

  /** 手上这件被谁打飞的记在 flag 上:skill/aborted 那条日志的 `by` 只有这一个来源 */
  private abortTask(t: RunningTask, by: string): void {
    t.flag.aborted = true;
    t.flag.by = by;
    t.flag.controller.abort();
    if (this.checkpointDrain?.task === t) this.checkpointDrain.continuation = null;
    this.task = null;
    if (!t.scout) {
      this.cancelActiveAttack();
      releaseBody(this.opts.getBot(), `中止任务#${t.id}(${by})`, this.opts.diag);
    }
    t.program?.cancel(by);
  }

  /** 停止后丢弃所有任务;迟到回调不得修改状态或发送报告。 */
  shutdown(): void {
    // 停机先同步报告现存任务的取消终态，再置 stopped；finish 据此忽略迟到回调。
    if (this.task) this.reportCancelled(this.task, 'World 停止', this.progressOf(this.task));
    const continuation = this.takeDrainingContinuation();
    for (const d of [...(this.frozen ? [this.frozen] : []), ...(continuation ? [continuation] : []), ...this.queue]) {
      this.reportCancelled(d, 'World 停止', Executor.frozenProgress(d));
    }
    this.stopped = true;
    this.findHistory.clear();
    this.cancelActiveAttack();
    if (this.task) {
      this.task.flag.aborted = true;
      this.task.flag.by = 'World 停止';
      this.task.flag.controller.abort();
    }
    this.task = null;
    this.queue = [];
    this.frozen = null;
    this.releaseAllHolds();
    // 停止 World 时同时交还身体(目标、控制键、挖掘、右键)。
    releaseBody(this.opts.getBot(), 'World 停止', this.opts.diag, 'link');
  }

  private async run(task: RunningTask, flag: AbortFlag, mealFall?: QueueHoldToken): Promise<void> {
    const { id } = task;
    // 单步任务的标签就是它的回执:"任务#1「用剪刀右键羊」完成: 剪刀右键了羊"
    // 把同一件事说了两遍。多步任务才需要标签列出全程,好让"受阻于第几件"有参照。
    const label = (): string => `${task.steps.length > 1 ? `任务#${id}「${labelOf(task)}」` : `任务#${id}`}`;
    /**
     * 结局回执的时刻段:受理 → 结束、总耗时(含排队等待),排过队才多报排的那一段。
     * 她没有别的时钟——一张床被空手右键 45 次横跨 6 小时,回执一字不差;
     * done 到下一次 mc_do 的 p90 是 46 秒也只有这里看得出来。
     */
    const span = (): string => {
      const end = Date.now();
      const queued = task.startedAt - task.enqueuedAt;
      return `[${this.clock(task.enqueuedAt)}→${this.clock(end)} 共 ${fmtDur(end - task.enqueuedAt)}` +
        `${queued >= 1000 ? `,排队 ${fmtDur(queued)}` : ''}] `;
    };
    /**
     * 一步的回执行开头:步号 + 回念解析后的那一步 + 这一步用了多久。
     *
     * 步号与单步耗时都只在多步任务里出现:单步任务的整条 span 已经把总耗时说了,
     * 再报一遍这一步的用时就是同一个数说两遍(README「一件事只说一遍」)。
     */
    const stepLabel = (i: number): string =>
      `${task.steps.length > 1 ? `第 ${i + 1} 步 ` : ''}${serverCommandView(task.steps[i]) ?? JSON.stringify(receiptStep(task.steps[i]))}`;
    const trialOrigins = new Map<number, string>();
    const stepHead = (i: number, stepStart: number): string =>
      (task.steps.length > 1
        ? `${stepLabel(i)} 用时 ${fmtDur(Date.now() - stepStart)}`
        : stepLabel(i))
      + (trialOrigins.has(i) ? ` [只读试算，未执行；真实起点 ${trialOrigins.get(i)}；不继承前步假定位置或材料]` : '');
    /** 多步分行列,单步就跟在冒号后面 */
    const listOf = (entries: string[]): string =>
      entries.length > 1 ? `\n${entries.join('\n')}` : ` ${entries.join('')}`;
    if (flag.aborted || this.stopped || flag.epoch !== this.executionEpoch) return;
    const bot = this.opts.getBot();
    if (!bot) {
      task.program?.cancel('Minecraft 连接已结束，原生程序未执行');
      this.finish(flag, { kind: 'blocked', text: `${span()}${label()}执行不了:当前没连上服务器。`, taskId: id });
      return;
    }
    // An accepted duplicate may have waited for the output of a preceding job.
    if (!task.program && !task.resumeFrom && !task.stepLog.length) {
      const reuse = this.recentGearNote(task.steps);
      if (reuse) {
        this.finish(flag, { kind:'blocked', taskId:id, text: span() + label() + '开工前受阻：' + reuse });
        return;
      }
    }
    // Queued producers may finish with fewer materials than planned. Recheck
    // once the body becomes ours, before the first disposal has happened.
    if (!task.program && !task.resumeFrom && !task.stepLog.length && task.steps[0]?.skill === 'toss') {
      const correction = this.craftStockStartNote(task.steps, false);
      if (correction) {
        this.finish(flag, {kind:'blocked', taskId:id, text:`${span()}${label()}开工前受阻：${correction.text}`});
        return;
      }
    }
    let windowStep = 0;
    const windowInstances = new WeakMap<object, number>();
    let windowSequence = 0;
    const windowInstance = (window: NonNullable<Bot['currentWindow']> | null): number | null => {
      if (!window) return null;
      let instance = windowInstances.get(window);
      if (instance === undefined) windowInstances.set(window, instance = ++windowSequence);
      return instance;
    };
    const windows = new ContainerWindowOwnership(bot, {
      valid: () => !flag.aborted && !this.stopped && flag.epoch === this.executionEpoch && this.opts.getBot() === bot,
      scope: () => JSON.stringify([worldDimensionOf(bot), this.opts.searchContext?.().realm ?? 'current']),
      onEvent: ({ kind, window, source, heldWindow, candidateWindow, changedFields }) => {
        const event = `hold-window-${kind}`;
        this.opts.diag?.write({ lane: 'skill', event, taskId: id,
          msg: kind === 'bound' ? '任务已认领本次打开的容器窗口'
            : kind === 'candidate' ? '开窗步骤尚在验收，记录当前候选容器窗口'
              : kind === 'close-deferred' ? '候选窗口未收到本次完整内容，暂不关窗，避免旧玩家槽回写背包'
                : '容器窗口与本次开窗或已认领的窗口不一致',
          data: { step: windowStep, source, windowId: window.id, windowInstance: windowInstance(window),
            heldWindowId: heldWindow?.id ?? null, heldWindowInstance: windowInstance(heldWindow),
            candidateWindowId: candidateWindow?.id ?? null, candidateWindowInstance: windowInstance(candidateWindow),
            ...(changedFields ? { changedFields } : {}) } });
      },
    });
    const closeHeldWindow = (): void => windows.close();
    const onWindowClose = (window: NonNullable<Bot['currentWindow']> | null): void => windows.onWindowClose(window);
    if (typeof bot.on === 'function') bot.on('windowClose', onWindowClose);
    const ctx: SkillContext = {
      signal: flag.controller.signal,
      aborted: () => flag.aborted || this.stopped || flag.epoch !== this.executionEpoch,
      beginDimensionTransition: (destination) => {
        checkAbort(ctx);
        const transition = { stepIndex: task.stepIndex, from: worldDimensionOf(bot),
          ...(destination ? { destination: normalizeDimension(destination) } : {}), observed: false };
        task.dimensionTransition = transition;
        return () => { if (task.dimensionTransition === transition) delete task.dimensionTransition; };
      },
      checkpoint: async (settle) => {
        if (windows.heldWindow || windows.hasUnconfirmedOpening()) return;
        await this.checkpointTask(task, bot, task.stepIndex, false, settle);
      },
      abortedBy: () => flag.by ?? (this.stopped ? 'World 停止' : null),
      log: this.opts.log,
      fleeHealth: this.opts.fleeHealth ?? (() => 0),
      escape: task.escape,
      attack: {
        acquire: (targetId) => this.acquireAttack(targetId),
        release: (lease) => this.releaseAttack(lease),
        ranged: this.opts.ranged,
      },
      diag: this.opts.diag,
      taskId: id,
      clock: (ms) => this.clock(ms),
      policy: this.opts.policy,
      permitResourcePlacement: this.opts.permitResourcePlacement,
      inventorySynced: this.opts.inventorySynced,
      previewResourcePlacement: this.opts.previewResourcePlacement,
      allowPlacementHint: (cell,item) => !this.opts.protectedRegion?.(cell) && this.opts.allowPlacementHint?.(cell,item)!==false,
      reserveHits: [],
      probeRoutes: this.opts.probeRoutes,
      probeRoutesAsync: this.opts.probeRoutesAsync,
      blockOpenWaterTravel: this.opts.blockOpenWaterTravel,
      probeTarget: this.opts.probeTarget,
      digBackoffSince: this.opts.digBackoffSince,
      bodyState: () => ({
        combatActive: this.opts.bodyState?.().combatActive ?? false,
        environmentOwnerKind: this.opts.bodyState?.().environmentOwnerKind ?? null,
        queueHold: this.holdReason(),
        frozenTaskId: this.frozen?.id ?? null,
      }),
      chests: this.chestBook(),
      works: this.opts.works,
      scaffolds: this.opts.scaffolds,
      getChests: this.opts.getChests,
      materialFloor: this.opts.materialFloor,
      transferRule: this.opts.transferRule,
      deliveryStock: this.opts.deliveryStock,
      missingGoalStock: this.opts.missingGoalStock,
      probeMemo: this.probeMemo,
      explored: this.opts.explored,
      search: {
        history: this.findHistory,
        scope: () => this.findScope(bot),
      },
      showTempo: this.opts.showTempo,
      holdWindow: (window) => windows.retain(window, 'skill'),
      spawnNote: this.opts.spawnNote,
      serverFeedbackSince: this.opts.serverFeedbackSince,
      spawnAnchor: this.opts.spawnAnchor,
      blueprints: this.opts.blueprints,
      marks: this.opts.marks,
    };
    if (task.program) {
      let error: unknown;
      try { await task.program.run(bot, ctx); checkAbort(ctx); }
      catch (caught) { error = caught; }
      finally {
        bot.off('windowClose', onWindowClose);
        if (!ctx.aborted() && this.task === task) {
          closeHeldWindow();
          releaseBody(bot, `原生程序#${id}结束`, this.opts.diag);
        }
      }
      if (!ctx.aborted()) this.finish(flag, { taskId: id, kind: error ? 'blocked' : 'done',
        text: `${span()}原生程序「${task.program.name}」${error ? `受阻：${String(error)}` : '结束；具体效果以原生调用读数和程序返回值核验'}` });
      return;
    }
    const results: string[] = [];
    /** 同一根因导致的连续跳步合并为一条回执，保留最早失败步骤的编号。 */
    interface SkipRun { from: number; to: number; root: number; rootOutcome: string; whys: string[]; calls: SkillCall[] }
    /** 没做成的与被跳过的步:一份回执里一起报;跳过的按连续段记(见 SkipRun) */
    const blockedSteps: Array<string | SkipRun> = [];
    /** 被跳过的步序(1 起)→ 拖垮它的根因步序:跳过链要追到真正没做成的那一步 */
    const skipRoot = new Map<number, number>();
    const renderBlocked = (e: string | SkipRun): string => {
      if (typeof e === 'string') return e;
      if (e.from === e.to) return `${stepLabel(e.from)} 跳过(${e.whys[0]})`;
      const n = e.to - e.from + 1;
      const rootWhy = e.rootOutcome === 'noop' ? '没什么可做的' : '没做成';
      return `第 ${e.from + 1}~${e.to + 1} 步 没跑(第 ${e.root} 步${rootWhy},这 ${n} 步一环扣一环都要用它的产出):`
        + e.calls.map((c) => serverCommandView(c) ?? JSON.stringify(receiptStep(c))).join(';');
    };
    /**
     * 无事可做的步:陈述句单独成段,不进「没做成」那一堆。
     * 它不影响任务终态——一单里只有这类,任务照样是「完成」。
     */
    const noopSteps: string[] = [];
    /** 做了一部分的步:缺口点名,任务终态降成「做了一部分」 */
    const partialSteps: string[] = [];
    /** 这一单头一次卡住的理由;进「同一件事上次什么下场」的账(见 priorOutcomes) */
    let firstWhy: string | null = null;
    /** 这一单各步受阻理由的归并键;头条按它比对(见 blockedHeadline) */
    const myBlockedKeys = new Set<string>();
    /** 这一单有没有卡在「东西」上:有就在终态回执末尾贴一份当刻全量背包(见 bagNow) */
    let bagDue = false;
    const scenes: string[] = [];
    const steps = task.steps;
    let expectedDimension = task.resumeDimension ?? worldDimensionOf(bot);
    let transitBoundary: number | null = null;
    let staleCommand: number | null = null;
    /** 各步在验收后的结局。显式依赖要求 ok/partial；自动因果边还可凭现有入料放行。 */
    const outcomes: StepOutcome[] = [];
    const siteChecks = new Map<number, NonNullable<RecoveryInput['site']>>();
    const rides = new Map<number,RideEvidence>();
    const effectReadbacks = new Map<number, ObservedEffect>();
    const observations = new Map<number, Record<string,unknown>>();
    const counts = new Map<number, { done: number; total: number }>();
    /**
     * 一步落地:记进 outcomes(闸门读它),同时记一笔终态账(见 StepLanding)。
     * 两处必须同一刻写,否则被叫停时那本账与实际跑到哪一步对不上号。
     * `line` 是这一步进结局回执的那一行,断点续做时原样摆回去。
     */
    const land = (i: number, outcome: StepOutcome, why: string | null, line: string, code?: SkillBlocked['code'], decision?: Partial<StepDecision>, result?: string): void => {
      if (steps[i].skill === 'craft' && (outcome === 'ok' || decision?.interruptedStock)) {
        this.rememberReusableCraft(bot, task.craftBaseline, i, steps[i]);
      }
      outcomes.push(outcome);
      const observation = observations.get(i);
      // Successful lifecycle completion can still mean "command not sent" or
      // "arrived in water". Keep the native qualification beside its outcome.
      // Spatial reads already have typed coverage; never copy their bulk payload.
      const detail = outcome === 'partial' && steps[i].skill === 'craft' && decision?.unit === 'items' && result
        ? result : why ?? inspectionDetail(steps[i].skill, outcome, observation, result)
          ?? (observation && observation.kind !== 'build' && observation.kind !== 'merchant-trade' ? undefined : result);
      const readDecision: Partial<StepDecision> = observation?.kind === 'voxels' ? {
        status: observation.unobserved_count === 0 ? 'completed' : 'partial',
        reason: typeof observation.partial_reason === 'string' ? observation.partial_reason : null,
        completed: typeof observation.observed_count === 'number' ? observation.observed_count : null,
        remaining: typeof observation.unobserved_count === 'number' ? observation.unobserved_count : null,
        unit: 'cells', next_safe_read: observation.next_safe_read
          ? {tool:'mc_observe',arguments:observation.next_safe_read as Record<string,unknown>} : null,
      } : {};
      task.stepLog.push({
        ...(rides.has(i) ? { rideEvidence: rides.get(i)! } : {}),
        step: i + 1, what: describeSkill(steps[i]), outcome, why: shortWhy(why), line,
        ...(detail ? { detail: { text: detail.slice(0, 600), chars: detail.length, truncated: detail.length > 600 } } : {}),
        ...(siteChecks.has(i) ? { siteCheck: siteChecks.get(i) } : {}),
        ...(effectReadbacks.has(i) ? { observedEffect: effectReadbacks.get(i)! } : {}),
        ...(code ? { code } : {}),
        decision: stepDecision(outcome, code, counts.get(i), { ...readDecision, ...(why ? { reason: code ?? why } : {}), ...decision }),
        ...(observations.has(i) ? { observation: observations.get(i)! } : {}),
      });
      if (outcome === 'ok') this.noteSuccessfulIntent(steps[i], Date.now());
    };
    /**
     * 本任务有意放置的落点，跨步骤保留。
     * 回收脚手架按坐标豁免这些格子，包括后续步骤在同格重新登记的放置记录。
     */
    const intended = task.intended ??= new Set<string>();
    try {
      for (let i = 0; i < steps.length; i++) {
        const call = steps[i];
        if ('dryRun' in call && call.dryRun) trialOrigins.set(i, cellText(bot.entity.position));
        if (ctx.aborted()) return;
        // 环境冻结在步骤边界生效：当前自救步骤可完成，后续步骤等待 resumeAfterEnvironment。
        const heldBefore = this.holdReason(i === 0 && task.rescueMeal ? mealFall : undefined);
        if (heldBefore !== null && this.freezeBeforeStep(task, i, `环境冻结:${heldBefore}`)) return;
        if (staleCommand !== null) {
          const why = `第 ${staleCommand} 步等待命令时执行环境已变化，须重新核对现场`;
          const line = `${stepLabel(i)} 跳过(${why})`;
          land(i, 'skip', why, line);
          blockedSteps.push(line);
          continue;
        }
        if (transitBoundary !== null) {
          const why = `第 ${transitBoundary} 步没有核验传送落点，后续步骤不能在未知位置或错误维度继续`;
          const line = `${stepLabel(i)} 跳过(${why})`;
          land(i, 'skip', why, line);
          blockedSteps.push(line);
          this.opts.diag?.write({
            lane: 'skill', event: 'dimension-tail-blocked', taskId: id,
            msg: `第 ${i + 1} 步「${describeSkill(call)}」跳过:${why}`,
            data: {
              call, transitStep: transitBoundary, expectedDimension,
              actualDimension: worldDimensionOf(bot),
            },
          });
          continue;
        }
        const preceding = steps[i - 1];
        if (call.skill === 'toss' && call.at === undefined && !call.target && preceding?.skill === 'goto_player'
          && (outcomes[i - 1] === 'fail' || outcomes[i - 1] === 'skip')) {
          const why = `第 ${i} 步未抵达玩家 ${preceding.name}，未抛出；交付请在确认距离后用 toss.target 指定玩家`;
          const line = `${stepLabel(i)} 跳过(${why})`;
          land(i, 'skip', why, line);
          blockedSteps.push(line);
          continue;
        }
        const missingRequiredWindow = consumesStorageWindow(call) ? !storageWindow(bot.currentWindow) : !bot.currentWindow;
        if (consumesOpenWindow(call) && missingRequiredWindow
          && i > 0 && (outcomes[i - 1] === 'fail' || outcomes[i - 1] === 'skip')
          && (consumesOpenWindow(preceding) || preceding.skill === 'use' || preceding.skill === 'swap_hands'
            || (preceding.skill === 'chat' && preceding.text.startsWith('/')))) {
          const why = consumesStorageWindow(call)
            ? `第 ${i} 步没有留下可存取的容器窗口`
            : `第 ${i} 步没有留下打开的菜单或容器窗口`;
          const line = `${stepLabel(i)} 跳过(${why})`;
          land(i, 'skip', why, line);
          blockedSteps.push(line);
          continue;
        }
        const beforeDimension = worldDimensionOf(bot);
        if (beforeDimension !== expectedDimension) {
          transitBoundary = i + 1;
          const why = `维度在没有成功 transit 的情况下从${zhDimension(expectedDimension)}变成了${zhDimension(beforeDimension)}`;
          const line = `${stepLabel(i)} 没执行(${why}；为防止把另一维坐标当当前维度坐标，整条尾巴已停)`;
          land(i, 'fail', why, line);
          firstWhy ??= why;
          blockedSteps.push(line);
          this.opts.diag?.write({
            lane: 'skill', event: 'dimension-unexpected', taskId: id,
            msg: `第 ${i + 1} 步前检测到${why}`,
            data: { call, expectedDimension, actualDimension: beforeDimension },
          });
          continue;
        }
        // 战斗挂起后的续做:被打断的非幂等步不重跑(重跑会重复扣料),按没做成算;
        // 更早的步战前已做完,按做成计入闸门,结局回执不重述
        if (i === task.interrupted) {
          // The server may have delivered the output before combat took the body.
          // Keep the dependency closed: even a gain may instead be a drop picked up in combat.
          if (call.skill === 'craft') {
            const stock = resumeCraftStock(bot, task.craftBaseline, i, flag.epoch);
            const change = stock ? (stock.delta > 0 ? '净增' + stock.delta : stock.delta < 0 ? '净少' + -stock.delta : '无净增') : '';
            const why = (stock ? zhName(stock.item) + '随身 ' + stock.before + '→' + stock.held + '（' + change + '），'
              : '库存变化未核实，') + '合成被打断，未重做。不能确认是谁产出的；先扣预留，现有够用就不再合成，只补差额。';
            const line = stepLabel(i) + ' ' + why;
            land(i, 'fail', why, line, undefined, {
              status: 'unknown', reason: 'craft-interrupted', retryable: false, completed: null, remaining: null,
              unit: null, next_safe_read: {tool: 'mc_bag', arguments: {}},
              ...(stock ? {interruptedStock: stock} : {}),
            });
            blockedSteps.push(line);
            continue;
          }
          const why = call.skill === 'control' ? '按键做到一半被打断，没重放（会重复移动），需重新观察'
            : '做到一半被打断,没重做(重做会重复扣料)';
          const line = call.skill === 'control' ? `${stepLabel(i)} ${why}`
            : `${stepLabel(i)} 做到一半被打断,没重做(这一步重做会重复扣料),按没做成算`;
          land(i, 'fail', why, line);
          blockedSteps.push(line);
          if (call.skill === 'transit' || call.skill === 'server_travel') transitBoundary = i + 1;
          continue;
        }
        if (i < (task.resumeFrom ?? 0)) {
          // 断点之前的步:终态照账本进闸门,回执行照账本进结局回执。这一单只有 finish()
          // 一个出口,断点之前那几步的下场没在别处报过;闸门读到「做成」会放行注定落空的
          // 下游。账本按步序记,每一步落地恰一次,第 i 步就是 stepLog[i]。
          const landed = task.stepLog[i];
          outcomes.push(landed.outcome);
          switch (landed.outcome) {
            case 'ok': results.push(landed.line); break;
            case 'partial': partialSteps.push(landed.line); break;
            case 'noop': noopSteps.push(landed.line); firstWhy ??= landed.why; break;
            case 'skip': blockedSteps.push(landed.line); break;
            case 'fail':
              blockedSteps.push(landed.line);
              firstWhy ??= landed.why;
              if (landed.why && call.skill !== 'chat') {
                myBlockedKeys.add(Executor.blockedKey(landed.why));
                bagDue ||= blockedOnItems(landed.why);
              }
              break;
          }
          continue;
        }
        if (!consumesOpenWindow(call) && !windows.heldWindow && !windows.hasUnconfirmedOpening()) {
          await this.checkpointTask(task, bot, i, true);
        }
        if (call.skill === 'build' && steps.slice(i + 1).some(step => step.skill === 'use' && step.needs === undefined && step.at !== undefined)) {
          const cells = shapeFootprint(bot, call, this.opts.blueprints?.());
          if (cells?.length) (task.buildTargets ??= new Map()).set(i + 1, {
            dimension: beforeDimension, cells: new Set(cells.map(cellKeyOf)),
          });
        }
        // 更早一步顺手做掉的容器步骤:须抢在 needs 闸与出队试算之前落账。
        const absorbed = task.absorbed?.get(i);
        if (absorbed !== undefined) {
          const line = `${stepLabel(i)}: ${absorbed.receipt}`;
          const outcome = !absorbed.ok ? 'fail'
            : absorbed.decision?.status === 'partial' || absorbed.decision?.status === 'unknown' ? 'partial' : 'ok';
          land(i, outcome, outcome === 'ok' ? null : absorbed.receipt, line, undefined, absorbed.decision, absorbed.receipt);
          if (outcome === 'partial') partialSteps.push(line);
          else if (absorbed.ok) results.push(line);
          else {
            blockedSteps.push(line);
            firstWhy ??= absorbed.receipt;
            myBlockedKeys.add(Executor.blockedKey(absorbed.receipt));
            bagDue ||= blockedOnItems(absorbed.receipt);
          }
          this.opts.diag?.write({
            lane: 'skill', event: absorbed.ok ? 'done' : 'blocked', taskId: id, durMs: 0,
            msg: `${describeSkill(call)}: ${absorbed.receipt}`,
            data: { call, result: absorbed.receipt, absorbed: true },
          });
          continue;
        }
        if (call.skill === 'stow' && call.at !== undefined) {
          try {
            const target = resolveAt(bot, call.at);
            const skipped = storageHistoryNote(bot, target, call.item);
            if (skipped) {
              this.opts.diag?.write({ lane: 'skill', event: 'storage-history', taskId: id,
                msg: `第 ${i + 1} 步重新核验指定容器；历史:${skipped}`,
                data: { call, target, reason: skipped } });
            }
          } catch { /* 坐标在技能执行时仍会校验 */ }
        }
        // 显式 needs 优先。默认除物品因果外，紧跟移动的定点容器/交互步骤
        // 也依赖到场；若移动虽失败但人已在操作范围内，则仍可照做。
        const causal = call.needs === undefined ? causalNeeds(steps, i, bot) : null;
        const previous = i > 0 ? steps[i - 1] : null;
        let spatialNeed: number | null = null;
        let buildNeed: number | null = null;
        if (call.needs === undefined && call.skill === 'use' && call.at !== undefined && task.buildTargets?.size) {
          const target = targetCellOf(bot, call);
          const key = target && cellKeyOf(target);
          if (key) {
            for (const [step, build] of task.buildTargets) {
              if (step <= i && build.dimension === beforeDimension && build.cells.has(key)) buildNeed = step;
            }
            if (buildNeed !== null && !['fail', 'skip'].includes(outcomes[buildNeed - 1])) buildNeed = null;
          }
        }
        if (call.needs === undefined && previous
          && (previous.skill === 'goto' || previous.skill === 'server_travel')
          && (call.skill === 'take' || call.skill === 'stow' || call.skill === 'use')
          && call.at !== undefined) {
          try {
            const target = resolveAt(bot, call.at);
            const pos = bot.entity.position;
            const reach = call.skill === 'use' ? 5 : 32;
            if (Math.hypot(pos.x - target.x, pos.y - target.y, pos.z - target.z) > reach) spatialNeed = i;
          } catch { spatialNeed = i; }
        }
        // A failed approach to this worksite cannot supply a digging position.
        // Keep independent work, previews and reachable blocks available.
        if (call.needs === undefined && call.skill === 'excavate' && !call.dryRun
          && previous?.skill === 'goto' && !previous.dryRun && outcomes[i - 1] === 'fail'
          && previous.at.every(value => typeof value === 'number')
          && call.anchors.every(anchor => anchor.every(value => typeof value === 'number'))) {
          const cells = shapeFootprint(bot, call);
          const goal = targetCellOf(bot, previous);
          const here = bot.entity.position;
          if (cells?.length && goal
            && cells.some(cell => Math.hypot(cell.x - goal.x, previous.groundY ? 0 : cell.y - goal.y, cell.z - goal.z) <= 5)
            && cells.every(cell => Math.hypot(cell.x + 0.5 - here.x, cell.y + 0.5 - (here.y + 1.62), cell.z + 0.5 - here.z) > 5)) {
            spatialNeed = i;
          }
        }
        const needs = call.needs ?? [...new Set([
          ...(buildNeed === null ? [] : [buildNeed]), ...causal!.map((c) => c.step), ...(spatialNeed ? [spatialNeed] : []),
        ])];
        // 因果边的入料包里本来就有时不拦:闸拦的是「注定落空」,料在手上这一步就不是
        const inBag = (items: string[]): boolean => items.every((n) =>
          playerInvIn(bot, bot.currentWindow).items().some((it) => it.count > 0
            && (matchItemName(n, it.name, bot?.registry) || matchItemName(it.name, n, bot?.registry))));
        const upstreamFailed = (n: number): boolean => outcomes[n - 1] !== 'ok' && outcomes[n - 1] !== 'partial';
        const missing = needs.find((n) =>
          upstreamFailed(n) && !causal?.some((c) => c.step === n && inBag(c.items)));
        const station = missing === undefined ? missingStationStep(bot, steps, i, outcomes) : undefined;
        if (station) needs.push(station.step);
        const unmet = missing ?? station?.step;
        /** 上游没成但入料在包里、因而照跑的那条边 */
        const stocked = unmet === undefined
          ? causal?.find((c) => upstreamFailed(c.step) && inBag(c.items)) ?? null
          : null;
        if (unmet !== undefined) {
          // 跳过链追到根:上游自己也是被跳过的,拖垮它的是更早那一步
          const root = skipRoot.get(unmet) ?? unmet;
          // 上游是「无事可做」而不是「没做成」时照实说:两者都拦下游,但说成没做成
          // 会让她以为那一步走错了,转头去修一件根本没坏的事
          const upstream = outcomes[root - 1] === 'noop' ? '那一步没什么可做的'
            : outcomes[root - 1] === 'skip' ? '那一步没跑' : '那一步没做成';
          const chained = root === unmet ? upstream : `那一步没跑(卡在第 ${root} 步)`;
          const why = station
            ? `第 ${unmet} 步未备好${station.label}，包内和附近均无可用替代，${chained}`
            : buildNeed === unmet
            ? `依赖的第 ${unmet} 步没有在同一格完成建造，${chained}`
            : spatialNeed === unmet
            ? `依赖的第 ${unmet} 步没到场,当前仍够不着目标`
            : causal
            ? `要用第 ${unmet} 步的${(causal.find((c) => c.step === unmet)?.items ?? []).map(zhName).join('、')},${chained}`
            : `依赖的第 ${unmet} 步${outcomes[unmet - 1] === 'noop' ? '没什么可做的' : outcomes[unmet - 1] === 'skip' ? '没跑' : '没做成'}`;
          skipRoot.set(i + 1, root);
          land(i, 'skip', why, `${stepLabel(i)} 跳过(${why})`);
          // 跳过的那一步压根没跑,没有"用时"可报;紧接着上一段、同一根因的并进那一段
          const last = blockedSteps[blockedSteps.length - 1];
          if (buildNeed === unmet) {
            blockedSteps.push(`${stepLabel(i)} 跳过(${why})`);
          } else if (typeof last === 'object' && last.to === i - 1 && last.root === root) {
            last.to = i;
            last.whys.push(why);
            last.calls.push(call);
          } else {
            blockedSteps.push({ from: i, to: i, root, rootOutcome: outcomes[root - 1], whys: [why], calls: [call] });
          }
          this.opts.diag?.write({
            lane: 'skill', event: 'skip', taskId: id,
            msg: `第 ${i + 1} 步「${describeSkill(call)}」跳过:${why}`,
            data: { call, needs, failed: unmet, root, causal: causal?.find((c) => c.step === unmet)?.items ?? null },
          });
          if (call.skill === 'transit' || call.skill === 'server_travel') transitBoundary = i + 1;
          continue;
        }
        // A verified inspection owns no live window. Attribute the failure
        // to the dependent action, not to the successful read. Never target
        // a different window that opened while yielding between steps.
        const priorPeek = task.stepLog[i - 1];
        const closedTrade = preceding?.skill === 'use' && consumesOpenWindow(call)
          && (priorPeek?.outcome === 'ok' || priorPeek?.outcome === 'partial')
          && closedMerchantHint(priorPeek.observation);
        if (closedTrade) {
          if (call.skill === 'menu_close' && !bot.currentWindow && call.expect === undefined) {
            const why = '交易窗口已关闭，无需再次关窗，未发包。';
            const line = stepLabel(i) + ' ' + why;
            land(i, 'noop', why, line);
            noopSteps.push(line);
          } else {
            const why = closedTrade + (bot.currentWindow ? '当前另有窗口，未操作。' : '');
            const line = stepLabel(i) + ' ' + why;
            land(i, 'fail', why, line, 'merchant-window-closed', {retryable:false, next_safe_read:null});
            firstWhy ??= why;
            blockedSteps.push(line);
          }
          continue;
        }
        if (consumesOpenWindow(call) && (windows.hasUnconfirmedOpening()
          || windows.isCurrentUnconfirmed()
          || (windows.heldWindow && !windows.isHeldCurrent()))) {
          const why = '本任务使用的容器窗口已关闭或被替换，不能把后续操作改投另一窗口';
          const line = `${stepLabel(i)} 没执行(${why})`;
          land(i, 'fail', why, line);
          firstWhy ??= why;
          blockedSteps.push(line);
          this.opts.diag?.write({ lane: 'skill', event: 'blocked', taskId: id, msg: why,
            data: { call, reason: 'container-window-changed' } });
          continue;
        }
        // 兜底说明:缺省闸门下前一步没做成、但这一步不消费它的产出(或要用的料包里本来
        // 就有)——照跑,并说明为什么(不说这一句,她会以为闸门坏了或这一步不该跑)
        const ranFree = stocked !== null
          ? `(第 ${stocked.step} 步没做成;要用的${stocked.items.map(zhName).join('、')}包里本来就有,照做了)`
          : causal !== null && i > 0 && outcomes[i - 1] !== 'ok' && outcomes[i - 1] !== 'partial'
            ? `(第 ${i} 步没做成;这一步不用它的产出,照做了)`
            : '';
        // 排队任务执行前再附历史成功次数；这条提示不跳过或改变动作。
        const repeatedSuccess = this.opts.repeatSuccessFallback
          ? this.repeatSuccessHold([call], this.opts.repeatSuccessFallback()) : null;
        if (repeatedSuccess) this.opts.diag?.write({ lane: 'skill', event: 'repeat-success-advice', taskId: id,
          msg: repeatedSuccess, data: { call } });
        // 断点续做的 collect:只挖打断前没挖到的那些;打断前就已挖够的不再进技能
        const carried = resumedCollect(task, i);
        if (carried && carried.remaining <= 0) {
          const line = `${stepLabel(i)}: ${carried.note},没再挖`;
          land(i, 'ok', null, line);
          results.push(line);
          this.opts.diag?.write({
            lane: 'skill', event: 'done', taskId: id, durMs: 0,
            msg: `${describeSkill(call)}: ${carried.note}`,
            data: { call, resumed: { done: carried.done, total: carried.total } },
          });
          continue;
        }
        const run = carried?.call ?? call;
        const carriedNote = carried ? `(${carried.note})` : '';
        const useCell = call.skill === 'use' && call.at ? targetCellOf(bot, call) : null;
        const beforeUseBlock = useCell ? blockAtCell(bot, useCell) : null;
        const useBlockBefore: UsedBlockState | null = beforeUseBlock
          ? { name: beforeUseBlock.name, stateId: beforeUseBlock.stateId, open: blockProp(beforeUseBlock, 'open') }
          : null;
        task.stepIndex = i;
        ctx.progressDetail = undefined;
        ctx.recordObservation = value => observations.set(i, value);
        task.escape.active = false; // 逃生标记只属于置位它的那一步
        // 续做步从打断前的读数起算:第一次进度回调之前再被挂起,断点里的进度也不能是空
        task.count = carried ? { done: carried.done, total: carried.total } : null;
        const startedAt = Date.now();
        task.stepStartedAt = startedAt;
        if (!task.queueTailNotified && i === task.steps.length - 1
          && this.queue.length === 0 && !this.frozen && this.holdReason() === null && !this.opts.busyWith?.()) {
          task.queueTailNotified = true;
          const notice: TaskQueueTail = { taskId: id, stepIndex: i, stepCount: task.steps.length };
          task.queueTailNotice = notice;
          try { this.opts.onQueueTail?.(notice); }
          catch (error) { this.opts.log.warn('尾步队列观察投递失败，任务继续', { taskId: id, err: String(error) }); }
        }
        const at = bot.entity?.position;
        ctx.findContinuation = undefined;
        if (call.skill === 'find' && call.direction && at) {
          const origins = task.findOrigins ??= new Map();
          if (!origins.has(i)) origins.set(i, feetOf(bot));
          const continuations = task.findContinuations ??= new Map();
          if (!continuations.has(i)) continuations.set(i, {
            origin: { x: at.x, z: at.z }, completedDistance: 0, interrupted: false,
          });
          ctx.findContinuation = continuations.get(i);
        }
        const gotoTarget = call.skill === 'goto' ? lastAbsoluteGoto([call]) : null;
        task.goalProgressAt = gotoTarget ? startedAt : undefined;
        task.bestGoalDistance = gotoTarget && at
          ? Math.hypot(at.x - gotoTarget.x, call.skill === 'goto' && call.groundY ? 0 : at.y - gotoTarget.y, at.z - gotoTarget.z) : undefined;
        const trackGoalProgress = (): void => {
          if (!gotoTarget || task.goalProgressAt === undefined) return;
          const pos = bot.entity?.position;
          if (!pos) return;
          const distance = Math.hypot(pos.x - gotoTarget.x, call.skill === 'goto' && call.groundY ? 0 : pos.y - gotoTarget.y, pos.z - gotoTarget.z);
          if (task.bestGoalDistance === undefined || distance <= task.bestGoalDistance - 1) {
            task.bestGoalDistance = distance;
            task.goalProgressAt = Date.now();
          }
        };
        this.opts.diag?.write({
          lane: 'skill', event: 'begin', taskId: id,
          msg: `第 ${i + 1} 步 ${describeSkill(call)}`,
          data: {
            call,
            from: at ? { x: Math.floor(at.x), y: Math.floor(at.y), z: Math.floor(at.z) } : null,
          },
        });
        let lastProgressPos = at ? { x: at.x, y: at.y, z: at.z } : null;
        let halfSent = false;
        const sendProgress = (half: boolean): void => {
          if (ctx.aborted()) return;
          const p = bot.entity?.position ?? null;
          const moved = p && lastProgressPos
            ? Math.hypot(p.x - lastProgressPos.x, p.y - lastProgressPos.y, p.z - lastProgressPos.z)
            : null;
          if (p) lastProgressPos = { x: p.x, y: p.y, z: p.z };
          this.opts.onProgress?.({
            taskId: id,
            label: labelOf(task),
            stepIndex: i,
            stepCount: task.steps.length,
            step: describeSkill(call),
            elapsedS: Math.round((Date.now() - startedAt) / 1000),
            pos: p ? { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) } : null,
            movedBlocks: moved === null ? null : Math.round(moved * 10) / 10,
            count: task.count,
            ...(ctx.progressDetail ? { detail: ctx.progressDetail() } : {}),
            half,
            ...(ctx.sleeping ? { sleeping: true } : {}),
          });
        };
        // 续做的 collect 按剩余数跑,进度读数加回打断前那一段:心跳与再次挂起看的都是整单的数
        const offset = carried?.done ?? 0;
        ctx.progress = (done, total) => {
          counts.set(i, { done: done + offset, total: total + offset });
          const count = { done: done + offset, total: total + offset };
          task.count = count;
          if (!halfSent && count.total > 1 && count.done * 2 >= count.total && count.done < count.total) {
            halfSent = true;
            sendProgress(true);
          }
        };
        const progressTimer = setInterval(() => sendProgress(false), PROGRESS_EVERY_MS);
        progressTimer.unref?.();
        const goalProgressTimer = gotoTarget ? setInterval(trackGoalProgress, GOAL_PROGRESS_SAMPLE_MS) : null;
        goalProgressTimer?.unref?.();
        const placedMark = placeMarksOf(bot);
        const reserveMark = ctx.reserveHits!.length;
        ctx.toolTrace = { last: undefined, notes: [], near: new Set() };
        const toolAndReserve = (): string =>
          toolTraceNote(ctx.toolTrace) + reserveNote(ctx.reserveHits!, reserveMark);
        ctx.intended = intended;
        const gainBase = collectGainBase(bot, call) ?? undefined;
        // 这一步能不能顺手把后面几步也做掉(目前只有 stow 用):它自己看剩下的步
        ctx.batch = {
          steps, index: i, taskId: id,
          absorb: (n, receipt, ok = true, decision) => { (task.absorbed ??= new Map()).set(n, { receipt, ok, decision }); },
        };
        ctx.spiralApproach = call.skill === 'tunnel' && call.spiral && !call.dryRun
          && previous?.skill === 'goto' && !previous.exact && !previous.dryRun && !previous.groundY && !previous.within
          && outcomes[i - 1] === 'ok' ? lastAbsoluteGoto([previous]) : null;
        windowStep = i + 1;
        /** 这一步登记的缺口(build 放不满);null = 没登记过 */
        let gapNote: string | null = null;
        let skillDecision: Partial<StepDecision> = {};
        ctx.recordDecision = (decision) => { skillDecision = decision; };
        ctx.partial = (gap) => { gapNote = gap; };
        const nextForWindow = steps[i + 1];
        const opensForNext = (call.skill === 'use' || call.skill === 'menu_click' || call.skill === 'swap_hands'
          || (call.skill === 'chat' && call.text.startsWith('/')))
          && consumesOpenWindow(nextForWindow);
        const windowBaseline = bot.currentWindow;
        const onWindowOpen = (window: NonNullable<Bot['currentWindow']>): void => windows.onWindowOpen(window);
        if (opensForNext) {
          windows.beginOpening(windowBaseline, {
            allowAnyWindow: !consumesStorageWindow(nextForWindow),
            allowReplaceHeld: call.skill === 'menu_click' || call.skill === 'swap_hands',
            allowInPlace: call.skill === 'menu_click',
          });
          bot.on('windowOpen', onWindowOpen);
        }
        try {
          if (run.skill === 'collect') {
            const history = this.unseenCollectNote([run], Date.now());
            if (history) this.opts.diag?.write({ lane: 'skill', event: 'collect-history-advice', taskId: id,
              msg: history, data: { call: run } });
          }
          // A fresh single walk has no debt. Only suspend() can transfer the
          // previous attempt, and only for an actual unarmed combat interruption.
          if (gotoTarget && run.skill==='goto' && !run.dryRun && steps.length===1 &&
              !task.scout && !task.program && !task.checkpointRequest && !task.checkpointContinuation &&
              (!run.dimension || worldDimensionOf(bot)===normalizeDimension(run.dimension))) {
            const series = task.unarmedWalk ??= new LocalRetreatSeries();
            // The interrupted tick may finish recording its origin after suspend().
            // Attribute that dispatch on actual resumption, once the old owner drained.
            if (task.unarmedContactResume) {
              series.markContact();
              delete task.unarmedContactResume;
            }
            const p=bot.entity.position;
            const remaining=Math.hypot(p.x-gotoTarget.x-.5,p.z-gotoTarget.z-.5,
              run.groundY?0:p.y-gotoTarget.y);
            const world=nativeWorldEpoch(bot);
            const repeat=series.record(bot.entity,world && JSON.stringify([world,flag.epoch]),p,Date.now(),remaining);
            if (repeat && !travelGoalReached(bot,gotoArrivalGoal(run,gotoTarget)) &&
                bot.entity.onGround && !vehicleOf(bot) && !flightState(bot).flying &&
                Number.isFinite(bot.health) && bot.health>Math.max(0,ctx.fleeHealth()) &&
                !bodyInWater(bot) && !headInWater(bot) && !task.escape.active &&
                ctx.inventorySynced?.()===true && inventoryReadConfirmed(bot) &&
                !bot.currentWindow && !bot.inventory.selectedItem && ctx.attack?.ranged?.ready(bot)===false &&
                !bestWeapon(bot)) {
              const hazard=hazardTouch(bot);
              if (!hazard.touching && !hazard.onFire && !hazard.submerged) {
                throw new SkillBlocked(
                  '原路反复受阻：'+repeat.seconds+'秒内'+(repeat.contact?'空手防御':'空手撤退或近身防御')+
                  '打断同一路段'+repeat.repeats+'次，仍在附近，未确认到达。'+
                  '保留原目标，先脱离近敌、补装备或换安全入口；不要续派同一落点。',
                  [],'local','route-obstructed');
              }
            }
          }

          const tread = task.scout ? null : stepTargetCell(bot, call);
          const releaseTread = tread ? holdTreadWater(bot, tread) : null;
          // Keep readback separate from the skill verdict. A right-click may complete while
          // its target stays unchanged; invisible server effects and missing reads stay unknown.
          // An on-face placement changes the neighbouring cell, not the supporting
          // block. Sample it without adding a water-control target to this action.
          const observedCell = tread ?? (!task.scout && call.skill === 'build' && 'on' in call
            ? soleBuildCell(call) : null);
          const effectCell = observedCell ? [observedCell.x, observedCell.y, observedCell.z] as [number, number, number] : null;
          const effectDimension = worldDimensionOf(bot);
          const ride = run.skill === 'ride' ? rideSubject(run, vehicleOf(bot)) : undefined;
          const effectOpts = call.skill==='equip' ? {equipment:true} : undefined;
          const effectBefore = ('dryRun' in call && call.dryRun)
            || ['chat', 'observe', 'probe', 'look', 'wait'].includes(call.skill) ? null : sampleEffect(bot, effectCell, effectOpts);
          // Resolve relative destinations at dispatch, never from the post-cleanup position.
          const arrivalGoal = run.skill === 'goto' && !run.dryRun
            ? gotoArrivalGoal(run, resolveAt(bot, run.at)) : null;
          let skillResult: string;
          try {
            siteChecks.delete(i);
            let buildCells: Set<string> | undefined;
            if (run.skill === 'build' && !('blueprint' in run) && !run.dryRun && !run.temporary) {
              const prior = task.buildBaseline;
              const revision = readWorldIdentity(bot).revision;
              if (!prior || prior.index !== i || prior.epoch !== flag.epoch ||
                  prior.inventory.deref() !== bot.inventory || prior.revision !== revision ||
                  !effectDimension || prior.dimension !== effectDimension) {
                task.buildBaseline = {index:i, epoch:flag.epoch, inventory:new WeakRef(bot.inventory),
                  dimension:effectDimension, revision, cells:new Set(), approach:new ManualBuildApproach()};
              }
              buildCells = task.buildBaseline?.cells;
            }
            const runContext: SkillContext = buildCells ? {...ctx, manualBuildCells:buildCells, manualApproach:task.buildBaseline?.approach}
              : run.skill === 'craft'
              ? {...ctx, noteCraftAttempt: (item, before) => {
                  task.craftBaseline = {index: i, item, before, inventory: new WeakRef(bot.inventory),
                    epoch: flag.epoch, dimension: worldDimensionOf(bot), revision: readWorldIdentity(bot).revision};
                }}
              : run.skill==='build' && 'blueprint' in run
              ? {...ctx,reportSiteCheck:check=>{siteChecks.set(i,check);}}
              : run.skill === 'chat' ? { ...ctx, aborted: () => ctx.aborted() || this.opts.getBot() !== bot } : ctx;
            skillResult = await runSkill(bot, run, runContext, this.opts.chatDispatch, this.opts.inventoryCommand).finally(() => releaseTread?.());
            if (run.skill === 'observe') observations.set(i, JSON.parse(skillResult));
          }
          finally {
            if (effectBefore && !ctx.aborted() && worldDimensionOf(bot) === effectDimension) {
              effectReadbacks.set(i, observedEffect(call.skill, effectDimension, effectCell, effectBefore, sampleEffect(bot, effectCell, effectOpts)));
              if (ride) {
                try {
                  if (!vehicleOf(bot) && bot.entity?.onGround && loadedDryBankCell(bot, feetOf(bot))) ride.dryAfter = true;
                } catch { /* A missing block read must not change the action outcome. */ }
                rides.set(i, ride);
              }
            }
          }
          if (ctx.aborted()) return;
          promoteTemporaryScaffold(bot, intended);
          if (!bot.currentWindow && !flightState(bot).flying && scaffoldCleanupCheckpoint(steps, i)) {
            try {
              // A checkpoint must not start a second journey. Keep distant supports
              // on the ledger for explicit cleanup or a later pass within reach.
              skillResult += await reclaimPendingTemporaryScaffold(bot, ctx);
            } catch (err) {
              if (err instanceof Aborted || ctx.aborted()) throw err;
              const reason = err instanceof Error ? err.message : String(err);
              skillResult += `;临时垫脚清理未完成，原任务结果保留：${reason}`;
              this.opts.diag?.write({ lane: 'skill', event: 'temporary-scaffold-cleanup-deferred', taskId: id,
                msg: reason, data: { call } });
            }
            if (ctx.aborted()) return;
          }
          if (arrivalGoal && (!bot.entity?.position || this.opts.getBot() !== bot
            || worldDimensionOf(bot) !== effectDimension || !travelGoalReached(bot, arrivalGoal))) {
            const here = bot.entity?.position && this.opts.getBot() === bot ? '，现位于 ' + cellText(feetOf(bot)) : '';
            throw new SkillBlocked('移动收尾时落点已变化' + here + '，未确认仍在目的地；按当前现场核对后再操作。',
              [], 'local', 'navigation-location-changed');
          }
          const next = steps[i + 1];
          const needsStorageNext = consumesStorageWindow(next);
          const needsMenuNext = !needsStorageNext && consumesOpenWindow(next);
          const bindsWindow = opensForNext && !(call.skill === 'use' && merchantInspection(observations.get(i)));
          if (bindsWindow && ((needsStorageNext && (!storageWindow(bot.currentWindow) || (call.skill !== 'menu_click' && bot.currentWindow === windowBaseline)))
              || (needsMenuNext && (!bot.currentWindow || (call.skill !== 'menu_click' && bot.currentWindow === windowBaseline))))) {
            const oldWindowOnly = bot.currentWindow !== null && bot.currentWindow === windowBaseline;
            const why = call.skill === 'use' && call.at === undefined
              ? `使用物品后${oldWindowOnly ? '没有打开新的容器窗口' : '没有打开容器窗口'}，下一步无法使用当前窗口`
              : needsMenuNext
              ? `操作后${oldWindowOnly ? '没有打开新的菜单或容器窗口' : '没有打开菜单或容器窗口'}，下一步无法使用当前窗口`
              : `操作后${oldWindowOnly ? '没有打开新的可存取容器窗口' : '没有打开可存取的容器窗口'}，下一步无法使用当前窗口`;
            const line = `${stepHead(i, startedAt)}: ${skillResult};${why}`;
            land(i, 'fail', why, line);
            firstWhy ??= why;
            blockedSteps.push(line);
            this.opts.diag?.write({ lane: 'skill', event: 'blocked', taskId: id,
              durMs: Date.now() - startedAt, msg: `${describeSkill(call)}: ${why}`,
              data: { call, result: skillResult, reason: 'container-window-missing' } });
            continue;
          }
          if (bindsWindow) await windows.awaitOpeningReady(ctx);
          const afterDimension = worldDimensionOf(bot);
          // server_travel has already verified its command-scoped arrival,
          // including the destination dimension when supplied.
          if (call.skill === 'transit' || call.skill === 'server_travel') {
            expectedDimension = afterDimension;
          } else if (afterDimension !== expectedDimension) {
            transitBoundary = i + 1;
            const why = `${describeSkill(call)}执行期间未经 transit 从${zhDimension(expectedDimension)}进入了${zhDimension(afterDimension)}`;
            const line = `${stepHead(i, startedAt)}: ${why}；本步不按完成，整条尾巴已停`;
            land(i, 'fail', why, line);
            firstWhy ??= why;
            blockedSteps.push(line);
            this.opts.diag?.write({
              lane: 'skill', event: 'dimension-unexpected', taskId: id, durMs: Date.now() - startedAt,
              msg: why,
              data: { call, expectedDimension, actualDimension: afterDimension },
            });
            continue;
          }
          const result = skillResult
            + placedNote(bot, placedMark, call.skill, intended)
            + toolAndReserve() + wetNote(bot);
          // 期望在场时它才是裁决:技能报成也可能被期望落空推翻。她没声明就由执行器推
          // Item crafts report their exact net production, measured after the
          // preceding steps and cursor settlement. A derived bag-total check
          // must not overwrite this delta. Explicit conditions still apply.
          const measuredCraft = call.skill === 'craft' && skillDecision.unit === 'items';
          const expect = call.expect ?? (measuredCraft ? null : deriveExpect(bot, call));
          const verdict = expect ? evaluateExpect(bot, expect, gainBase) : null;
          // 核验与这一步同一刻跑,句子却随终态回执一起重放:读数时刻要跟着句子走
          const readAt = verdict ? this.clock(Date.now()) : undefined;
          if (verdict && !verdict.met) {
            this.opts.diag?.write({
              lane: 'skill', event: 'blocked', taskId: id, durMs: Date.now() - startedAt,
              msg: `${describeSkill(call)}期望落空: ${verdict.actual}`,
              data: { call, result, expect, derived: call.expect === undefined, actual: verdict.actual, readAt },
            });
            const note = verdictNote(expect!, verdict, readAt);
            const line = `${stepHead(i, startedAt)}: ${describeSkill(call)}没做成(技能报「${result}」);${note}`;
            land(i, 'fail', measuredCraft ? result+'；'+note : note, line, undefined,
              measuredCraft ? { ...skillDecision, status:'blocked' } : undefined);
            bagDue ||= blockedOnItems(note);
            blockedSteps.push(line);
            if (call.skill === 'transit' || call.skill === 'server_travel') transitBoundary = i + 1;
            continue;
          }
          if (bindsWindow) windows.commitOpening();
          this.opts.diag?.write({
            lane: 'skill', event: 'done', taskId: id, durMs: Date.now() - startedAt,
            msg: `${describeSkill(call)}: ${result}`,
            data: { call, result, ...(verdict ? { expect, derived: call.expect === undefined, actual: verdict.actual } : {}) },
          });
          // 技能登记了缺口 = 做了一部分:回执与任务终态都要说,别混进「完成」。
          // 例外:她**显式声明**的期望已达成时裁决权在期望(存量口径,与「技能报受阻
          // 但期望已达成」对称)——缺口的读数仍留在句子里,只是终态不再按半成算。
          const quantitativeGap = skillDecision.unit === 'items' && skillDecision.status !== 'completed';
          const gap: string | null = verdict?.met && call.expect !== undefined && !quantitativeGap
            && !requiresPlacementState(call) ? null : gapNote;
          // 达成也回显:她拿不到正向确认时,重发是唯一可用的确认手段
          const line = `${stepHead(i, startedAt)}: ${result}${ranFree}${carriedNote}`
            + `${verdict ? `;${verdictNote(expect!, verdict, readAt)}` : ''}`
            + `${gap && !result.includes(gap) ? `;${gap}` : ''}`;
          land(i, gap ? 'partial' : 'ok', gap, line, undefined, skillDecision, result);
          if (gap) firstWhy ??= gap;
          if (call.skill === 'tunnel' && !call.spiral && at && bot.entity?.position) {
            const end = bot.entity.position;
            this.noteVerticalTunnelTraversal(
              { x: Math.floor(at.x), y: Math.floor(at.y), z: Math.floor(at.z) },
              { x: Math.floor(end.x), y: Math.floor(end.y), z: Math.floor(end.z) },
              afterDimension,
            );
          }
          if (call.skill === 'collect') this.clearUnseenCollect(call.block, bot);
          if (!gap && (call.skill === 'excavate' || call.skill === 'build') && !call.dryRun && bot.entity?.position) {
            const changedPos = {
              x: Math.floor(bot.entity.position.x),
              y: Math.floor(bot.entity.position.y),
              z: Math.floor(bot.entity.position.z),
            };
            this.clearSpatialFailuresForChangedBlock(changedPos, afterDimension);
            this.clearTargetClusterNear(changedPos, afterDimension, 16);
          }
          if (!gap && useCell && useBlockBefore) {
            const afterBlock = blockAtCell(bot, useCell);
            const after: UsedBlockState | null = afterBlock
              ? { name: afterBlock.name, stateId: afterBlock.stateId, open: blockProp(afterBlock, 'open') }
              : null;
            if (useChangeMayClearRouteFailure(useBlockBefore, after)) {
              this.clearSpatialFailuresForChangedBlock(useCell, worldDimensionOf(bot));
            }
          }
          if (gap) partialSteps.push(line);
          else results.push(line);
        } catch (err) {
          if (err instanceof Yielded || (this.checkpointDrain?.task === task
            && this.checkpointDrain.phase === 'yielded' && this.checkpointDrain.continuation)) {
            this.opts.diag?.write({ lane: 'skill', event: 'yielded', taskId: id,
              msg: `${describeSkill(call)}保存检查点，当前执行实例正在收尾`,
              data: { call, step: i + 1 } });
            return;
          }
          const aborted = ctx.aborted();
          if (aborted) {
            // 顶替/叫停的汇报已由发起方发过;Aborted 不评估 expect
            const by = (err instanceof Aborted ? err.by : null) ?? ctx.abortedBy?.() ?? null;
            this.opts.diag?.write({
              lane: 'skill', event: 'aborted', taskId: id, durMs: Date.now() - startedAt,
              msg: `${describeSkill(call)}被打断${by ? `(${by})` : ''}`,
              data: { call, error: (err as Error).message, by },
            });
            return;
          }
          // A skill may lose its GUI/connection context without the executor
          // cancelling this task. Only a real cancellation has an external
          // terminal receipt; otherwise settle this step instead of orphaning it.
          // A click can be rejected after dispatch as well as in the inventory precheck.
          // A new authoritative snapshot restores access, not the effect of this step.
          const syncReason = err instanceof InventoryClickSyncError ? err.reason : undefined;
          const blocked = err instanceof SkillBlocked ? err : err instanceof Aborted
            ? new SkillBlocked(`动作被打断：${err.by ?? '原生操作上下文已失效'}；本步未重放`, [], 'local', 'execution-context-changed')
            : isInventoryClickError(err)
              ? new SkillBlocked((err as Error).message || '库存点击未确认，未重试', [],
                err instanceof InventoryClickSyncError ? err.source : 'local', 'inventory-click-sync')
              : null;
          if (call.skill === 'transit' || call.skill === 'server_travel') transitBoundary = i + 1;
          if (call.skill === 'chat' && blocked?.code === 'execution-context-changed') staleCommand = i + 1;
          const reason = blocked?.message ?? (err instanceof SkillNoop ? err.message : `技能内部错误: ${zhErrorText((err as Error).message)}`);
          // 技能报阻但期望已达成(战利品自己进了包、人已经在目的地):按达成算
          const expect = call.expect ?? deriveExpect(bot, call);
          const verdict = expect && !nativeBodyBlockedReason(bot, call.skill) ? evaluateExpect(bot, expect, gainBase) : null;
          const readAt = verdict ? this.clock(Date.now()) : undefined;
          const operationUnconfirmed = blocked?.code === 'container-window-changed' || call.skill === 'chat'
            || requiresPlacementState(call)
            // Owned output cannot prove that this request crafted anything, even with an explicit expectation.
            || call.skill === 'craft'
            // Being near a target cannot prove a safe landing or overturn its failure.
            || call.skill === 'land' || call.skill === 'flight' && call.land !== false
            // A blocked tunnel or unchanged positional readout must not be overturned by derived { near }.
            || (call.skill === 'tunnel' && call.expect === undefined)
            || (call.expect === undefined && expect !== null && 'near' in expect && effectReadbacks.get(i)?.status === 'unchanged')
            || blocked?.code === 'container-window-rollback' || blocked?.code === 'container-transfer-unconfirmed' || blocked?.code === 'use-hand-changed'
            || blocked?.code === 'execution-context-changed'
            || blocked?.code === 'inventory-read-unconfirmed' || blocked?.code === 'inventory-selector-unmatched'
            || blocked?.code === 'container-selector-unmatched' || blocked?.code === 'no-loaded-container'
            || blocked?.code === 'container-full' || blocked?.code?.startsWith('protection.rule.')
            || isInventoryClickError(err);
          if (!opensForNext && !operationUnconfirmed && verdict?.met
            && (call.expect !== undefined || mayOverturnBlocked(expect!))) {
            this.opts.diag?.write({
              lane: 'skill', event: 'done', taskId: id, durMs: Date.now() - startedAt,
              msg: `${describeSkill(call)}技能报受阻但期望已达成: ${verdict.actual}`,
              data: { call, error: reason, expect, derived: call.expect === undefined, actual: verdict.actual },
            });
            const line = `${stepHead(i, startedAt)}: `
              + `${describeSkill(call)}:技能报受阻(${reason});${verdictNote(expect!, verdict, readAt)}${toolAndReserve()}`;
            land(i, 'ok', null, line);
            results.push(line);
          } else if (err instanceof SkillNoop) {
            // 无事可做:条件不成立所以什么都没发生。陈述句、不进失败堆、不阻断下游。
            this.opts.diag?.write({
              lane: 'skill', event: 'noop', taskId: id, durMs: Date.now() - startedAt,
              msg: `${describeSkill(call)}无事可做: ${reason}`,
              data: { call, why: reason, ...(verdict ? { actual: verdict.actual } : {}) },
            });
            const line = `${stepHead(i, startedAt)}: ${reason},这一步没什么可做的${toolAndReserve()}`;
            land(i, 'noop', reason, line);
            firstWhy ??= reason;
            noopSteps.push(line);
          } else {
            if (call.skill === 'collect' && blocked?.code === 'target-not-visible') {
              this.noteUnseenCollect(call.block, bot);
            }
            if (call.skill === 'collect' && blocked?.code === 'target-not-ready') {
              this.noteImmatureCollect(call.block, bot);
            }
            this.opts.diag?.write({
              lane: 'skill', event: 'blocked', taskId: id, durMs: Date.now() - startedAt,
              msg: `${describeSkill(call)}受阻: ${(err as Error).message}`,
              data: {
                call, error: (err as Error).message, source: blockedSourceOf(blocked ?? err),
                ...(syncReason ? { syncReason } : {}),
                ...(blocked?.code ? { code: blocked.code } : {}),
                ...(verdict ? { actual: verdict.actual } : {}),
              },
            });
            const line = `${stepHead(i, startedAt)}: `
              + `${blockedText(call, reason, expect, verdict, bot.heldItem?.name ?? null, readAt)}${toolAndReserve()}${carriedNote}`;
            land(i, 'fail', reason, line, blocked?.code, blocked?.decision);
            firstWhy ??= reason;
            this.noteBlockedReason(reason, Date.now(), {
              task: label(),
              step: steps.length > 1 ? `第 ${i + 1} 步 ${describeSkill(call)}` : describeSkill(call),
            });
            // 这一单自己撞上的是哪几类:头条只在与其中一类同类时才上浮(见 blockedHeadline)
            // Chat validation, command policy and transport failures are not construction work.
            if (call.skill !== 'chat') myBlockedKeys.add(Executor.blockedKey(reason));
            // 判据只看受阻的**原因**:blockedText 尾巴上那句「不过包里现在有 N 个,够了」
            // 说的是东西不缺,拿它当"卡在东西上"就反了
            bagDue ||= blockedOnItems(reason);
            blockedSteps.push(line);
            if (blocked && blocked.scene.length > 0) scenes.push(...blocked.scene);
          }
        } finally {
          if (opensForNext) {
            bot.removeListener('windowOpen', onWindowOpen);
          }
          clearInterval(progressTimer);
          if (goalProgressTimer) clearInterval(goalProgressTimer);
          ctx.progress = undefined;
          const outcome = outcomes[i];
          const keepInteractiveMenu = (outcome === 'ok' || outcome === 'noop') && !ctx.aborted()
            && steps[i + 1] === undefined && (call.skill === 'menu_click' || call.skill === 'swap_hands'
              || (call.skill === 'use' && isEntityMenu(bot.currentWindow) && bot.currentWindow !== windowBaseline));
          if (keepInteractiveMenu) windows.releaseForInteractiveGrace();
          else if (outcome === 'fail' || outcome === 'noop' || ctx.aborted()
            || !consumesOpenWindow(steps[i + 1])) closeHeldWindow();
          if (opensForNext) windows.endOpening();
        }
      }
    } catch (err) {
      if (err instanceof Aborted || ctx.aborted()) return;
      throw err;
    } finally {
      closeHeldWindow();
      if (typeof bot.removeListener === 'function') bot.removeListener('windowClose', onWindowClose);
    }
    // 现场事实单独成段:结论说发生了什么,现场说当时都知道什么
    const scene = scenes.length > 0 ? `\n[现场] ${scenes.join('\n[现场] ')}` : '';
    // 无事可做的那几步单独成段:它们既不是做成也不是没做成,混进哪一堆都会读歪
    const nothingToDo = noopSteps.length > 0 ? `\n没什么可做的:${listOf(noopSteps)}` : '';
    // 「同一件事上次什么下场」入账:只记没达到目的的,达到了就把旧账抹掉
    // (上次没成这次成了,再拿旧账去提醒她就是散布过期事实)。
    // 一步没成、全程无事可做也算没达到目的 —— 找牛找了 20 分钟一头没见着,
    // 任务层面是「做完了」,可她想要的那件事一次没发生。
    const measured = taskEffectProgress(task.stepLog.map(p => ({ ...p, skill: steps[p.step - 1]?.skill })));
    const completedNoop = blockedSteps.length === 0 && partialSteps.length === 0
      && measured.observation === 'unchanged' && measured.noopSteps > 0;
    const kind: PriorOutcome['kind'] | null = blockedSteps.length > 0 ? 'blocked'
      : partialSteps.length > 0 ? 'partial'
        : completedNoop || results.length === 0 && noopSteps.length > 0 ? 'noop'
          : null;
    const finishedAt = Date.now();
    if (blockedSteps.length === 0 && partialSteps.length === 0) this.noEffectPlans.record({
      key: this.noEffectKey(steps), taskId: task.id, context: this.noEffectContext(steps), progress: measured,
    });
    const failures = task.stepLog.filter(step => step.outcome === 'fail');
    const invalidated = failures.length > 0 && failures.every(step => planInvalidated(step.code));
    const reason = failures.find(step => !planInvalidated(step.code))?.why ?? firstWhy ?? '没说清为什么';
    if (!invalidated) this.notePriorOutcome(task, kind, reason, finishedAt);
    // A failed approach followed by a successful arrival is still a
    // mixed receipt. Do not carry the approach failure over to the final
    // destination. A skipped, simulated or failed action is not arrival.
    const last = task.stepLog.at(-1);
    const destination = last && steps[last.step - 1];
    const recovered = last?.outcome === 'ok' && destination?.skill === 'goto'
      && !destination.dryRun && last.step === steps.length
      && steps.every(s => s.skill === 'goto' || s.skill === 'swim');
    const repeatFailure = invalidated ? undefined : this.noteRepeatOutcome(task, kind, finishedAt, recovered);
    if (!invalidated) this.recordExactOutcome(steps, kind === 'blocked' || kind === 'noop', reason);
    if (steps.length > 1) {
      for (const landing of task.stepLog) {
        const call = steps[landing.step - 1];
        if (call?.skill !== 'take' || !call.at || planInvalidated(landing.code)) continue;
        if (landing.outcome === 'fail') this.recordExactOutcome([call], true, landing.why ?? '没说清为什么');
        else if (landing.outcome === 'ok' || landing.outcome === 'partial') {
          this.recordExactOutcome([call], false, '');
        }
      }
    }
    this.recordUnmovedFindHits(task);
    this.recordImmatureFindHits(task);
    this.recordEmptyFindOutcomes(task);
    this.recordDirectionalSweeps(task);
    this.recordTunnelLiquidStop(steps, task.stepLog);
    this.recordTunnelSupportStop(steps, task.stepLog);
    this.recordEmptyProbeReads(steps, task.stepLog);
    this.recordLocalFarmOutcome(steps, task.stepLog);
    if (kind === null) this.inspections.record(steps, worldDimensionOf(bot), task.stepLog, Date.now());
    for (let i = 0; i < steps.length; i++) {
      const call = steps[i];
      const stepLanding = task.stepLog.find((landing) => landing.step === i + 1);
      if (!stepLanding || (stepLanding.outcome !== 'ok' && stepLanding.outcome !== 'fail')
        || planInvalidated(stepLanding.code) || ('dryRun' in call && call.dryRun)) continue;
      if (call.skill === 'goto') {
        // A failed intermediate leg still goes through exact retry and burst
        // accounting. Never blacklist its distant, untested destination.
        if (stepLanding.observation?.kind === 'navigation-leg'
          && stepLanding.observation.destinationChecked === false) continue;
        this.recordSpatialOutcome([call], stepLanding.outcome === 'fail',
          stepLanding.why ?? firstWhy ?? '没说清为什么', stepLanding.code);
      } else if (call.skill === 'tunnel') {
        let target: { x: number; y: number; z: number } = feetOf(bot);
        if ('at' in call && call.at !== undefined && call.at !== null) {
          try {
            const resolved = resolveAt(bot, call.at as Anchor);
            target = { x: resolved.x, y: resolved.y, z: resolved.z };
          } catch {
            target = feetOf(bot);
          }
        }
        this.recordTargetClusterOutcome('tunnel', target, worldDimensionOf(bot), stepLanding.outcome === 'fail',
          stepLanding.why ?? firstWhy ?? '隧道受阻', finishedAt);
      } else if ((call.skill === 'build' || call.skill === 'collect' || call.skill === 'excavate') && stepLanding.outcome === 'ok') {
        this.clearTargetClusterNear(feetOf(bot), worldDimensionOf(bot), 16);
      }
    }
    // 终态四分。没做成 > 做了一部分 > 完成:一单里最重的那个结局说了算。
    // 无事可做不影响终态——一单全是「附近没有掉落物」,那一单就是做完了。
    const hasTrials = steps.some(step => 'dryRun' in step && step.dryRun === true);
    const onlyTrials = hasTrials && steps.every(isObservationStep);
    if (blockedSteps.length === 0 && partialSteps.length === 0) {
      this.finish(flag, {
        kind: 'done',
        text: `${span()}${label()}${onlyTrials ? '试算结束（没有执行移动、施法、放置或挖掘）' : '完成'}:${listOf(results)}${nothingToDo}${scene}`,
        taskId: id,
        progress: measured,
        ...(repeatFailure ? { repeatFailure } : {}),
      });
      return;
    }
    const doneSoFar = results.length > 0
      ? `\n${onlyTrials ? '已返回的试算' : hasTrials ? '已返回的步骤结果' : '做成的'}:${listOf(results)}` : '';
    if (blockedSteps.length === 0) {
      this.finish(flag, {
        kind: 'partial',
        text: `${span()}${label()}做了一部分:${listOf(partialSteps)}${doneSoFar}${nothingToDo}${scene}`,
        taskId: id,
        ...(repeatFailure ? { repeatFailure } : {}),
      });
      return;
    }
    const halfDone = partialSteps.length > 0 ? `\n做了一部分的:${listOf(partialSteps)}` : '';
    // 头名理由上浮:只在这一单自己就撞在那一类上时才拼(见 blockedHeadline)
    const headline = this.blockedHeadline(Date.now(), myBlockedKeys);
    this.finish(flag, {
      // 存在受阻或跳过的步骤时，任务终态为 blocked。
      kind: 'blocked',
      text: `${headline ?? ''}${span()}${label()}:${listOf(blockedSteps.map(renderBlocked))}${halfDone}${doneSoFar}${nothingToDo}${scene}`
        + `${bagDue ? bagNow(bot) : ''}`,
      taskId: id,
      ...(repeatFailure ? { repeatFailure } : {}),
    });
  }

  private notePriorOutcome(task: QueuedTask, kind: PriorOutcome['kind'] | null, why: string, at: number): void {
    if (!task.priorContext) return;
    const sig = taskSignature(task.steps);
    if (kind === null) {
      if (this.priorOutcomes.get(sig)?.context === task.priorContext) this.priorOutcomes.delete(sig);
      return;
    }
    this.priorOutcomes.set(sig, { kind, why, at, context: task.priorContext, taskId: task.id, label: labelOf(task) });
  }

  private noEffectKey(steps: readonly SkillCall[]): string {
    const bot = this.opts.getBot();
    return JSON.stringify([bot ? worldDimensionOf(bot) : null, exactTaskKey(steps)]);
  }

  /** Comparable pickup context only: other backend/action coverage stays unknown.
   * Reads existing entity/inventory state; it performs no scan, subscription or action. */
  private noEffectContext(steps: readonly SkillCall[]): string | null {
    const bot = this.opts.getBot();
    if (bot !== this.noEffectBot) { this.noEffectBot = bot; this.noEffectPlans.clear(); }
    if (!steps.some(s => s.skill === 'pickup') || steps.some(s => !['goto', 'pickup', 'look', 'wait'].includes(s.skill))) return null;
    if (!bot || !inventoryReadConfirmed(bot) || !bot.entities || !bot.entity?.position) return null;
    try {
      const sample = sampleEffect(bot, null), entities = Object.values(bot.entities);
      if (!sample.position || !sample.inventory || sample.window === undefined || entities.length > 4096) return null;
      const drops: Array<{ id: number; name: string; count: number; position: number[] }> = [];
      const pickups = steps.filter((s): s is Extract<SkillCall, {skill:'pickup'}> => s.skill === 'pickup');
      for (const entity of entities) {
        if (!entity.position || entity.position.distanceTo(bot.entity.position) > 24) continue;
        const item = droppedStackOf(entity, bot.registry?.items);
        if (!item) continue;
        if (item.name === 'item' || !Number.isSafeInteger(item.count) || item.count < 0) return null;
        if (!pickups.some(s => !s.item || matchItemName(s.item, item.name, bot.registry))) continue;
        const p = entity.position;
        if (![entity.id, item.count, p.x, p.y, p.z].every(Number.isFinite)) return null;
        drops.push({ id: entity.id, name: item.name, count: item.count,
          position: [p.x, p.y, p.z].map(n => Math.round(n * 10) / 10) });
      }
      const targets = steps.filter((s): s is Extract<SkillCall, {skill:'goto'}> => s.skill === 'goto').map(s => {
        const at = resolveAt(bot, s.at), b = blockAtCell(bot, at);
        return b ? [at.x, at.y, at.z, b.name, b.stateId] : null;
      });
      if (targets.some(t => t === null)) return null;
      return JSON.stringify({ dimension: worldDimensionOf(bot), position: sample.position.map(n => Math.round(n * 10) / 10),
        inventory: Object.fromEntries(Object.entries(sample.inventory).sort(([a], [b]) => a.localeCompare(b))),
        window: sample.window, targets, drops: drops.sort((a, b) => a.id - b.id) });
    } catch { return null; }
  }

  private observeTask(steps: readonly SkillCall[]): TaskObservation | null {
    const bot = this.opts.getBot();
    if (!bot) return null;
    const dimension = worldDimensionOf(bot);
    const orientationOnly = steps.length > 0 && steps.every((step) => step.skill === 'look');
    // A look target is a viewing direction, not a block to modify. Keep its history
    // separate, and in mixed batches observe the actual interaction target.
    const observedSteps = orientationOnly ? steps : steps.filter((step) => step.skill !== 'look');
    const target = [...observedSteps].reverse().map((step) => (step as { at?: unknown }).at).find((at): at is number[] =>
      Array.isArray(at) && at.length === 3 && at.every((value) => typeof value === 'number' && Number.isFinite(value)));
    const cell = target ? { x: target[0], y: target[1], z: target[2] } : null;
    let targetBlock: string | null = null;
    if (cell && typeof bot.blockAt === 'function') {
      try {
        const block = blockAtCell(bot, cell);
        if (block) targetBlock = `${block.name}:${block.stateId}`;
      } catch { /* An unloaded target has no comparable block reading. */ }
    }
    const position = bot.entity?.position;
    const yaw = bot.entity?.yaw;
    const pitch = bot.entity?.pitch;
    let inventory: string | null = null;
    try { inventory = this.retryInventoryStamp(bot); } catch { /* Observation must not hold task execution. */ }
    return {
      key: cell && !orientationOnly ? `target:${dimension}:${cell.x},${cell.y},${cell.z}` : `shape:${dimension}:${taskSignature(steps)}`,
      scope: cell && !orientationOnly ? 'target' : 'shape', dimension,
      position: position && [position.x, position.y, position.z].every(Number.isFinite)
        ? { x: position.x, y: position.y, z: position.z } : null,
      orientationOnly,
      rotation: orientationOnly && Number.isFinite(yaw) && Number.isFinite(pitch) ? { yaw, pitch } : null,
      inventory, targetBlock,
    };
  }

  private observationChanged(before: TaskObservation | null, after: TaskObservation | null): boolean | null {
    if (!before || !after) return null;
    if (before.dimension !== after.dimension) return true;
    if (before.orientationOnly && after.orientationOnly) {
      if (!before.rotation || !after.rotation) return null;
      const yawDelta = after.rotation.yaw - before.rotation.yaw;
      return Math.abs(Math.atan2(Math.sin(yawDelta), Math.cos(yawDelta))) >= Math.PI / 180
        || Math.abs(after.rotation.pitch - before.rotation.pitch) >= Math.PI / 180;
    }
    if (before.inventory !== null && after.inventory !== null && before.inventory !== after.inventory) return true;
    if (before.position && after.position && Math.hypot(
      before.position.x - after.position.x,
      before.position.y - after.position.y,
      before.position.z - after.position.z,
    ) >= 0.75) return true;
    if (before.scope === 'target' && before.targetBlock !== null && after.targetBlock !== null
      && before.targetBlock !== after.targetBlock) return true;
    if (before.inventory === null || after.inventory === null || !before.position || !after.position
      || (before.scope === 'target' && (before.targetBlock === null || after.targetBlock === null))) return null;
    return false;
  }

  private noteRepeatOutcome(task: QueuedTask, kind: PriorOutcome['kind'] | null, at: number, recovered = false): TaskReport['repeatFailure'] {
    // Inspection leaves physical observations unchanged by contract and must not
    // join or clear the progress history of an actual action at the same target.
    if (task.steps.every(step => 'dryRun' in step && step.dryRun === true)) return undefined;
    const before = task.startObservation ?? null;
    const after = this.observeTask(task.steps);
    const changed = this.observationChanged(before, after);
    const key = before?.key ?? after?.key;
    if (!key) return undefined;
    for (const [oldKey, prior] of this.unresolvedIntents) {
      if (at - prior.at > PRIOR_OUTCOME_WINDOW_MS) this.unresolvedIntents.delete(oldKey);
    }
    // 动作显示完成却未改变这些采样读数，只对同一空间目标提示复盘；
    // 没有坐标的成功动作可能在未采样的外部状态上已经奏效。
    if (recovered && changed === true) { this.unresolvedIntents.delete(key); return undefined; }
    const unfinishedTarget = before?.scope === 'target' && kind !== null;
    // A failed spatial task can move, toggle a gate or collect items while its
    // final target remains unmet. Preserve that outcome alongside the changes.
    if (!unfinishedTarget && (changed === true || (kind === null && (changed !== false || before?.scope !== 'target')))) {
      this.unresolvedIntents.delete(key);
      return undefined;
    }
    const prior = this.unresolvedIntents.get(key);
    const repeated = prior && (unfinishedTarget || this.observationChanged(prior.after, before) !== true);
    const attempts = repeated ? prior.attempts + 1 : 1;
    const landing = [...(task.stepLog ?? [])].reverse().find((step) =>
      step.outcome === 'fail' || step.outcome === 'noop' || step.outcome === 'partial')
      ?? task.stepLog?.at(-1);
    const line = landing?.line ?? (kind === 'blocked' ? '任务整体受阻' : '所采样读数未变');
    const evidence = line.length > 180 ? `${line.slice(0, 60)}…${line.slice(-119)}` : line;
    this.unresolvedIntents.delete(key);
    this.unresolvedIntents.set(key, { attempts, at, evidence, after });
    if (this.unresolvedIntents.size > 128) this.unresolvedIntents.delete(this.unresolvedIntents.keys().next().value!);
    if (!(attempts === 2 || attempts === 3 || attempts === 5 || attempts % 10 === 0)) return undefined;
    return {
      attempts, previousReceipt: maskCoords(repeated ? prior.evidence : '').slice(0, 180),
      scope: before?.scope ?? after?.scope ?? 'shape',
      observation: changed === true ? 'changed' : changed === false ? 'unchanged' : 'unavailable',
    };
  }

  /**
   * 受阻理由归并用的键:坐标、数字、方块名后缀都摘掉,只留"这是哪一类受阻"。
   * 只做字面归并,不做归因。
   */
  private static blockedKey(why: string): string {
    return why
      .replace(/\(\s*-?\d+\s*,\s*-?\d+\s*,\s*-?\d+\s*\)/g, '')
      .replace(/-?\d+(\.\d+)?/g, '')
      .replace(/\s+/g, '')
      .slice(0, 60);
  }

  /** 受阻原文账,新的在前(见 blockedRecords) */
  /** Disconnect previous map's hints from future work without deleting archived receipts. */
  clearWorldHistory(): void {
    this.blockedRecords.length = 0;
    this.blockedReasons.clear();
    this.unresolvedIntents.clear();
  }

  blockedLog(): readonly BlockedRecord[] {
    return this.blockedRecords;
  }

  /**
   * 「包里只剩 N 格」这一行,附在任务终态回执末尾。
   *
   * 补的是 precheck 那条格位警告够不着的那一段:precheck 只在**这一步要往包里装东西**
   * 时才算格位(`包里剩 N 格空位,这一步…预计要占 M 格`),于是挖了一路矿、包早就快满了,
   * 只要下一单不是装东西的,她一个字都读不到,直到某一步真的被「包满了,没处放」驳回。
   *
   * 防刷屏是**状态机**不是节流:一次「跌破 5 格」只说一次,空位回到 5 格以上再跌破
   * 才说第二次。所以捡两格土又扔掉不会来回念,而真的从宽裕挖到快满一定会被说到一次。
   *
   * 只报两个数与账上最近的那个箱子(复用 `knownChestNote` 的同一份口径与措辞),
   * 去不去清、清什么、就地放个新箱子还是走回去,都是她的权衡。
   */
  private bagLowNote(bot: Bot): string {
    // 物品栏还没到手(登录后 window_items 未到、台架的裸 bot):没有读数就不出声,
    // 更不能把"读不到"当成"空的"报成一句「只剩 36 格」
    if (!inventoryReadConfirmed(bot)) return '';
    const items = bot.inventory?.items?.();
    if (!items) return '';
    const free = Math.max(0, PLAYER_SLOTS - items.length);
    if (free > BAG_LOW_FREE) {
      this.bagLowArmed = true;
      return '';
    }
    if (!this.bagLowArmed) return '';
    this.bagLowArmed = false;
    const chest = knownChestNote(bot, this.chestBook());
    return `\n[背包] 包里只剩 ${free} 格空位,快满了${chest ?? ';账上本维度还没有记过箱子'}`;
  }

  private noteBlockedReason(why: string, at: number, where?: { task: string; step: string }): void {
    if (where) {
      this.blockedRecords.unshift({ at, task: where.task, step: where.step, why });
      if (this.blockedRecords.length > BLOCKED_LOG_MAX) this.blockedRecords.length = BLOCKED_LOG_MAX;
    }
    const key = Executor.blockedKey(why);
    const cut = at - BLOCKED_HEADLINE_WINDOW_MS;
    for (const [k, v] of this.blockedReasons) {
      v.at = v.at.filter((t) => t > cut);
      if (v.at.length === 0) this.blockedReasons.delete(k);
    }
    const entry = this.blockedReasons.get(key) ?? { at: [] };
    entry.at.push(at);
    this.blockedReasons.set(key, entry);
  }

  /**
   * 报告一小时内与本单受阻原因相同的累计次数。
   * 候选仅取本单遇到的归并类；达到门槛后选次数最多的一类，头条只报次数，原因保留在步骤结果中。
   */
  private blockedHeadline(at: number, mine: ReadonlySet<string>): string | null {
    const cut = at - BLOCKED_HEADLINE_WINDOW_MS;
    let top = 0;
    for (const key of mine) {
      const count = this.blockedReasons.get(key)?.at.filter((t) => t > cut).length ?? 0;
      if (count >= BLOCKED_HEADLINE_MIN && count > top) top = count;
    }
    if (top === 0) return null;
    const mins = Math.round(BLOCKED_HEADLINE_WINDOW_MS / 60_000);
    const escalate = top >= 3
      ? '（这是同类统计。核对原动作的具体阻碍，换可达面、改前置步骤或先推进独立部分；条件未变别重复派单。）'
      : '';
    return `⚠ 这一类受阻在过去 ${mins} 分钟里已经是第 ${top} 次${escalate}\n`;
  }

  /** 任务终结后继续队列，受阻不自动撤销后续任务；撤单由 mc_stop 决定。 */
  /** The step delta is correct at its timestamp. A later step may spend it
   * again before the host receives the batch. Never synthesize a balance from
   * a recipe, a per-step gain, a historical measurement, or a pending window. */
  private closingCraftStock(bot: Bot, task: RunningTask): TaskReport['craftStock'] {
    if (task.scout || task.program || task.steps.length < 2 || this.runningInstances.get(task) !== bot) return;
    const made = new Set<string>();
    let priorOutput = false;
    for (const landed of task.stepLog) {
      const call = task.steps[landed.step-1];
      if (call?.skill !== 'craft' || !call.item || (landed.outcome !== 'ok' && landed.outcome !== 'partial')) continue;
      const item = call.item.replace(/^minecraft:/u, '');
      if (!Object.hasOwn(bot.registry?.itemsByName ?? {}, item)) continue;
      made.add(item);
      if (landed.step < task.steps.length) priorOutput = true;
    }
    if (!priorOutput || !made.size) return;
    if (!bot.inventory || bot.currentWindow || bot.inventory.selectedItem || this.opts.inventorySynced?.() !== true
      || !inventoryReadConfirmed(bot)) return { state: 'unconfirmed' };
    const totals = new Map([...made].map(item => [item, 0]));
    for (const stack of bot.inventory.items()) {
      if (!Number.isSafeInteger(stack.count) || stack.count <= 0) return { state: 'unconfirmed' };
      if (totals.has(stack.name)) totals.set(stack.name, totals.get(stack.name)! + stack.count);
    }
    return { state: 'confirmed', carried: Object.fromEntries(totals) };
  }

  private finish(flag: AbortFlag, report: TaskReport): void {
    if (this.stopped || flag.aborted || flag.epoch !== this.executionEpoch) return;
    const t = this.task?.flag === flag ? this.task : null;
    if (t) this.task = null;
    if (t) this.detachCheckpointOwner(t.id);
    // 「包快满了」只搭**跑完了的那一单**的车:顶替/撤单那两种终态说的是「这一单没了」,
    // 往上贴一行背包读数只会把那句话冲淡。状态机本身照常在这三种终态上推进。
    const bot = this.opts.getBot();
    const bagLow = bot && (report.kind === 'done' || report.kind === 'partial' || report.kind === 'blocked')
      ? this.bagLowNote(bot)
      : '';
    let craftStock: TaskReport['craftStock'];
    if (bot && t && (report.kind === 'done' || report.kind === 'partial' || report.kind === 'blocked')) {
      try { craftStock = this.closingCraftStock(bot, t); }
      catch { craftStock = {state: 'unconfirmed'}; } // never lose the original terminal
    }
    const finalStock = !craftStock ? '' : craftStock.state === 'unconfirmed'
      ? '\n合成分步数是当时读数，收尾余量待同步。'
      : '\n本单结束随身（分步产出可能已用掉）：' +
        Object.entries(craftStock.carried).slice(0, 8).map(([id,n]) => id+'×'+n).join('、') +
        (Object.keys(craftStock.carried).length > 8 ? '等' : '');
    const text = `${report.text}${finalStock}${bagLow}`;
    this.opts.diag?.write({
      lane: 'task', event: report.kind, taskId: report.taskId, msg: text,
    });
    const lastLanding = t?.stepLog.at(-1);
    const failedStep = t?.stepLog.find(step => step.outcome === 'fail' || step.outcome === 'partial');
    const retryKey = t && failedStep ? waterRetryKey(t.steps[failedStep.step - 1]) : undefined;
    if (bot && t && !t.scout) {
      const blocked = report.kind==='blocked' && lastLanding?.outcome==='fail'
        ? t.steps[lastLanding.step-1] : undefined;
      if(blocked?.skill==='goto' && lastLanding?.code==='shore-boat-prep-required')
        this.shoreRecheck.set(bot,{world:worldDimensionOf(bot),at:Date.now()});
      const reached=report.kind==='done' && (lastLanding?.outcome==='ok'||lastLanding?.outcome==='noop')
        ? t.steps[lastLanding.step-1] : undefined;
      this.destinations.record(bot, blocked ?? reached, !!blocked, Date.now(),
        t.steps.length === 1 && lastLanding?.outcome === 'ok');
    }
    this.opts.report({ ...report, text, ...(craftStock ? {craftStock} : {}),
      ...(retryKey !== undefined ? { [WATER_RETRY_KEY]: retryKey } : {}),
      ...(t ? { steps: t.stepLog.map(({ step, what, outcome, why, detail, observedEffect, decision, observation, siteCheck, rideEvidence, code }) => ({ step, what, skill:t.steps[step-1]?.skill, outcome, why,
        ...(rideEvidence ? {rideEvidence} : {}),
        ...(isTemporaryBuild(t.steps[step-1]) ? {temporaryBuild:true as const} : {}),
        ...(code ? { code } : {}),
        ...(siteCheck && observedEffect ? {practiceInput:{site:siteCheck}} :
          observedEffect ? recoveryInput(t.steps[step-1], observedEffect,
          outcome==='fail' && bot && worldDimensionOf(bot)===observedEffect.dimension
            ? item=>this.chestBook()?.itemSources(observedEffect.dimension,item) : undefined) : {}),
        ...(decision ? { decision } : {}), ...(observation ? { observation } : {}),
        ...(detail ? { detail } : {}),
        ...(observedEffect ? { observedEffect } : {}) })) } : {}),
      ...(report.kind === 'done' && t && lastLanding
        && (lastLanding.outcome === 'ok' || lastLanding.outcome === 'noop')
        ? { lastSkill: t.steps[lastLanding.step - 1]?.skill } : {}) });
    this.cleanupDrainedBody(t);
    this.pump();
  }

  private cleanupDrainedBody(completed: QueuedTask | null): void {
    // Finish body-owned window cleanup at the last body task. A later scout must
    // not close a window opened by another controller during observation.
    if (completed && !completed.scout && !this.task && !this.checkpointDrain && this.queue.every(next => next.scout)) {
      const lastLanded = completed.stepLog?.at(-1);
      const lastSkill = lastLanded && (lastLanded.outcome === 'ok' || lastLanded.outcome === 'noop')
        ? completed.steps[lastLanded.step - 1]?.skill : undefined;
      this.opts.onDrain?.({ lastSkill });
    }
  }
}

import { landSearchUp, nearbyAirColumns } from './executor-reflexes.ts';
export { Reflexes, type ReflexOptions } from './executor-reflexes.ts';
