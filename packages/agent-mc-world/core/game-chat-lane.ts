import { randomUUID } from 'node:crypto';

import type { ChatReplyEligibility } from '../src/contracts/communication.ts';

export type GameChatChannel = 'public' | 'private' | 'nearby';

export interface GameChatMessage {
  id: string;
  scope: string;
  channel: GameChatChannel;
  speaker: string;
  speakerUuid: string;
  displayName?: string;
  text: string;
  observedAt: number;
  /** An explicit mention, verified one-to-one nearby voice or private message may open a batch. */
  opensConversation: boolean;
  address?: 'self' | 'other' | 'none';
  replyEligibility?: ChatReplyEligibility;
  serverRealm?: string;
  worldKey?: string | null;
  connectionGeneration?: number;
  expiresAt?: number;
}

export interface GameChatBatch {
  id: string;
  scope: string;
  channel: GameChatChannel;
  recipient?: { name: string; uuid: string };
  messages: readonly GameChatMessage[];
}

export type GameChatOutcome = 'sent' | 'voice-queued' | 'ignored' | 'handoff' | 'failed' | 'cancelled' | 'unknown-delivery';

interface LaneOptions {
  reply(batch: GameChatBatch, signal: AbortSignal): Promise<string>;
  send(batch: GameChatBatch, text: string): boolean | string;
  settled(batch: GameChatBatch, outcome: GameChatOutcome, text?: string, voiceRequestId?: string): void;
  current(scope: string): boolean;
  shouldHandoff?(batch: GameChatBatch): boolean;
  now?: () => number;
  settleMs?: number;
  timeoutMs?: number;
}

const MAX_THREADS = 6;
const MAX_MESSAGES = 8;
const MAX_INPUT_CHARS = 480;
const MAX_REPLY_CHARS = 160;
const MAX_RECORDED_IDS = 128;
const MESSAGE_TTL_MS = 18_000;
const CHAT_CLOSE_WINDOW_MS = 700;
const CHAT_REPLY_TIMEOUT_MS = 13_000;

function escaped(s: string): string {
  return s.replace(/[.*+?^\x24{}()|[\]\\]/g, '\\$&');
}

function stripChatColors(s: string): string {
  return s.replace(/§[0-9a-fk-orx]/gi, '');
}

function normalize(s: string): string {
  return stripChatColors(s).normalize('NFKC').trim().toLowerCase();
}

function expandPlayerNames(rawNames: readonly string[]): string[] {
  const out = new Set<string>();
  for (const raw of rawNames) {
    const clean = stripChatColors(raw).normalize('NFKC').trim();
    if (!clean) continue;
    const norm = clean.toLowerCase();
    out.add(norm);
    // Extract bare player token when a formatted display name has rank prefixes (e.g. "[VIP] Fishy").
    const tail = /(?:^|[\s\p{P}\p{S}])([\p{L}\p{N}_.-]{2,32})$/u.exec(clean);
    if (tail?.[1]) out.add(tail[1].toLowerCase());
  }
  return [...out];
}

// An unpunctuated CJK vocative is easy to mistake for a reference to a player.
// Accept a complete check-in or sign-off, never a prefix of a longer sentence.
const CHECK_IN = /^(?:还?在(?:不在|吗|么|嘛)|在不|我(?:先)?(?:下(?:来|线|了)|走了?|回(?:来|去|家)|撤了?))[啊呀呢啦哦哈吧了~!?.。…]*$/u;

function checkInAfterName(text: string, name: string): boolean {
  if (!name || !text.startsWith(name)) return false;
  let rest = text.slice(name.length).replace(/^[\s,:!]+/u, '');
  if (name.length >= 2 && rest.startsWith(name)) rest = rest.slice(name.length).replace(/^[\s,:!]+/u, '');
  return CHECK_IN.test(rest);
}

