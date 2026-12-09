import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { ToolDef } from './contracts.ts';
import { capModelText } from './context-budget.ts';
import { MinecraftTaskStore, type StoredGoal } from './task-store.ts';
import { awaitTaskRead, runMinecraftTask, taskVerificationEvidence, type MinecraftTaskBodyPort, type MinecraftTaskOptions,
  type MinecraftTaskStep, type MinecraftTaskResult, type MinecraftTaskVerification } from './task-agent.ts';

export type MinecraftTaskActiveSummary = {
  id: string;
  run: string;
  goal: string;
  stepCount: number;
  lastStep?: string;
};

export type MinecraftTaskSnapshot = {
  id: string;
  run: string;
  status: 'running' | 'cancelling' | MinecraftTaskResult['status'];
  result: MinecraftTaskResult | null;
};

export type MinecraftTaskEvent = {
  type: 'minecraft.task_agent.accepted' | 'minecraft.task_agent.progress' | 'minecraft.task_agent.terminal';
  taskId: string;
  bodyRun: string;
  id: string;
  ts: string;
  text: string;
  meta: Record<string, unknown>;
};

function publicStep({ text: _text, ...step }: MinecraftTaskStep): MinecraftTaskStep { return step; }

/** One background goal per body. Native requests and game observations remain separate evidence. */
export class MinecraftTaskWorker {
  private active?: string;
  private job?: { id: string; entry: StoredGoal; controller: AbortController; done: Promise<MinecraftTaskResult>; steering: string[] };
  private readonly store: MinecraftTaskStore;

  constructor(private readonly body: MinecraftTaskBodyPort, private readonly options: MinecraftTaskOptions & {
    onEvent?: (event: MinecraftTaskEvent) => void;
  }) {
    this.store = new MinecraftTaskStore(body.journal.dataDir, body.journal.scope);
  }

  start(
    id: string,
    run: string,
    goal: string,
    startOptions?: { context?: string; doneCriteria?: string },
  ): MinecraftTaskSnapshot {
    this.checkId(id);
    if (!goal.trim() || goal.length > 4000) throw new Error('Invalid task goal');
    const context = typeof startOptions?.context === 'string' && startOptions.context.trim()
      ? startOptions.context.trim() : undefined;
    const doneCriteria = typeof startOptions?.doneCriteria === 'string' && startOptions.doneCriteria.trim()
      ? startOptions.doneCriteria.trim() : undefined;
    if (context && context.length > 1500) throw new Error('Task context exceeds 1500 characters.');
    if (doneCriteria && doneCriteria.length > 400) throw new Error('Task doneCriteria exceeds 400 characters.');
    const existing = this.entry(id);
    if (existing) {
      if (run !== existing.snapshot.run) throw new Error('Body run does not own this goal');
      if (existing.goal !== goal) throw new Error('Task ID already has a different goal');
      return this.snapshot(existing);
    }
    if (run !== this.body.journal.run) throw new Error('Body run changed. Reconcile the original task before starting a new one.');
    if (this.active) throw new Error(`Another goal is running: ${this.active}`);
    this.checkReady();
    if (!this.options.cooperative) {
      for (const other of this.store.entries()) {
        if (other.snapshot.result?.status === 'completed') continue;
        if (this.originalSteps(other).some(step => step.requiresBody && (!step.returned || step.execution?.terminal === false))) {
          throw new Error(`Inspect or reconcile outstanding body writes for task ${other.snapshot.id} in run ${other.snapshot.run} before starting another managed goal.`);
        }
      }
    }
    const controller = new AbortController();
    const signal = this.options.signal ? AbortSignal.any([controller.signal, this.options.signal]) : controller.signal;
    const entry: StoredGoal = {
      goal,
      ...(context ? { context } : {}),
      ...(doneCriteria ? { doneCriteria } : {}),
      snapshot: { id, run, status: 'running', result: null },
      steps: [],
    };
    const steering: string[] = [];
    const owner = {};
    const release = this.options.cooperative ? undefined : this.body.reserveTaskBody?.(owner);
    if (release === null) throw new Error('Another controller owns this body');
    try { this.store.save(entry); } catch (error) { release?.(); throw error; }
    this.active = id;
    this.emit(entry, 'accepted', 'accepted', { status: 'running', goal: entry.goal.slice(0, 200) });
    const done = Promise.resolve().then(() => runMinecraftTask(this.body, goal, {
      ...this.options,
      ...(context ? { context } : {}),
      ...(doneCriteria ? { doneCriteria } : {}),
      signal,
      readSteering: () => steering,
    }, {
      id, owner,
      onBefore: facts => { entry.before = facts; this.store.save(entry); },
      onStep: (stage, step) => {
        const index = entry.steps.findIndex(old => old.requestId === step.requestId);
        entry.steps[index === -1 ? entry.steps.length : index] = structuredClone(step);
        this.store.save(entry);
        this.emit(entry, 'progress', `${step.requestId}:${stage}`, { stage, step: publicStep(step), stepCount: entry.steps.length });
      },
    })).catch((error: unknown): MinecraftTaskResult => ({
      id, run, status: 'failed', summary: error instanceof Error ? error.message : String(error), steps: entry.steps,
    })).then(result => this.finish(entry, result)).finally(() => {
      release?.();
      this.active = undefined;
      this.job = undefined;
    });
    this.job = { id, entry, controller, done, steering };
    // No live wait is required for the task or checkpoint to settle.
    void done.catch(() => {});
    return this.snapshot(entry);
  }

