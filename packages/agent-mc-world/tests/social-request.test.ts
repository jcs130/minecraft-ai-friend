import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Bot } from 'mineflayer';
import { afterEach, expect, it, vi } from 'vitest';
import { Vec3 } from 'vec3';
import { MINECRAFT_DEFAULTS } from '../core/config.ts';
import { MinecraftWorld } from '../core/world.ts';
import { gameChatAddress } from '../core/game-chat-lane.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { sameSpokenTurn, socialIntent } from '../core/social-request.ts';
import { declinesInvitation } from '../core/social-invitations.ts';
import { classifyWake } from '../src/client/context-budget.ts';
import { MinecraftAgentClient, MINECRAFT_CLIENT_DEFAULTS, compactFacts, nullLogger, visibleCompanions } from '../src/client/index.ts';
import { methodHarness } from './method-harness.ts';

const self = 'ag_Traveler', peer = 'Companion', uuid = randomUUID();
const body = '你好呀 ag_Traveler！我在赶公会晋升考试，缺木料中～';
const transcript = '你好呀 a j travel or，我在赶公会晋升考试缺木料中。';
const rigs: ReturnType<typeof methodHarness>[] = [];
afterEach(() => { rigs.splice(0).forEach(r => r.close()); vi.restoreAllMocks(); });

function fixture() {
  const cfg = { ...structuredClone(MINECRAFT_DEFAULTS),
    simpleVoiceChat:{ enabled: true, officialJar: '', javaPath: '', compatibilityVersion: 20,
      publicChatArtifactUrl: 'http://127.0.0.1:18431' } };
  const r = methodHarness('1.21.1', () => new MinecraftWorld({ cfg, botName: self }));
  rigs.push(r);
  const world = r.world as any;
  world.bridge.connectionState = { ready:true, phase:'ready', protocolState:'play' };
  const other = { id: 7, type:'player', username:peer, uuid, isValid:true, position: new Vec3(4.5,64,0.5) };
  const bot=Object.assign(r.bot,{username:self,world:{...r.bot.world,raycast:()=>null},entities:{7:other}, players:{
    [self]:{username:self,uuid:randomUUID(),entity:r.bot.entity},
    [peer]:{username:peer,uuid,entity:other},
    Third:{username:'Third',uuid:randomUUID()},
  }});
  installWorldIdentity(r.bot as unknown as Bot);
  r.bot._client.emit('login',{worldName:'minecraft:overworld'});
  world.hookMessageEvents(r.bot);
  const tool = world.tools().find((t:any) => t.name === 'mc_chat');
  const call = (args:Record<string,unknown>) => tool.handler(args,{role:'test',log:r.host.log,callId:randomUUID()});
  const send = (id:string) => call({text:'需要多少？',replyToMessageId:id});
  const whisper = (text:string) => {
    const packet={translate:'commands.message.display.incoming',with:[{toString:()=>peer},{toString:()=>text}],
      toString:()=>peer+' whispers to you: '+text};
    r.bot.emit('message',packet,'chat',uuid);
    return r.host.events.filter(e=>e.type==='minecraft.chat').at(-1)!;
  };
  const incoming = async (text = body, nearby = false, at = Date.now()) => {
    const origin = { uuid, name:peer, displayName:peer, observedAt:at, world:'minecraft:overworld', worldUuid:randomUUID(), position:other.position };
    const packet = {translate:'chat.type.text',with:[peer,text],toString:()=>'<'+peer+'> '+text,
      ...(nearby?{unsigned:{json:{text:'',insertion:'qiandengji:nearby:'+JSON.stringify(origin)},toString:()=>text}}:{})};
    r.bot.emit('message',packet,'chat',uuid);
    r.bot.emit('chat',peer,text,'',packet);
    await Promise.resolve();
    return r.host.events.filter(e => e.type==='minecraft.chat').at(-1)!;
  };
  const voice = (text:string) => {
    let live:any;
    world.simpleVoiceChat = {sync:(ctx:any)=>{live=ctx;},status:()=>({voiceChatDistance:48}),speechUpload:()=>vi.fn(),
      canReplyNearby:()=>true,publicChat:vi.fn(),stop:vi.fn()};
    world.worldTick();
    live.deliver({speaker:live.speaker(uuid),utteranceId:randomUUID(),text,observedAt:new Date(Date.now()).toISOString()});
    return r.host.events.filter(e => e.type==='minecraft.chat').at(-1)!;
  };
  const accept = () => world.tools().find((t:any)=>t.name==='mc_do').handler(
    {steps:[{skill:'goto_player',name:peer}],queue:'append'},{role:'test',log:r.host.log,callId:randomUUID()});
  return {...r, bot, world, incoming, send, call, accept, whisper, voice, other, current:()=>r.world.requestFacts()?.socialRequest};
}

