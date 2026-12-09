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
  call(name: string, args: Record<string, unknown>, options: { requestId: string; signal: AbortSignal; taskOwner?: object }):
    Promise<Pick<ToolOutcome, 'text' | 'failed' | 'execution'>>;
  reserveTaskBody?(owner: object): (() => void) | null;
  taskConnectionSignal?(): AbortSignal;
  inspectCall?(name: string, args: unknown): { requiresBody: boolean | null };
  request?(id: string): { status: string; reason: string | null; outcome: ToolOutcome | null };
  readTaskTerminal?(run: string, kind: ExecutionReceipt['kind'], id: string, signal: AbortSignal): Promise<ExecutionReceipt | null>;
  task(kind: ExecutionReceipt['kind'], id: string): ExecutionReceipt | null;
  events(options: { run: string; after: number; waitMs: number }, signal: AbortSignal): Promise<{ nextCursor: number }>;
  pendingBarrier(): string | null;
  acknowledgeBarrier(requestId: string): void;
}

export type MinecraftTaskDecision =
  | { type: 'call'; tool: string; args: Record<string, unknown>; note?: string }
  | { type: 'finish' | 'blocked'; summary: string; note?: string };

export interface MinecraftTaskStep {
  requestId: string;
  tool: string;
  returned: boolean;
  failed?: boolean;
  /** Unknown classification is treated as a possible body write. */
  requiresBody?: boolean;
  text?: string;
  execution?: Pick<ExecutionReceipt, 'kind' | 'id' | 'phase' | 'terminal'>;
}

export interface MinecraftTaskBriefing {
  /** 主脑显式传递的关键坐标、材料替代约定、避坑约束（<=1500字），避免交接信息损失。 */
  context?: string;
  /** 主脑定义的可核验收尾标准（<=400字）。 */
  doneCriteria?: string;
  /** 协作模式下自动保留的当前活跃目标摘要，避免 Worker 盲跑。 */
  activeGoals?: string;
}

export interface MinecraftTaskInput {
  goal: string;
  /** 结构化任务简报（主脑上下文 + 验收标准 + 活跃目标摘要）。 */
  briefing?: MinecraftTaskBriefing;
  /** Use the mounted tool-help entry for the full schema when the compact version omits details. */
  tools: readonly { name: string; description: string; parameters: unknown }[];
  facts: string;
  recent: readonly MinecraftTaskStep[];
  verificationFailed: boolean;
  /** Fast-Path 实时纠偏指令队列（由主脑在中途注入，无需取消重开）。 */
  steering?: readonly string[];
  /** Worker 隔离短会话内的自维护便签（<=600字），任务结束即销毁，不污染主脑。 */
  scratchpad?: string;
}

export interface MinecraftTaskOptions {
  decide(input: MinecraftTaskInput, signal: AbortSignal): Promise<MinecraftTaskDecision>;
  /** Optional goal predicate, checked after a native action terminal or a model completion claim. */
  verify?(evidence: MinecraftTaskVerificationInput, signal: AbortSignal):
    MinecraftTaskVerification | Promise<MinecraftTaskVerification>;
  tools?: readonly string[];
  maxTurns?: number;
  timeoutMs?: number;
  /** 主脑出站结构化上下文（坐标、约束、替代材料、避坑记录）。 */
  context?: string;
  /** 主脑出站收尾验收标准。 */
  doneCriteria?: string;
  /** 非独占协作模式：不锁定 reserveTaskBody，允许主脑随时并发聊天或抢占。 */
  cooperative?: boolean;
  /** Watchdog 连续无进展/同类受阻拦截阈值（默认 3；同类报错连续 2 次即触发）。设为 0 关闭。 */
  watchdogLimit?: number;
  /** 读取 Fast-Path 注入指令（可选，由 MinecraftTaskWorker 提供）。 */
  readSteering?: () => readonly string[];
  signal?: AbortSignal;
}