  /** Fast-Path 软改单：向运行中的 Worker 注入一条补充/改向指令，下一轮决策即刻生效，无需杀单重来。 */
  steer(id: string, run: string, instruction: string): MinecraftTaskSnapshot | null {
    const clean = instruction.trim();
    if (!clean || clean.length > 600) throw new Error('Steering instruction must be 1..600 characters.');
    const snapshot = this.status(id, run);
    if (!this.job || this.job.id !== id || this.job.entry.snapshot.status !== 'running') return snapshot;
    this.job.steering.push(clean);
    if (this.job.steering.length > 6) this.job.steering.shift();
    this.emit(this.job.entry, 'progress', `steer:${this.job.steering.length}`, { status: 'running', steered: clean });
    return this.snapshot(this.job.entry);
  }

  /** 返回当前正在运行的工单标识，供主脑协作抢占判断。 */
  activeTask(): { id: string; run: string } | null {
    if (!this.job || this.job.entry.snapshot.status !== 'running') return null;
    return { id: this.job.id, run: this.job.entry.snapshot.run };
  }

  /** 返回当前正在运行的后台工单摘要，用于现场快照与语音解说反馈，避免主脑/解说误判“发呆”。 */
  activeSummary(): MinecraftTaskActiveSummary | null {
    if (!this.job || this.job.entry.snapshot.status !== 'running') return null;
    const entry = this.job.entry;
    const latest = entry.steps.length > 0 ? entry.steps[entry.steps.length - 1] : undefined;
    const lastStep = latest
      ? `${latest.tool}${latest.failed ? '(失败)' : latest.execution?.phase ? `(${latest.execution.phase})` : latest.returned ? '(ok)' : '(进行中)'}`
      : undefined;
    return {
      id: this.job.id,
      run: entry.snapshot.run,
      goal: entry.goal.replace(/\s+/g, ' ').trim(),
      stepCount: entry.steps.length,
      ...(lastStep ? { lastStep } : {}),
    };
  }

  /** 主脑显式急停或 queue:"now" 抢占身体时，协作让位并温和取消后台 Worker。 */
  yieldToForeground(reason = '主脑前台接管身体控制，后台 Worker 协作让位'): boolean {
    const active = this.activeTask();
    if (!active || !this.job) return false;
    const { entry, controller } = this.job;
    entry.snapshot.status = 'cancelling';
    try { this.store.save(entry); } finally { controller.abort(new Error(reason)); }
    this.emit(entry, 'progress', 'yielded', { status: 'cancelling', reason });
    return true;
  }

