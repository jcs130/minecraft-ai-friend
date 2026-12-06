import { existsSync, mkdirSync, rmdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { GameMemoryBook, gameMemoryScopeKey } from '../core/game-memory.ts';
import { GameMemoryService } from '../core/game-memory-service.ts';

describe('GameMemoryBook auto-rotation at MAX_ENTRIES', () => {
  it('rotates oldest low-priority task/note entry into archive.jsonl instead of bricking remember while preserving place entries', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mc-mem-rot-'));
    try {
      const scope = { realm: 'realm-test', account: 'test_account', agent: 'test_agent' };
      const scopeKey = gameMemoryScopeKey(scope);
      const now = Date.now();
      const entries = [];
      // 1 permanent place entry (oldest timestamp -> must NEVER be evicted!)
      entries.push({
        id: 'place-0',
        versions: [{
          revision: 1, recordedAt: new Date(now - 900_000_000).toISOString(), kind: 'place',
          summary: '老家村庄', content: '旧村庄', dimension: 'minecraft:overworld',
          tags: ['home'], source: { kind: 'agent_note', speaker: 'agent', reference: 'seed' },
          expiresAt: null, archived: false,
        }],
      });
      // 1 oldest task entry (should be evicted first!)
      entries.push({
        id: 'task-oldest',
        versions: [{
          revision: 1, recordedAt: new Date(now - 500_000_000).toISOString(), kind: 'task',
          summary: '旧任务日志', content: '已完成旧任务', dimension: 'minecraft:world_new',
          tags: ['task'], source: { kind: 'agent_note', speaker: 'agent', reference: 'seed' },
          expiresAt: null, archived: false,
        }],
      });
      // Fill remaining 998 slots with notes so total === 1000
      for (let i = 0; i < 998; i++) {
        entries.push({
          id: `note-${i}`,
          versions: [{
            revision: 1, recordedAt: new Date(now - (1000 - i) * 1000).toISOString(), kind: 'note',
            summary: `note ${i}`, content: `content ${i}`, dimension: 'minecraft:world_new',
            tags: [], source: { kind: 'agent_note', speaker: 'agent', reference: 'seed' },
            expiresAt: null, archived: false,
          }],
        });
      }
      writeFileSync(join(dir, `${scopeKey}.json`), JSON.stringify({ version: 1, scopeKey, entries }), 'utf8');

      const book = new GameMemoryBook(dir);
      const remember = () => book.execute({
        action: 'remember',
        kind: 'lesson',
        summary: '西边是深海换方向探险',
        content: '西边深海别硬游，改往南或东探陆地',
        source: { kind: 'agent_note', speaker: 'agent', reference: 'live-run' },
        tags: ['ocean', 'explore'],
      }, { scope, dimension: 'minecraft:world_new' }, now) as any;

      const archiveFile = join(dir, `${scopeKey}.archive.jsonl`);
      // A directory at the append path fails consistently even on privileged CI runners.
      mkdirSync(archiveFile);
      const active = join(dir, `${scopeKey}.json`);
      const before = readFileSync(active);
      expect(remember).toThrow();
      expect(readFileSync(active).equals(before)).toBe(true);
      rmdirSync(archiveFile);
      const res = remember();
      expect(res.saved).toBe(true);
      expect(res.rotatedOutId).toBe('task-oldest');

      expect(existsSync(archiveFile)).toBe(true);
      const archived = JSON.parse(readFileSync(archiveFile, 'utf8').trim());
      expect(archived.entry.id).toBe('task-oldest');

      // Permanent place entry must still exist intact!
      const savedBook = JSON.parse(readFileSync(join(dir, `${scopeKey}.json`), 'utf8'));
      expect(savedBook.entries.length).toBe(1000);
      expect(savedBook.entries.some((e: any) => e.id === 'place-0')).toBe(true);
      expect(savedBook.entries.some((e: any) => e.id === 'task-oldest')).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('protects scarce recent notes from 2-minute starvation eviction when lessons dominate the 1000-entry book', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mc-mem-fair-'));
    try {
      const scope = { realm: 'realm-fair', account: 'test_account', agent: 'test_agent' };
      const scopeKey = gameMemoryScopeKey(scope);
      const now = Date.parse('2026-12-06T08:43:27Z');
      const entries: any[] = [];
      for (let i = 0; i < 440; i++) {
        entries.push({
          id: `place-${i}`,
          versions: [{
            revision: 1, recordedAt: new Date(now - (2000 + i) * 60_000).toISOString(), kind: 'place',
            summary: `place ${i}`, content: `place ${i}`, dimension: 'minecraft:world_new',
            tags: [], source: { kind: 'agent_note', speaker: 'agent', reference: 'seed' },
            expiresAt: null, archived: false,
          }],
        });
      }
      for (let i = 0; i < 78; i++) {
        entries.push({
          id: `rel-${i}`,
          versions: [{
            revision: 1, recordedAt: new Date(now - (1000 + i) * 60_000).toISOString(), kind: 'relationship',
            summary: `rel ${i}`, content: `rel ${i}`, dimension: null,
            tags: [], source: { kind: 'agent_note', speaker: 'agent', reference: 'seed' },
            expiresAt: null, archived: false,
          }],
        });
      }
      for (let i = 0; i < 480; i++) {
        entries.push({
          id: `lesson-${i}`,
          versions: [{
            revision: 1, recordedAt: new Date(now - (500 - i) * 60_000).toISOString(), kind: 'lesson',
            summary: `old lesson ${i}`, content: `old lesson ${i}`, dimension: 'minecraft:world_new',
            tags: [], source: { kind: 'agent_note', speaker: 'agent', reference: 'seed' },
            expiresAt: null, archived: false,
          }],
        });
      }
      entries.push({
        id: 'task-recent',
        versions: [{
          revision: 1, recordedAt: new Date(now - 90_000).toISOString(), kind: 'task',
          summary: 'recent task', content: 'recent task', dimension: 'minecraft:world_new',
          tags: [], source: { kind: 'agent_note', speaker: 'agent', reference: 'seed' },
          expiresAt: null, archived: false,
        }],
      });
      entries.push({
        id: 'wolf-note',
        versions: [{
          revision: 1, recordedAt: new Date(now - 157_000).toISOString(), kind: 'note',
          summary: '驯服狼成功 entityId=487004', content: '在积雪针叶林驯服了宠物狼 entityId=487004',
          dimension: 'minecraft:world_new', tags: ['狼', '驯服'],
          source: { kind: 'agent_note', speaker: 'agent', reference: 'seed' },
          expiresAt: null, archived: false,
        }],
      });
      expect(entries.length).toBe(1000);
      writeFileSync(join(dir, `${scopeKey}.json`), JSON.stringify({ version: 1, scopeKey, entries }), 'utf8');

      const book = new GameMemoryBook(dir, () => now);
      const res = book.execute({
        action: 'remember',
        kind: 'note',
        summary: '向西探索超 600 格，驯服狼跟随',
        content: '状态良好',
        source: { kind: 'agent_note', speaker: 'agent', reference: 'live' },
      }, { scope, dimension: 'minecraft:world_new' }) as any;
      expect(res.saved).toBe(true);
      expect(res.rotatedOutId).toBe('lesson-0');

      const search = book.execute({ action: 'search', query: '狼 驯服', limit: 10 }, { scope, dimension: 'minecraft:world_new' }) as any;
      expect(search.entries.some((e: any) => e.id === 'wolf-note' && !e.coldArchived)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('recalls capacity-rotated notes from cold archive locally and via remote PowerContext without resurrecting explicitly archived notes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mc-mem-cold-'));
    try {
      const scope = { realm: 'realm-cold', account: 'test_account', agent: 'test_agent' };
      const scopeKey = gameMemoryScopeKey(scope);
      const ctx = { scope, dimension: 'minecraft:world_new' };
      const now = Date.parse('2026-12-06T09:40:00Z');
      const book = new GameMemoryBook(dir, () => now);

      let capturedWolfText = '';
      const request = vi.fn<typeof fetch>(async (url, init) => {
        const u = new URL(String(url));
        const body = JSON.parse(String(init?.body));
        if (u.pathname === '/v1/memory/remember') {
          if (body.text.includes('487004')) capturedWolfText = body.text;
          return new Response(JSON.stringify({
            changed: true,
            records: [{ text: body.text, artifact: { family: 'atomic-memory', artifact_id: 'pc-wolf', revision: 1 } }],
          }), { status: 200 });
        }
        return new Response(JSON.stringify({
          hits: [{
            memory: {
              artifact: { family: 'atomic-memory', artifact_id: 'pc-wolf', revision: 1 },
              kind: `agent-mc:${scopeKey}`,
              state: 'active',
              text: capturedWolfText,
            },
          }],
        }), { status: 200 });
      });

      const cfg = {
        mode: 'remote' as const,
        provider: 'powercontext' as const,
        endpoint: 'https://fixture.invalid',
        scopeId: 'test-scope',
      };
      const service = new GameMemoryService(book, dir, request);
      const savedWolf = await service.execute({
        action: 'remember',
        kind: 'note',
        summary: '驯服狼成功 entityId=487004',
        content: '获得成就 Best Friends Forever，宠物狼跟随中',
        tags: ['狼', '宠物'],
        source: { kind: 'agent_note', speaker: 'agent', reference: 'run-1' },
      }, ctx, cfg) as any;
      expect(savedWolf.saved).toBe(true);
      const wolfId = savedWolf.entry.id;

      // Simulate cold rotation of the wolf note + one explicitly archived note into archive.jsonl
      const activePath = join(dir, `${scopeKey}.json`);
      const activeBook = JSON.parse(readFileSync(activePath, 'utf8'));
      const wolfEntry = activeBook.entries.find((e: any) => e.id === wolfId);
      activeBook.entries = [];
      writeFileSync(activePath, JSON.stringify(activeBook), 'utf8');
      const explicitlyArchived = {
        id: 'explicitly-archived-wolf',
        versions: [{
          revision: 1, recordedAt: new Date(now - 60_000).toISOString(), kind: 'note',
          summary: '作废的狼记录', content: '不应被默认检索复活的狼记录',
          dimension: 'minecraft:world_new', tags: ['狼'],
          source: { kind: 'agent_note', speaker: 'agent', reference: 'run-0' },
          expiresAt: null, archived: true,
        }],
      };
      writeFileSync(
        join(dir, `${scopeKey}.archive.jsonl`),
        [
          JSON.stringify({ rotatedAt: new Date(now - 30_000).toISOString(), entry: wolfEntry }),
          JSON.stringify({ rotatedAt: new Date(now - 20_000).toISOString(), entry: explicitlyArchived }),
        ].join('\n') + '\n',
        'utf8',
      );

      // Local search & get recover rotated wolf note, while hiding explicitly archived entry
      const localSearch = book.execute({ action: 'search', query: '狼 宠物', limit: 10 }, ctx) as any;
      expect(localSearch.entries.map((e: any) => e.id)).toEqual([wolfId]);
      expect(localSearch.entries[0].coldArchived).toBe(true);

      const full = book.execute({ action: 'get', id: wolfId }, ctx) as any;
      expect(full.entry.id).toBe(wolfId);
      expect(full.entry.coldArchived).toBe(true);
      expect(full.entry.content).toContain('Best Friends Forever');

      // Remote PowerContext search accepts & verifies the rotated wolf note (acceptedRemoteMatches === 1)
      const remoteRes = await service.execute({ action: 'search', query: 'pet canine', limit: 10 }, ctx, cfg) as any;
      expect(remoteRes.retrieval.acceptedRemoteMatches).toBe(1);
      expect(remoteRes.entries.map((e: any) => e.id)).toEqual([wolfId]);
      expect(remoteRes.entries[0].coldArchived).toBe(true);

      // Blank-query replication scan remains scoped to active entries, and sync rejects read-only cold archive
      const repl = await service.execute({ action: 'replication', limit: 20, offset: 0 }, ctx, cfg) as any;
      expect(repl.entries).toEqual([]);
      await expect(service.execute({ action: 'sync', id: wolfId, expectedRevision: 1 }, ctx, cfg))
        .rejects.toThrow('cold archive');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
