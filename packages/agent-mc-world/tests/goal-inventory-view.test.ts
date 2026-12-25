import { expect, it } from 'vitest';
import type { Bot } from 'mineflayer';
import { goalAttention, goalContinuityLine } from '../core/goal-attention.ts';
import { applyGoal, goalInventoryView, goalSnapshotLine, staleGoalNotice, type MinecraftGoal } from '../core/goal-board.ts';
import { coordinateGoalPlan, goalPlanSummary, parseGoalPlan, renderGoalPlanTransition, type GoalProbeContext } from '../core/goal-plan.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { methodHarness } from './method-harness.ts';

const stamp = { day: 3, realTime: new Date(1000).toISOString(), at: 1000 };
const text = '恢复施工并处理冲突格';
const site = '确认冲突格安全处理方案';
const next = '取得或合成火把，' + site;
const steps = [
  { do: '核对随身与附近自有容器的煤炭/木炭/玻璃来源', verify: { source: 'inventory', item: 'torch', count: '>=4' } },
  { do: next, judgment: '以实际库存和现场核对为准' },
  { do: '恢复可施工段并清理临时垫脚', judgment: '仅在实际施工回执后判定' },
  { do: '验收施工', judgment: '核对实测格数' },
];
function goal(raw: unknown = steps): MinecraftGoal {
  const plan = parseGoalPlan(raw);
  if ('error' in plan) throw Error(plan.error);
  return { ...stamp, slot: 3, revision: 2, blueprint: null, text, plan };
}
function live(n: number): GoalProbeContext {
  return {
    dimension: 'minecraft:overworld', realm: 'sample', connectionGeneration: 2, observedAt: 2000,
    inventoryReady: () => true, position: () => [0,64,0], items: () => [], entities: () => [],
    status: () => { throw Error('unexpected status check'); },
    world: { inventory: () => new Map([['torch', n], ['glass', n]]), cell: () => null, site: () => null, mark: () => null },
  };
}

it('retires just the redundant supply clause in every reminder without verifying the site or rewriting intent', () => {
  const g = goal(), ctx = live(16);
  expect(coordinateGoalPlan(g.plan, live(2)).completed).toBe(0);
  const edge = coordinateGoalPlan(g.plan, ctx);
  expect(edge.completed).toBe(1);
  const before = structuredClone(g);
  const view = goalInventoryView([g], ctx);
  const attention = goalAttention(view, ctx.observedAt);
  const lines = [
    ...edge.transitions.map(renderGoalPlanTransition), goalSnapshotLine(view), goalContinuityLine(attention),
    staleGoalNotice([g], 900000, 20, attention),
    applyGoal({ list: [g] }, { kind: 'query' }, stamp, undefined, undefined, undefined, undefined, undefined, ctx),
  ];
  for (const line of lines) {
    expect(line).toContain('火把 16（需>=4）');
    expect(line).toContain('勿为此求料');
    expect(line).toContain(site);
    expect(line).not.toContain('取得或合成火把');
  }
  expect(goalContinuityLine(attention)).toContain('#3 v2 ' + text + ' 里程碑:1/4');
  expect(goalPlanSummary(view[0].plan).next).toMatchObject({ state:'pending', judgment:steps[1].judgment, evidence:null });
  expect(g).toEqual(before);
  expect(goalPlanSummary(g.plan).next?.do).toBe(next);
  expect(coordinateGoalPlan(g.plan, live(32)).transitions).toEqual([]);
  expect(goalSnapshotLine(goalInventoryView([g], live(32)))).toContain('火把 32');
  expect(coordinateGoalPlan(g.plan, live(3)).completed).toBe(0);
  expect(goalSnapshotLine(goalInventoryView([g], live(16)))).not.toContain('此项已足');
});

