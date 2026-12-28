import { describe, it, expect } from 'vitest';
import { parseGoal, applyGoal, type GoalTable } from '../core/goal-board.ts';
import { coordinateGoalPlan, parseGoalPlan, goalPlanSummary, recordGoalJudgment, type GoalProbeContext } from '../core/goal-plan.ts';
import { createGoalCheckpoint, restoreGoalCheckpoint } from '../core/goal-checkpoint.ts';
import { PathSurvey, surfaceUnchanged, type PathProbe } from '../core/path-proof.ts';
import type { PositionXYZ } from '../core/blueprint.ts';

const dimension='sandbox:hill';
const at:PositionXYZ=[0,60,0], to:PositionXYZ=[4,62,0];
const road:PathProbe={source:'path',is:'cobblestone',dimension,at,to,minCells:5};
const physical={do:'从 (0,60,0) 铺 5 格小路',verify:road};
const finish={do:'拍照留念',judgment:'确认成片'};
const text='铺设通往仓库的小径';
const bare={do:'从 (0,60,0) 向北铺 6 格圆石',verify:{source:'block',at,is:'cobblestone'}};
const check={do:'检查小径是否连通到仓库',judgment:'目视确认小径连接工地和仓库'};
const tables=():GoalTable=>({list:[]});
function run(table:GoalTable, op:Record<string,unknown>, ctx?:GoalProbeContext) {
  const parsed=parseGoal(op,table);
  if ('error' in parsed) return parsed.error;
  return applyGoal(table,parsed,{day:null,at:100,realTime:'2026-01-01T00:00:00Z'},undefined,undefined,dimension,undefined,undefined,ctx);
}
function map() {
  const blocks=new Map(['0,60,0','1,60,0','2,61,0','3,62,0','4,62,0'].map(s=>[s,road.is]));
  const read=(x:number,y:number,z:number)=>{
    const state=blocks.get([x,y,z].join(','))??'air';
    return {state,solid:state!=='air'&&state!=='water'};
  };
  const ctx:GoalProbeContext={observedAt:100,connectionGeneration:1,realm:'lab',dimension,
    world:{cell:read,inventory:()=>new Map(),site:()=>null,mark:()=>null},
    position:()=>[0,61,0],entities:()=>[],items:()=>[],
    status:()=>({health:20,food:20,oxygen:20,burning:false})};
  const verify=(probe=road)=>new PathSurvey().verify(probe,'',at,read);
  return {blocks,ctx,read,verify};
}
describe('physical road acceptance',()=>{
  it('rejects under-specified milestones and legacy progress before and after handoff',()=>{
    const t=tables();
    expect(run(t,{add:{text,plan:[bare,check]}})).toContain('多格');
    expect(t.list).toHaveLength(0);
    const plan=parseGoalPlan([bare,check]);
    if ('error' in plan) throw Error(plan.error);
    expect(coordinateGoalPlan(plan,map().ctx).completed).toBe(0);
    Object.assign(plan.steps[0],{state:'verified'});
    Object.assign(plan.steps[1],{state:'judged',evidence:{note:'可见路面一格，未与仓库连通'}});
    expect(goalPlanSummary(plan).completed).toBe(0);
  });
  it.each(['未与仓库连通','路面没有完全贯通，还差三格','trail is not connected','铺了几块，但是仍有缺口'])('does not award a negative connectivity receipt: %s',note=>{
    const plan=parseGoalPlan([check]);
    if ('error' in plan) throw Error(plan.error);
    expect(recordGoalJudgment(plan,1,note,22)).toMatchObject({ok:false,incomplete:true});
    expect(goalPlanSummary(plan).completed).toBe(0);
  });
  it('allows a negative survey finding and a later explicit recovery',()=>{
    for (const [criterion,result] of [['判断是否连通','未与仓库连通'],['确认已经连接仓库','此前未连通，后来已连通']]){
      const plan=parseGoalPlan([{...check,judgment:criterion}]);
      if ('error' in plan) throw Error(plan.error);
      expect(recordGoalJudgment(plan,1,result,22)).toMatchObject({ok:true});
    }
  });
  it('rejects detached paving on another floor and mismatched worlds',()=>{
    for (const verify of [{...road,at:[0,83,0]},{...road,dimension:'sandbox:other'},{...road,to:at},{...road,minCells:0}]) {
      const t=tables();
      run(t,{add:{text,plan:[{...physical,verify}]}});
      expect(t.list).toHaveLength(0);
    }
    const m=map();m.blocks.clear();
    for (let i=0;i<=4;i++)m.blocks.set(i+',83,0',road.is);
    expect(m.verify().verdict).not.toBe('ok');
  });
  it.each(['middle','low ceiling','jump','fluid','steep','diagonal','wrong material'])('does not connect across a %s obstruction', issue=>{
    const {blocks,verify}=map();
    if(issue==='middle') blocks.delete('2,61,0');
    if(issue==='low ceiling')blocks.set('3,64,0','stone');
    if(issue==='jump')blocks.set('1,63,0','stone');
    if(issue==='fluid')blocks.set('4,63,0','water');
    if(issue==='steep'){blocks.delete('2,61,0');blocks.set('2,62,0',road.is);}
    if(issue==='diagonal'){blocks.delete('2,61,0');blocks.set('2,61,1',road.is);}
    if(issue==='wrong material')blocks.set('2,61,0','dirt');
    expect(verify().verdict).not.toBe('ok');
  });
  it('accepts connected turns and ascents only, never sums separate clusters',()=>{
    const {blocks,verify}=map();
    expect(verify()).toMatchObject({verdict:'ok',text:expect.stringContaining('5 格')});
    expect(verify({...road,minCells:6}).verdict).toBe('bad');
    blocks.delete('2,61,0');
    for (const key of ['1,60,1','2,61,1','3,62,1']) blocks.set(key,road.is);
    expect(verify()).toMatchObject({verdict:'ok',text:expect.stringContaining('7 格')});
  });
  it('uses only visible observations across a bend, invalidates hidden edits and releases on epoch change',()=>{
    const {blocks,read}=map(), ledger=new PathSurvey();
    let side=0;
    const visible=(x:number,y:number,z:number)=>side===0 ? (x<=2?read(x,y,z):null) : (x>=2?read(x,y,z):null);
    const inspect=(scope='world#1')=>ledger.verify(road,scope,side===0?at:to,visible,
      (p,id,jump)=>surfaceUnchanged(read,p,id,jump)).verdict;
    expect(inspect()).not.toBe('ok');
    side=1; expect(inspect()).toBe('ok');
    blocks.delete('1,60,0');
    expect(inspect()).not.toBe('ok');
    blocks.set('1,60,0',road.is);
    expect(inspect()).not.toBe('ok');
    side=0; expect(inspect()).toBe('ok');
    expect(inspect('world#2')).not.toBe('ok');
  });
  it('preserves route endpoints across retries and checkpoints, rechecks even after a later note',()=>{
    const t=tables(), m=map();
    const add={add:{text,plan:[physical,finish]}};
    run(t,add);
    expect(t.list).toHaveLength(1);
    expect(run(t,add)).toContain('勿重复建项');
    expect(run(t,{revise:{slot:1,expectedRevision:1,text:'绕行',plan:[finish]}})).toContain('保留原世界');
    const scope={realm:'lab',account:'offline:test',agent:'fixture'};
    t.list=restoreGoalCheckpoint(createGoalCheckpoint(scope,t.list),scope);
    const plan=t.list[0].plan;
    expect(coordinateGoalPlan(plan,m.ctx).completed).toBe(1);
    expect(recordGoalJudgment(plan,2,'拍到了过桥画面',20)).toMatchObject({ok:true});
    expect(coordinateGoalPlan(plan,m.ctx).ready).toBe(true);
    m.blocks.delete('2,61,0');
    expect(run(t,{done:1},m.ctx)).toContain('还不能结案');
    expect(coordinateGoalPlan(plan,m.ctx).completed).toBe(0);
    expect(t.list).toHaveLength(1);
    m.blocks.set('2,61,0',road.is);
    expect(coordinateGoalPlan(plan,m.ctx).ready).toBe(true);
    run(t,{done:1},m.ctx);
    expect(t.list).toHaveLength(0);
  });
});

