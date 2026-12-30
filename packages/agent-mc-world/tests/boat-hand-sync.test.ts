import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { afterEach, expect, it, vi } from 'vitest';
import { clearHandForBlockInteraction, installNavigationBareHand } from '../core/hand-interaction.ts';
import { installConfirmedHandMoves } from '../core/equipment.ts';
import { confirmedCursorDestination, installInventoryClickSync, inventoryClickState,
  INVENTORY_CLICK_CONFIRM_MS } from '../core/inventory-click-sync.ts';
import { installInventoryWindowSyncGuard } from '../core/inventory-window-sync.ts';
import { installBorrowedCraftTransactions } from '../core/mineflayer-fixes.ts';
import { useBoat } from '../core/skills-interact.ts';
import { assessShoreEmbarkation } from '../core/water-voyage.ts';
import { methodHarness } from './method-harness.ts';

const mf = createRequire(createRequire(import.meta.url).resolve('mineflayer'));
afterEach(() => vi.useRealTimers());

function inventory(version: string, owned = true) {
  const registry = mf('minecraft-data')(version);
  const Item = mf('prismarine-item')(registry);
  const raw = (name: string) => Item.toNotch(new Item(registry.itemsByName[name].id, 1));
  const write = vi.fn();
  const client = Object.assign(new EventEmitter(), { write });
  const bot = Object.assign(new EventEmitter(), { registry, version, _client: client,
    supportFeature: (feature: string) => registry.supportFeature(feature) }) as unknown as Bot;
  mf('mineflayer/lib/plugins/inventory.js')(bot, { hideErrors: true });
  mf('mineflayer/lib/plugins/simple_inventory.js')(bot);
  installInventoryWindowSyncGuard(bot);
  installInventoryClickSync(bot);
  if (owned) installConfirmedHandMoves(bot);
  bot.quickBarSlot = 0;
  let stateId = 0;
  const full = (windowId: number, length: number, slots: Record<number, unknown>, cursor = Item.toNotch(null)) =>
    client.emit('window_items', { windowId, stateId: ++stateId, carriedItem: cursor,
      items: Array.from({ length }, (_, i) => slots[i] ?? Item.toNotch(null)) });
  const bag = () => Object.fromEntries(Array.from({ length: 9 }, (_, i) =>
    [36 + i, raw(i === 0 ? 'shield' : 'dirt')]));
  const clicks = () => write.mock.calls.filter(([kind]) => kind === 'window_click').map(([, packet]) => packet);
  return { bot, raw, full, bag, clicks, client };
}

it.each(['1.21.1', '1.21.11'])('routes past a menu shortcut on a packed hotbar without trying to move it, %s', async version => {
  vi.useFakeTimers();
  const h = inventory(version);
  const layout = { ...h.bag(), 36: h.raw('player_head'), 37: h.raw('written_book'), 41: h.raw('bone') };
  h.full(0, 46, layout);
  const pressed: string[] = [];
  Object.assign(h.bot, { activateBlock: async () => pressed.push(h.bot.heldItem?.name ?? 'none') });
  installNavigationBareHand(h.bot);
  const move = h.bot.activateBlock({ name: 'oak_fence_gate' } as never);
  const result = move.then(() => true, () => false);
  await vi.advanceTimersByTimeAsync(60);
  expect(h.clicks()).toHaveLength(0);
  expect(await result).toBe(true);
  expect(pressed).toEqual(['bone']);
  expect(h.bot.inventory.slots[36]?.name).toBe('player_head');
  expect(h.bot.inventory.selectedItem).toBeNull();
  expect(h.bot.quickBarSlot).toBe(5);
  expect(inventoryClickState(h.bot).phase).toBe('ready');
});

