import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installInventoryWindowSyncGuard, inventoryReadConfirmed } from '../core/inventory-window-sync.ts';
import { canonicalStorageTargetKey, openStorageWindow, storageOpenBackoff } from '../core/storage-window.ts';
import { installBorrowedCraftTransactions } from '../core/mineflayer-fixes.ts';
import { clickInventoryConfirmed, installInventoryClickSync, inventoryClickState,
  INVENTORY_CLICK_CONFIRM_MS } from '../core/inventory-click-sync.ts';
import { snapshotFromBot, narrateWorld, snapshotFingerprint } from '../core/terrain.ts';
import { renderBagReadout, renderStoredItemReadout, bagStamp } from '../core/readouts.ts';
import { methodHarness } from './method-harness.ts';
import { installDeathLifecycle } from '../core/death-lifecycle.ts';
import { Bridge } from '../core/bridge.ts';

const require = createRequire(import.meta.url);
const mf = createRequire(require.resolve('mineflayer'));

/** Exercise the pinned Mineflayer inventory plugin, including its private close closure. */
function rig(version = '1.20.6') {
  const registry = require('minecraft-data')(version);
  const Item = mf('prismarine-item')(registry);
  const write = vi.fn();
  const client = Object.assign(new EventEmitter(), { write });
  const bot = Object.assign(new EventEmitter(), { registry, version, _client: client,
    QUICK_BAR_START: 36, supportFeature: (f: string) => registry.supportFeature(f),
  }) as unknown as Bot;
  mf('mineflayer/lib/plugins/inventory.js')(bot, { hideErrors: true });
  const notes: any[] = [];
  installInventoryWindowSyncGuard(bot, { write: (note: unknown) => notes.push(note) } as never);
  installInventoryClickSync(bot);
  let stateId = 0;
  const raw = (name: string, count = 1) => Item.toNotch(new Item(registry.itemsByName[name].id, count));
  const full = (id: number, length: number, slots: Record<number, unknown> = {}, cursor = Item.toNotch(null)) => {
    const items = Array.from({ length }, (_, i) => slots[i] ?? Item.toNotch(null));
    client.emit('window_items', { windowId: id, stateId: ++stateId, items, carriedItem: cursor });
  };
  const open = (id = 1) => {
    client.emit('open_window', { windowId: id, inventoryType: 2, windowTitle: '{"text":"Test"}' });
    return bot.currentWindow!;
  };
  const slot = (id: number, index: number, item = Item.toNotch(null)) =>
    client.emit('set_slot', { windowId: id, stateId: ++stateId, slot: index, item });
  full(0, 46, { 9: raw('oak_log', 8), 36: raw('stone_pickaxe') });
  return { bot, client, write, full, open, raw, slot, notes };
}

afterEach(() => vi.useRealTimers());

it.each([true, false])('does not let pre-auth proxy death hide real player inventory, inventory-before-spawn=%s', beforeSpawn => {
  const r=rig('1.21.1');let authenticated=false,initial=false;
  Object.assign(r.bot,{entity:{}});
  mf('mineflayer/lib/plugins/health.js')(r.bot,{respawn:false});
  const lifecycle=installDeathLifecycle(r.bot,4000,()=>true,()=>authenticated);
  r.client.on('window_items',(packet)=>{if(packet.windowId===0)initial=true;});
  const synced=()=>Reflect.get(Bridge.prototype,'invSynced',{_invSynced:initial,_bot:r.bot});
  r.client.emit('update_health',{health:0,food:20,foodSaturation:0});
  expect(synced()).toBe(false);
  expect((r.bot as any).deathLifecycle).toBeUndefined();
  authenticated=true;
  const inventory=()=>r.full(0,46,{36:r.raw('iron_sword'),42:r.raw('cooked_beef',43)});
  if(beforeSpawn)inventory();
  r.client.emit('update_health',{health:20,food:18,foodSaturation:0});
  expect(synced()).toBe(beforeSpawn);
  inventory();
  expect(synced()).toBe(true);
  expect(r.bot.inventory.slots[36]?.name).toBe('iron_sword');
  expect(r.bot.inventory.slots[42]?.count).toBe(43);
  // A subsequent real death must still invalidate this otherwise complete bag.
  r.client.emit('update_health',{health:0,food:0,foodSaturation:0});
  expect(synced()).toBe(false);
  lifecycle.dispose();
});

