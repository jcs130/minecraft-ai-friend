import { EventEmitter } from 'node:events';
import { expect, it } from 'vitest';
import { Vec3 } from 'vec3';
import { applyGoal, parseGoal, type GoalTable } from '../core/goal-board.ts';
import { goalAttention, goalContinuityLine } from '../core/goal-attention.ts';
import { bindPathVisit, matchingVisit } from '../core/goal-path.ts';
import { coordinateGoalPlan, goalPlanSummary, planSpaceProofIssue } from '../core/goal-plan.ts';
import { reserveCarriedPathMaterials } from '../core/goal-materials.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { respawnBlockTarget } from '../core/respawn-block.ts';
import { MinecraftWorld } from '../core/world.ts';
import { PathSupplySurvey } from '../core/path-supply.ts';
import { methodHarness } from './method-harness.ts';
import { goalSurplusIssue } from '../core/skills-container.ts';

const dim='test:slope', scope='actor/map1';
const path={source:'path',is:'cobblestone',at:[0,60,0],to:[7,64,2],dimension:dim,minCells:7};
const apply=(t:GoalTable, args:Record<string,unknown>)=>{
  const op=parseGoal(args,t);
  if ('error' in op) throw new Error(op.error);
  return applyGoal(t,op,{day:null,at:100,realTime:new Date(100).toISOString()},undefined,undefined,dim);
};
function board(){
  const t:GoalTable={list:[]};
  apply(t,{add:{text:'补箭',plan:[{do:'补充箭矢',verify:{source:'inventory',item:'arrow',count:'>=7'}}]}});
  apply(t,{add:{text:'修通山间小路',plan:[
    {do:'勘察现场',judgment:'核对地面'},
    {do:'补铺至高端',verify:path},
  ]}});
  expect(t.list).toHaveLength(2);
  t.list[0]!.resumedAt=400;
  return t;
}
const arrival=(at:number[],overrides:object={})=>({
  skill:'goto',outcome:'ok',observedEffect:{
    schema:'agent-mc-observed-effect/v1',dimension:dim,at,skill:'goto',status:'changed',
    changed:{position:true},after:{position:[at[0]+.5,at[1]+1,at[2]+.5]},...overrides,
  } as any,
});
const scene={recent:[],players:{},entities:[]};

