import { Bridge } from '../core/bridge.ts';
import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SimpleVoiceChatLane } from '../core/simple-voice-chat-lane.ts';
import { SvcViewerAudio } from '../core/svc-viewer-audio.ts';
import type { SimpleVoiceChatOptions } from '../src/simple-voice-chat.ts';
import { withSvcSpeechFloor, type SvcSpeechFloorEvent } from '../core/svc-speech-floor.ts';

const media = vi.hoisted(() => ({ state: vi.fn(), upload: vi.fn(), close: vi.fn(), attach: vi.fn() }));
vi.mock('../src/simple-voice-chat.ts', () => ({
  attachSimpleVoiceChat: (_bot: unknown, options: SimpleVoiceChatOptions) => { media.attach(options); return media; },
  createOfficialOpusCodec: () => ({}),
}));

const url = 'http://127.0.0.1:25280';
const agent = 'example';
const speakerUuid = 'd9fe149f-1775-45a3-8ef9-d5e194235c73';
const config = { url, agent };
const now = () => new Date().toISOString();

function speechWav() {
  const rate = 48_000;
  const n = rate / 5 * 2;
  const wav = Buffer.alloc(44 + n);
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(n, 40);
  return wav;
}

function floorFixture({ grant = true, failAcquire = false } = {}) {
  const rows: { action: string; id: string; secret: string }[] = [];
  const wav = speechWav();
  const events: SvcSpeechFloorEvent[] = [];
  let granted = grant;
  let existingLease: string | undefined;
  let synthesis = 0;
  vi.stubGlobal('fetch', vi.fn(async (input: URL | string, req: RequestInit) => {
    const endpoint = new URL(input);
    const payload = JSON.parse(String(req.body));
    if (endpoint.pathname === '/api/voice-artifacts') {
      synthesis++;
      return new Response(new Uint8Array(wav), { headers: { 'x-voice-artifact-id': payload.requestId } });
    }
    const action = endpoint.pathname.split('/').at(-1)!;
    expect(endpoint.origin).toBe(url);
    expect(req.redirect).toBe('error');
    expect(payload.agent).toBe(agent);
    expect(payload.id).toMatch(/^svc-/);
    rows.push({ action, id: payload.id, secret: payload.secret });
    if (action === 'release') {
      if (existingLease === payload.id) existingLease = undefined;
      return Response.json({ ok: true });
    }
    expect(action).toBe('acquire');
    if (failAcquire) return Response.json({}, { status: 503 });
    if (granted && !existingLease) existingLease = payload.id;
    return Response.json({ id: payload.id, state: existingLease === payload.id ? 'granted' : 'queued' });
  }));
  return { events, rows, wav, get synthesis() { return synthesis; }, get existingLease() { return existingLease; },
    grant: () => { granted = true; }, publish: (event: SvcSpeechFloorEvent) => { events.push(event); } };
}

afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });

