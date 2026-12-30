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
// Only for an otherwise idle body. A queue priority is control intent while
// work exists, but cannot fix the same rejected entity interaction.
const DRAINED_FAILURE_MS = 3_000;
interface Identity { key?: string; interaction?: string; strike?: string }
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

  private latestInteraction?: Admission & { interaction: string };
  private latestStrike?: number;

  key(scope: string, frame: ReceiptFrame | undefined, mode: string, steps: readonly SkillCall[]): string | undefined {
    return this.identify(scope, frame, mode, steps).key;
  }

  identify(scope: string, frame: ReceiptFrame | undefined, mode: string, steps: readonly SkillCall[]): Identity {
    if (!scope || !frame || !Number.isSafeInteger(frame.through) || frame.through < 0 || !frame.session || !steps.length) return {};
    // A strike is never an ordinary idempotent order. Track just one plain
    // autonomous swing for the separate, live no-target check below.
    const first = steps[0];
    const strike = mode === 'replace' && steps.length === 1 && first.skill === 'attack'
      && !!first.target && !('dryRun' in first && first.dryRun) && (!first.mode || first.mode === 'auto' || first.mode === 'melee')
      && !first.weapon && first.times === undefined && !first.noRetreat;
    if (!strike && steps.some(s => excluded.has(s.skill) || ('dryRun' in s && s.dryRun))) return {};
    // Only entity interaction can be reused across a change in priority.
    // Compare the entire parsed order, including any leading probes.
    const interaction = steps.some(s => s.skill === 'use') && steps.every(s =>
      s.skill === 'observe' || s.skill === 'probe' ||
      (s.skill === 'use' && !s.at && (!!s.target || s.entityId !== undefined)));
    if (mode === 'now' && !interaction) return {};
    const canonical = JSON.stringify([scope, frame.session, steps], (_, value) =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
    const order = createHash('sha256').update(canonical).digest('hex');
    if (strike) return { strike:'strike:' + order };
    return { key:mode === 'now' ? undefined : mode + ':' + order, interaction:interaction ? order : undefined };
  }

  admittedTask(id: number, key?: string, interaction?: string, strike?: string): void {
    if (!key) this.reset();
    // Neither an immediate interaction nor a strike gets a generic key.
    key ??= interaction ?? strike;
    this.latestStrike = strike ? id : undefined;
    this.latestInteraction = key && interaction ? { id, key, interaction } : undefined;
    if (!key) return;
    this.recent.delete(key);
    for (const [other, prior] of this.admitted) {
      if (prior.key === key) this.admitted.delete(other);
    }
    this.admitted.set(id, { id, key });
    while (this.admitted.size > 64) this.admitted.delete(this.admitted.keys().next().value!);
  }

  settle(id: number, phase: string, text: string, at: number, allFailed = false): void {
    if (phase === 'suspended' || phase === 'resumed' || phase === 'reflex') return;
    const admission = this.admitted.get(id);
    if (!admission) return;
    this.admitted.delete(id);
    if (id === this.latestInteraction?.id && (phase !== 'blocked' || !allFailed)) this.latestInteraction = undefined;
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

  readDrained(interaction: string | undefined, frame: ReceiptFrame | undefined, now: number,
    idle: () => boolean): ToolOutcome | undefined {
    const prior = this.latestInteraction;
    if (!interaction || !prior || prior.interaction !== interaction) return;
    const receipt = this.recent.get(prior.key);
    if (!receipt || receipt.id !== prior.id || receipt.phase !== 'blocked' || now - receipt.at > DRAINED_FAILURE_MS) return;
    const result = this.read(prior.key, frame, now);
    return result && idle() ? result : undefined;
  }

  // A delayed decision can arrive just after the last swing drained the
  // queue. Do not reuse a prior hit if another swing could still be useful.
  readDrainedStrike(strike: string | undefined, frame: ReceiptFrame | undefined, now: number,
    idleAndAbsent: () => boolean): ToolOutcome | undefined {
    if (!strike) return;
    const prior = this.recent.get(strike);
    if (!prior || prior.id !== this.latestStrike || prior.phase !== 'done' || now - prior.at > 3_000) return;
    const result = this.read(strike, frame, now);
    if (!result || !idleAndAbsent()) return;
    return { ...result, text: result.text + '\n当前范围内没有匹配目标，未追加攻击。战果以实况为准。' };
  }

  reset(): void {
    this.latestStrike = undefined;
    this.latestInteraction = undefined;
    this.admitted.clear();
    this.recent.clear();
  }
}
