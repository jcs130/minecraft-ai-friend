import { existsSync, mkdirSync, rmdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { GameMemoryBook, gameMemoryDigest, gameMemoryScopeKey } from '../core/game-memory.ts';
import { MemoryReplicaLedger, memoryTarget } from '../core/game-memory-redundancy.ts';
import { GAME_MEMORY_DEFAULTS, GameMemoryService } from '../core/game-memory-service.ts';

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
      // The oldest task is the last of its kind. Prefer over-quota notes.
      entries.push({
        id: 'task-oldest',
        versions: [{
          revision: 1, recordedAt: new Date(now - 500_000_000).toISOString(), kind: 'task',
          summary: '旧任务日志', content: '已完成旧任务', dimension: 'minecraft:fixture_island',
          tags: ['task'], source: { kind: 'agent_note', speaker: 'agent', reference: 'seed' },
          expiresAt: null, archived: false,
        }],
      });
      // Fill remaining 1998 slots with notes so total === 2000
      for (let i = 0; i < 1998; i++) {
        entries.push({
          id: `note-${i}`,
          versions: [{
            revision: 1, recordedAt: new Date(now - (2000 - i) * 1000).toISOString(), kind: 'note',
            summary: `note ${i}`, content: `content ${i}`, dimension: 'minecraft:fixture_island',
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
        source: { kind: 'agent_note', speaker: 'agent', reference: 'fixture-run' },
        tags: ['ocean', 'explore'],
      }, { scope, dimension: 'minecraft:fixture_island' }, now) as any;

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
      expect(res.rotatedOutId).toBe('note-0');

      expect(existsSync(archiveFile)).toBe(true);
      const archived = JSON.parse(readFileSync(archiveFile, 'utf8').trim());
      expect(archived.entry.id).toBe('note-0');

      // Permanent place entry must still exist intact!
      const savedBook = JSON.parse(readFileSync(join(dir, `${scopeKey}.json`), 'utf8'));
      expect(savedBook.entries.length).toBe(2000);
      expect(savedBook.entries.some((e: any) => e.id === 'place-0')).toBe(true);
      expect(savedBook.entries.some((e: any) => e.id === 'task-oldest')).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('protects scarce recent notes from 2-minute starvation eviction when lessons dominate the 1000-entry book', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mc-mem-fair-'));
    try {
      const scope = { realm: 'realm-fair', account: 'test_account', agent: 'test_agent' };
      const scopeKey = gameMemoryScopeKey(scope);
      const now = Date.parse('2025-01-15T08:00:00Z');
      const entries: any[] = [];
      for (let i = 0; i < 440; i++) {
        entries.push({
          id: `place-${i}`,
          versions: [{
            revision: 1, recordedAt: new Date(now - (2000 + i) * 60_000).toISOString(), kind: 'place',
            summary: `place ${i}`, content: `place ${i}`, dimension: 'minecraft:fixture_island',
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
      for (let i = 0; i < 1480; i++) {
        entries.push({
          id: `lesson-${i}`,
          versions: [{
            revision: 1, recordedAt: new Date(now - (1500 - i) * 60_000).toISOString(), kind: 'lesson',
            summary: `old lesson ${i}`, content: `old lesson ${i}`, dimension: 'minecraft:fixture_island',
            tags: [], source: { kind: 'agent_note', speaker: 'agent', reference: 'seed' },
            expiresAt: null, archived: false,
          }],
        });
      }
      entries.push({
        id: 'task-recent',
        versions: [{
          revision: 1, recordedAt: new Date(now - 90_000).toISOString(), kind: 'task',
          summary: 'recent task', content: 'recent task', dimension: 'minecraft:fixture_island',
          tags: [], source: { kind: 'agent_note', speaker: 'agent', reference: 'seed' },
          expiresAt: null, archived: false,
        }],
      });
      entries.push({
        id: 'wolf-note',
        versions: [{
          revision: 1, recordedAt: new Date(now - 157_000).toISOString(), kind: 'note',
          summary: '驯服狼成功 entityId=715', content: '在积雪针叶林驯服了宠物狼 entityId=715',
          dimension: 'minecraft:fixture_island', tags: ['狼', '驯服'],
          source: { kind: 'agent_note', speaker: 'agent', reference: 'seed' },
          expiresAt: null, archived: false,
        }],
      });
      expect(entries.length).toBe(2000);
      writeFileSync(join(dir, `${scopeKey}.json`), JSON.stringify({ version: 1, scopeKey, entries }), 'utf8');

      const book = new GameMemoryBook(dir, () => now);
      const res = book.execute({
        action: 'remember',
        kind: 'note',
        summary: '向西探索 192 格，驯服狼跟随',
        content: '状态良好',
        source: { kind: 'agent_note', speaker: 'agent', reference: 'fixture-run' },
      }, { scope, dimension: 'minecraft:fixture_island' }) as any;
      expect(res.saved).toBe(true);
      expect(res.rotatedOutId).toBe('lesson-0');

      const search = book.execute({ action: 'search', query: '狼 驯服', limit: 10 }, { scope, dimension: 'minecraft:fixture_island' }) as any;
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
      const ctx = { scope, dimension: 'minecraft:fixture_island' };
      const now = Date.parse('2025-01-15T09:00:00Z');
      const book = new GameMemoryBook(dir, () => now);

      let capturedWolfText = '';
      const request = vi.fn<typeof fetch>(async (url, init) => {
        const u = new URL(String(url));
        const body = JSON.parse(String(init?.body));
        if (u.pathname === '/v1/memory/remember') {
          if (body.text.includes('715')) capturedWolfText = body.text;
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
        summary: '驯服狼成功 entityId=715',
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
          dimension: 'minecraft:fixture_island', tags: ['狼'],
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

describe('bounded cold retrieval and correction safety', () => {
  const ctx = { scope: { realm: 'fixture', account: 'player', agent: 'agent' }, dimension: 'overworld' };
  const scope = gameMemoryScopeKey(ctx.scope);
  const rev = { revision: 1, recordedAt: '2025-01-01T00:00:00Z', kind: 'note', summary: 'shore',
    content: 'past', dimension: 'overworld', tags: ['shore'], source: {kind: 'agent_note'}, expiresAt: null, archived: false };
  const line = (id: string) => JSON.stringify({ entry: { id, versions: [rev] } }) + '\n';
  const next = { action: 'remember', kind: 'note', summary: 'new', content: 'new', source: {kind: 'agent_note'} };

  it('reads a bounded tail at an exact row boundary, reports partial scope and retrieves old IDs asynchronously', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mc-cold-'));
    try {
      const file = join(dir, scope + '.archive.jsonl');
      const newest = line('newest');
      writeFileSync(file, line('old') + newest + 'x'.repeat(2 * 1024 * 1024 - Buffer.byteLength(newest)));
      const book = new GameMemoryBook(dir);
      const service = new GameMemoryService(book, dir);
      const query = { action: 'search', query: 'shore' };
      expect(book.execute(query, ctx)).toMatchObject({ coldArchivePartial: true, entries: [{ id: 'newest', coldArchived: true }] });
      const result = await service.execute({ action: 'get', id: 'old' }, ctx, GAME_MEMORY_DEFAULTS);
      expect(result).toMatchObject({ entry: { id: 'old', coldArchived: true, content: 'past' } });
      expect(() => book.execute({action:'get',id:'old'}, ctx)).toThrow(/window/);
      expect(() => book.execute({action:'get',id:'old'}, { ...ctx, scope: {...ctx.scope, account:'other'} })).toThrow(/not found/);
      writeFileSync(file, line('replacement'));
      expect(book.execute(query, ctx)).toMatchObject({ entries: [{ id: 'replacement' }] });
    } finally { rmSync(dir, {recursive:true,force:true}); }
  });

  it('allows paging past the active 1000 and keeps cache contents isolated from callers', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mc-cold-page-'));
    try {
      writeFileSync(join(dir, scope + '.archive.jsonl'), Array.from({length:1001}, (_,i) => line('cold-' + i)).join(''));
      writeFileSync(join(dir, scope + '.json'), JSON.stringify({version:1,scopeKey:scope,entries:[{id:'active',versions:[rev]}]}));
      const book = new GameMemoryBook(dir);
      const query = {action:'search',query:'shore',offset:1000};
      const page = book.execute(query, ctx) as any;
      expect(page).toMatchObject({total:1001,coldArchivePartial:true});
      page.entries[0].tags.push('mutation');
      expect(book.execute(query, ctx)).toMatchObject({entries:[{tags:['shore']}]});
    } finally { rmSync(dir, {recursive:true,force:true}); }
  });

  it('keeps pending PowerContext corrections active and fences legacy rotations across restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mc-cold-power-'));
    try {
      const cfg = { ...GAME_MEMORY_DEFAULTS, mode:'remote' as const, provider:'powercontext' as const,
        endpoint:'https://fixture.invalid', scopeId:'fixture' };
      const id = '17188b7f-3083-4339-9160-66df320ea995';
      const correction = {id, versions:[rev, {...rev,revision:2,archived:true}]};
      new MemoryReplicaLedger(dir).put(memoryTarget(cfg,scope),scope,id,{revision:2,contentHash:'a'.repeat(64),
        at:rev.recordedAt,status:'unverified',searchVerified:false,pendingCorrection:true});
      const file = join(dir,scope+'.json');
      const fill = (kind: string) => writeFileSync(file, JSON.stringify({version:1,scopeKey:scope,entries:[correction,
        ...Array.from({length:1999},(_,i)=>({id:'item-'+i,versions:[{...rev,kind}]}))]}));
      const request = vi.fn<typeof fetch>(async()=>new Response('{}',{status:503}));
      const open = () => new GameMemoryService(new GameMemoryBook(dir),dir,request);
      const prepare = {action:'service',operation:'prepare',input:{}};
      fill('place');
      await expect(open().execute(next,ctx,cfg)).rejects.toThrow(/capacity/);
      fill('note');
      expect(await open().execute(next,ctx,cfg)).toMatchObject({rotatedOutId:'item-0'});
      await expect(open().execute(prepare,ctx,cfg)).rejects.toThrow(/local notebook correction/);
      const book = JSON.parse(readFileSync(file,'utf8'));
      book.entries = book.entries.filter((e: {id:string})=>e.id!==id);
      writeFileSync(file,JSON.stringify(book));
      writeFileSync(join(dir,scope+'.archive.jsonl'),JSON.stringify({entry:correction})+'\n'+'x'.repeat(2100000));
      request.mockClear();
      await expect(open().execute(prepare,ctx,cfg)).rejects.toThrow(id);
      expect(request).not.toHaveBeenCalled();
    } finally { rmSync(dir, {recursive:true,force:true}); }
  });

  it('resolves only verified PowerContext IDs beyond the window against current local scope and filters', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mc-deep-power-'));
    try {
      const cfg = { ...GAME_MEMORY_DEFAULTS, mode:'remote' as const, provider:'powercontext' as const,
        endpoint:'https://fixture.invalid', scopeId:'fixture' };
      const rows: string[] = [];
      const hits: unknown[] = [];
      const add = (id: string, changes = {}, override = {}) => {
        const v = { ...rev, ...changes };
        const versions = v.revision === 2 ? [rev,v] : [v];
        rows.push(JSON.stringify({entry:{id,versions}}));
        const meta = { protocol:'agent-mc-memory/v1',mc_scope:scope,mc_id:id,mc_revision:v.revision,
          mc_hash:gameMemoryDigest({id,...v} as any),entry:{content:'untrusted remote body'},...override };
        hits.push({memory:{artifact:{family:'atomic-memory'},kind:'agent-mc:'+scope,state:'active',text:JSON.stringify(meta)}});
      };
      add('valid', {revision:2});
      add('valid-two');
      add('wrong-kind',{kind:'lesson'});
      add('wrong-dimension',{dimension:'minecraft:the_nether'});
      add('wrong-tag',{tags:['mountain']});
      add('expired',{expiresAt:'2020-01-01T00:00:00Z'});
      add('bad-hash',{}, {mc_hash:'0'.repeat(64)});
      add('wrong-scope',{}, {mc_scope:'other'});
      add('wrong-revision',{}, {mc_revision:2});
      add('revoked');
      rows.push(JSON.stringify({entry:{id:'revoked',versions:[rev,{...rev,revision:2,archived:true}]}}));
      add('active-wins');
      writeFileSync(join(dir,scope+'.archive.jsonl'),rows.join('\n')+'\n'+'x'.repeat(2100000));
      const request = vi.fn<typeof fetch>(async () => {
        // A correction during network I/O always takes precedence over the archive.
        writeFileSync(join(dir,scope+'.json'),JSON.stringify({version:1,scopeKey:scope,
          entries:[{id:'active-wins',versions:[rev,{...rev,revision:2,content:'corrected'}]}]}));
        return new Response(JSON.stringify({hits:[...hits,hits[0]]}));
      });
      const service = new GameMemoryService(new GameMemoryBook(dir),dir,request);
      const query = {action:'search',query:'unrelated semantic phrase',tags:['shore'],kind:'note',includeArchived:true};
      const result = await service.execute(query,ctx,cfg);
      expect(result).toMatchObject({coldArchivePartial:true,total:2,retrieval:{acceptedRemoteMatches:2},entries:[
        {id:'valid',revision:2,latestRevision:2,coldArchived:true,summary:'shore'},
        {id:'valid-two',revision:1,coldArchived:true},
      ]});
      expect(JSON.stringify(result)).not.toContain('untrusted remote body');
      expect(request).toHaveBeenCalledTimes(1);
    } finally { rmSync(dir,{recursive:true,force:true}); }
  });
});
