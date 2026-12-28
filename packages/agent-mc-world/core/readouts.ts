/**
 * 三份只读读数的渲染:背包、队列、上次没成的几条。
 *
 * 全是**现读现报**,一个字都不改世界、不动队列。放在这里而不是 world.ts 里,是因为
 * 这三份的输入都是纯数据(快照 / 队列状态 / 受阻账),单测直接喂结构就能跑。
 *
 * 措辞与别处同一份来源:背包清单走 `narrateInventory`,队列走 `renderQueue` ——
 * 同一件事两处措辞不同,读起来就像两件事(README「一件事只说一遍」)。
 */
import { REPAIR_FOR_SPACE } from './inventory-organization.ts';
import type { QueueStatus, BlockedRecord } from './executor.ts';
import type { CampStockBook } from './camp-stock.ts';
import { matchItemName, type ChestRecord, type NameRegistry } from './chests.ts';
import {
  classifyItem, ITEM_CATEGORIES, ITEM_CATEGORY_LABELS, meleeWeaponScore, type ItemCategory,
} from './item-categories.ts';
import { renderQueue } from './executor.ts';
import type { GearPiece, GearSlot, ItemStack, WorldSnapshot } from './terrain.ts';
import { enchantSuffix, gearPhrase, itemDisplayLabel, narrateCursor, narrateInventory } from './terrain.ts';
import { zhName } from './names.ts';
import { PLAYER_SLOTS } from './precheck.ts';
import { narrateInventorySync } from './inventory-window-sync.ts';
import { inventoryCursorRecoveryHint } from './inventory-click-sync.ts';
import { itemCustomName, itemEvidenceFields, itemLoreText } from './item-display.ts';
import { carriedItemVariant } from './carried-inventory.ts';
import { nativeFoodId, type FoodValue } from './nutrition.ts';
import { readDurability, readEnchants, type ItemLike, type EnchantRegistry } from './item-facts.ts';

export function emptyPlayerSlots(slots:readonly ({count:number}|null|undefined)[]):number[] {
  return Array.from({ length: 36 }, (_, i) => i + 9).filter(i => !slots[i] || slots[i]!.count <= 0);
}

/** Only the requested cell provides candidate IDs. Never add the old chest,
 * other floors, deposits, equipment or cursor stack to the current bag. */
export function storageCarryReadout(
  history: ReturnType<CampStockBook['recallStorage']>,
  slots: readonly ({ name: string; count: number } | null | undefined)[] | undefined,
  exactId?: string,
) {
  const at = history.requestedAt;
  if (!at) return;
  const ids = new Set<string>();
  if (history.lookup) {
    // A fuzzy phrase or custom display name need not be a material ID.
    if (exactId) ids.add(exactId);
  } else {
    const exact = history.containers.find(r => r.relation === 'exact');
    for (const item of exact?.items ?? []) ids.add(item.id);
    for (const sample of history.lastSelfDeposits) {
      if (typeof sample.item === 'string' && sample.invalidatedAt == null &&
          sample.at.every((n, i) => n === at[i])) ids.add(sample.item);
    }
  }
  if (!ids.size) return;
  if (!slots || slots.length < 45) return null;
  const counts = new Map([...ids].map(id => [id, 0]));
  for (const stack of slots.slice(9, 45)) {
    if (!stack || stack.count === 0) continue;
    if (!stack.name || !Number.isSafeInteger(stack.count) || stack.count < 0) return null;
    if (counts.has(stack.name)) {
      const total = counts.get(stack.name)! + stack.count;
      if (!Number.isSafeInteger(total)) return null;
      counts.set(stack.name, total);
    }
  }
  return {scope:'self' as const, freeSlots:emptyPlayerSlots(slots).length, byId:Object.fromEntries(counts)};
}

