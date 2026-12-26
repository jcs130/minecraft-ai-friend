import { precheckCraft } from '../core/precheck.ts';
import { skillCraft } from '../core/skills-craft.ts';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { afterEach, expect, it, vi } from 'vitest';
import { installBorrowedCraftTransactions, installMineflayerFixes } from '../core/mineflayer-fixes.ts';
import { installInventoryWindowSyncGuard } from '../core/inventory-window-sync.ts';

const mf = createRequire(createRequire(import.meta.url).resolve('mineflayer'));
afterEach(() => vi.useRealTimers());

function rig(version: string, product = 'torch', noOutputRoom = false, oldGrid = false, borrowed = false) {
  vi.useFakeTimers();
  const registry = mf('prismarine-registry')(version);
  const Item = mf('prismarine-item')(registry);
  const windows = mf('prismarine-windows')(version);
  const server = windows.createWindow(0, 'minecraft:inventory', 'Inventory');
  const clicks: Array<{ slot: number; button: number }> = [];
  const notes: any[] = [];
  let revision = 0, pickupAdded = false;
  const make = (name: string, count = 1) => new Item(registry.itemsByName[name].id, count);
  const resultCount = product === 'crafting_table' ? 1 : 4;
  const recipe = product === 'torch'
    ? { requiresTable: false, inShape: [[{ id: registry.itemsByName.coal.id }], [{ id: registry.itemsByName.stick.id }]],
      result: { id: registry.itemsByName.torch.id, count: 4 } }
    : product === 'jungle_planks'
      ? { requiresTable: false, inShape: [[{ id: registry.itemsByName.jungle_log.id }]],
        result: { id: registry.itemsByName.jungle_planks.id, count: 4 } }
      : { requiresTable: false, inShape: [[{ id: registry.itemsByName.oak_planks.id }, { id: registry.itemsByName.oak_planks.id }],
      [{ id: registry.itemsByName.oak_planks.id }, { id: registry.itemsByName.oak_planks.id }]],
      result: { id: registry.itemsByName.crafting_table.id, count: 1 } };
  const plan = new Map<number, number>();
  recipe.inShape.forEach((row, y) => row.forEach((cell, x) => plan.set(1 + x + y * 2, cell.id)));
  const resultReady = () => [...plan].every(([slot, id]) => server.slots[slot]?.type === id);
  const updateResult = () => server.updateSlot(0, resultReady() ? make(product, resultCount) : null);
  const client = Object.assign(new EventEmitter(), { write: vi.fn((name: string, packet: any) => {
    if (name !== 'window_click') return;
    clicks.push({ slot: packet.slot, button: packet.mouseButton });
    const takingResult = packet.slot === 0 && server.slots[0];
    server.acceptClick({ slot: packet.slot, mouseButton: packet.mouseButton, mode: packet.mode,
      item: server.slots[packet.slot] });
    if (takingResult) for (const slot of plan.keys()) {
      const item = server.slots[slot];
      server.updateSlot(slot, item.count > 1 ? make(item.name, item.count - 1) : null);
    }
    // A delayed crop pickup arrives after the grid placement, not during the
    // source click's acknowledgement. A retained source stack blocks this slot.
    if (!pickupAdded && packet.slot > 0 && packet.slot < 5 && !server.slots[9]) {
      server.updateSlot(9, make('wheat_seeds', 3));
      pickupAdded = true;
    }
    updateResult();
    queueMicrotask(full);
  }) });
  const bot = Object.assign(new EventEmitter(), {
    registry, version, _client: client, QUICK_BAR_START: 36,
    supportFeature: (name: string) => registry.supportFeature(name),
    craft: async () => {}, placeBlock: async () => {}, _updateBlockState() {},
    entity: { id: 1, position: new Vec3(0, 64, 0) }, game: { dimension: 'overworld' },
  }) as unknown as Bot;
  mf('mineflayer/lib/plugins/inventory.js')(bot, { hideErrors: true });
  function full() {
    client.emit('window_items', { windowId: 0, stateId: ++revision,
      items: server.slots.map((item: unknown) => Item.toNotch(item)), carriedItem: Item.toNotch(server.selectedItem) });
  }
  for (let slot = 9; slot < 45; slot++) server.updateSlot(slot, make('stone_pickaxe'));
  if (!oldGrid) {
    if (product === 'jungle_planks') server.updateSlot(9, make('jungle_log', 9));
    else server.updateSlot(9, make(product === 'torch' ? 'coal' : 'oak_planks', product === 'torch' ? 13 : 5));
    if (product === 'torch') server.updateSlot(10, make('stick', 4));
    if (!noOutputRoom) server.updateSlot(11, make(product, product === 'torch' ? 22 : product === 'jungle_planks' ? 52 : 1));
  } else server.updateSlot(1, make('coal'));
  updateResult();
  const diag = { write: (note: unknown) => notes.push(note) } as never;
  let borrowedOperation;
  if (borrowed) {
    installInventoryWindowSyncGuard(bot, diag);
    borrowedOperation = installBorrowedCraftTransactions(bot, { diag, trace() {}, setTracing() {} });
  } else {
    installMineflayerFixes(bot, { info() {}, warn() {}, error() {}, debug() {} } as never, diag);
  }
  full();
  const count = (name: string) => server.slots.slice(9, 45)
    .filter((item: any) => item?.name === name).reduce((sum: number, item: any) => sum + item.count, 0);
  return { bot, server, full, make, recipe, clicks, count, notes, borrowedOperation, pickupAdded: () => pickupAdded };
}

