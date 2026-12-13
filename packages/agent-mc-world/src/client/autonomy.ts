/** A host-local decision aid. No timer, model, game connection or action queue. */
export { IdleReadinessWakePolicy } from './idle-readiness-wake.ts';
export { acceptedIdleWork, currentIdleWork, describeIdleWork, idleTaskEffect } from './idle-work.ts';

export type ProgressSignal =
  | { kind: 'idle' | 'read' | 'blocked'; fingerprint: string }
  | { kind: 'progress'; evidenceId: string }
  | { kind: 'uncertain'; requestId: string }
  | { kind: 'resolved'; requestId: string }
  | { kind: 'busy' | 'waiting' | 'interrupted' };

export interface AutonomyTurn {
  /** Stable monotonically increasing host turn number, not a wall clock. */
  turn: number;
  signal: ProgressSignal;
}

export interface AutonomyCue {
  stage: 'inspect' | 'replan' | 'wait' | 'reconcile';
  reason: 'idle' | 'read' | 'blocked' | 'uncertain';
  repeats: number;
  originalRequestId?: string;
}

/**
 * One instance per controller, character, realm and goal. Replace it on handoff.
 * Evidence IDs denote distinct verified advances of this goal, not command IDs
 * or a new observation time. Never pass message text as a fingerprint.
 * An unresolved action blocks suggestions until its original receipt is known.
 * Cues are advice only. A host can attach them to its next scheduled turn.
 */
export class AutonomyRecoveryPolicy {
  private turn = -1;
  private signature = '';
  private repeats = 0;
  private stage = 0;
  private sinceCue = 0;
  private unresolved = new Set<string>();
  private announced = new Set<string>();
  private evidence = new Set<string>();
  private overflow = false;

  private breakRun() {
    this.signature = '';
    this.repeats = 0;
    this.sinceCue = 0;
  }

  sample({turn, signal}: AutonomyTurn): AutonomyCue | null {
    if (!Number.isSafeInteger(turn) || turn < 0 || turn <= this.turn || this.overflow) return null;
    this.turn = turn;
    const valid = (id: string) => typeof id === 'string' && /^[\w.:/-]{1,160}$/.test(id);
    if (signal.kind === 'uncertain' || signal.kind === 'resolved') {
      this.breakRun();
      const id = signal.requestId;
      if (!valid(id)) { this.overflow = true; return null; }
      if (signal.kind === 'resolved') {
        this.unresolved.delete(id);
        this.announced.delete(id);
        return null;
      }
      this.unresolved.add(id);
      if (this.unresolved.size > 64) { this.overflow = true; return null; }
      if (this.announced.has(id)) return null;
      this.announced.add(id);
      return {stage: 'reconcile', reason: 'uncertain', originalRequestId: id, repeats: 0};
    }
    if (this.unresolved.size) return null;
    if (signal.kind === 'progress') {
      if (valid(signal.evidenceId) && !this.evidence.has(signal.evidenceId)) {
        // Bound memory and fail quiet until the next goal if the host sends noisy evidence.
        if (this.evidence.size >= 256) { this.overflow = true; return null; }
        this.evidence.add(signal.evidenceId);
        this.stage = 0;
        this.breakRun();
      }
      return null;
    }
    if (!('fingerprint' in signal) || !valid(signal.fingerprint)) {
      this.breakRun();
      return null;
    }
    const key = signal.kind + ':' + signal.fingerprint;
    if (this.signature !== key) { this.breakRun(); this.signature = key; }
    this.repeats++;
    if (++this.sinceCue < 3 || this.stage >= 3) return null;
    this.sinceCue = 0;
    const stage = (['inspect', 'replan', 'wait'] as const)[this.stage++];
    return {stage, reason: signal.kind, repeats: this.repeats};
  }
}
export { ActivityPlanner, type ActivityOption, type ActivityFrame, type ActivityAdvice } from './activity-planner.ts';
