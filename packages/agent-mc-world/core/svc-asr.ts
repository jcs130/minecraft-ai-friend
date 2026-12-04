import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, dirname } from 'node:path';
import type { SimpleVoiceChatConfig } from './simple-voice-chat-lane.ts';

export type SvcAsrMode = 'auto' | 'managed' | 'external' | 'off';

export interface SimpleVoiceChatAsrConfig {
  mode?: SvcAsrMode;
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

function trimOr(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value.trim() : fallback;
}

function positiveInt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : fallback;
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

export function resolveSvcAsrPlan(cfg: SimpleVoiceChatConfig): ResolvedSvcAsrPlan {
  const asr = cfg.asr ?? {};
  const rawMode = asr.mode;
  const mode: SvcAsrMode =
    rawMode === 'managed' || rawMode === 'external' || rawMode === 'off' ? rawMode : 'auto';
  const executable = trimOr(asr.executable);
  const model = trimOr(asr.model);
  const language = trimOr(asr.language, DEFAULT_LANGUAGE) || DEFAULT_LANGUAGE;
  const threads = positiveInt(asr.threads, DEFAULT_THREADS);
  const convert = asr.convert === true;
  const extraPath = (asr.extraPath ?? []).map((p) => trimOr(p)).filter(Boolean);
  const extraArgs = (asr.extraArgs ?? []).map((a) => String(a)).filter((a) => a.length > 0);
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
      port: positiveInt(asr.port, DEFAULT_PORT),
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

  const host = trimOr(asr.host) || explicitLoopbackHost || DEFAULT_HOST;
  const port = positiveInt(asr.port, explicitLoopbackHost ? parsedPort : DEFAULT_PORT);

  const canDeriveLocalEndpoint = mode !== 'external' && Boolean(executable && model);
  const endpoint = explicitEndpoint || (canDeriveLocalEndpoint ? `http://${formatUrlHost(host)}:${port}/inference` : null);
  const endpointUrl = endpoint ? parseHttpUrl(endpoint) : null;
  const explicitHealth = trimOr(asr.healthUrl);
  const healthUrl = explicitHealth || (endpointUrl ? new URL('/health', endpointUrl).toString() : null);

  const endpointIsLoopback = endpointUrl !== null && isLoopbackHost(endpointUrl.hostname);
  const canSpawnLocal =
    (mode === 'auto' || mode === 'managed') && Boolean(executable && model) && endpointIsLoopback;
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
  private desired = false;
  private generation = 0;
  private reportedExternalSignature: string | null = null;

  private readonly spawnProcess: (executable: string, args: string[], options: SvcAsrSpawnOptions) => SvcAsrProcessLike;
  private readonly probeHealth: (url: string, signal: AbortSignal) => Promise<boolean>;
  private readonly fileExists: (filePath: string) => boolean;
  private readonly killTree: (child: SvcAsrProcessLike) => Promise<void>;
  private readonly now: () => number;
  private readonly backoffMs: readonly number[];
  private readonly pollIntervalMs: number;

  constructor(private readonly options: SvcAsrManagerOptions = {}) {
    this.spawnProcess = options.spawnProcess ?? defaultSpawnProcess;
    this.probeHealth = options.probeHealth ?? defaultProbeHealth;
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
      endpoint: this.lastPlan?.endpoint ?? null,
      healthUrl: this.lastPlan?.healthUrl ?? null,
      pid: this.pid,
      restarts: this.restarts,
      consecutiveErrors: this.consecutiveErrors,
      lastError: this.lastError,
      startedAt: this.startedAt,
    };
  }

  async ensureReady(cfg: SimpleVoiceChatConfig): Promise<string | null> {
    const plan = resolveSvcAsrPlan(cfg);
    if (!plan.hearingEnabled || !plan.endpoint) {
      this.desired = false;
      this.generation++;
      this.clearRestartTimer();
      this.lastCfg = structuredClone(cfg);
      this.lastPlan = plan;
      this.reportedExternalSignature = null;
      await this.releaseOwnedChild('disabled');
      this.state = 'idle';
      this.startedAt = null;
      return null;
    }

    const planChanged = this.lastPlan !== null && this.lastPlan.signature !== plan.signature;
    if (planChanged) {
      this.generation++;
      this.clearRestartTimer();
      this.reportedExternalSignature = null;
      await this.releaseOwnedChild('config-changed');
      this.state = 'idle';
      this.startedAt = null;
    }

    this.desired = true;
    this.lastCfg = structuredClone(cfg);
    this.lastPlan = plan;

    if (
      (this.state === 'running' && this.owned && this.child && isProcessAlive(this.child)) ||
      (this.state === 'adopted-external' && !planChanged)
    ) {
      return plan.endpoint;
    }

    if (this.startingPromise) return this.startingPromise;

    const gen = this.generation;
    const promise = this.startPlan(plan, gen).finally(() => {
      if (this.startingPromise === promise) this.startingPromise = null;
    });
    this.startingPromise = promise;
    return promise;
  }

