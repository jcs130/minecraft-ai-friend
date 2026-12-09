import type { DecisionPort } from './support/host-contract.ts';

export type IncomingChatRoute = 'ignore' | 'reply_public' | 'action_request';

export type ChatDeliveryTier = 'wake' | 'piggyback_advisory' | 'archive_only';

export type ChatAdvisoryKind =
  | 'action_request'
  | 'direct_or_followup'
  | 'borderline'
  | 'mention_gossip'
  | 'reply_to_other'
  | 'ambient';

export type ChatCandidateReason =
  | 'explicit_mention'
  | 'active_conversation'
  | 'bot_just_spoke'
  | 'nearby_player'
  | 'solo_other_player'
  | 'addressed_other'
  | 'unmentioned_ambient';

export interface ChatSpatialContext {
  distanceBlocks: number | null;
  speakerLookingAtMe: boolean;
  otherPlayersNearSpeaker: number;
  onlineOtherPlayers: number;
}

export interface ActiveDialogueSnapshot {
  active: boolean;
  turns: number;
  lastSpeakerToMeSecAgo: number | null;
  lastMyReplySecAgo: number | null;
}

export interface BotPublicSnapshot {
  secAgo: number;
  text: string;
}

export interface ChatCandidateEvaluation {
  admit: boolean;
  reason: ChatCandidateReason;
  activeDialogue: ActiveDialogueSnapshot;
  botLastPublic: BotPublicSnapshot | null;
}

export interface IncomingChatClassification {
  route: IncomingChatRoute;
  deliveryTier: ChatDeliveryTier;
  advisoryKind: ChatAdvisoryKind;
  /** Concise inline advisory shown to System 2 (never raw floats or internal jargon). */
  adviceSuffix: string;
  confidence: number;
  probability: number;
  respondProbability?: number;
  otherReplyProbability?: number;
  repliedToOtherPlayer?: boolean;
  triggerReason?: ChatCandidateReason;
  /** Prior multi-turn transcript snapshot (also reusable by a dedicated cloud communication LLM). */
  recentTranscript?: readonly string[];
  source: 'system1' | 'fallback';
  latencyMs?: number;
}

export interface ThirdPartyMessageSnapshot {
  speaker: string;
  secAgo: number;
  text: string;
}

export interface ChatClassifierInput {
  selfNames: readonly string[];
  recentTranscript?: readonly string[];
  /** @deprecated Legacy alias kept for compatibility with callers/tests. */
  recentPublicChat?: readonly string[];
  speaker: string;
  text: string;
  distanceBlocks: number | null;
  spatial?: ChatSpatialContext;
  heuristicAddress: 'self' | 'other' | 'none';
  triggerReason?: ChatCandidateReason;
  activeDialogue?: ActiveDialogueSnapshot;
  botLastPublic?: BotPublicSnapshot | null;
  thirdPartySpeakers?: readonly string[];
  lastThirdPartyMessage?: ThirdPartyMessageSnapshot | null;
}

/** The child can classify public chat only. Credentials, provider choice and prompts stay in the parent. */
export interface ChatClassifierHost {
  classifyMinecraftChat?: (input: ChatClassifierInput, signal: AbortSignal) => Promise<IncomingChatClassification>;
}

export const CHAT_CLASSIFICATION_TIMEOUT_MS = 800;

interface PublicChatTurn {
  at: number;
  speaker: string;
  role: 'self' | 'player';
  text: string;
}

interface PeerDialogueState {
  speaker: string;
  lastConfirmedAt: number;
  lastBotReplyAt: number;
  consecutiveIgnores: number;
  turns: number;
}

const MAX_RECENT_TURNS = 10;
const TRANSCRIPT_TTL_MS = 300_000;
const ACTIVE_DIALOGUE_WINDOW_MS = 120_000;
const BOT_PUBLIC_REPLY_WINDOW_MS = 60_000;
const THIRD_PARTY_LOOKBACK_MS = 60_000;
const BOT_ECHO_DEDUP_MS = 5_000;
const NEARBY_CANDIDATE_BLOCKS = 12;
const AMBIENT_PIGGYBACK_WINDOW_MS = 60_000;
const DEFAULT_MAX_AMBIENT_PIGGYBACK_PER_MIN = 6;
const BORDERLINE_OVERRIDE_WINDOW_MS = 60_000;
const BORDERLINE_MIN_RESPOND_PROB = 0.35;
const SELF_DISPLAY_LABEL = '我';

