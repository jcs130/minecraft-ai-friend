import { expect, it } from 'vitest';
import { applyGoal, goalLine, MinecraftWorld, parseGoal, type GoalTable } from '../core/world.ts';
import { MINECRAFT_CLIENT_DEFAULTS } from '../src/client/config.ts';

const stamp = { day: null, realTime: '2026-10-21T08:00:00Z', at: 100 };
const plan = [{ do: 'inspect the actual crop receipts', judgment: 'crop observations, not a declared counter' }];

function goalTool() {
  const world = new MinecraftWorld({ cfg: structuredClone(MINECRAFT_CLIENT_DEFAULTS) });
  const tool = world.tools().find(t => t.name === 'mc_goal')!;
  return (args: Record<string, unknown>) => tool.handler(args, {} as never);
}

it('does not shrink an agreed count through a milestone or certify the old scope', async () => {
  const call = goalTool();
  await call({add:{text:'收掉近处六格作物并补种', plan:[
    {do:'收割当前六格成熟作物并补种',judgment:'核实收获与补种'}, ...plan]}});
  const milestone = {slot:1,step:1,judgment:'(1,70,2) 等四格均有回执，改按实际四格收口。'};
  expect(await call({milestone})).toMatchObject({failed:true, text:expect.stringContaining('4/6 格'),
    feedback:{outcomeKind:'fail_precondition', code:'goal.milestone'}});
  expect(await call({done:1})).toMatchObject({failed:true});
  expect(await call({})).toContain('里程碑:0/2');
  expect(await call({milestone:{...milestone,judgment:'原先只完成四格，随后补齐，实际完成六格。'}})).toContain('这次登记');
});

it('preserves older disputed notes for reopen and ignores stale progress with newer results', () => {
  const {table,apply} = fixture();
  const report = (judgment:string) => apply({milestone:{slot:1,step:1,judgment}});
  expect(report('完成进度：4/12')).toContain('判断没登记');
  expect(report('进度: 4/12 crops')).toContain('判断没登记');
  expect(report('进度: 12/12 crops')).toContain('这次登记');
  const step = table.list[0].plan.steps[0];
  step.evidence = {judgedAt:100,note:'实际完成4 crops'};
  expect(apply({done:1})).toContain('reopen');
  expect(table.list).toHaveLength(1);
  apply({reopen:{slot:1,step:1,reason:'旧记录不足'}});
  expect(report('实测 12/12 crops，最后一批只完成4 crops')).toContain('这次登记');
  expect(apply({done:1})).toContain('已按宿主判断结案');
});

it('accepts idempotent requests and reports rejected reopen without keying on prose', async () => {
  const call = goalTool();
  await call({add:{text:'检查是否有六格种植空间',plan:[{do:'检查六格是否足够',judgment:'以现场为准'}]}});
  expect(await call({resume:1})).toContain('当前已活跃');
  expect(await call({reopen:{slot:1,step:1,reason:'pending'}})).toMatchObject({failed:true});
  expect(await call({milestone:{slot:1,step:1,judgment:'实际完成四格'}})).toContain('这次登记');
});

function fixture(blueprint?: string) {
  const table: GoalTable = { list: [] };
  const apply = (args: Record<string, unknown>) => {
    const op = parseGoal(args);
    if ('error' in op) throw new Error(op.error);
    return applyGoal(table, op, stamp);
  };
  apply({ add: { text: 'Maintain the farm', plan, kind: 'plant', target: 'wheat',
    current: 3, total: 12, unit: 'crops', ...(blueprint ? { blueprint } : {}) } });
  const revision = { slot: 1, expectedRevision: 1, text: 'Crop count has changed; inspect maturity',
    plan, reason: 'New dated crop observations' };
  return { table, apply, revision };
}

it('lets an explicit revision correct the recorded count without certifying the project', () => {
  const { table, apply, revision } = fixture();
  const identity = { slot: table.list[0].slot, at: table.list[0].at, realTime: table.list[0].realTime };
  const receipt = JSON.parse(apply({ revise: { ...revision, progress: { current: 13 } } }));
  expect(table.list[0]).toMatchObject({ ...identity, revision: 2, kind: 'plant', target: 'wheat',
    progress: { current: 13, total: 12, unit: 'crops' } });
  expect(receipt).toMatchObject({ hostAuthored: true, goalCompleted: false,
    before: { progress: { current: 3, total: 12, unit: 'crops' } },
    after: { progress: { current: 13, total: 12, unit: 'crops' } } });
  expect(table.list[0].plan.steps[0]).toMatchObject({ state: 'pending', evidence: null });
  expect(goalLine(table.list[0])).toContain('登记进度:13/12 crops');
  expect(goalLine(table.list[0])).toContain('非实时观测');
  expect(apply({ done: 1 })).toContain('还不能结案');
  const committed = structuredClone(table);
  expect(apply({ revise: { ...revision, progress: { current: 99 } } })).toContain('未修订');
  expect(table).toEqual(committed);
});

it('preserves omitted reports, supports an explicit unknown total, and can clear the report', () => {
  const { table, apply, revision } = fixture();
  apply({ revise: revision });
  expect(table.list[0].progress).toEqual({ current: 3, total: 12, unit: 'crops' });
  apply({ revise: { ...revision, expectedRevision: 2, progress: { current: 9, total: null, unit: null } } });
  expect(table.list[0].progress).toEqual({ current: 9, total: null, unit: null });
  apply({ revise: { ...revision, expectedRevision: 3, progress: null } });
  expect(table.list[0].progress).toBeNull();
  expect(goalLine(table.list[0])).not.toContain('登记进度');
});

it.each([
  {}, { current: -1 }, { current: NaN }, { current: Infinity }, { current: '13' },
  { current: 13, total: -1 }, { current: 13, total: Infinity },
  { current: 13, unit: 7 }, { current: 13, verified: true },
])('rejects invalid reports atomically: %j', progress => {
  const { table, revision } = fixture();
  const before = structuredClone(table);
  expect(parseGoal({ revise: { ...revision, progress } })).toHaveProperty('error');
  expect(table).toEqual(before);
});

it('does not introduce a second counter for blueprint goals', () => {
  const { table, apply, revision } = fixture('farm');
  const before = structuredClone(table);
  expect(apply({ revise: { ...revision, progress: { current: 13 } } })).toContain('蓝图');
  expect(table).toEqual(before);
});

it('advertises the correction on the same public mc_goal tool', () => {
  const world = new MinecraftWorld({ cfg: structuredClone(MINECRAFT_CLIENT_DEFAULTS) });
  const tool = world.tools().find(t => t.name === 'mc_goal')!;
  const revision = (tool.parameters as any).properties.revise;
  const progressObject = revision.properties.progress.anyOf.find((branch: any) => branch.type === 'object');
  expect(progressObject.properties.current.minimum).toBe(0);
  expect(revision.properties.progress.description).toContain('非实时');
});
