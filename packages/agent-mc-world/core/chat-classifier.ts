import type { DecisionPort } from './support/host-contract.ts';

export type IncomingChatRoute = 'ignore' | 'reply_public' | 'action_request';

export interface IncomingChatClassification {
  route: IncomingChatRoute;
  confidence: number;
  probability: number;
  source: 'system1' | 'fallback';
  latencyMs?: number;
}

export interface ChatClassifierInput {
  selfNames: readonly string[];
  recentPublicChat: readonly string[];
  speaker: string;
  text: string;
  distanceBlocks: number | null;
  heuristicAddress: 'self' | 'other' | 'none';
}

const VALID_ROUTES = new Set<IncomingChatRoute>(['ignore', 'reply_public', 'action_request']);

/**
 * Fast (~100-200ms) System-1 chat intent classifier backed by DecisionPort (e.g. StartLux-Decision-v1.1-2B-Instant).
 * Distinguishes direct speech/action requests from 3rd-person gossip ("可米魔了") and ambient player chatter.
 * Falls back cleanly to the deterministic address heuristic when DecisionPort is absent or times out.
 */
export async function classifyPublicChat(
  decisions: DecisionPort | undefined,
  input: ChatClassifierInput,
  options: { timeoutMs?: number; minProbability?: number } = {},
): Promise<IncomingChatClassification> {
  const fallback = (): IncomingChatClassification => ({
    route: input.heuristicAddress === 'self' ? 'reply_public' : 'ignore',
    confidence: 0,
    probability: input.heuristicAddress === 'self' ? 1 : 0,
    source: 'fallback',
  });

  if (!decisions) return fallback();
  const minProb = options.minProbability ?? 0.65;
  const timeoutMs = options.timeoutMs ?? 700;
  const started = performance.now();
  try {
    const res = await decisions.request({
      state: {
        selfNames: [...new Set(input.selfNames.filter(Boolean))].slice(0, 6),
        recentPublicChat: input.recentPublicChat.slice(-5),
        incoming: {
          channel: 'public',
          speaker: input.speaker,
          text: input.text.slice(0, 200),
          distanceBlocks: input.distanceBlocks,
        },
      },
      questions: {
        chat_route: {
          type: 'choice',
          instructions:
            '判断这条 Minecraft 公屏消息是否需要角色回应。别人互相聊天、无点名感叹、或第三人称议论角色（如“可米魔了”）选 ignore；'
            + '明确对着角色打招呼、提问或搭话选 reply_public；明确让角色执行游戏动作（如开船、过来、帮忙）选 action_request。',
          criteria: {
            ignore: '别人在互相聊天、泛泛自言自语、或第三人称议论角色，不需要回复。',
            reply_public: '明确对着角色打招呼、提问或搭话，需要简短公屏回应。',
            action_request: '明确请求或催促角色执行游戏内具体动作（如开船、过来、帮忙、交易）。',
          },
        },
      },
    }, { timeoutMs });

    const raw = res.answers?.chat_route as {
      choice?: unknown;
      confidence?: unknown;
      probabilities?: Record<string, unknown>;
    } | string | undefined;
    const choice = (typeof raw === 'string' ? raw : raw?.choice) as IncomingChatRoute | undefined;
    if (!choice || !VALID_ROUTES.has(choice)) return fallback();
    const probRaw = typeof raw === 'object' && raw?.probabilities ? raw.probabilities[choice] : undefined;
    const confRaw = typeof raw === 'object' ? raw?.confidence : undefined;
    const probability = typeof probRaw === 'number' && Number.isFinite(probRaw) ? probRaw : 1;
    const confidence = typeof confRaw === 'number' && Number.isFinite(confRaw) ? confRaw : probability;
    const latencyMs = Math.round(performance.now() - started);

    // Require high certainty before disturbing System 2 with public chat.
    if (choice !== 'ignore' && probability < minProb) {
      return { route: 'ignore', confidence, probability, source: 'system1', latencyMs };
    }
    return { route: choice, confidence, probability, source: 'system1', latencyMs };
  } catch {
    return fallback();
  }
}
