import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createConnection } from 'node:net';
import { delimiter, dirname } from 'node:path';
import type { SimpleVoiceChatConfig } from './simple-voice-chat-lane.ts';

export type SvcAsrMode = 'auto' | 'managed' | 'external' | 'off';

export interface SimpleVoiceChatAsrConfig {
  mode?: SvcAsrMode;
  /** wav-http is an existing local service only. Never spawn a Whisper process for this protocol. */
  protocol?: 'whisper' | 'wav-http';
  executable?: string;
  model?: string;
  host?: string;
  port?: number;
  language?: string;
  threads?: number;
  convert?: boolean;
  extraPath?: readonly string[];
  cwd?: string;
  extraArgs?: readonly string[];
  startupTimeoutMs?: number;
  requestTimeoutMs?: number;
  healthUrl?: string;
}

export type SvcAsrState = 'idle' | 'starting' | 'running' | 'adopted-external' | 'error' | 'stopped';

export interface SvcAsrStatus {
  mode: SvcAsrMode;
  state: SvcAsrState;
  owned: boolean;
  endpoint: string | null;
  healthUrl: string | null;
  pid: number | null;
  restarts: number;
  consecutiveErrors: number;
  lastError: string | null;
  startedAt: string | null;
}

export interface SvcAsrDiagnostic {
  level: 'info' | 'warn' | 'debug';
  event: string;
  msg: string;
  data?: Record<string, unknown>;
}

export interface ResolvedSvcAsrPlan {
  signature: string;
  mode: SvcAsrMode;
  hearingEnabled: boolean;
  endpoint: string | null;
  healthUrl: string | null;
  canSpawnLocal: boolean;
  executable: string;
  model: string;
  host: string;
  port: number;
  language: string;
  threads: number;
  convert: boolean;
  extraPath: string[];
  cwd: string;
  extraArgs: string[];
  startupTimeoutMs: number;
  requestTimeoutMs: number;
}

export interface SvcAsrSpawnOptions {
  cwd?: string;
  env: NodeJS.ProcessEnv;
}

export interface SvcAsrProcessLike {
  readonly pid?: number;
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
  readonly stdout: NodeJS.ReadableStream | null;
  readonly stderr: NodeJS.ReadableStream | null;
  kill(signal?: NodeJS.Signals | number): boolean;
  on(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): this;
  on(event: 'error', listener: (err: Error) => void): this;
  once(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): this;
  removeListener(event: 'exit' | 'error', listener: (...args: any[]) => void): this;
}

export interface SvcAsrManagerOptions {
  onDiagnostic?: (diag: SvcAsrDiagnostic) => void;
  spawnProcess?: (executable: string, args: string[], options: SvcAsrSpawnOptions) => SvcAsrProcessLike;
  probeHealth?: (url: string, signal: AbortSignal) => Promise<boolean>;
  probePort?: (host: string, port: number, signal: AbortSignal) => Promise<boolean>;
  fileExists?: (filePath: string) => boolean;
  killTree?: (child: SvcAsrProcessLike) => Promise<void>;
  now?: () => number;
  backoffMs?: readonly number[];
  pollIntervalMs?: number;
}

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 8790;
const DEFAULT_LANGUAGE = 'zh';
const DEFAULT_THREADS = 8;
const DEFAULT_STARTUP_TIMEOUT_MS = 30_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 25_000;
const DEFAULT_BACKOFF_MS = [2_000, 5_000, 10_000] as const;
const RESTART_WINDOW_MS = 5 * 60_000;
const MAX_RESTARTS_IN_WINDOW = 5;
const SELF_HEAL_ERROR_THRESHOLD = 3;
const SELF_HEAL_COOLDOWN_MS = 30_000;
const MAX_LOG_TAIL_CHARS = 2_000;
const localStartups = new Map<number, Promise<string | null>>();

function trimOr(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value.trim() : fallback;
}

function positiveInt(value: unknown, fallback: number, max = 2_147_483_647): number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= max ? value : fallback;
}

