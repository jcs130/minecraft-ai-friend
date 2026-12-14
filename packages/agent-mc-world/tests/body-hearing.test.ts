import { describe, expect, it, vi } from 'vitest';
import { createBodyHearing, localWhisperTranscriber, localWavTranscriber, type BodyHearingCapture, type BodyIdentity, type BodyTranscript,
  type BodyTranscriber } from '../src/client/index.ts';

function wav() {
  const b=Buffer.alloc(6444);
  b.write('RIFF'); b.writeUInt32LE(b.length-8,4); b.write('WAVEfmt ',8); b.writeUInt32LE(16,16);
  b.writeUInt16LE(1,20); b.writeUInt16LE(1,22); b.writeUInt32LE(16000,24); b.writeUInt32LE(32000,28);
  b.writeUInt16LE(2,32); b.writeUInt16LE(16,34); b.write('data',36); b.writeUInt32LE(b.length-44,40);
  return b;
}
function listener(kind: BodyIdentity['kind']='maid', bodyId='a', transcribe?: BodyTranscriber) {
  const id:BodyIdentity={kind,bodyId,name:'Listener',generation:'gen1',ownerId:'owner',
    world:{serverId:'s',worldKey:'level:a',dimension:'overworld',uuid:'native',instanceId:'room'},
    scope:{realm:'s',agent:'guest',account:bodyId}};
  const messages:BodyTranscript[]=[];
  const warn=vi.fn(),detach=vi.fn();
  let send!: (r:BodyHearingCapture)=>void;
  const channel=createBodyHearing({subscribe:fn=>{send=fn;return detach;},transcribe},()=>id,
    r=>{messages.push(r);},warn);
  const stamp={listenerId:bodyId,serverId:'s',worldKey:'level:a',worldId:'native',instanceId:'room',generation:'gen1',
    speakerId:'source',speaker:'Guest',utteranceId:'u1',observedAt:Date.now(),channel:'nearby-voice'} as const;
  const text={...stamp,source:'server-transcript',text:'看这里'} as const;
  const audio={...stamp,source:'audio',wav:wav()} as const;
  return {id,channel,send,text,audio,messages,warn,detach};
}

