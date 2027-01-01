/**
 * 按维度与坐标保存容器上次读取的内容，供容器选择、快照和蓝图材料统计使用。
 * 炉子另外记录槽位与预计完成时间；工作站记录放置时刻。
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { MaterialStockSample, PersonalDepositHint } from './goal-materials.ts';
import type { OwnershipKind } from './spatial-contracts.ts';
import type { ItemStack } from './terrain.ts';
import { isStoredMealCandidate, RISKY_FOODS, SPECIAL_FOODS, type FoodValue } from './nutrition.ts';

import { CHEST_BLOCKS, FURNACE_BLOCKS } from './block-facilities.ts';
export { CHEST_BLOCKS, FURNACE_BLOCKS } from './block-facilities.ts';

const CHEST_KINDS = new Set<string>(CHEST_BLOCKS);

/** 炉子槽位与预计完成时间的上次读数；未开窗时不持续同步。 */
interface FurnaceState {
  input: ItemStack | null;
  fuel: ItemStack | null;
  output: ItemStack | null;
  /** 下料(或最近一次读到槽位)的时刻 */
  loadedAt: number;
  /** 预计完成时间；null 表示未记录预计时间。 */
  expectedDoneAt: number | null;
  /** 到期事件已经发过,不重复发 */
  notified?: boolean;
}

export interface ChestRecord {
  x: number;
  y: number;
  z: number;
  dimension: string;
  /** Server AND native world namespace. Absent on legacy records; never inferred on load. */
  realm?: string;
  items: ItemStack[];
  usedSlots: number;
  slots: number;
  /** Last actual window contents observation; older saved records may lack this. */
  observedAt?: number;
  /** 方块名;旧档案没有这个字段,读档按 chest 兜底 */
  name?: string;
  /** 我们自己放下的时刻;捡现成的没有 */
  placedAt?: number;
  /** 炉子族的三槽位;箱子族没有 */
  furnace?: FurnaceState;
  /** 另一半大箱子的坐标（仅 54 格双箱关联）。 */
  partner?: { x: number; y: number; z: number };
  owner?: OwnershipKind | 'unknown';
  label?: string;
  provenance?: 'placed' | 'opened' | 'camp_sync' | 'legacy';
}

function sameBlockPos(a: { x: number; y: number; z: number } | undefined, b: { x: number; y: number; z: number }): boolean {
  return Boolean(a && a.x === b.x && a.y === b.y && a.z === b.z);
}

function itemsSignature(items: readonly ItemStack[]): string {
  return [...items]
    .map(i => `${i.name}:${i.count}`)
    .sort()
    .join('|');
}

/** Deduplicate paired 54-slot double-chest halves so contents are never double-counted. */
export function deduplicateDoubleChests(records: readonly ChestRecord[]): ChestRecord[] {
  if (records.length <= 1) return [...records];
  const byPos = new Map<string, ChestRecord>();
  const posKey = (r: { dimension: string; x: number; y: number; z: number }) => `${r.dimension}:${r.x},${r.y},${r.z}`;
  for (const r of records) byPos.set(posKey(r), r);
  // Sort deterministically: most recently observed first, then canonical xyz so primary choice is stable.
  const ordered = [...records].sort((a, b) =>
    (b.observedAt ?? 0) - (a.observedAt ?? 0) || posKey(a).localeCompare(posKey(b)));
  const suppressed = new Set<string>();
  const out: ChestRecord[] = [];
  for (const rec of ordered) {
    const k = posKey(rec);
    if (suppressed.has(k)) continue;
    out.push(rec);
    if (rec.furnace) continue;
    if (rec.partner) {
      const pk = posKey({ dimension: rec.dimension, ...rec.partner });
      if (byPos.has(pk)) suppressed.add(pk);
    }
    if (rec.slots !== 54) continue;
    const neighbors = [
      { x: rec.x + 1, y: rec.y, z: rec.z },
      { x: rec.x - 1, y: rec.y, z: rec.z },
      { x: rec.x, y: rec.y, z: rec.z + 1 },
      { x: rec.x, y: rec.y, z: rec.z - 1 },
    ];
    for (const n of neighbors) {
      const nk = posKey({ dimension: rec.dimension, ...n });
      if (suppressed.has(nk)) continue;
      const other = byPos.get(nk);
      if (!other || other.furnace || other.slots !== 54) continue;
      if (chestBlockName(other) !== chestBlockName(rec)) continue;
      if (other.partner && !sameBlockPos(other.partner, rec)) continue;
      const closeInTime = rec.observedAt !== undefined && other.observedAt !== undefined
        && Math.abs(rec.observedAt - other.observedAt) <= 10_000;
      if (sameBlockPos(rec.partner, other) || sameBlockPos(other.partner, rec)
        || closeInTime || itemsSignature(rec.items) === itemsSignature(other.items)) {
        suppressed.add(nk);
      }
    }
  }
  return out;
}

