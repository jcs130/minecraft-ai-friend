import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { CHEST_BLOCKS, FURNACE_BLOCKS } from './chests.ts';
import type { ItemStack } from './terrain.ts';
import { zhName } from './names.ts';
import { stablePrefixedId } from './spatial-contracts.ts';

export interface Cell { x: number; y: number; z: number }
export interface Camp extends Cell { name: string; radius: number; registeredAt: number; siteId?: string; archivedAt?: number | null }
export interface Site extends Cell { kind: string; seenAt: number; source: string; openedAt: number | null; items: ItemStack[] | null }
export interface AssetScope { realm: string; dimension: string; account: string; agent: string }
export const campScopeKey = (s: AssetScope) => JSON.stringify([s.realm,s.dimension,s.account,s.agent]);
const stations = new Set<string>([...CHEST_BLOCKS,...FURNACE_BLOCKS,'physical_container','crafting_table','enchanting_table','anvil','chipped_anvil','damaged_anvil','brewing_stand','smithing_table','stonecutter','grindstone','loom','cartography_table','lectern','beacon','campfire','soul_campfire']);
export const isCampFacility = (name: string) => name.endsWith('_bed') || stations.has(name);
const inCamp = '(s.x-c.x)*(s.x-c.x)+(s.y-c.y)*(s.y-c.y)+(s.z-c.z)*(s.z-c.z)<=c.radius*c.radius';
const near = 'x BETWEEN ? AND ? AND y BETWEEN ? AND ? AND z BETWEEN ? AND ?';
export function bedFoot(p: Cell, part: unknown, facing: unknown): Cell | null {
  if (part === 'foot') return { x:p.x,y:p.y,z:p.z };
  if (part !== 'head') return null;
  switch(facing) {
    case 'north': return {x:p.x,y:p.y,z:p.z+1};
    case 'south': return {x:p.x,y:p.y,z:p.z-1};
    case 'west': return {x:p.x+1,y:p.y,z:p.z};
    case 'east': return {x:p.x-1,y:p.y,z:p.z};
    default: return null;
  }
}
function mentionsStock(id: string, display: string | undefined, query: string): boolean {
  if (!query) return false;
  const names = [id,zhName(id),display].filter((s): s is string=>!!s);
  const words=query.toLowerCase().match(/[a-z0-9_:.+-]+/g)??[];
  return names.some(s=>/[\u3400-\u9fff]/u.test(s)?query.includes(s):words.some(w=>w===s.toLowerCase()||w==='minecraft:'+s));
}

function validCell(p: Cell) {
  return [p.x,p.y,p.z].every(n=>Number.isSafeInteger(n) && Math.abs(n)<=30_000_000);
}
function site(row: Record<string,unknown>): Site {
  return { x:Number(row.x),y:Number(row.y),z:Number(row.z),kind:String(row.kind),seenAt:Number(row.seenAt),
    source:String(row.source),openedAt:row.openedAt===null?null:Number(row.openedAt),
    items:typeof row.contents==='string'?JSON.parse(row.contents):null };
}

