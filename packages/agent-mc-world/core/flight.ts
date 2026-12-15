import { observedBlock } from './perception-sight.ts';
import { onConnectionEnd } from './connection-end.ts';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { SkillBlocked, sleep } from './skill-context.ts';
import { nativeBodyBlockedReason, nativeBodyReadiness, trackNativeFlightControl } from './body-readiness.ts';

interface FlightAbilities {
  flags: number;
  observedAtMs: number;
  flyingSpeed: number;
  speedObserved: boolean;
  requestedFlying?: boolean;
  lastStop?: { reason: string; atMs: number };
  expiresAtMs?: number;
  expiryTimer?: ReturnType<typeof setTimeout>;
}
interface FlightControl {
  physicsEnabled: boolean;
  gravity: number;
  entity: Bot['entity'];
  releaseReadiness?: () => void;
  interrupted?: string;
  mode?: 'input' | 'route';
  direction?: { x: number; y: number; z: number };
  releaseInput?: () => void;
}
export interface FlightState {
  allowed: boolean;
  flying: boolean;
  serverFlying: boolean;
  controlActive: boolean;
  observedAtMs?: number;
  expiresAtMs?: number;
  lastStop?: { reason: string; atMs: number };
  mode: 'ground' | 'hover' | 'input' | 'route';
  direction: { x: number; y: number; z: number } | null;
  abilitySpeed: number | null;
  speedSource: 'server' | 'default';
}
export interface FlightMoveOptions {
  /** End flight on a safe supporting surface. Otherwise retain flight for the next action. */
  land?: boolean;
}
export interface FlightPreview {
  from: [number, number, number];
  at: [number, number, number];
  land: boolean;
  distance: number;
  estimatedDurationMs: number;
  speedSource: 'server' | 'default';
  /** Ability speed is a protocol value; timing describes actual client execution separately. */
  timing: { source: 'nominal' | 'runtime'; tickMs: number; samples: number; observedAtMs: number | null };
  allowed: boolean;
  remainingMs: number | null;
  timeEnough: boolean | null;
}
const abilities = new WeakMap<Bot, FlightAbilities>();
const watchers = new WeakMap<Bot, () => void>();
const controls = new WeakMap<Bot, FlightControl>();
const moving = new WeakSet<Bot>();
const timings = new WeakMap<Bot, { elapsedMs: number; ticks: number; atMs: number }[]>();
const timingEpochs = new WeakMap<Bot, object>();
const bodyEpochs = new WeakMap<Bot, object>();
export const MAX_FLIGHT_DISTANCE = 12;
const FLIGHT_TICK_MS = 50;
const TIMING_MAX_AGE_MS = 5 * 60_000;
const MAX_FLIGHT_MOVE_MS = 10_000;
const DEFAULT_FLYING_SPEED = 0.05;
const HALF_WIDTH = 0.3;
const PLAYER_HEIGHT = 1.8;
const EPSILON = 0.0001;
const HAZARDS = /^(lava|water|magma_block|cactus|fire|soul_fire|campfire|soul_campfire)$/;

