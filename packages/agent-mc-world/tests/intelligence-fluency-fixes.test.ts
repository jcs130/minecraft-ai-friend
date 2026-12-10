import { describe, expect, it } from 'vitest';
import { parseSteps } from '../core/skills.ts';
import { findOverlappingBoundBlueprints } from '../core/skills-build.ts';
import { acceptBlueprint } from '../core/blueprint-plan.ts';

describe('Intelligence & fluency fixes', () => {
  it('allows bulk multi-stack take count up to 1728 while rejecting out-of-range values', () => {
    const ok512 = parseSteps([{ skill: 'take', item: 'cobblestone', count: 512 }]);
    expect('steps' in ok512).toBe(true);
    if ('steps' in ok512) {
      expect(ok512.steps[0]).toMatchObject({ skill: 'take', item: 'cobblestone', count: 512 });
    }
    const okMax = parseSteps([{ skill: 'take', item: 'oak_planks', count: 1728 }]);
    expect('steps' in okMax).toBe(true);
    const overMax = parseSteps([{ skill: 'take', item: 'cobblestone', count: 1729 }]);
    expect('error' in overMax).toBe(true);
    if ('error' in overMax) expect(overMax.error).toContain('1-1728');
    const zero = parseSteps([{ skill: 'take', item: 'cobblestone', count: 0 }]);
    expect('error' in zero).toBe(true);
  });

  it('detects overlapping bound blueprints with exact bounding boxes and ignores non-overlapping or self', () => {
    const makeDesign = (size: [number, number, number]) => {
      const layer = Array.from({ length: size[2] }, () => Array.from({ length: size[0] }, () => 0));
      const layers = Array.from({ length: size[1] }, () => layer);
      const accepted = acceptBlueprint({
        site_mode: 'new',
        axis_order: 'YZX',
        size_xyz: size,
        palette: ['minecraft:cobblestone'],
        layers,
      });
      if (!accepted.blueprint || !accepted.plan) throw new Error(accepted.errors?.join(';') ?? 'invalid blueprint');
      return { bp: accepted.blueprint, plan: accepted.plan };
    };
    const castle = makeDesign([15, 9, 15]);
    const cabin = makeDesign([7, 6, 7]);

    const desk = {
      keys: () => ['castle-v1', 'chips-house-simple', 'castle-keep-v1'],
      get: (k: string) => {
        if (k === 'castle-v1') return { key: 'castle-v1', name: '白菊石堡', blueprint: castle.bp, plan: castle.plan, anchor: [-690, 63, 422] as [number, number, number], cursor: 0 };
        if (k === 'chips-house-simple') return { key: 'chips-house-simple', name: '木屋', blueprint: cabin.bp, plan: cabin.plan, anchor: [-678, 68, 434] as [number, number, number], cursor: 0 };
        return null;
      },
    };

    const hits = findOverlappingBoundBlueprints(desk, 'castle-keep-v1', [-687, 69, 436], [12, 10, 12]);
    expect(hits.map((h) => h.key)).toEqual(['chips-house-simple', 'castle-v1']);
    expect(hits[0]!.min).toEqual([-678, 68, 434]);
    expect(hits[0]!.max).toEqual([-672, 73, 440]);

    // Clean non-overlapping site east of both blueprints
    const clear = findOverlappingBoundBlueprints(desk, 'castle-keep-v1', [-670, 69, 436], [12, 10, 12]);
    expect(clear).toEqual([]);

    // Ignores self
    const selfOnly = findOverlappingBoundBlueprints(desk, 'castle-v1', [-690, 63, 422], [15, 9, 15]);
    expect(selfOnly.map((h) => h.key)).toEqual(['chips-house-simple']);
  });
});
