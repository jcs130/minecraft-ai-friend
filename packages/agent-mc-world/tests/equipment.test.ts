import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { clearOffHandConfirmed, equipHandConfirmed, equipSlotConfirmed, unequipSlotConfirmed } from '../core/equipment.ts';
import { skillEquip } from '../core/skills-craft.ts';
import { playerCommandTool } from '../core/player-command.ts';
import { actionFeedback } from '../core/action-feedback.ts';
import { CommandInventoryArrival, inventoryDebitMatcher } from '../core/command-inventory-arrival.ts';
import { takeWornItem, wornItemNamed } from '../src/equipment-access.ts';
import { invItemNamed } from '../core/inventory.ts';
import { precheckStep } from '../core/precheck.ts';
import { skillAnvil } from '../core/skills-interact.ts';
import { installInventoryClickSync, INVENTORY_CLICK_CONFIRM_MS } from '../core/inventory-click-sync.ts';

const require = createRequire(import.meta.url);

function transferListenerCounts(bot: Bot): number[] {
  return [
    bot.inventory.listenerCount('updateSlot'),
    ...(['end', 'death', 'respawn', 'windowOpen', 'windowClose'] as const).map(event => bot.listenerCount(event)),
  ];
}

it.each([[169, 177], [177, 169]])('lets dependent equip run only after inventory (%i ms) and receipt (%i ms)', async (bagMs, replyMs) => {
  vi.useFakeTimers();
  const rig = equipmentServer({ version: '1.21.1' });
  const originalListeners = transferListenerCounts(rig.bot);
  const lane = new CommandInventoryArrival();
  const send = vi.fn(() => {
    setTimeout(() => rig.seed(25, 'iron_helmet'), bagMs);
    setTimeout(() => lane.observe(rig.bot, 2, 'TRANSFER 92 iron_helmet 1'), replyMs);
  });
  // Without a transfer barrier the original next step fails against this exact pre-update bag.
  await expect(skillEquip(rig.bot, { skill: 'equip', item: 'iron_helmet' })).rejects.toThrow('包里没有');
  const transfer = lane.send(rig.bot, line => line === 'TRANSFER 92 iron_helmet 1'
    ? { item: 'iron_helmet', moved: 1 } : null, 1, send);
  const equipped = transfer.then(() => skillEquip(rig.bot, { skill: 'equip', item: 'iron_helmet' }));
  await vi.advanceTimersByTimeAsync(175);
  expect(rig.server.slots[5]).toBeNull();
  await vi.runAllTimersAsync();
  await equipped;
  expect(rig.server.slots[5]?.name).toBe('iron_helmet');
  expect(send).toHaveBeenCalledTimes(1);
  expect(transferListenerCounts(rig.bot)).toEqual(originalListeners);
});

it('ignores stale, wrong-body and unmatched replies and frees listeners on timeout and cancellation', async () => {
  vi.useFakeTimers();
  const rig = equipmentServer({ version: '1.21.1' });
  rig.seed(25, 'iron_helmet');
  const lane = new CommandInventoryArrival();
  const match = (line: string) => line === 'mine' ? { item: 'iron_helmet', moved: 1 } : null;
  const send = vi.fn();
  const listeners = transferListenerCounts(rig.bot);
  const first = lane.send(rig.bot, match, 4, send);
  const failed = expect(first).rejects.toThrow('未在期限内收到匹配');
  lane.observe(rig.bot, 4, 'mine');
  lane.observe({} as Bot, 6, 'mine');
  lane.observe(rig.bot, 7, 'other');
  await vi.advanceTimersByTimeAsync(3_000);
  await failed;
  expect(transferListenerCounts(rig.bot)).toEqual(listeners);
  const controller = new AbortController();
  const cancelled = lane.send(rig.bot, match, 7, send, controller.signal);
  lane.observe(rig.bot, 8, 'mine'); // A pre-existing helmet cannot satisfy a fresh increment.
  controller.abort();
  await expect(cancelled).rejects.toThrow('aborted');
  expect(transferListenerCounts(rig.bot)).toEqual(listeners);
  expect(send).toHaveBeenCalledTimes(2);
});

it('does not treat a late unnumbered reply as a second inventory gain', async () => {
  vi.useFakeTimers();
  const rig = equipmentServer({ version: '1.21.1' });
  const lane = new CommandInventoryArrival();
  const match = () => ({ item: 'iron_helmet', moved: 1 });
  const send = vi.fn();
  const first = lane.send(rig.bot, match, 10, send);
  rig.seed(25, 'iron_helmet');
  const timedOut = expect(first).rejects.toThrow('未在期限内收到匹配');
  await vi.advanceTimersByTimeAsync(3_000);
  await timedOut;
  expect(send).toHaveBeenCalledTimes(1);
  // A separate caller requests the same slot after the first item has already arrived.
  const second = lane.send(rig.bot, match, 10, send);
  lane.observe(rig.bot, 11, 'unattributed late reply');
  const noSecondGain = expect(second).rejects.toThrow('库存增量尚未核实');
  await vi.advanceTimersByTimeAsync(3_000);
  await noSecondGain;
  expect(send).toHaveBeenCalledTimes(2);
});
const dependency = (name: string) => require(require.resolve(name, { paths: [require.resolve('mineflayer')] }));

