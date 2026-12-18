import {expect,it} from 'vitest';
import {applyGoal,parseGoal,MinecraftWorld,type GoalTable} from '../core/world.ts';
import { MINECRAFT_CLIENT_DEFAULTS } from '../src/client/config.ts';

it('reports capacity before plan validation and preserves every occupied slot', async () => {
  const world = new MinecraftWorld({ cfg: structuredClone(MINECRAFT_CLIENT_DEFAULTS) });
  const goal = world.tools().find(tool => tool.name === 'mc_goal')!;
  const call = (args: Record<string, unknown>) => goal.handler(args, {} as never);
  const text = (receipt: unknown) => typeof receipt === 'string' ? receipt : (receipt as {text:string}).text;
  const project = (slot: number) => ({ text: `project-${slot}`, plan: [{do:'inspect', judgment:'observed'}] });
  const invalid = {add: {text:'new project', plan:[{do:'inspect'}]}};
  for (let slot = 1; slot <= 5; slot++) await call({add:project(slot)});
  for (const request of [invalid, {add:project(6)}]) {
    const rejected = await call(request);
    expect(rejected).toMatchObject({failed:true, meta:{goalAdmission:{code:'GOAL_BOARD_FULL',registered:false,capacity:5}}});
    expect(text(rejected)).not.toContain('project-1');
  }
  const repeat = await call({add:project(4)});
  expect(repeat).toMatchObject({failed:true,meta:{goalAdmission:{code:'GOAL_BOARD_FULL',registered:false}}});
  expect(text(repeat)).toContain('#4 v1');
  expect(text(repeat)).not.toContain('project-4');
  const mixed = await call({...invalid,drop:2});
  expect(mixed).toMatchObject({failed:true});
  expect(text(mixed)).not.toContain('5/5');
  const board = text(await call({}));
  for (let slot = 1; slot <= 5; slot++) expect(board).toContain(`#${slot} v1 project-${slot}`);
  await call({drop:2});
  expect(text(await call(invalid))).toMatch(/verify|judgment/);
  await call({add:project(6)});
  expect(text(await call({}))).toContain('#2 v1 project-6');
});

it('lets a caller recover a rejected plan-only revision without losing the existing goal', async () => {
  const world = new MinecraftWorld({ cfg: structuredClone(MINECRAFT_CLIENT_DEFAULTS) });
  const call = (args: Record<string, unknown>) => world.tools().find(t => t.name === 'mc_goal')!.handler(args, {} as never);
  const text = (receipt: unknown) => typeof receipt === 'string' ? receipt : (receipt as {text:string}).text;
  await call({add:{text:'Review the route',plan:[{do:'read the survey',judgment:'survey receipt'}]}});
  const revise = {slot:1,expectedRevision:1,reason:'The survey contradicted the earlier route',
    plan:[{do:'measure the alternative',judgment:'new survey receipt'}]};
  const missing = await call({revise});
  expect(missing).toMatchObject({failed:true});
  expect(text(missing)).toContain('revise.text');
  const unchanged = await call({});
  expect(text(unchanged)).toContain('#1 v1 Review the route');
  expect(text(unchanged)).toContain('read the survey');
  const tooLong = await call({revise:{...revise,text:'Review the route',reason:'x'.repeat(2001)}});
  expect(tooLong).toMatchObject({failed:true});
  expect(text(tooLong)).toContain('revise.reason');
  expect(text(tooLong)).toContain('2001');
  const repaired = await call({revise:{...revise,text:'Review the route'}});
  expect(text(repaired)).toContain('"after"');
  const current = await call({});
  expect(text(current)).toContain('#1 v2 Review the route');
  expect(text(current)).toContain('measure the alternative');
});

