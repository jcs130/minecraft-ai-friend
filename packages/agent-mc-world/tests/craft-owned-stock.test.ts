import {createRequire} from 'node:module';
import {EventEmitter} from 'node:events';
import {afterEach, expect, it, vi} from 'vitest';
import {skillCraft} from '../core/skills-craft.ts';
import {skillStow} from '../core/skills-container.ts';
import {precheckStep} from '../core/precheck.ts';
import {Executor, type TaskReport} from '../core/executor.ts';
import {Vec3} from 'vec3';

const require = createRequire(createRequire(import.meta.url).resolve('mineflayer'));
const registry = require('prismarine-registry')('1.21.1');
const Item = require('prismarine-item')(registry);
const Recipe = require('prismarine-recipe')(registry).Recipe;
afterEach(() => vi.useRealTimers());
function rig(stock: Record<string, number>) {
  const slots = Array(46).fill(null);
  Object.entries(stock).forEach(([name, count], i) => {slots[9 + i] = new Item(registry.itemsByName[name].id, count);});
  const bot = Object.assign(new EventEmitter(), {registry, version: '1.21.1',
    _client: new EventEmitter(), inventory: {slots, selectedItem: null, items: () => slots.filter(Boolean)},
    currentWindow: null, findBlocks: () => [], recipesAll: (id: number) => Recipe.find(id, null),
    craft: vi.fn(async () => {}), game: {dimension: 'overworld'}});
  return {bot, slots};
}
const ctx = {aborted: () => false};
it.each(['crafting_table', 'iron_pickaxe'])('labels confirmed recipe gaps for %s without claiming a craft', async item => {
  const r=rig({});
  await expect(skillCraft(r.bot as never,{skill:'craft',item,count:1},ctx as never))
    .rejects.toMatchObject({code:'craft-ingredients-short'});
  expect(r.bot.craft).not.toHaveBeenCalled();
});
it.each(['crafting_table', 'iron_ingot', 'netherite_pickaxe'])('owned %s is not evidence of a new craft', async item => {
  const r = rig({[item]: 3}), before = r.slots.slice();
  await expect(skillCraft(r.bot as never, {skill: 'craft', item, count: 1}, ctx as never)).rejects.toThrow(/未现场/);
  expect(r.bot.craft).not.toHaveBeenCalled(); expect(r.slots).toEqual(before);
});
it('an explicit has expectation cannot turn an unperformed craft into executor success', async () => {
  vi.useFakeTimers();
  const r = rig({netherite_pickaxe: 1}), reports: TaskReport[] = [];
  Object.assign(r.bot, {entity: {id: 1, position: new Vec3(.5, 64, .5), onGround: true},
    health: 20, food: 20, entities: {}, players: {},
    blockAt: (position: Vec3) => ({name: 'air', stateId: 0, position, boundingBox: 'empty', getProperties: () => ({})}),
    setControlState: vi.fn(), pathfinder: {stop: vi.fn(), setGoal: vi.fn(), isMoving: () => false}});
  const log = {child() {return this;}, info() {}, warn() {}, error() {}, debug() {}, trace() {}, emit() {}};
  const exec = new Executor({getBot: () => r.bot as never, report: report => reports.push(report),
    nextId: () => 1, fleeHealth: () => 0, log: log as never});
  try {
    expect(exec.submitDetailed([{skill: 'craft', item: 'netherite_pickaxe', count: 1,
      expect: {has: {item: 'netherite_pickaxe', count: 1}}}], 'append').accepted).toBe(true);
    await vi.runAllTimersAsync();
    expect(reports.at(-1)?.kind).toBe('blocked');
    expect(reports.at(-1)?.steps?.[0].outcome).toBe('fail');
    expect(r.bot.craft).not.toHaveBeenCalled(); expect(r.slots[9].count).toBe(1);
  } finally {exec.shutdown();}
});
it('precheck reports missing ingredients even when the requested output is already owned', () => {
  const r = rig({crafting_table: 2});
  expect(precheckStep(r.bot as never, {skill: 'craft', item: 'crafting_table', count: 1},
    {resolve: () => null, blockAt: () => null, cellsOf: () => null})).toMatchObject({rule: 'craft.short'});
});
it('existing stock plus a real inventory gain succeeds and consumes ingredients', async () => {
  const r = rig({oak_planks: 8, oak_log: 1});
  r.bot.craft.mockImplementation(async () => {r.slots[9].count += 4; r.slots[10] = null;});
  const result = await skillCraft(r.bot as never, {skill: 'craft', item: 'oak_planks', count: 4}, ctx as never);
  expect(r.bot.craft).toHaveBeenCalledOnce(); expect(r.slots[9].count).toBe(12);
  expect(result).toContain('4'); expect(r.slots[10]).toBeNull();
});
it('a craft call with no new output remains blocked even if stock already satisfies has', async () => {
  vi.useFakeTimers();
  const r = rig({oak_planks: 8, oak_log: 1});
  const result = expect(skillCraft(r.bot as never, {skill: 'craft', item: 'oak_planks', count: 4}, ctx as never))
    .rejects.toThrow(/没|未|多/);
  await vi.runAllTimersAsync(); await result;
  expect(r.bot.craft).toHaveBeenCalledOnce(); expect(r.slots[9].count).toBe(8);
});

