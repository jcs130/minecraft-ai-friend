/** Capture the current read-only Minecraft viewer scene for visual inspection. */
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { overviewArgumentError, type OverviewOptions, type OverviewMetadata } from './visual-overview.ts';
import { godViewArgumentError, normalizeGodViewInput, type GodViewOptions, type GodViewMetadata } from './visual-godview.ts';
import { visualFov } from './visual-fov.ts';

async function setCaptureRenderingPaused(page: Page, paused: boolean): Promise<void> {
  await page.evaluate((value: boolean) => {
    const toggle = (globalThis as unknown as { __mcViewerSetPaused?: (value: boolean) => void }).__mcViewerSetPaused;
    if (!toggle) return;
    toggle(value);
    if (value) return;
    return new Promise<void>(resolve => {
      // Drain a fresh frame before the previously ready canvas is read again.
      const timer = globalThis.setTimeout(resolve, 150);
      globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(() => {
        globalThis.clearTimeout(timer);
        resolve();
      }));
    });
  }, paused).catch(() => undefined);
}

export type MinecraftViewMode = 'first' | 'third' | '3dview' | 'dungeon' | 'godview' | 'overview' | 'submap';

export interface SubmapObservedEntityMarker {
  at: [number, number, number];
  kind: 'hostile' | 'boat' | 'player' | 'poi' | 'npc' | 'animal';
  label: string;
  dist?: number;
}

export interface SubmapHudOptions {
  sampledAtPosition?: [number, number, number];
  worldKey?: string;
  worldRevision?: number;
  biome?: string;
  medium?: string;
  health?: number | null;
  food?: number | null;
  oxygen?: number | null;
  yaw?: number | null;
  timeLight?: string;
  gear?: string;
  goal?: { at: [number, number] | [number, number, number]; label?: string } | null;
  trail?: Array<[number, number]>;
  entities?: SubmapObservedEntityMarker[];
  clearances?: { north?: string; east?: string; south?: string; west?: string; up?: string; down?: string };
  sectors?: { north?: string; east?: string; south?: string; west?: string; up?: string; down?: string };
}

export interface SubmapOptions {
  center?: [number, number];
  span?: number;
  grid?: number | 'auto';
  labels?: 'auto' | 'full' | 'ids';
  fov?: number;
  eyeHeight?: number;
  pitchDeg?: number;
  width?: number;
  height?: number;
  markers?: Array<{ at: [number, number, number]; anchor?: 'block' | 'position'; label?: string }>;
  hud?: SubmapHudOptions;
}

export interface SubmapMetadata {
  schema: 'mc-submap/v1';
  worldKey?: string | null;
  worldRevision?: number;
  capturedAt: string;
  dimension: string | null;
  width: number;
  height: number;
  span: number;
  grid: number;
  north: '-Z';
  right: '+X';
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  coverage: { meshed: number; total: number };
  player: { at: [number, number, number]; pixel: [number, number]; inFrame: boolean };
  facingCardinal: 'north' | 'east' | 'south' | 'west' | null;
  cardinals: Array<{ id: 'north' | 'east' | 'south' | 'west' | 'up' | 'down'; label: string; horizontalFov?: number; verticalFov?: number; viewport: { x: number; y: number; width: number; height: number } }>;
  source: 'client-loaded-world';
  layers: 'seen-top-surfaces-and-eye-views';
  eye: [number, number, number];
  fov?: number;
  effectiveHorizontalFov?: number;
  hudRejected?: 'world' | 'position';
  seenTopCells?: number;
  seenUnderCoverCells?: number;
  seenFrontierCells?: number;
  memoryCells?: number;
}

