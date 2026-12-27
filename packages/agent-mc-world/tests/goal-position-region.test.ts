import { describe, expect, it, vi } from 'vitest';
import { coordinateGoalPlan, exactArrivalIssue, goalPlanDoneIssue, parseGoalPlan, recordGoalJudgment, type GoalProbeContext } from '../core/goal-plan.ts';

import { applyGoal, parseGoal, type GoalTable } from '../core/goal-board.ts';

const dimension = 'minecraft:overworld';
describe('revising block evidence to a position', () => {
  const site={source:'position',dimension,region:[[5,63,8],[9,66,10]]};
  const first={do:'放置工作台',verify:{source:'block',is:'crafting_table',at:[6,64,9]}};
  const build={do:'在工作台旁边放一张床',verify:{source:'block',is:'white_bed',at:[7,64,9]}};
  const position={do:build.do,verify:site};
  function board() {
    const state:GoalTable={list:[]};
    const act=(args:Record<string,unknown>)=>{
      const op=parseGoal(args,state,dimension);
      if ('error' in op) throw Error(op.error);
      return applyGoal(state,op,{at:40,day:1,realTime:'test'});
    };
    const text='布置营地';
    act({add:{text,plan:[first,build]}});
    const change=(plan:unknown[],label=text)=>act({revise:{
      slot:1,expectedRevision:1,text:label,plan,reason:'调整落点',
    }});
    return {state,change};
  }
  it('retains the original proof without mutating the goal even when steps move',()=>{
    const {state,change}=board(),before=structuredClone(state);
    for (const steps of [[first,position],[position,first]]) {
      expect(change(steps)).toMatch(/未修订.*white_bed.*position.*本人.*block/);
      expect(state).toEqual(before);
    }
  });
  it.each(['relocate','split','travel','new subject'])('allows a real %s change',mode=>{
    const {state,change}=board();
    if (mode==='relocate') change([first,{...build,verify:{...build.verify,at:[8,64,9]}}]);
    if (mode==='split') change([first,position,{...build,do:'复查白床'}]);
    if (mode==='travel') change([first,{do:'去工作台旁',verify:site}]);
    if (mode==='new subject') change([position],'确认能走到这个位置');
    expect(state.list[0].revision).toBe(2);
  });
});

// A travel destination recorded in live play: 51 x 33 x 61 cells, no block scan.
const region = [[-610, 40, -510], [-560, 72, -450]];

function context(): GoalProbeContext {
  const unexpected = () => { throw new Error('Position verification must not read world contents'); };
  return {
    observedAt: 1000, connectionGeneration: 1, realm: 'test', dimension,
    position: vi.fn(() => [-580, 64, -470] as const),
    world: { cell: vi.fn(unexpected), inventory: unexpected, site: unexpected, mark: unexpected },
    status: unexpected, entities: unexpected, items: unexpected,
  };
}

describe('position goal regions', () => {
  it('verifies a large travel region without scanning blocks and regresses after leaving', () => {
    const plan = parseGoalPlan([{ do: 'reach the destination', verify: {
      source: 'position', region: [...region].reverse(), dimension,
    } }]);
    if ('error' in plan) throw new Error(plan.error);
    const ctx = context();
    expect(coordinateGoalPlan(plan, ctx)).toMatchObject({ completed: 1, ready: true });
    expect(plan.steps[0].evidence).toMatchObject({ verdict: 'ok', dimension, observedAt: 1000 });
    // -559.9 is still inside the final -560 block, not the -559 block.
    const edge = coordinateGoalPlan(plan, { ...ctx, observedAt: 1500, position: () => [-559.9, 64, -470] });
    expect(edge).toMatchObject({ completed: 1, ready: true });
    const outside = coordinateGoalPlan(plan, { ...ctx, observedAt: 2000, position: () => [-559, 64, -470] });
    expect(outside).toMatchObject({ completed: 0, ready: false });
    expect(outside.transitions).toContainEqual(expect.objectContaining({ kind: 'regress' }));
    expect(plan.steps[0].evidence).toMatchObject({ verdict: 'bad', observedAt: 2000 });
    expect(ctx.world.cell).not.toHaveBeenCalled();
  });

  it('requires matching dimension even when coordinates are inside a large region', () => {
    const plan = parseGoalPlan([{ do: 'arrive', verify: { source: 'position', region, dimension } }]);
    if ('error' in plan) throw new Error(plan.error);
    const ctx = context();
    expect(coordinateGoalPlan(plan, { ...ctx, dimension: 'minecraft:the_nether' }))
      .toMatchObject({ completed: 0, ready: false });
    expect(plan.steps[0].evidence).toMatchObject({ verdict: 'unknown' });
    expect(ctx.position).not.toHaveBeenCalled();
  });

  it.each([
    { source: 'entity', type: 'zombie', count: 0 },
    { source: 'item', item: 'stone', count: 0 },
  ])('keeps the observable region cap and unknown counts for $source', probe => {
    const oversized = parseGoalPlan([{ do: 'check region', verify: { ...probe, region, dimension } }]);
    expect(oversized).toMatchObject({ error: expect.stringContaining('4096') });
    const plan = parseGoalPlan([{ do: 'check region', verify: {
      ...probe, region: [[0, 0, 0], [15, 15, 15]], dimension,
    } }]);
    if ('error' in plan) throw new Error(plan.error);
    const ctx = context();
    ctx.world.cell = () => null;
    expect(coordinateGoalPlan(plan, ctx)).toMatchObject({ completed: 0, ready: false });
    expect(plan.steps[0].evidence).toMatchObject({ verdict: 'unknown' });
  });

  it('still rejects malformed, nonfinite and dimensionless position regions', () => {
    for (const invalid of [
      { region }, { region, dimension: '' },
      { region: [region[0]], dimension },
      { region: [[0, 0, NaN], region[1]], dimension },
      { region: [region[0], [Infinity, 0, 0]], dimension },
      { region: [['0', 0, 0], region[1]], dimension },
    ]) {
      expect(parseGoalPlan([{ do: 'arrive', verify: { source: 'position', ...invalid } }]))
        .toHaveProperty('error');
    }
  });
});

