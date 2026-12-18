/** Game-only operational evidence. No inference, scheduler or automatic skill activation. */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { open, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ExecutionReceipt, ToolOutcome } from '../src/contracts/host.ts';
import type { GameMemoryScope, GameMemoryContext } from './game-memory.ts';
import { GameMemoryBook, MemoryInputError } from './game-memory.ts';

import { JournalPublisher } from './operation-publication.ts';
import { normalizePolicyEvidence } from './policy-evidence.ts';

/** A well-formed review lacks matching evidence. No positive inference was made. */
export class ExperienceEvidenceError extends Error {}

export type OperationObservation = {
  at: string; dimension: string | null; position: { x: number; y: number; z: number } | null;
  health: number | null; food: number | null; inventory: Record<string, number> | null;
};
/** Project physical stacks into new operation evidence; never alter raw snapshots or saved history. */
export function operationInventory(stacks: readonly { name: string; count: number }[], synced: boolean): Record<string, number> | null {
  if (!synced) return null;
  const totals = new Map<string, number>();
  for (const stack of stacks) totals.set(stack.name, (totals.get(stack.name) ?? 0) + stack.count);
  return Object.fromEntries(totals);
}
export type OperationAttribution = {
  controller?: 'system1' | 'system2' | 'human' | 'unknown'; sessionId?: string; decisionId?: string;
  method?: { id: string; revision: string }; memoryRefs?: string[];
  policy?: import('./policy-evidence.ts').PolicyEvidence;
};
export type OperationDecision = {
  id: string; category: string; selected: string | null; status: string;
  candidates: { id: string; ready: boolean | null; probability?: number | null }[];
  model?: string | null; elapsedMs?: number | null; inputTokens?: number | null; outputTokens?: number | null;
  sessionId?: string; contextHash?: string;
  recalledMemoryRefs?: string[];
  controller?: OperationAttribution['controller'];
  policy?: import('./policy-evidence.ts').PolicyEvidence;
};
/** Deltas measured by the authoritative combat executor during a single effect. */
export type CombatEffectObservation = {
  contextKey: string; revision: string; observedAt: string;
  damage: number; healing: number; resourceSpent: number;
};
type ExecutionDiagnostic = { code?: string; reason?: string; failedStep?: { index: number; skill: string } };
export type OperationExperience = {
  schema: 'agent-mc-experience/v1'; id: string; scopeKey: string; run: string; requestId: string;
  at: string; updatedAt: string; kind: 'decision' | 'operation'; tool: string; operations: string[];
  inputHash: string; actionHash?: string; parameters: Record<string,unknown>[]; attribution: OperationAttribution; decision: OperationDecision | null;
  before: OperationObservation | null; after: OperationObservation | null;
  execution: (Pick<ExecutionReceipt, 'kind' | 'id' | 'phase' | 'terminal'> & ExecutionDiagnostic) | null;
  dispatch: 'pending' | 'returned' | 'rejected' | 'unknown'; elapsedMs: number | null;
  goalVerified: false;
  combatEffect?: CombatEffectObservation;
  stepEffects?: Array<{ step: number; skill: string; status: string; at: number[] | null;
    changed: { target: boolean | null; inventory: boolean | null; position: boolean | null; window: boolean | null };
    coverage: 'client-visible-only'; goalVerified: false }>;
};
function cleanDiagText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const line = value.replace(/[\x00-\x1f\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  return line ? line.slice(0, max) : undefined;
}
/** Extract bounded failure code/reason from terminal receipt evidence without assuming host fields. */
export function extractExecutionDiagnostic(receipt?: ExecutionReceipt): ExecutionDiagnostic {
  if (!receipt?.terminal || receipt.phase === 'completed') return {};
  const ev = receipt?.evidence;
  if (!ev || typeof ev !== 'object') return {};
  const steps = Array.isArray(ev.steps) ? ev.steps : [];
  const failing = [...steps].reverse().find(s => s && typeof s === 'object'
    && ['fail', 'partial', 'blocked', 'failed'].includes(s.outcome)) as Record<string, unknown> | undefined;
  const decision = failing?.decision as { reason?: unknown } | undefined;
  // Native task reports project a SkillBlocked code through StepDecision.reason.
  // Some decisions carry prose there instead, so only accept an identifier as a code.
  const nativeCode = typeof decision?.reason === 'string' && /^(?:[a-z][a-z0-9_-]{1,63}|noStand|noSupport)$/u.test(decision.reason)
    ? decision.reason : undefined;
  // The first line of a route report is only its destination. Its diagnostic
  // lives below the dry-run disclaimer. Never persist the whole route menu.
  const heading = /^探路到\s*.*[:：]$/u.test(String(failing?.why ?? '').trim());
  const detail = (failing?.detail as { text?: unknown } | undefined)?.text;
  const route = heading ? [decision?.reason, detail].filter(v => typeof v === 'string')
    .map(v => v.slice(0, 2500)).join('\n') : failing?.skill==='goto' &&
        typeof decision?.reason==='string' &&
        /^(?:目标那一格站不进人|目标附近有能容身的空位 \([^)]{1,64}\)，但脚下缺少支撑|目标封在一个约)/u.test(decision.reason)
      ? decision.reason.slice(0, 120) : '';
  const routeProblem = nativeCode === 'noStand' || /目标那一格站不进人/u.test(route)
    ? { code: 'noStand', reason: '目标格被占，若只需水平接近改用二维 [x,z]，精确落脚先核对高度' }
    : nativeCode === 'noSupport' || /脚下缺少支撑/u.test(route)
      ? { code: 'noSupport', reason: '目标脚下缺少支撑，若只需水平接近改用二维 [x,z]，精确落脚先核对高度' }
      : nativeCode === 'sealed' || /目标封在一个约/u.test(route)
        ? { code: 'sealed', reason: '目标封在死角，先核对可达入口' } : undefined;
  const code = cleanDiagText(failing?.code, 64) ?? nativeCode ?? cleanDiagText(ev.code, 64) ?? routeProblem?.code;
  const reason = routeProblem?.reason ?? cleanDiagText((heading ? undefined : failing?.why) ?? failing?.reason, 160)
    ?? cleanDiagText(ev.reason ?? ev.why ?? ev.message, 160);
  const failedStep = failing && typeof failing.step === 'number' && Number.isSafeInteger(failing.step) && failing.step > 0
    && typeof failing.skill === 'string' && /^[a-z_]{1,40}$/u.test(failing.skill)
    ? { index: failing.step, skill: failing.skill } : undefined;
  return { ...(code ? { code } : {}), ...(reason ? { reason } : {}), ...(failedStep ? { failedStep } : {}) };
}
export function operationStepEffects(receipt?: ExecutionReceipt): NonNullable<OperationExperience['stepEffects']> {
  const steps = receipt?.evidence?.steps;
  if (!Array.isArray(steps)) return [];
  return steps.slice(0, 16).flatMap(step => {
    const e = step?.observedEffect;
    if (!Number.isSafeInteger(step?.step) || !e || e.schema !== 'agent-mc-observed-effect/v1'
        || e.coverage !== 'client-visible-only' || e.goalVerified !== false
        || typeof e.skill !== 'string' || !/^[a-z_]{1,50}$/.test(e.skill)
        || !['changed','unchanged','unknown'].includes(e.status) || !e.changed) return [];
    const value = (key: string) => typeof e.changed[key] === 'boolean' ? e.changed[key] : null;
    return [{ step: step.step, skill: e.skill, status: e.status,
      at: Array.isArray(e.at) && e.at.length === 3 && e.at.every(Number.isFinite) ? e.at : null,
      changed: { target: value('target'), inventory: value('inventory'), position: value('position'), window: value('window') },
      coverage: 'client-visible-only' as const, goalVerified: false as const }];
  });
}
export const experienceHash = (v: unknown): string => createHash('sha256').update(stable(v)).digest('hex');
/** Bind a proposed action to its exact execution, allowing host tool namespaces. */
export function operationActionHash(tool: string, args: Record<string, unknown>): string {
  const suffix = /^(?:[a-zA-Z][\w.-]*_)?(script|do|act|combat_tactic|flight_plan|chat|interact|move)$/.exec(tool)?.[1];
  // Citing a lesson changes attribution, never the physical action or its comparable failures.
  if (suffix === 'do' && Object.hasOwn(args, 'lessonRef')) {
    const { lessonRef: _ref, ...action } = args;
    return experienceHash([suffix, action]);
  }
  return experienceHash([suffix ?? tool, args]);
}
function stable(v: unknown): string {
  if (v === undefined) return 'null';
  if (!v || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  return '{' + Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => JSON.stringify(k) + ':' + stable(x)).join(',') + '}';
}
export const operationScopeKey = (s: GameMemoryScope) => experienceHash([s.realm, s.account, s.agent]);
const reflectionTextLimits = {requestId:128,summary:180,lesson:1800,conditions:600,counterexample:600} as const;
function bounded(v: unknown, name: string, max = 256): string {
  if (typeof v !== 'string' || !v.trim() || v.length > max || /[\x00-\x1f]/.test(v)) {
    const received=Array.isArray(v)?'array':v===null?'null':typeof v==='string'?`string (length ${v.length})`:typeof v;
    throw new MemoryInputError(`Invalid ${name}: expected a non-empty single-line string, at most ${max} UTF-16 code units, with no control characters (U+0000..U+001F); received ${received}. Supply one string within this limit, not an array or object.`);
  }
  return v;
}
const number = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? v : null;
const count = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
const name = (v: unknown) => typeof v === 'string' && /^[\w:./@-]{1,120}$/.test(v) ? v : null;
export function operationObservation(v: OperationObservation | null | undefined, now = Date.now()): OperationObservation | null {
  if (!v || !Number.isFinite(Date.parse(v.at)) || now - Date.parse(v.at) > 5000 || Date.parse(v.at) > now + 1000) return null;
  const p = v.position;
  return { at: v.at, dimension: name(v.dimension), position: p && [p.x,p.y,p.z].every(n => number(n) !== null) ? {x:p.x,y:p.y,z:p.z} : null,
    health: count(v.health), food: count(v.food), inventory: v.inventory ? Object.fromEntries(Object.entries(v.inventory).slice(0,128)
      .filter(([k,v]) => name(k) && Number.isSafeInteger(v) && v >= 0)) : null };
}
export function operationNames(args: Record<string, unknown>): string[] {
  const steps = Array.isArray(args.steps) ? args.steps : [(args.choice as {candidate?:unknown})?.candidate??args];
  return [...new Set(steps.slice(0,64).flatMap(s => s && typeof s === 'object'
    ? [name(s.skill), name(s.operation), name(s.spell), name(s.kind)].filter((x): x is string => !!x) : []))];
}
function parameters(args:Record<string,unknown>):Record<string,unknown>[] {
  const steps=Array.isArray(args.steps)?args.steps:[(args.choice as {candidate?:unknown})?.candidate??args];
  return steps.slice(0,16).map(s=>{
    if(!s||typeof s!=='object')return {};
    const result:Record<string,unknown>={};
    for(const key of ['skill','operation','spell','kind','item','block','recipe','mode']) if(name(s[key]))result[key]=s[key];
    for(const key of ['durationMs','count','targetId','distance','yawDeg','pitchDeg']) if(number(s[key])!==null)result[key]=s[key];
    for(const key of ['at','toward']) if(Array.isArray(s[key])&&s[key].length===3&&s[key].every((v:unknown)=>number(v)!==null))result[key]=s[key];
    // A two-component goto is a horizontal intent. The executor resolves its height later.
    if (s.skill === 'goto' && Array.isArray(s.at) && s.at.length === 2 && number(s.at[0]) !== null && number(s.at[1]) !== null)
      result.at = [s.at[0], s.at[1]];
    if(Array.isArray(s.keys))result.keys=s.keys.filter((k:unknown)=>['forward','back','left','right','jump','sneak','sprint'].includes(String(k))).slice(0,7);
    if(typeof s.land==='boolean')result.land=s.land;
    return result;
  });
}
function attribution(v: OperationAttribution = {}): OperationAttribution {
  const controller = v.controller ?? 'unknown';
  if (!['system1','system2','human','unknown'].includes(controller)) throw new Error('Invalid controller');
  if (v.memoryRefs && (!Array.isArray(v.memoryRefs) || v.memoryRefs.length > 12)) throw new Error('At most 12 memory references');
  return { controller, ...(v.sessionId ? {sessionId:bounded(v.sessionId,'sessionId')} : {}),
    ...(v.decisionId ? {decisionId:bounded(v.decisionId,'decisionId')} : {}),
    ...(v.method ? {method:{id:bounded(v.method.id,'method',180),revision:bounded(v.method.revision,'revision',128)}} : {}),
    ...(v.memoryRefs ? {memoryRefs:[...new Set(v.memoryRefs.map(x => bounded(x,'memoryRef',180)))]} : {}),
    ...(v.policy ? {policy:normalizePolicyEvidence(v.policy)} : {}) };
}
function normalizedDecision(v: OperationDecision): OperationDecision {
  if (!Array.isArray(v.candidates) || v.candidates.length > 32) throw new Error('At most 32 decision candidates');
  const candidates = v.candidates.map(c => ({id:bounded(c.id,'candidate',120),ready:typeof c.ready === 'boolean' ? c.ready : null,
    probability: count(c.probability) !== null && c.probability! <= 1 ? c.probability! : null}));
  if (new Set(candidates.map(c => c.id)).size !== candidates.length) throw new Error('Duplicate decision candidates');
  if (v.selected !== null && !candidates.some(c => c.id === v.selected)) throw new Error('Unknown selected candidate');
  return { id:bounded(v.id,'decisionId'), category:bounded(v.category,'category',80), selected:v.selected, status:bounded(v.status,'status',80), candidates,
    ...(v.controller ? {controller:attribution({controller:v.controller}).controller} : {}),
    model: v.model ? bounded(v.model,'model',160) : null, elapsedMs:count(v.elapsedMs), inputTokens:count(v.inputTokens), outputTokens:count(v.outputTokens),
    ...(v.sessionId ? {sessionId:bounded(v.sessionId,'sessionId')} : {}),
    ...(v.contextHash && /^[a-f0-9]{64}$/.test(v.contextHash) ? {contextHash:v.contextHash} : {}),
    ...(v.recalledMemoryRefs ? {recalledMemoryRefs:v.recalledMemoryRefs.slice(0,12).map(x=>bounded(x,'recalledMemoryRef',180))} : {}),
    ...(v.policy ? {policy:normalizePolicyEvidence(v.policy)} : {}) };
}

