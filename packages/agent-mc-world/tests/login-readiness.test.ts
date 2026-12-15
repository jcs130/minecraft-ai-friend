import { EventEmitter } from 'node:events';
import mineflayer from 'mineflayer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Bridge, type BridgeOptions } from '../core/bridge.ts';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const bridges: Bridge[] = [];
afterEach(async () => {
  await Promise.all(bridges.splice(0).map(b => b.stop()));
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function scopedLoginRig(confirmation: 'plugin' | 'mc-auth-success' = 'plugin', session = false, onServerReady?: BridgeOptions['onServerReady'],
  policy: Pick<BridgeOptions, 'reconnectMode' | 'autoReconnect' | 'maxReconnectAttempts'> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'login-reconnect-')), configFile = join(dir, 'accounts.json');
  writeFileSync(configFile, JSON.stringify({ enabled: true, accounts: [{ server: 'example.test:25565', username: 'tester',
    credentialEnv: 'AGENT_MC_RECONNECT_FIXTURE', command: 'login', timeoutMs: 1000 }] }));
  vi.stubEnv('AGENT_MC_RECONNECT_FIXTURE', 'private-reconnect-fixture');
  const bots = Array.from({ length: policy.reconnectMode === 'persistent' ? 10 : 3 }, () => {
    const bot = Object.assign(new EventEmitter(), { _client: new EventEmitter(), loadPlugin() {},
      chat: vi.fn(), quit: vi.fn(), entity: { position: { x: 0, y: 64, z: 0 } },
      world: { getColumnAt: vi.fn((_position: { x: number; y: number; z: number }) => null as object | null) } });
    bot.quit.mockImplementation((reason?: string) => { bot.emit('end', reason); });
    return bot;
  });
  const create = vi.spyOn(mineflayer, 'createBot').mockImplementation(() => { throw Error('Unexpected connection attempt'); });
  for (const bot of bots) create.mockReturnValueOnce(bot as never);
  const log = { info: vi.fn(), warn() {}, error() {}, debug() {}, trace() {}, emit() {}, child() { return this; } };
  const onSpawn = vi.fn(), onDisconnect = vi.fn();
  const bridge = new Bridge({ host: 'example.test', port: 25565, username: 'tester', version: '1.21.1', viewerPort: 0,
    ...policy, onServerReady, loginConfigFile: () => session ? '' : configFile, loginConfirmation: () => confirmation, log: log as never, onSpawn, onDisconnect });
  bridges.push(bridge); Object.assign(bridge, { installSpawnGear() {} });
  const message = (index: number, text: string) => bots[index]!.emit('message', { toString: () => text }, 'system');
  return { bridge, bots, create, log, onSpawn, onDisconnect, message,
    close: async () => { await bridge.stop(); rmSync(dir, { recursive: true, force: true }); } };
}

