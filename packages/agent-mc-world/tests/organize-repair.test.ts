import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { listRepairableDuplicates, renderBagReadout } from '../core/readouts.ts';
import { skillOrganize } from '../core/skills-organize.ts';
import { parseSteps } from '../core/skills.ts';
import { installInventoryClickSync } from '../core/inventory-click-sync.ts';
import { installInventoryWindowSyncGuard } from '../core/inventory-window-sync.ts';
import { fixtureTerrain } from './fixture-terrain.ts';
import type { WorldSnapshot } from '../core/terrain.ts';

const mf = createRequire(createRequire(import.meta.url).resolve('mineflayer'));
afterEach(() => vi.useRealTimers());

function makeItem(
  version: string,
  name: string,
  damageUsed: number,
  opts?: { customName?: string; enchanted?: boolean },
) {
  const registry = mf('prismarine-registry')(version);
  const Item = mf('prismarine-item')(registry);
  const components: Array<{ type: string; data: unknown }> = [];
  if (damageUsed > 0) components.push({ type: 'damage', data: damageUsed });
  if (opts?.customName) {
    components.push({
      type: 'custom_name',
      data: { type: 'compound', value: { text: { type: 'string', value: opts.customName } } },
    });
  }
  if (opts?.enchanted) {
    components.push({
      type: 'enchantments',
      data: { enchantments: [{ id: 0, level: 1 }] },
    });
  }
  if (components.length === 0) {
    return new Item(registry.itemsByName[name].id, 1);
  }
  return Item.fromNotch({
    itemCount: 1,
    itemId: registry.itemsByName[name].id,
    addedComponentCount: components.length,
    removedComponentCount: 0,
    removeComponents: [],
    components,
  });
}

function makeSnapshot(inventory: WorldSnapshot['inventory']): WorldSnapshot {
  return {
    invSynced: true,
    inventorySync: { synced: true, pending: false, ageMs: 0, reason: null },
    inventory,
    equipment: [],
    heldItem: null,
    heldItemDisplayName: null,
    cursorItem: null,
    position: { x: 0, y: 64, z: 0 },
    dimension: 'minecraft:overworld',
  } as unknown as WorldSnapshot;
}

