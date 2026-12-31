import { currentEyeHeight, interactionBlockVisible, observationTransparent, observationView, observedBlock } from './perception-sight.ts';
import { nativeWorldEpoch, readWorldIdentity, worldDimensionOf } from './world-scope.ts';
import { CHEST_BLOCKS } from './chests.ts';
import { selectNeutralInteractionHand } from './hand-interaction.ts';
import { registryTargetName } from './registry-target.ts';
import { observedEntityLabel } from './entity-identity.ts';
/**
 * 找东西与拿东西:collect、find、fish、trade、probe。
 *
 * 共同点是先看见再动手,看不见的一律照实报,不靠穿墙情报凑答案。
 */
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import {
  CROP_MAX_AGE, DIRECTIONS, DIRECTION_ZH, bearing, biomeAt, canSeeBlockAt, canSeeEntity, cropAgeAt, farmlandMoistureAt,
  droppedStackOf, entityObservationNote, headInWater, isNight, type Direction, villagerNote,
} from './terrain.ts';
import { Aborted, SkillBlocked, checkAbort, sleep, type SkillContext } from './skill-context.ts';
import {
  breakPermissionNote, digBlock, dropGoal, goalOwnerOf, gotoGoal, gotoGoalOnce, levelTravelGoal, matchBlockIds, routeNote,
  settleOnGround, stallBlocked, walkOnlyPath, Wedged, withRouteScene,
} from './travel.ts';
import {
  INVENTORY_SLOTS, PICKUP_SETTLE_MS, dropNamesOf, invCount, invGains, invSnapshot,
} from './inventory.ts';
import { Upkeep, canInventoryAcceptDrops, dropCapacityIssue, pushPocketLine, standableCell } from './placement.ts';
import { tradingProfession } from '../src/contracts/villager-profession.ts';
import { zhEntity, zhName } from './names.ts';
import { entityCustomName, metaOf } from './entity-facts.ts';
import { equipToolFor, harvestFact, miningToolPlan } from './tools.ts';
import { bestWeapon } from './melee.ts';
import { type FindKind } from './search-observation.ts';
import { type Cell } from './geometry.ts';
import { dryIdleSurface } from './hazard-geometry.ts';
import {
  AIR_NAMES, LIQUIDS, PROBE_CELLWISE_MAX, PROBE_CELL_CAP, PROBE_WHERE_CELL_CAP, SHAPE_ZH,
  blockAtCell, blockNamesOf, blockProp, cellKeyOf, cellText, cropAgeOfCell, dimensionOf, feetOf, fnv32,
  readRegion, resolveAt, shapeCells, skyBlocked, skyVisibleAt,
} from './cell-facts.ts';
import {
  FIND_STATIC_MAX, PROBE_WHERE_SHOWN, UNTIL_CATEGORIES, UNTIL_CATEGORY_DOC, type SkillCall,
} from './skills.ts';
import { compositionText, zhErrorText, zhThing } from './receipt.ts';
import { UNTIL_TRAVEL_RADIUS, type UntilHit, untilBlockIds, untilHit, untilUnknownNote } from './until.ts';
import { cancelOwnedFishing, ownedFishingBobber, recentMissedCasts, nearCast, noteCastResult } from './fishing.ts';
import { confirmFishingLoot } from './fishing-loot.ts';
import { flushActionAim } from './action-orientation.ts';
import { minecraftTextComponent } from './text-component.ts';
import { consumesOpenWindow, markEntityMenu } from './window-semantics.ts';
import { tradeSettlement } from './merchant-observation.ts';
import { readOpenWindow, renderWindowReadout } from './window-readout.ts';
import { beginTemporaryScaffold, closeTemporaryScaffold, isTemporaryScaffoldBlock, reclaimTemporaryScaffold,
  type TemporaryScaffoldScope } from './temporary-scaffold.ts';
import { connectedNaturalTreeCells, isNaturalLeafBlock, isNaturalLogName, structureProtectionEvidence, structureProtectionNote } from './navigation-stewardship.ts';
import pathfinderPkg from 'mineflayer-pathfinder';
import { blockIdOf, isAirState, normalizeBlockName } from './blueprint.ts';
import { PROBE_SLICE_CELL_CAP, renderSpatialSlices } from './spatial-slices.ts';
import { probePage } from './probe-page.ts';

const { goals } = pathfinderPkg;

/**
 * 目标其实是掉落物的常见错位:世界里几乎不会自然生成这些方块,agent 点名采集时
 * 找不着/够不着,真相是"去挖来源方块"。受阻回执把这条机械事实带上(不替它决策)。
 */
export const DROP_SOURCE_HINT: Record<string, string> = {
  cobblestone: '圆石不是自然生成的方块,是用镐挖石头掉出来的',
  cobbled_deepslate: '深板岩圆石不是自然生成的方块,是用镐挖深板岩掉出来的',
};

/**
 * collect 在 findBlocks 结果上执行视线检查；区块索引查询本身不检查遮挡。
 * 近处的非空气空碰撞方块，即使射线穿过它，也要检查沿途有无遮挡。
 */
export function collectVisible(bot: Bot, p: { x: number; y: number; z: number }): boolean {
  if (canSeeBlockAt(bot, p)) return true;
  const b = blockAtCell(bot, p);
  if (!b || b.name === 'air') return false;
  if (b.boundingBox !== 'empty') return observedBlock(bot, p);
  const me = bot.entity.position;
  if (Math.hypot(me.x - (p.x + 0.5), me.y - (p.y + 0.5), me.z - (p.z + 0.5)) > 4.5) return false;
  const eye = me.offset(0, (bot.entity as {eyeHeight?: number}).eyeHeight ?? 1.62, 0);
  const ray = new Vec3(p.x + 0.5, p.y + 0.5, p.z + 0.5).minus(eye);
  const distance = ray.norm();
  if (distance < 0.001) return true;
  const hit = bot.world.raycast(eye, ray.scaled(1 / distance), distance);
  return !hit || ('position' in hit && b.position.equals(hit.position as Vec3));
}

// Cane grows by adding a segment, not by ripening its base. A single
// visible segment is not sufficient evidence that a harvest leaves a root.
function hasVisibleCaneBelow(bot: Bot, p: Vec3): boolean {
  const below = p.offset(0, -1, 0);
  return bot.blockAt(below)?.name === 'sugar_cane' && observedBlock(bot, below);
}
const keepCane = '甘蔗留根，只采下方能确认还有甘蔗的上节。等长高或另找一丛';

const storageTargets = new Set<string>(CHEST_BLOCKS);
const takeHint = '这次是采掘，未尝试打开容器。获准取物时用 take 指定 at、item 和 count';
export function assertExactCollectTarget(bot: Bot, cell: Cell, block: string): void {
  const actual = blockAtCell(bot, cell);
  if (!actual) throw new SkillBlocked(`${cellText(cell)} 尚未加载；没有改采别处`, [], 'local', 'target-not-ready');
  const visible = AIR_NAMES.has(actual.name) || typeof bot.canSeeBlock !== 'function'
    ? observedBlock(bot, cell) : collectVisible(bot, cell);
  if (!visible) {
    const distance = Math.round(bot.entity.position.distanceTo(new Vec3(cell.x + .5, cell.y + .5, cell.z + .5)));
    throw new SkillBlocked(
      `${cellText(cell)} 当前视线被遮挡或距离偏远（约 ${distance} 格）；请先走近后核对原格` +
        (storageTargets.has(block) ? '。'+takeHint : `，或用 collect 采集附近可见${zhName(block)}`),
      [], 'local', 'target-not-visible',
    );
  }
  if (actual.name !== block) throw new SkillBlocked(
    `采集目标类型不符：本次指定采集 ${block}，${cellText(cell)} 实际是 ${actual.name}，未挖掘；没有改采别处` +
      (storageTargets.has(actual.name) ? '。'+takeHint : '') +
      (AIR_NAMES.has(actual.name) && !storageTargets.has(block)
        ? '。query_anchor 是观察原点；同名材料的 seenAt 才是可见样本，需核对来源和采掘权限' : '') +
      (['farmland','dirt','grass_block'].includes(actual.name) && Object.hasOwn(CROP_MAX_AGE, block)
        ? `。这是${actual.name==='farmland'?'耕地':'土格'}，请先核对上一格 [${cell.x},${cell.y + 1},${cell.z}] 的作物和成熟度；没有实测成熟作物就别换土格试挖` : ''),
    [], 'local', 'target-not-ready',
  );
}

function knownProtectedBreakTarget(bot: Bot, p: { x: number; y: number; z: number }): boolean {
  const block = bot.blockAt(new Vec3(p.x, p.y, p.z));
  return !!block && (bot as Bot & { cortiBreakVerdict?: (value: typeof block) =>
    'allowed' | 'protected' | 'unknown' }).cortiBreakVerdict?.(block) === 'protected';
}

/** 首批候选含已知不可采来源时扩大索引查询；每次最多取 128 个候选。 */
function findPastProtected(
  bot: Bot, ids: number[], maxDistance: number, count: number,
  excluded?: (position: Vec3) => boolean,
): Vec3[] {
  const first = bot.findBlocks({ matching: ids, maxDistance, count });
  return first.length === count && first.some((p) => knownProtectedBreakTarget(bot, p) || excluded?.(p))
    ? bot.findBlocks({ matching: ids, maxDistance, count: 128 }) : first;
}

/** The desk supplies bindings for the current realm and dimension. Match only intended material cells. */
function blueprintCollectSource(bot: Bot, position: Vec3, ctx: SkillContext): string | null {
  const desk = ctx.blueprints?.();
  const current = bot.blockAt(position);
  if (!desk || !current) return null;
  if (CROP_MAX_AGE[current.name] !== undefined) return null;
  for (const key of desk.keys()) {
    const site = desk.get(key);
    // A replaced design resets its cursor, but a previously started site is still protected.
    if (!site?.anchor || (site.startedAt === null && !site.protectExisting)) continue;
    const [x, y, z] = [position.x - site.anchor[0], position.y - site.anchor[1], position.z - site.anchor[2]];
    const [width, height, depth] = site.blueprint.size_xyz;
    if (![x, y, z].every(Number.isInteger) || x < 0 || y < 0 || z < 0 || x >= width || y >= height || z >= depth) continue;
    const expected = site.blueprint.layers[y][z][x];
    if (!isAirState(expected) && normalizeBlockName(current.name) === blockIdOf(expected)) return site.key;
  }
  return null;
}

const YARD_GROUND_BULK_BLOCKS = new Set([
  'dirt', 'grass_block', 'coarse_dirt', 'rooted_dirt', 'podzol', 'mud',
  'cobblestone', 'cobbled_deepslate', 'stone', 'deepslate', 'gravel', 'sand', 'red_sand',
  'andesite', 'diorite', 'granite', 'tuff',
]);

/** 正在施工或已绑定的蓝图地基及外圈 4 格地坪：批量采集土石时优先避开，避免把自家门口挖成坑坑洼洼。 */
export function isBlueprintYardApronGround(bot: Bot, position: Vec3, ctx: SkillContext): boolean {
  const desk = ctx.blueprints?.();
  const current = bot.blockAt(position);
  if (!desk || !current || !YARD_GROUND_BULK_BLOCKS.has(current.name)) return false;
  for (const key of desk.keys()) {
    const site = desk.get(key);
    if (!site?.anchor || (site.startedAt === null && !site.protectExisting)) continue;
    const [ax, ay, az] = site.anchor;
    const [w, , d] = site.blueprint.size_xyz;
    if (position.x >= ax - 4 && position.x <= ax + w - 1 + 4
      && position.z >= az - 4 && position.z <= az + d - 1 + 4
      && position.y >= ay - 2 && position.y <= ay + 1) {
      return true;
    }
  }
  return false;
}

/** 先等自动拾取；仍未入包时只走可见掉落物的现有通路，路线不完整就留在原地。 */
const DROP_APPROACH_BUDGET_MS = 8_000;

function dropApproachGoal(bot: Bot, position: Vec3, close: boolean): InstanceType<typeof goals.GoalNear> {
  const at = position.floored();
  const x = position.x - at.x, y = position.y - at.y, z = position.z - at.z;
  const partialFloor = bot.blockAt(at, false)?.shapes?.some(shape =>
    shape[4]! > 0 && shape[4]! < 1 && y >= shape[4]! - 0.001
    && x >= shape[0]! && x <= shape[3]! && z >= shape[2]! && z <= shape[5]!);
  // Pathfinder's grid uses the cell over a partial floor; GoalNear with
  // zero radius accepts that rounding while preserving exact X/Z.
  return new goals.GoalNear(at.x, at.y + Number(partialFloor === true), at.z, close ? 0 : 1);
}

async function collectDrops(
  bot: Bot, source: Vec3, drops: Set<string>, countGains: () => number, before: number, ctx: SkillContext,
): Promise<void> {
  const deadline = Date.now() + DROP_APPROACH_BUDGET_MS;
  const settle = async (): Promise<void> => {
    for (let waited = 0; waited < PICKUP_SETTLE_MS && Date.now() < deadline && countGains() === before; waited += 100) {
      checkAbort(ctx);
      await sleep(100);
    }
  };
  await settle();
  if (countGains() > before) return;
  // 背包 36 格已满且没有任何未满叠的目标物品格时，追逐掉落物无法入包，直接跳过避免 8 秒空等超时。
  if (!canInventoryAcceptDrops(bot, drops)) return;
  const finder = bot.pathfinder;
  if (!finder?.movements || typeof finder.getPathFromTo !== 'function') return;
  const release = walkOnlyPath(bot);
  let ownGoal: InstanceType<typeof goals.GoalNear> | null = null;
  try {
    const center = source.offset(.5, .5, .5);
    const eligible = (entity: Bot['entity']) => bot.entities[entity.id] === entity && entity.isValid !== false
      && entity.position.distanceTo(center) <= 6
      && drops.has(droppedStackOf(entity, bot.registry.items)?.name ?? '') && canSeeEntity(bot, entity);
    const candidates = Object.values(bot.entities ?? {}).filter(entity => entity?.position && eligible(entity))
      .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position));
    for (const entity of candidates) {
      for (const close of [false, true]) {
        checkAbort(ctx);
        if (countGains() > before || Date.now() >= deadline) return;
        if (!eligible(entity)) break;
        const goal = dropApproachGoal(bot, entity.position, close);
        // 没有完整步行路线的高处、封闭落点和未加载路线不发移动指令。
        const result = finder.getPathFromTo(finder.movements, bot.entity.position, goal, {
          timeout: 100, tickTimeout: 30, optimizePath: false,
        }).next().value?.result;
        if (result?.status !== 'success') continue;
        ownGoal = goal;
        try {
          await gotoGoalOnce(bot, goal, ctx, Math.max(1, deadline - Date.now()));
        } catch (err) {
          if (err instanceof Aborted || (err instanceof SkillBlocked && err.code === 'navigation-location-changed')) throw err;
          continue;
        }
        await settle();
        if (countGains() > before) return;
      }
    }
  } finally {
    if (!ctx.aborted() && ownGoal !== null && finder.goal === ownGoal && goalOwnerOf(bot)?.goal === ownGoal)
      dropGoal(bot, 'task', '拾取结束', ctx.diag);
    release();
  }
}

/**
 * maxDistance 内看得见的目标方块,由近到远;find 与 collect 共用这一个判据。
 * 范围内的候选全取再过视线:findBlocks 按距离截断且不看遮挡,只取最近几个时,
 * 矿脉密集处近旁埋着的会把远一点露在洞壁上的挤出候选。
 */
export function visibleBlocks(bot: Bot, ids: number[], maxDistance: number): Vec3[] {
  return bot.findBlocks({ matching: ids, maxDistance, count: Infinity })
    .filter((q) => collectVisible(bot, q));
}

/** Reject only: a ray from the eye would have to enter the cell through at
 * least one face on the eye side. If each such face is backed by a full
 * opaque cube there is no exposed point. Any uncertainty takes the original
 * ray path, including glass, partial shapes and an eye inside the cell. */
function coveredFromEye(bot: Bot, q: Vec3): boolean {
  const eye = bot.entity.position;
  const full = (dx:number,dy:number,dz:number) => {
    const block = bot.blockAt(new Vec3(q.x+dx,q.y+dy,q.z+dz),false);
    return block?.transparent === false && !observationTransparent(block.name)
      && block.shapes?.some(s => s[0] === 0 && s[1] === 0 && s[2] === 0
        && s[3] === 1 && s[4] === 1 && s[5] === 1) === true;
  };
  const side = (a:number,b:number) => a <= b ? -1 : a >= b + 1 ? 1 : 0;
  const x = side(eye.x,q.x), y = side(eye.y+currentEyeHeight(bot),q.y), z = side(eye.z,q.z);
  return (x !== 0 || y !== 0 || z !== 0)
    && (!y || full(0,y,0)) && (!x || full(x,0,0)) && (!z || full(0,0,z));
}

// Share the navigation scheduler's event loop, including its controllable
// clock. A microtask would not yield to a pending combat interrupt.
function yieldEventLoop(): Promise<void> {
  return new Promise<void>((resolve) => setImmediate(resolve));
}

/** Broad searches are part of action execution. Never delay the admission reply
 * or a connection heartbeat while tracing the faces of a dense vein. Index
 * matches are private, and every yielded position still needs visual proof. */
