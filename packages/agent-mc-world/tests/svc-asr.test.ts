import { EventEmitter } from 'node:events';
import { delimiter } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  SvcAsrManager,
  mergePathEnv,
  resolveSvcAsrPlan,
  type SvcAsrDiagnostic,
  type SvcAsrProcessLike,
  type SvcAsrSpawnOptions,
} from '../core/svc-asr.ts';
import { SvcHearing, type VoiceTranscript } from '../core/svc-hearing.ts';
import { SimpleVoiceChatLane } from '../core/simple-voice-chat-lane.ts';
import { applyServerProfile } from '../core/server-profiles.ts';
import { MINECRAFT_DEFAULTS } from '../core/config.ts';

it('publishes voice defaults without enabling a second transcriber or starting Whisper for raw WAV',()=>{
  const defaults=MINECRAFT_DEFAULTS.simpleVoiceChat;
  expect(defaults).toMatchObject({preferServerTranscripts:false,asr:{protocol:'whisper'}});
  const raw={...defaults,enabled:true,transcriptionEndpoint:'http://127.0.0.1:12345/v1/asr',
    asr:{...defaults.asr,protocol:'wav-http' as const,model:'file',executable:'file'}};
  expect(resolveSvcAsrPlan(raw)).toMatchObject({mode:'external',canSpawnLocal:false,hearingEnabled:true});
  expect(resolveSvcAsrPlan({...raw,transcriptionEndpoint:'https://example.org/v1/asr'}).hearingEnabled).toBe(false);
  expect(resolveSvcAsrPlan({...raw,asr:{...raw.asr,mode:'off'}}).hearingEnabled).toBe(false);
});

class FakeChildProcess extends EventEmitter implements SvcAsrProcessLike {
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  stdout = new EventEmitter() as unknown as NodeJS.ReadableStream;
  stderr = new EventEmitter() as unknown as NodeJS.ReadableStream;
  kills: Array<NodeJS.Signals | number | undefined> = [];

  constructor(readonly pid: number) {
    super();
  }

  kill(signal?: NodeJS.Signals | number): boolean {
    this.kills.push(signal);
    if (this.exitCode === null && this.signalCode === null) {
      this.signalCode = typeof signal === 'string' ? signal : 'SIGTERM';
      this.emit('exit', null, this.signalCode);
    }
    return true;
  }

  crash(code = 1): void {
    if (this.exitCode === null && this.signalCode === null) {
      this.exitCode = code;
      this.emit('exit', code, null);
    }
  }
}

