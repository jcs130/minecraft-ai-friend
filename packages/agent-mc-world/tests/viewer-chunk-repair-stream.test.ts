import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createConnection } from 'node:net';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { io } from 'socket.io-client';
import { Vec3 } from 'vec3';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { installWorldIdentity } from '../core/world-scope.ts';
import { setViewerPeersDowned, viewerBodyState } from '../core/viewer-body-state.ts';
import { startModernViewer } from '../core/modern-viewer.ts';
import { SvcViewerAudio, type ViewerSvcFrame } from '../core/svc-viewer-audio.ts';
import { freeViewerPort, viewerBot } from './fixtures/viewer-bot.ts';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const keyAt = ({ x, z }: { x: number; z: number }) => `${x},${z}`;

async function chunkFixture(assetsDir: string, version: string) {
  const { bot, protocol } = viewerBot(version);
  const columns = new Set(['0,0']);
  const columnEntities = new Map<string, Record<string, unknown>>();
  const column = { toJson: () => '{}', getBlockStateId: () => 0 };
  const getColumn = (x: number, z: number) => {
    const key = `${x},${z}`;
    return columns.has(key) ? { ...column, blockEntities: columnEntities.get(key) } : null;
  };
  const world = {
    getColumn,
    getColumnAt: async (pos: Vec3) => getColumn(pos.x / 16, pos.z / 16),
  };
  Object.assign(bot, { world });
  const svc = new SvcViewerAudio();
  const viewer = await startModernViewer(bot as never, { assetsDir, port: await freeViewerPort(), remoteTextures: false, svcViewerAudio: svc });
  const sockets: Array<ReturnType<typeof io>> = [];

  function connect(overlay = false, extraHeaders?: Record<string, string>) {
    const chunks: string[] = [];
    const states: Array<{ streamed: number; expected: number; retried: number }> = [];
    const socket = io(viewer.url, {
      extraHeaders, autoConnect: false, reconnection: false, transports: ['websocket'], query: overlay ? { overlay: '1' } : {},
    });
    const voice: { available: boolean | null; frames: ViewerSvcFrame[]; resets: number } = { available: null, frames: [], resets: 0 };
    sockets.push(socket);
    socket.on('loadChunk', value => chunks.push(keyAt(value)));
    socket.on('chunkStreamState', value => states.push(value));
    socket.on('svcVoiceAvailable', value => { voice.available = value; });
    socket.on('svcVoice', value => voice.frames.push(value));
    socket.on('svcVoiceReset', () => { voice.resets++; });
    socket.connect();
    return { socket, chunks, states, voice };
  }

  async function close() {
    for (const socket of sockets) socket.disconnect();
    await viewer.close();
  }

  return { bot, protocol, columns, columnEntities, world, getColumn, connect, close, svc };
}

