import { expect, it, vi } from 'vitest';
import { applyGoal, goalSnapshotLine, parseGoal, type GoalTable } from '../core/goal-board.ts';
import { createGoalCheckpoint, restoreGoalCheckpoint } from '../core/goal-checkpoint.ts';
import { recordExploration, type ExplorationObservation } from '../core/goal-exploration.ts';
import { installWorldIdentity, readWorldIdentity } from '../core/world-scope.ts';
import { methodHarness } from './method-harness.ts';

const world = 'minecraft:world_new', other = 'minecraft:overworld';
const scope = { realm: 'fixture', account: 'offline:test', agent: 'fixture' };
const plan = [{ do: 'Explore beyond camp', judgment: 'Record an interesting landmark' }];
const add = { add: { text: '探索', plan } };
const seen: ExplorationObservation = { source: 'visible-block', label: 'bell', seenAt: 200, world,
  observer: [0, 64, 0], at: [3, 64, 0] };
function call(table: GoalTable, args: Record<string, unknown>, map = world) {
  const op = parseGoal(args, table);
  if ('error' in op) throw Error(op.error);
  return applyGoal(table, op, { at: 100, realTime: '2026-01-01T00:00:00Z', day: null }, undefined, undefined, map);
}
it('records a sighting for a multi-step discovery without asserting success, or using a different world',()=>{
  const table:GoalTable={list:[]};
  call(table,{add:{text:'旅行调研',plan:[{do:'在河边找到南瓜或村庄来源',judgment:'以实际看到的作物或村庄位置核验'},
    {do:'继续出行',judgment:'离开驻地'}]}});
  const goal=table.list[0]!;
  const [observation]=recordExploration(goal,[{...seen,label:'pumpkin'}]);
  expect(observation).toMatchObject({source:'visible-block',world,step:1,label:'pumpkin'});
  expect(goalSnapshotLine(table.list,undefined,world)).toContain(observation!.id);
  expect(goalSnapshotLine(table.list,undefined,other)).not.toContain(observation!.id);
  expect(goal.plan.steps[0]!.state).not.toBe('judged');
});

function fixture() {
  const table: GoalTable = { list: [] };
  call(table, add);
  const goal = table.list[0];
  const [e] = recordExploration(goal, [seen]);
  return { table, goal, e, milestone: { slot: 1, step: 1, judgment: 'A bell was visible', evidenceId: e.id } };
}

it('keeps historical visible evidence across reload, without asserting arrival or completing a subjective step', () => {
  const { goal, milestone } = fixture();
  expect(recordExploration(goal, [{ ...seen, seenAt: 999, observer: [1, 64, 0] }])).toEqual([]);
  const table = { list: restoreGoalCheckpoint(createGoalCheckpoint(scope, [goal]), scope) };
  expect(goalSnapshotLine(table.list, undefined, world)).toContain(milestone.evidenceId);
  expect(goalSnapshotLine(table.list, undefined, other)).not.toContain('bell');
  expect(call(table, { done: 1 })).toContain('还不能结案');
  expect(call(table, { milestone }, other)).toContain('未登记');
  expect(table.list[0].plan.steps[0].state).toBe('pending');
  call(table, { milestone });
  const restored = restoreGoalCheckpoint(createGoalCheckpoint(scope, table.list), scope)[0];
  expect(restored.plan.steps[0]).toMatchObject({ state: 'judged', evidence: { observation: seen } });
  expect(call(table, {}, other)).not.toContain('bell');
  call(table, { reopen: { slot: 1, step: 1, reason: 'Recheck' } });
  expect(call(table, { milestone })).toContain('未登记');
  call(table, { milestone: { slot: 1, step: 1, judgment: 'Legacy manual assessment' } });
  expect(table.list[0].plan.steps[0].state).toBe('judged');
});

it('rejects old references after revision, corrupt observations and out-of-scope checkpoints', () => {
  const { table, goal, milestone } = fixture();
  const cp = createGoalCheckpoint(scope, [goal]);
  expect(() => restoreGoalCheckpoint(cp, { ...scope, account: 'other' })).toThrow();
  cp.goals[0].exploration![0].at[0]++;
  expect(() => restoreGoalCheckpoint(cp, scope)).toThrow();
  call(table, { revise: { slot: 1, expectedRevision: 1, text: 'Explore again', reason: 'Change route', plan } });
  expect(recordExploration(goal, [seen])[0].id).not.toBe(milestone.evidenceId);
  expect(call(table, { milestone })).toContain('未登记');
});

