import { existsSync, mkdirSync, rmdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GameMemoryBook, gameMemoryScopeKey } from '../core/game-memory.ts';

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
});
