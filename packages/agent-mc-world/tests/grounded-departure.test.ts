import {afterEach,expect,it} from 'vitest';
import {Vec3} from 'vec3';
import type {Bot} from 'mineflayer';
import {installWorldIdentity} from '../core/world-scope.ts';
import type {RouteProbe} from '../core/skill-context.ts';
import {repeatedBlockedOrigin,routeNote,pocketExit, recordLocalStall, localStallFailureCount, withRouteScene} from '../core/travel.ts';
import {SkillBlocked,type SkillContext} from '../core/skill-context.ts';
import {parseGoal,applyGoal,type GoalTable} from '../core/goal-board.ts';
import type {GoalProbeContext} from '../core/goal-plan.ts';
import {methodHarness} from './method-harness.ts';

const rigs:ReturnType<typeof methodHarness>[]=[];
afterEach(()=>{for(const h of rigs.splice(0))h.close();});

function corner(){
  const h=methodHarness('1.21.1');rigs.push(h);
  const bot=h.bot as Bot;
  Object.assign(bot.entity,{position:new Vec3(.84,64,.49),onGround:true,isInWater:false});
  const cells=new Map<string,string>();
  for(const y of [64,65]){
    cells.set('-1,'+y+',0','spruce_log');
    cells.set('0,'+y+',1','spruce_fence');
    cells.set('0,'+y+',-1','spruce_fence');
  }
  const field=bot.blockAt.bind(bot);
  bot.blockAt=(p:Vec3)=>{
    const {x,y,z}=p.floored();
    const block=field(p);
    const name=cells.get([x,y,z].join(','))??(y<64?'grass_block':'air');
    if(name==='unknown'||!block)return null;
    const type=bot.registry.blocksByName[name]!;
    const solid=!['air','water'].includes(name);
    return Object.assign(block,{name,type:type.id,stateId:type.defaultState,boundingBox:solid?'block':'empty',
      shapes:solid?[[0,0,0,1,1,1]]:[]});
  };
  return {bot,cells,exec:h.exec};
}
const target={x:-3,y:64,z:1};
it('locates the one safe level exit without moving or treating the structure as reached',()=>{
  const {bot,cells}=corner();
  expect(pocketExit(bot,target)).toContain('[1,64,0]');
  expect(pocketExit(bot,{x:3,y:64,z:1})).toBeNull();
  const err=()=>new SkillBlocked('no progress',[],'local','pathfinder-planning-stalled');
  const scene=(still:boolean)=>withRouteScene(bot,{} as SkillContext,err(),target,[],undefined,{},still) as SkillBlocked;
  expect(scene(false).message).toContain('找入口');
  expect(localStallFailureCount(bot,target)).toBe(0);
  scene(true);scene(true);
  expect(localStallFailureCount(bot,target)).toBe(2);
  expect(localStallFailureCount(bot,{...target,x:-30})).toBe(0);
  expect(localStallFailureCount(bot,{x:1,z:0})).toBe(0);
  expect(bot.entity.position.toArray()).toEqual([.84,64,.49]);
  cells.delete('0,64,1');cells.delete('0,65,1');
  expect(localStallFailureCount(bot,target)).toBe(0);
  expect(pocketExit(bot,target)).toBeNull();
  recordLocalStall(bot,target);
  expect(localStallFailureCount(bot,target)).toBe(1);
});
it('does not recommend a drop, an unloaded cell, a closed gate, water or a step into lava',()=>{
  const {bot,cells}=corner();
  for(const name of ['unknown','air','water','magma_block','lava']){
    cells.set('1,63,0',name);
    expect(pocketExit(bot,target),name).toBeNull();
  }
  cells.set('1,63,0','stone');
  cells.set('0,64,-1','spruce_fence_gate');
  expect(pocketExit(bot,target)).toBeNull();
});
it('compacts a competing assignment only for presentation and restores it on the next ordinary read',()=>{
  const stamp={at:500,day:null,realTime:'2026-01-08T00:00:00Z'};
  const t:GoalTable={list:[]};
  const op=parseGoal({add:{text:'检查手上的纸',target:'job:paper',plan:[{do:'看看纸张是否完好',judgment:'核对印刷图案'}]}});
  if('error' in op)throw Error(op.error);
  applyGoal(t,op,stamp);
  expect(t.list.length).toBe(1);
  const snapshot=JSON.stringify(t);
  const read=parseGoal({});if('error' in read)throw Error(read.error);
  const ctx={otherAssignment:()=> '另一张单在办'} as unknown as GoalProbeContext;
  const brief=applyGoal(t,read,stamp,undefined,undefined,null,undefined,undefined,ctx);
  expect(brief).toContain('job:paper');
  expect(brief).toContain('另一张单在办');
  expect(brief).not.toContain('看看纸张');
  expect(applyGoal(t,read,stamp)).toContain('看看纸张');
  expect(JSON.stringify(t)).toBe(snapshot);
});

