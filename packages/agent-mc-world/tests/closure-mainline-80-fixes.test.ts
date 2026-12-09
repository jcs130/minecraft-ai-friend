import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { methodHarness } from './method-harness.ts';
import { MinecraftWorld } from '../core/world.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { MINECRAFT_DEFAULTS } from '../core/config.ts';
import { releaseStalledSvcSpeechFloor, withSvcSpeechFloor } from '../core/svc-speech-floor.ts';

const rigs: ReturnType<typeof methodHarness>[] = [];
const servers: http.Server[] = [];

afterEach(async () => {
  for (const r of rigs.splice(0)) r.close();
  for (const s of servers.splice(0)) {
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
});

describe('closure-mainline-80 chat sync, presence-ping dedup & speech-floor stall recovery', () => {
  it('includes incoming player text in minecraft.chat.reply when fast-chat auto-replies', () => {
    const r = methodHarness('1.21.1', () => new MinecraftWorld({
      cfg: structuredClone(MINECRAFT_DEFAULTS),
    }));
    rigs.push(r);
    const world = r.world as any;
    world.bridge.connectionState = { ready: true, phase: 'ready', protocolState: 'play' };
    installWorldIdentity(r.bot as never);
    r.bot._client.emit('login', { worldName: 'minecraft:world_new' });
    Object.assign(r.bot, {
      username: 'ag_cormy',
      players: {
        ag_cormy: { username: 'ag_cormy', uuid: 'self-uuid' },
        KangQiang: { username: 'KangQiang', uuid: 'player-uuid' },
      },
    });
    const scene = world.gameChatScene();
    expect(scene).toBeTruthy();
    const before = r.host.events.length;
    world.settleGameChat({
      id: 'batch-1',
      scope: scene.scope,
      channel: 'public',
      messages: [{
        id: 'msg-1',
        speaker: 'KangQiang',
        speakerUuid: 'player-uuid',
        text: '我在线',
        observedAt: Date.now(),
        opensConversation: true,
        replyEligibility: 'eligible',
      }],
    }, 'sent', '是是是，主人在线~');

    const replyEvents = r.host.events.slice(before).filter((e: any) => e.type === 'minecraft.chat.reply');
    const delivered = replyEvents.find((e: any) => e.text.includes('MC 对话同步'));
    expect(delivered).toBeTruthy();
    expect(delivered.text).toContain('KangQiang说「我在线」');
    expect(delivered.text).toContain('我已回复：是是是，主人在线~');
  });

  it('dedups repeated presence pings without failing, blocks asking online right after player spoke, and enforces 60s unsolicited spacing', async () => {
    const r = methodHarness('1.21.1', () => new MinecraftWorld({
      cfg: structuredClone(MINECRAFT_DEFAULTS),
    }));
    rigs.push(r);
    const world = r.world as any;
    world.bridge.connectionState = { ready: true, phase: 'ready', protocolState: 'play' };
    installWorldIdentity(r.bot as never);
    r.bot._client.emit('login', { worldName: 'minecraft:world_new' });
    Object.assign(r.bot, {
      username: 'ag_cormy',
      players: {
        ag_cormy: { username: 'ag_cormy', uuid: 'self-uuid' },
        KangQiang: {
          username: 'KangQiang',
          uuid: 'player-uuid',
          entity: { isValid: true, position: r.bot.entity.position.offset(3, 0, 0) },
        },
      },
    });
    world.hookMessageEvents(r.bot);
    const mcChat = world.tools().find((t: any) => t.name === 'mc_chat')!;
    const mcPolicy = world.tools().find((t: any) => t.name === 'mc_policy')!;
    const ctx = { role: 'test', log: r.host.log, callId: 'c1' };
    await mcPolicy.handler({ chatListen: 'mentioned' }, ctx);

    // 1. First presence ping sends normally
    const first = await mcChat.handler({ text: '扛枪！我这就垫圆石柱子上去拆空中平台，你在线不？' }, ctx);
    expect(first.failed).not.toBe(true);

    // 2. Reworded second presence ping 15s later is cleanly skipped as dedup (not a retryable error!)
    Reflect.set(world, 'lastOutboundMcChatAt', Date.now() - 15_000);
    const second = await mcChat.handler({ text: '扛枪！螺旋楼梯挖到一半了，你在线不？' }, ctx);
    expect(second.failed).not.toBe(true);
    expect(second.text).toContain('近期已经问过对方在不在/在线了');

    // 3. Non-ping unsolicited message 20s later is blocked by 60s companion spacing (no short ticking second countdown)
    Reflect.set(world, 'lastOutboundMcChatAt', Date.now() - 20_000);
    const third = await mcChat.handler({ text: '城堡北面的火把也插好啦' }, ctx);
    expect(third.failed).toBe(true);
    expect(third.text).toContain('公屏主动发言冷却中');
    expect(third.text).not.toMatch(/还需 \d+ 秒/);

    // 4. Even after player speaks on public chat, asking "你在线不？" right away is skipped cleanly!
    r.bot.emit('chat', 'KangQiang', '@ag_cormy 我在线', '', { toString: () => '<KangQiang> @ag_cormy 我在线' });
    Reflect.set(world, 'lastOutboundMcChatAt', Date.now() - 10_000);
    const fourth = await mcChat.handler({ text: '扛枪！你在线不？' }, ctx);
    expect(fourth.failed).not.toBe(true);
    expect(fourth.text).toContain('确认在线了');

    // 5. Normal substantive reply to the player IS immediately allowed!
    const fifth = await mcChat.handler({ text: '好嘞，那我这就开工整平院子！' }, ctx);
    expect(fifth.failed).not.toBe(true);
  });

  it('auto-releases a stalled same-agent speech-floor lease without touching other agents or healthy leases', async () => {
    let active: { agent: string; id: string; stalled: boolean } | null = {
      agent: 'cormy',
      id: 'svc-dead-pre-restart',
      stalled: true,
    };
    const releasedCalls: Array<{ agent?: string; minStalledMs?: number }> = [];

    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        res.setHeader('content-type', 'application/json');
        if (req.method === 'GET' && req.url === '/v1/status') {
          res.end(JSON.stringify({
            active: active ? { agent: active.agent, id: active.id } : null,
            stalled: Boolean(active?.stalled),
          }));
          return;
        }
        const parsed = body ? JSON.parse(body) : {};
        if (req.method === 'POST' && req.url === '/v1/release-stalled') {
          releasedCalls.push(parsed);
          if (active && active.stalled && (!parsed.agent || active.agent === parsed.agent)) {
            const old = active;
            active = null;
            res.end(JSON.stringify({ ok: true, released: true, agent: old.agent, id: old.id }));
          } else {
            res.end(JSON.stringify({ ok: true, released: false }));
          }
          return;
        }
        if (req.method === 'POST' && req.url === '/v1/acquire') {
          if (!active) {
            active = { agent: parsed.agent, id: parsed.id, stalled: false };
            res.end(JSON.stringify({ id: parsed.id, state: 'granted', position: 0 }));
          } else if (active.id === parsed.id) {
            res.end(JSON.stringify({ id: parsed.id, state: 'granted', position: 0 }));
          } else {
            res.end(JSON.stringify({ id: parsed.id, state: 'queued', position: 1 }));
          }
          return;
        }
        if (req.method === 'POST' && req.url === '/v1/release') {
          if (active?.id === parsed.id) active = null;
          res.end(JSON.stringify({ ok: true }));
          return;
        }
        res.statusCode = 404;
        res.end('{}');
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const baseUrl = `http://127.0.0.1:${port}/`;

    // Different agent must NOT release cormy's stalled lease
    expect(await releaseStalledSvcSpeechFloor({ url: baseUrl, agent: 'other-bot' })).toBe(false);
    expect(active?.id).toBe('svc-dead-pre-restart');

    // Same agent releases stalled lease immediately
    expect(await releaseStalledSvcSpeechFloor({ url: baseUrl, agent: 'cormy' })).toBe(true);
    expect(active).toBeNull();
    expect(releasedCalls).toHaveLength(1);

    // Healthy active lease of same agent is NOT evicted
    active = { agent: 'cormy', id: 'live-speech-1', stalled: false };
    expect(await releaseStalledSvcSpeechFloor({ url: baseUrl, agent: 'cormy' })).toBe(false);
    expect(active?.id).toBe('live-speech-1');

    // withSvcSpeechFloor auto-heals a stalled lease while waiting in queue and completes transmit
    active = { agent: 'cormy', id: 'svc-dead-2', stalled: true };
    const result = await withSvcSpeechFloor({
      config: { url: baseUrl, agent: 'cormy' },
      requestId: 'req-1',
      signal: new AbortController().signal,
      check: () => {},
      transmit: async () => 'ok-played',
      drain: async () => {},
      publish: () => {},
    });
    expect(result).toBe('ok-played');
    expect(active).toBeNull();
  });
});