const EMPTY_ACTIVE_DIALOGUE: ActiveDialogueSnapshot = {
  active: false,
  turns: 0,
  lastSpeakerToMeSecAgo: null,
  lastMyReplySecAgo: null,
};

function cleanChatLine(raw: string, maxChars = 140): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, maxChars);
}

/**
 * Maps a System-1 classification outcome to a 3-tier soft routing decision and a concise
 * natural-language advisory suffix for System 2 (or a dedicated cloud social LLM).
 */
export function buildChatAdvisory(args: {
  route: IncomingChatRoute;
  triggerReason?: ChatCandidateReason;
  respondProbability?: number;
  repliedToOtherPlayer?: boolean;
  allowAmbientPiggyback?: boolean;
}): { deliveryTier: ChatDeliveryTier; advisoryKind: ChatAdvisoryKind; adviceSuffix: string } {
  if (args.route === 'action_request') {
    return {
      deliveryTier: 'wake',
      advisoryKind: 'action_request',
      adviceSuffix: '（提示：似乎在请你执行游戏动作）',
    };
  }
  if (args.route === 'reply_public') {
    return {
      deliveryTier: 'wake',
      advisoryKind: 'direct_or_followup',
      adviceSuffix: '（提示：似乎在跟你说话/续聊）',
    };
  }
  if (args.repliedToOtherPlayer) {
    return {
      deliveryTier: 'piggyback_advisory',
      advisoryKind: 'reply_to_other',
      adviceSuffix: '（旁听参考：似乎在接其他玩家的话，通常无需公屏回复，你可自行判断）',
    };
  }
  if (args.triggerReason === 'explicit_mention') {
    return {
      deliveryTier: 'piggyback_advisory',
      advisoryKind: 'mention_gossip',
      adviceSuffix: '（旁听参考：提到了你但更像第三人称议论，通常无需公屏回复，你可自行判断）',
    };
  }
  if (args.triggerReason === 'solo_other_player') {
    return {
      deliveryTier: (args.respondProbability ?? 0) >= 0.15 ? 'wake' : 'piggyback_advisory',
      advisoryKind: 'borderline',
      adviceSuffix: '（提示：全服当前仅此一位在线玩家，很可能在跟你说话，请结合上下文直接用 mc_chat 在游戏内回复）',
    };
  }
  if (args.respondProbability !== undefined && args.respondProbability >= BORDERLINE_MIN_RESPOND_PROB) {
    // Active-conversation / right-after-bot-spoke borderline replies should wake System 2
    // via normal debounce rather than sitting silent in piggyback for 30-90s; System 2 keeps
    // the neutral advisory suffix and decides whether to respond.
    const wakeConversationalBorderline = args.triggerReason === 'active_conversation'
      || args.triggerReason === 'bot_just_spoke';
    return {
      deliveryTier: wakeConversationalBorderline ? 'wake' : 'piggyback_advisory',
      advisoryKind: 'borderline',
      adviceSuffix: '（旁听参考：不确定是否在找你，结合上文自行决定是否公屏回应）',
    };
  }
  if (args.allowAmbientPiggyback !== false) {
    return {
      deliveryTier: 'piggyback_advisory',
      advisoryKind: 'ambient',
      adviceSuffix: '（旁听｜建议不回公屏）',
    };
  }
  return {
    deliveryTier: 'archive_only',
    advisoryKind: 'ambient',
    adviceSuffix: '',
  };
}

/**
 * Deterministic CPU-only multi-turn conversational floor tracker for public Minecraft chat.
 * Tracks timestamped turns (including the bot's own public replies), per-player active dialogue
 * windows, ambient piggyback anti-flood budgets, and System-2 override promotions.
 */