it('never treats a historical observation, a hold or a different connection as current stock', () => {
  const g = goal(), ctx = live(16);
  coordinateGoalPlan(g.plan, ctx);
  for (const sample of [
    undefined, live(0), live(NaN), { ...ctx, inventoryReady: () => false },
    { ...ctx, world: { ...ctx.world, inventoryReady: () => false } },
    { ...ctx, realm: 'elsewhere' }, { ...ctx, dimension: 'minecraft:the_nether' },
    { ...ctx, connectionGeneration: 3 }, { ...ctx, observedAt: 1000 },
  ]) expect(goalInventoryView([g], sample)[0]).toBe(g);
  for (const status of ['paused', 'blocked'] as const) {
    const held = { ...g, status };
    expect(goalInventoryView([held], ctx)[0]).toBe(held);
  }
  coordinateGoalPlan(g.plan, { ...ctx, inventoryReady: () => false });
  expect(goalInventoryView([g], ctx)[0]).toBe(g);
});

it('matches exact item and quantity only, with no cross-credit for unrelated tasks or DAG branches', () => {
  const ctx = live(16);
  const check = (raw: unknown) => {
    const g = goal(raw);
    coordinateGoalPlan(g.plan, ctx);
    return goalPlanSummary(goalInventoryView([g], ctx)[0].plan).next?.do;
  };
  for (const instruction of ['取得或合成灵魂火把', '取得火把花', '合成 32 根火把', '合成火把用于交易', '核对合成火把回执']) {
    expect(check([steps[0], { do: instruction, judgment: '核对回执' }])).toBe(instruction);
  }
  const glass = { id: 'stock', do: 'check stock', verify: { source: 'inventory', item: 'minecraft:glass', count: 16 } };
  const use = { do: 'acquire or craft glass, inspect site', judgment: 'check site' };
  expect(check([glass, { ...use, dependsOn:['stock'] }])).toContain('玻璃 16（需=16），此项已足，勿为此求料；inspect site');
  expect(check([glass, use, { do: 'followup', dependsOn:['stock'], judgment:'inspect' }])).toBe(use.do);
  expect(check([{ ...glass, verify: { ...glass.verify, count: '<=16' } }, use])).toBe(use.do);
});

it('uses the same live count for request facts, idle work and the worker view without dispatching actions', async () => {
  const r = methodHarness('1.21.1');
  const detach = installWorldIdentity(r.bot as unknown as Bot);
  try {
    r.bot._client.emit('login', { worldState: { name: 'minecraft:overworld' } });
    const item = { name: 'torch', count: 2, slot: 9 };
    Object.assign(r.bot.inventory, { items: () => [item] });
    r.bot.inventory.slots[9] = item;
    const tool = r.world.tools().find(t => t.name === 'mc_goal')!;
    await tool.handler({ add: { text, plan: steps } }, { role:'test', log:r.host.log });
    const inner = r.world as unknown as {
      coordinateGoalPlans(): string[];
      sceneGoals(snap: null, now: number): ReturnType<typeof goalAttention>;
    };
    const ask = r.world.tools().find(t=>t.name==='mc_chat')!;
    Reflect.get(r.world,'bridge').connectionState={ready:true};
    await ask.handler({to:'Alex',text:'箭楼差1个coal做火把，你有coal吗？'},{role:'test',log:r.host.log});
    expect(r.said.splice(0)).toEqual(['/msg Alex 箭楼差1个煤炭做火把，你有煤炭吗？']);
    item.count = 16;
    expect(inner.coordinateGoalPlans().join('')).toContain('1/4');
    const facts = r.world.requestFacts()!;
    expect(facts.parts?.find(x=>x.key==='goalMaterials')?.text).toContain('火把 16/4');
    const chat = r.world.tools().find(t=>t.name==='mc_chat')!;
    Reflect.get(r.world,'bridge').connectionState={ready:true};
    const skipped=await chat.handler({to:'Alex',text:'我还缺火把，你有火把吗？'},{role:'test',log:r.host.log});
    expect(skipped.data).toMatchObject({sent:false,retryable:false});
    const retry=await chat.handler({text:'我在这边箭楼工地呢，正愁coal来源，你那边有线索吗？'},{role:'test',log:r.host.log});
    expect(retry.data).toMatchObject({sent:false,retryable:false});
    expect(JSON.stringify(retry)).toContain('制作用途已满足');
    expect(r.said).toHaveLength(0);
    for (const line of [facts.parts!.find(p => p.key === 'goals')?.text, facts.idleWork?.goal?.next,
      goalContinuityLine(inner.sceneGoals(null, Date.now()))]) {
      expect(line).toContain('火把 16（需>=4）');
      expect(line).toContain(site);
      expect(line).not.toContain('取得或合成火把');
    }
    expect(r.exec.status().running).toBeNull();
    expect(r.said).toEqual([]);
  } finally { detach(); r.close(); }
});

