import { EventEmitter } from 'node:events';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { describe, expect, it } from 'vitest';
import { observeCampLayout, reviewCampLayout } from '../core/spatial-camp.ts';
import { armTemporaryScaffoldPlacement, prepareTemporaryScaffoldPlacement, recordTemporaryScaffold } from '../core/temporary-scaffold.ts';

const names = ['air', 'grass_block', 'cobblestone', 'chest', 'spruce_log', 'iron_ore', 'lava'];

function scene() {
  const bounds = [-4, 60, -4, 4, 65, 4];
  const cells = Array.from({length: 6 * 9 * 9}, (_, index) => Math.floor(index / 81) === 3 ? 1 : 0);
  function set(x: number, y: number, z: number, block: string | null): void {
    const index = ((y - bounds[1]) * 9 + z - bounds[2]) * 9 + x - bounds[0];
    cells[index] = block === null ? -1 : names.indexOf(block);
  }
  const data = { source: 'client-visible-world', kind: 'voxels', format: 'dense', observedAt: '2026-12-01T04:57:13Z',
    frame: { feet: [0, 64, 0] }, bounds, cells, dimension: 'overworld', world: { key: 'minecraft:overworld' },
    palette: names.map(name => ({ name, collision: ['air', 'lava'].includes(name) ? [] : [[0, 0, 0, 1, 1, 1]] })),
    coverage: { remainingCount: 0 }, readout: { revision: 'test-revision' } };
  return { set, data };
}

