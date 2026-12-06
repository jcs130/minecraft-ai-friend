import type { LLMUsage, MinecraftChatDraftInput } from '../contracts/host.ts';
import { createSpecialistResponses, validateSpecialistRoute, type SpecialistRoute } from './specialist-responses.ts';

export interface MinecraftChatModelOptions extends SpecialistRoute {
  /** Full OpenAI Responses endpoint, including /responses. */
  url: string;
  apiKey?: string;
  onUsage?(usage: LLMUsage): void;
}

/** Draft an answer for one bounded batch without importing the main model's session or tools. */
export function createMinecraftChatModel(options: MinecraftChatModelOptions) {
  const ask = createSpecialistResponses(options.url, options.apiKey);
  validateSpecialistRoute(options);
  return async ({ instruction, payload }: MinecraftChatDraftInput, signal: AbortSignal): Promise<string> => {
    if (!instruction.trim() || instruction.length > 4000 || !payload.trim() || payload.length > 6000) {
      throw new Error('游戏交流请求超出短对话预算。');
    }
    const text = await ask({ model: options.model, reasoningEffort: options.reasoningEffort, instruction,
      content: [{ type: 'input_text', text: payload }], json: true, label: 'Minecraft 游戏交流',
      timeoutMs: 9000, maxOutputTokens: 480, onUsage: options.onUsage,
    }, signal);
    if (text.length > 1400) throw new Error('游戏交流结果超出短对话预算。');
    return text;
  };
}
