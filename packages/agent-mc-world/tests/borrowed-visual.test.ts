import type { Bot } from 'mineflayer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createBorrowedVisual, type BorrowedVisualContext } from '../core/borrowed-visual.ts';
import { captureMinecraftView, VisualCaptureError } from '../core/visual-capture.ts';
import { methodHarness } from './method-harness.ts';

vi.mock('../core/visual-capture.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../core/visual-capture.ts')>(),
  captureMinecraftView: vi.fn(),
}));

const capture = vi.mocked(captureMinecraftView);
const viewerUrl = 'http://127.0.0.1:28985';
const frame = {
  mode: 'first', png: Buffer.from('frame'), width: 640, height: 360,
  capturedAt: '2026-11-30T13:00:00.000Z', includesHud: false,
} as const;
let h: ReturnType<typeof methodHarness>;
let current: BorrowedVisualContext | null;
let imageCapable: boolean;

beforeEach(() => {
  h = methodHarness('1.21.11');
  current = { bot: h.bot as unknown as Bot, viewerUrl, scope: 'generation:1/world:overworld/revision:7' };
  imageCapable = true;
  capture.mockReset().mockResolvedValue(frame);
});
afterEach(() => h.close());

function visual() {
  return createBorrowedVisual({ current: () => current, acceptsImage: () => imageCapable });
}

it('only uses the connected viewer and returns a bounded first-person PNG and timestamped readout', async () => {
  const result = await visual().capture();
  expect(capture).toHaveBeenCalledWith({
    viewerUrl, mode: 'first', width: 640, height: 360, includeHud: false, signal: expect.any(AbortSignal),
  });
  expect(result).toMatchObject({
    status: 'captured', png: frame.png, readout: {
      capturedAt: frame.capturedAt, observedAt: expect.any(String), width: 640, height: 360,
      scope: current!.scope, position: [h.bot.entity.position.x, h.bot.entity.position.y, h.bot.entity.position.z], displacement: 0,
    },
  });
});

it('does not create a render request for unsupported models, disconnected views or cancelled callers', async () => {
  const port = visual();
  imageCapable = false;
  expect(await port.capture()).toMatchObject({ status: 'skipped', reason: 'unsupported-image' });
  imageCapable = true;
  current = null;
  expect(await port.capture()).toMatchObject({ status: 'failed', reason: 'disconnected' });
  expect(await port.capture({ signal: AbortSignal.abort() })).toMatchObject({ status: 'failed', reason: 'cancelled' });
  expect(capture).not.toHaveBeenCalled();
});

it('uses voxel rays for a blocked first-person view and allows a deliberate wall close-up', async () => {
  const port = visual();
  for (let x = -3; x <= 3; x++) for (let y = 62; y <= 69; y++) h.set(x, y, -1, 'stone');
  expect(await port.capture()).toMatchObject({ status: 'skipped', reason: 'near-wall', text: expect.stringContaining('stone') });
  expect(capture).not.toHaveBeenCalled();
  expect(await port.capture({ forceImage: true })).toMatchObject({ status: 'captured' });
});

it('drops the image when the current native world revision or model capability changes during capture', async () => {
  const port = visual();
  capture.mockImplementationOnce(async () => {
    current = { ...current!, scope: 'generation:1/world:overworld/revision:8' };
    return frame;
  }).mockImplementationOnce(async () => {
    imageCapable = false;
    return frame;
  });
  expect(await port.capture()).toMatchObject({ status: 'failed', reason: 'stale-scope' });
  expect(await port.capture()).toMatchObject({ status: 'skipped', reason: 'unsupported-image' });
});

it('keeps one capture slot until an aborted render actually returns', async () => {
  const port = visual();
  let finish: (result: typeof frame) => void = () => { throw new Error('render did not start'); };
  capture.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const pending = port.capture();
  const call = capture.mock.calls[0]?.[0];
  port.cancel();
  expect(call?.signal?.aborted).toBe(true);
  expect(await port.capture()).toMatchObject({ status: 'failed', reason: 'busy' });
  finish(frame);
  expect(await pending).toMatchObject({ status: 'failed', reason: 'cancelled' });
  expect(await port.capture()).toMatchObject({ status: 'captured' });
});

it('reports movement during the capture and distinguishes a renderer timeout', async () => {
  capture.mockImplementationOnce(async () => {
    h.bot.entity.position.x += 3;
    return frame;
  }).mockRejectedValueOnce(new VisualCaptureError('timeout', 'renderer deadline reached'));
  const port = visual();
  expect(await port.capture()).toMatchObject({
    status: 'captured', readout: { displacement: 3 }, text: expect.stringContaining('3.0 格'),
  });
  expect(await port.capture()).toMatchObject({ status: 'failed', reason: 'timeout' });
});
