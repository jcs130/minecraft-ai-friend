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
  /** A direct wall mount on an immobile face only. */
  controls:{ref:Cell;face:Side;at:Cell;back:boolean}[];
  /** Button on top of an independent, conducting block beside or above the
   * output. supportName is null when a solid block must be installed first. */
  fixedControls?:{ref:Cell;at:Cell;support:Cell;supportName:string|null;face:Side|'up'}[];
  /** A non-rear mount may pop on extension. Never tell the caller to replace it. */
  unstableControls?:{ref:Cell;at:Cell}[];
  /** Visible swept cells. Do not obstruct them during a repair. */
  strokes?:Cell[];
  /** Actual visible facing and front cell, not a recommended design. */
  actuators?:{at:Cell;name:string;facing:string;stroke:Cell}[];
  switches:{at:Cell;ref:Cell}[];
}
const offsets = {east:[1,0,0],west:[-1,0,0],south:[0,0,1],north:[0,0,-1],up:[0,1,0],down:[0,-1,0]} as const;
const faces=Object.keys(offsets) as (keyof typeof offsets)[];
const air=(s?:Sample)=>s?.name==='air'||s?.name==='cave_air';
const piston=(s?:Sample)=>s?.name==='piston'||s?.name==='sticky_piston';
// Whitelist common full redstone conductors. A collision shape alone does
// not establish conduction (glass), nor does a name prove attachment.
const stable=(s?:Sample)=>s?.fullTop===true&&/^(?:[a-z_]+_planks|stone|(?:mossy_)?stone_bricks|cobblestone|dirt|redstone_lamp|(?:polished_)?(?:andesite|diorite|granite))$/.test(s.name);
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
    || outputs.some(q=>!valid(q)||!inside(q))) return out;
  // A long worksite need not be rasterized to inspect the named devices.
  // Reject absurd extents. Above the floor budget probe only the at most
  // 12 outputs and adjacent cells, still filtered by sight and distance.
  const footprint=(max[0]-min[0]+1)*(max[2]-min[2]+1);
  if (footprint>4096) return out;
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
    if(part?.facing && Object.hasOwn(offsets,part.facing)) {
      const to=plus(p,offsets[part.facing as keyof typeof offsets]);
      (out.actuators??=[]).push({at:p,name:part.name,facing:part.facing,stroke:to});
      excluded.add(to.join());
      if (inside(to)) (out.strokes??=[]).push(to);
    }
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
    const fixed:NonNullable<CircuitSurvey['fixedControls']>=[];
    let hasControl=false;
    for(const face of faces){
      const d=offsets[face],at=plus(ref,d);
      if(!inside(at)||excluded.has(at.join()))continue;
      const site=get(at);
      const back=isPiston&&offsets[part.facing as keyof typeof offsets].every((v,i)=>v===-d[i]!);
      if(site?.name.endsWith('_button')){
        if(isPiston&&!back) (out.unstableControls??=[]).push({ref,at});
        else {out.switches.push({ref,at});hasControl=true;}
      }
      if(face==='down')continue;
      if(face!=='up'&&air(site)&&(!isPiston||back))candidates.push({ref,at,face,back});
      if(!isPiston||(!air(site)&&!stable(site)))continue;
      // A retracting piston still has a full back, but the top and sides
      // lose support as soon as it extends. A fixed conductor doesn't move.
      const top=plus(at,offsets.up);
      if(!inside(top)||excluded.has(top.join()))continue;
      const button=get(top);
      if(stable(site)&&button?.name.endsWith('_button')){
        out.switches.push({ref,at:top});
        hasControl=true;
      }else if(air(button)){
        fixed.push({ref,support:at,supportName:air(site)?null:site!.name,face,at:top});
      }
    }
    if(hasControl)continue;
    const direct=candidates.find(c=>c.back)??candidates[0];
    const existing=fixed.find(c=>c.supportName!==null);
    if(direct&&!existing){
      out.controls.push(direct);
      excluded.add(direct.at.join());
    }else{
      const best=existing??fixed[0];
      if(!best)continue;
      (out.fixedControls??=[]).push(best);
      excluded.add(best.support.join());
      excluded.add(best.at.join());
    }
  }
  if(footprint>96)return out;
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
