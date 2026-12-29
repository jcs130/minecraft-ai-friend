import { describe, expect, it } from 'vitest';
import { applyGoal, parseGoal, recordedMilestone, type GoalTable } from '../core/goal-board.ts';
import { completedGoalSteps, goalPlanDoneIssue, isStepReady, milestoneLabel, parseGoalPlan, recordGoalJudgment } from '../core/goal-plan.ts';
import { PathSurvey, type PathProbe } from '../core/path-proof.ts';
import { goalAttention, goalContinuityLine } from '../core/goal-attention.ts';
import type { GoalProbeContext } from '../core/goal-plan.ts';
import { reportsPendingStep } from '../core/goal-output.ts';

const survey={do:'向南调查水源',judgment:'记下实到的一处观察结果'};
const supply={do:'寻找鸡群或村庄，补齐箭矢来源',judgment:'核实发现与物资变化'};
const open='向南探查只见鱼群，无鸡群、无村庄建筑；#7 第3步保持待办，继续东探。';

function plan(dag=false) {
  const steps=[survey,{...survey,do:'记录岸边的地貌'},supply,{do:'带回补给',judgment:'记录实际带回的收获'}];
  const p=parseGoalPlan(dag ? steps.map((s,i)=>({...s,id:'s'+i,...(i===3?{dependsOn:['s2']}:{} )})) : steps);
  if ('error' in p) throw Error(p.error);
  return p;
}

describe('claims are bound to the actual milestone on write and replay',()=>{
  it.each([true,false])('keeps a pending declaration open without rejecting absence surveys (dag=%s)',dag=>{
    const p=plan(dag);
    expect(recordGoalJudgment(p,1,'到南边的湖岸探查，没见水井。',1).ok).toBe(true);
    expect(recordGoalJudgment(p,2,'岸边多碎石，第3步保持待办',2).ok).toBe(true);
    const old=structuredClone(p);
    expect(recordGoalJudgment(p,3,open,3)).toMatchObject({ok:false,incomplete:true});
    expect(p).toEqual(old);
    // A previous version accepted the report. Restore must not unlock its dependents.
    Object.assign(p.steps[2]!,{state:'judged',completedAt:3,evidence:{note:open,judgedAt:3}});
    expect(completedGoalSteps(p)).toBe(2);
    expect(milestoneLabel(p)).toContain('2/4');
    expect(isStepReady(p,3)).toBe(false);
    expect(goalPlanDoneIssue(p)).toContain('第 3 步');
  });
  it.each(['本步还未达标，得再找。','这一步先不算，仍为待办。','第３步保持待办，下一步先补血。',
    '第3步待完成，已完成前置检查。','step 3 is still pending; check the hill','Current step remains pending.'])('refuses %s',text=>{
    expect(reportsPendingStep(text,3)).toBe(true);
  });
  it.each(['已调查，没见鸡群','第2步待办，本步已完成','原来本步未完成，后来本步已完成',
    '本步保持待办，补上缺口后本步已完成，最终本步已完成','把“待办”字样写在告示牌上',
    '已补足，下一步保持待办','Still water in the basin; step 2 remains pending'])('does not reinterpret %s',text=>{
    expect(reportsPendingStep(text,3)).toBe(false);
  });
});

