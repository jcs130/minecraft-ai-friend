import { createRequire } from 'node:module';
import { once } from 'node:events';
import net from 'node:net';
import type { Bot } from 'mineflayer';
import { expect, it, vi } from 'vitest';
import { Bridge } from '../core/bridge.ts';
import { nullLogger } from '../core/support/runtime.mjs';
// Do not preload dependency-patches: SDK consumers may already have loaded
// official Mineflayer before selecting 26.2. This temporary server has no
// world, so it verifies protocol login and plugin construction only.
const require = createRequire(import.meta.url);
const protocol = createRequire(require.resolve('mineflayer'))('minecraft-protocol');

async function assertActualLogin(implementation: typeof protocol, version: string, wire: number) {
  const statusRequests = vi.fn();
  const server = implementation.createServer({ host: '127.0.0.1', port: 0, version, 'online-mode': false, maxPlayers: 4,
    motd: 'Agent MC World isolated protocol fixture', hideErrors: true,
    beforePing: (status: unknown) => { statusRequests(); return status; } });
  const errors: string[] = [];
  server.on('error', (error: Error) => errors.push(error.message)); await once(server, 'listening');
  const port = server.socketServer.address().port, login = once(server, 'login');
  let bot: Bot | undefined;
  const bridge = new Bridge({ host: '127.0.0.1', port, username: 'VersionFixture', version: 'auto', viewerPort: 0,
    autoReconnect: false, log: nullLogger(), onSpawn() {}, onDisconnect() {},
    onBotCreated(value) { bot = value; value.on('error', error => { errors.push(error.message); }); },
  });
  bridge.start();
  try {
    const [client] = await login;
    expect(client.username).toBe('VersionFixture');
    expect(client.protocolVersion).toBe(wire);
    expect(bot?.version).toBe(version);
    expect(bot?.protocolVersion).toBe(wire);
    expect(bot?.registry.version.minecraftVersion).toBe(version);
    expect(bot?.registry.version.majorVersion).toBe(version.split('.').slice(0, 2).join('.'));
    expect(typeof bot?.physics?.simulatePlayer).toBe('function');
    expect(typeof bot?.blockAt).toBe('function');
    expect(statusRequests).toHaveBeenCalledTimes(1);
    expect(errors).toEqual([]);
  } finally {
    await bridge.stop();
    for (const client of Object.values(server.clients) as Array<{ end(reason: string): void }>) client.end('Fixture complete');
    const closed = once(server, 'close'); server.close(); await closed;
  }
}

it.each([['1.20.6', 766], ['1.21.1', 767], ['1.21.11', 774], ['26.1', 775]] as const)(
  'negotiates Java %s with a single probe against a real loopback protocol server',
  (version, wire) => assertActualLogin(protocol, version, wire), 15_000,
);

it('auto-selects experimental Java 26.2 on loopback, then renegotiates an ordinary target', async () => {
  const { installExperimentalMinecraftDataResolution, uninstallExperimentalMinecraftDataResolution } = await import('../core/experimental-26.2.ts');
  installExperimentalMinecraftDataResolution();
  try {
    const experimentalProtocol = require('../vendor/experimental-26.2/minecraft-protocol');
    await assertActualLogin(experimentalProtocol, '26.2', 776);
    await assertActualLogin(protocol, '1.21.11', 774);
  } finally {
    uninstallExperimentalMinecraftDataResolution();
  }
}, 20_000);

it('does not start a body or retry after an actual status reply reports an unsupported protocol', async () => {
  const statusRequests = vi.fn(), logins = vi.fn(), bodies = vi.fn();
  const server = protocol.createServer({ host: '127.0.0.1', port: 0, version: '1.21.11', 'online-mode': false, hideErrors: true,
    beforePing: (status: Record<string, unknown>) => {
      statusRequests();
      return { ...status, version: { name: 'Paper 26.2', protocol: 9999 } };
    },
  });
  server.on('login', logins);
  await once(server, 'listening');
  const failure = Promise.withResolvers<{ reason: string; retries: boolean }>();
  const bridge = new Bridge({
    host: '127.0.0.1', port: server.socketServer.address().port, username: 'VersionFixture', version: 'auto', viewerPort: 0,
    log: nullLogger(), onSpawn() {}, onBotCreated: bodies,
    onDisconnect(reason, retries) { failure.resolve({ reason, retries }); },
  });
  try {
    bridge.start();
    await expect(failure.promise).resolves.toMatchObject({ reason: expect.stringContaining('9999'), retries: false });
    expect(bridge.connectionState.phase).toBe('stopped');
    expect(statusRequests).toHaveBeenCalledTimes(1);
    expect(logins).not.toHaveBeenCalled();
    expect(bodies).not.toHaveBeenCalled();
  } finally {
    await bridge.stop();
    for (const client of Object.values(server.clients) as Array<{ end(reason: string): void }>) client.end('Fixture complete');
    const closed = once(server, 'close'); server.close(); await closed;
  }
}, 15_000);

it('closes the pending status socket when the current core connection stops', async () => {
  const server = net.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Fixture is not listening on TCP');
  const connecting = once(server, 'connection');
  const bodies = vi.fn();
  const bridge = new Bridge({
    host: '127.0.0.1', port: address.port, username: 'VersionFixture', version: 'auto', viewerPort: 0,
    log: nullLogger(), onSpawn() {}, onDisconnect() {}, onBotCreated: bodies,
  });
  bridge.start();
  const [socket] = await connecting as [net.Socket];
  const closed = once(socket, 'close');
  try {
    socket.resume();
    await bridge.stop();
    await closed;
    expect(bodies).not.toHaveBeenCalled();
  } finally {
    await bridge.stop();
    socket.destroy();
    const stopped = once(server, 'close'); server.close(); await stopped;
  }
}, 5_000);