it('rejects stale/unknown observations and bounds both dense sightings and historical rows', () => {
  const { goal } = fixture();
  expect(recordExploration(goal, [{ ...seen, seenAt: 1, label: 'barrel' }, { ...seen, label: 'unknown' }])).toEqual([]);
  const biome = (x: number): ExplorationObservation => ({ ...seen, label: 'plains',
    source: 'native-biome', observer: [x,64,0], at: [x,64,0] });
  expect(recordExploration(goal, [biome(0), biome(-1), biome(-300), biome(1)]).map(e => e.at[0])).toEqual([0, -300]);
  for (let i = 0; i < 50; i++) recordExploration(goal, [{ ...seen, label: 'block' + i }]);
  expect(goal.exploration?.filter(e => e.source === 'visible-block')).toHaveLength(8);
  for (let i = 0; i < 50; i++) recordExploration(goal, [{ ...seen, at: seen.observer, source: 'native-biome', label: 'area' + i }]);
  expect(goal.exploration).toHaveLength(16);
});

it('samples the actual map on heartbeat, never promotes failed saves, ignores stale or previous-map frames', () => {
  const r = methodHarness('1.21.1'), w = r.world as any;
  const detach = installWorldIdentity(r.bot as never);
  try {
    r.bot._client.emit('login', { worldName: world });
    w.setGoal(add);
    expect(w.goalProbeContext(r.bot).dimension).toBe(world);
    const save = vi.spyOn(w.goalCheckpoints, 'save').mockImplementationOnce(() => { throw Error('disk full'); });
    const now = Date.now() + 1000;
    function stage(t: number) {
      w.pendingGoalSightings = { bot: r.bot, generation: w.connectionGeneration, revision: readWorldIdentity(r.bot as never).revision,
        rows: [{ ...seen, seenAt: t }] };
    }
    stage(now);
    w.collectGoalExploration(now);
    expect(w.goalTable().list[0].exploration).toBeUndefined();
    stage(now);
    w.collectGoalExploration(now + 61_000);
    expect(w.setGoal({})).not.toContain('bell');
    stage(now + 62_000);
    w.collectGoalExploration(now + 62_000);
    expect(w.setGoal({})).toContain('bell');
    const n = save.mock.calls.length;
    expect(w.setGoal({sightings:1})).toContain('bell');
    expect(save).toHaveBeenCalledTimes(n);
    stage(now + 63_000);
    w.collectGoalExploration(now + 63_000);
    expect(save).toHaveBeenCalledTimes(n);
    stage(now + 64_000);
    r.bot._client.emit('respawn', { worldName: other });
    w.collectGoalExploration(now + 64_000);
    expect(w.setGoal({sightings:1})).not.toContain('bell');
    expect(w.setGoal({})).not.toContain('bell');
  } finally { detach(); r.close(); }
});

it('uses actual visible snapshot blocks, never a hidden chest or a map guessed from dimension type', () => {
  const r = methodHarness('1.21.1'), w = r.world as any;
  const detach = installWorldIdentity(r.bot as never);
  try {
    w.setGoal(add);
    w.collectGoalExploration(Date.now());
    expect(w.goalTable().list[0].exploration).toBeUndefined();
    r.bot._client.emit('login', { worldName: world });
    // The provisional pre-login board cannot assert a task in a known map.
    expect(w.goalTable().list).toEqual([]);
    w.setGoal(add);
    expect(w.goalTable().list).toHaveLength(1);
    r.set(2, 65, 0, 'chest');
    (r.bot as any).findBlocks = () => [r.bot.entity.position.floored().offset(2, 1, 0)];
    const blocker = () => r.bot.blockAt(r.bot.entity.position.floored().offset(1, 1, 0));
    (r.bot as any).canSeeBlock = () => blocker().name === 'air';
    (r.bot.world as any).raycast = () => blocker();
    r.set(1, 65, 0, 'stone');
    expect(w.snapshot({ scanBlocks: true })?.nearbyBlocks).toEqual([]);
    w.collectGoalExploration(Date.now());
    expect(w.setGoal({})).not.toContain('chest');
    r.set(1, 65, 0, 'air');
    expect(w.snapshot({ scanBlocks: true })?.nearbyBlocks.length).toBeGreaterThan(0);
    w.collectGoalExploration(Date.now());
    expect(w.goalTable().list[0].exploration).toContainEqual(expect.objectContaining({
      source: 'visible-block', label: 'chest', world, at: [2, 65, 0], observer: [0, 64, 0],
    }));
  } finally { detach(); r.close(); }
});

