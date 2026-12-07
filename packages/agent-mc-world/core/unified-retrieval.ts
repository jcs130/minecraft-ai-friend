/** Unified zero-dependency hybrid retrieval (BM25-weighted lexical + zh/en aliases + CPU token vectors + optional embeddings). */
import { createHash } from 'node:crypto';
import { memoryRequest } from './game-memory-http.ts';
import { cpuMemorySimilarity, cpuMemoryVector } from './memory-cpu-vector.ts';

/** Curated bilingual Minecraft domain intent aliases (expanding user intent to exact skill/guide concepts without any LLM). */
export const MC_INTENT_ALIASES: ReadonlyArray<readonly [RegExp, string]> = [
  [/修耐久|修理|耐久|修复|合并|合书|附魔书|铁砧|repair|rename/iu, 'anvil repair combine craft grid 徒手合并 enchant book durability 铁砧 修理 耐久 附魔'],
  [/洗附魔|去附魔|砂轮|grindstone|disenchant/iu, 'grindstone remove enchantment'],
  [/附魔台|附魔|enchanting|enchant/iu, 'enchant enchantment table lapis'],
  [/烧炼|冶炼|熔炉|烧铁|烧肉|smelt|furnace|cook/iu, 'smelt furnace fuel cook'],
  [/合成|工作台|制作|craft|recipe/iu, 'craft recipe crafting_table'],
  [/坐船|开船|划船|渡河|过海|跨海|水面|租船|乘船|船只|boat|ride/iu, 'boat ride travel water 船 乘船 租船 跨海 渡海 码头'],
  [/潜水|游泳|换气|溺水|憋气|水下|swim|respiration|drown/iu, 'swim breath door magma water respiration'],
  [/庇护|晚上|过夜|防怪|睡觉|重生点|bed|sleep|shelter/iu, 'bed sleep shelter night spawn'],
  [/拍照|复盘|视角|外观|观战|photo|review|camera/iu, 'review overview third first screenshot photo'],
  [/蓝图|建造|搭房子|盖房|blueprint|build/iu, 'blueprint build place structure'],
  [/回血|饱食|饿了|吃饭|食物|eat|food|heal/iu, 'eat food hunger saturation health'],
  [/箱子|存取|拿东西|放东西|容器|chest|take|store|container/iu, 'take store chest container inventory'],
  [/寻路|路线|躲陷阱|避坑|隧道|goto|route|tunnel/iu, 'goto follow_route tunnel travel avoid'],
  [/传送|主城|商店|菜单|指令|server|spawn|home|shop|command/iu, 'command server guide menu spawn home shop'],
  [/打怪|战斗|风筝|弓箭|反击|攻击|attack|combat|kite|bow/iu, 'attack combat bow crossbow sword shield'],
  [/挖掘|挖矿|开采|dig|mine|pickaxe/iu, 'dig mine pickaxe vein ore'],
  [/经验|脚本|方法|记忆|笔记|lesson|method|memory|script/iu, 'method script lesson memory experience'],
];

export interface RetrievalDocument {
  id: string;
  title: string;
  text: string;
  tags?: readonly string[];
}

export interface RankedDocument<T extends RetrievalDocument> {
  doc: T;
  score: number;
  lexicalScore: number;
  vectorScore: number;
  exactScore: number;
}

export interface HybridRankOptions<T extends RetrievalDocument> {
  limit?: number;
  minVectorSimilarity?: number;
  exactBoost?: (doc: T, query: string) => number;
}

export interface RetrievalEmbeddingConfig {
  endpoint: string;
  model: string;
  apiKeyEnv?: string;
  timeoutMs?: number;
}

