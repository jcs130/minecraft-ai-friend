import { randomUUID } from 'node:crypto';
import type { ToolDef } from './support/host-contract.ts';


export type AnalysisKind = 'view' | 'blueprint' | 'battle';

export const SCENE_REVIEW_PNG_LIMIT = 1024 * 1024;
export const SCENE_REVIEW_MODES = ['first', 'third', 'overview', 'submap'] as const;
export const SCENE_REVIEW_PURPOSES = ['general', 'build_critique', 'structure_survey'] as const;
type SceneReviewMode = typeof SCENE_REVIEW_MODES[number];
type SceneReviewPurpose = typeof SCENE_REVIEW_PURPOSES[number];

export function parseSceneReview(args: Record<string, unknown>): {
  mode?: SceneReviewMode; purpose?: SceneReviewPurpose; focus?: string; force_image?: boolean;
} | null {
  const { mode, purpose, focus, force_image } = args;
  if (Object.keys(args).some(key => !['force_image', 'mode', 'focus', 'purpose'].includes(key))
    || (force_image !== undefined && typeof force_image !== 'boolean')
    || (mode !== undefined && !SCENE_REVIEW_MODES.some(value => value === mode))
    || (focus !== undefined && (typeof focus !== 'string' || focus.length > 200))
    || (purpose !== undefined && !SCENE_REVIEW_PURPOSES.some(value => value === purpose))
    || (purpose === 'structure_survey' && mode !== undefined && mode !== 'first' && mode !== 'third')) return null;
  return {
    mode: mode as SceneReviewMode | undefined,
    purpose: purpose as SceneReviewPurpose | undefined,
    focus: typeof focus === 'string' ? focus.trim() : undefined,
    force_image: force_image as boolean | undefined,
  };
}

export const SCENE_REVIEW_ARGUMENT_ERROR = 'mc_review_view accepts only optional force_image, mode (first|third|overview|submap), focus (<=200), purpose (general|build_critique|structure_survey). structure_survey requires first or third view.';
type Terminal = 'completed' | 'failed' | 'cancelled' | 'stale' | 'timed_out';
type Status = 'accepted' | 'running' | Terminal;

export interface MinecraftAnalysisWork {
  kind: AnalysisKind;
  scope: string;
  subject: string;
  current(): boolean;
  run(signal: AbortSignal): Promise<string>;
}

export interface MinecraftAnalysisReceipt {
  jobId: string;
  kind: AnalysisKind;
  scope: string;
  subject: string;
  status: Status;
  acceptedAt: string;
  endedAt?: string;
  text?: string;
}

const DEADLINE_MS = 45_000;
const RESULT_COUNT = 16;

/** Read-only jobs belong to the currently authenticated scene and never request an executor slot. */
export class MinecraftAnalysisJobs {
  private readonly active = new Map<string, {
    receipt: MinecraftAnalysisReceipt;
    controller: AbortController;
    work: MinecraftAnalysisWork;
    epoch: number;
  }>();
  private readonly terminal = new Map<string, { receipt: MinecraftAnalysisReceipt; current(): boolean }>();
  private epoch = 0;

  constructor(private readonly publish: (receipt: MinecraftAnalysisReceipt) => void,
    private readonly deadlineMs = DEADLINE_MS) {}

  hasActive(kind: MinecraftAnalysisWork['kind']): boolean {
    return [...this.active.values()].some(item => item.work.kind === kind);
  }

  submit(work: MinecraftAnalysisWork): { receipt: MinecraftAnalysisReceipt; reused: boolean } | { error: string } {
    if (!work.current()) return { error: '现场已变化，请在当前世界重新提交。' };
    const sameLane = [...this.active.values()].find(item => item.work.kind === work.kind);
    if (sameLane) {
      if (sameLane.work.scope === work.scope && sameLane.work.subject === work.subject) {
        return { receipt: { ...sameLane.receipt }, reused: true };
      }
      return { error: '同类观察正在进行，任务号 ' + sameLane.receipt.jobId + '。完成后会有事件。' };
    }
    const receipt: MinecraftAnalysisReceipt = {
      jobId: randomUUID(), kind: work.kind, scope: work.scope, subject: work.subject,
      status: 'accepted', acceptedAt: new Date().toISOString(),
    };
    const controller = new AbortController();
    const item = { receipt, controller, work, epoch: this.epoch };
    this.active.set(receipt.jobId, item);
    setImmediate(() => { void this.run(item); });
    return { receipt: { ...receipt }, reused: false };
  }