it.each(['1.20.6', '1.21.1'])('retains ingredient return capacity in a full bag with a delayed pickup (%s)', async version => {
  const r = rig(version);
  const task = r.bot.craft(r.recipe as never, 1).catch((error: Error) => error);
  await vi.runAllTimersAsync(); expect(await task).toBeUndefined();
  expect(r.count('coal')).toBe(12);
  expect(r.count('stick')).toBe(3);
  expect(r.count('torch')).toBe(26);
  expect(r.server.selectedItem).toBeNull();
  expect(r.bot.inventory.selectedItem).toBeNull();
  expect(r.server.items()).toHaveLength(36);
  expect(r.pickupAdded()).toBe(false);
  expect(r.clicks.some(c => c.slot < 0)).toBe(false);
});

it('refills a multi-cell grid from a small source without losing either source or output', async () => {
  const r = rig('1.21.1', 'crafting_table');
  const task = r.bot.craft(r.recipe as never, 1).catch((error: Error) => error);
  await vi.runAllTimersAsync(); expect(await task).toBeUndefined();
  expect(r.count('oak_planks')).toBe(1);
  expect(r.count('crafting_table')).toBe(2);
  expect(r.server.selectedItem).toBeNull();
  expect(r.server.items()).toHaveLength(36);
});

it('returns confirmed ingredients without taking an output that cannot fit', async () => {
  const r = rig('1.21.1', 'torch', true);
  const task = r.bot.craft(r.recipe as never, 1).catch((error: Error) => error);
  await vi.runAllTimersAsync();
  expect(await task).toBeInstanceOf(Error);
  expect((await task as Error).message).toContain('背包容量不足');
  expect(r.count('coal')).toBe(13);
  expect(r.count('stick')).toBe(4);
  expect(r.count('torch')).toBe(0);
  expect(r.server.selectedItem).toBeNull();
  expect(r.server.slots.slice(1, 5).every((item: unknown) => item === null)).toBe(true);
  expect(r.clicks.some(c => c.slot === 0 || c.slot < 0)).toBe(false);
});

it('leaves an existing grid stack in place when a full bag cannot receive it', async () => {
  const r = rig('1.21.1', 'torch', false, true);
  const task = r.bot.craft(r.recipe as never, 1).catch((error: Error) => error);
  await vi.runAllTimersAsync();
  expect(await task).toBeInstanceOf(Error);
  expect((await task as Error).message).toMatch(/合成格.*空间/);
  expect(r.server.slots[1]).toMatchObject({ name: 'coal', count: 1 });
  expect(r.server.selectedItem).toBeNull();
  expect(r.bot.inventory.selectedItem).toBeNull();
  expect(r.clicks).toHaveLength(0);
});

it('confirms both borrowed 1.21.11 craft rounds with a full bag and a mergeable output', async () => {
  const r = rig('1.21.11', 'jungle_planks', false, false, true);
  const task = r.borrowedOperation!(r.recipe as never, 2, undefined, { aborted: () => false }).catch(error => error);
  await vi.runAllTimersAsync();
  expect(await task).toBeUndefined();
  expect(r.count('jungle_log')).toBe(7);
  expect(r.count('jungle_planks')).toBe(60);
  expect(r.server.selectedItem).toBeNull();
  expect(r.bot.inventory.selectedItem).toBeNull();
  expect(r.clicks.filter(click => click.slot === 0)).toHaveLength(2);
});

it('does not start a borrowed craft when the host cancels before clicking', async () => {
  const r = rig('1.21.11', 'jungle_planks', false, false, true);
  await expect(r.borrowedOperation!(r.recipe as never, 1, undefined, { aborted: () => true, abortedBy: () => 'host' }))
    .rejects.toMatchObject({ by: 'host' });
  expect(r.count('jungle_log')).toBe(9);
  expect(r.count('jungle_planks')).toBe(52);
  expect(r.clicks).toHaveLength(0);
});

