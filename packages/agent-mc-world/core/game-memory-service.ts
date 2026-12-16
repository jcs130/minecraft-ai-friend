/** Optional retrieval providers. The local notebook remains the revision/evidence authority. */
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readdir } from 'node:fs/promises';
import { GameMemoryLearning } from './game-memory-learning.ts';
import { OperationExperienceBook } from './operation-experience.ts';
import { JitRlBook } from './jitrl.ts';
import { JitRlTrajectoryBook, TRAJECTORY_OPERATIONS } from './jitrl-trajectory.ts';
import { SceneKnowledgeLibrary } from './scene-knowledge.ts';
import { artifactRef } from './game-memory-learning-contract.ts';
import { memoryRequest, validateMemoryTransport } from './game-memory-http.ts';
import { CPU_MEMORY_VECTOR_VERSION, cpuMemoryVector, cpuMemorySimilarity } from './memory-cpu-vector.ts';
import { GameMemoryBook, MemoryInputError, gameMemoryScopeKey, gameMemoryDigest as digest, type GameMemoryContext, type MemoryCandidate } from './game-memory.ts';
import { MemoryKnowledgeCache, MemoryReplicaLedger, memoryKnowledgeBinding, memoryTarget, type ReplicaReceipt } from './game-memory-redundancy.ts';
import { revisePowerNotebook } from './powercontext-notebook-native.ts';
import { RsiDistiller } from './rsi-loop.ts';

export interface GameMemoryConfig {
  mode: 'local' | 'local-vector' | 'vector' | 'remote';
  endpoint: string; model: string; apiKeyEnv: string; timeoutMs: number;
  provider: 'http' | 'mem0-oss' | 'mem0-platform' | 'bailian' | 'powercontext';
  libraryId: string; projectId: string; scopeId: string;
  searchMode: 'text' | 'vector' | 'hybrid';
  learningEnabled: boolean;
  readPreference: 'local-first' | 'balanced' | 'remote-first';
}
export const GAME_MEMORY_DEFAULTS: GameMemoryConfig = {
  mode: 'local', endpoint: '', model: '', apiKeyEnv: '', timeoutMs: 3000,
  provider: 'http', libraryId: '', projectId: 'agent-mc', scopeId: '', searchMode: 'text', learningEnabled: false, readPreference: 'balanced',
};
export const GAME_MEMORY_CONFIG_SCHEMA = Object.fromEntries(Object.entries({
  mode: { type: 'string', enum: ['local', 'local-vector', 'vector', 'remote'], title: '游戏记忆检索', description: '本地关键词 / 离线 CPU 词元向量混合（不下载模型，不是神经语义模型）/ embeddings 向量 / 外挂记忆服务。外部服务故障时回退关键词，并报告降级。' },
  endpoint: { type: 'string', title: '记忆服务地址', description: '向量模式填完整 embeddings URL；远端模式填服务根地址。留空不连接。' },
  model: { type: 'string', title: '向量模型名称', description: '仅向量模式使用，调用兼容 embeddings 的接口。更换后需要按需重新索引旧笔记。' },
  apiKeyEnv: { type: 'string', title: '记忆服务密钥环境变量', description: '填写环境变量名称，不填写密钥本身。' },
  timeoutMs: { type: 'integer', minimum: 100, maximum: 30000, title: '记忆服务超时（毫秒）' },
  provider: { type: 'string', enum: ['http', 'mem0-oss', 'mem0-platform', 'bailian', 'powercontext'], title: '外挂记忆接口' },
  libraryId: { type: 'string', title: '百炼记忆库 ID', description: '可选，空值使用服务端默认记忆库。' },
  projectId: { type: 'string', title: '记忆项目 ID', description: '外挂服务使用的项目隔离名称；角色与服务器继续单独隔离。' },
  scopeId: { type: 'string', title: 'PowerContext Scope ID', description: '填写已配置且有权访问的 Scope；插件不会创建或枚举 Scope。游戏记录仍按服务器与角色隔离。' },
  learningEnabled: { type: 'boolean', title: '启用服务端经验整理', description: '仅 PowerContext 或通用 HTTP 桥接。需绑定该服务器、账号和角色专用的已有 Scope；允许显式提交游戏证据和生成待审核候选，人工审核在记忆服务完成。默认关闭。' },
  searchMode: { type: 'string', enum: ['text', 'vector', 'hybrid'], title: 'PowerContext 检索方式', description: '默认全文检索，不要求向量模型。服务端支持后可选向量或混合检索。' },
  readPreference: { type: 'string', enum: ['local-first', 'balanced', 'remote-first'], title: '本地与云端记忆侧重', description: '本地始终保存原始记录及版本。默认两端并用，Agent 可在每次 search 的 preference 按任务选择侧重。云端故障回退本地，不把历史当当前事实。' },
}).map(([key, schema]) => [`worlds.minecraft.memory.${key}`, { ...schema, 'x-hot': true }]));

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const idOf = (e: Pick<MemoryCandidate, 'id' | 'revision'>) => `${e.id}:${e.revision}`;
type RemoteClaim = { id: string; revision: number; hash: string };
function verifiedMatches(claims: RemoteClaim[], entries: MemoryCandidate[]) {
  const byId = new Map(entries.map(e => [e.id, e]));
  return [...new Set(claims.flatMap(claim => {
    const entry = byId.get(claim.id);
    return entry && entry.revision === claim.revision && digest(entry) === claim.hash ? [idOf(entry)] : [];
  }))];
}
function pendingCorrection(receipt: ReplicaReceipt | undefined, revision: number, contentHash: string): boolean {
  return !!receipt && revision > 1 && (receipt.revision !== revision || receipt.contentHash !== contentHash
    || receipt.status !== 'stored' || !!receipt.pendingCorrection || receipt.nativeRevisions !== true);
}
const vector = (v: unknown): number[] => {
  if (!Array.isArray(v) || v.length < 1 || v.length > 8192 || v.some(n => typeof n !== 'number' || !Number.isFinite(n))) throw new Error('Invalid embedding vector');
  const norm = Math.hypot(...v);
  if (!norm || !Number.isFinite(norm)) throw new Error('Invalid embedding norm');
  return v.map(n => n / norm);
};