async function* visibleSearch(bot: Bot, ids: number[], radius: number, ctx: SkillContext, all = false) {
  const body = bot.entity;
  const start = new Vec3(body.position.x, body.position.y, body.position.z);
  const world = readWorldIdentity(bot);
  const validate = () => {
    checkAbort(ctx);
    const next = readWorldIdentity(bot);
    if (body !== bot.entity || world.key !== next.key || world.revision !== next.revision
      || world.dimensionType !== next.dimensionType || start.distanceTo(body.position) > 1.25) {
      throw new SkillBlocked('观察期间所在世界或位置已改变，原位置不再作为采集或查找依据', [], 'local', 'navigation-location-changed');
    }
  };
  const checked = new Set<string>();
  // A nearest-only query usually ends in the first band. Never crop the full
  // result to the first N hits, which may all be underground or protected.
  const bands = !all && radius > 10 ? [10, radius] : [radius];
  for (const maxDistance of bands) {
    await yieldEventLoop();
    validate();
    let since = performance.now();
    const cells = bot.findBlocks({ matching:ids, maxDistance, count:Infinity, point:start });
    for (const q of cells) {
      if (performance.now() - since >= 7) {
        await yieldEventLoop();
        validate();
        since = performance.now();
      }
      if (bands.length > 1) {
        const key = cellKeyOf(q);
        if (maxDistance === radius && checked.has(key)) continue;
        if (maxDistance !== radius) checked.add(key);
      }
      const block = bot.blockAt(q, false);
      if (!block || (typeof block.type === 'number' && !ids.includes(block.type))) continue;
      if (!coveredFromEye(bot,q) && collectVisible(bot,q)) yield q;
    }
    validate();
  }
}

function treeSearchTarget(target: string): boolean {
  return target === 'log' || target === '#logs' || isNaturalLogName(target);
}

/** Only reuse positive tree evidence within one observation or the current harvest.
 * Each target still needs its own visibility, ownership and permission checks. */
function naturalTreeSource(bot: Bot, block: { name: string; position: Cell }, verified: Set<string>): boolean {
  if (verified.has(cellKeyOf(block.position))) return true;
  const cells = connectedNaturalTreeCells(bot, block);
  if (!cells) return false;
  for (const key of cells) verified.add(key);
  return true;
}

type TreeLog = NonNullable<ReturnType<Bot['blockAt']>>;

// A failed walk is local evidence about an approach, not a ban on harvesting
// the resource. Never retain it across a body/world transition or a relog.
interface TreeWalkMiss { at: Vec3; from: Vec3; stopped: Vec3; name: string; until: number }
const treeWalks = new WeakMap<Bot, { epoch: string; body: Bot['entity']; misses: TreeWalkMiss[] }>();

function rememberTreeWalkMiss(bot: Bot, block: TreeLog, from: Vec3): void {
  const epoch = nativeWorldEpoch(bot);
  if (!epoch) return;
  const last = treeWalks.get(bot);
  const now = Date.now();
  const recent = last?.epoch === epoch && last.body === bot.entity
    ? last.misses.filter(m => m.until > now && !m.at.equals(block.position)).slice(-11) : [];
  recent.push({ at: block.position.clone(), name: block.name, from, stopped: bot.entity.position.clone(), until: now + 45_000 });
  treeWalks.set(bot, { epoch, body: bot.entity, misses: recent });
}

/** Selecting another block of the same upright trunk often repeats exactly
 * the same walk. Never suppress a directly usable face or an exact request. */
function deferredTreeWalk(bot: Bot, block: TreeLog): boolean {
  const recent = treeWalks.get(bot);
  if (!recent || recent.body !== bot.entity || recent.epoch !== nativeWorldEpoch(bot)) return false;
  const p = block.position, here = bot.entity.position, now = Date.now();
  if (!recent.misses.some(m => m.until > now && m.name === block.name && m.at.x === p.x
      && m.at.z === p.z && Math.abs(m.at.y-p.y) <= 4
      && (here.distanceTo(m.from) <= 5 || here.distanceTo(m.stopped) <= 5))) return false;
  return !(bot.canDigBlock(block) && interactionBlockVisible(bot,p));
}

function treeWalkHint(at: Cell): string {
  return `刚才未走到 ${cellText(at)} 一带的树干，暂不重复这条路。可以换个方向找树，或从另一侧靠近再采`;
}

/** A lower cut must still belong to this upright column. Re-read after approach
 * and after equipping: a previously verified canopy is not a current permit. */
function canCutLowerTrunk(bot: Bot, ctx: SkillContext, high: TreeLog, at: Vec3): boolean {
  const feet = feetOf(bot);
  if (!bot.entity.onGround || at.x !== high.position.x || at.z !== high.position.z
    || at.y < feet.y || at.y > feet.y + 2 || high.position.y <= feet.y + 2
    || high.position.y - at.y > 40) return false;
  const low = bot.blockAt(at);
  if (!low || low.name !== high.name || !bot.canDigBlock(low) || !collectVisible(bot, at)
    || !interactionBlockVisible(bot, at) || isTemporaryScaffoldBlock(bot, low)
    || blueprintCollectSource(bot, at, ctx) || protectedCollectWork(bot, at, low.name, ctx)
    || breakPermissionNote(bot, low) || structureProtectionEvidence(bot, low)) return false;
  const tree = connectedNaturalTreeCells(bot, low);
  if (!tree) return false;
  for (let y = at.y; y <= high.position.y; y++) {
    if (!tree.has(cellKeyOf({ x: at.x, y, z: at.z }))) return false;
  }
  return true;
}

/** Walk to the visible log without building, tunnelling or clearing foliage.
 * A failed approach can reveal a reachable lower trunk, never another route. */
async function approachTreeLog(bot: Bot, ctx: SkillContext, high: TreeLog, allowLower: boolean): Promise<Vec3> {
  const at = high.position;
  const goal = new goals.GoalLookAtBlock(at, bot.world, { reach: 4 });
  const body = bot.entity;
  const start = body.position.clone();
  const world = readWorldIdentity(bot);
  const release = walkOnlyPath(bot);
  try {
    await gotoGoalOnce(bot, goal, ctx);
    return at;
  } catch (failure) {
    checkAbort(ctx);
    const err = failure instanceof Wedged ? stallBlocked(bot, failure.stall) : failure;
    if (!(err instanceof SkillBlocked) || err.source !== 'local'
      || (err.code && !['pathfinder-no-path', 'pathfinder-planning-stalled', 'route-obstructed', 'route-timeout', 'control-no-progress'].includes(err.code))) throw err;
    const now = readWorldIdentity(bot);
    if (bot.entity !== body || world.revision !== now.revision || world.dimensionType !== now.dimensionType || bot.pathfinder.goal) throw err;
    if (err.code === 'control-no-progress') {
      rememberTreeWalkMiss(bot,high,start);
      throw err;
    }
    const feet = feetOf(bot);
    const dy = at.y - feet.y;
    if (allowLower && dy > 2 && start.distanceTo(bot.entity.position) >= 1
      && bot.entity.position.distanceTo(at) < start.distanceTo(at)) {
      for (let y = feet.y; y <= feet.y + 2; y++) {
        const low = new Vec3(at.x, y, at.z);
        if (canCutLowerTrunk(bot, ctx, high, low)) return low;
      }
    }
    if (err.code) rememberTreeWalkMiss(bot,high,start);
    const height = dy > 0 ? `高出脚下 ${dy} 格` : `与脚下高差 ${-dy} 格`;
    const hint = `${zhName(high.name)}${cellText(at)}${height}，未走到可采位置，未垫脚。换观察点后可用 `
      + JSON.stringify({ skill: 'find', target: high.name, distance: 48 });
    throw withRouteScene(bot, ctx, new SkillBlocked(`${hint}。${err.message}`, err.scene, err.source, err.code, err.decision), at, [], goal);
  } finally {
    release();
  }
}

/** Bulk harvesting must not turn the products of build into its own supply.
 * Explicit remodels still go through excavate and its separate permission checks. */
export function protectedCollectWork(bot: Bot, p: Vec3, block: string, ctx: SkillContext): string | null {
  const works = ctx.works;
  if (!works || CROP_MAX_AGE[block] !== undefined) return null;
  const dim = dimensionOf(bot);
  const work = works.at(dim, p.x, p.y, p.z);
  if (work?.kind !== 'built' && work?.kind !== 'blueprint') return null;
  const world = readWorldIdentity(bot).key;
  if (!works.isVerifiedOwn(dim, p.x, p.y, p.z, block, world)) return null;
  return cellText(p) + ' 已确认自建，补料请查库存或去工地外找天然原料；拆改请明确指定 excavate';
}

