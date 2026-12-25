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
  expect(s.controls).toEqual([{ref:[3,10,1],face:'east',at:[4,10,1],back:false},
    {ref:[3,10,2],face:'east',at:[4,10,2],back:true}]);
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
