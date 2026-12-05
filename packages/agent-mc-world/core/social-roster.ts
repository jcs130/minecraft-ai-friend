import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type FamiliarityTier = 'stranger' | 'acquaintance' | 'familiar' | 'friend' | 'close_friend';

export interface SocialPlayerStats {
  publicChats: number;
  whispers: number;
  directMentions: number;
  coPlaySessions: number;
  firstSeenAt: string;
  lastSeenAt: string;
  lastInteractionAt: string | null;
}

export interface SocialPlayerProfile {
  account: string;
  uuid: string | null;
  aliases: string[];
  relation: string | null;
  notes: string | null;
  familiarity: number;
  affinity: number;
  tier: FamiliarityTier;
  stats: SocialPlayerStats;
  pinned: boolean;
  updatedAt: string;
}

export interface SocialScope {
  realm: string;
  account: string;
  agent: string;
}

interface RosterStore {
  version: 1;
  scope: SocialScope;
  profiles: Record<string, SocialPlayerProfile>;
}

const MAX_PROFILES = 256;
const MAX_ALIASES = 16;
const MAX_NOTES_CHARS = 300;
const SESSION_GAP_MS = 30 * 60_000;
const PUBLIC_FAMILIARITY_COOLDOWN_MS = 5 * 60_000;
const DAY_MS = 86_400_000;
const UUID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

const TIER_ZH: Record<FamiliarityTier, string> = {
  stranger: '陌生人',
  acquaintance: '认识',
  familiar: '熟悉',
  friend: '好友',
  close_friend: '挚友',
};

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function normKey(s: string): string {
  return s.normalize('NFKC').trim().toLowerCase();
}

function cleanText(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  const trimmed = v.replace(/[\r\n\u0000-\u001f]+/g, ' ').trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

function cleanAliases(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const clean = item.normalize('NFKC').replace(/[\r\n\u0000-\u001f]+/g, '').trim().slice(0, 32);
    const key = clean.toLowerCase();
    if (!clean || seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= MAX_ALIASES) break;
  }
  return out;
}

export function familiarityTierOf(familiarity: number): FamiliarityTier {
  if (familiarity >= 80) return 'close_friend';
  if (familiarity >= 55) return 'friend';
  if (familiarity >= 30) return 'familiar';
  if (familiarity >= 10) return 'acquaintance';
  return 'stranger';
}

/** Gentle decay after 14 idle days while protecting close friends & pinned profiles with a high floor. */
export function effectiveFamiliarity(profile: SocialPlayerProfile, now = Date.now()): number {
  const ref = profile.stats.lastInteractionAt ?? profile.stats.lastSeenAt ?? profile.updatedAt;
  const lastMs = Date.parse(ref);
  if (!Number.isFinite(lastMs)) return profile.familiarity;
  const idleDays = Math.max(0, (now - lastMs) / DAY_MS);
  if (idleDays <= 14) return profile.familiarity;
  const decay = Math.floor((idleDays - 14) / 7);
  const floor = profile.pinned || profile.familiarity >= 80 ? 55 : profile.familiarity >= 55 ? 35 : 0;
  return Math.max(Math.min(floor, profile.familiarity), profile.familiarity - decay);
}

function cloneProfile(p: SocialPlayerProfile): SocialPlayerProfile {
  return { ...p, aliases: [...p.aliases], stats: { ...p.stats } };
}

function isStoredProfile(key: string, value: unknown): value is SocialPlayerProfile {
  if (!value || typeof value !== 'object') return false;
  const p = value as Partial<SocialPlayerProfile>;
  const stats = p.stats;
  return typeof p.account === 'string' && key.length > 0 && normKey(p.account) === key
    && (p.uuid === null || (typeof p.uuid === 'string' && UUID_RE.test(p.uuid)))
    && Array.isArray(p.aliases) && p.aliases.every(alias => typeof alias === 'string')
    && (p.relation === null || typeof p.relation === 'string')
    && (p.notes === null || typeof p.notes === 'string')
    && Number.isFinite(p.familiarity) && Number.isFinite(p.affinity)
    && p.tier !== undefined && Object.hasOwn(TIER_ZH, p.tier)
    && typeof p.pinned === 'boolean' && typeof p.updatedAt === 'string'
    && Boolean(stats && Number.isFinite(stats.publicChats) && Number.isFinite(stats.whispers)
      && Number.isFinite(stats.directMentions) && Number.isFinite(stats.coPlaySessions)
      && typeof stats.firstSeenAt === 'string' && typeof stats.lastSeenAt === 'string'
      && (stats.lastInteractionAt === null || typeof stats.lastInteractionAt === 'string'));
}

