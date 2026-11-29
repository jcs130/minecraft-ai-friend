import { expect, it, vi } from 'vitest';
import { MinecraftMotorEnvironment } from '../src/motor/minecraft-simulation.ts';
import { MotorSimulator } from '../src/motor/simulator.ts';

const requests = vi.hoisted(() => [] as string[]);
vi.mock('node:module', async importOriginal => {
  const original = await importOriginal<typeof import('node:module')>();
  return {
    ...original,
    createRequire(filename: URL | string) {
      const require = original.createRequire(filename);
      return new Proxy(require, {
        apply(target, receiver, args) {
          requests.push(args[0]);
          return Reflect.apply(target, receiver, args);
        },
      });
    },
  };
});

it('loads the shared offline fixture on first valid simulation without loading the network client', () => {
  expect(typeof MinecraftMotorEnvironment).toBe('function');
  expect(() => new MotorSimulator('walk', -1)).toThrow('Invalid training scenario');
  expect(requests).toEqual([]);

  const first = new MotorSimulator('walk', 7);
  const fixtureLoads = [...requests];
  expect(fixtureLoads).toEqual(expect.arrayContaining(['prismarine-physics', 'minecraft-data', 'prismarine-block']));
  expect(fixtureLoads).not.toContain('mineflayer');
  const second = new MotorSimulator('walk', 7);
  expect(first.observation()).toEqual(second.observation());
  first.step(0);
  expect(first.tick).toBeGreaterThan(second.tick);
  expect(requests).toEqual(fixtureLoads);
});
