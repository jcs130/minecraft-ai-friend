import { expect, it } from 'vitest';
import { ActivityPlanner, type ActivityFrame, type ActivityOption } from '../src/client/autonomy.ts';
const options:ActivityOption[]=[
  {id:'work',kind:'resume',available:true},
  {id:'travel',kind:'explore',value:8,cost:3,risk:1,available:true},
  {id:'resupply',kind:'prepare',available:true},
  {id:'partner',kind:'cooperate',available:true,value:10}
];
const frame: ActivityFrame={nowMs:1, ready:true,goal:{id:'project-1',progress:0,target:10},options};
const action=(n:number,outcome:'advanced'|'blocked'|'unchanged'='blocked')=>({
  ...frame, evidence:{id:'id'+n,optionId:'work',outcome}
});
it('resumes a known objective, gates cooperation by affirmative evidence',()=>{
  const planner=new ActivityPlanner();
  expect(planner.plan(frame).optionId).toBe('work');
  expect(planner.plan({...frame,options:options.map(x=>({...x,partnerReady:true}))}).optionId).toBe('partner');
  expect(planner.plan({...frame,goal:undefined}).optionId).toBe('travel');
});
it('does not duplicate terminal failures or count general activity as progress',()=>{
  const planner=new ActivityPlanner();
  expect(planner.plan(action(1)).stagnant).toBe(1);
  for(let i=0;i<12;i++) expect(planner.plan(action(1)).stagnant).toBe(1);
  expect(planner.plan(action(2,'unchanged'))).toMatchObject({stagnant:2,stage:'replan',optionId:'travel'});
  expect(planner.plan(frame).stagnant).toBe(2);
  expect(planner.plan(action(3,'advanced'))).toMatchObject({stagnant:0,optionId:'work'});
  expect(planner.plan(action(2)).stagnant).toBe(0);
});
it('revisits a goal without forgetting the failure history or swapping other goals',()=>{
  const p=new ActivityPlanner();
  p.plan(action(1));p.plan(action(2));
  expect(p.plan({...frame,goal:{id:'another'}}).stagnant).toBe(0);
  expect(p.plan(frame).stagnant).toBe(2);
  expect(new ActivityPlanner().plan(frame).stagnant).toBe(0);
  expect(p.plan({...frame,goal:{...frame.goal!,progress:1}}).stagnant).toBe(0);
});
it('preserves blocked and pending goals even with high scoring alternatives',()=>{
  const p=new ActivityPlanner();
  expect(p.plan({...frame,goal:{id:'q',blocked:true}})).toMatchObject({stage:'replan',optionId:'travel'});
  expect(p.plan({...frame,unknownRequestId:'original'})).toEqual({stage:'reconcile',reason:'check_original_receipt',stagnant:0});
  expect(p.plan({...frame,goal:{id:'q',progress:10,target:10}}).reason).toBe('verify_completion_and_delivery');
});
it('suspends on waits, unready, busy and out-of-order observations',()=>{
  const p=new ActivityPlanner();
  for(const extra of [{ready:false},{busy:true},{waitingUntilMs:2},{nowMs:0},{goal:{id:'test',progress:NaN}}])
    expect(p.plan({...frame,...extra}).stage).toBe('wait');
  expect(p.plan({...frame,nowMs:2,waitingUntilMs:2}).stage).toBe('continue');
});
it('does not invent a fallback for invalid, risky or ambiguous choices',()=>{
  for(const list of [[],[options[1],options[1]],[{...options[0],available:false}],[{...options[1],risk:10}],
    [{...options[2],cost:-1}],[{...options[2],value:Infinity}],[options[3]]])
    expect(new ActivityPlanner().plan({...frame,options:list}).optionId).toBeUndefined();
});
it('uses confirmed experience to change tie breaking, never to enable a disabled method',()=>{
  const p=new ActivityPlanner(), choice={...options[2],id:'other'};
  const evidence={id:'one',optionId:'other',outcome:'advanced'} as const;
  expect(p.plan({...frame,options:[options[2],choice],evidence}).optionId).toBe('other');
  expect(p.plan({...frame,options:[options[2],{...choice,available:false}],evidence}).optionId).toBe('resupply');
});
