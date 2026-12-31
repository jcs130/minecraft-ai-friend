import { fixtureTerrain } from './fixture-terrain.ts';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { noSuchItem } from '../core/inventory.ts';
import { installInventoryWindowSyncGuard, inventoryReadConfirmed } from '../core/inventory-window-sync.ts';
import { canonicalStorageTargetKey, enableScopedStorageWindows, openStorageWindow, storageOpenBackoff } from '../core/storage-window.ts';
import { installBorrowedCraftTransactions } from '../core/mineflayer-fixes.ts';
import { clickInventoryConfirmed, confirmContainerTransfer, installInventoryClickSync, inventoryClickState,
  INVENTORY_CLICK_CONFIRM_MS } from '../core/inventory-click-sync.ts';
import { snapshotFromBot, narrateWorld, snapshotFingerprint } from '../core/terrain.ts';
import { bagStamp, renderBagReadout, renderStorageReadout, renderStoredItemReadout } from '../core/readouts.ts';
import { skillCraft } from '../core/skills-craft.ts';
import { skillStow, skillToss } from '../core/skills-container.ts';
import { skillOrganize } from '../core/skills-organize.ts';
import { precheckStep } from '../core/precheck.ts';
import { parseSteps } from '../core/skills.ts';
import type { SkillContext } from '../core/skill-context.ts';
import { methodHarness } from './method-harness.ts';
import { MINECRAFT_DEFAULTS } from '../core/config.ts';
import { MinecraftWorld } from '../core/world.ts';
import { installDeathLifecycle } from '../core/death-lifecycle.ts';
import { Bridge } from '../core/bridge.ts';
import { installWorldIdentity } from '../core/world-scope.ts';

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
  it('settles five same-task stows after one native no-window timeout without touching any bag slot', async () => {
    vi.useFakeTimers();
    const r = rig('1.21.11');
    const position = new Vec3(-805, 105, 102);
    const activateBlock = vi.fn(async () => { /* the server never opens a window */ });
    Object.assign(r.bot, { entity: { position: position.offset(1, 0, 0) }, blockAt: fixtureTerrain(r.bot.registry, [[position, 'chest']]), activateBlock });
    enableScopedStorageWindows(r.bot);
    const names = ['oak_log', 'cobblestone', 'dirt', 'torch', 'apple'];
    r.full(0, 46, Object.fromEntries(names.map((item, i) => [9 + i, r.raw(item)])));
    const signal = new AbortController().signal;
    const ctx = { aborted: () => false, signal, taskId: 1 } as SkillContext;
    const steps = names.map(item => ({ skill: 'stow' as const, item, count: 1,
      at: [position.x, position.y, position.z] as [number, number, number] }));
    const started = Date.now();
    const pending = (async () => {
      const receipts: string[] = [];
      for (const [index, step] of steps.entries()) {
        receipts.push(await skillStow(r.bot, step, { ...ctx, batch: {
          taskId: ctx.taskId, index, steps, absorb: vi.fn(),
        } }).catch((err: Error) => err.message));
      }
      return receipts;
    })();
    await vi.runAllTimersAsync();
    const receipts = await pending;
    expect(activateBlock).toHaveBeenCalledTimes(1);
    expect(Date.now() - started).toBe(6_000);
    expect(receipts[0]).toContain('等待窗口物品包超时');
    expect(receipts.slice(1)).toHaveLength(4);
    expect(receipts.slice(1).every(text => text.includes('本步未再次开窗或存取'))).toBe(true);
    expect(r.bot.currentWindow).toBeNull();
    expect(r.bot.inventory.items().map(item => item.name)).toEqual(names);
    expect(r.write.mock.calls.some(([name]) => name === 'window_click')).toBe(false);
  });

  it.each(['target', 'task', 'stand', 'state', 'world'] as const)('allows a real open after %s changes', async changed => {
    vi.useFakeTimers();
    const r = rig('1.21.11');
    const first = new Vec3(-805, 105, 102);
    const target = changed === 'target' ? first.offset(1, 0, 0) : first;
    let stateId = 5;
    const blockAt = (position: Vec3) => ({ name: 'chest', stateId, position, getProperties: () => ({ type: 'single' }) });
    const activateBlock = vi.fn(async () => {});
    Object.assign(r.bot, { entity: { position: first.offset(0, 0, 1) }, blockAt, activateBlock });
    const detach = installWorldIdentity(r.bot);
    r.client.emit('login', { worldState: { name: 'minecraft:world_new' } });
    const ctx = { aborted: () => false, signal: new AbortController().signal, taskId: 1 };
    try {
      const timeout = expect(openStorageWindow(r.bot, blockAt(first) as never, ctx)).rejects.toMatchObject({ reason: 'timeout' });
      await vi.advanceTimersByTimeAsync(20_000);
      await timeout;
      await expect(openStorageWindow(r.bot, blockAt(first) as never, ctx)).rejects.toMatchObject({ reason: 'task-timeout-backoff' });
      if (changed === 'stand') r.bot.entity.position.x += 1;
      if (changed === 'state') stateId++;
      if (changed === 'world') r.client.emit('respawn', { worldState: { name: 'minecraft:overworld' } });
      activateBlock.mockImplementation(async () => {
        const window = r.open(5);
        r.full(window.id, window.slots.length, { [window.inventoryStart]: r.raw('oak_log', 8) });
      });
      const fresh = await openStorageWindow(r.bot, blockAt(target) as never, { ...ctx, taskId: changed === 'task' ? 2 : 1 });
      expect(fresh).toBe(r.bot.currentWindow);
      expect(inventoryReadConfirmed(r.bot)).toBe(true);
      expect(storageOpenBackoff(r.bot, target)).toBeUndefined();
      expect(activateBlock).toHaveBeenCalledTimes(2);
      fresh.close();
    } finally {
      detach();
    }
  });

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
    expect(noSuchItem(r.bot,'oak_log').code).toBe('inventory-read-unconfirmed');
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
    expect(await result).toMatchObject({ok:false,error:{code:'inventory-click-sync',reason:'rollback',source:'server'}});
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

