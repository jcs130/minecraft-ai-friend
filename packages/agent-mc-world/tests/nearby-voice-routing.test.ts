import { describe, expect, it, vi } from 'vitest';
import { Vec3 } from 'vec3';
import { MINECRAFT_DEFAULTS } from '../core/config.ts';
import { gameChatAddress } from '../core/game-chat-lane.ts';
import { MinecraftWorld } from '../core/world.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { methodHarness } from './method-harness.ts';

const UUID_SELF = '00000000-0000-4000-8000-000000000001';
const UUID_SPEAKER = '11111111-1111-4111-8111-111111111111';
const UUID_OTHER = '22222222-2222-4222-8222-222222222222';

function createWorldFixture() {
  const cfg = structuredClone(MINECRAFT_DEFAULTS);
  cfg.simpleVoiceChat = {
    enabled: true,
    officialJar: '',
    javaPath: '',
    compatibilityVersion: 20,
    publicChatArtifactUrl: 'http://127.0.0.1:18431',
  };
  const r = methodHarness('1.21.1', () => new MinecraftWorld({ cfg, botName: '可米 CorMy' }));
  const world = r.world as any;
  world.bridge.connectionState = { ready: true, phase: 'ready', protocolState: 'play' };
  const sentLines: string[] = [];
  const speakerEntity = { id: 10, type: 'player', username: 'PlayerOne', isValid: true, position: new Vec3(4, 64, 0) };
  r.bot.entity.position.set(0, 64, 0);
  Object.assign(r.bot, {
    username: 'BotTester',
    entities: { 10: speakerEntity },
    players: {
      BotTester: { username: 'BotTester', uuid: UUID_SELF, entity: r.bot.entity },
      PlayerOne: { username: 'PlayerOne', uuid: UUID_SPEAKER, entity: speakerEntity },
    },
    world: { ...(r.bot.world ?? {}), raycast: () => null },
    chat: (line: string) => sentLines.push(line),
  });
  installWorldIdentity(r.bot);
  r.bot._client.emit('login', { worldName: 'minecraft:overworld' });
  return { r, world, sentLines, speakerEntity };
}

