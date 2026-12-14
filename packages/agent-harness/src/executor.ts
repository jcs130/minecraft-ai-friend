import { newRequestId } from './body/base.ts';
import type { IntentManager } from './intents.ts';
import { URGENT } from './intents.ts';
import type { BodyOutcome, BodyPort, Planner, PlanContext } from './planner.ts';
import type { Intent, PendingBodyAction } from './types.ts';

export interface ExecutorOptions {
  stopTool?: string;
  /** Dispatch and asynchronous receipt share this per-step budget. */
  stepTimeoutMs?: number;
  stopTimeoutMs?: number;
  log?: (message: string, data?: Record<string, unknown>) => void;
}

interface Running {
  intentId: string;
  controller: AbortController;
  body: BodyPort;
  stopping?: Promise<void>;
}
type Interrupt = 'queued' | 'paused' | 'cancelled' | 'failed';
const executionKey = (kind: string | undefined, id: string) => `${kind ?? 'task'}:${id}`;

function uncertain(out: BodyOutcome): boolean {
  return !!out.uncertain || out.status === 'unknown' || out.execution?.phase === 'unknown';
}

function completed(out: BodyOutcome): boolean {
  return !uncertain(out) && !out.failed && (!out.status || out.status === 'completed')
    && (!out.execution || (out.execution.terminal && out.execution.phase === 'completed'));
}

/** Also bounds transports which ignore AbortSignal. A timeout says nothing about delivery. */
async function bounded<T>(ms: number, parent: AbortSignal | undefined, call: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal;
  signal.throwIfAborted();
  const timer = setTimeout(() => controller.abort(new Error('body request timed out')), ms);
  let abort!: () => void;
  const interrupted = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
  });
  try { return await Promise.race([call(signal), interrupted]); }
  finally { clearTimeout(timer); signal.removeEventListener('abort', abort); }
}

/** Only one action can own the body. An unresolved receipt keeps the lane reserved across restarts. */
export class IntentExecutor {
  private body: BodyPort | null = null;
  private running: Running | null = null;
  private paused = false;
  private pumping = false;
  private readonly seenTerminal = new Map<string, string>();
  private readonly outstandingStops = new Set<string>();
  private waiter?: { id: string; resolve: (phase: string) => void };

  constructor(private readonly intents: IntentManager, private readonly planner: Planner,
    private readonly context: PlanContext, private readonly options: ExecutorOptions = {}) {}

  bindBody(body: BodyPort | null): void {
    if (this.body === body) return;
    if (this.running) throw new Error('Pause the running intent before switching bodies');
    this.seenTerminal.clear();
    this.body = body;
    this.pump();
  }
  hasBody(): boolean { return this.body !== null; }
  isPaused(): boolean { return this.paused || this.intents.blocked(); }
  async setPaused(paused: boolean): Promise<void> {
    this.paused = paused;
    if (paused) await this.interrupt('queued', 'harness paused');
    else this.pump();
  }

  observeExecution(exec: { kind?: string; id: string; phase: string; terminal: boolean } | undefined): void {
    if (!exec?.terminal || (!this.running && !this.intents.blocked())) return;
    const key = executionKey(exec.kind, exec.id);
    this.seenTerminal.set(key, exec.phase);
    if (this.seenTerminal.size > 200) this.seenTerminal.delete(this.seenTerminal.keys().next().value!);
    if (this.waiter?.id === key) this.waiter.resolve(exec.phase);
  }

