import { createHash, randomUUID } from 'node:crypto';
import type { Bot } from 'mineflayer';
import { inventoryStackKind } from './inventory-click-sync.ts';
import { itemCustomName } from './item-display.ts';
import { readDurability, type ItemLike } from './item-facts.ts';

type Slots = Bot['inventory']['slots'];
type Change = { name: string; variant?: string; displayName?: string; before: number; after: number };
export interface CarriedInventoryReading {
  protocol: 'agent-mc-carried-inventory/v1'; kind: 'baseline' | 'delta'; observedAt: string;
  durabilityOnly?: Wear;
  previousAt: string | null; usedSlots: number; freeSlots: number; changes: Change[]; omittedChanges: number;
  revision: string; offset: number; totalChanges: number;
  next_safe_read: { tool: 'mc_bag'; arguments: { detail: 'slots' } | {detail:'changes';offset:number;revision:string} };
}
type Entry = Omit<Change, 'before' | 'after'> & { count: number };
type Wear = { name: string; before: number; after: number; max: number };
type SlotCondition = { slot: number; normalized: string; left: number; max: number };
type Frame = { stock: Map<string, Entry>; used: number; conditions: Map<string, SlotCondition | null> };

// Capture immutable values, not live slot references. Exact variant keys
// remain unchanged in the public ledger and in the paged slot readout.
function slotCondition(item: NonNullable<Slots[number]> & ItemLike & {removedComponents?: unknown[]}, slot: number): SlotCondition | null {
  if (item.count !== 1) return null;
  const value = readDurability(item);
  if (!value || !Number.isSafeInteger(value.left) || value.left <= 0 || value.left > value.max) return null;
  const components = item.components ?? [];
  if (components.some(c => c.type === 'max_damage' || c.type === 'minecraft:max_damage')) return null;
  const other = components.filter(c => c.type !== 'damage' && c.type !== 'minecraft:damage');
  if (other.length + 1 < components.length) return null;
  // Modern decoded tools may also carry a synthetic legacy Damage: 0 tag.
  // Compare the entire NBT payload; only the component damage can differ.
  const key = inventoryStackKind({ type:item.type, metadata:item.metadata, nbt:item.nbt, components:other,
    removedComponents:item.removedComponents });
  return { slot, normalized:createHash('sha256').update(key).digest('hex'), ...value };
}

function durabilityDelta(previous: Frame | undefined, next: Frame, changes: Change[]): Wear | undefined {
  if (!previous || previous.used !== next.used || changes.length !== 2) return;
  const [a,b] = changes;
  if (!a || !b || a.name !== b.name || a.displayName !== b.displayName ||
      a.before !== b.after || b.before !== a.after || a.before + b.before !== 1) return;
  const first = previous.conditions.get(a.name), last = next.conditions.get(a.name);
  if (!first || !last || first.slot !== last.slot || first.normalized !== last.normalized ||
      first.max !== last.max || first.left === last.left) return;
  return { name:a.name, before:first.left, after:last.left, max:last.max };
}

export function routineWear(reading: CarriedInventoryReading): boolean {
  const d = reading.durabilityOnly;
  return !!d && d.after < d.before && d.after > Math.max(3, Math.ceil(d.max * 0.05));
}

/** Links component-patched stacks to the exact slot read without emitting their raw payload. */
export function carriedItemVariant(item: ItemLike, displayName: string | null): string | undefined {
  const patch = item as ItemLike & {metadata?:number; components?:unknown[]; removedComponents?:unknown[]};
  if (item.nbt == null && !patch.metadata && !patch.components?.length && !patch.removedComponents?.length && !displayName)
    return undefined;
  return createHash('sha256').update(inventoryStackKind(item)).update(displayName ?? '').digest('hex').slice(0,16);
}

/** Sample only the native player's main and hotbar slots, after inventory sync. */
function capture(slots: Slots): Frame {
  const stock = new Map<string, Entry>();
  const conditions: Frame['conditions'] = new Map();
  let used = 0;
  for (let i=9; i<45; i++) {
    const item = slots[i];
    if (!item || item.count <= 0) continue;
    used++;
    conditions.set(item.name, conditions.has(item.name) ? null : slotCondition(item,i));
    const displayName = itemCustomName(item);
    const variant = carriedItemVariant(item, displayName);
    const key = item.name + '/' + (variant ?? '');
    const entry = stock.get(key);
    if (entry) entry.count += item.count;
    else stock.set(key, { name:item.name, ...(variant ? {variant} : {}), ...(displayName ? {displayName} : {}), count:item.count });
  }
  return { stock, used, conditions };
}

