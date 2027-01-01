import {expect, it} from 'vitest';
import {surveyCircuit,visibleCircuitSurvey,type CircuitArea} from '../core/redstone-inspection.ts';
const area:CircuitArea={min:[0,10,0],max:[4,12,3],outputs:[[3,10,1],[3,10,2]]};
const seen=(p:readonly number[])=>{
  const [x,y,z]=p;
  if(x===3&&z===1&&y===10)return {name:'piston',facing:'north',extended:false};
  if(x===3&&z===2&&y===10)return {name:'piston',facing:'west',extended:false};
  if(x===3&&z===1&&y===11)return {name:'redstone_wire'};
  if(x===1&&y===9)return {name:'piston',fullTop:true};
  if(y===9&&x!==4)return {name:'stone',fullTop:true};
  return {name:'air'};
};
it('separates fragile dust, switch reference faces and supported wire cells',()=>{
  const s=surveyCircuit(area,seen);
  expect(s.fragileDust).toEqual([[3,11,1]]);
  expect(s.controls).toEqual([{ref:[3,10,2],face:'east',at:[4,10,2],back:true}]);
  expect(s.fixedControls).toEqual([{ref:[3,10,1],support:[4,10,1],supportName:null,at:[4,11,1],face:'east'}]);
  expect(s.strokes).toEqual([[3,10,0],[2,10,2]]);
  expect(s.wireSites).toContainEqual([0,10,2]);
  for(const p of [[3,10,0],[2,10,2],[1,10,1],[4,10,2],[4,10,3]])expect(s.wireSites).not.toContainEqual(p);
});
it('does not propose an extension cell, occupied mount, hidden reference or unknown support',()=>{
  const partial=surveyCircuit(area,p=>p.join()==='4,10,2'?{name:'stone_button'}:
    p.join()==='3,10,1'||p[0]===0?undefined:seen(p));
  expect(partial.switches).toEqual([{at:[4,10,2],ref:[3,10,2]}]);
  expect(partial.controls).toEqual([]);
  expect(partial.wireSites.some(p=>p[0]===0)).toBe(false);
  expect(partial.fragileDust).toEqual([]);
  const retracted=surveyCircuit(area,p=>p[0]===3&&p[1]===10?{name:'piston',extended:true,facing:'east'}:seen(p));
  expect(retracted.controls).toEqual([]);
});
it('requires bounded sites, a visible world, and never treats an absent sample as air',()=>{
  const fail=()=>{throw Error('invalid area was probed')};
  for(const patch of [{min:[-20000,10,0]},{min:[2,20,2]},{outputs:[[4,10,4]]},{outputs:[]}])
    expect(surveyCircuit({...area,...patch} as CircuitArea,fail).controls).toHaveLength(0);
  expect(visibleCircuitSurvey({} as never,area)).toEqual({wireSites:[],controls:[],switches:[],fragileDust:[]});
});

it('prefers a visible independent conductor, not a piston cheek or the other stroke',()=>{
  const read=(p:readonly number[])=>p.join()==='2,10,1'?{name:'redstone_lamp',fullTop:true}:
    p.join()==='4,10,1'?{name:'stone_button'}:seen(p);
  const plan=surveyCircuit(area,read);
  expect(plan.unstableControls).toEqual([{ref:[3,10,1],at:[4,10,1]}]);
  expect(plan.fixedControls).toEqual([{ref:[3,10,1],support:[2,10,1],supportName:'redstone_lamp',at:[2,11,1],face:'west'}]);
  const built=surveyCircuit(area,p=>p.join()==='2,11,1'?{name:'stone_button'}:read(p));
  expect(built.switches).toContainEqual({ref:[3,10,1],at:[2,11,1]});
  expect(built.fixedControls).toBeUndefined();
});
it('never proposes hidden supports, occupied tops, glass or the front of any specified piston',()=>{
  const view=(p:readonly number[])=>p.join()==='4,10,1'?{name:'glass',fullTop:true}:p.join()==='2,11,1'?undefined:seen(p);
  const s=surveyCircuit(area,view);
  expect(s.fixedControls).toBeUndefined();
  expect(s.controls.every(c=>c.back)).toBe(true);
  const all=surveyCircuit(area,p=>p.join()==='3,11,1'?{name:'air'}:view(p));
  expect(all.fixedControls).toEqual([{ref:[3,10,1],support:[3,11,1],supportName:null,at:[3,12,1],face:'up'}]);
});


it('keeps device evidence on long plots without scanning the whole footprint',()=>{
  const visited=new Set<string>();
  const wide:CircuitArea={...area,max:[6,13,23]};
  const result=surveyCircuit(wide,p=>{
    expect(visited.has(p.join())).toBe(false);
    visited.add(p.join());
    return seen(p);
  });
  expect(result.actuators).toContainEqual({at:[3,10,1],name:'piston',facing:'north',stroke:[3,10,0]});
  expect(result.strokes).toContainEqual([2,10,2]);
  expect(result.fragileDust).toContainEqual([3,11,1]);
  expect(result.wireSites).toHaveLength(0);
  expect(visited.size).toBeLessThan(35);
  expect(surveyCircuit(wide,()=>undefined).actuators).toBeUndefined();
  expect(surveyCircuit(wide,()=>({name:'stone',facing:'east'})).actuators).toBeUndefined();
});