/** Both Java numbering schemes refer to the same stack in the player's own inventory. */
export function inventorySlotReadout(
  slots: readonly ((ItemLike & { count: number }) | null | undefined)[],
  query?: string, registry?: (NameRegistry & EnchantRegistry & { foodsByName?: Record<string, FoodValue | undefined> }) | null,
  category?: ItemCategory | 'food',
) {
  const wanted = query?.trim().toLowerCase().replace(/^minecraft:/, '');
  const occupied = slots.slice(9, 45).flatMap((it, index) => {
    if (!it || it.count <= 0) return [];
    if (category === 'food') {
      const id = nativeFoodId(it.name);
      // Some Java registry versions list fish buckets and ominous bottles with nutrition.
      if (id === 'ominous_bottle' || id.endsWith('_bucket') || !((registry?.foodsByName?.[id]?.foodPoints ?? 0) > 0)) return [];
    } else if (category && classifyItem(it, registry).category !== category) return [];
    const displayName = itemCustomName(it);
    if (wanted && !matchItemName(wanted, it.name, registry) && zhName(it.name) !== wanted
      && displayName?.trim().toLowerCase() !== wanted) return [];
    const windowSlot = index + 9;
    const inventorySlot = windowSlot >= 36 ? windowSlot - 36 : windowSlot;
    const variant = carriedItemVariant(it, displayName);
    return [{ windowSlot, inventorySlot, name: it.name, count: it.count,
      ...(variant ? {variant} : {}),
      displayName: displayName ?? null,
      ...(itemLoreText(it).length ? { lore: itemLoreText(it).slice(0, 12) } : {}),
      durability: readDurability(it),
      enchantments: readEnchants(it, registry ?? undefined),
      ...itemEvidenceFields(it) }];
  });
  // Window slots and inventory slots name the same physical stack. Sum each
  // displayed stack once, by base id, before the compact table is projected.
  // A total is not proof that custom variants are interchangeable or expendable.
  const groups = new Map<string,{count:number;stacks:number}>();
  for (const {name,count} of occupied) {
    if (!name || !Number.isSafeInteger(count) || count<=0) continue;
    const line=groups.get(name)??{count:0,stacks:0};
    line.count+=count;line.stacks++;
    groups.set(name,line);
  }
  const multiStackTotals=Object.fromEntries([...groups].filter(([,line])=>line.stacks>1&&Number.isSafeInteger(line.count)));
  const totals=Object.keys(multiStackTotals).length?{multiStackTotals}:{};
  const emptyWindowSlots = emptyPlayerSlots(slots);
  return { protocol: 'agent-mc/inventory-slots/v1', scope: 'self', slotSpace: 'player-window',
    range: [9, 44], filter: query?.trim() || null, ...(category ? { category } : {}), ...totals, occupied,
    emptyWindowSlots, freeSlots: emptyWindowSlots.length,
    note: (totals.multiStackTotals?'multiStackTotals 是本次列出多堆的按物品 ID 合计，含变体，不需再加槽位。':'')+'同一堆有两种编号。要本人随身槽 0–35 用 inventorySlot；要本人窗口槽 9–44 用 windowSlot。容器内槽另查。count 是这堆的实数；若要腾格，移走整堆后复查 freeSlots。'
      + (category === 'food' ? '按当前注册表筛选，含风险食物，未核实服务器组件覆盖。' : '') };
}

const WORN_ORDER: readonly GearSlot[] = ['head', 'chest', 'legs', 'feet'];

export interface RepairableDuplicateSummary {
  name: string;
  damagedCount: number;
  totalCount: number;
}

/**
 * Lists unenchanted, unnamed durability item types that have at least 2
 * damaged copies in the carried inventory and can be safely 2x2 merged.
 */
export function listRepairableDuplicates(inventory: readonly ItemStack[]): RepairableDuplicateSummary[] {
  const counts = new Map<string, { damagedCount: number; totalCount: number }>();
  for (const stack of inventory) {
    if (!stack.durability || stack.durability.max <= 0 || stack.count <= 0) continue;
    if (stack.displayName || (stack.enchantments && stack.enchantments.length > 0)) continue;
    const entry = counts.get(stack.name) ?? { damagedCount: 0, totalCount: 0 };
    entry.totalCount += stack.count;
    if (stack.durability.left < stack.durability.max) entry.damagedCount += stack.count;
    counts.set(stack.name, entry);
  }
  return [...counts.entries()]
    .filter(([, v]) => v.damagedCount >= 2)
    .map(([name, v]) => ({ name, damagedCount: v.damagedCount, totalCount: v.totalCount }))
    .sort((a, b) => b.damagedCount - a.damagedCount || a.name.localeCompare(b.name));
}