export class SocialRosterBook {
  private readonly caches = new Map<string, RosterStore>();
  private readonly publicCooldowns = new Map<string, number>();

  constructor(
    private readonly dir: string | null,
    private readonly now: () => number = Date.now,
  ) {}

  private scopeHash(scope: SocialScope): string {
    return createHash('sha256')
      .update(JSON.stringify([scope.realm, scope.account, scope.agent]))
      .digest('hex');
  }

  private fileOf(scope: SocialScope): string | null {
    return this.dir ? join(this.dir, `${this.scopeHash(scope)}.json`) : null;
  }

  private storeOf(scope: SocialScope): RosterStore {
    const hash = this.scopeHash(scope);
    const cached = this.caches.get(hash);
    if (cached) return cached;
    const file = this.fileOf(scope);
    const profiles = Object.create(null) as RosterStore['profiles'];
    const store: RosterStore = { version: 1, scope: { ...scope }, profiles };
    if (file && existsSync(file)) {
      try {
        const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<RosterStore> | null;
        if (parsed?.version === 1 && parsed.scope?.realm === scope.realm
          && parsed.scope.account === scope.account && parsed.scope.agent === scope.agent
          && parsed.profiles && typeof parsed.profiles === 'object' && !Array.isArray(parsed.profiles)) {
          for (const [key, value] of Object.entries(parsed.profiles)) {
            if (isStoredProfile(key, value)) profiles[key] = value;
          }
        }
      } catch {
        // Ignore corrupted roster file rather than crashing message handling.
      }
    }
    this.caches.set(hash, store);
    return store;
  }