it('selects an empty slot before a material, without touching the window', async () => {
  const h = inventory('1.21.1');
  h.full(0, 46, { 36: h.raw('player_head'), 37: h.raw('bone') });
  const use = vi.fn(async () => {});
  Object.assign(h.bot, { activateBlock: use });
  installNavigationBareHand(h.bot);
  await h.bot.activateBlock({ name: 'spruce_door' } as never);
  expect(h.bot.quickBarSlot).toBe(2);
  expect(h.bot.heldItem).toBeFalsy();
  expect(use).toHaveBeenCalledOnce();
  expect(h.clicks()).toHaveLength(0);
});

it('does not substitute a material when an interaction explicitly requires an empty hand', async () => {
  const h = inventory('1.21.11');
  const filled = Object.fromEntries(Array.from({length: 27}, (_,i) => [9 + i, h.raw('stone')]));
  h.full(0, 46, { ...h.bag(), ...filled, 36: h.raw('player_head'), 41: h.raw('bone') });
  await expect(clearHandForBlockInteraction(h.bot, true)).rejects.toMatchObject({code: 'interaction-hand-unavailable'});
  expect(h.bot.quickBarSlot).toBe(0);
  expect(h.clicks()).toHaveLength(0);
});

it('applies a confirmed number-key refusal to subsequent hand clears for this exact hotbar stack', async () => {
  vi.useFakeTimers();
  const r = inventory('1.21.1');
  const bag = { ...r.bag(), 36: r.raw('player_head') };
  r.full(0, 46, bag);
  const attempt = () => r.bot.unequip('hand').then(() => 'unexpected success', e => e.code);
  const first = attempt();
  await vi.advanceTimersByTimeAsync(50);
  r.full(0, 46, bag);
  await vi.advanceTimersByTimeAsync(INVENTORY_CLICK_CONFIRM_MS);
  expect(await first).toBe('inventory-click-sync');
  expect(r.clicks()).toHaveLength(1);
  const second = attempt();
  await vi.advanceTimersByTimeAsync(50);
  expect(r.clicks()).toHaveLength(1);
  expect(await second).toBe('inventory-click-sync');
  r.full(0, 46, r.bag());
  const allowed = r.bot.unequip('hand');
  await vi.advanceTimersByTimeAsync(50);
  expect(r.clicks()).toHaveLength(2);
  r.full(0, 46, { ...r.bag(), 9: r.raw('shield'), 36: null });
  await vi.advanceTimersByTimeAsync(INVENTORY_CLICK_CONFIRM_MS);
  await allowed;
  expect(r.bot.heldItem).toBeFalsy();
  expect(r.bot.inventory.slots[9]?.name).toBe('shield');
});

it.each(['1.21.1', '1.21.11'])('stows a shield atomically before equipping the boat, %s', async version => {
  vi.useFakeTimers();
  const r = inventory(version);
  const bag = { ...r.bag(), 9: r.raw('oak_boat') };
  r.full(0, 46, bag);
  const stow = clearHandForBlockInteraction(r.bot, true);
  await vi.advanceTimersByTimeAsync(50);
  expect(inventoryClickState(r.bot).phase).toBe('pending');
  expect(r.clicks()).toMatchObject([{ slot: 10, mouseButton: 0, mode: 2, stateId: -1 }]);
  const stowed = { ...bag, 10: r.raw('shield'), 36: null };
  r.full(0, 46, stowed);
  await stow;
  const equip = r.bot.equip(r.bot.registry.itemsByName.oak_boat.id, 'hand');
  await vi.advanceTimersByTimeAsync(50);
  expect(r.clicks().map(p => [p.slot, p.mode])).toEqual([[10, 2], [9, 2]]);
  r.full(0, 46, { ...stowed, 9: null, 36: r.raw('oak_boat') });
  await equip;
  expect(r.bot.heldItem?.name).toBe('oak_boat');
  expect(r.bot.inventory.slots[10]?.name).toBe('shield');
  expect(r.bot.inventory.selectedItem).toBeNull();
});

