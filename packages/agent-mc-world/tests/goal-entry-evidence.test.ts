import { expect, it } from 'vitest';
import { applyGoal, goalSnapshotLine, parseGoal, type GoalTable } from '../core/goal-board.ts';
import { createGoalCheckpoint, restoreGoalCheckpoint } from '../core/goal-checkpoint.ts';
import { recordExploration } from '../core/goal-exploration.ts';
import { coordinateGoalPlan, goalPlanSummary, isStepReady, type GoalProbeContext } from '../core/goal-plan.ts';

const level = 'sandbox:mine';
const blocked = '到达任务地点但入口被栅栏阻挡，无法继续深入，需要寻找其他入口或清除障碍';
const inside = { do: '探索矿井内部', judgment: '确认进入内部并记录所见' };
const stamp = { day: null, realTime: '2026-01-01T00:00:00Z', at: 100 };
function write(table: GoalTable, args: Record<string,unknown>, at = 300) {
  const op = parseGoal(args, table);
  if ('error' in op) throw Error(op.error);
  return applyGoal(table, op, { ...stamp, at }, undefined, undefined, level);
}
function fixture(plan: unknown[] = [inside]) {
  const table: GoalTable = { list: [] };
  write(table, { add: { text: '探索此地', plan } }, 100);
  return table;
}
const mark = (judgment: string, step = 1) => ({ milestone: { slot: 1, step, judgment } });
const ctx: GoalProbeContext = {
  observedAt: 350, connectionGeneration: 1, realm: 'test', dimension: level,
  world: { cell: () => null, inventory: () => new Map(), site: () => null, mark: () => null },
  position: () => [0, 64, 0], entities: () => [], items: () => [],
  status: () => ({ health: 20, food: 20, oxygen: 20, burning: false }),
};

it.each([blocked, '走到了矿井入口，无法进入。', '只到入口', '到达矿井入口，计划稍后进入',
  'Found the entrance but could not enter. Need another route.'])('does not convert access failure into interior progress: %s', note => {
  const table = fixture();
  const initial = structuredClone(table);
  expect(write(table, mark(note))).toContain('判断没登记');
  expect(table).toEqual(initial);
  expect(write(table, { done: 1 })).toContain('还不能结案');
});

it('a same-level sighting proves visibility only, even with a valid evidence id', () => {
  const table = fixture();
  const [seen] = recordExploration(table.list[0], [{ world: level, source: 'visible-block', label: 'oak_fence',
    observer: [0, 64, 0], at: [2, 64, 0], seenAt: 200 }]);
  expect(write(table, { milestone: { ...mark(blocked).milestone, evidenceId: seen.id } })).toContain('判断没登记');
  expect(table.list[0].plan.steps[0]).toMatchObject({ state: 'pending', evidence: null });
  expect(write(table, mark('原入口被栅栏挡住，随后从侧面绕行进入，发现了矿车轨道'))).toContain('现场判断');
  expect(table.list[0].plan.steps[0].state).toBe('judged');
});

it.each([
  [{ do: '找到矿井入口', judgment: '定位入口' }, blocked],
  [{ do: '确认入口能否通行', judgment: '记录能否进入与原因' }, blocked],
  [{ do: 'Check whether we can enter', judgment: 'Document the obstruction' }, 'The entrance is blocked'],
  [inside, '路上没有被阻挡，已进入并探索了内部'],
  [inside, '找到矿井入口并进入内部，记录了两条轨道'],
  [inside, '进入矿井后没有发现岔路'],
  [inside, '入口被封住，但已从另一侧进入并记录内部岔路'],
  [inside, 'The entrance was blocked, but we entered from the east.'],
] as const)('preserves a legitimate survey or resolved obstruction: %s', (step, note) => {
  const table = fixture([step]);
  expect(write(table, mark(note))).toContain('现场判断');
  expect(write(table, { done: 1 })).toContain('按宿主判断结案');
});

