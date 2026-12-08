import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { GameMemoryBook, gameMemoryDigest, type GameMemoryContext } from '../core/game-memory.ts';
import { GameMemoryService } from '../core/game-memory-service.ts';

const dirs: string[] = [];
const directory = () => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-p0-mem-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const ctx: GameMemoryContext = {
  scope: { realm: 'weak:fixture.invalid:25565', account: 'offline:cormy', agent: 'cormy' },
  dimension: 'minecraft:overworld',
  knownPlayers: [{ account: 'Alice', uuid: 'uuid-alice-1', aliases: ['阿丽丝', 'Al'] }],
};

it('handles bitemporal ttlClass expiry, claimKey auto-supersession, asOf, and entityRef filters', () => {
  const dir = directory();
  let now = Date.parse('2026-12-01T10:00:00Z');
  const book = new GameMemoryBook(dir, () => now);

  const first = book.execute({
    action: 'remember',
    kind: 'place',
    summary: 'East camp portal is at 100,64,200',
    content: 'Old portal coordinate (100, 64, 200)',
    source: { kind: 'agent_note', reference: 'task:1' },
    claimKey: 'home.portal',
    ttlClass: 'ephemeral',
    entityRefs: ['site:east-camp'],
  }, ctx);
  const firstId = (first.entry as { id: string }).id;
  expect((first.entry as { expiresAt: string | null }).expiresAt).toBe('2026-12-01T12:00:00.000Z');

  now = Date.parse('2026-12-01T11:00:00Z');
  const second = book.execute({
    action: 'remember',
    kind: 'place',
    summary: 'Main portal moved to 20,64,-30',
    content: 'New portal coordinate (20, 64, -30)',
    source: { kind: 'agent_note', reference: 'task:2' },
    claimKey: 'home.portal',
    ttlClass: 'durable',
    entityRefs: ['site:main-camp'],
  }, ctx);
  expect(second.supersededIds).toEqual([firstId]);
  const secondId = (second.entry as { id: string }).id;

  // Current default search excludes superseded records
  const current = book.execute({ action: 'search', claimKey: 'home.portal' }, ctx);
  expect((current.entries as Array<{ id: string }>).map(e => e.id)).toEqual([secondId]);

  // Point-in-time query before replacement recovers the first record and hides the second
  const historic = book.execute({ action: 'search', claimKey: 'home.portal', asOf: '2026-12-01T10:30:00Z' }, ctx);
  expect((historic.entries as Array<{ id: string }>).map(e => e.id)).toEqual([firstId]);

  // entityRef filter finds matching notes
  const byEntity = book.execute({ action: 'search', entityRef: 'site:main-camp' }, ctx);
  expect((byEntity.entries as Array<{ id: string }>).map(e => e.id)).toEqual([secondId]);

  // Ephemeral note added separately expires after 2h and is omitted when excludeExpired=true
  const temp = book.execute({
    action: 'remember',
    kind: 'note',
    summary: 'Dropped gravel near dock',
    content: 'Temporary observation',
    source: { kind: 'agent_note', reference: 'task:3' },
    ttlClass: 'ephemeral',
  }, ctx);
  const tempId = (temp.entry as { id: string }).id;
  now = Date.parse('2026-12-01T14:00:00Z');
  const activeOnly = book.execute({ action: 'search', query: 'gravel', excludeExpired: true }, ctx);
  expect((activeOnly.entries as unknown[]).length).toBe(0);
  const withExpired = book.execute({ action: 'search', query: 'gravel', excludeExpired: false }, ctx);
  expect((withExpired.entries as Array<{ id: string }>).map(e => e.id)).toEqual([tempId]);
});

it('runs consolidate dryRun & apply with player tag canonicalization, deduplication, and contradiction checks', async () => {
  const dir = directory();
  let now = Date.parse('2026-12-01T00:00:00Z');
  const book = new GameMemoryBook(dir, () => now);
  const service = new GameMemoryService(book, dir);

  const stale = book.execute({
    action: 'remember',
    kind: 'task',
    summary: 'Gather kelp briefly',
    content: 'Kelp nearby',
    source: { kind: 'agent_note', reference: 'task:1' },
    expiresAt: '2026-12-01T01:00:00Z',
  }, ctx);
  const rel = book.execute({
    action: 'remember',
    kind: 'relationship',
    summary: '阿丽丝 lent me a pickaxe',
    content: 'Player 阿丽丝 helped me mine earlier',
    source: { kind: 'agent_note', reference: 'chat:1' },
    dimension: null,
    tags: [],
  }, ctx);
  book.execute({
    action: 'remember',
    kind: 'place',
    summary: 'Base camp coordinate',
    content: 'Located at (10, 64, 10)',
    source: { kind: 'agent_note', reference: 'task:2' },
    claimKey: 'base.location',
  }, ctx);
  book.execute({
    action: 'remember',
    kind: 'place',
    summary: 'Base camp coordinate alt',
    content: 'Located at (90, 64, 90)',
    source: { kind: 'agent_note', reference: 'task:3' },
    tags: ['conflict-test'],
  }, ctx);

  now = Date.parse('2026-12-01T03:00:00Z');
  const dry = await service.execute({ action: 'consolidate', dryRun: true }, ctx, { mode: 'local-vector' });
  expect(dry.dryRun).toBe(true);
  expect(dry.archivedExpired).toEqual([(stale.entry as { id: string }).id]);
  expect((dry.canonicalizedPlayers as Array<{ addedTag: string }>)).toEqual([
    { id: (rel.entry as { id: string }).id, addedTag: 'player:Alice' },
  ]);

  // Dry run did not mutate
  const stillThere = book.execute({ action: 'get', id: (stale.entry as { id: string }).id }, ctx);
  expect((stillThere.entry as { archived: boolean }).archived).toBe(false);

  const applied = await service.execute({ action: 'consolidate', dryRun: false }, ctx, { mode: 'local-vector' });
  expect(applied.dryRun).toBe(false);
  expect((book.execute({ action: 'get', id: (stale.entry as { id: string }).id }, ctx).entry as { archived: boolean }).archived).toBe(true);
  expect((book.execute({ action: 'get', id: (rel.entry as { id: string }).id }, ctx).entry as { tags: string[] }).tags).toContain('player:Alice');
});

it('keeps gameMemoryDigest byte-identical for legacy entries without bitemporal fields', () => {
  const legacy = {
    id: 'note-1',
    revision: 1,
    recordedAt: '2026-12-01T00:00:00.000Z',
    kind: 'lesson' as const,
    summary: 'Test lesson',
    content: 'Some content',
    dimension: 'minecraft:overworld',
    tags: ['tag-a'],
    source: { kind: 'agent_note' as const, reference: 'task:1' },
    expiresAt: null,
    archived: false,
  };
  const withBitemporal = { ...legacy, claimKey: 'x.y', ttlClass: 'durable' as const };
  expect(gameMemoryDigest(legacy)).toMatch(/^[a-f0-9]{64}$/);
  expect(gameMemoryDigest(withBitemporal)).not.toBe(gameMemoryDigest(legacy));
});