/** Permission remains valid until the server revokes it or an adapter supplies an expiry. */
export function watchFlightAbilities(bot: Bot): () => void {
  const existing = watchers.get(bot);if (existing) return existing;
  timingEpochs.set(bot, {});
  bodyEpochs.set(bot, {});
  const onAbilities = (packet: { flags?: number; flyingSpeed?: number }): void => {
    const old = abilities.get(bot);
    const flags = Number(packet.flags ?? 0);
    const speedObserved = !!packet.flyingSpeed && Number.isFinite(packet.flyingSpeed) && packet.flyingSpeed > 0;
    if (!timingEpochs.has(bot) || (speedObserved && old?.flyingSpeed !== packet.flyingSpeed)) {
      timings.delete(bot);
      timingEpochs.set(bot, {});
    }
    const state: FlightAbilities = {
      flags, observedAtMs: Date.now(),
      flyingSpeed: speedObserved ? packet.flyingSpeed! : old?.flyingSpeed ?? DEFAULT_FLYING_SPEED,
      speedObserved: speedObserved || old?.speedObserved === true,
      expiresAtMs: flags & 4 ? old?.expiresAtMs : undefined,
      expiryTimer: flags & 4 ? old?.expiryTimer : undefined,
      lastStop: old?.lastStop,
    };
    abilities.set(bot, state);
    if (!(flags & 4)) {
      if (old?.expiryTimer) clearTimeout(old.expiryTimer);
      releaseFlight(bot, '服务端已收回飞行权限', false);
    } else if (controls.has(bot) && !(flags & 2)) {
      releaseFlight(bot, '服务端已结束当前飞行', false);
    }
  };
  const reset = (): void => {
    bodyEpochs.set(bot, {});
    releaseFlight(bot, '连接或维度已变化', false);
    const state = abilities.get(bot);
    if (state?.expiryTimer) clearTimeout(state.expiryTimer);
    abilities.delete(bot);
    timings.delete(bot);
    timingEpochs.delete(bot);
  };
  const forcedMove = (): void => {
    bodyEpochs.set(bot, {});
    releaseFlight(bot, '服务端修正了位置，已停止飞行移动', true);
  };
  const mount = (): void => {
    bodyEpochs.set(bot, {});
    // Mounting interrupts control, but the same connection keeps its grant
    // and expiry until the server says otherwise.
    releaseFlight(bot, '已乘坐载具，飞行已中断', false);
  };
  const protocol = (phase: string): void => { if (phase === 'configuration') reset(); };
  bot._client.on('abilities', onAbilities);
  bot._client.on('state', protocol);
  bot._client.once('end', disposeClient);
  bot.on('forcedMove', forcedMove);
  bot.on('login', reset);
  bot.on('mount', mount);
  bot.on('respawn', reset);
  bot.on('death', reset);
  const detachEnd = onConnectionEnd(bot, () => dispose());
  function disposeClient() { dispose(); }
  const dispose = () => {
    if (watchers.get(bot) !== dispose) return;
    watchers.delete(bot);
    bot._client.off('abilities', onAbilities);
    bot._client.off('state', protocol);
    bot._client.off('end', disposeClient);
    bot.off('forcedMove', forcedMove);
    bot.off('login', reset);
    bot.off('mount', mount);
    bot.off('respawn', reset);
    bot.off('death', reset);
    detachEnd();
    reset();
  };
  watchers.set(bot, dispose);return dispose;
}

/** A server adapter may provide an explicit deadline. No duration is inferred from a spell name. */
export function setFlightExpiry(bot: Bot, expiresAtMs: number | null): void {
  if (expiresAtMs !== null && !Number.isFinite(expiresAtMs)) throw new Error('飞行到期时间必须是有限时间戳');
  const state = abilities.get(bot);
  if (!state) return;
  if (state.expiryTimer) clearTimeout(state.expiryTimer);
  state.expiryTimer = undefined;
  state.expiresAtMs = expiresAtMs ?? undefined;
  if (expiresAtMs !== null) {
    state.expiryTimer = setTimeout(() => {
      state.expiryTimer = undefined;
      releaseFlight(bot, '已到服务端声明的飞行期限', true);
    }, Math.max(0, expiresAtMs - Date.now()));
    state.expiryTimer.unref?.();
  }
}

export function flightFlags(bot: Bot, now = Date.now()): number {
  const state = abilities.get(bot);
  if (!state) return 0;
  return state.expiresAtMs !== undefined && now >= state.expiresAtMs ? state.flags & ~6 : state.flags;
}

export function flightState(bot: Bot, now = Date.now()): FlightState {
  const state = abilities.get(bot);
  const allowed = !!(flightFlags(bot, now) & 4);
  const flying = allowed && (state?.requestedFlying ?? !!(flightFlags(bot, now) & 2));
  const control = controls.get(bot);
  return {
    allowed, flying,
    serverFlying: !!(state?.flags && state.flags & 2),
    controlActive: controls.has(bot), lastStop: state?.lastStop,
    observedAtMs: state?.observedAtMs, expiresAtMs: state?.expiresAtMs,
    mode: flying ? control?.mode ?? 'hover' : 'ground', direction: control?.direction ?? null,
    abilitySpeed: state?.flyingSpeed ?? null, speedSource: state?.speedObserved ? 'server' : 'default',
  };
}

