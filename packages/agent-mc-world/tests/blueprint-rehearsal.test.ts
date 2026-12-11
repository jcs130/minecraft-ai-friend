import { describe, expect, it } from 'vitest';
import { acceptBlueprint } from '../core/blueprint-plan.ts';
import { rehearseBlueprintBuild, type RehearsalWorldReader } from '../core/blueprint-rehearsal.ts';
import { parseBlueprintArgs } from '../core/blueprint-submission.ts';

function flatWorld(groundY: number, overrides: Record<string, string> = {}): RehearsalWorldReader {
  return {
    blockAt(x, y, z) {
      const k = `${x},${y},${z}`;
      if (k in overrides) return overrides[k];
      return y <= groundY ? 'minecraft:grass_block' : 'minecraft:air';
    },
  };
}

describe('Phase 1: SimWorld virtual space build rehearsal & 4-phase choreography', () => {
  it('clears overhanging structure_void dirt mounds top-down before laying floor (castle-keep-v5 repro)', () => {
    const acc = acceptBlueprint({
      site_mode: 'new',
      size_xyz: [5, 4, 5],
      palette: ['minecraft:cobblestone', 'minecraft:structure_void', 'minecraft:air'],
      layers: [
        // y=0 solid floor
        Array.from({ length: 5 }, () => Array(5).fill(0)),
        // y=1 perimeter walls with doorway at z=4,x=2 and interior structure_void!
        [
          [0, 0, 0, 0, 0],
          [0, 1, 1, 1, 0],
          [0, 1, 1, 1, 0],
          [0, 1, 1, 1, 0],
          [0, 0, 1, 0, 0],
        ],
        [
          [0, 0, 0, 0, 0],
          [0, 1, 1, 1, 0],
          [0, 1, 1, 1, 0],
          [0, 1, 1, 1, 0],
          [0, 0, 1, 0, 0],
        ],
        // y=3 walls ring
        [
          [0, 0, 0, 0, 0],
          [0, 2, 2, 2, 0],
          [0, 2, 2, 2, 0],
          [0, 2, 2, 2, 0],
          [0, 0, 0, 0, 0],
        ],
      ],
    });
    expect(acc.ok).toBe(true);
    if (!acc.ok) return;

    // Seed a dirt mound at y=74..75 inside the structure_void interior!
    const reader = flatWorld(72, {
      '12,74,12': 'minecraft:dirt',
      '12,75,12': 'minecraft:dirt',
      '11,74,12': 'minecraft:dirt',
    });
    const res = rehearseBlueprintBuild(acc.blueprint, [10, 73, 10], reader, { key: 'castle-repro', name: '城堡测试' });
    expect(res.ok).toBe(true);
    expect(res.metrics.voidMoundCount).toBe(3);
    expect(res.metrics.clearCount).toBeGreaterThanOrEqual(3);
    // Strict top-down clear order: y=75 must clear before y=74
    const y75Idx = res.orderedClearCells.findIndex(([, y]) => y === 75);
    const y74Idx = res.orderedClearCells.findIndex(([, y]) => y === 74);
    expect(y75Idx).toBeGreaterThanOrEqual(0);
    expect(y74Idx).toBeGreaterThan(y75Idx);
    expect(res.metrics.builtCount).toBe(res.metrics.buildTargetCount);
    expect(res.metrics.leftoverScaffolds).toBe(0);
    expect(res.visualPayload.schema).toBe('mc-rehearsal/v1');
    expect(res.visualPayload.clearVoxels.length).toBe(res.metrics.clearCount * 3);
    expect(res.visualPayload.timeline.length).toBeGreaterThan(20);
  });

  it('synthesizes external stepped access scaffold for a tall 8-block tower and dismantles 100% top-down', () => {
    const layers = [];
    for (let y = 0; y < 8; y++) {
      if (y === 0) {
        layers.push(Array.from({ length: 4 }, () => Array(4).fill(0)));
      } else {
        layers.push([
          [0, 0, 0, 0],
          [0, 1, 1, 0],
          [0, 1, 1, 0],
          [0, y <= 2 ? 1 : 0, 0, 0],
        ]);
      }
    }
    const acc = acceptBlueprint({
      site_mode: 'new',
      size_xyz: [4, 8, 4],
      palette: ['minecraft:stone_bricks', 'minecraft:air'],
      layers,
    });
    expect(acc.ok).toBe(true);
    if (!acc.ok) return;

    const res = rehearseBlueprintBuild(acc.blueprint, [0, 64, 0], flatWorld(63), { key: 'tall-tower', name: '哨塔' });
    expect(res.ok).toBe(true);
    expect(res.metrics.builtCount).toBe(res.metrics.buildTargetCount);
    expect(res.metrics.totalScaffoldsPlaced).toBeGreaterThan(0);
    expect(res.metrics.tornDownScaffolds).toBe(res.metrics.totalScaffoldsPlaced);
    expect(res.metrics.leftoverScaffolds).toBe(0);
    expect(res.plannedScaffoldCells.length).toBe(res.metrics.totalScaffoldsPlaced);
    // Every planned scaffold cell must be OUTSIDE the tower footprint
    for (const [x, , z] of res.plannedScaffoldCells) {
      const outside = x < 0 || x > 3 || z < 0 || z > 3;
      expect(outside).toBe(true);
    }
  });

  it('fails fast with exact blocker coords when overlapping a protected structure or liquid', () => {
    const acc = acceptBlueprint({
      site_mode: 'new',
      size_xyz: [3, 2, 3],
      palette: ['minecraft:cobblestone', 'minecraft:air'],
      layers: [
        [[0, 0, 0], [0, 0, 0], [0, 0, 0]],
        [[0, 0, 0], [0, 1, 0], [0, 0, 0]],
      ],
    });
    expect(acc.ok).toBe(true);
    if (!acc.ok) return;

    const reader: RehearsalWorldReader = {
      ...flatWorld(63, { '11,64,11': 'minecraft:chest', '12,64,11': 'minecraft:water' }),
    };
    const res = rehearseBlueprintBuild(acc.blueprint, [10, 64, 10], reader, { key: 'blocked-test' });
    expect(res.ok).toBe(false);
    expect(res.issues.some((i) => i.kind === 'protected_overlap' && i.pos[0] === 11)).toBe(true);
    expect(res.issues.some((i) => i.kind === 'liquid_conflict' && i.pos[0] === 12)).toBe(true);
    expect(res.visualPayload.issueVoxels.length).toBeGreaterThanOrEqual(6);
  });

  it('fills foundation holes at y=minY-1 in Phase 1 and rehearses a 13x13x10 castle well under 250ms', () => {
    const layers = [];
    for (let y = 0; y < 10; y++) {
      const grid = Array.from({ length: 13 }, (_, z) =>
        Array.from({ length: 13 }, (_, x) => {
          if (y === 0) return 0;
          const border = x === 0 || x === 12 || z === 0 || z === 12;
          if (!border) return 1;
          if (y <= 2 && z === 12 && (x === 6 || x === 7)) return 1; // wide gate
          return 0;
        }),
      );
      layers.push(grid);
    }
    const acc = acceptBlueprint({
      site_mode: 'new',
      size_xyz: [13, 10, 13],
      palette: ['minecraft:cobblestone', 'minecraft:air'],
      layers,
    });
    expect(acc.ok).toBe(true);
    if (!acc.ok) return;

    const reader = flatWorld(69, {
      '100,69,100': 'minecraft:air',
      '101,69,100': 'minecraft:air',
    });
    const res = rehearseBlueprintBuild(acc.blueprint, [100, 70, 100], reader, { key: 'keep-13' });
    expect(res.metrics.foundationCount).toBe(2);
    expect(res.metrics.simMs).toBeLessThan(250);
    expect(res.metrics.leftoverScaffolds).toBe(0);
    expect(res.ok).toBe(true);
  });

  it('parses mc_blueprint rehearse arguments cleanly', () => {
    expect(parseBlueprintArgs({ rehearse: { key: 'castle-keep-v5' } }, false)).toEqual({
      kind: 'rehearse',
      key: 'castle-keep-v5',
    });
    expect(parseBlueprintArgs({ rehearse: { key: 'castle-keep-v5', at: [-698, 73, 404] } }, false)).toEqual({
      kind: 'rehearse',
      key: 'castle-keep-v5',
      at: [-698, 73, 404],
    });
    const bad = parseBlueprintArgs({ rehearse: { key: 'castle-keep-v5', at: [1, 2] } }, false);
    expect('error' in bad).toBe(true);
  });
});
