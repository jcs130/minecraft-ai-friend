import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { scanViewerOverlay, verifyViewerOverlay } from '../scripts/local-viewer-overlay.mjs';

const workspaces: string[] = [];
afterEach(async () => {
  for (const dir of workspaces.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function fixture({ manifestOverride = {} } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'local-viewer-overlay-'));
  workspaces.push(dir);
  await mkdir(join(dir, 'dist'));
  await mkdir(join(dir, 'public'));
  await writeFile(join(dir, 'dist/modern-viewer.js'), 'browser fixture');
  await writeFile(join(dir, 'public/mesher.js'), 'mesher fixture');
  const { files } = await scanViewerOverlay(dir);
  const clientJarSha256 = 'b'.repeat(64);
  await writeFile(join(dir, 'viewer-client.json'), JSON.stringify({
    minecraftVersion: '1.21.11', clientJarSha256,
    browserBundleSha256: files.get('dist/modern-viewer.js'), mesherSha256: files.get('public/mesher.js'),
    ...manifestOverride,
  }));
  const { files: complete, treeSha256 } = await scanViewerOverlay(dir);
  return { dir, lock: { version: '1.21.11', clientJarSha256, fileCount: complete.size, treeSha256 } };
}

it('verifies the same prepared files independently of their storage directory', async () => {
  const first = await fixture(), second = await fixture();
  expect(second.dir).not.toBe(first.dir);
  expect(await verifyViewerOverlay(second.dir, first.lock)).toEqual({
    version: '1.21.11', fileCount: 3, treeSha256: first.lock.treeSha256,
  });
});

it('rejects a modified file even when the manifest is intact', async () => {
  const { dir, lock } = await fixture();
  await writeFile(join(dir, 'public/mesher.js'), 'changed bytes');
  await expect(verifyViewerOverlay(dir, lock)).rejects.toThrow('does not match the locked tree');
});

it('rejects a matched tree whose manifest describes a different browser bundle', async () => {
  const { dir, lock } = await fixture({ manifestOverride: { browserBundleSha256: 'not-native' } });
  await expect(verifyViewerOverlay(dir, lock)).rejects.toThrow('metadata does not match');
});
