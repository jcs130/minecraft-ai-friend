import { expect, it, vi } from 'vitest';
import { pendingTransferReview, heldInventoryChecks, heldSourceReview, stockTitleView, goalStockReadings, goalStockText, materialPrepStock, personalWithdrawals, goalRequirements, goalStockSamples, goalMaterialRows, goalMaterialsText, goalDropLead } from '../core/goal-materials.ts';
import { assertGoalSurplus, skillStow, skillToss } from '../core/skills-container.ts';
import { installServerChatPolicy } from '../core/server-profiles.ts';
import { playerCommandTool } from '../core/player-command.ts';
import { goalInventoryView, type MinecraftGoal } from '../core/goal-board.ts';
import type { ChestRecord } from '../core/chests.ts';
import { MinecraftWorld } from '../core/world.ts';
import { EventEmitter } from 'node:events';
import { installWorldIdentity } from '../core/world-scope.ts';

const item = 'spruce_log';
const allow = (id:string)=>[item,'cobblestone','glass'].includes(id);
const goal = (extra:Partial<MinecraftGoal>={}, judgment='背包中 spruce_log >= 53')=>({
  slot:1,text:'备料 hut-v2 蓝图，过往记的是圆石 88，泥土 68',kind:'gather',blueprint:null,
  plan:{steps:[{do:'采集',judgment,state:'pending',verify:null}]},...extra
} as MinecraftGoal);
const bill = (key:string)=>key==='hut-v2'?[{item,need:53},{item:'cobblestone',need:104}]:undefined;
const gather = goal({slot:2,text:'采木'},'mc_bag 中 spruce_log 实收数达到 53');
const needs = goalRequirements([gather,goal(),goal({slot:3,blueprint:'hut-v2'})],allow,bill);
const box = {x:1,y:64,z:0,dimension:'overworld',slots:54,usedSlots:1,items:[{name:item,count:6}],
  owner:'self',observedAt:100,partner:{x:2,y:64,z:0}} as ChestRecord;
it('uses the exact current bill, merges overlapping goals and ignores stale narrative',()=>{
  expect(needs).toEqual([{item,required:53,slots:[2,1]},{item:'cobblestone',required:104,slots:[1]}]);
  expect(goalRequirements([goal({},'背包中 glass >= 91')],allow,bill).map(r=>r.item)).not.toContain('glass');
  expect(goalRequirements([goal({blueprint:'hut-v2'}),goal({blueprint:'other'})],allow,()=>[{item,need:4}])[0].required).toBe(8);
  expect(goalRequirements([goal({status:'paused'}),{...gather,status:'blocked'}],allow,bill)).toEqual([]);
  expect(goalRequirements([goal({status:'blocked'})],allow,bill).map(r=>r.required)).toEqual([53,104]);
});
it('respects pending inventory predicates and exact IDs only, never assumes progress is stock',()=>{
  const g=goal({kind:'gather',target:item,progress:{current:15,total:30,unit:null},text:'采集'});
  g.plan.steps[0].verify=[
    {source:'inventory',item:'glass',count:{op:'>=',n:3}},
    {source:'inventory',item:'cobblestone',count:{op:'<=',n:3}},
  ];
  expect(goalRequirements([g],allow,bill).map(r=>[r.item,r.required])).toEqual([[item,30],['glass',3]]);
  g.plan.steps[0].state='verified';
  expect(goalRequirements([g],allow,bill)).toEqual([]);
});
it('deduplicates shared halves, excludes old, unknown, menu and other-player stock, recomputes on withdrawal',()=>{
  const stock=goalStockSamples([box,{...box,x:2,partner:{x:1,y:64,z:0}},
    {...box,x:10,owner:'other_player'},{...box,x:16,owner:'unknown'}],
    [{source:'private',item,count:2,checkedAt:98}],101);
  const first=goalMaterialRows(needs,[{name:item,count:5}],stock);
  expect(first[0]).toMatchObject({carried:5,reserved:5,stored:8,retrieve:8,missing:40});
  expect(goalMaterialsText(first)).toContain('先核取2@private');
  const sufficient=goalMaterialsText(goalMaterialRows(needs,[{name:item,count:53}],[]));
  expect(sufficient).toContain('53/53 数量已够');
  expect(sufficient).not.toContain('已验收');
  expect(goalStockSamples([box],[],2_000_000)).toEqual([]);
  expect(goalMaterialRows(needs,[{name:item,count:13}],[])[0]).toMatchObject({retrieve:0,missing:40});
});
it('protects against category and split stack transfers and allows surplus',()=>{
  const stacks=[{name:item,count:4},{name:item,count:6}];
  const ctx={materialFloor:(id:string)=>id===item?6:0};
  expect(()=>assertGoalSurplus(stacks,4,ctx)).not.toThrow();
  expect(()=>assertGoalSurplus(stacks,5,ctx)).toThrow(/需保留 6/);
  expect(()=>assertGoalSurplus([{name:'oak_log',count:1},...stacks],6,ctx)).toThrow(/spruce_log/);
});
it('blocks before navigation or opening even for open-window stow and toss',async()=>{
  const bot:any={inventory:{items:()=>[{name:item,count:6}]},registry:{itemsByName:{[item]:{id:4}}}};
  const ctx:any={materialFloor:()=>53,aborted:()=>false};
  await expect(skillStow(bot,{skill:'stow',item,count:6},ctx)).rejects.toThrow(/目标/);
  await expect(skillStow(bot,{skill:'stow',item,count:6,into:'open'},ctx)).rejects.toThrow(/目标/);
  await expect(skillToss(bot,{skill:'toss',item,count:6},ctx)).rejects.toThrow(/目标/);
});
it('checks the actual carried window and active namespace, even when a connection is reused',()=>{
  const bot=Object.assign(new EventEmitter(),{_client:new EventEmitter(),inventory:{items:()=>[{name:item,count:54}]},currentWindow:{items:()=>[{name:item,count:6}]},
    registry:{itemsByName:{[item]:{}}},game:{dimension:'overworld'}});
  installWorldIdentity(bot as never);
  bot._client.emit('login',{worldName:'minecraft:overworld'});
  const w:any=Object.assign(Object.create(MinecraftWorld.prototype),{bridge:{invSynced:true,bot},goals:()=>({list:[gather]}),
    realmKey:()=> 'a',goalLoadedRealm:'a',blueprints:{get:()=>undefined}});
  expect(w.reservedGoalMaterials()[0]).toMatchObject({carried:6,reserved:6,required:53});
  w.goalLoadedRealm='b';
  expect(w.reservedGoalMaterials()).toEqual([]);
});
it('honours command veto at the packet boundary and reports non-dispatch',async()=>{
  const chat=vi.fn(), bot:any={chat,_client:{state:'play'}};
  const commandAdmission=(s:string)=>s==='/store'?'reserved':null;
  const rules:any={commands:{mode:'all'}};
  installServerChatPolicy(bot,rules,Date.now,commandAdmission);
  expect(()=>bot.chat('/store')).toThrow(/reserved/);
  const tool=playerCommandTool({currentBot:()=>bot,busy:()=>false,policyInstalled:true,rules:()=>rules,commandAdmission});
  expect(await tool.handler({action:'run',command:'/store'},{} as never)).toMatchObject({failed:true,text:'reserved'});
  expect(chat).not.toHaveBeenCalled();
  bot.chat('/other');
  expect(chat).toHaveBeenCalledTimes(1);
});

