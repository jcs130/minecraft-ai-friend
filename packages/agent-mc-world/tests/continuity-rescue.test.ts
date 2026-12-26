import { afterEach, expect, it, vi } from 'vitest';
import { registerMealExclusion, routineMeal } from '../core/auto-meal.ts';
import { edibleInBag } from '../core/precheck.ts';
import { containerStacks } from '../core/containers.ts';
import { findNearbyFoodChests } from '../core/chests.ts';
import { emergencyRations, emergencyTakeGuard } from '../core/emergency-supply.ts';
import { mealStillNeeded } from '../core/auto-meal.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { recordLocalStall } from '../core/travel.ts';
import { dropCapacityIssue } from '../core/placement.ts';
import { skillPickup } from '../core/skills-container.ts';
import { methodHarness } from './method-harness.ts';

const closes: (()=>void)[]=[];
it('stops a zero-progress two-leg repeat before queuing, until the departure actually changes',()=>{
  const {exec,bot}=rig();
  bot.entity.onGround=true;
  const to={x:28,z:11};
  const route:any=[{skill:'goto',at:[28,64,11]},{skill:'goto',at:[40,64,16]}];
  recordLocalStall(bot,to); recordLocalStall(bot,to);
  expect(exec.submitDetailed(route,'now').rejection?.rule).toBe('navigation.stalled-departure');
  expect(exec.status().running).toBeNull();
  expect((exec as any).immediateDepartureNote([{skill:'goto',at:[-20,64,-10]}],'now')).toBeNull();
  expect((exec as any).immediateDepartureNote([{...route[0],dryRun:true}],'now')).toBeNull();
  bot.entity.position.x+=2;
  expect((exec as any).immediateDepartureNote(route,'now')).toBeNull();
});
it('rejects phantom emergency food before a takeover and permits acquisition first',()=>{
  const {exec,bot,bag}=rig();
  bot.food=5;
  const eat:any={skill:'eat',item:'golden_apple'};
  expect(exec.submitDetailed([eat],'now').rejection?.rule).toBe('eat.missingItem');
  expect((exec as any).impossibleMealNote([{skill:'take',item:'golden_apple'},eat],'now')).toBeNull();
  bag.push({name:'golden_apple',count:1});
  expect((exec as any).impossibleMealNote([eat],'now')).toBeNull();
});
afterEach(()=>{ for(const close of closes.splice(0)) close(); vi.useRealTimers(); });
function rig() {
  const h=methodHarness('1.21.1');
  closes.push(h.close);
  const w=h.world as any, bot=h.bot as any;
  installWorldIdentity(bot);
  bot._client.emit('login',{worldName:'minecraft:overworld'});
  w.goalLoadedRealm=w.realmKey();
  const bag:{name:string;count:number}[]=[];
  bot.inventory.items=()=>bag.filter(s=>s.count>0);
  const call=(name:string,args:any)=>w.tools().find((t:any)=>t.name===name).handler(args,{role:'test',log:h.host.log,round:1});
  const goal=(args:any)=>call('mc_goal',args);
  return {...h,w,bot,bag,call,goal};
}
const add={add:{kind:'gather',text:'备足木板再施工',plan:[
  {do:'备齐木板',verify:{source:'inventory',item:'oak_planks',count:'>=8'}},
  {do:'加盖',judgment:'屋顶验收'}
]}};
const block={block:{slot:1,reason:'尚需补齐',kind:'material_shortage'}};
it('advertises structured shortage and distinct non-supply blockers to every host',()=>{
  const {w}=rig();
  const decl=w.tools().find((tool:any)=>tool.name==='mc_goal');
  expect(decl.parameters.properties.block.properties.kind.enum).toEqual(['material_shortage','access','dependency','other']);
});
it('reserves a blocked supply target, requires live inventory, and resumes once without completing or replaying it',async()=>{
  const {w,bag,goal,exec}=rig();
  bag.push({name:'oak_planks',count:2});
  w.recentMaterialStock=()=>[{source:'private',item:'oak_planks',count:6,checkedAt:Date.now()}];
  await goal(add);
  expect((await goal({drop:{slot:1,expectedRevision:1,reason:'换个方向'}})).failed).toBe(true);
  expect((await goal(block)).failed).not.toBe(true);
  expect(w.reservedGoalMaterials()[0]).toMatchObject({reserved:2,required:8});
  const table=w.goalTable();
  expect(table.list[0].materialHold.bill).toEqual([{item:'oak_planks',required:8}]);
  table.list=w.goalCheckpoints.load(w.goalCheckpointScope());
  w.publishGoalPlanEdges('debounce');
  expect(table.list[0].status).toBe('blocked');
  bag[0].count=8;
  w.bridge.invSynced=false;
  w.publishGoalPlanEdges('debounce');
  expect(table.list[0].status).toBe('blocked');
  w.bridge.invSynced=true;
  w.publishGoalPlanEdges('debounce');
  expect(table.list[0]).toMatchObject({status:'active',slot:1});
  expect(table.list[0].materialHold).toBeUndefined();
  expect(w.resumeSuppliedGoals()).toEqual([]);
  expect(w.goalCheckpoints.load(w.goalCheckpointScope())[0].status).toBe('active');
  expect(exec.status().running).toBeNull();
});
it.each(['access','dependency','other','pause','revise'])('stock never clears an unrelated %s hold',async(kind)=>{
  const {w,bag,goal}=rig();
  await goal(add);
  await goal({block:{...block.block,kind:['pause','revise'].includes(kind)?'material_shortage':kind}});
  if(kind==='pause')await goal({pause:1});
  if(kind==='revise')await goal({revise:{slot:1,expectedRevision:1,text:'修订木板目标',plan:add.add.plan}});
  bag.push({name:'oak_planks',count:8});
  expect(w.resumeSuppliedGoals()).toEqual([]);
  expect(w.goalTable().list[0].status).toBe(kind==='pause'?'paused':'blocked');
});
it('keeps goal food for later when a spare is available, but avoids starving for a reservation',()=>{
  const {bot,bag}=rig();
  const reserved=new Map([['cooked_beef',1]]);
  bag.push({name:'cooked_beef',count:1},{name:'bread',count:1});
  bot.food=10;
  expect(routineMeal(bot,false,reserved)).toBe('bread');
  bag.pop();
  expect(routineMeal(bot,false,reserved)).toBeNull();
  bot.food=0;
  expect(routineMeal(bot,false,reserved)).toBe('cooked_beef');
});
it('uses actual max health, 17 food and native checkpoint revalidation',()=>{
  const {w,bot,bag,exec}=rig();
  bot.entity.attributes={'minecraft:generic.max_health':{value:90,modifiers:[]}};
  bot.food=17;bot.health=26;bag.push({name:'bread',count:2});
  const submit=vi.spyOn(exec,'submitDetailed').mockReturnValue({accepted:true,receipt:'ok'} as any);
  w.autoEatTick(bot);
  expect(submit).toHaveBeenCalledTimes(1);
  const step=submit.mock.calls[0][0][0];
  expect(mealStillNeeded(step)).toBe(true);
  bot.food=18;
  expect(mealStillNeeded(step)).toBe(false);
});
it('never scavenges unowned, stale, relocated, other-world, remote, double or hazardous storage',()=>{
  const {bot}=rig(), now=Date.now();
  const s={owner:'self',name:'chest',realm:'a',dimension:'overworld',slots:27,x:0,y:64,z:2,placedAt:now-200,observedAt:now,
    items:[{name:'bread',count:1},{name:'pufferfish',count:1},{name:'golden_apple',count:1}]};
  const lookup=(delta:any,reserve=new Set<string>())=>emergencyRations([{...s,...delta}],'a','overworld',now,
    bot.entity.position,bot.registry.foodsByName,reserve);
  expect(lookup({}).map(x=>x.item)).toEqual(['bread']);
  for(const delta of [{owner:'shared'},{owner:'unknown'},{placedAt:undefined},{placedAt:now+1},{realm:'b'},{dimension:'other'},
    {observedAt:now-700000},{x:6},{partner:{}},{slots:54},{name:'trapped_chest'}]) expect(lookup(delta)).toEqual([]);
  expect(lookup({},new Set(['bread']))).toEqual([]);
});
it('uses one guarded take before eat, without travel, and invalidates it on world change',()=>{
  const {w,bot,exec,set}=rig();
  bot.food=2;
  set(1,64,0,'barrel');
  const book=w.chestBook(), p={x:1,y:64,z:0};
  book.remember('overworld',p,[{name:'bread',count:2}],1,27,'barrel',{owner:'self'});
  book.get('overworld',p).placedAt=Date.now()-2;
  const submit=vi.spyOn(exec,'submitDetailed').mockReturnValue({accepted:true,receipt:'ok'} as any);
  w.autoEatTick(bot);
  expect(submit).toHaveBeenCalledTimes(1);
  const steps=submit.mock.calls[0][0];
  expect(steps).toEqual([{skill:'take',item:'bread',count:1,at:[1,64,0]},{skill:'eat',item:'bread',needs:[1]}]);
  expect(emergencyTakeGuard(steps[0])?.()).toBe(true);
  w.connectionGeneration++;
  expect(emergencyTakeGuard(steps[0])?.()).toBe(false);
});
it('coalesces now and unfinished suffix requests by original identity and keeps explicit stop available',async()=>{
  const {exec,call}=rig(), now=Date.now();
  const steps=[{skill:'goto',at:[5,64,6]},{skill:'use',at:[5,63,6]},{skill:'observe',mode:'voxels',bounds:[-1,-1,-1,1,1,1]}];
  const active={id:93,escape:{active:false},steps,stepIndex:0,startedAt:now,stepStartedAt:now,count:0,flag:{aborted:false,by:null,controller:new AbortController()}};
  (exec as any).task=active;
  try {
    const next=[...steps.slice(0,2),{...steps[2],bounds:[-2,-1,-2,2,1,2]}];
    const repeat=exec.submitDetailed(next as any,'now');
    expect(repeat.rejection).toMatchObject({sameAction:true,existingTask:{id:93,phase:'running'}});
    expect(active.flag.aborted).toBe(false);
    active.stepIndex=1;
    const response=await call('mc_do',{steps:next.slice(1),queue:'now'});
    expect(response.failed).not.toBe(true);
    expect(response.data).toMatchObject({taskId:93,reused:true,dispatched:false,goal_completed:false});
    expect(exec.status().waiting).toHaveLength(0);
    expect((exec as any).duplicatePendingNote([{skill:'flee'}],'now')).toBeNull();
    expect((exec as any).duplicatePendingNote([{skill:'use',at:[6,63,6]}],'now')).toBeNull();
  } finally { (exec as any).task=null; }
});

