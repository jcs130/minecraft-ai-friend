/**
 * 走到那里:寻路一次的时限与卡死判据、寻路目标归谁、走不通时的试算现场。
 *
 * 技能族要挪动身体一律经这里;谁占着寻路目标由 goalOwner 一处记账,抢占按归属判。
 */
import { awaitMiningBudget } from './mining-limiter.ts';
import { ascentAlternative } from './ground-relief.ts';
import { farmRouteHint } from './farm-entry.ts';
import { plannedEntry } from './blueprint-entry.ts';
import { assertMovementAllowed } from './movement-pace.ts';
import type { Bot } from 'mineflayer';
import pathfinderPkg, { type ComputedPath } from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import {
  Aborted, SkillBlocked, checkAbort, sleep, type BodyInputContext, type RouteProbe, type SkillContext, type TargetDiag,
} from './skill-context.ts';
import { DIRECTION_ZH, WATER_BLOCKS, bearing, bodyInWater, headInWater } from './terrain.ts';
import { CHEST_BLOCKS } from './block-facilities.ts';
import { firstBlockingBlock, interactionBlockVisible, observedBlock } from './perception-sight.ts';
import { cellKeyOf, cellText, dimensionOf, feetOf } from './cell-facts.ts';
import { MinecraftLog } from './log.ts';
import { zhEntity, zhName } from './names.ts';
import { fmtDur, zhErrorText } from './receipt.ts';
import { LEVEL_GOTO_RANGE, type Cell } from './geometry.ts';
import { probabilisticDropsOf } from './inventory.ts';
import { PLACE_REACH } from './cell-facts.ts';
import { flightState } from './flight.ts';
import { cancelControlInput, waterControlActive, surfacePauseReady, surfacePause } from './skills-control.ts';
import { groundPathIssueOf } from './path-waypoints.ts';
import { corridorSafe } from './idle-actions.ts';
import { spatialBody } from './spatial-site.ts';
import { onConnectionEnd } from './connection-end.ts';
import { registryTargetName } from './registry-target.ts';
import { navigationInteractionFailureOf } from './hand-interaction.ts';
import { installNavigationBoundaryGuard, navigationBoundaryFailureOf } from './navigation-boundary.ts';
import { headWaterObservation, waterAtPoint } from './water-observation.ts';
import type { MovementPosture } from './policy.ts';
import { nativeWorldEpoch, readWorldIdentity } from './world-scope.ts';
import { recentLanding } from './escape-landing.ts';
import { withFloatingHullCollision, floatingBoatUnderfoot, type FloatingSupport, groundedBoatHulls, isChestBoatEntityName, overlapsBoatHull } from './boat-entities.ts';

export const { goals } = pathfinderPkg;

interface PostureStackEntry {
  posture: MovementPosture;
  prevSprint?: boolean;
  prevParkour?: boolean;
}
const stepPostures = new WeakMap<Bot, PostureStackEntry[]>();
const postureSyncCallbacks = new WeakMap<Bot, () => void>();
const observedEffectivePostures = new WeakMap<Bot, MovementPosture>();

/** Record the host driver's current effective posture so stall diagnostics can flag persistent sneak edge-locks. */
export function recordEffectiveMovementPosture(bot: Bot, posture: MovementPosture | null): void {
  if (posture) observedEffectivePostures.set(bot, posture);
  else observedEffectivePostures.delete(bot);
}

export function effectiveMovementPosture(bot: Bot): MovementPosture | null {
  return activeMovementPosture(bot) ?? observedEffectivePostures.get(bot) ?? null;
}

/** A crouch can prevent stepping down a ledge. A step override is already
 * known at admission, before the movement driver can apply it. */
export function sneakDeparture(bot: Bot, requested?: MovementPosture): boolean {
  const mode = requested ?? effectiveMovementPosture(bot);
  return mode === 'sneak' || (mode === null && bot.getControlState?.('sneak') === true);
}

export function sneakEdgeHint(bot: Bot, posture?: MovementPosture): string {
  if (!sneakDeparture(bot, posture) || bodyInWater(bot)) return '';
  return SNEAK_EDGE_HINT;
}

const SNEAK_EDGE_HINT = '本单潜行(posture:"sneak")可能卡边。仅在仍需重试、落脚安全且无需隐蔽时，单步 goto 加 posture:"walk"。已有新单或已抵达就结束本轮，不改长期设置。';

/** Register a host posture driver sync hook for immediate restoration when a step override ends. */
export function registerMovementPostureSync(bot: Bot, sync: () => void): () => void {
  postureSyncCallbacks.set(bot, sync);
  return () => {
    if (postureSyncCallbacks.get(bot) === sync) postureSyncCallbacks.delete(bot);
  };
}

/** Current per-step posture override on the bot, if any. */
export function activeMovementPosture(bot: Bot): MovementPosture | null {
  const stack = stepPostures.get(bot);
  return stack && stack.length > 0 ? stack[stack.length - 1]!.posture : null;
}

const parkourSuspended = new WeakMap<Bot, number>();

export function isParkourSuspended(bot: Bot): boolean {
  return (parkourSuspended.get(bot) ?? 0) > 0;
}

/** Temporarily disable parkour on the current bot so bridge physics ticks do not re-enable it mid-retry. */
export function withParkourSuspended(bot: Bot): () => void {
  const count = (parkourSuspended.get(bot) ?? 0) + 1;
  parkourSuspended.set(bot, count);
  const movements = bot.pathfinder?.movements;
  const prevParkour = movements?.allowParkour;
  if (movements) movements.allowParkour = false;
  postureSyncCallbacks.get(bot)?.();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const next = (parkourSuspended.get(bot) ?? 1) - 1;
    if (next <= 0) parkourSuspended.delete(bot);
    else parkourSuspended.set(bot, next);
    const m = bot.pathfinder?.movements;
    if (next <= 0 && m && prevParkour !== undefined) m.allowParkour = prevParkour;
    postureSyncCallbacks.get(bot)?.();
  };
}

/** Temporarily enforce a movement posture for a single travel step; nest-safe and idempotent. */
export function withMovementPosture(bot: Bot, posture: MovementPosture | undefined): () => void {
  if (!posture) return () => undefined;
  let stack = stepPostures.get(bot);
  if (!stack) stepPostures.set(bot, stack = []);
  const movements = bot.pathfinder?.movements;
  const entry: PostureStackEntry = {
    posture,
    prevSprint: movements?.allowSprinting,
    prevParkour: movements?.allowParkour,
  };
  stack.push(entry);

  const applyEffective = (mode: MovementPosture): void => {
    const m = bot.pathfinder?.movements;
    if (!m) return;
    if (mode === 'sneak') {
      m.allowSprinting = false;
      m.allowParkour = false;
    } else if (mode === 'walk') {
      m.allowSprinting = false;
    } else if (mode === 'sprint' && !bodyInWater(bot)) {
      m.allowSprinting = true;
    }
  };
  applyEffective(posture);

  const syncDriver = postureSyncCallbacks.get(bot);
  // A connected bridge owns live inputs, including when combat or a reflex
  // must suppress sneak. Keep the fallback only for bots without that driver.
  const standaloneSneak = posture === 'sneak' && !syncDriver;
  const onTick = (): void => {
    if (activeMovementPosture(bot) !== 'sneak') return;
    if (typeof bot.setControlState !== 'function') return;
    if (!bodyInWater(bot)) {
      bot.setControlState('sprint', false);
      bot.setControlState('sneak', true);
    } else {
      bot.setControlState('sneak', false);
    }
  };
  if (standaloneSneak) {
    onTick();
    if (typeof bot.on === 'function') bot.on('physicsTick', onTick);
  }
  syncDriver?.();

  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (standaloneSneak) {
      if (typeof bot.off === 'function') bot.off('physicsTick', onTick);
      else (bot as { removeListener?: (ev: string, fn: () => void) => void }).removeListener?.('physicsTick', onTick);
    }
    const idx = stack!.indexOf(entry);
    if (idx >= 0) stack!.splice(idx, 1);
    const next = activeMovementPosture(bot);
    if (next) {
      applyEffective(next);
    } else {
      stepPostures.delete(bot);
      const m = bot.pathfinder?.movements;
      if (m) {
        if (entry.prevSprint !== undefined) m.allowSprinting = entry.prevSprint;
        if (entry.prevParkour !== undefined) m.allowParkour = entry.prevParkour;
      }
    }
    if (standaloneSneak && next !== 'sneak' && typeof bot.setControlState === 'function') {
      bot.setControlState('sneak', false);
    }
    postureSyncCallbacks.get(bot)?.();
  };
}

/**
 * 追敌和找生物只走现有通路。挖墙会让寻路器换上镐，竞技场等受保护区域还会原地空挖。
 * 按 Movements 实例计数，任务被战斗挂起时两边的禁挖租约不会互相提前释放。
 */
const noDigLeases = new WeakMap<object, { count: number; previous: boolean; scaffolding: number[] }>();
export function walkOnlyPath(bot: Bot): () => void {
  const movements = bot.pathfinder?.movements;
  if (!movements) return () => undefined;
  let lease = noDigLeases.get(movements);
  if (!lease) {
    lease = { count: 0, previous: movements.canDig, scaffolding: movements.scafoldingBlocks };
    noDigLeases.set(movements, lease);
  }
  lease.count += 1;
  movements.canDig = false;
  movements.scafoldingBlocks = [];
  let released = false;
  return () => {
    if (released) return;
    released = true;
    lease!.count -= 1;
    if (lease!.count === 0) {
      movements.canDig = lease!.previous;
      movements.scafoldingBlocks = lease!.scaffolding;
      noDigLeases.delete(movements);
    }
  };
}

/** 在 bridge.retune() 热重算 movements 之后重新维持 walkOnlyPath 禁挖禁垫租约。 */
export function reapplyWalkOnlyPath(bot: Bot): void {
  const movements = bot.pathfinder?.movements;
  if (!movements) return;
  const lease = noDigLeases.get(movements);
  if (!lease || lease.count <= 0) return;
  lease.previous = movements.canDig;
  lease.scaffolding = movements.scafoldingBlocks;
  movements.canDig = false;
  movements.scafoldingBlocks = [];
}

const treadHolds = new WeakMap<object, Map<symbol, Cell>>();
const treadControllers = new WeakMap<Bot, {
  enabled: () => boolean; emergencyAscent: () => boolean; dispose: () => void;
  releaseWhenDisabled: () => void; blocked: boolean;
}>();
const WATER_STROKE_MS = 900;
const WATER_STROKE_STALL_MS = 450;
const WATER_STROKE_PROGRESS = .1;
const WATER_STROKE_RESET_DISTANCE = .4;

/** The idle ascent could not advance. Any separate emergency owner still decides its route. */
export function passiveWaterAscentBlocked(bot: Bot): boolean {
  return treadControllers.get(bot)?.blocked === true;
}

/** Apply a policy change without waiting for the next physics tick. */
export function syncPassiveWaterAscent(bot: Bot): void {
  treadControllers.get(bot)?.releaseWhenDisabled();
}

/**
 * 这一步点名了一格:那一格泡在水下(它头顶那格是水)时不踩水,人才待得住。
 * 泡没泡着在踩水那一刻现读,[x,z] 写法本来就是要站到水面上,不登记。返回的函数撤掉登记。
 */
export function holdTreadWater(bot: Bot, cell: Cell): () => void {
  let holds = treadHolds.get(bot);
  if (!holds) treadHolds.set(bot, holds = new Map());
  const key = Symbol('tread-hold');
  holds.set(key, cell);
  return () => { holds!.delete(key); };
}

function targetSubmerged(bot: Bot): boolean {
  for (const c of treadHolds.get(bot)?.values() ?? []) {
    const above = bot.blockAt(new Vec3(c.x, c.y + 1, c.z));
    if (above && WATER_BLOCKS.has(above.name)) return true;
  }
  return false;
}

/** Idle ascent yields to an explicit route and stops when the head is clear or rising ceases. */
export function installTreadWater(bot: Bot, enabled: () => boolean = () => false,
  emergencyAscent: () => boolean = () => false): () => void {
  const existing = treadControllers.get(bot);
  if (existing) {
    existing.enabled = enabled;
    existing.emergencyAscent = emergencyAscent;
    return existing.dispose;
  }
  let path: Array<{ x?: number; y: number; z?: number; toBreak?: unknown[]; toPlace?: unknown[] }> = [];
  let treading = false;
  let stroke: { startedAt: number; progressAt: number; bestY: number } | null = null;
  let stalledAt: Vec3 | null = null;
  let disposed = false;
  const walkingWaypoint = () => {
    const next = path[0];
    return next && !next.toBreak?.length && !next.toPlace?.length && bot.pathfinder?.isMoving() ? next : null;
  };
  const release = () => {
    if (treading && !waterControlActive(bot) && !controller.emergencyAscent() && !walkingWaypoint()) {
      bot.setControlState('jump', false);
    }
    treading = false;
    stroke = null;
  };
  const onPath = (r: { path: typeof path }) => { path = r.path; };
  const resetPath = () => { path = []; };
  const resetBody = () => { resetPath(); release(); stalledAt = null; controller.blocked = false; };
  const tick = () => {
    if (disposed || !bot.entity) return;
    if (waterControlActive(bot) || controller.emergencyAscent()) {
      // Do not clear jump here: it may be an explicit ascent or a rescue input.
      // The input lease releases the former; emergency body ownership stays intact.
      treading = false;
      stroke = null;
      stalledAt = null;
      controller.blocked = false;
      return;
    }
    const wet = bodyInWater(bot);
    const position = bot.entity.position;
    const next = wet && walkingWaypoint();
    if (next) {
      treading = false;
      stroke = null;
      stalledAt = null;
      controller.blocked = false;
      const waypoint = typeof next.x === 'number' && typeof next.z === 'number'
        ? bot.blockAt(new Vec3(next.x, next.y, next.z), false) : null;
      const waterWaypoint = waypoint && (WATER_BLOCKS.has(waypoint.name) || waypoint.isWaterlogged);
      if (next.y < Math.floor(position.y) || (waterWaypoint && next.y <= position.y + .08))
        bot.setControlState('jump', false);
      return;
    }
    const riding = (bot as unknown as { vehicle: unknown }).vehicle != null;
    const dig = bot.targetDigBlock;
    const digBelow = dig != null && dig.position.y < Math.floor(position.y);
    const head = wet ? headWaterObservation(bot) : null;
    const nearSurface = head?.wet === false && (stroke !== null || (bot.entity.velocity?.y ?? 0) < 0)
      && waterAtPoint(bot, position.offset(0, head.eyeHeight - .2, 0)) === true;
    if (!controller.enabled() || !head || (head.wet !== true && !nearSurface) || riding || digBelow || targetSubmerged(bot)) {
      release();
      stalledAt = null;
      controller.blocked = false;
      return;
    }
    const height = bot.entity.height > 0 ? bot.entity.height : head.eyeHeight;
    const above = bot.blockAt(position.offset(0, Math.max(height, head.eyeHeight) + .2, 0), false);
    if (above?.boundingBox === 'block' || (stalledAt && position.distanceTo(stalledAt) < WATER_STROKE_RESET_DISTANCE)) {
      release();
      controller.blocked = true;
      return;
    }
    if (!above) { release(); controller.blocked = false; return; }
    const now = Date.now();
    if (stroke && position.y >= stroke.bestY + WATER_STROKE_PROGRESS) {
      stroke.bestY = position.y;
      stroke.progressAt = now;
    }
    if (stroke && now - stroke.progressAt >= WATER_STROKE_STALL_MS) {
      stalledAt = position.clone();
      release();
      controller.blocked = true;
      return;
    }
    // A stroke can be renewed for a verified rise, including in an open deep column.
    if (!stroke || now - stroke.startedAt >= WATER_STROKE_MS)
      stroke = { startedAt: now, progressAt: now, bestY: position.y };
    controller.blocked = false;
    if (!treading || bot.getControlState?.('jump') === false) bot.setControlState('jump', true);
    treading = true;
  };
  const dispose = () => {
    if (disposed) return; disposed = true;
    bot.off('physicsTick', tick); bot.off('path_update', onPath);
    bot.off('goal_reached', resetPath); bot.off('path_reset', resetPath);
    bot.off('death', resetBody); bot.off('respawn', resetBody); bot.off('forcedMove', resetBody);
    detachEnd(); release(); resetPath(); stalledAt = null;
    if (treadControllers.get(bot) === controller) treadControllers.delete(bot);
  };
  const releaseWhenDisabled = () => {
    if (controller.enabled()) return;
    release();
    stalledAt = null;
    controller.blocked = false;
  };
  const controller = {enabled, emergencyAscent, dispose, releaseWhenDisabled, blocked: false};
  treadControllers.set(bot, controller);
  bot.on('path_update', onPath); bot.on('goal_reached', resetPath); bot.on('path_reset', resetPath);
  bot.on('death', resetBody); bot.on('respawn', resetBody); bot.on('forcedMove', resetBody); bot.on('physicsTick', tick);
  const detachEnd = onConnectionEnd(bot, dispose);
  return dispose;
}

/** 单次寻路上限；超时按不可达处理。 */
export const GOTO_DEADLINE_MS = 120_000;

/**
 * 未刷新离目标最近距离的无进展时限；寻路器 isMining/isBuilding 期间暂停此计时。
 * 到期结束当前步，并释放该步持有的 escape.active。
 */
export const GOTO_STALL_MS = 6_000;
/** 寻路未输出任何移动或按键输入（planning 停滞）时的快速跳闸时限，避免不可达目标原地发呆。 */
export const GOTO_PLANNING_STALL_MS = 2_800;
/** 寻路器保留路径（isMoving=true）但全部移动按键连续为 false 的快速跳闸时限（早于上游 3.5s stuck 重置循环）。 */
export const GOTO_ZERO_CONTROL_STALL_MS = 2_400;
/** 挖掘或搭建期间的无进展时限；距离刷新低值时归零，防止工作状态无限延长等待。 */
export const GOTO_WORK_STALL_MS = 25_000;
/** 距离要缩到比历史最近还少这么多才算真前进了;更小的变化是寻路器的抖动 */
export const GOTO_STALL_EPS = 1;
/** 净位移超过此格数也视为进展，允许绕路；按净位移而非累计路程判断。 */
export const GOTO_STALL_MOVE = 8;
/**
 * 这一段里净位移没超过这么多 = 人根本没挪过窝,不是"绕远路没更近"。
 *
 * 两者的招不一样:钉在原地要先解卡(见 `unwedgeBody`),绕远路要换目标或拆航点。
 * 1.5 格是一格多一点,容得下站位抖动与被水流顶开的幅度。
 */
export const GOTO_WEDGE_MOVE = 1.5;

/** flee 的独立时限；到期按受阻终态报告耗时、已拉开距离及剩余威胁。 */
export const FLEE_DEADLINE_MS = 30_000;

/**
 * 水平行军只判 XZ，半径 2 格容纳台阶和半砖落脚。
 * 下坠上限由 Movements.maxDropDown 控制，不由目标高度限制。
 */
export function levelTravelGoal(x: number, z: number): InstanceType<typeof goals.GoalNearXZ> {
  return new goals.GoalNearXZ(x, z, LEVEL_GOTO_RANGE);
}

/** 长途只把已加载的近处交给寻路器；终点进入本地视野后再精确寻路。 */
export function nextLongTravelLeg(
  from: { x: number; z: number }, target: { x: number; z: number },
  legBlocks = 48, directBlocks = 96,
): { x: number; z: number } | null {
  const dx = target.x - from.x;
  const dz = target.z - from.z;
  const distance = Math.hypot(dx, dz);
  if (!Number.isFinite(distance) || distance <= directBlocks) return null;
  return { x: Math.round(from.x + dx / distance * legBlocks),
    z: Math.round(from.z + dz / distance * legBlocks) };
}

/** Two distinct returns to the same volume on a single owned walking leg.
 * Crossing a bridge over the old path or backing out once is not a cycle. */
