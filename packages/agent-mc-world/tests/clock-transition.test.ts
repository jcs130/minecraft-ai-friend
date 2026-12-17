import { expect, it } from 'vitest';
import { dayNightTransition, isNight, timePhrase } from '../core/terrain.ts';

it('keeps the clock in the same phase as the last transition across day rollover', () => {
  expect([12999, 13000, 22999, 23000, 23999, 0].map(isNight)).toEqual([false, true, true, false, false, false]);
  expect(dayNightTransition(12999, 13000)).toContain('夜幕');
  expect(dayNightTransition(22999, 23000)).toBe('天亮了。');
  expect([22999, 23000, 23999, 0].map(timePhrase)).toEqual(['后半夜', '黎明', '黎明', '清晨']);
  expect(dayNightTransition(23999, 0)).toBeNull();
  expect(dayNightTransition(18800, 0)).toBe('天亮了。');
});
