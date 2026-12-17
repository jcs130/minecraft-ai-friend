import {zhName} from './names.ts';
import type {GoalProbeContext} from './goal-plan.ts';
import type { MinecraftGoal } from './goal-board.ts';
import { deduplicateDoubleChests, type ChestRecord } from './chests.ts';

export interface MaterialStockSample { item:string; count:number; source:string; checkedAt:number; at?:[number,number,number] }
export interface GoalMaterialRow {
  item:string; slots:number[]; required:number; carried:number; reserved:number;
  stored:number; retrieve:number; missing:number; sources:MaterialStockSample[];
}
type Bill = (key:string) => readonly {item:string; need:number}[] | undefined;

/** Only a literal inventory threshold can be checked this way. A storage
 * sample or an account of another action cannot prove a carried count. */
export function carriedCriterion(judgment:string|null) {
  const m = /^(?:背包中|mc_bag(?:\s*中)?)\s*(?:minecraft:)?([a-z][a-z0-9_]*)\s*(?:>=|≥|实收数达到)\s*(\d{1,5})[。.]?$/u.exec(judgment?.trim() ?? '');
  return m && Number(m[2])>0 ? {item:m[1],required:Number(m[2])} : null;
}

/** The bill is a projection. It never edits goals or confuses a storage sample with receipt of a delivery. */
export function goalRequirements(goals: readonly MinecraftGoal[], known:(id:string)=>boolean, bill:Bill, activeProjects:readonly string[] = []) {
  const needs = new Map<string,{slots:number[]; floor:number; planned:number}>();
  const projects = new Set<string>();
  function add(item:string, n:number, project:boolean, slot?:number) {
    item = item.replace(/^minecraft:/u,'');
    if (!Number.isSafeInteger(n) || n <= 0 || !known(item)) return;
    const line = needs.get(item) ?? {slots:[],floor:0,planned:0};
    if (slot !== undefined && !line.slots.includes(slot)) line.slots.push(slot);
    if (project) line.planned += n;
    else line.floor = Math.max(line.floor,n);
    needs.set(item,line);
  }
  for (const g of goals) {
    if (g.status === 'paused') continue;
    const pending = g.plan?.steps?.filter(s=>s.state === 'pending') ?? [];
    if (!pending.length) continue;
    const include=(item:string,n:number,project=false)=>add(item,n,project,g.slot);
    // Older procurement goals can have a literal design key but no binding. Resolve
    // only one exact local design, never a substring, nickname or another world's plan.
    let key = g.blueprint || (g.kind === 'build' && g.target) || undefined;
    if (!key && /(?:备料|筹料|收集材料|stockpile|gather supplies)/iu.test(g.text) && /蓝图|blueprint/iu.test(g.text)) {
      const keys = [...new Set(g.text.match(/[A-Za-z][A-Za-z0-9_.-]*/gu))].filter(k=>bill(k) !== undefined);
      if (keys.length === 1) key = keys[0];
    }
    const lines = key ? bill(key) : undefined;
    // A supply hold cannot itself release the materials needed to unblock a build.
    // Pausing or dropping the project explicitly does release them.
    if (g.status==='blocked' && !lines) continue;
    if (key && lines && !projects.has(key)) {
      projects.add(key);
      for (const line of lines) include(line.item,line.need,true);
    }
    const gathering = /^(?:gather|collect|supply|采集|收集|备料)$/iu.test(g.kind ?? '');
    if (gathering && g.target && g.progress?.total) include(g.target,g.progress.total);
    for (const step of pending) {
      for (const p of step.verify ?? []) {
        if (p.source === 'inventory' && p.count.op !== '<=') include(p.item,p.count.n);
      }
      // Narrow migration for old unstructured goals. Never parse narrative, coordinates,
      // previous stock, or arbitrary numbers as requirements.
      if (lines || step.verify?.length || !step.judgment || !gathering) continue;
      const m = carriedCriterion(step.judgment);
      if (m) include(m.item,m.required);
    }
  }
  // A current application may select a design before the persona creates or
  // revises a goal. Count that project once, never infer a slot or modify a goal.
  for (const key of activeProjects) {
    if (!key || projects.has(key)) continue;
    projects.add(key);
    for (const line of bill(key) ?? []) add(line.item,line.need,true);
  }
  return [...needs].map(([item,n])=>({item,slots:n.slots,required:Math.max(n.floor,n.planned)}));
}

const SAMPLE_LIFETIME = 30 * 60_000;
/** Input has already been scoped by realm and account. Only personally owned
 * storage or the server pack's explicit personal stock can offset a shortage. */
export function goalStockSamples(chests:readonly ChestRecord[], personal:readonly MaterialStockSample[], now:number) {
  const out = [...personal];
  for (const c of deduplicateDoubleChests(chests)) {
    if (!c.observedAt || c.furnace || c.name === 'ender_chest'
      || !(c.owner === 'self' || (!c.owner && c.placedAt)) || ![27,54].includes(c.slots)) continue;
    for (const it of c.items) out.push({item:it.name,count:it.count,checkedAt:c.observedAt,at:[c.x,c.y,c.z],source:'箱['+[c.x,c.y,c.z].join(',')+']'});
  }
  return out.filter(s=>s.checkedAt <= now && now - s.checkedAt <= SAMPLE_LIFETIME && Number.isSafeInteger(s.count) && s.count > 0);
}

