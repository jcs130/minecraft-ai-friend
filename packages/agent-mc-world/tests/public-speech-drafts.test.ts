import { afterEach, expect, it, vi } from 'vitest';
import { methodHarness } from './method-harness.ts';
import { PublicSpeechDrafts } from '../core/public-speech-drafts.ts';

const voiceId = '10000000-0000-4000-8000-000000000001';
const text = 'Alex，来第1层集合！';

it('offers a short non-sliding disclosure break only on repeated public retries across turns', async () => {
  const r = await setup();
  await r.send(text);
  r.clock.mockReturnValue(r.now + 5_000);
  const one = await r.send(text);
  expect(one.data?.code).toBe('CHAT_DUPLICATE');
  expect(one.data).toHaveProperty('unsolicitedDraft',true);
  expect(one.data).not.toHaveProperty('unsolicitedQuietUntil');
  r.clock.mockReturnValue(r.now + 6_000);
  const two = await r.send(text);
  expect(two.data).toMatchObject({code:'CHAT_DUPLICATE', unsolicitedQuietUntil:r.now+21_000});
  r.clock.mockReturnValue(r.now + 13_000);
  expect((await r.send(text)).data?.unsolicitedQuietUntil).toBe(r.now+21_000);
  expect(r.said).toHaveLength(1);
  const drafts = new PublicSpeechDrafts();
  drafts.duplicateRestUntil(text, 10, 7000);
  expect(drafts.duplicateRestUntil(text, 20, 7000)).toBe(7020);
  drafts.input(50);
  expect(drafts.duplicateRestUntil(text, 60, 7000)).toBeUndefined();
  expect(drafts.duplicateRestUntil('different', 70, 7000)).toBeUndefined();
});
const fixtures: ReturnType<typeof methodHarness>[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const fixture of fixtures.splice(0)) fixture.close();
});

async function setup() {
  const fixture = methodHarness('1.21.1');
  fixtures.push(fixture);
  const { bot, host } = fixture;
  const world = fixture.world as any;
  world.bridge.connectionState = { ready: true, phase: 'ready', protocolState: 'play' };
  Object.assign(bot, { username: 'Agent', players: { Agent: { username: 'Agent' }, Alex: { username: 'Alex' } } });
  world.hookMessageEvents(bot);
  const tools = fixture.world.tools();
  const call = (tool: string, args: Record<string, unknown>) =>
    tools.find(t => t.name === tool)!.handler(args, { role: 'test', log: host.log, callId: tool });
  await call('mc_policy', { chatListen: 'mentioned' });
  vi.spyOn(world, 'hasAnyNearbyPlayer').mockReturnValue(true);
  const voice = vi.spyOn(world.proximityVoice, 'call').mockResolvedValue({
    text: 'accepted', data: { requestId: voiceId, game: { state: 'accepted' } },
  });
  const send = (line: string, extra = {}) => call('mc_chat', { text: line, ...extra });
  const speak = (line: string, extra = {}) => call('mc_voice', { action: 'speak', text: line, ...extra });
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  return { ...fixture, world, voice, call, send, speak, now, clock };
}

it('ends the rate-limited draft on both channels without muting other people or changed facts', async () => {
  const r = await setup();
  await r.send('一起去探险吗？');
  r.clock.mockReturnValue(r.now + 20_000);
  expect(await r.send(text)).toMatchObject({ data: { code: 'PUBLIC_CHAT_SUPPRESSED', reason: 'spacing' } });
  r.clock.mockReturnValue(r.now + 22_000);
  for (const args of [{}, { requestId: voiceId }]) {
    expect(await r.speak('Alex,来第1层集合。', args)).toMatchObject({
      failed: true, data: { code: 'CHAT_RATE_LIMITED', sent: false, terminal: true, retryable: false },
    });
  }
  expect(r.voice).not.toHaveBeenCalled();
  await r.speak('Alex，来第2层集合！');
  await r.speak('Blair，来第1层集合！');
  await r.speak('Alex，别来第1层集合！');
  expect(r.voice).toHaveBeenCalledTimes(3);
  r.clock.mockReturnValue(r.now + 60_000);
  await r.speak(text);
  expect(r.voice).toHaveBeenCalledTimes(4);
  expect(r.said).toEqual(['一起去探险吗？']);
});