export class TravelLoopWatch {
  private readonly samples: Array<Cell & {at:number; best:number}> = [];
  private best = Infinity;
  private readonly stuck: number[] = [];
  reset() { this.samples.length = 0; this.best = Infinity; this.clearStuck(); }
  clearStuck() { this.stuck.length = 0; }
  noteStuck(now:number) {
    const last = this.stuck.at(-1);
    if (last !== undefined && now-last < 2_000) return;
    this.stuck.push(now);
    if (this.stuck.length > 8) this.stuck.shift();
  }
  // A pathfinder reset alone says nothing about progress. Only a sustained
  // flat walk *away* from an unconfirmed, replaceable waypoint justifies a
  // side probe. Never shorten the deadline of a working climb or final leg.
  diverging(goal:Pick<Cell,'x'|'z'>,now:number) {
    const last = this.stuck.at(-1);
    if (last === undefined || now-last > 1_500 || this.stuck.length < 4 ||
        now-this.stuck.at(-4)! > 30_000) return false;
    const path = this.samples.filter(s => now-s.at <= 30_000);
    const from = path[0], here = path.at(-1);
    if (!from || !here || here.at-from.at < 16_000 || Math.hypot(here.x-from.x,here.z-from.z)<20) return false;
    const gap = (s:Cell) => Math.hypot(s.x-goal.x,s.z-goal.z);
    const initial = gap(from);
    return initial >= 18 && gap(here) >= initial+8 &&
      path.every(s => Math.abs(s.y-from.y)<=2 && gap(s)>initial-4);
  }
  sample(p: Cell, distance: number, now: number): boolean {
    const last = this.samples.at(-1);
    if (last && (now < last.at || now - last.at > 3_000)) this.reset();
    else if (last && now - last.at < 1_000) return false;
    if (!Number.isFinite(distance)) { this.reset(); return false; }
    this.best = Math.min(this.best, distance);
    const samples = this.samples;
    samples.push({x:p.x,y:p.y,z:p.z,at:now,best:this.best});
    while (samples.length > 76) samples.shift();
    let returns = 0, away = false;
    for (let i = samples.length-2; i >= 0; i--) {
      const s = samples[i]!;
      if (s.best-this.best >= 5) break;
      const gap = Math.hypot(s.x-p.x,s.y-p.y,s.z-p.z);
      if (gap >= 12) away = true;
      if (gap <= 4) {
        if (away) returns++;
        away = false;
        if (returns >= 2 && now-s.at >= 24_000) return true;
      }
    }
    return false;
  }
}

export class TravelLoopBlocked extends SkillBlocked {
  constructor(at:Cell,drift=false) {
    super((drift?'反复重算仍在偏离中途航点，已到 '+cellText(at):'同段两度绕回 '+cellText(at)+' 附近，未继续接近目标')+
      '。保留终点，改从其他入口或可见通路分段走。',[], 'local','route-obstructed');
  }
}

/** Keep side probes well ahead of the departure and inside the original leg radius. */
export function forwardDetours(from: Cell, leg: Cell): Cell[] {
  const dx=leg.x-from.x, dz=leg.z-from.z;
  return [-1,1].map(side=>({x:Math.round(from.x+dx*.75-side*dz*.4),
    y:Math.floor(from.y),z:Math.round(from.z+dz*.75+side*dx*.4)}));
}

/** 超过这些数就把试算附进回执(只管啰不啰嗦,不管走不走) */
export const ROUTE_PLACE_LIMIT = 12;
export const ROUTE_BREAK_LIMIT = 20;
export const ROUTE_PROGRESS_MIN = 16;

export const PROBE_LABEL: Record<RouteProbe['profile'], string> = {
  style: '按当前风格', dig: '只挖不垫', walk: '只靠走',
};

export interface TravelRoutePreference {
  walkOnly: boolean;
  evidence: 'complete' | 'partial' | 'unconfirmed' | 'no-path';
}

/** A bounded failed search permits the configured fallback; timeout/absence never proves no existing route. */
export function preferExistingRoute(probes: readonly RouteProbe[] | null | undefined): TravelRoutePreference {
  const walk = probes?.find(p => p.profile === 'walk');
  if (walk?.status === 'noPath' && Number.isFinite(walk.visited)) return { walkOnly: false, evidence: 'no-path' };
  if (walk?.status === 'complete' && walk.breaks === 0 && walk.place === 0) return { walkOnly: true, evidence: 'complete' };
  if (walk?.status === 'partial' && walk.steps > 0 && walk.breaks === 0 && walk.place === 0) return { walkOnly: true, evidence: 'partial' };
  return { walkOnly: true, evidence: 'unconfirmed' };
}

/** 与判决同口径的距离文案:2.4 显示 2.4,别四舍五入成"2 格却不放行"的自相矛盾 */
export function fmtDist(d: number): string {
  return Number.isInteger(d) ? String(d) : d.toFixed(1);
}

/**
 * 目标格分诊的一句话;`open` 与缺席都返回 null。
 *
 * 诊断只陈述已加载整格碰撞的结果；完整路线试算可以推翻阻塞定性。
 */
function routeFailureCode(diag: TargetDiag | null | undefined): SkillBlocked['code'] {
  switch (diag?.kind) {
    case 'occupied': return 'noStand';
    case 'noStand': case 'noSupport': case 'sealed': return diag.kind;
  }
}

export function diagText(diag: TargetDiag | null | undefined, target?: { x:number; z:number }): string | null {
  if (diag?.kind === 'occupied') return `精确落脚格的身体空间被 ${diag.block} (${diag.at.x}, ${diag.at.y}, ${diag.at.z}) 的整格碰撞占用；邻格或高一格不满足本次精确目标。核对脚部高度，或自行选择邻域目标/显式改结构后重查`;
  // Use the requested column, never the free neighbour from the support probe.
  const horizontal = target && Number.isSafeInteger(target.x) && Number.isSafeInteger(target.z)
    ? `仅水平接近可用二维 at:[${target.x},${target.z}]，精确落脚先核对实际脚部高度`
    : '高度未知且只需水平接近时用二维 [x, z]；要精确站上地表，先核对实际脚部高度';
  if (diag?.kind === 'noStand' && target) return `目标那一格站不进人，不代表整条路线不通（${horizontal}）`;
  if (diag?.kind === 'noStand') return `目标那一格站不进人:它和四周都被方块占着（${horizontal}）；这通常是固定了 y 高度落在山体或地下方块内，不代表该方向无路，水平探路请直接改用二维 at:[x, z] 重试，勿误判路断掉头`;
  if (diag?.kind === 'noSupport') return `目标附近有能容身的空位 (${diag.at.x}, ${diag.at.y}, ${diag.at.z})，但脚下缺少支撑；没有核实到该高度可站立的落点（${horizontal}）`;
  if (diag?.kind === 'sealed') return `目标封在一个约 ${diag.size} 格的死角里`;
  return null;
}

function isExitDoorLike(name: string): boolean {
  return name.endsWith('_door') || name.endsWith('_fence_gate') || name.endsWith('_trapdoor');
}

/**
 * 检出人物是否被四面实心方块围死在 <=12 格无门封闭空间内（如自己盖小屋封死了门洞）。
 * 遇到未加载区块、门/栅栏门、开放跌落或超过 12 格空间即返回 null，避免误报。
 */
function enclosureAt(bot: Bot, start: Cell, extraSolid?: Cell): { size: number; roof: boolean; text: string } | null {
  type CellRead =
    | { kind: 'unloaded' }
    | { kind: 'door' }
    | { kind: 'passable' }
    | { kind: 'solid'; name: string; cell: Cell };
  const read = (x: number, y: number, z: number): CellRead => {
    if (extraSolid && x === extraSolid.x && y === extraSolid.y && z === extraSolid.z) {
      return { kind: 'solid', name: 'planned_block', cell: { x, y, z } };
    }
    const b = bot.blockAt(new Vec3(x, y, z));
    if (!b) return { kind: 'unloaded' };
    if (isExitDoorLike(b.name)) return { kind: 'door' };
    if (b.boundingBox !== 'block') return { kind: 'passable' };
    return { kind: 'solid', name: b.name, cell: { x, y, z } };
  };
  const CARDINALS: ReadonlyArray<readonly [string, number, number]> = [
    ['北', 0, -1], ['东', 1, 0], ['南', 0, 1], ['西', -1, 0],
  ];
  const visited = new Set<string>([cellKeyOf(start)]);
  const queue: Cell[] = [start];
  const walls = new Map<string, { label: string; cell: Cell; name: string; dist: number }>();
  const MAX_INTERIOR = 12;

  for (let head = 0; head < queue.length; head++) {
    const cur = queue[head]!;
    if (visited.size > MAX_INTERIOR) return null;
    const ceil = read(cur.x, cur.y + 2, cur.z);
    if (ceil.kind === 'unloaded' || ceil.kind === 'door') return null;

    for (const [label, dx, dz] of CARDINALS) {
      const nx = cur.x + dx;
      const nz = cur.z + dz;
      const sFoot = read(nx, cur.y, nz);
      const sHead = read(nx, cur.y + 1, nz);
      if (sFoot.kind === 'unloaded' || sHead.kind === 'unloaded') return null;
      if (sFoot.kind === 'door' || sHead.kind === 'door') return null;

      if (sFoot.kind === 'passable' && sHead.kind === 'passable') {
        const below1 = read(nx, cur.y - 1, nz);
        if (below1.kind === 'unloaded' || below1.kind === 'door') return null;
        if (below1.kind === 'solid') {
          const next = { x: nx, y: cur.y, z: nz };
          const k = cellKeyOf(next);
          if (!visited.has(k)) {
            visited.add(k);
            if (visited.size > MAX_INTERIOR) return null;
            queue.push(next);
          }
          continue;
        }
        const below2 = read(nx, cur.y - 2, nz);
        if (below2.kind === 'solid') {
          const next = { x: nx, y: cur.y - 1, z: nz };
          const k = cellKeyOf(next);
          if (!visited.has(k)) {
            visited.add(k);
            if (visited.size > MAX_INTERIOR) return null;
            queue.push(next);
          }
          continue;
        }
        return null; // Open drop/cliff/water exit: not sealed by solid walls
      }

      // Blocked horizontally; check if we can step up 1 block over a 1-high ledge
      if (ceil.kind === 'passable' && sFoot.kind === 'solid' && sHead.kind === 'passable') {
        const upHead = read(nx, cur.y + 2, nz);
        if (upHead.kind === 'unloaded' || upHead.kind === 'door') return null;
        if (upHead.kind === 'passable') {
          const next = { x: nx, y: cur.y + 1, z: nz };
          const k = cellKeyOf(next);
          if (!visited.has(k)) {
            visited.add(k);
            if (visited.size > MAX_INTERIOR) return null;
            queue.push(next);
          }
          continue;
        }
      }

      const blocker = sHead.kind === 'solid' ? sHead : sFoot.kind === 'solid' ? sFoot : null;
      if (blocker) {
        const bk = cellKeyOf(blocker.cell);
        if (!walls.has(bk)) {
          walls.set(bk, {
            label,
            cell: blocker.cell,
            name: blocker.name,
            dist: Math.hypot(blocker.cell.x - start.x, blocker.cell.z - start.z),
          });
        }
      }
    }
  }

  if (walls.size < 4) return null;
  const wallSummary = [...walls.values()]
    .sort((a, b) => a.dist - b.dist)
    .slice(0, 4)
    .map(w => `${w.label}${cellText(w.cell)}${zhName(w.name)}`)
    .join('、');
  const startCeil = read(start.x, start.y + 2, start.z);
  const roofSummary = startCeil.kind === 'solid'
    ? `，头顶${cellText(startCeil.cell)}${zhName(startCeil.name)}封顶`
    : '，头顶无封顶（露天）';
  return { size: visited.size, roof: startCeil.kind === 'solid', text: `⚠ 当前被四面实心方块围困（${cellText(start)}，约 ${visited.size} 格：${wallSummary}${roofSummary}）。先看能否原路返回；若本服支持，受困时可用 mc_escape。应急短距清障 tool:"hand" 可能无掉落，连续徒手挖硬岩不能补垫脚材料。仅确认自建且允许拆除才用 excavate built:"remove"。` };
}

export function describeSelfEnclosure(bot: Bot, extraSolid?: Cell): string | null {
  if (!bot.entity?.position || typeof bot.blockAt !== 'function') return null;
  return enclosureAt(bot, feetOf(bot), extraSolid)?.text ?? null;
}

/** Reject making a sealed pocket smaller, not unrelated changes to its outside. */
function narrowsPocket(bot: Bot, start: Cell, cell: Cell): boolean {
  if (Math.abs(cell.x-start.x)>4 || Math.abs(cell.z-start.z)>4 ||
      cell.y < start.y-1 || cell.y > start.y+2) return false;
  const after = enclosureAt(bot, start, cell);
  if (!after) return false;
  const before = enclosureAt(bot, start);
  if (!before || after.size < before.size) return true;
  return !before.roof && after.roof;
}

export function wouldSelfEncloseOnPlace(bot: Bot, placeCell: Cell): boolean {
  return !!bot.entity?.position && typeof bot.blockAt === 'function'
    && narrowsPocket(bot, feetOf(bot), placeCell);
}

/** A player may be building from outside the last successful rescue destination. */
export function placementExitRisk(bot: Bot, cell: Cell): string | null {
  if (!bot.entity?.position || typeof bot.blockAt !== 'function') return null;
  const point = recentLanding(bot);
  if (point && ((cell.x === point.x && cell.z === point.z && (cell.y===point.y || cell.y===point.y+1))
      || narrowsPocket(bot,point,cell))) {
    return '会堵住最近实际到达的脱困落点或缩小其出口，先给落点保留两格净空和一条通路';
  }
  if (wouldSelfEncloseOnPlace(bot, cell)) return '会把自身封死或继续缩小受困空间，先移到外侧再放';
  return null;
}

const PRE_ROUTE_HEAD = '出发前按三种走法的试算:';

/** 试算菜单渲染:goto 的 dryRun、走不到的受阻现场、代价偏高时的完成回执共用同一份文本 */
export function renderRouteMenu(
  probes: RouteProbe[],
  target: { x: number; y: number; z: number },
  opts?: { startDist?: number; diag?: TargetDiag | null; head?: string },
): string {
  const head = [opts?.head ?? `探路到 (${target.x}, ${target.y}, ${target.z}):`,
    '以下仅为路径试算，未执行；步数是规划路点数，不是实际已走步数。是否移动以身体位置与原生终态为准。'];
  if (probes.some(p => p.capabilities && p.status === 'noPath')) {
    head.push('算不出路仅表示在所列能力下未找到路线；未确定具体受阻原因，不证明所有移动方式或显式改结构都不可行。');
  }
  const diagLine = diagText(probes.some((probe) => probe.status === 'complete') ? null : opts?.diag);
  if (diagLine) head.push(diagLine);
  // 已有目标格分诊结论时省略出发距离；超时不解释为距离过远或绕路。
  const near = diagLine || opts?.startDist === undefined ? null
    : `出发点离目标 ${Math.round(opts.startDist)} 格`;
  const lines = probes.map((p) => {
    const c = p.capabilities;
    const jumpText = c?.jumpMode === 'gap' ? '跑酷仅同高一格跨空' : `跑酷${c?.allowParkour ? '开启' : '关闭'}`;
    const fallText = c?.fall ? `原版未减伤估计累计摔伤预算 ${c.fall.damageBudget} 点，生命${c.fall.health ?? '未知'}，保留${c.fall.reserveHealth}点` : '';
    const capabilityText = c ? `（规划落差≤${c.maxDropDown}格${fallText ? '、' + fallText : ''}、${jumpText}、挖掘${c.canDig ? '开启' : '关闭'}、垫脚料${c.scaffoldCount}块）` : '';
    const label = `${PROBE_LABEL[p.profile]}${capabilityText}:`;
    switch (p.status) {
      case 'complete': {
        const bits = [`规划路点 ${p.steps} 个`];
        if (p.place > 0) bits.push(`预计垫 ${p.place} 块`);
        if (p.breaks > 0) bits.push(`预计挖 ${p.breaks} 块`);
        if (p.interact) bits.push(`预计交互 ${p.interact} 次（开门等）`);
        return label + bits.join(',');
      }
      case 'partial': return label + `只算出部分路径，规划末点离目标 ${fmtDist(p.endDist)} 格；尚未执行`;
      case 'timeout': return label + (near ? `限时内没算完(${near})` : '限时内没算完');
      // 三份试算同因全灭时,光说"算不出路"三遍会把她引向目标;起点锁死是另一回事
      case 'noPath': return label + (
        p.visited === undefined ? '算不出路'
          : p.visited <= 1 ? '算不出路:从我站的这一格一步都迈不出去'
            : `算不出路(从出发点铺开试了 ${p.visited} 个落脚点)`
      );
    }
  });
  return `${head.join('\n')}\n- ${lines.join('\n- ')}`;
}

/** 方位短语:目标相对我在哪个方向多远、高差几格 */
export function whereFromMe(bot: Bot, target: { x: number; y: number; z: number }): string {
  const me = bot.entity.position;
  const dir = bearing(target.x - me.x, target.z - me.z);
  const away = Math.round(Math.hypot(target.x - me.x, target.y - me.y, target.z - me.z));
  const dy = Math.round(target.y - me.y);
  const height = dy >= 2 ? `,比我高 ${dy} 格` : dy <= -2 ? `,比我低 ${-dy} 格` : '';
  return `${dir ? DIRECTION_ZH[dir] + '边' : '就在脚边'}约 ${away} 格${height}`;
}

/** Capability boundary, not a claim that the measured water cell is unreachable. */
export function underwaterRouteNote(bot: Bot, target: Cell,
  goal?: InstanceType<typeof goals.Goal>): string | null {
  if (goal instanceof goals.GoalNearXZ || target.y >= Math.floor(bot.entity.position.y)) return null;
  const feet = bot.blockAt(new Vec3(target.x, target.y, target.z));
  const head = bot.blockAt(new Vec3(target.x, target.y + 1, target.z));
  if (!feet || !head || !WATER_BLOCKS.has(feet.name) || !WATER_BLOCKS.has(head.name)) return null;
  return '目标需要下潜：从陆上起步的 goto 不规划水下下降路线，寻路失败不代表目标不可达；已经入水可用 swim 试算并核对水路和氧气，surface 可换气登岸';
}

/** Only report a visible solid obstruction in an opening of a bound plan.
 * A drawing neither proves enclosure nor grants permission to remove blocks. */
export function blockedBlueprintExit(bot: Bot, target: Cell, ctx: SkillContext): string | undefined {
  const desk = ctx.blueprints?.();
  if (!desk) return;
  const p = feetOf(bot);
  for (const key of desk.keys()) {
    const site = desk.get(key);
    if (!site?.anchor || !site.blueprint?.layers) continue;
    const [ax, ay, az] = site.anchor;
    const { size_xyz: [w,h,d] } = site.blueprint;
    const inside = (c: Cell) => c.x >= ax && c.x < ax+w && c.z >= az && c.z < az+d;
    if (!inside(p) || inside(target) || p.y < ay || p.y >= ay+h) continue;
    for (let y = p.y-ay; y >= p.y-ay-1; y--) {
      for (let x = p.x-ax-4; x <= p.x-ax+4; x++) for (let z = p.z-az-4; z <= p.z-az+4; z++) {
        if (!plannedEntry(site,x,y,z)) continue;
        for (const dy of [0,1]) {
          const cell = new Vec3(ax+x, ay+y+dy, az+z);
          const block = bot.blockAt(cell);
          if (block?.boundingBox !== 'block' || /_(?:door|trapdoor|fence_gate)$/.test(block.name)
            || !interactionBlockVisible(bot, cell)) continue;
          return `图纸预留开口 ${cellText(cell)} 可见 ${block.name} 占格。先查其他出口或可用的室外传送点，出屋后再续程。仅在有权改建时核对并疏通入口。`;
        }
      }
    }
  }
}

class StoppedBeforeArrival extends SkillBlocked {}

/**
 * 受阻回执附位置、目标高差和三种路线试算；行动选择留给 agent。
 * 目标格分诊结论优先呈现，A* 超时信息随后。
 */
