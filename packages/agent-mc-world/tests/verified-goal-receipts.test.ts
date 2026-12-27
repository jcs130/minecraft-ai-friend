import { expect, it } from 'vitest';
import { createGoalCheckpoint, restoreGoalCheckpoint } from '../core/goal-checkpoint.ts';
import { goalPlanDoneIssue } from '../core/goal-plan.ts';
import { methodHarness } from './method-harness.ts';

it('exposes the original checkpoint independently of a later claim to the pack', () => {
  const h = methodHarness('1.21.1');
  const w = h.world as any;
  try {
    const criterion = 'the current attempt reports ready';
    w.setGoal({add:{text:'准备出发',plan:[{do:'准备',verify:criterion}]}});
    let checkpoint;
    w.extensionGoalRejection = (...args: unknown[]) => {
      checkpoint = args[4];
      return '缺当前场次回执';
    };
    expect(w.setGoal({milestone:{slot:1,step:1,judgment:'工具已带齐'}})).toContain('缺当前场次回执');
    expect(checkpoint).toEqual({do:'准备',judgment:criterion,claim:'工具已带齐'});
    expect(w.goalTable().list[0].plan.steps[0].state).toBe('pending');
  } finally { h.close(); }
});

it('only treats a repeated status as independent when the bound attempt passed its live gate', () => {
  const h = methodHarness('1.21.1');
  const w = h.world as any;
  try {
    let active = 'attempt-a';
    w.extensionGoalScope = () => active;
    const judgment = '验收条件由当前场次确认';
    w.setGoal({ add: { text: '测试核验', plan: [{ do: '检查项目', judgment }] } });
    const mark = { milestone: { slot: 1, step: 1, judgment } };
    const goal = w.goalTable().list[0];
    expect(goal.evidenceScope).toBe(active);
    expect(w.setGoal(mark)).toContain('只重复了验收条件');
    expect(goal.plan.steps[0].state).toBe('pending');
    w.extensionGoalRejection = () => null;
    active = 'attempt-b';
    expect(w.setGoal(mark)).toContain('只重复了验收条件');
    active = 'attempt-a';
    expect(w.setGoal(mark)).toContain('这次登记');
    const scope = { realm: 'example', account: 'fixture', agent: 'sample' };
    const saved = createGoalCheckpoint(scope, w.goalTable().list);
    const restored = restoreGoalCheckpoint(saved, scope);
    expect(goalPlanDoneIssue(restored[0]!.plan)).toBeNull();
    const other = structuredClone(saved);
    other.goals[0]!.evidenceScope = 'attempt-b';
    expect(goalPlanDoneIssue(restoreGoalCheckpoint(other, scope)[0]!.plan)).toContain('reopen');
  } finally { h.close(); }
});

it('binds server attempts without accepting a forged run, isolates later attempts, and honours server verification', async () => {
  const h=methodHarness('1.21.1');
  const w=h.world as any;
  try {
    let run='first',verified=false;
    w.extensionGoalScope=()=>run;
    w.extensionGoalRejection=(_:unknown,_act:string,_step:string,bound:string) =>
      bound !== run ? '场次不符' : verified ? null : '等待实测';
    const act=(args:unknown)=>w.setGoal(args);
    act({add:{text:'完成测试项目',plan:[{do:'完成测试项目',judgment:'验收通过'}]}});
    const mark={milestone:{slot:1,step:1,judgment:'验收通过'}};
    expect(w.goalTable().list[0].evidenceScope).toBe('first');
    expect(act(mark)).toContain('等待实测');
    run='next'; verified=true;
    expect(act(mark)).toContain('场次不符');
    run='first';
    expect(act(mark)).toContain('登记');
    run='next';
    expect(act({done:1})).toContain('场次不符');
    expect(w.goalTable().list).toHaveLength(1);
    run='first';act({done:1});
    expect(w.goalTable().list).toHaveLength(0);
  } finally {h.close();}
});

it('does not remove a linked blueprint based on a model milestone when a site cannot be checked',()=>{
  const h=methodHarness('1.21.1');
  const w=h.world as any;
  try {
    w.setGoal({add:{text:'完成小屋',plan:[{do:'完成施工',judgment:'验收通过'}]}});
    w.setGoal({milestone:{slot:1,step:1,judgment:'验收通过'}});
    w.goalTable().list[0].blueprint='site-a';
    expect(w.setGoal({done:1})).toMatch(/未验收|不能验收/);
    expect(w.goalTable().list).toHaveLength(1);
  } finally {h.close();}
});

it('verifies a numerical completion claim even under a generic construction checkpoint',()=>{
  const h=methodHarness('1.21.1');
  const w=h.world as any;
  try {
    w.setGoal({add:{text:'建造小屋',plan:[{do:'续推',judgment:'复核现场'}]}});
    w.goalTable().list[0].blueprint='site-b';
    expect(w.setGoal({milestone:{slot:1,step:1,judgment:'施工已达 100%'}})).toMatch(/未验收|不能验收/);
    expect(w.goalTable().list[0].plan.steps[0].state).toBe('pending');
  } finally {h.close();}
});

it('honours registered site criteria even if the later claim is generic or explicitly pending',()=>{
  const h=methodHarness('1.21.1');
  const w=h.world as any;
  try {
    w.setGoal({add:{text:'小屋',plan:[{do:'续推',judgment:'施工至 159/159 格'}]}});
    w.goalTable().list[0].blueprint='site-b';
    w.blueprints.get=()=>({plan:{placeCells:159}});
    w.goalConstructionCheck=()=>({verdict:'unknown',text:'不能核实'});
    expect(w.setGoal({milestone:{slot:1,step:1,judgment:'已点亮'}})).toContain('尚未验收');
    w.goalConstructionCheck=()=>({verdict:'ok',text:'已对账'});
    expect(w.setGoal({milestone:{slot:1,step:1,judgment:'等待现场验收结果'}})).toContain('等待验收');
    expect(w.goalTable().list[0].plan.steps[0].state).toBe('pending');
  } finally {h.close();}
});
