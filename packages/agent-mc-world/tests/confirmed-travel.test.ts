import {it,expect} from 'vitest';
import {ConfirmedTravelCycle} from '../src/extension.ts';
it('uses confirmed alternating endpoints only and never extends a denied retry',()=>{
  const s=new ConfirmedTravelCycle();
  s.arrived('w','a',0); s.arrived('w','b',15_000);
  expect(s.retryAfterMs('w','a',19_000)).toBe(0);
  s.arrived('w','a',21_000); s.arrived('w','a',25_000);
  expect(s.retryAfterMs('w','b',27_000)).toBe(39_000);
  expect(s.retryAfterMs('w','b',47_000)).toBe(19_000);
  expect(s.retryAfterMs('w','c',47_000)).toBe(0);
  expect(s.retryAfterMs('w2','b',47_000)).toBe(0);
  expect(s.retryAfterMs('w','b',66_000)).toBe(0);
  s.arrived('w2','c',48_000);
  expect(s.retryAfterMs('w','b',50_000)).toBe(0);
});
it('ignores reversed time, slow trips and resets on fresh evidence',()=>{
  const s=new ConfirmedTravelCycle();
  s.arrived('w','a',0);s.arrived('w','b',61_000);s.arrived('w','a',80_000);
  expect(s.retryAfterMs('w','b',79_000)).toBe(0);
  expect(s.retryAfterMs('w','b',91_000)).toBe(0);
  s.clear();
  expect(s.retryAfterMs('w','b',82_000)).toBe(0);
});
