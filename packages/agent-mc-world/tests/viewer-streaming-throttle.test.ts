import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { io } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startModernViewer } from '../core/modern-viewer.ts';
import { freeViewerPort, viewerBot } from './fixtures/viewer-bot.ts';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');

describe('viewer movement and state streaming throttling', () => {
  let assetsDir: string;
  const version = '1.21.11';

  beforeAll(async () => {
    assetsDir = await mkdtemp(join(tmpdir(), 'mc-viewer-throttle-'));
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

  it('skips duplicate playerEntity payloads on pure movement and re-emits when equipment changes', async () => {
    const { bot } = viewerBot(version);
    const column = {
      minY: -64,
      worldHeight: 384,
      toJson: () => '{}',
      getBlockStateId: () => 0,
    };
    Object.assign(bot, {
      world: { getColumn: () => column, getColumnAt: async () => column },
      quickBarSlot: 0,
    });
    Object.assign(bot.inventory, { slots: new Array(46).fill(null), hotbarStart: 36 });
    const viewer = await startModernViewer(bot as never, {
      assetsDir,
      port: await freeViewerPort(),
      remoteTextures: false,
    });
    const socket = io(viewer.url, { autoConnect: false, reconnection: false, transports: ['websocket'] });
    const positions: unknown[] = [];
    const playerEntities: unknown[] = [];
    socket.on('position', payload => positions.push(payload));
    socket.on('playerEntity', payload => playerEntities.push(payload));
    try {
      socket.connect();
      await expect.poll(() => playerEntities.length).toBe(1);
      const beforeMoves = positions.length;

      for (let i = 1; i <= 5; i++) {
        bot.entity.position.set(i * 0.25, 64, 0);
        bot.emit('move');
      }
      await expect.poll(() => positions.length).toBe(beforeMoves + 5);
      expect(playerEntities.length).toBe(1);

      bot.inventory.slots[36] = { name: 'diamond_sword', type: 999, count: 1, metadata: 0 };
      bot.entity.position.set(1.5, 64, 0);
      bot.emit('move');
      await expect.poll(() => playerEntities.length).toBe(2);
    } finally {
      socket.disconnect();
      await viewer.close();
    }
  });

  it('emits lightweight entityMoved on pure movement and full entity when equipment changes in third-person view', async () => {
    const { bot } = viewerBot(version);
    const column = {
      minY: -64,
      worldHeight: 384,
      toJson: () => '{}',
      getBlockStateId: () => 0,
    };
    Object.assign(bot, {
      world: { getColumn: () => column, getColumnAt: async () => column },
      quickBarSlot: 0,
    });
    Object.assign(bot.inventory, { slots: new Array(46).fill(null), hotbarStart: 36 });
    const viewer = await startModernViewer(bot as never, {
      assetsDir,
      port: await freeViewerPort(),
      remoteTextures: false,
    });
    const socket = io(viewer.url, {
      path: '/third/socket.io',
      autoConnect: false,
      reconnection: false,
      transports: ['websocket'],
    });
    const entities: Array<Record<string, unknown>> = [];
    const moves: Array<Record<string, unknown>> = [];
    const minimaps: unknown[] = [];
    socket.on('entity', payload => entities.push(payload));
    socket.on('entityMoved', payload => moves.push(payload));
    socket.on('minimap', payload => minimaps.push(payload));
    try {
      socket.connect();
      await expect.poll(() => entities.length).toBe(1);
      await expect.poll(() => minimaps.length).toBe(1);

      bot.entity.position.set(0.5, 64, 0);
      bot.emit('move');
      await expect.poll(() => moves.length).toBe(1);
      expect(moves[0]).not.toHaveProperty('equipment');
      expect(entities.length).toBe(1);

      bot.inventory.slots[36] = { name: 'iron_pickaxe', type: 998, count: 1, metadata: 0 };
      bot.entity.position.set(0.8, 64, 0);
      bot.emit('move');
      await expect.poll(() => entities.length).toBe(2);

      // Stationary minimap timer tick should not re-emit identical snapshot.
      await new Promise(resolve => setTimeout(resolve, 1_150));
      expect(minimaps.length).toBe(1);
    } finally {
      socket.disconnect();
      await viewer.close();
    }
  });

  it('throttles distant entityMoved packets and avoids chunk thrashing across chunk boundaries', async () => {
    const { bot } = viewerBot(version);
    const column = {
      minY: -64,
      worldHeight: 384,
      toJson: () => '{}',
      getBlockStateId: () => 0,
    };
    const farEntity = {
      id: 9001,
      type: 'mob',
      name: 'zombie',
      position: { x: 56, y: 64, z: 8 },
      velocity: { x: 0, y: 0, z: 0 },
      headYaw: 0,
      yaw: 0,
      pitch: 0,
      height: 1.95,
      width: 0.6,
      metadata: [],
      equipment: [],
    };
    bot.entity.position.set(8, 64, 15.5);
    Object.assign(bot, {
      world: { getColumn: () => column, getColumnAt: async () => column },
      entities: { [bot.entity.id]: bot.entity, [farEntity.id]: farEntity },
      quickBarSlot: 0,
    });
    Object.assign(bot.inventory, { slots: new Array(46).fill(null), hotbarStart: 36 });
    const viewer = await startModernViewer(bot as never, {
      assetsDir,
      port: await freeViewerPort(),
      remoteTextures: false,
    });
    const socket = io(viewer.url, { autoConnect: false, reconnection: false, transports: ['websocket'] });
    const farMoves: unknown[] = [];
    let unloadsAfterInit = 0;
    let initSettled = false;
    socket.on('entityMoved', (payload: { id?: number }) => {
      if (payload?.id === farEntity.id) farMoves.push(payload);
    });
    socket.on('unloadChunk', () => {
      if (initSettled) unloadsAfterInit++;
    });
    try {
      socket.connect();
      await new Promise(resolve => setTimeout(resolve, 600));
      initSettled = true;

      // First move after the 500ms far-tier window passes; rapid subsequent moves within 240ms are suppressed.
      farEntity.position = { x: 56.4, y: 64, z: 8 };
      bot.emit('entityMoved', farEntity);
      await expect.poll(() => farMoves.length).toBe(1);
      for (let i = 1; i <= 4; i++) {
        farEntity.position = { x: 56.4 + i * 0.3, y: 64, z: 8 };
        bot.emit('entityMoved', farEntity);
        await new Promise(resolve => setTimeout(resolve, 60));
      }
      expect(farMoves.length).toBe(1);

      // Stepping 1.5 blocks across the z=16 chunk boundary and back should NOT trigger unloadChunk thrashing.
      bot.entity.position.set(8, 64, 17.0);
      bot.emit('move');
      await new Promise(resolve => setTimeout(resolve, 450));
      bot.entity.position.set(8, 64, 15.0);
      bot.emit('move');
      await new Promise(resolve => setTimeout(resolve, 450));
      expect(unloadsAfterInit).toBe(0);
    } finally {
      socket.disconnect();
      await viewer.close();
    }
  });
});
