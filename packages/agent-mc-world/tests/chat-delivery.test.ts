import { expect, it, vi } from 'vitest';
import { configureChatDedup, noteChatInput } from '../core/chat-dedup.ts';
import { chatDeliveryMessage } from '../core/chat-delivery.ts';
import { minecraftCommunicationEvent, type EventEnvelope } from '../src/contracts/index.ts';
import { methodHarness } from './method-harness.ts';
import { Executor, type ChatDispatchContext } from '../core/executor.ts';
import type { Bot } from 'mineflayer';

it('pairs voice with attested nearby text without replacing body waits or clearing system evidence',()=>{
  const r=methodHarness('1.21.1'),world=r.world as any;
  try{
    world.bridge.connectionState={ready:true};
    Object.assign(world,{extensionChatAudience:()=>({channel:'nearby',scope:'same-world-range',radius:48,source:'server-policy'})});
    world.recentSystemMessages.set('native-reply',{at:1});world.serverActionWait.noteUse([1,2,3]);world.serverActionWait.noteFeedback('请等待 8 秒');
    const delivery=world.sendNearbyVoiceText('等我一下。','voice-id');
    expect(delivery).toMatchObject({voiceRequestId:'voice-id',text:'等我一下。',audience:{channel:'nearby'}});
    expect(world.recentSystemMessages.has('native-reply')).toBe(true);expect(world.serverActionWait.blockReason([1,2,3])).toContain('8');
    for(const scope of [undefined,{channel:'shout',scope:'server'},{channel:'server-default',scope:'server'}]){
      world.extensionChatAudience=()=>scope;expect(()=>world.sendNearbyVoiceText('不得全服广播','other')).toThrow(/NEARBY_ROUTE/);
    }
    expect(r.said).toEqual(['等我一下。']);
  }finally{r.close();}
});

it('separates public/vanilla private messages from commands and authentication', () => {
  expect(chatDeliveryMessage(' hello ')).toEqual({ channel: 'public', text: 'hello' });
  expect(chatDeliveryMessage('/tell Alex hello')).toEqual({ channel: 'private', to: 'Alex', text: 'hello' });
  for (const command of ['/login private-fixture', '/register private-fixture', '/mycli status', '/help', ''])
    expect(chatDeliveryMessage(command)).toBeNull();
});

it('sends the dedicated public and private chat without taking a held body queue', async () => {
  const r = methodHarness('1.21.1');
  try {
    const tool = r.world.tools().find(t => t.name === 'mc_chat')!;
    const ctx = { role: 'test', log: r.host.log, callId: 'chat-direct' };
    const bridge = Reflect.get(r.world, 'bridge');
    bridge.connectionState = { ready: false };
    expect(await tool.handler({ text: '早上好' }, ctx)).toMatchObject({ failed: true,
      meta: { chatDelivery: { status: 'rejected', dispatchStarted: false } } });
    bridge.connectionState.ready = true;
    const hold = r.exec.pauseForExternal('navigation owner');
    const before = r.exec.status().hold;
    expect(await tool.handler({ text: '早上好' }, ctx)).toMatchObject({ meta: { chatDelivery: { channel: 'public', callId: 'chat-direct' } } });
    expect(await tool.handler({ text: '/help 是游戏命令', to: 'Alex' }, ctx)).toMatchObject({ meta: { chatDelivery: { channel: 'private', to: 'Alex' } } });
    expect(await tool.handler({ text: '/say 不应该发送' }, ctx)).toMatchObject({ failed: true });
    expect(await tool.handler({ text: 'hi', to: 'Alex another' }, ctx)).toMatchObject({ failed: true });
    expect(r.said).toEqual(['早上好', '/msg Alex /help 是游戏命令']);
    expect(r.exec.status().hold).toEqual(before);
    r.exec.resumeAfterExternal(hold);
  } finally { r.close(); }
});

it('reopens listen-all whisper turns only for the recipient who replies', async () => {
  const r = methodHarness('1.21.11');
  try {
    const bridge = Reflect.get(r.world, 'bridge');
    bridge.connectionState = { ready: true };
    configureChatDedup(bridge.bot, () => 120_000);
    const tool = r.world.tools().find(t => t.name === 'mc_chat')!;
    const send = (text: string, to: string) => tool.handler({ text, to }, { role: 'test', log: r.host.log });
    await send('门装好了', 'Alex');
    await send('谢谢你', 'Alex');
    await send('营地见', 'Sam');
    noteChatInput(bridge.bot, 'Sam', true);
    noteChatInput(bridge.bot, 'Alex', false);
    expect(await send('太棒了', 'Alex')).toMatchObject({ failed: true, data: { sent: false, terminal: true, retryable: false } });
    expect(r.said).toHaveLength(3);
    noteChatInput(bridge.bot, 'alex', true);
    await send('门口有台阶', 'Alex');
    expect(r.said).toHaveLength(4);
  } finally { r.close(); }
});