export function withRouteScene(
  bot: Bot, ctx: SkillContext, err: unknown, target: { x: number; y: number; z: number },
  extra: string[] = [],
  /** 这一趟实际下达的目标;水平行军必须递进来,否则试算判的是另一个目标 */
  goal?: InstanceType<typeof goals.Goal>,
  goto?: { walkOnly?: boolean; posture?: MovementPosture },
  stationary = false,
): unknown {
  if (!(err instanceof SkillBlocked)) return err;
  const me = bot.entity.position;
  // 目标格分诊问的是"那一格站不站得进人",只对精确坐标目标成立。水平行军的 target.y
  // 是脚下高度凑出来的、根本不是目标的一部分,拿它去分诊会凭空造出「站不进人」。
  const probes = ctx.probeRoutes?.(target, goal);
  const waterNote = underwaterRouteNote(bot, target, goal);
  const diag = waterNote || (goal && !(goal instanceof goals.GoalBlock)) || probes?.some((probe) => probe.status === 'complete')
    ? null : ctx.probeTarget?.(target, goal instanceof goals.GoalBlock ? {exact:true} : undefined) ?? null;
  const scene = [
    ...extra,
    ...(waterNote && !extra.some(line => line.includes(waterNote)) ? [waterNote] : []),
    `我在 (${Math.round(me.x)}, ${Math.round(me.y)}, ${Math.round(me.z)}),目标在${whereFromMe(bot, target)}`,
  ];
  if (goto && (diag?.kind === 'noStand' || diag?.kind === 'occupied')) {
    scene.push('可用 observe 的 sites 核对近处候选格的脚下支撑与身体净空，另选落脚点或观测点。'
      + (goto.walkOnly ? '' : '若任务允许改变地形，可选已观察的近点作 at，用 tunnel 的 dryRun:true 只试算这段，再决定是否施工。'));
  }
  if (probes && probes.length > 0) {
    const startDist = goal instanceof goals.GoalNearXZ
      ? Math.hypot(me.x - target.x, me.z - target.z)
      : Math.hypot(me.x - target.x, me.y - target.y, me.z - target.z);
    const menu = renderRouteMenu(probes, target, { startDist, diag });
    // A final noPath can reuse the exact preflight. Keep one copy with the
    // target coordinates. Never elide a revised probe or a changed diagnosis.
    const prior = scene.some(line => line.startsWith(PRE_ROUTE_HEAD))
      ? scene.indexOf(renderRouteMenu(probes, target, {startDist, diag, head: PRE_ROUTE_HEAD})) : -1;
    if (prior >= 0) scene.splice(prior, 1);
    if (!err.message.includes(menu) && !err.scene.includes(menu)) scene.push(menu);
  }
  const lead = diagText(diag, goto && !goal ? target : undefined);
  const enclosed = !probes?.some((probe) => probe.status === 'complete') ? describeSelfEnclosure(bot) : null;
  // Directional exploration also resolves to goto. Annotate only the final
  // failed leg after all eligible route fallbacks have been exhausted.
  const exit = goto && err.source === 'local' && err.code === 'pathfinder-no-path'
    ? blockedBlueprintExit(bot, target, ctx) : undefined;
  const pocket=goto&&!ctx.escape?.active&&err.source==='local'&&
    (err instanceof StoppedBeforeArrival||err.code==='pathfinder-planning-stalled'||err.code==='pathfinder-no-path')
    ? pocketExit(bot,target) : null;
  if(stationary&&pocket)recordLocalStall(bot,target,Date.now(),true);
  const rise = goto && !waterNote && (diag?.kind === 'noSupport' || diag?.kind === 'noStand')
    ? ascentAlternative(bot,target) : undefined;
  const origin = stationary && goto && !ctx.escape?.active && !waterNote
    && err.source === 'local' && err.code === 'pathfinder-no-path'
    ? recordBlockedOrigin(bot, probes, goto.posture) : null;
  const parts = [exit, pocket, origin, rise, lead, enclosed, err.message].filter((s): s is string => Boolean(s));
  const message = parts.reduce((acc, part) => (acc.includes(part) ? acc : acc ? `${acc};${part}` : part), '');
  return new SkillBlocked(message, [...err.scene, ...scene], err.source, err.code ?? routeFailureCode(diag), err.decision);
}

/**
 * 这一趟里挖不动、被寻路器绕开的格子。退避本身是机械兜底(不重规划就打满物理刻),
 * 但「路上有一格挖不动」是关于世界的事实,受阻回执里必须看得见。
 */
export function digBackoffScene(ctx: SkillContext, since: number): string[] {
  const cells = ctx.digBackoffSince?.(since) ?? [];
  if (cells.length === 0) return [];
  return [`${cells.map(cellText).join('、')} 连续挖不动,绕开了`];
}

/** 这一条试算贵不贵——只决定回执里啰不啰嗦,不决定走不走 */
export function routeCostly(p: RouteProbe, startDist: number): boolean {
  if (p.status === 'complete') {
    return p.place > ROUTE_PLACE_LIMIT || p.breaks > ROUTE_BREAK_LIMIT;
  }
  // timeout 与 partial 一样带着"算到哪了":A* 到点返回的是目前最好的部分路。
  // 尽头已贴着目标 = 实质可达;推进足够 = 远目标只算得出前半段的长途常态
  if (p.endDist <= 2.5) return false;
  return startDist - p.endDist < ROUTE_PROGRESS_MIN;
}

/**
 * 出发前试算一次。
 *
 * 已知碰撞确认无落脚点或空间封闭，且没有完整路线时，拒绝该次执行。
 * **路贵不贵**是权衡,不拦:三种走法的数字附进回执,要不要换归 agent(她有 mc_stop)。
 * 旧版在这里设阈值代她判"这条路太贵不许走",每触发一次烧一整轮,还误杀过有完整路的目标。
 *
 * 返回值是要附进回执的试算文本;代价平常时为 null(不啰嗦)。
 */
export function routeNote(bot: Bot, ctx: SkillContext, target: { x: number; y: number; z: number },
  goal?: InstanceType<typeof goals.Goal>): string | null {
  const probes = ctx.probeRoutes?.(target, goal);
  const waterNote = underwaterRouteNote(bot, target, goal);
  if (!probes || probes.length === 0) return waterNote;
  const style = probes.find((p) => p.profile === 'style') ?? probes[0];
  const me = bot.entity.position;
  const startDist = goal instanceof goals.GoalNearXZ
    ? Math.hypot(me.x - target.x, me.z - target.z)
    : Math.hypot(me.x - target.x, me.y - target.y, me.z - target.z);
  // GoalBlock is an exact feet cell. It needs the same measured occupancy
  // diagnosis as a local coordinate, unlike a horizontal/near goal whose Y or
  // centre need not be standable. A complete route may still dig a valid landing.
  const diag = !waterNote && (!goal || goal instanceof goals.GoalBlock) && !probes.some((probe) => probe.status === 'complete')
    ? ctx.probeTarget?.(target, goal instanceof goals.GoalBlock ? {exact:true} : undefined) ?? null : null;
  if (diag && diag.kind !== 'open') {
    const enclosed = describeSelfEnclosure(bot);
    const menu = renderRouteMenu(probes, target, { startDist, diag });
    throw new SkillBlocked(enclosed ? `${enclosed}\n${menu}` : menu, [], 'local', routeFailureCode(diag));
  }
  if (!routeCostly(style, startDist)) return waterNote;
  return [waterNote, renderRouteMenu(probes, target, { startDist, diag, head: PRE_ROUTE_HEAD })].filter(Boolean).join('\n');
}

export interface PathSupportFailure {
  seq: number;
  generation: number;
  was: string;
  x: number;
  y: number;
  z: number;
  /** 重试前人眼离那一格已超出手长时的距离;三次发满的失败没有 */
  leftReach?: number;
  /** Three native attempts were made and the real block still matched the original read. */
  backedOff?: boolean;
}

export function pathSupportFailureOf(bot: Bot): PathSupportFailure | null {
  return (bot as unknown as { pathSupportFailure?: PathSupportFailure }).pathSupportFailure ?? null;
}

class PathSupportBlocked extends SkillBlocked {
  constructor(readonly support: PathSupportFailure) {
    super(
      support.leftReach !== undefined
        ? `走不过去:搭路支撑 (${support.x}, ${support.y}, ${support.z}) 还没放上,人已经离开它 `
          + `${support.leftReach} 格(超出手长);已取消这段路径`
        : `走不过去:搭路支撑 (${support.x}, ${support.y}, ${support.z}) 放了三次仍是${zhName(support.was)},`
          + '服务端未确认;已取消这段路径',
      [], support.leftReach === undefined ? 'server' : 'local',
    );
  }
}

/**
 * 谁下的这个寻路目标。
 *
 * `escape` = 反射的救命目标(登岸/逃岩浆/低血脱离),`task` = 执行器的技能,
 * `combat` = 战斗会话,`fall` = 深坠反射,`path-support` = 寻路器搭路支撑没被
 * 服务端确认时的自撤,`link` = 断线/停机这类连接层收尾。
 */
export type GoalOwnerKind = 'task' | 'combat' | 'escape' | 'fall' | 'path-support' | 'link';

/** 一次登记:这张目标是谁下的、为了什么、什么时候 */
export interface GoalOwnerRecord {
  goal: InstanceType<typeof goals.Goal>;
  kind: GoalOwnerKind;
  intent: string;
  at: number;
}

/**
 * 寻路目标按 bot 实例登记所有权；允许覆盖，但必须给出理由并记录 diag。
 * 重连更换实例后，旧实例的登记失效。
 */
export const goalOwners = new WeakMap<object, GoalOwnerRecord>();

/** 此刻真正挂在寻路器上的那张目标的登记;已经被换掉/撤掉的登记不算数 */
export function goalOwnerOf(bot: Bot | null | undefined): GoalOwnerRecord | null {
  if (!bot) return null;
  const rec = goalOwners.get(bot);
  if (!rec) return null;
  const live = bot.pathfinder?.goal ?? null;
  return live !== null && live === rec.goal ? rec : null;
}

/** 当前寻路目标归谁;没有目标(或没登记过)为 null。给探针与回执读 */
export function goalOwnerKind(bot: Bot | null | undefined): GoalOwnerKind | null {
  return goalOwnerOf(bot)?.kind ?? null;
}

/** 覆盖/撤销别人的目标时落一条事实。不拦,只记 */
export function noteGoalOverride(
  prev: GoalOwnerRecord, by: GoalOwnerKind, why: string, diag: MinecraftLog | undefined,
): void {
  diag?.write({
    lane: 'body', event: 'goal-owner-override',
    msg: `${by} 覆盖了 ${prev.kind} 的寻路目标(${prev.intent}):${why}`,
    data: {
      from: prev.kind, fromIntent: prev.intent, heldMs: Date.now() - prev.at,
      by, why,
    },
  });
}

/**
 * 下寻路目标的统一入口:登记 owner,顺带把"这一下抹掉了谁的目标"记成事实。
 *
 * `dynamic` 透传给 `pathfinder.setGoal(goal, dynamic)`(跟随类目标要它)。
 */
export function setOwnedGoal(
  bot: Bot | null | undefined,
  goal: InstanceType<typeof goals.Goal>,
  kind: GoalOwnerKind,
  intent: string,
  opts?: { dynamic?: boolean; diag?: MinecraftLog },
): void {
  if (!bot?.pathfinder) return;
  noteGoalOwner(bot, goal, kind, intent, opts?.diag);
  bot.pathfinder.setGoal(goal, opts?.dynamic);
}

/**
 * 只记账不下达。`pathfinder.goto()` 自己会 `setGoal`,那条路进不了 `setOwnedGoal`,
 * 而它恰恰是执行器技能的主路 —— 不在这里记一笔,"战斗/反射把技能的目标换走了"
 * 就仍然是账外的事。目标对象同一个,身份对得上。
 */
export function noteGoalOwner(
  bot: Bot,
  goal: InstanceType<typeof goals.Goal>,
  kind: GoalOwnerKind,
  intent: string,
  diag?: MinecraftLog,
): void {
  cancelControlInput(bot, `${kind} 接管身体：${intent}`);
  const prev = goalOwnerOf(bot);
  if (prev && prev.kind !== kind && prev.goal !== goal) {
    noteGoalOverride(prev, kind, `改下 ${intent}`, diag);
  }
  goalOwners.set(bot, { goal, kind, intent, at: Date.now() });
}

/**
 * 通过 `setGoal(null)` 同步撤销目标并清理控制键。
 * `pathfinder.stop()` 仅设置延迟处理的 `stopPathing`，会影响紧随其后的新目标。
 *
 * `by` 是撤销方,`why` 是理由 —— 撤的是别人登记的目标时两者一起落 diag(不禁止)。
 */
export function dropGoal(
  bot: Bot | null | undefined,
  by: GoalOwnerKind = 'task',
  why = '未说明',
  diag?: MinecraftLog,
): void {
  const prev = goalOwnerOf(bot);
  if (prev && prev.kind !== by) noteGoalOverride(prev, by, `撤销:${why}`, diag);
  // 连接到 spawn 之间 pathfinder 尚未注入。
  bot?.pathfinder?.setGoal(null);
  if (bot) goalOwners.delete(bot);
}

/** 给别的 World(战斗会话、寻路器搭路自撤)用的撤销口,与执行器内部同一本账 */
export function dropOwnedGoal(
  bot: Bot | null | undefined, by: GoalOwnerKind, why: string, diag?: MinecraftLog,
): void {
  dropGoal(bot, by, why, diag);
}

/**
 * 反射停机/死亡时把逃生目标那一笔从账上撤下来(下达一路走 `setOwnedGoal`)。
 * 只清账不动寻路器 —— 那时目标要么已经另有归属,要么各自的收尾已经撤过。
 * 别人名下的那一笔不许顺手抹掉:反射停机不代表战斗的目标也作废了。
 */
export function clearEscapeGoalOwner(bot: Bot): void {
  if (goalOwners.get(bot)?.kind === 'escape') goalOwners.delete(bot);
}

/** 反射自救各自的说法;只出现在所有权账与回报里 */
export function escapeIntent(kind: 'drown' | 'lava' | 'burn' | 'flee'): string {
  return kind === 'drown' ? '登岸' : kind === 'lava' ? '逃离岩浆' : kind === 'burn' ? '着火找水' : '低血脱离';
}

/** 松开右键等于发射的那几样:取消归它们自己的持有者(切槽,不放箭) */
export const RELEASE_FIRES = new Set(['bow', 'crossbow', 'trident']);

/** 此刻挂着的寻路目标是不是登记在案的那张逃生目标。 */
export function onEscapeGoal(bot: Bot): boolean {
  return goalOwnerOf(bot)?.kind === 'escape';
}

/**
 * 交还身体：撤目标、松全部控制键、停挖并结束不会在松手时发射的右键使用。
 * 当前目标由反射登记为逃生目标时，保留目标和方向键。
 */
export function releaseBody(
  bot: Bot | null | undefined,
  reason: string,
  diag?: MinecraftLog,
  /** 谁在交还身体。撤的是别人登记的目标时,这个名字和理由一起进 diag */
  by: GoalOwnerKind = 'task',
): void {
  if (!bot?.entity) return;
  cancelControlInput(bot, `交还身体：${reason}`);
  const escaping = onEscapeGoal(bot);
  if (!escaping) {
    dropGoal(bot, by, `交还身体(${reason})`, diag);
    // pathfinder 的 resetPath 已经清过一遍;这一下管的是它还没注入、或目标本来就是空的时候
    try { bot.clearControlStates(); } catch { /* 台架假 bot 没有这一面 */ }
  }
  try { bot.stopDigging(); } catch { /* 没在挖 */ }
  // 松右键只对"按着不放"的那几样成立(盾、吃东西、望远镜)。弓/弩/三叉戟的松手
  // 就是**发射** —— 撤单时误放一箭正是 ranged.ts 绕开 deactivateItem、改用切槽
  // 取消的原因,身体交还这一处不许把那件事又做回去。
  if ((bot as unknown as { usingHeldItem?: boolean }).usingHeldItem === true
    && !RELEASE_FIRES.has(bot.heldItem?.name ?? '')) {
    try { bot.deactivateItem(); } catch { /* 手上没有正在用的东西 */ }
  }
  if (escaping) {
    diag?.write({
      lane: 'body', event: 'release-body-kept-escape',
      msg: `交还身体(${reason}):当前挂的是反射的逃生目标,只收了挖掘与按着的右键,目标与方向键留给它`,
      data: { reason },
    });
  }
}

/**
 * 寻路完成必须同时满足 deadline、中止状态与目标位置校验。
 * `pathfinder.goto()` 在空路径时可能 resolve，因此返回后仍需用 `goal.isEnd` 验证。
 * watchdog 仅在本次 goto 存续期间有效，不能撤销后续任务的目标。
 */
/**
 * 钉在原地跳闸时抛的内部标记:外层据它决定"解卡再来一遍"还是照实受阻。
 * 不出 World —— 两次都钉住时它会被换成 `stallBlocked` 的受阻句。
 */
export class Wedged extends Error {
  constructor(readonly stall: Stall) { super('钉在原地'); }
}

/**
 * 寻路卡住时只在已核实的干燥平地短程后退和侧移，不盲跳到崖边或未知地形。
 * 必须先撤寻路目标，避免寻路器逐 tick 覆盖控制键。
 */
