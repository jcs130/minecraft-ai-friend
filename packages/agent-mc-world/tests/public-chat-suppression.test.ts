import { expect, it, vi } from 'vitest';
import { methodHarness } from './method-harness.ts';

async function setup() {
  const r = methodHarness('1.21.1');
  const world = r.world as any;
  world.bridge.connectionState = { ready: true, phase: 'ready', protocolState: 'play' };
  Object.assign(r.bot, { username: 'Agent', players: {
    Agent: { username: 'Agent', uuid: 'u-self' },
    Alex: { username: 'Alex', uuid: 'u-alex' },
  } });
  world.hookMessageEvents(r.bot);
  const tools = r.world.tools();
  const ctx = { role: 'test', log: r.host.log, callId: 'public-chat' };
  await tools.find(t => t.name === 'mc_policy')!.handler({ chatListen: 'mentioned' }, ctx);
  const chat = tools.find(t => t.name === 'mc_chat')!;
  return { ...r, world, send: (text: string, args = {}) => chat.handler({ text, ...args }, ctx) };
}

function suppressed(result: unknown, reason: 'burst' | 'spacing' | 'quota') {
  expect(result).toMatchObject({
    text: expect.stringMatching(/^\[游戏聊天\] 触发防刷屏频率限制，本次未发出/),
    failed: true,
    data: { code: 'PUBLIC_CHAT_SUPPRESSED', status: 'noop', reason,
      sent: false, terminal: true, retryable: false, goal_completed: false },
    meta: { chatDelivery: { protocol: 'agent-mc/chat-delivery/v1', status: 'rejected', dispatchStarted: false } },
  });
  expect(result).not.toHaveProperty('retryAfterMs');
  expect(result).not.toHaveProperty('execution');
}

it('ends unsolicited public drafts without dispatch, side effects or extending the cooldown', async () => {
  const r = await setup();
  const start = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
  try {
    await r.send('我去找些木头');
    clock.mockReturnValue(start + 1_000);
    suppressed(await r.send('天要暗了'), 'burst');
    clock.mockReturnValue(start + 89_000);
    const quiet = await r.send('一起搭个棚子吧', { proactive: true });
    suppressed(quiet, 'spacing');
    expect(quiet).toHaveProperty('data.unsolicitedQuietUntil',start+90_000);
    clock.mockReturnValue(start + 90_000);
    await r.send('屋顶用深板岩');
    clock.mockReturnValue(start + 180_000);
    await r.send('这里插个路标');
    clock.mockReturnValue(start + 270_000);
    const priorEvents = r.host.events.length;
    for (const text of ['先回去做饭', '去看日落吧', '有谁想钓鱼？']) suppressed(await r.send(text), 'quota');
    expect(r.host.events.length).toBe(priorEvents);
    expect(r.said).toEqual(['我去找些木头', '屋顶用深板岩', '这里插个路标']);
    r.bot.emit('chat', 'Alex', '@Agent 你在哪', '', { toString: () => '<Alex> @Agent 你在哪' });
    expect(await r.send('我在码头边')).toMatchObject({ meta: { chatDelivery: { status: 'sent', channel: 'public' } } });
    expect(r.said.at(-1)).toBe('我在码头边');
  } finally {
    clock.mockRestore();
    r.close();
  }
});

it('keeps real rejections and private cooldowns separate from public suppression', async () => {
  const r = await setup();
  try {
    await r.send('谁带了面包？');
    const whisper = await r.send('我看到了', { to: 'Alex' });
    expect(whisper).toMatchObject({ failed: true, meta: { chatDelivery: { dispatchStarted: false } } });
    expect(whisper).not.toHaveProperty('data.code', 'PUBLIC_CHAT_SUPPRESSED');
    r.world.bridge.connectionState.ready = false;
    const offline = await r.send('准备出门');
    expect(offline).toMatchObject({ failed: true, meta: { chatDelivery: { dispatchStarted: false } } });
    expect(offline).not.toHaveProperty('data.code', 'PUBLIC_CHAT_SUPPRESSED');
    expect(r.said).toEqual(['谁带了面包？']);
  } finally { r.close(); }
});

it('a companion caption permits one addressed reply, not a public invitation to someone else', async () => {
  const r=await setup();
  const start=Date.now(),clock=vi.spyOn(Date,'now').mockReturnValue(start);
  try {
    await r.send('我在码头这里');
    clock.mockReturnValue(start+10_000);
    r.world.noteNamedReplyOpportunity('伙伴甲');
    suppressed(await r.send('Alex，准备集合吗？'), 'spacing');
    expect(await r.send('伙伴甲，收到！')).toMatchObject({meta:{chatDelivery:{status:'sent'}}});
    clock.mockReturnValue(start+22_000);
    suppressed(await r.send('伙伴甲，你还在吗？'), 'spacing');
    r.world.noteDirectChatAddress('Alex','private');
    suppressed(await r.send('有人来集合吗？'), 'spacing');
    expect((await r.send('我在桥头',{to:'Alex'})).failed).not.toBe(true);
  } finally {clock.mockRestore();r.close();}
});