it.each([['缺少六块橡木板',true],['材料不足且没有施工权限',false],['不缺木板，等队友',false]] as const)('inferred shortage %s still needs specific inventory evidence',async(reason,resumes)=>{
  const {w,bag,goal}=rig();
  bag.push({name:'oak_planks',count:2});
  await goal(add);
  await goal({block:{slot:1,reason}});
  w.publishGoalPlanEdges('debounce');
  expect(w.goalTable().list[0].status).toBe('blocked');
  bag[0].count=8;
  w.publishGoalPlanEdges('debounce');
  expect(w.goalTable().list[0].status).toBe(resumes?'active':'blocked');
});
it('rejects a missing meal at ordinary hunger, allowing a supply step first',()=>{
  const {exec,bot}=rig(); bot.food=14;
  expect(exec.submitDetailed([{skill:'eat',item:'bread'}] as any,'now').rejection?.rule).toBe('eat.missingItem');
  expect((exec as any).impossibleMealNote([{skill:'take',item:'bread'},{skill:'eat',item:'bread'}],'now')).toBeNull();
});

it('refuses the very first approach/open if the requested deposit would consume a live goal reserve', async()=>{
  const {exec,bag,goal,w}=rig();
  (exec as any).opts.materialFloor=(item:string)=>w.reservedGoalMaterials().find((r:any)=>r.item===item)?.required??0;
  bag.push({name:'oak_planks',count:9});
  const submit=await goal({add:{...add.add,plan:[{do:'选址',judgment:'确认空地'},...add.add.plan]}});
  expect(submit.failed).not.toBe(true);
  expect(w.reservedGoalMaterials()[0],JSON.stringify(w.goalTable().list)).toMatchObject({item:'oak_planks',required:8});
  const stow={skill:'stow',item:'oak_planks',count:2};
  const open={skill:'use',at:[10,66,3]};
  const travel={skill:'goto',at:[8,66,3]};
  for (const route of [[stow],[open,stow],[travel,stow],[travel,open,stow]]) {
    const res=exec.submitDetailed(route as any,'now');
    expect(res.rejection?.rule,res.receipt).toBe('stow.goalReserve');
    expect(res.receipt).toMatch(/最多移出 1 个/);
    expect(exec.status().running).toBeNull();
  }
  bag[0].count=8;
  expect(exec.submitDetailed([open,stow] as any,'now').receipt).toContain('全部保留');
  bag[0].count=10;
  expect(exec.submitDetailed([open,stow] as any,'now').accepted).toBe(true);
});

