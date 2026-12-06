import { afterEach, expect, it, vi } from 'vitest';
import { createMinecraftChatModel } from '../src/client/game-chat-model.ts';

afterEach(() => vi.restoreAllMocks());

it('requests a stateless JSON game-chat draft and separates instructions from observed chat', async () => {
  const answer = '{"kind":"reply","text":"早呀"}';
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ status: 'completed', output: [
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: answer }] },
  ] }));
  const draft = createMinecraftChatModel({ url: 'http://127.0.0.1:9123/v1/responses', model: 'chat-fixture', reasoningEffort: 'low' });
  const ctl = new AbortController();
  expect(await draft({ instruction: 'Reply only if addressed.', payload: '{"speaker":"TestPlayer","text":"早"}' }, ctl.signal)).toBe(answer);
  expect(JSON.parse(fetch.mock.calls[0][1]?.body as string)).toEqual({
    model: 'chat-fixture', store: false, stream: false, max_output_tokens: 480, reasoning: { effort: 'low' },
    text: { format: { type: 'json_object' } }, input: [
      { role: 'system', content: 'Reply only if addressed.' },
      { role: 'user', content: [{ type: 'input_text', text: '{"speaker":"TestPlayer","text":"早"}' }] },
    ],
  });
  await expect(draft({ instruction: 'Help', payload: 'x'.repeat(6001) }, ctl.signal)).rejects.toThrow('短对话预算');
  await expect(draft({ instruction: 'x'.repeat(4001), payload: '{}' }, ctl.signal)).rejects.toThrow('短对话预算');
  ctl.abort();
  await expect(draft({ instruction: 'Help', payload: 'Hello' }, ctl.signal)).rejects.toThrow('aborted');
  expect(fetch).toHaveBeenCalledTimes(1);
});
