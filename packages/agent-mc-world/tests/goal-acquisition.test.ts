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

const minimum={do:'在河岸寻找燧石或砂砾，采集后核对随身数量',judgment:'背包出现 flint ≥1'};

it.each(['1.21.1','1.21.11'])('credits only a synchronized sample of the named item, keeps it after use on %s',version=>{
  const f=fixture(version,minimum);
  const {goal,w,write,stock}=f;
  try {
    stock({bone:6,gravel:4});
    expect(write('骨头已到手，但燧石未取得')).toContain('flint 随身实收 0/1');
    expect(write('燧石已经集齐')).toContain('flint 随身实收 0/1');
    stock({flint:2});
    w.bridge.invSynced=false;
    expect(write('已经集齐')).toContain('未同步/1');
    w.bridge.invSynced=true;
    expect(goalPlanSummary(goal.plan).completed).toBe(0);
    expect(write('实收数量以背包为准')).toContain('实测随身 flint ×2');
    stock({});
    const saved=createGoalCheckpoint(scope,[goal]);
    const replay=()=>restoreGoalCheckpoint(saved,scope)[0]!.plan;
    expect(goalPlanSummary(replay()).completed).toBe(1);
    const evidence=saved.goals[0]!.plan.steps[0]!.evidence as any;
    expect(evidence.acquisition).toMatchObject({via:'item',item:'flint',count:2,dimension:world});
    evidence.acquisition.item='bone';
    evidence.note='实测随身 bone ×2';
    expect(goalPlanSummary(replay()).completed).toBe(0);
    expect(goalPlanDoneIssue(replay())).toContain('reopen');
  } finally { f.close(); }
});

it('uses the same single-item floor for holds, material reservation and current reads',async()=>{
  const {heldInventoryChecks,goalRequirements}=await import('../core/goal-materials.ts');
  const {inventoryMinimum}=await import('../core/goal-acquisition.ts');
  const f=fixture('1.21.11',minimum);
  try {
    f.stock({flint:2,gravel:9});
    const ctx=f.w.goalInventoryContext();
    for (const judgment of ['背包里已有燧石至少3颗','我的背包中出现了 minecraft:flint ＞＝ ３','mc_bag 中 flint 实收数达到 3','inventory has flint >= 3']) {
      const s=step({...minimum,judgment});
      const goal={...f.goal,plan:{steps:[s]}};
      const req=acquisitionRequest(s)!;
      expect(req).toMatchObject({via:'minimum',required:3});
      expect(goalRequirements([goal],id=>id==='flint',()=>undefined,[],[],ctx.inventoryRegistry)).toMatchObject([{item:'flint',required:3}]);
      expect(heldInventoryChecks([{...goal,status:'blocked'}],ctx)).toMatchObject([{item:'flint',carried:2,missing:1}]);
      const read=(facts:typeof ctx)=>readAcquisition(s,req,'河边 [2,64,8]',facts,0,ctx.observedAt,stockLabels);
      expect(read(ctx)).toBeUndefined();
      const enough={...ctx,world:{...ctx.world,inventory:()=>new Map([['flint',3]])}};
      expect(read({...enough,inventoryInFlight:true})).toBeUndefined();
      expect(read({...enough,cursorClear:()=>false})).toBeUndefined();
      expect(read({...enough,inventoryRegistry:{}})).toBeUndefined();
      expect(read({...enough,observedAt:ctx.observedAt+1})).toBeUndefined();
      const proof=read(enough)!;
      expect(proof).toMatchObject({via:'item',item:'flint',count:3});
      expect(acquisitionValid(s,acquisitionSummary(proof),proof)).toBe(true);
      expect(acquisitionValid(s,'实测随身 flint ×2',{via:'item',item:'flint',count:2,observedAt:1,dimension:world})).toBe(false);
    }
    for (const judgment of ['队友背包出现 flint ≥1','背包曾有燧石≥3','背包里没有燧石≥1','箱里有 flint≥2','背包里有燧石或羽毛≥1',
      '背包空格≥2','背包出现 flint ≥1 或定位砂砾','背包中 flint >= 2 组','背包现有 flint≥0','背包实收同伴的红石粉≥8','背包实收红石粉或青金石≥8','箱中实收红石粉≥8']) {
      expect(inventoryMinimum(judgment)?.personal).not.toBe(true);
      expect(acquisitionRequest(step({...minimum,judgment}))).toBeUndefined();
    }
    expect(acquisitionRequest({...step(minimum),verify:[{source:'inventory',item:'flint',count:{op:'>=',n:3}}]})).toBeUndefined();
  } finally { f.close(); }
});

it('does not promote a legacy self-report or an unrelated pickup into a measured minimum',()=>{
  const p=plan(minimum);
  const note='只取得了其他材料，燧石仍未取得';
  expect(recordGoalJudgment(p,1,note,25)).toMatchObject({ok:false,incomplete:true});
  Object.assign(p.steps[0]!,{state:'judged',evidence:{note,judgedAt:25},completedAt:25});
  expect(goalPlanSummary(p).completed).toBe(0);
  expect(goalPlanDoneIssue(p)).toContain('reopen');
  expect(p.steps[0]!.evidence).toMatchObject({note});
});

