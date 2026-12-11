/** Versioned client registry facts for protocol sounds addressed by numeric ID. */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { viewerVersionOrderKey } from './viewer-version.mjs';

const VERSION_RE = /^\d{1,3}\.\d{1,3}(?:\.\d{1,3})?$/;
const HOLDER_SHIFT_MIN_KEY = viewerVersionOrderKey('1.21.11');

export interface ViewerSoundRegistry { sounds?: Record<number, { name?: string }> }
export interface ViewerSoundRegistryResult {
  registry: ViewerSoundRegistry;
  source: 'exact-assets' | 'minecraft-data' | 'unavailable';
  diagnostic: string | null;
}

const EXACT_SOUND_LAYOUTS: Record<string, { count: number; clientJarSha256: string }> = {
  '26.1': {count:1902,clientJarSha256:'bc6194c61566b587f196090d730698f2191170f7580adb143e4ff839939d3840'},
  '1.20.6': { count: 1607, clientJarSha256: '02dfd345ac1ad55692d5dbc8486ac7e4fea72cd54ac494a79cd48963048e56b2' },
  '1.21.1': { count: 1611, clientJarSha256: '499f6897d1837516680f3114072d8106e11c9adcd933fe5cf051b551089b0c99' },
  '1.21.11': { count: 1838, clientJarSha256: '1473c9489ac50fda3c435049a76a70d61a10b8610db27f5ba9d8756b686cd3bd' },
};

export function validateViewerSoundRegistry(value: unknown, expectedVersion: string): ViewerSoundRegistry | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const layout = EXACT_SOUND_LAYOUTS[expectedVersion];
  if (!layout || row.schemaVersion !== 1 || row.minecraftVersion !== expectedVersion
      || row.clientJarSha256 !== layout.clientJarSha256 || !row.events || typeof row.events !== 'object'
      || Array.isArray(row.events)) return null;
  const events = row.events as Record<string, unknown>;
  if (Object.keys(events).length !== layout.count) return null;
  const sounds: NonNullable<ViewerSoundRegistry['sounds']> = {};
  const names = new Set<string>();
  for (let id = 0; id < layout.count; id++) {
    if (!Object.hasOwn(events, String(id))) return null;
    const event = events[String(id)];
    const name = event && typeof event === 'object' ? (event as Record<string, unknown>).name : undefined;
    if (typeof name !== 'string' || !/^minecraft:[a-z0-9_][a-z0-9_.-]{0,159}$/.test(name) || names.has(name)) return null;
    names.add(name); sounds[id] = { name };
  }
  return { sounds };
}

export async function loadViewerSoundRegistry(assetsDir: string, minecraftVersion: string,
  fallbackRegistry: ViewerSoundRegistry): Promise<ViewerSoundRegistryResult> {
  const versionKey = VERSION_RE.test(minecraftVersion) ? viewerVersionOrderKey(minecraftVersion) : 0;
  if (versionKey >= HOLDER_SHIFT_MIN_KEY) {
    if (EXACT_SOUND_LAYOUTS[minecraftVersion]) {
      try { const raw=await readFile(path.join(assetsDir,'public/sounds/registry.json'),'utf8');if(raw.length>1024*1024)throw Error('Registry size');const exact=validateViewerSoundRegistry(JSON.parse(raw),minecraftVersion);if(exact)return {registry:exact,source:'exact-assets',diagnostic:null}; } catch {}
    }
    // 1.21.11+ / 26.x minecraft-data snapshots store sound IDs in one-based wire-holder space.
    // minecraft-protocol registryEntryHolder has ALREADY subtracted one.
    // Do not reuse the old-version catalogue or shift twice in the packet bridge.
    const layout = EXACT_SOUND_LAYOUTS[minecraftVersion];
    if (layout) {
      const sounds: NonNullable<ViewerSoundRegistry['sounds']> = {};
      const names = new Set<string>();
      for(let id=0;id<layout.count;id++) {
        const name=fallbackRegistry.sounds?.[id+1]?.name;
        if(typeof name!=='string' || !/^[a-z0-9_.]+$/.test(name) || names.has(name))
          return {registry:{sounds:{}},source:'unavailable',diagnostic:`${minecraftVersion} minecraft-data sound holder table is invalid`};
        names.add(name);sounds[id]={name};
      }
      return {registry:{sounds},source:'minecraft-data',diagnostic:null};
    }
    // Newer 26.2/26.3+ versions without hardcoded exact counts: detect 1-based wire-holder tables dynamically.
    const rawSounds = fallbackRegistry.sounds;
    if (rawSounds && !rawSounds[0]?.name && typeof rawSounds[1]?.name === 'string') {
      const sounds: NonNullable<ViewerSoundRegistry['sounds']> = {};
      const names = new Set<string>();
      for (let id = 0; ; id++) {
        const name = rawSounds[id + 1]?.name;
        if (typeof name !== 'string') break;
        if (!/^[a-z0-9_.:-]+$/.test(name) || names.has(name)) continue;
        names.add(name);
        sounds[id] = { name };
      }
      if (names.size > 0) return { registry: { sounds }, source: 'minecraft-data', diagnostic: null };
    }
    return { registry: fallbackRegistry, source: 'minecraft-data', diagnostic: null };
  }
  if (!EXACT_SOUND_LAYOUTS[minecraftVersion]) return { registry: fallbackRegistry, source: 'minecraft-data', diagnostic: null };
  try {
    const source = await readFile(path.join(assetsDir, 'public', 'sounds', 'registry.json'), 'utf8');
    if (source.length > 1024 * 1024) throw new Error('Sound registry metadata too large');
    const value: unknown = JSON.parse(source);
    const registry = validateViewerSoundRegistry(value, minecraftVersion);
    if (registry) return { registry, source: 'exact-assets', diagnostic: null };
  } catch { /* A missing or invalid catalogue cannot supply trustworthy numeric IDs. */ }
  return { registry: { sounds: {} }, source: 'unavailable',
    diagnostic: `${minecraftVersion} 声音编号表缺失或不匹配：编号音效已停用，请从匹配的原版客户端导出声音注册表。` };
}
