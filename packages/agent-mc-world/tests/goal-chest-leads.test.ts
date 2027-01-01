import { takeShortageText } from '../core/containers.ts';
import { expect, it } from 'vitest';
import type { Bot } from 'mineflayer';
import { CampStockBook } from '../core/camp-stock.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { MinecraftWorld } from '../core/world.ts';
import { MINECRAFT_CLIENT_DEFAULTS } from '../src/client/config.ts';
import { methodHarness } from './method-harness.ts';
import { ChestBook, type ChestRecord } from '../core/chests.ts';
import { personalDepositHints, goalChestLeads, goalMaterialRows, goalMaterialsText, goalStockSamples } from '../core/goal-materials.ts';

const scope = {realm:'server/alpha', dimension:'overworld', now:100_000_000, position:{x:10,y:60,z:1}};
const chest = (patch: Partial<ChestRecord> = {}): ChestRecord => ({
  realm:scope.realm,dimension:scope.dimension, x:10,y:60,z:5, observedAt:scope.now-60_000,
  slots:27,usedSlots:2,name:'chest',items:[{name:'barrel',count:1},{name:'furnace',count:2}],...patch
});
const needs = ['barrel','furnace'].map(item=>({item,required:1,slots:[2]}));
const rows = goalMaterialRows(needs,[],[]);
it('links shortages to recent exact contents without treating an opened chest as permission or owned stock', () => {
  const leads=goalChestLeads(rows,[chest()],scope);
  expect(leads[1]).toMatchObject({stored:0,retrieve:0,missing:1,sources:[],
    lead:{at:[10,60,5],seenCount:2,ownership:'unverified',checkedAt:scope.now-60_000,stale:false}});
  expect(leads[0].lead?.seenCount).toBe(1);
  expect(rows[0]).not.toHaveProperty('lead');
  const text=goalMaterialsText(leads);
  expect(text).toContain('[10,60,5]');
  expect(text).toContain('未授权勿取');
  expect(text).not.toContain('先核取');
});
it('keeps self-owned chest stock separate from expired leads and hides a filled requirement immediately', () => {
  const own=chest({owner:'self'});
  const current=goalMaterialRows(needs,[],goalStockSamples([own],[],scope.now));
  expect(goalChestLeads(current,[own],scope)).toEqual(current);
  expect(current[0]).toMatchObject({retrieve:1,missing:0});
  const older=chest({owner:'self',observedAt:scope.now-3600_000});
  const carried=goalMaterialRows(needs,[{name:'furnace',count:1}],goalStockSamples([older],[],scope.now));
  const next=goalChestLeads(carried,[older],scope);
  expect(next[0]).toMatchObject({missing:1,retrieve:0,lead:{stale:true,ownership:'self'}});
  expect(next[1]).not.toHaveProperty('lead');
  expect(goalMaterialsText(next)).toContain('旧');
});
it('only uses the same server and actual world, rejecting invalid, future, stale, forbidden or replaced storage',()=>{
  const invalid:Partial<ChestRecord>[]=[{realm:'server/beta'},{realm:undefined},{dimension:'nether'},
    {owner:'protected'},{owner:'other_player'},{name:'ender_chest'},{slots:9},{name:'furnace'},
    {observedAt:scope.now+1},{observedAt:scope.now-6*3600_000-1},{observedAt:undefined},{x:NaN},
    {placedAt:scope.now},{items:[{name:'furnace',count:-1}]}];
  for(const patch of invalid) expect(goalChestLeads(rows,[chest(patch)],scope)).toEqual(rows);
  expect(goalStockSamples([chest({placedAt:scope.now})],[],scope.now)).toEqual([]);
});
it('newer empty double-chest observations, removal or replacement invalidate older leads',()=>{
  const left=chest({slots:54,partner:{x:11,y:60,z:5}});
  const right=chest({slots:54,x:11,partner:{x:10,y:60,z:5},items:[],usedSlots:0,observedAt:scope.now});
  expect(goalChestLeads(rows,[left,right],scope)).toEqual(rows);
  expect(goalChestLeads(rows,[left,{...right,x:10,partner:undefined}],scope)).toEqual(rows);
  expect(goalChestLeads(goalChestLeads(rows,[left],scope),[],scope)).toEqual(rows);
});
it('shows at most one nearby candidate per short item before satisfied lines without changing original row order',()=>{
  const ready=goalMaterialRows([{item:'stone',required:2,slots:[1]}],[{name:'stone',count:2}],[]);
  const leads=goalChestLeads([...ready,...rows],[chest({x:200}),chest()],scope);
  expect(leads[0].item).toBe('stone');
  expect(goalMaterialsText(leads,1)).toContain('barrel 0/1');
  expect(goalMaterialsText(leads,1)).not.toContain('200');
});
it('reflects live ChestBook updates after withdrawal without stale hints',()=>{
  const book=new ChestBook(null).forRealm(scope.realm);
  const {dimension}=scope;
  const at={x:10,y:60,z:5};
  book.remember(dimension,at,[{name:'barrel',count:1}],1,27,'barrel');
  const project=()=>goalChestLeads(rows,book.chestsIn(dimension),{...scope,now:Date.now()});
  expect(project()[0].lead?.seenCount).toBe(1);
  book.remember(dimension,at,[],0,27,'barrel');
  expect(project()).toEqual(rows);
});
it('projects a single shared ledger through goal, bag and scene without dispatching or leaking to another world',async()=>{
  const r=methodHarness('1.21.1');
  const detach=installWorldIdentity(r.bot as unknown as Bot);
  try {
    r.bot._client.emit('login',{worldState:{name:'test:alpha'}});
    const tool=(name:string,args:Record<string,unknown>)=>r.world.tools().find(t=>t.name===name)!
      .handler(args,{role:'test',log:r.host.log});
    await tool('mc_goal',{add:{text:'补充所需材料',plan:[
      {do:'取得木桶',verify:{source:'inventory',item:'barrel',count:'>=1'}},
      {do:'检查空地',judgment:'按现场判断'}]}});
    const book=(r.world as unknown as {chestBook():ChestBook}).chestBook();
    book.remember('overworld',{x:10,y:60,z:5},[{name:'barrel',count:2}],1,27,'chest');
    const summary=()=>r.world.requestFacts()?.parts?.find(x=>x.key==='goalMaterials')?.text??'';
    expect(summary()).toContain('[10,60,5]');
    for (const name of ['mc_goal','mc_bag']) {
      expect(await tool(name,{})).toMatchObject({data:{goalMaterials:[
        {item:'barrel',stored:0,missing:1,lead:{at:[10,60,5],ownership:'unverified',seenCount:2}}]}});
    }
    r.bot._client.emit('respawn',{worldState:{name:'test:beta'}});
    expect(summary()).not.toContain('[10,60,5]');
    expect(r.exec.status().running).toBeNull();
    expect(r.said).toEqual([]);
  } finally {
    detach();
    r.close();
  }
});