function releaseFlight(bot: Bot, reason: string, send: boolean): void {
  const control = controls.get(bot);
  if (!control) return;
  control.interrupted = reason;
  control.releaseInput?.();
  control.releaseInput = undefined;
  control.releaseReadiness?.();
  controls.delete(bot);
  bot.physics.gravity = control.gravity;
  bot.physicsEnabled = control.physicsEnabled;
  const state = abilities.get(bot);
  if (state) {
    state.requestedFlying = false;
    state.lastStop = { reason, atMs: Date.now() };
  }
  if (send && ((abilities.get(bot)?.flags ?? 0) & 4)) bot._client.write('abilities', { flags: 0 });
}

/** Restore ordinary physics. Call landFlight first when a controlled landing is required. */
export function stopFlight(bot: Bot): void {
  if (!controls.has(bot)) {
    const state = abilities.get(bot);
    if (flightState(bot).flying) bot._client.write('abilities', { flags: 0 });
    if (state) state.requestedFlying = false;
    return;
  }
  releaseFlight(bot, '飞行已停止', true);
}

/** Recheck after every await, including landing confirmation after ownership is released. */
function assertFlightBody(bot: Bot, epoch: object | undefined, control?: FlightControl, settling = false): void {
  let reason = control?.interrupted && !(settling && control.interrupted === '飞行已停止') ? control.interrupted : null;
  const p = bot.entity?.position;
  reason ||= epoch !== bodyEpochs.get(bot) ? '连接或维度已变化' : null;
  reason ||= !p || ![p.x, p.y, p.z].every(Number.isFinite) ? '身体位置未知，飞行已中断' : null;
  reason ||= control && bot.entity !== control.entity ? '身体实体已变化，飞行已中断' : null;
  reason ||= (bot as Bot & { vehicle?: unknown }).vehicle != null ? '仍在乘坐载具；请先下车再飞行' : null;
  reason ||= bot.health !== undefined && !(bot.health > 0) ? '身体没有有效生命状态，飞行已中断' : null;
  reason ||= bot._client.state !== undefined && bot._client.state !== 'play' ? '连接尚未进入游戏，飞行已中断' : null;
  if (!(settling && nativeBodyReadiness(bot)?.phase === 'waiting-physics')) reason ||= nativeBodyBlockedReason(bot, 'flight');
  if (reason) {
    releaseFlight(bot, reason, false);
    throw new SkillBlocked(reason, [], 'server', 'execution-context-changed');
  }
}

async function awaitFlightPermission(bot: Bot, aborted: () => boolean, epoch: object | undefined): Promise<void> {
  const waitUntil = Date.now() + 2_000;
  while (!(flightFlags(bot) & 4) && Date.now() < waitUntil) {
    if (aborted()) throw new SkillBlocked('飞行任务已取消');
    assertFlightBody(bot, epoch);
    await sleep(FLIGHT_TICK_MS);
  }
  if (aborted()) throw new SkillBlocked('飞行任务已取消');
  assertFlightBody(bot, epoch);
  if (!(flightFlags(bot) & 4)) throw new SkillBlocked('服务端尚未授予飞行能力；先取得飞行许可并查看成功回执');
}

function beginFlight(bot: Bot, epoch: object | undefined): FlightControl {
  assertFlightBody(bot, epoch);
  const current = controls.get(bot);
  if (current) return current;
  const control: FlightControl = { physicsEnabled: bot.physicsEnabled, gravity: bot.physics.gravity, entity: bot.entity };
  const releaseReadiness = trackNativeFlightControl(bot, () => controls.get(bot) === control
    && !control.interrupted && control.entity === bot.entity && control.physicsEnabled === true
    && bot.physicsEnabled === false && bot.physics.gravity === 0 && flightState(bot).flying);
  if (!releaseReadiness) throw new SkillBlocked('原生身体尚未就绪，不能接管飞行');
  control.releaseReadiness = releaseReadiness;
  if (!flightState(bot).flying) bot._client.write('abilities', { flags: 2 });
  abilities.get(bot)!.requestedFlying = true;
  abilities.get(bot)!.lastStop = undefined;
  controls.set(bot, control);
  bot.clearControlStates();
  bot.physicsEnabled = false;
  bot.physics.gravity = 0;
  return control;
}

