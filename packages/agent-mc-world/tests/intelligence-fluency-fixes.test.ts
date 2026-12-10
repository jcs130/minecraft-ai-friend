import { describe, expect, it, vi } from 'vitest';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { parseSteps } from '../core/skills.ts';
import { clearBlueprintConflicts, findOverlappingBoundBlueprints } from '../core/skills-build.ts';
import { skillExcavate } from '../core/skills-dig.ts';
import { acceptBlueprint, type BlueprintConflict } from '../core/blueprint-plan.ts';
import type { SkillContext } from '../core/skill-context.ts';
import { methodHarness } from './method-harness.ts';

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

  it('treats an occluded-but-loaded empty air cell as already empty instead of falsely throwing 区块没加载', async () => {
    const r = methodHarness('1.21.1');
    try {
      // Build an opaque wall between player at (0, 64, 0) and empty air cell (0, 74, 4)
      for (let dx = -2; dx <= 2; dx++) {
        for (let dz = -2; dz <= 2; dz++) {
          r.set(dx, 68, dz + 2, 'oak_leaves');
        }
      }
      r.set(0, 74, 4, 'air');
      const ctx = { aborted: () => false, escape: { active: false }, noLight: true, clearing: true } as SkillContext;
      const res = await skillExcavate(
        r.bot as unknown as Bot,
        { skill: 'excavate', shape: 'box', fill: 'solid', anchors: [[0, 74, 4], [0, 74, 4]] },
        ctx,
      );
      expect(res).toContain('本来就是空的');
      expect(res).not.toContain('区块没加载');
    } finally {
      r.close();
    }
  });

  it('clears reachable ground conflicts before high canopy and fast-defers unreachable high canopy layers', async () => {
    const r = methodHarness('1.21.1');
    try {
      r.bot.physicsEnabled = false;
      const dug: string[] = [];
      const bot = r.bot as unknown as Bot;
      Object.assign(bot, {
        canDigBlock: (block: NonNullable<ReturnType<Bot['blockAt']>>) =>
          r.bot.entity.position.distanceTo(block.position.offset(0.5, 0.5, 0.5)) <= 4.5,
        digTime: () => 10,
        dig: vi.fn(async (block: NonNullable<ReturnType<Bot['blockAt']>>) => {
          const { x, y, z } = block.position;
          dug.push(`${x},${y},${z}`);
          r.set(x, y, z, 'air');
        }),
        equip: vi.fn(async () => {}),
      });
      // Reachable ground dirt at (2, 64, 0), plus 6 unreachable high canopy leaves at y=74 (10 blocks up)
      r.set(2, 64, 0, 'dirt');
      const conflicts: BlueprintConflict[] = [
        { pos: [2, 64, 0], local: [0, 0, 0], actual: 'dirt', expect: 'air', kind: 'should-be-air' },
      ];
      for (let i = 0; i < 6; i++) {
        const x = i * 2;
        r.set(x, 74, 0, 'oak_leaves');
        conflicts.push({ pos: [x, 74, 0], local: [x, 10, 0], actual: 'oak_leaves', expect: 'air', kind: 'should-be-air' });
      }
      const ctx = { aborted: () => false, escape: { active: false }, noLight: true } as SkillContext;
      const notes: string[] = [];
      await clearBlueprintConflicts(bot, conflicts, ctx, notes);
      // Reachable ground block MUST be cleared even though high canopy leaves were unreachable!
      expect(dug).toContain('2,64,0');
      // High-canopy fast-defer note MUST trigger after 3 failed runs instead of retrying all 6 runs endlessly.
      expect(notes.some((n) => n.includes('快速跳过剩余高层'))).toBe(true);
    } finally {
      r.close();
    }
  });
});
