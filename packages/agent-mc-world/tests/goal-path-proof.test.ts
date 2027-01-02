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

describe('distinguish local tapping from a promised through path', () => {
  it.each(['下一格草坡', '只有一格补过', '已有 1 格', '上一格有火把', '第一格'])('does not waive span checks for a mention of %s', phrase => {
    const t=tables();
    const title='修通林间小径。勘察记录：'+phrase+'。';
    const step={do:'绕开建筑，分段铺补连续路面',judgment:'端点可站，逐段可走'};
    expect(run(t,{add:{text:title,plan:[step]}})).toContain('source:"path"');
    expect(t.list).toEqual([]);
    run(t,{add:{text:'测量',plan:[{do:'看地图',judgment:'已看'}]}});
    const legacy=parseGoalPlan([step]);
    if ('error' in legacy) throw Error(legacy.error);
    Object.assign(t.list[0],{text:title,plan:legacy});
    expect(run(t,{})).toContain('里程碑待复核');
    expect(run(t,{milestone:{slot:1,step:1,judgment:'已经走到了'}})).toContain('判断未登记');
    expect(legacy.steps[0].state).toBe('pending');
    expect(run(t,{done:1})).toContain('source:"path"');
  });
  it('does not turn construction into a survey through an incidental question',()=>{
    const t=tables();
    expect(run(t,{add:{text:'修通小路，确认是否通到工坊',plan:[check]}})).toContain('source:"path"');
    expect(t.list).toHaveLength(0);
  });
  it('permits an explicitly scoped single repair or a survey alone',()=>{
    const t=tables();
    run(t,{add:{text:'在石路上补一格',plan:[{do:'补洞', verify:bare.verify}]}});
    expect(t.list).toHaveLength(1);
    const s=tables();
    run(s,{add:{text:'勘察能否铺路',plan:[{do:'勘察道路两端',judgment:'确定沿途保护范围'}]}});
    expect(s.list).toHaveLength(1);
  });
  it('keeps a lit road traversable, including cached uphill clearance, and rejects unsafe cells',()=>{
    const m=map();
    const read=(x:number,y:number,z:number)=> {
      const cell=m.read(x,y,z);
      return {...cell,solid:cell.state===road.is};
    };
    m.blocks.set('0,61,0','torch');
    m.blocks.set('1,63,0','minecraft:soul_wall_torch[facing=west]');
    m.blocks.set('4,63,0','short_grass');
    const survey=new PathSurvey(), check=()=>survey.verify(road,'w',at,read,(p,is,jump)=>surfaceUnchanged(read,p,is,jump));
    expect(check().verdict).toBe('ok');
    for (const id of ['water','lava','fire','powder_snow','tripwire','torch[waterlogged=true]','cobweb','vine','wall_torch_extra']) {
      m.blocks.set('1,63,0',id);
      expect(check().verdict,id).not.toBe('ok');
    }
    m.blocks.set('1,63,0','torch');
    expect(check().verdict).toBe('ok');
    expect(m.verify().verdict).not.toBe('ok'); // solid even when its name is torch
  });
});

it('separates a previous workface from declared endpoints, without relaxing new promises',()=>{
  const base='修通山间小路。低端 (0,60,0)，高端 (4,62,0)。';
  const previous='山边铺至 (3,62,1)，坡上已有踏点。';
  const add=(text:string,work=physical.do)=>run(tables(),{add:{text,plan:[{...physical,do:work},finish]}});
  expect(add(base+previous)).not.toContain('不符');
  expect(add(base+'终点 (3,62,1)，已有踏点。')).toContain('不符');
  expect(add(base+'继续铺至 (3,62,1)，已有踏点。')).toContain('不符');
  expect(add('修通高架路。'+previous)).toContain('不符');
  expect(add(base,previous)).toContain('不符');
});

