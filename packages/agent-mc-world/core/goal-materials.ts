import type { MinecraftGoal } from './goal-board.ts';
import { deduplicateDoubleChests, type ChestRecord } from './chests.ts';

export interface MaterialStockSample { item:string; count:number; source:string; checkedAt:number }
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
export function goalRequirements(goals: readonly MinecraftGoal[], known:(id:string)=>boolean, bill:Bill) {
  const needs = new Map<string,{slots:number[]; floor:number; planned:number}>();
  const projects = new Set<string>();
  for (const g of goals) {
    if (g.status === 'paused') continue;
    const pending = g.plan?.steps?.filter(s=>s.state === 'pending') ?? [];
    if (!pending.length) continue;
    function include(item:string, n:number, project=false) {
      item = item.replace(/^minecraft:/u,'');
      if (!Number.isSafeInteger(n) || n <= 0 || !known(item)) return;
      const line = needs.get(item) ?? {slots:[],floor:0,planned:0};
      if (!line.slots.includes(g.slot)) line.slots.push(g.slot);
      if (project) line.planned += n;
      else line.floor = Math.max(line.floor,n);
      needs.set(item,line);
    }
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
    for (const it of c.items) out.push({item:it.name,count:it.count,checkedAt:c.observedAt,source:'箱['+[c.x,c.y,c.z].join(',')+']'});
  }
  return out.filter(s=>s.checkedAt <= now && now - s.checkedAt <= SAMPLE_LIFETIME && Number.isSafeInteger(s.count) && s.count > 0);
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
