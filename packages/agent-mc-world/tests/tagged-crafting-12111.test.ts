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