it('recognizes complete greeting vocatives, keeping other addressees and account suffixes out',()=>{
  const who=(s:string)=>gameChatAddress(s,[self],['Third',self+'2']);
  expect(who(body)).toBe('self');
  expect(who('你好呀 @Third！帮我问问 '+self)).toBe('other');
  expect(who('你好呀 '+self+'2！')).toBe('other');
  expect(who('昨天见到了 '+self+'。')).toBe('none');
  expect(sameSpokenTurn(body,transcript)).toBe(true);
  expect(sameSpokenTurn(body,transcript.replace('缺木料','不缺木料'))).toBe(false);
  expect(sameSpokenTurn('你好呀 '+self+'！今晚大家在 Alpha 村门口见面','你好呀 '+self+'！今晚大家在 Beta 村门口见面')).toBe(false);
});

it.each([
  ['要不要来找我','不要来找我','invite'],
  ['需不需要帮忙','不需要帮忙','help'],
  ['能不能来找我','能不能别来找我','invite'],
  ['能不能帮忙','能不能别帮忙','help'],
  ['用不用过来','不用过来了','invite'],
])('distinguishes %s from %s before projecting an intent',(question,withdrawal,intent)=>{
  expect(declinesInvitation(question)).toBe(false);
  expect(socialIntent(question)).toBe(intent);
  expect(declinesInvitation(withdrawal)).toBe(true);
  expect(socialIntent(withdrawal)).toBe('address');
});

it.each(['public','private','voice'])('withdraws the same verified peer’s entire pending turn on %s, without a public echo',async channel=>{
  const {world,incoming,whisper,voice,current,other,accept,send,said}=fixture();
  other.position.x=9;
  const first=String((await incoming(self+'，一起出发吗？')).meta?.messageId);
  const id=String((await incoming(self+'，来找我吧！')).meta?.messageId);
  await accept();
  const scope=world.socialScope(), inv=world.socialInvitations.activeFor(scope,peer);
  expect(inv).toMatchObject({sourceMessageId:id,channel:'public',status:'running'});
  const marker='不应出现在公开提示的撤回原话';
  if(channel==='private') expect(whisper('不要过来了，'+marker).meta?.channel).toBe('private');
  else if(channel==='voice') voice(self+'，不要过来了，'+marker);
  else await incoming(self+'，不要过来了，'+marker);
  expect(world.socialInvitations.get(scope,inv.invitationId).status).toBe('cancelled');
  expect(current()).toBeUndefined();
  const facts=world.requestFacts();
  expect(facts.socialQuietUntil).toBeGreaterThan(Date.now());
  expect(facts.text).not.toContain(marker);
  expect(facts.parts.some((p:any)=>p.key==='socialRequest')).toBe(false);
  for (const original of [first,id]) expect((await send(original)).failed).toBe(true);
  expect(said).toEqual([]);
});

it('keeps a fresh public invite over an older whisper and binds the accepted task to the actual public ID',async()=>{
  const {world,incoming,current,whisper,accept,other,call,said}=fixture();
  other.position.x=10;
  whisper('私下打个招呼');
  const id=String((await incoming(self+'，要不要来找我？',true)).meta?.messageId);
  expect(current()?.invitation).toBeUndefined();
  await accept();
  const scope=world.socialScope(), inv=world.socialInvitations.activeFor(scope,peer);
  expect(inv).toMatchObject({sourceMessageId:id,channel:'public',inviterUuid:uuid});
  const ref={invitationId:inv.invitationId,taskReceiptVersion:inv.taskReceiptVersion};
  expect(current()).toMatchObject({messageId:id,invitation:ref,reply:{replyToMessageId:id,...ref}});
  expect(world.requestFacts().partKeys).toContain('commitments');
  expect(world.requestFacts().parts.find((p:any)=>p.key==='commitments').text).toContain(peer);
  await incoming('算了');
  await incoming('Third，别过来！');
  expect(current()?.messageId).toBe(id);
  expect((await call({...current()!.reply,taskReceiptVersion:ref.taskReceiptVersion+1,text:'我在路上'})).failed).toBe(true);
  expect((await call({...current()!.reply,text:'你那边路好走吗？'})).meta.chatDelivery.status).toBe('sent');
  expect(said).toHaveLength(1);
  expect(current()).toBeUndefined();
});

