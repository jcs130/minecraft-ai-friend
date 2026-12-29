import type { Bot } from 'mineflayer';
import type { GoalPlan } from './goal-plan.ts';
import type { NormalizedBlueprint, PositionXYZ } from './blueprint.ts';
import { pathClearance, type PathProbe } from './path-proof.ts';
import { SkillBlocked, type BlueprintDesk, type BlueprintSite } from './skill-context.ts';

const key=(at:PositionXYZ)=>at.join(',');
const column=(x:number,z:number)=>x+','+z;
const reject=(reason:string):never=>{throw new SkillBlocked(reason,[],'local','route-obstructed');};
const neighbors=[[1,0],[-1,0],[0,1],[0,-1]] as const;

interface Deck {
  matched?:string;
  anchor:string;
  deck:Map<string,PositionXYZ>;
  material:string;
}
const layouts=new WeakMap<NormalizedBlueprint,Deck>();

/** A blueprint is immutable per revision. Rebinding it moves the whole footprint.
 * Cache only the planned shape, never a world reading, permission or progress. */
function layout(site: BlueprintSite): Deck {
  if (!site.anchor || !site.versionId || site.blueprint.site_mode!=='retrofit')
    return reject('需要当前世界已绑定的窄路改造蓝图');
  const anchor=key(site.anchor), cached=layouts.get(site.blueprint);
  if (cached?.anchor===anchor) return cached;
  const deck=new Map<string,PositionXYZ>();
  const [ax,ay,az]=site.anchor;
  let material:string|undefined;
  let volume=0;
  for (const [y,layer] of site.blueprint.layers.entries()) {
    for (const [z,row] of layer.entries()) {
      for (const [x,state] of row.entries()) {
        if (++volume>160_000) return reject('验走范围过大，请分段');
        const name=state.replace(/^minecraft:/,'');
        if (name==='structure_void') continue;
        if (!['cobblestone','stone_bricks','spruce_planks'].includes(name) ||
          (material && name!==material)) return reject('只支持单一铺材的窄路蓝图，不穿越建筑');
        material=name;
        deck.set(column(ax+x,az+z),[ax+x,ay+y,az+z]);
      }
    }
  }
  if (!material || deck.size>256) return reject('需要已绑定的窄路，长路分段验走');
  const result={anchor,deck,material};
  layouts.set(site.blueprint,result);
  return result;
}

export function plannedFloor(site:BlueprintSite,x:number,z:number):PositionXYZ|undefined {
  const p=layout(site).deck.get(column(x,z));
  return p && [...p];
}

/** Use only the approved deck. A terrain shortcut, gap jump or diagonal is not an edge. */
export function deckRoute(site:BlueprintSite, from:PositionXYZ, to:PositionXYZ) {
  const {deck,material}=layout(site);
  const top=(p:PositionXYZ)=>deck.get(column(p[0],p[2]))?.[1]===p[1];
  if (!top(to)) return reject('to 应为已绑定蓝图中的路面方块坐标，脚站在它上方');
  if (!top(from)) return reject('请先站在已绑定窄路的起点铺材上，从脚下开始逐格验走');
  if (key(from)===key(to)) return reject('已经位于终点，一处落脚不能证明全程');
  const queue=[from];
  const prior=new Map<string,PositionXYZ|null>([[key(from),null]]);
  for (const p of queue) {
    if (key(p)===key(to)) {
      const path:PositionXYZ[]=[];
      for(let u:PositionXYZ|null|undefined=p;u;u=prior.get(key(u))) path.push(u);
      if(path.length>128) return reject('验走超过128格，请分段');
      return {path:path.reverse().map(at=>[...at] as PositionXYZ),material};
    }
    for(const [dx,dz] of neighbors) {
      const n=deck.get(column(p[0]+dx,p[2]+dz));
      if(!n || Math.abs(n[1]-p[1])>1 || prior.has(key(n))) continue;
      prior.set(key(n),p);
      queue.push(n);
    }
  }
  return reject('蓝图内两点之间没有正交连续、相邻高差≤1的铺面，未改道');
}

