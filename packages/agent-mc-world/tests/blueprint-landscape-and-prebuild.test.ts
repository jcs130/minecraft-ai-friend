import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { acceptBlueprint } from '../core/blueprint-plan.ts';
import { selectBlueprintCatalog, listBlueprintCatalog } from '../core/blueprint-catalog.ts';
import {
  assessBlueprintTerrainFit,
  planLandscapeBlueprint,
  type LandscapeSiteBox,
  type LandscapeTerrainSampler,
} from '../core/blueprint-landscape.ts';
import { BLUEPRINT_DOC, parseBlueprintArgs } from '../core/blueprint-submission.ts';
import { parseSceneReview } from '../core/analysis-jobs.ts';
import { serializeBlueprintForGodView } from '../core/visual-godview.ts';

describe('parametric landscape blueprints (road, paddy, plaza) & intra-layer liquid ordering', () => {
  it('plans a slope-hugging, river-bridging connector road between two bound blueprints without overlap', () => {
    const sites: LandscapeSiteBox[] = [
      { key: 'castle-v1', min: [-690, 70, 420], max: [-676, 80, 434] },
      { key: 'pavilion-v1', min: [-684, 73, 452], max: [-674, 83, 462] },
    ];
    const sampler: LandscapeTerrainSampler = {
      boundSites: sites,
      surfaceAt: (x, z) => {
        // Gentle uphill north->south with a 3-block river at z=443..445
        if (z >= 443 && z <= 445) return { y: 71, water: true };
        const y = z < 443 ? 70 + Math.floor((z - 435) / 3) : 72 + Math.floor((z - 446) / 3);
        return { y, water: false };
      },
      blockNameAt: (_x, y, z) => {
        if (z >= 443 && z <= 445) return y <= 71 ? 'water' : 'air';
        const sy = z < 443 ? 70 + Math.floor((z - 435) / 3) : 72 + Math.floor((z - 446) / 3);
        return y <= sy ? 'grass_block' : 'air';
      },
    };
    const res = planLandscapeBlueprint(
      { kind: 'road', key: 'road-castle-pavilion', from: 'castle-v1', to: 'pavilion-v1', width: 3, style: 'cobble' },
      [-680, 71, 440],
      sampler,
    );
    expect('error' in res).toBe(false);
    if ('error' in res) return;
    expect(res.stats.kind).toBe('road');
    expect(res.stats.blocks).toBeGreaterThan(30);

    const accepted = acceptBlueprint(res.submission);
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) return;
    // Must contain stairs for slope transitions & wall/torch for bridge/lighting
    expect(accepted.plan.steps.some(s => s.state.includes('cobblestone_stairs'))).toBe(true);
    expect(accepted.plan.steps.some(s => s.state.includes('torch'))).toBe(true);
    // Must NOT overlap castle-v1 or pavilion-v1!
    const fit = assessBlueprintTerrainFit(accepted.blueprint.layers, res.recommendedAnchor, sampler, 'road-castle-pavilion');
    expect(fit).toContain('无既建蓝图重叠');
    // God-view summary classifies it as open road infrastructure (no false missing bed/furnace)
    const gv = serializeBlueprintForGodView(accepted.blueprint, res.recommendedAnchor, '连廊石路');
    expect(gv).not.toBeNull();
    expect(gv!.summary).not.toContain('设计未含：床');
  });

  it('rejects overly long road spans with a midpoint split suggestion', () => {
    const sampler: LandscapeTerrainSampler = { surfaceAt: () => ({ y: 70, water: false }) };
    const res = planLandscapeBlueprint(
      { kind: 'road', key: 'road-too-long', from: [0, 70, 0], to: [80, 70, 0] },
      [0, 70, 0],
      sampler,
    );
    expect('error' in res).toBe(true);
    if ('error' in res) expect(res.error).toContain('[40,70,0]');
  });

  it('plans a 2-tier terraced irrigated rice paddy with <=4 water coverage and water-last intra-layer order', () => {
    const sampler: LandscapeTerrainSampler = {
      surfaceAt: () => ({ y: 71, water: false }),
      blockNameAt: (_x, y) => (y <= 71 ? 'grass_block' : 'air'),
    };
    const res = planLandscapeBlueprint(
      { kind: 'paddy', key: 'paddy-terrace-v1', at: [-650, 72, 420], size: [11, 11], terraces: 2, crop: 'wheat' },
      [-650, 72, 420],
      sampler,
    );
    expect('error' in res).toBe(false);
    if ('error' in res) return;
    expect(res.stats.primaryMetric).toBeGreaterThanOrEqual(45);

    const accepted = acceptBlueprint(res.submission);
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) return;

    // Verify EVERY farmland cell is hydrated by a same-layer water[level=0] within Chebyshev <= 4!
    const { layers, size_xyz: [sx, sy, sz] } = accepted.blueprint;
    for (let y = 0; y < sy; y++) {
      const waters: Array<[number, number]> = [];
      const farms: Array<[number, number]> = [];
      for (let z = 0; z < sz; z++) for (let x = 0; x < sx; x++) {
        const st = layers[y]![z]![x]!;
        if (st.startsWith('minecraft:water')) waters.push([x, z]);
        if (st.startsWith('minecraft:farmland')) farms.push([x, z]);
      }
      for (const [fx, fz] of farms) {
        const hydrated = waters.some(([wx, wz]) => Math.max(Math.abs(wx - fx), Math.abs(wz - fz)) <= 4);
        expect(hydrated).toBe(true);
      }
    }

    // Verify intra-layer liquid ordering: on every layer with water_bucket, all solid place steps precede water_bucket!
    for (let y = 0; y < sy; y++) {
      const layerSteps = accepted.plan.steps.filter(s => s.y === y);
      const firstWaterIdx = layerSteps.findIndex(s => s.item === 'water_bucket');
      if (firstWaterIdx >= 0) {
        const lastSolidIdx = layerSteps.reduce((acc, s, i) => (s.method.kind === 'place' ? i : acc), -1);
        expect(lastSolidIdx).toBeLessThan(firstWaterIdx);
      }
    }

    // Verify no false house advisories (no missing bed/roof-flatness)
    expect(accepted.plan.advisories.some(a => a.path === 'interior' || a.path === 'facade')).toBe(false);
    const gv = serializeBlueprintForGodView(accepted.blueprint, res.recommendedAnchor, '双层梯田稻田');
    expect(gv).not.toBeNull();
    expect(gv!.summary).toContain('露天农田/梯田稻田');
    expect(gv!.summary).not.toContain('设计未含');
  });

  it('plans a 9x9 crossroads plaza and validates new curated landscape catalog templates', () => {
    const sampler: LandscapeTerrainSampler = { surfaceAt: () => ({ y: 70, water: false }) };
    const plaza = planLandscapeBlueprint({ kind: 'plaza', key: 'hub-v1', at: [0, 70, 0], size: [9, 9] }, [0, 70, 0], sampler);
    expect('error' in plaza).toBe(false);
    if (!('error' in plaza)) {
      const accepted = acceptBlueprint(plaza.submission);
      expect(accepted.ok).toBe(true);
    }

    // Verify both newly added catalog templates compile with 0 failures!
    for (const id of ['terraced-rice-paddy', 'lantern-stone-road-segment']) {
      const sel = selectBlueprintCatalog(id);
      expect(sel).not.toBeNull();
      const accepted = acceptBlueprint(sel!.plan);
      expect(accepted.ok).toBe(true);
    }
    expect(listBlueprintCatalog().length).toBeGreaterThanOrEqual(24);
  });
});

