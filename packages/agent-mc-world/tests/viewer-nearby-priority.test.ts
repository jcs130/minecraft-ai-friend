import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { io } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startModernViewer } from '../core/modern-viewer.ts';
import { freeViewerPort, viewerBot } from './fixtures/viewer-bot.ts';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');

describe('viewer nearby actor priority', () => {
  let assetsDir: string;
  const version = '1.21.1';

  beforeAll(async () => {
    assetsDir = await mkdtemp(join(tmpdir(), 'mc-viewer-nearby-'));
    const client = '/* fixture browser */';
    const worker = '/* fixture worker */';
    const jar = 'b'.repeat(64);
    const files = {
      'dist/modern-viewer.js': client,
      'public/mesher.js': worker,
      'public/mesherWasm.js': '{}',
      'public/threeWorker.js': '{}',
      [`public/blocksStates/${version}.json`]: '{}',
      [`public/textures/${version}.png`]: '{}',
      'render-assets/blockStatesModels.json': '{}',
      'render-assets/blocksAtlases.json': '{}',
      'render-assets/itemsAtlases.json': '{}',
      'viewer-assets.json': JSON.stringify({ minecraftVersion: version }),
      'public/asset-source.json': JSON.stringify({ minecraftVersion: version, clientJarSha256: jar }),
      'viewer-client.json': JSON.stringify({
        minecraftVersion: version,
        clientJarSha256: jar,
        browserBundleSha256: hash(client),
        mesherSha256: hash(worker),
        runtimeRegistryVersion: 1,
        preset: null,
      }),
    };
    for (const [file, contents] of Object.entries(files)) {
      const target = join(assetsDir, file);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, contents);
    }
  });

  afterAll(async () => {
    if (assetsDir) await rm(assetsDir, { recursive: true, force: true });
  });

  it('revisits overflow without movement, preserves the limit, and only replaces a distant non-player', async () => {
    const { bot } = viewerBot(version);
    const actor = (id: number, x: number, name = 'zombie', type = 'hostile', flags = 0) => ({
      id, name, type, position: { x, y: 64, z: 0 }, velocity: { x: 0, y: 0, z: 0 },
      width: .6, height: 1.95, yaw: 0, pitch: 0, headYaw: 0, equipment: [], metadata: [flags],
    });
    const entities: Record<number, ReturnType<typeof actor>> = {};
    for (let id = 100; id < 356; id++) entities[id] = actor(id, 40);
    entities[227] = actor(227, 45, 'player', 'player');
    entities[356] = actor(356, 2, 'skeleton');
    entities[357] = actor(357, 3, 'zombie', 'hostile', 32);
    entities[358] = actor(358, 100);
    const column = { minY: -64, worldHeight: 384, toJson: () => '{}', getBlockStateId: () => 0 };
    Object.assign(bot, { entities, world: { getColumn: () => column, getColumnAt: async () => column } });
    const viewer = await startModernViewer(bot as never, {
      assetsDir, port: await freeViewerPort(), remoteTextures: false,
    });
    const socket = io(viewer.url, { autoConnect: false, reconnection: false, transports: ['websocket'] });
    const active = new Set<number>();
    const deletes: number[] = [];
    let peak = 0;
    let sent = 0;
    socket.on('entity', (row: { id: number; delete?: boolean }) => {
      if (row.id === bot.entity.id) return;
      if (row.delete) { active.delete(row.id); deletes.push(row.id); }
      else { sent++; active.add(row.id); }
      peak = Math.max(peak, active.size);
    });
    try {
      socket.connect();
      await expect.poll(() => active.has(356), { timeout: 4000 }).toBe(true);
      expect(active.size).toBe(128);
      expect(active.has(227)).toBe(true);
      expect(active.has(357)).toBe(false);
      expect(active.has(358)).toBe(false);
      expect(deletes).toHaveLength(1);
      const near = entities[359] = actor(359, 4, 'pillager');
      bot.emit('entitySpawn', near);
      await expect.poll(() => active.has(359)).toBe(true);
      await new Promise(resolve => setTimeout(resolve, 650));
      expect(deletes).toHaveLength(2);
      expect(sent).toBe(130);
      delete entities[359];
      bot.emit('entityGone', near);
      await expect.poll(() => active.size === 128 && !active.has(359)).toBe(true);
      expect(active.has(356)).toBe(true);
      expect(active.has(227)).toBe(true);
      expect(peak).toBe(128);
    } finally {
      socket.disconnect();
      await viewer.close();
    }
  }, 10_000);
});
