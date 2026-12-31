/**
 * 搭起来:build 按她点的格子或形状放,蓝图形态按编译好的步序施工并回读对账。
 *
 * 落脚、贴面与补光在 placement.ts;这里管的是放什么、放成什么形状、放到第几步。
 */
import type { Bot } from 'mineflayer';
import { inventoryReadConfirmed } from './inventory-window-sync.ts';
import { bestWeapon } from './melee.ts';
import { soilConflictEvidence } from './recovery-input.ts';
import { blueprintEvidence, manualBuildContext, recordBuild, type BuildObservation } from './build-evidence.ts';
import { approachPour, checkChannel, sameObstruction, sourceAt, waterDisplacement } from './blueprint-irrigation.ts';
import { buriedBlueprintNote, residentialAnchor } from './blueprint-ground.ts';
import {
  Aborted, SkillBlocked, checkAbort, sleep, type BlueprintSite, type BlueprintSurvey,
  type SkillContext,
} from './skill-context.ts';
import {
  AIR_NAMES, EXCAVATE_CELL_CAP, FACE_TRY_ORDER, FACE_ZH, LIQUIDS, NEIGHBORS6, NO_PLACE_REFERENCE, PLACE_REACH,
  SHAPE_ZH, blockAtCell, cellKeyOf, cellText, dimensionOf, faceText, feetOf, isReplaceableClutter,
  floorCoverIssue, isFloorCover, isVanillaPlaceReplaceable, nearLavaAt, refCellOf, resolveAt, skyVisibleAt, solidAt,
} from './cell-facts.ts';
import {
  Upkeep, buildSpots, ensureHolding, footprintOf, footprintScene, gotoPlaceable, hitboxBlocks,
  isGroundedFacilityBlock, isGroundedStationSupport, jumpPlaceBelow, matchPlacedMaterialName,
  materialCollides, occupantOf, occupantText, occupiedByMe, permitPlacement, placeIntoCell,
  placeReferenceFace, scaffoldNames, siteAtCellAnywhere, stationNotes, singlePlaceScene, standingLightCandidates,
  placementReadback, stepOffCell, usableReference, usableReferenceForMaterial, usableVisibleReference, type BuildSpot,
} from './placement.ts';
import { blocksPlannedEntry } from './blueprint-entry.ts';
import { breakPermissionNote, describeSelfEnclosure, digBlock, goals, GoalVisibleDigReach, gotoGoal, gotoGoalOnce, settleOnGround, walkOnlyPath, placementExitRisk } from './travel.ts';
import { readWorldIdentity } from './world-scope.ts';
import { isStorageBlock } from './storage-removal.ts';
import { isSpawnAnchorBlock } from './policy.ts';
import { firstBlockingBlock, interactionBlockVisible, observedBlock } from './perception-sight.ts';
import { nearbyAirColumns } from './executor-reflexes.ts';
import { MAX_SURFACE_CLIMB, structureProtectionEvidence, structureProtectionNote } from './navigation-stewardship.ts';
import { zhName } from './names.ts';
import { equipToolFor } from './tools.ts';
import { bodyInWater, headInWater } from './terrain.ts';
import { type BlueprintCall, type LevelCall, type PlaceCall } from './receipt.ts';
import { isBoat, skillUse } from './skills-interact.ts';
import { invCount, invSnapshot } from './inventory.ts';
import { matchMaterialName, type ChestBook } from './chests.ts';
import { type BlockFace, type Cell } from './geometry.ts';
import { oppositeCardinal, orderedPlacementFaces, placementGeometryMatches, planBlockPlacement } from './block-orientation.ts';
import {
  BLUEPRINT_MATERIAL_NOTE, billForSteps, blueprintProgress, blueprintStepStateMatches, diffBlueprint,
  remainingPlacementBillSteps, renderBlueprintAdvisories, stepCountThroughLayer, stepToBuildCall, summarizeReadback, toWorld,
  type BlueprintCheckCell, type BlueprintConflict, type BlueprintDiff, type BlueprintStep,
  type ItemTally, type ReadbackEntry,
} from './blueprint-plan.ts';
import {
  blockIdOf, isAirState, isStructureVoidState, normalizeBlockName, renderLayerMap, type NormalizedBlueprint, type PositionXYZ,
} from './blueprint.ts';
import { formatPostBuildReviewHint } from './blueprint-design.ts';
import { suggestBlueprintSubstitute } from './blueprint-patch.ts';
import { buildBlueprintPrepPlan, formatBlueprintPrepPlan } from './blueprint-prep.ts';
import { rehearseBlueprintBuild, type BlueprintRehearsalResult } from './blueprint-rehearsal.ts';
import { bboxFromAnchorSize } from './spatial-contracts.ts';
import { blueprintCompanionConflictText } from './blueprint-submission.ts';
import { constructionUnits, orderUnits, unitGuidance, isSealedCavity } from './blueprint-units.ts';
export { isSealedCavity } from './blueprint-units.ts';
import { BlueprintRetryBook } from './blueprint-retry.ts';
import { approachTerrain, PlacementRouteBlocked } from './placement-approach.ts';
import { ensureAxeForWoodWork, skillExcavate } from './skills-dig.ts';
import { enterBlueprintBuildScaffold, enterBuildModePathGuard } from './pathfinder-perf.ts';
import { isBuildModeDedicatedScaffold } from './scaffold-material.ts';
import { findBorrowedWaterlineSupport } from './water-observation.ts';
import { captureTemporaryScaffoldScope, digWithTemporaryScaffoldGuard, forgetPersistedTemporaryScaffolds,
  isPersistedTemporaryScaffoldBlock, promoteTemporaryScaffold, reclaimPendingTemporaryScaffold, prepareTemporaryScaffoldPlacement,
  recordTemporaryScaffold, closeTemporaryScaffoldPlacement, isTemporaryScaffoldBlock } from './temporary-scaffold.ts';

/** 陆上 surface 一次爬升的时限;到点如实报爬到哪 */
export const SURFACE_CLIMB_MS = 90_000;
const SURFACE_WALK_MS = 12_000;
const SURFACE_WALK_CANDIDATES = 12;

/**
 * 陆上 surface:挖开头顶两格并垫脚上升，直到已知头顶无遮盖且稳定落脚。
 * 头顶压着液体不捅穿;挖不动(基岩)、没垫脚方块、限时到,都带着已爬格数受阻。
 */
export async function skillSurfaceLand(bot: Bot, ctx: SkillContext): Promise<string> {
  checkAbort(ctx);
  ctx.escape.active = true;
  const keep = new Upkeep(bot, ctx);
  const waterline = findBorrowedWaterlineSupport(bot);
  if (waterline) {
    if (!(await keep.footing(waterline))) {
      throw new SkillBlocked(`水线边没有实心落脚，${keep.why('footing')}；${surfaceStateText(bot)}`);
    }
    if (!(await stableDryFooting(bot, ctx))) {
      throw new SkillBlocked(`已垫实 ${cellText(waterline)}，但没有确认站稳；${surfaceStateText(bot)}`);
    }
    return `已在水线边垫实 ${cellText(waterline)} 并站稳；${surfaceStateText(bot)}`;
  }
  const initialFeet = feetOf(bot);
  const initialSky = skyVisibleAt(bot, initialFeet.x, initialFeet.y + 2, initialFeet.z);
  if (initialSky === false && bot.pathfinder?.movements) {
    const walkCandidates: Cell[] = [];
    for (const cell of nearbyAirColumns(bot, 12, MAX_SURFACE_CLIMB)) {
      if (skyVisibleAt(bot, cell.x, cell.y + 2, cell.z) !== true || nearLavaAt(bot, cell)) continue;
      walkCandidates.push(cell);
      if (walkCandidates.length >= SURFACE_WALK_CANDIDATES) break;
    }
    if (walkCandidates.length > 0) {
      const releaseWalkOnly = walkOnlyPath(bot);
      try {
        await gotoGoalOnce(bot, new goals.GoalCompositeAny(walkCandidates.map(c => new goals.GoalBlock(c.x, c.y, c.z))),
          ctx, SURFACE_WALK_MS);
        if (await stableDryFooting(bot, ctx)) {
          const landed = feetOf(bot);
          if (skyVisibleAt(bot, landed.x, landed.y + 2, landed.z) === true) {
            return `沿现有通路走到露天格并站稳；${surfaceStateText(bot)}`;
          }
        }
      } catch (err) {
        checkAbort(ctx);
        if (!(err instanceof SkillBlocked) || err.code === 'navigation-location-changed'
          || err.code === 'execution-context-changed' || err.code === 'protection-denied') throw err;
      } finally {
        releaseWalkOnly();
      }
    }
  }
  const deadline = Date.now() + SURFACE_CLIMB_MS;
  let climbed = 0;
  let paddedInSite = 0;
  const where = (): string => `,我在 ${cellText(feetOf(bot))}`;
  for (;;) {
    checkAbort(ctx);
    await settleOnGround(bot, ctx, 1_500);
    const feet = feetOf(bot);
    const skyVisible = skyVisibleAt(bot, feet.x, feet.y + 2, feet.z);
    if (skyVisible === null) {
      throw new SkillBlocked(`头顶柱有未加载的格子,不能确认天空;本次上升 ${climbed} 格${where()};${surfaceStateText(bot)}`);
    }
    if (skyVisible) {
      if (!(await stableDryFooting(bot, ctx))) {
        throw new SkillBlocked(`头顶没有实心遮盖,但还没稳定站上干燥落脚格;本次上升 ${climbed} 格${where()};${surfaceStateText(bot)}`);
      }
      const settled = feetOf(bot);
      const settledSky = skyVisibleAt(bot, settled.x, settled.y + 2, settled.z);
      if (settledSky === null) {
        throw new SkillBlocked(`落脚后头顶柱读数未知;本次上升 ${climbed} 格${where()};${surfaceStateText(bot)}`);
      }
      if (settledSky) break;
      continue;
    }
    let retainedColumn = 0;
    for (let dy = 1; dy <= MAX_SURFACE_CLIMB; dy++) {
      const support = blockAtCell(bot, { x: feet.x, y: feet.y - dy, z: feet.z });
      if (!support || support.name === 'scaffolding' || !isTemporaryScaffoldBlock(bot, support)) break;
      retainedColumn++;
    }
    if (Math.max(climbed, retainedColumn) >= MAX_SURFACE_CLIMB) {
      const why = climbed >= MAX_SURFACE_CLIMB ? `已向上攀爬 ${climbed} 格` : `脚下临时垫柱已有 ${retainedColumn} 格`;
      throw new SkillBlocked(
        `${why}仍未露天，停止继续原地垫高柱${where()}；请改用 tunnel 螺旋梯或 mc_script routine install_ladder_shaft / bamboo_scaffold_tower`,
      );
    }
    if (Date.now() > deadline) {
      throw new SkillBlocked(`我往上爬了 ${climbed} 格还没到露天,限时到了${where()}`);
    }
    for (const dy of [1, 2]) {
      const cc = { x: feet.x, y: feet.y + dy, z: feet.z };
      const b = blockAtCell(bot, cc);
      if (!b) throw new SkillBlocked(`我往上爬了 ${climbed} 格,头顶 (${cc.x}, ${cc.y}, ${cc.z}) 区块没加载${where()}`);
      if (LIQUIDS.has(b.name)) {
        throw new SkillBlocked(`我往上爬了 ${climbed} 格,头顶 (${cc.x}, ${cc.y}, ${cc.z}) 是${zhName(b.name)},不敢捅穿${where()}`);
      }
      if (b.boundingBox !== 'block') continue;
      if (b.diggable === false) throw new SkillBlocked(`我往上爬了 ${climbed} 格,头顶是${zhName(b.name)},挖不动${where()}`);
      const preservation = structureProtectionEvidence(bot, b);
      if (preservation) {
        throw new SkillBlocked(
          `${structureProtectionNote(preservation)}。不从下方捅穿疑似屋顶${where()}；请走已有门或楼梯`,
        );
      }
      const above = blockAtCell(bot, { x: cc.x, y: cc.y + 1, z: cc.z });
      if (above && LIQUIDS.has(above.name)) {
        throw new SkillBlocked(`我往上爬了 ${climbed} 格,(${cc.x}, ${cc.y}, ${cc.z}) 上面压着${zhName(above.name)},不敢捅穿${where()}`);
      }
      // 挖开前检查六个正邻格，覆盖正上方柱检查不到的侧邻岩浆。
      if (nearLavaAt(bot, cc)) {
        throw new SkillBlocked(`我往上爬了 ${climbed} 格,头顶 (${cc.x}, ${cc.y}, ${cc.z}) 旁边贴着岩浆,不敢捅${where()}`);
      }
      await equipToolFor(bot, b, ctx);
      await digBlock(bot, b, ctx);
    }
    // 垫脚上升前再对新落脚格与新头顶格各查一圈:柱子本身可能全程无料可挖(挖前闸
    // 摸不到),挖邻格也可能放出流动岩浆 —— 人升上去才贴上就是死#3 的形状
    for (const dy of [1, 2]) {
      const cc = { x: feet.x, y: feet.y + dy, z: feet.z };
      if (nearLavaAt(bot, cc)) {
        throw new SkillBlocked(`我往上爬了 ${climbed} 格,再上一格的落脚处 (${cc.x}, ${cc.y}, ${cc.z}) 旁边贴着岩浆,不敢上去${where()}`);
      }
    }
    if (!(await keep.climb())) {
      throw new SkillBlocked(`我往上爬了 ${climbed} 格,${keep.why('climb')},上不去了${where()}`);
    }
    // 垫进脚下的这一格落在工地体积里(自救豁免放行的):记数,回执里说清楚
    if (siteAtCellAnywhere(ctx, feet)) paddedInSite++;
    climbed++;
  }
  return `已站稳,当前头顶没有实心遮盖;本次上升 ${climbed} 格${where()}`
    + (paddedInSite > 0 ? `;为脱困在蓝图工地体积里垫了 ${paddedInSite} 块` : '')
    + `;可见天空不证明已走出竖井或到达周围地面;${surfaceStateText(bot)}`;
}

/** 水中 surface 的完成条件：身体已离水，脚下有可站立支撑，并且短时复读不回水。 */
export function hasDryFooting(bot: Bot): boolean {
  const entity = bot.entity as Bot['entity'] & { isInWater?: boolean; isInLava?: boolean };
  return entity.onGround
    && entity.isInWater !== true
    && entity.isInLava !== true
    && !headInWater(bot)
    && !bodyInWater(bot);
}

/** surface 的可观测后置条件；水中分支的成功不蕴含看得到天空。 */
export function surfaceStateText(bot: Bot): string {
  const feet = feetOf(bot);
  const outOfLiquid = !headInWater(bot) && !bodyInWater(bot);
  const standing = hasDryFooting(bot);
  const skyVisible = skyVisibleAt(bot, feet.x, feet.y + 2, feet.z) ?? 'unknown';
  const finalY = Number(bot.entity.position.y.toFixed(2));
  return `out_of_liquid=${outOfLiquid},standing=${standing},sky_visible=${skyVisible},final_y=${finalY}`;
}

export async function stableDryFooting(bot: Bot, ctx: Pick<SkillContext, 'aborted' | 'abortedBy'>): Promise<boolean> {
  // A shore waypoint can finish during the last landing tick, while isInWater
  // still describes the previous water cell. Wait for actual dry contact; do
  // not let that stale flag skip settlement or count a head above water as land.
  const deadline = Date.now() + 1_500;
  while (!hasDryFooting(bot)) {
    checkAbort(ctx);
    if (Date.now() >= deadline) return false;
    await sleep(100);
  }
  await sleep(300);
  checkAbort(ctx);
  return hasDryFooting(bot);
}

/** Bound long dry approaches on one unchanged stance across cells and blueprint steps. */
class PlacementApproaches {
  private stance: { position: Cell; dimension: string; terrain: string } | null = null;
  private stalls: Array<{ target: Cell; terrain: string; approach: string; recoveryTried: boolean }> = [];
  /** Cumulative dry approach stalls since the last actual block placement (survives 0.3-block micro-jitter). */
  private dryApproachStalls = 0;
  // An unchanged blueprint may still have a different verified approach to try.
  canReplan = false;
  private static readonly MAX_DRY_APPROACH_STALLS = 4;

  get dryStalls(): number {
    return this.dryApproachStalls;
  }

  get exhausted(): boolean {
    return this.dryApproachStalls >= PlacementApproaches.MAX_DRY_APPROACH_STALLS;
  }

  notePlaced(): void {
    this.dryApproachStalls = 0;
    this.stalls = [];
    this.canReplan = false;
  }

  async approach(bot: Bot, spot: BuildSpot, ctx: SkillContext, blocked: (reason: string) => void,
    occludedMaterial?: string): Promise<boolean> {
    const { x, y, z } = bot.entity.position;
    const start = { x, y, z };
    const distance = (p: Cell, q: Cell) => Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z);
    const dimension = dimensionOf(bot);
    const terrain = approachTerrain(bot, feetOf(bot));
    if (!this.stance || this.stance.dimension !== dimension || this.stance.terrain !== terrain
      || distance(this.stance.position, start) >= 0.3
      || this.stalls.some(stall => approachTerrain(bot, stall.target) !== stall.terrain)) {
      this.stance = { position: start, dimension, terrain };
      this.stalls = [];
    }
    const target = spot.cell;
    const feet = feetOf(bot);
    const dx = target.x - feet.x, dz = target.z - feet.z;
    const side = dx === 0 && dz === 0 ? 'center' : Math.abs(dx) >= Math.abs(dz) ? (dx < 0 ? 'west' : 'east')
      : (dz < 0 ? 'north' : 'south');
    const approach = `${side}:${Math.sign(target.y - feet.y)}:${spot.face ?? 'any'}`;
    if (this.stalls.length >= 2 || this.stalls.some(stall => stall.recoveryTried || stall.approach === approach)) {
      blocked('同一站位及支撑条件下接近阶段已停滞，跳过同类寻路，仍会检查当前够得到的其他施工格');
      return false;
    }
    if (this.exhausted) {
      blocked('连续多次接近施工格寻路停滞（尚未放下新方块），跳过剩余远距寻路，仍会检查当前够得到的施工格；若目标在高层请先确认泥土/竹脚手架余量或改换站位');
      return false;
    }
    return gotoPlaceable(bot, spot, ctx, error => {
      blocked(error instanceof Error ? error.message : String(error));
      if (!(error instanceof SkillBlocked)) return;
      if (error instanceof PlacementRouteBlocked && error.canReplan) this.canReplan = true;
      const isRouteStall = error.code === 'pathfinder-planning-stalled'
        || error.code === 'control-no-progress'
        || error.code === 'pathfinder-no-path'
        || error.code === 'route-timeout';
      if (isRouteStall) {
        this.dryApproachStalls++;
      }
      if (distance(start, bot.entity.position) >= 0.3) return;
      if (error.code === 'pathfinder-planning-stalled' || error.code === 'control-no-progress') {
        // The route already tried safe physical recovery. A second dry search from this stance adds no evidence.
        this.stalls.push({ target, terrain: approachTerrain(bot, target), approach,
          recoveryTried: error.code === 'control-no-progress' });
        ctx.diag?.write({ lane: 'skill', event: 'build-approach-stalled', taskId: ctx.taskId,
          msg: '施工接近停滞，记录未发出目标放置的站位', data: { target, start, code: error.code, dryApproachStalls: this.dryApproachStalls },
        });
      }
    }, occludedMaterial);
  }
}

function isAutoClearableBuildCell(
  bot: Bot,
  ctx: SkillContext,
  cell: Cell,
  block: NonNullable<ReturnType<Bot['blockAt']>>,
  options?: { confirmedClearCells?: ReadonlySet<string> },
): boolean {
  if (isReplaceableClutter(block.name)) return true;
  if (isStorageBlock(block.name) || isSpawnAnchorBlock(block.name)) return false;
  if (LIQUIDS.has(block.name)) return false;
  // confirm:true 已明确批准清理的冲突格允许清除墙上火把、按钮、地毯等非整格附着物，避免卡死连续游标。
  if (options?.confirmedClearCells?.has(cellKeyOf(cell))) {
    return breakPermissionNote(bot, block) === null;
  }
  if (block.boundingBox !== 'block') return false;
  const dim = dimensionOf(bot);
  const ownedTemp = isTemporaryScaffoldBlock(bot, block)
    || isPersistedTemporaryScaffoldBlock(bot, block, ctx.scaffolds);
  if (!ownedTemp) return false;
  if (ctx.works?.has(dim, cell.x, cell.y, cell.z)) return false;
  return breakPermissionNote(bot, block) === null;
}

/** A bed item places the foot and its neighbor with a single click. Only
 * credit the second requested cell after both block states agree. */
function readBedPair(bot: Bot, foot: Cell, material: string) {
  const base = blockAtCell(bot, foot);
  if (!base || !base.name.endsWith('_bed') || !matchPlacedMaterialName(bot, material, base.name)) return;
  const p = base.getProperties?.();
  const facing = p?.facing;
  if (p?.part !== 'foot' || (facing !== 'west' && facing !== 'east' && facing !== 'north' && facing !== 'south')) return;
  const head = refCellOf(foot, oppositeCardinal(facing));
  const neighbor = blockAtCell(bot, head);
  const state = neighbor?.getProperties?.();
  return { head, paired: neighbor?.name === base.name && state?.part === 'head' && state?.facing === facing };
}

