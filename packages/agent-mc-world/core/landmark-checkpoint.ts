import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { normalizeDimension } from './escape.ts';
import { gameMemoryScopeKey, type GameMemoryScope } from './game-memory.ts';
import { MAP_SLOTS, parseMap, type MinecraftMark } from './landmarks.ts';

const MAX_BYTES = 128 * 1024;
const MAX_AGE_MS = 24 * 3600_000;

// An unobserved world and an approximate dimension type are not persistent identities.
function nativeMap(scope: GameMemoryScope): string | undefined {
  if (!scope.account?.trim() || scope.account.endsWith(':') || !scope.agent?.trim()) return;
  let pair: unknown;
  try { pair = JSON.parse(scope.realm); } catch { return; }
  if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== 'string' || !pair[0].trim()) return;
  const world = pair[1];
  if (Array.isArray(world) && world.length === 2 && world[0] === 'vanilla-world'
    && typeof world[1] === 'string' && /^[^\s\u0000-\u001f\u007f]{1,256}$/u.test(world[1])) {
    return normalizeDimension(world[1]);
  }
}

function checkedList(input: unknown, dimension: string, now: number): MinecraftMark[] {
  if (!Array.isArray(input) || input.length > MAP_SLOTS) throw Error('Invalid landmark table');
  const names = new Set<string>();
  const result: MinecraftMark[] = [];
  for (const raw of input) {
    const op = parseMap({set:raw}, dimension);
    if ('error' in op || op.kind !== 'set' || !raw || Array.isArray(raw)) throw Error('Invalid landmark');
    const [m] = op.marks;
    if (!m || m.dimension !== dimension || raw.dimension !== dimension || m.name !== raw.name ||
      m.name.length > 120 || (m.note?.length ?? 0) > 512 || m.note !== raw.note || m.radius !== raw.radius ||
      names.has(m.name) || !m.pos.every((v,i) => Math.abs(v) <= 30_000_000 && v === raw.pos[i]) ||
      !Number.isSafeInteger(raw.at) || raw.at < 1 || raw.at > now) throw Error('Invalid landmark fields');
    names.add(m.name);
    if (now - raw.at < MAX_AGE_MS) result.push({...m,at:raw.at});
  }
  return result;
}

/** Short restart window for explicitly registered locations. No route, evidence or action is restored.
 * Each position expires from its original observation even when renamed or saved beside a new one. */
export class LandmarkCheckpointBook {
  private readonly invalid = new Set<string>();
  constructor(private readonly directory: string) {}
  supports(scope: GameMemoryScope): boolean { return !!nativeMap(scope); }

  load(scope: GameMemoryScope, now = Date.now()): MinecraftMark[] {
    const dimension = nativeMap(scope);
    if (!dimension) return [];
    const key = gameMemoryScopeKey(scope), file = join(this.directory, key + '.json');
    try {
      if (statSync(file).size > MAX_BYTES) throw Error('Oversize landmark checkpoint');
      const data = JSON.parse(readFileSync(file, 'utf8'));
      if (data?.version !== 1 || data.scopeKey !== key) throw Error('Landmark scope mismatch');
      return checkedList(data.list, dimension, now);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
      this.invalid.add(key);
      throw e;
    }
  }

  save(scope: GameMemoryScope, list: readonly MinecraftMark[], now = Date.now()): void {
    const dimension = nativeMap(scope);
    if (!dimension) throw Error('Landmarks require a confirmed native world');
    const key = gameMemoryScopeKey(scope);
    if (this.invalid.has(key)) throw Error('Invalid landmark checkpoint kept for repair');
    const recent = checkedList(list.filter(m => m.dimension === dimension), dimension, now);
    const data = JSON.stringify({version:1, scopeKey:key, list:recent});
    if (Buffer.byteLength(data) > MAX_BYTES) throw Error('Oversize landmark checkpoint');
    mkdirSync(this.directory, {recursive:true});
    const file = join(this.directory, key + '.json'), temp = file + '.' + randomUUID() + '.tmp';
    try { writeFileSync(temp, data, {mode:0o600,flag:'wx'}); renameSync(temp,file); }
    finally { try { unlinkSync(temp); } catch { /* Already renamed */ } }
  }

  clear(): void {
    let files: string[];
    try { files = readdirSync(this.directory); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; files = []; }
    for (const file of files) if (/^[0-9a-f]{64}\.json$/.test(file)) unlinkSync(join(this.directory,file));
    this.invalid.clear();
  }
}