it('only offers a recorded landmark for the active world and revision after a made-up reference', () => {
  const { table, goal, milestone } = fixture();
  const wrong = { milestone: { ...milestone, evidenceId: '0000000000000000' } };
  const before = JSON.stringify(table);
  const local = call(table, wrong);
  expect(local).toContain('判断未登记');
  expect(local).toContain(milestone.evidenceId);
  expect(local).toContain('bell');
  const away = call(table, wrong, other);
  expect(away).toContain('不要猜 evidenceId');
  expect(away).not.toContain(milestone.evidenceId);
  expect(away).not.toContain('bell');
  expect(JSON.stringify(table)).toBe(before);
  goal.revision = (goal.revision ?? 1) + 1;
  expect(call(table, wrong)).not.toContain(milestone.evidenceId);
});

it('reads back an exact accepted observation after advancing, but never reuses its authority', () => {
  const { table, goal, milestone } = fixture();
  expect(call(table, { milestone })).toContain('这次登记');
  const restored = { list: restoreGoalCheckpoint(createGoalCheckpoint(scope, [goal]), scope) };
  const before = structuredClone(restored);
  const op = parseGoal({ milestone }, restored);
  if ('error' in op) throw Error(op.error);
  const accepted = vi.fn();
  const read = applyGoal(restored, op, {at:600, day:null, realTime:'replay'}, undefined, undefined, world, undefined, undefined, undefined, accepted);
  expect(read).toContain('保留原证据');
  expect(accepted).not.toHaveBeenCalled();
  expect(restored).toStrictEqual(before);
  expect(call(restored, { milestone }, other)).toContain('未登记');
  expect(call(restored, { milestone:{...milestone, judgment:'A second bell'} })).toContain('未登记');
  expect(call(restored, { milestone:{...milestone, evidenceId:'1111111111111111'} })).toContain('未登记');
  expect(restored).toStrictEqual(before);
  for (const patch of [{revision:4},{realTime:'another goal'},{at:50}]) {
    const changed = structuredClone(restored);
    Object.assign(changed.list[0],patch);
    expect(call(changed, { milestone })).toContain('未登记');
  }
  call(restored, {reopen:{slot:1,step:1,reason:'Check again'}});
  expect(call(restored, { milestone })).toContain('未登记');
});

it('budgets the board but preserves exact on-demand sightings in the current world and step',()=>{
  const {table,goal,e}=fixture();
  for(let i=1;i<8;i++) recordExploration(goal,[{...seen,label:'landmark_'+i,at:[i*12,64,0],seenAt:200+i}]);
  expect(goal.exploration).toHaveLength(8);
  const saved=JSON.stringify(table);
  const listing=call(table,{}),detail=call(table,{sightings:1});
  expect(listing).toContain('mc_goal {"sightings":1}');
  expect(listing).not.toContain(e.id);
  expect(listing).toContain('landmark_7');
  expect(listing.length).toBeLessThan(detail.length/2);
  for(const row of goal.exploration!) expect(detail).toContain(row.id);
  expect(detail).toContain('从 (0,64,0)');
  expect(detail).toContain(world);
  expect(call(table,{sightings:1},other)).not.toContain('bell');
  expect(call(table,{sightings:2})).not.toContain(e.id);
  for(const op of [{sightings:0},{sightings:'1'},{sightings:null},{sightings:6},{sightings:1,done:1}])
    expect(parseGoal(op,table)).toHaveProperty('error');
  expect(JSON.stringify(table)).toBe(saved);
});