export async function skillCollect(
  bot: Bot,
  block: string,
  count: number,
  ctx: SkillContext,
  buried = false,
  mature = false,
  tool?: string,
  exact?: Cell,
): Promise<string> {
  if (exact && count !== 1) throw new SkillBlocked('精确采集一次只处理一个指定格');
  block = registryTargetName(bot, block);
  if (/^stripped_.*_log$/.test(block)) {
    throw new SkillBlocked('去皮原木是加工过的建筑材料，采木时请保留并寻找天然未去皮原木');
  }
  const ids = matchBlockIds(bot, block);
  if (ids.length === 0) throw new SkillBlocked(categoryScopeText(block) ?? `不认识「${block}」这种方块`);
  // 作物采集默认只收成熟的。模型省略 mature 时也不能把刚长出的幼苗挖掉；
  // 要清除未成熟作物应显式使用精确坐标的 dig，而不是批量 collect。
  const cane = block === 'sugar_cane';
  const onlyMature = !cane && (mature || CROP_MAX_AGE[block] !== undefined);
  const sourceHint = DROP_SOURCE_HINT[block];
  const isTarget = (n: string) => ids.some((id) => (bot.registry.blocks as Record<number, { name: string }>)[id]?.name === n);
  const gains = dropNamesOf(bot, ids, tool);
  const leafTarget = ids.every(id => bot.registry.blocks[id]?.name.endsWith('_leaves'));
  let clipping = leafTarget && tool === 'shears';
  let missedClips = 0;
  // 作物会同时掉种子和食材。委托要的是食材，种子增加不能算作「小麦入包」。
  const cropProduce: Record<string, string> = {
    wheat: 'wheat', carrots: 'carrot', potatoes: 'potato', beetroots: 'beetroot',
  };
  let countedDrops = cropProduce[block] ? new Set([cropProduce[block]]) : gains;
  const initialCapacity = dropCapacityIssue(bot, countedDrops, ctx.inventorySynced);
  if (initialCapacity) throw new SkillBlocked(initialCapacity);
  let capacityStop: string | null = null;
  const countGains = (): number => invCount(bot, (n) => countedDrops.has(n));
  let before = countGains();
  const inventoryBefore = invSnapshot(bot);
  let dug = 0;
  let lowerCut: { name: string; at: Vec3 } | undefined;
  let ranOut = false;
  const autoTree = !exact && treeSearchTarget(block);
  let deferred: Vec3 | undefined;
  let ranOutProtected = 0;
  let ranOutStructure = 0;
  let ranOutPreserved = 0;
  let keptCane = false;
  const skippedStructures = new Map<string, string>();
  const rememberStructure = (position: Vec3, key: string): void => {
    skippedStructures.set(`${position.x},${position.y},${position.z}`, key);
  };
  const structureNote = (): string => skippedStructures.size === 0 ? ''
    : `登记蓝图${[...new Set(skippedStructures.values())].map((key) => `「${key}」`).join('、')}`
      + '的结构材料已保留。需要拆改时先核对归属与权限。';
  const skippedPreserved = new Map<string, string>();
  const verifiedNaturalTreeCells = new Set<string>();
  let canopyUnverified = false;
  const rememberPreserved = (position: Vec3, reason: string): void => {
    skippedPreserved.set(cellKeyOf(position), reason);
  };
  const preservedReason = (position: Vec3): string | null => {
    const candidate = bot.blockAt(position);
    if (!candidate) return null;
    const protectedWork = protectedCollectWork(bot, position, candidate.name, ctx);
    if (protectedWork) return protectedWork;
    const evidence = structureProtectionEvidence(bot, candidate);
    if (evidence) return structureProtectionNote(evidence);
    if (!exact && isNaturalLogName(candidate.name) && !naturalTreeSource(bot, candidate, verifiedNaturalTreeCells)) {
      canopyUnverified = true;
      return `${cellText(position)} 的${zhName(candidate.name)}未核实天然树冠和树基，保留`;
    }
    return null;
  };
  const preservedNote = (): string => {
    if (skippedPreserved.size === 0) return '';
    const first = skippedPreserved.values().next().value!;
    return `已保留 ${skippedPreserved.size} 处疑似建筑或关联构件（如${first}），未拆卸` + (canopyUnverified ? '。未核实的原木不作为采集来源' : '');
  };
  const skippedSupports = new Set<string>();
  const isSupport = (candidate: ReturnType<Bot['blockAt']>): boolean => {
    if (!candidate || !isTemporaryScaffoldBlock(bot, candidate)) return false;
    skippedSupports.add(cellKeyOf(candidate.position));
    return true;
  };
  const supportNote = (): string => `已保留 ${skippedSupports.size} 处本连接确认放置的临时垫脚；离开支撑格后可用 cleanup 安全回收`;
  /** mature 提前收手时还剩几格没长成的:收工回执照实带上 */
  let ranOutImmature = 0;
  // 挖掘等级:选定目标那一刻(还没起步)就读得出的一句事实,进这一步的每一份回执。
  // undefined = 还没读过,null = 读过且够级。
  let toolFact: string | null | undefined;
  // buried 通道的打洞记账:同一处挖到跟前还看不见就别再打,不无限打洞
  let tunnels = 0;
  let lastTunnelKey: string | null = null;
  // 采集途中的补光:lightWhen:"anywhere" 才做,默认这条不响
  const keep = new Upkeep(bot, ctx);
  const litTail = (): string => {
    const t = keep.tally();
    return t.length > 0 ? `;${t.join(';')}` : '';
  };
  let scaffold: TemporaryScaffoldScope | undefined;
  // Keep execution-selected crop cells, not the requested destination or the
  // player's feet. Original-cell work must survive a partial result/failed pickup.
  const harvested: string[] = [];
  const harvestCellsNote = (): string => harvested.length === 0 ? ''
    : `已收割作物格（${dimensionOf(bot)}，历史执行记录，不代表当前为空）：${harvested.slice(0, 16).join('、')}`
      + (harvested.length > 16 ? `；另 ${harvested.length - 16} 格见本任务 crop-harvest 日志` : '')
      + '。坐标是作物格，补种前核对其下方耕地及原格占用；收割/播种成功不证明服务端委托计数';
  const finish = async (receipt: string): Promise<string> =>
    (lowerCut ? `高处原木够不到，改选同树可及的${zhName(lowerCut.name)}${cellText(lowerCut.at)}。` : '') + receipt
    + (harvested.length > 0 ? `;${harvestCellsNote()}` : '')
    + (skippedSupports.size > 0 ? `;${supportNote()}` : '')
    + (skippedStructures.size > 0 ? `;${structureNote()}` : '')
    + (skippedPreserved.size > 0 ? `;${preservedNote()}` : '') + (scaffold
    ? await reclaimTemporaryScaffold(bot, ctx, scaffold) : '');
  try {
    for (let i = 0; i < count; i++) {
      checkAbort(ctx);
      // 只挖看得见的。扫到多少与看得见多少分开记:前者不进回执(那是穿墙情报),
      // 后者才是她的感知面。
      // Internal exact-cell path used by harvest; public collect remains an unlocated search.
      // Never fall back to a nearby block if this cell was removed or changed.
      if (exact) assertExactCollectTarget(bot, exact, block);
      // Prefer a visible target already within reach. A wide stone scan may otherwise raycast
      // thousands of buried blocks before discovering the first viable block or missing tool.
      // 常规 collect 禁止优先直挖自己脚下正下方的支撑块，避免在原地越挖越深把自己困进 1×1 竖井。
      const feet = feetOf(bot);
      const isDirectUnderfoot = (p: Vec3): boolean => !exact && p.x === feet.x && p.z === feet.z && p.y <= feet.y - 1;
      deferred = undefined;
      const skipWalk = (q: Vec3) => {
        if (!autoTree) return false;
        const log = bot.blockAt(q);
        if (!log || !deferredTreeWalk(bot, log)) return false;
        deferred ??= q;
        return true;
      };
      const near = !exact && !onlyMature ? bot.findBlocks({matching:ids, maxDistance:5, count:Infinity}).find(p => {
        const candidate = bot.blockAt(p);
        if (!candidate || !bot.canDigBlock(candidate) || !collectVisible(bot,p)) return false;
        if (cane && !hasVisibleCaneBelow(bot, p)) return false;
        if (isSupport(candidate) || isDirectUnderfoot(p)) return false;
        if (isBlueprintYardApronGround(bot, p, ctx)) return false;
        return !knownProtectedBreakTarget(bot,p)
          && blueprintCollectSource(bot,p,ctx) === null && preservedReason(p) === null && !skipWalk(p);
      }) : undefined;
      const direct = exact ? new Vec3(exact.x,exact.y,exact.z) : near;
      const found: Vec3[] = [];
      let protectedVisible = 0;
      let structureVisible = 0;
      let preservedVisible = 0;
      keptCane = false;
      const retain = (q:Vec3) => {
        if (isSupport(bot.blockAt(q))) return false;
        const structure = blueprintCollectSource(bot, q, ctx);
        if (structure !== null) { structureVisible++; rememberStructure(q, structure); return false; }
        if (cane && !hasVisibleCaneBelow(bot, q)) { keptCane = true; return false; }
        const preserved = preservedReason(q);
        if (preserved !== null) { preservedVisible++; rememberPreserved(q, preserved); return false; }
        if (knownProtectedBreakTarget(bot, q)) { protectedVisible++; return false; }
        if (skipWalk(q)) return false;
        found.push(q);
        return true;
      };
      if (direct) retain(direct);
      else for await (const q of visibleSearch(bot,ids,48,ctx)) {
        if (!retain(q)) continue;
        if (onlyMature) {
          const age = cropAgeAt(bot,q);
          if (age && age.value >= age.max) break;
          continue;
        }
        // A nearer underfoot/apron cell is only a fallback. Once past reach
        // no more distant cell can outrank a normal, visible source.
        if (isDirectUnderfoot(q) || isBlueprintYardApronGround(bot,q,ctx)) continue;
        const blockAtQ = bot.blockAt(q);
        if (q.distanceTo(bot.entity.position) > 7 || (blockAtQ && bot.canDigBlock(blockAtQ))) break;
      }
      // 已经够得着且非正脚下的目标先动手：避免树冠抢先，也避免站在圆石/石头上直挖脚下掉进竖井。
      const reachable = new Set(found.filter((p) => {
        const candidate = bot.blockAt(p);
        return candidate && bot.canDigBlock(candidate);
      }));
      const nonUnderfoot = !exact ? found.filter((p) => !isDirectUnderfoot(p)) : found;
      const basePool = nonUnderfoot.length > 0 ? nonUnderfoot : found;
      const outsideYard = !exact ? basePool.filter((p) => !isBlueprintYardApronGround(bot, p, ctx)) : basePool;
      const pool = outsideYard.length > 0 ? outsideYard : basePool;
      pool.sort((a, b) => Number(reachable.has(b)) - Number(reachable.has(a)));
      let pos: (typeof found)[number] | undefined = pool[0];
      // 只收成熟项时按 age 达上限筛选，未成熟格保留。
      let immature = 0;
      let bestAge: { value: number; max: number } | null = null;
      let noAge = 0;
      if (onlyMature) {
        pos = undefined;
        for (const p of found) {
          const age = cropAgeAt(bot, p);
          if (age === null) { noAge++; continue; }
          if (age.value >= age.max) { pos = p; break; }
          immature++;
          if (!bestAge || age.value > bestAge.value) bestAge = age;
        }
      }
      if (!pos) {
        if (dug === 0) {
          if (deferred) throw new SkillBlocked(treeWalkHint(deferred), [], 'local', 'route-obstructed');
          const treeHint = () => !exact && treeSearchTarget(block) ? `。${findEmptyHint(bot, ctx, block, false)}` : '';
          if (structureVisible > 0) {
            throw new SkillBlocked(`${structureNote()}；附近没有可用的采集来源`
              + `${protectedVisible > 0 ? `，另有 ${protectedVisible} 处已知受服务端保护` : ''}`
              + `${immature > 0 ? `，另有 ${immature} 处未成熟` : ''}${treeHint()}`, [], 'local');
          }
          if (preservedVisible > 0) {
            throw new SkillBlocked(`${preservedNote()}；附近没有可用的自然采集来源`
              + `${protectedVisible > 0 ? `，另有 ${protectedVisible} 处已知受服务端保护` : ''}`
              + `${immature > 0 ? `，另有 ${immature} 处未成熟` : ''}${treeHint()}`, [], 'local', 'protection-denied');
          }
          if (protectedVisible > 0) {
            throw new SkillBlocked(`附近看见 ${protectedVisible} 处${zhName(block)}已知受保护，不能作为采集目标` +
              `${immature > 0 ? `；另有 ${immature} 处未成熟` : ''}；换一处寻找${treeHint()}`, [], 'server');
          }
          if (immature > 0) {
            throw new SkillBlocked(
              exact
                ? `${cellText(exact)} 的${zhName(block)}未成熟 (age ${bestAge!.value}/${bestAge!.max})，本次只核对指定格，未采收。先找其他已成熟作物或核对库存，别立即折返这格。`
                : `48 格内可见且可采的${zhName(block)}都还没长成(看见 ${immature} 格,最高 age ${bestAge!.value}/${bestAge!.max})，未采收`,
              [], 'local', 'target-not-ready',
            );
          }
          if (keptCane) throw new SkillBlocked(keepCane, [], 'local', 'target-not-ready');
          if (onlyMature && noAge > 0) {
            throw new SkillBlocked(`${zhName(block)}没有 age 状态,"只收熟的"用不上;去掉 mature 就照常挖`);
          }
          if (skippedSupports.size > 0) throw new SkillBlocked(`${supportNote()}；附近没有其他可见采集来源`,
            [], 'local', 'target-not-ready');
          const scene: string[] = [];
          if (lastTunnelKey) scene.push(`已经挖到 (${lastTunnelKey}) 跟前,那儿也没有`);
          // 「扫得到但一处都看不见」与「压根没有」是两件事,措辞分开;但都不报
          // 看不见那些的坐标与处数——那正是要收掉的穿墙情报。
          const buriedNote = buried ? '。buried 只管看得见但走不过去的目标；没有可见目标，不会挖掘未知矿脉' : '';
          throw new SkillBlocked(
            `附近看不见${onlyMature ? '熟着的' : ''}${zhName(block)}` +
            `${sourceHint ? `。${sourceHint}` : ''}${buriedNote}。${findEmptyHint(bot, ctx, block, false)}`,
            scene, 'local', 'target-not-visible',
          );
        }
        if (immature > 0) ranOutImmature = immature;
        ranOutProtected = protectedVisible;
        ranOutStructure = structureVisible;
        ranOutPreserved = preservedVisible;
        ranOut = true;
        break;
      }
      const chosen = bot.blockAt(pos);
      if (chosen) {
        const permission = breakPermissionNote(bot, chosen);
        if (permission) throw new SkillBlocked(permission, [], 'server', 'protection-denied');
      }
      if (toolFact === undefined) {
        // 出发前选工具并读取挖掘等级，提前提供掉落条件。
        const first = bot.blockAt(pos);
        if (first) {
          await equipToolFor(bot, first, ctx, miningToolPlan(tool));
          toolFact = harvestFact(bot, first);
        }
      }
      scaffold ??= beginTemporaryScaffold(bot);
      const needsApproach = !chosen || !bot.canDigBlock(chosen) || !interactionBlockVisible(bot, pos);
      const tree = needsApproach && chosen && !exact && !onlyMature && isNaturalLogName(chosen.name) ? chosen : null;
      if (tree) {
        pos = await approachTreeLog(bot, ctx, tree, !lowerCut);
        if (!pos.equals(tree.position)) lowerCut = { name: tree.name, at: pos };
      }
      try {
        // GoalLookAtBlock 的射线无法命中空碰撞形状；这类目标按距离走近，
        // 由 digBlock 的 canDigBlock 按服务端 5.1 格可及判据决定能否挖掘。
        if (needsApproach && !tree) {
          const goal = chosen?.boundingBox === 'empty'
            ? new goals.GoalNear(pos.x, pos.y, pos.z, 2)
            : new goals.GoalLookAtBlock(pos, bot.world, { reach: 4 });
          await gotoGoal(bot, goal, ctx);
        }
      } catch (err) {
        if (err instanceof Aborted || (err instanceof SkillBlocked && err.code === 'navigation-location-changed')) throw err;
        // "buried":true = 她读过受阻现场之后的显式决定:看得见但走不过去,就挖条路过去。
        // 它管的是"够不够得着",不是"看不看得见"——目标早在上面过了视线闸。
        const key = `${pos.x},${pos.y},${pos.z}`;
        if (buried && tunnels < 4 && lastTunnelKey !== key) {
          lastTunnelKey = key;
          tunnels++;
          routeNote(bot, ctx, pos);
          await gotoGoal(bot, new goals.GoalNear(pos.x, pos.y, pos.z, 1), ctx).catch(() => undefined);
          dropGoal(bot, 'task', '挪到位,接着挖', ctx.diag);
          i--;
          continue;
        }
        if (dug === 0 && sourceHint && err instanceof SkillBlocked) {
          throw withRouteScene(bot, ctx, new SkillBlocked(`${err.message}。${sourceHint}`, err.scene), pos, [
            `看得见的${zhName(block)}在 (${pos.x}, ${pos.y}, ${pos.z})`,
          ]);
        }
        throw withRouteScene(bot, ctx, err, pos, [
          `看得见的${zhName(block)}在 (${pos.x}, ${pos.y}, ${pos.z})`,
        ]);
      }
      // 挖掘前撤掉寻路目标，避免 LookAt 随方块变化重算并调用 stopDigging。
      dropGoal(bot, 'task', '挖掘期间寻路器歇手', ctx.diag);
      const target = bot.blockAt(pos);
      if (!target || !isTarget(target.name)) continue; // 移动期间目标方块可能被移除或掉落。
      if (isSupport(target)) { i--; continue; }
      const structure = blueprintCollectSource(bot, pos, ctx);
      if (structure !== null) { rememberStructure(pos, structure); i--; continue; }
      const preservedBeforeEquip = preservedReason(pos);
      if (preservedBeforeEquip !== null) { rememberPreserved(pos, preservedBeforeEquip); i--; continue; }
      if (!interactionBlockVisible(bot, pos)) throw new SkillBlocked(`现在看不见${zhName(target.name)},没挖它`,
        [], 'local', 'target-not-visible');
      // 走近途中目标可能被其他玩家收获后重新播种；执行刻必须再核验。
      if (onlyMature) {
        const age = cropAgeAt(bot, pos);
        if (!age || age.value < age.max) { i--; continue; }
      }
      checkAbort(ctx);
      const cutWorld = tree && !pos.equals(tree.position) ? readWorldIdentity(bot) : null;
      await equipToolFor(bot, target, ctx, miningToolPlan(tool));
      if (tree && cutWorld) {
        checkAbort(ctx);
        const now = readWorldIdentity(bot);
        if (cutWorld.revision !== now.revision || cutWorld.dimensionType !== now.dimensionType)
          throw new SkillBlocked('采集期间世界已变化，原树干需重新核对', [], 'local', 'navigation-location-changed');
        if (!canCutLowerTrunk(bot, ctx, tree, pos))
          throw new SkillBlocked('低处树干的可见性、可及性或采集条件已有变化，未挖掘', [], 'local', 'target-not-ready');
      }
      const live = bot.blockAt(pos);
      if (!live || !isTarget(live.name)) continue;
      if (isSupport(live)) { i--; continue; }
      const liveStructure = blueprintCollectSource(bot, pos, ctx);
      if (liveStructure !== null) { rememberStructure(pos, liveStructure); i--; continue; }
      const preservedBeforeDig = preservedReason(pos);
      if (preservedBeforeDig !== null) { rememberPreserved(pos, preservedBeforeDig); i--; continue; }
      // Automatic tool selection is known only after equip. Freeze the actual
      // product before the first cut and keep the original bag as baseline.
      if (!dug && leafTarget && !clipping && bot.heldItem?.name === 'shears') {
        clipping = true;
        countedDrops = dropNamesOf(bot, ids, 'shears');
        before = 0;
        for (const id of countedDrops) before += inventoryBefore.get(id) ?? 0;
      }
      // Recheck at the cut, including the actual variant of a category such as
      // log. Pickup en route or an earlier cut may have filled the last slot.
      capacityStop = dropCapacityIssue(bot, cropProduce[live.name] ? [cropProduce[live.name]] :
        ids.length > 1 ? dropNamesOf(bot, [live.type], clipping ? 'shears' : bot.heldItem?.name) : countedDrops, ctx.inventorySynced);
      if (capacityStop) {
        if (!dug) throw new SkillBlocked(capacityStop);
        break;
      }
      // A neighbour may have removed or obscured the supporting segment while we approached.
      if (live.name === 'sugar_cane' && !hasVisibleCaneBelow(bot, pos)) {
        if (!dug) throw new SkillBlocked(keepCane, [], 'local', 'target-not-ready');
        keptCane = true;
        break;
      }
      const mark = countGains();
      checkAbort(ctx);
      await digBlock(bot, live, ctx);
      dug++;
      if (CROP_MAX_AGE[live.name] !== undefined) {
        const at = { x: pos.x, y: pos.y, z: pos.z };
        const cell = `${live.name}@(${at.x},${at.y},${at.z})`;
        harvested.push(cell);
        ctx.diag?.write({ lane: 'skill', event: 'crop-harvest', level: 'info', taskId: ctx.taskId,
          msg: `已收割作物格 ${cell}`, data: { dimension: dimensionOf(bot), at, block: live.name,
            ordinal: harvested.length, evidence: 'dig-completed', inventoryGain: 'checked-separately' } });
      } else {
        ctx.diag?.write({ lane: 'skill', event: 'collect-cell', taskId: ctx.taskId,
          msg: `已采集 ${live.name} ${cellText(pos)}`, data: { block: live.name,
            at: { x: pos.x, y: pos.y, z: pos.z }, dimension: dimensionOf(bot), ordinal: dug } });
      }
      ctx.progress?.(dug, count);
      await collectDrops(bot, pos, countedDrops, countGains, mark, ctx);
      if (clipping) {
        if (dug < count) {
          capacityStop = dropCapacityIssue(bot, countedDrops, ctx.inventorySynced);
          if (capacityStop) break;
        }
        // One late pickup may arrive with the next stack update. Repeated
        // unconfirmed cuts must not multiply a pickup wait by the batch size.
        missedClips = countGains() > mark ? 0 : missedClips + 1;
        if (missedClips >= 2) {
          capacityStop = '连续两次剪叶未确认入包，先核对背包和脚边掉落，暂停继续剪取';
          break;
        }
      }
      // 挖完一块后仍零入包且背包无任何可容纳目标掉落的空位，立刻停止继续把剩余方块挖落在地。
      if (countGains() === before && !canInventoryAcceptDrops(bot, countedDrops)) break;
      if (!exact) await keep.light(undefined, 'travel');
      if (dug < count) {
        await ctx.checkpoint?.(() => settleOnGround(bot, ctx, 1_500));
      }
    }
    // 挖掘等级不够时它是"入包 0 个"唯一说得出口的解释,凡是回执都带上
    const toolTail = toolFact ? `。${toolFact}` : '';
    const gained = countGains() - before;
    if (gained <= 0) {
      // 挖掉方块与物品入包分别报告；collect 入包为零时不能算完成。
      if (dug <= 0) {
        throw new SkillBlocked(`一块${zhName(block)}都没挖到,入包 0 个`, toolFact ? [toolFact] : [], 'server');
      }
      if (clipping) {
        const reason = dropCapacityIssue(bot, countedDrops, ctx.inventorySynced) ?? capacityStop ?? '核对背包和附近可见掉落';
        throw new SkillBlocked(`剪了 ${dug} 块${zhName(block)}，未确认入包；${reason}${toolTail}`, [], 'server');
      }
      // 某些服务端或新版方块的掉落表缺项。不能在背包确有净增时断言「一个都没掉」；
      // 也不能把顺路拾取的物品冒充为目标掉落，因此只报告本步可观察的库存事实。
      const unmappedDrop = !cropProduce[block] && gains.size === 1 && gains.has(block);
      const observed = unmappedDrop ? invGains(inventoryBefore, bot) : [];
      if (observed.length > 0) {
        if (dug < count) ctx.partial?.(`要 ${count} 块只挖到 ${dug} 块`);
        return await finish(`挖了 ${dug} 块${zhName(block)}${dug < count ? `(要 ${count} 块)` : ''};`
          + `掉落表未列出对应物品,本步背包净增:${observed.join('、')}`
          + `${dug < count ? ';近处再没有看得见的了' : ''}${toolTail}${litTail()}`);
      }
      // 概率掉落方块(drops 简表为空):挖成了没掉东西是正常结局,这一条不动
      const blocksReg = bot.registry.blocks as unknown as Record<number, { drops?: unknown[] }>;
      const certain = ids.some((id) => (blocksReg[id]?.drops ?? []).length > 0);
      if (!certain) {
        return await finish(`挖了 ${dug} 块${zhName(block)};这东西只按概率掉物品,这次一个都没掉${toolTail}${litTail()}`);
      }
      // 入包为零时检查是否包满，明确受阻来源。
      const full = bot.inventory.items().length >= INVENTORY_SLOTS;
      throw new SkillBlocked(
        full
          ? `挖掉了 ${dug} 块${zhName(block)}${dug < count ? `(要 ${count} 块)` : ''},` +
            `但背包 ${INVENTORY_SLOTS} 格全满了,掉的东西进不来,都落在挖矿的地方了${toolTail}`
          : `挖掉了 ${dug} 块${zhName(block)}${dug < count ? `(要 ${count} 块)` : ''},` +
            `方块已经不在了,但一个都没进包:掉落物没捡到${toolTail}`,
        toolFact ? [toolFact] : [], 'server',
      );
    }
    // 部分完成必须显式报告,防止后续步骤误判所需库存已经到齐。
    if (dug < count) {
      const why = capacityStop ? capacityStop : deferred ? treeWalkHint(deferred) : keptCane ? keepCane : ranOutStructure > 0
        ? `剩下看见的 ${ranOutStructure} 处是登记蓝图结构材料`
        : ranOutPreserved > 0
        ? `剩下看见的 ${ranOutPreserved} 处是疑似建筑或关联构件`
        : ranOutProtected > 0
        ? `剩下看见的 ${ranOutProtected} 处已知受保护，不能采集`
        : ranOutImmature > 0
        ? `熟着的就这些,还有 ${ranOutImmature} 格没长成的留在地里`
        : ranOut ? '近处再没有看得见的了' : '有几块走到跟前就不在了';
      const spent = ranOut && treeSearchTarget(block) ? `。${findEmptyHint(bot, ctx, block, false)}`
        : ranOut && !keptCane && ranOutImmature === 0 && ranOutStructure === 0 && ranOutPreserved === 0
        ? exhaustedMarkNote(bot, ctx, block) : '';
      ctx.partial?.(clipping ? `剪了 ${dug}/${count} 块，实际入包 ${gained} 个；${why}` : `要 ${count} 块只挖到 ${dug} 块`);
      return await finish(`挖了 ${dug} 块${zhName(block)}(要 ${count} 块),入包 ${gained} 个;${why}${spent}${toolTail}${litTail()}`);
    }
    if (clipping && gained < count) {
      ctx.partial?.(`剪了 ${dug} 块，实际入包 ${gained} 个；先核对背包和附近掉落`);
    }
    return await finish(`挖了 ${dug} 块${zhName(block)},实际入包 ${gained} 个${toolTail}${litTail()}`);
  } catch (err) {
    if (err instanceof SkillBlocked && harvested.length > 0) err.scene.push(harvestCellsNote());
    if (scaffold && !scaffold.finished && !ctx.aborted() && err instanceof SkillBlocked) {
      const cleanup = await reclaimTemporaryScaffold(bot, ctx, scaffold);
      if (cleanup) err.scene.push(cleanup.replace(/^;/, ''));
    }
    throw err;
  } finally {
    if (scaffold) closeTemporaryScaffold(scaffold);
  }
}