it('accepts a fresh nearby question, ignoring bystanders, private traffic, stale or replayed utterances', async () => {
  const r = await setup();
  const incoming = (messageId: string, observedAt: number, replyEligibility = 'eligible') =>
    r.world.recordIncomingChatBinding({ bot: r.bot, channel: 'nearby', address: 'none',
      speaker: 'Alex', messageId, observedAt, replyEligibility });
  incoming('old', r.now);
  await r.send('去公会吗？');
  r.clock.mockReturnValue(r.now + 12_000);
  await r.send(text);
  r.clock.mockReturnValue(r.now + 13_000);
  incoming('old', Date.now());
  incoming('other', Date.now(), 'bystander');
  incoming('stale', r.now + 1_000);
  r.world.noteDirectChatAddress('Alex', 'private');
  expect(await r.speak(text)).toMatchObject({ data: { code: 'CHAT_RATE_LIMITED' } });
  incoming('next', Date.now());
  await r.speak(text);
  expect(r.voice).toHaveBeenCalledTimes(1);
});

it('reuses a public SVC send past the fast-path window but does not carry it into a new conversation', async () => {
  const r = await setup();
  vi.spyOn(r.world, 'useNativeSpeech').mockReturnValue(true);
  const audio = { requestId: voiceId, chatId: 'chat-1', state: 'uploading', at: new Date(r.now).toISOString() };
  vi.spyOn(r.world.simpleVoiceChat, 'publicChat').mockReturnValue(voiceId);
  const recent = vi.spyOn(r.world.simpleVoiceChat, 'recentPublicChatSpeech').mockReturnValue(audio);
  await r.send(text);
  expect(await r.speak(text)).toMatchObject({ data: { status: 'reused-public-speech', requestId: voiceId } });
  r.clock.mockReturnValue(r.now + 9_000);
  recent.mockReturnValue(undefined);
  expect(await r.speak(text)).toMatchObject({ data: { code: 'CHAT_DUPLICATE', requestId: voiceId } });
  expect(r.voice).not.toHaveBeenCalled();
  recent.mockReturnValue(audio);
  r.world.noteDirectChatAddress('Alex', 'public');
  await r.speak(text);
  expect(r.voice).toHaveBeenCalledTimes(1);
});

it('prevents voice to public text races and keeps private replies, voice status and upload independent', async () => {
  const r = await setup();
  let release!: (result: unknown) => void;
  r.voice.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  const first = r.speak(text);
  expect(await r.send(text)).toMatchObject({ data: { code: 'CHAT_DUPLICATE', sent: false } });
  release({ text: 'ok', data: { game: { state: 'accepted' }, requestId: voiceId } });
  await first;
  expect(await r.send(text)).toMatchObject({ data: { code: 'CHAT_DUPLICATE' } });
  await r.call('mc_voice', { action: 'status', requestId: voiceId });
  await r.call('mc_voice', { action: 'upload', text, audio_handle: 'blob:test' });
  expect(r.voice).toHaveBeenCalledTimes(3);
  expect(await r.send(text, { to: 'Alex' })).toMatchObject({ meta: { chatDelivery: { channel: 'private' } } });
  expect(r.said).toHaveLength(1);
});

it('does not treat a failed voice admission as delivery and discards draft ownership on world reset', async () => {
  const r = await setup();
  r.voice.mockResolvedValueOnce({ text: 'offline', failed: true });
  await r.speak(text);
  expect(await r.send(text)).toMatchObject({ meta: { chatDelivery: { status: 'sent' } } });
  r.clock.mockReturnValue(r.now + 15_000);
  await r.send('去钓鱼吗？');
  r.world.resetPublicChatContext();
  await r.speak('去钓鱼吗？');
  expect(r.voice).toHaveBeenCalledTimes(2);
});

