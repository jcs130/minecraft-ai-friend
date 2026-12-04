/** Game-only operational evidence. No inference, scheduler or automatic skill activation. */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ExecutionReceipt, ToolOutcome } from '../src/contracts/host.ts';
import type { GameMemoryScope, GameMemoryContext } from './game-memory.ts';
import { GameMemoryBook } from './game-memory.ts';
import { normalizePolicyEvidence } from './policy-evidence.ts';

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
  const nativeCode = typeof decision?.reason === 'string' && /^[a-z][a-z0-9_-]{1,63}$/u.test(decision.reason)
    ? decision.reason : undefined;
  const code = cleanDiagText(failing?.code, 64) ?? nativeCode ?? cleanDiagText(ev.code, 64);
  const reason = cleanDiagText(failing?.why ?? failing?.reason, 160)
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
    throw new Error(`Invalid ${name}: expected a non-empty single-line string, at most ${max} UTF-16 code units, with no control characters (U+0000..U+001F); received ${received}. Supply one string within this limit, not an array or object.`);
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

export type OperationExperienceBookOptions = {
  hotReadBudgetMs?: number;
  now?: () => number;
};

const RECENT_INDEX_LIMIT = 64;
const ROW_CACHE_LIMIT = 256;
const DEFAULT_HOT_READ_BUDGET_MS = 100;

/** One immutable identity per run/request; rows update atomically. A bounded recent index never deletes evidence files. */
export class OperationExperienceBook {
  private readonly hotReadBudgetMs: number;
  private readonly now: () => number;
  private readonly rowCache = new Map<string, OperationExperience>();
  private readonly recentIdsCache = new Map<string, { sig: string; ids: string[] }>();
  private readonly recentIndexSig = new Map<string, string>();

