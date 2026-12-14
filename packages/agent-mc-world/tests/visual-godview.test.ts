import { describe, it, expect, vi, afterEach } from 'vitest';
import { godViewArgumentError, normalizeGodViewInput, serializeBlueprintForGodView } from '../core/visual-godview.ts';
import { AgentViewGallery } from '../core/viewer-agent-views.ts';
import { visualRequestError } from '../core/visual-overview.ts';
import { parseSceneReview, SCENE_REVIEW_MODES, SCENE_REVIEW_PNG_LIMIT } from '../core/analysis-jobs.ts';
import { formatPostBuildReviewHint } from '../core/blueprint-design.ts';
import { captureMinecraftView } from '../core/visual-capture.ts';
import { MinecraftWorld } from '../core/world.ts';
import { createMinecraftSceneModel } from '../src/client/scene-model.ts';

afterEach(() => vi.restoreAllMocks());

describe('pure client-side God-View architectural rendering', () => {
  it('validates godview mode and options cleanly', () => {
    expect(SCENE_REVIEW_MODES).toContain('godview');
    expect(visualRequestError({ mode: 'godview' })).toBeUndefined();
    expect(visualRequestError({ mode: 'godview', include_hud: true })).toMatch(/include_hud/);
    expect(visualRequestError({ mode: 'first', godview: { layout: 'quad' } })).toMatch(/godview 参数只用于/);
    expect(godViewArgumentError('godview', {
      bounds: [-690, 63, 422, -676, 71, 436],
      label: '白菊石堡',
      layout: 'quad',
      elevationDeg: 24,
      distance: 4,
      fov: 52,
      showBounds: true,
      focusFade: true,
    }, false)).toBeUndefined();
    expect(normalizeGodViewInput({ target: [-683, 67, 429], focus_fade: false, elevation: 10, isolate: 'ghost', isolate_margin: 4 })).toEqual({
      target: [-683, 67, 429],
      focusFade: false,
      elevationDeg: 10,
      isolate: 'ghost',
      isolateMargin: 4,
    });
    expect(godViewArgumentError('godview', { isolate: 'bad' }, false)).toMatch(/isolate/);
    expect(godViewArgumentError('godview', { isolate_margin: 99 }, false)).toMatch(/isolate_margin/);
    expect(godViewArgumentError('godview', { bounds: [10, 64, 10, 5, 70, 15] }, false)).toMatch(/边长/);
    expect(godViewArgumentError('godview', { layout: 'invalid' }, false)).toMatch(/quad/);
  });

  it('accepts godview in mc_review_view for build_critique and rejects it for structure_survey', () => {
    expect(parseSceneReview({ mode: 'godview', purpose: 'build_critique', focus: 'castle-v1' })).toEqual({
      mode: 'godview',
      purpose: 'build_critique',
      focus: 'castle-v1',
      force_image: undefined,
    });
    expect(parseSceneReview({ mode: 'godview', purpose: 'structure_survey' })).toBeNull();
  });

  it('recommends godview in post-build finish acceptance hint', () => {
    const hint = formatPostBuildReviewHint('castle-v1', { min: [-690, 63, 422], max: [-676, 71, 436] });
    expect(hint).toContain('mode:"godview"');
    expect(hint).toContain('purpose:"build_critique"');
    expect(hint).toContain('castle-v1');
  });

  function captureFixture(compare = false) {
    let navigatedUrl = '';
    let capturedInput: unknown = null;
    const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const fakePage = {
      isClosed: () => false,
      goto: async (url: string) => { navigatedUrl = url; },
      addStyleTag: async () => undefined,
      waitForFunction: async () => ({ jsonValue: async () => 'ready', dispose: async () => undefined }),
      evaluate: async (fn: unknown, arg?: unknown) => {
        if (typeof arg === 'boolean') return undefined;
        capturedInput = arg;
        return {
          png: `data:image/png;base64,${pngBase64}`,
          metadata: {
            schema: 'mc-godview/v1',
            capturedAt: '2026-12-09T07:10:00.000Z',
            dimension: 'minecraft:overworld',
            width: 1280,
            height: 720,
            layout: compare ? 'compare' : 'quad',
            ...(compare ? { hasBlueprintCompare: true } : {}),
            fov: 52,
            elevationDeg: 24,
            target: { label: '白菊石堡', bounds: [-690, 63, 422, -676, 71, 436], center: [-682.5, 67.5, 429.5], size: [15, 9, 15], explicitBounds: true },
            player: { at: [-683, 64, 429] },
            coverage: { meshed: 4, total: 4 },
            panels: [{ id: 'se', kind: 'perspective', label: '东南 SE', azimuthDeg: 45, elevationDeg: 34, distance: 26, viewport: { x: 0, y: 34, width: 574, height: 305 } }],
            source: 'client-loaded-world',
            layers: 'full-3d-exterior',
          },
        };
      },
      close: async () => undefined,
    };
    const fakeBrowser = {
      isConnected: () => true,
      newPage: async () => fakePage,
      close: async () => undefined,
    };
    const dependencies = {
      fetcher: (async () => ({
        ok: true,
        status: 200,
        json: async () => ({ ok: true, version: '1.21.11', viewers: 1, captureSessions: 0, maxCaptureSessions: 1 }),
      })) as unknown as typeof fetch,
      launchBrowser: async () => fakeBrowser as never,
    };
    return { dependencies, url: () => navigatedUrl, input: () => capturedInput };
  }

  it('captures godview through __mcGodViewCapture on the private capture lane', async () => {
    const fixture = captureFixture();
    const res = await captureMinecraftView({
      viewerUrl: 'http://127.0.0.1:7793',
      mode: 'godview',
      sampleGodView: () => ({ bounds: [-690, 63, 422, -676, 71, 436], label: '白菊石堡', layout: 'quad' }),
    }, fixture.dependencies);
    expect(fixture.url()).toBe('http://127.0.0.1:7793/third/?photo=1&distance=4&clean=1');
    expect(fixture.input()).toMatchObject({ label: '白菊石堡' });
    expect(res.mode).toBe('godview');
    expect(res.width).toBe(1280);
    expect(res.height).toBe(720);
    expect(res.godview?.schema).toBe('mc-godview/v1');
    expect(res.godview?.target.label).toBe('白菊石堡');
    expect(res.png.byteLength).toBeGreaterThan(0);
  });

  it('resolves blueprint and anchor in the world and sends only canonical camera keys and nested preview to the viewer', async () => {
    const anchor = [3, 63, 4] as [number, number, number];
    const bot = { entity: { position: { x: 1, y: 64, z: 1 } }, game: { dimension: 'overworld' } };
    const world = Object.assign(Object.create(MinecraftWorld.prototype), {
      blueprints: {
        get: (key: string) => key === 'hut' ? { key, blueprint: { size_xyz: [1, 1, 1], layers: [[['minecraft:stone']]] } } : null,
        binding: () => ({ anchor: [0, 62, 0] }),
      },
      viewerBuildingCatalog: vi.fn(() => [{ key: 'other', name: 'neighbour', bounds: [1, 62, 2, 2, 63, 3] }]),
    });
    const options = {
      viewerUrl: 'http://127.0.0.1:7793', mode: 'godview' as const,
      godview: { blueprint: 'hut', anchor },
      sampleGodView: () => world.buildGodViewOptions(bot, '', 'quad', { blueprint: 'hut', anchor }).options,
    };
    const fixture = captureFixture(true);
    const result = await captureMinecraftView(options, fixture.dependencies);
    expect(result.godview?.hasBlueprintCompare).toBe(true);
    expect(fixture.input()).toEqual({
      width: 1280, height: 720, bounds: [...anchor, ...anchor], dimension: 'overworld', layout: 'compare',
      label: 'hut', showPlayer: true, showBounds: true, blueprintPreview: expect.objectContaining({ anchor, size: [1, 1, 1] }),
    });
    const aliases = captureFixture(true);
    await captureMinecraftView({ ...options, godview: { key: 'hut', at: anchor, show_player: true } as any }, aliases.dependencies);
    expect(aliases.input()).toEqual(fixture.input());
    await expect(captureMinecraftView(options, captureFixture().dependencies)).rejects.toThrow(/未生成蓝图对比/);
    await expect(captureMinecraftView({ ...options, sampleGodView: undefined }, captureFixture().dependencies)).rejects.toThrow(/尚未解析蓝图/);
    expect(() => world.buildGodViewOptions(bot, '', 'quad', { blueprint: 'missing', anchor })).toThrow(/无法解析指定蓝图/);
    expect(world.viewerBuildingCatalog).not.toHaveBeenCalled();
  });

  it('allows up to 2 MiB PNGs for godview scene-model critiques while keeping 1 MiB for standard views', async () => {
    let capturedBody: { input?: Array<{ role: string; content: unknown }> } | null = null;
    vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: { body?: string }) => {
      capturedBody = init?.body ? JSON.parse(init.body) : null;
      return new Response(JSON.stringify({
        status: 'completed',
        output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '四向检查完成：上方存在木台遮挡。' }] }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }));
    const ask = createMinecraftSceneModel({
      url: 'http://127.0.0.1:9123/v1/responses',
      view: { model: 'view-model', reasoningEffort: 'low' },
      battle: { model: 'battle-model' },
    });
    const png = new Uint8Array(SCENE_REVIEW_PNG_LIMIT + 300_000);
    png.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
    const signal = new AbortController().signal;

    // Standard first-person view rejects > 1 MiB
    await expect(ask({ kind: 'view', mode: 'first', png }, signal)).rejects.toThrow('需要最多 1 MiB');

    // God-View accepts 1.3 MiB composite and uses architectural aerial critique prompt
    const text = await ask({ kind: 'view', mode: 'godview', purpose: 'build_critique', png, focus: '白菊石堡' }, signal);
    expect(text).toContain('四向检查完成');
    const systemText = String(capturedBody?.input?.[0]?.content ?? '');
    expect(systemText).toContain('上帝视角');
    expect(systemText).toContain('金色地基轮廓框');

    // Free drone mode uses targeted drone reconnaissance prompt and supports camera_at normalization
    const norm = normalizeGodViewInput({ target: [-683, 67, 429], camera_at: [-668, 76, 444], fov: 56 });
    expect(norm).toEqual({ target: [-683, 67, 429], cameraAt: [-668, 76, 444], fov: 56 });
    const parsedReview = parseSceneReview({
      focus: '观察东墙入口',
      godview: { target: [-683, 67, 429], camera_at: [-668, 76, 444] },
    });
    expect(parsedReview?.mode).toBe('godview');
    expect(parsedReview?.godview?.cameraAt).toEqual([-668, 76, 444]);

    const droneText = await ask({
      kind: 'view',
      mode: 'godview',
      purpose: 'general',
      png,
      focus: '远处平地侦察',
      drone: { cameraMode: 'drone', target: [-650, 68, 410], cameraAt: [-662, 78, 422] },
    }, signal);
    expect(droneText).toContain('四向检查完成');
    expect(String(capturedBody?.input?.[0]?.content ?? '')).toContain('虚拟无人机视角');

    // AgentViewGallery tracks live VLM review status/text and triggers onChange callbacks
    let updates = 0;
    const gallery = new AgentViewGallery(8, 32 * 1024 * 1024, () => { updates += 1; });
    const frameId = gallery.add({
      png, capturedAt: '2026-12-09T08:20:00.000Z', mode: 'godview', width: 960, height: 540,
      dimension: 'overworld', position: { x: -683, y: 65, z: 429 }, focus: '东墙侦察',
      target: [-683, 67, 429], cameraAt: [-668, 76, 444], layout: 'hero',
    });
    expect(frameId).toBeTruthy();
    gallery.setReview(frameId!, { status: 'pending' });
    gallery.setReview(frameId!, { status: 'completed', text: '东墙门口有两根丛林树干阻挡。' });
    expect(updates).toBe(3);
    const [listed] = gallery.list();
    expect(listed.reviewStatus).toBe('completed');
    expect(listed.reviewText).toContain('东墙门口有两根丛林树干阻挡');
    expect(listed.cameraAt).toEqual([-668, 76, 444]);
  });

  it('serializes bound blueprints for side-by-side compare godview and grounds VLM prompts with design vs actual instructions', async () => {
    const bp = {
      size_xyz: [8, 8, 8] as [number, number, number],
      site_mode: 'new' as const,
      layers: Array.from({ length: 8 }, (_, y) =>
        Array.from({ length: 8 }, (_, z) =>
          Array.from({ length: 8 }, (_, x) => {
            if (y === 0) return 'minecraft:cobblestone';
            if (y <= 5 && (x === 0 || x === 7 || z === 0 || z === 7)) return 'minecraft:cobblestone';
            if (y === 5 && x >= 2 && x <= 5 && z >= 2 && z <= 5) return 'minecraft:oak_planks';
            if (y === 6 && (x === 0 || x === 7 || z === 0 || z === 7) && (x + z) % 2 === 0) return 'minecraft:cobblestone_wall[east=none,north=none,south=none,up=true,waterlogged=false,west=none]';
            return 'minecraft:air';
          }))),
    };
    const serialized = serializeBlueprintForGodView(bp, [-646, 76, 405], 'castle-keep-v3');
    expect(serialized).not.toBeNull();
    expect(serialized!.preview.anchor).toEqual([-646, 76, 405]);
    expect(serialized!.preview.size).toEqual([8, 8, 8]);
    expect(serialized!.preview.voxels.length % 4).toBe(0);
    expect(serialized!.preview.voxels.length / 4).toBeGreaterThan(100);
    expect(serialized!.summary).toContain('castle-keep-v3');
    expect(serialized!.summary).toContain('平顶/垛口平台');
    expect(serialized!.summary).toContain('设计未含');
    expect(normalizeGodViewInput({ layout: 'compare' })).toEqual({ layout: 'compare' });

    let capturedBody: { input?: Array<{ role: string; content: unknown }> } | null = null;
    vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: { body?: string }) => {
      capturedBody = init?.body ? JSON.parse(init.body) : null;
      return new Response(JSON.stringify({
        status: 'completed',
        output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '左右对比确认：平顶垛口与设计图一致，仅外围树冠需清理。' }] }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }));
    const ask = createMinecraftSceneModel({
      url: 'http://127.0.0.1:9123/v1/responses',
      view: { model: 'view-model' },
      battle: { model: 'battle-model' },
    });
    const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
    const text = await ask({
      kind: 'view',
      mode: 'godview',
      purpose: 'build_critique',
      png,
      focus: 'castle-keep-v3',
      drone: {
        cameraMode: 'orbit',
        layout: 'compare',
        hasBlueprintCompare: true,
        blueprintSummary: serialized!.summary,
        target: [-642, 80, 409],
      },
    }, new AbortController().signal);
    expect(text).toContain('左右对比确认');
    const systemText = String(capturedBody?.input?.[0]?.content ?? '');
    expect(systemText).toContain('蓝图设计 vs 现场实景');
    expect(systemText).toContain('以左列设计图为参照');
    const userItems = capturedBody?.input?.[1]?.content as Array<{ text?: string }>;
    expect(userItems?.[0]?.text).toContain('左列「蓝图 3D 设计图」与右列「同机位现场实景」');
    expect(userItems?.[0]?.text).toContain('平顶/垛口平台');
  });
});
