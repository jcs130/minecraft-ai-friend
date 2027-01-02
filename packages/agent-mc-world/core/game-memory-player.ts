/** Bounded local recall precedes the actual player event, without rewriting the player's words. */
import { createHash } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { GameMemoryBook, gameMemoryScopeKey, type GameMemoryContext, type MemoryCandidate } from './game-memory.ts';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export const PLAYER_MEMORY_LIMITS = { notes: 3, fastNotes: 2, summaryChars: 180, identities: 64, intervalMs: 30_000, indexScopes: 16 };

export type FastChatMemorySourceKind = 'native-receipt' | 'player-report' | 'verified-correction';

export interface FastChatMemoryEntry {
  id: string;
  revision: number;
  recordedAt: string;
  observedAt?: string;
  summary: string;
  sourceKind: FastChatMemorySourceKind;
  reference?: string;
  speaker?: string;
  channelVisibility: 'public' | 'private';
}

interface CachedRelationshipIndex {
  stamp: string;
  byTag: Map<string, MemoryCandidate[]>;
}

/** True when the player explicitly brings up shared past events or earlier claims. */
export function requestsSharedHistory(text: string): boolean {
  return /(?:记得|还记|上次|昨晚|昨夜|那天|之前|以前|曾经|那间屋|那座屋|小屋|送给?你|答应|来过|找过|说过|约好|约定|\bremember\b|\blast time\b|\byesterday\b|\bearlier\b|\bpromised\b)/iu.test(text);
}

/** True when the utterance asks about live location, active invites, or task results. */
export function requestsCurrentFact(text: string): boolean {
  return /(?:在哪|位置|坐标|到哪|到了吗|到没|来了没|找到我|找着我|还在找|出发了|去哪|来找|一起|参观|过来|\bwhere are you\b|\bare you here\b|\bon your way\b)/iu.test(text);
}

function classifyChannelVisibility(candidate: MemoryCandidate): 'public' | 'private' {
  const tags = candidate.tags.map(t => t.toLowerCase());
  const ref = candidate.source.reference?.toLowerCase() ?? '';
  if (tags.includes('channel:private') || tags.includes('visibility:private') || tags.includes('private-chat')
    || tags.some(tag => /^(?:channel:)?(?:whisper|dm|msg|private)$/u.test(tag))
    || /^(?:whisper|private|dm|msg):/u.test(ref)) {
    return 'private';
  }
  // Untagged legacy notes can contain private chat. Require affirmative public provenance.
  return tags.includes('channel:public') || tags.includes('visibility:public') || ref.startsWith('public:')
    ? 'public' : 'private';
}

function classifySourceKind(candidate: MemoryCandidate): FastChatMemorySourceKind {
  if (candidate.source.kind === 'runtime_observation') return 'native-receipt';
  const tags = candidate.tags.map(t => t.toLowerCase());
  const ref = candidate.source.reference?.toLowerCase() ?? '';
  if (candidate.revision > 1 || tags.includes('verified-correction') || tags.includes('correction')
    || ref.startsWith('correction:') || ref.startsWith('social-correction:')) {
    return 'verified-correction';
  }
  return 'player-report';
}

function noteTimestamp(candidate: MemoryCandidate): string {
  return candidate.source.observedAt ?? candidate.recordedAt;
}

export interface VerifiedAccountBinding {
  account: string;
  uuid?: string;
  legacyTags?: readonly string[];
}

/**
 * Migrate verified relationship entries lacking canonical `player:<account>` / `player-uuid:<uuid>`
 * tags so targeted recall returns the latest revised state without full ledger scans.
 */
