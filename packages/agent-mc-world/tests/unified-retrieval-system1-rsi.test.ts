import { installWorldIdentity } from '../core/world-scope.ts';
import { ClientOperationLearning } from '../src/client/operation-learning.ts';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MINECRAFT_DEFAULTS } from '../core/config.ts';
import { GameMemoryBook, type GameMemoryContext } from '../core/game-memory.ts';
import { queryMinecraftKnowledge } from '../core/knowledge.ts';
import { MethodLibrary } from '../core/method-library.ts';
import { METHOD_ADAPTER, type MethodRun } from '../core/method-runner.ts';
import { OperationExperienceBook } from '../core/operation-experience.ts';
import { RsiDistiller } from '../core/rsi-loop.ts';
import { readSkillHelp } from '../core/skills.ts';
import { PROCEDURE_RECEIPT_SCHEMA, type ProcedureReceipt } from '../core/support/procedure.ts';
import { rankHybridDocuments, rankHybridDocumentsAsync } from '../core/unified-retrieval.ts';
import { MinecraftWorld } from '../core/world.ts';
import { nullLogger, readToolHelp } from '../src/client/index.ts';
import { createDecisionPort, createOpenAiDecisionPort, System1Router } from '../src/decisions/index.ts';
import { methodHarness } from './method-harness.ts';

const dirs: string[] = [];
const movementEvidence = [{ call: 1, method: 'do', result: { accepted: true, done: true, kind: 'done', taskId: 1,
  steps: [{ outcome: 'ok', observedEffect: { schema: 'agent-mc-observed-effect/v1', coverage: 'client-visible-only',
    status: 'changed', changed: { position: true } } }] } }];