  private async startPlan(plan: ResolvedSvcAsrPlan, gen: number): Promise<string | null> {
    if (!plan.canSpawnLocal) {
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
          msg: `使用外部 SVC ASR 服务: ${plan.endpoint}`,
          data: { endpoint: plan.endpoint, mode: plan.mode },
        });
      }
      return plan.endpoint;
    }

    this.state = 'starting';
    if (plan.healthUrl) {
      const healthy = await this.probeWithTimeout(plan.healthUrl, 1_500);
      if (!this.desired || gen !== this.generation) return null;
      if (healthy) {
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
            msg: `复用本机已就绪的 ASR 服务: ${plan.endpoint}`,
            data: { endpoint: plan.endpoint, healthUrl: plan.healthUrl },
          });
        }
        return plan.endpoint;
      }
    }

    if (!this.fileExists(plan.executable) || !this.fileExists(plan.model)) {
      if (!this.desired || gen !== this.generation) return null;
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
      if (!this.desired || gen !== this.generation) return null;
      this.state = 'error';
      this.owned = false;
      this.pid = null;
      this.lastError = 'ASR_SPAWN_FAILED';
      this.emit({
        level: 'warn',
        event: 'svc-asr.spawn-failed',
        msg: `启动受管 ASR 进程失败: ${error instanceof Error ? error.message : String(error)}`,
      });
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
      while (this.desired && gen === this.generation) {
        if (startup.earlyExit || startup.spawnError || !isProcessAlive(child)) break;
        if (plan.healthUrl) {
          ready = await this.probeWithTimeout(plan.healthUrl, 1_500);
        } else {
          ready = true;
        }
        if (ready || !this.desired || gen !== this.generation) break;
        const remaining = deadline - this.now();
        if (remaining <= 0) break;
        await abortableSleep(Math.min(this.pollIntervalMs, remaining)).catch(() => {});
      }

      child.removeListener('exit', onStartupExit);
      child.removeListener('error', onStartupError);

      if (!this.desired || gen !== this.generation) {
        await this.killTree(child);
        if (this.child === child) {
          this.child = null;
          this.owned = false;
          this.pid = null;
        }
        return null;
      }

      if (!ready || startup.earlyExit || startup.spawnError || !isProcessAlive(child)) {
        await this.killTree(child);
        if (this.child === child) {
          this.child = null;
          this.owned = false;
          this.pid = null;
        }
        this.state = 'error';
        this.lastError = startup.spawnError
          ? 'ASR_SPAWN_ERROR'
          : startup.earlyExit
            ? `ASR_EXIT_${startup.earlyExit.code ?? startup.earlyExit.signal ?? 'UNKNOWN'}`
            : 'ASR_STARTUP_TIMEOUT';
        this.emit({
          level: 'warn',
          event: 'svc-asr.start-failed',
          msg: `受管 ASR 启动未就绪 (${this.lastError})`,
          data: {
            executable: plan.executable,
            endpoint: plan.endpoint,
            exit: startup.earlyExit,
            logTail: logTail.slice(-600),
          },
        });
        return null;
      }

      this.state = 'running';
      this.owned = true;
      this.pid = child.pid ?? null;
      this.lastError = null;
      this.startedAt = new Date(this.now()).toISOString();
      this.consecutiveErrors = 0;

      child.on('exit', (code, signal) => {
        if (this.child !== child) return;
        this.child = null;
        this.owned = false;
        this.pid = null;
        if (!this.desired || gen !== this.generation) return;
        this.state = 'error';
        this.lastError = `ASR_EXIT_${code ?? signal ?? 'UNKNOWN'}`;
        this.emit({
          level: 'warn',
          event: 'svc-asr.exited',
          msg: `受管 ASR 进程意外退出 (${this.lastError})`,
          data: { code, signal, logTail: logTail.slice(-600) },
        });
        this.scheduleRestart(gen, this.lastError);
      });

      this.emit({
        level: 'info',
        event: 'svc-asr.ready',
        msg: `受管 ASR 服务已就绪: ${plan.endpoint} (PID ${this.pid ?? 'unknown'})`,
        data: { pid: this.pid, endpoint: plan.endpoint, host: plan.host, port: plan.port },
      });
      return plan.endpoint;
    } catch {
      child.removeListener('exit', onStartupExit);
      child.removeListener('error', onStartupError);
      return null;
    }
  }

  private async probeWithTimeout(url: string, timeoutMs: number): Promise<boolean> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();
    try {
      return await this.probeHealth(url, controller.signal);
    } finally {
      clearTimeout(timer);
    }
  }

  private consumeRestartBudget(reason: string): number | null {
    const currentNow = this.now();
    this.restartTimestamps = this.restartTimestamps.filter((ts) => currentNow - ts <= RESTART_WINDOW_MS);
    if (this.restartTimestamps.length >= MAX_RESTARTS_IN_WINDOW) {
      this.state = 'error';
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
    this.restartTimestamps.push(currentNow);
    this.restarts++;
    return this.backoffMs[Math.min(attempt, this.backoffMs.length - 1)]!;
  }

  private scheduleRestart(gen: number, reason: string): void {
    if (!this.desired || gen !== this.generation) return;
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
      if (!this.desired || gen !== this.generation || !this.lastCfg) return;
      void this.ensureReady(this.lastCfg);
    }, delayMs);
    this.restartTimer.unref?.();
  }

  async waitReady(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw signal.reason ?? new Error('ABORTED');
    const pending = this.startingPromise;
    if (!pending) return;
    if (!signal) {
      await pending;
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => reject(signal.reason ?? new Error('ABORTED'));
      signal.addEventListener('abort', onAbort, { once: true });
      pending.then(
        () => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        },
        (err) => {
          signal.removeEventListener('abort', onAbort);
          reject(err);
        },
      );
    });
  }

  notifyTranscriptionSuccess(): void {
    this.consecutiveErrors = 0;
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

    if (this.consecutiveErrors < SELF_HEAL_ERROR_THRESHOLD || !this.desired || !this.lastPlan || !this.lastCfg) {
      return;
    }
    const currentNow = this.now();
    if (currentNow - this.lastHealAt < SELF_HEAL_COOLDOWN_MS || this.startingPromise) return;
    this.lastHealAt = currentNow;

    const gen = this.generation;
    const plan = this.lastPlan;
    const cfg = this.lastCfg;

    if (this.owned && this.state === 'running') {
      void this.restartOwnedProcess(cfg, gen, `self-heal:${code}`);
      return;
    }

    if (this.state === 'adopted-external' && plan.canSpawnLocal && plan.healthUrl) {
      void this.probeWithTimeout(plan.healthUrl, 1_500).then((healthy) => {
        if (!healthy && this.desired && gen === this.generation && this.state === 'adopted-external') {
          this.state = 'error';
          this.reportedExternalSignature = null;
          this.emit({
            level: 'warn',
            event: 'svc-asr.external-down',
            msg: '外部 ASR 服务已失联，尝试拉起本地受管 ASR 接管',
            data: { code, endpoint: plan.endpoint },
          });
          void this.ensureReady(cfg);
        }
      });
    }
  }

  private async restartOwnedProcess(
    cfg: SimpleVoiceChatConfig,
    gen: number,
    reason: string,
  ): Promise<void> {
    if (!this.desired || gen !== this.generation) return;
    if (this.consumeRestartBudget(reason) === null) return;
    this.emit({
      level: 'warn',
      event: 'svc-asr.restarting',
      msg: `连续转写失败，正在重启受管 ASR (${reason})`,
      data: { attempt: this.restarts, reason },
    });
    await this.releaseOwnedChild(reason);
    if (!this.desired || gen !== this.generation) return;
    this.state = 'idle';
    await this.ensureReady(cfg);
  }

  async stop(): Promise<void> {
    this.desired = false;
    this.generation++;
    this.clearRestartTimer();
    this.reportedExternalSignature = null;
    await this.releaseOwnedChild('shutdown');
    this.state = 'stopped';
  }
}
