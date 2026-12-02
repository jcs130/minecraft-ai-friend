import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { io } from 'socket.io-client';
import { Vec3 } from 'vec3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startModernViewer } from '../core/modern-viewer.ts';
import { freeViewerPort, viewerBot } from './fixtures/viewer-bot.ts';

const version = '1.21.1';
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const keyAt = ({ x, z }: { x: number; z: number }) => `${x},${z}`;

async function chunkFixture(assetsDir: string) {
  const { bot } = viewerBot(version);
  const columns = new Set(['0,0']);
  const column = { toJson: () => '{}', getBlockStateId: () => 0 };
  const getColumn = (x: number, z: number) => columns.has(`${x},${z}`) ? column : null;
  const world = {
    getColumn,
    getColumnAt: async (pos: Vec3) => getColumn(pos.x / 16, pos.z / 16),
  };
  Object.assign(bot, { world });
  const viewer = await startModernViewer(bot as never, { assetsDir, port: await freeViewerPort(), remoteTextures: false });
  const sockets: Array<ReturnType<typeof io>> = [];

  function connect(overlay = false) {
    const chunks: string[] = [];
    const states: Array<{ streamed: number; expected: number; retried: number }> = [];
    const socket = io(viewer.url, {
      autoConnect: false, reconnection: false, transports: ['websocket'], query: overlay ? { overlay: '1' } : {},
    });
    sockets.push(socket);
    socket.on('loadChunk', value => chunks.push(keyAt(value)));
    socket.on('chunkStreamState', value => states.push(value));
    socket.connect();
    return { socket, chunks, states };
  }

  async function close() {
    for (const socket of sockets) socket.disconnect();
    await viewer.close();
  }

  return { bot, columns, world, getColumn, connect, close };
}