function tempDir(prefix = 'mc-unified-rsi-'): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}
afterEach(() => {
  vi.unstubAllGlobals();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function validated(name: string, code: string): MethodRun {
  return {
    id: 1,
    name,
    sourceHash: createHash('sha256').update(code).digest('hex'),
    startedAt: new Date().toISOString(),
    status: 'validated',
    trace: [],
  };
}

describe('Unified Hybrid Retrieval + System 1 + RSI Loop', () => {
  it('ranks Chinese/English intent aliases and optional embeddings accurately while preserving exact priority', async () => {
    const docs = [
      { id: 'smelt', title: 'smelt', text: 'Use a furnace to smelt raw ores or cook food.' },
      { id: 'anvil', title: 'anvil', text: 'Combine tools, apply enchanted books, and repair durability on an anvil.' },
      { id: 'swim', title: 'swim', text: 'Swim across rivers and dive underwater safely.' },
      { id: 'attack', title: 'attack', text: 'Melee or ranged attack against hostile targets.' },
    ];
    const repair = rankHybridDocuments(docs, '我想修理一下快坏了的附魔工具耐久', { limit: 2 });
    expect(repair[0]?.doc.id).toBe('anvil');

    const water = rankHybridDocuments(docs, '水下潜水怎么安全换气', { limit: 2 });
    expect(water[0]?.doc.id).toBe('swim');

    const exact = rankHybridDocuments(docs, 'smelt', { limit: 1 });
    expect(exact[0]?.doc.id).toBe('smelt');

    // Optional embeddings upgrade + graceful fallback
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body ?? '{}')) as { input: string[] };
      const vecs = payload.input.map(t => (t.includes('anvil') || t.includes('耐久') ? [1, 0] : [0, 1]));
      return new Response(JSON.stringify({ data: vecs.map(embedding => ({ embedding })) }), { status: 200 });
    });
    const sem = await rankHybridDocumentsAsync(docs, '耐久', {
      limit: 2,
      embeddings: { endpoint: 'http://127.0.0.1:8000/v1/embeddings', model: 'jina-test' },
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(sem.mode).toBe('hybrid-semantic');
    expect(sem.results[0]?.doc.id).toBe('anvil');

    const degraded = await rankHybridDocumentsAsync(docs, '修理耐久', {
      limit: 2,
      embeddings: { endpoint: 'http://127.0.0.1:8000/v1/embeddings', model: 'jina-test' },
      fetchImpl: (async () => new Response('down', { status: 503 })) as unknown as typeof fetch,
    });
    expect(degraded.mode).toBe('hybrid-local');
    expect(degraded.results[0]?.doc.id).toBe('anvil');
    expect(degraded.degradedReason).toContain('503');
  });

  it('reranks a full cold shortlist within a ten-input embedding limit and reuses document vectors', async () => {
    const docs = Array.from({ length: 12 }, (_, i) => ({ id: `limited-${i}`, title: `Travel option ${i}`, text: 'boat travel' }));
    const fetchMock = vi.fn<typeof fetch>(async (_url, init) => {
      const { input } = JSON.parse(String(init?.body)) as { input: string[] };
      if (input.length > 10) return new Response('Too many inputs', { status: 400 });
      return Response.json({ data: input.map((_, index) => ({ index, embedding: [1, 0] })) });
    });
    const options = { embeddings: { endpoint: 'http://127.0.0.1:8000/v1/embeddings', model: 'limited-fixture' }, fetchImpl: fetchMock };
    const cold = await rankHybridDocumentsAsync(docs, 'boat travel', options);
    const warm = await rankHybridDocumentsAsync(docs, 'boat travel', options);
    expect(cold.mode).toBe('hybrid-semantic');
    expect(warm).toEqual(cold);
    expect(fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).input.length)).toEqual([10, 1]);
  });

  it('recalls exact skill contracts and tool specs by natural-language query', async () => {
    const repairHelp = readSkillHelp({ query: '修理附魔装备耐久', limit: 3 });
    expect('text' in repairHelp && repairHelp.text).toContain('"skill":"anvil"');
    expect('error' in readSkillHelp({ query: '修理', skill: 'anvil' })).toBe(true);
    expect('error' in readSkillHelp({ limit: 2 })).toBe(true);

    const world = new MinecraftWorld({ cfg: structuredClone(MINECRAFT_DEFAULTS) });
    const tools = world.tools();
    const res = JSON.parse(readToolHelp(tools, { query: '建筑拍照复盘外观', limit: 3 }).text);
    expect(res.tools.some((t: { name: string }) => t.name === 'mc_review_view' || t.name === 'mc_photo')).toBe(true);
    expect(readToolHelp(tools, { query: 'test', name: 'mc_bag' }).failed).toBe(true);
    expect(readToolHelp(tools, { limit: 3 }).failed).toBe(true);
  });

  it('unifies vanilla, server guide, skills, memory, and saved methods in mc_knowledge source:all', async () => {
    const dir = tempDir('mc-know-all-');
    const cfg = structuredClone(MINECRAFT_DEFAULTS);
    cfg.activeServer = 'demo';
    cfg.knowledge = {
      server: {
        profile: 'demo',
        title: 'Demo Server',
        revision: 'rev-1',
        entries: [
          { id: 'harbor', title: '海港传送与船只补给', summary: '输入 /warp harbor 前往海港租船。', text: '在海港码头可以乘船跨海探索。', reference: 'guide:harbor' },
        ],
      },
    };
    const r = methodHarness('1.21.1', () => new MinecraftWorld({ cfg, dataDir: dir }));
    try {
      const memTool = r.world.tools().find(t => t.name === 'mc_memory')!;
      await memTool.handler({
        action: 'remember',
        kind: 'lesson',
        summary: '坐船跨海前要确认包里有木船',
        content: '水面上 goto 会很慢，先用 craft 造船再使用 ride 或跨海脚本。',
        tags: ['boat', 'lesson'],
        source: { kind: 'agent_note', speaker: 'tester', reference: 'run:1' },
      }, { role: 'main', log: nullLogger() });

      const scriptTool = r.world.tools().find(t => t.name === 'mc_script')!;
      const code = 'return await mc.do(params.blocked ? [{skill:"equip",item:"diamond_sword"}] : [{skill:"control",keys:["forward"],durationMs:200}]);';
      const valOut = await scriptTool.handler({ name: 'cross-sea-boat', code, validate: true, waitMs: 2000 }, { role: 'main', log: nullLogger() }) as { execution: { evidence: { localId: number } } };
      const saveOut = await scriptTool.handler({
        library: {
          op: 'save',
          id: 'cross-sea-boat',
          code,
          parent: null,
          validationRunId: valOut.execution.evidence.localId,
          description: 'Take the first step toward the shore to prepare a boat route across the sea.',
          conditions: ['Ensure boat item in inventory'],
        },
      }, { role: 'main', log: nullLogger() });
      const saved = JSON.parse(typeof saveOut === 'string' ? saveOut : saveOut.text) as { reference: { handle: string; revision: string } };
      const runOut = await scriptTool.handler({ procedure: saved.reference, waitMs: 2000 }, { role: 'main', log: nullLogger() }) as { execution?: { phase?: string } };
      expect(runOut.execution?.phase).toBe('completed');
      const promoteOut = await scriptTool.handler({
        library: { op: 'promote', id: 'cross-sea-boat', reason: 'Observed the expected movement during shore preparation' },
      }, { role: 'main', log: nullLogger() });
      expect(JSON.parse(typeof promoteOut === 'string' ? promoteOut : promoteOut.text)).toMatchObject({ promoted: true, goalVerified: false });
      const pool = async () => {
        const found = await scriptTool.handler({ library: { op: 'candidates', query: '坐船过海' } }, { role: 'main', log: nullLogger() });
        return JSON.parse(typeof found === 'string' ? found : found.text).candidates;
      };
      expect(await pool()).toMatchObject([{ id: 'cross-sea-boat' }]);

      const knowTool = r.world.tools().find(t => t.name === 'mc_knowledge')!;
      const out = await knowTool.handler({ source: 'all', query: '坐船过海', limit: 3 }, { role: 'main', log: nullLogger() });
      const parsed = JSON.parse(typeof out === 'string' ? out : out.text);
      expect(parsed.source).toBe('all');
      expect(parsed.sections.vanilla.length).toBeGreaterThan(0);
      expect(parsed.sections.server[0]?.id).toBe('harbor');
      expect(parsed.sections.skills.length).toBeGreaterThan(0);
      expect(parsed.sections.memory.some((m: { summary: string }) => m.summary.includes('木船'))).toBe(true);
      expect(parsed.sections.methods.some((m: { id: string; state: string }) => m.id === 'cross-sea-boat' && m.state === 'adopted')).toBe(true);

      // Missing direct server lookup still keeps empty vanilla match behavior clean
      await expect(queryMinecraftKnowledge({ source: 'all' }, '1.21.1')).rejects.toThrow(/requires query/);

      // Both procedure invocations return; their nested native receipts did
      // not reach the observed game effect and must age the selected version.
      for (const attempts of [1, 2]) {
        await scriptTool.handler({ procedure: saved.reference, params: { blocked: true }, waitMs: 2000 }, { role: 'main', log: nullLogger() });
        expect((await pool()).length).toBe(2 - attempts);
      }
    } finally {
      r.close();
    }
  });

  it('promotes completed methods in 1 step and auto-demotes unhealthy methods after repeated failures', () => {
    const dir = tempDir('mc-rsi-promote-');
    const lib = new MethodLibrary(dir);
    const code = 'return await mc.state();';
    const saved = lib.save({
      id: 'kite-skeleton',
      code,
      parent: null,
      description: 'Strafe and kite skeleton archers cleanly.',
      conditions: ['Has bow or sword'],
    }, validated('kite-skeleton', code), 'system2') as { reference: { handle: string; revision: string } };

    // Cannot promote before a real completed execution exists
    expect(() => lib.promote({ id: 'kite-skeleton', reason: 'Too early' }, 'system2')).toThrow(/completed/);

    // One completed execution with an observed effect qualifies.
    const exec1 = randomUUID();
    lib.recordExecution({
      schema: PROCEDURE_RECEIPT_SCHEMA,
      adapter: METHOD_ADAPTER,
      executionId: exec1,
      mode: 'execution',
      status: 'completed',
      root: saved.reference,
      startedAt: '2026-12-02T01:00:00Z',
      endedAt: '2026-12-02T01:00:02Z',
      invocations: [],
      trace: movementEvidence,
    });
    const promoted = lib.promote({ id: 'kite-skeleton', reason: 'Cleanly avoided arrows' }, 'system2') as { promoted: boolean; executionId: string };
    expect(promoted.promoted).toBe(true);
    expect(promoted.executionId).toBe(exec1);
    expect(lib.system1Candidates('skeleton kite').map(c => c.id)).toEqual(['kite-skeleton']);

    // Two consecutive failures auto-demote it out of System 1 candidate pool.
    for (let i = 1; i <= 2; i++) {
      const failure: ProcedureReceipt = {
        schema: PROCEDURE_RECEIPT_SCHEMA,
        adapter: METHOD_ADAPTER,
        executionId: randomUUID(),
        mode: 'execution',
        status: 'failed',
        root: saved.reference,
        startedAt: `2026-12-02T01:0${i}:00Z`,
        endedAt: `2026-12-02T01:0${i}:02Z`,
        invocations: [],
        trace: [],
      };
      lib.recordExecution(failure);
      lib.recordExecution(failure);
      if (i === 1) expect(lib.system1Candidates('skeleton kite')[0]?.stats?.runs).toBe(2);
    }
    expect(lib.system1Candidates('skeleton kite')).toEqual([]);

    // A completed program without a native effect cannot qualify as an adopted method.
    lib.recordExecution({
      schema: PROCEDURE_RECEIPT_SCHEMA,
      adapter: METHOD_ADAPTER,
      executionId: randomUUID(),
      mode: 'execution',
      status: 'completed',
      root: saved.reference,
      startedAt: '2026-12-02T01:03:00Z',
      endedAt: '2026-12-02T01:03:02Z',
      invocations: [],
      trace: [],
    });
    expect(() => lib.promote({ id: 'kite-skeleton', reason: 'No observed effect' }, 'system2')).toThrow(/recorded game effect/);
  });

  it('distills repeated operation failures via mc_memory and retrieves blocker hints on later tasks', async () => {
    const dir = tempDir('mc-rsi-distill-');
    const memDir = join(dir, 'minecraft-memory');
    const scope = { realm: 'weak:tig.test:25565|', account: 'offline:CorMy', agent: 'CorMy' };
    const book = new OperationExperienceBook(memDir);
    const obs = { at: new Date().toISOString(), dimension: 'overworld', position: { x: 10, y: 64, z: 10 }, health: 20, food: 20, inventory: { raw_iron: 4 } };

    const recordBlocked = (i: number) => {
      const started = book.begin(scope, 'run-1', `req-${i}`, 'mc_do', { steps: [{ skill: 'smelt', item: 'raw_iron', count: 1 }] }, obs);
      book.finish(scope, started.id, { text: 'no solid floor for furnace', failed: false, execution: { kind: 'task', id: `e:${i}`, phase: 'accepted', terminal: false, goalCompleted: false } }, obs, 25);
      book.terminal(scope, started.id, { kind: 'task', id: `e:${i}`, phase: 'blocked', terminal: true, goalCompleted: false,
        evidence: { steps: [{ step: 1, skill: 'smelt', status: 'unchanged' }] } }, obs);
    };
    recordBlocked(1);
    recordBlocked(2);

    const r = methodHarness('1.21.1', () => new MinecraftWorld({ cfg: structuredClone(MINECRAFT_DEFAULTS), dataDir: dir }));
    try {
      const memTool = r.world.tools().find(t => t.name === 'mc_memory')!;
      // Use direct distiller for deterministic scope parity check, plus verify tool exposes experience:distill cleanly
      const distiller = new RsiDistiller(memDir);
      const distilled = distiller.distillOperations({ scope, dimension: 'overworld' }, { minRepeats: 2 });
      expect(distilled.created).toBe(1);
      expect(distilled.clusters).toBe(1);
      expect(distilled.lessons[0]?.skill).toBe('smelt');

      // New evidence for the same pattern updates its count without creating another note.
      recordBlocked(3);
      const secondRun = distiller.distillOperations({ scope, dimension: 'overworld' }, { minRepeats: 2 });
      expect(secondRun.created).toBe(0);
      expect(secondRun.deduplicated).toBe(1);
      expect(secondRun.lessons[0]).toMatchObject({ id: distilled.lessons[0]?.id, count: 3 });
      const unrelated = distiller.blockedHints({ scope, dimension: 'the_nether' }, 'smelt 受阻', { skills: ['smelt'] });
      expect(unrelated.lesson).toBeNull();

      const hint = distiller.blockedHints({ scope, dimension: 'overworld' }, 'smelt 受阻 反复失败');
      expect(hint.lesson?.summary).toContain('smelt');

      const toolDistill = await memTool.handler({ action: 'experience', operation: 'distill', input: { minRepeats: 2 } }, { role: 'main', log: nullLogger() });
      expect(JSON.parse(typeof toolDistill === 'string' ? toolDistill : toolDistill.text).operation).toBe('distill');
    } finally {
      r.close();
    }
  });

  it('deduplicates observed status variants and distills concrete normalized failure causes', () => {
    const dir = tempDir('mc-rsi-cause-');
    const memDir = join(dir, 'minecraft-memory');
    const scope = { realm: 'weak:tig.test:25565|', account: 'offline:CorMy', agent: 'CorMy' };
    const book = new OperationExperienceBook(memDir);
    const obs = { at: new Date().toISOString(), dimension: 'overworld', position: { x: 10, y: 64, z: 10 }, health: 20, food: 20, inventory: { wheat_seeds: 2 } };

    // Same generic failure with different observed statuses ('unchanged' vs 'unavailable') -> 1 lesson, not 2 duplicates
    const r1 = book.begin(scope, 'run-2', 'g1', 'mc_do', { steps: [{ skill: 'tunnel', at: [1, 64, 1] }] }, obs);
    book.finish(scope, r1.id, { text: 'accepted', failed: false, execution: { kind: 'task', id: 'g:1', phase: 'accepted', terminal: false, goalCompleted: false } }, obs, 10);
    book.terminal(scope, r1.id, { kind: 'task', id: 'g:1', phase: 'blocked', terminal: true, goalCompleted: false,
      evidence: { steps: [{ step: 1, skill: 'tunnel', status: 'unchanged' }] } }, obs);

    const r2 = book.begin(scope, 'run-2', 'g2', 'mc_do', { steps: [{ skill: 'tunnel', at: [2, 64, 2] }] }, obs);
    book.finish(scope, r2.id, { text: 'accepted', failed: false, execution: { kind: 'task', id: 'g:2', phase: 'accepted', terminal: false, goalCompleted: false } }, obs, 10);
    book.terminal(scope, r2.id, { kind: 'task', id: 'g:2', phase: 'blocked', terminal: true, goalCompleted: false,
      evidence: { steps: [{ step: 1, skill: 'tunnel', status: 'unavailable' }] } }, obs);

    // Concrete failure cause at different coordinates -> clustered into 1 actionable lesson
    for (const [idx, coords] of [[1, [-1277, 80, -208]], [2, [-1294, 80, -234]]] as const) {
      const h = book.begin(scope, 'run-2', `h-${idx}`, 'mc_do', { steps: [{ skill: 'harvest', block: 'wheat', at: [...coords] }] }, obs);
      book.finish(scope, h.id, { text: 'accepted', failed: false, execution: { kind: 'task', id: `h:${idx}`, phase: 'accepted', terminal: false, goalCompleted: false } }, obs, 10);
      book.terminal(scope, h.id, { kind: 'task', id: `h:${idx}`, phase: 'blocked', terminal: true, goalCompleted: false,
        evidence: { reason: 'Task stopped', steps: [
          { step: 1, skill: 'harvest', outcome: 'fail', decision: { reason: 'pickup-missed' },
            why: `${idx === 1 ? `(${coords.join(', ')})` : `［${coords.join('，')}］`} 掉落物没捡到` },
          { step: 2, skill: 'goto', outcome: 'cut', why: 'Not run after harvest failed' },
        ] } }, obs);
      expect(book.get(scope, h.id).execution).toMatchObject({ code: 'pickup-missed', failedStep: { index: 1, skill: 'harvest' } });
    }

    const distiller = new RsiDistiller(memDir);
    const out = distiller.distillOperations({ scope, dimension: 'overworld' }, { minRepeats: 2 });
    expect(out.created).toBe(2);
    expect(out.lessons.filter(l => l.skill === 'tunnel')).toHaveLength(1);
    const harvestLesson = out.lessons.find(l => l.skill === 'harvest');
    expect(harvestLesson?.summary).toContain('掉落物没捡到');

    const hint = distiller.blockedHints({ scope, dimension: 'overworld' }, 'harvest 掉落物没捡到');
    expect(hint.lesson?.summary).toContain('掉落物没捡到');
  });

  it('explains misplaced experience operations without converting a read into a write', async () => {
    const dir = tempDir();
    const book = new OperationExperienceBook(dir);
    const ctx = { scope: { realm: 'server', account: 'user', agent: 'test' }, dimension: 'overworld' };
    const notes = new GameMemoryBook(dir);
    for (const input of [{ operation: 'list', limit: 20 }, { operation: 'reflect', ids: [] }, { ids: ['#42'] }]) {
      await expect(book.query({ action: 'experience', input }, ctx, notes)).rejects.toThrow(/TOP level.*"operation":"list".*Nothing written/);
    }
    const page = await book.query({ action: 'experience', operation: 'list', input: { operation: 'goto', limit: 5 } }, ctx, notes);
    expect(page.entries).toEqual([]);
  });

  it('reads only the active known world ledger via unified knowledge even for a key containing unknown-world', async () => {
    const dir = tempDir();
    const r = methodHarness('1.21.1', () => new MinecraftWorld({ cfg: structuredClone(MINECRAFT_DEFAULTS), dataDir: dir }));
    try {
      const memory = r.world.tools().find(tool => tool.name === 'mc_memory')!;
      const knowledge = r.world.tools().find(tool => tool.name === 'mc_knowledge')!;
      const host = { role: 'main' as const, log: nullLogger() };
      const remember = (summary: string) => memory.handler({ action: 'remember', kind: 'lesson', summary,
        content: '测试从港口坐船跨海时先核对木船。', source: { kind: 'agent_note', speaker: 'tester' },
      }, host);
      const recall = async () => {
        const reply = await knowledge.handler({ source: 'all', query: '坐船跨海', limit: 3 }, host);
        return JSON.parse(typeof reply === 'string' ? reply : reply.text).sections.memory
          .map((entry: { summary: string }) => entry.summary);
      };
      await remember('坐船跨海：未识别世界时的服务器通用笔记');
      installWorldIdentity(r.bot as any);
      r.bot._client.emit('login', { worldName: 'fixture:unknown-world' });
      await remember('坐船跨海：东港路线');
      expect(await recall()).toEqual(['坐船跨海：东港路线']);
      r.bot._client.emit('respawn', { worldName: 'fixture:western_harbor' });
      await remember('坐船跨海：西港路线');
      expect(await recall()).toEqual(['坐船跨海：西港路线']);
      r.bot._client.emit('respawn', { worldName: 'fixture:unknown-world' });
      expect(await recall()).toEqual(['坐船跨海：东港路线']);
    } finally { r.close(); }
  });

  it('projects a matching route diagnosis to task metadata, never a stale destination or unrelated lesson', async () => {
    const dir = tempDir();
    const r = methodHarness('1.21.1', () => new MinecraftWorld({ cfg: structuredClone(MINECRAFT_DEFAULTS), dataDir: dir }));
    try {
      const world = r.world as any;
      installWorldIdentity(r.bot as any);
      r.bot._client.emit('login', { worldName: 'minecraft:world_new' });
      const facts = () => world.requestFacts();
      const {scope,observation:obs} = facts().experience;
      expect(obs.dimension).toBe('minecraft:world_new');
      const memDir = join(dir, 'minecraft-memory');
      const book = new OperationExperienceBook(memDir);
      const notes = new GameMemoryBook(memDir);
      const ctx = { scope, dimension: obs.dimension, dimensionType: 'overworld' };
      const old = notes.execute({ action:'remember',kind:'lesson',dimension:'minecraft:overworld',summary:'legacy note',
        content:'previous trip',source:{kind:'agent_note'} },ctx).entry as {id:string};
      const oldRef = 'mc-memory:'+old.id+':1';
      expect(notes.currentLessonRef(oldRef,{...ctx,dimensionType:null})).toBeNull();
      expect(notes.currentLessonRef(oldRef,{...ctx,dimension:'minecraft:other'})).toBeNull();
      const memory = world.tools().find((t:any)=>t.name==='mc_memory');
      const invoke = async (args:object) => {
        const response = await memory.handler(args,{role:'main',log:nullLogger()});
        return JSON.parse(typeof response==='string'?response:response.text);
      };
      expect((await invoke({action:'search',query:'legacy note'})).entries[0].id).toBe(old.id);
      const step = (n: number, diagnosis: string) => {
        const why = '探路到 (' + n + ', 65, 285):';
        return { step: 1, skill: 'goto', outcome: 'fail', why, decision: { reason: why + '\n以下仅为路径试算，未执行\n' + diagnosis } };
      };
      for (const i of [1, 2]) {
        const op = book.begin(scope, 'test', String(i), 'mc_do', { steps: [{ skill: 'goto', at: [i,65,285] }] }, obs);
        book.terminal(scope, op.id, { kind: 'task', id: String(i), phase: 'blocked', terminal: true, goalCompleted: false,
          evidence: { steps: [step(i, '目标那一格站不进人')] } }, obs);
        expect(book.get(scope, op.id).execution?.code).toBe('noStand');
      }
      const learned = await invoke({action:'experience',operation:'distill'});
      expect((notes.execute({action:'get',id:learned.lessons[0].id},ctx).entry as any).dimension).toBe('minecraft:world_new');
      expect(learned.created).toBe(1);
      const report = (taskId: number, reason: string) => {
        world.onTaskReport({ kind: 'blocked', taskId, text: 'goto', steps: [step(taskId, reason)] });
        return r.host.events.filter((e: any) => e.type === 'minecraft.task').at(-1)?.meta;
      };
      const repeated = report(3, '目标那一格站不进人');
      expect(repeated?.routeObstacle).toMatchObject({code:'noStand',reason:expect.stringContaining('二维')});
      expect(repeated?.recoveryLesson)
        .toEqual({ id: learned.lessons[0].id, ref: 'mc-memory:'+learned.lessons[0].id+':1', summary: expect.stringContaining('二维') });
      expect(report(4, '目标附近有能容身的空位，但脚下缺少支撑')?.recoveryLesson).toBeUndefined();
      expect(report(5, '未确定具体原因')?.recoveryLesson).toBeUndefined();
      const client = new ClientOperationLearning(dir,'test',facts,()=>scope);
      const cite = (lessonRef:string,id:string) => client.begin({name:'mc_do',tags:['act']} as any,
        {steps:[{skill:'goto',at:[4,5]}],lessonRef},id);
      const ref = (repeated as any).recoveryLesson.ref;
      expect(cite(ref,'same')?.lessonAttribution).toBe('recorded');
      expect(cite(oldRef,'legacy')?.lessonAttribution).toBe('recorded');
      r.bot._client.emit('respawn',{worldName:'minecraft:overworld'});
      expect(facts().experience.scope.realm).not.toEqual(scope.realm);
      expect(cite(ref,'other')?.lessonAttribution).toBe('ignored');
      expect(cite(oldRef,'other-old')?.lessonAttribution).toBe('ignored');
      expect(report(6,'目标那一格站不进人')?.recoveryLesson).toBeUndefined();
    } finally { r.close(); }
  });

  it('routes System 1 selections via OpenAI chat/responses adapters with strict closed-set validation and confidence gates', async () => {
    const dir = tempDir('mc-sys1-');
    const libDir = join(dir, 'methods');
    const memDir = join(dir, 'memory');
    const scope = { realm: 'r', account: 'a', agent: 'CorMy' };
    const ctx: GameMemoryContext = { scope, dimension: 'overworld' };

    const lib = new MethodLibrary(libDir);
    const code = 'return await mc.state();';
    const saved = lib.save({
      id: 'rush-skeleton',
      code,
      parent: null,
      description: 'Close distance on skeleton behind pillar.',
      conditions: ['Sword equipped'],
    }, validated('rush-skeleton', code), 'system2') as { reference: { handle: string; revision: string } };
    lib.recordExecution({
      schema: PROCEDURE_RECEIPT_SCHEMA,
      adapter: METHOD_ADAPTER,
      executionId: randomUUID(),
      mode: 'execution',
      status: 'completed',
      root: saved.reference,
      startedAt: '2026-12-02T03:00:00Z',
      endedAt: '2026-12-02T03:00:01Z',
      invocations: [],
      trace: movementEvidence,
    });
    lib.promote({ id: 'rush-skeleton', reason: 'Works reliably' }, 'system2');

    new GameMemoryBook(memDir).execute({
      action: 'remember',
      kind: 'lesson',
      summary: 'smelt 需要旁边有可放置熔炉的实心平地',
      content: '站在坑里时先挪一步到平坦方块再 smelt。',
      tags: ['smelt', 'furnace'],
      source: { kind: 'agent_note', speaker: 'tester', reference: 'run:2' },
    }, ctx);

    // 1. openai-chat adapter accepts valid choice & converts usage counters
    const chatPort = createDecisionPort(
      () => ({
        protocol: 'openai-chat',
        endpoint: 'http://127.0.0.1:4000/v1/chat/completions',
        model: 'qwen-flash',
        timeoutMs: 1000,
      }),
      {
        fetch: (async () => new Response(JSON.stringify({
          model: 'qwen-flash',
          choices: [{ message: { content: '```json\n{"answers":{"select":{"choice":"method:rush-skeleton","confidence":0.88}}}\n```' } }],
          usage: { prompt_tokens: 180, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 100 } },
        }), { status: 200 })) as unknown as typeof fetch,
      },
    );

    const router = new System1Router({
      decisions: chatPort,
      methodLibrary: lib,
      distiller: new RsiDistiller(memDir),
    });

    const selected = await router.selectTacticOrMethod({
      scene: { hp: 20, target: 'skeleton' },
      query: 'skeleton rush sword',
      baseCandidates: [{ id: 'flee', label: 'Retreat out of sight', kind: 'tactic' }],
      minConfidence: 0.72,
    });
    expect(selected.accepted).toBe(true);
    expect(selected.selected?.id).toBe('method:rush-skeleton');
    expect(selected.selected?.procedure).toEqual(saved.reference);

    // 2. Low-confidence or hallucinated option rejects cleanly without crash
    const lowConfPort = createOpenAiDecisionPort(
      () => ({ protocol: 'openai-responses', endpoint: 'http://127.0.0.1:4000/v1/responses', model: 'qwen-flash', timeoutMs: 1000 }),
      {
        fetch: (async () => new Response(JSON.stringify({
          output_text: JSON.stringify({ answers: { recover: { choice: 'step_onto_flat_block', confidence: 0.55 } } }),
        }), { status: 200 })) as unknown as typeof fetch,
      },
    );
    const lowRouter = new System1Router({ decisions: lowConfPort, methodLibrary: lib, distiller: new RsiDistiller(memDir) });
    const recoveryLow = await lowRouter.selectBlockedRecovery({
      scene: { position: [10, 64, 10] },
      memoryContext: ctx,
      query: 'smelt 放熔炉失败',
      recoveryCandidates: [{ id: 'step_onto_flat_block', label: '移动到旁边实心平地 [11,64,10]', kind: 'recovery' }],
      minConfidence: 0.80,
      attemptCount: 0,
    });
    expect(recoveryLow.action).toBe('defer_to_system2');
    expect(recoveryLow.reason).toBe('low-confidence');
    expect(recoveryLow.hints.lesson?.summary).toContain('smelt');

    // Attempt cap enforces 1-shot guard immediately without hitting network
    const capped = await router.selectBlockedRecovery({
      scene: { position: [10, 64, 10] },
      memoryContext: ctx,
      query: 'smelt 放熔炉失败',
      recoveryCandidates: [{ id: 'step_onto_flat_block', label: '移动', kind: 'recovery' }],
      maxAutoRecoveries: 1,
      attemptCount: 1,
    });
    expect(capped.action).toBe('defer_to_system2');
    expect(capped.reason).toBe('attempt-cap-reached');

    // Hallucinated choice throws from DecisionPort & router falls back gracefully
    const hallucinatingPort = createOpenAiDecisionPort(
      () => ({ protocol: 'openai-chat', endpoint: 'http://127.0.0.1:4000/v1/chat/completions', model: 'qwen-flash' }),
      {
        fetch: (async () => new Response(JSON.stringify({
          choices: [{ message: { content: '{"answers":{"select":{"choice":"invented_hack","confidence":0.99}}}' } }],
        }), { status: 200 })) as unknown as typeof fetch,
      },
    );
    await expect(hallucinatingPort.request({
      state: {},
      questions: { select: { type: 'choice', instructions: 'pick', criteria: { flee: 'retreat' } } },
    })).rejects.toThrow(/Invalid decision choice/);

    const gracefulRouter = new System1Router({ decisions: hallucinatingPort, methodLibrary: lib });
    const fallbackSel = await gracefulRouter.selectTacticOrMethod({
      scene: {},
      query: 'skeleton',
      baseCandidates: [{ id: 'flee', label: 'Retreat', kind: 'tactic' }],
    });
    expect(fallbackSel.accepted).toBe(false);
    expect(fallbackSel.source).toBe('fallback');
    expect(fallbackSel.reason).toBe('error');

    // Rerank fallback works seamlessly even without a DecisionPort
    const noPortRouter = new System1Router({});
    const reranked = await noPortRouter.rerankRecall({
      scene: {},
      query: '修理附魔耐久',
      items: [
        { id: 'cook', title: 'cook', text: 'cook meat in furnace' },
        { id: 'anvil', title: 'anvil', text: 'repair durability with anvil' },
        { id: 'swim', title: 'swim', text: 'swim underwater' },
      ],
      limit: 2,
    });
    expect(reranked.mode).toBe('hybrid-fallback');
    expect(reranked.items[0]?.id).toBe('anvil');
  });
});