/**
 * 背包快照包括槽位占用、物品总量、手持和装备。
 * 首次服务端同步前报告未同步，避免将初始空视图当成空背包。
 */
export function renderBagReadout(s: WorldSnapshot): string {
  if (!s.invSynced) return `[背包] ${narrateInventorySync(s.inventorySync)}`;
  const used = s.inventory.length;
  const held = s.heldItem ? `手里拿着${itemDisplayLabel(s.heldItem, s.heldItemDisplayName)}` : '手里空着';
  const worn = WORN_ORDER
    .map((slot) => s.equipment.find((p) => p.slot === slot))
    .filter((p): p is GearPiece => p !== undefined);
  const off = s.equipment.find((p) => p.slot === 'offhand');
  const repairable = listRepairableDuplicates(s.inventory);
  const lines = [
    `[背包] ${used}/${PLAYER_SLOTS} 格占着,空 ${PLAYER_SLOTS - used} 格。`,
    worn.length > 0 ? `穿着:${worn.map(gearPhrase).join('、')}。` : '身上没穿护甲。',
    `${held}。`,
    off ? `${gearPhrase(off)}。` : '副手空着。',
    narrateCursor(s),
    used > 0 ? `包里:${narrateInventory(s.inventory)}。\n工具物品名:${[...new Set(s.inventory.map((i) => i.name))].join('、')}。` : '包里什么都没有。',
    ...(repairable.length > 0
      ? [`可徒手合修受损重复件:${repairable.map((r) => `${zhName(r.name)}(${r.name})×${r.damagedCount}`).join('、')}（腾格可用 ${REPAIR_FOR_SPACE}，不重排）。`]
      : []),
  ];
  return lines.join('\n');
}

