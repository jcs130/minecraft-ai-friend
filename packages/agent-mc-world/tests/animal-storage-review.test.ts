import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { readBodyArmor, readSaddled } from '../core/animal-state.ts';
import { leadAttach, skillUse } from '../core/skills-interact.ts';
import { enableScopedStorageWindows } from '../core/storage-window.ts';
import type { SkillContext } from '../core/skill-context.ts';
import { methodHarness } from './method-harness.ts';

const ctx = (): SkillContext => ({ aborted: () => false }) as SkillContext;

function setMetadata(bot: Bot, entity: { name: string; metadata: unknown[] }, key: string, value: unknown): void {
  const registry = bot.registry as unknown as { entitiesByName: Record<string, { metadataKeys: string[] }> };
  const index = registry.entitiesByName[entity.name]!.metadataKeys.indexOf(key);
  expect(index).toBeGreaterThanOrEqual(0);
  entity.metadata[index] = value;
}

function fixture(version = '1.21.11') {
  const setup = methodHarness(version);
  const bot = setup.bot as unknown as Bot;
  bot.physicsEnabled = false;
  bot.world.raycast = () => null;
  bot.lookAt = vi.fn(async () => {});
  bot.player = { uuid: 'fixture-owner' } as Bot['player'];
  return { ...setup, bot };
}

function animal(bot: Bot, id: number, name: string) {
  const entity = { id, name, metadata: [] as unknown[], isValid: true,
    position: new Vec3(1.5, 64, 0.5), height: 0.8 };
  bot.entities[id] = entity as unknown as Bot['entity'];
  return entity;
}

function item(bot: Bot, name: string, count: number) {
  const stack = { name, count, type: bot.registry.itemsByName[name]!.id, metadata: 0, slot: 36 };
  const native = stack as Bot['heldItem'];
  bot.inventory.slots[36] = native;
  bot.inventory.items = () => stack.count && native ? [native] : [];
  bot.heldItem = native;
  return stack;
}

afterEach(() => vi.useRealTimers());

