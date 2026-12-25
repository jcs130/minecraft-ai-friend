import { expect, it } from 'vitest';
import type { Bot } from 'mineflayer';
import { CampStockBook } from '../core/camp-stock.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { methodHarness } from './method-harness.ts';
import { ChestBook, type ChestRecord } from '../core/chests.ts';
import { goalChestLeads, goalMaterialRows, goalMaterialsText, goalStockSamples } from '../core/goal-materials.ts';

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