it('rejects a different material as proof even after a previous manual judgment',()=>{
  const bot={inventory:{items:()=>[{name:'dirt',count:97}]},registry:{itemsByName:{[item]:{}}}};
  const w:any=Object.assign(Object.create(MinecraftWorld.prototype),{bridge:{bot,invSynced:true},
    blueprints:{list:()=>[]},goalTable:()=>({list:[gather]})});
  expect(w.setGoal({milestone:{slot:2,step:1,judgment:'泥土 97，完成。'}})).toContain('spruce_log 随身实收 0/53');
  expect(w.setGoal({done:2})).toContain('验收未通过');
  expect(gather.plan.steps[0].state).toBe('pending');
});
it('uses selected live designs before the goal board catches up, without inventing or duplicating bindings',()=>{
  const projects=['hut-v2','hut-v2','unavailable'];
  const other=goal({status:'blocked',kind:'quest',text:'workspace',target:'assessment'});
  expect(goalRequirements([other],allow,bill,projects)).toEqual([
    {item,slots:[],required:53},{item:'cobblestone',slots:[],required:104}]);
  expect(other.blueprint).toBeNull();
  expect(goalRequirements([gather,goal()],allow,bill,projects)).toEqual(needs);
  expect(goalRequirements([other],allow,bill)).toEqual([]);
  expect(goalRequirements([],allow,()=>[],projects)).toEqual([]);
});
it('reads new live reservations on every command and releases them when project selection expires',()=>{
  const bot=Object.assign(new EventEmitter(),{_client:new EventEmitter(),inventory:{items:()=>[{name:item,count:6}]},
    registry:{itemsByName:{[item]:{}}},game:{dimension:'overworld'}});
  installWorldIdentity(bot as never);
  bot._client.emit('login',{worldName:'minecraft:overworld'});
  let active=true;
  const w:any=Object.assign(Object.create(MinecraftWorld.prototype),{bridge:{invSynced:true,bot},goals:()=>({list:[]}),
    realmKey:()=> 'a',goalLoadedRealm:'a',blueprints:{get:(k:string)=>k==='hut-v2'?{}:undefined},
    extensionMaterialProjects:()=>active?['hut-v2']:[],
    blueprintRemainingBill:()=>[{item,cells:9,method:{kind:'place'}}]});
  expect(w.reservedGoalMaterials()[0]).toMatchObject({item,carried:6,reserved:6,required:9,slots:[]});
  active=false;
  expect(w.reservedGoalMaterials()).toEqual([]);
  Object.assign(bot.registry.itemsByName, { red_bed: {}, white_bed: {} });
  w.extensionMaterialAlternatives = () => [['bad_id','white_bed','red_bed'], ['red_bed']];
  w.recentMaterialStock = () => [{item:'white_bed',count:2,source:'p1',checkedAt:98}];
  expect(w.reservedGoalMaterials()).toEqual([]);
  expect(w.currentGoalMaterials(true)).toMatchObject([{item:'white_bed',retrieve:1,missing:0}]);
  bot.inventory.items = () => [{name:'bad_id',count:1},{name:'red_bed',count:2}];
  expect(w.currentGoalMaterials(true)).toMatchObject([{item:'red_bed',required:1,reserved:1}]);
  expect(w.reservedGoalMaterials()).toMatchObject([{item:'red_bed',reserved:1}]);
  w.extensionMaterialAlternatives = () => [];
  expect(w.reservedGoalMaterials()).toEqual([]);
});

