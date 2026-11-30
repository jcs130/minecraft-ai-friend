import type { MinecraftAgentClient } from './runtime.ts';
import { runMinecraftTask, type MinecraftTaskOptions, type MinecraftTaskResult } from './task-agent.ts';

type TaskSnapshot = { id: string; run: string; status: 'running' | 'cancelling' | MinecraftTaskResult['status']; result: MinecraftTaskResult | null };

/** One goal at a time on an existing body, independent of the caller's event loop. */
export class MinecraftTaskWorker {
  private active: string | null = null;
  private jobs = new Map<string, {
    goal: string;
    controller: AbortController;
    snapshot: TaskSnapshot;
    done: Promise<MinecraftTaskResult>;
  }>();

  constructor(private readonly body: MinecraftAgentClient, private readonly options: MinecraftTaskOptions) {}

  /** Require the caller's observed body run so a stale request cannot start a job after restart. */
  start(id: string, run: string, goal: string): TaskSnapshot {
    this.checkRun(run);
    if (!id.trim() || id.length > 120 || !goal.trim() || goal.length > 4000) throw new Error('Invalid task ID or goal');
    const existing = this.jobs.get(id);
    if (existing) {
      if (existing.goal !== goal) throw new Error('Task ID already has a different goal');
      return structuredClone(existing.snapshot);
    }
    if (this.active) throw new Error(`Another goal is running: ${this.active}`);
    const controller = new AbortController();
    const signal = this.options.signal ? AbortSignal.any([controller.signal, this.options.signal]) : controller.signal;
    const snapshot: TaskSnapshot = { id, run, status: 'running', result: null };
    this.active = id;
    const done = runMinecraftTask(this.body, goal, { ...this.options, signal })
      .catch((error: unknown): MinecraftTaskResult => ({
        id, run, status: 'failed', summary: error instanceof Error ? error.message : String(error), steps: [],
      })).then(result => {
        snapshot.status = result.status;
        snapshot.result = { ...result, steps: result.steps.map(({ text: _text, ...step }) => step) };
        this.active = null;
        return snapshot.result;
      });
    this.jobs.set(id, { goal, controller, snapshot, done });
    return structuredClone(snapshot);
  }

  status(id: string, run: string): TaskSnapshot | null {
    this.checkRun(run);
    const job = this.jobs.get(id);
    return job ? structuredClone(job.snapshot) : null;
  }

  async settled(id: string, run: string): Promise<MinecraftTaskResult> {
    this.checkRun(run);
    const job = this.jobs.get(id);
    if (!job) throw new Error('Unknown goal task ID');
    return structuredClone(await job.done);
  }

  cancel(id: string, run: string): TaskSnapshot | null {
    this.checkRun(run);
    const job = this.jobs.get(id);
    if (job && job.snapshot.status === 'running') {
      job.snapshot.status = 'cancelling';
      job.controller.abort(new Error('Goal cancelled by caller'));
    }
    return this.status(id, run);
  }

  /** While disconnected, callers can still read and reconcile the same journal run. */
  private checkRun(run: string) {
    if (run !== this.body.journal.run) throw new Error('Body run changed. Reconcile the original task before starting a new one.');
  }
}