export async function skillBuild(bot: Bot, call: PlaceCall & { state?: string }, ctx: SkillContext,
  approaches = new PlacementApproaches(),
  options?: { inBlueprint?: boolean; cultivationBase?: boolean; site?: string; confirmedClearCells?: ReadonlySet<string>; noPathScaffold?: boolean; restoring?: boolean; independentUnit?: boolean }): Promise<string> {
  const stillInScope = captureTemporaryScaffoldScope(bot);
  const verifyPlacementScope = () => {
    checkAbort(ctx);
    if (!stillInScope()) throw new SkillBlocked('放置前世界或连接已变化', [], 'local', 'execution-context-changed');
  };
  const spots = buildSpots(bot, call);
  const guidance = planBlockPlacement(call.state);
  const piston = /^(?:minecraft:)?(?:sticky_)?piston$/.test(call.material);
  const pistonState = piston && call.state ? call.state : undefined;
  const headHint = '活塞头占位，先断电让它缩回，核对相邻活塞的伸向。不要挖推头或按缺料补货';
  let pistonConflict: string | undefined;
  const verticalAccess = ['ladder', 'scaffolding'].includes(call.material.replace(/^minecraft:/u, ''));
  const permitsJumpPlacement = !verticalAccess && (!guidance || (guidance.lookYaw === undefined
    && guidance.preferredFaces?.includes('up') === true));
  const cells = spots.map((s) => s.cell);
  const shape = 'on' in call ? undefined : call.shape;
  const faceGiven = spots.some((s) => s.face !== null);
  const one = cells.length === 1;
  // 一处一处下的单(贴面、不写 shape 的格子清单)也一处一处回报;形状是连片的,按形状报
  const listed = shape === undefined && !one;
  const what = one ? cellText(cells[0]) : shape ? SHAPE_ZH[shape] : `这 ${cells.length} 格`;
  const spanText = one ? cellText(cells[0])
    : shape ? `${SHAPE_ZH[shape]}那 ${cells.length} 格` : `这 ${cells.length} 格`;
  const label = zhName(call.material);
  const coverSupportFailure = (cell: Cell) =>
    floorCoverIssue(cell, blockAtCell(bot, { x: cell.x, y: cell.y - 1, z: cell.z }));
  const stationSupportFailure = (cell: Cell): string | null => {
    const below = blockAtCell(bot, { x: cell.x, y: cell.y - 1, z: cell.z });
    if (isGroundedStationSupport(bot, below, ctx)) return null;
    const support = below?.boundingBox === 'block' ? `临时垫脚 ${zhName(below.name)}`
      : below ? zhName(below.name) : '未加载区块';
    return `${cellText(cell)} 下方是${support}，不能把${label}悬空或放到临时支撑上；请先选稳定的永久实心地面`;
  };
  // BoatItem 由服务端沿玩家视线处理 use_item，不响应普通方块的 use_item_on。
  // 此处指向 useBoat，不代为放置。
  if (isBoat(call.material)) {
    throw new SkillBlocked(
      `${label}不是方块,build 放不出来(服务端按视线射线生成,只认「使用物品」)`,
      [`改用 {"skill":"use","item":"${call.material}","at":[x,y,z]} 指一格水面/地面`],
    );
  }
  const stock = () => invCount(bot, (n) => matchMaterialName(bot.registry, call.material, n));
  const matchesExistingTarget = (cell: Cell, block: NonNullable<ReturnType<Bot['blockAt']>>): boolean => {
    if (options?.cultivationBase && call.material === 'dirt' && block.name === 'grass_block') return true;
    if (!matchPlacedMaterialName(bot, call.material, block.name)) return false;
    if (!call.state) return true;
    const actual = worldStateAt(bot, cell);
    return actual !== null && placementGeometryMatches(call.state, actual);
  };
  const clearFirstCells = new Set<string>();
  // A project is selected by its goal and binding, never by proximity alone.
  // Decide per expanded cell before clearance, scaffold promotion or pathfinding.
  const context = !options ? manualBuildContext(bot, ctx, cells) : undefined;
  const guard = call.temporary ? undefined : context?.guard;
  // Extra notes do not reach every host. Put a short, actionable alternative
  // in the primary receipt, without retargeting the admitted action or a plan.
  const lightHint = () => {
    if (!one || options || faceGiven || call.state || call.temporary || guard || call.dryRun || !stillInScope()) return '';
    try {
      const candidates = standingLightCandidates(bot, cells[0], call.material, ctx.allowPlacementHint);
      return candidates.length ? '。另有可见落灯空格 '+candidates.map(cellText).join('、')+'，权限另核' : '';
    } catch { return ''; } // An unavailable hint must never change the receipt.
  };
  // Finished projects no longer have an active material guard. Their
  // scoped openings still need clearance when adding unrelated masonry.
  const desk = !options && !call.temporary && !/_(?:door|fence_gate)$/.test(call.material)
    && materialCollides(bot,call.material) ? ctx.blueprints?.() : undefined;
  const entries = desk?.keys?.().flatMap(key=>{
    const site=desk.get(key);
    return site?.anchor && site.blueprint?.layers ? [site] : [];
  }) ?? [];
  let keptEntry = false;
  const skipped = new Map<string,string>();
  const occupiedTargets: Cell[] = [];
  const assertProject = (cell:Cell, material = call.material) => {
    if (!guard) return;
    if (!guard.current()) throw new SkillBlocked('施工期间目标、世界或蓝图绑定已变化，先按当前工程重查', [], 'local', 'execution-context-changed');
    const reason = guard.mismatch(cell, material);
    if (reason) throw new SkillBlocked(`${cellText(cell)} ${reason}，未用当前手持物施工`, [], 'local', 'target-not-ready');
  };
  const receipts = !options && !call.temporary && !call.dryRun ? ctx.manualBuildCells : undefined;
  const classify = () => {
    const todo: BuildSpot[] = [];
    /** 开工前就定了局的那些格:一处一句,给逐处回报用 */
    const settled = new Map<string, string>();
    // 已经是目标方块（且状态几何匹配）的格计为已完成；同材质但朝向/半砖形态不符的不算已完成。
    let already = 0;
    let prior = 0;
    let occupied = 0;
    let unloaded = 0;
    for (const s of spots) {
      const entry = entries.find(site=>blocksPlannedEntry(site,s.cell));
      if(entry) keptEntry=true;
      const why = entry ? '蓝图门洞或门前通道需留两格净空，铺地应在脚下层' : guard?.mismatch(s.cell,call.material);
      if (why) {
        const k = cellKeyOf(s.cell);
        skipped.set(k,`${cellText(s.cell)} ${why}`);
        settled.set(k,why);
        continue;
      }
      const b = blockAtCell(bot, s.cell);
      if (!b) { unloaded++; settled.set(cellKeyOf(s.cell), '区块没加载'); }
      else if (matchesExistingTarget(s.cell, b)) {
        already++;
        const key = cellKeyOf(s.cell);
        const verified = receipts?.has(key);
        if (verified) prior++;
        settled.set(key, verified ? `本步前段已确认${label}` : `本来就是${label}`);
      }
      else if (piston && (b.name === 'piston_head' || b.name === 'moving_piston')) {
        occupied++;
        if (guard && occupiedTargets.length < 24) occupiedTargets.push(s.cell);
        const reason = !observedBlock(bot, s.cell) ? '占格待核对'
          : b.name === 'piston_head' ? headHint : '活塞运动中，等机关稳定后核对';
        settled.set(cellKeyOf(s.cell), reason);
        pistonConflict ??= cellText(s.cell) + ' ' + reason;
      }
      else if (!call.dryRun && (isReplaceableClutter(b.name) || (!call.temporary && isAutoClearableBuildCell(bot, ctx, s.cell, b, options)))) {
        clearFirstCells.add(cellKeyOf(s.cell));
        todo.push(s);
      }
      else if (b.boundingBox === 'block'
        || (!AIR_NAMES.has(b.name) && !LIQUIDS.has(b.name) && !isVanillaPlaceReplaceable(b.name))) {
        occupied++;
        if (guard && occupiedTargets.length < 24) occupiedTargets.push(s.cell);
        const wrongOrientation = call.state && matchPlacedMaterialName(bot, call.material, b.name);
        if (pistonState && wrongOrientation && observedBlock(bot, s.cell)) {
          pistonConflict ??= `${cellText(s.cell)} 已有 ${worldStateAt(bot,s.cell)}，目标 ${pistonState}。先断电检查伸向，未拆换`;
        }
        settled.set(cellKeyOf(s.cell), wrongOrientation ? `现在是朝向/形态不符的${zhName(b.name)}` : `现在是${zhName(b.name)}`);
      }
      else todo.push(s);
    }
    return { todo, already, prior, occupied, unloaded, settled };
  };
  const first = classify();
  const possibleBed = !options && !call.temporary && !call.state && /_bed$/.test(call.material)
    && cells.length === 2 && first.todo.length === 2 && !clearFirstCells.size
    && cells[0].y === cells[1].y && Math.abs(cells[0].x - cells[1].x) + Math.abs(cells[0].z - cells[1].z) === 1;
  let bedNote = '';
  const skippedNote = skipped.size
    ? keptEntry ? `保留门洞和通道，跳过 ${skipped.size} 格：${[...skipped.values()].slice(0,3).join('、')}。改入口先更新原蓝图`
    : `蓝图「${context!.project.key}」跳过不符主体的 ${skipped.size} 格：${[...skipped.values()].slice(0,3).join('、')}。按蓝图缺格续建；独立改造先调整设计或暂停施工目标`
    : '';
  const projectNote = () => {
    if (skippedNote) return '。'+skippedNote;
    try { return context?.note(call.temporary ? undefined : call.material) ?? ''; }
    catch { return ''; } // A failed recheck must not turn a completed placement into a retry.
  };
  const unconfirmed = (placed: number) => Math.max(0, cells.length - first.already - placed);
  const progressNote = (placed: number) => first.prior
    ? `（其余已有${first.already - first.prior}格，前段确认${first.prior}格，本段新增${placed}格，本步确认${first.prior + placed}格，未确认${unconfirmed(placed)}格）`
    : `（已有${first.already}格，新增${placed}格，未确认${unconfirmed(placed)}格）`;
  const report = (effect: BuildObservation['effect'], placedCells?: number) => {
    if (context && guard && effect === 'blocked' && !first.todo.length && occupiedTargets.length) {
      try {
        if (guard.current()) Object.assign(context.project, guard.occupied(occupiedTargets));
      } catch { /* Optional visible sampling cannot change a native result. */ }
    }
    if (!options) recordBuild(ctx, {
      kind: 'build', mode: call.temporary ? 'temporary' : 'manual', effect,
      alreadyCells: first.already, ...(placedCells !== undefined ? { placedCells } : {}),
      ...(first.prior ? { priorMatchedCells: first.prior } : {}),
      ...(effect === 'placed' && placedCells !== undefined
        ? { requestedCells: cells.length, unconfirmedCells: unconfirmed(placedCells) } : {}),
      ...(context ? { project: context.project } : {}),
    });
  };
  if (call.dryRun) {
    const have = stock();
    const bits = [
      `共 ${cells.length} 格`,
      `${first.already} 格已经是${label}`,
      `${first.occupied} 格被别的方块占着`,
      possibleBed ? '一张床占两格，需核对朝向' : `要放 ${first.todo.length} 块`,
      possibleBed ? `包里${label}有 ${have} 个，两格能否合用一张看实际落点` :
        have >= first.todo.length ? `包里${label}有 ${have} 个,够` : `包里${label}只有 ${have} 个,差 ${first.todo.length - have}`,
    ];
    // 贴面形态的"贴得住不"在出发前就读得出来:参照方块不是实心的,那一处根本贴不上
    if (isFloorCover(call.material)) {
      for (const spot of first.todo) {
        const reason = coverSupportFailure(spot.cell);
        if (reason) { bits.push(reason); break; }
      }
    }
    const noRef = spots.filter((s) => s.face !== null && !solidAt(bot, refCellOf(s.cell, s.face)));
    if (noRef.length > 0) {
      bits.push(`${noRef.length} 处贴不住(${noRef.slice(0, 3).map((s) => cellText(refCellOf(s.cell, s.face as BlockFace))).join('、')} 不是实心方块)`);
    }
    if (first.unloaded > 0) bits.push(`${first.unloaded} 格区块没加载`);
    const stations = stationNotes(bot, ctx, cells);
    report('trial', 0);
    return `试算${what}: ${bits.join(';')}。${stations.join('')}没动工${projectNote()}`;
  }
  if (skipped.size === cells.length) {
    report('blocked',0);
    throw new SkillBlocked(skippedNote, [], 'local', 'target-not-ready');
  }
  const eligible = skipped.size ? cells.filter(c=>!skipped.has(cellKeyOf(c))) : cells;
  // Even an already-matching target becomes part of the intended work. Dry runs above never promote it.
  if (!call.temporary) {
    for (const c of eligible) ctx.intended?.add(cellKeyOf(c));
    promoteTemporaryScaffold(bot, eligible.filter((c) => !clearFirstCells.has(cellKeyOf(c))));
  }
  if (first.todo.length === 0) {
    if (first.already === eligible.length) {
      if (skipped.size) ctx.partial?.(skippedNote);
      report('already_matched', 0);
      if (first.prior) return `${label}复查${progressNote(0)}${projectNote()}`;
      if (skipped.size) return `符合设计的 ${first.already} 格已有${label}，本次新增 0 格${projectNote()}`;
      return (one ? `${cellText(cells[0])} 本来就是${label}` : `${spanText}已经都是${label}了`) + `，本次新增 0 格${projectNote()}${lightHint()}`;
    }
    const bits = [`${first.already} 格已经是${label}`, `${first.occupied} 格被别的方块占着`];
    if (first.unloaded > 0) bits.push(`${first.unloaded} 格区块没加载`);
    const blockers = eligible
      .filter((c) => {
        const b = blockAtCell(bot, c);
        return !b || !matchesExistingTarget(c, b);
      })
      .slice(0, 3)
      .map((c) => occupantText(bot, c));
    const occupiedBrief = pistonConflict ? ';' + pistonConflict : blockers.length > 0 ? `;占格:${blockers.slice(0, 2).join('、')}` : '';
    // 标出回读时刻，便于区分稍后核验得到的新读数。
    report('blocked', 0);
    throw new SkillBlocked(
      `${first.prior ? `本段未放置${progressNote(0)}` : '一块都没放上'}:${spanText}没有一格空着(${bits.join(',')}${occupiedBrief};读于 ${ctx.clock?.(Date.now()) ?? new Date().toISOString().slice(11, 19)})${projectNote()}${lightHint()}`,
      one && first.occupied > 0 && !/^(?:minecraft:)?(?:torch|soul_torch|copper_torch)$/u.test(call.material)
        ? [...blockers, ...singlePlaceScene(bot, cells[0], call.material)] : blockers,
    );
  }
  if (stock() === 0) {
    if (first.prior) report('blocked', 0);
    throw new SkillBlocked(`包里没有${label}${first.prior ? progressNote(0) : ''}`, [], 'local', 'resource-unavailable');
  }

  // Only manual work with a pending, loaded placement. A shelter within
  // reach, urgent self-rescue, normal travel and a successful build run on.
  if (receipts && ctx.manualApproach && !first.unloaded) {
    const feet = bot.entity.position;
    const distance = first.todo.reduce((d, {cell}) =>
      Math.min(d, Math.hypot(feet.x-cell.x-0.5, feet.z-cell.z-0.5)), Infinity);
    const interruptions = ctx.manualApproach.begin(distance, first.todo.length, receipts.size, Date.now(), () =>
      Number.isFinite(distance) && bot.entity.onGround === true && !bodyInWater(bot) && !headInWater(bot)
      && ctx.inventorySynced?.() === true && inventoryReadConfirmed(bot)
      && !bot.currentWindow && !bot.inventory.selectedItem
      && ctx.attack?.ranged?.ready(bot) === false && !bestWeapon(bot));
    if (interruptions) {
      report('blocked', 0);
      throw new SkillBlocked(
        `反复接近工地受阻：空手受击撤退 ${interruptions} 次，未确认新增格，最近待放格仍距约 ${Math.round(distance)} 格。` +
        `${label}随身还有 ${stock()}，当前无可用近战或远程武器。${first.prior ? progressNote(0) : ''}` +
        '先补武器或弹药、换安全入口，或等危险解除再续原工程；不要反复走回原路。',
        [], 'local', 'route-obstructed');
    }
  }

  const total = first.todo.length;
  const remaining = new Map(first.todo.map((s) => [cellKeyOf(s.cell), s]));
  /** 放成了的那些格:贴的是哪一面 */
  const stuck = new Map<string, string>();
  const sentPlacements = new Set<string>();
  // 接近目标失败时尚未尝试目标放置，不能把空气回读写成服务端不认放置。
  const approachFailures = new Map<string, string>();
  const deferredPlacements = new Map<string, string>();
  /** 本次 build 已命中放置负缓存的格：跳过同单重复靠近与重复触发 place-miss-cached。 */
  const missCachedCells = new Set<string>();
  const triedTempBridges = new Set<string>();
  let tempBridgesPlaced = 0;
  const MAX_TEMP_BRIDGES = 4;
  const MAX_TEMP_BRIDGE_ATTEMPTS = 8;
  let placed = 0;
  /** 收不了工时的原因;空串 = 全放完了 */
  let halt = '';
  let haltCode: SkillBlocked['code'];
  // 非蓝图显式建造期间同样启用建筑模式寻路隔离：禁止寻路随手挖块，垫脚仅限专用泥土类。
  // 蓝图建造由 runBlueprintStep 统一持有租约（高层开专用泥土垫脚，低层纯步行）。
  const releaseStandaloneBuildPath = !options?.inBlueprint && !call.temporary
    ? enterBuildModePathGuard(bot, { allowScaffold: !options?.noPathScaffold })
    : undefined;
  try {
  while (remaining.size > 0) {
    checkAbort(ctx);
    const item = bot.inventory.items()
      .find((i) => matchMaterialName(bot.registry, call.material, i.name));
    if (!item) { halt = `${label}用完了`; haltCode = 'resource-unavailable'; break; }
    if (!(await ensureHolding(bot, call.material))) {
      halt = `${label}用完了`; haltCode = 'resource-unavailable'; break;
    }
    const materialName = bot.heldItem?.name ?? item.name;
    const floorDecoration = isFloorCover(materialName);
    const requiresGroundSupport = !options?.inBlueprint && isGroundedFacilityBlock(materialName);
    const me = bot.entity.position;
    let feet = feetOf(bot);
    // 边界:贴得住的那些格才放得上。指名了面就只认那一面的参照方块,没指名就看六个面里有没有实心的;
    // 非蓝图落地工作站/箱子都需要稳定支撑，即使指定了点击面。
    const groundUnsupported = new Map<string, string>();
    const frontier = [...remaining.values()]
      .filter((s) => {
        if (floorDecoration) {
          const reason = coverSupportFailure(s.cell);
          if (reason) {
            groundUnsupported.set(cellKeyOf(s.cell), reason);
            return false;
          }
        }
        if (requiresGroundSupport) {
          const reason = stationSupportFailure(s.cell);
          if (reason) {
            groundUnsupported.set(cellKeyOf(s.cell), reason);
            return false;
          }
          if (s.face === null) return true;
        }
        return orderedPlacementFaces(guidance, s.face ?? undefined, call.material)
          .some((face) => usableReferenceForMaterial(bot, s.cell, face, call.material) !== null);
      })
      // 自下而上,同层里近的先。按三维距离排会把几何层的顺序冲掉:同一柱先放上高处那格,
      // 低处那格就成了「贴着上面那格的下面吊着盖」,够不着的高处还要逼寻路垫脚
      // (0824 场 72 个跨层 build 段里 50 个先高后低)。
      .sort((a, b) => a.cell.y - b.cell.y
        || Math.hypot(a.cell.x + 0.5 - me.x, a.cell.z + 0.5 - me.z)
        - Math.hypot(b.cell.x + 0.5 - me.x, b.cell.z + 0.5 - me.z));
    if (frontier.length === 0) {
      if (groundUnsupported.size > 0) {
        for (const [k, reason] of groundUnsupported) deferredPlacements.set(k, reason);
        halt = [...groundUnsupported.values()].slice(0, floorDecoration ? 1 : 2).join('；');
        haltCode = floorDecoration ? 'target-not-ready' : 'placement-retry-cached';
        break;
      }
      // 蓝图斜坡屋顶/挑檐常见「与下层斜对角相邻、六邻全空」的悬空步：
      // 仅使用专用轻量可清理垫脚方块（泥土类或竹脚手架，绝不拿圆石/木板等建材当垫脚）在相邻空位搭 1 格临时参照桥，完工后自动回收。
      if (options?.inBlueprint && !call.temporary && !requiresGroundSupport && !floorDecoration
        && tempBridgesPlaced < MAX_TEMP_BRIDGES && triedTempBridges.size < MAX_TEMP_BRIDGE_ATTEMPTS) {
        const rawNames = scaffoldNames(ctx, bot);
        const dedicatedNames = rawNames
          ? [
            ...rawNames.filter((name) => isBuildModeDedicatedScaffold(name)),
            ...(!rawNames.includes('scaffolding') ? ['scaffolding'] : []),
          ]
          : null;
        const bridgeMat = dedicatedNames?.find((name) =>
          invCount(bot, (n) => matchMaterialName(bot.registry, name, n)) > 0
          && permitPlacement(ctx, name, true).ok) ?? null;
        if (bridgeMat) {
          const candMap = new Map<string, { cell: Cell; score: number }>();
          for (const s of remaining.values()) {
            const faces = guidance?.preferredFaces
              ? orderedPlacementFaces(guidance, s.face ?? undefined)
              : s.face !== null ? [s.face] : FACE_TRY_ORDER;
            for (const face of faces) {
              const cand = refCellOf(s.cell, face);
              const ck = cellKeyOf(cand);
              if (triedTempBridges.has(ck) || remaining.has(ck) || candMap.has(ck)
                  || ((options.independentUnit || options.restoring) && ctx.intended?.has(ck))) continue;
              const existing = blockAtCell(bot, cand);
              if (!existing || (!AIR_NAMES.has(existing.name) && !isReplaceableClutter(existing.name)) || LIQUIDS.has(existing.name)) continue;
              if (placeReferenceFace(bot, cand) === null) continue;
              const intendedPenalty = ctx.intended?.has(ck) ? 100 : 0;
              const abovePenalty = cand.y > s.cell.y ? 20 : 0;
              const supportBonus = usableReference(bot, cand, 'up') ? 0 : 8;
              const dist = Math.hypot(cand.x + 0.5 - me.x, cand.z + 0.5 - me.z);
              candMap.set(ck, { cell: cand, score: intendedPenalty + abovePenalty + supportBonus + dist * 0.1 });
            }
          }
          const candidates = [...candMap.values()].sort((a, b) => a.score - b.score);
          let bridged = false;
          for (const { cell: bridgeCell } of candidates) {
            if (triedTempBridges.size >= MAX_TEMP_BRIDGE_ATTEMPTS) break;
            triedTempBridges.add(cellKeyOf(bridgeCell));
            try {
              await skillBuild(bot, {
                skill: 'build',
                material: bridgeMat,
                anchors: [[bridgeCell.x, bridgeCell.y, bridgeCell.z]],
                temporary: true,
              }, {
                ...ctx,
                progress: undefined,
                partial: undefined,
                recordObservation: undefined,
                blueprintPlacement: undefined,
              }, new PlacementApproaches());
              if (solidAt(bot, bridgeCell)) {
                tempBridgesPlaced++;
                bridged = true;
                break;
              }
            } catch (err) {
              if (err instanceof Aborted) throw err;
            }
          }
          if (bridged) continue;
        }
      }
      // 六个面都贴不住时,还得说出占着那一格的是自己的脑袋——不然读起来像世界的问题
      const head = [...remaining.values()]
        .every((s) => s.cell.x === feet.x && s.cell.z === feet.z && s.cell.y === feet.y + 1);
      // 参照过滤属于本机条件，不把未发包说成服务端拒绝。
      const soilRef = [...remaining.values()]
        .flatMap((s) => NEIGHBORS6.map(([dx, dy, dz]) =>
          blockAtCell(bot, { x: s.cell.x + dx, y: s.cell.y + dy, z: s.cell.z + dz })))
        .find((b) => b !== null && NO_PLACE_REFERENCE.has(b.name));
      halt = head
        ? `剩下的那一格 ${cellText({ x: feet.x, y: feet.y + 1, z: feet.z })} 顶在我脑袋上,` +
          '而且六个面都没有能贴着放的实心方块'
        : soilRef
          ? `剩下的 ${remaining.size} 格贴不住:挨着的是${zhName(soilRef.name)},` +
            '本机未选到可用参照面,未发包;该读数不证明服务端拒绝或保护'
          : guidance?.preferredFaces
            ? `剩下的 ${remaining.size} 格缺少能形成目标状态 ${call.state} 的参照面,未发包`
            : faceGiven
            ? `剩下的 ${remaining.size} 格,指名的那一面不是实心方块,贴不住`
            : `剩下的 ${remaining.size} 格六个面都没有能贴着放的实心方块`;
      break;
    }
    let progressed = false;
    let headOnly = 0;
    for (const s of frontier) {
      checkAbort(ctx);
      const c = s.cell;
      assertProject(c);
      const key = cellKeyOf(c);
      if (missCachedCells.has(key)) continue;
      let unsealedCap: { cell: Cell; material: string; state?: string } | null = null;
      try {
        if (!floorDecoration && !options?.restoring && !call.temporary && isSealedCavity(bot, c)) {
          // 封闭空腔高度最多 2 格（isSealedCavity 允许 cur.y < cell.y + 2），真正封顶块可能在 y+1 或 y+2，
          // 若正上方受阻也可尝试临时拆开一块外侧紧邻的蓝图实心墙块，补填完立即复原。
          // The top plug may itself be roofed. An open two-high side corridor
          // exposes the same plug without taking down the roof. Consider that
          // plug once, still requiring recorded ownership, sight and restoration.
          const top = { x: c.x, y: c.y + 1, z: c.z };
          const roof = { x: c.x, y: c.y + 2, z: c.z };
          const exposedSide = () => {
            if (blockAtCell(bot, roof)?.boundingBox !== 'block') return;
            for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
              const side = { x: top.x + dx, y: top.y, z: top.z + dz };
              const foot = blockAtCell(bot, side);
              const head = blockAtCell(bot, { ...side, y: side.y + 1 });
              if (foot && head && AIR_NAMES.has(foot.name) && AIR_NAMES.has(head.name)) return side;
            }
          };
          const unsealCandidates: Array<{ capCell: Cell; outsideCell: Cell }> = [
            { capCell: top, outsideCell: exposedSide() ?? roof },
            { capCell: { x: c.x, y: c.y + 2, z: c.z }, outsideCell: { x: c.x, y: c.y + 3, z: c.z } },
            ...([[1, 0], [-1, 0], [0, 1], [0, -1]] as const).map(([dx, dz]) => ({
              capCell: { x: c.x + dx, y: c.y, z: c.z + dz },
              outsideCell: { x: c.x + dx * 2, y: c.y, z: c.z + dz * 2 },
            })),
            ...([[1, 0], [-1, 0], [0, 1], [0, -1]] as const).map(([dx, dz]) => ({
              capCell: { x: c.x + dx, y: c.y + 1, z: c.z + dz },
              outsideCell: { x: c.x + dx * 2, y: c.y + 1, z: c.z + dz * 2 },
            })),
          ];
          const canUnsealBlock = (capCell: Cell, outsideCell: Cell): { cap: NonNullable<ReturnType<Bot['blockAt']>>; capClean: string } | null => {
            if (capCell.x === c.x && capCell.z === c.z && capCell.y === c.y + 2) {
              const mid = blockAtCell(bot, { x: c.x, y: c.y + 1, z: c.z });
              if (!mid || mid.boundingBox === 'block') return null;
            }
            if (capCell.y === c.y + 1 && (capCell.x !== c.x || capCell.z !== c.z)) {
              const mid = blockAtCell(bot, { x: c.x, y: c.y + 1, z: c.z });
              if (!mid || mid.boundingBox === 'block') return null;
            }
            const cap = blockAtCell(bot, capCell);
            const outside = blockAtCell(bot, outsideCell);
            if (!cap || cap.boundingBox !== 'block') return null;
            if (!outside || outside.boundingBox === 'block' || LIQUIDS.has(outside.name)) return null;
            const capClean = cap.name.replace(/^minecraft:/u, '');
            // Intended includes every design cell, even pre-existing buildings.
            // Only open a simple, recorded cap from this project and actual world.
            const owned = ctx.works?.at?.(dimensionOf(bot),capCell.x,capCell.y,capCell.z);
            const world = readWorldIdentity(bot).key;
            const capIsBlueprintOwned = options?.inBlueprint && options.site && world && owned?.world===world
              && owned.kind==='blueprint' && owned.site===options.site && owned.block===capClean
              && ctx.intended?.has(cellKeyOf(capCell));
            if (!capIsBlueprintOwned || !/^(?:cobblestone|cobbled_deepslate|stone|stone_bricks|bricks|dirt|andesite|diorite|granite|tuff|\w+_planks)$/u.test(capClean)) return null;
            for (const [dx,dy,dz] of NEIGHBORS6) {
              const neighbor = blockAtCell(bot,{x:capCell.x+dx,y:capCell.y+dy,z:capCell.z+dz});
              if (!neighbor || neighbor.isWaterlogged || LIQUIDS.has(neighbor.name)
                || /(?:torch|ladder|button|sign|lever|rail|sand|gravel|concrete_powder|anvil|carpet)$/u.test(neighbor.name)) return null;
            }
            const hasCapRestoreStock = capClean.length > 0 && (
              matchMaterialName(bot.registry, call.material, capClean)
                ? stock() >= 2
                : invCount(bot, (n) => matchMaterialName(bot.registry, capClean, n)) >= 1
            );
            if (!hasCapRestoreStock) return null;
            if (isStorageBlock(cap.name) || isSpawnAnchorBlock(cap.name)) return null;
            if (breakPermissionNote(bot, cap) !== null) return null;
            if (!hasUsableHarvestToolForBlock(bot, cap) || typeof bot.dig !== 'function') return null;
            return { cap, capClean };
          };
          for (const cand of unsealCandidates) {
            const picked = canUnsealBlock(cand.capCell, cand.outsideCell);
            if (!picked) continue;
            const { cap, capClean } = picked;
            const rawCapState = worldStateAt(bot, cand.capCell);
            const capState = rawCapState && rawCapState.includes('[') ? rawCapState : undefined;
            let capNow: ReturnType<Bot['blockAt']> = cap;
            const needsDigApproach = typeof bot.canDigBlock === 'function'
              && (!bot.canDigBlock(capNow) || !interactionBlockVisible(bot, capNow.position));
            if (needsDigApproach && (bot as { pathfinder?: unknown }).pathfinder) {
              try {
                await gotoGoalOnce(bot, new GoalVisibleDigReach(bot, cand.capCell), ctx, 12_000);
              } catch (err) {
                if (err instanceof Aborted) throw err;
              }
              capNow = blockAtCell(bot, cand.capCell);
            }
            checkAbort(ctx);
            if (!stillInScope()) throw new SkillBlocked('开口前工地变化', [], 'local', 'execution-context-changed');
            if (capNow && capNow.name===cap.name && capNow.stateId===cap.stateId && capNow.boundingBox === 'block'
              && (typeof bot.canDigBlock !== 'function' || bot.canDigBlock(capNow))) {
              try {
                await equipToolFor(bot, capNow, { ...ctx, clearing: true });
                checkAbort(ctx);
                if (!stillInScope()) throw new SkillBlocked('开口前工地变化', [], 'local', 'execution-context-changed');
                const latest=canUnsealBlock(cand.capCell,cand.outsideCell)?.cap;
                if (!latest || cap.name!==latest.name || cap.stateId!==latest.stateId || !interactionBlockVisible(bot,latest.position)) continue;
              } catch (err) {
                if (err instanceof Aborted || !stillInScope()) throw err;
                continue;
              }
              // A lost acknowledgement can follow a successful dig. Inspect
              // that same cap and never use a second opening for this attempt.
              try {
                await digBlock(bot, capNow, {...ctx, aborted:()=>ctx.aborted() || !stillInScope()});
              } catch (err) {
                if (err instanceof Aborted || !stillInScope()) throw err;
              }
              verifyPlacementScope();
              const afterDig=blockAtCell(bot,cand.capCell);
              if (!afterDig) throw new SkillBlocked(cellText(cand.capCell)+' 开口结果未知，需重新核验');
              if (AIR_NAMES.has(afterDig.name)) {
                unsealedCap = { cell: cand.capCell, material: capClean, state: capState };
                ctx.works?.forget(dimensionOf(bot), cand.capCell.x, cand.capCell.y, cand.capCell.z);
              }
              break;
            }
          }
          if (isSealedCavity(bot, c)) {
            const cap1Cell: Cell = { x: c.x, y: c.y + 1, z: c.z };
            const cap2Cell: Cell = { x: c.x, y: c.y + 2, z: c.z };
            const cap1 = blockAtCell(bot, cap1Cell);
            const cap2 = blockAtCell(bot, cap2Cell);
            const realCapCell = cap1 && cap1.boundingBox === 'block' ? cap1Cell : cap2Cell;
            const realCap = cap1 && cap1.boundingBox === 'block' ? cap1 : cap2;
            const capDesc = realCap ? `（上方封口 ${cellText(realCapCell)} 为${zhName(realCap.name)}）` : '';
            approachFailures.set(key, `${cellText(c)} 已被周围实心方块完全封死在封闭空腔内${capDesc}，不可隔墙放置；仅在确认是自建封口且另备复原材料后再补，先做其他单元`);
            missCachedCells.add(key);
            continue;
          }
        }
        const clickFace = s.face ?? (requiresGroundSupport ? 'up' : undefined);
        const approach = async (occluded = false) => {
          const release = verticalAccess ? walkOnlyPath(bot) : undefined;
          try {
            return await approaches.approach(bot, { ...s, face: clickFace ?? null, inBlueprint: options?.inBlueprint === true }, ctx, reason => {
              const curFeet = feetOf(bot);
              const curPos = bot.entity.position;
              const distNow = Math.hypot(c.x + 0.5 - curPos.x, c.y - curPos.y, c.z + 0.5 - curPos.z);
              let occluderHint = '';
              if (distNow <= PLACE_REACH + 1.5 && typeof bot.blockAt === 'function') {
                let blocker = firstBlockingBlock(bot, c, true);
                if (!blocker || (blocker.cell.x === c.x && blocker.cell.y === c.y && blocker.cell.z === c.z)) {
                  blocker = null;
                  for (const [dx, dy, dz] of NEIGHBORS6) {
                    const refCell = { x: c.x + dx, y: c.y + dy, z: c.z + dz };
                    const refBlock = blockAtCell(bot, refCell);
                    if (!refBlock || refBlock.boundingBox !== 'block') continue;
                    const hit = firstBlockingBlock(bot, refCell, true);
                    if (hit && !(hit.cell.x === c.x && hit.cell.y === c.y && hit.cell.z === c.z)
                      && !(hit.cell.x === refCell.x && hit.cell.y === refCell.y && hit.cell.z === refCell.z)) {
                      blocker = hit;
                      break;
                    }
                  }
                }
                if (blocker) {
                  occluderHint = `；当前距目标 ${distNow.toFixed(1)} 格但视线/参照面被 ${cellText(blocker.cell)} 的${zhName(blocker.name)}挡住（如为树叶/藤蔓/杂物可先 excavate 清理该挡路格，或换站位绕开）`;
                }
              }
              approachFailures.set(key, `${cellText(c)} 接近阶段受阻，尚未发出对该目标的放置：${reason};` +
                `接近结束时脚格 ${cellText(curFeet)}，目标方块比脚格高 ${c.y - curFeet.y} 格${occluderHint}`);
            }, occluded ? call.material : undefined);
          } finally { release?.(); }
        };
        if (occupiedByMe(bot, c)) {
          // 脚或头占据落点时，距离近仍须重新落位，避免身体阻挡放置。
          await approach();
          feet = feetOf(bot);
        }
        if (occupiedByMe(bot, c)) {
          if (c.y === feet.y + 1) { headOnly++; continue; }
          if (permitsJumpPlacement && !requiresGroundSupport && !floorDecoration && (s.face === null || s.face === 'up')) {
            // 挪不开的脚下格才跳起来垫;贴的永远是脚下那一块的上面,指名了别的面时这条路不适用
            if (!(await ensureHolding(bot, call.material))) { halt = `${label}用完了`; haltCode = 'resource-unavailable'; break; }
            const permit = permitPlacement(ctx, bot.heldItem?.name ?? item.name, false, c);
            if (!permit.ok) { halt = permit.reason; haltCode = 'resource-unavailable'; break; }
            let landed = false;
            try {
              landed = await jumpPlaceBelow(bot, ctx, call.material, () => sentPlacements.add(key),
                () => {
                  verifyPlacementScope();
                  if (guard) assertProject(c, bot.heldItem?.name ?? item.name);
                });
              if (landed && receipts && stillInScope()) receipts.add(key);
            } finally {
              await permit.finish(landed);
            }
            verifyPlacementScope();
            if (landed) {
              if (!call.temporary && ctx.works) {
                const placedBlock = blockAtCell(bot, c)?.name ?? call.material.replace(/^minecraft:/u, '');
                ctx.works.note(dimensionOf(bot), c.x, c.y, c.z, {
                  kind: options?.site ? 'blueprint' : 'built',
                  block: placedBlock,
                  site: options?.site ?? null,
                  world: readWorldIdentity(bot).key,
                });
              }
              remaining.delete(key);
              approaches.notePlaced();
              stuck.set(key, faceText(refCellOf(c, 'up'), 'up'));
              progressed = true;
              break;
            }
            continue;
          }
        }
        // 待自动清障的占格（旧脚手架、confirm:true 替换格，或开工前后新长入的藤蔓/草丛等可替换杂物）须先挖空再测
        // 参照面可见性，否则目标格本身会挡住视线，或藤蔓选框会干扰火把/脚手架放置。
        const liveCellBeforeClear = blockAtCell(bot, c);
        if (liveCellBeforeClear && isReplaceableClutter(liveCellBeforeClear.name) && !matchesExistingTarget(c, liveCellBeforeClear)) {
          clearFirstCells.add(key);
        }
        if (clearFirstCells.has(key)) {
          let existing = blockAtCell(bot, c);
          // 细长/超高方块（如圆石墙 1.5 格碰撞箱）中心外扩射线容易自相交，补充真实碰撞盒点击视线。
          const canSeeExisting = (cell: Cell) => interactionBlockVisible(bot, cell);
          if (existing && !AIR_NAMES.has(existing.name) && !matchesExistingTarget(c, existing)
            && typeof bot.dig === 'function') {
            const canDigNow = () => (typeof bot.canDigBlock === 'function' ? bot.canDigBlock(existing!) : true);
            if (!canDigNow() || !canSeeExisting(c)) {
              try {
                await gotoGoal(bot, new GoalVisibleDigReach(bot, c), ctx, 8_000);
              } catch (err) {
                if (err instanceof Aborted) throw err;
              }
              existing = blockAtCell(bot, c);
            }
            if (existing && !AIR_NAMES.has(existing.name) && !matchesExistingTarget(c, existing)) {
              const visibleNow = canSeeExisting(c);
              const clearableNow = isReplaceableClutter(existing.name)
                || (!call.temporary && isAutoClearableBuildCell(bot, ctx, c, existing, options));
              if (!clearableNow || !canDigNow() || !visibleNow) {
                const blocker = !visibleNow ? firstBlockingBlock(bot, c, true) : null;
                const blockHint = blocker
                  ? `；视线被 ${cellText(blocker.cell)} 的${zhName(blocker.name)}挡住（先绕到可见面或清理遮挡）`
                  : !visibleNow ? '；当前站位视线被遮挡或距离超出挖掘手长，需走近可见面' : '';
                approachFailures.set(key, `${cellText(c)} 自动清障未就绪:${occupantOf(bot, c)}${blockHint}`);
                continue;
              }
              try {
                await equipToolFor(bot, existing, { ...ctx, clearing: true });
                const expected = existing;
                await digWithTemporaryScaffoldGuard(bot, expected, ctx, () => {
                  if (!stillInScope()) return '当前世界或连接已变化';
                  if (guard && !guard.current()) return '施工期间工程绑定已变化';
                  const unsupported = floorDecoration && coverSupportFailure(c);
                  if (unsupported) return unsupported;
                  const actual = blockAtCell(bot, c);
                  const actualClearable = actual != null && (isReplaceableClutter(actual.name)
                    || (!call.temporary && isAutoClearableBuildCell(bot, ctx, c, actual, options)));
                  if (!actual || actual.name !== expected.name || actual.stateId !== expected.stateId
                    || !actualClearable) return '占格方块身份或清理权限已变化';
                  return null;
                });
              } catch (err) {
                if (err instanceof Aborted || !stillInScope()) throw err;
                approachFailures.set(key, `${cellText(c)} 自动清障失败:${(err as Error).message}`);
                continue;
              }
              if (!stillInScope()) throw new SkillBlocked('自动清障期间世界或连接已变化');
              forgetPersistedTemporaryScaffolds(bot, [c], ctx.scaffolds);
              ctx.works?.forget(dimensionOf(bot), c.x, c.y, c.z);
            }
          }
          clearFirstCells.delete(key);
        }
        const p = bot.entity.position;
        const hasVisibleFace = orderedPlacementFaces(guidance, clickFace, call.material)
          .some((f) => usableVisibleReference(bot, c, f, 4.6, call.material) !== null);
        const hasWorldBlocks = Boolean(bot.world && typeof (bot.world as { getBlock?: unknown }).getBlock === 'function');
        const needsVisibleApproach = !hasVisibleFace
          && (hasWorldBlocks || (bot as { _cortiPlaceGuarded?: boolean })._cortiPlaceGuarded === true);
        if ((Math.hypot(c.x + 0.5 - p.x, c.y - p.y, c.z + 0.5 - p.z) > PLACE_REACH || needsVisibleApproach)
          && !(await approach(needsVisibleApproach))) continue;
        // 对占身位的材料，中心格外的碰撞箱擦边也须避开；gotoPlaceable 只保证可及距离。
        if (materialCollides(bot, call.material) && hitboxBlocks(bot, c)
          && !(await stepOffCell(bot, ctx, c))) {
          approachFailures.set(key, `${cellText(c)} 未能避开自身碰撞箱，尚未发出对该目标的放置`);
          continue;
        }
        // 放置实心方块前防自封（含蓝图施工）：若放上这一格会把人物封死在封闭坑/室内，先暂缓该格，避免把自己封在里面。
        const checkExit = () => materialCollides(bot, call.material)
          && !/_(?:door|fence_gate|trapdoor)$/.test(call.material) ? placementExitRisk(bot, c) : null;
        const risk = checkExit();
        if (risk) {
          approachFailures.set(key, `${cellText(c)} 放上${label}${risk}`);
          continue;
        }
        if (!(await ensureHolding(bot, call.material))) { halt = `${label}用完了`; haltCode = 'resource-unavailable'; break; }
        const permit = permitPlacement(ctx, bot.heldItem?.name ?? item.name, false, c);
        if (!permit.ok) { halt = permit.reason; haltCode = 'resource-unavailable'; break; }
        approachFailures.delete(key);
        let landed: BlockFace | null = null;
        const temporaryProof = call.temporary ? prepareTemporaryScaffoldPlacement(bot, blockAtCell(bot, c)) : null;
        try {
          deferredPlacements.delete(key);
          landed = await placeIntoCell(bot, c, call.material, ctx, clickFace,
            error => { deferredPlacements.set(key, error.message); missCachedCells.add(key); },
            () => sentPlacements.add(key), call.state,
            () => {
              verifyPlacementScope();
              const newRisk = checkExit();
              if (newRisk) throw new SkillBlocked(newRisk, [], 'local', 'target-not-ready');
              const unsupported = floorDecoration && coverSupportFailure(c);
              if (unsupported) throw new SkillBlocked(unsupported, [], 'local', 'target-not-ready');
              if (options?.inBlueprint) return;
              assertProject(c, bot.heldItem?.name ?? item.name);
              if (isGroundedFacilityBlock(bot.heldItem?.name ?? item.name)) {
                const reason = stationSupportFailure(c);
                if (reason) throw new SkillBlocked(reason);
              }
            });
          // A sent click can be confirmed after suspension. Remember only the scoped readback;
          // cancellation still blocks every subsequent action, and resume checks the live cell again.
          if (landed && receipts && stillInScope() && !pistonState) receipts.add(key);
          const actual = landed && temporaryProof ? blockAtCell(bot, c) : null;
          if (actual) recordTemporaryScaffold(bot, temporaryProof, actual);
        } finally {
          closeTemporaryScaffoldPlacement(temporaryProof);
          await permit.finish(landed !== null);
        }
        verifyPlacementScope();
        if (landed) {
          if (!call.temporary && ctx.works) {
            const placedBlock = blockAtCell(bot, c)?.name ?? call.material.replace(/^minecraft:/u, '');
            ctx.works.note(dimensionOf(bot), c.x, c.y, c.z, {
              kind: options?.site ? 'blueprint' : 'built',
              block: placedBlock,
              site: options?.site ?? null,
              world: readWorldIdentity(bot).key,
            });
          }
          // Material consumption and ownership still happened on a wrong-facing
          // click. Never replay that packet or count it as a matching output.
          if (pistonState) {
            const actual = worldStateAt(bot, c);
            if (!actual || !placementGeometryMatches(pistonState, actual)) {
              haltCode = 'target-not-ready';
              halt = `${cellText(c)} 放置后回读 ${actual ?? '未知'}，要求 ${pistonState}。未确认正确朝向，已停止，先断电核对伸向，勿重复放置`;
              break;
            }
            receipts?.add(key);
          }
          deferredPlacements.delete(key);
          remaining.delete(key);
          approaches.notePlaced();
          stuck.set(key, faceText(refCellOf(c, landed), landed));
          progressed = true;
          break;
        }
      } finally {
        // A failed click or approach must not strand the opening. Never send
        // recovery packets after cancellation, in another world or into a new occupant.
        if (unsealedCap && stillInScope() && !ctx.aborted()) {
          const {cell,material,state} = unsealedCap;
          const current = blockAtCell(bot,cell);
          if (current && AIR_NAMES.has(current.name)) {
            await skillBuild(bot, {skill:'build', material, anchors:[[cell.x,cell.y,cell.z]],
              ...(state ? {state} : {})}, {...ctx,progress:undefined,partial:undefined},
              new PlacementApproaches(), {inBlueprint:true,site:options?.site,restoring:true});
          }
          if (stillInScope() && blockAtCell(bot,cell)?.name!==material)
            throw new SkillBlocked(cellText(cell)+' 封口复原未确认，保留现场并复测');
        }
      }
    }
    if (halt) break;
    if (progressed) {
      placed++;
      if (possibleBed && placed === 1) {
        const foot = first.todo.find(s => stuck.has(cellKeyOf(s.cell)))?.cell;
        if (foot) {
          const pair = () => readBedPair(bot, foot, call.material);
          let read = pair();
          // Neighbor block changes can arrive in the following server tick.
          for (let i = 0; read && !read.paired && i < 2; i++) {
            await sleep(60);
            verifyPlacementScope();
            read = pair();
          }
          if (read?.paired) {
            const headKey = cellKeyOf(read.head);
            if (remaining.delete(headKey)) {
              stuck.set(headKey, '床头随床尾同步');
              receipts?.add(headKey);
              placed++;
              bedNote = '一张床的床头和床尾均已核实';
            } else {
              bedNote = `已核实一张床，床头在目标外 ${cellText(read.head)}`;
            }
          } else {
            bedNote = '床头未核实，先复查两格朝向，勿据此补做第二张床';
            if (!read || remaining.has(cellKeyOf(read.head))) halt = bedNote;
          }
        }
      }
      ctx.progress?.(placed, total);
      if (halt) break;
      if (remaining.size > 0) {
        await ctx.checkpoint?.(() => settleOnGround(bot, ctx, 1_500));
      }
    } else if (headOnly > 0 && headOnly === frontier.length) {
      halt = `剩 ${remaining.size} 格仍由我身体占着，尚未发出目标放置`;
      break;
    } else {
      // 点名占位的是谁:"剩 N 格放不上"读不出下一步该拆什么
      const deferred = frontier.filter(s => deferredPlacements.has(cellKeyOf(s.cell)));
      const pendingSent = frontier.some(s => sentPlacements.has(cellKeyOf(s.cell)));
      const details = frontier.slice(0, 3).map(s => {
        const key = cellKeyOf(s.cell);
        const state = placementReadback(bot, s.cell);
        if (sentPlacements.has(key)) {
          let scaffoldHint = '';
          if (call.material === 'redstone' && AIR_NAMES.has(blockAtCell(bot,s.cell)?.name ?? '')) {
            const below=blockAtCell(bot,{...s.cell,y:s.cell.y-1});
            scaffoldHint='（红石粉落地为 redstone_wire。核对下方支撑的完整顶面和点击视线，不要重复点同一面或拆已有线路）';
            if (below && AIR_NAMES.has(below.name)) scaffoldHint='（下方空气，红石粉不能悬空。仅在获准区域选已有完整顶面）';
          }
          if (call.material.replace(/^minecraft:/u, '') === 'scaffolding') {
            const belowB = blockAtCell(bot, { x: s.cell.x, y: s.cell.y - 1, z: s.cell.z });
            const hasHorizScaffold = ([[1, 0], [-1, 0], [0, 1], [0, -1]] as const)
              .some(([dx, dz]) => blockAtCell(bot, { x: s.cell.x + dx, y: s.cell.y, z: s.cell.z + dz })?.name === 'scaffolding');
            if (belowB && belowB.boundingBox !== 'block' && !hasHorizScaffold) {
              scaffoldHint = '（竹脚手架下方悬空且水平邻格无脚手架时无法贴普通方块侧面，须从实心地面向上叠放或紧贴已有脚手架外延≤6格）';
            }
          }
          return `${state}，已发送放置，结果未确认${scaffoldHint}`;
        }
        return deferredPlacements.get(key) ?? approachFailures.get(key) ?? `${state}，未观察到目标放置发包`;
      }).join('、');
      const dryStallSummary = approaches.exhausted
        ? '（已连续多次接近施工格寻路停滞，跳过剩余远距尝试以免空等；若在高层请先确认泥土/竹脚手架余量或改换站位）'
        : '';
      halt = (deferred.length === frontier.length && !pendingSent
        ? `剩 ${remaining.size} 格本机暂缓重复放置:${deferred.slice(0, 3).map(s => deferredPlacements.get(cellKeyOf(s.cell))).join('、')}`
        : `剩 ${remaining.size} 格${pendingSent ? '未确认放置成功' : '未观察到目标放置发包'}:${details}`) + dryStallSummary;
      if (deferred.length === frontier.length && !pendingSent) haltCode = 'placement-retry-cached';
      break;
    }
  }
  } finally {
    releaseStandaloneBuildPath?.();
  }
  /** 逐处回报:一处贴不住不牵连别处 */
  const spotLine = (s: BuildSpot): string => {
    const key = cellKeyOf(s.cell);
    const ok = stuck.get(key);
    if (ok) return `${cellText(s.cell)} ${ok}放上了`;
    const settled = first.settled.get(key);
    if (settled) return `${cellText(s.cell)} ${settled}`;
    const deferred = deferredPlacements.get(key);
    if (deferred) return deferred;
    if (s.face !== null && !solidAt(bot, refCellOf(s.cell, s.face))) {
      const ref = refCellOf(s.cell, s.face);
      const b = blockAtCell(bot, ref);
      return `${cellText(s.cell)} 贴不住:${cellText(ref)} 是${b ? zhName(b.name) : '没加载的区块'},不是实心方块`;
    }
    const approachFailure = approachFailures.get(key);
    if (!sentPlacements.has(key) && approachFailure) return approachFailure;
    if (!sentPlacements.has(key)) return `${cellText(s.cell)} 未观察到目标放置发包:${halt}`;
    return `${cellText(s.cell)} ${s.face ? `${FACE_ZH[s.face]}面` : '可用参照面'}已发送放置，结果未确认:` +
      occupantOf(bot, s.cell);
  };
  const notes: string[] = [];
  if (bedNote) notes.push(bedNote);
  if (pistonState && placed > 0) notes.push('已核对 '+pistonState);
  if (pistonConflict) notes.push(pistonConflict);
  if (call.temporary) notes.push('临时支撑：只登记本次有放置证据的实心方块；用完移到稳定地面后 cleanup，已有方块不接管');
  if (first.already > 0 && !first.prior) notes.push(`${first.already} 格本来就是${label},跳过`);
  if (first.occupied > 0) notes.push(`${first.occupied} 格被别的方块占着,跳过`);
  if (first.unloaded > 0) notes.push(`${first.unloaded} 格区块没加载`);
  const frame = portalFrameTally(bot, call.material, [...stuck.keys()]);
  if (frame) notes.push(frame);
  const pillar = placed > 0 ? pillarStandNote(bot, cells) : null;
  if (pillar) notes.push(pillar);
  const enclosed = placed > 0 ? describeSelfEnclosure(bot) : null;
  if (enclosed) notes.push(enclosed);
  const where = `。现在人在 ${cellText(feetOf(bot))}`;
  const tail = `${notes.length > 0 ? `;${notes.join(';')}` : ''}${where}${projectNote()}`;
  // 一处一处下的单,一处一处回报:一处贴不住不牵连另外几处
  const spotLines = shape === undefined ? spots.map(spotLine) : [];
  if (halt && placed === 0) {
    report('blocked', sentPlacements.size ? undefined : 0);
    // 床/门这类占两格的:她从快照里看不到"哪儿有连续两格空位",把附近够用的位置报出来
    const fp = footprintOf(bot, call.material);
    const scene = fp === 'single' ? [] : footprintScene(bot, first.todo[0].cell, call.material, fp);
    const stopped = first.prior ? `本段未确认新放置${progressNote(0)}`
      : pistonState && sentPlacements.size ? '未确认按要求放好' : '一块都没放上';
    throw new SkillBlocked(`${stopped}:${halt}${tail}`, [...spotLines, ...scene],
      haltCode === 'resource-unavailable' || haltCode === 'placement-retry-cached' || sentPlacements.size === 0
        ? 'local' : 'server', haltCode);
  }
  // Read the final balance after placement. Matching cells, failed sends,
  // concurrent pickups and creative mode can all invalidate subtraction.
  const balance = inventoryReadConfirmed(bot) && !bot.currentWindow && !bot.inventory.selectedItem
    ? `包里还有 ${stock()} 个` : '余量待背包同步';
  const progress = progressNote(placed);
  // 缺口以 remaining 中计划放置但未完成的格计；原已存在的目标方块不计缺口。
  const gap = [...remaining.values()].map((s) => cellText(s.cell));
  // Occupied and unloaded cells never entered the placement queue, so an
  // empty queue alone cannot certify completion of a mixed request.
  if (gap.length || skipped.size || first.occupied || first.unloaded) {
    // The event projector can deliver just this note, without the raw result.
    // Keep measured additions separate from pre-existing cells in both views.
    ctx.partial?.([
      `${label}${progress}，${balance}`,
      haltCode === 'target-not-ready' ? halt : '',
      gap.length && bedNote ? `${bedNote}，目标格 ${gap[0]} 仍未确认` :
      gap.length ? `${label}还差 ${gap.length} 处没放上(${gap.slice(0, 6).join('、')}${gap.length > 6 ? '…' : ''})` : '',
      pistonConflict ?? (first.occupied ? `${first.occupied} 格占格或状态不符` : ''),
      first.unloaded ? `${first.unloaded} 格未加载` : '',
      skippedNote,
    ].filter(Boolean).join('；'));
  }
  report('placed', placed);
  if (listed) return `${first.prior ? '续建' : `放上了 ${placed}/${cells.length} 处`}${progress};${label}${balance};${spotLines.join(';')}${tail}`;
  const along = shape ? `沿${SHAPE_ZH[shape]}` : '';
  if (halt) return `${one ? '' : along}放了 ${placed}/${total} 块${label}${one ? '' : progress},停在:${halt};${balance}${tail}`;
  if (!one && unconfirmed(placed)) return `${along}放了 ${placed} 块${label}${progress};${balance}${tail}`;
  const how = stuck.get(cellKeyOf(cells[0]));
  return one
    ? `${cellText(cells[0])} 放下了${label}${how ? `,${how}` : ''};${balance}${tail}`
    : `${along}放好了 ${total} 块${label}${first.already ? progress : ''};${balance}${tail}`;
}