export function isLoopbackHost(host: string): boolean {
  const bare = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return bare === '127.0.0.1' || bare === 'localhost' || bare === '::1';
}

function formatUrlHost(host: string): string {
  const bare = host.trim().replace(/^\[|\]$/g, '');
  return bare.includes(':') ? `[${bare}]` : bare;
}

function parseHttpUrl(raw: string): URL | null {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed : null;
  } catch {
    return null;
  }
}

function diagnosticUrl(raw: string | null): string | null {
  if (!raw) return null;
  const url = parseHttpUrl(raw);
  return url ? url.origin + url.pathname : null;
}

export function resolveSvcAsrPlan(cfg: SimpleVoiceChatConfig): ResolvedSvcAsrPlan {
  const asr = cfg.asr ?? {};
  const rawMode = asr.mode;
  const mode: SvcAsrMode = asr.protocol === 'wav-http' && rawMode !== 'off' ? 'external' :
    rawMode === 'managed' || rawMode === 'external' || rawMode === 'off' ? rawMode : 'auto';
  const executable = trimOr(asr.executable);
  const model = trimOr(asr.model);
  const language = trimOr(asr.language, DEFAULT_LANGUAGE) || DEFAULT_LANGUAGE;
  const threads = positiveInt(asr.threads, DEFAULT_THREADS);
  const convert = asr.convert === true;
  const extraPath = Array.isArray(asr.extraPath) ? asr.extraPath.map((p) => trimOr(p)).filter(Boolean) : [];
  const extraArgs = Array.isArray(asr.extraArgs) ? asr.extraArgs.map((a) => trimOr(a)).filter(Boolean) : [];
  const explicitCwd = trimOr(asr.cwd);
  const cwd = explicitCwd || (executable ? dirname(executable) : '');
  const startupTimeoutMs = positiveInt(asr.startupTimeoutMs, DEFAULT_STARTUP_TIMEOUT_MS);
  const requestTimeoutMs = positiveInt(asr.requestTimeoutMs, DEFAULT_REQUEST_TIMEOUT_MS);

  if (!cfg.enabled || mode === 'off') {
    const planBase = { mode, hearingEnabled: false, endpoint: null, healthUrl: null, canSpawnLocal: false };
    return {
      ...planBase,
      signature: JSON.stringify(planBase),
      executable,
      model,
      host: trimOr(asr.host, DEFAULT_HOST) || DEFAULT_HOST,
      port: positiveInt(asr.port, DEFAULT_PORT, 65535),
      language,
      threads,
      convert,
      extraPath,
      cwd,
      extraArgs,
      startupTimeoutMs,
      requestTimeoutMs,
    };
  }

  const explicitEndpoint = trimOr(cfg.transcriptionEndpoint);
  const parsedEndpoint = explicitEndpoint ? parseHttpUrl(explicitEndpoint) : null;
  const parsedPort = parsedEndpoint
    ? parsedEndpoint.port
      ? Number(parsedEndpoint.port)
      : parsedEndpoint.protocol === 'https:'
        ? 443
        : 80
    : DEFAULT_PORT;
  const explicitLoopbackHost = parsedEndpoint && isLoopbackHost(parsedEndpoint.hostname) ? parsedEndpoint.hostname : '';

  const host = (trimOr(asr.host) || explicitLoopbackHost || DEFAULT_HOST).replace(/^\[|\]$/g, '');
  const port = positiveInt(asr.port, explicitLoopbackHost ? parsedPort : DEFAULT_PORT, 65535);

  const canDeriveLocalEndpoint = mode !== 'external' && Boolean(executable && model);
  const localOrigin = isLoopbackHost(host) ? new URL(`http://${formatUrlHost(host)}:${port}`).origin : null;
  const candidateEndpoint = explicitEndpoint || (canDeriveLocalEndpoint && localOrigin ? `${localOrigin}/inference` : '');
  const endpointUrl = parseHttpUrl(candidateEndpoint);
  const endpoint = endpointUrl && (asr.protocol !== 'wav-http' ||
    (endpointUrl.protocol === 'http:' && isLoopbackHost(endpointUrl.hostname) && !endpointUrl.username
      && !endpointUrl.password && !endpointUrl.search && !endpointUrl.hash)) ? candidateEndpoint : null;
  const explicitHealth = trimOr(asr.healthUrl);
  const healthUrl = explicitHealth ? parseHttpUrl(explicitHealth)?.toString() ?? null
    : endpointUrl ? new URL('/health', endpointUrl).toString() : null;

  const hasBindingOverride = extraArgs.some((arg) => /^--(?:host|port)(?:=|$)/.test(arg));
  const canSpawnLocal =
    mode !== 'external' && Boolean(executable && model) && localOrigin !== null
    && endpointUrl?.origin === localOrigin && parseHttpUrl(healthUrl ?? '')?.origin === localOrigin
    && !hasBindingOverride;
  const hearingEnabled = Boolean(endpoint);

  const signature = JSON.stringify({
    mode,
    hearingEnabled,
    endpoint,
    healthUrl,
    canSpawnLocal,
    executable,
    model,
    host,
    port,
    language,
    threads,
    convert,
    extraPath,
    cwd,
    extraArgs,
    startupTimeoutMs,
    requestTimeoutMs,
  });

  return {
    signature,
    mode,
    hearingEnabled,
    endpoint,
    healthUrl,
    canSpawnLocal,
    executable,
    model,
    host,
    port,
    language,
    threads,
    convert,
    extraPath,
    cwd,
    extraArgs,
    startupTimeoutMs,
    requestTimeoutMs,
  };
}