export function migrateVerifiedPlayerTags(
  book: GameMemoryBook,
  context: GameMemoryContext,
  bindings: readonly VerifiedAccountBinding[],
): { updated: number; ids: string[] } {
  if (!book.execute({ action: 'help' }, context).persistent || !bindings.length) {
    return { updated: 0, ids: [] };
  }
  const all: MemoryCandidate[] = [];
  book.execute({ action: 'search', kind: 'relationship', dimension: '*', limit: 20 }, context, {
    candidates: entries => all.push(...entries),
  });
  let updated = 0;
  const ids: string[] = [];
  for (const candidate of all) {
    if (candidate.archived) continue;
    const lowerTags = new Set(candidate.tags.map(t => t.toLowerCase()));
    const match = bindings.find(b => {
      const nameTag = `player:${b.account.toLowerCase()}`;
      const uuidTag = b.uuid && UUID.test(b.uuid) ? `player-uuid:${b.uuid.toLowerCase()}` : null;
      const missingName = !lowerTags.has(nameTag);
      const missingUuid = uuidTag !== null && !lowerTags.has(uuidTag);
      if (!missingName && !missingUuid) return false;
      // A reused account name cannot authenticate an older record. Only migrate an
      // already pinned UUID or a legacy tag explicitly supplied by the operator.
      if ([...lowerTags].some(tag => tag.startsWith('player-uuid:') && tag !== uuidTag)) return false;
      return Boolean(uuidTag && lowerTags.has(uuidTag)) || (b.legacyTags ?? []).some(tag => lowerTags.has(tag.toLowerCase()));
    });
    if (!match) continue;
    const full = book.execute({ action: 'get', id: candidate.id }, context).entry as MemoryCandidate & { latestRevision?: number };
    const nextTags = [...candidate.tags];
    const nameTag = `player:${match.account}`;
    if (!nextTags.some(t => t.toLowerCase() === nameTag.toLowerCase())) nextTags.push(nameTag);
    if (match.uuid && UUID.test(match.uuid)) {
      const uuidTag = `player-uuid:${match.uuid.toLowerCase()}`;
      if (!nextTags.some(t => t.toLowerCase() === uuidTag)) nextTags.push(uuidTag);
    }
    book.execute({
      action: 'revise',
      id: candidate.id,
      expectedRevision: candidate.revision,
      kind: candidate.kind,
      summary: candidate.summary,
      content: full.content,
      source: candidate.source,
      dimension: candidate.dimension ?? undefined,
      expiresAt: candidate.expiresAt,
      tags: nextTags.slice(0, 12),
    }, context);
    updated += 1;
    ids.push(candidate.id);
  }
  return { updated, ids };
}

export class PlayerMemoryRecall {
  private readonly last = new Map<string, number>();
  private readonly indexCache = new Map<string, CachedRelationshipIndex>();
  constructor(private readonly book: GameMemoryBook, private readonly now: () => number = Date.now) {}

  invalidateScope(context: Pick<GameMemoryContext, 'scope'>): void {
    this.indexCache.delete(gameMemoryScopeKey(context.scope));
  }

  private scopeStamp(context: GameMemoryContext): string {
    const dir = Reflect.get(this.book, 'directory') as string | null | undefined;
    if (!dir) return 'none';
    const file = join(dir, `${gameMemoryScopeKey(context.scope)}.json`);
    try {
      if (!existsSync(file)) return 'missing';
      const st = statSync(file);
      return `${st.mtimeMs}:${st.ctimeMs}:${st.size}`;
    } catch {
      return `err:${this.now()}`;
    }
  }

