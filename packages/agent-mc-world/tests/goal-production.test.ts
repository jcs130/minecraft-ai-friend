import { expect, it } from 'vitest';
import { goalPlanSummary, goalPlanDoneIssue, recordGoalJudgment, type GoalPlan } from '../core/goal-plan.ts';
import { observedEffect } from '../core/observed-effect.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { createGoalCheckpoint, restoreGoalCheckpoint } from '../core/goal-checkpoint.ts';
import { observedProduction, productionRequest, attestedChange } from '../core/goal-production.ts';
import { methodHarness } from './method-harness.ts';

const doWork='核对附近烤制设施；使用后报告随身生鳕鱼或熟鱼数量变化';
const check='找到合适设备并完成处理后，报告背包实际增减';
const real='取出完成，熟鳕鱼 2→3。';
const scope={realm:'fixture',account:'test',agent:'fixture'};
const world='minecraft:pond';

it.each([doWork,check,' 结果：'+doWork+'。',doWork+'，'+check,check+'。'+doWork])(
  'refuses both plan echoes on write, restore and sign-off (%s)', claim=>{
    const plan:GoalPlan={readyAnnounced:false,steps:[{
      do:doWork,judgment:check,state:'pending',evidence:null,verify:null,completedAt:null,
    }]};
    expect(recordGoalJudgment(plan,1,claim,5)).toMatchObject({ok:false,incomplete:true});
    Object.assign(plan.steps[0],{state:'judged',evidence:{note:claim,judgedAt:5},completedAt:5});
    expect(goalPlanSummary(plan).completed).toBe(0);
    expect(goalPlanDoneIssue(plan)).toContain('reopen');
    expect(plan.steps[0].evidence).toMatchObject({note:claim});
  });

function readback(at:number,skill:string,station:string,item:string,before:number,after:number,dim=world) {
  const sample=(n:number)=>({at:new Date(at).toISOString(),target:{name:station,stateId:1},
    inventory:n?{[item]:n}:{},position:[1,65,2] as [number,number,number],window:null});
  return {at,steps:[{skill,outcome:'ok',observedEffect:observedEffect(skill,dim,[1,65,3],sample(before),sample(after)),
    decision:skill==='craft'?{producedItem:item,unit:'items',completed:after-before}
      :skill==='take'?{furnaceOutput:{item,count:after-before}}:{}}]};
}

it.each(['1.21.1','1.21.11'])('binds explicit production claims to output-slot and inventory evidence on %s', version=>{
  const h=methodHarness(version), w=h.world as any;
  const detach=installWorldIdentity(h.bot as never);
  h.bot._client.emit('login',{worldName:world});
  try {
    w.goalLoadedRealm=w.realmKey();
    w.setGoal({add:{text:'补充饭食',plan:[{do:doWork,judgment:check},{do:doWork,judgment:check}]}});
    const goal=w.goalTable().list[0], time=goal.at;
    const report=(claim:string,step=1)=>w.setGoal({milestone:{slot:1,step,judgment:claim}});
    const add=(id:number,data:ReturnType<typeof readback>)=>w.taskReadouts.set(id,{taskId:id,kind:'done',...data});
    const result=(t=time,dim=world)=>readback(t,'take','smoker','cooked_cod',2,3,dim);
    add(1,result(time-1));add(2,result(time,'minecraft:elsewhere'));
    add(3,readback(time,'smelt','furnace','cod',1,0));
    add(4,readback(time,'take','chest','cooked_cod',2,3));
    add(5,readback(time,'take','furnace','cooked_salmon',2,3));
    const raw=result();raw.steps[0]!.decision={};add(6,raw);
    const blocked=result();blocked.steps[0]!.outcome='fail';add(7,blocked);
    expect(report(doWork)).toContain('只重复了验收条件');
    expect(report(real)).toContain('成品入包');
    expect(goal.plan.steps[0].state).toBe('pending');
    add(8,result());
    expect(report('熟鳕鱼 2→30')).toContain('没登记');
    expect(report('已有三条熟鳕鱼')).toContain('cooked_cod 2→3');
    expect(report(real)).toContain('这次登记');
    expect(goalPlanSummary(goal.plan).completed).toBe(1);
    expect(report(real,2)).toContain('成品入包');
    const disk=createGoalCheckpoint(scope,[goal]);
    const restore=()=>restoreGoalCheckpoint(disk,scope)[0]!.plan;
    expect(goalPlanSummary(restore()).completed).toBe(1);
    const old=disk.goals[0]!.plan.steps[0]!.evidence as any;
    old.production.after=9;
    expect(goalPlanSummary(restore()).completed).toBe(0);
    expect(goalPlanDoneIssue(restore())).toContain('reopen');
  }finally{detach();h.close();}
});

it('requires the named recipe output and exact quantity delta, never an unchanged or hypothetical count',()=>{
  const step={do:'Craft bread',judgment:'Report inventory change after crafting'};
  const change=readback(5,'craft','crafting_table','bread',0,1);
  expect(productionRequest(step)).toBe('craft');
  expect(observedProduction(step,[change],world,7,10,'')).toBeUndefined();
  const proof=observedProduction(step,[change],world,1,10,'');
  expect(attestedChange(step,'bread 0 -> 1',proof)).toBe(true);
  for (const fake of ['bread 0→10','bread 1→0','other_bread 0→1','bread 0→1.2','(0,64,1)']) {
    expect(attestedChange(step,fake,proof)).toBe(false);
  }
  change.steps[0]!.decision={};
  expect(observedProduction(step,[change],world,1,10,'')).toBeUndefined();
  expect(productionRequest({...step,judgment:'OptionAL report inventory change'})).toBeUndefined();
  expect(productionRequest({do:'寻找烤制设施',judgment:'核实是否可以烤制后报告数量变化'})).toBeUndefined();
});

it('requires a recent, local, matching campfire use before a pickup can establish a cooked result',()=>{
  const step={do:doWork,judgment:check};
  const use=readback(1,'use','campfire','cod',1,0);
  const result=readback(31_000,'pickup','air','cooked_cod',2,3);
  const checkRoute=()=>observedProduction(step,[use,result],world,0,200_000,real);
  expect(attestedChange(step,real,checkRoute())).toBe(true);
  result.steps[0]!.observedEffect.after.position=[9,65,3];
  expect(checkRoute()).toBeUndefined();
  result.steps[0]!.observedEffect.after.position=[1,65,3];
  use.steps[0]!.observedEffect.dimension='minecraft:elsewhere';
  expect(checkRoute()).toBeUndefined();
});
