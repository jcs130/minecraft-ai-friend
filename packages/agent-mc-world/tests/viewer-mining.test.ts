import { describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { io } from 'socket.io-client';
import { observeSentPackets } from '../core/viewer-agent.mjs';
import { startModernViewer } from '../core/modern-viewer.ts';
import { viewerPlacement, viewerExplosion } from '../core/viewer-presentation.ts';
import { viewerSoundName } from '../core/viewer-sound-packets.ts';
import { createViewerMining } from '../core/viewer-mining.mjs';
import { freeViewerPort, viewerBot } from './fixtures/viewer-bot.ts';

const position = { x: -17, y: 63, z: 5 };
const native = { kind: 'world_event', effectId: 2001, data: 1,
  position, blockName: 'stone' } as const;

function miningFixture(waterlogged = false) {
  let time = 0;
  const showDig = vi.fn(), showBreak = vi.fn();
  const block = { stateId: 1, name: 'stone', getProperties: () => ({ waterlogged }) };
  const mining = createViewerMining({ blockAt: () => block, showDig, showBreak,
    blockNameForState: id => ['air', 'stone', 'water'][id], now: () => time });
  const write = vi.fn<(name: string, packet: Record<string, unknown>) => void>();
  const client = { write };
  const off = observeSentPackets(client, mining.outgoing);
  return {
    ...mining, showDig, showBreak, client, off, write, block,
    send(status: number) { client.write('block_dig', { status, location: position }); },
    advance(ms: number) { time += ms; },
  };
}

describe('connected Java mining presentation', () => {
  it('publishes an immediate short dig and one confirmed break, with no extra game writes', () => {
    const world = miningFixture();
    world.send(0);
    expect(world.showDig.mock.calls).toEqual([[position, world.block]]);
    world.send(2);
    expect(world.showDig).toHaveBeenLastCalledWith(null);
    expect(world.showBreak).not.toHaveBeenCalled();
    world.blockChange({ location: position, type: 0 });
    world.blockChange({ location: position, type: 0 });
    expect(world.showBreak.mock.calls).toEqual([[native]]);
    expect(world.acceptWorldEvent(native)).toBe(false);
    expect(world.write).toHaveBeenCalledTimes(2);
    world.off();
    expect(world.client.write).toBe(world.write);
  });

  it('retains the native break when it precedes the confirmed update', () => {
    const world = miningFixture();
    world.send(0);
    expect(world.acceptWorldEvent(native)).toBe(true);
    world.blockChange({ location: position, type: 0 });
    expect(world.showBreak).not.toHaveBeenCalled();
    expect(world.showDig).toHaveBeenLastCalledWith(null);
    world.off();
  });

  it('keeps corrections, off-target updates, cancellation and stale confirmations silent', () => {
    const world = miningFixture();
    world.send(0);
    world.send(2);
    world.blockChange({ location: position, type: 1 });
    world.blockChange({ location: { ...position, x: -16 }, type: 0 });
    world.advance(2001);
    world.blockChange({ location: position, type: 0 });
    world.send(0);
    world.send(1);
    world.blockChange({ location: position, type: 0 });
    expect(world.showBreak).not.toHaveBeenCalled();
    world.off();
  });

  it('decodes signed section coordinates, including a waterlogged block leaving water', () => {
    const world = miningFixture(true);
    world.send(0);
    world.send(2);
    world.sectionChange({ chunkCoordinates: { x: -2, y: 3, z: 0 },
      records: [(2 << 12) | (15 << 8) | (5 << 4) | 15] });
    expect(world.showBreak.mock.calls).toEqual([[native]]);
    world.reset();
    expect(world.acceptWorldEvent(native)).toBe(true);
    world.off();
  });

  it('does not invent placement or explosion sounds for invalid or unmatched data', () => {
    for (const name of ['air', 'minecraft:cave_air', 'void_air', 'water', 'lava', 'mod:bad', '../file'])
      expect(viewerPlacement({ name, position })).toBeNull();
    expect(viewerPlacement({ name: 'stone', position: { ...position, x: 1.5 } })).toBeNull();
    const registry = { sounds: { 0: { name: 'minecraft:entity.generic.explode' } } };
    expect(viewerSoundName({ sound: { soundId: 0 } }, registry)).toBe('entity.generic.explode');
    expect(viewerSoundName({ sound: { soundId: 1 } }, registry)).toBeUndefined();
    expect(viewerSoundName({ sound: { data: { soundName: '../oops' } } }, registry)).toBeUndefined();
    expect(viewerExplosion({ ...position, radius: 2 })).toEqual({ kind: 'explosion', position, radius: 2 });
    expect(viewerExplosion({ center: { ...position, z: Infinity }, radius: 2 })).toBeNull();
  });

  it('streams hit, break, confirmed placement and explosion in the real viewer without a new game write', async () => {
    const root = await mkdtemp(join(tmpdir(), 'mc-viewer-mining-'));
    const version = '1.21.11';
    const jar = 'a'.repeat(64);
    const fixture = '{}';
    let viewer: Awaited<ReturnType<typeof startModernViewer>> | undefined;
    let socket: ReturnType<typeof io> | undefined;
    try {
      for (const file of ['dist/modern-viewer.js', 'public/mesher.js', 'public/mesherWasm.js', 'public/threeWorker.js',
        `public/blocksStates/${version}.json`, `public/textures/${version}.png`, 'render-assets/blockStatesModels.json',
        'render-assets/blocksAtlases.json', 'render-assets/itemsAtlases.json']) {
        await mkdir(dirname(join(root, file)), { recursive: true });
        await writeFile(join(root, file), fixture);
      }
      await writeFile(join(root, 'viewer-assets.json'), JSON.stringify({ minecraftVersion: version }));
      await writeFile(join(root, 'public/asset-source.json'), JSON.stringify({ minecraftVersion: version, clientJarSha256: jar }));
      await writeFile(join(root, 'viewer-client.json'), JSON.stringify({ minecraftVersion: version, clientJarSha256: jar,
        browserBundleSha256: createHash('sha256').update(fixture).digest('hex'), runtimeRegistryVersion: 1, preset: null }));

      const { bot, protocol, registry } = viewerBot(version);
      const placementListeners = bot.listenerCount('blockPlaced');
      const sent = vi.fn();
      Object.assign(protocol, { write: sent });
      const location = { x: 1, y: 64, z: 1 };
      const stone = registry.blocksByName.stone;
      const block = { name: stone.name, stateId: stone.defaultState };
      Object.assign(bot, { blockAt: ({ x, y, z }: typeof location) =>
        x === location.x && y === location.y && z === location.z ? block : null });
      viewer = await startModernViewer(bot as never, { assetsDir: root, port: await freeViewerPort(), remoteTextures: false });
      socket = io(viewer.url, { autoConnect: false, reconnection: false, transports: ['websocket'] });
      const progress: unknown[] = [], breaks: unknown[] = [];
      const actions: unknown[] = [];
      socket.on('presentationEvent', value => {
        if (['block_place', 'explosion'].includes(value.kind)) actions.push(value);
      });
      socket.on('digProgress', value => progress.push(value));
      socket.on('presentationEvent', value => { if (value.effectId === 2001) breaks.push(value); });
      const ready = new Promise(resolve => socket!.once('version', resolve));
      socket.connect();
      await ready;
      const send = protocol as unknown as { write(name: string, payload: unknown): void };
      send.write('block_dig', { status: 0, location });
      send.write('block_dig', { status: 2, location });
      const event = { kind: 'world_event', effectId: 2001, data: stone.defaultState, position: location, blockName: 'stone' };
      protocol.emit('block_change', { location, type: registry.blocksByName.air.defaultState });
      protocol.emit('world_event', { effectId: event.effectId, data: event.data, location });
      protocol.emit('block_change', { location, type: stone.defaultState });
      bot.emit('blockPlaced', block, null);
      bot.emit('blockPlaced', null, { ...block, position: location });
      protocol.emit('explosion', { center: location, radius: 2,
        sound: { data: { soundName: 'minecraft:entity.generic.explode' } } });
      const marker = new Promise(resolve => socket!.on('presentationEvent', value => {
        if (value.effectId === 1018) resolve(value);
      }));
      protocol.emit('world_event', { effectId: 1018, data: 0, location });
      await marker;
      expect(progress).toMatchObject([{ ...location, stage: 0, blockName: 'stone' }, { stage: null }]);
      expect(breaks).toEqual([event]);
      expect(actions).toEqual([{ kind: 'block_place', blockName: 'stone', position: location },
        { kind: 'explosion', position: location, radius: 2, soundName: 'entity.generic.explode' }]);
      expect(sent).toHaveBeenCalledTimes(2);
      socket.disconnect();
      await viewer.close();
      viewer = undefined;
      expect(bot.listenerCount('blockPlaced')).toBe(placementListeners);
    } finally {
      socket?.disconnect();
      await viewer?.close();
      expect(dirname(root)).toBe(resolve(tmpdir()));
      expect(root.split(/[\\/]/).at(-1)).toMatch(/^mc-viewer-mining-/);
      await rm(root, { recursive: true, force: true });
    }
  }, 10_000);
});