it('does not send a private slot to a block take or tell the planner to gather available stock',()=>{
  const stock=goalStockSamples([box,{...box,owner:'other_player',x:8}],[
    {item,count:5,source:'p1',checkedAt:89},{item,count:6,source:'p2',checkedAt:92}],103);
  const prep=materialPrepStock(stock);
  expect(prep.stored[item]).toBe(17);
  expect(prep.chests).toEqual([{at:[1,64,0],items:{[item]:6}}]);
  const take=personalWithdrawals(stock,[{item,count:13}],[{item,count:6}]);
  expect(take.rows.map(r=>[r.source,r.count])).toEqual([['p1',5],['p2',2]]);
  const w:any=Object.assign(Object.create(MinecraftWorld.prototype),{
    stockContextNow:()=>({carried:{},stored:{},chests:[],dimension:'overworld'}),
    recentMaterialStock:()=>stock,blueprints:{binding:()=>null,get:()=>({key:'hut',blueprint:{size_xyz:[1,1,1]}})},
    blueprintRemainingBill:()=>[{item,cells:13,method:{kind:'place'}}]});
  const plan=w.blueprintPrep({key:'hut'});
  expect(plan.text).toContain('p2 spruce_log×2');
  expect(plan.meta.blueprintPrep.gather).toHaveLength(0);
  expect(plan.meta.personalWithdrawals).toEqual(take.rows);
  expect(plan.meta.blueprintPrep.chestWithdrawals).toMatchObject([{chest:[1,64,0],count:6}]);
});
it('protects a single live construction without guessing across old, ambiguous, paused or surveyed sites',()=>{
  const w:any=Object.create(MinecraftWorld.prototype);
  const site={key:'shed',startedAt:Date.now()-1000,updatedAt:Date.now()-1000,matchedCells:94,totalCells:159,doneSteps:12,total:28};
  const sites:[any,...any[]]=[site];
  w.blueprints={listBindings:()=>sites,binding:()=>null};
  const current=goal({status:'blocked',kind:'quest',target:'assessment',text:'assessment'});
  expect(w.recentBuildForSupplies([current])).toEqual(['shed']);
  expect(w.recentBuildForSupplies([goal({blueprint:'shed',status:'paused'})])).toEqual([]);
  sites.push({...site,key:'other'});
  expect(w.recentBuildForSupplies([])).toEqual([]);
  sites[1].startedAt=null;
  expect(w.recentBuildForSupplies([])).toEqual(['shed']);
  for(const change of [{startedAt:null},{matchedCells:0},{matchedCells:159},{updatedAt:Date.now()-31*60_000}]) {
    sites[0]={...site,...change};
    expect(w.recentBuildForSupplies([])).toEqual([]);
  }
  // A material revision retains the active anchor while the new design awaits its first survey.
  sites[0]={...site,startedAt:null,matchedCells:null,doneSteps:0};
  sites.pop();
  w.blueprints.binding=()=>({protectExisting:true});
  expect(w.recentBuildForSupplies([])).toEqual(['shed']);
  sites[0].updatedAt=Date.now()-31*60_000;
  expect(w.recentBuildForSupplies([])).toEqual([]);
});

it('reconciles conflicting legacy cards from one inventory, without creating a bill, progress or delivery',()=>{
  const first = goal({slot:1, kind:null, text:'整备箭矢与补给：骨头398已够，羽毛缺16。',plan:{steps:[]}});
  const second = goal({slot:4, kind:null, text:'身上骨头395根，需等回信',plan:{steps:[]}});
  const goals = [first,second];
  const registry = {bone:{},feather:{},oak_log:{}};
  const bag = new Map([['bone',401]]);
  const before = JSON.stringify(goals);
  const current = goalStockReadings(goals,registry,bag);
  expect(current).toEqual([{item:'bone',carried:401,slots:[1,4]},{item:'feather',carried:0,slots:[1]}]);
  expect(goalStockText(current,[{item:'feather'}])).toContain('骨头×401');
  expect(goalStockText(current,[{item:'feather'}])).not.toContain('羽毛');
  expect(goalRequirements(goals,()=>true,()=>undefined)).toEqual([]);
  bag.set('bone',8);
  expect(goalStockReadings(goals,registry,bag)[0].carried).toBe(8);
  expect(goalStockReadings(goals,registry,undefined)).toEqual([]);
  expect(goalStockReadings([goal({text:'神秘骨头99',plan:{steps:[]}})],registry,bag)).toEqual([]);
  expect(JSON.stringify(goals)).toBe(before);
});

it('uses the signed remaining bill once and never adds it twice to the plan',()=>{
  const lines = [{item,need:5},{item,need:5},{item:'unknown',need:1},{item:'glass',need:-1}];
  expect(goalRequirements([],allow,bill,[],lines)).toEqual([{item,required:5,slots:[]}]);
  expect(goalRequirements([gather],allow,bill,[],lines)[0].required).toBe(53);
});

it('only surfaces a visible nearby drop for a current shortage and never credits or assigns it',()=>{
  const board=[goal({slot:2,status:'active'})], rows=goalMaterialRows(
    [{item:'bone',slots:[2],required:80}],[{name:'bone',count:76}],[]);
  const drop={name:'item',item:{name:'bone',count:4},visible:true,distance:4,dy:1};
  const scene:any={entities:[drop,{kind:'hostile',visible:true,distance:6}],invSynced:true};
  expect(goalDropLead(rows,scene,board)).toMatch(/bone×4，未入包.*先避险.*确认可取.*pickup/);
  expect(rows[0]).toMatchObject({carried:76,missing:4});
  for(const diff of [{visible:false},{distance:10},{dy:5},{item:{name:'dirt',count:4}},
      {item:{name:'bone',count:4,displayName:'Named item'}}]){
    expect(goalDropLead(rows,{...scene,entities:[{...drop,...diff}]},board)).toBe('');
  }
  expect(goalDropLead(rows,{...scene,invSynced:false},board)).toBe('');
  expect(goalDropLead(rows,scene,[goal({slot:2,status:'blocked'})])).toBe('');
  expect(goalDropLead([{...rows[0],carried:80}],scene,board)).toBe('');
});

it('keeps past stock, other inventories, stacked units, thresholds and independent plans outside the exact-count guard',async()=>{
  const {measuredStockConflict}=await import('../core/goal-materials.ts');
  const check=(text:string,n=24)=>measuredStockConflict(text,{steps:[{verify:[{source:'inventory',item:'bone',count:{op:'>=',n}}]}]} as any,
    {bone:{}},new Map([['bone',22]]));
  expect(check('当前背包 bone×24')).toEqual({item:'bone',carried:22,claimed:24});
  for(const text of ['需要24根骨头','上次清点随身骨头24根','实测箱内骨头24根','队友当前随身骨头24根',
    '核实背包骨头24组','计划清点随身骨头24根','清点随身骨头24根以上','实测随身骨粉24份'])
    expect(check(text)).toBeUndefined();
  expect(check('清点随身骨头24根',30)).toBeUndefined();
});