  status(id: string, run: string): MinecraftTaskSnapshot | null {
    const entry = this.forRun(id, run);
    return entry ? this.snapshot(entry) : null;
  }

  async settled(id: string, run: string): Promise<MinecraftTaskResult> {
    const snapshot = this.status(id, run);
    if (snapshot?.result) return snapshot.result;
    if (!snapshot || this.job?.id !== id) throw new Error('Unknown goal task ID');
    return structuredClone(await this.job.done);
  }

  async wait(id: string, run: string, waitMs: number, signal?: AbortSignal): Promise<MinecraftTaskSnapshot | null> {
    if (!Number.isInteger(waitMs) || waitMs < 0 || waitMs > 30000) throw new Error('Invalid task wait duration');
    const snapshot = this.status(id, run);
    if (!snapshot || snapshot.result || !waitMs || this.job?.id !== id) return snapshot;
    const timer = new AbortController();
    const waitSignal = signal ? AbortSignal.any([signal, timer.signal]) : timer.signal;
    try {
      await Promise.race([this.job.done, delay(waitMs, undefined, { signal: waitSignal })]);
      return this.status(id, run);
    } finally { timer.abort(); }
  }

  cancel(id: string, run: string): MinecraftTaskSnapshot | null {
    const snapshot = this.status(id, run);
    if (this.job?.id === id && this.job.entry.snapshot.status === 'running') {
      const { entry, controller } = this.job;
      entry.snapshot.status = 'cancelling';
      try { this.store.save(entry); } finally { controller.abort(new Error('Goal cancelled by caller')); }
      this.emit(entry, 'progress', 'cancelling', { status: 'cancelling' });
      return this.snapshot(entry);
    }
    return snapshot;
  }

  /** Recheck the original goal from fresh state and original receipt IDs. Never re-dispatch any step. */
  async reconcile(id: string, run: string, callerSignal?: AbortSignal): Promise<MinecraftTaskSnapshot | null> {
    const entry = this.forRun(id, run);
    if (!entry) return null;
    const snapshot = this.snapshot(entry);
    if (snapshot.status === 'completed' || !snapshot.result) return snapshot;
    if (this.active) throw new Error(`Another goal is running: ${this.active}`);
    this.checkReady();
    const state = this.body.executionState();
    if (state.activeCount || state.detachedCount || state.pendingCalls || state.pendingTactics || this.body.pendingBarrier())
      throw new Error('Wait for outstanding native work before reconciling this goal.');
    const release = this.body.reserveTaskBody?.({});
    if (release === null) throw new Error('Another controller owns this body');
    const signal = AbortSignal.any([AbortSignal.timeout(30_000),
      ...[callerSignal, this.body.taskConnectionSignal?.()].filter(value => value !== undefined)]);
    this.active = id;
    try {
      const steps = this.originalSteps(entry);
      signal.throwIfAborted();
      for (const step of steps) {
        if (!step.execution || step.execution.terminal) continue;
        const terminal = await this.body.readTaskTerminal?.(run, step.execution.kind, step.execution.id, signal);
        if (terminal) {
          const { kind, id, phase } = terminal;
          step.execution = { kind, id, phase, terminal: true };
          step.text = capModelText(JSON.stringify(terminal), 3200);
        }
      }
      let verified: MinecraftTaskVerification = false;
      if (entry.before && this.options.verify) {
        await awaitTaskRead(this.body.refreshFacts(signal), signal);
        signal.throwIfAborted();
        verified = await awaitTaskRead(Promise.resolve(this.options.verify({
          goal: entry.goal, before: entry.before, after: this.body.currentFacts(), steps,
        }, signal)), signal);
      }
      signal.throwIfAborted();
      const latest = this.body.executionState();
      if (latest.run !== state.run || latest.generation !== state.generation || this.body.status().connection?.ready !== true)
        throw new Error('Body changed while reconciling the goal');
      const evidence = taskVerificationEvidence(verified, state);
      if (evidence) this.finish(entry, { id, run, status: 'completed', summary: 'The original goal was verified from fresh game evidence.', steps, evidence });
      else if (JSON.stringify(steps) !== JSON.stringify(entry.steps)) this.finish(entry, { ...snapshot.result, steps });
      return this.snapshot(entry);
    } finally { this.active = undefined; release?.(); }
  }