/** 「这里有你登记的路标」按这个半径算:一处资源点的量级,不是一片地区 */
export const EXHAUSTED_MARK_RADIUS = 32;

/** 采空时并列报告附近已登记的路标，不自动修改路标 note。 */
export function exhaustedMarkNote(bot: Bot, ctx: SkillContext, block: string): string {
  const here = ctx.marks?.()?.around(bot.entity.position, EXHAUSTED_MARK_RADIUS) ?? [];
  if (here.length === 0) return '';
  const names = here.map((m) => `「${m.name}」(记于 ${ctx.clock?.(m.at) ?? '不知道什么时候'})`).join('、');
  return `;这一片的${zhName(block)}挖完了,这里有你登记的路标${names}`;
}

/** find 边走边找的扫描步长,小于感知半径,避免跨越目标。 */
export const EXPLORE_LEG = 24;

/** 站着扫一单最多报几处 */
export const FIND_HITS_MAX = 8;

/** 一般生成在建筑物里的方块:找不到时该说的是「进屋/隔窗才看得见」 */
export const INDOOR_TARGETS = new Set([
  'chest', 'trapped_chest', 'barrel', 'furnace', 'blast_furnace', 'smoker',
  'crafting_table', 'bookshelf', 'brewing_stand', 'lectern', 'smithing_table',
]);

const OBSERVATION_BLOCK_SUFFIX = /(?:_door|_trapdoor|_bed|_button|_pressure_plate|_fence_gate|_sign|_wall_sign)$/;

/** 可作为采集物的方块按破坏权限筛选；容器和可交互设施仍按观察目标搜索。 */
function resourceFindTarget(bot: Bot, ids: number[]): boolean {
  const matched = new Set(ids);
  const items = bot.registry.itemsByName as Record<string, unknown>;
  const blocks = (bot.registry.blocks ?? {}) as Record<number, { drops?: unknown[] }>;
  return Object.entries(bot.registry.blocksByName).some(([name, def]) => {
    if (!matched.has(def.id) || INDOOR_TARGETS.has(name) || OBSERVATION_BLOCK_SUFFIX.test(name)) return false;
    return items[name] !== undefined || (blocks[def.id]?.drops?.length ?? 0) > 0
      || CROP_MAX_AGE[name] !== undefined;
  });
}

/** Leaf sightings suggest where to look next. They never supply a trunk hit or authorize digging. */
function treeExplorationHint(bot: Bot, ctx: SkillContext, target: string, radius: number): string {
  const foliage = (name: string) => name === 'crimson_stem' ? 'nether_wart_block'
    : name === 'warped_stem' ? 'warped_wart_block' : name.replace(/_log$/, '_leaves');
  const names = isNaturalLogName(target) ? [target] : Object.keys(bot.registry.blocksByName)
    .filter(name => isNaturalLogName(name) && (target === '#logs' || name.endsWith('_log')));
  const leaves = new Set(names.map(foliage));
  const ids = [...leaves].flatMap(name => bot.registry.blocksByName[name]?.id ?? []);
  const me = bot.entity.position;
  const next = (direction: Direction, distance: number) =>
    `可选 ${JSON.stringify({ skill: 'find', target, direction, distance })}，沿途再核对树干和保护状态`;
  // Dense forests can contain many thousands of leaves. A bounded sample is a clue only.
  if (ids.length > 0) {
    for (const at of bot.findBlocks({ matching: ids, maxDistance: radius, count: 96 })) {
      const dx = at.x + .5 - me.x, dz = at.z + .5 - me.z;
      const distance = Math.round(Math.hypot(dx, dz));
      const dir = bearing(dx, dz);
      if (!dir || distance < 5) continue;
      const leaf = bot.blockAt(at);
      if (!leaf || !leaves.has(leaf.name) || !isNaturalLeafBlock(leaf) || !observedBlock(bot, at)) continue;
      if (knownProtectedBreakTarget(bot, at) || blueprintCollectSource(bot, at, ctx)
        || protectedCollectWork(bot, at, leaf.name, ctx)) continue;
      return `${DIRECTION_ZH[dir]}边水平约 ${distance} 格可见${zhName(leaf.name)}，仅为树冠线索，未确认可采原木。`
        + next(dir, Math.min(distance, EXPLORE_LEG));
    }
  }
  if (radius < FIND_STATIC_MAX) return `可扩大原地观察范围 ${JSON.stringify({ skill: 'find', target, distance: FIND_STATIC_MAX })}`;
  const feet = feetOf(bot);
  for (const dir of Object.keys(DIRECTIONS) as Direction[]) {
    const [dx, dz] = DIRECTIONS[dir];
    const at = new Vec3(feet.x + dx * 6, feet.y, feet.z + dz * 6);
    const clear = [-1, 0, 1].every(dy => {
      const p = at.offset(0, dy, 0);
      const b = bot.blockAt(p);
      return b && observedBlock(bot, p) && dryIdleSurface(b.name, blockProp(b, 'waterlogged'));
    });
    if (!clear || !standableCell(bot, at)) continue;
    const distance = Math.round(Math.hypot(at.x - feet.x, at.z - feet.z));
    return `未确认林地，${DIRECTION_ZH[dir]}边约 ${distance} 格可见开阔落脚处，路线未验证。${next(dir, distance)}`;
  }
  return '当前视野未确认林地或开阔落脚处，可换观察点再找，或查库存换料';
}

/** 找不到可见目标时，按目标类别和当前现场提供探索提示。 */
export function findEmptyHint(bot: Bot, ctx: SkillContext, target: string, isEntity: boolean, radius = FIND_STATIC_MAX): string {
  if (!isEntity && INDOOR_TARGETS.has(target)) {
    return `${zhName(target)}这类多半在屋里,隔着墙看不见——走到门口或者窗户跟前才照得见`;
  }
  if (!isEntity && /(_ore|ancient_debris)$/.test(target)) {
    return `埋在石头里的${zhName(target)}看不见,得先挖开:tunnel 挖一条过去、或者顺着洞穴走,` +
      '暴露在洞壁上的才找得到';
  }
  const risks = travelRisks(bot, ctx);
  if (!isEntity && treeSearchTarget(target)) {
    return treeExplorationHint(bot, ctx, target, radius) + (risks.length ? `。出发前留意，${risks.join('、')}` : '');
  }
  if (risks.length === 0) {
    return isEntity
      ? '活物会跑,换个方向走一段再找,或者等它们自己晃过来'
      : '给个 direction 走一段再找,站着只看得到眼前这一圈';
  }
  return `${isEntity ? '这会儿附近没有' : '原地看不见'};要走过去找就加 direction ——` +
    `但${risks.join('、')},这一趟要想清楚`;
}

/**
 * 出这一趟门当下的三个读数:天光、手上有没有趁手的家伙、有没有重生点。
 * 只报读数,一条都不构成拦阻(「出发前试算只拦事实,不拦权衡」)。
 */
export function travelRisks(bot: Bot, ctx: SkillContext): string[] {
  const out: string[] = [];
  if (isNight(bot.time?.timeOfDay ?? 0)) out.push('现在是夜里');
  if (!bestWeapon(bot)) out.push('你空着手(包里没有趁手的家伙)');
  const spawn = ctx.spawnAnchor?.();
  if (!spawn) out.push(spawn === null ? '你现在没有重生点' : '你的个人重生点尚未核实');
  return out;
}

/** find 的一次扫描命中:在哪、叫什么、是不是活物 */
export interface ExploreHit { x: number; y: number; z: number; what: string; entity: boolean; sourceItem?: string }

export function findKind(hit: ExploreHit | null, entityName: string | null): FindKind {
  return hit?.entity || entityName !== null ? 'entity' : 'block';
}

/** 方块周围最近的可站落点，包含方块上方；没有则返回 null，方块占用格本身不可站。 */
export function approachCell(bot: Bot, c: Cell): Cell | null {
  const me = bot.entity.position;
  return [
    { x: c.x, y: c.y + 1, z: c.z },
    { x: c.x + 1, y: c.y, z: c.z }, { x: c.x - 1, y: c.y, z: c.z },
    { x: c.x, y: c.y, z: c.z + 1 }, { x: c.x, y: c.y, z: c.z - 1 },
  ]
    .filter((s) => standableCell(bot, s))
    .sort((a, b) => Math.hypot(a.x - me.x, a.y - me.y, a.z - me.z)
      - Math.hypot(b.x - me.x, b.y - me.y, b.z - me.z))[0] ?? null;
}

export function findHitText(bot: Bot, hit: ExploreHit): string {
  const point = `(${hit.x}, ${hit.y}, ${hit.z})`;
  if (hit.entity) return `seenAt=${point}(它会动,这是看见那一刻的位置)`;
  const stand = approachCell(bot, hit);
  const age = cropAgeAt(bot, new Vec3(hit.x, hit.y, hit.z));
  const growth = age ? `;生长阶段 ${age.value}/${age.max}${age.value >= age.max ? '，已成熟' : '，未成熟'}` : '';
  return `blockAt=${point}(目标方块占用格,不是可站落点` +
    `${stand ? `;贴着它站得住的是 ${cellText(stand)},goto 走这一格` : ''}${growth})`;
}

