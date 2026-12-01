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
}

export type IdleReadinessCue = 'initial' | 'retry' | 'recheck';

export interface IdleReadinessWakeOptions {
  /** Time without native body work before the first cue. Defaults to 90 seconds. */
  initialIdleMs?: number;
  /** Time after the first cue before the single retry. Defaults to 180 seconds. */
  retryAfterCueMs?: number;
  /** Minimum interval for further cues when the host requests a recheck. */
  recheckAfterRetryMs?: number;
}

/** Measures one quiet period per ready connection. The host chooses what to do with a cue. */
export class IdleReadinessWakePolicy {
  private idleSinceMs: number | null = null;
  private lastCueAtMs: number | null = null;
  private retryIssued = false;
  private readonly initialIdleMs: number;
  private readonly retryAfterCueMs: number;
  private readonly recheckAfterRetryMs: number | undefined;

  constructor(options: IdleReadinessWakeOptions = {}) {
    this.initialIdleMs = options.initialIdleMs ?? INITIAL_IDLE_MS;
    this.retryAfterCueMs = options.retryAfterCueMs ?? RETRY_AFTER_CUE_MS;
    this.recheckAfterRetryMs = options.recheckAfterRetryMs;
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
  }

  /** Also call when a connection changes, or when body work begins between samples. */
  reset(): void {
    this.idleSinceMs = null;
    this.lastCueAtMs = null;
    this.retryIssued = false;
  }

  sample({ nowMs, ready, busy, recheck }: IdleReadinessSample): IdleReadinessCue | null {
    if (!ready || busy) {
      this.reset();
      return null;
    }
    if (!Number.isFinite(nowMs)) return null;
    this.idleSinceMs ??= nowMs;
    if (this.lastCueAtMs === null) {
      if (nowMs - this.idleSinceMs < this.initialIdleMs) return null;
      this.lastCueAtMs = nowMs;
      return 'initial';
    }
    const elapsedMs = nowMs - this.lastCueAtMs;
    if (this.retryIssued) {
      if (!recheck || this.recheckAfterRetryMs === undefined || elapsedMs < this.recheckAfterRetryMs) return null;
      this.lastCueAtMs = nowMs;
      return 'recheck';
    }
    if (elapsedMs < this.retryAfterCueMs) return null;
    this.retryIssued = true;
    this.lastCueAtMs = nowMs;
    return 'retry';
  }
}
