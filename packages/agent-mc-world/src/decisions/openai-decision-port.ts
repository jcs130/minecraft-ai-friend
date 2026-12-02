/** Standard OpenAI-compatible fast-model adapter implementing the canonical System 1 DecisionPort contract. */
import { randomUUID } from 'node:crypto';
import type { DecisionPort, DecisionRequest, DecisionResponse } from '../contracts/decision.ts';
import { parseTypedChoice } from '../../core/support/typed-decision.ts';
import { createHttpDecisionPort, type HttpDecisionObservation, type HttpDecisionSettings } from './http-port.ts';

export type DecisionProtocol = 'native' | 'openai-chat' | 'openai-responses';

export interface OpenAiDecisionSettings {
  endpoint: string;
  model: string;
  protocol: 'openai-chat' | 'openai-responses';
  apiKeyEnv?: string;
  timeoutMs?: number;
  reasoningEffort?: string;
}

export interface UnifiedDecisionSettings extends HttpDecisionSettings {
  protocol?: DecisionProtocol;
  reasoningEffort?: string;
}

function extractResponseText(payload: Record<string, unknown>, protocol: 'openai-chat' | 'openai-responses'): string {
  if (protocol === 'openai-chat') {
    const choices = Array.isArray(payload.choices) ? payload.choices : [];
    const content = (choices[0] as { message?: { content?: unknown } } | undefined)?.message?.content;
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      return content.map(part => (typeof part === 'object' && part && typeof (part as { text?: unknown }).text === 'string'
        ? (part as { text: string }).text : '')).join('');
    }
    throw new Error('Invalid OpenAI chat decision response');
  }
  if (typeof payload.output_text === 'string' && payload.output_text.trim()) return payload.output_text;
  const output = Array.isArray(payload.output) ? payload.output : [];
  for (const item of output) {
    const content = (item as { content?: unknown } | undefined)?.content;
    if (!Array.isArray(content)) continue;
    const text = content.map(c => (c as { text?: unknown } | undefined)?.text).find(t => typeof t === 'string');
    if (typeof text === 'string' && text.trim()) return text;
  }
  throw new Error('Invalid OpenAI responses decision payload');
}

function parseJsonObject(raw: string): Record<string, unknown> {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  const candidate = fenced ? fenced[1]! : trimmed;
  const parsed = JSON.parse(candidate) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Expected JSON decision object');
  return parsed as Record<string, unknown>;
}

/** Accept native TypedChoice payloads or compact `{ choice, confidence }` from standard OpenAI models, strictly enforcing closed-set keys. */
function normalizeOpenAiChoice<Key extends string>(value: unknown, keys: readonly Key[]) {
  const exact = parseTypedChoice(value, keys);
  if (exact) return exact;
  if (!value || typeof value !== 'object' || Array.isArray(value) || keys.length === 0) return null;
  const obj = value as Record<string, unknown>;
  if (typeof obj.choice !== 'string' || !keys.includes(obj.choice as Key)) return null;
  if (typeof obj.confidence !== 'number' || !Number.isFinite(obj.confidence) || obj.confidence < 0 || obj.confidence > 1) {
    return null;
  }
  const choice = obj.choice as Key;
  const confidence = obj.confidence;
  const n = keys.length;
  const choiceProb = n === 1 ? 1 : (confidence >= 1 / n ? confidence : (1 / n) + confidence * (1 - 1 / n));
  const otherProb = n > 1 ? (1 - choiceProb) / (n - 1) : 0;
  const probabilities = Object.fromEntries(keys.map(k => [k, k === choice ? choiceProb : otherProb])) as Record<Key, number>;
  return parseTypedChoice({ type: 'choice', choice, confidence, probabilities }, keys);
}

function buildDecisionPrompt(input: DecisionRequest): { system: string; user: string } {
  const compactQuestions = Object.fromEntries(
    Object.entries(input.questions).map(([key, q]) => [key, { instructions: q.instructions, options: q.criteria }]),
  );
  return {
    system: [
      'You are Minecraft System 1 fast selector.',
      'Return ONLY a compact JSON object matching {"answers":{"<questionKey>":{"choice":"<exactOptionKey>","confidence":0.0..1.0}}}.',
      'Only select option keys explicitly declared in options. Never invent new keys or prose.',
    ].join(' '),
    user: JSON.stringify({ state: input.state, questions: compactQuestions }),
  };
}