export class GameMemoryService {
  constructor(private readonly book: GameMemoryBook, private readonly directory: string | null,
    private readonly request: typeof fetch = fetch) {}

  private powerScope(cfg: GameMemoryConfig): string {
    if (!cfg.scopeId.trim() || cfg.scopeId.length > 256) throw new Error('Configure an existing PowerContext scopeId');
    return cfg.scopeId;
  }

  private async post(cfg: GameMemoryConfig, suffix: string, body: unknown, signal?: AbortSignal): Promise<Record<string, unknown>> {
    return (await memoryRequest(this.request, cfg, suffix, body, signal)).data;
  }

  private async embed(cfg: GameMemoryConfig, input: string, signal?: AbortSignal): Promise<number[]> {
    if (!cfg.model.trim()) throw new Error('Configure an embedding model');
    const data = await this.post(cfg, '', { model: cfg.model, input, encoding_format: 'float' }, signal);
    const rows = data.data as Array<{ embedding?: unknown; index?: number }>;
    if (!Array.isArray(rows) || rows.length !== 1 || (rows[0].index !== undefined && rows[0].index !== 0)) throw new Error('Invalid embedding response');
    return vector(rows[0].embedding);
  }

  private vectorPath(cfg: GameMemoryConfig, scope: string, id: string): string {
    if (!this.directory || !/^[a-f0-9]{64}$/.test(scope) || !/^[\w-]{36}$/.test(id)) throw new Error('Invalid vector storage scope');
    return join(this.directory, 'vectors', hash(cfg.endpoint + '\n' + cfg.model), scope, id + '.json');
  }