/** Bounded creative-style input; horizontal axes and vertical input are independent.
 * Uses the existing conservative flight speed, not a full vanilla inertia simulation.
 * Keys are real controller inputs, held only after permission and released by the owner. */
export async function flyWithInput(bot: Bot, durationMs: number,
  aborted: () => boolean, sample: () => void, startInput: () => () => void): Promise<void> {
  if (!bot.entity?.position) throw new SkillBlocked('还没进入世界，不能飞行');
  if (moving.has(bot)) throw new SkillBlocked('另一段飞行移动尚未结束');
  moving.add(bot);
  let control: FlightControl | undefined;
  const epoch = bodyEpochs.get(bot);
  try {
    await awaitFlightPermission(bot, aborted, epoch);
    control = beginFlight(bot, epoch);
    if (aborted()) throw new SkillBlocked('飞行控制已中断');
    control.releaseInput = startInput();
    control.mode = 'input';
    const until = Date.now() + durationMs;
    while (Date.now() < until) {
      if (aborted()) throw new SkillBlocked('飞行控制已中断，保持当前悬停位置');
      assertFlightBody(bot, epoch, control);
      if (!(flightFlags(bot) & 4)) throw new SkillBlocked('服务端飞行许可已结束', [], 'server');
      const tickMs = Math.min(FLIGHT_TICK_MS, until - Date.now());
      if (tickMs <= 0) break;
      const step = Math.min(0.3, abilities.get(bot)!.flyingSpeed * 3) * tickMs / FLIGHT_TICK_MS;
      const key = (name: 'forward' | 'back' | 'left' | 'right' | 'jump' | 'sneak' | 'sprint') => Number(bot.controlState[name] === true);
      const forward = key('forward') - key('back'), left = key('left') - key('right');
      const up = key('jump') - key('sneak'), yaw = bot.entity.yaw;
      const horizontal = Math.max(1, Math.hypot(forward, left));
      const boost = key('sprint') && forward > 0 ? 2 : 1;
      const offset = new Vec3((-Math.sin(yaw) * forward - Math.cos(yaw) * left) / horizontal * step * boost,
        up * step, (-Math.cos(yaw) * forward + Math.sin(yaw) * left) / horizontal * step * boost);
      control.direction = { x: offset.x / tickMs * 1000, y: offset.y / tickMs * 1000, z: offset.z / tickMs * 1000 };
      // Sweep every small interval: sprint must not tunnel through thin shapes.
      const from = bot.entity.position.clone(), segments = Math.max(1, Math.ceil(offset.norm() / 0.1));
      for (let i = 1; i <= segments; i++) {
        const next = from.plus(offset.scaled(i / segments));
        const obstruction = spaceObstruction(bot, next);
        if (obstruction) throw new SkillBlocked(`直接飞行受阻：${obstruction}；已停止移动并悬停`);
      }
      bot.entity.velocity = new Vec3(0, 0, 0);
      bot.entity.onGround = false;
      bot.entity.position = from.plus(offset);
      await sleep(tickMs);
      sample();
    }
    control.releaseInput?.();
    control.releaseInput = undefined;
    control.mode = undefined;
    control.direction = undefined;
    await sleep(150);
    sample();
    if (aborted()) throw new SkillBlocked('飞行控制已中断');
    assertFlightBody(bot, epoch, control);
    if (!(flightFlags(bot) & 4)) throw new SkillBlocked('服务端飞行许可已结束', [], 'server');
  } finally {
    if (control) {
      control.releaseInput?.();
      control.releaseInput = undefined;
      control.mode = undefined;
      control.direction = undefined;
    }
    moving.delete(bot);
  }
}

function collisionShapes(block: NonNullable<ReturnType<Bot['blockAt']>>): number[][] {
  return block.shapes ?? (block.boundingBox === 'block' ? [[0, 0, 0, 1, 1, 1]] : []);
}