it('locates the two actual deposits before unrelated contents without consuming, assigning ownership or counting a transfer twice',()=>{
  const db=new CampStockBook(null),key='realm/u/w',when=scope.now-4100;
  const item='bone', requested=goalMaterialRows([{item,required:111,slots:[4]}],[],[]);
  const container=(x:number,count:number)=>chest({x,items:[{name:item,count}],observedAt:when});
  const near=container(10,11),west=container(18,64),east=container(20,96);
  const leads=(chests:ChestRecord[],s=key,qty=requested)=>goalChestLeads(qty,chests,{...scope,lastDeposit:db.recentDeposits(s,scope.now)});
  try{
    for(const c of [west,east]){
      db.observe(key,c,'chest','container-window',when,c.items);
      db.recordDeposit(key,c,item,64,when+11);
    }
    const result=leads([near,west,east]);
    expect(result).toEqual(leads([east,near,west]));
    expect(result[0]).toMatchObject({missing:111,stored:0,retrieve:0,lead:{ownership:'unverified',at:[18,60,5],
      seenCount:64,lastDeposit:{count:64},anotherDeposit:{at:[20,60,5],count:64}}});
    expect(goalMaterialsText(result,4)).toMatch(/本人当次存×64.*另曾存×64.*未授权勿取/u);
    expect(leads([near,west,east],'realm/other/w')[0].lead?.seenCount).toBe(11);
    expect(leads([near,west,east],'realm/u/other')[0].lead?.lastDeposit).toBeUndefined();
    expect(leads([near,{...west,owner:'protected'},{...east,owner:'other_player'}])[0].lead?.seenCount).toBe(11);
    expect(leads([near,west,east],key,goalMaterialRows([{item,required:32,slots:[4]}],[],[]))[0].lead?.anotherDeposit).toBeUndefined();
    db.removedStorage(key,west,null,when+50);
    expect(leads([near,west,east])[0].lead).toMatchObject({seenCount:96,lastDeposit:{count:64}});
    expect(leads([near,west,east])[0].lead?.anotherDeposit).toBeUndefined();
    expect(leads([{...east,observedAt:when+30}])[0].lead?.lastDeposit).toBeUndefined();
    db.observe(key,east,'chest','container-window',when+2400,[]);
    expect(leads([near,west,east])[0].lead?.seenCount).toBe(11);
  } finally {db.close();}
});