it('keeps local presence distinct from public delivery and host playback', async () => {
  const r = methodHarness('1.21.1');
  const start = Date.now(), clock = vi.spyOn(Date, 'now').mockReturnValue(start);
  try {
    const bridge = Reflect.get(r.world, 'bridge');
    bridge.connectionState = { ready: true };
    const bot = bridge.bot;
    const tool = r.world.tools().find(t => t.name === 'mc_chat')!;
    const send = (text: string, to?: string) => tool.handler({ text, to }, { role: 'test', log: r.host.log });
    const hint = '暂未观测到其他玩家';
    expect(await send('早上好')).toMatchObject({ text: expect.stringContaining(hint) });
    expect(await send('你好', 'Alex')).toMatchObject({ text: expect.not.stringContaining(hint) });
    bot.entities[42] = { type: 'player', username: 'Alex', position: bot.entity.position.offset(48, 0, 0) };
    clock.mockReturnValue(start + 3_999);
    expect(await send('跟上我吧')).toMatchObject({ failed: true, data: { sent: false, reason: 'burst' } });
    clock.mockReturnValue(start + 4_000);
    expect(await send('一起走吗')).toMatchObject({ text: expect.not.stringContaining(hint),
      meta: { chatDelivery: { status: 'sent', channel: 'public' } } });
    // The third unsolicited public turn remains terminal after burst spacing
    // has elapsed, until the first public send ages out of the 120s window.
    clock.mockReturnValue(start + 119_999);
    expect(await send('要再问一次吗')).toMatchObject({ failed: true, data: { sent: false, terminal: true, retryable: false } });
    expect(r.said).toHaveLength(3);
    clock.mockReturnValue(start + 120_000);
    bot.entities[42].position.x += 1;
    expect(await send('到村庄了')).toMatchObject({ text: expect.stringContaining(hint) });
    expect(r.said).toHaveLength(4);
  } finally { clock.mockRestore(); r.close(); }
});

it('relays nearby transcripts with identity and timing, and keeps transport receipts distinct', () => {
  const event: EventEnvelope = { cursor: 1, type: 'minecraft.chat', ts: '2026-11-30T01:02:03Z', source: 'minecraft',
    origin: 'external', senderKey: 'Alex', text: '[MC 附近语音] Alex: 你好', trigger: 'flush',
    meta: { channel: 'nearby-voice', senderUuid: 'actor-id', utteranceId: 'voice-id', transcript: true,
      chatBody: '你好', observedAt: '2026-11-30T01:02:01Z', deliveryWorldKey: 'realm:overworld', ignoreMe: 'not evidence' } };
  expect(minecraftCommunicationEvent(event)).toMatchObject({ kind: 'incoming', trigger: 'flush', meta: {
    senderUuid: 'actor-id', utteranceId: 'voice-id', transcript: true, chatBody: '你好', deliveryWorldKey: 'realm:overworld' } });
  expect(minecraftCommunicationEvent(event)?.meta).not.toHaveProperty('ignoreMe');
  for (const patch of [{ channel: 'system' }, { outgoing: true }, { direction: 'outgoing' }])
    expect(minecraftCommunicationEvent({ ...event, meta: { ...event.meta, ...patch } })).toBeUndefined();
  expect(minecraftCommunicationEvent({ ...event, contextDelivery: 'archive-only' })).toBeUndefined();
  expect(minecraftCommunicationEvent({ ...event, type: 'minecraft.voice',
    meta: { svcPublicSpeech: { requestId: 'same-voice-id', state: 'sent', recipientHeard: 'unknown' } } }))
    .toMatchObject({ kind: 'voice-receipt', origin: 'internal', meta: { transport: 'simple-voice-chat',
      receipt: { requestId: 'same-voice-id', state: 'sent', recipientHeard: 'unknown' } } });
});

it('keeps an unknown server default unknown and publishes adapter routing evidence without widening the send', async()=>{
  const r=methodHarness('1.21.1');
  try{
    const tool=r.world.tools().find(t=>t.name==='mc_do')!;
    await tool.handler({steps:[{skill:'chat',text:'hello'}]},{role:'test',log:r.host.log});
    const unknown=r.host.events.find(e=>e.type==='minecraft.chat.sent')!;
    expect(unknown.text).toContain('服务器默认聊天频道');expect(unknown.meta?.chatDelivery).not.toHaveProperty('audience');
    Object.assign(r.world,{extensionChatAudience:()=>({channel:'nearby',scope:'same-world-range',radius:48,source:'server-policy'})});
    const result=await tool.handler({steps:[{skill:'chat',text:'@Alex hello'}]},{role:'test',log:r.host.log});
    expect(result).toMatchObject({meta:{chatDelivery:{text:'@Alex hello',audience:{channel:'nearby',radius:48}}}});
    expect(r.said).toEqual(['hello','@Alex hello']);
    expect(r.host.events.filter(e=>e.type==='minecraft.chat.sent').at(-1)?.meta).toMatchObject({chatChannel:'nearby',chatRadius:48});
  }finally{r.close();}
});

