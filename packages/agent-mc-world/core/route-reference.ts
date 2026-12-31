import type { SkillCall } from './skills.ts';

/** A digit-only UUID prefix is especially easy to misread as a waypoint.
 * Only match all three positive integer components, in order, against live
 * attested IDs. Never block an escape, local placement, relative movement,
 * another world or an independently located horizontal destination. */
export function opaqueRouteIssue(steps:readonly SkillCall[], world:string|null, from:Position,
    identifiers:()=>readonly string[], verified?:()=>readonly [number,number]|undefined):string|null {
  if (!world || !Number.isFinite(from.x) || !Number.isFinite(from.z)) return null;
  let ids:readonly string[]|undefined;
  for (const [i,step] of steps.entries()) {
    if (step.skill==='server_travel') break;
    if (step.skill!=='goto' || step.dryRun || step.groundY || step.dimension &&
        (step.dimension.includes(':') ? step.dimension : 'minecraft:'+step.dimension)!==world) continue;
    const [x,y,z]=step.at;
    if (typeof x!=='number' || typeof y!=='number' || typeof z!=='number' ||
        ![x,y,z].every(v=>Number.isSafeInteger(v)&&v>=0) || Math.hypot(x-from.x,z-from.z)<48) continue;
    const digits=''+x+y+z;
    if (digits.length!==8) continue;
    ids??=identifiers();
    if (!ids.some(id=>typeof id==='string' && id.startsWith(digits+'-') &&
        /^\d{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/iu.test(id))) continue;
    const at=verified?.();
    if (!at || at[0]!==x || at[1]!==z)
      return '第 '+(i+1)+' 步未出发。三项数字拼接后正好是当前场次编号的前段。编号不提供地点，请从本世界的现场、地标或任务位置核实坐标，勿按编号赶路。';
  }
  return null;
}

/** Optional, read-only navigation reference. A server pack must match the
 * authenticated actor, live attempt and current goal before offering it.
 * A reference is not an entrance, an authorization, or completion proof. */
export interface RouteReference {
  world: string;
  slot: number;
  scope: string;
  at: readonly [number, number];
}
type Position = {x:number; z:number};

export function routeBearing(ref: RouteReference, world: string | null | undefined, from: Position) {
  if (!world || world!==ref.world || !ref.scope || !Number.isSafeInteger(ref.slot) ||
      !Number.isFinite(from.x) || !Number.isFinite(from.z) || ref.at.length!==2 ||
      !ref.at.every(n=>Number.isSafeInteger(n)&&Math.abs(n)<=30_000_000)) return;
  const [x,z]=ref.at, dx=x-from.x, dz=z-from.z;
  const distance=Math.round(Math.hypot(dx,dz));
  const heading=['东','东南','南','西南','西','西北','北','东北'][(Math.round(Math.atan2(dz,dx)*4/Math.PI)+8)%8];
  const text='[目标 #'+ref.slot+' 路向] 参考点 ['+x+','+z+']，'+
    (distance<=24?'约余'+distance+'格，就近找入口和可走通道':'向'+heading+'约'+distance+'格，沿途避险，受阻先找侧路，再接回原方向')+
    '。接近不算达成。';
  return {text,distance,scope:JSON.stringify([world,ref.scope,ref.slot,x,z]),
    divergence(at:readonly unknown[]) {
      if (at.length!==2 && at.length!==3 || !at.every((n):n is number=>Number.isFinite(n))) return;
      const tx=at[0]!,tz=at[at.length-1]!;
      const length=Math.hypot(tx-from.x,tz-from.z);
      const loss=Math.round(Math.hypot(tx-x,tz-z))-distance;
      // Short sidesteps, lateral scouting and local access searches are normal.
      if (distance>=64 && length>=48 && loss>=length*0.5)
        return '该终点会远离约'+loss+'格。'+text+' 按原目标可用 goto.at=['+x+','+z+']；有意绕行、补给或避险可显式指定 goto 落点。';
    }};
}

/** Keep only dispatched, direct legs. An interrupted or queued walk isn't a
 * distance measurement, nor should a late result be attributed to a new run. */
export class RouteLegs {
  private starts=new Map<number,{scope:string;distance:number}>();
  clear(){ this.starts.clear(); }
  start(id:number, reading:NonNullable<ReturnType<typeof routeBearing>>) {
    if (this.starts.size>=16) this.starts.delete(this.starts.keys().next().value!);
    this.starts.set(id,{scope:reading.scope,distance:reading.distance});
  }
  finish(id:number,reading:ReturnType<typeof routeBearing>) {
    const before=this.starts.get(id);
    this.starts.delete(id);
    if (!reading || before?.scope!==reading.scope) return '';
    const delta=before.distance-reading.distance;
    return '本段净'+(delta===0?'距离未变':(delta>0?'接近':'远离')+Math.abs(delta)+'格')+'。'+reading.text;
  }
}
