import { describe, expect, it, vi } from 'vitest';
import { methodHarness } from './method-harness.ts';
import { resolveFindTarget, skillFind, findBlockObservation, findObservedSummary } from '../core/skills-gather.ts';
import { zhName } from '../core/names.ts';
import { unknownUseTargetText, isKnownTarget } from '../core/entity-facts.ts';
import { FindObservationCache } from '../core/search-observation.ts';
import { tradingProfession } from '../src/client/index.ts';
import { Vec3 } from 'vec3';

it.each(['1.21.1','1.21.11'])('filters find by visible adult vanilla profession, preserving actual identity (%s)', async version=>{
  const r=methodHarness(version);
  try{
    const bot=r.bot as never;
    const ctx={aborted:()=>false,search:{history:new FindObservationCache(),
      scope:()=>({realm:'fixture',dimension:'overworld',connectionGeneration:1})}} as never;
    const merchant=(id:number,x:number,role:number)=>{
      const metadata:unknown[]=[];
      metadata[18]={villagerProfession:role};
      return {id,name:'villager',type:'mob',isValid:true,position:new Vec3(x,64,2),metadata};
    };
    const adult=merchant(301,4,4),other=merchant(302,1,5),child=merchant(303,2,4),old=merchant(304,2,4);
    child.metadata[16]=true;
    old.isValid=false;
    Object.assign(r.bot.entities,{301:adult,302:other,303:child,304:old});
    Object.assign(r.bot.world,{raycast:()=>null});
    expect(tradingProfession('mortician')).toBeUndefined();
    expect(tradingProfession('custom:cleric')).toBeUndefined();
    for (const target of ['cleric','牧师','minecraft:cleric']) {
      expect(resolveFindTarget(bot,target)).toMatchObject({entityName:'villager',profession:'牧师'});
      const hint=unknownUseTargetText(bot,target);
      expect(hint).toContain('villager');
      expect(hint).not.toContain('"at"');
      for(const direction of [undefined,'east'] as const){
        const text=await skillFind(bot,target,direction,24,ctx);
        expect(text).toMatch(/牧师.*entityId=301.*use target:"villager"/u);
        expect(text).not.toMatch(/entityId=30[234]/u);
      }
    }
    Object.assign(r.bot.world,{raycast:()=>({})});
    expect(await skillFind(bot,'farmer',undefined,24,ctx)).not.toContain('entityId=302');
    Object.assign(r.bot.players,{cleric:{}});
    expect(isKnownTarget(bot,'cleric')).toBe(true);
    const modded={registry:{entitiesByName:{farmer:{},villager:{}},blocksByName:{}}} as never;
    expect(resolveFindTarget(modded,'farmer')).toEqual({ids:[],entityName:'farmer'});
  }finally{r.close();}
});



it('find maps crop item queries to planted blocks when the registry omits their drops',()=>{
  const crop = { id:21, name:'beetroots', drops:[] };
  const reg = { blocksByName:{beetroots:crop}, itemsByName:{beetroot:{id:42}}, entitiesByName:{} };
  const bot = { registry:reg } as never;
  for(const name of ['beetroot','minecraft:beetroot']){
    expect(resolveFindTarget(bot,name)).toEqual({ids:[21],entityName:null});
    expect(findBlockObservation(bot,name,'beetroots').sourceItem).toBe('beetroot');
  }
  expect(resolveFindTarget(bot,'other:beetroot').ids).toEqual([]);
  Object.assign(reg.entitiesByName,{beetroot:{id:17}});
  expect(resolveFindTarget(bot,'beetroot').entityName).toBe('beetroot');
  Object.assign(reg.blocksByName,{beetroot:{id:13,name:'beetroot'}});
  expect(resolveFindTarget(bot,'beetroot').ids).toEqual([13]);
});

