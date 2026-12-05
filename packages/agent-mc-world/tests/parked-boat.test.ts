import { expect, it } from 'vitest';
import type { Bot } from 'mineflayer';
import { installWorldIdentity } from '../core/world-scope.ts';
import { methodHarness } from './method-harness.ts';

it('preserves the goal on a mounted 1.21.11 body and withdraws continuation during danger', async () => {
  const r = methodHarness('1.21.11');
  const detach = installWorldIdentity(r.bot as unknown as Bot);
  try {
    r.bot._client.emit('login', { worldState: { name: 'minecraft:world_new' } });
    await r.world.tools().find(t => t.name === 'mc_goal')!.handler({
      add: { text: 'Explore river', plan: [{ do: 'Reach river bank', judgment: 'Read arrival' }] },
    }, { role: 'test', log: r.host.log });
    Object.assign(r.bot, { vehicle: { id: 54817, name: 'oak_boat', position: r.bot.entity.position.clone() } });
    const mounted = r.world.requestFacts()!;
    expect(mounted.performanceActivity).toMatchObject({ mode: 'busy', parkedBoatId: 54817,
      parkedBoatPosition: { x: 0.5, y: 64, z: 0.5 } });
    expect(mounted.idleWork?.goal?.next).toBe('Reach river bank');
    Object.assign(r.world, { lastDamageNoticeAt: Date.now() });
    const danger = r.world.requestFacts()!;
    expect(danger.performanceActivity?.mode).toBe('busy');
    expect(danger.performanceActivity).not.toHaveProperty('parkedBoatId');
    expect(danger.idleWork).toBeUndefined();
  } finally { detach(); r.close(); }
});
