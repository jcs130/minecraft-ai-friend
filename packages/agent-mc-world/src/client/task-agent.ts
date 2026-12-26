import { validateMinecraftDoneChecks } from './done-checks.ts';
import { taskDimensionChanged, taskLevel } from './task-store.ts';
import { TaskWatchdog, taskWatchdogSample, type TaskWatchdogSample } from './task-watchdog.ts';
import { createHash, randomUUID } from 'node:crypto';
import { addAbortListener } from 'node:events';
import type { ExecutionReceipt } from '../contracts/protocol.ts';
import { capModelText, compactFacts, compactToolSchema } from './context-budget.ts';
import type { ToolDef, ToolOutcome } from './contracts.ts';
import type { RuntimeExecutionState } from './execution-state.ts';
import type { MinecraftAgentClient } from './runtime.ts';

/** One stable port per connected body. Its native queue owns admission and terminal receipts. */
export interface MinecraftTaskBodyPort {
  readonly journal: { readonly run: string; readonly dataDir?: string; readonly scope?: string };
  readonly toolPrefix: string;
  executionState(): Pick<RuntimeExecutionState,
    'run' | 'generation' | 'phase' | 'activeCount' | 'detachedCount' | 'pendingCalls' | 'pendingTactics'>;
  status(): { phase: string; connection: { ready: boolean } | null; latestCursor: number };
  tools(): readonly Pick<ToolDef, 'name' | 'description' | 'parameters'>[];
  refreshFacts(signal: AbortSignal): Promise<void>;
  currentFacts(): ReturnType<MinecraftAgentClient['currentFacts']>;
  call(name: string, args: Record<string, unknown>, options: { requestId: string; signal: AbortSignal; taskOwner?: object; workerCall?: boolean }):
    Promise<Pick<ToolOutcome, 'text' | 'failed' | 'execution' | 'data'>>;
  reserveTaskBody?(owner: object): (() => void) | null;
  taskConnectionSignal?(): AbortSignal;
  inspectCall?(name: string, args: unknown): { requiresBody: boolean | null };
  request?(id: string): { status: string; reason: string | null; outcome: ToolOutcome | null };
  bodyExecutionId?(requestId: string, verb?: string): string | null;
  pollTaskTerminal?(kind: ExecutionReceipt['kind'], id: string, signal: AbortSignal): Promise<ExecutionReceipt | null>;
  readTaskTerminal?(run: string, kind: ExecutionReceipt['kind'], id: string, signal: AbortSignal): Promise<ExecutionReceipt | null>;
  isWorkerExecution?(kind: string, id: string): boolean;
  task(kind: ExecutionReceipt['kind'], id: string): ExecutionReceipt | null;
  events(options: { run: string; after: number; waitMs: number }, signal: AbortSignal): Promise<{ nextCursor: number }>;
  pendingBarrier(): string | null;
  acknowledgeBarrier(requestId: string): void;
}

export type MinecraftTaskRole = 'builder' | 'gatherer' | 'explorer' | 'maintenance' | 'general';

export type MinecraftTaskDoneCheck =
  | { kind: 'inventory_at_least'; item: string; count: number }
  | { kind: 'blueprint_complete'; key: string }
  | { kind: 'blueprint_progress'; key: string; minCursor?: number }
  | { kind: 'reach_position'; at: [number, number, number]; radius?: number };

export type WorkerConversationItem =
  | { type: 'user'; content: string }
  | { type: 'function_call'; callId: string; name: string; arguments: string }
  | { type: 'function_call_output'; callId: string; output: string };

export type MinecraftTaskDecision =
  | { type: 'call'; tool: string; args: Record<string, unknown>; note?: string; callId?: string; rawArguments?: string }
  | { type: 'finish' | 'blocked'; summary: string; note?: string; callId?: string };

export interface MinecraftTaskStep {
  requestId: string;
  tool: string;
  returned: boolean;
  failed?: boolean;
  /** Unknown classification is treated as a possible body write. */
  requiresBody?: boolean;
  /** Crash/interruption safety marker: never auto-replay unknown body writes. */
  replayed?: false;
  text?: string;
  execution?: Pick<ExecutionReceipt, 'kind' | 'id' | 'phase' | 'terminal'>;
  /** Private checkpoint for resuming the same ticket; not a goal verdict. */
  watchdog?: TaskWatchdogSample;
}

export interface MinecraftTaskBriefing {
  /** 任务角色（builder / gatherer / explorer / maintenance / general）。 */
  role?: MinecraftTaskRole;
  /** 主脑显式传递的关键坐标、材料替代约定、避坑约束（<=1500字），避免交接信息损失。 */
  context?: string;
  /** 主脑定义的可核验收尾标准（<=400字）。 */
  doneCriteria?: string;
  /** 可机检的结构化验收条件。 */
  doneChecks?: readonly MinecraftTaskDoneCheck[];
  /** 协作模式下自动保留的当前活跃目标摘要，避免 Worker 盲跑。 */
  activeGoals?: string;
}

export interface MinecraftTaskInput {
  goal: string;
  /** 结构化任务简报（主脑上下文 + 验收标准 + 活跃目标摘要）。 */
  briefing?: MinecraftTaskBriefing;
  /** Compact schema list (backward-compatible with custom deciders). */
  tools: readonly { name: string; description: string; parameters: unknown }[];
  /** Full readable native tool schemas for Responses function calling. */
  nativeTools?: readonly { name: string; description: string; parameters: unknown }[];
  facts: string;
  recent: readonly MinecraftTaskStep[];
  /** Persistent KV-cache-friendly multi-turn conversation items for Responses API. */
  conversation?: readonly WorkerConversationItem[];
  verificationFailed: boolean;
  /** Concrete shortfall from the mechanical verifier when verificationFailed is true. */
  verificationFeedback?: string;
  /** Fast-Path 实时纠偏指令队列（由主脑在中途注入，无需取消重开）。 */
  steering?: readonly string[];
  /** Worker 隔离短会话内的自维护便签（<=600字），任务结束即销毁，不污染主脑。 */
  scratchpad?: string;
}

export interface MinecraftTaskInitialState {
  before?: ReturnType<MinecraftTaskBodyPort['currentFacts']>;
  steps?: readonly MinecraftTaskStep[];
  scratchpad?: string;
  conversation?: readonly WorkerConversationItem[];
  resumeNotice?: string;
  startedAtMs?: number;
}

