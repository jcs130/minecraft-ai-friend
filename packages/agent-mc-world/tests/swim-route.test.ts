import {afterEach,describe,expect,it,vi} from 'vitest';
import type {Bot} from 'mineflayer';
import {Vec3} from 'vec3';
import {planSwim,lastSwimResult,skillSwim} from '../core/swim-route.ts';
import {bankRise,levelTravelGoal,noteGoalOwner,preferDryDeparture} from '../core/travel.ts';
import {movementReadout} from '../core/skills-control.ts';
import type {SkillContext} from '../core/skill-context.ts';
import {prepareWorkRoutine} from '../core/work-routines.ts';
import {parseSteps} from '../core/skills.ts';
import {methodHarness,methodEnded} from './method-harness.ts';
import {cancelBorrowedWaterControl,installBorrowedWaterNavigation,swimBorrowedBodyToBank,
 swimBorrowedBodyToTarget} from '../src/client/borrowed-navigation.ts';

const fixtures:ReturnType<typeof methodHarness>[]=[];
afterEach(()=>{fixtures.splice(0).forEach(h=>h.close());vi.useRealTimers();});
function pool(low=64,high=68,range=4) {
 const h=methodHarness();fixtures.push(h);
 for(let x=-range;x<=range;x++)for(let z=-range;z<=range;z++){
  for(let y=low;y<=high;y++)h.set(x,y,z,'water');h.set(x,high+1,z,'stone');
 }
 h.bot.entity.position=new Vec3(.5,low+1,.5);h.bot.entity.onGround=false;
 return h;
}
function openWater() {
 const h=pool(63,65);
 for(let x=-4;x<=4;x++)for(let z=-4;z<=4;z++){
  h.set(x,62,z,'stone');h.set(x,66,z,'air');
 }
 h.bot.entity.position=new Vec3(.5,65.3,.5);
 return h;
}

describe('routing away from a just-used water exit',()=>{
 function shore(){
  const h=methodHarness();fixtures.push(h);
  const bot=h.bot as unknown as Bot,goal=levelTravelGoal(-9,-11);
  const costs:Array<(b:{position:Vec3})=>number>=[];
  Object.assign(bot.pathfinder,{movements:{exclusionAreasStep:costs},goal});
  noteGoalOwner(bot,goal,'task','walk');
  const test=(x:number,z:number,y=64)=>costs.reduce((n,f)=>n+f({position:new Vec3(x,y,z)}),0);
  const origin=new Vec3(.4,64.19,1.3);
  h.set(0,64,1,'water');h.set(1,64,1,'water');h.set(1,65,1,'water');h.set(-1,64,1,'water');
  const escape={active:false};
  const ctx={escape,aborted:()=>false,justLeftWaterAt:origin} as unknown as SkillContext;
  return {h,bot,goal,costs,test,ctx,escape};
 }
 it('prices only the previous wet cell and adjacent high water on this task; releases the exact hook',()=>{
  const {bot,goal,ctx,costs,test,escape}=shore();
  const other=()=>0;
  costs.push(other);
  const release=preferDryDeparture(bot,goal,ctx);
  expect(test(0,1)).toBeGreaterThan(0);
  expect(test(0,1)).toBeLessThan(100);
  expect(test(1,1)).toBeGreaterThan(0);
  expect([test(-1,1),test(0,1,63),test(0,0),test(0,-1)]).toEqual([0,0,0,0]);
  escape.active=true;
  expect(test(0,1)).toBe(0);
  escape.active=false;
  noteGoalOwner(bot,goal,'combat','takeover');
  expect(test(0,1)).toBe(0);
  release?.();release?.();
  expect(costs).toEqual([other]);
 });
 it('only credits dry, solid, grounded rises with real travel',()=>{
  const {h,bot}=shore(),start={x:0,y:64,z:0};
  bot.entity.position=new Vec3(3.5,66,.5);
  expect(bankRise(bot,64,start)).toBe(false);
  h.set(3,65,0,'stone');
  expect(bankRise(bot,64,start)).toBe('grounded');
  expect(bankRise(bot,65,start)).toBe(false);
  expect(bankRise(bot,64,{...start,x:3})).toBe(false);
  expect(bankRise(bot,Infinity,start)).toBe(false);
  bot.entity.onGround=false;
  expect(bankRise(bot,64,start)).toBe(false);
  bot.entity.velocity.y=-.3;
  expect(bankRise(bot,64,start)).toBe('landing');
  bot.entity.onGround=true;
  h.set(3,66,0,'water');
  expect(bankRise(bot,64,start)).toBe(false);
 });
 it('leaves swimming, remote origins and emergency actions alone',()=>{
  const {bot,goal,ctx,costs,escape}=shore();
  bot.entity.onGround=false;
  expect(preferDryDeparture(bot,goal,ctx)).toBeUndefined();
  bot.entity.onGround=true;escape.active=true;
  expect(preferDryDeparture(bot,goal,ctx)).toBeUndefined();
  escape.active=false;
  bot.entity.position.x=12;
  expect(preferDryDeparture(bot,goal,ctx)).toBeUndefined();
  expect(costs).toHaveLength(0);
 });
 it('prefers a dry departure along a spillway, but keeps still water and level streams neutral',()=>{
  const {bot,goal,ctx,test,h}=shore();
  delete ctx.justLeftWaterAt;
  expect(preferDryDeparture(bot,goal,ctx)).toBeUndefined();
  h.set(0,64,1,h.bot.registry.blocksByName.water.defaultState+1);
  h.set(1,65,1,'air');
  expect(preferDryDeparture(bot,goal,ctx)).toBeUndefined();
  h.set(1,65,1,'water');
  const release=preferDryDeparture(bot,goal,ctx);
  expect(test(0,1)).toBeGreaterThan(0);
  expect(test(1,1)).toBeGreaterThan(0);
  expect(test(-1,1)).toBe(0);
  release?.();
  expect(test(0,1)).toBe(0);
 });
});