  /** Stop and abort are separate. A local abort does not prove that the body stopped. */
  async interrupt(to: Interrupt, reason: string, intentId?: string): Promise<void> {
    const run = this.running;
    if (!run || (intentId && run.intentId !== intentId)) return;
    if (run.stopping) return run.stopping;
    const intent = this.intents.ref(run.intentId);
    if (intent?.state !== 'active') return;
    run.stopping = Promise.resolve().then(async () => {
      const pending = intent.pending;
      if (!pending) { this.intents.transition(intent.id, to, { reason }); return; }
      const tool = this.options.stopTool ?? 'mc_stop';
      let stop: BodyOutcome | undefined;
      let detail: string;
      try {
        if (!tool || run.body.scope?.() !== pending.scope) throw new Error('no matching stop tool or body');
        stop = await bounded(this.options.stopTimeoutMs ?? 10_000, undefined, async s => {
          this.outstandingStops.add(intent.id);
          try { return await run.body.call(tool, {}, s); }
          finally { this.outstandingStops.delete(intent.id); }
        });
        detail = stop.text;
      } catch (error) { detail = String(error); }
      if (!stop || !completed(stop) || pending.phase === 'dispatching') {
        const why = pending.phase === 'dispatching' ? 'dispatch still unconfirmed' : 'stop unconfirmed';
        this.hold(intent.id, { ...pending, stopRequestId: stop?.requestId, stopExecutionId: stop?.executionId },
          `${reason}; ${why}: ${detail.slice(0, 140)}`);
        return;
      }
      // The action might have finished just before stop. Do not reissue the finished step on preemption.
      const phase = pending.executionId && this.seenTerminal.get(executionKey(pending.executionKind, pending.executionId));
      if (phase === 'completed') { this.settle(intent, phase); return; }
      if (phase === 'unknown') { this.hold(intent.id, pending, 'action result unknown after stop'); return; }
      this.intents.transition(intent.id, to, { reason, pending: null });
    }).finally(() => this.release(run));
    run.controller.abort(new Error(reason));
    return run.stopping;
  }

  private hold(id: string, pending: PendingBodyAction, reason: string): void {
    this.options.log?.('body receipt unresolved', { intentId: id, requestId: pending.requestId });
    this.intents.transition(id, 'paused', { pending: { ...pending, phase: 'unknown' }, reason: reason.slice(0, 300) });
  }

  /** Explicit resume of an uncertain action only looks it up. No action is dispatched by this method. */
  async reconcile(id: string): Promise<Intent> {
    const intent = this.intents.get(id);
    const pending = intent?.pending;
    if (this.outstandingStops.has(id)) throw new Error('Stop unresolved; wait for the in-flight stop before reconciliation');
    const body = this.body;
    if (!intent || intent.state !== 'paused' || !pending?.requestId || !body || body.scope?.() !== pending.scope)
      throw new Error('Original body and request ID required for reconciliation');
    const key = executionKey(pending.executionKind, pending.executionId ?? pending.requestId);
    let phase = this.seenTerminal.get(key);
    if (body.result) {
      const out = await bounded(this.options.stopTimeoutMs ?? 10_000, undefined, s => body.result!(pending.requestId, s));
      if (body !== this.body || body.scope?.() !== pending.scope || out.requestId !== pending.requestId ||
          (pending.executionId && out.executionId && (pending.executionId !== out.executionId ||
            (pending.executionKind && pending.executionKind !== out.execution?.kind))))
        throw new Error('Body receipt mismatch; original action still unresolved');
      if (!uncertain(out) && out.execution?.terminal) phase = out.execution.phase;
      else phase = this.seenTerminal.get(key);
    }
    if (!phase || phase === 'unknown' || phase === 'accepted')
      throw new Error(`Body request ${pending.requestId} unresolved; do not retry the action`);
    if (this.intents.ref(id)?.pending?.requestId !== pending.requestId) return this.intents.get(id)!;
    const settled = this.settle(intent, phase);
    this.pump();
    return settled;
  }

  private settle(intent: Intent, phase: string): Intent {
    if (phase !== 'completed') return this.intents.transition(intent.id, 'failed', { pending: null, reason: `original action ended ${phase}` });
    const stepIndex = intent.stepIndex + 1;
    const done = stepIndex === intent.plan?.length;
    return this.intents.transition(intent.id, done ? 'done' : 'paused',
      { pending: null, stepIndex, reason: done ? null : 'original action completed; resume to continue', result: done ? 'steps completed' : null });
  }

  maybePreempt(candidate: Intent): void {
    const active = this.intents.active();
    if (active && candidate.priority >= URGENT && candidate.priority > active.priority)
      void this.interrupt('queued', `preempted by urgent intent ${candidate.id}`, active.id);
    else this.pump();
  }

  private release(run: Running): void {
    if (this.running !== run) return;
    this.running = null;
    this.pump();
  }