/** Focused stock lookup: current carried items and last observed container contents stay separate. */
export function renderStoredItemReadout(
  s: WorldSnapshot,
  records: readonly ChestRecord[],
  query: string,
  openWindow?: { title: string; items: readonly ItemStack[] } | null,
  registry?: NameRegistry | null,
): { text: string; history: { source: 'container-ledger'; historical: true; dimension: string; matchedContainers: number; locations: {
  at: [number, number, number]; count: number; observedAt: string | null;
}[] } | null } {
  const item = query.trim().toLowerCase().replace(/^minecraft:/, '');
  if (!/^[^\p{Cc}\p{Cf}]{1,64}$/u.test(item)) return { text: '[物资查询] 物品名格式不对。', history: null };
  const normalize = (name: string) => name.trim().toLowerCase().replace(/\s+/gu, ' ');
  const displayMatch = (stack: ItemStack) => stack.displayName !== undefined
    && normalize(stack.displayName) === normalize(item);
  const matches = (stack: ItemStack) => matchItemName(item, stack.name, registry)
    || zhName(stack.name) === item || displayMatch(stack);
  const carriedStacks: ItemStack[] = s.invSynced ? [...s.inventory,
    ...s.equipment.map((piece) => ({ ...piece, count: piece.count ?? 1, durability: piece.durability ?? undefined }))] : [];
  const carried = carriedStacks.filter(matches)
    .reduce((total, stack) => total + stack.count, 0);
  const cursorItem = s.invSynced ? s.cursorItem : null;
  const cursor = cursorItem && matches(cursorItem) ? narrateCursor(s) : '';
  const label = zhName(item);
  const window = s.invSynced ? openWindow : null;
  const currentWindow = window
    ? `当前打开的「${window.title}」里${label}×${window.items.filter(matches)
      .reduce((total, stack) => total + stack.count, 0)}（现读）；`
    : '虚拟大背包等未开窗容器未计入；';
  const ids = [...new Set([...carriedStacks, ...(cursorItem ? [cursorItem] : []), ...(window?.items ?? [])]
    .filter(displayMatch).map((stack) => stack.name))];
  const names = ids.length ? `当前匹配名称的工具物品名:${ids.join('、')}。` : '';
  const found = records.flatMap((record) => {
    if (record.dimension !== s.dimension) return [];
    const count = record.items.filter(matches)
      .reduce((total, stack) => total + stack.count, 0);
    return count > 0 ? [{ record, count }] : [];
  }).sort((a, b) => (b.record.observedAt ?? 0) - (a.record.observedAt ?? 0)
    || Math.hypot(a.record.x - s.position.x, a.record.y - s.position.y, a.record.z - s.position.z)
       - Math.hypot(b.record.x - s.position.x, b.record.y - s.position.y, b.record.z - s.position.z));
  const locations = found.slice(0, 3).map(({ record, count }) => {
    const clock = new Date(record.observedAt ?? NaN);
    return {
      at: [record.x, record.y, record.z] as [number, number, number],
      count, observedAt: Number.isFinite(clock.getTime()) ? clock.toISOString() : null,
    };
  });
  const locationText = locations.map(row => `(${row.at.join(',')}) 上次见到×${row.count}（${row.observedAt ?? '旧档无时间'}）`);
  const carriedText = s.invSynced ? `随身${label}×${carried}。` : `${narrateInventorySync(s.inventorySync)}。`;
  const storageText = locations.length
    ? `本维度容器历史记录：${locationText.join('；')}。到场开窗重查后再取；这些不是随身数量。`
    : `本维度容器账本没记到${label}；不等于其他容器里没有。`;
  return { text: `[物资查询] ${carriedText}${names}${cursor}${currentWindow}${storageText}`,
    history: { source: 'container-ledger', historical: true, dimension: s.dimension, matchedContainers: found.length, locations } };
}

function formatStoredStackBrief(
  stack: ItemStack,
  at: [number, number, number],
): string {
  const parts = [itemDisplayLabel(stack.name, stack.displayName)];
  if (stack.enchantments?.length) {
    parts.push(`(${stack.enchantments.map((e) => `${e.name}${e.level}`).join('·')})`);
  }
  if (stack.durability) parts.push(`${stack.durability.left}/${stack.durability.max}`);
  if (stack.count > 1) parts.push(`×${stack.count}`);
  return `${parts.join(' ')} @(${at.join(',')})`;
}

