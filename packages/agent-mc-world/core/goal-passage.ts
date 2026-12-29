import type { PositionXYZ } from './blueprint.ts';
import type { GoalPlan } from './goal-plan.ts';

type Step = GoalPlan['steps'][number];
type Endpoints = { from?: PositionXYZ; to?: PositionXYZ };
type Point = { x: number; y: number; z: number };

/** A completed personal trip, never a claim about a road's present condition. */
export interface PassageReceipt {
  dimension: string;
  from: PositionXYZ;
  to: PositionXYZ;
  startedAt: number;
  arrivedAt: number;
  ticks: number;
  originBlock: string;
  landingBlock: string;
}

const route = /路线|路径|通路|路段|小路|步道|道路|小径|\b(?:route|path|trail)\b/iu;
const affirmative = /可达|可通行|能走通|通行无阻|畅通|走通|实走|验走|步行抵达|\b(?:passable|walkable|traversable|reachable|walk the|traverse)\b/iu;
const question = /是否|能否|可否|能不能|有没有|可行性|不要求|无需|不必|不需要|路线图|设计路线|规划路线|备选路线|\b(?:whether|check if|optional|plan a route|route map)\b/iu;
const normalize = (s:string) => s.normalize('NFKC').replace(/−/gu,'-');
const coords = (s:string) => [...s.matchAll(/[([]\s*([+-]?\d{1,8})\s*,\s*([+-]?\d{1,5})\s*,\s*([+-]?\d{1,8})\s*[\])]/gu)];
const point = (m: RegExpMatchArray):PositionXYZ => [Number(m[1]),Number(m[2]),Number(m[3])];

/** Interpret the registered outcome only. A coordinate in a proposed note
 * cannot bind or change the destination. Surveys can have a negative result. */
export function passageContract(step:Step):Endpoints | undefined {
  if (!step.judgment || step.verify) return;
  const criterion = normalize(step.judgment);
  if (question.test(criterion)) return;
  const action = normalize(step.do ?? '');
  const text = route.test(criterion) && affirmative.test(criterion) ? criterion :
    !question.test(action) && route.test(action) && affirmative.test(action) ? action : '';
  if (!text) return;
  const binding = coords(text).length ? text : action;
  const points = coords(binding);
  if (!points.length || points.length > 2) return {};
  const last = points.at(-1)!;
  const before = binding.slice(0,last.index);
  if (!/(?:通往|抵达|到达|至|到|前往|终点|目的地|通向|通到|目标|\bto\b|\bdestination\b)[^,;。()\[\]\n]{0,32}$/iu.test(before)) return {};
  const result:Endpoints = {to:point(last)};
  const departure = (s:string) => {
    const candidates=coords(s).filter(m=>/(?:从|起点|出发点|\bfrom\b)[^,;。()\[\]\n]{0,32}$/iu.test(s.slice(0,m.index)));
    return candidates.length===1 ? point(candidates[0]!) : undefined;
  };
  const from=(points.length===2 && departure(binding)) || (binding!==action && departure(action));
  if (from) result.from=from;
  return result;
}

export function passageHint(step:Step):string {
  const target=passageContract(step);
  if (!target?.to) return '';
  const origin=target.from ? '从['+target.from+']' : '';
  return ' '+origin+'实走至['+target.to+']';
}

function deferred(note:string):boolean {
  let pending = false;
  for (const clause of normalize(note).split(/[。;!\n]|(?:随后|后来|最终|\bbut\b)/iu)) {
    const related=route.test(clause) || /走通|实走|验走|通行|可达/u.test(clause);
    if (related && /尚未|未能|没能|没有走|还没|未通|不通|不畅|无法|不可达|待核|待验|未验证|未实测|未走|\b(?:not yet|unable to|cannot|still need)\b/iu.test(clause)) pending=true;
    else if (/(?:已|实际|成功|终于)(?:经|顺利)?(?:走通|实走|验走)|(?:路径|路线|全程)(?:已)?(?:畅通|可达|可通行)|\b(?:walked|traversed)\b/iu.test(clause)) pending=false;
    else if (related && /天亮|明天|稍后|以后|接下来|打算|计划|准备|还需|仍需|下一步|届时|\b(?:will|later|tomorrow)\b/iu.test(clause)) pending=true;
  }
  return pending;
}

// A downstream action may depend on arrival by name, without repeating
// the preceding coordinates. Only veto contradictions for that very place.
function deniesPrerequisite(step:Step,note:string):boolean {
  if (!step.judgment || step.verify || question.test(step.judgment) || question.test(step.do)) return false;
  const place=/(?:抵达|到达|走到)\s*([^,;。!\n]{1,32}?)之?后/u.exec(normalize(step.do))?.[1]?.trim();
  if (!place || !normalize(step.judgment).includes(place)) return false;
  let missing=false;
  for (const m of normalize(note).matchAll(/(尚未|还未|未能|没有|还没|没能|未|没|已经|成功|终于|已)(?:抵达|到达|走到|到)\s*/gu)) {
    if (m.input.slice(m.index+m[0].length).startsWith(place)) missing=/未|没/u.test(m[1]!);
  }
  return missing;
}

