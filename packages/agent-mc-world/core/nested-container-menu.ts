import type { Bot } from 'mineflayer';
import { itemCustomName, itemLoreText } from './item-display.ts';
import { windowTitleText } from './nbt-text.mjs';
import { spendingRisk, type WindowSlotReadout } from './window-readout.ts';
import { invCount, invCountIn, playerInvIn, type InvItem, type InvPred } from './inventory.ts';
import { checkAbort, sleep, type SkillContext } from './skill-context.ts';
import { zhName } from './names.ts';

export interface NestedSubContainerEntry {
  slot: number;
  id: string;
  name: string;
  lore: string[];
  used: number | null;
  capacity: number | null;
  empty: boolean;
  full: boolean;
  pageIndex: number | null;
}

export interface NestedContainerMenu {
  title: string | null;
  containerSlots: number;
  entries: NestedSubContainerEntry[];
  infoSlots: Array<{ slot: number; id: string; name: string | null; lore: string[] }>;
}

export interface NestedSightedMatch {
  entry: NestedSubContainerEntry;
  childTitle: string | null;
  childSlots: number;
  slot: number;
  id: string;
  displayName: string | null;
  count: number;
  globalSlot: number | null;
}

const SUB_CONTAINER_ICON_IDS = new Set([
  'chest',
  'trapped_chest',
  'ender_chest',
  'barrel',
]);

const HELPER_ICON_IDS = new Set([
  'writable_book',
  'written_book',
  'book',
  'enchanted_book',
  'paper',
  'map',
  'filled_map',
  'compass',
  'clock',
  'arrow',
  'spectral_arrow',
  'tipped_arrow',
  'barrier',
  'light',
  'structure_void',
  'painting',
  'item_frame',
  'glow_item_frame',
  'hopper',
  'cauldron',
  'anvil',
  'name_tag',
]);

export function isSubContainerIconId(rawId: string): boolean {
  const id = rawId.replace(/^minecraft:/, '');
  return SUB_CONTAINER_ICON_IDS.has(id) || /(?:^|_)shulker_box$/u.test(id);
}

function isFillerGlassPane(id: string, name: string | null, lore: readonly string[]): boolean {
  const clean = id.replace(/^minecraft:/, '');
  return !name && lore.length === 0 && /(?:^|_)glass_pane$/u.test(clean);
}

function isHelperSlot(id: string, name: string | null, lore: readonly string[]): boolean {
  const clean = id.replace(/^minecraft:/, '');
  if (isFillerGlassPane(clean, name, lore)) return true;
  if (/(?:^|_)(?:wall_)?(?:hanging_)?sign$/u.test(clean)) return true;
  if (/(?:^|_)glass_pane$/u.test(clean) && Boolean(name || lore.length > 0)) return true;
  return HELPER_ICON_IDS.has(clean) && Boolean(name || lore.length > 0);
}

function parseOccupancy(label: string, lore: readonly string[]): { used: number | null; capacity: number | null } {
  const text = [label, ...lore].join(' ');
  // Match "54/54格", "0/27", "占用 5/54" while avoiding "第1/10页" or "1/10页".
  for (const m of text.matchAll(/(?<!第\s*)(\d{1,4})\s*\/\s*(\d{1,4})(?!\s*页)/gu)) {
    const used = Number(m[1]);
    const cap = Number(m[2]);
    if (Number.isSafeInteger(used) && Number.isSafeInteger(cap) && cap > 0 && cap % 9 === 0 && used <= cap) {
      return { used, capacity: cap };
    }
  }
  return { used: null, capacity: null };
}

function parsePageIndex(label: string, lore: readonly string[]): number | null {
  const text = [label, ...lore].join(' ');
  const m = /第\s*([1-9]\d{0,2})\s*页|\bpage\s*([1-9]\d{0,2})\b/iu.exec(text);
  if (!m) return null;
  const n = Number(m[1] ?? m[2]);
  return Number.isSafeInteger(n) && n >= 1 ? n : null;
}

