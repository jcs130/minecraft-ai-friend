import { expect, it } from 'vitest';
import { io } from 'socket.io-client';
import { readFileSync } from 'node:fs';
import { startModernViewer, viewerEntity, ownEntity } from '../core/modern-viewer.ts';
import { observeViewerVehicles } from '../core/viewer-vehicle-state.ts';
import { MINECRAFT_CLIENT_DEFAULTS } from '../src/client/config.ts';
import { freeViewerPort, viewerBot } from './fixtures/viewer-bot.ts';

it.each(['1.20.6', '1.21.11'])('uses registry paddle keys and ordered seats, ignoring leads on %s', version => {
  const { bot } = viewerBot(version);
  const name = version === '1.20.6' ? 'boat' : 'oak_chest_boat';
  const keys = bot.registry.entitiesByName[name].metadataKeys;
  const metadata: unknown[] = [];
  metadata[keys.indexOf('paddle_left')] = true;
  metadata[keys.indexOf('paddle_right')] = 0;
  const other = { ...bot.entity, id: 12 };
  const hull = { ...bot.entity, id: 3, name, passengers: [other, bot.entity], metadata };
  Object.assign(bot, { vehicle: hull });
  expect(ownEntity(bot as never)).toMatchObject({ riding: true, vehicleId: 3, vehicleType: name, seatIndex: 1 });
  expect(viewerEntity(bot as never, hull as never)).toMatchObject({ passengerIds: [12, 1], paddleLeft: true, paddleRight: false });
  Object.assign(other, { vehicle: hull });
  hull.passengers.shift();
  expect(viewerEntity(bot as never, other as never)).toMatchObject({ riding: false, vehicleId: null, seatIndex: null });
});

it('only masks water intersecting a known floating hull, including a chest boat', () => {
  const { bot } = viewerBot('1.21.11');
  const hull = { ...bot.entity, id: 9, name: 'oak_chest_boat', height: .5625 };
  const visible = () => viewerEntity(bot as never, hull as never).boatWaterPatchVisible;
  let above: string | null = 'air', below = 'water';
  Object.assign(bot, { blockAt: ({y}: {y: number}) => y === 62 ? {name: below} : above ? {name: above} : null });
  hull.position.y = 62.5625;
  expect(visible()).toBe(true);
  hull.name = 'bamboo_raft'; expect(visible()).toBe(false);
  hull.name = 'oak_boat'; above = 'water'; expect(visible()).toBe(false);
  above = null; expect(visible()).toBe(false);
  above = 'air'; below = 'stone'; expect(visible()).toBe(false);
  below = 'water'; hull.position.y = 62.1; expect(visible()).toBe(false);
});

it.each(['1.20.6', '1.21.11'])('projects independent wire look without changing native pose on %s', version => {
  const { bot, protocol } = viewerBot(version);
  protocol.write = (() => {}) as never;
  const hull = { ...bot.entity, id: 9, name: version === '1.20.6' ? 'boat' : 'bamboo_raft', passengers: [bot.entity] };
  Object.assign(bot, { vehicle: hull });
  const stop = observeViewerVehicles(bot as never);
  const own = () => ownEntity(bot as never);
  try {
    for (const [degrees, radians] of [[0, Math.PI], [-90, 1.5 * Math.PI], [90, Math.PI / 2], [180, 0]]) {
      (protocol.write as Function)('look', { yaw: degrees, pitch: 30 });
      expect(own()).toMatchObject({ yaw: radians, headYaw: radians, pitch: -Math.PI / 6 });
    }
    (protocol.write as Function)('position_look', { yaw: 90, pitch: -45 });
    protocol.emit('vehicle_move', { yaw: -90 });
    expect(viewerEntity(bot as never, hull as never).yaw).toBe(1.5 * Math.PI);
    expect(own()).toMatchObject({ yaw: Math.PI / 2, pitch: Math.PI / 4 });
    expect(bot.entity).toMatchObject({ yaw: 0, pitch: 0 });
    protocol.emit('player_rotation', { yaw: 180, pitch: 0 });
    expect(own()).toMatchObject({ yaw: 0, pitch: 0 });
    (protocol.write as Function)('look', { yaw: -90, pitch: 0 });
    bot.entity.yaw = 1;
    expect(own().yaw).toBe(1);
    bot.entity.yaw = 0;
    expect(own().yaw).toBe(0);
    (protocol.write as Function)('look', { yaw: -90, pitch: 0 });
    hull.passengers.unshift({ ...bot.entity, id: 12 });
    protocol.emit('set_passengers', { entityId: 9, passengers: [12, 1] });
    expect(own().yaw).toBe(0);
    hull.passengers.shift();
    expect(own().yaw).toBe(0);
    (protocol.write as Function)('look', { yaw: -90, pitch: 0 });
    bot.emit('dismount');
    expect(own().yaw).toBe(0);
  } finally { stop(); }
});

