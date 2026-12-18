import { constructionChoice } from './idle-work.ts';
import type { WorldRequestFacts } from './contracts.ts';

const INITIAL_IDLE_MS = 90_000;
const RETRY_AFTER_CUE_MS = 180_000;

export interface IdleReadinessSample {
  nowMs: number;
  /** This connection can receive normal body work. */
  ready: boolean;
  /** The native body owns or has accepted work. Chat and model activity do not count. */
  busy: boolean;
  /** The host has an unresolved body outcome worth checking again. */
  recheck?: boolean;
  /** A host-attested bounded wait which currently owns the activity. A
   * background timer, such as a furnace ETA, is not an exclusive wait. */
  waitingUntilMs?: number;
}

export type IdleReadinessCue = 'initial' | 'retry' | 'recheck';

export interface IdleReadinessWakeOptions {
  /** Time without native body work before the first cue. Defaults to 90 seconds. */
  initialIdleMs?: number;
  /** Time after the first cue before the single retry. Defaults to 180 seconds. */
  retryAfterCueMs?: number;
  /** Minimum interval for further cues when the host requests a recheck. */
  recheckAfterRetryMs?: number;
  /** Keep a recheck bounded in hosts which cannot establish repeated progress. */
  maxRechecks?: number;
}

/** Measures one quiet period per ready connection. The host chooses what to do with a cue. */
export class IdleReadinessWakePolicy {
  private idleSinceMs: number | null = null;
  private lastCueAtMs: number | null = null;
  private retryIssued = false;
  private rechecks = 0;
  private firstRefusal: number | null = null;
  private retryEdge: number | null = null;
  private lastRecovery: number | null = null;
  private readonly initialIdleMs: number;
  private readonly retryAfterCueMs: number;
  private readonly recheckAfterRetryMs: number | undefined;
  private readonly maxRechecks: number;

  constructor(options: IdleReadinessWakeOptions = {}) {
    this.initialIdleMs = options.initialIdleMs ?? INITIAL_IDLE_MS;
    this.retryAfterCueMs = options.retryAfterCueMs ?? RETRY_AFTER_CUE_MS;
    this.recheckAfterRetryMs = options.recheckAfterRetryMs;
    this.maxRechecks = options.maxRechecks ?? Infinity;
    if (!Number.isSafeInteger(this.initialIdleMs) || this.initialIdleMs < 1) {
      throw new RangeError('initialIdleMs must be a positive integer');
    }
    if (!Number.isSafeInteger(this.retryAfterCueMs) || this.retryAfterCueMs < 1) {
      throw new RangeError('retryAfterCueMs must be a positive integer');
    }
    if (this.recheckAfterRetryMs !== undefined
      && (!Number.isSafeInteger(this.recheckAfterRetryMs) || this.recheckAfterRetryMs < this.retryAfterCueMs)) {
      throw new RangeError('recheckAfterRetryMs must be an integer at least as large as retryAfterCueMs');
    }
    if (options.maxRechecks !== undefined && (!Number.isSafeInteger(this.maxRechecks) || this.maxRechecks < 0)) {
      throw new RangeError('maxRechecks must be a nonnegative integer');
    }
  }

  /** Also call when a connection changes, or when body work begins between samples. */
  reset(): void {
    this.idleSinceMs = null;
    this.lastCueAtMs = null;
    this.retryIssued = false;
    this.rechecks = 0;
    this.clearRefusals();
    this.lastRecovery = null;
  }

  /** A new directed conversation invalidates the previous outbound draft. */
  clearRefusals(): void {
    this.firstRefusal = this.retryEdge = null;
  }

  /** A rejected retry is new evidence of a stuck plan, not body work.
   * Two refusals can buy one fresh decision, never a timer-driven poll. */
  noteRefusal(nowMs: number): void {
    if (!Number.isFinite(nowMs) || this.idleSinceMs == null || nowMs < this.idleSinceMs
      || this.lastRecovery != null && nowMs - this.lastRecovery < 120_000) return;
    if (this.firstRefusal == null || nowMs < this.firstRefusal || nowMs - this.firstRefusal > 90_000) {
      this.firstRefusal = nowMs;
      this.retryEdge = null;
    } else if (this.retryEdge == null) this.retryEdge = nowMs;
  }

