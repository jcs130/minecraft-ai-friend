import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { Vec3 } from 'vec3';
import { MINECRAFT_DEFAULTS } from '../core/config.ts';
import { MinecraftWorld } from '../core/world.ts';
import { gameChatAddress } from '../core/game-chat-lane.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { sameSpokenTurn } from '../core/social-request.ts';
import { classifyWake } from '../src/client/context-budget.ts';
import { MinecraftAgentClient, MINECRAFT_CLIENT_DEFAULTS, compactFacts, nullLogger } from '../src/client/index.ts';
import { methodHarness } from './method-harness.ts';

const self = 'ag_Traveler', peer = 'Companion', uuid = randomUUID();
const body = '你好呀 ag_Traveler！我在赶公会晋升考试，缺木料中～';
const transcript = '你好呀 a j travel or，我在赶公会晋升考试缺木料中。';
const rigs: ReturnType<typeof methodHarness>[] = [];
afterEach(() => { rigs.splice(0).forEach(r => r.close()); vi.restoreAllMocks(); });

function fixture() {
  const cfg = structuredClone(MINECRAFT_DEFAULTS);
  cfg.simpleVoiceChat = { enabled: true, officialJar: '', javaPath: '', compatibilityVersion: 20,
    publicChatArtifactUrl: 'http://127.0.0.1:18431' };
  const r = methodHarness('1.21.1', () => new MinecraftWorld({ cfg, botName: self }));
  rigs.push(r);
  const world = r.world as any;
  world.bridge.connectionState = { ready:true, phase:'ready', protocolState:'play' };
  const other = { id: 7, type:'player', username:peer, uuid, isValid:true, position: new Vec3(4.5,64,0.5) };
  Object.assign(r.bot,{username:self,world:{...r.bot.world,raycast:()=>null},entities:{7:other}, players:{
    [self]:{username:self,uuid:randomUUID(),entity:r.bot.entity},
    [peer]:{username:peer,uuid,entity:other},
    Third:{username:'Third',uuid:randomUUID()},
  }});
  installWorldIdentity(r.bot);
  r.bot._client.emit('login',{worldName:'minecraft:overworld'});
  world.hookMessageEvents(r.bot);
  const tool = world.tools().find((t:any) => t.name === 'mc_chat');
  const send = (id:string) => tool.handler({text:'需要多少？',replyToMessageId:id},{role:'test',log:r.host.log,callId:randomUUID()});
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
  return {...r, world, incoming, send, voice, other, current:()=>r.world.requestFacts()?.socialRequest};
}

it('recognizes complete greeting vocatives, keeping other addressees and account suffixes out',()=>{
  const who=(s:string)=>gameChatAddress(s,[self],['Third',self+'2']);
  expect(who(body)).toBe('self');
  expect(who('你好呀 @Third！帮我问问 '+self)).toBe('other');
  expect(who('你好呀 '+self+'2！')).toBe('other');
  expect(who('昨天见到了 '+self+'。')).toBe('none');
  expect(sameSpokenTurn(body,transcript)).toBe(true);
  expect(sameSpokenTurn(body,transcript.replace('缺木料','不缺木料'))).toBe(false);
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
  (bot.players as any)[peer].uuid=randomUUID();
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