function equipmentServer(options: { denySwap?: boolean; denyPickup?: boolean; denyHandSwap?: boolean; denyAnyHandSwap?: boolean; silent?: boolean; version?: string } = {}) {
  const registry = require('minecraft-data')(options.version ?? '1.20.6');
  const Item = dependency('prismarine-item')(registry);
  const windows = dependency('prismarine-windows')(registry.version.minecraftVersion);
  const inventory = windows.createWindow(0, 'minecraft:inventory', 'Inventory');
  const server = windows.createWindow(0, 'minecraft:inventory', 'Inventory');
  const client = new EventEmitter() as EventEmitter & { write(name: string, packet: Record<string, any>): void };
  const bot = Object.assign(new EventEmitter(), {
    registry, inventory, currentWindow: null, _client: client, entity: { position: new Vec3(.5, 64, .5) },
    supportFeature: (feature: string) => registry.supportFeature(feature),
    quickBarSlot: 8,
    getEquipmentDestSlot: (dest: string) => dest === 'hand' ? 36 + bot.quickBarSlot
      : ({ head: 5, torso: 6, legs: 7, feet: 8, 'off-hand': 45 })[dest],
    setQuickBarSlot: (index: number) => { bot.quickBarSlot = index; },
    equip: async () => { throw new Error('Modern equipment must use confirmed clicks'); },
    unequip: async () => { throw new Error('Modern equipment must use confirmed clicks'); },
    clickWindow: async () => {},
  }) as unknown as Bot;
  let stateId = 40;
  const sent: number[] = [];
  const cursorHistory: (string | null)[] = [];
  Object.defineProperty(bot, 'heldItem', { get: () => inventory.slots[36 + bot.quickBarSlot] });
  const full = () => client.emit('window_items', { windowId: 0, stateId: ++stateId,
    items: server.slots.map((item: unknown) => Item.toNotch(item)), carriedItem: Item.toNotch(server.selectedItem) });
  client.on('window_items', packet => {
    packet.items.forEach((raw: unknown, slot: number) => inventory.updateSlot(slot, Item.fromNotch(raw)));
  });
  client.write = (name, packet) => {
    if (name !== 'window_click') return;
    sent.push(packet.slot);
    const denied = (packet.slot === 45 && options.denyPickup)
      || (options.denySwap && server.slots[45] && ((packet.slot === 45 && server.selectedItem)
        || (packet.mode === 2 && (packet.slot === 45 || packet.mouseButton === 40))))
      || (options.denyAnyHandSwap && packet.mode === 2 && packet.mouseButton >= 0 && packet.mouseButton < 9)
      || (options.denyHandSwap && ((packet.mode === 2 && packet.mouseButton === 8)
        || (packet.mode === 0 && packet.slot === 44)));
    if (!denied) {
      if (packet.mode === 2 && packet.mouseButton === 40) {
        const source = server.slots[packet.slot], offhand = server.slots[45];
        server.updateSlot(packet.slot, offhand); server.updateSlot(45, source);
      } else server.acceptClick({ slot: packet.slot, mouseButton: packet.mouseButton, mode: packet.mode,
        item: server.slots[packet.slot] });
    }
    cursorHistory.push(server.selectedItem?.name ?? null);
    if (!options.silent) setTimeout(full, 166);
  };
  bot.clickWindow = async (slot, mouseButton, mode) => {
    const before = inventory.slots.map((item: unknown) => Item.toNotch(item));
    const nativeChanged = inventory.acceptClick({ slot, mouseButton, mode, item: inventory.slots[slot] });
    const changed = nativeChanged ?? inventory.slots.flatMap((item: unknown, index: number) =>
      JSON.stringify(Item.toNotch(item)) === JSON.stringify(before[index]) ? [] : [index]);
    client.write('window_click', { windowId: 0, stateId, slot, mouseButton, mode,
      changedSlots: changed.map((location: number) => ({ location, item: Item.toNotch(inventory.slots[location]) })),
      cursorItem: Item.toNotch(inventory.selectedItem) });
  };
  const seed = (slot: number, name: string, count = 1) => {
    inventory.updateSlot(slot, new Item(registry.itemsByName[name].id, count));
    server.updateSlot(slot, new Item(registry.itemsByName[name].id, count));
  };
  installInventoryClickSync(bot);
  return { bot, inventory, server, seed, sent, cursorHistory };
}

