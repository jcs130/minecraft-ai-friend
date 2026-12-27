import {createRequire} from 'node:module';
import {EventEmitter} from 'node:events';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {skillCraft} from '../core/skills-craft.ts';
import {skillStow,skillTake} from '../core/skills-container.ts';
import {precheckStep, recipeShortageText} from '../core/precheck.ts';
import {ChestBook} from '../core/chests.ts';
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

const mapCall = {skill: 'craft', item: 'map', count: 1} as const;
function depositFixture() {
  const lookup = vi.fn((item: string, dimension: string) => item === 'paper' && dimension === 'overworld'
    ? {item, at: [4, 64, 1] as [number, number, number], deposited: 6, depositedAt: 1000} : undefined);
  const chests = new ChestBook(null).forRealm('fixture', undefined, undefined, undefined, lookup);
  return {lookup, chests, deps: {resolve: () => null, blockAt: () => null, cellsOf: () => null, chests}};
}
it('reports a past personal deposit without counting it as recipe stock at either boundary', async () => {
  const {bot, slots} = rig({compass: 1});
  const before = [...slots];
  const {lookup, chests, deps} = depositFixture();
  const note = precheckStep(bot as never, mapCall, deps);
  expect(note?.rule).toBe('craft.short');
  expect(note?.text).toContain('纸×8');
  expect(note?.text).toContain('本人曾存纸×6@[4,64,1]');
  expect(note?.text).toContain('先核箱内现量和权限，未计入库存');
  await expect(skillCraft(bot as never, mapCall, {...ctx, chests} as never)).rejects.toThrow(note!.text);
  expect(lookup.mock.calls).toEqual([['paper', 'overworld'], ['paper', 'overworld']]);
  expect(bot.craft).not.toHaveBeenCalled();
  expect(slots).toEqual(before);
});
it('does not repeat deposit history after ingredients have reached the bag', () => {
  const {bot} = rig({compass: 1, paper: 6});
  const {lookup, deps} = depositFixture();
  const note = precheckStep(bot as never, mapCall, deps);
  expect(note?.text).toContain('纸×2');
  expect(note?.text).not.toContain('本人曾存');
  expect(lookup).not.toHaveBeenCalled();
});
it('does not pick a chest for one of several equally good ingredient alternatives', () => {
  const {bot} = rig({});
  const {lookup, chests} = depositFixture();
  const alternatives = ['paper', 'book'].map(name => ({ingredients: [{id: registry.itemsByName[name].id}]}));
  const gap = recipeShortageText(bot as never, '产物', 1, alternatives, [], new Map(), chests);
  expect(gap).toContain(' 或 ');
  expect(lookup).not.toHaveBeenCalled();
});
it('keeps the real shortage if an optional storage lookup fails', () => {
  const {bot} = rig({compass: 1});
  const {lookup, deps} = depositFixture();
  lookup.mockImplementation(() => { throw new Error('offline'); });
  const note = precheckStep(bot as never, mapCall, deps);
  expect(lookup).toHaveBeenCalledOnce();
  expect(note?.rule).toBe('craft.short');
  expect(note?.text).toContain('纸×8');
  expect(note?.text).not.toContain('本人曾存');
});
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
function makeStockExecutor(r:ReturnType<typeof rig>,reports:TaskReport[]) {
  Object.assign(r.bot, {entity: {id: 1, position: new Vec3(.5, 64, .5), onGround: true},
    health: 20, food: 20, entities: {}, players: {},
    blockAt: (position: Vec3) => ({name: 'air', stateId: 0, position, boundingBox: 'empty', getProperties: () => ({})}),
    setControlState: vi.fn(), pathfinder: {stop: vi.fn(), setGoal: vi.fn(), isMoving: () => false}});
  const log = {child() {return this;}, info() {}, warn() {}, error() {}, debug() {}, trace() {}, emit() {}};
  let id=0;
  return new Executor({getBot: () => r.bot as never, report: report => reports.push(report),
    nextId: () => ++id, fleeHealth: () => 0, log: log as never});
}
it('an explicit has expectation cannot turn an unperformed craft into executor success', async () => {
  vi.useFakeTimers();
  const r = rig({netherite_pickaxe: 1}), reports: TaskReport[] = [];
  const exec = makeStockExecutor(r,reports);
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
  expect(result).toContain('随身 oak_planks 8→12'); expect(r.slots[10]).toBeNull();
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
    expect(step,step?.line).toMatchObject({outcome:'partial',decision:{status:'partial',producedItem:'arrow',completed:8,remaining:count-8,unit:'items',retryable:false}});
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

it.each([3, 8])('reports just ingredients still missing, independent of held outputs (%i)', async count => {
  const {bot,slots}=rig({arrow:43,feather:1,flint:1});
  const before=slots.slice();
  const call={skill:'craft',item:'arrow',count} as const;
  const note=precheckStep(bot as never,call,{resolve:()=>null,blockAt:()=>null,cellsOf:()=>null});
  expect(note).toMatchObject({rule:'craft.short'});
  expect(note?.text).toContain('木棍×'+Math.ceil(count/4));
  if(count===3) expect(note?.text).not.toMatch(/羽毛|燧石/);
  else for(const name of ['燧石','羽毛']) expect(note?.text).toContain(name+'×1');
  await expect(skillCraft(bot as never,call,ctx as never)).rejects.toMatchObject({
    code:'craft-ingredients-short',message:expect.stringContaining(note!.text),
  });
  await expect(skillCraft(bot as never,call,ctx as never)).rejects.toThrow(/43.*未现场合成/);
  expect(bot.craft).not.toHaveBeenCalled();
  expect(slots).toEqual(before);
});
it('rejects a known missing ingredient before queuing even if finished items are already held', async()=>{
  vi.useFakeTimers();
  const r=rig({arrow:43,feather:1,flint:1}), reports:TaskReport[]=[];
  const exec=makeStockExecutor(r,reports);
  try {
    const result=exec.submitDetailed([{skill:'craft',item:'arrow',count:3}], 'replace');
    expect(result.accepted).toBe(false);
    expect(result.receipt).toMatch(/木棍×1.*43.*未现场合成/);
    expect(result.receipt).not.toMatch(/羽毛×|燧石×/);
    await vi.runAllTimersAsync();
    expect(r.bot.craft).not.toHaveBeenCalled();expect(reports).toHaveLength(0);
  } finally {exec.shutdown();}
});
it('defers a stock decision after a producer, and does not queue a duplicate chest just to store surplus', async()=>{
  vi.useFakeTimers();
  const r=rig({arrow:43,feather:1,flint:1,chest:1}),reports:TaskReport[]=[];
  const exec=makeStockExecutor(r,reports);
  try {
    const chest=exec.submitDetailed([{skill:'craft',item:'chest',count:1}], 'replace');
    expect(chest.accepted).toBe(false);
    expect(chest.receipt).toMatch(/chest.*build.*stow/);
    const read=(r.bot as unknown as {blockAt:(pos:Vec3)=>object}).blockAt;
    Object.assign(r.bot,{blockAt:(pos:Vec3)=>pos.equals(new Vec3(0,64,1))
      ? {...read(pos),name:'chest',boundingBox:'block',stateId:registry.blocksByName.chest.defaultState}
      : read(pos)});
    const plan=exec.submitDetailed([{skill:'take',item:'stick',count:1,at:[0,64,1]},
      {skill:'craft',item:'arrow',count:3}],'append');
    expect(plan.accepted,plan.receipt).toBe(true);
  } finally {exec.shutdown();}
});

it('a shortage cannot interrupt an active job via now, but an append can wait for materials', async () => {
  vi.useFakeTimers();
  const r=rig({arrow:43,feather:1,flint:1}), reports:TaskReport[]=[];
  const exec=makeStockExecutor(r,reports);
  try {
    const first=exec.submitDetailed([{skill:'wait',ticks:3}],'append');
    expect(first.accepted).toBe(true);
    const request=[{skill:'craft',item:'arrow',count:3}] as const;
    const now=exec.submitDetailed([...request],'now');
    expect(now.accepted).toBe(false);
    expect(now.receipt).toContain('木棍×1');
    expect(exec.submitDetailed([...request],'append').accepted).toBe(true);
    await vi.runAllTimersAsync();
    expect(reports.some(r=>r.kind==='cancelled')).toBe(false);
    expect(reports.at(-1)?.kind).toBe('blocked');
    expect(r.bot.craft).not.toHaveBeenCalled();
  } finally {exec.shutdown();}
});

it.each(['layout','delta'])('preflight and direct execution share %s-only ingredient counts', async source => {
  const {bot}=rig({arrow:43,flint:1,feather:1});
  const parts = ['flint','stick','feather'].map(key=>({id:registry.itemsByName[key].id}));
  const output = {id:registry.itemsByName.arrow.id, count:4};
  Object.assign(bot,{recipesAll:()=>[{result:output,...(source==='layout'
    ? {inShape:parts.map(part=>[part])}
    : {delta:[...parts.map(p=>({...p,count:-1})),output]})}]});
  const call={skill:'craft',item:'arrow',count:3} as const;
  const note=precheckStep(bot as never,call,{resolve:()=>null,blockAt:()=>null,cellsOf:()=>null});
  expect(note?.text).toContain('木棍×1');
  expect(note?.text).not.toMatch(/羽毛|燧石/);
  await expect(skillCraft(bot as never,call,ctx as never)).rejects.toThrow(/木棍×1.*未现场合成/);
  expect(bot.craft).not.toHaveBeenCalled();
});

it.each(['gain', 'same', 'spent', 'cursor', 'world', 'rejoin', 'window'] as const)(
  'reports live stock but never retries or credits an interrupted recipe (%s)', async mode => {
    vi.useFakeTimers();
    const r = rig({oak_planks: 5, oak_log: 1}), reports:TaskReport[] = [];
    const exec = makeStockExecutor(r, reports);
    r.bot.craft.mockImplementation(async () => {
      r.slots[10] = null;
      exec.suspend('combat');
      r.slots[9].count += mode === 'spent' ? -1 : mode === 'same' ? 0 : 4;
    });
    try {
      expect(exec.submitDetailed([{skill: 'craft', item: 'oak_planks', count: 4}], 'append').accepted).toBe(true);
      await vi.advanceTimersByTimeAsync(800);
      expect(r.bot.craft).toHaveBeenCalledTimes(1);
      if (mode === 'world') r.bot.game.dimension = 'the_nether';
      if (mode === 'rejoin') r.bot.inventory = {...r.bot.inventory};
      if (mode === 'cursor') Object.assign(r.bot.inventory, {selectedItem: r.slots[9]});
      if (mode === 'window') Object.assign(r.bot, {currentWindow: {id: 7}});
      exec.resume();
      await vi.runAllTimersAsync();
      const report = reports.at(-1), step = report?.steps?.[0];
      expect(report?.kind, report?.text).toBe('blocked');
      expect(step).toMatchObject({outcome:'fail', decision:{status:'unknown', reason:'craft-interrupted',
        retryable:false, completed:null, remaining:null, next_safe_read:{tool:'mc_bag'}}});
      expect(step?.decision?.producedItem).toBeUndefined();
      expect(step?.observedEffect).toBeUndefined();
      expect(r.bot.craft).toHaveBeenCalledTimes(1);
      if (mode === 'gain' || mode === 'spent' || mode === 'same') {
        const delta = mode === 'gain' ? 4 : mode === 'spent' ? -1 : 0;
        expect(step?.decision?.interruptedStock).toEqual({item:'oak_planks', before:5, held:5 + delta, delta});
        expect(report?.text).toContain('5→'+(5+delta));
      } else {
        expect(step?.decision?.interruptedStock).toBeUndefined();
        expect(report?.text).toContain('库存变化未核实');
      }
    } finally { exec.shutdown(); }
  }
);

it('retains separate bag observations across three combat interruptions without replaying the tools', async () => {
  vi.useFakeTimers();
  const r = rig({oak_planks: 16, stick: 8, wooden_sword: 1}), reports:TaskReport[] = [];
  const exec = makeStockExecutor(r, reports);
  const table = new Vec3(.5,64,1.5), tools = ['wooden_pickaxe', 'wooden_axe', 'wooden_sword'];
  Object.assign(r.bot,{findBlocks:()=>[table], blockAt:(pos:Vec3)=>pos.equals(table)
    ? {name:'crafting_table',type:registry.blocksByName.crafting_table.id,stateId:1,position:pos,boundingBox:'block',getProperties:()=>({})}
    : {name:'air',stateId:0,position:pos,boundingBox:'empty',getProperties:()=>({})}});
  let round = 0;
  r.bot.craft.mockImplementation(async () => {
    const i = round++;
    exec.suspend('combat');
    setTimeout(() => {
      r.slots[9].count -= i < 2 ? 3 : 2;
      r.slots[10].count -= i < 2 ? 2 : 1;
      r.slots[12+i] = new Item(registry.itemsByName[tools[i]].id, 1);
    }, 50);
  });
  try {
    expect(exec.submitDetailed(tools.map(item => ({skill:'craft' as const,item,count:1})), 'append').accepted).toBe(true);
    for (const _item of tools) {
      await vi.advanceTimersByTimeAsync(800);
      exec.resume();
    }
    await vi.runAllTimersAsync();
    expect(r.bot.craft).toHaveBeenCalledTimes(3);
    const final = reports.at(-1);
    expect(final?.kind).toBe('blocked');
    expect(final?.steps?.map(s => s.decision?.interruptedStock)).toEqual(tools.map((item,i) =>
      ({item, before: i === 2 ? 1 : 0, held: i === 2 ? 2 : 1, delta:1})));
    expect(final?.steps?.every(s => s.outcome==='fail' && s.decision?.completed===null && !s.decision?.producedItem)).toBe(true);
  } finally { exec.shutdown(); }
});

it('reports the confirmed carried total when a full-bag take asks for another item already in hand', () => {
  const r=rig({oak_boat:1}), exec=makeStockExecutor(r,[]);
  try {
    for(let i=10;i<45;i++)r.slots[i]=new Item(registry.itemsByName.dirt.id,64);
    const take={skill:'take',item:'oak_boat',count:1} as const;
    const refusal=exec.submitDetailed([take,{skill:'ride',target:'boat'}] as any,'now');
    expect(refusal.rejection?.rule).toBe('take.capacity');
    expect(refusal.receipt).toContain('随身已有 oak_boat×1');
    expect(refusal.receipt).toContain('另取');
    expect(refusal.receipt).toContain('水面');
    expect(refusal.receipt).toContain('"skill":"use"');
    expect(refusal.receipt).not.toContain('丢弃');
    expect(exec.status().running).toBeNull();
    expect(exec.submitDetailed([{...take,pick:'unmatched'}],'now').receipt).not.toContain('随身已有');
    expect(exec.submitDetailed([{...take,item:'birch_boat'}],'now').receipt).not.toContain('随身已有');
    expect(exec.submitDetailed([{...take,item:'dirt',count:4}],'now').receipt).toContain('随身已有 dirt×2240');
    // Room is available for the explicit request. Carrying one isn't a reason to suppress another.
    r.slots[44]=null;
    expect(exec.submitDetailed([take],'append').accepted).toBe(true);
  } finally {exec.shutdown();}
});

it('keeps storage failure truthful while pointing to an existing carried item, not an unverified second one',async()=>{
  const r=rig({bamboo_raft:1}), exec=makeStockExecutor(r,[]);
  try {
    const take={skill:'take',item:'bamboo_raft',count:1} as const;
    const run=()=>skillTake(r.bot as never,take,ctx as never).catch(e=>e);
    const err=await run();
    expect(err.code).toBe('no-loaded-container');
    expect(err.message).toContain('随身已有 bamboo_raft×1');
    expect(err.message).toContain('另取');
    expect(err.message).toContain('32 格');
    r.slots[9]=null;
    expect((await run()).message).not.toContain('随身已有');
    r.slots[9]=new Item(registry.itemsByName.bamboo_raft.id,1);
    Object.assign(r.bot.inventory,{selectedItem:r.slots[9]});
    expect((await run()).message).not.toContain('随身已有');
    Object.assign(r.bot.inventory,{selectedItem:null});
    Object.assign(r.bot,{currentWindow:{selectedItem:null,items:()=>[]}});
    expect((await run()).message).not.toContain('随身已有');
  } finally {exec.shutdown();}
});

it('makes a full bag forecast explicitly contingent on the inventory after crafting',()=>{
  const r=rig({oak_planks:8,crafting_table:1});
  for(let i=11;i<45;i++)r.slots[i]=new Item(registry.itemsByName.dirt.id,64);
  const warning=precheckStep(r.bot as never,{skill:'craft',item:'oak_boat',count:1},{} as never);
  expect(warning?.level).toBe('soft');
  expect(warning?.text).toContain('合成前');
  expect(warning?.text).toContain('结算');
  expect(warning?.text).not.toContain('须整组');
});

it('offers use of the boat only after a gain into a confirmed carried slot', async () => {
  const r = rig({oak_planks: 8}), exec = makeStockExecutor(r, []);
  const table = new Vec3(.5,64,1.5);
  Object.assign(r.bot,{findBlocks:()=>[table], blockAt:(pos:Vec3)=>pos.equals(table)
    ? {name:'crafting_table',type:registry.blocksByName.crafting_table.id,stateId:1,position:pos,boundingBox:'block',getProperties:()=>({})}
    : {name:'air',stateId:0,position:pos,boundingBox:'empty',getProperties:()=>({})}});
  r.bot.craft.mockImplementation(async () => {
    r.slots[9].count -= 5;
    r.slots[10] = new Item(registry.itemsByName.oak_boat.id, 1);
  });
  try {
    const result = await skillCraft(r.bot as never, {skill:'craft',item:'oak_boat',count:1}, ctx as never);
    expect(result).toContain('随身 oak_boat 0→1');
    expect(result).toContain('{"skill":"use","item":"oak_boat"}');
    expect(r.slots[9].count).toBe(3);
    expect(r.bot.craft).toHaveBeenCalledTimes(1);
  } finally { exec.shutdown(); }
});

it.each([true,false])('carries confirmed batch stock separately from intermediate output (sync=%s)', async synced=>{
  vi.useFakeTimers();
  const r=rig({oak_log:1}), reports: TaskReport[]=[];
  const exec=makeStockExecutor(r,reports);
  Object.assign((exec as any).opts,{inventorySynced:()=>synced});
  r.bot.craft.mockImplementationOnce(async()=>{
    r.slots[9]=new Item(registry.itemsByName.oak_planks.id,4);
  }).mockImplementationOnce(async()=>{
    r.slots[9].count=2;
    r.slots[10]=new Item(registry.itemsByName.stick.id,4);
  }).mockImplementationOnce(async()=>{
    r.slots[9]=null;
    r.slots[10].count=8;
  });
  try {
    const plan=exec.submitDetailed([
      {skill:'craft',item:'oak_planks',count:4},
      {skill:'craft',item:'stick',count:8},
    ],'append');
    expect(plan.accepted,plan.receipt).toBe(true);
    await vi.advanceTimersByTimeAsync(5000);
    const report=reports.at(-1);
    expect(report?.kind,report?.text).toBe('done');
    expect(report?.steps?.[0].detail?.text).toContain('oak_planks 0→4');
    expect(r.bot.craft).toHaveBeenCalledTimes(3);
    expect(report?.craftStock).toEqual(synced ? {state:'confirmed',carried:{oak_planks:0,stick:8}} : {state:'unconfirmed'});
    if (synced) expect(report!.text).toContain('oak_planks×0、stick×8');
    else expect(report!.text).not.toContain('oak_planks×0');
  } finally {exec.shutdown();}
});

describe('named craft after a confirmed reusable item entered the bag', () => {
  const item = 'crafting_table';
  const step = {skill:'craft' as const, item, count:1};
  function equipment(interrupt=false) {
    const r=rig({oak_planks:8}), reports:TaskReport[]=[];
    const exec=makeStockExecutor(r,reports);
    const opts=(exec as any).opts;
    opts.inventorySynced=()=>true;
    r.bot.craft.mockImplementation(async()=>{
      r.slots[9].count -= 4;
      if (interrupt) exec.suspend('combat');
      r.slots[10]=new Item(registry.itemsByName.crafting_table.id, (r.slots[10]?.count ?? 0) + 1);
    });
    return {...r,reports,exec,opts};
  }

  it.each([true,false])('blocks a blind second workbench but honors an explicit spare (interrupted=%s)',async interrupted=>{
    vi.useFakeTimers();
    const r=equipment(interrupted);
    try {
      expect(r.exec.submitDetailed([step],'append').accepted).toBe(true);
      await vi.advanceTimersByTimeAsync(1000);
      if (interrupted) r.exec.resume();
      await vi.runAllTimersAsync();
      expect(r.reports.at(-1)?.kind,r.reports.at(-1)?.text).toBe(interrupted ? 'blocked' : 'done');
      if(interrupted) expect(r.reports.at(-1)?.steps?.[0].decision).toMatchObject({
        status:'unknown',completed:null,interruptedStock:{item,before:0,held:1,delta:1}});
      await vi.advanceTimersByTimeAsync(75_000);
      const refused=r.exec.submitDetailed([step],'now');
      expect(refused.accepted,refused.receipt).toBe(false);
      expect(refused.receipt).toContain('先用现成的');
      expect(refused.receipt).toContain('"count":2');
      expect(r.bot.craft).toHaveBeenCalledTimes(1);
      expect(r.slots[9].count).toBe(4);
      const extra=r.exec.submitDetailed([{...step,expect:{has:{item,count:2}}}],'append');
      expect(extra.accepted,extra.receipt).toBe(true);
    }finally{r.exec.shutdown();}
  });

  it.each(['consumed','other world','reconnect','expired','reserved','delivery','ledger offline','unsynced'])('does not treat %s stock as available',async mode=>{
    vi.useFakeTimers();
    const r=equipment();
    try{
      expect(r.exec.submitDetailed([step],'append').accepted).toBe(true);
      await vi.runAllTimersAsync();
      expect(r.bot.craft).toHaveBeenCalledTimes(1);
      if(mode==='consumed') r.slots[10]=null;
      if(mode==='other world') r.bot.game.dimension='the_nether';
      if(mode==='reconnect') r.bot.inventory={...r.bot.inventory};
      if(mode==='expired') await vi.advanceTimersByTimeAsync(181_000);
      if(mode==='ledger offline') r.opts.deliveryStock=()=>{ throw new Error('unavailable'); };
      if(mode==='reserved') r.opts.materialFloor=()=>1;
      if(mode==='delivery') r.opts.deliveryStock=()=>new Map([[item,1]]);
      if(mode==='unsynced') r.opts.inventorySynced=()=>false;
      const next=r.exec.submitDetailed([step],'append');
      expect(next.receipt).not.toContain('先用现成的');
    }finally{r.exec.shutdown();}
  });
  it('rechecks a duplicate queued before the first output arrived and never consumes twice',async()=>{
    vi.useFakeTimers();
    const r=equipment();
    try {
      expect(r.exec.submitDetailed([step],'append').accepted).toBe(true);
      const queued=r.exec.submitDetailed([step],'append');
      await vi.runAllTimersAsync();
      expect(r.bot.craft).toHaveBeenCalledTimes(1);
      expect(r.slots[9].count).toBe(4);
      if(queued.accepted) {
        expect(r.reports.at(-1)?.kind).toBe('blocked');
        expect(r.reports.at(-1)?.text).toContain('先用现成的');
      }
    } finally{r.exec.shutdown();}
  });

  it('checks remaining durability before redirecting a repeat sword craft',async()=>{
    vi.useFakeTimers();
    const r=rig({cobblestone:4,stick:2}), reports:TaskReport[]=[];
    const exec=makeStockExecutor(r,reports);
    Object.assign((exec as any).opts,{inventorySynced:()=>true});
    const table=new Vec3(.5,64,1.5);
    Object.assign(r.bot,{findBlocks:()=>[table], blockAt:(pos:Vec3)=>pos.equals(table)
      ? {name:'crafting_table',type:registry.blocksByName.crafting_table.id,stateId:1,position:pos,boundingBox:'block',getProperties:()=>({})}
      : {name:'air',stateId:0,position:pos,boundingBox:'empty',getProperties:()=>({})}});
    const craft={skill:'craft' as const,item:'stone_sword',count:1};
    r.bot.craft.mockImplementation(async()=>{
      r.slots[9].count-=2;r.slots[10].count--;
      r.slots[11]=new Item(registry.itemsByName.stone_sword.id,1);
    });
    try{
      const admission=exec.submitDetailed([craft],'append');
      expect(admission.accepted,admission.receipt).toBe(true);
      await vi.advanceTimersByTimeAsync(6000);
      expect(r.bot.craft).toHaveBeenCalledTimes(1);
      const repeat=exec.submitDetailed([craft],'append');
      expect(repeat.receipt).toContain('先用现成的');
      r.slots[11].nbt={type:'compound',value:{Damage:{type:'int',value:130}}};
      const worn=exec.submitDetailed([craft],'append');
      expect(worn.accepted,worn.receipt).toBe(true);
    } finally{exec.shutdown();}
  });
});