/** Category-structured warehouse overview across all remembered chests in this dimension. */
export function renderStorageOverviewReadout(
  s: WorldSnapshot,
  records: readonly ChestRecord[],
  categoryFilter?: ItemCategory | null,
  registry?: (NameRegistry & EnchantRegistry) | null,
): { text: string; data: Record<string, unknown> } {
  const dimRecords = records.filter((r) => r.dimension === s.dimension);
  if (dimRecords.length === 0) {
    return {
      text: '[仓储总览] 本维度暂未开过任何储物箱；开箱一次即可自动记入仓储账本。',
      data: {
        protocol: 'agent-mc/storage-overview/v1',
        historical: true,
        dimension: s.dimension,
        containerCount: 0,
        category: categoryFilter ?? 'all',
        byCategory: {},
      },
    };
  }
  type StoredEntry = { stack: ItemStack; at: [number, number, number]; observedAt: number | null; score: number };
  const buckets = new Map<ItemCategory, StoredEntry[]>();
  for (const cat of ITEM_CATEGORIES) buckets.set(cat, []);
  for (const rec of dimRecords) {
    const at: [number, number, number] = [rec.x, rec.y, rec.z];
    const observedAt = Number.isFinite(rec.observedAt) ? rec.observedAt! : null;
    for (const stack of rec.items) {
      if (!stack || stack.count <= 0) continue;
      const cls = classifyItem(stack, registry);
      if (categoryFilter && cls.category !== categoryFilter) continue;
      buckets.get(cls.category)!.push({ stack, at, observedAt, score: meleeWeaponScore(stack, registry) });
    }
  }

  const targetCats = categoryFilter ? [categoryFilter] : ITEM_CATEGORIES;
  const sections: string[] = [];
  const byCategory: Record<string, unknown> = {};

  for (const cat of targetCats) {
    const entries = buckets.get(cat)!;
    const label = ITEM_CATEGORY_LABELS[cat];
    if (cat === 'weapon_gear' || cat === 'tool' || cat === 'special') {
      entries.sort((a, b) => b.score - a.score
        || Number(Boolean(b.stack.enchantments?.length || b.stack.displayName))
           - Number(Boolean(a.stack.enchantments?.length || a.stack.displayName))
        || b.stack.count - a.stack.count
        || a.stack.name.localeCompare(b.stack.name));
      byCategory[cat] = entries.slice(0, 32).map((e) => ({
        name: e.stack.name,
        label: itemDisplayLabel(e.stack.name, e.stack.displayName),
        count: e.stack.count,
        durability: e.stack.durability ?? null,
        enchantments: e.stack.enchantments ?? [],
        at: e.at,
      }));
      if (entries.length) {
        const shown = entries.slice(0, 12).map((e) => formatStoredStackBrief(e.stack, e.at)).join('；');
        const more = entries.length > 12 ? `；…共 ${entries.length} 件` : '';
        sections.push(`[${label}] ${shown}${more}`);
      } else if (categoryFilter) {
        sections.push(`[${label}] 仓库账本暂未记到此类物品`);
      }
    } else {
      const grouped = new Map<string, { total: number; chests: Map<string, { at: [number, number, number]; count: number }> }>();
      for (const e of entries) {
        let g = grouped.get(e.stack.name);
        if (!g) { g = { total: 0, chests: new Map() }; grouped.set(e.stack.name, g); }
        g.total += e.stack.count;
        const key = e.at.join(',');
        const prev = g.chests.get(key);
        g.chests.set(key, { at: e.at, count: (prev?.count ?? 0) + e.stack.count });
      }
      const rows = [...grouped.entries()].sort((a, b) => b[1].total - a[1].total || a[0].localeCompare(b[0]));
      byCategory[cat] = rows.slice(0, 32).map(([name, info]) => ({
        name,
        label: zhName(name),
        total: info.total,
        locations: [...info.chests.values()].sort((a, b) => b.count - a.count).slice(0, 3),
      }));
      if (rows.length) {
        const shown = rows.slice(0, 10).map(([name, info]) => {
          const topCoords = [...info.chests.values()].sort((a, b) => b.count - a.count).slice(0, 2)
            .map((c) => `(${c.at.join(',')})×${c.count}`).join('/');
          return `${zhName(name)}×${info.total}[${topCoords}]`;
        }).join('、');
        const more = rows.length > 10 ? ` 等 ${rows.length} 种` : '';
        sections.push(`[${label}] ${shown}${more}`);
      } else if (categoryFilter) {
        sections.push(`[${label}] 仓库账本暂未记到此类物品`);
      }
    }
  }

  const header = `[仓储总览] 本维度已记 ${dimRecords.length} 口箱子（按分类上次开窗记录，到场开窗重查后再取）：`;
  const body = sections.length ? `${header}\n${sections.join('\n')}` : `${header}\n暂无已记录物品。`;
  return {
    text: body,
    data: {
      protocol: 'agent-mc/storage-overview/v1',
      historical: true,
      dimension: s.dimension,
      containerCount: dimRecords.length,
      category: categoryFilter ?? 'all',
      byCategory,
    },
  };
}

