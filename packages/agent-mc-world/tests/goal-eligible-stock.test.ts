import { it, expect } from 'vitest';
import { goalInventory, heldGoalCheck, carriedJudgmentConflict, type GoalProbeContext, type GoalCompare } from '../core/goal-plan.ts';
import { goalMaterialRows, goalMaterialsText, goalChestLeads, currentSupplySummary, verifiedStock } from '../core/goal-materials.ts';

const bag = new Map([['cod', 6], ['salmon', 1]]);
function context(limit?: number): GoalProbeContext {
  return {
    realm: 'test', dimension: 'minecraft:overworld', connectionGeneration: 3, observedAt: 900,
    world: { inventory: () => bag, inventoryReady: () => true }, cursorClear: () => true,
    inventoryReady: () => true, inventoryRegistry: { cod: {}, salmon: {} },
    eligibleStock: limit === undefined ? undefined : new Map([['cod', limit]]),
  } as unknown as GoalProbeContext;
}
function step(op: GoalCompare['op'] = '>=', n = 3) {
  return { do: '备货', state: 'pending', blocker: null, verify: [{source:'inventory', item:'cod', count:{op, n}}] };
}
const check = (ctx: GoalProbeContext, op?: GoalCompare['op'], n?: number) =>
  heldGoalCheck({steps: [step(op,n)]} as never,ctx);

it('only permits a scoped stock reading to lower a physical count', () => {
  expect(goalInventory(context())).toBe(bag);
  for (const n of [0, 2, 3, 10, -1, 3.4, NaN, Infinity]) {
    const view = goalInventory(context(n));
    expect(view.get('cod')).toBe(Number.isSafeInteger(n) && n >= 0 ? Math.min(n,6) : 0);
    expect(view.get('salmon')).toBe(1);
  }
  expect(goalInventory({...context(),eligibleStock:new Map([['stone',9]])}).has('stone')).toBe(false);
  expect(bag.get('cod')).toBe(6);
});

it('rejects insufficient eligible stacks but never proves absence or equality from the subset', () => {
  expect(check(context(0))).toBeNull();
  expect(check(context(2))).toBeNull();
  expect(check(context(3))).toBe(1);
  expect(check(context())).toBe(1);
  expect(check(context(0),'=',0)).toBeNull();
  expect(check(context(0),'<=',1)).toBeNull();
  expect(check(context(3),'=',3)).toBeNull();
  expect(check(context(3),'=',6)).toBeNull();
  expect(check(context(3),'>=',8)).toBeNull();
  expect(check({...context(6),cursorClear:()=>false})).toBeNull();
  expect(check({...context(6),inventoryReady:()=>false})).toBeNull();
  expect(check({...context(6),inventoryInFlight:{taskId:1,step:1,skill:'take'}})).toBeNull();
  expect(carriedJudgmentConflict('背包有cod×6',context(1))).toBeUndefined();
});

it('drops stale positive supply headers when the current subset no longer covers verified steps', () => {
  const ctx = context(0);
  const evidence = {verdict:'ok',realm:ctx.realm,dimension:ctx.dimension,observedAt:800,connectionGeneration:3};
  const goals = [{slot:1,text:'备货',plan:{steps:[{...step(),state:'verified',evidence},step()]}}] as never;
  expect(verifiedStock(goals,ctx)).toEqual([]);
  expect(currentSupplySummary([],verifiedStock(goals,ctx))).not.toContain('已满足');
  expect(verifiedStock(goals,context(3))).toMatchObject([{carried:3,required:3}]);
  expect(verifiedStock(goals,context())).toMatchObject([{carried:6,required:3}]);
});

it('never infers qualified items from stored generic IDs or a chest lead', () => {
  const needs = [{item:'cod',required:3,slots:[1]}] as never;
  const stacks = [{name:'cod',count:6}];
  const stock = [{item:'cod',count:6,source:'a',at:0}] as never;
  const rows = goalMaterialRows(needs,stacks,stock,context(1).eligibleStock);
  expect(rows[0]).toMatchObject({qualified:true,carried:1,stored:0,missing:2,retrieve:0,reserved:1});
  expect(goalMaterialsText(rows)).toContain('合格候选 1/3');
  expect(goalChestLeads(rows,[],{} as never)[0].lead).toBeUndefined();
  expect(goalMaterialRows(needs,stacks,stock)[0]).toMatchObject({carried:6,stored:6,missing:0});
});
