import { afterEach, describe, expect, it, vi } from 'vitest';
import { Vec3 } from 'vec3';
import { parseSceneReview, SCENE_REVIEW_MODES, SCENE_REVIEW_PURPOSES } from '../core/analysis-jobs.ts';
import { MINECRAFT_DEFAULTS } from '../core/config.ts';
import { DEFAULT_SUBMAP_POLICY, renderSubmapReuseNotice, SubmapKeyframeManager } from '../core/submap-keyframe.ts';
import { submapMedium, submapOxygen, submapObservedEntities, submapSectorSummaries } from '../core/submap-observation.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { MINECRAFT_TOOL_DECLS, MinecraftWorld } from '../core/world.ts';
import type { MinecraftViewCapture, MinecraftViewCaptureOptions } from '../core/visual-capture.ts';
import { createMinecraftSceneModel } from '../src/client/scene-model.ts';
import { methodHarness } from './method-harness.ts';

const { capture } = vi.hoisted(() => ({ capture: vi.fn() }));
vi.mock('../core/visual-capture.ts', async original => ({
  ...await original<typeof import('../core/visual-capture.ts')>(),
  captureMinecraftView: (opts: MinecraftViewCaptureOptions) => capture({ ...opts, submap: opts.sampleSubmap?.() ?? opts.submap }),
}));

const samplePng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6NQAAAABJRU5ErkJggg==',
  'base64',
);

function mockSubmapCapture(at: [number, number, number]): MinecraftViewCapture {
  return {
    png: samplePng,
    mode: 'submap',
    width: 1008,
    height: 504,
    capturedAt: '2026-12-05T08:00:00.000Z',
    includesHud: false,
    submap: {
      schema: 'mc-submap/v1',
      capturedAt: '2026-12-05T08:00:00.000Z',
      dimension: 'overworld',
      width: 1008,
      height: 504,
      span: 64,
      grid: 16,
      north: '-Z',
      right: '+X',
      bounds: { minX: at[0] - 32, maxX: at[0] + 32, minZ: at[2] - 32, maxZ: at[2] + 32 },
      coverage: { meshed: 16, total: 16 },
      player: { at, pixel: [216, 269], inFrame: true },
      facingCardinal: 'north',
      cardinals: [
        { id: 'north', label: '北 N (-Z)', viewport: { x: 437, y: 34, width: 187, height: 233 } },
        { id: 'east', label: '东 E (+X)', viewport: { x: 628, y: 34, width: 187, height: 233 } },
        { id: 'up', label: '上 U (+Y)', viewport: { x: 819, y: 34, width: 189, height: 233 } },
        { id: 'south', label: '南 S (+Z)', viewport: { x: 437, y: 271, width: 187, height: 233 } },
        { id: 'west', label: '西 W (-X)', viewport: { x: 628, y: 271, width: 187, height: 233 } },
        { id: 'down', label: '下 D (-Y)', viewport: { x: 819, y: 271, width: 189, height: 233 } },
      ],
      source: 'client-loaded-world', layers: 'seen-top-surfaces-and-eye-views', eye: [at[0], at[1]+1.62, at[2]],
    },
  };
}

class SubmapTestWorld extends MinecraftWorld {
  constructor() { super({ cfg: structuredClone(MINECRAFT_DEFAULTS) }); }
  attachViewer() {
    Object.assign(this.bridge!, {
      viewerUrl: 'http://127.0.0.1:7793',
      viewerKind: 'modern', invSynced: true,
      connectionState: { ready: true, phase: 'connected' },
    });
    const bot = this.bridge!.bot!;
    const detach = installWorldIdentity(bot);
    bot._client.emit('login', { worldState: { name: 'minecraft:overworld' } });
    return detach;
  }
}

afterEach(() => {
  vi.restoreAllMocks();
  capture.mockReset();
});