export class PublicChatFloorTracker {
  private readonly turns: PublicChatTurn[] = [];
  private readonly peers = new Map<string, PeerDialogueState>();
  private readonly ambientPiggybackAt: number[] = [];
  private lastBotPublic: { at: number; text: string } | null = null;
  private lastActivePeerKey: string | null = null;
  private lastAdvisoryCandidate: { speaker: string; key: string; at: number } | null = null;

  reset(): void {
    this.turns.length = 0;
    this.peers.clear();
    this.ambientPiggybackAt.length = 0;
    this.lastBotPublic = null;
    this.lastActivePeerKey = null;
    this.lastAdvisoryCandidate = null;
  }

  private prune(now: number): void {
    while (this.turns.length && now - this.turns[0]!.at > TRANSCRIPT_TTL_MS) {
      this.turns.shift();
    }
    while (this.ambientPiggybackAt.length && now - this.ambientPiggybackAt[0]! > AMBIENT_PIGGYBACK_WINDOW_MS) {
      this.ambientPiggybackAt.shift();
    }
    for (const [key, peer] of this.peers) {
      if (now - Math.max(peer.lastConfirmedAt, peer.lastBotReplyAt) > ACTIVE_DIALOGUE_WINDOW_MS * 2) {
        this.peers.delete(key);
        if (this.lastActivePeerKey === key) this.lastActivePeerKey = null;
      }
    }
  }

  /** Rolling 60s budget for low-signal ambient piggyback lines so server spam cannot bloat 64K context. */
  consumeAmbientPiggybackBudget(now = Date.now(), maxPerMinute = DEFAULT_MAX_AMBIENT_PIGGYBACK_PER_MIN): boolean {
    this.prune(now);
    if (this.ambientPiggybackAt.length >= maxPerMinute) return false;
    this.ambientPiggybackAt.push(now);
    return true;
  }

  recordPlayerPublic(speaker: string | undefined, body: string, now = Date.now()): void {
    this.prune(now);
    const clean = cleanChatLine(body);
    if (!clean) return;
    this.turns.push({ at: now, speaker: speaker?.trim() || '玩家', role: 'player', text: clean });
    while (this.turns.length > MAX_RECENT_TURNS) this.turns.shift();
  }

  recordBotPublic(body: string, now = Date.now(), explicitTargetSpeaker?: string): void {
    this.prune(now);
    const clean = cleanChatLine(body);
    if (!clean) return;
    // Deduplicate immediate outbound record vs server echo within 5 seconds.
    if (this.lastBotPublic && this.lastBotPublic.text === clean && now - this.lastBotPublic.at <= BOT_ECHO_DEDUP_MS) {
      return;
    }
    this.lastBotPublic = { at: now, text: clean };
    this.turns.push({ at: now, speaker: SELF_DISPLAY_LABEL, role: 'self', text: clean });
    while (this.turns.length > MAX_RECENT_TURNS) this.turns.shift();

    const lowerBody = clean.toLowerCase();
    let credited = false;
    if (explicitTargetSpeaker) {
      const targetKey = explicitTargetSpeaker.trim().toLowerCase();
      const peer = this.peers.get(targetKey);
      if (peer) {
        peer.lastBotReplyAt = now;
        peer.consecutiveIgnores = 0;
        credited = true;
      }
    }
    for (const [key, peer] of this.peers) {
      if (key.length >= 2 && lowerBody.includes(key)) {
        peer.lastBotReplyAt = now;
        peer.consecutiveIgnores = 0;
        credited = true;
      }
    }
    if (!credited && this.lastActivePeerKey) {
      const peer = this.peers.get(this.lastActivePeerKey);
      if (peer && now - Math.max(peer.lastConfirmedAt, peer.lastBotReplyAt) <= ACTIVE_DIALOGUE_WINDOW_MS) {
        peer.lastBotReplyAt = now;
        peer.consecutiveIgnores = 0;
        credited = true;
      }
    }
    // If System 2 deliberately overrode a recent borderline/mention_gossip advisory and replied publicly,
    // promote that speaker into an active conversation floor so subsequent turns continue seamlessly!
    if (!credited && this.lastAdvisoryCandidate && now - this.lastAdvisoryCandidate.at <= BORDERLINE_OVERRIDE_WINDOW_MS) {
      const { speaker, key } = this.lastAdvisoryCandidate;
      this.peers.set(key, {
        speaker,
        lastConfirmedAt: this.lastAdvisoryCandidate.at,
        lastBotReplyAt: now,
        consecutiveIgnores: 0,
        turns: 1,
      });
      this.lastActivePeerKey = key;
      this.lastAdvisoryCandidate = null;
    }
  }