it('ranks actual transfer amounts before distance and does not count pre-existing shared stock',()=>{
  const item='bone',near=chest({x:10}),a=chest({x:18}),b=chest({x:21});
  const deposits=new Map([[10,5],[18,64],[21,64]]);
  const containers=[near,a,b].map(c=>({...c,items:[{name:item,count:c===near?45:96}]}));
  const read=(required:number,boxes=containers)=>goalChestLeads(
    goalMaterialRows([{item,required,slots:[4]}],[],[]),boxes,
    {...scope,lastDeposit:(pos,_item,at)=>({count:deposits.get(pos.x)!,at})})[0];
  for(const boxes of [containers,[...containers].reverse(),[containers[2],containers[0],containers[1]]]){
    const result=read(111,boxes);
    expect(result.missing).toBe(111);
    expect(result.lead?.lastDeposit?.count).toBe(64);
    expect(result.lead?.anotherDeposit?.count).toBe(64);
    expect(result.lead?.anotherDeposit?.at).not.toEqual(result.lead?.at);
  }
  expect(read(4).lead?.at[0]).toBe(10);
});

it('rechecks personal transfers for a named but unquantified source without inventing a bill or availability', () => {
  const record=chest({items:[{name:'flint',count:22}],observedAt:scope.now-2*60*60_000});
  const item='flint', zero=[{item,carried:0}];
  const when=record.observedAt!;
  const stored={at:when-1500,count:16};
  const reader={...scope,lastDeposit:(p:{x:number},id:string,ts:number)=>
    p.x===record.x && ts===when && id===item ? stored : undefined};
  const expected=[{item,at:[10,60,5],deposited:16,depositedAt:stored.at}];
  const read=(boxes:ChestRecord[],a=zero)=>personalDepositHints(a,boxes,reader);
  expect(read([record])).toEqual(expected);
  expect(read([chest({x:9,items:record.items}),record])).toEqual(expected);
  expect(read([record], [{item,carried:1}])).toEqual([]);
  expect(personalDepositHints(zero,[record],scope)).toEqual([]);
  for(const patch of [
    {owner:'other_player' as const},{owner:'protected' as const},{dimension:'other'},{realm:'server/elsewhere'},
    {items:[{name:item,count:2}]},{items:[]},{observedAt:when+1},{furnace:true},
  ]) expect(read([{...record,...patch}])).toEqual([]);
  expect(read([record,{...record,observedAt:when+10,items:[]}])).toEqual([]);
  expect(personalDepositHints(zero,[record],{...reader,now:when+7*3600_000})).toEqual([]);
  expect(personalDepositHints(zero,[record],{...reader,now:when-1})).toEqual([]);
  const owned=chest({owner:'self',items:record.items});
  expect(personalDepositHints(zero,[owned],{...scope,lastDeposit:()=>({at:owned.observedAt!,count:5})})[0]?.deposited).toBe(5);
  expect(read([record,record])).toEqual(expected);
  expect(zero).toEqual([{item,carried:0}]);
});