/**
 * 单列柱完成后报告当前所站列；已在目标列则返回 null。
 * build 可从旁边的临时支撑柱放置，不保证站上目标柱；攀上目标柱使用 tunnel 的塔形态。
 */
export function pillarStandNote(bot: Bot, cells: readonly Cell[]): string | null {
  const [c0] = cells;
  if (cells.length < 2 || !cells.every((c) => c.x === c0.x && c.z === c0.z)) return null;
  const feet = feetOf(bot);
  if (feet.x === c0.x && feet.z === c0.z) return null;
  return `这一根立在 (${c0.x}, ${c0.z}) 那一列,人不在它上面(横着差 ` +
    `${Math.round(Math.hypot(feet.x - c0.x, feet.z - c0.z))} 格),中间是空的;` +
    '要站上自己搭的那一根,用 tunnel 的塔(at 放正上方、不带 spiral)';
}

/** 门框材料集合；放置回执须区分黑曜石与哭泣的黑曜石。 */
export const PORTAL_FRAME_MATERIALS = new Set(['obsidian', 'crying_obsidian']);

/**
 * 门框那一批放完之后的机械核对:逐格回读真名,报「实际是:黑曜石×N」。
 * 走 registry 的精确名比对,不经 matchMaterialName —— 这一句的价值全在它不模糊。
 */
export function portalFrameTally(bot: Bot, material: string, placedKeys: readonly string[]): string | null {
  if (!PORTAL_FRAME_MATERIALS.has(material) || placedKeys.length === 0) return null;
  const tally = new Map<string, number>();
  for (const key of placedKeys) {
    const [x, y, z] = key.split(',').map(Number);
    const b = blockAtCell(bot, { x, y, z });
    const name = b?.name ?? '(读不到)';
    tally.set(name, (tally.get(name) ?? 0) + 1);
  }
  const bits = [...tally].map(([name, n]) => `${name === '(读不到)' ? name : zhName(name)}×${n}`);
  return `门框材料实际是:${bits.join('、')}`;
}

// ── 蓝图施工 ──────────────────────────────────────────────────────────────────

/** 回读一次最多读几格;超了就读前面这些,回执如实说读了多少 */
export const BLUEPRINT_READBACK_CAP = 4096;
/** dryRun 的逐层字符图最多打几行(含图例);再多她读不完,也是常驻上下文开销 */
export const BLUEPRINT_MAP_ROWS = 40;
/** 连着这么多步没推进就提前收工:再往下多半是同一处障碍,空转的每一步都是钱 */
export const BLUEPRINT_FAIL_STREAK = 5;
const blueprintRetries = new BlueprintRetryBook();
/** 清场受阻时最多把几段 excavate 回执并进现场;再多是常驻上下文开销 */
export const CLEAR_NOTE_CAP = 4;

/**
 * 清场回读后允许再清一轮的残留上限。超过它就抛:那说明拖住清场的不是蔓延速度,
 * 再清一轮也追不上。轮数硬上限一轮 —— 无上限的重试就是真死循环。
 */
export const CLEAR_RESIDUE_CAP = 5;

/** 抛错时残留格最多逐格列几行;剩下的报个数,不无界往上下文里灌 */
export const CLEAR_RESIDUE_LIST_CAP = 24;

/** 残留格逐格摆出来:哪一格、现在是什么、该是什么 */
export function conflictCellLines(conflicts: readonly BlueprintConflict[]): string[] {
  const lines = conflicts.slice(0, CLEAR_RESIDUE_LIST_CAP).map((c) =>
    `${cellText({ x: c.pos[0], y: c.pos[1], z: c.pos[2] })} 现在是${blockStateLabel(c.actual)},该是${blockStateLabel(c.expect)}`);
  const rest = conflicts.length - lines.length;
  return rest > 0 ? [...lines, `另外 ${rest} 格同样没清掉`] : lines;
}