  constructor(private readonly directory: string, options: OperationExperienceBookOptions = {}) {
    this.hotReadBudgetMs = typeof options.hotReadBudgetMs === 'number' && options.hotReadBudgetMs > 0
      ? options.hotReadBudgetMs : DEFAULT_HOT_READ_BUDGET_MS;
    this.now = options.now ?? (() => performance.now());
  }
  private folder(scope: GameMemoryScope) {
    for (const v of [scope.realm,scope.account,scope.agent]) bounded(v,'scope',500);
    return join(this.directory, 'operations', operationScopeKey(scope));
  }
  private cacheRow(scopeKey: string, row: OperationExperience): void {
    const key = `${scopeKey}:${row.id}`;
    if (this.rowCache.has(key)) this.rowCache.delete(key);
    this.rowCache.set(key, structuredClone(row));
    if (this.rowCache.size > ROW_CACHE_LIMIT) {
      const oldest = this.rowCache.keys().next().value;
      if (oldest !== undefined) this.rowCache.delete(oldest);
    }
  }
  private statSig(file: string): string | null {
    try {
      const st = statSync(file);
      return `${st.mtimeMs}:${st.size}`;
    } catch {
      return null;
    }
  }
  private hydrateRecentIndex(scope: GameMemoryScope): void {
    const scopeKey = operationScopeKey(scope);
    const indexFile = join(this.folder(scope), 'recent-index.json');
    const sig = this.statSig(indexFile);
    if (!sig || this.recentIndexSig.get(scopeKey) === sig) return;
    try {
      const parsed = JSON.parse(readFileSync(indexFile, 'utf8')) as unknown;
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          const row = item as OperationExperience;
          if (row && typeof row === 'object' && row.schema === 'agent-mc-experience/v1'
            && typeof row.id === 'string' && row.scopeKey === scopeKey) {
            this.cacheRow(scopeKey, row);
          }
        }
      }
      this.recentIndexSig.set(scopeKey, sig);
    } catch {
      /* Companion cache may be mid-rotation or corrupt; authoritative per-id files remain intact. */
    }
  }
  private readRecentIndex(indexFile: string, scopeKey: string): OperationExperience[] {
    try {
      if (!existsSync(indexFile)) return [];
      const parsed = JSON.parse(readFileSync(indexFile, 'utf8')) as unknown;
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((item): item is OperationExperience =>
        Boolean(item && typeof item === 'object'
          && (item as OperationExperience).schema === 'agent-mc-experience/v1'
          && typeof (item as OperationExperience).id === 'string'
          && (item as OperationExperience).scopeKey === scopeKey));
    } catch {
      return [];
    }
  }
  private write(file: string, value: unknown) {
    const bytes = JSON.stringify(value);
    if (Buffer.byteLength(bytes) > 256_000) throw new Error('Experience size limit');
    const tmp = file + '.' + randomUUID() + '.tmp';
    try { writeFileSync(tmp,bytes,{flag:'wx',mode:0o600}); renameSync(tmp,file); }
    finally { if (existsSync(tmp)) unlinkSync(tmp); }
  }
  private save(scope: GameMemoryScope, row: OperationExperience, fresh = false) {
    const dir = this.folder(scope); mkdirSync(dir,{recursive:true});
    this.write(join(dir,row.id+'.json'),row);
    this.cacheRow(row.scopeKey, row);
    if (fresh) {
      const path = join(dir,'recent.json');
      const ids: string[] = existsSync(path) ? JSON.parse(readFileSync(path,'utf8')) : [];
      const nextIds = [...ids.filter(id=>id!==row.id),row.id].slice(-1024);
      this.write(path, nextIds);
      const sig = this.statSig(path);
      if (sig) this.recentIdsCache.set(row.scopeKey, { sig, ids: nextIds });
    }
    const indexPath = join(dir, 'recent-index.json');
    const existing = this.readRecentIndex(indexPath, row.scopeKey);
    const hasRow = existing.some(r => r.id === row.id);
    if (fresh || hasRow) {
      const nextIndex = fresh
        ? [...existing.filter(r => r.id !== row.id), row].slice(-RECENT_INDEX_LIMIT)
        : existing.map(r => (r.id === row.id ? row : r));
      try {
        this.write(indexPath, nextIndex);
        const sig = this.statSig(indexPath);
        if (sig) this.recentIndexSig.set(row.scopeKey, sig);
      } catch {
        /* Keep companion index best-effort; never fail an authoritative evidence save if 64 rows exceed 256 KB. */
      }
    }
    return structuredClone(row);
  }
  get(scope: GameMemoryScope, id: string): OperationExperience {
    if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Invalid experience ID');
    const scopeKey = operationScopeKey(scope);
    this.hydrateRecentIndex(scope);
    const cached = this.rowCache.get(`${scopeKey}:${id}`);
    if (cached) return structuredClone(cached);
    const file = join(this.folder(scope),id+'.json');
    if (!existsSync(file)) throw new Error('Experience not found in this game scope');
    const row = JSON.parse(readFileSync(file,'utf8')) as OperationExperience;
    if (row.schema !== 'agent-mc-experience/v1' || row.id !== id || row.scopeKey !== scopeKey) throw new Error('Experience identity mismatch');
    this.cacheRow(scopeKey, row);
    return structuredClone(row);
  }
  private recentIds(scope:GameMemoryScope):string[]{
    const scopeKey = operationScopeKey(scope);
    const file = join(this.folder(scope),'recent.json');
    const sig = this.statSig(file);
    if (!sig) return [];
    const cached = this.recentIdsCache.get(scopeKey);
    if (cached && cached.sig === sig) return [...cached.ids];
    const ids = JSON.parse(readFileSync(file,'utf8')) as string[];
    this.recentIdsCache.set(scopeKey, { sig, ids });
    return [...ids];
  }
  /** Small, factual counterexamples for the same action in a comparable scene.
   * Not a policy veto, inferred lesson, reward, or permanent context. */
  counterexamples(scope: GameMemoryScope, current: OperationExperience) {
    const before = current.before;
    const scopeKey = operationScopeKey(scope);
    if (current.scopeKey !== scopeKey || !current.actionHash || !before?.dimension || !before.position || !before.inventory
      || before.health === null || before.food === null) return [];
    if (current.execution?.terminal && current.execution.phase === 'completed' && current.after) return [];
    this.hydrateRecentIndex(scope);
    const startedAt = this.now();
    const found = [], physical = new Set<string>();
    // Keep hot-path work bounded independently of the durable evidence archive.
    for (const id of this.recentIds(scope).slice(-64).reverse()) {
      if (id === current.id) continue;
      if (!this.rowCache.has(`${scopeKey}:${id}`) && this.now() - startedAt >= this.hotReadBudgetMs) break;
      const row = this.get(scope, id), prior = row.before, e = row.execution;
      if (row.kind !== 'operation' || row.actionHash !== current.actionHash || !prior?.position
        || prior.dimension !== before.dimension || !prior.inventory || prior.health === null || prior.food === null
        || experienceHash(prior.inventory) !== experienceHash(before.inventory)
        || Math.abs(prior.health - before.health) > 4 || Math.abs(prior.food - before.food) > 4
        || Math.hypot(prior.position.x - before.position.x, prior.position.y - before.position.y, prior.position.z - before.position.z) > 16
        || !e?.terminal) continue;
      const age = Date.parse(current.at) - Date.parse(row.updatedAt);
      if (!Number.isFinite(age) || age < 0 || age > 24 * 3600_000) continue;
      // A more recent comparable native completion supersedes the old failure
      // for this advisory only; original evidence and goal verification survive.
      if (e.phase === 'completed' && row.after) break;
      if (!['failed', 'blocked'].includes(e.phase)) continue;
      const key = `${row.run}:${e.kind}:${e.id}`;
      if (current.execution && key === `${current.run}:${current.execution.kind}:${current.execution.id}`) continue;
      if (physical.has(key)) continue;
      physical.add(key);
      const after = row.after?.dimension === prior.dimension ? row.after : null;
      found.push({ id: row.id, run: row.run, at: row.updatedAt, execution: e,
        rpcElapsedMs: row.elapsedMs,
        observedDelta: {
          distance: after?.position ? Math.hypot(after.position.x - prior.position.x, after.position.y - prior.position.y, after.position.z - prior.position.z) : null,
          health: after?.health !== null && after?.health !== undefined ? after.health - prior.health : null,
          food: after?.food !== null && after?.food !== undefined ? after.food - prior.food : null,
        }, historical: true, goalVerified: false });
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
    if (!Number.isInteger(limit) || Number(limit)<1 || Number(limit)>20 || !Number.isInteger(offset) || Number(offset)<0 || Number(offset)>1024) throw new Error('limit 1..20, offset 0..1024');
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
    bounded(run,'run'); bounded(requestId,'requestId'); bounded(tool,'tool',120);
    const a = attribution(meta), inputHash = experienceHash([tool,args,a]), id=experienceHash([operationScopeKey(scope),run,requestId]);
    const file = join(this.folder(scope),id+'.json');
    if (existsSync(file)) {
      const old = this.get(scope,id); if (old.inputHash !== inputHash) throw new Error('Experience request ID conflict'); return old;
    }
    const at=new Date().toISOString();
    return this.save(scope,{schema:'agent-mc-experience/v1',id,scopeKey:operationScopeKey(scope),run,requestId,at,updatedAt:at,
      kind:'operation',tool,operations:operationNames(args),inputHash,actionHash:operationActionHash(tool,args),parameters:parameters(args),attribution:a,decision:null,
      before:operationObservation(before),after:null,execution:null,dispatch:'pending',elapsedMs:null,goalVerified:false},true);
  }
  decision(scope: GameMemoryScope, run: string, value: OperationDecision, before: OperationObservation | null) {
    const decision=normalizedDecision(value);
    const row=this.begin(scope,run,`decision:${decision.id}`, 'host-decision', {},before,{controller:decision.controller??'system1',sessionId:decision.sessionId,decisionId:decision.id,policy:decision.policy});
    if (row.decision) {if(experienceHash(row.decision)!==experienceHash(decision)) throw new Error('Decision ID conflict');return row;}
    return this.save(scope,{...row,kind:'decision',decision,before:null,after:row.before,dispatch:'returned',elapsedMs:decision.elapsedMs??null,updatedAt:new Date().toISOString()});
  }
  finish(scope: GameMemoryScope, id: string, outcome: ToolOutcome | null, after: OperationObservation | null, elapsedMs: number,
    combatEffect?: CombatEffectObservation) {
    const row=this.get(scope,id);
    if (row.dispatch !== 'pending') return row;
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
    const row=this.get(scope,id);
    if (row.execution?.terminal) return row;
    if (row.execution && (row.execution.id!==receipt.id || row.execution.kind!==receipt.kind)) throw new Error('Execution identity mismatch');
    const stepEffects = operationStepEffects(receipt);
    const diag = extractExecutionDiagnostic(receipt);
    return this.save(scope,{...row,...(stepEffects.length ? {stepEffects} : {}),execution:{kind:receipt.kind,id:receipt.id,phase:receipt.phase,terminal:receipt.terminal,...diag},
      after:operationObservation(after),updatedAt:new Date().toISOString()});
  }
  async query(args: Record<string,unknown>, ctx: GameMemoryContext, notebook: GameMemoryBook): Promise<Record<string,unknown>> {
    const rawInput=args.input??{};
    if (!rawInput || typeof rawInput!=='object' || Array.isArray(rawInput)) throw new Error('Experience input must be an object');
    const input={...rawInput} as Record<string,unknown>;
    const operation=String(args.operation??'help');
    const fields:Record<string,string[]>={help:[],list:['operation','controller','kind','run','limit','offset','detail'],
      get:['id'],stats:['operation','controller','kind','run'],reflect:['ids','summary','lesson','conditions','counterexample','verdict']};
    // The public memory schema exposes pagination at the top level for local
    // notes. Accept those same read-only aliases explicitly, never ignore them.
    for(const key of Object.keys(args))if(!['action','operation','input','requestId'].includes(key)){
      if(operation!=='list'||!['limit','offset'].includes(key))throw new Error(`Experience ${operation}: ${key} belongs inside input when supported; use operation:help for the exact contract`);
      if(input[key]!==undefined&&input[key]!==args[key])throw new Error(`Conflicting experience ${key}: use one value in input or at top level`);
      input[key]=args[key];
    }
    if(fields[operation])for(const key of Object.keys(input))if(!fields[operation].includes(key))throw new Error(`Unknown experience ${operation} input field: ${key}`);
    if (args.operation==='help' || !args.operation) return {protocol:'agent-mc-experience/v1',operations:{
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
      next:'Search mc_memory lessons before acting; pass decisionId, exact method revision and memoryRefs in agent-mc/v1 attribution. distill groups distinct native failures as historical notes. Use bounded methods and discover server abilities from real help.'};
    if (args.operation==='get') return {entry:this.get(ctx.scope,String(input.id)),historical:true};
    if (args.operation==='list') {
      if(input.detail!==undefined&&!['summary','full'].includes(String(input.detail)))throw new Error('Experience list detail must be summary or full');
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
    if (args.operation!=='reflect') throw new Error('Unknown experience operation');
    const requestId=bounded(args.requestId,'reflection requestId',reflectionTextLimits.requestId);
    if (!Array.isArray(input.ids)||input.ids.length<1||input.ids.length>8||new Set(input.ids).size!==input.ids.length) throw new Error('Use 1..8 unique evidence IDs');
    const rows=input.ids.map(id=>this.get(ctx.scope,String(id)));
    if (!['helpful','harmful','unclear'].includes(String(input.verdict))) throw new Error('Invalid verdict');
    if (input.verdict==='helpful' && !rows.some(r=>r.kind==='operation'&&r.dispatch==='returned'&&r.execution?.terminal&&r.execution.phase==='completed'&&r.before&&r.after))
      throw new Error('Helpful review needs a completed operation and measured before/after; advice or RPC acceptance is insufficient');
    const body={ids:input.ids,summary:bounded(input.summary,'summary',reflectionTextLimits.summary),lesson:bounded(input.lesson,'lesson',reflectionTextLimits.lesson),
      conditions:bounded(input.conditions,'conditions',reflectionTextLimits.conditions),counterexample:bounded(input.counterexample,'counterexample',reflectionTextLimits.counterexample),verdict:input.verdict};
    const reviewId=experienceHash([operationScopeKey(ctx.scope),requestId]), digest=experienceHash(body), reference=`mc-experience:${reviewId}`;
    const dir=this.folder(ctx.scope);mkdirSync(dir,{recursive:true});const file=join(dir,`review-${reviewId}.json`);
    const old=existsSync(file)?JSON.parse(readFileSync(file,'utf8')):null;
    if(old&&old.digest!==digest)throw new Error('Reflection request ID conflict');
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