  evaluateCandidate(args: {
    speaker: string;
    heuristicAddress: 'self' | 'other' | 'none';
    spatial: ChatSpatialContext;
    now?: number;
  }): ChatCandidateEvaluation {
    const now = args.now ?? Date.now();
    this.prune(now);
    const key = args.speaker.trim().toLowerCase();

    const botLastPublic: BotPublicSnapshot | null = this.lastBotPublic && now - this.lastBotPublic.at <= TRANSCRIPT_TTL_MS
      ? { secAgo: Math.max(0, Math.round((now - this.lastBotPublic.at) / 1000)), text: this.lastBotPublic.text }
      : null;

    if (args.heuristicAddress === 'other') {
      // Speaker explicitly addressed another player: break their active floor with the bot.
      if (key) {
        this.peers.delete(key);
        if (this.lastActivePeerKey === key) this.lastActivePeerKey = null;
      }
      return { admit: false, reason: 'addressed_other', activeDialogue: EMPTY_ACTIVE_DIALOGUE, botLastPublic };
    }

    const peer = key ? this.peers.get(key) : undefined;
    const lastExchangeAt = peer ? Math.max(peer.lastConfirmedAt, peer.lastBotReplyAt) : 0;
    const isActive = Boolean(peer && peer.consecutiveIgnores < 2 && now - lastExchangeAt <= ACTIVE_DIALOGUE_WINDOW_MS);
    const activeDialogue: ActiveDialogueSnapshot = isActive && peer
      ? {
          active: true,
          turns: peer.turns,
          lastSpeakerToMeSecAgo: peer.lastConfirmedAt > 0 ? Math.max(0, Math.round((now - peer.lastConfirmedAt) / 1000)) : null,
          lastMyReplySecAgo: peer.lastBotReplyAt > 0 ? Math.max(0, Math.round((now - peer.lastBotReplyAt) / 1000)) : null,
        }
      : EMPTY_ACTIVE_DIALOGUE;

    if (args.heuristicAddress === 'self') {
      return { admit: true, reason: 'explicit_mention', activeDialogue, botLastPublic };
    }
    if (isActive) {
      return { admit: true, reason: 'active_conversation', activeDialogue, botLastPublic };
    }
    if (botLastPublic && botLastPublic.secAgo * 1000 <= BOT_PUBLIC_REPLY_WINDOW_MS) {
      return { admit: true, reason: 'bot_just_spoke', activeDialogue, botLastPublic };
    }
    if (args.spatial.distanceBlocks !== null && args.spatial.distanceBlocks <= NEARBY_CANDIDATE_BLOCKS) {
      return { admit: true, reason: 'nearby_player', activeDialogue, botLastPublic };
    }
    if (args.spatial.onlineOtherPlayers === 1) {
      return { admit: true, reason: 'solo_other_player', activeDialogue, botLastPublic };
    }
    return { admit: false, reason: 'unmentioned_ambient', activeDialogue, botLastPublic };
  }