describe('exact animal and storage interactions', () => {
  it('reads only the protocol equipment slots and preserves unknown pre-sync saddle state', () => {
    const old = fixture('1.20.6');
    const modern = fixture();
    try {
      const legacyHorse = { name: 'horse', metadata: [] as unknown[] };
      setMetadata(old.bot, legacyHorse, 'flags', 0x06);
      expect(readSaddled(old.bot, legacyHorse)).toBe(true);
      const equipment = [{ name: 'saddle' }] as Array<{ name: string } | null>;
      const modernHorse = { name: 'horse', metadata: [] as unknown[], equipment };
      setMetadata(modern.bot, modernHorse, 'flags', 0x06);
      expect(readSaddled(modern.bot, modernHorse)).toBeNull();
      equipment[7] = null;
      expect(readSaddled(modern.bot, modernHorse)).toBe(false);
      equipment[7] = { name: 'saddle' };
      expect(readSaddled(modern.bot, modernHorse)).toBe(true);
      equipment[0] = { name: 'wolf_armor' };
      expect(readBodyArmor({ equipment })).toBeNull();
      equipment[6] = { name: 'diamond_horse_armor' };
      expect(readBodyArmor({ equipment })).toBe('diamond_horse_armor');
    } finally { old.close(); modern.close(); }
  });

  it('toggles an owned pet with an empty hand, without restoring its prior food', async () => {
    vi.useFakeTimers();
    const f = fixture();
    try {
      const pet = animal(f.bot, 11, 'wolf');
      setMetadata(f.bot, pet, 'owneruuid', 'fixture-owner');
      setMetadata(f.bot, pet, 'flags', 0x04);
      item(f.bot, 'beef', 3);
      f.bot.unequip = vi.fn(async () => { f.bot.heldItem = null; });
      f.bot.equip = vi.fn(async () => { throw Error('must not restore food'); });
      f.bot.useOn = vi.fn(() => {
        expect(f.bot.heldItem).toBeNull();
        setMetadata(f.bot, pet, 'flags', 0x05);
      });
      const pending = skillUse(f.bot, { skill: 'use', target: 'wolf', entityId: 11, sit: true }, ctx());
      await vi.advanceTimersByTimeAsync(1_200);
      await expect(pending).resolves.toContain('坐下待命');
      expect(f.bot.useOn).toHaveBeenCalledTimes(1);
      expect(f.bot.equip).not.toHaveBeenCalled();
      pet.metadata = [];
      setMetadata(f.bot, pet, 'owneruuid', 'fixture-owner');
      await expect(skillUse(f.bot, { skill: 'use', target: 'wolf', entityId: 11, sit: false }, ctx())).rejects.toThrow('状态尚未同步');
      expect(f.bot.useOn).toHaveBeenCalledTimes(1);
    } finally { f.close(); }
  });

  it('stops taming when a target already belongs to another owner and records unverified consumption as partial', async () => {
    vi.useFakeTimers();
    const f = fixture();
    try {
      const pet = animal(f.bot, 11, 'wolf');
      const bones = item(f.bot, 'bone', 3);
      f.bot.equip = vi.fn(async () => {});
      f.bot.useOn = vi.fn(() => { bones.count -= 1; });
      const partial = vi.fn();
      const call = { skill: 'use', target: 'wolf', entityId: 11, item: 'bone', times: 1 } as const;
      setMetadata(f.bot, pet, 'owneruuid', 'other-owner');
      await expect(skillUse(f.bot, call, { ...ctx(), partial })).rejects.toThrow('其他玩家');
      expect(f.bot.useOn).not.toHaveBeenCalled();
      setMetadata(f.bot, pet, 'owneruuid', null);
      const pending = skillUse(f.bot, call, { ...ctx(), partial });
      await vi.advanceTimersByTimeAsync(1_200);
      await expect(pending).resolves.toContain('仍未确认归属本人');
      expect(partial).toHaveBeenCalledWith(expect.stringContaining('仍未确认归属本人'));
      expect(bones.count).toBe(2);
    } finally { f.close(); }
  });

  it.each([
    { name: 'oak_chest_boat', target: 'chest_boat', count: 27, type: 'minecraft:generic_9x3', sneak: true },
    { name: 'hopper_minecart', target: 'hopper_minecart', count: 5, type: 'minecraft:hopper', sneak: false },
  ])('opens $name without mounting and retains exactly its fresh storage window for an immediate writer', async ({ name, target, count, type, sneak }) => {
    vi.useFakeTimers();
    const f = fixture();
    try {
      const container = animal(f.bot, 20, name);
      const win = { id: 7, type, title: '<fixture>', slots: Array(count + 36).fill(null),
        inventoryStart: count, inventoryEnd: count + 36, withdraw: vi.fn() } as unknown as NonNullable<Bot['currentWindow']>;
      enableScopedStorageWindows(f.bot);
      f.bot.closeWindow = vi.fn(() => { f.bot.currentWindow = null; });
      f.bot.useOn = vi.fn((clicked) => {
        expect(clicked).toBe(container);
        expect(f.keys.sneak).toBe(sneak);
        f.bot.currentWindow = win;
        f.bot._client.emit('open_window', { windowId: win.id });
        f.bot.emit('windowOpen', win);
      });
      const holdWindow = vi.fn();
      const open = { skill: 'use', target, entityId: 20 } as const;
      const pending = skillUse(f.bot, open, { ...ctx(), holdWindow, batch: { taskId: 1, index: 0,
        absorb: () => {}, steps: [open, { skill: 'stow', item: 'stone', count: 1, into: 'open' }] } });
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(pending).resolves.toContain('保留本次窗口');
      expect(holdWindow).toHaveBeenCalledWith(win);
      expect(f.bot.closeWindow).not.toHaveBeenCalled();
      expect(f.keys.sneak).toBe(false);
      f.bot.currentWindow = null;
      const readOnly = skillUse(f.bot, open, ctx());
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(readOnly).resolves.toContain('窗口已关');
      expect(f.bot.closeWindow).toHaveBeenCalledWith(win);
    } finally { f.close(); }
  });

  it('does not attach a lead to a replacement that reuses the selected ID during look', async () => {
    const f = fixture();
    try {
      animal(f.bot, 22, 'llama');
      item(f.bot, 'lead', 1);
      f.bot.equip = vi.fn(async () => {});
      f.bot.lookAt = vi.fn(async () => { animal(f.bot, 22, 'llama'); });
      f.bot.useOn = vi.fn();
      await expect(leadAttach(f.bot, 'llama', ctx(), 22)).rejects.toThrow('发送前已失效');
      expect(f.bot.useOn).not.toHaveBeenCalled();
    } finally { f.close(); }
  });
});