/** Exact decorative earth can turn back into grass. Keep the mismatch, but
 * offer a scoped design change rather than encouraging another clear cycle. */
export function groundMaterialHint(key: string, conflicts: readonly BlueprintConflict[]): string {
  const occupied = conflicts.filter(c => c.local[1] === 0 && c.kind === 'wrong-block'
    && blockIdOf(c.actual) === 'minecraft:grass_block' && blockIdOf(c.expect) !== 'minecraft:farmland');
  if (!occupied.length) return '';
  const check = '。草方块占位，先核实原地改造权限。改图不会清除占位，未获授权可跳过冲突或暂缓。';
  if (!occupied.some(c => blockIdOf(c.expect) === 'minecraft:dirt')) return check;
  const edit = { replace_material: { key, from:'dirt', to:'cobblestone', y_min:0, y_max:0, only_unbuilt:true } };
  return check + '地面泥土可能自然长草，反复换土不稳。若可改铺石，核对第 0 层未匹配的泥土后可用 mc_blueprint '
    + JSON.stringify(edit) + '，保留已匹配格，再试算。';
}

function blockStateLabel(state: string): string {
  const id = blockIdOf(state);
  const bracket = state.indexOf('[');
  return zhName(id.replace('minecraft:', '')) + (bracket === -1 ? '' : state.slice(bracket));
}

/**
 * 清场回执里表示「这几格没挖成」的那几类事实,按 skillExcavate 的措辞取。
 *
 * 略去的段落不是「都一样」:够不着/账本护住/挖不动混在里头,只报段数会把诊断整类吞掉。
 */
export const CLEAR_BLOCK_MARKS = ['够不着', '没动它', '根本挖不动', '紧贴着岩浆', '挖了不掉东西'];

/**
 * 世界那一格的完整状态串(属性名排序,与蓝图侧的规范化同一口径)。
 * 回读三分类要它 —— 只比 type 分不出「楼梯朝向被服务端改了」与「根本没完成」。
 */
export function worldStateAt(bot: Bot, cell: Cell): string | null {
  const b = blockAtCell(bot, cell);
  if (!b) return null;
  const raw = typeof b.getProperties === 'function'
    ? (b.getProperties() as Record<string, unknown>)
    : {};
  const entries = Object.entries(raw)
    .map(([k, v]) => [k, String(v)] as [string, string])
    .sort((l, r) => l[0].localeCompare(r[0]));
  return entries.length === 0
    ? b.name
    : `${b.name}[${entries.map(([k, v]) => `${k}=${v}`).join(',')}]`;
}

/** 服务端按邻接方块计算的连接、形状和 in_wall 属性，放置方无法指定最终值。 */
export const SELF_COMPUTED_PROPS = new Set(['north', 'south', 'east', 'west', 'up', 'shape', 'in_wall']);

/** 回读比对用的状态串:摘掉邻接自算的属性,别的照比 */
export function readbackState(state: string): string {
  const at = state.indexOf('[');
  if (at === -1) return normalizeBlockName(state);
  const id = normalizeBlockName(state.slice(0, at));
  const kept = state.slice(at + 1, -1).split(',')
    .filter((p) => !SELF_COMPUTED_PROPS.has(p.slice(0, p.indexOf('='))));
  return kept.length === 0 ? id : `${id}[${kept.join(',')}]`;
}

/** 一步落在世界的哪几格:单格报一格,多格报两端 */
export function stepSpanText(step: BlueprintStep, anchor: PositionXYZ): string {
  const from = toWorld(anchor, step.from);
  const to = toWorld(anchor, step.to);
  const one = from.every((v, i) => v === to[i]);
  const cell = (p: PositionXYZ): string => cellText({ x: p[0], y: p[1], z: p[2] });
  return one ? cell(from) : `${cell(from)}–${cell(to)}`;
}

/** 背包现读成 ItemTally(三分账单的「随身」一栏) */
export function carriedTally(bot: Bot): ItemTally {
  return Object.fromEntries(invSnapshot(bot));
}

/** 材料数量区分随身与历史库存；缺少随身料时附已记录的容器来源。 */
export function blueprintBillText(steps: readonly BlueprintStep[], carried: ItemTally, stored: ItemTally,
  sources?: { chests: ChestBook; dimension: string }): string {
  const bill = billForSteps(steps, { carried, stored });
  if (bill.lines.length === 0) return '这一段一块都不用放';
  const lines = bill.lines.slice(0, 5).map((l) => {
    const heldGap = Math.max(0, l.need - l.carried);
    if (l.item === 'water_bucket') return '待补源水 ' + l.need + ' 格（随身水桶 ' + l.carried + '，空桶可反复装，不必逐格造桶）';
    const counts = `${zhName(l.item)} 要 ${l.need}(随身 ${l.carried}、容器历史合计 ${l.stored}`
      + `${l.missing > 0 ? `、按历史账还缺 ${l.missing}` : ''}`
      + `${heldGap > 0 ? `；随身还需 ${heldGap}，须补入随身` : '；随身数量够'})`;
    if (heldGap === 0 || l.stored === 0 || !sources) return counts;
    const records = sources.chests.itemSources(sources.dimension, l.item);
    const origin = records.slice(0, 3).map((entry) =>
      `(${entry.x},${entry.y},${entry.z})×${entry.count}（`
      + (entry.observedAt === undefined ? '观测时间未记录' :
        `观测距今 ${Math.max(0, Math.floor((Date.now() - entry.observedAt) / 60_000))} 分钟`) + '）');
    return counts + (origin.length > 0
      ? `；${l.item} 历史来源：${origin.join('、')}`
        + `${records.length > origin.length ? `，另 ${records.length - origin.length} 处` : ''}，当前内容待开窗复核`
      : '；没有可定位的容器来源，库存未核实');
  });
  const rest = bill.lines.length > 5 ? `;另有 ${bill.lines.length - 5} 样` : '';
  return `${lines.join(';')}${rest}。${BLUEPRINT_MATERIAL_NOTE}`;
}

/** 「能连着施工到第 k/N 步(到第 y 层)」;层号按那一步所在的层报 */
export function reachText(steps: readonly BlueprintStep[], reach: number, total: number, base: number): string {
  if (steps.length === 0) return '这一段没有成形步骤';
  if (reach === 0) return '手上的料一步都不够,第一步就得停';
  const last = steps[reach - 1];
  return `仅按随身材料数量可供到第 ${base + reach}/${total} 步(第 ${last.y} 层)；未验证施工站位、支撑、可达性或线路连通`;
}

export function blueprintCellCount(blueprint: NormalizedBlueprint): number {
  return blueprint.layers.reduce(
    (total, layer) => total + layer.reduce((rows, row) => rows + row.length, 0),
    0,
  );
}

export function readBlueprintWorld(bot: Bot, site: BlueprintSite, anchor: PositionXYZ): BlueprintDiff {
  return diffBlueprint(
    site.blueprint,
    site.plan,
    anchor,
    (x, y, z) => worldStateAt(bot, { x, y, z }),
    { checkAir: true, sampleLimit: blueprintCellCount(site.blueprint) },
  );
}

export function surveyFromDiff(diff: BlueprintDiff): BlueprintSurvey {
  return {
    at: Date.now(),
    matched: diff.matched,
    missing: diff.missing,
    unknown: diff.unknown,
    wrongBlock: diff.conflictCounts['wrong-block'],
    shouldBeAir: diff.conflictCounts['should-be-air'],
    // should-be-air 的 actual 带着完整属性串,zhName 译不了;先取纯 type 再译
    samples: diff.conflicts.slice(0, 8).map((conflict) =>
      `${cellText({ x: conflict.pos[0], y: conflict.pos[1], z: conflict.pos[2] })} `
      + `${blockStateLabel(conflict.actual)}→${blockStateLabel(conflict.expect)}`),
  };
}

/** 从高处往下清场，同一 y/z 上相邻的 x 合成线段。 */
export function conflictRuns(conflicts: readonly BlueprintConflict[]): Array<[PositionXYZ, PositionXYZ]> {
  const positions = [...new Map(conflicts.map((entry) => [entry.pos.join(','), entry.pos])).values()]
    .sort((left, right) => right[1] - left[1] || left[2] - right[2] || left[0] - right[0]);
  const runs: Array<[PositionXYZ, PositionXYZ]> = [];
  for (const pos of positions) {
    const last = runs[runs.length - 1];
    if (last && last[0][1] === pos[1] && last[0][2] === pos[2]
      && last[1][0] + 1 === pos[0] && last[1][0] - last[0][0] + 1 < EXCAVATE_CELL_CAP) {
      last[1] = [...pos] as PositionXYZ;
    } else {
      runs.push([[...pos] as PositionXYZ, [...pos] as PositionXYZ]);
    }
  }
  return runs;
}

/** 清理冲突格，并将每段 excavate 的回执写入 notes。 */
/** 检测拟定锚点与尺寸是否与其他已绑定蓝图的 3D 包围盒重叠，用于 dryRun 提前预警与清场保护提示。 */
export function findOverlappingBoundBlueprints(
  desk: Pick<NonNullable<ReturnType<NonNullable<SkillContext['blueprints']>>>, 'keys' | 'get'> | null | undefined,
  siteKey: string,
  anchor: PositionXYZ,
  sizeXyz: readonly [number, number, number],
): Array<{ key: string; min: PositionXYZ; max: PositionXYZ; overlapVolume: number }> {
  if (!desk) return [];
  const [x0, y0, z0] = anchor;
  const [x1, y1, z1] = [x0 + sizeXyz[0] - 1, y0 + sizeXyz[1] - 1, z0 + sizeXyz[2] - 1];
  const hits: Array<{ key: string; min: PositionXYZ; max: PositionXYZ; overlapVolume: number }> = [];
  for (const otherKey of desk.keys()) {
    if (otherKey === siteKey) continue;
    const other = desk.get(otherKey);
    if (!other?.anchor) continue;
    const [ax, ay, az] = other.anchor;
    const [sx, sy, sz] = other.blueprint.size_xyz;
    const [bx, by, bz] = [ax + sx - 1, ay + sy - 1, az + sz - 1];
    const ox = Math.min(x1, bx) - Math.max(x0, ax) + 1;
    const oy = Math.min(y1, by) - Math.max(y0, ay) + 1;
    const oz = Math.min(z1, bz) - Math.max(z0, az) + 1;
    if (ox > 0 && oy > 0 && oz > 0) {
      hits.push({ key: other.key, min: [ax, ay, az], max: [bx, by, bz], overlapVolume: ox * oy * oz });
    }
  }
  return hits.sort((a, b) => b.overlapVolume - a.overlapVolume);
}

export async function clearBlueprintConflicts(
  bot: Bot,
  conflicts: readonly BlueprintConflict[],
  ctx: SkillContext,
  notes: string[],
  options: { siteKey?: string; confirmed?: boolean } = {},
): Promise<void> {
  const displace = (c: BlueprintConflict) => options.confirmed && options.siteKey && waterDisplacement(c);
  const liquid = conflicts.filter((entry) => !displace(entry) && LIQUIDS.has(blockIdOf(entry.actual).replace('minecraft:', '')));
  if (liquid.length > 0) {
    throw new SkillBlocked(
      `清场范围里有 ${liquid.length} 格液体,不能当普通方块挖掉；源水用空桶，流水须先封住来水方向，不能用整片 excavate`,
      liquid.slice(0, 3).map((entry) =>
        `${cellText({ x: entry.pos[0], y: entry.pos[1], z: entry.pos[2] })} 是`
        + zhName(entry.actual.replace('minecraft:', ''))),
    );
  }
  // 建筑模式下保护其他已绑定蓝图的既有实心结构格，避免清场时拆坏相邻/重叠的已建蓝图。
  const desk = ctx.blueprints?.();
  if (desk) {
    const protectedHits: string[] = [];
    const hitBoxes = new Map<string, string>();
    for (const entry of conflicts) {
      const [cx, cy, cz] = entry.pos;
      for (const otherKey of desk.keys()) {
        if (options.siteKey && otherKey === options.siteKey) continue;
        const other = desk.get(otherKey);
        if (!other?.anchor) continue;
        const [ax, ay, az] = other.anchor;
        const [sx, sy, sz] = other.blueprint.size_xyz;
        if (cx < ax || cx >= ax + sx || cy < ay || cy >= ay + sy || cz < az || cz >= az + sz) continue;
        const expected = other.blueprint.layers[cy - ay]?.[cz - az]?.[cx - ax];
        if (!expected || isAirState(expected) || isStructureVoidState(expected)) continue;
        if (blockIdOf(expected) === blockIdOf(entry.actual)) {
          protectedHits.push(`${cellText({ x: cx, y: cy, z: cz })} 属于已有蓝图「${other.key}」`);
          if (!hitBoxes.has(other.key)) {
            hitBoxes.set(other.key, `「${other.key}」占 [${ax},${ay},${az}]..[${ax + sx - 1},${ay + sy - 1},${az + sz - 1}]`);
          }
          break;
        }
      }
    }
    if (protectedHits.length > 0) {
      const boxSummary = [...hitBoxes.values()].slice(0, 3).join('；');
      throw new SkillBlocked(
        `清场命中其他已绑定蓝图结构格，建筑模式下已保护未拆：${protectedHits.slice(0, 3).join('、')}`
        + (protectedHits.length > 3 ? ` 等共 ${protectedHits.length} 格` : '')
        + `（${boxSummary}；请把新蓝图锚点移出上述包围盒外空地，或加 skipConflicts:true 跳过重叠格，不要原地重试）`,
        protectedHits.slice(0, 4),
      );
    }
  }
  // Run overlap checks on the full scope before separating wet placements from excavation.
  conflicts = conflicts.filter(c => !displace(c));
  if (!conflicts.length) return;
  const axePrepNote = await ensureAxeForWoodWork(
    bot,
    conflicts.map((entry) => ({ x: entry.pos[0], y: entry.pos[1], z: entry.pos[2] })),
    ctx,
  );
  if (axePrepNote) notes.push(axePrepNote);
  const MAX_CLEAR_PASSES = 6;
  const isClearDeferral = (err: unknown): boolean => {
    if (!(err instanceof SkillBlocked)) return false;
    if (err.code === 'target-not-visible') return true;
    return err.code === undefined && err.source === 'local'
      && /够不着|支撑|站位|遮挡|未加载|没加载|够格范围/u.test(err.message);
  };
  const stillConflicting = (entry: BlueprintConflict): boolean => {
    const actual = worldStateAt(bot, { x: entry.pos[0], y: entry.pos[1], z: entry.pos[2] });
    return sameObstruction(entry, actual);
  };
  const surveyed = new Map(conflicts.map(entry => [entry.pos.join(','),entry]));
  const stillTarget = (c: Cell): boolean => {
    const entry = surveyed.get([c.x,c.y,c.z].join(','));
    return !!entry && stillConflicting(entry);
  };
  const clearPass = async (targets: readonly BlueprintConflict[], approachOccluded: boolean): Promise<void> => {
    const rawRuns = conflictRuns(targets);
    // 优先清理当前站立高度附近（<= feetY + 4）的地面杂物与树干（层内仍自上而下），
    // 再处理高空树冠（> feetY + 4，从低往高试探）；避免先撞高空够不到的树叶卡死整轮清场。
    const feetY = Math.floor(bot.entity?.position?.y ?? 0);
    const reachableMaxY = feetY + 4;
    const lowRuns = rawRuns.filter(([from]) => from[1] <= reachableMaxY);
    const highRuns = rawRuns
      .filter(([from]) => from[1] > reachableMaxY)
      .sort((a, b) => a[0][1] - b[0][1] || a[0][2] - b[0][2] || a[0][0] - b[0][0]);
    const runs = [...lowRuns, ...highRuns];
    let deferredHighY: number | null = null;
    let highLayerDeferStreak = 0;
    let lastHighY: number | null = null;
    for (const [index, [from, to]] of runs.entries()) {
      const runY = from[1];
      if (deferredHighY !== null && runY >= deferredHighY) continue;
      if (runY > feetY + 5 && lastHighY !== runY) {
        lastHighY = runY;
        highLayerDeferStreak = 0;
      }
      try {
        notes.push(await skillExcavate(bot, {
          skill: 'excavate',
          shape: 'box',
          fill: 'solid',
          anchors: [[...from], [...to]],
          ...(options.confirmed ? { built: 'remove' as const } : {}),
        }, {
          ...ctx,
          progress: undefined,
          partial: undefined,
          batch: undefined,
          noLight: true,
          clearing: true,
          ...(options.siteKey ? { clearingSite: options.siteKey } : {}),
          ...(options.confirmed ? { confirmedBlueprintClear: true } : {}),
        }, { approachOccluded, stillTarget }));
        if (runY > feetY + 5) highLayerDeferStreak = 0;
      } catch (err) {
        if (!isClearDeferral(err)) throw err;
        notes.push(`清场段 ${from.join(',')} 到 ${to.join(',')} 暂留：${(err as Error).message}`);
        if (runY > feetY + 5) {
          highLayerDeferStreak++;
          if (highLayerDeferStreak >= 3) {
            // 同一高空树冠层连续 3 段够不着，快速暂留该层及以上，把机会留给底层先动工搭墙。
            deferredHighY = runY;
            notes.push(`高空 y>=${runY} 连续 ${highLayerDeferStreak} 段暂够不到，本轮快速跳过剩余高层留待搭墙后再清`);
          }
        }
      }
      if (index + 1 < runs.length) await ctx.checkpoint?.(() => settleOnGround(bot, ctx, 1_500));
    }
  };
  let pending = [...conflicts];
  let approachOccluded = false;
  // 蓝图清场移动期间同样锁定建筑模式寻路隔离（禁寻路随手挖块，垫脚只用专用泥土类，绝不用圆石/木板）。
  const releaseClearPath = enterBuildModePathGuard(bot, {
    allowScaffold: true,
    ...(options.siteKey ? { lease: { siteKey: options.siteKey, intended: ctx.intended } } : {}),
  });
  try {
    for (let pass = 0; pass < MAX_CLEAR_PASSES && pending.length > 0; pass++) {
      await clearPass(pending, approachOccluded);
      const nextPending = pending.filter(stillConflicting);
      if (nextPending.length === 0) return;
      if (nextPending.length >= pending.length) {
        if (approachOccluded) break;
        approachOccluded = true;
      }
      pending = nextPending;
    }
  } finally {
    releaseClearPath();
  }
  const storageLeft = pending.filter((entry) => {
    const b = blockAtCell(bot, { x: entry.pos[0], y: entry.pos[1], z: entry.pos[2] });
    return b !== null && isStorageBlock(b.name);
  });
  if (storageLeft.length > 0) {
    const samples = storageLeft.slice(0, 4).map((entry) => {
      const [x, y, z] = entry.pos;
      const b = blockAtCell(bot, { x, y, z });
      const items = ctx.chests?.get(dimensionOf(bot), { x, y, z })?.items.length ?? 0;
      return `[${x},${y},${z}] ${zhName(b?.name ?? 'chest')}${items > 0 ? `(账本约${items}种物品)` : ''}`;
    });
    notes.push(`蓝图冲突区残留 ${storageLeft.length} 口储物容器（${samples.join('、')}）；搬迁请先 take 转存，再用单格 {"skill":"excavate","at":[x,y,z],"storage":"remove"} 主动拆除`);
  }
}

/** 只报告原冲突格当前读数，不将空格归因为本次挖掘。 */
function conflictReadback(bot: Bot, conflicts: readonly BlueprintConflict[]): string {
  let empty = 0;
  let occupied = 0;
  let unknown = 0;
  for (const conflict of conflicts) {
    const [x, y, z] = conflict.pos;
    const block = blockAtCell(bot, { x, y, z });
    if (!block) unknown++;
    else if (AIR_NAMES.has(block.name)) empty++;
    else occupied++;
  }
  return `初始 ${conflicts.length} 个冲突格的现场回读：`
    + `${empty} 格目前为空，${occupied} 格仍有方块`
    + `${unknown > 0 ? `，${unknown} 格读不到` : ''}`;
}

export function stepWorldCells(step: BlueprintStep, anchor: PositionXYZ): PositionXYZ[] {
  const cells: PositionXYZ[] = [];
  for (let y = step.from[1]; y <= step.to[1]; y++) {
    for (let z = step.from[2]; z <= step.to[2]; z++) {
      for (let x = step.from[0]; x <= step.to[0]; x++) cells.push(toWorld(anchor, [x, y, z]));
    }
  }
  return cells;
}

/**
 * 整张图完工时把它占的格落进成果登记。只登记世界里读得到、且不是空气的那些 ——
 * 图里本来就该空着的格(门洞、屋内空间)不是成果。
 */
export function noteBlueprintWork(bot: Bot, ctx: SkillContext, site: BlueprintSite, anchor: PositionXYZ): void {
  if (!ctx.works) return;
  const worldKey = readWorldIdentity(bot).key;
  const cells: Array<{ x: number; y: number; z: number; kind: 'blueprint'; block: string; site: string; world: string | null }> = [];
  for (const step of site.plan.steps) {
    for (const pos of stepWorldCells(step, anchor)) {
      const b = blockAtCell(bot, { x: pos[0], y: pos[1], z: pos[2] });
      if (!b || AIR_NAMES.has(b.name)) continue;
      cells.push({ x: pos[0], y: pos[1], z: pos[2], kind: 'blueprint', block: b.name, site: site.key, world: worldKey });
    }
  }
  ctx.works.noteMany(dimensionOf(bot), cells);
  forgetPersistedTemporaryScaffolds(bot, cells, ctx.scaffolds);
}

export function blueprintCellDone(bot: Bot, step: BlueprintStep, pos: PositionXYZ): boolean {
  const actual = worldStateAt(bot, { x: pos[0], y: pos[1], z: pos[2] });
  return actual !== null && blueprintStepStateMatches(step, actual);
}

export function verifyBlueprintStepChecks(
  bot: Bot,
  step: BlueprintStep,
  anchor: PositionXYZ,
  checks: readonly BlueprintCheckCell[],
): void {
  for (const check of checks) {
    if (check.mainStep !== step.index) continue;
    const pos = toWorld(anchor, check.pos);
    const actual = worldStateAt(bot, { x: pos[0], y: pos[1], z: pos[2] });
    if (actual !== null && placementGeometryMatches(check.state, actual)) continue;
    throw new SkillBlocked(
      `${cellText({ x: pos[0], y: pos[1], z: pos[2] })} 的从部件该是 ${check.state},`
        + `回读是 ${actual ?? '区块没加载'}`,
    );
  }
}

export async function runBlueprintStep(
  bot: Bot,
  step: BlueprintStep,
  anchor: PositionXYZ,
  ctx: SkillContext,
  site?: BlueprintSite,
  approaches = new PlacementApproaches(),
  confirmedClearCells?: ReadonlySet<string>,
  pendingChannel?: ReadonlyMap<string, BlueprintConflict>,
  independentUnit = false,
): Promise<string | null> {
  const innerCtx: SkillContext = {
    ...ctx,
    progress: undefined,
    batch: undefined,
    blueprintPlacement: site?.versionId
      ? { key: site.key, versionId: site.versionId, anchor: [...anchor] }
      : undefined,
  };
  if (step.method.kind === 'place') {
    let gap: string | null = null;
    const placeCall = stepToBuildCall(step, anchor);
    const placeOpts = {
      inBlueprint: true, independentUnit, cultivationBase: step.cultivationBase,
      site: site?.key,
      ...(confirmedClearCells && confirmedClearCells.size > 0 ? { confirmedClearCells } : {}),
    };
    // 建筑模式下全程禁用寻路自动挖块（canDig=false），且高层仅限专用轻量泥土垫脚，低层纯步行不垫脚。
    const releaseBuildPath = site && step.from[1] >= 2
      ? enterBlueprintBuildScaffold(bot, { siteKey: site.key, intended: ctx.intended })
      : enterBuildModePathGuard(bot, { allowScaffold: false });
    try {
      try {
        await skillBuild(bot, placeCall, {
          ...innerCtx,
          partial: (why) => { gap = why; },
        }, approaches, placeOpts);
      } catch (err) {
        if ((err as { code?: string })?.code !== 'inventory-click-sync') throw err;
        gap = null;
        await sleep(150);
        await skillBuild(bot, placeCall, {
          ...innerCtx,
          partial: (why) => { gap = why; },
        }, approaches, placeOpts);
      }
    } finally {
      releaseBuildPath();
    }
    if (gap !== null) return gap;
    const postUse = step.method.postUse;
    for (const pos of stepWorldCells(step, anchor)) {
      const actual = worldStateAt(bot, { x: pos[0], y: pos[1], z: pos[2] });
      if (actual === null || (!placementGeometryMatches(step.state, actual) && !blueprintStepStateMatches(step, actual))) {
        throw new SkillBlocked(
          `${cellText({ x: pos[0], y: pos[1], z: pos[2] })} 放置回读是 ${actual ?? '区块没加载'}，目标是 ${step.state}`,
        );
      }
      if (!postUse) continue;
      for (let attempt = 0; attempt < postUse.maxUses && !blueprintCellDone(bot, step, pos); attempt++) {
        await skillUse(bot, { skill: 'use', at: [...pos] }, innerCtx);
      }
      if (!blueprintCellDone(bot, step, pos)) {
        throw new SkillBlocked(
          `${cellText({ x: pos[0], y: pos[1], z: pos[2] })} 的 ${postUse.property}`
          + `没能调到 ${postUse.value}`,
        );
      }
    }
    return null;
  }

  for (const pos of stepWorldCells(step, anchor)) {
    if (blueprintCellDone(bot, step, pos)) continue;
    if (step.method.baseItem) {
      // 已经是任何一样可转换基材就不必补:锄头对草方块与泥土产出的耕地完全一样
      const current = blockAtCell(bot, { x: pos[0], y: pos[1], z: pos[2] })?.name ?? null;
      if (current === null || !step.method.baseItem.includes(current)) {
        await skillBuild(bot, {
          skill: 'build',
          material: step.method.baseItem[0],
          anchors: [[...pos]],
        }, innerCtx, approaches, { inBlueprint: true, site: site?.key });
      }
    }
    const target: PositionXYZ = step.method.target === 'below'
      ? [pos[0], pos[1] - 1, pos[2]]
      : pos;
    if (step.method.item === 'water_bucket' && site) {
      const channel = {x:pos[0], y:pos[1], z:pos[2]};
      if (!invCount(bot, n => n === 'water_bucket')) throw new SkillBlocked(
        '缺水桶，' + cellText(channel) + ' 待补源水。空桶可反复取 level=0 源水，每格一次，无需按格造桶。', [], 'local', 'resource-unavailable');
      const plug = pendingChannel?.get(pos.join(','));
      if (plug && sameObstruction(plug, worldStateAt(bot, channel))) {
        // Approach the *top* of the plug, then use normal visibility, ACL and
        // storage checks. Never excavate the perimeter just to gain access.
        await approachPour(bot, channel, innerCtx, site.key, {site,anchor,channel});
        if (sameObstruction(plug, worldStateAt(bot, channel))) {
          await clearBlueprintConflicts(bot, [plug], innerCtx, [], { siteKey:site.key, confirmed:true });
        }
      }
      if (sourceAt(bot, channel)) continue;
      checkChannel(bot, channel, site, anchor);
      await approachPour(bot, {x:target[0],y:target[1],z:target[2]}, innerCtx, site.key, {site,anchor,channel});
      checkAbort(ctx);
      if (sourceAt(bot, channel)) continue;
      checkChannel(bot, channel, site, anchor);
      try {
        await skillUse(bot, { skill: 'use', item: 'water_bucket', at: [...target], face:'up' }, innerCtx);
      } catch (err) {
        // A delayed inventory packet must not cause a second pour into a confirmed source.
        if (err instanceof Aborted || !sourceAt(bot, channel)) throw err;
      }
      for (let i = 0; i < 6 && !sourceAt(bot, channel); i++) { await sleep(75); checkAbort(ctx); }
    } else {
      await skillUse(bot, { skill: 'use', item: step.method.item, at: [...target] }, innerCtx);
    }
    if (!blueprintCellDone(bot, step, pos)) {
      throw new SkillBlocked(
        `${cellText({ x: pos[0], y: pos[1], z: pos[2] })} 回读没有变成 ${blockIdOf(step.state)}`,
      );
    }
  }
  return null;
}

