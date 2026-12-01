import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMinecraftSceneModel } from '../src/client/scene-model.ts';

afterEach(() => vi.restoreAllMocks());

const routes = { url: 'http://127.0.0.1:9123/v1/responses',
  view: { model: 'view-fixture', reasoningEffort: 'low' }, battle: { model: 'battle-fixture', reasoningEffort: 'medium' } };
const signal = () => new AbortController().signal;

describe('stateless specialist Responses port', () => {
  it('routes an actual image and a separate battle observation and reports measured usage only', async () => {
    const usage = { input_tokens: 15, output_tokens: 6, input_tokens_details: { cached_tokens: 3 },
      output_tokens_details: { reasoning_tokens: 2 } };
    const fetchReply = (includeUsage: boolean) => Response.json({ status: 'completed',
      output: [{ type: 'reasoning', content: [{ type: 'output_text', text: 'unpublished' }] },
        { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'result' }] }],
      ...(includeUsage ? { usage } : {}),
    });
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(fetchReply(true)).mockResolvedValueOnce(fetchReply(false));
    const onUsage = vi.fn();
    const ask = createMinecraftSceneModel({ ...routes, onUsage });
    const png = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 1);
    expect(await ask({ kind: 'view', png, focus: '入口' }, signal())).toBe('result');
    expect(await ask({ kind: 'battle', facts: 'Actual visible enemy: skeleton' }, signal())).toBe('result');
    const [view, battle] = fetch.mock.calls.map(([, init]) => JSON.parse(init?.body as string));
    expect(view).toMatchObject({ model: 'view-fixture', store: false, stream: false, reasoning: { effort: 'low' } });
    expect(view.input[1].content[1].image_url).toBe(`data:image/png;base64,${Buffer.from(png).toString('base64')}`);
    expect(battle).toMatchObject({ model: 'battle-fixture', reasoning: { effort: 'medium' } });
    expect(battle.input[1].content).toHaveLength(1);
    expect(battle.input[1].content[0].text).toContain('Actual visible enemy: skeleton');
    expect(onUsage).toHaveBeenCalledTimes(1);
    expect(onUsage).toHaveBeenCalledWith({ promptTokens: 15, completionTokens: 6, cacheHitTokens: 3,
      cacheMissTokens: 12, reasoningTokens: 2 }, { model: 'view-fixture', kind: 'view' });
  });

  it('rejects malformed images and exposes a truncated response as incomplete', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ status: 'incomplete',
      incomplete_details: { reason: 'max_output_tokens' }, output: [] }));
    const ask = createMinecraftSceneModel(routes);
    await expect(ask({ kind: 'view', png: Uint8Array.of(1, 2, 3) }, signal())).rejects.toThrow('PNG');
    expect(fetch).not.toHaveBeenCalled();
    await expect(ask({ kind: 'battle', facts: 'a report' }, signal())).rejects.toThrow('token');
  });
});