it('checks a quantified pickup judgment against carried items, including untyped plans',async()=>{
  const {pickupRequirement}=await import('../core/goal-materials.ts');
  const plan=goal({kind:null,text:'收集后交接'},'羽毛数量达到50');
  const step=plan.plan.steps[0]!;
  step.do='搜集并实际拾取羽毛至50根';
  const itemsByName={feather:{},flint:{}};
  expect(pickupRequirement(step,itemsByName)).toEqual({item:'feather',required:50});
  const old=goal({slot:3,text:'路上备料'},'背包中 feather >= 35');
  const bill=goalRequirements([old,plan],id=>Object.hasOwn(itemsByName,id),()=>undefined,[],[],itemsByName);
  const [row]=goalMaterialRows(bill,[{name:'feather',count:41}],[]);
  expect(row).toMatchObject({item:'feather',required:50,reserved:41,carried:41});
  const bot={inventory:{items:()=>[{name:'flint',count:70},{name:'feather',count:41}]},registry:{itemsByName}};
  const w:any=Object.assign(Object.create(MinecraftWorld.prototype),{bridge:{bot,invSynced:true},
    blueprints:{list:()=>[]},goalTable:()=>({list:[plan]})});
  expect(w.setGoal({milestone:{slot:1,step:1,judgment:'数量已齐'}})).toContain('feather 随身实收 41/50');
  expect(step.state).toBe('pending');
  w.bridge.invSynced=false;
  expect(w.setGoal({milestone:{slot:1,step:1,judgment:'够了'}})).toContain('未同步/50');
});
it('grounds an explicit current possession threshold without counting a past pickup or another inventory',async()=>{
  const {pickupRequirement}=await import('../core/goal-materials.ts');
  const registry={feather:{},arrow:{}};
  const g=goal({kind:null,text:'采集材料'},'背包有feather≥1');
  const step=g.plan.steps[0]!;
  step.do='击杀或收集羽毛';
  for(const judgment of ['背包有feather≥1','我的背包里现有 minecraft:feather >= 1','背包有羽毛至少1根','随身有 feather≥1']) {
    expect(pickupRequirement({...step,judgment},registry)).toEqual({item:'feather',required:1});
  }
  for(const judgment of ['背包曾有feather≥1','队友背包有feather≥1','仓库有feather≥1','背包没有feather≥1','背包有feather≥1或arrow≥1','背包有unknown_item≥1']) {
    expect(pickupRequirement({...step,judgment},registry)).toBeUndefined();
  }
  const needs=goalRequirements([g],id=>Object.hasOwn(registry,id),()=>undefined,[],[],registry);
  const stacks=[{name:'arrow',count:4}];
  expect(goalMaterialRows(needs,stacks,[])).toMatchObject([{item:'feather',required:1,carried:0,reserved:0}]);
  const bot={inventory:{items:()=>stacks},registry:{itemsByName:registry}};
  const w:any=Object.assign(Object.create(MinecraftWorld.prototype),{bridge:{bot,invSynced:true},
    blueprints:{list:()=>[]},goalTable:()=>({list:[g]})});
  const milestone={slot:1,step:1,judgment:'已经备齐'};
  expect(w.setGoal({milestone})).toContain('feather 随身实收 0/1');
  expect(step.state).toBe('pending');
  stacks.push({name:'feather',count:1});
  expect(goalMaterialRows(needs,stacks,[])).toMatchObject([{carried:1,reserved:1}]);
  w.bridge.invSynced=false;
  expect(w.setGoal({milestone})).toContain('未同步/1');
  expect(step.state).toBe('pending');
});

it('does not credit a stock receipt with box coordinates to a new-site visit',async()=>{
  const {recordGoalJudgment,goalPlanSummary,goalPlanDoneIssue,judgmentNeedsReview,reopenGoalJudgment}=await import('../core/goal-plan.ts');
  const visit=goal({kind:null,text:'survey'},'实到至少一处新地点并记录坐标；若有矿石记录位置').plan;
  visit.steps[0]!.do='探索河岸';
  visit.steps.push({...visit.steps[0]!,do:'取得纸张',judgment:'有取得物品的回执'});
  const receipt='从仓库大箱 [1,65,2] 实际取走纸×1，背包出现 paper×1';
  expect(recordGoalJudgment(visit,1,receipt,100)).toMatchObject({ok:false,incomplete:true,error:expect.stringContaining('取物')});
  expect(visit.steps[0]!.state).toBe('pending');
  const travel='抵达新地点 (12,65,9) 看见河滩，随后回到营地。';
  expect(recordGoalJudgment(visit,1,travel+receipt,101)).toMatchObject({ok:true});
  expect(recordGoalJudgment(visit,2,receipt,102)).toMatchObject({ok:true});
  // Rehydrate an older judgment without changing the evidence or losing later work.
  const old={...visit.steps[0]!,evidence:{judgedAt:100,note:receipt}};
  visit.steps[0]=old;
  const copy=structuredClone(visit);
  expect(judgmentNeedsReview(old)).toBe(true);
  expect(goalPlanSummary(visit).next).toBe(old);
  expect(goalPlanDoneIssue(visit)).toContain('reopen');
  expect(visit).toEqual(copy);
  expect(reopenGoalJudgment(visit,1)).toMatchObject({ok:true});
  expect(recordGoalJudgment(visit,1,travel,103)).toMatchObject({ok:true});
  expect(visit.steps[1]).toEqual(copy.steps[1]);
});

it('treats a storage checkpoint and visiting a newly found cache as distinct claims',async()=>{
  const {recordGoalJudgment}=await import('../core/goal-plan.ts');
  const stock=goal({},'坐标与存放位置明确，核对箱中物资').plan;
  expect(recordGoalJudgment(stock,1,'箱子 (4,64,6) 取出纸，背包新增 paper×1',1)).toMatchObject({ok:true});
  const visit=goal({},'到访新地点，记下坐标').plan;
  expect(recordGoalJudgment(visit,1,'发现新的遗迹并到访 (5,70,4)，从遗迹箱子取出纸',1)).toMatchObject({ok:true});
  const en=goal({},'Visit a new location and record its coordinates').plan;
  expect(recordGoalJudgment(en,1,'Withdrew one paper from chest (4,64,6)',1)).toMatchObject({ok:false,incomplete:true});
});

