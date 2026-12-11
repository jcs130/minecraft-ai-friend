import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { MINECRAFT_DEFAULTS } from '../core/config.ts';
import { viewerChatPacket } from '../core/modern-viewer.ts';
import { MinecraftWorld } from '../core/world.ts';

describe('qiandengji RPG resilience fixes', () => {
  it('picks the most recently created/progressed active goal in idleWorkFacts instead of stale slot #1', () => {
    const world = new MinecraftWorld({ cfg: structuredClone(MINECRAFT_DEFAULTS) });
    const now = Date.now();
    const snap = { position: { x: 0, y: 64, z: 0 }, dimension: 'overworld' } as never;
    const oldSlot1 = {
      slot: 1,
      revision: 1,
      text: '试炼塔推进到第12层并击败精英溺尸',
      kind: 'trial_tower' as const,
      target: null,
      blueprint: null,
      progress: null,
      lastProgressAt: now - 6 * 3600_000,
      day: 3897,
      realTime: new Date(now - 6 * 3600_000).toISOString(),
      at: now - 6 * 3600_000,
      plan: {
        steps: [{ do: '击败精英溺尸', verify: null, judgment: '死亡', state: 'pending' as const, evidence: null, completedAt: null }],
        readyAnnounced: false,
      },
    };
    const activeSlot4 = {
      slot: 4,
      revision: 1,
      text: '公会委托「工匠的第一套战备」',
      kind: 'task' as const,
      target: 'guild',
      blueprint: null,
      progress: null,
      lastProgressAt: now - 10_000,
      day: 3916,
      realTime: new Date(now - 10_000).toISOString(),
      at: now - 10_000,
      plan: {
        steps: [{ do: '合成石剑', verify: null, judgment: '背包出现石剑', state: 'pending' as const, evidence: null, completedAt: null }],
        readyAnnounced: false,
      },
    };
    const work = (world as any).idleWorkFacts(snap, [oldSlot1, activeSlot4], now);
    expect(work?.goal?.slot).toBe(4);
    expect(work?.goal?.next).toBe('合成石剑');
  });

  it('filters Citizens/RPG fake-player NPCs (§ / ·) and debounces <1500ms CJK skin blinks', async () => {
    vi.useFakeTimers();
    try {
      const world = new MinecraftWorld({ cfg: structuredClone(MINECRAFT_DEFAULTS) });
      const emitted: Array<{ type: string; text: string }> = [];
      (world as any).emit = (type: string, text: string) => emitted.push({ type, text });
      const bot = Object.assign(new EventEmitter(), {
        username: 'ag_CorMy',
        players: {} as Record<string, unknown>,
        entities: {},
        entity: { position: { x: 0, y: 64, z: 0 } },
        game: { dimension: 'minecraft:overworld' },
        experience: { level: 18 },
        time: { timeOfDay: 1000 },
        _client: Object.assign(new EventEmitter(), { state: 'play' }),
        registry: { itemsByName: {}, blocksByName: {}, entitiesByName: {} },
      });
      (world as any).bridge = { bot, connectionState: { ready: true } };
      (world as any).hookBotEvents(bot);

      // 1) Formatted NPC names (§ / ·) are ignored immediately on join & leave
      bot.players['§6石匠·阿石'] = { username: '§6石匠·阿石' };
      bot.emit('playerJoined', { username: '§6石匠·阿石', uuid: '00000000-0000-3000-8000-000000000001' });
      bot.emit('playerLeft', { username: '§6石匠·阿石' });
      expect((world as any).resolveOnlineAccounts(bot)).not.toContain('§6石匠·阿石');
      expect(emitted).toHaveLength(0);

      // 2) Short CJK skin-injection blink (joins and leaves within 1500ms) emits neither enter nor leave
      bot.players['小月'] = { username: '小月' };
      bot.emit('playerJoined', { username: '小月', uuid: '00000000-0000-3000-8000-000000000002' });
      vi.advanceTimersByTime(120);
      delete bot.players['小月'];
      bot.emit('playerLeft', { username: '小月' });
      vi.advanceTimersByTime(2000);
      expect(emitted).toHaveLength(0);

      // 3) Real ASCII Java player announces immediately
      bot.players['LittleFish0510'] = { username: 'LittleFish0510' };
      bot.emit('playerJoined', { username: 'LittleFish0510', uuid: '00000000-0000-3000-8000-000000000003' });
      expect(emitted.map(e => e.type)).toEqual(['minecraft.enter']);
      delete bot.players['LittleFish0510'];
      bot.emit('playerLeft', { username: 'LittleFish0510' });
      expect(emitted.map(e => e.type)).toEqual(['minecraft.enter', 'minecraft.leave']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps an already-attached SVC session alive across transient respawn readiness dips', () => {
    const world = new MinecraftWorld({ cfg: structuredClone(MINECRAFT_DEFAULTS) });
    const syncCalls: Array<unknown> = [];
    let attached = false;
    (world as any).simpleVoiceChat = {
      get attached() { return attached; },
      sync(ctx?: { stillCurrent: () => boolean }) {
        syncCalls.push(ctx ?? null);
        if (ctx) attached = true;
        else attached = false;
      },
    };
    (world as any).proximityVoice = { sync() {} };
    (world as any).syncManagedServerLifecycle = () => Promise.resolve();
    (world as any).simpleVoiceChatGate = () => true;

    const bot = { _client: { state: 'play' }, entity: null };
    (world as any).bridge = { bot, connectionState: { ready: true } };

    // Initial tick when ready -> attaches SVC
    (world as any).worldTick();
    expect(attached).toBe(true);
    const firstCtx = syncCalls[0] as { stillCurrent: () => boolean };
    expect(firstCtx.stillCurrent()).toBe(true);

    // Respawn briefly flips connectionState.ready = false while TCP play session stays alive
    (world as any).bridge.connectionState.ready = false;
    expect(firstCtx.stillCurrent()).toBe(true);
    (world as any).worldTick();
    // MUST NOT call sync() with undefined (disconnect)!
    expect(attached).toBe(true);
    expect(syncCalls[1]).not.toBeNull();

    // Actual TCP disconnect tears down SVC
    bot._client.state = 'closed';
    expect(firstCtx.stillCurrent()).toBe(false);
    (world as any).worldTick();
    expect(attached).toBe(false);
    expect(syncCalls[2]).toBeNull();
  });

  it('calls simpleVoiceChat.onWorldChange instead of disconnect during observeNativeWorldChange', () => {
    const world = new MinecraftWorld({ cfg: structuredClone(MINECRAFT_DEFAULTS) });
    const events: string[] = [];
    (world as any).emit = () => {};
    (world as any).simpleVoiceChat = {
      onWorldChange(reason?: string) { events.push(`onWorldChange:${reason ?? ''}`); },
      disconnect(reason?: string) { events.push(`disconnect:${reason ?? ''}`); },
    };
    (world as any).proximityVoice = { disconnect() {} };
    (world as any).spatialRealm = 'old-world-scope';
    (world as any).lastDimension = 'overworld';
    const bot = {
      username: 'ag_CorMy',
      game: { dimension: 'minecraft:the_nether' },
      entity: { position: { x: 0, y: 64, z: 0 } },
      _client: { state: 'play' },
    };
    (world as any).bridge = { bot, connectionState: { ready: true } };
    (world as any).observeNativeWorldChange(bot);
    expect(events).toEqual(['onWorldChange:Native world changed']);
  });

  it('filters Citizens UUIDv2, §/·/[伙伴] NPCs universally while keeping persistent CJK players on generic Paper servers', () => {
    vi.useFakeTimers();
    try {
      const world = new MinecraftWorld({ cfg: structuredClone(MINECRAFT_DEFAULTS) });
      const emitted: Array<{ type: string; text: string }> = [];
      (world as any).emit = (type: string, text: string) => emitted.push({ type, text });
      const bot = Object.assign(new EventEmitter(), {
        username: 'ag_CorMy',
        players: {} as Record<string, unknown>,
        entities: {
          10: { id: 10, type: 'player', username: '§d技能导师·星岚', uuid: '00000000-0000-3000-8000-000000000010', isValid: true, position: { x: 2, y: 64, z: 0, distanceTo: () => 2 } },
          11: { id: 11, type: 'player', username: 'QuestGuard', uuid: '11111111-1111-2111-8111-111111111111', isValid: true, position: { x: 3, y: 64, z: 0, distanceTo: () => 3 } },
          12: { id: 12, type: 'player', username: '[伙伴] 肥鱼', uuid: '00000000-0000-3000-8000-000000000012', isValid: true, position: { x: 2, y: 64, z: 0, distanceTo: () => 2 } },
        },
        entity: { id: 1, position: { x: 0, y: 64, z: 0 }, height: 1.8 },
        game: { dimension: 'minecraft:overworld' },
        experience: { level: 18 },
        time: { timeOfDay: 1000 },
        _client: Object.assign(new EventEmitter(), { state: 'play' }),
        registry: { itemsByName: {}, blocksByName: {}, entitiesByName: {} },
        world: {},
      });
      (world as any).bridge = { bot, connectionState: { ready: true } };
      (world as any).hookBotEvents(bot);

      // Citizens2 UUIDv2, §/· formatted, and [伙伴] NPCs are always filtered in both join & playerObservations
      bot.players['QuestGuard'] = { username: 'QuestGuard', uuid: '11111111-1111-2111-8111-111111111111' };
      bot.emit('playerJoined', { username: 'QuestGuard', uuid: '11111111-1111-2111-8111-111111111111' });
      bot.players['[伙伴] 肥鱼'] = { username: '[伙伴] 肥鱼', uuid: '00000000-0000-3000-8000-000000000012' };
      bot.emit('playerJoined', { username: '[伙伴] 肥鱼', uuid: '00000000-0000-3000-8000-000000000012' });
      expect((world as any).resolveOnlineAccounts(bot)).toEqual([]);
      (world as any).playerProximityTick(bot);
      expect(emitted).toHaveLength(0);

      // On generic offline Paper servers, a real persistent Chinese player (>1.5s) IS recognized
      bot.players['小鱼朋友'] = { username: '小鱼朋友', uuid: '00000000-0000-3000-8000-000000000099' };
      bot.emit('playerJoined', { username: '小鱼朋友', uuid: '00000000-0000-3000-8000-000000000099' });
      vi.advanceTimersByTime(1600);
      expect((world as any).resolveOnlineAccounts(bot)).toEqual(['小鱼朋友']);
      expect(emitted.map(e => e.type)).toEqual(['minecraft.enter']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps generic viewerChatPacket neutral on Paper servers and delegates companion classification to extension hook', () => {
    // Without a server extension hook, generic Paper system lines are NEVER mislabeled as [伙伴]
    const serverBroadcast = viewerChatPacket({ toString: () => '<Server> Restarting soon' }, 'system');
    expect(serverBroadcast).toEqual({ kind: 'system', text: '<Server> Restarting soon' });
    const vipChat = viewerChatPacket({ toString: () => '<[VIP] Alice> hi' }, 'system');
    expect(vipChat).toEqual({ kind: 'system', text: '<[VIP] Alice> hi' });
    const genericMc = viewerChatPacket({ toString: () => 'MC_TRAVEL target=spawn' }, 'system');
    expect(genericMc).toBeNull();

    // With an extension classifySystem hook (e.g. Qiandengji maid bridge), companion chat & QD_ suppression work cleanly
    const hook = (text: string) => {
      if (text.startsWith('QD_MAID ')) return 'suppress' as const;
      if (text === '<肥鱼> 欢迎回来！') {
        return { kind: 'chat' as const, sender: '肥鱼', body: '欢迎回来！', text: '[伙伴] 肥鱼: 欢迎回来！', senderKind: 'companion' as const };
      }
      return null;
    };
    const identity = { players: {}, self: 'ag_CorMy', classifySystem: hook };
    expect(viewerChatPacket({ toString: () => 'QD_MAID {"schemaVersion":1}' }, 'system', undefined, identity)).toBeNull();
    expect(viewerChatPacket({ toString: () => '<肥鱼> 欢迎回来！' }, 'system', undefined, identity)).toEqual({
      kind: 'chat',
      sender: '肥鱼',
      body: '欢迎回来！',
      text: '[伙伴] 肥鱼: 欢迎回来！',
      senderKind: 'companion',
    });
  });
});