export interface StoredItemSource {
  x: number;
  y: number;
  z: number;
  count: number;
  observedAt?: number;
}

/** 缺少 name 的记录按 chest 处理。 */
export function chestBlockName(rec: ChestRecord): string {
  return rec.name ?? 'chest';
}

/** 已注册 ID 只匹配自身；未注册的类别名按 `_query` 后缀匹配。 */
export function matchItemName(query: string, name: string, reg?: NameRegistry | null): boolean {
  return matchMaterialName(reg, query, name);
}

/** 物品和方块名字的注册表接口；缺失时回退到后缀匹配。 */
export interface NameRegistry {
  itemsByName?: Record<string, unknown>;
  blocksByName?: Record<string, unknown>;
}

/** A qualified item selector always denotes an exact ID. Only a vanilla item
 * present in this connection's item registry can also use Prismarine's bare key. */
export function qualifiedItemKey(reg: NameRegistry | null | undefined, query: string): string | null {
  if (!/^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(query)) return null;
  if (query.startsWith('minecraft:')) {
    const bare = query.slice('minecraft:'.length);
    if (reg?.itemsByName && Object.hasOwn(reg.itemsByName, bare)) return bare;
  }
  return query;
}

/** 名字是否存在于当前注册表。 */
export function isRealId(reg: NameRegistry | null | undefined, name: string): boolean {
  return reg != null
    && (reg.itemsByName?.[name] !== undefined || reg.blocksByName?.[name] !== undefined);
}

/**
 * 注册表中存在的物品 id 只作精确匹配；其余查询按 `_query` 后缀匹配类别。
 * 材料选择与放置核对共用此规则。
 */
export function matchMaterialName(
  reg: NameRegistry | null | undefined,
  query: string,
  name: string,
): boolean {
  if (name === query) return true;
  // Like matchItemName, resolve a vanilla item against this connection only.
  // A qualified name never denotes a family (e.g. minecraft:planks).
  if (query.includes(':')) return qualifiedItemKey(reg, query) === name;
  if (isRealId(reg, query)) return false;
  return name.endsWith(`_${query}`);
}

function chestKey(dimension: string, p: { x: number; y: number; z: number }, realm: string | null): string {
  return realm === null ? `${dimension}:${p.x},${p.y},${p.z}` : JSON.stringify([realm, dimension, p.x, p.y, p.z]);
}

/** 容量包括空槽和同种物品的未满栈；stackMax 必须取自物品注册表。 */
export function hasRoom(rec: ChestRecord, item: string, stackMax: number, reg?: NameRegistry | null): boolean {
  if (rec.usedSlots < rec.slots) return true;
  return rec.items.some((i) => matchItemName(item, i.name, reg) && i.count % stackMax !== 0);
}

export function hasItem(rec: ChestRecord, item: string, reg?: NameRegistry | null): boolean {
  return rec.items.some((i) => matchItemName(item, i.name, reg) && i.count > 0);
}

/** Exact opening balance, reconciled with the container gain and the closed player window. */
export interface DepositWindowBalance { openedAt:number; before:number; after:number; chestAfter?:number }
type DepositObserver = (at:{x:number;y:number;z:number}, item:string, count:number, observedAt:number,
  balance?:DepositWindowBalance)=>string|void;

type Cell = { x: number; y: number; z: number };
type OtherStorage = (item:string, dimension:string, now:number) => MaterialStockSample | undefined;
type DepositHintLookup = (item: string, dimension: string) => PersonalDepositHint | undefined;
type RemovalObserver = (cell: Cell, partner: Cell | null, at: number) => void;

export class ChestBook {
  private readonly map: Map<string, ChestRecord>;
  private readonly realm: string | null;

  constructor(private readonly file: string | null, shared?: { records: Map<string, ChestRecord>; realm: string }, private readonly onContents?: (record: ChestRecord)=>void, readonly confirmedDeposit?:DepositObserver, private readonly onRemoval?:RemovalObserver, readonly depositHint?:DepositHintLookup, readonly otherStorage?:OtherStorage) {
    this.map = shared?.records ?? new Map();
    this.realm = shared?.realm ?? null;
    if (!shared) this.load();
  }

