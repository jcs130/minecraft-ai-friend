import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { MINECRAFT_DEFAULTS } from '../core/config.ts';
import { queryMinecraftKnowledge } from '../core/knowledge.ts';
import { MethodLibrary } from '../core/method-library.ts';
import { rankHybridDocumentsAsync, validateRetrievalEmbeddings } from '../core/unified-retrieval.ts';
import { MinecraftWorld } from '../core/world.ts';
import { loadMinecraftClientConfig, nullLogger, readToolHelp } from '../src/client/index.ts';

afterEach(() => vi.unstubAllGlobals());

it('retrieves the built-in actions and camera tool for the requested Chinese phrases', async () => {
  const world = new MinecraftWorld({ cfg: { ...structuredClone(MINECRAFT_DEFAULTS), version: '1.21.11' } });
  const tool = world.tools().find(entry => entry.name === 'mc_knowledge')!;
  const ctx = { role: 'main' as const, log: nullLogger() };
  const options = { source: 'all', limit: 3 };
  const read = async (query: string) => {
    const outcome = await tool.handler({ ...options, query }, ctx);
    return JSON.parse(typeof outcome === 'string' ? outcome : outcome.text);
  };
  const boat = await read('坐船过海');
  expect(boat.sections.skills[0].name).toBe('ride');
  expect(boat.retrieval.skills.mode).toBe('hybrid-local');
  expect((await read('修理耐久')).sections.skills[0].name).toBe('anvil');
  expect((await read('怎么看建筑外观')).sections.vanilla[0].id).toBe('guide/camp_repair');
  expect(JSON.parse(readToolHelp(world.tools(), { query: '怎么看建筑外观', limit: 1 }).text).tools[0].name)
    .toBe('mc_review_view');
  const skillHelp = world.tools().find(entry => entry.name === 'mc_help')!;
  const help = await skillHelp.handler({ query: '修理耐久', limit: 1 }, ctx);
  expect(typeof help === 'string' ? help : help.text).toContain('"skill":"anvil"');
});

it('supports unresolved versions and validates unknown fields before requesting a provider', async () => {
  const knowledge = await queryMinecraftKnowledge({ source: 'all', query: '坐船过海' }, 'auto');
  expect(knowledge).toMatchObject({ vanillaAvailability: 'exact-version-unresolved', sections: { vanilla: [] } });
  expect((knowledge.sections as { skills: unknown[] }).skills[0]).toMatchObject({ name: 'ride' });
  await expect(queryMinecraftKnowledge({ source: 'all', query: 123 }, '1.21.11')).rejects.toThrow(/requires query/);
  await expect(queryMinecraftKnowledge({ source: 'all', query: '坐船过海', offset: 2 }, '1.21.11'))
    .rejects.toThrow(/only accepts search/);
});

it('loads optional retrieval configuration through the strict standalone SDK config decoder', () => {
  const dir = mkdtempSync(join(tmpdir(), 'retrieval-config-'));
  const path = join(dir, 'config.json');
  const writeWorld = (extra = {}) => writeFileSync(path, JSON.stringify({
    dataDir: './data', world: { host: 'localhost', username: 'Fixture', ...extra },
  }));
  try {
    writeWorld();
    expect(loadMinecraftClientConfig(path).cfg.retrievalEmbeddings).toBeUndefined();
    const embeddings = { endpoint: 'http://127.0.0.1:19018/v1/embeddings', model: 'fixture', timeoutMs: 200 };
    writeWorld({ retrievalEmbeddings: embeddings });
    expect(loadMinecraftClientConfig(path).cfg.retrievalEmbeddings).toEqual(embeddings);
    writeWorld({ retrievalEmbeddings: { ...embeddings, apiKey: 'misconfigured' } });
    expect(() => loadMinecraftClientConfig(path)).toThrow(/Invalid retrievalEmbeddings/);
  } finally {
    unlinkSync(path);
    rmdirSync(dir);
  }
});

