import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { ToolDef } from './contracts.ts';
import { capModelText } from './context-budget.ts';
import { MinecraftTaskStore, type StoredGoal } from './task-store.ts';
import { awaitTaskRead, runMinecraftTask, taskVerificationEvidence, type MinecraftTaskBodyPort, type MinecraftTaskOptions,
  type MinecraftTaskStep, type MinecraftTaskResult, type MinecraftTaskVerification } from './task-agent.ts';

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
  private job?: { id: string; entry: StoredGoal; controller: AbortController; done: Promise<MinecraftTaskResult> };
  private readonly store: MinecraftTaskStore;

  constructor(private readonly body: MinecraftTaskBodyPort, private readonly options: MinecraftTaskOptions & {
    onEvent?: (event: MinecraftTaskEvent) => void;
  }) {
    this.store = new MinecraftTaskStore(body.journal.dataDir, body.journal.scope);
  }

  start(id: string, run: string, goal: string): MinecraftTaskSnapshot {
    this.checkId(id);
    if (!goal.trim() || goal.length > 4000) throw new Error('Invalid task goal');
    const existing = this.entry(id);
    if (existing) {
      if (run !== existing.snapshot.run) throw new Error('Body run does not own this goal');
      if (existing.goal !== goal) throw new Error('Task ID already has a different goal');
      return this.snapshot(existing);
    }
    if (run !== this.body.journal.run) throw new Error('Body run changed. Reconcile the original task before starting a new one.');
    if (this.active) throw new Error(`Another goal is running: ${this.active}`);
    this.checkReady();
    for (const other of this.store.entries()) {
      if (other.snapshot.result?.status === 'completed') continue;
      if (this.originalSteps(other).some(step => step.requiresBody && (!step.returned || step.execution?.terminal === false))) {
        throw new Error(`Inspect or reconcile outstanding body writes for task ${other.snapshot.id} in run ${other.snapshot.run} before starting another managed goal.`);
      }
    }
    const controller = new AbortController();
    const signal = this.options.signal ? AbortSignal.any([controller.signal, this.options.signal]) : controller.signal;
    const entry: StoredGoal = { goal, snapshot: { id, run, status: 'running', result: null }, steps: [] };
    const owner = {};
    const release = this.body.reserveTaskBody?.(owner);
    if (release === null) throw new Error('Another controller owns this body');
    try { this.store.save(entry); } catch (error) { release?.(); throw error; }
    this.active = id;
    this.emit(entry, 'accepted', 'accepted', { status: 'running' });
    const done = Promise.resolve().then(() => runMinecraftTask(this.body, goal, { ...this.options, signal }, {
      id, owner,
      onBefore: facts => { entry.before = facts; this.store.save(entry); },
      onStep: (stage, step) => {
        const index = entry.steps.findIndex(old => old.requestId === step.requestId);
        entry.steps[index === -1 ? entry.steps.length : index] = structuredClone(step);
        this.store.save(entry);
        this.emit(entry, 'progress', `${step.requestId}:${stage}`, { stage, step: publicStep(step) });
      },
    })).catch((error: unknown): MinecraftTaskResult => ({
      id, run, status: 'failed', summary: error instanceof Error ? error.message : String(error), steps: entry.steps,
    })).then(result => this.finish(entry, result)).finally(() => {
      release?.();
      this.active = undefined;
      this.job = undefined;
    });
    this.job = { id, entry, controller, done };
    // No live wait is required for the task or checkpoint to settle.
    void done.catch(() => {});
    return this.snapshot(entry);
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

const ACTIONS = ['start', 'status', 'cancel', 'wait', 'reconcile'];

export const MINECRAFT_TASK_AGENT_TOOL = {
  name: 'mc_task_agent',
  description: 'Delegate an open-ended Minecraft goal. Start returns immediately. Use wait for a terminal snapshot, status for a quick read, cancel to stop goal decisions, and reconcile to verify an interrupted goal from fresh game facts without replaying tools. Use mc_events for game and goal progress. For known actions use the existing action queue.',
  tags: ['act'],
  parameters: { type: 'object', additionalProperties: false, required: ['action'], properties: {
    action: { type: 'string', enum: ACTIONS },
    id: { type: 'string', minLength: 1, maxLength: 120 },
    run: { type: 'string', minLength: 1, maxLength: 256 },
    goal: { type: 'string', minLength: 1, maxLength: 4000 },
    waitMs: { type: 'integer', minimum: 0, maximum: 30000 },
  }, if: { properties: { action: { const: 'start' } } }, then: { required: ['goal'] },
  else: { required: ['id', 'run'], not: { required: ['goal'] } } },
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
      const id = typeof args.id === 'string' ? args.id : action === 'start' ? context.callId : undefined;
      const run = typeof args.run === 'string' ? args.run : action === 'start' ? options.currentRun() : undefined;
      if (!id || !run || !ACTIONS.includes(String(action))) return { failed: true, text: 'Supply a valid action, task id and body run.' };
      try {
        let snapshot;
        switch (action) {
          case 'start': {
            if (typeof args.goal !== 'string') return { failed: true, text: 'A task goal is required.' };
            const existing = worker.status(id, run);
            snapshot = worker.start(id, run, args.goal);
            if (!existing && options.onSettled) {
              void worker.settled(id, snapshot.run).then(result => options.onSettled!(id, result))
                .catch(error => context.log.warn('Minecraft task result delivery failed', { id, error: String(error) }));
            }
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
