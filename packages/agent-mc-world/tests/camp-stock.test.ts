import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CampStockBook, bedFoot, campScopeKey } from '../core/camp-stock.ts';
import { ChestBook } from '../core/chests.ts';
import { EventEmitter } from 'node:events';
import { MinecraftWorld } from '../core/world.ts';
import { MINECRAFT_CLIENT_DEFAULTS } from '../src/client/config.ts';
import { installWorldIdentity } from '../core/world-scope.ts';

describe('scoped camp supplies',()=>{
  const at={x:1,y:64,z:2};
  const scope=(world='w',account='alice')=>campScopeKey({realm:world,dimension:'overworld',account,agent:'agent'});
  it('pages physical sites once across overlapping camps without discarding named camp lookups',()=>{
    const db=new CampStockBook(null),k=scope(),below={...at,y:63};
    try {
      for (const name of ['east','west','yard']) db.register(k,name,at,12,100);
      for (const p of [at,below]) db.observe(k,p,'chest','window',120,[{name:'paper',count:1}]);
      db.observe(scope('other'),at,'chest','window',121,[{name:'paper',count:60}]);
      const page=(offset:number)=>db.read(k,undefined,'paper',offset,1);
      expect(page(0)).toMatchObject({records:[{...below,camp:'east'}],nextOffset:1});
      expect(page(1)).toMatchObject({records:[{...at,camp:'east'}],nextOffset:null});
      expect(db.read(k,'west','paper').records.map(r=>r.camp)).toEqual(['west','west']);
      db.archiveCamp(k,'east',122);
      expect(db.read(k,undefined,'paper').records.map(r=>r.camp)).toEqual(['west','west']);
      db.observe(k,at,'chest','window',123,[]);
      expect(db.read(k,undefined,'paper').records).toMatchObject([{...below}]);
    } finally { db.close(); }
  });
  it('recalls distinct containers, exact window totals, and unknowns in the current scope',()=>{
    const db=new CampStockBook(null),k=scope(),west={...at,x:-3},below={...at,y:63};
    try {
      db.observe(k,west,'chest','window',101,[{name:'cobblestone',count:32}]);
      db.observe(k,at,'chest','window',102,[{name:'rotten_flesh',count:64},{name:'rotten_flesh',count:128}]);
      db.observe(k,below,'barrel','visible',103);
      db.observe(scope('other'),at,'chest','window',104,[{name:'rotten_flesh',count:999}]);
      expect(db.recallStorage(k,'腐肉',below)).toMatchObject({containers:[
        {at:[1,63,2],relation:'exact',items:null},
        {at:[1,64,2],relation:'same-column',openedAt:102,items:[{id:'rotten_flesh',total:192}]}]});
      expect(db.recallStorage(k,'腐肉',below).lookup).toMatchObject({matchedInLastWindow:null,openedAt:null});
      expect(db.recallStorage(k,'腐肉',at).lookup).toMatchObject({matchedInLastWindow:192,openedAt:102,historical:true});
      expect(db.recallStorage(k,'腐肉在哪里').containers).toHaveLength(1);
      expect(db.recallStorage(k,'箱子')).toMatchObject({requestedAt:null,containers:[]});
      expect(db.recallStorage(k,'腐肉',west).containers[0].items).toMatchObject([{id:'cobblestone',total:32}]);
      db.observe(k,at,'chest','window',110,[]);
      expect(db.recallStorage(k,'腐肉').lastSelfDeposits).toEqual([]);
      db.recordDeposit(k,at,'rotten_flesh',12,104);
      db.recordDeposit(k,at,'rotten_flesh',32,100);
      expect(db.recallStorage(k,'腐肉').lastSelfDeposits).toEqual([{at:[at.x,at.y,at.z],item:'rotten_flesh',count:12,observedAt:104}]);
      expect(db.recallStorage(k,'腐肉',west).lastSelfDeposits).toEqual([]);
      expect(db.recallStorage(k,'piston',at).lastSelfDeposits).toEqual([]);
      expect(db.recallStorage(k,'',at).lastSelfDeposits).toHaveLength(1);
      expect(db.recallStorage(k,'腐肉',at).lookup).toMatchObject({matchedInLastWindow:0,openedAt:110});
      expect(db.recallStorage(k,'腐肉').containers).toEqual([]);
      expect(db.recallStorage(k,'腐肉',at).containers[0]).toMatchObject({items:[],openedAt:110});
      expect(db.recallStorage(k,'腐肉',{...at,x:99}).containers).toEqual([]);
      db.observe(k,at,'air','visible-block',200);
      expect(db.recallStorage(k,'腐肉').lastSelfDeposits[0]).toMatchObject({observedAt:104,invalidatedAt:200});
    }finally{db.close();}
  });
  it('persists observed sites apart from carried items and from another world or account',()=>{
    const dir=mkdtempSync(join(tmpdir(),'camp-stock-'));
    const file=join(dir,'assets.sqlite');
    const key=scope();
    const first=new CampStockBook(file);
    try {
      first.register(key,'home',at,12,100);
      first.observe(key,at,'white_bed','visible-block',110);
      first.observe(key,{...at,x:99},'white_bed','visible-block',112);
      first.close();
      const next=new CampStockBook(file);
      try {
        expect(next.read(key,'home','bed').records).toMatchObject([{...at,seenAt:110,items:null}]);
        expect(next.read(scope('other'),'home','bed').records).toEqual([]);
        expect(next.read(scope('w','bob'),'home','bed').records).toEqual([]);
        next.observe(key,at,'air','visible-replacement',180);
        next.observe(key,at,'white_bed','late-packet',120);
        expect(next.read(key,'home','bed').records).toEqual([]);
      } finally {next.close();}
    } finally {first.close();rmSync(dir,{recursive:true,force:true});}
  });
  it('makes camp registration and lookup reachable through the public tools, including after a native world change',async()=>{
    const cfg={...structuredClone(MINECRAFT_CLIENT_DEFAULTS),username:'alice'};
    const world=new MinecraftWorld({cfg}),client=new EventEmitter();
    const bot=Object.assign(new EventEmitter(),{_client:client,entity:{position:{...at}},game:{dimension:'overworld'}});
    const detach=installWorldIdentity(bot as never);
    Object.assign(world,{bridge:{bot,connected:true},snapshot:()=>({invSynced:true})});
    const tool=(name:string,args:Record<string,unknown>)=>world.tools().find(t=>t.name===name)!.handler(args,{} as never);
    try {
      expect(await tool('mc_bag',{detail:'camp'})).toMatchObject({failed:true});
      client.emit('login',{worldState:{name:'world-a'}});
      expect(await tool('mc_map',{camp:{name:'base'}})).toMatchObject({data:{camps:[{name:'base',...at}]}});
      const exposed=world as unknown as {campStock:CampStockBook;campScope():string;bagReadout(q:string):{data:Record<string,unknown>}};
      exposed.campStock.observe(exposed.campScope(),at,'white_bed','visible-block',1000);
      expect(await tool('mc_bag',{camp:'base',detail:'camp',item:'床'})).toMatchObject({data:{records:[{kind:'white_bed',seenAt:1000}]}});
      expect(exposed.bagReadout('bed').data).toMatchObject({campEvidence:[{kind:'white_bed'}]});
      const chests=(world as unknown as {chestBook():ChestBook}).chestBook();
      const box={...at,x:at.x+1};
      chests.remember('overworld',box,[{name:'coal',count:3}],1,27,'chest');
      expect(await tool('mc_bag',{detail:'storage',query:'coal'})).toMatchObject({data:{containers:[{kind:'chest'}]}});
      const coords=[box.x,box.y,box.z];
      const wrong=await tool('mc_bag',{at:coords,detail:'at'});
      expect(wrong).toMatchObject({failed:true,data:{status:'invalid_arguments',executed:false}});
      expect(typeof wrong==='string'?wrong:wrong.text).toContain('{"detail":"storage","at":'+JSON.stringify(coords)+'}');
      const direct=await tool('mc_bag',{at:coords});
      expect(direct).toEqual(await tool('mc_bag',{detail:'storage',at:coords}));
      expect(direct).toMatchObject({data:{containers:[{kind:'chest'}]}});
      const target=await tool('mc_bag',{detail:'storage',at:coords,item:'piston'});
      expect(target).toMatchObject({data:{lookup:{query:'piston',matchedInLastWindow:0,historical:true}}});
      expect(target.text).toContain('匹配 0 件');
      expect(target.text).not.toContain('coal');
      expect(await tool('mc_bag',{detail:'storage',at:coords,item:'coal'})).toMatchObject({data:{lookup:{matchedInLastWindow:3}}});
      const filtered=await tool('mc_bag',{detail:'slots',query:'coal'});
      expect(filtered.failed).not.toBe(true);
      expect(filtered.data).toEqual((await tool('mc_bag',{detail:'slots',item:'coal'})).data);
      for (const bad of [{at:coords,detail:'slots'},{at:[1,2]},{query:'coal'},{at:coords,extra:1},
        {detail:'slots',query:'coal',at:coords},{detail:'slots',query:'coal',item:'iron_ingot'},{detail:'slots',query:'  '}])
        expect(await tool('mc_bag',bad)).toMatchObject({failed:true,data:{status:'invalid_arguments',executed:false}});
      client.emit('respawn',{worldState:{name:'world-b'}});
      expect(await tool('mc_bag',{at:coords})).toMatchObject({data:{containers:[]}});
      chests.removedStorage('overworld',box,null);
      expect(await tool('mc_bag',{detail:'storage',query:'coal'})).toMatchObject({data:{containers:[]}});
      expect(await tool('mc_bag',{detail:'storage',query:'coal'})).not.toHaveProperty('data.invalidatedReadings');
      client.emit('respawn',{worldState:{name:'world-a'}});
      expect(await tool('mc_bag',{detail:'storage',query:'coal'})).toMatchObject({data:{containers:[],invalidatedReadings:[{reason:'removed'}]}});
      client.emit('respawn',{worldState:{name:'world-b'}});
      expect(await tool('mc_bag',{detail:'camp'})).toMatchObject({data:{camps:[]}});
      exposed.campStock.close();
    } finally {detach();}
  });
  it('invalidates both double chest readings, retains history, and only learns a destination from a fresh window',()=>{
    const db=new CampStockBook(null), k=scope(), other=scope('other'), partner={...at,x:at.x+1}, dest={...at,x:50};
    const book=new ChestBook(null).forRealm('here',
      r=>db.observe(k,r,r.name!,'window',r.observedAt!,r.items),undefined,
      (cell,half,time)=>db.removedStorage(k,cell,half,time));
    const stock=[{name:'coal',count:7}];
    try {
      for(const cell of [at,partner]) book.remember('overworld',cell,stock,1,54,'chest');
      db.observe(other,at,'chest','window',5,stock);
      db.recordDeposit(k,at,'coal',7,6);
      const changedAt=Date.now();
      book.removedStorage('overworld',at,partner,changedAt);
      db.observe(k,at,'chest','late',changedAt-1,stock);
      expect(book.tally('overworld')).toEqual({});
      expect(db.recallStorage(other,'coal').containers).toHaveLength(1);
      expect(db.recallStorage(k,'coal')).toMatchObject({containers:[],lastSelfDeposits:[{count:7,invalidatedAt:changedAt}],
        invalidatedReadings:[{reason:'removed'},{reason:'double-chest-split'}]});
      book.rememberStation('overworld',dest,'chest',changedAt);
      expect(db.recallStorage(k,'coal').containers).toEqual([]);
      book.remember('overworld',dest,stock,1,27,'chest');
      expect(db.recallStorage(k,'coal').containers).toMatchObject([{at:[dest.x,dest.y,dest.z]}]);
    } finally { db.close(); }
  });
  it('maps bed halves to one physical bed',()=>{
    expect(bedFoot({...at,z:1},'head','north')).toEqual(bedFoot(at,'foot','north'));
    expect(bedFoot(at,'head','unknown')).toBeNull();
  });
  it('keeps physical container reads separate from sightings; a reopened empty window replaces old stock',()=>{
    const db=new CampStockBook(null);
    try {
      const k=scope(), other=scope('w','bob');
      db.register(k,'camp',at,12);
      db.observe(k,at,'barrel','visible-block',10);
      const book=new ChestBook(null);
      const bound=book.forRealm('w',r=>db.observe(k,r,r.name!,'window',r.observedAt!,r.items));
      const unrelated=book.forRealm('w',r=>db.observe(other,r,r.name!,'window',r.observedAt!,r.items));
      expect(db.read(k,'camp').records[0].items).toBeNull();
      bound.remember('overworld',at,[{name:'oak_log',count:4}],1,27,'barrel');
      unrelated.remember('overworld',at,[{name:'diamond',count:99}],1,27,'barrel');
      expect(db.read(k,'camp','oak_log').records[0]).toMatchObject({items:[{name:'oak_log',count:4}]});
      expect(db.read(k,'camp','diamond').records).toEqual([]);
      bound.remember('overworld',at,[],0,27,'barrel');
      expect(db.read(k,'camp').records[0].items).toEqual([]);
      expect(db.read(k,'camp','oak_log').records).toEqual([]);
    } finally {db.close();}
  });
  it('pages observations, excludes other elevations and invalidates contents when a block is replaced',()=>{
    const db=new CampStockBook(null),k=scope();
    try {
      db.register(k,'camp',at,6);
      db.observe(k,at,'chest','window',10,[{name:'iron_ingot',count:3}]);
      db.observe(k,at,'barrel','visible-block',11);
      db.observe(k,{...at,x:2},'crafting_table','visible-block',12);
      db.observe(k,{...at,y:90},'furnace','visible-block',13);
      expect(db.read(k,'camp',undefined,0,1)).toMatchObject({records:[{kind:'barrel',items:null,openedAt:null}],nextOffset:1});
      expect(db.read(k,'camp',undefined,1,1)).toMatchObject({records:[{kind:'crafting_table'}],nextOffset:null});
    } finally {db.close();}
  });
});

it('rebuilds a bounded transfer lookup after restart and invalidates same-tick removals and replacements',()=>{
  const root=mkdtempSync(join(tmpdir(),'camp-deposit-'));
  const file=join(root,'stock.sqlite'),k='a/w',t=80_000_000,p={x:2,y:64,z:4},item='log';
  const db=new CampStockBook(file);
  try{
    const get=(k0=k,now=t+5000)=>db.recentDeposits(k0,now)?.(p,item,t);
    db.observe(k,p,'barrel','container-window',t,[{name:item,count:20}]);
    expect(get()).toBeUndefined();
    db.recordDeposit(k,p,item,11,t+20);
    expect(get()?.count).toBe(11);
    db.close();
    expect(get()?.count).toBe(11);
    expect(get('a/b')).toBeUndefined();
    expect(get(k,t)).toBeUndefined();
    expect(get(k,t+6*60*60_000+21)).toBeUndefined();
    db.removedStorage(k,p,null,t+20);
    db.observe(k,p,'barrel','container-window',t+20,[{name:item,count:11}]);
    expect(db.recentDeposits(k,t+400)?.(p,item,t+20)).toBeUndefined();
  } finally{db.close();rmSync(root,{recursive:true,force:true});}
});