it('cannot turn separate strips on different floors into one connected proof',()=>{
  const t=tables();
  const rest={do:'补完后半段', verify:{...road,at:[4,84,0],to:[9,84,0]}};
  expect(run(t,{add:{text,plan:[physical,rest]}})).toContain('共享实际路面端点');
  expect(t.list).toHaveLength(0);
  run(t,{add:{text,plan:[physical,{...rest,verify:{...rest.verify,at:to,to:[9,62,0]}}]}});
  expect(t.list).toHaveLength(1);
});
it('never emits a transient 2/2 advance when the road breaks just as the last step passes',()=>{
  const t=tables(), m=map();
  run(t,{add:{text,plan:[physical,{do:'放好记录牌',verify:{source:'block',at:[7,62,0],is:'oak_sign'}}]}});
  const plan=t.list[0]!.plan;
  expect(coordinateGoalPlan(plan,m.ctx).completed).toBe(1);
  m.blocks.delete('2,61,0'); m.blocks.set('7,62,0','oak_sign');
  const next=coordinateGoalPlan(plan,m.ctx);
  expect(next.completed).toBe(0);
  expect(next.transitions.map(x=>x.kind)).toEqual(['regress']);
});

it('keeps participation in a joint project separate from certifying its physical connection',()=>{
  expect(run(tables(),{add:{text:'共同搭桥',plan:[{do:'核对交付',judgment:'合作记录已结算'}]}})).not.toContain('失败');
  expect(run(tables(),{add:{text:'共同搭桥',plan:[{do:'铺设桥面',judgment:'两岸已经连通'}]}})).toContain('source:"path"');
});
