import { expect, it } from 'vitest';
import { applyGoal, parseGoal, type GoalOp, type GoalTable } from '../core/goal-board.ts';
import { restoreGoalCheckpoint } from '../core/goal-checkpoint.ts';
import { arrivalHeight, progressIssue } from '../core/goal-measurements.ts';
import { goalPlanDoneIssue, goalPlanSummary, judgmentNeedsReview, milestoneLabel, type GoalProbeContext } from '../core/goal-plan.ts';

const dimension = 'minecraft:overworld';
const scope = {realm:'test-realm', agent:'agent', account:'traveller'};
const visit = '实测到达 Y≥96 且周边为山地';
const count = 'status 显示进度增加';
const climb = '已抵达高地并核实地貌';
function board(first=visit, second=count) {
  const t:GoalTable = {list:[]};
  const op=parseGoal({add:{text:'越过山岭实地勘察', plan:[
    {do:'翻越高地',judgment:first}, {do:'复查结果',judgment:second},
  ]}}, t, dimension);
  if ('error' in op) throw Error(op.error);
  applyGoal(t,op,{at:100,day:1,realTime:new Date(100).toISOString()},undefined,undefined,dimension);
  return t;
}
const restored = (t:GoalTable) => ({list: restoreGoalCheckpoint(
  structuredClone({schema:'agent-mc-goals/v1',scope,savedAt:300,goals:t.list}),scope)});
function mark(t:GoalTable, step:number, judgment:string, y:number, world=dimension, attempt?:string) {
  const at=150+step;
  const op: GoalOp={kind:'milestone',slot:1,step,judgment};
  const ctx = {dimension:world,position:()=>[2,y,-8]} as GoalProbeContext;
  return applyGoal(t,op,{at,day:1,realTime:new Date(at).toISOString()},undefined,undefined,
    dimension,undefined,undefined,ctx,undefined,undefined,attempt);
}
const plan = (t:GoalTable) => t.list[0]!.plan;

it('reads floor Y from the same world even if the proposed note says it reached the height', () => {
  const t=board();
  expect(mark(t,1,'已上岸，脚下 Y=160',95.99)).toContain('Y=95');
  expect(mark(t,1,climb,120,'minecraft:other')).toContain('同世界');
  expect(mark(t,1,climb,NaN)).toContain('同世界');
  expect(goalPlanSummary(plan(t)).completed).toBe(0);
  mark(t,1,climb,96.2);
  expect(goalPlanSummary(plan(restored(t))).completed).toBe(1);
});
it('handles signed upper bounds and leaves surveys and alternatives alone', () => {
  const t=board('抵达Y<=−3');
  expect(mark(t,1,'落在洞口',-2)).toContain('Y=-2');
  mark(t,1,'下到谷底',-2.1);
  expect(goalPlanSummary(plan(t)).completed).toBe(1);
  for (const judgment of ['查明是否到达Y≥80','看到 Y≥80 的高台','到达Y≥80或在山下会合','到达 Y≥70 且 Y≤90']) {
    expect(arrivalHeight({judgment})).toBeUndefined();
  }
});
it('rejects obsolete samples on restore and cross-world closure', () => {
  const t=board(visit,'看清北面地貌');
  mark(t,1,climb,100); mark(t,2,'北面是一片沙滩',61);
  expect(goalPlanSummary(plan(restored(t))).completed).toBe(2);
  const proof=plan(t).steps[0]!.evidence;
  if (!proof || !('heightSample' in proof) || !proof.heightSample) throw Error('missing sample');
  proof.heightSample.dimension='minecraft:other';
  expect(applyGoal(t,{kind:'done',slot:1},{at:250,day:1,realTime:new Date(250).toISOString()},
    undefined,undefined,dimension)).toContain('其他世界');
  proof.heightSample.observedAt--;
  expect(goalPlanSummary(plan(restored(t))).completed).toBe(0);
});
it('does not grant an unbound draft the counter from another attempt', () => {
  const t=board();
  mark(t,1,climb,102);
  expect(mark(t,2,'进度 0/2→1/2',100,dimension,'elsewhere')).toContain('原任务');
  expect(goalPlanSummary(plan(t)).completed).toBe(1);
});
it('checks binding and positive change independently and retains judgment labels', () => {
  const t=board();
  t.list[0]!.evidenceScope='instance';
  mark(t,1,climb,102);
  expect(mark(t,2,'仍受阻，进度 0/2，路程 5→55',102,dimension,'instance')).toContain('实测回执');
  mark(t,2,'起初受阻，绕行后进度从 0/2 变为 1/2',90,dimension,'instance');
  expect(milestoneLabel(plan(restored(t)))).toBe('实测0 自评2 共2');
});
it('ignores projected, inconsistent, stale and unrelated changes', () => {
  const step={judgment:count};
  for (const s of ['进度没有变，最高高度由 79 到 83','进度 2/5→1/5','进度 0/2→1/3',
    '进度 1→2，进度又回到1','进度 1/2→3/2','预计进度 0→1','进度 0→1 未确认','进度 1→1']) {
    expect(progressIssue(step,s,'instance')).toBeTruthy();
  }
  expect(progressIssue({judgment:'检查进度是否增加'},'仍为0')).toBeUndefined();
});
it('revokes both invalid legacy credits independently without overwriting the field notes', () => {
  const t=board();
  const notes=['在低地上岸，准备继续往高处走','暂时受阻，走了三百格仍差十格高度'];
  plan(t).steps.forEach((s,i)=>Object.assign(s,{state:'judged',completedAt:180,evidence:{note:notes[i],judgedAt:180}}));
  const prior=plan(restored(t));
  expect(prior.steps.map(judgmentNeedsReview)).toEqual([true,true]);
  expect(milestoneLabel(prior)).toBe('0/2');
  expect(goalPlanDoneIssue(prior)).toContain('reopen');
  expect(prior.steps.map(s=>(s.evidence && 'note' in s.evidence) && s.evidence.note)).toEqual(notes);
});
