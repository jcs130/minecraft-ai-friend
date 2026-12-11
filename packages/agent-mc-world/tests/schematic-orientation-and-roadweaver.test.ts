import { describe, expect, it } from 'vitest';
import { gzipSync } from 'node:zlib';
import fs from 'node:fs';
import {
  importSchematicBuffer,
  rotateBlockStateCW,
} from '../core/blueprint-schematic.ts';
import { acceptBlueprint } from '../core/blueprint-plan.ts';
import { planBlockPlacement, placementGeometryMatches } from '../core/block-orientation.ts';
import { planLandscapeBlueprint, type LandscapeTerrainSampler } from '../core/blueprint-landscape.ts';
import { routeTerrainRoadAStar } from '../core/blueprint-road-astar.ts';
import { BLUEPRINT_DOC, parseBlueprintArgs } from '../core/blueprint-submission.ts';

// Minimal NBT binary writer for deterministic roundtrip tests of .litematic / .schem / .nbt
class NbtWriter {
  private readonly chunks: Buffer[] = [];
  u8(v: number) { this.chunks.push(Buffer.from([v & 0xff])); }
  i16(v: number) { const b = Buffer.alloc(2); b.writeInt16BE(v, 0); this.chunks.push(b); }
  i32(v: number) { const b = Buffer.alloc(4); b.writeInt32BE(v, 0); this.chunks.push(b); }
  i64(v: bigint) { const b = Buffer.alloc(8); b.writeBigInt64BE(v, 0); this.chunks.push(b); }
  str(s: string) { const d = Buffer.from(s, 'utf8'); const b = Buffer.alloc(2); b.writeUInt16BE(d.length, 0); this.chunks.push(b, d); }
  named(tag: number, name: string) { this.u8(tag); this.str(name); }
  end() { this.u8(0); }
  byteArray(arr: Uint8Array) { this.i32(arr.length); this.chunks.push(Buffer.from(arr)); }
  longArray(arr: bigint[]) { this.i32(arr.length); for (const v of arr) this.i64(v); }
  build(): Buffer { return Buffer.concat(this.chunks); }
}

function makeTestLitematicBuffer(): Buffer {
  // 3x2x2 region with negative Size.x (-3) to verify negative-size normalization + bit-packing + rotation!
  const palette = [
    { Name: 'minecraft:air' },
    { Name: 'minecraft:stone_bricks' },
    { Name: 'minecraft:oak_stairs', Properties: { facing: 'north', half: 'bottom', shape: 'straight', waterlogged: 'false' } },
    { Name: 'minecraft:oak_log', Properties: { axis: 'x' } },
    { Name: 'minecraft:structure_block' }, // should be stripped!
  ];
  // 12 cells (YZX: 3*2*2), 5 palette entries -> bits = ceil(log2(5)) = 3 bits/block -> fits in 1x 64-bit long (36 bits)
  const cells = [
    1, 1, 1, // y=0, z=0, x=0..2
    1, 2, 1, // y=0, z=1, x=0..2
    3, 0, 4, // y=1, z=0, x=0..2 (x=2 is structure_block -> stripped)
    0, 0, 0, // y=1, z=1, x=0..2
  ];
  let packed = 0n;
  for (let i = 0; i < cells.length; i++) {
    packed |= BigInt(cells[i]!) << BigInt(i * 3);
  }
  const w = new NbtWriter();
  w.named(10, '');
  w.named(10, 'Metadata');
  w.named(8, 'Name'); w.str('Test Litematic Arch');
  w.end();
  w.named(10, 'Regions');
  w.named(10, 'Main');
  w.named(10, 'Position');
  w.named(3, 'x'); w.i32(2);
  w.named(3, 'y'); w.i32(0);
  w.named(3, 'z'); w.i32(0);
  w.end();
  w.named(10, 'Size');
  w.named(3, 'x'); w.i32(-3);
  w.named(3, 'y'); w.i32(2);
  w.named(3, 'z'); w.i32(2);
  w.end();
  w.named(9, 'BlockStatePalette'); w.u8(10); w.i32(palette.length);
  for (const p of palette) {
    w.named(8, 'Name'); w.str(p.Name);
    if (p.Properties) {
      w.named(10, 'Properties');
      for (const [k, v] of Object.entries(p.Properties)) { w.named(8, k); w.str(v); }
      w.end();
    }
    w.end();
  }
  w.named(12, 'BlockStates'); w.longArray([BigInt.asIntN(64, packed)]);
  w.end(); // Main
  w.end(); // Regions
  w.end(); // root
  return gzipSync(w.build());
}