function fakeBot() {
  const client = new EventEmitter() as EventEmitter & { state: string; write: (name: string, pkt: any) => void };
  client.state = 'play';
  client.write = () => {};
  const bot: any = {
    username: 'CormyBot',
    players: { alice: { username: 'Alice', uuid: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' } },
    _client: client,
    on: client.on.bind(client),
    once: client.once.bind(client),
    off: client.off.bind(client),
    emit: client.emit.bind(client),
  };
  return { bot, client };
}

const localAsrConfig = {
  enabled: true,
  officialJar: '',
  javaPath: '',
  compatibilityVersion: 20,
  asr: { executable: '/bin/whisper-server', model: '/models/turbo.bin' },
};

describe('resolveSvcAsrPlan', () => {
  it('disables hearing when SVC is off or asr.mode is off', () => {
    expect(resolveSvcAsrPlan({
      enabled: false,
      officialJar: '',
      javaPath: '',
      compatibilityVersion: 20,
      transcriptionEndpoint: 'http://127.0.0.1:8790/inference',
      asr: { executable: '/bin/whisper-server', model: '/models/turbo.bin' },
    })).toMatchObject({ hearingEnabled: false, endpoint: null, canSpawnLocal: false });

    expect(resolveSvcAsrPlan({
      enabled: true,
      officialJar: '',
      javaPath: '',
      compatibilityVersion: 20,
      transcriptionEndpoint: 'http://127.0.0.1:8790/inference',
      asr: { mode: 'off', executable: '/bin/whisper-server', model: '/models/turbo.bin' },
    })).toMatchObject({ mode: 'off', hearingEnabled: false, endpoint: null, canSpawnLocal: false });
  });

  it('derives local endpoint from executable + model and inherits loopback endpoint host/port', () => {
    const derived = resolveSvcAsrPlan({
      enabled: true,
      officialJar: '',
      javaPath: '',
      compatibilityVersion: 20,
      asr: { executable: 'I:/whispercpp/Release-CUDA/whisper-server.exe', model: 'J:/models/turbo.bin' },
    });
    expect(derived.hearingEnabled).toBe(true);
    expect(derived.canSpawnLocal).toBe(true);
    expect(derived.endpoint).toBe('http://127.0.0.1:8790/inference');
    expect(derived.healthUrl).toBe('http://127.0.0.1:8790/health');

    const inherited = resolveSvcAsrPlan({
      enabled: true,
      officialJar: '',
      javaPath: '',
      compatibilityVersion: 20,
      transcriptionEndpoint: 'http://localhost:8795/v1/inference',
      asr: { executable: 'I:/whispercpp/whisper-server.exe', model: 'J:/models/turbo.bin' },
    });
    expect(inherited.host).toBe('localhost');
    expect(inherited.port).toBe(8795);
    expect(inherited.healthUrl).toBe('http://localhost:8795/health');
    expect(inherited.canSpawnLocal).toBe(true);
  });

  it('keeps remote transcriptionEndpoint external with canSpawnLocal=false', () => {
    const remote = resolveSvcAsrPlan({
      enabled: true,
      officialJar: '',
      javaPath: '',
      compatibilityVersion: 20,
      transcriptionEndpoint: 'https://asr.remote.example/inference',
      asr: { mode: 'auto', executable: '/bin/whisper-server', model: '/models/turbo.bin' },
    });
    expect(remote.hearingEnabled).toBe(true);
    expect(remote.canSpawnLocal).toBe(false);
    expect(remote.endpoint).toBe('https://asr.remote.example/inference');
  });

  it.each([
    { host: '0.0.0.0' },
    { port: 8791 },
    { healthUrl: 'https://asr.remote.example/health' },
    { extraArgs: ['--host', '0.0.0.0'] },
    { extraArgs: ['--port=8791'] },
  ])('will not launch a local process with a conflicting endpoint or bind option (%o)', (overrides) => {
    const plan = resolveSvcAsrPlan({
      ...localAsrConfig,
      transcriptionEndpoint: 'http://127.0.0.1:8790/inference',
      asr: { ...localAsrConfig.asr, ...overrides },
    });
    expect(plan).toMatchObject({ hearingEnabled: true, canSpawnLocal: false });
  });

  it('prepends extraPath into existing case-insensitive Path key without duplicating', () => {
    const merged = mergePathEnv({ Path: 'C:\\Windows\\System32' }, ['C:\\CUDA\\bin'], 'win32');
    expect(Object.keys(merged).filter((k) => /^path$/i.test(k))).toEqual(['Path']);
    expect(merged.Path).toBe(`C:\\CUDA\\bin${delimiter}C:\\Windows\\System32`);
  });
});

describe('SvcAsrManager', () => {
  it('does not spawn on an occupied but unready port, nor adopt in managed mode', async () => {
    let healthy = false;
    const probePort = vi.fn(async () => true);
    const spawnProcess = vi.fn();
    const mgr = new SvcAsrManager({ probeHealth: async () => healthy, probePort, spawnProcess });
    try {
      expect(await mgr.ensureReady(localAsrConfig)).toBeNull();
      expect(mgr.status()).toMatchObject({ state: 'error', lastError: 'ASR_PORT_IN_USE', owned: false });
      healthy = true;
      expect(await mgr.ensureReady({
        ...localAsrConfig,
        asr: { ...localAsrConfig.asr, mode: 'managed' },
      })).toBeNull();
      expect(mgr.status()).toMatchObject({ state: 'error', lastError: 'ASR_MANAGED_PORT_IN_USE', owned: false });
      expect(probePort).toHaveBeenCalledTimes(1);
      expect(spawnProcess).not.toHaveBeenCalled();
    } finally {
      await mgr.stop();
    }
  });

  it('cancels stale startup and opens the current config during a rapid stop and switch', async () => {
    const children: FakeChildProcess[] = [];
    let pendingProbe = false;
    const mgr = new SvcAsrManager({
      probePort: async () => false,
      fileExists: () => true,
      probeHealth: async (url, signal) => {
        if (!url.includes(':18710') || children.length === 0) return children.some((child) => child.pid === 2);
        pendingProbe = true;
        return new Promise((resolve) => { signal.addEventListener('abort', () => resolve(false), { once: true }); });
      },
      spawnProcess: () => {
        const child = new FakeChildProcess(children.length + 1);
        children.push(child);
        return child;
      },
    });
    try {
      const first = mgr.ensureReady({ ...localAsrConfig, asr: { ...localAsrConfig.asr, port: 18710 } });
      await vi.waitFor(() => expect(pendingProbe).toBe(true));
      const stop = mgr.stop();
      const second = mgr.ensureReady({ ...localAsrConfig, asr: { ...localAsrConfig.asr, port: 18711 } });
      await expect(first).resolves.toBeNull();
      await stop;
      await expect(second).resolves.toBe('http://127.0.0.1:18711/inference');
      expect(children.map((child) => child.kills)).toEqual([['SIGTERM'], []]);
      expect(mgr.status()).toMatchObject({ state: 'running', owned: true, pid: 2 });
    } finally {
      await mgr.stop();
    }
  });

  it('serializes two local startups targeting the same port and reuses the owner', async () => {
    const children: FakeChildProcess[] = [];
    const options = {
      fileExists: () => true,
      probePort: async () => false,
      probeHealth: async () => children.some((child) => child.signalCode === null),
      spawnProcess: () => {
        const child = new FakeChildProcess(children.length + 1);
        children.push(child);
        return child;
      },
    };
    const owner = new SvcAsrManager(options);
    const borrower = new SvcAsrManager(options);
    const cfg = { ...localAsrConfig, asr: { ...localAsrConfig.asr, port: 18712 } };
    try {
      const endpoint = 'http://127.0.0.1:18712/inference';
      await expect(Promise.all([owner.ensureReady(cfg), borrower.ensureReady(cfg)])).resolves.toEqual([endpoint, endpoint]);
      expect(children).toHaveLength(1);
      expect(owner.status()).toMatchObject({ owned: true, pid: 1 });
      await borrower.stop();
      expect(children[0]!.kills).toHaveLength(0);
    } finally {
      await Promise.all([owner.stop(), borrower.stop()]);
    }
    expect(children[0]!.kills).toEqual(['SIGTERM']);
  });

  it('adopts an already-healthy external server without spawning or stopping it', async () => {
    const diags: SvcAsrDiagnostic[] = [];
    const spawnProcess = vi.fn();
    const killTree = vi.fn(async () => {});
    const mgr = new SvcAsrManager({
      onDiagnostic: (d) => diags.push(d),
      spawnProcess,
      killTree,
      probeHealth: async () => true,
      fileExists: () => true,
    });

    const endpoint = await mgr.ensureReady({
      enabled: true,
      officialJar: '',
      javaPath: '',
      compatibilityVersion: 20,
      transcriptionEndpoint: 'http://127.0.0.1:8790/inference',
      asr: { executable: 'I:/whispercpp/Release-CUDA/whisper-server.exe', model: 'J:/models/turbo.bin' },
    });

    expect(endpoint).toBe('http://127.0.0.1:8790/inference');
    expect(spawnProcess).not.toHaveBeenCalled();
    expect(mgr.status()).toMatchObject({ state: 'adopted-external', owned: false, pid: null });
    expect(diags.some((d) => d.event === 'svc-asr.adopted')).toBe(true);

    await mgr.stop();
    expect(killTree).not.toHaveBeenCalled();
    expect(mgr.status().state).toBe('stopped');
  });

  it('spawns local ASR with exact args + extraPath, waits for health, and kills child on stop()', async () => {
    const spawns: Array<{ exe: string; args: string[]; opts: SvcAsrSpawnOptions; proc: FakeChildProcess }> = [];
    let probeCount = 0;
    const diags: SvcAsrDiagnostic[] = [];
    const mgr = new SvcAsrManager({
      onDiagnostic: (d) => diags.push(d),
      fileExists: () => true,
      probePort: async () => false,
      pollIntervalMs: 5,
      probeHealth: async () => {
        probeCount++;
        return probeCount >= 3;
      },
      spawnProcess: (exe, args, opts) => {
        const proc = new FakeChildProcess(4242);
        spawns.push({ exe, args, opts, proc });
        return proc;
      },
    });

    const endpoint = await mgr.ensureReady({
      enabled: true,
      officialJar: '',
      javaPath: '',
      compatibilityVersion: 20,
      asr: {
        mode: 'managed',
        executable: '/opt/whisper/whisper-server',
        model: '/opt/models/turbo.bin',
        port: 8792,
        language: 'zh',
        threads: 6,
        convert: true,
        extraPath: ['/usr/local/cuda/bin'],
        extraArgs: ['--no-timestamps'],
      },
    });

    expect(endpoint).toBe('http://127.0.0.1:8792/inference');
    expect(spawns).toHaveLength(1);
    expect(spawns[0]!.args).toEqual([
      '-m', '/opt/models/turbo.bin',
      '--host', '127.0.0.1',
      '--port', '8792',
      '--language', 'zh',
      '-t', '6',
      '--convert',
      '--no-timestamps',
    ]);
    expect(spawns[0]!.opts.cwd).toBe('/opt/whisper');
    const pathVal = Object.entries(spawns[0]!.opts.env).find(([k]) => /^path$/i.test(k))?.[1] ?? '';
    expect(pathVal.startsWith('/usr/local/cuda/bin')).toBe(true);
    expect(mgr.status()).toMatchObject({ state: 'running', owned: true, pid: 4242, restarts: 0 });
    expect(diags.some((d) => d.event === 'svc-asr.ready')).toBe(true);

    await mgr.stop();
    expect(spawns[0]!.proc.kills).toEqual(['SIGTERM']);
    expect(mgr.status()).toMatchObject({ state: 'stopped', owned: false, pid: null });
  });

  it('reports missing executable or model without throwing', async () => {
    const diags: SvcAsrDiagnostic[] = [];
    const spawnProcess = vi.fn();
    const mgr = new SvcAsrManager({
      onDiagnostic: (d) => diags.push(d),
      probeHealth: async () => false,
      probePort: async () => false,
      fileExists: () => false,
      spawnProcess,
    });

    const endpoint = await mgr.ensureReady({
      enabled: true,
      officialJar: '',
      javaPath: '',
      compatibilityVersion: 20,
      asr: { executable: '/missing/whisper-server', model: '/missing/model.bin' },
    });

    expect(endpoint).toBeNull();
    expect(spawnProcess).not.toHaveBeenCalled();
    expect(mgr.status()).toMatchObject({ state: 'error', lastError: 'ASR_BINARY_OR_MODEL_NOT_FOUND' });
    expect(diags.some((d) => d.event === 'svc-asr.missing-files' && d.level === 'warn')).toBe(true);
  });

  it('restarts on unexpected exit and self-heals after 3 consecutive errors or dead external server', async () => {
    let procs: FakeChildProcess[] = [];
    let externalUp = false;
    let nextPid = 1000;
    const mgr = new SvcAsrManager({
      fileExists: () => true,
      probePort: async () => false,
      pollIntervalMs: 5,
      backoffMs: [15, 25],
      probeHealth: async () => procs.some((p) => p.exitCode === null && p.signalCode === null) || externalUp,
      spawnProcess: () => {
        const proc = new FakeChildProcess(++nextPid);
        procs.push(proc);
        return proc;
      },
    });

    const cfg = {
      enabled: true,
      officialJar: '',
      javaPath: '',
      compatibilityVersion: 20,
      asr: { executable: '/bin/whisper-server', model: '/models/turbo.bin', port: 8793 },
    };

    try {
      await mgr.ensureReady(cfg);
      expect(mgr.status().pid).toBe(1001);

      procs[0]!.crash(137);
      await vi.waitFor(() => expect(mgr.status()).toMatchObject({ state: 'running', pid: 1002, restarts: 1 }));

      mgr.notifyTranscriptionError('ASR_TIMEOUT', 'timed out #1');
      mgr.notifyTranscriptionError('ASR_TIMEOUT', 'timed out #2');
      expect(mgr.status().consecutiveErrors).toBe(2);
      mgr.notifyTranscriptionSuccess();
      expect(mgr.status().consecutiveErrors).toBe(0);

      mgr.notifyTranscriptionError('ASR_TIMEOUT', 'timed out A');
      mgr.notifyTranscriptionError('ASR_TIMEOUT', 'timed out B');
      mgr.notifyTranscriptionError('ASR_TIMEOUT', 'timed out C');
      await vi.waitFor(() => expect(mgr.status()).toMatchObject({ state: 'running', pid: 1003, restarts: 2 }));
    } finally {
      await mgr.stop();
    }

    // External-down fallback spawns local managed server
    procs.length = 0;
    externalUp = true;
    let adoptedHealthy = true;
    const fallbackMgr = new SvcAsrManager({
      fileExists: () => true,
      probePort: async () => false,
      pollIntervalMs: 5,
      probeHealth: async () => (procs.length > 0 ? true : adoptedHealthy),
      spawnProcess: () => {
        const proc = new FakeChildProcess(9001);
        procs.push(proc);
        return proc;
      },
    });
    try {
      await fallbackMgr.ensureReady(cfg);
      expect(fallbackMgr.status()).toMatchObject({ state: 'adopted-external', owned: false });

      adoptedHealthy = false;
      fallbackMgr.notifyTranscriptionError('ASR_PROCESSING_FAILED', 'ECONNREFUSED');
      fallbackMgr.notifyTranscriptionError('ASR_PROCESSING_FAILED', 'ECONNREFUSED');
      fallbackMgr.notifyTranscriptionError('ASR_PROCESSING_FAILED', 'ECONNREFUSED');
      await vi.waitFor(() => expect(fallbackMgr.status()).toMatchObject({ state: 'running', owned: true, pid: 9001 }));
    } finally {
      await fallbackMgr.stop();
    }
  });

  it('waitReady(signal) awaits in-flight startup and aborts cleanly when signal fires first', async () => {
    let probeReady = false;
    const procs: FakeChildProcess[] = [];
    const mgr = new SvcAsrManager({
      fileExists: () => true,
      probePort: async () => false,
      pollIntervalMs: 10,
      probeHealth: async () => probeReady,
      spawnProcess: () => {
        const proc = new FakeChildProcess(777);
        procs.push(proc);
        return proc;
      },
    });
    const cfg = {
      enabled: true,
      officialJar: '',
      javaPath: '',
      compatibilityVersion: 20,
      asr: { executable: '/bin/whisper-server', model: '/models/turbo.bin', port: 8796 },
    };

    try {
      const startP = mgr.ensureReady(cfg);
      await vi.waitFor(() => expect(procs).toHaveLength(1));

      await expect(mgr.waitReady(AbortSignal.timeout(15))).rejects.toThrow();

      let resolved = false;
      const waitP = mgr.waitReady().then(() => { resolved = true; });
      expect(resolved).toBe(false);
      probeReady = true;
      await Promise.all([startP, waitP]);
      expect(resolved).toBe(true);
    } finally {
      await mgr.stop();
    }
  });
});

describe('SvcHearing timeout and error callbacks', () => {
  it('maps timeout aborts to ASR_TIMEOUT and triggers onError / onSuccess callbacks', async () => {
    const errors: Array<{ code: string; detail?: string }> = [];
    let successes = 0;
    const delivered: VoiceTranscript[] = [];
    let mode: 'hang' | 'ok' = 'hang';

    const hearing = new SvcHearing({
      timeoutMs: 30,
      speaker: (uuid) => ({ name: uuid, uuid }),
      decoder: () => ({ encode: () => Buffer.alloc(0), decode: () => new Int16Array(960).fill(800) }),
      current: () => true,
      transcribe: async (_wav, signal) => {
        if (mode === 'ok') return '你好';
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      },
      onError: (code, detail) => errors.push({ code, detail }),
      onSuccess: () => { successes++; },
      deliver: (row) => delivered.push(row),
    });

    try {
      const sendUtterance = (offset: number) => {
        for (let i = 1; i <= 9; i++) {
          hearing.receive({
            kind: 'nearby', bytes: 1, heard: 'unknown', opus: Buffer.from([i]),
            speakerUuid: 'alice', channelUuid: 'c', sequence: String(offset + i), ended: false,
          });
        }
        hearing.receive({
          kind: 'nearby', bytes: 0, heard: 'unknown', opus: Buffer.alloc(0),
          speakerUuid: 'alice', channelUuid: 'c', sequence: String(offset + 10), ended: true,
        });
      };

      sendUtterance(0);
      await vi.waitFor(() => expect(errors).toHaveLength(1));
      expect(errors[0]!.code).toBe('ASR_TIMEOUT');
      expect(hearing.status().lastError).toBe('ASR_TIMEOUT');

      mode = 'ok';
      sendUtterance(100);
      await vi.waitFor(() => expect(delivered).toHaveLength(1));
      expect(successes).toBe(1);
    } finally {
      hearing.close();
    }
  });
});

describe('SimpleVoiceChatLane integrated ASR lifecycle', () => {
  it('starts ASR on attach, keeps it warm across disconnect, and stops it on stop() or disabled config', async () => {
    const { bot, client } = fakeBot();
    let gate = true;
    let enabled = true;
    const procs: FakeChildProcess[] = [];
    const asr = new SvcAsrManager({
      fileExists: () => true,
      probePort: async () => false,
      pollIntervalMs: 5,
      probeHealth: async () => procs.length > 0,
      spawnProcess: () => {
        const proc = new FakeChildProcess(5050);
        procs.push(proc);
        return proc;
      },
    });

    const lane = new SimpleVoiceChatLane({
      asr,
      config: () => ({
        enabled,
        officialJar: '',
        javaPath: '',
        compatibilityVersion: 20,
        bindHost: '127.0.0.1',
        asr: { executable: '/bin/whisper-server', model: '/models/turbo.bin', port: 8794 },
      }),
      blob: () => null,
      opus: () => ({ encode: () => Buffer.alloc(0), decode: () => new Int16Array(960).fill(800), close() {} }),
      resolveUdpHost: async () => '127.0.0.1',
    });

    const ctx = {
      bot,
      stillCurrent: () => client.state === 'play' && gate,
      speaker: () => ({ name: 'Alice', uuid: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' }),
      deliver: () => {},
    };

    lane.sync(ctx);
    await vi.waitFor(() => expect(lane.status().asr).toMatchObject({ state: 'running', owned: true, pid: 5050 }));

    // Transient backend switch disconnects client but keeps ASR warm
    gate = false;
    lane.sync();
    expect(lane.attached).toBe(false);
    expect(lane.status().asr.state).toBe('running');
    expect(procs[0]!.kills).toHaveLength(0);

    // Re-attach keeps reusing the same warm ASR process
    gate = true;
    lane.sync(ctx);
    expect(procs).toHaveLength(1);

    // Disabling SVC stops owned ASR
    enabled = false;
    lane.sync(ctx);
    await vi.waitFor(() => expect(procs[0]!.kills).toEqual(['SIGTERM']));
    await lane.stop();
    expect(lane.status().asr.state).toBe('stopped');
  });
});

describe('applyServerProfile simpleVoiceChat.asr inheritance', () => {
  const base = {
    host: 'fallback.example.test',
    username: 'ag_test',
    simpleVoiceChat: {
      enabled: false,
      officialJar: '',
      javaPath: '',
      compatibilityVersion: 20,
      asr: {
        mode: 'auto' as const,
        executable: 'I:/whispercpp/Release-CUDA/whisper-server.exe',
        model: 'J:/models/turbo.bin',
        port: 8790,
      },
    },
    servers: {
      noSvc: { host: 'plain.example.test' },
      disabledSvc: {
        host: 'disabled.example.test',
        simpleVoiceChat: { enabled: false, officialJar: '', javaPath: '', compatibilityVersion: 20 },
      },
      withSvc: {
        host: 'svc.example.test',
        simpleVoiceChat: {
          enabled: true,
          officialJar: '/codec.jar',
          javaPath: '',
          compatibilityVersion: 20,
        },
      },
      withOverride: {
        host: 'override.example.test',
        simpleVoiceChat: {
          enabled: true,
          officialJar: '/codec.jar',
          javaPath: '',
          compatibilityVersion: 20,
          asr: { mode: 'external' as const },
        },
      },
    },
  };

  it('inherits top-level simpleVoiceChat.asr only when the server profile enables simpleVoiceChat and omits asr', () => {
    const plain = applyServerProfile({ ...base, server: 'noSvc' }, {});
    expect(plain.simpleVoiceChat).toBeUndefined();
    const disabled = applyServerProfile({ ...base, server: 'disabledSvc' }, {});
    expect(disabled.simpleVoiceChat?.asr).toBeUndefined();

    const withSvc = applyServerProfile({ ...base, server: 'withSvc' }, {});
    expect(withSvc.simpleVoiceChat?.asr).toEqual(base.simpleVoiceChat.asr);

    const withOverride = applyServerProfile({ ...base, server: 'withOverride' }, {});
    expect(withOverride.simpleVoiceChat?.asr).toEqual({ mode: 'external' });
  });
});