it('keeps later attempts isolated from old failures, late admissions and unrelated IDs', () => {
  const drafts = new PublicSpeechDrafts();
  const old = drafts.speech(text, 'voice');
  drafts.input(old.at + 1);
  drafts.speech(text, 'svc', 'next');
  drafts.settle(text, old, undefined);
  drafts.failed('voice', 'next');
  drafts.failed('svc', 'other');
  expect(drafts.find(text)?.requestId).toBe('next');
  drafts.failed('svc', 'next');
  expect(drafts.find(text)).toBeUndefined();
});

it('suppresses the next minute-spaced unsolicited duplicate without extending the deadline or hiding a new input', () => {
  const drafts = new PublicSpeechDrafts();
  expect(drafts.duplicateRestUntil(text, 1_000, 180_000)).toBeUndefined();
  expect(drafts.duplicateRestUntil(text,61_000,119_000)).toBe(131_000);
  expect(drafts.duplicateRestUntil(text,70_000,110_000)).toBe(131_000);
  expect(drafts.duplicateRestUntil(text,121_000,59_000)).toBe(131_000);
  drafts.input(122_000);
  expect(drafts.duplicateRestUntil(text,123_000,57_000)).toBeUndefined();
});

it('counts alternating paraphrases of the same rejected public invite without changing the delivery decision', async () => {
  const r = await setup();
  const sent = 'Alex，要不要一起过来河边码头坐小船，我在岸上等你？';
  await r.send(sent);
  r.clock.mockReturnValue(r.now + 5_000);
  const one = await r.send('Alex，要不要一起过来河边码头坐小船？');
  expect(one.data).toMatchObject({ code: 'CHAT_DUPLICATE', sent: false, terminal: true });
  expect(one.data).not.toHaveProperty('unsolicitedQuietUntil');
  r.clock.mockReturnValue(r.now + 11_000);
  const two = await r.send('Alex，要不要一起过来河边码头坐小船，我带了吃的！');
  expect(two.data).toMatchObject({ code: 'CHAT_DUPLICATE', unsolicitedQuietUntil: r.now + 26_000 });
  expect(two.data).not.toHaveProperty('draftKey');
  r.clock.mockReturnValue(r.now + 14_000);
  expect((await r.send(sent)).data?.unsolicitedQuietUntil).toBe(r.now + 26_000);
  expect(r.said).toEqual([sent]);
  r.world.noteDirectChatAddress('Alex', 'public', r.now + 15_000);
  r.clock.mockReturnValue(r.now + 17_000);
  expect((await r.send(sent)).data).not.toHaveProperty('unsolicitedQuietUntil');
});

it('does not combine the first retries of different public messages or include private drafts', async () => {
  const r = await setup();
  const a = 'Alex，晚上一起去看看村庄的烟花好吗？';
  const b = 'Blair，你有多余的甘蔗可以换绿宝石吗？';
  await r.send(a);
  r.clock.mockReturnValue(r.now + 92_000);
  await r.send(b);
  expect(r.said).toEqual([a,b]);
  for (const [i,line] of [a,b].entries()) {
    r.clock.mockReturnValue(r.now + 100_000 + 1_000*i);
    const reply = await r.send(line);
    expect(reply.data?.code).toBe('CHAT_DUPLICATE');
    expect(reply.data).not.toHaveProperty('unsolicitedQuietUntil');
  }
  r.world.recordOutboundChatSent({channel:'private', text:b, to:'Alex'}, r.now + 105_000);
  const pm = r.world.outboundChatCooldown('/msg Alex '+b, r.now + 110_000);
  expect(pm?.dedup).toBe(true);
  expect(pm).not.toHaveProperty('draftKey');
});