export function buildSvcAsrArgs(plan: ResolvedSvcAsrPlan): string[] {
  const args = [
    '-m',
    plan.model,
    '--host',
    plan.host,
    '--port',
    String(plan.port),
    '--language',
    plan.language,
    '-t',
    String(plan.threads),
  ];
  if (plan.convert) args.push('--convert');
  if (plan.extraArgs.length) args.push(...plan.extraArgs);
  return args;
}

export function mergePathEnv(
  baseEnv: NodeJS.ProcessEnv,
  extraPath: readonly string[],
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv };
  if (!extraPath.length) return env;
  const pathKey =
    Object.keys(env).find((key) => /^path$/i.test(key)) ?? (platform === 'win32' ? 'Path' : 'PATH');
  const existing = env[pathKey];
  const prefix = extraPath.join(delimiter);
  env[pathKey] = existing ? `${prefix}${delimiter}${existing}` : prefix;
  return env;
}

function isProcessAlive(child: SvcAsrProcessLike): boolean {
  return child.exitCode === null && child.signalCode === null;
}

async function defaultProbeHealth(url: string, signal: AbortSignal): Promise<boolean> {
  try {
    const res = await fetch(url, { method: 'GET', signal, redirect: 'error' });
    await res.body?.cancel();
    return res.ok;
  } catch {
    return false;
  }
}

function defaultProbePort(host: string, port: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const socket = createConnection({ host, port });
    const finish = (connected: boolean) => {
      signal.removeEventListener('abort', cancel);
      socket.destroy();
      resolve(connected);
    };
    const cancel = () => finish(false);
    socket.once('connect', () => finish(true));
    socket.once('error', cancel);
    signal.addEventListener('abort', cancel, { once: true });
  });
}

