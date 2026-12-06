/** Local redundancy metadata. These receipts/caches never replace the versioned notebook. */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { GameMemoryConfig } from './game-memory-service.ts';
import { artifactRef, type ArtifactRef } from './game-memory-learning-contract.ts';

export const memoryHash = (value: string) => createHash('sha256').update(value).digest('hex');
export const canonicalMemoryJson = (value: unknown): string => JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item);
export function memoryTarget(cfg: GameMemoryConfig, scope: string): string {
  return memoryHash(canonicalMemoryJson([scope, cfg.mode, cfg.provider, cfg.endpoint.replace(/\/$/, ''), cfg.model,
    cfg.libraryId, cfg.projectId, cfg.scopeId]));
}
export function memoryKnowledgeBinding(cfg: GameMemoryConfig, scope: string): string {
  return memoryHash(canonicalMemoryJson([cfg.provider, new URL(cfg.endpoint).href.replace(/\/$/, ''), cfg.provider === 'powercontext' ? cfg.scopeId : scope]));
}
function pathFor(directory: string | null, folder: string, binding: string) {
  if (!directory || !/^[a-f0-9]{64}$/.test(binding)) throw new Error('Persistent game memory storage required');
  return join(directory, folder, binding + '.json');
}
const METADATA_MAX_BYTES = 8 * 1024 * 1024;
function read(path: string): any {
  let bytes: Buffer;
  try { bytes = readFileSync(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  if (bytes.length > METADATA_MAX_BYTES) throw new Error('Memory redundancy metadata exceeds capacity; preserved');
  try { return JSON.parse(bytes.toString()); } catch { throw new Error('Invalid memory redundancy metadata; preserved'); }
}
function save(path: string, value: unknown) {
  saveJson(path, JSON.stringify(value));
}
function saveJson(path: string, body: string) {
  if (Buffer.byteLength(body) > METADATA_MAX_BYTES) throw new Error('Memory redundancy metadata exceeds capacity; preserved');
  mkdirSync(join(path, '..'), { recursive: true }); const temp = path + '.' + randomUUID() + '.tmp';
  try { writeFileSync(temp, body, { mode: 0o600, flag: 'wx' }); renameSync(temp, path); }
  finally { rmSync(temp, { force: true }); }
}

export interface ReplicaReceipt {
  revision: number; contentHash: string; at: string; status: 'unverified' | 'pending' | 'stored';
  searchVerified: boolean; eventId?: string | null;
  artifacts?: ArtifactRef[]; scopeId?: string;
  pendingCorrection?: boolean;
  nativeRevisions?: boolean;
}
const LEGACY_REPLICA_LIMIT = 2000;
const REPLICA_ID = /^[\w-]{36}$/;
// Fixed shards keep point lookups small and put an upper bound on files touched by a page lookup.
const REPLICA_SHARDS = Array.from('0123456789abcdef', prefix => prefix + '.json');
const shardFor = (id: string) => memoryHash(id)[0] + '.json';
const invalidLedger = () => new Error('Invalid replication ledger; preserve it and reconcile remote state before retrying');

type ReplicaEntries = Record<string, ReplicaReceipt>;
type ShardedReplica = { dir: string; legacyPath: string; binding: string; scope: string };
function fileIdentity(path: string) {
  const stat = statSync(path, { bigint: true });
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}
const bytesHash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const legacyChanged = () => new Error('Legacy replication ledger changed after migration; reconcile both copies before retrying');

function validReceipt(id: string, value: any): value is ReplicaReceipt {
  return REPLICA_ID.test(id) && value !== null && typeof value === 'object' && !Array.isArray(value)
    && Number.isInteger(value.revision) && value.revision >= 1
    && typeof value.contentHash === 'string' && /^[a-f0-9]{64}$/.test(value.contentHash)
    && Number.isFinite(Date.parse(value.at))
    && ['unverified', 'pending', 'stored'].includes(value.status) && typeof value.searchVerified === 'boolean'
    && (value.pendingCorrection === undefined || typeof value.pendingCorrection === 'boolean')
    && (value.nativeRevisions === undefined || typeof value.nativeRevisions === 'boolean')
    && (value.artifacts === undefined || Array.isArray(value.artifacts) && value.artifacts.length <= 100
      && value.artifacts.every((ref: unknown) => artifactRef.safeParse(ref).success));
}
function validReplicaEntries(entries: any, shard?: string): entries is ReplicaEntries {
  return entries !== null && typeof entries === 'object' && !Array.isArray(entries)
    && Object.entries(entries).every(([id, value]) => (!shard || shardFor(id) === shard) && validReceipt(id, value));
}
function nextReplicaReceipt(old: ReplicaReceipt | undefined, next: ReplicaReceipt): ReplicaReceipt | undefined {
  // A slow older request cannot overwrite a newer revision or a confirmed receipt.
  if (old && old.revision > next.revision) return undefined;
  if (old?.revision === next.revision && old.contentHash === next.contentHash
    && (old.searchVerified || old.status === 'stored') && !next.searchVerified) {
    // Native-Artifact reconciliation can improve an older stored receipt without claiming search.
    if (next.status !== 'stored' || next.nativeRevisions !== true || old.nativeRevisions === true) return undefined;
    return { ...next, searchVerified: old.searchVerified };
  }
  return next;
}

export class MemoryReplicaLedger {
  constructor(private readonly directory: string | null) {}

  private legacy(binding: string, scope: string): ReplicaEntries {
    const value = read(pathFor(this.directory, 'replicas', binding));
    if (value === undefined) return {};
    if (value?.version !== 1 || value.scope !== scope || !validReplicaEntries(value.entries)
      || Object.keys(value.entries).length > LEGACY_REPLICA_LIMIT) throw invalidLedger();
    return value.entries;
  }

  private sharded(binding: string, scope: string): ShardedReplica {
    const parent = dirname(pathFor(this.directory, 'replicas-v2', binding));
    return { dir: join(parent, binding), legacyPath: pathFor(this.directory, 'replicas', binding), binding, scope };
  }

  private hasSharded(layout: ShardedReplica): boolean {
    if (!existsSync(layout.dir)) return false;
    const header = read(join(layout.dir, 'manifest.json'));
    if (header?.version !== 2 || header.binding !== layout.binding || header.scope !== layout.scope
      || typeof header.legacyIdentity !== 'string' || !/^[a-f0-9]{64}$/.test(header.legacyHash)) throw invalidLedger();
    const identity = fileIdentity(layout.legacyPath);
    // Legacy readers may be used for rollback. A changed source ledger must be reconciled, not shadowed.
    if (header.legacyIdentity !== identity && (bytesHash(readFileSync(layout.legacyPath)) !== header.legacyHash
      || fileIdentity(layout.legacyPath) !== identity)) throw legacyChanged();
    return true;
  }

  private readShard(layout: ShardedReplica, name: string): ReplicaEntries {
    const value = read(join(layout.dir, name));
    if (value?.version !== 2 || value.binding !== layout.binding || value.scope !== layout.scope
      || !validReplicaEntries(value.entries, name)) throw invalidLedger();
    return value.entries;
  }

  private writeShard(layout: ShardedReplica, name: string, entries: ReplicaEntries) {
    save(join(layout.dir, name), { version: 2, binding: layout.binding, scope: layout.scope, entries });
  }

  private promote(layout: ShardedReplica, entries: ReplicaEntries) {
    const legacyIdentity = fileIdentity(layout.legacyPath);
    const source = readFileSync(layout.legacyPath);
    if (fileIdentity(layout.legacyPath) !== legacyIdentity
      || JSON.stringify(JSON.parse(source.toString()).entries) !== JSON.stringify(entries)) throw legacyChanged();
    const parent = dirname(layout.dir);
    mkdirSync(parent, { recursive: true });
    const staging = mkdtempSync(join(parent, layout.binding + '.'));
    try {
      const grouped = new Map<string, ReplicaEntries>();
      for (const [id, receipt] of Object.entries(entries)) {
        const name = shardFor(id);
        let shard = grouped.get(name);
        if (!shard) grouped.set(name, shard = {});
        shard[id] = receipt;
      }
      const header = { version: 2, binding: layout.binding, scope: layout.scope };
      // Empty shards are part of the transaction too. A missing shard is evidence loss, not a missing receipt.
      for (const name of REPLICA_SHARDS) {
        writeFileSync(join(staging, name), JSON.stringify({ ...header, entries: grouped.get(name) ?? {} }), { mode: 0o600, flag: 'wx' });
      }
      writeFileSync(join(staging, 'manifest.json'), JSON.stringify({ ...header, legacyIdentity, legacyHash: bytesHash(source) }),
        { mode: 0o600, flag: 'wx' });
      // Publish the complete layout at once. Keep the original v1 file as migration evidence.
      if (fileIdentity(layout.legacyPath) !== legacyIdentity) throw legacyChanged();
      try { renameSync(staging, layout.dir); }
      catch (error) { if (!this.hasSharded(layout)) throw error; }
    } finally { rmSync(staging, { recursive: true, force: true }); }
  }

  entries(binding: string, scope: string): ReplicaEntries {
    const layout = this.sharded(binding, scope);
    if (!this.hasSharded(layout)) return this.legacy(binding, scope);
    const entries: ReplicaEntries = {};
    for (const name of REPLICA_SHARDS) Object.assign(entries, this.readShard(layout, name));
    return entries;
  }

  get(binding: string, scope: string, id: string): ReplicaReceipt | undefined {
    if (!REPLICA_ID.test(id)) return undefined;
    const layout = this.sharded(binding, scope);
    return (this.hasSharded(layout) ? this.readShard(layout, shardFor(id)) : this.legacy(binding, scope))[id];
  }

  getMany(binding: string, scope: string, ids: Iterable<string>): ReplicaEntries {
    const layout = this.sharded(binding, scope);
    const shards = new Map<string, ReplicaEntries>();
    const legacy = this.hasSharded(layout) ? undefined : this.legacy(binding, scope);
    const matched: ReplicaEntries = {};
    for (const id of ids) {
      if (!REPLICA_ID.test(id)) continue;
      const name = shardFor(id);
      let entries = legacy ?? shards.get(name);
      if (!entries) {
        entries = this.readShard(layout, name);
        shards.set(name, entries);
      }
      if (entries[id]) matched[id] = entries[id];
    }
    return matched;
  }

  put(binding: string, scope: string, id: string, receipt: ReplicaReceipt) {
    if (!validReceipt(id, receipt)) throw invalidLedger();
    const layout = this.sharded(binding, scope);
    if (!this.hasSharded(layout)) {
      const legacy = this.legacy(binding, scope);
      const next = nextReplicaReceipt(legacy[id], receipt);
      if (!next) return;
      if (legacy[id] || Object.keys(legacy).length < LEGACY_REPLICA_LIMIT) {
        const body = JSON.stringify({ version: 1, scope, entries: { ...legacy, [id]: next } });
        if (Buffer.byteLength(body) <= METADATA_MAX_BYTES) {
          saveJson(pathFor(this.directory, 'replicas', binding), body);
          return;
        }
      }
      this.promote(layout, legacy);
    }
    const name = shardFor(id);
    const entries = this.readShard(layout, name);
    const next = nextReplicaReceipt(entries[id], receipt);
    if (next) {
      entries[id] = next;
      this.writeShard(layout, name, entries);
    }
  }
}

export const KNOWLEDGE_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
type CacheEntry = { at: string; operation?: string; result: Record<string, unknown>; digest: string };
/** Only bounded, already validated historical reads belong here; never capability/state/write acknowledgements. */
export class MemoryKnowledgeCache {
  constructor(private readonly directory: string | null, private readonly now: () => number = Date.now) {}
  private path(binding: string, scope: string) {
    return pathFor(this.directory, 'knowledge-cache', memoryHash(canonicalMemoryJson([binding, scope])));
  }
  private open(binding: string, scope: string): { version: 1; scope: string; entries: Record<string, CacheEntry> } {
    let value = read(this.path(binding, scope));
    if (!value) {
      // Older versions used the remote binding alone. Only its recorded owner can inherit that cache.
      const legacy = read(pathFor(this.directory, 'knowledge-cache', binding));
      if (legacy?.scope === scope) value = legacy;
    }
    if (!value) return { version: 1, scope, entries: {} };
    if (value.version !== 1 || value.scope !== scope || !value.entries || typeof value.entries !== 'object' || Array.isArray(value.entries)
      || Object.keys(value.entries).length > 128) throw new Error('Invalid historical knowledge cache');
    return value;
  }
  private key(operation: string, input: unknown) { return memoryHash(canonicalMemoryJson({ operation, input })); }
  invalidatePrepared(binding: string, scope: string) {
    // Prepared summaries may contain the old conclusion. A source or a specific artifact revision stays historical.
    const cache = this.open(binding, scope);
    const prepared = Object.entries(cache.entries).filter(([, entry]) => entry.operation === 'prepare'
      || entry.operation === undefined && ['powercontext.prepared-context.v1', 'agent-mc-prepared-context/v1'].includes(String(entry.result?.schema)));
    if (prepared.length) {
      for (const [key] of prepared) delete cache.entries[key];
      // Keep the scoped file even when empty, so a restart cannot revive a superseded legacy snapshot.
      save(this.path(binding, scope), cache);
    }
  }
  invalidate(binding: string, scope: string, operation: string, input: unknown) {
    if (!['prepare', 'artifact', 'source'].includes(operation)) return;
    const cache = this.open(binding, scope);
    delete cache.entries[this.key(operation, input)];
    save(this.path(binding, scope), cache);
  }
  get(binding: string, scope: string, operation: string, input: unknown) {
    if (!['prepare', 'artifact', 'source'].includes(operation)) return null;
    try {
      const item = this.open(binding, scope).entries[this.key(operation, input)];
      if (!item || !item.result || typeof item.result !== 'object' || Array.isArray(item.result)) return null;
      const ageMs = this.now() - Date.parse(item.at);
      if (!Number.isFinite(ageMs) || ageMs < 0 || ageMs > KNOWLEDGE_CACHE_MAX_AGE_MS
        || memoryHash(canonicalMemoryJson(item.result)) !== item.digest) return null;
      return { result: item.result, at: item.at, ageMs, maxAgeMs: KNOWLEDGE_CACHE_MAX_AGE_MS };
    } catch { return null; }
  }
  put(binding: string, scope: string, operation: string, input: unknown, result: Record<string, unknown>) {
    if (!['prepare', 'artifact', 'source'].includes(operation)) return;
    const body = canonicalMemoryJson(result);
    if (Buffer.byteLength(body) > 65536) throw new Error('Historical cache result too large');
    const cache = this.open(binding, scope), key = this.key(operation, input);
    cache.entries[key] = { at: new Date(this.now()).toISOString(), operation, result, digest: memoryHash(body) };
    const ordered = Object.keys(cache.entries).sort((a, b) => Date.parse(cache.entries[a].at) - Date.parse(cache.entries[b].at));
    // Only this replaceable cache is bounded by eviction; personal notes and their revisions are never removed.
    for (const oldest of ordered.slice(0, Math.max(0, ordered.length - 128))) delete cache.entries[oldest];
    save(this.path(binding, scope), cache);
  }
}