it.each([true, false])('uses real 1.21.1 inventory packets for episode freshness, inventory-before-spawn=%s', beforeSpawn => {
  const r = rig('1.21.1');
  Object.assign(r.bot, { entity: {} });
  mf('mineflayer/lib/plugins/health.js')(r.bot, { respawn: false });
  const lifecycle = installDeathLifecycle(r.bot, 4000, () => true);
  const synced = () => Reflect.get(Bridge.prototype, 'invSynced', { _invSynced: true, _bot: r.bot });
  expect(synced()).toBe(true);
  r.client.emit('update_health', { health: 0, food: 4, foodSaturation: 0 });
  expect(synced()).toBe(false);
  expect(r.bot.inventory.slots[9]?.name).toBe('oak_log'); // Old cached inventory is still present.
  r.full(0, 46, { 9: r.raw('oak_log', 8) });
  expect(synced()).toBe(false); // Even a full old-life packet cannot refresh the new life.
  r.client.emit('respawn', {});
  if (beforeSpawn) r.full(0, 46); // Actual server snapshot clears the old stacks.
  r.client.emit('update_health', { health: 20, food: 20, foodSaturation: 5 });
  expect(synced()).toBe(beforeSpawn);
  r.full(0, 46);
  expect(synced()).toBe(true);
  expect(r.bot.inventory.items()).toEqual([]);
  lifecycle.dispose();
});

