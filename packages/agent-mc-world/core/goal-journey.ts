import type { MinecraftGoal } from './goal-board.ts';
import type { SkillCall } from './skills.ts';
import { isPlainBoatEntityName } from './boat-entities.ts';
import type { TaskReport } from './executor.ts';

type Point = {x:number; z:number};
type Site = {anchor: readonly number[]; version: string; size: readonly number[]};
export interface RouteContext {
  scope:string;
  world:string;
  position:Point;
  goals: readonly MinecraftGoal[];
  site:(key:string)=>Site|undefined;
}
/** Read-only association. A route note may reference an existing site's exact
 * anchor. It can prompt a recheck, never grant ownership or unpause a goal. */
export function relatedSiteReview(ctx:RouteContext) {
  const links=new Map<string,{key:string;slot:number;via:number;site:Site}>();
  const candidates=ctx.goals.filter(g=>!g.blueprint && !g.kind && !g.recheckHold
    && (!g.status || g.status==='active'));
  if(!candidates.length) {
    // An approach can be completed or put on hold independently. When no
    // active work remains, an adjacent, uniquely bound project may still be
    // inspected. Never infer access rights or a movement goal from proximity.
    if (!ctx.goals.every(g=>g.status==='paused'||g.status==='blocked')) return;
    const held=ctx.goals.filter(g=>g.blueprint);
    if (held.length!==1) return;
    const project=held[0]!, key=project.blueprint!, site=ctx.site(key);
    if (!site) return;
    const [x,,z]=site.anchor, [w,,d]=site.size, p=ctx.position;
    if (!(p.x>=x!-4 && p.x<x!+w!+4 && p.z>=z!-4 && p.z<z!+d!+4)) return;
    return {key,slot:project.slot,site,via:undefined};
  }
  for(const source of ctx.goals) {
    if(!source.blueprint || source.status!=='paused' && source.status!=='blocked') continue;
    const key=source.blueprint, site=ctx.site(key);
    if(!site) continue;
    for(const g of candidates) {
      const step=g.plan.steps.find(s=>s.state==='pending');
      if(!step || typeof step.do!=='string' || !/(?:工地|施工|蓝图|工区|build site|worksite|blueprint)/i.test(step.do)) continue;
      const coords=[...step.do.matchAll(/(?:\[|\()\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*(?:\]|\))/g)];
      if(coords.length!==1 || !site.anchor.every((n,i)=>n===Number(coords[0]![i+1]))) continue;
      links.set(key,{key,slot:source.slot,via:g.slot,site});
    }
  }
  return links.size===1 ? [...links.values()][0] : undefined;
}

type Destination = [number,number] | [number,number,number];
type Route = {
  scope:string; slot:number; identity:string; at:Destination; expires:number;
  task:number; distance:number; blocked:boolean; boat?:boolean; recovery?:number; used:boolean;
};

function distance(p:Point, at:Destination) {
  return Math.hypot(p.x-at[0],p.z-at[at.length-1]!);
}

/** Only a bound site or an explicit goal probe establishes destination ownership.
 * A blocked project may be visited for inspection. This grants no build rights. */
function owner(ctx:RouteContext, at:Destination) {
  const x=at[0], z=at[at.length-1]!;
  let match:{slot:number;identity:string}|undefined;
  for (const g of ctx.goals) {
    if (g.status==='paused') continue;
    const step=g.plan.steps.findIndex(s=>s.state==='pending');
    if(step<0) continue;
    const key=g.blueprint || (g.kind==='build' ? g.target : undefined);
    const site=key ? ctx.site(key) : undefined;
    const near=site && x>=site.anchor[0]!-3 && x<site.anchor[0]!+site.size[0]!+3
      && z>=site.anchor[2]!-3 && z<site.anchor[2]!+site.size[2]!+3;
    const probe=g.plan.steps[step]!.verify?.some(p=>{
      if(p.source==='block') return Math.hypot(p.at[0]-x,p.at[2]-z)<=3;
      if(p.source!=='position'||p.region.dimension!==ctx.world) return false;
      const {min,max}=p.region;
      return x>=min[0] && x<=max[0] && z>=min[2] && z<=max[2];
    });
    if (!near && !probe) continue;
    if(match) return; // Never choose between conflicting assignments.
    match={slot:g.slot,identity:JSON.stringify([ctx.world,g.slot,g.at,g.revision??1,g.status,g.recheckHold,
      g.resumedAt,g.blockedSince,step,key,site?.version,site?.anchor])};
  }
  return match;
}

function destination(s:SkillCall):Destination|undefined {
  if(s.skill!=='goto'||s.dryRun||s.exact||s.posture||!s.at.every(Number.isSafeInteger)) return;
  const [x,y,z]=s.at as [number,number,number];
  return s.groundY ? [x,z] : [x,y,z];
}