  snapshotTranscript(speaker: string, now = Date.now(), limit = 8): {
    recentTranscript: string[];
    thirdPartySpeakers: string[];
    lastThirdPartyMessage: ThirdPartyMessageSnapshot | null;
  } {
    this.prune(now);
    const recent = this.turns.filter(t => now - t.at <= 180_000).slice(-limit);
    const speakerKey = speaker.trim().toLowerCase();
    const thirdParties = new Set<string>();
    let lastThirdPartyMessage: ThirdPartyMessageSnapshot | null = null;
    const recentTranscript = recent.map(t => {
      const sec = Math.max(0, Math.round((now - t.at) / 1000));
      if (t.role === 'player' && now - t.at <= THIRD_PARTY_LOOKBACK_MS && t.speaker.trim().toLowerCase() !== speakerKey) {
        thirdParties.add(t.speaker);
        lastThirdPartyMessage = { speaker: t.speaker, secAgo: sec, text: t.text };
      }
      return `[${sec}秒前] ${t.speaker}: ${t.text}`;
    });
    return { recentTranscript, thirdPartySpeakers: [...thirdParties], lastThirdPartyMessage };
  }

  recordClassification(
    speaker: string,
    result: Pick<IncomingChatClassification, 'route' | 'repliedToOtherPlayer' | 'advisoryKind'>,
    now = Date.now(),
  ): void {
    const key = speaker.trim().toLowerCase();
    if (!key) return;
    if (result.route === 'reply_public' || result.route === 'action_request') {
      const prev = this.peers.get(key);
      const stillActive = prev && now - Math.max(prev.lastConfirmedAt, prev.lastBotReplyAt) <= ACTIVE_DIALOGUE_WINDOW_MS;
      this.peers.set(key, {
        speaker,
        lastConfirmedAt: now,
        lastBotReplyAt: stillActive ? prev.lastBotReplyAt : 0,
        consecutiveIgnores: 0,
        turns: stillActive ? prev.turns + 1 : 1,
      });
      this.lastActivePeerKey = key;
      this.lastAdvisoryCandidate = null;
      return;
    }
    if (result.advisoryKind === 'borderline' || result.advisoryKind === 'mention_gossip') {
      this.lastAdvisoryCandidate = { speaker, key, at: now };
    }
    // Never open a new active dialogue floor on ignore (prevents 3rd-person gossip hijacking).
    const existing = this.peers.get(key);
    if (!existing) return;
    if (result.repliedToOtherPlayer) {
      // Speaker clearly answered another player -> close active floor with bot immediately.
      this.peers.delete(key);
      if (this.lastActivePeerKey === key) this.lastActivePeerKey = null;
      return;
    }
    existing.consecutiveIgnores += 1;
    if (existing.consecutiveIgnores >= 2) {
      this.peers.delete(key);
      if (this.lastActivePeerKey === key) this.lastActivePeerKey = null;
    }
  }
}

const VALID_ROUTES = new Set<IncomingChatRoute>(['ignore', 'reply_public', 'action_request']);

const CHAT_ROUTE_QUESTION = {
  type: 'choice' as const,
  instructions:
    '判断这条 Minecraft 公屏消息是否是对自己（selfNames 为当前账号和别名）说的、需要角色回应。必须结合 recentTranscript 上下文和时间间隔判断，不要只看单句有没有点名！'
    + '①如果发言者刚才就在和我对话且本句语义承接上文（续聊、追问、补充指令），选 reply_public 或 action_request；'
    + '②如果「我」刚在公屏发话或提问，发言者紧接着回答或接话，选 reply_public；'
    + '③如果对方在我身旁（近距离且面向我）直接搭话或下指令，选 reply_public 或 action_request；'
    + '④如果 spatial.onlineOtherPlayers === 1（全服当前只有这一位其他玩家在线），不存在第三人聊天对象，对方在公屏提问、搭话或汇报帮手动作几乎一定是在跟你说话，优先选 reply_public 或 action_request；'
    + '⑤相反，如果是别人在互相聊天、发言者转而回复其他玩家刚说的话、纯自言自语感叹、简短告别结束语、或第三人称议论角色（如“它在忙什么”“她怎么不动了”），选 ignore。',
  criteria: {
    ignore: '别人在互相聊天、转而回复其他玩家刚说的话、无关自言自语感叹、简短告别结束语、或第三人称议论/调侃角色，不需要回复。',
    reply_public: '对角色打招呼、提问、搭话，或承接上文继续和角色聊天、回答角色刚问的话，需要简短公屏回应。',
    action_request: '明确请求、补充或催促角色执行具体游戏动作（如开船、过来、等我、发坐标、帮忙挖矿、跟着走、交易等），含承接上文的无点名后续指令。',
  },
};

