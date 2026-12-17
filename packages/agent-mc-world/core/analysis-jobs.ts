import { randomUUID } from 'node:crypto';
import type { ToolDef, ToolOutcome } from './support/host-contract.ts';
import { GODVIEW_COMPACT_SCHEMA, normalizeGodViewInput, type GodViewOptions } from './visual-godview.ts';


export type AnalysisKind = 'view' | 'blueprint' | 'battle' | 'diagnose' | 'script';

export const SCENE_REVIEW_PNG_LIMIT = 1024 * 1024;
export const GODVIEW_REVIEW_PNG_LIMIT = 3 * 1024 * 1024;
export const SCENE_REVIEW_MODES = ['first', 'third', 'godview', 'overview', 'submap'] as const;
export const SCENE_REVIEW_PURPOSES = ['general', 'build_critique', 'prebuild_review', 'structure_survey'] as const;
type SceneReviewMode = typeof SCENE_REVIEW_MODES[number];
type SceneReviewPurpose = typeof SCENE_REVIEW_PURPOSES[number];

export function parseSceneReview(args: Record<string, unknown>): {
  mode?: SceneReviewMode; purpose?: SceneReviewPurpose; focus?: string; force_image?: boolean; godview?: GodViewOptions;
} | null {
  const { mode, purpose, focus, force_image, godview } = args;
  if (Object.keys(args).some(key => !['force_image', 'mode', 'focus', 'purpose', 'godview'].includes(key))
    || (force_image !== undefined && typeof force_image !== 'boolean')
    || (mode !== undefined && !SCENE_REVIEW_MODES.some(value => value === mode))
    || (focus !== undefined && (typeof focus !== 'string' || focus.length > 200))
    || (purpose !== undefined && !SCENE_REVIEW_PURPOSES.some(value => value === purpose))) return null;
  let normalizedGodView: GodViewOptions | undefined;
  let resolvedMode = mode as SceneReviewMode | undefined;
  if (godview !== undefined) {
    if (resolvedMode !== undefined && resolvedMode !== 'godview') return null;
    const parsed = normalizeGodViewInput(godview);
    if (!parsed) return null;
    normalizedGodView = parsed;
    if (resolvedMode === undefined) resolvedMode = 'godview';
  }
  if (purpose === 'structure_survey' && resolvedMode !== undefined && resolvedMode !== 'first' && resolvedMode !== 'third') return null;
  return {
    mode: resolvedMode,
    purpose: purpose as SceneReviewPurpose | undefined,
    focus: typeof focus === 'string' ? focus.trim() : undefined,
    force_image: force_image as boolean | undefined,
    ...(normalizedGodView ? { godview: normalizedGodView } : {}),
  };
}

export const SCENE_REVIEW_ARGUMENT_ERROR = 'mc_review_view accepts only optional force_image, mode (first|third|godview|overview|submap), focus (<=200), purpose (general|build_critique|prebuild_review|structure_survey), and godview (for mode=godview drone/blueprint framing). structure_survey requires first or third view.';
/** Shared by the in-process engine and the SDK facade (which validates before
 * crossing IPC). Never echo a scene label or guess that radius means distance. */
export function invalidSceneReview(args: Record<string, unknown>): ToolOutcome {
  const drone = args.mode === 'godview' || args.godview != null;
  return { failed:true, text:SCENE_REVIEW_ARGUMENT_ERROR+(drone
      ? ' 示例 {"mode":"godview","godview":{"anchor":[0,64,0]}}，换成实际坐标；at 不在顶层，勿传 radius。'
      : ''),
    data:{status:'invalid_arguments',code:'review_arguments',executed:false},
    feedback:{outcomeKind:'fail_schema',code:'review_arguments'} };
}

type Terminal = 'completed' | 'failed' | 'cancelled' | 'stale' | 'timed_out';
type Status = 'accepted' | 'running' | Terminal;

export interface MinecraftAnalysisWork {
  kind: AnalysisKind;
  scope: string;
  subject: string;
  /** 可选单任务超时上限（默认 45s；深思考 diagnose/script 可放宽至 180s）。 */
  deadlineMs?: number;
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

  hasAnyActive(): boolean {
    return this.active.size > 0;
  }

  submit(work: MinecraftAnalysisWork): { receipt: MinecraftAnalysisReceipt; reused: boolean } | { error: string; code: 'execution-context-changed' | 'analysis-busy' } {
    const stale = { error:'现场已变化，请在当前世界重新提交。', code:'execution-context-changed' as const };
    if (!work.current()) return stale;
    const sameLane = [...this.active.values()].find(item => item.work.kind === work.kind);
    if (sameLane) {
      // Do not reflect a previous world's job id or reuse a cancelled draft.
      if (sameLane.work.scope !== work.scope || !sameLane.work.current() || sameLane.controller.signal.aborted) return stale;
      if (sameLane.work.subject === work.subject) {
        return { receipt: { ...sameLane.receipt }, reused: true };
      }
      return { code:'analysis-busy', error: '同类观察正在进行，任务号 ' + sameLane.receipt.jobId + '。本次未提交。等结果事件，不要连查或重交。' };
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
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, work.deadlineMs ?? this.deadlineMs);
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
        const maxChars = work.kind === 'script' || work.kind === 'diagnose' ? 2800 : 1200;
        status = current ? 'completed' : 'stale';
        text = current ? output.trim().slice(0, maxChars) : '现场已变化，本次结果作废。';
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
  description: '异步分析与深思考委派。view 拍实景，blueprint 预演蓝图，battle 评战况，diagnose 委派深思考诊断卡死/阻塞根因，script 委派深思考编写 mc_script 异步 JS 函数体。受理后继续做事，结果随 minecraft.analysis 送达；用 job_id 查询或取消。',
  parameters: {
    type: 'object',
    additionalProperties: false,
    properties: {
      op: { type: 'string', enum: ['view', 'blueprint', 'battle', 'diagnose', 'script', 'status', 'cancel'] },
      blueprint: { type: 'string', maxLength: 32 },
      at: { type: 'array', items: { type: 'integer' }, minItems: 3, maxItems: 3 },
      force_image: { type: 'boolean' },
      focus: { type: 'string', maxLength: 200 },
      brief: { type: 'string', maxLength: 2000, description: 'diagnose/script 专用：待深思考的问题、卡死报错或需要编写的脚本需求。' },
      mode: { type: 'string', enum: [...SCENE_REVIEW_MODES], description: 'view only. Overview requires a viewer restricted to seen terrain.' },
      purpose: { type: 'string', enum: [...SCENE_REVIEW_PURPOSES], description: 'view only. structure_survey compares visible geometry and blocks without assigning ownership or permission.' },
      godview: GODVIEW_COMPACT_SCHEMA,
      job_id: { type: 'string', minLength: 1, maxLength: 40, description:'status/cancel require job_id from this analysis. Not a task id.' },
    },
    required: ['op'],
  },
} satisfies Omit<ToolDef, 'handler'>;
