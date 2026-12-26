import type { Bot } from 'mineflayer';
import { sameInventoryStack, inventoryStackKind } from './inventory-click-sync.ts';
import { inventoryReadConfirmed } from './inventory-window-sync.ts';
import { worldScopedRealm } from './world-scope.ts';

/** Emitted only after the layout was placed and the native result slot stayed empty. */
export class CraftResultSlotTimeout extends Error {
  readonly code = 'CRAFT_RESULT_MISSING';
}

const recent = new WeakMap<Bot, Map<string, number>>();
const lifetimeMs = 10 * 60_000;

function key(bot: Bot, grid: string[][]): string {
  const width = Math.max(...grid.map(row => row.length));
  const cells = grid.map(row => Array.from({ length: width }, (_, i) => row[i] ?? ''));
  return JSON.stringify([worldScopedRealm('craft', bot), cells]);
}

export function observeCraftGrid(bot: Bot, grid: string[][], result: 'empty' | 'produced'): void {
  const observations = recent.get(bot) ?? new Map<string, number>();
  const id = key(bot, grid);
  observations.delete(id);
  if (result === 'empty') observations.set(id, Date.now());
  if (observations.size > 32) observations.delete(observations.keys().next().value!);
  recent.set(bot, observations);
}

export function recentlyEmptyCraftGrid(bot: Bot, grid: string[][]): boolean {
  const at = recent.get(bot)?.get(key(bot, grid));
  return at !== undefined && Date.now() - at < lifetimeMs;
}

type GridStack = { type: number; count: number; stackSize?: number };

/** Capacity in the confirmed player slots; grid/cursor contents are not storage. */
export function inventoryRoomFor(bot: Bot, window: {
  inventoryStart: number; inventoryEnd: number; slots: Array<GridStack | null>;
}, stack: GridStack): number {
  let room = 0;
  const max = stack.stackSize ?? bot.registry.items[stack.type]?.stackSize ?? 64;
  for (let slot = window.inventoryStart; slot < window.inventoryEnd; slot++) {
    const item = window.slots[slot];
    if (item === null) room += max;
    else if (item && sameInventoryStack(item, stack)) room += Math.max(0, (item.stackSize ?? max) - item.count);
  }
  return room;
}

/** Personal inputs are recoverable, not carried. Never include slot 0 (preview),
 * armor slots, or the matching slot numbers of a different window. */
export function personalCraftReturn(bot: Bot): { canStart: boolean; text: string } | null {
  const inv = bot.inventory;
  if (bot.currentWindow || inv?.id !== 0 || inv.type !== 'minecraft:inventory'
    || inv.inventoryStart !== 9 || inv.inventoryEnd !== 45 || inv.slots.length < inv.inventoryEnd
    || inv.selectedItem || !inventoryReadConfirmed(bot)) return null;
  const inputs = inv.slots.slice(1, 5).filter((it): it is NonNullable<typeof it> => it != null);
  if (!inputs.length) return null;
  // Share capacity across the four cells. Equal stacks can merge into one
  // empty slot, whereas different components must each reserve their own.
  const free = new Map<string, number>();
  let empty = 0;
  for (let i = inv.inventoryStart; i < inv.inventoryEnd; i++) {
    const it = inv.slots[i];
    if (it === null) { empty++; continue; }
    if (!it || it.count >= it.stackSize) continue;
    const key = inventoryStackKind(it);
    free.set(key, (free.get(key) ?? 0) + it.stackSize - it.count);
  }
  for (const input of inputs) {
    const key = inventoryStackKind(input);
    const max = input.stackSize ?? bot.registry.items[input.type]?.stackSize ?? 64;
    const remaining = (free.get(key) ?? 0) - input.count;
    const slots = remaining < 0 ? Math.ceil(-remaining / max) : 0;
    empty -= slots;
    free.set(key, remaining + slots * max);
  }
  const label = '合成格留有 ' + inputs.map(item => item.name + '×' + item.count).join('、') + '，尚未归包';
  return { canStart: empty >= 0, text: label + (empty >= 0 ? '。执行时先归还，再核对配方'
    : '，背包空间不足。先存放物品腾出 ' + (-empty) + ' 格，再合成') };
}
