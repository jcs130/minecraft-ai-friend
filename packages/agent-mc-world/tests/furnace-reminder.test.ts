import { expect, it } from 'vitest';
import { MINECRAFT_DEFAULTS } from '../core/config.ts';
import { MinecraftWorld } from '../core/world.ts';
import { FakeHost } from './method-host.ts';

class FurnaceWorld extends MinecraftWorld {
  recordDueFurnace(
    pos: { x: number; y: number; z: number },
    name: string,
    input: { name: string; count: number },
    loadedAt = Date.now() - 20_000,
    expectedDoneAt = Date.now() - 1_000,
  ): void {
    this.chestBook().rememberFurnace(
      'overworld',
      pos,
      name,
      { input, fuel: null, output: null },
      loadedAt,
      expectedDoneAt,
    );
  }

  tickFurnaces(): void {
    this.furnaceTick();
  }
}

it('emits furnace completion reminder with flush trigger and deduplicates repeated ticks', () => {
  const world = new FurnaceWorld({ cfg: structuredClone(MINECRAFT_DEFAULTS) });
  const host = new FakeHost();
  Object.assign(world, { host });

  world.recordDueFurnace({ x: -805, y: 43, z: 104 }, 'furnace', { name: 'raw_copper', count: 10 });
  world.tickFurnaces();
  world.tickFurnaces();

  expect(host.events).toHaveLength(1);
  expect(host.events[0]).toMatchObject({
    type: 'minecraft.event',
    text: expect.stringContaining('(-805, 43, 104) 的'),
  });
  expect(host.events[0].text).toContain('烧完了');
  expect(host.pushOpts[0]).toMatchObject({ trigger: 'flush' });
});

it('emits brewing stand completion reminder with flush trigger', () => {
  const world = new FurnaceWorld({ cfg: structuredClone(MINECRAFT_DEFAULTS) });
  const host = new FakeHost();
  Object.assign(world, { host });

  world.recordDueFurnace({ x: 10, y: 65, z: -20 }, 'brewing_stand', { name: 'nether_wart', count: 1 });
  world.tickFurnaces();

  expect(host.events).toHaveLength(1);
  expect(host.events[0].text).toContain('酿好了');
  expect(host.pushOpts[0]).toMatchObject({ trigger: 'flush' });
});
