/** Equipment slot moves wait for server inventory snapshots before reporting success. */
import type { Bot } from 'mineflayer';
import { refusedHotbarDestination, assertInventoryClicksReady, clickInventoryConfirmed, isInventoryClickError, resumeInventoryCursor,
  sameInventoryStack, waitForPendingInventoryClick } from './inventory-click-sync.ts';
import { onConnectionEnd } from './connection-end.ts';
import { itemCustomName } from './item-display.ts';
import { zhName } from './names.ts';
import { SkillBlocked } from './skill-context.ts';

type EquipmentDestination = 'head' | 'torso' | 'legs' | 'feet' | 'off-hand' | 'hand';
type Item = NonNullable<Bot['heldItem']>;
const itemText = (item: Item | null): string => item ? itemCustomName(item) ?? zhName(item.name) : '空';

function requirePlayerInventory(bot: Bot): void {
  if (bot.currentWindow) throw new SkillBlocked('换装需要先关闭当前容器窗口');
}

async function equipmentMove(bot: Bot, slot: number, move: () => Promise<void>): Promise<void> {
  try { await move(); } catch (error) {
    if (!isInventoryClickError(error)) throw error;
    throw new SkillBlocked(`换装未确认：${(error as Error).message}；装备槽回读为${itemText(bot.inventory.slots[slot])}，` +
      `光标为${itemText(bot.inventory.selectedItem)}。先核对库存，不重复换装`,
    [], 'server', 'inventory-click-sync');
  }
}

/** Direct slot exchanges keep the cursor empty without moving unrelated hotbar items. */
async function swapOffHandConfirmed(bot: Bot, source: number, destination: number, checkActive?: () => void): Promise<void> {
  const window = bot.inventory, start = window.hotbarStart;
  const quickBar = Array.from({ length: 9 }, (_, i) => start + i);
  checkActive?.();
  if (quickBar.includes(source)) {
    await clickInventoryConfirmed(bot, destination, source - start, 2, window, checkActive);
    return;
  }
  // F over the source swaps it directly with offhand. An unrelated hotbar
  // shortcut may be protected by the server even when both intended slots are
  // movable; it must not be borrowed as scratch storage. A denial stops here.
  await clickInventoryConfirmed(bot, source, 40, 2, window, checkActive);
}

/** Each inventory move has its own authoritative slot and cursor confirmation. */
export async function equipSlotConfirmed(bot: Bot, item: Item, dest: EquipmentDestination, checkActive?: () => void): Promise<void> {
  checkActive?.();
  requirePlayerInventory(bot);
  const slot = bot.getEquipmentDestSlot(dest);
  if (item.slot === slot) return;
  await equipmentMove(bot, slot, async () => {
    if (bot.supportFeature?.('stateIdUsed') !== true) {
      await bot.equip(item, dest);
      return;
    }
    const window = bot.inventory;
    await resumeInventoryCursor(bot, checkActive);
    checkActive?.();
    const source = item.slot;
    const found = window.slots[source];
    if (!found || !sameInventoryStack(found, item)) {
      throw new SkillBlocked('待穿装备所在槽位已经变化，先重新核对背包');
    }
    if (dest === 'hand' && slot >= window.hotbarStart && slot < window.hotbarStart + 9
      && ((source >= window.inventoryStart && source < window.inventoryEnd)
        || source === bot.getEquipmentDestSlot('off-hand'))) {
      // A number-key swap preserves both complete stacks and an empty cursor,
      // even with a full bag or compatible stacks already in the selected hand.
      await clickInventoryConfirmed(bot, source, slot - window.hotbarStart, 2, window, checkActive, {requested:found.count});
      return;
    }
    if (dest === 'off-hand' && source >= window.inventoryStart && source < window.inventoryEnd) {
      await swapOffHandConfirmed(bot, source, slot, checkActive);
      return;
    }
    await clickInventoryConfirmed(bot, source, 0, 0, window, checkActive);
    checkActive?.();
    await clickInventoryConfirmed(bot, slot, 0, 0, window, checkActive);
    checkActive?.();
    if (window.selectedItem) await clickInventoryConfirmed(bot, source, 0, 0, window, checkActive);
  });
  checkActive?.();
  const worn = bot.inventory.slots[slot];
  if (!worn || !sameInventoryStack(worn, item) || bot.inventory.selectedItem) {
    throw new SkillBlocked(`换装后装备槽回读为${itemText(worn)}，未确认穿上点名装备`, [], 'server');
  }
}

