import { expect, it } from 'vitest';
import type { MinecraftGoal } from '../core/goal-board.ts';
import { projectReading } from '../core/project-reading.ts';
import { constructionChoice } from '../src/client/idle-work.ts';
import { IdleReadinessWakePolicy } from '../src/client/idle-readiness-wake.ts';

const goal = {slot: 1, revision: 7, blueprint: 'shed', status: 'blocked'} as MinecraftGoal;
const site = {anchor: [10, 230, -8], startedAt: 1, matchedCells: 3, totalCells: 10};
const pending = new Set(['shed']);
const read = (x: number, z: number) => projectReading(goal, site, [], pending, null, {x, z})!;

it('shows the horizontal bearing to the site and keeps both return choices conditional', () => {
  const project = read(-710, 952);
  expect(project.summary).toMatch(/3\/10.*东北方.*1200格.*余量待复测/);
  const work = {sampledAtMs: 1, obstacle: {slot: 1, revision: 7, reason: 'access'}, project};
  expect(constructionChoice(work)).toMatch(/无停手或等候约定.*本世界已验证.*安全外沿.*别在远处试摆/);
  expect(constructionChoice(work, true)).toMatch(/东北方.*1200格.*按地形分段.*安全外沿.*剩余距离.*避免绕圈/);
  expect(constructionChoice({...work, meal: {food: 3, candidates: 1, paused: 0}})).toBeUndefined();
});

it('treats negative Z as north, including slight lateral offsets', () => {
  expect(read(9.5, 1192).summary).toContain('北方，水平相距约1200格');
  expect(read(210, -208).summary).toContain('西南方，水平相距约283格');
  expect(read(74, -8).summary).toContain('西方，水平相距约64格');
});

it('preserves local or missing observations, known bills, paused goals and explicit waits', () => {
  const local = projectReading(goal, site, [], pending, null);
  expect(read(10, -8)).toEqual(local);
  expect(read(73.9, -8)).toEqual(local);
  expect(read(NaN, 1000)).toEqual(local);
  expect(read(1000, Infinity)).toEqual(local);
  const far = {x: 0, z: -1000};
  expect(projectReading(goal, site, [], new Set(), null, far)).toEqual(projectReading(goal, site, [], new Set(), null));
  expect(projectReading({...goal, status: 'paused'}, site, [], pending, null, far)).toBeUndefined();
  const wake = new IdleReadinessWakePolicy({initialIdleMs: 10});
  wake.sample({nowMs: 0, ready: true, busy: false});
  expect(wake.sample({nowMs: 30, ready: true, busy: false, waitingUntilMs: 40})).toBeNull();
});
