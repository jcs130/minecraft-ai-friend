/** Keep inventory reads tied to server slots, across all native container close paths. */
import type { Bot } from 'mineflayer';
import type { MinecraftLog } from './log.ts';
import { inventoryClickState } from './inventory-click-sync.ts';
import { installInventoryWireGuard, type InventoryDecodeFailure } from './inventory-wire-guard.ts';

type Window = NonNullable<Bot['currentWindow']>;
interface WindowSyncState {
  confirmed: boolean;
  observed: WeakMap<Window, Set<number>>;
  containerFrames: WeakSet<Window>;
  decodeListeners: Set<(failure: InventoryDecodeFailure) => void>;
  decodeFailure?: InventoryDecodeFailure;
}
const syncStates = new WeakMap<Bot, WindowSyncState>();

export interface InventoryReadState {
  phase: 'ready' | 'initial' | 'partial' | 'pending' | 'quarantined' | 'decode_failed';
  reason?: string;
}

export function inventoryReadState(bot: Bot, initialReceived = true): InventoryReadState {
  const click = inventoryClickState(bot);
  if (click.phase !== 'ready') return { phase: click.phase, reason: click.reason };
  const failure = syncStates.get(bot)?.decodeFailure;
  if (failure) return { phase: 'decode_failed', reason: `${failure.packet} / ${failure.error} / ${failure.bytes} bytes` };
  if (syncStates.get(bot)?.confirmed === false) return { phase: 'partial' };
  return { phase: initialReceived ? 'ready' : 'initial' };
}

/** False means a complete server read or the pending click's outcome is still required. */
export function inventoryReadConfirmed(bot: Bot): boolean {
  return inventoryReadState(bot).phase === 'ready';
}

/** A player inventory update can arrive before the container rows. In that
 * interval the zero-filled source array does not prove an empty container. */
export function containerReadConfirmed(bot: Bot, window: Window): boolean {
  const monitor = syncStates.get(bot);
  return bot.currentWindow === window && inventoryReadConfirmed(bot)
    && (!monitor || monitor.containerFrames.has(window));
}

/** Undefined means no native inventory wire monitor is installed for this body. */
export function observeInventoryDecodeFailure(bot: Bot, listener: (failure: InventoryDecodeFailure) => void): (() => void) | undefined {
  const state = syncStates.get(bot);
  if (!state) return undefined;
  state.decodeListeners.add(listener);
  return () => { state.decodeListeners.delete(listener); };
}

export function narrateInventorySync(state?: InventoryReadState): string {
  switch (state?.phase) {
    case 'decode_failed': return `服务器背包数据包解析失败，当前物品清单未确认。${state.reason ? `诊断：${state.reason}。` : ''}这不是空背包或普通等待；需修正协议解析并收到新的完整背包数据。不要反复查包、重放存取或凭旧清单合成，其他无需物品的活动仍可继续。`;
    case 'pending': return '上一笔背包操作正在等待服务器确认槽位和光标，请稍后查询，不要重复存取或合成。';
    case 'quarantined': return `上一笔背包操作结果未知，已暂停后续物品操作。${state.reason ? `原因：${state.reason}。` : ''}等待新的完整槽位和光标数据后重新查询；持续未恢复可重新连接，不要重放上一笔操作。此等待只限制物品操作，仍可只读观察、交流或在安全条件下无需用物品的行走。`;
    case 'partial': return '容器的玩家槽位数据尚不完整，已保留上次读数但暂不作为当前清单。请关闭后重新打开容器查询；仍未恢复可重新连接，不要重复存取。';
    default: return '尚未收到首次完整背包数据，请稍后查询；持续未恢复可重新连接。';
  }
}

/**
 * A virtual container may initially send only its own slots. Track actual slot
 * coverage per Window instance, never by a reusable numeric ID. Full snapshots
 * and the last missing set_slot both restore reads; local predictions do not.
 */
