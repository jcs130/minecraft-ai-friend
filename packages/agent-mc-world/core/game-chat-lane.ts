import { randomUUID } from 'node:crypto';

export type GameChatChannel = 'public' | 'private' | 'nearby';

export interface GameChatMessage {
  id: string;
  scope: string;
  channel: GameChatChannel;
  speaker: string;
  speakerUuid: string;
  text: string;
  observedAt: number;
  /** Only an explicit mention or authenticated private message may open a batch. */
  opensConversation: boolean;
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
    if (new RegExp('^' + exact + '(?=$|[\\s,，:：!?！？]|你|在吗|说话|呢|啊|呀|帮[我忙]|能不能|请|来[一下]|去哪|要不要|怎么|为什么|快|还记得|在哪|干嘛|听得到|什么|啥|弄好|好了吗)', 'u').test(text)
      || (asciiId && new RegExp('^' + exact + '[\\u4e00-\\u9fff]', 'u').test(text))
      || new RegExp('^(?:hi|hey|hello|嗨|嘿|哈喽|你好|喂|诶)[\\s,，!！]*' + exact + '(?=$|[\\s,，:：!?！？]|你|说话|在吗|呢)', 'u').test(text)) {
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
  return /(?:传送我|传过来|跟我(?:去|来|走)|和我(?:一起|组队)|跟我(?:组队|一起)|一起(?:玩|去|打|下副本|探索)|帮我(?:挖|建|找|打|杀|拿|买|卖|做|搬|带|放|采|传送|清理|种|砍|送)|给我(?:点|一|个|些|装备|东西|道具)|(?:要不要|能不能|能否|可以|想和你).{0,8}(?:组队|交易|换物|传送)|\btpa\b|\bteleport (?:to|me)\b|\btrade with me\b|\bfollow me\b|\bjoin (?:me|my party)\b)/iu.test(text);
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
  running?: { controller: AbortController };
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
    if (!this.options.current(input.scope) || !input.speakerUuid || !input.text.trim() || input.text.length > MAX_INPUT_CHARS
      || !Number.isFinite(input.observedAt) || input.observedAt + MESSAGE_TTL_MS < this.now()) return false;
    const messageId = JSON.stringify([input.scope, input.channel, input.id]);
    if (this.seen.has(messageId)) return true;
    const key = this.key(input.scope, input.channel, input.speakerUuid);
    let thread = this.threads.get(key);
    if ((!thread?.waiting.length && !input.opensConversation)
      || (thread?.waiting.length ?? 0) >= MAX_MESSAGES
      || (!thread && this.threads.size >= MAX_THREADS)) return false;
    if (!thread) {
      thread = { waiting: [] };
      this.threads.set(key, thread);
    }
    this.seen.add(messageId);
    if (this.seen.size > MAX_RECORDED_IDS) this.seen.delete(this.seen.values().next().value!);
    thread.waiting.push(input);
    this.arm(key, thread);
    return true;
  }

  ownerSent(scope: string, channel: GameChatChannel, recipientUuid?: string): void {
    const key = this.key(scope, channel, recipientUuid ?? '');
    const thread = this.threads.get(key);
    if (thread) this.resetThread(key, thread);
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
    const fresh = thread.waiting.splice(0).filter(row => row.observedAt + MESSAGE_TTL_MS >= this.now())
      .sort((left, right) => left.observedAt - right.observedAt);
    const first = fresh.find(row => row.opensConversation);
    if (!first || this.threads.get(key) !== thread || !this.options.current(first.scope)) {
      if (this.threads.get(key) === thread) this.threads.delete(key);
      return;
    }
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
    thread.running = { controller };
    const stillCurrent = () => this.threads.get(key) === thread && this.options.current(first.scope);
    let result: GameChatOutcome = 'cancelled';
    let text: string | undefined;
    let voiceRequestId: string | undefined;
    try {
      if (fresh.some(row => row.opensConversation && requestsGameAction(row.text)) || this.options.shouldHandoff?.(batch)) {
        result = 'handoff';
      } else {
        const draft = parseGameChatDraft(await this.options.reply(batch, signal));
        signal.throwIfAborted();
        if (!stillCurrent() || first.observedAt + MESSAGE_TTL_MS < this.now()) return;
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
        if (thread.waiting.length) this.arm(key, thread);
        else this.threads.delete(key);
        if (first.observedAt + MESSAGE_TTL_MS < this.now() && !['sent', 'voice-queued', 'unknown-delivery'].includes(result)) result = 'cancelled';
        this.options.settled(batch, result, text, voiceRequestId);
      }
    }
  }
}