export interface AsyncHybridRankOptions<T extends RetrievalDocument> extends HybridRankOptions<T> {
  embeddings?: RetrievalEmbeddingConfig;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

const EMBEDDING_TIMEOUT = { min: 100, max: 1000, default: 400 };
// Keep one cold request within the ten-input limit of compatible providers such as DashScope.
const EMBEDDING_DOCUMENTS = 9;
const EMBEDDING_TEXT_CHARS = 1200;
const EMBEDDING_DIMENSIONS = 4096;
const EMBEDDING_CACHE_ENTRIES = 128;
const embeddingCache = new Map<string, number[]>();

export function validateRetrievalEmbeddings(config?: RetrievalEmbeddingConfig): void {
  if (config === undefined) return;
  if (config === null || typeof config !== 'object' || Array.isArray(config)
      || Object.keys(config).some(key => !['endpoint', 'model', 'apiKeyEnv', 'timeoutMs'].includes(key))) {
    throw new Error('Invalid retrievalEmbeddings configuration');
  }
  if (typeof config.endpoint !== 'string' || config.endpoint.length > 2048 || config.endpoint !== config.endpoint.trim()) {
    throw new Error('Configure a full retrieval embedding endpoint');
  }
  let url: URL;
  try { url = new URL(config.endpoint); } catch { throw new Error('Invalid retrieval embedding endpoint'); }
  const loopbackHttp = url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (!(url.protocol === 'https:' || loopbackHttp) || !url.pathname.endsWith('/embeddings')
      || url.username || url.password || url.search || url.hash) {
    throw new Error('Retrieval embeddings require an HTTPS or loopback HTTP /embeddings URL without credentials, query, or fragment');
  }
  if (typeof config.model !== 'string' || !/^[a-z0-9_./:-]{1,128}$/iu.test(config.model)) {
    throw new Error('Invalid retrieval embedding model');
  }
  if (config.apiKeyEnv !== undefined && (typeof config.apiKeyEnv !== 'string'
      || !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(config.apiKeyEnv))) {
    throw new Error('Retrieval embedding API key must use an environment variable name');
  }
  const timeout = config.timeoutMs ?? EMBEDDING_TIMEOUT.default;
  if (!Number.isInteger(timeout) || timeout < EMBEDDING_TIMEOUT.min || timeout > EMBEDDING_TIMEOUT.max) {
    throw new Error('Retrieval embedding timeout must be 100..1000ms');
  }
}

/** Expand a user query with matching bilingual Minecraft aliases while retaining the original words. */
export function expandIntentQuery(query: string): string {
  const clean = query.normalize('NFKC').trim();
  if (!clean) return '';
  const extra: string[] = [];
  for (const [pattern, expansion] of MC_INTENT_ALIASES) {
    if (pattern.test(clean)) extra.push(expansion);
  }
  return extra.length ? `${clean} ${extra.join(' ')}` : clean;
}

export function retrievalTerms(value: string): string[] {
  const words = value.normalize('NFKC').toLocaleLowerCase().match(/[\p{L}\p{N}_-]+/gu) ?? [];
  const tokens: string[] = [];
  for (const word of words) {
    tokens.push(word);
    if (/[\p{Script=Han}]/u.test(word) && word.length > 2) {
      for (let i = 0; i < word.length - 1; i++) tokens.push(word.slice(i, i + 2));
    } else if (word.includes('_')) {
      for (const part of word.split('_')) if (part) tokens.push(part);
    }
  }
  return [...new Set(tokens)];
}

/**
 * Pure synchronous hybrid retrieval using field-weighted lexical TF/IDF + CPU token vectors + RRF.
 * Exact matches supplied via `exactBoost` or exact id/title agreement are preserved above fuzzy scores.
 */
export function rankHybridDocuments<T extends RetrievalDocument>(
  docs: readonly T[],
  rawQuery: string,
  options: HybridRankOptions<T> = {},
): RankedDocument<T>[] {
  const query = rawQuery.normalize('NFKC').trim();
  const limit = Math.max(1, Math.min(options.limit ?? docs.length, Math.max(docs.length, 1)));
  if (!query) {
    return docs.slice(0, limit).map(doc => ({ doc, score: 1, lexicalScore: 1, vectorScore: 0, exactScore: 0 }));
  }

  const minVec = options.minVectorSimilarity ?? 0.06;
  const rawLower = query.toLocaleLowerCase();
  const expanded = expandIntentQuery(query);
  const queryTerms = retrievalTerms(expanded);
  const rawTermSet = new Set(retrievalTerms(rawLower));
  const rawQueryVector = cpuMemoryVector(query);
  const queryVector = cpuMemoryVector(expanded);

  // Document frequency for simple IDF weighting across the candidate corpus.
  const df = new Map<string, number>();
  const fields = docs.map(doc => {
    const title = `${doc.id} ${doc.title}`.toLocaleLowerCase();
    const tags = (doc.tags ?? []).join(' ').toLocaleLowerCase();
    const body = doc.text.toLocaleLowerCase();
    const combined = `${title} ${tags} ${body}`;
    for (const term of queryTerms) {
      if (combined.includes(term)) df.set(term, (df.get(term) ?? 0) + 1);
    }
    return { doc, title, tags, body, vec: cpuMemoryVector(`${doc.id} ${doc.title}\n${tags}\n${doc.text}`) };
  });

  const N = Math.max(docs.length, 1);
  const scored = fields.map(({ doc, title, tags, body, vec }) => {
    let lexicalScore = 0;
    for (const term of queryTerms) {
      const idf = Math.log(1 + (N - (df.get(term) ?? 0) + 0.5) / ((df.get(term) ?? 0) + 0.5));
      const directMultiplier = rawTermSet.has(term) ? 1.5 : 0.75;
      if (title.includes(term)) lexicalScore += 3.0 * idf * directMultiplier;
      else if (tags.includes(term)) lexicalScore += 2.2 * idf * directMultiplier;
      else if (body.includes(term)) lexicalScore += 1.0 * idf * directMultiplier;
    }
    if (title.includes(rawLower)) lexicalScore += 12;
    else if (body.includes(rawLower)) lexicalScore += 4;

    const vectorScore = Math.max(cpuMemorySimilarity(rawQueryVector, vec), cpuMemorySimilarity(queryVector, vec));
    const exactIdOrTitle = doc.id.toLocaleLowerCase() === rawLower || doc.title.toLocaleLowerCase() === rawLower ? 10 : 0;
    const exactScore = exactIdOrTitle + (options.exactBoost?.(doc, rawLower) ?? 0);
    return { doc, lexicalScore, vectorScore, exactScore };
  });

  const lexicalOrder = [...scored]
    .filter(row => row.lexicalScore > 0)
    .sort((a, b) => b.lexicalScore - a.lexicalScore || a.doc.id.localeCompare(b.doc.id));
  const vectorOrder = [...scored]
    .filter(row => row.vectorScore >= minVec)
    .sort((a, b) => b.vectorScore - a.vectorScore || a.doc.id.localeCompare(b.doc.id));

  const lexicalRank = new Map(lexicalOrder.map((row, index) => [row.doc.id, index]));
  const vectorRank = new Map(vectorOrder.map((row, index) => [row.doc.id, index]));

  return scored
    .map(row => {
      const lRank = lexicalRank.get(row.doc.id);
      const vRank = vectorRank.get(row.doc.id);
      if (lRank === undefined && vRank === undefined && row.exactScore <= 0) {
        return { ...row, score: 0 };
      }
      const rrf = (lRank !== undefined ? 1 / (60 + lRank) : 0) + (vRank !== undefined ? 1 / (60 + vRank) : 0);
      return { ...row, score: row.exactScore + rrf };
    })
    .filter(row => row.score > 0)
    .sort((a, b) => b.score - a.score || b.lexicalScore - a.lexicalScore || a.doc.id.localeCompare(b.doc.id))
    .slice(0, limit);
}

async function requestEmbeddings(
  texts: readonly string[],
  cfg: RetrievalEmbeddingConfig,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<number[][]> {
  const memCfg = {
    mode: 'vector' as const, provider: 'http' as const, endpoint: cfg.endpoint,
    apiKeyEnv: cfg.apiKeyEnv ?? '', timeoutMs: cfg.timeoutMs ?? EMBEDDING_TIMEOUT.default,
  };
  const { data } = await memoryRequest(fetchImpl, memCfg, '', { model: cfg.model, input: texts, encoding_format: 'float' }, signal);
  const rows = Array.isArray(data.data) ? data.data : null;
  if (!rows || rows.length !== texts.length) throw new Error('Invalid embeddings payload');
  const indexed = rows.some(row => row?.index !== undefined);
  const vectors = new Map<number, number[]>();
  for (const [offset, row] of rows.entries()) {
    const index = indexed ? row?.index : offset;
    const emb = row?.embedding;
    if (!Number.isInteger(index) || index < 0 || index >= rows.length || vectors.has(index)
        || !Array.isArray(emb) || !emb.length || emb.length > EMBEDDING_DIMENSIONS
        || !emb.every(v => typeof v === 'number' && Number.isFinite(v))) {
      throw new Error('Invalid embedding vector');
    }
    const norm = Math.hypot(...emb);
    if (!norm || !Number.isFinite(norm)) throw new Error('Invalid embedding norm');
    vectors.set(index, emb.map(value => value / norm));
  }
  const result = texts.map((_, index) => vectors.get(index)!);
  if (result.some(row => row.length !== result[0]?.length)) throw new Error('Embedding dimensions differ');
  return result;
}

function cosine(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length) return 0;
  return a.reduce((dot, value, index) => dot + value * b[index]!, 0);
}

function rememberEmbedding(key: string, values: number[]) {
  if (embeddingCache.size >= EMBEDDING_CACHE_ENTRIES) {
    embeddingCache.delete(embeddingCache.keys().next().value!);
  }
  embeddingCache.set(key, values);
}

/**
 * Optional neural-embedding upgrade on top of offline hybrid RRF.
 * Caches document vectors in memory by content hash and gracefully degrades to `rankHybridDocuments` on error.
 */
export async function rankHybridDocumentsAsync<T extends RetrievalDocument>(
  docs: readonly T[],
  rawQuery: string,
  options: AsyncHybridRankOptions<T> = {},
): Promise<{ results: RankedDocument<T>[]; mode: 'hybrid-semantic' | 'hybrid-local'; degradedReason?: string }> {
  options.signal?.throwIfAborted();
  const baseline = rankHybridDocuments(docs, rawQuery, { ...options, limit: docs.length });
  const cfg = options.embeddings;
  const query = rawQuery.normalize('NFKC').trim();
  const limit = Math.max(1, Math.min(options.limit ?? docs.length, Math.max(docs.length, 1)));
  if (!cfg || !query || baseline.length === 0) {
    return { results: baseline.slice(0, limit), mode: 'hybrid-local' };
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  try {
    validateRetrievalEmbeddings(cfg);
    const shortlist = baseline.slice(0, EMBEDDING_DOCUMENTS).map(({ doc }) => {
      const text = `${doc.title}\n${(doc.tags ?? []).join(' ')}\n${doc.text}`.slice(0, EMBEDDING_TEXT_CHARS);
      const key = createHash('sha256').update(JSON.stringify([cfg.endpoint, cfg.model, cfg.apiKeyEnv, doc.id, text])).digest('hex');
      return { id: doc.id, text, key, cached: embeddingCache.get(key) };
    });
    const missing = shortlist.filter(entry => !entry.cached);
    const [queryVec, ...fresh] = await requestEmbeddings(
      [query.slice(0, EMBEDDING_TEXT_CHARS), ...missing.map(row => row.text)], cfg, fetchImpl, options.signal);
    options.signal?.throwIfAborted();
    const fetched = new Map(missing.map((row, index) => {
      const values = fresh[index]!;
      rememberEmbedding(row.key, values);
      return [row.key, values] as const;
    }));
    const semanticOrder = shortlist
      .map(entry => ({ id: entry.id, sim: cosine(queryVec!, entry.cached ?? fetched.get(entry.key)!) }))
      .filter(row => row.sim > 0.2)
      .sort((a, b) => b.sim - a.sim || a.id.localeCompare(b.id));
    const semanticRank = new Map(semanticOrder.map((row, index) => [row.id, index]));

    const fused = baseline.map(row => {
      const sRank = semanticRank.get(row.doc.id);
      const semanticBoost = sRank !== undefined ? 1 / (60 + sRank) : 0;
      return { ...row, score: row.score + semanticBoost };
    }).sort((a, b) => b.score - a.score || a.doc.id.localeCompare(b.doc.id));

    return { results: fused.slice(0, limit), mode: 'hybrid-semantic' };
  } catch (error) {
    if (options.signal?.aborted) throw error;
    return {
      results: baseline.slice(0, limit),
      mode: 'hybrid-local',
      degradedReason: error instanceof Error ? error.message : String(error),
    };
  }
}