it('defers reserve checks if a producer, change of realm, pending cursor or a selective operation can change what is available',()=>{
  const {exec,bag,bot}=rig();
  bag.push({name:'oak_planks',count:8});
  const e=exec as any;
  e.opts.materialFloor=()=>8;
  const stow={skill:'stow',item:'oak_planks',count:1};
  const issue=(...steps:any[])=>e.reservedStowNote(steps,'now');
  expect(issue(stow)).toMatch(/全部保留/);
  expect(issue({skill:'take',count:8,item:'oak_planks'},stow)).toBeNull();
  expect(issue({skill:'server_travel'},stow)).toBeNull();
  expect(issue({skill:'use',at:[10,66,3],item:'bundle'},stow)).toBeNull();
  expect(issue({...stow,pick:'named'})).toBeNull();
  bot.inventory.selectedItem={name:'oak_planks',count:12};
  expect(issue(stow)).toBeNull();
});

it('does not book a completed action for a full, idle player asking for a normal meal',async()=>{
  const {exec,bag,bot,call}=rig();
  bot.food=20;
  bag.push({name:'bread',count:3});
  for(const queue of [undefined,'now']) {
    const result=await call('mc_do',{steps:[{skill:'eat',item:'bread'}],...(queue?{queue}:{})});
    expect(result.data).toMatchObject({reason:'already_full',executed:false,retryable:false});
    expect(result.meta.admission.dispatched).toBe(false);
    expect(exec.status().running).toBeNull();
  }
});