  read(jobId: string): MinecraftAnalysisReceipt | null {
    const item = this.active.get(jobId);
    if (item) return item.work.current() ? { ...item.receipt } : null;
    const done = this.terminal.get(jobId);
    return done?.current() ? { ...done.receipt } : null;
  }

  cancel(jobId: string): boolean {
    const item = this.active.get(jobId);
    if (!item?.work.current()) return false;
    item.controller.abort();
    return true;
  }

  cancelAll(): void {
    this.epoch++;
    for (const { controller } of this.active.values()) controller.abort();
    this.active.clear();
    this.terminal.clear();
  }

  private async run(item: { receipt: MinecraftAnalysisReceipt; controller: AbortController; work: MinecraftAnalysisWork; epoch: number }): Promise<void> {
    const { receipt, controller, work } = item;
    const signal = controller.signal;
    let timedOut = false;
    let onAbort: (() => void) | undefined;
    let status: Terminal;
    let text: string;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, this.deadlineMs);
    try {
      signal.throwIfAborted();
      receipt.status = 'running';
      const aborted = new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener('abort', onAbort, { once: true });
      });
      if (!work.current()) {
        status = 'stale';
        text = '现场已变化，本次结果作废。';
      } else {
        const output = await Promise.race([work.run(signal), aborted]);
        signal.throwIfAborted();
        const current = work.current();
        status = current ? 'completed' : 'stale';
        text = current ? output.trim().slice(0, 1200) : '现场已变化，本次结果作废。';
      }
    } catch (error) {
      status = signal.aborted ? (timedOut ? 'timed_out' : 'cancelled') : work.current() ? 'failed' : 'stale';
      text = status === 'failed'
        ? (error instanceof Error ? error.message.slice(0, 260) : '分析失败。')
        : status === 'timed_out' ? '分析超时。可以继续当前计划。'
          : status === 'stale' ? '现场已变化，本次结果作废。' : '分析已取消。';
    } finally {
      clearTimeout(timer);
      if (onAbort) signal.removeEventListener('abort', onAbort);
      this.active.delete(receipt.jobId);
    }
    const terminal = { ...receipt, status, text, endedAt: new Date().toISOString() };
    if (item.epoch === this.epoch) {
      this.terminal.set(receipt.jobId, { receipt: terminal, current: () => work.current() });
      if (this.terminal.size > RESULT_COUNT) this.terminal.delete(this.terminal.keys().next().value!);
      if (status !== 'stale') this.publish(terminal);
    }
  }
}

export const MINECRAFT_ANALYSIS_TOOL = {
  name: 'mc_analyze',
  tags: ['read'],
  description: '异步只读分析。view 拍当前实景看布局，blueprint 用已加载蓝图和 at 预演，battle 评估当前可见战况。受理后继续做事，结果会到 minecraft.analysis；用原 job_id 查询或取消。',
  parameters: {
    type: 'object',
    additionalProperties: false,
    properties: {
      op: { type: 'string', enum: ['view', 'blueprint', 'battle', 'status', 'cancel'] },
      blueprint: { type: 'string', maxLength: 32 },
      at: { type: 'array', items: { type: 'integer' }, minItems: 3, maxItems: 3 },
      force_image: { type: 'boolean' },
      focus: { type: 'string', maxLength: 200 },
      mode: { type: 'string', enum: [...SCENE_REVIEW_MODES], description: 'view only. Overview requires a viewer restricted to seen terrain.' },
      purpose: { type: 'string', enum: [...SCENE_REVIEW_PURPOSES], description: 'view only. structure_survey compares visible geometry and blocks without assigning ownership or permission.' },
      job_id: { type: 'string', maxLength: 40 },
    },
    required: ['op'],
  },
} satisfies Omit<ToolDef, 'handler'>;
