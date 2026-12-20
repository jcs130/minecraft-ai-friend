import { describe, expect, it } from 'vitest';
import { parseSteps } from '../core/skills.ts';
import { equipDestOf } from '../core/tools.ts';

describe('personal equip through the shared step field pool', () => {
  it.each([
    ['iron_chestplate', 'torso'], ['iron_leggings', 'legs'], ['iron_boots', 'feet'],
    ['iron_helmet', 'head'], ['shield', 'off-hand'], ['iron_sword', 'hand'],
  ])('keeps %s for automatic slot selection', (item, destination) => {
    const raw = Object.freeze({ skill: 'equip', equip: item });
    const parsed = parseSteps([raw]);
    expect(parsed).toEqual({
      steps: [{ skill: 'equip', item }],
      notes: [{ step: 1, field: 'equip', given: item, kind: 'rewritten', as: `item:"${item}"` }],
    });
    if ('error' in parsed || parsed.steps[0].skill !== 'equip') throw Error('unexpected result');
    expect(equipDestOf(parsed.steps[0].item!)).toBe(destination);
  });

  it('preserves an explicit hand, matching item, pick and dependency, including JSON input', () => {
    const first = { skill: 'equip', item: 'iron_sword' };
    const second = { skill: 'equip', item: 'iron_helmet', pick: '保护', hand: 'main', needs: [1] };
    const parsed = parseSteps(JSON.stringify([first, { ...second, equip: ' iron_helmet ' }]));
    expect(parsed).toMatchObject({ steps: [first, second] });
  });

  it.each([
    { item: 'shield', equip: 'iron_chestplate' }, { item: 'air', equip: 'iron_boots' },
    { item: 'iron_boots', equip: 'air' }, { equip: 'saddle', target: 'horse' },
    { equip: 'saddle', entityId: 3 }, { equip: false }, { equip: null }, { equip: '  ' },
    { equip: 'iron_chestplate', slot: 5 }, { equip: 'iron_boots', hand: 'feet' },
  ])('rejects the entire batch for an ambiguous or invalid equip %j', fields => {
    const parsed = parseSteps([{ skill: 'equip', item: 'shield' }, { skill: 'equip', ...fields }]);
    expect(parsed).toMatchObject({ error: expect.stringContaining('第 2 步') });
    expect(parsed).not.toHaveProperty('steps');
  });

  it('retains bare and explicit empty hands, nullable padding and ride.equip', () => {
    const bare = { skill: 'equip' };
    const off = { skill: 'equip', hand: 'off' };
    const personal = { skill: 'equip', item: 'diamond_helmet' };
    const mount = { skill: 'ride', target: 'horse', equip: 'saddle' };
    const parsed = parseSteps([bare, off, { ...bare, item: 'minecraft:air' },
      { ...off, item: 'air' }, { ...personal, equip: null }, mount]);
    expect(parsed).toMatchObject({ steps: [bare, off, bare, off, personal, mount] });
  });
});
