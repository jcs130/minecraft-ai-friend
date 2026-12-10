import { describe, expect, it } from 'vitest';
import { selectBlueprintCatalog } from '../core/blueprint-catalog.ts';
import { acceptBlueprint } from '../core/blueprint-plan.ts';
import { buildBlueprintPrepPlan, formatBlueprintPrepPlan } from '../core/blueprint-prep.ts';
import { parseBlueprintArgs } from '../core/blueprint-submission.ts';
import { MINECRAFT_TOOL_DECLS } from '../core/world-declarations.ts';

describe('blueprint supply-chain & construction prep planner', () => {
  it('breaks stone-castle-keep down into withdraw, raw gathering, smelt/craft order, fuel, and dirt scaffolds', () => {
    const { plan } = selectBlueprintCatalog('stone-castle-keep')!;
    const compiled = acceptBlueprint(plan);
    expect(compiled.ok).toBe(true);

    // Suppose base chests already have stone×100, cobblestone×500, coal×64, spruce_log×128, dirt×40
    const prep = buildBlueprintPrepPlan({
      key: 'my-keep',
      name: '石砌城堡主堡',
      sizeXYZ: compiled.blueprint!.size_xyz,
      steps: compiled.plan!.steps,
    }, {
      carried: { cobblestone: 64, iron_pickaxe: 1, dirt: 10 },
      stored: { stone: 100, cobblestone: 500, coal: 64, spruce_log: 128, dirt: 40 },
    });

    // 1. Existing stone & cobblestone & coal & spruce_log in chests are listed in withdraw!
    const withdrawItems = new Map(prep.withdraw.map((w) => [w.item, w]));
    expect(withdrawItems.get('stone')?.count).toBe(100);
    expect(withdrawItems.get('cobblestone')?.count).toBeGreaterThan(200);
    expect(withdrawItems.get('spruce_log')?.count).toBeGreaterThan(30);
    expect(withdrawItems.get('coal')?.count).toBeGreaterThan(0);

    // 2. Smelting deducts the 100 existing stone so cobblestone->stone smelt count is reduced by 100!
    const stoneSmelt = prep.smelt.find((s) => s.output === 'stone');
    expect(stoneSmelt).toBeDefined();
    expect(stoneSmelt!.input).toBe('cobblestone');
    expect(prep.smelt.find((s) => s.output === 'glass')?.input).toBe('sand');
    expect(prep.totalFuelCoal).toBeGreaterThan(0);
    expect(prep.fuelMissing).toBe(0); // 64 stored coal covers fuel!

    // 3. Crafting includes stone_bricks, stone_brick_slab, stone_brick_wall, spruce_planks, lantern (ordered bottom-up)
    const craftOutputs = prep.craft.map((c) => c.output);
    expect(craftOutputs).toContain('stone_bricks');
    expect(craftOutputs).toContain('stone_brick_slab');
    expect(craftOutputs).toContain('spruce_planks');
    expect(craftOutputs).toContain('lantern');
    expect(craftOutputs.indexOf('stone_bricks')).toBeLessThan(craftOutputs.indexOf('stone_brick_slab'));
    expect(craftOutputs.indexOf('iron_nugget')).toBeLessThan(craftOutputs.indexOf('lantern'));

    // 4. Raw gathering asks for sand & iron_ingot, NOT spruce_log (already in chests!)
    const gatherItems = new Set(prep.gather.map((g) => g.item));
    expect(gatherItems.has('sand')).toBe(true);
    expect(gatherItems.has('iron_ingot')).toBe(true);
    expect(gatherItems.has('spruce_log')).toBe(false);

    // 5. Auxiliary recommends dedicated dirt scaffolds (for 13-tall keep), pickaxe/axe/shovel, furnaces, and stonecutter
    const auxItems = new Map(prep.auxiliary.map((a) => [a.item, a]));
    expect(auxItems.get('dirt')?.recommended).toBeGreaterThanOrEqual(64);
    expect(auxItems.get('dirt')?.carried).toBe(10);
    expect(auxItems.get('dirt')?.stored).toBe(40);
    expect(auxItems.get('furnace')?.recommended).toBeGreaterThanOrEqual(2);
    expect(auxItems.get('stonecutter')).toBeDefined();

    // Formatted text includes all 4 clear numbered stages
    const text = formatBlueprintPrepPlan(prep);
    expect(text).toContain('① 箱库直取');
    expect(text).toContain('② 原料采集');
    expect(text).toContain('③ 加工工序');
    expect(text).toContain('④ 辅材/脚手架/工具');
    expect(text).toContain('专用泥土脚手架');
  });

  it('provides local substitution hints for scarce biome/nether materials on wizard-spire-tower', () => {
    const { plan } = selectBlueprintCatalog('wizard-spire-tower')!;
    const compiled = acceptBlueprint(plan);
    expect(compiled.ok).toBe(true);
    const prep = buildBlueprintPrepPlan({
      key: 'mage-1',
      name: '法师尖顶高塔',
      sizeXYZ: compiled.blueprint!.size_xyz,
      steps: compiled.plan!.steps,
    }, { carried: {}, stored: {} });

    const subFroms = new Set(prep.substitutions.map((s) => s.from));
    expect(subFroms.has('purple_terracotta')).toBe(true);
    expect(subFroms.has('white_terracotta')).toBe(true);
    const text = formatBlueprintPrepPlan(prep);
    expect(text).toContain('⑤ 本地快捷换料');
    expect(text).toContain('replace_material');
  });

  it('parses mc_blueprint { prep: { key } } as a read-only blueprint operation and rejects extra fields', () => {
    expect(parseBlueprintArgs({ prep: { key: 'my-keep' } })).toEqual({ kind: 'prep', key: 'my-keep' });
    expect('error' in parseBlueprintArgs({ prep: { key: 'my-keep', extra: 1 } })).toBe(true);
    const decl = MINECRAFT_TOOL_DECLS.find((d) => d.name === 'mc_blueprint')!;
    expect(decl.readOnlyCall?.({ prep: { key: 'my-keep' } })).toBe(true);
    expect((decl.parameters as { properties: Record<string, unknown> }).properties).toHaveProperty('prep');
  });
});