it('retains exact verification coordinates behind a pending survey without claiming work',()=>{
  const t=board(), route=t.list[1]!;
  const line=apply(t,{});
  expect(line).toContain('path test:slope [0,60,0]→[7,64,2] cobblestone ≥7格');
  expect(line).toContain('mc_blueprint plan(kind=road,width=1,style=cobble');
  expect(goalPlanSummary(route.plan).completed).toBe(0);
  const first=bindPathVisit(undefined,t.list,[arrival(path.at)],scope,dim,450);
  expect(first?.crossed).toBe(false);
  const visit=bindPathVisit(first,t.list,[arrival(path.to)],scope,dim,510);
  const view=goalAttention(t.list,530,{...scene,visit});
  expect(view.first?.slot).toBe(2);
  expect(goalContinuityLine(view)).toContain('通行不等于铺通');
  expect(goalPlanSummary(route.plan).completed).toBe(0);
  t.list[0]!.resumedAt=550;
  expect(goalAttention(t.list,560,{...scene,visit}).first?.slot).toBe(1);
  expect(matchingVisit(route,visit,601000)).toBeUndefined();
  expect(matchingVisit({...route,revision:3},visit,560)).toBeUndefined();
  expect(matchingVisit({...route,status:'blocked'},visit,560)).toBeUndefined();
  expect(bindPathVisit(first,t.list,[],'map2',dim,530)).toBeUndefined();
});
it('does not infer intention from passing a site, a partially executed proposal or an ambiguous anchor',()=>{
  const t=board();
  for(const step of [arrival(path.at,{at:null}),arrival(path.at,{dimension:'test:next'}),
    arrival(path.at,{changed:{position:false}}),arrival(path.at,{after:{position:[0,103,0]}}),
    {...arrival(path.at),outcome:'cut'},arrival([3,61,0])]) {
    expect(bindPathVisit(undefined,t.list,[step],scope,dim,450)).toBeUndefined();
  }
  expect(bindPathVisit(undefined,[...t.list,{...t.list[1]!,slot:4}],[arrival(path.to)],scope,dim,450)).toBeUndefined();
});
it('holds measured paving stock in the right world without inventing a bill or blocking a surplus',()=>{
  const t=board(), item=path.is, bot=Object.assign(new EventEmitter(),{_client:new EventEmitter(),inventory:{items:()=>[{name:item,count:9}]},
    registry:{itemsByName:{[item]:{stackSize:64}}},game:{dimension:'overworld'}});
  installWorldIdentity(bot as never);
  bot._client.emit('login',{worldName:dim});
  const w:any=Object.assign(Object.create(MinecraftWorld.prototype),{bridge:{invSynced:true,bot},goals:()=>t,
    realmKey:()=>scope,goalLoadedRealm:scope,blueprints:{get:()=>undefined},extensionMaterialProjects:()=>[]});
  const reserve=()=>w.reservedGoalMaterials();
  expect(reserve()).toMatchObject([{item,carried:9,reserved:9,required:9,slots:[2]}]);
  expect(w.currentGoalMaterials(false)).toEqual([]);
  bot.inventory.items=()=>[{name:item,count:11}];
  const ctx={materialFloor:()=>reserve()[0].required};
  expect(goalSurplusIssue(bot.inventory.items(),1,ctx)).toBeNull();
  expect(goalSurplusIssue(bot.inventory.items(),2,ctx)).not.toBeNull();
  t.list[1]!.status='paused';expect(reserve()).toEqual([]);
  t.list[1]!.status='active';bot._client.emit('respawn',{worldName:'test:other'});
  expect(reserve()).toEqual([]);
  bot._client.emit('respawn',{worldName:dim});
  t.list[1]!.plan.steps[1]!.state='verified';expect(reserve()).toEqual([]);
  t.list[1]!.plan.steps[1]!.state='pending'; w.bridge.invSynced=false;expect(reserve()).toEqual([]);
});
it('does not charge linked blueprints or duplicate an existing hold',()=>{
  const g=board().list[1]!, item=path.is, stacks=[{name:item,count:23}],registry={[item]:{stackSize:64}};
  const needs=[{item,required:13,slots:[1]}];
  reserveCarriedPathMaterials(needs,[g],dim,registry,stacks);
  expect(needs).toEqual([{item,required:13,slots:[1,2]}]);
  reserveCarriedPathMaterials(needs,[{...g,blueprint:'trail',slot:4}],dim,registry,stacks);
  expect(needs[0].slots).toEqual([1,2]);
});

it('does not certify freeing slots from reducing an item count or while an action is still settling',()=>{
  const t:GoalTable={list:[]};
  const q={do:'把暂时不用的建材存进箱子腾出空槽',verify:{source:'inventory',item:'cobblestone',count:'<=16'}};
  expect(apply(t,{add:{text:'腾出空槽',plan:[q]}})).toContain('free_slots');
  expect(t.list).toHaveLength(0);
  apply(t,{add:{text:'保留一部分圆石',plan:[{...q,do:'只留十六块或更少'}]}});
  const plan=t.list[0]!.plan;
  const ctx:any={inventoryReady:()=>true,world:{inventory:()=>new Map([['cobblestone',11]])},observedAt:1000,
    dimension:dim,realm:scope,inventoryInFlight:{taskId:31,skill:'stow',step:1}};
  expect(coordinateGoalPlan(plan,ctx).completed).toBe(0);
  delete ctx.inventoryInFlight;
  expect(coordinateGoalPlan(plan,ctx).completed).toBe(1);
  plan.steps[0]!.do=q.do;
  expect(planSpaceProofIssue(plan)).toContain('free_slots');
  expect(goalPlanSummary(plan).completed).toBe(0);
  const target:GoalTable={list:[]};
  apply(target,{add:{text:'清理背包',plan:[{...q,verify:[q.verify,{source:'inventory',item:'free_slots',count:'>=3'}]}]}});
  const fresh=target.list[0]!.plan;
  ctx.freeInventorySlots=()=>2;
  expect(coordinateGoalPlan(fresh,ctx).completed).toBe(0);
  ctx.freeInventorySlots=()=>3;
  expect(coordinateGoalPlan(fresh,ctx).completed).toBe(1);
});

