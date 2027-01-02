import { readAside, type GoalAside } from './goal-aside.ts';
import { checkedWitness } from './goal-physical-witness.ts';
import { arrivalHeight, heightIssue } from './goal-measurements.ts';
import { validBoatReturn } from './goal-boat-return.ts';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { acquisitionValid } from './goal-acquisition.ts';
import { passageContract, validPassage } from './goal-passage.ts';
import { attestedChange } from './goal-production.ts';
import { parseGoalPlan, type GoalPlan } from './goal-plan.ts';
import { validateExploration } from './goal-exploration.ts';
import { normalizeLegacyMcZhText } from './names.ts';
import type { GoalTable, MinecraftGoal } from './goal-board.ts';

export interface GoalCheckpointScope { realm: string; account: string; agent: string }
export interface GoalCheckpoint {
  schema: 'agent-mc-goals/v1';
  scope: GoalCheckpointScope;
  savedAt: number;
  goals: MinecraftGoal[];
  aside?: GoalAside;
}
const MAX_BYTES = 1024 * 1024;
const scopeKey = (scope: GoalCheckpointScope) => createHash('sha256')
  .update(JSON.stringify([scope.realm, scope.account, scope.agent])).digest('hex');
const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

/** Convert the internal normalized predicates back through the public parser.
 * Recovery must not invent a weaker predicate or reuse a stale observation. */
function planInput(plan: GoalPlan): unknown[] {
  return plan.steps.map(step => ({
    ...(step.id ? { id: step.id } : {}),
    ...(step.dependsOn?.length ? { dependsOn: [...step.dependsOn] } : {}),
    do: step.do, judgment: step.judgment,
    verify: step.verify?.map(probe => {
      const value = structuredClone(probe) as unknown as Record<string, unknown>;
      for (const key of ['count', 'matched', 'equals']) {
        const compare = value[key] as { op?: string; n?: number } | null;
        if (compare && typeof compare === 'object') value[key] = `${compare.op}${compare.n}`;
      }
      // The normal form records omitted blueprint options as null; the public
      // input contract distinguishes omission from an explicitly invalid null.
      if (probe.source === 'blueprint') {
        if (probe.loaded === null) delete value.loaded;
        if (probe.matched === null) delete value.matched;
      }
      if ('region' in probe) {
        value.region = [probe.region.min, probe.region.max]; value.dimension = probe.region.dimension;
      }
      return value;
    }) ?? null,
  }));
}

export function createGoalCheckpoint(scope: GoalCheckpointScope, goals: readonly MinecraftGoal[], savedAt = Date.now()): GoalCheckpoint {
  const checkpoint: GoalCheckpoint = { schema: 'agent-mc-goals/v1', scope: { ...scope }, savedAt, goals: structuredClone([...goals]) };
  // Validate the same public boundary on both writes and reads.
  restoreGoalCheckpoint(checkpoint, scope);
  return checkpoint;
}

/** Restores only an intention projection. No task, movement, current inventory,
 * location or mechanical verification survives this boundary. Host judgments
 * retain their original note/time as historical claims, not independent proof. */