function makeTestSchemBuffer(): Buffer {
  // Sponge v2 2x2x2
  const w = new NbtWriter();
  w.named(10, '');
  w.named(2, 'Width'); w.i16(2);
  w.named(2, 'Height'); w.i16(2);
  w.named(2, 'Length'); w.i16(2);
  w.named(10, 'Palette');
  w.named(3, 'minecraft:air'); w.i32(0);
  w.named(3, 'minecraft:cobblestone'); w.i32(1);
  w.named(3, 'minecraft:torch'); w.i32(2);
  w.end();
  w.named(7, 'BlockData'); w.byteArray(new Uint8Array([1, 1, 1, 1, 2, 0, 0, 0]));
  w.end();
  return gzipSync(w.build());
}

function makeTestVanillaNbtBuffer(): Buffer {
  const w = new NbtWriter();
  w.named(10, '');
  w.named(8, 'author'); w.str('minecolonies');
  w.named(9, 'size'); w.u8(3); w.i32(3); w.i32(2); w.i32(2); w.i32(2);
  w.named(9, 'palette'); w.u8(10); w.i32(2);
  w.named(8, 'Name'); w.str('minecraft:spruce_planks'); w.end();
  w.named(8, 'Name'); w.str('minecraft:lantern');
  w.named(10, 'Properties'); w.named(8, 'hanging'); w.str('false'); w.end();
  w.end();
  w.named(9, 'blocks'); w.u8(10); w.i32(3);
  for (const [x, y, z, st] of [[0, 0, 0, 0], [1, 0, 0, 0], [0, 1, 0, 1]] as const) {
    w.named(9, 'pos'); w.u8(3); w.i32(3); w.i32(x); w.i32(y); w.i32(z);
    w.named(3, 'state'); w.i32(st);
    w.end();
  }
  w.end();
  return gzipSync(w.build());
}

