import type { Bot } from 'mineflayer';
import { nearCameraWall } from './spatial-observation.ts';
import { captureMinecraftView, VisualCaptureError } from './visual-capture.ts';
import { DEFAULT_VISUAL_FOV } from './visual-fov.ts';

export interface BorrowedVisualContext {
  bot: Bot;
  viewerUrl: string;
  /** Native world identity and connection generation. Same-dimension changes must change this key. */
  scope: string;
}

export interface BorrowedVisualOptions {
  current(): BorrowedVisualContext | null;
  acceptsImage(): boolean;
}

export interface BorrowedVisualRequest {
  /** Preserve a close-up when the task is to inspect the visible wall itself. */
  forceImage?: boolean;
  signal?: AbortSignal;
}

type Position = [number, number, number];

export interface BorrowedVisualReadout {
  capturedAt: string;
  observedAt: string;
  width: number;
  height: number;
  scope: string;
  position: Position;
  displacement: number;
}

type SkippedReason = 'unsupported-image' | 'near-wall';
type FailureReason = 'disconnected' | 'busy' | 'cancelled' | 'stale-scope' | 'capture-failed' | 'timeout';

export type BorrowedVisualResult =
  | { status: 'captured'; png: Uint8Array; readout: BorrowedVisualReadout; text: string }
  | { status: 'skipped'; reason: SkippedReason; text: string }
  | { status: 'failed'; reason: FailureReason; text: string };

export interface BorrowedVisual {
  capture(args?: BorrowedVisualRequest): Promise<BorrowedVisualResult>;
  cancel(): void;
}

const WIDTH = 640;
const HEIGHT = 360;

function position(bot: Bot): Position | undefined {
  const at = bot.entity?.position;
  return at && [at.x, at.y, at.z].every(Number.isFinite) ? [at.x, at.y, at.z] : undefined;
}

const unsupported = {
  status: 'skipped', reason: 'unsupported-image',
  text: '当前模型未确认能接收图片。可以用可见体素回答结构问题，外观未评估。',
} as const;

const failures = {
  disconnected: '当前连接或网页画面还未就绪。',
  busy: '正在拍另一张实景图，本次没有创建观察。',
  cancelled: '本次实景观察已取消。',
  'stale-scope': '拍摄期间换了连接或世界，旧画面已丢弃。',
  'capture-failed': '没有取得可用的实景图，可以先使用可见体素。',
  timeout: '本次实景拍摄超时，可以先使用可见体素。',
} satisfies Record<FailureReason, string>;

function failure(reason: FailureReason): BorrowedVisualResult {
  return { status: 'failed', reason, text: failures[reason] };
}

function captureFailure(error: unknown): ReturnType<typeof failure> {
  if (error instanceof VisualCaptureError) {
    if (error.code === 'busy' || error.code === 'timeout' || error.code === 'cancelled') return failure(error.code);
  }
  return failure('capture-failed');
}

/** Observe the existing viewer. This port never acquires body control or calls a model. */
export function createBorrowedVisual(options: BorrowedVisualOptions): BorrowedVisual {
  let inFlight: AbortController | undefined;
  const acceptsImage = (): boolean => {
    try { return options.acceptsImage() === true; } catch { return false; }
  };

  return {
    async capture(args = {}) {
      if (args.signal?.aborted) return failure('cancelled');
      if (!acceptsImage()) return unsupported;
      const current = options.current();
      const before = current && position(current.bot);
      if (!current || !before) return failure('disconnected');
      if (inFlight) return failure('busy');
      if (!args.forceImage) {
        const wall = nearCameraWall(current.bot, DEFAULT_VISUAL_FOV);
        if (wall) return {
          status: 'skipped', reason: 'near-wall',
          text: `${wall.sampledAt}，正前方的 ${wall.centralWall.block} 距离 ${wall.centralWall.distance.toFixed(2)} 格。9 条体素射线均被近处实心方块挡住，已省略拍摄；若要看墙面细节，可以请求特写。`,
        };
      }

      const controller = new AbortController();
      inFlight = controller;
      const signal = args.signal ? AbortSignal.any([args.signal, controller.signal]) : controller.signal;
      const sameScope = (latest: BorrowedVisualContext | null): latest is BorrowedVisualContext =>
        latest?.bot === current.bot && latest.scope === current.scope && latest.viewerUrl === current.viewerUrl;
      try {
        const frame = await captureMinecraftView({
          viewerUrl: current.viewerUrl, mode: 'first', width: WIDTH, height: HEIGHT, includeHud: false, signal,
        });
        if (signal.aborted) return failure('cancelled');
        const latest = options.current();
        if (!sameScope(latest)) return failure('stale-scope');
        const after = position(latest.bot);
        if (!after) return failure('disconnected');
        if (!acceptsImage()) return unsupported;
        const displacement = Math.hypot(after[0] - before[0], after[1] - before[1], after[2] - before[2]);
        const readout: BorrowedVisualReadout = {
          capturedAt: frame.capturedAt, observedAt: new Date().toISOString(),
          width: frame.width, height: frame.height, scope: current.scope, position: after, displacement,
        };
        const moved = displacement > 2 ? `拍摄期间角色移动约 ${displacement.toFixed(1)} 格，位置为拍摄后的读数。` : '';
        return {
          status: 'captured', png: frame.png, readout,
          text: `${frame.capturedAt} 第一人称实景，${frame.width}×${frame.height}，只包含可见 3D 画面。${moved}外观可据此评价，精确结构和已完成的施工仍以体素与回执为准。`,
        };
      } catch (error) {
        if (signal.aborted) return failure('cancelled');
        return sameScope(options.current()) ? captureFailure(error) : failure('stale-scope');
      } finally {
        inFlight = undefined;
      }
    },
    cancel() { inFlight?.abort(); },
  };
}