export function installInventoryWindowSyncGuard(bot: Bot, diag?: MinecraftLog): void {
  if (syncStates.has(bot) || typeof bot.closeWindow !== 'function' || !bot.inventory?.slots) return;
  const state: WindowSyncState = { confirmed: true, observed: new WeakMap(), containerFrames: new WeakSet(), decodeListeners: new Set() };
  syncStates.set(bot, state);
  installInventoryWireGuard(bot, failure => {
    state.decodeFailure = failure;
    diag?.write({ lane: 'inventory', event: 'decode-failed', level: 'warn',
      msg: '原生背包包解析失败，保留旧数据但不再作为当前清单；等待修复后完整同步', data: {...failure} });
    for (const listener of state.decodeListeners) listener(failure);
  });
  const seenFor = (window: Window): Set<number> => {
    let seen = state.observed.get(window);
    if (!seen) { seen = new Set(); state.observed.set(window, seen); }
    return seen;
  };
  const complete = (window: Window): boolean =>
    seenFor(window).size >= window.inventoryEnd - window.inventoryStart;
  const recoverDecode = (): void => {
    if (!state.decodeFailure) return;
    state.decodeFailure = undefined;
    diag?.write({ lane: 'inventory', event: 'decode-recovered', level: 'info',
      msg: '已收到并解码当前窗口的完整物品栏，恢复当前清单' });
  };
  // updateSlot changes item.slot. Keep the two windows' Item instances separate.
  const copyItem = (item: Window['selectedItem']): Window['selectedItem'] =>
    item ? Object.assign(Object.create(Object.getPrototypeOf(item)), item) : null;
  // prismarine-windows accepts null for an empty slot (its declaration omits it).
  const updateSlot = (window: Window, slot: number, item: Window['selectedItem']): void =>
    (window as unknown as { updateSlot(slot: number, item: Window['selectedItem']): void }).updateSlot(slot, item);
  const copyObserved = (window: Window, onlySlot?: number): void => {
    const offset = window.inventoryStart - bot.inventory.inventoryStart;
    for (const slot of seenFor(window)) {
      if (onlySlot === undefined || onlySlot === slot) updateSlot(bot.inventory, slot - offset, copyItem(window.slots[slot]));
    }
  };
  const preserveMissing = (window: Window): void => {
    const seen = seenFor(window), offset = window.inventoryStart - bot.inventory.inventoryStart;
    for (let slot = window.inventoryStart; slot < window.inventoryEnd; slot++) {
      if (!seen.has(slot)) window.slots[slot] = copyItem(bot.inventory.slots[slot - offset]);
    }
    state.confirmed = complete(window);
    if (!state.confirmed) diag?.write({ lane: 'inventory', event: 'partial-window-player-slots',
      msg: `窗口 ${window.id} 的玩家槽只收到 ${seen.size}/${window.inventoryEnd - window.inventoryStart} 格，保留未同步槽位并等待完整读数`,
      data: { windowId: window.id, observed: seen.size, total: window.inventoryEnd - window.inventoryStart }, incident: true });
  };
  const client = bot._client as unknown as {
    emit(name: string, ...args: any[]): boolean;
    write(name: string, packet: { windowId?: number }): void;
  };
  const emit = client.emit.bind(client);
  // Mineflayer uses a dynamic event name here, which its public BotEvents omits.
  const dynamicBotEvents = bot as unknown as {
    listeners(event: string): Array<(...args: unknown[]) => void>;
    removeListener(event: string, listener: (...args: unknown[]) => void): void;
  };
  const pendingWindowItems = new WeakMap<Window, { event: string; listeners: ReturnType<typeof dynamicBotEvents.listeners> }>();
  const windowItemsRegistrations = (id: number) => dynamicBotEvents.listeners(`setWindowItems:${id}`);
  const forgetPendingWindow = (window: Window): void => {
    const pending = pendingWindowItems.get(window);
    if (!pending) return;
    for (const listener of pending.listeners) dynamicBotEvents.removeListener(pending.event, listener);
    pendingWindowItems.delete(window);
  };
  client.emit = (name, ...args): boolean => {
    const packet = args[0];
    const window = bot.currentWindow;
    if (name === 'open_window' || name === 'open_horse_window') {
      state.confirmed = false;
      if (window) forgetPendingWindow(window);
      const id = packet.windowId;
      const before = Number.isSafeInteger(id) ? new Set(windowItemsRegistrations(id)) : null;
      const result = emit(name, ...args);
      const current = bot.currentWindow;
      if (before && current && current.id === id) {
        const listeners = windowItemsRegistrations(id).filter(listener => !before.has(listener));
        if (listeners.length) pendingWindowItems.set(current, { event: `setWindowItems:${id}`, listeners });
      }
      return result;
    }
    if (name === 'window_items' && packet.windowId !== 0 && packet.windowId !== window?.id) {
      // Native Mineflayer otherwise caches a closed window's late packet and
      // reuses it as the initial contents when that numeric ID is opened again.
      return true;
    }
    if (name === 'window_items') {
      const completeCursor = packet.carriedItem !== undefined || !bot.supportFeature?.('stateIdUsed');
      if (packet.windowId === 0) {
        state.confirmed = packet.items.length >= bot.inventory.slots.length;
        if (!window && state.confirmed && completeCursor) recoverDecode();
      }
      else if (window) {
        if (packet.items.length >= window.inventoryStart) state.containerFrames.add(window);
        else state.containerFrames.delete(window);
        const seen = seenFor(window);
        for (let slot = window.inventoryStart; slot < Math.min(packet.items.length, window.inventoryEnd); slot++) seen.add(slot);
        state.confirmed = complete(window);
        // Recover a failed active-container decode only from a complete new
        // container frame with its cursor, not incremental coverage of old slots.
        if (state.confirmed && packet.items.length >= window.slots.length && completeCursor) recoverDecode();
      }
    } else if (name === 'set_slot' && window && window.id === packet.windowId
      && packet.slot >= window.inventoryStart && packet.slot < window.inventoryEnd) {
      seenFor(window).add(packet.slot);
      state.confirmed = complete(window);
    } else if ((name === 'close_window' || name === 'login') && window) {
      // A server-driven close bypasses bot.closeWindow and native copyInventory.
      copyObserved(window);
      state.confirmed = complete(window);
      forgetPendingWindow(window);
    }
    const result = emit(name, ...args);
    if (name === 'window_items' && packet.windowId === 0 && state.confirmed && bot.currentWindow === window && window) {
      // A newer complete player snapshot must not be overwritten by an older
      // container copy when the container subsequently closes.
      const offset = window.inventoryStart - bot.inventory.inventoryStart;
      for (let slot = window.inventoryStart; slot < window.inventoryEnd; slot++) {
        updateSlot(window, slot, copyItem(bot.inventory.slots[slot - offset]));
        seenFor(window).add(slot);
      }
    } else if ((name === 'window_items' || name === 'set_slot') && window
      && packet.windowId === window.id && bot.currentWindow === window) copyObserved(window, name === 'set_slot' ? packet.slot : undefined);
    return result;
  };
  // windowOpen fires inside native window_items handling, before emit returns.
  // Coverage is already recorded above, so synchronous readers/closers are safe.
  bot.prependListener('windowOpen', copyObserved);
  const write = client.write.bind(client);
  client.write = (name, packet): void => {
    // Also covers window.close(), whose native closure bypasses bot.closeWindow.
    const window = bot.currentWindow;
    if (name === 'close_window' && window && window.id === packet.windowId) {
      preserveMissing(window);
      forgetPendingWindow(window);
    }
    write(name, packet);
  };
}
