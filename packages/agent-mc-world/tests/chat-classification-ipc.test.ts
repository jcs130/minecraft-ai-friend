import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { MinecraftAgentClient, MINECRAFT_CLIENT_DEFAULTS, nullLogger } from '../src/client/index.ts';
import { MinecraftClientWorld } from '../src/client/world.ts';

it.each([true, false])('routes chat through the real child with host decisions=%s', async enabled => {
  const dataDir = mkdtempSync(join(tmpdir(), 'mc-chat-ipc-'));
  const cfg = { ...structuredClone(MINECRAFT_CLIENT_DEFAULTS), host: 'offline.invalid', username: 'Fixture' };
  const world = new MinecraftClientWorld({ cfg, dataDir,
    extension: { module: new URL('./fixtures/chat-classification-engine.mjs', import.meta.url).href, tools: [] } });
  const requests: string[] = [];
  const aborted: string[] = [];
  const client = new MinecraftAgentClient({ cfg, dataDir, log: nullLogger(), decisions: enabled ? {
    async request(input, opts) {
      const text = (input.state as { incoming: { text: string } }).incoming.text;
      requests.push(text);
      expect(input.questions.chat_route).toBeDefined();
      expect(opts?.timeoutMs).toBe(800);
      if (/timeout|switch/.test(text)) {
        opts?.signal?.addEventListener('abort', () => aborted.push(text));
        return new Promise<never>(() => {});
      }
      return { answers: { chat_route: 'reply_public' }, model: 'private-host-only' };
    },
  } : undefined }, world);
  try {
    await client.connect();
    const read = async () => (await client.events({ includeArchived: true })).events.filter(e => e.type === 'minecraft.chat');
    await expect.poll(async () => (await read()).length).toBe(enabled ? 3 : 1);
    const events = await read();
    expect(JSON.stringify(events)).not.toContain('private-host-only');
    expect(requests).toEqual(enabled ? ['@Fixture hello', '@Fixture timeout', '@Fixture switch', '@Fixture again'] : []);
    expect(aborted).toEqual(enabled ? ['@Fixture timeout', '@Fixture switch'] : []);
    expect(events.map(e => (e.meta?.chatClassifier as { source?: string } | undefined)?.source))
      .toEqual(enabled ? ['system1', 'fallback', 'system1'] : [undefined]);
  } finally {
    await client.disconnect();
    rmSync(dataDir, { recursive: true, force: true });
  }
}, 25_000);