export function findAgeText(ageMs: number): string {
  const seconds = Math.floor(ageMs / 1000);
  if (seconds < 60) return `${seconds} 秒前`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes} 分钟前` : `${Math.floor(minutes / 60)} 小时前`;
}

export function findHistoryNote(ctx: SkillContext, target: string, kind: FindKind): string {
  const hit = ctx.search.history.recall(ctx.search.scope(), target, kind);
  if (!hit) return '';
  const point = `(${hit.at[0]}, ${hit.at[1]}, ${hit.at[2]})`;
  const where = hit.kind === 'entity'
    ? `seenAt=${point};活物此后可能已经移动`
    : `blockAt=${point};这是目标方块占用格,不是可站落点`;
  return `;真实历史观察:${findAgeText(hit.ageMs)}曾看见${hit.what},${where},现在没有复见,只能当过期线索`;
}

export function rememberFindHit(ctx: SkillContext, target: string, hit: ExploreHit): void {
  ctx.search.history.remember(ctx.search.scope(), {
    target,
    kind: findKind(hit, null),
    what: hit.what,
    at: [hit.x, hit.y, hit.z],
  });
}

/** A drop-index hit observes a source block, never a quantity of its possible loot. */
export function findBlockObservation(bot: Bot, target: string, actualName: string): { what: string; sourceItem?: string } {
  target = registryTargetName(bot, target);
  const exact = !!bot.registry.blocksByName[target];
  const direct = (target.startsWith('#') && untilBlockIds(bot,[target]).ids.includes(bot.registry.blocksByName[actualName]?.id)) || actualName === target || (!exact && (actualName.endsWith(`_${target}`) || actualName.startsWith(`${target}_`)));
  return direct ? { what: zhName(actualName) } : {
    what: `${zhName(actualName)}（${zhThing(target)}的可能产出来源，尚未观察到该掉落，不保证产出）`, sourceItem: target,
  };
}
export function findObservedSummary(hits: ExploreHit[], targetName: string): string {
  return hits.some(hit => hit.sourceItem)
    ? `${hits.length} 处匹配方块（含${targetName}的可能产出来源；数量是方块数，不是${targetName}数量）`
    : `${hits.length} 处${targetName}`;
}

/** target 是不是实体类型 id(sheep、cow、zombie);玩家不算,找玩家有 goto_player */
export function matchEntityName(bot: Bot, name: string): string | null {
  const n = registryTargetName(bot, name.toLowerCase());
  const entities = (bot.registry as unknown as { entitiesByName?: Record<string, unknown> }).entitiesByName;
  return entities?.[n] ? n : null;
}

export function resolveFindTarget(bot: Bot, target: string): { ids: number[]; entityName: string | null; profession?: string } {
  target = registryTargetName(bot, target);
  if (target.startsWith('#')) return { ids: untilBlockIds(bot, [target]).ids, entityName: null };
  const entity = matchEntityName(bot, target);
  // zombie_head / skeleton_skull 之类方块不能把精确实体名抢走；
  // 若本身也是精确方块名，仍按方块找，避免改变 find tnt 的含义。
  const exactBlock = (bot.registry.blocksByName as Record<string, unknown>)[target] !== undefined;
  if (entity && !exactBlock) return { ids: [], entityName: entity };
  // Exact registry entries take precedence over a profession alias. This is
  // a read-only selector, never a licence to buy from the nearest villager.
  const exactItem = (bot.registry.itemsByName as Record<string, unknown> | undefined)?.[target] !== undefined;
  const job = !exactBlock && !exactItem && tradingProfession(target);
  if (job && matchEntityName(bot, 'villager')) return { ids: [], entityName: 'villager', profession: job.label };
  // Some registries omit age-dependent crop drops. Search planted blocks
  // without changing harvest permissions, recipes or the reported inventory.
  if (!exactBlock && (target==='beetroot'||target==='potato'||target==='carrot') &&
      bot.registry.itemsByName?.[target]) {
    const planted=bot.registry.blocksByName[target==='potato'?'potatoes':target+'s'];
    if (planted) return { ids:[planted.id], entityName:null };
  }
  return { ids: matchBlockIds(bot, target), entityName: null };
}

/**
 * `#logs` 这种写法只在 `until` 名单里认。原文案「不认识「#logs」这种方块或实体」
 * 让她把一个还能用的能力从工具箱里划掉了(笔记原文:「#ores 标签执行器不认」)。
 * 不认识别的词时返回 null,由调用方说自己那句。
 */
export function categoryScopeText(target: string): string | null {
  if (!target.startsWith('#')) return null;
  const key = target.slice(1);
  const known = UNTIL_CATEGORIES[key] !== undefined;
  const example = key === 'logs' ? 'oak_log' : key === 'ores' ? 'iron_ore' : null;
  return `「${target}」是 until 名单的写法${known ? '' : `(名单只有 ${UNTIL_CATEGORY_DOC})`};`
    + `target 这里写裸名 ${key.replace(/s$/, '')}${example ? ` 或具体 id ${example}` : ''}`;
}

/** 朝指定方向循环移动并扫描;调用方决定目标与方向。方块与实体走同一条感知规则。 */
export async function skillFind(
  bot: Bot,
  target: string,
  direction: Direction | undefined,
  distance: number,
  ctx: SkillContext,
  /** 行军途中的早停名单:路上碰到这里头任何一样就正常收束(站着扫用不上) */
  until?: readonly string[],
): Promise<string> {
  target = registryTargetName(bot, target);
  const { ids, entityName, profession } = resolveFindTarget(bot, target);
  if (ids.length === 0 && entityName === null) {
    throw new SkillBlocked((target.startsWith('#') ? `本服没有可观察的方块匹配类别 ${target.slice(0,80)}。已知类别 ${UNTIL_CATEGORY_DOC}；也可以给出具体方块 ID。` : null) ?? `不认识「${target.slice(0, 80)}」这种方块或实体；用 mc_help {skills:["find"]} 核对 target，用 mc_knowledge {action:"search",kind:"block",query:"log"} 查询方块英文 ID；实体请用当前连接的具体实体 ID（如 zombie），不支持 hostile/tree 类别`);
  }
  const treeSearch = entityName === null && treeSearchTarget(target);
  const resourceSearch = treeSearch || (entityName === null && resourceFindTarget(bot, ids));
  const structureSearch = resourceSearch && (treeSearch || direction !== undefined);
  let retainedCane: Vec3 | undefined;
  const deniedSeen = new Set<string>();
  const structureSeen = new Map<string, string>();
  const unverifiedWood = new Set<string>();
  const deferredWood = new Set<string>();
  let failedTree: Vec3 | undefined;
  const verifiedTrees = new Set<string>();
  const structureSource = (p: { x: number; y: number; z: number }): string | null =>
    blueprintCollectSource(bot, new Vec3(p.x, p.y, p.z), ctx);
  const candidate = (p: Vec3): boolean => {
    if (resourceSearch && knownProtectedBreakTarget(bot, p)) {
      deniedSeen.add(`${p.x},${p.y},${p.z}`);
      return false;
    }
    if (target === 'sugar_cane' && !hasVisibleCaneBelow(bot, p)) {
      retainedCane ??= p;
      return false;
    }
    if (resourceSearch && ctx.works) {
      const at = new Vec3(p.x,p.y,p.z);
      const name = bot.blockAt(at)?.name;
      if (name && protectedCollectWork(bot, at, name, ctx)) {
        deniedSeen.add(cellKeyOf(at));
        return false;
      }
    }
    const structure = structureSearch ? structureSource(p) : null;
    if (structure) {
      structureSeen.set(`${p.x},${p.y},${p.z}`, structure);
      return false;
    }
    if (treeSearch) {
      const block = bot.blockAt(p);
      if (!block || isTemporaryScaffoldBlock(bot, block) || !naturalTreeSource(bot, block, verifiedTrees)) {
        unverifiedWood.add(cellKeyOf(p));
        return false;
      }
      if (deferredTreeWalk(bot, block)) {
        deferredWood.add(cellKeyOf(p));
        failedTree ??= p;
        return false;
      }
    }
    return true;
  };
  const excludedStructure = (p: Vec3): boolean => structureSearch && structureSource(p) !== null;
  const deniedNote = (): string => (deniedSeen.size > 0
    ? `;另看见 ${deniedSeen.size} 处同类方块已知受保护，没有列为采集目标` : '')
    + (retainedCane ? `;另见甘蔗${cellText(retainedCane)}，未确认下方还有甘蔗，留根不采这格` : '')
    + (failedTree ? ';' + treeWalkHint(failedTree) : '')
    + (unverifiedWood.size > 0
      ? `;另看见 ${unverifiedWood.size} 格木料疑似建筑或未核实天然树冠，collect 会保留` : '')
    + (structureSeen.size > 0
      ? `;另看见 ${structureSeen.size} 处同类方块是登记蓝图${[...new Set(structureSeen.values())]
        .map((key) => `「${key}」`).join('、')}的结构材料，collect 会保留，没有列为批量采集来源` : '');
  const historyNote = (kind: FindKind): string => {
    const past = ctx.search.history.recall(ctx.search.scope(), target, kind);
    if (past?.kind === 'block') {
      const point = new Vec3(...past.at);
      if (treeSearch && (deferredWood.has(cellKeyOf(point)) || unverifiedWood.has(cellKeyOf(point)) || deniedSeen.has(cellKeyOf(point))
        || structureSeen.has(cellKeyOf(point)))) return '';
      if (target === 'sugar_cane' && retainedCane) return '';
      if ((resourceSearch && knownProtectedBreakTarget(bot, point)) || excludedStructure(point)) return '';
    }
    return findHistoryNote(ctx, target, kind);
  };
  const originScope = ctx.search.scope();
  ctx.search.history.sync(originScope);
  const continuation = direction === undefined ? undefined : ctx.findContinuation;
  const start = continuation?.origin ?? { x: bot.entity.position.x, z: bot.entity.position.z };
  const startWorld = readWorldIdentity(bot);
  const startDimension = worldDimensionOf(bot);
  const finish = (text: string, hit: ExploreHit | null): string => {
    if (hit) {
      if (profession) text += '。看报价用 use target:"villager"+当场 entityId，勿点坐标。';
      const here = ctx.search.scope();
      if (here.realm === originScope.realm && here.connectionGeneration === originScope.connectionGeneration
        && here.dimension === originScope.dimension && readWorldIdentity(bot).revision === startWorld.revision
        && worldDimensionOf(bot) === startDimension) rememberFindHit(ctx, target, hit);
    }
    return text;
  };

  // 定向找农作物通常是为了收获。幼苗可以由站着 find 查看 age，但不能让
  // 定向搜索在出发点因一棵未成熟作物立刻宣称找到可采集目标。
  const harvestSearch = direction !== undefined && CROP_MAX_AGE[target] !== undefined;
  // find resolves exact entity IDs before item names (chicken is also food).
  const targetName = profession ? '村民（'+profession+'）' : entityName ? zhEntity(entityName) : zhThing(target);
  const searchedName = harvestSearch ? `成熟${targetName}` : targetName;
  const noFindText = (): string => retainedCane ? '没找到可留根采收的甘蔗' : failedTree ? `没看见其他符合采集条件的${searchedName}`
    : treeSearch ? `没看见符合天然树采集条件的${searchedName}`
    : structureSeen.size > 0
    ? `没看见可作为批量采集来源的${searchedName}`
    : deniedSeen.size > 0 ? `没找到未被标记保护的${searchedName}` : `没看见${searchedName}`;
  let sawImmature = false;

  const scan = async (): Promise<ExploreHit | null> => {
    // 与 collect/世界快照同一条感知规则:看得见才算找到
    if (entityName) {
      let best: ExploreHit | null = null;
      let bestD = 48;
      for (const key of Object.keys(bot.entities)) {
        const e = bot.entities[key];
        if (!e?.position || e === bot.entity) continue;
        if (e.isValid===false || (e.name ?? '').toLowerCase() !== entityName) continue;
        const d = e.position.distanceTo(bot.entity.position);
        if (d < bestD && canSeeEntity(bot, e)) {
          if (profession && villagerNote(e) !== profession) continue;
          bestD = d;
          const note = entityObservationNote(bot as never, e as never);
          best = {
            x: Math.round(e.position.x), y: Math.round(e.position.y), z: Math.round(e.position.z),
            what: `${observedEntityLabel(bot, e)}${note ? `(${note})` : ''}`, entity: true,
          };
        }
      }
      return best;
    }
    verifiedTrees.clear();
    let p:Vec3 | undefined;
    for await (const q of visibleSearch(bot,ids,48,ctx)) {
      if (!canSeeBlockAt(bot,q) || !candidate(q)) continue;
      if (harvestSearch) {
        const age = cropAgeAt(bot,q);
        if (!age) continue;
        if (age.value < age.max) { sawImmature = true; continue; }
      }
      p=q;
      break;
    }
    // 回执使用扫描到的实际方块名:target 可能来自不可靠的视觉识别
    return p ? { x: p.x, y: p.y, z: p.z, ...findBlockObservation(bot, target, bot.blockAt(p)?.name ?? target), entity: false } : null;
  };

  /** 站着扫用:这一刻看得见的全部,按距离排。 */
  const scanAll = async (radius: number): Promise<ExploreHit[]> => {
    const me = bot.entity.position;
    const out: ExploreHit[] = [];
    if (entityName) {
      for (const key of Object.keys(bot.entities)) {
        const e = bot.entities[key];
        if (!e?.position || e === bot.entity) continue;
        if (e.isValid===false || (e.name ?? '').toLowerCase() !== entityName) continue;
        if (e.position.distanceTo(bot.entity.position) > radius) continue;
        if (!canSeeEntity(bot, e)) continue;
        if (profession && villagerNote(e) !== profession) continue;
        const note = entityObservationNote(bot as never, e as never);
        out.push({
          x: Math.round(e.position.x), y: Math.round(e.position.y), z: Math.round(e.position.z),
          what: `${observedEntityLabel(bot, e)}${note ? `(${note})` : ''}`, entity: true,
        });
      }
    } else {
      for await (const q of visibleSearch(bot,ids,radius,ctx,true)) {
        if (!canSeeBlockAt(bot, q)) continue;
        if (!candidate(q)) continue;
        const structure = resourceSearch && !structureSearch ? structureSource(q) : null;
        const observed = findBlockObservation(bot, target, bot.blockAt(q)?.name ?? target);
        out.push({ x: q.x, y: q.y, z: q.z, ...observed,
          what: observed.what
            + (structure ? `(登记蓝图「${structure}」的结构材料，collect 会保留)` : ''), entity: false });
      }
    }
    const d2 = (h: ExploreHit): number => Math.hypot(h.x - me.x, h.y - me.y, h.z - me.z);
    return out.sort((a, b) => d2(a) - d2(b));
  };

  // 站着扫:不给 direction 就是这一档。不挪地方、不进探索账本,只报这一刻看得见的。
  if (direction === undefined) {
    const radius = Math.min(distance, FIND_STATIC_MAX);
    // 站着不走路,早停无从谈起 —— 收下了却没用上的参数必须自己说出来,
    // 不然它就是一次静默吃掉(这条链上最贵的一类失败)
    const idle = until && until.length > 0
      ? `(写了 until,但这一趟是站着看一眼、人不动,碰不到东西也就没得停;要它管用得给 direction)`
      : '';
    const capped = (distance > FIND_STATIC_MAX
      ? `(站着最远只看得到 ${FIND_STATIC_MAX} 格;要更远得给 direction 走过去)`
      : '') + idle;
    let hits = await scanAll(radius);
    // Keep distance order within each group, but never let the first eight
    // seedlings hide a visible mature crop from either the text or hit.
    if (CROP_MAX_AGE[target] !== undefined && !entityName && hits.length > 1) {
      const ripe: ExploreHit[] = [], rest: ExploreHit[] = [];
      for (const hit of hits) {
        const age = cropAgeAt(bot, new Vec3(hit.x, hit.y, hit.z));
        (age && age.value >= age.max ? ripe : rest).push(hit);
      }
      if (ripe.length) hits = ripe.concat(rest);
    }
    if (hits.length === 0) {
      const kind = findKind(null, entityName);
      return finish(
        `当前观察:在周围 ${radius} 格内${treeSearch || retainedCane ? noFindText() : `没看见${deniedSeen.size > 0 ? '未被标记保护的' : ''}${targetName}`}${capped}${deniedNote()};` +
          `这只说明当前已加载且视线可达的观察面没有命中,不表示目标不存在` +
          `${historyNote(kind)}。${findEmptyHint(bot, ctx, target, entityName !== null, radius)}`,
        null,
      );
    }
    const me = bot.entity.position;
    const feet = feetOf(bot);
    const shown = hits.slice(0, FIND_HITS_MAX).map((h) => {
      const dir = bearing(h.x - me.x, h.z - me.z);
      const dy = h.y - feet.y;
      const vertical = dy >= 3 ? '上方' : dy <= -3 ? '下方' : '';
      const where = dir ? `${DIRECTION_ZH[dir]}边${vertical}` : (vertical || '脚边');
      const away = Math.round(Math.hypot(h.x - me.x, h.y - me.y, h.z - me.z));
      return `${h.what}${findHitText(bot, h)},我${where} ${away} 格`;
    });
    const more = hits.length - shown.length;
    return finish(
      `当前观察:在周围 ${radius} 格内看见 ${findObservedSummary(hits, targetName)}${capped}: ` +
        `${shown.join('、')}${more > 0 ? `,另有 ${more} 处` : ''}${deniedNote()}`,
      hits[0],
    );
  }

  const walked = (): number => {
    const p = bot.entity.position;
    return Math.hypot(p.x - start.x, p.z - start.z);
  };

  /** 收工(走满/命中)落覆盖账本;原地命中(没走)不算探过 */
  const settle = (): void => {
    // Combat/escape movement is not scanned coverage. Keep hits, but do not
    // promote an interrupted route into a complete directional sweep.
    if (continuation?.interrupted || readWorldIdentity(bot).revision !== startWorld.revision
      || worldDimensionOf(bot) !== startDimension) return;
    const d = Math.round(walked());
    if (d > 0) ctx.explored?.(startDimension, direction, d, biomeAt(bot, bot.entity.position));
  };

  const [dx, dz] = DIRECTIONS[direction];
  const norm = Math.hypot(dx, dz);
  /** 初始全向扫描命中时，回执使用命中点的实际方位与距离。 */
  const hitHere = await scan();
  if (hitHere) {
    const p = bot.entity.position;
    const dir = bearing(hitHere.x - p.x, hitHere.z - p.z);
    const away = Math.round(Math.hypot(hitHere.x - p.x, hitHere.z - p.z));
    const where = dir ? `在我${DIRECTION_ZH[dir]}边 ${away} 格` : '就在脚边';
    return finish(
      (continuation?.interrupted
        ? `恢复搜索时看见了;这次命中来自恢复点的当前全向观察,`
        : `还没往${DIRECTION_ZH[direction]}走就看见了;请求的${DIRECTION_ZH[direction]}向行军尚未发生;这次命中来自出发点的初始全向观察,`) +
        `不是${DIRECTION_ZH[direction]}向搜索结果:${hitHere.what}${where},${findHitText(bot, hitHere)}${deniedNote()}`,
      hitHere,
    );
  }

  // 赶路途中的补光:lightWhen:"anywhere" 才做,默认这条不响
  const keep = new Upkeep(bot, ctx);
  const litTail = (): string => {
    const t = keep.tally();
    return t.length > 0 ? `;${t.join(';')}` : '';
  };
  // 早停名单:每走完一段扫一次。命中是**正常收束**,不是受阻——她要的就是"走到
  // 碰见铁矿为止",走到那儿这一步就做完了
  const stop = until && until.length > 0 ? untilBlockIds(bot, until) : null;
  const stopNote = stop ? untilUnknownNote(stop.unknown) : '';
  const stopHit = (): UntilHit | null =>
    (stop ? untilHit(bot, stop.ids, UNTIL_TRAVEL_RADIUS) : null);
  for (let travelled = continuation?.completedDistance ?? 0; travelled < distance; travelled += EXPLORE_LEG) {
    checkAbort(ctx);
    await keep.light(undefined, 'travel');
    const leg = Math.min(EXPLORE_LEG, distance - travelled);
    // Anchor every leg to the original request, including an unfinished leg.
    // Re-entering after combat must not append another full distance budget.
    const x = Math.round(start.x + (dx / norm) * (travelled + leg));
    const z = Math.round(start.z + (dz / norm) * (travelled + leg));
    const legGoal = levelTravelGoal(x, z);
    const releaseWalkOnly = entityName || treeSearch ? walkOnlyPath(bot) : () => undefined;
    try {
      await gotoGoal(bot, legGoal, ctx);
    } catch (err) {
      if (err instanceof Aborted) {
        if (continuation) continuation.interrupted = true;
        throw err;
      }
      const hit = await scan();
      if (hit) {
        settle();
        const moved = Math.round(walked());
        return finish(
          `朝${DIRECTION_ZH[direction]}走了 ${moved} 格后走不动了,不过当前看见${hit.what},${findHitText(bot, hit)}${deniedNote()}`,
          hit,
        );
      }
      // 试算必须使用本段实际下达的 legGoal。
      throw withRouteScene(bot, ctx, new SkillBlocked(
        `朝${DIRECTION_ZH[direction]}走了 ${Math.round(walked())} 格就走不过去了(` +
        `${(err as Error).message}),当前沿走过路线的可见面${noFindText()},` +
        `不表示目标不存在${deniedNote()}${historyNote(findKind(null, entityName))}`,
      ), { x, y: feetOf(bot).y, z }, [], legGoal);
    } finally {
      releaseWalkOnly();
    }
    if (continuation) continuation.completedDistance = travelled + leg;
    const hit = await scan();
    if (hit) {
      const p2 = bot.entity.position;
      settle();
      const moved = Math.round(walked());
      return finish(
        `朝${DIRECTION_ZH[direction]}走了 ${moved} 格,当前看见了${hit.what},${findHitText(bot, hit)};` +
          `我现在在 (${Math.round(p2.x)}, ${Math.round(p2.y)}, ${Math.round(p2.z)})${litTail()}${deniedNote()}`,
        hit,
      );
    }
    const early = stopHit();
    if (early) {
      const p2 = bot.entity.position;
      settle();
      const moved = Math.round(walked());
      return finish(
        `朝${DIRECTION_ZH[direction]}走了 ${moved} 格,` +
          `在 (${early.x}, ${early.y}, ${early.z}) 碰到了${early.what},停在这` +
        `(当前观察还${noFindText()},不表示目标不存在);` +
          `我现在在 (${Math.round(p2.x)}, ${Math.round(p2.y)}, ${Math.round(p2.z)})${litTail()}${stopNote}`,
        null,
      );
    }
  }
  const p = bot.entity.position;
  settle();
  // 视线扫描只能报告这条路线未见目标，不能排除整个方向；
  // 室内目标可能被墙挡住，附按类别生成的探索提示。
  const indoorTail = `。${findEmptyHint(bot, ctx, target, entityName !== null)}`;
  // 净位移为零时须明确未离开出发点，不能声称已搜索完路线。
  const w = Math.round(walked());
  const how = w === 0
    ? `朝${DIRECTION_ZH[direction]}这一趟没走出去(要走 ${distance} 格,人还在出发点),请求方向尚未实际搜索`
    : continuation?.interrupted
      ? `朝${DIRECTION_ZH[direction]}的 ${distance} 格搜索已按原路点续做到终点，距原起点 ${w} 格；途中被打断，不能把战斗或避险位移算作已搜索覆盖，当前${noFindText()}`
      : `朝${DIRECTION_ZH[direction]}走满了 ${w} 格,沿走过路线的当前可见面一路${noFindText()}`;
  return finish(
    `${how}${stop ? `,也没碰到 until 名单里的东西${stopNote}` : ''};` +
      `${sawImmature ? '路上看见未成熟作物,没有把它当成可收获目标;' : ''}` +
      `这不表示目标不存在,也不能据此断言整个方向没有目标${deniedNote()}${historyNote(findKind(null, entityName))};` +
      `我现在在 (${Math.round(p.x)}, ${Math.round(p.y)}, ${Math.round(p.z)})${litTail()}${indoorTail}`,
    null,
  );
}

/** 一竿从抛出到咬钩的等待上限;原版浮标 5-30s 咬钩,到点按空军收竿 */
export const FISH_WAIT_MS = 45_000;
/** 浮标上方不见天时的等待上限；原版每 tick 有一半概率暂停倒计时，期望等待翻倍。 */
export const FISH_WAIT_COVERED_MS = 60_000;
/** 找水面的扫描半径:开阔水域按定义离岸 ≥3 格,8 格只够到岸沿 */
export const FISH_SCAN_R = 12;
/** 此直线距离内的水面免视线检查，允许岸壁上方向脚下水面投竿。 */
export const FISH_NEAR_R = 4;

/** 抛竿等待上限:浮标上方有遮盖就按原版的减半倒计时放宽 */
export function fishWaitMs(covered: boolean): number {
  return covered ? FISH_WAIT_COVERED_MS : FISH_WAIT_MS;
}

/** 原版开阔水域判定里算「在水里」的方块:水源、水草(碰撞箱为空且必带水源) */
export const OPEN_WATER_INSIDE = new Set(['kelp', 'kelp_plant', 'seagrass', 'tall_seagrass', 'bubble_column']);

export type OpenWaterLayer = 'inside' | 'above' | 'invalid';

/**
 * 原版 FishingHook.calculateOpenWater:以浮标格为中心 5×5,从下一层到上两层逐层看,
 * 每层要么整层是水源(或水草),要么整层是空气/睡莲;最底那层必须是水,之后只允许
 * 从水到空气转一次。等价于「周围 5×5 至少 2 格深、岸不在 2 格内」。宝藏只在这种
 * 水里出;咬钩本身不看它。
 */
export function isOpenFishingWater(bot: Bot, c: Cell): boolean {
  const layerType = (y: number): OpenWaterLayer => {
    let seen: OpenWaterLayer | null = null;
    for (let dx = -2; dx <= 2; dx++) {
      for (let dz = -2; dz <= 2; dz++) {
        const b = bot.blockAt(new Vec3(c.x + dx, y, c.z + dz));
        if (!b) return 'invalid';
        let t: OpenWaterLayer;
        if (AIR_NAMES.has(b.name) || b.name === 'lily_pad') t = 'above';
        else if (b.name === 'water') t = blockProp(b, 'level') === '0' ? 'inside' : 'invalid';
        else if (OPEN_WATER_INSIDE.has(b.name)) t = 'inside';
        else t = 'invalid';
        if (t === 'invalid') return 'invalid';
        if (seen !== null && seen !== t) return 'invalid';
        seen = t;
      }
    }
    return seen ?? 'invalid';
  };
  let prev: OpenWaterLayer = 'invalid';
  for (let dy = -1; dy <= 2; dy++) {
    const t = layerType(c.y + dy);
    if (t === 'invalid') return false;
    if (t === 'above' && prev === 'invalid') return false;
    if (t === 'inside' && prev === 'above') return false;
    prev = t;
  }
  return true;
}

/** 选点结果:选中的水面格,以及它是不是开阔水域(有开阔水域就一定选它) */
export interface FishingSpot { cell: Cell; open: boolean }

/** maxDistance 内的水面格(上方非实心且非液体) */
export function surfaceWaterNear(bot: Bot, maxDistance: number): Vec3[] {
  const water = (bot.registry.blocksByName as Record<string, { id: number } | undefined>).water;
  if (!water) throw new SkillBlocked('这个世界没有水这种方块');
  // 只要水面格:深处的水格再多也不是落点。半径 12 的一片湖水面约 450 格,上限放宽到装得下
  const surface = (b: { name: string; position: Vec3 }): boolean => {
    const above = bot.blockAt(b.position.offset(0, 1, 0));
    return !!above && above.boundingBox !== 'block' && !LIQUIDS.has(above.name);
  };
  return bot.findBlocks({ matching: [water.id], maxDistance, count: 512, useExtraInfo: surface })
    .filter((p) => surface({ name: 'water', position: p }));
}

/**
 * 候选水面上方须非实心且非液体，优先开阔水域，再按距离选择。
 * FISH_NEAR_R 内免视线检查；更远候选须可见或沿水面连接到可见/近处水格。
 */
export function findFishingSpot(bot: Bot, maxDistance: number): FishingSpot | null {
  const me = bot.entity.position;
  const found = surfaceWaterNear(bot, maxDistance);
  if (found.length === 0) return null;
  const key = (p: { x: number; y: number; z: number }): string => `${p.x},${p.y},${p.z}`;
  const byKey = new Map<string, Vec3>();
  for (const p of found) byKey.set(key(p), p);
  // 看得见的与近处的先入席,再沿水面 8 邻域(允许上下一格的落差)扩到同一片水
  const seen = new Set<string>();
  const queue: Vec3[] = [];
  for (const p of found) {
    if (p.distanceTo(me) <= FISH_NEAR_R || canSeeBlockAt(bot, p)) { seen.add(key(p)); queue.push(p); }
  }
  while (queue.length > 0) {
    const p = queue.pop()!;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        for (let dy = -1; dy <= 1; dy++) {
          const k = `${p.x + dx},${p.y + dy},${p.z + dz}`;
          if (seen.has(k)) continue;
          const q = byKey.get(k);
          if (!q) continue;
          seen.add(k);
          queue.push(q);
        }
      }
    }
  }
  const visible = found.filter((p) => seen.has(key(p)));
  if (visible.length === 0) return null;
  const nearest = (list: Vec3[]): Vec3 => list.reduce((a, b) => (b.distanceTo(me) < a.distanceTo(me) ? b : a));
  // Keep the normal fast path. After a confirmed miss prefer a different
  // water cell, not merely a different place to stand. Cap sky probes.
  const misses = recentMissedCasts(bot, Date.now());
  const fresh = misses.length ? visible.filter(p=>!misses.some(m=>nearCast(m,p))) : [];
  const pool = fresh.length ? fresh : visible;
  const open = pool.filter(p=>isOpenFishingWater(bot,p));
  const candidates = open.length ? open : pool;
  const clear = fresh.length ? candidates.slice().sort((a,b)=>a.distanceTo(me)-b.distanceTo(me))
    .slice(0,6).find(p=>skyVisibleAt(bot,p.x,p.y+1,p.z)===true) : undefined;
  const pick = clear ?? nearest(candidates);
  return { cell: { x: pick.x, y: pick.y, z: pick.z }, open: open.length > 0 };
}