it('preserves a contradictory historical claim, excludes it from progress and reopens the correct prerequisite',async()=>{
  const {recordGoalJudgment,goalPlanSummary,goalPlanDoneIssue,reopenGoalJudgment}=await import('../core/goal-plan.ts');
  const g=goal({kind:null,text:'物资'},'羽毛数量达到50');
  const s=g.plan.steps[0]!;s.do='实际拾取羽毛至50根';
  g.plan.steps.push({...s,do:'与委托人当面交接',judgment:'对方确认收到'});
  const note='羽毛41根，距离50根差9根。已找到入口，需修理工具。';
  expect(recordGoalJudgment(g.plan,1,note,102)).toMatchObject({ok:false,incomplete:true});
  Object.assign(s,{state:'judged',evidence:{judgedAt:101,note},completedAt:101});
  expect(goalPlanSummary(g.plan)).toMatchObject({completed:0,next:s});
  expect(goalPlanDoneIssue(g.plan)).toContain('reopen');
  const registry={feather:{}};
  expect(goalRequirements([g],i=>i==='feather',()=>undefined,[],[],registry)).toMatchObject([{item:'feather',required:50}]);
  expect(s.evidence).toEqual({judgedAt:101,note});
  expect(reopenGoalJudgment(g.plan,1)).toMatchObject({ok:true});
  expect(recordGoalJudgment(g.plan,1,'羽毛41根，距离50根差9根。现已补齐羽毛50根',202)).toMatchObject({ok:true});
  expect(goalPlanSummary(g.plan)).toMatchObject({completed:1,next:{do:'与委托人当面交接'}});
  expect(goalRequirements([g],i=>i==='feather',()=>undefined,[],[],registry)).toEqual([]);
  expect(recordGoalJudgment(g.plan,2,'交接完毕，对方确认收到，背包为零',204)).toMatchObject({ok:true});
  expect(goalPlanDoneIssue(g.plan)).toBeNull();
});
it('does not infer a carried floor from other actors, storage, title text, groups or server counters',async()=>{
  const {pickupRequirement}=await import('../core/goal-materials.ts');
  const registry={feather:{}};
  const step=goal({},'羽毛数量达到50').plan.steps[0]!;
  for(const what of ['累计收集羽毛','采集队友缺少的羽毛','记录羽毛','仓库里凑齐羽毛','交付羽毛','拿到铁锭','收集羽毛并存箱']) {
    expect(pickupRequirement({...step,do:what},registry)).toBeUndefined();
  }
  for(const judgment of ['羽毛数量达到50组','羽毛50根', '羽毛数量达到50并交货','箱中羽毛数量达到50','任务进度≥50','羽毛≥0']) {
    expect(pickupRequirement({...step,do:'收集羽毛',judgment},registry)).toBeUndefined();
  }
  expect(pickupRequirement({...step,do:'补齐物资',judgment:'背包中 minecraft:feather >= 50'},registry)).toEqual({item:'feather',required:50});
  expect(pickupRequirement({...step,do:'拾取羽毛'},{})).toBeUndefined();
});

it('separates a handoff floor from the earlier inventory check, then releases it after delivery',async()=>{
  const {recordGoalJudgment,goalPlanSummary,goalPlanDoneIssue}=await import('../core/goal-plan.ts');
  const registry={feather:{}};
  const g=goal({kind:null,text:'交货，之前缺8根'},'羽毛达到约定数量并当面交接');
  const s=g.plan.steps[0]!;
  s.do='凑足50根羽毛后与 旅人 确认交付';
  const earlier=goal({slot:2},'背包中 feather >= 35');
  const needs=()=>goalRequirements([earlier,g],i=>i==='feather',()=>undefined,[],[],registry);
  expect(needs()).toMatchObject([{item:'feather',required:50}]);
  const wrong='仓库还有十六根。旅人离线，无法当面交接羽毛。改天再来。';
  expect(recordGoalJudgment(g.plan,1,wrong,110)).toMatchObject({ok:false,incomplete:true});
  const clone=structuredClone(g);
  Object.assign(clone.plan.steps[0]!,{state:'judged',completedAt:111,evidence:{judgedAt:111,note:wrong}});
  expect(goalPlanDoneIssue(clone.plan)).toContain('reopen');
  expect(goalPlanSummary(clone.plan).completed).toBe(0);
  expect(recordGoalJudgment(g.plan,1,'对方之前离线，回来后已当面交接，旅人确认收到50根羽毛。',120)).toMatchObject({ok:true});
  expect(needs()).toMatchObject([{item:'feather',required:35}]);
  expect(goalPlanDoneIssue(g.plan)).toBeNull();
});
it('never accepts an offline or merely attempted physical handover as a receipt',async()=>{
  const {recordGoalJudgment}=await import('../core/goal-plan.ts');
  for(const criterion of ['对方确认接收并交付完成','旅人确认并交接羽毛','羽毛已当面交接']) {
    const g=goal({kind:null},criterion);
    g.plan.steps[0]!.do='与旅人确认是否仍需羽毛并当面交接';
    for(const note of ['人不在线，无法当面交接','已丢在地上，未确认收到','等对方上线后再交付','已备齐，准备当面交付','对方尚未确认收到，等上线','我已发消息，等他来取','已交付，但对方没有收到']) {
      expect(recordGoalJudgment(g.plan,1,note,117),note).toMatchObject({ok:false,incomplete:true});
    }
    expect(recordGoalJudgment(g.plan,1,'亲自送达，旅人已签收',119)).toMatchObject({ok:true});
  }
  const survey=goal({kind:null},'询问能否当面交接并记录状态');
  survey.plan.steps[0]!.do='询问对方能否当面交接';
  expect(recordGoalJudgment(survey.plan,1,'当面交接须等下次上线，已记录',112)).toMatchObject({ok:true});
});