function defaultSpawnProcess(executable: string, args: string[], options: SvcAsrSpawnOptions): ChildProcess {
  return spawn(executable, args, {
    cwd: options.cwd || undefined,
    env: options.env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function defaultKillTree(child: SvcAsrProcessLike): Promise<void> {
  if (!isProcessAlive(child)) return;
  try {
    child.kill('SIGTERM');
  } catch {
    return;
  }
  const exitedGracefully = await new Promise<boolean>((resolve) => {
    if (!isProcessAlive(child)) {
      resolve(true);
      return;
    }
    const timer = setTimeout(() => {
      child.removeListener('exit', onExit);
      resolve(false);
    }, 1_500);
    timer.unref?.();
    const onExit = () => {
      clearTimeout(timer);
      resolve(true);
    };
    child.once('exit', onExit);
  });
  if (exitedGracefully || !isProcessAlive(child)) return;

  if (process.platform === 'win32' && child.pid) {
    await new Promise<void>((resolve) => {
      let killer: ChildProcess;
      try {
        killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore',
        });
      } catch {
        try {
          child.kill('SIGKILL');
        } catch {}
        resolve();
        return;
      }
      killer.once('exit', () => resolve());
      killer.once('error', () => {
        try {
          child.kill('SIGKILL');
        } catch {}
        resolve();
      });
    });
    return;
  }

  try {
    child.kill('SIGKILL');
  } catch {}
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(signal.reason ?? new Error('ABORTED'));
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal!.reason ?? new Error('ABORTED'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export class SvcAsrManager {
  private state: SvcAsrState = 'idle';
  private owned = false;
  private pid: number | null = null;
  private restarts = 0;
  private consecutiveErrors = 0;
  private lastError: string | null = null;
  private startedAt: string | null = null;
  private lastCfg: SimpleVoiceChatConfig | null = null;
  private lastPlan: ResolvedSvcAsrPlan | null = null;
  private child: SvcAsrProcessLike | null = null;
  private startingPromise: Promise<string | null> | null = null;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private restartTimestamps: number[] = [];
  private lastHealAt = -Infinity;
  private lifetime = new AbortController();
  private transition: Promise<unknown> = Promise.resolve();
  private reportedExternalSignature: string | null = null;

  private readonly spawnProcess: (executable: string, args: string[], options: SvcAsrSpawnOptions) => SvcAsrProcessLike;
  private readonly probeHealth: (url: string, signal: AbortSignal) => Promise<boolean>;
  private readonly probePort: (host: string, port: number, signal: AbortSignal) => Promise<boolean>;
  private readonly fileExists: (filePath: string) => boolean;
  private readonly killTree: (child: SvcAsrProcessLike) => Promise<void>;
  private readonly now: () => number;
  private readonly backoffMs: readonly number[];
  private readonly pollIntervalMs: number;

  constructor(private readonly options: SvcAsrManagerOptions = {}) {
    this.spawnProcess = options.spawnProcess ?? defaultSpawnProcess;
    this.probeHealth = options.probeHealth ?? defaultProbeHealth;
    this.probePort = options.probePort ?? defaultProbePort;
    this.fileExists = options.fileExists ?? existsSync;
    this.killTree = options.killTree ?? defaultKillTree;
    this.now = options.now ?? Date.now;
    this.backoffMs = options.backoffMs?.length ? options.backoffMs : DEFAULT_BACKOFF_MS;
    this.pollIntervalMs = positiveInt(options.pollIntervalMs, 250);
  }

  private emit(diag: SvcAsrDiagnostic): void {
    this.options.onDiagnostic?.(diag);
  }

  private clearRestartTimer(): void {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
  }

  private nextLifetime(): AbortSignal {
    this.lifetime.abort();
    this.lifetime = new AbortController();
    this.clearRestartTimer();
    return this.lifetime.signal;
  }

  private enqueue<T>(run: () => Promise<T>): Promise<T> {
    const result = this.transition.then(run);
    this.transition = result.catch(() => {});
    return result;
  }

  private trackStartup(promise: Promise<string | null>): Promise<string | null> {
    const tracked = promise.finally(() => {
      if (this.startingPromise === tracked) this.startingPromise = null;
    });
    this.startingPromise = tracked;
    return tracked;
  }

  private async releaseOwnedChild(reason: string): Promise<void> {
    const active = this.child;
    const wasOwned = this.owned;
    this.child = null;
    this.pid = null;
    this.owned = false;
    if (wasOwned && active) {
      await this.killTree(active);
      this.emit({ level: 'info', event: 'svc-asr.stopped', msg: `已停止受管 ASR 服务 (${reason})` });
    }
  }

  status(): SvcAsrStatus {
    return {
      mode: this.lastPlan?.mode ?? 'auto',
      state: this.state,
      owned: this.owned,
      endpoint: diagnosticUrl(this.lastPlan?.endpoint ?? null),
      healthUrl: diagnosticUrl(this.lastPlan?.healthUrl ?? null),
      pid: this.pid,
      restarts: this.restarts,
      consecutiveErrors: this.consecutiveErrors,
      lastError: this.lastError,
      startedAt: this.startedAt,
    };
  }

  async ensureReady(cfg: SimpleVoiceChatConfig): Promise<string | null> {
    const plan = resolveSvcAsrPlan(cfg);
    const unchanged = this.lastPlan?.signature === plan.signature && !this.lifetime.signal.aborted;
    if (unchanged) {
      if (this.startingPromise) return this.startingPromise;
      if ((this.state === 'running' && this.child && isProcessAlive(this.child)) || this.state === 'adopted-external') {
        return plan.endpoint;
      }
      if (this.restartTimer || !plan.hearingEnabled) return null;
      if (this.lastError === 'ASR_RESTART_LIMIT_EXCEEDED' && this.restartBudgetExhausted()) return null;
    }
    const signal = unchanged ? this.lifetime.signal : this.nextLifetime();
    this.lastCfg = structuredClone(cfg);
    this.lastPlan = plan;
    return this.trackStartup(this.enqueue(async () => {
      if (signal.aborted) return null;
      if (!unchanged) {
        await this.releaseOwnedChild(plan.hearingEnabled ? 'config-changed' : 'disabled');
        if (signal.aborted) return null;
        this.state = 'idle';
        this.startedAt = null;
        this.lastError = null;
        this.consecutiveErrors = 0;
        this.reportedExternalSignature = null;
        this.restartTimestamps = [];
        this.lastHealAt = -Infinity;
      }
      return plan.hearingEnabled ? this.startPlan(plan, signal) : null;
    }));
  }

  private async startPlan(plan: ResolvedSvcAsrPlan, signal: AbortSignal): Promise<string | null> {
    if (!plan.canSpawnLocal) {
      if (plan.mode === 'managed') {
        this.state = 'error';
        this.lastError = 'ASR_INVALID_MANAGED_CONFIG';
        this.emit({ level: 'warn', event: 'svc-asr.invalid-config', msg: '受管 ASR 需要同源的 HTTP 回环监听、转写与健康检查地址，以及本地程序和模型。' });
        return null;
      }
      this.state = 'adopted-external';
      this.owned = false;
      this.pid = null;
      this.lastError = null;
      this.startedAt ??= new Date(this.now()).toISOString();
      if (this.reportedExternalSignature !== plan.signature) {
        this.reportedExternalSignature = plan.signature;
        this.emit({
          level: 'info',
          event: 'svc-asr.external',
          msg: `使用外部 SVC ASR 服务: ${diagnosticUrl(plan.endpoint)}`,
          data: { endpoint: diagnosticUrl(plan.endpoint), mode: plan.mode },
        });
      }
      return plan.endpoint;
    }

    const previous = localStartups.get(plan.port);
    const startup = (async () => {
      await previous?.catch(() => {});
      return signal.aborted ? null : this.startLocal(plan, signal);
    })();
    localStartups.set(plan.port, startup);
    try {
      return await startup;
    } finally {
      if (localStartups.get(plan.port) === startup) localStartups.delete(plan.port);
    }
  }

  private async startLocal(plan: ResolvedSvcAsrPlan, signal: AbortSignal): Promise<string | null> {
    this.state = 'starting';
    if (plan.healthUrl) {
      const healthy = await this.probeWithTimeout(plan.healthUrl, 1_500, signal);
      if (signal.aborted) return null;
      if (healthy) {
        if (plan.mode === 'managed') {
          this.state = 'error';
          this.lastError = 'ASR_MANAGED_PORT_IN_USE';
          this.emit({ level: 'warn', event: 'svc-asr.port-in-use', msg: '受管 ASR 端口已有服务；如需复用，请用 auto 模式。' });
          return null;
        }
        this.state = 'adopted-external';
        this.owned = false;
        this.pid = null;
        this.lastError = null;
        this.startedAt = new Date(this.now()).toISOString();
        this.consecutiveErrors = 0;
        if (this.reportedExternalSignature !== plan.signature) {
          this.reportedExternalSignature = plan.signature;
          this.emit({
            level: 'info',
            event: 'svc-asr.adopted',
            msg: `复用本机已就绪的 ASR 服务: ${diagnosticUrl(plan.endpoint)}`,
            data: { endpoint: diagnosticUrl(plan.endpoint), healthUrl: diagnosticUrl(plan.healthUrl) },
          });
        }
        return plan.endpoint;
      }
    }

    const occupied = await this.probePort(plan.host, plan.port, AbortSignal.any([signal, AbortSignal.timeout(350)]));
    if (signal.aborted) return null;
    if (occupied) {
      this.state = 'error';
      this.lastError = 'ASR_PORT_IN_USE';
      this.emit({ level: 'warn', event: 'svc-asr.port-in-use', msg: 'ASR 端口上已有服务，但健康检查尚未通过。' });
      this.scheduleRestart(signal, this.lastError);
      return null;
    }

    if (!this.fileExists(plan.executable) || !this.fileExists(plan.model)) {
      if (signal.aborted) return null;
      this.state = 'error';
      this.owned = false;
      this.pid = null;
      this.lastError = 'ASR_BINARY_OR_MODEL_NOT_FOUND';
      this.emit({
        level: 'warn',
        event: 'svc-asr.missing-files',
        msg: '受管 ASR 启动失败：找不到可执行文件或模型文件',
        data: { executable: plan.executable, model: plan.model },
      });
      return null;
    }

    const args = buildSvcAsrArgs(plan);
    const env = mergePathEnv(process.env, plan.extraPath);
    let child: SvcAsrProcessLike;
    try {
      child = this.spawnProcess(plan.executable, args, { cwd: plan.cwd, env });
    } catch (error) {
      if (signal.aborted) return null;
      this.state = 'error';
      this.owned = false;
      this.pid = null;
      this.lastError = 'ASR_SPAWN_FAILED';
      this.emit({
        level: 'warn',
        event: 'svc-asr.spawn-failed',
        msg: `启动受管 ASR 进程失败: ${error instanceof Error ? error.message : String(error)}`,
      });
      this.scheduleRestart(signal, this.lastError);
      return null;
    }

    this.child = child;
    this.owned = true;
    this.pid = child.pid ?? null;

    let logTail = '';
    const appendLog = (chunk: Buffer | string) => {
      logTail = (logTail + String(chunk)).slice(-MAX_LOG_TAIL_CHARS);
    };
    child.stdout?.on('data', appendLog);
    child.stderr?.on('data', appendLog);

    const startup: {
      earlyExit: { code: number | null; signal: NodeJS.Signals | null } | null;
      spawnError: Error | null;
    } = { earlyExit: null, spawnError: null };
    const onStartupExit = (code: number | null, signal: NodeJS.Signals | null) => {
      startup.earlyExit = { code, signal };
    };
    const onStartupError = (err: Error) => {
      startup.spawnError = err;
    };
    child.on('exit', onStartupExit);
    child.on('error', onStartupError);

    try {
      const deadline = this.now() + plan.startupTimeoutMs;
      let ready = false;
      while (!signal.aborted) {
        if (startup.earlyExit || startup.spawnError || !isProcessAlive(child)) break;
        const remaining = deadline - this.now();
        if (remaining <= 0) break;
        if (plan.healthUrl) {
          ready = await this.probeWithTimeout(plan.healthUrl, Math.min(1_500, remaining), signal);
        } else {
          ready = true;
        }
        if (ready || signal.aborted) break;
        await abortableSleep(Math.min(this.pollIntervalMs, Math.max(0, deadline - this.now())), signal).catch(() => {});
      }

      if (signal.aborted) {
        await this.releaseOwnedChild('startup-cancelled');
        return null;
      }

      if (!ready || startup.earlyExit || startup.spawnError || !isProcessAlive(child)) {
        const earlyExit = startup.earlyExit;
        await this.releaseOwnedChild('startup-failed');
        if (signal.aborted) return null;
        this.state = 'error';
        this.lastError = startup.spawnError
          ? 'ASR_SPAWN_ERROR'
          : earlyExit
            ? `ASR_EXIT_${earlyExit.code ?? earlyExit.signal ?? 'UNKNOWN'}`
            : 'ASR_STARTUP_TIMEOUT';
        this.emit({
          level: 'warn',
          event: 'svc-asr.start-failed',
          msg: `受管 ASR 启动未就绪 (${this.lastError})`,
          data: {
            executable: plan.executable,
            endpoint: diagnosticUrl(plan.endpoint),
            exit: earlyExit,
            logTail: logTail.slice(-600),
          },
        });
        this.scheduleRestart(signal, this.lastError);
        return null;
      }

      this.state = 'running';
      this.owned = true;
      this.pid = child.pid ?? null;
      this.lastError = null;
      this.startedAt = new Date(this.now()).toISOString();
      this.consecutiveErrors = 0;

      child.on('error', (error) => {
        if (this.child !== child || signal.aborted) return;
        this.emit({ level: 'warn', event: 'svc-asr.process-error', msg: error.message });
      });
      child.on('exit', (code, exitSignal) => {
        if (this.child !== child) return;
        this.child = null;
        this.owned = false;
        this.pid = null;
        if (signal.aborted) return;
        this.state = 'error';
        this.lastError = `ASR_EXIT_${code ?? exitSignal ?? 'UNKNOWN'}`;
        this.emit({
          level: 'warn',
          event: 'svc-asr.exited',
          msg: `受管 ASR 进程意外退出 (${this.lastError})`,
          data: { code, signal: exitSignal, logTail: logTail.slice(-600) },
        });
        this.scheduleRestart(signal, this.lastError);
      });

      this.emit({
        level: 'info',
        event: 'svc-asr.ready',
        msg: `受管 ASR 服务已就绪: ${diagnosticUrl(plan.endpoint)} (PID ${this.pid ?? 'unknown'})`,
        data: { pid: this.pid, endpoint: diagnosticUrl(plan.endpoint), host: plan.host, port: plan.port },
      });
      return plan.endpoint;
    } finally {
      child.removeListener('exit', onStartupExit);
      child.removeListener('error', onStartupError);
    }
  }

  private async probeWithTimeout(url: string, timeoutMs: number, lifetime: AbortSignal): Promise<boolean> {
    const signal = AbortSignal.any([lifetime, AbortSignal.timeout(timeoutMs)]);
    try {
      return await this.probeHealth(url, signal);
    } catch {
      return false;
    }
  }

  private restartBudgetExhausted(): boolean {
    const currentNow = this.now();
    this.restartTimestamps = this.restartTimestamps.filter((ts) => currentNow - ts <= RESTART_WINDOW_MS);
    return this.restartTimestamps.length >= MAX_RESTARTS_IN_WINDOW;
  }

  private consumeRestartBudget(reason: string): number | null {
    if (this.restartBudgetExhausted()) {
      if (!this.child) this.state = 'error';
      this.lastError = 'ASR_RESTART_LIMIT_EXCEEDED';
      this.emit({
        level: 'warn',
        event: 'svc-asr.restart-limit',
        msg: `受管 ASR 5 分钟内重启已达上限 (${MAX_RESTARTS_IN_WINDOW} 次)，停止自动拉起`,
        data: { reason, restarts: this.restarts },
      });
      return null;
    }
    const attempt = this.restartTimestamps.length;
    this.restartTimestamps.push(this.now());
    this.restarts++;
    return this.backoffMs[Math.min(attempt, this.backoffMs.length - 1)]!;
  }

  private scheduleRestart(signal: AbortSignal, reason: string): void {
    if (signal.aborted) return;
    this.clearRestartTimer();
    const delayMs = this.consumeRestartBudget(reason);
    if (delayMs === null) return;
    this.emit({
      level: 'warn',
      event: 'svc-asr.restarting',
      msg: `将在 ${delayMs}ms 后自动拉起受管 ASR (${reason})`,
      data: { attempt: this.restarts, delayMs, reason },
    });

    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (signal.aborted || !this.lastCfg) return;
      void this.ensureReady(this.lastCfg);
    }, delayMs);
    this.restartTimer.unref?.();
  }

  async waitReady(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw signal.reason ?? new Error('ABORTED');
    const pending = this.startingPromise;
    if (pending && signal) {
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => reject(signal.reason ?? new Error('ABORTED'));
        signal.addEventListener('abort', onAbort, { once: true });
        pending.then(() => resolve(), reject).finally(() => signal.removeEventListener('abort', onAbort));
      });
    } else if (pending) {
      await pending;
    }
    if (this.lastPlan?.canSpawnLocal && this.state !== 'running' && this.state !== 'adopted-external') {
      throw new Error(this.lastError ?? 'ASR_NOT_READY');
    }
    if (this.lastPlan?.mode === 'managed' && !this.lastPlan.canSpawnLocal) {
      throw new Error(this.lastError ?? 'ASR_INVALID_MANAGED_CONFIG');
    }
  }

  notifyTranscriptionSuccess(): void {
    this.consecutiveErrors = 0;
    this.lastError = null;
  }

  notifyTranscriptionError(code: string, detail?: string): void {
    this.consecutiveErrors++;
    this.lastError = code;
    this.emit({
      level: 'warn',
      event: 'svc-asr.transcription-error',
      msg: `SVC ASR 转写失败 (${code})`,
      data: {
        code,
        consecutiveErrors: this.consecutiveErrors,
        state: this.state,
        owned: this.owned,
        ...(detail ? { detail: detail.slice(0, 300) } : {}),
      },
    });

    const signal = this.lifetime.signal;
    if (this.consecutiveErrors < SELF_HEAL_ERROR_THRESHOLD || signal.aborted || !this.lastPlan) {
      return;
    }
    if (!/^(?:ASR_TIMEOUT|ASR_PROCESSING_FAILED|ASR_HTTP_5\d\d)$/.test(code)) return;
    const currentNow = this.now();
    if (currentNow - this.lastHealAt < SELF_HEAL_COOLDOWN_MS || this.startingPromise) return;
    this.lastHealAt = currentNow;

    const plan = this.lastPlan;

    if (this.owned && this.state === 'running') {
      void this.restartOwnedProcess(plan, signal, `self-heal:${code}`);
      return;
    }

    if (this.state === 'adopted-external' && plan.canSpawnLocal && plan.healthUrl) {
      void this.probeWithTimeout(plan.healthUrl, 1_500, signal).then((healthy) => {
        if (!healthy && !signal.aborted && this.state === 'adopted-external') {
          this.state = 'error';
          this.reportedExternalSignature = null;
          this.emit({
            level: 'warn',
            event: 'svc-asr.external-down',
            msg: '外部 ASR 服务已失联，尝试拉起本地受管 ASR 接管',
            data: { code, endpoint: diagnosticUrl(plan.endpoint) },
          });
          if (this.lastCfg) void this.ensureReady(this.lastCfg);
        }
      });
    }
  }

  private restartOwnedProcess(plan: ResolvedSvcAsrPlan, signal: AbortSignal, reason: string): Promise<string | null> {
    return this.trackStartup(this.enqueue(async () => {
      if (signal.aborted) return null;
      if (this.consumeRestartBudget(reason) === null) return null;
      this.emit({
        level: 'warn',
        event: 'svc-asr.restarting',
        msg: `连续转写失败，正在重启受管 ASR (${reason})`,
        data: { attempt: this.restarts, reason },
      });
      await this.releaseOwnedChild(reason);
      return signal.aborted ? null : this.startPlan(plan, signal);
    }));
  }

  async stop(): Promise<void> {
    this.lifetime.abort();
    this.clearRestartTimer();
    return this.enqueue(async () => {
      this.reportedExternalSignature = null;
      await this.releaseOwnedChild('shutdown');
      this.state = 'stopped';
      this.startedAt = null;
    });
  }
}