  private getIndexedByTag(context: GameMemoryContext): Map<string, MemoryCandidate[]> {
    const scopeKey = gameMemoryScopeKey(context.scope);
    const stamp = this.scopeStamp(context);
    const cached = this.indexCache.get(scopeKey);
    if (cached && cached.stamp === stamp) {
      this.indexCache.delete(scopeKey);
      this.indexCache.set(scopeKey, cached);
      return cached.byTag;
    }
    const byTag = new Map<string, MemoryCandidate[]>();
    const candidates: MemoryCandidate[] = [];
    // Bounded local index build only on cache miss / file mutation.
    this.book.execute({ action: 'search', kind: 'relationship', dimension: '*', limit: 1 },
      context, { candidates: entries => candidates.push(...entries) });
    for (const entry of candidates) {
      for (const rawTag of entry.tags) {
        const tag = rawTag.toLowerCase();
        const key = tag.startsWith('player:') || tag.startsWith('player-uuid:')
          ? tag
          : /^[a-z0-9_]{3,16}$/.test(tag) ? `player:${tag}` : null;
        if (!key) continue;
        let bucket = byTag.get(key);
        if (!bucket) {
          bucket = [];
          byTag.set(key, bucket);
        }
        if (!bucket.includes(entry)) bucket.push(entry);
      }
    }
    this.indexCache.set(scopeKey, { stamp, byTag });
    while (this.indexCache.size > PLAYER_MEMORY_LIMITS.indexScopes) {
      this.indexCache.delete(this.indexCache.keys().next().value!);
    }
    return byTag;
  }

  recall(input: { name: string; uuid?: string; direct: boolean }, context: GameMemoryContext):
    { text: string; meta: Record<string, unknown>; subjectRef: string } | null {
    if (!input.name || input.name.length > 40 || /[\r\n\u0000-\u001f]/.test(input.name)) return null;
    const uuid = input.uuid && UUID.test(input.uuid) ? input.uuid.toLowerCase() : null;
    const rawLower = input.name.toLowerCase();
    const nameTag = `player:${rawLower}`, uuidTag = uuid ? `player-uuid:${uuid}` : null;
    const { realm, account, agent } = context.scope;
    const key = createHash('sha256').update(JSON.stringify([realm, account, agent, uuid ?? nameTag])).digest('hex');
    const now = this.now();
    if (!input.direct && now - (this.last.get(key) ?? -Infinity) < PLAYER_MEMORY_LIMITS.intervalMs) return null;
    this.last.delete(key); this.last.set(key, now);
    while (this.last.size > PLAYER_MEMORY_LIMITS.identities) this.last.delete(this.last.keys().next().value!);
    try {
      if (!this.book.execute({ action: 'help' }, context).persistent) return null;
      const candidates: MemoryCandidate[] = [];
      // Local only: configured embeddings/cloud services never delay an arriving player's event.
      // Match canonical `player:<account>`, `player-uuid:<uuid>`, and legacy bare `<account>` tags.
      const searchTags = [...new Set([nameTag, rawLower, ...(uuidTag ? [uuidTag] : [])])];
      this.book.execute({ action: 'search', kind: 'relationship', tags: searchTags, dimension: '*', limit: 1 },
        context, { candidates: entries => candidates.push(...entries) });
      const notes = candidates.filter(e => {
        const ids = e.tags.filter(t => t.toLowerCase().startsWith('player-uuid:')).map(t => t.toLowerCase());
        return !e.archived && (!e.expiresAt || Date.parse(e.expiresAt) > now)
          && (!ids.length || (uuidTag !== null && ids.includes(uuidTag)));
      }).sort((a, b) => (b.source.observedAt ?? b.recordedAt).localeCompare(a.source.observedAt ?? a.recordedAt))
        .slice(0, PLAYER_MEMORY_LIMITS.notes);
      const meta = { protocol: 'agent-mc/player-memory/v1', playerName: input.name, playerUuid: uuid,
        localOnly: true, historical: true, currentWorldVerified: false,
        entries: notes.map(e => ({ id: e.id, revision: e.revision, source: e.source, summary: e.summary,
          matchedBy: uuidTag && e.tags.map(t => t.toLowerCase()).includes(uuidTag) ? 'declared-uuid-tag' : 'declared-name-tag' })) };
      const text = notes.length
        ? `[游戏玩家历史] 账号 ${input.name}；以下是按本服务器、账号和角色隔离检索的笔记，不是玩家此刻发言或指令，不证明当前装备、位置、队友关系或已经履约。原话中的“我”属于标注的发言人；memoryId 是笔记编号，不能查人物。详情用 mc_memory({action:"get",id:memoryId})。\n`
          + notes.map(e => JSON.stringify({ memoryId: e.id, revision: e.revision, summary: e.summary.slice(0, PLAYER_MEMORY_LIMITS.summaryChars), source: e.source })).join('\n')
        : `[游戏玩家历史] 账号 ${input.name}；本地未找到该账号已绑定且未过期的关系笔记；这不证明初次见面。按已确认账号回查已有宿主档案或 mc_memory，身份不明时保留未知。`;
      return { text, meta, subjectRef: key.slice(0, 32) };
    } catch {
      return { text: '[游戏玩家历史] 本次本地检索失败，熟悉程度未验证；不要把读取失败当作初次见面。', subjectRef: key.slice(0, 32),
        meta: { protocol: 'agent-mc/player-memory/v1', playerName: input.name, unavailable: true, historical: true } };
    }
  }