/** Per-instance spatial evidence. Registering a camp identifies an area, never ownership or stock. */
export class CampStockBook {
  private db?: DatabaseSync;
  private readonly queries = new Map<string,StatementSync>();
  constructor(private readonly file: string | null) {}
  private query(sql: string): StatementSync {
    if (!this.db) {
      const api = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite') | undefined;
      if (!api) throw new Error('This runtime does not provide node:sqlite; camp stock unavailable.');
      if (this.file) mkdirSync(dirname(this.file),{recursive:true});
      const db = new api.DatabaseSync(this.file || ':memory:');
      try {
        db.exec(`PRAGMA busy_timeout=200;
          PRAGMA journal_mode=WAL;
          CREATE TABLE IF NOT EXISTS camps(scope TEXT NOT NULL,name TEXT NOT NULL,x INTEGER NOT NULL,y INTEGER NOT NULL,z INTEGER NOT NULL,radius INTEGER NOT NULL,registeredAt INTEGER NOT NULL,PRIMARY KEY(scope,name)) WITHOUT ROWID;
          CREATE TABLE IF NOT EXISTS sites(scope TEXT NOT NULL,x INTEGER NOT NULL,y INTEGER NOT NULL,z INTEGER NOT NULL,kind TEXT NOT NULL,seenAt INTEGER NOT NULL,source TEXT NOT NULL,openedAt INTEGER,contents TEXT,PRIMARY KEY(scope,x,y,z)) WITHOUT ROWID;
          CREATE TABLE IF NOT EXISTS storage_changes(scope TEXT NOT NULL,x INTEGER NOT NULL,y INTEGER NOT NULL,z INTEGER NOT NULL,changedAt INTEGER NOT NULL,reason TEXT NOT NULL,previous TEXT,PRIMARY KEY(scope,x,y,z)) WITHOUT ROWID;
          CREATE TABLE IF NOT EXISTS deposits(scope TEXT NOT NULL,x INTEGER NOT NULL,y INTEGER NOT NULL,z INTEGER NOT NULL,item TEXT NOT NULL,count INTEGER NOT NULL,observedAt INTEGER NOT NULL,PRIMARY KEY(scope,x,y,z,item)) WITHOUT ROWID;
          CREATE INDEX IF NOT EXISTS deposits_by_scope_time ON deposits(scope,observedAt DESC,x,y,z,item);`);
        const campCols = new Set(
          (db.prepare('PRAGMA table_info(camps)').all() as Array<{ name?: unknown }>).map(c => String(c.name)),
        );
        if (!campCols.has('siteId')) db.exec('ALTER TABLE camps ADD COLUMN siteId TEXT');
        if (!campCols.has('archivedAt')) db.exec('ALTER TABLE camps ADD COLUMN archivedAt INTEGER');
        db.function('stock_mentions',{deterministic:true},(id,display,query)=>Number(mentionsStock(String(id),display==null?undefined:String(display),String(query))));
        this.db = db;
      } catch(error) { db.close(); throw error; }
    }
    let q=this.queries.get(sql);
    if(!q){q=this.db.prepare(sql);this.queries.set(sql,q);}
    return q;
  }
  close(){this.depositView=undefined;this.queries.clear();this.db?.close();this.db=undefined;}

