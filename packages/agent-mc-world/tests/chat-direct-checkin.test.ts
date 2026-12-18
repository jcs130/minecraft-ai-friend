import { expect, it, vi } from 'vitest';
import { gameChatAddress } from '../core/game-chat-lane.ts';
import { MinecraftWorld } from '../core/world.ts';
import { MINECRAFT_DEFAULTS } from '../core/config.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { methodHarness } from './method-harness.ts';

const own = ['小橙','OrangeBot'];
const peers = ['小蓝','小橙子'];
it.each(['我先下了','我先下来','在不在','我走了','我先下线啦','在吗？','我先走了~','我回来啦！'])('recognizes a complete conversational turn %s without requiring punctuation', phrase => {
  expect(gameChatAddress('小橙'+phrase, own, peers)).toBe('self');
  expect(gameChatAddress('小蓝'+phrase, own, peers)).toBe('other');
  expect(gameChatAddress('小橙子'+phrase, own, peers)).toBe('other');
  expect(gameChatAddress(phrase, own, peers)).toBe('none');
});

it.each(['小橙我认识','小橙在不在家我不知道','我叫小橙','小橙我走了几步才看到她','小橙子饼很好吃','他说小橙我走了','小橙在不在，我也不知道'])('does not promote an incidental mention: %s', text => {
  expect(gameChatAddress(text, own, peers)).toBe('none');
});

it.each(['all','mentioned','private'])('preserves fast public delivery and opt-out with no visible sender, policy %s', async mode => {
  const r = methodHarness('1.21.1', () => new MinecraftWorld({cfg: structuredClone(MINECRAFT_DEFAULTS)}));
  const uuid = '57068dc6-f29a-4c85-ba0e-cd165c399ec2';
  try {
    const world = r.world as any;
    world.bridge.connectionState = { ready: true, phase: 'ready', protocolState: 'play' };
    Object.assign(r.bot, { username: 'OrangeBot', entities: {}, players: {
      OrangeBot: { username: 'OrangeBot', uuid: '00000000-0000-4000-8000-000000000001' },
      PlayerA: { username: 'PlayerA', uuid },
      PlayerB: { username: 'PlayerB', uuid: '00000000-0000-4000-8000-000000000002' },
    }, chat: vi.fn() });
    vi.spyOn(world.socialRoster, 'selfAliases').mockReturnValue(['小橙']);
    const classify = vi.fn().mockResolvedValue({ route: 'ignore', deliveryTier: 'piggyback_advisory',
      advisoryKind: 'mention_gossip', probability: 1, source: 'system1' });
    const draft = vi.fn().mockResolvedValue(JSON.stringify({kind:'reply',text:'下次见！'}));
    Object.assign(r.host, {classifyMinecraftChat:classify, draftMinecraftChat:draft});
    world.hookMessageEvents(r.bot);
    installWorldIdentity(r.bot);
    r.bot._client.emit('login', {worldName:'minecraft:overworld'});
    world.startGameChat(draft);
    const policy = world.tools().find((t: any) => t.name === 'mc_policy');
    await policy.handler({chatListen:mode}, {role:'test', log:r.host.log});
    const chat = (text: string) => {
      const pkt = {toString: () => '<PlayerA> '+text};
      r.bot.emit('message', pkt, 'chat', uuid);
      r.bot.emit('chat', 'PlayerA', text, '', pkt);
    };
    chat('PlayerB我走了');
    chat('小橙在不在');
    chat('小橙我先下来');
    chat('小橙我走了');
    await world.chatClassifierQueue;
    const rows = r.host.events.filter(e=>e.type==='minecraft.chat');
    expect(rows.slice(-4).map(e=>e.meta?.address)).toEqual(['other','self','self','self']);
    expect(classify).not.toHaveBeenCalled();
    if (mode === 'private') {
      expect(r.host.pushOpts.slice(-4).every(x=>x?.deliver===false)).toBe(true);
      expect(draft).not.toHaveBeenCalled();
    } else {
      await vi.waitFor(()=>expect(r.bot.chat).toHaveBeenCalledOnce(),{timeout:2500});
      expect(r.bot.chat).toHaveBeenCalledWith('下次见！');
      expect(draft).toHaveBeenCalledOnce();
    }
  } finally {r.close();}
});