  /** Frozen operation view: a late result keeps its original world, even after a world switch. */
  forRealm(realm: string, onContents?: (record:ChestRecord)=>void, onDeposit?:DepositObserver, onRemoval?:RemovalObserver, depositHint?:DepositHintLookup, otherStorage?:OtherStorage): ChestBook {
    return new ChestBook(this.file, { records: this.map, realm },onContents,onDeposit,onRemoval,depositHint,otherStorage);
  }

  private belongs(rec: ChestRecord): boolean {
    return (rec.realm ?? null) === this.realm;
  }

  private key(dimension: string, p: { x: number; y: number; z: number }): string {
    return chestKey(dimension, p, this.realm);
  }

  private scope(): Pick<ChestRecord, 'realm'> {
    return this.realm === null ? {} : { realm: this.realm };
  }

  get(dimension: string, p: { x: number; y: number; z: number }): ChestRecord | undefined {
    return this.map.get(this.key(dimension, p));
  }

  /** A verified 54-slot pair has one inventory. Use the latest complete
   * observation on either half, never inherit ownership by mere adjacency. */
  latestContents(dimension: string, p: Cell): ChestRecord | undefined {
    const rec = this.get(dimension,p);
    if (rec?.slots !== 54 || !rec.partner) return rec;
    const other = this.get(dimension,rec.partner);
    return other?.slots === 54 && sameBlockPos(other.partner,p)
      && chestBlockName(other) === chestBlockName(rec)
      && (other.observedAt ?? 0) > (rec.observedAt ?? 0)
      && (other.observedAt ?? 0) >= (rec.placedAt ?? 0) ? other : rec;
  }

  remember(
    dimension: string,
    p: { x: number; y: number; z: number },
    items: ItemStack[],
    usedSlots: number,
    slots: number,
    blockName?: string,
    meta?: { owner?: OwnershipKind | 'unknown'; label?: string; provenance?: 'placed' | 'opened' | 'camp_sync' | 'legacy'; partner?: { x: number; y: number; z: number } },
  ): void {
    /** 刷新内容时保留原 placedAt 与归属元数据。 */
    const prev = this.map.get(this.key(dimension, p));
    const resolvedName = blockName || prev?.name;
    let partner = meta?.partner ?? prev?.partner;
    if (slots === 54 && !partner) {
      const bName = resolvedName ?? 'chest';
      const neighbors = [
        { x: p.x + 1, y: p.y, z: p.z },
        { x: p.x - 1, y: p.y, z: p.z },
        { x: p.x, y: p.y, z: p.z + 1 },
        { x: p.x, y: p.y, z: p.z - 1 },
      ];
      const match = neighbors
        .map(n => this.map.get(this.key(dimension, n)))
        .find(o => o && !o.furnace && o.slots === 54 && chestBlockName(o) === bName
          && (!o.partner || sameBlockPos(o.partner, p))
          && itemsSignature(o.items) === itemsSignature(items));
      if (match) {
        partner = { x: match.x, y: match.y, z: match.z };
        match.partner = { x: p.x, y: p.y, z: p.z };
      }
    } else if (slots > 0 && slots < 54 && partner) {
      const oldPartner = this.map.get(this.key(dimension, partner));
      if (oldPartner && sameBlockPos(oldPartner.partner, p)) delete oldPartner.partner;
      partner = undefined;
    }
    const owner = meta?.owner ?? prev?.owner;
    const label = meta?.label ?? prev?.label;
    const provenance = meta?.provenance ?? prev?.provenance ?? 'opened';
    const rec: ChestRecord = {
      x: p.x, y: p.y, z: p.z, dimension, items, usedSlots, slots, ...this.scope(),
      observedAt: Date.now(),
      ...(resolvedName ? { name: resolvedName } : {}),
      ...(prev?.placedAt !== undefined ? { placedAt: prev.placedAt } : {}),
      ...(partner ? { partner } : {}),
      ...(owner ? { owner } : {}),
      ...(label ? { label } : {}),
      ...(provenance ? { provenance } : {}),
    };
    this.map.set(this.key(dimension, p), rec);
    this.save();
    this.onContents?.(rec);
  }