describe('SubmapKeyframeManager', () => {
  it('reads the active Mineflayer vehicle even without a mirrored entity.vehicle', () => {
    expect(submapMedium({ vehicle: { name: 'spruce_chest_boat' }, entity: {} } as Parameters<typeof submapMedium>[0])).toBe('乘船');
  });
  it('reuses active keyframe within drift/vertical/edit/age thresholds and triggers refresh cleanly', () => {
    const mgr = new SubmapKeyframeManager();
    const t0 = 1_700_000_000_000;
    const base = { scope: 'w1:1', generation: '1', dimension: 'overworld', position: [100, 64, -200] as [number, number, number], nowMs: t0 };

    expect(mgr.evaluate(base)).toMatchObject({ shouldCapture: true, reason: 'none' });
    const kf = mgr.commit(base);
    expect(kf.id).toBe('submap#1');

    // Within 24m horizontal & 10m vertical -> reuse (0 screenshot)
    const reuse = mgr.evaluate({ ...base, position: [110, 66, -195], nowMs: t0 + 15_000 });
    expect(reuse.shouldCapture).toBe(false);
    if (!reuse.shouldCapture) {
      expect(reuse.keyframe.id).toBe('submap#1');
      expect(reuse.dx).toBe(10);
      expect(reuse.dy).toBe(2);
      expect(reuse.dz).toBe(5);
      expect(reuse.ageSec).toBe(15);
      const notice = renderSubmapReuseNotice(reuse, { position: [110, 66, -195], medium: '陆地', health: 20, food: 18 });
      expect(notice).toContain('周围环视印象复用 #1');
      expect(notice).not.toMatch(/\bsubmap\b/i);
      expect(notice).toContain('force_image:true');
    }

    // Horizontal drift >= 24 blocks -> refresh
    expect(mgr.evaluate({ ...base, position: [124, 64, -200], nowMs: t0 + 20_000 }))
      .toMatchObject({ shouldCapture: true, reason: 'horizontal-drift' });

    // Vertical shift >= 10 blocks -> refresh
    expect(mgr.evaluate({ ...base, position: [102, 54, -200], nowMs: t0 + 20_000 }))
      .toMatchObject({ shouldCapture: true, reason: 'vertical-shift' });

    // Dimension / scope change -> refresh
    expect(mgr.evaluate({ ...base, dimension: 'the_nether', nowMs: t0 + 20_000 }))
      .toMatchObject({ shouldCapture: true, reason: 'scope-changed' });

    // Expired >= 5 minutes -> refresh
    expect(mgr.evaluate({ ...base, nowMs: t0 + DEFAULT_SUBMAP_POLICY.maxAgeMs }))
      .toMatchObject({ shouldCapture: true, reason: 'expired' });

    // Explicit force -> refresh
    expect(mgr.evaluate({ ...base, force: true, nowMs: t0 + 5_000 }))
      .toMatchObject({ shouldCapture: true, reason: 'forced' });

    // Cumulative terrain edits >= 6 -> refresh
    mgr.recordTerrainEdit(5);
    expect(mgr.evaluate({ ...base, nowMs: t0 + 5_000 }).shouldCapture).toBe(false);
    mgr.recordTerrainEdit(1);
    expect(mgr.evaluate({ ...base, nowMs: t0 + 5_000 }))
      .toMatchObject({ shouldCapture: true, reason: 'terrain-edited', terrainEditDelta: 6 });
  });
});