function spaceObstruction(bot: Bot, pos: Vec3): string | undefined {
  const min = [pos.x - HALF_WIDTH + EPSILON, pos.y + EPSILON, pos.z - HALF_WIDTH + EPSILON];
  const max = [pos.x + HALF_WIDTH - EPSILON, pos.y + PLAYER_HEIGHT - EPSILON, pos.z + HALF_WIDTH - EPSILON];
  // Shapes can extend outside their cell (fences and walls are 1.5 blocks high).
  for (let x = Math.floor(min[0]); x <= Math.floor(max[0]); x++) {
    for (let y = Math.floor(min[1]) - 1; y <= Math.floor(max[1]); y++) {
      for (let z = Math.floor(min[2]); z <= Math.floor(max[2]); z++) {
        const block = bot.blockAt(new Vec3(x, y, z));
        const at = `(${x},${y},${z})`;
        if (!block) return `有未加载区域 @ ${at}`;
        if (y >= Math.floor(min[1]) && HAZARDS.test(block.name)) return `有危险方块或液体 ${block.name} @ ${at}`;
        for (const shape of collisionShapes(block)) {
          if (min[0] < x + shape[3] && max[0] > x + shape[0]
            && min[1] < y + shape[4] && max[1] > y + shape[1]
            && min[2] < z + shape[5] && max[2] > z + shape[2]) return `有碰撞方块 ${block.name} @ ${at}`;
        }
      }
    }
  }
  return undefined;
}

function openForPlayer(bot: Bot, pos: Vec3): boolean {
  return spaceObstruction(bot, pos) === undefined;
}

function routeObstruction(bot: Bot, positions: Vec3[]): string | undefined {
  for (const pos of positions) {
    const obstruction = spaceObstruction(bot, pos);
    if (obstruction) return obstruction;
  }
  return undefined;
}

/** Only refuse a visible, loaded air cell. Terrain outside sight, partial blocks
 * and hazardous footing are still checked by the actual flight planner. */
export function missingLandingFloor(bot: Bot, cell: readonly unknown[]): boolean {
  if (cell.length !== 3 || !cell.every(Number.isSafeInteger) || typeof bot.blockAt !== 'function') return false;
  const [x,y,z] = cell as [number,number,number];
  const below = new Vec3(x, y - 1, z);
  return observedBlock(bot, below) && /^(?:minecraft:)?(?:cave_|void_)?air$/.test(bot.blockAt(below, false)?.name ?? '');
}

function hasSupport(bot: Bot, pos: Vec3): boolean {
  const block = bot.blockAt(new Vec3(Math.floor(pos.x), Math.floor(pos.y - EPSILON), Math.floor(pos.z)));
  if (!block || HAZARDS.test(block.name)) return false;
  const x = pos.x - Math.floor(pos.x), z = pos.z - Math.floor(pos.z);
  const localY = pos.y - Math.floor(pos.y - EPSILON);
  return collisionShapes(block).some(shape => Math.abs(shape[4] - localY) < 0.01
    && x >= shape[0] && x <= shape[3] && z >= shape[2] && z <= shape[5]);
}

function flightPositions(start: Vec3, waypoints: Vec3[], step: number): Vec3[] {
  let distance = 0;
  let previous = start;
  for (const point of waypoints) { distance += previous.distanceTo(point); previous = point; }
  if (Math.ceil(distance / step) * FLIGHT_TICK_MS > MAX_FLIGHT_MOVE_MS) return [];
  const out: Vec3[] = [];
  let from = start;
  for (const to of waypoints) {
    const steps = Math.ceil(from.distanceTo(to) / step);
    for (let i = 1; i <= steps; i++) out.push(from.clone().add(to.minus(from).scaled(i / steps)));
    from = to;
  }
  return out;
}

function flightRoute(bot: Bot, start: Vec3, target: Vec3): Vec3[] {
  // Preserve the client's conservative rate; this is not full vanilla inertia physics.
  const step = Math.min(0.3, (abilities.get(bot)?.flyingSpeed ?? DEFAULT_FLYING_SPEED) * 3);
  const direct = flightPositions(start, [target], step);
  let obstruction = routeObstruction(bot, direct);
  if ((direct.length || start.distanceTo(target) < EPSILON) && !obstruction) return direct;
  for (const rise of [0, 0.5, 1, 2]) {
    const y = Math.max(start.y, target.y) + rise;
    const route = flightPositions(start, [new Vec3(start.x, y, start.z), new Vec3(target.x, y, target.z), target], step);
    if (!route.length) continue;
    const blocked = routeObstruction(bot, route);
    if (!blocked) return route;
    obstruction ??= blocked;
  }
  if (obstruction) throw new SkillBlocked(`飞行路径${obstruction}；请核对这处身体空间并选择能绕开的路径`);
  throw new SkillBlocked(`按服务端飞行速度，候选路径均超过单段 ${MAX_FLIGHT_MOVE_MS / 1000} 秒的移动时限；请缩短这段路径`);
}

