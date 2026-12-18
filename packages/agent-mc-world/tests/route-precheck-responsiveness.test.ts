import pathfinderPkg from 'mineflayer-pathfinder';
import type { Bot } from 'mineflayer';
import { setImmediate as yieldEventLoop } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';
import { Bridge } from '../core/bridge.ts';
import { runSkill } from '../core/executor.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { nullLogger } from '../src/client/index.ts';
import { methodHarness } from './method-harness.ts';

function enclosedLanding() {
  const fixture = methodHarness('1.21.11');
  const bot = fixture.bot as unknown as Bot;
  Object.assign(bot, { supportFeature: (feature: string) => bot.registry.supportFeature(feature), isAlive: true });
  Object.assign(bot.world, { getColumn: () => ({}) });
  Object.assign(bot.game, { minY: -64, height: 384 });
  for (let x = 6; x <= 16; x++) for (let y = 64; y < 69; y++) {
    for (let z = -5; z <= 5; z++) fixture.set(x, y, z, 'bedrock');
  }
  pathfinderPkg.pathfinder(bot);
  class FixtureBridge extends Bridge {
    attach() { this._bot = bot; this.applyTuning(bot, bot.pathfinder.movements); }
  }
  const bridge = new FixtureBridge({
    host: 'fixture.invalid', port: 25565, username: 'Fixture',
    version: '1.21.11', viewerPort: 0, log: nullLogger(), onSnapshot() {}, onEvent() {}, onMessage() {},
  } as never);
  bridge.attach();
  bot.pathfinder.movements.canDig = true;
  bot.pathfinder.movements.scafoldingBlocks = [];
  return { fixture, bot, bridge, context: {
    aborted: () => false, probeTarget: bridge.probeTarget.bind(bridge),
    probeRoutesAsync: bridge.probeRoutesAsync.bind(bridge),
  } };
}

it('rejects an immutable exact footing cell before starting any A* search', async () => {
  const { fixture, bot, context } = enclosedLanding();
  try {
    const search = vi.spyOn(bot.pathfinder, 'getPathFromTo');
    const before = bot.entity.position.clone();
    await expect(runSkill(bot, { skill: 'goto', at: [10, 64, 0], exact: true }, context))
      .rejects.toMatchObject({ code:'noStand', message:expect.stringMatching(/精确落脚格.*bedrock/) });
    expect(search).not.toHaveBeenCalled();
    expect(bot.entity.position).toEqual(before);
  } finally {
    fixture.close();
  }
});

it('gives timers a turn during the three route profiles and reuses them in the blocked receipt', async () => {
  const { fixture, bot, context } = enclosedLanding();
  let servicingTicks = 0;
  const timer = setInterval(() => servicingTicks++, 10);
  try {
    const search = vi.spyOn(bot.pathfinder, 'getPathFromTo');
    const before = bot.entity.position.clone();
    await expect(runSkill(bot, { skill: 'goto', at: [10, 64, 0] }, context)).rejects.toThrow('目标那一格站不进人');
    expect(search).toHaveBeenCalledTimes(3);
    expect(search.mock.calls.map(([movement]) => movement.canDig)).toEqual([false, true, true]);
    expect(servicingTicks).toBeGreaterThan(3);
    expect(bot.entity.position).toEqual(before);
  } finally {
    clearInterval(timer);
    fixture.close();
  }
});

it('discards a cooperative probe when the native world changes between slices', async () => {
  const { fixture, bot, bridge } = enclosedLanding();
  const detach = installWorldIdentity(bot);
  try {
    bot._client.emit('login', { worldState: { name: 'minecraft:world_new' } });
    const changed = yieldEventLoop().then(() => {
      bot._client.emit('respawn', { worldState: { name: 'minecraft:overworld' } });
    });
    const probe = bridge.probeRoutesAsync({ x: 10, y: 64, z: 0 });
    await expect(probe).rejects.toMatchObject({ code: 'navigation-location-changed' });
    await changed;
  } finally {
    detach();
    fixture.close();
  }
});