import {GroundRelief,ascentAlternative,visibleRise} from '../core/ground-relief.ts';

it('only suggests dry visible terrain above the current position and rechecks it on read',()=>{
  const {bot,cells}=corner();
  cells.clear();
  cells.set('3,64,0','grass_block');
  const survey=new GroundRelief(),aim={minimumY:86};
  survey.sample(bot,'here',1000,aim);
  expect(visibleRise(bot)).toEqual([3,65,0]);
  expect(survey.read(bot,'here',1410,aim)?.at).toEqual([3,65,0]);
  expect(ascentAlternative(bot,{x:26,y:69,z:0})).toContain('[3,65,0]');
  expect(ascentAlternative(bot,{x:26,y:64,z:0})).toBeUndefined();
  expect(survey.read(bot,'elsewhere',1410,aim)).toBeUndefined();
  expect(survey.read(bot,'here',26000,aim)).toBeUndefined();
  for(const name of ['water','unknown','oak_log']){
    cells.set('3,65,0',name);
    expect(survey.read(bot,'here',1500,aim)?.at).toBeUndefined();
  }
  cells.delete('3,65,0');
  for(const y of [64,65,66])cells.set('2,'+y+',0','oak_planks');
  expect(visibleRise(bot)).toBeUndefined();
  expect(survey.read(bot,'here',1510,aim)?.at).toBeUndefined();
});

it('retains observed ground, not flight, swimming, teleport or a different world',()=>{
  const {bot,cells}=corner();cells.clear();
  const survey=new GroundRelief(),aim={minimumY:105};
  const visit=(x:number,y:number,now:number)=>{
    bot.entity.position=new Vec3(x,y,0);
    cells.set(x+','+(y-1)+',0','stone');
    survey.sample(bot,'land',now,aim);
  };
  visit(0,86,1_000);
  bot.entity.onGround=false;
  visit(5,96,3_000);
  bot.entity.onGround=true;
  visit(25,64,7_000);
  expect(survey.read(bot,'land',7400,aim)?.text).toContain('到过 [0,86,0]');
  expect(survey.read(bot,'land',7400,{minimumY:64})).toBeUndefined();
  visit(130,65,8400);
  expect(survey.read(bot,'land',8500,aim)?.text).toBeUndefined();
  visit(175,64,45000);
  expect(survey.read(bot,'land',45001,aim)?.text).toContain('横走未升高');
  survey.sample(bot,'another',46000,aim);
  expect(survey.read(bot,'land',46001,aim)).toBeUndefined();
});

it('warns before leaving a high ridge even without a confirmed next landing',()=>{
  const {bot,cells}=corner();cells.clear();
  const survey=new GroundRelief(),aim={minimumY:69};
  survey.sample(bot,'own',1000,aim);
  expect(survey.read(bot,'own',1100,aim)?.text).toContain('还差 5 格');
  expect(survey.read(bot,'own',1100,aim)?.at).toBeUndefined();
  expect(survey.read(bot,'own',1100,{minimumY:85})).toBeUndefined();
  expect(survey.read(bot,'other',1100,aim)).toBeUndefined();
});