describe('borrowed native swimming',()=>{
 it('previews without changing the body or replacing physical route evidence',async()=>{
  const h=openWater(),bot=h.bot as unknown as Bot;
  const before=h.bot.entity.position.clone();
  expect(await swimBorrowedBodyToTarget(bot,{at:[2,63,0],aborted:()=>false,dryRun:true})).toMatchObject({
   outcome:'preview',reason:null,swim:null,plan:{complete:true,at:[2,63,0]},
  });
  expect(await swimBorrowedBodyToTarget(bot,{at:[2,59,0],aborted:()=>false,dryRun:true})).toMatchObject({
   outcome:'preview',reason:'target_not_swimmable_or_unloaded',swim:null,plan:{complete:false},
  });
  expect(h.bot.entity.position).toEqual(before);
  expect(lastSwimResult(bot)).toBeNull();
  expect(Object.values(h.keys).some(Boolean)).toBe(false);
 });
 it('reaches a submerged cell from open water using real descent and wire-observed air',async()=>{
  vi.useFakeTimers(); const h=openWater(),bot=h.bot as unknown as Bot;
  const detach=installBorrowedWaterNavigation(bot,{passiveAscent:()=>true});
  try {
   h.bot.emit('breath');
   let ended=false;
   const finish=swimBorrowedBodyToTarget(bot,{at:[2,63,0],reserveOxygen:8,maxDurationMs:12000,aborted:()=>false,taskId:197})
    .finally(()=>{ended=true;});
   for(let i=0;i<250&&!ended;i++)await vi.advanceTimersByTimeAsync(50);
   const result=await finish;
   expect(result,JSON.stringify(result)).toMatchObject({outcome:'arrived',position:{x:expect.any(Number)},swim:{complete:true,
    taskId:197,at:[2,63,0],breathing:{start:{headWet:false,oxygen:20,oxygenUpdatedAt:expect.any(String)},end:{headWet:true,bodyWet:true}}}});
   expect(result.position?.y).toBeLessThan(63.8);
   expect(Object.values(h.keys).some(Boolean)).toBe(false);
  } finally {detach();}
 });
 it('recovers to the bank despite a real air-water transition during a route pulse',async()=>{
  vi.useFakeTimers(); const h=openWater(),bot=h.bot as unknown as Bot;
  h.set(5,64,0,'stone');
  h.bot.entity.position=new Vec3(.5,66.141,.5);
  const simulate=h.bot.physics.simulatePlayer.bind(h.bot.physics);
  let surfacing=false;
  h.bot.physics.simulatePlayer=(state:{pos:Vec3;vel:Vec3;onGround:boolean;isInWater:boolean},world:unknown)=>{
   const result=simulate(state,world);
   if(!surfacing&&state.pos.x>1.4) {
    // The live correction was ordinary buoyancy: physics leaves water for a tick over the same source column.
    surfacing=true;state.pos.y=66.141;state.vel.y=.04;state.isInWater=false;state.onGround=false;
   }
   return result;
  };
  let ended=false;
  const finish=swimBorrowedBodyToBank(bot,{aborted:()=>false,maxDurationMs:12000}).finally(()=>{ended=true;});
  for(let i=0;i<250&&!ended;i++)await vi.advanceTimersByTimeAsync(50);
  const result=await finish;
  expect(surfacing).toBe(true);
  expect(result,JSON.stringify(result)).toMatchObject({outcome:'arrived',reason:null});
  expect(movementReadout(bot)).toMatchObject({bodyWet:false,onGround:true});
 });
 it('rejects concurrent execution, hands the input to rescue immediately, and does not release the rescue key',async()=>{
  vi.useFakeTimers();const h=openWater(),bot=h.bot as unknown as Bot;
  const finish=swimBorrowedBodyToTarget(bot,{at:[4,65,0],aborted:()=>false,taskId:198});
  for(let i=0;i<20&&!h.keys.forward;i++)await vi.advanceTimersByTimeAsync(50);
  expect(h.keys.forward).toBe(true);
  expect(await swimBorrowedBodyToBank(bot,{aborted:()=>false})).toMatchObject({outcome:'unavailable',reason:'water_control_busy'});
  cancelBorrowedWaterControl(bot,'critical_oxygen');
  expect(h.keys.forward).toBe(false);
  bot.setControlState('jump',true);
  await vi.advanceTimersByTimeAsync(250);
  expect(await finish).toMatchObject({outcome:'aborted',reason:'critical_oxygen',swim:{complete:false,taskId:198}});
  expect(h.keys.jump).toBe(true);
 });
});

