/**
 * 自保反射层（岩浆/火焰/溺水/窒息/深坠/受击），从 executor.ts 拆出独立维护。
 * 不经 LLM，由心跳与伤害监听驱动，通过 Executor 提供的队列租约回调协作。
 */
import type { Bot } from 'mineflayer';
import pathfinderPkg from 'mineflayer-pathfinder';
import { nativeBodyReadiness } from './body-readiness.ts';
import { localHazardExit } from './hazard-exit.ts';
import { progressingSwim } from './swim-route.ts';
import { ascentShoulderOffset, findWaterReflexBankCell, findWaterReflexBreathingCell } from './water-reflex-route.ts';
import { breathingReadout } from './breathing.ts';
import { headWaterObservation } from './water-observation.ts';
import { unresolvedImpact } from './damage-attribution.ts';
import { nativeEntityTrace } from './entity-native-state.ts';
import { observeDamage, type DamageEvidence } from './damage-evidence.ts';
import { Vec3 } from 'vec3';
import { eyeObstruction } from './eye-obstruction.ts';
import { readFallRecoverySurface } from './fall-recovery.ts';
import { clearNavigationDrop, hasApprovedNavigationDrop } from './navigation-fall.ts';
import type { Logger } from './support/host-contract.ts';
import type { MinecraftLog } from './log.ts';
import { type Cell } from './geometry.ts';
import { zhEntity, zhName } from './names.ts';
import { canSeeEntity, ESCAPE_SAFE_GAP, bodyInWater, findEscapeCell, hazardTouch, hazardsWithin, headInWater, nearestHazard, WATER_BLOCKS, type HazardCell } from './terrain.ts';
import { isGravityBlock, type OnHurtMode } from './policy.ts';
import { nudgeWaterCenter, waterControlActive } from './skills-control.ts';
import { fireRoutes, fireRouteGeometryCurrent, intentionalFireCrossing, type FireRoute } from './fire-route.ts';
import { sleep } from './skill-context.ts';
import { LIQUIDS, blockAtCell, cellKeyOf, cellText, feetOf } from './cell-facts.ts';
import { invCount } from './inventory.ts';
import { dimensionOf } from './cell-facts.ts';
import { fmtDur } from './receipt.ts';
import { clearEscapeGoalOwner, dropGoal, escapeIntent, gotoGoal, onEscapeGoal, goalOwnerOf, levelTravelGoal, releaseBody, setOwnedGoal, passiveWaterAscentBlocked, syncPassiveWaterAscent } from './travel.ts';
import { MELEE_REACH, STRAFE_MS, aimAt, attackCooldownMs, bestWeapon, meleeSwing, pressMelee, releaseMelee } from './melee.ts';
import { deferredPlayerContact, inPlayerRound } from './sparring.ts';
import { USE_SETTLE_MS, aimThenUse } from './skills-interact.ts';
import { hasDryFooting } from './skills-build.ts';
import { botMaxHealth } from './entity-threat.ts';
import type { QueueHoldToken, QueueResumeResult, TaskReport } from './executor.ts';

const { goals } = pathfinderPkg;

/** 反射层的阈值与开关。一律现读,控制台热改即生效。 */
export interface ReflexOptions {
  getBot: () => Bot | null;
  report: (r: TaskReport) => void;
  log: Logger;
  /** 低血等不可恢复接管仍走破坏性抢占。 */
  preempt: (reason: string) => void;
  /** 岩浆、溺水和窒息接管时冻结任务断点与队列。 */
  pauseEnvironment: (reason: string) => QueueHoldToken | null;
  /** 所有环境危险清除并稳定落脚后恢复冻结断点。 */
  resumeEnvironment: (token: QueueHoldToken) => QueueResumeResult;
  /** Nonfreezing fire recovery can finish while a checkpoint waits on its movement. */
  onBurningRecovered?: (bot: Bot) => void;
  /** 深坠落只终止当前危险任务，排队与冻结计划继续保留。 */
  stopFallTask: (reason: string) => QueueHoldToken | null;
  /** 深坠落结束并满足安全恢复条件后，释放对应队列租约。 */
  resumeAfterFall: (token: QueueHoldToken) => boolean;
  /** 执行器的当前任务正在逃(flee/surface/战斗撤退):受击反应整个让路,不添乱 */
  escapeActive?: () => boolean;
  /** 受击是否反击(关掉则反射不还手,打不打由主脑决定) */
  fightBack: () => boolean;
  /** 反击时生命低于此值改为脱离战斗 */
  fleeHealth: () => number;
  /** 受击时的自主处理模式。 */
  onHurtMode?: () => OnHurtMode;
  /** 水中受困 90 秒后是否允许自动传送脱困。 */
  waterTrapEscape?: () => boolean;
  /** 深坠落 >=6 格是否自动停任务并冻结队列。 */
  fallStop?: () => boolean;
  /** 低血脱离前可尝试不占用身体的服务端防护技能。 */
  onLowHealth?: (bot: Bot) => void;
  /** 持续找不到岸且水平位置未推进时，由 World 执行安全落点逃逸。 */
  onWaterTrap?: () => void;
  /** 两次受击反应之间的最短间隔(秒) */
  reactCooldownSec: () => number;
  /** Legacy combined switch; retained for callers that do not provide emergencyDrown. */
  antiDrown: () => boolean;
  /** Critical oxygen rescue, independent of passive surface swimming. */
  emergencyDrown?: () => boolean;
  /** 挨烧就跑(岩浆、火);关掉则连手动冲刺一起松手 */
  antiLava: () => boolean;
  /** 执行器手上正在跑的任务;灭火找水不在它跑的时候抢身体 */
  currentTask?: () => { id: number; label: string } | null;
  /**
   * 战斗会话接手受击:返回 true = 会话开打/已在打(反射不再自己抡,也不用
   * 反应冷却);false = 会话进不了场(关着/冷却/环境自保),退回反射的降级行为。
   */
  taskHurt?: (attackerId: number, name: string) => boolean;
  combatHurt?: (attackerId: number, name: string, projectile?: boolean, sourceType?: string | null) => boolean;
  /** World 日志;不给就不记 */
  diag?: MinecraftLog;
}

/**
 * 挨烧与防溺水逐心跳检查；受击挂钩按 SLOW_EVERY 分频。
 */
const REFLEX_TICK_MS = 200;

/** 逃跑方向:背对危险格的水平反方向,取 6 格远处一个供 lookAt 用的瞄点 */
function awayFrom(p: { x: number; y: number; z: number }, hazard: { x: number; y: number; z: number }): Vec3 {
  const dx = p.x - (hazard.x + 0.5);
  const dz = p.z - (hazard.z + 0.5);
  const len = Math.hypot(dx, dz);
  // 正正好站在危险格中心(陷进去了):没有方向可言,随便挑一个走出去
  if (len < 1e-6) return new Vec3(p.x + 6, p.y + 1.6, p.z);
  return new Vec3(p.x + (dx / len) * 6, p.y + 1.6, p.z + (dz / len) * 6);
}
const SLOW_EVERY = 5;

/**
 * 会把人埋住并持续窒息的下落方块。比 `isGravityBlock` 窄:铁砧/龙蛋/钟乳石也会掉,
 * 但不是整方块,压不出窒息伤害,挖它们脱不了困。
 */
function isSuffocatingFaller(name: string): boolean {
  return name === 'sand' || name === 'red_sand' || name === 'gravel'
    || name === 'suspicious_sand' || name === 'suspicious_gravel'
    || name.endsWith('_concrete_powder');
}

/** 原版摔落伤害从超过 3 格起算;落体记录用同一条线,免得每次跳跃都记一笔 */
const FALL_DAMAGE_BLOCKS = 3;
/** 超过这段落差后，原任务落点与路径前提均已失效。 */
const FALL_TASK_STOP_BLOCKS = 6;
/** 连续稳定三次以上心跳才交还队列，过滤边缘触地与史莱姆反弹。 */
const FALL_SAFE_FOOTING_MS = 600;
/** 环境与深坠冻结租约各自的超时阈值；到期释放对应槽并报告现场，另一槽仍可保持队列冻结。 */
const HOLD_WATCHDOG_MS = 60_000;
/**
 * 反射自己下的逃生目标允许零推进多久。
 *
 * 这三条路(登岸、逃岩浆、低血脱离)都是裸 `setGoal`,不经 `gotoGoal`,没有 deadline
 * 也没有收尾校验;而空路径之后寻路器的 `pathUpdated` 闩锁让它**永不重算**——
 * 目标一旦不可达就是死等。到点撤销目标,交回各反射自己的重试节奏重下。
 */
const ESCAPE_STALL_MS = 5_000;
/** 与 FALL_SAFE_MOVE 同口径:小于这个数的位移是站桩时的抖动,不算推进 */
const ESCAPE_STALL_MOVE = 0.08;
/** Collision bobbing in water can exceed eight centimetres without leaving the same block. */
const DROWN_STALL_MOVE = 0.5;
/** A looping route must expire even when repeated sideways motion resets its progress clock. */
const DROWN_ROUTE_MAX_MS = 45_000;
// More than a normal bank hop. A landing below a rising water column
// must not keep steering a swimmer back over the same drop.
const DROWN_BANK_OVERSHOOT = 2.5;
const WATER_TRAP_MS = 90_000;
// A confirmed pair of drowning hits must not wait out the slow no-damage
// keepalive. Re-scan the escape routes before escalating even in this case.
const DROWN_HIT_WINDOW_MS = 12_000;
const DROWN_ROUTE_INTERVAL_MS = 8_000;
const DROWN_KEEPALIVE_INTERVAL_MS = 32_000;
const DROWN_KEEPALIVE_MISSES = 3;
const WATER_TRAP_MOVE = 3;
const FALL_SAFE_MOVE = 0.08;

export class Reflexes {
  private timer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;
  private busyFighting = false;
  private lastHurtReactAt = 0;
  private ticks = 0;
  private unobserveDamage: (() => void) | null = null;
  private deathHandler: (() => void) | null = null;
  private hookedBot: Bot | null = null;
  private environmentHold: QueueHoldToken | null = null;
  /** 当前环境租约起租时刻；0 表示没有计时中的环境租约。 */
  private environmentHoldSince = 0;
  /** 看门狗强制解冻过这一轮环境危机:危机彻底解除前不再重新冻结队列。 */
  private environmentForfeited = false;
  /** 执行器单边清空了冻结两槽(mc_stop 等):下一拍要为仍在的危机重申一张新租约。 */
  private environmentHoldStale = false;
  private environmentSafe: {
    since: number;
    at: { x: number; y: number; z: number };
  } | null = null;
  /** 反射自己下的逃生目标:哪条反射下的、什么目标、上次见到推进是什么时候、当时人在哪 */
  private escapeGoal: {
    kind: 'drown' | 'lava' | 'burn' | 'flee';
    goal: InstanceType<typeof goals.Goal>;
    since: number;
    startedAt: number;
    at: { x: number; y: number; z: number };
    /** 目标格(登岸/换气点/灭火的水):零推进撤销后进本轮的排除集,不再重选 */
    target?: Cell;
    drownPhase?: 'breathing' | 'landing';
  } | null = null;
  /** 传送在飞到此刻为止;见 abandonEscapeGoal */
  private goalHoldUntil = 0;

  constructor(private readonly opts: ReflexOptions) {}

  /** 环境自保正在进行：战斗会话据此让位、也不进场。 */
  get envActive(): boolean {
    return this.environmentOwnerKind !== null;
  }

  /** 影子全身租约与战斗让位共用的当前环境 owner。 */
  get environmentOwnerKind(): 'lava' | 'drown' | 'suffocation' | null {
    if (this.lavaEscape !== null) return 'lava';
    if (this.drowning) return 'drown';
    if (this.buried !== null) return 'suffocation';
    return null;
  }

  start(): void {
    const bot=this.opts.getBot();if(bot?.entity)this.hookHurt(bot);
    if (this.timer) return;
    this.stopped = false;
    this.timer = setInterval(() => this.tick(), REFLEX_TICK_MS);
  }

  /** Synchronously apply updated reflex policy switches, releasing held bodies/queues immediately when turned off. */
  syncPolicy(): void {
    const bot = this.opts.getBot();
    if (!bot?.entity) return;
    if (!this.drownRescueEnabled()) this.endDrown(bot);
    if (!this.opts.antiLava()) this.disableLava(bot);
    if (this.opts.fallStop?.() === false && this.fall?.stopped) {
      const resumed = this.fall.hold !== null && this.opts.resumeAfterFall(this.fall.hold);
      this.fall = null;
      if (resumed) {
        this.opts.diag?.write({ lane: 'reflex', event: 'fall-policy-off', msg: 'fallStop 已关闭，释放深坠队列冻结' });
      }
    }
    syncPassiveWaterAscent(bot);
  }

  /** Called only after an external queue hold is installed, so releasing old reflex holds cannot resume work. */
  inhibit(): void {
    const environment = this.environmentHold, fall = this.fall?.hold;
    this.stop();
    if (environment) this.opts.resumeEnvironment(environment);
    if (fall) this.opts.resumeAfterFall(fall);
  }

  stop(): void {
    this.stopped = true;
    this.endCentering?.();
    this.endCentering = undefined;
    this.lastCentering = -Infinity;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    // 停在逃跑中途:方向键留在按下状态,人会一直朝那边走
    const bot = this.opts.getBot();
    if (bot?.entity && this.lavaEscape !== null && !this.lavaEscape.handedOff) this.releaseDash(bot);
    this.lavaEscape = null;
    this.failedHazard = null;
    this.fireWithoutExit = null;
    this.burning = null;
    if (bot?.entity && this.buried !== null) bot.setControlState('jump', false);
    this.buried = null;
    this.rescuedSurfaceBot = null;
    this.drowning = false;
    this.drownProbe = null;
    this.drownKeepaliveReported = false;
    this.waterTrap = null;
    this.environmentHold = null;
    this.environmentHoldSince = 0;
    this.environmentForfeited = false;
    this.environmentHoldStale = false;
    this.environmentSafe = null;
    this.escapeGoal = null;
    // 反射停了就不再有"正在救命的目标",登记必须跟着撤,否则 releaseBody 会一直
    // 认为那张还归反射用、谁也撤不掉它
    if (bot) clearEscapeGoalOwner(bot);
    this.fall = null;
    this.fallBot = null;
    this.unobserveDamage?.();
    this.unobserveDamage = null;
    if (this.hookedBot && this.deathHandler) {
      this.hookedBot.removeListener('death', this.deathHandler as never);
    }
    this.hookedBot = null;
  }