it('sends public skill metadata only in one bounded opted-in request', async () => {
  const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const payload = JSON.parse(String(init?.body)) as { input: string[] };
    expect(payload.input[0]).toBe('坐船过海');
    expect(payload.input.length).toBeGreaterThan(1);
    expect(payload.input.length).toBeLessThanOrEqual(13);
    expect(payload.input.every(row => row.length <= 1200 && !row.includes('PRIVATE_FIXTURE'))).toBe(true);
    const data = payload.input.map((row, index) => ({ index, embedding: index === 0 || row.startsWith('ride\n') ? [1, 0] : [0, 1] }));
    return new Response(JSON.stringify({ data: data.reverse() }));
  });
  vi.stubGlobal('fetch', fetchImpl);
  const config = { server: { profile: 'fixture', title: 'Fixture', revision: '1', entries: [
    { id: 'boat', title: '坐船过海', summary: 'PRIVATE_FIXTURE_RULE', text: 'PRIVATE_FIXTURE_RULE', reference: 'fixture:boat' },
  ] } };
  const search = await queryMinecraftKnowledge({ source: 'all', query: '坐船过海' }, '1.21.11', config,
    undefined, 'fixture', null, {
      embeddings: { endpoint: 'http://127.0.0.1:19018/v1/embeddings', model: 'scope-probe' },
      recallMemory: () => [{ summary: 'PRIVATE_FIXTURE_LESSON' }],
      recallMethods: () => [{ id: 'PRIVATE_FIXTURE_METHOD' }],
    });
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(search).toMatchObject({ retrieval: { skills: { mode: 'hybrid-semantic' } }, sections: {
    server: [{ summary: 'PRIVATE_FIXTURE_RULE' }], memory: [{ summary: 'PRIVATE_FIXTURE_LESSON' }],
    methods: [{ id: 'PRIVATE_FIXTURE_METHOD' }],
  } });
});

it('drops an unavailable provider within the configured deadline and rejects non-loopback HTTP', async () => {
  expect(() => validateRetrievalEmbeddings({ endpoint: 'http://example.test/v1/embeddings', model: 'x' })).toThrow(/HTTPS or loopback/);
  expect(() => validateRetrievalEmbeddings({ endpoint: 'https://example.test/v1/embeddings', model: 'x', timeoutMs: 1001 }))
    .toThrow(/100..1000ms/);
  const server = createServer(() => {});
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Fixture HTTP server did not bind');
    const endpoint = 'http://127.0.0.1:' + address.port + '/v1/embeddings';
    const docs = [{ id: 'anvil', title: 'anvil', text: 'Repair durability' }];
    const out = await rankHybridDocumentsAsync(docs, '修理耐久', { embeddings: { endpoint, model: 'timeout-probe', timeoutMs: 100 } });
    expect(out.mode).toBe('hybrid-local');
    expect(out.degradedReason).toMatch(/timeout/i);
    expect(out.results[0]?.doc.id).toBe('anvil');
    const signal = AbortSignal.abort(new Error('cancelled by fixture'));
    await expect(rankHybridDocumentsAsync(docs, '修理耐久', { embeddings: { endpoint, model: 'timeout-probe' }, signal }))
      .rejects.toThrow('cancelled by fixture');
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

it('keeps query pagination in relevance order with no missing or duplicated methods', () => {
  const lib = new MethodLibrary(null);
  const code = 'return await mc.state();';
  const sourceHash = createHash('sha256').update(code).digest('hex');
  for (const [id, description] of [['alpha', 'boat steering'], ['zeta', '坐船过海'], ['beta', 'boat checks']]) {
    lib.save({ id, description, code, parent: null, conditions: [] },
      { id: 1, name: id, sourceHash, startedAt: new Date().toISOString(), status: 'validated', trace: [] }, 'main');
  }
  const read = (limit: number, after?: string) => lib.list({ query: '坐船过海', limit, ...(after ? { after } : {}) }) as {
    next: string | null; methods: Array<{ id: string }>;
  };
  const all = read(3).methods.map(row => row.id);
  expect(all).toHaveLength(3);
  expect(all[0]).toBe('zeta');
  const first = read(1);
  const second = read(1, first.next!);
  const third = read(1, second.next!);
  expect([...first.methods, ...second.methods, ...third.methods].map(row => row.id)).toEqual(all);
  expect(third.next).toBeNull();
});