describe('Batch 1: .litematic/.schem/.nbt importer, MineColonies build stages & Litematica-Printer orientation', () => {
  it('imports gzipped .litematic with negative size, 90deg CW rotation, and technical block stripping', () => {
    const res = importSchematicBuffer(makeTestLitematicBuffer(), 'arch.litematic', {
      key: 'arch-1',
      rotate: 90,
    });
    expect(res.format).toBe('litematic');
    expect(res.sourceName).toBe('Test Litematic Arch');
    // 3x2x2 rotated 90deg CW -> 2x2x3
    expect(res.stats.sizeXYZ).toEqual([2, 2, 3]);
    expect(res.stats.strippedTechnicalBlocks).toBe(1);
    expect(res.stats.solidBlocks).toBe(7); // 6 on y=0 + 1 oak_log on y=1
    // Rotated states: oak_stairs north->east, oak_log axis x->z
    expect(res.submission.palette.some((p) => p.includes('oak_stairs') && p.includes('facing=east'))).toBe(true);
    expect(res.submission.palette.some((p) => p.includes('oak_log') && p.includes('axis=z'))).toBe(true);
    const compiled = acceptBlueprint(res.submission);
    expect(compiled.ok).toBe(true);
  });

  it('imports Sponge .schem and Vanilla/MineColonies .nbt with optional material replacement', () => {
    const schem = importSchematicBuffer(makeTestSchemBuffer(), 'post.schem', { key: 'post-1' });
    expect(schem.format).toBe('schem');
    expect(schem.stats.solidBlocks).toBe(5);
    expect(acceptBlueprint(schem.submission).ok).toBe(true);

    const nbt = importSchematicBuffer(makeTestVanillaNbtBuffer(), 'hut.nbt', {
      key: 'hut-1',
      replace: { spruce_planks: 'oak_planks' },
    });
    expect(nbt.format).toBe('nbt');
    expect(nbt.submission.palette).toContain('minecraft:oak_planks');
    expect(acceptBlueprint(nbt.submission).ok).toBe(true);
  });

  it('orders MineColonies intra-layer tiers and defers ceiling-hanging lanterns after ceiling layer y+1', () => {
    // 3x3x3 test: y=0 floor, y=1 has stone wall + chest + wall_torch + hanging lantern, y=2 has stone ceiling
    const pal = [
      'minecraft:structure_void',
      'minecraft:stone_bricks',
      'minecraft:chest[facing=south]',
      'minecraft:torch',
      'minecraft:lantern[hanging=true]',
      'minecraft:water',
    ];
    const layers = [
      [[1, 1, 1], [1, 1, 1], [1, 1, 1]], // y=0 floor
      [[3, 2, 1], [1, 4, 1], [1, 5, 1]], // y=1 mixed torch/chest/wall/hanging-lantern/water
      [[1, 1, 1], [1, 1, 1], [1, 1, 1]], // y=2 ceiling
    ];
    const accepted = acceptBlueprint({
      key: 'stage-test',
      site_mode: 'new',
      size_xyz: [3, 3, 3],
      axis_order: 'YZX',
      palette: pal,
      layers,
    });
    expect(accepted.ok).toBe(true);
    const steps = accepted.plan!.steps;

    const wallIdx = steps.findIndex((s) => s.y === 1 && s.state === 'minecraft:stone_bricks');
    const chestIdx = steps.findIndex((s) => s.y === 1 && s.state.includes('chest'));
    const torchIdx = steps.findIndex((s) => s.y === 1 && s.state === 'minecraft:torch');
    const waterIdx = steps.findIndex((s) => s.y === 1 && s.item === 'water_bucket');
    const ceilingIdx = steps.findIndex((s) => s.y === 2 && s.state === 'minecraft:stone_bricks');
    const hangingIdx = steps.findIndex((s) => s.state.includes('lantern') && s.state.includes('hanging=true'));

    expect(wallIdx).toBeGreaterThanOrEqual(0);
    expect(waterIdx).toBeGreaterThanOrEqual(0);
    expect(hangingIdx).toBeGreaterThanOrEqual(0);
    expect(wallIdx).toBeLessThan(chestIdx);
    expect(chestIdx).toBeLessThan(torchIdx);
    expect(torchIdx).toBeLessThan(waterIdx);
    expect(hangingIdx).toBeGreaterThan(ceilingIdx);
  });

  it('computes Litematica-Printer orientation for stairs default half, hoppers, anvils, campfires, and signs', () => {
    const stairDefault = planBlockPlacement('oak_stairs[facing=north]');
    expect(stairDefault?.half).toBe('bottom');
    expect(stairDefault?.preferredFaces?.[0]).toBe('up');

    const hopperEast = planBlockPlacement('hopper[facing=east]');
    expect(hopperEast?.preferredFaces).toEqual(['west']);
    const hopperDown = planBlockPlacement('hopper[facing=down]');
    expect(hopperDown?.preferredFaces).toEqual(['up', 'down']);

    const anvilNorth = planBlockPlacement('anvil[facing=north]');
    expect(anvilNorth?.lookYaw).toBeCloseTo(Math.PI / 2, 4); // facing west -> anvil north

    const campSouth = planBlockPlacement('campfire[facing=south]');
    expect(campSouth?.lookYaw).toBeCloseTo(0, 4); // player faces north -> campfire front faces south

    const signRot = planBlockPlacement('oak_sign[rotation=8]');
    expect(signRot?.lookYaw).toBeCloseTo(0, 4);
    expect(placementGeometryMatches('hopper[facing=east]', 'hopper[facing=east,enabled=true]')).toBe(true);
    expect(rotateBlockStateCW('oak_stairs[facing=north,half=bottom]', 180)).toContain('facing=south');
  });
});

