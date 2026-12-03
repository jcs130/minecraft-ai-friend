import '../core/dependency-patches.ts';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import { Vec3 } from 'vec3';
import { expect, it, vi } from 'vitest';
import { captureTemporaryScaffoldScope, digWithTemporaryScaffoldGuard } from '../core/temporary-scaffold.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import type { SkillContext } from '../core/skill-context.ts';

const require = createRequire(import.meta.url);
const mfRequire = createRequire(require.resolve('mineflayer'));
const injectDigging = mfRequire('./lib/plugins/digging.js');
const injectPhysics = mfRequire('./lib/plugins/physics.js');
const registry = mfRequire('prismarine-registry')('1.21.11');
const Block = mfRequire('prismarine-block')(registry);

function rig() {
  const rawDigs: number[] = [];
  const target = Block.fromStateId(registry.blocksByName.cobblestone.defaultState, 0);
  target.position = new Vec3(2, 64, 0);
  const client = Object.assign(new EventEmitter(), {
    state: 'play',
    write(name: string, packet: { status: number }) { if (name === 'block_dig') rawDigs.push(packet.status); },
  });
  const bot = Object.assign(new EventEmitter(), {
    _client: client, registry, version: '1.21.11',
    supportFeature: (feature: string) => registry.supportFeature(feature),
    entity: { id: 1, position: new Vec3(.5, 64, .5), velocity: new Vec3(0, 0, 0), eyeHeight: 1.62, onGround: true, effects: {} },
    game: { dimension: 'overworld', gameMode: 'survival' },
    world: { getBlock: () => null },
    inventory: { slots: [] }, heldItem: null,
    lookAt: async () => {}, swingArm() {}, getEquipmentDestSlot: () => 5,
    blockAt: () => target,
    _updateBlockState(pos: Vec3) { bot.emit(`blockUpdate:${pos}`, null, { type: 0 }); },
  }) as any;
  installWorldIdentity(bot);
  client.emit('login', { worldState: { name: 'minecraft:world_new' } });
  injectDigging(bot);
  bot.digTime = () => 50;
  function dig(owned = () => true) {
    const same = captureTemporaryScaffoldScope(bot);
    return digWithTemporaryScaffoldGuard(bot, target, { aborted: () => false } as SkillContext,
      () => !same() ? '世界已变化' : !owned() ? '临时垫脚已失效' : null);
  }
  return { bot, client, rawDigs, dig };
}

it('rejects a guarded START after real native dig aim waited through a world transition', async () => {
  const r = rig();
  const enteredAim = Promise.withResolvers<void>();
  const releaseAim = Promise.withResolvers<void>();
  r.bot.lookAt = async () => { enteredAim.resolve(); await releaseAim.promise; };
  const result = expect(r.dig()).rejects.toThrow('世界已变化');
  await enteredAim.promise;
  r.client.emit('respawn', { worldState: { name: 'minecraft:overworld' } });
  releaseAim.resolve();
  await result;
  expect(r.rawDigs).toEqual([]);
});

it.each([
  ['world', '清理期间世界或连接已变化'],
  ['ownership', '原生开挖包未发出'],
  ['none', null],
])('rechecks a queued 1.21.11 START at the real physics drain after %s changes', async (change, error) => {
  const r = rig();
  vi.useFakeTimers();
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => Date.now());
  try {
    injectPhysics(r.bot, { physicsEnabled: false });
    r.bot.lookAt = async () => {}; // this fixture exercises the deferred drain, not aiming
    r.bot.emit('login');
    r.client.emit('position', { teleportId: 1, x: .5, y: 64, z: .5, dx: 0, dy: 0, dz: 0, yaw: 0,
      pitch: 0, flags: { x: false, y: false, z: false, yaw: false, pitch: false } });
    // Establish the normal ticked-dig path before queuing START.
    await vi.advanceTimersByTimeAsync(50);
    expect(r.bot._clientTicks).toBe(1);
    expect(Array.isArray(r.bot._deferredWrites)).toBe(true);
    const enqueued = Promise.withResolvers<void>();
    const write = r.client.write.bind(r.client);
    r.client.write = (name, packet) => {
      write(name, packet);
      if (name === 'block_dig' && packet.status === 0) enqueued.resolve();
    };
    let owned = true;
    const result = r.dig(() => owned).then(() => null, (failure: Error) => failure);
    await Promise.race([enqueued.promise, result.then(failure => { throw failure ?? Error('START was not queued'); })]);
    expect(r.bot._deferredWrites.some(([name, packet]: [string, { status: number }]) =>
      name === 'block_dig' && packet.status === 0)).toBe(true);
    expect(r.rawDigs).toEqual([]);
    if (change === 'world') r.client.emit('respawn', { worldState: { name: 'minecraft:overworld' } });
    else if (change === 'ownership') owned = false;
    await vi.advanceTimersByTimeAsync(50);
    expect(r.rawDigs).toEqual(change === 'none' ? [0] : []);
    await vi.advanceTimersByTimeAsync(100);
    const failure = await result;
    if (error) {
      expect(failure?.message).toContain(error);
      expect(r.rawDigs).toEqual([]);
    } else {
      expect(failure).toBeNull();
      expect(r.rawDigs).toEqual([0, 2]);
    }
  } finally {
    r.bot.emit('end');
    clock.mockRestore();
    vi.useRealTimers();
  }
});
