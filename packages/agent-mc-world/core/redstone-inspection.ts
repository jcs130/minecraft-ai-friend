import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { observedBlock } from './perception-sight.ts';

type Cell = readonly [number,number,number];
type Side = 'east'|'west'|'south'|'north';
type Sample = { name:string; fullTop?:boolean; facing?:string; extended?:boolean };
export interface CircuitArea {
  min:Cell;
  max:Cell;
  outputs:readonly Cell[];
}
export interface CircuitSurvey {
  /** Visible landing cells on stable, non-moving full supports. Not proof of connectivity or access. */
  wireSites:Cell[];
  /** Installed dust resting on moving supports. It may pop when the piston extends. */
  fragileDust:Cell[];
  controls:{ref:Cell;face:Side;at:Cell;back:boolean}[];
  switches:{at:Cell;ref:Cell}[];
}
const offsets = {east:[1,0,0],west:[-1,0,0],south:[0,0,1],north:[0,0,-1],up:[0,1,0],down:[0,-1,0]} as const;
const faces=Object.keys(offsets) as (keyof typeof offsets)[];
const air=(s?:Sample)=>s?.name==='air'||s?.name==='cave_air';
const piston=(s?:Sample)=>s?.name==='piston'||s?.name==='sticky_piston';
const moves=(s?:Sample)=>piston(s)||s?.name==='moving_piston'||s?.name==='piston_head';
function valid(p:Cell){return Array.isArray(p)&&p.length===3&&p.every(n=>Number.isSafeInteger(n)&&Math.abs(n)<30_000_000);}
function plus(p:Cell,d:Cell):Cell{return [p[0]+d[0],p[1]+d[1],p[2]+d[2]];}

/** Geometry only. This never creates permissions, opens hidden cells, or issues input. */
export function surveyCircuit(area:CircuitArea, read:(at:Cell)=>Sample|undefined):CircuitSurvey {
  const out:CircuitSurvey={wireSites:[],fragileDust:[],controls:[],switches:[]};
  const {min,max,outputs}=area;
  const inside=(p:Cell)=>p.every((v,i)=>v>=min[i]!&&v<=max[i]!);
  if (!valid(min)||!valid(max)||!inside(min)||!Array.isArray(outputs)||!outputs.length||outputs.length>12
    ||new Set(outputs.map(p=>Array.isArray(p)?p.join():null)).size!==outputs.length
    || outputs.some(q=>!valid(q)||!inside(q)) || (max[0]-min[0]+1)*(max[2]-min[2]+1)>96) return out;
  const cells=new Map<string,Sample|undefined>();
  const get=(p:Cell)=>{
    const k=p.join();
    if(!cells.has(k))cells.set(k,read(p));
    return cells.get(k);
  };
  const excluded=new Set(outputs.map(p=>p.join()));
  for(const p of outputs){
    const part=get(p);
    if(!piston(part))continue;
    if(part?.facing && Object.hasOwn(offsets,part.facing))
      excluded.add(plus(p,offsets[part.facing as keyof typeof offsets]).join());
    else for(const face of faces)excluded.add(plus(p,offsets[face]).join());
    const above=plus(p,offsets.up);
    if(inside(above)&&get(above)?.name==='redstone_wire')out.fragileDust.push(above);
  }
  for(const ref of outputs){
    const part=get(ref);
    if(!part || (!piston(part)&&part.name!=='redstone_lamp'))continue;
    const isPiston=piston(part);
    if(isPiston&&(!part.facing||!Object.hasOwn(offsets,part.facing)||part.extended!==false))continue;
    const candidates:CircuitSurvey['controls']=[];
    let hasControl=false;
    for(const face of faces){
      const d=offsets[face],at=plus(ref,d);
      if(!inside(at)||excluded.has(at.join()))continue;
      const site=get(at);
      if(site?.name.endsWith('_button')){
        out.switches.push({ref,at});hasControl=true;
      }
      if(face==='up'||face==='down'||!air(site))continue;
      // Prefer the back, which remains a full face on extension.
      const back=isPiston&&offsets[part.facing as keyof typeof offsets].every((v,i)=>v===-d[i]!);
      candidates.push({ref,at,face,back});
    }
    if(!hasControl&&candidates.length){
      const best=candidates.find(c=>c.back)??candidates[0]!;
      out.controls.push(best);
      excluded.add(best.at.join());
    }
  }
  for(let x=min[0];x<=max[0];x++)for(let z=min[2];z<=max[2];z++){
    const at:Cell=[x,min[1],z];
    if(excluded.has(at.join())||!air(get(at)))continue;
    const below=get(plus(at,offsets.down));
    if(below?.fullTop&&!moves(below))out.wireSites.push(at);
  }
  return out;
}

/** The lower support may be outside a site. It is observed only and never a work target. */
export function visibleCircuitSurvey(bot:Bot,area:CircuitArea):CircuitSurvey {
  return surveyCircuit(area,at=>{
    const pos=new Vec3(...at);
    try {
      if (!bot?.entity?.position || bot.entity.position.distanceTo(pos)>12) return;
      if(!observedBlock(bot,pos))return;
      const block=bot.blockAt(pos,false);
      if(!block)return;
      const props=block.getProperties?.()??{};
      return {name:block.name,fullTop:block.boundingBox==='block'&&block.shapes?.some(s=>
        s[0]===0&&s[2]===0&&s[3]===1&&s[4]===1&&s[5]===1),
        facing:typeof props.facing==='string'?props.facing:undefined,
        extended:typeof props.extended==='boolean'?props.extended:undefined};
    }catch{return;}
  });
}