export interface MinecraftTaskOptions {
  decide(input: MinecraftTaskInput, signal: AbortSignal): Promise<MinecraftTaskDecision>;
  /** Optional goal predicate, checked after a native action terminal or a model completion claim. */
  verify?(evidence: MinecraftTaskVerificationInput, signal: AbortSignal):
    MinecraftTaskVerification | Promise<MinecraftTaskVerification>;
  tools?: readonly string[];
  role?: MinecraftTaskRole;
  maxTurns?: number;
  timeoutMs?: number;
  /** 主脑出站结构化上下文（坐标、约束、替代材料、避坑记录）。 */
  context?: string;
  /** 主脑出站收尾验收标准。 */
  doneCriteria?: string;
  /** 结构化机械验收清单。 */
  doneChecks?: readonly MinecraftTaskDoneCheck[];
  /** 非独占协作模式：不锁定 reserveTaskBody，允许主脑随时并发聊天或抢占。 */
  cooperative?: boolean;
  /** 分段窗口模式：耗尽单窗轮次或时长时挂起为 waiting_window（保留完整断点可续跑），而非永久报废。 */
  windowed?: boolean;
  /** Watchdog 连续无进展/同类受阻拦截阈值（默认 3；同类报错连续 2 次即触发）。设为 0 关闭。 */
  watchdogLimit?: number;
  /** 读取 Fast-Path 注入指令（可选，由 MinecraftTaskWorker 提供）。 */
  readSteering?: () => readonly string[];
  /** 软暂停信号（如前台紧急抢占/战斗让路）：中止当前等待但保留完整断点状态 paused，可随时 resume。 */
  pauseSignal?: AbortSignal;
  /** 恢复已有 Ticket 时注入的历史检查点状态。 */
  initialState?: MinecraftTaskInitialState;
  signal?: AbortSignal;
}

export interface MinecraftTaskVerificationInput {
  goal: string;
  doneChecks?: readonly MinecraftTaskDoneCheck[];
  trigger?: 'step' | 'finish' | 'reconcile';
  before: ReturnType<MinecraftTaskBodyPort['currentFacts']>;
  after: ReturnType<MinecraftTaskBodyPort['currentFacts']>;
  steps: readonly MinecraftTaskStep[];
}

/** Return independently read game evidence with the verdict when available. */
export type MinecraftTaskVerification =
  | boolean
  | { verified: true; evidence: Record<string, unknown> }
  /** A model may report a finish when no independent predicate is available. */
  | { verified: false; feedback: string; reportOnly?: true };

export interface MinecraftTaskEvidence {
  observedAt: string;
  bodyRun: string;
  generation: number;
  observations?: Record<string, unknown>;
}

export interface MinecraftTaskOutcomeReport {
  elapsedMs: number;
  startPos?: [number, number, number];
  endPos?: [number, number, number];
  movedBlocks?: number;
  inventoryDelta?: {
    gained: Record<string, number>;
    spent: Record<string, number>;
  };
  stepsSucceeded: number;
  stepsFailed: number;
  lastTool?: string;
  lastError?: string;
  finalScratchpad?: string;
  activeGoalsAfter?: string;
}

export interface MinecraftTaskResult {
  id: string;
  run: string;
  status: 'completed' | 'reported' | 'paused' | 'waiting_window' | 'blocked' | 'limit' | 'cancelled' | 'timed_out' | 'interrupted' | 'failed';
  summary: string;
  /** Request and execution IDs from the original body. Use these for reconciliation. */
  steps: readonly MinecraftTaskStep[];
  evidence?: MinecraftTaskEvidence;
  /** 回站无损结构化战报（位移、背包净变化、成败步数、遗留便签与末次报错）。 */
  report?: MinecraftTaskOutcomeReport;
}

/** The worker stores this synchronously before a tool dispatch and as its receipt advances. */
interface TaskCheckpoint {
  level?: string;
  revision?: number;
  id: string;
  owner: object;
  /** Snapshot before the launch microtask. Resume guidance is already on the wire. */
  resumedSteering?: readonly string[];
  onBefore(facts: MinecraftTaskVerificationInput['before']): void;
  onStep(stage: 'dispatch' | 'returned' | 'terminal', step: MinecraftTaskStep): void;
  onState?(state: { scratchpad?: string; conversation: readonly WorkerConversationItem[] }): void;
}

const running = new WeakSet<MinecraftTaskBodyPort>();

/** Non-task social/chat/HUD noise parts stripped from worker context to keep attention laser-focused. */
const EXCLUDED_WORKER_FACT_PARTS = new Set([
  'lastTask',
  'goals',
  'messages',
  'socialRoster',
  'hud',
  'options',
  'animalOptions',
  'explorationPulse',
  'journey',
  'combatCapabilities',
  'recentChat',
  'publicChat',
  'danmaku',
  'viewer',
]);

const ROLE_EXTRA_SUFFIXES: Record<MinecraftTaskRole, readonly string[] | null> = {
  builder: ['blueprint', 'check', 'script', 'review_view', 'map', 'memory'],
  gatherer: ['map', 'memory', 'script', 'options', 'query', 'query_receipt', 'guide', 'companions'],
  explorer: ['map', 'memory', 'options', 'review_view', 'query', 'query_receipt', 'guide', 'skills', 'task_action', 'cast', 'companions', 'combat_tactic', 'flight_plan', 'railway'],
  maintenance: ['script', 'map', 'memory', 'blueprint', 'query', 'query_receipt', 'companions', 'railway'],
  general: null,
};

const ROLE_BASE_SUFFIXES = ['body', 'do', 'observe', 'bag', 'queue', 'escape', 'tool_help', 'help', 'window'];

function filterToolsForRole(
  tools: readonly Pick<ToolDef, 'name' | 'description' | 'parameters'>[],
  prefix: string,
  role?: MinecraftTaskRole,
): readonly Pick<ToolDef, 'name' | 'description' | 'parameters'>[] {
  if (!role || role === 'general') return tools;
  const extra = ROLE_EXTRA_SUFFIXES[role];
  if (!extra) return tools;
  const allowed = new Set([...ROLE_BASE_SUFFIXES, ...extra].map(suffix => `${prefix}_${suffix}`));
  // Keep existing companion-capable roles working with pre-migration server packs.
  // A pack that supplies both names contributes only its canonical tool.
  if (extra.includes('companions') && !tools.some(t => t.name === prefix + '_companions')) {
    allowed.add(prefix + '_maids');
  }
  const filtered = tools.filter(tool => allowed.has(tool.name));
  return filtered.length > 0 ? filtered : tools;
}