it('returns failed arguments and identifies a host judgment closure without claiming independent verification', async () => {
  const world = new MinecraftWorld({ cfg: structuredClone(MINECRAFT_CLIENT_DEFAULTS) });
  const call = (args: Record<string, unknown>) => world.tools().find(t => t.name === 'mc_goal')!.handler(args, {} as never);
  expect(await call({slot:1})).toMatchObject({failed:true});
  await call({add:{text:'Understand the area',plan:[{do:'review the report',judgment:'read the available observations'}]}});
  await call({milestone:{slot:1,step:1,judgment:'host assessment'}});
  const result = await call({done:1});
  expect(result).toMatchObject({meta:{goalClosure:{phase:'closed',requestedBy:'host',verification:'host-judgment',semanticGoalVerified:false},taskVerification:{outcome:'unknown'}}});
  expect((result as {text:string}).text).toContain('系统未独立证明目标完成');
});
it('keeps goal identity, rejects stale revisions and invalidates old evidence for a revised plan',()=>{
  const table:GoalTable={list:[]},stamp={day:null,realTime:'2026-10-13T00:00:00Z',at:100};
  const apply=(args:Record<string,unknown>)=>{const op=parseGoal(args);if('error' in op)throw new Error(op.error);return applyGoal(table,op,stamp);};
  apply({add:{text:'Collect stone',plan:[{do:'collect',verify:{source:'inventory',item:'stone',count:'>=1'}}]}});
  const goal=table.list[0];
  goal.plan.steps[0].state='verified';
  goal.plan.steps[0].evidence={observedAt:100,connectionGeneration:1,realm:'test',dimension:'overworld',verdict:'ok',results:[]};
  const revise={slot:1,expectedRevision:1,text:'Use wood after the protection denial',reason:'Server refused the original target',
    plan:[{do:'collect wood',verify:{source:'inventory',item:'oak_log',count:'>=2'}}]};
  const receipt=JSON.parse(apply({revise}));
  expect(receipt).toMatchObject({protocol:'agent-mc/v1',kind:'goal-revision',hostAuthored:true,goalCompleted:false,
    before:{text:'Collect stone',revision:1},after:{revision:2}});
  expect(receipt.before.plan.steps[0].state).toBe('verified');
  expect(goal.at).toBe(100);expect(goal.slot).toBe(1);
  expect(goal.plan.steps[0]).toMatchObject({state:'pending',evidence:null});
  expect(apply({done:1})).toContain('还不能结案');
  expect(apply({revise})).toContain('未修订');expect(goal.revision).toBe(2);
});

it('does not invalidate verified steps, current blockers or a revision on a repeated host plan', () => {
  const table:GoalTable={list:[]},stamp={day:null,realTime:'2026-10-13T00:00:00Z',at:100};
  const apply=(args:Record<string,unknown>)=>{
    const op=parseGoal(args); if('error' in op)throw new Error(op.error);
    return applyGoal(table,op,stamp);
  };
  const plan=[
    {id:'survey',do:'Read the site',judgment:'Survey receipt'},
    {id:'collect',dependsOn:['survey'],do:'Gather wood',verify:{source:'inventory',item:'oak_log',count:'>=2'}},
  ];
  const text='Gather at a verified site';
  apply({add:{text:'Review the route',plan}});
  const edit={slot:1,text,plan,reason:'A new area is available'};
  expect(JSON.parse(apply({revise:{...edit,expectedRevision:1}})).after.revision).toBe(2);
  const hit=table.list[0], first=hit.plan.steps[0];
  first.state='judged';first.completedAt=105;
  first.evidence={note:'reviewed the local report',judgedAt:105};
  hit.evidenceScope='attempt-a';
  hit.status='blocked';
  hit.blockerReason='The original route is blocked';
  hit.plan.steps[1].blocker={reason:hit.blockerReason,blockedAt:106};
  const saved=structuredClone(hit);
  for(let i=0;i<9;i++) {
    const receipt=JSON.parse(apply({revise:{...edit,expectedRevision:hit.revision,reason:'Recheck '+i}}));
    expect(receipt).toMatchObject({kind:'goal-unchanged',changed:false,revision:2,goalCompleted:false,slot:1});
    expect(receipt).not.toHaveProperty('after');
    expect(hit).toEqual(saved);
  }
  expect(apply({revise:{...edit,expectedRevision:1}})).toContain('未修订');
  expect(hit).toEqual(saved);
  const different=structuredClone(plan);
  different[1].verify!.count='>=3';
  expect(JSON.parse(apply({revise:{...edit,plan:different,expectedRevision:2}})).after.revision).toBe(3);
  expect(hit.recheckHold).toBe(true);
});
it('compares effective progress, target, binding and normalized step declarations separately',()=>{
  const table:GoalTable={list:[]},stamp={day:null,realTime:'2026-10-13T00:00:00Z',at:100};
  const apply=(args:Record<string,unknown>)=>{
    const op=parseGoal(args); if('error' in op)throw new Error(op.error);
    return applyGoal(table,op,stamp);
  };
  const plan=[{id:'intro',do:'Check arrival',judgment:'Read the actual marker'}],text='Explore';
  apply({add:{text,plan,target:'village'}});
  const edit=(extra:Record<string,unknown>)=>JSON.parse(apply({revise:{slot:1,text,plan,
    expectedRevision:table.list[0].revision??1,reason:'New observations',...extra}}));
  expect(edit({text:' Explore ',target:'village',siteId:null,progress:null}).kind).toBe('goal-unchanged');
  expect(edit({progress:{current:1,total:5,unit:'markers'}}).after.revision).toBe(2);
  expect(edit({progress:{current:1}}).kind).toBe('goal-unchanged');
  expect(edit({progress:{current:2}}).after.revision).toBe(3);
  expect(edit({progress:null}).after.revision).toBe(4);
  expect(edit({target:null}).after.revision).toBe(5);
  expect(edit({siteId:'post'}).after.revision).toBe(6);
  expect(edit({plan:[{...plan[0],id:'second'}]}).after.revision).toBe(7);
});