  private async index(cfg: GameMemoryConfig, scope: string, entry: MemoryCandidate, ctx: GameMemoryContext, signal?: AbortSignal, known?: ReplicaReceipt['artifacts'], allowInitial = false) {
    if (cfg.mode === 'vector') {
      const values = await this.embed(cfg, entry.summary + '\n' + entry.content, signal);
      signal?.throwIfAborted();
      const file = this.vectorPath(cfg, scope, entry.id), temp = file + '.' + randomUUID() + '.tmp';
      mkdirSync(join(file, '..'), { recursive: true });
      try { writeFileSync(temp, JSON.stringify({ hash: digest(entry), revision: entry.revision, values }), { mode: 0o600, flag: 'wx' }); renameSync(temp, file); }
      finally { rmSync(temp, { force: true }); }
      return { status: 'indexed', mode: 'vector' };
    }
    if (cfg.mode !== 'remote') return { status: 'local-only' };
    const meta = { mc_scope: scope, mc_id: entry.id, mc_revision: entry.revision, mc_hash: digest(entry) };
    const serialized = JSON.stringify({ protocol: 'agent-mc-memory/v1', ...meta, entry });
    const common = { user_id: scope, ...(cfg.libraryId ? { memory_library_id: cfg.libraryId } : {}), ...(cfg.projectId ? { project_id: cfg.projectId } : {}) };
    let reply: Record<string, unknown>;
    if (cfg.provider === 'powercontext') {
      if (Buffer.byteLength(serialized, 'utf8') > 8192) throw new Error('PowerContext memory exceeds 8192 UTF-8 bytes; local note preserved');
      if (entry.revision > 1) {
        const versions = Array.from({ length: entry.revision }, (_, i) => {
          const version = this.canonical(this.book.execute({ action: 'get', id: entry.id, revision: i + 1 },
            ctx).entry as MemoryCandidate);
          return { revision: version.revision, hash: digest(version), text: JSON.stringify({ protocol: 'agent-mc-memory/v1',
            mc_scope: scope, mc_id: version.id, mc_revision: version.revision, mc_hash: digest(version), entry: version }) };
        });
        const corrected = await revisePowerNotebook(this.request, cfg, scope, entry.id, versions, signal, known, allowInitial);
        return { mode: 'remote', provider: cfg.provider, status: 'stored', scopeId: cfg.scopeId, ...corrected, searchVerified: false };
      }
      reply = await this.post(cfg, '/v1/memory/remember', {
        scope_id: this.powerScope(cfg), kind: `agent-mc:${scope}`, text: serialized,
      }, signal);
    } else if (cfg.provider === 'bailian') reply = await this.post(cfg, '/add', { ...common, custom_content: serialized, meta_data: meta }, signal);
    else if (cfg.provider === 'http') reply = await this.post(cfg, '/upsert', { protocol: 'agent-mc-memory/v1', namespace: scope, key: idOf(entry), entry, metadata: meta }, signal);
    else if (['mem0-oss', 'mem0-platform'].includes(cfg.provider)) reply = await this.post(cfg,
      cfg.provider === 'mem0-oss' ? '/memories' : '/v3/memories/add/',
      { user_id: scope, messages: [{ role: 'user', content: serialized }], metadata: meta, infer: false }, signal);
    else throw new Error('Unknown memory provider');
    const pending = reply.status === 'PENDING';
    if (reply.status === 'FAILED' || reply.error) throw new Error('Remote memory write rejected');
    const powerRecords = cfg.provider === 'powercontext' && Array.isArray(reply.records) ? reply.records.filter(r => r?.text === serialized
      && r?.artifact?.family === 'atomic-memory' && artifactRef.safeParse(r.artifact).success).slice(0, 100) : [];
    const confirmed = cfg.provider === 'powercontext' ? powerRecords.length > 0
      : cfg.provider === 'http' ? reply.status === 'stored'
      : cfg.provider === 'bailian' ? Array.isArray(reply.memory_nodes) && reply.memory_nodes.length > 0
        : Array.isArray(reply.results) && reply.results.length > 0;
    return { mode: 'remote', provider: cfg.provider, status: pending ? 'pending' : confirmed ? 'stored' : 'unverified',
      ...(cfg.provider === 'powercontext' ? { artifacts: powerRecords.map(r => r.artifact), scopeId: cfg.scopeId } : {}),
      eventId: typeof reply.event_id === 'string' ? reply.event_id.slice(0, 120) : null, searchVerified: false };
  }

  private async remoteClaims(cfg: GameMemoryConfig, scope: string, query: string, signal?: AbortSignal): Promise<RemoteClaim[]> {
    let reply: Record<string, unknown>;
    if (cfg.provider === 'powercontext') {
      if (!['text', 'vector', 'hybrid'].includes(cfg.searchMode)) throw new Error('Invalid PowerContext search mode');
      reply = await this.post(cfg, '/v1/atomic-memory/search', {
        scope_id: this.powerScope(cfg), kind: `agent-mc:${scope}`, query, limit: 40, mode: cfg.searchMode,
      }, signal);
    }
    else if (cfg.provider === 'bailian') reply = await this.post(cfg, '/memory_nodes/search', { user_id: scope,
      messages: [{ role: 'user', content: query }], top_k: 40, ...(cfg.libraryId ? { memory_library_id: cfg.libraryId } : {}),
      ...(cfg.projectId ? { project_id: cfg.projectId } : {}) }, signal);
    else if (cfg.provider === 'http') reply = await this.post(cfg, '/search', { protocol: 'agent-mc-memory/v1', namespace: scope, query, limit: 40 }, signal);
    else if (['mem0-oss', 'mem0-platform'].includes(cfg.provider)) reply = await this.post(cfg,
      cfg.provider === 'mem0-oss' ? '/search' : '/v3/memories/search/', { query, filters: { user_id: scope }, top_k: 40 }, signal);
    else throw new Error('Unknown memory provider');
    const rows = cfg.provider === 'powercontext' ? reply.hits : cfg.provider === 'bailian' ? reply.memory_nodes : reply.results;
    if (!Array.isArray(rows)) throw new Error('Memory service search returned no result list');
    return rows.slice(0, 100).flatMap(row => {
      let meta = row?.metadata ?? row?.meta_data;
      if (cfg.provider === 'powercontext') {
        if (row?.memory?.artifact?.family !== 'atomic-memory' || row?.memory?.kind !== `agent-mc:${scope}`
          || row?.memory?.state !== 'active' || typeof row.memory.text !== 'string') return [];
        try { const data = JSON.parse(row.memory.text); if (data.protocol !== 'agent-mc-memory/v1') return []; meta = data; }
        catch { return []; }
      }
      if (meta?.mc_scope !== scope || typeof meta.mc_id !== 'string' || !/^[\w-]{1,48}$/.test(meta.mc_id)
        || !Number.isInteger(meta.mc_revision) || meta.mc_revision < 1 || meta.mc_revision > 32
        || typeof meta.mc_hash !== 'string' || !/^[a-f0-9]{64}$/.test(meta.mc_hash)) return [];
      return [{ id: meta.mc_id, revision: meta.mc_revision, hash: meta.mc_hash }];
    });
  }