/** OpenAI Chat / Responses adapter enforcing bounded I/O and closed-set option validation. */
export function createOpenAiDecisionPort(
  settings: () => OpenAiDecisionSettings,
  options: {
    secret?: (name: string) => string;
    fetch?: typeof fetch;
    signal?: AbortSignal;
    observe?: (value: HttpDecisionObservation) => void;
  } = {},
): DecisionPort {
  const observe = (value: HttpDecisionObservation) => {
    try { options.observe?.(value); } catch { /* Observation cannot alter execution. */ }
  };

  return {
    async request(input, request = {}): Promise<DecisionResponse> {
      const cfg = { ...settings() };
      const version = JSON.stringify(cfg);
      const url = new URL(cfg.endpoint);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) {
        throw new Error('Invalid explicit decision endpoint');
      }
      if (!cfg.model?.trim()) throw new Error('OpenAI decision adapter requires a model name');
      if (request.provider) throw new Error('Named host providers are not part of this explicit decision port');
      if (cfg.apiKeyEnv && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(cfg.apiKeyEnv)) {
        throw new Error('Invalid credential reference');
      }
      const secret = cfg.apiKeyEnv ? options.secret?.(cfg.apiKeyEnv) : undefined;
      if (cfg.apiKeyEnv && !secret) throw new Error('Decision credential unavailable');

      const timeoutMs = Math.min(request.timeoutMs ?? 60000, cfg.timeoutMs ?? 1500);
      if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000) throw new Error('Invalid decision timeout');

      const controller = new AbortController();
      const deadline = new DOMException('Decision deadline', 'TimeoutError');
      const timer = setTimeout(() => controller.abort(deadline), timeoutMs);
      const signal = AbortSignal.any([
        controller.signal,
        ...(request.signal ? [request.signal] : []),
        ...(options.signal ? [options.signal] : []),
      ]);
      const id = randomUUID();
      const start = performance.now();
      const context = {
        id,
        timeoutMs,
        model: cfg.model,
        ...(/^[\w.:-]{1,120}$/u.test(request.correlationId ?? '') ? { correlationId: request.correlationId } : {}),
      };
      observe({ ...context, state: 'started', at: new Date().toISOString() });

      const { system, user } = buildDecisionPrompt(input);
      const body = cfg.protocol === 'openai-chat'
        ? {
            model: cfg.model,
            temperature: 0,
            max_tokens: 220,
            response_format: { type: 'json_object' },
            messages: [
              { role: 'system', content: system },
              {
                role: 'user',
                content: input.images?.length
                  ? [{ type: 'text', text: user }, ...input.images.map(image_url => ({ type: 'image_url', image_url: { url: image_url } }))]
                  : user,
              },
            ],
          }
        : {
            model: cfg.model,
            instructions: system,
            input: input.images?.length
              ? [{
                  role: 'user',
                  content: [
                    { type: 'input_text', text: user },
                    ...input.images.map(image_url => ({ type: 'input_image', image_url })),
                  ],
                }]
              : user,
            max_output_tokens: 220,
            ...(cfg.reasoningEffort ? { reasoning: { effort: cfg.reasoningEffort } } : {}),
          };

      let status: number | undefined;
      let failureKind: HttpDecisionObservation['failureKind'] = 'transport';
      try {
        signal.throwIfAborted();
        const response = await (options.fetch ?? fetch)(url, {
          method: 'POST',
          redirect: 'error',
          signal,
          headers: {
            'content-type': 'application/json',
            'x-request-id': id,
            ...(secret ? { authorization: `Bearer ${secret}` } : {}),
          },
          body: JSON.stringify(body),
        });
        status = response.status;
        if (!response.ok) {
          failureKind = 'http-status';
          void response.body?.cancel().catch(() => {});
          throw new Error(`Decision HTTP ${response.status}`);
        }
        const chunks: Uint8Array[] = [];
        let size = 0;
        if (!response.body) {
          failureKind = 'invalid-response';
          throw new Error('Decision response is empty');
        }
        const reader = response.body.getReader();
        let consumed = false;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) { consumed = true; break; }
            size += value.byteLength;
            if (size > 262144) {
              failureKind = 'invalid-response';
              throw new Error('Decision response exceeds its bound');
            }
            chunks.push(value);
          }
        } finally {
          if (!consumed) void reader.cancel().catch(() => {});
          reader.releaseLock();
        }
        signal.throwIfAborted();
        if (JSON.stringify(settings()) !== version) {
          failureKind = 'configuration-changed';
          throw new Error('Decision configuration changed');
        }
        failureKind = 'invalid-response';
        const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
        const rawText = extractResponseText(payload, cfg.protocol);
        const rawJson = parseJsonObject(rawText);
        const rawAnswers = (rawJson.answers && typeof rawJson.answers === 'object' && !Array.isArray(rawJson.answers))
          ? rawJson.answers as Record<string, unknown>
          : rawJson;

        const answers: Record<string, unknown> = {};
        for (const [name, question] of Object.entries(input.questions)) {
          const parsed = normalizeOpenAiChoice(rawAnswers[name], Object.keys(question.criteria));
          if (!parsed) throw new Error(`Invalid decision choice for ${name}`);
          answers[name] = { type: 'choice', choice: parsed.choice, confidence: parsed.confidence, probabilities: parsed.probabilities };
        }
        const rawUsage = (payload.usage ?? {}) as Record<string, unknown>;
        const count = (n: unknown): number | null => Number.isSafeInteger(n) && Number(n) >= 0 ? Number(n) : null;
        const inputTokens = count(rawUsage.input_tokens ?? rawUsage.prompt_tokens);
        const outputTokens = count(rawUsage.output_tokens ?? rawUsage.completion_tokens);
        const cachedTokens = count(
          (rawUsage.input_tokens_details as { cached_tokens?: unknown } | undefined)?.cached_tokens
          ?? (rawUsage.prompt_tokens_details as { cached_tokens?: unknown } | undefined)?.cached_tokens,
        );
        const usage = {
          input_tokens: inputTokens,
          output_tokens: outputTokens,
          cached_input_tokens: cachedTokens !== null && inputTokens !== null && cachedTokens <= inputTokens ? cachedTokens : null,
        };
        const model = typeof payload.model === 'string' && payload.model.length <= 200 ? payload.model : cfg.model;
        const elapsedMs = Math.round(performance.now() - start);
        observe({ ...context, model, state: 'completed', at: new Date().toISOString(), elapsedMs, usage, answers });
        return { answers, model, latency_ms: elapsedMs, usage };
      } catch (error) {
        const elapsedMs = Math.round(performance.now() - start);
        if (options.signal?.aborted) failureKind = 'world-stop';
        else if (request.signal?.aborted) failureKind = 'caller-cancelled';
        else if (controller.signal.aborted && controller.signal.reason === deadline) failureKind = 'timeout';
        observe({
          ...context,
          state: 'failed',
          at: new Date().toISOString(),
          elapsedMs,
          failureKind,
          ...(status === undefined ? {} : { status }),
          error: error instanceof Error ? error.message : String(error),
        });
        throw error;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/** Unified DecisionPort factory supporting both the native probability endpoint and standard OpenAI fast models. */
export function createDecisionPort(
  settings: () => UnifiedDecisionSettings,
  options: {
    secret?: (name: string) => string;
    fetch?: typeof fetch;
    signal?: AbortSignal;
    observe?: (value: HttpDecisionObservation) => void;
  } = {},
): DecisionPort {
  const initial = settings();
  if (initial.protocol === 'openai-chat' || initial.protocol === 'openai-responses') {
    return createOpenAiDecisionPort(() => {
      const s = settings();
      if (s.protocol !== 'openai-chat' && s.protocol !== 'openai-responses') {
        throw new Error('Decision protocol configuration changed');
      }
      if (!s.model?.trim()) throw new Error('OpenAI decision protocol requires a model name');
      return {
        endpoint: s.endpoint,
        model: s.model,
        protocol: s.protocol,
        apiKeyEnv: s.apiKeyEnv,
        timeoutMs: s.timeoutMs,
        reasoningEffort: s.reasoningEffort,
      };
    }, options);
  }
  return createHttpDecisionPort(settings, options);
}