it('shows current carried numbers in compact handoff and a denied closure without changing the saved title',async()=>{
  const {w,bag,goal}=rig();
  bag.push({name:'oak_planks',count:2});
  const label='交付木板，身上橡木木板6块，差2';
  await goal({add:{...add.add,text:label}});
  const table=w.goalTable();
  expect(w.displayGoals(table.list)[0].text).toContain('随身橡木木板×2');
  const refused=await goal({done:1});
  expect(refused.text).toContain('oak_planks 2/8 缺6');
  expect(refused.data.unmetInventory).toEqual([{item:'oak_planks',carried:2,required:8,missing:6}]);
  expect(table.list[0].text).toBe(label);
  bag[0].count=3;
  expect(w.displayGoals(table.list)[0].text).toContain('随身橡木木板×3');
  w.bridge.invSynced=false;
  expect(w.displayGoals(table.list)[0].text).toBe(label);
  expect((await goal({done:1})).data.unmetInventory).toBeUndefined();
});

it('uses one count per stack and rejects a miscount presented as measured progress, not future targets',async()=>{
  const {w,bot,bag,goal}=rig();
  const pieces=[64,64,64,64,64,64,14];
  const slots:any[]=Array(46).fill(null);
  for(const [index,count] of pieces.entries()){
    const it={name:'bone',count};bag.push(it);slots[index===6?36:index+9]=it;
  }
  slots[8]=slots[45]={name:'bone',count:12};
  const {inventorySlotReadout}=await import('../core/readouts.ts');
  const read=inventorySlotReadout(slots,undefined,bot.registry);
  expect(read.multiStackTotals).toEqual({bone:{count:398,stacks:7}});
  expect(inventorySlotReadout(slots,'apple',bot.registry)).not.toHaveProperty('multiStackTotals');
  const plan=(n:number)=>[{do:'清点骨头',verify:{source:'inventory',item:'bone',count:'>='+n}}];
  await goal({add:{kind:'gather',text:'需要骨头500根',plan:plan(500)}});
  const propose=(text:string)=>goal({revise:{slot:1,expectedRevision:1,text,plan:plan(399),reason:'重新清点'}});
  const conflict=await propose('供料：20:25 清点随身骨头 399 根（6组各64+14=399），距500差101。');
  expect(conflict.feedback.code).toBe('stock_claim_mismatch');
  expect(conflict.data).toMatchObject({changed:false,stock:{item:'bone',carried:398,claimed:399}});
  expect(w.goalTable().list[0].revision).toBe(1);
  const report=await goal({milestone:{slot:1,step:1,judgment:'够了'}});
  expect(report.data.unmetInventory).toEqual([{item:'bone',carried:398,required:500,missing:102}]);
  await propose('上次清点随身骨头399根，这次要先补到399根');
  expect(w.goalTable().list[0].revision).toBe(2);
});