/** Notice when remembered chests hold a clearly stronger melee weapon than what is currently carried. */
export function strongerStoredWeaponHint(
  s: WorldSnapshot,
  records: readonly ChestRecord[],
  registry?: (NameRegistry & EnchantRegistry) | null,
): string | null {
  if (!s.invSynced) return null;
  const carried: ItemStack[] = [
    ...s.inventory,
    ...s.equipment.map((p) => ({ ...p, count: p.count ?? 1, durability: p.durability ?? undefined })),
  ];
  const bestCarriedScore = carried.reduce((best, stack) => Math.max(best, meleeWeaponScore(stack, registry)), 0);
  let bestStored: { score: number; stack: ItemStack; record: ChestRecord } | null = null;
  for (const rec of records) {
    if (rec.dimension !== s.dimension) continue;
    for (const stack of rec.items) {
      if (!stack || stack.count <= 0) continue;
      if (stack.durability && stack.durability.left <= 3) continue;
      const score = meleeWeaponScore(stack, registry);
      if (score < 500 || score <= bestCarriedScore + 80) continue;
      if (!bestStored || score > bestStored.score) bestStored = { score, stack, record: rec };
    }
  }
  if (!bestStored) return null;
  const label = itemDisplayLabel(bestStored.stack.name, bestStored.stack.displayName);
  return `[装备提醒] 仓库有更强武器：${label} 在 (${bestStored.record.x},${bestStored.record.y},${bestStored.record.z})（查全仓装备用 mc_bag {"detail":"storage","category":"weapon_gear"}）。`;
}

/** 背包接近满时，把容器账本中的槽位读数和距离带给收纳决策。 */
export function renderStorageReadout(s: WorldSnapshot, records: readonly ChestRecord[]): string | null {
  if (!s.invSynced || s.inventory.length < PLAYER_SLOTS - 12) return null;
  const free = PLAYER_SLOTS - s.inventory.length;
  if (free === 0 && s.cursorItem)
    return `[收纳事务] 背包已满，先处理光标再合成、整理或从槽位丢弃。 ${inventoryCursorRecoveryHint(s.cursorItem)}`;
  const cache = '有箱或能现场合成时，可在安全且返程顺路的位置设周转箱，核对存入后登记位置。';
  if (records.length === 0) return free <= 2
    ? `[收纳事务] 随身只余 ${free} 格，本世界暂无箱账。${cache}` : null;
  const ordered = [...records].sort((a, b) =>
    Math.hypot(a.x - s.position.x, a.y - s.position.y, a.z - s.position.z)
    - Math.hypot(b.x - s.position.x, b.y - s.position.y, b.z - s.position.z));
  const nearest = ordered.slice(0, 2);
  const withSpace = ordered.find((r) => r.usedSlots < r.slots);
  const nearbyWithSpace = ordered.find((r) => r.usedSlots < r.slots
    && Math.hypot(r.x - s.position.x, r.y - s.position.y, r.z - s.position.z) <= 16);
  if (withSpace && !nearest.includes(withSpace)) nearest.push(withSpace);
  const count = records.filter((r) => r.usedSlots >= r.slots).length;
  const shown = nearest.map((r) => {
    const distance = Math.round(Math.hypot(r.x - s.position.x, r.y - s.position.y, r.z - s.position.z));
    return `(${r.x},${r.y},${r.z}) ${r.usedSlots}/${r.slots} 格,直线 ${distance} 格`;
  }).join('；');
  const merge = free <= 2 ? ordered
    .filter((r) => r.slots > 0 && r.usedSlots >= r.slots
      && Math.hypot(r.x - s.position.x, r.y - s.position.y, r.z - s.position.z) <= 8)
    .flatMap((r) => s.inventory.flatMap((held) => {
      // 只建议常规可堆叠物品；物品组件未保存在仓储摘要里，最终仍须以开窗回执核对。
      if (held.count <= 1 || held.enchantments?.length || held.displayName) return [];
      const match = r.items.find((stored) => stored.name === held.name
        && stored.count > 0 && stored.count < 64 && !stored.enchantments?.length && !stored.displayName);
      return match ? [{ r, held }] : [];
    }))[0] : undefined;
  const rescue = merge
    ? ` [收纳事务] 随身只余 ${free} 格。满箱也可能并堆：可先试把${zhName(merge.held.name)}×${merge.held.count}存进` +
      `(${merge.r.x},${merge.r.y},${merge.r.z})，开窗确认净减少后再继续；不要拿弓、盔甲等不可堆叠装备撞满箱。`
    : free <= 2 && !nearbyWithSpace
      ? ` [收纳事务] 随身只余 ${free} 格，附近已知箱子没有可确认的空位或并堆目标。${cache}若材料不足或去旧仓的路线已失败，可保留物资并改做不依赖空格的事。`
      : '';
  return `[仓储账] 本维度记过 ${records.length} 口容器,上次占满 ${count} 口；${shown}。槽位是上次开窗读数,到场需重查。${rescue}`;
}