describe('native SVC shares the playback floor', () => {
  it('sends live nearby and direct game speech promptly while only their broadcast mirrors queue', async () => {
    const f = floorFixture({ grant: false });
    const heldPlayback = Promise.withResolvers<void>();
    const viewerAudio = new SvcViewerAudio({ speechFloor: () => config, floorReceipt: f.publish });
    const nativeSendReceipt = vi.fn(), viewerWrites = vi.fn(), drain = vi.fn(() => heldPlayback.promise);
    viewerAudio.subscribe(viewerWrites, drain);
    media.state.mockReturnValue({ udpAuthenticated: true, udpValidated: true, voiceChatDistance: 16 });
    media.upload.mockImplementation(async (_wav, options) => {
      const native = media.attach.mock.lastCall![0] as SimpleVoiceChatOptions;
      if (!options.whisper) {
        native.onPublicAudio?.({ kind: 'outgoing', requestId: options.requestId, sequence: '0',
          opus: Buffer.of(1), ended: false });
        native.onPublicAudio?.({ kind: 'outgoing', requestId: options.requestId, sequence: '1',
          opus: Buffer.alloc(0), ended: true });
      }
      return { requestId: options.requestId, state: 'sent', frames: 1 };
    });
    const lane = new SimpleVoiceChatLane({
      config: () => ({ enabled: true, officialJar: '', javaPath: '', compatibilityVersion: 20,
        publicChatArtifactUrl: 'http://127.0.0.1:25111', viewerAudio: true, speechFloor: config, asr: { mode: 'off' } }),
      blob: () => ({ bytes: f.wav }), viewerAudio, nativeSendReceipt,
    });
    const bot = Object.assign(new EventEmitter(), { _client: Object.assign(new EventEmitter(), { state: 'play' }) });
    lane.sync({ bot: bot as never, stillCurrent: () => true, nearbySpeaker: () => true });
    try {
      const nearby = lane.nearbyReply({ id: 'nearby', text: '我听到了。', speakerUuid });
      expect(nearby).toBeTruthy();
      await vi.waitFor(() => expect(lane.status().publicSpeech).toContainEqual(expect.objectContaining({
        requestId: nearby, state: 'sent',
      })));
      expect(f.events.map(event => event.state)).toEqual(['waiting']);
      expect(drain).not.toHaveBeenCalled();
      expect(viewerWrites).not.toHaveBeenCalled();

      const caller = new AbortController();
      const direct = await lane.speechUpload()!(f.wav, { signal: caller.signal });
      expect(direct.state).toBe('sent');
      caller.abort();
      const whisper = await lane.speechUpload()!(f.wav, { whisper: true });
      expect(whisper.state).toBe('sent');
      expect(nativeSendReceipt.mock.calls.map(([result]) => result.requestId)).toEqual([nearby, direct.requestId, whisper.requestId]);
      expect(f.existingLease).toBeUndefined();
      f.grant();
      await vi.waitFor(() => expect(drain).toHaveBeenCalledTimes(1));
      expect(f.existingLease).toBeDefined();
      expect(f.events.map(event => event.state)).toEqual(['waiting', 'granted', 'draining']);
      heldPlayback.resolve();
      await viewerAudio.settled();
      expect(f.events.filter(event => event.state === 'released').map(event => event.requestId)).toEqual([nearby, direct.requestId]);
      expect(lane.status().speechFloor).toMatchObject({ configured: true, mode: 'broadcast-only' });
    } finally { heldPlayback.resolve(); viewerAudio.reset(); await lane.stop(); }
  });
  it('synthesizes speech without owning the floor and holds the same lease until the renderer acknowledges drain', async () => {
    const f = floorFixture({ grant: false });
    const tail = Promise.withResolvers<void>();
    const drain = vi.fn(() => tail.promise);
    const beginPlaybackDrain = vi.fn(() => drain);
    media.state.mockReturnValue({ udpAuthenticated: true, udpValidated: true, voiceChatDistance: 16 });
    media.upload.mockImplementation(async (_wav, opts) => ({ requestId: opts.requestId, state: 'sent', frames: 10 }));
    const lane = new SimpleVoiceChatLane({
      config: () => ({ enabled: true, officialJar: '', javaPath: '', compatibilityVersion: 20,
        publicChatArtifactUrl: 'http://127.0.0.1:25111', speechFloor: config, asr: { mode: 'off' } }),
      blob: () => ({ bytes: f.wav }), beginPlaybackDrain, speechFloorReceipt: f.publish,
    });
    const bot = Object.assign(new EventEmitter(), { _client: Object.assign(new EventEmitter(), { state: 'play' }) });
    lane.sync({ bot: bot as never, stillCurrent: () => true, nearbySpeaker: () => true });
    try {
      const publicId = lane.publicChat({ protocol: 'agent-mc/chat-delivery/v1', id: 'chat-1', channel: 'public',
        boundary: 'client-transport', recipientRead: 'unknown', sentAt: now(), status: 'sent', text: '早上好。' });
      expect(publicId).toBeTruthy();
      await vi.waitFor(() => expect(f.rows.some(r => r.action === 'acquire')).toBe(true));
      expect(f.synthesis).toBe(1);
      expect(media.upload).not.toHaveBeenCalled();
      const nearbyId = lane.nearbyReply({ id: 'reply-2', text: '我听到了。', speakerUuid });
      expect(nearbyId).toBeTruthy();
      f.grant();
      await vi.waitFor(() => expect(drain).toHaveBeenCalledTimes(1));
      expect(beginPlaybackDrain).toHaveBeenCalledWith(publicId);
      expect(f.existingLease).toBeTruthy();
      expect(f.rows.some(r => r.action === 'release')).toBe(false);
      tail.resolve();
      await vi.waitFor(() => expect(lane.status().publicSpeech.filter(r => r.state === 'sent')).toHaveLength(2));
      const direct = await lane.speechUpload()!(f.wav);
      const upload = await lane.call({ action: 'upload', audio_handle: 'clip' });
      expect(upload.data.state).toBe('sent');
      expect(beginPlaybackDrain.mock.calls.map(args => (args as unknown[])[0])).toEqual([
        publicId, nearbyId, direct.requestId, media.upload.mock.calls[3][1].requestId,
      ]);
      expect(f.events.filter(r => r.state === 'released')).toHaveLength(4);
      expect(f.events.every(r => !Object.hasOwn(r, 'secret'))).toBe(true);
      const acquired = f.rows.filter(r => r.action === 'acquire');
      expect(f.rows.filter(r => r.action === 'release').map(({ id, secret }) => ({ id, secret }))).toEqual(
        [...new Map(acquired.map(({ id, secret }) => [id, { id, secret }])).values()]);
      expect(f.existingLease).toBeUndefined();
    } finally { tail.resolve(); await lane.stop(); }
  });

  it('releases a queued lease without sending when the recipient or connection has changed', async () => {
    const f = floorFixture({ grant: false });
    const transmit = vi.fn(), drain = vi.fn();
    let current = true;
    const pending = withSvcSpeechFloor({ config, requestId: 'expired', signal: new AbortController().signal,
      check: () => { if (!current) throw Error('stale'); }, transmit, drain, publish: f.publish });
    const rejected = expect(pending).rejects.toThrow('stale');
    await vi.waitFor(() => expect(f.rows).toHaveLength(1));
    current = false;
    await rejected;
    expect(transmit).not.toHaveBeenCalled();
    expect(drain).not.toHaveBeenCalled();
    expect(f.rows.map(row => row.action)).toEqual(['acquire', 'release']);
    expect(f.rows[0].id).toBe(f.rows[1].id);
  });

  it('keeps exclusive ownership if an interrupted transmission cannot prove its buffered audio stopped', async () => {
    const f = floorFixture();
    const scope = new AbortController();
    await expect(withSvcSpeechFloor({ config, requestId: 'drain', signal: scope.signal, check() {},
      transmit: async signal => { scope.abort(); signal.throwIfAborted(); },
      drain: async () => { throw Error('viewer-unresponsive'); }, publish: f.publish })).rejects.toThrow('viewer-unresponsive');
    expect(f.rows.map(row => row.action)).toEqual(['acquire']);
    expect(f.events.at(-1)).toMatchObject({ state: 'failed', reason: 'audio-drain-unconfirmed' });
    expect(f.existingLease).toBeTruthy();
  });

  it('fails closed on coordinator outage and cleans up even if the claim response was lost', async () => {
    const f = floorFixture({ failAcquire: true });
    const transmit = vi.fn(), drain = vi.fn();
    await expect(withSvcSpeechFloor({ config, requestId: 'outage', signal: new AbortController().signal,
      check() {}, transmit, drain, publish: f.publish })).rejects.toThrow('SVC_SPEECH_FLOOR_HTTP_503');
    expect(transmit).not.toHaveBeenCalled();
    expect(drain).not.toHaveBeenCalled();
    expect(f.rows.map(row => row.action)).toEqual(['acquire', 'release']);
  });

  it('does not contact a non-loopback coordinator', async () => {
    const f = floorFixture();
    await expect(withSvcSpeechFloor({ config: { ...config, url: 'http://192.0.2.1:25280' }, requestId: 'wrong-origin',
      signal: new AbortController().signal, check() {}, transmit: vi.fn(), drain: vi.fn(), publish: f.publish }))
      .rejects.toThrow('SVC_SPEECH_FLOOR_CONFIG_INVALID');
    expect(fetch).not.toHaveBeenCalled();
  });
});
it('mirrors only in-range positional channels without identity and still verifies entity channels', async () => {
  const viewerAudio = new SvcViewerAudio(), write = vi.fn();
  viewerAudio.subscribe(write);
  const lane = new SimpleVoiceChatLane({
    config: () => ({enabled:true,officialJar:'',javaPath:'',compatibilityVersion:20,viewerAudio:true,asr:{mode:'off'}}),
    blob: () => ({bytes:speechWav()}), viewerAudio,
  });
  const bot = Object.assign(new EventEmitter(), { _client: Object.assign(new EventEmitter(), {state:'play'}) });
  let ready = true;
  lane.sync({bot:bot as never,stillCurrent:()=>true,listenerPosition:()=>ready?{x:1,y:64,z:1}:undefined});
  try {
    const emit = (media.attach.mock.lastCall![0] as SimpleVoiceChatOptions).onPublicAudio!;
    const peer = {kind:'incoming' as const,speakerUuid,channelUuid:'anonymous',distance:4,sequence:'0',opus:Buffer.of(1),ended:false};
    emit(peer);
    for(const x of [NaN,Infinity,6]) emit({...peer,position:{x,y:64,z:1}});
    ready = false;
    emit({...peer,position:{x:3,y:64,z:1}});
    expect(write).not.toHaveBeenCalled();
    ready = true;
    emit({...peer,position:{x:3,y:64,z:1}});
    expect(write).toHaveBeenCalledOnce();
    expect(Object.keys(write.mock.calls[0][0]).sort()).toEqual(['ended','opus','self','sequence','stream']);
    expect(viewerAudio.stats()).toMatchObject({entityFrames:0,positionalFrames:1});
  } finally { await lane.stop(); }
});

