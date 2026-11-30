import type { ToolDef } from './contracts.ts';
import { runMinecraftTask, type MinecraftTaskBodyPort, type MinecraftTaskOptions, type MinecraftTaskResult } from './task-agent.ts';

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

  constructor(private readonly body: MinecraftTaskBodyPort, private readonly options: MinecraftTaskOptions) {}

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
    const bodyStatus = this.body.status();
    if (bodyStatus.phase !== 'started' || bodyStatus.connection?.ready !== true) {
      throw new Error('Minecraft body is not ready. No task was created; retry the same ID after the connection is ready.');
    }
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

  async close(): Promise<void> {
    if (!this.active) return;
    const id = this.active, run = this.body.journal.run;
    this.cancel(id, run);
    await this.settled(id, run);
  }

  /** While disconnected, callers can still read and reconcile the same journal run. */
  private checkRun(run: string) {
    if (run !== this.body.journal.run) throw new Error('Body run changed. Reconcile the original task before starting a new one.');
  }
}

export const MINECRAFT_TASK_AGENT_TOOL = {
  name: 'mc_task_agent',
  description: 'Start an open-ended goal that still needs decisions. For known actions use the mounted Minecraft action queue tool and submit the steps together. Start returns immediately. Read status or cancel with the same run and id. Completion requires game evidence.',
  tags: ['act'],
  parameters: { type: 'object', additionalProperties: false, required: ['action'], properties: {
    action: { type: 'string', enum: ['start', 'status', 'cancel'] },
    id: { type: 'string', minLength: 1, maxLength: 120 },
    run: { type: 'string', minLength: 1, maxLength: 256 },
    goal: { type: 'string', minLength: 1, maxLength: 4000 },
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
    readOnlyCall: args => args.action === 'status',
    handler: async (args, context) => {
      context.signal?.throwIfAborted();
      const action = args.action;
      const id = typeof args.id === 'string' ? args.id : action === 'start' ? context.callId : undefined;
      const run = typeof args.run === 'string' ? args.run : action === 'start' ? options.currentRun() : undefined;
      if (!id || !run || !['start', 'status', 'cancel'].includes(String(action))) {
        return { failed: true, text: 'Supply a valid action, task id and body run.' };
      }
      try {
        const existing = worker.status(id, run);
        let snapshot = existing;
        if (action === 'start') {
          if (typeof args.goal !== 'string') return { failed: true, text: 'A task goal is required.' };
          snapshot = worker.start(id, run, args.goal);
          if (!existing && options.onSettled) {
            void worker.settled(id, run).then(result => options.onSettled!(id, result))
              .catch(error => context.log.warn('Minecraft task result delivery failed', { id, error: String(error) }));
          }
        } else if (action === 'cancel') {
          snapshot = worker.cancel(id, run);
        }
        if (!snapshot) return { failed: true, text: 'Unknown task id in this body run.' };
        return { text: JSON.stringify(snapshot), data: snapshot };
      } catch (error) {
        return { failed: true, text: error instanceof Error ? error.message : String(error) };
      }
    },
  };
}