describe('nearby voice routing, address detection, fast SVC reply & cooldown handling', () => {
  it('recognizes repeated name callouts and common spoken follow-ups in gameChatAddress without false positives', () => {
    const own = ['BotTester', '可米', 'CorMy', '小.猫'];
    const other = ['PlayerTwo', '大肥鱼'];
    expect(gameChatAddress('可米可米上船上船', own, other)).toBe('self');
    expect(gameChatAddress('可米 可米 看这边', own, other)).toBe('self');
    expect(gameChatAddress('可米上船', own, other)).toBe('self');
    expect(gameChatAddress('可米听得到吗', own, other)).toBe('self');
    expect(gameChatAddress('可米听到没', own, other)).toBe('self');
    expect(gameChatAddress('哎可米你过来', own, other)).toBe('self');
    expect(gameChatAddress('大肥鱼大肥鱼你在哪', own, other)).toBe('other');
    expect(gameChatAddress('小猫看我', own, other)).toBe('none');
    expect(gameChatAddress('可米饼很好吃', own, other)).toBe('none');
  });

  it('auto-claims 1-on-1 nearby voice into GameChatLane and sends reply through native SVC nearbyReply', async () => {
    const { r, world } = createWorldFixture();
    try {
      const nearbyReplies: Array<{ id: string; text: string; speakerUuid: string }> = [];
      let capturedDeliver: ((row: any) => void) | undefined;
      world.simpleVoiceChat = {
        sync: (ctx: any) => { capturedDeliver = ctx?.deliver; },
        status: () => ({ voiceChatDistance: 48 }),
        speechUpload: () => vi.fn(),
        publicChat: () => undefined,
        nearbyReply: (reply: any) => {
          nearbyReplies.push(reply);
          return 'req-nearby-1';
        },
        call: vi.fn(),
        stop: vi.fn(),
      };
      const draftCalls: any[] = [];
      const draftChat = vi.fn(async (input: any) => {
        draftCalls.push(input);
        return JSON.stringify({ kind: 'reply', text: '听得到呀，很清楚！' });
      });
      Object.assign(r.host, { draftMinecraftChat: draftChat });
      world.startGameChat(draftChat);
      world.worldTick();
      expect(capturedDeliver).toBeTypeOf('function');

      capturedDeliver!({
        speaker: { name: 'PlayerOne', uuid: UUID_SPEAKER },
        utteranceId: 'utt-1',
        text: '可以听到我说话吗',
        observedAt: new Date().toISOString(),
      });

      await vi.waitFor(() => expect(nearbyReplies).toHaveLength(1), { timeout: 2500 });
      expect(nearbyReplies[0]).toMatchObject({ text: '听得到呀，很清楚！', speakerUuid: UUID_SPEAKER });
      expect(draftCalls[0]?.context?.channel).toBe('nearby');
      expect(draftCalls[0]?.instruction).toContain('游戏内附近语音对话');
    } finally {
      r.close();
    }
  });

  it('unlocks direct chat cooldowns on incoming nearby voice, keeps bystanders blocked, and guides handoffs to mc_voice', async () => {
    const { r, world, sentLines } = createWorldFixture();
    try {
      let capturedDeliver: ((row: any) => void) | undefined;
      world.simpleVoiceChat = {
        sync: (ctx: any) => { capturedDeliver = ctx?.deliver; },
        status: () => ({ voiceChatDistance: 48 }),
        speechUpload: () => vi.fn(),
        publicChat: () => 'svc-pub-1',
        nearbyReply: () => undefined,
        call: vi.fn(),
        stop: vi.fn(),
      };
      const otherEntity = { id: 11, type: 'player', username: 'PlayerTwo', isValid: true, position: new Vec3(6, 64, 0) };
      r.bot.entities[11] = otherEntity;
      r.bot.players.PlayerTwo = { username: 'PlayerTwo', uuid: UUID_OTHER, entity: otherEntity };

      const mcPolicy = world.tools().find((t: any) => t.name === 'mc_policy')!;
      const mcChat = world.tools().find((t: any) => t.name === 'mc_chat')!;
      await mcPolicy.handler({ chatListen: 'mentioned' }, { role: 'test', log: r.host.log });

      // Simulate already exhausted unsolicited public chat limit + private whisper cooldown.
      const now = Date.now();
      world.unsolicitedPublicSentAt.push(now - 20_000, now - 10_000);
      world.lastUnsolicitedWhisperTo.set('playerone', now - 15_000);

      world.worldTick();
      expect(capturedDeliver).toBeTypeOf('function');

      // 1) Bystander nearby voice addressed to PlayerTwo must NOT unlock unsolicited public chat.
      capturedDeliver!({
        speaker: { name: 'PlayerOne', uuid: UUID_SPEAKER },
        utteranceId: 'utt-bystander',
        text: 'PlayerTwo 你看这船',
        observedAt: new Date().toISOString(),
      });
      const stillBlocked = await mcChat.handler({ text: '我来插句话' }, { role: 'test', log: r.host.log, callId: 'c-bystander' });
      expect(stillBlocked.failed).toBe(true);
      expect(sentLines).toHaveLength(0);

      // 2) Two players are nearby and speaker does not name anyone -> delivered to main loop with mc_voice hint,
      // AND unlocks direct-address cooldown so public reply is not falsely blocked as unsolicited spam.
      capturedDeliver!({
        speaker: { name: 'PlayerOne', uuid: UUID_SPEAKER },
        utteranceId: 'utt-multi',
        text: '这个工作台是不是你放的呀',
        observedAt: new Date().toISOString(),
      });
      const deliveredEv = [...r.host.events].reverse().find(e => e.type === 'minecraft.chat' && e.meta?.utteranceId === 'utt-multi');
      expect(deliveredEv?.text).toContain('mc_voice({action:"speak",text:"..."})');
      expect(deliveredEv?.meta?.replyEligibility).toBe('ambiguous');

      // Private whisper cooldown rejection now guides the agent to mc_voice instead of dead-ending.
      const whisperRejected = await mcChat.handler(
        { to: 'PlayerOne', text: '是我放的' },
        { role: 'test', log: r.host.log, callId: 'c-whisper-reject' },
      );
      expect(whisperRejected.failed).toBe(true);
      expect(whisperRejected.text).toContain('mc_voice({action:"speak",text:"..."})');

      // Explicit replyToMessageId pointing at nearby voice also suggests mc_voice.
      const channelMismatch = await mcChat.handler(
        { text: '是我放的', replyToMessageId: 'utt-multi' },
        { role: 'test', log: r.host.log, callId: 'c-channel-mismatch' },
      );
      expect(channelMismatch.failed).toBe(true);
      expect(channelMismatch.text).toContain('mc_voice({action:"speak",text:"..."})');

      // Public mc_chat reply (which also triggers SVC publicChat voice) is NO LONGER falsely blocked as unsolicited spam.
      const publicOk = await mcChat.handler(
        { text: '是我刚放的呀！' },
        { role: 'test', log: r.host.log, callId: 'c-public-ok' },
      );
      expect(publicOk.failed).not.toBe(true);
      expect(sentLines).toEqual(['是我刚放的呀！']);
    } finally {
      r.close();
    }
  });

  it('guides GameChatLane nearby handoff to mc_voice when main loop must handle an action request', async () => {
    const { r, world } = createWorldFixture();
    try {
      let capturedDeliver: ((row: any) => void) | undefined;
      world.simpleVoiceChat = {
        sync: (ctx: any) => { capturedDeliver = ctx?.deliver; },
        status: () => ({ voiceChatDistance: 48 }),
        speechUpload: () => vi.fn(),
        publicChat: () => undefined,
        nearbyReply: () => 'req-unused',
        call: vi.fn(),
        stop: vi.fn(),
      };
      const draftChat = vi.fn(async () => JSON.stringify({ kind: 'handoff' }));
      Object.assign(r.host, { draftMinecraftChat: draftChat });
      world.startGameChat(draftChat);
      world.worldTick();

      capturedDeliver!({
        speaker: { name: 'PlayerOne', uuid: UUID_SPEAKER },
        utteranceId: 'utt-handoff',
        text: '可米，和我一起去村庄吧',
        observedAt: new Date().toISOString(),
      });

      await vi.waitFor(() => {
        expect(r.host.events.some(e => e.type === 'minecraft.chat.intent' && e.meta?.channel === 'nearby')).toBe(true);
      }, { timeout: 2500 });
      const handoff = r.host.events.find(e => e.type === 'minecraft.chat.intent' && e.meta?.channel === 'nearby');
      expect(handoff?.text).toContain('mc_voice({action:"speak",text:"..."})');
      expect(handoff?.text).toContain('勿只用宿主直播播音替代');
    } finally {
      r.close();
    }
  });
});