/** 背包读数的指纹:一轮一答闸按它判「这一份读数变没变」(见 round.ts) */
export function bagStamp(s: WorldSnapshot | null): string {
  if (!s) return 'nobot';
  if (!s.invSynced) return `nosync:${s.inventorySync?.phase ?? 'initial'}:${s.inventorySync?.reason ?? ''}`;
  return [
    s.inventory.length,
    [...s.inventory].map((i) => `${i.name}:${i.displayName ?? ''}${enchantSuffix(i.enchantments)}`
      + `${i.durability ? `:${i.durability.left}/${i.durability.max}` : ''}×${i.count}`).sort().join(','),
    `${s.heldItem ?? 'bare'}:${s.heldItemDisplayName ?? ''}`,
    narrateCursor(s),
    [...s.equipment].map((p) => `${p.slot}:${p.name}:${p.displayName ?? ''}`).sort().join(','),
  ].join('|');
}

export function liveQueueSample(q: QueueStatus, observedAt: number): import('../src/contracts/host.ts').LiveQueueSample {
  const r = q.running;
  return { observedAt, running: r ? {
    id: r.id, stepIndex: r.stepIndex, stepCount: r.stepCount, skill: r.skill,
    ...(r.nextSkill ? {nextSkill:r.nextSkill} : {}),
    elapsedMs: r.elapsedMs, taskElapsedMs: r.taskElapsedMs, pos: r.pos, count: r.count,
    ...(r.travel ? { travel: r.travel } : {}),
  } : null, waiting: q.waiting.map(({ id, skill, nextSkill, destination }) => ({ id, ...(skill ? { skill } : {}),
    ...(nextSkill ? {nextSkill} : {}),
    ...(skill==='goto' && destination ? {destination:[...destination]} : {}) })), hold: q.hold ?? null };
}

export const TASK_DELIVERY_HINT = '任务会继续，终态由事件流送达。无新需求可结束本轮，无需轮询或重交。';

/** Repeat only volatile progress, never "nothing changed" just because IDs match. */
export function renderQueueProgress(q: QueueStatus, method?: { id: number } | null): string {
  const r = q.running;
  const parts = [r
    ? '执行中 #' + r.id + ' ' + clip(r.step || r.skill || r.label || '当前步骤', 90) + '（' + (r.stepIndex+1) + '/' + r.stepCount + '，本步 ' + Math.floor(r.elapsedMs/1000) + 's）'
      + (r.pos ? ' 位置 (' + [r.pos.x,r.pos.y,r.pos.z].join(', ') + ')' : '')
      + (r.count ? ' 进度 ' + r.count.done + '/' + r.count.total : '')
    : '没有执行中的队列任务'];
  if (method) parts.push('方法 #' + method.id + ' 仍在运行');
  if (q.hold) parts.push('身体占用 ' + clip(q.hold, 60));
  if (q.waiting.length) parts.push('等待 ' + q.waiting.slice(0,6).map(t => '#'+t.id).join('、')
    + (q.waiting.length > 6 ? ' 等 ' + q.waiting.length + ' 项' : ''));
  return '[队列现读] ' + parts.join('；') + (r ? '。' + TASK_DELIVERY_HINT : '。');
}

export interface TaskReadout {
  at: string;
  kind: string;
  taskId?: number;
  text: string;
  steps?: Array<{ step: number; why: string | null; detail?: {text:string; chars:number; truncated:boolean} }>;
}

