import {afterEach, expect, it} from 'vitest';
import {methodHarness} from './method-harness.ts';
import {MinecraftChatProvenance} from '../src/chat-provenance.ts';
import {isPrivateEcho,notePlayerLine} from '../core/private-echo.ts';
import {viewerMessageKind,viewerChatPacket} from '../core/modern-viewer.ts';
const players={ag_CorMy:{username:'ag_CorMy',uuid:'uuid-cormy'},Witness:{username:'Witness',uuid:'uuid-self'},Jojo:{username:'Jojo',uuid:'uuid-jojo'}};
const rigs:ReturnType<typeof methodHarness>[]=[];
afterEach(()=>rigs.splice(0).forEach(r=>r.close()));
it.each(['1.20.6','1.21.1'])('classifies server-system plugin sentences end to end on %s',async version=>{
  const r=methodHarness(version);rigs.push(r);
  Object.assign(r.bot,{players,username:'Witness'});
  (r.world as any).hookMessageEvents(r.bot);
  const incoming={toString:()=> 'ag_CorMy whispers to you: 铜有消息吗？'};
  r.bot.emit('message',incoming,'system',null);
  r.bot.emit('chat','ag_CorMy','铜有消息吗？','',incoming);
  await Promise.resolve();
  expect(r.host.events).toHaveLength(1);
  expect(r.host.events[0]).toMatchObject({senderKey:'ag_CorMy',meta:{channel:'private',uname:'ag_CorMy'},text:'[MC 私聊] ag_CorMy: 铜有消息吗？'});
  const outgoing={toString:()=> 'You whisper to ag_CorMy: 收到，马上来。'};
  r.bot.emit('message',outgoing,'system',null);
  r.bot.emit('chat','ag_CorMy','收到，马上来。','',outgoing);
  await Promise.resolve();
  expect(r.host.events).toHaveLength(2);
  expect(r.host.events[1]).toMatchObject({senderKey:'Witness',meta:{direction:'outgoing',channel:'private',recipient:'ag_CorMy',uname:'Witness'}});
  expect(r.host.pushOpts[1]).toMatchObject({deliver:false});
});
it.each(['◆黑铁 [Agent] ','[Agent] ','[Agent]','◆黑铁',''])('recognizes plain chat prefixes %j with online-list evidence',prefix=>{
  const p=new MinecraftChatProvenance(),message={toString:()=>prefix+'ag_CorMy whispers to you: hello'};
  p.observe(message,'system');
  expect(p.incomingWhisper(message,players)).toMatchObject({username:'ag_CorMy',message:'hello',identity:{identityEvidence:'player-list-format',senderUuid:'uuid-cormy'}});
});
it('does not invent UUID evidence for a direct plugin event or an online-list entry without a UUID',()=>{
  const p=new MinecraftChatProvenance(),message={toString:()=> 'ag_CorMy whispers to you: hello'};
  expect(p.identify('ag_CorMy',message,players)).toEqual({chatTransport:'unknown',identityEvidence:'explicit-chat-event'});
  p.observe(message,'system');
  expect(p.incomingWhisper(message,{ag_CorMy:{username:'ag_CorMy'}})?.identity).toEqual({chatTransport:'system',identityEvidence:'player-list-format'});
});
it.each(['<Jojo> You whisper to ag_CorMy: quoted','Jojo: You whisper to ag_CorMy: quoted','Jojo:You whisper to ag_CorMy: quoted','You whisper to Unknown: hi'])('does not accept ambiguous outgoing text %s',text=>{
  const p=new MinecraftChatProvenance(),message={toString:()=>text};p.observe(message,'system');
  expect(p.outgoingWhisper(message,players,'Witness')).toBeNull();
});
it('keeps an untyped player chat packet public even when its display text matches the sender',()=>{
  const p=new MinecraftChatProvenance(),message={toString:()=> 'ag_CorMy whispers to you: public quote'};
  p.observe(message,'chat','uuid-cormy');
  expect(p.incomingWhisper(message,players)).toBeNull();
  expect(p.publicChat(message,players)).toMatchObject({username:'ag_CorMy'});
});
it('keeps a mismatched UUID from overriding identity on plain chat',()=>{
  const p=new MinecraftChatProvenance(),message={toString:()=> 'ag_CorMy whispers to you: forged'};
  p.observe(message,'chat','uuid-jojo');expect(p.incomingWhisper(message,players)).toBeNull();
  const out={toString:()=> 'You whisper to ag_CorMy: forged'};
  p.observe(out,'chat','uuid-jojo');expect(p.outgoingWhisper(out,players,'Witness')).toBeNull();
  const quote={toString:()=> 'Jojo:ag_CorMy whispers to you: forged'};
  p.observe(quote,'chat');expect(p.incomingWhisper(quote,players)).toBeNull();
});
it.each([undefined,'chat.type.text'])('classifies plain plugin text consistently in the viewer (%s)',translate=>{
  const incoming={translate,toString:()=> '[Agent] ag_CorMy whispers to you: hello'};
  const identity={players:players as never,self:'Witness',uuid:'uuid-self'};
  expect(viewerMessageKind(incoming,'system',undefined,identity)).toBe('whisper');
  const outgoing={translate,toString:()=> 'You whisper to ag_CorMy: hello'};
  expect(viewerMessageKind(outgoing,'system',undefined,identity)).toBeNull();
});
it('archives a canonical outgoing echo without translation arguments without delivering it as a reply prompt',async()=>{
  const r=methodHarness();rigs.push(r);Object.assign(r.bot,{players,username:'Witness'});
  (r.world as any).hookMessageEvents(r.bot);
  r.bot.emit('message',{translate:'commands.message.display.outgoing',toString:()=> 'outgoing localized echo'},'system');
  await Promise.resolve();
  expect(r.host.events).toHaveLength(1);
  expect(r.host.events[0]).toMatchObject({senderKey:'Witness',meta:{outgoing:true,channel:'private'}});
  expect(r.host.pushOpts[0]).toMatchObject({deliver:false});
});

