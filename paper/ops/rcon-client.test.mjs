import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { assertSafeSelectorRanges, closeAll, command, DEFAULT_PAUSE_TTL_MS, isRconPaused } from './rcon-client.mjs';

function encodePacket(id, type, body) {
  const payload = Buffer.from(body, 'utf8');
  const out = Buffer.alloc(payload.length + 14);
  out.writeInt32LE(out.length - 4, 0);
  out.writeInt32LE(id, 4);
  out.writeInt32LE(type, 8);
  payload.copy(out, 12);
  return out;
}

async function startMockRcon(handler) {
  const stats = { connections: 0, auths: 0, commands: [] };
  const sockets = new Set();
  const server = net.createServer((socket) => {
    stats.connections += 1;
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    let buffer = Buffer.alloc(0);
    let authed = false;
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 4) {
        const length = buffer.readInt32LE(0);
        if (buffer.length < length + 4) break;
        const id = buffer.readInt32LE(4);
        const type = buffer.readInt32LE(8);
        const body = buffer.subarray(12, length + 2).toString('utf8');
        buffer = buffer.subarray(length + 4);
        if (type === 3) {
          stats.auths += 1;
          if (body === 'secret-pass') {
            authed = true;
            socket.write(encodePacket(id, 2, ''));
          } else {
            socket.write(encodePacket(-1, 2, ''));
          }
        } else if (authed && type === 2) {
          stats.commands.push(body);
          const reply = handler(body, socket, stats);
          if (reply !== null && reply !== undefined) {
            socket.write(encodePacket(id, 0, reply));
          }
        }
      }
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rcon-test-'));
  const propFile = path.join(tempDir, 'server.properties');
  await fs.writeFile(propFile, 'rcon.password=secret-pass\n', 'utf8');

  return {
    port,
    propFile,
    stats,
    sockets,
    async stop() {
      closeAll();
      for (const s of sockets) s.destroy();
      await new Promise((resolve) => server.close(resolve));
      await fs.rm(tempDir, { recursive: true, force: true });
    },
  };
}

test('world-sized spatial diagnostics fail before credentials or a socket are opened', () => {
  for (const selector of ['distance=0..60000000', 'distance=6e7', 'distance=..6000', 'dx=6000', 'dy=-512', 'dz=1e6']) {
    const text = `minecraft:execute if entity @e[type=enderman,${selector}]`;
    assert.throws(() => command(text, 1, { properties: 'nonexistent-fixture.properties' }), /Unsafe spatial selector/);
  }
});

test('bounded local queries, loaded-entity censuses and far-away coordinates stay available', () => {
  for (const text of ['execute if entity @e[type=enderman]', 'execute if entity @e[distance=0..64]', 'execute if entity @e[distance=..256]', 'execute if entity @e[distance=32..]', 'execute if entity @e[x=6000000,z=-6000000,dx=32,dy=32,dz=-32]', 'data get entity LittleFish0510 SelectedItem']) assert.doesNotThrow(() => assertSafeSelectorRanges(text));
});

test('sequential and concurrent commands reuse one persistent RCON connection', async () => {
  const mock = await startMockRcon((cmd) => `ok:${cmd}`);
  try {
    const conn = { port: mock.port, properties: mock.propFile, settleMs: 10, idleMs: 5000 };
    assert.equal(await command('list', 2000, conn), 'ok:list');
    assert.equal(await command('time query daytime', 2000, conn), 'ok:time query daytime');
    const batch = await Promise.all([
      command('cmd1', 2000, conn),
      command('cmd2', 2000, conn),
      command('cmd3', 2000, conn),
    ]);
    assert.deepEqual(batch, ['ok:cmd1', 'ok:cmd2', 'ok:cmd3']);
    assert.equal(mock.stats.connections, 1);
    assert.equal(mock.stats.auths, 1);
    assert.equal(mock.stats.commands.length, 5);
  } finally {
    await mock.stop();
  }
});

test('reconnects cleanly when server closes idle connection between commands', async () => {
  const mock = await startMockRcon((cmd) => `reply:${cmd}`);
  try {
    const conn = { port: mock.port, properties: mock.propFile, settleMs: 10, idleMs: 5000 };
    assert.equal(await command('first', 2000, conn), 'reply:first');
    for (const s of [...mock.sockets]) s.destroy();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(await command('second', 2000, conn), 'reply:second');
    assert.equal(mock.stats.connections, 2);
    assert.equal(mock.stats.auths, 2);
  } finally {
    await mock.stop();
  }
});

test('idle timeout and closeAll release pooled sockets', async () => {
  const mock = await startMockRcon((cmd) => `reply:${cmd}`);
  try {
    const conn = { port: mock.port, properties: mock.propFile, settleMs: 10, idleMs: 40 };
    assert.equal(await command('ping', 2000, conn), 'reply:ping');
    assert.equal(mock.sockets.size, 1);
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(mock.sockets.size, 0);
    assert.equal(await command('pong', 2000, conn), 'reply:pong');
    assert.equal(mock.stats.connections, 2);
  } finally {
    await mock.stop();
  }
});

test('pauseFile blocks pooled RCON polling, closes open sockets, and allows bypassPause for maintenance stop', async () => {
  const mock = await startMockRcon((cmd) => `ok:${cmd}`);
  const pauseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rcon-pause-test-'));
  const pauseFile = path.join(pauseDir, 'rcon-pollers.paused');
  try {
    const conn = { port: mock.port, properties: mock.propFile, settleMs: 10, idleMs: 5000, pauseFile };
    assert.equal(isRconPaused(pauseFile), false);
    assert.equal(await command('list', 2000, conn), 'ok:list');
    assert.equal(mock.sockets.size, 1);

    await fs.writeFile(pauseFile, `maintenance-${new Date().toISOString()}\n`, 'utf8');
    assert.equal(isRconPaused(pauseFile), true);
    await assert.rejects(() => command('maidagent resident-admin list', 2000, conn), /RCON paused for server maintenance/);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(mock.sockets.size, 0, 'existing pooled socket closes immediately when paused');
    assert.equal(mock.stats.commands.length, 1, 'paused command never reaches the server');

    // Maintenance script can still issue save-all / stop with bypassPause + keepAlive=false
    assert.equal(await command('stop', 2000, { ...conn, bypassPause: true, keepAlive: false }), 'ok:stop');
    assert.equal(mock.stats.commands.at(-1), 'stop');

    await fs.unlink(pauseFile);
    assert.equal(isRconPaused(pauseFile), false);
    assert.equal(await command('list', 2000, conn), 'ok:list');
  } finally {
    await fs.rm(pauseDir, { recursive: true, force: true });
    await mock.stop();
  }
});

test('pauseFile enforces TTL and auto-resumes on expired, empty, corrupt, or far-future markers', async () => {
  const mock = await startMockRcon((cmd) => `ok:${cmd}`);
  const pauseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rcon-ttl-test-'));
  const pauseFile = path.join(pauseDir, 'rcon-pollers.paused');
  try {
    assert.equal(DEFAULT_PAUSE_TTL_MS, 15 * 60 * 1000);
    const conn = { port: mock.port, properties: mock.propFile, settleMs: 10, idleMs: 5000, pauseFile, pauseTtlMs: 5000 };
    const warnings = [];
    const onInvalid = (reason) => warnings.push(reason);

    // 1) Valid marker within TTL pauses polling
    const now = Date.now();
    await fs.writeFile(pauseFile, `maintenance-${new Date(now - 1000).toISOString()}\n`, 'utf8');
    assert.equal(isRconPaused(pauseFile, { ttlMs: 5000, now, onInvalid }), true);
    assert.equal(warnings.length, 0);
    await assert.rejects(() => command('list', 2000, conn), /RCON paused for server maintenance/);

    // 2) Marker past TTL fails open and resumes polling automatically
    assert.equal(isRconPaused(pauseFile, { ttlMs: 5000, now: now + 6000, onInvalid }), false);
    assert.equal(warnings.at(-1), 'expired');
    await fs.writeFile(pauseFile, `maintenance-${new Date(now - 10_000).toISOString()}\n`, 'utf8');
    assert.equal(isRconPaused(pauseFile, { ttlMs: 5000, onInvalid }), false);
    assert.equal(await command('list', 2000, conn), 'ok:list');

    // 3) Empty marker fails open and does not lock out pollers
    await fs.writeFile(pauseFile, '   \r\n', 'utf8');
    assert.equal(isRconPaused(pauseFile, { onInvalid }), false);
    assert.equal(warnings.at(-1), 'empty');
    assert.equal(await command('list', 2000, conn), 'ok:list');

    // 4) Corrupt / unparseable timestamp fails open
    await fs.writeFile(pauseFile, 'maintenance-not-a-timestamp\n', 'utf8');
    assert.equal(isRconPaused(pauseFile, { onInvalid }), false);
    assert.equal(warnings.at(-1), 'malformed_timestamp');
    assert.equal(await command('list', 2000, conn), 'ok:list');

    // 5) Far-future timestamp cannot permanently stall pollers
    await fs.writeFile(pauseFile, 'maintenance-2099-01-01T00:00:00Z\n', 'utf8');
    assert.equal(isRconPaused(pauseFile, { onInvalid }), false);
    assert.equal(warnings.at(-1), 'future_timestamp');
    assert.equal(await command('list', 2000, conn), 'ok:list');

    // 6) Verify default console.warn path contains zero filesystem paths
    const origWarn = console.warn;
    const logged = [];
    console.warn = (msg) => logged.push(String(msg));
    try {
      await fs.writeFile(pauseFile, 'corrupt', 'utf8');
      assert.equal(isRconPaused(pauseFile), false);
    } finally {
      console.warn = origWarn;
    }
    assert.equal(logged.length, 1);
    assert.ok(!logged[0].includes(pauseDir) && !logged[0].includes('rcon-pollers.paused'),
      'sanitized warning must not expose local file path');
  } finally {
    await fs.rm(pauseDir, { recursive: true, force: true });
    await mock.stop();
  }
});