afterEach(() => vi.useRealTimers());

describe('explicit access to worn equipment', () => {
  it.each([['iron_helmet', 5], ['shield', 45]] as const)('equips the qualified transfer ID for %s once and recognizes the equipped slot', async (name, slot) => {
    vi.useFakeTimers();
    const rig = equipmentServer({ version: '1.21.1' });
    rig.seed(25, name);
    const call = { skill: 'equip', item: `minecraft:${name}` } as const;
    expect(precheckStep(rig.bot, call, {} as never)).toBeNull();
    const work = skillEquip(rig.bot, call);
    await vi.runAllTimersAsync();
    await work;
    expect(rig.server.slots[slot]?.name).toBe(name);
    if (slot === 5) expect(wornItemNamed(rig.bot, call.item)).toMatchObject({ destination: 'head', slot });
    const clicks = [...rig.sent];
    expect(clicks.length).toBeGreaterThan(0);
    expect(await skillEquip(rig.bot, call)).toContain('本来就');
    expect(rig.sent).toEqual(clicks);
  });

  it('keeps qualified selectors exact, including for a custom namespace or a misleading display name', () => {
    const rig = equipmentServer({ version: '1.21.1' });
    const named = { name: 'paper', customName: 'minecraft:iron_helmet' };
    const custom = { name: 'mod:iron_helmet', customName: 'Ceremonial helmet' };
    const items = [named, custom, { name: 'golden_helmet', customName: 'mod:missing' }];
    vi.spyOn(rig.bot.inventory, 'items').mockReturnValue(items as never);
    expect(invItemNamed(rig.bot, 'minecraft:iron_helmet')).toBeUndefined();
    expect(invItemNamed(rig.bot, 'minecraft:helmet')).toBeUndefined();
    expect(invItemNamed(rig.bot, 'mod:missing')).toBeUndefined();
    expect(invItemNamed(rig.bot, 'mod:iron_helmet')).toBe(custom);
    expect(invItemNamed(rig.bot, 'Ceremonial helmet')).toBe(custom);
    expect(invItemNamed(rig.bot, 'minecraft:paper', 'not its label')).toBeUndefined();
  });

  it.each(['1.21.1', '1.20.6'])('moves worn armor to the hand with native %s ACKs and leaves other armor alone', async version => {
    vi.useFakeTimers();
    const rig = equipmentServer({ version });
    rig.seed(5, 'iron_helmet'); rig.seed(7, 'iron_leggings'); rig.seed(44, 'iron_sword');
    expect(invItemNamed(rig.bot, 'iron_helmet')).toBeUndefined();
    expect(wornItemNamed(rig.bot, 'iron_helmet')).toMatchObject({ slot: 5, destination: 'head' });
    const work = skillEquip(rig.bot, { skill: 'equip', item: 'iron_helmet', hand: 'main' });
    await vi.runAllTimersAsync();
    expect(await work).toContain('手里拿起');
    expect(rig.server.slots[5]).toBeNull();
    expect(rig.server.slots[36 + rig.bot.quickBarSlot].name).toBe('iron_helmet');
    expect(rig.bot.heldItem?.name).toBe('iron_helmet');
    expect(rig.server.slots[7].name).toBe('iron_leggings');
    expect(rig.server.items().find((i: any) => i.name === 'iron_sword')).toBeTruthy();
    expect(rig.server.selectedItem).toBeNull();
    expect(rig.sent).not.toContain(-999);
  });

  it('keeps implicit armor equip unchanged and diagnoses anvil inventory before opening it', async () => {
    const rig = equipmentServer({ version: '1.21.1' });
    rig.seed(5, 'iron_helmet');
    expect(await skillEquip(rig.bot, { skill: 'equip', item: 'iron_helmet' })).toContain('本来就');
    await expect(skillAnvil(rig.bot, { skill: 'anvil', op: 'repair', item: 'iron_helmet', with: 'iron_ingot', at: [0, 64, 0] },
      { aborted: () => false } as never)).rejects.toThrow('穿在身上');
    expect(rig.sent).toEqual([]);
    expect(rig.server.slots[5].name).toBe('iron_helmet');
  });

  it.each(['full', 'cursor', 'window'] as const)('refuses %s without taking off or dropping equipment', async obstruction => {
    const rig = equipmentServer({ version: '1.21.1' }); rig.seed(5, 'iron_helmet');
    if (obstruction === 'full') for (let slot = 9; slot < 45; slot++) rig.seed(slot, 'cobblestone', 64);
    if (obstruction === 'cursor') { rig.seed(10, 'stone'); rig.inventory.selectedItem = rig.inventory.slots[10]; }
    if (obstruction === 'window') rig.bot.currentWindow = {} as never;
    expect(await takeWornItem(rig.bot, 'iron_helmet')).toMatchObject({ status: 'blocked', goal_completed: false });
    expect(rig.sent).toEqual([]);
    expect(rig.server.slots[5].name).toBe('iron_helmet');
  });

  it('checks selectors and cancellation before any body command', async () => {
    const rig = equipmentServer({ version: '1.21.1' }); rig.seed(5, 'iron_helmet');
    expect(wornItemNamed(rig.bot, 'diamond_helmet')).toBeNull();
    expect(await takeWornItem(rig.bot, 'diamond_helmet')).toMatchObject({ status: 'not-worn' });
    await expect(takeWornItem(rig.bot, 'iron_helmet', undefined, () => { throw Error('cancelled'); }))
      .rejects.toThrow('cancelled');
    expect(rig.sent).toEqual([]);
  });

  it('keeps missing server confirmation unknown and does not retry or continue to a hand swap', async () => {
    vi.useFakeTimers();
    const rig = equipmentServer({ version: '1.21.1', silent: true }); rig.seed(5, 'iron_helmet');
    const work = takeWornItem(rig.bot, 'iron_helmet');
    await vi.runAllTimersAsync();
    expect(await work).toMatchObject({ status: 'unknown', goal_completed: false });
    expect(rig.sent).toEqual([5]);
    expect(rig.sent).not.toContain(-999);
  });
});