const RECENT_INDEX_LIMIT = 64;
const HOT_SCOPE_LIMIT = 4;
const MAX_CONCURRENT_WARMUPS = 2;
const HOT_REFRESH_MS = 30_000;
const HOT_SNAPSHOT_DELAY_MS = 250;
const HOT_SNAPSHOT_RETRIES = 3;
const HOT_SNAPSHOT_FILE = 'counterexamples.v1.json';
const HOT_SNAPSHOT_SCHEMA = 'agent-mc-counterexamples/v1';
const MAX_EXPERIENCE_BYTES = 256_000;
const EXPERIENCE_ID = /^[a-f0-9]{64}$/;

type ComparableExperience = Pick<OperationExperience, 'id' | 'run' | 'updatedAt' | 'actionHash' | 'elapsedMs'> & {
  before: { dimension: string; position: NonNullable<OperationObservation['position']>; health: number; food: number };
  inventoryHash: string;
  execution: NonNullable<OperationExperience['execution']>;
  hasAfter: boolean;
  observedDelta: { distance: number | null; health: number | null; food: number | null };
};
type HotEntry = { comparison: ComparableExperience | null; local?: true };
type HotScope = {
  ids: string[]; journalOrder: boolean; rows: Map<string, HotEntry>; nextRefreshAt: number; warming?: Promise<void>;
  revision: number; published: number; retries: number; timer?: ReturnType<typeof setTimeout>; publishing?: boolean;
};
type HotSnapshot = { schema: string; scopeKey: string; ids: string[]; rows: Array<[string, ComparableExperience | null]> };