  async execute(args: Record<string, unknown>, ctx: GameMemoryContext, config: Partial<GameMemoryConfig> = {}, signal?: AbortSignal): Promise<Record<string, unknown>> {
    signal?.throwIfAborted();
    const cfg = { ...GAME_MEMORY_DEFAULTS, ...config };
    // Local model-organized guidance must not wait for a remote memory service.
    if (args.action === 'scene') return new SceneKnowledgeLibrary(this.book).execute(args, ctx);
    if (args.action === 'experience') {
      if (!this.directory) throw new Error('Persistent dataDir is required for operation experience');
      if (args.operation !== undefined && typeof args.operation !== 'string') throw new MemoryInputError('Experience operation must be one string');
      if (args.operation === 'distill') {
        const input = (args.input ?? {}) as Record<string, unknown>;
        if (typeof input !== 'object' || Array.isArray(input) || Object.entries(input).some(([key, value]) =>
          !['minRepeats', 'maxLessons', 'scanLimit'].includes(key) || !Number.isInteger(value))) {
          throw new MemoryInputError('distill input accepts integer minRepeats, maxLessons, scanLimit only');
        }
        return {
          protocol: 'agent-mc-experience/v1',
          operation: 'distill',
          historical: true, goalVerified: false,
          ...new RsiDistiller(this.directory).distillOperations(ctx, {
            ...(typeof input.minRepeats === 'number' ? { minRepeats: input.minRepeats } : {}),
            ...(typeof input.maxLessons === 'number' ? { maxLessons: input.maxLessons } : {}),
            ...(typeof input.scanLimit === 'number' ? { scanLimit: input.scanLimit } : {}),
          }),
        };
      }
      const book = new OperationExperienceBook(this.directory);
      if ((TRAJECTORY_OPERATIONS as readonly string[]).includes(String(args.operation)))
        return new JitRlTrajectoryBook(this.directory, (scope, id) => book.get(scope, id)).execute(args, ctx);
      if (['policy_help', 'policy_status', 'rank', 'feedback'].includes(String(args.operation)))
        return new JitRlBook(this.directory, (scope, id) => book.get(scope, id)).execute(args, ctx);
      const result = await book.query(args, ctx, this.book);
      return args.operation === 'help' || !args.operation ? { ...result,
        policyLearning: 'Use experience/trajectory_help for completed multi-step trajectories, discounted returns, versioned scoring, explicit adoption and retrieval. policy_help retains the older single-step measured rank/feedback API.' } : result;
    }
    if (args.action === 'search' && args.preference !== undefined) cfg.readPreference = args.preference as GameMemoryConfig['readPreference'];
    if (!['local', 'local-vector', 'vector', 'remote'].includes(cfg.mode)) throw new Error('Unknown memory mode');
    if (!['local-first', 'balanced', 'remote-first'].includes(cfg.readPreference)) throw new Error('Unknown memory read preference');
    if (args.action === 'service') {
      if (ctx.serviceScope && (ctx.serviceScope.account !== ctx.scope.account || ctx.serviceScope.agent !== ctx.scope.agent))
        throw new Error('Service scope must retain the active game account and agent');
      // serviceScope describes the account provider. It cannot broaden a native
      // world notebook, even on routes where the caller has no physical body.
      // PowerContext's remote scope has a single owner; a prior server-wide
      // binding must be explicitly migrated instead of silently mixed.
      if (ctx.serviceScope && ctx.serviceScope.realm !== ctx.scope.realm) {
        let origin: unknown, world: unknown;
        try { [origin, world] = JSON.parse(ctx.scope.realm); } catch { /* opaque */ }
        if (origin !== ctx.serviceScope.realm && typeof origin === 'string') {
          try { [origin] = JSON.parse(origin); } catch { /* no virtual host */ }
        }
        if (origin !== ctx.serviceScope.realm) throw new Error('This service Scope is bound to another server/account/agent');
        if (args.operation !== 'help' && (world === 'unobserved-world' || (Array.isArray(world) && world[0] === 'unknown-world')))
          throw new Error('Wait for native world identity before remote learning');
      }
      const scope = this.book.execute({ action: 'search', limit: 1, query: '' }, ctx).scopeKey;
      const prepare = args.operation === 'prepare' && cfg.mode === 'remote' && cfg.provider === 'powercontext';
      if (prepare) {
        await this.requirePrivatePowerScope(cfg, String(scope));
        if (await this.hasPendingPowerCorrection(cfg, String(scope), ctx, signal))
          throw new Error('A local notebook correction has unconfirmed remote replication; use local search and explicitly reconcile sync before prepared remote recall');
      }
      const result = await new GameMemoryLearning(this.directory, this.request).execute(args, String(scope), cfg, signal);
      // A sibling world may have started replicating while the HTTP request was in flight.
      if (prepare) await this.requirePrivatePowerScope(cfg, String(scope));
      return result;
    }
    if (args.action === 'replication') {
      if (Object.keys(args).some(k => !['action', 'limit', 'offset'].includes(k))) throw new Error('replication only accepts limit and offset');
      const result = this.book.execute({ action: 'search', dimension: '*', includeArchived: true, limit: args.limit, offset: args.offset }, ctx);
      const scope = String(result.scopeKey), page = result.entries as MemoryCandidate[];
      const ledger = cfg.mode === 'remote'
        ? new MemoryReplicaLedger(this.directory).getMany(memoryTarget(cfg, scope), scope, page.map(e => e.id)) : {};
      const entries = page.map(entry => {
        const full = this.canonical(this.book.execute({ action: 'get', id: entry.id }, ctx).entry as MemoryCandidate);
        const receipt = ledger[entry.id], matches = receipt?.revision === entry.revision && receipt.contentHash === digest(full);
        return { id: entry.id, revision: entry.revision, summary: entry.summary, archived: entry.archived,
          state: cfg.mode !== 'remote' ? 'local-only' : matches ? receipt.status : 'not-recorded',
          receipt: receipt ?? null, currentRevisionConfirmed: !!matches && receipt.status === 'stored' };
      });
      return { ...result, entries, remoteConfigured: cfg.mode === 'remote', localAuthoritative: true,
        recovery: 'sync one id with expectedRevision. Pending/unknown dispatches are reconciled by an exact remote match, never automatically re-sent. not-recorded may include pre-ledger writes. This is replication of current notes, not a full disaster-recovery backup.' };
    }
    if (args.action === 'get') return this.book.getHistorical(args, ctx, signal);
    if (args.action === 'sync') {
      if (Object.keys(args).some(k => !['action', 'id', 'expectedRevision'].includes(k))) throw new Error('sync only accepts id and expectedRevision');
      const result = await this.book.getHistorical({ action: 'get', id: args.id }, ctx, signal);
      const current = result.entry as MemoryCandidate & { coldArchived?: boolean };
      if (current.coldArchived) throw new Error('Memory was rotated to cold archive and is read-only; sync applies only to active notebook entries');
      if (args.expectedRevision !== current.revision) throw new Error('Revision conflict; get current note before sync');
      return { ...result, index: await this.tryIndex(cfg, String(result.scopeKey), this.canonical(current), ctx, signal, true) };
    }
    let candidates: MemoryCandidate[] = [], lexical: MemoryCandidate[] = [];
    const result = this.book.execute(args, ctx, {
      candidates: entries => { candidates = entries; }, lexical: entries => { lexical = entries; },
      protectRotation: cfg.mode === 'remote' && cfg.provider === 'powercontext' ? entries => {
        const revised = entries.filter(e => e.revision > 1);
        if (!revised.length) return new Set();
        const scope = gameMemoryScopeKey(ctx.scope);
        const receipts = new MemoryReplicaLedger(this.directory).getMany(memoryTarget(cfg, scope), scope, revised.map(e => e.id));
        return new Set(revised.filter(e => pendingCorrection(receipts[e.id], e.revision, digest(e))).map(e => e.id));
      } : undefined,
    });
    if (args.action === 'help' || !args.action) return { ...result, retrievalMode: cfg.mode, serviceLearning: { enabled: cfg.learningEnabled, help: 'Use action:service,operation:help for optional evidence, reviewed experience and bounded context workflows.' },
      redundancy: { local: 'authoritative versioned evidence and offline retrieval', remote: 'replica, semantic retrieval and explicitly requested learning', readPreference: cfg.readPreference,
        syncStatus: 'action:replication', serviceReadFallback: 'Exact previously read historical prepare/artifact/source results may fall back to a bounded local cache during service outages; stale results stay labelled.' },
      retrievalHelp: 'Local storage remains active in every mode. Only game notes are sent. replication lists current revision sync receipts across restart; sync(id,expectedRevision) indexes a pre-existing note or reconciles pending/unknown writes without replay. Remote matches must agree with local scope, revision and content hash. This is not a full-history backup: restore/migrate local notebooks for another machine.' };
    if (args.action === 'consolidate') return result;
    if (cfg.mode === 'local') return result;
    if (cfg.mode === 'local-vector') {
      if (args.action !== 'search' || !String(args.query ?? '').trim()) return result;
      const query = cpuMemoryVector(String(args.query));
      const similar = candidates.map(entry => ({ id: idOf(entry), score: cpuMemorySimilarity(query,
        cpuMemoryVector(entry.summary + '\n' + entry.content + '\n' + entry.tags.join(' '))) }))
        .filter(row => row.score > .08).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
      signal?.throwIfAborted();
      const ranks = new Map<string, number>();
      [lexical.map(idOf), similar.map(row => row.id)].forEach(list => list.forEach((id, index) =>
        ranks.set(id, (ranks.get(id) ?? 0) + 1 / (61 + index))));
      return { ...this.book.execute(args, ctx, { ranks }), retrieval: { mode: 'local-vector',
        backend: CPU_MEMORY_VECTOR_VERSION, fusion: 'reciprocal-rank', neuralModel: false,
        remoteConsulted: false, candidates: candidates.length, vectorMatches: similar.length } };
    }
    if (result.saved) return { ...result, index: await this.tryIndex(cfg, String(result.scopeKey), this.canonical(result.entry as MemoryCandidate), ctx, signal) };
    if (args.action !== 'search' || !String(args.query ?? '').trim()) return result;
    if (cfg.readPreference === 'local-first' && lexical.length >= Number(args.limit ?? 8) + Number(args.offset ?? 0))
      return { ...result, retrieval: { mode: 'local', requested: cfg.mode, readPreference: cfg.readPreference, remoteConsulted: false, reason: 'Local matches fill the requested page; external retrieval remains available with balanced or remote-first preference.' } };
    const scope = String(result.scopeKey);
    try {
      let semantic: string[] = [], indexed = 0;
      const ranks = new Map<string, number>();
      const weights = cfg.readPreference === 'local-first' ? [3, 1] : cfg.readPreference === 'remote-first' ? [1, 3] : [1, 1];
      const fuse = () => [lexical.map(idOf), semantic].forEach((list, index) => list.forEach((id, i) =>
        ranks.set(id, (ranks.get(id) ?? 0) + weights[index] / (60 + i + 1))));
      let resolved: Record<string, unknown> | undefined;
      if (cfg.mode === 'vector') {
        const query = await this.embed(cfg, String(args.query), signal);
        semantic = candidates.flatMap(e => {
          try { const item = JSON.parse(readFileSync(this.vectorPath(cfg, scope, e.id), 'utf8'));
            if (item.hash !== digest(e) || item.revision !== e.revision) return [];
            const values = vector(item.values); if (values.length !== query.length) return []; indexed++;
            const score = values.reduce((n, v, i) => n + v * query[i], 0);
            return score > 0 ? [{ id: idOf(e), score }] : [];
          } catch { return []; }
        }).sort((a, b) => b.score - a.score).map(e => e.id);
      } else {
        const claims = await this.remoteClaims(cfg, scope, String(args.query), signal);
        if (gameMemoryScopeKey(ctx.scope) !== scope) throw new Error('Game memory scope changed during lookup');
        if (cfg.provider === 'powercontext') {
          const known = new Set(candidates.map(entry => entry.id));
          const ids = new Set(claims.map(c => c.id).filter(id => !known.has(id)));
          resolved = await this.book.searchReferenced(args, ctx, ids, { ranks, candidates: current => {
            semantic = verifiedMatches(claims, current);
            fuse();
          } }, signal);
        } else semantic = verifiedMatches(claims, candidates);
      }
      signal?.throwIfAborted();
      if (!resolved) fuse();
      // Re-read after network wait: revisions/archives may have changed. Never return old remote copies as current notes.
      return { ...(resolved ?? this.book.execute(args, ctx, { ranks })), retrieval: { mode: cfg.mode, fusion: 'reciprocal-rank', readPreference: cfg.readPreference, remoteConsulted: true,
        ...(cfg.mode === 'vector' ? { indexed, candidates: candidates.length, incompleteIndex: indexed < candidates.length } : { acceptedRemoteMatches: semantic.length }) } };
    } catch (error) {
      if (signal?.aborted) throw error;
      return { ...this.book.execute(args, ctx), retrieval: { mode: 'local', requested: cfg.mode, degraded: true, reason: String(error) } };
    }
  }