describe('equipment server confirmation', () => {
  it.each(['1.21.1', '1.20.6'])('stops cancelled %s hand selection after the original cursor ACK without dispatching a new swap', async version => {
    vi.useFakeTimers();
    const rig = equipmentServer({ version });
    rig.seed(10, 'iron_sword'); rig.seed(12, 'cobblestone', 4);
    rig.inventory.selectedItem = rig.inventory.slots[12]; rig.inventory.updateSlot(12, null);
    rig.server.selectedItem = rig.server.slots[12]; rig.server.updateSlot(12, null);
    let active = true;
    const operation = equipHandConfirmed(rig.bot, rig.inventory.slots[10], () => {
      if (!active) throw Error('Original task cancelled');
    });
    const stopped = expect(operation).rejects.toThrow('Original task cancelled');
    await vi.advanceTimersByTimeAsync(50);
    expect(rig.sent).toEqual([9]); // the already-dispatched cursor return still awaits its ACK
    active = false;
    await vi.runAllTimersAsync(); await stopped;
    expect(rig.sent).toEqual([9]); // late ACK must not authorize the cancelled task's next click
    expect(rig.server.slots[10].name).toBe('iron_sword');
    expect(rig.server.slots[44]).toBeNull();
    expect(rig.server.selectedItem).toBeNull();
    const next = equipHandConfirmed(rig.bot, rig.inventory.slots[10]);
    await vi.runAllTimersAsync(); await next;
    expect(rig.sent).toEqual([9, 10]); // a new explicit operation can use the confirmed inventory
    expect(rig.server.slots[44].name).toBe('iron_sword');
  });

  it('does not select a hotbar weapon after cancellation during cursor recovery', async () => {
    vi.useFakeTimers();
    const rig = equipmentServer({ version: '1.21.1' });
    rig.seed(36, 'iron_sword'); rig.seed(12, 'cobblestone', 4);
    rig.inventory.selectedItem = rig.inventory.slots[12]; rig.inventory.updateSlot(12, null);
    rig.server.selectedItem = rig.server.slots[12]; rig.server.updateSlot(12, null);
    rig.bot.setQuickBarSlot = vi.fn();
    let active = true;
    const operation = equipHandConfirmed(rig.bot, rig.inventory.slots[36], () => {
      if (!active) throw Error('Original task cancelled');
    });
    const stopped = expect(operation).rejects.toThrow('Original task cancelled');
    await vi.advanceTimersByTimeAsync(50); active = false;
    await vi.runAllTimersAsync(); await stopped;
    expect(rig.sent).toEqual([9]); expect(rig.bot.setQuickBarSlot).not.toHaveBeenCalled();
  });

  it('changes main-hand stacks in a full 1.21.1 inventory without borrowing the cursor', async () => {
    vi.useFakeTimers();
    const rig = equipmentServer({ version: '1.21.1' });
    for (let slot = 9; slot < 45; slot++) rig.seed(slot, 'cobblestone', 64);
    rig.seed(9, 'torch', 64); rig.seed(44, 'torch', 11);
    const equip = equipHandConfirmed(rig.bot, rig.inventory.slots[9]);
    await vi.runAllTimersAsync();
    await equip;
    expect(rig.cursorHistory.every(item => item === null)).toBe(true);
    expect(rig.inventory.selectedItem).toBeNull();
    expect(rig.server.selectedItem).toBeNull();
    expect(rig.server.slots[44]).toMatchObject({ name: 'torch', count: 64 });
    expect(rig.server.slots[9]).toMatchObject({ name: 'torch', count: 11 });
    expect(rig.server.items()).toHaveLength(36);
    expect(rig.sent).not.toContain(-999);
  });

  it('keeps a refused main-hand swap unconfirmed without cursor or follow-up clicks', async () => {
    vi.useFakeTimers();
    const rig = equipmentServer({ version: '1.21.1', denyAnyHandSwap: true });
    rig.seed(9, 'torch', 64); rig.seed(44, 'stone_pickaxe');
    const equip = equipHandConfirmed(rig.bot, rig.inventory.slots[9]);
    const failed = expect(equip).rejects.toMatchObject({ source: 'server', code: 'inventory-click-sync' });
    await vi.runAllTimersAsync(); await failed;
    expect(rig.server.slots[44].name).toBe('stone_pickaxe');
    expect(rig.server.slots[9]).toMatchObject({ name: 'torch', count: 64 });
    expect(rig.cursorHistory.every(item => item === null)).toBe(true);
    expect(rig.sent).toHaveLength(1);
  });

  it.each(['1.21.1', '1.20.6'])('equips into an empty %s hotbar slot without moving a protected selected shortcut', async version => {
    vi.useFakeTimers();
    const rig = equipmentServer({ version, denyHandSwap: true });
    rig.seed(9, 'iron_sword'); rig.seed(44, 'player_head'); rig.seed(36, 'bread', 3);
    const operation = equipHandConfirmed(rig.bot, rig.inventory.slots[9]);
    await vi.advanceTimersByTimeAsync(165);
    expect(rig.bot.quickBarSlot).toBe(8); // do not select the optimistic destination before its ACK
    await vi.runAllTimersAsync(); await operation;
    expect(rig.server.slots[44].name).toBe('player_head');
    expect(rig.server.slots[36]).toMatchObject({ name: 'bread', count: 3 });
    expect(rig.server.slots[37].name).toBe('iron_sword');
    expect(rig.bot.quickBarSlot).toBe(1);
    expect(rig.bot.heldItem?.name).toBe('iron_sword');
    expect(rig.sent).toEqual([9]);
    expect(rig.cursorHistory.every(item => item === null)).toBe(true);
  });

  it.each(['1.21.1', '1.20.6'])('preserves a selected named shortcut when the %s hotbar is full', async version => {
    vi.useFakeTimers();
    const rig = equipmentServer({ version, denyHandSwap: true });
    for (let slot = 9; slot < 45; slot++) rig.seed(slot, 'cobblestone', 64);
    rig.seed(29, 'iron_sword'); rig.seed(44, 'player_head'); rig.seed(37, 'stick', 9);
    for (const window of [rig.inventory, rig.server]) {
      for (let slot = 36; slot < 45; slot++) {
        if (slot !== 37) window.slots[slot].customName = 'Inventory shortcut';
      }
    }
    const operation = equipHandConfirmed(rig.bot, rig.inventory.slots[29]);
    // Capture a rejection immediately so the old implementation is a clean failing regression.
    const result = operation.then(() => null, error => error);
    await vi.advanceTimersByTimeAsync(165);
    expect(rig.bot.quickBarSlot).toBe(8);
    await vi.runAllTimersAsync();
    expect(await result).toBeNull();
    expect(rig.bot.quickBarSlot).toBe(1);
    expect(rig.server.slots[37].name).toBe('iron_sword');
    expect(rig.server.slots[29]).toMatchObject({ name: 'stick', count: 9 });
    expect(rig.server.slots[44].name).toBe('player_head');
    expect(rig.server.items()).toHaveLength(36);
    expect(rig.cursorHistory.every(item => item === null)).toBe(true);
    expect(rig.sent).toEqual([29]);
  });

  it.each(['denied', 'cancelled'])('keeps one full-hotbar swap isolated when it is %s', async outcome => {
    vi.useFakeTimers();
    const rig = equipmentServer({ version: '1.21.1', denyAnyHandSwap: outcome === 'denied' });
    for (let slot = 9; slot < 45; slot++) rig.seed(slot, 'cobblestone', 64);
    rig.seed(29, 'iron_sword'); rig.seed(44, 'player_head');
    rig.inventory.slots[44].customName = 'Inventory shortcut';
    let active = true;
    const operation = equipHandConfirmed(rig.bot, rig.inventory.slots[29], () => {
      if (!active) throw Error('Original task cancelled');
    });
    const result = operation.then(() => null, error => error);
    await vi.advanceTimersByTimeAsync(50);
    if (outcome === 'cancelled') active = false;
    await vi.runAllTimersAsync();
    expect(await result).toBeInstanceOf(Error);
    expect(rig.bot.quickBarSlot).toBe(8);
    expect(rig.server.slots[44].name).toBe('player_head');
    expect(rig.server.slots[29].name).toBe(outcome === 'denied' ? 'iron_sword' : 'cobblestone');
    expect(rig.server.slots[36].name).toBe(outcome === 'denied' ? 'cobblestone' : 'iron_sword');
    expect(rig.server.items()).toHaveLength(36);
    expect(rig.cursorHistory.every(item => item === null)).toBe(true);
    expect(rig.sent).toEqual([29]);
  });

  it('does not select a confirmed spare hotbar slot when the original task was cancelled during its ACK', async () => {
    vi.useFakeTimers();
    const rig = equipmentServer({ version: '1.21.1', denyHandSwap: true });
    rig.seed(9, 'iron_sword'); rig.seed(44, 'player_head');
    let active = true;
    const operation = equipHandConfirmed(rig.bot, rig.inventory.slots[9], () => {
      if (!active) throw Error('Original task cancelled');
    });
    const stopped = expect(operation).rejects.toThrow('Original task cancelled');
    await vi.advanceTimersByTimeAsync(50); active = false;
    await vi.runAllTimersAsync(); await stopped;
    expect(rig.bot.quickBarSlot).toBe(8);
    expect(rig.server.slots[44].name).toBe('player_head');
    expect(rig.server.slots[36].name).toBe('iron_sword');
    expect(rig.sent).toEqual([9]);
  });

  it('waits for an in-flight combat hand swap to settle instead of throwing InventoryClickSyncError immediately', async () => {
    vi.useFakeTimers();
    const rig = equipmentServer({ version: '1.21.1' });
    rig.seed(9, 'iron_sword'); rig.seed(44, 'cobblestone', 16);
    const sword = rig.inventory.slots[9];
    // Reflexive combat starts swapping iron_sword into hand (in-flight pending click).
    const first = equipHandConfirmed(rig.bot, sword);
    await vi.advanceTimersByTimeAsync(40);
    // Main-brain attack skill invokes equipHandConfirmed for the same sword while click is still pending.
    const second = equipHandConfirmed(rig.bot, sword);
    await vi.runAllTimersAsync();
    await Promise.all([first, second]);
    expect(rig.bot.heldItem?.name).toBe('iron_sword');
    expect(rig.server.selectedItem).toBeNull();
  });

  it('returns armor to inventory only after server pickup and cursor recovery are confirmed', async () => {
    vi.useFakeTimers();
    const rig = equipmentServer();
    rig.seed(5, 'iron_helmet');
    let finished = false;
    const remove = unequipSlotConfirmed(rig.bot, 'head').then(() => { finished = true; });
    await vi.advanceTimersByTimeAsync(165);
    expect(finished).toBe(false);
    expect(rig.server.slots[5]).toBeNull();
    await vi.runAllTimersAsync(); await remove;
    expect(finished).toBe(true);
    expect(rig.server.items().map((item: { name: string }) => item.name)).toContain('iron_helmet');
    expect(rig.server.selectedItem).toBeNull();
    expect(rig.sent).not.toContain(-999);
  });

  it('finishes a direct shield swap only after the server slot and cursor snapshot is confirmed', async () => {
    vi.useFakeTimers();
    const rig = equipmentServer();
    rig.seed(9, 'shield'); rig.seed(45, 'totem_of_undying');
    let finished = false;
    const equip = skillEquip(rig.bot, { skill: 'equip', item: 'shield', hand: 'off' }).then(text => { finished = true; return text; });
    await vi.advanceTimersByTimeAsync(165);
    expect(finished).toBe(false);
    expect(rig.sent).toEqual([9]);
    await vi.runAllTimersAsync();
    expect(await equip).toContain('盾牌挂上了副手');
    expect(rig.server.slots[45].name).toBe('shield');
    expect(rig.server.slots[9].name).toBe('totem_of_undying');
    expect(rig.server.slots[36]).toBeNull();
    expect(rig.server.selectedItem).toBeNull();
  });

  it('a denied offhand swap preserves server state and never reports success or sends the next click', async () => {
    vi.useFakeTimers();
    const rig = equipmentServer({ denySwap: true });
    rig.seed(9, 'shield'); rig.seed(45, 'player_head');
    const equip = skillEquip(rig.bot, { skill: 'equip', item: 'shield', hand: 'off' });
    const failed = expect(equip).rejects.toMatchObject({ source: 'server', code: 'inventory-click-sync' });
    await vi.advanceTimersByTimeAsync(332);
    expect(rig.inventory.slots[45].name).toBe('player_head');
    await vi.runAllTimersAsync(); await failed;
    expect(rig.sent).toEqual([9]);
    expect(rig.server.slots[45].name).toBe('player_head');
    expect(rig.server.selectedItem).toBeNull();
    expect(rig.server.slots[9].name).toBe('shield');
    expect(rig.server.slots[36]).toBeNull();
  });

  it('clears a shortcut into storage before equipping a shield without dropping either item', async () => {
    vi.useFakeTimers();
    const rig = equipmentServer({ denySwap: true });
    rig.seed(9, 'shield'); rig.seed(45, 'player_head');
    const clear = skillEquip(rig.bot, { skill: 'equip', hand: 'off' });
    await vi.runAllTimersAsync();
    expect(await clear).toContain('副手腾空了');
    expect(rig.server.slots[45]).toBeNull();
    const equip = skillEquip(rig.bot, { skill: 'equip', item: 'shield', hand: 'off' });
    await vi.runAllTimersAsync(); await equip;
    expect(rig.server.slots[45].name).toBe('shield');
    expect(rig.server.items().map((item: { name: string }) => item.name)).toContain('player_head');
    expect(rig.server.selectedItem).toBeNull();
    expect(rig.sent).not.toContain(-999);
  });

  it('a refused offhand pickup cannot report the hand empty', async () => {
    vi.useFakeTimers();
    const rig = equipmentServer({ denyPickup: true });
    rig.seed(45, 'player_head');
    const clear = clearOffHandConfirmed(rig.bot);
    const failed = expect(clear).rejects.toMatchObject({ source: 'server', code: 'inventory-click-sync' });
    await vi.runAllTimersAsync(); await failed;
    expect(rig.server.slots[45].name).toBe('player_head');
    expect(rig.sent).toEqual([45]);
  });

  it('a silent server leaves optimistic local state unconfirmed and preserves the cursor', async () => {
    vi.useFakeTimers();
    const rig = equipmentServer({ silent: true });
    rig.seed(9, 'iron_helmet');
    const equip = equipSlotConfirmed(rig.bot, rig.inventory.slots[9], 'head');
    const failed = expect(equip).rejects.toMatchObject({ source: 'server', code: 'inventory-click-sync' });
    await vi.advanceTimersByTimeAsync(INVENTORY_CLICK_CONFIRM_MS); await failed;
    expect(rig.server.slots[5]).toBeNull();
    expect(rig.server.selectedItem.name).toBe('iron_helmet');
    expect(rig.sent).toEqual([9]);
  });

  it('legacy native success still requires the equipment slot to contain the requested item', async () => {
    const rig = equipmentServer({ version: '1.16.5' });
    rig.seed(9, 'iron_helmet');
    rig.bot.equip = async () => {};
    await expect(equipSlotConfirmed(rig.bot, rig.inventory.slots[9], 'head')).rejects.toMatchObject({ source: 'server' });
    expect(rig.server.slots[5]).toBeNull();
  });
});