describe('pre-build VLM preview parsing, plan args, and context budget guard', () => {
  it('parses mc_blueprint plan ops and mc_review_view prebuild_review + unbound blueprint anchor', () => {
    const op = parseBlueprintArgs({
      plan: { kind: 'farm', key: 'rice-1', at: [-660, 72, 430], size: [11, 11], terraces: 2, crop: 'wheat' },
    });
    expect('error' in op).toBe(false);
    if (!('error' in op)) {
      expect(op.kind).toBe('plan');
      if (op.kind === 'plan') {
        expect(op.request.kind).toBe('paddy');
        expect(op.request.terraces).toBe(2);
      }
    }

    const review = parseSceneReview({
      mode: 'godview',
      purpose: 'prebuild_review',
      focus: 'rice-1',
      godview: { blueprint: 'rice-1', anchor: [-660, 72, 430] },
    });
    expect(review).not.toBeNull();
    expect(review?.purpose).toBe('prebuild_review');
    expect(review?.godview?.blueprint).toBe('rice-1');
    expect(review?.godview?.anchor).toEqual([-660, 72, 430]);
  });

  it('keeps BLUEPRINT_DOC and ENV_PROMPT strictly within tight token/character budgets', () => {
    expect(BLUEPRINT_DOC.length).toBeLessThan(1500);
    const envPath = 'D:/workspace/ai主播/cortico-world-qiandengji/integrations/mc-task-agent/src/ENV_PROMPT.md';
    if (fs.existsSync(envPath)) {
      const envText = fs.readFileSync(envPath, 'utf8');
      expect(envText.length).toBeLessThan(8500);
    }
  });
});
