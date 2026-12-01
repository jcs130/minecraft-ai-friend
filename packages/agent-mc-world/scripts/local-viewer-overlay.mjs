import { createHash } from 'node:crypto';
import { lstat, readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const hash = data => createHash('sha256').update(data).digest('hex');

/** Digest a locally prepared version directory, independent of its path or mtime. */
export async function scanViewerOverlay(directory) {
  if (!(await lstat(directory)).isDirectory()) throw new Error('Overlay must be a real directory');
  const names = [];
  async function walk(relative) {
    const entries = await readdir(join(directory, relative), { withFileTypes: true });
    for (const entry of entries) {
      const name = relative === '' ? entry.name : `${relative}/${entry.name}`;
      if (entry.isDirectory()) await walk(name);
      else if (entry.isFile()) names.push(name);
      else throw new Error(`Unsupported file in local viewer overlay: ${name}`);
    }
  }
  await walk('');
  const files = new Map();
  names.sort();
  for (let i = 0; i < names.length; i += 16) {
    const batch = await Promise.all(names.slice(i, i + 16).map(async name => [name, hash(await readFile(join(directory, name)))]));
    for (const [name, digest] of batch) files.set(name, digest);
  }
  const treeSha256 = hash([...files].map(entry => JSON.stringify(entry) + '\n').join(''));
  return { files, treeSha256 };
}

/** Lock source, browser and resource bytes together without shipping third-party game files. */
export async function verifyViewerOverlay(directory, lock) {
  const { files, treeSha256 } = await scanViewerOverlay(directory);
  if (treeSha256 !== lock.treeSha256 || files.size !== lock.fileCount) {
    throw new Error(`Local Java ${lock.version} viewer overlay does not match the locked tree`);
  }
  const manifest = JSON.parse(await readFile(join(directory, 'viewer-client.json'), 'utf8'));
  if (manifest.minecraftVersion !== lock.version || manifest.clientJarSha256 !== lock.clientJarSha256
    || manifest.browserBundleSha256 !== files.get('dist/modern-viewer.js')
    || manifest.mesherSha256 !== files.get('public/mesher.js')) {
    throw new Error(`Local Java ${lock.version} viewer metadata does not match its browser, mesher or client jar`);
  }
  for (const [name, expected] of [
    ['dist/modern-viewer.js', lock.browserBundleSha256], ['public/mesher.js', lock.mesherSha256],
    ['public/viewer-content.json', lock.viewerContentSha256],
    ['public/text-display-font.json', lock.fontManifestSha256],
    ['public/sounds/manifest.json', lock.audioManifestSha256],
  ]) {
    if (expected && expected !== files.get(name)) throw new Error(`Local viewer hash mismatch: ${name}`);
  }
  return { version: lock.version, treeSha256, fileCount: files.size };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [version, directory] = process.argv.slice(2);
  if (!version || !directory) throw new Error('Usage: node scripts/local-viewer-overlay.mjs <version> <version-directory>');
  const config = JSON.parse(await readFile(new URL('../release-sources.json', import.meta.url), 'utf8'));
  const lock = config.viewer.localVersionOverlays?.find(overlay => overlay.version === version);
  if (!lock) throw new Error(`No verified local viewer overlay locked for Java ${version}`);
  console.log(JSON.stringify(await verifyViewerOverlay(resolve(directory), lock)));
}