describe('opt-in persistent recovery', () => {
  function rig(autoReconnect = true) {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    return scopedLoginRig('mc-auth-success', true, undefined,
      { reconnectMode: 'persistent', maxReconnectAttempts: 2, autoReconnect });
  }
  afterEach(() => { vi.useRealTimers(); });

  it('recovers after Server closed and two limbo deaths, then resets only in the authenticated world', async () => {
    const r = rig();
    try {
      r.bridge.start();
      r.bots[0]!.world.getColumnAt.mockReturnValue({});
      r.bots[0]!.emit('spawn'); r.message(0, 'MC_AUTH_SUCCESS');
      expect(r.bridge.connected).toBe(true);
      r.bots[0]!.emit('kicked', 'Server closed');
      r.bots[0]!.emit('end', 'socketClosed');
      await vi.advanceTimersByTimeAsync(2700);
      for (const attempt of [1, 2]) {
        const bot = r.bots[attempt]!;
        bot.emit('spawn'); bot.emit('death');
        await vi.advanceTimersByTimeAsync(10_000);
        bot.emit('death');
        await vi.advanceTimersByTimeAsync(5_000);
        expect(bot.quit).toHaveBeenCalledOnce();
        expect(r.bridge.connectionState).toMatchObject({ phase: 'retrying', reconnects: attempt + 1 });
        await vi.advanceTimersByTimeAsync(attempt === 1 ? 9000 : 27_000);
      }
      expect(r.create).toHaveBeenCalledTimes(4);
      expect(r.onDisconnect).toHaveBeenCalledTimes(3);
      expect(r.onDisconnect).toHaveBeenLastCalledWith(expect.stringContaining('未进入世界'), true, 2);
      const body = r.bots[3]!;
      body.emit('spawn'); r.message(3, 'MC_AUTH_SUCCESS');
      expect(r.bridge.connectionState).toMatchObject({ ready: false, reconnects: 3 });
      body.world.getColumnAt.mockReturnValue({}); body.emit('chunkColumnLoad', {});
      await vi.advanceTimersByTimeAsync(600_000);
      expect(r.bridge.connectionState).toMatchObject({ phase: 'online', ready: true, reconnects: 0 });
      expect(r.onSpawn).toHaveBeenCalledTimes(2);
      expect(r.create).toHaveBeenCalledTimes(4);
      for (const bot of r.bots) expect(bot.chat).not.toHaveBeenCalled();
    } finally { await r.close(); }
  });
  it('bounds the maintenance backoff, ignores stale events and stops the pending timer', async () => {
    const r = rig();
    try {
      r.bridge.start();
      for (const [i, wait] of [2700, 4500, 27000, 54000, 108000, 216000, 270000, 270000].entries()) {
        r.bots[i]!.emit('kicked', 'Server is restarting');
        await vi.advanceTimersByTimeAsync(wait - 1);
        expect(r.create).toHaveBeenCalledTimes(i + 1);
        await vi.advanceTimersByTimeAsync(1);
        r.bots[i]!.emit('end', 'socketClosed');
        expect(r.create).toHaveBeenCalledTimes(i + 2);
      }
      r.bots[8]!.emit('end', 'socketClosed');
      await r.bridge.stop();
      r.bridge.reconnectNow('server ready');
      await vi.advanceTimersByTimeAsync(600_000);
      expect(r.create).toHaveBeenCalledTimes(9);
      expect(r.bridge.connectionState.phase).toBe('stopped');
    } finally { await r.close(); }
  });
  it('retries strict login success without a world and cancels the old timer on a server-ready signal', async () => {
    const r = rig();
    try {
      r.bridge.start();
      r.bots[0]!.emit('spawn'); r.message(0, 'MC_AUTH_SUCCESS');
      await vi.advanceTimersByTimeAsync(90_000);
      expect(r.bots[0]!.quit).toHaveBeenCalledOnce();
      r.bridge.reconnectNow('running');
      r.bridge.reconnectNow('duplicate');
      await vi.advanceTimersByTimeAsync(3_000);
      expect(r.create).toHaveBeenCalledTimes(2);
      expect(r.onSpawn).not.toHaveBeenCalled();
    } finally { await r.close(); }
  });
  it('retains the backoff across short lives and resets it after a stable minute', async () => {
    const r = rig();
    try {
      r.bridge.start();
      for (const [i, delay] of [2700, 9000, 27_000, 2700].entries()) {
        const bot = r.bots[i]!;
        bot.world.getColumnAt.mockReturnValue({});
        bot.emit('spawn'); r.message(i, 'MC_AUTH_SUCCESS');
        expect(r.bridge.connectionState).toMatchObject({ phase: 'online', reconnects: 0 });
        if (i === 3) await vi.advanceTimersByTimeAsync(60_000);
        bot.emit('end', 'socketClosed');
        await vi.advanceTimersByTimeAsync(delay - 1);
        expect(r.create).toHaveBeenCalledTimes(i + 1);
        await vi.advanceTimersByTimeAsync(1);
        expect(r.create).toHaveBeenCalledTimes(i + 2);
      }
    } finally { await r.close(); }
  });
  it('does not strand a session-only login in a silent lobby, or override a later rejection', async () => {
    const r = rig();
    try {
      r.bridge.start(); r.bots[0]!.emit('spawn');
      await vi.advanceTimersByTimeAsync(90_000);
      expect(r.bots[0]!.quit).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(2700);
      r.bots[1]!.emit('error', new Error('ECONNRESET'));
      r.bots[1]!.emit('end', 'MC_AUTH_FAILED');
      await vi.advanceTimersByTimeAsync(600_000);
      expect(r.onDisconnect).toHaveBeenLastCalledWith(expect.stringContaining('MC_AUTH_FAILED'), false, 1);
      expect(r.create).toHaveBeenCalledTimes(2);
    } finally { await r.close(); }
  });
  it.each(['Wrong password', '§c密码错误', 'You logged in from another location', '账号在其他位置登录',
    'multiplayer.disconnect.duplicate_login', 'multiplayer.disconnect.banned', 'multiplayer.disconnect.not_whitelisted',
    'multiplayer.disconnect.incompatible', '被服务器断开(版本):版本不匹配',
    'You are banned during maintenance', '未加入白名单'])('does not retry an explicit rejection: %s', async reason => {
    const r = rig();
    try {
      r.bridge.start(); r.bots[0]!.emit('kicked', { text: reason });
      r.bridge.reconnectNow('server ready');
      await vi.advanceTimersByTimeAsync(600_000);
      expect(r.onDisconnect).toHaveBeenCalledWith(expect.any(String), false, 0);
      expect(r.bridge.connectionState.phase).toBe('stopped');
      expect(r.create).toHaveBeenCalledOnce();
    } finally { await r.close(); }
  });
  it('retains a blocked receipt even if end beats the queued login handler', async () => {
    const r = rig();
    try {
      r.bridge.start(); r.message(0, 'Wrong password'); r.bots[0]!.emit('end', 'socketClosed');
      await vi.advanceTimersByTimeAsync(600_000);
      expect(r.onDisconnect).toHaveBeenCalledWith(expect.any(String), false, 0);
      expect(r.create).toHaveBeenCalledOnce();
    } finally { await r.close(); }
  });
  it('keeps the configured budget for unknown kicks and respects autoReconnect=false', async () => {
    for (const auto of [true, false]) {
      const r = rig(auto);
      try {
        r.bridge.start();
        for (let i = 0; i <= (auto ? 2 : 0); i++) {
          r.bots[i]!.emit('kicked', 'custom server rule');
          await vi.advanceTimersByTimeAsync(600_000);
        }
        expect(r.bridge.connectionState.phase).toBe('stopped');
        expect(r.onDisconnect).toHaveBeenLastCalledWith(expect.any(String), false, auto ? 2 : 0);
      } finally { await r.close(); vi.restoreAllMocks(); }
    }
  });
});