it('never projects private commitments or permits the invitation ID to switch a private reply to public',async()=>{
  const {world,whisper,other,accept,incoming,current,call,said}=fixture();
  other.position.x=8;
  const id=String(whisper('来我这边吧').meta?.messageId);
  await accept();
  const scope=world.socialScope(), inv=world.socialInvitations.activeFor(scope,peer);
  expect(inv).toMatchObject({sourceMessageId:id,channel:'private'});
  expect(world.requestFacts().parts.find((p:any)=>p.key==='commitments')?.text??'').not.toContain(peer);
  await incoming();
  expect(current()?.invitation).toBeUndefined();
  expect((await call({invitationId:inv.invitationId,text:'好的！'})).failed).toBe(true);
  expect((await call({...current()!.reply,invitationId:inv.invitationId,text:'好的！'})).failed).toBe(true);
  expect(said).toEqual([]);
});

it('does not put an original-ID reply on the older invitation retry queue after a terminal throttle',async()=>{
  const {world,incoming,current,other,accept,call,said,bot,host}=fixture();
  await world.tools().find((t:any)=>t.name==='mc_policy').handler({chatListen:'mentioned'},{role:'test',log:host.log});
  other.position.x=10;
  await incoming(self+'，一起去玩吧？');
  await accept();
  const ref=current()!.reply;
  expect(ref.invitationId).toBeTruthy();
  world.lastOutboundMcChatAt=world.lastPublicReplyAt=Date.now();
  world.publicRepliesSinceAddress=1;
  expect((await call({...ref,text:'我们在哪里会面？'})).data).toMatchObject({terminal:true,retryable:false,sent:false});
  expect(current()).toBeUndefined();
  expect(world.socialInvitations.get(world.socialScope(),ref.invitationId).pendingFollowUp).toBeUndefined();
  world.tickSocialInvitations(bot,Date.now()+31_000);
  expect((await call({...ref,text:'再问一下在哪里见面？'})).failed).toBe(true);
  expect(said).toEqual([]);
});

it('rechecks world and player identity for commitments, quiet hints and public reply IDs',async()=>{
  const {world,bot,incoming,current,other,accept,call,said}=fixture();
  other.position.x=10;
  await incoming(self+'，一起去探索吗？');
  await accept();
  const ref=current()!.reply;
  for(const change of [()=>{other.uuid=randomUUID();},()=>{
    other.uuid=uuid;
    bot._client.emit('login',{worldName:'minecraft:the_nether'});
  }]){
    change();
    const facts=world.requestFacts();
    expect(facts.socialRequest).toBeUndefined();
    expect(facts.socialQuietUntil).toBeUndefined();
    expect(facts.parts.find((p:any)=>p.key==='commitments')?.text??'').not.toContain(peer);
    expect((await call({...ref,text:'一起走吗？'})).failed).toBe(true);
  }
  expect(said).toEqual([]);
});

it('never promotes an older unanswered line after the new one settles, even on an unknown send',async()=>{
  const {world,bot,current,incoming,send}=fixture();
  const first=String((await incoming()).meta?.messageId);
  const last=String((await incoming(self+'，我还需要一点石头')).meta?.messageId);
  expect((await send(first)).failed).toBe(true);
  const sendPacket=vi.spyOn(bot,'chat').mockImplementation(()=>{throw Error('unknown');});
  expect((await send(last)).failed).toBe(true);
  expect(current()).toBeUndefined();
  expect(world.requestFacts().socialQuietUntil).toBeGreaterThan(Date.now());
  expect(sendPacket).toHaveBeenCalledTimes(1);
});