export function restoreGoalCheckpoint(value: unknown, scope: GoalCheckpointScope): MinecraftGoal[] {
  if (!scope || [scope.realm, scope.account, scope.agent].some(v => typeof v !== 'string' || !v)) throw Error('Invalid goal scope');
  if (!value || typeof value !== 'object' || Buffer.byteLength(JSON.stringify(value)) > MAX_BYTES) throw Error('Invalid goal checkpoint');
  const saved = value as GoalCheckpoint;
  if (saved.schema !== 'agent-mc-goals/v1' || !saved.scope || scopeKey(saved.scope) !== scopeKey(scope)
    || !finite(saved.savedAt) || !Array.isArray(saved.goals) || saved.goals.length > 5) throw Error('Goal checkpoint schema or scope mismatch');
  const slots = new Set<number>();
  return saved.goals.map(goal => {
    if (!goal || !Number.isInteger(goal.slot) || goal.slot < 1 || goal.slot > 5 || slots.has(goal.slot)
      || typeof goal.text !== 'string' || !goal.text.trim() || !finite(goal.at)
      || typeof goal.realTime !== 'string' || !Number.isFinite(Date.parse(goal.realTime))
      || (goal.day !== null && !finite(goal.day))
      || (goal.revision !== undefined && (!Number.isInteger(goal.revision) || goal.revision < 1))
      || !goal.plan || !Array.isArray(goal.plan.steps) || goal.plan.steps.length > 12) throw Error('Invalid goal checkpoint entry');
    slots.add(goal.slot);
    for (const key of ['kind', 'target', 'blueprint', 'projectId', 'siteId', 'structureId', 'blockerReason'] as const) {
      if (goal[key] != null && typeof goal[key] !== 'string') throw Error('Invalid goal checkpoint metadata');
    }
    if (goal.evidenceScope !== undefined && (typeof goal.evidenceScope !== 'string'
      || !goal.evidenceScope.trim() || goal.evidenceScope.length > 160)) throw Error('Invalid goal evidence scope');
    if (goal.status !== undefined && !['active', 'paused', 'blocked'].includes(goal.status)) throw Error('Invalid goal checkpoint status');
    if (goal.blockerKind !== undefined && goal.blockerKind !== null
      && !['material_shortage', 'access', 'dependency', 'other'].includes(goal.blockerKind)) throw Error('Invalid goal checkpoint blockerKind');
    if (goal.revisionStartedAt !== undefined && !finite(goal.revisionStartedAt)) throw Error('Invalid goal checkpoint revisionStartedAt');
    if (goal.lastProgressAt !== undefined && !finite(goal.lastProgressAt)) throw Error('Invalid goal checkpoint lastProgressAt');
    if (goal.blockedSince !== undefined && !finite(goal.blockedSince)) throw Error('Invalid goal checkpoint blockedSince');
    if (goal.resumedAt !== undefined && !finite(goal.resumedAt)) throw Error('Invalid goal checkpoint resumedAt');
    if (goal.recheckHold !== undefined && typeof goal.recheckHold !== 'boolean') throw Error('Invalid goal hold');
    const delivery=goal.delivery;
    if (delivery!==undefined && (!delivery||typeof delivery.item!=='string'||!/^[a-z][a-z0-9_]{1,63}$/.test(delivery.item)
      ||!Number.isSafeInteger(delivery.required)||delivery.required<1||delivery.required>999999||goal.blueprint))
      throw Error('Invalid goal delivery');
    if (goal.criteriaWeakened !== undefined && typeof goal.criteriaWeakened !== 'boolean') throw Error('Invalid goal criteriaWeakened');
    if (goal.signAnchor !== undefined && goal.signAnchor !== null) {
      const a = goal.signAnchor;
      if (!finite(a.x) || !finite(a.y) || !finite(a.z) || typeof a.dimension !== 'string' || !a.dimension
        || (a.text !== undefined && typeof a.text !== 'string')) {
        throw Error('Invalid goal checkpoint signAnchor');
      }
    }
    const hold=goal.materialHold;
    const validHold=hold && goal.status==='blocked' && goal.blockerKind==='material_shortage'
      && hold.revision===(goal.revision??1) && !goal.recheckHold && Array.isArray(hold.bill)
      && hold.bill.length>0 && hold.bill.length<=256
      && hold.bill.every(line=>line && typeof line.item==='string' && /^[a-z0-9_]+$/.test(line.item)
        && Number.isSafeInteger(line.required) && line.required>0)
      && new Set(hold.bill.map(line=>line.item)).size===hold.bill.length;
    const progress = goal.progress;
    if (progress != null && (!finite(progress.current) || progress.current < 0
      || (progress.total !== null && (!finite(progress.total) || progress.total < 0))
      || (progress.unit !== null && typeof progress.unit !== 'string'))) throw Error('Invalid goal progress');
    const plan = parseGoalPlan(planInput(goal.plan));
    if ('error' in plan) throw Error(`Invalid checkpoint plan: ${plan.error}`);
    plan.steps.forEach((step, i) => {
      const previous = goal.plan.steps[i];
      if (finite(previous.physicalSince) && previous.physicalSince>=goal.at && previous.physicalSince<=saved.savedAt) {
        step.physicalSince=previous.physicalSince;
      }
      if (previous?.blocker && typeof previous.blocker.reason === 'string' && previous.blocker.reason.trim() && finite(previous.blocker.blockedAt)) {
        step.blocker = { reason: normalizeLegacyMcZhText(previous.blocker.reason), blockedAt: previous.blocker.blockedAt };
      }
      if (step.judgment && previous.state === 'judged' && previous.evidence && 'note' in previous.evidence
        && typeof previous.evidence.note === 'string' && previous.evidence.note.trim()
        && finite(previous.evidence.judgedAt)) {
        step.state = 'judged';
        step.evidence = { note: normalizeLegacyMcZhText(previous.evidence.note), judgedAt: previous.evidence.judgedAt };
        const witness=checkedWitness(step,previous.evidence.physical,
          Math.max(goal.at,goal.revisionStartedAt??0,step.physicalSince??0),previous.evidence.judgedAt);
        if (witness && previous.evidence.judgedAt<=saved.savedAt) step.evidence.physical=witness;
        const sample = previous.evidence.heightSample;
        if (sample && arrivalHeight(step) && !heightIssue(step, sample, previous.evidence.judgedAt)
            && sample.observedAt >= Math.max(goal.at,goal.revisionStartedAt??0) && sample.observedAt <= saved.savedAt) {
          const {dimension,y,observedAt} = sample;
          step.evidence.heightSample = {dimension,y,observedAt};
        }
        const recovery=previous.evidence.boatReturn;
        if (validBoatReturn(step,recovery,Math.max(goal.at,goal.revisionStartedAt??0),previous.evidence.judgedAt)
            && previous.evidence.judgedAt<=saved.savedAt) {
          const {dimension,entityId,boat,sailedAt,pickedAt,before,after}=recovery;
          step.evidence.boatReturn={dimension,entityId,boat,sailedAt,pickedAt,before,after};
        }
        const trip=previous.evidence.passage;
        const target=trip && passageContract(step);
        if (target && validPassage(target,trip) && trip.startedAt>=Math.max(goal.at,goal.revisionStartedAt??0)
            && trip.arrivedAt<=previous.evidence.judgedAt && previous.evidence.judgedAt<=saved.savedAt) {
          const {dimension,from,to,ticks,startedAt,arrivedAt,originBlock,landingBlock}=trip;
          step.evidence.passage={dimension,from:[...from],to:[...to],ticks,startedAt,arrivedAt,originBlock,landingBlock};
        }
        // Retain the provenance of an accepted status only on the same bound goal.
        // A new close still has to pass the live extension checks.
        if (goal.evidenceScope && previous.evidence.verifiedAttempt === goal.evidenceScope) {
          step.evidence.verifiedAttempt = goal.evidenceScope;
        }
        // Keep only the small historical sample bound to the claim. Never
        // restore held items or a live verification from a checkpoint.
        const acq=previous.evidence.acquisition;
        if (acq && acq.observedAt>=goal.at && acq.observedAt<=previous.evidence.judgedAt
            && acquisitionValid(step,previous.evidence.note,acq)) {
          const {dimension,observedAt,via}=acq;
          if (via==='item') step.evidence.acquisition={via,dimension,observedAt,item:acq.item,count:acq.count};
          else if (via==='block') step.evidence.acquisition={via,dimension,observedAt,block:acq.block,at:[...acq.at]};
          else if (via==='harvest') {
            if(acq.startedAt>=Math.max(goal.at,goal.revisionStartedAt??0) && previous.evidence.judgedAt<=saved.savedAt)
              step.evidence.acquisition={via,dimension,observedAt,startedAt:acq.startedAt,item:acq.item,count:acq.count};
          } else if (acq.startedAt>=goal.at) step.evidence.acquisition={via,dimension,observedAt,
            startedAt:acq.startedAt,items:acq.items.map(({item,before,after})=>({item,before,after}))};
        }
        const change=previous.evidence.production;
        if (change && change.observedAt>=goal.at && change.observedAt<=previous.evidence.judgedAt
            && attestedChange(step,previous.evidence.note,change)) {
          const {operation,item,before,after,dimension,observedAt}=change;
          step.evidence.production={operation,item,before,after,dimension,observedAt};
        }
        if (previous.evidence.observation) {
          const observed = previous.evidence.observation;
          validateExploration({ ...goal, exploration: [observed] });
          if (observed.step !== i + 1) throw Error('Wrong exploration step');
          step.evidence.observation = structuredClone(observed);
        }
        step.completedAt = previous.evidence.judgedAt;
      }
    });
    validateExploration(goal);
    return { ...(goal.exploration ? { exploration: structuredClone(goal.exploration) } : {}), slot: goal.slot, revision: goal.revision ?? 1, text: normalizeLegacyMcZhText(goal.text), kind: goal.kind ?? null,
      target: goal.target ? normalizeLegacyMcZhText(goal.target) : null, blueprint: goal.blueprint ?? null, progress: progress ? { ...progress } : null,
      ...(goal.evidenceScope !== undefined ? { evidenceScope: goal.evidenceScope } : {}),
      ...(goal.projectId !== undefined ? { projectId: goal.projectId } : {}),
      ...(goal.siteId !== undefined ? { siteId: goal.siteId } : {}),
      ...(goal.structureId !== undefined ? { structureId: goal.structureId } : {}),
      ...(goal.status !== undefined ? { status: goal.status } : {}),
      ...(goal.blockerKind !== undefined ? { blockerKind: goal.blockerKind } : {}),
      ...(validHold ? {materialHold:structuredClone(hold)} : {}),
      ...(goal.blockerReason !== undefined ? { blockerReason: goal.blockerReason ? normalizeLegacyMcZhText(goal.blockerReason) : null } : {}),
      ...(goal.signAnchor !== undefined ? { signAnchor: goal.signAnchor ? { ...goal.signAnchor, ...(goal.signAnchor.text ? { text: normalizeLegacyMcZhText(goal.signAnchor.text) } : {}) } : null } : {}),
      ...(goal.revisionStartedAt !== undefined ? { revisionStartedAt: goal.revisionStartedAt } : {}),
      ...(goal.lastProgressAt !== undefined ? { lastProgressAt: goal.lastProgressAt } : {}),
      ...(goal.blockedSince !== undefined ? { blockedSince: goal.blockedSince } : {}),
      ...(goal.resumedAt !== undefined ? { resumedAt: goal.resumedAt } : {}),
      ...(goal.recheckHold && goal.status === 'blocked' ? { recheckHold: true } : {}),
      ...(delivery ? {delivery:{item:delivery.item,required:delivery.required}} : {}),
      ...(goal.criteriaWeakened ? { criteriaWeakened: true } : {}),
      day: goal.day, realTime: goal.realTime, at: goal.at, plan, recoveredAt: saved.savedAt };
  });
}