it.each(['1.21.1','1.21.11'])('answers item polls from live slots and one window per site (%s)',async version=>{
  const r=methodHarness(version,()=>new MinecraftWorld({cfg:{...structuredClone(MINECRAFT_CLIENT_DEFAULTS),username:'fixture'}}));
  const detach=installWorldIdentity(r.bot as unknown as Bot);
  try {
    r.bot._client.emit('login',{worldState:{name:'test:alpha'}});
    const w=r.world as unknown as {campStock:CampStockBook;campScope():string};
    const place={x:12,y:65,z:22}, k=w.campScope();
    for (const name of ['main','garden']) w.campStock.register(k,name,place,8,100);
    const item='sugar_cane',slots=r.bot.inventory.slots as any[];
    slots[9]={name:item,count:2};
    w.campStock.observe(k,place,'chest','window',101,[{name:item,count:1}]);
    const read=async()=>await r.world.tools().find(t=>t.name==='mc_bag')!
      .handler({item},{role:'test',round:3,log:r.host.log}) as any;
    const first=await read();
    expect(first.data).toMatchObject({count:2,campEvidence:[{...place,openedAt:101,itemStacks:[{name:item,count:1}]}]});
    expect(first.text).toContain('不计入随身');
    expect(first.text).not.toContain('"seenAt"');
    const task=Object.getOwnPropertyDescriptor(r.exec,'currentTask');
    Object.defineProperty(r.exec,'currentTask',{configurable:true,get:()=>({id:19,label:'walk',elapsedMs:40})});
    try {
      w.campStock.observe(k,place,'chest','visible',65000);
      const repeated=await read();
      expect(repeated.data.campEvidence[0].seenAt).toBe(65000);
      expect(repeated.text).toContain('sugar_cane ×2');
      expect(repeated.text).toContain('#19');
      expect(repeated.text).toContain('未变');
    } finally {
      if (task) Object.defineProperty(r.exec,'currentTask',task);
      else Reflect.deleteProperty(r.exec,'currentTask');
    }
    expect((await read()).text).not.toContain('#19');
    w.campStock.observe(k,place,'chest','window',66000,[{name:item,count:3}]);
    const fresh=await read();
    expect(fresh.text).toContain('不计入随身');
    expect(fresh.data.campEvidence[0].itemStacks[0].count).toBe(3);
    slots[9].count=3;
    const moved=await read();
    expect(moved.text).toContain('本人随身 sugar_cane ×3');
    expect(moved.text).not.toContain('未变');
    w.campStock.observe(k,place,'chest','window',67000,[]);
    expect((await read()).data).not.toHaveProperty('campEvidence');
  } finally {detach();r.close();}
});

it.each(['1.21.1','1.21.11'])('pairs an exact storage read with current player stacks, not historical deposits or adjacent chests (%s)',async version=>{
  const r=methodHarness(version,()=>new MinecraftWorld({cfg:{...structuredClone(MINECRAFT_CLIENT_DEFAULTS),username:'fixture'}}));
  const detach=installWorldIdentity(r.bot as unknown as Bot);
  try {
    r.bot._client.emit('login',{worldState:{name:'test:one'}});
    const w=r.world as any;
    const at={x:13,y:65,z:22},scope=w.campScope(),bank:CampStockBook=w.campStock;
    const read=async (pick:Record<string,unknown>={})=>await r.world.tools().find(t=>t.name==='mc_bag')!
      .handler({detail:'storage',at:[13,65,22],...pick},{role:'test',round:3,log:r.host.log}) as any;
    bank.observe(scope,at,'chest','window',110,[{name:'cobblestone',count:64},{name:'cobblestone',count:64}]);
    bank.observe(scope,{...at,y:66},'chest','window',111,[{name:'iron_ingot',count:18}]);
    bank.recordDeposit(scope,at,'stick',14,104);
    const bag=r.bot.inventory as any;
    bag.slots[9]={name:'cobblestone',count:64};
    bag.slots[44]={name:'cobblestone',count:41};
    bag.slots[45]={name:'stick',count:1};
    bag.slots[4]={name:'cobblestone',count:7};
    bag.slots[14]={name:'iron_ingot',count:2};
    const report=await read();
    expect(report.data.carriedNow).toEqual({scope:'self',freeSlots:33,byId:{cobblestone:105,stick:0}});
    expect(JSON.parse(report.text).carriedNow).toEqual(report.data.carriedNow);
    expect(report.text).toContain('take.count');
    expect(report.data.containers[0].items[0].total).toBe(128);
    expect(report.data.lastSelfDeposits[0].count).toBe(14);
    bag.slots[44].count=35;
    const one=await read({item:'圆石'});
    expect(one.data.carriedNow.byId).toEqual({cobblestone:99});
    expect(one.data.lookup.matchedInLastWindow).toBe(128);
    expect(one.text).toContain('cobblestone ×99');
    expect((await read({item:'minecraft:stick'})).data.carriedNow.byId).toEqual({stick:0});
    expect((await read({query:'自定义物品'})).data).not.toHaveProperty('carriedNow');
    expect((await read({at:[13,64,22]})).data).not.toHaveProperty('carriedNow');
    r.bot._client.emit('respawn',{worldState:{name:'test:two'}});
    expect((await read()).data).not.toHaveProperty('carriedNow');
  } finally {detach();r.close();}
});

