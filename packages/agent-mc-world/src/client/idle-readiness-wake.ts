const INITIAL_IDLE_MS = 90_000;
const RETRY_AFTER_CUE_MS = 180_000;

export interface IdleReadinessSample {
  nowMs: number;
  /** This connection can receive normal body work. */
  ready: boolean;
  /** The native body owns or has accepted work. Chat and model activity do not count. */
  busy: boolean;
}

export type IdleReadinessCue = 'initial' | 'retry';

/** Measures one quiet period per ready connection. The host chooses what to do with a cue. */
export class IdleReadinessWakePolicy {
  private idleSinceMs: number | null = null;
  private lastCueAtMs: number | null = null;
  private retryIssued = false;

  /** Also call when a connection changes, or when body work begins between samples. */
  reset(): void {
    this.idleSinceMs = null;
    this.lastCueAtMs = null;
    this.retryIssued = false;
  }

  sample({ nowMs, ready, busy }: IdleReadinessSample): IdleReadinessCue | null {
    if (!ready || busy) {
      this.reset();
      return null;
    }
    if (!Number.isFinite(nowMs)) return null;
    this.idleSinceMs ??= nowMs;
    if (this.lastCueAtMs === null) {
      if (nowMs - this.idleSinceMs < INITIAL_IDLE_MS) return null;
      this.lastCueAtMs = nowMs;
      return 'initial';
    }
    if (this.retryIssued || nowMs - this.lastCueAtMs < RETRY_AFTER_CUE_MS) return null;
    this.retryIssued = true;
    return 'retry';
  }
}