export async function unwedgeBody(bot: Bot, ctx: BodyInputContext): Promise<number> {
  const support = floatingBoatUnderfoot(bot);
  if (support) return stepOffFloatingBoat(bot, ctx, support);
  bot.clearControlStates();
  const before = bot.entity.position.clone();
  let attempted = false;
  const baseMoves = [
    {key:'back',forward:-1,left:0,ms:400}, {key:'left',forward:0,left:1,ms:300},
    {key:'right',forward:0,left:-1,ms:300}, {key:'forward',forward:1,left:0,ms:300},
  ] as const;
  const boat = groundedBoatHulls(bot, before, 2).find(candidate => overlapsBoatHull(candidate, before));
  const moveVector = (move: typeof baseMoves[number], yaw: number): { dx: number; dz: number } => ({
    dx: -Math.sin(yaw) * move.forward - Math.cos(yaw) * move.left,
    dz: -Math.cos(yaw) * move.forward + Math.sin(yaw) * move.left,
  });
  const moves = boat && Number.isFinite(bot.entity.yaw)
    ? [...baseMoves].sort((a, b) => {
        const ax = before.x - boat.position.x;
        const az = before.z - boat.position.z;
        const va = moveVector(a, bot.entity.yaw);
        const vb = moveVector(b, bot.entity.yaw);
        return (vb.dx * ax + vb.dz * az) - (va.dx * ax + va.dz * az);
      })
    : [...baseMoves];
  const safe = (move: typeof baseMoves[number]): boolean => {
    const p = bot.entity.position, yaw = bot.entity.yaw;
    if (!Number.isFinite(yaw)) return false;
    const { dx, dz } = moveVector(move, yaw);
    const destination = p.offset(dx * 0.5, 0, dz * 0.5);
    if (!boat) return corridorSafe(bot, p, destination, { fractionalFooting: true });
    const entity = bot.entities[boat.entity.id];
    if (entity !== boat.entity || entity.isValid === false || entity.position.distanceTo(boat.position) > 0.02) return false;
    const outward = (p.x - boat.position.x) * dx + (p.z - boat.position.z) * dz;
    if (outward < -1e-6) return false;
    const perched = Math.abs(p.y - (boat.position.y + boat.height)) <= 0.08;
    return corridorSafe(bot, p, destination, { fractionalFooting: true, landingY: perched ? boat.floorY : undefined });
  };
  const rejected: string[] = [], pressed:string[] = [];
  let yawPressed = 0;
  const walkToTarget = async (label: string, target: Vec3, ms: number): Promise<void> => {
    if (typeof bot.lookAt !== 'function') return;
    attempted = true;
    pressed.push(label);
    await bot.lookAt(target.offset(0, 1.5, 0));
    bot.setControlState('sneak', true);
    bot.setControlState('forward', true);
    try {
      for (let elapsed = 0; elapsed < ms; elapsed += 50) {
        checkAbort(ctx);
        const cur = bot.entity.position;
        if (Math.hypot(cur.x - target.x, cur.z - target.z) <= 0.08
          || cur.distanceTo(before) >= UNWEDGE_MOVED) break;
        if (!microStepSafe(bot, cur, target)) break;
        await sleep(50);
      }
    } finally {
      bot.setControlState('forward', false);
      bot.setControlState('sneak', false);
    }
  };
  try {
    for (const move of moves) {
      const {key:direction,ms}=move;
      if (bot.entity.position.distanceTo(before)>=UNWEDGE_MOVED) break;
      checkAbort(ctx);
      if (!safe(move)) {
        rejected.push(direction);
        ctx.diag?.write({ lane: 'path', event: 'goto-unwedge-unsafe', taskId: ctx.taskId,
          msg: `解卡方向 ${direction} 未核实到连续干燥支撑与净空，未发移动按键` });
        continue;
      }
      attempted = true;
      pressed.push(direction);
      yawPressed += 1;
      if (!boat) bot.setControlState('sneak', true);
      bot.setControlState(direction, true);
      try {
        for (let elapsed = 0; elapsed < ms; elapsed += 50) {
          checkAbort(ctx);
          if (bot.entity.position.distanceTo(before) >= UNWEDGE_MOVED || !safe(move)) break;
          await sleep(50);
        }
      } finally {
        bot.setControlState(direction, false);
        if (!boat) bot.setControlState('sneak', false);
      }
    }
    if (!boat && bot.entity.position.distanceTo(before) < UNWEDGE_MOVED) {
      const p = bot.entity.position;
      const center = new Vec3(Math.floor(p.x) + 0.5, p.y, Math.floor(p.z) + 0.5);
      if (Math.hypot(center.x - p.x, center.z - p.z) >= 0.14 && microStepSafe(bot, p, center)) {
        await walkToTarget('recenter', center, 450);
      }
    }
    if (!boat && yawPressed === 0 && bot.entity.position.distanceTo(before) < UNWEDGE_MOVED) {
      const dirs: ReadonlyArray<readonly [string, number, number]> = [
        ['+x', 1, 0], ['-x', -1, 0], ['+z', 0, 1], ['-z', 0, -1],
        ['+x+z', Math.SQRT1_2, Math.SQRT1_2], ['+x-z', Math.SQRT1_2, -Math.SQRT1_2],
        ['-x+z', -Math.SQRT1_2, Math.SQRT1_2], ['-x-z', -Math.SQRT1_2, -Math.SQRT1_2],
      ];
      for (const [label, dx, dz] of dirs) {
        if (bot.entity.position.distanceTo(before) >= UNWEDGE_MOVED) break;
        checkAbort(ctx);
        const cur = bot.entity.position;
        const dest = cur.offset(dx * 0.5, 0, dz * 0.5);
        if (!microStepSafe(bot, cur, dest)) continue;
        await walkToTarget(label, dest, 400);
      }
    }
  } finally {
    bot.clearControlStates();
  }
  checkAbort(ctx);
  if (attempted) await sleep(200);
  checkAbort(ctx);
  const after = bot.entity.position;
  const moved = Math.hypot(after.x - before.x, after.y - before.y, after.z - before.z);
  ctx.diag?.write({
    lane: 'path', event: 'goto-unwedge', taskId: ctx.taskId,
    msg: `钉在原地,核对平地支撑后短距解卡:挪了 ${moved.toFixed(2)} 格`,
    data: {
      moved: Number(moved.toFixed(3)), rejected, pressed, escapingBoat: boat !== undefined,
      from: { x: Number(before.x.toFixed(3)), y: Number(before.y.toFixed(3)), z: Number(before.z.toFixed(3)) },
      to: { x: Number(after.x.toFixed(3)), y: Number(after.y.toFixed(3)), z: Number(after.z.toFixed(3)) },
    },
  });
  return moved;
}

/** 钉在丛林树冠/藤蔓丛中时允许安全清开的纯自然轻遮挡（绝不挖脚下支撑格或玩家建筑）。 */
const SOFT_UNWEDGE_FOLIAGE_RE = /^(?:vine|weeping_vines|twisting_vines|cave_vines|cave_vines_plant|cobweb|sweet_berry_bush|bamboo|short_grass|tall_grass|fern|large_fern|azalea|flowering_azalea)$|_leaves$/u;

export async function clearBlockingFoliageForUnwedge(bot: Bot, ctx: SkillContext): Promise<number> {
  if (typeof bot.blockAt !== 'function' || typeof bot.dig !== 'function' || typeof bot.canDigBlock !== 'function') {
    return 0;
  }
  const p = bot.entity?.position;
  if (!p) return 0;
  const fx = Math.floor(p.x), fy = Math.floor(p.y), fz = Math.floor(p.z);
  const offsets: ReadonlyArray<readonly [number, number, number]> = [
    [0, 0, 0], [0, 1, 0],
    [1, 1, 0], [-1, 1, 0], [0, 1, 1], [0, 1, -1],
    [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1],
  ];
  const dim = dimensionOf(bot);
  const cleared: string[] = [];
  for (const [dx, dy, dz] of offsets) {
    if (cleared.length >= 2) break;
    checkAbort(ctx);
    const cell = new Vec3(fx + dx, fy + dy, fz + dz);
    const block = bot.blockAt(cell);
    if (!block || !SOFT_UNWEDGE_FOLIAGE_RE.test(block.name)) continue;
    if (breakPermissionNote(bot, block) !== null) continue;
    if (ctx.works?.has(dim, cell.x, cell.y, cell.z)) continue;
    if (!bot.canDigBlock(block)) continue;
    try {
      await digBlock(bot, block, ctx);
      cleared.push(`${block.name}@(${cell.x},${cell.y},${cell.z})`);
    } catch (err) {
      if (err instanceof Aborted) throw err;
    }
  }
  if (cleared.length > 0) {
    ctx.diag?.write({
      lane: 'path', event: 'goto-unwedge-foliage', taskId: ctx.taskId,
      msg: `原地受阻于自然枝叶/藤蔓，已安全清开 ${cleared.length} 格：${cleared.join('、')}`,
      data: { cleared },
    });
  }
  return cleared.length;
}

/** 解卡挪不到这么多 = 身体是冻着的,同一个目标再等一轮静止档是白等 */
export const UNWEDGE_MOVED = 0.2;

/** Verify a short flat movement using the real 0.6x1.8 collision sweep without
 * requiring corridorSafe's 0.5m minimum or extra +0.35m overshoot. */
export function microStepSafe(
  bot: Pick<Bot, 'entity' | 'blockAt'>,
  from: { x: number; y: number; z: number },
  to: { x: number; y: number; z: number },
): boolean {
  if (!bot.entity?.onGround || typeof bot.blockAt !== 'function') return false;
  if (Math.abs(to.y - from.y) > 0.01) return false;
  const length = Math.hypot(to.x - from.x, to.z - from.z);
  if (length < 0.01 || length > 1.8) return false;
  type Cell3 = [number, number, number];
  type Sample = ReturnType<Parameters<typeof spatialBody>[0]>;
  const cache = new Map<string, Sample>(), unsafe: Cell3[] = [];
  const read = (cell: Cell3): Sample => {
    const key = cell.join(',');
    const seen = cache.get(key); if (seen) return seen;
    const block = bot.blockAt(new Vec3(...cell), false);
    const props = block?.getProperties?.() ?? null;
    if (block && (UNSAFE_LANDING.has(block.name) || block.isWaterlogged
      || props?.waterlogged === true || props?.waterlogged === 'true')) unsafe.push(cell);
    const sample: Sample = block ? { material: {
      name: block.name, properties: props,
      collision: block.shapes?.map(shape => [...shape] as [number, number, number, number, number, number]) ?? null,
      liquid: WATER_BLOCKS.has(block.name),
    } } : { unknown: 'unloaded' };
    cache.set(key, sample);
    return sample;
  };
  const steps = Math.max(4, Math.ceil(length * 6));
  let previous: Cell3 = [from.x, from.y, from.z];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const x = from.x + (to.x - from.x) * t;
    const z = from.z + (to.z - from.z) * t;
    const body = spatialBody(read, previous, [x, from.y, z]);
    if (body.unknown || body.collision || body.water || body.hazard || !body.supported) return false;
    if (unsafe.some(cell => cell[0] < Math.max(previous[0], x) + 0.3 && cell[0] + 1 > Math.min(previous[0], x) - 0.3
      && cell[1] < from.y + 1.8 && cell[1] + 1 > from.y - 0.05
      && cell[2] < Math.max(previous[2], z) + 0.3 && cell[2] + 1 > Math.min(previous[2], z) - 0.3)) return false;
    previous = [x, from.y, z];
  }
  return true;
}

/** 贴着实体墙、拐角或头顶低矮悬挑边缘起步时，先回到当前落脚格中心，避免首个节点碰撞或寻路物理死锁。 */
export function wallEdgeRecenterTarget(bot: Pick<Bot, 'entity' | 'blockAt'>): Vec3 | null {
  const p = bot.entity?.position;
  if (!p) return null;
  const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
  const below = bot.blockAt(new Vec3(x, y - 1, z));
  if (below?.boundingBox !== 'block' || below.isWaterlogged
    || WATER_BLOCKS.has(below.name) || UNSAFE_LANDING.has(below.name)) return null;
  const fx = p.x - x, fz = p.z - z;
  if (Math.hypot(0.5 - fx, 0.5 - fz) <= 0.12) return null;
  const solidAt = (dx: number, dy: number, dz: number): boolean =>
    bot.blockAt(new Vec3(x + dx, y + dy, z + dz))?.boundingBox === 'block';
  const overheadSolid = solidAt(0, 2, 0);
  const sideBlocked = (dx: number, dz: number): boolean =>
    (!overheadSolid && solidAt(dx, 2, dz))
    || [-1, 0, 1].some(o => [0, 1].some(dy => solidAt(dx === 0 ? o : dx, dy, dz === 0 ? o : dz)));
  const nearWall = (fx < 0.34 && sideBlocked(-1, 0))
    || (fx > 0.66 && sideBlocked(1, 0))
    || (fz < 0.34 && sideBlocked(0, -1))
    || (fz > 0.66 && sideBlocked(0, 1));
  return nearWall ? new Vec3(x + 0.5, p.y, z + 0.5) : null;
}

async function recenterBeforePath(bot: Bot, ctx: SkillContext): Promise<void> {
  if (typeof bot.blockAt !== 'function' || typeof bot.lookAt !== 'function'
    || typeof bot.setControlState !== 'function') return;
  const target = wallEdgeRecenterTarget(bot);
  if (!target) return;
  const before = bot.entity.position.clone();
  if (!microStepSafe(bot, before, target)) return;
  await bot.lookAt(target.offset(0, 1.5, 0));
  const usedSneak = activeMovementPosture(bot) === 'sneak';
  try {
    if (usedSneak) bot.setControlState('sneak', true);
    bot.setControlState('forward', true);
    const until = Date.now() + 800;
    while (Date.now() < until && Math.hypot(bot.entity.position.x - target.x,
      bot.entity.position.z - target.z) > 0.1) {
      checkAbort(ctx);
      if (!microStepSafe(bot, bot.entity.position, target)) break;
      await sleep(50);
    }
  } finally {
    bot.setControlState('forward', false);
    if (usedSneak && activeMovementPosture(bot) !== 'sneak') bot.setControlState('sneak', false);
  }
  const moved = Math.hypot(bot.entity.position.x - before.x, bot.entity.position.z - before.z);
  if (moved > 0.05) ctx.diag?.write({ lane: 'path', event: 'recenter', taskId: ctx.taskId,
    msg: `贴墙/拐角起步先回格心,挪了 ${moved.toFixed(2)} 格`,
    data: { from: { x: before.x, z: before.z }, to: { x: bot.entity.position.x, z: bot.entity.position.z } } });
}

interface LocalStallEntry {
  failures: number;
  lastAt: number;
  worldKey: string;
  revision: number;
  cell: Cell;
  terrainDigest: string;
  triedDirs: Set<string>;
  pocketOnly?: boolean;
}
const LOCAL_STALL_TTL_MS = 60_000;
const localStalls = new WeakMap<Bot, Map<string, LocalStallEntry>>();

function headingOctant(from: { x: number; z: number }, target: { x: number; z: number }): string {
  const dx = target.x - from.x, dz = target.z - from.z;
  if (Math.hypot(dx, dz) < 0.5) return 'here';
  return String(((Math.round(Math.atan2(dz, dx) / (Math.PI / 4)) % 8) + 8) % 8);
}

function localStallTerrainDigest(bot: Bot, cell: Cell): string {
  if (typeof bot.blockAt !== 'function') return '';
  const parts: string[] = [];
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 2; dy++) {
      for (let dz = -1; dz <= 1; dz++) {
        const b = bot.blockAt(new Vec3(cell.x + dx, cell.y + dy, cell.z + dz), false);
        parts.push(b ? `${b.name}:${b.stateId ?? b.boundingBox ?? ''}` : '?');
      }
    }
  }
  return parts.join('|');
}

// A* can exhaust its open set before leaving the start node. Changing a
// distant goal cannot add neighbors. Do not use a directional stall or a
// timeout as proof of this condition, and never count a refused submission.
interface BlockedOrigin {
  key: string;
  at: number;
  position: Vec3;
  repeated: boolean;
}
const blockedOrigins = new WeakMap<Bot, BlockedOrigin>();
const BLOCKED_ORIGIN_MS = 20_000;
const ORIGIN_RECOVERY = '先检查脚下支撑和身侧开口，向可达空地短移 1–3 格；仍出不去就查当前服允许的脱困或返程方式，脱困后续原目标。';

function originKey(bot: Bot, posture?: MovementPosture): string | null {
  const epoch = nativeWorldEpoch(bot);
  if (!epoch || typeof bot.inventory?.items !== 'function' || !bot.entity.onGround
    || bot.entity.vehicle || (bot as Bot & {vehicle?:unknown}).vehicle
    || flightState(bot).flying || bodyInWater(bot)) return null;
  const p = bot.entity.position.floored();
  const terrain = localStallTerrainDigest(bot, p);
  if (!terrain || terrain.includes('?')) return null;
  return JSON.stringify([epoch, p.x, p.y, p.z, terrain, sneakDeparture(bot, posture),
    bot.health, bot.food, bot.heldItem?.type, bot.inventory.items().map(i => [i.type, i.count])]);
}

function matchesOrigin(bot: Bot, entry: BlockedOrigin, key: string | null, now: number): boolean {
  return key === entry.key && now >= entry.at && now - entry.at < BLOCKED_ORIGIN_MS
    && bot.entity.position.distanceTo(entry.position) < .35;
}

function recordBlockedOrigin(bot: Bot, probes: RouteProbe[] | null | undefined, posture?: MovementPosture): string | null {
  if (!probes || probes.length !== 3 || new Set(probes.map(p => p.profile)).size !== 3
    || !probes.every(p => p.status === 'noPath' && p.visited === 1 && p.steps === 0)) {
    blockedOrigins.delete(bot);
    return null;
  }
  const key = originKey(bot, posture);
  if (!key) { blockedOrigins.delete(bot); return null; }
  const previous = blockedOrigins.get(bot);
  const at = Date.now();
  const repeated = !!previous && matchesOrigin(bot, previous, key, at);
  blockedOrigins.set(bot, {key, at, position:bot.entity.position.clone(), repeated});
  return '三种走法均只展开起点，尚不能判断远处终点是否可达。' + ORIGIN_RECOVERY;
}

export function repeatedBlockedOrigin(bot: Bot, target: {x:number;z:number}, now = Date.now(),
  posture?: MovementPosture): string | null {
  const entry = blockedOrigins.get(bot);
  if (!entry) return null;
  if (!matchesOrigin(bot, entry, originKey(bot, posture), now)) {
    blockedOrigins.delete(bot);
    return null;
  }
  const p = bot.entity.position;
  if (!entry.repeated || Math.hypot(target.x-p.x, target.z-p.z) <= 4) return null;
  return '连续两次在起点没有可走的第一步，暂缓换远处坐标重试。' + ORIGIN_RECOVERY;
}

function stallKey(bot: Bot, target: { x: number; z: number }, posture?: MovementPosture): {
  key: string; worldKey: string; revision: number; cell: Cell;
} {
  const id = readWorldIdentity(bot);
  const p = bot.entity.position;
  const cell = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) };
  const worldKey = id.key ?? 'unknown';
  const revision = id.revision;
  return {
    key: `${worldKey}|${revision}|${cell.x},${cell.y},${cell.z}|${headingOctant(p, target)}|${sneakDeparture(bot, posture)}`,
    worldKey, revision, cell,
  };
}

function pruneLocalStalls(bot: Bot, now: number): Map<string, LocalStallEntry> {
  let map = localStalls.get(bot);
  if (!map) { map = new Map(); localStalls.set(bot, map); }
  const id = readWorldIdentity(bot);
  const p = bot.entity?.position;
  for (const [k, entry] of map) {
    const movedAway = p && Math.hypot(p.x - (entry.cell.x + 0.5), p.y - entry.cell.y, p.z - (entry.cell.z + 0.5)) >= 1.5;
    const terrainChanged = Boolean(entry.terrainDigest) && localStallTerrainDigest(bot, entry.cell) !== entry.terrainDigest;
    if (now - entry.lastAt > LOCAL_STALL_TTL_MS
      || entry.worldKey !== (id.key ?? 'unknown')
      || entry.revision !== id.revision
      || movedAway
      || terrainChanged) map.delete(k);
  }
  return map;
}

/** A single level exit with three solid sides is a retreat point, not
 * evidence of access to the target inside the building. Never issue input. */
export function pocketExit(bot:Bot,target:{x:number;y?:number;z:number}):string|null {
  const p=bot.entity?.position;
  if(!p||!bot.entity.onGround||(bot as Bot & {vehicle?:unknown}).vehicle||bot.entity.vehicle||typeof bot.blockAt!=='function'
      ||Math.abs(p.y-Math.round(p.y))>.01||bodyInWater(bot))return null;
  const x=Math.floor(p.x), y=Math.round(p.y), z=Math.floor(p.z);
  const distance=Math.hypot(x-target.x,z-target.z);
  if(distance<2||distance>6||target.y!==undefined&&Math.abs(target.y-y)>2)return null;
  let out:Vec3|undefined;
  for(const [dx,dz] of [[-1,0],[0,1],[0,-1],[1,0]] as const){
    const f=new Vec3(x+dx,y,z+dz);
    const low=bot.blockAt(f,false),high=bot.blockAt(f.offset(0,1,0),false);
    if(!low||!high||isExitDoorLike(low.name)||isExitDoorLike(high.name))return null;
    if(low.boundingBox==='block'&&high.boundingBox==='block') {
      if(!observedBlock(bot,f)||!observedBlock(bot,f.offset(0,1,0)))return null;
      continue;
    }
    if(out||dx*(target.x-x)+dz*(target.z-z)>0)return null;
    out=f;
  }
  if(!out||!dryLanding(bot,out)||!microStepSafe(bot,p,out.offset(.5,0,.5))
      ||!observedBlock(bot,out.offset(0,-1,0)))return null;
  return '三面受挡，先退到可见干地 at:['+[out.x,out.y,out.z].join(',')+']，绕外侧找入口。目标格不等于入口。';
}

export function localStallFailureCount(bot: Bot, target: { x: number; z: number }, now = Date.now(), posture?: MovementPosture): number {
  const map = pruneLocalStalls(bot, now);
  const entry=map.get(stallKey(bot,target,posture).key);
  return !entry||entry.pocketOnly&&!pocketExit(bot,target) ? 0 : entry.failures;
}

export function recordLocalStall(bot: Bot, target: { x: number; z: number }, now = Date.now(), pocketOnly=false): number {
  const map = pruneLocalStalls(bot, now);
  const info = stallKey(bot, target);
  const existing = map.get(info.key);
  if (existing) {
    // Never use a planning-only hit to gate longer trips in the same octant.
    if(existing.pocketOnly&&!pocketOnly)existing.failures=0;
    if(!existing.pocketOnly&&pocketOnly)return existing.failures;
    existing.failures += 1;
    existing.pocketOnly=pocketOnly;
    existing.lastAt = now;
    return existing.failures;
  }
  map.set(info.key, {
    failures: 1, lastAt: now, worldKey: info.worldKey, revision: info.revision, pocketOnly,
    cell: info.cell, terrainDigest: localStallTerrainDigest(bot, info.cell), triedDirs: new Set(),
  });
  return 1;
}