it('adds live free space before an old full-bag complaint on held cards without resuming other blockers', () => {
  const g: MinecraftGoal = { ...goal(), status:'blocked', blockerReason:'还没找到材料，背包满。另需同伴到场。' };
  const ctx=live(8);
  const original=structuredClone(g);
  let n=4;
  ctx.freeInventorySlots=()=>n;
  const view=goalInventoryView([g],ctx);
  const attention=goalAttention(view,ctx.observedAt);
  expect(attention.first).toBeUndefined();
  const read=applyGoal({list:[g]},{kind:'query'},stamp,undefined,undefined,undefined,undefined,undefined,ctx);
  for (const line of [goalSnapshotLine(view),goalContinuityLine(attention),read]) {
    expect(line).toContain('现空4格；受阻时');
    expect(line).not.toContain('已解除');
  }
  expect(read).toContain('另需同伴到场');
  expect(view[0].status).toBe('blocked');
  expect(view[0].plan).toBe(g.plan);
  n=0;
  expect(goalSnapshotLine(goalInventoryView([g],ctx))).toContain('现空0格；受阻时');
  expect(goalSnapshotLine(view)).toContain('现空4格');
  expect(g).toEqual(original);
});

it('never infers bag space from missing, stale, malformed or container counts', () => {
  const g: MinecraftGoal={...goal(),status:'paused',blockerReason:'满包，先解决补给'};
  const ctx=live(7);
  ctx.freeInventorySlots=()=>3;
  expect(goalSnapshotLine(goalInventoryView([g],ctx))).toContain('现空3格；暂停时');
  for (const sample of [undefined,live(7),{...ctx,inventoryReady:()=>false},
    {...ctx,world:{...ctx.world,inventoryReady:()=>false}},
    ...[NaN,37,-1,4.5,null].map(n=>({...ctx,freeInventorySlots:()=>n}))])
    expect(goalInventoryView([g],sample)[0]).toBe(g);
  expect(goalInventoryView([{...g,blockerReason:'Inventory is full'}],ctx)[0].blockerReason).toContain('现空3格');
  const other={...g,blockerReason:'箱子满，找其他容器'};
  expect(goalInventoryView([other],ctx)[0]).toBe(other);
});

it('counts only synced personal slots across goal reads, facts and an open container', async()=>{
  const r=methodHarness('1.21.1');
  const detach=installWorldIdentity(r.bot as unknown as Bot);
  try {
    r.bot._client.emit('login',{worldState:{name:'minecraft:overworld'}});
    const slots=r.bot.inventory.slots;
    // 32 occupied player slots plus a helmet and shield, neither belongs in the count.
    for (const i of [5,45,...Array.from({length:32},(_,i)=>9+i)])
      slots[i]={name:'cobblestone',slot:i,count:64};
    Object.assign(r.bot.inventory,{items:()=>slots.slice(9,45).filter(Boolean)});
    const tool=r.world.tools().find(t=>t.name==='mc_goal')!;
    const exec=(args:Record<string,unknown>)=>tool.handler(args,{role:'test',log:r.host.log});
    await exec({add:{text,plan:steps}});
    await exec({block:{slot:1,reason:'仍需许可，背包已满'}});
    const read=async()=> {const value=await exec({}); return typeof value==='string' ? value : value.text;};
    const facts=()=>r.world.requestFacts()!.parts!.find(p=>p.key==='goals')!.text;
    const bridge=Reflect.get(r.world,'bridge');
    expect(await read()).toContain('现空4格；受阻时');
    expect(facts()).toContain('现空4格；受阻时');
    slots[11]=null;
    expect(await read()).toContain('现空5格；受阻时');
    Object.assign(r.bot,{currentWindow:{id:18}});
    expect(await read()).not.toContain('现空');
    Object.assign(r.bot,{currentWindow:null});
    bridge.invSynced=false;
    expect(await read()).not.toContain('现空');
    expect(r.exec.status().running).toBeNull();
  } finally { detach(); r.close(); }
});
