import { createHash } from 'node:crypto';
import type { ExecutionReceipt } from '../contracts/protocol.ts';

type Row = Record<string, unknown>;
const row = (x: unknown): Row => x && typeof x === 'object' && !Array.isArray(x) ? x as Row : {};
const label = (s: unknown) => typeof s === 'string' ? s.trim().replace(/\s+/gu, ' ').slice(0, 180) : '';
const positive = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n > 0;
const floor = (v: unknown) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite) ? v.map(Math.floor) : undefined;

/** Private, bounded per-step checkpoint. No raw inputs or transport identifiers. */
export type TaskWatchdogSample = { progress: true } | { key: string; correction: boolean };

/** Use the original terminal BEFORE its prose or evidence is clipped for the model.
 * A failed approach can change position without changing the intended site. */
export function taskWatchdogSample(tool: string, args: Row, failed: boolean, text: string,
  terminal?: ExecutionReceipt): { sample?: TaskWatchdogSample; obstacle?: string } {
  if (terminal && (!terminal.terminal || terminal.kind === 'observation')) return {};
  const evidence = terminal?.evidence;
  if (terminal?.kind === 'method') {
    const work = row(evidence?.work);
    const routine = row(evidence?.routine ?? work.routine);
    const code = label(evidence?.code);
    const id = label(routine.id);
    const phase = terminal.phase;
    if (phase === 'completed' && id && code === 'work_completed' && work.outcome === 'completed'
        && work.goalCompleted === true) return {sample:{progress:true}};
    if (phase !== 'blocked' && phase !== 'rejected' && phase !== 'partial') return {};
    // The runtime, not the script return value, sets the trusted routine and
    // outcome code. Distinct work sites and measured remaining work matter,
    // but waits, run IDs, request IDs and log text must never reset a stall.
    const params = row(args.params ?? row(args.routine).params);
    const targets = ['dimension','at','chest','from','to','anchor','blueprint','waypoints','item','items','target','entityId']
      .map(k => params[k]);
    const reason = code || label(work.reason) || phase;
    const identity = id ? [id,routine.version] : label(evidence?.sourceHash) || label(row(args.routine).id);
    const signature = [tool,identity,targets,reason,phase,work.remaining,work.inventoryDelta];
    const key = createHash('sha256').update(JSON.stringify(signature)).digest('hex');
    return {sample:{key,correction:false},obstacle:[tool,id,reason].filter(Boolean).join(' ')};
  }
  const steps = Array.isArray(evidence?.steps) ? evidence.steps.map(row) : [];
  const stalled = failed || terminal?.phase === 'blocked' || terminal?.phase === 'rejected';
  const siteDeltas = steps.map(s => row(row(s.observation).project).matchedDelta).filter(Number.isFinite);
  if (siteDeltas.some(positive)) return {sample:{progress:true}};
  // An explicit zero/negative site measurement wins over movement, spent materials
  // and a partial execution. An unavailable measurement is not evidence of zero.
  const flatSite = siteDeltas.length > 0 && terminal?.phase === 'partial';
  if (!stalled && !flatSite) {
    if (!terminal || !['completed', 'partial'].includes(terminal.phase) || siteDeltas.length) return {};
    const progress = steps.some(s => {
      if (!['ok', 'partial'].includes(String(s.outcome))) return false;
      const decision = row(s.decision), effect = row(s.observedEffect), changed = row(effect.changed);
      if (decision.unit === 'items') return positive(decision.completed);
      if (row(s.observation).kind === 'build' && row(s.observation).project) return false;
      return effect.schema === 'agent-mc-observed-effect/v1'
        && (changed.target === true || changed.inventory === true || changed.equipment === true
          || (changed.position === true && ['goto','follow','walk','swim','ride','flight','transit'].includes(String(s.skill))));
    });
    return progress ? {sample:{progress:true}} : {};
  }

  const root = steps.find(s => s.outcome === 'fail') ?? steps.find(s => s.outcome === 'partial') ?? {};
  const effect = row(root.observedEffect), after = row(effect.after), project = row(row(root.observation).project);
  const index = Number.isSafeInteger(root.step) ? Number(root.step) - 1 : 0;
  const call = Array.isArray(args.steps) ? row(args.steps[index]) : args;
  const skill = label(root.skill) || label(call.skill) || label(call.verb) || tool;
  const reason = label(root.code) || label(row(root.decision).reason) || label(root.why)
    || label(evidence?.reason) || label(row(root.detail).text)
    || (terminal ? terminal.phase : label(text));
  const target = effect.at ?? call.at ?? call.anchors ?? call.on ?? call.target;
  const obstacle = [skill, target && JSON.stringify(target).slice(0, 80), reason].filter(Boolean).join(' ');
  const correction = failed && !terminal &&
    /参数修正|invalid_arguments|minimal_legal_example|Invalid .*argument|must be|required|missing|expected|未知参数|缺少必填|格式错误/iu.test(text);
  const signature = [tool, skill, effect.dimension, target, call.material, call.item, call.entityId,
    call.blueprint, project.key, project.versionId, project.anchor, project.matchedAfter,
    floor(after.position), row(after.target).stateId, row(after.target).name, reason];
  const key = createHash('sha256').update(JSON.stringify(signature)).digest('hex');
  return {sample:{key, correction}, obstacle};
}

/** Rebuild the same watchdog from a ticket's own ordered receipts after a yield.
 * Reads, window boundaries, turn IDs and repeated acceptances are neutral. */
export class TaskWatchdog {
  private failures = 0;
  private repeated = 0;
  private last = '';
  private correctionUsed = false;
  constructor(private readonly limit: number) {}

  record(sample?: TaskWatchdogSample) {
    if (!sample || this.limit <= 0) return;
    if ('progress' in sample) {
      this.failures = this.repeated = 0;
      this.last = '';
      this.correctionUsed = false;
      return;
    }
    if (sample.correction && !this.correctionUsed) {
      this.correctionUsed = true;
      return;
    }
    // A changed method on an explicitly resumed blocked ticket gets a fresh
    // attempt. The original failure still counts if the obstacle is identical.
    if (this.last !== sample.key && (this.repeated >= 2 || this.failures >= this.limit)) this.failures = 0;
    this.repeated = this.last === sample.key ? this.repeated + 1 : 1;
    this.last = sample.key;
    this.failures++;
    if (this.repeated >= 2 || this.failures >= this.limit)
      return {failures:this.failures, repeated:this.repeated};
  }
}