describe('inventory read recovery', () => {
  it('retires the exact Mineflayer opener on a scoped 1.21.11 decode failure and safely reopens a reused window ID', async () => {
    const r = rig('1.21.11');
    const registry = r.bot.registry as any;
    const types = registry.protocol.play.toClient.types;
    const packetNames = types.packet[1].find((field: any) => field.name === 'name').type[1].mappings;
    const id = Number(Object.keys(packetNames).find(key => packetNames[key] === 'window_items'));
    if (!Number.isInteger(id) || id >= 128) throw new Error('unexpected fixture packet ID');
    const parser = { parsePacketBuffer: (_: Buffer): { metadata: { size: number } } => {
      throw new Error('fixture codec rejected the frame');
    } };
    Object.assign(r.client, { state: 'play', deserializer: parser });
    r.client.emit('state', 'play');
    const cell = new Vec3(5, 63, 5);
    const chest = { name: 'chest', stateId: 5, position: cell, getProperties: () => ({ type: 'single' }) };
    Object.assign(r.bot, { blockAt: () => chest,
      activateBlock: async () => {
        r.open(5);
        expect(() => parser.parsePacketBuffer(Buffer.from([id, 7]))).toThrow(); // unrelated old window
        expect(() => parser.parsePacketBuffer(Buffer.from([id, 5]))).toThrow();
      } });
    const context = { aborted: () => false };
    const windowListeners = r.bot.listenerCount('windowOpen');
    await expect(openStorageWindow(r.bot, chest as never, context)).rejects.toMatchObject({ reason: 'decode' });
    expect(r.bot.currentWindow).toBeNull();
    expect(r.bot.listenerCount('windowOpen')).toBe(windowListeners);
    expect(r.bot.listenerCount('setWindowItems:5')).toBe(0);
    expect(r.write).toHaveBeenCalledWith('close_window', { windowId: 5 });
    expect(r.bot.inventory.slots[9]?.count).toBe(8);
    expect(storageOpenBackoff(r.bot, cell)).toContain('内容未知');

    Object.assign(r.bot, { activateBlock: async () => {
      const w = r.open(5);
      r.full(w.id, w.slots.length, { [w.inventoryStart]: r.raw('oak_log', 7) });
    } });
    const fresh = await openStorageWindow(r.bot, chest as never, context);
    expect(fresh).toBe(r.bot.currentWindow);
    expect(inventoryReadConfirmed(r.bot)).toBe(true);
    expect(r.bot.inventory.slots[9]?.count).toBe(7);
    expect(storageOpenBackoff(r.bot, cell)).toBeUndefined();
    fresh.close();
  });

  it('cancels the pending open on realm change without closing a later window', async () => {
    const r = rig();
    const point = new Vec3(4, 63, 4);
    const chest = { name: 'chest', stateId: 1, position: point };
    Object.assign(r.bot, { blockAt: () => chest,
      activateBlock: async () => { r.open(5); r.client.emit('respawn', {}); r.open(6); } });
    await expect(openStorageWindow(r.bot, chest as never, { aborted: () => false })).rejects.toMatchObject({
      by: '开箱期间连接或世界变化',
    });
    expect(r.bot.currentWindow?.id).toBe(6);
    expect(r.write).not.toHaveBeenCalledWith('close_window', { windowId: 6 });
    expect(r.bot.listenerCount('setWindowItems:5')).toBe(0);
  });

  it('settles immediately when the server closes the window before providing contents', async () => {
    const r = rig();
    const position = new Vec3(4, 63, 4);
    const chest = { name: 'chest', stateId: 1, position };
    Object.assign(r.bot, { blockAt: () => chest,
      activateBlock: async () => { r.open(5); r.client.emit('close_window', { windowId: 5 }); } });
    await expect(openStorageWindow(r.bot, chest as never, { aborted: () => false })).rejects.toMatchObject({
      reason: 'server-closed',
    });
    expect(r.bot.currentWindow).toBeNull();
    expect(r.bot.listenerCount('setWindowItems:5')).toBe(0);
    expect(r.write).not.toHaveBeenCalledWith('close_window', { windowId: 5 });
  });

  it('identifies both physically joined halves of a Java double chest as one storage target', () => {
    const r = rig();
    const left = new Vec3(4, 63, 4);
    const right = left.offset(1, 0, 0);
    const halves = [left, right].map((position, i) => ({ name: 'chest', stateId: i + 1, position,
      getProperties: () => ({ facing: 'north', type: i === 0 ? 'left' : 'right' }) }));
    Object.assign(r.bot, { blockAt: (pos: Vec3) => halves.find(block => block.position.equals(pos)) ?? null });
    expect(canonicalStorageTargetKey(r.bot, left)).toBe(canonicalStorageTargetKey(r.bot, right));
  });

  it('unlocks when a partial container is followed by a complete server snapshot', () => {
    const r = rig(), w = r.open();
    r.full(w.id, w.inventoryStart);
    expect(inventoryReadConfirmed(r.bot)).toBe(false);
    r.full(w.id, w.slots.length, { [w.inventoryStart]: r.raw('oak_log', 7) });
    expect(inventoryReadConfirmed(r.bot)).toBe(true);
    expect(r.bot.inventory.slots[9]?.count).toBe(7); // available before closing
    expect(w.slots[w.inventoryStart]?.slot).toBe(w.inventoryStart);
    r.bot.closeWindow(w);
    expect(r.bot.inventory.slots[9]?.count).toBe(7);
    expect(inventoryReadConfirmed(r.bot)).toBe(true);
  });

  it('unlocks only after every player slot has actually arrived, counting empty slots too', () => {
    const r = rig(), w = r.open(); r.full(w.id, w.inventoryStart);
    for (let slot = w.inventoryStart; slot < w.inventoryEnd - 1; slot++) r.slot(w.id, slot);
    r.slot(w.id, w.inventoryStart); // duplicate is not extra coverage
    expect(inventoryReadConfirmed(r.bot)).toBe(false);
    r.slot(w.id, w.inventoryEnd - 1);
    expect(inventoryReadConfirmed(r.bot)).toBe(true);
  });

  it.each(['bot', 'window'])('preserves missing player slots when closed via %s', way => {
    const r = rig(), w = r.open(); r.full(w.id, w.inventoryStart);
    if (way === 'bot') r.bot.closeWindow(w);
    else (w as any).close(); // Mineflayer uses its private closeWindow closure here
    expect(r.bot.inventory.slots[9]?.name).toBe('oak_log');
    expect(r.bot.inventory.slots[9]?.count).toBe(8);
    expect(r.bot.inventory.slots[36]?.name).toBe('stone_pickaxe');
    expect(inventoryReadConfirmed(r.bot)).toBe(false);
    r.full(0, 46, { 9: r.raw('oak_log', 8) });
    expect(inventoryReadConfirmed(r.bot)).toBe(true);
  });

  it('copies confirmed player slots on server close without erasing unobserved slots', () => {
    const r = rig(), w = r.open(); r.full(w.id, w.inventoryStart + 1, { [w.inventoryStart]: r.raw('oak_log', 6) });
    r.client.emit('close_window', { windowId: w.id });
    expect(r.bot.currentWindow).toBeNull();
    expect(r.bot.inventory.slots[9]?.count).toBe(6);
    expect(r.bot.inventory.slots[36]?.name).toBe('stone_pickaxe');
    expect(inventoryReadConfirmed(r.bot)).toBe(false);
  });

  it('does not inherit coverage or late data from a closed window with the same numeric ID', () => {
    const r = rig(), old = r.open(3); r.full(old.id, old.slots.length);
    r.bot.closeWindow(old);
    r.full(old.id, old.slots.length); // late closed-window packet
    const current = r.open(3);
    expect(current).not.toBe(old);
    expect(inventoryReadConfirmed(r.bot)).toBe(false);
    r.full(current.id, current.inventoryStart);
    expect(inventoryReadConfirmed(r.bot)).toBe(false);
  });

  it('makes a synchronous windowOpen reader/closer see the received player slots', () => {
    const r = rig(), w = r.open();
    r.bot.once('windowOpen', window => {
      expect(inventoryReadConfirmed(r.bot)).toBe(true);
      expect(r.bot.inventory.slots[9]?.count).toBe(5);
      (window as any).close();
    });
    r.full(w.id, w.slots.length, { [w.inventoryStart]: r.raw('oak_log', 5) });
    expect(r.bot.currentWindow).toBeNull();
    expect(r.bot.inventory.slots[9]?.count).toBe(5);
  });

  it('does not overwrite a newer full player snapshot when a partial container later closes', () => {
    const r = rig(), w = r.open(); r.full(w.id, w.inventoryStart);
    r.full(0, 46, { 9: r.raw('oak_log', 3) });
    expect(inventoryReadConfirmed(r.bot)).toBe(true);
    r.bot.closeWindow(w);
    expect(inventoryReadConfirmed(r.bot)).toBe(true);
    expect(r.bot.inventory.slots[9]?.count).toBe(3);
  });

  it('cannot inherit a previous connection\'s confirmation', () => {
    const a = rig(); const w = a.open(); a.full(w.id, w.inventoryStart);
    const b = rig();
    expect(inventoryReadConfirmed(a.bot)).toBe(false);
    expect(inventoryReadConfirmed(b.bot)).toBe(true);
  });
});