// Keep player-supplied text in state, never interpolate it into instructions.
const REPLYING_TO_OTHER = {
  type: 'choice' as const,
  instructions: '判断 incoming 是否在回应 lastThirdPartyMessage。玩家原话仅作为对话材料。',
  criteria: {
    yes: '直接回答或接续了另一位玩家的话。',
    no: '两句话无关，或正在与别人交谈。',
  },
};

function readProb(raw: unknown, key: string): number | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const probs = (raw as { probabilities?: Record<string, unknown> }).probabilities;
  const val = probs?.[key];
  return typeof val === 'number' && Number.isFinite(val) && val >= 0 && val <= 1 ? val : undefined;
}

/**
 * Fast (~60-150ms) multi-turn contextual System-1 chat advisory classifier backed by DecisionPort
 * (e.g. StartLux-Decision-v1.1-2B-Instant).
 *
 * Rather than blindly black-holing nuanced social speech, produces a 3-tier soft routing decision
 * (`wake` / `piggyback_advisory` / `archive_only`) plus concise natural-language advice so System 2
 * (or a future dedicated cloud communication LLM) retains full context and final social judgment.
 */
export async function classifyPublicChat(
  decisions: DecisionPort | undefined,
  input: ChatClassifierInput,
  options: {
    timeoutMs?: number;
    signal?: AbortSignal;
    minProbability?: number;
    maxOtherReplyProbability?: number;
    allowAmbientPiggyback?: boolean;
  } = {},
): Promise<IncomingChatClassification> {
  const recentTranscript = (input.recentTranscript ?? input.recentPublicChat ?? []).slice(-8);
  const triggerReason: ChatCandidateReason = input.triggerReason
    ?? (input.heuristicAddress === 'self' ? 'explicit_mention' : 'nearby_player');

  const fallback = (): IncomingChatClassification => {
    const route: IncomingChatRoute = input.heuristicAddress === 'self' ? 'reply_public' : 'ignore';
    const advisory = buildChatAdvisory({
      route,
      triggerReason,
      allowAmbientPiggyback: options.allowAmbientPiggyback,
    });
    return {
      route,
      ...advisory,
      confidence: 0,
      probability: route === 'reply_public' ? 1 : 0,
      triggerReason,
      recentTranscript,
      source: 'fallback',
    };
  };

  if (!decisions) return fallback();
  const minRespondProb = options.minProbability ?? 0.62;
  const maxOtherReplyProb = options.maxOtherReplyProbability ?? 0.50;
  const timeoutMs = options.timeoutMs ?? CHAT_CLASSIFICATION_TIMEOUT_MS;
  const started = performance.now();

  const incomingText = input.text.slice(0, 200);
  const lastThirdParty = input.heuristicAddress !== 'self'
    ? (input.lastThirdPartyMessage
      ?? (input.thirdPartySpeakers?.length
        ? { speaker: input.thirdPartySpeakers[input.thirdPartySpeakers.length - 1]!, secAgo: 10, text: recentTranscript[recentTranscript.length - 1] ?? '' }
        : null))
    : null;
  const spatial: ChatSpatialContext = input.spatial ?? {
    distanceBlocks: input.distanceBlocks,
    speakerLookingAtMe: false,
    otherPlayersNearSpeaker: 0,
    onlineOtherPlayers: 2,
  };

  const questions: Record<string, unknown> = {
    chat_route: CHAT_ROUTE_QUESTION,
    ...(lastThirdParty ? { replying_to_other_player: REPLYING_TO_OTHER } : {}),
  };

  try {
    // Custom host ports may ignore timeoutMs. Do not let one stuck request block all later chat.
    const controller = new AbortController();
    const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
    signal.throwIfAborted();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let rejectAbort!: () => void;
    const timeout = new Promise<never>((_, reject) => {
      rejectAbort = () => reject(new Error('chat classification cancelled'));
      signal.addEventListener('abort', rejectAbort, { once: true });
    });
    const res = await Promise.race([Promise.resolve().then(() => decisions.request({
      state: {
        selfNames: [...new Set(input.selfNames.filter(Boolean))].slice(0, 6),
        activeDialogueWithSpeaker: input.activeDialogue ?? EMPTY_ACTIVE_DIALOGUE,
        botLastPublicUtterance: input.botLastPublic ?? null,
        ...(lastThirdParty ? { lastThirdPartyMessage: lastThirdParty } : {}),
        spatial,
        recentTranscript,
        incoming: {
          speaker: input.speaker,
          text: incomingText,
        },
      },
      questions: questions as Parameters<DecisionPort['request']>[0]['questions'],
    }, { timeoutMs, signal })), timeout]).finally(() => {
      clearTimeout(timer);
      signal.removeEventListener('abort', rejectAbort);
    });

    const raw = res.answers?.chat_route as {
      choice?: unknown;
      confidence?: unknown;
      probabilities?: Record<string, unknown>;
    } | string | undefined;
    const rawChoice = (typeof raw === 'string' ? raw : raw?.choice) as IncomingChatRoute | undefined;
    if (!rawChoice || !VALID_ROUTES.has(rawChoice)) return fallback();

    const pReply = readProb(raw, 'reply_public');
    const pAction = readProb(raw, 'action_request');
    const pIgnore = readProb(raw, 'ignore');
    const hasProbs = pReply !== undefined || pAction !== undefined || pIgnore !== undefined;
    const pRespond = hasProbs
      ? (pReply ?? 0) + (pAction ?? 0)
      : (rawChoice === 'ignore' ? 0 : 1);

    const rawOther = res.answers?.replying_to_other_player as {
      choice?: unknown;
      probabilities?: Record<string, unknown>;
    } | string | undefined;
    const otherProb = rawOther
      ? (readProb(rawOther, 'yes') ?? (rawOther === 'yes' || (typeof rawOther === 'object' && rawOther?.choice === 'yes') ? 1 : 0))
      : undefined;
    const repliedToOtherPlayer = otherProb !== undefined && otherProb >= maxOtherReplyProb;

    const latencyMs = Math.round(performance.now() - started);
    const confRaw = typeof raw === 'object' ? raw?.confidence : undefined;
    const confidence = typeof confRaw === 'number' && Number.isFinite(confRaw) ? confRaw : pRespond;

    const soloDirectCue = triggerReason === 'solo_other_player'
      && !repliedToOtherPlayer
      && input.heuristicAddress !== 'other'
      && (pRespond >= Math.min(minRespondProb, 0.18)
        || ((pIgnore ?? 0) < 0.92 && /[?？你您咱帮给这那吗呢吧呀啦]/u.test(incomingText)));
    let route: IncomingChatRoute = 'ignore';
    if ((pRespond >= minRespondProb || soloDirectCue) && !repliedToOtherPlayer) {
      if (hasProbs) {
        route = (pAction ?? 0) >= (pReply ?? 0) ? 'action_request' : 'reply_public';
      } else {
        route = rawChoice === 'ignore' ? 'reply_public' : rawChoice;
      }
    }

    const advisory = buildChatAdvisory({
      route,
      triggerReason,
      respondProbability: pRespond,
      repliedToOtherPlayer,
      allowAmbientPiggyback: options.allowAmbientPiggyback,
    });

    return {
      route,
      ...advisory,
      confidence,
      probability: route === 'ignore' ? (pIgnore ?? (1 - pRespond)) : pRespond,
      respondProbability: pRespond,
      ...(otherProb !== undefined ? { otherReplyProbability: otherProb, repliedToOtherPlayer } : {}),
      triggerReason,
      recentTranscript,
      source: 'system1',
      latencyMs,
    };
  } catch {
    return fallback();
  }
}