  pump(): void {
    if (this.pumping) return;
    this.pumping = true;
    queueMicrotask(() => {
      this.pumping = false;
      if (this.paused || !this.body || this.running) return;
      const next = this.intents.next(); if (!next) return;
      const run: Running = { intentId: next.id, controller: new AbortController(), body: this.body };
      this.running = run;
      this.intents.transition(next.id, 'active', { reason: null, attempts: next.attempts + 1 });
      void this.execute(run).catch(error => {
        if (run.controller.signal.aborted || next.state !== 'active') return;
        const reason = String((error as Error)?.message ?? error).slice(0, 300);
        if (next.pending) this.hold(next.id, next.pending, reason);
        else this.intents.transition(next.id, 'failed', { reason });
      }).finally(() => { if (!run.stopping) this.release(run); });
    });
  }

  private async execute(run: Running): Promise<void> {
    const { intentId: id, body, controller: { signal } } = run;
    const intent = this.intents.ref(id)!;
    const deadline = typeof intent.constraints.deadlineMs === 'number' && intent.startedAt
      ? Date.parse(intent.startedAt) + intent.constraints.deadlineMs : Infinity;
    if (!intent.plan) {
      const planned = await this.planner.plan(structuredClone(intent), this.context);
      if (signal.aborted) return;
      if ('needsHost' in planned) { this.intents.transition(id, 'paused', { reason: planned.needsHost }); return; }
      this.intents.transition(id, 'active', { plan: planned.steps, stepIndex: 0 });
    }
    const results: string[] = [];
    for (let i = intent.stepIndex; i < intent.plan!.length; i++) {
      if (signal.aborted) return;
      const budget = Math.min(this.options.stepTimeoutMs ?? 600_000, deadline - Date.now());
      if (budget <= 0) throw new Error('deadline exceeded');
      const step = intent.plan![i]!;
      const pending: PendingBodyAction = { requestId: newRequestId(), phase: 'dispatching', retryAllowed: false, scope: body.scope?.() };
      this.seenTerminal.clear();
      this.intents.transition(id, 'active', { pending });
      const out = await bounded(budget, signal, async s => {
        const receipt = await body.call(step.tool, step.args, s, pending.requestId);
        s.throwIfAborted();
        if (receipt.requestId && body.result && receipt.requestId !== pending.requestId)
          throw new Error('requestId mismatch; query the original request');
        const executionId = receipt.executionId ?? (receipt.requestId ? undefined : receipt.execution?.id);
        const accepted = { ...pending, requestId: receipt.requestId ?? pending.requestId,
          executionId, executionKind: receipt.execution?.kind, phase: 'accepted' as const };
        this.intents.transition(id, 'active', { pending: accepted });
        if (uncertain(receipt) || body.scope?.() !== pending.scope) throw new Error(`action result unknown: ${receipt.text}`);
        if (receipt.execution && !receipt.execution.terminal) {
          const phase = await this.waitTerminal(executionKey(receipt.execution.kind, receipt.execution.id), s);
          if (phase === 'unknown') throw new Error(`body task ${executionId} result unknown`);
          return { ...receipt, status: undefined, execution: { ...receipt.execution, phase, terminal: true } };
        }
        if (receipt.status === 'accepted') throw new Error('accepted action lacks a terminal receipt');
        return receipt;
      });
      if (signal.aborted) return;
      if (!completed(out)) {
        this.intents.transition(id, 'failed', { pending: null, reason: `step ${i + 1} ${step.tool} failed: ${out.text.slice(0, 200)}` });
        return;
      }
      results.push(out.text.slice(0, 120));
      this.intents.transition(id, 'active', { pending: null, stepIndex: i + 1, reason: `step ${i + 1}/${intent.plan!.length} done` });
    }
    if (!signal.aborted) this.intents.transition(id, 'done', { reason: null, result: results.join(' | ').slice(0, 500) || 'steps completed' });
  }

  private waitTerminal(id: string, signal: AbortSignal): Promise<string> {
    signal.throwIfAborted();
    const seen = this.seenTerminal.get(id);
    if (seen) return Promise.resolve(seen);
    return new Promise((resolve, reject) => {
      const cleanup = () => { this.waiter = undefined; signal.removeEventListener('abort', abort); };
      const abort = () => { cleanup(); reject(signal.reason); };
      this.waiter = { id, resolve: phase => { cleanup(); resolve(phase); } };
      signal.addEventListener('abort', abort, { once: true });
    });
  }

  async close(): Promise<void> {
    this.paused = true;
    await this.interrupt('queued', 'harness stopped');
    this.body = null;
    this.seenTerminal.clear();
  }
}