describe('failed inventory click recovery', () => {
  it.each(['1.20.6', '1.21.1'])('reconciles a denied drop from an already received full %s frame without another snapshot or retry', async version => {
    vi.useFakeTimers(); const r=rig(version);
    r.full(0,46,{31:r.raw('rotten_flesh',12),9:r.raw('oak_log',8)});
    const operation=clickInventoryConfirmed(r.bot,31,1,4);
    const result=operation.then(()=>({ok:true,error:null}),error=>({ok:false,error}));
    await Promise.resolve();
    // Same packet shape as the live denial: the requested stack is unchanged,
    // the cursor is empty and the complete authoritative response has arrived.
    r.full(0,46,{31:r.raw('rotten_flesh',12),9:r.raw('oak_log',8)});
    expect(inventoryClickState(r.bot).phase).toBe('pending');
    await vi.advanceTimersByTimeAsync(INVENTORY_CLICK_CONFIRM_MS);
    expect(await result).toMatchObject({ok:false,error:{code:'inventory-click-sync',reason:'rollback'}});
    expect(inventoryClickState(r.bot).phase).toBe('ready');
    expect(inventoryReadConfirmed(r.bot)).toBe(true);
    expect(r.bot.inventory.slots[31]?.count).toBe(12);
    expect(r.bot.inventory.selectedItem).toBeNull();
    expect(r.write.mock.calls.filter(([name])=>name==='window_click')).toHaveLength(1);
    const next=clickInventoryConfirmed(r.bot,9,0,0);
    await Promise.resolve();r.full(0,46,{31:r.raw('rotten_flesh',12)},r.raw('oak_log',8));await next;
    expect(r.write.mock.calls.filter(([name])=>name==='window_click').map(([,packet])=>packet.slot)).toEqual([31,9]);
  });

  it.each(['cursor', 'slot'] as const)('confirms a fresh complete server frame when its delayed %s packet completes the expected click', async delayed => {
    const r = rig('1.21.1');
    const operation = clickInventoryConfirmed(r.bot, 9, 0, 0);
    await Promise.resolve();
    expect(r.write.mock.calls.filter(([name]) => name === 'window_click')).toHaveLength(1);
    r.full(0, 46, delayed === 'slot' ? { 9: r.raw('oak_log', 8) } : {},
      delayed === 'cursor' ? undefined : r.raw('oak_log', 8));
    expect(inventoryClickState(r.bot).phase).toBe('pending');
    if (delayed === 'cursor') r.slot(-1, -1, r.raw('oak_log', 8));
    else r.slot(0, 9);
    const afterPacket = inventoryClickState(r.bot).phase;
    // Also settle the pre-fix promise so the regression fails without a leaked timer.
    r.full(0, 46, {}, r.raw('oak_log', 8));
    await operation;
    expect(afterPacket).toBe('ready');
    expect(inventoryReadConfirmed(r.bot)).toBe(true);
    expect(r.bot.inventory.selectedItem?.count).toBe(8);
    expect(r.write.mock.calls.filter(([name]) => name === 'window_click')).toHaveLength(1);
  });

  it('does not confirm a cursor update against an old full frame or an unmatched cursor', async () => {
    const r = rig('1.21.1');
    const operation = clickInventoryConfirmed(r.bot, 9, 0, 0);
    await Promise.resolve();
    r.slot(-1, -1, r.raw('oak_log', 8));
    expect(inventoryClickState(r.bot).phase).toBe('pending'); // Full frame predates dispatch.
    r.full(0, 46);
    r.slot(-1, -1, r.raw('oak_log', 7));
    expect(inventoryClickState(r.bot).phase).toBe('pending');
    r.full(0, 46, {}, r.raw('oak_log', 8));
    await operation;
    expect(inventoryClickState(r.bot).phase).toBe('ready');
  });

  it('accepts a fresh full snapshot after a sent crafting click times out while native result-slot wait remains pending', async () => {
    vi.useFakeTimers(); const r = rig();
    // Placing into a crafting input makes native Mineflayer wait for updateSlot:0.
    // A server denial can leave that result slot unchanged forever.
    r.bot.inventory.selectedItem = mf('prismarine-item')(r.bot.registry).fromNotch(r.raw('oak_log', 1));
    const operation = clickInventoryConfirmed(r.bot, 1, 0, 0);
    const failed = expect(operation).rejects.toMatchObject({ code: 'inventory-click-sync' });
    await vi.advanceTimersByTimeAsync(INVENTORY_CLICK_CONFIRM_MS); await failed;
    expect(inventoryClickState(r.bot).phase).toBe('quarantined');
    const sent = r.write.mock.calls.filter(([name]) => name === 'window_click').length;
    r.full(0, 20, { 9: r.raw('oak_log', 8) }); // partial is not recovery
    expect(inventoryClickState(r.bot).phase).toBe('quarantined');
    r.full(0, 46, { 9: r.raw('oak_log', 8) }, r.raw('oak_log', 1));
    expect(inventoryClickState(r.bot).phase).toBe('ready');
    expect(inventoryReadConfirmed(r.bot)).toBe(true);
    expect(r.bot.inventory.selectedItem?.count).toBe(1);
    expect(r.bot.inventory.slots[1]).toBeNull();
    expect(r.write.mock.calls.filter(([name]) => name === 'window_click')).toHaveLength(sent);
    // A later native completion cannot overturn the failed result or issue a retry.
    r.slot(0, 0, r.raw('oak_planks', 4)); await Promise.resolve();
    expect(inventoryClickState(r.bot).phase).toBe('ready');
  });

  it('does not release a delayed unsent native click or accept an incomplete snapshot', async () => {
    vi.useFakeTimers(); const r = rig(); r.bot.lastDigTime = Date.now() + 5000;
    const operation = clickInventoryConfirmed(r.bot, 36, 0, 0);
    const failed = expect(operation).rejects.toMatchObject({ code: 'inventory-click-sync' });
    await vi.advanceTimersByTimeAsync(INVENTORY_CLICK_CONFIRM_MS); await failed;
    r.full(0, 46, { 36: r.raw('stone_pickaxe') });
    expect(inventoryClickState(r.bot).phase).toBe('quarantined');
    expect(r.write.mock.calls.some(([name]) => name === 'window_click')).toBe(false);
    await vi.advanceTimersByTimeAsync(3000);
    expect(r.write.mock.calls.some(([name]) => name === 'window_click')).toBe(false);
    expect(inventoryClickState(r.bot).phase).toBe('ready');
    expect(r.bot.inventory.slots[36]?.name).toBe('stone_pickaxe');
  });
});

