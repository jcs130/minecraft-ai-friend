import '../core/dependency-patches.ts';
import { createRequire } from 'node:module';
import { afterEach, expect, it, vi } from 'vitest';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { observeDamage } from '../core/damage-evidence.ts';
import { methodHarness } from './method-harness.ts';

const req = createRequire(createRequire(import.meta.url).resolve('mineflayer'));
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

function fixture(version: string, native = true) {
  vi.useFakeTimers();
  const f = methodHarness(version);
  const bot = f.bot as unknown as Bot;
  const self = bot.entity;
  Object.assign(self, { uuid: '11111111-1111-1111-1111-111111111111' });
  if (native) {
    Object.assign(bot, { supportFeature: bot.registry.supportFeature });
    req('mineflayer/lib/plugins/entities.js')(bot);
    bot.entity = self;
  }
  bot.entities[self.id] = self;
  const interruptIdle = vi.fn(), noteCombatTargetHurt = vi.fn(), noteCombatTargetDead = vi.fn();
  const claimed = new Set<number>();
  Object.assign(f.exec, { claimsCombat: (id: number) => claimed.has(id), noteCombatTargetHurt, noteCombatTargetDead });
  Object.assign(f.world, { rangedBot: bot, interruptIdle });
  (f.world as unknown as { hookBotEvents(bot: Bot): void }).hookBotEvents(bot);
  const mob = (id: number) => ({
    id, uuid: '22222222-2222-2222-2222-222222222222', name: 'zombie', type: 'mob',
    isValid: true, position: new Vec3(2.5, 64, 0.5), height: 1.8, width: 0.6, velocity: new Vec3(0, 0, 0),
  });
  const damage = (id: number, cause: number) => f.bot._client.emit('damage_event', {
    entityId: id, sourceCauseId: cause + 1, sourceDirectId: cause + 1, sourceTypeId: 1,
  });
  return { f, bot, self, interruptIdle, noteCombatTargetHurt, noteCombatTargetDead, claimed, damage, mob };
}

it.each(['1.21.1', '1.21.11'])('survives damage before spawn and after entity_destroy with the real %s entities plugin', version => {
  const { f, bot, self, interruptIdle, noteCombatTargetHurt, claimed, damage, mob } = fixture(version);
  try {
    const trailing = vi.fn();
    f.bot.on('entityHurt', trailing);
    damage(72, self.id);
    expect(trailing).toHaveBeenCalledWith(undefined, self);
    bot.entities[72] = mob(72) as never;
    f.bot._client.emit('entity_destroy', { entityIds: [72] });
    expect(bot.entities[72]).toBeUndefined();
    damage(72, 84);
    expect(trailing).toHaveBeenLastCalledWith(undefined, undefined);
    expect(interruptIdle).not.toHaveBeenCalled();
    expect(noteCombatTargetHurt).not.toHaveBeenCalled();
    damage(self.id, 84);
    expect(interruptIdle.mock.calls).toEqual([['damage']]);
    claimed.add(73);
    bot.entities[73] = mob(73) as never;
    damage(73, self.id);
    expect(noteCombatTargetHurt.mock.calls).toEqual([[73]]);
    expect(trailing).toHaveBeenCalledTimes(4);
  } finally { f.close(); }
});

it.each(['absent', 'destroyed', 'respawn'])('does not assign unresolved damage to an id reused after %s', kind => {
  const { f, bot, self, noteCombatTargetDead, damage, mob } = fixture('1.21.1', false);
  try {
    const previous = { ...mob(75), uuid: undefined };
    if (kind !== 'absent') bot.entities[75] = previous as never;
    damage(75, self.id);
    if (kind === 'destroyed') f.bot.emit('entityGone', previous);
    if (kind === 'respawn') f.bot.emit('respawn');
    const replacement = mob(75);
    bot.entities[75] = replacement as never;
    f.bot.emit('entityDead', replacement);
    expect(noteCombatTargetDead).toHaveBeenCalledWith(replacement, undefined);
    const real = mob(76);
    bot.entities[76] = real as never;
    damage(76, self.id);
    f.bot.emit('entityDead', real);
    expect(noteCombatTargetDead).toHaveBeenLastCalledWith(real, expect.objectContaining({
      victim: expect.objectContaining({ uuid: real.uuid, entityId: 76 }),
    }));
  } finally { f.close(); }
});

it('does not infer a self injury from two unbound entity references during login', () => {
  vi.useFakeTimers();
  const f = methodHarness('1.21.1');
  const bot = f.bot as unknown as Bot;
  const self = bot.entity;
  const hurt = vi.fn();
  const off = observeDamage(bot, hurt);
  try {
    Object.assign(bot, { entity: undefined });
    f.bot.emit('entityHurt', undefined, undefined);
    bot.entity = self;
    vi.advanceTimersByTime(100);
    expect(hurt).not.toHaveBeenCalled();
    f.bot.emit('entityHurt', self);
    vi.advanceTimersByTime(100);
    expect(hurt).toHaveBeenCalledTimes(1);
  } finally { off(); f.close(); }
});