it('carries the live step through slots and item reads without caching a promise as a receipt',async()=>{
  const r=methodHarness('1.21.1');
  try{
    Reflect.get(r.world,'bridge').connectionState={ready:true};
    const task:any={id:91,startedAt:Date.now(),steps:[{skill:'pickup',item:'arrow',count:1}],stepIndex:0,flag:{aborted:false,epoch:0}};
    Reflect.set(r.exec,'task',task);
    const read=r.world.tools().find(x=>x.name==='mc_bag')!;
    const ctx={role:'test',log:r.host.log,callId:'running'};
    const item=await read.handler({item:'arrow'},ctx) as any;
    expect(item.text).toContain('任务 #91');
    expect(item.data).toMatchObject({inventoryInFlight:{taskId:91,step:1,skill:'pickup'}});
    const slots=await read.handler({detail:'slots'},{...ctx,callId:'live-slots'}) as any;
    expect(JSON.parse(slots.text).inventoryInFlight.taskId).toBe(91);
    task.flag.aborted=true; expect(r.exec.inventoryInFlight()).toBeUndefined();
    task.flag={aborted:false,epoch:1}; expect(r.exec.inventoryInFlight()).toBeUndefined();
    task.flag.epoch=0;task.steps[0].dryRun=true; expect(r.exec.inventoryInFlight()).toBeUndefined();
    Reflect.set(r.exec,'task',null);
    const after=await read.handler({item:'arrow'},{...ctx,callId:'after'}) as any;
    expect(after.data?.inventoryInFlight).toBeUndefined();
  }finally{Reflect.set(r.exec,'task',null);r.close()}
});

it('attributes an interacted bed to the actual map even when the protocol type is shared',()=>{
  const bot=Object.assign(new EventEmitter(),{_client:new EventEmitter(),game:{dimension:'overworld'},
    blockAt:(position:Vec3)=>({position,name:'blue_bed',getProperties:()=>({part:'head',facing:'south'})})});
  installWorldIdentity(bot as never);
  bot._client.emit('login',{worldName:dim});
  expect(respawnBlockTarget(bot as never,[6,66,1])?.dimension).toBe(dim);
});

it('does not let a long span mask a weaker material or minimum after revision',()=>{
  for(const delta of [{is:'dirt'},{minCells:6}]) {
    const t=board();
    const before=structuredClone(t.list[1]);
    const r=apply(t,{revise:{slot:2,expectedRevision:1,text:'山间小路',plan:[{do:'改线',verify:{...path,...delta}}]}});
    expect(r).toContain('保留原世界');
    expect(JSON.parse(r.split('verify=')[1]!.split('。')[0]!)).toEqual(path);
    expect(t.list[1]).toEqual(before);
  }
});

it('estimates only missing paving on a real endpoint visit without completing or editing the plan',()=>{
  const t=board(), p=t.list[1]!.plan.steps[1]!.verify![0]!;
  const b={at:[0,60,0],to:[5,60,0],minCells:6};
  Object.assign(p,b);
  const before=structuredClone(t.list);
  const visit=bindPathVisit(undefined,t.list,[arrival(b.at)],scope,dim,500)!;
  const ctx={dimension:dim,inventoryReady:()=>true,cursorClear:()=>true,world:{inventory:()=>new Map([['cobblestone',1]])}} as any;
  let scans=0;
  const sampler=()=>({surfaceAt:()=>null,blockNameAt:(x:number,y:number,z:number)=>{
    scans++;
    return z!==0||x<0||x>5 ? null : y===59?'dirt': y===60&&[0,1,5].includes(x)?'cobblestone':'air';
  }});
  const supply=new PathSupplySurvey(()=>1);
  for(const changes of [{dimension:'other'}, {inventoryReady:()=>false},{cursorClear:()=>false},{inventoryInFlight:{taskId:12}}])
    expect(supply.brief(visit,{...ctx,...changes},sampler)).toBeUndefined();
  expect(scans).toBe(0);
  expect(supply.brief(visit,ctx,sampler)).toContain('候选 6 格，含支撑估需另铺 cobblestone×3，随身 1，估缺 2');
  const cost=scans;
  expect(supply.brief({...visit,at:59_500},ctx,sampler)).toBeUndefined();
  expect(scans).toBe(cost);
  ctx.world.inventory=()=>new Map([['cobblestone',3]]);
  expect(supply.brief({...visit,at:60_500},ctx,sampler)).toContain('数量够');
  expect(supply.brief({...visit,scope:'new'},ctx,sampler)).toContain('数量够');
  expect(supply.brief({...visit,revision:2},ctx,()=>({...sampler(),blockNameAt:()=>null}))).toContain('未成路');
  expect(t.list).toEqual(before);
});