it('refuses a non-food variant before replacing a task, but a plain same-id stack is edible',()=>{
  const {bot,bag,exec}=rig();
  bot.food=13;
  const trophy={name:'cod',count:3,tag:'collectible'};
  registerMealExclusion(bot,x=>x===trophy);
  bag.push(trophy);
  const eat={skill:'eat',item:'cod'} as const;
  for (const confirm of [false,true]) {
    const result=exec.submitDetailed([{...eat,confirm}],'now');
    expect(result.accepted).toBe(false);
    expect(result.rejection?.rule).toBe('eat.unavailable');
    expect(result.receipt).not.toMatch(/已知附近容器|可直接同批/);
  }
  expect(exec.status().running).toBeNull();
  expect(edibleInBag(bot)).toContain('不可食用');
  expect((exec as any).impossibleMealNote([{skill:'take',item:'cod'},eat],'now')).toBeNull();
  bag.push({name:'cod',count:1});
  expect((exec as any).impossibleMealNote([eat],'now')).toBeNull();
  expect(edibleInBag(bot)).toContain('能吃的有:生鳕鱼(cod)×1');
  expect(routineMeal(bot)).toBe('cod');
});

it('preserves ordinary food and suppresses trophy-only or unclassified named chest leads and rescue takes',()=>{
  const {bot}=rig(),now=Date.now();
  const trophy={name:'cod',count:3,tag:'collectible'},plain={name:'cod',count:1};
  registerMealExclusion(bot,x=>x===trophy);
  const snapshot=containerStacks({containerItems:()=>[plain,trophy]},null,bot);
  expect(snapshot.items).toHaveLength(2);
  expect(JSON.stringify(snapshot)).not.toContain('collectible');
  const row={owner:'self',name:'chest',realm:'a',dimension:'overworld',slots:27,x:0,y:64,z:2,
    placedAt:now-200,observedAt:now,usedSlots:2,items:snapshot.items};
  const historical=(items:any[])=>findNearbyFoodChests([{...row,items} as any],bot.registry.foodsByName,bot.entity.position).texts.join('');
  const rescue=(items:any[])=>emergencyRations([{...row,items} as any],'a','overworld',now,
    bot.entity.position,bot.registry.foodsByName,new Set());
  expect(historical(row.items)).toContain('cod×1');
  expect(rescue(row.items)).toEqual([]);
  for(const item of [snapshot.items[1],{...plain,displayName:'Prize'}]){
    expect(historical([item])).toBe('');
    expect(rescue([item])).toEqual([]);
  }
  expect(rescue([plain])).toHaveLength(1);
});

it('checks actual stack room before admission, without rejecting stow then collect or uncertain inventory',()=>{
  const {exec,bag,bot}=rig();
  const collect={skill:'collect',block:'oak_log',count:1} as const;
  const pickup={skill:'pickup',item:'oak_log'} as const;
  bag.push(...Array.from({length:36},()=>({name:'dirt',count:64})));
  for (const move of [collect,pickup]) {
    const result=exec.submitDetailed([move],'now');
    expect(result.accepted).toBe(false);
    expect(result.rejection?.rule).toBe('inventory.drop-capacity');
    expect(result.receipt).toContain('36/36');
    expect((exec as any).impossibleDropNote([{skill:'stow',item:'dirt'},move],'now')).toBeNull();
  }
  expect(exec.status().running).toBeNull();
  expect(dropCapacityIssue(bot,['oak_log'],()=>false)).toBeNull();
  bag[1]={name:'ender_pearl',count:16};
  expect(dropCapacityIssue(bot,['ender_pearl'])).toContain('36/36');
  bag[2]={name:'oak_log',count:63};
  expect((exec as any).impossibleDropNote([collect],'now')).toBeNull();
  expect((exec as any).impossibleDropNote([pickup],'now')).toBeNull();
  expect((exec as any).impossibleDropNote([{...collect,block:'log'}],'now')).toBeNull();
  expect(dropCapacityIssue(bot,['birch_log'])).toContain('36/36');
  bag.pop();
  expect(dropCapacityIssue(bot,['birch_log'])).toBeNull();
});