describe('inventory synchronization readouts', () => {
  it.each([
    ['initial', '首次完整背包'], ['partial', '槽位数据尚不完整'],
    ['pending', '上一笔背包操作正在等待'], ['quarantined', '上一笔背包操作结果未知'],
  ] as const)('gives accurate %s information across bag, stock and scene', (phase, expected) => {
    const r = methodHarness();
    try {
      const snapshot = snapshotFromBot(r.bot, { scanBlocks: false, invSynced: false });
      snapshot.inventorySync = { phase, reason: phase === 'quarantined' ? '服务器未确认本次点击' : undefined };
      for (const text of [renderBagReadout(snapshot), renderStoredItemReadout(snapshot, [], 'oak_log').text, narrateWorld(snapshot)]) {
        expect(text).toContain(expected);
        expect(text).not.toContain('物品栏还在从服务器同步');
        expect(text).not.toContain('包里什么都没有');
      }
    } finally { r.close(); }
  });

  it('recalls scoped, dated chest locations while carried and open-window quantities are unknown', () => {
    const scene = methodHarness();
    try {
      const snapshot = snapshotFromBot(scene.bot, { scanBlocks: false, invSynced: false });
      const observedAt = Date.parse('2026-11-27T00:00:00Z');
      const items = [{ name: 'oak_log', count: 12 }];
      const record = { x: 1, y: 64, z: 4, dimension: snapshot.dimension, items, usedSlots: 1, slots: 27, observedAt };
      const result = renderStoredItemReadout(snapshot, [record, { ...record, dimension: 'the_end', x: 99 }], 'oak_log',
        { title: '未同步的窗口', items });
      expect(result.text).toContain('上次见到×12');
      expect(result.text).not.toMatch(/随身.*×|未同步的窗口/);
      expect(result.history).toEqual({ source: 'container-ledger', historical: true, dimension: snapshot.dimension,
        matchedContainers: 1, locations: [{ at: [1, 64, 4], count: 12, observedAt: '2026-11-27T00:00:00.000Z' }] });
    } finally { scene.close(); }
  });

  it('derives a real click quarantine in fresh snapshots instead of describing an empty bag', async () => {
    vi.useFakeTimers(); const r = rig(), scene = methodHarness();
    try {
      r.bot.inventory.selectedItem = mf('prismarine-item')(r.bot.registry).fromNotch(r.raw('oak_log', 1));
      Object.assign(r.bot, { entity: scene.bot.entity, game: scene.bot.game, entities: {}, players: {},
        health: 20, food: 20, time: { timeOfDay: 1000 }, blockAt: scene.bot.blockAt });
      const operation = clickInventoryConfirmed(r.bot, 1, 0, 0);
      const failed = expect(operation).rejects.toMatchObject({ code: 'inventory-click-sync' });
      await vi.advanceTimersByTimeAsync(INVENTORY_CLICK_CONFIRM_MS); await failed;
      const snapshot = snapshotFromBot(r.bot, { scanBlocks: false });
      expect(snapshot.invSynced).toBe(false);
      expect(snapshot.inventorySync?.phase).toBe('quarantined');
      expect(renderBagReadout(snapshot)).toContain('结果未知');
      r.full(0, 46, { 9: r.raw('oak_log', 8) });
      expect(snapshotFromBot(r.bot, { scanBlocks: false }).invSynced).toBe(true);
    } finally { scene.close(); }
  });

  it('refreshes a previously read bag and scene when a pending click becomes quarantined', () => {
    const r = methodHarness();
    try {
      const snapshot = snapshotFromBot(r.bot, { scanBlocks: false, invSynced: false });
      snapshot.inventorySync = { phase: 'pending' };
      const bag = bagStamp(snapshot), scene = snapshotFingerprint(snapshot);
      snapshot.inventorySync = { phase: 'quarantined', reason: '确认超时' };
      expect(bagStamp(snapshot)).not.toBe(bag);
      expect(snapshotFingerprint(snapshot)).not.toBe(scene);
      const failedBag = bagStamp(snapshot);
      snapshot.inventorySync.reason = '连接结束';
      expect(bagStamp(snapshot)).not.toBe(failedBag);
    } finally { r.close(); }
  });
});