it('adds the packet speaker to a raw content-only public message',()=>{
  const message={toString:()=>'你好'},players={Fishy:{username:'Fishy',uuid:'uuid-fishy'}};
  expect(viewerChatPacket(message,'chat',undefined,{self:'Cormy',sender:'uuid-fishy',players:players as never}))
    .toMatchObject({kind:'chat',sender:'Fishy',body:'你好',text:'<Fishy> 你好'});
  expect(viewerChatPacket(message,'system',undefined,{self:'Cormy',sender:'uuid-fishy',players:players as never}))
    .toEqual({kind:'system',text:'你好'});
});

it('does not leak an unattributed private echo to the fallback or the independent viewer socket',async()=>{
  const r=methodHarness('1.21.1');rigs.push(r);
  Object.assign(r.bot,{players,username:'Witness'});
  const w=r.world as any;
  w.hookMessageEvents(r.bot);
  const body='只有本人会看到这段',message={toString:()=>body};
  const view={connection:r.bot,players:players as never,self:'Witness',uuid:'uuid-self'};
  expect(()=>w.dispatchServerChat('/msg Jojo '+body,()=>{throw Error('unsent')})).toThrow();
  expect(viewerMessageKind(message,'chat',undefined,view)).toBe('chat');
  w.dispatchServerChat('/msg Jojo '+body,()=>{});
  expect(viewerMessageKind(message,'chat',undefined,view)).toBeNull();
  const raw={...message,translate:'%s',with:[body]};
  expect(viewerMessageKind(raw,'chat',undefined,view)).toBeNull();
  expect(viewerMessageKind(raw,'chat',undefined,{...view,sender:'uuid-jojo'})).toBe('chat');
  r.bot.emit('message',message,'chat',null);
  await Promise.resolve();
  expect(r.host.events.filter(e=>e.type==='minecraft.chat')).toHaveLength(0);
  expect(r.host.events.filter(e=>e.type==='minecraft.chat.sent')).toHaveLength(1);
  expect(viewerMessageKind(message,'chat',undefined,view)).toBeNull();
  expect(viewerMessageKind(message,'chat',undefined,{...view,sender:'uuid-jojo'})).toBe('chat');
  expect(viewerMessageKind(message,'chat',undefined,{...view,connection:{}})).toBe('chat');
  expect(viewerMessageKind(message,'system',undefined,view)).toBe('system');
  w.dispatchServerChat(body,()=>{});
  expect(viewerMessageKind(message,'chat',undefined,view)).toBe('chat');
});
it('an echo guard only covers exact, recent and unattributed lines',()=>{
  const connection={},msg={toString:()=> '我在村口'};
  notePlayerLine(connection,'private','我在村口',100);
  expect(isPrivateEcho(connection,msg,'chat',null,undefined,99)).toBe(false);
  expect(isPrivateEcho(connection,msg,'chat',null,undefined,2601)).toBe(false);
  expect(isPrivateEcho(connection,msg,'chat',null,undefined,200)).toBe(true);
  expect(isPrivateEcho(connection,{...msg,with:['User']},'chat',null,undefined,200)).toBe(false);
  expect(isPrivateEcho(connection,{toString:()=> '在村口'},'chat',null,undefined,200)).toBe(false);
});

it.each([4,{chatType:4}])('preserves a registry-scoped outgoing type without username decoration %j',async type=>{
  const r=methodHarness('1.21.1');rigs.push(r);
  const bot=r.bot as any;
  Object.assign(bot,{players,username:'Witness',registry:{...bot.registry,chatFormattingById:{
    4:{name:'minecraft:msg_command_outgoing'},5:{name:'minecraft:chat'}
  }}});
  const w=r.world as any;
  w.hookMessageEvents(bot);
  const view={players:players as never,self:'Witness'};
  const sent={toString:()=> 'body only',translate:'%s',with:['body only']};
  bot._client.emit('playerChat',{type});
  bot.emit('message',sent,'chat',null);
  expect(viewerMessageKind(sent,'chat',undefined,view)).toBeNull();
  await Promise.resolve();
  expect(r.host.events.filter(e=>e.type==='minecraft.chat')).toHaveLength(0);
  const fresh={...sent};
  bot._client.emit('playerChat',{type:5});
  bot.emit('message',fresh,'chat',null);
  expect(viewerMessageKind(fresh,'chat',undefined,view)).toBe('chat');
  bot._client.emit('playerChat',{type});
  await Promise.resolve();
  const unrelated={...sent};
  bot.emit('message',unrelated,'chat',null);
  expect(viewerMessageKind(unrelated,'chat',undefined,view)).toBe('chat');
});