describe('server-bound positional SVC hearing',()=>{
  const channelUuid='06714b68-1650-493b-a47d-60063edc8e14';
  const frame={kind:'positional',channelUuid,speakerUuid:channelUuid,position:{x:2,y:64,z:1},distance:4,heard:'unknown' as const};
  function fixture() {
    const viewerAudio=new SvcViewerAudio(), deliver=vi.fn(), transmit=vi.fn(async()=>Response.json({text:'hello'}));
    vi.stubGlobal('fetch',transmit);
    media.state.mockReturnValue({udpAuthenticated:true,udpValidated:true,publicProximity:true});
    const lane=new SimpleVoiceChatLane({
      config:()=>({enabled:true,officialJar:'',javaPath:'',compatibilityVersion:20,viewerAudio:true,
        transcriptionEndpoint:'http://127.0.0.1:25111/asr',asr:{mode:'external'}}),
      viewerAudio,blob:()=>null,
      opus:()=>({encode:()=>Buffer.alloc(0),decode:()=>new Int16Array(960).fill(800)}),
    });
    const binding=vi.fn((_id:string):string|undefined=>speakerUuid);
    const nearby=vi.fn(()=>true);
    const bot=Object.assign(new EventEmitter(),{_client:{state:'play'}});
    lane.sync({bot:bot as never,stillCurrent:()=>true,listenerPosition:()=>({x:1,y:64,z:1}),
      positionVoiceSpeaker:binding,nearbySpeaker:nearby,speaker:uuid=>({name:'example',uuid}),deliver});
    const hooks=media.attach.mock.lastCall![0] as SimpleVoiceChatOptions;
    const send=(override:Partial<typeof frame>={})=>{
      for(let i=0;i<=9;i++)hooks.onAudio!({...frame,...override,sequence:String(i),ended:i===9,
        bytes:i===9?0:1,opus:i===9?Buffer.alloc(0):Buffer.of(1)});
    };
    return {lane,binding,nearby,viewerAudio,hooks,transmit,deliver,send};
  }
  it('transcribes once against the projection, without a viewer, and rejects duplicate packets',async()=>{
    const f=fixture();
    try{
      f.send();f.send();
      await vi.waitFor(()=>expect(f.deliver).toHaveBeenCalledOnce());
      expect(f.transmit).toHaveBeenCalledOnce();
      expect(f.binding).toHaveBeenCalledWith(channelUuid);
      expect(f.deliver.mock.calls[0][0].speaker).toEqual({name:'example',uuid:speakerUuid});
    }finally{await f.lane.stop();}
  });
  it('fails closed for unbound, group, mismatched, invisible and out-of-range sources while preserving public audio',async()=>{
    const f=fixture();
    try{
      f.viewerAudio.subscribe(()=>{});
      f.binding.mockReturnValue(undefined);
      f.send();
      f.hooks.onPublicAudio!({...frame,kind:'incoming',sequence:'0',ended:false,opus:Buffer.of(1)});
      expect(f.viewerAudio.stats().positionalFrames).toBe(1);
      f.binding.mockReturnValue(speakerUuid);
      f.send({kind:'group'});f.send({speakerUuid});f.send({distance:0});f.send({distance:0.25});
      f.send({position:{x:NaN,y:64,z:1}});
      f.nearby.mockReturnValue(false);f.send();f.nearby.mockReturnValue(true);
      media.state.mockReturnValue({udpAuthenticated:true,udpValidated:false,publicProximity:true});f.send();
      media.state.mockReturnValue({udpAuthenticated:true,udpValidated:true,publicProximity:false});f.send();
      expect(f.lane.status().hearing?.segments).toBe(0);
      expect(f.transmit).not.toHaveBeenCalled();
    }finally{await f.lane.stop();}
  });
  it.each(['revoke','world','disconnect'])('suppresses late ASR after %s',async reason=>{
    const f=fixture(), pending=Promise.withResolvers<Response>();
    try{
      f.transmit.mockReturnValueOnce(pending.promise);f.send();
      await vi.waitFor(()=>expect(f.transmit).toHaveBeenCalledOnce());
      if(reason==='world')f.lane.onWorldChange();
      else if(reason==='disconnect')f.lane.disconnect();
      else f.binding.mockReturnValue(undefined);
      pending.resolve(Response.json({text:'late'}));
      await vi.waitFor(()=>expect(f.lane.status().hearing?.processing??false).toBe(false));
      expect(f.deliver).not.toHaveBeenCalled();
    }finally{await f.lane.stop();}
  });
  it.each(['nearby','positional'])('resumes %s hearing immediately on world change with the same socket and warm ASR',async kind=>{
    const f=fixture(),pending=Promise.withResolvers<Response>();
    const send=()=>f.send(kind==='nearby'?{kind,speakerUuid}:{kind});
    try{
      f.transmit.mockReturnValueOnce(pending.promise);send();
      await vi.waitFor(()=>expect(f.transmit).toHaveBeenCalledOnce());
      const before=f.lane.status().asr;
      const signal=(f.transmit.mock.calls[0] as unknown as [string,RequestInit])[1].signal!;
      const registrations=media.attach.mock.calls.length;
      f.lane.onWorldChange();
      expect(signal.aborted).toBe(true);
      expect(f.lane.attached).toBe(true);
      expect(f.lane.status().asr).toEqual(before);
      send(); // The same channel and sequence numbers belong to the new world.
      await vi.waitFor(()=>expect(f.deliver).toHaveBeenCalledOnce());
      pending.resolve(Response.json({text:'old world'}));
      await new Promise<void>(resolve=>setImmediate(resolve));
      expect(f.deliver).toHaveBeenCalledOnce();
      expect(f.deliver.mock.calls[0]![0].text).toBe('hello');
      expect(media.attach.mock.calls).toHaveLength(registrations);
    }finally{await f.lane.stop();}
  });
});

