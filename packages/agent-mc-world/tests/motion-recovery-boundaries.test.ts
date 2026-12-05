import { expect, it, vi } from 'vitest';
import { Vec3 } from 'vec3';
import { IdleBehaviorController } from '../core/idle-behavior.ts';
import { snapshotFromBot } from '../core/terrain.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { methodHarness } from './method-harness.ts';

vi.mock('../core/perception-sight.ts', async load => ({
  ...await load<typeof import('../core/perception-sight.ts')>(), observedBlock: () => true, observedEntity: () => true,
}));

const air = { name: 'air', stateId: 0, shapes: [], getProperties: () => ({}) };
const stone = { name: 'stone', stateId: 1, shapes: [[0, 0, 0, 1, 1, 1]], getProperties: () => ({}) };

it.each(['dense', 'visible'])('reports only supported observed level exits in %s pages', async format => {
  const r = methodHarness('1.21.1'), dispose = installWorldIdentity(r.bot);
  try {
    const feet = r.bot.entity.position.floored();
    r.bot.blockAt = ((p: Vec3) => {
      if (p.y !== feet.y - 1) return air;
      if (p.z < feet.z) return { ...stone, name: 'torch', stateId: 2, shapes: [] };
      if (p.x > feet.x) return { ...stone, name: 'oak_fence', stateId: 3, shapes: [[.4, 0, .4, .6, 1.5, .6]] };
      if (p.z > feet.z) return { ...stone, name: 'magma_block', stateId: 4 };
      return stone;
    }) as never;
    const tool = r.world.tools().find(x => x.name === 'mc_observe')!;
    const exits = async (minY: number) => {
      const result = await tool.handler({ mode: 'voxels', format, bounds: [-1, minY, -1, 1, 1, 1] }, { role: 'main', log: r.host.log });
      if (typeof result === 'string') throw Error(result);
      expect(result.data?.summary).toBeDefined();
      return (result.data?.summary as { openExits?: string[] }).openExits;
    };
    expect(await exits(-1)).toEqual(['west']);
    expect(await exits(0)).toBeUndefined();
  } finally {
    dispose();
    r.close();
  }
});

it('includes the exact step boundary but reports fast falls and departing ledges', () => {
  const motion = (y: number, vy: number, x = .5, vx = 0) => snapshotFromBot({
    entity: { position: new Vec3(x, y, .5), velocity: new Vec3(vx, vy, 0), onGround: false, width: .6, height: 1.8 },
    entities: {}, registry: {}, game: { dimension: 'overworld' }, time: {}, players: {},
    inventory: { items: () => [], slots: [] },
    blockAt: (p: Vec3) => p.floored().equals(new Vec3(0, 62, 0)) ? stone : air,
  }, { scanBlocks: false }).motion;
  expect(motion(64.5, -.325)).not.toBe('falling');
  expect(motion(64.501, -.325)).toBe('falling');
  expect(motion(64.5, -.326)).toBe('falling');
  expect(motion(63.9, -.18, 1.29, .15)).toBe('falling');
});

it('enforces dwell for host-selected walks, even without a category, and restarts after movement', async () => {
  let now = 1000;
  const scene = { generation: 'one', candidates: [{ id: 'wander', label: 'walk' }, { id: 'look_left', label: 'look' }], state: {} };
  const controller = new IdleBehaviorController({
    now: () => now,
    config: () => ({ enabled: true, selector: 'random', afterArrival: true, minIdleMs: 60_000, minMovementIdleMs: 20_000, minIntervalMs: 0, maxIntervalMs: 0 }),
    host: { scene: () => scene, execute: async () => {}, record: () => {} },
  });
  expect(controller.startAfterArrival(['wander'])).toBe(false);
  expect(controller.startSelected('wander')).toBe(false);
  now += 19_999;
  expect(controller.startSelected('wander')).toBe(false);
  expect(controller.startSelected('look_left')).toBe(true);
  await new Promise(resolve => setTimeout(resolve, 0));
  now++;
  expect(controller.startSelected('wander')).toBe(true);
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(controller.movementReady('one')).toBe(false);
  now += 20_000;
  expect(controller.movementReady('one')).toBe(true);
  expect(controller.movementReady('two')).toBe(false);
});