  async close(): Promise<void> {
    const job = this.job;
    if (!job) return;
    this.cancel(job.id, job.entry.snapshot.run);
    await job.done;
  }

  private checkId(id: string) {
    if (!id.trim() || id.length > 120) throw new Error('Invalid task ID');
  }

  private checkReady() {
    const status = this.body.status();
    if (status.phase !== 'started' || status.connection?.ready !== true)
      throw new Error('Minecraft body is not ready. No task was created. Retry after the connection is ready.');
  }

  private entry(id: string) {
    return this.job?.id === id ? this.job.entry : this.store.read(id);
  }

  private forRun(id: string, run: string) {
    this.checkId(id);
    const entry = this.entry(id);
    if (entry ? entry.snapshot.run !== run : run !== this.body.journal.run) throw new Error('Body run does not own this goal');
    return entry;
  }

  private snapshot(entry: StoredGoal): MinecraftTaskSnapshot {
    if (entry.snapshot.result || this.job?.id === entry.snapshot.id) return structuredClone(entry.snapshot);
    const { id, run } = entry.snapshot;
    const status = 'interrupted';
    return { id, run, status, result: { id, run, status,
      summary: 'The task process was interrupted. Read the original requests and reconcile with fresh game evidence.',
      steps: this.originalSteps(entry).map(publicStep) } };
  }

  private originalSteps(entry: StoredGoal): MinecraftTaskStep[] {
    return entry.steps.map(step => {
      if (!step.requiresBody || step.execution?.terminal) return structuredClone(step);
      const request = this.body.request?.(step.requestId), outcome = request?.outcome;
      if (!outcome) {
        // Runtime writes its native request record before calling a handler.
        if (request?.reason === 'request_not_found') return { ...step, requiresBody: false };
        return structuredClone(step);
      }
      const execution = outcome.execution && (this.body.task(outcome.execution.kind, outcome.execution.id) ?? outcome.execution);
      return { ...step, returned: true, failed: outcome.failed === true,
        text: capModelText(execution?.terminal ? JSON.stringify(execution) : outcome.text, 3200),
        ...(execution ? { execution: { kind: execution.kind, id: execution.id, phase: execution.phase, terminal: execution.terminal } } : {}) };
    });
  }

  private finish(entry: StoredGoal, result: MinecraftTaskResult): MinecraftTaskResult {
    const published = { ...result, steps: result.steps.map(publicStep) };
    const next = { ...entry, steps: [...result.steps], snapshot: { ...entry.snapshot, status: result.status, result: published } };
    this.store.save(next);
    Object.assign(entry, next);
    this.emit(entry, 'terminal', result.evidence?.bodyRun ?? result.status, { status: result.status, result: published });
    return published;
  }

  private emit(entry: StoredGoal, phase: 'accepted' | 'progress' | 'terminal', occurrence: string, meta: Record<string, unknown>) {
    if (!this.options.onEvent) return;
    const { id: taskId, run: bodyRun } = entry.snapshot;
    const type = `minecraft.task_agent.${phase}` as const;
    const id = createHash('sha256').update(JSON.stringify([bodyRun, taskId, phase, occurrence])).digest('hex');
    try { this.options.onEvent({ type, taskId, bodyRun, id, ts: new Date().toISOString(), text: JSON.stringify(meta), meta }); }
    catch { /* The checkpoint remains available to wait/status even if the host subscriber fails. */ }
  }
}

const ACTIONS = ['start', 'steer', 'status', 'cancel', 'wait', 'reconcile'];