  /** 更新方块名及可选的放置时间，保留原内容记录。 */
  rememberStation(
    dimension: string,
    p: { x: number; y: number; z: number },
    name: string,
    placedAt?: number,
  ): void {
    const k = this.key(dimension, p);
    const prev = this.map.get(k);
    this.map.set(k, {
      x: p.x, y: p.y, z: p.z, dimension, ...this.scope(),
      items: prev?.items ?? [],
      usedSlots: prev?.usedSlots ?? 0,
      slots: prev?.slots ?? 0,
      ...(prev?.observedAt !== undefined ? { observedAt: prev.observedAt } : {}),
      name,
      ...(placedAt !== undefined ? { placedAt } : prev?.placedAt !== undefined ? { placedAt: prev.placedAt } : {}),
      ...(prev?.furnace !== undefined ? { furnace: prev.furnace } : {}),
    });
    this.save();
  }

  /** expectedDoneAt 由调用方计算；槽位读数同步到 items。 */
  rememberFurnace(
    dimension: string,
    p: { x: number; y: number; z: number },
    name: string,
    state: { input: ItemStack | null; fuel: ItemStack | null; output: ItemStack | null },
    loadedAt: number,
    expectedDoneAt: number | null,
  ): void {
    const k = this.key(dimension, p);
    const prev = this.map.get(k);
    const items = [state.input, state.fuel, state.output].filter((s): s is ItemStack => s !== null);
    this.map.set(k, {
      x: p.x, y: p.y, z: p.z, dimension, ...this.scope(),
      items, usedSlots: items.length, slots: 3,
      observedAt: loadedAt,
      name,
      ...(prev?.placedAt !== undefined ? { placedAt: prev.placedAt } : {}),
      furnace: { ...state, loadedAt, expectedDoneAt },
    });
    this.save();
    this.onContents?.(this.map.get(k)!);
  }

  due(now: number): ChestRecord[] {
    const out: ChestRecord[] = [];
    for (const rec of this.map.values()) {
      const f = rec.furnace;
      if (this.belongs(rec) && f && f.expectedDoneAt !== null && f.expectedDoneAt <= now && !f.notified) out.push(rec);
    }
    return out;
  }

  markNotified(dimension: string, p: { x: number; y: number; z: number }): void {
    const rec = this.map.get(this.key(dimension, p));
    if (!rec?.furnace || rec.furnace.notified) return;
    rec.furnace.notified = true;
    this.save();
  }

  loadedFurnaces(dimension: string): ChestRecord[] {
    const out: ChestRecord[] = [];
    for (const rec of this.map.values()) {
      const f = rec.furnace;
      if (!this.belongs(rec) || rec.dimension !== dimension || !f) continue;
      if (f.input || f.output) out.push(rec);
    }
    return out;
  }

  /**
   * 当前维度账上的箱子族，不含炉子族与工作台。
   * 记录表示上次看见的状态，调用方须按历史读数措辞。
   */
  chestsIn(dimension: string): ChestRecord[] {
    const out: ChestRecord[] = [];
    for (const rec of this.map.values()) {
      if (!this.belongs(rec) || rec.dimension !== dimension || rec.furnace) continue;
      if (CHEST_KINDS.has(chestBlockName(rec))) out.push(rec);
    }
    return out;
  }

  /** Deduplicated chests in `dimension` (paired 54-slot double-chest halves collapsed to one entry). */
  uniqueChestsIn(dimension: string): ChestRecord[] {
    return deduplicateDoubleChests(this.chestsIn(dimension));
  }

  /** A split double chest loses its combined window reading on both halves. */
  removedStorage(dimension: string, cell: Cell, partner: Cell | null, at = Date.now()): void {
    this.onRemoval?.(cell, partner, at);
    this.forget(dimension, cell);
    if (partner) this.forget(dimension, partner);
  }

  forget(dimension: string, p: { x: number; y: number; z: number }): boolean {
    const removed = this.map.delete(this.key(dimension, p));
    if (removed) this.save();
    return removed;
  }

  inCells(dimension: string, cells: ReadonlyArray<{ x: number; y: number; z: number }>): ChestRecord[] {
    if (this.map.size === 0) return [];
    const keys = new Set(cells.map((c) => this.key(dimension, c)));
    const out: ChestRecord[] = [];
    for (const [k, rec] of this.map) {
      if (keys.has(k)) out.push(rec);
    }
    return out;
  }