it('retains an explicitly requested walk and its direction on revision',()=>{
  const t=tables(), strict={...road,walk:true};
  expect(run(t,{add:{text,plan:[{...physical,verify:strict},finish]}})).not.toContain('失败');
  const change=(verify:unknown)=>run(t,{revise:{slot:1,expectedRevision:1,text,plan:[{...physical,verify},finish]}});
  expect(change(road)).toContain('保留原世界');
  expect(change({...strict,at:to,to:at})).toContain('保留原世界');
  expect(t.list[0]!.plan.steps[0]!.verify?.[0]).toMatchObject({walk:true,at,to});
  expect(parseGoal({add:{text,plan:[{...physical,verify:{...strict,walk:'yes'}},finish]}},tables())).toHaveProperty('error');
});

it('requires a physical path and walk receipt even for a repair phrased as judgments',()=>{
  const t=tables();
  const text='石路缺口修复并逐格走通';
  const patch={do:'沿原图补圆石路面', judgment:'补路回执确认路面连通'};
  const walk={do:'沿蓝图逐格走通验证连通', judgment:'follow_route 回执确认连续走通'};
  expect(run(t,{add:{text,plan:[patch,walk]}})).toContain('walk:true');
  expect(run(t,{add:{text,plan:[{do:walk.do,verify:[{...road,walk:true},{...road,at:to,to:[to[0]+5,to[1],to[2]]}]}]}})).toContain('walk:true');
  expect(run(t,{add:{text,plan:[patch,{do:walk.do,verify:road}]}})).toContain('walk:true');
  expect(run(t,{add:{text:'修复路面并确认连通',plan:[patch]}})).toContain('source:"path"');
  expect(t.list).toHaveLength(0);
  run(t,{add:{text,plan:[patch,{do:walk.do,verify:{...road,walk:true}}]}});
  expect(t.list).toHaveLength(1);
  expect(run(t,{}, {...map(),boundTrailHint:()=> '沿用已有原图'} as any)).toContain('沿用已有原图');
  expect(run(t,{}, {...map(),boundTrailHint:()=> '沿用已有原图'} as any)).not.toContain('key=新键');
});

it('lets a declared walk gain a strict proof without copying or dropping a mixed survey',()=>{
  const t=tables(), title='林间小径缺口修复并逐格走通';
  run(t,{add:{text:'收集物资',plan:[{do:'核验圆石路连通',verify:road},finish]}});
  run(t,{add:{text:'检查现场',plan:[{do:'从低端 (0,60,0) 到高端 (4,62,0)',judgment:'现场记录'}]}});
  const old=t.list[1]!;
  old.status='blocked';old.text=title;
  const original=structuredClone(t.list[0]);
  const revise=(verify:PathProbe)=>run(t,{revise:{slot:2,expectedRevision:1,text:title,plan:[{do:'逐格验走',verify}]}});
  const strict={...road,walk:true};
  expect(run(t,{})).toContain('仅修订本项');
  const diversion=run(t,{revise:{slot:2,expectedRevision:1,text:'暂时改去另一处探路',plan:[
    {do:'接近另一个营地',verify:{source:'position',dimension,region:[[101,69,80],[102,70,81]]}}]}});
  expect(diversion).toContain('未修订');
  expect(old.revision).toBe(1);
  expect(old.text).toBe(title);
  expect(revise({...strict,at:to,to:at})).toContain('未修订');
  expect(revise({...strict,is:'stone_bricks'})).toContain('未修订');
  expect(revise({...strict,minCells:4})).toContain('未修订');
  old.plan.steps[0]!.do='尚未指定端点';
  expect(revise(strict)).toContain('未修订');
  old.plan.steps[0]!.do='从低端 (0,60,0) 到高端 (4,62,0)';
  revise(strict);
  expect(t.list[0]).toEqual(original);
  expect(old.revision).toBe(2);
  expect(old.plan.steps[0]).toMatchObject({verify:[strict],state:'pending',evidence:null});
  expect(run(t,{})).not.toContain('仅修订本项');
});