// Real pinned inventory plugin with synthetic received packets, not a live trace.
it('processes the modern cursor packet when completing an authoritative 1.21.11 frame', async()=>{
  vi.useFakeTimers();const r=rig('1.21.11');
  const operation=clickInventoryConfirmed(r.bot,9,0,0);
  const settled=operation.catch(e=>e);
  await Promise.resolve();
  r.full(0,46); // complete slots, cursor arrives in its dedicated modern packet
  expect(inventoryClickState(r.bot).phase).toBe('pending');
  r.client.emit('set_cursor_item',{contents:r.raw('oak_log',8)});
  const phase=inventoryClickState(r.bot).phase;
  await vi.advanceTimersByTimeAsync(INVENTORY_CLICK_CONFIRM_MS);
  const result=await settled;
  expect(phase).toBe('ready');expect(result).toBeUndefined();
  expect(r.bot.inventory.selectedItem?.count).toBe(8);
  expect(r.write.mock.calls.filter(([name])=>name==='window_click')).toHaveLength(1);
});

it('keeps a silent 1.21.11 click unknown, never retries, then recovers only from a fresh full view',async()=>{
  vi.useFakeTimers();const r=rig('1.21.11');
  const operation=clickInventoryConfirmed(r.bot,9,0,0);
  const failed=expect(operation).rejects.toMatchObject({code:'inventory-click-sync'});
  await vi.advanceTimersByTimeAsync(INVENTORY_CLICK_CONFIRM_MS);await failed;
  expect(inventoryClickState(r.bot).phase).toBe('quarantined');
  await expect(clickInventoryConfirmed(r.bot,9,0,0)).rejects.toMatchObject({reason:'quarantined'});
  r.client.emit('set_cursor_item',{contents:r.raw('oak_log',8)});
  expect(inventoryClickState(r.bot).phase).toBe('quarantined');
  r.full(0,46,{9:r.raw('oak_log',8)});
  expect(inventoryClickState(r.bot).phase).toBe('ready');
  expect(r.bot.inventory.selectedItem).toBeNull();
  expect(r.write.mock.calls.filter(([name])=>name==='window_click')).toHaveLength(1);
});

it('retains a partially synced crafting window without clicking it or opening another container', async () => {
  const r = rig('1.21.11');
  const activateBlock = vi.fn(async () => {
    r.client.emit('open_window', { windowId: 6, inventoryType: 12, windowTitle: '{"text":"Crafting Table"}' });
    r.full(6, 10);
  });
  Object.assign(r.bot, { activateBlock });
  const craft = installBorrowedCraftTransactions(r.bot, { trace() {}, setTracing() {} });
  const recipe = { requiresTable: true, inShape: [[{ id: 1 }]], result: { id: 2, count: 1 } };
  const ctx = { aborted: () => false };
  await expect(craft(recipe as never, 1, {} as never, ctx)).rejects.toThrow('工作台槽位尚未完整同步');
  const table = r.bot.currentWindow;
  await expect(openStorageWindow(r.bot, { position: new Vec3(0, 64, 0) } as never, ctx))
    .rejects.toThrow('保留窗口和游标');
  expect(activateBlock).toHaveBeenCalledTimes(1);
  expect(r.bot.currentWindow).toBe(table);
  expect(table?.type).toBe('minecraft:crafting');
  expect(r.write.mock.calls).toHaveLength(0);
});
