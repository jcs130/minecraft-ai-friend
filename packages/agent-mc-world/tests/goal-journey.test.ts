import { describe, expect, it } from 'vitest';
import { GoalJourney, relatedSiteReview, type RouteContext } from '../core/goal-journey.ts';
import type { TaskReport } from '../core/executor.ts';
import { methodHarness } from './method-harness.ts';
import { acceptBlueprint } from '../core/blueprint-plan.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { parseSteps } from '../core/skills.ts';

function scenario() {
  const ctx:RouteContext={scope:'first/1',world:'minecraft:test',position:{x:90,z:0},
    goals:[{at:1,slot:2,revision:5,status:'blocked',text:'verify',blueprint:'workshop',
      plan:{steps:[{state:'pending',do:'inspect',verify:null,judgment:'check',evidence:null,completedAt:null}]}}],
    site:()=>({anchor:[0,64,0],size:[5,5,5],version:'a'})};
  const trip=new GoalJourney();
  trip.accept(ctx,1,[{skill:'goto',at:[1,0,0],groundY:true}],0);
  trip.settle(ctx,{taskId:1,kind:'blocked',text:'barrier'},10);
  return {ctx,trip};
}
function landed(id:number):TaskReport {
  return {kind:'done',taskId:id,text:'',steps:[{step:1,skill:'ride',outcome:'ok',why:null,
    rideEvidence:{entityId:12,operation:'recover',dryAfter:true},
    observedEffect:{before:{inventory:{}},after:{inventory:{oak_boat:1}},changed:{inventory:true}} as any}]};
}
function journey(){
  const {ctx,trip}=scenario();
  trip.accept(ctx,2,[{skill:'ride',target:'boat',to:[40,63,0]}],12);
  ctx.position.x=40;
  trip.settle(ctx,{taskId:2,kind:'blocked',text:''},13);
  trip.accept(ctx,3,[{skill:'goto',at:[41,64,0]},{skill:'ride',recover:true,entityId:12}],14);
  const token=trip.settle(ctx,landed(3),15)!;
  return {ctx,trip,token};
}
describe('returning to a verified destination after an interruption',()=>{
  it('replans only movement after a recovery, preserving the parent status',()=>{
    const {ctx,trip,token}=journey();
    expect(trip.hint(ctx,16)).toContain('续程 #2');
    const next=trip.take(ctx,token,16);
    expect(next).toEqual({slot:2,step:{skill:'goto',at:[1,0],walkOnly:true}});
    expect(parseSteps([next!.step])).not.toHaveProperty('error');
    expect(trip.take(ctx,token,17)).toBeUndefined();
    expect(ctx.goals[0].status).toBe('blocked');
  });
  it.each(['pause','same-slot','revision','map','account','site','version','timeout','stop','replacement','older token'])('invalidates a stale route on %s',reason=>{
    const {ctx,trip,token}=journey();
    if(reason==='pause') ctx.goals[0].status='paused';
    if(reason==='same-slot') ctx.goals[0].at=500;
    if(reason==='revision') ctx.goals[0].revision=6;
    if(reason==='map') ctx.world='minecraft:elsewhere';
    if(reason==='account') ctx.scope='second';
    if(reason==='site') ctx.site=()=>undefined;
    if(reason==='version') ctx.site=()=>({anchor:[0,64,0],size:[5,5,5],version:'b'});
    if(reason==='stop') trip.clear();
    if(reason==='replacement') trip.accept(ctx,4,[{skill:'goto',at:[130,67,0]}],16);
    if(reason==='older token') trip.accept(ctx,5,[{skill:'ride',off:true}],16);
    expect(trip.take(ctx,token,reason==='timeout'?900_000:17)).toBeUndefined();
  });
  it('requires a recovered boat, not a hand swap, dismount, or unrelated report',()=>{
    const {ctx,trip}=scenario();
    trip.accept(ctx,2,[{skill:'ride',off:true}],11);
    ctx.position.x=30;
    const hit=landed(2); hit.steps![0].rideEvidence!.operation='dismount';
    expect(trip.settle(ctx,hit,13)).toBeUndefined();
    expect(trip.settle(ctx,landed(3),14)).toBeUndefined();
    expect(trip.hint(ctx,15)).toContain('续程');
  });
  it('does not follow ambiguous, relative or combined actions',()=>{
    const {ctx,trip}=scenario();
    trip.accept(ctx,2,[{skill:'goto',at:['~1',64,1]}],11);
    expect(trip.tracking).toBe(false);
    trip.accept(ctx,3,[{skill:'goto',at:[1,64,0]},{skill:'eat'}],12);
    expect(trip.tracking).toBe(false);
    ctx.goals=[...ctx.goals,{...ctx.goals[0],slot:3}];
    trip.accept(ctx,4,[{skill:'goto',at:[1,64,0]}],13);
    expect(trip.tracking).toBe(false);
  });
  it('can continue after measured escape progress but never retraces a repeated or retreating warp',()=>{
    const {ctx,trip}=scenario();
    expect(trip.afterEscape(ctx,11,false)).toBeUndefined();
    ctx.position.x=40;
    expect(trip.afterEscape(ctx,12,true)).toBeUndefined();
    expect(trip.afterEscape({...ctx,world:'elsewhere'},13,false)).toBeUndefined();
    const token=trip.afterEscape(ctx,14,false)!;
    expect(trip.take(ctx,token,16)?.step).toEqual({skill:'goto',at:[1,0],walkOnly:true});
    expect(trip.afterEscape(ctx,17,false)).toBeUndefined();
    const water=journey();
    expect(water.trip.afterEscape(water.ctx,18,false)).toBeUndefined();
  });

  it('links only an unambiguous pending approach for review without granting movement or build rights',()=>{
    const {ctx,trip}=scenario();
    const project=ctx.goals[0]!;
    project.status='paused';
    const approach={...project,slot:3,status:undefined,kind:null,blueprint:null,
      plan:{steps:[{...project.plan.steps[0]!,do:'找工地 [0,64,0] 的入口'}]}};
    ctx.goals=[project,approach];
    const before=JSON.stringify(ctx.goals);
    expect(relatedSiteReview(ctx)).toMatchObject({key:'workshop',slot:2,via:3});
    expect(JSON.stringify(ctx.goals)).toBe(before);
    trip.accept(ctx,2,[{skill:'goto',at:[0,64,0]}],100);
    expect(trip.tracking).toBe(false);
    for(const text of ['工地 [0,64,1]','工地 [0,65,0]','工地 [0,64,0] 到 [1,64,2]','钓鱼 [0,64,0]']) {
      approach.plan.steps[0]!.do=text;
      expect(relatedSiteReview(ctx)).toBeUndefined();
    }
    approach.plan.steps[0]!.do='工地 (0, 64, 0)';
    ctx.goals=[project,approach,{...project,slot:1,blueprint:'ambiguous'}];
    expect(relatedSiteReview(ctx)).toBeUndefined();
    ctx.goals=[project,approach];
    ctx.site=()=>undefined;
    expect(relatedSiteReview(ctx)).toBeUndefined();
  });
  it('still surveys a unique nearby held site after the approach was retired, with no travel authority',()=>{
    const {ctx,trip}=scenario();
    const project=ctx.goals[0]!;
    project.status='paused';
    const approach={...project,slot:4,status:'blocked' as const,blueprint:null};
    ctx.goals=[project,approach];
    expect(relatedSiteReview(ctx)).toBeUndefined(); // far from the site
    ctx.position={x:2,z:-1};
    const before=JSON.stringify(ctx.goals);
    expect(relatedSiteReview(ctx)).toMatchObject({key:'workshop',slot:2,via:undefined});
    expect(JSON.stringify(ctx.goals)).toBe(before);
    expect(trip.hint(ctx,20)).toBeFalsy();
    ctx.goals=[project,{...approach,status:'active'}];
    expect(relatedSiteReview(ctx)).toBeUndefined();
    ctx.goals=[project,{...approach,blueprint:'other'}];
    expect(relatedSiteReview(ctx)).toBeUndefined();
    ctx.goals=[project];ctx.site=()=>undefined;
    expect(relatedSiteReview(ctx)).toBeUndefined();
  });
  it('also associates explicitly scoped position probes without a blueprint',()=>{
    const {ctx,trip}=scenario();
    ctx.goals[0].blueprint=null;
    ctx.goals[0].plan.steps[0].verify=[{source:'position',region:{min:[0,4,0],max:[2,90,2],dimension:ctx.world}}];
    trip.accept(ctx,2,[{skill:'goto',at:[1,65,0]}],11);
    expect(trip.tracking).toBe(true);
    ctx.world='minecraft:other';
    trip.accept(ctx,3,[{skill:'goto',at:[1,65,0]}],12);
    expect(trip.tracking).toBe(false);
  });
});