it('limits ambient and unverified interference, and expires nearby bystander and self-send quiet hints',async()=>{
  const {world,bot,call,incoming}=fixture();
  const now=Date.now(), clock=vi.spyOn(Date,'now').mockReturnValue(now);
  const quiet=()=>world.requestFacts().socialQuietUntil;
  await incoming('今天要去采石场');
  world.recordIncomingChatBinding({bot,channel:'public',speaker:peer,address:'self',replyEligibility:'eligible',packetUuid:randomUUID()});
  expect(quiet()).toBeUndefined();
  await incoming('你好呀 Third，今天来玩吗？');
  expect(quiet()).toBe(now+10_000);
  clock.mockReturnValue(now+10_000);
  expect(quiet()).toBeUndefined();
  expect((await call({proactive:true,text:'我在河边看到了很漂亮的花！'})).failed).not.toBe(true);
  expect(quiet()).toBe(now+130_000);
  clock.mockReturnValue(now+130_000);
  expect(quiet()).toBeUndefined();
});

it.each([false,true])('projects a verified text turn, archives the SVC echo once and consumes the bound reply (nearby=%s)',async nearby=>{
  const {current,incoming,voice,send,world,said}=fixture();
  const event=await incoming(body,nearby);
  const messageId=String(event.meta?.messageId);
  expect(event.meta).toMatchObject({address:'self',replyEligibility:'eligible',channel:nearby?'nearby':'public'});
  expect(current()).toMatchObject({messageId,text:body,intent:'help',speaker:peer,source:nearby?'nearby-text':'public-chat',
    channel:'public',nearby:true,distanceBlocks:4,reply:{replyToMessageId:messageId}});
  expect(current()!.expiresAt-current()!.observedAt).toBe(120_000);
  expect(world.requestFacts().parts.find((part:any)=>part.key==='socialRequest').text).toContain(messageId);
  vi.spyOn(Date,'now').mockReturnValue(Date.now()+7000);
  const echo=voice(transcript);
  expect(echo.meta).toMatchObject({duplicateOfMessageId:messageId,archiveOnly:true,source:'simple-voice-chat/asr'});
  expect(classifyWake(echo).wake).toBe(false);
  expect(current()?.messageId).toBe(messageId);
  expect((await send(messageId)).meta.chatDelivery.status).toBe('sent');
  expect(current()).toBeUndefined();
  expect(world.requestFacts().parts.some((part:any)=>part.key==='socialRequest')).toBe(false);
  expect((await send(messageId)).failed).toBe(true);
  expect(said).toHaveLength(1);
});

it('does not promote ambient or third-party turns, expired origins, disabled public replies or changed identity',async()=>{
  const {world,current,incoming,send,bot}=fixture();
  expect(current()).toBeUndefined();
  for (const text of ['缺资源，谁有？','你好呀 Third！一起去找 '+self]){
    await incoming(text);expect(current()).toBeUndefined();
  }
  await incoming(body,true,Date.now()-120001);expect(current()).toBeUndefined();
  world.cfg.serverSafety={publicChat:false};
  await incoming();expect(current()).toBeUndefined();
  world.cfg.serverSafety.publicChat=true;
  const id=String((await incoming(self+'，一起去找村庄吗？')).meta?.messageId);
  expect(current()?.intent).toBe('invite');
  bot.players[peer].uuid=randomUUID();
  expect(current()).toBeUndefined();
  expect((await send(id)).failed).toBe(true);
});

it('never turns a transport exception into a new suggestion or retries it as speech', async()=>{
  const {bot,incoming,current,send,voice}=fixture();
  const id=String((await incoming()).meta?.messageId);
  const dispatch=vi.spyOn(bot,'chat').mockImplementation(()=>{throw Error('unknown delivery');});
  expect((await send(id)).failed).toBe(true);
  expect(current()).toBeUndefined();
  expect(voice(transcript).meta?.duplicateOfMessageId).toBe(id);
  expect((await send(id)).failed).toBe(true);
  expect(dispatch).toHaveBeenCalledTimes(1);
});

