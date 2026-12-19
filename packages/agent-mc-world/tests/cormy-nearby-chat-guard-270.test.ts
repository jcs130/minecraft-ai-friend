import { afterEach, describe, expect, it, vi } from 'vitest';
import { Vec3 } from 'vec3';
import { installWorldIdentity } from '../core/world-scope.ts';
import { methodHarness } from './method-harness.ts';

const rigs: ReturnType<typeof methodHarness>[] = [];
afterEach(() => {
  for (const h of rigs.splice(0)) h.close();
  vi.useRealTimers();
});

describe('270 closure regressions: nearby-only chat distant-addressee guard & accurate soloPublicNote', () => {
  it('blocks nearby-only public chat addressed to a distant online player by account or roster nickname without consuming cooldown, while allowing nearby players, shouts, and whispers', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-19T12:00:00Z'));
    const h = methodHarness('1.21.1');
    rigs.push(h);
    const w = h.world as any;
    const bot = h.bot as any;
    const detach = installWorldIdentity(bot);
    try {
      const sentLines: string[] = [];
      bot.chat = vi.fn((line: string) => { sentLines.push(line); });
      bot._client.state = 'play';
      w.bridge.connectionState = { active: true, ready: true, protocolState: 'play' };
      bot._client.emit('respawn', { worldName: 'minecraft:overworld' });
      bot.entity.position = new Vec3(0, 64, 0);

      const kiritoUuid = '11111111-2222-3333-4444-555555555555';
      bot.players = {
        ...bot.players,
        Kirito: { username: 'Kirito', uuid: kiritoUuid },
        Al: { username: 'Al', uuid: '22222222-2222-3333-4444-555555555555' },
      };
      w.socialRoster.setProfile(w.socialScope(), {
        account: 'Kirito',
        uuid: kiritoUuid,
        aliases: ['桐人'],
        relation: '挚友',
      });

      // Configure server-policy nearby default (48 blocks), `!` shout = server
      w.extensionChatAudience = (text: string) => (
        text.startsWith('!')
          ? { channel: 'shout', scope: 'server', source: 'server-policy' }
          : { channel: 'nearby', scope: 'same-world-range', radius: 48, source: 'server-policy' }
      );

      const mcChat = w.tools().find((t: any) => t.name === 'mc_chat')!.handler;

      // 1. Distant online player addressed by verified nickname ("桐人，...") -> rejected pre-dispatch!
      const resAlias = await mcChat(
        { text: '桐人，我在去试炼集合区的路上，要不要一起？' },
        { role: 'main', log: h.host.log, callId: 'call-1' },
      );
      expect(resAlias.failed).toBe(true);
      expect(resAlias.data?.code).toBe('NEARBY_RECIPIENT_OUT_OF_RANGE');
      expect(resAlias.data?.recipient).toBe('Kirito');
      expect(resAlias.meta?.chatDelivery?.dispatchStarted).toBe(false);
      expect(resAlias.text).toContain('附近 48 格');
      expect(resAlias.text).toContain('to:"Kirito"');
      expect(sentLines).toHaveLength(0);

      // 2. Distant online player addressed without punctuation ("桐人要不要一起") -> also rejected!
      const resNoPunct = await mcChat(
        { text: '桐人要不要一起去试炼塔？' },
        { role: 'main', log: h.host.log, callId: 'call-2' },
      );
      expect(resNoPunct.failed).toBe(true);
      expect(resNoPunct.data?.recipient).toBe('Kirito');
      expect(sentLines).toHaveLength(0);

      // 3. ASCII prefix non-boundary ("Also let's explore" while player "Al" is online) -> NOT falsely blocked!
      const resNonMatch = await mcChat(
        { text: 'Also let us check this flower hill!' },
        { role: 'main', log: h.host.log, callId: 'call-3' },
      );
      expect(resNonMatch.failed).toBeUndefined();
      expect(sentLines).toHaveLength(1);
      // Accurate nearby-only soloPublicNote (never claims distant players can still hear it)
      expect(resNonMatch.text).toContain('当前默认频道仅限同世界附近范围，远处玩家收不到');
      expect(resNonMatch.text).not.toContain('远处仍可能收到消息');

      // 4. Explicit whisper to:"Kirito" immediately succeeds (cooldown was NOT burned on private channel)
      const resWhisper = await mcChat(
        { to: 'Kirito', text: '桐人，我在去试炼集合区的路上，要不要一起？' },
        { role: 'main', log: h.host.log, callId: 'call-4' },
      );
      expect(resWhisper.failed).toBeUndefined();
      expect(sentLines.at(-1)).toBe('/msg Kirito 桐人，我在去试炼集合区的路上，要不要一起？');

      // 5. Explicit server shout ("!桐人，...") passes nearby guard (audience is shout, not nearby)
      vi.advanceTimersByTime(65_000);
      const resShout = await mcChat(
        { text: '!桐人，试炼塔集合啦' },
        { role: 'main', log: h.host.log, callId: 'call-5' },
      );
      expect(resShout.failed, resShout.text).toBeUndefined();
      expect(sentLines.at(-1)).toBe('!桐人，试炼塔集合啦');

      // 6. When Kirito IS physically nearby (within 48 blocks), nearby chat passes cleanly
      vi.advanceTimersByTime(65_000);
      bot.entities[501] = {
        id: 501,
        type: 'player',
        username: 'Kirito',
        isValid: true,
        position: new Vec3(12, 64, 8),
      };
      const resNearby = await mcChat(
        { text: '桐人，看到你啦！' },
        { role: 'main', log: h.host.log, callId: 'call-6' },
      );
      expect(resNearby.failed, resNearby.text).toBeUndefined();
      expect(sentLines.at(-1)).toBe('桐人，看到你啦！');
    } finally {
      detach();
    }
  });
});
