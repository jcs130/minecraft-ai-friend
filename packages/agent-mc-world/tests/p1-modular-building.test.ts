import { afterEach, describe, expect, it } from 'vitest';
import { methodHarness } from './method-harness.ts';
import { acceptBlueprint } from '../core/blueprint-plan.ts';
import { compileBlueprintOps } from '../core/blueprint-dsl.ts';
import { formatPostBuildReviewHint, planStructureReviewViewpoints, reviewBlueprintDesign } from '../core/blueprint-design.ts';
import { auditBuiltStructureSite, formatSiteFinishAudit } from '../core/skills-build.ts';
import type { BlueprintSite } from '../core/skill-context.ts';

const rigs: ReturnType<typeof methodHarness>[] = [];
afterEach(() => {
  for (const r of rigs.splice(0)) r.close();
});

describe('P1 modular architectural primitives & multi-angle aesthetic review', () => {
  it('compiles plinth, porch, chimney, flower_box, lantern_post, and archway ops and passes acceptBlueprint', () => {
    const compiled = compileBlueprintOps({
      site_mode: 'new',
      size_xyz: [11, 11, 12],
      ops: [
        // Raised stone plinth with corner piers and stone brick slab trim
        {
          op: 'plinth',
          from: [1, 0, 1],
          to: [9, 1, 7],
          block: 'cobblestone',
          corners: 'oak_log',
          cap: 'stone_brick_slab',
        },
        // Cottage shell + gable roof
        { op: 'walls', from: [1, 2, 1], to: [9, 4, 7], block: 'oak_planks', corners: 'oak_log' },
        { op: 'gable_roof', from: [0, 5, 0], to: [10, 10, 8], axis: 'z', stair: 'spruce_stairs', gable_fill: 'oak_planks' },
        // Door into front facade + porch with hanging lantern
        { op: 'door', at: [5, 2, 7], facing: 'south', block: 'oak_door' },
        { op: 'porch', at: [5, 1, 8], facing: 'south', width: 3, depth: 2, height: 3, roof: 'spruce_slab', fence: 'oak_fence', lantern: 'lantern' },
        // Flower box under left window
        { op: 'window', at: [2, 3, 7], facing: 'south', width: 2, height: 1, pane: 'glass_pane' },
        { op: 'flower_box', at: [2, 2, 8], facing: 'south', width: 2, flower: 'poppy', trim: 'spruce_trapdoor' },
        // Chimney with campfire smoke on corner
        { op: 'chimney', at: [1, 1, 2], height: 9, block: 'stone_bricks', smoke: true },
        // Standalone lantern post & garden archway in front yard
        { op: 'lantern_post', at: [9, 1, 9], facing: 'west', height: 4, base: 'stone_brick_wall', post: 'spruce_fence', lantern: 'lantern' },
        { op: 'archway', at: [3, 1, 11], facing: 'south', width: 5, height: 4, block: 'stone_bricks', stair: 'stone_brick_stairs' },
      ],
    });

    if ('error' in compiled) throw new Error(compiled.error);
    const accepted = acceptBlueprint(compiled.submission);
    expect(accepted.failures).toEqual([]);
    const layers = accepted.blueprint!.layers;

    // Plinth corner pillar & flush top slab cap
    expect(layers[0]![1]![1]).toContain('minecraft:oak_log[axis=y]');
    expect(layers[1]![1]![5]).toContain('minecraft:stone_brick_slab[type=top');

    // Porch hanging lantern & roof canopy
    expect(layers[3]![8]![5]).toContain('minecraft:lantern[hanging=true');
    expect(layers[4]![9]![5]).toContain('minecraft:spruce_slab[type=bottom');

    // Chimney campfire smoke at y=9
    expect(layers[9]![2]![1]).toContain('minecraft:campfire');

    // Flower box soil, poppy, and upright open trapdoor facing south
    expect(layers[2]![8]![2]).toContain('minecraft:grass_block');
    expect(layers[3]![8]![2]).toContain('minecraft:poppy');
    expect(layers[2]![9]![2]).toContain('minecraft:spruce_trapdoor');
    expect(layers[2]![9]![2]).toContain('open=true');

    // Lantern post hanging lantern
    expect(layers[4]![9]![8]).toContain('minecraft:spruce_fence');
    expect(layers[3]![9]![8]).toContain('minecraft:lantern[hanging=true');

    // Archway inverted corner stairs & cleared center passage
    expect(layers[2]![11]![5]).toBe('minecraft:air');
    expect(layers[3]![11]![4]).toContain('minecraft:stone_brick_stairs[facing=west,half=top');
    expect(layers[3]![11]![6]).toContain('minecraft:stone_brick_stairs[facing=east,half=top');

    // Plain box should trigger lighting & openings advisories; our cottage with door/lantern should not!
    const diagnostics = reviewBlueprintDesign(accepted.blueprint!);
    expect(diagnostics.some(d => d.path === 'lighting')).toBe(false);
    expect(diagnostics.some(d => d.path === 'openings')).toBe(false);
  });

  it('flags missing lighting and openings on dark enclosed builds and plans 3 exterior review viewpoints', () => {
    const darkBox = compileBlueprintOps({
      site_mode: 'new',
      size_xyz: [6, 5, 6],
      ops: [
        { op: 'fill', from: [0, 0, 0], to: [5, 0, 5], block: 'stone' },
        { op: 'walls', from: [0, 1, 0], to: [5, 3, 5], block: 'cobblestone' },
        { op: 'fill', from: [0, 4, 0], to: [5, 4, 5], block: 'cobblestone' },
      ],
    });
    if ('error' in darkBox) throw new Error(darkBox.error);
    const accepted = acceptBlueprint(darkBox.submission);
    expect(accepted.failures).toEqual([]);
    const advisories = reviewBlueprintDesign(accepted.blueprint!);
    expect(advisories.some(a => a.path === 'lighting')).toBe(true);
    expect(advisories.some(a => a.path === 'openings')).toBe(true);

    const bbox = { min: [10, 64, 20] as [number, number, number], max: [18, 72, 28] as [number, number, number] };
    const views = planStructureReviewViewpoints(bbox);
    expect(views).toHaveLength(3);
    expect(views.map(v => v.label)).toEqual(['front_three_quarter', 'rear_opposite_diagonal', 'elevated_overview']);
    const hint = formatPostBuildReviewHint('cottage', bbox);
    expect(hint).toContain('mc_review_view');
    expect(hint).toContain('front_three_quarter');
  });

  it('accepts declarative ops directly through mc_blueprint save and rejects mixed append/palette', async () => {
    const r = methodHarness('1.21.1');
    rigs.push(r);
    const bpTool = r.world.tools().find(t => t.name === 'mc_blueprint')!;

    const ok = await bpTool.handler({
      save: {
        key: 'camp-lamp-house',
        name: 'Camp Hut',
        site_mode: 'new',
        size_xyz: [7, 8, 7],
        ops: [
          { op: 'plinth', from: [1, 0, 1], to: [5, 0, 5], block: 'cobblestone', corners: 'oak_log' },
          { op: 'walls', from: [1, 1, 1], to: [5, 3, 5], block: 'oak_planks', corners: 'oak_log' },
          { op: 'gable_roof', from: [0, 4, 0], to: [6, 7, 6], axis: 'z', stair: 'spruce_stairs', gable_fill: 'oak_planks' },
          { op: 'door', at: [3, 1, 5], facing: 'south', block: 'oak_door' },
          { op: 'lantern_post', at: [6, 0, 6], facing: 'west', height: 4, lantern: 'lantern' },
        ],
      },
    }, { role: 'test', log: r.host.log }) as { failed?: boolean; text: string };
    expect(ok.failed).not.toBe(true);
    expect(ok.text).toContain('camp-lamp-house');

    const badAppend = await bpTool.handler({
      save: {
        key: 'bad',
        site_mode: 'new',
        size_xyz: [3, 3, 3],
        append: true,
        ops: [{ op: 'set', at: [0, 0, 0], block: 'stone' }],
      },
    }, { role: 'test', log: r.host.log }) as { failed?: boolean; text: string };
    expect(badAppend.failed).toBe(true);
    expect(badAppend.text).toContain('不支持 append');
  });

  it('audits built structure foundation overhangs, perimeter pits, and wall-adjacent clutter', () => {
    const r = methodHarness('1.21.1');
    rigs.push(r);
    // 3x3 plinth at anchor (10, 64, 10)
    for (let x = 10; x <= 12; x++) for (let z = 10; z <= 12; z++) r.set(x, 64, z, 'cobblestone');
    // Dig 1 unsupported foundation cell beneath (10, 64, 10) -> (10, 63, 10) air
    r.set(10, 63, 10, 'air');
    // Dig a 2-deep perimeter pit at (13, 63..62, 10)
    r.set(13, 63, 10, 'air');
    r.set(13, 62, 10, 'air');
    // Leave stray dirt pile right outside the wall at (9, 64, 11)
    r.set(9, 64, 11, 'dirt');

    const site = {
      key: 'test-keep',
      blueprint: { size_xyz: [3, 3, 3] },
      plan: {
        steps: [
          { index: 0, item: 'cobblestone', from: [0, 0, 0], to: [2, 0, 2], fill: 'solid', method: { kind: 'place' } },
        ],
      },
    } as unknown as BlueprintSite;

    const audit = auditBuiltStructureSite(r.bot as never, site, [10, 64, 10]);
    expect(audit.foundationUnsupported).toEqual([{ x: 10, y: 63, z: 10 }]);
    expect(audit.perimeterPits.some(c => c.x === 13 && c.z === 10)).toBe(true);
    expect(audit.perimeterClutter.some(c => c.cell.x === 9 && c.cell.y === 64 && c.cell.z === 11 && c.name === 'dirt')).toBe(true);
    const text = formatSiteFinishAudit(audit);
    expect(text).toContain('地基悬空 1 处');
    expect(text).toContain('外圈 2 格低洼/深坑');
    expect(text).toContain('外圈贴墙杂块/凸起');

    // Fix all 3 issues -> clean audit
    r.set(10, 63, 10, 'cobblestone');
    r.set(13, 63, 10, 'dirt');
    r.set(13, 62, 10, 'dirt');
    r.set(9, 64, 11, 'air');
    expect(formatSiteFinishAudit(auditBuiltStructureSite(r.bot as never, site, [10, 64, 10]))).toContain('基本平整');
  });
});