/**
 * Detect when an opened container window is a server nested sub-container directory
 * (e.g. a chest containing multiple named chest/barrel/shulker_box icons representing pages or categories).
 * Never triggers on ordinary storage chests holding unnamed stackable chests.
 */
export function detectNestedContainerMenu(win: {
  title?: unknown;
  inventoryStart?: number;
  slots?: Array<any>;
} | null | undefined): NestedContainerMenu | null {
  if (!win || !Array.isArray(win.slots)) return null;
  const end = Number.isInteger(win.inventoryStart) && (win.inventoryStart as number) > 0
    ? (win.inventoryStart as number)
    : 0;
  if (end <= 0) return null;

  const entries: NestedSubContainerEntry[] = [];
  const infoSlots: Array<{ slot: number; id: string; name: string | null; lore: string[] }> = [];
  let occupied = 0;
  let nonFiller = 0;
  let helperCount = 0;

  for (let slot = 0; slot < end; slot++) {
    const item = win.slots[slot];
    if (!item || !item.name || item.name === 'air') continue;
    occupied++;
    const name = itemCustomName(item);
    const lore = itemLoreText(item).slice(0, 8);
    if (isFillerGlassPane(item.name, name, lore)) {
      helperCount++;
      continue;
    }
    nonFiller++;
    if (isSubContainerIconId(item.name) && (name || lore.length > 0)) {
      const label = name ?? lore[0] ?? item.name;
      const { used, capacity } = parseOccupancy(label, lore);
      entries.push({
        slot,
        id: item.name,
        name: label,
        lore,
        used,
        capacity,
        empty: used !== null && used === 0,
        full: used !== null && capacity !== null && used >= capacity,
        pageIndex: parsePageIndex(label, lore),
      });
      continue;
    }
    if (isHelperSlot(item.name, name, lore)) {
      helperCount++;
      infoSlots.push({ slot, id: item.name, name, lore });
    }
  }

  if (entries.length < 2) return null;
  const allAccounted = entries.length + helperCount === occupied;
  const dominant = entries.length >= 3 && nonFiller > 0 && entries.length / nonFiller >= 0.75;
  if (!allAccounted && !dominant) return null;

  return {
    title: windowTitleText(win.title) || null,
    containerSlots: end,
    entries,
    infoSlots,
  };
}

export function formatNestedContainerMenuHint(
  menu: NestedContainerMenu,
  at?: { x: number; y: number; z: number } | null,
): string {
  const sample = menu.entries.slice(0, 10)
    .map(e => `#${e.slot}「${e.name}」`)
    .join('、') + (menu.entries.length > 10 ? `等 ${menu.entries.length} 项` : '');
  const useStep = at ? `{"skill":"use","at":[${at.x},${at.y},${at.z}]},` : '';
  return `检测到嵌套子箱菜单（共 ${menu.entries.length} 个子容器入口：${sample}）。`
    + (at
      ? `取放物资可直接对 [${at.x},${at.y},${at.z}] 用 take/stow（会自动翻查非空/未满子箱）；`
      : '')
    + `也可显式进子箱：mc_do {"steps":[${useStep}{"skill":"menu_click","slot":${menu.entries[0]!.slot}}]}（或按名称 {"skill":"menu_click","name":"${menu.entries[0]!.name.split(/\s+/)[0]}"}），`
    + '子窗口打开后同批可继续接 {"skill":"take","from":"open","item":"<物品id>","count":1}、{"skill":"stow","into":"open",...} 或下一级 menu_click，用完 {"skill":"menu_close"}';
}

const MAX_NESTED_SUBCONTAINERS = 10;

function hasSlotRisk(entry: NestedSubContainerEntry): boolean {
  const slotView: WindowSlotReadout = {
    slot: entry.slot,
    id: entry.id,
    count: 1,
    name: entry.name,
    lore: entry.lore,
  };
  return spendingRisk(slotView) !== null;
}

