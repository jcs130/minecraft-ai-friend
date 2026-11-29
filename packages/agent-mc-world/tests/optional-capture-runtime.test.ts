import { afterEach, expect, it, vi } from 'vitest';
import { MinecraftWorld, MINECRAFT_CLIENT_DEFAULTS } from '../src/extension.ts';
import { closeMinecraftViewCapture, MinecraftViewCaptureManager } from '../core/visual-capture.ts';

const { loadBrowser, launch } = vi.hoisted(() => ({
  loadBrowser: vi.fn(),
  launch: vi.fn(async () => { throw Error('test browser'); }),
}));
vi.mock('playwright-core', () => {
  loadBrowser();
  return { chromium: { launch } };
});
afterEach(() => vi.unstubAllEnvs());

it('loads the browser only for an admitted capture, including via the World export', async () => {
  new MinecraftWorld({ cfg: structuredClone(MINECRAFT_CLIENT_DEFAULTS) });
  await closeMinecraftViewCapture();
  expect(loadBrowser).not.toHaveBeenCalled();

  let available = false;
  const manager = new MinecraftViewCaptureManager({
    fetcher: async () => Response.json({ ok: available }),
  });
  const request = { viewerUrl: 'http://127.0.0.1:28985/', mode: 'first' } as const;
  try {
    await expect(manager.capture(request)).rejects.toMatchObject({ code: 'unavailable' });
    expect(loadBrowser).not.toHaveBeenCalled();
    available = true;
    vi.stubEnv('AGENT_MC_BROWSER_EXECUTABLE', process.execPath);
    await expect(manager.capture(request)).rejects.toMatchObject({ code: 'browser', cause: { message: 'test browser' } });
    expect(loadBrowser).toHaveBeenCalledOnce();
    expect(launch).toHaveBeenCalledOnce();
  } finally {
    await manager.stop();
  }
});