describe('confirmed native storage and bounded disagreement', () => {
  function openTransfer(r: ReturnType<typeof rig>) {
    const w = r.open(7);
    const from = w.inventoryStart;
    const logs = r.raw('oak_log', 8);
    r.full(7, w.slots.length, { [from]: logs });
    const send = () => confirmContainerTransfer(r.bot, w, () => r.bot.transfer({
      window: w, itemType: r.bot.registry.itemsByName.oak_log!.id, count: 8,
      sourceStart: from, sourceEnd: from + 1, destStart: 0, destEnd: from,
    }));
    return { w, from, logs, send };
  }

  it.each(['1.21.1','1.21.11'])('retains the %s container until both sides of a native deposit settle', async version => {
    vi.useFakeTimers();
    const r = rig(version), {w, from, logs, send} = openTransfer(r);
    const op = send();
    await vi.advanceTimersByTimeAsync(0);
    expect(r.write.mock.calls.map(([, packet]) => packet.slot)).toEqual([from, 0]);
    expect(r.write.mock.calls[1]![1].stateId).toBe(-1);
    await expect(send()).rejects.toMatchObject({reason:'pending'});
    // A packet that only agrees on the destination cannot release the transfer.
    r.full(7, w.slots.length, { [from]:logs, 0:logs });
    await vi.advanceTimersByTimeAsync(95);
    expect(inventoryClickState(r.bot).phase).toBe('pending');
    r.slot(7, from);
    await op;
    expect(w.selectedItem).toBeNull();
    r.bot.closeWindow(w);
    expect(r.bot.inventory.slots[9]).toBeNull();
    expect(r.bot.inventory.selectedItem).toBeNull();
    expect(r.write.mock.calls.filter(([name])=>name==='window_click')).toHaveLength(2);
  });

  it('does not return a stale cursor or credit a refused native transfer', async () => {
    vi.useFakeTimers();
    const r=rig('1.21.11'), {w,from,logs,send}=openTransfer(r);
    const result=expect(send()).rejects.toMatchObject({reason:'rollback',source:'server'});
    await vi.advanceTimersByTimeAsync(0);
    r.full(7,w.slots.length,{[from]:logs});
    await vi.advanceTimersByTimeAsync(600);
    await result;
    expect(inventoryClickState(r.bot).phase).toBe('ready');
    expect(w.slots[0]).toBeNull();
    expect(w.slots[from]?.count).toBe(8);
    expect(r.write).toHaveBeenCalledTimes(2);
  });

  it('will not turn silence into denial or success and never replays a native transfer', async () => {
    vi.useFakeTimers();
    const r=rig('1.21.11'), {w,send}=openTransfer(r);
    const error=expect(send()).rejects.toMatchObject({reason:'quarantined'});
    await vi.advanceTimersByTimeAsync(INVENTORY_CLICK_CONFIRM_MS);
    await error;
    expect(r.write).toHaveBeenCalledTimes(2);
    expect(inventoryClickState(r.bot).phase).toBe('quarantined');
    r.full(7,w.slots.length,{0:r.raw('oak_log',8)});
    expect(inventoryClickState(r.bot).phase).toBe('ready');
    expect(r.write).toHaveBeenCalledTimes(2);
  });

  it('settles an unchanged full player denial early but never reports a drop', async () => {
    vi.useFakeTimers();
    const r=rig('1.21.11');
    const error=expect(clickInventoryConfirmed(r.bot,9,0,4)).rejects.toMatchObject({reason:'rollback',source:'server'});
    await vi.advanceTimersByTimeAsync(51);
    r.full(0,46,{9:r.raw('oak_log',8)});
    await vi.advanceTimersByTimeAsync(550);
    await error;
    expect(r.write).toHaveBeenCalledTimes(1);
    expect(r.bot.inventory.slots[9]?.count).toBe(8);
    expect(inventoryClickState(r.bot).phase).toBe('ready');
  });

  it('accepts a late correction, invalidates a conflicting timer and keeps cursor disagreement guarded', async () => {
    vi.useFakeTimers();
    const r=rig('1.21.11');
    const ok=clickInventoryConfirmed(r.bot,9,0,4);
    r.full(0,46,{9:r.raw('oak_log',8)});
    await vi.advanceTimersByTimeAsync(95);
    r.slot(0,9,r.raw('oak_log',7));
    await ok;
    const next=clickInventoryConfirmed(r.bot,9,0,4);
    r.full(0,46,{9:r.raw('oak_log',7)});
    await vi.advanceTimersByTimeAsync(120);
    r.full(0,46,{9:r.raw('oak_log',7)},r.raw('stone_pickaxe'));
    await vi.advanceTimersByTimeAsync(1400);
    expect(inventoryClickState(r.bot).phase).toBe('pending');
    r.full(0,46,{9:r.raw('oak_log',6)});
    await next;
    expect(r.write).toHaveBeenCalledTimes(2);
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

describe('explicit cursor discard recovery', () => {
  const ctx = { aborted: () => false } as SkillContext;
  const shears = { skill: 'toss', item: 'shears', count: 1, cursor: true } as const;
  const craft = { skill: 'craft', item: 'oak_planks', count: 4 } as const;
  const organize = { skill: 'organize', sort: false } as const;

  it('recovers a full player inventory on 1.21.11, then admits crafting and organization', async () => {
    vi.useFakeTimers();
    const r = rig('1.21.11');
    const fullBag = Object.fromEntries(Array.from({ length: 36 }, (_, i) =>
      [i + 9, i === 0 ? r.raw('oak_log') : r.raw('cobblestone', 64)]));
    r.full(0, 46, fullBag, r.raw('shears'));
    expect(r.bot.inventory.items()).toHaveLength(36);
    expect(parseSteps([shears])).toMatchObject({ steps: [shears] });
    expect(precheckStep(r.bot, shears, {} as never)).toBeNull();
    await expect(skillCraft(r.bot, craft, ctx)).rejects.toThrow('背包没有位置归还');
    await expect(skillOrganize(r.bot, organize, ctx)).rejects.toThrow('光标');
    expect(r.write).not.toHaveBeenCalled();

    const task = skillToss(r.bot, shears, ctx);
    const confirmed = expect(task).resolves.toContain('光标已空');
    expect(r.write.mock.calls).toEqual([['window_click', expect.objectContaining({
      slot: -999, mode: 0, mouseButton: 0, changedSlots: [],
    })]]);
    expect(inventoryClickState(r.bot).phase).toBe('pending');
    // The pinned native implementation predicts null immediately, but the tool waits for the server.
    expect(r.bot.inventory.selectedItem).toBeNull();
    r.full(0, 46, fullBag);
    await confirmed;
    expect(r.bot.inventory.items()).toHaveLength(36);
    expect(inventoryClickState(r.bot).phase).toBe('ready');
    r.slot(0, 10, r.raw('shears'));
    await expect(skillToss(r.bot, shears, ctx)).rejects.toThrow('未操作背包槽');
    expect(r.write).toHaveBeenCalledTimes(1);
    expect(r.bot.inventory.slots[10]?.name).toBe('shears');
    r.slot(0, 10, fullBag[10]);

    // Inject the server result at the craft boundary. Confirm that the skill
    // gets past admission and verifies the resulting item from authoritative slots.
    mf('mineflayer/lib/plugins/craft.js')(r.bot);
    r.bot.craft = vi.fn(async () => r.full(0, 46, { ...fullBag, 9: r.raw('oak_planks', 4) }));
    const made = expect(skillCraft(r.bot, craft, ctx)).resolves.toContain('橡木木板×4');
    await vi.runAllTimersAsync();
    await made;
    expect(r.bot.craft).toHaveBeenCalledOnce();
    await expect(skillOrganize(r.bot, organize, ctx)).resolves.toContain('整理完成');
  });

  it('rejects unmatched cursor, optional variant misses and targeted delivery without a click', async () => {
    const r = rig('1.21.11');
    r.full(0, 46, { 9: r.raw('shears') }, r.raw('shears'));
    const mismatch = await skillToss(r.bot, { skill: 'toss', item: 'dirt', count: 1 }, ctx)
      .catch((error: Error) => error.message);
    expect(mismatch).toContain('光标仍持有 shears×1');
    expect(mismatch).toContain(JSON.stringify(shears));
    await expect(skillToss(r.bot, { ...shears, pick: 'alternate' }, ctx)).rejects.toThrow('未命中光标');
    await expect(skillToss(r.bot, { ...shears, target: 'friend' }, ctx)).rejects.toThrow('定向抛物或交付');
    await expect(skillToss(r.bot, { ...shears, count: 2 }, ctx)).rejects.toThrow('没有指定数量');
    expect(r.write).not.toHaveBeenCalled();
    expect(r.bot.inventory.slots[9]?.name).toBe('shears');
  });

  it('matches a qualified cursor ID, drops one of a stack and stops after a server mismatch', async () => {
    vi.useFakeTimers();
    const r = rig('1.21.11');
    r.full(0, 46, {}, r.raw('dirt', 5));
    const task = skillToss(r.bot, { skill: 'toss', item: 'minecraft:dirt', count: 2 }, ctx);
    const rejected = expect(task).rejects.toMatchObject({ reason: 'rollback' });
    expect(r.write.mock.calls).toEqual([['window_click', expect.objectContaining({
      slot: -999, mode: 0, mouseButton: 1, changedSlots: [], cursorItem: expect.objectContaining({ itemCount: 4 }),
    })]]);
    r.full(0, 46, {}, r.raw('dirt', 5));
    await vi.advanceTimersByTimeAsync(INVENTORY_CLICK_CONFIRM_MS);
    await rejected;
    expect(r.write).toHaveBeenCalledOnce();
    expect(r.bot.inventory.selectedItem?.count).toBe(5);
    expect(inventoryClickState(r.bot).phase).toBe('ready');
  });

  it('will not discard a cursor prediction that differs from the last server frame', async () => {
    const r = rig('1.21.11');
    r.full(0, 46, {}, r.raw('shears'));
    r.bot.inventory.selectedItem!.count = 2;
    await expect(skillToss(r.bot, shears, ctx)).rejects.toThrow('服务端光标物品未确认或已变化');
    expect(r.write).not.toHaveBeenCalled();
  });

  it('does not report a discard when the server empties the cursor into a slot', async () => {
    vi.useFakeTimers();
    const r = rig('1.21.11');
    r.full(0, 46, {}, r.raw('shears'));
    const task = skillToss(r.bot, shears, ctx);
    const rejected = expect(task).rejects.toMatchObject({ reason: 'rollback' });
    r.full(0, 46, { 9: r.raw('shears') });
    await vi.advanceTimersByTimeAsync(INVENTORY_CLICK_CONFIRM_MS);
    await rejected;
    expect(r.write).toHaveBeenCalledOnce();
    expect(r.bot.inventory.slots[9]?.name).toBe('shears');
    expect(r.bot.inventory.selectedItem).toBeNull();
  });

  it('warns about a full bag and cursor even without any known storage', () => {
    const s = {
      invSynced: true, inventory: Array.from({ length: 36 }, () => ({ name: 'cobblestone', count: 64 })),
      cursorItem: { name: 'shears', count: 1 },
    } as ReturnType<typeof snapshotFromBot>;
    const note = renderStorageReadout(s!, []);
    expect(note).toContain('[收纳事务]');
    expect(note).toContain(JSON.stringify(shears));
    expect(note).not.toContain('可制作新箱');
  });

  it('surfaces a field cache when a synced bag is near full and no storage is known', () => {
    const s = {
      invSynced: true, inventory: Array.from({ length: 34 }, () => ({ name: 'cobbled_deepslate', count: 64 })),
    } as ReturnType<typeof snapshotFromBot>;
    expect(renderStorageReadout(s!, [])).toContain('随身只余 2 格');
    expect(renderStorageReadout(s!, [])).toContain('返程顺路的位置设周转箱');
    expect(renderStorageReadout({ ...s!, inventory: s!.inventory.slice(0, 33) }, [])).toBeNull();
  });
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

it('reconciles a post-close player window_items snapshot instead of permanently quarantining after a locally closed container click', async () => {
  vi.useFakeTimers();
  const r = rig('1.21.11');
  const w = r.open(5);
  r.full(5, w.slots.length, { [w.inventoryStart]: r.raw('oak_log', 4) });
  // Dispatch a click on crafting/container window 5
  const op = clickInventoryConfirmed(r.bot, w.inventoryStart, 0, 0, w);
  const settled = op.then(() => ({ ok: true as const }), (error) => ({ ok: false as const, error }));
  await Promise.resolve();
  expect(inventoryClickState(r.bot).phase).toBe('pending');
  expect(r.write.mock.calls.filter(([name]) => name === 'window_click')).toHaveLength(1);

  // Local caller closes window 5 before server replies to window 5 (the 19ms live race)
  r.bot.closeWindow(w);
  expect(r.bot.currentWindow).toBeNull();
  // Server returns authoritative player inventory (window 0) after the close
  r.full(0, 46, { 9: r.raw('oak_log', 4), 36: r.raw('cooked_beef', 10) });

  const outcome = await settled;
  expect(outcome).toMatchObject({ ok: false, error: { code: 'inventory-click-sync', reason: 'rollback', source: 'server' } });
  expect(inventoryClickState(r.bot).phase).toBe('ready');
  expect(r.bot.inventory.slots[36]?.name).toBe('cooked_beef');

  // Subsequent click on player inventory proceeds cleanly without permanent deadlock
  await vi.advanceTimersByTimeAsync(INVENTORY_CLICK_CONFIRM_MS + 500);
  expect(inventoryClickState(r.bot).phase).toBe('ready');
  const next = clickInventoryConfirmed(r.bot, 36, 0, 0);
  await Promise.resolve();
  r.full(0, 46, { 9: r.raw('oak_log', 4) }, r.raw('cooked_beef', 10));
  await next;
  expect(inventoryClickState(r.bot).phase).toBe('ready');
});

it('keeps a player snapshot that overtakes local close without authorizing another active container click', async () => {
  vi.useFakeTimers();
  const r = rig('1.21.11');
  const w = r.open(5);
  r.full(5, w.slots.length, { [w.inventoryStart]: r.raw('oak_log', 4) });
  const op = clickInventoryConfirmed(r.bot, w.inventoryStart, 0, 0, w);
  const result = expect(op).rejects.toMatchObject({ reason: 'rollback' });
  await Promise.resolve();
  r.full(0, 46, { 36: r.raw('cooked_beef', 10) });
  expect(inventoryClickState(r.bot).phase).toBe('pending');
  await expect(clickInventoryConfirmed(r.bot, w.inventoryStart, 0, 0, w)).rejects.toMatchObject({ reason: 'pending' });
  r.bot.closeWindow(w);
  await vi.advanceTimersByTimeAsync(INVENTORY_CLICK_CONFIRM_MS);
  await result;
  expect(inventoryClickState(r.bot).phase).toBe('ready');
  expect(r.bot.inventory.slots[36]?.name).toBe('cooked_beef');
  expect(r.write.mock.calls.filter(([name]) => name === 'window_click')).toHaveLength(1);
});

it('defers closeStrayWindow while a container click is pending and closes once settled', async () => {
  vi.useFakeTimers();
  const r = rig('1.21.11');
  const w = r.open(5);
  r.full(5, w.slots.length, { [w.inventoryStart]: r.raw('oak_log', 4) });
  class TestWorld extends MinecraftWorld {
    attachBot(bot: Bot) { Reflect.set(this, 'bridge', { bot, connected: true, stop: async () => {} }); }
    drainStray() { this.closeStrayWindow(); }
  }
  const world = new TestWorld({ cfg: structuredClone(MINECRAFT_DEFAULTS), dataDir: null });
  world.attachBot(r.bot);
  try {
    const op = clickInventoryConfirmed(r.bot, w.inventoryStart, 0, 0, w);
    await Promise.resolve();
    expect(inventoryClickState(r.bot).phase).toBe('pending');
    // Queue drains mid-click: closeStrayWindow must defer instead of killing window 5 early
    world.drainStray();
    expect(r.bot.currentWindow).toBe(w);

    // Server replies to window 5 -> click confirms cleanly!
    r.full(5, w.slots.length, {}, r.raw('oak_log', 4));
    await op;
    expect(inventoryClickState(r.bot).phase).toBe('ready');

    // Deferred stray-window timer fires after click settles and closes the stray window
    await vi.advanceTimersByTimeAsync(300);
    expect(r.bot.currentWindow).toBeNull();
  } finally {
    await world.stop();
  }
});

describe('a local destination veto immediately after a confirmed pickup',()=>{
  async function picked(version='1.21.1'){
    const r=rig(version);
    r.full(0,46,{22:r.raw('oak_log',8),10:r.raw('dirt',5)});
    const first=clickInventoryConfirmed(r.bot,22,0,0,r.bot.inventory);
    r.full(0,46,{10:r.raw('dirt',5)},r.raw('oak_log',8));
    await first;
    expect(r.bot.inventory.selectedItem?.count).toBe(8);
    return r;
  }
  const veto=()=>{throw new Error('destination changed locally')};
  it.each(['1.20.6','1.21.1','1.21.11'])('restores only the locally predicted click on %s, without waiting for another frame',async version=>{
    const r=await picked(version);
    await expect(clickInventoryConfirmed(r.bot,10,0,0,r.bot.inventory,veto)).rejects.toThrow('destination changed');
    expect(r.write.mock.calls.map(([,p])=>p.slot)).toEqual([22]);
    expect(inventoryClickState(r.bot).phase).toBe('ready');
    expect(r.bot.inventory.selectedItem).toMatchObject({name:'oak_log',count:8});
    expect(r.bot.inventory.slots[10]).toMatchObject({name:'dirt',count:5});
    expect(r.bot.inventory.slots[22]).toBeNull();
    const cleanup=clickInventoryConfirmed(r.bot,22,0,0,r.bot.inventory);
    expect(inventoryClickState(r.bot).phase).toBe('pending');
    r.full(0,46,{22:r.raw('oak_log',8),10:r.raw('dirt',5)});
    await cleanup;
    expect(r.bot.inventory.selectedItem).toBeNull();
    expect(r.write.mock.calls.map(([,p])=>p.slot)).toEqual([22,22]);
  });

  it('does not trust an older pickup when the server or the client view has since changed',async()=>{
    for(const change of ['slot','local','packetDuringVeto','window'] as const){
      const r=await picked();
      if(change==='slot')r.slot(0,11,r.raw('stone',2));
      if(change==='local')r.bot.inventory.slots[10]!.count=4;
      if(change==='window')r.open();
      const op=clickInventoryConfirmed(r.bot,10,0,0,undefined,()=>{
        if(change==='packetDuringVeto')r.slot(0,10,r.raw('dirt',7));
        veto();
      });
      await expect(op).rejects.toThrow();
      expect(r.write.mock.calls.filter(([k])=>k==='window_click')).toHaveLength(1);
      expect(inventoryClickState(r.bot).phase).toBe('quarantined');
      if(change!=='window'){
        r.full(0,46,{10:r.raw('dirt',6)},r.raw('oak_log',8));
        expect(inventoryClickState(r.bot).phase).toBe('ready');
        expect(r.bot.inventory.slots[10]?.count).toBe(6);
      }
    }
  });

  it.each(['changed-at-ack','veto-on-prediction'])('stops sorting and returns only its confirmed cursor on %s',async mode=>{
    const r=rig('1.21.1'), w=r.bot.inventory;
    r.full(0,46,{22:r.raw('oak_log',8)});
    const accept=(w as any).acceptClick.bind(w);
    (w as any).acceptClick=(click:any,...args:any[])=>{
      const touched=accept(click,...args);
      // Reproduce a destination prediction that differs from the approved move.
      if(mode==='veto-on-prediction'&&click.slot===9&&w.slots[9])w.slots[9]!.count=1;
      return touched;
    };
    const remaining:Record<number,unknown>=mode==='changed-at-ack'?{9:r.raw('dirt',2)}:{};
    let writes=0;
    r.write.mockImplementation((name,pkt)=>{
      if(name!=='window_click')return;
      writes++;
      if(pkt.slot!==22||writes>2)throw Error('unapproved destination or replay');
      const pickup=writes===1;
      queueMicrotask(()=>pickup?r.full(0,46,remaining,r.raw('oak_log',8)):r.full(0,46,{...remaining,22:r.raw('oak_log',8)}));
    });
    await expect(skillOrganize(r.bot,{skill:'organize',sort:true},{aborted:()=>false} as SkillContext))
      .rejects.toThrow(mode==='changed-at-ack'?'取起后目标槽已变化':'整理期间目标槽或材料光标变化');
    expect(r.write.mock.calls.filter(([k])=>k==='window_click').map(([,p])=>p.slot)).toEqual([22,22]);
    expect(w.selectedItem).toBeNull();
    expect(w.slots[22]).toMatchObject({name:'oak_log',count:8});
    if(mode==='changed-at-ack')expect(w.slots[9]).toMatchObject({name:'dirt',count:2});
    else expect(w.slots[9]).toBeNull();
    expect(inventoryClickState(r.bot).phase).toBe('ready');
    expect(inventoryReadConfirmed(r.bot)).toBe(true);
  });

  it('never treats an actually sent destination click as a local veto',async()=>{
    vi.useFakeTimers();
    const r=await picked();
    const op=clickInventoryConfirmed(r.bot,10,0,0,r.bot.inventory,()=>{});
    const rejected=expect(op).rejects.toMatchObject({reason:'quarantined'});
    await vi.advanceTimersByTimeAsync(INVENTORY_CLICK_CONFIRM_MS+1);
    await rejected;
    expect(inventoryClickState(r.bot).phase).toBe('quarantined');
    expect(r.write.mock.calls.map(([,p])=>p.slot)).toEqual([22,10]);
    r.full(0,46,{10:r.raw('oak_log',8)},r.raw('dirt',5));
    expect(inventoryClickState(r.bot).phase).toBe('ready');
    expect(r.bot.inventory.selectedItem?.name).toBe('dirt');
  });
  it('a delayed native write needs a fresh snapshot even if it eventually fails locally',async()=>{
    vi.useFakeTimers();
    const r=await picked();
    r.bot.lastDigTime=Date.now();
    const op=clickInventoryConfirmed(r.bot,36,0,0,r.bot.inventory,veto);
    const rejected=expect(op).rejects.toThrow('destination changed');
    await vi.advanceTimersByTimeAsync(2500);
    await rejected;
    expect(inventoryClickState(r.bot).phase).toBe('quarantined');
    expect(r.write.mock.calls.map(([,p])=>p.slot)).toEqual([22]);
    r.full(0,46,{10:r.raw('dirt',5)},r.raw('oak_log',8));
    expect(inventoryClickState(r.bot).phase).toBe('ready');
  });
});

// Component variants share the same vanilla item type. Mineflayer's internal
// return-to-source loop cannot distinguish these stacks; cap the fake transport
// independently so a regression cannot take down the test runner itself.
import { withdrawStack } from '../core/container-withdraw.ts';
describe('component-aware withdrawals from real protocol windows',()=>{
  function mixed(version:string){
    vi.useFakeTimers();
    const r=rig(version),w=r.open(12);
    const named=(title:string)=>({...r.raw('cod',1),addedComponentCount:1,removedComponentCount:0,removeComponents:[],
      components:[{type:'custom_name',data:{type:'compound',value:{text:{type:'string',value:title}}}}]});
    const source=named('A'),other=named('B'),held=named('C');
    const inv=w.inventoryStart;
    r.full(w.id,w.slots.length,{15:source,16:other,[inv]:held});
    const ctx={aborted:()=>false} as SkillContext;
    let writes=0;
    r.write.mockImplementation((name:string)=>{
      if(name==='window_click'&&++writes>=12)throw Error('test safety stop');
    });
    return {...r,w,source,other,held,inv,ctx,clicks:()=>r.write.mock.calls.filter(([n])=>n==='window_click').map(([,p])=>p.slot)};
  }
  it.each(['1.21.1','1.21.11'])('protects the standalone native transfer path (%s)',async version=>{
    const r=mixed(version),{w,inv,source,held,other}=r;
    const op=confirmContainerTransfer(r.bot,w,()=>w.withdraw(r.bot.registry.itemsByName.cod!.id,null,1));
    await vi.advanceTimersByTimeAsync(0);
    expect(r.clicks()).toEqual([15,inv+1]);
    r.full(12,w.slots.length,{16:other,[inv]:held,[inv+1]:source});
    await op;
    expect(inventoryClickState(r.bot).phase).toBe('ready');
    expect(w.selectedItem).toBeNull();
  });

  it('interrupts a repeating native prediction synchronously even if timers never run', async()=>{
    const r=mixed('1.21.1'),{w,inv,source,held,other}=r;
    let exited=false;
    const op=confirmContainerTransfer(r.bot,w,async()=>{
      try{
        for(let i=0;i<18;i++){
          const odd=i%2;
          r.client.write('window_click',{windowId:12,stateId:2,mode:0,mouseButton:0,
            slot:16,cursorItem:odd?source:other,changedSlots:[{location:16,item:odd?other:source}]});
        }
      }finally{exited=true}
    });
    const checked=expect(op).rejects.toThrow('停止点击');
    await vi.advanceTimersByTimeAsync(0);
    expect(r.clicks()).toEqual([16,16,16,16]);expect(exited).toBe(true);
    r.full(12,w.slots.length,{16:other,[inv]:held},source);
    await vi.advanceTimersByTimeAsync(INVENTORY_CLICK_CONFIRM_MS+100);
    await checked;
    expect(r.clicks()).toHaveLength(4);
  });

  it('revalidates stack identity and capacity before picking up an item',async()=>{
    const r=mixed('1.21.1'),{w,source,other,held,inv}=r;
    const original=w.slots[15]!;
    r.full(12,w.slots.length,{15:other,[inv]:held});
    await expect(withdrawStack(r.bot,w as never,original,1,r.ctx)).rejects.toThrow('源槽');
    const filled=Object.fromEntries(Array.from({length:w.inventoryEnd-inv},(_,k)=>[k+inv,held]));
    r.full(12,w.slots.length,{15:source,...filled});
    await expect(withdrawStack(r.bot,w as never,w.slots[15]!,1,r.ctx)).rejects.toThrow('capacity');
    expect(r.clicks()).toEqual([]);
  });
  it.each(['1.21.1','1.21.11'])('preserves all three different custom stacks without a click loop (%s)',async version=>{
    const r=mixed(version),{w,inv,source,held,other}=r;
    const op=withdrawStack(r.bot,w as never,w.slots[15]!,1,r.ctx);
    const checked=expect(op).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(0);
    expect(r.clicks()).toEqual([15]);
    r.full(12,w.slots.length,{16:other,[inv]:held},source);
    await vi.advanceTimersByTimeAsync(0);
    expect(r.clicks()).toEqual([15,inv+1]);
    r.full(12,w.slots.length,{16:other,[inv]:held,[inv+1]:source});
    await checked;
    expect(inventoryClickState(r.bot).phase).toBe('ready');
    expect(w.selectedItem).toBeNull();
    expect(w.slots[16]?.count).toBe(1);
    expect(w.slots[inv]?.count).toBe(1);
    expect(w.slots[inv+1]?.count).toBe(1);
  });
});