it('does not retry or discard the shield if the server denies the swap', async () => {
  vi.useFakeTimers();
  const r = inventory('1.21.11');
  r.full(0, 46, r.bag());
  const wasBlocked = expect(clearHandForBlockInteraction(r.bot, true))
    .rejects.toMatchObject({ code: 'inventory-click-sync' });
  await vi.advanceTimersByTimeAsync(50);
  r.full(0, 46, r.bag());
  await vi.advanceTimersByTimeAsync(INVENTORY_CLICK_CONFIRM_MS);
  await wasBlocked;
  expect(r.clicks()).toHaveLength(1);
  expect(r.bot.heldItem?.name).toBe('shield');
  expect(r.bot.inventory.selectedItem).toBeNull();
  expect(inventoryClickState(r.bot).phase).toBe('ready');
});

it('installs once and does not replace borrowing or legacy behavior', () => {
  const r = inventory('1.21.11');
  const equip = r.bot.equip, unequip = r.bot.unequip;
  installConfirmedHandMoves(r.bot);
  expect(r.bot.equip).toBe(equip);
  expect(r.bot.unequip).toBe(unequip);
  const legacy = { supportFeature: () => false, equip: vi.fn(), unequip: vi.fn() };
  const original = legacy.equip;
  installConfirmedHandMoves(legacy as never);
  expect(legacy.equip).toBe(original);
  const borrowed = inventory('1.21.11', false).bot;
  const originalHand = borrowed.equip, originalClear = borrowed.unequip;
  installBorrowedCraftTransactions(borrowed, { trace() {}, setTracing() {} });
  expect(borrowed.equip).toBe(originalHand);
  expect(borrowed.unequip).toBe(originalClear);
});

it('refuses to toss a held item on a full hotbar and full bag', async () => {
  const r = inventory('1.21.11');
  const full = Object.fromEntries(Array.from({ length: 27 }, (_, n) => [9 + n, r.raw('stone')]));
  r.full(0, 46, { ...full, ...r.bag() });
  await expect(r.bot.unequip('hand')).rejects.toThrow('未腾手或丢弃');
  expect(r.clicks()).toHaveLength(0);
  expect(r.bot.heldItem?.name).toBe('shield');
});

it('does not swap through a container or after a disconnect', async () => {
  const r = inventory('1.21.11');
  r.full(0, 46, { ...r.bag(), 9: r.raw('oak_boat') });
  const boat = r.bot.inventory.slots[9]!;
  r.client.emit('open_window', { windowId: 7, inventoryType: 2, windowTitle: '{"text":"Storage"}' });
  await expect(r.bot.equip(boat, 'hand')).rejects.toThrow('容器窗口');
  await expect(r.bot.unequip('hand')).rejects.toThrow('容器窗口');
  r.bot.emit('end', 'disconnect');
  await expect(r.bot.equip(boat, 'hand')).rejects.toThrow('连接已改变');
  expect(r.clicks()).toHaveLength(0);
});

it('does not interleave a second hand operation during the ACK or run it after the body changes', async () => {
  vi.useFakeTimers();
  const r = inventory('1.21.11');
  r.full(0, 46, { ...r.bag(), 9: r.raw('oak_boat') });
  const first = r.bot.unequip('hand');
  await vi.advanceTimersByTimeAsync(30);
  const second = r.bot.equip(r.bot.inventory.slots[9]!, 'hand');
  await vi.advanceTimersByTimeAsync(50);
  expect(r.clicks()).toHaveLength(1);
  Object.assign(r.bot, { entity: { id: 13 } });
  const rejected = Promise.all([expect(first).rejects.toThrow('角色'), expect(second).rejects.toThrow('角色')]);
  r.full(0, 46, { ...r.bag(), 9: r.raw('oak_boat'), 10: r.raw('shield'), 36: null });
  await vi.advanceTimersByTimeAsync(40);
  await rejected;
  expect(r.clicks()).toHaveLength(1);
  expect(inventoryClickState(r.bot).phase).toBe('ready');
});