  private tick(): void {
    if (this.stopped) return;
    const bot = this.opts.getBot();
    if (!bot?.entity) return;
    const slow = this.ticks++ % SLOW_EVERY === 0;
    if (slow) this.hookHurt(bot);
    // The entity and oxygen metadata survive the death/respawn delay. They do
    // not authorize a new rescue while Mineflayer still reports a dead body.
    if ((bot as Bot & { isAlive?: boolean }).isAlive === false || bot.health <= 0) return;
    // Health can arrive before the new server position after respawn. Old-world
    // fire/water blocks must not acquire the body lease in that interval.
    const readiness = nativeBodyReadiness(bot);
    if (readiness && readiness.phase !== 'ready' && readiness.phase !== 'controlled-flight') return;
    // Turning a reflex off also releases its existing input, path and queue hold.
    if (!this.drownRescueEnabled()) this.endDrown(bot);
    // 防溺水与防烧在各自开关启用时逐心跳检查。
    // 执行器清空冻结后，持续危机会重申环境租约，仍受 beginEnvironment 的超时放弃限制。
    if (this.environmentHoldStale) {
      this.environmentHoldStale = false;
      if (this.environmentOwnerKind !== null && this.environmentHold === null) {
        this.beginEnvironment(`${Reflexes.ownerText(this.environmentOwnerKind)}危机还在,重申队列冻结`);
      }
    }
    if (this.drownRescueEnabled()) void this.antiDrown(bot);
    if (this.opts.antiLava()) void this.antiLava(bot);
    else this.disableLava(bot);
    if (this.buried !== null) void this.antiSuffocate(bot);
    this.watchFall(bot);
    this.resumeEnvironmentWhenSafe(bot);
    this.watchHolds(bot);
    this.watchEscapeGoal(bot);
  }

  /**
   * 下一个逃生目标并开始盯它。裸 `setGoal` 的三条路都走这里,免得再出现
   * 「下完就没人管」的目标。
   */
  private setEscapeGoal(
    bot: Bot, kind: 'drown' | 'lava' | 'burn' | 'flee', goal: InstanceType<typeof goals.Goal>, target?: Cell,
    drownPhase?: 'breathing' | 'landing',
  ): void {
    // 同步登记给 releaseBody:别人交还身体时不许把正在救命的这一张撤掉。
    // 下达与登记是同一处(setOwnedGoal 记的就是 escape 这一档),两本账合成一本
    setOwnedGoal(bot, goal, 'escape', escapeIntent(kind), { diag: this.opts.diag });
    const p = bot.entity.position;
    const now = Date.now();
    this.escapeGoal = { kind, goal, since: now, startedAt: now, at: { x: p.x, y: p.y, z: p.z }, target, drownPhase };
  }

  /**
   * 逃生目标看门狗:零推进超过 ESCAPE_STALL_MS 就撤掉重下。
   *
   * 重下不新造节奏 —— 溺水把「每 8 秒找一次岸」的钟归零(下一拍就重找),岩浆退回
   * 手动冲刺那条既有兜底(冲够 DASH_MS 再交给寻路器),只有低血脱离没有自己的
   * 节拍,原地重下同一个目标(dropGoal 已经把 `pathUpdated` 闩锁解开,这一下会真重算)。
   */
  private watchEscapeGoal(bot: Bot): void {
    const esc = this.escapeGoal;
    if (esc === null) return;
    // 目标已经被别人换掉/撤掉了:这张不再归我看
    if (bot.pathfinder?.goal !== undefined && bot.pathfinder.goal !== esc.goal) {
      this.escapeGoal = null;
      return;
    }
    const now = Date.now();
    const p = bot.entity.position;
    const moved = Math.hypot(p.x - esc.at.x, p.y - esc.at.y, p.z - esc.at.z);
    const expired = esc.kind === 'drown' && now - esc.startedAt >= DROWN_ROUTE_MAX_MS;
    const bank = esc.kind === 'drown' && esc.drownPhase === 'landing' ? esc.target : undefined;
    const aboveBank = !!bank && p.y > bank.y + DROWN_BANK_OVERSHOOT && bodyInWater(bot);
    const distance = (v: { x: number; y: number; z: number }) => bank
      ? Math.hypot(v.x - bank.x - 0.5, v.y - bank.y, v.z - bank.z - 0.5) : 0;
    // Vertical oscillation is movement but not progress toward a bank.
    // Leave air pockets, fire, lava and combat escapes on their own clocks.
    const progress = bank ? distance(esc.at) - distance(p) : moved;
    if (!expired && !aboveBank && progress > (esc.kind === 'drown' ? DROWN_STALL_MOVE : ESCAPE_STALL_MOVE)) {
      esc.since = now;
      esc.at = { x: p.x, y: p.y, z: p.z };
      return;
    }
    if (!expired && !aboveBank && now - esc.since < ESCAPE_STALL_MS) return;
    this.escapeGoal = null;
    const failure = aboveBank ? '已上浮越过原岸点' : expired ? '超过单条路线时限仍未脱离水体' : '零推进';
    dropGoal(bot, 'escape', `${escapeIntent(esc.kind)}${failure},撤了重下`, this.opts.diag);
    if (aboveBank) bot.setControlState('jump', true);
    const what = escapeIntent(esc.kind);
    this.opts.diag?.write({
      lane: 'reflex', event: 'escape-goal-stalled',
      msg: `${what}的逃生目标${failure},已撤销重下`,
      data: {
        kind: esc.kind, stallMs: now - esc.since, routeMs: now - esc.startedAt, expired,
        ...(bank ? { bank, aboveBank, remaining: distance(p) } : {}),
        position: bot.entity.position, health: bot.health,
      },
    });
    this.opts.report({
      kind: 'reflex',
      text: `[反射] ${what}的寻路${esc.target ? `(去 ${cellText(esc.target)})` : ''}`
        + `${aboveBank ? '已在水中上浮越过原岸点' : expired ? fmtDur(now - esc.startedAt) + '仍未脱离水体' : fmtDur(now - esc.since) + '没有实质推进'},人在 ${cellText(feetOf(bot))},已撤掉目标`
        + (esc.kind === 'flee' ? ',原地重下同一个目标。' : esc.kind === 'lava' ? ',改回手动冲刺。' : ',换一个目标重找。'),
    });
    if (esc.kind === 'drown') {
      // 将零推进的登岸格列入本轮排除集，避免重试再次选中。
      if (esc.target) this.drownExcluded.add(cellKeyOf(esc.target));
      this.lastDrownEscapeAt = 0; // 下一拍 routeDrownToLand 重新找岸
    } else if (esc.kind === 'burn') {
      if (esc.target) this.burning?.excluded.add(cellKeyOf(esc.target));
      this.lastBurnSeekAt = 0;
    } else if (esc.kind === 'lava' && this.lavaEscape !== null) {
      this.lavaEscape.handedOff = false; // 退回手动冲刺,冲够 DASH_MS 再交寻路器
      this.lavaEscape.startedAt = now;
      this.lavaEscape.dashFrom = null;
    } else if (esc.kind === 'flee') {
      this.setEscapeGoal(bot, 'flee', esc.goal);
    }
  }

  /**
   * 执行器清空冻结后丢弃失效令牌，并标记下一拍重新申请。
   * environmentForfeited 保留超时放弃状态，限制持续危机对队列的占用。
   */
  invalidateEnvironmentHold(): void {
    if (this.environmentHold === null) return;
    this.environmentHold = null;
    this.environmentHoldSince = 0;
    this.environmentSafe = null;
    const kind = this.environmentOwnerKind;
    this.environmentHoldStale = kind !== null;
    this.opts.diag?.write({
      lane: 'reflex', event: 'environment-hold-invalidated',
      msg: `执行器清空了冻结租约,反射的旧令牌作废`
        + (kind !== null ? `;${Reflexes.ownerText(kind)}危机还在,下一拍重申` : ''),
      data: { owner: kind, willReassert: kind !== null },
    });
  }

  /**
   * 传送(mc_escape)前撤掉反射自己下的寻路目标并松开冲刺键:目标格和方向都按传送前的位置算,
   * 留着会在落地后把人拽回原处。各反射落地后按新位置重新判断;holdMs 内岩浆反射不再把落脚格
   * 交给寻路器(溺水、灭火、低血脱离由 escapeActive 挡着)。返回撤了什么,没撤返回 null。
   */
  abandonEscapeGoal(why: string, holdMs: number): string | null {
    const bot = this.opts.getBot();
    if (!bot?.entity) return null;
    this.goalHoldUntil = Date.now() + holdMs;
    const bits: string[] = [];
    const esc = this.escapeGoal;
    if (esc !== null || onEscapeGoal(bot)) {
      this.escapeGoal = null;
      dropGoal(bot, 'escape', why, this.opts.diag);
      bits.push(esc
        ? `撤掉了反射正在走的${escapeIntent(esc.kind)}寻路${esc.target ? `(目标 ${cellText(esc.target)})` : ''}`
        : '撤掉了反射正在走的寻路');
    }
    const lava = this.lavaEscape;
    if (lava !== null && !lava.handedOff) {
      this.releaseDash(bot);
      bits.push('松开了逃离岩浆的冲刺键');
    }
    if (lava !== null) {
      lava.handedOff = false;
      lava.cell = null;
      lava.dashFrom = null;
    }
    if (bits.length === 0) return null;
    const text = bits.join(',');
    this.opts.diag?.write({
      lane: 'reflex', event: 'escape-goal-abandoned',
      msg: `${why}:${text}`,
      data: { kind: esc?.kind ?? null, target: esc?.target ?? null, position: bot.entity.position },
    });
    return text;
  }

  private beginEnvironment(reason: string): void {
    if (this.environmentHold !== null) return;
    // 这一轮危机的冻结已被看门狗强制解冻过:再冻一次等于下一拍又把队列关死
    if (this.environmentForfeited) return;
    this.environmentHold = this.opts.pauseEnvironment(reason);
    this.environmentSafe = null;
    if (this.environmentHold !== null) this.environmentHoldSince = Date.now();
  }

  /** 环境 owner 的中文说法,只出现在回报里。 */
  private static ownerText(kind: 'lava' | 'drown' | 'suffocation' | null): string {
    if (kind === 'lava') return '岩浆';
    if (kind === 'drown') return '溺水';
    if (kind === 'suffocation') return '窒息';
    return '危险已解除';
  }

  /** 脚下那一格的方块名:强制解冻要说清当时人踩在什么上面。 */
  private footingText(bot: Bot): string {
    const feet = feetOf(bot);
    const below = blockAtCell(bot, { x: feet.x, y: feet.y - 1, z: feet.z });
    return below ? zhName(below.name) : '读不到的方块';
  }

  /**
   * 冻结看门狗。安全恢复条件长期不满足时，超时交还对应的队列租约。
   * 走反射心跳,不另开定时器。环境侧解冻后置 forfeited,否则下一拍 beginEnvironment
   * 立刻再冻一次;深坠侧直接丢掉本轮落体记录,重新起跳会重新计数。
   */
  private watchHolds(bot: Bot): void {
    const now = Date.now();
    if (this.environmentHold === null && this.environmentOwnerKind === null) {
      this.environmentForfeited = false;
    }
    const envToken = this.environmentHold;
    if (envToken !== null && this.environmentHoldSince !== 0
      && now - this.environmentHoldSince >= HOLD_WATCHDOG_MS) {
      if(this.lavaEscape){this.failHazardExit(bot,'火源脱离超过环境租约时限仍未恢复');return;}
      const heldSec = Math.round((now - this.environmentHoldSince) / 1000);
      const kind = this.environmentOwnerKind;
      const footing = this.footingText(bot);
      this.environmentHold = null;
      this.environmentHoldSince = 0;
      this.environmentSafe = null;
      this.environmentForfeited = true;
      const resumed = this.opts.resumeEnvironment(envToken);
      // 令牌对不上号时这一下并没有解冻任何东西(冻结已换租约或已被撤),照实说
      const text = `[反射] 环境冻结(${Reflexes.ownerText(kind)})超过 ${heldSec} 秒仍未稳定落脚,`
        + (resumed.released ? '已解冻队列;' : '这张租约已经失效,没有可解冻的队列;')
        + `当时脚下是${footing},人在 ${cellText(feetOf(bot))}。`
        + (resumed.released && resumed.note ? `${resumed.note}。` : '');
      this.opts.diag?.write({
        lane: 'reflex', event: 'hold-timeout', msg: text,
        data: {
          hold: 'environment', owner: kind, footing, heldSec, resumed,
          position: bot.entity.position, health: bot.health,
        },
      });
      this.opts.report({ kind: 'reflex', text });
    }
    const fall = this.fall;
    if (fall?.stopped === true && fall.hold !== null && fall.holdSince !== 0
      && now - fall.holdSince >= HOLD_WATCHDOG_MS) {
      const heldSec = Math.round((now - fall.holdSince) / 1000);
      const footing = this.footingText(bot);
      const token = fall.hold;
      this.fall = null;
      const released = this.opts.resumeAfterFall(token);
      const text = `[反射] 深坠冻结超过 ${heldSec} 秒仍未稳定落脚,`
        + (released ? '已解冻队列;' : '这张租约已经失效,没有可解冻的队列;')
        + `当时脚下是${footing},人在 ${cellText(feetOf(bot))}。`;
      this.opts.diag?.write({
        lane: 'reflex', event: 'hold-timeout', msg: text,
        data: {
          hold: 'fall', footing, heldSec, released,
          position: bot.entity.position, health: bot.health,
        },
      });
      this.opts.report({ kind: 'reflex', text });
    }
  }

