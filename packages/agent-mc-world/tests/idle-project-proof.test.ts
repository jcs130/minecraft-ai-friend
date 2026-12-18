import { expect, it } from 'vitest';
import { describeIdleWork, IdleReadinessWakePolicy } from '../src/client/index.ts';

function state(at:number) {
 const identity={slot:1,revision:3};
 return {
   world:{key:'minecraft:ridge'},
   performanceActivity:{mode:'idle',scopeId:'realm',observedAt:at},
   liveQueue:{observedAt:at,waiting:[],running:null,hold:null},readiness:{at},
   idleWork:{sampledAtMs:at,
    goal:{...identity,text:'剩两格',completed:0,total:2,next:'铺地',ageMinutes:95,isBuild:true},
    project:{...identity,summary:'现场还差10格',next:'先取石料',other:'换到安全侧面',
      measurement:{version:'v1',matched:20,total:30,conflicts:0}}}
 } as any;
}
it('keeps proof independent of model and wake counts and respects the measured project',()=>{
 const p=new IdleReadinessWakePolicy();
 expect(p.followThrough(state(1),1)).toBeUndefined();
 p.reset();
 const second=state(60001);
 expect(p.followThrough(second,60001)).toMatchObject({observations:2,note:expect.stringContaining('安全侧面')});
 expect(p.followThrough(second,60001)).toBeUndefined();
 expect(describeIdleWork(second.idleWork).join('')).toMatch(/现场还差10格.*先取石料/);
 expect(describeIdleWork(second.idleWork).join('')).not.toMatch(/剩两格|inspire/);
 const progressed=state(90001);
 progressed.idleWork.project.measurement.matched++;
 expect(p.followThrough(progressed,90001)).toBeUndefined();
 const hold=state(100000);
 hold.readiness.collaboration={slot:1};
 expect(p.followThrough(hold,100000)).toBeUndefined();
 const changed=state(101000);
 changed.world.key='elsewhere';
 expect(p.followThrough(changed,101000)).toBeUndefined();
 p.clearFollowThrough();
 expect(p.followThrough(state(102000),102000)).toBeUndefined();
});
it('does not manufacture work from stale, paused, unowned or unsafe cues',()=>{
 const p=new IdleReadinessWakePolicy();
 p.followThrough(state(1),1);
 for (const patch of [{pausedGoalsOnly:true},{commandBusy:true},{escaping:true},{submerged:true},{windowId:5}]) {
   const s=state(100); Object.assign(s.readiness,patch);
   expect(p.followThrough(s,100)).toBeUndefined();
 }
 expect(p.followThrough(state(10),30000)).toBeUndefined();
 const s=state(200);s.idleWork.project.revision++;
 expect(p.followThrough(s,200)).toBeUndefined();
});