it('limits speculative survey work even when no safe route exists',()=>{
  const visit=bindPathVisit(undefined,board().list,[arrival(path.at)],scope,dim,500)!;
  const ctx={dimension:dim,inventoryReady:()=>true,cursorClear:()=>true} as any;
  let n=0;
  const supply=new PathSupplySurvey(()=>n);
  const result=supply.brief(visit,ctx,()=>({surfaceAt:()=>null,blockNameAt:(x,y,z)=>{
    n++; return z===0&&x===0&&y===60 || z===2&&x===7&&y===64 ? 'cobblestone':y<60?'dirt':'air';
  }}));
  expect(n).toBe(63);
  expect(result).toBeUndefined();
});

it('a terminal arrival feeds the current scoped project and estimate once; never counts as work',()=>{
  const r=methodHarness('1.21.11'), w:any=r.world, bot:any=r.bot;
  const release=installWorldIdentity(bot);
  try{
    bot._client.emit('respawn',{worldName:dim});
    const t=board();
    w.goalLoadedRealm=w.realmKey();
    w.goalTable().list=t.list;
    w.bridge.invSynced=true;
    w.bridge.connectionState={ready:true};
    bot.entity.position=new Vec3(.5,61,.5);
    w.makeLandscapeSampler=()=>({surfaceAt:()=>null,blockNameAt:(x:number,y:number,z:number)=>
      (x===0&&z===0&&y===60)||(x===7&&z===2&&y===64)?'cobblestone':y<Math.min(64,60+Math.max(0,x))?'dirt':'air'});
    const terminal={kind:'done',taskId:101,text:'到达',lastSkill:'goto',steps:[{...arrival(path.at),detail:'到了'}]};
    w.onTaskReport(terminal);
    expect(w.routeVisit).toMatchObject({slot:2,scope:w.explorationScope(bot)});
    expect(w.lastFinishedTask.text).toContain('目标 #2 到端点≠铺通');
    expect(w.lastFinishedTask.text).toContain('估缺');
    const saved=w.routeVisit;
    w.onTaskReport(terminal);
    expect(w.routeVisit).toBe(saved);
    expect(goalPlanSummary(t.list[1]!.plan).completed).toBe(0);
    bot._client.emit('respawn',{worldName:'test:elsewhere'});
    expect(saved.scope).not.toBe(w.explorationScope(bot));
  }finally{release();r.close()}
});

it('resume of a live slot selects that intention without progress or a second edit',()=>{
  const r=methodHarness('1.21.11'), w:any=r.world, bot:any=r.bot;
  const release=installWorldIdentity(bot);
  try {
    bot._client.emit('respawn',{worldName:dim});
    w.goalLoadedRealm=w.realmKey();
    const t=board();
    t.list[0]!.resumedAt=Date.now()-1000;
    w.goalTable().list=t.list;
    w.persistGoals=()=>{};
    // A fresh inventory read can update evidence for other slots.
    const snapshot=JSON.stringify(t.list[1]);
    const read=()=>goalContinuityLine(w.sceneGoals(null,Date.now()));
    expect(read()).toContain('目标:#1');
    expect(w.setGoal({resume:2})).toContain('未更改进度');
    expect(read()).toContain('目标:#2');
    expect(read()).toContain('cobblestone');
    expect(read()).toContain('随身同材×0');
    w.bridge.invSynced=false;
    expect(read()).toContain('库存待确认');
    expect(JSON.stringify(t.list[1])).toBe(snapshot);
    const chosen=w.goalChoice;
    w.setGoal({resume:2});
    expect(w.goalChoice).toBe(chosen);
    expect(goalAttention(t.list,Date.now(),{choice:chosen,scope:'other',recent:[],players:{},entities:[]}).first?.slot).toBe(1);
    t.list[1]!.revision=23;
    expect(read()).toContain('目标:#1');
  } finally {release();r.close();}
});

it('recalls only the exact scoped design at the approved anchor; a model handoff cannot mint copies',()=>{
  const r=methodHarness('1.21.11'), w:any=r.world, bot:any=r.bot;
  const release=installWorldIdentity(bot);
  try {
    bot._client.emit('respawn',{worldName:dim});
    w.goalLoadedRealm=w.realmKey();
    w.blueprints.useRealm(w.goalLoadedRealm,'minecraft:overworld');
    w.goalTable().list=board().list;
    w.setGoal({resume:2});
    w.makeLandscapeSampler=()=>({surfaceAt:()=>null,blockNameAt:(x:number,y:number,z:number)=>
      (x===0&&z===0&&y===60)||(x===7&&z===2&&y===64)?'cobblestone':y<Math.min(64,60+Math.max(0,x))?'dirt':'air'});
    const plan={key:'hill',kind:'road',width:1,from:path.at,to:path.to};
    const a=w.blueprintPlan(plan);
    expect(a.meta?.blueprintPlan?.key,a.text).toBe('hill');
    const same=w.blueprintPlan({...plan,key:'hill-again'});
    expect(same.meta.blueprintPlan).toMatchObject({key:'hill',reused:true});
    expect(w.blueprints.get('hill-again')).toBeFalsy();
    const read=()=>goalContinuityLine(w.sceneGoals(null,Date.now()));
    expect(read()).toContain('沿用蓝图 hill');
    expect(read()).not.toContain('mc_blueprint plan');
    w.plannedAnchors.set('hill',[0,2,4]);
    expect(read()).not.toContain('沿用蓝图');
    w.plannedAnchors.set('hill',a.meta.blueprintPlan.recommendedAnchor);
    bot._client.emit('respawn',{worldName:'test:new'});
    expect(read()).not.toContain('沿用蓝图');
  } finally { release(); r.close(); }
});