const validPoint = (p:unknown):p is PositionXYZ => Array.isArray(p) && p.length===3 && p.every(Number.isSafeInteger);
// Agents use both the supporting block and the cell they stand in.
const at = (p: PositionXYZ, target: PositionXYZ) => p[0]===target[0] && p[2]===target[2] &&
  (p[1]===target[1] || p[1]===target[1]+1);
const same = (a: PositionXYZ,b: PositionXYZ)=>a.every((v,i)=>v===b[i]);
const validBlock = (s:unknown):s is string => typeof s==='string' && /^[a-z0-9_]{1,100}$/u.test(s)
  && !/^(?:air|void_air|cave_air|water|lava)$/u.test(s);

export function validPassage(target:Endpoints, proof?:PassageReceipt):proof is PassageReceipt {
  return !!target.to && !!proof && typeof proof.dimension==='string' && !!proof.dimension &&
    validPoint(proof.from) && validPoint(proof.to) && at(proof.to,target.to) &&
    (!target.from || at(proof.from,target.from)) && !at(proof.from,target.to) &&
    validBlock(proof.originBlock) && validBlock(proof.landingBlock) &&
    Number.isFinite(proof.startedAt) && proof.arrivedAt>proof.startedAt && Number.isFinite(proof.arrivedAt) &&
    Number.isSafeInteger(proof.ticks) && proof.ticks>=2 &&
    proof.ticks>=Math.max(...proof.from.map((v,i)=>Math.abs(v-proof.to[i]!)));
}

export function passageIssue(step:Step,note:string,proof?:PassageReceipt):string|undefined {
  if (deniesPrerequisite(step,note)) return '回执仍未到达本步施工或操作地点。先抵达并核实该处的实际结果，受阻用 block';
  const target=passageContract(step);
  if (!target) return;
  if (deferred(note)) return '路线仍待核实，整备或下一步打算不能登记为通行结果。保留本步，受阻时用 block';
  if (target.to && !validPassage(target,proof))
    return '路线尚缺本步'+passageHint(step)+' 的连续记录。沿途分段走到终点站稳，传送与坐标文字无效。已在终点可 revise 明确起点，只验到达用 position，铺路用 path';
}

type Track = {target: Endpoints; start?: PositionXYZ; first?: string; since?: number; ticks:number; receipt?: PassageReceipt};

/** Bounded by the ready route steps on the five-slot board. Share the same
 * physics samples for all routes. No terrain scan, durable log or model call. */
export class PassageTracker {
  private routes=new Map<Step,Track>();
  private scope='';
  private prev?:Point;
  private lastAt=0;
  private lastGround=0;
  get active() {return this.routes.size>0;}

  sync(scope:string, ready:Step[]) {
    const next=new Map<Step,Track>();
    if (scope) for (const step of ready) {
      const target=passageContract(step);
      if (target?.to) next.set(step,(scope===this.scope && this.routes.get(step)) || {target,ticks:0,start:target.from});
    }
    if (scope!==this.scope || !next.size) this.prev=undefined;
    this.scope=scope;
    this.routes=next;
  }

  interrupt() {
    this.prev=undefined;
    for (const row of this.routes.values()) {
      row.since=undefined;
      row.ticks=0;
    }
  }

  sample(scope:string,dimension:string,now:number,p:Point|undefined,grounded:boolean,below:()=>string|undefined) {
    if (!this.active) return;
    if (!scope || this.scope!==scope) { this.sync('',[]); return; }
    if (!p || ![p.x,p.y,p.z,now].every(Number.isFinite)) { this.interrupt(); return; }
    if (this.prev && (now<this.lastAt || now-this.lastAt>1500 ||
        Math.hypot(p.x-this.prev.x,p.z-this.prev.z)>1+1e-7 || Math.abs(p.y-this.prev.y)>1+1e-7 ||
        now-this.lastGround>1500)) this.interrupt();
    this.prev={x:p.x,y:p.y,z:p.z};
    this.lastAt=now;
    if (grounded) this.lastGround=now;
    const cell:PositionXYZ=[Math.floor(p.x),Math.floor(p.y),Math.floor(p.z)];
    const support=()=>{
      try {return below();} catch {return undefined;} // chunks may unload during the tick
    };
    for (const row of this.routes.values()) {
      if (row.receipt) continue;
      if (row.since===undefined) {
        // A break must never rebase the start to the last metre of the trip.
        if (!grounded || (row.start && !(row.target.from ? at(cell,row.target.from) : same(cell,row.start)))) continue;
        const first=support();
        if (!validBlock(first)) continue;
        row.start=cell;
        row.since=now;
        row.first=first;
        row.ticks=1;
        continue;
      }
      row.ticks++;
      if (!grounded || !at(cell,row.target.to!) || at(row.start!,row.target.to!)) continue;
      const landingBlock=support();
      if (!validBlock(landingBlock)) continue;
      row.receipt={dimension,from:row.start!,to:cell,startedAt:row.since,arrivedAt:now,
        ticks:row.ticks,originBlock:row.first!,landingBlock};
    }
  }

  read(scope:string,step:Step):PassageReceipt|undefined {
    const proof=scope && this.scope===scope && this.routes.get(step)?.receipt;
    return proof ? structuredClone(proof) : undefined;
  }
}
