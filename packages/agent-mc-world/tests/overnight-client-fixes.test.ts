import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Bot } from 'mineflayer';
import { installServerChatPolicy, commandPacingWaitMs } from '../core/server-profiles.ts';
import { playerCommandTool } from '../core/player-command.ts';
import { preflightMethodCode } from '../core/method-preflight.ts';
import { GameMemoryBook } from '../core/game-memory.ts';
import { SimpleVoiceChatLane } from '../core/simple-voice-chat-lane.ts';
import { MinecraftWorld } from '../core/world.ts';
import { MINECRAFT_DEFAULTS } from '../core/config.ts';
import type { ServerQueryDefinition } from '../core/server-query.ts';
import type { ToolCallContext, ToolOutcome } from '../core/support/host-contract.ts';
import type { ChatDeliveryReceipt } from '../src/contracts/chat-delivery.ts';
import { methodHarness } from './method-harness.ts';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
  vi.useRealTimers();
});

describe('overnight client reliability fixes', () => {
  it('serializes concurrent mc_command calls over local command pacing instead of failing with LOCAL_COMMAND_PACING', async () => {
    const sent: Array<{ cmd: string; at: number }> = [];
    const bot = {
      _client: { state: 'play' },
      chat: vi.fn((cmd: string) => { sent.push({ cmd, at: Date.now() }); }),
      tabComplete: vi.fn(),
    };
    const rules = { commands: { mode: 'all' as const, minIntervalMs: 80 } };
    installServerChatPolicy(bot, rules);
    const { handler } = playerCommandTool({
      currentBot: () => bot as unknown as Bot,
      rules: () => rules,
      busy: () => false,
      policyInstalled: true,
    });

    const [r1, r2, r3] = await Promise.all([
      handler({ action: 'run', command: '/mycli arena status' }, {} as never),
      handler({ action: 'run', command: '/mycli guild status' }, {} as never),
      handler({ action: 'run', command: '/mycli waypoint' }, {} as never),
    ]);

    expect(r1).not.toHaveProperty('failed');
    expect(r2).not.toHaveProperty('failed');
    expect(r3).not.toHaveProperty('failed');
    expect(sent.map(s => s.cmd)).toEqual(['/mycli arena status', '/mycli guild status', '/mycli waypoint']);
    expect(sent[1]!.at - sent[0]!.at).toBeGreaterThanOrEqual(75);
    expect(sent[2]!.at - sent[1]!.at).toBeGreaterThanOrEqual(75);
  });

  it('guides callers to mc_query when mc_command is refused because body is busy', async () => {
    const bot = { _client: { state: 'play' }, chat: vi.fn(), tabComplete: vi.fn() };
    const rules = { commands: { mode: 'all' as const, minIntervalMs: 0 } };
    const { handler } = playerCommandTool({
      currentBot: () => bot as unknown as Bot,
      rules: () => rules,
      busy: () => true,
    });
    const res = await handler({ action: 'run', command: '/mycli status' }, {} as never) as ToolOutcome;
    expect(res.failed).toBe(true);
    expect(res.text).toContain('正在忙');
    expect(res.text).toContain('mc_query');
  });

  it('paces mc_query and mc_chat /msg cleanly without send_failed or LOCAL_COMMAND_PACING', async () => {
    class PacedQueryWorld extends MinecraftWorld {
      protected override serverQueryDefinitions(): readonly ServerQueryDefinition[] {
        return [{
          id: 'self',
          description: 'Fixture personal query',
          command: () => '/fixture state',
          matchReply: (text) => text === 'STATE Fixture' ? { ok: true, data: { ok: true } } : null,
        }];
      }
    }
    const r = methodHarness('1.21.1', () => new PacedQueryWorld({ cfg: structuredClone(MINECRAFT_DEFAULTS) }));
    cleanups.push(r.close);
    Object.assign(r.bot, {
      username: 'Fixture',
      players: { FixturePeer: { username: 'FixturePeer', uuid: '8ae995f9-5944-48c9-b720-0ab91bdfff09' } },
      supportFeature: (name: string) => r.bot.registry.supportFeature(name),
    });
    r.bot._client.state = 'play';
    (r.world as any).bridge.connectionState = { ready: true, phase: 'play' };
    (r.world as any).hookedBots.add(r.bot);
    (r.world as any).hookMessageEvents(r.bot);
    const originalChat = r.bot.chat.bind(r.bot);
    r.bot.chat = (msg: string) => {
      originalChat(msg);
      if (msg === '/fixture state') {
        setTimeout(() => r.bot.emit('message', { toString: () => 'STATE Fixture' }, 'system'), 10);
      }
    };
    installServerChatPolicy(r.bot, { commands: { mode: 'all', minIntervalMs: 80 }, privateMessages: true });

    const mcChat = r.world.tools().find(t => t.name === 'mc_chat')!;
    const mcQuery = r.world.tools().find(t => t.name === 'mc_query')!;
    const ctx = { role: 'test', log: r.host.log, callId: 'c1' } as unknown as ToolCallContext;

    const p1 = mcChat.handler({ to: 'FixturePeer', text: 'hello', proactive: true }, ctx) as Promise<ToolOutcome>;
    const chatRes = await p1;
    expect(chatRes.failed, chatRes.text).not.toBe(true);
    expect(commandPacingWaitMs(r.bot)).toBeGreaterThan(0);
    const queryRes = await (mcQuery.handler({ query: 'self' }, ctx) as Promise<ToolOutcome>);
    expect(queryRes.failed, queryRes.text).not.toBe(true);
    expect(queryRes.data).toMatchObject({ phase: 'replied' });
    // Also test reverse order: query immediately followed by /msg whisper!
    const q2 = mcQuery.handler({ query: 'self' }, ctx) as Promise<ToolOutcome>;
    const c2 = mcChat.handler({ to: 'FixturePeer', text: 'second msg', proactive: true }, ctx) as Promise<ToolOutcome>;
    const [q2Res, c2Res] = await Promise.all([q2, c2]);
    expect(q2Res.failed, q2Res.text).not.toBe(true);
    expect(c2Res.failed, c2Res.text).not.toBe(true);
  });

  it('truncates >180-char mc_memory summary gracefully instead of rejecting the note', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mc-mem-summary-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const book = new GameMemoryBook(dir);
    const longSummary = '任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任任🗺' + '详细记录'.repeat(60);
    expect(longSummary.length).toBeGreaterThan(180);
    const ctx = { scope: { realm: 'r', account: 'a', agent: 'c' }, dimension: 'minecraft:overworld' };
    const saved = book.execute({
      action: 'remember',
      kind: 'task',
      summary: longSummary,
      content: 'full detail here',
      source: { kind: 'agent_note', speaker: 'Fixture', reference: 'task:1' },
    }, ctx) as { saved: boolean; entry: { summary: string } };
    expect(saved.saved).toBe(true);
    expect(saved.entry.summary.length).toBeLessThanOrEqual(180);
    expect(saved.entry.summary).toBe('任'.repeat(178) + '…');
  });

  it('preflight rejects bot.on/once/off EventEmitter calls in mc_script while ignoring strings/comments', () => {
    expect(() => preflightMethodCode("bot.on('chat', () => {});", { waitForTicks: true, gameLibrary: true }))
      .toThrow(/EventEmitter.*bot\.on/);
    expect(() => preflightMethodCode("bot.once('spawn', () => {});", { waitForTicks: false, gameLibrary: false }))
      .toThrow(/EventEmitter.*bot\.once/);
    expect(() => preflightMethodCode("const note = 'bot.on is forbidden'; // bot.once('x')\nreturn note;", { waitForTicks: true, gameLibrary: true }))
      .not.toThrow();
  });

  it('degrades quietly in SimpleVoiceChatLane.publicChat when SVC is not ready instead of emitting SVC_NOT_READY', () => {
    const receipts: Array<Record<string, unknown>> = [];
    const lane = new SimpleVoiceChatLane({
      config: () => ({
        enabled: true,
        mode: 'auto',
        officialJar: '',
        javaPath: '',
        compatibilityVersion: 20,
        publicChatArtifactUrl: 'http://127.0.0.1:9999',
      }),
      blob: () => null,
      publicSpeechReceipt: row => receipts.push(row),
    });
    const chat: ChatDeliveryReceipt = {
      protocol: 'agent-mc/chat-delivery/v1',
      id: 'chat-1',
      text: '大家好呀',
      channel: 'public',
      status: 'sent',
      sentAt: new Date().toISOString(),
      recipientRead: 'unknown',
      boundary: 'client-transport',
    };
    const artifactId = lane.publicChat(chat);
    expect(artifactId).toBeUndefined();
    expect(receipts).toEqual([]);
  });
});