// A new task ID or a sidestep must not erase the first physical failure.
// Keep this separate from the per-task retry budget and from admission for
// short, intentional moves out of the area.
interface SilentStart {
  sneaking:boolean;
  at:number; origin:Cell; target:Cell; waypoint:Cell; terrain:string;
  key:string|null; revision:number;
}
const silentStarts=new WeakMap<Bot,SilentStart[]>();
function matchingStarts(bot:Bot,target:Cell,now:number,posture?:MovementPosture){
  const all=silentStarts.get(bot);
  if(!all?.length)return [];
  const id=readWorldIdentity(bot), pos=bot.entity.position;
  const current=all.filter(s=>s.key===id.key&&s.revision===id.revision&&now>=s.at&&now-s.at<35_000
    &&Math.hypot(pos.x-s.origin.x-0.5,pos.y-s.origin.y,pos.z-s.origin.z-0.5)<=3
    &&s.terrain===localStallTerrainDigest(bot,s.origin));
  if(current.length!==all.length)silentStarts.set(bot,current);
  const sneaking = sneakDeparture(bot, posture);
  return current.filter(s=>s.sneaking===sneaking&&target.x===s.target.x&&target.y===s.target.y&&target.z===s.target.z);
}
export function repeatedSilentStart(bot:Bot,target:{x:number;y?:number;z:number},now=Date.now(),posture?:MovementPosture){
  if(!silentStarts.has(bot))return false;
  const p=bot.entity.position;
  if(target.y===undefined||!bot.entity.onGround||Math.hypot(target.x-p.x,target.z-p.z)<6||bodyInWater(bot))return false;
  return matchingStarts(bot,{...target,y:target.y},now,posture).length>=2;
}
function silentWaypoint(bot:Bot,goal:InstanceType<typeof goals.Goal>,path:unknown[]|undefined,ctx:SkillContext){
  if(!path?.length||ctx.escape?.active||ctx.bodyState?.()?.environmentOwnerKind||!bot.entity.onGround
    ||(bot as Bot & {vehicle?:unknown}).vehicle||bot.entity.vehicle||bodyInWater(bot)
    ||bot.pathfinder.goal!==goal||goalOwnerOf(bot)?.goal!==goal||goalOwnerKind(bot)!=='task')return;
  const target=goalCell(goal),origin=feetOf(bot);
  if(!target||Math.hypot(target.x-origin.x,target.z-origin.z)<6)return;
  // Mineflayer shifts the live array as nodes are passed. Never guess a
  // direction from the distant goal or mark a dig/place action as bad footing.
  const n=path[0] as (Cell & {toBreak?:unknown[];toPlace?:unknown[]})|undefined;
  if(!n||n.toBreak?.length||n.toPlace?.length||![n.x,n.y,n.z].every(Number.isFinite))return;
  const waypoint={x:Math.floor(n.x),y:Math.floor(n.y),z:Math.floor(n.z)};
  if(Math.max(Math.abs(waypoint.x-origin.x),Math.abs(waypoint.z-origin.z))!==1
    ||Math.abs(waypoint.y-origin.y)>1)return;
  return {origin,target,waypoint};
}
/** Horizontal goals do not price altitude. Credit a physical, higher
 * landing, never bobbing, jumping in place, flying, or open water. */
export function bankRise(bot:Bot,wetY:number,start:{x:number;y:number;z:number}) {
  const p=bot.entity.position;
  if (!Number.isFinite(wetY) || Math.floor(p.y)<Math.max(wetY+2,Math.floor(start.y)+1)
    || Math.hypot(p.x-start.x,p.z-start.z)<2 || flightState(bot).flying) return false;
  const landing = new Vec3(p.x,p.y,p.z).floored();
  if (!dryLanding(bot,landing)) return false;
  if (bot.entity.onGround && p.y-landing.y<.08) return 'grounded';
  // A physics tick can place feet right over the ledge but the ground
  // bit arrives on the next tick. This alone earns no progress credit.
  return !bot.entity.onGround && bot.entity.velocity?.y<0 && p.y-landing.y<.55 ? 'landing' : false;
}

/** Do not bounce off a confirmed exit straight back into the same current.
 * Also recognize a dry start immediately on a spillway: shallow flowing
 * water fed by an adjacent falling column. Still water stays neutral.
 * Only a cost on the current walk. A mandatory crossing remains possible. */
export function preferDryDeparture(bot:Bot,goal:InstanceType<typeof goals.Goal>,ctx:SkillContext) {
  const p=ctx.justLeftWaterAt, movements=bot.pathfinder.movements;
  if ((!p && !(goal instanceof goals.GoalNearXZ)) || ctx.escape?.active ||
      !Array.isArray(movements?.exclusionAreasStep) || !bot.entity.onGround || typeof bot.blockAt!=='function' || bodyInWater(bot)) return;
  const feet=bot.entity.position;
  const wet=(at:Vec3)=>WATER_BLOCKS.has(bot.blockAt(at,false)?.name??'');
  const cells:Vec3[]=[];
  const around=[[0,-1],[0,1],[-1,0],[1,0]] as const;
  const rising=(cell:Vec3)=>{
    const above:Vec3[]=[];
    for (const [dx,dz] of around) {
      const n=cell.offset(dx,0,dz);
      if(wet(n)&&wet(n.offset(0,1,0)))above.push(n);
    }
    return above;
  };
  if (p && [p.x,p.y,p.z].every(Number.isFinite)) {
    const cell=new Vec3(p.x,p.y,p.z).floored();
    if (feet.distanceTo(cell.offset(.5,0,.5))<=7 && wet(cell))cells.push(cell,...rising(cell));
  }
  if (goal instanceof goals.GoalNearXZ) {
    // Follow a short, strictly uphill chain through shallow flow only.
    // A flat canal is not evidence of a cascade. Use a bounded sampling
    // radius, even if there is a stream crossing the entire chunk.
    const seen=new Map<string,number>();
    const upstream=(at:Vec3,max:number,left:number)=>{
      for (const [dx,dz] of around) {
        const n=at.offset(dx,0,dz);
        if ((seen.get(n.toString())??0)>=left)continue;
        const b=bot.blockAt(n,false);
        if(b?.name!=='water'&&b?.name!=='flowing_water')continue;
        const level=Number((b.getProperties?.() as Record<string, unknown>)?.level??b.metadata);
        if (!(level>0 && level<max))continue;
        seen.set(n.toString(),left);
        const deep=rising(n);
        if(deep.length)cells.push(n,...deep);
        else if (left>1)upstream(n,level,left-1);
      }
    };
    upstream(feet.floored(),8,3);
  }
  if(!cells.length)return;
  const list=movements.exclusionAreasStep;
  const cost=(block:{position?:{x:number;y:number;z:number}})=>{
    const at=block?.position;
    return at&&cells.some(c=>at.x===c.x&&at.y===c.y&&at.z===c.z)
      &&bot.pathfinder.goal===goal&&goalOwnerKind(bot)==='task'&&!ctx.escape?.active?16:0;
  };
  list.push(cost);
  return ()=>{
    const index=list.indexOf(cost);
    if(index>=0)list.splice(index,1);
  };
}

function penalizeSilentStarts(bot:Bot,goal:InstanceType<typeof goals.Goal>,ctx:SkillContext){
  const movements=bot.pathfinder.movements, target=goalCell(goal);
  if(!target||!movements||!noDigLeases.has(movements)||ctx.escape?.active||!silentStarts.has(bot)
    ||!bot.entity.onGround||bodyInWater(bot)||ctx.bodyState?.()?.environmentOwnerKind)return;
  const steps=matchingStarts(bot,target,Date.now()).map(s=>s.waypoint);
  if(!steps.length||!Array.isArray(movements.exclusionAreasStep))return;
  // A cost, not a ban. If the sole route uses this step it stays available.
  const cost=(block:{position?:{x:number;y:number;z:number}})=>{
    const p=block?.position;
    return p&&steps.some(s=>s.x===p.x&&s.z===p.z&&Math.abs(s.y-p.y)<=1)
      &&bot.pathfinder.goal===goal&&goalOwnerKind(bot)==='task'?16:0;
  };
  ctx.diag?.write({lane:'path',event:'goto-replan-departure',taskId:ctx.taskId,
    msg:'原起步格未产生按键，优先绕行其他步行出口',data:{target,steps}});
  movements.exclusionAreasStep.push(cost);
  return ()=>{
    const list=movements.exclusionAreasStep,index=list.indexOf(cost);
    if(index>=0)list.splice(index,1);
  };
}

/** Attempt one verified safe adjacent dry staging step (preferring lateral
 * directions perpendicular to target) to escape a stalled departure cell. */
export async function tryAlternateEntryStaging(
  bot: Bot, target: { x: number; z: number }, ctx: SkillContext, now = Date.now(),
  usable?: (feet: Vec3) => boolean,
): Promise<boolean> {
  if (!bot.entity?.onGround || typeof bot.blockAt !== 'function'
    || typeof bot.lookAt !== 'function' || typeof bot.setControlState !== 'function') return false;
  const map = pruneLocalStalls(bot, now);
  const info = stallKey(bot, target);
  const entry = map.get(info.key);
  const p = bot.entity.position.clone();
  const tx = target.x - p.x, tz = target.z - p.z;
  const tLen = Math.hypot(tx, tz) || 1;
  const ux = tx / tLen, uz = tz / tLen;
  const offsets: ReadonlyArray<readonly [number, number]> = [
    [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1],
  ];
  const ranked = offsets
    .map(([dx, dz]) => {
      const len = Math.hypot(dx, dz);
      const dot = Math.abs((dx / len) * ux + (dz / len) * uz);
      const fwd = (dx / len) * ux + (dz / len) * uz;
      return { dx, dz, label: `${dx},${dz}`, score: dot + (fwd > 0.5 ? 0.4 : 0) };
    })
    .filter(c => !entry?.triedDirs.has(c.label))
    .sort((a, b) => a.score - b.score);
  const deadline=Date.now()+1_600;
  const beforeWorld=readWorldIdentity(bot);
  for (const cand of ranked) {
    checkAbort(ctx);
    if(Date.now()>=deadline||readWorldIdentity(bot).revision!==beforeWorld.revision)return false;
    const cur = bot.entity.position.clone();
    const destCell = new Vec3(info.cell.x + cand.dx, info.cell.y, info.cell.z + cand.dz);
    const dest = new Vec3(destCell.x + 0.5, cur.y, destCell.z + 0.5);
    if (!dryLanding(bot, destCell) || !microStepSafe(bot, cur, dest) || (usable && !usable(destCell))) continue;
    entry?.triedDirs.add(cand.label);
    await bot.lookAt(dest.offset(0, 1.5, 0));
    checkAbort(ctx);
    if(readWorldIdentity(bot).revision!==beforeWorld.revision||!microStepSafe(bot,bot.entity.position,dest))return false;
    bot.setControlState('sneak', true);
    bot.setControlState('forward', true);
    try {
      const until = Math.min(deadline,Date.now() + 900);
      while (Date.now() < until && Math.hypot(bot.entity.position.x - dest.x, bot.entity.position.z - dest.z) > 0.12) {
        checkAbort(ctx);
        if (readWorldIdentity(bot).revision !== beforeWorld.revision || !microStepSafe(bot, bot.entity.position, dest)) break;
        await sleep(50);
      }
    } finally {
      bot.setControlState('forward', false);
      bot.setControlState('sneak', false);
      bot.clearControlStates();
    }
    const moved = Math.hypot(bot.entity.position.x - p.x, bot.entity.position.z - p.z);
    if (moved >= 0.45 && bot.entity.onGround && bot.entity.position.floored().equals(destCell) && dryLanding(bot,destCell)) {
      ctx.diag?.write({ lane: 'path', event: 'goto-alternate-entry', taskId: ctx.taskId,
        msg: `原起点受阻，已安全横移到相邻干地 (${destCell.x},${destCell.y},${destCell.z}) 尝试备用入口`,
        data: { from: { x: p.x, y: p.y, z: p.z }, to: { x: bot.entity.position.x, y: bot.entity.position.y, z: bot.entity.position.z }, moved: Number(moved.toFixed(3)) } });
      return true;
    }
  }
  return false;
}

const UNSAFE_LANDING = new Set([
  'lava', 'flowing_lava', 'fire', 'soul_fire', 'cactus',
  'powder_snow', 'cobweb', 'pointed_dripstone', 'magma_block', 'campfire', 'soul_campfire', 'sweet_berry_bush', 'wither_rose',
]);

export function dryLanding(bot: Bot, feet: Vec3, extraHeadroom = false): boolean {
  for (let dy = -1; dy <= (extraHeadroom ? 2 : 1); dy++) {
    const b = bot.blockAt(feet.offset(0, dy, 0));
    if (!b || b.boundingBox !== (dy < 0 ? 'block' : 'empty') || b.isWaterlogged
      || WATER_BLOCKS.has(b.name) || UNSAFE_LANDING.has(b.name)) return false;
    if (dy < 0 && b.shapes && !b.shapes.some(([x, , z, maxX, maxY, maxZ]) =>
      x <= .2 && z <= .2 && maxX >= .8 && maxY === 1 && maxZ >= .8)) return false;
  }
  return true;
}

// A recently dismounted rider can be grounded on a floating hull. Validate that
// specific short crossing only. Ordinary dry corridors and water travel keep
// their existing requirements. Never replace a missing floor with invented land.
function boatShoreCorridor(bot: Bot, hull: FloatingSupport, from: Vec3, to: Vec3): boolean {
  const rise = to.y - from.y;
  if (rise < -0.6 || rise > 1.05 || !dryLanding(bot, to, rise > .5)) return false;
  const jumping = rise > .5;
  const ceiling = Math.floor(Math.max(to.y + 1.8, from.y + 1.8 + (jumping ? 1.26 : 0)) - 1e-6);
  const visited = new Set<string>();
  for (let i = 0; i <= 20; i++) {
    const x = from.x + (to.x - from.x) * i / 20, z = from.z + (to.z - from.z) * i / 20;
    // At least 0.1 blocks of the footprint must stay over the hull or landing.
    const overHull = Math.abs(x - hull.position.x) <= hull.halfWidth + .2 && Math.abs(z - hull.position.z) <= hull.halfWidth + .2;
    const overBank = Math.abs(x - to.x) <= .7 && Math.abs(z - to.z) <= .7;
    if (!overHull && !overBank) return false;
    for (let bx = Math.floor(x - .3); bx <= Math.floor(x + .3); bx++) {
      for (let bz = Math.floor(z - .3); bz <= Math.floor(z + .3); bz++) {
        const key = bx + ',' + bz;
        if (visited.has(key)) continue;
        visited.add(key);
        const landing = bx === Math.floor(to.x) && bz === Math.floor(to.z);
        for (let y = landing ? to.y : Math.floor(from.y); y <= ceiling; y++) {
          const b = bot.blockAt(new Vec3(bx, y, bz), false);
          if (!b || b.boundingBox !== 'empty' || b.isWaterlogged || WATER_BLOCKS.has(b.name) || UNSAFE_LANDING.has(b.name)) return false;
        }
      }
    }
  }
  return true;
}

async function stepOffFloatingBoat(bot: Bot, ctx: BodyInputContext, hull: FloatingSupport,
  toward?: { x: number; z: number }): Promise<number> {
  const controlsBusy = () => (['forward','back','left','right','jump','sprint'] as const)
    .some(key => bot.getControlState?.(key) || bot.controlState?.[key]);
  if (typeof bot.lookAt !== 'function' || bot.pathfinder?.goal || controlsBusy()) return 0;
  const player = bot.entity, start = player.position.clone(), world = readWorldIdentity(bot);
  const options: Vec3[] = [];
  const remaining = (p: Vec3) => toward ? Math.hypot(toward.x - p.x, toward.z - p.z) : 0;
  for (const [dx, dz] of [[1,0],[-1,0],[0,1],[0,-1]] as const) {
    for (const dy of [0,1]) {
      const p = start.floored().offset(dx + .5, dy, dz + .5);
      if (remaining(p) > remaining(start) || Math.hypot(p.x-start.x,p.z-start.z) > 1.65) continue;
      if (boatShoreCorridor(bot, hull, start, p)) options.push(p);
    }
  }
  const to = options.sort((a,b) => remaining(a)-remaining(b) || a.distanceTo(start)-b.distanceTo(start))[0];
  if (!to) return 0;
  const sameOwner = () => {
    const now = readWorldIdentity(bot);
    return bot.entity === player && now.key === world.key && now.revision === world.revision && now.dimensionType === world.dimensionType
      && !(bot as Bot & { vehicle?: unknown }).vehicle && !bot.entity.vehicle && !bot.pathfinder?.goal;
  };
  const current = () => {
    checkAbort(ctx);
    if (!sameOwner())
      throw new Aborted('离船期间世界、乘骑状态或身体控制已改变');
    return bot.entities[hull.entity.id] === hull.entity && hull.entity.isValid !== false
      && hull.position.distanceTo(hull.entity.position) <= .12 && boatShoreCorridor(bot, hull, start, to);
  };
  checkAbort(ctx);
  assertMovementAllowed(bot, to);
  await bot.lookAt(to.offset(0, 1.5, 0), true);
  if (!current() || controlsBusy() || bot.entity.position.distanceTo(start) > .12) return 0;
  const jump = to.y - start.y > .5;
  const restorePhysics = withFloatingHullCollision(bot, hull, sameOwner);
  let jumping = false, walking = false;
  try {
    // Let the native integrator settle onto the actual deck before jumping.
    for (let i = 0; !bot.entity.onGround && i < 8; i++) {
      await sleep(50);
      if (!current()) return 0;
    }
    if (!bot.entity.onGround || controlsBusy() || floatingBoatUnderfoot(bot)?.entity !== hull.entity) return 0;
    if (jump) { jumping = true; bot.setControlState('jump', true); }
    walking = true;
    bot.setControlState('forward', true);
    for (let tick = 0; tick < 13; tick++) {
      await sleep(50);
      if (!current()) break;
      if (jumping && tick >= 2) { bot.setControlState('jump', false); jumping = false; }
      const p = bot.entity.position;
      if (Math.hypot(p.x-to.x,p.z-to.z) < .38 || Math.hypot(p.x-start.x,p.z-start.z) > 1.7) break;
    }
  } finally {
    restorePhysics();
    if (jumping) bot.setControlState('jump', false);
    if (walking) bot.setControlState('forward', false);
  }
  for (let i = 0; i < 10 && !bot.entity.onGround; i++) { checkAbort(ctx); await sleep(50); }
  checkAbort(ctx);
  const end = bot.entity.position;
  const landed = sameOwner() && bot.entity.onGround && !floatingBoatUnderfoot(bot)
    && end.floored().equals(to.floored()) && Math.abs(end.y - to.y) < .08 && dryLanding(bot, end.floored());
  const moved = Math.hypot(end.x - start.x, end.z - start.z);
  ctx.diag?.write({ lane: 'path', event: 'step-off-floating-boat', taskId: ctx.taskId,
    msg: landed ? '下船后已从浮船顶部移到干岸' : '离船移动未确认干岸落脚',
    data: { entityId: hull.entity.id, target: to.toArray(), landed, jump, moved } });
  return landed ? moved : 0;
}