describe('bounded camp layout review', () => {
  it('groups local evidence and excludes visible containers, structural logs and minerals', () => {
    const { set, data } = scene();
    set(1, 64, 0, 'cobblestone');
    set(0, 64, -1, 'chest');
    set(-1, 64, 0, 'spruce_log');
    set(0, 64, 2, 'iron_ore');
    const report = reviewCampLayout(data);
    expect(report).toMatchObject({ sourceRevision: 'test-revision', observedAt: data.observedAt,
      world: data.world, origin: [0, 64, 0], levelRoute: { confirmedStart: true } });
    expect(report.levelRoute.examples).toContainEqual([0, 64, 1]);
    expect(report.reviewObstructions.examples).toEqual([{ at: [1, 64, 0], block: 'cobblestone',
      support: [1, 63, 0], classification: 'unverified_origin' }]);
    expect(report.protectedBlocks.examples).toEqual(expect.arrayContaining([
      { at: [0, 64, -1], block: 'chest', role: 'container' },
      { at: [-1, 64, 0], block: 'spruce_log', role: 'building_tree_or_crop' },
      { at: [0, 64, 2], block: 'iron_ore', role: 'mineral' },
    ]));
  });

  it('distinguishes measured depth, minimum visible drop, and observed hazards', () => {
    const { set, data } = scene();
    for (const x of [-1, 1]) for (const y of [62, 63]) set(x, y, 0, 'air');
    set(1, 61, 0, 'grass_block');
    set(-1, 61, 0, null);
    set(0, 63, 1, 'lava');
    const report = reviewCampLayout(data);
    expect(report.hazards.examples).toEqual(expect.arrayContaining([
      { at: [1, 64, 0], kind: 'drop', minimumDrop: 2, exactDrop: 2, knownBottom: [1, 61, 0] },
      { at: [-1, 64, 0], kind: 'drop', minimumDrop: 2, exactDrop: null },
      { at: [0, 64, 1], kind: 'hazard_or_fluid', minimumDrop: 0, exactDrop: null, obstacle: { at: [0, 63, 1], block: 'lava' } },
    ]));
    expect(report.unknownCells).toBe(1);
  });

  it('does not turn occlusion, missing support or unknown role into cleanup candidates', () => {
    const { set, data } = scene();
    set(1, 64, 0, 'cobblestone');
    set(2, 64, 0, null);
    set(0, 63, 1, null);
    const report = reviewCampLayout(data);
    expect(report.reviewObstructions.total).toBe(0);
    expect(report.protectedBlocks.examples).toContainEqual({ at: [1, 64, 0], block: 'cobblestone', role: 'unknown_role' });
    expect(report.unknownEdges.examples).toContainEqual({ at: [0, 64, 1], kind: 'unknown', minimumDrop: 0, exactDrop: null });
    expect(report.levelRoute.examples).not.toContainEqual([0, 64, 1]);
  });

  it('fails closed when the input is sparse, malformed, or the origin support is unknown', () => {
    const { set, data } = scene();
    set(0, 63, 0, null);
    set(1, 64, 0, 'chest');
    expect(reviewCampLayout(data)).toMatchObject({ levelRoute: { confirmedStart: false, total: 0 },
      protectedBlocks: { total: 1 }, reviewObstructions: { total: 0 } });
    expect(() => reviewCampLayout({ ...data, format: 'visible' })).toThrow(TypeError);
    expect(() => reviewCampLayout({ ...data, cells: [0] })).toThrow(RangeError);
  });

  it('uses real observation gating and omits minerals below the visible floor', () => {
    const bot = Object.assign(new EventEmitter(), {
      entity: { id: 1, position: new Vec3(.5, 64, .5), yaw: 0, pitch: 0 }, entities: {}, game: { dimension: 'overworld' },
      blockAt(at: Vec3) {
        const index = at.y < 63 ? 5 : at.y === 63 ? 1 : at.y === 64 && at.x === 1 && at.z === 0 ? 2 : 0;
        return { name: names[index], stateId: index, shapes: index ? [[0, 0, 0, 1, 1, 1]] : [], getProperties: () => ({}) };
      },
    }) as unknown as Bot;
    const report = observeCampLayout(bot);
    expect(report).toMatchObject({ source: 'client-visible-world', origin: [0, 64, 0],
      scannedBounds: [-4, 60, -4, 4, 65, 4], levelRoute: { confirmedStart: true } });
    expect(report.unknownCells).toBeGreaterThan(0);
    expect(JSON.stringify(report)).not.toContain('iron_ore');
    expect(report.interpretation).toContain('原生 cleanup');
    expect(observeCampLayout(bot, { cleanupAvailable: false }).interpretation)
      .not.toContain('原生 cleanup');
    expect(bot.entity.position).toEqual(new Vec3(.5, 64, .5));
  });

  it('reports only visible, unchanged temporary placements and flags the one directly beneath the player', () => {
    const cells = new Map<string, number>();
    const bot = Object.assign(new EventEmitter(), {
      entity: { id: 1, position: new Vec3(.5, 64, .5), yaw: 0, pitch: 0 }, entities: {}, game: { dimension: 'overworld' },
      blockAt(at: Vec3) {
        const index = cells.get(at.toString()) ?? (at.y === 63 ? 1 : 0);
        return { name: names[index], stateId: index, position: at,
          boundingBox: index ? 'block' : 'empty', shapes: index ? [[0, 0, 0, 1, 1, 1]] : [], getProperties: () => ({}) };
      },
    }) as unknown as Bot;
    for (const position of [new Vec3(0, 63, 0), new Vec3(1, 64, 0), new Vec3(2, 64, 2), new Vec3(0, 62, 0)]) {
      cells.set(position.toString(), 0);
      const proof = prepareTemporaryScaffoldPlacement(bot, bot.blockAt(position));
      armTemporaryScaffoldPlacement(bot, position);
      cells.set(position.toString(), 2);
      recordTemporaryScaffold(bot, proof, bot.blockAt(position)!);
    }
    cells.set(new Vec3(2, 64, 2).toString(), 4);
    const report = observeCampLayout(bot);
    expect(report.verifiedTemporaryScaffolds).toEqual({ checked: true, total: 2, examples: [
      { at: [0, 63, 0], block: 'cobblestone', evidence: 'native_temporary_placement', directlyBelowFeet: true },
      { at: [1, 64, 0], block: 'cobblestone', evidence: 'native_temporary_placement', directlyBelowFeet: false },
    ] });
    expect(report.reviewObstructions.total).toBe(0);
    bot.emit('respawn');
    expect(observeCampLayout(bot).verifiedTemporaryScaffolds).toEqual({ checked: true, total: 0, examples: [] });
  });
});
