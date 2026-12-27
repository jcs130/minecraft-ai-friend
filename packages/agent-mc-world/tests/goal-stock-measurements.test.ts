import { describe, expect, it } from 'vitest';
import { coordinateGoalPlan, goalInventoryMeasures, parseGoalPlan, type GoalProbeContext } from '../core/goal-plan.ts';
import { reserveMeasuredPlanks } from '../core/goal-materials.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { methodHarness } from './method-harness.ts';

function task(item: string, count = '>=3') {
  const plan = parseGoalPlan([{ do: '备料', verify: {source:'inventory', item, count} }]);
  if ('error' in plan) throw new Error(plan.error);
  return { slot: 1, status:'blocked' as const, plan };
}
function sample(version: string) {
  const h = methodHarness(version);
  const who = h.world as unknown as {goalProbeContext(bot: unknown): GoalProbeContext};
  const bot = h.bot;
  const bag = [{name:'jungle_planks', count:2}, {name:'oak_planks',count:1}, {name:'oak_log',count:8}];
  Object.assign(bot.inventory,{items:()=>bag});
  return {h, bag, bot, ctx:()=>who.goalProbeContext(bot)};
}

describe('current goal measurements', () => {
  it.each(['1.21.1','1.21.11'])('groups only registered planks in the player inventory and rechecks loss on %s', version => {
    const {h,bag,ctx} = sample(version);
    try {
      const goal = task('planks');
      expect(goalInventoryMeasures([goal],ctx())).toMatchObject([{slot:1, measured:3, short:0}]);
      coordinateGoalPlan(goal.plan,ctx());
      expect(goal.plan.steps[0].state).toBe('verified');
      bag[0]!.count = 1;
      coordinateGoalPlan(goal.plan,ctx());
      expect(goal.plan.steps[0].state).toBe('pending');
      expect(goalInventoryMeasures([goal],ctx())).toMatchObject([{measured:2,short:1}]);
      const oak=task('oak_planks');
      coordinateGoalPlan(oak.plan,ctx());
      expect(oak.plan.steps[0].state).toBe('pending');
      expect(goalInventoryMeasures([oak],ctx())).toEqual([]);
    } finally {h.close();}
  });
  it('does not release a free slot check for a full pack or a stale window', () => {
    const {h,bot,ctx} = sample('1.21.11');
    try {
      const goal=task('free_slots','>=1');
      bot.inventory.slots.fill({name:'stone',count:1},9,45);
      coordinateGoalPlan(goal.plan,ctx());
      expect(goal.plan.steps[0].state).toBe('pending');
      expect(goalInventoryMeasures([goal],ctx())).toMatchObject([{measured:0,short:1}]);
      bot.inventory.slots[9]=null;
      Object.assign(bot.inventory,{selectedItem:{name:'stone',count:1}});
      coordinateGoalPlan(goal.plan,ctx());
      expect(goal.plan.steps[0].evidence).toMatchObject({verdict:'unknown'});
      Object.assign(bot.inventory,{selectedItem:null});
      coordinateGoalPlan(goal.plan,ctx());
      expect(goal.plan.steps[0].state).toBe('verified');
      expect(goal.plan.steps[0].evidence?.results[0].text).toContain('空格');
    } finally {h.close();}
  });
  it('will not treat unavailable inventory or missing tag information as a measured zero', () => {
    const {h,ctx} = sample('1.21.1');
    try {
      for (const c of [{...ctx(),inventoryReady:()=>false},{...ctx(),plankItems:undefined}]) {
        const goal=task('planks','=0');
        coordinateGoalPlan(goal.plan,c);
        expect(goal.plan.steps[0].evidence).toMatchObject({verdict:'unknown'});
        expect(goalInventoryMeasures([goal],c)[0]?.measured).toBeNull();
      }
    } finally {h.close();}
  });
  it('prefers a real item with the same id and does not mix tags into delivery or exact checks',()=>{
    const {h,ctx} = sample('1.21.11');
    try {
      const goal=task('planks');
      const c = {...ctx(),inventoryRegistry:{planks:{}}};
      coordinateGoalPlan(goal.plan,c);
      expect(goal.plan.steps[0].state).toBe('pending');
      expect(goalInventoryMeasures([goal],c)).toEqual([]);
    } finally {h.close();}
  });
  it('reserves actual stacks, credits an existing exact reservation once, and never invents a missing species',()=>{
    const {h,ctx,bag} = sample('1.21.11');
    try {
      const goal=task('planks','>=4');
      const needs=[{item:'oak_planks',required:1,slots:[2]}];
      reserveMeasuredPlanks(needs,[goal],ctx().plankItems!(),bag,[]);
      expect(needs.map(r=>[r.item,r.required])).toEqual([['oak_planks',1],['jungle_planks',2]]);
      expect(needs[0]?.slots).toEqual(expect.arrayContaining([1,2]));
      reserveMeasuredPlanks(needs,[goal],ctx().plankItems!(),bag,[{item:'birch_planks',count:6}]);
      expect(needs.at(-1)).toMatchObject({item:'birch_planks',required:1,slots:[1]});
      expect(goalInventoryMeasures([goal],ctx())[0]?.short).toBe(1);
    } finally {h.close();}
  });
  it('uses the existing exact requirement before reserving other plank stacks',()=>{
    const {h,ctx,bag} = sample('1.21.11');
    try {
      const needs=[{item:'oak_planks',required:1,slots:[2]}];
      reserveMeasuredPlanks(needs,[task('planks','>=2')],ctx().plankItems!(),bag,[]);
      expect(needs.map(r=>[r.item,r.required])).toEqual([['oak_planks',1],['jungle_planks',1]]);
    } finally {h.close();}
  });
  it('surfaces alternative tools in mc_goal without signing off an exact delivery',async()=>{
    const {h,bag,bot} = sample('1.21.11');
    try {
      const w=h.world as any;
      installWorldIdentity(bot as never);
      (bot as any)._client.emit('login',{worldName:'minecraft:overworld'});
      w.goalLoadedRealm=w.realmKey();
      const call=(args:Record<string,unknown>)=>w.tools().find((t:any)=>t.name==='mc_goal').handler(args,{role:'test',log:h.host.log,round:1});
      bag[0]!.count=1;
      bag.push({name:'stone_pickaxe',count:1},{name:'iron_axe',count:1});
      const added=await call({add:{text:'准备木板，交付一把指定木镐',plan:[
        {do:'备木板',verify:{source:'inventory',item:'planks',count:'>=3'}},
        {do:'交木镐',verify:{source:'inventory',item:'wooden_pickaxe',count:'>=1'}},
      ]}});
      expect(added.failed,added.text).not.toBe(true);
      const block=await call({block:{slot:1,reason:'木板不足，先补木板',kind:'material_shortage'}});
      expect(block.failed,block.text).not.toBe(true);
      const result=await call({});
      expect(result.data.goalInventoryMeasures).toMatchObject([{slot:1,measured:2,short:1}]);
      expect(result.data.heldToolAlternatives).toEqual([{slot:1,requested:'wooden_pickaxe',held:['stone_pickaxe']}]);
      expect(result.text).toContain('指定交付不可替代');
      expect(w.goalTable().list[0].status).toBe('blocked');
      bag.push({name:'wooden_pickaxe',count:1});
      const exact=await call({});
      expect(exact.data.heldToolAlternatives).toBeUndefined();
      expect(w.goalTable().list[0].status).toBe('blocked');
    } finally {h.close();}
  });
  it.each(['1.21.1','1.21.11'])('keeps mixed inputs and a held tool distinct after crafting on %s',async version=>{
    const {h,bag,bot}=sample(version);
    try {
      const w=h.world as any;
      installWorldIdentity(bot as never);
      (bot as any)._client.emit('login',{worldName:'minecraft:overworld'});
      w.goalLoadedRealm=w.realmKey();
      const call=(args:Record<string,unknown>)=>w.tools().find((t:any)=>t.name==='mc_goal').handler(args,{role:'test',log:h.host.log,round:1});
      // The last plank was acquired and spent between observations. On
      // reconnect there is no surviving measurement of the ingredient.
      bag[0]!.count=1;
      const added=await call({add:{text:'备工具再施工',plan:[
        {do:'先备木板',verify:{source:'inventory',item:'planks',count:'>=3'}},
        {do:'备工具',verify:{source:'inventory',item:'wooden_pickaxe',count:'>=1'}},
        {do:'完成阶梯',judgment:'核对位置和高度'},
      ]}});
      expect(added.failed,added.text).not.toBe(true);
      bag.splice(0,bag.length,{name:'wooden_pickaxe',count:1});
      const check={slot:1,step:1,measured:0,short:3,satisfied:false,
        nextHeld:{step:2,item:'wooden_pickaxe',carried:1,required:1}};
      const listed=await call({});
      expect(listed.data.goalInventoryMeasures,listed.text).toMatchObject([check]);
      expect(listed.text).toContain('第2步已有 wooden_pickaxe 1/1');
      const rejected=await call({done:1});
      expect(rejected.data.goalCompleted).toBe(false);
      expect(rejected.data.goalInventoryMeasures).toMatchObject([check]);
      expect(rejected.text).toContain('留存、交付仍按实核验');
      expect(w.goalTable().list[0].plan.steps[0].state).toBe('pending');
      bag.length=0;
      expect((await call({})).data.goalInventoryMeasures[0].nextHeld).toBeUndefined();
    } finally {h.close();}
  });
  it('explains the inventory probe when a status query tries to name an item',()=>{
    const plan=parseGoalPlan([{do:'备料',verify:{source:'status',item:'torch',count:'>=2'}}]);
    expect(plan).toHaveProperty('error',expect.stringContaining('"source":"inventory"'));
  });
});
