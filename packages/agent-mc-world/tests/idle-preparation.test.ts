import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { describe, expect, it } from 'vitest';
import { idlePreparation } from '../core/idle-preparation.ts';
import { IdleReadinessWakePolicy } from '../src/client/idle-readiness-wake.ts';
import { describeIdleWork } from '../src/client/idle-work.ts';

const req=createRequire(import.meta.url);
const recipeLib=req(req.resolve('prismarine-recipe',{paths:[dirname(req.resolve('mineflayer'))]}));
function fixture(version='1.21.1') {
  const registry=req('minecraft-data')(version), Recipe=recipeLib(version).Recipe;
  const slots:any[]=Array(46).fill(null);
  slots[9]={type:registry.itemsByName.iron_ingot.id,name:'iron_ingot',count:64,stackSize:64};
  const bot:any={inventory:{slots},registry, recipesAll:(id:number)=>Recipe.find(id,null)};
  const snap:any={invSynced:true,equipment:[{slot:'head',name:'iron_helmet'}],inventory:[slots[9]]};
  return {bot,snap,slots};
}
describe('idle preparation uses inventory evidence, never dispatches',()=>{
  it.each(['1.21.1','1.21.11'])('prices only missing gear with the current %s recipes', version=>{
    const {bot,snap,slots}=fixture(version);
    slots[10]={type:bot.registry.itemsByName.crafting_table.id,name:'crafting_table',count:1,stackSize:64};
    snap.inventory.push(slots[10]);
    const result=idlePreparation(bot,snap,[]);
    expect(result).toMatchObject({station:'carried'});
    expect(result).toMatchObject({kind:'craft',iron:64,cost:19});
    expect(result?.steps.map(x=>x.skill)).toEqual(['craft','equip','craft','equip','craft','equip']);
    expect(idlePreparation(bot,snap,[{item:'iron_ingot',required:60}])).toMatchObject({cost:4});
    expect(idlePreparation(bot,snap,[{item:'iron_ingot',required:64}])).toBeUndefined();
    bot.recipesAll=()=>{throw Error('registry unavailable')};
    expect(idlePreparation(bot,snap,[])).toBeUndefined();
  });
  it('uses spare armor first and refuses unknown inventory and container states',()=>{
    const {bot,snap}=fixture();
    snap.inventory.push({name:'iron_boots',count:1});
    expect(idlePreparation(bot,snap,[])).toMatchObject({kind:'equip',steps:[{skill:'equip',item:'iron_boots'}]});
    expect(idlePreparation(bot,snap,[{item:'iron_boots',required:1}])).toMatchObject({kind:'craft',cost:15});
    expect(idlePreparation(bot,{...snap,invSynced:false},[])).toBeUndefined();
    expect(idlePreparation(bot,{...snap,cursorItem:{name:'stone'}},[])).toBeUndefined();
    expect(idlePreparation({...bot,currentWindow:{}},snap,[])).toBeUndefined();
  });
  it('previews only real free slots and never proposes destructive transfers',()=>{
    const {bot,slots,snap}=fixture();
    slots.fill({type:8,name:'stone',count:64,stackSize:64},10,45);
    slots[11]={...slots[12],count:3}; slots[41]={...slots[12],count:54};
    expect(idlePreparation(bot,snap,[])).toMatchObject({kind:'merge',steps:[{skill:'organize',includeHotbar:true,sort:false}]});
    expect(slots[11].count).toBe(3);
    slots[41].nbt={value:'other'};
    expect(idlePreparation(bot,snap,[])).toMatchObject({kind:'storage',steps:[]});
  });
  it.each(['1.21.1','1.21.11'])('withholds gear steps until a station is available on %s',version=>{
    const {bot,snap,slots}=fixture(version);
    bot.findBlocks=()=>{throw Error('requestFacts must not scan terrain')};
    expect(idlePreparation(bot,snap,[])).toMatchObject({station:'unconfirmed',steps:[],cost:19});
    slots[10]={type:bot.registry.itemsByName.oak_planks.id,name:'oak_planks',count:4,stackSize:64};
    snap.inventory.push(slots[10]);
    expect(idlePreparation(bot,snap,[])).toMatchObject({station:'can-craft',steps:[{skill:'craft',item:'crafting_table'}]});
    expect(idlePreparation(bot,snap,[{item:'oak_planks',required:1}])).toMatchObject({steps:[]});
    slots[11]={type:bot.registry.itemsByName.crafting_table.id,name:'crafting_table',count:1,stackSize:64};
    snap.inventory.push(slots[11]);
    expect(idlePreparation(bot,snap,[{item:'crafting_table',required:1}])).toMatchObject({steps:[]});
    expect(idlePreparation(bot,snap,[])).toMatchObject({station:'carried',cost:19});
  });
  it('offers one fresh alternative without requiring a milestone, respects risk, stale samples and pause',()=>{
    const p=new IdleReadinessWakePolicy({initialIdleMs:10000,retryAfterCueMs:20000,recheckAfterRetryMs:25000,maxRechecks:3});
    const tick=(nowMs:number,preparation=false)=>p.sample({ready:true,busy:false,nowMs,preparation});
    tick(0);tick(10000);tick(30000);
    const {bot,snap}=fixture(), at=80000;
    const facts:any={world:{key:'world'},performanceActivity:{mode:'idle',scopeId:'a',observedAt:at},
      idleWork:{sampledAtMs:at,preparation:idlePreparation(bot,snap,[])},
      readiness:{at},liveQueue:{observedAt:at,running:null,hold:null,waiting:[]}};
    expect(describeIdleWork(facts.idleWork).join('')).toContain('19');
    expect(p.preparationOpportunity(facts,at+11000)).toBeUndefined();
    for (const key of ['engaging','submerged','escaping','commandBusy','pausedGoalsOnly','collaboration']) {
      expect(p.preparationOpportunity({...facts,readiness:{at,[key]:true}},at)).toBeUndefined();
    }
    expect(p.preparationOpportunity(facts,at)).toContain('iron_chestplate');
    expect(tick(at,true)).toBe('recheck');
    expect(p.preparationOpportunity(facts,at)).toBeUndefined();
    expect(tick(110000,true)).toBeNull();
    p.reset();
    expect(p.preparationOpportunity(facts,at)).toBeUndefined();
  });
});
