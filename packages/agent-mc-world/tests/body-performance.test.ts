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

it('reports a detached hull sample for host wake checks without enabling idle presentation', () => {
  for (const name of ['boat', 'oak_boat', 'spruce_chest_boat', 'bamboo_raft']) {
    const position = { x: 2, y: 64, z: 3 };
    const sample = readBodyPerformance({ ...state, riding: true, horizontalVelocity: 0.12,
      vehicle: { id: 0, name, position } });
    position.x++;
    expect(sample).toEqual({ ...readBodyPerformance({ ...state, riding: true }),
      parkedBoatId: 0, parkedBoatPosition: { x: 2, y: 64, z: 3 } });
    expect(sample.mode).toBe('busy');
  }
});

it('never suggests mounted continuation through a safety hold, pending work, stale mount or unknown position', () => {
  const vehicle = { id: 13, name: 'oak_boat', position: { x: 2, y: 64, z: 3 } };
  for (const change of [
    { needsAttention: true }, { navigating: true }, { waiting: 1 }, { running: { id: 2, skill: 'ride' } },
    { horizontalVelocity: NaN }, { riding: false }, { vehicle: null },
    { vehicle: { ...vehicle, isValid: false } }, { vehicle: { ...vehicle, id: -1 } },
    { vehicle: { ...vehicle, name: 'horse' } }, { vehicle: { ...vehicle, name: 'minecart' } },
    { vehicle: { ...vehicle, position: { ...vehicle.position, x: Infinity } } },
  ]) {
    const sample = readBodyPerformance({ ...state, riding: true, vehicle, ...change });
    expect(sample).not.toHaveProperty('parkedBoatId');
    expect(sample).not.toHaveProperty('parkedBoatPosition');
  }
});

it('keeps a quiet player cursor busy for presentation but reports it for recovery only when safe', () => {
  const playerCursor = {item:'diamond_pickaxe', count:1, free:7};
  const quiet = {...state, playerCursor};
  expect(readBodyPerformance(quiet)).toMatchObject({mode:'busy',inventoryRecovery:playerCursor});
  for (const guard of [{running:{id:1}}, {waiting:1}, {needsAttention:true}, {navigating:true},
    {riding:true}, {horizontalVelocity:0.1}, {horizontalVelocity:NaN}]) {
    expect(readBodyPerformance({...quiet,...guard}).inventoryRecovery).toBeUndefined();
  }
});
