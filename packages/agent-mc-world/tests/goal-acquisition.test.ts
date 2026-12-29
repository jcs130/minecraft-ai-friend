import {expect,it} from 'vitest';
import {createGoalCheckpoint,restoreGoalCheckpoint} from '../core/goal-checkpoint.ts';
import {goalPlanSummary,goalPlanDoneIssue,recordGoalJudgment,type GoalPlan} from '../core/goal-plan.ts';
import {acquisitionRequest,readAcquisition,acquisitionSummary,acquisitionValid} from '../core/goal-acquisition.ts';
import {stockLabels} from '../core/goal-delivery.ts';
import {observedEffect} from '../core/observed-effect.ts';
import {installWorldIdentity} from '../core/world-scope.ts';
import {methodHarness} from './method-harness.ts';

const hunt={do:'在 (4,64,3) 附近击杀鸡获取羽毛和生鸡肉',judgment:'核对背包羽毛与生鸡肉数量变化'};
const source={do:'找材料',judgment:'背包出现燧石或确认砂砾位置'};
const scope={realm:'test',account:'fixture',agent:'test'};
const world='minecraft:forest';
const pending='在附近目击鸡群并击杀，实际入包羽毛与生鸡肉待核对';
const confirmed='核对后羽毛与生鸡肉都已经入包';
const copper='发现并采集铜矿石×1，获得粗铜×2。继续下挖寻找砂砾层。';
const step=(def:typeof hunt):GoalPlan['steps'][number]=>({...def,state:'pending',evidence:null,completedAt:null,verify:null});
const plan=(def:typeof hunt):GoalPlan=>({readyAnnounced:false,steps:[step(def)]});

function attempt(at:number,items={feather:2,chicken:2},dimension=world) {
  const sample=(inventory:Record<string,number>)=>({at:new Date(at).toISOString(),target:null,inventory,position:[0.5,64,0.5] as [number,number,number],window:null});
  return {kind:'done',at,steps:[{skill:'attack',outcome:'ok',observedEffect:observedEffect('attack',dimension,null,sample({feather:2,chicken:2}),sample(items))}]};
}
function fixture(version:string,def=hunt) {
  const h=methodHarness(version),w=h.world as any;
  const detach=installWorldIdentity(h.bot as never);
  h.bot._client.emit('login',{worldName:world});
  w.goalLoadedRealm=w.realmKey();
  w.setGoal({add:{text:'物资核对',plan:[def,def]}});
  const goal=w.goalTable().list[0];
  const stock=(items:Record<string,number>)=>{ (h.bot.inventory as any).items=()=>Object.entries(items).map(([name,count])=>({name,count})); };
  return {w,h,goal,stock,
    write:(judgment:string,n=1)=>w.setGoal({milestone:{slot:1,step:n,judgment}}),
    close(){detach();h.close();}};
}

it.each(['1.21.1','1.21.11'])('waits for both delayed pickup counts and persists a bounded observation on %s',version=>{
  const f=fixture(version);
  const {w,goal,stock,write}=f;
  try {
    w.taskReadouts.set(10,attempt(goal.at));
    stock({feather:2,chicken:2});
    expect(write(pending)).toContain('没登记');
    expect(write('羽毛未增加，生鸡肉未增加')).toContain('没登记');
    expect(write(confirmed)).toContain('没登记');
    stock({feather:4,chicken:2});
    expect(write('羽毛 2→4，生鸡肉变化待核（可能未拾取）')).toContain('没登记');
    expect(goalPlanSummary(goal.plan).completed).toBe(0);
    stock({feather:4,chicken:3});
    expect(write(pending)).toContain('chicken 2→3');
    expect(goalPlanSummary(goal.plan).completed).toBe(0);
    const receipt=write(confirmed);
    expect(receipt).toContain('feather 2→4');
    expect(receipt).toContain('chicken 2→3');
    expect(goalPlanSummary(goal.plan).completed).toBe(1);
    expect(write(confirmed,2)).toContain('没登记');
    const saved=createGoalCheckpoint(scope,[goal]);
    const replay=()=>restoreGoalCheckpoint(saved,scope)[0]!.plan;
    expect(goalPlanSummary(replay()).completed).toBe(1);
    const acq=(saved.goals[0]!.plan.steps[0]!.evidence as any).acquisition;
    acq.items[0].after=70;
    expect(goalPlanSummary(replay()).completed).toBe(0);
    expect(goalPlanDoneIssue(replay())).toContain('reopen');
  }finally{f.close();}
});