/** One published comparison frame per body. Queries cannot consume a pending event. */
export class CarriedInventoryObserver {
  private frame?: Frame;
  private last?: CarriedInventoryReading;
  private rows: Change[] = [];
  private pending?: { signature: string; reading: CarriedInventoryReading; rows: Change[] };
  private published = false;

  read(slots: Slots, at: string, publish = false): { reading: CarriedInventoryReading; changed: boolean } {
    const next = capture(slots);
    const changes: Change[] = [];
    if (this.frame) for (const key of new Set([...this.frame.stock.keys(),...next.stock.keys()])) {
      const old = this.frame.stock.get(key), current = next.stock.get(key);
      const before = old?.count ?? 0, after = current?.count ?? 0;
      if (before === after) continue;
      const { count: _count, ...identity } = (current ?? old)!;
      changes.push({ ...identity, before, after });
    }
    const different = !this.frame || this.frame.used !== next.used || changes.length > 0;
    if (!different && this.last) {
      this.pending = undefined;
      const changed = !this.published;
      if (publish) {
        // A confirmed slot move changes the baseline for later durability packets,
        // but not this revision, its timestamp, or its paged count deltas.
        this.frame = next;
        this.published = true;
      }
      return { reading:this.last, changed };
    }
    changes.sort((a,b) => Math.abs(b.after-b.before)-Math.abs(a.after-a.before)
      || a.name.localeCompare(b.name) || (a.variant ?? '').localeCompare(b.variant ?? ''));
    const durabilityOnly = durabilityDelta(this.frame, next, changes);
    const signature = JSON.stringify([next.used,changes,durabilityOnly]);
    const revision = this.pending?.signature === signature ? this.pending.reading.revision : randomUUID();
    const reading: CarriedInventoryReading = this.pending?.signature === signature ? this.pending.reading : { protocol:'agent-mc-carried-inventory/v1',
      kind:this.frame ? 'delta' : 'baseline', observedAt:at, previousAt:this.last?.observedAt ?? null,
      ...(durabilityOnly ? {durabilityOnly} : {}),
      usedSlots:next.used, freeSlots:36-next.used, revision, ...pageOf(changes,0,revision) };
    if (publish || !this.frame) {
      this.frame = next; this.last = reading; this.rows = changes; this.published = publish; this.pending = undefined;
    } else this.pending = {signature,reading,rows:changes};
    return { reading, changed:true };
  }

  page(reading: CarriedInventoryReading, revision: unknown, offset: unknown): CarriedInventoryReading | null {
    if (reading.revision !== revision || typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) return null;
    const rows = this.last?.revision === revision ? this.rows : this.pending?.reading.revision === revision ? this.pending.rows : null;
    if (!rows || (offset > 0 && offset >= rows.length)) return null;
    return {...reading,...pageOf(rows,offset,reading.revision)};
  }
}

function pageOf(rows: Change[], offset: number, revision: string) {
  const changes = rows.slice(offset,offset+8);
  const omittedChanges = rows.length - offset - changes.length;
  const args: CarriedInventoryReading['next_safe_read']['arguments'] = omittedChanges
    ? {detail:'changes',offset:offset+changes.length,revision} : {detail:'slots'};
  return {changes,offset,omittedChanges,totalChanges:rows.length,next_safe_read:{tool:'mc_bag' as const,arguments:args}};
}

export function carriedInventoryText(reading: CarriedInventoryReading | undefined, passive = false): string {
  if (!reading) return '本人随身库存未同步，数量与空格未知。';
  const d = reading.durabilityOnly;
  if (d) {
    const change = passive && routineWear(reading) ? '仅耐久变化' : '耐久 ' + d.before + '→' + d.after + '/' + d.max;
    return '随身 ' + reading.usedSlots + '/36 格，空 ' + reading.freeSlots + '。' + d.name + ' 总数未变，' + change + '。';
  }
  const [a,b] = reading.changes;
  const balanced = reading.kind === 'delta' && reading.offset === 0 && reading.omittedChanges === 0
    && reading.totalChanges === 2 && reading.changes.length === 2 && a && b
    && a.name === b.name && a.before + b.before === a.after + b.after;
  const entries = reading.changes.map(row => (row.displayName ?? row.name) + (row.variant ? '#' + row.variant.slice(0,8) : '')
    + ' ' + row.before + '→' + row.after);
  const suffix = reading.omittedChanges ? '，另有' + reading.omittedChanges + '类变化' : '';
  const delta = reading.kind === 'baseline' ? '已同步基线 ' + reading.observedAt
    : '上次观察变化 ' + reading.observedAt + '：' + (balanced ? a.name + ' 同类净变化 0，变体明细 ' : '')
      + (entries.join('、') || '仅占格数变化') + suffix;
  return '随身 ' + reading.usedSlots + '/36 格，空 ' + reading.freeSlots + '。' + delta + '。';
}