it.each([false,true])('protects a pending delivery against ingredient conversion (grid %s)',async grid=>{
  const r=rig({bone:20});
  const call=grid ? {skill:'craft' as const,grid:[['bone']],count:1}
    : {skill:'craft' as const,item:'bone_meal',count:3};
  await expect(skillCraft(r.bot as never,call,{...ctx,deliveryStock:()=>new Map([['bone',33]])} as never))
    .rejects.toThrow(/待交付 bone.*随身 20.*可用 0/);
  expect(r.bot.craft).not.toHaveBeenCalled();
  expect(r.slots[9].count).toBe(20);
});
it('spends only a surplus and keeps non-delivery project inputs usable',async()=>{
  const r=rig({bone:21,bone_meal:2});
  r.bot.craft.mockImplementation(async()=>{r.slots[9].count--;r.slots[10].count+=3;});
  const c={...ctx,deliveryStock:()=>new Map([['bone',20]]),materialFloor:()=>56};
  const call={skill:'craft' as const,item:'bone_meal',count:3};
  await skillCraft(r.bot as never,call,c as never);
  await expect(skillCraft(r.bot as never,call,c as never)).rejects.toThrow(/待交付/);
  expect(r.bot.craft).toHaveBeenCalledTimes(1);
  expect(r.slots[9].count).toBe(20);
  c.deliveryStock=()=>new Map();
  await skillCraft(r.bot as never,call,c as never);
  expect(r.slots[9].count).toBe(19);
});
it('rechecks a newly committed supply immediately before crafting',async()=>{
  const r=rig({bone:2});
  let held=0;
  const c={...ctx,deliveryStock:()=>new Map([['bone',++held===1?1:2]])};
  await expect(skillCraft(r.bot as never,{skill:'craft',item:'bone_meal',count:3},c as never)).rejects.toThrow(/待交付/);
  expect(r.bot.craft).not.toHaveBeenCalled();
});

it.each([12,56])('keeps partial production separate from pre-existing stock, request %i',async count=>{
  vi.useFakeTimers();
  const r=rig({arrow:31,feather:2,stick:14,flint:16}), reports: TaskReport[]=[];
  Object.assign(r.bot, {entity: {id: 1, position: new Vec3(.5, 64, .5), onGround: true},
    health: 20, food: 20, entities: {}, players: {},
    blockAt: (position: Vec3) => ({name: 'air', stateId: 0, position, boundingBox: 'empty', getProperties: () => ({})}),
    setControlState: vi.fn(), pathfinder: {stop: vi.fn(), setGoal: vi.fn(), isMoving: () => false}});
  const log = {child() {return this;}, info() {}, warn() {}, error() {}, debug() {}, trace() {}, emit() {}};
  const exec = new Executor({getBot: () => r.bot as never, report: report => reports.push(report),
    nextId: () => 1, fleeHealth: () => 0, log: log as never});
  const table = new Vec3(.5,64,1.5);
  Object.assign(r.bot,{findBlocks:()=>[table], blockAt:(pos:Vec3)=>pos.equals(table)
    ? {name:'crafting_table',type:registry.blocksByName.crafting_table.id,stateId:1,position:pos,boundingBox:'block',getProperties:()=>({})}
    : {name:'air',stateId:0,position:pos,boundingBox:'empty',getProperties:()=>({})}});
  r.bot.craft.mockImplementation(async()=>{
    if (!r.slots[10]) throw new Error('redundant attempt');
    r.slots[9].count+=4;
    if (--r.slots[10].count===0) r.slots[10]=null;
    r.slots[11].count--;
    r.slots[12].count--;
  });
  try {
    expect(exec.submitDetailed([{skill:'craft',item:'arrow',count}], 'append').accepted).toBe(true);
    await vi.runAllTimersAsync();
    const step=reports.at(-1)?.steps?.[0];
    expect(step,step?.line).toMatchObject({outcome:'partial',decision:{status:'partial',completed:8,remaining:count-8,unit:'items',retryable:false}});
    expect(step?.detail?.text).toContain('31→39');
    expect(step?.detail?.text).toContain('羽毛×1');
    expect(r.bot.craft).toHaveBeenCalledTimes(2);
  } finally {exec.shutdown();}
});

it('reads a real Java chest stack when crafting or finding storage fails, with no implicit placement', async () => {
  const {bot,slots}=rig({chest:1,cobblestone:64});
  const before=slots.slice();
  const request={skill:'craft',item:'chest',count:1} as const;
  await expect(skillCraft(bot as never,request,ctx as never)).rejects.toThrow(/未现场合成.*chest.*build.*stow/u);
  await expect(skillCraft(bot as never,request,{...ctx,materialFloor:()=>1} as never)).rejects.not.toThrow(/无需再造/u);
  await expect(skillStow(bot as never,{skill:'stow',item:'cobblestone',count:64},ctx as never)).rejects.toThrow(/chest.*build.*stow/u);
  await expect(skillStow(bot as never,{skill:'stow',item:'dirt',count:26},ctx as never))
    .rejects.toThrow(/包里没有泥土.*随身.*0.*存/u);
  expect(bot.craft).not.toHaveBeenCalled();
  expect(slots).toEqual(before);
});