it('invalidates a pre-container cursor and stale occupied slot only on fresh container evidence', () => {
  const r = inventory('1.21.11');
  r.full(0, 46, { 9: r.raw('dirt') }, r.raw('shield'));
  r.client.emit('open_window', { windowId: 7, inventoryType: 2, windowTitle: '{"text":"Storage"}' });
  const w = r.bot.currentWindow!;
  r.full(6, w.slots.length, {});
  expect(r.bot.inventory.selectedItem?.name).toBe('shield');
  r.full(7, w.slots.length, { [w.inventoryStart]: r.raw('dirt'), [w.inventoryStart + 1]: r.raw('shield') });
  r.client.emit('set_slot', { windowId: 7, slot: w.inventoryStart, stateId: 4, item: mf('prismarine-item')(r.bot.registry).toNotch(null) });
  r.bot.closeWindow(w);
  expect(r.bot.inventory.selectedItem).toBeNull();
  expect(confirmedCursorDestination(r.bot, r.bot.inventory, 9, 11)).toBe(9);
  expect(r.clicks()).toHaveLength(0);
});

it('accepts a dedicated cursor-clear packet without copying a carried container item', () => {
  const r = inventory('1.21.11');
  r.full(0, 46, {}, r.raw('shield'));
  r.client.emit('open_window', { windowId: 7, inventoryType: 2, windowTitle: '{"text":"Storage"}' });
  const w = r.bot.currentWindow!;
  r.full(7, w.slots.length, {}, r.raw('dirt'));
  expect(r.bot.inventory.selectedItem?.name).toBe('shield');
  r.client.emit('set_cursor_item', { contents: mf('prismarine-item')(r.bot.registry).toNotch(null) });
  r.bot.closeWindow(w);
  expect(r.bot.inventory.selectedItem).toBeNull();
  expect(r.clicks()).toHaveLength(0);
});

it('treats the bank edge as a landmark and launches onto reachable water beyond the ice', async () => {
  vi.useFakeTimers();
  const h = methodHarness('1.21.11');
  try {
    const bot = h.bot as unknown as Bot;
    bot.physicsEnabled = false;
    bot.entity.position.set(.5, 64, .5);
    bot.entity.onGround = true;
    bot.entity.yaw = -Math.PI / 2;
    for (let x = -3; x <= 36; x++) for (let z = -5; z <= 5; z++) {
      h.set(x, 62, z, x < 3 ? 'stone' : 'water');
      h.set(x, 63, z, x < 3 ? 'ice' : 'water');
      h.set(x, 64, z, 'air');
      h.set(x, 65, z, 'air');
    }
    bot.inventory.items = (() => [{ name: 'oak_boat', count: 1 }]) as never;
    const advice = assessShoreEmbarkation(bot, { x: 45, z: 0 });
    if (advice.action !== 'use_carried_boat') throw new Error(advice.action);
    expect(advice.message).toContain('{"skill":"use","item":"oak_boat"}');
    expect(advice.message).not.toContain('"at"');
    const fire = vi.fn(async () => {});
    await expect(useBoat(bot, { x: 0, y: 63, z: 0 }, 'oak_boat', '船', fire)).rejects.toThrow('站位重叠');
    expect(fire).not.toHaveBeenCalled();
    let target: Vec3 | undefined;
    bot.lookAt = async aim => {
      target = aim.clone();
      const d = aim.minus(bot.entity.position.offset(0, 1.62, 0));
      bot.entity.yaw = Math.atan2(-d.x, -d.z);
      bot.entity.pitch = Math.atan2(d.y, Math.hypot(d.x, d.z));
    };
    bot.waitForTicks = async () => {};
    const launch = useBoat(bot, null, 'oak_boat', '船', async () => {
      await fire();
      bot.inventory.items = () => [];
      bot.entities[55] = { id: 55, name: 'oak_boat', isValid: true, position: target! } as Bot['entity'];
      bot.emit('entitySpawn', bot.entities[55]);
    });
    await vi.advanceTimersByTimeAsync(900);
    await expect(launch).resolves.toContain('entityId=55');
    expect(target?.floored().x).toBe(4);
    expect(fire).toHaveBeenCalledTimes(1);
  } finally { h.close(); }
});