/** 站在箱子/台阶等非整高实心方块上触发规划停滞时，尝试水平走下到相邻实心地面以解除起点高度 +1 死锁。 */
export async function stepOffPartialBlock(bot: Bot, ctx: SkillContext): Promise<number> {
  if (typeof bot.blockAt !== 'function' || typeof bot.lookAt !== 'function'
    || typeof bot.setControlState !== 'function') return 0;
  if (bot.entity?.onGround !== true || (bot as Bot & { vehicle?: unknown }).vehicle || bot.getControlState?.('forward')) return 0;
  const p = bot.entity.position;
  const dy = p.y - Math.floor(p.y);
  if (!(dy > 0.05 && dy < 0.98)) return 0;
  const bx = Math.floor(p.x), by = Math.floor(p.y), bz = Math.floor(p.z);
  const current = bot.blockAt(new Vec3(bx, by, bz));
  if (!current || current.boundingBox !== 'block') return 0;

  let chosen: Vec3 | null = null;
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
    const nx = bx + dx, nz = bz + dz;
    for (const floorY of [by, by - 1]) {
      if (floorY + 1 - p.y > .6 || !dryLanding(bot, new Vec3(nx, floorY + 1, nz), floorY === by - 1)) continue;
      chosen = new Vec3(nx, floorY + 1, nz);
      break;
    }
    if (chosen) break;
  }
  if (!chosen) return 0;

  const before = p.clone();
  checkAbort(ctx);
  assertMovementAllowed(bot, chosen);
  await bot.lookAt(new Vec3(chosen.x + 0.5, p.y + 1.5, chosen.z + 0.5));
  checkAbort(ctx);
  if (!bot.entity.onGround || bot.entity.position.distanceTo(before) > .2 || !dryLanding(bot, chosen, chosen.y === by)) return 0;
  try {
    bot.setControlState('forward', true);
    const until = Date.now() + 700;
    while (Date.now() < until) {
      checkAbort(ctx);
      const cur = bot.entity.position;
      if (!dryLanding(bot, chosen, chosen.y === by) || Math.hypot(cur.x - before.x, cur.z - before.z) >= 1.45
        || (Math.floor(cur.x) === chosen.x && Math.floor(cur.z) === chosen.z)) break;
      await sleep(50);
    }
  } finally {
    bot.setControlState('forward', false);
  }
  await sleep(150);
  checkAbort(ctx);
  const after = bot.entity.position;
  const moved = Math.hypot(after.x - before.x, after.z - before.z);
  if (moved >= UNWEDGE_MOVED) {
    ctx.diag?.write({
      lane: 'path', event: 'step-off-partial-block', taskId: ctx.taskId,
      msg: `从非整高方块(${zhName(current.name)})移下平地,挪了 ${moved.toFixed(2)} 格`,
      data: { block: current.name, moved: Number(moved.toFixed(3)), target: [chosen.x, chosen.y, chosen.z] },
    });
  }
  return moved;
}

/**
 * 寻路一段。钉在原地跳闸时先解卡:解卡挪动了就再来一遍,一动没动就直接受阻。
 *
 * 走满时限不重放；支撑三次未确认时，只试算一次不挖不垫的通路。
 * 逃生路上尤其不许白等 —— 那 10 秒静止档是 flee 三十秒时限里的三分之一。
 */
// A "successful" path with every key released is not a collision. Recentring
// immediately after a tiny nudge recreates the same failed start. Share the
// retry allowance across route variants and legs, even if their targets differ.
const silentDepartures = new WeakMap<Bot,{task:number;world:string;revision:number;at:number;origin:Vec3;hits:number}>();
export function stalledPathBudget(bot:Bot,task:number,record:boolean,now=Date.now()){
  const world=readWorldIdentity(bot);
  const p=bot.entity.position;
  const entry=silentDepartures.get(bot);
  if(!entry || entry.task!==task || entry.world!==(world.key??'') || entry.revision!==world.revision
      || now<entry.at || now-entry.at>15_000 || p.distanceTo(entry.origin)>2.5){
    if(!record)return 0;
    silentDepartures.set(bot,{task,world:world.key??'',revision:world.revision,at:now,origin:p.clone(),hits:1});
    return 1;
  }
  if(record){entry.at=now;entry.hits++;}
  return entry.hits;
}

export async function gotoGoal(
  bot: Bot,
  goal: InstanceType<typeof goals.Goal>,
  ctx: SkillContext,
  timeBudgetMs?: number,
  stagedDeparture: boolean | 'unconfirmed-waypoint' = false,
): Promise<void> {
  if (flightState(bot).flying) {
    if (goal.isEnd(bot.entity.position.floored() as unknown as Parameters<typeof goal.isEnd>[0])) return;
    throw new SkillBlocked('当前正在空中悬停；先用 land 安全落地，或用 flight 改变空中位置，再进行地面寻路');
  }
  const startedAt = Date.now();
  const remainingBudget = (): number | undefined =>
    timeBudgetMs === undefined ? undefined : Math.max(500, timeBudgetMs - (Date.now() - startedAt));
  let unwedged: number | null = null;
  let initialHull: FloatingSupport | undefined;
  if (goal instanceof goals.GoalBlock || goal instanceof goals.GoalNear || goal instanceof goals.GoalNearXZ) {
    const hull = floatingBoatUnderfoot(bot);
    if (hull && !travelGoalReached(bot, goal)) {
      initialHull = hull;
      const moved = await stepOffFloatingBoat(bot, ctx, hull, { x: goal.x + .5, z: goal.z + .5 });
      if (moved && travelGoalReached(bot, goal)) return;
    }
  }
  for (let attempt = 0; ; attempt++) {
    try {
      await recenterBeforePath(bot, ctx);
      await gotoGoalOnce(bot, goal, ctx, remainingBudget(), stagedDeparture);
      if(stagedDeparture&&silentStarts.has(bot)&&travelGoalReached(bot,goal)){
        const target=goalCell(goal);
        if(target)matchingStarts(bot,target,Date.now()); // prune only after actually leaving the area
      }
      return;
    } catch (err) {
      if (ctx.blueprints && (err instanceof Wedged || (err instanceof SkillBlocked &&
          (err.code === 'pathfinder-planning-stalled' || err.code === 'pathfinder-no-path'))) &&
          (goal instanceof goals.GoalBlock || goal instanceof goals.GoalNear ||
           goal instanceof goals.GoalXZ || goal instanceof goals.GoalNearXZ)) {
        const hint = farmRouteHint(ctx.blueprints(), bot.entity.position, goal, p =>
          interactionBlockVisible(bot, p) && /_(?:fence|wall)$/.test(bot.blockAt(new Vec3(p.x,p.y,p.z))?.name ?? ''));
        if (hint) {
          const blocked = err instanceof Wedged ? stallBlocked(bot, err.stall, unwedged) : err;
          throw new SkillBlocked(hint + ' ' + blocked.message, blocked.scene, blocked.source, blocked.code, blocked.decision);
        }
      }
      if (timeBudgetMs !== undefined && Date.now() - startedAt >= timeBudgetMs) {
        if (err instanceof Wedged) throw stallBlocked(bot, err.stall, unwedged);
        throw err;
      }
      if (err instanceof PathSupportBlocked && err.support.backedOff
        && await tryWalkingAfterSupportMiss(bot, goal, ctx)) return;
      if (err instanceof SkillBlocked && err.code === 'pathfinder-planning-stalled' && attempt === 0) {
        const stepped = await stepOffPartialBlock(bot, ctx);
        if (stepped >= UNWEDGE_MOVED) continue;
        const clearedFoliage = await clearBlockingFoliageForUnwedge(bot, ctx);
        if (clearedFoliage > 0) continue;
      }
      if (!(err instanceof Wedged)) throw err;
      if(stagedDeparture&&err.stall.zeroControl&&bot.entity.onGround&&!bodyInWater(bot)&&!initialHull){
        stalledPathBudget(bot,ctx.taskId,true);
        throw stallBlocked(bot,err.stall,unwedged);
      }
      if (attempt > 0) throw stallBlocked(bot, err.stall, unwedged);
      if (initialHull && floatingBoatUnderfoot(bot)?.entity === initialHull.entity) throw stallBlocked(bot, err.stall, 0);
      // A staged goto has a water-aware recovery. Dry-corridor probes and
      // a parkour retry cannot resolve a swimmer wedged under an overhang.
      if (stagedDeparture && !initialHull && bodyInWater(bot) && !flightState(bot).flying
        && !sneakDeparture(bot) && !floatingBoatUnderfoot(bot)) throw stallBlocked(bot, err.stall, null);
      unwedged = await unwedgeBody(bot, ctx);
      if (unwedged < UNWEDGE_MOVED) {
        const clearedFoliage = await clearBlockingFoliageForUnwedge(bot, ctx);
        if (clearedFoliage > 0) continue;
        const movements = bot.pathfinder?.movements;
        if (movements?.allowParkour === true) {
          ctx.diag?.write({
            lane: 'path', event: 'goto-parkour-fallback', taskId: ctx.taskId,
            msg: '原地停滞且平地解卡无位移，暂禁跑酷重试本段路径',
            data: { pos: err.stall.at },
          });
          const releaseParkour = withParkourSuspended(bot);
          try {
            await recenterBeforePath(bot, ctx);
            const fallbackBudget = remainingBudget();
            const cap = err.stall.zeroControl ? 4_000 : 8_000;
            await gotoGoalOnce(bot, goal, ctx, fallbackBudget !== undefined ? Math.min(fallbackBudget, cap) : cap);
            return;
          } catch (retryErr) {
            if (retryErr instanceof Wedged) throw stallBlocked(bot, retryErr.stall, unwedged);
            throw retryErr;
          } finally {
            releaseParkour();
          }
        }
        throw stallBlocked(bot, err.stall, unwedged);
      }
    }
  }
}

async function tryWalkingAfterSupportMiss(
  bot: Bot, goal: InstanceType<typeof goals.Goal>, ctx: SkillContext,
): Promise<boolean> {
  checkAbort(ctx);
  const pf = bot.pathfinder;
  // Only the failed segment is being recovered. Do not touch a replacement owner's goal.
  if (!pf?.movements || pf.goal != null || typeof pf.getPathFromTo !== 'function'
    || noDigLeases.has(pf.movements) || ctx.bodyState?.()?.environmentOwnerKind) return false;
  const release = walkOnlyPath(bot);
  try {
    // Take a single search slice. getPathTo installs the probe as the live
    // pathfinder A* context, whereas this iterator leaves live routing alone.
    const plan: ComputedPath | undefined = pf.getPathFromTo(pf.movements, bot.entity.position, goal, {
      timeout: 100, tickTimeout: 35, optimizePath: false,
    }).next().value?.result;
    const walkable = plan?.status === 'success'
      && plan.path.every(step => !step.toBreak.length && !step.toPlace.length);
    ctx.diag?.write({ lane: 'path', event: 'path-support-walk-fallback', taskId: ctx.taskId,
      msg: walkable ? '搭路未确认后找到不挖不垫的绕行路线' : '搭路未确认后限时试算没有核实不挖不垫通路',
      data: { status: plan?.status ?? null, steps: plan?.path.length ?? null, walkable } });
    if (!walkable) return false;
    await gotoGoalOnce(bot, goal, ctx);
    return true;
  } catch (err) {
    if (err instanceof Aborted || (err instanceof SkillBlocked && err.code === 'navigation-location-changed')) throw err;
    checkAbort(ctx);
    return false;
  } finally {
    release();
  }
}

/** Offer pending work a grounded pause without detaching the original goto's cleanup. */
async function navigateWithCheckpoints(bot: Bot, goal: InstanceType<typeof goals.Goal>, ctx: SkillContext): Promise<void> {
  if (!ctx.checkpoint) return bot.pathfinder.goto(goal);
  const boundarySequence = navigationBoundaryFailureOf(bot)?.sequence ?? 0;
  let pauseFailure: string | null = null;
  const requireContinuity = (): void => {
    const boundary = navigationBoundaryFailureOf(bot);
    const reason = boundary && boundary.sequence > boundarySequence && boundary.goal === goal
      ? boundary.reason : pauseFailure;
    if (reason) {
      const owner = goalOwnerOf(bot);
      if (bot.pathfinder.goal === goal && owner?.kind === 'task' && owner.goal === goal)
        dropGoal(bot, 'task', '位置变更后禁止恢复原路径', ctx.diag);
      throw new SkillBlocked(reason, [], 'local', 'navigation-location-changed');
    }
  };
  for (;;) {
    requireContinuity();
    const state = { settled: false, failed: false, error: undefined as unknown };
    const navigation = Promise.resolve().then(() => {
      requireContinuity();
      return bot.pathfinder.goto(goal);
    }).then(
      () => { state.settled = true; },
      error => { state.settled = true; state.failed = true; state.error = error; },
    );
    // A planner timeout can leave a nonempty native route in progress.
    // Keep offering safe boundaries while this same goal still owns movement.
    const followingPartial = () => state.failed && (state.error as Error).name === 'Timeout'
      && bot.pathfinder.goal === goal && bot.pathfinder.isMoving();
    let stopped = false;
    while (!state.settled || followingPartial()) {
      if (state.settled) await sleep(200);
      else await Promise.race([navigation, sleep(200)]);
      checkAbort(ctx);
      requireContinuity();
      if (state.settled && !followingPartial()) break;
      let detachPause = () => {};
      try {
        await ctx.checkpoint(async () => {
          requireContinuity();
          const owner = goalOwnerOf(bot);
          if (bot.pathfinder.goal !== goal || owner?.kind !== 'task') throw new Aborted('寻路目标已由其他动作接管');
          stopped = true;
          // The global boundary guard cannot attribute a packet while goal is null.
          // Retain native relocation evidence only for this original checkpoint pause.
          const client = bot._client;
          let before: Vec3 | null = null;
          const capture = () => { before = bot.entity.position.clone(); };
          const applied = () => {
            if (before && before.distanceTo(bot.entity.position) >= 8)
              pauseFailure = '安全检查点暂停期间服务器变更了位置，旧路径已失效；先核实落点与原目标再决定如何继续。';
            before = null;
          };
          const respawn = () => {
            before = null;
            pauseFailure = '安全检查点暂停期间收到服务器重生或世界切换包，旧路径已失效；先核实当前世界和落点再决定如何继续。';
          };
          client?.prependListener('position', capture);
          client?.on('position', applied);
          client?.on('respawn', respawn);
          detachPause = () => {
            client?.off('position', capture);
            client?.off('position', applied);
            client?.off('respawn', respawn);
          };
          dropGoal(bot, 'task', '安全检查点暂停寻路', ctx.diag);
          // setGoal(null) may reject goto asynchronously. Its result must settle
          // before a meal or another path can acquire the body.
          await surfacePause(bot,ctx,async()=>{
            await navigation;
            if(!surfacePauseReady(bot))await settleOnGround(bot, ctx, 1_500);
          });
        });
      } finally {
        detachPause();
      }
      if (stopped) break;
    }
    if (stopped) {
      checkAbort(ctx); // A successful yield exits through the executor's saved continuation.
      requireContinuity(); // A relocation is never a deferred checkpoint or permission to revive this goal.
      if (bot.pathfinder.goal || goalOwnerKind(bot)) throw new Aborted('检查点收尾期间寻路已被接管');
      // If fresh state invalidated the handoff, continue this original goal.
      noteGoalOwner(bot, goal, 'task', '检查点暂缓后继续寻路', ctx.diag);
      continue;
    }
    if (state.failed) throw state.error;
    return;
  }
}

// An exact destination is a foot cell, not a container interaction. Some
// partial routes finish right beside a chest and then search indefinitely for
// a way onto it. Never convert that state to arrival, opening or permission.
function visibleStorageBesideFeet(bot: Bot, target: Cell): SkillBlocked | undefined {
  try {
    const at = new Vec3(target.x, target.y, target.z);
    const name = bot.blockAt(at, false)?.name;
    if (!name || !(CHEST_BLOCKS as readonly string[]).includes(name) || !interactionBlockVisible(bot, target)) return;
    return new SkillBlocked(
      `已停在 ${cellText(feetOf(bot))}，旁边 ${cellText(target)} 是可见的 ${name}。未精确站上目标格，未开箱、未取物。`
      + `若要查箱或取存，直接向该格用 use、take 或 stow，另看回执；要站上去则核对可落脚的位置。`,
      [], 'local', 'storage-approach-only');
  } catch { return; } // A disappearing column is not evidence.
}