function comparisonOf(row: OperationExperience): ComparableExperience | null {
  const { before, execution, after } = row;
  if (row.kind !== 'operation' || !row.actionHash || !before?.dimension || !before.position || !before.inventory
    || before.health === null || before.food === null || !execution?.terminal
    || !['blocked', 'failed', 'completed'].includes(execution.phase) || typeof execution.id !== 'string'
    || !execution.id.length || execution.id.length > 500) return null;
  const observed = after?.dimension === before.dimension ? after : null;
  return {
    id:row.id, run:row.run, updatedAt:row.updatedAt, actionHash:row.actionHash, elapsedMs:row.elapsedMs,
    before:{dimension:before.dimension, position:{...before.position}, health:before.health, food:before.food},
    inventoryHash:experienceHash(before.inventory), execution:structuredClone(execution), hasAfter:after != null,
    observedDelta:{
      distance:observed?.position ? Math.hypot(observed.position.x-before.position.x, observed.position.y-before.position.y, observed.position.z-before.position.z) : null,
      health:observed?.health != null ? observed.health-before.health : null,
      food:observed?.food != null ? observed.food-before.food : null,
    },
  };
}

function snapshotComparison(value: unknown, id: string): ComparableExperience | undefined {
  const row = value as Partial<ComparableExperience> | null;
  const before = row?.before, execution = row?.execution, delta = row?.observedDelta;
  if (row?.id !== id || typeof row.run !== 'string' || row.run.length > 256
    || typeof row.updatedAt !== 'string' || !Number.isFinite(Date.parse(row.updatedAt))
    || typeof row.actionHash !== 'string' || !EXPERIENCE_ID.test(row.actionHash)
    || typeof row.inventoryHash !== 'string' || !EXPERIENCE_ID.test(row.inventoryHash)
    || (row.elapsedMs !== null && count(row.elapsedMs) === null) || typeof row.hasAfter !== 'boolean'
    || !before || !name(before.dimension) || !before.position || ![before.position.x,before.position.y,before.position.z].every(Number.isFinite)
    || count(before.health) === null || count(before.food) === null
    || !delta || ![delta.distance,delta.health,delta.food].every(n => n === null || Number.isFinite(n))
    || execution?.terminal !== true || !['blocked', 'failed', 'completed'].includes(execution.phase)
    || !['task', 'method', 'observation'].includes(execution.kind) || typeof execution.id !== 'string'
    || !execution.id.length || execution.id.length > 500) return undefined;
  const code = cleanDiagText(execution.code, 64), reason = cleanDiagText(execution.reason, 160);
  const failed = execution.failedStep;
  const failedStep = failed && Number.isInteger(failed.index) && failed.index > 0
    && typeof failed.skill === 'string' && /^[a-z_]{1,40}$/.test(failed.skill)
    ? { index:failed.index, skill:failed.skill } : undefined;
  return {
    id, run:row.run, updatedAt:row.updatedAt, actionHash:row.actionHash, elapsedMs:row.elapsedMs ?? null, hasAfter:row.hasAfter,
    inventoryHash:row.inventoryHash,
    before:{dimension:before.dimension,health:before.health,food:before.food,position:{x:before.position.x,y:before.position.y,z:before.position.z}},
    execution:{kind:execution.kind,id:execution.id,phase:execution.phase,terminal:true,
      ...(code ? {code} : {}), ...(reason ? {reason} : {}), ...(failedStep ? {failedStep} : {})},
    observedDelta:{distance:delta.distance,health:delta.health,food:delta.food},
  };
}