it('applies the same verified assembly boundary to direct, private and deferred chat without spending chat credit', async()=>{
  const r = await setup();
  const need = {attempt:'assembly',label:'team',confirmed:2,required:2,slots:[1],invite:'ask',
    expiresAt:r.now+30_000,participationReady:false,verify:'检查到场名单'};
  const check=vi.spyOn(r.world,'extensionGoalRequirement').mockReturnValue(need);
  const claim='Alex，集合平台人齐了，来开第2层！';
  const send=vi.fn();
  const reject={failed:true, data:{code:'GROUP_ARRIVAL_UNVERIFIED',sent:false,retryable:false,terminal:true}};
  for (const extra of [{}, {to:'Alex'}]) {
    expect(await r.send(claim,extra)).toMatchObject({...reject,meta:{chatDelivery:{dispatchStarted:false}}});
  }
  expect(()=>r.world.dispatchServerChat(claim,send)).toThrow('未核实共同到场');
  expect(r.world.proximityVoice.options.speechRejection(claim)).toMatchObject(reject);
  expect(r.said).toHaveLength(0);
  expect(send).not.toHaveBeenCalled();
  check.mockClear();
  expect(r.world.proximityVoice.options.speechRejection('人齐了就走')).toBeUndefined();
  expect(r.world.proximityVoice.options.speechRejection('我到啦')).toBeUndefined();
  expect(check).not.toHaveBeenCalled();
  for (const patch of [{participationReady:true},{participationReady:undefined},{busy:true},{expiresAt:r.now}]) {
    check.mockReturnValue({...need,...patch});
    expect(r.world.proximityVoice.options.speechRejection(claim)).toBeUndefined();
  }
  check.mockReturnValue({...need,participationReady:true});
  expect(await r.send(claim)).toMatchObject({meta:{chatDelivery:{status:'sent'}}});
  expect(r.said).toEqual([claim]);
});

it('keeps a recent sent whisper out of public text, nearby speech and deferred dispatch after unrelated input',async()=>{
  const r=await setup();
  const line='我这会儿还在整理仓库，先不跟去了，你们路上注意安全呀。';
  const echo='嗨！我还在整理仓库，先不跟去了，你路上注意安全呀。';
  expect(await r.send(line,{to:'Alex'})).toMatchObject({meta:{chatDelivery:{channel:'private',status:'sent'}}});
  r.clock.mockReturnValue(r.now+6_000);
  r.world.publicSpeechDrafts.input(r.now+5_000);
  const stop={data:{status:'noop',code:'PRIVATE_REPLY_REUSE',sent:false,terminal:true,retryable:false}};
  expect(await r.speak(echo)).toMatchObject(stop);
  expect(await r.speak(line,{requestId:voiceId})).toMatchObject(stop);
  expect(await r.send(line,{proactive:true})).toMatchObject({...stop,meta:{chatDelivery:{dispatchStarted:false}}});
  const deliver=vi.fn();
  expect(()=>r.world.dispatchServerChat(line,deliver,{taskId:1})).toThrow('私聊');
  expect(deliver).not.toHaveBeenCalled();
  expect(r.said).toHaveLength(1);
  expect(r.voice).not.toHaveBeenCalled();
  await r.speak('嗨，欢迎回来！');
  expect(r.voice).toHaveBeenCalledTimes(1);
  r.world.resetPublicChatContext();
  await r.speak(line);
  expect(r.voice).toHaveBeenCalledTimes(2);
});

it('does not slide the whisper window on repeated checks or shadow short common replies',()=>{
  const d=new PublicSpeechDrafts(), line='等我查完旧矿道的回程，再来找你一起看日落';
  d.privateSent('快跑！',0);
  d.privateSent(line,10);
  expect(d.privateRepeat('快跑',10)).toBe(false);
  expect(d.privateRepeat('我现在正去矿道的另一边，帮你看看缺的木板',100)).toBe(false);
  expect(d.privateRepeat('看看这句：'+line,60_009)).toBe(true);
  expect(d.privateRepeat(line,60_010)).toBe(false);
  expect(JSON.stringify(d)).not.toContain(line);
});

it('does not claim an unsent whisper or allow it to suppress new speech',async()=>{
  const r=await setup();
  const line='我打算沿着这里的河岸继续寻找村庄。';
  expect(()=>r.world.dispatchServerChat('/msg Alex '+line,()=>{throw new Error('offline');})).toThrow('offline');
  await r.speak(line);
  expect(r.voice).toHaveBeenCalledOnce();
});
