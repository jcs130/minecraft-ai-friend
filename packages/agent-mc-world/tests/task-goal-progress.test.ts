import { describe, expect, it } from 'vitest';
import { coordinateGoalPlan, parseGoalPlan, taskMilestoneProgress, type GoalPlan, type GoalProbeContext } from '../core/goal-plan.ts';
import { evalAssert, type CheckWorld } from '../core/check.ts';
import { observedEffect } from '../core/observed-effect.ts';
import type { EffectSample } from '../src/contracts/observed-effect.ts';

const dimension = 'minecraft:world_b';
const position: [number,number,number] = [5,6,7];
const ctx: GoalProbeContext = {
  dimension, realm:'example', observedAt:1000, connectionGeneration:2,
  position:()=>position, world:{} as GoalProbeContext['world'],
  status:()=>{throw Error('unexpected');}, entities:()=>[], items:()=>[],
};
function cell(at:number): EffectSample {
  return {at:new Date(at).toISOString(),inventory:null,position:null,target:null};
}
function route(){
  const plan=parseGoalPlan([{do:'reach',verify:{source:'position',region:[[4,5,6],[6,7,8]],dimension}}]);
  if ('error' in plan)throw Error(plan.error);
  coordinateGoalPlan(plan,ctx);
  return {slot:1,revision:4,plan};
}
const movement = (from:[number,number,number]=[0,6,7],time=500)=>({
  outcome:'ok',skill:'goto',observedEffect:observedEffect('goto',dimension,null,
    {...cell(time),position:from},{...cell(995),position}),
});

describe('task-bound mechanical progress',()=>{
  it('credits a newly verified arrival once against its physical evidence, not a prior arrival',()=>{
    const goal=route();
    expect(taskMilestoneProgress([goal],[movement()],ctx)).toEqual({advanced:true,source:'position',slot:1,step:1,revision:4});
    expect(taskMilestoneProgress([goal],[movement([4,6,7])],ctx).advanced).toBe(false);
    expect(taskMilestoneProgress([goal],[movement([1,6,7],1100)],{...ctx,observedAt:2000}).advanced).toBe(false);
    const earlier=route();
    earlier.plan.steps[0].completedAt=350;
    expect(taskMilestoneProgress([earlier],[movement()],ctx).advanced).toBe(false);
  });
  it('rejects a different connection, world, stale goal, failed step and missing readback',()=>{
    for (const key of [{realm:'other'},{dimension:'minecraft:overworld'},{connectionGeneration:3}]) {
      expect(taskMilestoneProgress([route()],[movement()],{...ctx,...key})).toEqual({advanced:false});
    }
    for(const change of [{status:'paused'},{status:'blocked'},{recoveredAt:600}]){
      expect(taskMilestoneProgress([{...route(),...change}],[movement()],ctx)).toEqual({advanced:false});
    }
    for (const act of [{...movement(),outcome:'fail'},{outcome:'ok',skill:'goto'},{...movement(),skill:'chat'}]) {
      expect(taskMilestoneProgress([route()],[act],ctx)).toEqual({advanced:false});
    }
  });
  it('credits the requested inventory threshold or exact changed block, not a different stack or cell',()=>{
    const plan:GoalPlan=route().plan;
    const check=plan.steps[0];
    check.verify=[{source:'inventory',item:'oak_log',count:{op:'>=',n:3}}];
    const take=(name:string)=>({skill:'take',outcome:'partial',observedEffect:observedEffect('take',dimension,null,
      {...cell(500),inventory:{oak_log:2}},{...cell(900),inventory:{[name]:4}})});
    expect(taskMilestoneProgress([{slot:1,plan}],[take('oak_log')],ctx)).toMatchObject({advanced:true,source:'inventory'});
    expect(taskMilestoneProgress([{slot:1,plan}],[take('dirt')],ctx).advanced).toBe(false);
    check.verify=[{source:'block',at:position,is:'oak_log'}];
    const put={skill:'build',outcome:'ok',observedEffect:observedEffect('build',dimension,position,
      {...cell(500),target:{name:'air',stateId:0}},{...cell(900),target:{name:'oak_log',stateId:1}})};
    expect(taskMilestoneProgress([{slot:1,plan}],[put],ctx)).toMatchObject({advanced:true,source:'block'});
    check.verify=[{source:'block',at:[0,0,0],is:'oak_log'}];
    expect(taskMilestoneProgress([{slot:1,plan}],[put],ctx).advanced).toBe(false);
    check.verify=null;check.state='judged';
    expect(taskMilestoneProgress([{slot:1,plan}],[put],ctx).advanced).toBe(false);
  });
});

it('matches the arrival edge to the exact foot cell without re-crediting movement inside it', () => {
  const plan = parseGoalPlan([{ do:'reach', verify:{ source:'position', region:[[5,6,7],[5,6,7]], dimension } }]);
  if ('error' in plan) throw Error(plan.error);
  const end: [number,number,number] = [5.8,6,7.5];
  const here = { ...ctx, position: () => end };
  coordinateGoalPlan(plan, here);
  const edge = (x: number) => ({ outcome:'ok', skill:'goto', observedEffect:observedEffect('goto', dimension, null,
    { ...cell(500), position:[x,6,7.5] }, { ...cell(995), position:end }) });
  const goal = { slot:1, revision:1, plan };
  expect(taskMilestoneProgress([goal], [edge(4.99)], here).advanced).toBe(true);
  expect(taskMilestoneProgress([goal], [edge(5.01)], here).advanced).toBe(false);
});

it('distinguishes a clear location from clearing it across air variants',()=>{
  const {plan}=route();
  plan.steps[0].verify=[{source:'block',at:position,is:'air'}];
  const action=(before:string,after:string)=>({skill:'excavate',outcome:'ok',observedEffect:observedEffect('excavate',dimension,position,
    {...cell(500),target:{name:before,stateId:1}},{...cell(900),target:{name:after,stateId:2}})});
  const changed=(before:string,after:string)=>taskMilestoneProgress([{slot:1,plan}],[action(before,after)],ctx).advanced;
  const box={min:position,max:position};
  for(const state of ['air','cave_air','void_air','water','lava','structure_void','other:air','mod_air',null]) {
    const clear=state==='air'||state==='cave_air'||state==='void_air';
    const world={cell:()=>state ? {state:state.includes(':')?state:'minecraft:'+state} : null} as CheckWorld;
    const verdict=state===null?'unknown':clear?'ok':'bad';
    expect(evalAssert({kind:'at',at:position,is:'air'},world).verdict).toBe(verdict);
    expect(evalAssert({kind:'all',box,is:'air'},world).verdict).toBe(verdict);
    if(state){
      expect(changed('stone',state)).toBe(clear);
      expect(changed(state,'air')).toBe(!clear);
    }
  }
  expect(changed('minecraft:cave_air','void_air')).toBe(false);
});