export interface MinecraftViewCaptureOptions {
  viewerUrl: string;
  mode?: MinecraftViewMode;
  fov?: number;
  overview?: OverviewOptions;
  submap?: SubmapOptions;
  /** Read moving-world overlays only after renderer readiness. Never serialized to the browser. */
  sampleSubmap?: () => SubmapOptions;
  godview?: GodViewOptions;
  /** Read building/target framing after renderer readiness. Never serialized to the browser. */
  sampleGodView?: () => GodViewOptions;
  width?: number;
  height?: number;
  includeHud?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface MinecraftViewCapture {
  png: Buffer;
  mode: MinecraftViewMode;
  fov?: number;
  width: number;
  height: number;
  capturedAt: string;
  viewerVersion?: string;
  includesHud?: boolean;
  overview?: OverviewMetadata;
  submap?: SubmapMetadata;
  godview?: GodViewMetadata;
  timings?: { warmupMs: number; healthMs: number; browserMs: number; pageMs: number; sceneMs: number; pngMs: number; reusedPage: boolean };
}

export type VisualCaptureErrorCode = 'invalid_url' | 'unavailable' | 'busy' | 'browser' | 'renderer' | 'timeout' | 'cancelled';

export class VisualCaptureError extends Error {
  constructor(readonly code: VisualCaptureErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'VisualCaptureError';
  }
}

interface CaptureDependencies {
  fetcher?: typeof fetch;
  launchBrowser?: () => Promise<Browser>;
}

interface ViewerHealth {
  ok?: boolean;
  schemaVersion?: number;
  mode?: string;
  readOnly?: boolean;
  version?: string;
  viewers?: number;
  maxSessions?: number;
  captureSessions?: number;
  maxCaptureSessions?: number;
}

interface CapturePageElement {
  classList: { contains(className: string): boolean };
  textContent: string | null;
}

interface CapturePageCanvas {
  id: string;
  width: number;
  height: number;
  closest(selector: string): unknown;
  getBoundingClientRect(): { width: number; height: number };
  setAttribute(name: string, value: string): void;
}

const DEFAULT_WIDTH = 1280;
const DEFAULT_HEIGHT = 720;
const SUBMAP_DEFAULT_WIDTH = 1152;
const SUBMAP_DEFAULT_HEIGHT = 576;
const GODVIEW_DEFAULT_WIDTH = 1280;
const GODVIEW_DEFAULT_HEIGHT = 720;
const DEFAULT_TIMEOUT_MS = 18_000;
const MAX_PNG_BYTES = 12 * 1024 * 1024;
const LEGACY_SESSION_MS = 50_000;
const LEASE_INTERVAL_MS = 15_000;
const CAPTURE_PAGE_IDLE_MS = 10_000;
const activeOrigins = new Set<string>();

function viewportDimension(value: number | undefined, fallback: number, minimum: number, maximum: number): number {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new RangeError(`visual capture dimension must be an integer between ${minimum} and ${maximum}`);
  }
  return value;
}

function localViewerOrigin(input: string): string {
  let url: URL;
  try { url = new URL(input); } catch { throw new VisualCaptureError('invalid_url', 'viewerUrl 不是有效地址'); }
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.username || url.password) {
    throw new VisualCaptureError('invalid_url', '截图仅支持本机 127.0.0.1 的 HTTP viewer');
  }
  return url.origin;
}