/** 这片水没有开阔水域时回执里的那句事实 */
export const NO_OPEN_WATER_NOTE = '这片水没有开阔水域,只能钓岸边(不出宝藏)';

/**
 * 浮标的服务端弹道:出手速度是 0.6 + 0.5/cos(仰角)(竖直分量取 tan(仰角),被钳在 ±5),
 * 之后每 tick 先位移、再乘阻力 0.92、再吃重力 0.03。直线瞄准会系统性抛短——
 * 瞄 3 格外落 2.7 格、瞄 8 格外落 5.9 格——而最近那格水就在岸沿,短一截就砸在岸上。
 * 所以抛竿前按这套物理搜一个真能落进水里的仰角。
 */
export const BOBBER_DRAG = 0.92;
export const BOBBER_GRAVITY = 0.03;
/** 竖直分量 tan(仰角) 被服务端钳在 ±5(≈78.7°),再陡也不会更陡 */
export const BOBBER_TAN_CLAMP = 5;
/** 浮标出手点在眼睛处、沿水平朝向前 0.3 格 */
export const BOBBER_SPAWN_FWD = 0.3;
/** 一竿最多模拟这么多 tick,以及浮标离人多远就被服务端收走 */
export const BOBBER_MAX_TICKS = 120;
export const BOBBER_MAX_DIST = 32;
/** 搜仰角的范围与步长(度);正为抬头 */
export const AIM_MIN_DEG = -80;
export const AIM_MAX_DEG = 45;
export const AIM_STEP_DEG = 1;

export type BobberHit =
  | { hit: 'water'; x: number; y: number; z: number; dist: number; ticks: number }
  | { hit: 'solid' | 'unloaded' | 'lost' };

/** 落点搜索用的方块视图:只要名字和挡不挡路 */
export type BlockPeek = (x: number, y: number, z: number) => { name: string; solid: boolean } | null;

/**
 * 从 eye 沿水平朝向 (hx, hz)、以 elev 弧度的仰角抛一竿,模拟到落点。
 * 逐 tick 走位移并细分采样:先碰到水算落水,先碰到实心算落地。
 */
export function simulateBobber(
  eye: { x: number; y: number; z: number },
  hx: number,
  hz: number,
  elev: number,
  peek: BlockPeek,
): BobberHit {
  const tan = Math.max(-BOBBER_TAN_CLAMP, Math.min(BOBBER_TAN_CLAMP, Math.tan(elev)));
  const d3 = Math.hypot(1, tan);
  const m = 0.6 / d3 + 0.5;
  let vx = hx * m;
  let vy = tan * m;
  let vz = hz * m;
  let px = eye.x + hx * BOBBER_SPAWN_FWD;
  let py = eye.y;
  let pz = eye.z + hz * BOBBER_SPAWN_FWD;
  for (let t = 0; t < BOBBER_MAX_TICKS; t++) {
    const n = Math.max(1, Math.ceil(Math.hypot(vx, vy, vz) / 0.25));
    for (let s = 1; s <= n; s++) {
      const qx = px + (vx * s) / n;
      const qy = py + (vy * s) / n;
      const qz = pz + (vz * s) / n;
      const b = peek(Math.floor(qx), Math.floor(qy), Math.floor(qz));
      if (!b) return { hit: 'unloaded' };
      if (b.name === 'water') {
        return { hit: 'water', x: qx, y: qy, z: qz, dist: Math.hypot(qx - eye.x, qz - eye.z), ticks: t + 1 };
      }
      if (b.solid) return { hit: 'solid' };
    }
    px += vx; py += vy; pz += vz;
    vx *= BOBBER_DRAG;
    vz *= BOBBER_DRAG;
    vy = vy * BOBBER_DRAG - BOBBER_GRAVITY;
    if (Math.hypot(px - eye.x, py - eye.y, pz - eye.z) > BOBBER_MAX_DIST) return { hit: 'lost' };
  }
  return { hit: 'lost' };
}

/** 一个候选抛法:仰角(弧度)、它预测的落水点离目标格中心多远、出手后第几 tick 落水 */
export type AimPlan = { elev: number; dist: number; miss: number; ticks: number };

/**
 * 搜出所有能落进水里的仰角,按落点离目标格多近排序。
 * 空表示这个站位怎么抛都进不了水(该换个站位或换个目标)。
 */
export function planFishingCasts(bot: Bot, target: Cell): AimPlan[] {
  const me = bot.entity.position;
  const eye = { x: me.x, y: me.y + ((bot.entity as { eyeHeight?: number }).eyeHeight ?? 1.62), z: me.z };
  const tx = target.x + 0.5;
  const ty = target.y + 0.9;
  const tz = target.z + 0.5;
  const dx = tx - eye.x;
  const dz = tz - eye.z;
  const h = Math.hypot(dx, dz);
  // 正下方的水没有水平朝向可言,给个任意朝向,让近乎垂直的抛法照样能搜出来
  const hx = h < 1e-6 ? 1 : dx / h;
  const hz = h < 1e-6 ? 0 : dz / h;
  // 一次搜要问上千次方块,同一格只查一遍
  const memo = new Map<string, { name: string; solid: boolean } | null>();
  const peek: BlockPeek = (x, y, z) => {
    const key = `${x},${y},${z}`;
    const hit = memo.get(key);
    if (hit !== undefined) return hit;
    const b = bot.blockAt(new Vec3(x, y, z));
    const v = b ? { name: b.name, solid: b.boundingBox === 'block' } : null;
    memo.set(key, v);
    return v;
  };
  const plans: AimPlan[] = [];
  for (let deg = AIM_MIN_DEG; deg <= AIM_MAX_DEG; deg += AIM_STEP_DEG) {
    const elev = (deg * Math.PI) / 180;
    const r = simulateBobber(eye, hx, hz, elev, peek);
    if (r.hit !== 'water') continue;
    plans.push({ elev, dist: r.dist, miss: Math.hypot(r.x - tx, r.y - ty, r.z - tz), ticks: r.ticks });
  }
  plans.sort((a, b) => a.miss - b.miss);
  return plans;
}

/** 当前抛竿收到服务端归属确认的浮标。 */
export function findBobber(bot: Bot): NonNullable<Bot['entities'][string]> | null {
  return ownedFishingBobber(bot);
}

/** 原版 EntityType.FISHING_BOBBER 注册时 updateInterval(5):服务端每 5 tick 才同步一次浮标位移 */
export const BOBBER_SYNC_TICKS = 5;
const TICK_MS = 50;
/** 落点不是水就收竿换仰角重抛,一次 fish 最多抛这么多竿 */
export const FISH_CAST_TRIES = 3;
/** 钓点旁搜岸的范围；超过这个范围就换一片水，不为一竿鱼远途绕路。 */
export const FISH_SHORE_SCAN_R = 8;

/** 船上也能安全钓鱼；船沉到头部入水时不算安全站位。 */
function inFishingBoat(bot: Bot): boolean {
  const vehicle = (bot as Bot & { vehicle?: { name?: string } | null }).vehicle;
  return !!vehicle && /(?:^|_)(?:boat|raft)$/.test(vehicle.name ?? '') && !headInWater(bot);
}

/** 钓鱼需要露出水面，脚下有支撑或正坐在船上。 */
export function hasFishingFooting(bot: Bot): boolean {
  return inFishingBoat(bot) || (bot.entity.onGround && standableCell(bot, feetOf(bot)));
}

/** 返回目标水格附近已加载、可站人的岸格，优先离当前玩家近的。 */
export function fishingShoreCandidates(bot: Bot, water: Cell): Cell[] {
  const here = bot.entity.position;
  const candidates: Cell[] = [];
  for (let dx = -FISH_SHORE_SCAN_R; dx <= FISH_SHORE_SCAN_R; dx++) {
    for (let dz = -FISH_SHORE_SCAN_R; dz <= FISH_SHORE_SCAN_R; dz++) {
      const horizontal = Math.hypot(dx, dz);
      if (horizontal < 1 || horizontal > FISH_SHORE_SCAN_R) continue;
      // 水面旁的岸可比水位高数格；不选水下洞穴作为钓鱼站位。
      for (let dy = 1; dy <= 6; dy++) {
        const cell = { x: water.x + dx, y: water.y + dy, z: water.z + dz };
        if (standableCell(bot, cell)) candidates.push(cell);
      }
    }
  }
  candidates.sort((a, b) => {
    const cost = (c: Cell) => Math.hypot(c.x + 0.5 - here.x, c.y - here.y, c.z + 0.5 - here.z)
      + Math.hypot(c.x - water.x, c.z - water.z) * 0.2;
    return cost(a) - cost(b);
  });
  return candidates;
}

/** 浮标落定在哪:水里、搁在某个方块上、钩在某个实体身上 */
export type BobberLanding =
  | { kind: 'water'; x: number; y: number; z: number }
  | { kind: 'rest'; name: string; x: number; y: number; z: number }
  | { kind: 'hooked'; name: string };

/** 原版浮标按 FluidTags.WATER 认水:水,以及恒带水源的水草/气泡柱 */
function holdsWater(b: { name: string } | null): boolean {
  return b !== null && (b.name === 'water' || OPEN_WATER_INSIDE.has(b.name));
}

/**
 * 按浮标此刻同步到的位置判它落在哪,判不出回 null(还在飞、位置没同步到、区块没加载)。
 *
 * 原版 FishingHook.tick:飞行中碰到水就转入漂浮态,此后弹簧把它往「所在格 y + 液面高度」拉,
 * 水面格上方那一格液面高度为 0,所以漂浮的浮标在水面上下来回,坐标常落在水面格的上一格。
 * 落在方块上的浮标速度清零、不再移动,服务端也就不再发位移;钩住实体时元数据 hooked_entity
 * 是那个实体的 id+1。
 *
 * landed:按弹道预测已经落水并又过了一个同步周期;quiet:上一次位移之后整整一个同步周期没再动。
 */
export function bobberLanding(
  bot: Bot,
  e: NonNullable<Bot['entities'][string]>,
  landed: boolean,
  quiet: boolean,
): BobberLanding | null {
  const hooked = metaOf(bot, e, 'hooked_entity');
  if (typeof hooked === 'number' && hooked > 0) {
    return { kind: 'hooked', name: bot.entities[hooked - 1]?.name ?? 'unknown' };
  }
  const x = Math.floor(e.position.x);
  const y = Math.floor(e.position.y);
  const z = Math.floor(e.position.z);
  const here = bot.blockAt(new Vec3(x, y, z));
  if (!here) return null;
  if (holdsWater(here)) return { kind: 'water', x, y, z };
  if (!landed) return null;
  const below = bot.blockAt(new Vec3(x, y - 1, z));
  if (here.boundingBox !== 'block' && holdsWater(below)) return { kind: 'water', x, y: y - 1, z };
  if (!quiet) return null;
  if (here.boundingBox === 'block') return { kind: 'rest', name: here.name, x, y, z };
  if (below?.boundingBox === 'block') return { kind: 'rest', name: below.name, x, y: y - 1, z };
  // 底下没有能托住它的东西:这个读数是飞行中或没同步到的位置
  return null;
}

/**
 * 钓一竿。`bot.fish()` 抛竿等浮标粒子,咬钩时它自己收线并 resolve;它没有超时,
 * 也没有取消入口——中止/超时靠再挥一次竿收回浮标,浮标销毁后 fish() 以
 * "Fishing cancelled" 收场。收获按物品栏差分照实报。
 *
 * `bot.fish()` 只等咬钩粒子,不看浮标落在哪:落岸上就白等满 45 秒再谎报「没鱼咬钩」。
 * 所以仰角自己按弹道搜(见 planFishingCasts),抛完先看浮标真停在哪一格,
 * 不是水就立刻收竿换下一个仰角重抛。
 */
/** 岸上候选站位最多试几个;每个都要走一趟,试多了一竿还没抛就过去半分钟 */
const FISH_STAND_TRIES = 3;
/** 岸上站位离水面格的水平距离上限:抛竿轨迹 planFishingCasts 在 4 格内都解得出 */
const FISH_STAND_R = 4;

/** 离那格水面 FISH_STAND_R 格内、能站人又不泡水的格,按离人远近排 */
function dryFishingStands(bot: Bot, water: Cell): Cell[] {
  const out: Cell[] = [];
  for (let dx = -FISH_STAND_R; dx <= FISH_STAND_R; dx++) {
    for (let dz = -FISH_STAND_R; dz <= FISH_STAND_R; dz++) {
      for (let dy = 0; dy <= 2; dy++) {
        const c = { x: water.x + dx, y: water.y + dy, z: water.z + dz };
        if (standableCell(bot, c)) out.push(c);
      }
    }
  }
  const me = bot.entity.position;
  return out.sort((p, q) => Math.hypot(p.x - me.x, p.y - me.y, p.z - me.z) - Math.hypot(q.x - me.x, q.y - me.y, q.z - me.z));
}

