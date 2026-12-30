import { afterEach, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import type { Bot } from 'mineflayer';
import { restoreGoalCheckpoint } from '../core/goal-checkpoint.ts';
import { beginBoatLeg, boatRequirement, lastBoatReturn, observeBoatReturn, supersedeBoatReturn } from '../core/goal-boat-return.ts';
import { installWorldIdentity } from '../core/world-scope.ts';

import { expect, it } from 'vitest';
import { applyGoal, parseGoal, type GoalTable, type GoalOp } from '../core/goal-board.ts';
import { goalPlanSummary, type GoalProbeContext } from '../core/goal-plan.ts';

const step = { do: '放船、乘船航行后回收', judgment: '实测乘船行进并回收成功' };
const shore = '乘船行进 31 格，靠岸下船，船停泊在原地未回收。';
const world = 'minecraft:overworld';

function action(table: GoalTable, op: GoalOp, at = 200, ctx?: GoalProbeContext, dimension = world) {
  return applyGoal(table, op, {at, day: 3, realTime: new Date(at).toISOString()}, undefined, undefined, dimension, undefined, undefined, ctx);
}
function board(last = step) {
  const table: GoalTable = {list: []};
  const op = parseGoal({add: {text: '乘船打通安全水路', plan: [
    {do: '到达水边', judgment: '到达河岸'}, last,
  ]}}, table, world);
  if ('error' in op) throw Error(op.error);
  action(table, op, 100);
  action(table, {kind: 'milestone', slot: 1, step: 1, judgment: '已到河流北岸，双脚落在沙地'}, 110);
  expect(goalPlanSummary(table.list[0]!.plan).completed).toBe(1);
  return table;
}
const judge = (judgment: string): GoalOp => ({kind: 'milestone', slot: 1, step: 2, judgment});
const done: GoalOp = {kind: 'done', slot: 1};

it('does not close a required recovery with an explicit parked-boat report', () => {
  const t = board();
  expect(action(t, judge(shore))).toContain('没登记');
  expect(action(t, done)).toContain('1/2');
  expect(t.list).toHaveLength(1);
});

it('cannot replace a receipt with a positive claim or disappearance alone', () => {
  for (const note of ['船已回收，背包里有船', '原船实体已经消失，随身普通船净变化 +0']) {
    const t = board();
    expect(action(t, judge(note))).toContain('没登记');
    expect(goalPlanSummary(t.list[0]!.plan).completed).toBe(1);
  }
});

afterEach(() => vi.useRealTimers());
function body() {
  vi.useFakeTimers();
  vi.setSystemTime(120);
  const hull = {id: 9, uuid: 'vessel-1', name: 'boat'};
  const client = new EventEmitter();
  const bot = Object.assign(new EventEmitter(), {_client:client, entity:{}, game:{dimension:'overworld'}}) as unknown as Bot;
  installWorldIdentity(bot);
  client.emit('login', {worldName:world});
  const ctx = { dimension:world, boatReturn:()=>lastBoatReturn(bot) } as GoalProbeContext;
  return {bot, client, hull, ctx};
}

const positive = '同一艘船航行到南岸后，随身木船 0→1。';
const scope = {realm:'test-realm', agent:'agent', account:'traveller'};
function restore(t:GoalTable) {
  return {list:restoreGoalCheckpoint(structuredClone({schema:'agent-mc-goals/v1',scope,savedAt:210,goals:t.list}),scope)};
}

it('requires movement and a later +1 bag delta for the same hull, then preserves exactly that evidence', () => {
  const t=board();
  const {bot,hull,ctx}=body();
  beginBoatLeg(bot,hull)(31,hull);
  expect(action(t,judge(positive),135,ctx)).toContain('没登记');
  vi.setSystemTime(140);
  observeBoatReturn(bot,hull,0,1);
  expect(action(t,judge(positive),160,ctx)).toContain('这次登记');
  expect(goalPlanSummary(t.list[0]!.plan).completed).toBe(2);
  const saved=restore(t);
  expect(goalPlanSummary(saved.list[0]!.plan).completed).toBe(2);
  expect(action(saved,done,300,ctx,'minecraft:elsewhere')).toContain('不属于当前世界');
  expect(action(saved,done,310,ctx)).toContain('结案');
  expect(saved.list).toHaveLength(0);
});

it.each(['no-delta','ambiguous','different-hull','different-player','other-level','changed-back','zero-leg','no-leg','late','stale','unmounted'] as const)(
  'rejects %s even with plausible self-report', (variant) => {
    const t=board();
    const {bot,hull,ctx,client}=body();
    if(variant==='stale') vi.setSystemTime(99);
    if(variant!=='no-leg') beginBoatLeg(bot,hull)(variant==='zero-leg'?0:31,variant==='unmounted'?null:hull);
    if(variant==='different-player') Object.assign(bot,{entity:{}});
    vi.setSystemTime(variant==='late'?215:145);
    observeBoatReturn(bot,variant==='different-hull'?{...hull}:hull,1,variant==='ambiguous'?3:variant==='no-delta'?1:2);
    if(variant==='other-level'||variant==='changed-back') client.emit('respawn',{worldName:'minecraft:other'});
    if(variant==='changed-back') client.emit('respawn',{worldName:world});
    expect(action(t,judge(positive),200,ctx)).toContain('没登记');
    expect(goalPlanSummary(t.list[0]!.plan).completed).toBe(1);
  });

it('quarantines legacy unsupported judgments on reload without rewriting their text', () => {
  const t=board(), s=t.list[0]!.plan.steps[1]!;
  Object.assign(s,{state:'judged',completedAt:180,evidence:{note:shore,judgedAt:180}});
  const saved=restore(t);
  expect(saved.list[0]!.plan.steps[1]!.evidence).toMatchObject({note:shore});
  expect(goalPlanSummary(saved.list[0]!.plan).completed).toBe(1);
  expect(action(saved,done,300)).toContain('还不能结案');
});

it.each(['只需停泊留船', '查看是否能回收船', '乘船到岸后无需回收', '检查船上物资', '搭船后回收脚手架', 'check whether to recover the boat'])(
  'does not convert %s into a request for a boat pickup', (text) => {
    const last={do:text,judgment:'已核对停泊情况'};
    expect(boatRequirement(last)).toBeUndefined();
    const t=board(last);
    expect(action(t,judge(shore))).toContain('这次登记');
  });
it('allows one simple pickup without requiring an unrelated trip', () => {
  const t=board({do:'回收空船',judgment:'原船已入包'});
  const {bot,hull,ctx}=body();
  observeBoatReturn(bot,hull,0,1);
  expect(action(t,judge('已收到一艘木船'),150,ctx)).toContain('这次登记');
  expect(boatRequirement({do:'Sail and retrieve the boat',judgment:null})).toBe('voyage');
});

it('will not use a prior success to credit a later launch or a parked hull', () => {
  const {bot,hull,ctx}=body();
  beginBoatLeg(bot,hull)(18,hull);
  supersedeBoatReturn(bot,hull);
  observeBoatReturn(bot,hull,0,1);
  expect(lastBoatReturn(bot)?.sailedAt).toBe(120);
  expect(action(board(),judge(shore),160,ctx)).toContain('没登记');
  supersedeBoatReturn(bot);
  expect(lastBoatReturn(bot)).toBeUndefined();
  expect(action(board(),judge(positive),180,ctx)).toContain('没登记');
});

it('will not count one pickup twice within a plan', () => {
  const {bot,hull,ctx}=body();
  const t=board();
  t.list[0]!.plan.steps.push(structuredClone(t.list[0]!.plan.steps[1]!));
  beginBoatLeg(bot,hull)(16,hull);
  observeBoatReturn(bot,hull,0,1);
  expect(action(t,judge(positive),140,ctx)).toContain('这次登记');
  expect(action(t,{kind:'milestone',slot:1,step:3,judgment:positive},150,ctx)).toContain('没登记');
  expect(goalPlanSummary(t.list[0]!.plan).completed).toBe(2);
});