/** Share verified inventory with the recipe planner. Remote slots have no
 * block coordinates and must never be handed to a physical take action. */
export function materialPrepStock(stock:readonly MaterialStockSample[]) {
  const stored:Record<string,number> = Object.create(null);
  const chests = new Map<string,{at:[number,number,number];items:Record<string,number>}>();
  for (const sample of stock) {
    const {item,count,at} = sample;
    stored[item]=(stored[item] ?? 0)+count;
    if (!at) continue;
    const key=at.join(',');
    const chest=chests.get(key) ?? {at,items:Object.create(null) as Record<string,number>};
    chest.items[item]=(chest.items[item] ?? 0)+count;
    chests.set(key,chest);
  }
  return {stored,chests:[...chests.values()]};
}

type Withdrawal = {item:string;count:number};
export function personalWithdrawals(stock:readonly MaterialStockSample[], summary:readonly Withdrawal[], local:readonly Withdrawal[]) {
  const rest = new Map<string,number>();
  for (const w of summary) rest.set(w.item,(rest.get(w.item) ?? 0)+w.count);
  for (const w of local) rest.set(w.item,(rest.get(w.item) ?? 0)-w.count);
  const rows:(Withdrawal & {source:string;checkedAt:number})[] = [];
  const sources:string[] = [];
  for (const s of stock) {
    if (s.at) continue;
    const needed=rest.get(s.item) ?? 0;
    if (needed<=0) continue;
    const count=Math.min(s.count,needed);
    rest.set(s.item,needed-count);
    rows.push({item:s.item,count,source:s.source,checkedAt:s.checkedAt});
    sources.push(s.source+' '+s.item+'×'+count);
  }
  return {rows, text:sources.length ? '个人储物先核取（非方块坐标，已从缺口扣除）：'+sources.slice(0,6).join('、')+(sources.length>6?'，其余见物资明细':'')+'\n' : ''};
}

export function goalMaterialRows(needs:ReturnType<typeof goalRequirements>, stacks:readonly {name:string;count:number}[], stock:readonly MaterialStockSample[]):GoalMaterialRow[] {
  return needs.map(n=>{
    const carried = stacks.reduce((sum,s)=>sum+(s.name === n.item ? s.count : 0),0);
    const sources = stock.filter(s=>s.item === n.item);
    const stored = sources.reduce((sum,s)=>sum+s.count,0);
    const reserved = Math.min(carried,n.required);
    const retrieve = Math.min(n.required-reserved,stored);
    return {...n,carried,reserved,stored,retrieve,missing:n.required-reserved-retrieve,sources};
  });
}

export function goalMaterialsText(rows:readonly GoalMaterialRow[], limit=4):string {
  if (!rows.length) return '';
  const lines = rows.slice(0,limit).map(r=>r.item+' '+r.carried+'/'+r.required+
    (r.retrieve ? ' 箱'+r.stored+' 先核取'+Math.min(r.retrieve,r.sources[0].count,64)+'@'+r.sources[0].source : '')+
    (r.missing ? ' 再补'+r.missing : r.retrieve ? '' : ' 已够'));
  return '当前用料(随身/需，箱为上次实测，优先于旧清单，勿存走) '+lines.join('；')+(rows.length>limit?'，其余见 mc_bag':'');
}

/** A completed inventory probe leaves the reservation list. Keep its current
 * reading visible while its successor is pending, without renewing a hold. */
export function verifiedStock(goals:readonly MinecraftGoal[], ctx?:GoalProbeContext) {
  const verified=new Map<string,number>();
  if (!ctx) return [];
  for (const g of goals) {
    if ((g.status && g.status!=='active') || g.recheckHold || !g.plan?.steps.some(s=>s.state==='pending')) continue;
    for (const step of g.plan.steps) {
      const e=step.evidence;
      if (step.state!=='verified'||step.blocker||!e||!('verdict' in e)||e.verdict!=='ok'
        ||e.realm!==ctx.realm||e.dimension!==ctx.dimension||e.connectionGeneration!==ctx.connectionGeneration
        ||!(e.observedAt<=ctx.observedAt)) continue;
      for (const v of step.verify??[]) {
        if (v.source==='inventory' && v.count.op==='>=' && v.count.n>0)
          verified.set(v.item,Math.max(verified.get(v.item)??0,v.count.n));
      }
    }
  }
  if (!verified.size || ctx.inventoryReady?.()===false || ctx.world.inventoryReady?.()===false) return [];
  const inv=ctx.world.inventory();
  return Array.from(verified,([item,required])=>({item,required,carried:inv.get(item)??0}))
    .filter(r=>Number.isSafeInteger(r.carried)&&r.carried>=r.required);
}

export function currentSupplySummary(rows:readonly GoalMaterialRow[], verified:ReturnType<typeof verifiedStock>) {
  // A bigger bill must never be hidden by a smaller, already checked threshold.
  const live=verified.filter(r=>!rows.some(b=>b.item===r.item && b.required>r.required)).slice(0,3);
  const header=live.length ? '当前已满足 '+live.map(r=>zhName(r.item)+' '+r.carried+'/'+r.required).join('、')+
    '。勿再为此求料，旧缺口不作数。' : '';
  return header+goalMaterialsText(rows.filter(b=>!live.some(r=>r.item===b.item)),8);
}