describe('login readiness', () => {
  it.each(['configuration', 'play-awaiting-position'])('defers World activation until its bot getter is usable: %s', async boundary => {
    const onReady = vi.fn();
    const r = scopedLoginRig('plugin', false, onReady);
    const write = vi.fn();
    const bot = r.bots[0]!, client = Object.assign(bot._client, { state: 'configuration', write });
    try {
      r.bridge.start();
      bot.emit('inject_allowed');
      bot.emit('spawn'); // Proxy lobby already supplied a spawn; backend position has not arrived.
      if (boundary === 'play-awaiting-position') { client.state = 'play'; client.emit('state', 'play'); }
      r.message(0, 'MC_AUTH_STATE {"username":"tester","authorized":true,"status":"authenticated"}');
      expect(r.bridge.bot).toBeNull();
      expect(onReady).not.toHaveBeenCalled();
      expect(r.onSpawn).not.toHaveBeenCalled();
      r.onSpawn.mockImplementation(() => expect(r.bridge.bot).toBe(bot));
      client.state = 'play'; client.emit('state', 'play');
      client.emit('position', { x: 5, y: 64, z: 8 });
      expect(r.onSpawn).toHaveBeenCalledOnce();
      expect(r.bridge.connected).toBe(true);
      client.emit('position', { x: 6, y: 64, z: 8 }); bot.emit('spawn');
      expect(r.onSpawn).toHaveBeenCalledOnce();
      await r.bridge.stop(); client.emit('position', {});
      expect(onReady).toHaveBeenCalledOnce();
      expect(onReady).toHaveBeenCalledWith(bot, true);
      expect(write.mock.calls.flat().map(x => x?.channel)).not.toContain('qiandengji:agent');
      expect(r.onSpawn).toHaveBeenCalledOnce();
    } finally { await r.close(); }
  });

  it('preserves the missing-prompt diagnosis in the actual disconnect and connection state',async()=>{
    vi.useFakeTimers();const r=scopedLoginRig();
    try{
      r.bridge.start();r.bots[0]!.emit('spawn');await vi.advanceTimersByTimeAsync(1000);
      expect(r.bridge.connectionState).toMatchObject({phase:'retrying',ready:false,serverLogin:{reason:'request-not-detected'}});
      expect(r.bots[0]!.chat).not.toHaveBeenCalled();
      expect(r.bots[0]!.quit).toHaveBeenCalledWith(expect.stringContaining('未识别到服务器登录提示'));
      expect(r.onDisconnect).toHaveBeenLastCalledWith(expect.stringContaining('尚未提交密码'),true,0);
      expect(JSON.stringify(r.log.info.mock.calls)).not.toContain('private-reconnect-fixture');
    }finally{await r.close();vi.useRealTimers();}
  });
  it('owns respawn dispatch and cancels it when the connection stops', async () => {
    vi.useFakeTimers();
    const bot = Object.assign(new EventEmitter(), { _client: new EventEmitter(), loadPlugin() {}, quit() {},
      health: 20, respawn: vi.fn(), entity: { position: { x: 0, y: 64, z: 0 } } });
    const create = vi.spyOn(mineflayer, 'createBot').mockReturnValue(bot as never);
    const log = { info() {}, warn() {}, error() {}, debug() {}, trace() {}, emit() {}, child() { return this; } };
    const onRespawn = vi.fn();
    const bridge = new Bridge({ host: 'example.test', port: 25565, username: 'tester', version: '1.21.1', viewerPort: 0,
      log: log as never, onSpawn() {}, onRespawn, onDisconnect() {} });
    bridges.push(bridge); Object.assign(bridge, { installSpawnGear() {} });
    try {
      bridge.start(); bot.emit('spawn');
      expect(create.mock.calls[0]![0]).toMatchObject({ respawn: false });
      bot.health = 0; bot.emit('death');
      await vi.advanceTimersByTimeAsync(3999);
      expect(bot.respawn).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(bot.respawn).toHaveBeenCalledOnce();
      bot.health = 20; bot.emit('spawn');
      expect(onRespawn).toHaveBeenCalledOnce();
      bot.health = 0; bot.emit('death');
      await bridge.stop(); await vi.advanceTimersByTimeAsync(5000);
      bot.emit('death'); await vi.advanceTimersByTimeAsync(5000);
      expect(bot.respawn).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });
  it('keeps the real network error through end and retry, then clears it only after usable spawn', async () => {
    vi.useFakeTimers();
    const makeBot = () => Object.assign(new EventEmitter(), { _client: new EventEmitter(), loadPlugin() {}, quit() {},
      entity: { position: { x: 0, y: 64, z: 0 } } });
    const first = makeBot(), second = makeBot(), onDisconnect = vi.fn();
    vi.spyOn(mineflayer, 'createBot').mockReturnValueOnce(first as never).mockReturnValueOnce(second as never);
    const log = { info() {}, warn() {}, error() {}, debug() {}, trace() {}, emit() {}, child() { return this; } };
    const bridge = new Bridge({ host: 'example.test', port: 25565, username: 'tester', version: '1.20.6', viewerPort: 0,
      log: log as never, onSpawn() {}, onDisconnect });
    bridges.push(bridge); Object.assign(bridge, { installSpawnGear() {} });
    try {
      bridge.start();
      first.emit('error', Object.assign(new Error('connect ETIMEDOUT 203.0.113.5:25565'), { code: 'ETIMEDOUT' }));
      first.emit('end', 'socketClosed');
      expect(onDisconnect).toHaveBeenCalledWith('网络:connect ETIMEDOUT 203.0.113.5:25565', true, 0);
      expect(bridge.connectionState).toMatchObject({ phase: 'retrying', ready: false,
        failure: '网络:connect ETIMEDOUT 203.0.113.5:25565' });
      await vi.advanceTimersByTimeAsync(3000);
      expect(bridge.connectionState.phase).toBe('connecting');
      expect(bridge.connectionState.failure).toContain('ETIMEDOUT');
      first.emit('error', new Error('late old connection error'));
      expect(bridge.connectionState.failure).toContain('ETIMEDOUT');
      second.emit('spawn');
      expect(bridge.connectionState).toMatchObject({ phase: 'online', failure: null, ready: true });
      await bridge.stop(); second.emit('error', new Error('late stopped connection error'));
      expect(bridge.connectionState).toMatchObject({ phase: 'stopped', failure: null, ready: false });
    } finally { vi.useRealTimers(); }
  });
  it('retains a translated kick instead of replacing it with the following generic close', () => {
    const bot = Object.assign(new EventEmitter(), { _client: new EventEmitter(), loadPlugin() {}, quit() {} });
    vi.spyOn(mineflayer, 'createBot').mockReturnValue(bot as never);
    const log = { info() {}, warn() {}, error() {}, debug() {}, trace() {}, emit() {}, child() { return this; } };
    const onDisconnect = vi.fn();
    const bridge = new Bridge({ host: 'example.test', port: 25565, username: 'tester', version: '1.20.6', viewerPort: 0,
      log: log as never, onSpawn() {}, onDisconnect });
    bridges.push(bridge); bridge.start();
    bot.emit('kicked', { translate: 'multiplayer.disconnect.not_whitelisted' });
    bot.emit('end', 'socketClosed');
    expect(onDisconnect).toHaveBeenCalledOnce();
    expect(bridge.connectionState.failure).toBe('被服务器断开(白名单):multiplayer.disconnect.not_whitelisted');
  });
  it.each(['MC_AUTH_FAILED wrong password', 'MC_AUTH_2FA required'])
  ('stops after explicit rejected authentication instead of resending credentials: %s', async receipt => {
    vi.useFakeTimers();
    const dir = mkdtempSync(join(tmpdir(), 'login-failed-')), configFile = join(dir, 'accounts.json');
    writeFileSync(configFile, JSON.stringify({ enabled: true, accounts: [{ server: 'localhost:25565', username: 'tester',
      credentialEnv: 'UNUSED_TEST_CREDENTIAL', command: 'login' }] }));
    const bot = Object.assign(new EventEmitter(), { _client: new EventEmitter(), loadPlugin() {}, quit: vi.fn(() => bot.emit('end', 'auth failed')) });
    const create = vi.spyOn(mineflayer, 'createBot').mockReturnValue(bot as never), onDisconnect = vi.fn();
    const log = { info() {}, warn() {}, error() {}, debug() {}, trace() {}, emit() {}, child() { return this; } };
    const bridge = new Bridge({ host: 'localhost', port: 25565, username: 'tester', version: '1.20.6', viewerPort: 0,
      loginConfigFile: () => configFile, log: log as never, onSpawn() {}, onDisconnect });
    bridges.push(bridge);
    try {
      bridge.start(); bot.emit('message', { toString: () => receipt }, 'system');
      await vi.advanceTimersByTimeAsync(60_000);
      expect(bot.quit).toHaveBeenCalledOnce(); expect(onDisconnect).toHaveBeenCalledWith('连接关闭:auth failed', false, 0);
      expect(create).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); rmSync(dir, { recursive: true, force: true }); }
  });
  it('retries missing final authorization with increasing backoff and submits once per new connection', async () => {
    vi.useFakeTimers();
    const r = scopedLoginRig();
    try {
      r.bridge.start(); r.bots[0]!.emit('spawn');
      r.message(0, 'MC_AUTH_LOGIN'); r.message(0, 'MC_AUTH_LOGIN repeated');
      await vi.advanceTimersByTimeAsync(0);
      expect(r.bots[0]!.chat).toHaveBeenCalledTimes(1);
      r.message(0, 'MC_AUTH_PASSWORD_OK');
      expect(r.bridge.connected).toBe(false); expect(r.onSpawn).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1000);
      expect(r.bridge.connectionState).toMatchObject({ phase: 'retrying', ready: false, reconnects: 1,
        serverLogin: { reason: 'confirmation-timeout' } });
      expect(r.onDisconnect).toHaveBeenLastCalledWith(expect.stringContaining('确认超时'), true, 0);
      expect(r.bots[0]!.listenerCount('message')).toBe(0);
      r.message(0, 'MC_AUTH_SUCCESS stale');
      await vi.advanceTimersByTimeAsync(2999); expect(r.create).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1); expect(r.create).toHaveBeenCalledTimes(2);
      r.bots[1]!.emit('spawn'); r.message(1, 'MC_AUTH_LOGIN'); r.message(1, 'MC_AUTH_LOGIN repeated');
      await vi.advanceTimersByTimeAsync(0);
      expect(r.bots[1]!.chat).toHaveBeenCalledTimes(1);
      expect(r.bridge.connectionState).toMatchObject({ phase: 'connecting', ready: false, reconnects: 1 });
      await vi.advanceTimersByTimeAsync(1000);
      expect(r.onDisconnect).toHaveBeenLastCalledWith(expect.stringContaining('确认超时'), true, 1);
      expect(r.bridge.connectionState).toMatchObject({ phase: 'retrying', reconnects: 2 });
      await vi.advanceTimersByTimeAsync(9999); expect(r.create).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1); expect(r.create).toHaveBeenCalledTimes(3);
      r.bots[2]!.emit('spawn');
      expect(r.bridge.connected).toBe(false);
      r.message(2, 'MC_AUTH_STATE {"username":"tester","authorized":true,"status":"authenticated"}');
      expect(r.bridge.connectionState).toMatchObject({ phase: 'online', ready: true, reconnects: 0, failure: null });
      expect(r.onSpawn).toHaveBeenCalledOnce();
      expect(JSON.stringify(r.log.info.mock.calls)).not.toContain('private-reconnect-fixture');
      await vi.advanceTimersByTimeAsync(60_000);
      expect(r.create).toHaveBeenCalledTimes(3); expect(r.bots[2]!.quit).not.toHaveBeenCalled();
    } finally { await r.close(); vi.useRealTimers(); }
  });
  it('cancels an authorization-timeout reconnect when manually stopped', async () => {
    vi.useFakeTimers(); const r = scopedLoginRig();
    try {
      r.bridge.start(); await vi.advanceTimersByTimeAsync(1000);
      expect(r.bridge.connectionState.phase).toBe('retrying');
      await r.bridge.stop(); await vi.advanceTimersByTimeAsync(120_000);
      expect(r.create).toHaveBeenCalledOnce();
      expect(r.bridge.connectionState).toMatchObject({ phase: 'stopped', ready: false });
    } finally { await r.close(); vi.useRealTimers(); }
  });
  it('disposes the old login timeout after a kick and waits for the new body to authorize', async () => {
    vi.useFakeTimers(); const r = scopedLoginRig();
    try {
      r.bridge.start(); r.bots[0]!.emit('kicked', 'null'); r.bots[0]!.emit('end', 'socketClosed');
      expect(r.onDisconnect).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(3000);
      expect(r.create).toHaveBeenCalledTimes(2); expect(r.bots[0]!.quit).not.toHaveBeenCalled();
      r.message(0, 'MC_AUTH_SUCCESS stale'); r.bots[0]!.emit('spawn');
      expect(r.bridge.connected).toBe(false);
      r.message(1, 'MC_AUTH_SUCCESS'); r.bots[1]!.emit('spawn');
      await vi.advanceTimersByTimeAsync(60_000);
      expect(r.bridge.connectionState).toMatchObject({ phase: 'online', ready: true });
      expect(r.create).toHaveBeenCalledTimes(2); expect(r.onSpawn).toHaveBeenCalledOnce();
    } finally { await r.close(); vi.useRealTimers(); }
  });
  it.each([undefined, 90_000])('passes the keepalive timeout to the protocol client (%s)', keepAliveTimeoutMs => {
    const bot = Object.assign(new EventEmitter(), { _client: new EventEmitter(), loadPlugin() {}, quit() {} });
    const create = vi.spyOn(mineflayer, 'createBot').mockReturnValue(bot as never);
    const log = { info() {}, warn() {}, error() {}, debug() {}, trace() {}, emit() {}, child() { return this; } };
    const bridge = new Bridge({ host: 'localhost', port: 25565, username: 'tester', version: '1.20.6',
      viewerPort: 0, keepAliveTimeoutMs, log: log as never, onSpawn() {}, onDisconnect() {} });
    bridges.push(bridge); bridge.start();
    expect(create.mock.calls[0]![0]).toMatchObject({ checkTimeoutInterval: keepAliveTimeoutMs ?? 60_000 });
  });
  it.each(['spawn-first', 'auth-first'])('requires both real spawn and configured authentication: %s', async order => {
    const dir = mkdtempSync(join(tmpdir(), 'login-ready-'));
    const configFile = join(dir, 'accounts.json');
    writeFileSync(configFile, JSON.stringify({ enabled: true, accounts: [{ server: 'localhost:25565', username: 'tester',
      credentialEnv: 'UNUSED_TEST_CREDENTIAL', command: 'login', requestMarkers: ['AUTH_LOGIN'],
      successMarkers: ['AUTH_SUCCESS'], failureMarkers: ['AUTH_FAILED'] }] }));
    const bot = Object.assign(new EventEmitter(), { _client: new EventEmitter(), loadPlugin() {}, quit() {},
      entity: { position: { x: 0, y: 64, z: 0 } } });
    vi.spyOn(mineflayer, 'createBot').mockReturnValue(bot as never);
    const log = { info() {}, warn() {}, error() {}, debug() {}, trace() {}, emit() {}, child() { return this; } };
    const onSpawn = vi.fn();
    const bridge = new Bridge({ host: 'localhost', port: 25565, username: 'tester', version: '1.20.6', viewerPort: 0,
      log: log as never, loginConfigFile: () => configFile, onSpawn, onDisconnect() {} });
    bridges.push(bridge); Object.assign(bridge, { installSpawnGear() {} });
    const auth = () => bot.emit('message', { toString: () => 'AUTH_SUCCESS' }, 'system');
    try {
      bridge.start();
      if (order === 'spawn-first') bot.emit('spawn'); else auth();
      expect(bridge.bot).toBeNull(); expect(onSpawn).not.toHaveBeenCalled();
      if (order === 'spawn-first') auth(); else bot.emit('spawn');
      expect(bridge.connected).toBe(true); expect(onSpawn).toHaveBeenCalledOnce();
      await bridge.stop(); auth(); bot.emit('spawn');
      expect(bridge.bot).toBeNull(); expect(bridge.connectionState.spawnReceived).toBe(false);
      expect(onSpawn).toHaveBeenCalledOnce();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it('receives login messages before spawn without exposing the temporary entity as an operable body', () => {
    const bot = Object.assign(new EventEmitter(), {
      _client: new EventEmitter(), loadPlugin() {}, quit() {},
      entity: { position: { x: 0, y: -4207, z: 0 } },
    });
    vi.spyOn(mineflayer, 'createBot').mockReturnValue(bot as never);
    const seen: string[] = [];
    const log = { info() {}, warn() {}, error() {}, debug() {}, trace() {}, emit() {}, child() { return this; } };
    const bridge = new Bridge({ host: 'localhost', port: 25565, username: 'tester', version: '1.20.6', viewerPort: 0,
      log: log as never, onSpawn() {}, onDisconnect() {},
      onBotCreated: live => live.on('message', message => { seen.push(message.toString()); }) });
    bridges.push(bridge);
    Object.assign(bridge, { installSpawnGear() {} });
    bridge.start();
    bot.emit('message', { toString: () => 'Authentication required' }, 'system');
    expect(seen).toEqual(['Authentication required']);
    expect(bridge.bot).toBeNull();
    expect(bridge.connected).toBe(false);
    bot.emit('spawn');
    expect(bridge.bot).toBe(bot);
    expect(bridge.connected).toBe(true);
    bot.emit('end', 'Disconnected');
    expect(bridge.bot).toBeNull();
    bot.emit('spawn');
    expect(bridge.connected).toBe(false);
  });

  it('turns MaxAuth success into SDK online ready and records a player inventory snapshot', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'maxauth-ready-'));
    const configFile = join(dir, 'accounts.json');
    writeFileSync(configFile, JSON.stringify({ enabled: true, accounts: [{
      server: 'mc.tangerinecology.top:25565', username: 'ag_cormy',
      credentialEnv: 'AGENT_MC_MAXAUTH_FIXTURE', command: 'login', timeoutMs: 5000,
      requestMarkers: ['[MaxAuth]', '请执行 /login', '请使用 /login'],
      successMarkers: ['[MaxAuth]» 登录成功', '登录成功', '已成功登录', '已登录'],
      failureMarkers: ['密码错误', '密码不正确', '错误的密码', 'Wrong password'],
    }] }));
    vi.stubEnv('AGENT_MC_MAXAUTH_FIXTURE', 'maxauth-fixture-pass');
    const bot = Object.assign(new EventEmitter(), {
      _client: Object.assign(new EventEmitter(), { state: 'play' }),
      loadPlugin() {}, quit() {}, chat: vi.fn(),
      entity: { position: { x: 0.5, y: 65, z: 0.5 } },
      inventory: { slots: [null, { name: 'bread' }] },
    });
    vi.spyOn(mineflayer, 'createBot').mockReturnValue(bot as never);
    const info = vi.fn();
    const log = { info, warn() {}, error() {}, debug() {}, trace() {}, emit() {}, child() { return this; } };
    const onSpawn = vi.fn();
    const bridge = new Bridge({ host: 'mc.tangerinecology.top', port: 25565, username: 'ag_cormy', version: '1.21.1',
      viewerPort: 0, loginConfigFile: () => configFile, log: log as never, onSpawn, onDisconnect() {} });
    bridges.push(bridge); Object.assign(bridge, { installSpawnGear() {} });
    try {
      bridge.start();
      bot._client.emit('state', 'play');
      bot._client.emit('position', { x: 0.5, y: 65, z: 0.5 });
      bot.emit('spawn');
      expect(bridge.connected).toBe(false);
      expect(bridge.connectionState).toMatchObject({ phase: 'connecting', ready: false });
      expect(bridge.connectionState.serverLogin.stage).toBe('armed');
      bot.emit('message', { toString: () => '[MaxAuth] » 请使用 /login <密码> 登录。' }, 'system');
      await new Promise(r => setTimeout(r, 30));
      expect(bot.chat).toHaveBeenCalledTimes(1);
      expect(String(bot.chat.mock.calls[0][0]).startsWith('/login ')).toBe(true);
      expect(JSON.stringify(info.mock.calls)).not.toContain('maxauth-fixture-pass');
      expect(bridge.connected).toBe(false);
      bot._client.emit('window_items', { windowId: 0, items: [{}, { name: 'bread' }], stateId: 1 });
      expect(bridge.invSynced).toBe(true);
      expect(bridge.connected).toBe(false);
      bot.emit('message', { toString: () => '[MaxAuth] » 你已成功登录。' }, 'system');
      expect(bridge.connectionState.serverLogin).toMatchObject({ stage: 'confirmed' });
      expect(bridge.connected).toBe(true);
      expect(bridge.connectionState).toMatchObject({ phase: 'online', ready: true });
      expect(onSpawn).toHaveBeenCalledOnce();
      expect(bridge.invSynced).toBe(true);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('strict connection-local authentication and world readiness', () => {
  it.each([
    ['success', 'spawn', 'chunks'], ['success', 'chunks', 'spawn'],
    ['spawn', 'success', 'chunks'], ['spawn', 'chunks', 'success'],
    ['chunks', 'success', 'spawn'], ['chunks', 'spawn', 'success'],
  ])('activates exactly once after all three boundaries: %s, %s, %s', async (...order) => {
    const r = scopedLoginRig('mc-auth-success', true), bot = r.bots[0]!;
    try {
      r.bridge.start();
      const dispatch = (event: string) => {
        if (event === 'success') r.message(0, 'MC_AUTH_SUCCESS');
        else if (event === 'spawn') bot.emit('spawn');
        else { bot.world.getColumnAt.mockReturnValue({}); bot.emit('chunkColumnLoad', { x: 0, z: 0 }); }
      };
      for (const event of order.slice(0, 2)) {
        dispatch(event); expect(r.bridge.connected).toBe(false); expect(r.onSpawn).not.toHaveBeenCalled();
      }
      r.onSpawn.mockImplementation(() => expect(r.bridge.bot).toBe(bot));
      dispatch(order[2]!);
      expect(r.bridge.connectionState).toMatchObject({ ready: true, worldReady: true, spawnReceived: true,
        serverLogin: { authSuccessReceived: true } });
      expect(bot.world.getColumnAt).toHaveBeenCalledWith(bot.entity.position);
      expect(r.onSpawn).toHaveBeenCalledOnce();
      for (const event of order) dispatch(event);
      expect(r.onSpawn).toHaveBeenCalledOnce(); expect(bot.chat).not.toHaveBeenCalled();
    } finally { await r.close(); }
  });

  it('requires finite current feet and their loaded column, not an unrelated chunk event', async () => {
    const r = scopedLoginRig('mc-auth-success', true), bot = r.bots[0]!;
    try {
      r.bridge.start(); r.message(0, 'MC_AUTH_SUCCESS'); bot.emit('spawn');
      bot.emit('chunkColumnLoad', { x: 32, z: 0 });
      expect(r.bridge.connectionState.worldReady).toBe(false); expect(r.onSpawn).not.toHaveBeenCalled();
      bot.world.getColumnAt.mockReturnValue({});
      bot.entity.position.x = NaN; bot.emit('chunkColumnLoad', {});
      expect(r.bridge.connected).toBe(false);
      bot.entity.position.x = Infinity; bot.emit('chunkColumnLoad', {});
      expect(r.bridge.connectionState.worldReady).toBe(false);
      bot.entity.position.x = 0; bot.emit('chunkColumnLoad', {});
      expect(r.bridge.connected).toBe(true); expect(r.onSpawn).toHaveBeenCalledOnce();
      bot.entity.position.x = 32;
      bot.world.getColumnAt.mockImplementation(position => position.x === 0 ? {} : null);
      expect(r.bridge.connected).toBe(false); expect(r.bridge.connectionState.worldReady).toBe(false);
    } finally { await r.close(); }
  });

  it('does not unlock a spawned, loaded world through state, title or player success', async () => {
    const r = scopedLoginRig('mc-auth-success', true), bot = r.bots[0]!;
    try {
      r.bridge.start(); bot.world.getColumnAt.mockReturnValue({}); bot.emit('spawn');
      r.message(0, 'MC_AUTH_STATE {"username":"tester","authorized":true,"status":"authenticated"}');
      bot.emit('title', 'MC_AUTH_SUCCESS', 'title'); bot.emit('message', 'MC_AUTH_SUCCESS', 'chat');
      bot.emit('message', 'MC_AUTH_SUCCESS', 'player');
      r.message(0, 'MC_AUTH_SUCCESS {"username":"Else"}'); r.message(0, 'MC_AUTH_SUCCESS Else');
      r.message(0, 'MC_AUTH_SUCCESS_EXTRA'); r.message(0, '<Player> MC_AUTH_SUCCESS');
      expect(r.bridge.connectionState).toMatchObject({ worldReady: true, ready: false,
        serverLogin: { authSuccessReceived: false } });
      expect(r.onSpawn).not.toHaveBeenCalled();
      r.message(0, 'MC_AUTH_SUCCESS tester'); expect(r.bridge.connected).toBe(true);
    } finally { await r.close(); }
  });

  it('keeps a retrying connection for late true success without reconnect or password replay', async () => {
    vi.useFakeTimers(); const r = scopedLoginRig('mc-auth-success'), bot = r.bots[0]!;
    try {
      r.bridge.start(); bot.world.getColumnAt.mockReturnValue({}); bot.emit('spawn');
      r.message(0, 'MC_AUTH_LOGIN'); await vi.advanceTimersByTimeAsync(0);
      expect(bot.chat).toHaveBeenCalledOnce(); await vi.advanceTimersByTimeAsync(1000);
      expect(r.bridge.connectionState).toMatchObject({ ready: false, worldReady: true,
        serverLogin: { stage: 'retrying', authSuccessReceived: false } });
      expect(bot.quit).not.toHaveBeenCalled(); expect(r.onDisconnect).not.toHaveBeenCalled();
      r.message(0, 'MC_AUTH_LOGIN'); r.message(0, '登录成功');
      expect(r.bridge.connected).toBe(false);
      r.message(0, 'MC_AUTH_SUCCESS'); await vi.advanceTimersByTimeAsync(60_000);
      expect(r.bridge.connected).toBe(true); expect(r.onSpawn).toHaveBeenCalledOnce();
      expect(bot.chat).toHaveBeenCalledOnce(); expect(r.create).toHaveBeenCalledOnce();
    } finally { await r.close(); vi.useRealTimers(); }
  });

  it('auto-reconnects mc-auth-success after strict limbo grace timeout or pre-auth void death', async () => {
    vi.useFakeTimers(); const r = scopedLoginRig('mc-auth-success');
    try {
      r.bridge.start(); r.bots[0]!.world.getColumnAt.mockReturnValue({}); r.bots[0]!.emit('spawn');
      r.message(0, 'MC_AUTH_LOGIN'); await vi.advanceTimersByTimeAsync(0);
      r.message(0, 'MC_AUTH_PASSWORD_OK');
      // At 1s login timeout: enters retrying, keeps connection open during grace window
      await vi.advanceTimersByTimeAsync(1000);
      expect(r.bots[0]!.quit).not.toHaveBeenCalled();
      // At 90s grace deadline: still no MC_AUTH_SUCCESS -> disconnects & schedules reconnect
      await vi.advanceTimersByTimeAsync(90_000);
      expect(r.bots[0]!.quit).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(3_000);
      expect(r.create).toHaveBeenCalledTimes(2);
      // Second attempt: dies in limbo void before auth -> reconnects after 15s grace
      r.bots[1]!.emit('death');
      await vi.advanceTimersByTimeAsync(14_999);
      expect(r.bots[1]!.quit).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(r.bots[1]!.quit).toHaveBeenCalledOnce();
    } finally { await r.close(); vi.useRealTimers(); }
  });

  it.each(['MC_AUTH_DENIED login required', 'MC_AUTH_STATE {"username":"tester","authorized":false,"status":"login_required"}'])
  ('revokes immediately and prevents old connection callbacks from restoring readiness: %s', async receipt => {
    vi.useFakeTimers(); const r = scopedLoginRig('mc-auth-success', true), bot = r.bots[0]!;
    try {
      r.bridge.start(); bot.world.getColumnAt.mockReturnValue({}); bot.emit('spawn'); r.message(0, 'MC_AUTH_SUCCESS');
      const staleChunk = bot.listeners('chunkColumnLoad').slice();
      r.message(0, receipt);
      expect(r.bridge.connectionState).toMatchObject({ ready: false, worldReady: true,
        serverLogin: { authSuccessReceived: false } });
      bot.emit('chunkColumnLoad', {}); expect(r.bridge.connected).toBe(false);
      r.message(0, 'MC_AUTH_SUCCESS'); expect(r.bridge.connected).toBe(true);
      expect(r.onSpawn).toHaveBeenCalledOnce();
      bot.emit('end', 'fixture end');
      expect(r.bridge.connectionState).toMatchObject({ ready: false, worldReady: false,
        serverLogin: { authSuccessReceived: false } });
      await vi.advanceTimersByTimeAsync(3000);
      for (const callback of staleChunk) callback({});
      bot.emit('spawn'); r.message(0, 'MC_AUTH_SUCCESS');
      expect(r.bridge.connected).toBe(false); expect(r.bridge.connectionState.spawnReceived).toBe(false);
      const next = r.bots[1]!; next.world.getColumnAt.mockReturnValue({}); next.emit('spawn');
      expect(r.bridge.connected).toBe(false); r.message(1, 'MC_AUTH_SUCCESS');
      expect(r.bridge.connected).toBe(true); expect(r.onSpawn).toHaveBeenCalledTimes(2);
      const stoppedChunk = next.listeners('chunkColumnLoad').slice();
      await r.bridge.stop(); for (const callback of stoppedChunk) callback({});
      r.message(1, 'MC_AUTH_SUCCESS'); next.emit('spawn');
      expect(r.bridge.connectionState).toMatchObject({ ready: false, worldReady: false,
        serverLogin: { authSuccessReceived: false } });
      expect(r.onSpawn).toHaveBeenCalledTimes(2);
    } finally { await r.close(); vi.useRealTimers(); }
  });
});