function personalStore(){
  const rig=equipmentServer({version:'1.21.1'});
  const {bot}=rig;
  Object.assign(bot._client,{state:'play'});
  const send=vi.fn();
  bot.chat=send;
  const lane=new CommandInventoryArrival();
  const match=Object.assign((s:string)=>s==='STORE feather 1'?{item:'feather',moved:1}:null,{transferKey:'personal:3:1'});
  const {handler}=playerCommandTool({
    currentBot:()=>bot,policyInstalled:true,busy:()=>false,rules:()=>({commands:{mode:'allowlist',allow:['store'],minIntervalMs:0}}),
    inventoryDuplicate:b=>lane.duplicate(b,match),
    inventoryCommand:(b,_text,dispatch,signal)=>lane.send(b,match,7,dispatch,signal),
  });
  const run=(signal?:AbortSignal)=>handler({action:'run',command:'/store get 3 1'},{signal} as never);
  return {rig,bot,send,lane,match,run};
}

it.each([true,false])('waits for both inventory and receipt via the direct command tool (bag first: %s)',async bagFirst=>{
  vi.useFakeTimers();
  const {rig,bot,send,lane,match,run}=personalStore();
  const before=transferListenerCounts(bot);
  const give=()=>rig.seed(23,'feather');
  const feedback=()=>lane.observe(bot,8,'STORE feather 1');
  let done=false;
  const first=Promise.resolve(run()).then(result=>{done=true;return result;});
  lane.observe(bot,7,'STORE feather 1');
  (bagFirst?give:feedback)();
  await vi.advanceTimersByTimeAsync(40);
  expect(done).toBe(false);
  (bagFirst?feedback:give)();
  expect(await first).toMatchObject({data:{status:'inventory_confirmed',effect:'verified',sent:true}});
  expect(transferListenerCounts(bot)).toEqual(before);
  await vi.advanceTimersByTimeAsync(820);
  const second=await run();
  expect(second).toMatchObject({failed:true,data:{code:'inventory.duplicate',sent:false}});
  expect(actionFeedback(second as never)).toMatchObject({outcomeKind:'fail_duplicate',terminalNoRetry:true});
  await expect(lane.send(bot,match,9,send)).rejects.toThrow('未重发');
  expect(send).toHaveBeenCalledTimes(1);
  expect(lane.duplicate(equipmentServer({version:'1.21.1'}).bot,match)).toBeUndefined();
  expect(lane.duplicate(bot,Object.assign(()=>null,{transferKey:'personal:5:1'}))).toBeUndefined();
  await vi.advanceTimersByTimeAsync(11_150);
  expect(lane.duplicate(bot,match)).toBeUndefined();
});

