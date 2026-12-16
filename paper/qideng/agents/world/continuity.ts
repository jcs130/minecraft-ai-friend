import { createHash } from 'node:crypto';
import { ActionMonitor, AutonomySession, createTurnPoll, type ActivityOption } from 'agent-mc-world/autonomy';
import { hash, record, shortId, type Receipt, type Row, type Scene } from './seat.ts';

const polls=createTurnPoll(s=>createHash('sha256').update(s).digest('hex'));
const cell=(v:unknown): number[] | undefined => Array.isArray(v) && v.length===3 && v.every(Number.isFinite)
  ? v.map(x=>Math.floor(x)) : undefined;
const list=(v:unknown)=>Array.isArray(v)?v.filter(record):[];
const option=(a:string)=>['move','follow'].includes(a)?'travel':['talk','consult'].includes(a)?'visit':'supplies';

function opportunities(s:Scene):ActivityOption[]{
  const f=s.facts;
  if(s.sceneIncomplete||f.alive!==true||f.menu!=='CRAFTING'||f.cursor)return [];
  const dangerous=Number(f.health)<8 || Number(f.fireTicks)>0 || list(f.entities).some(e=>e.hostile);
  const items=list(f.inventory);
  const hungry=Number(f.food)<16;
  const safeFood=items.some(it=>it.edible && /^(minecraft:)(bread|apple|cooked_beef|baked_potato|cooked_porkchop|cooked_chicken)$/.test(String(it.itemId)));
  const nearby=list(f.entities).some(e=>typeof e.characterId==='string' && Number(e.bodyGeneration)>0);
  // Visibility of a merchant does not imply acceptance of a joint goal.
  return [
    {id:'supplies',kind:'prepare',available:hungry && safeFood,value:9,cost:1,risk:0},
    {id:'visit',kind:'explore',available:!dangerous && nearby,value:6,cost:2,risk:1},
    {id:'travel',kind:'explore',available:!dangerous && f.onGround===true && Array.isArray(f.walkCells)
      && f.walkCells.length>1,value:3,cost:3,risk:1},
    {id:'safety',kind:'inspect',available:dangerous,value:10,cost:1,risk:0},
  ];
}

export class Continuity {
  private scope='';
  private core=new AutonomySession();
  private monitor=new ActionMonitor();
  private unresolved=new Set<string>();
  private held=false;

  constructor(ids:string[]=[]) {
    for(const id of ids)this.pending(id,'previous');
  }
  get blocked(){return [...this.unresolved];}
  get muted(){return this.held;}
  hold(){
    this.held=true;
    this.core.hold();
  }
  pending(id:string,action:string, now=Date.now()){
    if(!shortId(id)||this.unresolved.has(id))return;
    this.core.pending(id);
    this.unresolved.add(id);
    this.monitor.watch(id,action,now);
  }
  due(now:number){return this.monitor.take(now);}
  resolved(r:Receipt){
    if(!r.terminal||!r.verified||!this.unresolved.has(r.requestId))return false;
    this.monitor.finish(r.requestId);
    this.unresolved.delete(r.requestId);
    this.core.resolve(r.requestId);
    return true;
  }
  read(s:Scene,call:string,now=Date.now()){
    const f=s.facts;
    const anchor=cell(f.position)!;
    const where=hash([s.serverId,s.actorId,s.bodyUuid,s.leaseId,s.generation,s.worldKey,s.worldUuid]);
    if(where!==this.scope){
      this.scope=where;
      this.core=new AutonomySession();
      if(this.held)this.core.hold();
      for(const id of this.unresolved)this.core.pending(id);
    }
    const key=polls.observationKey(s.leaseId,{scope:where,realm:s.serverId,world:s.worldKey},{},anchor);
    // Exclude wall clock/sequence, volatile entity IDs and sub-block motion from the read revision.
    const things=list(f.entities).map(e=>[e.uuid,e.bodyGeneration,cell(e.position)]).sort();
    const revision=hash([f.alive,f.health,f.food,f.fireTicks,f.menu,f.selectedSlot,f.inventory,
      f.day,f.rain,things,s.events.map(e=>e.seq),f.walkCells,f.stepEdges,f.focus,f.companion]);
    const streak=key?this.core.inspected(key,revision,call,now):undefined;
    const advice=this.core.advise(now,opportunities(s),!!streak?.repetitive);
    return {repeatReadKey:key,advice,streak:streak?.streak,change:this.core.changeNeeded(now),
      unresolved:this.blocked};
  }

  result(r:Receipt,now=Date.now()){
    if(!r.terminal){this.pending(r.requestId,r.action||'unknown',now);return;}
    this.resolved(r);
    if(r.replayed||!r.verified||!r.action||r.action==='stop')return;
    const e=r.evidence;
    if (r.status==='completed' && r.worldKey && ['move','follow'].includes(r.action)){
      const start=cell(e.before),end=cell(e.after);
      if(start&&end){
        if(Number(e.steps)>0)this.core.admitted([{skill:r.action}]);
        return {route:this.core.routeReview(r.requestId,r.worldKey,start,end,now),change:this.core.changeNeeded(now)};
      }
    }
    const physical=r.status==='completed' && (Number(e.consumed)>0 || Number(e.produced)>0
      || Number(e.transferred)>0 || Number(e.crafted)>0 || Number(e.received)>0 || (r.action==='respawn' && Number(e.health)>0)
      || record(e.event) && e.event.cancelled===false && ['break','hit','resident_reply','partner_reply'].includes(String(e.event.type)));
    if(physical && !['talk','consult'].includes(r.action))this.core.admitted([{skill:r.action}]);
    if(physical||r.status!=='completed'||['move','follow'].includes(r.action))
      this.core.outcome(r.requestId,option(r.action),physical?'advanced':r.status==='completed'?'unchanged':'blocked',now);
    return {change:this.core.changeNeeded(now)};
  }
  idle(now:number,idle:boolean){
    if(this.held||this.blocked.length)return null;
    return this.core.idle(now,true,!idle);
  }
}

export function visible(s:Scene, observationId:string, feedback:Row) {
  // The process has already filtered move targets. The edges are a
  // per-sample transport detail and should not become model arguments.
  const {stepEdges:_graph,...facts}=s.facts;
  return {observationId,worldKey:s.worldKey,worldUuid:s.worldUuid,sampledAt:s.sampledAt,sequence:s.sequence,
    facts,sceneIncomplete:!!s.sceneIncomplete,events:s.events.map(({text:_ignored,...event})=>event),feedback};
}
