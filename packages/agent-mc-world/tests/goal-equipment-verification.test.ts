import {it,expect,describe} from 'vitest';
import type { Bot } from 'mineflayer';
import {methodHarness} from './method-harness.ts';
import {coordinateGoalPlan, equippedGoalHint, parseGoalPlan, taskMilestoneProgress, type GoalProbeContext} from '../core/goal-plan.ts';
import {goalPlanDoneIssue} from '../core/goal-plan.ts';
import {staleGoalNotice} from '../core/goal-board.ts';
import {createGoalCheckpoint,restoreGoalCheckpoint} from '../core/goal-checkpoint.ts';
import {readGearIds} from '../core/gear-slots.ts';
import {observedEffect, sampleEffect} from '../core/observed-effect.ts';
import type {EquipmentSample} from '../src/contracts/observed-effect.ts';

const helmet={source:'equipment',slot:'head',item:'minecraft:iron_helmet'};
const spare={source:'inventory',item:'iron_helmet',count:'>=1'};
function goal(verify:unknown=helmet) {
  const plan=parseGoalPlan([{do:'check gear',verify}]);
  if('error' in plan)throw Error(plan.error);
  return {plan,slot:1,revision:1,at:1000,text:'check equipment',blueprint:null,day:1,realTime:new Date(1000).toISOString()};
}
function view(equipment:EquipmentSample={},n=0): GoalProbeContext {
  return {dimension:'minecraft:overworld',realm:'sample',connectionGeneration:2,observedAt:2000,equipment:()=>equipment,
    position:()=>[0,64,0],items:()=>[],entities:()=>[],status:()=>{throw Error('unexpected');},
    world:{inventory:()=>new Map([['iron_helmet',n]])} as GoalProbeContext['world']};
}