function flightPlan(bot: Bot, start: Vec3, target: Vec3, options: FlightMoveOptions): Vec3[] {
  if (![target.x, target.y, target.z].every(Number.isFinite)) throw new SkillBlocked('飞行目标坐标必须是有限数字');
  const distance = start.distanceTo(target);
  if (distance > MAX_FLIGHT_DISTANCE) throw new SkillBlocked(flightDistanceNote(start, target));
  if (options.land && !hasSupport(bot, target)) throw new SkillBlocked('飞行目标下方没有已加载的安全落脚方块；当前 land:true 要求落地；空中悬停用 land:false，落地须选已核实的平台');
  const targetObstruction = spaceObstruction(bot, target);
  if (targetObstruction) throw new SkillBlocked(`飞行目标空间${targetObstruction}`);
  return flightRoute(bot, start, target);
}

function flightDistanceNote(start: Vec3, target: Vec3): string {
  return `客户端飞行单段最多 ${MAX_FLIGHT_DISTANCE} 格；目标的三维直线距离 ${start.distanceTo(target)} 格；`
    + `实际起点 (${start.x},${start.y},${start.z})。整段飞行试算可用 subdivide:true 自动分段并返回连续步骤，`
    + '总航程另由服务端实际许可、速度和期限决定，须核对总耗时';
}

function flightTiming(bot: Bot): FlightPreview['timing'] {
  const recent = (timings.get(bot) ?? []).filter(sample => Date.now() - sample.atMs <= TIMING_MAX_AGE_MS);
  const ticks = recent.reduce((sum, sample) => sum + sample.ticks, 0);
  const elapsed = recent.reduce((sum, sample) => sum + sample.elapsedMs, 0);
  return { source: ticks ? 'runtime' : 'nominal',
    tickMs: ticks ? Math.max(FLIGHT_TICK_MS, Math.ceil(elapsed / ticks * 10) / 10) : FLIGHT_TICK_MS,
    samples: ticks, observedAtMs: recent.at(-1)?.atMs ?? null };
}

function flightDurationMs(bot: Bot, ticks: number): number {
  return Math.ceil(ticks * flightTiming(bot).tickMs) + 500;
}

function recordFlightTiming(bot: Bot, elapsedMs: number, ticks: number): void {
  if (ticks < 5) return;
  const now = Date.now();
  const recent = (timings.get(bot) ?? []).filter(sample => now - sample.atMs <= TIMING_MAX_AGE_MS);
  recent.push({ elapsedMs, ticks, atMs: now });
  timings.set(bot, recent.slice(-4));
}

/** Inspect loaded geometry from the observed or explicitly projected origin without side effects. */
export function previewFlight(bot: Bot, targetAt: { x: number; y: number; z: number },
  options: FlightMoveOptions = {}, origin?: { x: number; y: number; z: number }): FlightPreview {
  if (!bot.entity?.position) throw new SkillBlocked('还没进入世界，不能试算飞行');
  const from = origin ?? bot.entity.position;
  const start = new Vec3(from.x, from.y, from.z);
  const target = new Vec3(targetAt.x, targetAt.y, targetAt.z);
  const route = flightPlan(bot, start, target, options);
  const state = flightState(bot);
  const remainingMs = state.expiresAtMs === undefined ? null : Math.max(0, state.expiresAtMs - Date.now());
  const estimatedDurationMs = flightDurationMs(bot, route.length);
  return {
    from: [start.x, start.y, start.z], at: [target.x, target.y, target.z],
    land: options.land === true, distance: start.distanceTo(target), estimatedDurationMs,
    speedSource: abilities.get(bot)?.speedObserved ? 'server' : 'default', allowed: state.allowed, remainingMs,
    timing: flightTiming(bot),
    timeEnough: state.allowed && remainingMs !== null ? remainingMs >= estimatedDurationMs : null,
  };
}