export async function gotoGoalOnce(bot: Bot, goal: InstanceType<typeof goals.Goal>, ctx: SkillContext,
  timeBudgetMs?: number, watchTravel: boolean | 'unconfirmed-waypoint' = false): Promise<void> {
  {
    const g = goal as unknown as { x?: number; y?: number; z?: number };
    assertMovementAllowed(bot, Number.isFinite(g.x) && Number.isFinite(g.z) ? { x: g.x as number, y: g.y ?? 0, z: g.z as number } : null);
  }
  installNavigationBoundaryGuard(bot, ctx.diag);
  const boundarySequence = navigationBoundaryFailureOf(bot)?.sequence ?? 0;
  const boundaryBlocked = (): SkillBlocked | null => {
    const failure = navigationBoundaryFailureOf(bot);
    return failure && failure.sequence > boundarySequence && failure.goal === goal
      ? new SkillBlocked(failure.reason, [], 'local', 'navigation-location-changed') : null;
  };
  let done = false;
  let timedOut = false;
  let stalled: Stall | null = null;
  let travelStop: SkillBlocked | undefined;
  let parked: { x:number; y:number; z:number; since:number } | undefined;
  const loop = watchTravel ? new TravelLoopWatch() : undefined;
  const waypoint = watchTravel==='unconfirmed-waypoint' && goal instanceof goals.GoalNearXZ ? goal : undefined;
  let clearedEscape = false;
  let noPath = false;
  let noPathEmpty = false;
  let emptyPartial = false;
  let lastPathStatus: string | null = null;
  let livePath:unknown[]|undefined;
  // Upstream goto resolves an empty noPath result before checking its status.
  // Keep only the result of this owned goal, without changing the path or retrying here.
  const onPath = (result: { status?: string; path?: unknown[] }) => {
    if (bot.pathfinder.goal === goal && goalOwnerKind(bot) === 'task') {
      lastPathStatus = typeof result.status === 'string' ? result.status : null;
      if (lastPathStatus !== 'partial') parked = undefined;
      if (waypoint && lastPathStatus==='success') loop?.clearStuck();
      livePath = lastPathStatus==='success'&&Array.isArray(result.path)?result.path:undefined;
      noPath = result.status === 'noPath';
      const empty = !Array.isArray(result.path) || result.path.length === 0;
      noPathEmpty = noPath && empty;
      emptyPartial = result.status === 'partial' && empty;
    }
  };
  const onReset = (reason:string) => {
    parked = undefined;
    if (reason==='goal_updated') loop?.reset();
    if (reason==='stuck' && bot.pathfinder.goal===goal && goalOwnerOf(bot)?.goal===goal &&
        goalOwnerKind(bot)==='task' && lastPathStatus!=='success') loop?.noteStuck(Date.now());
  };
  bot.on?.('path_update', onPath);
  const trackReset = !!waypoint || (watchTravel === true && goal instanceof goals.GoalBlock);
  if (trackReset) bot.on?.('path_reset', onReset);
  /** 钉住的那一档抛 `Wedged` 交给外层解卡;绕远路那一档照实受阻 */
  const stallError = (s: Stall): Error => (s.wedged ? new Wedged(s) : stallBlocked(bot, s));
  const deadlineMs = timeBudgetMs ?? GOTO_DEADLINE_MS;
  let deadline = Date.now() + deadlineMs;
  const supportSeq = pathSupportFailureOf(bot)?.seq ?? 0;
  const geometrySeq = groundPathIssueOf(bot)?.sequence ?? 0;
  const interactionSeq = navigationInteractionFailureOf(bot)?.sequence ?? 0;
  const interactionBlocked = (): SkillBlocked | null => {
    const failure = navigationInteractionFailureOf(bot);
    return failure && failure.sequence > interactionSeq && failure.goal === goal ? failure.error : null;
  };
  const geometryBlocked = (): string | null => {
    const issue = groundPathIssueOf(bot);
    return issue && issue.sequence > geometrySeq ? issue.reason : null;
  };
  const supportBlocked = (): PathSupportFailure | null => {
    const failure = pathSupportFailureOf(bot);
    return failure && failure.seq > supportSeq ? failure : null;
  };
  // pathfinder.goto() 内部自行 setGoal，须先登记目标所有权。
  noteGoalOwner(bot, goal, 'task', `技能寻路(${goal.constructor?.name ?? '目标'})`, ctx.diag);
  void (async () => {
    // 离目标的最近距离、它刷出新低的时刻与当时人在哪;heuristic 声明收 Move,实现只读 x/y/z
    let best = Infinity;
    let bestAt = Date.now();
    let bestPos = { x: 0, y: 0, z: 0 };
    // 这一段里离 bestPos 最远到过多少:区分"钉在原地"与"绕远路没更近"
    let wander = 0;
    let motionSinceProgress: boolean | null = null;
    // 上一次看到"正在挖/搭"的时刻:两段挖之间 isMining 会闪断一拍,
    // 不留观察期的话攒了一阵的账龄会把 10s 闸当场引爆
    let lastWorkAt = 0;
    let lowWaterY=Infinity, bankCredited=false;
    let zeroControlSince: number | null = null;
    let zeroControlPos: { x: number; y: number; z: number } | null = null;
    while (!done) {
      // 中止由发起方撤销目标；watchdog 仅处理 deadline 与原地打转。
      if (ctx.aborted()) return;
      const now = Date.now();
      if (ctx.escapeClear && ctx.escape.active && bot.pathfinder.goal === goal
        && goalOwnerOf(bot)?.goal === goal && goalOwnerKind(bot) === 'task'
        && !boundaryBlocked() && ctx.escapeClear(now)) {
        clearedEscape = true;
        dropGoal(bot, 'task', '已在干地持续脱离近敌', ctx.diag);
        return;
      }
      // Human-pace rest (movement-pace): standing still on purpose is neither a stall nor lost time.
      const pacer = (bot as unknown as { _movementPacer?: { restingMs(): number } })._movementPacer;
      const resting = pacer ? pacer.restingMs() : 0;
      if (resting > 0 && Number.isFinite(resting)) {
        bestAt = now;
        if (timeBudgetMs === undefined) deadline = Math.max(deadline, now + 15_000);
      }
      if (now > deadline) {
        timedOut = true;
        writeStallProbe(bot, ctx, goal, 'timeout');
        dropGoal(bot, 'task', '寻路到点未达', ctx.diag);
        return;
      }
      const here = bot.entity.position;
      const dist = goal.heuristic({ x: here.x, y: here.y, z: here.z } as never);
      // 挖穿一格、搭一段路的时候人本来就该站着不动:钟走慢档,不按 10 秒计——
      // 但不能停走(见 GOTO_WORK_STALL_MS:挖-放振荡全程都算"在干活")
      const pathfinder = bot.pathfinder as Bot['pathfinder'] & { isUsingBlock?: () => boolean };
      const working = Boolean(pathfinder?.isMining?.() || (pathfinder?.isBuilding?.() && !pathfinder.isUsingBlock?.()));
      const motion = navigationMotionEvidence(bot);
      let settling=false;
      if (loop) {
        if (resting > 0 || working || ctx.escape?.active || bot.pathfinder.goal !== goal
            || goalOwnerKind(bot) !== 'task' || (bot as Bot & {vehicle?:unknown}).vehicle
            || bot.entity.vehicle || boundaryBlocked()) {
          parked = undefined;
          loop.reset();
          lowWaterY = Infinity;
        } else if (bodyInWater(bot)) {
          parked = undefined;
          loop.reset();
          lowWaterY = Math.min(lowWaterY, Math.floor(here.y));
        } else {
          // Normal trips only. Require a continuous stationary interval;
          // never cut across the last steps of a successful path.
          if (watchTravel === true && goal instanceof goals.GoalBlock &&
              lastPathStatus === 'partial' && motion === false && !pathfinder.isUsingBlock?.() &&
              goalOwnerOf(bot)?.goal === goal && bot.entity.onGround === true &&
              !bot.currentWindow && !ctx.bodyState?.()?.environmentOwnerKind &&
              !flightState(bot).flying && !travelGoalReached(bot, goal) &&
              Math.hypot(here.x-goal.x-0.5, here.y-goal.y, here.z-goal.z-0.5) <= 2.5) {
            if (!parked || Math.hypot(here.x-parked.x, here.y-parked.y, here.z-parked.z) > 0.15) {
              parked = {x:here.x, y:here.y, z:here.z, since:now};
            } else if (now-parked.since >= 1_400) {
              parked = undefined;
              const note = visibleStorageBesideFeet(bot, goal);
              if (note) {
                travelStop = note;
                dropGoal(bot, 'task', '精确落脚点是身旁可见容器，保留实际脚位', ctx.diag);
                return;
              }
            }
          } else parked = undefined;
          const rise=!bankCredited && goal instanceof goals.GoalNearXZ && motion===true
            && bankRise(bot,lowWaterY,bestPos);
          settling=rise==='landing';
          if (rise==='grounded') {
            // Once per leg, grant at most 1.5 s to turn away from a high
            // bank. Do not reset loop detection, zero-control or the deadline.
            bankCredited=true;
            bestAt=Math.min(now,bestAt+1_500);
            ctx.diag?.write({lane:'path',event:'goto-bank-rise',taskId:ctx.taskId,
              msg:'已在较高岸边落脚，保留原路段转向',data:{fromY:lowWaterY,bank:feetOf(bot)}});
          }
          const returned = loop.sample(here,dist,now);
          const drift = !!waypoint && lastPathStatus!=='success' && bot.entity.onGround &&
            goalOwnerOf(bot)?.goal===goal && !flightState(bot).flying && loop.diverging(waypoint,now);
          if ((returned || drift) && !travelGoalReached(bot,goal)) {
            travelStop = new TravelLoopBlocked(feetOf(bot),drift);
            dropGoal(bot,'task',drift?'重算后仍偏离中途航点，核对侧路':'同段反复回到原地，换路',ctx.diag);
            return;
          }
        }
      }
      // 还在挪窝就不算卡住:绕远路时直线距离可以一直不降,人却一路在走
      const moved = Math.hypot(here.x - bestPos.x, here.y - bestPos.y, here.z - bestPos.z);
      wander = Math.max(wander, moved);
      if (working) lastWorkAt = now;
      if (best === Infinity || dist <= best - GOTO_STALL_EPS || moved > GOTO_STALL_MOVE) {
        best = Math.min(best, dist);
        bestAt = now;
        bestPos = { x: here.x, y: here.y, z: here.z };
        wander = 0;
        motionSinceProgress = motion;
      } else {
        motionSinceProgress = motionSinceProgress === true || motion === true ? true
          : motionSinceProgress === null || motion === null ? null : false;
      }
      const controls = ['forward', 'back', 'left', 'right', 'jump'].map(key =>
        bot.controlState?.[key as keyof typeof bot.controlState]);
      const zeroControl = !working && resting <= 0 && pathfinder?.isMoving?.() === true
        && !pathfinder?.isUsingBlock?.() && controls.every(value => value === false);
      if (zeroControl) {
        if (zeroControlSince === null || zeroControlPos === null
          || Math.hypot(here.x - zeroControlPos.x, here.y - zeroControlPos.y, here.z - zeroControlPos.z) > 0.25) {
          zeroControlSince = now;
          zeroControlPos = { x: here.x, y: here.y, z: here.z };
        }
      } else {
        zeroControlSince = null;
        zeroControlPos = null;
      }
      const zeroControlMs = zeroControlSince === null ? 0 : now - zeroControlSince;
      const silent=watchTravel&&zeroControlMs>=1_200&&lastPathStatus==='success'
        ?silentWaypoint(bot,goal,livePath,ctx):undefined;
      const zeroControlStalled = zeroControlSince !== null && (silent!==undefined||zeroControlMs >= GOTO_ZERO_CONTROL_STALL_MS);
      const idleLimitMs = motionSinceProgress === false
        ? ((noPathEmpty || emptyPartial) ? 1_200 : GOTO_PLANNING_STALL_MS)
        : GOTO_STALL_MS + (settling ? 250 : 0);
      if (best !== Infinity && (working
        ? now - bestAt > GOTO_WORK_STALL_MS
        : (now - bestAt > idleLimitMs || zeroControlStalled) && now - lastWorkAt > 4_000)) {
        stalled = {
          best, now: dist, at: feetOf(bot), metric: goalDistanceMetric(goal),
          ms: now - bestAt, gate: working ? 'work' : 'idle',
          // 挖/搭那一档不算钉住:人本来就该站着不动;零按键卡死即使此前绕行过也应触发解卡与备用入口
          wedged: !working && (wander < GOTO_WEDGE_MOVE || zeroControlStalled) && motionSinceProgress !== false,
          activity: working ? 'work' : motionSinceProgress === false ? 'planning' : 'movement',
          leg: goalCell(goal),
          ...(zeroControlStalled ? { zeroControl: true } : {}),
        };
        // 撤目标之前采样:dropGoal 会把 digging/placing/控制键一起清掉,
        // 清完再看等于把要找的证据先擦了
        if(silent&&zeroControlStalled){
          const {key,revision}=readWorldIdentity(bot);
          const history=silentStarts.get(bot)??[];
          silentStarts.set(bot,[...history.slice(-3),{...silent,key,revision,at:now,sneaking:sneakDeparture(bot),
            terrain:localStallTerrainDigest(bot,silent.origin)}]);
        }
        writeStallProbe(bot, ctx, goal, 'stall', { zeroControlMs, lastPathStatus, failedWaypoint:silent?.waypoint });
        dropGoal(bot, 'task', '寻路零推进', ctx.diag);
        return;
      }
      await sleep(200);
    }
  })();
  try {
    for (;;) {
      try {
        const release=watchTravel?penalizeSilentStarts(bot,goal,ctx):undefined;
        const dry=watchTravel?preferDryDeparture(bot,goal,ctx):undefined;
        try {await navigateWithCheckpoints(bot, goal, ctx);} finally {dry?.();release?.();}
        break;
      } catch (err) {
        // A* 在 thinkTimeout 内没算到目标时,寻路器手里有一段朝目标最好的路且正照着走,
        // goto 却当场 reject。等这一段走完,从新位置再算下一段;零推进和总时限归上面的看门狗
        if ((err as Error).name !== 'Timeout') throw err;
        while (!stalled && !travelStop && !timedOut && !ctx.aborted()
          && bot.pathfinder.goal === goal && bot.pathfinder.isMoving()) await sleep(200);
        if (stalled || travelStop || timedOut || ctx.aborted() || bot.pathfinder.goal !== goal) throw err;
      }
    }
  } catch (err) {
    // 中止时目标可能已归抢占方；此处不撤目标，撤销由 abortTask/pump 负责。
    if (ctx.aborted()) throw new Aborted(ctx.abortedBy?.() ?? null);
    // The checkpoint-local boundary already revoked only its owned goal.
    if (err instanceof SkillBlocked && err.code === 'navigation-location-changed') throw err;
    const searchFailed = (noPath || (err as Error).name === 'NoPath')
      && bot.pathfinder.goal === goal && goalOwnerOf(bot)?.goal === goal;
    // A native relocation already cleared the old route. Its delayed rejection
    // must not revoke a newer owner/goal installed before this continuation.
    if (bot.pathfinder.goal === goal) dropGoal(bot, 'task', '寻路报错,技能退出', ctx.diag);
    if (boundaryBlocked()) throw boundaryBlocked()!;
    if (interactionBlocked()) throw interactionBlocked()!;
    if (geometryBlocked()) throw new SkillBlocked(geometryBlocked()!);
    const support = supportBlocked();
    if (support) throw new PathSupportBlocked(support);
    if (travelStop) throw travelStop;
    if (stalled) throw stallError(stalled);
    if (clearedEscape) return;
    if (timedOut) throw new SkillBlocked(`走不过去: 走了 ${Math.round(deadlineMs / 1000)} 秒还没到`, [], 'local', 'route-timeout');
    const enclosed = searchFailed ? describeSelfEnclosure(bot) : null;
    throw new SkillBlocked(
      `走不过去: ${zhErrorText((err as Error).message)}${enclosed ? `；${enclosed}` : ''}`,
      [], 'local',
      searchFailed ? 'pathfinder-no-path' : undefined,
    );
  } finally {
    done = true;
    bot.off?.('path_update', onPath);
    if (trackReset) bot.off?.('path_reset', onReset);
  }
  if (boundaryBlocked()) throw boundaryBlocked()!;
  checkAbort(ctx);
  if (timedOut) throw new SkillBlocked(`走不过去: 走了 ${Math.round(deadlineMs / 1000)} 秒还没到`, [], 'local', 'route-timeout');
  if (interactionBlocked()) throw interactionBlocked()!;
  const support = supportBlocked();
  if (geometryBlocked()) {
    dropGoal(bot, 'task', '路径内部几何校验未通过', ctx.diag);
    throw new SkillBlocked(geometryBlocked()!);
  }
  if (support) {
    if (bot.pathfinder.goal === goal) dropGoal(bot, 'task', '搭路支撑未确认', ctx.diag);
    throw new PathSupportBlocked(support);
  }
  // 撤目标之后 goto 也可能是 resolve 而不是 reject,两条路都要认这份卡住
  if (travelStop) throw travelStop;
  if (stalled) throw stallError(stalled);
  if (clearedEscape) return;
  if (!travelGoalReached(bot, goal)) {
    const searchFailed = noPath && bot.pathfinder.goal === goal && goalOwnerOf(bot)?.goal === goal;
    dropGoal(bot, 'task', '收尾校验没到目标格', ctx.diag);
    const target = goalCell(goal);
    throw new StoppedBeforeArrival(`走不过去: 寻路停止但尚未满足${target ? `这一段目标 ${cellText(target)}` : '到达条件'}；`
      + `实测脚格 ${cellText(feetOf(bot))}，脚高 ${bot.entity.position.y.toFixed(3)}，`
      + `${bot.entity.onGround === true ? '已着地' : '未确认着地'}；核对高度、支撑与通路后再选动作`,
      [], 'local', searchFailed ? 'pathfinder-no-path' : undefined);
  }
}

/** 精确目标按实测脚格验收；站稳在部分方块上时，邻近目标可沿用寻路器的上格表示。 */
export function travelGoalReached(bot: Bot, goal: InstanceType<typeof goals.Goal>): boolean {
  const at = bot.entity.position;
  const p = new Vec3(at.x, at.y, at.z).floored();
  return goal.isEnd(p as never)
    || (!(goal instanceof goals.GoalBlock) && bot.entity.onGround === true
      && at.y - p.y > 0.001 && goal.isEnd(p.offset(0, 1, 0) as never));
}

/** 看门狗跳闸时记录控制、寻路与持有权的结构化快照；只进诊断日志，不进回执。 */
export function writeStallProbe(
  bot: Bot, ctx: SkillContext, goal: InstanceType<typeof goals.Goal>, trip: 'stall' | 'timeout',
  extra?: { zeroControlMs?: number; lastPathStatus?: string | null; failedWaypoint?:Cell },
): void {
  const diag = ctx.diag;
  if (!diag) return;
  const pf = bot.pathfinder as unknown as {
    isMining?: () => boolean; isBuilding?: () => boolean; isUsingBlock?: () => boolean; isMoving?: () => boolean;
    goal?: unknown; path?: unknown[];
  } | undefined;
  const e = bot.entity as unknown as {
    position?: { x: number; y: number; z: number };
    velocity?: { x: number; y: number; z: number };
    onGround?: boolean; isInWater?: boolean;
  } | undefined;
  const round3 = (v: number | undefined): number | null =>
    typeof v === 'number' ? Number(v.toFixed(3)) : null;
  const body = ctx.bodyState?.() ?? null;
  const patched = bot as unknown as {
    pathPlacementActive?: number;
    pathSupportFailure?: { seq: number };
  };
  const usingBlock = pf?.isUsingBlock?.() ?? null;
  const building = usingBlock === true ? false : pf?.isBuilding?.() ?? null;
  // Sample the actual collision geometry around the feet while the failure is
  // still present. A route can claim a door is passable while another nearby
  // block (or the rotated panel itself) prevents the body's 0.6-wide hitbox
  // from entering its first step. Names alone cannot distinguish those cases.
  const nearbyBlocks: Array<{ x: number; y: number; z: number; name: string; shapes: number[][] }> = [];
  if (e?.position && typeof bot.blockAt === 'function') {
    const cx = Math.floor(e.position.x), cy = Math.floor(e.position.y), cz = Math.floor(e.position.z);
    for (let y = cy; y <= cy + 2; y++) for (let z = cz - 2; z <= cz + 2; z++) {
      for (let x = cx - 2; x <= cx + 2; x++) {
        const block = bot.blockAt(new Vec3(x, y, z));
        if (!block || block.name === 'air' || block.name === 'cave_air') continue;
        nearbyBlocks.push({ x, y, z, name: block.name, shapes: block.shapes });
      }
    }
  }
  diag.write({
    lane: 'path', event: 'goto-stall-probe', taskId: ctx.taskId,
    msg: `零位移探针(${trip === 'stall' ? '原地打转跳闸' : '走满 deadline'}):` +
      `挖=${pf?.isMining?.() ?? '?'} 搭=${building ?? '?'} 门交互=${usingBlock ?? '?'} 走=${pf?.isMoving?.() ?? '?'}`,
    data: {
      trip,
      goalKind: goal.constructor?.name ?? null,
      isMining: pf?.isMining?.() ?? null,
      isBuilding: building,
      isUsingBlock: usingBlock,
      isMoving: pf?.isMoving?.() ?? null,
      // 上游没把 path 挂出来,拿得到就记,拿不到记 null(isMoving 已经说了空不空)
      pathLen: Array.isArray(pf?.path) ? pf.path.length : null,
      goalStillMine: pf?.goal === goal,
      // 此刻这张目标记在谁名下(见 goalOwners):"目标被别人换走了"从此在案卷里认得出来
      goalOwner: goalOwnerKind(bot),
      // Mineflayer exposes non-enumerable accessors: serializing the object
      // directly records {}, losing whether swimming actually held jump/forward.
      controlState: bot.controlState ? Object.fromEntries(
        ['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak'].map(key => {
          const value = bot.controlState[key as keyof typeof bot.controlState];
          return [key, typeof value === 'boolean' ? value : null];
        })) : null,
      onGround: e?.onGround ?? null,
      isInWater: e?.isInWater ?? null,
      velocity: e?.velocity
        ? { x: round3(e.velocity.x), y: round3(e.velocity.y), z: round3(e.velocity.z) }
        : null,
      position: e?.position
        ? { x: round3(e.position.x), y: round3(e.position.y), z: round3(e.position.z) }
        : null,
      combatActive: body?.combatActive ?? null,
      environmentOwnerKind: body?.environmentOwnerKind ?? null,
      queueHold: body?.queueHold ?? null,
      frozenTaskId: body?.frozenTaskId ?? null,
      pathPlacementActive: patched.pathPlacementActive ?? 0,
      pathSupportSeq: patched.pathSupportFailure?.seq ?? 0,
      zeroControlMs: extra?.zeroControlMs ?? null,
      lastPathStatus: extra?.lastPathStatus ?? null,
      failedWaypoint: extra?.failedWaypoint ?? null,
      nearbyBlocks,
    },
  });
}

/** 原地打转跳闸时记下的读数:最近到过多远、此刻多远、人在哪、这个"多远"是哪种口径、憋了多久 */
export interface Stall {
  best: number;
  now: number;
  at: Cell;
  /** 距离口径。GoalNearXZ 的 heuristic 只算水平,其余目标算三维直线 */
  metric: DistanceMetric;
  /** 从最近一次进展到跳闸的实际耗时，单位为毫秒。 */
  ms: number;
  /** 跳闸的是哪一档:`work` = 挖/搭那 25 秒档,`idle` = 静止那 10 秒档 */
  gate: 'idle' | 'work';
  /** 这一段里人一格都没挪过(净位移不到 `GOTO_WEDGE_MOVE`) */
  wedged: boolean;
  /** 这一段寻路目标的那一格;拿不到全部三轴时 null(GoalNearXZ 没有 y) */
  leg: Cell | null;
  /** Native motor evidence during this no-progress interval, not inferred from displacement. */
  activity?: 'planning' | 'movement' | 'work';
  /** True when pathfinder kept a non-empty path while holding all movement keys false. */
  zeroControl?: boolean;
}

/** No motor command is a planning/idle observation, not proof of physical
 * immobilization. Unknown accessors stay unknown instead of assuming false. */
export function navigationMotionEvidence(bot: Bot): boolean | null {
  const moving = bot.pathfinder?.isMoving?.();
  const controls = ['forward', 'back', 'left', 'right', 'jump'].map(key =>
    bot.controlState?.[key as keyof typeof bot.controlState]);
  if (moving === true || controls.some(value => value === true)) return true;
  return moving === false && controls.every(value => value === false) ? false : null;
}

export type DistanceMetric = '水平' | '直线';

