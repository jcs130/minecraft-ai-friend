import { describe, expect, it } from 'vitest';
import { acceptBlueprint } from '../core/blueprint-plan.ts';
import { compileBlueprintOps, decodeBlueprintSubmission } from '../src/extension.ts';
import { BLUEPRINT_SUBMIT_TOOL } from '../core/blueprint-compact.ts';

describe('parametric architecture DSL (ops)', () => {
  it('compiles a full multi-material cottage via ops and passes acceptBlueprint cleanly', () => {
    const args = {
      key: 'timber-cottage',
      job_id: 'bpj_cottage',
      site_mode: 'new',
      size_xyz: [9, 10, 9],
      ops: [
        {
          op: 'fill',
          from: [1, 0, 1],
          to: [7, 0, 7],
          blend: [
            { block: 'cobblestone', weight: 3 },
            { block: 'mossy_cobblestone', weight: 1 },
            { block: 'stone_bricks', weight: 2 },
          ],
        },
        {
          op: 'walls',
          from: [1, 1, 1],
          to: [7, 4, 7],
          blend: [
            { block: 'oak_planks', weight: 4 },
            { block: 'stripped_oak_wood', weight: 1 },
          ],
          corners: 'oak_log',
        },
        {
          op: 'frame',
          from: [1, 1, 1],
          to: [7, 4, 7],
          pillar: 'oak_log',
          beam_x: 'spruce_log',
          beam_z: 'spruce_log',
        },
        {
          op: 'gable_roof',
          from: [0, 5, 0],
          to: [8, 9, 8],
          axis: 'z',
          stair: 'spruce_stairs',
          trim_stair: 'cobblestone_stairs',
          slab: 'spruce_slab',
          gable_fill: 'oak_planks',
        },
        {
          op: 'door',
          at: [4, 1, 7],
          facing: 'south',
          block: 'oak_door',
        },
        {
          op: 'window',
          at: [2, 2, 1],
          facing: 'north',
          width: 2,
          height: 2,
          pane: 'glass_pane',
          sill: 'spruce_slab',
          shutter: 'spruce_trapdoor',
        },
        {
          op: 'staircase',
          from: [2, 1, 5],
          facing: 'north',
          height: 3,
          block: 'oak_stairs',
        },
        { op: 'set', at: [3, 2, 8], block: 'wall_torch[facing=south]' },
        { op: 'set', at: [5, 2, 8], block: 'wall_torch[facing=south]' },
      ],
    };

    const decoded = decodeBlueprintSubmission(args);
    if ('error' in decoded) throw new Error(decoded.error);
    const accepted = acceptBlueprint(decoded.submission);
    expect(accepted.failures).toEqual([]);
    expect(accepted.blueprint?.size_xyz).toEqual([9, 10, 9]);
    // Frame axes auto-assigned
    expect(accepted.blueprint?.layers[2]![1]![1]).toContain('minecraft:oak_log[axis=y]');
    expect(accepted.blueprint?.layers[4]![1]![3]).toContain('minecraft:spruce_log[axis=x]');
    expect(accepted.blueprint?.layers[4]![3]![1]).toContain('minecraft:spruce_log[axis=z]');
    // Roof slope facing & trim
    expect(accepted.blueprint?.layers[5]![0]![0]).toContain('minecraft:cobblestone_stairs[facing=east,half=bottom');
    expect(accepted.blueprint?.layers[5]![4]![8]).toContain('minecraft:spruce_stairs[facing=west,half=bottom');
    expect(accepted.blueprint?.layers[9]![4]![4]).toContain('minecraft:spruce_slab[type=bottom');
    // Paired door lower/upper
    expect(accepted.blueprint?.layers[1]![7]![4]).toContain('minecraft:oak_door[facing=south,half=lower');
    expect(accepted.blueprint?.layers[2]![7]![4]).toContain('minecraft:oak_door[facing=south,half=upper');
    // Window sill + trapdoor shutters
    expect(accepted.blueprint?.layers[2]![1]![2]).toContain('minecraft:glass_pane');
    expect(accepted.blueprint?.layers[1]![0]![2]).toContain('minecraft:spruce_slab[type=top');
    expect(accepted.blueprint?.layers[2]![0]![1]).toContain('minecraft:spruce_trapdoor[facing=north,half=bottom,open=true');
  });

  it('compiles a hip_roof with 4 distinct stair facings and slab cap, and rejects invalid ops usage', () => {
    const hip = compileBlueprintOps({
      site_mode: 'new',
      size_xyz: [5, 4, 5],
      ops: [
        { op: 'walls', from: [0, 0, 0], to: [4, 0, 4], block: 'stone_bricks' },
        { op: 'hip_roof', from: [0, 1, 0], to: [4, 3, 4], stair: 'oak_stairs', slab: 'oak_slab' },
      ],
    });
    if ('error' in hip) throw new Error(hip.error);
    const accepted = acceptBlueprint(hip.submission);
    expect(accepted.failures).toEqual([]);
    expect(accepted.blueprint?.layers[1]![0]![2]).toContain('facing=south,half=bottom');
    expect(accepted.blueprint?.layers[1]![4]![2]).toContain('facing=north,half=bottom');
    expect(accepted.blueprint?.layers[1]![2]![0]).toContain('facing=east,half=bottom');
    expect(accepted.blueprint?.layers[1]![2]![4]).toContain('facing=west,half=bottom');
    expect(accepted.blueprint?.layers[3]![2]![2]).toContain('minecraft:oak_slab[type=bottom');

    expect(decodeBlueprintSubmission({
      key: 'x', job_id: 'j', site_mode: 'new', size_xyz: [2, 1, 2],
      palette: ['minecraft:stone'], layers: ['00/00'], ops: [{ op: 'set', at: [0, 0, 0], block: 'stone' }],
    })).toEqual({ error: 'ops 与 palette + layers 二选一，不要同时提交' });

    expect(compileBlueprintOps({
      site_mode: 'new', size_xyz: [2, 2, 2],
      ops: [{ op: 'set', at: [5, 0, 0], block: 'stone' }],
    })).toMatchObject({ error: expect.stringContaining('ops[0].at 超出 size_xyz 范围') });
  });

  it('publishes the discriminator and coordinates, while keeping the legacy glyph encoding available', () => {
    const schema = BLUEPRINT_SUBMIT_TOOL.parameters.properties.ops;
    expect(schema.items.properties.op.enum).toEqual([
      'set', 'fill', 'walls', 'frame', 'gable_roof', 'hip_roof', 'window', 'door', 'staircase',
      'plinth', 'porch', 'chimney', 'flower_box', 'lantern_post', 'archway',
    ]);
    expect(schema.items.properties.from).toMatchObject({ minItems: 3, maxItems: 3 });
    const legacy = { site_mode: 'new', size_xyz: [2, 1, 2], palette: ['minecraft:stone', 'minecraft:air'] };
    const decoded = decodeBlueprintSubmission({ ...legacy, layers: ['01/10'] });
    expect(decoded).toMatchObject({ submission: { layers: [[[0, 1], [1, 0]]], palette: legacy.palette } });
    expect(decodeBlueprintSubmission({ ...legacy, ops: [{ op: 'set', at: [0, 0, 0], block: 'stone' }] }))
      .toMatchObject({ error: expect.stringContaining('二选一') });
  });

  it.each([
    [{ op: 'set', at: [0, 0, 0], block: ['stone'] }, '.block'],
    [{ op: 'set', at: [0, 0, 0], block: 'stone', accidental: 1 }, '不支持字段 accidental'],
    [{ op: 'fill', from: [0, 0, 0], to: [1, 1, 1], block: 'stone', blend: [{ block: 'stone' }] }, '二选一'],
    [{ op: 'fill', from: [0, 0, 0], to: [1, 1, 1], blend: [{ block: 'stone', weight: '2' }] }, '.weight'],
    [{ op: 'fill', from: [0, 0, 0], to: [1, 1, 1], blend: Array(17).fill({ block: 'stone' }) }, '1..16'],
    [{ op: 'door', at: [1, 0, 1], facing: 'north', hinge: 'center' }, '.hinge'],
    [{ op: 'window', at: [1, 1, 0], facing: 'north', shutter: 'oak_trapdoor' }, '.shutter'],
    [{ op: 'window', at: [1, 1, 1], facing: 'north', width: '1' }, '.width'],
    [{ op: 'gable_roof', from: [0, 0, 0], to: [4, 0, 1], axis: 'z', stair: 'oak_stairs' }, '至少需要 3 层'],
  ])('rejects an invalid operation before accepting a partial blueprint %#', (op, error) => {
    expect(compileBlueprintOps({ site_mode: 'new', size_xyz: [5, 4, 5], ops: [op] }))
      .toMatchObject({ error: expect.stringContaining(error) });
  });

  it('keeps surrounding retrofit cells and can give a staircase an explicit underbody', () => {
    const result = compileBlueprintOps({
      site_mode: 'retrofit', size_xyz: [5, 4, 5],
      ops: [
        { op: 'door', at: [1, 0, 1], facing: 'north' },
        { op: 'staircase', from: [2, 0, 2], height: 3, facing: 'east', block: 'oak_stairs', support: 'oak_planks' },
      ],
    });
    if ('error' in result) throw new Error(result.error);
    const accepted = acceptBlueprint(result.submission);
    expect(accepted.failures).toEqual([]);
    expect(accepted.blueprint?.layers[0]![0]![1]).toBe('minecraft:structure_void');
    expect(accepted.blueprint?.layers[1]![2]![2]).toBe('minecraft:structure_void');
    expect(accepted.blueprint?.layers[1]![2]![4]).toBe('minecraft:oak_planks');
    expect(accepted.blueprint?.layers[2]![2]![4]).toContain('facing=east,half=bottom');
  });
});
