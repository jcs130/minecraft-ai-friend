import { describe, it, expect, vi, afterEach } from 'vitest';
import { godViewArgumentError, normalizeGodViewInput } from '../core/visual-godview.ts';
import { AgentViewGallery } from '../core/viewer-agent-views.ts';
import { visualRequestError } from '../core/visual-overview.ts';
import { parseSceneReview, SCENE_REVIEW_MODES, SCENE_REVIEW_PNG_LIMIT } from '../core/analysis-jobs.ts';
import { formatPostBuildReviewHint } from '../core/blueprint-design.ts';
import { captureMinecraftView } from '../core/visual-capture.ts';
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
    expect(normalizeGodViewInput({ target: [-683, 67, 429], focus_fade: false, elevation: 10 })).toEqual({
      target: [-683, 67, 429],
      focusFade: false,
      elevationDeg: 10,
    });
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

  it('captures godview through __mcGodViewCapture on the private capture lane', async () => {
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
            layout: 'quad',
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
    const res = await captureMinecraftView({
      viewerUrl: 'http://127.0.0.1:7793',
      mode: 'godview',
      sampleGodView: () => ({ bounds: [-690, 63, 422, -676, 71, 436], label: '白菊石堡', layout: 'quad' }),
    }, {
      fetcher: (async () => ({
        ok: true,
        status: 200,
        json: async () => ({ ok: true, version: '1.21.11', viewers: 1, captureSessions: 0, maxCaptureSessions: 1 }),
      })) as unknown as typeof fetch,
      launchBrowser: async () => fakeBrowser as never,
    });
    expect(navigatedUrl).toBe('http://127.0.0.1:7793/third/?photo=1&distance=4&clean=1');
    expect((capturedInput as Record<string, unknown>).label).toBe('白菊石堡');
    expect(res.mode).toBe('godview');
    expect(res.width).toBe(1280);
    expect(res.height).toBe(720);
    expect(res.godview?.schema).toBe('mc-godview/v1');
    expect(res.godview?.target.label).toBe('白菊石堡');
    expect(res.png.byteLength).toBeGreaterThan(0);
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
});
