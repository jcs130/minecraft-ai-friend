import { createRequire } from 'node:module';
import { afterEach, expect, it, vi } from 'vitest';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { methodHarness } from './method-harness.ts';
import { missingStationStep } from '../core/station-dependency.ts';
import type { SkillCall } from '../core/skills.ts';

const dep=createRequire(createRequire(import.meta.url).resolve('mineflayer'));
const clean:Array<()=>void>=[];
afterEach(()=>{for(const close of clean.splice(0))close()});

function setup(version='1.21.1') {
  const h=methodHarness(version);
  clean.push(h.close);
  const bot=h.bot as unknown as Bot;
  const Recipe=dep('prismarine-recipe')(bot.registry).Recipe;
  const Item=dep('prismarine-item')(bot.registry);
  const put=(slot:number,name:string,count=1)=>{
    bot.inventory.slots[slot]=new Item(bot.registry.itemsByName[name]!.id,count);
  };
  Object.assign(bot, { recipesAll: (id:number)=>Recipe.find(id,null) });
  bot.inventory.items=()=>bot.inventory.slots.slice(9,45).filter((it):it is NonNullable<typeof it>=>Boolean(it));
  put(9,'cobblestone',21);
  put(10,'jungle_planks',2);
  put(11,'cooked_cod',12);
  put(12,'cod');
  put(13,'coal',10);
  const bench:SkillCall={skill:'build',material:'crafting_table',anchors:[[1,64,0]]};
  const furnace:SkillCall={skill:'craft',item:'furnace',count:1};
  const smelt:SkillCall={skill:'smelt',input:'cod',count:1,fuel:'coal'};
  return {h,bot,bench,furnace,smelt,put};
}
it.each(['1.21.1','1.21.11'])('keeps the root failure, skips dependent station use and preserves independent work on %s',async version=>{
  const {h,bench,furnace,smelt}=setup(version);
  const report=vi.spyOn(h.world as any,'onTaskReport');
  const task=h.exec.submitDetailed([bench,furnace,smelt,{skill:'chat',text:'independent'}],'append');
  expect(task.accepted).toBe(true);
  await vi.waitFor(()=>expect(report.mock.calls.some(([r]) => r.kind === 'blocked')).toBe(true));
  expect(h.said).toEqual(['independent']);
  const result=report.mock.calls.map(([r])=>r).find(r=>r.kind==='blocked');
  expect(result.text).toContain('工作台');
  expect(result.text).not.toContain('先 craft 一个熔炉');
  expect(result.steps.map((s:any)=>s.outcome)).toEqual(['fail','skip','skip','ok']);
});
it('uses the actual recipe and only blocks a missing station',()=>{
  const {bot,bench,furnace,smelt,put}=setup();
  const edge=(prev:SkillCall,next:SkillCall)=>missingStationStep(bot,[prev,next],1,['fail']);
  expect(edge(bench,furnace)).toEqual({step:1,label:'工作台'});
  expect(edge(bench,{skill:'craft',item:'stick',count:1})).toBeUndefined();
  expect(edge(furnace,smelt)).toEqual({step:1,label:'炉子'});
  expect(edge(furnace,{...smelt,at:[5,64,0]})).toBeUndefined();
  expect(edge(furnace,{...smelt,needs:[]})).toBeUndefined();
  put(19,'crafting_table');
  expect(edge(bench,furnace)).toBeUndefined();
  put(20,'smoker');
  expect(edge(furnace,smelt)).toBeUndefined();
});
it('defers to the skill for an existing workstation or uncertain inventory',()=>{
  const {h,bot,furnace,smelt}=setup();
  const edge=()=>missingStationStep(bot,[furnace,smelt],1,['fail']);
  expect(edge()).toBeDefined();
  const item=bot.inventory.slots[10];
  Object.assign(bot.inventory,{selectedItem:item});
  expect(edge()).toBeUndefined();
  Object.assign(bot.inventory,{selectedItem:null});
  h.set(1,64,0,'furnace');
  bot.findBlocks=()=>[new Vec3(1,64,0)];
  expect(edge()).toBeUndefined();
  bot.findBlocks=()=>[];
  expect(missingStationStep(bot,[furnace,smelt],1,['ok'])).toBeUndefined();
});

it('keeps the ordinary skill error path when the world or recipe lookup is unavailable', () => {
  const { bot, bench, furnace, smelt } = setup();
  const edge = () => missingStationStep(bot, [bench, furnace], 1, ['fail']);
  // The built-in tagged furnace recipe remains available even without recipesAll.
  // Remove that registry only for the unknown-recipe fixture.
  const registry = Object.create(bot.registry);
  Object.defineProperty(registry, 'version', {value: { minecraftVersion: 'unknown' }});
  Object.assign(bot, {registry});
  bot.recipesAll = () => [];
  expect(edge()).toBeUndefined();
  bot.recipesAll = () => { throw new Error('registry missing'); };
  expect(edge()).toBeUndefined();
  bot.findBlocks = () => { throw new Error('unloaded column'); };
  expect(missingStationStep(bot, [furnace, smelt], 1, ['fail'])).toBeUndefined();
});