export async function skillFish(bot: Bot, call: Extract<SkillCall, { skill: 'fish' }>, ctx: SkillContext): Promise<string> {
  checkAbort(ctx);
  const start = feetOf(bot);
  let water: Cell;
  /** 目标格不是开阔水域时跟在回执后面的事实;是开阔水域就没有这一句 */
  let openNote = '';
  if (call.at) {
    water = resolveAt(bot, call.at);
    const b = blockAtCell(bot, water);
    if (!b) throw new SkillBlocked(`${cellText(water)} 那里区块没加载`);
    if (b.name !== 'water') {
      const spot = findFishingSpot(bot, FISH_SCAN_R);
      const hint = spot ? `;当前已观察到水面 ${cellText(spot.cell)}` : `;${FISH_SCAN_R} 格内未观察到可下竿水面`;
      throw new SkillBlocked(`${cellText(water)} 不是水,是${zhName(b.name)}${hint};at 指水面方块，不是站位或河底。省略 at 可按当前水面选择；本次没有抛竿或改换目标`);
    }
    if (!isOpenFishingWater(bot, water)) {
      openNote = `;${cellText(water)} 不是开阔水域(周围 5×5 不够 2 格深或岸在 2 格内),只出鱼不出宝藏`;
    }
  } else {
    const spot = findFishingSpot(bot, FISH_SCAN_R);
    if (!spot) {
      // 水面被墙或箱子挡在视线外时,说出最近那格在哪,她可以用 at 指过去
      const me = bot.entity.position;
      const hidden = surfaceWaterNear(bot, FISH_SCAN_R)
        .reduce<Vec3 | null>((a, p) => (a === null || p.distanceTo(me) < a.distanceTo(me) ? p : a), null);
      throw new SkillBlocked(hidden
        ? `${FISH_SCAN_R} 格内没看见能下竿的水面;离我 ${hidden.distanceTo(me).toFixed(1)} 格的`
          + ` ${cellText(hidden)} 有水面,从这儿看过去被挡着,要钓那里就用 at 指给我`
        : `${FISH_SCAN_R} 格内没看见能下竿的水面,也没有露出水面的水`);
    }
    water = spot.cell;
    if (!spot.open) openNote = `;${NO_OPEN_WATER_NOTE}`;
  }
  const rod = bot.inventory.items().find((i) => i.name === 'fishing_rod');
  if (!rod) throw new SkillBlocked('包里没有钓竿');
  await bot.equip(rod, 'hand');

  // 原地是干燥岸格且抛得到时不移动。水中即使能抛到也必须先登岸。
  let plans = hasFishingFooting(bot) ? planFishingCasts(bot, water) : [];
  if (plans.length === 0) {
    const shore = fishingShoreCandidates(bot, water);
    let lastRouteError: unknown = null;
    let lastTried: Cell | null = null;
    for (const cell of shore.slice(0, 4)) {
      checkAbort(ctx);
      lastTried = cell;
      try {
        await gotoGoal(bot, new goals.GoalBlock(cell.x, cell.y, cell.z), ctx);
      } catch (err) {
        if (err instanceof Aborted) throw err;
        lastRouteError = err;
        continue;
      }
      if (!hasFishingFooting(bot)) continue;
      plans = planFishingCasts(bot, water);
      if (plans.length > 0) break;
    }
    if (plans.length === 0 && lastRouteError && lastTried) {
      throw withRouteScene(bot, ctx, lastRouteError, lastTried, [
        `钓鱼目标 ${cellText(water)} 是水格，不是安全站位；附近岸格路线失败，换一处可站的岸边再下竿`,
      ]);
    }
  }
  if (plans.length === 0) {
    throw new SkillBlocked(`在 ${cellText(water)} 附近找不到能安全站着抛竿的岸格；不要走进水格，换一片有岸可站的水面`);
  }
  const stand = feetOf(bot);
  const movedToShore = start.x !== stand.x || start.y !== stand.y || start.z !== stand.z;
  const standNote = `;${movedToShore ? '已换到' : '原地'}${inFishingBoat(bot) ? '船上' : '岸上'}站位 ${cellText(stand)}`;
  const here = bot.entity.position;
  const yaw = Math.atan2(-(water.x + 0.5 - here.x), -(water.z + 0.5 - here.z));

  let outcome = '';
  /** 最后一竿没进水时它落在哪 */
  let stray: Exclude<BobberLanding, { kind: 'water' }> | null = null;
  /** 等满时限还判不出落点:这一竿看到浮标的情况 */
  let unseen = '';
  /** 浮标头顶到世界顶之间有实心遮盖:原版倒计时减半,等待上限随之放宽 */
  let covered = false;
  const castWorld = readWorldIdentity(bot);
  let contact: Cell | undefined;
  let waitMs = FISH_WAIT_MS;
  let casts = 0;
  for (const plan of plans.slice(0, FISH_CAST_TRIES)) {
    checkAbort(ctx);
    if (!hasFishingFooting(bot)) throw new SkillBlocked('抛竿前脚下已入水，先站到脚下有实心支撑、头在空气中的岸上');
    casts++;
    await bot.look(yaw, plan.elev, true);
    const aimPosition = bot.entity.position.clone();
    await flushActionAim(bot, ctx, '抛竿');
    if (!hasFishingFooting(bot) || bot.entity.position.distanceTo(aimPosition) > 0.5
      || Math.abs(Math.atan2(Math.sin(bot.entity.yaw - yaw), Math.cos(bot.entity.yaw - yaw))) > 0.02
      || Math.abs(bot.entity.pitch - plan.elev) > 0.02) {
      throw new SkillBlocked('抛竿前身体或朝向已改变；尚未抛竿，先核对站位与身体占用');
    }
    const castAt = Date.now();
    let settled = false;
    const cast = bot.fish().then(() => 'caught' as const, (e: Error) => `失败:${e.message}`);
    void cast.then(() => { settled = true; });
    // mineflayer 钓鱼插件只认一只浮标(lastBobber),浮标销毁包到达才放开它。收竿后不等
    // fish() 收场就开下一竿,新浮标不被登记,旧浮标的销毁包反倒取消掉新的一竿。
    // fish() 已收场或从没见到浮标时不挥竿:手上没有浮标时挥竿是再抛一竿。
    const reel = async (): Promise<void> => {
      if (settled) return;
      if (!findBobber(bot)) { cancelOwnedFishing(bot, 'Fishing cancelled: bobber unobserved'); await cast; return; }
      if (bot.heldItem?.name !== 'fishing_rod') {
        cancelOwnedFishing(bot, 'Fishing cancelled: hand changed'); await cast;
        throw new SkillBlocked('收竿前手持物已改变；未挥动其他物品，浮标回收未确认', [], 'server', 'fishing-reel-unconfirmed');
      }
      bot.activateItem();
      if (await Promise.race([cast.then(() => true), sleep(1_000).then(() => false)])) return;
      cancelOwnedFishing(bot, 'Fishing cancelled: reel acknowledgement timed out'); await cast;
      throw new SkillBlocked('收竿后1秒内未收到浮标结束确认；已结束本地等待，未再次抛竿，先核对连接与浮标', [], 'server', 'fishing-reel-unconfirmed');
    };
    let landing: BobberLanding | null = null;
    /** 正在看的那只浮标:何时第一次看到、上次读到的坐标、坐标最后一次变化的时刻 */
    let seen = null as { id: number; at: number; pos: string; movedAt: number } | null;
    let lastSeen: Vec3 | null = null;
    waitMs = FISH_WAIT_MS;
    covered = false;
    for (;;) {
      const r = await Promise.race([cast, sleep(100).then(() => null)]);
      if (r !== null) { outcome = r; break; }
      if (!hasFishingFooting(bot)) {
        await reel();
        throw new SkillBlocked('等鱼时离开了岸边、脚下入水，已收竿；先换干燥岸格再抛');
      }
      if (ctx.aborted()) {
        await reel();
        throw new Aborted(ctx.abortedBy?.() ?? null);
      }
      const now = Date.now();
      if (landing === null) {
        const e = findBobber(bot);
        if (e) {
          const pos = `${e.position.x},${e.position.y},${e.position.z}`;
          if (seen?.id !== e.id) seen = { id: e.id, at: now, pos, movedAt: now };
          else if (seen.pos !== pos) { seen.pos = pos; seen.movedAt = now; }
          lastSeen = e.position.clone();
          landing = bobberLanding(
            bot, e,
            now - seen.at >= (plan.ticks + BOBBER_SYNC_TICKS) * TICK_MS,
            now - seen.movedAt >= BOBBER_SYNC_TICKS * TICK_MS,
          );
          if (landing?.kind === 'water') {
            contact = {x:landing.x, y:landing.y, z:landing.z};
            covered = skyBlocked(bot, landing.x, landing.y + 1, landing.z);
            waitMs = fishWaitMs(covered);
          }
        }
      }
      if (landing !== null && landing.kind !== 'water') break;
      if (now - castAt >= waitMs) {
        await reel();
        outcome = 'timeout';
        if (landing === null) {
          unseen = lastSeen
            ? `;浮标一直没读到落点,最后同步到的位置是 (${lastSeen.x.toFixed(1)}, ${lastSeen.y.toFixed(1)}, ${lastSeen.z.toFixed(1)})`
            : ';这一竿一直没看见浮标实体';
        }
        break;
      }
    }
    if (landing !== null && landing.kind !== 'water' && outcome === '') {
      // 落岸上、钩到实体就收竿换下一个仰角,不白等 45 秒
      stray = landing;
      await reel();
      continue;
    }
    stray = null;
    break;
  }
  if (stray) {
    const where = stray.kind === 'hooked'
      ? `最后一竿浮标钩在了${zhEntity(stray.name)}身上`
      : `浮标都落在 (${stray.x}, ${stray.y}, ${stray.z}) 的${zhName(stray.name)}上`;
    throw new SkillBlocked(`抛了 ${casts} 竿,${where}、没进水里;换个站位或指一片更开阔的水面`);
  }
  if (contact && outcome==='timeout') noteCastResult(bot,castWorld,water,contact,'timeout',Date.now());
  if (contact) openNote = isOpenFishingWater(bot,contact) ? '' : ';该落点未证实满足开阔水域要求';
  const landingNote = contact ? ';实测浮标入水 '+cellText(contact) : ';浮标落点未核实';
  const notes = `${landingNote}${standNote}${covered ? ';这里浮标头顶看不到天,咬钩慢' : ''}${openNote}`;
  if (outcome === 'caught') {
    try {
      const loot = await confirmFishingLoot(bot, ctx);
      if (contact) noteCastResult(bot,castWorld,water,contact,'landed-loot',Date.now());
      return `钓上来${loot}；已核对本人拾取与背包稳定净增${notes}`;
    } catch (error) {
      if (contact && error instanceof SkillBlocked && error.code==='fishing-loot-unconfirmed')
        noteCastResult(bot,castWorld,water,contact,'loot-unconfirmed',Date.now());
      if (error instanceof SkillBlocked) throw new SkillBlocked(`${error.message}${notes}`, error.scene, error.source, error.code, error.decision);
      throw error;
    }
  }
  if (outcome === 'timeout') {
    throw new SkillBlocked(`瞄准 ${cellText(water)} 抛竿等了 ${Math.round(waitMs / 1000)} 秒没鱼咬钩,收竿了${unseen}${notes}`,
      ['没有咬钩与收线后未入包是不同结果；本次没有观察到咬钩，不证明水域没有鱼'], 'server', 'fishing-no-bite');
  }
  throw new SkillBlocked(`这竿没钓成: ${zhErrorText(outcome.replace(/^失败:/, ''))}`);
}

/** trade 的实体查找半径与 attack 一致 */
export const TRADE_FIND_R = 32;
/** 开交易窗的等待上限;没职业的村民右键无响应 */
export const TRADE_OPEN_MS = 5_000;
// 报价包在各协议世代下的三个名字(mineflayer 按 supportFeature 三选一注册监听)
export const TRADE_LIST_PACKETS = ['trade_list', 'minecraft:trader_list', 'MC|TrList'];
export type PacketListener = (...args: unknown[]) => void;
export interface PacketEmitter {
  listeners(name: string): PacketListener[];
  removeListener(name: string, fn: PacketListener): void;
}

/** mineflayer 的 openVillager 返回值里这里用得到的面 */
export interface VillagerWindow {
  trades: Array<{
    inputItem1: { name: string; count: number };
    inputItem2?: { name: string; count: number } | null;
    hasItem2: boolean;
    outputItem: { name: string; count: number };
    realPrice?: number;
    tradeDisabled: boolean;
    nbTradeUses: number;
    maximumNbTradeUses: number;
  }> | null;
  trade(index: number, count: number): Promise<void>;
}

/** 报价一行:「1号:24小麦→1绿宝石」;卖断货标锁死 */
export function tradeLine(t: NonNullable<VillagerWindow['trades']>[number], i: number): string {
  const ins = [`${t.realPrice ?? t.inputItem1.count}${zhName(t.inputItem1.name)}`];
  if (t.hasItem2 && t.inputItem2) ins.push(`${t.inputItem2.count}${zhName(t.inputItem2.name)}`);
  const locked = t.tradeDisabled || t.maximumNbTradeUses - t.nbTradeUses <= 0;
  return `${i + 1}号:${ins.join('+')}→${t.outputItem.count}${zhName(t.outputItem.name)}${locked ? '(锁死)' : ''}`;
}

/**
 * 村民交易两段式:无 index 只报菜单不成交,带 index 按单成交、回执报实收实付。
 * 入口在 `use target:"villager"` —— 交易本来就是"右键这个活物",不该另立技能名。
 * openVillager 断言实体是 villager;流浪商人共用同一套商人窗口与报价包,
 * 借道时临时对上它认的 entityType,开完窗即还原。
 */
