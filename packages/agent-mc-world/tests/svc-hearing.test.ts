import {describe,it,expect,vi} from 'vitest';
import {SvcHearing,type SvcHearingOptions,type VoiceTranscript} from '../src/simple-voice-chat.ts';
function fixture(recognize:()=>Promise<string>=async()=> '一起去钓鱼',overrides:Partial<SvcHearingOptions>={}) {
  const delivered:VoiceTranscript[]=[],decoded:number[]=[];
  const hearing=new SvcHearing({speaker:uuid=>uuid==='self'?undefined:{name:uuid,uuid},
    decoder:()=>({encode:()=>Buffer.alloc(0),decode(packet){decoded.push(packet[0]);return new Int16Array(960).fill(800);}}),
    current:()=>true,transcribe:async(wav)=>{expect(wav.readUInt32LE(24)).toBe(16000);return recognize();},deliver:row=>delivered.push(row),...overrides});
  const send=(speaker:string,n:number,ended=false)=>hearing.receive({kind:'nearby',bytes:ended?0:1,heard:'unknown',
    opus:Buffer.from([n]),speakerUuid:speaker,channelUuid:speaker,sequence:String(n),ended});
  return {hearing,delivered,decoded,send};
}
describe('native SVC hearing',()=>{
  it('pairs an in-flight segment to a server caption by source, channel and capture time only',async()=>{
    const recognition=Promise.withResolvers<string>();
    const stamp=Date.now();
    let active=false;
    const transcribe=vi.fn(()=>recognition.promise);
    const f=fixture(transcribe,{hasCaption:(speaker,channel,when)=>{
      if(channel==='unsupported')throw Error('optional source unavailable');
      return active&&speaker==='speaker'&&channel==='original'&&when>=stamp&&when<stamp+3_000;
    }});
    const say=(speakerUuid:string,channelUuid:string,base=0)=>{
      for(let n=1;n<=10;n++)f.hearing.receive({kind:'nearby',bytes:1,heard:'unknown',
        opus:Buffer.from([n]),speakerUuid,channelUuid,sequence:String(n+base),ended:n===10});
    };
    try {
      say('speaker','original');
      await vi.waitFor(()=>expect(transcribe).toHaveBeenCalledOnce());
      active=true;
      recognition.resolve('heard');
      await vi.waitFor(()=>expect(f.hearing.status().processing).toBe(false));
      expect(f.delivered).toHaveLength(0);
      const decoded=f.decoded.length;
      say('speaker','original',100);
      expect(f.decoded.length).toBe(decoded);
      say('speaker','unrelated');
      say('other','original');
      say('third','unsupported');
      await vi.waitFor(()=>expect(f.delivered.map(r=>r.speaker.uuid)).toEqual(['speaker','other','third']));
    } finally {f.hearing.close();}
  });

  it('uses server captions for acknowledged players only, including in-flight ASR',async()=>{
    const recognition=Promise.withResolvers<string>();
    let acknowledged=false;
    const f=fixture(async()=>recognition.promise,{speaker:uuid=>({name:uuid,uuid,serverTranscribed:uuid==='player'&&acknowledged})});
    const say=(id:string,n:number)=>{for(let i=1;i<=9;i++)f.send(id,i+n);f.send(id,n+10,true);};
    try {
      say('player',0);
      await vi.waitFor(()=>expect(f.decoded).toHaveLength(9));
      acknowledged=true;
      say('player',10);
      say('companion',0);
      recognition.resolve('hello');
      await vi.waitFor(()=>expect(f.delivered.map(v=>v.speaker.uuid)).toEqual(['companion']));
      expect(f.decoded).toHaveLength(18);
      acknowledged=false;
      say('player',20);
      await vi.waitFor(()=>expect(f.delivered.map(v=>v.speaker.uuid)).toEqual(['companion','player']));
    } finally { f.hearing.close(); }
  });
  it('retirements drop queued, buffered and completed streams without blocking or draining the next world',async()=>{
    const old=Promise.withResolvers<string>(),next=Promise.withResolvers<string>();
    const recognize=vi.fn(async()=> 'second').mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise);
    const onError=vi.fn(),onSuccess=vi.fn();
    const f=fixture(recognize,{onError,onSuccess});
    const speak=(name:string,end=true)=>{
      for(let i=1;i<=9;i++)f.send(name,i);
      if(end)f.send(name,10,true);
    };
    try{
      speak('A');speak('B');speak('C',false);
      await vi.waitFor(()=>expect(recognize).toHaveBeenCalledOnce());
      expect(f.hearing.status()).toMatchObject({processing:true,queued:1,buffered:1});
      f.hearing.reset();
      expect(f.hearing.status()).toMatchObject({processing:false,queued:0,buffered:0});
      f.send('C',10,true);
      speak('A');speak('B');
      await vi.waitFor(()=>expect(recognize).toHaveBeenCalledTimes(2));
      old.reject(Error('ASR_HTTP_503'));
      await new Promise<void>(resolve=>setImmediate(resolve));
      expect(onError).not.toHaveBeenCalled();
      expect(f.hearing.status()).toMatchObject({processing:true,queued:1,errors:0});
      next.resolve('first');
      await vi.waitFor(()=>expect(f.delivered.map(v=>v.text)).toEqual(['first','second']));
      expect(onSuccess).toHaveBeenCalledTimes(2);
    }finally{f.hearing.close();}
  });
  it('aborts decoding once and never starts ASR for the old final packet',async()=>{
    const last=Promise.withResolvers<Int16Array>(),close=vi.fn(),recognize=vi.fn(async()=> 'stale');
    const samples=new Int16Array(960).fill(800);
    const decode=vi.fn((packet:Buffer)=>packet[0]===9?last.promise:samples);
    const f=fixture(recognize,{decoder:()=>({encode:()=>Buffer.alloc(0),decode,close})});
    try{
      for(let i=1;i<=9;i++)f.send('A',i);
      f.send('A',10,true);
      await vi.waitFor(()=>expect(decode).toHaveBeenCalledTimes(9));
      f.hearing.reset();last.resolve(samples);
      await new Promise<void>(resolve=>setImmediate(resolve));
      expect(close).toHaveBeenCalledOnce();
      expect(recognize).not.toHaveBeenCalled();
      expect(f.hearing.status()).toMatchObject({processing:false,errors:0});
    }finally{f.hearing.close();}
  });
  it.each(['revision','not-ready','identity'])('drops a late ASR result before explicit reset on %s change',async change=>{
    let scope:string|null='same-world:1';
    const speaker={name:'first',uuid:'A'},pending=Promise.withResolvers<string>();
    const recognize=vi.fn(()=>pending.promise),onSuccess=vi.fn();
    const f=fixture(recognize,{scope:()=>scope,speaker:()=>speaker,onSuccess});
    try{
      for(let i=1;i<=9;i++)f.send('A',i);
      f.send('A',10,true);
      await vi.waitFor(()=>expect(recognize).toHaveBeenCalledOnce());
      if(change==='identity')speaker.name='second';
      else scope=change==='revision'?'same-world:2':null;
      pending.resolve('late');
      await vi.waitFor(()=>expect(f.hearing.status().processing).toBe(false));
      expect(f.delivered).toEqual([]);expect(onSuccess).not.toHaveBeenCalled();
    }finally{f.hearing.close();}
  });
  it('rejects malformed/out-of-range sequence numbers without dropping adjacent signed-long frames',async()=>{
    const f=fixture();
    const push=(sequence:string,ended=false)=>f.hearing.receive({kind:'nearby',bytes:1,heard:'unknown',
      opus:Buffer.of(1),speakerUuid:'A',channelUuid:'c',sequence,ended});
    try{
      for(const bad of ['','abc','1.5','-9223372036854775809','9223372036854775808'])push(bad);
      expect(f.hearing.status().buffered).toBe(0);
      for(let n=0n;n<=8n;n++)push(String(9007199254740992n+n),n===8n);
      await vi.waitFor(()=>expect(f.delivered).toHaveLength(1));
      expect(f.decoded).toHaveLength(8);
    }finally{f.hearing.close();}
  });
  it('separates speakers, orders frames, deduplicates and ignores self audio',async()=>{
    const f=fixture();
    try{
      for(const n of [3,2,1,4,5,5,6,7,8,9])for(const name of ['Lin','Yu','self'])f.send(name,n);
      for(const name of ['Yu','Lin','self'])f.send(name,10,true);
      f.send('Lin',7);f.send('Lin',10,true);
      await vi.waitFor(()=>expect(f.delivered).toHaveLength(2));
      expect(f.delivered.map(row=>row.speaker.name)).toEqual(['Yu','Lin']);
      expect(new Set(f.delivered.map(row=>row.utteranceId)).size).toBe(2);
      expect(f.decoded.slice(0,9)).toEqual([1,2,3,4,5,6,7,8,9]);
    }finally{f.hearing.close();}
  });
  it('continues after a failed recognition and discards a late result after disconnect',async()=>{
    let resolve!:()=>void;let calls=0;
    const f=fixture(async()=>{if(++calls===1)throw Error('ASR_HTTP_503');await new Promise<void>(r=>resolve=r);return 'late';});
    try{
      for(const name of ['A','B']){for(let i=1;i<=9;i++)f.send(name,i);f.send(name,10,true);}
      await vi.waitFor(()=>expect(calls).toBe(2));expect(f.hearing.status().errors).toBe(1);
      f.hearing.close();resolve();await vi.waitFor(()=>expect(f.hearing.status().processing).toBe(false));
      expect(f.delivered).toEqual([]);
    }finally{f.hearing.close();}
  });
});
