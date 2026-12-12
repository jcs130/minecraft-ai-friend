import { describe, expect, it } from 'vitest';
import type { NormalizedBlueprint } from '../core/blueprint.ts';
import { compileBlueprint, diffBlueprint } from '../core/blueprint-plan.ts';
import { blueprintCheckText, type CheckSite, type CheckWorld } from '../core/check.ts';

for (const door of [true, false]) describe(door ? 'door acceptance' : 'bed acceptance', () => {
  const main = door ? 'minecraft:oak_door[facing=south,half=lower,hinge=left,open=false,powered=false]' : 'minecraft:red_bed[facing=east,part=foot]';
  const other = main.replace('lower', 'upper').replace('foot', 'head');
  const blueprint: NormalizedBlueprint = {
    site_mode: 'new',
    size_xyz: door ? [1, 2, 1] : [2, 1, 1],
    layers: door ? [[[main]], [[other]]] : [[[main, other]]],
  };
  const plan = compileBlueprint(blueprint);
  const site: CheckSite = { key: 'test', name: null, blueprint, plan, anchor: [0, 0, 0] };
  function inspect(secondary: string | null, primary = main) {
    const read = (x: number, y: number) => x || y ? secondary : primary;
    const world: CheckWorld = {
      cell(x, y) { const state = read(x, y); return state === null ? null : { state, solid: false }; },
      site: () => site, inventory: () => new Map(), mark: () => null,
    };
    return { diff: diffBlueprint(blueprint, plan, [0, 0, 0], read), ...blueprintCheckText(site, 'test', world) };
  }
  it('counts a paired block exactly once and rejects missing or swapped companion cells', () => {
    expect(inspect(other)).toMatchObject({ verdict: 'ok', diff: { matched: 1, total: 1, missing: 0, remaining: [] } });
    const broken = inspect('minecraft:air');
    expect(broken).toMatchObject({ verdict: 'bad', diff: { matched: 0, missing: 1, total: 1 } });
    expect(broken.text).toContain(door ? '(0, 1, 0)' : '(1, 0, 0)');
    expect(broken.diff.remaining).toHaveLength(1);
    expect(broken.diff.placements[0]).toEqual([]);
    expect(inspect('minecraft:air', 'minecraft:air').diff.missing).toBe(1);
    expect(inspect(main)).toMatchObject({ verdict: 'bad', diff: { matched: 0, missing: 1 } });
  });
  it('distinguishes unobserved space from an observed hole', () => {
    expect(inspect(null)).toMatchObject({ verdict: 'unknown', diff: { matched: 0, missing: 0, unknown: 1 } });
  });
});
