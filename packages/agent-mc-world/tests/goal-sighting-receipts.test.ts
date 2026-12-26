import { EventEmitter } from 'node:events';
import { expect, it } from 'vitest';
import { Executor } from '../core/executor.ts';
import { MinecraftWorld } from '../core/world.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { naturalSightingTarget } from '../core/goal-materials.ts';
import { FindObservationCache } from '../core/search-observation.ts';

function setup() {
  const plan:any={readyAnnounced:false,steps:[
    {do:'沿地表寻找天然云杉原木',judgment:'看到云杉树干并核对是天然生成',state:'pending',verify:null},
    {do:'采集原木',judgment:null,state:'pending',verify:[{source:'inventory',item:'spruce_log',count:{op:'>=',n:1}}]}
  ]};
  const goal={slot:2,revision:5,revisionStartedAt:Date.now()-100,at:Date.now()-1000,plan,text:'找原木'};
  const client=new EventEmitter();
  const bot=Object.assign(new EventEmitter(),{_client:client,game:{dimension:'overworld'},inventory:{items:()=>[]},registry:{itemsByName:{spruce_log:{}}}}) as any;
  installWorldIdentity(bot);
  client.emit('login',{worldName:'minecraft:alpha'});
  const scope={connectionGeneration:2,realm:'example',dimension:'minecraft:alpha'};
  const findHistory=new FindObservationCache();
  const executor=Object.assign(Object.create(Executor.prototype),{
    opts:{getBot:()=>bot,searchContext:()=>scope},findHistory,status:()=>({waiting:[]}),
  });
  const world=Object.assign(Object.create(MinecraftWorld.prototype),{
    bridge:{bot,invSynced:true},executor,blueprints:{list:()=>[]},goalTable:()=>({list:[goal]}),
    extensionGoalRejection:()=> 'verified-path',
  });
  const add=(target='spruce_log',observedAt=Date.now(),kind:'block'|'entity'='block')=>
    findHistory.remember(scope,{target,observedAt,kind,what:'field sample',at:[2,65,0]});
  const check=()=>world.setGoal({milestone:{slot:2,step:1,judgment:'从营地向森林方向探索，观察可见树木类型'}});
  return {plan,goal,check,add,scope,client};
}

it('requires the named target and a fresh block sighting, not departure, a successful empty scan, or an item entity',()=>{
  const r=setup();
  expect(r.check()).toMatch(/验收未通过.*spruce_log/);
  r.add('jungle_log');r.add('spruce_log',Date.now(),'entity');
  expect(r.check()).toContain('验收未通过');
  r.add('spruce_log',r.goal.revisionStartedAt-1);
  expect(r.check()).toContain('验收未通过');
  r.add('spruce_log',Date.now()+5000);
  expect(r.check()).toContain('验收未通过');
  r.add();
  expect(r.check()).toContain('verified-path');
});

it.each(['world','generation','realm'])('does not reuse a sighting across %s changes',change=>{
  const r=setup();r.add();
  if(change==='world') r.client.emit('respawn',{worldName:'minecraft:beta'});
  if(change==='realm') r.scope.realm='other';
  if(change==='generation') r.scope.connectionGeneration++;
  expect(r.check()).toContain('验收未通过');
});

it('leaves ambiguous surveys, alternatives and non-positive bag probes alone',()=>{
  const {plan}=setup(), [first,second]=plan.steps;
  for (const j of ['向森林走','沿途记录看到哪些树','看到云杉树干或橡木，核对天然来源','看到天然深色橡木原木']) {
    first.judgment=j;
    expect(naturalSightingTarget(plan,0)).toBeUndefined();
  }
  second.verify[0].item='oak_log';
  expect(naturalSightingTarget(plan,0)).toBeUndefined();
  first.judgment='找到天然橡木原木';
  expect(naturalSightingTarget(plan,0)).toBe('oak_log');
  first.judgment='find naturally generated oak_log';
  expect(naturalSightingTarget(plan,0)).toBe('oak_log');
  second.verify[0].count.n=0;
  expect(naturalSightingTarget(plan,0)).toBeUndefined();
});

it('keeps the gate on a harvestable natural-log sighting when the plan has earlier supply steps',()=>{
  const r=setup();
  r.plan.steps[0].judgment='找到可采集的天然云杉原木';
  expect(naturalSightingTarget(r.plan,0)).toBe('spruce_log');
  expect(r.check()).toContain('验收未通过');
  r.add();
  expect(r.check()).toContain('verified-path');
  r.plan.steps.unshift({...r.plan.steps[0],judgment:'核实空位'});
  expect(naturalSightingTarget(r.plan,1)).toBe('spruce_log');
  r.plan.steps[1].judgment='找到可砍伐的天然深色橡木原木';
  expect(naturalSightingTarget(r.plan,1)).toBeUndefined();
});
