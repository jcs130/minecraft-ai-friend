import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { listBlueprintCatalog, selectBlueprintCatalog } from '../core/blueprint-catalog.ts';
import { reviewBlueprintDesign } from '../core/blueprint-design.ts';
import { acceptBlueprint } from '../core/blueprint-plan.ts';

const curatedNewIds = [
  'stone-castle-keep',
  'castle-gatehouse',
  'castle-wall-segment',
  'round-corner-turret',
  'blacksmith-forge',
  'timber-storage-barn',
  'hillside-windmill',
  'riverside-bakery',
  'horse-stable',
  'wizard-spire-tower',
  'oriental-pavilion',
  'cherry-teahouse',
  'courtyard-well-plaza',
  'nordic-longhouse',
  'terraced-rice-paddy',
  'lantern-stone-road-segment',
] as const;

const proceduralIds = [
  'woodland-inn',
  'harbor-boathouse',
  'terraced-conservatory',
  'striped-lighthouse',
  ...curatedNewIds,
] as const;

describe('blueprint catalog', () => {
  it('lists only bounded summaries and supports discovery in Chinese and English', () => {
    const ids = ['cozy-cabin', 'starter-house', 'stone-bridge', 'watchtower', ...proceduralIds];
    expect(listBlueprintCatalog().map(entry => entry.id)).toEqual(ids);
    expect(listBlueprintCatalog({ query: '  BRIDGE 跨越  ' }).map(entry => entry.id)).toEqual(['stone-bridge']);
    expect(listBlueprintCatalog({ query: '住宅' }).map(entry => entry.id)).toContain('starter-house');
    expect(listBlueprintCatalog({ query: 'bridge and ocean' })).toEqual([]);
    expect(listBlueprintCatalog({ query: 'house', limit: 1 })).toHaveLength(1);
    expect(listBlueprintCatalog({ limit: 0 })).toEqual([]);
    expect(listBlueprintCatalog({ limit: 99 }).map(entry => entry.id)).toEqual(ids);
    expect(listBlueprintCatalog({ query: '城堡' }).map(entry => entry.id)).toEqual(
      expect.arrayContaining(['stone-castle-keep', 'castle-gatehouse', 'castle-wall-segment', 'round-corner-turret']),
    );
    expect(listBlueprintCatalog({ query: '铁匠' }).map(entry => entry.id)).toContain('blacksmith-forge');
    expect(listBlueprintCatalog({ query: '风车' }).map(entry => entry.id)).toContain('hillside-windmill');
    expect(listBlueprintCatalog({ query: '中式' }).map(entry => entry.id)).toContain('oriental-pavilion');
    expect(listBlueprintCatalog({ query: '樱花' }).map(entry => entry.id)).toContain('cherry-teahouse');
    expect(listBlueprintCatalog({ query: 'wizard' }).map(entry => entry.id)).toContain('wizard-spire-tower');
    expect(listBlueprintCatalog({ query: '城堡防御' }).length).toBeGreaterThanOrEqual(5);
    for (const summary of listBlueprintCatalog()) {
      expect(summary.category).toMatch(/^(住宅大厅|城堡防御|村落工坊|东方奇幻|园林地标)$/u);
      expect(summary).not.toHaveProperty('layers');
      expect(summary).not.toHaveProperty('plan');
    }
    expect(selectBlueprintCatalog('../cozy-cabin')).toBeNull();
  });

  // Expected canonical hashes were computed independently by decoding the four pinned upstream NBT files.
  it.each([
    ['cozy-cabin', [9, 8, 7], 159, 'fbe93e8125d9b6d1707a925ae914d4f82a2ff5216af1c6d5bfd106426822779a'],
    ['starter-house', [11, 10, 9], 272, '85ef0d256157a78ee549fee3f7feafbb1ceacacb6644703459b7141171f655db'],
    ['stone-bridge', [17, 7, 5], 273, '20ec7a834613f089fd6e7b87ec7b5e4b735e62b634a263e5eb0a628b1ecf5bdc'],
    ['watchtower', [7, 14, 7], 360, 'fc67017af0312dd4f288c66c1c713fee8a8b8f0e060d2a8eafb7975bb4deb507'],
  ] as const)('preserves the source coordinates for %s and accepts it through the native compiler', (id, size, blockCount, canonicalHash) => {
    const selected = selectBlueprintCatalog(id)!;
    const { summary, plan } = selected;
    expect(plan.key).toBe(id);
    expect(plan.size_xyz).toEqual(size);
    expect(plan.axis_order).toBe('YZX');
    expect(plan.site_mode).toBe('new');
    expect(summary.sizeXYZ).toEqual(size);
    expect(summary.blockCount).toBe(blockCount);
    expect(summary.provenance).toMatchObject({
      author: 'BlockPrint', license: 'CC0-1.0', sourceFormat: 'Sponge Schematic v2', sourceDataVersion: 3465,
    });
    expect(summary.provenance.sourceUrl).toMatch(new RegExp(`/[a-f0-9]{40}/library-src/${id}\\.schem$`));
    expect(summary.provenance.sourceSha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(plan.palette[0]).toBe('minecraft:structure_void');
    expect(plan.palette).not.toContain('minecraft:air');

    const states = plan.layers.flat(2).map(index => plan.palette[index]);
    expect(createHash('sha256').update(states.join('\n')).digest('hex')).toBe(canonicalHash);
    expect(summary.materialBlocks).toEqual(plan.palette.slice(1).map(block => ({
      block, count: states.filter(state => state === block).length,
    })));
    const result = acceptBlueprint(plan);
    expect(result.failures).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it.each(proceduralIds)('compiles %s within the preview budget and reports its actual materials', (id) => {
    const { summary, plan } = selectBlueprintCatalog(id)!;
    expect(summary.provenance).toStrictEqual({
      author: expect.stringMatching(/\S/u),
      license: 'MIT',
      sourceUrl: expect.stringMatching(/^https:\/\//u),
      licenseUrl: expect.stringMatching(/^https:\/\//u),
      sourceFormat: 'Procedural blueprint',
    });
    expect(plan.key).toBe(id);
    expect(plan.size_xyz).toEqual(summary.sizeXYZ);
    expect(plan.axis_order).toBe('YZX');
    expect(plan.site_mode).toBe('new');
    expect(plan.palette[0]).toBe('minecraft:structure_void');
    expect(plan.palette).not.toContain('minecraft:air');

    const result = acceptBlueprint(plan);
    expect(result.repair.strictValid).toBe(true);
    expect(result.failures).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.metrics?.totalCells).toBeLessThanOrEqual(4096);

    const states = plan.layers.flat(2).map(index => plan.palette[index]);
    const materials = plan.palette.slice(1).map(block => ({
      block,
      count: states.filter(state => state === block).length,
    }));
    expect(summary.materialBlocks).toEqual(materials);
    expect(summary.blockCount).toBe(states.filter(state => state !== 'minecraft:structure_void').length);
  });

  it.each(curatedNewIds)('passes structural, lighting, multi-material, and clearance quality review for %s', (id) => {
    const { plan } = selectBlueprintCatalog(id)!;
    const result = acceptBlueprint(plan);
    expect(result.ok).toBe(true);
    const notes = reviewBlueprintDesign(result.blueprint!);
    const defectPaths = notes
      .filter((n) => n.path !== 'size_xyz')
      .map((n) => `${n.path}: ${n.reason}`);
    // Every new curated catalog template must have zero low-clearance, floating-support, monochrome, flat-facade, roof-seam, missing-stairs, missing-interior, or missing-light defects!
    expect(defectPaths.filter((d) => !d.startsWith('openings:'))).toEqual([]);
  });

  it('equips core residential and castle templates with doors, stairs/ladders, beds, storage, and workstations', () => {
    const livableIds = ['stone-castle-keep', 'woodland-inn', 'nordic-longhouse', 'cherry-teahouse', 'wizard-spire-tower', 'blacksmith-forge', 'riverside-bakery'] as const;
    for (const id of livableIds) {
      const { plan } = selectBlueprintCatalog(id)!;
      const names = plan.palette.map((s) => s.replace(/^minecraft:/, '').split('[')[0]);
      expect(names.some((n) => n.endsWith('_door')), `${id} should include a door`).toBe(true);
      expect(names.some((n) => n.endsWith('_bed')), `${id} should include a bed`).toBe(true);
      expect(names.some((n) => n === 'chest' || n === 'barrel'), `${id} should include storage`).toBe(true);
      expect(names.some((n) => n === 'crafting_table'), `${id} should include a crafting_table`).toBe(true);
      expect(names.some((n) => n === 'furnace' || n === 'smoker'), `${id} should include a furnace/smoker`).toBe(true);
    }
    const multiStoryIds = ['stone-castle-keep', 'woodland-inn', 'wizard-spire-tower', 'riverside-bakery', 'timber-storage-barn', 'castle-gatehouse', 'round-corner-turret'] as const;
    for (const id of multiStoryIds) {
      const { plan } = selectBlueprintCatalog(id)!;
      const names = plan.palette.map((s) => s.replace(/^minecraft:/, '').split('[')[0]);
      expect(names.some((n) => n === 'ladder' || n.endsWith('_stairs') || n.endsWith('_slab')), `${id} should include stairs or ladder`).toBe(true);
    }
  });

  it('allows editing a selected copy without changing subsequent selections or metadata', () => {
    const selected = selectBlueprintCatalog('cozy-cabin')!;
    selected.plan.layers[0][0][0] = 4;
    selected.plan.palette[0] = 'minecraft:air';
    selected.plan.size_xyz[0] = 23;
    selected.summary.materialBlocks[0].count = 0;

    const next = selectBlueprintCatalog('cozy-cabin')!;
    expect(next.plan.layers[0][0][0]).toBe(0);
    expect(next.plan.palette[0]).toBe('minecraft:structure_void');
    expect(next.plan.size_xyz[0]).toBe(9);
    expect(next.summary.materialBlocks[0].count).toBe(35);
  });
});
