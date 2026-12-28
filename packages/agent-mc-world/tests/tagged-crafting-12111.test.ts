import deployed from '../core/data/crafting-tags-1.21.11.json' with {type:'json'};
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { taggedCraftChoice, taggedRecipeIngredients } from '../core/tagged-crafting.ts';
import { readMinecraftKnowledge } from '../core/knowledge.ts';
import { precheckStep } from '../core/precheck.ts';
import { skillCraft, craftNeeds, type CraftRecipeLike } from '../core/skills-craft.ts';

const dependency = createRequire(createRequire(import.meta.url).resolve('mineflayer'));
const version = '1.21.11';
const registry = dependency('prismarine-registry')(version);
const Item = dependency('prismarine-item')(registry);
const Recipe = dependency('prismarine-recipe')(registry).Recipe;
const id = (name: string) => registry.itemsByName[name].id;
function rig(stock: Record<string,number>) {
  const slots = Array(46).fill(null);
  Object.entries(stock).forEach(([k,n],i) => { slots[9+i] = new Item(id(k), n); });
  return Object.assign(new EventEmitter(), {registry, version, _client:new EventEmitter(),
    inventory:{slots,selectedItem:null,items:()=>slots.filter(Boolean)}, currentWindow:null,
    findBlocks:()=>[], recipesAll:(n:number)=>Recipe.find(n,null), game:{dimension:'overworld'},
    craft:vi.fn(async (_recipe:CraftRecipeLike) => {})});
}
const deps = {resolve:()=>null,blockAt:()=>null,cellsOf:()=>null};

it('pairs the cheapest unmet recipe with its own quantities and respects reserved stock', async () => {
  const bot = rig({oak_planks:1});
  const stock = taggedCraftChoice(bot as never,'stick',4)!;
  expect(stock.recipe).toBeNull();
  expect(stock.needs).toContain('任意木板×2');
  expect(stock.shortfall).toContain('任意木板需2、随身1、至少差1');
  const call = { skill:'craft' as const, item:'stick', count:4 };
  expect(precheckStep(bot as never,call,deps)?.text).toContain(stock.shortfall);
  await expect(skillCraft(bot as never,call,{aborted:()=>false} as never)).rejects.toThrow(stock.shortfall);
  expect(bot.craft).not.toHaveBeenCalled();
  const withLog = taggedCraftChoice(rig({oak_planks:1,spruce_log:1}) as never,'stick',4)!;
  expect(withLog.shortfall).toContain('spruce_log×1');
  const raw = rig({bamboo:1,oak_log:1});
  expect(taggedCraftChoice(raw as never,'stick',1)?.shortfall).toContain('oak_log×1');
  expect(taggedCraftChoice(raw as never,'stick',1,new Map([['oak_log',1]]))?.needs).toBe('竹子×2');
  const reserved = new Map([['spruce_log',1],['birch_planks',1]]);
  const alternatives = rig({oak_planks:1,birch_planks:1,spruce_log:1});
  const keep = taggedCraftChoice(alternatives as never,'stick',4,reserved)!;
  expect(keep.shortfall).toBe(stock.shortfall);
  expect(taggedCraftChoice(alternatives as never,'stick',4)?.recipe?.result.count).toBe(4);
  expect(taggedCraftChoice(rig({bamboo:1}) as never,'stick',1)).toMatchObject({
    needs:'竹子×2',shortfall:expect.stringContaining('竹子需2、随身1、至少差1'),
  });
  expect(taggedCraftChoice(rig({bamboo:2}) as never,'stick',4)?.recipe?.result.count).toBe(1);
  expect(taggedCraftChoice(rig({oak_planks:1}) as never,'stick',5)?.shortfall).toContain('任意木板需4、随身1、至少差3');
});