/**
 * collect/pickup/take 仅在活跃蓝图缺口减小或可多施工几步时附收益说明。
 * 活跃图为目标点名的图或唯一已装载图；只报读数，不给行动建议。
 */
export async function withBlueprintGain(
  bot: Bot,
  ctx: SkillContext,
  run: () => Promise<string>,
): Promise<string> {
  const desk = ctx.blueprints?.();
  const key = desk?.activeKey() ?? null;
  const site = key !== null && desk ? desk.get(key) : null;
  if (!desk || !site) return run();
  const stored = desk.stored();
  const rest = desk.remainingBill?.(site.key) ?? site.plan.steps.slice(site.cursor);
  if (rest.length === 0) return run();
  const before = billForSteps(rest, { carried: carriedTally(bot), stored });
  const text = await run();
  const after = billForSteps(rest, { carried: carriedTally(bot), stored });
  const bits: string[] = [];
  for (const line of before.lines) {
    if (line.missing <= 0 || bits.length >= 2) continue;
    const now = after.lines.find((l) => l.item === line.item);
    if (!now || now.missing >= line.missing) continue;
    bits.push(`还缺${zhName(line.item)} ${line.missing}→${now.missing}`);
  }
  const gained = after.reachableSteps - before.reachableSteps;
  if (gained > 0) {
    const last = rest[after.reachableSteps - 1];
    bits.push(`够再往前施工 ${gained} 步(到第 ${last.y} 层)了`);
  }
  return bits.length === 0 ? text : `${text}(${site.key} ${bits.join(';')})`;
}

const PERIMETER_LOOSE_CLUTTER = new Set([
  'dirt', 'grass_block', 'coarse_dirt', 'rooted_dirt', 'podzol', 'mud',
  'stone', 'deepslate', 'gravel', 'sand', 'red_sand',
  'andesite', 'diorite', 'granite', 'tuff', 'netherrack',
]);

export const GRADE_FILL_MATERIALS = [
  'dirt', 'coarse_dirt', 'rooted_dirt', 'grass_block',
  'cobblestone', 'cobbled_deepslate', 'stone', 'deepslate',
  'andesite', 'diorite', 'granite', 'tuff', 'sandstone', 'sand',
] as const;

const MAX_LEVEL_ACTIONS_PER_CALL = 64;
const MAX_SHAVE_FAIL_STREAK = 6;
const MAX_LEVEL_DURATION_MS = 45_000;
const LEVEL_AREA_CAP = 256;

export interface SiteFinishAudit {
  nonRectangular?: boolean;
  foundationUnsupported: Cell[];
  /** All pits at the target yard surface, which may be flush with the floor. */
  perimeterPits: Cell[];
  /** One missing surface block with solid ground immediately below. */
  shallowPits: Cell[];
  /** Two or more missing blocks at the surface. */
  deepPits: Cell[];
  perimeterClutter: Array<{ cell: Cell; name: string; isScaffold: boolean }>;
}

export interface SiteGradeSpec {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  groundY: number;
  /** Underpin the floor independently of the surrounding yard. */
  foundationY?: number;
  minY?: number;
  maxY?: number;
  clearHeight: number;
  fillDepth: number;
  protectedInterior?: { minX: number; maxX: number; minZ: number; maxZ: number };
  foundationColumns?: ReadonlySet<string>;
  material?: string;
  maxActions?: number;
  maxDurationMs?: number;
  siteKey?: string;
  intended?: ReadonlySet<string>;
}

export interface SiteGradePlan {
  foundationGaps: Cell[];
  shallowPits: Cell[];
  deepPits: Cell[];
  fillCells: Cell[];
  shaveCells: Array<{ cell: Cell; name: string; isScaffold: boolean }>;
  skippedLava: number;
  unloaded: number;
}

export interface SiteGradeResult {
  plan: SiteGradePlan;
  shaved: number;
  filled: number;
  remainingShave: number;
  remainingFill: number;
  /** Only cells still outstanding on the post-action scan. */
  nextFill?: Cell;
  nextShave?: Cell;
  missingFill: number;
  unreachable: number;
  usedMaterials: string[];
}

export function pickGradingFillMaterial(bot: Bot, preferred?: string, ctx?: SkillContext): string | null {
  const allowed = (mat: string): boolean => !ctx || permitPlacement(ctx, mat, true).ok;
  if (preferred) {
    return invCount(bot, (n) => matchMaterialName(bot.registry, preferred, n)) > 0 && allowed(preferred)
      ? preferred
      : null;
  }
  for (const mat of GRADE_FILL_MATERIALS) {
    if (invCount(bot, (n) => n === mat) > 0 && allowed(mat)) return mat;
  }
  return null;
}

function carriedGradingFillSummary(bot: Bot, preferred?: string): { total: number; text: string } {
  if (preferred) {
    const n = invCount(bot, (name) => matchMaterialName(bot.registry, preferred, name));
    return { total: n, text: n > 0 ? `${zhName(preferred)}×${n}` : `缺少${zhName(preferred)}` };
  }
  const parts: string[] = [];
  let total = 0;
  for (const mat of GRADE_FILL_MATERIALS) {
    const n = invCount(bot, (name) => name === mat);
    if (n <= 0) continue;
    total += n;
    if (parts.length < 4) parts.push(`${zhName(mat)}×${n}`);
  }
  return { total, text: total > 0 ? parts.join('、') : '背包暂无泥土/圆石等填方材料' };
}

function isProtectedYardFixture(name: string): boolean {
  return isStorageBlock(name)
    || isSpawnAnchorBlock(name)
    || name.endsWith('_door')
    || name.endsWith('_fence_gate');
}

/** Check ALL bound blueprints (both active AND completed!) so grading never shaves or fills inside finished buildings. */
function isInsideAnyBoundBlueprint(
  ctx: Pick<SkillContext, 'blueprints'> | undefined,
  cell: Cell,
): boolean {
  const desk = ctx?.blueprints?.();
  if (!desk) return false;
  for (const key of desk.keys()) {
    const site = desk.get(key);
    if (!site?.anchor) continue;
    const bbox = bboxFromAnchorSize(site.anchor, site.blueprint.size_xyz);
    if (cell.x >= bbox.min[0] && cell.x <= bbox.max[0]
      && cell.y >= bbox.min[1] && cell.y <= bbox.max[1]
      && cell.z >= bbox.min[2] && cell.z <= bbox.max[2]) {
      return true;
    }
  }
  return false;
}

function hasUsableHarvestToolForBlock(
  bot: Bot,
  block: { canHarvest?: (type: number | null) => boolean },
): boolean {
  if (typeof block.canHarvest !== 'function') return true;
  if (block.canHarvest(null)) return true;
  const items = bot.inventory?.items?.() ?? [];
  return items.some((item) => block.canHarvest!(item.type));
}

function hasExposedFace(bot: Bot, cell: Cell): boolean {
  return NEIGHBORS6.some(([dx, dy, dz]) => {
    const n = blockAtCell(bot, { x: cell.x + dx, y: cell.y + dy, z: cell.z + dz });
    return n !== null && n.boundingBox !== 'block';
  });
}

function isSafeGradeShaveCell(
  bot: Bot,
  cell: Cell,
  ctx?: Pick<SkillContext, 'scaffolds' | 'blueprints' | 'intended' | 'works'>,
  intended?: ReadonlySet<string>,
): { name: string; isScaffold: boolean } | null {
  const key = cellKeyOf(cell);
  if (intended?.has(key) || ctx?.intended?.has(key)) return null;
  if (ctx?.blueprints && (siteAtCellAnywhere(ctx as SkillContext, cell) !== null || isInsideAnyBoundBlueprint(ctx, cell))) {
    return null;
  }
  const b = blockAtCell(bot, cell);
  if (!b || b.boundingBox !== 'block' || AIR_NAMES.has(b.name) || LIQUIDS.has(b.name)) return null;
  if (isProtectedYardFixture(b.name)) return null;
  const isScaffold = isPersistedTemporaryScaffoldBlock(bot, b, ctx?.scaffolds) || isTemporaryScaffoldBlock(bot, b);
  if (!isScaffold && ctx?.works?.has(dimensionOf(bot), cell.x, cell.y, cell.z)) return null;
  if (!isScaffold && !PERIMETER_LOOSE_CLUTTER.has(b.name) && !b.name.endsWith('_leaves')) return null;
  if (!isScaffold && structureProtectionEvidence(bot, b) !== null) return null;
  if (breakPermissionNote(bot, b) !== null) return null;
  if (nearLavaAt(bot, cell)) return null;
  return { name: b.name, isScaffold };
}

/** Keep legacy grades for unbound terrain, raised floors and retrofits. The
 * residential envelope is supplied by the world, never by a level call. */
function blueprintGrade(site: BlueprintSite, anchor: PositionXYZ, margin: number) {
  const box = bboxFromAnchorSize(anchor, site.blueprint.size_xyz);
  const [minX, floorY, minZ] = box.min;
  const [maxX, , maxZ] = box.max;
  const grade = site.residentialGrade;
  const plot = grade && grade.min.length === 3 && grade.max.length === 3
    && grade.min.every((n, i) => Number.isSafeInteger(n) && Number.isSafeInteger(grade.max[i]) && n <= grade.max[i]!)
    && Number.isSafeInteger(grade.groundBlockY) && grade.standingY === grade.groundBlockY + 1
    && grade.groundBlockY >= grade.min[1]! && grade.standingY <= grade.max[1]! ? grade : undefined;
  const flush = plot?.groundBlockY === floorY && residentialAnchor(site.blueprint, plot, anchor) !== null;
  return {
    minX: Math.max(minX - margin, plot?.min[0] ?? -Infinity),
    maxX: Math.min(maxX + margin, plot?.max[0] ?? Infinity),
    minZ: Math.max(minZ - margin, plot?.min[2] ?? -Infinity),
    maxZ: Math.min(maxZ + margin, plot?.max[2] ?? Infinity),
    minY: plot?.min[1], maxY: plot?.max[1],
    groundY: flush ? floorY : floorY - 1,
    foundationY: floorY - 1,
    protectedInterior: { minX, maxX, minZ, maxZ },
  };
}

export function scanSiteGradePlan(
  bot: Bot,
  spec: SiteGradeSpec,
  ctx?: Pick<SkillContext, 'scaffolds' | 'blueprints' | 'intended' | 'works'>,
): SiteGradePlan {
  const foundationGaps: Cell[] = [];
  const shallowPits: Cell[] = [];
  const deepPits: Cell[] = [];
  const fillCells: Cell[] = [];
  const shaveCells: Array<{ cell: Cell; name: string; isScaffold: boolean }> = [];
  let skippedLava = 0;
  let unloaded = 0;
  const interior = spec.protectedInterior;
  const fillDepth = Math.max(1, Math.min(6, Math.trunc(spec.fillDepth)));
  const clearHeight = Math.max(0, Math.min(6, Math.trunc(spec.clearHeight)));

  for (let x = spec.minX; x <= spec.maxX; x++) {
    for (let z = spec.minZ; z <= spec.maxZ; z++) {
      const inside = Boolean(interior
        && x >= interior.minX && x <= interior.maxX
        && z >= interior.minZ && z <= interior.maxZ);
      const y = inside ? spec.foundationY ?? spec.groundY : spec.groundY;
      if (y < (spec.minY ?? -Infinity) || y > (spec.maxY ?? Infinity)) continue;
      const shouldFill = !inside || !spec.foundationColumns || spec.foundationColumns.has(`${x},${z}`);
      if (shouldFill) {
        const topCell: Cell = { x, y, z };
        if (!inside && isInsideAnyBoundBlueprint(ctx, topCell)) {
          // Never fill inside an existing bound blueprint's 3D volume in anchors mode.
        } else {
        const topBlock = blockAtCell(bot, topCell);
        if (!topBlock) {
          unloaded++;
        } else if (topBlock.boundingBox !== 'block') {
          if (topBlock.name === 'lava' || nearLavaAt(bot, topCell)) {
            skippedLava++;
          } else {
            const below = blockAtCell(bot, { x, y: y - 1, z });
            if (inside) {
              foundationGaps.push(topCell);
            } else if (below && below.boundingBox !== 'block') {
              deepPits.push(topCell);
            } else {
              shallowPits.push(topCell);
            }
            // Scan down up to fillDepth to find a solid base; deeper chasms get a surface bridge cap at groundY.
            let solidFloorY: number | null = null;
            for (let d = 1; d <= fillDepth; d++) {
              const probeY = y - d;
              const b = blockAtCell(bot, { x, y: probeY, z });
              if (!b) break;
              if (b.name === 'lava') { solidFloorY = probeY; break; }
              if (b.boundingBox === 'block') { solidFloorY = probeY; break; }
            }
            if (solidFloorY !== null) {
              for (let fy = Math.max(solidFloorY + 1, spec.minY ?? -Infinity); fy <= y; fy++) {
                const fc: Cell = { x, y: fy, z };
                const fb = blockAtCell(bot, fc);
                if (fb && fb.boundingBox !== 'block' && fb.name !== 'lava' && !nearLavaAt(bot, fc)) {
                  fillCells.push(fc);
                }
              }
            } else {
              fillCells.push(topCell);
            }
          }
        }
        }
      }
      if (!inside && clearHeight > 0) {
        for (let wy = Math.min(y + clearHeight, spec.maxY ?? Infinity); wy > y; wy--) {
          const c: Cell = { x, y: wy, z };
          const hit = isSafeGradeShaveCell(bot, c, ctx, spec.intended);
          if (hit) shaveCells.push({ cell: c, name: hit.name, isScaffold: hit.isScaffold });
        }
      }
    }
  }
  return { foundationGaps, shallowPits, deepPits, fillCells, shaveCells, skippedLava, unloaded };
}

/** 确定性场地整平引擎：先自上而下削平松散凸起（回收土/圆石），再自下而上填平地基悬空与 1 格/深坑洼。 */
export async function gradeSiteArea(
  bot: Bot,
  spec: SiteGradeSpec,
  ctx: SkillContext,
): Promise<SiteGradeResult> {
  const plan = scanSiteGradePlan(bot, spec, ctx);
  const maxActions = Math.max(1, spec.maxActions ?? MAX_LEVEL_ACTIONS_PER_CALL);
  const deadline = Date.now() + Math.max(5_000, spec.maxDurationMs ?? MAX_LEVEL_DURATION_MS);
  const plannedTotal = Math.min(maxActions, plan.shaveCells.length + plan.fillCells.length);
  let actions = 0;
  let shaved = 0;
  let filled = 0;
  let unreachable = 0;
  const usedMaterials = new Set<string>();
  const mePos = (): { x: number; z: number } => bot.entity?.position ?? { x: spec.minX, z: spec.minZ };
  let missingFill = 0;
  // 整平期间全程锁定只步行（canDig=false, scafoldingBlocks=[]），杜绝寻路一边填坑一边挖新坑或乱垫临时脚手架。
  const releaseWalkOnly = walkOnlyPath(bot);
  try {
  // Phase 1: Shave exposed loose natural bumps top-down (reclaiming dirt/stone), dynamically picking nearest exposed target
  // and stopping immediately after MAX_SHAVE_FAIL_STREAK consecutive failures or wall-clock budget so she never paces endlessly.
  const remainingShave = [...plan.shaveCells];
  let shaveFailStreak = 0;
  while (remainingShave.length > 0 && actions < maxActions && Date.now() < deadline && shaveFailStreak < MAX_SHAVE_FAIL_STREAK) {
    checkAbort(ctx);
    const me = mePos();
    // Dynamically pick exposed highest-y, nearest block to avoid zig-zagging across the site.
    remainingShave.sort((a, b) => {
      const ea = Number(hasExposedFace(bot, a.cell));
      const eb = Number(hasExposedFace(bot, b.cell));
      if (ea !== eb) return eb - ea;
      if (a.cell.y !== b.cell.y) return b.cell.y - a.cell.y;
      return Math.hypot(a.cell.x + 0.5 - me.x, a.cell.z + 0.5 - me.z)
        - Math.hypot(b.cell.x + 0.5 - me.x, b.cell.z + 0.5 - me.z);
    });
    const item = remainingShave.shift()!;
    const c = item.cell;
    if (!hasExposedFace(bot, c)) {
      unreachable++;
      shaveFailStreak++;
      continue;
    }
    const hit = isSafeGradeShaveCell(bot, c, ctx, spec.intended);
    if (!hit) continue;
    const feet = feetOf(bot);
    // Avoid digging directly out from under our own feet over an empty drop.
    if (feet.x === c.x && feet.z === c.z && c.y === feet.y - 1 && !solidAt(bot, { x: c.x, y: c.y - 1, z: c.z })) {
      unreachable++;
      continue;
    }
    let block = blockAtCell(bot, c);
    if (!block || block.boundingBox !== 'block') continue;
    if (!hasUsableHarvestToolForBlock(bot, block)) {
      unreachable++;
      shaveFailStreak++;
      continue;
    }
    const needsWalk = typeof bot.canDigBlock === 'function'
      && (!bot.canDigBlock(block) || !interactionBlockVisible(bot, block.position));
    if (needsWalk && (bot as { pathfinder?: unknown }).pathfinder) {
      try {
        await gotoGoalOnce(bot, new GoalVisibleDigReach(bot, c), ctx, 4_000);
      } catch (err) {
        if (err instanceof Aborted) throw err;
      }
      block = blockAtCell(bot, c);
    }
    if (!block || block.boundingBox !== 'block') continue;
    if (typeof bot.canDigBlock === 'function' && !bot.canDigBlock(block)) {
      unreachable++;
      shaveFailStreak++;
      continue;
    }
    try {
      await equipToolFor(bot, block, ctx);
      await digBlock(bot, block, ctx);
      if (hit.isScaffold) forgetPersistedTemporaryScaffolds(bot, [c], ctx.scaffolds);
      shaved++;
      actions++;
      shaveFailStreak = 0;
      ctx.progress?.(actions, Math.max(1, plannedTotal));
    } catch (err) {
      if (err instanceof Aborted) throw err;
      unreachable++;
      shaveFailStreak++;
    }
  }

  // Phase 2: Fill foundation gaps & pits bottom-up using preferred or auto-picked earth/stone stock.
  const fillKeySet = new Set<string>();
  const pendingFill: Cell[] = [];
  for (const fc of plan.fillCells) {
    const k = cellKeyOf(fc);
    if (fillKeySet.has(k)) continue;
    fillKeySet.add(k);
    pendingFill.push(fc);
  }
  const skippedUnplaceable = new Set<string>();
  const approaches = new PlacementApproaches();
  let lastLayerY: number | null = null;
  let layerFailStreak = 0;
  let totalFailChunks = 0;
  const MAX_TOTAL_FILL_FAIL_CHUNKS = 8;

  while (actions < maxActions && Date.now() < deadline && totalFailChunks < MAX_TOTAL_FILL_FAIL_CHUNKS) {
    checkAbort(ctx);
    const me = mePos();
    const active = pendingFill
      .filter((c) => {
        const k = cellKeyOf(c);
        if (skippedUnplaceable.has(k)) return false;
        const b = blockAtCell(bot, c);
        return b !== null && b.boundingBox !== 'block' && b.name !== 'lava' && !nearLavaAt(bot, c);
      })
      .sort((a, b) => a.y - b.y
        || Math.hypot(a.x + 0.5 - me.x, a.z + 0.5 - me.z)
        - Math.hypot(b.x + 0.5 - me.x, b.z + 0.5 - me.z));
    if (active.length === 0) break;
    const mat = pickGradingFillMaterial(bot, spec.material, ctx);
    if (!mat) {
      missingFill = active.length;
      break;
    }
    const available = invCount(bot, (n) => matchMaterialName(bot.registry, mat, n));
    if (available <= 0) {
      missingFill = active.length;
      break;
    }
    // Keep one horizontal layer per chunk so bottom layers become references for upper layers.
    // If an unreachable cliff-bottom layer stalls after 3 failed chunks, skip the rest of that
    // unreachable layer instead of aborting upper reachable layers.
    const lowestY = active[0]!.y;
    if (lastLayerY !== lowestY) {
      lastLayerY = lowestY;
      layerFailStreak = 0;
    }
    const layerCells = active.filter((c) => c.y === lowestY);
    if (layerFailStreak >= 3) {
      for (const c of layerCells) skippedUnplaceable.add(cellKeyOf(c));
      unreachable += layerCells.length;
      continue;
    }
    const chunkSize = Math.min(16, maxActions - actions, available, layerCells.length);
    const chunk = layerCells.slice(0, chunkSize);
    const innerCtx: SkillContext = {
      ...ctx,
      progress: undefined,
      partial: undefined,
      blueprintPlacement: undefined,
    };
    try {
      await skillBuild(bot, {
        skill: 'build',
        material: mat,
        anchors: chunk.map((c) => [c.x, c.y, c.z]),
      }, innerCtx, approaches, { noPathScaffold: true });
    } catch (err) {
      if (err instanceof Aborted) throw err;
    }
    const justFilled: Cell[] = [];
    for (const c of chunk) {
      if (solidAt(bot, c)) {
        justFilled.push(c);
      } else {
        skippedUnplaceable.add(cellKeyOf(c));
      }
    }
    const chunkFilled = justFilled.length;
    if (chunkFilled > 0) {
      // 刚填平的地基/地坪格立刻晋升为永久成果并移出临时垫脚账本，杜绝后续 cleanup/寻路清理把它再挖掉。
      promoteTemporaryScaffold(bot, justFilled);
      forgetPersistedTemporaryScaffolds(bot, justFilled, ctx.scaffolds);
      usedMaterials.add(mat);
      filled += chunkFilled;
      actions += chunkFilled;
      layerFailStreak = 0;
      totalFailChunks = 0;
      ctx.progress?.(actions, Math.max(1, plannedTotal));
    } else {
      unreachable += chunk.length;
      layerFailStreak++;
      totalFailChunks++;
    }
  }
  } finally {
    releaseWalkOnly();
  }

  const after = scanSiteGradePlan(bot, spec, ctx);
  return {
    plan,
    shaved,
    filled,
    remainingShave: after.shaveCells.length,
    remainingFill: after.fillCells.length,
    ...(after.fillCells.length ? {nextFill:after.fillCells[0]} : {}),
    ...(after.shaveCells.length ? {nextShave:after.shaveCells[0]!.cell} : {}),
    missingFill,
    unreachable,
    usedMaterials: [...usedMaterials],
  };
}

/** 独立技能 level：一键整平蓝图地基+外圈地坪，或按两对角整平任意场地。 */
// structure_void columns intentionally preserve the world. A bounding rectangle
// dominated by those columns (e.g. a winding ramp) is not a flat building plot.
// A room's air, in contrast, is still part of a building's footprint.
function sparseSite(blueprint: NormalizedBlueprint): boolean {
  const [width,,depth] = blueprint.size_xyz;
  if (!blueprint.layers?.length) return false;
  let untouched = 0;
  for (let z=0; z<depth; z++) for (let x=0; x<width; x++) {
    if (blueprint.layers.every(layer => layer[z]?.[x] && isStructureVoidState(layer[z][x]))) untouched++;
  }
  return untouched * 2 > width * depth;
}

const sparseGradeHint = '蓝图多数列标为保留原地形，不能按最低层整平整个矩形。按路段核实具体坑洞，仅对需要整平的小块地面用 level anchors 指定同高两角。';

