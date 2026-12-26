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