async function readExperienceJson(file: string): Promise<unknown> {
  const handle = await open(file, 'r');
  try {
    const size = (await handle.stat()).size;
    if (!size || size > MAX_EXPERIENCE_BYTES) return null;
    return JSON.parse(await handle.readFile('utf8'));
  } finally {
    await handle.close();
  }
}

/** One immutable identity per run/request; rows update atomically. A bounded recent index never deletes evidence files. */
export class OperationExperienceBook {
  private readonly publisher = new JournalPublisher((file, bytes) => this.replace(file, bytes));
  publicationStatus() { return this.publisher.status(); }
  private readonly hotScopes = new Map<string, HotScope>();
  private readonly background = new Set<Promise<void>>();
  private activeWarmups = 0;

  constructor(private readonly directory: string) {}
  private folder(scope: GameMemoryScope) {
    for (const v of [scope.realm,scope.account,scope.agent]) bounded(v,'scope',500);
    return join(this.directory, 'operations', operationScopeKey(scope));
  }
  private hotScope(scopeKey: string): HotScope {
    const existing = this.hotScopes.get(scopeKey);
    if (existing) this.hotScopes.delete(scopeKey);
    const scope = existing ?? { ids: [], journalOrder: false, rows: new Map<string, HotEntry>(), nextRefreshAt: 0, revision: 0, published: 0, retries: 0 };
    this.hotScopes.set(scopeKey, scope);
    if (this.hotScopes.size > HOT_SCOPE_LIMIT) this.hotScopes.delete(this.hotScopes.keys().next().value!);
    return scope;
  }
  private setHotIds(state: HotScope, ids: string[]): void {
    state.ids = ids.slice(-RECENT_INDEX_LIMIT);
    const retained = new Set(state.ids);
    for (const id of state.rows.keys()) if (!retained.has(id)) state.rows.delete(id);
  }
  /** Optional history becomes available after a bounded background read. Live receipts never wait for it. */
  warmCounterexamples(scope: GameMemoryScope): Promise<void> {
    const scopeKey = operationScopeKey(scope), dir = this.folder(scope), state = this.hotScope(scopeKey);
    if (state.warming) return state.warming;
    if (performance.now() < state.nextRefreshAt || this.activeWarmups >= MAX_CONCURRENT_WARMUPS) return Promise.resolve();
    this.activeWarmups++;
    const warming = this.loadRecent(dir, scopeKey, state).catch(() => {
      // Missing or damaged warmup input is not an action failure and is retried on the next refresh.
    }).finally(() => {
      this.activeWarmups--;
      state.warming = undefined;
      state.nextRefreshAt = performance.now() + HOT_REFRESH_MS;
      this.background.delete(warming);
    });
    state.warming = warming;
    this.background.add(warming);
    return warming;
  }
  private async loadRecent(dir: string, scopeKey: string, state: HotScope): Promise<void> {
    // On Windows an asynchronous read handle can deny rename of a live journal file.
    // The optional snapshot is the only file background recall opens.
    const stored = await readExperienceJson(join(dir, HOT_SNAPSHOT_FILE)) as Partial<HotSnapshot> | null;
    if (stored?.schema !== HOT_SNAPSHOT_SCHEMA || stored.scopeKey !== scopeKey
      || !Array.isArray(stored.ids) || stored.ids.length > RECENT_INDEX_LIMIT
      || !stored.ids.every(id => typeof id === 'string' && EXPERIENCE_ID.test(id))
      || new Set(stored.ids).size !== stored.ids.length
      || !Array.isArray(stored.rows) || stored.rows.length > RECENT_INDEX_LIMIT) return;
    const ids = stored.ids;
    const rows = new Map<string, HotEntry>();
    for (const item of stored.rows) {
      if (!Array.isArray(item) || item.length !== 2 || !ids.includes(item[0])) continue;
      const [id, value] = item;
      const comparison = value === null ? null : snapshotComparison(value, id);
      if (comparison !== undefined) rows.set(id, { comparison });
    }
    if (this.hotScopes.get(scopeKey) !== state) return;
    if (!state.journalOrder) this.setHotIds(state, ids);
    for (const id of state.ids) {
      // A snapshot may predate an already confirmed local journal write.
      if (state.rows.get(id)?.local) continue;
      const entry = rows.get(id);
      if (entry) state.rows.set(id, entry);
      else if (ids.includes(id)) state.rows.delete(id);
    }
  }
  private scheduleSnapshot(dir: string, scopeKey: string, state: HotScope): void {
    if (state.timer || state.publishing) return;
    state.timer = setTimeout(() => this.startSnapshot(dir, scopeKey, state), HOT_SNAPSHOT_DELAY_MS);
    state.timer.unref();
  }
  private startSnapshot(dir: string, scopeKey: string, state: HotScope): void {
    state.timer = undefined;
    if (this.hotScopes.get(scopeKey) !== state) return;
    state.publishing = true;
    const publication = this.publishSnapshot(dir, scopeKey, state).finally(() => {
      state.publishing = false;
      this.background.delete(publication);
      if (this.hotScopes.get(scopeKey) === state && state.published !== state.revision && state.retries < HOT_SNAPSHOT_RETRIES)
        this.scheduleSnapshot(dir, scopeKey, state);
    });
    this.background.add(publication);
  }
  /** Call after stopping new operations, before releasing a shared data directory. */
  async flushSnapshots(): Promise<void> {
    while (true) {
      await this.publisher.flush();
      for (const [scopeKey, state] of this.hotScopes) {
        if (!state.timer) continue;
        clearTimeout(state.timer);
        this.startSnapshot(join(this.directory, 'operations', scopeKey), scopeKey, state);
      }
      if (!this.background.size) return;
      await Promise.all(this.background);
    }
  }
  private async publishSnapshot(dir: string, scopeKey: string, state: HotScope): Promise<void> {
    const temp = join(dir, `${HOT_SNAPSHOT_FILE}.${randomUUID()}.tmp`);
    try {
      await state.warming;
      if (this.hotScopes.get(scopeKey) !== state) { state.published = state.revision; return; }
      const revision = state.revision;
      const snapshot: HotSnapshot = { schema:HOT_SNAPSHOT_SCHEMA, scopeKey, ids:state.ids,
        rows:[...state.rows].map(([id, entry]) => [id, entry.comparison]) };
      const data = JSON.stringify(snapshot);
      if (Buffer.byteLength(data) <= MAX_EXPERIENCE_BYTES) {
        await writeFile(temp, data, { flag:'wx', mode:0o600 });
        await rename(temp, join(dir, HOT_SNAPSHOT_FILE));
      }
      state.published = revision;
      state.retries = 0;
    } catch {
      state.retries++;
      // This cache is not the journal. A held file or interrupted snapshot is safe to retry.
      await unlink(temp).catch(() => {});
    }
  }
  private serialize(value: unknown) {
    const bytes = JSON.stringify(value);
    if (Buffer.byteLength(bytes) > MAX_EXPERIENCE_BYTES) throw new Error('Experience size limit');
    return bytes;
  }
  private write(file: string, value: unknown) { this.replace(file, this.serialize(value)); }
  private replace(file: string, bytes: string) {
    const tmp = file + '.' + randomUUID() + '.tmp';
    try { writeFileSync(tmp,bytes,{flag:'wx',mode:0o600}); renameSync(tmp,file); }
    finally { if (existsSync(tmp)) unlinkSync(tmp); }
  }
  private save(scope: GameMemoryScope, row: OperationExperience, fresh = false) {
    const dir = this.folder(scope); mkdirSync(dir,{recursive:true});
    const file = join(dir,row.id+'.json');
    const state = this.hotScope(row.scopeKey);
    const committed = () => {
      // Only the durable receipt is eligible for recall.
      if (this.hotScopes.get(row.scopeKey) !== state) return;
      if (state.ids.includes(row.id)) state.rows.set(row.id, { comparison: comparisonOf(row), local:true });
      state.revision++;
      state.retries = 0;
      this.scheduleSnapshot(dir, row.scopeKey, state);
    };
    if (fresh) {
      this.write(file,row);
      const path = join(dir,'recent.json');
      const ids: string[] = existsSync(path) ? JSON.parse(this.publisher.staged(path) ?? readFileSync(path,'utf8')) : [];
      const nextIds = [...ids.filter(id=>id!==row.id),row.id].slice(-1024);
      this.publisher.write(path, this.serialize(nextIds));
      this.setHotIds(state, nextIds);
      state.journalOrder = true;
      committed();
      void this.warmCounterexamples(scope);
    } else {
      this.publisher.write(file, this.serialize(row), committed);
    }
    return structuredClone(row);
  }
  get(scope: GameMemoryScope, id: string): OperationExperience {
    return this.readRow(scope,id,false);
  }
  private readRow(scope: GameMemoryScope, id: string, updating: boolean): OperationExperience {
    if (typeof id !== 'string' || !EXPERIENCE_ID.test(id)) throw new MemoryInputError('Invalid experience ID');
    const file = join(this.folder(scope),id+'.json');
    if (!existsSync(file)) throw new ExperienceEvidenceError('Experience not found in this game scope');
    const staged = updating ? this.publisher.staged(file) : undefined;
    const row = JSON.parse(staged ?? readFileSync(file,'utf8')) as OperationExperience;
    if (row.schema !== 'agent-mc-experience/v1' || row.id !== id || row.scopeKey !== operationScopeKey(scope)) throw new Error('Experience identity mismatch');
    return row;
  }
  private recentIds(scope:GameMemoryScope):string[]{
    const file = join(this.folder(scope),'recent.json');
    return existsSync(file) ? JSON.parse(readFileSync(file,'utf8')) : [];
  }
  /** Small, factual counterexamples for the same action in a comparable scene.
   * Not a policy veto, inferred lesson, reward, or permanent context. */
  counterexamples(scope: GameMemoryScope, current: OperationExperience) {
    const before = current.before;
    const scopeKey = operationScopeKey(scope);
    if (current.scopeKey !== scopeKey || !current.actionHash || !before?.dimension || !before.position || !before.inventory
      || before.health === null || before.food === null) return [];
    if (current.execution?.terminal && current.execution.phase === 'completed' && current.after) return [];
    void this.warmCounterexamples(scope);
    const state = this.hotScopes.get(scopeKey)!;
    const found = [], physical = new Set<string>();
    const inventoryHash = experienceHash(before.inventory);
    const now = Date.parse(current.at);
    // Only scan the contiguous known history. An unresolved row could be a
    // more recent comparable success that supersedes older failures.
    for (const id of state.ids.slice().reverse()) {
      if (id === current.id) continue;
      const entry = state.rows.get(id);
      if (!entry) break;
      const row = entry.comparison;
      if (!row || row.actionHash !== current.actionHash || row.inventoryHash !== inventoryHash) continue;
      const prior = row.before, e = row.execution;
      if (prior.dimension !== before.dimension
        || Math.abs(prior.health - before.health) > 4 || Math.abs(prior.food - before.food) > 4
        || Math.hypot(prior.position.x - before.position.x, prior.position.y - before.position.y, prior.position.z - before.position.z) > 16) continue;
      const age = now - Date.parse(row.updatedAt);
      if (!Number.isFinite(age) || age < 0 || age > 24 * 3600_000) continue;
      // A more recent comparable native completion supersedes the old failure
      // for this advisory only; original evidence and goal verification survive.
      if (e.phase === 'completed' && row.hasAfter) break;
      if (!['failed', 'blocked'].includes(e.phase)) continue;
      const key = `${row.run}:${e.kind}:${e.id}`;
      if (current.execution && key === `${current.run}:${current.execution.kind}:${current.execution.id}`) continue;
      if (physical.has(key)) continue;
      physical.add(key);
      found.push({ id: row.id, run: row.run, at: row.updatedAt, execution: structuredClone(e),
        rpcElapsedMs: row.elapsedMs, observedDelta:{...row.observedDelta}, historical: true, goalVerified: false });
      if (found.length === 3) break;
    }
    return found;
  }
  private recent(scope:GameMemoryScope,input:Record<string,unknown>){
    const ids=this.recentIds(scope);
    const rows = ids.slice().reverse().map(id=>this.get(scope,id)).filter(r =>
      (!input.run || r.run===input.run) && (!input.kind || r.kind===input.kind)
      && (!input.operation || r.operations.includes(String(input.operation)) || r.decision?.category===input.operation)
      && (!input.controller || r.attribution.controller===input.controller));
    return {ids,rows};
  }
  list(scope: GameMemoryScope, input: Record<string,unknown> = {}) {
    const limit = input.limit ?? 8, offset = input.offset ?? 0;
    if (!Number.isInteger(limit) || Number(limit)<1 || Number(limit)>20 || !Number.isInteger(offset) || Number(offset)<0 || Number(offset)>1024) throw new MemoryInputError('limit 1..20, offset 0..1024');
    if(!['run','kind','operation','controller'].some(key=>input[key])){
      const ids=this.recentIds(scope);
      return {window:'latest-1024-records',retained:ids.length,total:ids.length,
        nextOffset:Number(offset)+Number(limit)<ids.length?Number(offset)+Number(limit):null,
        entries:ids.slice().reverse().slice(Number(offset),Number(offset)+Number(limit)).map(id=>this.get(scope,id)),historical:true,goalVerified:false};
    }
    const {ids,rows}=this.recent(scope,input);
    return {window:'latest-1024-records',retained:ids.length,total:rows.length, nextOffset:Number(offset)+Number(limit)<rows.length ? Number(offset)+Number(limit) : null,
      entries:rows.slice(Number(offset),Number(offset)+Number(limit)), historical:true, goalVerified:false};
  }
  begin(scope: GameMemoryScope, run: string, requestId: string, tool: string, args: Record<string,unknown>, before: OperationObservation | null, meta?: OperationAttribution) {
    const {row,fresh} = this.initialRow(scope,run,requestId,tool,args,before,meta);
    return fresh ? this.save(scope,row,true) : row;
  }
  private initialRow(scope: GameMemoryScope, run: string, requestId: string, tool: string, args: Record<string,unknown>,
    before: OperationObservation | null, meta?: OperationAttribution): {row:OperationExperience;fresh:boolean} {
    bounded(run,'run'); bounded(requestId,'requestId'); bounded(tool,'tool',120);
    const a = attribution(meta), inputHash = experienceHash([tool,args,a]), id=experienceHash([operationScopeKey(scope),run,requestId]);
    const file = join(this.folder(scope),id+'.json');
    if (existsSync(file)) {
      const old = this.readRow(scope,id,true); if (old.inputHash !== inputHash || old.requestId !== requestId || old.run !== run || old.tool !== tool) throw new Error('Experience request ID conflict');
      return {row:old,fresh:false};
    }
    const at=new Date().toISOString();
    return {fresh:true,row:{schema:'agent-mc-experience/v1',id,scopeKey:operationScopeKey(scope),run,requestId,at,updatedAt:at,
      kind:'operation',tool,operations:operationNames(args),inputHash,actionHash:operationActionHash(tool,args),parameters:parameters(args),attribution:a,decision:null,
      before:operationObservation(before),after:null,execution:null,dispatch:'pending',elapsedMs:null,goalVerified:false}};
  }
  decision(scope: GameMemoryScope, run: string, value: OperationDecision, before: OperationObservation | null) {
    const decision=normalizedDecision(value);
    // A decision has no admission phase. A concurrent recorder must never
    // see a body operation between writing its identity and the proposal.
    const {row,fresh}=this.initialRow(scope,run,`decision:${decision.id}`, 'host-decision', {},before,{controller:decision.controller??'system1',sessionId:decision.sessionId,decisionId:decision.id,policy:decision.policy});
    if (row.decision) {
      if (row.kind!=='decision' || row.execution || experienceHash(row.decision)!==experienceHash(decision))
        throw new Error('Decision ID conflict');
      return row;
    }
    // Only an exact pending stub from a pre-atomic writer can be finished.
    if (row.kind!=='operation'||row.dispatch!=='pending'||row.execution||row.after||
        row.operations.length||row.parameters.some(p=>Object.keys(p).length>0)||row.attribution.decisionId!==decision.id)
      throw new Error('Decision ID conflict');
    return this.save(scope,{...row,kind:'decision',decision,before:null,after:row.before,dispatch:'returned',elapsedMs:decision.elapsedMs??null,updatedAt:new Date().toISOString()},fresh);
  }
  finish(scope: GameMemoryScope, id: string, outcome: ToolOutcome | null, after: OperationObservation | null, elapsedMs: number,
    combatEffect?: CombatEffectObservation) {
    const row=this.readRow(scope,id,true);
    if (row.dispatch !== 'pending') return row;
    if (row.kind!=='operation'||row.tool==='host-decision') throw new Error('Cannot finish a decision as an operation');
    const raw=outcome?.execution;
    const diag = raw ? extractExecutionDiagnostic(raw) : {};
    const execution = raw ? {kind:raw.kind,id:raw.id,phase:raw.phase,terminal:raw.terminal,...diag} : null;
    const admission=(outcome?.meta?.receipt as {accepted?:boolean}|undefined)?.accepted;
    const stepEffects = operationStepEffects(outcome?.execution);
    return this.save(scope,{...row,...(!row.execution?.terminal && stepEffects.length ? {stepEffects} : {}),
      ...(raw?.terminal && !row.execution?.terminal && combatEffect ? {combatEffect:{...combatEffect}} : {}),
      dispatch:!outcome?'unknown':outcome.failed||admission===false?'rejected':'returned',execution:row.execution?.terminal?row.execution:execution,
      after:row.execution?.terminal?row.after:operationObservation(after),elapsedMs:count(elapsedMs),updatedAt:new Date().toISOString()});
  }
  terminal(scope: GameMemoryScope, id: string, receipt: ExecutionReceipt, after: OperationObservation | null) {
    const row=this.readRow(scope,id,true);
    if (row.kind!=='operation' || row.tool==='host-decision') throw new Error('Cannot attach an execution to a decision');
    if (row.execution?.terminal) return row;
    if (row.execution && (row.execution.id!==receipt.id || row.execution.kind!==receipt.kind)) throw new Error('Execution identity mismatch');
    const stepEffects = operationStepEffects(receipt);
    const diag = extractExecutionDiagnostic(receipt);
    return this.save(scope,{...row,...(stepEffects.length ? {stepEffects} : {}),execution:{kind:receipt.kind,id:receipt.id,phase:receipt.phase,terminal:receipt.terminal,...diag},
      after:operationObservation(after),updatedAt:new Date().toISOString()});
  }
  async query(args: Record<string,unknown>, ctx: GameMemoryContext, notebook: GameMemoryBook): Promise<Record<string,unknown>> {
    const rawInput=args.input??{};
    if (!rawInput || typeof rawInput!=='object' || Array.isArray(rawInput)) throw new MemoryInputError('Experience input must be an object');
    const input={...rawInput} as Record<string,unknown>;
    const operation = args.operation === undefined ? 'help' : args.operation;
    if (typeof operation !== 'string' || !['help','list','stats','get','reflect'].includes(operation))
      throw new MemoryInputError('Unknown experience operation');
    // Never silently infer a write from a nested operation in a read-classified call.
    if (operation === 'help' && Object.keys(input).length) {
      throw new MemoryInputError('Set operation at the TOP level. List evidence: {"action":"experience","operation":"list","input":{"limit":5}}. input.operation only filters by skill. Use returned evidence IDs for operation:"reflect" with top-level requestId, or operation:"distill" to group repeated failures. Nothing written.');
    }
    const fields:Record<string,string[]>={help:[],list:['operation','controller','kind','run','limit','offset','detail'],
      get:['id'],stats:['operation','controller','kind','run'],reflect:['ids','summary','lesson','conditions','counterexample','verdict']};
    // The public memory schema exposes pagination at the top level for local
    // notes. Accept those same read-only aliases explicitly, never ignore them.
    for(const key of Object.keys(args))if(!['action','operation','input','requestId'].includes(key)){
      if(operation!=='list'||!['limit','offset'].includes(key))throw new MemoryInputError(key === 'query'
        ? 'Experience has no free text query. For skills use {"action":"experience","operation":"list","input":{"operation":"goto","limit":5}}. For notes use action:search with query. Use operation:help for the exact contract.'
        : `Experience ${operation}: ${key} belongs inside input when supported; use operation:help for the exact contract`);
      if(input[key]!==undefined&&input[key]!==args[key])throw new MemoryInputError(`Conflicting experience ${key}: use one value in input or at top level`);
      input[key]=args[key];
    }
    if (operation === 'reflect') {
      if (input.ids === undefined && Array.isArray(input.evidenceIds)) {
        input.ids = input.evidenceIds;
        delete input.evidenceIds;
      }
      if (args.requestId === undefined && typeof input.requestId === 'string') {
        args = { ...args, requestId: input.requestId };
        delete input.requestId;
      }
    }
    for (const key of Object.keys(input)) if (!fields[operation].includes(key))
      throw new MemoryInputError(`Unknown experience ${operation} input field: ${key}. Allowed: ${fields[operation].join(', ')}`
        + (key === 'query' ? '. Use input.operation for the skill name or action:search for notebook text.' : ''));
    if (args.operation==='help' || !args.operation) return {protocol:'agent-mc-experience/v1',usage:'Set operation at top level, e.g. {"action":"experience","operation":"list","input":{"limit":5}}. input.operation filters by skill only.',operations:{
      list:'input:{operation?,controller?,kind?,run?,limit:1..20,offset?,detail?:summary|full}; bounded summaries by default. Top-level limit/offset are accepted when unambiguous. Follow nextOffset; get(input:{id}) expands one full record. Recent 1024 rows; exact get retains older rows.',
      get:'input:{id}; exact scope-bound evidence',stats:'input:{operation?,controller?,run?}; bounded window, not model accuracy',
      reflect:'Top-level requestId plus input:{ids,summary,lesson,conditions,counterexample,verdict}; see reflection for types, limits and a complete call. Attributed notebook lesson; no automatic activation'},
      reflection:{
        text:'All text fields are non-empty single-line strings, not arrays or objects; no control characters U+0000..U+001F. Length limits count UTF-16 code units.',
        fields:{requestId:{location:'top-level',type:'string',maxLength:reflectionTextLimits.requestId},
          ids:{location:'input',type:'array of strings',minItems:1,maxItems:8,uniqueItems:true,source:'Exact IDs returned by experience list/get in this realm/account/agent scope'},
          ...Object.fromEntries(Object.entries(reflectionTextLimits).filter(([field])=>field!=='requestId').map(([field,maxLength])=>[field,{location:'input',type:'string',maxLength}])),
          verdict:{location:'input',type:'string',enum:['helpful','harmful','unclear']}},
        example:{action:'experience',operation:'reflect',requestId:'review-1',input:{ids:['<exact ID from experience list>'],summary:'Outcome needs verification',
          lesson:'Check the observed result before repeating the method.',conditions:'The same method and relevant scene conditions apply.',counterexample:'A different scene or missing result evidence.',verdict:'unclear'}},
        evidence:'Replace the example ID with real evidence. Helpful requires a completed operation with measured before/after. A saved interpretation is neither verified mastery nor a completed goal.'},
      privacy:'No prompts, model prose, code, chat or raw arguments. Hashes and allowlisted observations/choice metadata only.',
      meaning:'RPC return, choice probability, execution completion and goal success are different. Unknown effects are never replayed.',
      next:'When applying a lesson, pass mc_do.lessonRef as mc-memory:<id>:<revision>. Stale citations are ignored. Inspect attribution.memoryRefs with experience get and compare the actual terminal outcome. SDK callers can also pass decisionId and exact method revision. distill groups distinct native failures as historical notes. Use bounded methods and discover server abilities from real help.'};
    if (args.operation==='get') {
      if (typeof input.id !== 'string') throw new MemoryInputError('Invalid experience ID');
      return {entry:this.get(ctx.scope,input.id),historical:true};
    }
    if (args.operation==='list') {
      if(input.detail!==undefined && input.detail!=='summary' && input.detail!=='full')throw new MemoryInputError('Experience list detail must be summary or full');
      const page=this.list(ctx.scope,input);
      if(input.detail==='full')return {...page,detail:'full'};
      const entries:Record<string,unknown>[]=[];let chars=0;
      for(const row of page.entries){
        const summary={id:row.id,run:row.run,requestId:row.requestId,at:row.at,updatedAt:row.updatedAt,kind:row.kind,
          tool:row.tool,operations:row.operations.slice(0,8),omittedOperations:Math.max(0,row.operations.length-8),
          controller:row.attribution.controller??'unknown',method:row.attribution.method??null,
          decision:row.decision?{id:row.decision.id,selected:row.decision.selected,status:row.decision.status}:null,
          execution:row.execution,dispatch:row.dispatch,elapsedMs:row.elapsedMs,
          observations:{before:row.before!==null,after:row.after!==null},goalVerified:false};
        const size=JSON.stringify(summary).length;
        if(entries.length&&chars+size>6000)break;
        entries.push(summary);chars+=size;
      }
      const next=Number(input.offset??0)+entries.length;
      return {...page,entries,nextOffset:next<page.total?next:null,detail:'summary',
        omitted:'Parameters, observations, candidates and policy remain in the original record. Use get with input:{id}; absence in this summary is not absence of evidence.'};
    }
    if (args.operation==='stats') {
      const {rows}=this.recent(ctx.scope,input);
      const counts:Record<string,number>={}; for(const r of rows){const key=r.kind==='decision'?`decision:${r.decision?.status}`:`operation:${r.execution?.phase??r.dispatch}`;counts[key]=(counts[key]??0)+1;}
      return {window:'latest-1024-records',sampleSize:rows.length,from:rows.at(-1)?.at??null,to:rows[0]?.at??null,counts,
        measuredPairs:rows.filter(r=>r.kind==='operation'&&r.before&&r.after).length,goalSuccessRate:null,modelAccuracy:null,masteryVerified:false};
    }
    if (args.operation!=='reflect') throw new MemoryInputError('Unknown experience operation');
    const rawRequestId = args.requestId !== undefined
      ? args.requestId
      : `reflect-${experienceHash([input.ids ?? [], input.summary ?? '', input.verdict ?? '']).slice(0, 16)}`;
    const requestId=bounded(rawRequestId,'reflection requestId',reflectionTextLimits.requestId);
    if (!Array.isArray(input.ids)||input.ids.length<1||input.ids.length>8||new Set(input.ids).size!==input.ids.length
      || !Array.from(input.ids).every(id => typeof id === 'string' && EXPERIENCE_ID.test(id)))
      throw new MemoryInputError('Use 1..8 unique evidence IDs');
    if (typeof input.verdict !== 'string' || !['helpful','harmful','unclear'].includes(input.verdict))
      throw new MemoryInputError('Invalid verdict. Supply one string: helpful, harmful or unclear.');
    const rows=input.ids.map(id=>this.get(ctx.scope,id));
    if (input.verdict==='helpful' && !rows.some(r=>r.kind==='operation'&&r.dispatch==='returned'&&r.execution?.terminal&&r.execution.phase==='completed'&&r.before&&r.after))
      throw new ExperienceEvidenceError('Helpful review needs a completed operation and measured before/after. Advice or RPC acceptance is insufficient. No review saved.');
    const body={ids:input.ids,summary:bounded(input.summary,'summary',reflectionTextLimits.summary),lesson:bounded(input.lesson,'lesson',reflectionTextLimits.lesson),
      conditions:bounded(input.conditions,'conditions',reflectionTextLimits.conditions),counterexample:bounded(input.counterexample,'counterexample',reflectionTextLimits.counterexample),verdict:input.verdict};
    const reviewId=experienceHash([operationScopeKey(ctx.scope),requestId]), digest=experienceHash(body), reference=`mc-experience:${reviewId}`;
    const dir=this.folder(ctx.scope);mkdirSync(dir,{recursive:true});const file=join(dir,`review-${reviewId}.json`);
    const old=existsSync(file)?JSON.parse(readFileSync(file,'utf8')):null;
    if(old&&old.digest!==digest)throw new ExperienceEvidenceError('Reflection request ID conflict');
    if(old?.receipt)return {...old.receipt,duplicate:true};
    this.write(file,{digest,body,status:'pending'});
    // Recover a local save after process loss before receipt publication. Never repeat a remote model request.
    const found=notebook.execute({action:'search',kind:'lesson',query:reviewId,dimension:'*',limit:20},ctx).entries as {id:string;source:{reference?:string}}[];
    const match=found.find(e=>e.source.reference===reference);
    const saved=match?notebook.execute({action:'get',id:match.id},ctx):notebook.execute({action:'remember',kind:'lesson',summary:body.summary,
      content:JSON.stringify({reviewId,...body,attribution:'Agent interpretation of core observations; causality and mastery unverified',
        evidence:rows.map(r=>({id:r.id,run:r.run,requestId:r.requestId,phase:r.execution?.phase??r.dispatch,method:r.attribution.method??null,decisionId:r.attribution.decisionId??null}))}),
      tags:['operation-experience',...new Set(rows.flatMap(r=>r.operations).map(n=>n.slice(0,48)))].slice(0,12),
      source:{kind:'agent_note',speaker:ctx.scope.agent,reference}},ctx);
    const entry=saved.entry as {id:string;revision:number};
    const receipt={saved:true,note:{id:entry.id,revision:entry.revision},reviewId,verdict:body.verdict,masteryVerified:false,goalVerified:false,
      next:'Search/get this lesson at the next applicable scene; record adoption via memoryRefs and evaluate new outcomes. Remote sync is explicit.'};
    this.write(file,{digest,body,receipt});return receipt;
  }
}