it.each(['1.21.1', '1.21.11'])('rescues a stranded input after a pickup fills the bag and the player frees storage (%s)', async version => {
  const r = rig(version, 'jungle_planks', true);
  const request = { skill: 'craft', item: 'jungle_planks', count: 4 } as const;
  const ctx = { aborted: () => false } as never;
  r.server.updateSlot(9, r.make('jungle_log'));
  r.full();
  const interrupted = r.bot.craft(r.recipe as never, 1).catch((err: Error) => err);
  await vi.runAllTimersAsync();
  expect((await interrupted as Error).message).toMatch(/归还材料未完成/);
  expect(r.server.slots[1]).toMatchObject({ name: 'jungle_log', count: 1 });
  expect(r.count('jungle_log')).toBe(0);
  expect(r.count('jungle_planks')).toBe(0);
  const prior = r.clicks.length;
  expect(precheckCraft(r.bot, request)).toMatchObject({ rule: 'craft.gridSpace' });
  const full = skillCraft(r.bot, request, ctx).catch((err: Error) => err);
  await vi.runAllTimersAsync();
  expect(await full).toMatchObject({ code: 'craft-grid-space' });
  expect(r.clicks).toHaveLength(prior);
  r.server.updateSlot(10, null);
  r.full();
  expect(precheckCraft(r.bot, request)).toMatchObject({ level: 'soft', rule: 'craft.gridReturn' });
  expect(r.clicks).toHaveLength(prior);
  await expect(skillCraft(r.bot, request, { aborted: () => true } as never)).rejects.toThrow();
  expect(r.clicks).toHaveLength(prior);
  const resumed = skillCraft(r.bot, request, ctx).catch((err: Error) => err);
  await vi.runAllTimersAsync();
  expect(await resumed).toEqual(expect.any(String));
  expect(r.clicks.slice(prior, prior + 2).map(c => c.slot)).toEqual([1, 10]);
  expect(r.clicks.filter(c => c.slot === 0)).toHaveLength(1);
  expect(r.count('jungle_planks')).toBe(4);
  expect(r.server.slots[1]).toBeNull();
  expect(r.server.selectedItem).toBeNull();
  expect(r.bot.inventory.selectedItem).toBeNull();
});

it('does not mistake a result preview, an armor slot, or an open container for recoverable materials', () => {
  const r = rig('1.21.11', 'jungle_planks', true);
  const request = { skill: 'craft', item: 'jungle_planks', count: 4 } as const;
  r.server.updateSlot(9, null);
  r.server.updateSlot(0, r.make('jungle_log'));
  r.server.updateSlot(5, r.make('jungle_log'));
  r.full();
  expect(precheckCraft(r.bot, request)?.rule).toBe('craft.short');
  const windows = mf('prismarine-windows')('1.21.11');
  const chest = windows.createWindow(2, 'minecraft:generic_9x3', 'Chest');
  chest.updateSlot(1, r.make('jungle_log'));
  r.server.updateSlot(1, r.make('jungle_log'));
  r.full();
  r.bot.currentWindow = chest;
  expect(precheckCraft(r.bot, request)?.rule).toBe('craft.short');
  expect(r.clicks).toHaveLength(0);
});

it('reserves return space across the whole personal grid before retrieving any of it', async () => {
  const r = rig('1.21.11', 'torch', true, true);
  const request = { skill: 'craft', item: 'torch', count: 4 } as const;
  r.server.updateSlot(2, r.make('stick'));
  r.server.updateSlot(10, null);
  r.full();
  expect(precheckCraft(r.bot, request)).toMatchObject({ level: 'hard', rule: 'craft.gridSpace' });
  await expect(skillCraft(r.bot, request, { aborted: () => false } as never))
    .rejects.toMatchObject({ code: 'craft-grid-space' });
  expect(r.clicks).toHaveLength(0);
  expect(r.server.slots[1].name).toBe('coal');
  expect(r.server.slots[2].name).toBe('stick');
});

it('can return two compatible inputs into a single slot without counting them as newly made', async () => {
  const r = rig('1.21.11', 'torch', true, true);
  const request = { skill: 'craft', item: 'torch', count: 4 } as const;
  r.server.updateSlot(1, r.make('torch', 3));
  r.server.updateSlot(2, r.make('torch', 2));
  r.server.updateSlot(10, null);
  r.full();
  expect(precheckCraft(r.bot, request)).toMatchObject({ level: 'soft', rule: 'craft.gridReturn' });
  const op = skillCraft(r.bot, request, { aborted: () => false } as never).catch((err: Error) => err);
  await vi.runAllTimersAsync();
  expect(await op).toBeInstanceOf(Error);
  expect(r.count('torch')).toBe(5);
  expect(r.server.selectedItem).toBeNull();
  expect(r.clicks.map(c => c.slot)).toEqual([1, 10, 2, 10]);
});