describe('ambiguous entity and item search names', () => {
  it('keeps live chicken search distinct from the chicken food item in all receipts', async () => {
    const r = methodHarness();
    let clock = Date.now();
    const now = vi.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      Object.assign((r.world as any).bridge, { connected: true });
      expect(resolveFindTarget(r.bot as never, 'chicken')).toEqual({ ids: [], entityName: 'chicken' });
      const call = () => r.world.tools().find(t => t.name === 'mc_do')!.handler(
        { steps: [{ skill: 'find', target: 'chicken', distance: 32 }] }, { role: 'test', log: r.host.log });
      for (let n = 0; n < 3; n++) {
        const accepted = await call();
        const text = typeof accepted === 'string' ? accepted : accepted.text;
        expect(text).toContain('找鸡');
        expect(text).not.toContain('生鸡肉');
        await vi.waitFor(() => expect(r.exec.status().running).toBeNull(), { interval: 5, timeout: 1000 });
        const last = r.world.requestFacts()!.parts!.find(p => p.key === 'lastTask')!.text;
        expect(last).toContain('没看见鸡');
        expect(last).not.toContain('生鸡肉');
        clock += 21_000;
      }
      const retried = await call();
      expect(retried).not.toHaveProperty('failed');
      expect(retried).toMatchObject({ text: expect.stringContaining('搜索未命中鸡') });
      expect((retried as { text: string }).text).not.toContain('生鸡肉');
      await vi.waitFor(() => expect(r.exec.status().running).toBeNull(), { interval: 5, timeout: 1000 });
      expect(r.world.requestFacts()!.parts!.find(p => p.key === 'lastTask')!.text).toContain('没看见鸡');
      expect(zhName('chicken')).toBe('生鸡肉');
    } finally { now.mockRestore(); r.close(); }
  });
});


it('native full find schema advertises only implemented targets with actionable recovery', async () => {
  const r = methodHarness();
  try {
    const tool = r.world.tools().find(t => t.name === 'mc_do')!;
    expect(JSON.stringify(tool)).not.toContain('敌对生物类别写 hostile');
    expect(resolveFindTarget(r.bot as never, 'log').ids.length).toBeGreaterThan(0);
    expect(resolveFindTarget(r.bot as never, 'zombie')).toEqual({ ids: [], entityName: 'zombie' });
    expect(resolveFindTarget(r.bot as never,'#ores').ids).toContain(r.bot.registry.blocksByName.coal_ore.id);
    expect(resolveFindTarget(r.bot as never,'#constructor').ids).toEqual([]);
    for (const target of ['hostile', 'tree']) {
      expect(resolveFindTarget(r.bot as never, target)).toEqual({ ids: [], entityName: null });
      await expect(skillFind(r.bot as never, target, undefined, 32, {} as never)).rejects.toThrow(/mc_help.*find.*mc_knowledge/s);
    }
  } finally { r.close(); }
});

it('find drop-index receipts retain source coordinates without claiming visible apples or guaranteed loot',()=>{
 const r=methodHarness();try{
  const leaves=r.bot.registry.blocksByName.oak_leaves;
  expect(resolveFindTarget(r.bot as never,'apple').ids).toContain(leaves.id);
  const source=findBlockObservation(r.bot as never,'apple',leaves.name);
  expect(source.what).toContain('橡木树叶');expect(source.what).toContain('不保证产出');expect(source.sourceItem).toBe('apple');
  const hit={x:1,y:64,z:2,entity:false,...source};
  expect(findObservedSummary([hit],'苹果')).toContain('不是苹果数量');
  expect(findObservedSummary([hit],'苹果')).not.toBe('1 处苹果');
  const exact=findBlockObservation(r.bot as never,'oak_log','oak_log');
  expect(exact).toEqual({what:'橡木原木'});
  expect(findObservedSummary([{...hit,...exact,sourceItem:undefined}],'橡木原木')).toBe('1 处橡木原木');
 }finally{r.close()}
});