describe.each(['1.21.1', '1.21.11'])('viewer chunk repair transport (Java %s)', version => {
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

  it.each(['http', 'websocket'])('closes a stalled %s peer and rebinds the same viewer port on reconnect', async transport => {
    const port = await freeViewerPort();
    const options = { assetsDir, port, remoteTextures: false };
    const viewer = await startModernViewer(viewerBot(version).bot as never, {
      ...options, relay: {
        async handle(_req, res, pathname) {
          if (pathname !== '/pending') return false;
          res.write('stream without a final chunk');
          return true;
        },
        close() {},
      },
    });
    const peer = createConnection(port, '127.0.0.1');
    peer.on('error', () => {}); // Server-side shutdown can reset the socket.
    let closing: Promise<void> | undefined;
    try {
      const ws = transport === 'websocket';
      const request = ws ? '/third/socket.io/?EIO=4&transport=websocket' : '/pending';
      const headers = ws ? `Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\n` : '';
      peer.write(`GET ${request} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n${headers}\r\n`);
      const [response] = await once(peer, 'data');
      expect(response.toString()).toContain(ws ? '101 Switching Protocols' : '200 OK');
      // Never acknowledge WebSocket close, and leave the HTTP stream open.
      peer.resume();
      let done = false;
      closing = viewer.close().then(() => { done = true; });
      await expect.poll(() => done && peer.destroyed, { timeout: 2000 }).toBe(true);
      const next = await startModernViewer(viewerBot(version).bot as never, options);
      try {
        const response = await fetch(next.url + '/healthz');
        expect(await response.json()).toMatchObject({ ok: true, version });
      } finally { await next.close(); }
    } finally {
      peer.destroy();
      await (closing ?? viewer.close());
    }
  });

  it('updates stationary peers on down and rescue, including late join, without spawning hidden UUIDs', async () => {
    const fixture = await chunkFixture(assetsDir, version);
    const { bot } = fixture;
    const uuid = 'aaaaaaab-1111-4111-8111-111111111111';
    const hidden = 'bbbbbbbb-1111-4111-8111-111111111111';
    const actor = { ...bot.entity, position: new Vec3(2,64,2), id: 11, username: 'Peer', uuid };
    Object.assign(bot.entities, { 11: actor });
    const observe = () => {
      const events: string[] = [];
      fixture.connect().socket.on('entity', e => {
        if (e.id === 11 || e.uuid === hidden) events.push([e.id,e.bodyState?.source,e.bodyState?.pose,e.bodyState?.canAct].join('/'));
      });
      return events;
    };
    try {
      const first = observe();
      await expect.poll(() => first.at(-1)).toBe('11///');
      setViewerPeersDowned(bot, [uuid.toUpperCase(),hidden]);
      await expect.poll(() => first.at(-1)).toBe('11/server/downed/false');
      const late = observe();
      await expect.poll(() => late.at(-1)).toBe('11/server/downed/false');
      expect(viewerBodyState(bot)).toBeUndefined();
      setViewerPeersDowned(bot, [uuid,hidden]);
      setViewerPeersDowned(bot, []);
      await expect.poll(() => late.at(-1)).toBe('11/server/standing/true');
      expect(first).toEqual(['11///','11/server/downed/false','11/server/standing/true']);
      expect(late).toEqual(first.slice(1));
      setViewerPeersDowned(bot, [uuid]);
      await expect.poll(() => first.at(-1)).toBe('11/server/downed/false');
      const next = { ...actor, uuid: 'cccccccc-1111-4111-8111-111111111111' };
      Object.assign(bot.entities, { 11: next });
      bot.emit('entitySpawn', next);
      await expect.poll(() => first.at(-1)).toBe('11/server/standing/true');
    } finally { await fixture.close(); }
  });

  it('sends a sub-tick defeat and recovery in order and pins the visible entity ID', async () => {
    const fixture = await chunkFixture(assetsDir, version);
    const { bot } = fixture;
    const uuid = 'bbbbbbbb-1111-4111-8111-111111111111';
    Object.assign(bot.entities, { 11: { ...bot.entity, position: new Vec3(2,64,2), id: 11, username: 'Peer', uuid } });
    const seen: string[] = [];
    try {
      fixture.connect().socket.on('entity', e => {
        if (e.id === 11) seen.push(e.bodyState?.pose ?? 'initial');
      });
      await expect.poll(() => seen.length).toBe(1);
      setViewerPeersDowned(bot, [uuid], new Map([[uuid, 15]]));
      setViewerPeersDowned(bot, [uuid], new Map([[uuid, 11]]));
      setViewerPeersDowned(bot, [uuid], new Map([[uuid, 11]]));
      setViewerPeersDowned(bot, [uuid], new Map([[uuid, 15]]));
      await expect.poll(() => seen).toEqual(['initial', 'downed', 'standing']);
      setViewerPeersDowned(bot, []);
      expect(viewerBodyState(bot)).toBeUndefined();
    } finally { await fixture.close(); }
  });

  it('delivers native SVC audio only to live opted-in audience sockets', async () => {
    const fixture = await chunkFixture(assetsDir, version);
    try {
      const audience = fixture.connect();
      const muted = fixture.connect(true);
      const capture = fixture.connect(false, { 'x-mc-viewer-capture': '1', 'x-mc-viewer-submap': '1' });
      await expect.poll(() => [audience.voice.available, muted.voice.available, capture.voice.available]).toEqual([true, true, false]);
      capture.socket.emit('svcVoiceSubscribe', true);
      expect(fixture.svc.active).toBe(false);
      audience.socket.emit('svcVoiceSubscribe', true);
      await expect.poll(() => fixture.svc.active).toBe(true);
      const opus = Buffer.from([0xf8, 0xff, 0xfe]);
      const self = { kind: 'outgoing' as const, requestId: 'private-internal-request', ended: false, opus };
      const peer = { kind: 'incoming' as const, speakerUuid: 'private-peer-uuid', channelUuid: 'private-channel', distance: 48, ended: false, opus };
      let sequence = 0;
      await expect.poll(() => {
        fixture.svc.publish({ ...self, sequence: String(sequence++) });
        return audience.voice.frames.some(frame => frame.self);
      }).toBe(true);
      await expect.poll(() => {
        fixture.svc.publish({ ...peer, sequence: String(sequence++) });
        return audience.voice.frames.some(frame => !frame.self);
      }).toBe(true);
      expect(audience.voice.frames.every(frame => Buffer.from(frame.opus).equals(opus))).toBe(true);
      expect(audience.voice.frames.every(frame => Object.keys(frame).sort().join() === 'ended,opus,self,sequence,stream')).toBe(true);
      expect(muted.voice.frames).toEqual([]);
      expect(capture.voice.frames).toEqual([]);
      fixture.svc.reset();
      await expect.poll(() => audience.voice.resets).toBe(1);
      audience.socket.emit('svcVoiceSubscribe', false);
      await expect.poll(() => fixture.svc.active).toBe(false);
    } finally { await fixture.close(); }
  });

  it('negotiates four chunks only for submap captures and sends the actual world key', async () => {
    const fixture = await chunkFixture(assetsDir, version);
    const detach = installWorldIdentity(fixture.bot as never);
    try {
      fixture.protocol.emit('login', { worldState: { name: 'minecraft:custom' } });
      const ordinary = fixture.connect(false, { 'x-mc-viewer-capture': '1' });
      await expect.poll(() => ordinary.states[0]?.expected).toBe(25);
      ordinary.socket.disconnect();
      const map = fixture.connect(false, { 'x-mc-viewer-capture': '1', 'x-mc-viewer-submap': '1' });
      let biome: unknown;
      map.socket.on('biome', value => { biome = value; });
      await expect.poll(() => map.states[0]?.expected).toBe(81);
      expect(biome).toMatchObject({ worldKey: 'minecraft:custom', worldRevision: 1 });
    } finally { detach(); await fixture.close(); }
  });

  it('shares one repair budget, preserves streamed state and limits repeated browser requests', async () => {
    const fixture = await chunkFixture(assetsDir, version);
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
    const fixture = await chunkFixture(assetsDir, version);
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
    const fixture = await chunkFixture(assetsDir, version);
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
      // A periodic snapshot can precede the debounced position update.
      // Match the single actual repair, independent of intervening idle ticks.
      await expect.poll(() => viewer.states.filter(s => s.retried !== 0))
        .toEqual([{ streamed: 1, expected: 81, retried: 1 }]);
      expect(destinationReads).toBeGreaterThanOrEqual(2);
      expect(viewer.chunks).toEqual(['0,0', '160,0']);
      expect(overlay.chunks).toEqual([]);
      expect(overlay.states).toEqual([]);
    } finally { await fixture.close(); }
  });

  it('triggers immediate repair on requestMissingChunks and coalesces burst blockEntities snapshots', async () => {
    const fixture = await chunkFixture(assetsDir, version);
    // Disable the watchdog for this fixture so a claimed immediate repair cannot
    // accidentally be supplied by the next periodic tick on a slow test host.
    const schedule = globalThis.setTimeout;
    const watchdog = vi.spyOn(globalThis, 'setTimeout').mockImplementation((callback, delay, ...args) =>
      schedule(callback, callback.name === 'scheduleChunkRepair' ? 30_000 : delay, ...args));
    let releaseLastColumn!: () => void;
    const lastColumnGate = new Promise<void>(resolve => { releaseLastColumn = resolve; });
    try {
      const { columns, columnEntities, protocol, world, getColumn } = fixture;
      // Keep the initial stream open beyond the normal batching interval,
      // regardless of the host's timer resolution or how quickly it loads.
      world.getColumnAt = async (position) => {
        if (position.x === 64 && position.z === 0) await lastColumnGate;
        return getColumn(position.x / 16, position.z / 16);
      };
      const initialEntities: Record<string, unknown> = {};
      for (let i = 0; i <= 4; i++) {
        columns.add(`${i},0`);
        const sign = { id: 'minecraft:sign', name: `sign-${i}` };
        columnEntities.set(`${i},0`, { '1,65,2': sign });
        initialEntities[`${i * 16 + 1},65,2`] = sign;
      }
      const blockEntityPackets: Array<Record<string, unknown>> = [];
      const { socket, chunks, states } = fixture.connect();
      socket.on('blockEntities', payload => blockEntityPackets.push(payload));
      await expect.poll(() => chunks.includes('0,0')).toBe(true);
      const initialSignUpdate = { id: 'minecraft:sign', name: 'updated before initial stream completes' };
      initialEntities['1,65,2'] = initialSignUpdate;
      columnEntities.set('0,0', { '1,65,2': initialSignUpdate });
      protocol.emit('tile_entity_data', { location: { x: 1, y: 65, z: 2 } });
      await new Promise<void>(resolve => schedule(resolve, 100));
      expect(blockEntityPackets).toEqual([]);
      releaseLastColumn();
      await expect.poll(() => states[0]).toEqual({ streamed: 5, expected: 81, retried: 0 });
      await expect.poll(() => blockEntityPackets).toEqual([initialEntities]);

      const newSign = { id: 'minecraft:sign', name: 'repaired' };
      columns.add('0,1');
      columnEntities.set('0,1', { '1,65,2': newSign });
      socket.emit('requestMissingChunks', { chunks: [{ x: 0, z: 16 }] });
      await expect.poll(() => states[1]).toEqual({ streamed: 6, expected: 81, retried: 1 });
      expect(chunks.at(-1)).toBe('0,16');
      // A live NBT update must preserve the rest of the aggregate and send
      // the newest state of the sign, independently of the repair batch.
      const changedSign = { ...newSign, name: 'updated' };
      columnEntities.set('0,1', { '1,65,2': changedSign });
      protocol.emit('tile_entity_data', { location: { x: 1, y: 65, z: 18 } });
      await expect.poll(() => blockEntityPackets.at(-1)).toEqual({ ...initialEntities, '1,65,18': changedSign });
      expect(blockEntityPackets.length).toBeLessThanOrEqual(3);
    } finally {
      releaseLastColumn();
      watchdog.mockRestore();
      await fixture.close();
    }
  });
});