it.each(['timeout','aborted'])('an unconfirmed transfer is never evidence or a retry request (%s)',async mode=>{
  vi.useFakeTimers();
  const {bot,send,lane,run}=personalStore();
  const before=transferListenerCounts(bot);
  const controller=new AbortController();
  const first=run(controller.signal);
  lane.observe(bot,8,'STORE feather 1');
  if(mode==='aborted')controller.abort();
  else await vi.advanceTimersByTimeAsync(3100);
  const result=await first;
  expect(result).toMatchObject({failed:true,data:{code:'inventory.unconfirmed',sent:true}});
  expect(actionFeedback(result as never)).toMatchObject({terminalNoRetry:true});
  expect(await run()).toMatchObject({failed:true,data:{code:'inventory.duplicate',sent:false}});
  expect(send).toHaveBeenCalledTimes(1);
  expect(transferListenerCounts(bot)).toEqual(before);
});

it('does not spend a transfer guard on a pre-send refusal', async()=>{
  const {send,run}=personalStore();
  send.mockImplementationOnce(()=>{throw Error('LOCAL_COMMAND_PACING: denied');});
  expect(await run()).toMatchObject({failed:true,data:{sent:false}});
  const c=new AbortController(),next=run(c.signal);
  c.abort();
  expect(await next).toMatchObject({failed:true,data:{sent:true}});
  expect(send).toHaveBeenCalledTimes(2);
});