it('keeps a verified direct greeting over ambient classification, never overriding a known third-party addressee',async()=>{
  const {world,host,incoming,current}=fixture();
  const policy=world.tools().find((t:any)=>t.name==='mc_policy');
  await policy.handler({chatListen:'mentioned'},{role:'test',log:host.log});
  const classify=vi.fn().mockResolvedValue({route:'ignore',deliveryTier:'piggyback_advisory',advisoryKind:'ambient',
    confidence:1,probability:1,adviceSuffix:'旁听提示',source:'fallback'});
  Object.assign(host,{classifyMinecraftChat:classify});
  await incoming();
  await world.chatClassifierQueue;
  const event=host.events.filter(e=>e.type==='minecraft.chat').at(-1)!;
  expect(classify).toHaveBeenCalled();
  expect(current()?.messageId).toBe(event.meta?.messageId);
  expect(event.text).not.toContain('旁听提示');
  expect(classifyWake(event).category).toBe('mention');
  const id=current()?.messageId;
  classify.mockResolvedValue({route:'ignore',deliveryTier:'piggyback_advisory',advisoryKind:'ambient',
    confidence:1,probability:1,repliedToOtherPlayer:true,source:'fallback'});
  await incoming(self+'，你在吗');
  await world.chatClassifierQueue;
  expect(host.events.filter(e=>e.type==='minecraft.chat').at(-1)?.meta?.replyEligibility).toBe('bystander');
  expect(current()?.messageId).toBe(id);
});

it('keeps the original voice turn when the same verified text arrives later, but not for a distinct reply',async()=>{
  const {voice,incoming,current}=fixture();
  const spoken=voice(body);
  expect(spoken.meta?.replyEligibility).toBe('eligible');
  const text=await incoming();
  expect(text.meta).toMatchObject({archiveOnly:true,duplicateOfMessageId:spoken.meta?.messageId});
  expect(current()).toBeUndefined();
  await incoming(self+'，一起散步吗？');
  expect(current()?.intent).toBe('invite');
});

it('carries the ID through SDK status, currentFacts and short model context; cached authority expires',async()=>{
  const {world,incoming}=fixture();
  const id=String((await incoming()).meta?.messageId);
  const sample=world.requestFacts();
  const dataDir=await mkdtemp(join(tmpdir(),'social-request-'));
  let ready=true;
  const client=new MinecraftAgentClient({dataDir,log:nullLogger(),
    cfg:{...structuredClone(MINECRAFT_CLIENT_DEFAULTS),host:'fixture.invalid',username:self}},{
    id:'fixture',tools:()=>[],envPromptVars:()=>null,async start(){},async stop(){},
    connectionReadiness:()=>({ready,phase:ready?'ready':'reconnecting'}),requestFacts:()=>sample,
  });
  try{
    await client.connect();
    expect(client.status().facts?.socialRequest?.messageId).toBe(id);
    const facts=client.currentFacts();
    expect(facts.socialRequest?.reply).toEqual({replyToMessageId:id});
    const view=compactFacts({...facts,observation:{inventory:'x'.repeat(8000)}});
    expect(JSON.stringify(view).slice(0,320)).toContain(id);
    expect(view).not.toHaveProperty('part:socialRequest');
    ready=false;
    expect(client.currentFacts()).not.toHaveProperty('socialRequest');
    expect(compactFacts(client.currentFacts())).not.toHaveProperty('socialRequest');
    ready=true;
    vi.spyOn(Date,'now').mockReturnValue(sample.socialRequest.expiresAt);
    expect(client.status().facts?.socialRequest).toBeUndefined();
    expect(compactFacts(client.currentFacts())).not.toHaveProperty('socialRequest');
  }finally{
    await client.disconnect();
    await rm(dataDir,{recursive:true,force:true,maxRetries:3});
  }
});

it('uses the visible live player and the original online UUID before suggesting a companion', async () => {
  const {world,bot,other,incoming}=fixture();
  await incoming();
  const peers=()=>visibleCompanions(world.requestFacts(),[peer],Date.now());
  expect(peers()).toMatchObject([{name:peer,id:other.id}]);
  const prior=bot.players[peer].uuid;
  bot.players[peer].uuid=randomUUID();
  expect(peers()).toEqual([]);
  bot.players[peer].uuid=prior;
  other.isValid=false;
  expect(peers()).toEqual([]);
  other.isValid=true;
  vi.spyOn(world,'isExtensionNpcPlayer').mockReturnValue(true);
  expect(peers()).toEqual([]);
});