export function edgeExecutablePath(): string {
  const explicit = process.env.AGENT_MC_BROWSER_EXECUTABLE;
  if (explicit !== undefined) {
    if (!explicit || !existsSync(explicit)) throw new VisualCaptureError('browser', 'AGENT_MC_BROWSER_EXECUTABLE 指定的浏览器不存在');
    return explicit;
  }
  const candidates = [
    path.join(process.env['PROGRAMFILES(X86)'] ?? 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(process.env.PROGRAMFILES ?? 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    '/usr/bin/microsoft-edge', '/usr/bin/chromium', '/usr/bin/google-chrome',
  ];
  const found = candidates.find(candidate => candidate && existsSync(candidate));
  if (!found) throw new VisualCaptureError('browser', '未找到 Edge/Chromium；可设置 AGENT_MC_BROWSER_EXECUTABLE');
  return found;
}

function remaining(deadlineAtMs: number): number {
  const ms = deadlineAtMs - Date.now();
  if (ms <= 0) throw new VisualCaptureError('timeout', '等待 viewer 截图超时');
  return ms;
}

function assertNotAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new VisualCaptureError('cancelled', 'viewer 截图已取消');
}

export function viewerCaptureState(): false | string {
  const browserWindow = globalThis as unknown as {
    document: {
      querySelector(selector: string): CapturePageElement | null;
      querySelectorAll(selector: string): CapturePageCanvas[];
    };
    innerWidth: number;
    innerHeight: number;
    world?: {
      loadedChunks?: Record<string, unknown>;
      finishedChunks?: Record<string, unknown>;
      sectionsWaiting?: { size: number };
      messageQueue?: { length: number };
    };
    __corticoCapture?: { chunks: string; since: number };
  };
  const boot = browserWindow.document.querySelector('.boot');
  if (boot?.classList.contains('is-error')) return `error:${boot.textContent?.trim() ?? ''}`;
  if (!boot?.classList.contains('is-compact')) return false;
  const world = browserWindow.world;
  // Native exact-resource scenes publish their committed render through the
  // same boot/error marker; they do not contain legacy prismarine chunk maps.
  const native = !!browserWindow.document.querySelector('meta[name="native-viewer-build"]');
  // This pinned native console emits its boot counter on scene diagnostics,
  // including an early 0/N before terrain is committed. Hands/entities can
  // already be painted then; accepting it would present an empty world.
  if (native) {
    const terrain = /^原生模型 (\d+)\/(\d+)/.exec(boot?.textContent?.trim() ?? '');
    if (!terrain || Number(terrain[1]) <= 0 || Number(terrain[2]) <= 0) {
      delete browserWindow.__corticoCapture;
      return false;
    }
  }
  const loaded = Object.keys(world?.loadedChunks ?? {});
  const meshed = Object.keys(world?.finishedChunks ?? {}).sort();
  if (!native && (meshed.length === 0 || loaded.some(key => !world?.finishedChunks?.[key])
      || (world?.sectionsWaiting?.size ?? 0) > 0 || (world?.messageQueue?.length ?? 0) > 0)) {
    delete browserWindow.__corticoCapture;
    return false;
  }
  const canvas = [...browserWindow.document.querySelectorAll('canvas')].find(candidate => {
    if (candidate.id === 'corti-tactical-canvas' || candidate.closest('.corti-minimap')) return false;
    const rect = candidate.getBoundingClientRect();
    return rect.width >= browserWindow.innerWidth / 2 && rect.height >= browserWindow.innerHeight / 2
      && candidate.width >= browserWindow.innerWidth / 2 && candidate.height >= browserWindow.innerHeight / 2;
  });
  if (!canvas) return false;
  const chunks = native ? `native:${boot?.textContent ?? ''}` : meshed.join(';');
  const previous = browserWindow.__corticoCapture;
  if (!previous || previous.chunks !== chunks) {
    browserWindow.__corticoCapture = { chunks, since: performance.now() };
    return false;
  }
  if (performance.now() - previous.since < 350) return false;
  canvas.setAttribute('data-cortico-capture-scene', 'true');
  return 'ready';
}

interface CaptureSession {
  browser: Browser;
  page?: Page;
  mode?: MinecraftViewMode;
  fov?: number;
  width?: number;
  height?: number;
  openedAtMs?: number;
  captureLane?: boolean;
  leaseKey?: string;
  renewable?: boolean;
  includeHud?: boolean;
  leaseTimer?: ReturnType<typeof setInterval>;
  idleTimer?: ReturnType<typeof setTimeout>;
  closingPage?: Promise<void>;
}

async function waitForWarmup(pending: Promise<void>, deadlineAtMs: number, signal?: AbortSignal): Promise<void> {
  assertNotAborted(signal);
  const cancellation = AbortSignal.any([signal ?? new AbortController().signal, AbortSignal.timeout(remaining(deadlineAtMs))]);
  let onAbort!: () => void;
  const interrupted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(new VisualCaptureError(signal?.aborted ? 'cancelled' : 'timeout',
      signal?.aborted ? 'viewer 截图已取消' : '等待 viewer 预热超时'));
    cancellation.addEventListener('abort', onAbort, { once: true });
  });
  try { await Promise.race([pending.catch(() => undefined), interrupted]); }
  finally { cancellation.removeEventListener('abort', onAbort); }
}

/** Owns read-only capture pages in the viewer's independent connection lane. */
export class MinecraftViewCaptureManager {
  private readonly sessions = new Map<string, CaptureSession>();
  private readonly warming = new Map<string, Promise<void>>();
  private generation = 0;

  constructor(private readonly dependencies: CaptureDependencies = {}) {}