export async function skillLevelSite(
  bot: Bot,
  call: LevelCall,
  ctx: SkillContext,
): Promise<string> {
  checkAbort(ctx);
  let spec: SiteGradeSpec;
  let scopeLabel: string;
  if (call.blueprint) {
    const desk = ctx.blueprints?.();
    const site = desk?.get(call.blueprint) ?? null;
    if (!desk || !site) {
      throw new SkillBlocked(
        `蓝图「${call.blueprint}」这边没装载，没法按蓝图整平`,
        [`当前已装载：${desk?.keys().join('、') || '无'}；或改用 level anchors:[[x1,groundY,z1],[x2,groundY,z2]] 直接整平场地`],
      );
    }
    if (!site.anchor) {
      throw new SkillBlocked(
        `蓝图「${site.key}」还没绑定施工锚点，没法定位地基`,
        ['先绑定锚点，或改用 level anchors:[[x1,groundY,z1],[x2,groundY,z2]] 按坐标整平目标场地'],
      );
    }
    if (sparseSite(site.blueprint)) {
      if (call.dryRun) return '试算整平受阻：' + sparseGradeHint;
      throw new SkillBlocked(sparseGradeHint);
    }
    const anchor = site.anchor;
    const buried = call.allowBuried !== true && buriedBlueprintNote(bot, site, anchor);
    if (buried) {
      if (call.dryRun) return '试算整平受阻：' + buried;
      throw new SkillBlocked(buried);
    }
    const bbox = bboxFromAnchorSize(anchor, site.blueprint.size_xyz);
    const margin = call.margin ?? 2;
    const [minX, minY, minZ] = bbox.min;
    const [maxX, , maxZ] = bbox.max;
    const intended = new Set<string>(ctx.intended ?? []);
    const foundationColumns = new Set<string>();
    for (const step of site.plan.steps) {
      if (AIR_NAMES.has(step.item.replace(/^minecraft:/u, ''))) continue;
      for (const [wx, wy, wz] of stepWorldCells(step, anchor)) {
        intended.add(cellKeyOf({ x: wx, y: wy, z: wz }));
        if (wy === minY) foundationColumns.add(`${wx},${wz}`);
      }
    }
    // Also include doorway/interior floor columns so holes inside the house footprint at minY-1 are underpinned.
    for (let x = minX; x <= maxX; x++) {
      for (let z = minZ; z <= maxZ; z++) {
        foundationColumns.add(`${x},${z}`);
      }
    }
    spec = {
      ...blueprintGrade(site, anchor, margin),
      clearHeight: call.clearHeight ?? 3,
      fillDepth: call.fillDepth ?? 3,
      foundationColumns,
      material: call.material,
      siteKey: site.key,
      intended,
    };
    const support = spec.foundationY === spec.groundY ? '' : `，地板托底 y=${spec.foundationY}`;
    scopeLabel = `蓝图「${site.key}」地基与外圈 ${margin} 格地坪（目标地面层 y=${spec.groundY}${support}，范围 (${spec.minX},${spec.minZ})–(${spec.maxX},${spec.maxZ})）`;
  } else {
    const rawAnchors = call.anchors!;
    const a0 = resolveAt(bot, rawAnchors[0]);
    const a1 = resolveAt(bot, rawAnchors[1]);
    if (a0.y !== a1.y) {
      throw new SkillBlocked(`level 两个锚点解析后的 y 不一致（${a0.y} 与 ${a1.y}），请把两对角放在同一目标地面层 groundY`);
    }
    const minX = Math.min(a0.x, a1.x);
    const maxX = Math.max(a0.x, a1.x);
    const minZ = Math.min(a0.z, a1.z);
    const maxZ = Math.max(a0.z, a1.z);
    const area = (maxX - minX + 1) * (maxZ - minZ + 1);
    if (area > LEVEL_AREA_CAP) {
      throw new SkillBlocked(`level 区域面积 ${area} 格超过上限 ${LEVEL_AREA_CAP} 格，请分区整平`);
    }
    spec = {
      minX,
      maxX,
      minZ,
      maxZ,
      groundY: a0.y,
      clearHeight: call.clearHeight ?? 3,
      fillDepth: call.fillDepth ?? 3,
      material: call.material,
      intended: ctx.intended,
    };
    scopeLabel = `地坪 (${minX},${a0.y},${minZ})–(${maxX},${a0.y},${maxZ})（${area} 格）`;
  }

  const plan = scanSiteGradePlan(bot, spec, ctx);
  const stock = carriedGradingFillSummary(bot, spec.material);
  if (call.dryRun) {
    const parts: string[] = [];
    if (plan.foundationGaps.length > 0) parts.push(`地基悬空 ${plan.foundationGaps.length} 处`);
    if (plan.deepPits.length > 0) parts.push(`深坑 ${plan.deepPits.length} 处`);
    if (plan.shallowPits.length > 0) parts.push(`1 格浅坑 ${plan.shallowPits.length} 处`);
    if (plan.fillCells.length > 0) parts.push(`共需填方 ${plan.fillCells.length} 格`);
    if (plan.shaveCells.length > 0) parts.push(`需削平凸起/杂块 ${plan.shaveCells.length} 格`);
    if (plan.unloaded > 0) parts.push(`${plan.unloaded} 列未加载`);
    if (parts.length === 0) {
      return `试算整平${scopeLabel}：地基完整、地坪已经平整无坑洼凸起，不用动工。`;
    }
    return `试算整平${scopeLabel}：${parts.join('、')}；可用填料：${stock.text}${stock.total < plan.fillCells.length ? `（削平凸起后可再回收部分土石，若仍不够可先挖点泥土/圆石）` : '（够用）'}。没动工`;
  }

  if (plan.fillCells.length === 0 && plan.shaveCells.length === 0) {
    return `${scopeLabel}本来就平整无坑洼、无地基悬空，没有改动方块。`;
  }
  if (plan.shaveCells.length === 0 && plan.fillCells.length > 0 && stock.total === 0) {
    throw new SkillBlocked(
      `待填${cellText(plan.fillCells[0]!)}；${scopeLabel}还有 ${plan.fillCells.length} 格坑洼/地基悬空待填，但${stock.text}；先备点泥土或圆石再整平`,
      [`待填样本：${plan.fillCells.slice(0, 4).map(cellText).join('、')}`],
      'local',
      'resource-unavailable',
    );
  }

  const res = await gradeSiteArea(bot, spec, ctx);
  // The compact receipt may only retain the first 120 characters of
  // detail. Put the exact outstanding work before the general guidance.
  const outstanding = [
    res.nextFill && '待填'+cellText(res.nextFill), res.nextShave && '待削'+cellText(res.nextShave),
  ].filter(Boolean).join('、');
  const sample = outstanding ? outstanding+'；' : '';
  if (res.shaved === 0 && res.filled === 0) {
    if (res.missingFill > 0) {
      throw new SkillBlocked(
        `${sample}${scopeLabel}需要填方 ${res.missingFill} 格，但${carriedGradingFillSummary(bot, spec.material).text}`,
        [],
        'local',
        'resource-unavailable',
      );
    }
    throw new SkillBlocked(
      `${sample}整平${scopeLabel}没能推进（待削 ${res.remainingShave} 格、待填 ${res.remainingFill} 格，有 ${res.unreachable} 处够不到或贴不住）；`
      + `若是悬崖边深坑或墙内封闭底洞，请先走近坑边低处或换边整平，不要在原地重复重试同一 level`,
      plan.fillCells.slice(0, 4).map((c) => `待填样本 ${cellText(c)}`),
    );
  }

  const doneBits: string[] = [];
  if (res.shaved > 0) doneBits.push(`削平凸起/杂块 ${res.shaved} 格`);
  if (res.filled > 0) {
    const matLabel = res.usedMaterials.length > 0 ? `（用${res.usedMaterials.map(zhName).join('/')}）` : '';
    doneBits.push(`填平坑洼/地基 ${res.filled} 格${matLabel}`);
  }
  const remainBits: string[] = [];
  if (res.remainingShave > 0) remainBits.push(`剩凸起 ${res.remainingShave} 格`);
  if (res.remainingFill > 0) remainBits.push(`剩坑洼/地基 ${res.remainingFill} 格`);
  if (res.missingFill > 0) remainBits.push(`填料用完（${carriedGradingFillSummary(bot, spec.material).text}）`);
  if (remainBits.length > 0) {
    const next = res.missingFill ? '先备填料。' : res.unreachable
      ? '先用 sites 核对待处理格，换可达面或改范围，勿原样重试。' : '先核对剩余格再续作。';
    const why = `${sample}整平${scopeLabel}本趟已${doneBits.join('、')}，${remainBits.join('、')}；${next}`;
    ctx.partial?.(why);
    return why;
  }
  return `整平${scopeLabel}完成：${doneBits.join('、')}，现在地基实心且地坪平整。`;
}

/** 蓝图主体落位后快速体素核对：地基下方悬空、外圈 2 格深坑与 1 格浅坑洼、外圈残留脚手架与松散土石凸起。 */
export function auditBuiltStructureSite(
  bot: Bot,
  site: BlueprintSite,
  anchor: PositionXYZ,
  ctx?: Pick<SkillContext, 'scaffolds' | 'blueprints' | 'works'>,
  intended?: ReadonlySet<string>,
): SiteFinishAudit {
  const bbox = bboxFromAnchorSize(anchor, site.blueprint.size_xyz);
  const [minX, minY, minZ] = bbox.min;
  const [maxX, , maxZ] = bbox.max;
  if (sparseSite(site.blueprint)) return { nonRectangular:true, foundationUnsupported:[], perimeterPits:[],
    shallowPits:[], deepPits:[], perimeterClutter:[] };
  const solidKeys = intended ? new Set(intended) : new Set<string>();
  const baseFootprint = new Map<string, Cell>();
  for (const step of site.plan.steps) {
    if (AIR_NAMES.has(step.item.replace(/^minecraft:/u, ''))) continue;
    for (const [wx, wy, wz] of stepWorldCells(step, anchor)) {
      const k = cellKeyOf({ x: wx, y: wy, z: wz });
      if (!intended) solidKeys.add(k);
      if (wy === minY) baseFootprint.set(`${wx},${wz}`, { x: wx, y: wy, z: wz });
    }
  }

  const grade = blueprintGrade(site, anchor, 2);
  const foundationUnsupported: Cell[] = [];
  for (const cell of baseFootprint.values()) {
    if (cell.x < grade.minX || cell.x > grade.maxX || cell.z < grade.minZ || cell.z > grade.maxZ
      || grade.foundationY < (grade.minY ?? -Infinity) || grade.foundationY > (grade.maxY ?? Infinity)) continue;
    const below = blockAtCell(bot, { x: cell.x, y: minY - 1, z: cell.z });
    if (below && below.boundingBox !== 'block') {
      foundationUnsupported.push({ x: cell.x, y: minY - 1, z: cell.z });
    }
  }

  const shallowPits: Cell[] = [];
  const deepPits: Cell[] = [];
  const perimeterPits: Cell[] = [];
  const perimeterClutter: Array<{ cell: Cell; name: string; isScaffold: boolean }> = [];
  for (let x = grade.minX; x <= grade.maxX; x++) {
    for (let z = grade.minZ; z <= grade.maxZ; z++) {
      const inside = x >= minX && x <= maxX && z >= minZ && z <= maxZ;
      if (inside || grade.groundY < (grade.minY ?? -Infinity) || grade.groundY > (grade.maxY ?? Infinity)) continue;
      const topCell: Cell = { x, y: grade.groundY, z };
      const b1 = blockAtCell(bot, topCell);
      const b2 = blockAtCell(bot, { x, y: grade.groundY - 1, z });
      if (b1 && b1.boundingBox !== 'block' && b1.name !== 'lava' && !nearLavaAt(bot, topCell)) {
        if (b2 && b2.boundingBox !== 'block') {
          deepPits.push(topCell);
          perimeterPits.push(topCell);
        } else if (b2 && b2.boundingBox === 'block') {
          shallowPits.push(topCell);
          perimeterPits.push(topCell);
        }
      }
      for (const wy of [grade.groundY + 1, grade.groundY + 2]) {
        if (wy > (grade.maxY ?? Infinity)) continue;
        const c = { x, y: wy, z };
        if (solidKeys.has(cellKeyOf(c))) continue;
        if (isInsideAnyBoundBlueprint(ctx, c)) continue;
        const b = blockAtCell(bot, c);
        if (!b || b.boundingBox !== 'block') continue;
        if (isProtectedYardFixture(b.name)) continue;
        const isScaffold = isPersistedTemporaryScaffoldBlock(bot, b, ctx?.scaffolds);
        if (!isScaffold && ctx?.works?.has(dimensionOf(bot), c.x, c.y, c.z)) continue;
        if (!isScaffold && structureProtectionEvidence(bot, b) !== null) continue;
        if (isScaffold || PERIMETER_LOOSE_CLUTTER.has(b.name) || b.name.endsWith('_leaves')) {
          perimeterClutter.push({ cell: c, name: b.name, isScaffold });
        }
      }
    }
  }
  return { foundationUnsupported, perimeterPits, shallowPits, deepPits, perimeterClutter };
}

export function formatSiteFinishAudit(audit: SiteFinishAudit, siteKey?: string): string {
  if (audit.nonRectangular) return '[未做矩形地坪验收] ' + sparseGradeHint;
  const issues: string[] = [];
  if (audit.foundationUnsupported.length > 0) {
    const sample = audit.foundationUnsupported.slice(0, 4).map(cellText).join('、');
    issues.push(`地基悬空 ${audit.foundationUnsupported.length} 处（如 ${sample}，须向下补齐基础承托）`);
  }
  if (audit.perimeterPits.length > 0) {
    const sample = audit.perimeterPits.slice(0, 4).map(cellText).join('、');
    const detail = audit.deepPits.length > 0 && audit.shallowPits.length > 0
      ? `（含深坑 ${audit.deepPits.length}、1 格浅坑 ${audit.shallowPits.length}）`
      : audit.deepPits.length > 0
        ? `（深坑 ${audit.deepPits.length}）`
        : `（1 格坑洼 ${audit.shallowPits.length}）`;
    issues.push(`外圈 2 格低洼/深坑 ${audit.perimeterPits.length} 处${detail}（如 ${sample}，建议填平出入口与外圈地坪）`);
  }
  if (audit.perimeterClutter.length > 0) {
    const scaffolds = audit.perimeterClutter.filter(c => c.isScaffold).length;
    const sample = audit.perimeterClutter.slice(0, 4).map(c => `${cellText(c.cell)}${zhName(c.name)}`).join('、');
    issues.push(`外圈贴墙杂块/凸起 ${audit.perimeterClutter.length} 处${scaffolds > 0 ? `（含残留垫脚 ${scaffolds} 处）` : ''}（如 ${sample}）`);
  }
  if (issues.length === 0) {
    return '[地基与场地自检] 地基下方承托完整，外圈 2 格地坪基本平整无明显坑洼与贴墙杂块。';
  }
  const fixHint = siteKey
    ? ` 可直接跑 {"skill":"level","blueprint":"${siteKey}","margin":2} 一键填坑整平。`
    : ' 可用 level 技能一键填坑整平。';
  return `[地基与场地自检 — 发现未整备项] ${issues.join('；')}。${fixHint}`;
}

function formatLeadingSiteWarning(audit: SiteFinishAudit, siteKey: string): string {
  const parts: string[] = [];
  if (audit.foundationUnsupported.length > 0) parts.push(`地基悬空${audit.foundationUnsupported.length}格`);
  if (audit.perimeterPits.length >= 3 || (audit.foundationUnsupported.length > 0 && audit.perimeterPits.length > 0)) {
    parts.push(`外圈坑洼${audit.perimeterPits.length}格`);
  }
  if (audit.perimeterClutter.length >= 3) parts.push(`外圈杂块${audit.perimeterClutter.length}格`);
  if (parts.length === 0) return '';
  return `；⚠场地仍有${parts.join('/')}未整平，请备土/圆石跑 level blueprint:"${siteKey}"`;
}

async function autoGradeBlueprintPerimeter(
  bot: Bot,
  site: BlueprintSite,
  anchor: PositionXYZ,
  ctx: SkillContext,
  intended: ReadonlySet<string>,
): Promise<{ audit: SiteFinishAudit; note: string }> {
  let audit = auditBuiltStructureSite(bot, site, anchor, ctx, intended);
  const needsFill = audit.foundationUnsupported.length > 0 || audit.perimeterPits.length > 0;
  const needsShave = audit.perimeterClutter.length > 0;
  if ((!needsFill && !needsShave) || typeof bot.placeBlock !== 'function') {
    return { audit, note: '' };
  }
  if (!needsShave && !pickGradingFillMaterial(bot, undefined, ctx)) {
    return { audit, note: '' };
  }
  const bbox = bboxFromAnchorSize(anchor, site.blueprint.size_xyz);
  const [minX, , minZ] = bbox.min;
  const [maxX, , maxZ] = bbox.max;
  const foundationColumns = new Set<string>();
  for (let x = minX; x <= maxX; x++) {
    for (let z = minZ; z <= maxZ; z++) foundationColumns.add(`${x},${z}`);
  }
  try {
    const res = await gradeSiteArea(bot, {
      ...blueprintGrade(site, anchor, 2),
      clearHeight: 2,
      fillDepth: 3,
      foundationColumns,
      maxActions: 32,
      siteKey: site.key,
      intended,
    }, ctx);
    audit = auditBuiltStructureSite(bot, site, anchor, ctx, intended);
    if (res.shaved > 0 || res.filled > 0) {
      const bits: string[] = [];
      if (res.shaved > 0) bits.push(`削平凸起 ${res.shaved} 格`);
      if (res.filled > 0) bits.push(`填平地基/坑洼 ${res.filled} 格`);
      return { audit, note: `完工后已自动整平场地（${bits.join('、')}）。` };
    }
  } catch (err) {
    if (err instanceof Aborted) throw err;
  }
  return { audit, note: '' };
}

/** Promote intended building cells, then reclaim proven temporary supports around the site. */
export async function reclaimSiteScaffold(bot: Bot, ctx: SkillContext, siteKey?: string, finished = false): Promise<string> {
  promoteTemporaryScaffold(bot, ctx.intended ?? []);
  // Partial passes must not begin a second trip through the historical support list.
  // Preserve local cleanup and the ledger for an explicit sweep or verified completion.
  const hasPathfinder = finished && Boolean((bot as { pathfinder?: unknown }).pathfinder);
  return reclaimPendingTemporaryScaffold(bot, ctx, {
    move: hasPathfinder,
    stepOff: hasPathfinder,
    includePersisted: true,
    allowUnderBlueprintSolid: true,
    siteKey,
    maxRadius: 24,
  });
}

/**
 * Find non-air terrain mounds sitting inside `structure_void` cells directly above unbuilt
 * lower blueprint cells (ly+1 / ly+2). Clearing these top-down BEFORE layer ly prevents
 * sealing lower floor pockets inside enclosed dirt cavities (e.g. castle-keep-v5).
 */
export function findOverhangingVoidMounds(
  bot: Bot,
  site: BlueprintSite,
  anchor: PositionXYZ,
  diff: BlueprintDiff,
  activeMaxY: number,
  existingConflictPos: ReadonlySet<string>,
): BlueprintConflict[] {
  const [sx, sy, sz] = site.blueprint.size_xyz;
  const out: BlueprintConflict[] = [];
  const seen = new Set<string>(existingConflictPos);
  for (const step of diff.remaining) {
    if (step.y > activeMaxY || step.method.kind !== 'place' || AIR_NAMES.has(step.item.replace(/^minecraft:/u, ''))) continue;
    const needed = diff.placements[step.index] ?? [];
    for (const [lx, ly, lz] of needed) {
      for (const dy of [1, 2]) {
        const uy = ly + dy;
        if (uy >= sy || uy > activeMaxY + 1) continue;
        const aboveExpected = site.blueprint.layers[uy]?.[lz]?.[lx];
        if (!aboveExpected || !isStructureVoidState(aboveExpected)) continue;
        const pos = toWorld(anchor, [lx, uy, lz]);
        const pk = pos.join(',');
        if (seen.has(pk)) continue;
        const raw = worldStateAt(bot, { x: pos[0], y: pos[1], z: pos[2] });
        if (!raw || isAirState(raw)) continue;
        const base = blockIdOf(raw).replace(/^minecraft:/u, '');
        if (LIQUIDS.has(base) || isStorageBlock(base) || isSpawnAnchorBlock(base)) continue;
        const blk = blockAtCell(bot, { x: pos[0], y: pos[1], z: pos[2] });
        if (!blk || blk.boundingBox !== 'block' || blk.diggable === false) continue;
        seen.add(pk);
        out.push({ pos, local: [lx, uy, lz], expect: 'minecraft:air', actual: raw, kind: 'should-be-air' });
      }
    }
  }
  return out;
}

function runLiveSiteRehearsal(
  bot: Bot,
  site: BlueprintSite,
  anchor: PositionXYZ,
  ctx: SkillContext,
): BlueprintRehearsalResult | null {
  try {
    const desk = ctx.blueprints?.();
    const otherBoxes: Array<{ min: PositionXYZ; max: PositionXYZ; layers: string[][][] }> = [];
    if (desk) {
      for (const k of desk.keys()) {
        if (k === site.key) continue;
        const other = desk.get(k);
        if (!other?.anchor) continue;
        const [ax, ay, az] = other.anchor;
        const [sx, sy, sz] = other.blueprint.size_xyz;
        otherBoxes.push({ min: [ax, ay, az], max: [ax + sx - 1, ay + sy - 1, az + sz - 1], layers: other.blueprint.layers });
      }
    }
    const isProtected = (x: number, y: number, z: number): boolean => {
      for (const box of otherBoxes) {
        if (x < box.min[0] || x > box.max[0] || y < box.min[1] || y > box.max[1] || z < box.min[2] || z > box.max[2]) continue;
        const st = box.layers[y - box.min[1]]?.[z - box.min[2]]?.[x - box.min[0]];
        if (st && !isAirState(st) && !isStructureVoidState(st)) return true;
      }
      return false;
    };
    const p = bot.entity?.position;
    return rehearseBlueprintBuild(
      site.blueprint,
      anchor,
      {
        blockAt: (x, y, z) => worldStateAt(bot, { x, y, z }),
        isProtected,
        startPos: p ? [Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)] : undefined,
      },
      { key: site.key, name: site.name || site.key },
    );
  } catch {
    return null;
  }
}

