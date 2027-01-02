import { describe, expect, it } from 'vitest';
import { methodHarness } from './method-harness.ts';
import { goalContinuity } from '../core/goal-attention.ts';
import { goalPositionHint, offsiteVisitIssue, type GoalPlan } from '../core/goal-plan.ts';
import type { MinecraftGoal } from '../core/goal-board.ts';
import type { TaskReport } from '../core/executor.ts';

const dimension = 'minecraft:overworld';
const held = '任务#42寻路受阻，入口无法到达';
const region = [[-9,65,-4],[-6,72,3]] as const;
const target = [-57,34,212] as [number,number,number];
const step:GoalPlan['steps'][number]={
  state:'pending', do:'沿北缘找安全的落脚点', judgment:null,
  verify:[{source:'position',region:{min:[...region[0]],max:[...region[1]],dimension}}],
  evidence:null, completedAt:null,
};
function task(at=100) {
  const steps:TaskReport['steps']=[{step:1,skill:'goto',outcome:'fail',why:'no path',
    observedEffect:{
      schema:'agent-mc-observed-effect/v1',skill:'goto',at:[...target],dimension,
      before:{at:'t0',target:null,inventory:null,position:null},after:{at:'t1',target:null,inventory:null,position:null},
      changed:{target:false,position:true,inventory:false,window:null},status:'changed',
      coverage:'client-visible-only',goalVerified:false,
    },
  }];
  return {kind:'blocked',taskId:42,at,steps,text:'no path'};
}

describe('keep the active visit tied to its registered cells',()=>{
  it('only describes the registered native world, with inclusive floor cells and no invented live readings',()=>{
    expect(goalPositionHint(step,dimension)).toBe(' 到场范围 [-9,65,-4]~[-6,72,3]');
    expect(goalPositionHint(step,dimension,[-5.1,72.7,3.1])).not.toContain('越界');
    expect(goalPositionHint(step,dimension,[-9.1,64.9,4.8])).toContain('X=-10 低于-9、Y=64 低于65、Z=4 高于3');
    expect(goalPositionHint(step,dimension,[NaN,65,1])).not.toContain('当前');
    expect(goalPositionHint(step,'minecraft:custom')).toBe('');
    expect(goalPositionHint(step,null)).toBe('');
    expect(goalPositionHint({...step,verify:null},dimension)).toBe('');
  });
  it('does not turn a different target into a failed visit, even with a misleading coordinate in the note',()=>{
    const issue=offsiteVisitIssue(step,held+' (-7,65,0)',dimension,120,task());
    expect(issue).toContain('[-57,34,212]');
    expect(issue).toContain('[-9,65,-4]~[-6,72,3]');
  });
  it('allows independent blockers, explicit detours and prerequisites',()=>{
    for(const reason of ['任务#421寻路受阻','任务#42 与任务#43','独立报告缺料',held+'。需经此中转后前往目的地',held+'，是前置条件','task #42 detour']){
      expect(offsiteVisitIssue(step,reason,dimension,101,task())).toBeUndefined();
    }
    expect(offsiteVisitIssue(step,'Task #42 no path',dimension,101,task())).toBeDefined();
  });
  it('requires a fresh single exact movement failure in the same native world',()=>{
    const t=task();
    for(const snapshot of [null,{...t,kind:'done'},{...t,kind:'cancelled'},{...t,steps:[]},{...t,steps:[...t.steps,...t.steps]},
      {...t,at:111},{...t,at:-120000},{...t,taskId:2}]){
      expect(offsiteVisitIssue(step,held,dimension,110,snapshot)).toBeUndefined();
    }
    expect(offsiteVisitIssue(step,held,'minecraft:custom',110,t)).toBeUndefined();
    const effect=t.steps[0]!.observedEffect!;
    effect.dimension='minecraft:other';
    expect(offsiteVisitIssue(step,held,dimension,110,t)).toBeUndefined();
    effect.dimension=dimension;
    for(const at of [null,[-7,-55,1],[-57,66,1],[-9,65,0]] as const) {
      effect.at=at?[...at]:null;
      expect(offsiteVisitIssue(step,held,dimension,110,t)).toBeUndefined();
    }
  });
  for(const version of ['1.21.1','1.21.11'])it('shows the bounds on handoff and correction while only authentic position advances the step in '+version,async()=>{
    const h=methodHarness(version);
    try {
      const w=h.world as unknown as {
        goalWorld:()=>string; realmKey:()=>string; goalLoadedRealm:string; goalTable:()=>{list:MinecraftGoal[]};
        lastFinishedTask:ReturnType<typeof task>;
      };
      w.goalWorld=()=>dimension;
      const tool=h.world.tools().find(t=>t.name==='mc_goal')!;
      async function call(args:Record<string,unknown>){
        const raw=await tool.handler(args,{role:'test',log:h.host.log,round:1});
        return typeof raw==='string'?raw:(raw as {text:string}).text;
      }
      h.bot.entity.position.set(-6,64.8,-1);
      const result=await call({add:{text:'北缘探路并记录',plan:[
        {do:step.do,verify:[{source:'position',region,dimension}]},{do:'记录现场',judgment:'实地记录'}]}});
      const list=w.goalTable().list;
      expect(list,result).toHaveLength(1);
      expect(goalContinuity(list,list[0],dimension)?.focus).toContain('[-9,65,-4]~[-6,72,3]');
      expect(goalContinuity(list,list[0],'minecraft:custom')?.focus).not.toContain('[-9,65');
      expect(await call({})).toContain('[-9,65,-4]~[-6,72,3]');
      const rejected=await call({milestone:{slot:1,step:1,judgment:'我到过'}});
      expect(rejected).toContain('Y=64 低于65');
      expect(rejected).toContain('不能跳步');
      expect(rejected).not.toContain('能登记判断的是');
      expect(await call({milestone:{slot:1,step:2,judgment:'已记录'}})).toContain('[-9,65,-4]~[-6,72,3]');
      const first=list[0]!.plan.steps[0]!;
      expect(first.state).toBe('pending');
      expect(first.evidence).toMatchObject({verdict:'bad'});
      // A failed judgment refreshed the position sample. Compare the full
      // record immediately before and after the rejected blocker.
      const saved=JSON.stringify(list);
      w.lastFinishedTask=task(Date.now());
      expect(await call({block:{slot:1,step:1,reason:held}})).toContain('未改本步');
      expect(JSON.stringify(list)).toBe(saved);
      expect(await call({block:{slot:1,step:1,reason:held+'。此处为必经中转点'}})).toContain('阻塞');
      expect(list[0]!.status).toBe('blocked');
      await call({resume:1});
      h.bot.entity.position.set(-6,65.25,-1);
      await call({});
      expect(list[0]!.plan.steps[0]!.state).toBe('verified');
      expect(list[0]!.plan.steps[1]!.state).toBe('pending');
    } finally {h.close();}
  });
});