/** Exact feet coordinates support takeoff, ascent, descent and an airborne building/viewing position. */
export async function flyToPosition(bot: Bot, targetAt: { x: number; y: number; z: number },
  aborted: () => boolean, options: FlightMoveOptions = {}): Promise<string> {
  if (!bot.entity?.position) throw new SkillBlocked('还没进入世界，不能飞行');
  if (![targetAt.x, targetAt.y, targetAt.z].every(Number.isFinite)) throw new SkillBlocked('飞行目标坐标必须是有限数字');
  if (moving.has(bot)) throw new SkillBlocked('另一段飞行移动尚未结束');
  moving.add(bot);
  let control: FlightControl | undefined;
  let elapsedTickMs = 0;
  let ticks = 0;
  let timingEpoch: object | undefined;
  const epoch = bodyEpochs.get(bot);
  try {
    assertFlightBody(bot, epoch);
    const target = new Vec3(targetAt.x, targetAt.y, targetAt.z);
    let start = bot.entity.position.clone();
    let distance = start.distanceTo(target);
    if (distance > MAX_FLIGHT_DISTANCE) {
      if (!(flightFlags(bot) & 4)) {
        throw new SkillBlocked(
          `服务端尚未授予飞行能力，且${flightDistanceNote(start, target)}；当前无飞行许可时不要反复缩短距离重试 flight，请改用走路、梯子或垫脚方块`,
        );
      }
      throw new SkillBlocked(flightDistanceNote(start, target));
    }
    if (options.land && !hasSupport(bot, target)) throw new SkillBlocked('飞行目标下方没有已加载的安全落脚方块；当前 land:true 要求落地；空中悬停用 land:false，落地须选已核实的平台');
    await awaitFlightPermission(bot, aborted, epoch);
    start = bot.entity.position.clone();
    distance = start.distanceTo(target);
    if (distance > MAX_FLIGHT_DISTANCE) throw new SkillBlocked(`等待飞行许可时位置已变化；${flightDistanceNote(start, target)}`);
    const route = flightPlan(bot, start, target, options);
    const expiresAt = abilities.get(bot)?.expiresAtMs;
    if (expiresAt !== undefined && expiresAt - Date.now() < flightDurationMs(bot, route.length)) {
      throw new SkillBlocked('服务端声明的飞行剩余时间不足以抵达目标；先就近落地');
    }
    if (aborted()) throw new SkillBlocked('飞行任务已取消');
    control = beginFlight(bot, epoch);
    control.mode = 'route';
    timingEpoch = timingEpochs.get(bot);
    for (const pos of route) {
      const tickAtMs = Date.now();
      if (aborted()) throw new SkillBlocked('飞行任务已取消，保持当前位置悬停；可调用落地');
      assertFlightBody(bot, epoch, control);
      if (!(flightFlags(bot) & 4)) throw new SkillBlocked('服务端飞行许可已结束', [], 'server');
      const obstruction = spaceObstruction(bot, pos);
      if (obstruction) throw new SkillBlocked(`途中空间发生变化：${obstruction}；已停止移动并悬停`);
      bot.entity.velocity = new Vec3(0, 0, 0);
      bot.entity.onGround = false;
      const delta = pos.minus(bot.entity.position);
      control.direction = { x: delta.x * 20, y: delta.y * 20, z: delta.z * 20 };
      bot.entity.position = pos;
      await sleep(FLIGHT_TICK_MS);
      elapsedTickMs += Date.now() - tickAtMs;
      ticks++;
    }
    // Position packets continue through Mineflayer with local gravity simulation disabled.
    control.mode = undefined;
    control.direction = undefined;
    await sleep(150);
    if (aborted()) throw new SkillBlocked('飞行任务已取消，保持当前位置悬停；可调用落地');
    assertFlightBody(bot, epoch, control);
    if (!(flightFlags(bot) & 4)) throw new SkillBlocked('服务端飞行许可已结束', [], 'server');
    if (bot.entity.position.distanceTo(target) > 0.4) throw new SkillBlocked('服务端未接受飞行目标位置', [], 'server');
    if (options.land) {
      if (!hasSupport(bot, bot.entity.position)) throw new SkillBlocked('落脚支撑已变化，保持悬停；请换一个落脚点');
      stopFlight(bot);
      // Restoring gravity is not evidence of landing; allow real collision ticks to settle.
      const restoredAt = Date.now(), until = restoredAt + 750;
      let stable = 0;
      while (Date.now() < until && stable < 2) {
        if (aborted()) throw new SkillBlocked('落地确认已取消；重新核对当前位置');
        assertFlightBody(bot, epoch, control, true);
        if (bot.entity.position.distanceTo(target) > 0.7 || !hasSupport(bot, bot.entity.position)) {
          throw new SkillBlocked('落地时位置或支撑发生变化，尚未确认站稳');
        }
        const body = nativeBodyReadiness(bot);
        const settled = !body || body.phase === 'ready' && body.physicsAt !== null && body.physicsAt > restoredAt;
        stable = bot.entity.onGround && settled ? stable + 1 : 0;
        await sleep(FLIGHT_TICK_MS);
      }
      assertFlightBody(bot, epoch, control, true);
      if (aborted()) throw new SkillBlocked('落地确认已取消；重新核对当前位置');
      if (stable < 2) throw new SkillBlocked('已恢复重力，但尚未确认在平台站稳；重新观察后再行动');
    }
    const actual = bot.entity.position;
    return `${options.land ? '飞到平台并落地' : '飞到目标并悬停'}，实际在 (${actual.x.toFixed(1)},${actual.y.toFixed(1)},${actual.z.toFixed(1)})`;
  } finally {
    // Excludes permission waits, model latency and settling. Completed ticks from
    // an interrupted leg still measure the scheduler; an unstarted leg does not.
    if (timingEpoch && timingEpoch === timingEpochs.get(bot)) recordFlightTiming(bot, elapsedTickMs, ticks);
    if (control && controls.get(bot) === control) { control.mode = undefined; control.direction = undefined; }
    moving.delete(bot);
  }
}