it.each(['oak_log','oak_wood','stripped_oak_log','stripped_oak_wood'])('resolves oak planks from %s before and during craft', name => {
  const bot = rig({[name]:5});
  expect(precheckStep(bot as never, {skill:'craft',item:'oak_planks',count:8}, deps)).toBeNull();
  const plan = taggedCraftChoice(bot as never, 'oak_planks',8)?.recipe;
  expect(plan).toMatchObject({requiresTable:false,result:{id:id('oak_planks'),count:4}});
  expect([...craftNeeds(plan!)]).toEqual([[id(name),1]]);
  expect(taggedRecipeIngredients(bot as never, 'oak_planks')[0].slots[0]).toContain(name);
  expect(bot.inventory.items()[0].count).toBe(5);
});
it('does not mix species, assume loot, or require an already crafted product', async () => {
  const bot = rig({dark_oak_log:4, oak_planks:4});
  expect(taggedCraftChoice(bot as never, 'oak_planks')?.recipe).toBeNull();
  await expect(skillCraft(bot as never,{skill:'craft',item:'oak_planks',count:4},{aborted:()=>false} as never))
    .rejects.toThrow(/未现场/);
  expect(bot.craft).not.toHaveBeenCalled();
});
it('suggests one carried log for a seven-plank chest without replacing an explicit oak order', async () => {
  const bot = rig({oak_planks:7,jungle_log:4});
  const hint = JSON.stringify({skill:'craft',item:'jungle_planks',count:4});
  for (const item of ['chest','oak_planks']) {
    const call = {skill:'craft' as const,item,count:item === 'chest' ? 1 : 8};
    const note = precheckStep(bot as never, call, deps);
    expect(note?.rule).toBe('craft.short');
    expect(note?.text).toContain(item === 'chest' ? '任意木板需8、随身7、至少差1' : '不能替代指定的 oak_planks');
    expect(note?.text).toContain('jungle_log×1');
    expect(note?.text).toContain(hint);
    expect(taggedCraftChoice(bot as never,item,call.count)?.recipe).toBeNull();
    await expect(skillCraft(bot as never,call,{aborted:()=>false} as never)).rejects.toThrow(hint);
  }
  expect(bot.craft).not.toHaveBeenCalled();
  expect(bot.inventory.items().map(it=>it.count)).toEqual([7,4]);
  expect(precheckStep(bot as never,JSON.parse(hint),deps)).toBeNull();
  const bamboo = taggedCraftChoice(rig({bamboo_block:1}) as never,'chest')!;
  expect(bamboo.shortfall).toContain('"item":"bamboo_planks","count":2');
  expect(taggedCraftChoice(rig({oak_planks:3,jungle_log:2}) as never,'white_bed')?.shortfall).not.toContain('jungle_planks');
  expect(taggedCraftChoice(rig({}) as never,'chest')?.shortfall).not.toContain('"skill":"craft"');
});
it('rebinds a second batch after the server consumed the last log without changing the output', async () => {
  const bot = rig({oak_log:1,oak_wood:1});
  const consumed:string[] = [];
  bot.craft.mockImplementation(async recipe => {
    const slots=bot.inventory.slots;
    const [[key,n]]=craftNeeds(recipe);
    const slot=slots.findIndex(it=>it?.type===key && it.count>=n);
    if(slot===-1) throw Error('wrong input');
    consumed.push(slots[slot].name);
    slots[slot]=null;
    slots[30]=new Item(id('oak_planks'), (slots[30]?.count??0) + 4);
  });
  await skillCraft(bot as never,{skill:'craft',item:'oak_planks',count:8},{aborted:()=>false} as never);
  expect(consumed.sort()).toEqual(['oak_log','oak_wood']);
  expect(bot.inventory.slots[30]?.count).toBe(8);
});
it('matches mixed planks and checks exact bed colors, stone materials and versioned bamboo yield', () => {
  const bot = rig({oak_planks:5,pale_oak_planks:3,white_wool:2,black_wool:1,blackstone:8});
  expect([...craftNeeds(taggedCraftChoice(bot as never,'chest')!.recipe!)])
    .toEqual([[id('oak_planks'),5],[id('pale_oak_planks'),3]]);
  expect(taggedCraftChoice(bot as never,'white_bed')?.recipe).toBeNull();
  expect(taggedCraftChoice(bot as never,'furnace')?.recipe).toBeTruthy();
  expect(taggedCraftChoice(rig({bamboo:2}) as never,'stick')?.recipe?.result.count).toBe(1);
  expect(taggedCraftChoice(rig({bamboo_block:1}) as never,'bamboo_planks')?.recipe?.result.count).toBe(2);
});
it('keeps compact vanilla knowledge consistent with the SDK without implying a server receipt', () => {
  const result = readMinecraftKnowledge({action:'get',id:'recipe/oak_planks'},version) as any;
  const choices = result.entry?.ingredientGroups;
  expect(choices?.['minecraft:oak_logs']).toEqual(['oak_log','oak_wood','stripped_oak_log','stripped_oak_wood']);
  expect(result.entry?.ingredientGroups?.['minecraft:spruce_logs']).toBeUndefined();
});