/** Hotbar selection needs no inventory move; other hand swaps use the same server barrier as armor. */
export async function equipHandConfirmed(bot: Bot, item: Item, checkActive?: () => void): Promise<void> {
  checkActive?.();
  requirePlayerInventory(bot);
  if (bot.supportFeature?.('stateIdUsed') !== true) {
    await bot.equip(item, 'hand');
    checkActive?.();
    if (!bot.heldItem || !sameInventoryStack(bot.heldItem, item)) {
      throw new SkillBlocked('主手回读未确认拿起点名物品', [], 'server');
    }
    return;
  }
  await waitForPendingInventoryClick(bot, 1_500, checkActive);
  checkActive?.();
  await resumeInventoryCursor(bot, checkActive);
  checkActive?.();
  const found = bot.inventory.slots[item.slot];
  if (!found || !sameInventoryStack(found, item)) {
    // 若刚才在途的战斗换手点击已把同一件物品挪到了主手且游标为空，直接视为已就位。
    if (bot.heldItem && sameInventoryStack(bot.heldItem, item) && bot.heldItem.count === item.count && !bot.inventory.selectedItem) {
      return;
    }
    throw new SkillBlocked('待手持物品所在槽位已经变化，先重新核对背包');
  }
  const start = bot.inventory.hotbarStart;
  if (item.slot >= start && item.slot < start + 9) {
    bot.setQuickBarSlot(item.slot - start);
  } else {
    const window = bot.inventory, selected = bot.getEquipmentDestSlot('hand');
    // Never move an apparent menu shortcut when a normal stack is available.
    // A full hotbar can contain custom items without a display name.
    const usable = (slot: number) => slot >= start && slot < start + 9 && !refusedHotbarDestination(window,slot);
    const shortcut = (entry: Item | null) => !!entry && (entry.name === 'player_head' || !!itemCustomName(entry));
    const selectedDenied = !usable(selected);
    const empty = window.slots[selected] || selectedDenied
      ? window.slots.findIndex((entry,slot) => usable(slot) && !entry) : -1;
    const ordinary = empty < 0 && (selectedDenied || shortcut(window.slots[selected]))
      ? window.slots.findIndex((entry,slot) => usable(slot) && !!entry && !shortcut(entry)) : -1;
    const destination = empty >= 0 ? empty : ordinary;
    if (destination < 0) {
      if (selectedDenied) throw new SkillBlocked('快捷栏交换被服务端退回，尚无其他可用普通格。保留原物品，直接选用已有快捷栏物品或腾出一格。', [], 'server', 'inventory-click-sync');
      await equipSlotConfirmed(bot, item, 'hand', checkActive);
    } else {
      // Keep the old selection until both stacks and the empty cursor are
      // confirmed, including cancellation during the ACK. No item is dropped.
      const source = item.slot, displaced = window.slots[destination];
      const selection: {requested:number;confirmed?:number} = {requested:item.count};
      const sourceMatches = (): boolean => displaced
        ? Boolean(window.slots[source] && sameInventoryStack(window.slots[source], displaced)
          && window.slots[source]!.count === displaced.count)
        : !window.slots[source];
      await equipmentMove(bot, destination, () => clickInventoryConfirmed(bot, source, destination - start, 2, window, () => {
        checkActive?.();
        if (!sourceMatches() || !window.slots[destination] || !sameInventoryStack(window.slots[destination], item)
          || window.slots[destination]!.count !== item.count
          || window.selectedItem) {
          throw new SkillBlocked('备用快捷栏或来源在派发前变化，换装未发送');
        }
      }, selection));
      checkActive?.();
      if (!sourceMatches() || !window.slots[destination] || !sameInventoryStack(window.slots[destination], item)
        || window.slots[destination]!.count !== (selection.confirmed ?? selection.requested) || window.selectedItem) {
        throw new SkillBlocked('备用快捷栏未确认收到点名物品，未切换主手', [], 'server');
      }
      bot.setQuickBarSlot(destination - start);
    }
  }
  checkActive?.();
  if (!bot.heldItem || !sameInventoryStack(bot.heldItem, item) || bot.inventory.selectedItem) {
    throw new SkillBlocked('主手回读未确认拿起点名物品，先核对库存和游标', [], 'server');
  }
}

const handMovesInstalled = new WeakSet<Bot>();

/** Owned Mineflayer bodies only. Pathfinding, mining and other plugins call
 * bot.equip directly, bypassing the skill helpers. Do not change a borrowed
 * body's methods, non-hand destinations, or pre-stateId protocols. */
