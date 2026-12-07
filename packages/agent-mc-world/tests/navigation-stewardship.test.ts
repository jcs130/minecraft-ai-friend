import type { Bot } from 'mineflayer';
import pathfinder from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { expect, it } from 'vitest';
import { Bridge, type BridgeOptions } from '../core/bridge.ts';
import { isProtectedBuiltBlock } from '../core/navigation-stewardship.ts';
import { installPathfinderPerf } from '../core/pathfinder-perf.ts';
import { nullLogger } from '../src/client/index.ts';
import { methodHarness } from './method-harness.ts';

function fixture(version: string) {
  const h = methodHarness(version);
  const bot = h.bot as unknown as Bot;
  Object.assign(h.bot, {
    getControlState: (key: string) => h.keys[key],
    supportFeature: (name: string) => h.bot.registry.supportFeature(name),
    isAlive: true,
  });
  Object.assign(h.bot.game, { minY: -64, height: 384 });
  Object.assign(h.bot.world, { getBlockStateId: (at: Vec3) => h.bot.blockAt(at).stateId, getColumn: () => ({}) });
  pathfinder.pathfinder(bot);
  installPathfinderPerf();
  class FixtureBridge extends Bridge {
    tune() {
      this._bot = bot;
      const moves = new pathfinder.Movements(bot);
      this.applyTuning(bot, moves);
      return moves;
    }
  }
  function bridge(options: Partial<BridgeOptions> = {}) {
    const bridge = new FixtureBridge({
      host: 'fixture.invalid', port: 25565, username: 'Fixture', version, viewerPort: 0,
      log: nullLogger(), scaffoldBlocks: () => ['dirt'], onSnapshot() {}, onEvent() {}, onMessage() {},
      ...options,
    });
    return { bridge, moves: bridge.tune() };
  }
  return { h, bridge, bot };
}

it.each(['1.21.11', '1.21.1', '1.20.6'])('does not propose a vertical pillar path unless explicitly enabled (%s)', version => {
  const { h, bridge, bot } = fixture(version);
  try {
    Object.assign(bot.inventory, { items: () => [{ type: bot.registry.itemsByName.dirt.id, count: 32 }] });
    for (let y = 64; y <= 70; y++) {
      for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++)
        if (x || z) h.set(x, y, z, 'oak_planks');
    }
    const at = { x: 0, y: 68, z: 0 };
    const goal = new pathfinder.goals.GoalBlock(at.x, at.y, at.z);
    const [ordinary] = bridge().bridge.probeRoutes(at, goal, ['style'])!;
    expect(ordinary.status).not.toBe('complete');
    expect(ordinary.place).toBe(0);
    const [explicit, dig, walk] = bridge({ allow1by1towers: () => true }).bridge.probeRoutes(at, goal)!;
    expect(explicit).toMatchObject({ status: 'complete', place: 4, breaks: 0 });
    for (const readOnly of [dig, walk]) {
      expect(readOnly.status).not.toBe('complete');
      expect(readOnly.place).toBe(0);
    }
  } finally {
    h.close();
  }
});

it.each(['1.21.11', '1.21.1'])('protects fixture blocks from automatic digging and preserves the architectural opt-out (%s)', version => {
  const { h, bridge, bot } = fixture(version);
  try {
    const { moves } = bridge();
    const optOut = bridge({ protectBuiltBlocks: () => false }).moves;
    for (const name of ['oak_door', 'oak_fence_gate', 'crafting_table', 'furnace', 'white_bed', 'chest', 'rail', 'spawner']) {
      expect(isProtectedBuiltBlock(name), name).toBe(true);
      expect(moves.blocksCantBreak.has(bot.registry.blocksByName[name].id), name).toBe(true);
      expect(optOut.blocksCantBreak.has(bot.registry.blocksByName[name].id), name).toBe(true);
    }
    const checkSafeToBreak = (movement: typeof moves, name: string) => {
      h.set(1, 64, 0, name);
      const checked = movement as typeof moves & { safeToBreak(block: unknown): boolean };
      return checked.safeToBreak(bot.blockAt(new Vec3(1, 64, 0)));
    };
    for (const name of ['spruce_planks', 'oak_trapdoor', 'red_stained_glass_pane', 'stone_bricks'])
      expect(checkSafeToBreak(moves, name), name).toBe(false);
    expect(checkSafeToBreak(optOut, 'spruce_planks')).toBe(true);
    for (const name of ['stone', 'dirt', 'deepslate', 'coal_ore', 'oak_log'])
      expect(checkSafeToBreak(moves, name), name).toBe(true);
    h.set(1, 65, 0, 'rail');
    expect(checkSafeToBreak(moves, 'stone')).toBe(false);
    expect(checkSafeToBreak(optOut, 'stone')).toBe(true);
  } finally {
    h.close();
  }
});