describe('Batch 2: RoadWeaver A*+Bezier roads & GDMC foundation grading', () => {
  it('routes RoadWeaver A*+Bezier road around a steep hill & bound castle and compiles cleanly', () => {
    const sampler: LandscapeTerrainSampler = {
      boundSites: [{ key: 'keep-1', min: [8, 70, -2], max: [14, 80, 4] }],
      surfaceAt: (x, z) => {
        // Steep hill blocking the southern flank (z >= 6)
        if (x >= 6 && x <= 16 && z >= 6 && z <= 12) return { y: 78, water: false };
        return { y: 69, water: false };
      },
    };
    const route = routeTerrainRoadAStar([0, 70, 1], [20, 70, 1], sampler, { smooth: true });
    expect(route).not.toBeNull();
    expect(route!.algorithm).toBe('astar_bezier');
    // Must bypass keep-1 on the flat northern side (z <= -3) rather than climbing y=78 cliff on south!
    expect(route!.points.some(([, z]) => z <= -3)).toBe(true);
    expect(route!.points.every(([x, z]) => !(x >= 8 && x <= 14 && z >= -2 && z <= 4))).toBe(true);

    const planned = planLandscapeBlueprint(
      { kind: 'road', key: 'road-organic', from: [0, 70, 1], to: [20, 70, 1], width: 3, style: 'stone' },
      [0, 70, 1],
      sampler,
    );
    expect('error' in planned).toBe(false);
    if (!('error' in planned)) {
      expect(planned.summary).toContain('RoadWeaver地形A*贝塞尔曲线');
      const compiled = acceptBlueprint(planned.submission);
      expect(compiled.ok).toBe(true);
    }
  });

  it('generates GDMC smooth survival foundation grading filling pits with retaining curbs and trimming mounds', () => {
    const sampler: LandscapeTerrainSampler = {
      boundSites: [{ key: 'castle-1', min: [0, 70, 0], max: [6, 78, 6] }],
      surfaceAt: (x, z) => {
        if (x < 0) return { y: 65, water: false }; // 4-block drop on west side -> retaining curb + dirt fill
        if (x > 6) return { y: 72, water: false }; // 3-block mound on east side -> trimmed down to slope
        return { y: 69, water: false };
      },
    };
    const planned = planLandscapeBlueprint(
      { kind: 'grade', key: 'grade-castle', from: 'castle-1', margin: 3 },
      [0, 70, 0],
      sampler,
    );
    expect('error' in planned).toBe(false);
    if (!('error' in planned)) {
      expect(planned.stats.kind).toBe('grade');
      expect(planned.summary).toContain('GDMC 地基修坡');
      expect(planned.summary).toContain('圆石护坡');
      // Uses survival-placeable dirt/cobblestone (NOT unplaceable grass_block!)
      expect(planned.submission.palette).not.toContain('minecraft:grass_block');
      expect(planned.submission.palette).toContain('minecraft:dirt');
      expect(planned.submission.palette).toContain('minecraft:cobblestone');
      const compiled = acceptBlueprint(planned.submission);
      expect(compiled.ok).toBe(true);
    }
  });

  it('parses import_file and plan kind:grade while keeping BLUEPRINT_DOC & ENV_PROMPT compact', () => {
    const listOp = parseBlueprintArgs({ import_file: { list: true } });
    expect(listOp).toEqual({ kind: 'importFile', list: true });

    const importOp = parseBlueprintArgs({ import_file: { path: 'windmill.litematic', key: 'mill-1', rotate: 90 } });
    expect(!('error' in importOp) && importOp.kind === 'importFile' && importOp.rotate === 90).toBe(true);

    const gradeOp = parseBlueprintArgs({ plan: { kind: 'grade', key: 'g-1', from: 'castle-1', margin: 4 } });
    expect(!('error' in gradeOp) && gradeOp.kind === 'plan' && gradeOp.request.kind === 'grade' && gradeOp.request.margin === 4).toBe(true);

    expect(BLUEPRINT_DOC.length).toBeLessThan(1500);
    const envPrompt = fs.readFileSync(
      'D:\\workspace\\ai主播\\cortico-world-qiandengji\\integrations\\mc-task-agent\\src\\ENV_PROMPT.md',
      'utf8',
    );
    expect(envPrompt.length).toBeLessThanOrEqual(8200);
  });
});