export interface MinecraftTaskVerificationInput {
  goal: string;
  before: ReturnType<MinecraftTaskBodyPort['currentFacts']>;
  after: ReturnType<MinecraftTaskBodyPort['currentFacts']>;
  steps: readonly MinecraftTaskStep[];
}

/** Return independently read game evidence with the verdict when available. */
export type MinecraftTaskVerification = boolean | { verified: true; evidence: Record<string, unknown> };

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
  status: 'completed' | 'reported' | 'blocked' | 'limit' | 'cancelled' | 'timed_out' | 'interrupted' | 'failed';
  summary: string;
  /** Request and execution IDs from the original body. Use these for reconciliation. */
  steps: readonly MinecraftTaskStep[];
  evidence?: MinecraftTaskEvidence;
  /** 回站无损结构化战报（位移、背包净变化、成败步数、遗留便签与末次报错）。 */
  report?: MinecraftTaskOutcomeReport;
}

/** The worker stores this synchronously before a tool dispatch and as its receipt advances. */
interface TaskCheckpoint {
  id: string;
  owner: object;
  onBefore(facts: MinecraftTaskVerificationInput['before']): void;
  onStep(stage: 'dispatch' | 'returned' | 'terminal', step: MinecraftTaskStep): void;
}

const running = new WeakSet<MinecraftTaskBodyPort>();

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
    } else if (step.returned) {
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

/** Run one goal on an existing body. The injected model makes decisions; this loop owns dispatch and reconciliation. */
export async function runMinecraftTask(
  client: MinecraftTaskBodyPort,
  goal: string,
  options: MinecraftTaskOptions,
  checkpoint?: TaskCheckpoint,
): Promise<MinecraftTaskResult> {
  const maxTurns = options.maxTurns ?? 20;
  const timeoutMs = options.timeoutMs ?? 180_000;
  if (!goal.trim() || !Number.isSafeInteger(maxTurns) || maxTurns < 1
    || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
    throw new TypeError('Supply a goal and positive integer turn and time budgets.');
  }

  const id = checkpoint?.id ?? randomUUID();
  const initial = client.executionState();
  const occurrence = checkpoint ? createHash('sha256').update(JSON.stringify([initial.run, id])).digest('hex') : id;
  const startedAtMs = Date.now();
  const steps: MinecraftTaskStep[] = [];
  let before: ReturnType<MinecraftTaskBodyPort['currentFacts']> | undefined;
  let scratchpad = '';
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

  const sameBody = () => {
    const state = client.executionState();
    return state.run === initial.run && state.generation === initial.generation && state.phase === 'started'
      && client.status().connection?.ready === true;
  };
  const finalize = async (
    status: MinecraftTaskResult['status'],
    summary: string,
    evidence?: MinecraftTaskEvidence,
  ): Promise<MinecraftTaskResult> => {
    if (steps.length > 0 && sameBody() && !options.signal?.aborted) {
      try { await client.refreshFacts(AbortSignal.timeout(1500)); } catch { /* best-effort snapshot refresh */ }
    }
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
  const signal = AbortSignal.any([timeout, ...[options.signal, connectionSignal].filter(value => value !== undefined)]);
  const allow = options.tools && new Set(options.tools);
  const watchdogLimit = options.watchdogLimit ?? 3;
  let consecutiveStalls = 0;
  let lastStallKey = '';
  let consecutiveSameStall = 0;
  const callerContext = typeof options.context === 'string' && options.context.trim() ? options.context.trim().slice(0, 1500) : undefined;
  const callerDoneCriteria = typeof options.doneCriteria === 'string' && options.doneCriteria.trim() ? options.doneCriteria.trim().slice(0, 400) : undefined;
  try {
    signal.throwIfAborted();
    await awaitTaskRead(client.refreshFacts(signal), signal);
    before = client.currentFacts();
    checkpoint?.onBefore(before);
    let verificationFailed = false;
    let invalidDecisionRetries = 0;
    const MAX_INVALID_DECISION_RETRIES = 2;
    const verify = options.verify;
    const verifyGoal = async () => {
      await awaitTaskRead(client.refreshFacts(signal), signal);
      const verified = await awaitTaskRead(Promise.resolve(verify!({
        goal, before: before!, after: client.currentFacts(), steps: structuredClone(steps),
      }, signal)), signal);
      signal.throwIfAborted();
      if (!sameBody()) throw new Error('Body connection changed during goal verification.');
      return taskVerificationEvidence(verified, initial);
    };

    for (let turn = 1; turn <= maxTurns; turn++) {
      if (!sameBody()) return finalize('interrupted', 'Body connection changed. Inspect the original request IDs.');
      signal.throwIfAborted();
      const available = client.tools().filter(tool => !allow || allow.has(tool.name));
      const facts = client.currentFacts();
      const helpTool = available.find(tool => tool.name === client.toolPrefix + '_tool_help')?.name;
      const steering = options.readSteering?.() ?? [];
      const activeGoals = options.cooperative ? extractGoalsPart(facts, 700) : undefined;
      const briefing: MinecraftTaskBriefing | undefined = (callerContext || callerDoneCriteria || activeGoals)
        ? {
            ...(callerContext ? { context: callerContext } : {}),
            ...(callerDoneCriteria ? { doneCriteria: callerDoneCriteria } : {}),
            ...(activeGoals ? { activeGoals } : {}),
          }
        : undefined;
      let decision: MinecraftTaskDecision;
      try {
        decision = await awaitTaskRead(options.decide({
          goal,
          ...(briefing ? { briefing } : {}),
          facts: capModelText(JSON.stringify(compactFacts({
            ...facts,
            // A previous executor terminal or a saved World goal belongs to a different decision.
            // Cooperative mode surfaces activeGoals cleanly in briefing above.
            parts: facts.parts.filter(part => part.key !== 'lastTask' && part.key !== 'goals'),
          })), 6000),
          tools: available.map(tool => {
            const { description, schema } = compactToolSchema(tool, tool.parameters, {
              helpTool, descriptionChars: 160, parameterChars: 64, signatureChars: 340,
            });
            return { name: tool.name, description, parameters: schema };
          }),
          recent: structuredClone(steps.slice(-12)),
          verificationFailed,
          ...(steering.length > 0 ? { steering: [...steering] } : {}),
          ...(scratchpad ? { scratchpad } : {}),
        }, signal), signal);
      } catch (err) {
        if (signal.aborted) throw err;
        const msg = err instanceof Error ? err.message : String(err);
        const isParseError = /invalid decision|JSON|SyntaxError|no JSON decision/i.test(msg);
        if (isParseError && invalidDecisionRetries < MAX_INVALID_DECISION_RETRIES && turn < maxTurns) {
          invalidDecisionRetries += 1;
          scratchpad = `${scratchpad ? scratchpad.slice(0, 380) + ' | ' : ''}[格式修正#${invalidDecisionRetries}] 上一次输出无效，请严格返回单个 JSON 对象：{"type":"call","tool":"${available[0]?.name ?? 'mc_do'}","args":{...}} 或 {"type":"finish"|"blocked","summary":"..."}。`;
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
        const evidence = await verifyGoal();
        if (evidence) return finalize('completed', 'The requested goal was verified from game evidence.', evidence);
        verificationFailed = true;
        continue;
      }

      if (decision.type !== 'call' || !available.some(tool => tool.name === decision.tool)
        || !decision.args || typeof decision.args !== 'object' || Array.isArray(decision.args)) {
        if (invalidDecisionRetries < MAX_INVALID_DECISION_RETRIES && turn < maxTurns) {
          invalidDecisionRetries += 1;
          scratchpad = `${scratchpad ? scratchpad.slice(0, 360) + ' | ' : ''}[工具修正#${invalidDecisionRetries}] 请仅从已挂载工具选择（${available.map(t => t.name).join(', ')}）并传对象 args。`;
          continue;
        }
        return finalize('failed', 'Model decision must select an advertised game tool with object arguments.');
      }
      invalidDecisionRetries = 0;
      const requestId = `task-agent:${occurrence}:${turn}`;
      let after = client.status().latestCursor;
      const nativeQueue = (decision.tool === `${client.toolPrefix}_do` && decision.args.explore === undefined)
        || decision.tool === `${client.toolPrefix}_scout`;
      const args = nativeQueue && decision.args.queue === undefined ? { ...decision.args, queue: 'append' } : decision.args;
      const step: MinecraftTaskStep = { tool: decision.tool, requestId, returned: false,
        requiresBody: client.inspectCall?.(decision.tool, args).requiresBody !== false };
      steps.push(step);
      checkpoint?.onStep('dispatch', step);
      const reply = await client.call(decision.tool, args, {
        requestId, signal, ...(options.cooperative ? {} : { taskOwner: owner }),
      });
      step.returned = true;
      step.failed = reply.failed === true;
      step.text = capModelText(reply.text, 3200);
      if (reply.execution) step.execution = executionRef(reply.execution);
      checkpoint?.onStep('returned', step);
      if (client.pendingBarrier() === requestId) client.acknowledgeBarrier(requestId);
      if (reply.execution) {
        const { kind, id: executionId } = reply.execution;
        while (!step.execution?.terminal) {
          if (!sameBody()) return finalize('interrupted', 'Body changed while awaiting the original execution.');
          const terminal = client.task(kind, executionId);
          if (terminal?.terminal) {
            step.execution = executionRef(terminal);
            step.text = capModelText(JSON.stringify(terminal), 3200);
            checkpoint?.onStep('terminal', step);
            break;
          }
          const page = await client.events({ run: initial.run, after, waitMs: 1000 }, signal);
          after = page.nextCursor;
        }
        if (verify && kind !== 'observation') {
          const evidence = await verifyGoal();
          if (evidence) return finalize('completed', 'The requested goal was verified from game evidence.', evidence);
        }
      }

      // Watchdog：检测连续失败/阻塞或重复同类错误，自动停手并提示升级深思考专家。
      if (watchdogLimit > 0) {
        const phase = step.execution?.phase;
        const stalled = step.failed === true || phase === 'blocked' || phase === 'rejected';
        if (stalled) {
          consecutiveStalls++;
          const sig = `${step.tool}:${phase ?? 'err'}:${(step.text ?? '').replace(/\d+/g, '#').slice(0, 80)}`;
          if (sig === lastStallKey) consecutiveSameStall++;
          else { lastStallKey = sig; consecutiveSameStall = 1; }
          if (consecutiveSameStall >= 2 || consecutiveStalls >= watchdogLimit) {
            const brief = (step.text ?? phase ?? '连续受阻').replace(/\s+/g, ' ').slice(0, 180);
            return finalize(
              'blocked',
              `Watchdog 拦截：连续 ${consecutiveStalls} 步受阻/失败（同类重复 ${consecutiveSameStall} 次；最近：${brief}）。`
              + '已自动停手避免空耗；建议改用 mc_analyze {op:"diagnose"} 或 {op:"script"} 交由深度思考模型处理，或调整方案。',
            );
          }
        } else {
          consecutiveStalls = 0;
          lastStallKey = '';
          consecutiveSameStall = 0;
        }
      }
    }
    return finalize('limit', 'Decision budget exhausted before the goal was verified.');
  } catch (error) {
    if (options.signal?.aborted) return finalize('cancelled', 'Task loop cancelled. Inspect any outstanding execution.');
    if (connectionSignal?.aborted || !sameBody()) return finalize('interrupted', 'Body connection changed. Inspect the original request IDs.');
    if (timeout.aborted) return finalize('timed_out', 'Task deadline reached. Inspect any outstanding execution.');
    return finalize('failed', error instanceof Error ? error.message : String(error));
  } finally {
    release?.();
    running.delete(client);
  }
}