it('retains the authenticated socket through a missing destination column without authorizing media or duplicate handshakes',async()=>{

  const bot=Object.assign(new EventEmitter(),{_client:{state:'play'},entity:{position:{x:0,y:64,z:0}},
    world:{getColumnAt:()=>loaded?{}:undefined}});
  let loaded=true, authenticated=true, enabled=true;
  const bridge=Object.assign(Object.create(Bridge.prototype),{_bot:bot,spawnedBot:bot,stopped:false,
    protocolSpawned:true,loginConfirmation:'mc-auth-success',serverLogin:{ready:()=>authenticated,detail:()=>({authSuccessReceived:true})}});
  const viewerAudio=new SvcViewerAudio(),write=vi.fn();viewerAudio.subscribe(write);
  const lane=new SimpleVoiceChatLane({config:()=>({enabled,mode:'auto',officialJar:'',javaPath:'',compatibilityVersion:20,viewerAudio:true,asr:{mode:'off'}}),
    blob:()=>({bytes:speechWav()}),viewerAudio});
  media.attach.mockClear();media.close.mockClear();
  const sync=()=>lane.sync(bridge.bot ? {bot:bridge.bot,stillCurrent:()=>bridge.bot===bot,
    retainSession:()=>bridge.retainsVoiceSession(bot),listenerPosition:()=>bot.entity.position,
    serverSvcProbe:()=>({supported:!media.attach.mock.calls.length,channelPrefix:'voicechat'})}:undefined);
  try{
    sync();
    const hooks=media.attach.mock.lastCall![0] as SimpleVoiceChatOptions;
    hooks.onState!({state:'udp-validated'} as never);
    const packet={kind:'incoming' as const,speakerUuid,channelUuid:'anonymous',distance:4,sequence:'0',position:bot.entity.position,opus:Buffer.of(1),ended:false};
    loaded=false;lane.onWorldChange();sync();
    expect(bridge.bot).toBeNull();expect(lane.attached).toBe(true);
    hooks.onPublicAudio!(packet);expect(write.mock.calls.filter(([f])=>f)).toHaveLength(0);
    loaded=true;sync();hooks.onPublicAudio!(packet);
    expect(viewerAudio.stats().positionalFrames).toBe(1);
    expect(media.attach).toHaveBeenCalledOnce();expect(media.close).not.toHaveBeenCalled();
    loaded=false;enabled=false;sync();expect(lane.attached).toBe(false);
    authenticated=false;expect(bridge.retainsVoiceSession(bot)).toBe(false);
    authenticated=true;bridge._bot={};expect(bridge.retainsVoiceSession(bot)).toBe(false);
  }finally{await lane.stop()}
});
