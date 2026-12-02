import '../core/dependency-patches.ts';
import { createRequire } from 'node:module';
import type { Bot } from 'mineflayer';
import pathfinder from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { afterEach, expect, it, vi } from 'vitest';
import { Bridge } from '../core/bridge.ts';
import { installPathfinderPerf } from '../core/pathfinder-perf.ts';
import { nullLogger } from '../src/client/index.ts';
import { methodHarness } from './method-harness.ts';

const require = createRequire(createRequire(import.meta.url).resolve('mineflayer'));
afterEach(() => vi.useRealTimers());

it.each(['1.21.11', '1.21.1'])('climbs a rooted bamboo scaffold without digging or placing blocks (%s)', async version => {
  vi.useFakeTimers();
  const h = methodHarness(version), bot = h.bot as unknown as Bot;
  const place = vi.fn(), dig = vi.fn();
  try {
    Object.assign(h.bot, {
      getControlState: (key: string) => h.keys[key], supportFeature: (name: string) => h.bot.registry.supportFeature(name),
      isAlive: true, dig, placeBlock: place,
    });
    Object.assign(h.bot.game, { minY: -64, height: 384 });
    Object.assign(h.bot.world, { getBlockStateId: (at: Vec3) => h.bot.blockAt(at).stateId, getColumn: () => ({}) });
    pathfinder.pathfinder(bot);
    installPathfinderPerf();
    class FixtureBridge extends Bridge {
      tune() {
        this._bot = bot;
        const moves = new pathfinder.Movements(bot);
        moves.allow1by1towers = false;
        moves.canDig = false;
        moves.scafoldingBlocks = [];
        this.applyTuning(bot, moves);
        bot.pathfinder.setMovements(moves);
      }
    }
    const bridge = new FixtureBridge({
      host: 'fixture.invalid', port: 25565, username: 'Fixture', version, viewerPort: 0,
      log: nullLogger(), onSnapshot() {}, onEvent() {}, onMessage() {},
    });
    bridge.tune();
    const Block = require('prismarine-block')(bot.registry);
    const id = bot.registry.blocksByName.scaffolding.id;
    const state = Block.fromProperties(id, { distance: 0, bottom: false, waterlogged: false }, 0).stateId;
    for (let y = 64; y <= 69; y++) h.set(0, y, 0, state);
    expect(h.bot.blockAt(new Vec3(0, 64, 0)).getProperties()).toMatchObject({ distance: '0', bottom: false });
    const at = { x: 0, y: 68, z: 0 };
    const goal = new pathfinder.goals.GoalBlock(at.x, at.y, at.z);
    expect(bridge.probeRoutes(at, goal, ['walk'])?.[0]).toMatchObject({ status: 'complete', place: 0, breaks: 0 });
    let terminal: string | undefined;
    void bot.pathfinder.goto(goal).then(() => { terminal = 'reached'; }, err => { terminal = err.message; });
    for (let ticks = 0; ticks < 180 && !terminal; ticks++) await vi.advanceTimersByTimeAsync(50);
    expect(terminal, JSON.stringify({ pos: bot.entity.position, controls: h.keys })).toBe('reached');
    expect(bot.entity.position.floored()).toEqual(new Vec3(0, 68, 0));
    expect(h.keys.jump).toBe(false);
    expect(place).not.toHaveBeenCalled();
    expect(dig).not.toHaveBeenCalled();

    bot.entity.position = new Vec3(0.5, 64, 0.5);
    for (const properties of [
      { distance: 1, bottom: true, waterlogged: false },
      { distance: 0, bottom: false, waterlogged: true },
    ]) {
      h.set(0, 65, 0, Block.fromProperties(id, properties, 0).stateId);
      expect(bridge.probeRoutes(at, goal, ['walk'])?.[0].status).not.toBe('complete');
    }
    h.set(0, 65, 0, 'stone');
    expect(bridge.probeRoutes(at, goal, ['walk'])?.[0].status).not.toBe('complete');
  } finally {
    bot.pathfinder.setGoal(null);
    h.close();
  }
});