it('distinguishes a question after required entry from a question about entry itself', () => {
  const table = fixture([{ do: '进入矿井后检查是否有宝箱', judgment: '记录检查结果' }]);
  expect(write(table, mark(blocked))).toContain('判断没登记');
});

it('withdraws ready when a persisted final step only reached the entrance', () => {
  const table = fixture();
  const plan = table.list[0].plan;
  plan.readyAnnounced = true;
  Object.assign(plan.steps[0], { state: 'judged', completedAt: 150, evidence: { note: blocked, judgedAt: 150 } });
  expect(coordinateGoalPlan(plan, ctx).ready).toBe(false);
  expect(plan.readyAnnounced).toBe(false);
});

it('leaves independent milestones available when another branch is blocked', () => {
  const table = fixture([
    { ...inside, id: 'visit' }, { do: '整理照片', id: 'photo', judgment: '照片编号' },
    { do: '写游记', judgment: '有成稿', dependsOn: ['visit','photo'] },
  ]);
  write(table, { block: { slot: 1, step: 1, reason: 'entrance sealed' } });
  expect(write(table, mark('整理出一张照片，编号 5', 2))).toContain('现场判断');
  expect(write(table, mark('游记整理完毕', 3))).toContain('判断没登记');
});

it('retains legacy evidence but prevents ready, dependent progress and closure until reopen', () => {
  const scope = { realm: 'myRealm', account: 'offline:test', agent: 'fixture' };
  const table = fixture([{ ...inside, id: 'visit' }, { do: '画地图', judgment: '看到图像', dependsOn: ['visit'] }]);
  Object.assign(table.list[0].plan.steps[0], { state: 'judged', completedAt: 150, evidence: { note: blocked, judgedAt: 150 } });
  table.list = restoreGoalCheckpoint(createGoalCheckpoint(scope, table.list), scope);
  const plan = table.list[0].plan;
  expect(goalPlanSummary(plan).completed).toBe(0);
  expect(isStepReady(plan, 1)).toBe(false);
  expect(coordinateGoalPlan(plan, ctx).ready).toBe(false);
  expect(goalSnapshotLine(table.list)).toContain('reopen');
  expect(write(table, mark('无现场依据'))).toContain('reopen');
  expect(write(table, { done: 1 })).toContain('reopen');
  expect(plan.steps[0].evidence).toEqual({ note: blocked, judgedAt: 150 });
  write(table, { reopen: { slot: 1, step: 1, reason: '此前仅在入口' } });
  expect(write(table, mark('沿南侧已进入内部，看到两组轨道'))).toContain('现场判断');
  expect(isStepReady(plan, 1)).toBe(true);
});

it.each([true, false])('requires clearance of explicit blockers before claiming progress, step=%s', scoped => {
  const table = fixture();
  write(table, { block: { slot: 1, ...(scoped ? {step: 1} : {}), reason: 'entrance sealed' } });
  expect(write(table, mark('已进入内部'))).toContain('判断没登记');
  expect(write(table, { done: 1 })).toContain('还不能结案');
  write(table, { resume: 1 }, 450);
  expect(table.list[0]).toMatchObject({ status: 'active', lastProgressAt: 450 });
  expect(write(table, mark('已进入内部'), 500)).toContain('现场判断');
});

it('does not bump an already active goal when resume is repeated or status is omitted', () => {
  const table = fixture();
  const goal = table.list[0];
  delete goal.status;
  const before = structuredClone(goal);
  expect(write(table, {resume: 1})).toContain('已活跃');
  expect(goal).toEqual(before);
  write(table, { pause: 1 });
  write(table, { resume: 1 }, 401);
  expect(goal).toMatchObject({ status: 'active', lastProgressAt: 401 });
  const active = structuredClone(goal);
  write(table, { resume: 1 }, 402);
  expect(goal).toEqual(active);
});