/** Build compiled blueprint steps through the ordinary single-cell placement path. */
export async function skillBuildBlueprint(
  bot: Bot,
  call: BlueprintCall,
  ctx: SkillContext,
): Promise<string> {
  const desk = ctx.blueprints?.();
  const site = desk?.get(call.blueprint) ?? null;
  if (!desk || !site) {
    const direct = '单格施工用 build 的 material（背包里的方块 ID）和 anchors:[目标坐标]；'
      + '几何形状用 shape 和 anchors，box 需要两个对角坐标。blueprint 只接受已装载的设计键。';
    throw new SkillBlocked(
      `蓝图「${call.blueprint}」这边没装载,施工不了`,
      [
        direct,
        `装载着哪几份看 mc_blueprint{}(现在:${desk?.keys().join('、') || '一份都没有'})`,
        '有完整设计时可用 mc_blueprint 的 {save:{...}} 登记。',
      ],
      'local', undefined, { continue_when: direct, next_safe_read: { tool: 'mc_help', arguments: { skill: 'build' } } },
    );
  }
  const conflict = blueprintCompanionConflictText(site.key, site.plan);
  if (conflict) throw new SkillBlocked(conflict);
  const seat = call.at ? resolveAt(bot, call.at) : null;
  const anchor: PositionXYZ | null = seat
    ? [seat.x, seat.y, seat.z]
    : site.anchor;
  if (!anchor) {
    throw new SkillBlocked(
      `第一次施工「${site.key}」要给 at:蓝图 [0,0,0](最低层、最西、最北那一格)落在世界的哪一格`,
      [`这张图 ${site.blueprint.size_xyz.join('×')},往东 ${site.blueprint.size_xyz[0]} 格、`
        + `往上 ${site.blueprint.size_xyz[1]} 格、往南 ${site.blueprint.size_xyz[2]} 格铺开`],
    );
  }
  const moved = site.anchor !== null && site.anchor.some((v, i) => v !== anchor[i]);
  if (!call.dryRun && (moved || call.rebindFrom !== undefined)
    && (!site.anchor || !call.rebindFrom
      || site.anchor.some((value, index) => value !== call.rebindFrom![index]))) {
    const previous = site.anchor ? `[${site.anchor.join(',')}]` : '未绑定';
    throw new SkillBlocked(
      `蓝图「${site.key}」当前绑定锚点 ${previous}，本单锚点 [${anchor.join(',')}]；没有改绑或改动方块`,
      [
        '续建可省略 at，沿用当前绑定；at 是蓝图原点，走路站位另用 goto。',
        site.anchor
          ? `确实要换工地时，先 dryRun 核对新位置，再给 rebindFrom:${previous} 和新的 at；confirm 只确认清除冲突格。`
          : '首次施工给 at 即可；当前没有可用于 rebindFrom 的原锚点。',
      ],
    );
  }
  const started = site.startedAt === undefined ? site.anchor !== null : site.startedAt !== null;
  const firstStart = moved || !started;
  if (call.allowBuried !== true) {
    const buried = buriedBlueprintNote(bot, site, anchor);
    if (buried) {
      if (call.dryRun) return '试算施工受阻：' + buried;
      throw new SkillBlocked(buried);
    }
  }
  const needsSurvey = site.blueprint.site_mode === 'retrofit'
    && (moved || site.anchor === null || (!started && !site.survey));
  const total = site.plan.steps.length;
  const limit = call.stopAfter === undefined
    ? total
    : stepCountThroughLayer(site.plan.steps, call.stopAfter);
  let diff = readBlueprintWorld(bot, site, anchor);
  const report = blueprintEvidence(bot, ctx, site, anchor, diff);
  // Record the existing diff once. A work record is provenance, never permission
  // to clear a block or to substitute a different material in the exact grade.
  let siteCheck: import('./recovery-input.ts').SiteReadback | undefined;
  if (ctx.reportSiteCheck && site.versionId && !call.dryRun && !moved && started
      && !call.rebindFrom && !call.skipConflicts && call.stopAfter === undefined && !needsSurvey) {
    const world = readWorldIdentity(bot).key;
    const dim = dimensionOf(bot);
    siteCheck = soilConflictEvidence(site.versionId, anchor, diff.conflicts, pos => {
      const prior = ctx.works?.at?.(dim, ...pos);
      return !!world && prior?.world === world && prior.kind === 'blueprint'
        && prior.site === site.key && prior.block === 'dirt' && !!site.startedAt && prior.at >= site.startedAt;
    });
    if (siteCheck) ctx.reportSiteCheck(siteCheck);
  }
  const observeRemaining = (): void => {
    if (site.versionId) desk.observeRemaining?.(site.key, site.versionId, anchor,
      diff.remaining.map((step) => step.index), diff.placements, diff.unknown === 0);
  };
  observeRemaining();
  const head = `「${site.key}」${site.name ? `「${site.name}」` : ''}`
    + `(${site.versionId ? `版本 ${site.versionId}，` : ''}${site.blueprint.size_xyz.join('×')},共 ${total} 步 / ${site.plan.placeCells} 格,`
    + `锚点 ${cellText({ x: anchor[0], y: anchor[1], z: anchor[2] })})`;
  const unknownNote = diff.unknown > 0
    ? `;${diff.unknown} 格区块没加载,读不到——这几格既没算已建也没算还缺`
    : '';
  const conflictNote = diff.conflicts.length > 0
    ? `冲突 ${diff.conflictCounts['wrong-block'] + diff.conflictCounts['should-be-air']} 格`
      + `(${diff.conflicts.slice(0, 3).map((c) =>
        `${cellText({ x: c.pos[0], y: c.pos[1], z: c.pos[2] })} 现在是${blockStateLabel(c.actual)}`
          + `${c.kind === 'should-be-air' ? ',那儿该空着' : `,该是${blockStateLabel(c.expect)}`}`)
        .join('、')})`
    : '没有冲突格';

  // ── 试算:不动工,只把账摊开 ────────────────────────────────────────────
  if (call.dryRun) {
    report('trial');
    const todo = remainingPlacementBillSteps(diff.remaining.filter((s) => s.index < limit), diff.placements);
    const carried = carriedTally(bot);
    const stored = desk.stored();
    const bill = billForSteps(todo, { carried, stored });
    const overlaps = findOverlappingBoundBlueprints(desk, site.key, anchor, site.blueprint.size_xyz);
    const overlapWarning = overlaps.length > 0
      ? `⚠ 选址重叠预警：当前锚点 [${anchor.join(',')}]（范围 [${anchor[0]},${anchor[1]},${anchor[2]}]..[${anchor[0] + site.blueprint.size_xyz[0] - 1},${anchor[1] + site.blueprint.size_xyz[1] - 1},${anchor[2] + site.blueprint.size_xyz[2] - 1}]）与已有已绑定蓝图重叠：`
        + overlaps.slice(0, 3).map((o) => `「${o.key}」[${o.min.join(',')}]..[${o.max.join(',')}]`).join('、')
        + `。建筑模式会保护已有蓝图结构格不被清场拆除；请把新蓝图锚点移出上述范围外空地（例如 x >= ${Math.max(...overlaps.map((o) => o.max[0])) + 2} 或 z >= ${Math.max(...overlaps.map((o) => o.max[2])) + 2}），或确实要替换时先拆旧建筑/加 skipConflicts:true。`
      : '';
    const rehearsal = diff.unknown === 0 ? runLiveSiteRehearsal(bot, site, anchor, ctx) : null;
    const lines = [
      `试算${head}:已经对上 ${diff.matched} 格,还差 ${diff.missing} 格(${todo.length} 步)`
        + `;${conflictNote}${unknownNote}。`,
      overlapWarning,
      groundMaterialHint(site.key, diff.conflicts),
      rehearsal ? rehearsal.summary : '',
      `料:${blueprintBillText(todo, carried, stored,
        ctx.chests ? { chests: ctx.chests, dimension: dimensionOf(bot) } : undefined)}。`,
      `${reachText(todo, bill.reachableSteps, total, total - diff.remaining.length)}`
        + `${bill.reachableStepsWithStored > bill.reachableSteps
          ? `;若容器历史库存仍在且已取到随身，材料试算可到第 ${total - diff.remaining.length + bill.reachableStepsWithStored} 步` : ''}。`,
      call.stopAfter === undefined ? '' : `这一单只施工到第 ${call.stopAfter} 层(前 ${limit} 步)。`,
      site.blueprint.site_mode === 'new'
        ? diff.conflicts.length > 0
          ? `这是新建工地;那 ${diff.conflicts.length} 个冲突格须审阅后带 confirm:true 才会清掉并施工。`
          : '这是新建工地;现场没有冲突格。'
        : needsSurvey
          ? '这是改造工地;第一次真实调用只保存现场探测,不会改方块。'
          : diff.conflicts.length > 0
            ? '这是改造工地;冲突须审阅后带 confirm:true 才会清掉并施工。'
            : '这是改造工地;初探已经完成,现场没有需要确认的冲突。',
      firstStart ? '这个世界里还没正式开工,动工时会把这个锚点记进施工绑定。' : '',
      moved ? `当前绑定 [${site.anchor!.join(',')}]；正式改绑须给 rebindFrom:[${site.anchor!.join(',')}]，进度重新计算。` : '',
      // 图外现场才决定得了的前提(作物下的耕地、门下的地基):试算是她动工前唯一一次核对的机会
      site.plan.advisories.length > 0
        ? `这几条得靠现场满足(编译期看不见工地):\n${renderBlueprintAdvisories(site.plan.advisories)}`
        : '',
    ].filter(Boolean);
    const map = renderLayerMap(site.blueprint);
    const rows = map.layers.reduce((n, l) => n + l.rows.length + 1, map.legend.length + 1);
    if (rows <= BLUEPRINT_MAP_ROWS) {
      lines.push('逐层图(`.`=空气,行是北→南,列是西→东):');
      lines.push(...map.legend.map((l) => `  ${l.char} = ${l.state}(${l.cells} 格)`));
      for (const layer of map.layers) {
        lines.push(`  第 ${layer.y} 层(${layer.nonAirCells} 格):`);
        lines.push(...layer.rows.map((r) => `    ${r}`));
      }
    } else {
      lines.push(`这张图 ${map.layers.length} 层,逐层图打出来 ${rows} 行,太长了没打。`);
    }
    return `${lines.join('\n')}\n没动工`;
  }

  // ── 改造初探与清场 ──────────────────────────────────────────────────────
  if (needsSurvey) {
    const survey = surveyFromDiff(diff);
    desk.survey(site.key, anchor, survey);
    const conflicts = survey.wrongBlock + survey.shouldBeAir;
    const trivialRetrofit = call.confirm === true && diff.unknown === 0
      && diff.conflicts.every((c) => isReplaceableClutter(c.actual));
    if (!trivialRetrofit) {
      const nextAction = conflicts > 0
        ? `请审阅冲突后用 {"skill":"build","blueprint":"${site.key}","confirm":true} 清场并正式施工`
        : `请再用 {"skill":"build","blueprint":"${site.key}"} 正式开工放置`;
      report('readback');
      const partialSummary = `「${site.key}」⚠尚未开工（仅保存初始探测，0 格已放，绝对不是施工完成！）：`
        + `待施工 ${survey.missing} 格、冲突 ${conflicts} 格；${nextAction}`;
      ctx.partial?.(partialSummary);
      return [
        `${partialSummary}。`,
        `${head}: 已符合 ${survey.matched} 格,待施工 ${survey.missing} 格,冲突 ${conflicts} 格`
          + `${survey.unknown > 0 ? `,另有 ${survey.unknown} 格区块没加载` : ''}（这一次没有改动任何方块）。`,
        survey.samples.length > 0 ? `冲突样本:${survey.samples.join('、')}。` : '',
        conflicts > 0
          ? '先审阅现场；接受清掉这些冲突格就用同一锚点再 build 并带 confirm:true，'
            + '要保留现场就按探测结果修订设计，用同一个键重新 save。'
          : '现场没有冲突；用同一锚点再 build 就会正式施工。',
      ].filter(Boolean).join('\n');
    }
  }

  if (diff.unknown > 0) {
    report('blocked');
    throw new SkillBlocked(`${head}有 ${diff.unknown} 格区块没加载,不能安全清场或施工`);
  }
  const activeMaxY = call.stopAfter === undefined ? Number.POSITIVE_INFINITY : call.stopAfter + 1;
  const rawActiveConflicts = diff.conflicts.filter((c) => c.local[1] <= activeMaxY);
  const voidMounds = site.blueprint.site_mode === 'new'
    ? findOverhangingVoidMounds(
      bot, site, anchor, diff, activeMaxY,
      new Set(rawActiveConflicts.map((c) => c.pos.join(','))),
    )
    : [];
  const activeConflicts = voidMounds.length > 0 ? [...rawActiveConflicts, ...voidMounds] : rawActiveConflicts;
  const higherLayerConflicts = diff.conflicts.length - rawActiveConflicts.length;
  const conflictTotal = activeConflicts.length;
  const isAutoSweepableConflict = (c: BlueprintConflict): boolean => {
    if (isReplaceableClutter(c.actual)) return true;
    const block = blockAtCell(bot, { x: c.pos[0], y: c.pos[1], z: c.pos[2] });
    if (!block) return false;
    if (isStorageBlock(block.name) || isSpawnAnchorBlock(block.name) || LIQUIDS.has(block.name)) return false;
    return isTemporaryScaffoldBlock(bot, block) || isPersistedTemporaryScaffoldBlock(bot, block, ctx.scaffolds);
  };
  const pureClutter = conflictTotal > 0
    && site.blueprint.site_mode === 'new'
    && activeConflicts.every((c) => isAutoSweepableConflict(c));
  // 所有工地模式均对清除既有结构冲突格执行确认闸；新建工地纯地表轻植被/薄雪/藤蔓/本人临时垫脚可自动清场。
  /** 她显式要跳过的非轻植被结构冲突格:不清场、不拦,放置阶段自然绕过它们；薄雪/藤蔓/本人临时垫脚仍自动清掉 */
  const skipped = conflictTotal > 0 && call.skipConflicts === true
    ? activeConflicts.filter((c) => !isAutoSweepableConflict(c))
    : [];
  const skippedCells = new Set(skipped.map(conflict => conflict.pos.join(',')));
  const retainedPlacements = new Map<number, PositionXYZ[]>();
  // Skipping conflicts is never permission to displace water or right-click an occupied cell.
  const occupiedCompanionSteps = new Set(site.plan.checks
    .filter(check => skippedCells.has(toWorld(anchor, check.pos).join(',')))
    .map(check => check.mainStep));
  if (skipped.length) {
    const waterCells = new Set(skipped.filter(waterDisplacement).map(c => c.pos.join(',')));
    for (const step of diff.remaining) {
      // A merged step can already match in part. Only defer it if every
      // remaining target is an explicitly retained conflict.
      if (step.method.kind === 'place') {
        const targets = diff.placements[step.index]?.map(local => toWorld(anchor, local));
        if (targets?.length && targets.every(pos => skippedCells.has(pos.join(',')))) {
          retainedPlacements.set(step.index, targets);
        }
      }
      if (stepWorldCells(step, anchor).some(pos => skippedCells.has(pos.join(','))
        && (step.method.kind === 'use' || waterCells.has(pos.join(','))))) occupiedCompanionSteps.add(step.index);
    }
  }
  if (conflictTotal > 0 && skipped.length === 0 && call.confirm !== true && !pureClutter) {
    report('blocked');
    const activeSurvey = surveyFromDiff({ ...diff, conflicts: activeConflicts });
    const sample = activeSurvey.samples.slice(0, 2).join('、');
    const higherNote = higherLayerConflicts > 0
      ? `（另有 ${higherLayerConflicts} 个位于更高层的冲突留待后续层再处理）` : '';
    throw new SkillBlocked(
      `${head}${call.stopAfter === undefined ? '的现场' : `第 0–${activeMaxY} 层施工区`}比蓝图多出 ${conflictTotal} 个冲突格;没有自动清掉${higherNote}${sample ? '。' + sample : ''}${groundMaterialHint(site.key, activeConflicts)}`,
      [
        ...activeSurvey.samples,
        '接受清掉这些格就原调用加 confirm:true;'
        + '只想先把能放的放上就加 skipConflicts:true;要保留它们就修订设计并同键重新 save',
      ],
    );
  }

  const intended = ctx.intended ??= new Set<string>();
  for (const step of site.plan.steps) {
    if (AIR_NAMES.has(step.item.replace(/^minecraft:/, ''))) continue;
    for (const [x, y, z] of stepWorldCells(step, anchor)) intended.add(cellKeyOf({ x, y, z }));
  }
  promoteTemporaryScaffold(bot, intended);

  let cleared = 0;
  let effectiveLimit = limit;
  let canopyDeferNote = '';
  const confirmedClearCells = new Set<string>();
  const pendingChannel = new Map<string, BlueprintConflict>();
  let clearing: readonly BlueprintConflict[] | null = null;
  ctx.progressDetail = () => clearing
    ? `蓝图清场阶段，原点 (${anchor.join(', ')})；${conflictReadback(bot, clearing)}；尚未开始放置蓝图`
    : `蓝图放置阶段，原点 (${anchor.join(', ')})`;
  if (conflictTotal > 0 && skipped.length === 0) {
    const clearWorldKey = readWorldIdentity(bot).key;
    if (call.confirm === true && clearWorldKey) {
      ctx.works?.claimLegacyWorld(dimensionOf(bot), clearWorldKey, new Set([site.key]));
      const [sx, sy, sz] = site.blueprint.size_xyz;
      ctx.works?.claimLegacyInBox(dimensionOf(bot), clearWorldKey, anchor, [anchor[0] + sx - 1, anchor[1] + sy - 1, anchor[2] + sz - 1]);
    }
    const originalConflicts = [...activeConflicts];
    clearing = originalConflicts;
    /** 清场每一段自己说了什么;受阻时并进外层文案,不然「没动它」这类原因就没了 */
    const clearNotes: string[] = [];
    const said = (): string[] => {
      const seen = [...new Set(clearNotes)];
      if (seen.length <= CLEAR_NOTE_CAP) return seen;
      const rest = seen.slice(CLEAR_NOTE_CAP);
      const kinds = CLEAR_BLOCK_MARKS.filter((m) => rest.some((n) => n.includes(m))).length;
      return [
        ...seen.slice(0, CLEAR_NOTE_CAP),
        `另外 ${rest.length} 段清场回执略去${kinds > 0 ? `,含 ${kinds} 类没展示的受阻原因` : ''}`,
      ];
    };
    const clear = async (targets: readonly BlueprintConflict[]): Promise<void> => {
      try {
        await clearBlueprintConflicts(bot, targets, ctx, clearNotes, {
          siteKey: site.key,
          confirmed: call.confirm === true,
        });
      } catch (err) {
        if (err instanceof Aborted) throw err;
        try { await reclaimSiteScaffold(bot, ctx, site.key); } catch {}
        const reading = `${conflictReadback(bot, originalConflicts)}；尚未开始放置蓝图。`;
        throw new SkillBlocked(
          `蓝图清场尚未完成，当前清理段受阻：${(err as Error).message}`,
          [reading, ...said(), ...(err instanceof SkillBlocked ? err.scene : [])],
          err instanceof SkillBlocked ? err.source : 'local',
          err instanceof SkillBlocked ? err.code : undefined,
        );
      }
    };
    const before = new Set(activeConflicts.map((c) => c.pos.join(',')));
    await clear(activeConflicts);
    const deferredWater = (c: BlueprintConflict) => call.confirm === true && waterDisplacement(c)
      && c.local[1] <= (call.stopAfter ?? Infinity);
    cleared = activeConflicts.filter(c => !deferredWater(c)).length;
    diff = readBlueprintWorld(bot, site, anchor);
    observeRemaining();
    // A plug inside a channel is easier to access from a repaired bank. Only
    // defer the identical, explicitly confirmed obstruction, never a new occupant.
    const original = new Map(originalConflicts.map(c => [c.pos.join(','), c]));
    const needsEarlyClear = (c: BlueprintConflict): boolean => {
      if (c.local[1] > activeMaxY || deferredWater(c)) return false;
      const old = original.get(c.pos.join(','));
      if (call.confirm === true && old && old.actual === c.actual && c.kind === 'wrong-block'
          && blockIdOf(c.expect) === 'minecraft:water' && !LIQUIDS.has(blockIdOf(c.actual).replace(/^minecraft:/u,''))
          && !isStorageBlock(c.actual.replace(/^minecraft:/u,'')) && !isSpawnAnchorBlock(c.actual.replace(/^minecraft:/u,''))) {
        pendingChannel.set(c.pos.join(','), c);
        return false;
      }
      return true;
    };
    let remainingActive = diff.conflicts.filter(needsEarlyClear);
    let left = remainingActive.length;
    // 可容忍的剩余冲突须全部为清场期间新出现的格，数量不超过 CLEAR_RESIDUE_CAP。
    const fresh = remainingActive.every((c) => !before.has(c.pos.join(',')));
    if (left > 0 && left <= CLEAR_RESIDUE_CAP && fresh && diff.unknown === 0) {
      await clear(remainingActive);
      cleared += left;
      diff = readBlueprintWorld(bot, site, anchor);
      observeRemaining();
      remainingActive = diff.conflicts.filter(needsEarlyClear);
      left = remainingActive.length;
    }
    cleared = Math.max(0, cleared - left - pendingChannel.size);
    if (diff.unknown > 0) {
      throw new SkillBlocked(
        `清场后回读仍有 ${left} 个冲突格、${diff.unknown} 格读不到,没有开始放置`,
        [...conflictCellLines(remainingActive), ...said()],
      );
    }
    if (left > 0) {
      const doneBefore = new Set(diff.doneSteps);
      const placeStepCells = new Set<string>();
      const unbuiltByCol = new Map<string, number>();
      for (const s of site.plan.steps) {
        if (s.index >= effectiveLimit || doneBefore.has(s.index) || s.method.kind !== 'place') continue;
        for (const pos of stepWorldCells(s, anchor)) {
          placeStepCells.add(cellKeyOf({ x: pos[0], y: pos[1], z: pos[2] }));
          const colKey = `${pos[0]},${pos[2]}`;
          const prev = unbuiltByCol.get(colKey);
          if (prev === undefined || pos[1] < prev) unbuiltByCol.set(colKey, pos[1]);
        }
      }
      const hasRemainingPlaceSteps = site.plan.steps.some((s) => s.index < effectiveLimit && !doneBefore.has(s.index));
      const canClearDuringPlace = remainingActive.every((c) => {
        const lowestMissingY = unbuiltByCol.get(`${c.pos[0]},${c.pos[2]}`);
        if (lowestMissingY !== undefined && c.pos[1] > lowestMissingY && c.pos[1] <= lowestMissingY + 2
          && !isAutoSweepableConflict(c)) {
          return false;
        }
        if (c.kind === 'should-be-air') {
          return hasRemainingPlaceSteps && isAutoSweepableConflict(c);
        }
        if (c.kind !== 'wrong-block') return false;
        const k = cellKeyOf({ x: c.pos[0], y: c.pos[1], z: c.pos[2] });
        if (!placeStepCells.has(k)) return false;
        if (isAutoSweepableConflict(c)) return true;
        if (call.confirm !== true) return false;
        const base = blockIdOf(c.actual).replace(/^minecraft:/u, '');
        if (LIQUIDS.has(base) || isStorageBlock(base) || isSpawnAnchorBlock(base)) return false;
        const b = blockAtCell(bot, { x: c.pos[0], y: c.pos[1], z: c.pos[2] });
        return b !== null && breakPermissionNote(bot, b) === null;
      });
      const minConflictLocalY = call.stopAfter === undefined
        ? Math.min(...remainingActive.map((c) => c.local[1]))
        : -1;
      const lowerLimit = minConflictLocalY >= 2 ? stepCountThroughLayer(site.plan.steps, minConflictLocalY - 1) : 0;
      const cappedLimit = Math.min(limit, lowerLimit);
      const carriedNow = carriedTally(bot);
      const hasActionableLowerTodo = minConflictLocalY >= 2 && cappedLimit > 0
        && site.plan.steps.some((s) => s.index < cappedLimit && !doneBefore.has(s.index)
          && (s.method.kind !== 'place' || (carriedNow[s.item] ?? 0) > 0));
      if (canClearDuringPlace) {
        const deferredWildAir: BlueprintConflict[] = [];
        for (const c of remainingActive) {
          if (c.kind === 'should-be-air') {
            deferredWildAir.push(c);
          } else {
            confirmedClearCells.add(cellKeyOf({ x: c.pos[0], y: c.pos[1], z: c.pos[2] }));
          }
        }
        if (deferredWildAir.length > 0) {
          const sample = conflictCellLines(deferredWildAir).slice(0, 3).join('；');
          canopyDeferNote = `另有 ${deferredWildAir.length} 格空气位暂挂着自然藤蔓/薄雪/垫脚（${sample}），本趟先继续砌主体，靠近或登顶后一并清掉。`;
        }
      } else if (hasActionableLowerTodo) {
        effectiveLimit = cappedLimit;
        canopyDeferNote = `高层（第 ${minConflictLocalY} 层及以上）还有 ${left} 个冲突格暂够不到，本趟先完成第 0–${minConflictLocalY - 1} 层施工；搭起墙体后再原调用续建并清高层封顶。`;
      } else {
        const sample = conflictCellLines(remainingActive).slice(0, 3).join('；');
        const curFeetY = feetOf(bot).y;
        const minConflictWorldY = Math.min(...remainingActive.map((c) => c.pos[1]));
        const heightHint = minConflictWorldY - curFeetY >= 3
          ? `（当前脚格 y=${curFeetY}，冲突格在 y=${minConflictWorldY}，先登上相应楼层/屋顶靠近后再清）`
          : '';
        report('blocked', diff);
        throw new SkillBlocked(
          `${head}清场后回读仍有 ${left} 个冲突格(${sample})、${diff.unknown} 格读不到,没有开始放置${heightHint}${groundMaterialHint(site.key,remainingActive)}；若要保留这些格先完工其余部分可加 skipConflicts:true`,
          [...conflictCellLines(remainingActive), ...said()],
        );
      }
    }
  }
  clearing = null;

  /** 她要跳过的那些格:回执点名,别让「跳过了」成为她要自己猜的事 */
  const skipNote = skipped.length === 0
    ? ''
    : `按你说的跳过了 ${skipped.length} 个冲突格,它们原样留着:`
      + `${conflictCellLines(skipped).join(';')}。`;

  // ── 开工 ────────────────────────────────────────────────────────────────
  let bound = !firstStart;
  const ensureBound = (): void => {
    if (bound) return;
    desk.bind(site.key, anchor);
    bound = true;
  };
  const done = new Set(diff.doneSteps);
  const todo = site.plan.steps.filter((s) => s.index < effectiveLimit && !done.has(s.index));
  // Reorder same-layer steps using SimWorld retreating-front choreography so interior corners build before exits.
  if (todo.length > 1) {
    const rehearsal = runLiveSiteRehearsal(bot, site, anchor, ctx);
    if (rehearsal && rehearsal.orderedBuildCells.length > 0) {
      const rankByCell = new Map<string, number>();
      for (const [idx, [lx, ly, lz]] of rehearsal.orderedBuildCells.entries()) {
        rankByCell.set(`${lx},${ly},${lz}`, idx);
      }
      const stepRank = (step: BlueprintStep): number => {
        let best = Number.POSITIVE_INFINITY;
        for (let y = step.from[1]; y <= step.to[1]; y++) {
          for (let z = step.from[2]; z <= step.to[2]; z++) {
            for (let x = step.from[0]; x <= step.to[0]; x++) {
              const r = rankByCell.get(`${x},${y},${z}`);
              if (r !== undefined && r < best) best = r;
            }
          }
        }
        return best;
      };
      // Preserve strict Y-layer order while reordering within each layer by retreating-front rank.
      const ranks = new Map<number, number>(todo.map((s) => [s.index, stepRank(s)]));
      todo.sort((a, b) => {
        if (a.y !== b.y) return a.y - b.y;
        // Rehearsal may optimize footing but may never pour before building the edges.
        const fluid = (s: BlueprintStep) => Number(s.item === 'water_bucket' || s.item === 'lava_bucket');
        if (fluid(a) !== fluid(b)) return fluid(a) - fluid(b);
        const ra = ranks.get(a.index) ?? Number.POSITIVE_INFINITY;
        const rb = ranks.get(b.index) ?? Number.POSITIVE_INFINITY;
        if (ra !== rb) return ra - rb;
        return a.index - b.index;
      });
    }
  }
  if (todo.length === 0 || cleared > 0) ensureBound();
  observeRemaining();
  const cursorOf = (): number => {
    let n = 0;
    while (done.has(n)) n++;
    return n;
  };
  if (todo.length === 0) {
    desk.progress(site.key, cursorOf(), {
      doneSteps: done.size,
      matchedCells: diff.matched,
      totalCells: site.plan.placeCells,
    });
    const whole = effectiveLimit >= total;
    const roadmark = firstStart && bound
      ? '我已经把开工位置写入施工绑定；现在我要用 mc_map 的 set 给这处工地登记名字和锚点，免得之后忘了在哪。'
      : '';
    const reclaimedDone = await reclaimSiteScaffold(bot, ctx, site.key,
      whole && !diff.unknown && !diff.remaining.length && diff.matched === site.plan.placeCells);
    let exactDiff = whole
      ? diffBlueprint(site.blueprint, site.plan, anchor, (x, y, z) => worldStateAt(bot, { x, y, z }), { sampleLimit: 64 })
      : null;
    let todoZeroSweepNote = '';
    if (whole && exactDiff && exactDiff.missing === 0
      && exactDiff.conflictCounts['wrong-block'] === 0 && exactDiff.unknown === 0
      && exactDiff.conflictCounts['should-be-air'] > 0) {
      const sweepableExtras = exactDiff.conflicts
        .filter((c) => c.kind === 'should-be-air' && isAutoSweepableConflict(c))
        .slice(0, 64);
      if (sweepableExtras.length > 0) {
        try {
          const sweepNotes: string[] = [];
          await clearBlueprintConflicts(bot, sweepableExtras, ctx, sweepNotes, { siteKey: site.key, confirmed: false });
          exactDiff = diffBlueprint(site.blueprint, site.plan, anchor, (x, y, z) => worldStateAt(bot, { x, y, z }), { sampleLimit: 64 });
          const freshSnow = exactDiff.missing === 0 && exactDiff.conflictCounts['wrong-block'] === 0
            ? exactDiff.conflicts.filter((c) => c.kind === 'should-be-air' && isReplaceableClutter(c.actual))
            : [];
          if (freshSnow.length > 0 && freshSnow.length <= 8) {
            await clearBlueprintConflicts(bot, freshSnow, ctx, sweepNotes, { siteKey: site.key, confirmed: false });
            exactDiff = diffBlueprint(site.blueprint, site.plan, anchor, (x, y, z) => worldStateAt(bot, { x, y, z }), { sampleLimit: 64 });
          }
          todoZeroSweepNote = `完工前已自动清扫 ${sweepableExtras.length} 格残留薄雪/藤蔓/临时垫脚。`;
        } catch (err) {
          if (err instanceof Aborted) throw err;
        }
      }
    }
    const deltaNote = report(cleared === 0 && !todoZeroSweepNote && !diff.unknown && !diff.remaining.length && !diff.conflicts.length
      ? 'already_matched' : 'readback', exactDiff ?? undefined);
    const extraCount = exactDiff ? exactDiff.conflictCounts['should-be-air'] : 0;
    const wrongCount = exactDiff ? exactDiff.conflictCounts['wrong-block'] : 0;
    const missingCount = exactDiff ? exactDiff.missing : 0;
    const unknownCount = exactDiff ? exactDiff.unknown : 0;
    const exactMatch = !whole || (extraCount === 0 && wrongCount === 0 && missingCount === 0 && unknownCount === 0);
    if (siteCheck && whole && exactMatch && exactDiff && !exactDiff.grassSupports
      && exactDiff.matched === site.plan.placeCells) ctx.reportSiteCheck?.({...siteCheck, exact:true});
    if (whole && !exactMatch && exactDiff) {
      const sampleText = exactDiff.conflicts.slice(0, 5)
        .map((c) => `(${c.pos.join(',')})现为${c.actual}应为${c.expect}`)
        .join('；');
      const mismatchMsg = `未达到逐格完全匹配（多一格少一格都不算完工）：少 ${missingCount} 格、错 ${wrongCount} 格、多 ${extraCount} 格${unknownCount > 0 ? `、未加载 ${unknownCount} 格` : ''}`
        + (sampleText ? `；差异样本：${sampleText}` : '')
        + '。请继续用 build confirm:true 清掉多余/错块或补齐缺格，直至 0 差异才算完工。';
      ctx.partial?.(mismatchMsg);
      return [
        `${head}:主体放置步骤虽已对齐，但整图逐格核对尚未完全匹配（${mismatchMsg}）`,
        todoZeroSweepNote,
        deltaNote,
        skipNote,
        reclaimedDone,
        roadmark,
      ].filter(Boolean).join('\n');
    }
    const gradedDone = whole
      ? await autoGradeBlueprintPerimeter(bot, site, anchor, ctx, intended)
      : null;
    const siteAudit = gradedDone ? formatSiteFinishAudit(gradedDone.audit, site.key) : '';
    const leadingWarn = gradedDone ? formatLeadingSiteWarning(gradedDone.audit, site.key) : '';
    const reviewDone = whole ? formatPostBuildReviewHint(site.key, bboxFromAnchorSize(anchor, site.blueprint.size_xyz)) : '';
    return [
      `${head}:${whole ? (exactDiff?.grassSupports ? '整张图功能验收通过（含 ' + exactDiff.grassSupports + ' 格自然长草的农田土基，非逐格同材质）' : '整张图已经跟世界逐格完全匹配（0 少、0 错、0 多）') : `到第 ${call.stopAfter} 层这一段已经跟世界对上了`},`
        + `没有要补或要清的格${cleared > 0 ? `;我这次清掉了 ${cleared} 个冲突格,清场完成` : ';我没有改动方块'}${leadingWarn}。`,
      todoZeroSweepNote,
      skipNote,
      reclaimedDone,
      deltaNote,
      gradedDone?.note ?? '',
      siteAudit,
      reviewDone,
      roadmark,
    ].filter(Boolean).join('\n');
  }

  const actionable = retainedPlacements.size ? todo.filter(step => !retainedPlacements.has(step.index)) : todo;
  // 开工前检查底层地基下方（y = anchor[1] - 1）是否有悬空洞：手头有土/圆石时自动补实最多 24 格，避免墙体凌空起建。
  let underpinNote = '';
  if (typeof bot.placeBlock === 'function' && pickGradingFillMaterial(bot, undefined, ctx)) {
    const layer0Cols = new Set<string>();
    for (const step of actionable) {
      if (AIR_NAMES.has(step.item.replace(/^minecraft:/u, ''))) continue;
      for (const [wx, wy, wz] of stepWorldCells(step, anchor)) {
        if (wy === anchor[1]) layer0Cols.add(`${wx},${wz}`);
      }
    }
    if (layer0Cols.size > 0) {
      const bbox0 = bboxFromAnchorSize(anchor, site.blueprint.size_xyz);
      const [bMinX, bMinY, bMinZ] = bbox0.min;
      const [bMaxX, , bMaxZ] = bbox0.max;
      const prePlan = scanSiteGradePlan(bot, {
        minX: bMinX,
        maxX: bMaxX,
        minZ: bMinZ,
        maxZ: bMaxZ,
        groundY: bMinY - 1,
        clearHeight: 0,
        fillDepth: 3,
        protectedInterior: { minX: bMinX, maxX: bMaxX, minZ: bMinZ, maxZ: bMaxZ },
        foundationColumns: layer0Cols,
        intended,
      }, ctx);
      if (prePlan.fillCells.length > 0) {
        try {
          const under = await gradeSiteArea(bot, {
            minX: bMinX,
            maxX: bMaxX,
            minZ: bMinZ,
            maxZ: bMaxZ,
            groundY: bMinY - 1,
            clearHeight: 0,
            fillDepth: 3,
            protectedInterior: { minX: bMinX, maxX: bMaxX, minZ: bMinZ, maxZ: bMaxZ },
            foundationColumns: layer0Cols,
            maxActions: 24,
            siteKey: site.key,
            intended,
          }, ctx);
          if (under.filled > 0) {
            underpinNote = `开工前已自动补实 ${under.filled} 格地基悬空。`;
          }
        } catch (err) {
          if (err instanceof Aborted) throw err;
        }
      }
    }
  }

  // Late repairs use the measured cells, never a cursor prefix or the bounding
  // box of a partly complete run. Large/coupled plans retain their normal order.
  // A revision can retain a built site while requiring a fresh binding.
  // Only reuse its surveyed geometry. ensureBound still runs before placement.
  const continuation = !moved && !!site.anchor && site.protectExisting && diff.matched > 0;
  const units = !firstStart || continuation ? constructionUnits(bot, diff, anchor, todo, site.plan.checks) : undefined;
  const ordered = units && orderUnits(units, carriedTally(bot));
  const schedule = ordered?.map(unit => unit.step) ?? todo;
  const skippedUnit = (step: BlueprintStep) => !!ordered && skippedCells.has(toWorld(anchor, step.from).join(','));
  const versionId = site.versionId;
  const retryScene = () => versionId ? blueprintRetries.capture(bot, {
    scope: JSON.stringify(ctx.search?.scope()),
    key: site.key,
    versionId,
    anchor,
    limit: effectiveLimit,
    mode: JSON.stringify([Boolean(call.confirm), Boolean(call.skipConflicts), ctx.policy?.get(), desk.retryResourceState?.()]),
    steps: ordered ? schedule.filter(s => !skippedUnit(s)) : actionable.slice(0, BLUEPRINT_FAIL_STREAK),
    stock: carriedTally(bot),
  }) : null;
  const before = cleared === 0 ? retryScene() : null;
  const previous = blueprintRetries.previous(bot, before);
  if (previous) throw new SkillBlocked(`蓝图这段的现场和材料暂未变化（上次受阻：${previous}）；先补齐条件或换步再试。`, [previous]);

  let placed = 0;
  /** 这一趟做成的是哪几步(索引);回执要点名,不然 placed 与 cursor 两个数读起来自相矛盾 */
  const placedSteps: number[] = [];
  /** 提前收工的理由;空串 = 这一趟把 todo 走完了 */
  let halt = '';
  /** 没推进的那些步:一步一条,收工时全报出来 */
  const failures: Array<{ index: number; text: string }> = [];
  const missingMaterialItems = new Set<string>();
  /** 本趟在较低层失败的 (x,z) 列及最低未完成世界高度：避免后续更高层步骤直接封顶锁死底层空洞。 */
  const failedLowerCols = new Map<string, number>();
  let streak = 0;
  const approaches = new PlacementApproaches();
  const failedCells = new Set<string>();
  const inScope = captureTemporaryScaffoldScope(bot);
  let unitFailures = 0;
  const stepCounted = new Set<number>();
  for (const [todoIndex, step] of schedule.entries()) {
    checkAbort(ctx);
    const unit = ordered?.[todoIndex];
    if (unit && !inScope()) throw new SkillBlocked('施工世界或连接已变化，停止本次分格施工', [], 'local', 'execution-context-changed');
    const retained = unit ? (skippedUnit(step) ? [unit.at] : undefined) : retainedPlacements.get(step.index);
    if (unit && (retained || (unit.below && failedCells.has(unit.below.join(','))))) {
      failedCells.add(unit.at.join(','));
      if (!retained) failures.push({index:step.index,text:'['+unit.at.join(',')+'] 下格未完成，保留通道'});
      continue;
    }
    if (retained) {
      // Keep lower gaps protected and the step unfinished without consuming
      // or resetting the streak of failed physical attempts.
      for (const [x, y, z] of retained) {
        const column = `${x},${z}`;
        failedLowerCols.set(column, Math.min(y, failedLowerCols.get(column) ?? y));
      }
      continue;
    }
    if (!unit && occupiedCompanionSteps.has(step.index)) {
      failures.push({ index: step.index, text: `第 ${step.index + 1}/${total} 步保留：已跳过的冲突格或从部件位置还有方块。` });
      continue;
    }
    if (step.method.kind === 'place' && !AIR_NAMES.has(step.item.replace(/^minecraft:/u, '')) && failedLowerCols.size > 0) {
      let blockedBelow: [number, number, number] | null = null;
      for (const [wx, wy, wz] of stepWorldCells(step, anchor)) {
        const lowY = failedLowerCols.get(`${wx},${wz}`);
        if (lowY !== undefined && wy === lowY + 1) {
          blockedBelow = [wx, lowY, wz];
          break;
        }
      }
      if (blockedBelow) {
        failures.push({
          index: step.index,
          text: `第 ${step.index + 1}/${total} 步(${zhName(step.item)} ${stepSpanText(step, anchor)})暂缓：正下方 (${blockedBelow.join(',')}) 尚未补齐，避免先封顶锁死底层空洞`,
        });
        continue;
      }
    }
    // A failed wall must not consume a different unit's approach budget.
    // Bound actual move failures across the whole dispatch. Even when that
    // budget is exhausted a click already in view can be checked in place.
    const route = unit ? new PlacementApproaches() : approaches;
    if (unit && unitFailures >= 4 && unit.access !== 'here') {
      failedCells.add(unit.at.join(','));
      halt = '接近失败已达本轮上限，保留其余站位待重测';
      continue;
    }
    let why: string | null = null;
    let missingMaterial = false;
    try {
      // 首次开工且无清场时，必须在 runBlueprintStep 首次发 permit 前完成绑定（写入 startedAt）并刷新 remaining 账，
      // 否则 proveBlueprintPlacement 会因 bound.startedAt === null 拒绝所有工程材料许可。
      if (!bound && (step.method.kind !== 'place' || (carriedTally(bot)[step.item] ?? 0) > 0)) {
        ensureBound();
        observeRemaining();
      }
      const gap = await runBlueprintStep(bot, step, anchor, ctx, site, route, confirmedClearCells, pendingChannel, !!unit);
      if (unit) {
        checkAbort(ctx);
        if (!inScope()) throw new SkillBlocked('施工期间连接或世界切换，停止后续单元', [], 'local', 'execution-context-changed');
      }
      if (gap !== null) {
        why = `只放上一部分:${gap}`;
        if (/用完了/u.test(gap) || (carriedTally(bot)[step.item] ?? 0) === 0) missingMaterial = true;
      } else {
        verifyBlueprintStepChecks(bot, step, anchor, site.plan.checks);
      }
    } catch (err) {
      if (unit && !inScope()) throw new SkillBlocked('施工期间连接或世界切换，停止后续单元', [], 'local', 'execution-context-changed');
      if (err instanceof Aborted || (err instanceof SkillBlocked &&
        (err.code === 'execution-context-changed' || err.code === 'navigation-location-changed' ||
          (unit && err.code === 'inventory-click-sync')))) throw err;
      const msg = (err as Error).message;
      why = `停下了:${msg}`;
      missingMaterial = (err instanceof SkillBlocked && err.code === 'resource-unavailable')
        || /^包里没有/u.test(msg);
    }
    if (why !== null) {
      if (unit) {
        failedCells.add(unit.at.join(','));
        if (route.canReplan) approaches.canReplan = true;
        if (route.dryStalls || route.canReplan) unitFailures++;
      }
      // 记录本步未完成的底层坐标列，阻止同趟后续上层步骤把它们封死在地板下面。
      if (step.method.kind === 'place' && !AIR_NAMES.has(step.item.replace(/^minecraft:/u, ''))) {
        for (const [wx, wy, wz] of stepWorldCells(step, anchor)) {
          if (blueprintCellDone(bot, step, [wx, wy, wz])) continue;
          const colKey = `${wx},${wz}`;
          const prevY = failedLowerCols.get(colKey);
          if (prevY === undefined || wy < prevY) failedLowerCols.set(colKey, wy);
        }
      }
      // 单步失败不终止整张蓝图，继续尝试后续步骤。
      failures.push({
        index: step.index,
        text: `第 ${step.index + 1}/${total} 步(${zhName(step.item)} ${stepSpanText(step, anchor)})${why}`,
      });
      if (missingMaterial) {
        missingMaterialItems.add(step.item);
        // 缺料判定是零耗时内存检查，不计入物理受阻连败上限，以便先把手头已有材料的墙体/屋顶全部搭完。
        continue;
      }
      if (unit) continue;
      streak++;
      if ((placed === 0 && approaches.exhausted) || approaches.dryStalls >= 6) {
        const carried = carriedTally(bot);
        const scaffoldStock = (carried.dirt ?? 0) + (carried.coarse_dirt ?? 0) + (carried.rooted_dirt ?? 0)
          + (carried.mud ?? 0) + (carried.scaffolding ?? 0);
        const curY = feetOf(bot).y;
        const targetMinY = anchor[1] + step.from[1];
        const targetMaxY = anchor[1] + step.to[1];
        halt = `连续 ${approaches.dryStalls} 次接近施工格寻路停滞（本轮已推进 ${placed} 步，当前脚高 y=${curY}，待砌层 y=${targetMinY}..${targetMaxY}，身上泥土/脚手架=${scaffoldStock}），先立即收工避免原地空等；请补充泥土/竹脚手架或改换站位/搭梯后再续砌`;
        break;
      }
      if (streak >= BLUEPRINT_FAIL_STREAK) { halt = `连着 ${streak} 步没推进,先收工`; break; }
      continue;
    }
    streak = 0;
    ensureBound();
    const wholeStep = !unit || diff.placements[step.index]!.every(p=>blueprintCellDone(bot,step,toWorld(anchor,p)));
    if (wholeStep && !stepCounted.has(step.index)) {
      done.add(step.index);
      stepCounted.add(step.index);
      placed++;
      placedSteps.push(step.index);
      ctx.progress?.(placed, todo.length);
    }
    if (todoIndex + 1 < schedule.length) {
      await ctx.checkpoint?.(() => settleOnGround(bot, ctx, 1_500));
    }
  }
  // 收工后直接按现场已加载方块实测匹配格数，杜绝部分已完成步骤叠加整步格数造成虚高/下一趟倒退。
  // Even a blocked merged step can change cells. A previous success can also be
  // lost to flow, trampling or cleanup. Replace the set; never union old successes.
  // A successful placement report alone is insufficient to authorize a moving sweep.
  const finalCheck = !halt && effectiveLimit >= total && done.size === total
    ? readBlueprintWorld(bot, site, anchor) : null;
  const reclaimed = await reclaimSiteScaffold(bot, ctx, site.key,
    !!finalCheck && !finalCheck.unknown && !finalCheck.remaining.length && finalCheck.matched === site.plan.placeCells);
  const preWork = diff;
  const postDiff = readBlueprintWorld(bot, site, anchor);
  diff = postDiff;
  observeRemaining();
  done.clear();
  for (const idx of postDiff.doneSteps) done.add(idx);
  const cursor = cursorOf();
  const matchedCellsNow = Math.min(site.plan.placeCells, postDiff.matched);
  const previouslyDone = new Set(preWork.doneSteps);
  const lost = postDiff.remaining.filter(s => previouslyDone.has(s.index));
  const lostSamples = lost.slice(0,3).flatMap(s => (postDiff.placements[s.index] ?? []).slice(0, 2).map(local => {
    const [x,y,z] = toWorld(anchor, local);
    return '[' + [x,y,z].join(',') + ']' + (worldStateAt(bot,{x,y,z}) ?? '未加载') + '→' + blockIdOf(s.state);
  })).slice(0, 3);
  const lossNote = lostSamples.length ? '；复验变化 ' + lostSamples.join('、') : '';
  // 进度是**机械变化**:写回缓存,但一个字都不催她去改笔记(PWSR 收紧第二条)
  if (bound) {
    desk.progress(site.key, cursor, {
      doneSteps: done.size,
      matchedCells: matchedCellsNow,
      totalCells: site.plan.placeCells,
    });
  }

  // ── 回读验收(完成或阶段停都做) ────────────────────────────────────────
  const entries: ReadbackEntry[] = [];
  let regrown = 0;
  let capped = false;
  for (const step of site.plan.steps) {
    if (!done.has(step.index)) continue;
    for (let y = step.from[1]; y <= step.to[1] && !capped; y++) {
      for (let z = step.from[2]; z <= step.to[2] && !capped; z++) {
        for (let x = step.from[0]; x <= step.to[0]; x++) {
          if (entries.length >= BLUEPRINT_READBACK_CAP) { capped = true; break; }
          const pos = toWorld(anchor, [x, y, z]);
          const state = worldStateAt(bot, { x: pos[0], y: pos[1], z: pos[2] });
          if (step.cultivationBase && state && blockIdOf(normalizeBlockName(state)) === 'minecraft:grass_block') {
            regrown++;
            continue;
          }
          entries.push({
            pos,
            expected: readbackState(step.state),
            actual: state === null ? null : readbackState(state),
          });
        }
      }
    }
  }
  // 从部件(门上半格、床头)不单独出步,但漏了它就是没完成:主部件那一步认了才核对
  for (const check of site.plan.checks) {
    if (!done.has(check.mainStep) || entries.length >= BLUEPRINT_READBACK_CAP) continue;
    const pos = toWorld(anchor, check.pos);
    const state = worldStateAt(bot, { x: pos[0], y: pos[1], z: pos[2] });
    entries.push({
      pos,
      expected: readbackState(check.state),
      actual: state === null ? null : readbackState(state),
    });
  }
  const back = summarizeReadback(entries);
  const drift = Object.entries(back.driftProperties)
    .sort((l, r) => r[1] - l[1]).slice(0, 2)
    .map(([what, n]) => `${what}×${n}`).join('、');
  const failed = back.failedSamples.slice(0, 3).map((e) =>
    `${cellText({ x: e.pos[0], y: e.pos[1], z: e.pos[2] })} 该是 ${e.expected},现在是 ${e.actual ?? '读不到'}`);
  const readback = entries.length === 0
    ? ''
    : (regrown ? '另有 ' + regrown + ' 格土基自然长草，支撑合格；' : '') + `回读 ${back.exact}/${back.total} 格逐格全同`
      + `${back.drift > 0 ? `,drift ${back.drift}${drift ? `(${drift})` : ''}` : ''}`
      + `${back.failed > 0 ? `,失败 ${back.failed}(${failed.join(';')})` : ''}`
      + `${capped ? `(只回读了前 ${BLUEPRINT_READBACK_CAP} 格)` : ''}。`;

  // 回收放在回读之后:回读量的是施工结果,垫脚不该混进那一笔
  if (before && placed === 0 && preWork.matched === postDiff.matched && failures.length > 0 && !approaches.canReplan
    && !/材料扣减仍待同步|材料数量尚未扣减/u.test(failures[0]!.text)) {
    blueprintRetries.remember(bot, before, retryScene(), failures[0]!.text);
  }

  const progress = blueprintProgress(site.plan.steps, cursor);
  const remainingBillSteps = desk.remainingBill?.(site.key)
    ?? remainingPlacementBillSteps(site.plan.steps.filter((s) => !done.has(s.index)), diff.placements);
  const storedStock = desk.stored();
  const stillMissing = blueprintBillText(
    remainingBillSteps,
    carriedTally(bot), storedStock,
    ctx.chests ? { chests: ctx.chests, dimension: dimensionOf(bot) } : undefined,
  );
  const left = total - done.size;
  const rawRealPct = site.plan.placeCells > 0
    ? Math.round((matchedCellsNow / site.plan.placeCells) * 100)
    : Math.round(progress.ratio * 100);
  // 还有未完成步或未齐格时封顶 99%，绝不四舍五入误报「100%（还差 N 步）」。
  const realPct = (left === 0 && matchedCellsNow >= site.plan.placeCells)
    ? 100
    : Math.min(99, Math.max(0, rawRealPct));
  const firstMissingItem = missingMaterialItems.size > 0 ? [...missingMaterialItems][0]! : null;
  const carriedMap = new Map<string, number>(Object.entries(carriedTally(bot)));
  const smartMissingSub = firstMissingItem ? suggestBlueprintSubstitute(firstMissingItem, carriedMap) : null;
  const partialSubHint = cursor > 0 && firstMissingItem && smartMissingSub
    ? `；同类替代（${smartMissingSub.note}）：replace_material {"key":"${site.key}","from":"${firstMissingItem}","to":"${smartMissingSub.to}","only_unbuilt":true}`
    : '';
  if (failures.length > 0 || canopyDeferNote) {
    const topWhy = failures.slice(0, 2).map((f) => f.text).join('；');
    const summary = topWhy || canopyDeferNote;
    ctx.partial?.(
      `蓝图「${site.key}」实测已完成 ${realPct}%（${matchedCellsNow}/${site.plan.placeCells} 格，还差 ${left} 步；连续游标 ${cursor}/${total}）`
      + (summary ? `；受阻：${summary.slice(0, 380)}` : '')
      + lossNote + partialSubHint,
    );
  }
  const failNote = failures.length === 0
    ? ''
    : `没推进 ${failures.length} 步:${failures.slice(0, 5).map((f) => f.text).join(';')}`
      + `${failures.length > 5
        ? `;另有第 ${failures.slice(5).map((f) => f.index + 1).join('、')} 步同样没推进`
        : ''}${halt ? `。${halt}` : ''}。`;
  const stopNote = call.stopAfter !== undefined && failures.length === 0 && cursor >= effectiveLimit
    ? `按你说的停在第 ${call.stopAfter} 层(第 ${effectiveLimit}/${total} 步)`
    : '';
  const candidateComplete = failures.length === 0 && !stopNote && !canopyDeferNote && cursor >= total;
  let finalExactDiff = candidateComplete
    ? diffBlueprint(site.blueprint, site.plan, anchor, (x, y, z) => worldStateAt(bot, { x, y, z }), { sampleLimit: 64 })
    : null;
  let finalSweepNote = '';
  if (candidateComplete && finalExactDiff && finalExactDiff.missing === 0
    && finalExactDiff.conflictCounts['wrong-block'] === 0 && finalExactDiff.unknown === 0
    && finalExactDiff.conflictCounts['should-be-air'] > 0) {
    // 主体已 100% 放齐但内部/顶面残留降雪、再生藤蔓或本人临时垫脚时，完工核对前自动清扫一轮，避免卡在「少0错0多N」。
    const sweepableExtras = finalExactDiff.conflicts
      .filter((c) => c.kind === 'should-be-air' && isAutoSweepableConflict(c))
      .slice(0, 64);
    if (sweepableExtras.length > 0) {
      try {
        const sweepNotes: string[] = [];
        await clearBlueprintConflicts(bot, sweepableExtras, ctx, sweepNotes, { siteKey: site.key, confirmed: false });
        finalExactDiff = diffBlueprint(site.blueprint, site.plan, anchor, (x, y, z) => worldStateAt(bot, { x, y, z }), { sampleLimit: 64 });
        // 雪地施工收尾期间若天上刚又飘落 <=8 格薄雪，顺手补扫一次。
        const freshSnow = finalExactDiff.missing === 0 && finalExactDiff.conflictCounts['wrong-block'] === 0
          ? finalExactDiff.conflicts.filter((c) => c.kind === 'should-be-air' && isReplaceableClutter(c.actual))
          : [];
        if (freshSnow.length > 0 && freshSnow.length <= 8) {
          await clearBlueprintConflicts(bot, freshSnow, ctx, sweepNotes, { siteKey: site.key, confirmed: false });
          finalExactDiff = diffBlueprint(site.blueprint, site.plan, anchor, (x, y, z) => worldStateAt(bot, { x, y, z }), { sampleLimit: 64 });
        }
        finalSweepNote = `完工前已自动清扫 ${sweepableExtras.length} 格残留薄雪/藤蔓/临时垫脚。`;
      } catch (err) {
        if (err instanceof Aborted) throw err;
      }
    }
  }
  const deltaNote = report('readback', finalExactDiff ?? postDiff);
  const finalExtra = finalExactDiff ? finalExactDiff.conflictCounts['should-be-air'] : 0;
  const finalWrong = finalExactDiff ? finalExactDiff.conflictCounts['wrong-block'] : 0;
  const finalMissing = finalExactDiff ? finalExactDiff.missing : 0;
  const finalUnknown = finalExactDiff ? finalExactDiff.unknown : 0;
  const exactMatched = candidateComplete && finalExtra === 0 && finalWrong === 0 && finalMissing === 0 && finalUnknown === 0;
  let exactMismatchNote = '';
  if (candidateComplete && !exactMatched && finalExactDiff) {
    const sampleText = finalExactDiff.conflicts.slice(0, 5)
      .map((c) => `(${c.pos.join(',')})现为${c.actual}应为${c.expect}`)
      .join('；');
    exactMismatchNote = `未达到逐格完全匹配（多一格少一格都不算完工）：少 ${finalMissing} 格、错 ${finalWrong} 格、多 ${finalExtra} 格${finalUnknown > 0 ? `、未加载 ${finalUnknown} 格` : ''}`
      + (sampleText ? `；差异样本：${sampleText}` : '')
      + '。请继续用 build confirm:true 清掉多余/错块或补齐缺格，直到 0 差异再算完工。';
    ctx.partial?.(exactMismatchNote);
  } else if (!stopNote && !exactMatched && failures.length === 0 && !canopyDeferNote && cursor < total) {
    ctx.partial?.(`蓝图「${site.key}」尚未完工（游标 ${cursor}/${total}，仍有 ${total - cursor} 步待施工）`);
  }
  const doneNote = exactMatched ? (finalExactDiff?.grassSupports
    ? '整张图施工完了（含 ' + finalExactDiff.grassSupports + ' 格自然长草的农田土基，功能验收通过，非逐格同材质）'
    : '整张图施工完了（逐格完全匹配：0 少、0 错、0 多）') : '';
  // 完工后写入长期成果登记；activeSites 在逐格完全匹配完成时结束。
  if (exactMatched) noteBlueprintWork(bot, ctx, site, anchor);
  if (siteCheck && exactMatched && finalExactDiff && !finalExactDiff.grassSupports
    && finalExactDiff.matched === site.plan.placeCells) ctx.reportSiteCheck?.({...siteCheck, exact:true});
  // placed 计已完成步骤，不要求连续；cursor 是 done 的连续前缀长度，两者分别报告。
  const placedList = placedSteps.length === 0 ? ''
    : `(第 ${placedSteps.slice(0, 8).map((i) => i + 1).join('、')} 步`
      + `${placedSteps.length > 8 ? ` 等 ${placedSteps.length} 步` : ''})`;
  // 游标停在哪一步、为什么停:第 cursor+1 步没做成,它后面做成的都不计进游标。
  // 「放上了 4 步而游标只到 3」不是数字打架,是这一句没说出口
  const gapNote = cursor < effectiveLimit
    ? `;游标卡在第 ${cursor + 1} 步没做成上,排在它后面的步就算放上了也不往前推游标`
    : '';
  const roadmark = firstStart && bound
    ? '我已经把开工位置写入施工绑定；现在我要用 mc_map 的 set 给这处工地登记名字和锚点，免得之后忘了在哪。'
    : '';
  const gradedFinal = doneNote
    ? await autoGradeBlueprintPerimeter(bot, site, anchor, ctx, intended)
    : null;
  const siteAudit = gradedFinal
    ? formatSiteFinishAudit(gradedFinal.audit, site.key)
    : '';
  const finalLeadingWarn = gradedFinal
    ? formatLeadingSiteWarning(gradedFinal.audit, site.key)
    : '';
  const reviewHint = doneNote
    ? formatPostBuildReviewHint(site.key, bboxFromAnchorSize(anchor, site.blueprint.size_xyz))
    : '';
  const nextY = cursor > 0 && progress.layer.y !== null ? progress.layer.y : null;
  const prepBreakdown = missingMaterialItems.size > 0 && firstMissingItem !== 'water_bucket' && remainingBillSteps.length > 0
    ? formatBlueprintPrepPlan(buildBlueprintPrepPlan({
      key: site.key,
      name: site.name,
      sizeXYZ: site.blueprint.size_xyz,
      steps: remainingBillSteps,
    }, { carried: carriedTally(bot), stored: storedStock }), { compact: true })
    : '';
  const substituteHint = firstMissingItem === 'water_bucket'
    ? '用空桶取源水后续建；按剩余水格逐次补水，不用合成多只桶。'
    : firstMissingItem
    ? smartMissingSub
      ? `若想用同类材料替代「${firstMissingItem}」（${smartMissingSub.note}），可直接调用 mc_blueprint {"replace_material":{"key":"${site.key}","from":"${firstMissingItem}","to":"${smartMissingSub.to}"${cursor > 0 ? ',"only_unbuilt":true' : ''}}} 一键换料后继续 build${cursor > 0 ? `（默认保留已建下层不拆重来）` : ''}。`
      : `缺料「${firstMissingItem}」为专用功能工作站，请先凑齐原料合成（不可用圆石/木板等普通方块替代）。`
    : '';
  return [
    `${head}:我这一趟放上了 ${placed} 步${placedList}`
      + `,实测已完工 ${realPct}%（${done.size}/${total} 步、约 ${matchedCellsNow}/${site.plan.placeCells} 格）`
      + `,连续游标 ${cursor}/${total}`
      + `(${progress.layer.y === null ? '已到顶层' : `卡在第 ${progress.layer.y} 层`})`
      + `${gapNote}`
      + `${doneNote ? `,${doneNote}` : ''}${stopNote ? `,${stopNote}` : ''}${finalLeadingWarn}。`,
    deltaNote,
    ...(units && left && !stopNote ? [unitGuidance(site.key,
      constructionUnits(bot,postDiff,anchor,postDiff.remaining,site.plan.checks),
      postDiff.conflicts.length,carriedTally(bot))] : []),
    underpinNote,
    canopyDeferNote,
    failNote,
    exactMismatchNote,
    cleared > 0 ? `开工前清掉了 ${cleared} 个冲突格。` : '',
    finalSweepNote,
    skipNote,
    readback,
    reclaimed,
    gradedFinal?.note ?? '',
    left > 0 ? `还剩 ${left} 步;料:${stillMissing}${lossNote}。` : '',
    prepBreakdown,
    substituteHint,
    unknownNote ? `${unknownNote.replace(/^;/, '')}。` : '',
    `我现在在 ${cellText(feetOf(bot))}`,
    placed > 0 ? (describeSelfEnclosure(bot) ?? '') : '',
    siteAudit,
    reviewHint,
    roadmark,
  ].filter(Boolean).join('\n');
}