describe('equipment goals use independent gear-slot evidence',()=>{
  it('separates worn and spare stock, without guessing a new goal or attaching to a successful inventory check',()=>{
    const g=goal(spare), worn=view({head:'iron_helmet'});
    expect(coordinateGoalPlan(g.plan,worn).completed).toBe(0);
    expect(equippedGoalHint(g.plan,worn)).toContain('{"source":"equipment","slot":"head","item":"iron_helmet"}');
    expect(equippedGoalHint(g.plan,view({head:'iron_helmet'},1))).toBeUndefined();
    expect(equippedGoalHint(g.plan,view({head:'diamond_helmet'}))).toBeUndefined();
    expect(coordinateGoalPlan(g.plan,view({head:'iron_helmet'},1)).ready).toBe(true);
    expect(coordinateGoalPlan(goal().plan,view({head:null},1)).ready).toBe(false);
    expect(staleGoalNotice([goal()],900000,20)).toContain('自动核验');
    expect(staleGoalNotice([goal()],900000,20)).not.toContain('milestone');
  });
  it('preserves unknown when a slot is unreadable, resets on real removal, and re-reads a restored intent',()=>{
    const g=goal();
    const scope={realm:'sample',account:'tester',agent:'tester'};
    for(const ctx of [view(),{...view(),equipment:undefined},{...view({head:'iron_helmet'}),inventoryReady:()=>false}]) {
      expect(coordinateGoalPlan(g.plan,ctx).completed).toBe(0);
      expect(g.plan.steps[0]?.evidence).toMatchObject({verdict:'unknown'});
    }
    expect(coordinateGoalPlan(g.plan,view({head:'iron_helmet'})).ready).toBe(true);
    const saved=createGoalCheckpoint(scope,[g],3000);
    const restored=restoreGoalCheckpoint(saved,scope)[0]!;
    expect(restored.plan.steps[0]).toMatchObject({state:'pending',verify:[{source:'equipment',slot:'head',item:'iron_helmet'}]});
    expect(coordinateGoalPlan(g.plan,view()).ready).toBe(false);
    expect(goalPlanDoneIssue(g.plan)).toBeTruthy();
    expect(coordinateGoalPlan(g.plan,view({head:null})).transitions[0]?.kind).toBe('regress');
    expect(coordinateGoalPlan(g.plan,view({head:'diamond_helmet'})).ready).toBe(false);
  });
  it('requires each named slot in a set and rejects malformed or unrelated selectors',()=>{
    const slots=Array(46).fill(null);
    slots[5]={name:'minecraft:iron_helmet',count:1};
    slots[45]={name:'shield'};
    const g=goal([helmet,{source:'equipment',slot:'offhand',item:'shield'},{source:'equipment',slot:'chest',item:'iron_chestplate'}]);
    expect(coordinateGoalPlan(g.plan,view(readGearIds(slots))).ready).toBe(false);
    slots[6]={name:'iron_chestplate'};
    expect(coordinateGoalPlan(g.plan,view(readGearIds(slots))).ready).toBe(true);
    expect(readGearIds([])).toEqual({});
    for(const patch of [{slot:'helmet'},{slot:'__proto__'},{slot:5},{count:'>=1'},{item:'air'},{item:'helmet / gold'},{item:null}])
      expect(parseGoalPlan([{do:'wear',verify:{...helmet,...patch}}])).toHaveProperty('error');
  });
  it('limits slot telemetry to confirmed equip readbacks and credits only a witnessed, exact change',()=>{
    const slots=Array(46).fill(null);
    const bot={inventory:{items:()=>[],slots},currentWindow:null} as unknown as Bot;
    const g=goal(),ctx=view({head:'iron_helmet'}),dim=ctx.dimension;
    const initial={...sampleEffect(bot,null,{equipment:true}),at:new Date(1500).toISOString()};
    expect(sampleEffect(bot,null)).not.toHaveProperty('equipment');
    expect(sampleEffect(bot,null,{equipment:true,inventoryReady:false})).not.toHaveProperty('equipment');
    slots[5]={name:'iron_helmet',displayName:'not part of the sample',count:1};
    const final={...sampleEffect(bot,null,{equipment:true}),at:new Date(1950).toISOString()};
    expect(final.equipment).toEqual({head:'iron_helmet',chest:null,legs:null,feet:null,offhand:null});
    coordinateGoalPlan(g.plan,ctx);
    const label=(gear:EquipmentSample|undefined,skill='equip',outcome='ok')=>
      taskMilestoneProgress([g],[{skill,outcome,observedEffect:observedEffect(skill,dim,null,{...initial,equipment:gear},final)}],ctx);
    expect(label(initial.equipment)).toMatchObject({advanced:true,source:'equipment',revision:1,slot:1,step:1});
    for (const x of [label(undefined),label({}),label({feet:'iron_boots'}),label({head:'iron_helmet',feet:'iron_boots'}),
      label(initial.equipment,'look'),label(initial.equipment,'equip','failed')])expect(x.advanced).toBe(false);
  });
  it.each(['1.21.1','1.21.11'])('returns a targeted fix on the real goal handler without recasting the original intent, %s',async version=>{
    const h=methodHarness(version);
    try{
      h.bot.inventory.slots[5]={name:'iron_helmet',count:1};
      const tool=h.world.tools().find(t=>t.name==='mc_goal')!;
      const run=async(args:Record<string,unknown>)=>{
        const x=await tool.handler(args,{role:'test',log:h.host.log,round:1});
        return typeof x==='string'?x:x.text;
      };
      const text='check headgear';
      const add=await run({add:{text,plan:[{do:text,verify:spare}]}});
      expect(add).toContain('在 head');
      expect(add).toContain('包内 0');
      const check=await run({milestone:{slot:1,step:1,judgment:'it is on'}});
      expect(check).toContain('机械核验');
      expect(check).toContain('"source":"equipment"');
      const result=await run({revise:{slot:1,expectedRevision:1,text,plan:[{do:text,verify:helmet}]}});
      expect(result).toContain('head=iron_helmet');
      expect(result).not.toContain('包内 0');
    }finally{h.close();}
  });
});

it('tracks refusal provenance per goal invocation and never derives it from prose',async()=>{
  const h=methodHarness('1.21.1');
  try{
    const goalTool=h.world.tools().find(t=>t.name==='mc_goal')!;
    const call=(args:Record<string,unknown>)=>goalTool.handler(args,{role:'test',log:h.host.log,round:1});
    const world=h.world as unknown as {extensionGoalRejection:()=>string|null;extensionGoalAdmission:()=>string|null};
    const proposal={add:{text:'check progress',plan:[{do:'check progress',judgment:'verified with a live read'}]}};
    world.extensionGoalAdmission=()=> 'busy';
    expect(await call(proposal)).toMatchObject({failed:true,feedback:{code:'goal.pack.add'}});
    world.extensionGoalAdmission=()=>null;
    await call(proposal);
    world.extensionGoalRejection=()=> 'missing local item';
    const mark={milestone:{slot:1,step:1,judgment:'read live state'}};
    expect(await call(mark)).toMatchObject({failed:true,feedback:{code:'goal.pack.milestone'}});
    expect(await call({done:1})).toMatchObject({failed:true,feedback:{code:'goal.pack.done'}});
    world.extensionGoalRejection=()=>null;
    expect(await call({done:1})).toMatchObject({failed:true,feedback:{code:'goal.done'}});
    expect(await call(mark)).not.toHaveProperty('failed',true);
  }finally{h.close();}
});
