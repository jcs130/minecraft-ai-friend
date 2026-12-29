import { validateMinecraftDoneChecks } from './done-checks.ts';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { ToolDef } from './contracts.ts';
import { capModelText } from './context-budget.ts';
import { MinecraftTaskStore, taskDimensionChanged, taskLevel, type StoredGoal } from './task-store.ts';
import {
  awaitTaskRead, baselineCheckNotice, runMinecraftTask, taskVerificationEvidence, workerActionSucceeded,
  type MinecraftTaskBodyPort, type MinecraftTaskDoneCheck, type MinecraftTaskOptions,
  type MinecraftTaskResult, type MinecraftTaskRole, type MinecraftTaskStep,
  type MinecraftTaskVerification,
} from './task-agent.ts';

export type MinecraftTaskActiveSummary = {
  id: string;
  run: string;
  goal: string;
  role?: MinecraftTaskRole;
  stepCount: number;
  lastStep?: string;
};

export type MinecraftTaskTicketSummary = {
  id: string;
  run: string;
  status: MinecraftTaskSnapshot['status'];
  role?: MinecraftTaskRole;
  goal: string;
  stepCount: number;
  resumable: boolean;
  pausedReason?: string;
  updatedAt?: string;
};

export type MinecraftTaskSnapshot = {
  id: string;
  run: string;
  status: 'running' | 'pausing' | 'cancelling' | MinecraftTaskResult['status'];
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

const RESUMABLE_STATUSES = new Set<MinecraftTaskSnapshot['status']>([
  'paused', 'waiting_window', 'interrupted', 'blocked', 'limit', 'timed_out', 'failed',
]);

const VALID_ROLES = new Set<MinecraftTaskRole>(['builder', 'gatherer', 'explorer', 'maintenance', 'general']);

function publicStep({ text: _text, watchdog: _watchdog, ...step }: MinecraftTaskStep): MinecraftTaskStep { return step; }

/** One background goal per body. Native requests and game observations remain separate evidence. */
export class MinecraftTaskWorker {
  private active?: string;
  private activityVersion = 0;
  /** Monotonic within one worker, including steer, pause and failed steps. */
  get activityRevision(): number { return this.activityVersion; }
  private job?: {
    id: string;
    entry: StoredGoal;
    controller: AbortController;
    pauseController: AbortController;
    done: Promise<MinecraftTaskResult>;
    steering: string[];
  };
  private readonly store: MinecraftTaskStore;
  private readonly ownedExecutions = new Set<string>();

  constructor(private readonly body: MinecraftTaskBodyPort, private readonly options: MinecraftTaskOptions & {
    onEvent?: (event: MinecraftTaskEvent) => void;
  }) {
    this.store = new MinecraftTaskStore(body.journal.dataDir, body.journal.scope);
  }

  /** Returns true if a native execution ID belongs to a background worker sub-step. */
  ownsExecution(kind: string, id: string): boolean {
    return this.ownedExecutions.has(`${kind}:${id}`) || this.body.isWorkerExecution?.(kind, id) === true;
  }

  private trackOwnedExecution(kind: string, id: string): void {
    this.ownedExecutions.add(`${kind}:${id}`);
    if (this.ownedExecutions.size > 512) {
      const oldest = this.ownedExecutions.values().next().value;
      if (oldest !== undefined) this.ownedExecutions.delete(oldest);
    }
  }

  start(
    id: string,
    run: string,
    goal: string,
    startOptions?: {
      context?: string;
      doneCriteria?: string;
      role?: MinecraftTaskRole;
      doneChecks?: readonly MinecraftTaskDoneCheck[];
    },
  ): MinecraftTaskSnapshot {
    this.checkId(id);
    if (!goal.trim() || goal.length > 4000) throw new Error('Invalid task goal');
    const context = typeof startOptions?.context === 'string' && startOptions.context.trim()
      ? startOptions.context.trim() : undefined;
    const doneCriteria = typeof startOptions?.doneCriteria === 'string' && startOptions.doneCriteria.trim()
      ? startOptions.doneCriteria.trim() : undefined;
    const role = startOptions?.role && VALID_ROLES.has(startOptions.role) ? startOptions.role : undefined;
    const doneChecks = validateMinecraftDoneChecks(startOptions?.doneChecks);
    if (context && context.length > 1500) throw new Error('Task context exceeds 1500 characters.');
    if (doneCriteria && doneCriteria.length > 400) throw new Error('Task doneCriteria exceeds 400 characters.');
    const existing = this.job?.id === id ? this.job.entry : this.store.read(id);
    if (existing && !this.visible(existing)) throw new Error('Ticket ID is reserved by another or unknown world. Use a new ID.');
    if (existing) {
      if (run !== existing.snapshot.run) throw new TaskReferenceError('Body run does not own this goal');
      if (existing.goal !== goal) throw new Error('Task ID already has a different goal');
      if (JSON.stringify(validateMinecraftDoneChecks(existing.doneChecks)) !== JSON.stringify(doneChecks)
          || existing.doneCriteria !== doneCriteria || existing.role !== role || existing.context !== context)
        throw new Error('Task ID already has different doneChecks, criteria, role or context.');
      return this.snapshot(existing);
    }
    if (run !== this.body.journal.run) throw new TaskReferenceError('Body run changed. Reconcile the original task before starting a new one.');
    if (this.active) throw new TaskAlreadyActiveError(`Another goal is running: ${this.active}`);
    this.checkReady();
    const scope = this.scope();
    const { level } = scope;
    if (level === '') throw new Error('World identity unavailable');
    if (!this.options.cooperative) {
      for (const other of this.store.entries()) {
        // The live execution/barrier checks still protect the whole body.
        if (!this.visible(other, scope) || other.snapshot.result?.status === 'completed') continue;
        if (this.originalSteps(other).some(step => step.requiresBody && (!step.returned || step.execution?.terminal === false))) {
          throw new Error(`Inspect or reconcile outstanding body writes for task ${other.snapshot.id} in run ${other.snapshot.run} before starting another managed goal.`);
        }
      }
    }
    const entry: StoredGoal = {
      level, goal,
      ...(role ? { role } : {}),
      ...(context ? { context } : {}),
      ...(doneCriteria ? { doneCriteria } : {}),
      ...(doneChecks.length ? { doneChecks } : {}),
      snapshot: { id, run, status: 'running', result: null },
      steps: [],
      windowCount: 1,
    };
    return this.launchTicket(entry, false);
  }

  /**
   * Resume a paused, waiting_window, interrupted, or blocked Ticket — including across body reconnects/restarts.
   * Performs crash-safe idempotent reconciliation on any unsettled body writes (marks them unknown, replayed:false;
   * never blindly replays writes).
   */
  resume(id: string, run: string, instruction?: string): MinecraftTaskSnapshot {
    this.checkId(id);
    if (run !== this.body.journal.run) throw new TaskReferenceError('Body run changed. Use the current body run to resume a ticket.');
    if (this.active) throw new TaskAlreadyActiveError(`Another goal is running: ${this.active}`);
    this.checkReady();
    const stored = this.entry(id);
    if (!stored) throw new TaskReferenceError('Unknown ticket ID.');
    const currentSnap = this.snapshot(stored);
    if (currentSnap.status === 'running') return currentSnap;
    if (currentSnap.status === 'completed') throw new Error(`Ticket ${id} is already completed.`);
    if (!RESUMABLE_STATUSES.has(currentSnap.status) && currentSnap.status !== 'cancelled') {
      throw new Error(`Ticket ${id} cannot be resumed from status ${currentSnap.status}.`);
    }
    const cleanInstruction = typeof instruction === 'string' && instruction.trim() ? instruction.trim().slice(0, 600) : undefined;
    // Reconcile original steps without ever replaying unknown body writes.
    const reconciledSteps = this.originalSteps(stored);
    const unresolvedWrites: string[] = [];
    for (const step of reconciledSteps) {
      if (step.requiresBody && (!step.returned || step.execution?.terminal === false)) {
        step.replayed = false;
        unresolvedWrites.push(`${step.tool}(${step.requestId})`);
      }
    }
    if (reconciledSteps.some(step => step.tool === this.body.toolPrefix + '_body' && step.requiresBody
        && (!step.returned || step.execution?.terminal === false)))
      throw new Error('Reconcile the original body request ID before resuming this task.');
    const priorRun = stored.snapshot.run;
    const steering = [...(stored.steering ?? []), ...(cleanInstruction ? [cleanInstruction] : [])].slice(-6);
    const resumeParts: string[] = [];
    if (priorRun !== run) resumeParts.push(`Reconnected on new body run (prior ${priorRun.slice(0, 12)} -> current ${run.slice(0, 12)}).`);
    if (stored.pausedReason) resumeParts.push(`Prior pause reason: ${stored.pausedReason}.`);
    if (unresolvedWrites.length > 0) {
      resumeParts.push(`Unsettled prior body writes marked unknown (replayed:false, DO NOT blindly repeat without observing live state first): ${unresolvedWrites.join(', ')}.`);
    }
    if (cleanInstruction) resumeParts.push(`Coordinator resume instruction: ${cleanInstruction}`);
    const entry: StoredGoal = {
      ...stored,
      level: this.scope().level,
      steps: reconciledSteps,
      steering,
      pausedReason: undefined,
      windowCount: (stored.windowCount ?? 1) + 1,
      snapshot: { id, run, status: 'running', result: null },
    };
    return this.launchTicket(entry, true, resumeParts.join(' ') || 'Ticket resumed from saved checkpoint.');
  }

  private launchTicket(entry: StoredGoal, isResume: boolean, resumeNotice?: string): MinecraftTaskSnapshot {
    const { id, run } = entry.snapshot;
    const controller = new AbortController();
    const pauseController = new AbortController();
    const signal = this.options.signal ? AbortSignal.any([controller.signal, this.options.signal]) : controller.signal;
    const steering: string[] = [...(entry.steering ?? [])];
    const resumedSteering = isResume ? [...steering] : undefined;
    const revision = this.body.currentFacts()?.world?.revision;
    const owner = {};
    const release = this.options.cooperative ? undefined : this.body.reserveTaskBody?.(owner);
    if (release === null) throw new Error('Another controller owns this body');
    try { this.store.save(entry); } catch (error) { release?.(); throw error; }
    this.active = id;
    this.emit(entry, 'accepted', isResume ? `resumed:${entry.windowCount ?? 2}` : 'accepted', {
      status: 'running',
      resumed: isResume,
      goal: entry.goal.slice(0, 200),
      ...(entry.role ? { role: entry.role } : {}),
    });
    const done = Promise.resolve().then(() => runMinecraftTask(this.body, entry.goal, {
      ...this.options,
      ...(entry.role ? { role: entry.role } : {}),
      ...(entry.context ? { context: entry.context } : {}),
      ...(entry.doneCriteria ? { doneCriteria: entry.doneCriteria } : {}),
      ...(entry.doneChecks ? { doneChecks: entry.doneChecks } : {}),
      signal,
      pauseSignal: pauseController.signal,
      readSteering: () => steering,
      ...(isResume ? {
        initialState: {
          before: entry.before,
          steps: entry.steps,
          scratchpad: entry.scratchpad,
          conversation: entry.conversation,
          resumeNotice,
        },
      } : {}),
    }, {
      id, owner, level: entry.level, revision, resumedSteering,
      onBefore: facts => { entry.before = facts; entry.level ??= taskLevel(facts?.world); this.store.save(entry); },
      onStep: (stage, step) => {
        if (step.execution) this.trackOwnedExecution(step.execution.kind, step.execution.id);
        const index = entry.steps.findIndex(old => old.requestId === step.requestId);
        entry.steps[index === -1 ? entry.steps.length : index] = structuredClone(step);
        this.store.save(entry);
        this.emit(entry, 'progress', `${step.requestId}:${stage}`, { stage, step: publicStep(step),
          ...(workerActionSucceeded(step) ? { stepCount: entry.steps.filter(workerActionSucceeded).length } : {}) });
      },
      onState: ({ scratchpad, conversation }) => {
        entry.scratchpad = scratchpad;
        entry.conversation = [...conversation];
        entry.steering = [...steering];
        this.store.save(entry);
      },
    })).catch((error: unknown): MinecraftTaskResult => ({
      id, run, status: 'failed', summary: error instanceof Error ? error.message : String(error), steps: entry.steps,
    })).then(result => this.finish(entry, result)).finally(() => {
      release?.();
      this.active = undefined;
      this.job = undefined;
    });
    this.job = { id, entry, controller, pauseController, done, steering };
    // No live wait is required for the task or checkpoint to settle.
    void done.catch(() => {});
    return this.snapshot(entry);
  }

  /** Fast-Path 软改单：向运行中的 Worker 注入一条补充/改向指令，下一轮决策即刻生效，无需杀单重来。 */
  steer(id: string, run: string, instruction: string): MinecraftTaskSnapshot | null {
    const clean = instruction.trim();
    if (!clean || clean.length > 600) throw new Error('Steering instruction must be 1..600 characters.');
    const snapshot = this.status(id, run);
    if (!snapshot || !this.job || this.job.id !== id || this.job.entry.snapshot.status !== 'running') return snapshot;
    this.job.steering.push(clean);
    if (this.job.steering.length > 6) this.job.steering.shift();
    this.job.entry.steering = [...this.job.steering];
    this.store.save(this.job.entry);
    this.emit(this.job.entry, 'progress', `steer:${this.job.steering.length}`, { status: 'running', steered: clean });
    return this.snapshot(this.job.entry);
  }

  /** 返回当前正在运行的工单标识，供主脑协作抢占判断。 */
  activeTask(): { id: string; run: string } | null {
    if (!this.job || this.job.entry.snapshot.status !== 'running' || !this.visible(this.job.entry)) return null;
    return { id: this.job.id, run: this.job.entry.snapshot.run };
  }

  /** 返回当前正在运行的后台工单摘要，用于现场快照与语音解说反馈，避免主脑/解说误判“发呆”。 */
  activeSummary(): MinecraftTaskActiveSummary | null {
    if (!this.job || this.job.entry.snapshot.status !== 'running' || !this.visible(this.job.entry)) return null;
    const entry = this.job.entry;
    let latest: MinecraftTaskStep | undefined;
    let stepCount = 0;
    for (const step of entry.steps) {
      if (workerActionSucceeded(step)) stepCount++;
      if (step.requiresBody !== false && !step.tool.endsWith('_queue') && step.execution?.kind !== 'observation') latest = step;
    }
    const lastStep = latest
      ? `${latest.tool}${latest.failed ? '(失败)' : latest.execution?.phase ? `(${latest.execution.phase})` : latest.returned ? '(ok)' : '(进行中)'}`
      : undefined;
    return {
      id: this.job.id,
      run: entry.snapshot.run,
      goal: entry.goal.replace(/\s+/g, ' ').trim(),
      ...(entry.role ? { role: entry.role } : {}),
      stepCount,
      ...(lastStep ? { lastStep } : {}),
    };
  }

  /** 列出当前与最近可恢复/已落盘的 Ticket 摘要（按更新时间倒序，最多返回 limit 条）。 */
  listTickets(limit = 8): MinecraftTaskTicketSummary[] {
    const all: StoredGoal[] = [];
    const seen = new Set<string>();
    const scope = this.scope();
    if (this.job && this.visible(this.job.entry, scope)) {
      all.push(this.job.entry);
      seen.add(this.job.id);
    }
    for (const entry of this.store.entries()) {
      if (!seen.has(entry.snapshot.id) && this.visible(entry, scope)) {
        seen.add(entry.snapshot.id);
        all.push(entry);
      }
    }
    // Older checkpoints need not carry timestamps. A NaN comparator would
    // preserve file-name order and hide recent work behind the result limit.
    const updated = (entry: StoredGoal) => {
      const time = Date.parse(entry.updatedAt ?? '');
      return Number.isFinite(time) ? time : Number.MIN_SAFE_INTEGER;
    };
    all.sort((a,b) => Number(b.snapshot.id === this.active) - Number(a.snapshot.id === this.active)
      || updated(b) - updated(a));
    return all.slice(0, limit).map(entry => {
      const snap = this.snapshot(entry);
      return {
        id: snap.id,
        run: snap.run,
        status: snap.status,
        ...(entry.role ? { role: entry.role } : {}),
        goal: entry.goal.replace(/\s+/g, ' ').trim().slice(0, 140),
        stepCount: entry.steps.filter(workerActionSucceeded).length,
        resumable: RESUMABLE_STATUSES.has(snap.status),
        ...(entry.pausedReason ? { pausedReason: entry.pausedReason } : {}),
        ...(entry.updatedAt ? { updatedAt: entry.updatedAt } : {}),
      };
    });
  }

  /** 软暂停正在运行的 Ticket（保留完整断点、多轮记忆与步账，前台结束后可随时 resume）。 */
  pause(reason = '前台临时接管身体控制，后台 Ticket 已安全暂停等待续做'): boolean {
    const active = this.activeTask();
    if (!active || !this.job) return false;
    const { entry, pauseController } = this.job;
    entry.pausedReason = reason;
    entry.snapshot.status = 'pausing';
    try { this.store.save(entry); } finally { pauseController.abort(new Error(reason)); }
    this.emit(entry, 'progress', 'paused', { status: 'pausing', reason });
    return true;
  }

  /** 主脑显式急停或 queue:"now" 抢占身体时协作让位：默认软暂停（可续做），显式急停时取消。 */
  yieldToForeground(reason = '主脑前台接管身体控制，后台 Worker 协作让位', mode: 'pause' | 'cancel' = 'pause'): boolean {
    if (mode === 'pause') return this.pause(reason);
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

  /** Read any persisted Ticket snapshot by ID regardless of prior body run (used for cross-restart status/resume). */
  inspectTicket(id: string): MinecraftTaskSnapshot | null {
    this.checkId(id);
    const entry = this.entry(id);
    return entry ? this.snapshot(entry) : null;
  }

  async settled(id: string, run: string): Promise<MinecraftTaskResult> {
    const snapshot = this.status(id, run);
    if (snapshot?.result) return snapshot.result;
    if (!snapshot || this.job?.id !== id) throw new Error('Unknown goal task ID');
    const job = this.job;
    const result = await job.done;
    return this.visible(job.entry) ? structuredClone(result)
      : { id, run, status: 'interrupted', summary: 'World changed. Inspect in the original world.', steps: [] };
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
    if (this.job?.id === id && this.job.entry.snapshot.run === run && (this.job.entry.snapshot.status === 'running' || this.job.entry.snapshot.status === 'pausing')) {
      const { entry, controller } = this.job;
      entry.snapshot.status = 'cancelling';
      try { this.store.save(entry); } finally { controller.abort(new Error('Goal cancelled by caller')); }
      this.emit(entry, 'progress', 'cancelling', { status: 'cancelling' });
      return snapshot ? this.snapshot(entry) : { id, run, status: 'cancelling', result: null };
    }
    return snapshot;
  }

  /** Recheck the original goal from fresh state and original receipt IDs. Never re-dispatch any step. */
  async reconcile(id: string, run: string, callerSignal?: AbortSignal): Promise<MinecraftTaskSnapshot | null> {
    const entry = this.forRun(id, run);
    if (!entry) return null;
    const snapshot = this.snapshot(entry);
    if (snapshot.status === 'completed' || !snapshot.result) return snapshot;
    if (this.active) throw new TaskAlreadyActiveError(`Another goal is running: ${this.active}`);
    this.checkReady();
    const state = this.body.executionState();
    const revision = this.body.currentFacts()?.world?.revision;
    if (state.pendingCalls || state.pendingTactics || this.body.pendingBarrier())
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
        const live = step.tool === this.body.toolPrefix + '_body'
          ? await this.body.pollTaskTerminal?.(step.execution.kind, step.execution.id, signal) : null;
        const terminal = live ?? await this.body.readTaskTerminal?.(run, step.execution.kind, step.execution.id, signal);
        if (terminal) {
          if (!terminal.terminal || terminal.kind !== step.execution.kind || terminal.id !== step.execution.id)
            throw new TaskReferenceError('Unconfirmed or mismatched terminal. Reconcile the original execution ID.');
          const { kind, id, phase } = terminal;
          step.execution = { kind, id, phase, terminal: true };
          if (live) { step.returned = true; step.failed = phase !== 'completed'; }
          step.text = capModelText(JSON.stringify(terminal), 3200);
        }
      }
      const outstanding = this.body.executionState();
      if (outstanding.activeCount || outstanding.detachedCount || outstanding.pendingCalls || outstanding.pendingTactics
          || steps.some(step => step.tool === this.body.toolPrefix + '_body' && step.requiresBody && (!step.returned || step.execution?.terminal === false)))
        throw new Error('Wait for outstanding native work before reconciling this goal.');
      let verified: MinecraftTaskVerification = false;
      if (entry.before && this.options.verify) {
        await awaitTaskRead(this.body.refreshFacts(signal), signal);
        signal.throwIfAborted();
        if (!this.visible(entry) || revision !== this.body.currentFacts()?.world?.revision) return null;
        verified = await awaitTaskRead(Promise.resolve(this.options.verify({
          goal: entry.goal,
          trigger: 'reconcile',
          ...(entry.doneChecks ? { doneChecks: entry.doneChecks } : {}),
          before: entry.before,
          after: this.body.currentFacts(),
          steps,
        }, signal)), signal);
      }
      signal.throwIfAborted();
      if (!this.visible(entry) || revision !== this.body.currentFacts()?.world?.revision) return null;
      const latest = this.body.executionState();
      if (latest.run !== state.run || latest.generation !== state.generation || this.body.status().connection?.ready !== true)
        throw new Error('Body changed while reconciling the goal');
      const evidence = taskVerificationEvidence(verified, state);
      if (evidence) {
        const notice = baselineCheckNotice(evidence);
        this.finish(entry, { id, run, status: notice && steps.length ? 'reported' : 'completed',
          summary: notice ?? 'The original goal was verified from fresh game evidence.', steps, evidence });
      }
      else if (JSON.stringify(steps) !== JSON.stringify(entry.steps)) this.finish(entry, { ...snapshot.result, steps });
      return this.snapshot(entry);
    } finally { this.active = undefined; release?.(); }
  }

  async close(): Promise<void> {
    const job = this.job;
    if (!job) return;
    // Pause cleanly on graceful host shutdown so the ticket stays resumable across restarts.
    if (!this.pause('Host shutting down; ticket checkpoint preserved for resume.')) job.controller.abort();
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

  private scope() {
    try {
      const live = this.body.currentFacts();
      return { level: taskLevel(live?.world), live };
    } catch { return { level: '', live: undefined }; }
  }

  private visible(entry: StoredGoal, { level, live } = this.scope()): boolean {
    if (level === '' || (entry.level ?? taskLevel(entry.before?.world)) !== level) return false;
    if (live) return !taskDimensionChanged(entry.before, live);
    // A legacy port may have no initial sample. Expose only its current local
    // ticket, never a historical one or a disconnected BodyAdapter's ticket.
    return level === undefined && !entry.before && this.active === entry.snapshot.id
      && entry.snapshot.run === this.body.journal.run
      && !this.body.tools().some(t => t.name === this.body.toolPrefix + '_body');
  }

  private entry(id: string) {
    const entry = this.job?.id === id ? this.job.entry : this.store.read(id);
    return entry && this.visible(entry) ? entry : undefined;
  }

  private forRun(id: string, run: string) {
    this.checkId(id);
    const entry = this.entry(id);
    if (entry ? entry.snapshot.run !== run : run !== this.body.journal.run) throw new TaskReferenceError('Body run does not own this goal');
    return entry;
  }

  private snapshot(entry: StoredGoal): MinecraftTaskSnapshot {
    if (entry.snapshot.result || this.job?.id === entry.snapshot.id) return structuredClone(entry.snapshot);
    const { id, run } = entry.snapshot;
    const status = 'interrupted';
    return { id, run, status, result: { id, run, status,
      summary: 'The task process was interrupted. Use action:"resume" to continue from checkpoint or reconcile with fresh game evidence.',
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
      const original = outcome.execution;
      const execution = original && (this.body.task(original.kind, original.id) ?? original);
      if (execution && original && (execution.id !== original.id || execution.kind !== original.kind
          || step.execution && (step.execution.id !== execution.id || step.execution.kind !== execution.kind)))
        throw new TaskReferenceError('Mismatched execution. Reconcile the original request ID.');
      return { ...step, returned: true, failed: outcome.failed === true,
        text: capModelText(execution?.terminal ? JSON.stringify(execution) : outcome.text, 3200),
        ...(execution ? { execution: { kind: execution.kind, id: execution.id, phase: execution.phase, terminal: execution.terminal } } : {}) };
    });
  }

  private finish(entry: StoredGoal, result: MinecraftTaskResult): MinecraftTaskResult {
    const published = { ...result, steps: result.steps.map(publicStep) };
    const next: StoredGoal = { ...entry, steps: [...result.steps], snapshot: { ...entry.snapshot, status: result.status, result: published } };
    this.store.save(next);
    Object.assign(entry, next);
    this.emit(entry, 'terminal', `${entry.windowCount ?? 1}:${result.evidence?.bodyRun ?? result.status}`, { status: result.status, result: published });
    return published;
  }

  private emit(entry: StoredGoal, phase: 'accepted' | 'progress' | 'terminal', occurrence: string, meta: Record<string, unknown>) {
    this.activityVersion++;
    if (!this.options.onEvent || !this.visible(entry)) return;
    const { id: taskId, run: bodyRun } = entry.snapshot;
    const type = `minecraft.task_agent.${phase}` as const;
    const id = createHash('sha256').update(JSON.stringify([bodyRun, taskId, phase, occurrence])).digest('hex');
    try { this.options.onEvent({ type, taskId, bodyRun, id, ts: new Date().toISOString(), text: JSON.stringify(meta), meta }); }
    catch { /* The checkpoint remains available to wait/status even if the host subscriber fails. */ }
  }
}

class TaskAlreadyActiveError extends Error {}
class TaskReferenceError extends Error {}

const ACTIONS = ['start', 'resume', 'steer', 'status', 'list', 'cancel', 'wait', 'reconcile'];

export const MINECRAFT_TASK_AGENT_TOOL = {
  name: 'mc_task_agent',
  description: 'Delegate one focused goal. Use ticket id, never a body action number. Omit run on resume. For receipts use the original run. waitMs: integer 0..30000. Unknown ticket? list once. Start returns immediately. Supply goal, role, concise context (coords, blueprint key/anchor, materials), doneCriteria and optional doneChecks. Substeps stay silent until milestone/pause/completion. Resume a paused ticket from its checkpoint using the current run, even after restart. Use steer for changes, status/cancel/reconcile as needed.',
  tags: ['act'],
  parameters: { type: 'object', additionalProperties: false, required: ['action'], properties: {
    action: { type: 'string', enum: ACTIONS },
    id: { type: 'string', minLength: 1, maxLength: 120 },
    run: { type: 'string', minLength: 1, maxLength: 256 },
    role: { type: 'string', enum: ['builder', 'gatherer', 'explorer', 'maintenance', 'general'], description: 'Focused worker role for action:"start" (scopes mounted tool subset).' },
    goal: { type: 'string', minLength: 1, maxLength: 4000 },
    context: { type: 'string', minLength: 1, maxLength: 1500, description: 'Minimal focused handoff context for action:"start" (key coords, blueprint key/anchor, material substitutions, constraints).' },
    doneCriteria: { type: 'string', minLength: 1, maxLength: 400, description: 'Verifiable completion condition for action:"start".' },
    doneChecks: {
      type: 'array', maxItems: 8,
      description: 'Optional machine-verifiable completion checks (inventory_at_least, blueprint_complete, blueprint_progress, reach_position).',
      items: {
        type: 'object',
        required: ['kind'], additionalProperties: false,
        properties: {
          kind: { type: 'string', enum: ['inventory_at_least', 'blueprint_complete', 'blueprint_progress', 'reach_position'] },
          item: { type: 'string' },
          count: { type: 'integer', minimum: 1 },
          key: { type: 'string' },
          minCursor: { type: 'integer', minimum: 1 },
          at: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 },
          radius: { type: 'number', exclusiveMinimum: 0 },
        },
      },
    },
    instruction: { type: 'string', minLength: 1, maxLength: 600, description: 'Mid-task steering or resume instruction (for action:"steer" or optional on "resume").' },
    waitMs: { type: 'integer', minimum: 0, maximum: 30000 },
  }, if: { properties: { action: { const: 'start' } } }, then: { required: ['goal'] },
  else: { if: { properties: { action: { const: 'steer' } } }, then: { required: ['id', 'instruction'] },
    else: { if: { properties: { action: { enum: ['list', 'resume'] } } }, then: { not: { required: ['goal'] } },
      else: { required: ['id', 'run'], not: { required: ['goal'] } } } } },
} satisfies Omit<ToolDef, 'handler'>;

