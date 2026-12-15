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