it('does not chase a dropped item which the pack cannot receive',async()=>{
  const {bag,bot}=rig();
  bag.push(...Array.from({length:36},()=>({name:'dirt',count:64})));
  bot.entities[8]={name:'item',position:bot.entity.position.offset(2,0,0),getDroppedItem:()=>({name:'oak_log',count:1})};
  await expect(skillPickup(bot,{aborted:()=>false} as any)).rejects.toThrow('36/36');
});

it('reports the exact missing judgment without auto-completing it or restarting the task',async()=>{
  const {goal,w}=rig();
  await goal({add:{text:'核对成品',plan:[{do:'复核装置',judgment:'现场输出回读'}]}});
  const result=await goal({done:1});
  expect(result.text).toContain('现场输出回读');
  expect(result.text).toContain('milestone(slot=1,step=1');
  expect(w.goalTable().list[0].plan.steps[0].state).toBe('pending');
});

it('matches a held personal minimum independently of a chest alternative and a smaller sibling plan',async()=>{
  const {goal,bag,w,bot,exec}=rig();
  await goal({add:{text:'补充行装',target:'minecraft:overworld',plan:[
    {do:'寻找来源',judgment:'看见来源'},
    {do:'采集或从自己的箱子取出',judgment:'背包羽毛 ≥12'},
    {do:'腾格并合成',judgment:'背包箭 ≥59'},
  ]}});
  await goal({block:{slot:1,reason:'羽毛来源受阻',kind:'other',step:1}});
  await goal({add:{text:'另一项计划',plan:[
    {do:'带一根羽毛',verify:{source:'inventory',item:'feather',count:'>=1'}},
    {do:'检查现场',judgment:'已确认'},
  ]}});
  const original=structuredClone(w.goalTable().list[0]);
  bag.push({name:'feather',count:1},{name:'arrow',count:45});
  w.coordinateGoalPlans(false);
  const query=await goal({});
  expect(query.text).toContain('羽毛1/12');
  expect(query.text).toContain('箭45/59');
  expect(query.data.heldInventory).toEqual([
    {slot:1,step:2,item:'feather',carried:1,required:12,missing:11},
    {slot:1,step:3,item:'arrow',carried:45,required:59,missing:14},
  ]);
  const text=w.requestFacts().parts.map((p:any)=>p.text).join('\n');
  expect(text).toContain('羽毛1/12');
  expect(text).not.toContain('当前已满足 羽毛 1/1');
  const edge=()=>w.coordinateGoalPlans(true).filter((n:string)=>n.includes('原阻碍'));
  expect(edge().join()).toContain('羽毛1/12');
  expect(edge()).toEqual([]);
  w.bridge.invSynced=false;
  expect(edge()).toEqual([]);
  w.bridge.invSynced=true;
  bot.currentWindow={id:8};
  expect(edge()).toEqual([]);
  bot.currentWindow=null;
  bag[0].count=2;
  expect(edge()).toEqual([]);
  bag[0].count=12;
  expect(edge().join()).toContain('羽毛12/12');
  expect(edge()).toEqual([]);
  expect((await goal({})).data.heldInventory[0].missing).toBe(0);
  expect(w.goalTable().list[0]).toEqual(original);
  expect(exec.status().running).toBeNull();
  expect(w.reservedGoalMaterials().some((x:any)=>x.item==='arrow')).toBe(false);
  w.bridge.invSynced=false;
  expect((await goal({})).data?.heldInventory).toBeUndefined();
  w.bridge.invSynced=true;
  bot.currentWindow={id:8};
  expect((await goal({})).data?.heldInventory).toBeUndefined();
});

it('does not suggest replacing inventory probes when a completed judgment is repeated',async()=>{
  const {goal}=rig();
  await goal({add:{text:'记录所见',plan:[{do:'看树',judgment:'见到树木'}]}});
  const claim={milestone:{slot:1,step:1,judgment:'实地见到树木'}};
  expect((await goal(claim)).failed).not.toBe(true);
  const same=await goal(claim);
  expect(same.text).toContain('保留原证据');
  const retry=await goal({milestone:{...claim.milestone, judgment:'另一次观察也见到树木'}});
  expect(retry.text).toContain('均已有里程碑记录');
  expect(retry.text).not.toContain('把该步 verify');
});