export function buildFocusedWorkerFacts(
  facts: ReturnType<MinecraftTaskBodyPort['currentFacts']>,
  maxChars = 4800,
): string {
  const filteredParts = (facts.parts ?? []).filter(part => !EXCLUDED_WORKER_FACT_PARTS.has(part.key));
  return capModelText(JSON.stringify(compactFacts({
    ...facts,
    parts: filteredParts,
  })), maxChars);
}

// A short-lived carried-count view outranks older procurement wording. A
// missing view after a change must invalidate a former positive reading.
function supplyReading(facts: ReturnType<MinecraftTaskBodyPort['currentFacts']>) {
  const text = facts.parts?.find(p => p.key === 'goalMaterials')?.text;
  return text && capModelText(text, 320);
}

function buildCompactTurnDelta(
  facts: ReturnType<MinecraftTaskBodyPort['currentFacts']>,
): Record<string, unknown> {
  const pos = extractPos(facts);
  const inv = extractInventoryCounts(facts);
  const topInv = inv
    ? Object.fromEntries(Object.entries(inv).sort((a, b) => b[1] - a[1]).slice(0, 14))
    : undefined;
  const obs = facts.observation as { health?: unknown; food?: unknown; dimension?: unknown } | null | undefined;
  const queuePart = facts.parts?.find(p => p.key === 'queue' || p.key === 'taskProgress')?.text;
  const threatPart = facts.parts?.find(p => p.key === 'threats' || p.key === 'danger')?.text;
  return {
    ...(pos ? { pos } : {}),
    ...(typeof obs?.health === 'number' ? { hp: Math.round(obs.health) } : {}),
    ...(typeof obs?.food === 'number' ? { food: Math.round(obs.food) } : {}),
    ...(topInv && Object.keys(topInv).length > 0 ? { bagTop: topInv } : {}),
    ...(queuePart ? { queue: capModelText(queuePart, 260) } : {}),
    ...(threatPart ? { threats: capModelText(threatPart, 200) } : {}),
  };
}

const STEERING_PREFIX = '[Coordinator Steering] ';

function trimConversationWindow(items: WorkerConversationItem[], maxItems = 26): WorkerConversationItem[] {
  if (items.length <= maxItems) return items;
  // Keep the immutable task, latest resume notice and subsequent course correction.
  // Carry instructions, never pin the old facts/bag that accompanied a resume.
  let resume = -1;
  let steer = -1;
  for (let i = items.length - 1; i > 0; i--) {
    const item = items[i];
    if (item.type !== 'user') continue;
    if (item.content.startsWith('{"resumed":true,')) { resume = i; break; }
    if (steer < 0 && item.content.startsWith(STEERING_PREFIX)) steer = i;
  }
  const head = [items[0]];
  let start = items.length - maxItems + 1;
  for (const index of [resume, steer]) {
    if (index < 1 || index >= start) continue;
    const item = items[index];
    if (item.type !== 'user') continue;
    if (index === resume) {
      try {
        const { notice } = JSON.parse(item.content);
        if (typeof notice !== 'string') continue;
        head.push({ type: 'user', content: JSON.stringify({ resumed: true, notice }) });
      } catch { continue; } // Ignore malformed legacy checkpoints.
    } else head.push(item);
    start++;
  }
  while (items[start]?.type === 'function_call_output') start++;
  return [...head, ...items.slice(start)];
}

/** The worker's six-entry steering ring shifts without changing length. */
function steeringDelta(previous: readonly string[], current: readonly string[]): readonly string[] {
  for (let n = Math.min(previous.length, current.length); n > 0; n--) {
    if (previous.slice(-n).every((item, i) => item === current[i])) return current.slice(n);
  }
  return current;
}

export async function awaitTaskRead<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  let listener: ReturnType<typeof addAbortListener> | undefined;
  const aborted = new Promise<never>((_, reject) => {
    listener = addAbortListener(signal, () => reject(signal.reason));
  });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    listener?.[Symbol.dispose]();
  }
}

const executionRef = ({ kind, id, phase, terminal }: ExecutionReceipt) => ({ kind, id, phase, terminal });

function extractPos(facts: ReturnType<MinecraftTaskBodyPort['currentFacts']> | undefined): [number, number, number] | undefined {
  const pos = (facts?.observation as { position?: { x?: unknown; y?: unknown; z?: unknown } } | null | undefined)?.position;
  if (!pos || typeof pos.x !== 'number' || typeof pos.y !== 'number' || typeof pos.z !== 'number') return undefined;
  return [Math.round(pos.x * 10) / 10, Math.round(pos.y * 10) / 10, Math.round(pos.z * 10) / 10];
}

function extractInventoryCounts(facts: ReturnType<MinecraftTaskBodyPort['currentFacts']> | undefined): Record<string, number> | null {
  const inv = (facts?.observation as { inventory?: unknown } | null | undefined)?.inventory;
  if (!inv || typeof inv !== 'object') return null;
  if (Array.isArray(inv)) {
    const out: Record<string, number> = {};
    for (const item of inv) {
      if (item && typeof item === 'object' && typeof (item as { name?: unknown }).name === 'string'
        && typeof (item as { count?: unknown }).count === 'number' && (item as { count: number }).count > 0) {
        const name = (item as { name: string }).name;
        out[name] = (out[name] ?? 0) + (item as { count: number }).count;
      }
    }
    return out;
  }
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(inv as Record<string, unknown>)) {
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) out[k] = v;
  }
  return out;
}

function extractGoalsPart(facts: ReturnType<MinecraftTaskBodyPort['currentFacts']> | undefined, maxChars: number): string | undefined {
  const part = facts?.parts?.find(p => p.key === 'goals');
  const text = typeof part?.text === 'string' ? part.text.trim() : '';
  if (!text || text === '{}' || text === '[]' || text === 'null') return undefined;
  return capModelText(text, maxChars, 'goals truncated');
}

/** Only terminal body work counts toward the active ticket, never a query or an accepted action. */
export function workerActionSucceeded(step: MinecraftTaskStep): boolean {
  return step.returned && !step.failed && !step.tool.endsWith('_queue') && step.execution?.terminal === true
    && step.execution.kind !== 'observation' && step.execution.phase === 'completed';
}