export const MINECRAFT_TASK_AGENT_TOOL = {
  name: 'mc_task_agent',
  description: 'Delegate a concrete multi-step Minecraft execution goal (building, gathering, crafting, stowing, farming) to a silent isolated-context fast background worker. Pass context (key coordinates, material substitutions, blueprint/site constraints, known pitfalls) and doneCriteria so zero intent is lost on handoff. Start returns immediately while you stay free to chat or oversee. Returns a structured before/after delta report on settlement. Use steer for mid-task Fast-Path corrections without cancelling, status to check, cancel to stop, wait to block briefly, or reconcile to verify.',
  tags: ['act'],
  parameters: { type: 'object', additionalProperties: false, required: ['action'], properties: {
    action: { type: 'string', enum: ACTIONS },
    id: { type: 'string', minLength: 1, maxLength: 120 },
    run: { type: 'string', minLength: 1, maxLength: 256 },
    goal: { type: 'string', minLength: 1, maxLength: 4000 },
    context: { type: 'string', minLength: 1, maxLength: 1500, description: 'Structured handoff context for action:"start" (key coordinates, blueprint key/anchor, material substitutions, constraints, recent pitfalls).' },
    doneCriteria: { type: 'string', minLength: 1, maxLength: 400, description: 'Verifiable completion condition for action:"start" (what state proves the goal is finished).' },
    instruction: { type: 'string', minLength: 1, maxLength: 600, description: 'Fast-Path mid-task steering instruction (for action:"steer").' },
    waitMs: { type: 'integer', minimum: 0, maximum: 30000 },
  }, if: { properties: { action: { const: 'start' } } }, then: { required: ['goal'] },
  else: { if: { properties: { action: { const: 'steer' } } }, then: { required: ['id', 'instruction'] },
    else: { required: ['id', 'run'], not: { required: ['goal'] } } } },
} satisfies Omit<ToolDef, 'handler'>;

export function createMinecraftTaskAgentTool(worker: MinecraftTaskWorker, options: {
  name?: string;
  currentRun: () => string;
  onSettled?: (id: string, result: MinecraftTaskResult) => void | Promise<void>;
}): ToolDef {
  return {
    ...MINECRAFT_TASK_AGENT_TOOL,
    name: options.name ?? MINECRAFT_TASK_AGENT_TOOL.name,
    readOnlyCall: args => args.action === 'status' || args.action === 'wait',
    handler: async (args, context) => {
      context.signal?.throwIfAborted();
      const action = args.action;
      const active = worker.activeTask();
      const id = typeof args.id === 'string' ? args.id
        : action === 'start' ? (context.callId ?? `w-${Date.now()}`)
        : (action === 'steer' || action === 'status' || action === 'cancel') ? active?.id : undefined;
      const run = typeof args.run === 'string' ? args.run : options.currentRun();
      if (!id || !run || !ACTIONS.includes(String(action))) return { failed: true, text: 'Supply a valid action, task id and body run.' };
      try {
        let snapshot;
        switch (action) {
          case 'start': {
            if (typeof args.goal !== 'string') return { failed: true, text: 'A task goal is required.' };
            const existing = worker.status(id, run);
            snapshot = worker.start(id, run, args.goal, {
              context: typeof args.context === 'string' ? args.context : undefined,
              doneCriteria: typeof args.doneCriteria === 'string' ? args.doneCriteria : undefined,
            });
            if (!existing && options.onSettled) {
              void worker.settled(id, snapshot.run).then(result => options.onSettled!(id, result))
                .catch(error => context.log.warn('Minecraft task result delivery failed', { id, error: String(error) }));
            }
            break;
          }
          case 'steer': {
            if (typeof args.instruction !== 'string') return { failed: true, text: 'A steering instruction is required.' };
            snapshot = worker.steer(id, run, args.instruction);
            break;
          }
          case 'cancel': snapshot = worker.cancel(id, run); break;
          case 'wait': snapshot = await worker.wait(id, run, Number(args.waitMs ?? 30000), context.signal); break;
          case 'reconcile': snapshot = await worker.reconcile(id, run, context.signal); break;
          default: snapshot = worker.status(id, run);
        }
        if (!snapshot) return { failed: true, text: 'Unknown task id in this body run.' };
        return { text: JSON.stringify(snapshot), data: snapshot };
      } catch (error) {
        return { failed: true, text: error instanceof Error ? error.message : String(error) };
      }
    },
  };
}