it('keeps historical personal totals separate from provenance and permits no cross-scope or fuzzy source nudge',()=>{
  const registry={torch:{},soul_torch:{}};
  const base=goal({status:'blocked',target:'minecraft:overworld',kind:null,blockerKind:'other',blockerReason:'尚未到达，火把来源受阻'},'背包火把 ≥12');
  const ctx:any={inventoryRegistry:registry,realm:'a',dimension:'minecraft:overworld',inventoryReady:()=>true,
    world:{inventory:()=>new Map([['torch',2]])}};
  const checks=heldInventoryChecks([base],ctx);
  expect(checks).toEqual([{slot:1,step:1,item:'torch',carried:2,required:12,missing:10}]);
  expect(heldSourceReview(base,checks)).toBe(checks[0]);
  for (const blockerReason of ['灵魂火把来源受阻','队友的火把来源受阻','不缺火把','火把已够','需要许可'])
    expect(heldSourceReview({...base,blockerReason},checks)).toBeUndefined();
  expect(heldSourceReview({...base,blockerKind:'access'},checks)).toBeUndefined();
  for (const other of [{status:'paused' as const},{target:'minecraft:alternate'},{evidenceScope:'attempt'},{blueprint:'design'}])
    expect(heldInventoryChecks([{...base,...other}],ctx)).toEqual([]);
  for(const judgment of ['箱中火把 >=12','队友背包火把 >=12','背包火把 >=12 或点亮四处','累计制作火把 ≥12','背包火把花 >=12','火把 >=12']) {
    const plan={steps:[{...base.plan.steps[0],judgment}]};
    expect(heldInventoryChecks([{...base,plan}],ctx)).toEqual([]);
  }
  expect(heldInventoryChecks([base],{...ctx,world:{inventory:()=>new Map(),inventoryReady:()=>false}})).toEqual([]);
});

it('reads exact quantity-first material names without inferring demand or bag count from the title',()=>{
  const goals=[goal({text:'补制图材料：找3根甘蔗',plan:{steps:[],readyAnnounced:false}})];
  const registry={sugar_cane:{},wheat:{}};
  for(const n of [0,2,7]){
    expect(goalStockReadings(goals,registry,new Map([['sugar_cane',n],['wheat',12]])))
      .toEqual([{item:'sugar_cane',carried:n,slots:[1]}]);
  }
  expect(goalStockReadings(goals,registry,undefined)).toEqual([]);
  expect(goalStockReadings(goals,{wheat:{}},new Map())).toEqual([]);
  expect(goalRequirements(goals,()=>true,()=>undefined)).toEqual([]);
});

it('renders a blocked stock claim from the bag without changing goals or material requirements', () => {
  const blocked = goal({ kind: null, text: '修补小径', status:'blocked', blockerReason:'泥土仅剩10个，先清包', plan:{steps:[]} });
  const other = goal({ slot:2, kind:null, text:'整理院子', status:'active', plan:{steps:[]} });
  const goals = [blocked, other];
  const saved = JSON.stringify(goals);
  const registry = { dirt:{}, stone:{} };
  for (const n of [10, 0, 4]) {
    const bag = new Map(n === 0 ? [] : [['dirt',n] as [string,number]]);
    const rows = goalStockReadings(goals, registry, bag, 'display');
    expect(rows).toEqual([{ item:'dirt', carried:n, slots:[1], blockerSlots:[1] }]);
    const view = stockTitleView(goals, rows);
    expect(view(blocked).blockerReason).toBe(`随身泥土×${n}；受阻时：泥土仅剩10个，先清包`);
    expect(view(other)).toBe(other);
    expect(goalStockReadings(goals, registry, bag)).toEqual([]);
    expect(goalRequirements(goals, () => true, () => undefined)).toEqual([]);
  }
  expect(JSON.stringify(goals)).toBe(saved);
});

it('keeps a numeric blocker historical if inventory is unknown, and never fabricates a missing count', () => {
  const g = goal({kind:null, text:'修补小径', status:'blocked', blockerReason:'dirt × 12', plan:{steps:[]}});
  const scope={ dirt:{} };
  expect(goalStockReadings([g],scope,undefined,'display')).toEqual([]);
  expect(stockTitleView([g],[])(g).blockerReason).toBe('受阻时：dirt × 12');
  expect(goalStockReadings([{...g,status:'paused'}],scope,new Map(),'display')).toEqual([]);
  expect(goalStockReadings([{...g,status:'active'}],scope,new Map(),'display')).toEqual([]);
  expect(goalStockReadings([{...g,blockerReason:'神秘泥土99'}],scope,new Map(),'display')).toEqual([]);
  expect(goalStockReadings([{...g,blockerReason:'在 Y=76 等候'}],scope,new Map(),'display')).toEqual([]);
});

it('uses fresh stock in read-only goal views while refusing to drive gathering from a narrative', () => {
  const g=goal({kind:null, text:'修补小径', status:'blocked', blockerReason:'泥土只剩8个', plan:{steps:[]}});
  let ready = true;
  const world = Object.assign(Object.create(MinecraftWorld.prototype), {
    bridge:{bot:{registry:{itemsByName:{dirt:{}}},inventory:{selectedItem:null}}},
    goals:()=>({list:[g]}),
    goalInventoryContext:()=>({inventoryReady:()=>ready,world:{inventoryReady:()=>ready,inventory:()=>new Map()}}),
  });
  expect(world.displayGoals([g])[0].blockerReason).toContain('随身泥土×0');
  expect(world.missingGoalStock()).toEqual([]);
  world.bridge.bot.inventory.selectedItem={name:'dirt',count:2};
  expect(world.displayGoals([g])[0].blockerReason).not.toContain('随身');
  world.bridge.bot.inventory.selectedItem=null;
  ready=false;
  expect(world.displayGoals([g])[0].blockerReason).not.toContain('随身');
  expect(g.blockerReason).toBe('泥土只剩8个');
});