it('two stalled direct drafts pause proactive disclosure, without resending or hiding a real reply', async () => {
  const r=await setup();
  const start=Date.now(),clock=vi.spyOn(Date,'now').mockReturnValue(start);
  try {
    const contact=vi.spyOn(r.world,'noteGoalContact');
    const say=(text:string)=>r.send(text,{to:'Alex',proactive:true});
    expect((await say('你方便来集合点吗？我们一起开第一场')).failed).not.toBe(true);
    expect(contact).toHaveBeenCalledWith('Alex');
    clock.mockReturnValue(start+7_000);
    const once=await say('我在桥头，等你过来');
    expect(once.data).not.toHaveProperty('outreachQuietUntil');
    expect(once.text).toContain('本次未发送');
    expect(once.text).not.toMatch(/还需.*秒/u);
    clock.mockReturnValue(start+12_000);
    const again=await say('先来碰面可以吗');
    expect(again).toMatchObject({failed:true,data:{outreachQuietUntil:start+127_000,terminal:true,retryable:false,sent:false}});
    expect(r.said).toHaveLength(1);
    clock.mockReturnValue(start+30_000);
    expect((await say('那你在哪边？')).data?.outreachQuietUntil).toBe(start+127_000);
    r.world.noteDirectChatAddress('Alex','private');
    expect((await say('明白，我过去')).failed).not.toBe(true);
    expect(r.said).toHaveLength(2);
    expect(contact).toHaveBeenCalledTimes(1);
  } finally {clock.mockRestore();r.close();}
});

it('treats rotating unbound recipients as the same global pause without queuing a message', async () => {
  const r=await setup();
  const start=Date.now(),clock=vi.spyOn(Date,'now').mockReturnValue(start);
  try {
    r.bot.players.Birch={username:'Birch',uuid:'u-birch'};
    r.bot.players.Cedar={username:'Cedar',uuid:'u-cedar'};
    expect((await r.send('一起去北岸吗？',{to:'Alex'})).failed).not.toBe(true);
    clock.mockReturnValue(start+200_000);
    const first=await r.send('来桥边一起出发吗？',{to:'Birch'});
    expect(first).toMatchObject({failed:true,data:{code:'CHAT_RATE_LIMITED',terminal:true,retryable:false,sent:false,goal_completed:false}});
    expect(first.data).not.toHaveProperty('outreachQuietUntil');
    expect(first.text).toContain('未发送');
    expect(first.text).not.toMatch(/还需|\d+ 秒|失败/u);
    clock.mockReturnValue(start+230_000);
    const second=await r.send('可以来山口碰面吗？',{to:'Cedar'});
    expect(second).toMatchObject({failed:true,data:{outreachQuietUntil:start+300_000},
      meta:{chatDelivery:{dispatchStarted:false,status:'rejected'}}});
    expect(r.said).toHaveLength(1);
    r.world.noteDirectChatAddress('Birch','private');
    expect((await r.send('好，我听到了',{to:'Birch'})).failed).not.toBe(true);
    expect(r.said).toHaveLength(2);
    clock.mockReturnValue(start+301_000);
    expect((await r.send('山口集合，方便吗？',{to:'Cedar'})).failed).not.toBe(true);
    expect(r.said).toHaveLength(3);
  } finally {clock.mockRestore();r.close();}
});

it('does not collapse a real incoming conversation into an unsolicited pause', async () => {
  const r=await setup();
  const start=Date.now(),clock=vi.spyOn(Date,'now').mockReturnValue(start);
  try {
    r.bot.players.Birch={username:'Birch',uuid:'u-birch'};
    expect((await r.send('往哪走？',{to:'Alex'})).failed).not.toBe(true);
    clock.mockReturnValue(start+7_000);
    await r.send('一起去北边？',{to:'Birch'});
    r.world.noteDirectChatAddress('Alex','private');
    for (const text of ['南门会面如何','桥上见吗']) {
      const attempt=await r.send(text,{to:'Birch'});
      expect(attempt.data).not.toHaveProperty('outreachQuietUntil');
      expect(attempt.data).toMatchObject({sent:false,retryable:false});
    }
    expect((await r.send('我在河边等你',{to:'Alex'})).failed).not.toBe(true);
    expect(r.said).toHaveLength(2);
  } finally {clock.mockRestore();r.close();}
});

it('discloses the longer public cooldown without blocking private contact or spending a new reply',async()=>{
  const r=await setup();
  const start=Date.now();
  const clock=vi.spyOn(Date,'now').mockReturnValue(start);
  try {
    const first=await r.send('这边种点南瓜');
    expect(first.meta?.draftQuietUntil).toBe(start+4000);
    expect(first.text).toContain('主动公聊间隔尚余约90秒');
    const state=r.world.actionReadiness(start+300);
    expect(state.gates).toContainEqual({tool:'chat',until:start+90_000});
    expect(r.world.unsolicitedPublicSentAt).toEqual([start]);
    clock.mockReturnValue(start+4100);
    const both=await r.send('附近有河吗？',{to:'Alex'});
    expect(both.meta?.chatDelivery).toMatchObject({status:'sent',channel:'private'});
    expect(both.meta?.draftQuietUntil).toBe(start+64100);
    r.world.noteDirectChatAddress('Alex','private',start+4700);
    expect(r.world.recentPublicHold(start+5000)).toBeUndefined();
    clock.mockReturnValue(start+9000);
    expect(await r.send('我看到水了',{to:'Alex'})).not.toHaveProperty('meta.draftQuietUntil');
    expect(r.said).toHaveLength(3);
    const copy=r.world.unsolicitedPublicSentAt.slice();
    expect(r.world.publicDraftWindow(start+700_000)).toBeNull();
    expect(r.world.unsolicitedPublicSentAt).toEqual(copy);
  } finally { clock.mockRestore();r.close(); }
});
