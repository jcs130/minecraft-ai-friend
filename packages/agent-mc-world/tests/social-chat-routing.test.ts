import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { MINECRAFT_DEFAULTS } from '../core/config.ts';
import { GameChatLane } from '../core/game-chat-lane.ts';
import { GameMemoryBook } from '../core/game-memory.ts';
import { PlayerMemoryRecall, migrateVerifiedPlayerTags, requestsSharedHistory } from '../core/game-memory-player.ts';
import { SocialRosterBook } from '../core/social-roster.ts';
import { MinecraftWorld } from '../core/world.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { methodHarness } from './method-harness.ts';

const UUID_ALPHA = '11111111-1111-4111-8111-111111111111';
const UUID_BETA = '22222222-2222-4222-8222-222222222222';
const UUID_STARFISH = '33333333-3333-4333-8333-333333333333';
const UUID_LITTLESTARFISH = '44444444-4444-4444-8444-444444444444';

function flushMicrotasks(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 25));
}

describe('social chat routing, bystander guards, multi-speaker isolation & on-demand memory', () => {
  it('blocks bystander/other replies in both GameChatLane and mc_chat while preserving proactive greetings and explicit self invites', async () => {
    const r = methodHarness('1.21.1', () => new MinecraftWorld({ cfg: structuredClone(MINECRAFT_DEFAULTS) }));
    try {
      const world = r.world as any;
      world.bridge.connectionState = { ready: true, phase: 'ready', protocolState: 'play' };
      const decisionsRequest = vi.fn().mockResolvedValue({
        answers: {
          chat_route: { choice: 'ignore', confidence: 0.92, probabilities: { ignore: 0.92, reply_public: 0.05, action_request: 0.03 } },
          replying_to_other_player: { choice: 'yes', confidence: 0.95, probabilities: { yes: 0.95, no: 0.05 } },
        },
      });
      const draftChat = vi.fn().mockResolvedValue(JSON.stringify({ kind: 'reply', text: '不应该发出这句' }));
      Object.assign(r.host, { decisions: { request: decisionsRequest }, draftMinecraftChat: draftChat });
      const sentLines: string[] = [];
      Object.assign(r.bot, {
        username: 'BotTester',
        entities: {},
        players: {
          BotTester: { username: 'BotTester', uuid: '00000000-0000-4000-8000-000000000001' },
          PlayerAlpha: { username: 'PlayerAlpha', uuid: UUID_ALPHA, displayName: { toString: () => 'Alpha' } },
          PlayerBeta: { username: 'PlayerBeta', uuid: UUID_BETA, displayName: { toString: () => 'Beta' } },
        },
        chat: (line: string) => sentLines.push(line),
      });
      world.hookMessageEvents(r.bot);
      world.startGameChat(draftChat);

      const mcPolicy = world.tools().find((t: any) => t.name === 'mc_policy')!;
      const mcChat = world.tools().find((t: any) => t.name === 'mc_chat')!;
      await mcPolicy.handler({ chatListen: 'mentioned' }, { role: 'test', log: r.host.log });

      // 1) Third-party player chat between PlayerAlpha and PlayerBeta -> bystander.
      r.bot.emit('chat', 'PlayerAlpha', 'PlayerBeta 你在哪呀', '', { toString: () => '<PlayerAlpha> PlayerBeta 你在哪呀' });
      await flushMicrotasks();

      const bystanderEvent = r.host.events.find(e => e.type === 'minecraft.chat' && e.meta?.uname === 'PlayerAlpha');
      expect(bystanderEvent).toBeDefined();
      const messageId = String(bystanderEvent!.meta!.messageId);
      expect(bystanderEvent!.meta!.replyEligibility).toBe('bystander');
      expect(draftChat).not.toHaveBeenCalled();

      // Main-loop mc_chat targeting bystander messageId MUST be rejected.
      const rejectById = await mcChat.handler(
        { text: '我在这里呀', replyToMessageId: messageId },
        { role: 'test', log: r.host.log, callId: 'c-bystander-id' },
      );
      expect(rejectById.failed).toBe(true);
      expect(rejectById.meta?.chatRoutingRejection?.reason).toBe('bystander_addressed_other');
      expect(sentLines).toHaveLength(0);

      // Main-loop public reply when the active window ONLY contains bystander lines MUST be rejected.
      const rejectWindow = await mcChat.handler(
        { text: '我来找你' },
        { role: 'test', log: r.host.log, callId: 'c-bystander-win' },
      );
      expect(rejectWindow.failed).toBe(true);
      expect(rejectWindow.meta?.chatRoutingRejection?.reason).toBe('bystander_only_context');
      expect(sentLines).toHaveLength(0);

      // A delayed reply must not turn expired overheard speech into permission.
      const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 168_000);
      try {
        const lateCtx = { role: 'test', log: r.host.log, callId: 'late' };
        for (const args of [{ to: 'PlayerAlpha', text: '收到' }, { text: '收好了就行' }]) {
          const late = await mcChat.handler(args, lateCtx);
          expect(late.meta?.chatRoutingRejection?.reason).toBe('bystander_only_context');
        }
        const direct = vi.fn();
        expect(() => world.dispatchServerChat('/msg PlayerAlpha 收到', direct)).toThrow(/公屏/);
        expect(() => world.dispatchServerChat('收好了就行', direct, { taskId: 71 })).toThrow(/公屏/);
        expect(direct).not.toHaveBeenCalled();
        expect(sentLines).toEqual([]);
        expect(world.resolveOutgoingChatArgs({ text: '你好', to: 'PlayerBeta' }).error).toBeUndefined();
        expect(world.resolveOutgoingChatArgs({ text: '新话题', to: 'PlayerAlpha', proactive: true }).error).toBeUndefined();
        world.lastIncomingWhisper = { bot: new WeakRef(r.bot), account: 'PlayerAlpha', uuid: UUID_ALPHA,
          route: world.whisperReplyRoute(r.bot), at: Date.now() };
        expect(world.resolveOutgoingChatArgs({ text: '你好', to: 'PlayerAlpha' }).error).toBeUndefined();
        expect(world.resolveOutgoingChatArgs({ text: '收到', reply: true }).error).toBeUndefined();
        expect(world.resolveOutgoingChatArgs({ text: '收好了就行' }).error).toBeDefined();
      } finally {
        clock.mockRestore();
      }

      // Explicit proactive greeting remains allowed when permitted by cadence.
      const proactive = await mcChat.handler(
        { text: '大家好呀，今天准备一起挖矿吗？', proactive: true },
        { role: 'test', log: r.host.log, callId: 'c-proactive' },
      );
      expect(proactive.failed).not.toBe(true);
      expect(sentLines).toEqual(['大家好呀，今天准备一起挖矿吗？']);

      // Simulate >=4s spacing before PlayerAlpha switches to directly addressing BotTester.
      world.lastOutboundMcChatAt = 0;

      // Explicit switch: PlayerAlpha now invites BotTester directly -> eligible & routes cleanly.
      decisionsRequest.mockResolvedValueOnce({
        answers: {
          chat_route: { choice: 'action_request', confidence: 0.94, probabilities: { ignore: 0.02, reply_public: 0.28, action_request: 0.7 } },
          replying_to_other_player: { choice: 'no', confidence: 0.98, probabilities: { yes: 0.02, no: 0.98 } },
        },
      });
      r.bot.emit('chat', 'PlayerAlpha', '@BotTester 来我小屋看看吗', '', { toString: () => '<PlayerAlpha> @BotTester 来我小屋看看吗' });
      await flushMicrotasks();

      const selfEvent = [...r.host.events].reverse().find(e => e.type === 'minecraft.chat' && e.meta?.uname === 'PlayerAlpha');
      expect(selfEvent?.meta?.replyEligibility).toBe('eligible');
      expect(selfEvent?.meta?.address).toBe('self');
      expect(world.resolveOutgoingChatArgs({ text: '好呀' }).error).toBeUndefined();
      const replyOk = await mcChat.handler(
        { text: '好呀，我马上过去！', replyToMessageId: String(selfEvent!.meta!.messageId) },
        { role: 'test', log: r.host.log, callId: 'c-self-ok' },
      );
      expect(replyOk.failed).not.toBe(true);
      expect(sentLines).toHaveLength(2);
    } finally {
      r.close();
    }
  });

  it('rejects expired or cross-realm replyToMessageId in mc_chat and skips expired fast-chat batches before send', async () => {
    const r = methodHarness('1.21.1', () => new MinecraftWorld({ cfg: structuredClone(MINECRAFT_DEFAULTS) }));
    try {
      const world = r.world as any;
      world.bridge.connectionState = { ready: true, phase: 'ready', protocolState: 'play' };
      const decisionsRequest = vi.fn().mockResolvedValue({
        answers: {
          chat_route: { choice: 'reply_public', confidence: 0.95, probabilities: { ignore: 0.02, reply_public: 0.95, action_request: 0.03 } },
          replying_to_other_player: { choice: 'no', confidence: 0.98, probabilities: { yes: 0.02, no: 0.98 } },
        },
      });
      Object.assign(r.host, { decisions: { request: decisionsRequest } });
      const sentLines: string[] = [];
      Object.assign(r.bot, {
        username: 'BotTester',
        entities: {},
        players: {
          BotTester: { username: 'BotTester', uuid: '00000000-0000-4000-8000-000000000001' },
          StarFish: { username: 'StarFish', uuid: UUID_STARFISH },
        },
        chat: (line: string) => sentLines.push(line),
      });
      world.hookMessageEvents(r.bot);
      const mcChat = world.tools().find((t: any) => t.name === 'mc_chat')!;

      r.bot.emit('chat', 'StarFish', '@BotTester 在吗', '', { toString: () => '<StarFish> @BotTester 在吗' });
      await flushMicrotasks();
      const ev = [...r.host.events].reverse().find(e => e.type === 'minecraft.chat' && e.meta?.uname === 'StarFish');
      const messageId = String(ev!.meta!.messageId);

      // Simulate reconnect generation bump.
      world.connectionGeneration += 1;
      const stale = await mcChat.handler(
        { text: '我在呢', replyToMessageId: messageId },
        { role: 'test', log: r.host.log, callId: 'c-stale-gen' },
      );
      expect(stale.failed).toBe(true);
      expect(stale.meta?.chatRoutingRejection?.reason).toBe('connection_or_realm_mismatch');
      expect(sentLines).toHaveLength(0);

      // Restore generation and expire the routing binding directly.
      world.connectionGeneration -= 1;
      world.incomingChatBindings.get(messageId).expiresAt = Date.now() - 1;
      const expired = await mcChat.handler(
        { text: '我在呢', replyToMessageId: messageId },
        { role: 'test', log: r.host.log, callId: 'c-expired' },
      );
      expect(expired.failed).toBe(true);
      expect(expired.meta?.chatRoutingRejection?.reason).toBe('expired_message');
      expect(sentLines).toHaveLength(0);
    } finally {
      r.close();
    }
  });

  it('isolates simultaneous public speakers under ownerSent, keeps concurrent whispers separate, and hands off nearby multi-speaker ambiguity', async () => {
    vi.useFakeTimers();
    try {
      let now = 1_700_000_000_000;
      const sent: Array<{ scope: string; channel: string; recipient?: string; text: string }> = [];
      const outcomes: Array<{ channel: string; outcome: string; speaker?: string }> = [];
      let resolveA!: (value: string) => void;
      const lane = new GameChatLane({
        now: () => now,
        settleMs: 100,
        shouldHandoff: batch =>
          batch.channel === 'nearby' && new Set(batch.messages.map(m => m.speakerUuid || m.speaker)).size > 1,
        reply: batch => {
          if (batch.messages[0]?.speaker === 'PlayerAlpha') {
            return new Promise<string>(resolve => { resolveA = resolve; });
          }
          return Promise.resolve(JSON.stringify({ kind: 'reply', text: `收到 ${batch.messages[0]?.speaker}` }));
        },
        send: (batch, text) => {
          sent.push({ scope: batch.scope, channel: batch.channel, recipient: batch.recipient?.name, text });
          return true;
        },
        settled: (batch, outcome) => {
          outcomes.push({ channel: batch.channel, outcome, speaker: batch.messages[0]?.speaker });
        },
        current: () => true,
      });

      // Public speaker Alpha opens batch, then ownerSent arrives ONLY for Alpha's speakerUuid while Beta asks in parallel.
      lane.receive({
        id: 'm-a',
        scope: 'public',
        channel: 'public',
        speaker: 'PlayerAlpha',
        speakerUuid: UUID_ALPHA,
        text: '@BotTester 你在吗',
        observedAt: now,
        opensConversation: true,
        address: 'self',
        replyEligibility: 'eligible',
      });
      await vi.advanceTimersByTimeAsync(120);
      lane.ownerSent('public', 'public', undefined, { speakerUuid: UUID_ALPHA, repliedMessageIds: ['m-a'], sentAt: now });
      resolveA(JSON.stringify({ kind: 'reply', text: '不应该再回 Alpha' }));
      await vi.runAllTicks();

      // Now Beta speaks an ordinary chat on public channel and gets answered without being cancelled by Alpha's ownerSent.
      lane.receive({
        id: 'm-b',
        scope: 'public',
        channel: 'public',
        speaker: 'PlayerBeta',
        speakerUuid: UUID_BETA,
        text: '@BotTester 今天天气真好呀',
        observedAt: now + 10,
        opensConversation: true,
        address: 'self',
        replyEligibility: 'eligible',
      });
      await vi.advanceTimersByTimeAsync(120);
      expect(sent.filter(s => s.channel === 'public').map(s => s.text)).toEqual(['收到 PlayerBeta']);
      expect(outcomes.some(o => o.channel === 'public' && o.outcome === 'cancelled' && o.speaker === 'PlayerAlpha')).toBe(true);

      // Simultaneous whispers from StarFish and LittleStarFish remain strictly separated.
      lane.receive({
        id: 'w-1',
        scope: 'public',
        channel: 'private',
        speaker: 'StarFish',
        speakerUuid: UUID_STARFISH,
        text: '私聊一',
        observedAt: now,
        opensConversation: true,
        address: 'self',
        replyEligibility: 'eligible',
      });
      lane.receive({
        id: 'w-2',
        scope: 'public',
        channel: 'private',
        speaker: 'LittleStarFish',
        speakerUuid: UUID_LITTLESTARFISH,
        text: '私聊二',
        observedAt: now,
        opensConversation: true,
        address: 'self',
        replyEligibility: 'eligible',
      });
      await vi.advanceTimersByTimeAsync(150);
      expect(sent.filter(s => s.channel === 'private')).toEqual([
        { scope: 'public', channel: 'private', recipient: 'StarFish', text: '收到 StarFish' },
        { scope: 'public', channel: 'private', recipient: 'LittleStarFish', text: '收到 LittleStarFish' },
      ]);

      // Nearby multi-speaker ambiguity hands off to main loop cleanly.
      lane.receive({
        id: 'n-1',
        scope: 'nearby',
        channel: 'nearby',
        speaker: 'PlayerAlpha',
        speakerUuid: UUID_ALPHA,
        text: '嗨',
        observedAt: now,
        opensConversation: true,
        address: 'self',
        replyEligibility: 'eligible',
      });
      lane.receive({
        id: 'n-2',
        scope: 'nearby',
        channel: 'nearby',
        speaker: 'PlayerBeta',
        speakerUuid: UUID_BETA,
        text: '我也在这',
        observedAt: now + 20,
        opensConversation: false,
        address: 'none',
        replyEligibility: 'ambiguous',
      });
      await vi.advanceTimersByTimeAsync(150);
      expect(outcomes.some(o => o.channel === 'nearby' && o.outcome === 'handoff')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('distinguishes StarFish vs LittleStarFish by verified UUID, enforces private-channel memory isolation, and migrates latest corrections', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mc-social-mem-'));
    try {
      const memDir = join(dir, 'memory');
      const roster = new SocialRosterBook(join(dir, 'roster'));
      const scope = { realm: 'fixture.realm:25565', account: 'offline:BotTester', agent: 'BotTester' };
      roster.touchSeen(scope, 'StarFish', UUID_STARFISH);
      roster.setProfile(scope, { account: 'StarFish', uuid: UUID_STARFISH, aliases: ['小星星'], pinned: true });
      roster.touchSeen(scope, 'LittleStarFish', UUID_LITTLESTARFISH);
      roster.setProfile(scope, { account: 'LittleStarFish', uuid: UUID_LITTLESTARFISH, aliases: ['小二'], pinned: true });

      expect(roster.getProfile(scope, 'StarFish')?.uuid).toBe(UUID_STARFISH);
      expect(roster.getProfile(scope, 'LittleStarFish')?.uuid).toBe(UUID_LITTLESTARFISH);
      // chatIdentity strictly matches uuid === profile.uuid
      expect(roster.chatIdentity(scope, 'StarFish', UUID_STARFISH)).toEqual({ aliases: ['小星星'] });
      expect(roster.chatIdentity(scope, 'StarFish', UUID_LITTLESTARFISH)).toBeNull();

      const book = new GameMemoryBook(memDir);
      const memCtx = { scope, dimension: 'overworld' };
      book.execute({
        action: 'remember',
        kind: 'relationship',
        dimension: 'overworld',
        summary: 'StarFish 私聊约好了只给彼此看的秘密仓库暗号',
        content: 'StarFish 私聊约好了只给彼此看的秘密仓库暗号',
        tags: ['player:starfish', `player-uuid:${UUID_STARFISH}`, 'channel:private'],
        source: { kind: 'user_report', reference: 'whisper:starfish-1', observedAt: '2026-12-05T10:00:00.000Z', speaker: 'StarFish' },
      }, memCtx);
      const legacyPublic = book.execute({
        action: 'remember',
        kind: 'relationship',
        dimension: 'overworld',
        summary: '旧记录：StarFish 说过喜欢海边那座灯塔（旧版本）',
        content: '旧记录：StarFish 说过喜欢海边那座灯塔（旧版本）',
        tags: ['legacy-starfish'],
        source: { kind: 'user_report', reference: 'public:old-1', observedAt: '2026-12-04T10:00:00.000Z', speaker: 'StarFish' },
      }, memCtx);
      // Add an empty placeholder on initial tagless check then revise with canonical verified correction.
      expect(requestsSharedHistory('你还记得我们之前约好的吗')).toBe(true);
      const migrated = migrateVerifiedPlayerTags(book, memCtx, [
        { account: 'StarFish', uuid: UUID_STARFISH, legacyTags: ['legacy-starfish'] },
      ]);
      expect(migrated.updated).toBe(1);
      expect(migrated.ids).toContain(legacyPublic.entry!.id);

      // Update with a verified correction (revision after migration is 2).
      book.execute({
        action: 'revise',
        kind: 'relationship',
        dimension: 'overworld',
        id: legacyPublic.entry!.id,
        expectedRevision: 2,
        summary: '更正：StarFish 建的是北岸白色小屋，不是灯塔',
        content: '更正：StarFish 建的是北岸白色小屋，不是灯塔',
        tags: ['player:starfish', `player-uuid:${UUID_STARFISH}`, 'verified-correction', 'channel:public'],
        source: { kind: 'agent_note', reference: 'correction:starfish-1', observedAt: '2026-12-06T00:00:00.000Z', speaker: 'StarFish' },
      }, memCtx);

      const playerMem = new PlayerMemoryRecall(book, () => Date.parse('2026-12-06T01:00:00.000Z'));
      // Public fast chat MUST NOT receive private whisper memory, and receives latest revision correction!
      const publicRecall = playerMem.recallForFastChat({ name: 'StarFish', uuid: UUID_STARFISH, channel: 'public' }, memCtx);
      expect(publicRecall).toHaveLength(1);
      expect(publicRecall[0]!.summary).toContain('更正：StarFish 建的是北岸白色小屋');
      expect(publicRecall[0]!.sourceKind).toBe('verified-correction');
      expect(publicRecall.some(e => e.channelVisibility === 'private')).toBe(false);

      // Private fast chat may see both (capped at 2).
      const privateRecall = playerMem.recallForFastChat({ name: 'StarFish', uuid: UUID_STARFISH, channel: 'private' }, memCtx);
      expect(privateRecall.length).toBe(2);

      book.execute({
        action: 'remember', kind: 'relationship', dimension: 'overworld',
        summary: 'An account name alone is not identity proof', content: 'Unverified history',
        tags: ['player:starfish'],
        source: { kind: 'user_report', speaker: 'StarFish', reference: 'whisper:old-owner' },
      }, memCtx);
      expect(playerMem.recallForFastChat({ name: 'StarFish', uuid: UUID_LITTLESTARFISH, channel: 'private' }, memCtx)).toEqual([]);

      // Without verified UUID, recallForFastChat returns nothing.
      expect(playerMem.recallForFastChat({ name: 'StarFish', channel: 'public' }, memCtx)).toEqual([]);

      // Confusable LittleStarFish sees zero of StarFish's notes.
      expect(playerMem.recallForFastChat({ name: 'LittleStarFish', uuid: UUID_LITTLESTARFISH, channel: 'private' }, memCtx)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('drafts an ordinary greeting with a single fast-model call and skips memory recall scan', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mc-fast-greeting-'));
    try {
      const cfg = structuredClone(MINECRAFT_DEFAULTS);
      const r = methodHarness('1.21.1', () => new MinecraftWorld({ cfg, dataDir: dir }));
      try {
        const world = r.world as any;
        world.bridge.connectionState = { ready: true, phase: 'ready', protocolState: 'play' };
        world.cfg.fakeHost = world.cfg.host;
        // Populate a dummy ledger file to prove ordinary greetings do NOT trigger shared-history recall.
        writeFileSync(join(dir, 'extra.json'), '{}');
        const recallSpy = vi.spyOn(world.playerMemory, 'recallForFastChat');
        const decisionsRequest = vi.fn().mockResolvedValue({
          answers: {
            chat_route: { choice: 'reply_public', confidence: 0.96, probabilities: { ignore: 0.01, reply_public: 0.96, action_request: 0.03 } },
            replying_to_other_player: { choice: 'no', confidence: 0.97, probabilities: { yes: 0.03, no: 0.97 } },
          },
        });
        const draftCalls: unknown[] = [];
        const draftChat = vi.fn().mockImplementation(async (input: unknown) => {
          draftCalls.push(input);
          return JSON.stringify({ kind: 'reply', text: '早安呀 Alpha！' });
        });
        Object.assign(r.host, { decisions: { request: decisionsRequest }, draftMinecraftChat: draftChat });
        const sentLines: string[] = [];
        Object.assign(r.bot, {
          username: 'BotTester',
          entities: {},
          players: {
            BotTester: { username: 'BotTester', uuid: '00000000-0000-4000-8000-000000000001' },
            PlayerAlpha: { username: 'PlayerAlpha', uuid: UUID_ALPHA },
          },
          chat: (line: string) => sentLines.push(line),
        });
        world.hookMessageEvents(r.bot);
        installWorldIdentity(r.bot);
        r.bot._client.emit('login', { worldName: 'minecraft:overworld' });
        world.startGameChat(draftChat);
        const mcPolicy = world.tools().find((t: any) => t.name === 'mc_policy')!;
        await mcPolicy.handler({ chatListen: 'mentioned' }, { role: 'test', log: r.host.log });

        const greetingMsg = { toString: () => '<PlayerAlpha> @BotTester 早上好呀！' };
        r.bot.emit('message', greetingMsg, 'chat', UUID_ALPHA);
        r.bot.emit('chat', 'PlayerAlpha', '@BotTester 早上好呀！', '', greetingMsg);
        await new Promise(res => setTimeout(res, 900));

        expect(draftCalls).toHaveLength(1);
        const verified = world.verifiedChatContact(r.bot, 'PlayerAlpha', UUID_ALPHA);
        expect(verified.contactRealm).toBe(world.serverRealmKey());
        expect((draftCalls[0] as any).context.serverRealm).toBe(verified.contactRealm);
        world.cfg.fakeHost = 'another-vhost.invalid';
        expect(world.contactRealm()).toBe(world.socialScope().realm);
        expect((draftCalls[0] as any).context).toMatchObject({
          channel: 'public',
          needsSharedHistory: false,
          needsCurrentFacts: false,
        });
        expect(recallSpy).not.toHaveBeenCalled();
        expect(sentLines).toEqual(['早安呀 Alpha！']);
      } finally {
        r.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