it('can realize every tagged output in the exact version from its own declared slots', () => {
  const empty=rig({});
  expect(Object.keys(deployed.recipes)).toHaveLength(94);
  for (const [item, recipes] of Object.entries(deployed.recipes)) {
    const alternatives=taggedRecipeIngredients(empty as never,item);
    expect(alternatives,item).toHaveLength(recipes.length);
    for (const variant of alternatives) {
      const stock:Record<string,number>={};
      for (const slot of variant.slots) {
        expect(slot.every(name => registry.itemsByName[name]), item).toBe(true);
        const input=slot[0]!;
        stock[input]=(stock[input]??0)+1;
      }
      const sample=rig(stock);
      const plan=taggedCraftChoice(sample as never,item)?.recipe;
      expect(plan?.result,item).toEqual({id:id(item),count:variant.output});
      for(const [type,used] of craftNeeds(plan!)) {
        expect(used,item).toBeLessThanOrEqual(stock[registry.items[type].name]??0);
      }
    }
  }
});

it('resolves interchangeable ingredients against carried amounts outside a delivery hold', () => {
  const bot = rig({oak_planks:8,pale_oak_planks:8});
  const keep = new Map([['oak_planks',8]]);
  const choice = taggedCraftChoice(bot as never,'chest',1,keep);
  expect([...craftNeeds(choice!.recipe!)]).toEqual([[id('pale_oak_planks'),8]]);
  keep.set('pale_oak_planks',1);
  expect(taggedCraftChoice(bot as never,'chest',1,keep)?.recipe).toBeNull();
});

it.each([3,6,8])('names the accepted metal and carried furnace input without spending it (%i)', async n => {
  const bot=rig({stick:2,raw_copper:n});
  const request={skill:'craft' as const,item:'copper_pickaxe',count:1};
  const note=precheckStep(bot as never,request,deps);
  expect(note?.rule).toBe('craft.short');
  const detail=taggedCraftChoice(bot as never,request.item)?.shortfall;
  expect(detail).toContain('#minecraft:copper_tool_materials需3、随身0、至少差3');
  expect(detail).toContain('copper_ingot');
  expect(detail).toContain('raw_copper×'+n);
  expect(detail).toContain('smelt');
  expect(detail).toContain('不必再取');
  expect(note?.text).toContain(detail);
  await expect(skillCraft(bot as never,request,{aborted:()=>false} as never)).rejects.toThrow(detail);
  expect(bot.craft).not.toHaveBeenCalled();
  expect(bot.inventory.items().map(x=>x.count)).toEqual([2,n]);
});

it('checks only the missing share and never credits raw ore, unknown items or reservations', () => {
  const bot=rig({raw_copper:5,copper_ingot:1,stick:2});
  const before=taggedCraftChoice(bot as never,'copper_pickaxe',2);
  expect(before?.shortfall).toContain('需6、随身1、至少差5');
  expect(before?.shortfall).toContain('raw_copper×5');
  expect(before?.shortfall).toContain('不必再取');
  const held=taggedCraftChoice(bot as never,'copper_pickaxe',2,new Map([['raw_copper',3]]));
  expect(held?.shortfall).toContain('raw_copper×2');
  expect(held?.shortfall).not.toContain('不必再取');
  const all=taggedCraftChoice(bot as never,'copper_pickaxe',1,new Map([['raw_copper',5]]));
  expect(all?.shortfall).not.toContain('raw_copper');
  expect(all?.recipe).toBeNull();
  const enough=taggedCraftChoice(rig({copper_ingot:3,stick:2,raw_copper:9}) as never,'copper_pickaxe');
  expect(enough?.recipe).toBeTruthy();
  expect(enough?.shortfall).toBeUndefined();
  const none=taggedCraftChoice(rig({raw_gold:8,stick:2}) as never,'copper_pickaxe');
  expect(none?.shortfall).toContain('copper_ingot');
  expect(none?.shortfall).not.toContain('smelt');
});

it('uses the live tags for wooden tools and permits only a real one-step log conversion', () => {
  const choice=taggedCraftChoice(rig({stick:2,oak_planks:1,spruce_log:1}) as never,'wooden_pickaxe');
  expect(choice?.recipe).toBeNull();
  expect(choice?.shortfall).toContain('任意木板');
  expect(choice?.shortfall).toContain('"item":"spruce_planks","count":4');
  const unrelated=taggedCraftChoice(rig({stick:2}) as never,'wooden_pickaxe');
  expect(unrelated?.shortfall).not.toContain('spruce_log');
});

it('offers an already held durable item for use only, never as credit for a failed craft',async()=>{
  const bot=rig({stone_pickaxe:1,stick:2,raw_copper:3});
  await expect(skillCraft(bot as never,{skill:'craft',item:'stone_pickaxe',count:1},{aborted:()=>false} as never))
    .rejects.toThrow(/未现场合成.*耐久/);
  expect(bot.craft).not.toHaveBeenCalled();
});