const dimension='test:foothill';
const p:PathProbe={source:'path',dimension,is:'stone',at:[1,70,1],to:[4,70,1],minCells:4,walk:true};
const terminal={do:'沿步道连续实走验收',verify:p};
const contract={text:'修复步道并连续实走验收',plan:[{do:'核对原缺口',judgment:'按现场核对'},terminal]};
function board(){
  let at=1;
  const table:GoalTable={list:[]};
  const ctx:GoalProbeContext={observedAt:1,connectionGeneration:1,realm:'lab',dimension,
    world:{cell:()=>null,inventory:()=>new Map(),site:()=>null,mark:()=>null},
    position:()=>[1,71,1],entities:()=>[],items:()=>[],boundPavingLength:()=>4,
    status:()=>({health:20,food:20,oxygen:20,burning:false})};
  const command=(args:Record<string,unknown>)=>{
    const op=parseGoal(args,table,dimension);
    if('error'in op)throw Error(op.error);
    return applyGoal(table,op,{at:++at,day:null,realTime:'2026-01-01T00:00:00Z'},undefined,undefined,dimension,
      undefined,undefined,ctx);
  };
  const original={text:'采集物资',plan:[survey,{do:'复核步道',verify:{...p,walk:false,minCells:3}},supply]};
  expect(command({add:original})).not.toContain('失败');
  return {table,ctx,command};
}
describe('bounded maintenance alongside a restored contract',()=>{
  it('permits one stronger end-to-end maintenance contract, without crediting or cloning an earlier job',()=>{
    const {table,ctx,command}=board();
    expect(command({add:contract})).toContain('勿重复建项');
    const stock=table.list[0]!;
    stock.plan.steps[1]!.do='沿步道连续实走验收'; // nonconforming older board
    const before=structuredClone(stock);
    ctx.boundPavingLength=()=>undefined;
    expect(command({add:contract})).toContain('勿重复建项');
    ctx.boundPavingLength=()=>4;
    for (const patch of [{minCells:3},{at:p.to,to:p.at},{is:'dirt'}]) {
      const steps=[survey,{...terminal,verify:{...p,...patch}}];
      expect(command({add:{...contract,plan:steps}})).toContain('勿重复建项');
    }
    expect(command({add:contract})).not.toContain('失败');
    expect(command({add:contract})).toContain('勿重复建项');
    expect(table.list).toHaveLength(2);
    expect(command({revise:{...contract,slot:1,expectedRevision:1,plan:[terminal,survey]}})).toContain('两端已在');
    expect(table.list[0]).toEqual(before);
    expect(completedGoalSteps(table.list[1]!.plan)).toBe(0);
  });
  it('shows existing measured travel before a manual prerequisite, never reissuing commands or counting the review',()=>{
    const {table,ctx,command}=board();
    table.list.length=0;
    command({add:contract});
    const first=table.list[0]!;
    const prior='已有同向实走 4 格回执';
    ctx.recentWalk=()=>prior;
    expect(command({milestone:{slot:1,step:2,judgment:'全程通过'}})).toContain(prior);
    const view=goalAttention([first],1,{players:{},entities:[],recent:[],recentWalk:ctx.recentWalk});
    expect(goalContinuityLine(view)).toContain(prior);
    expect(command({revise:{...contract,slot:1,expectedRevision:1,reason:'检查脚位'}})).toContain(prior);
    expect(command({revise:{...contract,text:'林道维护，沿步道连续实走',slot:1,expectedRevision:1,reason:'保留原条件'}})).toContain(prior);
    expect(first.revision).toBe(2);
    expect(completedGoalSteps(first.plan)).toBe(0);
    expect(command({milestone:{slot:1,step:1,judgment:'本步保持待办，继续核实'}})).toContain('仍为待办');
    const record=parseGoal({milestone:{slot:1,step:1,judgment:'本步保持待办，继续核实'}},table);
    expect(!('error'in record) && record.kind==='milestone' && recordedMilestone(first,record)).toBeUndefined();
  });
  it('checks every landed cell, scope, age, material and direction without mutating progress',()=>{
    const history=new PathSurvey();
    const gaps=new Set<number>();
    const read=(x:number,y:number)=>{
      const solid=y===70&&!gaps.has(x);
      return {state:solid?'stone':'air',solid};
    };
    const now=Date.now();
    expect(history.recentWalk(p,'world',read)).toBeUndefined();
    history.recordWalk('world',[[1,70,1],[2,70,1],[3,70,1],[4,70,1]],'stone',read,now);
    expect(history.recentWalk(p,'world',read)).toContain('实走 4 格');
    expect(history.recentWalk(p,'world',read,now+15*60_000)).toBeUndefined();
    expect(history.recentWalk(p,'other',read)).toBeUndefined();
    expect(history.recentWalk({...p,to:p.at,at:p.to},'world',read)).toBeUndefined();
    expect(history.recentWalk({...p,is:'sand'},'world',read)).toBeUndefined();
    expect(history.recentWalk({...p,minCells:5},'world',read)).toBeUndefined();
    expect(history.recentWalk(p,'world',()=>null)).toBeUndefined();
    gaps.add(2);
    expect(history.recentWalk(p,'world',read)).toBeUndefined();
    expect(history.verify(p,'world',p.at,read,a=>read(a[0],70).solid).verdict).not.toBe('ok');
    gaps.clear();
    expect(history.recentWalk(p,'world',read)).toBeUndefined();
  });
});