// Regions use the same floor convention as walking, including negative cells.
it('checks a single-column destination by foot cell and releases the dependent judgment', () => {
  const plan = parseGoalPlan([
    { do: 'stand on the landing', verify: { source: 'position', region: [[-5, 64, 7], [-5, 65, 7]], dimension } },
    { do: 'inspect the platform', judgment: 'check the support' },
  ]);
  if ('error' in plan) throw Error(plan.error);
  const ctx = { ...context(), position: () => [-4.1, 65.5, 7.99] as const };
  expect(coordinateGoalPlan(plan, ctx)).toMatchObject({ completed: 1, ready: false });
  expect(plan.steps[0].evidence).toMatchObject({ results: [{ verdict: 'ok', text: expect.stringContaining('(-5, 65, 7)') }] });
  expect(recordGoalJudgment(plan, 2, 'checked the support', 1001)).toMatchObject({ ok: true, completed: 2 });
  expect(ctx.world.cell).not.toHaveBeenCalled();
});

it.each([
  [-5.001, 64, 7.25], [-4, 64, 7.25], [-4.5, 63.99, 7], [-4.5, 65, 7], [-4.5, 64, 6.99], [-4.5, 64, 8],
])('does not admit the neighboring cell at %s/%s/%s', (x, y, z) => {
  const plan = parseGoalPlan([{ do: 'stand', verify: { source: 'position', region: [[-5, 64, 7], [-5, 64, 7]], dimension } }]);
  if ('error' in plan) throw Error(plan.error);
  const ctx = context();
  expect(coordinateGoalPlan(plan, { ...ctx, position: () => [-4.5, 64, 7.5] })).toMatchObject({ ready: true });
  expect(coordinateGoalPlan(plan, { ...ctx, position: () => [x,y,z], observedAt: 1001 })).toMatchObject({ ready: false });
});

it.each(['entity', 'item'])('counts only %s in the complete voxel including its upper slice', source => {
  const plan = parseGoalPlan([{ do: 'look', verify: {
    source, region: [[-5, 64, 7], [-5, 64, 7]], dimension,
    ...(source === 'entity' ? { type: 'cow', count: 1 } : { item: 'stick', count: 2 }),
  } }]);
  if ('error' in plan) throw Error(plan.error);
  const ctx = context();
  ctx.world.cell = () => ({ name: 'air' } as never);
  ctx.items = () => [{ item: 'stick', count: 2, position: [-4.01,64.1,7.9] }, { item: 'stick', count: 9, position: [-4,64.1,7.9] }];
  ctx.entities = () => [{ type: 'cow', position: [-4.9,64.5,7.5] }, { type: 'cow', position: [-5.01,64.5,7.5] }];
  expect(coordinateGoalPlan(plan, ctx)).toMatchObject({ ready: true });
});