  /**
   * An optional host decision, never a command. A paused project alone isn't
   * enough. Require simultaneous native, readiness, board and empty queue
   * readings. The first retry can already offer a concrete choice. A single
   * later check uses the existing sample budget, not a recurring timer.
   */
  parkedOpportunity(facts: WorldRequestFacts | null | undefined, nowMs: number, canExplore = false) {
    if (this.lastCueAtMs === null || this.idleSinceMs === null
      || !Number.isFinite(nowMs) || nowMs < this.lastCueAtMs || this.rechecks > 0) return;
    const body = facts?.performanceActivity, work = facts?.idleWork, q = facts?.liveQueue, r = facts?.readiness;
    if (!facts?.world?.key || body?.mode !== 'idle' || !body.scopeId || body.inventoryRecovery || body.parkedBoatId != null
      || !Number.isFinite(body.observedAt) || nowMs < body.observedAt || nowMs - body.observedAt > 10_000
      || !work || work.sampledAtMs !== body.observedAt || work.meal || work.goal || work.furnace
      || work.intention || work.bodyReady
      || !r || r.at !== body.observedAt || r.afterBlock
      || r.collaboration || r.meal || r.engaging || r.submerged || r.escaping || r.commandBusy || r.windowId != null
      || q?.observedAt !== body.observedAt || q.hold !== null || q.running !== null || q.waiting?.length !== 0) return;
    // One re-evaluation on the existing budget. Do not repeat the original
    // failure or require another state change just to check a prerequisite.
    const ids = r.blockedGoalsOnly;
    const multi = ids && ids.length>1 && ids.length<=5 && new Set(ids).size===ids.length
      && ids.every(n=>Number.isSafeInteger(n) && n>0 && n<100)
      && work.projectHold && work.obstacle && ids.includes(work.projectHold.slot) && ids.includes(work.obstacle.slot);
    if (!r.pausedGoalsOnly && work.project && (work.recheck && !ids?.length
      || !work.recheck && (multi || !work.projectHold && ids?.length===1 && ids[0]===work.project.slot))) {
      const advice = constructionChoice(work, true);
      if (advice) return {advice, due:this.retryIssued && body.observedAt-this.idleSinceMs>=120_000};
    }
    if (work.blockedBuild) return;
    // No recorded failure is a pause. A different route is eligible only
    // when every slot is explicitly blocked and its last obstacle is current.
    const blocked = !work.parked && !r.pausedGoalsOnly && work.obstacle && r.blockedGoalsOnly;
    const parked = !work.obstacle && r.pausedGoalsOnly && !r.blockedGoalsOnly?.length && work.parked;
    if (!blocked && !parked) return;
    const slots = blocked || work.parked!.slots;
    const { item, night } = work.parked ?? {};
    if (!Array.isArray(slots) || !slots.length || slots.length > 5 ||
      !slots.every(n => Number.isSafeInteger(n) && n > 0 && n < 100)) return;
    if (blocked && !slots.includes(work.obstacle!.slot)) return;
    const lead = slots.map(n => '#' + n).join('/') + (blocked
      ? ' 受阻，先保留。可换办法补前提；没新证据不重复结案或在原位换半径重扫。'
      : ' 继续暂存。');
    const advice = night
      ? '现在是夜里。若有床且允许睡觉，可安全入睡，或在掩体内备好下一次出门的口粮和工具。按实际结果核对。'
      : item === 'fishing_rod' ? '有钓竿。若附近有安全水边，可钓一份口粮，按渔获验收。'
      : item === 'filled_map' ? '有地图。可补绘一段安全边界，按实际新增的图面核对。'
      : item === 'writable_book' ? '有书与笔。可把亲自确认的地标和返程线索写入游戏内的书。'
      : canExplore ? '可选一条不破坏建筑的返程路线，找出入口。适合短探时可用 mc_do {"explore":{"distance":24,"goal":"核实附近一处可通行的路口作为返程地标"}}，按实到位置和所见验收。'
      : '可从已知地标选一处，用 walkOnly 实走一段安全的返程路，按实际到达的位置验收。';
    return { advice: lead + advice, due: this.retryIssued && body.observedAt - this.idleSinceMs >= 120_000 };
  }

  sample({ nowMs, ready, busy, recheck, waitingUntilMs }: IdleReadinessSample): IdleReadinessCue | null {
    if (!ready || busy) {
      this.reset();
      return null;
    }
    if (!Number.isFinite(nowMs)) return null;
    if (typeof waitingUntilMs === 'number' && Number.isFinite(waitingUntilMs) && waitingUntilMs > nowMs) {
      this.reset();
      return null;
    }
    this.idleSinceMs ??= nowMs;
    if (this.lastCueAtMs === null) {
      if (nowMs - this.idleSinceMs < this.initialIdleMs) return null;
      this.lastCueAtMs = nowMs;
      return 'initial';
    }
    const elapsedMs = nowMs - this.lastCueAtMs;
    if (this.retryIssued) {
      if (this.retryEdge != null && this.recheckAfterRetryMs !== undefined
        && nowMs >= this.retryEdge && nowMs - this.retryEdge < 90_000
        && elapsedMs >= this.recheckAfterRetryMs) {
        this.lastRecovery = this.lastCueAtMs = nowMs;
        this.clearRefusals();
        return 'recheck';
      }
      if (!recheck || this.rechecks >= this.maxRechecks || this.recheckAfterRetryMs === undefined
        || elapsedMs < this.recheckAfterRetryMs) return null;
      this.lastCueAtMs = nowMs;
      this.rechecks++;
      return 'recheck';
    }
    if (elapsedMs < this.retryAfterCueMs) return null;
    this.retryIssued = true;
    this.lastCueAtMs = nowMs;
    return 'retry';
  }
}