it.each(['failed','unknown','wrong world','before revision','future','stale','open window','cursor','body active','in flight','later take','moved','unknown label','wrong item'])(
  'does not manufacture a delayed pickup from %s',mode=>{
    const a=attempt(100),x=a.steps[0]!,e=x.observedEffect as any;
    const reports:any[]=[a];
    const ctx:any={dimension:world,observedAt:200,position:()=>[0.5,64,0.5],productionReports:()=>reports,
      inventoryReady:()=>true,cursorClear:()=>true,mayReadLatePickup:()=>true,inventoryRegistry:{chicken:{},feather:{}},
      world:{inventory:()=>new Map([['feather',4],['chicken',3]])}};
    let since=5;
    if(mode==='failed') x.outcome='fail';
    if(mode==='unknown') e.before.inventory=null;
    if(mode==='wrong world') e.dimension='minecraft:other';
    if(mode==='before revision') since=110;
    if(mode==='future') a.at=210;
    if(mode==='stale') ctx.observedAt=5500;
    if(mode==='open window') ctx.inventoryReady=()=>false;
    if(mode==='cursor') ctx.cursorClear=()=>false;
    if(mode==='body active') ctx.mayReadLatePickup=()=>false;
    if(mode==='in flight') ctx.inventoryInFlight={skill:'take'};
    if(mode==='later take') reports.push({at:150,steps:[{skill:'take',outcome:'ok'}]});
    if(mode==='moved') ctx.position=()=>[20,64,0];
    if(mode==='unknown label') delete ctx.inventoryRegistry.chicken;
    if(mode==='wrong item') ctx.world.inventory=()=>new Map([['feather',4],['cooked_chicken',7]]);
    const s=step(hunt);
    expect(readAcquisition(s,acquisitionRequest(s)!,confirmed,ctx,since,ctx.observedAt,stockLabels)).toBeUndefined();
  });

it('keeps immediate receipts distinct from a later live inventory',()=>{
  const f=fixture('1.21.11');
  try{
    f.w.taskReadouts.set(1,attempt(f.goal.at,{feather:5,chicken:4}));
    f.stock({feather:1,chicken:6});
    expect(f.write(confirmed)).toContain('feather 2→5、chicken 2→4');
    const saved=f.goal.plan.steps[0].evidence;
    expect(acquisitionValid(step(hunt),saved.note,saved.acquisition)).toBe(true);
    expect(acquisitionSummary(saved.acquisition)).toBe(saved.note);
  }finally{f.close();}
});

it.each(['1.21.1','1.21.11'])('checks either a real carried item or the exact visible block, never the other ore on %s',version=>{
  const f=fixture(version,source);
  const {goal,stock,write,h}=f;
  try {
    stock({raw_copper:2});
    expect(write(copper)).toContain('没登记');
    expect(write('已经找到 (2,64,0)')).toContain('没登记');
    h.set(2,64,0,'gravel');
    h.set(1,64,0,'stone');h.set(1,65,0,'stone');
    expect(write('砂砾 (2,64,0)')).toContain('没登记');
    h.set(1,64,0,'air');h.set(1,65,0,'air');
    expect(write('砂砾 (2,64,0)')).toContain('gravel [2,64,0]');
    expect(goalPlanSummary(goal.plan).completed).toBe(1);
    stock({flint:2});
    expect(write('已核实燧石',2)).toContain('flint ×2');
    const disk=createGoalCheckpoint(scope,[goal]);
    expect(goalPlanSummary(restoreGoalCheckpoint(disk,scope)[0]!.plan).completed).toBe(2);
  }finally{f.close();}
});

it.each([[hunt,pending],[hunt,'确认已入包'],[source,copper],
  [{do:'沿楼梯回地面',judgment:'回到地表且楼梯可走'},'从 Y=20 塔垫返回至 Y=67 地面，已回到地表并清点'] ] as const)(
  'keeps unproved historical judgments from counting or closing %#',(def,note)=>{
    const p=plan(def);
    expect(recordGoalJudgment(p,1,note,111).ok).toBe(false);
    Object.assign(p.steps[0],{state:'judged',evidence:{note,judgedAt:111},completedAt:111});
    expect(goalPlanSummary(p).completed).toBe(0);
    expect(goalPlanDoneIssue(p)).toContain('reopen');
  });

it('keeps optional surveys and unrelated conditions independent',()=>{
  const s={...hunt,judgment:'核对背包羽毛与生鸡肉数量是否变化，无变化也记录'};
  expect(recordGoalJudgment(plan(s),1,'两项都没有变化',123).ok).toBe(true);
  expect(acquisitionRequest(step({...hunt,judgment:'核对背包羽毛或生鸡肉数量变化'}))).toBeUndefined();
  expect(acquisitionRequest(step({do:'Kill a cow to get leather and beef',judgment:'check inventory changes for leather and beef'}))).toEqual({via:'drop',names:['leather','beef']});
  expect(acquisitionRequest(step({do:'Locate a supply',judgment:'have flint in inventory or locate gravel'}))).toEqual({via:'source',item:'flint',block:'gravel'});
  expect(recordGoalJudgment(plan({do:'先回地面',judgment:'回到地表且楼梯可走'}),1,'先垫柱脱困，后来实走楼梯回地面',123).ok).toBe(true);
});