it('does not contradict the continuation-only paging instruction or echo a supplied token',async()=>{
  const {call}=rig();
  const cursor='opaque.'+'q'.repeat(43);
  const reply=await call('mc_observe',{mode:'voxels',bounds:[-3,-1,-3,3,2,3],format:'visible',cursor});
  expect(reply.failed).toBe(true);
  const message=JSON.parse(reply.text);
  expect(message.errors[0].problem).toContain('不带 bounds');
  expect(message.minimal_legal_example?.bounds).toBeUndefined();
  expect(reply.text).not.toContain(cursor);
  expect(reply.data.executed).toBe(false);
  expect(reply.data.next_safe_read).toBeNull();
});

it('offers only free plain storage from synchronized main slots, with no cross-purpose reuse', async()=>{
  const { portableStorageAdvice }=await import('../core/storage-relief.ts');
  const {bot}=rig();
  const slots=Array(46).fill(null);
  Object.assign(bot.inventory,{slots});
  const hint=(floor=0,excluded?:string)=>portableStorageAdvice(bot,{materialFloor:()=>floor},excluded);
  slots[45]={name:'chest',count:64};
  expect(hint()).toBe('');
  slots[9]={name:'chest',count:1};
  expect(hint()).toMatch(/chest.*build.*stow/u);
  expect(hint(1)).toBe('');
  expect(hint(0,'chest')).toBe('');
  expect(portableStorageAdvice(bot,{deliveryStock:()=>new Map([['chest',1]])})).toBe('');
  slots[9].customName='not ordinary';
  expect(hint()).toBe('');
  slots[9]={name:'barrel',count:2};
  expect(hint(1)).toContain('barrel');
  bot.currentWindow={id:3};
  expect(hint()).toBe('');
  bot.currentWindow=null;
  bot.inventory.selectedItem={name:'stone',count:2};
  expect(hint()).toBe('');
});

it('coalesces a replay with a consumed observation id while preserving the next supply step',async()=>{
  const {goal,w}=rig();
  const {recordExploration}=await import('../core/goal-exploration.ts');
  await goal({add:{text:'探索森林备料',plan:[
    {do:'到达森林',judgment:'记录现场地貌'},
    {do:'收集羽毛',verify:{source:'inventory',item:'feather',count:'>=1'}}
  ]}});
  const g=w.goalTable().list[0];
  const [e]=recordExploration(g,[{world:w.goalWorld(),seenAt:g.at,source:'native-biome',
    label:'forest',observer:[5,64,6],at:[5,64,6]}]);
  const arg={milestone:{slot:1,step:1,judgment:'实地到达森林并确认地形',evidenceId:e.id}};
  expect((await goal(arg)).failed).not.toBe(true);
  const before=structuredClone(w.goalTable().list);
  const same=await goal(structuredClone(arg));
  expect(same.failed).not.toBe(true);
  expect(same.data).toMatchObject({status:'unchanged',changed:false,slot:1,step:1,goalCompleted:false});
  expect(same.text).toContain('收集羽毛');
  expect(w.goalTable().list).toStrictEqual(before);
  const wrong=await goal({milestone:{...arg.milestone,evidenceId:'1111111111111111'}});
  expect(wrong.failed).toBe(true);
  // A rejected (non-replay) operation still refreshes the inventory probe.
  // It must not replace the judgment or advance the pending supply step.
  const after = w.goalTable().list[0];
  expect(after.plan.steps[0]).toStrictEqual(before[0].plan.steps[0]);
  expect(after.lastProgressAt).toEqual(before[0].lastProgressAt);
  expect(after.plan.steps[1].state).toEqual('pending');
});

it('does not reserve capacity in random byproducts for a shearing task',()=>{
  const {exec,bag}=rig();
  const clip={skill:'collect',block:'oak_leaves',count:64,tool:'shears'} as const;
  bag.push(...Array.from({length:32},()=>({name:'dirt',count:64})),
    {name:'stick',count:1},{name:'apple',count:1},{name:'oak_sapling',count:1},{name:'shears',count:1});
  const result=exec.submitDetailed([clip],'now');
  expect(result.accepted).toBe(false);
  expect(result.rejection?.rule).toBe('inventory.drop-capacity');
  expect(result.receipt).toContain('36/36');
  expect((exec as any).impossibleDropNote([{skill:'stow',item:'dirt'},clip],'now')).toBeNull();
  expect((exec as any).impossibleDropNote([{...clip,tool:'hand'}],'now')).toBeNull();
  bag[0]={name:'oak_leaves',count:63};
  expect((exec as any).impossibleDropNote([clip],'now')).toBeNull();
  bag[0]!.count=64;
  expect((exec as any).impossibleDropNote([clip],'now')).toContain('36/36');
});