describe('outbound receipt barrier',()=>{
  it.each([false,true])('waits for the entire debit in either order: bag first %s', async bagFirst=>{
    vi.useFakeTimers();
    const {bot,inventory,seed}=equipmentServer({version:'1.21.1'});
    seed(24,'dirt',8); seed(25,'stone',4);
    const before=transferListenerCounts(bot);
    const lane=new CommandInventoryArrival();
    const receipt=inventoryDebitMatcher('store:one',s=>s==='moved'?{debits:{dirt:5,stone:4}}:null);
    const finish=vi.fn();
    const pending=lane.send(bot,receipt,2,()=>{}).then(finish);
    if(bagFirst)inventory.updateSlot(25,null);
    lane.observe(bot,1,'moved');
    lane.observe(bot,3,'other');
    lane.observe(bot,4,'moved');
    if(!bagFirst)inventory.updateSlot(25,null);
    await vi.advanceTimersByTimeAsync(20);
    expect(finish).not.toHaveBeenCalled();
    seed(24,'dirt',2); // too much is not a match
    await vi.advanceTimersByTimeAsync(20);
    expect(finish).not.toHaveBeenCalled();
    seed(24,'dirt',3);
    await pending;
    expect(finish).toHaveBeenCalledWith(expect.stringMatching(/dirt×5、stone×4/));
    expect(lane.duplicate(bot,receipt)).toContain('未重复提交');
    expect(transferListenerCounts(bot)).toEqual(before);
  });
  it('accepts neither an empty transfer nor old feedback as success and sends once across callers',async()=>{
    vi.useFakeTimers();
    const {bot}=equipmentServer({version:'1.21.1'});
    const lane=new CommandInventoryArrival(), send=vi.fn(),seen=vi.fn();
    const match=inventoryDebitMatcher('to:locker',s=>{
      seen();
      return s==='empty'?{rejected:'未存放'}:null;
    });
    const result=lane.send(bot,match,4,send);
    lane.observe(bot,4,'empty');
    expect(seen).not.toHaveBeenCalled();
    lane.observe(bot,5,'empty');
    await expect(result).rejects.toThrow('未存放');
    for(let i=0;i<3;i++){
      await vi.advanceTimersByTimeAsync(3000);
      await expect(lane.send(bot,match,6,send)).rejects.toThrow('未重复提交');
    }
    expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3000);
    expect(lane.duplicate(bot,match)).toBeUndefined();
  });
  it('leaves an uncertain outgoing transfer unresolved on missing counts and releases the lane',async()=>{
    vi.useFakeTimers();
    const {bot,inventory,seed}=equipmentServer({version:'1.21.1'});
    seed(27,'sand',3);
    const before=transferListenerCounts(bot),lane=new CommandInventoryArrival();
    const match=inventoryDebitMatcher('s',s=>({debits:{sand:3}}));
    const failed=expect(lane.send(bot,match,8,()=>{})).rejects.toThrow('尚未核实');
    lane.observe(bot,9,'ok');
    await vi.advanceTimersByTimeAsync(3001);
    await failed;
    inventory.updateSlot(27,null);
    expect(transferListenerCounts(bot)).toEqual(before);
  });
});