  private save(scope: SocialScope, store: RosterStore): void {
    const entries = Object.entries(store.profiles);
    if (entries.length > MAX_PROFILES) {
      const evictable = entries
        .filter(([, p]) => !p.pinned && p.familiarity < 55)
        .sort((a, b) => a[1].familiarity - b[1].familiarity
          || Date.parse(a[1].stats.lastSeenAt) - Date.parse(b[1].stats.lastSeenAt));
      let excess = entries.length - MAX_PROFILES;
      for (const [k] of evictable) {
        if (excess <= 0) break;
        delete store.profiles[k];
        excess -= 1;
      }
    }
    const file = this.fileOf(scope);
    if (!file) return;
    mkdirSync(this.dir!, { recursive: true });
    const temp = `${file}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temp, `${JSON.stringify(store, null, 2)}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      renameSync(temp, file);
    } finally {
      if (existsSync(temp)) rmSync(temp, { force: true });
    }
  }

  private saveObserved(scope: SocialScope, store: RosterStore): void {
    try {
      this.save(scope, store);
    } catch {
      // Keep observations in memory. Roster storage must not block chat delivery or change a send receipt.
    }
  }

  private ensureProfile(store: RosterStore, account: string, uuid?: string | null, atIso?: string): { profile: SocialPlayerProfile; created: boolean } {
    const key = normKey(account);
    const ts = atIso ?? new Date(this.now()).toISOString();
    const validUuid = uuid && UUID_RE.test(uuid) ? uuid.toLowerCase() : null;
    const existing = store.profiles[key];
    if (existing) {
      if (validUuid && !existing.uuid) existing.uuid = validUuid;
      if (account.trim() && existing.account !== account.trim() && existing.account.toLowerCase() === account.trim().toLowerCase()) {
        existing.account = account.trim();
      }
      return { profile: existing, created: false };
    }
    const profile: SocialPlayerProfile = {
      account: account.trim(),
      uuid: validUuid,
      aliases: [],
      relation: null,
      notes: null,
      familiarity: 0,
      affinity: 0,
      tier: 'stranger',
      stats: {
        publicChats: 0,
        whispers: 0,
        directMentions: 0,
        coPlaySessions: 0,
        firstSeenAt: ts,
        lastSeenAt: ts,
        lastInteractionAt: null,
      },
      pinned: false,
      updatedAt: ts,
    };
    store.profiles[key] = profile;
    return { profile, created: true };
  }

  /** Record a player seen/joined in the current session. Server-wide across worlds. */
  touchSeen(scope: SocialScope, account: string, uuid?: string | null): SocialPlayerProfile | null {
    const clean = account.trim();
    if (!clean || clean.length > 40 || /[\r\n\u0000-\u001f]/.test(clean)) return null;
    const now = this.now();
    const ts = new Date(now).toISOString();
    const store = this.storeOf(scope);
    const { profile, created } = this.ensureProfile(store, clean, uuid, ts);
    const prevSeen = Date.parse(profile.stats.lastSeenAt);
    if (created || !Number.isFinite(prevSeen) || now - prevSeen >= SESSION_GAP_MS) {
      profile.stats.coPlaySessions += 1;
      profile.familiarity = clamp(profile.familiarity + 2, 0, 100);
    }
    profile.stats.lastSeenAt = ts;
    profile.tier = familiarityTierOf(profile.familiarity);
    profile.updatedAt = ts;
    this.saveObserved(scope, store);
    return cloneProfile(profile);
  }

  /** Update social statistics, familiarity and affinity on observed chat interactions. */
  recordInteraction(
    scope: SocialScope,
    account: string,
    kind: 'public' | 'mention' | 'whisper' | 'reply',
    uuid?: string | null,
  ): SocialPlayerProfile | null {
    const clean = account.trim();
    if (!clean || clean.length > 40 || /[\r\n\u0000-\u001f]/.test(clean)) return null;
    const now = this.now();
    const ts = new Date(now).toISOString();
    const store = this.storeOf(scope);
    const { profile } = this.ensureProfile(store, clean, uuid, ts);
    profile.stats.lastSeenAt = ts;
    profile.stats.lastInteractionAt = ts;

    if (kind === 'public') {
      profile.stats.publicChats += 1;
      const rateKey = `${this.scopeHash(scope)}|${normKey(clean)}`;
      const prev = this.publicCooldowns.get(rateKey) ?? -Infinity;
      if (now - prev >= PUBLIC_FAMILIARITY_COOLDOWN_MS) {
        this.publicCooldowns.set(rateKey, now);
        if (this.publicCooldowns.size > 512) this.publicCooldowns.delete(this.publicCooldowns.keys().next().value!);
        profile.familiarity = clamp(profile.familiarity + 1, 0, 100);
      }
    } else if (kind === 'mention') {
      profile.stats.publicChats += 1;
      profile.stats.directMentions += 1;
      profile.familiarity = clamp(profile.familiarity + 3, 0, 100);
      profile.affinity = clamp(profile.affinity + 1, -100, 100);
    } else if (kind === 'whisper') {
      profile.stats.whispers += 1;
      profile.familiarity = clamp(profile.familiarity + 5, 0, 100);
      profile.affinity = clamp(profile.affinity + 2, -100, 100);
    } else if (kind === 'reply') {
      profile.stats.whispers += 1;
      profile.familiarity = clamp(profile.familiarity + 3, 0, 100);
      profile.affinity = clamp(profile.affinity + 1, -100, 100);
    }

    profile.tier = familiarityTierOf(profile.familiarity);
    profile.updatedAt = ts;
    this.saveObserved(scope, store);
    return cloneProfile(profile);
  }

  getProfile(scope: SocialScope, account: string): SocialPlayerProfile | null {
    const store = this.storeOf(scope);
    const found = store.profiles[normKey(account)];
    return found ? cloneProfile(found) : null;
  }

  /** Short identity cues for one authenticated speaker. Private notes, scores and other profiles stay out. */
  chatIdentity(scope: SocialScope, account: string, uuid: string): { aliases: string[]; relation?: string } | null {
    if (!/^[0-9a-f]{32}$/iu.test(uuid.replaceAll('-', ''))) return null;
    const profiles = this.storeOf(scope).profiles;
    const key = normKey(account);
    const profile = profiles[key];
    const expected = uuid.replaceAll('-', '').toLowerCase();
    if (!profile?.pinned || profile.uuid?.replaceAll('-', '').toLowerCase() !== expected
      || Object.entries(profiles).some(([otherKey, other]) => otherKey !== key && other.uuid?.replaceAll('-', '').toLowerCase() === expected)) return null;
    const aliases = profile.aliases.slice(0, 3);
    const relation = cleanText(profile.relation, 48);
    if (!aliases.length && !relation) return null;
    return { aliases, ...(relation ? { relation } : {}) };
  }

  setProfile(scope: SocialScope, args: Record<string, unknown>): SocialPlayerProfile {
    const rawAccount = cleanText(args.account ?? args.player, 40);
    if (!rawAccount) throw new Error('[mc_social] 请提供有效的玩家账号 account（或 player）。');
    const now = this.now();
    const ts = new Date(now).toISOString();
    const store = this.storeOf(scope);
    const key = normKey(rawAccount);
    const existing = store.profiles[key];

    // Compute candidate alias list before mutating anything so conflicts are atomic.
    let nextAliases = existing ? [...existing.aliases] : [];
    if (args.aliases !== undefined) {
      nextAliases = cleanAliases(args.aliases);
    }
    if (args.addAliases !== undefined) {
      nextAliases = cleanAliases([...nextAliases, ...cleanAliases(args.addAliases)]);
    }
    if (args.removeAliases !== undefined) {
      const rmSet = new Set(cleanAliases(args.removeAliases).map(a => a.toLowerCase()));
      nextAliases = nextAliases.filter(a => !rmSet.has(a.toLowerCase()));
    }

    const reassign = args.reassign === true;
    const conflicts: Array<{ alias: string; ownerKey: string; ownerAccount: string }> = [];
    for (const alias of nextAliases) {
      const aliasKey = alias.toLowerCase();
      for (const [otherKey, other] of Object.entries(store.profiles)) {
        if (otherKey === key) continue;
        if (other.aliases.some(a => a.toLowerCase() === aliasKey)) {
          conflicts.push({ alias, ownerKey: otherKey, ownerAccount: other.account });
        }
      }
    }
    if (conflicts.length > 0 && !reassign) {
      const desc = conflicts.map(c => `昵称「${c.alias}」已绑定给账号 ${c.ownerAccount}`).join('；');
      throw new Error(`[mc_social] ${desc}。不要把不同玩家的昵称记混；如果确认要改绑，请加 reassign:true。`);
    }
    if (conflicts.length > 0 && reassign) {
      for (const c of conflicts) {
        const owner = store.profiles[c.ownerKey];
        if (owner) {
          owner.aliases = owner.aliases.filter(a => a.toLowerCase() !== c.alias.toLowerCase());
          owner.updatedAt = ts;
        }
      }
    }

    const { profile } = this.ensureProfile(store, rawAccount, cleanText(args.uuid, 64), ts);
    profile.aliases = nextAliases;
    if (args.relation !== undefined) profile.relation = cleanText(args.relation, 64);
    if (args.notes !== undefined) profile.notes = cleanText(args.notes, MAX_NOTES_CHARS);
    if (typeof args.uuid === 'string' && UUID_RE.test(args.uuid.trim())) profile.uuid = args.uuid.trim().toLowerCase();
    if (typeof args.familiarity === 'number' && Number.isFinite(args.familiarity)) {
      profile.familiarity = clamp(Math.round(args.familiarity), 0, 100);
    }
    if (typeof args.affinity === 'number' && Number.isFinite(args.affinity)) {
      profile.affinity = clamp(Math.round(args.affinity), -100, 100);
    } else if (typeof args.affinityDelta === 'number' && Number.isFinite(args.affinityDelta)) {
      profile.affinity = clamp(profile.affinity + Math.round(args.affinityDelta), -100, 100);
    }
    if (typeof args.pinned === 'boolean') profile.pinned = args.pinned;
    profile.tier = familiarityTierOf(profile.familiarity);
    profile.updatedAt = ts;
    this.save(scope, store);
    return cloneProfile(profile);
  }

  resolveAccount(
    scope: SocialScope,
    query: string,
    onlineAccounts: readonly string[] = [],
  ):
    | { status: 'ok'; account: string; profile: SocialPlayerProfile | null; matchedBy: 'online-account' | 'account' | 'alias' }
    | { status: 'ambiguous'; candidates: string[] }
    | { status: 'not_found' } {
    const q = normKey(query);
    if (!q) return { status: 'not_found' };
    const store = this.storeOf(scope);
    const onlineExact = onlineAccounts.find(name => normKey(name) === q);
    if (onlineExact) {
      return { status: 'ok', account: onlineExact, profile: store.profiles[q] ? cloneProfile(store.profiles[q]!) : null, matchedBy: 'online-account' };
    }
    const rosterExact = store.profiles[q];
    if (rosterExact) {
      return { status: 'ok', account: rosterExact.account, profile: cloneProfile(rosterExact), matchedBy: 'account' };
    }
    const aliasMatches = Object.values(store.profiles).filter(p => p.aliases.some(a => normKey(a) === q));
    if (aliasMatches.length === 1) {
      return { status: 'ok', account: aliasMatches[0]!.account, profile: cloneProfile(aliasMatches[0]!), matchedBy: 'alias' };
    }
    if (aliasMatches.length > 1) {
      return { status: 'ambiguous', candidates: aliasMatches.map(p => p.account) };
    }
    return { status: 'not_found' };
  }

  /** Known accounts + aliases for other players (used by gameChatAddress third-party filtering). */
  knownOtherNames(scope: SocialScope, selfAccount: string): string[] {
    const selfKey = normKey(selfAccount);
    const store = this.storeOf(scope);
    const out = new Set<string>();
    for (const [k, p] of Object.entries(store.profiles)) {
      if (k === selfKey) continue;
      if (p.account.length >= 2) out.add(p.account);
      for (const alias of p.aliases) {
        if (normKey(alias).length >= 2 && normKey(alias) !== selfKey) out.add(alias);
      }
    }
    return [...out];
  }

  /** Known aliases registered under the bot's own account, if any. */
  selfAliases(scope: SocialScope, selfAccount: string): string[] {
    const p = this.storeOf(scope).profiles[normKey(selfAccount)];
    return p ? [...p.aliases] : [];
  }

  /** Concise player tag for terrain.ts entity narration; null preserves default unconfirmed wording. */
  describePlayer(scope: SocialScope, account: string): string | null {
    const p = this.storeOf(scope).profiles[normKey(account)];
    if (!p) return null;
    const effFam = effectiveFamiliarity(p, this.now());
    const effTier = familiarityTierOf(effFam);
    if (effTier === 'stranger' && p.aliases.length === 0 && !p.relation && !p.notes) return null;
    const bits: string[] = [];
    if (p.aliases.length > 0) bits.push(`昵称:${p.aliases.join('/')}`);
    if (p.relation) bits.push(p.relation);
    bits.push(`${TIER_ZH[effTier]}·熟悉${effFam}`);
    return bits.join('，');
  }

  /** Compact social roster readout for requestFacts(), keeping online players + top frequent friends distinct. */
  renderFactsSummary(scope: SocialScope, onlineAccounts: readonly string[], selfAccount: string): string | null {
    const now = this.now();
    const selfKey = normKey(selfAccount);
    const store = this.storeOf(scope);
    const onlineKeys = new Set(onlineAccounts.map(normKey).filter(k => k && k !== selfKey));

    const formatLine = (account: string, p: SocialPlayerProfile | undefined, online: boolean): string => {
      if (!p) return `${account}${online ? '(在线)' : ''}：首次/未建档`;
      const effFam = effectiveFamiliarity(p, now);
      const effTier = familiarityTierOf(effFam);
      const aliasStr = p.aliases.length ? `，昵称[${p.aliases.join('、')}]` : '';
      const relStr = p.relation ? `，关系:${p.relation}` : '';
      const noteStr = p.notes ? `，备注:${p.notes.slice(0, 60)}` : '';
      return `${p.account}${online ? '(在线)' : '(离线常玩)'}${aliasStr}：${TIER_ZH[effTier]}(熟悉${effFam}/100，好感${p.affinity})${relStr}${noteStr}`;
    };

    const shownKeys = new Set<string>();
    const onlineLines: string[] = [];
    for (const raw of onlineAccounts) {
      const k = normKey(raw);
      if (!k || k === selfKey || shownKeys.has(k)) continue;
      shownKeys.add(k);
      onlineLines.push(formatLine(raw, store.profiles[k], true));
    }

    const offlineFriends = Object.entries(store.profiles)
      .filter(([k, p]) => k !== selfKey && !onlineKeys.has(k) && (p.pinned || effectiveFamiliarity(p, now) >= 30 || p.aliases.length > 0))
      .sort((a, b) => Number(b[1].pinned) - Number(a[1].pinned)
        || effectiveFamiliarity(b[1], now) - effectiveFamiliarity(a[1], now)
        || Date.parse(b[1].stats.lastSeenAt) - Date.parse(a[1].stats.lastSeenAt))
      .slice(0, 6);

    if (onlineLines.length === 0 && offlineFriends.length === 0) return null;

    const offlineLines = offlineFriends.map(([k, p]) => formatLine(k, p, false));
    // Highlight similar-looking online/known names to reduce identity mix-ups (e.g. Fishy vs LittleFish0510).
    const allConsidered = [
      ...Array.from(onlineKeys).map(k => ({ account: store.profiles[k]?.account ?? k, aliases: store.profiles[k]?.aliases ?? [] })),
      ...offlineFriends.map(([, p]) => ({ account: p.account, aliases: p.aliases })),
    ];
    const confusablePairs: string[] = [];
    for (let i = 0; i < allConsidered.length; i++) {
      for (let j = i + 1; j < allConsidered.length; j++) {
        const a = allConsidered[i]!, b = allConsidered[j]!;
        const ak = normKey(a.account), bk = normKey(b.account);
        if (ak.includes(bk) || bk.includes(ak) || (ak.length >= 4 && bk.length >= 4 && (ak.includes(bk.slice(0, 4)) || bk.includes(ak.slice(0, 4))))) {
          confusablePairs.push(`${a.account} ≠ ${b.account}`);
        }
      }
    }

    const parts = ['[社交名录（跨世界服务器共享，请勿混淆账号与昵称）]'];
    if (onlineLines.length) parts.push(`在线玩家：${onlineLines.join('；')}`);
    if (offlineLines.length) parts.push(`离线熟人：${offlineLines.join('；')}`);
    if (confusablePairs.length) parts.push(`易混区分：${confusablePairs.slice(0, 4).join('、')}（各自对应不同玩家与昵称）`);
    parts.push('规则：称呼别人名字/昵称的公聊不是在叫你；收到私聊可用 mc_chat {text,reply:true} 原路 /msg 回复。');
    return parts.join('\n');
  }

  execute(args: Record<string, unknown>, scope: SocialScope, onlineAccounts: readonly string[] = []): Record<string, unknown> {
    const action = typeof args.action === 'string' ? args.action.trim() : 'list';
    const now = this.now();
    const store = this.storeOf(scope);
    if (action === 'set') {
      const profile = this.setProfile(scope, args);
      return { ok: true, action: 'set', profile, effectiveFamiliarity: effectiveFamiliarity(profile, now) };
    }
    if (action === 'get') {
      const q = cleanText(args.account ?? args.player ?? args.query, 40);
      if (!q) throw new Error('[mc_social] get 需要 account / player / query。');
      const resolved = this.resolveAccount(scope, q, onlineAccounts);
      if (resolved.status === 'not_found') return { ok: true, action: 'get', found: false, query: q };
      if (resolved.status === 'ambiguous') return { ok: true, action: 'get', found: false, ambiguous: true, candidates: resolved.candidates };
      return {
        ok: true,
        action: 'get',
        found: true,
        matchedBy: resolved.matchedBy,
        account: resolved.account,
        profile: resolved.profile,
        effectiveFamiliarity: resolved.profile ? effectiveFamiliarity(resolved.profile, now) : 0,
      };
    }
    if (action === 'resolve') {
      const q = cleanText(args.query ?? args.player ?? args.account, 40);
      if (!q) throw new Error('[mc_social] resolve 需要 query。');
      return { ok: true, action: 'resolve', ...this.resolveAccount(scope, q, onlineAccounts) };
    }
    // default: 'list'
    const all = args.all === true;
    const onlineSet = new Set(onlineAccounts.map(normKey));
    const profiles = Object.values(store.profiles)
      .filter(p => all || onlineSet.has(normKey(p.account)) || p.pinned || p.familiarity >= 10 || p.aliases.length > 0)
      .sort((a, b) => Number(onlineSet.has(normKey(b.account))) - Number(onlineSet.has(normKey(a.account)))
        || Number(b.pinned) - Number(a.pinned)
        || effectiveFamiliarity(b, now) - effectiveFamiliarity(a, now))
      .slice(0, all ? 64 : 24)
      .map(p => {
        const eff = effectiveFamiliarity(p, now);
        return {
          account: p.account,
          uuid: p.uuid,
          aliases: p.aliases,
          relation: p.relation,
          notes: p.notes,
          familiarity: eff,
          tier: familiarityTierOf(eff),
          affinity: p.affinity,
          pinned: p.pinned,
          online: onlineSet.has(normKey(p.account)),
          stats: p.stats,
        };
      });
    return { ok: true, action: 'list', count: profiles.length, profiles };
  }

  stat(): string {
    const cachedCount = [...this.caches.values()].reduce((sum, s) => sum + Object.keys(s.profiles).length, 0);
    if (!this.dir || !existsSync(this.dir)) return cachedCount ? `内存 ${cachedCount} 人` : '(空)';
    const files = readdirSync(this.dir).filter(f => f.endsWith('.json'));
    return files.length ? `${files.length} 个服档案` : '(空)';
  }

  clearAll(): string {
    this.caches.clear();
    this.publicCooldowns.clear();
    if (!this.dir || !existsSync(this.dir)) return '社交名录本来就是空的';
    rmSync(this.dir, { recursive: true, force: true });
    return '社交名录已清空';
  }
}
