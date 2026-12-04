import type { Bot } from 'mineflayer';
import { inventoryClickState } from './inventory-click-sync.ts';
import { transferInventoryStackConfirmed } from './inventory-transfer.ts';
import { zhName } from './names.ts';
import { SkillBlocked, checkAbort, sleep, type SkillContext } from './skill-context.ts';

type Window = NonNullable<Bot['currentWindow']>;
const SADDLE_MOUNTS = new Set(['horse', 'donkey', 'mule', 'camel', 'skeleton_horse', 'zombie_horse']);
const CARPET_MOUNTS = new Set(['llama', 'trader_llama']);
const HORSE_ARMOR = /^(?:leather|copper|iron|golden|diamond|netherite)_horse_armor$/u;
const PLAYER_SLOTS = 36;

export function mountEquipmentSlot(mount: string, item: string): number {
  if (item === 'saddle' && SADDLE_MOUNTS.has(mount)) return 0;
  if ((mount === 'horse' && HORSE_ARMOR.test(item))
    || (CARPET_MOUNTS.has(mount) && item.endsWith('_carpet'))) return 1;
  throw new SkillBlocked(`${zhName(item)}不适用于这种坐骑的装备槽，未写入容器`);
}

/** A HorseWindow is identified by the server's entity id and its first full slot snapshot. */
export async function equipHorseItem(bot: Bot, mountId: number, item: string, targetSlot: number,
  assertMounted: () => void, ctx: SkillContext): Promise<boolean> {
  const client = bot._client;
  const currentWindow = (): Bot['currentWindow'] => bot.currentWindow;
  checkAbort(ctx);
  assertMounted();
  if (currentWindow()) throw new SkillBlocked('已有容器窗口打开，请先关闭再打开坐骑背包');
  if (!client?.on || !client.removeListener || !client.write) {
    throw new SkillBlocked('当前客户端无法关联坐骑背包的原生回执');
  }
  const owned: { window: Window | null; fullLength: number | null } = { window: null, fullLength: null };
  // Mineflayer may apply an initial window_items frame that arrived before the open packet.
  const snapshots = new Map<number, number>();
  const onOpen = (packet: { windowId: number; entityId: number }): void => {
    const window = bot.currentWindow;
    if (packet.entityId !== mountId || !window || window.id !== packet.windowId || window.type !== 'HorseWindow') return;
    owned.window = window;
    owned.fullLength = snapshots.get(window.id) ?? null;
  };
  const onContents = (packet: { windowId: number; items: unknown[] }): void => {
    if (packet.windowId > 0 && Array.isArray(packet.items)) snapshots.set(packet.windowId, packet.items.length);
    if (owned.window === bot.currentWindow && owned.window?.id === packet.windowId) {
      owned.fullLength = snapshots.get(packet.windowId) ?? null;
    }
  };
  client.on('open_horse_window', onOpen);
  client.on('window_items', onContents);
  try {
    client.write('entity_action', { entityId: bot.entity.id, actionId: 'open_inventory', jumpBoost: 0 });
    const deadline = Date.now() + 2_500;
    while ((!owned.window || owned.fullLength === null) && Date.now() < deadline) {
      checkAbort(ctx);
      assertMounted();
      if (bot.currentWindow && bot.currentWindow !== owned.window) {
        throw new SkillBlocked('服务端打开了其他窗口；未操作其槽位', [], 'server', 'container-window-changed');
      }
      await sleep(50);
    }
    const { window, fullLength } = owned;
    const requireSame = (): void => {
      assertMounted();
      if (bot.currentWindow !== window) {
        throw new SkillBlocked('坐骑背包已被关闭或替换，未继续点击', [], 'server', 'container-window-changed');
      }
    };
    checkAbort(ctx);
    if (!window || fullLength === null) {
      throw new SkillBlocked('未收到当前坐骑的完整背包槽位，未发送库存点击', [], 'server');
    }
    requireSame();
    // Since 1.21.1 this packet's nbSlots field describes cargo columns, not slots.
    // The full frame works for both layouts, and corrects Mineflayer's local ranges.
    const start = fullLength - PLAYER_SLOTS;
    if (start < 2 || start > 17 || (start - 2) % 3 !== 0 || window.slots.length < fullLength) {
      throw new SkillBlocked('坐骑背包槽位布局无法确认，未写入容器', [], 'server');
    }
    window.inventoryStart = start;
    window.inventoryEnd = fullLength;
    window.hotbarStart = fullLength - 9;
    if (window.slots[targetSlot]?.name === item) return false;
    if (window.slots[targetSlot]) throw new SkillBlocked('坐骑目标装备槽已有其他物品，需先取下；本次未交换');
    const source = window.slots.findIndex((stack, index) => index >= start && index < fullLength && stack?.name === item);
    if (source < 0) throw new SkillBlocked(`坐骑窗口内的本人背包没有 ${zhName(item)}，未发送库存点击`);
    await transferInventoryStackConfirmed(bot, window, source, targetSlot, targetSlot + 1, 1, {
      ...ctx, aborted: () => { requireSame(); return ctx.aborted(); },
    });
    requireSame();
    if (window.slots.at(targetSlot)?.name !== item || window.selectedItem) {
      throw new SkillBlocked(`未确认 ${zhName(item)} 位于坐骑目标装备槽`, [], 'server');
    }
    return true;
  } finally {
    client.removeListener('open_horse_window', onOpen);
    client.removeListener('window_items', onContents);
    if (owned.window && currentWindow() === owned.window && inventoryClickState(bot).phase === 'ready'
      && !owned.window.selectedItem) bot.closeWindow(owned.window);
  }
}