  // Last successful transfers are history, never a stock balance. One bounded
  // index per active account/world, shared by the goal and inventory views.
  private depositView?:{scope:string; at:number; entries:Map<string,{at:number;count:number;openedAt:number}>};
  recentDeposits(scope:string,now:number){
    if(!scope||!Number.isSafeInteger(now))return;
    let view=this.depositView;
    if(!view||view.scope!==scope||now<view.at||now-view.at>=60_000){
      const rows=this.query(`SELECT d.x,d.y,d.z,d.item,d.observedAt,d.count,s.openedAt FROM deposits d
        JOIN sites s USING(scope,x,y,z)
        WHERE d.scope=? AND d.observedAt BETWEEN ? AND ? AND s.kind<>''
        AND s.openedAt BETWEEN d.observedAt-2000 AND d.observedAt+2000
        AND NOT EXISTS(SELECT 1 FROM storage_changes c WHERE c.scope=d.scope AND
          c.x=d.x AND c.y=d.y AND c.z=d.z AND c.changedAt>=d.observedAt)
        ORDER BY d.observedAt DESC,d.x,d.y,d.z,d.item LIMIT 64`).all(scope,now-6*60*60_000,now);
      const entries=new Map<string,{at:number;count:number;openedAt:number}>();
      for(const d of rows)entries.set([d.x,d.y,d.z,d.item].join(),{at:Number(d.observedAt),count:Number(d.count),openedAt:Number(d.openedAt)});
      this.depositView=view={scope,at:now,entries};
    }
    const entries=view.entries;
    return (p:Cell,item:string,checkedAt:number)=>{
      const d=entries.get([p.x,p.y,p.z,item].join());
      if(d && d.openedAt===checkedAt)return {at:d.at,count:d.count};
    };
  }
  register(scope: string,name: string,p: Cell,radius=24,at=Date.now()) {
    const label=name.trim();
    if (!scope || !label || label.length>64 || /[\x00-\x1f]/.test(label) || !validCell(p) || !Number.isInteger(radius) || radius<1 || radius>128) throw new Error('营地需要名称、整数坐标和 1–128 格范围。');
    const siteId = stablePrefixedId('site', [scope, label]);
    this.query(`INSERT INTO camps(scope,name,x,y,z,radius,registeredAt,siteId,archivedAt) VALUES(?,?,?,?,?,?,?,?,NULL)
      ON CONFLICT(scope,name) DO UPDATE SET x=excluded.x,y=excluded.y,z=excluded.z,radius=excluded.radius,registeredAt=excluded.registeredAt,siteId=COALESCE(camps.siteId,excluded.siteId),archivedAt=NULL
      WHERE excluded.registeredAt>=camps.registeredAt`)
      .run(scope,label,p.x,p.y,p.z,radius,at,siteId);
  }
  camps(scope: string, includeArchived = false): Camp[] {
    const rows = this.query('SELECT name,x,y,z,radius,registeredAt,siteId,archivedAt FROM camps WHERE scope=? AND (? = 1 OR archivedAt IS NULL) ORDER BY name')
      .all(scope, includeArchived ? 1 : 0) as Array<Record<string, unknown>>;
    return rows.map(r => ({
      name: String(r.name),
      x: Number(r.x),
      y: Number(r.y),
      z: Number(r.z),
      radius: Number(r.radius),
      registeredAt: Number(r.registeredAt),
      siteId: typeof r.siteId === 'string' && r.siteId ? r.siteId : stablePrefixedId('site', [scope, String(r.name)]),
      ...(r.archivedAt != null ? { archivedAt: Number(r.archivedAt) } : {}),
    }));
  }
  archiveCamp(scope: string, name: string, at = Date.now()): { archived: boolean; name: string } {
    const label = name.trim();
    if (!scope || !label) throw new Error('归档营地需要名称。');
    const info = this.query('UPDATE camps SET archivedAt=? WHERE scope=? AND name=? AND archivedAt IS NULL').run(at, scope, label);
    return { archived: Number(info.changes ?? 0) > 0, name: label };
  }
  removeCamp(scope: string, name: string): { removed: boolean; name: string } {
    const label = name.trim();
    if (!scope || !label) throw new Error('删除营地需要名称。');
    const info = this.query('DELETE FROM camps WHERE scope=? AND name=?').run(scope, label);
    return { removed: Number(info.changes ?? 0) > 0, name: label };
  }
  mergeCamps(scope: string, fromName: string, intoName: string, at = Date.now()): { archivedFrom: string; kept: string; siteId: string } {
    const src = fromName.trim(), dst = intoName.trim();
    if (!src || !dst || src === dst) throw new Error('merge 需要两个不同的营地名称。');
    const active = this.camps(scope, false);
    const fromCamp = active.find(c => c.name === src);
    const intoCamp = active.find(c => c.name === dst);
    if (!fromCamp) throw new Error(`找不到活动营地: ${src}`);
    if (!intoCamp) throw new Error(`找不到目标营地: ${dst}`);
    this.query('UPDATE camps SET archivedAt=? WHERE scope=? AND name=?').run(at, scope, src);
    return { archivedFrom: src, kept: dst, siteId: intoCamp.siteId ?? stablePrefixedId('site', [scope, dst]) };
  }
  openedStorageSites(scope: string): Site[] {
    const rows = this.query('SELECT x,y,z,kind,seenAt,source,openedAt,contents FROM sites WHERE scope=? AND openedAt IS NOT NULL AND kind<>\'\' AND kind IN (SELECT value FROM json_each(?)) ORDER BY openedAt DESC')
      .all(scope, JSON.stringify(CHEST_BLOCKS)) as Array<Record<string, unknown>>;
    return rows.map(site);
  }
  nearby(scope: string,p: Cell,r: number): Cell[] {
    return this.query('SELECT x,y,z FROM sites WHERE scope=? AND kind<>\'\' AND '+near).all(scope,p.x-r,p.x+r,p.y-r,p.y+r,p.z-r,p.z+r) as unknown as Cell[];
  }
  /** An observed replacement clears the previous contents. No observation never changes a row. */
  observe(scope: string,p: Cell,kind: string,source: string,at=Date.now(),items?: ItemStack[]) {
    if (!validCell(p) || !scope || !Number.isSafeInteger(at)) throw new Error('Invalid camp observation');
    const id=isCampFacility(kind)?kind:'';
    if(!id||items!==undefined)this.depositView=undefined;
    const contents=id && items!==undefined?JSON.stringify(items):null;
    // Keep absence as a dated tombstone so a late read cannot resurrect a removed facility.
    this.query(`INSERT INTO sites VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(scope,x,y,z) DO UPDATE SET
      openedAt=CASE WHEN excluded.contents IS NOT NULL THEN excluded.openedAt WHEN sites.kind=excluded.kind THEN sites.openedAt END,
      contents=CASE WHEN excluded.contents IS NOT NULL THEN excluded.contents WHEN sites.kind=excluded.kind THEN sites.contents END,
      kind=excluded.kind,seenAt=excluded.seenAt,source=excluded.source
      WHERE excluded.seenAt>=sites.seenAt AND (sites.kind<>excluded.kind OR excluded.contents IS NOT NULL OR excluded.seenAt>=sites.seenAt+60000)`)
      .run(scope,p.x,p.y,p.z,id,at,source,contents===null?null:at,contents);
  }
  /** Local evidence only. Keep adjacent elevations separate and retain unknown vs. observed empty. */
  recordDeposit(scope:string, p:Cell, item:string, count:number, time:number) {
    if(!scope || !validCell(p) || !/^[a-z0-9_:.\/-]+$/.test(item) || !Number.isSafeInteger(count) || count<1 || !Number.isSafeInteger(time)) return;
    this.depositView=undefined;
    this.query(`INSERT INTO deposits VALUES(?,?,?,?,?,?,?) ON CONFLICT(scope,x,y,z,item) DO UPDATE SET count=excluded.count,observedAt=excluded.observedAt WHERE excluded.observedAt>=deposits.observedAt`).run(scope,p.x,p.y,p.z,item,count,time);
  }
  /** Retire obsolete stock without inventing a destination or losing the last window evidence. */
  removedStorage(scope: string, cell: Cell, partner: Cell | null, time: number) {
    if (!scope || !validCell(cell) || (partner && !validCell(partner)) || !Number.isSafeInteger(time)) throw new Error('Invalid storage removal');
    this.depositView=undefined;
    this.query('BEGIN IMMEDIATE').run();
    try {
      for (const p of partner ? [cell, partner] : [cell]) {
        const reason = p === cell ? 'removed' : 'double-chest-split';
        const keys = [scope,p.x,p.y,p.z] as const;
        const old = this.query('SELECT seenAt,contents FROM sites WHERE scope=? AND x=? AND y=? AND z=?').get(...keys);
        if (old && Number(old.seenAt) > time) continue;
        this.query(`INSERT INTO storage_changes VALUES(?,?,?,?,?,?,?) ON CONFLICT(scope,x,y,z) DO UPDATE SET
          changedAt=excluded.changedAt,reason=excluded.reason,previous=excluded.previous WHERE excluded.changedAt>storage_changes.changedAt`)
          .run(...keys,time,reason,typeof old?.contents === 'string' ? old.contents : null);
        // Clear both even if the other half still looks like a chest. Reopen before counting.
        this.query(`INSERT INTO sites VALUES(?,?,?,?,'',?,?,NULL,NULL) ON CONFLICT(scope,x,y,z) DO UPDATE SET
          kind='',seenAt=excluded.seenAt,source=excluded.source,openedAt=NULL,contents=NULL`).run(...keys,time,reason);
      }
      this.query('COMMIT').run();
    } catch (error) {
      this.query('ROLLBACK').run();
      throw error;
    }
  }