describe('mc_review_view submap integration', () => {
  it('exposes submap and survey with a compact scene review schema', () => {
    expect(SCENE_REVIEW_MODES).toContain('submap');
    expect(parseSceneReview({ mode: 'submap', focus: '找最近的海岸' })).toEqual({
      mode: 'submap',
      purpose: undefined,
      focus: '找最近的海岸',
      force_image: undefined,
    });
    const decl = MINECRAFT_TOOL_DECLS.find(t => t.name === 'mc_review_view')!;
    expect(SCENE_REVIEW_PURPOSES).toContain('structure_survey');
    expect(decl.parameters.properties.mode.enum).toContain('submap');
    expect(decl.parameters.properties.purpose.enum).toContain('structure_survey');
    expect(decl.parameters.properties.godview).toMatchObject({
      type: 'object',
      description: expect.stringContaining('camera_at'),
    });
    expect(JSON.stringify(decl.parameters).length).toBeLessThan(570);
  });

  it('captures once, reuses within 24 blocks with 0 screenshots, and refreshes on force or drift', async () => {
    const world = new SubmapTestWorld();
    const h = methodHarness('1.21.11', () => world);
    const detach = world.attachViewer();
    try {
      const reviewTool = world.tools().find(t => t.name === 'mc_review_view')!;
      const ctx = { role: 'test', log: h.host.log };

      // Put bot in water with dry shore 6 blocks to the East (+X)
      h.bot.entity.position = new Vec3(0.5, 63, 0.5);
      h.bot.entity.yaw = -Math.PI / 2; // facing East (+X)
      for (let x = -2; x <= 5; x++) {
        h.set(x, 62, 0, 'water');
        h.set(x, 63, 0, 'water');
      }
      h.set(0, 61, 0, 'water');
      h.set(0, 60, 0, 'stone');
      h.set(0, 68, 0, 'air');
      h.set(6, 62, 0, 'sand');
      h.set(6, 63, 0, 'air');
      h.set(6, 64, 0, 'air');
      h.set(6, 65, 0, 'air');

      capture.mockImplementation(async () => {
        const p = h.bot.entity.position;
        return mockSubmapCapture([p.x, p.y, p.z]);
      });

      // 1) First call captures submap#1 with water medium, player eyeHeight, and East shore badge
      const first = await reviewTool.handler({ mode: 'submap', focus: '确认登岸方向' }, ctx);
      expect(first.failed).toBeUndefined();
      expect(first.blobs).toHaveLength(1);
      expect(first.text).toContain('周围环视印象 #1');
      expect(first.text).toContain('关注：确认登岸方向');
      expect(capture).toHaveBeenCalledTimes(1);
      const firstOpts = capture.mock.calls[0]![0];
      expect(firstOpts.mode).toBe('submap');
      expect(firstOpts.submap?.fov).toBe(108);
      expect(firstOpts.submap?.eyeHeight).toBe(1.62);
      expect(firstOpts.submap?.hud).toMatchObject({ worldKey: 'minecraft:overworld', worldRevision: 1, sampledAtPosition: [0.5, 63, 0.5] });
      expect(firstOpts.submap?.hud?.medium).toBe('水面');
      expect(firstOpts.submap?.hud?.timeLight).toBeTruthy();
      expect(firstOpts.submap?.hud?.clearances?.east).toContain('岸6m');
      expect(firstOpts.submap?.hud?.clearances?.up).toBeTruthy();
      expect(firstOpts.submap?.hud?.clearances?.down).toContain('水深3m');
      expect(firstOpts.submap?.hud?.sectors?.up).toBeTruthy();
      expect(firstOpts.submap?.hud?.sectors?.down).toBeTruthy();

      // 2) Move only 6 blocks -> keyframe reused, 0 screenshots, 0 blobs
      h.bot.entity.position = new Vec3(6.5, 63, 0.5);
      const second = await reviewTool.handler({ mode: 'submap' }, ctx);
      expect(second.failed).toBeUndefined();
      expect(second.blobs).toBeUndefined();
      expect(second.text).toContain('周围环视印象复用 #1');
      expect(capture).toHaveBeenCalledTimes(1);

      // 3) force_image: true -> forces fresh capture submap#2
      const third = await reviewTool.handler({ mode: 'submap', force_image: true }, ctx);
      expect(third.blobs).toHaveLength(1);
      expect(third.text).toContain('周围环视印象 #2');
      expect(capture).toHaveBeenCalledTimes(2);

      // 4) Drift 30 blocks away -> auto-refreshes submap#3
      h.bot.entity.position = new Vec3(36.5, 63, 0.5);
      const fourth = await reviewTool.handler({ mode: 'submap' }, ctx);
      expect(fourth.blobs).toHaveLength(1);
      expect(fourth.text).toContain('周围环视印象 #3');
      expect(capture).toHaveBeenCalledTimes(3);

      // Even a forced capture must reject an embedded eye and never use an old-world image.
      h.set(36, 64, 0, 'stone');
      const buried = await reviewTool.handler({ mode: 'submap', force_image: true }, ctx);
      expect(buried.meta?.visualPreflight).toMatchObject({ reason: 'eye-inside-opaque-block' });
      expect(capture).toHaveBeenCalledTimes(3);
      h.set(36, 64, 0, 'air');
      capture.mockImplementationOnce(async () => {
        h.bot._client.emit('respawn', { worldState: { name: 'minecraft:world_new' } });
        return mockSubmapCapture([36.5, 63, 0.5]);
      });
      const stale = await reviewTool.handler({ mode: 'submap', force_image: true }, ctx);
      expect(stale.failed).toBe(true);
      expect(stale.blobs).toBeUndefined();
      const fresh = await reviewTool.handler({ mode: 'submap' }, ctx);
      expect(fresh.blobs).toHaveLength(1);
      expect(fresh.text).toContain('minecraft:world_new');
    } finally {
      h.close();
      detach();
    }
  });

  it('answers cached reviews inline while preserving in-flight IDs and promised terminal events', async () => {
    const world = new SubmapTestWorld();
    const h = methodHarness('1.21.11', () => world);
    const detach = world.attachViewer();
    let finish!: (value: string) => void;
    const review = vi.fn(() => new Promise<string>(resolve => { finish = resolve; }));
    Object.assign(h.host, { reviewMinecraftScene: review });
    const ctx = { role: 'test', log: h.host.log };
    const tool = world.tools().find(t => t.name === 'mc_review_view')!;
    const ask = (force = false) => tool.handler({ mode: 'submap', force_image: force }, ctx);
    const events = () => h.host.events.filter(e => e.type === 'minecraft.analysis');
    capture.mockImplementation(async () => mockSubmapCapture([0.5, 64, 0.5]));
    try {
      const analyze=world.tools().find(t=>t.name==='mc_analyze')!;
      const malformed = await Promise.all([
        tool.handler({mode:'godview',godview:{anchor:[1,64,2],radius:12,label:'private-label'}},ctx),
        analyze.handler({op:'view',mode:'godview',at:[1,64,2]},ctx),
      ]);
      for (const response of malformed) {
        expect(response).toMatchObject({failed:true,feedback:{outcomeKind:'fail_schema',code:'review_arguments'},
          data:{executed:false}});
        expect(response.text).toContain('anchor');
        expect(JSON.stringify(response)).not.toContain('private-label');
      }
      expect(review).not.toHaveBeenCalled();
      const first = await ask();
      expect(first.meta?.analysis).toMatchObject({ status: 'accepted' });
      await vi.waitFor(() => expect(review).toHaveBeenCalledTimes(1));
      const same=await ask();
      expect(same.meta?.analysis).toMatchObject({ jobId: (first.meta?.analysis as { jobId: string }).jobId });
      expect(same.feedback).toMatchObject({outcomeKind:'ok_reused'});
      const busy=await tool.handler({mode:'submap',focus:'a different focus'},ctx);
      expect(busy).toMatchObject({failed:true,feedback:{outcomeKind:'fail_busy',code:'analysis-busy',terminalNoRetry:true}});
      expect(review).toHaveBeenCalledTimes(1);
      finish('reviewed');
      await vi.waitFor(() => expect(events()).toHaveLength(1));
      const reused = await ask();
      expect(reused.meta?.submapReused).toMatchObject({ id: 'submap#1' });
      expect(reused.meta?.analysis).toBeUndefined();
      await new Promise(resolve => setImmediate(resolve));
      expect(events()).toHaveLength(1);
      expect(capture).toHaveBeenCalledTimes(1);
      const forced = await ask(true);
      expect(forced.meta?.analysis).toMatchObject({ status: 'accepted' });
      await vi.waitFor(() => expect(review).toHaveBeenCalledTimes(2));
      finish('fresh');
      await vi.waitFor(() => expect(events()).toHaveLength(2));
    } finally {
      finish?.('cleanup');
      h.close();
      detach();
    }
  });

  it('prompts specialist scene-model to describe submap as embodied natural perception without UI/submap jargon', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
      status: 'completed',
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '1) 站在河岸圆石旁，头顶露天。' }] }],
    }));
    const ask = createMinecraftSceneModel({
      url: 'http://127.0.0.1:9123/v1/responses',
      view: { model: 'view-model', reasoningEffort: 'low' },
      battle: { model: 'battle-model', reasoningEffort: 'low' },
    });
    const png = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 1);
    const out = await ask({ kind: 'view', png, mode: 'submap', focus: '确认登岸方向' }, new AbortController().signal);
    expect(out).toContain('河岸圆石');
    const payload = JSON.parse(fetchSpy.mock.calls[0]![1]!.body as string);
    expect(payload.input[0].content).toContain('严禁提及“submap/BEV/俯视图/六向窗/状态栏/青色箭头/虚线/截图/界面”');
    expect(payload.input[1].content[0].text).toContain('不要提图片、窗口或界面标注词');
  });

  it('does not infer a safe floor or oxygen from unknown readings', () => {
    const h = methodHarness('1.21.11', () => new SubmapTestWorld());
    try {
      h.bot.entity.position = new Vec3(0.5, 64, 0.5);
      h.bot.oxygenLevel = -1;
      expect(submapOxygen(h.bot)).toBeNull();
      h.bot.oxygenLevel = 0;
      expect(submapOxygen(h.bot)).toBe(0);
      h.set(0, 63, 0, 'lava');
      expect(submapSectorSummaries(h.bot, 65, false, []).down).not.toContain('稳固');
      h.bot.blockAt = () => null;
      expect(submapSectorSummaries(h.bot, 65, false, []).down).toBe('脚下未知');
    } finally { h.close(); }
  });

  it('resets the trail across an overworld-to-overworld transfer and drops a stale renderer frame', async () => {
    const world = new SubmapTestWorld();
    const h = methodHarness('1.21.11', () => world);
    const detach = world.attachViewer();
    try {
      const tool = world.tools().find(t => t.name === 'mc_review_view')!;
      const ask = () => tool.handler({ mode: 'submap', force_image: true }, { role: 'test', log: h.host.log });
      h.bot.entity.position = new Vec3(0.5, 64, 0.5);
      capture.mockImplementation(async () => mockSubmapCapture([h.bot.entity.position.x, 64, 0.5]));
      await ask();
      h.bot.entity.position.x += 4;
      await ask();
      expect(capture.mock.calls[1]![0].submap.hud.trail).toHaveLength(2);
      h.bot._client.emit('respawn', { worldState: { name: 'minecraft:other' } });
      const stale = mockSubmapCapture([4.5, 64, 0.5]);
      Object.assign(stale.submap!, { worldKey: 'minecraft:overworld', worldRevision: 1 });
      capture.mockResolvedValueOnce(stale);
      expect((await ask()).failed).toBe(true);
      expect(capture.mock.calls[2]![0].submap.hud.trail).toEqual([[4.5, 0.5]]);
      expect((await ask()).failed).toBeUndefined();
    } finally { detach(); h.close(); }
  });

  it('builds structured submap overlays (entities, gear, trail, sectors) strictly from visible observations', async () => {
    const world = new SubmapTestWorld();
    const h = methodHarness('1.21.11', () => world);
    const detach = world.attachViewer();
    try {
      const reviewTool = world.tools().find(t => t.name === 'mc_review_view')!;
      const ctx = { role: 'test', log: h.host.log };
      h.bot.entity.position = new Vec3(0.5, 64, 0.5);
      for (let x = -12; x <= 12; x++) {
        for (let z = -12; z <= 12; z++) {
          h.set(x, 63, z, 'grass_block');
          h.set(x, 64, z, 'air');
          h.set(x, 65, z, 'air');
          h.set(x, 66, z, 'air');
        }
      }
      // Solid stone wall at z = -4 blocking a hidden zombie behind it at z = -7
      for (let x = -2; x <= 2; x++) {
        h.set(x, 64, -4, 'stone');
        h.set(x, 65, -4, 'stone');
        h.set(x, 66, -4, 'stone');
      }
      h.bot.entities[101] = { id: 101, name: 'oak_boat', type: 'object', position: new Vec3(6.5, 64, 0.5), height: 0.6 } as never;
      h.bot.entities[102] = { id: 102, name: 'zombie', type: 'hostile', position: new Vec3(-6.5, 64, 0.5), height: 1.95 } as never;
      h.bot.entities[103] = { id: 103, name: 'zombie', type: 'hostile', position: new Vec3(0.5, 64, -7.5), height: 1.95 } as never;
      h.bot.inventory.items = () => [
        { name: 'oak_boat', count: 1 },
        { name: 'iron_pickaxe', count: 1 },
        { name: 'bread', count: 12 }, { name: 'rabbit_hide', count: 8 }, { name: 'cod_bucket', count: 1 },
      ] as never;
      h.bot.inventory.emptySlotCount = () => 18;
      capture.mockImplementation(async () => mockSubmapCapture([h.bot.entity.position.x, h.bot.entity.position.y, h.bot.entity.position.z]));

      const res = await reviewTool.handler({ mode: 'submap' }, ctx);
      expect(res.failed, res.text).toBeUndefined();
      const opts = capture.mock.calls[0]![0];
      expect(opts.submap?.fov).toBe(108);
      expect(opts.submap?.hud?.gear).toContain('船×1');
      expect(opts.submap?.hud?.gear).toContain('铁镐');
      expect(opts.submap?.hud?.gear).toContain('食12');
      expect(opts.submap?.hud?.gear).toContain('空18格');
      const labels = (opts.submap?.hud?.entities ?? []).map((e) => `${e.kind}:${e.label}:${Math.round(e.at[0])},${Math.round(e.at[2])}`);
      expect(labels).toContain('boat:船:7,1');
      expect(labels.some((l) => l.startsWith('hostile:') && l.endsWith('-6,1'))).toBe(true);
      // Hidden zombie behind stone wall at (0.5, 64, -7.5) MUST NOT leak
      expect(labels).toHaveLength(2);
      expect(submapObservedEntities(h.bot, 32, 0)).toEqual([]);
      expect(opts.submap?.hud?.sectors?.east).toContain('▲船');
      expect(opts.submap?.hud?.sectors?.west).toContain('◆');
    } finally {
      h.close();
      detach();
    }
  });
});