it('uses a spendable inner batch for a missing component without crediting the outer recipe',()=>{
  const select=(extra:Record<string,number>,keep?:Map<string,number>)=>
    taggedCraftChoice(rig({cobblestone:2,...extra}) as never,'stone_sword',1,keep)!;
  const miss=select({});
  expect(miss.recipe).toBeNull();
  expect(miss.shortfall).toMatch(/木棍需1、随身0、至少差1.*木板配方需2块，随身可用0/);
  const mixed=select({birch_planks:1,spruce_planks:1});
  expect(mixed.recipe).toBeNull();
  expect(mixed.shortfall).toContain('{"skill":"craft","item":"stick","count":4}');
  expect(select({bamboo:2}).shortfall).toContain('{"skill":"craft","item":"stick","count":1}');
  const held=select({birch_planks:1,spruce_planks:1},new Map([['birch_planks',1]]));
  expect(held.shortfall).toContain('随身可用1');
  expect(held.shortfall).not.toContain('可先单做');
  expect(select({dark_oak_log:1}).shortfall).toContain('dark_oak_planks');
  expect(select({dark_oak_log:1},new Map([['dark_oak_log',1]])).shortfall).not.toContain('dark_oak_planks');
  expect(select({stick:1}).recipe).not.toBeNull();
  expect(select({stick:1}).shortfall).toBeUndefined();
  // Two planks reserved by the sword itself cannot also be spent on a handle.
  expect(taggedCraftChoice(rig({birch_planks:2}) as never,'wooden_sword')?.shortfall).not.toContain('可先单做');
  expect(taggedCraftChoice(rig({birch_planks:2}) as never,'stone_sword')?.shortfall).not.toContain('可先单做');
});

it('excludes supplies reserved for handoff from both admission and execution hints',async()=>{
  const bot=rig({cobblestone:2,birch_planks:1,jungle_planks:1});
  const call={skill:'craft' as const,item:'stone_sword',count:1};
  let held=new Map([['birch_planks',1]]);
  const context={...deps,aborted:()=>false,deliveryStock:()=>held};
  const check=async(yes:RegExp,no:RegExp)=>{
    const note=precheckStep(bot as never,call,context);
    expect(note?.rule).toBe('craft.short');
    expect(note?.text).toMatch(yes);
    expect(note?.text).not.toMatch(no);
    const action=skillCraft(bot as never,call,context as never);
    await expect(action).rejects.toThrow(yes);
    await expect(action).rejects.not.toThrow(no);
  };
  await check(/扣除待交付预留.*木板配方需2块，随身可用1/,/可先单做/);
  held.clear();
  await check(/"item":"stick","count":4/,/扣除待交付预留/);
  bot.inventory.slots[10]=new Item(id('oak_log'),1);
  held=new Map([['oak_log',1]]);
  await check(/扣除待交付预留.*随身可用1/,/oak_planks/);
  held.clear();
  await check(/"item":"oak_planks","count":4/,/扣除待交付预留/);
  expect(bot.craft).not.toHaveBeenCalled();
});

it('keeps the precise handoff conflict when the outer recipe itself is reserved',async()=>{
  const bot=rig({cobblestone:2,stick:1});
  const ctx={aborted:()=>false,deliveryStock:()=>new Map([['stick',1]])};
  await expect(skillCraft(bot as never,{skill:'craft',item:'stone_sword',count:1},ctx as never))
    .rejects.toThrow(/待交付 stick.*随身 1.*可用 0/);
  expect(bot.craft).not.toHaveBeenCalled();
});

it('links an unloaded ranged kit to an unreserved actual recipe, never auto-crafting or spending committed stock', async()=>{
  const {unarmedSupplyNote}=await import('../core/combat-resupply.ts');
  const b=rig({cobbled_deepslate:36,stick:8,crossbow:1,bow:3});
  const note=(p:Record<string,number>={})=>unarmedSupplyNote(b as never,()=>new Map(Object.entries(p)));
  expect(note()).toContain('cobbled_deepslate×2');
  expect(note()).toContain('stone_sword');
  expect(note({cobbled_deepslate:35})).not.toContain('stone_sword');
  expect(note({stick:8})).not.toContain('stone_sword');
  expect(b.craft).not.toHaveBeenCalled();
  for (const stack of [{bow:1,arrow:2},{iron_sword:1,bow:1},{oak_planks:3}])
    expect(unarmedSupplyNote(rig(stack as Record<string,number>) as never,()=>new Map())).toBeUndefined();
  b.inventory.selectedItem=new Item(id('stick'),1);
  expect(note()).toBeUndefined();
});
