import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { describe, expect, it, vi } from 'vitest';
import { MINECRAFT_DEFAULTS } from '../core/config.ts';
import { GameMemoryBook } from '../core/game-memory.ts';
import { SocialInvitationBook } from '../core/social-invitations.ts';
import { MinecraftWorld } from '../core/world.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { methodHarness } from './method-harness.ts';

const UUID_ALPHA = '11111111-1111-4111-8111-111111111111';
const scope = { realm: 'fixture.realm:25565', account: 'offline:BotTester', agent: 'BotTester' };

describe('SocialInvitationBook & world invitation tracking', () => {
  it('checks colloquial arrivals at exact live distance, permits ordinary talk and invalidates queued drafts on a new receipt', () => {
    const book = new SocialInvitationBook(null);
    const { invitationId } = book.accept(scope, { inviter: 'PlayerAlpha', channel: 'public' });
    book.linkTask(scope, invitationId, 7, 1);
    const check = (text: string, distance: number) => book.evaluateSpeechClaim(scope, {
      invitationId, text, currentTaskReceiptVersion: 3, playerDistanceBlocks: distance,
    }).allowed;
    book.recordRateLimitedFollowUp(scope, invitationId, {
      channel: 'public', draftText: '马上就到', cooldownRemainingMs: 1, reason: 'cooldown',
    });
    book.recordTaskReport(scope, { taskId: 7, kind: 'blocked', text: 'cliff', receiptVersion: 2 });
    expect(book.dueFollowUps(scope, scope.realm, Date.now() + 2_000)).toEqual([]);
    for (const text of ['到了到了', '喵，我到了！', '到啦', '我已经到了']) {
      expect(check(text, 6.001)).toBe(false);
      expect(check(text, 6)).toBe(true);
    }
    book.recordClientSend(scope, invitationId, { channel: 'public', status: 'sent', text: '过不去了' });
    expect(check('你到了吗？', 40)).toBe(true);
    expect(check('今天钓到什么鱼了？', 40)).toBe(true);
    expect(check('我还没到', 40)).toBe(false);
    expect(check('收到啦', 40)).toBe(true);
    book.verifyProximity(scope, 'PlayerAlpha', 5);
    expect(check('到了到了', 40)).toBe(false);
  });

  it('never auto-commits on incoming invite text, persists explicit accepts across reload, expires overdue invites, and leaves GameMemoryBook clean', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mc-inv-persist-'));
    try {
      const invDir = join(dir, 'social-invitations');
      const memDir = join(dir, 'minecraft-memory');
      let now = 1_700_000_000_000;
      const book = new SocialInvitationBook(invDir, () => now);
      const mem = new GameMemoryBook(memDir, () => now);

      expect(book.list(scope, now)).toEqual([]);

      const accepted = book.accept(scope, {
        invitationId: 'inv-1',
        serverRealm: scope.realm,
        worldKey: 'minecraft:overworld',
        inviter: 'PlayerAlpha',
        inviterUuid: UUID_ALPHA,
        channel: 'public',
        ttlMs: 30_000,
        at: now,
      });
      const expiredEarly = book.accept(scope, {
        invitationId: 'inv-old',
        serverRealm: scope.realm,
        worldKey: 'minecraft:overworld',
        inviter: 'PlayerBeta',
        channel: 'public',
        ttlMs: 10_000,
        at: now,
      });
      expect(accepted.status).toBe('pending');
      expect(expiredEarly.status).toBe('pending');

      // Reconnect/remount 15s later: inv-1 remains pending, inv-old transitions to expired (never auto-resumed).
      now += 15_000;
      const reloadedBook = new SocialInvitationBook(invDir, () => now);
      const reloaded = reloadedBook.reload(scope, now);
      expect(reloaded.find(r => r.invitationId === 'inv-1')?.status).toBe('pending');
      expect(reloaded.find(r => r.invitationId === 'inv-old')?.status).toBe('expired');
      expect(reloadedBook.activeFor(scope, 'PlayerBeta', now)).toBeNull();

      // Zero GameMemoryBook pollution.
      const search = mem.execute({ action: 'search', dimension: '*' }, { scope, dimension: 'overworld' });
      expect(search.total).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('replays blocked meet scenario: voids 420ms-late stale draft, coalesces 4 rate-limited retries into 1 post-cooldown explanation, and isolates telemetry', async () => {
    vi.useFakeTimers();
    const dir = mkdtempSync(join(tmpdir(), 'mc-inv-blocked-'));
    try {
      const cfg = structuredClone(MINECRAFT_DEFAULTS);
      const r = methodHarness('1.21.1', () => new MinecraftWorld({ cfg, dataDir: dir }));
      try {
        const world = r.world as any;
        world.bridge.connectionState = { ready: true, phase: 'ready', protocolState: 'play' };
        const sentLines: string[] = [];
        Object.assign(r.bot, {
          username: 'BotTester',
          entities: {},
          players: {
            BotTester: { username: 'BotTester', uuid: '00000000-0000-4000-8000-000000000001' },
            PlayerAlpha: {
              username: 'PlayerAlpha',
              uuid: UUID_ALPHA,
              entity: { position: new Vec3(120, 64, 120) },
            },
          },
          chat: (line: string) => sentLines.push(line),
        });
        world.hookMessageEvents(r.bot);
        installWorldIdentity(r.bot as unknown as Bot);
        r.bot._client.emit('login', { worldName: 'minecraft:overworld' });
        const mcPolicy = world.tools().find((t: any) => t.name === 'mc_policy')!;
        await mcPolicy.handler({ chatListen: 'mentioned' }, { role: 'test', log: r.host.log });

        const decisionsRequest = vi.fn().mockResolvedValue({
          answers: {
            chat_route: { choice: 'reply_public', confidence: 0.96, probabilities: { ignore: 0.01, reply_public: 0.96, action_request: 0.03 } },
            replying_to_other_player: { choice: 'no', confidence: 0.98, probabilities: { yes: 0.02, no: 0.98 } },
          },
        });
        Object.assign(r.host, { decisions: { request: decisionsRequest } });

        let draftResolve!: (raw: string) => void;
        const draftChat = vi.fn().mockImplementation(() => new Promise<string>(resolve => { draftResolve = resolve; }));
        world.startGameChat(draftChat);

        const worldScope = world.socialScope();
        const inv = world.socialInvitations.accept(worldScope, {
          invitationId: 'inv-alpha',
          serverRealm: worldScope.realm,
          worldKey: 'minecraft:overworld',
          inviter: 'PlayerAlpha',
          inviterUuid: UUID_ALPHA,
          channel: 'public',
          taskReceiptVersion: world.taskReportVersion,
        });
        world.socialInvitations.linkTask(worldScope, inv.invitationId, 42, world.taskReportVersion);

        // Incoming chat opens a fast-chat draft before task becomes blocked.
        const msg = { toString: () => '<PlayerAlpha> @BotTester 你到哪了' };
        r.bot.emit('message', msg, 'chat', UUID_ALPHA);
        r.bot.emit('chat', 'PlayerAlpha', '@BotTester 你到哪了', '', msg);
        await vi.advanceTimersByTimeAsync(750);
        expect(draftChat).toHaveBeenCalledTimes(1);

        // Task terminates as blocked BEFORE fast draft returns 420ms later.
        world.onTaskReport({
          taskId: 42,
          kind: 'blocked',
          text: '前方悬崖阻挡，寻路中断',
          steps: [{ skill: 'goto_player', name: 'PlayerAlpha', outcome: 'blocked' }],
        });
        await vi.advanceTimersByTimeAsync(420);
        // Late stale in-progress / arrival draft MUST be voided!
        draftResolve(JSON.stringify({ kind: 'reply', text: '我正在过来，马上就到你那了！' }));
        await vi.runAllTicks();
        expect(sentLines).toEqual([]);

        const mcChat = world.tools().find((t: any) => t.name === 'mc_chat')!;
        // Unverified arrival claim (>6 blocks) is also blocked!
        world.recordIncomingChatBinding({ bot: r.bot, channel: 'public', speaker: 'PlayerBeta',
          address: 'self', replyEligibility: 'eligible', observedAt: Date.now() - 168_000 });
        const unbound = await mcChat.handler(
          { proactive: true, text: '到了到了' },
          { role: 'test', log: r.host.log, callId: 'unbound-arrival' },
        );
        expect(unbound.failed).toBe(true);
        expect(unbound.text).toContain('replyToMessageId');
        expect(sentLines).toEqual([]);
        const bareArrival = await mcChat.handler(
          { text: '到了到了', invitationId: inv.invitationId },
          { role: 'test', log: r.host.log, callId: 'bare-arrival' },
        );
        expect(bareArrival.failed).toBe(true);
        const scripted = vi.fn();
        expect(() => world.dispatchServerChat('到了到了', scripted, { taskId: 81 })).toThrow(/邀约/);
        expect(scripted).not.toHaveBeenCalled();
        const arrivalBlocked = await mcChat.handler(
          { text: '我已经到了，就在你旁边！', invitationId: inv.invitationId },
          { role: 'test', log: r.host.log, callId: 'c-unverified-arrival' },
        );
        expect(arrivalBlocked.failed).toBe(true);
        expect(sentLines).toEqual([]);

        // Put public chat in cooldown (simulate earlier public reply 2s ago -> ~28s cooldown remaining).
        world.lastAddressedSelfAt = Date.now();
        world.lastOutboundMcChatAt = Date.now() - 2_000;
        world.lastPublicReplyAt = Date.now() - 2_000;
        world.publicRepliesSinceAddress = 1;

        // 4 rate-limited retries coalesce into 1 pendingFollowUp on the invitation.
        for (let i = 1; i <= 4; i++) {
          const res = await mcChat.handler(
            { text: `这边被峡谷挡住过不去了，你方便报下大致方向吗？(${i})`, invitationId: inv.invitationId },
            { role: 'test', log: r.host.log, callId: `c-rl-${i}` },
          );
          expect(res.failed).toBe(true);
        }
        const pendingState = world.socialInvitations.get(worldScope, inv.invitationId)!;
        expect(pendingState.status).toBe('blocked');
        expect(pendingState.pendingFollowUp?.coalescedCount).toBe(4);
        expect(pendingState.pendingFollowUp?.draftText).toContain('(4)');
        expect(sentLines).toEqual([]);

        // Cooldown expires -> tickSocialInvitations flushes ONLY ONE concise explanation!
        await vi.advanceTimersByTimeAsync(31_000);
        world.tickSocialInvitations(r.bot, Date.now());
        expect(sentLines).toHaveLength(1);
        expect(sentLines[0]).toContain('这边被峡谷挡住过不去了');

        // Additional duplicate explanation after already explaining once for this receipt version is suppressed.
        world.lastOutboundMcChatAt = Date.now() - 5_000;
        world.lastPublicReplyAt = Date.now() - 35_000;
        const dup = await mcChat.handler(
          { text: '我过不去，你在哪呀', invitationId: inv.invitationId },
          { role: 'test', log: r.host.log, callId: 'c-dup' },
        );
        expect(dup.failed).toBe(true);
        expect(sentLines).toHaveLength(1);

        // Separate telemetry verification (taskTerminal, clientSend, audioPlayback).
        world.socialInvitations.recordAudioPlayback(worldScope, 'svc-req-1', 'admitted', Date.now(), inv.invitationId);
        world.socialInvitations.recordAudioPlayback(worldScope, 'svc-req-1', 'first-frame', Date.now() + 35, inv.invitationId);
        const finalRec = world.socialInvitations.get(worldScope, inv.invitationId)!;
        expect(finalRec.telemetry.taskTerminal?.kind).toBe('blocked');
        expect(finalRec.telemetry.clientSend?.status).toBe('sent');
        expect(finalRec.telemetry.audioPlayback).toMatchObject({
          requestId: 'svc-req-1',
          state: 'first-frame',
        });
        expect(finalRec.telemetry.audioPlayback!.firstFrameAt! - finalRec.telemetry.audioPlayback!.admittedAt!).toBe(35);

        world.lastOutboundMcChatAt = Date.now() - 60_000;
        const greeting = await mcChat.handler(
          { proactive: true, text: '大家早呀！' },
          { role: 'test', log: r.host.log, callId: 'ordinary-greeting' },
        );
        expect(greeting.failed).not.toBe(true);
        expect(world.socialInvitations.get(worldScope, inv.invitationId).telemetry.clientSend.callId)
          .toBe(finalRec.telemetry.clientSend!.callId);
        expect(sentLines.pop()).toBe('大家早呀！');

        // A recycled account must never receive a private draft queued for the old UUID.
        world.socialInvitations.recordRateLimitedFollowUp(worldScope, inv.invitationId, {
          channel: 'private', to: 'PlayerAlpha', draftText: 'private draft', reason: 'cooldown', cooldownRemainingMs: 1,
        });
        (r.bot as unknown as Bot).players.PlayerAlpha!.uuid = '22222222-2222-4222-8222-222222222222';
        world.tickSocialInvitations(r.bot, Date.now() + 2_000);
        expect(sentLines).toHaveLength(1);
        expect(world.socialInvitations.get(worldScope, inv.invitationId)?.pendingFollowUp).toBeUndefined();
      } finally {
        r.close();
      }
    } finally {
      vi.useRealTimers();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fulfills invitation on <=6 block proximity, discards stale follow-ups on meet/cancel/realm switch, and blocks blind resend after unknown-delivery', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mc-inv-edge-'));
    try {
      let now = 1_700_000_100_000;
      const book = new SocialInvitationBook(join(dir, 'social-invitations'), () => now);

      // 1) Task 'done' far away (>6 blocks) does NOT mark fulfilled; moving within <=6 blocks fulfills and clears pending follow-up.
      const invMeet = book.accept(scope, {
        invitationId: 'inv-meet',
        serverRealm: scope.realm,
        worldKey: 'minecraft:overworld',
        inviter: 'PlayerAlpha',
        channel: 'public',
        at: now,
      });
      book.linkTask(scope, invMeet.invitationId, 7, 1, now);
      book.recordTaskReport(scope, { taskId: 7, kind: 'blocked', text: '被水坑挡住', receiptVersion: 2, playerDistanceBlocks: 20, at: now + 500 });
      book.recordRateLimitedFollowUp(scope, invMeet.invitationId, {
        channel: 'public', draftText: '过不去呀', cooldownRemainingMs: 10_000, reason: 'cooldown', at: now + 600,
      });
      now += 11_000;
      book.verifyProximity(scope, 'PlayerAlpha', 4.5, now);
      expect(book.get(scope, invMeet.invitationId)?.status).toBe('fulfilled');
      expect(book.dueFollowUps(scope, scope.realm, now + 1000)).toEqual([]);

      // 2) Cancel or realm switch discards queued follow-up immediately.
      const invRealm = book.accept(scope, {
        invitationId: 'inv-realm',
        serverRealm: scope.realm,
        worldKey: 'minecraft:overworld',
        inviter: 'PlayerBeta',
        channel: 'private',
        at: now,
      });
      book.recordRateLimitedFollowUp(scope, invRealm.invitationId, {
        channel: 'private', to: 'PlayerBeta', draftText: '马上找你', cooldownRemainingMs: 5_000, reason: 'cooldown', at: now,
      });
      book.invalidateRealm(scope, 'other.realm:25565', now + 6_000);
      expect(book.get(scope, invRealm.invitationId)?.status).toBe('cancelled');
      expect(book.get(scope, invRealm.invitationId)?.pendingFollowUp).toBeUndefined();

      // 3) unknown-delivery prevents blind retry queuing or flushing.
      const invUnknown = book.accept(scope, {
        invitationId: 'inv-unk',
        serverRealm: scope.realm,
        worldKey: 'minecraft:overworld',
        inviter: 'StarFish',
        channel: 'public',
        at: now,
      });
      book.recordClientSend(scope, invUnknown.invitationId, {
        status: 'unknown-delivery', channel: 'public', callId: 'c-unk', text: '我在路上', at: now + 100,
      });
      expect(book.get(scope, invUnknown.invitationId)?.unknownDeliveryAt).toBe(now + 100);
      expect(book.evaluateSpeechClaim(scope, { invitationId: invUnknown.invitationId,
        text: '我在路上', currentTaskReceiptVersion: 1 })).toMatchObject({ allowed: false, reason: 'unknown_previous_delivery' });
      expect(book.evaluateSpeechClaim(scope, { invitationId: invUnknown.invitationId,
        text: '这就过来', currentTaskReceiptVersion: 1 })).toMatchObject({ allowed: false, reason: 'unknown_previous_delivery' });
      expect(book.recordRateLimitedFollowUp(scope, invUnknown.invitationId, {
        channel: 'public', draftText: '重发试试', cooldownRemainingMs: 5_000, reason: 'cooldown', at: now + 200,
      })).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