  async capture(options: MinecraftViewCaptureOptions): Promise<MinecraftViewCapture> {
    const origin = localViewerOrigin(options.viewerUrl);
    const mode = options.mode === 'dungeon' ? '3dview' : options.mode ?? 'first';
    if (!['first', 'third', '3dview', 'godview', 'overview', 'submap'].includes(mode)) throw new RangeError('invalid Minecraft view mode');
    let fov = visualFov(mode, options.fov);
    const overviewError = overviewArgumentError(mode, options.overview, options.includeHud);
    if (overviewError) throw new RangeError(overviewError);
    const godViewError = godViewArgumentError(mode, options.godview, options.includeHud);
    if (godViewError) throw new RangeError(godViewError);
    if (mode === 'submap' && options.includeHud === true) {
      throw new RangeError('submap 不支持 include_hud；状态栏与坐标标注始终包含在图中');
    }
    const width = mode === 'submap' ? viewportDimension(options.width ?? options.submap?.width, SUBMAP_DEFAULT_WIDTH, 640, 1280)
      : mode === 'godview' ? viewportDimension(options.width ?? options.godview?.width, GODVIEW_DEFAULT_WIDTH, 640, 1920)
      : viewportDimension(options.width, DEFAULT_WIDTH, 640, 1920);
    const height = mode === 'submap' ? viewportDimension(options.height ?? options.submap?.height, SUBMAP_DEFAULT_HEIGHT, 360, 720)
      : mode === 'godview' ? viewportDimension(options.height ?? options.godview?.height, GODVIEW_DEFAULT_HEIGHT, 360, 1080)
      : viewportDimension(options.height, DEFAULT_HEIGHT, 360, 1080);
    const timeoutMs = viewportDimension(options.timeoutMs, DEFAULT_TIMEOUT_MS, 1_000, 60_000);
    const generation = this.generation;
    const deadlineAtMs = Date.now() + timeoutMs;
    const timings = { warmupMs: 0, healthMs: 0, browserMs: 0, pageMs: 0, sceneMs: 0, pngMs: 0, reusedPage: false };
    const warming = this.warming.get(origin);
    if (warming) {
      const warmingStarted = performance.now();
      await waitForWarmup(warming, deadlineAtMs, options.signal);
      timings.warmupMs = performance.now() - warmingStarted;
    }
    if (this.generation !== generation) throw new VisualCaptureError('cancelled', 'viewer 截图已取消');
    if (activeOrigins.has(origin)) throw new VisualCaptureError('busy', '该 viewer 正在截图，请稍后再试');
    activeOrigins.add(origin);
    const signal = options.signal;
    let session = this.sessions.get(origin);
    let closePromise: Promise<void> | undefined;
    const close = () => this.sessions.has(origin) ? closePromise ??= this.closeSession(origin) : Promise.resolve();
    const onAbort = () => { void close(); };
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      assertNotAborted(signal);
      if (session) {
        clearTimeout(session.idleTimer);
        session.idleTimer = undefined;
        // An on-demand capture can arrive while idle cleanup is releasing the old slot.
        await session.closingPage;
      }
      if (session && !session.browser.isConnected()) {
        await close();
        closePromise = undefined;
        session = undefined;
      }
      if (session?.page && (session.page.isClosed() || session.mode !== mode || session.fov !== fov || session.width !== width || session.height !== height || session.includeHud !== (options.includeHud === true)
          || (!session.renewable && Date.now() - session.openedAtMs! >= LEGACY_SESSION_MS))) {
        await this.closePage(origin, session);
      }
      const fetcher = this.dependencies.fetcher ?? fetch;
      const healthStarted = performance.now();
      let health: ViewerHealth;
      try {
        const response = await fetcher(`${origin}/healthz`, {
          signal: AbortSignal.any([signal ?? new AbortController().signal, AbortSignal.timeout(Math.min(3_000, remaining(deadlineAtMs)))]),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        health = await response.json() as ViewerHealth;
      } catch (error) {
        assertNotAborted(signal);
        throw new VisualCaptureError('unavailable', '本地 viewer 健康检查失败', { cause: error });
      }
      if (!health.ok) throw new VisualCaptureError('unavailable', '本地 viewer 尚未就绪');
      const native = health.schemaVersion === 1 && health.mode === 'live_same_player_connection' && health.readOnly === true;
      if (native && (mode === 'overview' || mode === 'submap' || mode === 'godview' || options.fov !== undefined)) {
        throw new VisualCaptureError('unavailable', '当前原生观战支持 first、third、3dview 实景截图；坐标俯视/上帝视角/局部静态地图和自定义视野角度尚未接入。请改用这些实际视角，精确地形用 mc_scout 核对。');
      }
      // Native cameras keep their actual configured angle. Do not claim the
      // legacy default was applied when no explicit angle was requested.
      if (native) fov = undefined;
      const captureLane = Number.isInteger(health.maxCaptureSessions) && health.maxCaptureSessions! > 0;
      if (session?.page && session.captureLane !== captureLane) await this.closePage(origin, session);
      if (session?.page && session.renewable && !await this.renewLease(origin, session)) await this.closePage(origin, session);
      timings.healthMs = performance.now() - healthStarted;
      const ownsCaptureSlot = captureLane && !!session?.page && !session.page.isClosed();
      if (captureLane && !ownsCaptureSlot && (health.captureSessions ?? 0) >= health.maxCaptureSessions!) {
        throw new VisualCaptureError('busy', '独立截图连接正在使用，请稍后再试');
      }
      if (!captureLane && typeof health.viewers === 'number' && health.viewers >= (health.maxSessions ?? 2)) {
        throw new VisualCaptureError('busy', 'viewer 会话已满，无法建立截图连接');
      }
      if (!session) {
        const browserStarted = performance.now();
        const launchBrowser = this.dependencies.launchBrowser ?? (async () => {
          const { chromium } = await import('playwright-core');
          assertNotAborted(signal);
          if (this.generation !== generation) throw new VisualCaptureError('cancelled', 'viewer 截图已取消');
          return chromium.launch({
            executablePath: edgeExecutablePath(), headless: true, timeout: remaining(deadlineAtMs),
            args: ['--enable-webgl', '--use-gl=angle', '--enable-unsafe-swiftshader'],
          });
        });
        const browser = await launchBrowser();
        if (this.generation !== generation) {
          await browser.close().catch(() => undefined);
          throw new VisualCaptureError('cancelled', 'viewer 截图已取消');
        }
        session = { browser };
        this.sessions.set(origin, session);
        timings.browserMs = performance.now() - browserStarted;
        assertNotAborted(signal);
      }
      if (!session.page) {
        const pageStarted = performance.now();
        session.leaseKey = randomUUID();
        session.page = await session.browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1,
          ...(captureLane ? { extraHTTPHeaders: { ...(mode === 'submap' ? { 'x-mc-viewer-submap': '1' } : {}), ...(mode === 'godview' ? { 'x-mc-viewer-godview': '1' } : {}), 'x-mc-viewer-capture': '1', 'x-mc-viewer-capture-key': session.leaseKey } } : {}) });
        session.mode = mode; session.fov = fov; session.width = width; session.height = height;
        session.includeHud = options.includeHud === true;
        session.captureLane = captureLane;
        const pagePath = native && mode === 'first' ? '/?photo=1'
          : mode === 'overview' || mode === 'submap' || mode === 'godview' ? '/third/?photo=1' : fov === undefined ? `/${mode}/?photo=1`
          : `${mode === 'first' ? '/' : '/third/'}?photo=1&fov=${fov}`;
        const nearby = captureLane && !native ? (mode === 'submap' || mode === 'godview' ? '&distance=4' : '&distance=2') : '';
        await session.page.goto(`${origin}${pagePath}${nearby}${options.includeHud === true ? '' : '&clean=1'}`, { waitUntil: 'domcontentloaded', timeout: remaining(deadlineAtMs) });
        session.openedAtMs = Date.now();
        await session.page.addStyleTag({ content: 'body[data-cortico-capture-hide-hud="true"] *{visibility:hidden!important}body[data-cortico-capture-hide-hud="true"] canvas[data-cortico-capture-scene="true"]{visibility:visible!important}' });
        timings.pageMs = performance.now() - pageStarted;
      } else {
        timings.reusedPage = true;
      }
      const page = session.page!;
      if (captureLane && timings.reusedPage) await setCaptureRenderingPaused(page, false);
      const sceneStarted = performance.now();
      const state = await page.waitForFunction(viewerCaptureState, undefined, { polling: 100, timeout: remaining(deadlineAtMs) });
      const result = await state.jsonValue();
      await state.dispose();
      timings.sceneMs = performance.now() - sceneStarted;
      if (typeof result === 'string' && result.startsWith('error:')) {
        throw new VisualCaptureError(result.includes('连接已满') ? 'busy' : 'renderer', result.slice(6) || 'viewer 渲染失败');
      }
      if (fov !== undefined) {
        const actualFov = await page.evaluate(() =>
          (globalThis as unknown as { world?: { camera?: { fov?: number } } }).world?.camera?.fov);
        if (typeof actualFov !== 'number' || !Number.isFinite(actualFov) || Math.abs(actualFov - fov) > 0.1)
          throw new VisualCaptureError('renderer', '当前 viewer 未应用所请求的视野角度；请更新匹配可视化资源');
      }
      if (captureLane && !session.renewable && await this.renewLease(origin, session)) {
        session.renewable = true;
        const current = session;
        const leaseKey = session.leaseKey;
        session.leaseTimer = setInterval(() => {
          void this.renewLease(origin, current).then(ok => {
            if (!ok && current.leaseKey === leaseKey && this.sessions.get(origin) === current && !activeOrigins.has(origin)) {
              void this.closePage(origin, current);
            }
          });
        }, LEASE_INTERVAL_MS);
        session.leaseTimer.unref();
      }
      if (this.generation !== generation) throw new VisualCaptureError('cancelled', 'viewer 截图已取消');
      assertNotAborted(signal);
      await page.evaluate((hide: boolean) => {
        const document = (globalThis as unknown as { document: { body: { setAttribute(name: string, value: string): void } } }).document;
        document.body.setAttribute('data-cortico-capture-hide-hud', String(hide));
      }, !options.includeHud);
      const pngStarted = performance.now();
      const screenshotOptions = { type: 'png' as const, timeout: remaining(deadlineAtMs) };
      let png: Buffer;
      let overview: OverviewMetadata | undefined;
      let submap: SubmapMetadata | undefined;
      let godview: GodViewMetadata | undefined;
      if (mode === 'godview') {
        // Blueprint selectors belong to the world, not the renderer. Keep the
        // resolved blueprintPreview.anchor and rehearsal payload intact.
        const camera = normalizeGodViewInput(options.godview);
        if (!camera) throw new VisualCaptureError('renderer', '上帝视角参数无效');
        const sampled = options.sampleGodView?.();
        const { blueprint, anchor, ...godViewInput } = { ...camera, ...sampled, width, height };
        if ((blueprint || anchor) && !sampled?.bounds && !sampled?.blueprintPreview && !sampled?.rehearsal)
          throw new VisualCaptureError('renderer', '尚未解析蓝图及其锚点，无法拍摄指定工地');
        if (godViewInput.layout === 'compare' && !godViewInput.blueprintPreview)
          throw new VisualCaptureError('renderer', '缺少蓝图预览，无法对比设计和实景');
        const rendered = await page.evaluate((input: GodViewOptions) => {
          const capture = (globalThis as unknown as {
            __mcGodViewCapture?: (opts: GodViewOptions) => { png: string; metadata: GodViewMetadata };
          }).__mcGodViewCapture;
          if (!capture) throw new Error('当前 viewer 尚未升级上帝视角渲染模块；请更新匹配的共享可视化资源');
          return capture(input);
        }, godViewInput).catch(error => {
          throw new VisualCaptureError('renderer', `上帝视角渲染失败：${error instanceof Error ? error.message.slice(0, 240) : '未知错误'}`, { cause: error });
        });
        assertNotAborted(signal);
        remaining(deadlineAtMs);
        if (rendered.metadata?.schema !== 'mc-godview/v1'
          || rendered.metadata.source !== 'client-loaded-world'
          || rendered.metadata.width !== width || rendered.metadata.height !== height
          || !Array.isArray(rendered.metadata.panels) || rendered.metadata.panels.length === 0)
          throw new VisualCaptureError('renderer', '上帝视角协议版本不匹配；需要同版共享可视化资源');
        if (godViewInput.layout === 'compare' && rendered.metadata.hasBlueprintCompare !== true)
          throw new VisualCaptureError('renderer', '渲染器未生成蓝图对比画面，不能据此验收');
        if (!rendered.png.startsWith('data:image/png;base64,') || rendered.png.length > MAX_PNG_BYTES * 1.4)
          throw new VisualCaptureError('renderer', '上帝视角返回格式异常');
        png = Buffer.from(rendered.png.slice('data:image/png;base64,'.length), 'base64');
        godview = rendered.metadata;
      } else if (mode === 'submap') {
        const submapInput: SubmapOptions = { ...options.submap, ...options.sampleSubmap?.(), width, height };
        const rendered = await page.evaluate((input: SubmapOptions) => {
          const capture = (globalThis as unknown as {
            __mcSubmapCapture?: (opts: SubmapOptions) => { png: string; metadata: SubmapMetadata };
          }).__mcSubmapCapture;
          if (!capture) throw new Error('请升级匹配的 Viewer 以支持环视，或改用第一人称。');
          return capture(input);
        }, submapInput).catch(error => {
          throw new VisualCaptureError('renderer', `局部静态地图渲染失败：${error instanceof Error ? error.message.slice(0, 240) : '未知错误'}`, { cause: error });
        });
        assertNotAborted(signal);
        remaining(deadlineAtMs);
        if (rendered.metadata?.schema !== 'mc-submap/v1'
          || rendered.metadata.source !== 'client-loaded-world'
          || rendered.metadata.width !== width || rendered.metadata.height !== height
          || !Number.isFinite(rendered.metadata.span) || rendered.metadata.span < 16 || rendered.metadata.span > 256
          || !Array.isArray(rendered.metadata.cardinals) || rendered.metadata.cardinals.length !== 6
          || !rendered.metadata.cardinals.every(c => [c.horizontalFov, c.verticalFov].every(f => f === undefined || (Number.isFinite(f) && f > 0 && f < 180)))
          || rendered.metadata.layers !== 'seen-top-surfaces-and-eye-views'
          || !['north', 'east', 'up', 'south', 'west', 'down'].every(id => rendered.metadata.cardinals?.some(c => c.id === id))
          || rendered.metadata.player?.at?.length !== 3 || !rendered.metadata.player.at.every(Number.isFinite))
          throw new VisualCaptureError('renderer', '局部静态地图协议版本不匹配；需要同版共享可视化资源');
        if (!rendered.png.startsWith('data:image/png;base64,') || rendered.png.length > MAX_PNG_BYTES * 1.4)
          throw new VisualCaptureError('renderer', '局部静态地图返回格式异常');
        png = Buffer.from(rendered.png.slice('data:image/png;base64,'.length), 'base64');
        submap = rendered.metadata;
      } else if (mode === 'overview') {
        const rendered = await page.evaluate((input: OverviewOptions) => {
          const capture = (globalThis as unknown as { __mcOverviewCapture?: (input: OverviewOptions) => { png: string; metadata: OverviewMetadata } }).__mcOverviewCapture;
          if (!capture) throw new Error('当前 viewer 未提供坐标俯视功能；需要匹配的共享可视化资源');
          return capture(input);
        }, options.overview ?? {}).catch(error => {
          throw new VisualCaptureError('renderer', `俯视渲染失败：${error instanceof Error ? error.message.slice(0, 240) : '未知错误'}`, { cause: error });
        });
        assertNotAborted(signal);
        remaining(deadlineAtMs);
        if (rendered.metadata?.schema !== 'mc-overview/v3')
          throw new VisualCaptureError('renderer', '俯视图坐标协议版本不匹配；需要同版共享可视化资源');
        if (!rendered.png.startsWith('data:image/png;base64,') || rendered.png.length > MAX_PNG_BYTES * 1.4)
          throw new VisualCaptureError('renderer', '俯视图返回格式异常');
        png = Buffer.from(rendered.png.slice('data:image/png;base64,'.length), 'base64');
        overview = rendered.metadata;
      } else {
        png = options.includeHud ? await page.screenshot(screenshotOptions)
          : await page.locator('canvas[data-cortico-capture-scene="true"]').screenshot(screenshotOptions);
      }
      timings.pngMs = performance.now() - pngStarted;
      if (png.length === 0 || png.length > MAX_PNG_BYTES) throw new VisualCaptureError('renderer', 'viewer 截图大小异常');
      assertNotAborted(signal);
      if (this.generation !== generation) throw new VisualCaptureError('cancelled', 'viewer 截图已取消');
      if (captureLane) {
        const current = session;
        await setCaptureRenderingPaused(page, true);
        // Keep the browser ready for another capture without rendering an unused scene.
        current.idleTimer = setTimeout(() => { void this.closePage(origin, current); }, CAPTURE_PAGE_IDLE_MS);
        current.idleTimer.unref();
      } else {
        await this.closePage(origin, session);
      }
      return { png, mode, fov, width, height, capturedAt: godview?.capturedAt ?? submap?.capturedAt ?? overview?.capturedAt ?? new Date().toISOString(), viewerVersion: health.version,
        includesHud: options.includeHud === true, ...(overview ? { overview } : {}), ...(submap ? { submap } : {}), ...(godview ? { godview } : {}), timings };
    } catch (error) {
      await close();
      if (this.generation !== generation) throw new VisualCaptureError('cancelled', 'viewer 截图已取消', { cause: error });
      if (error instanceof VisualCaptureError) throw error;
      assertNotAborted(signal);
      if (Date.now() >= deadlineAtMs || (error instanceof Error && /Timeout/i.test(error.name))) {
        throw new VisualCaptureError('timeout', '等待 viewer 场景渲染超时', { cause: error });
      }
      throw new VisualCaptureError(session ? 'renderer' : 'browser', session ? 'viewer 场景截图失败' : '截图浏览器启动失败', { cause: error });
    } finally {
      signal?.removeEventListener('abort', onAbort);
      activeOrigins.delete(origin);
    }
  }

  warm(viewerUrl: string): Promise<void> {
    const origin = localViewerOrigin(viewerUrl);
    const current = this.warming.get(origin);
    if (current) return current;
    const pending = this.capture({ viewerUrl, timeoutMs: 25_000 }).then(() => undefined).finally(() => {
      if (this.warming.get(origin) === pending) this.warming.delete(origin);
    });
    this.warming.set(origin, pending);
    return pending;
  }

  async stop(): Promise<void> {
    this.generation++;
    await Promise.all([...this.sessions.keys()].map(origin => this.closeSession(origin)));
  }

  private async renewLease(origin: string, session: CaptureSession): Promise<boolean> {
    if (!session.leaseKey || !session.page || session.page.isClosed()) return false;
    try {
      const response = await (this.dependencies.fetcher ?? fetch)(`${origin}/capture-lease`, {
        headers: { 'x-mc-viewer-capture': '1', 'x-mc-viewer-capture-key': session.leaseKey },
        signal: AbortSignal.timeout(3_000),
      });
      return response.ok;
    } catch { return false; }
  }

  private async closePage(origin: string, session: CaptureSession): Promise<void> {
    clearTimeout(session.idleTimer);
    session.idleTimer = undefined;
    clearInterval(session.leaseTimer);
    session.leaseTimer = undefined;
    if (session.closingPage) return session.closingPage;
    const { page, leaseKey } = session;
    if (!page) return;
    const releaseLease = session.captureLane && session.renewable && leaseKey;
    session.page = undefined;
    session.leaseKey = undefined;
    session.renewable = false;
    session.closingPage = (async () => {
      // Release the keyed slot before closing the page because socket disconnect can lag.
      if (releaseLease) {
        try {
          await (this.dependencies.fetcher ?? fetch)(`${origin}/capture-lease`, {
            method: 'DELETE', headers: { 'x-mc-viewer-capture': '1', 'x-mc-viewer-capture-key': leaseKey },
            signal: AbortSignal.timeout(3_000),
          });
        } catch { /* Page closure still disconnects an unavailable or legacy viewer. */ }
      }
      await page.close().catch(() => undefined);
    })();
    try { await session.closingPage; }
    finally { session.closingPage = undefined; }
  }

  private async closeSession(origin: string): Promise<void> {
    const session = this.sessions.get(origin);
    if (!session) return;
    this.sessions.delete(origin);
    await this.closePage(origin, session);
    await session.browser.close().catch(() => undefined);
  }
}

const captureManager = new MinecraftViewCaptureManager();

export async function closeMinecraftViewCapture(): Promise<void> {
  await captureManager.stop();
}

export function warmMinecraftViewCapture(viewerUrl: string): Promise<void> {
  return captureManager.warm(viewerUrl);
}

export async function captureMinecraftView(
  options: MinecraftViewCaptureOptions,
  dependencies: CaptureDependencies = {},
): Promise<MinecraftViewCapture> {
  const manager = Object.keys(dependencies).length > 0 ? new MinecraftViewCaptureManager(dependencies) : captureManager;
  try {
    return await manager.capture(options);
  } finally {
    if (manager !== captureManager) await manager.stop();
  }
}