async function waitForChildWindow(
  bot: Bot,
  parentWin: NonNullable<Bot['currentWindow']>,
  ctx: SkillContext,
): Promise<NonNullable<Bot['currentWindow']> | null> {
  const switchDeadline = Date.now() + 1_200;
  while (Date.now() < switchDeadline && bot.currentWindow === parentWin) {
    checkAbort(ctx);
    await sleep(60);
  }
  const child = bot.currentWindow;
  if (!child || child === parentWin) return null;
  const end = Number.isInteger(child.inventoryStart) && child.inventoryStart > 0
    ? child.inventoryStart
    : child.slots?.length ?? 0;
  const fillDeadline = Date.now() + 450;
  while (Date.now() < fillDeadline && bot.currentWindow === child) {
    const hasAny = end > 0 && child.slots.slice(0, end).some(s => s != null && s.name !== 'air');
    if (hasAny) break;
    checkAbort(ctx);
    await sleep(50);
  }
  return bot.currentWindow === child ? child : null;
}

function findBackSlot(win: NonNullable<Bot['currentWindow']>): number | null {
  const end = Number.isInteger(win.inventoryStart) && win.inventoryStart > 0 ? win.inventoryStart : 0;
  for (let i = 0; i < end; i++) {
    const it = win.slots?.[i];
    if (!it || !it.name || it.name === 'air') continue;
    const name = itemCustomName(it) ?? '';
    if (/^(?:返回|上一页|上一级|回到目录|back|return)$/iu.test(name.replace(/§./gu, '').trim())) {
      return i;
    }
  }
  return null;
}

