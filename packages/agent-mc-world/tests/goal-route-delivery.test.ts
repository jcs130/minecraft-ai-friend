import { describe, expect, it } from 'vitest';
import { applyGoal, parseGoal, recordedMilestone, type GoalTable } from '../core/goal-board.ts';
import { createGoalCheckpoint, restoreGoalCheckpoint } from '../core/goal-checkpoint.ts';
import { goalPlanDoneIssue, goalPlanSummary, parseGoalPlan, recordGoalJudgment, reopenGoalJudgment } from '../core/goal-plan.ts';

const route={
  do:'天亮后向营地或雪原方向寻找实测可达路线，绕过岩壁',
  judgment:'找到连续可达路径至雪原落脚点 (235,72,-4)，记录路径坐标与方块类型',
};
const later='落脚点 (0,65,-4) 已经加固，草地上有照明。天亮后继续验证通往雪原 (235,72,-4) 的路线。';
const arrival={do:'抵达雪原落脚点后扩建围墙与屋顶，并布置火把照明',judgment:'雪原落脚点有围墙与屋顶，内部有火把照明，可安全过夜'};
const notThere='已经经由直井到达草地边缘。撤出路线验证完成，尚未抵达雪原落脚点。';
const world='minecraft:surface';
const scope={realm:'lab',account:'test',agent:'bot'};
function planFor(steps:object[]) {
  const p=parseGoalPlan(steps);
  if ('error' in p) throw Error(p.error);
  return p;
}
function apply(table:GoalTable,raw:Record<string,unknown>) {
  const op=parseGoal(raw,table,world);
  if ('error' in op) throw Error(op.error);
  return applyGoal(table,op,{day:1,at:100,realTime:'2026-01-01T00:00:00Z'},undefined,undefined,world);
}
describe('a travel outcome belongs to its own milestone',()=>{
  it('does not re-credit an explicitly missing arrival after the preceding route is proven',()=>{
    const p=planFor([route,arrival]);
    for (const [i,note] of [later,notThere].entries()) {
      Object.assign(p.steps[i]!,{state:'judged',evidence:{judgedAt:105,note},completedAt:105});
    }
    expect(goalPlanSummary(p).completed).toBe(0);
    expect(reopenGoalJudgment(p,1).ok).toBe(true);
    const passage={dimension:world,from:[0,65,-4] as [number,number,number],to:[235,72,-4] as [number,number,number],
      ticks:580,originBlock:'stone',landingBlock:'snow_block',startedAt:120,arrivedAt:12900};
    expect(recordGoalJudgment(p,1,'已沿坡走通到目标，途中是石路，终点积雪',13000,{passage}).ok).toBe(true);
    expect(goalPlanSummary(p).completed).toBe(1);
    expect(goalPlanDoneIssue(p)).toContain('第 2 步');
    expect(reopenGoalJudgment(p,2).ok).toBe(true);
    expect(recordGoalJudgment(p,2,notThere,14000).ok).toBe(false);
    expect(recordGoalJudgment(p,2,'起初未抵达雪原落脚点，后来已抵达雪原落脚点，墙和屋顶已竣工，灯已点亮。',15000).ok).toBe(true);
  });

  it('credits the camp, refuses the same camp report for the next route, including after restart',()=>{
    const t:GoalTable={list:[]};
    apply(t,{add:{text:'先整备再探路',plan:[
      {do:'加固临时落脚点',judgment:'现场有照明'},route,{do:'修屋顶',judgment:'确认遮雨'},
    ]}});
    const goal=t.list[0]!;
    const plan=goal.plan;
    const note={slot:1,judgment:later};
    apply(t,{milestone:{...note,step:1}});
    expect(goalPlanSummary(plan).completed).toBe(1);
    expect(apply(t,{milestone:{...note,step:2}})).toMatch(/路线.*待|实走/);
    expect(goalPlanSummary(plan).completed).toBe(1);
    // A legacy writer had credited the same statement as a second milestone.
    Object.assign(plan.steps[1]!,{state:'judged',evidence:{judgedAt:105,note:later},completedAt:105});
    const restored=restoreGoalCheckpoint(createGoalCheckpoint(scope,[goal],109),scope)[0]!;
    expect(goalPlanSummary(restored.plan).completed).toBe(1);
    expect(recordedMilestone(restored,{kind:'milestone',...note,step:2},world)).toBeUndefined();
    expect(goalPlanDoneIssue(restored.plan)).toContain('reopen');
    expect(recordGoalJudgment(restored.plan,3,'材料已铺好',110).ok).toBe(false);
  });

  it.each([
    '天亮后用于通往雪原 (235,72,-4) 路线验证。',
    '已经到了 (235,72,-4)，全程草地，路线已实走通过。',
    '找到了路，终点 (235,72,-4)。',
  ])('cannot create physical evidence by restating coordinates or outcomes: %s',note=>{
    const p=planFor([route]);
    expect(recordGoalJudgment(p,1,note,100)).toMatchObject({ok:false,incomplete:true});
    expect(p.steps[0]!.evidence).toBeNull();
  });

  it.each([
    ['找到可通行的路线','确认路线可达','今天只修好了桥头，路线尚未验证。'],
    ['探明去向','找到连续可达路径','天亮再试着找条小路，路还没走通。'],
    ['Find a route','Find a passable route','The camp is lit. Will check the route at dawn.'],
  ])('refuses explicit deferral without a coordinate for %s',(action,judgment,note)=>{
    const p=planFor([{do:action,judgment}]);
    expect(recordGoalJudgment(p,1,note,200).ok).toBe(false);
  });

  it.each([
    [arrival.do,arrival.judgment,'已抵达雪原落脚点，围墙与屋顶已建好并照明。尚未抵达港口。'],
    ['探路','找到连续可达路径','天亮后已经走通全程，路线均可通行。'],
    ['调查是否抵达落脚点后可安全休息','记录是否能抵达该处','还未抵达落脚点。'],
    ['调查路径是否可达','记录能否通行','路径不通，天亮后再查路线。'],
    ['核对物资','统计随身石料','石料已经数完，明日再验走后半程。'],
    ['找到连续可达路径','找到连续可达路径','起初路线未通，随后绕开岩壁，现已走通全程。'],
    ['制定路线','画出到 (13,64,1) 的备选路线图','已画好，出发后再验证路线。'],
  ])('preserves a separate survey, supply result or resolved route: %s',(action,judgment,note)=>{
    const p=planFor([{do:action,judgment}]);
    expect(recordGoalJudgment(p,1,note,100).ok).toBe(true);
  });
});
