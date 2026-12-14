import { expect, it } from 'vitest';
import {AutonomySession, type ObjectiveSample} from '../src/client/autonomy-session.ts';
const item = (observedAt=10,progress=0,instance='job:a:run1'):ObjectiveSample=>({
  key:'job:a',instance,observedAt,phase:'active',progress,target:10});
const options=[
  {id:'resume',kind:'resume',value:8,available:true},
  {id:'alternative',kind:'explore',value:9,available:true},
  {id:'stock',kind:'prepare',available:true},
] as const;
it('links advances to a fresh run, preserving a blocked task across alternated reads',()=>{
  const s=new AutonomySession();
  const observe=(t:number,n:number)=>s.observe([item(t,n),{...item(t,1,'job:b:run2'),key:'job:b'}],t,t);
  expect(observe(10,0)).toBe(true);
  expect(s.advise(10,options).optionId).toBe('resume');
  s.outcome('one','local','blocked',11);
  s.outcome('one','local','blocked',12);
  expect(s.changeNeeded(12)).toBe(false);
  s.sample({kind:'read',fingerprint:'query2'});
  s.outcome('two','local','unchanged',13);
  expect(s.changeNeeded(13)).toBe('replan');
  expect(s.changeNeeded(14)).toBe(false);
  expect(observe(15,0)).toBe(true);
  expect(s.advise(15,options)).toMatchObject({optionId:'alternative',alternative:{key:'job:b'}});
  expect(observe(16,2)).toBe(true);
  expect(s.advise(16,options).optionId).toBe('resume');
  expect(observe(14,7)).toBe(false);
  expect(s.focus(17)?.progress).toBe(2);
  expect(observe(18,10)).toBe(true);
  expect(s.advise(18,options).reason).toBe('verify_completion_and_delivery');
  expect(s.focus(120019)).toBeUndefined();
});
it('rejects expired, future and ambiguous records, never resumes paused work',()=>{
  for (const goals of [[{...item(),expiresAt:11}],[item(12)],[item(),item()],[item(10,11)]]) {
    expect(new AutonomySession().observe(goals,10,11)).toBe(false);
  }
  const s=new AutonomySession();
  s.observe([{...item(),phase:'paused'}],10,11);
  expect(s.focus(12)).toBeUndefined();
  s.observe([{...item(12),phase:'deliver'}],12,12);
  expect(s.advise(12,options).reason).toBe('verify_completion_and_delivery');
  s.released('job:a',13);
  expect(s.reconsider('job:a',14)).toBe('just_released');
  expect(s.reconsider('job:b',14)).toBeUndefined();
  expect(s.reconsider('job:a',300014)).toBeUndefined();
});
it('shares a bounded native idle window, no extra cue on reads, foreign results or holds',()=>{
  const s=new AutonomySession();
  s.observe([item()],10,10);
  expect(s.idle(10,true,false)).toBeNull();
  expect(s.idle(10010,true,false)).toBe('initial');
  s.admitted([{skill:'look'},{skill:'build',dryRun:true}]);
  expect(s.idle(30010,true,false)).toBe('retry');
  expect(s.idle(55010,true,false)).toBe('recheck');
  expect(s.idle(90010,true,false)).toBeNull();
  s.pending('old'); s.resolve('foreign');
  expect(s.advise(90011,options).stage).toBe('wait');
  s.resolve('old');
  s.hold();
  expect(s.idle(121000,true,false)).toBeNull();
  s.admitted([{skill:'goto'}]);
  expect(s.idle(122000,true,false)).toBeNull();
  expect(s.idle(132000,true,false)).toBe('initial');
  expect(s.idle(152000,true,true)).toBeNull();
  expect(s.idle(172000,true,false,173000)).toBeNull();
});
it('detects a physical loop without claiming that a walk advances a task',()=>{
  const s=new AutonomySession();
  s.observe([item()],10,10);
  const a=[0,4,0], b=[2,4,2];
  s.routeReview('a','test:one',a,b,11);
  s.routeReview('b','test:one',b,a,12);
  s.routeReview('c','test:one',a,b,13);
  expect(s.changeNeeded(13)).toBe('replan');
  expect(s.focus(13)?.progress).toBe(0);
  expect(s.advise(13,options).optionId).toBe('stock');
});


import {ActionMonitor} from '../src/client/action-monitor.ts';
it('observes only originally admitted actions and limits probes',()=>{
  const m=new ActionMonitor();
  expect(m.watch('original','move',1)).toBe(true);
  expect(m.watch('original','move',2)).toBe(false);
  expect(m.take(2490)).toBeUndefined();
  expect(m.finish('foreign')).toBeUndefined();
  for (const at of [2501,5501,11501,23501])
    expect(m.take(at)).toEqual({id:'original',kind:'move',last:at===23501});
  expect(m.take(100000)).toBeUndefined();
  expect(m.finish('original')).toBe('move');
  expect(m.watch('original','move',100001)).toBe(false);
});
it('alternating stale views share the same core information-streak policy',()=>{
  const s=new AutonomySession();
  for (let i=0;i<6;i++) s.inspected('view'+(i%2),'unchanged','r'+i,i);
  expect(s.changeNeeded(7)).toBe('replan');
  expect(s.inspected('view1','change','r6',8)?.newInformation).toBe(true);
});

it('empty pages cannot reset idle budgets or silently retire another page',()=>{
  const s=new AutonomySession();
  s.idle(1,true,false);
  s.observe([],2,2);
  expect(s.idle(10001,true,false)).toBe('initial');
  s.observe([],10002,10002);
  expect(s.idle(20002,true,false)).toBeNull();
  s.observe([item(20003)],20003,20003);
  expect(s.observe([],20004,20004,true)).toBe(false);
  expect(s.focus(20004)?.key).toBe('job:a');
});

it('never refreshes an alternate from a different page or counts a different role',()=>{
  const s=new AutonomySession();
  const other={...item(10,1,'job:b:run2'),key:'job:b'};
  s.observe([item(),other],10,10);
  expect(s.reconsider('job:b',11)).toBe('already_active');
  expect(s.observe([item(20)],20,20,true,2)).toBe(true);
  expect(s.advise(20,options,true).alternative?.observedAt).toBe(10);
  expect(s.reconsider('job:b',120011)).toBeUndefined();
  expect(s.advise(120011,options,true).alternative).toBeUndefined();
});