it('returns and emits one logical-send receipt only after the chat transport call succeeds', async () => {
  const r = methodHarness('1.21.1');
  try {
    const text = '一句较长的逻辑回复。'.repeat(20);
    const result = await r.world.tools().find(t => t.name === 'mc_do')!.handler({ steps: [{ skill: 'chat', text }] },
      { role: 'test', callId: 'reply-call', log: r.host.log });
    expect(result).toMatchObject({ meta: { chatDelivery: { protocol: 'agent-mc/chat-delivery/v1',
      status: 'sent', channel: 'public', text, callId: 'reply-call', boundary: 'client-transport', recipientRead: 'unknown' } } });
    const events = r.host.events.filter(e => e.type === 'minecraft.chat.sent');
    expect(events).toHaveLength(1);
    expect(events[0].meta).toMatchObject({ outgoing: true, direction: 'outgoing', chatDelivery: { text } });
    expect(r.host.pushOpts[r.host.events.indexOf(events[0])]).toMatchObject({ trigger: 'piggyback' });
    expect(r.said).toEqual([text]);
  } finally { r.close(); }
});

it('does not emit a successful receipt when the actual transport throws', async () => {
  const r = methodHarness('1.21.1');
  try {
    r.bot.chat = () => { throw Error('socket closed'); };
    const result = await r.world.tools().find(t => t.name === 'mc_do')!.handler({ steps: [{ skill: 'chat', text: 'hello' }] },
      { role: 'test', log: r.host.log });
    expect(result).toMatchObject({ failed: true });
    expect(r.host.events.filter(e => e.type === 'minecraft.chat.sent')).toHaveLength(0);
  } finally { r.close(); }
});

it('keeps private recipient/body separate and does not describe the send as recipient acknowledgment', async () => {
  const r = methodHarness('1.21.1');
  try {
    const result = await r.world.tools().find(t => t.name === 'mc_do')!.handler({ steps: [{ skill: 'chat', text: '/tell Alex hello' }] },
      { role: 'test', log: r.host.log });
    expect(result).toMatchObject({ meta: { chatDelivery: { channel: 'private', to: 'Alex', text: 'hello', recipientRead: 'unknown' } } });
  } finally { r.close(); }
});

it('emits queued chat delivery at the actual step, with the same public task execution identity', async () => {
  const r = methodHarness('1.21.1');
  const world = r.world as unknown as { dispatchServerChat(text: string, send: () => void, context?: ChatDispatchContext): unknown;
    onTaskReport: ConstructorParameters<typeof Executor>[0]['report'] };
  const exec = new Executor({ getBot: () => r.bot as unknown as Bot, nextId: () => 42, log: r.host.log,
    report: report => world.onTaskReport(report), chatDispatch: (text, send, context) => { world.dispatchServerChat(text, send, context); } });
  r.exec.shutdown(); Object.assign(r.world, { executor: exec });
  try {
    const hold = exec.pauseForExternal('test owner');
    const result = await r.world.tools().find(t => t.name === 'mc_do')!.handler({ queue: 'append', steps: [
      { skill: 'chat', text: '第一句' }, { skill: 'chat', text: '第二句' }] }, { role: 'test', log: r.host.log });
    expect(result).toMatchObject({ execution: { terminal: false, id: expect.stringMatching(/:42$/) } });
    expect(r.said).toEqual([]); expect(r.host.events.filter(e => e.type === 'minecraft.chat.sent')).toHaveLength(0);
    exec.resumeAfterExternal(hold);
    const until = Date.now() + 1500;
    while (r.said.length < 2 && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 10));
    expect(r.said).toEqual(['第一句', '第二句']);
    const events = r.host.events.filter(e => e.type === 'minecraft.chat.sent');
    expect(events.map(e => (e.meta?.chatDelivery as { stepIndex: number }).stepIndex)).toEqual([0, 1]);
    for (const event of events) expect(event.meta).toMatchObject({ chatDelivery: {
      taskExecutionId: (result as { execution: { id: string } }).execution.id, status: 'sent' } });
  } finally { exec.shutdown(); r.close(); }
});