  /** 汇总当前维度容器的上次观测数量，供蓝图材料统计使用（自动去重双箱半边）。 */
  tally(dimension: string): Record<string, number> {
    const out: Record<string, number> = {};
    const dimRecs = [...this.map.values()].filter(rec => this.belongs(rec) && rec.dimension === dimension);
    for (const rec of deduplicateDoubleChests(dimRecs)) {
      for (const it of rec.items) out[it.name] = (out[it.name] ?? 0) + it.count;
    }
    return out;
  }

  /** Exact item counts from each recorded container; absence of a timestamp remains unknown. */
  itemSources(dimension: string, item: string): StoredItemSource[] {
    const dimRecs = [...this.map.values()].filter(rec => this.belongs(rec) && rec.dimension === dimension);
    return deduplicateDoubleChests(dimRecs).flatMap((rec) => {
      const count = rec.items.reduce((total, entry) => total + (entry.name === item ? entry.count : 0), 0);
      return count > 0 ? [{ x: rec.x, y: rec.y, z: rec.z, count, observedAt: rec.observedAt }] : [];
    });
  }

  stat(): string {
    const n = [...this.map.values()].filter(rec => this.belongs(rec)).length;
    if (!this.file || !existsSync(this.file)) return n === 0 ? '(无文件)' : `${n} 个(未落盘)`;
    const kb = (this.fileSize() / 1024).toFixed(1);
    return `${n} 个 / ${kb}KB${this.map.size > n ? `（另有 ${this.map.size - n} 条历史或其他世界记录）` : ''}`;
  }

  clear(): string {
    let n = 0;
    for (const [key, record] of this.map) if (this.belongs(record)) { this.map.delete(key); n++; }
    this.save();
    return n === 0 ? '容器账本是空的' : `容器账本已清空(${n} 个)`;
  }

  private fileSize(): number {
    return statSync(this.file!).size;
  }

  private load(): void {
    if (!this.file || !existsSync(this.file)) return;
    const raw = readFileSync(this.file, 'utf8').trim();
    if (!raw) return;
    const data = JSON.parse(raw) as Record<string, ChestRecord>;
    for (const [storedKey, v] of Object.entries(data)) {
      if (typeof v?.x === 'number' && typeof v.y === 'number' && typeof v.z === 'number') {
        const f = v.furnace;
        let realm = typeof v.realm === 'string' && v.realm.length > 0 ? v.realm : null;
        // Earlier consumers preserve map keys but may omit unfamiliar record fields when saving.
        if (realm === null) try {
          const key = JSON.parse(storedKey);
          if (Array.isArray(key) && key.length === 5 && typeof key[0] === 'string' && key[0].length > 0
            && key[1] === v.dimension && key[2] === v.x && key[3] === v.y && key[4] === v.z) realm = key[0];
        } catch { /* Legacy dimension:xyz keys carry no world evidence. */ }
        this.map.set(chestKey(typeof v.dimension === 'string' ? v.dimension : 'overworld', v, realm), {
          x: v.x, y: v.y, z: v.z,
          ...(realm === null ? {} : { realm }),
          dimension: typeof v.dimension === 'string' ? v.dimension : 'overworld',
          items: Array.isArray(v.items) ? v.items : [],
          usedSlots: typeof v.usedSlots === 'number' ? v.usedSlots : 0,
          slots: typeof v.slots === 'number' ? v.slots : 27,
          ...(typeof v.observedAt === 'number' ? { observedAt: v.observedAt } : {}),
          ...(typeof v.name === 'string' ? { name: v.name } : {}),
          ...(typeof v.placedAt === 'number' ? { placedAt: v.placedAt } : {}),
          ...(v.partner && typeof (v.partner as { x?: unknown }).x === 'number' && typeof (v.partner as { y?: unknown }).y === 'number' && typeof (v.partner as { z?: unknown }).z === 'number'
            ? { partner: { x: (v.partner as { x: number }).x, y: (v.partner as { y: number }).y, z: (v.partner as { z: number }).z } } : {}),
          ...(typeof v.owner === 'string' ? { owner: v.owner as OwnershipKind | 'unknown' } : {}),
          ...(typeof v.label === 'string' ? { label: v.label } : {}),
          ...(typeof v.provenance === 'string' ? { provenance: v.provenance as ChestRecord['provenance'] } : {}),
          ...(f && typeof f === 'object' ? {
            furnace: {
              input: f.input ?? null,
              fuel: f.fuel ?? null,
              output: f.output ?? null,
              loadedAt: typeof f.loadedAt === 'number' ? f.loadedAt : 0,
              expectedDoneAt: typeof f.expectedDoneAt === 'number' ? f.expectedDoneAt : null,
              ...(f.notified === true ? { notified: true } : {}),
            },
          } : {}),
        });
      }
    }
  }