/** 当前寻路段的目标格；受阻句须区别此格与整个步骤的终点。 */
export function goalCell(goal: InstanceType<typeof goals.Goal>): Cell | null {
  const g = goal as unknown as { x?: unknown; y?: unknown; z?: unknown };
  return typeof g.x === 'number' && typeof g.y === 'number' && typeof g.z === 'number'
    ? { x: g.x, y: g.y, z: g.z }
    : null;
}

/** 寻路目标的距离口径；回执须注明水平或三维直线，不换算。 */
export function goalDistanceMetric(goal: InstanceType<typeof goals.Goal>): DistanceMetric {
  return goal instanceof goals.GoalNearXZ ? '水平' : '直线';
}

/** 到这个距离以内就不能再说「走不过去」:人已经在目标旁边了 */
export const REACHED_NEARBY_BLOCKS = 3;

/** 卡住时报告最近距离、当前距离及是否解卡成功；区分无法走近、已近但够不到和原地未动。 */
export function stallBlocked(bot: Bot, s: Stall, unwedged: number | null = null): SkillBlocked {
  const under = bot.blockAt(new Vec3(s.at.x, s.at.y - 1, s.at.z));
  // 报的是这一次实际憋了多久,不是那个 10 秒常量:钟有静止 10 秒、"正在挖/搭" 25 秒
  // 两档,`GOTO_STALL_MOVE` 每把净位移刷过 8 格就再归零一次,一路能续到两分钟的 deadline。
  // 跳闸档位一并说出来 —— "一直在挖却没更近" 与 "站着没动" 她要换的招不一样。
  const held = fmtDur(s.ms);
  const gate = s.gate === 'work' ? '(这一段一直在挖或搭)' : '';
  // 段的目标不是步的终点:点名这一格,免得同一条回执里两个"目标"指着两处
  const leg = s.leg ? `这一段的落点 ${cellText(s.leg)}` : '这一段的落点';
  const near = s.best <= REACHED_NEARBY_BLOCKS;
  const hint = s.wedged && s.activity !== 'planning' ? sneakEdgeHint(bot) : '';
  // Keep the persistent control out of the short receipt. An old failed leg
  // must not suggest disabling cover for the next, already-active task.
  const persistent = hint && !activeMovementPosture(bot) && effectiveMovementPosture(bot) === 'sneak'
    ? '；仅明确要切回长期默认姿态时用 mc_policy {"posture":"auto"}，单步无需修改' : '';
  const head = s.activity === 'planning'
    ? `寻路暂未形成可执行的行走: ${held} 未观察到行走或移动按键；不能据此判断人物被困或服务器冻结。核对${leg}的高度、落脚支撑与入口，必要时改用已观察到的航点`
    : s.wedged
    ? `钉在原地: ${hint}${held} 一格都没挪动过,${unwedged !== null && unwedged >= UNWEDGE_MOVED
      ? `跳/退解卡挪开了 ${fmtDist(unwedged)} 格,接着走还是没动`
      : unwedged === null ? '尚未执行安全解卡' : '安全解卡未取得有效位移'}；本段没有位移，不等于已证明所有路线不可达`
      + (s.zeroControl ? '（寻路器虽保留路线但未发出移动按键，多因贴边/拐角或头顶低矮碰撞，非玩家冻结）' : '')
    : near
      ? `够不到${leg}: 已经到它旁边(${s.metric} ${fmtDist(s.best)} 格),${held} 没能再靠近一步${gate}`
      : `走不过去: ${held} 没能离${leg}更近一步${gate}`;
  const position = bot.entity?.position;
  const boat = position && s.wedged && s.activity !== 'planning' ? groundedBoatHulls(bot, position, 2)
    .find(candidate => overlapsBoatHull(candidate, position, 0.15))?.entity : undefined;
  let boatNote = '';
  if (boat) {
    const name = boat.name ?? 'boat';
    const where = cellText(boat.position.floored());
    const canRecover = !isChestBoatEntityName(name) && Array.isArray(boat.passengers) && boat.passengers.length === 0
      && !Object.values(bot.entities).some(entity => entity?.vehicle === boat);
    boatNote = `；脚边贴近陆地${zhEntity(name)}的碰撞范围(entityId=${boat.id} 在 ${where})，建议绕开或挪离通道`;
    if (canRecover) boatNote += `；站稳后可点名回收空船 {"skill":"ride","target":"boat","entityId":${boat.id},"recover":true}`;
  }
  const floating = floatingBoatUnderfoot(bot);
  if (floating) boatNote = `；已下船但脚底仍贴浮船顶部(entityId=${floating.entity.id})，下方是水不等于身体浸水。先核实相邻干岸与净空再移步；无落点时可重新乘原船靠低岸，勿在船顶拆船`;
  const perchedPartial = s.activity === 'planning' && position
    && (position.y - Math.floor(position.y)) > 0.05 && (position.y - Math.floor(position.y)) < 0.98
    && bot.blockAt?.(position.floored())?.boundingBox === 'block'
    ? '；当前站在半高/容器方块上，先移到旁边平地或改用二维 [x, z] 寻路'
    : '';
  let legObstruction = '';
  if (s.activity === 'planning' && s.leg && typeof bot.blockAt === 'function') {
    const legFeet = bot.blockAt(new Vec3(s.leg.x, s.leg.y, s.leg.z));
    const legHead = bot.blockAt(new Vec3(s.leg.x, s.leg.y + 1, s.leg.z));
    const legAboveHead = bot.blockAt(new Vec3(s.leg.x, s.leg.y + 2, s.leg.z));
    const legSupport = bot.blockAt(new Vec3(s.leg.x, s.leg.y - 1, s.leg.z));
    if (legFeet?.boundingBox === 'block') {
      const topClear = legHead?.boundingBox === 'empty' && !WATER_BLOCKS.has(legHead.name)
        && legAboveHead?.boundingBox === 'empty' && !WATER_BLOCKS.has(legAboveHead.name);
      legObstruction = `；落点格 ${cellText(s.leg)} 本身是实心${zhName(legFeet.name)}无法站入`
        + (topClear ? `，可改去上方 ${cellText({ x: s.leg.x, y: s.leg.y + 1, z: s.leg.z })}` : '');
    } else if (legHead?.boundingBox === 'block') {
      legObstruction = `；落点头部格 ${cellText({ x: s.leg.x, y: s.leg.y + 1, z: s.leg.z })} 被${zhName(legHead.name)}挡住，净空不足 2 格`;
    } else if (legFeet?.boundingBox === 'empty' && legSupport?.boundingBox === 'empty' && !WATER_BLOCKS.has(legSupport.name)) {
      legObstruction = `；落点下方 ${cellText({ x: s.leg.x, y: s.leg.y - 1, z: s.leg.z })} 是${zhName(legSupport.name)}，缺乏实体落脚支撑`;
    }
  }
  return new SkillBlocked(
    `${head}(最近到过 ${s.metric} ${fmtDist(s.best)} 格,现在 ${s.metric} ${fmtDist(s.now)} 格),` +
    `人在 ${cellText(s.at)},脚下${under ? '是' + zhName(under.name) : '方块未读取'}${legObstruction}${perchedPartial}${boatNote}${persistent}`,
    [], 'local', s.activity === 'planning' ? 'pathfinder-planning-stalled'
      : s.wedged ? 'control-no-progress' : undefined,
  );
}

/** 挖掘在不可达时立即失败，并以 deadline 限制服务端无响应。 */
export function breakPermissionNote(bot: Bot, block: NonNullable<ReturnType<Bot['blockAt']>>): string | null {
  const verdict = (bot as Bot & { cortiBreakVerdict?: (value: typeof block) => 'allowed' | 'protected' | 'unknown' })
    .cortiBreakVerdict?.(block);
  if (verdict !== 'protected' && verdict !== 'unknown') return null;
  if (verdict === 'unknown' && (bot as Bot & { cortiProtectionPreflight?: () => boolean })
    .cortiProtectionPreflight?.() === false) return null;
  const { x, y, z } = block.position;
  return verdict === 'protected'
    ? `服务端标记 (${x}, ${y}, ${z}) 的${zhName(block.name)}受保护，不能挖`
    : `(${x}, ${y}, ${z}) 的破坏权限尚未从服务端同步，先不挖`;
}

export async function digBlock(bot: Bot, target: NonNullable<ReturnType<Bot['blockAt']>>, ctx: SkillContext, deferLedger = false, beforeDispatch?: () => void): Promise<void> {
  const permission = breakPermissionNote(bot, target);
  if (permission) throw new SkillBlocked(permission, [], 'server', 'protection-denied', { completed: 0, remaining: 1, unit: 'cells' });
  // Mineflayer's range check does not test line of sight. The native dig
  // wrapper tests the visible face again at dispatch, including pathfinder digs.
  if (!bot.canDigBlock(target)) {
    throw new SkillBlocked(`够不到${zhName(target.name)}(离得太远或不能挖掘),没挖成`);
  }
  // Honest mining throttle (mining-limiter.ts): short gaps are waited here, long ones are a blocked step.
  await awaitMiningBudget(bot as any, target.name, () => ctx.aborted(), target.hardness);
  if (ctx.aborted()) throw new Aborted(ctx.abortedBy?.() ?? null);
  beforeDispatch?.();
  const budget = Math.max(15_000, bot.digTime(target) * 3);
  let finished = false;
  const guard = setTimeout(() => {
    if (!finished) bot.stopDigging();
  }, budget);
  try {
    await bot.dig(target);
  } catch (err) {
    if (ctx.aborted()) throw new Aborted(ctx.abortedBy?.() ?? null);
    if (err instanceof SkillBlocked) throw err;
    const msg = (err as Error).message;
    if (/digging aborted/i.test(msg)) {
      throw new SkillBlocked(`挖${zhName(target.name)}挖到一半被打断了,这一块没挖完`);
    }
    throw new SkillBlocked(`挖不动${zhName(target.name)}: ${zhErrorText(msg)}`);
  } finally {
    finished = true;
    clearTimeout(guard);
  }
  // 挖掉的那一格若在容器账本上,账跟着划掉——不然几何族试算还会点名一座已经不在的工作台
  if (!deferLedger) ctx.chests?.forget(dimensionOf(bot), target.position);
}

export function findEntity(
  bot: Bot, nameOrType: string, range = 24,
  accept: (entity: NonNullable<Bot['entities'][string]>) => boolean = () => true,
): NonNullable<Bot['entities'][string]> | null {
  const me = bot.entity.position;
  let best: { e: NonNullable<Bot['entities'][string]>; d: number } | null = null;
  for (const id of Object.keys(bot.entities)) {
    const e = bot.entities[id];
    if (!e || e === bot.entity || !e.position) continue;
    const label = e.type === 'player' ? e.username : (e.name ?? '');
    if (label?.toLowerCase() !== nameOrType.toLowerCase() || !accept(e)) continue;
    const d = e.position.distanceTo(me);
    if (d <= range && (!best || d < best.d)) best = { e, d };
  }
  return best?.e ?? null;
}

/**
 * 方块匹配顺序：完整名称、类别前后缀、掉落物反查。
 * 掉落物反查处理 cobblestone 等物品名与来源方块名不一致的情况。
 */
export function matchBlockIds(bot: Bot, name: string): number[] {
  name = registryTargetName(bot, name);
  const byName = bot.registry.blocksByName as Record<string, { id: number; name: string; drops?: unknown[] }>;
  const ids = new Set<number>();
  if (byName[name]) ids.add(byName[name].id);
  const suffix = `_${name}`;
  // A full registry ID is an exact target. Treating spruce_log as a suffix
  // category also selects stripped_spruce_log from player-built structures.
  if (!byName[name]) {
    for (const b of Object.values(byName)) {
      if (name === 'log' && /^stripped_.*_log$/.test(b.name)) continue;
      if (b.name.endsWith(suffix) || b.name.startsWith(`${name}_`)) ids.add(b.id);
    }
  }
  const item = (bot.registry.itemsByName as Record<string, { id: number } | undefined>)[name];
  if (item) {
    for (const b of Object.values(byName)) {
      // drops 在不同版本里是 id 数字或 {drop:id} 对象;概率掉落不在简表,查补充表
      const dropsIt = (b.drops ?? []).some(
        (d) => (typeof d === 'number' ? d : (d as { drop?: number } | null)?.drop) === item.id,
      ) || probabilisticDropsOf(b.name).includes(name);
      if (dropsIt) ids.add(b.id);
    }
  }
  return [...ids];
}

/** 脚下方块挖开后的下落结束前，不读取下一格位置。 */
export async function settleOnGround(bot: Bot, ctx: SkillContext, budgetMs = 5_000): Promise<void> {
  const deadline = Date.now() + budgetMs;
  while (!bot.entity.onGround && Date.now() < deadline) {
    checkAbort(ctx);
    await sleep(100);
  }
}

/** Path nodes are feet-cell coordinates, whereas reach is measured from the
 * actual feet to the target block centre. Use the same boundary throughout a
 * route: an arbitrary two-block goal can keep walking after reach is satisfied,
 * then stall against a chest, wall or ledge before the interaction ever runs. */
export class GoalWithinBlockReach extends goals.GoalNear {
  override isEnd(node: Parameters<InstanceType<typeof goals.GoalNear>['isEnd']>[0]): boolean {
    return Math.hypot(node.x - this.x, node.y - this.y - 0.5, node.z - this.z) <= PLACE_REACH;
  }
}

export function canObserveCellFromFeet(
  bot: Bot,
  feet: { x: number; y: number; z: number },
  target: Cell,
): boolean {
  const eyeHeight = (bot.entity as { eyeHeight?: number } | undefined)?.eyeHeight;
  return interactionBlockVisible(bot, target, {
    x: feet.x + 0.5,
    y: feet.y + (Number.isFinite(eyeHeight) ? eyeHeight! : 1.62),
    z: feet.z + 0.5,
  });
}

/** 从寻路网格节点校验三维距离与真实视线，防止隔泥土/隔墙判定“已到达可交互”。 */
export class GoalVisibleBlockReach extends GoalWithinBlockReach {
  private readonly bot: Bot;
  private readonly target: Cell;

  constructor(bot: Bot, target: Cell, reach = PLACE_REACH) {
    super(target.x, target.y, target.z, reach);
    this.bot = bot;
    this.target = target;
  }

  override isEnd(node: Parameters<InstanceType<typeof goals.GoalNear>['isEnd']>[0]): boolean {
    return super.isEnd(node) && canObserveCellFromFeet(this.bot, node, this.target);
  }
}

/** 挖掘目标方块用的可视可达目标：按眼睛位置到方块中心的距离与真实视线判停，避免站在地板上却因 GoalNear(2) 够不到 y+3/+4 层的屋顶或高墙冲突格。 */
export class GoalVisibleDigReach extends goals.GoalNear {
  private readonly bot: Bot;
  private readonly target: Cell;
  private readonly reach: number;

  constructor(bot: Bot, target: Cell, reach = PLACE_REACH - 0.1) {
    super(target.x, target.y, target.z, reach);
    this.bot = bot;
    this.target = target;
    this.reach = reach;
  }

  override isEnd(node: Parameters<InstanceType<typeof goals.GoalNear>['isEnd']>[0]): boolean {
    const eyeHeight = (this.bot.entity as { eyeHeight?: number } | undefined)?.eyeHeight;
    const eyeY = node.y + (Number.isFinite(eyeHeight) ? eyeHeight! : 1.62);
    const dist = Math.hypot(
      node.x + 0.5 - (this.target.x + 0.5),
      eyeY - (this.target.y + 0.5),
      node.z + 0.5 - (this.target.z + 0.5),
    );
    return dist <= this.reach && canObserveCellFromFeet(this.bot, node, this.target);
  }
}

/** 交互方块（开熔炉/开箱子/工作台/右键方块）前的视线校验：隔着实心块直接拦截并指出遮挡物。 */
export function assertBlockVisibleForInteraction(bot: Bot, c: Cell, actionLabel = '交互'): void {
  if (interactionBlockVisible(bot, c)) return;
  const blocker = firstBlockingBlock(bot, c, true);
  const detail = blocker
    ? `${cellText(c)} 被 (${blocker.cell.x}, ${blocker.cell.y}, ${blocker.cell.z}) 的${zhName(blocker.name)}挡住视线，不能隔墙${actionLabel}；请走到能接触目标方块的位置`
    : `${cellText(c)} 当前视线受阻或所在区块未加载，不能隔墙${actionLabel}；请先走到能接触目标方块的位置`;
  throw new SkillBlocked(detail, [], 'local', 'target-not-visible');
}

// An interaction can reach the right neighbourhood, then fail to expose a
// usable face. Remember only the last failed view, never the item's contents.
// A new task ID (or take vs stow) does not alter this local geometry.
const failedFace = new WeakMap<Bot, { at: number; view: string }>();
function interactionViewKey(bot: Bot, c: Cell): string {
  const world = readWorldIdentity(bot);
  const feet = bot.entity.position.floored();
  const blocker = firstBlockingBlock(bot, c, true);
  return JSON.stringify([world.key, world.revision, feet.toArray(), c.x, c.y, c.z,
    blocker?.cell, blocker?.name, localStallTerrainDigest(bot, feet), localStallTerrainDigest(bot, c)]);
}

/** Reach is normally geometric. Facility callers also require an exposed interaction face. */
export async function reachCell(
  bot: Bot, c: Cell, ctx: SkillContext, options?: { preserveTerrainWhenObstructed?: boolean },
): Promise<void> {
  checkAbort(ctx);
  const me = bot.entity.position;
  const d = Math.hypot(me.x - (c.x + 0.5), me.y - (c.y + 0.5), me.z - (c.z + 0.5));
  const requireVisibleFace = options?.preserveTerrainWhenObstructed === true;
  const visible = !requireVisibleFace || interactionBlockVisible(bot, c);
  if (d <= PLACE_REACH && visible) {
    if (requireVisibleFace) failedFace.delete(bot);
    return;
  }
  const previous = failedFace.get(bot);
  if (requireVisibleFace && !visible && d <= PLACE_REACH && previous) {
    const age = Date.now() - previous.at;
    if (age >= 0 && age < 15_000 && previous.view === interactionViewKey(bot, c)) {
      throw new SkillBlocked(cellText(c) + ' 的站位和遮挡未变，已跳过重复寻路。请先从看得见操作面的另一侧接近，或改查别处。', [], 'local', 'target-not-visible');
    }
    failedFace.delete(bot);
  }
  const initial = readWorldIdentity(bot);
  const goal = requireVisibleFace ? new GoalVisibleBlockReach(bot, c, PLACE_REACH)
    : new GoalWithinBlockReach(c.x, c.y, c.z, PLACE_REACH);
  const release = !visible ? walkOnlyPath(bot) : undefined;
  try {
    await gotoGoal(bot, goal, ctx);
  } catch (err) {
    if (!(err instanceof SkillBlocked) || err.code !== 'pathfinder-planning-stalled'
      || !requireVisibleFace || err.source !== 'local') throw err;
    checkAbort(ctx);
    const sameWorld = () => {
      const here = readWorldIdentity(bot);
      return here.revision === initial.revision && here.key === initial.key;
    };
    const inReach = (p: Vec3) => Math.hypot(p.x - c.x - 0.5, p.y - c.y - 0.5, p.z - c.z - 0.5) <= PLACE_REACH;
    const canAdjust = () => sameWorld() && inReach(bot.entity.position) && bot.entity.onGround
      && !(bot as Bot & {vehicle?: unknown}).vehicle && !bodyInWater(bot);
    if (!canAdjust()) throw err;
    if (!interactionBlockVisible(bot, c)) {
      // One short, walk-only correction. A neighbouring floor must provide
      // actual sight of this exact block, not merely be closer to its centre.
      await tryAlternateEntryStaging(bot, c, ctx, Date.now(), feet =>
        sameWorld() && inReach(feet.offset(0.5, 0, 0.5)) && canObserveCellFromFeet(bot, feet, c));
    }
    checkAbort(ctx);
    if (!canAdjust()) throw err;
    if (!interactionBlockVisible(bot, c)) {
      failedFace.set(bot, { at: Date.now(), view: interactionViewKey(bot, c) });
      assertBlockVisibleForInteraction(bot, c);
    }
  } finally {
    release?.();
  }
  checkAbort(ctx);
  if (requireVisibleFace) {
    assertBlockVisibleForInteraction(bot, c);
    failedFace.delete(bot);
  }
}