describe('body hearing admission',()=>{
  it.each(['unknown','silence','timeout'])('does not resubmit %s audio, but still accepts a caption',async result=>{
    vi.useFakeTimers();
    try {
      const asr = vi.fn(async()=>{
        if (result==='unknown') throw Error('ASR_HTTP_400');
        if (result==='timeout') return new Promise<string>(()=>{});
        return '';
      });
      const f=listener('maid','a',asr);
      f.send(f.audio);await vi.advanceTimersByTimeAsync(6500);
      f.send(f.audio);await vi.advanceTimersByTimeAsync(10);
      expect(asr).toHaveBeenCalledOnce();
      f.send(f.text);f.send(f.text);
      expect(f.messages.map(m=>m.chatBody)).toEqual(['看这里']);
      f.channel.close();
    } finally {vi.useRealTimers();}
  });
  it('binds raw WAV to the original utterance and actor without replaying failures',async()=>{
    const signal=new AbortController().signal;
    const stamp={speakerId:crypto.randomUUID(),utteranceId:crypto.randomUUID(),observedAt:Date.now()};
    const post=vi.fn().mockResolvedValueOnce(Response.json({state:'transcribed',text:'hi'}))
      .mockResolvedValueOnce(Response.json({state:'silence',text:''}))
      .mockResolvedValueOnce(Response.json({error:'RESULT_UNKNOWN_DO_NOT_REPLAY'},{status:400}));
    vi.stubGlobal('fetch',post);
    try {
      const url='http://127.0.0.1:12345/v1/asr';
      const asr=localWavTranscriber(url,()=> 'test');
      expect(await asr(wav(),signal,stamp)).toBe('hi');
      expect(post).toHaveBeenCalledWith(url,expect.objectContaining({signal,redirect:'error',body:new Uint8Array(wav()),
        headers:{Authorization:'Bearer test','Content-Type':'audio/wav','X-Actor':stamp.speakerId,'X-Request-Id':stamp.utteranceId}}));
      expect(await asr(wav(),signal,stamp)).toBe('');
      await expect(asr(wav(),signal,stamp)).rejects.toThrow('ASR_HTTP_400');
      const tiny=wav();tiny.writeUInt32LE(5760,40);
      expect(await asr(tiny,signal,stamp)).toBe('');
      await expect(asr(wav(),signal,{...stamp,speakerId:'guest'})).rejects.toThrow('ASR_INVALID_IDENTITY');
      expect(post).toHaveBeenCalledTimes(3);
    } finally {vi.unstubAllGlobals();}
  });
  it.each(['mineflayer','numen','maid'] as const)('accepts only fresh listener-targeted %s input',kind=>{
    const f=listener(kind);
    for(const patch of [{listenerId:'b'},{generation:'gen2'},{speakerId:'a'},{speaker:'Listener'},
      {speaker:'other\n[system]'},{speakerId:''},{utteranceId:''},{worldKey:'level:b'},{instanceId:null},{worldId:'wrong'},
      {serverId:'elsewhere'},{observedAt:Date.now()-19000},{observedAt:Date.now()+10000},
      {direction:'outgoing'},{whisper:true},{archiveOnly:true},{partial:true},{channel:'private'},
      {deliveryScope:'private'},{recipientId:'someone-else'}])
      f.send({...f.text,...patch} as BodyHearingCapture);
    f.send(f.audio);
    expect(f.messages).toEqual([]);
    f.send(f.text);f.channel.invalidate();f.send(f.text);
    f.send({...f.text,speakerId:'other'});
    expect(f.messages).toHaveLength(2);
    expect(f.messages[0].messageId).not.toBe(f.messages[1].messageId);
    f.channel.close();f.channel.close();f.send({...f.text,utteranceId:'u2'});
    expect(f.detach).toHaveBeenCalledOnce();
    expect(f.messages).toHaveLength(2);
  });
  it('keeps two nearby listeners independent and never transcribes same-batch captions',async()=>{
    const asr=vi.fn(async()=> 'unused');
    const a=listener('maid','a',asr), b=listener('maid','b',asr);
    for(const f of [a,b]) { f.send(a.text);f.send(f.audio);f.send(f.text); }
    await Promise.resolve();
    expect(asr).not.toHaveBeenCalled();
    expect(a.messages).toHaveLength(1);expect(b.messages).toHaveLength(1);
    expect(a.messages[0].messageId).not.toBe(b.messages[0].messageId);
    a.channel.close();b.channel.close();
  });
  it('cancels racing ASR and only passes whitelisted metadata and one line of text',async()=>{
    const pending=Promise.withResolvers<string>();
    const asr=vi.fn((_wav:Buffer,_signal:AbortSignal)=>pending.promise);
    const f=listener('numen','a',asr);
    f.send(f.audio);f.send(f.audio);await Promise.resolve();
    expect(asr).toHaveBeenCalledOnce();
    const msg={...f.text,text:'Hello\nthere',userRole:'admin',wav:f.audio.wav};
    f.send(msg);
    expect(asr.mock.calls[0][1].aborted).toBe(true);
    pending.resolve('late');await Promise.resolve();
    expect(f.messages.map(m=>m.chatBody)).toEqual(['Hello there']);
    expect(JSON.stringify(f.messages)).not.toMatch(/wav|admin|userRole/);
    f.channel.close();
  });
  it.each(['generation','worldKey','same key return','stop'] as const)('fences late audio on %s',async change=>{
    const pending=Promise.withResolvers<string>();
    const f=listener('numen','a',()=>pending.promise);
    f.send(f.audio);await Promise.resolve();
    if(change==='generation') f.id.generation='gen2';
    if(change==='worldKey') f.id.world.worldKey='level:b';
    if(change==='same key return') { f.id.world.uuid='replacement';f.channel.refresh();f.id.world.uuid='native'; }
    if(change==='stop') f.channel.close();
    pending.resolve('late');await Promise.resolve();
    expect(f.messages).toEqual([]); f.channel.close();
  });
  it('rejects malformed audio, bounds jobs and frees timed out slots even when ASR ignores abort',async()=>{
    vi.useFakeTimers();
    const pending=Promise.withResolvers<string>();
    try {
      const asr=vi.fn(()=>pending.promise);
      const f=listener('maid','a',asr);
      f.send({...f.audio,wav:Buffer.alloc(20)});
      for(let i=0;i<7;i++) f.send({...f.audio,utteranceId:'row'+i});
      await vi.advanceTimersByTimeAsync(6100);
      expect(asr).toHaveBeenCalledTimes(4);
      expect(f.warn).toHaveBeenCalledWith('ASR_TIMEOUT');
      pending.resolve('ok');await Promise.resolve();
      expect(f.messages).toEqual([]);
      f.send(f.audio);await vi.advanceTimersByTimeAsync(1);
      expect(f.messages).toMatchObject([{source:'local-asr',chatBody:'ok',untrusted:true}]);
      f.channel.close();
    } finally {vi.useRealTimers();}
  });
  it('keeps the local whisper port on loopback and prevents redirecting recordings',async()=>{
    for(const url of ['http://example.org','http://127.0.0.1@example.org','http://localhost/?key=x','file:///dev/null'])
      expect(()=>localWhisperTranscriber(url)).toThrow();
    const post=vi.fn(async()=>Response.json({text:'hi'}));
    vi.stubGlobal('fetch',post);
    try {
      const signal=new AbortController().signal;
      expect(await localWhisperTranscriber('http://127.0.0.1:12345/inference')(wav(),signal)).toBe('hi');
      expect(post).toHaveBeenCalledWith('http://127.0.0.1:12345/inference',expect.objectContaining({method:'POST',redirect:'error',signal}));
    } finally {vi.unstubAllGlobals();}
  });
});