type Desk=Pick<BlueprintDesk,'get'|'keys'>;
type Cell={x:number;y:number;z:number};
type Scope={desk:Desk;paths:PathProbe[]};
const sources=new WeakMap<Bot,()=>Scope|undefined>();

// A numeric length is a shape constraint, never evidence of a finished road.
export function boundPavingLength(desk:Desk, p:PathProbe):number|undefined {
  const site=matchingPavement(desk,p);
  return site ? layout(site).deck.size : undefined;
}

/** Re-evaluate session, world, anchors and contract on each candidate and at dispatch. */
export function installPavedSpace(bot:Bot, read:()=>Scope|undefined) {
  sources.set(bot,read);
}

/** Older plans lack planner provenance. Require the actual path contract to
 * cover every column at this anchor, not a guessed title or a road-like material. */
export function matchesPavement(site:BlueprintSite, p:PathProbe):boolean {
  if (!site.anchor || site.startedAt==null || site.blueprint.site_mode!=='retrofit') return false;
  try {
    const shape=layout(site);
    const {deck,material}=shape;
    if (material!==p.is.replace(/^minecraft:/,'') || deck.size<p.minCells ||
        deck.get(column(p.at[0],p.at[2]))?.[1]!==p.at[1] || deck.get(column(p.to[0],p.to[2]))?.[1]!==p.to[1]) return false;
    const span=key(p.at)+'>'+key(p.to);
    if (shape.matched===span) return true;
    if (deckRoute(site,p.at,p.to).path.length!==deck.size) return false;
    shape.matched=span;
    return true;
  } catch (e) {
    if (e instanceof SkillBlocked) return false;
    throw e;
  }
}

export function matchingPavement(desk:Desk,p:PathProbe): BlueprintSite|undefined {
  let match:BlueprintSite|undefined;
  for (const key of desk.keys()) {
    const site=desk.get(key);
    if (!site || !matchesPavement(site,p)) continue;
    if (match) return; // never select arbitrarily
    match=site;
  }
  return match;
}

/** Only the planned solids, the two clearance cells, and the extra jump cell
 * on the low side of an ascent. No ban on using the rest of the bounding box. */
function reservation(site:BlueprintSite, paths:PathProbe[], {x,y,z}:Cell) {
  if (!site.anchor || (site.startedAt==null && !site.protectExisting) || site.blueprint.site_mode!=='retrofit') return;
  const [ax,ay,az]=site.anchor,[sx,sy,sz]=site.blueprint.size_xyz;
  if (x<ax || z<az || x>=ax+sx || z>=az+sz || y<ay || y>=ay+sy+3) return;
  if (!site.pavedTrail && !paths.some(p=>matchesPavement(site,p))) return;
  let shape:Deck;
  try { shape=layout(site); }
  catch (e) { if (e instanceof SkillBlocked) return; throw e; }
  const {deck,material}=shape;
  const floor=deck.get(column(x,z));
  if (!floor) return;
  if (y<=floor[1]) {
    const state=site.blueprint.layers[y-ay]?.[z-az]?.[x-ax];
    return state?.replace(/^minecraft:/,'')===material ? {kind:'paving',material} : undefined;
  }
  if (y<=floor[1]+2 || (y===floor[1]+3 && neighbors.some(([dx,dz])=>
      deck.get(column(x+dx,z+dz))?.[1]===floor[1]+1))) return {kind:'clearance',material};
}

/** Local project protection is independent of server claims. A generic
 * built:remove is not consent to tear down the route we are verifying. */