export async function takeFromNestedContainerMenu(options: {
  bot: Bot;
  initialOuter: NonNullable<Bot['currentWindow']>;
  reopenOuter: () => Promise<NonNullable<Bot['currentWindow']>>;
  menu: NestedContainerMenu;
  requestedItem: string;
  pred: InvPred;
  want: number;
  ctx: SkillContext;
}): Promise<{
  notMenu: boolean;
  took: number;
  taken: Map<string, number>;
  visitedLabels: string[];
  sightedMatches: NestedSightedMatch[];
  readOnlyChild: boolean;
}> {
  const { bot, reopenOuter, menu, requestedItem, pred, want, ctx } = options;
  let outer: NonNullable<Bot['currentWindow']> | null = options.initialOuter;
  const taken = new Map<string, number>();
  const visitedLabels: string[] = [];
  const sightedMatches: NestedSightedMatch[] = [];
  let took = 0;
  let readOnlyChild = false;

  const cleanReq = requestedItem.replace(/^minecraft:/, '').toLowerCase();
  const zhReq = zhName(cleanReq).toLowerCase();
  const candidates = menu.entries
    .filter(e => !e.empty && !hasSlotRisk(e))
    .sort((a, b) => {
      const aText = `${a.name} ${a.lore.join(' ')}`.toLowerCase();
      const bText = `${b.name} ${b.lore.join(' ')}`.toLowerCase();
      const aHit = Number(aText.includes(cleanReq) || (zhReq.length >= 1 && aText.includes(zhReq)));
      const bHit = Number(bText.includes(cleanReq) || (zhReq.length >= 1 && bText.includes(zhReq)));
      return bHit - aHit || a.slot - b.slot;
    })
    .slice(0, MAX_NESTED_SUBCONTAINERS);

  for (let idx = 0; idx < candidates.length && took < want; idx++) {
    checkAbort(ctx);
    const entry = candidates[idx]!;
    if (!outer || bot.currentWindow !== outer) {
      if (bot.currentWindow) {
        const backSlot = findBackSlot(bot.currentWindow);
        if (backSlot !== null && typeof bot.clickWindow === 'function') {
          const prev = bot.currentWindow;
          await bot.clickWindow(backSlot, 0, 0);
          const returned = await waitForChildWindow(bot, prev, ctx);
          if (returned && detectNestedContainerMenu(returned)) {
            outer = returned;
          }
        }
      }
      if (!outer || bot.currentWindow !== outer) {
        if (bot.currentWindow) {
          bot.closeWindow(bot.currentWindow);
          await sleep(180);
        }
        checkAbort(ctx);
        outer = await reopenOuter();
      }
    }

    if (typeof bot.clickWindow !== 'function') break;
    await bot.clickWindow(entry.slot, 0, 0);
    const child = await waitForChildWindow(bot, outer, ctx);
    if (!child) {
      // If clicking picked the icon onto the cursor instead of opening a child GUI,
      // put it straight back and abort nested traversal safely.
      if (bot.currentWindow === outer && outer.selectedItem) {
        await bot.clickWindow(entry.slot, 0, 0).catch(() => {});
      }
      if (idx === 0) {
        return { notMenu: true, took: 0, taken, visitedLabels, sightedMatches, readOnlyChild: false };
      }
      break;
    }

    visitedLabels.push(entry.name);
    const childTitle = windowTitleText(child.title) || null;
    const childEnd = Number.isInteger(child.inventoryStart) && child.inventoryStart > 0
      ? child.inventoryStart
      : 0;
    if (childEnd <= 0 || child.inventoryEnd <= childEnd) continue;

    const childView = playerInvIn(bot, child);
    for (let source = 0; source < childEnd && took < want && bot.currentWindow === child; source++) {
      checkAbort(ctx);
      const stack = child.slots[source] as InvItem | null | undefined;
      if (!stack || !stack.name || stack.name === 'air' || !pred(stack.name, stack)) continue;
      const pageIdx = entry.pageIndex;
      const globalSlot = pageIdx !== null && childEnd > 0 ? (pageIdx - 1) * childEnd + source + 1 : null;
      sightedMatches.push({
        entry,
        childTitle,
        childSlots: childEnd,
        slot: source,
        id: stack.name,
        displayName: itemCustomName(stack),
        count: stack.count,
        globalSlot,
      });

      const n = Math.min(stack.count, want - took);
      const beforeViewN = invCountIn(childView, name => name === stack.name);
      const beforeBotN = invCount(bot, name => name === stack.name);

      try {
        if (typeof bot.transfer === 'function') {
          await bot.transfer({
            window: child,
            itemType: stack.type,
            metadata: stack.metadata ?? null,
            count: n,
            sourceStart: source,
            sourceEnd: source + 1,
            destStart: childEnd,
            destEnd: child.inventoryEnd,
          });
        } else {
          await bot.clickWindow(source, 0, 1);
        }
      } catch {
        // Plugin GUIs often cancel cursor pickup on InventoryClickEvent while either
        // transferring directly on click or blocking drag withdrawal. Clean any held cursor below.
      }
      await sleep(120);
      if (bot.currentWindow === child && child.selectedItem) {
        await bot.clickWindow(source, 0, 0).catch(() => {});
        await sleep(60);
      }

      let moved = Math.max(
        invCountIn(childView, name => name === stack.name) - beforeViewN,
        invCount(bot, name => name === stack.name) - beforeBotN,
      );

      // Fallback for click-to-withdraw GUIs that require shift-click (mode=1) for full stack / single item:
      if (moved <= 0 && bot.currentWindow === child && !child.selectedItem && (n >= stack.count || stack.count === 1)) {
        try {
          await bot.clickWindow(source, 0, 1);
          await sleep(150);
          if (bot.currentWindow === child && child.selectedItem) {
            await bot.clickWindow(source, 0, 0).catch(() => {});
          }
        } catch { /* ignore */ }
        moved = Math.max(
          invCountIn(childView, name => name === stack.name) - beforeViewN,
          invCount(bot, name => name === stack.name) - beforeBotN,
        );
      }

      if (moved > 0) {
        took += moved;
        taken.set(stack.name, (taken.get(stack.name) ?? 0) + moved);
      } else {
        readOnlyChild = true;
        break;
      }
    }

    // If we found the exact item in a read-only display panel, stop immediately and report its exact page & slot.
    if (readOnlyChild && sightedMatches.length > 0 && took === 0) {
      break;
    }
  }

  return {
    notMenu: false,
    took,
    taken,
    visitedLabels,
    sightedMatches,
    readOnlyChild,
  };
}