it('does not treat goods from a cache as proof of scouting a location',()=>{
  const invalid={do:'从雪原落脚点(23,70,18)向周边探索',verify:{source:'inventory',item:'feather',count:'>=1'}};
  const t:GoalTable={list:[]};
  for (const [text,step] of [
    ['寻找线索',invalid.do],
    ['探索雪原周边，寻找动物和聚落','查看随身战利品'],
    ['Scout the surrounding valley','Collect supplies'],
    ['Gather resources','Survey the hillside'],
    ['看一看','探查废弃矿井'],
  ]){
    expect(apply(t,{add:{text,plan:[{...invalid,do:step}]}}),step).toContain('现场探索');
    expect(t.list).toHaveLength(0);
  }
  // A count can document a supply check, not the act of taking it
  // from a container. Both must remain insufficient proof of scouting.
  const withdrawal={do:'从箱子取羽毛',verify:invalid.verify};
  expect(apply(t,{add:{text:'备料',plan:[withdrawal]}})).toContain('取出');
  expect(t.list).toHaveLength(0);
  const plain={do:'核对随身羽毛数量',verify:invalid.verify};
  apply(t,{add:{text:'备料',plan:[plain]}});
  const before=structuredClone(t);
  const rejection=apply(t,{revise:{slot:1,expectedRevision:1,text:'探索荒野',reason:'新增一次考察',plan:[invalid]}});
  expect(rejection).toContain('现场探索');
  expect(t).toEqual(before);
  const ctx:any={observedAt:1000,dimension:dim,realm:scope,world:{inventory:()=>new Map([['feather',4]])}};
  const plan=t.list[0]!.plan;
  expect(coordinateGoalPlan(plan,ctx).completed).toBe(1);
  // A persisted, previously verified step still needs a valid predicate.
  plan.steps[0]!.do=invalid.do;
  expect(goalPlanSummary(plan).completed).toBe(0);
  expect(coordinateGoalPlan(plan,ctx).ready).toBe(false);
  expect(apply(t,{})).toContain('里程碑待复核');
  expect(goalContinuityLine(goalAttention(t.list,2000))).toContain('先 revise');
  expect(apply(t,{done:1})).toContain('现场探索');
  expect(t.list).toHaveLength(1);
  plan.steps[0]!.do=plain.do;
  t.list[0]!.text='探索雪原';
  expect(apply(t,{done:1})).toContain('现场探索');
  expect(t.list).toHaveLength(1);
});

it('keeps provisioning, field sightings and site checks separate from stock evidence',()=>{
  const supply={source:'inventory',item:'torch',count:'>=1'};
  for(const prep of ['为探索雪原准备火把','探索前补给','取探索用物资','Prepare torches for exploring the valley','Prepare to scout',
    '查看随身地图并选择探索方向','材料补齐（挖掘/探索矿洞/交易）','合成纸：探索仍无收获，改用库存']){
    const t:GoalTable={list:[]};
    apply(t,{add:{text:prep,plan:[{do:prep,verify:supply}]}});
    expect(t.list,prep).toHaveLength(1);
  }
  const region=[[1,60,2],[7,64,9]];
  for(const last of [
    {do:'探索峡谷',verify:{source:'position',dimension:dim,region}},
    {do:'探索峡谷',verify:[supply,{source:'entity',type:'sheep',count:'>=1',dimension:dim,region}]},
    {do:'探索峡谷',judgment:'记下地形、地点与所见'},
  ]){
    const t:GoalTable={list:[]};
    apply(t,{add:{text:'探索峡谷',plan:[{do:'带一根火把',verify:supply},last]}});
    expect(t.list).toHaveLength(1);
  }
});