export function pavingConflict(bot:Bot, op:'break'|'place', cell:Cell, block:string|null|undefined):string|undefined {
  const src=sources.get(bot)?.();
  if (!src) return;
  const material=block?.replace(/^minecraft:/,'');
  for (const name of src.desk.keys()) {
    const site=src.desk.get(name);
    if (!site) continue;
    const zone=reservation(site,src.paths,cell);
    if (!zone) continue;
    const here='蓝图「'+site.key+'」['+[cell.x,cell.y,cell.z]+']';
    if (zone.kind==='paving') {
      if (op==='break' ? material===zone.material : material!==zone.material)
        return here+'是保留的路面或支撑，仅补 '+zone.material+'。请在路外开挖或放设施；改线先修订原图。';
    } else if (op==='place' && !pathClearance(material??null)) {
      return here+'须留通行净空，设施和垫脚请放在路外。';
    }
  }
}


// A named break can also be attached to one explicit coordinate in
// a manual step. Do not parse project prose, inventories or travel history.
function* breakPoints(action:string) {
  const gap=/(?:断点|断口|断路处|缺口|破损处|补路点|\b(?:road|path|trail) (?:gap|break)\b)/iu;
  for (const part of action.normalize('NFKC').split(/[;。!?\n]/u)) {
    if (!gap.test(part)) continue;
    for (const point of part.matchAll(/[\[(]\s*(-?\d{1,8})\s*,\s*(-?\d{1,5})\s*,\s*(-?\d{1,8})\s*[\])]/gu)) {
      const head=part.slice(0,point.index).trimEnd(), tail=part.slice(point.index+point[0].length).trimStart();
      if (/(?:取料|补给|备料|营地|仓库|箱子|途经|中转|并非|不是|曾经|原先|排除|另一个|疑似|可能|是否|无需|若|从|经过|\b(?:via|from|storage|camp)\b)[^,]{0,24}$/iu.test(head)) continue;
      const before=head.match(gap);
      const namedBefore=before && /^(?:(?:位置|处|位于|坐标|在|为|:)\s*)*$/u.test(head.slice(before.index!+before[0].length));
      const namedAfter=tail.search(gap)===0 && !/^(?:断点|缺口)(?:吗|是否|已排除)/u.test(tail);
      if (namedBefore || namedAfter) {
        const at=point.slice(1).map(Number) as PositionXYZ;
        yield {min:at,max:at};
      }
    }
  }
}

/** A position attached to a claimed break must approach the actual
 * trace. Remote errands, waypoints and ambiguous projects are not gaps.
 * This checks plan consistency only and never awards a step. */
export function pavedRepairIssue(desk:Desk, p:PathProbe, plan:GoalPlan):string|undefined {
  let shape:Deck|undefined;
  for (const [i,step] of plan.steps.entries()) {
    if (!/(?:断点|断口|断路处|缺口|破损处|补路点|\b(?:road|trail|path) (?:gap|break)\b)/iu.test(step.do)) continue;
    const errand=/(?:取料|补给|取回|备料|采集|仓库|箱子|途经|中转|\b(?:stock|storage|supply|via|fetch)\b)/iu.test(step.do);
    const checks=errand ? [] : (step.verify??[]).flatMap(v=>v.source==='position' && v.region.dimension===p.dimension ? [v.region] : []);
    const approaches=step.judgment && !step.verify?.length ? [...breakPoints(step.do)] : checks;
    for (const {min,max} of approaches) {
      if (!shape) {
        const site=matchingPavement(desk,p);
        if (!site) return;
        shape=layout(site);
      }
      // Allow approaches within six blocks of any planned floor or
      // standing cell, including a switchback outside the endpoint box.
      if (![...shape.deck.values()].some(cell=>cell.every((x,k)=>
        x<=max[k]!+6 && x+(k===1?1:0)>=min[k]!-6))) {
        return '第'+(i+1)+'步断点区域 ['+min+'] 至 ['+max+'] 不在已绑定路段 ['+p.at+'] → ['+p.to+'] 附近。'
          +'回到原图复核，异地工作另立目标。';
      }
    }
  }
}