describe('viewer chunk repair transport', () => {
  let assetsDir: string;
  beforeAll(async () => {
    assetsDir = await mkdtemp(join(tmpdir(), 'mc-viewer-chunk-repair-'));
    const client = '/* fixture browser */';
    const worker = '/* fixture worker */';
    const jar = 'a'.repeat(64);
    const files = {
      'dist/modern-viewer.js': client, 'public/mesher.js': worker,
      'public/mesherWasm.js': '{}', 'public/threeWorker.js': '{}',
      [`public/blocksStates/${version}.json`]: '{}', [`public/textures/${version}.png`]: '{}',
      'render-assets/blockStatesModels.json': '{}', 'render-assets/blocksAtlases.json': '{}',
      'render-assets/itemsAtlases.json': '{}',
      'viewer-assets.json': JSON.stringify({ minecraftVersion: version }),
      'public/asset-source.json': JSON.stringify({ minecraftVersion: version, clientJarSha256: jar }),
      'viewer-client.json': JSON.stringify({ minecraftVersion: version, clientJarSha256: jar,
        browserBundleSha256: hash(client), mesherSha256: hash(worker), runtimeRegistryVersion: 1, preset: null }),
    };
    for (const [file, contents] of Object.entries(files)) {
      const path = join(assetsDir, file);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, contents);
    }
  });
  afterAll(async () => { if (assetsDir) await rm(assetsDir, { recursive: true, force: true }); });

  it('shares one repair budget, preserves streamed state and limits repeated browser requests', async () => {
    const fixture = await chunkFixture(assetsDir);
    try {
      const { columns, world, getColumn } = fixture;
      columns.add('2,0');
      const { socket, chunks, states } = fixture.connect();
      await expect.poll(() => states[0]).toEqual({ streamed: 2, expected: 81, retried: 0 });
      socket.emit('requestMissingChunks', { chunks: [{ x: 0, z: 0 }, { x: 80, z: 0 }] });
      socket.emit('requestMissingChunks', { chunks: [{ x: 32, z: 0 }] });
      for (let dx = -4; dx <= 4; dx++) for (let dz = -4; dz <= 4; dz++) columns.add(`${dx},${dz}`);
      columns.add('5,0');
      // A column can unload between the in-window cache check and the awaited read.
      world.getColumnAt = async (pos) => pos.x === -16 && pos.z === 0 ? null : getColumn(pos.x / 16, pos.z / 16);

      await expect.poll(() => states[1], { timeout: 4000 }).toEqual({ streamed: 16, expected: 81, retried: 15 });
      expect(chunks.slice(2, 17)[0]).toBe('0,0');
      expect(chunks.slice(2, 17)).not.toContain('32,0');
      expect(chunks.slice(2, 17)).not.toContain('80,0');
    } finally { await fixture.close(); }
  });

  it('drops a retired socket’s in-flight repair and reopens with a fresh stream', async () => {
    const fixture = await chunkFixture(assetsDir);
    try {
      const { bot, world, getColumn } = fixture;
      const first = fixture.connect();
      await expect.poll(() => first.states[0]).toEqual({ streamed: 1, expected: 81, retried: 0 });
      let readStarted = false;
      let releaseRead!: () => void;
      const readGate = new Promise<void>(resolve => { releaseRead = resolve; });
      world.getColumnAt = async (pos) => {
        readStarted = true;
        await readGate;
        return getColumn(pos.x / 16, pos.z / 16);
      };
      first.socket.emit('requestMissingChunks', { chunks: [{ x: 0, z: 0 }] });
      await expect.poll(() => readStarted, { timeout: 4000 }).toBe(true);
      bot.emit('respawn');
      releaseRead();
      await expect.poll(() => first.socket.connected).toBe(false);
      expect(first.chunks).toEqual(['0,0']);

      const second = fixture.connect();
      await expect.poll(() => second.states[0]).toEqual({ streamed: 1, expected: 81, retried: 0 });
      second.socket.emit('requestMissingChunks', { chunks: [{ x: 0, z: 0 }] });
      await expect.poll(() => second.states[1]?.retried, { timeout: 4000 }).toBe(1);
      expect(second.chunks).toEqual(['0,0', '0,0']);
    } finally { await fixture.close(); }
  });

  it('repairs against the moved WorldView and keeps the overlay out of terrain streaming', async () => {
    const fixture = await chunkFixture(assetsDir);
    try {
      const { bot, columns, world, getColumn } = fixture;
      const viewer = fixture.connect();
      const overlay = fixture.connect(true);
      await expect.poll(() => viewer.states[0]).toEqual({ streamed: 1, expected: 81, retried: 0 });
      await expect.poll(() => overlay.socket.connected).toBe(true);
      viewer.socket.emit('requestMissingChunks', { chunks: [{ x: 0, z: 0 }] });
      columns.add('10,0');
      let destinationReads = 0;
      world.getColumnAt = async (pos) => {
        if (pos.x === 160 && pos.z === 0 && ++destinationReads === 1) return null;
        return getColumn(pos.x / 16, pos.z / 16);
      };
      bot.entity.position.set(160, 64, 0);
      bot.emit('move');
      overlay.socket.emit('requestMissingChunks', { chunks: [{ x: 160, z: 0 }] });
      await expect.poll(() => viewer.states[1]).toEqual({ streamed: 1, expected: 81, retried: 1 });
      expect(viewer.chunks).toEqual(['0,0', '160,0']);
      expect(overlay.chunks).toEqual([]);
      expect(overlay.states).toEqual([]);
    } finally { await fixture.close(); }
  });

  it('triggers immediate repair on requestMissingChunks and coalesces burst blockEntities snapshots', async () => {
    const fixture = await chunkFixture(assetsDir);
    try {
      const { columns } = fixture;
      for (let i = 1; i <= 4; i++) columns.add(`${i},0`);
      const blockEntityPackets: unknown[] = [];
      const { socket, chunks, states } = fixture.connect();
      socket.on('blockEntities', payload => blockEntityPackets.push(payload));
      await expect.poll(() => states[0]).toEqual({ streamed: 5, expected: 81, retried: 0 });

      const countBeforeRepair = chunks.length;
      const startedAt = Date.now();
      columns.add('0,1');
      socket.emit('requestMissingChunks', { chunks: [{ x: 0, z: 16 }] });
      await expect.poll(() => chunks.includes('0,16'), { timeout: 300 }).toBe(true);
      expect(Date.now() - startedAt).toBeLessThan(350);
      expect(chunks.length).toBeGreaterThan(countBeforeRepair);
      expect(blockEntityPackets.length).toBeLessThanOrEqual(2);
    } finally { await fixture.close(); }
  });
});
