import { expect, it, vi } from 'vitest';
import { Bridge } from '../core/bridge.ts';
import { applyServerProfile, validateServerProfile } from '../core/server-profiles.ts';
import {
  configuredViewerServerJoin, formatViewerServerJoinAddress, resolvedPublicServerAddress,
  viewerServerJoin, type ViewerServerJoin,
} from '../core/viewer-server-join.ts';
import { freeViewerPort, viewerBot } from './fixtures/viewer-bot.ts';

const { attach } = vi.hoisted(() => ({ attach: vi.fn() }));
vi.mock('../core/viewer-attachment.ts', () => ({ attachConnectedViewer: attach }));

it('uses current-profile player routes and never inherits an old advertised endpoint', () => {
  const config = { server: 'direct', host: '192.168.1.2', port: 25565, viewerServerAddress: 'stale.example.org:1234',
    servers: {
      direct: { label: 'First', host: 'Server-A.example.org.', port: 25625 },
      proxy: { label: 'Second', host: '10.0.0.7', viewerServerAddress: '[2606:4700::1111]:25630' },
      private: { host: '192.168.0.10' },
      hidden: { host: 'hidden.example.org', viewerServerAddress: 'off' },
    } };
  const direct = applyServerProfile(config, {});
  expect(configuredViewerServerJoin(direct)).toEqual({ address: 'server-a.example.org', port: 25625, title: 'First' });
  const proxy = applyServerProfile(direct, { AGENT_MC_SERVER: 'proxy' });
  expect(configuredViewerServerJoin(proxy)).toEqual({ address: '2606:4700::1111', port: 25630, title: 'Second' });
  expect(configuredViewerServerJoin(applyServerProfile(proxy, { AGENT_MC_SERVER: 'private' }))).toBeNull();
  expect(configuredViewerServerJoin(applyServerProfile(proxy, { AGENT_MC_SERVER: 'hidden' }))).toBeNull();
  expect(configuredViewerServerJoin({ host: 'numeric.example.org', port: 25565 })).toEqual({ address: 'numeric.example.org', port: 25565 });
  expect(configuredViewerServerJoin({ host: '8.8.8.8', port: 25600 })).toEqual({ address: '8.8.8.8', port: 25600 });
});

it('suppresses malformed and local join addresses without echoing their values', () => {
  for (const address of ['localhost', 'host.local', 'node.home.arpa', '127.0.0.1', '100.64.1.2', '172.16.1.1',
    '192.168.1.1', '198.18.0.5', '169.254.1.1', '::1', 'fd12::2', 'fe80::5%0', '::ffff:10.0.0.1',
    '2001:db8::15', '10.0.0.1.', 'example..org', 'https://hostname.org', 'user:pass@public.example.org']) {
    expect(viewerServerJoin(address, 25565)).toBeNull();
    const errors = validateServerProfile('bad', { host: 'public.example.org', viewerServerAddress: address });
    expect(errors).toEqual([expect.stringContaining('viewerServerAddress')]);
    expect(errors.join()).not.toContain(address);
  }
  expect(viewerServerJoin('play.example.org', -1)).toBeNull();
  expect(viewerServerJoin('play.example.org', 25565, 'misleading\u202elabel'))
    .toEqual({ address: 'play.example.org', port: 25565 });
});

it('withholds the address until the exact body is ready and invalidates it on disconnect or generation change', async () => {
  const log = { info() {}, warn() {}, error() {}, debug() {}, trace() {}, emit() {}, child() { return this; } };
  const options = { host: 'worker.example.org', port: 25650, username: 'fixture', version: 'auto',
    viewerPort: await freeViewerPort(), viewerAssetsDir: 'fixture-assets', viewerServerTitle: 'Fixture',
    log: log as never, onSpawn() {}, onDisconnect() {} };
  const bridge = new Bridge(options);
  const { bot, protocol } = viewerBot();
  Object.assign(bot, { quit() {} });
  Object.assign(protocol, { state: 'play' });
  let read: undefined | (() => ViewerServerJoin | null);
  attach.mockImplementationOnce(async (_, viewerOptions: { serverJoin: typeof read }) => {
    read = viewerOptions.serverJoin;
    return { close: vi.fn() };
  });
  Object.assign(bridge, { _bot: bot, started: true, protocolSpawned: true });
  try {
    (bridge as any).startViewer(bot, 0);
    await vi.waitFor(() => expect(read).toBeTypeOf('function'));
    expect(read?.()).toBeNull();
    Object.assign(bridge, { spawnedBot: bot });
    expect(read?.()).toEqual({ address: 'worker.example.org', port: 25650, title: 'Fixture' });
    Object.assign(protocol, { socket: { remoteAddress: '::ffff:192.168.0.5' } });
    expect(read?.()).toBeNull();
    Object.assign(protocol, { socket: { remoteAddress: '::ffff:8.8.8.8' } });
    expect(read?.()).toEqual({ address: 'worker.example.org', port: 25650, title: 'Fixture' });
    Object.assign(bridge, { spawnedBot: null });
    expect(read?.()).toBeNull();
    Object.assign(bridge, { spawnedBot: bot, generation: 1 });
    expect(read?.()).toBeNull();
  } finally {
    await bridge.stop();
  }
});

it('formats and resolves public join addresses from viewerServerAddress or public host:port', () => {
  expect(formatViewerServerJoinAddress({ address: '9666.uno', port: 42539 })).toBe('9666.uno:42539');
  expect(formatViewerServerJoinAddress({ address: 'mc.example.org', port: 25565 })).toBe('mc.example.org');
  expect(formatViewerServerJoinAddress({ address: '2606:4700::1111', port: 25630 })).toBe('[2606:4700::1111]:25630');

  expect(resolvedPublicServerAddress({
    host: 'play.simpfun.cn', port: 42539, viewerServerAddress: '9666.uno:42539', viewerServerTitle: 'TIG',
  }, '::ffff:192.168.1.10')).toEqual({
    join: { address: '9666.uno', port: 42539, title: 'TIG' },
    address: '9666.uno:42539',
  });

  expect(resolvedPublicServerAddress({ host: 'worker.example.org', port: 25565 })).toEqual({
    join: { address: 'worker.example.org', port: 25565 },
    address: 'worker.example.org',
  });
  expect(resolvedPublicServerAddress({ host: 'worker.example.org', port: 25565 }, '::ffff:192.168.1.5')).toEqual({
    join: null,
    address: null,
  });
  expect(resolvedPublicServerAddress({ host: 'worker.example.org', port: 25565, viewerServerAddress: 'off' })).toEqual({
    join: null,
    address: null,
  });
});
