import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { MemoryReplicaLedger, memoryHash, type ReplicaReceipt } from '../core/game-memory-redundancy.ts';

const binding = 'a'.repeat(64), scope = 'b'.repeat(64);
const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const pending: ReplicaReceipt = { revision: 1, contentHash: 'e'.repeat(64), at: '2026-10-14T09:00:00Z',
  status: 'unverified', searchVerified: false };
const stored: ReplicaReceipt = { ...pending, revision: 3, status: 'stored', searchVerified: true, nativeRevisions: true,
  artifacts: [{ family: 'atomic-memory', artifact_id: 'fixture-artifact', revision: 4 }], scopeId: 'fixture' };
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function legacy(size: number, target = binding) {
  const dir = mkdtempSync(join(tmpdir(), 'mc-replica-scale-'));
  dirs.push(dir);
  const file = join(dir, 'replicas', target + '.json');
  mkdirSync(dirname(file));
  const entries = Object.fromEntries(Array.from({ length: size }, (_, n) => [id(n), n === 0 ? pending : stored]));
  const bytes = JSON.stringify({ version: 1, scope, entries }, null, 2);
  writeFileSync(file, bytes);
  return { dir, file, bytes, entries, reopen: () => new MemoryReplicaLedger(dir) };
}

it('extends a full v1 ledger, retains every receipt and makes old and new IDs readable through restart', () => {
  const fixture = legacy(2_000), ledger = fixture.reopen();
  expect(ledger.get(binding, scope, id(0))).toEqual(pending);
  expect(ledger.get(binding, scope, id(2_000))).toBeUndefined();
  ledger.put(binding, scope, id(2_000), pending);
  const reopened = fixture.reopen();
  expect(readFileSync(fixture.file, 'utf8')).toBe(fixture.bytes);
  expect(reopened.entries(binding, scope)).toEqual({ ...fixture.entries, [id(2_000)]: pending });
  expect(reopened.getMany(binding, scope, [id(0), id(1), id(2_000), id(2_001)])).toEqual({
    [id(0)]: pending, [id(1)]: stored, [id(2_000)]: pending,
  });

  const corrected: ReplicaReceipt = { ...stored, revision: 4, contentHash: 'd'.repeat(64), pendingCorrection: true,
    status: 'unverified', searchVerified: false };
  reopened.put(binding, scope, id(1), corrected);
  ledger.put(binding, scope, id(1), stored); // slow response from the old revision
  const confirmed: ReplicaReceipt = { ...pending, ...stored, revision: 1 };
  reopened.put(binding, scope, id(2_000), confirmed);
  ledger.put(binding, scope, id(2_000), pending); // uncertainty arriving after confirmation
  expect(fixture.reopen().get(binding, scope, id(1))).toEqual(corrected);
  expect(fixture.reopen().get(binding, scope, id(2_000))).toEqual(confirmed);
  expect(readFileSync(fixture.file, 'utf8')).toBe(fixture.bytes);
  expect(reopened.entries('c'.repeat(64), scope)).toEqual({});
  expect(() => reopened.get(binding, 'c'.repeat(64), id(1))).toThrow(/Invalid replication ledger/);
});

it('reads and updates one v2 shard while reporting malformed receipts in other shards on their own read', () => {
  const fixture = legacy(2_000), ledger = fixture.reopen(), first = id(2_000);
  ledger.put(binding, scope, first, stored);
  const other = Object.keys(fixture.entries).find(candidate => memoryHash(candidate)[0] !== memoryHash(first)[0])!;
  const corrupt = join(fixture.dir, 'replicas-v2', binding, memoryHash(other)[0] + '.json');
  writeFileSync(corrupt, 'null');
  expect(ledger.get(binding, scope, first)).toEqual(stored);
  const bumped = { ...stored, revision: stored.revision + 1 };
  ledger.put(binding, scope, first, bumped);
  expect(fixture.reopen().get(binding, scope, first)).toEqual(bumped);
  expect(() => ledger.get(binding, scope, other)).toThrow(/Invalid replication ledger/);
  expect(() => ledger.entries(binding, scope)).toThrow(/Invalid replication ledger/);
  expect(readFileSync(corrupt, 'utf8')).toBe('null');
});

it('keeps an unsaturated v1 ledger compatible and never promotes a damaged legacy ledger', () => {
  const fixture = legacy(1), second = id(1), ledger = fixture.reopen();
  ledger.put(binding, scope, second, stored);
  expect(JSON.parse(readFileSync(fixture.file, 'utf8'))).toEqual({
    version: 1, scope, entries: { [id(0)]: pending, [second]: stored },
  });
  expect(existsSync(join(fixture.dir, 'replicas-v2', binding))).toBe(false);
  writeFileSync(fixture.file, 'null');
  expect(() => ledger.put(binding, scope, id(2), pending)).toThrow(/Invalid replication ledger/);
  expect(readFileSync(fixture.file, 'utf8')).toBe('null');
  expect(existsSync(join(fixture.dir, 'replicas-v2', binding))).toBe(false);
});

it('rejects a missing authoritative shard and refuses to shadow a rollback update to the v1 ledger', () => {
  const fixture = legacy(2_000), ledger = fixture.reopen(), first = id(2_000);
  ledger.put(binding, scope, first, pending);
  // Copying an identical legacy backup under a new OS file identity is safe.
  const copied = fixture.file + '.copy';
  writeFileSync(copied, fixture.bytes);
  rmSync(fixture.file);
  renameSync(copied, fixture.file);
  expect(fixture.reopen().get(binding, scope, first)).toEqual(pending);
  const shard = join(fixture.dir, 'replicas-v2', binding, memoryHash(first)[0] + '.json');
  const shardBytes = readFileSync(shard);
  rmSync(shard);
  expect(() => ledger.get(binding, scope, first)).toThrow(/Invalid replication ledger/);
  expect(() => ledger.put(binding, scope, first, stored)).toThrow(/Invalid replication ledger/);
  expect(existsSync(shard)).toBe(false);
  writeFileSync(shard, shardBytes);
  const changed = JSON.parse(fixture.bytes);
  changed.entries[id(1)].revision++;
  writeFileSync(fixture.file, JSON.stringify(changed));
  expect(() => fixture.reopen().get(binding, scope, first)).toThrow(/changed after migration/);
  expect(() => ledger.put(binding, scope, first, stored)).toThrow(/changed after migration/);
  expect(readFileSync(shard)).toEqual(shardBytes);
});
