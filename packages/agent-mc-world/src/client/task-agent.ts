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
  | { type: 'call'; tool: string; args: Record<string, unknown> }
  | { type: 'finish' | 'blocked'; summary: string };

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

export interface MinecraftTaskInput {
  goal: string;
  /** Use the mounted tool-help entry for the full schema when the compact version omits details. */
  tools: readonly { name: string; description: string; parameters: unknown }[];
  facts: string;
  recent: readonly MinecraftTaskStep[];
  verificationFailed: boolean;
}

export interface MinecraftTaskOptions {
  decide(input: MinecraftTaskInput, signal: AbortSignal): Promise<MinecraftTaskDecision>;
  /** Optional goal predicate, checked after a native action terminal or a model completion claim. */
  verify?(evidence: MinecraftTaskVerificationInput, signal: AbortSignal):
    MinecraftTaskVerification | Promise<MinecraftTaskVerification>;
  tools?: readonly string[];
  maxTurns?: number;
  timeoutMs?: number;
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

export interface MinecraftTaskResult {
  id: string;
  run: string;
  status: 'completed' | 'reported' | 'blocked' | 'limit' | 'cancelled' | 'timed_out' | 'interrupted' | 'failed';
  summary: string;
  /** Request and execution IDs from the original body. Use these for reconciliation. */
  steps: readonly MinecraftTaskStep[];
  evidence?: MinecraftTaskEvidence;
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
  const steps: MinecraftTaskStep[] = [];
  const result = (status: MinecraftTaskResult['status'], summary: string, evidence?: MinecraftTaskEvidence): MinecraftTaskResult =>
    ({ id, run: initial.run, status, summary, steps, ...(evidence ? { evidence } : {}) });

  const sameBody = () => {
    const state = client.executionState();
    return state.run === initial.run && state.generation === initial.generation && state.phase === 'started'
      && client.status().connection?.ready === true;
  };
  if (!sameBody()) return result('blocked', 'Connect the body and verify game readiness before running a task.');
  if (running.has(client) || initial.activeCount || initial.detachedCount || initial.pendingCalls || initial.pendingTactics
    || client.pendingBarrier()) {
    return result('blocked', 'Reconcile outstanding work on this body before starting another task.');
  }
  const owner = checkpoint?.owner ?? {};
  const release = checkpoint ? undefined : client.reserveTaskBody?.(owner);
  if (release === null) return result('blocked', 'Another controller owns this body.');
  running.add(client);

  const timeout = AbortSignal.timeout(timeoutMs);
  const connectionSignal = client.taskConnectionSignal?.();
  const signal = AbortSignal.any([timeout, ...[options.signal, connectionSignal].filter(value => value !== undefined)]);
  const allow = options.tools && new Set(options.tools);
  try {
    signal.throwIfAborted();
    await awaitTaskRead(client.refreshFacts(signal), signal);
    const before = client.currentFacts();
    checkpoint?.onBefore(before);
    let verificationFailed = false;
    const verify = options.verify;
    const verifyGoal = async () => {
      await awaitTaskRead(client.refreshFacts(signal), signal);
      const verified = await awaitTaskRead(Promise.resolve(verify!({
        goal, before, after: client.currentFacts(), steps: structuredClone(steps),
      }, signal)), signal);
      signal.throwIfAborted();
      if (!sameBody()) throw new Error('Body connection changed during goal verification.');
      return taskVerificationEvidence(verified, initial);
    };

    for (let turn = 1; turn <= maxTurns; turn++) {
      if (!sameBody()) return result('interrupted', 'Body connection changed. Inspect the original request IDs.');
      signal.throwIfAborted();
      const available = client.tools().filter(tool => !allow || allow.has(tool.name));
      const facts = client.currentFacts();
      const helpTool = available.find(tool => tool.name === client.toolPrefix + '_tool_help')?.name;
      const decision = await awaitTaskRead(options.decide({
        goal,
        facts: capModelText(JSON.stringify(compactFacts({
          ...facts,
          // A previous executor terminal or a saved World goal belongs to a different decision.
          // This task gets its own terminals from the receipt chain below.
          parts: facts.parts.filter(part => part.key !== 'lastTask' && part.key !== 'goals'),
        })), 6000),
        tools: available.map(tool => {
          const { description, schema } = compactToolSchema(tool, tool.parameters, {
            helpTool, descriptionChars: 160, parameterChars: 64, signatureChars: 340,
          });
          return { name: tool.name, description, parameters: schema };
        }),
        recent: structuredClone(steps.slice(-6)),
        verificationFailed,
      }, signal), signal);
      signal.throwIfAborted();
      if (!sameBody()) return result('interrupted', 'Body connection changed during the decision.');

      if (decision.type === 'blocked') return result('blocked', decision.summary);
      if (decision.type === 'finish') {
        if (!verify) return result('reported', decision.summary);
        const evidence = await verifyGoal();
        if (evidence) return result('completed', 'The requested goal was verified from game evidence.', evidence);
        verificationFailed = true;
        continue;
      }

      if (decision.type !== 'call' || !available.some(tool => tool.name === decision.tool)
        || !decision.args || typeof decision.args !== 'object' || Array.isArray(decision.args)) {
        return result('failed', 'Model decision must select an advertised game tool with object arguments.');
      }
      const requestId = `task-agent:${occurrence}:${turn}`;
      let after = client.status().latestCursor;
      const nativeQueue = decision.tool === `${client.toolPrefix}_do` || decision.tool === `${client.toolPrefix}_scout`;
      const args = nativeQueue && decision.args.queue === undefined ? { ...decision.args, queue: 'append' } : decision.args;
      const step: MinecraftTaskStep = { tool: decision.tool, requestId, returned: false,
        requiresBody: client.inspectCall?.(decision.tool, args).requiresBody !== false };
      steps.push(step);
      checkpoint?.onStep('dispatch', step);
      const reply = await client.call(decision.tool, args, { requestId, signal, taskOwner: owner });
      step.returned = true;
      step.failed = reply.failed === true;
      step.text = capModelText(reply.text, 3200);
      if (reply.execution) step.execution = executionRef(reply.execution);
      checkpoint?.onStep('returned', step);
      if (client.pendingBarrier() === requestId) client.acknowledgeBarrier(requestId);
      if (!reply.execution) continue;

      const { kind, id: executionId } = reply.execution;
      while (!step.execution?.terminal) {
        if (!sameBody()) return result('interrupted', 'Body changed while awaiting the original execution.');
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
        if (evidence) return result('completed', 'The requested goal was verified from game evidence.', evidence);
      }
    }
    return result('limit', 'Decision budget exhausted before the goal was verified.');
  } catch (error) {
    if (options.signal?.aborted) return result('cancelled', 'Task loop cancelled. Inspect any outstanding execution.');
    if (connectionSignal?.aborted || !sameBody()) return result('interrupted', 'Body connection changed. Inspect the original request IDs.');
    if (timeout.aborted) return result('timed_out', 'Task deadline reached. Inspect any outstanding execution.');
    return result('failed', error instanceof Error ? error.message : String(error));
  } finally {
    release?.();
    running.delete(client);
  }
}