it('protects a referenced worksite even on hold, and still permits intentional retirement',()=>{
  const h=methodHarness('1.21.1'),w=h.world as any,bot=h.bot as any;
  const detach=installWorldIdentity(bot);
  try {
    w.bridge.retune=()=>{};
    bot._client.emit('respawn',{worldName:'minecraft:test'});
    w.goalTable();
    const plan=acceptBlueprint({size_xyz:[2,1,1],axis_order:'YZX',site_mode:'new',
      palette:['minecraft:air','minecraft:barrel','minecraft:furnace'],layers:[[[1,2]]]});
    if(!plan.ok)throw Error(JSON.stringify(plan));
    w.blueprints.save({key:'workshop',name:'shed'},plan);
    w.blueprints.bind('workshop',[5,64,7],Date.now()-1000);
    w.setGoal({add:{text:'build',blueprint:'workshop',plan:[{do:'inspect',judgment:'check'}]}});
    w.setGoal({block:{slot:1,reason:'site access'}});
    const out=w.setBlueprint({unload:'workshop'});
    expect(out.feedback.code).toBe('project_in_use');
    expect(w.blueprints.binding('workshop').anchor).toEqual([5,64,7]);
    w.goalTable().list=[];
    expect(w.setBlueprint({unload:'workshop'}).failed).not.toBe(true);
    expect(w.blueprints.binding('workshop')).toBeUndefined();
  } finally {detach(); h.close();}
});
