import { describe, expect, it } from 'vitest';
import { plankSourceHint } from '../core/precheck.ts';

describe('plankSourceHint', () => {
  it('is silent when the bag has no logs', () => {
    expect(plankSourceHint([{ name: 'cobblestone', count: 8 }, { name: 'dirt', count: 4 }])).toBe('');
  });

  it('points at logs already in the bag so the agent crafts matching planks first', () => {
    const hint = plankSourceHint([
      { name: 'spruce_log', count: 30 },
      { name: 'oak_log', count: 8 },
      { name: 'cobblestone', count: 95 },
    ], (n) => n === 'spruce_log' ? '云杉原木' : n === 'oak_log' ? '橡木原木' : n);
    expect(hint).toContain('云杉原木×30');
    expect(hint).toContain('橡木原木×8');
    expect(hint).toContain('可先 craft 成对应木板');
  });
});

it('matches only the species accepted by the missing recipe input', () => {
  const bag = [{name:'jungle_log',count:1},{name:'stripped_dark_oak_log',count:2},{name:'warped_stem',count:1}];
  const hint = (name:string) => plankSourceHint(bag, x=>x, new Set([name]));
  expect(hint('oak_planks')).toBe('');
  expect(hint('dark_oak_planks')).toContain('stripped_dark_oak_log×2');
  expect(hint('jungle_planks')).not.toContain('warped');
  expect(hint('warped_planks')).toContain('warped_stem');
});