/** Five-slot snapshots only, written on semantic mutations, never a transcript.
 * A corrupt existing file is kept intact until explicit storage clear/repair. */
export class GoalCheckpointBook {
  private readonly invalid = new Set<string>();
  private readonly memory = new Map<string,GoalCheckpoint>();
  constructor(private readonly directory: string | null) {}
  load(scope: GoalCheckpointScope): MinecraftGoal[] {
    return this.loadTable(scope).list;
  }
  loadTable(scope: GoalCheckpointScope): GoalTable {
    const decode = (value: unknown): GoalTable => {
      const list = restoreGoalCheckpoint(value, scope);
      const saved = value as GoalCheckpoint;
      const aside = readAside(saved.aside, Date.now());
      return {list, ...(aside && aside.writtenAt <= saved.savedAt ? {aside} : {})};
    };
    if (!this.directory) {const saved=this.memory.get(scopeKey(scope));return saved?decode(saved):{list:[]};}
    const key = scopeKey(scope), file = join(this.directory, `${key}.json`);
    try {
      if (statSync(file).size > MAX_BYTES) throw Error('Goal checkpoint exceeds size limit');
      return decode(JSON.parse(readFileSync(file, 'utf8')));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {list:[]};
      this.invalid.add(key); throw error;
    }
  }
  save(scope: GoalCheckpointScope, goals: readonly MinecraftGoal[], aside?: GoalAside): void {
    const key = scopeKey(scope);
    if (this.invalid.has(key)) throw Error('Existing goal checkpoint is invalid; retained for explicit repair');
    const checkpoint=createGoalCheckpoint(scope, goals);
    const note=readAside(aside, checkpoint.savedAt);
    if (note) {
      checkpoint.aside = note;
      if (Buffer.byteLength(JSON.stringify(checkpoint)) > MAX_BYTES) throw Error('Goal checkpoint exceeds size limit');
    }
    if(!this.directory){this.memory.set(key,checkpoint);return;}
    const data = JSON.stringify(checkpoint);
    mkdirSync(this.directory, { recursive: true });
    const file = join(this.directory, `${key}.json`), temp = `${file}.${randomUUID()}.tmp`;
    try { writeFileSync(temp, data, { flag: 'wx', mode: 0o600 }); renameSync(temp, file); }
    finally { try { unlinkSync(temp); } catch { /* renamed or no temporary file */ } }
  }
  clear(): void {
    this.memory.clear();
    if (this.directory) {
      let names: string[];
      try { names = readdirSync(this.directory); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') names = []; else throw error; }
      for (const name of names) if (/^[a-f0-9]{64}\.json$/.test(name)) unlinkSync(join(this.directory, name));
    }
    this.invalid.clear();
  }
}
