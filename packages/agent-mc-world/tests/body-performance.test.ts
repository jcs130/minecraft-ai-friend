import { expect, it } from 'vitest';
import { readBodyPerformance } from '../core/body-performance.ts';

const state = { now: 1000, scope: [1, 'world-a', 'overworld'], horizontalVelocity: 0,
  navigating: false, riding: false, needsAttention: false, waiting: 0 };

it('classifies purposeful travel from live body movement and the running step', () => {
  const riding = { ...state, horizontalVelocity: 0.2, riding: true, running: { id: 7, skill: 'ride' } };
  expect(readBodyPerformance(riding).mode).toBe('travel');
  expect(readBodyPerformance({ ...riding, horizontalVelocity: 0 }).mode).toBe('busy');
  expect(readBodyPerformance({ ...riding, running: { id: 7, skill: 'build' } }).mode).toBe('busy');
});

it('permits idle presentation only with a known quiet body and no queued work', () => {
  expect(readBodyPerformance(state).mode).toBe('idle');
  expect(readBodyPerformance({ ...state, waiting: 1 }).mode).toBe('busy');
  expect(readBodyPerformance({ ...state, needsAttention: true }).mode).toBe('busy');
  expect(readBodyPerformance({ ...state, horizontalVelocity: NaN }).mode).toBe('busy');
});

it('keeps activity stable across refreshes and isolates native world changes', () => {
  const first = readBodyPerformance(state);
  const later = readBodyPerformance({ ...state, now: 6000 });
  expect(later).toEqual({ ...first, observedAt: 6000 });
  const afterMove = readBodyPerformance({ ...state, scope: [1, 'world-b', 'overworld'] });
  expect(afterMove.scopeId).not.toBe(first.scopeId);
  expect(afterMove.activityId).not.toBe(first.activityId);
});