  private canonical(e: MemoryCandidate): MemoryCandidate {
    const { id, revision, recordedAt, kind, summary, content, dimension, tags, source, expiresAt, archived,
      validFrom, validUntil, supersededBy, claimKey, ttlClass, verifiedAt, entityRefs } = e;
    return {
      id, revision, recordedAt, kind, summary, content, dimension, tags, source, expiresAt, archived,
      ...(validFrom !== undefined ? { validFrom } : {}),
      ...(validUntil !== undefined ? { validUntil } : {}),
      ...(supersededBy !== undefined ? { supersededBy } : {}),
      ...(claimKey !== undefined ? { claimKey } : {}),
      ...(ttlClass !== undefined ? { ttlClass } : {}),
      ...(verifiedAt !== undefined ? { verifiedAt } : {}),
      ...(entityRefs !== undefined ? { entityRefs } : {}),
    };
  }

  /**
   * PowerContext prepare accepts a whole service scope, unlike atomic search
   * which validates exact local IDs, hashes and kinds. Refuse broad summaries
   * on a known shared target. Only list filenames on explicit prepare, never
   * read other owners' notes. Sharded ledgers retain their legacy index.
   */
  private async requirePrivatePowerScope(cfg: GameMemoryConfig, scope: string) {
    const dir = this.directory;
    if (!dir) return;
    const names = async (path: string): Promise<string[]> => {
      try { return await readdir(path); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
    };
    const [notes, replicas] = await Promise.all([names(dir), names(join(dir, 'replicas'))]);
    const targets = new Set(replicas);
    for (const file of notes) {
      const owner = /^([a-f0-9]{64})\.(?:json|archive\.jsonl)$/.exec(file)?.[1];
      if (!owner || owner === scope || !targets.has(memoryTarget(cfg, owner) + '.json')) continue;
      new MemoryKnowledgeCache(dir).invalidatePrepared(memoryKnowledgeBinding(cfg, scope), scope);
      throw new Error('Memory service Scope shared by multiple notebooks. Use scoped search or configure a dedicated native-world Scope for prepare.');
    }
  }

  private async hasPendingPowerCorrection(cfg: GameMemoryConfig, scope: string, ctx: GameMemoryContext, signal?: AbortSignal) {
    const receipts = new MemoryReplicaLedger(this.directory).entries(memoryTarget(cfg, scope), scope);
    const remaining = new Set(Object.keys(receipts));
    if (!remaining.size) return false;
    let pending = false;
    // One active snapshot, not a full file re-read per page and per revision.
    this.book.execute({ action: 'search', dimension: '*', includeArchived: true, limit: 1 }, ctx, {
      include: entry => {
        if (remaining.delete(entry.id) && pendingCorrection(receipts[entry.id], entry.revision, digest(entry))) pending = true;
        return false;
      },
    });
    if (pending || !remaining.size) return pending;
    // Older rotations or writes made with another provider must not silently
    // lift the correction fence. Missing evidence fails closed.
    const cold = await this.book.coldFingerprints(ctx, remaining, signal);
    const latest = new MemoryReplicaLedger(this.directory).entries(memoryTarget(cfg, scope), scope);
    if (JSON.stringify(latest) !== JSON.stringify(receipts))
      throw new Error('Replication changed during the correction audit; retry prepare');
    for (const id of remaining) {
      const row = cold.get(id);
      if (!row || pendingCorrection(receipts[id], row.revision, row.digest))
        throw new Error('A local notebook correction or missing replica source requires restoring and reconciling the archived record before remote prepare: ' + id);
    }
    return false;
  }

  private invalidateNotebookContext(cfg: GameMemoryConfig, scope: string, ctx: GameMemoryContext) {
    const cache = new MemoryKnowledgeCache(this.directory), binding = memoryKnowledgeBinding(cfg, scope);
    cache.invalidatePrepared(binding, scope);
    // A service-level prepare can also contain this map's old note. Other identities stay isolated.
    if (ctx.serviceScope?.account === ctx.scope.account && ctx.serviceScope.agent === ctx.scope.agent) {
      const serviceScope = gameMemoryScopeKey(ctx.serviceScope);
      if (serviceScope !== scope) cache.invalidatePrepared(binding, serviceScope);
    }
  }

  private async tryIndex(cfg: GameMemoryConfig, scope: string, e: MemoryCandidate, ctx: GameMemoryContext, signal?: AbortSignal, reconcile = false) {
    try {
      if (cfg.mode !== 'remote') return await this.index(cfg, scope, e, ctx, signal);
      signal?.throwIfAborted();
      validateMemoryTransport(cfg);
      if (!['http', 'mem0-oss', 'mem0-platform', 'bailian', 'powercontext'].includes(cfg.provider)) throw new Error('Unknown memory provider');
      if (cfg.provider === 'powercontext') {
        this.powerScope(cfg);
        const serialized = JSON.stringify({ protocol: 'agent-mc-memory/v1', mc_scope: scope, mc_id: e.id, mc_revision: e.revision, mc_hash: digest(e), entry: e });
        if (Buffer.byteLength(serialized, 'utf8') > 8192) throw new Error('PowerContext memory exceeds 8192 UTF-8 bytes; local note preserved');
      }
      const ledger = new MemoryReplicaLedger(this.directory), target = memoryTarget(cfg, scope), contentHash = digest(e);
      const old = ledger.get(target, scope, e.id);
      if (old?.revision === e.revision && old.contentHash === contentHash) {
        const legacyCorrection = cfg.provider === 'powercontext' && e.revision > 1 && !old.nativeRevisions;
        if (old.status === 'stored' && !legacyCorrection) return { ...old, mode: 'remote', replayed: false };
        if (reconcile) {
          if (cfg.provider === 'powercontext' && e.revision > 1) {
            this.invalidateNotebookContext(cfg, scope, ctx);
            const corrected = await this.index(cfg, scope, e, ctx, signal, old.nativeRevisions ? old.artifacts : undefined);
            if (corrected.status !== 'stored' || !('artifacts' in corrected)) throw new Error('Notebook correction not confirmed');
            ledger.put(target, scope, e.id, { ...old, at: new Date().toISOString(), status: 'stored',
              searchVerified: false, pendingCorrection: false, nativeRevisions: true, artifacts: corrected.artifacts, scopeId: cfg.scopeId });
            return { ...corrected, reconciled: true, replayed: false };
          }
          const matches = verifiedMatches(await this.remoteClaims(cfg, scope, e.summary, signal), [e]);
          signal?.throwIfAborted();
          if (matches.includes(idOf(e))) {
            const receipt: ReplicaReceipt = { ...old, at: new Date().toISOString(), status: 'stored', searchVerified: true };
            ledger.put(target, scope, e.id, receipt);
            return { ...receipt, mode: 'remote', reconciled: true, replayed: false };
          }
        }
        return { ...old, mode: 'remote', replayed: false, automaticRetry: false, needsReconciliation: true,
          guidance: 'No exact remote match confirmed yet. Search absence is not proof the write failed; inspect its remote event or receipt before re-submitting.' };
      }
      const correction = cfg.provider === 'powercontext' && e.revision > 1;
      if (correction) this.invalidateNotebookContext(cfg, scope, ctx);
      const initial: ReplicaReceipt = { revision: e.revision, contentHash, at: new Date().toISOString(), status: 'unverified', searchVerified: false,
        ...(old?.nativeRevisions ? { nativeRevisions: true, artifacts: old.artifacts, scopeId: old.scopeId } : {}),
        ...(correction ? { pendingCorrection: true } : {}) };
      ledger.put(target, scope, e.id, initial); // Persist uncertainty before dispatch; process loss must not invite a duplicate write.
      const indexed = await this.index(cfg, scope, e, ctx, signal, old?.nativeRevisions ? old.artifacts : undefined, !old);
      ledger.put(target, scope, e.id, { ...initial, at: new Date().toISOString(),
        status: indexed.status === 'stored' ? 'stored' : indexed.status === 'pending' ? 'pending' : 'unverified',
        eventId: 'eventId' in indexed ? indexed.eventId : null,
        ...('artifacts' in indexed ? { artifacts: indexed.artifacts, scopeId: indexed.scopeId } : {}),
        ...(cfg.provider === 'powercontext' && indexed.status === 'stored' ? { nativeRevisions: true } : {}),
        ...(correction ? { pendingCorrection: indexed.status !== 'stored' } : {}) });
      return indexed;
    }
    catch (error) { return { status: 'unverified', mode: cfg.mode, reason: String(error), localSaved: true, automaticRetry: false }; }
  }
}
