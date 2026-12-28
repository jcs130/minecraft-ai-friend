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

/** A layout is a map of nearby affordances, not a dump of every relationship
 * and viewpoint. Keep ownership, project keys, progress and bounds; a caller
 * can still request detail=full to inspect the graph. */
export function sceneBrief(data:Row):Row {
  if (data.protocol!=='agent-mc-scene-graph/v1' || !record(data.facilities)
    || !record(data.storage) || !record(data.lighting) || !Array.isArray(data.structures)
    || !Array.isArray(data.buildablePads)) return sceneTextView(data);
  const examples=(g:Row,n:number,store=false)=>{
    const source=Array.isArray(g.examples)?g.examples.filter(record):[];
    const selected:Row[]=[];
    // Prefer different facility types to ten examples of the nearest one.
    for (const v of source) if (!selected.some(other=>v.block===other.block)) selected.push(v);
    for (const v of source) if (!selected.includes(v)) selected.push(v);
    const rows=selected.slice(0,n).map(v=>({at:v.at,block:v.block,
      ...(v.structureKey ? {structureKey:v.structureKey,relation:v.relation}:{}),
      ...(store?{ownership:v.ownership,itemKinds:v.itemKinds}:{})}));
    return {total:g.total,...(rows.length ? {examples:rows}: {})};
  };
  const facilities:Row={};
  for (const [key,g] of Object.entries(data.facilities)) {
    if (record(g) && g.total!==0) facilities[key]=examples(g,3);
  }
  const all=data.structures.filter(record);
  const ordered=[...all.filter(s=>s.source==='blueprint'),...all.filter(s=>s.source!=='blueprint')];
  const structures=ordered.slice(0,4).map(s=>({
    key:s.key,source:s.source,ownership:s.ownership,
    ...(s.name?{name:s.name}:{}),...(s.progress?{progress:s.progress,completed:s.completed}:{}),
    ...(s.cellCount===1 ? {at:s.center} : {bbox:s.bbox,cellCount:s.cellCount,kinds:s.kinds}),
  }));
  const pads=data.buildablePads.filter(record);
  const shown=pads.slice(0,2).map(p=>({anchor:p.anchor,size:p.size,surface:p.surface,maxSlope:p.maxSlope}));
  const view={
    protocol:data.protocol,world:data.world,observedAt:data.observedAt,origin:data.origin,radius:data.radius,coverage:data.coverage,
    lighting:{countWithin12:data.lighting.countWithin12,level:data.lighting.level},
    storage:examples(data.storage,3,true),facilities,structures,buildablePads:shown,
    ...(all.length>structures.length ? {moreStructures:all.length-structures.length}:{}),
    ...(pads.length>shown.length ? {morePads:pads.length-shown.length}:{}),
    note:'已加载区摘要，设施只列非零项与样例。候选地、容器及物权须实地核实。完整关系用 detail:"full"。',
  };
  const folded=sceneTextView(view);
  return JSON.stringify(folded).length<JSON.stringify(data).length?folded:sceneTextView(data);
}

/** Remove only duplicated fields in the text projection. Never change the
 * machine readout, material samples, timestamp or paging contract. */
export function observationBrief(input: Row):Row {
  if (input.detail!=='summary' || !record(input.summary)) return input;
  const result={...input}, summary={...input.summary};
  // changed distinguishes new coverage from replay, including paged reads.
  if (summary.status===input.status) delete summary.status;
  if (summary.kind===input.mode || (input.mode==='summary' && summary.kind==='voxels')) delete summary.kind;
  if (input.mode==='summary' && summary.format==='visible') delete summary.format;
  if (result.note==='仅摘要；明细传 detail:"full"。') delete result.note;
  if (record(result.readout)) {
    const view={...result.readout};
    if (view.unknownCount===summary.unknownCells) delete view.unknownCount;
    if (view.knownComplete===false && Number(summary.unknownCells)>0) delete view.knownComplete;
    result.readout=view;
  }
  if (record(result.frame) && (input.mode==='sites'||input.mode==='voxels')) {
    const {eye:_,...pose}=result.frame;
    result.frame=pose;
  }
  if (Array.isArray(summary.materials) && summary.materials.length>=4 &&
    summary.materials.every(m=>record(m)&&typeof m.name==='string' && Number.isInteger(m.cells)
      && Object.keys(m).every(k=>['name','cells'].includes(k)))) {
    const counts=Object.fromEntries(summary.materials.map(m=>[m.name,m.cells]));
    if (Object.keys(counts).length===summary.materials.length) {
      summary.cellsByMaterial=counts;
      delete summary.materials;
    }
  }
  result.summary=summary;
  delete result.detail;
  return result;
}
