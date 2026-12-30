import type { LLMUsage } from '../contracts/host.ts';

export type SpecialistInput = { type: 'input_text'; text: string }
  | { type: 'input_image'; image_url: string; detail: 'auto' };
export interface SpecialistRoute { model: string; reasoningEffort?: string }
interface Request extends SpecialistRoute {
  instruction: string;
  content: SpecialistInput[];
  timeoutMs: number;
  maxOutputTokens: number;
  json?: boolean;
  /** Reject an unexpected upstream route; usage still belongs to the observed model. */
  verifyModel?: boolean;
  label: string;
  onUsage?(usage: LLMUsage, observedModel?: string): void;
}

export function validateSpecialistRoute({ model, reasoningEffort }: SpecialistRoute) {
  if (!/^[a-zA-Z0-9_./:@-]{1,128}$/.test(model)) throw new Error('Specify a valid Minecraft specialist model.');
  if (reasoningEffort && !/^[a-z0-9_-]{1,24}$/.test(reasoningEffort)) throw new Error('Specify a valid reasoning effort.');
}

const usageNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

function measuredUsage(raw: {
  input_tokens?: unknown; output_tokens?: unknown;
  input_tokens_details?: { cached_tokens?: unknown }; output_tokens_details?: { reasoning_tokens?: unknown };
}): LLMUsage | undefined {
  const promptTokens = usageNumber(raw.input_tokens), completionTokens = usageNumber(raw.output_tokens);
  const cacheHitTokens = usageNumber(raw.input_tokens_details?.cached_tokens);
  const reasoningTokens = usageNumber(raw.output_tokens_details?.reasoning_tokens);
  if (promptTokens === undefined || completionTokens === undefined || cacheHitTokens === undefined || cacheHitTokens > promptTokens) return;
  return { promptTokens, completionTokens, cacheHitTokens, cacheMissTokens: promptTokens - cacheHitTokens,
    ...(reasoningTokens === undefined ? {} : { reasoningTokens }) };
}

export class SpecialistHttpError extends Error {
  readonly status: number;
  constructor(status: number, label: string) {
    super(label+'请求失败，HTTP '+status+'。');
    this.status=status;
  }
}

export function createSpecialistResponses(endpoint: string, apiKey?: string) {
  const url = new URL(endpoint);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('Use a plain HTTP(S) Responses endpoint without embedded credentials.');
  }
  return async (request: Request, signal: AbortSignal): Promise<string> => {
    const { model, reasoningEffort, instruction, content, timeoutMs, maxOutputTokens, json, label, onUsage } = request;
    const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
    requestSignal.throwIfAborted();
    const response = await fetch(url, {
      method: 'POST', signal: requestSignal, redirect: 'error',
      headers: { 'content-type': 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
      body: JSON.stringify({ model, store: false, stream: false, max_output_tokens: maxOutputTokens,
        ...(reasoningEffort ? { reasoning: { effort: reasoningEffort } } : {}),
        ...(json ? { text: { format: { type: 'json_object' } } } : {}),
        input: [{ role: 'system', content: instruction }, { role: 'user', content }] }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new SpecialistHttpError(response.status,label);
    }
    const result = await response.json() as {
      model?: string; status?: string; incomplete_details?: { reason?: string };
      output?: Array<{ type: string; role?: string; content?: Array<{ type: string; text?: string }> }>;
      usage?: Parameters<typeof measuredUsage>[0];
    };
    requestSignal.throwIfAborted();
    const usage = result?.usage && measuredUsage(result.usage);
    if (usage) {
      if (request.verifyModel && result?.model && /^[a-zA-Z0-9_./:@-]{1,128}$/.test(result.model)) onUsage?.(usage, result.model);
      else onUsage?.(usage);
    }
    if (request.verifyModel && result?.model !== model) throw Error('Unexpected specialist model');
    if (result?.status !== 'completed' || !Array.isArray(result.output)) {
      const reason = result?.incomplete_details?.reason;
      throw new Error(`${label}未完成。` + (reason === 'max_output_tokens' ? '已达到输出 token 上限。'
        : reason === 'content_filter' ? '服务进行了内容过滤。' : ''));
    }
    const text = result.output.filter(item => item?.type === 'message' && item.role === 'assistant' && Array.isArray(item.content))
      .flatMap(item => item.content ?? []).filter(part => part?.type === 'output_text' && typeof part.text === 'string')
      .map(part => part.text).join('\n').trim();
    if (!text) throw new Error(`${label}没有可用的文字结果。`);
    return text;
  };
}
