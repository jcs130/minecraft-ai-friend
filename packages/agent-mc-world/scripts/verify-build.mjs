import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
const root = new URL('../', import.meta.url);
const packed = process.argv.includes('--packed');
const requireViewer = process.argv.includes('--require-viewer');
const REQUIRED_CONSOLE_FILES = ['index.html', 'console.css', 'console.js', 'metrics.html', 'metrics.css', 'metrics.js'];
const manifest = JSON.parse(await readFile(new URL('dist/build.json', root), 'utf8'));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

// Package only the canonical copies of selected experimental 26.2 JSON data.
// The tracked historical files remain reviewable. Release preparation must
// refuse to omit a historical file if its canonical copy has drifted.
if (!packed) {
  const vendor = new URL('vendor/experimental-26.2/minecraft-data/', root);
  const historical = new URL('minecraft-data/data/pc/26.2/', vendor);
  const ignore = await readFile(new URL('.npmignore', historical), 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return '';
  });
  const omitted = ignore.split(/\r?\n/u).map(line => line.trim()).filter(line => line && !line.startsWith('#'));
  for (const name of omitted) {
    if (!/^[A-Za-z][A-Za-z0-9]*\.json$/u.test(name) || name === 'protocol.json') {
      throw new Error('Unexpected historical 26.2 package exclusion: ' + name);
    }
    const old = await readFile(new URL(name, historical));
    const overlay = await readFile(new URL('overlay/pc/26.2/' + name, vendor));
    if (!old.equals(overlay)) throw new Error('Historical 26.2 package exclusion differs from canonical overlay: ' + name);
  }
}
// Source builds verify every input and both generated copies. Installed npm
// consumers also verify every declared source input, alongside the shipped
// runtime, without requiring an omitted third-party build archive.
const shipped = manifest.files.filter(entry => /^dist\/(?:runtime\/|monitor\/)/.test(entry.file));
for (const entry of packed ? [...shipped, ...manifest.sourceFiles] : [...manifest.sourceFiles, ...manifest.files]) {
  if (entry.file.includes('..') || entry.file.startsWith('/')) throw new Error('Invalid build path');
  if (hash(await readFile(new URL(entry.file, root))) !== entry.sha256) throw new Error('Build differs from source: ' + entry.file);
}
const sources=JSON.parse(await readFile(new URL('release-sources.json',root),'utf8'));
if (!packed && manifest.viewer.included !== false) {
  if(hash(await readFile(new URL(sources.viewer.artifact,root)))!==sources.viewer.sha256)throw new Error('Viewer input hash mismatch');
} else if (manifest.viewer.included === false && manifest.files.some(entry => /^dist\/(?:runtime\/dist\/)?(?:viewer|client-console|monitor)\//.test(entry.file))) {
  throw new Error('Viewer assets leaked into an engine-only build');
}
if (requireViewer) {
  if (manifest.viewer?.included !== true) {
    throw new Error('Viewer assets are required for this release build (manifest.viewer.included !== true). Run scripts/prepare-viewer.mjs and npm run build:release.');
  }
  const manifestedFiles = new Set(manifest.files.map(entry => entry.file));
  for (const name of REQUIRED_CONSOLE_FILES) {
    const file = `dist/runtime/dist/client-console/${name}`;
    if (!manifestedFiles.has(file)) {
      throw new Error(`Viewer web console asset missing from build manifest: ${file}`);
    }
    await readFile(new URL(file, root));
  }
  const viewerDirEntries = await readdir(new URL('dist/runtime/dist/viewer', root));
  if (viewerDirEntries.length === 0 || !manifest.files.some(entry => entry.file.startsWith('dist/runtime/dist/viewer/'))) {
    throw new Error('Viewer assets directory dist/runtime/dist/viewer is empty or missing from build manifest');
  }
}
const pkg = JSON.parse(await readFile(new URL('package.json', root), 'utf8'));
if (pkg.dependencies?.cortico || pkg.devDependencies?.cortico || pkg.cortico) throw new Error('Default package must be host-independent');
if (Object.keys(pkg.exports).some(key => /cortico/i.test(key)) || manifest.files.some(entry => /adapters\/(?:cortico|minecraft)/i.test(entry.file)))
  throw new Error('Host adapter leaked into the independent core distribution');
// A declared public entry must ship both its runtime and declarations. Source
// manifests alone cannot detect a newly declared entry omitted by build inputs.
for (const [name,entry] of Object.entries(pkg.exports)) {
  for (const target of typeof entry==='string'?[entry]:Object.values(entry)) {
    if(typeof target!=='string'||!target.startsWith('./')||target.includes('..'))throw new Error('Invalid public entry '+name);
    try{await readFile(new URL(target,root));}catch{throw new Error('Missing public entry '+name+': '+target);}
  }
}
// A server/host package must consume the core; the inverse would make the
// standalone client depend on an adapter checkout again. Check shipped modules.
for (const entry of manifest.files.filter(e => /^dist\/runtime\/(?:core|src)\/.*\.(?:js|mjs)$/.test(e.file))) {
  const code = await readFile(new URL(entry.file, root), 'utf8');
  if (/(?:from\s*|import\s*\(\s*|import\s*)['"](?:agent-mc-qiandengji|cortico(?:-world-[^/'"]+)?|dsh-minecraft-agent|neko)(?:\/|['"])/i.test(code))
    throw new Error('Reverse adapter dependency in core: ' + entry.file);
  if (entry.file.startsWith('dist/runtime/core/') && /['"][^'"]*src\/decisions\//.test(code))
    throw new Error('Game process must not import host decision services: ' + entry.file);
}
const declarations = JSON.parse(await readFile(new URL('dist/types/manifest.json', root), 'utf8'));
for (const entry of declarations.files) {
  const bytes = await readFile(new URL('dist/types/' + entry.file, root));
  if (hash(bytes) !== entry.sha256 || /(?:from|import)\s*\(?\s*['"](?:cortico|neko)(?:\/|['"])/i.test(bytes.toString()))
    throw new Error('Public declaration dependency/hash violation: ' + entry.file);
}
const sdk = await import(new URL(pkg.exports['.'].default, root));
if (typeof sdk.MinecraftAgentClient !== 'function' || sdk.PROTOCOL !== 'agent-mc/v1' || 'MC' in sdk)
  throw new Error('The default export must be the neutral SDK');
console.log(packed ? 'Complete packed runtime, public declarations and default entry verified.' : 'Source, runtime, public declarations and default entry verified.');