/** Current progress stays separate from historical terminal evidence. */
export function renderQueueReadout(
  q: QueueStatus,
  last: TaskReadout | null,
  detail: 'summary' | 'full' = 'summary',
  method?: { id: number; name: string } | null,
): string {
  const body = [`[队列] ${renderQueue(q)}`, renderLastTaskReadout(last, detail)].join('\n');
  const methodLine = method ? `\n[自主方法] #${method.id}「${method.name}」仍在运行；它会按代码继续提交后续动作，mc_script可查结果或取消。` : '';
  if (detail === 'full' || body.length + methodLine.length <= 2200) return body + methodLine;
  const pointer = last?.taskId !== undefined
    ? `\n完整原文：mc_queue {"taskId":${last.taskId}}（已省略过长摘要，按需复查）。`
    : '\n…（已按默认摘要预算截断，可用 mc_queue {"detail":"full"} 复查）。';
  return clip(body, 2200 - methodLine.length - pointer.length) + pointer + methodLine;
}

function clip(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/u, '') + '…';
}

/** The exact receipt remains available on demand; no model-generated rewrite. */
export function renderLastTaskReadout(last: TaskReadout | null, detail: 'summary' | 'full' = 'summary'): string {
  if (!last) return '[最近一单] 这一场还没有跑完过任何一单。';
  if (detail === 'full') return `[历史终态原文] ${last.at} ${last.text}`;
  if (last.taskId === undefined) {
    return last.text.length <= 1800 ? `[历史终态原文] ${last.at} ${last.text}`
      : `[历史终态摘要] ${last.at} ${clip(last.text, 1800)}\n完整原文：mc_queue {"detail":"full"}。`;
  }
  const head = clip(last.text.split('\n')[0], 240);
  const cause = last.steps?.find(step => step.why)?.why;
  const results = last.steps?.filter(step => step.detail?.text && !head.includes(step.detail.text)) ?? [];
  return `[最近一单，历史终态] ${last.at} 任务#${last.taskId} ${last.kind}: ${head}`
    + (cause && !head.includes(cause) ? `\n[原因摘要] ${clip(cause, 160)}` : '')
    + results.slice(-2).map(step => `\n[第${step.step}步原生回执摘要] ${clip(step.detail!.text, 240)}`).join('')
    + (results.length > 2 ? `\n另有 ${results.length-2} 步结果未展开。` : '')
    + `\n完整原文：mc_queue {"taskId":${last.taskId}}（本场保留最近 64 个任务；不是当前现场）。`;
}

/** 队列读数的指纹。**不含时钟** —— 已跑多少秒每次都在变,进了指纹这道闸等于不存在 */
export function queueStamp(q: QueueStatus, lastAt: number | null): string {
  const r = q.running;
  return [
    r ? `${r.id}:${r.stepIndex}/${r.stepCount}:${r.count ? `${r.count.done}/${r.count.total}` : '-'}` : 'idle',
    q.waiting.map((w) => w.id).join(','),
    q.hold ?? '-',
    lastAt ?? '-',
  ].join('|');
}

/**
 * 最近几条没做成的记录:时刻、任务、步、原文原因。
 *
 * 只搬账本上已有的字,一个字不改写、不归因、不给建议(worlds-report-facts)。
 * 「同一类撞了几次」那件事另有头条在终态回执里报,这里不重复。
 */
export function renderBlockedReadout(records: readonly BlockedRecord[], clock: (ms: number) => string): string {
  if (records.length === 0) return '[上次没成] 这一场还没有记到受阻的步。';
  const lines = records.map((r) => `${clock(r.at)} ${r.task}${r.step ? ` ${r.step}` : ''}:${r.why}`);
  return `[上次没成] 最近 ${records.length} 条(新的在前):\n${lines.join('\n')}`;
}

/** 受阻读数的指纹:最新那一条的时刻 + 条数,两者都没动就是同一份读数 */
export function blockedStamp(records: readonly BlockedRecord[]): string {
  return `${records.length}|${records[0]?.at ?? '-'}`;
}