export async function skillTrade(
  bot: Bot,
  call: { target: string; entityId?: number; index?: number; times?: number; item?: string },
  ctx: SkillContext,
): Promise<string> {
  checkAbort(ctx);
  const me = bot.entity.position;
  let entity: NonNullable<Bot['entities'][string]> | null = null;
  let bestD = Infinity;
  for (const id of Object.keys(bot.entities)) {
    const e = bot.entities[id];
    if (!e?.position || e.name !== call.target) continue;
    if (e.isValid === false || (call.entityId !== undefined && e.id !== call.entityId)) continue;
    if (!canSeeEntity(bot, e)) continue;
    const d = e.position.distanceTo(me);
    if (d <= TRADE_FIND_R && d < bestD) { bestD = d; entity = e; }
  }
  if (!entity) {
    if (call.entityId !== undefined) {
      const direct = bot.entities[call.entityId];
      if (direct && direct !== bot.entity && direct.position && direct.isValid !== false) {
        const dist = Math.round(direct.position.distanceTo(me) * 10) / 10;
        if (dist <= TRADE_FIND_R) {
          if (!canSeeEntity(bot, direct)) {
            throw new SkillBlocked(`${zhEntity(call.target)} entityId=${call.entityId} 距离 ${dist} 格但当前被遮挡；先靠近或换角度再交易`);
          }
          if (direct.name !== call.target) {
            const actualType = direct.type === 'player' ? 'player' : (direct.name || direct.type || 'unknown');
            const displayName = (direct.type === 'player' ? direct.username : null) || entityCustomName(bot, direct);
            throw new SkillBlocked(
              `entityId=${call.entityId}${displayName ? `（${displayName}）` : ''} 距离 ${dist} 格，实际实体类型为 ${actualType}，不是${zhEntity(call.target)}，无法用 trade 打开原版村民交易；`
              + `若为插件 NPC 商店或交互界面，改用 {"skill":"use","target":"${actualType}","entityId":${call.entityId}}`,
            );
          }
        }
      }
      throw new SkillBlocked(`${zhEntity(call.target)} entityId=${call.entityId} 当前不可见、超出范围或编号已失效；重新观察后再选择`);
    }
    throw new SkillBlocked(`附近 ${TRADE_FIND_R} 格内没看见${zhEntity(call.target)}`);
  }
  if (bestD > 3.5) await gotoGoal(bot, new goals.GoalFollow(entity, 2), ctx).catch(() => undefined);
  checkAbort(ctx);
  if (entity.isValid === false || (call.entityId !== undefined && bot.entities[String(call.entityId)] !== entity)) {
    throw new SkillBlocked(`${zhEntity(call.target)} entityId=${entity.id} 已失效；重新观察后再选择`);
  }
  if (entity.position.distanceTo(bot.entity.position) > 4.5) {
    throw new SkillBlocked(`走不到${zhEntity(call.target)}身边(它在 ${Math.round(entity.position.distanceTo(bot.entity.position))} 格外)`);
  }
  if (!canSeeEntity(bot, entity)) {
    throw new SkillBlocked(`${zhEntity(call.target)} entityId=${entity.id} 当前被遮挡；重新观察后再交易`);
  }

  if (selectNeutralInteractionHand(bot)) {
    checkAbort(ctx);
    const live = bot.entities[entity.id];
    if (!live || live.isValid === false || live !== entity ||
        live.position.distanceTo(bot.entity.position) > 4.5 || !canSeeEntity(bot, live))
      throw new SkillBlocked('切换主手后商人已变化或不可见，未发送交互');
  }
  const before = invSnapshot(bot);
  const registry = bot.registry as unknown as { entitiesByName?: Record<string, { id: number } | undefined> };
  const villagerId = registry.entitiesByName?.villager?.id;
  const eAny = entity as unknown as { entityType?: number };
  const origType = eAny.entityType;
  // 村民身份以实体元数据为准，回执同时说明所点实体及其身份。
  const note = villagerNote(entity as never);
  const who = `${zhEntity(call.target)}${note ? `(${note})` : ''}`;
  // openVillager 在等窗之前就往 _client 挂了个 async 的报价包监听器,只在窗口 close 时摘。
  // 窗没开出来这条路上它留在原地,手里攥着一个必然 reject 的 promise;下一次真收到报价包时
  // 它就地抛出,而 EventEmitter 不接返回值 —— 无人认领的 rejection 会掀掉整个引擎子进程。
  const client = (bot as unknown as { _client: PacketEmitter })._client;
  const kept = new Map(TRADE_LIST_PACKETS.map((name) => [name, new Set(client.listeners(name))]));
  const clearTradeListeners = (): void => {
    for (const name of TRADE_LIST_PACKETS) {
      for (const fn of client.listeners(name)) {
        if (!kept.get(name)!.has(fn)) client.removeListener(name, fn);
      }
    }
  };
  let win: VillagerWindow | null;
  let openError: Error | null = null;
  const beforeWindow = bot.currentWindow;
  try {
    if (villagerId !== undefined) eAny.entityType = villagerId;
    const opening = (bot as unknown as { openVillager(e: unknown): Promise<VillagerWindow> })
      .openVillager(entity);
    opening.catch(() => undefined);
    win = await Promise.race([opening, sleep(TRADE_OPEN_MS).then(() => null)]);
  } catch (err) {
    win = null;
    openError = err instanceof Error ? err : new Error(String(err));
  } finally {
    eAny.entityType = origType;
  }
  if (ctx.aborted()) {
    clearTradeListeners();
    const opened = bot.currentWindow;
    if (opened && opened !== beforeWindow && (!win || opened === (win as unknown))) bot.closeWindow(opened);
    checkAbort(ctx);
  }
  if (!win) {
    clearTradeListeners();
    const opened = bot.currentWindow;
    if (opened && opened !== beforeWindow) {
      const title = minecraftTextComponent(opened.title);
      const kind = String(opened.type ?? '未知类型');
      // Plugins may handle the same entity interaction with a button GUI.
      // Mineflayer rejects that screen as a merchant, but the open window and
      // its slots are valid. Keep it available to mc_window/menu_click rather
      // than destroying the result and forcing another identical right-click.
      if (kind !== 'minecraft:villager' && kind !== 'minecraft:merchant') {
        markEntityMenu(opened);
        const note = `右键${who}已打开${title ? `「${title}」` : '一个界面'}(${kind})；这是插件交互界面，不是原版村民报价。窗口保留，未成交、未取得图标物品；用 mc_window 读最新格子，按服务端说明选择 menu_click，用完 menu_close。`;
        if (call.index !== undefined) throw new SkillBlocked(`${note} 原版交易 index=${call.index} 不会自动当作菜单槽位点击。`,
          [], 'server', undefined, { next_safe_read: { tool: 'mc_window', arguments: {} }, retryable: false });
        return `${note}\n${renderWindowReadout(readOpenWindow(bot), 2400)}`;
      }
      bot.closeWindow(opened);
      throw new SkillBlocked(`右键${who}打开了${title ? `「${title}」` : '原版交易窗口'}(${kind})，但未收到报价；未成交，窗口已关闭。先核对服务端回应`);
    }
    if (openError) {
      throw new SkillBlocked(`右键${who}没打开原版村民报价窗口:${zhErrorText(openError.message)}`);
    }
    // 开不出窗按身份分开说:无业/傻子/小孩是原版规则,照实说;有职业的开不出来
    // 不编理由,报事实并点名右键的是哪一只,免得她把锅扣到镜头里另一只村民头上
    const why = note === '还没有职业' || note === '傻子' ? `${note}的村民做不了买卖`
      : note === '小孩' ? '小孩做不了买卖'
      : note ? `它是${note},按理有报价,这次没等到,原因这份回执说不清`
      : '它的职业没读出来,原因也说不清';
    throw new SkillBlocked(`右键了${who}(在 ${cellText({ x: Math.round(entity.position.x), y: Math.round(entity.position.y), z: Math.round(entity.position.z) })}),等了 ${TRADE_OPEN_MS / 1000} 秒交易窗没开出来:${why}`);
  }

  const close = (): void => { if (bot.currentWindow === (win as unknown)) bot.closeWindow(win as never); };
  const trades = win.trades;
  if (!trades || trades.length === 0) {
    close();
    throw new SkillBlocked(`${who}一条报价都没有`);
  }
  if (call.index === undefined) {
    close();
    if (consumesOpenWindow(ctx.batch?.steps[ctx.batch.index + 1])) {
      ctx.recordObservation?.({kind:'merchant-window', action:'inspect', entityId:entity.id, tradeSubmitted:false, nativeOffers:true});
    }
    return `${who}的报价:${trades.map(tradeLine).join(';')}。只查看，未提交交易，窗口已关。核对报价和授权后才用 index。`;
  }
  const idx = call.index - 1;
  if (idx < 0 || idx >= trades.length) {
    close();
    throw new SkillBlocked(`报价只有 ${trades.length} 条,没有 ${call.index} 号`);
  }
  const t = trades[idx];
  if (call.item && ![t.inputItem1.name, t.hasItem2 && t.inputItem2?.name].includes(call.item.replace(/^minecraft:/, ''))) {
    close();
    throw new SkillBlocked(`报价 ${tradeLine(t,idx)} 不收指定的 ${call.item}；未发起交易。先读该实体的实际报价，勿照搬其他商人编号。`);
  }
  const left = t.maximumNbTradeUses - t.nbTradeUses;
  if (t.tradeDisabled || left <= 0) {
    close();
    throw new SkillBlocked(`${call.index} 号报价(${tradeLine(t, idx)})锁死了,卖断货,换一条或等它补货`);
  }
  const times = Math.min(call.times ?? 1, left);
  // Merchants can despawn, move behind a wall or be reassigned while the
  // menu opens. No quote from a closed/replaced window authorizes payment.
  const current = bot.entities[entity.id];
  if (ctx.aborted() || bot.currentWindow !== (win as unknown) || !current || current !== entity || current.isValid === false ||
    current.position.distanceTo(bot.entity.position) > 4.5 || !canSeeEntity(bot,current)) {
    close();
    throw new SkillBlocked('商人、距离、视线或交易窗已变化，未付款。重新核对同一实体的最新报价');
  }
  const quoted = { ...t, inputItem1: {...t.inputItem1}, inputItem2:t.inputItem2 ? {...t.inputItem2}:null,
    outputItem:{...t.outputItem} };
  try {
    await win.trade(idx, times);
  } catch (err) {
    close();
    const msg = (err as Error).message;
    if (/not enough item/i.test(msg)) {
      throw new SkillBlocked(`付不起 ${call.index} 号(${tradeLine(t, idx)}):包里的货不够`);
    }
    if (/trade blocked/i.test(msg)) {
      throw new SkillBlocked(`${call.index} 号报价锁死了,卖断货`);
    }
    const unknown = `交易调用中断，成交状态未确认。先核对库存与服务端回执，不要重复付款。(${zhErrorText(msg).slice(0,120)})`;
    ctx.recordObservation?.({kind:'merchant-trade',entityId:entity.id,merchant:call.target,profession:note,
      offer:call.index,times,tradeSubmitted:null,matched:false});
    ctx.partial?.(unknown);
    if (!ctx.partial) throw new SkillBlocked(unknown);
    return unknown;
  }
  close();
  // 开窗期间 bot.inventory 是旧账,关窗灌回后差分才作数
  await sleep(150);
  const gains: string[] = [];
  const paid: string[] = [];
  const after = invSnapshot(bot);
  const names = new Set([...before.keys(), ...after.keys()]);
  for (const name of names) {
    const d = (after.get(name) ?? 0) - (before.get(name) ?? 0);
    if (d > 0) gains.push(`${zhName(name)}×${d}`);
    else if (d < 0) paid.push(`${zhName(name)}×${-d}`);
  }
  const settlement = tradeSettlement(quoted,times,before,after);
  ctx.recordObservation?.({kind:'merchant-trade',entityId:entity.id,merchant:call.target,
    profession:note,offer:call.index,times,tradeSubmitted:true,...settlement});
  if (!settlement.matched) {
    const pending = `已提交 ${call.index} 号交易，库存未和报价对上，成交次数待核对。先查背包和服务器回执，勿直接重发。`;
    ctx.partial?.(pending);
    if (!ctx.partial) throw new SkillBlocked(pending);
    return pending;
  }
  const clamp = times < (call.times ?? 1) ? `(额度只剩 ${left} 次,按 ${times} 次成交)` : '';
  return `${who} entityId=${entity.id} 按 ${call.index} 号成交 ${times} 次${clamp}:付出${paid.length > 0 ? paid.join('、') : '?(账上没见少)'},` +
    `进账${gains.length > 0 ? gains.join('、') : '?(账上没见多)'}`;
}

/* ========== 锚点几何技能族:probe / build / excavate / tunnel ========== */

/** 附可影响使用、种植或通行的方块属性；属性未读到时不推断。 */
export function probeStateText(bot: Bot, c: Cell): string {
  const block = blockAtCell(bot, c);
  if (block?.name === 'water' || block?.name === 'lava') {
    const level = blockProp(block, 'level');
    return level === null ? '(level未读,source未知)' : `(level=${level},source=${level === '0'})`;
  }
  if (block && (block.name === 'ladder' || block.name === 'scaffolding'
    || /_(?:stairs|slab|door|trapdoor|fence_gate)$/.test(block.name))) {
    const properties = ['facing', 'half', 'type', 'open', 'waterlogged', 'bottom', 'distance']
      .flatMap(key => { const value = blockProp(block, key); return value === null ? [] : [`${key}=${value}`]; });
    return properties.length ? `(${properties.join(',')})` : '(通行属性未读)';
  }
  const age = cropAgeOfCell(bot, c);
  if (age) return `(age ${age.value}/${age.max})`;
  const moisture = farmlandMoistureAt(bot, c);
  return moisture ? `(moisture ${moisture.value}/${moisture.max})` : '';
}

interface ProbeCellReading {
  c: Cell;
  name: string | null;
  state: string;
  fluidLevel: string | null;
}

/** 源方块另列坐标，最近的流动液体不会挤掉可舀取的源格。 */
function probeFluidText(bot: Bot, pre: readonly ProbeCellReading[]): string {
  return ['water', 'lava'].flatMap((name) => {
    const fluid = pre.filter((e) => e.name === name);
    if (!fluid.length) return [];
    const sources = fluid.filter((e) => e.fluidLevel === '0');
    const unknown = fluid.filter((e) => e.fluidLevel === null).length;
    const me = bot.entity.position;
    sources.sort((a, b) => Math.hypot(a.c.x - me.x, a.c.y - me.y, a.c.z - me.z)
      - Math.hypot(b.c.x - me.x, b.c.y - me.y, b.c.z - me.z));
    const shown = sources.slice(0, PROBE_WHERE_SHOWN).map((e) => cellText(e.c)).join('、');
    return [`${zhName(name)}液体状态:源方块(level=0)×${sources.length}${shown ? `:${shown}` : ''}`
      + `;流动×${fluid.length - sources.length - unknown}${unknown ? `;level未读×${unknown}` : ''}`];
  }).join('。');
}

/** probe.where 只统计视线确认的方块；未观察格不构成目标不存在的证据。 */
export function probeWhereText(
  bot: Bot,
  call: Extract<SkillCall, { skill: 'probe' }>,
  where: readonly string[],
  pre: readonly ProbeCellReading[],
  unloaded: number,
): string {
  const want = untilBlockIds(bot, where);
  const names = blockNamesOf(bot, want.ids);
  const me = bot.entity.position;
  const found = new Map<string, ProbeCellReading[]>();
  for (const e of pre) {
    if (e.name === null || !names.has(e.name)) continue;
    const list = found.get(e.name) ?? [];
    list.push(e);
    found.set(e.name, list);
  }
  const lines = [...found]
    .map(([name, at]) => {
      at.sort((a, b) => Math.hypot(a.c.x - me.x, a.c.y - me.y, a.c.z - me.z)
        - Math.hypot(b.c.x - me.x, b.c.y - me.y, b.c.z - me.z));
      const shown = at.slice(0, PROBE_WHERE_SHOWN).map((e) => `${cellText(e.c)}${e.state}`).join('、');
      return `${zhName(name)}×${at.length}${at.length > PROBE_WHERE_SHOWN ? `,最近的 ${shown}` : `:${shown}`}`;
    })
    .sort();
  // 实体(运输矿车等)不在区块方块数据里,只能对客户端收到的实体表
  const entityKinds = bot.registry.entitiesByName as Record<string, unknown>;
  const entityNames = want.unknown.filter((n) => entityKinds[n] !== undefined);
  const unknown = want.unknown.filter((n) => entityKinds[n] === undefined);
  const inShape = new Set(pre.map((e) => `${e.c.x},${e.c.y},${e.c.z}`));
  const entityLines = entityNames.map((n) => {
    const at = Object.values(bot.entities)
      .filter((e) => e?.name === n && e.position)
      .map((e) => e!.position.floored())
      .filter((p) => inShape.has(`${p.x},${p.y},${p.z}`));
    return at.length > 0
      ? `${zhEntity(n)}(实体)×${at.length}:${at.slice(0, PROBE_WHERE_SHOWN).map(cellText).join('、')}`
      : `${zhEntity(n)}是实体,不在区块方块数据里;客户端收到的实体里这片范围没有它(服务端只发来离自己一定距离内的实体)`;
  });
  const observed = pre.length - unloaded;
  const head = `探查${SHAPE_ZH[call.shape]}(共 ${pre.length} 格，已观察 ${observed} 格)里点名的那几样`;
  const body = names.size === 0 ? ':未指定可识别的方块目标'
    : lines.length > 0 ? `: ${lines.join(';')}`
      : observed === 0 ? ':没有可读的可见方块，目标数量未知'
        : unloaded > 0 ? `:已观察的 ${observed} 格未命中指定方块，未知格不能排除目标存在`
          : `:已观察全部 ${observed} 格，未命中指定方块`;
  const miss = names.size === 0 && entityNames.length === 0 ? '(点名的这几样一个都认不出来)' : '';
  const ents = entityLines.length > 0 ? `;${entityLines.join(';')}` : '';
  const unknownNote = unknown.length > 0 ? `(where 里的 ${unknown.join('、')} 认不出来,这几样没算进去)` : '';
  const tail = unloaded > 0 ? `。${unloaded} 格未观察到（遮挡或未加载），不能据此排除该范围内的目标` : '';
  const oreNote = lines.length === 0 && where.some((id) => /(?:^|:)\w+_ore$/.test(id))
    ? '；未命中仅限已观察的格，服务器还可能隐藏未暴露的矿石'
    : '';
  const fluid = probeFluidText(bot, pre.filter((e) => e.name !== null && names.has(e.name)));
  return `${head}${miss}${body}${ents}${unknownNote}${fluid ? `。${fluid}` : ''}${tail}。仅视线确认的格；遮挡或未加载为未知${oreNote}`;
}

/**
 * 探查:只读不动。≤27 格逐格列坐标,大体积报聚合构成;"target" 只报命中格。
 * 同参重复探查且读数没变时只回「与上次相同」——差分记在执行器上,跨任务有效,重启清。
 */
export async function skillProbe(bot: Bot, call: Extract<SkillCall, { skill: 'probe' }>, ctx: SkillContext): Promise<string> {
  bot = observationView(bot);
  checkAbort(ctx);
  const locating = call.where !== undefined && call.where.length > 0;
  if (call.slice && (call.shape !== 'box' || (call.fill !== undefined && call.fill !== 'solid') || locating)) {
    throw new SkillBlocked('probe.slice 须用 box、fill:solid(可省略)，且不与 where 同用');
  }
  const observedAt = new Date().toISOString();
  const page = probePage(bot, call, call.slice ? PROBE_SLICE_CELL_CAP : locating ? PROBE_WHERE_CELL_CAP : PROBE_CELL_CAP, observedAt);
  const cells = page.cells;
  const pre = cells.map((c) => {
    const b = blockAtCell(bot, c);
    return { c, name: b?.name ?? null, state: b ? probeStateText(bot, c) : '',
      ...(call.slice ? { air: b !== null && b !== undefined && AIR_NAMES.has(b.name), collision: b?.shapes } : {}),
      fluidLevel: b?.name === 'water' || b?.name === 'lava' ? blockProp(b, 'level') : null };
  });
  // Each requested section is complete within its bounds, including after context handoff.
  if (call.slice) {
    const text = renderSpatialSlices({ axis: call.slice, observedAt,
      dimension: bot.game?.dimension === undefined ? null : String(bot.game.dimension), feet: feetOf(bot),
      cells: pre.map(e => ({ ...e, air: e.air ?? false })) });
    if (typeof text !== 'string') throw new SkillBlocked(text.error);
    return page.wrap(text, pre.filter(e => e.name === null).length);
  }
  const unloaded = pre.filter((e) => e.name === null).length;
  const memo = ctx.probeMemo;
  const geoKey = fnv32(`${locating ? `where:${call.where!.join('|')}` : 'all'}|${call.shape}|${cells.map((c) => `${c.x},${c.y},${c.z}`).join(';')}`);
  // 同材质的龄期、水分和液体来源变化也构成新读数。
  const readHash = fnv32(pre.map((e) => {
    if (e.name === null) return '?';
    return `${e.name}${e.state}`;
  }).join(','));
  const previous = memo?.entries?.get(geoKey) ?? memo?.last;
  if (previous && previous.key === geoKey && previous.hash === readHash) {
    previous.count += 1;
    if (memo) memo.last = previous;
    return page.wrap(`与上次探查相同(第 ${previous.count} 次)。上次: ${previous.summary}`, unloaded);
  }

  const remember = (summary: string): void => {
    if (!memo) return;
    const value = { key: geoKey, hash: readHash, count: 1, summary };
    memo.last = value;
    memo.entries?.set(geoKey, value);
    if (memo.entries && memo.entries.size > 128) memo.entries.delete(memo.entries.keys().next().value!);
  };

  const coverage = call.shape === 'line'
    ? `；范围仅${cellText(cells[0])}→${cellText(cells[cells.length - 1])}的线格，线外/线间未测，不能据此排除整层或半径内地形`
    : '';
  if (call.where !== undefined && locating) {
    const text = probeWhereText(bot, call, call.where, pre, unloaded) + coverage;
    remember(text);
    return page.wrap(text, unloaded);
  }

  const head = `探查${SHAPE_ZH[call.shape]}(共 ${cells.length} 格)${coverage}`;
  const lines: string[] = [];
  if (cells.length <= PROBE_CELLWISE_MAX) {
    const listed = pre.filter((e) => e.name !== null && !AIR_NAMES.has(e.name));
    const airCells = pre.filter((e) => e.name !== null && AIR_NAMES.has(e.name)).map((e) => e.c);
    if (listed.length === 0) {
      lines.push(`${head}: ${unloaded ? '已观察部分未发现非空气方块；未知格不能当空气' : '全是空气'}。`);
    } else {
      const airTail = airCells.length > 0 ? call.shape === 'line'
        ? `;空气:${airCells.map(cellText).join('、')}` : `;其余 ${airCells.length} 格是空气` : '';
      lines.push(`${head},逐格: ${listed.map((e) => `(${e.c.x},${e.c.y},${e.c.z}):${zhName(e.name!)}${e.state}`).join('、')}${airTail}。`);
    }
    if (!page.partial) pushPocketLine(bot, lines, cells, airCells);
  } else {
    const reading = readRegion(bot, cells);
    const fluid = probeFluidText(bot, pre);
    lines.push(`${head}: ${compositionText(reading, true)}。坐标是各材质的最近样本，样本上方空间仍需逐格核对。${fluid ? `${fluid}。` : ''}`);
    if (!page.partial) pushPocketLine(bot, lines, cells, reading.air);
  }
  if (unloaded > 0) lines.push(`${unloaded} 格未观察到（遮挡或未加载）。`);
  const text = lines.join('');
  remember(lines[0]);
  return page.wrap(text, unloaded);
}

