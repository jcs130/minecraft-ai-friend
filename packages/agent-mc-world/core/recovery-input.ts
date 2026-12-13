import type { SkillCall } from './skills.ts';
import type { ObservedEffect } from '../src/contracts/observed-effect.ts';

/** Only replayable operands. Never copy task labels, chat, scripts, commands or raw arguments. */
export interface RecoveryInput {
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