  private save(): void {
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    const obj: Record<string, ChestRecord> = {};
    for (const [k, v] of this.map) obj[k] = v;
    writeFileSync(this.file, `${JSON.stringify(obj)}\n`, 'utf8');
  }
}
/** 箱子族在世界里的扫描名单;与账本认箱子的口径同一份(见 chests.ts CHEST_BLOCKS) */
export const CONTAINER_FIND: readonly string[] = CHEST_BLOCKS;

export const FURNACE_KINDS = new Set<string>(FURNACE_BLOCKS);

export interface NearbyFoodChestLead {
  x: number;
  y: number;
  z: number;
  distance: number;
  routine: Array<{ name: string; count: number }>;
  special: Array<{ name: string; count: number }>;
  owner?: OwnershipKind | 'unknown';
  observedAt?: number;
}

/**
 * Summarize nearby recorded containers that hold edible food (routine first, then safe special like golden_apple).
 * Strictly read-only historical chest-book data; never claims ownership or current live contents.
 */
export function findNearbyFoodChests(
  chests: readonly ChestRecord[],
  foods: Record<string, FoodValue | undefined>,
  origin: { x: number; y: number; z: number } | null | undefined,
  options?: { maxDistance?: number; limit?: number; nameOf?: (name: string) => string },
): { leads: NearbyFoodChestLead[]; texts: string[] } {
  if (!origin || !chests.length || !foods || !Object.keys(foods).length) return { leads: [], texts: [] };
  const maxDist = options?.maxDistance ?? 64;
  const limit = options?.limit ?? 3;
  const nameOf = options?.nameOf ?? ((n: string) => n);
  const leads: NearbyFoodChestLead[] = [];
  for (const rec of deduplicateDoubleChests(chests)) {
    if (rec.furnace || !rec.items?.length) continue;
    if (rec.owner === 'other_player' || rec.owner === 'protected') continue;
    const distance = Math.hypot(rec.x - origin.x, rec.y - origin.y, rec.z - origin.z);
    if (!Number.isFinite(distance) || distance > maxDist) continue;
    const routineMap = new Map<string, number>();
    const specialMap = new Map<string, number>();
    for (const item of rec.items) {
      if (!item || !Number.isSafeInteger(item.count) || item.count <= 0) continue;
      if (!((foods[item.name]?.foodPoints ?? 0) > 0) || item.name === 'ominous_bottle') continue;
      if (RISKY_FOODS.has(item.name) || !isStoredMealCandidate(item)) continue;
      if (SPECIAL_FOODS.has(item.name)) specialMap.set(item.name, (specialMap.get(item.name) ?? 0) + item.count);
      else routineMap.set(item.name, (routineMap.get(item.name) ?? 0) + item.count);
    }
    if (!routineMap.size && !specialMap.size) continue;
    const toList = (m: Map<string, number>) => [...m.entries()]
      .sort(([a, ca], [b, cb]) => (foods[b]?.foodPoints ?? 0) - (foods[a]?.foodPoints ?? 0) || cb - ca || a.localeCompare(b))
      .map(([name, count]) => ({ name, count }));
    leads.push({
      x: rec.x, y: rec.y, z: rec.z,
      distance: Math.round(distance * 10) / 10,
      routine: toList(routineMap),
      special: toList(specialMap),
      owner: rec.owner,
      observedAt: rec.observedAt,
    });
  }
  leads.sort((a, b) =>
    Number(b.routine.length > 0) - Number(a.routine.length > 0)
    || a.distance - b.distance
    || (b.observedAt ?? 0) - (a.observedAt ?? 0));
  const picked = leads.slice(0, limit);
  const ownerTag = (owner?: OwnershipKind | 'unknown') =>
    owner === 'self' ? '本人' : owner === 'shared' ? '共享' : owner === 'vanilla' ? '自然' : '归属待核';
  const texts = picked.map((lead) => {
    const items = (lead.routine.length ? lead.routine : lead.special)
      .slice(0, 3)
      .map(i => {
        const label = nameOf(i.name);
        return (label === i.name ? i.name : label + '(' + i.name + ')') + '×' + i.count;
      })
      .join('、');
    return `(${lead.x},${lead.y},${lead.z})[约${Math.round(lead.distance)}格,${ownerTag(lead.owner)}] ${items}`;
  });
  return { leads: picked, texts };
}

