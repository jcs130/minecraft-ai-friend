import type { SkillCall } from './skills.ts';
import type { ObservedEffect } from '../src/contracts/observed-effect.ts';

import { procedureHash } from './support/procedure.ts';
import { isPlainBoatEntityName } from './boat-entities.ts';

/** A short-lived receipt subject, never a replayable practice input. Mount
 * IDs are connection-local and the mount may already be gone at settlement. */
export interface RideEvidence {
  entityId: number;
  operation: 'drive' | 'dismount' | 'recover';
  dryAfter?: true;
}
export function rideSubject(call: Extract<SkillCall, {skill:'ride'}>, vehicle?: {id?:number; name?:string}|null): RideEvidence | undefined {
  if (call.recover && Number.isSafeInteger(call.entityId)) return {entityId:call.entityId!, operation:'recover'};
  if ((!call.off && !call.to) || !Number.isSafeInteger(vehicle?.id) || !isPlainBoatEntityName(vehicle?.name)
    || (call.entityId !== undefined && call.entityId !== vehicle?.id)) return;
  return {entityId:vehicle!.id!, operation:call.off ? 'dismount' : 'drive'};
}

export function soilConflictEvidence(version:string,anchor:readonly number[],
  conflicts:readonly {kind:string;pos:[number,number,number];expect:string;actual:string}[],
  recordedHere:(pos:[number,number,number])=>boolean):SiteReadback|undefined {
  let grown=0,recorded=0;
  for(const c of conflicts){
    if(c.kind!=='wrong-block'||!/^(?:minecraft:)?dirt$/.test(c.expect)
        ||!/^(?:minecraft:)?grass_block(?:\[.*\])?$/.test(c.actual))continue;
    grown++;
    if(recordedHere(c.pos))recorded++;
  }
  return grown ? {binding:procedureHash([version,anchor]),conflicts:conflicts.length,grown,recorded,exact:false} : undefined;
}

/** Only replayable operands. Never copy task labels, chat, scripts, commands or raw arguments. */
export interface SiteReadback {
  /** Version + anchor fingerprint. Never identify a project by its mutable name. */
  binding: string;
  conflicts:number;
  grown:number;
  recorded:number;
  exact:boolean;
}
export interface RecoveryInput {
  site?:SiteReadback;
  item?: string;
  count?: number;
  fuel?: string;
  sources?: [number,number,number][];
  exact?: boolean;
  horizontal?: boolean;
}
export function recoveryInput(call: SkillCall | undefined, effect: ObservedEffect,
  lookup?: (item:string)=>{x:number;y:number;z:number;observedAt?:number}[]|undefined): { practiceInput?: RecoveryInput } {
  if (!call || call.skill!==effect.skill || ('dryRun' in call && call.dryRun)) return {};
  const recorded=(item:string):RecoveryInput=>{
    // One read, no container opens. Never let a bad history row block task completion.
    try{
      const now=Date.now();
      const sources=lookup?.(item)?.filter(r=>r.observedAt&&now>=r.observedAt&&now-r.observedAt<3600_000
        &&[r.x,r.y,r.z].every(Number.isSafeInteger)).sort((a,b)=>b.observedAt!-a.observedAt!)
        .slice(0,4).map(r=>[r.x,r.y,r.z] as [number,number,number]);
      return sources?.length?{sources}:{};
    }catch{return {};}
  };
  if (call.skill==='goto') return {practiceInput:{exact:!!call.exact,horizontal:!!call.groundY}};
  if (call.skill==='tunnel' && !call.spiral && effect.at) return {practiceInput:{}};
  const id=(s?:string)=>s && /^[a-z0-9_]{1,64}$/.test(s) ? s : undefined;
  if (call.skill==='craft' && id(call.item) && !call.grid) return {practiceInput:{item:call.item,count:call.count}};
  if (call.skill==='smelt' && id(call.input) && id(call.fuel))
    return {practiceInput:{item:call.input,fuel:call.fuel,count:call.count,...recorded(call.fuel)}};
  if (call.skill==='take' && id(call.item) && call.count && !call.all && !call.pick)
    return {practiceInput:{item:call.item,count:call.count,...recorded(call.item!)}};
  if (call.skill==='build' && !('blueprint' in call) && !call.temporary && id(call.material)
    && ('on' in call ? call.on.length===1 && !!effect.at : call.anchors.length===1 && !call.shape))
    return {practiceInput:{item:call.material,count:1}};
  return {};
}