it('withholds personal quantities for ambiguous live inventory without dropping the chest history',async()=>{
  const r=methodHarness('1.21.11',()=>new MinecraftWorld({cfg:{...structuredClone(MINECRAFT_CLIENT_DEFAULTS),username:'fixture'}}));
  const detach=installWorldIdentity(r.bot as unknown as Bot);
  try {
    r.bot._client.emit('login',{worldState:{name:'test:one'}});
    const w=r.world as any, bot=r.bot as any;
    const caller=r.world.tools().find(t=>t.name==='mc_bag')!;
    const read=async()=>await caller.handler({detail:'storage',at:[13,65,22],item:'stick'},
      {role:'test',round:1,log:r.host.log}) as any;
    w.campStock.observe(w.campScope(),{x:13,y:65,z:22},'chest','window',134,[{name:'stick',count:8}]);
    const unknown=async()=>{
      const report=await read();
      expect(report.data.carriedNow).toBeNull();
      expect(report.data.lookup.matchedInLastWindow).toBe(8);
      expect(report.text).toContain('随身数量未知');
      expect(report.text).not.toContain('stick ×0');
    };
    w.bridge.invSynced=false;
    await unknown();
    w.bridge.invSynced=true;
    bot.currentWindow={id:1};await unknown();
    bot.currentWindow=null;bot.inventory.selectedItem={name:'stick',count:3};await unknown();
    bot.inventory.selectedItem=null;
    expect((await read()).data.carriedNow.byId.stick).toBe(0);
    bot.inventory.slots[9]={name:'stick',count:3};
    expect((await read()).data.carriedNow.byId.stick).toBe(3);
    bot.inventory.slots.length=43;await unknown();
  } finally {detach();r.close();}
});