  /** 所有环境 owner 都退出并稳定干燥落脚后，才把断点交还给执行器。 */
  private resumeEnvironmentWhenSafe(bot: Bot): void {
    const token = this.environmentHold;
    if (token === null) return;
    if (this.environmentOwnerKind !== null || readFallRecoverySurface(bot) !== 'dry') {
      this.environmentSafe = null;
      return;
    }
    const now = Date.now();
    const p = bot.entity.position;
    const moved = this.environmentSafe === null
      ? Infinity
      : Math.hypot(
          p.x - this.environmentSafe.at.x,
          p.y - this.environmentSafe.at.y,
          p.z - this.environmentSafe.at.z,
        );
    if (this.environmentSafe === null || moved > FALL_SAFE_MOVE) {
      this.environmentSafe = { since: now, at: { x: p.x, y: p.y, z: p.z } };
      return;
    }
    if (now - this.environmentSafe.since < FALL_SAFE_FOOTING_MS) return;
    this.environmentHold = null;
    this.environmentHoldSince = 0;
    this.environmentSafe = null;
    const resumed = this.opts.resumeEnvironment(token);
    this.opts.diag?.write({
      lane: 'reflex', event: 'environment-safe',
      msg: `环境危机后已在 ${cellText(feetOf(bot))} 稳定落脚,`
        + (resumed.released ? '恢复执行权' : '旧恢复租约已失效'),
      data: { position: bot.entity.position, health: bot.health, resumed },
    });
    if (resumed.released) {
      this.opts.report({
        kind: 'reflex',
        text: `[反射] 已在 ${cellText(feetOf(bot))} 稳定落脚,环境冻结解除`
          + Reflexes.resumedText(resumed),
      });
    }
  }

  /**
   * 危险已经解除、但脚下永远不会干(开阔水域游着换气)时就地交还队列。
   * 普通环境恢复要求干地，在水里等待干地才交还队列会造成不断等待。
   */
  private releaseEnvironmentHoldNow(bot: Bot, why: string, event = 'environment-safe'): void {
    const token = this.environmentHold;
    if (token === null || this.environmentOwnerKind !== null) return;
    this.environmentHold = null;
    this.environmentHoldSince = 0;
    this.environmentSafe = null;
    const resumed = this.opts.resumeEnvironment(token);
    this.opts.diag?.write({
      lane: 'reflex', event,
      msg: `${why},` + (resumed.released ? '恢复执行权' : '旧恢复租约已失效'),
      data: { position: bot.entity.position, health: bot.health, resumed, why },
    });
    if (resumed.released) {
      this.opts.report({
        kind: 'reflex',
        text: `[反射] ${why},环境冻结解除` + Reflexes.resumedText(resumed),
      });
    }
  }

  /** 环境那一槽解了之后队列的下场:接着做哪件、另一槽还冻着、或者队列已经放开。 */
  private static resumedText(resumed: QueueResumeResult): string {
    if (resumed.note) return `;${resumed.note}。`;
    if (resumed.stillHeld) return `;另一处冻结(${resumed.stillHeld})还在,队列还不开跑。`;
    return ',队列放开了。';
  }

  /** 受击反应挂在 bot 事件上;重连换 bot 后重挂 */
  private hookHurt(bot: Bot): void {
    if (this.hookedBot === bot) return;
    this.unobserveDamage?.();
    if (this.hookedBot && this.deathHandler) {
      this.hookedBot.removeListener('death', this.deathHandler as never);
    }
    this.hookedBot = bot;
    this.unobserveDamage = observeDamage(bot, (evidence) => {
      if (this.stopped || this.hookedBot !== bot || this.opts.getBot() !== bot) return;
      void this.onHurt(bot, evidence);
    });
    this.deathHandler = () => {
      const escape = this.escapeGoal;
      if (escape && bot.pathfinder?.goal === escape.goal) {
        dropGoal(bot, 'escape', '身体死亡，撤销本轮救援目标', this.opts.diag);
      }
      bot.clearControlStates();
      this.fall = null;
      this.environmentHold = null;
      this.environmentHoldSince = 0;
      this.environmentForfeited = false;
      this.environmentHoldStale = false;
      this.environmentSafe = null;
      this.rescuedSurfaceBot = null;
      this.drowning = false;
      this.drownProbe = null;
      this.drownKeepaliveReported = false;
      this.submergedAt = 0;
      this.surfacedAt = 0;
      this.drownExcluded.clear();
      this.waterTrap = null;
      this.hurtUnderwaterAt = 0;
      this.lastDrownEscapeAt = 0;
      this.lastDrownReportAt = 0;
      this.drownRouteTold = null;
      // 氧气元数据死后停在旧值,复活后服务端不一定补发:读数再变之前只信水下计时
      this.oxygenTrusted = false;
      this.lavaEscape = null;
      this.failedHazard = null;
      this.burning = null;
      this.buried = null;
      this.escapeGoal = null;
      clearEscapeGoalOwner(bot);
    };
    bot.on('death', this.deathHandler as never);
  }

  /** 伤害诊断的附近火源半径；仅用于描述，不证明身体仍在接触火源。 */
  private static readonly ON_FIRE_HAZARD_R = 3;
  /** 找逃生落脚格的扫描半径 */
  private static readonly ESCAPE_SCAN_R = 4;
  /** 先手动冲这么久再把目标交给寻路器:A* 一次要几百毫秒到两秒,岩浆等不起 */
  private static readonly DASH_MS = 1_200;
  private static readonly LAVA_REPORT_MS = 20_000;

  /** 同一片岩浆的两次接触算不算一轮:间隔超过这个数就重新计数 */
  private static readonly LAVA_BOUT_GAP_MS = 30_000;

  /**
   * 连续满 600ms 没有危险接触才结算 lava-clear，
   * 期间不交还执行权。600ms 约三次心跳，用于过滤危险边缘的采样抖动。
   */
  private static readonly LAVA_CLEAR_DWELL_MS = 600;
  /**
   * 手动冲刺在 ESCAPE_STALL_MS 内的净位移不到这个数就算卡住。岩浆里横向游速约
   * 0.8 格/秒(每刻 0.02 推力、0.5 阻力),5 秒该走 4 格;不到 1 格说明人没离开原来那一格附近。
   */
  private static readonly LAVA_DASH_STALL_MOVE = 1;

  private lastLavaReportAt = 0;
  private fireWithoutExit: string | null = null;
  private failedHazard: { bot: Bot; position: Vec3; name: string; exitKey: string } | null = null;
  private lavaEscape: {
    startedAt: number; handedOff: boolean; reported: boolean;
    /** 头一次读到「不碰」的时刻;再碰到就清回 null(见 LAVA_CLEAR_DWELL_MS) */
    clearSince: number | null;
    /** 本轮选定的落脚格;仍安全就一直朝它走 */
    cell: Cell | null;
    /** 冲刺卡住检测的窗口起点:从哪儿、什么时候开始量 */
    dashFrom: { x: number; y: number; z: number; at: number } | null;
    fireMotion?: { plan: FireRoute; at: number };
  } | null = null;
  /**
   * 一轮岩浆的进出计次。离开危险格满驻留窗口记 clear，身上还着火也照记，着火交给灭火反射。
   * 同一片危险区内再次接触仍用计次区分，避免把反复进出读成多次成功。
   */
  private lavaBout = { count: 0, firstAt: 0, lastClearAt: 0 };