describe('exact arrival claims alongside manual inspection', () => {
  const target='从 (6,-8,5) 螺旋挖到 (-4,21,7)';
  const arrival='到达指定坐标且通道连续';
  function manual(action=target, judgment=arrival) {
    const plan=parseGoalPlan([{do:action, judgment}]);
    if ('error' in plan) throw Error(plan.error);
    return plan;
  }
  it('keeps the signed destination instead of the start and does not accept its reflection',()=>{
    const plan=manual();
    const rejected=recordGoalJudgment(plan,1,'人在（-4，−21，7）岩层上，已打通',100);
    expect(rejected).toMatchObject({ok:false,incomplete:true,error:expect.stringContaining('高42 格')});
    expect(plan.steps[0]).toMatchObject({state:'pending',evidence:null});
    expect(recordGoalJudgment(plan,1,'抵达 (-4,21,7)，现场通道连续',200)).toMatchObject({ok:true});
    expect(goalPlanDoneIssue(plan)).toBeNull();
    plan.steps[0]!.evidence={judgedAt:200,note:'人站在 (-4,-21,7) 通道底'};
    expect(goalPlanDoneIssue(plan)).toContain('reopen');
  });
  it('checks a present-tense assertion against the feet cell but never a historical arrival',()=>{
    const step=manual().steps[0]!;
    const feet={x:-3.3,y:-20.1,z:7.6};
    expect(exactArrivalIssue(step,'现在我在[-4,21,7]',feet)).toContain('当前脚下 (-4,-21,7)');
    expect(exactArrivalIssue(step,'现在我在[-4,21,7]',{...feet,y:21.9})).toBeUndefined();
    expect(exactArrivalIssue(step,'已抵达 (-4,21,7)，随后离开',feet)).toBeUndefined();
    expect(exactArrivalIssue(step,'人在 (-3,21,7)')).toContain('不符');
  });
  it('leaves approximate destinations, references, multiple places and alternative routes alone',()=>{
    for (const [action,criterion,note] of [
      [target,'到达指定坐标附近','人在(-3,21,7)'],
      [target,'确认矿脉和箱子位置','人在(-3,21,7)'],
      [target,arrival,'箱子位于(-3,21,7)'],
      [target,arrival,'原先人在(-3,21,7)，后来抵达指定点'],
      [target,arrival,'先到(-3,21,7)，已抵达(-4,21,7)'],
      ['先到 (1,2,3) 再到 (4,5,6)',arrival,'人在(1,2,3)'],
      ['到 (1,2,3) 或 (4,5,6)',arrival,'人在(4,5,6)'],
    ] as const) expect(exactArrivalIssue(manual(action,criterion).steps[0]!,note)).toBeUndefined();
  });
});

describe('an explicit upper distance limit is not satisfied by an over-limit report',()=>{
  const planFor=(criterion='平台与路标距离≤2格')=>{
    const plan=parseGoalPlan([{do:'核对两个位置相邻',judgment:criterion}]);
    if ('error' in plan) throw Error(plan.error);
    return plan;
  };
  const failure='路标已记在(-3,64,1)，最近(0,64,5)直线距离约5格，超过2格阈值。需把路标改记到平台旁或再补一格。';
  it.each([failure,'相距 2.5 格','测得距离仍为 4 格','两点超过2格阈值，尚需移位'])(
    'leaves a contradicted measurement pending (%s)',note=>{
      const p=planFor();
      const r=recordGoalJudgment(p,1,note,12);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toContain('距离');
      expect(p.steps[0].state).toBe('pending');
      expect(recordGoalJudgment(p,1,'移动后复测，两者距离为2格',13).ok).toBe(true);
    });
  it('flags an old contradicted judgment without modifying the original checkpoint',()=>{
    const p=planFor();
    expect(recordGoalJudgment(p,1,'复测距离为1格',11).ok).toBe(true);
    Object.assign(p.steps[0].evidence!,{note:failure});
    expect(goalPlanDoneIssue(p)).toContain('重开');
    expect(p.steps[0].state).toBe('judged');
  });
  it.each([
    ['相距≤2格','起初相距5格，移动后复测相距2格'],
    ['平台与路标距离≤2格','上次距离5格。这次复测满足要求'],
    ['距离≤2格','距离1格，未超过2格阈值'],
    ['距离是否超过2格','两点距离为7格，已记下'],
    ['距离≥2格','相距5格'],
    ['距离≤2格或另有安全通道','相距5格，另有独立通道'],
    ['距离≤2格','路标与平台相距1格，距家门12格'],
    ['距离≤2格','两点相邻，敌人距离5格'],
    ['distance <= 2 blocks','previously the distance was 5 blocks, corrected now'],
    ['距离≤2格','复测两点相距1格，另一处相距5格'],
    ['距离≤2格','绕过一处5格宽的坑，复测两点相距1格'],
  ])('does not interpolate a target for %s and %s',(criterion,note)=>{
    const p=planFor(criterion);
    expect(recordGoalJudgment(p,1,note,12)).toMatchObject({ok:true});
  });
});