export async function stowToNestedContainerMenu(options: {
  bot: Bot;
  initialOuter: NonNullable<Bot['currentWindow']>;
  reopenOuter: () => Promise<NonNullable<Bot['currentWindow']>>;
  menu: NestedContainerMenu;
  pred: InvPred;
  want: number;
  ctx: SkillContext;
}): Promise<{
  notMenu: boolean;
  deposited: number;
  visitedLabels: string[];
  readOnlyChild: boolean;
}> {
  const { bot, reopenOuter, menu, pred, want, ctx } = options;
  let outer: NonNullable<Bot['currentWindow']> | null = options.initialOuter;
  const visitedLabels: string[] = [];
  let deposited = 0;
  let readOnlyChild = false;

  const candidates = menu.entries
    .filter(e => !e.full && !hasSlotRisk(e))
    .sort((a, b) => a.slot - b.slot)
    .slice(0, MAX_NESTED_SUBCONTAINERS);

  for (let idx = 0; idx < candidates.length && deposited < want; idx++) {
    checkAbort(ctx);
    const entry = candidates[idx]!;
    if (!outer || bot.currentWindow !== outer) {
      if (bot.currentWindow) {
        bot.closeWindow(bot.currentWindow);
        await sleep(180);
      }
      checkAbort(ctx);
      outer = await reopenOuter();
    }
    if (typeof bot.clickWindow !== 'function') break;
    await bot.clickWindow(entry.slot, 0, 0);
    const child = await waitForChildWindow(bot, outer, ctx);
    if (!child) {
      if (bot.currentWindow === outer && outer.selectedItem) {
        await bot.clickWindow(entry.slot, 0, 0).catch(() => {});
      }
      if (idx === 0) return { notMenu: true, deposited: 0, visitedLabels, readOnlyChild: false };
      break;
    }

    visitedLabels.push(entry.name);
    const childEnd = Number.isInteger(child.inventoryStart) && child.inventoryStart > 0
      ? child.inventoryStart
      : 0;
    if (childEnd <= 0 || child.inventoryEnd <= childEnd) continue;

    const childView = playerInvIn(bot, child);
    while (deposited < want && bot.currentWindow === child) {
      checkAbort(ctx);
      const it = childView.items().find(i => pred(i.name, i));
      if (!it) break;
      const n = Math.min(it.count, want - deposited);
      const beforeViewN = invCountIn(childView, name => name === it.name);
      try {
        if (typeof bot.transfer === 'function') {
          await bot.transfer({
            window: child,
            itemType: it.type,
            metadata: it.metadata ?? null,
            count: n,
            sourceStart: it.slot,
            sourceEnd: it.slot + 1,
            destStart: 0,
            destEnd: childEnd,
          });
        } else {
          await bot.clickWindow(it.slot, 0, 1);
        }
      } catch { /* ignore plugin cancellations */ }
      await sleep(120);
      if (bot.currentWindow === child && child.selectedItem) {
        await bot.clickWindow(it.slot, 0, 0).catch(() => {});
        await sleep(60);
      }
      const moved = beforeViewN - invCountIn(childView, name => name === it.name);
      if (moved > 0) {
        deposited += moved;
      } else {
        readOnlyChild = true;
        break;
      }
    }
    if (readOnlyChild && deposited === 0) break;
  }

  return { notMenu: false, deposited, visitedLabels, readOnlyChild };
}

