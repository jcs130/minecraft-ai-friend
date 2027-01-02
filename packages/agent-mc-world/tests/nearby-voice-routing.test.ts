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

function createWorldFixture(native = true) {
  const cfg = structuredClone(MINECRAFT_DEFAULTS);
  cfg.simpleVoiceChat = {
    enabled: native,
    officialJar: '',
    javaPath: '',
    compatibilityVersion: 20,
    publicChatArtifactUrl: 'http://127.0.0.1:18431',
  };
  if (!native) cfg.proximityVoice = { enabled: true, audioProducerUrl: '', speechSource: 'server', outputMode: 'game-only' };
  const r = methodHarness('1.21.1', () => new MinecraftWorld({ cfg, botName: '栗子 Marlo' }));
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

  it('routes a companion with a temporary same-name tab entry to nearby voice without player history or private address', () => {
    const { r, world, speakerEntity } = createWorldFixture();
    try {
      Object.assign(speakerEntity, {uuid:UUID_SPEAKER});
      let ctx:any;
      world.simpleVoiceChat={sync:(context:any)=>{ctx=context;},status:()=>({voiceChatDistance:48}),speechUpload:()=>vi.fn(),stop:vi.fn()};
      world.extensionPositionVoiceIdentity=()=>({name:'PlayerOne'});
      world.worldTick();
      const recall=vi.spyOn(world.playerMemory,'recall').mockReturnValue(null);
      const claim=vi.spyOn(world,'receiveGameChat').mockReturnValue(true);
      const speaker=ctx.speaker(UUID_SPEAKER);
      expect(speaker.kind).toBe('companion');
      const say=(id:string)=>ctx.deliver({speaker,utteranceId:id,text:'一起走吗',observedAt:new Date().toISOString()});
      say('voice-actor');
      const index=r.host.events.findIndex(e=>e.type==='minecraft.chat'&&e.meta?.utteranceId==='voice-actor');
      const row=r.host.events[index];
      expect(row.text).toContain('[MC 附近语音] [伙伴] PlayerOne');
      expect(row.text).toContain('mc_voice');
      expect(row.senderKey).toBe('voice:companion:'+UUID_SPEAKER);
      expect(row.meta).toMatchObject({senderKind:'companion',speaker:'PlayerOne',from:'PlayerOne',
        channel:'nearby-voice',replyEligibility:'eligible',chatRouting:{verifiedSpeaker:null}});
      expect(row.meta).not.toHaveProperty('uname');
      expect(r.host.pushOpts[index]?.deliver).not.toBe(false);
      expect(recall).not.toHaveBeenCalled();
      expect(claim).not.toHaveBeenCalled();
      world.extensionPositionVoiceIdentity=()=>undefined;
      say('reassigned-during-asr');
      expect(r.host.events.some(e=>e.meta?.utteranceId==='reassigned-during-asr')).toBe(false);
      world.emit('minecraft.chat','actor',false,{meta:{uname:'PlayerOne',channel:'public',senderKind:'npc'}});
      expect(recall).not.toHaveBeenCalled();
      world.emit('minecraft.chat','human',false,{meta:{uname:'PlayerOne',channel:'public',senderUuid:UUID_SPEAKER}});
      expect(recall).toHaveBeenCalledTimes(1);
      expect(recall).toHaveBeenCalledWith(expect.objectContaining({name:'PlayerOne',uuid:UUID_SPEAKER}),expect.anything());
    } finally { r.close(); }
  });

  it('tracks the real level epoch independently of TCP and keeps player audio available for the viewer',()=>{
    const {r,world}=createWorldFixture();
    try {
      let live:any;
      world.simpleVoiceChat={sync:(ctx:any)=>{live=ctx;},status:()=>({voiceChatDistance:48}),
        speechUpload:()=>vi.fn(),stop:vi.fn()};
      world.worldTick();
      const initial=live.hearingScope();
      expect(initial).toBeTruthy();
      expect(live.speaker(UUID_SPEAKER)?.serverTranscribed).toBeFalsy();
      vi.spyOn(world.proximityVoice,'serverHearingReady').mockReturnValue(true);
      expect(live.speaker(UUID_SPEAKER)).toMatchObject({name:'PlayerOne',serverTranscribed:true});
      world.bridge.connectionState.ready=false;
      expect(live.hearingScope()).toBeNull();
      world.bridge.connectionState.ready=true;
      r.bot._client.emit('respawn',{worldName:'islands:east'});
      expect(live.hearingScope()).not.toBe(initial);
      expect(live.stillCurrent()).toBe(true);
    } finally {r.close();}
  });
  it('recognizes repeated name callouts and common spoken follow-ups in gameChatAddress without false positives', () => {
    const own = ['BotTester', '栗子', 'Marlo', '小.猫'];
    const other = ['PlayerTwo', '斑纹鱼'];
    expect(gameChatAddress('栗子栗子上船上船', own, other)).toBe('self');
    expect(gameChatAddress('栗子 栗子 看这边', own, other)).toBe('self');
    expect(gameChatAddress('栗子上船', own, other)).toBe('self');
    expect(gameChatAddress('栗子听得到吗', own, other)).toBe('self');
    expect(gameChatAddress('栗子听到没', own, other)).toBe('self');
    expect(gameChatAddress('哎栗子你过来', own, other)).toBe('self');
    expect(gameChatAddress('斑纹鱼斑纹鱼你在哪', own, other)).toBe('other');
    expect(gameChatAddress('小猫看我', own, other)).toBe('none');
    expect(gameChatAddress('栗子饼很好吃', own, other)).toBe('none');
    expect(gameChatAddress('栗子栗子饼很好吃', own, other)).toBe('none');
  });

  it('auto-claims 1-on-1 nearby voice into GameChatLane and sends reply through native SVC nearbyReply', async () => {
    const { r, world } = createWorldFixture();
    try {
      const nearbyReplies: Array<{ id: string; text: string; speakerUuid: string }> = [];
      let capturedDeliver: ((row: any) => void) | undefined;
      let capturedSpeaker: ((uuid: string) => any) | undefined;
      world.simpleVoiceChat = {
        sync: (ctx: any) => { capturedDeliver = ctx?.deliver; capturedSpeaker = ctx?.speaker; },
        status: () => ({ voiceChatDistance: 48 }),
        speechUpload: () => vi.fn(),
        canReplyNearby: () => true,
        publicChat: () => undefined,
        nearbyReply: (reply: any, requireSoleNearby: boolean) => {
          nearbyReplies.push({ ...reply, requireSoleNearby });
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
      expect(capturedSpeaker!(UUID_SPEAKER)?.soleNearbyAtStart).toBe(true);

      capturedDeliver!({
        speaker: capturedSpeaker!(UUID_SPEAKER),
        utteranceId: 'utt-1',
        text: '可以听到我说话吗',
        observedAt: new Date().toISOString(),
      });

      await vi.waitFor(() => expect(nearbyReplies).toHaveLength(1), { timeout: 2500 });
      expect(nearbyReplies[0]).toMatchObject({ text: '听得到呀，很清楚！', speakerUuid: UUID_SPEAKER, requireSoleNearby: true });
      expect(draftCalls[0]?.context?.channel).toBe('nearby');
      expect(draftCalls[0]?.instruction).toContain('游戏内附近语音对话');
      const archiveAt = r.host.events.findIndex(e => e.type === 'minecraft.chat' && e.meta?.utteranceId === 'utt-1');
      expect(r.host.pushOpts[archiveAt]?.deliver).toBe(false);
    } finally {
      r.close();
    }
  });

  it('keeps public and private limits separate from nearby voice and suggests voice only for verified direct speech', async () => {
    const { r, world, sentLines } = createWorldFixture();
    try {
      let capturedDeliver: ((row: any) => void) | undefined;
      world.simpleVoiceChat = {
        sync: (ctx: any) => { capturedDeliver = ctx?.deliver; },
        status: () => ({ voiceChatDistance: 48 }),
        speechUpload: () => vi.fn(),
        canReplyNearby: () => true,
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

      capturedDeliver!({
        speaker: { name: 'PlayerOne', uuid: UUID_SPEAKER, soleNearbyAtStart: true },
        utteranceId: 'utt-multi',
        text: '这个工作台是不是你放的呀',
        observedAt: new Date().toISOString(),
      });
      const archivedAt = r.host.events.findIndex(e => e.type === 'minecraft.chat' && e.meta?.utteranceId === 'utt-multi');
      const archived = r.host.events[archivedAt];
      expect(archived?.text).not.toContain('mc_voice');
      expect(archived?.meta?.replyEligibility).toBe('ambiguous');
      expect(r.host.pushOpts[archivedAt]?.deliver).toBe(false);

      capturedDeliver!({
        speaker: { name: 'PlayerOne', uuid: UUID_SPEAKER },
        utteranceId: 'utt-direct',
        text: '栗子，这个工作台是你的吗',
        observedAt: new Date().toISOString(),
      });
      const addressed = r.host.events.find(e => e.type === 'minecraft.chat' && e.meta?.utteranceId === 'utt-direct');
      expect(addressed?.meta?.replyEligibility).toBe('eligible');
      expect(addressed?.text).toContain('mc_voice({action:"speak",text:"..."})');

      const whisperRejected = await mcChat.handler(
        { to: 'PlayerOne', text: '是我放的' },
        { role: 'test', log: r.host.log, callId: 'c-whisper-reject' },
      );
      expect(whisperRejected.failed).toBe(true);
      expect(whisperRejected.text).not.toContain('mc_voice');

      const bound = await mcChat.handler(
        { text: '是我放的', replyToMessageId: 'utt-direct' },
        { role: 'test', log: r.host.log, callId: 'c-channel-mismatch' },
      );
      expect(bound.failed).toBe(true);
      expect(bound.text).toContain('mc_voice({action:"speak",text:"..."})');

      const publicBlocked = await mcChat.handler(
        { text: '是我刚放的呀！' },
        { role: 'test', log: r.host.log, callId: 'c-public-blocked' },
      );
      expect(publicBlocked.failed).toBe(true);
      expect(sentLines).toHaveLength(0);
    } finally {
      r.close();
    }
  });

  it.each(['new bystander','unverified assembly','new private reply'])('withholds an inferred reply on %s during drafting', async (why) => {
    const { r, world } = createWorldFixture();
    try {
      let context: any;
      let finishDraft!: (draft: string) => void;
      const draft = vi.fn(() => new Promise<string>(resolve => { finishDraft = resolve; }));
      const nearbyReply = vi.fn(() => 'req-unused');
      world.simpleVoiceChat = {
        sync: (ctx: any) => { context = ctx; },
        status: () => ({ voiceChatDistance: 48 }),
        speechUpload: () => vi.fn(),
        canReplyNearby: (uuid: string, sole: boolean) => context.nearbySpeaker(uuid, 48, sole),
        nearbyReply,
        stop: vi.fn(),
      };
      Object.assign(r.host, { draftMinecraftChat: draft });
      world.startGameChat(draft);
      world.worldTick();
      context.deliver({
        speaker: context.speaker(UUID_SPEAKER),
        utteranceId: 'utt-presence-change',
        text: '能听到我吗',
        observedAt: new Date().toISOString(),
      });
      await vi.waitFor(() => expect(draft).toHaveBeenCalled(), { timeout: 2500 });
      const arrival = { id: 11, type: 'player', username: 'PlayerTwo', isValid: true, position: new Vec3(6, 64, 0) };
      if (why === 'new bystander') r.bot.players.PlayerTwo = { username: 'PlayerTwo', uuid: UUID_OTHER, entity: arrival };
      else if (why === 'new private reply') world.publicSpeechDrafts.privateSent('我还在等日落，等我回家再告诉你吧。');
      else world.extensionGoalRequirement=()=>({attempt:'test-team',required:2,confirmed:2,participationReady:false,expiresAt:Date.now()+30_000,verify:'check'});
      finishDraft(JSON.stringify({ kind: 'reply', text: why === 'new bystander' ? '听得到' : why === 'new private reply' ? '嘿，我还在等日落，等我回家再告诉你吧！' : '平台人齐了！' }));
      await vi.waitFor(() => expect(r.host.events.some(e => e.type === 'minecraft.chat.intent')).toBe(true));
      expect(nearbyReply).not.toHaveBeenCalled();
      if (why === 'new bystander') expect(r.host.events.find(e => e.type === 'minecraft.chat.intent')?.text).not.toContain('mc_voice');
    } finally {
      r.close();
    }
  });

  it('does not cancel anyone else’s pending voice input when independent speech is only accepted', async () => {
    const { r, world } = createWorldFixture();
    try {
      world.startGameChat(vi.fn());
      const cancel = vi.spyOn(world.gameChat, 'ownerSent');
      vi.spyOn(world.proximityVoice, 'call').mockResolvedValue({ data: { game: { state: 'accepted' } }, text: 'accepted' });
      const mcVoice = world.tools().find((t: any) => t.name === 'mc_voice')!;
      await mcVoice.handler({ action: 'speak', text: '我先看看这边。' }, { role: 'test', log: r.host.log });
      expect(cancel).not.toHaveBeenCalled();
    } finally {
      r.close();
    }
  });

  it('reuses the native public speech request before an identical implicit mc_voice call', async () => {
    const { r, world } = createWorldFixture();
    try {
      const text = '我先看看这边。';
      const requestId = '99999999-9999-4999-8999-000000000001';
      const recent = vi.spyOn(world.simpleVoiceChat, 'recentPublicChatSpeech').mockReturnValue({
        chatId: 'public-1', requestId, state: 'uploading', recipientHeard: 'unknown', at: new Date().toISOString(),
      });
      const voice = vi.spyOn(world.proximityVoice, 'call').mockResolvedValue({ text: 'no match' });
      const mcVoice = world.tools().find((t: any) => t.name === 'mc_voice')!;
      const ctx = { role: 'test', log: r.host.log };
      const result = await mcVoice.handler({ action: 'speak', text }, ctx);
      expect(result.data).toMatchObject({ status: 'reused-public-speech', state: 'uploading', requestId, recipientHeard: 'unknown' });
      expect(result.text).toContain('mc_svc');
      expect(recent).toHaveBeenCalledWith(text);
      expect(voice).not.toHaveBeenCalled();
      await mcVoice.handler({ action: 'speak', text, requestId }, ctx);
      await mcVoice.handler({ action: 'upload', text, audio_handle: 'blob:existing' }, ctx);
      expect(recent).toHaveBeenCalledTimes(1);
      expect(voice).toHaveBeenCalledTimes(2);
    } finally {
      r.close();
    }
  });

  it('offers the installed server voice route only to a verified local addressee', () => {
    const { r, world } = createWorldFixture(false);
    try {
      world.worldTick();
      const speak = (suffix: string, speakerUuid: string, text: string) => {
        const utteranceId = '99999999-9999-4999-8999-' + suffix.padStart(12, '0');
        r.bot._client.emit('custom_payload', { channel: 'mcagent:voice', data: Buffer.concat([
          Buffer.from([1]), Buffer.from(JSON.stringify({ type: 'nearby_voice', speaker: 'PlayerOne', speakerUuid, text, utteranceId })),
        ]) });
        return r.host.events.find(e => e.type === 'minecraft.chat' && e.meta?.utteranceId === utteranceId);
      };
      const spoofed = speak('1', UUID_OTHER, '栗子，你在吗');
      expect(spoofed?.text).not.toContain('mc_voice');
      expect(spoofed?.meta?.senderUuid).toBeUndefined();
      const unattended = speak('2', UUID_SPEAKER, '这里有张桌子');
      expect(unattended?.meta?.replyEligibility).toBe('ambiguous');
      expect(r.host.pushOpts[r.host.events.indexOf(unattended!)]?.deliver).toBe(false);
      const addressed = speak('3', UUID_SPEAKER, '栗子，你在吗');
      expect(addressed?.meta?.replyEligibility).toBe('eligible');
      expect(addressed?.text).toContain('mc_voice({action:"speak",text:"..."})');
    } finally {
      r.close();
    }
  });

  it('hands a nearby goal suggestion to the main loop without a fast model call or outbound voice', async () => {
    const { r, world, sentLines } = createWorldFixture();
    try {
      let capturedDeliver: ((row: any) => void) | undefined;
      const nearbyReply = vi.fn(() => 'req-unused');
      world.simpleVoiceChat = {
        sync: (ctx: any) => { capturedDeliver = ctx?.deliver; },
        status: () => ({ voiceChatDistance: 48 }),
        speechUpload: () => vi.fn(),
        canReplyNearby: () => true,
        publicChat: () => undefined,
        nearbyReply,
        call: vi.fn(),
        stop: vi.fn(),
      };
      const draftChat = vi.fn(async () => JSON.stringify({ kind: 'reply', text: '好呀' }));
      Object.assign(r.host, { draftMinecraftChat: draftChat });
      world.startGameChat(draftChat);
      world.worldTick();

      capturedDeliver!({
        speaker: { name: 'PlayerOne', uuid: UUID_SPEAKER },
        utteranceId: 'utt-handoff',
        text: '栗子，要不你也自己给自己做一个钻石剑吧，用着这个当作一个目标',
        observedAt: new Date().toISOString(),
      });

      await vi.waitFor(() => {
        expect(r.host.events.some(e => e.type === 'minecraft.chat.intent' && e.meta?.channel === 'nearby')).toBe(true);
      }, { timeout: 2500 });
      const handoff = r.host.events.find(e => e.type === 'minecraft.chat.intent' && e.meta?.channel === 'nearby');
      expect(draftChat).not.toHaveBeenCalled();
      expect(nearbyReply).not.toHaveBeenCalled();
      expect(sentLines).toEqual([]);
      expect(handoff?.meta).toMatchObject({ messageId: 'utt-handoff', senderUuid: UUID_SPEAKER, outcome: 'handoff' });
      expect(handoff?.text).toContain('mc_voice({action:"speak",text:"..."})');
      expect(handoff?.text).toContain('勿只用宿主直播播音替代');
    } finally {
      r.close();
    }
  });
});

it('resolves a verified nearby mic request without publishing private conversation or guessing among bystanders', async () => {
  const { r, world, speakerEntity } = createWorldFixture();
  try {
    await world.tools().find((t:any)=>t.name==='mc_policy').handler({chatListen:'all'},{role:'test',log:r.host.log});
    world.hookMessageEvents(r.bot);
    world.canReplyInGameVoice = vi.fn(()=>true);
    const request = (s = '你怎么不开麦说', id = UUID_SPEAKER) =>
      world.publicMicRequest(r.bot,'PlayerOne',id,s,'none');
    expect(request()).toBe(false);
    world.recordIncomingChatBinding({bot:r.bot,speaker:'PlayerOne',packetUuid:UUID_SPEAKER,
      channel:'public',address:'none',replyEligibility:'ambiguous'});
    world.recentOutboundChats.push({channel:'private',to:'playerone',norm:'secret',at:Date.now(),epoch:0});
    expect(request()).toBe(true);
    expect(request('你别开麦了')).toBe(false);
    expect(request('你能开麦吗',UUID_OTHER)).toBe(false);
    expect(world.publicMicRequest(r.bot,'PlayerOne',UUID_SPEAKER,'PlayerTwo 你能开麦吗','other')).toBe(false);
    const msg = {toString:()=>'<PlayerOne> 你怎么不开麦说'};
    r.bot.emit('message',msg,'chat',UUID_SPEAKER);
    r.bot.emit('chat','PlayerOne','你怎么不开麦说','',msg);
    await vi.waitFor(()=>expect(r.host.events.some(e=>e.meta?.requestedReplyChannel==='mc_voice')).toBe(true));
    const event = r.host.events.find(e=>e.meta?.requestedReplyChannel==='mc_voice')!;
    expect(event.text).toContain('mc_voice');
    expect(event.text).not.toContain('secret');
    expect(event.meta).toMatchObject({channel:'public',replyEligibility:'eligible'});
    expect(r.host.pushOpts[r.host.events.indexOf(event)]?.trigger).not.toBe('piggyback');
    Object.assign(r.bot.players,{PlayerTwo:{username:'PlayerTwo',uuid:UUID_OTHER,entity:{...speakerEntity,id:11}}});
    expect(request()).toBe(false);
    speakerEntity.position.set(100,64,0);
    expect(request()).toBe(false);
  } finally { r.close(); }
});
