import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { afterEach, expect, it, vi } from 'vitest';
import { equipHorseItem, mountEquipmentSlot } from '../core/mount-equipment.ts';
import { Aborted, type SkillContext } from '../core/skill-context.ts';
import { rideDrive, skillRide } from '../core/skills-interact.ts';
import { methodHarness } from './method-harness.ts';

const makeCtx = (aborted: () => boolean = () => false) => ({ aborted }) as SkillContext;
const target = { x: 4, y: 64, z: 0 };
afterEach(() => vi.useRealTimers());

function mountedHorse() {
  const h = methodHarness('1.21.11');
  const bot = h.bot as unknown as Bot;
  const horse = {
    id: 41, name: 'horse', isValid: true, position: new Vec3(0.5, 64, 0.5), width: 1.4, height: 1.6,
    metadata: Array<number>(25).fill(0), equipment: [...Array(7).fill(null), { name: 'saddle' }],
  };
  const flags = bot.registry.entitiesByName.horse.metadataKeys.indexOf('flags');
  horse.metadata[flags] = 0x02;
  Object.assign(bot, { entities: { [horse.id]: horse }, vehicle: horse, physicsEnabled: false });
  return { ...h, bot, horse };
}

it('does not treat the already mounted horse as a different exact tame target', async () => {
  const h = mountedHorse();
  try {
    await expect(skillRide(h.bot, { skill: 'ride', target: 'horse', entityId: 42, tame: true }, makeCtx()))
      .rejects.toThrow('先');
  } finally { h.close(); }
});

it('ignores a different entity’s HorseWindow and leaves it untouched', async () => {
  const h = mountedHorse();
  try {
    const win = { id: 8, type: 'HorseWindow', slots: Array(38).fill(null) };
    h.bot._client.write = () => {
      Object.assign(h.bot, { currentWindow: win });
      h.bot._client.emit('open_horse_window', { windowId: win.id, nbSlots: 0, entityId: 42 });
      h.bot._client.emit('window_items', { windowId: win.id, items: win.slots });
    };
    h.bot.clickWindow = vi.fn(async () => {});
    h.bot.closeWindow = vi.fn();
    await expect(equipHorseItem(h.bot, 41, 'saddle', 0, () => {}, makeCtx())).rejects.toThrow('其他窗口');
    expect(h.bot.clickWindow).not.toHaveBeenCalled();
    expect(h.bot.closeWindow).not.toHaveBeenCalled();
  } finally { h.close(); }
});

it('uses the native full slot count for a modern chested mount rather than cargo columns', async () => {
  const h = mountedHorse();
  try {
    const saddle = { name: 'saddle', type: h.bot.registry.itemsByName.saddle.id, metadata: 0, count: 1, stackSize: 1 };
    const win = { id: 8, type: 'HorseWindow', selectedItem: null as typeof saddle | null,
      slots: Array<typeof saddle | null>(53).fill(null), inventoryStart: 5, inventoryEnd: 41, hotbarStart: 32 };
    // Same-name item in cargo must never be the input, even if Mineflayer labels it as player inventory.
    win.slots[7] = { ...saddle };
    win.slots[52] = { ...saddle };
    h.bot._client.write = () => {
      Object.assign(h.bot, { currentWindow: win });
      h.bot._client.emit('open_horse_window', { windowId: win.id, nbSlots: 5, entityId: 41 });
      h.bot._client.emit('window_items', { windowId: win.id, items: win.slots });
    };
    h.bot.clickWindow = vi.fn(async (slot) => {
      [win.slots[slot], win.selectedItem] = [win.selectedItem, win.slots[slot]];
    });
    h.bot.closeWindow = vi.fn();
    await expect(equipHorseItem(h.bot, 41, 'saddle', 0, () => {}, makeCtx())).resolves.toBe(true);
    expect(h.bot.clickWindow).toHaveBeenNthCalledWith(1, 52, 0, 0);
    expect(h.bot.clickWindow).toHaveBeenNthCalledWith(2, 0, 0, 0);
    expect(win.slots[7]).toEqual(saddle);
    expect(win.inventoryStart).toBe(17);
    expect(mountEquipmentSlot('horse', 'copper_horse_armor')).toBe(1);
    expect(() => mountEquipmentSlot('donkey', 'iron_horse_armor')).toThrow('不适用');
  } finally { h.close(); }
});

it('releases the original mount’s jump control on abort and requires evidence before claiming lift-off', async () => {
  vi.useFakeTimers();
  const h = mountedHorse();
  try {
    h.bot._client.write = vi.fn();
    const deadline = Date.now() + 80;
    const aborted = skillRide(h.bot, { skill: 'ride', jump: 40 }, makeCtx(() => Date.now() >= deadline)).catch(error => error);
    await vi.advanceTimersByTimeAsync(200);
    expect(await aborted).toBeInstanceOf(Aborted);
    expect(h.bot._client.write).toHaveBeenLastCalledWith('entity_action', { entityId: 1, actionId: 'stop_riding_jump', jumpBoost: 0 });

    const unconfirmed = skillRide(h.bot, { skill: 'ride', jump: 50 }, makeCtx()).catch(error => error);
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await unconfirmed).message).toContain('未确认原坐骑离地');
  } finally { h.close(); }
});

it('does not move the local mount or claim a successful arrival from write-only steering', async () => {
  vi.useFakeTimers();
  const h = mountedHorse();
  try {
    h.bot._client.write = vi.fn();
    const partial = vi.fn();
    const outcome = rideDrive(h.bot, { ...makeCtx(), partial }, target);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await outcome).toContain('没有确认抵达');
    expect(partial).toHaveBeenCalledOnce();
    expect(h.bot._client.write).toHaveBeenCalledWith('vehicle_move', expect.objectContaining({ onGround: true }));
    expect(h.horse.position.x).toBe(0.5);
    expect(h.bot.entity.position.x).toBe(0.5);
  } finally { h.close(); }
});
