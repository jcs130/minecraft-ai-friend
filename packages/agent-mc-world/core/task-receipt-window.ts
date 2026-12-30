import { createHash } from 'node:crypto';
import type { SkillCall } from './skills.ts';
import type { ToolOutcome } from '../src/contracts/host.ts';

/** A host's event watermark is evidence about the decision input, never supplied
 * by the model. An omitted watermark leaves ordinary fresh repeats untouched. */
export interface ReceiptFrame {
  through: number;
  session: string;
}
interface Admission { key: string; id: number }
interface Terminal extends Admission { at: number; phase: 'done' | 'blocked' | 'partial'; text: string }

const MAX_AGE = 12_000;
const MAX_RECEIPTS = 16;
const excluded = new Set(['control', 'attack', 'eat', 'drink', 'flee', 'escape', 'land',
  'fight', 'chat', 'follow', 'wait', 'look', 'guard', 'ride', 'swim', 'respawn', 'stop']);

/** Distinct from queue.pending. The first task may already have left the queue
 * between request assembly and tool invocation. Never allocate another id or
 * emit a second terminal. Only compare fully parsed identical ordered steps. */
export class TaskReceiptWindow {
  private readonly admitted = new Map<number, Admission>();
  // Two distinct tasks can finish while a third decision is being decoded.
  // Keep the latest outcome for each order, not just the last packet.
  private readonly recent = new Map<string, Terminal>();

  key(scope: string, frame: ReceiptFrame | undefined, mode: string, steps: readonly SkillCall[]): string | undefined {
    if (!scope || !frame || !Number.isSafeInteger(frame.through) || frame.through < 0 || !frame.session
      || !steps.length || mode === 'now' || steps.some(s => excluded.has(s.skill) || ('dryRun' in s && s.dryRun))) return;
    const canonical = JSON.stringify([scope, frame.session, mode, steps], (_, value) =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
    return createHash('sha256').update(canonical).digest('hex');
  }

  admittedTask(id: number, key?: string): void {
    // A control takeover or untracked order is an explicit continuity boundary.
    if (!key) { this.reset(); return; }
    this.recent.delete(key);
    for (const [other, prior] of this.admitted) {
      if (prior.key === key) this.admitted.delete(other);
    }
    this.admitted.set(id, { id, key });
    while (this.admitted.size > 64) this.admitted.delete(this.admitted.keys().next().value!);
  }

  settle(id: number, phase: string, text: string, at: number): void {
    if (phase === 'suspended' || phase === 'resumed' || phase === 'reflex') return;
    const admission = this.admitted.get(id);
    if (!admission) return;
    this.admitted.delete(id);
    if (phase !== 'done' && phase !== 'partial' && phase !== 'blocked') return;
    for (const [key, item] of this.recent) {
      if (at - item.at > MAX_AGE) this.recent.delete(key);
    }
    this.recent.set(admission.key, { ...admission, at, phase, text: text.slice(0, 420) });
    while (this.recent.size > MAX_RECEIPTS) this.recent.delete(this.recent.keys().next().value!);
  }

  read(key: string | undefined, frame: ReceiptFrame | undefined, now: number): ToolOutcome | undefined {
    if (!key || !frame) return;
    const last = this.recent.get(key);
    if (!last || last.at <= frame.through || now < last.at || now - last.at > MAX_AGE) return;
    const phase = last.phase === 'done' ? 'completed' : last.phase;
    return {
      text: '[原单回执 #'+last.id+' · '+phase+'] 本次决策尚未覆盖这条回执，相同步骤未重发。\n'+last.text,
      data: { status: 'reused', code: 'queue.terminal-in-transit', dispatched:false, executed:false,
        original: { id:last.id, phase, terminal:true, at:last.at }, goal_completed:false, retryable:false },
      meta: { admission: { accepted:false, dispatched:false, existingTaskId:last.id } },
      feedback: { outcomeKind:'ok_reused', code:'queue.terminal-in-transit' },
    };
  }

  reset(): void {
    this.admitted.clear();
    this.recent.clear();
  }
}
