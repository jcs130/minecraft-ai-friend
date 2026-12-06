import { expect, it } from 'vitest';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { Bridge } from '../core/bridge.ts';
import { assessShoreEmbarkation, WaterFailureGuard, waterRetryKey, visibleEmptyBoatsNear } from '../core/water-voyage.ts';
import { nullLogger } from '../src/client/index.ts';
import { methodHarness } from './method-harness.ts';

function sea() {
  const h = methodHarness('1.21.11');
  const bot = h.bot as unknown as Bot;
  bot.physicsEnabled = false;
  for (let x = 0; x <= 80; x++) for (let y = 61; y <= 63; y++) {
    h.set(x, y, 0, 'water');
    h.set(x, y, -1, 'water');
  }
  bot.entity.position = new Vec3(0.5, 63, 0.5);
  bot.entity.onGround = false;
  const guard = new WaterFailureGuard();
  guard.syncPosition(bot, 's', '1', 0);
  return { h, bot, guard };
}

it('distinguishes changed swim targets, bypasses read-only trials, and resolves relative open-water destinations', () => {
  const { h, bot, guard } = sea();
  try {
    const swim = { skill: 'swim', at: [26, 63, 0] };
    const key = waterRetryKey(swim)!;
    for (const t of [100, 200]) guard.recordFailure(bot, 's', '1', 'swim_blocked', 'blocked', t, key);
    const check = (step: Parameters<typeof waterRetryKey>[0]) =>
      guard.checkBlockedRetry(bot, 's', '1', [step!], null, 46_000)
      ?? guard.checkOpenWaterDrift(bot, 's', '1', [step!], null, 46_000);
    expect(check(swim)?.blocked).toBe(true);
    expect(check({ ...swim, at: [8, 62, 0] })).toBeNull();
    expect(check({ ...swim, dryRun: true })).toBeNull();
    expect(waterRetryKey({ ...swim, dryRun: true })).toBeNull();
    const onward = { skill: 'goto', at: ['~24', '~', '~'] };
    expect(check(onward)?.blocked).toBe(true);
    expect(check({ ...onward, dryRun: true })).toBeNull();
    expect(guard.checkOpenWaterDrift(bot, 's', '2', [onward], null, 46_000)).toBeNull();
  } finally { h.close(); }
});

it('lets a stranded swimmer reach a new dry bank or visible empty boat even after unrelated repeated failures', () => {
  const { h, bot, guard } = sea();
  try {
    for (const t of [100, 200]) guard.recordFailure(bot, 's', '1', 'goto_water_blocked', 'blocked', t);
    const check = (x: number, z = 0) => guard.checkBlockedRetry(bot, 's', '1', [{ skill: 'goto', at: [x, z] }], null, 46_000);
    expect(check(28)?.blocked).toBe(true);
    expect(check(0, 1)).toBeNull();
    bot.entities[77] = { id: 77, name: 'oak_boat', isValid: true, passengers: [],
      position: new Vec3(4.5, 64, 0.5), height: 0.6, width: 1.4 } as never;
    expect(visibleEmptyBoatsNear(bot)).toHaveLength(1);
    expect(check(4)).toBeNull();
    expect(check(28)?.blocked).toBe(true);
    bot.entity.position = new Vec3(-1.5, 64, 0.5);
    bot.entity.onGround = true;
    bot.entities[77]!.position.x = 9.5;
    expect(assessShoreEmbarkation(bot, { x: 11, z: 0 }).action).toBe('proceed');
    expect(assessShoreEmbarkation(bot, { x: 16, z: 0 }).action).toBe('use_nearby_boat');
    expect(assessShoreEmbarkation(bot, { x: 40, z: 0 }).action).toBe('use_nearby_boat');
  } finally { h.close(); }
});

it.each(['native correction', 'dry transition', 'horizontal drift', 'vertical bob'])('guards cooperative route sampling during %s', async mode => {
  const { h, bot } = sea();
  try {
    // Force one cooperative yield without relying on A* timing.
    const bridge = new Bridge({ log: nullLogger() } as never);
    Object.assign(bot.pathfinder, { getPathFromTo() {} });
    Object.assign(bridge, { _bot: bot, *probeRouteSlices() { yield null; } });
    const n = bot._client.listenerCount('position');
    const probe = bridge.probeRoutesAsync({ x: 5, y: 64, z: 0 });
    if (mode === 'native correction') bot._client.emit('position', {});
    if (mode === 'dry transition') bot.entity.position.translate(0, 1, 1);
    if (mode === 'horizontal drift') bot.entity.position.translate(2, 0, 0);
    if (mode === 'vertical bob') bot.entity.position.translate(0, -1.6, 0);
    if (mode === 'vertical bob') await expect(probe).resolves.toEqual([]);
    else await expect(probe).rejects.toMatchObject({ code: 'navigation-location-changed' });
    expect(bot._client.listenerCount('position')).toBe(n);
  } finally { h.close(); }
});