it.each([
  ['随身实收 minecraft:oak_log >= 3','oak_log'], ['背包里实收铁锭≥3个','iron_ingot'],
  ['背包内出现甘蔗且≥3根','sugar_cane'],['背包羽毛实收 ≥3','feather'],
  ['随身箭矢≥3','arrow'],['背包箭矢达到3','arrow'],['背包里砂砾不少于3块','gravel'],
])('checks localized quantity %s against the registry and carries the same id into evidence',async (judgment,item)=>{
  const {pickupRequirement,heldInventoryChecks}=await import('../core/goal-materials.ts');
  const f=fixture('1.21.11',{...minimum,judgment});
  try {
    f.stock({[item]:2});
    const ctx=f.w.goalInventoryContext();
    expect(pickupRequirement(f.goal.plan.steps[0],ctx.inventoryRegistry)).toEqual({item,required:3});
    expect(heldInventoryChecks([{...f.goal,status:'blocked'}],ctx))
      .toMatchObject([1,2].map(step=>({step,item,carried:2,required:3,missing:1})));
    expect(f.write('物资已齐')).toContain(item+' 随身实收 2/3');
    f.stock({[item]:3});
    expect(f.write('已核对')).toContain('实测随身 '+item+' ×3');
    const saved=createGoalCheckpoint(scope,[f.goal]);
    expect(goalPlanSummary(restoreGoalCheckpoint(saved,scope)[0]!.plan).completed).toBe(1);
  } finally { f.close(); }
});

it('rejects ambiguous aliases and never substitutes a similar item for an unknown one',async()=>{
  const {resolveInventoryLabel}=await import('../core/goal-acquisition.ts');
  expect(resolveInventoryLabel({arrow:{}},new Map([['箭矢',null]]),'箭矢')).toBeNull();
  const f=fixture('1.21.11',{...minimum,judgment:'背包制图纸 ≥ 8'});
  try {
    f.stock({paper:12});
    expect(f.write('纸够了')).toContain('无法唯一识别');
    expect(goalPlanSummary(f.goal.plan).completed).toBe(0);
  } finally { f.close(); }
});

it.each(['1.21.1','1.21.11'])('separates a quantity prefix from the item and never attests an inferred donor on %s',async version=>{
  const {pickupRequirement,heldInventoryChecks}=await import('../core/goal-materials.ts');
  const f=fixture(version,{do:'从伙伴处取得红石粉×8',judgment:'背包实收红石粉≥8'});
  try {
    f.stock({redstone:7});
    const ctx=f.w.goalInventoryContext();
    expect(pickupRequirement(f.goal.plan.steps[0],ctx.inventoryRegistry)).toEqual({item:'redstone',required:8});
    expect(heldInventoryChecks([{...f.goal,status:'blocked'}],ctx)[0])
      .toMatchObject({item:'redstone',carried:7,required:8,missing:1});
    expect(f.write('我已经收齐了')).toContain('redstone 随身实收 7/8');
    expect(goalPlanSummary(f.goal.plan).completed).toBe(0);
    const {currentStockReview,goalAttention,goalContinuity,goalContinuityLine}=await import('../core/goal-attention.ts');
    expect(currentStockReview(f.goal,ctx,world,Date.now())).toBeUndefined();
    f.stock({redstone:8});
    const fresh=f.w.goalInventoryContext(), now=Date.now();
    const result=currentStockReview(f.goal,fresh,world,now);
    expect(result?.checkpoint).toEqual({slot:1,revision:1,step:1,count:8,required:8});
    const review=result?.text;
    expect(review).toContain('redstone 8/8');
    const held={...structuredClone(f.goal),slot:2,status:'blocked',text:'渡口检查',blockerReason:'拿到通行许可后再来。'};
    const board=[held,f.goal], before=structuredClone(board);
    const view=goalAttention(board,now);
    const card=goalContinuity(view.ordered,view.first,world,undefined,review)!;
    expect(card.focus).toContain('当前目标 #1 v1');
    expect(card.focus).toContain('背包实测/需求：redstone 8/8（数量已够');
    expect(card.focus).toContain('第1步验收：未验收');
    expect(card.focus).toContain('当前下一步：先核对 mc_goal milestone #1');
    expect(card.focus).toContain('里程碑0/2');
    expect(card.focus).not.toMatch(/从伙伴处取得|渡口|通行许可/);
    expect(card.holds[0]).toMatch(/#2 v1受阻.*非当前目标.*恢复条件.*通行许可/);
    expect(goalContinuityLine(view,undefined,review)).toContain('第1步验收：未验收');
    expect(board).toEqual(before);
    expect(currentStockReview(f.goal,fresh,'other',now)).toBeUndefined();
    expect(currentStockReview(f.goal,fresh,world,now+4000)).toBeUndefined();
    for(const patch of [{inventoryInFlight:true},{cursorClear:()=>false},{eligibleStock:new Map([['redstone',6]])}])
      expect(currentStockReview(f.goal,{...fresh,...patch},world,now)).toBeUndefined();
    expect(goalPlanSummary(f.goal.plan).completed).toBe(0);
    expect(f.write('背包实收红石粉≥8，背包实读 redstone×8')).toContain('实测随身 redstone ×8');
    const stored=restoreGoalCheckpoint(createGoalCheckpoint(scope,[f.goal]),scope)[0]!.plan;
    expect(goalPlanSummary(stored).completed).toBe(1);
    const updated=goalContinuity([f.goal],f.goal,world)!;
    expect(updated.focus).toContain('里程碑1/2');
    expect(updated.focus).not.toContain('第1步验收：未验收');
    expect(JSON.stringify(stored.steps[0]!.evidence)).not.toContain('伙伴');
  } finally { f.close(); }
});