export async function flyToLanding(bot: Bot, cell: { x: number; y: number; z: number }, aborted: () => boolean): Promise<string> {
  return flyToPosition(bot, { x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5 }, aborted, { land: true });
}

/** A walking/jumping sample without support is not permission to take over flight. */
export function unsupportedLanding(bot: Bot): string | null {
  const state = flightState(bot);
  return state.allowed || state.controlActive ? null
    : '当前没有飞行权限。land 只用于许可飞行降落；步行跳跃、上下坡时短暂未接地由正常物理处理。';
}

/** Land vertically on the first safe loaded surface below the current flight position. */
export async function landFlight(bot: Bot, aborted: () => boolean): Promise<string> {
  assertFlightBody(bot, bodyEpochs.get(bot));
  if (aborted()) throw new SkillBlocked('飞行任务已取消');
  if (!bot.entity?.position) throw new SkillBlocked('还没进入世界，不能落地');
  const start = bot.entity.position;
  if (hasSupport(bot, start) && openForPlayer(bot, start)) {
    if (controls.has(bot)) return flyToPosition(bot, start, aborted, { land: true });
    const wasFlying = flightState(bot).flying === true;
    stopFlight(bot);
    return `已在安全地面 (${start.x.toFixed(1)},${start.y.toFixed(1)},${start.z.toFixed(1)})`
      + (wasFlying ? '' : '（当前未开启飞行，步行下台阶或踩雪层无需调用 land）');
  }
  const unavailable = unsupportedLanding(bot);
  if (unavailable) throw new SkillBlocked(unavailable);
  for (let y = Math.floor(start.y); y >= Math.floor(start.y - MAX_FLIGHT_DISTANCE); y--) {
    const block = bot.blockAt(new Vec3(Math.floor(start.x), y, Math.floor(start.z)));
    if (!block || HAZARDS.test(block.name)) break;
    const tops = collisionShapes(block).map(shape => y + shape[4]).sort((a, b) => b - a);
    for (const top of tops) {
      const target = new Vec3(start.x, top, start.z);
      if (top > start.y + EPSILON || !hasSupport(bot, target) || !openForPlayer(bot, target)) continue;
      return flyToPosition(bot, target, aborted, { land: true });
    }
  }
  throw new SkillBlocked('下方没有已加载的安全落点；保持悬停，先移动到附近平台');
}