const engineOnly = !JSON.parse(readFileSync(new URL('../dist/build.json', import.meta.url), 'utf8')).viewer.included;
it.skipIf(engineOnly)('streams coherent driver frames, independent turns, corrections and detach without native entityMoved', async () => {
  const { bot, protocol } = viewerBot('1.21.11');
  const writes: string[] = [];
  protocol.write = ((name: string) => writes.push(name)) as never;
  const hull = { ...bot.entity, id: 9, name: 'oak_boat', position: bot.entity.position.clone(), passengers: [bot.entity], metadata: [] };
  Object.assign(bot, { entities: { 9: hull }, vehicle: hull });
  const viewer = await startModernViewer(bot as never, { port: await freeViewerPort(), assetsDir: MINECRAFT_CLIENT_DEFAULTS.viewerAssetsDir });
  const socket = io(viewer.url, { path: '/third/socket.io', autoConnect: false, reconnection: false, transports: ['websocket'] });
  const latest = new Map<number, any>();
  const frames: { id: number; x: number; yaw: number }[] = [];
  let camera: any;
  socket.on('position', e => { camera = e; frames.push({ id: 0, x: e.pos.x, yaw: e.yaw }); });
  for (const key of ['entity', 'entityMoved']) socket.on(key, e => { if (e.pos && [1, 9].includes(e.id)) frames.push({ id: e.id, x: e.pos.x, yaw: e.yaw }); });
  for (const key of ['entity','entityMoved']) socket.on(key, e => latest.set(e.id, e));
  try {
    socket.connect();
    await expect.poll(() => latest.get(1)).toMatchObject({ riding: true, vehicleId: 9, seatIndex: 0 });
    frames.length = 0;
    for (let i = 1; i <= 12; ++i) {
      const x = i / 12;
      (protocol.write as Function)('look', { yaw: -90, pitch: 0 });
      (protocol.write as Function)('vehicle_move', { x, y: 64, z: 0, yaw: -90 });
      hull.position.x = bot.entity.position.x = x;
      bot.emit('move');
      await new Promise(resolve => setTimeout(resolve, 55));
    }
    await expect.poll(() => latest.get(1)?.pos.x).toBe(1);
    const moving = frames.filter(f => f.x > 0);
    expect(moving.filter(f => f.id === 9).length).toBeGreaterThanOrEqual(9);
    for (let i = 0; i < moving.length; i += 3) {
      expect(moving.slice(i, i + 3)).toEqual([9, 0, 1].map(id => ({ id, x: moving[i].x, yaw: 1.5 * Math.PI })));
    }
    expect(latest.get(9)).toMatchObject({ paddleLeft: true, paddleRight: true });
    (protocol.write as Function)('look', { yaw: 90, pitch: 30 });
    await expect.poll(() => camera).toMatchObject({ yaw: Math.PI / 2, pitch: -Math.PI / 6 });
    expect(latest.get(1)).toMatchObject({ headYaw: Math.PI / 2, yaw: Math.PI / 2 });
    expect(latest.get(9)?.yaw).toBe(1.5 * Math.PI);
    (protocol.write as Function)('vehicle_move', { x: 1, y: 64, z: 0, yaw: -90 });
    // The final stationary packet clears paddling.
    await expect.poll(() => latest.get(9)).toMatchObject({ pos: { x: 1 }, yaw: 1.5 * Math.PI });
    await expect.poll(() => latest.get(9)?.paddleLeft).toBeNull();
    protocol.emit('vehicle_move', { yaw: 0, x: 1, y: 64, z: 0 });
    await expect.poll(() => latest.get(9)?.yaw).toBe(Math.PI);
    Object.assign(bot, { vehicle: null });
    hull.passengers.length = 0;
    protocol.emit('set_passengers', { entityId: 9, passengers: [] });
    await expect.poll(() => latest.get(1)).toMatchObject({ riding: false, vehicleId: null, vehicleType: null, seatIndex: null, headYaw: 0, yaw: 0 });
    await expect.poll(() => latest.get(9)?.passengerIds).toEqual([]);
    expect(hull.yaw).toBe(0);
    expect(writes).toEqual(Array.from({ length: 13 }, () => ['look', 'vehicle_move']).flat());
  } finally { socket.disconnect(); await viewer.close(); }
}, 15_000);