it('shows an empty-bag source on the scene, goal and bag channels only while current and scoped',async()=>{
  const cfg={...structuredClone(MINECRAFT_CLIENT_DEFAULTS),username:'fixture'};
  const r=methodHarness('1.21.1',()=>new MinecraftWorld({cfg}));
  const detach=installWorldIdentity(r.bot as unknown as Bot);
  try{
    r.bot._client.emit('login',{worldState:{name:'test:alpha'}});
    const tool=(name:string,args:Record<string,unknown>={})=>r.world.tools().find(t=>t.name===name)!
      .handler(args,{role:'test',log:r.host.log});
    await tool('mc_goal',{add:{text:'补充材料',plan:[
      {do:'找燧石来源：沿河寻找',judgment:'到场确认是否有来源'},
      {do:'返回据点',judgment:'确认抵达'}]}});
    const w=r.world as unknown as {chestBook():ChestBook;campStock:CampStockBook;campScope():string;goalTable():unknown};
    const place={x:12,y:64,z:20},book=w.chestBook();
    book.remember('overworld',place,[{name:'flint',count:22}],1,27,'chest');
    const afterMiss=()=>takeShortageText(r.bot as unknown as Bot,book,'flint');
    const summary=()=>r.world.requestFacts()?.parts?.find(x=>x.key==='goalMaterials')?.text??'';
    expect(summary()).not.toContain('[12,64,20]');
    const t=Date.now(),args={item:'flint',at:[12,64,20],deposited:16,depositedAt:t};
    expect(w.campScope()).toBeTruthy();
    w.campStock.recordDeposit('other-actor',place,'flint',16,t);
    expect(summary()).not.toContain('[12,64,20]');
    expect(afterMiss()).not.toContain('[12,64,20]');
    w.campStock.recordDeposit(w.campScope(),place,'flint',16,t);
    expect(afterMiss()).toMatch(/本人曾存.*燧石×16.*12,64,20.*权限.*未计入库存/);
    expect(takeShortageText(r.bot as unknown as Bot,book,'stick')).not.toContain('[12,64,20]');
    const before=JSON.stringify(w.goalTable());
    expect(summary()).toMatch(/燧石×0.*曾存.*燧石×16.*12,64,20.*核/);
    const viewed=await tool('mc_goal');
    expect(viewed).toMatchObject({data:{goalMaterials:[],personalDepositHints:[args]}});
    expect(await tool('mc_bag')).toMatchObject({data:{personalDepositHints:[args]}});
    expect(await tool('mc_bag',{item:'flint'})).toMatchObject({data:{personalDepositHints:[args]}});
    expect(await tool('mc_bag',{item:'stick'})).not.toHaveProperty('data.personalDepositHints');
    expect(JSON.stringify(w.goalTable())).toBe(before);
    const active=r.bot as unknown as {currentWindow:unknown};
    const oldWindow=active.currentWindow;
    active.currentWindow={items:()=>[]};
    expect(await tool('mc_goal')).not.toHaveProperty('data.personalDepositHints');
    expect(afterMiss()).not.toContain('[12,64,20]');
    active.currentWindow=oldWindow;
    const supply=r.bot.inventory.items;
    r.bot.inventory.items=() => [{name:'flint',type:r.bot.registry.itemsByName.flint!.id,count:1}] as never;
    expect(summary()).not.toContain('[12,64,20]');
    expect(afterMiss()).not.toContain('[12,64,20]');
    r.bot.inventory.items=supply;
    expect(summary()).toContain('[12,64,20]');
    r.bot._client.emit('respawn',{worldState:{name:'test:beta'}});
    expect(summary()).not.toContain('[12,64,20]');
    expect(afterMiss()).not.toContain('[12,64,20]');
    expect(await tool('mc_bag',{item:'flint'})).not.toHaveProperty('data.personalDepositHints');
    expect(r.exec.status().running).toBeNull(); expect(r.said).toEqual([]);
  } finally {detach();r.close();}
});

it.each(['1.21.1','1.21.11'])('physical take miss sees recent separate storage without crossing a world or claiming a transfer (%s)',async version=>{
  const r=methodHarness(version,()=>new MinecraftWorld({cfg:{...structuredClone(MINECRAFT_CLIENT_DEFAULTS),username:'fixture'}}));
  const bot=r.bot as unknown as Bot,detach=installWorldIdentity(bot);
  const enter=(name:string)=>r.bot._client.emit('respawn',{worldState:{name,dimension:0}});
  try{
    enter('test:home');
    const now=Date.now();
    const supply={item:'cooked_beef',count:5,source:'own storage shelf 2',checkedAt:now};
    let scans=0;
    const w=Object.assign(r.world as unknown as {chestBook():ChestBook}, {
      extensionMaterialStock:()=>{scans++;return [supply];},
    });
    const book=w.chestBook();
    const held=()=>takeShortageText(bot,book,supply.item,now+300);
    expect(held()).toContain('own storage shelf 2');
    expect(held()).toMatch(/未到账|未取出|未计入随身/);
    expect(held()).not.toContain('暂无已确认');
    expect(takeShortageText(bot,book,'bread',now+300)).not.toContain(supply.source);
    expect(takeShortageText(bot,book,supply.item,now+60_000)).not.toContain(supply.source);
    expect(takeShortageText(bot,book,supply.item,now-1)).not.toContain(supply.source);
    supply.count=0;expect(held()).not.toContain(supply.source);
    supply.count=5;
    const before=scans;
    enter('test:other');expect(held()).not.toContain(supply.source);
    enter('test:home');expect(held()).not.toContain(supply.source);
    expect(scans).toBe(before);
    expect(r.said).toEqual([]);
  }finally{detach();r.close();}
});