/** Use only after recipient resolution, so a longer peer name always wins. */
export function isNamedCheckIn(message: string, selfNames: readonly string[]): boolean {
  const text = normalize(message).replace(/^@/u, '');
  return selfNames.some(name => checkInAfterName(text, normalize(name)));
}

/** A directed leading mention takes precedence over later mentions quoted as conversation content. */
export function gameChatAddress(
  message: string,
  ownNames: readonly string[],
  playerNames: readonly string[],
): 'self' | 'other' | 'none' {
  const text = normalize(message);
  const names = [...new Set(ownNames.map(normalize).filter(Boolean))];
  if (!names.length || !text) return 'none';
  const others = expandPlayerNames(playerNames)
    .filter(name => name.length >= 2 && !names.includes(name));
  // A Chinese sentence may immediately follow @Account without a separator.
  // Match known names longest first, retaining ASCII account boundaries.
  const recipients = [...names, ...others].sort((a, b) => b.length - a.length);
  if (text.startsWith('@')) {
    const known = recipients.find(name => text.startsWith('@' + name)
      && /^(?:$|[^a-z0-9_.-])/u.test(text.slice(1 + name.length)));
    if (known) return names.includes(known) ? 'self' : 'other';
  }
  const directed = /^@([\p{L}\p{N}_.-]{1,32})(?=$|[\s,，:：!?！？])/u.exec(text);
  if (directed) return names.includes(directed[1]) ? 'self' : 'other';
  const leading = /^([\p{L}\p{N}_.-]{1,32})[,，:：]\s*/u.exec(text);
  if (leading && names.includes(leading[1])) return 'self';
  if (leading && others.includes(leading[1])) return 'other';
  for (const name of recipients) {
    const exact = escaped(name);
    const asciiId = /^[a-z0-9_.-]{3,}$/u.test(name);
    const cue = '(?=$|[\\s,，:：!?！？]|你|我(?:要|想|能不能|可以|准备|打算|来|已经|刚才|刚)?(?:把你|跟你|和你|给你|问你|帮你|找你|带你|去你|到你|在你)|在吗|说话|呢|啊|呀|帮[我忙]|能不能|请|来[一下]|去哪|要不要|怎么|为什么|快|还记得|在哪|干嘛|听得到|听到|什么|啥|弄好|好了吗|上[船车马岸来去]|下[船车马]|走[吧呀啊]|看[看这边这里]|等[一下我]|跟[我上]|别|小心|注意|这边|这里|那边|那里|一起|咱们|我们)';
    const repeatedCallout = name.length >= 2 && new RegExp('^(?:' + exact + '[\\s,，!！]*){2,}' + cue, 'u').test(text);
    if (checkInAfterName(text, name) || repeatedCallout
      || new RegExp('^' + exact + cue, 'u').test(text)
      || (asciiId && new RegExp('^' + exact + '[\\u4e00-\\u9fff]', 'u').test(text))
      || new RegExp('^(?:hi|hey|hello|嗨|嘿|哈喽|你好|喂|诶|哎)[\\s,，!！]*' + exact + '(?=$|[\\s,，:：!?！？]|你|说话|在吗|呢|啊|呀)', 'u').test(text)) {
      return names.includes(name) ? 'self' : 'other';
    }
  }
  return 'none';
}

/** Accept identity only when the native player packet agrees with the online profile. */
export function trustedGameChatSender(packetUuid: string | undefined, playerUuid: string | undefined): string | null {
  const normalizeUuid = (id: string | undefined) => id?.toLowerCase().replace(/-/g, '');
  const player = normalizeUuid(playerUuid);
  if (!player || !/^[0-9a-f]{32}$/u.test(player) || normalizeUuid(packetUuid) !== player) return null;
  return playerUuid ?? null;
}

