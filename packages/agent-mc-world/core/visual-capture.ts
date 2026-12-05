/** Capture the current read-only Minecraft viewer scene for visual inspection. */
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { overviewArgumentError, type OverviewOptions, type OverviewMetadata } from './visual-overview.ts';
import { visualFov } from './visual-fov.ts';

export type MinecraftViewMode = 'first' | 'third' | '3dview' | 'dungeon' | 'overview' | 'submap';

export interface SubmapHudOptions {
  biome?: string;
  medium?: string;
  health?: number | null;
  food?: number | null;
  yaw?: number | null;
  goal?: { at: [number, number] | [number, number, number]; label?: string } | null;
  clearances?: { north?: string; east?: string; south?: string; west?: string; up?: string; down?: string };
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
  cardinals: Array<{ id: 'north' | 'east' | 'south' | 'west' | 'up' | 'down'; label: string; viewport: { x: number; y: number; width: number; height: number } }>;
  source: 'client-loaded-world' | 'fallback-compositor';
}

export interface MinecraftViewCaptureOptions {
  viewerUrl: string;
  mode?: MinecraftViewMode;
  fov?: number;
  overview?: OverviewOptions;
  submap?: SubmapOptions;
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
const SUBMAP_DEFAULT_WIDTH = 1008;
const SUBMAP_DEFAULT_HEIGHT = 504;
const DEFAULT_TIMEOUT_MS = 18_000;
const MAX_PNG_BYTES = 12 * 1024 * 1024;
const LEGACY_SESSION_MS = 50_000;
const LEASE_INTERVAL_MS = 15_000;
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
    if (!['first', 'third', '3dview', 'overview', 'submap'].includes(mode)) throw new RangeError('invalid Minecraft view mode');
    let fov = visualFov(mode, options.fov);
    const overviewError = overviewArgumentError(mode, options.overview, options.includeHud);
    if (overviewError) throw new RangeError(overviewError);
    if (mode === 'submap' && options.includeHud === true) {
      throw new RangeError('submap 不支持 include_hud；状态栏与坐标标注始终包含在图中');
    }
    const width = viewportDimension(options.width, mode === 'submap' ? SUBMAP_DEFAULT_WIDTH : DEFAULT_WIDTH, 640, 1920);
    const height = viewportDimension(options.height, mode === 'submap' ? SUBMAP_DEFAULT_HEIGHT : DEFAULT_HEIGHT, 360, 1080);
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
      if (native && (mode === 'overview' || mode === 'submap' || options.fov !== undefined)) {
        throw new VisualCaptureError('unavailable', '当前原生观战支持 first、third、3dview 实景截图；坐标俯视/局部静态地图和自定义视野角度尚未接入。请改用这些实际视角，精确地形用 mc_scout 核对。');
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
          ...(captureLane ? { extraHTTPHeaders: { 'x-mc-viewer-capture': '1', 'x-mc-viewer-capture-key': session.leaseKey } } : {}) });
        session.mode = mode; session.fov = fov; session.width = width; session.height = height;
        session.includeHud = options.includeHud === true;
        session.captureLane = captureLane;
        const pagePath = native && mode === 'first' ? '/?photo=1'
          : mode === 'overview' || mode === 'submap' ? '/third/?photo=1' : fov === undefined ? `/${mode}/?photo=1`
          : `${mode === 'first' ? '/' : '/third/'}?photo=1&fov=${fov}`;
        const nearby = captureLane && !native ? (mode === 'submap' ? '&distance=3' : '&distance=2') : '';
        await session.page.goto(`${origin}${pagePath}${nearby}${options.includeHud === true ? '' : '&clean=1'}`, { waitUntil: 'domcontentloaded', timeout: remaining(deadlineAtMs) });
        session.openedAtMs = Date.now();
        await session.page.addStyleTag({ content: 'body[data-cortico-capture-hide-hud="true"] *{visibility:hidden!important}body[data-cortico-capture-hide-hud="true"] canvas[data-cortico-capture-scene="true"]{visibility:visible!important}' });
        timings.pageMs = performance.now() - pageStarted;
      } else {
        timings.reusedPage = true;
      }
      const page = session.page!;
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
            if (!ok && current.leaseKey === leaseKey && this.sessions.get(origin) === current) void this.closePage(origin, current);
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
      if (mode === 'submap') {
        const submapInput: SubmapOptions = { ...(options.submap ?? {}), width, height };
        const rendered = await page.evaluate(async (input: SubmapOptions) => {
          const g = globalThis as unknown as {
            __mcSubmapCapture?: (opts: SubmapOptions) => { png: string; metadata: SubmapMetadata };
            __mcOverviewCapture?: (opts: OverviewOptions) => { png: string; metadata: OverviewMetadata };
            world?: any;
            document: any;
            Image: any;
            innerWidth: number;
            innerHeight: number;
          };
          if (typeof g.__mcSubmapCapture === 'function') {
            return g.__mcSubmapCapture(input);
          }
          // Fallback compositor for already-running viewer bundles that expose __mcOverviewCapture + world.camera.
          if (typeof g.__mcOverviewCapture !== 'function' || !g.world?.renderer || !g.world?.camera?.clone) {
            throw new Error('当前 viewer 未提供局部静态地图渲染接口（需 __mcSubmapCapture 或 __mcOverviewCapture）');
          }
          const W = input.width ?? 1008;
          const H = input.height ?? 504;
          const span = typeof input.span === 'number' && Number.isFinite(input.span) ? input.span : 64;
          const fovDeg = typeof input.fov === 'number' && Number.isFinite(input.fov) ? input.fov : 88;
          const eyeHeight = typeof input.eyeHeight === 'number' && Number.isFinite(input.eyeHeight) ? input.eyeHeight : 1.62;
          const pitchDeg = typeof input.pitchDeg === 'number' && Number.isFinite(input.pitchDeg) ? input.pitchDeg : -6;
          const hud = input.hud ?? {};

          const headerH = 34;
          const gap = 4;
          const bodyY = headerH;
          const bodyH = H - headerH;
          const bevW = Math.min(bodyH, Math.floor(W * 0.43));
          const rightX = bevW + gap;
          const rightW = W - rightX;
          const colW = Math.floor((rightW - 2 * gap) / 3);
          const lastColW = rightW - 2 * colW - 2 * gap;
          const tileH = Math.floor((bodyH - gap) / 2);
          const bottomH = bodyH - tileH - gap;
          const cardinals = [
            { id: 'north' as const, label: '北(-Z)', dx: 0, dy: 0, dz: -1, up: [0, 1, 0] as const, vertical: false, color: '#60efff', x: rightX, y: bodyY, width: colW, height: tileH },
            { id: 'east' as const, label: '东(+X)', dx: 1, dy: 0, dz: 0, up: [0, 1, 0] as const, vertical: false, color: '#ffd166', x: rightX + colW + gap, y: bodyY, width: colW, height: tileH },
            { id: 'up' as const, label: '上(+Y)', dx: 0, dy: 1, dz: 0, up: [0, 0, 1] as const, vertical: true, color: '#7cf29c', x: rightX + 2 * (colW + gap), y: bodyY, width: lastColW, height: tileH },
            { id: 'south' as const, label: '南(+Z)', dx: 0, dy: 0, dz: 1, up: [0, 1, 0] as const, vertical: false, color: '#ff9f68', x: rightX, y: bodyY + tileH + gap, width: colW, height: bottomH },
            { id: 'west' as const, label: '西(-X)', dx: -1, dy: 0, dz: 0, up: [0, 1, 0] as const, vertical: false, color: '#c4a7ff', x: rightX + colW + gap, y: bodyY + tileH + gap, width: colW, height: bottomH },
            { id: 'down' as const, label: '下(-Y)', dx: 0, dy: -1, dz: 0, up: [0, 0, -1] as const, vertical: true, color: '#f497da', x: rightX + 2 * (colW + gap), y: bodyY + tileH + gap, width: lastColW, height: bottomH },
          ];

          // 1) Capture clean top-down orthographic BEV via existing __mcOverviewCapture and crop below its top X ticks.
          const ovW = Math.max(640, g.innerWidth || W);
          const ovH = Math.max(360, g.innerHeight || H);
          const cropTop = 58;
          const cropBottom = ovH - 36;
          const cropSize = Math.max(220, Math.min(ovW - 140, cropBottom - cropTop));
          const cropX = Math.floor((ovW - cropSize) / 2);
          const cropY = cropTop + Math.floor((cropBottom - cropTop - cropSize) / 2);
          const ovSpan = Math.min(2048, Math.max(16, span * (ovW / cropSize)));
          const gridInterval = input.grid === 'auto' || input.grid === undefined ? (span <= 48 ? 8 : 16) : input.grid;
          const ovMarkers = [...(input.markers ?? []).slice(0, 16)];
          const rawGoal = hud.goal?.at;
          const overviewRes = g.__mcOverviewCapture({
            center: input.center,
            span: ovSpan,
            grid: gridInterval,
            labels: input.labels ?? 'ids',
            ...(ovMarkers.length ? { markers: ovMarkers } : {}),
          });
          const ovMeta = overviewRes.metadata;
          const pos = ovMeta.player.at;
          const goalAt: [number, number, number] | null = Array.isArray(rawGoal) && rawGoal.length >= 2
            ? [rawGoal[0], rawGoal.length === 3 ? rawGoal[1] : pos[1], rawGoal.length === 3 ? rawGoal[2] : rawGoal[1]]
            : null;
          const img = new g.Image();
          img.src = overviewRes.png;
          await img.decode();

          const canvas = g.document.createElement('canvas');
          canvas.width = W;
          canvas.height = H;
          const ctx = canvas.getContext('2d');
          if (!ctx) throw new Error('submap canvas unavailable');
          ctx.fillStyle = '#081018';
          ctx.fillRect(0, 0, W, H);

          // Draw center-cropped BEV into left panel with exact 1:1 world scale
          ctx.drawImage(img, cropX, cropY, cropSize, cropSize, 0, bodyY, bevW, bodyH);

          const ovBounds = ovMeta.bounds;
          const minX = ovBounds.minX + (cropX / ovW) * (ovBounds.maxX - ovBounds.minX);
          const maxX = ovBounds.minX + ((cropX + cropSize) / ovW) * (ovBounds.maxX - ovBounds.minX);
          const minZ = ovBounds.minZ + (cropY / ovH) * (ovBounds.maxZ - ovBounds.minZ);
          const maxZ = ovBounds.minZ + ((cropY + cropSize) / ovH) * (ovBounds.maxZ - ovBounds.minZ);
          const projectBev = (pt: [number, number, number]) => {
            const x = ((pt[0] - minX) / (maxX - minX)) * bevW;
            const y = bodyY + ((pt[2] - minZ) / (maxZ - minZ)) * bodyH;
            return { pixel: [x, y] as [number, number], inFrame: x >= 0 && x <= bevW && y >= bodyY && y <= bodyY + bodyH };
          };
          const drawBadge = (text: string, x: number, y: number, fg = '#ffffff', bg = 'rgba(7,16,24,0.86)', maxW = 300) => {
            if (!text) return;
            ctx.save();
            ctx.font = 'bold 12px "Segoe UI", "Microsoft YaHei", sans-serif';
            ctx.textBaseline = 'top';
            let out = text;
            while (ctx.measureText(out).width + 10 > maxW && out.length > 2) out = out.slice(0, -2) + '…';
            const bw = ctx.measureText(out).width + 10;
            ctx.fillStyle = bg;
            ctx.fillRect(x, y, bw, 19);
            ctx.fillStyle = fg;
            ctx.fillText(out, x + 5, y + 3);
            ctx.restore();
          };

          // BEV axis ticks + compass pill
          ctx.save();
          ctx.font = 'bold 11px "Segoe UI", monospace';
          ctx.fillStyle = 'rgba(7,16,24,0.78)';
          const tickStep = gridInterval || 16;
          for (let wx = Math.ceil(minX / tickStep) * tickStep; wx <= maxX; wx += tickStep) {
            const px = ((wx - minX) / (maxX - minX)) * bevW;
            if (px > 34 && px < bevW - 34) {
              ctx.fillStyle = 'rgba(7,16,24,0.76)';
              ctx.fillRect(px - 18, bodyY + bodyH - 18, 36, 15);
              ctx.fillStyle = '#bfe9ff';
              ctx.textAlign = 'center';
              ctx.fillText(String(wx), px, bodyY + bodyH - 6);
            }
          }
          for (let wz = Math.ceil(minZ / tickStep) * tickStep; wz <= maxZ; wz += tickStep) {
            const py = bodyY + ((wz - minZ) / (maxZ - minZ)) * bodyH;
            if (py > bodyY + 32 && py < bodyY + bodyH - 28) {
              ctx.fillStyle = 'rgba(7,16,24,0.76)';
              ctx.fillRect(3, py - 8, 36, 15);
              ctx.fillStyle = '#bfe9ff';
              ctx.textAlign = 'left';
              ctx.fillText(String(wz), 5, py + 4);
            }
          }
          ctx.restore();
          drawBadge(`BEV 俯视 ${Math.round(span)}×${Math.round(span)}m · 北-Z↑ 东+X→ · 格${tickStep}m`, 6, bodyY + 6, '#e6f7ff', 'rgba(7,16,24,0.84)', bevW - 12);

          // SELF facing arrow + GOAL dashed vector on BEV
          const selfProj = projectBev(pos);
          const yaw = typeof hud.yaw === 'number' && Number.isFinite(hud.yaw) ? hud.yaw : null;
          let facingCardinal: 'north' | 'east' | 'south' | 'west' | null = null;
          if (yaw !== null) {
            const fdx = -Math.sin(yaw);
            const fdz = -Math.cos(yaw);
            let bestDot = -Infinity;
            for (const c of cardinals) {
              if (c.vertical) continue;
              const dot = fdx * c.dx + fdz * c.dz;
              if (dot > bestDot) { bestDot = dot; facingCardinal = c.id as 'north' | 'east' | 'south' | 'west'; }
            }
            if (selfProj.inFrame) {
              const [px, py] = selfProj.pixel;
              const ex = px + fdx * 24;
              const ey = py + fdz * 24;
              ctx.save();
              ctx.strokeStyle = '#65f2e5';
              ctx.fillStyle = '#65f2e5';
              ctx.lineWidth = 2.5;
              ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(ex, ey); ctx.stroke();
              const ang = Math.atan2(ey - py, ex - px);
              ctx.beginPath();
              ctx.moveTo(ex, ey);
              ctx.lineTo(ex - 7 * Math.cos(ang - 0.5), ey - 7 * Math.sin(ang - 0.5));
              ctx.lineTo(ex - 7 * Math.cos(ang + 0.5), ey - 7 * Math.sin(ang + 0.5));
              ctx.closePath(); ctx.fill();
              ctx.beginPath(); ctx.arc(px, py, 4.5, 0, Math.PI * 2); ctx.fill();
              ctx.restore();
            }
          }
          if (selfProj.inFrame && goalAt) {
            const gp = projectBev(goalAt);
            const [px, py] = selfProj.pixel;
            let [gx, gy] = gp.pixel;
            if (!gp.inFrame) {
              const dx = gx - px; const dy = gy - py;
              const s = Math.min(
                dx > 0 ? (bevW - 14 - px) / dx : dx < 0 ? (14 - px) / dx : Infinity,
                dy > 0 ? (bodyY + bodyH - 14 - py) / dy : dy < 0 ? (bodyY + 14 - py) / dy : Infinity,
              );
              if (Number.isFinite(s) && s > 0) { gx = px + dx * s; gy = py + dy * s; }
            }
            ctx.save();
            ctx.strokeStyle = '#ffbe55'; ctx.lineWidth = 2; ctx.setLineDash([6, 4]);
            ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(gx, gy); ctx.stroke();
            ctx.setLineDash([]); ctx.fillStyle = '#ffbe55';
            ctx.beginPath(); ctx.arc(gx, gy, 5, 0, Math.PI * 2); ctx.fill();
            ctx.restore();
          }
          ctx.save();
          ctx.strokeStyle = 'rgba(255,255,255,0.22)';
          ctx.lineWidth = 1;
          ctx.strokeRect(0.5, bodyY + 0.5, bevW - 1, bodyH - 1);
          ctx.restore();

          // 2) Render 4 fixed cardinal eye-level tiles using world.camera.clone()
          // Mark offscreenTerrain=true so installRenderedCameraFollow does not overwrite our cardinal camera pose!
          const world = g.world;
          const origin = world.sceneOrigin;
          const oldCam = world.camera;
          const oldPos = { ...world.cameraWorldPos };
          const oldOrigin = [origin.x, origin.y, origin.z];
          const oldSmartCull = world.reactiveDebugParams?.smartCull;
          const oldOnRender = world.onRender;
          const oldEntityRender = world.entities?.render;
          const selfCandidates = new Set<any>();
          if (world.entities?.playerEntity) selfCandidates.add(world.entities.playerEntity);
          for (const ent of Object.values(world.entities?.entities ?? {}) as any[]) {
            if (!ent) continue;
            const wp = origin.getWorldPosition?.(ent);
            if (wp && Math.hypot(wp.x - pos[0], wp.z - pos[2]) < 1.8 && Math.abs(wp.y - pos[1]) < 2.6) {
              selfCandidates.add(ent);
            }
          }
          const detachedSelf = [...selfCandidates]
            .filter((obj) => obj?.parent)
            .map((obj) => ({ obj, parent: obj.parent, index: obj.parent.children.indexOf(obj) }));
          try {
            for (const { obj, parent } of detachedSelf) parent.remove(obj);
            if (world.entities) world.entities.render = () => {};
            world.onRender = [];
            if (world.reactiveDebugParams) world.reactiveDebugParams.smartCull = false;
            const eye = [pos[0], pos[1] + eyeHeight, pos[2]];
            const lookDy = Math.tan((pitchDeg * Math.PI) / 180) * 16;
            origin.update(eye[0], eye[1], eye[2]);
            for (const tile of cardinals) {
              const cam = oldCam.clone();
              cam.userData = { ...(cam.userData ?? {}), offscreenTerrain: true };
              cam.fov = tile.vertical ? Math.min(105, Math.max(fovDeg, 95)) : fovDeg;
              cam.aspect = tile.width / tile.height;
              cam.near = 0.1;
              cam.far = 180;
              cam.position.set(origin.toSceneX(eye[0]), origin.toSceneY(eye[1]), origin.toSceneZ(eye[2]));
              cam.up.set(tile.up[0], tile.up[1], tile.up[2]);
              const tx = tile.vertical ? eye[0] : eye[0] + tile.dx * 16;
              const ty = tile.vertical ? eye[1] + tile.dy * 16 : eye[1] + lookDy;
              const tz = tile.vertical ? eye[2] : eye[2] + tile.dz * 16;
              cam.lookAt(origin.toSceneX(tx), origin.toSceneY(ty), origin.toSceneZ(tz));
              cam.updateProjectionMatrix();
              cam.updateMatrixWorld(true);
              world.camera = cam;
              Object.assign(world.cameraWorldPos, { x: eye[0], y: eye[1], z: eye[2] });
              world.render();
              ctx.drawImage(world.renderer.domElement, tile.x, tile.y, tile.width, tile.height);
              const isFacing = facingCardinal === tile.id;
              ctx.save();
              ctx.strokeStyle = isFacing ? tile.color : 'rgba(255,255,255,0.22)';
              ctx.lineWidth = isFacing ? 2.5 : 1;
              ctx.strokeRect(tile.x + 1, tile.y + 1, tile.width - 2, tile.height - 2);
              ctx.restore();
              const cl = hud.clearances?.[tile.id] ?? '';
              drawBadge(`${tile.label}${isFacing ? ' ▲面朝' : ''}${cl ? ' · ' + cl : ''}`, tile.x + 6, tile.y + 6, tile.color, 'rgba(7,16,24,0.86)', tile.width - 12);
            }
          } finally {
            world.camera = oldCam;
            Object.assign(world.cameraWorldPos, oldPos);
            origin.update(oldOrigin[0], oldOrigin[1], oldOrigin[2]);
            if (world.reactiveDebugParams) world.reactiveDebugParams.smartCull = oldSmartCull;
            if (world.entities) world.entities.render = oldEntityRender;
            world.onRender = oldOnRender;
            for (const { obj, parent, index } of detachedSelf) {
              if (obj.parent === parent) continue;
              parent.add(obj);
              parent.children.splice(parent.children.indexOf(obj), 1);
              parent.children.splice(index, 0, obj);
            }
            world.render();
          }

          // 3) Top ground-truth status bar
          ctx.save();
          ctx.fillStyle = '#09131d';
          ctx.fillRect(0, 0, W, headerH);
          ctx.strokeStyle = '#254058';
          ctx.beginPath(); ctx.moveTo(0, headerH - 0.5); ctx.lineTo(W, headerH - 0.5); ctx.stroke();
          const dimMap: Record<string, string> = { overworld: '主世界', the_nether: '下界', the_end: '末地' };
          const rawDim = String(ovMeta.dimension ?? '').replace(/^minecraft:/, '');
          const dimText = dimMap[rawDim] ?? (rawDim || '当前世界');
          const bits = [
            '局部静态地图 Submap',
            `${dimText}${hud.biome ? '/' + hud.biome : ''}`,
            `XYZ (${Math.round(pos[0])}, ${Math.round(pos[1])}, ${Math.round(pos[2])})`,
          ];
          if (hud.medium) bits.push(hud.medium);
          if (hud.health != null || hud.food != null) bits.push(`HP ${hud.health ?? '?'}/20 饱食 ${hud.food ?? '?'}/20`);
          if (goalAt) {
            const dist = Math.round(Math.hypot(goalAt[0] - pos[0], goalAt[2] - pos[2]));
            bits.push(`${hud.goal?.label || '目标'}[${Math.round(goalAt[0])},${Math.round(goalAt[2])}] ${dist}m`);
          }
          ctx.font = 'bold 14px "Segoe UI", "Microsoft YaHei", sans-serif';
          ctx.fillStyle = '#dff5ff';
          ctx.textBaseline = 'middle';
          ctx.fillText(bits.join('  |  '), 10, headerH / 2, W - 20);
          ctx.restore();

          return {
            png: canvas.toDataURL('image/png'),
            metadata: {
              schema: 'mc-submap/v1' as const,
              capturedAt: new Date().toISOString(),
              dimension: ovMeta.dimension ?? null,
              width: W,
              height: H,
              span,
              grid: tickStep,
              north: '-Z' as const,
              right: '+X' as const,
              bounds: { minX, maxX, minZ, maxZ },
              coverage: ovMeta.coverage,
              player: { at: pos, pixel: selfProj.pixel, inFrame: selfProj.inFrame },
              facingCardinal,
              cardinals: cardinals.map(c => ({ id: c.id, label: c.label, viewport: { x: c.x, y: c.y, width: c.width, height: c.height } })),
              source: 'fallback-compositor' as const,
            },
          };
        }, submapInput).catch(error => {
          throw new VisualCaptureError('renderer', `局部静态地图渲染失败：${error instanceof Error ? error.message.slice(0, 240) : '未知错误'}`, { cause: error });
        });
        assertNotAborted(signal);
        remaining(deadlineAtMs);
        if (rendered.metadata?.schema !== 'mc-submap/v1')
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
      if (!captureLane) await this.closePage(origin, session);
      return { png, mode, fov, width, height, capturedAt: submap?.capturedAt ?? overview?.capturedAt ?? new Date().toISOString(), viewerVersion: health.version,
        includesHud: options.includeHud === true, ...(overview ? { overview } : {}), ...(submap ? { submap } : {}), timings };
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
    clearInterval(session.leaseTimer);
    session.leaseTimer = undefined;
    const page = session.page;
    const leaseKey = session.leaseKey;
    const releaseLease = page && session.captureLane && session.renewable && leaseKey;
    session.page = undefined;
    session.leaseKey = undefined;
    session.renewable = false;
    // A page close can return before its socket disconnect reaches the server. Release the
    // keyed slot first so an immediate viewpoint change cannot collide with our own connection.
    if (releaseLease) {
      try {
        await (this.dependencies.fetcher ?? fetch)(`${origin}/capture-lease`, {
          method: 'DELETE', headers: { 'x-mc-viewer-capture': '1', 'x-mc-viewer-capture-key': leaseKey },
          signal: AbortSignal.timeout(3_000),
        });
      } catch { /* Page closure still disconnects an unavailable or legacy viewer. */ }
    }
    await page?.close().catch(() => undefined);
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