  recallStorage(scope: string, query: string, at?: Cell) {
    const match = "stock_mentions(json_extract(j.value,'$.name'), json_extract(j.value,'$.displayName'), $query)";
    const fields = 'SELECT x,y,z,kind,openedAt,contents FROM sites WHERE scope=$scope AND kind IN (SELECT value FROM json_each($kinds))';
    const args = {$scope:scope,$kinds:JSON.stringify(CHEST_BLOCKS)};
    const rows = at
      ? this.query(fields+' AND x=$x AND z=$z AND y BETWEEN $y-1 AND $y+1 ORDER BY abs(y-$y),y')
        .all({...args,$x:at.x,$y:at.y,$z:at.z})
      : this.query(fields+' AND EXISTS (SELECT 1 FROM json_each(contents) j WHERE '+match+') ORDER BY openedAt DESC,x,y,z LIMIT 7')
        .all({...args,$query:query});
    // A location can match a second container one block above or below.
    // Never count that row (or a deposit) as evidence for the requested cell.
    const lookup = at && query.trim() ? { query: query.trim(), matchedInLastWindow: null as number|null,
      openedAt: null as number|null, historical: true as const } : undefined;
    const containers = rows.slice(0,6).map(row=>{
      const items: ItemStack[] | null = typeof row.contents==='string'?JSON.parse(row.contents):null;
      const counts=new Map<string,number>();
      for(const item of items??[]) counts.set(item.name,(counts.get(item.name)??0)+item.count);
      const matching=items?.filter(i=>mentionsStock(i.name,i.displayName,query));
      const matches=new Set(matching?.map(i=>i.name));
      if (lookup && at?.y===row.y && matching && typeof row.openedAt==='number') {
        lookup.matchedInLastWindow=matching.reduce((n,i)=>n+i.count,0);
        lookup.openedAt=row.openedAt;
      }
      const sorted=[...counts].sort(([a,na],[b,nb])=>Number(matches.has(b))-Number(matches.has(a))||nb-na||a.localeCompare(b));
      return {at:[row.x,row.y,row.z],relation:at?(at.y===row.y?'exact':'same-column'):'item-match',
        kind:row.kind,openedAt:row.openedAt,items:items===null?null:sorted.slice(0,8).map(([id,total])=>({id,label:zhName(id),total})),omittedItems:Math.max(0,sorted.length-8)};
    });
    const location=(at ? ' AND x=$x AND z=$z AND y BETWEEN $y-1 AND $y+1' : '')
      + (!at||lookup?' AND stock_mentions(item,NULL,$query)':'');
    const deposits=this.query(`SELECT x,y,z,item,count,observedAt,
      COALESCE(
        (SELECT changedAt FROM storage_changes c WHERE c.scope=d.scope AND c.x=d.x AND c.y=d.y AND c.z=d.z AND c.changedAt>=d.observedAt),
        (SELECT seenAt FROM sites s WHERE s.scope=d.scope AND s.x=d.x AND s.y=d.y AND s.z=d.z AND s.kind='' AND s.seenAt>=d.observedAt)
      ) AS invalidatedAt
      FROM deposits d WHERE scope=$scope`+location+' ORDER BY observedAt DESC,x,y,z,item LIMIT 7').all({$scope:scope,...(at?{$x:at.x,$y:at.y,$z:at.z}:{}),...(!at||lookup?{$query:query}:{})});
    const lastSelfDeposits=deposits.slice(0,6).map(d=>({at:[d.x,d.y,d.z],item:d.item,count:d.count,observedAt:d.observedAt,...(d.invalidatedAt===null?{}:{invalidatedAt:d.invalidatedAt})}));
    const changes = this.query('SELECT x,y,z,changedAt,reason FROM storage_changes WHERE scope=$scope AND ' +
      (at ? 'x=$x AND z=$z AND y BETWEEN $y-1 AND $y+1' : 'EXISTS (SELECT 1 FROM json_each(previous) j WHERE '+match+')') +
      ' ORDER BY changedAt DESC,x,y,z LIMIT 6').all(at ? {$scope:scope,$x:at.x,$y:at.y,$z:at.z} : {$scope:scope,$query:query});
    const invalidatedReadings = changes.map(c => ({at:[c.x,c.y,c.z],changedAt:c.changedAt,reason:c.reason}));
    return {...(lookup?{lookup}:{}),...(invalidatedReadings.length ? { invalidatedReadings } : {}),lastSelfDeposits,moreDeposits:deposits.length>6,protocol:'agent-mc/storage-recall/v1',historical:true,requestedAt:at?[at.x,at.y,at.z]:null,containers,moreContainers:rows.length>6};
  }
  read(scope: string, name?: string, item?: string, offset=0, limit=24) {
    if (!Number.isSafeInteger(offset)||offset<0||!Number.isInteger(limit)||limit<1||limit>64) throw new Error('Invalid camp result page');
    const key=item?.trim().replace(/^minecraft:/,'')||'';
    const matches=(field:string)=>'('+field+'=$item OR substr('+field+',-length($item)-1)=\'_\'||$item)';
    // A single site may belong to several camps. Page sites, not memberships.
    // The explicit name filter still resolves every individual camp.
    const rows=this.query(`SELECT MIN(c.name) AS camp,s.* FROM camps c JOIN sites s ON c.scope=s.scope AND ${inCamp}
      WHERE c.scope=$scope AND c.archivedAt IS NULL AND ($camp='' OR c.name=$camp) AND s.kind<>'' AND
      ($item='' OR ${matches('s.kind')} OR EXISTS (SELECT 1 FROM json_each(s.contents) j WHERE ${matches("json_extract(j.value,'$.name')")} OR json_extract(j.value,'$.displayName')=$item))
      GROUP BY s.scope,s.x,s.y,s.z ORDER BY camp,s.x,s.y,s.z LIMIT $limit OFFSET $offset`).all({$scope:scope,$camp:name??'',$item:key,$limit:limit+1,$offset:offset});
    return { records:rows.slice(0,limit).map(row=>({camp:String(row.camp),...site(row)})),nextOffset:rows.length>limit?offset+limit:null };
  }
}