function detour(s:SkillCall, pos:Point) {
  if(s.skill==='ride') return !s.tame && !s.equip && (!s.target || /(?:boat|raft)$/.test(s.target));
  if(s.skill==='goto') {
    const dest=destination(s);
    return dest && distance(pos,dest)<=16;
  }
  if(s.skill==='use') return !s.item || /(?:boat|raft)$/.test(s.item);
  return ['swim','swap_hands','equip','eat','look','observe','check','probe','menu_close'].includes(s.skill);
}

/**
 * One outstanding trip, independent of the last body receipt. Side tasks never
 * advance the parent goal. The sole automatic follow-up is a fresh walk-only
 * path after a verified recovery. No edit, click, or script is replayed.
 */
export class GoalJourney {
  private current?:Route;
  clear(){ this.current=undefined; }
  get tracking(){ return !!this.current; }

  private valid(ctx:RouteContext,now:number){
    const r=this.current;
    if(!r || now>=r.expires || r.scope!==ctx.scope || owner(ctx,r.at)?.identity!==r.identity) return;
    return r;
  }

  accept(ctx:RouteContext, id:number, steps:readonly SkillCall[], now:number){
    const prev=this.valid(ctx,now);
    const dest=steps.length===1 ? destination(steps[0]!) : undefined;
    const goal=dest && owner(ctx,dest);
    if(dest && goal && distance(ctx.position,dest)>12){
      this.current={...goal,scope:ctx.scope,at:dest,task:id,expires:now+10*60_000,
        distance:distance(ctx.position,dest),blocked:false,used:false};
    } else if(prev?.blocked && steps.length && steps.every(s=>detour(s,ctx.position))) {
      if(steps.some(s=>s.skill==='ride')) prev.boat=true;
      prev.recovery=id;
    } else this.clear();
  }

  settle(ctx:RouteContext,r:TaskReport,now:number){
    const trip=this.valid(ctx,now);
    if(!trip){this.clear();return;}
    if(r.taskId!==trip.task && r.taskId!==trip.recovery) return;
    if(r.kind==='cancelled'||r.kind==='superseded'){this.clear();return;}
    if(r.taskId===trip.task){
      if(r.kind==='done'){this.clear();return;}
      if(r.kind==='partial'||r.kind==='blocked') trip.blocked=true;
      return;
    }
    // A hand swap or an accepted operation is not proof of making landfall.
    if(trip.boat && !r.steps?.some(s=>{
      const effect=s.observedEffect;
      if (s.rideEvidence?.operation!=='recover' || s.outcome!=='ok' || !effect?.changed.inventory) return false;
      const before=effect.before.inventory, after=effect.after.inventory;
      return before && after && Object.entries(after).some(([item,n])=>isPlainBoatEntityName(item) && n>(before[item]??0));
    })) return;
    if(!trip.blocked || trip.used || r.kind!=='done' || !r.steps?.some(s=>s.outcome==='ok'
      && (s.skill==='ride'||s.skill==='swim'||s.skill==='goto')
      && (s.observedEffect?.changed.position || (s.skill==='ride'&&s.observedEffect?.changed.inventory)))) return;
    const remaining=distance(ctx.position,trip.at);
    if(remaining<=6){ this.clear();return; }
    if(remaining>trip.distance-4) return;
    return {trip,after:r.taskId};
  }

  /** A measured same-world escape may clear an obstruction. A repeated
   * teleport or a retreat away from the goal cannot justify retracing it. */
  afterEscape(ctx:RouteContext, now:number, repeated:boolean) {
    const trip=this.valid(ctx,now);
    if(!trip?.blocked || trip.used || trip.boat || repeated) return;
    const remaining=distance(ctx.position,trip.at);
    if(remaining<=6){ this.clear();return; }
    if(remaining>trip.distance-4) return;
    return {trip,after:trip.recovery};
  }

  take(ctx:RouteContext, token:NonNullable<ReturnType<GoalJourney['settle'|'afterEscape']>>,now:number){
    const r=this.valid(ctx,now);
    if(!r || r!==token.trip || r.recovery!==token.after || r.used || distance(ctx.position,r.at)<=6) return;
    r.used=true;
    return {slot:r.slot,step:{skill:'goto' as const,at:[...r.at],walkOnly:true as const}};
  }

  hint(ctx:RouteContext,now:number){
    const trip=this.valid(ctx,now);
    if(!trip?.blocked) return '';
    return '续程 #'+trip.slot+' 目的地 ['+trip.at.join(',')+'] 尚未确认抵达。途中动作不算原目标完成。先解决当前障碍，安全后续走；若已到场则先复核。';
  }
}