it('never borrows a shorter material name or a count from another slot in a blocker', () => {
  const a = goal({slot:1, text:'stone × 2', status:'blocked', blockerReason:'cobblestone × 4', plan:{steps:[]}});
  const b = goal({slot:2, text:'修路', status:'blocked', blockerReason:'stone × 5', plan:{steps:[]}});
  const rows = goalStockReadings([a,b],{stone:{},cobblestone:{}},new Map([['stone',7]]),'display');
  const view = stockTitleView([a,b], rows);
  expect(view(a).blockerReason).toBe('随身圆石×0；受阻时：cobblestone × 4');
  expect(view(b).blockerReason).toBe('随身石头×7；受阻时：stone × 5');
});

it('keeps verified fractions ahead of old counts and never parses them as historic stock', () => {
  const registry={ feather:{},dirt:{} };
  const carried=new Map([['feather',1],['dirt',4]]);
  const ctx={realm:'home',dimension:'minecraft:overworld',inventoryRegistry:registry,
    inventoryReady:()=>true,world:{inventoryReady:()=>true,inventory:()=>carried}};
  for (const reason of ['羽毛来源受阻','羽毛仅剩3，泥土仅剩8']) {
    const g=goal({kind:null,text:'补充行装',status:'blocked',blockerReason:reason},'背包羽毛 ≥12');
    const projected=goalInventoryView([g],ctx as any);
    const rows=goalStockReadings(projected,registry,carried,'display');
    const line=stockTitleView(projected,rows)(projected[0]!).blockerReason;
    expect(line).toBe('随身羽毛1/12差11'+(reason.includes('泥土')?'，随身泥土×4':'')+'；受阻时：'+reason);
    if (!reason.includes('泥土')) expect(rows.some(r=>r.blockerSlots?.length)).toBe(false);
    expect(g.blockerReason).toBe(reason);
  }
});

it('shows live carried stock before a placement claim, without treating its quantity as a requirement',()=>{
  const g=goal({text:'材料已备齐，先补边线，再铺37块枯叶，最后核对净空',status:'active',kind:null,plan:{steps:[]}});
  const copy=structuredClone(g), reg={leaf_litter:{},oak_leaves:{},dirt:{}};
  for (const n of [0,17,42,0]) {
    const bag=new Map([['oak_leaves',4],['dirt',119]]);
    if(n)bag.set('leaf_litter',n);
    const readings=goalStockReadings([g],reg,bag,'display');
    expect(readings).toMatchObject([{item:'leaf_litter',carried:n,slots:[1]}]);
    expect(stockTitleView([g],readings)(g).text).toBe('随身leaf_litter×'+n+'；登记时：'+g.text);
    expect(goalStockReadings([g],reg,bag)).toEqual([]);
    expect(goalRequirements([g],()=>true,()=>undefined)).toEqual([]);
    expect(g).toEqual(copy);
  }
});

it('restricts quantity-first placement labels to the exact registry item and its own goal',()=>{
  const a=goal({text:'屋面：再铺 37 块落叶',plan:{steps:[]}}), b=goal({slot:2,text:'院落：放置2支火把，铺3块圆石',plan:{steps:[]}});
  const reg={leaf_litter:{},oak_leaves:{},torch:{},soul_torch:{},cobblestone:{}};
  const bag=new Map([['leaf_litter',2],['oak_leaves',18],['soul_torch',4],['cobblestone',8]]);
  const goals=[a,b],rows=goalStockReadings(goals,reg,bag,'display'),view=stockTitleView(goals,rows);
  expect(view(a).text).toBe('随身leaf_litter×2；登记时：'+a.text);
  expect(view(b).text).toBe('随身火把×0、圆石×8；登记时：'+b.text);
  expect(goalStockReadings([a],{oak_leaves:{}},bag,'display')).toEqual([]);
  expect(goalStockReadings(goals,reg,undefined,'display')).toEqual([]);
  expect(goalStockReadings([{...a,status:'paused'}],reg,bag,'display')).toEqual([]);
  expect(goalStockReadings([a],reg,new Map([['leaf_litter',-1]]),'display')).toEqual([]);
});

it('does not turn dimensions, speculation, third party or partial labels into placement stock',()=>{
  const reg={leaf_litter:{},oak_leaves:{},torch:{},dirt:{}};
  for(const text of ['铺7×8层枯叶','铺37块枯叶堆','不铺37块枯叶','帮手铺37块枯叶','队友：放2支火把','如果有空，再放2支火把','放2支火把？','上次放了2支火把','铺37块枯树叶','箱里有3块泥土','再铺37块枯叶或泥土','小径：'.padStart(634,'路')+'铺37块枯叶堆']) {
    const g=goal({text,kind:null,plan:{steps:[]}});
    expect(goalStockReadings([g],reg,new Map(),'display'),text).toEqual([]);
  }
});

it('warns about carried ingredients named only in pending work without confusing stock with a requirement',()=>{
  const registry=Object.fromEntries(['stick','lever','redstone','cobblestone','oak_log','torch','redstone_torch','dirt'].map(id=>[id,{}]));
  const bag=new Map([['stick',4],['redstone',8],['oak_log',2],['dirt',9],['torch',1]]);
  const steps=['找到橡木原木并砍成木板做木棍','用木棍和圆石合成拉杆','把红石粉接到工地现有机关','安装红石火把']
    .map(action=>({do:action,judgment:'现场检查',state:'pending' as const,verify:null,evidence:null,completedAt:null}));
  const g=goal({slot:3,kind:'build',status:'active',text:'曾有泥土×500，旧库存红石粉×90'});
  g.plan.steps=steps;
  const before=structuredClone(g);
  const mentions=pendingTransferReview([g],'minecraft:overworld',registry,bag);
  expect(mentions).toEqual([{item:'oak_log',carried:2,slot:3},{item:'stick',carried:4,slot:3},{item:'redstone',carried:8,slot:3}]);
  expect(goalRequirements([g],id=>Object.hasOwn(registry,id),()=>undefined,[],[],registry,'reserve')).toEqual([]);
  expect(g).toEqual(before);
  expect(pendingTransferReview([g],'minecraft:overworld',registry,new Map())).toEqual([]);
});

