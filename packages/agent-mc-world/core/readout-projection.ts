/** Text projection only. The SDK data, change stamps and receipt archive
 * retain the original objects. Keep optional attributes attached to their
 * own row: a missing variant is different from an explicit null. */
type Row = Record<string, unknown>;
const record = (v: unknown): v is Row => v !== null && typeof v === 'object' && !Array.isArray(v);

function table(list: unknown) {
  if (!Array.isArray(list) || list.length < 3 || list.length > 128 || !list.every(record)) return;
  const names = Object.keys(list[0]!);
  const common = names.filter(k => list.every(row => Object.hasOwn(row, k) && row[k] !== undefined));
  if (common.length < 3 || list.some(row => Object.hasOwn(row, 'otherFields'))) return;
  const extra = list.some(row => Object.keys(row).length > common.length);
  const columns = extra ? [...common, 'otherFields'] : common;
  const rows = list.map(row => {
    const cells = common.map(k => row[k]);
    if (extra) cells.push(Object.fromEntries(Object.entries(row).filter(([k]) => !common.includes(k))));
    return cells;
  });
  const original = JSON.stringify(list).length;
  const compact = { columns, rows };
  if (JSON.stringify(compact).length + 8 > original - Math.max(96, original * 0.15)) return;
  return compact;
}

/** Keep single-item and categorized reads in the object form. For large
 * inventories include both window and carried slot numbers on every row. */
export function slotTextView(data: Row) {
  if (data.protocol !== 'agent-mc/inventory-slots/v1' || Object.hasOwn(data,'occupiedTable') || data.filter != null || data.category != null) return data;
  const { occupied, ...labels } = data;
  const slots = table(occupied);
  return slots ? { ...labels, occupiedTable: slots } : data;
}

/** Accept only the already public layout, after removal of routing keys.
 * Never compact an arbitrary record supplied by a server or player. */
export function sceneTextView(data: Row) {
  if (data.protocol !== 'agent-mc-scene-graph/v1') return data;
  const result = { ...data };
  const fold = (row:Row, key:string) => {
    if (Object.hasOwn(row, key + 'Table')) return row;
    const t = table(row[key]);
    if (!t) return row;
    const { [key]: _, ...rest } = row;
    return { ...rest, [key + 'Table']: t };
  };
  for (const key of ['lighting','storage']) {
    const group = result[key];
    if (record(group)) result[key] = fold(group, 'examples');
  }
  if (record(result.facilities)) {
    const groups = { ...result.facilities };
    for (const key of ['beds','workstations','doors','signs','visibleContainers']) {
      const group = groups[key];
      if (record(group)) groups[key] = fold(group, 'examples');
    }
    result.facilities = groups;
  }
  return ['structures','buildablePads','relations'].reduce(fold, result);
}

/** Receipts only. The caller obtains the current complete layout before every
 * comparison. Each radius has its own clock and a repeat cannot renew it. */
export class LayoutReadWindow {
  private reader = '';
  private readonly entries = new Map<number,{at:number;digest:string}>();

  same(reader:string, radius:number, digest:string, now:number, full:boolean):boolean {
    if (reader !== this.reader) {
      this.entries.clear();
      this.reader = reader;
    }
    const last = this.entries.get(radius);
    if (last && (last.digest !== digest || now < last.at)) this.entries.clear();
    else if (!full && last && now - last.at < 10_000) return true;
    this.entries.set(radius,{at:now,digest});
    // scene_graph permits integer radii 8..28. Other layouts use a single slot.
    if (this.entries.size > 21) this.entries.delete(this.entries.keys().next().value!);
    return false;
  }
}