/** These utterances carry an action or commitment for the main game loop. */
export function requestsGameAction(text: string): boolean {
  if (/(?:传送我|传过来|过来找我|来找我玩|到我这(?:边|里)来|去我(?:家|那)参观|来参观我|跟我(?:去|来|走)|和我(?:一起|组队)|跟我(?:组队|一起)|一起(?:玩|去|打|下副本|探索)|帮我(?:们)?(?:挖|建|盖|找|打|杀|拿|买|卖|做|搬|带|放|采|传送|清理|种|砍|送)|给我(?:点|一|个|些|装备|东西|道具)|(?:要不要|能不能|能否|可以|想和你).{0,8}(?:组队|交易|换物|传送)|\btpa\b|\bteleport (?:to|me)\b|\btrade with me\b|\bfollow me\b|\bjoin (?:me|my party)\b)/iu.test(text)) return true;

  // Only hand off recognizable requests here. The fast conversation model
  // can hand off open-ended requests that this short grammar does not recognize.
  const proposal = /(?:^|[，。！？,!?:：]\s*|(?:请|建议|要不)\s*|你(?:也|先|就)?\s*)(?:(?:把|用)这(?:个|件事)?(?:当作?|当成)|定|设|换)(?:一?个)?(?:新)?目标/u;
  const crafting = /(?:^|[，。！？,!?:：]\s*|(?:请|建议|要不)\s*|你(?:也|先|就)?\s*)(?:(?:不要|别|可以|试着|自己|给自己|先去|去)\s*){0,4}(?:做|合成|造|盖|建|挖|钓|打)(?![到完了])[^，。！？,!?:：]{0,12}(?:剑|镐|斧|甲|套装|装备|房子|小屋|庇护所|基地|农场|鱼|钻石|铁|矿|床|船)/u;
  const english = /(?:^|[,.!?:]\s*|\b(?:please|could you|can you|would you|you should|why not)\s+)(?:(?:set|make|add)\s+(?:a\s+|this\s+as\s+a\s+)?goal\b|(?:craft|make|build|mine)\s+(?:yourself\s+)?(?:a\s+)?(?:diamond|iron|netherite)\s+(?:sword|pickaxe|armor|gear|set)\b)/iu;
  return proposal.test(text) || crafting.test(text) || english.test(text);
}