export function createMinecraftTaskAgentTool(worker: MinecraftTaskWorker, options: {
  name?: string;
  currentRun: () => string;
  onSettled?: (id: string, result: MinecraftTaskResult) => void | Promise<void>;
}): ToolDef {
  let subscribed: {id:string;run:string;role:string} | undefined;
  let prior: {revision:number;at:number} | undefined;
  let owner: { id: string; run: string; role: string;
    last?: { digest: string; revision: number; at: number; turn?: string } } | undefined;
  const resumeHint = 'Resume by ticket id. Omit run or use the top-level list run. A stored ticket run identifies the prior attempt.';
  const missingTicket = (staleResume=false) => ({
    failed: true as const,
    text: staleResume ? 'Body run changed. Nothing resumed. ' + resumeHint
      : 'No matching worker ticket in this run. Use action:"list" once. Do not guess or replay. ' + resumeHint,
    data: {status:'precondition',executed:false,code:'worker_ticket_unavailable',
      next_safe_read:{tool:options.name ?? MINECRAFT_TASK_AGENT_TOOL.name,arguments:{action:'list'}}},
    feedback: {outcomeKind:'fail_precondition' as const,code:'worker_ticket_unavailable',terminalNoRetry:true as const},
  });
  const invalidHandle = () => ({
    failed: true as const, text: 'Supply a valid action, worker ticket id (string, 1..120) and body run (string, 1..256). Use action:"list" once for handles.',
    data: {status:'invalid_arguments',executed:false,code:'arguments.worker_handle'},
    feedback: {outcomeKind:'fail_schema' as const,code:'arguments.worker_handle'},
  });
  return {
    ...MINECRAFT_TASK_AGENT_TOOL,
    name: options.name ?? MINECRAFT_TASK_AGENT_TOOL.name,
    ...(options.onSettled ? {
      description: MINECRAFT_TASK_AGENT_TOOL.description + ' Your running ticket reports completion automatically. Wait returns immediately. Do not poll.',
    } : {}),
    readOnlyCall: args => args.action === 'status' || args.action === 'wait' || args.action === 'list',
    handler: async (args, context) => {
      context.signal?.throwIfAborted();
      const action = args.action;
      // Only absent handles may use implicit defaults. In particular a malformed
      // cancel or resume must never select another active/saved task.
      if (typeof action !== 'string' || !ACTIONS.includes(action)
        || (args.id !== undefined && (typeof args.id !== 'string' || !args.id.trim() || args.id.length > 120))
        || (args.run !== undefined && (typeof args.run !== 'string' || !args.run.trim() || args.run.length > 256)))
        return invalidHandle();
      if (action === 'list') {
        const run = options.currentRun(), tickets = worker.listTickets(8);
        const data = { run, ...(tickets.some(t => t.resumable && t.run !== run) ? { resumeHint } : {}), tickets };
        return { text: JSON.stringify(data), data };
      }
      const run = typeof args.run === 'string' ? args.run : options.currentRun();
      // Do not silently reinterpret an explicit stale run as permission to
      // start work in another session. The worker rechecks scope on resume.
      if (action === 'resume' && args.run !== undefined && run !== options.currentRun()) return missingTicket(true);
      if (action === 'wait' && args.waitMs !== undefined
          && (typeof args.waitMs !== 'number' || !Number.isInteger(args.waitMs) || args.waitMs < 0 || args.waitMs > 30000)) {
        return {failed:true,text:'waitMs must be an integer from 0 to 30000. Await the receipt without polling.',
          data:{status:'invalid_arguments',code:'arguments.worker_wait',executed:false},
          feedback:{outcomeKind:'fail_schema' as const,code:'arguments.worker_wait'}};
      }
      const active = worker.activeTask();
      const latestResumable = action === 'resume' && typeof args.id !== 'string'
        ? worker.listTickets(8).find(t => t.resumable)?.id
        : undefined;
      const id = typeof args.id === 'string' ? args.id
        : action === 'start' ? (context.callId ?? `w-${Date.now()}`)
        : action === 'resume' ? latestResumable
        : (action === 'steer' || action === 'status' || action === 'cancel') ? active?.id : undefined;
      if (!run || (!id && (action === 'wait' || action === 'reconcile'))) return invalidHandle();
      if (!id) return missingTicket();
      try {
        const subscribe = (attemptRun: string) => {
          const attempt = { id, run: attemptRun, role: context.role };
          subscribed = attempt;
          owner = attempt;
          prior = undefined;
          void worker.settled(id, attemptRun)
            .finally(() => {
              // The same id can be resumed again before this callback runs.
              if (subscribed === attempt) { subscribed = undefined; prior = undefined; }
            })
            .then(result => options.onSettled!(id, result))
            .catch(error => context.log.warn('Minecraft task result delivery failed', { id, error: String(error) }));
        };
        // A subscriber already has a delivery path. Never occupy its foreground turn waiting for
        // that same attempt. Other roles, runs and SDK consumers retain the bounded wait contract.
        const ownSubscription = options.onSettled && subscribed?.id === id && subscribed.run === run
          && subscribed.role === context.role && active?.id === id && active.run === run;
        let snapshot;
        switch (action) {
          case 'start': {
            if (typeof args.goal !== 'string') return { failed: true, text: 'A task goal is required.' };
            const existing = worker.status(id, run);
            snapshot = worker.start(id, run, args.goal, {
              context: typeof args.context === 'string' ? args.context : undefined,
              doneCriteria: typeof args.doneCriteria === 'string' ? args.doneCriteria : undefined,
              role: typeof args.role === 'string' && VALID_ROLES.has(args.role as MinecraftTaskRole) ? args.role as MinecraftTaskRole : undefined,
              doneChecks: validateMinecraftDoneChecks(args.doneChecks),
            });
            if (!existing && options.onSettled) subscribe(snapshot.run);
            break;
          }
          case 'resume': {
            snapshot = worker.resume(id, run, typeof args.instruction === 'string' ? args.instruction : undefined);
            if (snapshot.status === 'running' && options.onSettled) subscribe(snapshot.run);
            break;
          }
          case 'steer': {
            if (typeof args.instruction !== 'string') return { failed: true, text: 'A steering instruction is required.' };
            snapshot = worker.steer(id, run, args.instruction);
            break;
          }
          case 'cancel': snapshot = worker.cancel(id, run); break;
          case 'wait':
            snapshot = ownSubscription ? worker.status(id, run)
              : await worker.wait(id, run, Number(args.waitMs ?? 30000), context.signal);
            break;
          case 'reconcile': snapshot = await worker.reconcile(id, run, context.signal); break;
          default: snapshot = worker.status(id, run) ?? (args.run === undefined ? worker.inspectTicket(id) : null);
        }
        if (!snapshot) return missingTicket();
        if (snapshot.status === 'running' && ownSubscription && (action === 'status' || action === 'wait')) {
          // Only a second identical read on the same subscribed attempt is
          // redundant. A new step (including a failed one) reopens the read.
          const now=Date.now(), version=worker.activityRevision;
          const repeated=prior && prior.revision===version && prior.at<=now && now-prior.at<5000;
          if (!repeated) prior={revision:version,at:now};
          const text = action === 'wait'
            ? JSON.stringify({ ...snapshot, delivery: 'Completion will be reported. Handle new input or end the turn. Do not poll.' })
            : JSON.stringify(snapshot);
          if (repeated) return {text,data:snapshot,
            feedback:{outcomeKind:'ok_reused' as const,code:'worker_status_unchanged',redundantPoll:true as const,
              terminalNoRetry:true as const}};
          return {text,data:snapshot};
        }
        const text = JSON.stringify(snapshot);
        // Only compact a second identical terminal read by the subscriber who
        // started this attempt. A wait is always a full read. No result,
        // request ids or evidence are discarded from the structured reply.
        if ((action === 'status' || action === 'wait') && owner
            && owner.id === id && owner.role === context.role && owner.run === snapshot.run
            && owner.run === run && run === options.currentRun()) {
          if (!snapshot.result || text.length <= 1024) {
            owner.last = undefined;
            return { text, data: snapshot };
          }
          const now = Date.now();
          const digest = createHash('sha256').update(text).digest('hex');
          const last = owner.last;
          if (action === 'status' && last && last.turn === context.turnId && last.digest === digest && last.revision === worker.activityRevision
              && last.at <= now && now - last.at < 10_000) {
            const { summary, steps } = snapshot.result;
            return { text: JSON.stringify({ id, run, status: snapshot.status, unchanged: true,
              summary: capModelText(summary, 360, 'use wait for original'), stepCount: steps.length,
              lastRequestId: steps.at(-1)?.requestId, delivery: 'Same result. Do not poll. Use wait once for full details.' }),
              data: snapshot };
          }
          // Do not extend the window when the caller keeps polling.
          owner.last = { digest, revision: worker.activityRevision, at: now, turn: context.turnId };
        }
        return { text, data: snapshot };
      } catch (error) {
        if(error instanceof TaskReferenceError)return missingTicket();
        if(error instanceof TaskAlreadyActiveError)return {
          failed:true as const,text:error.message,
          feedback:{outcomeKind:'fail_busy' as const,code:'worker_busy',terminalNoRetry:true as const}
        };
        return { failed: true, text: error instanceof Error ? error.message : String(error) };
      }
    },
  };
}