  /**
   * 挨烧就跑。触发口径是"碰撞箱压着烧人的方块",不是"脚下那格是岩浆"——贴着岩浆池
   * 边缘走的时候人已经在掉血,而中心格还是空气,这是真机上最常见的中招方式;流动
   * 岩浆柱蹭到身上同理。被火球点燃或离开火源后继续燃烧，不证明仍在接触附近火源。
   * 否则火球每次命中都会取消战斗和进食，反复逃离一个并未接触的火源。
   */
  private async antiLava(bot: Bot): Promise<void> {
    const touch = hazardTouch(bot);
    const hazard = touch.touching;
    const motion=this.lavaEscape?.fireMotion;
    if(motion){
      const elapsed=Date.now()-motion.at;
      if(!fireRouteGeometryCurrent(bot,motion.plan))this.lavaEscape!.fireMotion=undefined;
      else if(elapsed<motion.plan.ticks*50&&!bot.entity.onGround){
        // Keep the same validated arc through its landing, not a new airborne choice.
        bot.setControlState('forward',true);bot.setControlState('jump',false);return;
      }
    }
    if (hazard === null) {
      this.fireWithoutExit = null;
      this.failedHazard = null;
      // 灭火不等驻留窗口结算
      if (this.lavaEscape !== null || this.burning !== null) this.extinguish(bot, touch.onFire);
      this.endLavaEscape(bot, touch.onFire);
      return;
    }
    const now = Date.now();
    const p = bot.entity.position;
    const fire = hazard.name === 'fire' || hazard.name === 'soul_fire';
    if(fire&&intentionalFireCrossing(bot))return;
    const localExit = fire ? localHazardExit(bot, Reflexes.ESCAPE_SCAN_R) : null;
    // Acquiring the survival lease cancels combat and suspends the executor.
    // Do it only for an actual escape, not a five-second wait with all keys up.
    // In particular knockback can leave an airborne body with no grounded route.
    const plan = fire && this.lavaEscape === null ? fireRoutes(bot)[0] : undefined;
    if (fire && this.lavaEscape === null && !plan && !localExit) {
      const key = JSON.stringify([hazard.name, Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)]);
      if (key !== this.fireWithoutExit) {
        this.fireWithoutExit = key;
        this.opts.report({kind:'reflex',hurt:true,text:'[反射受阻] 正在接触火源，但没有可执行的脱离路线；未抢占身体，现有攻击、进食和自主脱离仍可继续。危险尚未解除。'});
        this.opts.diag?.write({lane:'reflex',event:'fire-no-executable-exit',msg:'No fire escape; body ownership unchanged',data:{position:p,hazard,health:bot.health,onGround:bot.entity.onGround}});
      }
      return;
    }
    this.fireWithoutExit = null;
    if (this.failedHazard) {
      const failed = this.failedHazard;
      // A failed reflex must not retain controls or re-freeze the same scene.
      // A new reachable exit or an actual relocation permits another attempt.
      if (failed.bot === bot && failed.name === hazard.name && p.distanceTo(failed.position) < .75
        && failed.exitKey === JSON.stringify(localExit)) return;
      this.failedHazard = null;
    }
    if (this.lavaEscape === null) {
      this.beginEnvironment(`逃离${zhName(hazard.name)}`);
      // 正在飞的寻路多半就是把人送进来的那条;先撤掉,免得它把人拽回去
      dropGoal(bot, 'escape', `接触${zhName(hazard.name)},撤掉正在飞的那条路`, this.opts.diag);
      this.escapeGoal = null;
      this.lavaEscape = {
        startedAt: now, handedOff: false, reported: false, clearSince: null, cell: null, dashFrom: null,
      };
      if(plan)this.lavaEscape.fireMotion={plan,at:now};
      const fresh = this.lavaBout.count === 0
        || now - this.lavaBout.lastClearAt > Reflexes.LAVA_BOUT_GAP_MS;
      if (fresh) this.lavaBout = { count: 1, firstAt: now, lastClearAt: 0 };
      else this.lavaBout.count += 1;
    }
    const esc = this.lavaEscape;
    // 又碰上了:上一拍那点"没碰到"不算数,驻留窗口从头计
    esc.clearSince = null;
    // 交给寻路器之后还在烧,说明它没把人带出去;收回来自己跑,别在火里等 A*
    if (esc.handedOff && now - esc.startedAt >= Reflexes.DASH_MS * 2) {
      esc.handedOff = false;
      esc.startedAt = now;
      esc.dashFrom = null;
      dropGoal(bot, 'escape', '交给寻路器还在烧,收回来自己跑', this.opts.diag);
      this.escapeGoal = null;
      this.opts.report({
        kind: 'reflex', hurt: true,
        text: `[反射] 逃离岩浆:寻路器走了 ${fmtDur(Reflexes.DASH_MS * 2)} 还贴着${zhName(hazard.name)},`
          + `撤了寻路目标,改回手动冲刺。生命 ${Math.ceil(bot.health ?? 0)}/${botMaxHealth(bot)}。`,
      });
    }
    // 落脚点逐 tick 复核:流动岩浆还在铺开,上一 tick 的安全格这一 tick 未必安全,不安全了才重选。
    // 身上着着火时水格是最高优先的落脚点(preferWater),不再被当障碍排除。
    // 列表总含碰到的那一格:hazardTouch 认脚下的灼热地面,hazardsWithin 只扫 BURNING_BLOCKS,
    // 而 dashAway 取列表均值作危险中心,列表不能为空。
    const hazards = hazardsWithin(bot, Reflexes.ESCAPE_SCAN_R + ESCAPE_SAFE_GAP);
    if (!hazards.some((h) => h.x === hazard.x && h.y === hazard.y && h.z === hazard.z)) {
      hazards.push(hazard);
    }
    const cell = fire ? localExit : findEscapeCell(bot, hazards, Reflexes.ESCAPE_SCAN_R, touch.onFire, esc.cell);
    esc.cell = cell;
    if (!esc.handedOff) {
      if (!fire && cell !== null && now - esc.startedAt >= Reflexes.DASH_MS && now >= this.goalHoldUntil) {
        // 冲开一段之后多半已经出了岩浆,这时候再让寻路器把人送到落脚点
        this.handLavaToPathfinder(bot, esc, cell, `冲刺 ${fmtDur(now - esc.startedAt)} 后`);
      } else {
        if(fire&&esc.fireMotion){
          const m=esc.fireMotion;
          if(now-m.at>m.plan.ticks*50+600){this.failHazardExit(bot,'实际穿火未抵达物理预测的落点');return;}
          void bot.look(m.plan.yaw,0,true).catch(()=>undefined);
          bot.setControlState('forward',true);bot.setControlState('jump',m.plan.mode==='jump'&&now-m.at<150);
        }else if (fire && cell === null) this.releaseDash(bot);
        else this.dashAway(bot, hazards, cell, touch.submerged);
        if(fire)bot.setControlState('sprint',false);
        this.watchLavaDash(bot, esc, now);
        if (this.lavaEscape !== esc) return;
      }
    }
    if (esc.reported && now - this.lastLavaReportAt < Reflexes.LAVA_REPORT_MS) return;
    this.lastLavaReportAt = now;
    esc.reported = true;
    const what = zhName(hazard.name);
    const how = touch.touching === null
      ? `身上着火了,${what}就在 ${hazard.distance.toFixed(1)} 格外`
      : touch.submerged ? `整个人陷进${what}里了` : `碰到${what}了(${hazard.distance.toFixed(1)} 格)`;
    this.opts.diag?.write({
      lane: 'reflex', event: 'lava',
      msg: `${how},${cell ? `正在往 (${cell.x}, ${cell.y}, ${cell.z}) 脱离` : fire ? '尚无已验证的脱离路线' : '正在反方向逃离'}`,
      data: {
        position: p, hazard, cell, onFire: touch.onFire,
        fireRoute:esc.fireMotion?{mode:esc.fireMotion.plan.mode,end:esc.fireMotion.plan.end,estimatedDamage:esc.fireMotion.plan.estimatedDamage,cost:esc.fireMotion.plan.cost,estimateOnly:true}:null,
        submerged: touch.submerged, health: bot.health,
        bout: this.lavaBout.count, boutMs: now - this.lavaBout.firstAt,
      },
    });
    this.opts.report({
      kind: 'reflex',
      hurt: true,
      text: `[反射] ${how}!${esc.fireMotion?`正在${esc.fireMotion.plan.mode==='jump'?'跳跃':'步行'}脱离；估计火焰损失约${esc.fireMotion.plan.estimatedDamage}点（原版估算，不保证服务端伤害）。`:fire && !cell ? '尚无通过碰撞、支撑与火源校验的脱离路线。' : '正在逃离。'}生命 ${Math.ceil(bot.health ?? 0)}。`,
    });
  }

  /**
   * 手动冲刺:寻路器算一条路要几百毫秒到两秒,岩浆里只有两秒半可活,这段时间
   * 只能自己按方向键。有落脚格就朝它冲,没有就背着身边这片危险格的中心冲。
   * 中心取扫描半径内全部危险格的平均:只背着最近那一格冲时,人一跨格最近格就换到另一侧,
   * 朝向每拍翻转,人原地打转。
   */
  private dashAway(
    bot: Bot,
    hazards: HazardCell[],
    cell: { x: number; y: number; z: number } | null,
    submerged: boolean,
  ): void {
    const p = bot.entity.position;
    const near = hazards.filter((h) => h.distance <= Reflexes.ESCAPE_SCAN_R);
    const pool = near.length > 0 ? near : hazards;
    const center = {
      x: pool.reduce((s, h) => s + h.x, 0) / pool.length,
      y: p.y,
      z: pool.reduce((s, h) => s + h.z, 0) / pool.length,
    };
    const aim = cell !== null
      ? new Vec3(cell.x + 0.5, cell.y + 1.6, cell.z + 0.5)
      : awayFrom(p, center);
    void bot.lookAt(aim, true).catch(() => undefined);
    bot.setControlState('forward', true);
    bot.setControlState('sprint', true);
    // 陷进岩浆里是往下沉的,得一直按跳才浮得上来;要跨上去的落脚格同理
    bot.setControlState('jump', submerged || (cell !== null && cell.y > Math.floor(p.y)));
  }

  private releaseDash(bot: Bot): void {
    bot.setControlState('forward', false);
    bot.setControlState('sprint', false);
    bot.setControlState('jump', false);
  }

  /** 松开冲刺键,把落脚格交给寻路器,并告诉 bot 去哪儿。 */
  private handLavaToPathfinder(
    bot: Bot, esc: NonNullable<Reflexes['lavaEscape']>, cell: Cell, when: string,
  ): void {
    esc.handedOff = true;
    esc.dashFrom = null;
    this.releaseDash(bot);
    this.setEscapeGoal(bot, 'lava', new goals.GoalBlock(cell.x, cell.y, cell.z));
    this.opts.report({
      kind: 'reflex', hurt: true,
      text: `[反射] 逃离岩浆:${when}交给寻路器,去 ${cellText(cell)} 落脚。生命 ${Math.ceil(bot.health ?? 0)}/${botMaxHealth(bot)}。`,
    });
  }

  /**
   * 没有落脚格时手动冲刺的卡住检测:ESCAPE_STALL_MS 内净位移不到 LAVA_DASH_STALL_MOVE
   * 就撤销这条失败动作并完整交还身体，不让手动控制与恢复的任务继续抢身体。
   */
  private watchLavaDash(bot: Bot, esc: NonNullable<Reflexes['lavaEscape']>, now: number): void {
    const p = bot.entity.position;
    if (esc.dashFrom === null) {
      esc.dashFrom = { x: p.x, y: p.y, z: p.z, at: now };
      return;
    }
    const moved = Math.hypot(p.x - esc.dashFrom.x, p.y - esc.dashFrom.y, p.z - esc.dashFrom.z);
    if (moved >= Reflexes.LAVA_DASH_STALL_MOVE) {
      esc.dashFrom = { x: p.x, y: p.y, z: p.z, at: now };
      return;
    }
    if (now - esc.dashFrom.at < ESCAPE_STALL_MS) return;
    const heldMs = now - esc.dashFrom.at;
    const footing = this.footingText(bot);
    const where = cellText(feetOf(bot));
    this.opts.diag?.write({
      lane: 'reflex', event: 'lava-dash-stalled',
      msg: `逃离岩浆冲刺 ${fmtDur(heldMs)} 只挪了 ${moved.toFixed(1)} 格,人在 ${where},脚下是${footing},附近没有安全落脚格`,
      data: { moved, heldMs, footing, position: p, health: bot.health },
    });
    this.failHazardExit(bot, `脱离火源 ${fmtDur(heldMs)} 只挪了 ${moved.toFixed(1)} 格；人在 ${where}，脚下${footing}`);
  }

  private failHazardExit(bot: Bot, why: string): void {
    const hazard=hazardTouch(bot).touching;
    this.releaseDash(bot);
    if(this.escapeGoal?.kind==='lava') {
      if(bot.pathfinder?.goal===this.escapeGoal.goal)dropGoal(bot,'escape',why,this.opts.diag);
      this.escapeGoal=null;
    }
    this.lavaEscape=null;
    this.failedHazard=hazard?{bot,position:bot.entity.position.clone(),name:hazard.name,
      exitKey:JSON.stringify(hazard.name==='fire'||hazard.name==='soul_fire'?localHazardExit(bot):null)}:null;
    this.releaseEnvironmentHoldNow(bot,'脱离路线受阻，撤销失败反射并交还控制权（危险尚未解除）');
    this.opts.report({kind:'reflex',hurt:true,text:`[反射受阻] ${why}。危险尚未解除；已松开方向键、撤销自有寻路并交还身体。`
      +'需要改用已核验的路线、灭火或脱离方法；同一现场不重复盲冲。出现新可达出口或实际离开原位置后才重新尝试。'});
  }

  /** 身上还烧着时找水的扫描半径;着火满时长 8 秒,值得看远一点 */
  private static readonly BURN_WATER_SCAN_R = 16;
  /** 扫遍已加载区块且确实没有水时,隔这么久再扫;找到水就下目标,由 watchEscapeGoal 盯着 */
  private static readonly BURN_SEEK_MS = 2_000;
  private lastBurnSeekAt = 0;
  /**
   * 碰过岩浆/火源之后身上还着火的这一段,直到火灭。只在岩浆反射接过手之后才有,
   * 打怪被点着这类着火不归它。离开危险格后不冻结队列,bot 自己排的灭火照常跑。
   */
  private burning: {
    /** 水桶那一下:untried 还没试,poured 倒成了(water 是那格水),skip 不倒或倒不成 */
    pour: 'untried' | 'poured' | 'skip';
    water: Cell | null;
    /** 倒水在飞:这期间不结算、不找水 */
    busy: boolean;
    /** 找水落空/让路已经报过一次;同一段着火里同一句不重复报 */
    told: Set<string>;
    /** 找水目标零推进过的格,这一段着火里不再选 */
    excluded: Set<string>;
  } | null = null;
  private readonly burnCleanups = new WeakMap<Bot, number>();
  private burnPolicyGeneration = 0;

  private disableLava(bot: Bot): void {
    const lava = this.lavaEscape;
    const escape = this.escapeGoal;
    const ownsGoal = escape?.kind === 'lava' || escape?.kind === 'burn';
    if (!lava && !ownsGoal && !this.burning && !this.burnCleanups.get(bot)) return;
    this.burnPolicyGeneration++;
    this.lavaEscape = null;
    this.burning = null;
    this.fireWithoutExit = null;
    this.failedHazard = null;
    if (ownsGoal) {
      this.escapeGoal = null;
      if (bot.pathfinder?.goal === escape.goal) dropGoal(bot, 'escape', '防火反射已关闭', this.opts.diag);
    }
    if (lava && !lava.handedOff && !this.environmentOwnerKind && !goalOwnerOf(bot) && !waterControlActive(bot)) {
      this.releaseDash(bot);
    }
    if (lava) this.releaseEnvironmentHoldNow(bot, '防火反射已关闭，危险状态仍以实测为准', 'environment-policy-released');
  }

  /**
   * 灭火反射。包里有水桶就往自己身上倒水,火灭后用空桶舀回;没有水桶、在下界或倒不成时,
   * 走去最近的水里(执行器手上有任务时不抢身体)。做了什么、结果如何都报给 bot。
   */
  private extinguish(bot: Bot, onFire: boolean): void {
    if (!onFire) {
      const done = this.burning;
      if (done !== null && !done.busy) this.endBurning(bot, done);
      return;
    }
    // 泡进水里,服务端这一刻就会熄火
    if (bodyInWater(bot)) return;
    this.burning ??= { pour: 'untried', water: null, busy: false, told: new Set(), excluded: new Set() };
    const b = this.burning;
    if (b.busy) return;
    if (b.pour === 'untried') {
      b.busy = true;
      void this.pourWater(bot, b).finally(() => { b.busy = false; });
      return;
    }
    this.seekWaterWhileBurning(bot, b);
  }

  /** 着火这一段里报给 bot 的话;key 给了就同一段里只报一次。 */
  private reportBurn(
    bot: Bot, text: string, b?: NonNullable<Reflexes['burning']>, key?: string,
  ): void {
    if (b && key) {
      if (b.told.has(key)) return;
      b.told.add(key);
    }
    this.opts.report({ kind: 'reflex', hurt: true, text: `[反射] ${text}。生命 ${Math.ceil(bot.health ?? 0)}/${botMaxHealth(bot)}。` });
  }

  /**
   * 原版水桶规则:对脚下方块顶面用水桶,水落进脚这一格;脚这一格有草这类带外框的非实心
   * 方块时点中的是它,水落到它上面那一格(头)。两格都在身上,倒进哪格都能灭火。
   * 下界倒出来的水当场蒸发。
   */
  private async pourWater(bot: Bot, b: NonNullable<Reflexes['burning']>): Promise<void> {
    const current = () => !this.stopped && this.opts.getBot() === bot && this.opts.antiLava() && this.burning === b;
    const bucket = bot.inventory.items().find((i) => i.name === 'water_bucket');
    if (!bucket) {
      b.pour = 'skip';
      return;
    }
    if (dimensionOf(bot).includes('nether')) {
      b.pour = 'skip';
      this.reportBurn(bot, '身上着着火;包里有水桶,但在下界倒出来的水会当场蒸发,没有倒');
      return;
    }
    // 跳起来的那几拍脚下是空的,等落地再倒
    if (!bot.entity.onGround) return;
    const feet = feetOf(bot);
    const floorCell = { x: feet.x, y: feet.y - 1, z: feet.z };
    const floor = blockAtCell(bot, floorCell);
    const at = blockAtCell(bot, feet);
    // 刚传送过来脚下区块还没到:下一拍再看
    if (floor === null || at === null) return;
    if (floor.boundingBox !== 'block' || at.boundingBox === 'block') {
      b.pour = 'skip';
      this.reportBurn(
        bot,
        `身上着着火;包里有水桶,但脚下 ${cellText(floorCell)} 是${zhName(floor.name)}、`
          + `脚这一格是${zhName(at.name)},水倒不到身上,没有倒`,
      );
      return;
    }
    const before = invCount(bot, (n) => n === 'water_bucket');
    try {
      await bot.equip(bucket, 'hand');
      if (!current()) return;
      await aimThenUse(bot, new Vec3(feet.x + 0.5, feet.y, feet.z + 0.5), async () => {
        if (current()) await bot.activateItem();
      });
    } catch (err) {
      if (!current()) return;
      b.pour = 'skip';
      this.reportBurn(bot, `身上着着火;拿水桶往脚下倒水没做成(${(err as Error).message})`);
      return;
    }
    await sleep(USE_SETTLE_MS);
    if (!current()) return;
    const after = invCount(bot, (n) => n === 'water_bucket');
    const head = { x: feet.x, y: feet.y + 1, z: feet.z };
    const water = [feet, head].find((c) => WATER_BLOCKS.has(blockAtCell(bot, c)?.name ?? '')) ?? null;
    if (water !== null) {
      b.pour = 'poured';
      b.water = water;
      this.opts.diag?.write({
        lane: 'reflex', event: 'burning-pour',
        msg: `身上着着火,用水桶往 ${cellText(water)} 倒了水`,
        data: { water, before, after, position: bot.entity.position, health: bot.health },
      });
      this.reportBurn(bot, `身上着着火,手上换成水桶往 ${cellText(water)} 倒了水灭火(包里水桶 ${before} → ${after})`);
      return;
    }
    b.pour = 'skip';
    const now = blockAtCell(bot, feet)?.name ?? '读不到的方块';
    this.opts.diag?.write({
      lane: 'reflex', event: 'burning-pour-failed',
      msg: `用水桶对 ${cellText(floorCell)} 顶面右键,${cellText(feet)} 没读到水`,
      data: { feet, now, before, after, position: bot.entity.position, health: bot.health },
    });
    this.reportBurn(
      bot,
      `身上着着火;手上换成水桶对脚下 ${cellText(floorCell)} 右键了,${cellText(feet)} 没读到水`
        + `(那一格现在是${zhName(now)};包里水桶 ${before} → ${after})`,
    );
  }

  /** 火灭了:撤掉找水目标;倒过水就用空桶把那格水舀回来。 */
  private endBurning(bot: Bot, b: NonNullable<Reflexes['burning']>): void {
    this.burning = null;
    if (this.escapeGoal?.kind === 'burn') {
      const ownedGoal = this.escapeGoal.goal;
      this.escapeGoal = null;
      const owner = goalOwnerOf(bot);
      if (owner?.kind === 'escape' && owner.goal === ownedGoal) dropGoal(bot, 'escape', '火灭了,不用再去找水', this.opts.diag);
    }
    // Evaluate after this tick has processed other environmental holds and
    // after all overlapping bucket recovery for the same body has settled.
    const boundary = nativeBodyReadiness(bot);
    const generation = this.burnPolicyGeneration;
    const enabled = () => !this.stopped && this.opts.getBot() === bot
      && this.opts.antiLava() && generation === this.burnPolicyGeneration;
    const wake = () => queueMicrotask(() => {
      if (!enabled() || this.burning || this.burnCleanups.get(bot)) return;
      const current = nativeBodyReadiness(bot);
      if (current?.boundaryAt === boundary?.boundaryAt && current?.boundary === boundary?.boundary)
        this.opts.onBurningRecovered?.(bot);
    });
    if (b.pour !== 'poured' || b.water === null) {
      this.reportBurn(bot, '身上的火灭了');
      wake();
      return;
    }
    this.burnCleanups.set(bot, (this.burnCleanups.get(bot) ?? 0) + 1);
    const settled = () => {
      const remaining = (this.burnCleanups.get(bot) ?? 1) - 1;
      if (remaining) this.burnCleanups.set(bot, remaining);
      else this.burnCleanups.delete(bot);
    };
    void this.scoopBack(bot, b.water, enabled).then(() => {
      settled();
      wake();
    }, error => {
      settled();
      this.opts.log.warn('灭火后收水结果未知', {error:String(error)});
      wake();
    });
  }

  private async scoopBack(bot: Bot, water: Cell, enabled: () => boolean): Promise<void> {
    const bucket = bot.inventory.items().find((i) => i.name === 'bucket');
    const name = blockAtCell(bot, water)?.name ?? '读不到的方块';
    if (!bucket || !WATER_BLOCKS.has(name)) {
      this.reportBurn(
        bot,
        `身上的火灭了;倒在 ${cellText(water)} 的水没舀回来(`
          + (bucket ? `那一格现在是${zhName(name)}` : '包里没有空桶') + ')',
      );
      return;
    }
    const before = invCount(bot, (n) => n === 'water_bucket');
    try {
      await bot.equip(bucket, 'hand');
      if (!enabled()) return;
      await aimThenUse(bot, new Vec3(water.x + 0.5, water.y + 0.5, water.z + 0.5), async () => {
        if (enabled()) await bot.activateItem();
      });
    } catch (err) {
      if (!enabled()) return;
      this.reportBurn(bot, `身上的火灭了;拿空桶舀 ${cellText(water)} 的水没做成(${(err as Error).message}),那格水还在`);
      return;
    }
    await sleep(USE_SETTLE_MS);
    if (!enabled()) return;
    const after = invCount(bot, (n) => n === 'water_bucket');
    const left = blockAtCell(bot, water)?.name ?? '读不到的方块';
    this.reportBurn(
      bot,
      after > before
        ? `身上的火灭了;用空桶把 ${cellText(water)} 的水舀回来了(包里水桶 ${before} → ${after})`
        : `身上的火灭了;拿空桶对 ${cellText(water)} 右键了,水没舀回来(那一格现在是${zhName(left)};包里水桶 ${before} → ${after})`,
    );
  }

  /**
   * 去最近的水里灭火。目标取离人最近的水面格:绕去更远的水,路上蹚过的近处水格会被
   * 寻路器当成要垫脚的空当。扫描只覆盖已加载区块,有区块没到时下一拍重扫。
   */
  private seekWaterWhileBurning(bot: Bot, b: NonNullable<Reflexes['burning']>): void {
    // 已有在飞的逃生目标:watchEscapeGoal 在盯零推进,不重下
    if (this.escapeGoal !== null) return;
    // mc_escape 传送在飞或执行器的逃生任务在跑:这时下的目标会在落地后把人拽回原处
    if (this.opts.escapeActive?.()) return;
    const task = this.lavaEscape === null ? this.opts.currentTask?.() ?? null : null;
    if (task) {
      this.reportBurn(
        bot,
        `身上着着火,包里没有能用的水桶;执行器正在做任务#${task.id}「${task.label}」,反射不抢身体去找水`,
        b, `task-${task.id}`,
      );
      return;
    }
    const now = Date.now();
    if (now - this.lastBurnSeekAt < Reflexes.BURN_SEEK_MS) return;
    const water = this.nearestWater(bot, b.excluded);
    if (water === null) {
      const loaded = this.columnsLoaded(bot, Reflexes.BURN_WATER_SCAN_R);
      // 区块没到齐时这次落空不算数,下一拍重扫
      if (loaded) this.lastBurnSeekAt = now;
      const why = loaded
        ? `${Reflexes.BURN_WATER_SCAN_R} 格内没有水`
        : `身边 ${Reflexes.BURN_WATER_SCAN_R} 格内还有区块没加载,暂时看不到水`;
      this.opts.diag?.write({
        lane: 'reflex', event: 'burning-no-water',
        msg: `身上还着着火,${why}`,
        data: { loaded, position: bot.entity.position, health: bot.health },
      });
      this.reportBurn(bot, `身上着着火,包里没有能用的水桶;${why}`, b, loaded ? 'no-water' : 'unloaded');
      return;
    }
    this.lastBurnSeekAt = now;
    this.opts.diag?.write({
      lane: 'reflex', event: 'burning-seek-water',
      msg: `身上还着着火,去 ${cellText(water)} 的水里灭火`,
      data: { water, position: bot.entity.position, health: bot.health },
    });
    this.setEscapeGoal(bot, 'burn', new goals.GoalBlock(water.x, water.y, water.z), water);
    this.reportBurn(bot, `身上着着火,包里没有能用的水桶;反射接管寻路,去 ${cellText(water)} 的水里灭火`);
  }

  /** 离人最近、上面不是实心也不是液体的水格。 */
  private nearestWater(bot: Bot, excluded: Set<string>): Cell | null {
    const water = (bot.registry.blocksByName as Record<string, { id: number } | undefined>).water;
    if (!water) return null;
    const surface = (pos: Vec3): boolean => {
      if (excluded.has(cellKeyOf(pos))) return false;
      const above = bot.blockAt(pos.offset(0, 1, 0));
      return !!above && above.boundingBox !== 'block' && !LIQUIDS.has(above.name);
    };
    const hit = bot.findBlocks({
      matching: [water.id], maxDistance: Reflexes.BURN_WATER_SCAN_R, count: 1,
      useExtraInfo: (blk: { position: Vec3 }) => surface(blk.position),
    }).find(surface);
    return hit ? { x: hit.x, y: hit.y, z: hit.z } : null;
  }

  /** 以人为中心、半径 r 覆盖到的区块列是否都已加载。 */
  private columnsLoaded(bot: Bot, r: number): boolean {
    const p = bot.entity.position;
    for (let cx = Math.floor((p.x - r) / 16); cx <= Math.floor((p.x + r) / 16); cx++) {
      for (let cz = Math.floor((p.z - r) / 16); cz <= Math.floor((p.z + r) / 16); cz++) {
        if (!bot.world.getColumn(cx, cz)) return false;
      }
    }
    return true;
  }

  /**
   * 离开危险格并且连着站住 `LAVA_CLEAR_DWELL_MS` 之后这一轮逃离完成。身上还着火也结算:
   * 剩下的火归灭火反射,环境冻结当场解除,bot 自己排的灭火不再被压住。
   */
  private endLavaEscape(bot: Bot, stillOnFire: boolean): void {
    const esc = this.lavaEscape;
    if (esc === null) return;
    const now = Date.now();
    // 驻留窗口:单 tick 无接触撑不住「我出来了」这句断言(见 LAVA_CLEAR_DWELL_MS)。
    // 窗口里身体仍归环境自保 —— 不结算、不写 lava-clear、不交还执行权;
    // 但冲刺这一刻就松开:窗口是给断言用的,不是让她再往前冲半秒。
    if (esc.clearSince === null) {
      esc.clearSince = now;
      if (!esc.handedOff) this.releaseDash(bot);
    }
    if (now - esc.clearSince < Reflexes.LAVA_CLEAR_DWELL_MS) return;
    this.lavaEscape = null;
    if (!esc.handedOff) this.releaseDash(bot);
    const p = bot.entity.position;
    this.lavaBout.lastClearAt = now;
    const bout = this.lavaBout.count;
    this.opts.diag?.write({
      lane: 'reflex', event: 'lava-clear',
      // 第 2 次起仍该读成「又出来了一次」,不是「又成功了一次」
      msg: `脱离了 (${Math.round(p.x)}, ${Math.round(p.y)}, ${Math.round(p.z)}),`
        + `${stillOnFire ? '身上还着着火' : '火也灭了'},生命 ${Math.ceil(bot.health ?? 0)}/${botMaxHealth(bot)}`
        + (bout > 1
          ? `;本轮第 ${bout} 次脱离(首次接触已过 ${fmtDur(now - this.lavaBout.firstAt)})`
          : ''),
      data: {
        position: p, onFire: stillOnFire, health: bot.health, ms: now - esc.startedAt,
        dwellMs: Reflexes.LAVA_CLEAR_DWELL_MS,
        bout, boutMs: now - this.lavaBout.firstAt,
      },
    });
    if (esc.reported) {
      this.opts.report({
        kind: 'reflex',
        hurt: true,
        text: `[反射] 从火里出来了,${stillOnFire ? '身上还着着火' : '火也灭了'}。生命 ${Math.ceil(bot.health ?? 0)}/${botMaxHealth(bot)}。`,
      });
    }
    // 着火不靠冻结队列来救;人在水里也站不出干燥落脚。两种情况都当场交还,其余按稳定落脚窗口。
    if (stillOnFire) this.releaseEnvironmentHoldNow(bot, '已脱离火源接触,身上还着着火,灭火不冻结队列');
    else if (bodyInWater(bot)) this.releaseEnvironmentHoldNow(bot, '火灭了,人在水里(不等干燥落脚)');
  }

  /** 两条环境伤害日志之间的最短间隔;掉血播报归 World,这里只记诊断 */
  private static readonly ENV_HURT_LOG_MS = 5_000;
  private lastEnvHurtAt = 0;

  /**
   * 环境伤害:岩浆、火、摔落、窒息……没有可打的对象。反射能做的是立刻重查一次
   * 挨烧(等下一个 tick 太晚)并把现场记下来。掉血这件事本身由 World 播报,不复述。
   */
  private onEnvironmentHurt(bot: Bot, now: number, evidence: DamageEvidence): void {
    if (this.opts.antiLava()) void this.antiLava(bot);
    if (headInWater(bot)) {
      this.hurtUnderwaterAt = now;
      const trap = this.waterTrap;
      if (trap && !trap.escalated && evidence.origin === 'packet'
        && (evidence.sourceType === 'minecraft:drown' || evidence.sourceType === 'drown')) {
        const gap = now - (trap.lastDrownHit ?? -Infinity);
        if (gap >= 500) {
          trap.consecutiveDrownHits = gap <= DROWN_HIT_WINDOW_MS;
          trap.lastDrownHit = now;
        }
      }
      if (this.drownRescueEnabled()) void this.antiDrown(bot);
    }
    // hurting=true:实心方块闷头那一路(圆石/石头)只在掉血时起手,口径在这条挂钩上
    void this.antiSuffocate(bot, true, evidence.origin === 'packet' && evidence.sourceType === 'minecraft:in_wall');
    if (now - this.lastEnvHurtAt < Reflexes.ENV_HURT_LOG_MS) return;
    this.lastEnvHurtAt = now;
    const touch = hazardTouch(bot);
    const hazard = touch.touching ?? nearestHazard(bot, Reflexes.ON_FIRE_HAZARD_R);
    this.opts.diag?.write({
      lane: 'reflex', event: 'env-hurt',
      msg: `收到伤害,尚无可确认的攻击者(生命 ${Math.ceil(bot.health ?? 0)}/${botMaxHealth(bot)})`
        + (hazard ? `,${zhName(hazard.name)}就在 ${hazard.distance.toFixed(1)} 格` : '')
        + (touch.onFire ? ',身上着着火' : ''),
      data: {
        health: bot.health, onFire: touch.onFire, touching: touch.touching,
        hazard, position: bot.entity.position, sourceType: evidence.sourceType,
        causeId: evidence.causeId, directId: evidence.directId, origin: evidence.origin,
      },
    });
  }

  private buried: { startedAt: number; block: string; digging: boolean; reported: boolean; confirmedCell?: string; retryAfter?: number; protectedReported?: boolean; clearedOnce?: boolean; triedSide?: boolean; failureReported?: boolean } | null = null;

  /**
   * 环境伤害入口启动窒息自救，启动后逐心跳复查头部方块。
   * 下落方块直接进入处理分支；其他方块须为不透明实心块且本次受伤或已有自救状态。
   * 身体所有权沿用环境身份优先级，队列冻结受 beginEnvironment 约束。
   * 先挖实际堵眼的方块；连续落沙或被拒时才尝试已畅通的安全侧向出口。
   */
  private async antiSuffocate(bot: Bot, hurting = false, inWall = false): Promise<void> {
    const confirmed = inWall || this.buried?.confirmedCell
      ? eyeObstruction(bot, inWall ? undefined : this.buried?.confirmedCell) : null;
    const headPos = confirmed?.position ?? bot.entity.position.offset(0, 1, 0);
    const head = confirmed ?? bot.blockAt(headPos);
    const faller = head !== null && isSuffocatingFaller(head.name);
    // Unattributed damage keeps the previous opaque-block rule. A native in_wall packet
    // can also start rescue for an actual collision at eye height in a transparent block.
    const solid = head !== null && !faller && head.boundingBox === 'block'
      && (confirmed !== null || head.transparent !== true && (hurting || this.buried !== null));
    if (head === null || (!faller && !solid)) {
      const was = this.buried;
      if (was === null) return;
      this.buried = null;
      bot.setControlState('forward', false);
      bot.setControlState('jump', false);
      this.opts.diag?.write({
        lane: 'reflex', event: 'buried-clear',
        msg: `从${zhName(was.block)}里挖出来了,生命 ${Math.ceil(bot.health ?? 0)}/${botMaxHealth(bot)}`,
        data: {
          block: was.block, position: bot.entity.position,
          health: bot.health, ms: Date.now() - was.startedAt,
        },
      });
      this.opts.report({
        kind: 'reflex',
        text: `[反射] 从${zhName(was.block)}里挖出来了,头那一格不再闷人,人在 ${cellText(feetOf(bot))}。`
          + `生命 ${Math.ceil(bot.health ?? 0)}/${botMaxHealth(bot)}。`,
      });
      return;
    }
    const now = Date.now();
    if (this.buried === null) {
      this.beginEnvironment(faller ? '被埋住,往上挖' : '头卡在实心方块里,挖开脱身');
      // 把人送进沙砾层的多半就是正在飞的那条路;不撤掉它会一边挖一边被拽回去
      dropGoal(bot, 'escape', '被埋住,撤掉正在飞的那条路', this.opts.diag);
      this.buried = { startedAt: now, block: head.name, digging: false, reported: false };
      this.opts.diag?.write({
        lane: 'reflex', event: 'buried',
        msg: `头${faller ? '顶' : ''}是${zhName(head.name)},被${faller ? '埋' : '闷'}住了`
          + `(生命 ${Math.ceil(bot.health ?? 0)}/${botMaxHealth(bot)}),正在挖开脱身`,
        data: { block: head.name, solid, position: bot.entity.position, health: bot.health },
      });
    }
    const esc = this.buried;
    bot.setControlState('jump', !faller);
    if (!esc.reported) {
      esc.reported = true;
      this.opts.report({
        kind: 'reflex',
        hurt: true,
        text: `[反射] ${faller ? `被${zhName(head.name)}埋住了!正在挖开脱身` : `头卡在${zhName(head.name)}里,在掉血!正在挖开脱身`}。生命 ${Math.ceil(bot.health ?? 0)}/${botMaxHealth(bot)}。`,
      });
    }
    if (confirmed) esc.confirmedCell = confirmed.position.toString();
    if (esc.digging || (esc.retryAfter !== undefined && now < esc.retryAfter)) return;
    esc.digging = true;
    try {
      if (faller) {        // Never mine a neighbour through the block enclosing our eyes. In
        // falling columns take a known open exit if the head cell fills again.
        bot.setControlState('forward', false);
        if (!esc.triedSide && (esc.clearedOnce || esc.retryAfter !== undefined)) {
          const feet = bot.entity.position.floored();
          for (const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1]] as const) {
            const at = feet.offset(dx,0,dz);
            const open = (pos:Vec3) => /^(air|cave_air|void_air)$/.test(bot.blockAt(pos)?.name ?? '');
            const support = bot.blockAt(at.offset(0,-1,0));
            if (!open(at) || !open(at.offset(0,1,0)) || support?.boundingBox !== 'block'
              || /magma|campfire|cactus|powder_snow|fire|lava/.test(support.name)) continue;
            await bot.lookAt(at.offset(.5,1.5,.5),true);
            if (this.buried !== esc || !feet.equals(bot.entity.position.floored())) return;
            if (!open(at) || !open(at.offset(0,1,0)) || bot.blockAt(at.offset(0,-1,0))?.stateId!==support.stateId) break;
            bot.setControlState('forward',true);
            // A nominally open cell can have an entity in the way. Do not
            // leave forward pressed or skip the next attempt at the head.
            esc.clearedOnce=false;
            esc.retryAfter=now+250;
            esc.triedSide=true;
            return;
          }
        }
      }
      esc.triedSide=false;
      await bot.dig(head, true);
      esc.clearedOnce=true;
    } catch (err) {
      // 挖这一下没成:若受服务端领地/副本保护则拉长退避并立刻提示传送脱困，避免每拍狂刷权限拒挖
      const detail = err instanceof Error ? err.message : String(err);
      const blocked = /受保护|保护权限|保护预检|protected/i.test(detail);
      if (this.buried === esc) {
        if (!esc.failureReported) {
          esc.failureReported=true;
          this.opts.diag?.write({lane:'reflex',event:'buried-dig-failed',msg:'头部挖掘未完成',data:{cell:head.position,block:head.name,reason:detail.slice(0,160)}});
        }
        this.buried.retryAfter = Date.now() + (blocked ? 3000 : 350);
        if (blocked && !this.buried.protectedReported) {
          this.buried.protectedReported = true;
          this.opts.report({
            kind: 'reflex',
            hurt: true,
            text: `[反射] 头部方块 ${zhName(head.name)} 受服务端保护无法挖开！请立刻使用本服传送指令、mc_escape（若可用）或侧移离开。`,
          });
        }
      }
    } finally {
      if (this.buried === esc) esc.digging = false;
    }
  }

  private fallBot: Bot | null = null;
  private fall: {
    fromY: number;
    logged: boolean;
    /** 已经为这一轮深坠叫停过任务(不论有没有拿到冻结租约),不再重复叫停 */
    handled: boolean;
    /** 队列真被冻住了才为 true:拿不到租约时没有冻结可言,落地也别报"冻结保持" */
    stopped: boolean;
    hold: QueueHoldToken | null;
    holdSince: number;
    safeSince: number | null;
    safeAt: { x: number; y: number; z: number } | null;
    safeInWater: boolean;
  } | null = null;

  /** 深坠落使原路径失效；反射不尝试空中动作，只停止任务与寻路。 */
  private watchFall(bot: Bot): void {
    if (this.fallBot !== bot) {
      this.fallBot = bot;
      this.fall = null;
    }
    if (this.opts.fallStop?.() === false) {
      if (this.fall?.stopped && this.fall.hold !== null) this.opts.resumeAfterFall(this.fall.hold);
      this.fall = null;
      return;
    }
    // Use the body's actual gliding flag, never merely an equipped elytra or a
    // requested launch. A controlled descent must not accumulate free-fall
    // distance (including a false deep landing on the next heartbeat).
    if (bot.entity.elytraFlying === true && !bot.entity.onGround) {
      if (this.fall?.stopped) {
        // A previous genuine fall already owns a queue hold. Opening a glider
        // is not safe footing and cannot silently release or lose that token.
        this.fall.safeSince = null;
        this.fall.safeAt = null;
      } else this.fall = null;
      return;
    }
    const y = bot.entity.position.y;
    const falling = !bot.entity.onGround && (bot.entity.velocity?.y ?? 0) < 0 && !bodyInWater(bot);
    // 半秒内落完的深坠两次心跳之间就着地了:落地这一拍按总落差补判一次
    const landedDeep = !falling && this.fall !== null && !this.fall.handled
      && this.fall.fromY - y >= FALL_TASK_STOP_BLOCKS;
    if (!falling && !landedDeep) {
      if (this.fall?.stopped) {
        const surface = this.environmentOwnerKind === null ? readFallRecoverySurface(bot) : null;
        if (surface === null) {
          this.fall.safeSince = null;
          this.fall.safeAt = null;
          return;
        }
        const now = Date.now();
        const p = bot.entity.position;
        const inWater = surface === 'water-surface';
        const moved = this.fall.safeAt === null
          ? Infinity
          : Math.hypot(p.x - this.fall.safeAt.x, p.y - this.fall.safeAt.y, p.z - this.fall.safeAt.z);
        // 水面换气连续成立即可；游动与浮沉不要求身体保持在同一个坐标。
        if (this.fall.safeSince === null || this.fall.safeInWater !== inWater
          || (!inWater && moved > FALL_SAFE_MOVE)) {
          this.fall.safeSince = now;
          this.fall.safeAt = { x: p.x, y: p.y, z: p.z };
          this.fall.safeInWater = inWater;
          return;
        }
        if (now - this.fall.safeSince < FALL_SAFE_FOOTING_MS) return;
        const resumed = this.fall.hold !== null && this.opts.resumeAfterFall(this.fall.hold);
        const recovery = inWater ? '浮在水面且连续换气' : '稳定落脚';
        // 令牌对不上号有两种可能:执行器换了冻结租约,或者 mc_stop/抢占已经把冻结
        // 清掉了。反射这边分不出来,措辞就只说租约失效,不替队列断言还冻着。
        this.opts.diag?.write({
          lane: 'reflex', event: 'falling-safe',
          msg: `深坠落后已在 ${cellText(feetOf(bot))} ${recovery},`
            + (resumed ? '排队计划恢复' : '旧恢复租约已失效'),
          data: { position: bot.entity.position, health: bot.health, resumed },
        });
        if (resumed) {
          this.opts.report({
            kind: 'reflex',
            text: `[反射] 深坠落后已在 ${cellText(feetOf(bot))} ${recovery},深坠那一处队列冻结解除。`,
          });
        }
      }
      this.fall = null;
      return;
    }
    if (this.fall === null) {
      this.fall = {
        fromY: y, logged: false, handled: false, stopped: false,
        hold: null, holdSince: 0, safeSince: null, safeAt: null, safeInWater: false,
      };
      return;
    }
    this.fall.safeSince = null;
    this.fall.safeAt = null;
    if (y > this.fall.fromY) this.fall.fromY = y;
    const drop = this.fall.fromY - y;
    if (!this.fall.logged && drop >= FALL_DAMAGE_BLOCKS) {
      this.fall.logged = true;
      this.opts.diag?.write({
        lane: 'reflex', event: 'falling',
        msg: `正在自由落体,已掉 ${drop.toFixed(1)} 格(生命 ${Math.ceil(bot.health ?? 0)}/${botMaxHealth(bot)})`,
        data: { fromY: this.fall.fromY, y, drop, health: bot.health, position: bot.entity.position },
      });
    }
    if (this.fall.handled || drop < FALL_TASK_STOP_BLOCKS) return;
    if (hasApprovedNavigationDrop(bot, this.fall.fromY)) {
      if (!falling) { this.fall = null; clearNavigationDrop(bot); }
      return;
    }
    // A lower destination does not establish water, a ladder or a safe landing.
    // This is already an observed deep fall; never exempt it using goal.y.
    this.fall.handled = true;
    const hold = this.opts.stopFallTask(`深坠落超过 ${FALL_TASK_STOP_BLOCKS} 格`);
    // 拿不到冻结租约(执行器不在)时队列根本没被冻:不进冻结态,免得落地那一拍
    // 报出"旧恢复租约已失效,当前冻结保持"这种与事实相反的话
    this.fall.hold = hold;
    this.fall.stopped = hold !== null;
    this.fall.holdSince = hold !== null ? Date.now() : 0;
    dropGoal(bot, 'fall', '深坠,原路径的前提已经不成立', this.opts.diag);
    this.opts.diag?.write({
      lane: 'reflex', event: 'falling-stop',
      msg: `深坠落已掉 ${drop.toFixed(1)} 格,原任务与路径已停止`
        + (hold === null ? '(没有可冻结的队列)' : ',排队计划冻结到安全落脚'),
      data: {
        fromY: this.fall.fromY, y, drop, threshold: FALL_TASK_STOP_BLOCKS,
        held: hold !== null, health: bot.health, position: bot.entity.position,
      },
    });
    this.opts.report({
      kind: 'reflex',
      text: `[反射] ${landedDeep ? '深坠落着地' : '正在深坠落'},掉了 ${drop.toFixed(1)} 格,撤掉了正在走的寻路`
        + (hold === null ? '(没有可冻结的队列)。' : ',排着的计划冻结到稳定落脚。')
        + `人在 ${cellText(feetOf(bot))},生命 ${Math.ceil(bot.health ?? 0)}/${botMaxHealth(bot)}。`,
    });
  }

  private drowning = false;
  private drownProbe: { from: Cell; dimension: string; misses: number; criticalAir: boolean } | null = null;
  private drownKeepaliveReported = false;
  private rescuedSurfaceBot: Bot | null = null;

  /** A completed, wet rescue leaves an idle swimmer on the surface between jobs. */
  needsIdleFlotation(bot: Bot | null | undefined): boolean {
    return !!bot && this.rescuedSurfaceBot === bot && this.drownRescueEnabled();
  }
  private lastDrownReportAt = 0;
  private lastDrownEscapeAt = 0;
  private submergedAt = 0;
  private waterTrap: { since: number; x: number; z: number; escalated: boolean;
    lastDrownHit?: number; consecutiveDrownHits?: boolean } | null = null;
  /** 头在水下时挨了环境伤害的时刻;HURT_UNDERWATER_WINDOW_MS 内算数 */
  private hurtUnderwaterAt = 0;
  /** 危机中头出水的起点;氧气读数不可信时靠它判「已经在换气」 */
  private surfacedAt = 0;
  private lastSubmergedDiagAt = 0;
  /** 死亡后的氧气读数可能停留在旧值；再次观察到 air_supply 变化前视为不可信。 */
  private oxygenTrusted = true;
  private oxygenSeen: number | null = null;
  /** 本轮溺水里零推进撤销过的目标格,登岸/换气点都不再选它;危机解除清空 */
  private readonly drownExcluded = new Set<string>();

  private drownRescueEnabled(): boolean {
    return this.opts.emergencyDrown?.() ?? this.opts.antiDrown();
  }

  private clearDrownRoute(bot: Bot, reason: string): void {
    const escape = this.escapeGoal;
    if (escape?.kind !== 'drown') return;
    this.escapeGoal = null;
    if (bot.pathfinder?.goal === escape.goal) dropGoal(bot, 'escape', reason, this.opts.diag);
  }

  private endDrown(bot: Bot): void {
    this.endCentering?.();
    this.endCentering = undefined;
    const active = this.drowning;
    this.rescuedSurfaceBot = null;
    const escape = this.escapeGoal;
    this.drowning = false;
    this.drownProbe = null;
    this.drownKeepaliveReported = false;
    this.waterTrap = null;
    this.submergedAt = 0;
    this.surfacedAt = 0;
    this.drownExcluded.clear();
    this.drownRouteTold = null;
    this.clearDrownRoute(bot, '紧急防溺水已关闭');
    if (!active && escape?.kind !== 'drown') return;
    if (!this.environmentOwnerKind && !goalOwnerOf(bot) && !waterControlActive(bot)) {
      bot.setControlState('jump', false);
    }
    this.releaseEnvironmentHoldNow(bot, '紧急防溺水已关闭，交还控制权', 'environment-policy-released');
    this.opts.diag?.write({ lane: 'reflex', event: 'drown-disabled',
      msg: '紧急防溺水已关闭，撤销本反射的按键、寻路与冻结租约',
      data: { position: bot.entity.position, oxygen: bot.oxygenLevel ?? null } });
  }

  private endCentering?: () => void;
  private lastCentering = -Infinity;
  private centeringAttempts = 0;

  private clearShoulder(bot: Bot, now: number): boolean {
    if (this.environmentOwnerKind !== 'drown' || this.environmentHold === null || this.buried
        || this.centeringAttempts >= 3
        || bot.physicsEnabled !== true || waterControlActive(bot) || bot.entity.vehicle
        || (bot as Bot & {vehicle?:unknown}).vehicle || now-this.lastCentering < 390
        || (bot.pathfinder?.goal && this.escapeGoal?.goal !== bot.pathfinder.goal)) return false;
    const offset = ascentShoulderOffset(bot);
    if (!offset) return false;
    this.clearDrownRoute(bot,'侧边碰到悬挑底面，先在水柱中回正');
    const release = nudgeWaterCenter(bot,offset.dx,offset.dz);
    if (!release) return false;
    this.endCentering = release;
    this.lastCentering = now;
    this.centeringAttempts++;
    this.drownProbe = null;
    this.opts.diag?.write({lane:'reflex',event:'drown-center',
      msg:'上浮时肩部触到旁格底面，短暂移回水柱中间',data:{...offset,position:bot.entity.position.clone()}});
    return true;
  }

  private async antiDrown(bot: Bot): Promise<void> {
    this.endCentering?.();
    this.endCentering = undefined;
    const now = Date.now();
    const headWet = headInWater(bot);
    const rawOxygen = bot.oxygenLevel ?? null;
    if (rawOxygen !== this.oxygenSeen) {
      this.oxygenSeen = rawOxygen;
      // 原版氧气读数 0–20;超出的是没换算的原始刻数(实测 303),同一时刻人已经在溺水掉血,不信它
      this.oxygenTrusted = rawOxygen === null || rawOxygen <= 20;
    }
    const oxygen = Math.max(0, Math.min(20, rawOxygen ?? 20));
    // 已找到的登岸路线保留到干燥落脚；只有换气目标时可在氧气恢复后交还队列。
    if (!headWet) {
      if (this.waterTrap) {
        delete this.waterTrap.consecutiveDrownHits;
        delete this.waterTrap.lastDrownHit;
      }
      if (hasDryFooting(bot)) {
        this.waterTrap = null;
        this.rescuedSurfaceBot = null;
      }
      if (!this.drowning) {
        this.submergedAt = 0;
        return;
      }
      if (this.surfacedAt === 0) this.surfacedAt = now;
      const dry = hasDryFooting(bot);
      const landing = this.escapeGoal?.kind === 'drown' && this.escapeGoal.drownPhase === 'landing';
      const air = breathingReadout(bot, { attach: false });
      const oxygenAt = Date.parse(air.oxygenUpdatedAt ?? '');
      const fresh = air.oxygen !== null && oxygenAt <= now && now - oxygenAt <= 2_000;
      const full = fresh && air.oxygen === 20;
      const breathing = full || (!fresh && now - this.surfacedAt >= SURFACED_CLEAR_MS);
      if (dry || (breathing && !landing)) {
        const why = full ? '氧气已回满 20/20' : `头部持续出水 ${Math.round((now - this.surfacedAt) / 1000)} 秒，氧气回满未核实`;
        this.drowning = false;
        this.drownProbe = null;
        this.drownKeepaliveReported = false;
        this.rescuedSurfaceBot = dry ? null : bot;
        this.submergedAt = 0;
        this.surfacedAt = 0;
        this.drownExcluded.clear();
        this.lastDrownEscapeAt = 0;
        this.clearDrownRoute(bot, dry ? '已登岸，撤销本轮救援路线' : '已换气，撤销本轮救援路线');
        bot.setControlState('jump', false);
        if (dry) this.waterTrap = null;
        this.opts.diag?.write({
          lane: 'reflex', event: 'drown-clear',
          msg: dry
            ? `离开水体并站稳了(氧气 ${oxygen}/20)`
            : `头出水且${why}(脚下还是水)`,
          data: { oxygen, oxygenTrusted: this.oxygenTrusted, dryFooting: dry, position: bot.entity.position },
        });
        this.opts.report({
          kind: 'reflex',
          text: dry
            ? `[反射] 溺水自救结束:离开水体,在 ${cellText(feetOf(bot))} 站稳了(氧气 ${oxygen}/20)。`
            : `[反射] 溺水自救结束:头出水且${why},脚下还是水,人在 ${cellText(feetOf(bot))}。`,
        });
        // 站稳那条路由 resumeEnvironmentWhenSafe 按稳定窗口交还;水面上没有那个窗口
        if (!dry) this.releaseEnvironmentHoldNow(bot, `头出水且${why}`);
        return;
      }
      if (!this.opts.escapeActive?.()) {
        this.beginEnvironment('防溺水上浮找岸');
        this.routeDrownToLand(bot, now, oxygen);
      }
      bot.setControlState('jump', bodyInWater(bot));
      return;
    }
    this.surfacedAt = 0;
    if (this.submergedAt === 0) this.submergedAt = now;
    const submergedMs = now - this.submergedAt;
    // 低频记录水下反射的等待原因：入水宽限、氧气充足或读数未刷新。
    if (now - this.lastSubmergedDiagAt >= SUBMERGED_DIAG_MS) {
      this.lastSubmergedDiagAt = now;
      this.opts.diag?.write({
        lane: 'reflex', event: 'drown-submerged',
        msg: `头在水下 ${(submergedMs / 1000).toFixed(1)}s,氧气读数 ${rawOxygen ?? '无'}${this.oxygenTrusted ? '' : '(复活后没刷新,不信)'}${this.drowning ? ',逃生中' : ''}`,
        data: {
          headWet, oxygenLevel: rawOxygen, oxygenTrusted: this.oxygenTrusted,
          submergedMs, drowning: this.drowning, position: bot.entity.position,
        },
      });
    }
    if (!this.drowning) {
      // 头在水下时掉血、周围又没有敌人:氧气已经见底,读数和计时都不必再等
      const hurtUnderwater = now - this.hurtUnderwaterAt < HURT_UNDERWATER_WINDOW_MS;
      // 入水后的前 2 秒忽略氧气读数,等待实体元数据更新。
      if (submergedMs < 2_000 && !hurtUnderwater) return;
      // 氧气读数是主判据;读数不可信或一直不跌时按水下时长兜底(20 口气原版 15 秒耗尽)
      const lowOxygen = this.oxygenTrusted && oxygen <= 6;
      const blockedAscent = passiveWaterAscentBlocked(bot);
      if (!lowOxygen && !hurtUnderwater && (progressingSwim(bot, now)
        || (!blockedAscent && submergedMs < SUBMERGED_TRIGGER_MS))) return;
      const hp = bot.health ?? 20;
      const why = hurtUnderwater
        ? `头在水下、周围没有敌人却在掉血(生命 ${Math.ceil(bot.health ?? 0)}/${botMaxHealth(bot)},已沉 ${Math.round(submergedMs / 1000)}s)`
        : lowOxygen
        ? (hp >= 16 && oxygen >= 4
          ? `水下氧气偏低(氧气 ${oxygen}/20，血量充足 ${Math.ceil(hp)}/${botMaxHealth(bot)}，已沉 ${Math.round(submergedMs / 1000)}s),正在上浮换气`
          : `快溺水了(氧气 ${oxygen}/20,已沉 ${Math.round(submergedMs / 1000)}s)`)
        : blockedAscent
        ? '短上浮没有抬高身体，改找可达的换气点或岸边'
        : `头在水下已 ${Math.round(submergedMs / 1000)} 秒${this.oxygenTrusted ? `,氧气读数 ${oxygen}/20` : ',氧气读数复活后没刷新'}`;
      this.opts.diag?.write({
        lane: 'reflex', event: 'drown-trigger',
        msg: `${why}${why.includes('正在上浮') ? '' : ',开始上浮'}`,
        data: {
          oxygen, rawOxygen, oxygenTrusted: this.oxygenTrusted, byTimer: !lowOxygen,
          position: bot.entity.position, submergedMs,
        },
      });
      this.rescuedSurfaceBot = null;
      this.drowning = true;
      this.centeringAttempts = 0;
      this.drownExcluded.clear();
      this.drownRouteTold = null;
      if (now - this.lastDrownReportAt > 20_000) {
        this.lastDrownReportAt = now;
        this.opts.report({
          kind: 'reflex',
          hurt: hp < 16 || oxygen < 4 || hurtUnderwater,
          text: `[反射] ${why}${why.includes('正在上浮') ? '。' : ',正在上浮找岸。'}`,
        });
      }
    }
    // Revoke the previous owner before setting the rescue key. Its cleanup
    // must not release the new owner's ascent.
    const explicitEscape = this.opts.escapeActive?.() ?? false;
    if (!explicitEscape) {
      this.beginEnvironment('防溺水上浮找岸');
      if (!this.clearShoulder(bot, now)) this.routeDrownToLand(bot, now, oxygen);
    }
    bot.setControlState('jump', true);
  }

  /**
   * 两级目标:自己这一列头顶被实心盖住时先游到头顶是空气的水面格换气,再找登岸点;
   * 两级都排除本轮零推进过的格,登岸点还要求头高那一层到它之间没有实心阻隔。
   */
  private routeDrownToLand(bot: Bot, now: number, oxygen: number): void {
    // Keep the same attempt and its watchdog clock. Refreshing every eight seconds
    // used to renew a blocked route indefinitely and lose its failed-target evidence.
    if (this.escapeGoal?.kind === 'drown' && bot.pathfinder?.goal === this.escapeGoal.goal) return;
    const p = bot.entity.position;
    const dimension = dimensionOf(bot);
    const criticalAir = this.oxygenTrusted && oxygen <= 6;
    const previous = this.drownProbe;
    const moved = previous === null || previous.dimension !== dimension
      || Math.hypot(previous.from.x - p.x, previous.from.z - p.z) >= 1
      || Math.abs(previous.from.y - p.y) >= 1.25;
    const probe = this.drownProbe = moved
      ? { from: { x: p.x, y: p.y, z: p.z }, dimension, misses: 0, criticalAir }
      : previous;
    const trap = this.waterTrap;
    if (trap && moved) {
      delete trap.consecutiveDrownHits;
      delete trap.lastDrownHit;
    }
    const urgent = !!trap?.consecutiveDrownHits && !trap.escalated && probe.misses > 0
      && now - (trap.lastDrownHit ?? -Infinity) <= HURT_UNDERWATER_WINDOW_MS && headInWater(bot);
    const worsening = criticalAir && !probe.criticalAir;
    probe.criticalAir = criticalAir;
    // A low-air transition or changed geometry gets an immediate chance. The heartbeat
    // still owns ascent and monitors the rescue deadline while searches are throttled.
    if (probe.misses > 0 && !urgent) this.noteWaterTrap(bot, now);
    const keepalive = probe.misses >= DROWN_KEEPALIVE_MISSES;
    const interval = keepalive ? DROWN_KEEPALIVE_INTERVAL_MS : DROWN_ROUTE_INTERVAL_MS;
    if (!moved && !worsening && !urgent && now - this.lastDrownEscapeAt <= interval) return;
    this.lastDrownEscapeAt = now;
    const up = landSearchUp(bot);
    const excluded = (c: Cell): boolean => this.drownExcluded.has(cellKeyOf(c));
    const breath = findWaterReflexBreathingCell(bot, BREATH_SEARCH_R, up, excluded);
    if (breath) {
      this.drownProbe = null;
      this.waterTrap = null;
      this.opts.diag?.write({
        lane: 'reflex', event: 'drown-breath',
        msg: `头顶被盖住,先游到 (${breath.x}, ${breath.y}, ${breath.z}) 的水面换气`,
        data: { breath, position: bot.entity.position, oxygen, excluded: [...this.drownExcluded] },
      });
      this.setEscapeGoal(bot, 'drown', new goals.GoalBlock(breath.x, breath.y, breath.z), breath, 'breathing');
      this.tellDrownRoute(
        `breath:${cellKeyOf(breath)}`,
        `[反射] 溺水自救:头顶被盖住,反射接管寻路,先游到 ${cellText(breath)} 的水面换气(氧气 ${oxygen}/20)。`,
      );
      return;
    }
    const radius = 12;
    const land = findWaterReflexBankCell(bot, radius, up, excluded);
    if (land) {
      this.drownProbe = null;
      this.waterTrap = null;
    } else {
      probe.misses++;
      this.noteWaterTrap(bot, now, urgent);
      if (urgent) return;
      if (probe.misses === DROWN_KEEPALIVE_MISSES && !this.drownKeepaliveReported) {
        this.drownKeepaliveReported = true;
        const at = feetOf(bot);
        const block = (dx: number, dy: number, dz: number) => blockAtCell(bot,
          { x: at.x + dx, y: at.y + dy, z: at.z + dz })?.name ?? null;
        const head = Math.floor(headWaterObservation(bot).eyePosition?.y ?? p.y + 1.62);
        const terrain = {
          below: block(0, -1, 0), above: block(0, head - at.y + 1, 0),
          north: block(0, 0, -1), east: block(1, 0, 0), south: block(0, 0, 1), west: block(-1, 0, 0),
        };
        const names = Object.values(terrain).map(name => name ? zhName(name) : '未加载');
        this.opts.report({
          kind: 'reflex',
          text: `[反射] 水中受阻于 ${cellText(at)}：三次未找到可达的换气点或岸。下、上、北、东、南、西分别为 ${names.join('、')}。维持上浮，降低重复寻路频率。如需自行挖顶/搭块/传送脱困，可用 mc_policy {"emergencyDrown":"off"} 主动解除防溺水接管，脱困后再设回 "default"。`,
          environmentBlock: { reason: 'no-water-exit', at, dimension, oxygen: this.oxygenTrusted && Number.isFinite(bot.oxygenLevel) ? oxygen : null,
            radius, verticalRange: up, terrain },
        });
      }
    }
    // 诊断区分朝岸移动与原地上浮,以检测横向位置没有进展的逃生循环。
    this.opts.diag?.write({
      lane: 'reflex', event: land ? 'drown-swim' : 'drown-noland',
      msg: land
        ? `往 (${land.x}, ${land.y}, ${land.z}) 的登岸点游`
        : '附近找不到能上去的岸,只能继续上浮换气',
      data: { land, position: bot.entity.position, oxygen, excluded: [...this.drownExcluded],
        misses: probe.misses, keepalive: !land && probe.misses >= DROWN_KEEPALIVE_MISSES },
    });
    if (land) {
      this.setEscapeGoal(bot, 'drown', new goals.GoalBlock(land.x, land.y, land.z), land, 'landing');
      this.tellDrownRoute(`land:${cellKeyOf(land)}`,
        `[反射] 溺水自救:反射接管寻路,往 ${cellText(land)} 的登岸点游(氧气 ${oxygen}/20)。`);
    }
  }

  /** 这一轮救援只在找到新去向时报告路线。 */
  private drownRouteTold: string | null = null;

  private tellDrownRoute(key: string, text: string): void {
    if (this.drownRouteTold === key) return;
    this.drownRouteTold = key;
    this.opts.report({ kind: 'reflex', text });
  }

  private noteWaterTrap(bot: Bot, now: number, repeatedDrowning = false): void {
    const p = bot.entity.position;
    const prior = this.waterTrap;
    if (!prior || Math.hypot(p.x - prior.x, p.z - prior.z) >= WATER_TRAP_MOVE) {
      this.waterTrap = { since: now, x: p.x, z: p.z, escalated: false };
      return;
    }
    if (prior.escalated || (!repeatedDrowning && now - prior.since < WATER_TRAP_MS)) return;
    prior.escalated = true;
    if (this.opts.waterTrapEscape?.() === false) {
      this.opts.diag?.write({
        lane: 'reflex', event: 'drown-trap-held',
        msg: `持续找不到岸且水平未推进，人在 (${Math.floor(p.x)}, ${Math.floor(p.y)}, ${Math.floor(p.z)})；waterTrapEscape 已关闭，未自动传送`,
        data: { since: prior.since, position: p },
      });
      this.opts.report({ kind: 'reflex', hurt: true,
        text: '[反射] 水里持续找不到岸且水平位置没推进；已关闭自动传送脱困，交由你决定如何处理。' });
      return;
    }
    this.opts.diag?.write({
      lane: 'reflex', event: 'drown-trap', incident: true,
      msg: `持续找不到岸且水平未推进，人在 (${Math.floor(p.x)}, ${Math.floor(p.y)}, ${Math.floor(p.z)})`,
      data: { since: prior.since, position: p, repeatedDrowning },
    });
    this.opts.report({ kind: 'reflex', hurt: true,
      text: '[反射] 水里持续找不到岸，水平位置也没推进，正在尝试已登记的安全落点。' });
    this.opts.onWaterTrap?.();
  }

  private async onHurt(
    bot: Bot,
    evidence: DamageEvidence,
  ): Promise<void> {
    if ((bot as Bot & { isAlive?: boolean }).isAlive === false || bot.health <= 0) return;
    const readiness = nativeBodyReadiness(bot);
    if (readiness && readiness.phase !== 'ready' && readiness.phase !== 'controlled-flight') return;
    const now = Date.now();
    const onHurtMode = this.opts.onHurtMode?.() ?? 'default';
    const fleeFloor = this.opts.fleeHealth();
    const actor = evidence.actor;
    if (!actor) {
      this.onEnvironmentHurt(bot, now, evidence);
      // A known projectile without a loaded owner is still a real impact. A bounded
      // low-health dodge uses its direction, never a nearby mob's guessed identity.
      if ((evidence.projectile || evidence.directId !== null) && evidence.sourcePosition
        && onHurtMode !== 'ignore' && onHurtMode !== 'report'
        && fleeFloor > 0 && (bot.health ?? 20) < fleeFloor
        && !this.opts.escapeActive?.() && !this.busyFighting
        && now - this.lastHurtReactAt >= this.opts.reactCooldownSec() * 1000) {
        const from = evidence.sourcePosition;
        const dx = bot.entity.position.x - from.x;
        const dz = bot.entity.position.z - from.z;
        const length = Math.hypot(dx, dz);
        if (length > 0.1) {
          this.lastHurtReactAt = now;
          this.opts.onLowHealth?.(bot);
          this.opts.preempt('低血受到外来伤害,来源尚未确定');
          this.setEscapeGoal(bot, 'flee', levelTravelGoal(
            bot.entity.position.x + dx / length * 8, bot.entity.position.z + dz / length * 8));
          this.opts.report({ kind: 'reflex', hurt: true,
            text: '[反射] 低血受到外来伤害,尚未确认攻击者,先离开命中方向。' });
        }
      }
      return;
    }
    const attacker = actor.entity;
    const impact = actor.name === 'unknown' ? unresolvedImpact(evidence.sourceType, evidence.projectile) : null;
    const attackerRecord = attacker as (typeof attacker & {
      entityType?: unknown; kind?: unknown; width?: unknown; height?: unknown; metadata?: unknown;
    }) | undefined;
    this.opts.diag?.write({ lane: 'reflex', event: 'damage-source',
      msg: `${evidence.origin === 'packet' ? '原始伤害包' : '实体受击事件'}的来源绑定实体 ${actor.id} (${actor.name})`,
      data: { origin: evidence.origin, sequence: evidence.sequence, sourceType: evidence.sourceType,
        causeId: evidence.causeId, directId: evidence.directId, projectile: evidence.projectile,
        loaded: !!attacker?.isValid, attacker: actor.name, health: bot.health,
        ...(!attacker?.name || attacker.name === 'unknown' ? {
          identity: impact ? 'unresolved' : 'registry',
          impact, nativeTrace: nativeEntityTrace(bot, actor.id),
          entityName: attacker?.name ?? null,
          entityType: attacker?.type ?? null,
          entityProtocolType: attackerRecord?.entityType ?? null,
          entityKind: attackerRecord?.kind ?? null,
          width: attackerRecord?.width ?? null,
          height: attackerRecord?.height ?? null,
          metaLen: Array.isArray(attackerRecord?.metadata) ? attackerRecord.metadata.length : 0,
        } : {}) } });
    // 战斗会话在场就归它:反击、血线撤退、退出闸门都是它的(反射这套 10 秒挥两下
    // 保留为 combat.enabled 关掉时的降级行为)
    if (this.opts.taskHurt?.(actor.id, actor.name)) return;
    if (onHurtMode === 'ignore') return;
    if (onHurtMode === 'report') {
      this.opts.report({ kind: 'reflex', hurt: true,
        text: `[反射] ${impact ?? `被 ${zhEntity(actor.name)} 打到`}(生命 ${Math.ceil(bot.health ?? 0)}/${botMaxHealth(bot)})，当前受击策略为只报不接管。` });
      return;
    }
    const retaliate = onHurtMode === 'fight'
      ? !inPlayerRound(bot, attacker)
      : onHurtMode === 'flee' ? false : this.opts.fightBack() && !inPlayerRound(bot, attacker);
    if ((retaliate || onHurtMode === 'flee') && this.opts.combatHurt?.(actor.id, actor.name, evidence.projectile, evidence.sourceType)) return;
    const contact = retaliate ? deferredPlayerContact(bot, attacker ?? undefined, evidence.projectile, fleeFloor) : null;
    if (contact) {
      this.opts.report({ kind: 'reflex', hurt: true, text: `[反射] ${contact.text}` });
      return;
    }
    const bleedingOut = onHurtMode === 'flee' || (fleeFloor > 0 && (bot.health ?? 20) < fleeFloor);
    if (!retaliate && !bleedingOut) return;
    // Identity is not visibility or reachability: the degraded melee loop never
    // attacks a stale entity or aims through a solid obstruction.
    if (!attacker?.isValid || bot.entities[actor.id] !== attacker
      || (!bleedingOut && !canSeeEntity(bot, attacker))) {
      this.onEnvironmentHurt(bot, now, evidence);
      return;
    }
    const distance = attacker.position.distanceTo(bot.entity.position);
    // 撤退阈值独立于反击开关;关闭反击只禁止攻击,不禁止逃逸。
    if (this.opts.escapeActive?.()) return; // 已有逃逸路径时不叠加反击或直线逃逸。
    if (this.busyFighting || now - this.lastHurtReactAt < this.opts.reactCooldownSec() * 1000) return;
    this.lastHurtReactAt = now;
    this.busyFighting = true;
    this.opts.diag?.write({
      lane: 'reflex', event: 'hurt',
      msg: `被${zhEntity(attacker.name ?? '?')}打到,生命 ${Math.ceil(bot.health ?? 0)}/${botMaxHealth(bot)}`,
      data: { attacker: attacker.name, distance: Number(distance.toFixed(1)), health: bot.health, bleedingOut },
    });
    try {
      if (bleedingOut) {
        // 血少或策略强制撤退:脱离
        if (bot.health > 0 && bot.health < fleeFloor) this.opts.onLowHealth?.(bot);
        this.opts.preempt(onHurtMode === 'flee' ? '受击策略撤退,脱离战斗' : '血量过低,脱离战斗');
        const away = bot.entity.position.minus(attacker.position).normalize().scaled(16);
        const dest = bot.entity.position.plus(away);
        this.setEscapeGoal(bot, 'flee', levelTravelGoal(dest.x, dest.z));
        this.opts.report({
          kind: 'reflex',
          hurt: true,
          text: onHurtMode === 'flee'
            ? `[反射] 被 ${attacker.name} 打到(生命 ${Math.ceil(bot.health)}/${botMaxHealth(bot)}),按受击策略脱离战斗!`
            : `[反射] 被 ${attacker.name} 打到只剩 ${Math.ceil(bot.health)}/${botMaxHealth(bot)} 血,正在脱离战斗!`,
          });
      } else {
        const weapon = bestWeapon(bot);
        if (weapon) await bot.equip(weapon, 'hand').catch(() => undefined);
        const deadline = Date.now() + 10_000;
        let swings = 0;
        let lastSwing = 0;
        let strafeLeft = false;
        let strafeAt = 0;
        try {
          while (attacker.isValid && Date.now() < deadline && !this.stopped) {
            if ((bot.health ?? 0) <= 0) break; // 人都死了,别再对着空气挥
            if (this.opts.getBot() !== bot || inPlayerRound(bot, attacker) || !canSeeEntity(bot, attacker)) break;
            const d = attacker.position.distanceTo(bot.entity.position);
            if (d > 3.5) break; // 它跑了/被打退,不追:追击是主脑的决策,不归反射
            if (Date.now() >= strafeAt) {
              strafeLeft = !strafeLeft;
              strafeAt = Date.now() + STRAFE_MS;
            }
            await aimAt(bot, attacker);
            pressMelee(bot, attacker, strafeLeft);
            if (d <= MELEE_REACH && Date.now() - lastSwing >= attackCooldownMs(bot)) {
              if (!await meleeSwing(bot, attacker, () => !inPlayerRound(bot, attacker))) break;
              swings++;
              lastSwing = Date.now();
            } else {
              await new Promise((r) => setTimeout(r, 50));
            }
          }
        } finally {
          releaseMelee(bot);
        }
        this.opts.report({
          kind: 'reflex',
          hurt: true,
          text: `[反射] 被 ${attacker.name} 攻击,反击了 ${swings} 下${attacker.isValid ? ',它还活着' : ',击杀了它'}。生命 ${Math.ceil(bot.health)}/${botMaxHealth(bot)}。`,
          });
      }
    } finally {
      this.busyFighting = false;
    }
  }
}

