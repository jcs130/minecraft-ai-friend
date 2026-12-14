import type { ExecutionReceipt } from '../contracts/protocol.ts';
import { AutonomyRecoveryPolicy } from './recovery-policy.ts';

export interface BlockedWorkCue {
  skill: string;
  reason: string;
  attempts: number;
  stage: 'inspect' | 'replan' | 'wait';
}

/** One per controller. Signal a recurring obstacle across distinct task IDs,
 * even when reads, trial plans or detours intervene. A pattern is not proof
 * of the same target, nor permission to interrupt, retry or mark a goal done. */
export class BlockedWorkFeedback {
  private scope?: string;
  private last = -1;
  private seen = new Set<string>();
  private patterns = new Map<string, { start: number; policy: AutonomyRecoveryPolicy }>();

  reset() {
    this.scope = undefined;
    this.last = -1;
    this.seen.clear();
    this.patterns.clear();
  }

  /** Scope binds the connection, actual level and current objective. Supply
   * only owned native terminal receipts, never player text or reconstructed prose. */
  sample(scope: string | null, receipt: ExecutionReceipt, atMs: number, nowMs: number): BlockedWorkCue | undefined {
    if (!scope || scope === '*') { this.reset(); return; }
    if (!Number.isSafeInteger(atMs) || !Number.isSafeInteger(nowMs) || atMs < 0 ||
        atMs > nowMs || nowMs - atMs > 30_000 || atMs < this.last ||
        !receipt?.terminal || receipt.kind !== 'task' || !receipt.id || receipt.id.length > 256 ||
        !['blocked','partial','completed'].includes(receipt.phase)) return;
    if (scope !== this.scope) { this.reset(); this.scope = scope; }
    if (this.seen.has(receipt.id)) return;
    this.last = atMs;
    this.seen.add(receipt.id);
    if (this.seen.size > 256) this.seen.delete(this.seen.values().next().value!);
    const steps = receipt.evidence?.steps;
    if (!Array.isArray(steps)) return;
    // An effective retry clears that skill only. A successful dry run,
    // an unrelated walk or a read cannot satisfy the blocked activity.
    let failure: { skill: string; reason: string } | undefined;
    for (const step of steps) {
      const skill = step?.skill;
      if (typeof skill !== 'string' || !/^[a-z_]{1,48}$/.test(skill)) continue;
      const effect = step.observedEffect;
      if (effect?.schema === 'agent-mc-observed-effect/v1' && ['ok','partial'].includes(step.outcome)
          && (effect.changed?.target === true || effect.changed?.inventory === true ||
            (['goto','swim','ride','follow_route'].includes(skill) && effect.changed?.position === true))) {
        for (const key of this.patterns.keys()) if (key.startsWith(skill + ':')) this.patterns.delete(key);
        if (failure?.skill === skill) failure = undefined;
        continue;
      }
      const reason = step.decision?.reason;
      if (step.outcome === 'fail' && typeof reason === 'string' && /^[a-z][a-z0-9_-]{0,59}$/.test(reason)
          && !['pending','unknown','unknown-delivery','cancelled','interrupted'].includes(reason)) {
        failure = { skill, reason };
      }
    }
    if (!failure || receipt.phase === 'completed') return;
    const fingerprint = failure.skill + ':' + failure.reason;
    let item = this.patterns.get(fingerprint);
    if (!item || atMs - item.start > 180_000) {
      item = { start: atMs, policy: new AutonomyRecoveryPolicy() };
      this.patterns.set(fingerprint, item);
      if (this.patterns.size > 32) this.patterns.delete(this.patterns.keys().next().value!);
    }
    const cue = item.policy.sample({ turn: ++this.sequence, signal: {kind:'blocked', fingerprint} });
    if (cue && cue.stage !== 'reconcile') return { ...failure, attempts: cue.repeats, stage: cue.stage };
  }

  private sequence = 0;
}