describe('low-durability duplicate repair & organize({ repair: true })', () => {
  it('listRepairableDuplicates & renderBagReadout surface only unenchanted, unnamed damaged duplicates', () => {
    const inventory: WorldSnapshot['inventory'] = [
      { name: 'wooden_pickaxe', count: 1, durability: { left: 10, max: 59 } },
      { name: 'wooden_pickaxe', count: 1, durability: { left: 20, max: 59 } },
      { name: 'wooden_pickaxe', count: 1, durability: { left: 59, max: 59 } },
      { name: 'iron_pickaxe', count: 1, durability: { left: 40, max: 250 }, enchantments: [{ name: 'efficiency', level: 1 }] },
      { name: 'iron_pickaxe', count: 1, durability: { left: 60, max: 250 } },
      { name: 'stone_sword', count: 1, durability: { left: 30, max: 131 }, displayName: '老石剑' },
      { name: 'stone_sword', count: 1, durability: { left: 40, max: 131 } },
      { name: 'cobblestone', count: 32 },
    ];

    const dups = listRepairableDuplicates(inventory);
    expect(dups).toEqual([
      { name: 'wooden_pickaxe', damagedCount: 2, totalCount: 3 },
    ]);

    const readout = renderBagReadout(makeSnapshot(inventory));
    expect(readout).toContain('可徒手合修受损重复件:木镐(wooden_pickaxe)×2');
    expect(readout).toContain('organize {"repair":true,"sort":false}');
  });

  it('parseSteps accepts repair boolean and rejects invalid repair values', () => {
    const parsed = parseSteps([{ skill: 'organize', repair: true, includeHotbar: true }]);
    expect(parsed).toEqual({ steps: [{ skill: 'organize', repair: true, includeHotbar: true }] });
    const badType = parseSteps([{ skill: 'organize', repair: 'yes' }]) as { error?: string };
    expect(badType.error).toMatch(/repair 要布尔值/);
    const badTarget = parseSteps([{ skill: 'organize', target: 'open', repair: true }]) as { error?: string };
    expect(badTarget.error).toMatch(/不支持 repair/);
  });

  it.each([undefined, false])('combines only plain damaged duplicates, sort=%s', async sort => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    const version = '1.21.1';
    const registry = mf('prismarine-registry')(version);
    const Item = mf('prismarine-item')(registry);
    let stateId = 0;
    const client = Object.assign(new EventEmitter(), {
      write(name: string, packet: any) {
        if (name !== 'window_click') return;
        queueMicrotask(() => {
          full(bot.currentWindow ?? bot.inventory, packet.cursorItem);
        });
      },
    });
    const bot: any = Object.assign(new EventEmitter(), {
      registry,
      version,
      _client: client,
      QUICK_BAR_START: 36,
      supportFeature: (name: string) => registry.supportFeature(name),
      entity: { id: 1, position: new Vec3(0, 64, 0), yaw: 0, pitch: 0 },
      game: { dimension: 'overworld' },
      blockAt: fixtureTerrain(registry, [[new Vec3(1, 64, 0), 'chest']]),
      findBlocks: () => [],
    });
    mf('mineflayer/lib/plugins/inventory.js')(bot, { hideErrors: true });
    installInventoryWindowSyncGuard(bot);
    installInventoryClickSync(bot);

    const full = (win: any, cursor: any = Item.toNotch(win.selectedItem)) => {
      client.emit('window_items', {
        windowId: win.id,
        stateId: ++stateId,
        items: win.slots.map((it: any) => Item.toNotch(it)),
        carriedItem: cursor,
      });
    };

    // Place 4 damaged plain wooden_pickaxes, 1 full wooden_pickaxe, 1 enchanted damaged diamond_sword, 1 plain damaged diamond_sword, 1 named damaged stone_axe, 1 plain damaged stone_axe
    bot.inventory.updateSlot(9, makeItem(version, 'wooden_pickaxe', 50)); // left 9
    bot.inventory.updateSlot(10, makeItem(version, 'wooden_pickaxe', 49)); // left 10
    bot.inventory.updateSlot(11, makeItem(version, 'wooden_pickaxe', 48)); // left 11
    bot.inventory.updateSlot(12, makeItem(version, 'wooden_pickaxe', 45)); // left 14
    bot.inventory.updateSlot(13, makeItem(version, 'wooden_pickaxe', 0));  // full
    bot.inventory.updateSlot(14, makeItem(version, 'diamond_sword', 500, { enchanted: true }));
    bot.inventory.updateSlot(15, makeItem(version, 'diamond_sword', 500));
    bot.inventory.updateSlot(16, makeItem(version, 'stone_axe', 80, { customName: '纪念斧' }));
    bot.inventory.updateSlot(17, makeItem(version, 'stone_axe', 80));
    full(bot.inventory);

    const craftCalls: any[] = [];
    bot.craft = async (recipe: any) => {
      craftCalls.push(recipe);
      const preferred: number[] | undefined = recipe.preferredSlots?.values().next().value;
      expect(preferred).toBeDefined();
      expect(preferred!.length).toBe(2);
      const [s1, s2] = preferred!;
      const i1 = bot.inventory.slots[s1]!;
      const i2 = bot.inventory.slots[s2]!;
      const max = 59;
      const dmg1 = i1.componentMap?.get('damage')?.data ?? 0;
      const dmg2 = i2.componentMap?.get('damage')?.data ?? 0;
      const left1 = max - dmg1;
      const left2 = max - dmg2;
      const combinedLeft = Math.min(max, left1 + left2 + Math.floor(max * 0.05));
      const nextDmg = Math.max(0, max - combinedLeft);
      bot.inventory.updateSlot(s1, null);
      bot.inventory.updateSlot(s2, makeItem(version, i1.name, nextDmg));
      full(bot.inventory);
    };

    const notes: any[] = [];
    const ctx: any = {
      taskId: 'repair-test',
      aborted: () => false,
      abortedBy: () => '',
      signal: new AbortController().signal,
      diag: { write: (entry: any) => notes.push(entry) },
    };

    const run = skillOrganize(bot, { skill: 'organize', repair: true, ...(sort === false ? {sort} : {}) }, ctx);
    await vi.runAllTimersAsync();
    const receipt = await run;

    expect(craftCalls.length).toBe(3); // 4 damaged wooden_pickaxe -> 3 merges -> 1 merged pickaxe
    expect(receipt).toContain('徒手 2×2 合并修复 3 次（木镐×3）');
    const outcome = notes.find((e: any) => e.event === 'inventory-organize')?.data;
    expect(outcome).toBeDefined();
    if (sort === false) expect(outcome.swaps).toBe(0);
    else expect(outcome.swaps).toBeGreaterThan(0);
    const finalItems = bot.inventory.items();
    const woodPicks = finalItems.filter((i: any) => i.name === 'wooden_pickaxe');
    expect(woodPicks).toHaveLength(2); // 1 merged + 1 full durability untouched
    // Enchanted diamond_sword, named stone_axe, and single plain copies remain untouched
    expect(finalItems.filter((i: any) => i.name === 'diamond_sword')).toHaveLength(2);
    expect(finalItems.filter((i: any) => i.name === 'stone_axe')).toHaveLength(2);
  });

  it('rejects target:open combined with repair:true', async () => {
    const version = '1.21.1';
    const registry = mf('prismarine-registry')(version);
    const bot: any = Object.assign(new EventEmitter(), {
      registry,
      version,
      QUICK_BAR_START: 36,
      supportFeature: (name: string) => registry.supportFeature(name),
      inventory: {
        id: 0,
        inventoryStart: 9,
        inventoryEnd: 45,
        hotbarStart: 36,
        selectedItem: null,
        slots: Array.from({ length: 46 }, () => null),
        items: () => [],
      },
    });
    bot.currentWindow = {
      id: 1,
      type: 'minecraft:generic_9x3',
      title: 'Chest',
      inventoryStart: 27,
      inventoryEnd: 63,
      hotbarStart: 54,
      selectedItem: null,
      slots: Array.from({ length: 63 }, () => null),
    };
    installInventoryWindowSyncGuard(bot);
    bot.emit('window_items', { windowId: 1, stateId: 1 });
    const ctx: any = {
      taskId: 'repair-open-test',
      aborted: () => false,
      abortedBy: () => '',
      signal: new AbortController().signal,
    };
    await expect(
      skillOrganize(bot, { skill: 'organize', target: 'open', repair: true }, ctx),
    ).rejects.toThrow(/target:open 只整理当前容器/);
  });
});