describe('oxygen-aware loaded-water routes',()=>{
 it('keeps a travel bank on the advancing side, with air and headroom even when the water rises',async()=>{
  // Reduced stream cross-section. The dry step to the left would bring
  // the traveller back. An overhang blocks jumping straight upstream.
  const h=methodHarness('1.21.1');fixtures.push(h);
  for(let x=-3;x<=5;x++)for(let z=-2;z<=2;z++){
    for(let y=64;y<=66;y++)h.set(x,y,z,'stone');
  }
  for(const [x,z] of [[-1,0],[0,0],[1,0],[1,-1],[2,0]]) {
    for(let y=65;y<=68;y++)h.set(x,y,z,'air');
  }
  h.set(0,64,0,'water');h.set(1,64,0,'water');h.set(1,65,0,'water');
  h.set(0,66,-1,'stone');h.set(2,65,0,'stone');h.set(2,66,0,'stone');
  h.bot.entity.position=new Vec3(.5,64.14,.5);h.bot.entity.onGround=false;
  const path=(forwardBank:boolean)=>planSwim(h.bot as unknown as Bot,[2,68,-50],6,()=>false,{seekBank:true,forwardBank});
  expect(await path(false)).toMatchObject({complete:true,at:[-1,65,0]});
  expect(await path(true)).toMatchObject({complete:true,at:[1,65,-1],
    waypoints:[{at:[1,65,0],breathe:true},{at:[1,65,-1],bank:true}]});
  h.set(0,66,0,'stone');
  expect((await path(true)).complete).toBe(false);
  h.set(0,66,0,'air');h.set(1,64,0,'stone');
  expect((await path(true)).complete).toBe(false);
  h.set(1,64,0,'water');h.set(1,66,-1,'lava');
  expect((await path(true)).complete).toBe(false);
  expect(Object.values(h.keys).some(Boolean)).toBe(false);
 });
 it('does not convert a surface recovery into diving or an unbounded crossing',async()=>{
  const h=openWater();const bot=h.bot as unknown as Bot;
  h.set(6,64,0,'stone');h.set(5,65,0,'water');
  const plan=()=>planSwim(bot,[45,65,0],6,()=>false,{seekBank:true,forwardBank:true});
  expect((await plan()).complete).toBe(false);
  h.bot.entity.position=new Vec3(.5,63.1,.5);
  expect(await plan()).toMatchObject({complete:false,reason:'not_on_surface'});
  expect(Object.values(h.keys).some(Boolean)).toBe(false);
 });
 it('plans an exit through connected water and refuses a bank across an intervening wall',async()=>{
  const h=methodHarness('1.21.1');fixtures.push(h);
  for(let x=0;x<=3;x++)for(let y=64;y<=65;y++)h.set(x,y,0,'water');
  for(let x=-1;x<=4;x++)for(let y=64;y<=68;y++)for(const z of [-1,1])h.set(x,y,z,'stone');
  for(let y=64;y<=68;y++)h.set(-1,y,0,'stone');
  h.set(4,64,0,'stone');
  h.bot.entity.position=new Vec3(.5,65.3,.5);h.bot.entity.onGround=false;
  const call=()=>planSwim(h.bot as unknown as Bot,[8,65,0],6,()=>false,{seekBank:true});
  expect(await call()).toMatchObject({complete:true,at:[4,65,0],waypoints:[expect.anything(),expect.anything(),expect.anything(),{at:[4,65,0],bank:true}]});
  h.set(3,64,0,'stone');h.set(3,65,0,'stone');h.set(3,66,0,'stone');h.set(2,67,0,'stone');
  expect((await call()).waypoints.some(step=>step.at[0]===4)).toBe(false);
 });
 it('recovers a walk across a stream under physics, settling on the forward bank and releasing all controls',async()=>{
  vi.useFakeTimers();const h=methodHarness('1.21.1');fixtures.push(h);
  for(let x=0;x<=2;x++)for(let z=-1;z<=1;z++)for(let y=64;y<=65;y++)h.set(x,y,z,'water');
  for(let x=-2;x<=4;x++)for(let y=64;y<=68;y++)for(const z of [-2,2])h.set(x,y,z,'stone');
  for(let z=-1;z<=1;z++)for(const x of [-1,3,4])h.set(x,64,z,'stone');
  h.bot.entity.position=new Vec3(.5,65.25,.5);h.bot.entity.onGround=false;
  const bot=h.bot as unknown as Bot;
  const call={at:[40,72,0] as [number,number,number],seekBank:true,forwardBank:true,maxDurationMs:5000};
  const plan=await planSwim(bot,call.at,6,()=>false,call);
  expect(plan).toMatchObject({complete:true,at:[3,65,0]});
  let settled=false;
  const finish=skillSwim(bot,call,{taskId:83,aborted:()=>false} as SkillContext,plan)
    .then(value=>({value}),error=>({error})).finally(()=>{settled=true;});
  for(let i=0;i<130&&!settled;i++)await vi.advanceTimersByTimeAsync(50);
  expect(await finish).toHaveProperty('value');
  expect(h.bot.entity.position.x).toBeGreaterThan(3);
  expect(movementReadout(bot)).toMatchObject({bodyWet:false,onGround:true});
  expect(Object.values(h.keys).some(Boolean)).toBe(false);
 });
 it('swims onto a real shallow bank and settles on dry ground',async()=>{
  vi.useFakeTimers();const h=methodHarness('1.21.1');fixtures.push(h);
  for(let x=-2;x<=3;x++)for(let z=-1;z<=1;z++)for(let y=64;y<=65;y++)h.set(x,y,z,'water');
  for(let x=-3;x<=4;x++)for(let y=64;y<=68;y++)for(const z of [-2,2])h.set(x,y,z,'stone');
  for(let z=-1;z<=1;z++)for(let y=64;y<=68;y++)h.set(-3,y,z,'stone');
  for(let x=4;x<=6;x++)for(let z=-1;z<=1;z++)h.set(x,64,z,'stone');
  h.bot.entity.position=new Vec3(.5,65.3,.5);h.bot.entity.onGround=false;
  let settled=false;
  const finish=skillSwim(h.bot as unknown as Bot,{at:[8,65,0],seekBank:true,maxDurationMs:15000},
   {taskId:94,aborted:()=>false} as SkillContext).then(value=>({value}),error=>({error})).finally(()=>{settled=true;});
  for(let i=0;i<320&&!settled;i++)await vi.advanceTimersByTimeAsync(50);
  expect(await finish).toHaveProperty('value');
  expect(lastSwimResult(h.bot as unknown as Bot)).toMatchObject({complete:true,at:[4,65,0]});
  expect(movementReadout(h.bot as unknown as Bot)).toMatchObject({bodyWet:false,onGround:true});
  expect(Object.values(h.keys).every(v=>!v)).toBe(true);
 });
 it.each([65.3,64])('uses the same borrowed body to find an exit around a bend from y=%s',async y=>{
  vi.useFakeTimers();const h=methodHarness('1.21.1');fixtures.push(h);
  for(let x=-1;x<=4;x++)for(let z=-1;z<=4;z++)for(let y=64;y<=68;y++)h.set(x,y,z,'stone');
  for(const [x,z] of [[0,0],[0,1],[0,2],[1,2],[2,2],[3,2]]) {
   h.set(x,64,z,'water'); h.set(x,65,z,'water'); h.set(x,66,z,'air'); h.set(x,67,z,'air');
  }
  h.set(4,65,2,'air'); h.set(4,66,2,'air'); h.set(4,67,2,'air');
  h.bot.entity.position=new Vec3(.5,y,.5);h.bot.entity.onGround=false;
  const bot=h.bot as unknown as Bot;
  const detach=installBorrowedWaterNavigation(bot,{passiveAscent:()=>true});
  try {
   h.bot.emit('breath');
   let settled=false;
   const finish=swimBorrowedBodyToBank(bot,{aborted:()=>false,taskId:95,maxDurationMs:15000}).finally(()=>{settled=true;});
   for(let i=0;i<340&&!settled;i++)await vi.advanceTimersByTimeAsync(50);
   expect(await finish).toMatchObject({outcome:'arrived',reason:null});
   expect(lastSwimResult(bot)).toMatchObject({complete:true,at:[4,65,2],taskId:95});
   expect(movementReadout(bot)).toMatchObject({bodyWet:false,onGround:true});
   expect(Object.values(h.keys).every(v=>!v)).toBe(true);
  } finally {detach();}
 });
 it('leaves a submerged body to the host emergency reflex and stops on server correction',async()=>{
  vi.useFakeTimers();const h=pool(64,65,4),bot=h.bot as unknown as Bot;
  h.bot.entity.position=new Vec3(.5,64,.5);
  expect(await swimBorrowedBodyToBank(bot,{aborted:()=>false})).toMatchObject({outcome:'unavailable',reason:'oxygen_unconfirmed'});
  const detach=installBorrowedWaterNavigation(bot);
  h.bot.oxygenLevel=5;h.bot.emit('breath');
  expect(await swimBorrowedBodyToBank(bot,{aborted:()=>false})).toMatchObject({outcome:'unavailable',reason:'low_oxygen'});
  detach();
  expect(Object.values(h.keys).some(Boolean)).toBe(false);
  for(let x=-4;x<=5;x++)for(let z=-4;z<=4;z++){h.set(x,66,z,'air');h.set(x,67,z,'air');}
  h.set(5,64,0,'stone');h.bot.entity.position=new Vec3(.5,65.3,.5);
  const finish=swimBorrowedBodyToBank(bot,{aborted:()=>false,maxDurationMs:15000});
  for(let i=0;i<20&&!h.keys.forward;i++)await vi.advanceTimersByTimeAsync(50);
  expect(h.keys.forward).toBe(true);
  h.bot.emit('forcedMove');
  await vi.advanceTimersByTimeAsync(500);
  expect(await finish).toMatchObject({outcome:'aborted',reason:'cancelled'});
  expect(Object.values(h.keys).every(v=>!v)).toBe(true);
 });
 it('replans around a stalled directional edge with another loaded shore',async()=>{
  vi.useFakeTimers();const h=methodHarness('1.21.1');fixtures.push(h);
  for(let x=-1;x<=4;x++)for(let z=-1;z<=5;z++)for(let y=64;y<=68;y++)h.set(x,y,z,'stone');
  for(const [x,z] of [[0,0],[1,0],[2,0],[0,1],[0,2],[0,3]]) {
   h.set(x,64,z,'water');h.set(x,65,z,'water');h.set(x,66,z,'air');h.set(x,67,z,'air');
  }
  for(const [x,z] of [[3,0],[0,4]])for(let y=65;y<=67;y++)h.set(x,y,z,'air');
  h.bot.entity.position=new Vec3(.5,65.3,.5);h.bot.entity.onGround=false;
  const bot=h.bot as unknown as Bot;
  expect((await planSwim(bot,[0,65,0],6,()=>false,{seekBank:true})).at).toEqual([3,65,0]);
  const simulate=h.bot.physics.simulatePlayer.bind(h.bot.physics);
  let blocked=0;
  h.bot.physics.simulatePlayer=(state:{pos:Vec3;vel:Vec3},world:unknown)=>{
   const x=state.pos.x,z=state.pos.z;
   const result=simulate(state,world);
   // The server/current wins against the eastward key input at the junction.
   if(h.keys.forward&&x<.8&&z<.8&&Math.sin(h.bot.entity.yaw)<-.8) {
    state.pos.x=x;state.vel.x=0;blocked++;
   }
   return result;
  };
  let settled=false;
  const finish=swimBorrowedBodyToBank(bot,{aborted:()=>false,taskId:96,maxDurationMs:15000}).finally(()=>{settled=true;});
  for(let i=0;i<340&&!settled;i++)await vi.advanceTimersByTimeAsync(50);
  expect(await finish).toMatchObject({outcome:'arrived',failedSegments:[{from:[0,65,0],to:[1,65,0],reason:'no_progress',position:{x:.5}}]});
  expect(blocked).toBeGreaterThan(0);
  expect(lastSwimResult(bot)).toMatchObject({complete:true,at:[0,65,4],replans:1});
  expect(movementReadout(bot)).toMatchObject({bodyWet:false,onGround:true});
  expect(Object.values(h.keys).every(v=>!v)).toBe(true);
 });
 it('checks an obstructed head-height boundary even when both cell centers are open',async()=>{
  const h=pool();const bot=h.bot as unknown as Bot;
  const read=bot.blockAt.bind(bot);
  bot.blockAt=(position,extra)=>{
   const block=read(position,extra);
   if(position.x===1&&position.y===66&&position.z===0&&block)
    return Object.assign(Object.create(Object.getPrototypeOf(block)),block,{shapes:[[0,0,0,.15,1,1]]});
   return block;
  };
  const plan=await planSwim(bot,[1,65,0]);
  expect(plan.complete).toBe(true);
  expect(plan.waypoints[0]?.at).not.toEqual([1,65,0]);
  expect(plan.waypoints.at(-1)?.at).toEqual([1,65,0]);
 });
 it.each([undefined,12])('crosses a surface route without inventing or waiting for an oxygen refill (%s)',async oxygen=>{
  vi.useFakeTimers();const h=methodHarness('1.21.1');fixtures.push(h);
  for(let x=-2;x<=7;x++)for(let z=-2;z<=2;z++)for(let y=64;y<=65;y++)h.set(x,y,z,'water');
  h.bot.entity.position=new Vec3(.5,65.3,.5);h.bot.entity.onGround=false;h.bot.oxygenLevel=oxygen as never;
  let settled=false;
  const result=skillSwim(h.bot as unknown as Bot,{at:[4,65,0],maxDurationMs:15000},
   {taskId:91,aborted:()=>false} as SkillContext).then(value=>({value}),error=>({error})).finally(()=>{settled=true;});
  for(let i=0;i<310&&!settled;i++)await vi.advanceTimersByTimeAsync(50);
  expect(await result).toHaveProperty('value');
  expect(lastSwimResult(h.bot as unknown as Bot)).toMatchObject({complete:true,breathStops:0});
  expect(h.bot.entity.position.x).toBeGreaterThan(3.7);
  expect(movementReadout(h.bot as unknown as Bot)).toMatchObject({headWet:false,oxygen:oxygen??null});
  expect(Object.values(h.keys).every(v=>!v)).toBe(true);
 });
 it('cancels while waiting for an underwater-leg refill and releases the surface controls',async()=>{
  vi.useFakeTimers();const h=methodHarness('1.21.1');fixtures.push(h);
  for(let x=-2;x<=7;x++)for(let z=-2;z<=2;z++)for(let y=64;y<=65;y++)h.set(x,y,z,'water');
  for(let x=2;x<=7;x++)for(let z=-2;z<=2;z++)h.set(x,66,z,'water');
  h.bot.entity.position=new Vec3(.5,65.3,.5);h.bot.entity.onGround=false;h.bot.oxygenLevel=undefined as never;
  const started=Date.now();let settled=false;
  const result=skillSwim(h.bot as unknown as Bot,{at:[4,65,0],maxDurationMs:15000},
   {taskId:93,aborted:()=>Date.now()-started>=1500} as SkillContext)
   .then(value=>({value}),error=>({error})).finally(()=>{settled=true;});
  for(let i=0;i<310&&!settled;i++)await vi.advanceTimersByTimeAsync(50);
  expect(await result).toHaveProperty('error');
  expect(lastSwimResult(h.bot as unknown as Bot)).toMatchObject({complete:false,reason:'cancelled',breathStops:1});
  expect(h.bot.entity.position.x).toBeLessThan(2);
  expect(Object.values(h.keys).every(v=>!v)).toBe(true);
 });
 it('still refuses an unconfirmed refill before a route enters submerged cells',async()=>{
  vi.useFakeTimers();const h=methodHarness('1.21.1');fixtures.push(h);
  for(let x=-2;x<=7;x++)for(let z=-2;z<=2;z++)for(let y=64;y<=65;y++)h.set(x,y,z,'water');
  for(let x=2;x<=7;x++)for(let z=-2;z<=2;z++)h.set(x,66,z,'water');
  h.bot.entity.position=new Vec3(.5,65.3,.5);h.bot.entity.onGround=false;h.bot.oxygenLevel=undefined as never;
  let settled=false;
  const result=skillSwim(h.bot as unknown as Bot,{at:[4,65,0],maxDurationMs:15000},
   {taskId:92,aborted:()=>false} as SkillContext).then(value=>({value}),error=>({error})).finally(()=>{settled=true;});
  for(let i=0;i<310&&!settled;i++)await vi.advanceTimersByTimeAsync(50);
  expect(await result).toHaveProperty('error');
  expect(lastSwimResult(h.bot as unknown as Bot)).toMatchObject({complete:false,reason:'breathing_unconfirmed',breathStops:1});
  expect(h.bot.entity.position.x).toBeLessThan(2);
  expect(movementReadout(h.bot as unknown as Bot).oxygen).toBeNull();
  expect(Object.values(h.keys).every(v=>!v)).toBe(true);
 });
 it('ascends a vertical waypoint without turning toward sub-deadband horizontal drift',async()=>{
  const h=pool();h.bot.entity.position=new Vec3(.51,65,.49);h.bot.entity.yaw=1.1;
  const id=h.runner.start(prepareWorkRoutine('swim_route',{dimension:'overworld',at:[0,67,0]})).id;
  const until=Date.now()+7000;while(h.runner.read(id)[0]?.status==='running'&&Date.now()<until)await new Promise(r=>setTimeout(r,20));
  expect(h.runner.read(id)[0],JSON.stringify(h.runner.read(id)[0])).toMatchObject({status:'completed',result:{goalCompleted:true}});
  expect(h.bot.entity.yaw).toBeCloseTo(1.1,5);
  expect(h.bot.entity.position.y).toBeGreaterThan(66.2);
 },10000);
 it('plans cardinal three-dimensional detours with no mutation or diagonal corner clipping',async()=>{
  const h=pool();for(let y=64;y<=68;y++)h.set(1,y,0,'stone');
  const before=h.bot.entity.position.clone();const p=await planSwim(h.bot as unknown as Bot,[3,65,0]);
  expect(p).toMatchObject({complete:true,reason:null,terrainSource:'loaded-collision-map'});
  expect(p.waypoints.length).toBeGreaterThan(3);expect(h.bot.entity.position).toEqual(before);
  let last=[0,65,0];for(const point of p.waypoints){expect(point.at.reduce((n,v,i)=>n+Math.abs(v-last[i]),0)).toBe(1);last=point.at;}
 });
 it('does not jump through an intermediate solid layer to a water cell three blocks below',async()=>{
  const h=pool(63,68);h.bot.entity.position.y=66;
  for(let x=-4;x<=4;x++)for(let z=-4;z<=4;z++)h.set(x,65,z,'stone');
  const plan=await planSwim(h.bot as unknown as Bot,[0,63,0]);
  expect(plan.complete).toBe(false);expect(plan.waypoints).toEqual([]);
 });
 it.each([[undefined,'swim-oxygen-unknown'],[1,'swim-low-oxygen']])('keeps missing telemetry separate from measured low oxygen (%s)', async (air,code)=>{
  const h=pool();
  h.bot.oxygenLevel=air as never;
  await expect(skillSwim(h.bot as unknown as Bot,{at:[2,65,0]},{aborted:()=>false} as never)).rejects.toMatchObject({code});
 });
 it('preserves unknown water and oxygen, limits search, and does not manufacture a breath refill',async()=>{
  const h=pool();h.bot.oxygenLevel=undefined as never;
  expect(await planSwim(h.bot as unknown as Bot,[2,65,0])).toMatchObject({complete:false,reason:'oxygen_unknown'});
  h.bot.oxygenLevel=7;
  expect((await planSwim(h.bot as unknown as Bot,[4,65,0])).complete).toBe(false);
  h.bot.oxygenLevel=20;
  expect(await planSwim(h.bot as unknown as Bot,[99,65,0])).toMatchObject({reason:'target_out_of_range'});
  expect(await planSwim({...h.bot,blockAt:()=>null} as unknown as Bot,[2,65,0])).toMatchObject({complete:false,reason:'water_state_unknown'});
 });
 it('uses the public registry and supports read-only SDK planning without acquiring a body',async()=>{
  const parsed=parseSteps([{skill:'swim',at:[2,65,0],dryRun:true}]);expect(parsed).toMatchObject({steps:[{reserveOxygen:6,maxDurationMs:45000}]});
  const h=pool();const id=h.runner.start({name:'preview swim',code:'return await mc.swimPlan({at:[2,65,0]});'}).id;
  expect(await methodEnded(h,id)).toMatchObject({status:'completed',result:{complete:true}});
  expect(h.exec.currentTask).toBeNull();expect(Object.values(h.keys).some(Boolean)).toBe(false);
 });
 it('uses an actual water-breathing effect only for its remaining duration',async()=>{
  const h=pool();h.bot.oxygenLevel=7;
  const effectId=Object.values(h.bot.registry.effects as Record<string,any>).find((e:any)=>e.name==='WaterBreathing')!.id;
  (h.bot.entity.effects as any)[effectId]={duration:1200};
  expect(await planSwim(h.bot as unknown as Bot,[4,65,0])).toMatchObject({complete:true,waterBreathingMs:expect.any(Number)});
  (h.bot.entity.effects as any)[effectId]={duration:1};
  expect((await planSwim(h.bot as unknown as Bot,[4,65,0])).complete).toBe(false);
 });
 it('finishes a real executor detour using unchanged Prismarine swimming and one action group',async()=>{
  const h=pool();for(let y=64;y<=68;y++)h.set(1,y,0,'stone');
  const id=h.runner.start(prepareWorkRoutine('swim_route',{dimension:'overworld',at:[3,65,0]})).id;
  const end=Date.now()+22000;while(h.runner.read(id)[0]?.status==='running'&&Date.now()<end)await new Promise(r=>setTimeout(r,20));
  const r=h.runner.read(id)[0];expect(r,JSON.stringify(r)).toMatchObject({status:'completed',result:{goalCompleted:true,route:{complete:true}}});
  expect(r.trace.filter(t=>t.method==='do')).toHaveLength(1);
  expect(lastSwimResult(h.bot as unknown as Bot)?.controlPulses).toBeGreaterThan(0);
  expect(h.bot.entity.position.distanceTo(new Vec3(3.5,65,.5))).toBeLessThan(.81);
 },25000);
 it('cancels an in-flight route, records its incomplete result and releases controls',async()=>{
  const h=pool();const id=h.runner.start(prepareWorkRoutine('swim_route',{dimension:'overworld',at:[4,65,0]})).id;
  const until=Date.now()+3000;while(!h.keys.forward&&Date.now()<until)await new Promise(r=>setTimeout(r,10));
  expect(h.keys.forward).toBe(true);h.runner.stop('cancel water route');await new Promise(r=>setTimeout(r,250));
  expect(h.runner.read(id)[0].status).toBe('cancelled');expect(Object.values(h.keys).every(v=>!v)).toBe(true);
  expect(lastSwimResult(h.bot as unknown as Bot)).toMatchObject({complete:false});
 });
});