function stranded(){
  const {bot,cells,exec}=corner();
  installWorldIdentity(bot);
  const enter=(name:string)=>bot._client.emit('respawn',{worldState:{name}});
  enter('minecraft:overworld');
  const probes:RouteProbe[]=([ 'style','dig','walk' ] as const).map(profile=>({
    profile,status:'noPath',visited:1,steps:0,place:0,breaks:0,endDist:14,
  }));
  const far={x:20,y:64,z:1};
  const fail=(at=far, rows=probes, still=true, escaping=false, code:SkillBlocked['code']='pathfinder-no-path')=>{
    const ctx={probeRoutes:()=>rows,escape:{active:escaping}} as unknown as SkillContext;
    const note=routeNote(bot,ctx,at);
    return withRouteScene(bot,ctx,new SkillBlocked('failed',[],'local',code),at,note?[note]:[],
      undefined,{},still) as SkillBlocked;
  };
  return {bot,cells,exec,fail,enter,probes,far};
}

it('distinguishes a blocked origin across headings from an unreachable destination and keeps the escape route open',()=>{
  const {bot,fail,far}=stranded();
  const first=fail();
  expect(first.message).toContain('起点');
  expect(first.scene.join(' ').match(/一步都迈不出去/g)).toHaveLength(3);
  expect(repeatedBlockedOrigin(bot,far)).toBeNull();
  fail({x:1,y:66,z:-7});
  const last=Date.now();
  expect(repeatedBlockedOrigin(bot,{x:-38,z:3},last+18000)).toContain('原目标');
  expect(repeatedBlockedOrigin(bot,{x:2,z:0},last+18000)).toBeNull();
  expect(repeatedBlockedOrigin(bot,far,last+20001)).toBeNull();
  expect(localStallFailureCount(bot,far)).toBe(0);
});

it('requires all three distinct probes, a final owned noPath, a stationary body and a known neighborhood',()=>{
  const {bot,fail,far,probes,cells}=stranded();
  fail();
  for(const sample of [{status:'timeout' as const},{visited:0},{visited:2},{visited:undefined},
    {steps:1},{profile:'dig' as const}]) {
    fail(far,[{...probes[0]!,...sample},...probes.slice(1)]);
  }
  fail(far,probes.slice(0,1));
  fail(far,probes,false);
  fail(far,probes,true,true);
  fail(far,probes,true,false,'noStand');
  expect(repeatedBlockedOrigin(bot,far)).toBeNull();
  cells.set('1,64,0','unknown');
  fail();fail();
  expect(repeatedBlockedOrigin(bot,far)).toBeNull();
});

it('drops origin evidence on escape, terrain edit, capability change or world switch',()=>{
  const {bot,fail,far,cells,enter}=stranded();
  const arm=()=>{ fail();fail();expect(repeatedBlockedOrigin(bot,far)).toBeTruthy(); };
  arm(); cells.delete('-1,64,0'); expect(repeatedBlockedOrigin(bot,far)).toBeNull();
  arm(); bot.entity.position.x+=.5;expect(repeatedBlockedOrigin(bot,far)).toBeNull();
  arm(); bot.inventory.items=()=>[{type:1,count:1}] as ReturnType<typeof bot.inventory.items>; expect(repeatedBlockedOrigin(bot,far)).toBeNull();
  arm(); enter('example:second'); expect(repeatedBlockedOrigin(bot,far)).toBeNull();
  arm(); expect(repeatedBlockedOrigin(bot,far,Date.now(),'sneak')).toBeNull();
  arm(); bot.entity.isInWater=true;expect(repeatedBlockedOrigin(bot,far)).toBeNull();
});

it('rejects another long planar walk at admission without dispatch, but admits a short local exit',()=>{
  const {exec,fail}=stranded();
  fail();fail({x:-6,y:64,z:-18});
  const denied=exec.submitDetailed([{skill:'goto',at:[22,0,-15],groundY:true}],'append');
  expect(denied.accepted).toBe(false);
  expect(JSON.stringify(denied)).toContain('navigation.stalled-departure');
  expect(exec.submitDetailed([{skill:'goto',at:[3,64,0]}],'append').accepted).toBe(true);
});
