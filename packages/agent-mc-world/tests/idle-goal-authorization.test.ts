import { expect, it } from 'vitest';
import { actionStateText, type ActionReadiness } from '../core/action-feedback.ts';
import { describeIdleWork } from '../src/client/idle-work.ts';

const idle = { observedAt: 1000, running: null, waiting: [], hold: null };
const full: ActionReadiness = {
  at: 1000, gates: [], goalBoardFull: true,
  inactiveMixGoals: { paused: [4], blocked: [1, 2, 3, 5] },
};
const unsupported = /遵守等候约定|遵守停手|保留约定|原地等候|自动恢复/;

it('distinguishes a full board of inactive goals from an instruction to wait', () => {
  for (const prefix of ['mc', 'mymc']) {
    const msg = actionStateText(idle, full, 1100, prefix)!;
    expect(msg).toContain('#4 暂停、#1/#2/#3/#5 受阻');
    expect(msg).toContain('获准自主且无停等约定，用 ' + prefix + '_do 做独立小事');
    expect(msg).toContain('目标已满');
    expect(msg).toContain('勿 add');
    expect(msg).not.toMatch(unsupported);
    expect(msg).not.toMatch(/resume|drop|done|end_turn/);
  }
});

it('drops optional advice rather than the condition under terse budgets', () => {
  for (const change of [
    {inactiveMixGoals: full.inactiveMixGoals},
    {blockedGoalsOnly: [1, 2, 3, 4, 5]},
    {pausedGoalsOnly: true as const},
  ]) for (const gate of [[], [{tool:'voice',busy:true as const}], [{tool:'server_query',until:2800}]]){
    const text = actionStateText(idle, {at:1000, gates:gate, goalBoardFull:true, ...change}, 1100)!;
    expect(text).not.toMatch(unsupported);
    expect(text.length).toBeLessThanOrEqual(148);
    expect(text.match(/[A-Za-z]{1,5}|[^A-Za-z ]/gu)?.length).toBeLessThanOrEqual(68);
    expect(text.split('\n').length).toBeLessThanOrEqual(3);
    if (text.includes('mc_do ')) expect(text).toContain('获准自主且无停等约定');
  }
});

it('never suggests movement across occupancy, danger, a closed action gate, or stale samples', () => {
  for (const patch of [
    {windowId:7}, {engaging:'zombie'}, {commandBusy:true as const}, {escaping:true as const},
    {gates:[{tool:'do',busy:true as const}]}, {gates:[{tool:'mc_do',until:1200}]},
    {gates:[{tool:'mymc_do',occupied:true as const}]}, {at:999},
    {submerged:{oxygen:14,rescue:'enabled' as const}},
  ]) {
    const text = actionStateText(idle, {...full, ...patch}, 1100, 'mymc')??'';
    expect(text).not.toMatch(/_do 做|独立小事|遵守等候约定/);
  }
  expect(actionStateText({...idle,hold:'manual'},full,1100)).not.toContain('独立小事');
  expect(actionStateText(idle,full,1100,'mc',undefined,{observationPaused:true})).not.toContain('独立小事');
  expect(actionStateText(idle,full,11000)).toBeNull();
});

it('keeps blocked build and recheck cues conditional without promising a wait or resuming a project', () => {
  const note = describeIdleWork({sampledAtMs:1000, blockedBuild:{
    slot:2, revision:4, text:'shed', blueprintKey:'shed', missingItem:'oak_log', missingCount:2, suggestedTo:'birch_log',
  }}).join('\n');
  expect(note).toContain('确认阻碍解除后才用 mc_goal');
  const recheck = describeIdleWork({sampledAtMs:1000, recheck:{slot:2, revision:5}}).join('\n');
  for (const text of [note, recheck]) {
    expect(text).not.toMatch(unsupported);
    expect(text).toContain('无停等约定');
    expect(text).toContain('自主');
  }
});