/** Direct questions about the speaker or a correction to their identity. */
export function requestsGameIdentity(text: string): boolean {
  return /(?:我是谁|认得我|认不认识我|认识我[吗么]|还记得我|记不记得我|知道(?:我是谁|我叫什么|我的名字)|我(?:说)?(?:可)?就是.{1,32}|我(?:的)?(?:名字|昵称|账号)(?:的)?(?:拼音)?(?:是|叫).{1,32}|拼音.{0,12}(?:中文|什么意思)|\bwho am i\b|\b(?:do you (?:know|remember) me|what(?:'s| is) my name)\b)/iu.test(text.normalize('NFKC'));
}

type ChatDraft = { kind: 'reply'; text: string } | { kind: 'ignore' | 'handoff' };

export function parseGameChatDraft(raw: string): ChatDraft {
  const json = raw.trim().replace(/^\x60{3}(?:json)?\s*([\s\S]+?)\s*\x60{3}$/iu, '$1');
  let value: unknown;
  try { value = JSON.parse(json); } catch { throw new Error('Invalid game chat draft'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid game chat draft');
  const answer = value as Record<string, unknown>;
  if (answer.kind === 'ignore' || answer.kind === 'handoff') return { kind: answer.kind };
  if (answer.kind !== 'reply' || typeof answer.text !== 'string') throw new Error('Invalid game chat draft');
  const text = answer.text.trim();
  if (!text || text.length > MAX_REPLY_CHARS || /[\u0000-\u001f\u007f]/u.test(text) || text.normalize('NFKC').startsWith('/')) {
    throw new Error('Invalid game chat line');
  }
  if (/(?:我(?:这就|马上|待会|稍后|等下|会去|现在去|来给|给你|送你)|我已经(?:挖|建|拿|送|买|卖|传送|组队)|\bI(?:'ll| will) (?:give|send|trade|join|teleport|follow|build|dig|bring)\b)/iu.test(text)) {
    return { kind: 'handoff' };
  }
  return { kind: 'reply', text };
}

interface Thread {
  timer?: ReturnType<typeof setTimeout>;
  waiting: GameChatMessage[];
  running?: { controller: AbortController; messageIds: Set<string>; speakerUuids: Set<string> };
}

export interface OwnerSentScope {
  repliedMessageIds?: readonly string[];
  speakerUuid?: string;
  sentAt?: number;
}

export class GameChatLane {
  private readonly threads = new Map<string, Thread>();
  private readonly seen = new Set<string>();
  private readonly now: () => number;
  private readonly settleMs: number;
  private readonly timeoutMs: number;

  constructor(private readonly options: LaneOptions) {
    this.now = options.now ?? Date.now;
    this.settleMs = options.settleMs ?? CHAT_CLOSE_WINDOW_MS;
    this.timeoutMs = options.timeoutMs ?? CHAT_REPLY_TIMEOUT_MS;
  }

  /** True means this exact input is now owned by this lane, and should only be archived. */
  receive(input: GameChatMessage): boolean {
    const now = this.now();
    const effectiveExpiresAt = input.expiresAt ?? (input.observedAt + MESSAGE_TTL_MS);
    if (!this.options.current(input.scope) || !input.speakerUuid || !input.text.trim() || input.text.length > MAX_INPUT_CHARS
      || !Number.isFinite(input.observedAt) || !Number.isFinite(effectiveExpiresAt) || effectiveExpiresAt < now) return false;
    const messageId = JSON.stringify([input.scope, input.channel, input.id]);
    if (this.seen.has(messageId)) return true;
    const opensConversation = input.opensConversation && input.replyEligibility !== 'bystander' && input.address !== 'other';
    const key = this.key(input.scope, input.channel, input.speakerUuid);
    let thread = this.threads.get(key);
    if ((!thread?.waiting.length && !opensConversation)
      || (thread?.waiting.length ?? 0) >= MAX_MESSAGES
      || (!thread && this.threads.size >= MAX_THREADS)) return false;
    if (!thread) {
      thread = { waiting: [] };
      this.threads.set(key, thread);
    }
    this.seen.add(messageId);
    if (this.seen.size > MAX_RECORDED_IDS) this.seen.delete(this.seen.values().next().value!);
    thread.waiting.push({ ...input, opensConversation });
    this.arm(key, thread);
    return true;
  }

  ownerSent(scope: string, channel: GameChatChannel, recipientUuid?: string, target?: OwnerSentScope): void {
    const key = this.key(scope, channel, recipientUuid ?? '');
    const thread = this.threads.get(key);
    if (!thread) return;
    if (!target || channel === 'private') {
      this.resetThread(key, thread);
      return;
    }
    const idSet = target.repliedMessageIds?.length ? new Set(target.repliedMessageIds) : null;
    const cutoff = target.sentAt ?? this.now();
    const matchesMessage = (row: GameChatMessage): boolean => {
      if (idSet) return idSet.has(row.id);
      if (target.speakerUuid) return row.speakerUuid === target.speakerUuid && row.observedAt <= cutoff;
      return row.observedAt <= cutoff;
    };
    thread.waiting = thread.waiting.filter(row => !matchesMessage(row));
    if (thread.running) {
      const running = thread.running;
      const allCovered = idSet
        ? [...running.messageIds].every(id => idSet.has(id))
        : target.speakerUuid
          ? [...running.speakerUuids].every(uuid => uuid === target.speakerUuid)
          : true;
      if (allCovered) running.controller.abort();
    }
    if (!thread.waiting.length && !thread.running) {
      this.resetThread(key, thread);
    } else if (!thread.waiting.some(row => row.opensConversation) && !thread.running) {
      clearTimeout(thread.timer);
      thread.timer = undefined;
    }
  }

  reset(): void {
    for (const [key, thread] of this.threads) this.resetThread(key, thread);
    this.seen.clear();
  }

  private key(scope: string, channel: GameChatChannel, uuid: string): string {
    return JSON.stringify(channel === 'private' ? [scope, channel, uuid] : [scope, channel]);
  }

  private resetThread(key: string, thread: Thread): void {
    clearTimeout(thread.timer);
    thread.running?.controller.abort();
    this.threads.delete(key);
  }

  private arm(key: string, thread: Thread): void {
    if (thread.timer || thread.running || !thread.waiting.length) return;
    thread.timer = setTimeout(() => {
      thread.timer = undefined;
      void this.run(key, thread);
    }, this.settleMs);
    thread.timer.unref?.();
  }

  private async run(key: string, thread: Thread): Promise<void> {
    const notExpired = (row: GameChatMessage, at: number) => (row.expiresAt ?? (row.observedAt + MESSAGE_TTL_MS)) >= at;
    const nowStart = this.now();
    const fresh = thread.waiting.splice(0).filter(row => notExpired(row, nowStart))
      .sort((left, right) => left.observedAt - right.observedAt);
    const first = fresh.find(row => row.opensConversation && row.replyEligibility !== 'bystander' && row.address !== 'other');
    if (!first || this.threads.get(key) !== thread || !this.options.current(first.scope)) {
      if (this.threads.get(key) === thread) this.threads.delete(key);
      return;
    }
    const openerSpeakers = new Set(fresh.filter(row => row.opensConversation).map(row => row.speakerUuid));
    const ambiguousNearby = first.channel === 'nearby' && new Set(fresh.map(row => row.speakerUuid)).size > 1;
    const batch: GameChatBatch = {
      id: randomUUID(), scope: first.scope, channel: first.channel,
      ...(first.channel === 'private' ? { recipient: { name: first.speaker, uuid: first.speakerUuid } } : {}),
      messages: fresh,
    };
    const controller = new AbortController();
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), this.timeoutMs);
    timer.unref?.();
    const signal = AbortSignal.any([timeout.signal, controller.signal]);
    thread.running = {
      controller,
      messageIds: new Set(fresh.filter(row => row.opensConversation).map(row => row.id)),
      speakerUuids: openerSpeakers,
    };
    const stillCurrent = () => this.threads.get(key) === thread && this.options.current(first.scope);
    let result: GameChatOutcome = 'cancelled';
    let text: string | undefined;
    let voiceRequestId: string | undefined;
    try {
      if (ambiguousNearby || fresh.some(row => row.opensConversation && requestsGameAction(row.text)) || this.options.shouldHandoff?.(batch)) {
        result = 'handoff';
      } else {
        const draft = parseGameChatDraft(await this.options.reply(batch, signal));
        signal.throwIfAborted();
        if (!stillCurrent() || !notExpired(first, this.now())) return;
        if (draft.kind === 'ignore') result = 'ignored';
        else if (draft.kind === 'handoff') result = 'handoff';
        else if (draft.kind === 'reply') {
          text = draft.text;
          // A transport exception can occur after the packet is written. Never
          // ask the main loop to blindly retry an ambiguous write.
          result = 'unknown-delivery';
          const sent = this.options.send(batch, text);
          if (typeof sent === 'string' && sent) {
            result = 'voice-queued';
            voiceRequestId = sent;
          } else result = sent === true ? 'sent' : 'failed';
        }
      }
    } catch {
      if (result !== 'unknown-delivery') result = controller.signal.aborted ? 'cancelled' : 'failed';
    } finally {
      clearTimeout(timer);
      thread.running = undefined;
      if (stillCurrent()) {
        if (thread.waiting.some(row => row.opensConversation)) this.arm(key, thread);
        else if (!thread.waiting.length) this.threads.delete(key);
        if (!notExpired(first, this.now()) && !['sent', 'voice-queued', 'unknown-delivery'].includes(result)) result = 'cancelled';
        this.options.settled(batch, result, text, voiceRequestId);
      }
    }
  }
}
