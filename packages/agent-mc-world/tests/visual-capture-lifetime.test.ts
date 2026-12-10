import type { Browser } from 'playwright-core';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MinecraftViewCaptureManager } from '../core/visual-capture.ts';

const viewerUrl = 'http://127.0.0.1:28985/';
const png = Buffer.from('png');
const makeScreenshot = () => Promise.resolve(png);

function captureHarness(captureLane = true) {
  let captureSessions = 0;
  const captureTransitions: boolean[] = [];
  const pages: Array<{ close: ReturnType<typeof vi.fn> }> = [];
  const controls = { beforeRelease: async () => {}, renewOk: true, screenshot: makeScreenshot };
  const browserClose = vi.fn(async () => {});
  const launchBrowser = vi.fn(async () => ({
    isConnected: () => true,
    newPage: async () => {
      const page = {
        isClosed: () => false,
        goto: async () => { captureSessions++; },
        addStyleTag: async () => {},
        waitForFunction: async () => ({ jsonValue: async () => 'ready', dispose: async () => {} }),
        evaluate: async (callback: () => unknown, value?: boolean) => {
          if (value !== undefined && callback.toString().includes('__mcViewerSetPaused')) captureTransitions.push(value);
          return value === undefined ? 120 : undefined;
        },
        locator: () => ({ screenshot: controls.screenshot }),
        close: vi.fn(async () => {}),
      };
      pages.push(page);
      return page;
    },
    close: browserClose,
  } as unknown as Browser));
  const fetcher = vi.fn(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    if (String(input).endsWith('/healthz')) {
      return Response.json(captureLane ? { ok: true, maxCaptureSessions: 1, captureSessions } : { ok: true });
    }
    if (init?.method === 'DELETE') {
      await controls.beforeRelease();
      captureSessions--;
      return new Response(null, { status: 204 });
    }
    return new Response(null, { status: controls.renewOk ? 204 : 404 });
  });
  const manager = new MinecraftViewCaptureManager({ fetcher, launchBrowser });
  return { manager, fetcher, pages, launchBrowser, browserClose, controls, captureTransitions, active: () => captureSessions };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it('releases the warmed capture page on idle and reopens it in the same browser', async () => {
  const { manager, fetcher, pages, launchBrowser, browserClose, active } = captureHarness();
  try {
    await manager.warm(viewerUrl);
    expect(active()).toBe(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(pages[0].close).toHaveBeenCalledOnce();
    expect(active()).toBe(0);
    expect(browserClose).not.toHaveBeenCalled();

    fetcher.mockClear();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetcher).not.toHaveBeenCalled();
    expect(await manager.capture({ viewerUrl })).toMatchObject({ png, timings: { reusedPage: false } });
    expect(active()).toBe(1);
    expect(pages).toHaveLength(2);
    expect(launchBrowser).toHaveBeenCalledOnce();
  } finally {
    await manager.stop();
  }
  expect(browserClose).toHaveBeenCalledOnce();
  expect(active()).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});

it('resets the idle cutoff for an active capture even if a background renewal fails', async () => {
  const { manager, controls, pages, active } = captureHarness();
  const started = Promise.withResolvers<void>();
  const screenshot = Promise.withResolvers<Buffer>();
  try {
    await manager.warm(viewerUrl);
    await vi.advanceTimersByTimeAsync(9_000);
    controls.screenshot = () => {
      started.resolve();
      return screenshot.promise;
    };
    const pending = manager.capture({ viewerUrl });
    await started.promise;
    controls.renewOk = false;
    await vi.advanceTimersByTimeAsync(9_000);
    expect(pages[0].close).not.toHaveBeenCalled();
    screenshot.resolve(png);
    expect(await pending).toMatchObject({ png, timings: { reusedPage: true } });

    await vi.advanceTimersByTimeAsync(10_000);
    expect(pages[0].close).toHaveBeenCalledOnce();
    expect(active()).toBe(0);
  } finally {
    screenshot.resolve(png);
    await manager.stop();
  }
});

it('waits for an in-progress idle release before reserving a replacement capture slot', async () => {
  const { manager, controls, fetcher, pages, active } = captureHarness();
  const release = Promise.withResolvers<void>();
  try {
    await manager.warm(viewerUrl);
    controls.beforeRelease = () => release.promise;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetcher.mock.calls.at(-1)?.[1]?.method).toBe('DELETE');

    const pending = manager.capture({ viewerUrl });
    await vi.advanceTimersByTimeAsync(1);
    expect(fetcher.mock.calls.at(-1)?.[1]?.method).toBe('DELETE');
    expect(pages).toHaveLength(1);
    release.resolve();
    expect(await pending).toMatchObject({ png, timings: { reusedPage: false } });
    expect(pages[0].close).toHaveBeenCalledOnce();
    expect(pages).toHaveLength(2);
    expect(active()).toBe(1);
  } finally {
    release.resolve();
    await manager.stop();
  }
});

it('pauses warmed capture rendering and wakes only a reused dedicated photo page', async () => {
  const dedicated = captureHarness();
  const legacy = captureHarness(false);
  try {
    await dedicated.manager.capture({ viewerUrl });
    expect(dedicated.captureTransitions).toEqual([true]);
    expect(await dedicated.manager.capture({ viewerUrl })).toMatchObject({ timings: { reusedPage: true } });
    expect(dedicated.captureTransitions).toEqual([true, false, true]);
    await legacy.manager.capture({ viewerUrl });
    expect(legacy.captureTransitions).toEqual([]);
  } finally {
    await dedicated.manager.stop();
    await legacy.manager.stop();
  }
});