/** 找岸往上看几格的硬上限:再高的水柱不是「快淹死了」,是掉进了海沟 */
const LAND_SEARCH_UP_CAP = 24;

/** 登岸搜索的垂直范围按当前位置上方水柱高度确定，限制在 3–24 格。 */
export function landSearchUp(bot: Bot): number {
  const base = bot.entity.position.floored();
  for (let dy = 0; dy <= LAND_SEARCH_UP_CAP; dy += 1) {
    const b = bot.blockAt(base.offset(0, dy, 0));
    if (!b || !LIQUIDS.has(b.name)) return Math.max(3, dy);
  }
  return LAND_SEARCH_UP_CAP;
}

/** 换气点的水平搜索半径:氧气 6→0 只有 6 秒,游得到的距离就这么远 */
const BREATH_SEARCH_R = 6;
/** 水下计时兜底:头在水下连续这么久就按溺水处理,不看氧气读数 */
const SUBMERGED_TRIGGER_MS = 10_000;
/**
 * 头在水下挨环境伤害之后这么久内都算「正在淹」。原版溺水伤害每秒一下,
 * 2 秒盖住两次心跳之间的空档,再长就会把早先一次无关的伤害算进来。
 */
const HURT_UNDERWATER_WINDOW_MS = 2_000;
/** 氧气读数不可信时,头出水连续这么久算已换到气 */
const SURFACED_CLEAR_MS = 3_000;
const SUBMERGED_DIAG_MS = 2_000;

export function* nearbyAirColumns(
  bot: Bot, maxR: number, maxUp: number, excluded: (c: Cell) => boolean = () => false,
): Generator<Cell, void, unknown> {
  const base = bot.entity.position.floored();
  for (let r = 1; r <= maxR; r += 1) {
    for (let dx = -r; dx <= r; dx += 1) {
      for (let dz = -r; dz <= r; dz += 1) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
        for (let dy = maxUp; dy >= -1; dy--) {
          const feet = base.offset(dx, dy, dz);
          const below = bot.blockAt(feet.offset(0, -1, 0));
          const at = bot.blockAt(feet);
          const head = bot.blockAt(feet.offset(0, 1, 0));
          if (!below || !at || !head) continue;
          if (below.boundingBox !== 'block' || !['air', 'cave_air'].includes(at.name) || !['air', 'cave_air'].includes(head.name)) continue;
          const cell: Cell = { x: feet.x, y: feet.y, z: feet.z };
          // A dry cell is only a candidate. Explicit surface uses path search
          // so a wall on the straight ray must not hide a bank around a bend.
          if (excluded(cell)) continue;
          yield cell;
        }
      }
    }
  }
}