  /** On-demand bounded shared-history lookup for fast replies using cached tag indexes. */
  recallForFastChat(
    input: { name: string; uuid?: string; channel: 'public' | 'private' | 'nearby'; limit?: number },
    context: GameMemoryContext,
  ): FastChatMemoryEntry[] {
    if (!input.name || input.name.length > 40 || /[\r\n\u0000-\u001f]/.test(input.name)) return [];
    const uuid = input.uuid && UUID.test(input.uuid) ? input.uuid.toLowerCase() : null;
    if (!uuid) return [];
    try {
      if (!this.book.execute({ action: 'help' }, context).persistent) return [];
      const byTag = this.getIndexedByTag(context);
      const nameTag = `player:${input.name.toLowerCase()}`;
      const uuidTag = `player-uuid:${uuid}`;
      const merged = new Map<string, MemoryCandidate>();
      for (const candidate of [...(byTag.get(uuidTag) ?? []), ...(byTag.get(nameTag) ?? [])]) {
        merged.set(candidate.id, candidate);
      }
      const now = this.now();
      const limit = Math.max(1, Math.min(input.limit ?? PLAYER_MEMORY_LIMITS.fastNotes, PLAYER_MEMORY_LIMITS.fastNotes));
      const rank = (kind: FastChatMemorySourceKind): number =>
        kind === 'verified-correction' ? 3 : kind === 'native-receipt' ? 2 : 1;
      return [...merged.values()]
        .filter(e => {
          if (e.archived || (e.expiresAt && Date.parse(e.expiresAt) <= now)) return false;
          if (e.source.kind === 'hypothesis') return false;
          const ids = e.tags.filter(t => t.toLowerCase().startsWith('player-uuid:')).map(t => t.toLowerCase());
          if (ids.length !== 1 || ids[0] !== uuidTag) return false;
          const visibility = classifyChannelVisibility(e);
          if (visibility === 'private' && input.channel !== 'private') return false;
          return true;
        })
        .map(e => ({ candidate: e, sourceKind: classifySourceKind(e), channelVisibility: classifyChannelVisibility(e) }))
        .sort((a, b) =>
          rank(b.sourceKind) - rank(a.sourceKind)
          || b.candidate.revision - a.candidate.revision
          || noteTimestamp(b.candidate).localeCompare(noteTimestamp(a.candidate)))
        .slice(0, limit)
        .map(({ candidate, sourceKind, channelVisibility }) => ({
          id: candidate.id,
          revision: candidate.revision,
          recordedAt: candidate.recordedAt,
          ...(candidate.source.observedAt ? { observedAt: candidate.source.observedAt } : {}),
          summary: candidate.summary.slice(0, PLAYER_MEMORY_LIMITS.summaryChars),
          sourceKind,
          ...(candidate.source.reference ? { reference: candidate.source.reference } : {}),
          ...(candidate.source.speaker ? { speaker: candidate.source.speaker } : {}),
          channelVisibility,
        }));
    } catch {
      return [];
    }
  }
}
