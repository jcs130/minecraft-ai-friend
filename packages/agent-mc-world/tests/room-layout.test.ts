import { expect, it } from 'vitest';
import { roomLayout } from '../core/room-layout.ts';

/** Pitched roof over a five-by-three interior with a two-cell opening. */
function cabin() {
  const layers = Array.from({ length: 8 }, () =>
    Array.from({ length: 7 }, () => Array<string>(9).fill('minecraft:structure_void')));
  for (let z = 1; z <= 5; z++) for (let x = 1; x <= 7; x++) {
    layers[0][z][x] = 'oak_planks';
    if (x === 1 || x === 7 || z === 1 || z === 5) {
      for (let y = 1; y <= 3; y++) layers[y][z][x] = 'minecraft:brown_terracotta';
    }
  }
  for (let z = 0; z < 7; z++) layers[7 - Math.abs(3 - z)][z].fill('terracotta');
  layers[1][1][4] = layers[2][1][4] = 'minecraft:structure_void';
  layers[2][1][2] = 'minecraft:spruce_fence[east=true,west=true,north=false,south=false,waterlogged=false]';
  return { layers };
}

it('reports distinct world cells for both bed parts, opening, outside support and exterior window', () => {
  const bp = cabin(), before = structuredClone(bp);
  const plan = roomLayout(bp, [-22, 51, 90]);
  expect(plan).toContain('床脚[-20,52,94]→床头[-19,52,94] facing=east');
  expect(plan).toContain('门洞下[-18,52,91]上[-18,53,91]');
  expect(plan).toContain('外侧脚格[-18,52,90]、门槛支撑[-18,51,90]');
  expect(plan).toContain('屋外步级');
  expect(plan).toContain('窗位[-20,53,91]');
  expect(plan).toContain('现场核对');
  expect(plan!.length).toBeLessThan(300);
  expect(bp).toEqual(before);
});

it('rotates with the room and recognizes a supported exterior landing', () => {
  const { layers } = cabin();
  layers[0][0][4] = 'stone';
  const rotated = layers.map(plane => plane[0].map((_, x) => plane.map(row => row[x]).reverse()));
  const plan = roomLayout({ layers: rotated }, [10, 20, 30]);
  expect(plan).toContain('门洞下[15,21,34]上[15,22,34]');
  expect(plan).toContain('朝外east');
  expect(plan).toContain('门槛支撑[16,20,34]');
  expect(plan).toContain('窗位[15,22,32]');
  expect(plan).not.toContain('屋外步级');
});

it('prefers a present exterior pane over a fence or opaque wall', () => {
  const bp = cabin();
  bp.layers[2][5][4] = 'glass_pane';
  expect(roomLayout(bp, [10, 20, 30])).toContain('窗位[14,22,35]');
});

it.each([
  [0, 3, 4, 'water'], [0, 3, 4, 'stone_slab[type=bottom]'], [1, 4, 1, 'air'],
  [2, 4, 1, 'air'], [2, 1, 4, 'stone'], [1, 0, 4, 'stone'], [7, 3, 4, 'air'],
] as const)('rejects incomplete shelter at layer %s row %s column %s (%s)', (y, z, x, state) => {
  const bp = cabin();
  bp.layers[y][z][x] = state;
  expect(roomLayout(bp, [5, 62, 12])).toBeNull();
});

it('rejects unbounded, ragged or unanchored designs', () => {
  const bp = cabin();
  expect(roomLayout(bp, [1, 2])).toBeNull();
  expect(roomLayout(bp, [1, NaN, 2])).toBeNull();
  expect(roomLayout({ layers: Array(64).fill(Array(40).fill(Array(40).fill('stone'))) }, [1, 2, 3])).toBeNull();
  bp.layers[1][0].pop();
  expect(roomLayout(bp, [1, 2, 3])).toBeNull();
});