export function installConfirmedHandMoves(bot: Bot): void {
  if (handMovesInstalled.has(bot) || bot.supportFeature?.('stateIdUsed') !== true
    || typeof bot.equip !== 'function' || typeof bot.unequip !== 'function') return;
  const equip = bot.equip.bind(bot), unequip = bot.unequip.bind(bot);
  let closed = false;
  onConnectionEnd(bot, () => { closed = true; });
  const owner = () => {
    const inventory = bot.inventory, player = bot.entity;
    return () => {
      if (closed || bot.inventory !== inventory || bot.entity !== player)
        throw new SkillBlocked('角色或连接已改变，原换手操作已停止', [], 'local', 'execution-context-changed');
      requirePlayerInventory(bot);
    };
  };
  bot.equip = async (item, destination) => {
    if (bot.supportFeature?.('stateIdUsed') !== true || (destination != null && destination !== 'hand')) {
      assertInventoryClicksReady(bot);
      return equip(item, destination);
    }
    const check = owner();
    check();
    const stack = typeof item === 'number' ? bot.inventory.findInventoryItem(item, null, false) : item;
    if (!stack) throw new SkillBlocked('没有找到待手持的物品，先核对背包');
    return equipHandConfirmed(bot, stack, check);
  };
  bot.unequip = async destination => {
    if (bot.supportFeature?.('stateIdUsed') !== true || destination !== 'hand') {
      assertInventoryClicksReady(bot);
      return unequip(destination);
    }
    return clearMainHandConfirmed(bot, owner());
  };
  handMovesInstalled.add(bot);
}

/** Mineflayer's unequip('hand') can blindly follow a locally predicted pickup
 * with a second click and even drop the remaining cursor. On stateId servers
 * select an empty hotbar slot or perform one confirmed number-key swap. */
async function clearMainHandConfirmed(bot: Bot, checkActive: () => void): Promise<void> {
  checkActive();
  await waitForPendingInventoryClick(bot, 1_500, checkActive);
  checkActive();
  assertInventoryClicksReady(bot);
  if (!bot.heldItem) return;
  const window = bot.inventory;
  const held = bot.heldItem, handSlot = bot.getEquipmentDestSlot('hand');
  const stillSelected = () => {
    checkActive();
    if (bot.getEquipmentDestSlot('hand') !== handSlot)
      throw new SkillBlocked('腾手期间窗口或快捷栏已切换，先核对主手', [], 'local', 'interaction-hand-unavailable');
  };
  const hotbar = window.hotbarStart;
  for (let slot = hotbar; slot < hotbar + 9; slot++) {
    if (window.slots[slot] != null) continue;
    bot.setQuickBarSlot(slot - hotbar);
    return;
  }
  const empty = window.slots.findIndex((item, i) => i >= window.inventoryStart && i < hotbar && !item);
  if (empty < 0 || handSlot < hotbar || handSlot >= hotbar + 9 || window.selectedItem)
    throw new SkillBlocked('没有可安全交换的空格或光标仍有物品，未腾手或丢弃', [], 'local', 'interaction-hand-unavailable');
  // The same number-key guard applies to clearing a selected menu slot.
  // A real empty hotbar slot above is still selectable after a refusal.
  if (refusedHotbarDestination(window, handSlot))
    throw new SkillBlocked('此快捷栏格的交换刚被服务端原样退回，未重复操作。先切到普通格或空格再腾手。',
      [], 'server', 'inventory-click-sync');
  await equipmentMove(bot, handSlot, async () => {
    await clickInventoryConfirmed(bot, empty, handSlot - hotbar, 2, window, stillSelected);
  });
  stillSelected();
  const stored = window.slots[empty];
  if (bot.heldItem || window.selectedItem || !stored || !sameInventoryStack(stored, held) || stored.count !== held.count)
    throw new SkillBlocked('未确认原主手物品完整移入背包，先核对库存；未重试', [], 'server', 'inventory-click-sync');
}

/** The caller checks storage capacity; cursor recovery never drops the item. */
export async function unequipSlotConfirmed(bot: Bot, dest: EquipmentDestination): Promise<void> {
  requirePlayerInventory(bot);
  const slot = bot.getEquipmentDestSlot(dest);
  await equipmentMove(bot, slot, async () => {
    if (bot.supportFeature?.('stateIdUsed') !== true) {
      await bot.unequip(dest);
      return;
    }
    await resumeInventoryCursor(bot);
    await clickInventoryConfirmed(bot, slot, 0, 0, bot.inventory);
    await resumeInventoryCursor(bot);
  });
  if (bot.inventory.slots[slot] || bot.inventory.selectedItem) {
    throw new SkillBlocked(`腾空后${dest === 'off-hand' ? '副手' : dest}回读为${itemText(bot.inventory.slots[slot])}，未确认收回背包`, [], 'server');
  }
}

export const clearOffHandConfirmed = (bot: Bot): Promise<void> => unequipSlotConfirmed(bot, 'off-hand');