it('ignores stale, unrelated, cross-world or intentional deposit instructions and never combines partial names',()=>{
  const registry={stick:{},lever:{},stone:{}}, bag=new Map([['stick',4],['stone',2]]);
  const g=goal({status:'active',text:'用木棍合成拉杆'});
  const pending=g.plan.steps[0]!;
  pending.do='craft lever from minecraft:stick.';
  const review=(overrides:Partial<MinecraftGoal>={})=>pendingTransferReview([{...g,...overrides}],'minecraft:overworld',registry,bag);
  expect(review()).toEqual([{item:'stick',carried:4,slot:1}]);
  for(const state of ['paused','blocked'] as const)expect(review({status:state})).toEqual([]);
  expect(review({recheckHold:true})).toEqual([]);
  expect(review({signAnchor:{x:0,y:1,z:2,dimension:'minecraft:world_other'}})).toEqual([]);
  const done=structuredClone(g);
  done.plan.steps[0]!.state='verified';
  expect(review(done)).toEqual([]);
  g.plan.steps.push({...pending,verify:[{source:'path',dimension:'minecraft:other'} as any]});
  expect(review()).toEqual([]);
  g.plan.steps.pop();
  for (const doText of ['存入用于合成的木棍','deposit stick and craft lever','craft a mod:stick','craft cobblestone','无需木棍，制作拉杆','查看背包']) {
    pending.do=doText;
    expect(review()).toEqual([]);
  }
});

it('publishes pending transfer review only with the latest local, qualified inventory and an open goal',()=>{
  const g=goal({status:'active'});
  g.plan.steps[0]!.do='用木棍合成拉杆';
  const ctx:any={dimension:'minecraft:overworld',inventoryReady:()=>true,world:{inventory:()=>new Map([['stick',4]])},eligibleStock:new Map([['stick',2]])};
  const bot:any={inventory:{},registry:{itemsByName:{stick:{}}}};
  const w:any=Object.assign(Object.create(MinecraftWorld.prototype),{bridge:{bot},goalInventoryContext:()=>ctx,goals:()=>({list:[g]})});
  expect(w.reviewBulkTransfer()).toEqual([{item:'stick',carried:2,slot:1}]);
  bot.inventory.selectedItem={name:'stick'};
  expect(w.reviewBulkTransfer()).toEqual([]);
  bot.inventory.selectedItem=null;
  w.extensionOtherAssignment=()=>true;
  expect(w.reviewBulkTransfer()).toEqual([]);
  w.extensionOtherAssignment=undefined;
  ctx.inventoryReady=()=>false;
  expect(w.reviewBulkTransfer()).toEqual([]);
  w.goalInventoryContext=()=>undefined;
  expect(w.reviewBulkTransfer()).toEqual([]);
});

it('heads the goal with a pending deliverable already in the bag even without a numeric criterion',()=>{
  const g=goal({status:'active',kind:null,text:'制作并安装开关，出发时随身无拉杆'},'安装后核对通断');
  g.plan.steps[0]!.do='合成并安装拉杆';
  const bag=new Map([['lever',1]]);
  const ctx={dimension:'minecraft:overworld',inventoryReady:()=>true,world:{inventory:()=>bag}};
  const w:any=Object.assign(Object.create(MinecraftWorld.prototype),{
    bridge:{bot:{inventory:{},registry:{itemsByName:{lever:{}}}}},goalInventoryContext:()=>ctx,
    goals:()=>({list:[g]}),
  });
  const before=structuredClone(g);
  expect(w.displayGoals([g])[0].text).toBe('随身拉杆×1；登记时：'+g.text);
  expect(w.liveGoalStock([g])).toEqual([]);
  expect(w.liveGoalStock([g],'display')).toEqual([]);
  expect(w.missingGoalStock()).toEqual([]);
  expect(g).toEqual(before);
  bag.set('lever',2);
  expect(w.displayGoals([g])[0].text).toContain('随身拉杆×2');
  bag.clear();
  expect(w.displayGoals([g])[0].text).toBe(g.text);
  expect(g.plan.steps[0]!.state).toBe('pending');
});

it('uses one scoped reading per view, never leaking a later step across slots or worlds',()=>{
  const make=(slot:number)=>goal({slot,status:'active',kind:null,text:'安装开关，昨天随身木棍×2，手里无拉杆'},'通断实测');
  const a=make(1),b=make(2),c=make(3);
  for(const g of [a,b,c])g.plan.steps[0]!.do='合成并安装拉杆';
  b.plan.steps[0]!.do='检查线路';
  let reads=0;
  const ctx:any={dimension:'minecraft:overworld',inventoryReady:()=>true,world:{inventory:()=>{reads++;return new Map([['lever',2],['stick',5]])}}};
  const bot:any={inventory:{},registry:{itemsByName:{lever:{},stick:{}}}};
  const w:any=Object.assign(Object.create(MinecraftWorld.prototype),{
    bridge:{bot},goalInventoryContext:()=>ctx,
  });
  const slots=()=>w.displayGoals([a,b,c]).map((v:MinecraftGoal)=>v.text);
  const first=slots();
  expect(reads).toBe(1);
  expect(first[0]).toMatch(/^随身拉杆×2、木棍×5；登记时/u);
  expect(first[1]).not.toContain('拉杆×');
  expect(first[2]).toBe(first[0]);
  ctx.eligibleStock=new Map([['lever',1]]);
  expect(slots()[0]).toContain('随身拉杆符合条件×1');
  w.extensionOtherAssignment=()=>true;
  expect(slots()[0]).not.toContain('拉杆符合条件×');
  w.extensionOtherAssignment=undefined;
  bot.inventory.selectedItem={name:'lever'};
  expect(slots()[0]).toBe(a.text);
  bot.inventory.selectedItem=null;
  ctx.inventoryReady=()=>false;
  expect(slots()[0]).toBe(a.text);
  ctx.inventoryReady=()=>true;
  a.signAnchor={x:7,y:0,z:3,dimension:'minecraft:other'};
  expect(slots()[0]).not.toContain('拉杆符合条件×');
});
