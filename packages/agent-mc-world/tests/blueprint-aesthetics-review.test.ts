import { afterEach, describe, expect, it, vi } from 'vitest';
import { acceptBlueprint } from '../core/blueprint-plan.ts';
import { reviewBlueprintDesign } from '../core/blueprint-design.ts';
import { MINECRAFT_TOOL_DECLS, MinecraftWorld } from '../core/world.ts';
import { createMinecraftSceneModel } from '../src/client/scene-model.ts';
import { compileBlueprintOps } from '../src/extension.ts';
import { methodHarness } from './method-harness.ts';

afterEach(() => vi.restoreAllMocks());

describe('P2/P3 architectural aesthetics audit & build critique view', () => {
  it('flags monochrome flat boxes and unsupported floating wall bands while passing articulated pitched designs cleanly', () => {
    // 1. Monochrome flat-top flush cobble box (like castle-v1 baseline)
    const cobbleBox = compileBlueprintOps({
      site_mode: 'new',
      size_xyz: [6, 5, 6],
      ops: [
        { op: 'fill', from: [0, 0, 0], to: [5, 0, 5], block: 'cobblestone' },
        { op: 'walls', from: [0, 1, 0], to: [5, 4, 5], block: 'cobblestone' },
      ],
    });
    if ('error' in cobbleBox) throw new Error(cobbleBox.error);
    const cobbleAcc = acceptBlueprint(cobbleBox.submission);
    const cobbleAdvisories = reviewBlueprintDesign(cobbleAcc.blueprint!).map(a => a.reason).join('\n');
    expect(cobbleAdvisories).toContain('材质分层提示');
    expect(cobbleAdvisories).toContain('造型层次提示');

    // 2. Floating wall band at y=3 with 0% support on y=2 (exact castle-v1 y=6 failure pattern)
    const floatingBand = compileBlueprintOps({
      site_mode: 'new',
      size_xyz: [5, 5, 5],
      ops: [
        { op: 'walls', from: [0, 0, 0], to: [4, 1, 4], block: 'cobblestone' },
        { op: 'walls', from: [0, 3, 0], to: [4, 3, 4], block: 'cobblestone_wall' },
      ],
    });
    if ('error' in floatingBand) throw new Error(floatingBand.error);
    const floatAcc = acceptBlueprint(floatingBand.submission);
    const floatAdvisories = reviewBlueprintDesign(floatAcc.blueprint!).map(a => a.reason).join('\n');
    expect(floatAdvisories).toContain('第 3 层有 16 格方块的图内正下方全部悬空');

    // 3. Well-articulated cottage with 60/30/10 materials, inset walls, and gable roof does not trigger warnings
    const cottage = compileBlueprintOps({
      site_mode: 'new',
      size_xyz: [9, 8, 9],
      ops: [
        {
          op: 'fill', from: [1, 0, 1], to: [7, 0, 7],
          blend: [{ block: 'cobblestone', weight: 2 }, { block: 'stone_bricks', weight: 2 }, { block: 'andesite', weight: 1 }],
        },
        { op: 'walls', from: [1, 1, 1], to: [7, 4, 7], block: 'oak_planks', corners: 'oak_log' },
        { op: 'gable_roof', from: [0, 5, 0], to: [8, 7, 8], axis: 'z', stair: 'spruce_stairs', gable_fill: 'oak_planks' },
        { op: 'door', at: [4, 1, 7], facing: 'south', block: 'oak_door' },
      ],
    });
    if ('error' in cottage) throw new Error(cottage.error);
    const cottageAcc = acceptBlueprint(cottage.submission);
    const cottageAdvisories = reviewBlueprintDesign(cottageAcc.blueprint!).map(a => a.path);
    expect(cottageAdvisories).not.toContain('palette');
    expect(cottageAdvisories).not.toContain('facade');
  });

  it('supports third-person architectural build_critique in mc_review_view and createMinecraftSceneModel', async () => {
    const decl = MINECRAFT_TOOL_DECLS.find(t => t.name === 'mc_review_view')!;
    expect(Object.keys(decl.parameters.properties)).toEqual(['force_image', 'mode', 'focus', 'purpose']);

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
      status: 'completed',
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '1) 轮廓较平；2) 建议补挑檐。' }] }],
    }));
    const ask = createMinecraftSceneModel({
      url: 'http://127.0.0.1:9123/v1/responses',
      view: { model: 'view-model', reasoningEffort: 'low' },
      battle: { model: 'battle-model', reasoningEffort: 'low' },
    });
    const png = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 1);
    const critiqueText = await ask({
      kind: 'view',
      png,
      mode: 'third',
      purpose: 'build_critique',
      focus: '木石小屋南面立面与屋檐',
    }, new AbortController().signal);
    expect(critiqueText).toContain('轮廓较平');

    const payload = JSON.parse(fetchSpy.mock.calls[0]![1]!.body as string);
    expect(payload.input[0].content).toContain('视角模式：third');
    expect(payload.input[1].content[0].text).toContain('四维做建筑竣工审评');
    expect(payload.input[1].content[0].text).toContain('木石小屋南面立面与屋檐');

    // Verify mc_review_view parameter validation rejects invalid mode/purpose cleanly
    const h = methodHarness('1.21.11');
    try {
      const tool = h.world.tools().find(t => t.name === 'mc_review_view')!;
      expect(await tool.handler({ mode: 'invalid' }, { role: 'test', log: h.host.log })).toMatchObject({ failed: true });
      expect(await tool.handler({ purpose: 'other' }, { role: 'test', log: h.host.log })).toMatchObject({ failed: true });
    } finally {
      h.close();
    }
  });
});