/** Scoped to one task loop, not shared across resumes or connections.
 * Keep every terminal/hold/waiter and work counter in the fingerprint. Position
 * and elapsed time are volatile samples; emit current position in the live delta. */
function queueReadIdentity(data: ToolOutcome['data'], world: unknown, text: string): string | undefined {
  if (data?.protocol !== 'agent-mc/task-queue-read/v1' || data.requestedId !== null || !('last' in data)) return;
  const current = data.current as import('../contracts/host.ts').LiveQueueSample | undefined;
  if (!current || !Array.isArray(current.waiting) || current.running === undefined) return;
  const running = current.running;
  if (running && (!Number.isSafeInteger(running.id) || !Number.isSafeInteger(running.stepIndex))) return;
  return JSON.stringify([world, data.last, current.waiting, current.hold, running && {
    ...running, elapsedMs: undefined, taskElapsedMs: undefined, pos: undefined,
  }, text.match(/方法\s*#\d+/u)?.[0]]);
}

function buildWorkerOutcomeReport(
  before: ReturnType<MinecraftTaskBodyPort['currentFacts']> | undefined,
  after: ReturnType<MinecraftTaskBodyPort['currentFacts']> | undefined,
  steps: readonly MinecraftTaskStep[],
  startedAtMs: number,
  scratchpad: string,
): MinecraftTaskOutcomeReport {
  const startPos = extractPos(before);
  const endPos = extractPos(after);
  const movedBlocks = startPos && endPos
    ? Math.round(Math.hypot(endPos[0] - startPos[0], endPos[1] - startPos[1], endPos[2] - startPos[2]) * 10) / 10
    : undefined;
  const invBefore = extractInventoryCounts(before);
  const invAfter = extractInventoryCounts(after);
  let inventoryDelta: MinecraftTaskOutcomeReport['inventoryDelta'];
  if (invBefore && invAfter) {
    const gained: Record<string, number> = {};
    const spent: Record<string, number> = {};
    const diffs: Array<[string, number]> = [];
    for (const key of new Set([...Object.keys(invBefore), ...Object.keys(invAfter)])) {
      const diff = (invAfter[key] ?? 0) - (invBefore[key] ?? 0);
      if (diff !== 0) diffs.push([key, diff]);
    }
    diffs.sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
    for (const [k, d] of diffs.slice(0, 16)) {
      if (d > 0) gained[k] = d;
      else spent[k] = -d;
    }
    if (Object.keys(gained).length > 0 || Object.keys(spent).length > 0) inventoryDelta = { gained, spent };
  }
  let stepsSucceeded = 0;
  let stepsFailed = 0;
  let lastError: string | undefined;
  for (const step of steps) {
    const phase = step.execution?.phase;
    const isFailed = step.failed === true || phase === 'blocked' || phase === 'rejected';
    if (isFailed) {
      stepsFailed++;
      const snippet = (step.text ?? phase ?? 'failed').replace(/\s+/gu, ' ').trim().slice(0, 240);
      lastError = `${step.tool}: ${snippet}`;
    } else if (workerActionSucceeded(step)) {
      stepsSucceeded++;
    }
  }
  const activeGoalsAfter = extractGoalsPart(after, 400);
  return {
    elapsedMs: Math.max(0, Date.now() - startedAtMs),
    ...(startPos ? { startPos } : {}),
    ...(endPos ? { endPos } : {}),
    ...(movedBlocks !== undefined ? { movedBlocks } : {}),
    ...(inventoryDelta ? { inventoryDelta } : {}),
    stepsSucceeded,
    stepsFailed,
    ...(steps.length > 0 ? { lastTool: steps.at(-1)!.tool } : {}),
    ...(lastError ? { lastError } : {}),
    ...(scratchpad.trim() ? { finalScratchpad: scratchpad.trim().slice(0, 300) } : {}),
    ...(activeGoalsAfter ? { activeGoalsAfter } : {}),
  };
}

export function taskVerificationEvidence(verified: MinecraftTaskVerification, state: { run: string; generation: number }): MinecraftTaskEvidence | undefined {
  if (verified !== true && (typeof verified !== 'object' || verified?.verified !== true)) return undefined;
  return { observedAt: new Date().toISOString(), bodyRun: state.run, generation: state.generation,
    ...(verified === true ? {} : { observations: structuredClone(verified.evidence) }) };
}

/** Preserve a successful state reading without promoting it to a newly achieved goal. */
export function baselineCheckNotice(evidence: MinecraftTaskEvidence): string | undefined {
  const observations = evidence.observations;
  if (observations?.verifiedBy !== 'done_checks' || observations.initiallyMet !== true) return;
  return '验收条件在派单前就满足，不能证明这次有新进展。请核对实际目标与本次结果，勿按原条件重复提交。';
}

export function taskVerificationFeedback(verified: MinecraftTaskVerification): string | undefined {
  if (typeof verified === 'object' && verified !== null && verified.verified === false && typeof verified.feedback === 'string') {
    return verified.feedback.trim() || undefined;
  }
  return undefined;
}

/** Run one goal on an existing body. The injected model makes decisions; this loop owns dispatch and reconciliation. */
export async function runMinecraftTask(
  client: MinecraftTaskBodyPort,
  goal: string,
  options: MinecraftTaskOptions,
  checkpoint?: TaskCheckpoint,
): Promise<MinecraftTaskResult> {
  const checks = validateMinecraftDoneChecks(options.doneChecks);
  const maxTurns = options.maxTurns ?? 20;
  const timeoutMs = options.timeoutMs ?? 180_000;
  if (!goal.trim() || !Number.isSafeInteger(maxTurns) || maxTurns < 1
    || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
    throw new TypeError('Supply a goal and positive integer turn and time budgets.');
  }

  const id = checkpoint?.id ?? randomUUID();
  const initial = client.executionState();
  const occurrence = checkpoint ? createHash('sha256').update(JSON.stringify([initial.run, id])).digest('hex') : id;
  const startedAtMs = options.initialState?.startedAtMs ?? Date.now();
  const steps: MinecraftTaskStep[] = options.initialState?.steps ? structuredClone([...options.initialState.steps]) : [];
  // Verification refusals or argument-correction turns can consume a sequence
  // number without dispatch. Never alias an old physical request on resume.
  const requestPrefix = 'task-agent:' + occurrence + ':';
  const stepBaseOffset = steps.reduce((max, step) => {
    if (!step.requestId.startsWith(requestPrefix)) return max;
    const sequence = Number(step.requestId.slice(requestPrefix.length));
    return Number.isSafeInteger(sequence) ? Math.max(max, sequence) : max;
  }, steps.length);
  let before: ReturnType<MinecraftTaskBodyPort['currentFacts']> | undefined = options.initialState?.before;
  let scratchpad = options.initialState?.scratchpad ?? '';
  let conversation: WorkerConversationItem[] = options.initialState?.conversation
    ? structuredClone([...options.initialState.conversation])
    : [];
  const result = (
    status: MinecraftTaskResult['status'],
    summary: string,
    evidence?: MinecraftTaskEvidence,
    report?: MinecraftTaskOutcomeReport,
  ): MinecraftTaskResult => ({
    id, run: initial.run, status, summary, steps,
    ...(evidence ? { evidence } : {}),
    ...(report ? { report } : {}),
  });

  const world = client.currentFacts()?.world;
  let level = checkpoint ? checkpoint.level : taskLevel(before?.world ?? world);
  let revision = checkpoint ? checkpoint.revision : world?.revision;
  const sameLevel = () => {
    const live = client.currentFacts();
    return level !== '' && taskLevel(live?.world) === level && live?.world?.revision === revision
      && !taskDimensionChanged(before, live);
  };
  const sameBody = () => {
    const state = client.executionState();
    return state.run === initial.run && state.generation === initial.generation && state.phase === 'started'
      && client.status().connection?.ready === true && sameLevel();
  };
  const finalize = async (
    status: MinecraftTaskResult['status'],
    summary: string,
    evidence?: MinecraftTaskEvidence,
  ): Promise<MinecraftTaskResult> => {
    checkpoint?.onState?.({ scratchpad, conversation });
    if (steps.length > 0 && sameBody() && !options.signal?.aborted) {
      try { await client.refreshFacts(AbortSignal.timeout(1500)); } catch { /* best-effort snapshot refresh */ }
    }
    if (!sameLevel()) return result(status === 'cancelled' ? status : 'interrupted', 'World changed; do not replay pending actions.');
    const after = (() => { try { return client.currentFacts(); } catch { return undefined; } })();
    const report = buildWorkerOutcomeReport(before, after, steps, startedAtMs, scratchpad);
    return result(status, summary, evidence, report);
  };
  if (!sameBody()) return result('blocked', 'Connect the body and verify game readiness before running a task.');
  if (running.has(client)) {
    return result('blocked', 'Another managed task is already running on this body.');
  }
  if (!options.cooperative && (initial.activeCount || initial.detachedCount || initial.pendingCalls || initial.pendingTactics
    || client.pendingBarrier())) {
    return result('blocked', 'Reconcile outstanding work on this body before starting another task.');
  }
  const owner = checkpoint?.owner ?? {};
  const release = (checkpoint || options.cooperative) ? undefined : client.reserveTaskBody?.(owner);
  if (release === null) return result('blocked', 'Another controller owns this body.');
  running.add(client);

  const timeout = AbortSignal.timeout(timeoutMs);
  const connectionSignal = client.taskConnectionSignal?.();
  const signal = AbortSignal.any([
    timeout,
    ...[options.signal, options.pauseSignal, connectionSignal].filter(value => value !== undefined),
  ]);
  const allow = options.tools
    ? new Set(options.tools.flatMap(name => {
        const m = /^mc_(.+)$/u.exec(name);
        return m && client.toolPrefix !== 'mc' ? [name, `${client.toolPrefix}_${m[1]}`] : [name];
      }))
    : undefined;
  const watchdogLimit = options.watchdogLimit ?? 3;
  const watchdog = new TaskWatchdog(watchdogLimit);
  for (const prior of steps) watchdog.record(prior.watchdog);
  let lastQueueRead: string | undefined;
  let deliveredSteering: readonly string[] = checkpoint?.resumedSteering ?? [];
  function appendSteering(): readonly string[] {
    const current = [...(options.readSteering?.() ?? [])];
    const fresh = steeringDelta(deliveredSteering, current);
    deliveredSteering = current;
    if (fresh.length) {
      conversation.push({ type: 'user', content: STEERING_PREFIX + fresh.join(' | ') });
      conversation = trimConversationWindow(conversation);
    }
    return current;
  }
  const countReads = options.windowed && (options.role === 'builder' || options.role === 'gatherer' || options.role === 'maintenance');
  const inspectionTools = countReads
    ? new Set(['observe', 'bag', 'check', 'queue', 'help', 'tool_help', 'review_view'].map(key => client.toolPrefix + '_' + key))
    : undefined;
  let readStreak = 0;
  const callerContext = typeof options.context === 'string' && options.context.trim() ? options.context.trim().slice(0, 1500) : undefined;
  const callerDoneCriteria = typeof options.doneCriteria === 'string' && options.doneCriteria.trim() ? options.doneCriteria.trim().slice(0, 400) : undefined;
  const doneChecks = checks.length ? checks : undefined;
  try {
    signal.throwIfAborted();
    await awaitTaskRead(client.refreshFacts(signal), signal);
    // A newly attached port may publish its native world only in its first
    // sample. Never bind an existing ticket or a later decision retroactively.
    if (!before && !options.initialState && !steps.length && level === undefined
      && world?.source === 'unknown' && world.revision === 0 && !world.key) {
      const initialWorld = client.currentFacts()?.world;
      if (initialWorld?.key && (!world.dimensionType || world.dimensionType === initialWorld.dimensionType)) {
        level = taskLevel(initialWorld);
        revision = initialWorld.revision;
      }
    }
    if (!sameBody()) return finalize('interrupted', 'World changed before task start.');
    const freshStartFacts = client.currentFacts();
    if (!before) {
      before = freshStartFacts;
      checkpoint?.onBefore(before);
    }
    let verificationFailed = false;
    let verificationFeedback: string | undefined;
    let invalidDecisionRetries = 0;
    const MAX_INVALID_DECISION_RETRIES = 2;
    const verify = options.verify;
    const verifyGoal = async (trigger: 'step' | 'finish'): Promise<{ evidence?: MinecraftTaskEvidence; feedback?: string; reportOnly?: true }> => {
      await awaitTaskRead(client.refreshFacts(signal), signal);
      if (!sameBody()) throw new Error('World changed before verification');
      const verified = await awaitTaskRead(Promise.resolve(verify!({
        goal,
        trigger,
        ...(doneChecks ? { doneChecks } : {}),
        before: before!,
        after: client.currentFacts(),
        steps: structuredClone(steps),
      }, signal)), signal);
      signal.throwIfAborted();
      if (!sameBody()) throw new Error('Body connection changed during goal verification.');
      const evidence = taskVerificationEvidence(verified, initial);
      if (evidence) return { evidence };
      if (trigger === 'finish' && !doneChecks && typeof verified === 'object'
          && verified?.verified === false && verified.reportOnly === true) return { reportOnly: true };
      return { feedback: taskVerificationFeedback(verified) };
    };

    // Seed or resume the per-ticket KV-cache-friendly conversation.
    const initActiveGoals = options.cooperative ? extractGoalsPart(freshStartFacts, 500) : undefined;
    let lastSupply = supplyReading(freshStartFacts);
    const initFocusedFacts = buildFocusedWorkerFacts(freshStartFacts, 4800);
    if (conversation.length === 0) {
      const ticketBrief = JSON.stringify({
        ticket: id,
        goal,
        ...(options.role ? { role: options.role } : {}),
        ...(callerContext ? { context: callerContext } : {}),
        ...(callerDoneCriteria ? { doneCriteria: callerDoneCriteria } : {}),
        ...(doneChecks ? { doneChecks } : {}),
        ...(initActiveGoals ? { activeGoals: initActiveGoals } : {}),
        ...(scratchpad ? { scratchpad } : {}),
        ...(lastSupply && !initFocusedFacts.includes(lastSupply) ? { currentSupplies: lastSupply } : {}),
        initialFacts: initFocusedFacts,
      });
      conversation.push({ type: 'user', content: ticketBrief });
      checkpoint?.onState?.({ scratchpad, conversation });
    }
    if (options.initialState?.resumeNotice || stepBaseOffset > 0) {
      conversation.push({
        type: 'user',
        content: JSON.stringify({
          resumed: true,
          notice: options.initialState?.resumeNotice ?? 'Ticket resumed from saved checkpoint. Verify fresh facts before continuing; never blindly replay unknown writes.',
          ...(scratchpad ? { scratchpad } : {}),
          currentSupplies: lastSupply || '材料需现读，旧缺口与库存不能作为当前读数。',
          freshFacts: initFocusedFacts,
        }),
      });
      conversation = trimConversationWindow(conversation);
      checkpoint?.onState?.({ scratchpad, conversation });
    }

    for (let turn = 1; turn <= maxTurns; turn++) {
      if (!sameBody()) return finalize('interrupted', 'Body connection changed. Inspect the original request IDs.');
      signal.throwIfAborted();
      // Ticket orchestration belongs to the caller, including on custom body
      // ports which expose their own orchestration tools in the general list.
      const baseAvailable = client.tools().filter(tool => (!allow || allow.has(tool.name))
        && !['mc_worker', 'mc_task_agent', client.toolPrefix + '_worker', client.toolPrefix + '_task_agent'].includes(tool.name));
      const available = filterToolsForRole(baseAvailable, client.toolPrefix, options.role);
      const facts = client.currentFacts();
      const helpTool = available.find(tool => tool.name === client.toolPrefix + '_tool_help')?.name;
      const supplies = supplyReading(facts);
      if (supplies !== lastSupply) {
        conversation.push({ type:'user', content: JSON.stringify({currentSupplies:supplies || '用料读数已失效，重新核实后再取料。'}) });
        lastSupply = supplies;
        conversation = trimConversationWindow(conversation);
      }
      const steering = appendSteering();
      const activeGoals = options.cooperative ? extractGoalsPart(facts, 500) : undefined;
      const briefing: MinecraftTaskBriefing | undefined = (options.role || callerContext || callerDoneCriteria || doneChecks || activeGoals)
        ? {
            ...(options.role ? { role: options.role } : {}),
            ...(callerContext ? { context: callerContext } : {}),
            ...(callerDoneCriteria ? { doneCriteria: callerDoneCriteria } : {}),
            ...(doneChecks ? { doneChecks } : {}),
            ...(activeGoals ? { activeGoals } : {}),
          }
        : undefined;
      const compactTools = available.map(tool => {
        const { description, schema } = compactToolSchema(tool, tool.parameters, {
          helpTool, descriptionChars: 360, parameterChars: 200, signatureChars: 900,
        });
        return { name: tool.name, description, parameters: schema };
      });
      const nativeTools = available.map(tool => {
        // Use compacted JSON Schema (strips ~56KB x-agent-mc-skill-contracts metadata while keeping
        // all parameter names, enums, numeric bounds, and concise descriptions) to slash cold-start
        // Worker prefill from ~38.9k down to ~10k tokens and preserve SGLang KV-cache headroom.
        const { description, schema } = compactToolSchema(tool, tool.parameters, {
          helpTool, descriptionChars: 420, parameterChars: 220, signatureChars: 1400,
        });
        return { name: tool.name, description, parameters: schema };
      });
      let decision: MinecraftTaskDecision;
      try {
        decision = await awaitTaskRead(options.decide({
          goal,
          ...(briefing ? { briefing } : {}),
          facts: buildFocusedWorkerFacts(facts, 4800),
          tools: compactTools,
          nativeTools,
          recent: structuredClone(steps.slice(-12).map(({watchdog:_watchdog, ...step})=>step)),
          conversation: structuredClone(conversation),
          verificationFailed,
          ...(verificationFeedback ? { verificationFeedback } : {}),
          ...(steering.length > 0 ? { steering: [...steering] } : {}),
          ...(scratchpad ? { scratchpad } : {}),
        }, signal), signal);
      } catch (err) {
        if (signal.aborted) throw err;
        const msg = err instanceof Error ? err.message : String(err);
        const isParseError = /invalid decision|JSON|SyntaxError|no JSON decision|no tool call/i.test(msg);
        if (isParseError && invalidDecisionRetries < MAX_INVALID_DECISION_RETRIES && turn < maxTurns) {
          invalidDecisionRetries += 1;
          const retryHint = `[格式修正#${invalidDecisionRetries}] 请直接通过原生 function calling 调用一个已挂载工具（${available.map(t => t.name).join(', ')}、worker_finish 或 worker_blocked）。`;
          scratchpad = `${scratchpad ? scratchpad.slice(0, 380) + ' | ' : ''}${retryHint}`;
          conversation.push({ type: 'user', content: retryHint });
          conversation = trimConversationWindow(conversation);
          continue;
        }
        throw err;
      }
      signal.throwIfAborted();
      if (!sameBody()) return finalize('interrupted', 'Body connection changed during the decision.');
      if (typeof decision.note === 'string' && decision.note.trim()) {
        scratchpad = decision.note.trim().slice(0, 600);
      }

      if (decision.type === 'blocked') return finalize('blocked', decision.summary);
      if (decision.type === 'finish') {
        if (!verify) return finalize('reported', decision.summary);
        const checked = await verifyGoal('finish');
        if (checked.reportOnly) return finalize('reported', decision.summary);
        if (checked.evidence) {
          const notice = baselineCheckNotice(checked.evidence);
          if (notice) return finalize(steps.length ? 'reported' : 'completed', notice, checked.evidence);
          return finalize('completed', decision.summary || 'The requested goal was verified from game evidence.', checked.evidence);
        }
        verificationFailed = true;
        verificationFeedback = checked.feedback;
        const finishCallId = decision.callId ?? `finish-${stepBaseOffset + turn}`;
        conversation.push(
          { type: 'function_call', callId: finishCallId, name: 'worker_finish', arguments: JSON.stringify({ summary: decision.summary }) },
          {
            type: 'function_call_output',
            callId: finishCallId,
            output: JSON.stringify({
              verified: false,
              feedback: checked.feedback ?? 'Mechanical verification failed against live world facts. Inspect current state and fix the remaining gap before calling worker_finish again.',
              live: buildCompactTurnDelta(client.currentFacts()),
            }),
          },
        );
        conversation = trimConversationWindow(conversation);
        checkpoint?.onState?.({ scratchpad, conversation });
        continue;
      }

      if (decision.type !== 'call' || !available.some(tool => tool.name === decision.tool)
        || !decision.args || typeof decision.args !== 'object' || Array.isArray(decision.args)) {
        if (invalidDecisionRetries < MAX_INVALID_DECISION_RETRIES && turn < maxTurns) {
          invalidDecisionRetries += 1;
          const hint = `[工具修正#${invalidDecisionRetries}] 请仅从已挂载工具选择（${available.map(t => t.name).join(', ')}）并传对象参数。`;
          scratchpad = `${scratchpad ? scratchpad.slice(0, 360) + ' | ' : ''}${hint}`;
          conversation.push({ type: 'user', content: hint });
          conversation = trimConversationWindow(conversation);
          continue;
        }
        return finalize('failed', 'Model decision must select an advertised game tool with object arguments.');
      }
      invalidDecisionRetries = 0;

      // Guard: Workers may read/search long-term memory for coords/lessons, never mutate persona memory.
      if (decision.tool === `${client.toolPrefix}_memory`) {
        const memAction = String(decision.args.action ?? '').toLowerCase();
        if (memAction && !['search', 'get', 'list', 'experience'].includes(memAction)) {
          const callId = decision.callId ?? `mem-guard-${stepBaseOffset + turn}`;
          conversation.push(
            { type: 'function_call', callId, name: decision.tool, arguments: decision.rawArguments ?? JSON.stringify(decision.args) },
            { type: 'function_call_output', callId, output: JSON.stringify({ failed: true, error: 'Background worker has read-only access to mc_memory (use search/get/list only). Keep working notes in your ticket instead.' }) },
          );
          conversation = trimConversationWindow(conversation);
          checkpoint?.onState?.({ scratchpad, conversation });
          continue;
        }
      }

      const stepSeq = stepBaseOffset + turn;
      const requestId = `task-agent:${occurrence}:${stepSeq}`;
      const callId = decision.callId ?? `call-${stepSeq}`;
      let after = client.status().latestCursor;
      const nativeQueue = (decision.tool === `${client.toolPrefix}_do` && decision.args.explore === undefined)
        || decision.tool === `${client.toolPrefix}_scout`;
      const args = nativeQueue && decision.args.queue === undefined ? { ...decision.args, queue: 'append' } : decision.args;
      const step: MinecraftTaskStep = { tool: decision.tool, requestId, returned: false,
        requiresBody: client.inspectCall?.(decision.tool, args).requiresBody !== false };
      // A transport may accept a write just before the RPC is interrupted.
      const bodyId = decision.tool === client.toolPrefix + '_body' && args.op === 'act'
        ? client.bodyExecutionId?.(requestId, typeof args.verb === 'string' ? args.verb : undefined) : undefined;
      if (bodyId) step.execution = { kind: 'task', id: bodyId, phase: 'accepted', terminal: false };
      steps.push(step);
      checkpoint?.onStep('dispatch', step);
      if (!sameBody()) return finalize('interrupted', 'World changed before dispatch.');
      const reply = await client.call(decision.tool, args, {
        requestId,
        signal,
        ...(options.cooperative ? { workerCall: true } : { taskOwner: owner }),
      });
      if (!sameBody()) {
        if (reply.execution) step.execution = executionRef(reply.execution);
        checkpoint?.onStep('returned', step);
        return finalize('interrupted', 'World changed during dispatch; reconcile original ID.');
      }
      step.returned = true;
      step.failed = reply.failed === true;
      const queueRead = decision.tool === client.toolPrefix + '_queue';
      const queueKey = queueRead && !reply.execution && !reply.failed && args.taskId === undefined
        && (args.detail === undefined || args.detail === 'summary')
        ? queueReadIdentity(reply.data, facts.world ?? (facts.observation as { dimension?: unknown } | undefined)?.dimension, reply.text)
        : undefined;
      const unchangedQueue = queueKey !== undefined && queueKey === lastQueueRead;
      lastQueueRead = queueKey;
      step.text = unchangedQueue
        ? '队列与上次相同，未收到新终态。读取不推进任务，请等原回执或处理其他事项。'
        : capModelText(reply.text, 3200);
      if (reply.execution) step.execution = executionRef(reply.execution);
      else if (bodyId) delete step.execution;
      let obstacle: string | undefined;
      const recordSample = (execution?: ExecutionReceipt) => {
        if (watchdogLimit <= 0) return;
        const reading = taskWatchdogSample(step.tool, args, step.failed === true, reply.text, execution);
        if (reading.sample) step.watchdog = reading.sample;
        obstacle = reading.obstacle;
      };
      if (!reply.execution || reply.execution.terminal) recordSample(reply.execution);
      checkpoint?.onStep('returned', step);
      if (client.pendingBarrier() === requestId) client.acknowledgeBarrier(requestId);
      let preexisting: string | undefined;
      if (reply.execution) {
        const { kind, id: executionId } = reply.execution;
        while (!step.execution?.terminal) {
          if (!sameBody()) return finalize('interrupted', 'Body changed while awaiting the original execution.');
          const known = client.task(kind, executionId);
          const terminal = known?.terminal ? known : await client.pollTaskTerminal?.(kind, executionId, signal);
          if (terminal?.terminal) {
            if (terminal.kind !== kind || terminal.id !== executionId)
              return finalize('interrupted', 'Mismatched terminal. Reconcile the original execution ID before continuing.');
            step.execution = executionRef(terminal);
            recordSample(terminal);
            step.text = capModelText(JSON.stringify(terminal), 3200);
            checkpoint?.onStep('terminal', step);
            break;
          }
          const page = await client.events({ run: initial.run, after, waitMs: 1000 }, signal);
          after = page.nextCursor;
        }
        if (verify && kind !== 'observation') {
          const checked = await verifyGoal('step');
          if (checked.evidence) {
            const notice = baselineCheckNotice(checked.evidence);
            if (!notice) return finalize('completed', 'The requested goal was verified from game evidence.', checked.evidence);
            // Don't preempt a route survey/round trip just because its start
            // and end share an acceptance radius. Let normal step limits apply.
            if (verificationFeedback !== notice) preexisting = notice;
            verificationFeedback = notice;
          }
        }
      }

      // Append tool call & receipt + fresh compact delta to multi-turn KV-cached conversation.
      const freshAfterStep = (() => { try { return client.currentFacts(); } catch { return facts; } })();
      // Count distinct inspections too. Preserve every read and the caller's budget.
      readStreak = inspectionTools?.has(decision.tool) ? readStreak + 1 : 0;
      const remainingTurns = maxTurns - turn;
      const surfacePressure = readStreak >= 3 && remainingTurns > 0 && (readStreak % 3 === 0 || remainingTurns <= 2);
      const live = buildCompactTurnDelta(freshAfterStep);
      const nextSupply = supplyReading(freshAfterStep);
      if (nextSupply !== lastSupply) {
        live.currentSupplies = nextSupply || '用料读数已失效，重新核实后再取料。';
        lastSupply = nextSupply;
      }
      if (unchangedQueue) delete live.queue;
      const outputPayload: Record<string, unknown> = {
        failed: step.failed === true,
        ...(obstacle ? {obstacle, recovery:'核实阻碍是否改变，优先换可达站位、路径或目标格。无安全替代时说明具体阻碍。'} : {}),
        ...(step.execution ? { execution: step.execution } : {}),
        receipt: capModelText(step.text ?? '', 2400),
        ...(preexisting ? { verificationFeedback: preexisting } : {}),
        live,
        ...(surfacePressure ? { windowProgress: {
          readStreak, remainingTurns,
          hint: '若证据足够就推进可验证的一步。够不到先换安全站位，缺料先核实来源。无安全方案就报告具体阻碍和续做条件，勿凭观察结案。',
        } } : {}),
      };
      conversation.push(
        { type: 'function_call', callId, name: decision.tool, arguments: decision.rawArguments ?? JSON.stringify(args) },
        { type: 'function_call_output', callId, output: JSON.stringify(outputPayload) },
      );
      appendSteering();
      conversation = trimConversationWindow(conversation);
      checkpoint?.onState?.({ scratchpad, conversation });

      const stopped = watchdog.record(step.watchdog);
      if (stopped) {
        return finalize('blocked',
          `Watchdog 拦截：连续 ${stopped.failures} 步受阻/失败（同类重复 ${stopped.repeated} 次；最近：${obstacle}）。`
          + '已停手。先核对现场或用 mc_analyze 深度排查；换可达站位、方法或确认条件变化后再续做。');
      }
    }
    if (options.windowed) {
      const pressure = readStreak >= 3 ? `末段连续核对 ${readStreak} 次。续做前请明确可操作的一步或等待条件。` : '';
      return finalize('waiting_window', `本执行窗口（${maxTurns} 轮）已达上限，断点已保存，可随时调用 resume 继续推进。${pressure}`);
    }
    return finalize('limit', 'Decision budget exhausted before the goal was verified.');
  } catch (error) {
    if (options.pauseSignal?.aborted && !options.signal?.aborted) {
      const reason = options.pauseSignal.reason instanceof Error ? options.pauseSignal.reason.message : 'Paused to yield foreground body control.';
      return finalize('paused', `已安全暂停并保存断点（${reason}），前台结束后可调用 resume 续做。`);
    }
    if (options.signal?.aborted) {
      const last = steps.at(-1);
      if (last?.tool === client.toolPrefix + '_body' && last.requiresBody && last.execution?.terminal === false && sameBody()) {
        // Never stop an unrelated action or infer a terminal from a stop acknowledgement.
        const deadline = AbortSignal.timeout(2000);
        try {
          const terminal = await awaitTaskRead(client.pollTaskTerminal?.(last.execution.kind, last.execution.id, deadline)
            ?? Promise.resolve(null), deadline);
          if (terminal && terminal.id === last.execution.id && terminal.kind === last.execution.kind && terminal.terminal)
            last.execution = executionRef(terminal);
          else if (!terminal) {
            await awaitTaskRead(client.call(last.tool, { op: 'stop', requestId: last.requestId }, {
              requestId: last.requestId + ':stop', signal: deadline,
              ...(options.cooperative ? { workerCall: true } : { taskOwner: owner }),
            }), deadline);
          }
        } catch { /* Retain original execution as unresolved on stop failure. */ }
        if (!last.execution.terminal)
          return finalize('interrupted', 'Task loop cancelled. Original body action is unresolved. Reconcile its request ID before resuming.');
      }
      return finalize('cancelled', 'Task loop cancelled. Inspect any outstanding execution.');
    }
    if (connectionSignal?.aborted || !sameBody()) return finalize('interrupted', 'Body connection changed. Inspect the original request IDs or resume after reconnect.');
    if (timeout.aborted) {
      if (options.windowed) {
        return finalize('waiting_window', `本执行窗口已达时长上限（${Math.round(timeoutMs / 1000)}s），断点已保存，可随时调用 resume 继续推进。`);
      }
      return finalize('timed_out', 'Task deadline reached. Inspect any outstanding execution.');
    }
    return finalize('failed', error instanceof Error ? error.message : String(error));
  } finally {
    release?.();
    running.delete(client);
  }
}