it('does not impose construction on a route survey, a single loose stone or normal travel',()=>{
  for(const text of ['核查石路是否可以修复并逐格验走','在石路上修复一格','从小路回据点，暂不验走']){
    const t=tables();
    run(t,{add:{text,plan:[{do:'检查落脚点',judgment:'核实当地情况'}]}});
    expect(t.list).toHaveLength(1);
  }
});

it('keeps a promised continuous walk distinct from a connectivity check inside a mixed task',()=>{
  const t=tables();
  const task=(verify:PathProbe,action='连续实走核验圆石路连通')=>({add:{text:'补给后核验圆石路连通',plan:[
    {do:'到仓库取料',judgment:'核实材料数量'},
    {do:action,verify},
  ]}});
  expect(run(t,task(road))).toContain('walk:true');
  expect(t.list).toHaveLength(0);
  run(t,task({...road,walk:true}));
  expect(t.list).toHaveLength(1);
  for (const words of ['检查圆石路连通，无需连续实走','检查小径是否可以连续实走']) {
    const inspect=tables();
    run(inspect,task(road,words));
    expect(inspect.list).toHaveLength(1);
  }
});

describe('an arrival step is distinct from a paving commitment',()=>{
  const visit={do:'赶往营地 (4,62,0)',verify:road};
  const name='核对补给箱的库存';
  const stand={do:visit.do,verify:{source:'position',region:[[3,61,-1],[5,63,1]],dimension}};
  it('rejects a new material test for a bare arrival with an actionable correction',()=>{
    const t=tables();
    for(const action of [visit.do, 'Walk to the watchtower', '返回粮仓']) {
      const ret=run(t,{add:{text:name,plan:[{...visit,do:action},finish]}});
      expect(ret).toContain('到场');
      expect(ret).toContain('position');
      expect(ret).toContain('judgment');
      expect(t.list).toEqual([]);
    }
    run(t,{add:{text:name,plan:[stand,finish]}});
    expect(t.list).toHaveLength(1);
    const before=structuredClone(t);
    expect(run(t,{revise:{slot:1,expectedRevision:1,text:name,plan:[visit,finish]}})).toContain('到场');
    expect(t).toEqual(before);
  });
  it('keeps a survey, a road project, an explicit walk and a visit with distinct proofs valid',()=>{
    for(const [title,step] of [
      ['测量小路',visit],
      [name,{...visit,do:'前往营地核实路面是否连通'}],
      [name,{...visit,verify:{...road,walk:true}}],
      [name,{...visit,verify:[road,stand.verify]}],
    ] as const){
      const t=tables();
      run(t,{add:{text:title,plan:[step,finish]}});
      expect(t.list,title+' / '+step.do).toHaveLength(1);
      expect(t.list[0]!.plan.steps[0]!.verify?.[0]).toMatchObject({source:'path'});
    }
  });
  it('keeps an inherited check, never auto-builds or duplicates a contract copied from a view',()=>{
    const t=tables();
    run(t,{add:{text:'核对路面',plan:[visit,finish]}});
    const row=t.list[0]!;
    row.text=name;
    row.evidenceScope='attempt:different';
    row.plan.steps[0]!.do+=' · path sandbox:hill [0,60,0]→[4,62,0] cobblestone ≥5格 · 先到起点核实铺材和净空';
    const before=structuredClone(t);
    const display=run(t,{});
    expect(display).toContain('勿据此铺路');
    expect(display.match(/ · path sandbox:hill/g)).toHaveLength(1);
    expect(display).not.toContain('mc_blueprint');
    const denied=run(t,{revise:{slot:1,expectedRevision:1,text:name,plan:[stand,finish]}});
    expect(denied).toContain('保留原世界');
    expect(denied).toContain('勿据此铺路');
    expect(denied).not.toContain('可直接按原计划施工');
    expect(t).toEqual(before);
    run(t,{revise:{slot:1,expectedRevision:1,text:name,plan:[visit,finish]}});
    expect(t.list[0]!.plan.steps[0]!.verify).toEqual([road]);
  });
});
