import {describe,it,expect,vi} from 'vitest';
import {EventEmitter} from 'node:events';
import {randomUUID,createHash} from 'node:crypto';
import {mkdtemp,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {attachProximityVoice,inspectVoiceWav,readNearbySpeaker,type NearbyVoiceHearing} from '../src/proximity-voice.ts';
import {ProximityVoiceLane,type ProximityVoiceContext,type GameVoiceReceipt} from '../core/proximity-voice-lane.ts';
export function wav(seconds=.2,rate=48000){const bytes=Buffer.alloc(44+Math.round(seconds*rate)*2);bytes.write('RIFF');bytes.writeUInt32LE(bytes.length-8,4);bytes.write('WAVEfmt ',8);bytes.writeUInt32LE(16,16);bytes.writeUInt16LE(1,20);bytes.writeUInt16LE(1,22);bytes.writeUInt32LE(rate,24);bytes.writeUInt32LE(rate*2,28);bytes.writeUInt16LE(2,32);bytes.writeUInt16LE(16,34);bytes.write('data',36);bytes.writeUInt32LE(bytes.length-44,40);return bytes;}
function bot(){const value=new EventEmitter() as any;value._client=new EventEmitter();value._client.state='play';value._client.write=(name:string,data:unknown)=>value.emit('write',name,data);return value;}
function wire(bot:any,row:unknown){bot._client.emit('custom_payload',{channel:'mcagent:voice',data:Buffer.concat([Buffer.from([1]),Buffer.from(JSON.stringify(row))])});}
function receipt(bot:any,requestId:string,state:string){wire(bot,{type:'voice_result',requestId,state});}
function captionAck(bot:any,requestId:string,extra:Record<string,unknown>={}){
  wire(bot,{type:'voice_result',requestId,state:'subscribed',reason:'',actualHearingVerified:false,
    captionMode:'events',captionsEnabled:true,listenerId:bot.player.uuid,
    asrCoverage:'svc_microphone_best_effort',asrReady:true,asrLeaseMs:30000,...extra});
}
const eventually=async(check:()=>boolean)=>{for(let i=0;i<200;i++){if(check())return;await new Promise(ok=>setTimeout(ok,5));}throw Error('evidence did not arrive');};
describe('canonical proximity protocol',()=>{
 it('retains the opening sample attached to SVC text, with legacy and invalid samples remaining optional',()=>{
   const b=bot(), heard:NearbyVoiceHearing[]=[];
   const client=attachProximityVoice(b,{onHearing:row=>heard.push(row)});
   const speakerUuid=randomUUID();
   const speakerOrigin={uuid:speakerUuid,name:'Alice',displayName:'爱丽丝',world:'minecraft:town',worldUuid:randomUUID(),
     observedAt:1795257827406,position:{x:3.5,y:100,z:-1.5}};
   const row={type:'nearby_voice',speaker:'Alice',speakerUuid,utteranceId:randomUUID(),text:'你好',speakerOrigin};
   wire(b,row);
   wire(b,{...row,speakerOrigin:{...speakerOrigin,position:{x:30,y:100,z:1.5}}});
   wire(b,{...row,utteranceId:randomUUID(),speakerOrigin:{...speakerOrigin,uuid:randomUUID()}});
   wire(b,{...row,utteranceId:randomUUID(),speakerOrigin:undefined});
   expect(heard).toHaveLength(3);
   expect(heard[0]?.speakerOrigin).toEqual(speakerOrigin);
   expect(heard.slice(1).every(value=>value.speakerOrigin===undefined)).toBe(true);
   expect(readNearbySpeaker({...speakerOrigin,position:{x:'3.5',y:100,z:0}},speakerUuid)).toBeUndefined();
   expect(readNearbySpeaker({...speakerOrigin,observedAt:0},speakerUuid)).toBeUndefined();
   client.close();
 });
 it('requires authenticated play and rejects invalid WAV before effects',async()=>{const b=bot();expect(()=>attachProximityVoice(b,{isAuthenticated:()=>false})).toThrow(/AUTHENTICATED/);
   const voice=attachProximityVoice(b);await expect(voice.upload(Buffer.from('no'))).rejects.toThrow(/PCM16/);expect(()=>inspectVoiceWav(wav(30.1))).toThrow(/30_SECONDS/);voice.close();});
 it('deduplicates real utterance UUIDs across reconnect and removes old listeners',()=>{const b=bot(),seen=new Set<string>(),rows:any[]=[];
   const options={seenUtterances:seen,onHearing:(row:unknown)=>rows.push(row)};const old=attachProximityVoice(b,options),next=attachProximityVoice(b,options);
   expect(b._client.listenerCount('custom_payload')).toBe(1);
   const row={type:'nearby_voice',speaker:'小鱼',speakerUuid:randomUUID(),utteranceId:randomUUID(),text:'一起去公会'};
   wire(b,row);wire(b,row);wire(b,{...row,speakerUuid:undefined});expect(rows).toEqual([row]);old.close();expect(b._client.listenerCount('custom_payload')).toBe(1);
   next.close();const replacement=attachProximityVoice(b,options);wire(b,row);expect(rows.length).toBe(1);replacement.close();expect(b._client.listenerCount('custom_payload')).toBe(0);
 });
 it('uploads exact WAV without server TTS; intermediate states are not completion',async()=>{const b=bot(),voice=attachProximityVoice(b),id=randomUUID(),ops:string[]=[],parts:Buffer[]=[];let done=false;
   b.on('write',(_name:string,p:any)=>{if(p.channel!=='mcagent:voice')return;if(p.data[0]===2){parts.push(p.data.subarray(21));return;}
     const r=JSON.parse(p.data.subarray(1));ops.push(r.op);if(r.op==='begin')receipt(b,id,'uploading');if(r.op==='finish'){receipt(b,id,'queued');receipt(b,id,'playing');}});
   const value=voice.upload(wav(),{requestId:id}).then(r=>{done=true;return r;});await eventually(()=>ops.includes('finish'));expect(done).toBe(false);
   receipt(b,id,'sent');expect((await value).state).toBe('sent');expect(ops).toEqual(['begin','finish']);expect(Buffer.concat(parts)).toEqual(wav());voice.close();
 });
 it('returns duplicate queued/playing without reuploading frames',async()=>{const b=bot(),voice=attachProximityVoice(b),id=randomUUID();let frames=0;
   b.on('write',(_name:string,p:any)=>{if(p.channel!=='mcagent:voice')return;if(p.data[0]===2)frames++;else {const r=JSON.parse(p.data.subarray(1));if(r.op==='begin')receipt(b,id,'playing');}});
   expect((await voice.upload(wav(),{requestId:id})).state).toBe('playing');expect(frames).toBe(0);voice.close();
 });
 it('aborts say before send or while waiting for the server',async()=>{
   const b=bot(),voice=attachProximityVoice(b),id=randomUUID(),controller=new AbortController();
   const ops:string[]=[];b.on('write',(_name:string,p:any)=>{if(p.channel==='mcagent:voice')ops.push(JSON.parse(p.data.subarray(1)).op);});
   const pending=voice.say('hello',{requestId:id,signal:controller.signal});
   controller.abort();
   expect(await pending).toMatchObject({requestId:id,state:'unknown',reason:'VOICE_CANCELLED_QUERY_SAME_REQUEST_DO_NOT_REPLAY'});
   expect((await voice.say('hello',{signal:controller.signal})).state).toBe('unknown');
   expect(ops).toEqual(['say']);voice.close();
 });
 it('does not replay after timeout or disconnect',async()=>{const b=bot(),voice=attachProximityVoice(b,{timeoutMs:8});let sent=0;b.on('write',()=>sent++);
   expect((await voice.say('你好')).state).toBe('unknown');expect(sent).toBe(1);const pending=voice.say('再见');b.emit('end');expect((await pending).state).toBe('unknown');expect(sent).toBe(2);
 });
});
function laneFixture(options:{file?:string;url?:string;live?:boolean;caption?:boolean;speechSource?:'artifact'|'server';holdSpeech?:boolean}={}){
 const b=bot(),changes:GameVoiceReceipt[]=[],heard:any[]=[],ops:string[]=[],parts:Buffer[]=[],texts:any[]=[],outgoing:Record<string,unknown>[]=[];let valid=true,world='minecraft:town',revision=1,auto=0;
 const context=():ProximityVoiceContext=>{const key=world,rev=revision;return{bot:b,generation:'test-account-1',world:{key,revision:rev,source:'vanilla-login',observedAt:new Date().toISOString()},stillCurrent:()=>valid&&world===key&&revision===rev,disableAutoSpeech:()=>{auto++;},
   ...(options.caption?{sendNearbyText:(text:string,requestId:string)=>{const row={protocol:'agent-mc/chat-delivery/v1' as const,id:randomUUID(),status:'sent' as const,sentAt:new Date().toISOString(),channel:'public' as const,text,voiceRequestId:requestId,boundary:'client-transport' as const,recipientRead:'unknown' as const};texts.push(row);return row;}}:{})};};
 b.on('write',(_name:string,p:any)=>{if(p.channel!=='mcagent:voice')return;if(p.data[0]===2){parts.push(p.data.subarray(21));return;}
   const r=JSON.parse(p.data.subarray(1));ops.push(r.op);outgoing.push(r);
   if(r.op==='begin')receipt(b,r.requestId,'uploading');
   if(r.op==='finish'||r.op==='status'||r.op==='say'&&!options.holdSpeech)receipt(b,r.requestId,'sent');});
 const lane=new ProximityVoiceLane({config:()=>({enabled:true,audioProducerUrl:options.url??'',speechSource:options.speechSource,outputMode:options.live?'live-and-game':'game-only'}),context:()=>valid?context():null,
   blob:()=>({bytes:wav(),mime:'audio/wav'}),hearing:(row,w)=>heard.push({row,world:w}),changed:r=>changes.push(r),file:options.file,timeoutMs:30});
 return{lane,b,changes,heard,ops,parts,texts,outgoing,setValid:(value:boolean)=>{valid=value;},setWorld:(value:string)=>{world=value;revision++;},getAuto:()=>auto};
}
describe('independent game voice lane',()=>{
 it('rejects partial, expired, wrong-listener, or unsupported microphone grants and never refreshes from an ACK',()=>{
   const b=bot(),ids:string[]=[],heard:NearbyVoiceHearing[]=[];
   b.player={uuid:randomUUID()};
   b.on('write',(_name:string,p:any)=>{if(p.channel==='mcagent:voice')ids.push(JSON.parse(p.data.subarray(1)).requestId);});
   const client=attachProximityVoice(b,{captionsOnly:true,onHearing:row=>heard.push(row)});
   const row={type:'nearby_voice',speaker:'Speaker',speakerUuid:randomUUID(),utteranceId:randomUUID(),text:'hello'};
   try{
     receipt(b,ids[0]!,'subscribed');
     expect(client.serverHearingReady?.()).toBe(false);
     for(const extra of [{state:'failed'},{listenerId:randomUUID()},{captionMode:'chat'},{captionsEnabled:1},
       {asrCoverage:'other'},{asrReady:'true'},{asrLeaseMs:0},{asrLeaseMs:undefined}]){
       b.emit('spawn');const id=ids.at(-1)!;
       captionAck(b,id,extra);captionAck(b,id);wire(b,row);
       expect(client.serverHearingReady?.()).toBe(false);
       expect(ids.at(-1)).toBe(id);
     }
     expect(heard).toEqual([]);
     b.emit('spawn');captionAck(b,ids.at(-1)!);wire(b,row);
     expect(heard).toHaveLength(1);
     b.player.uuid=randomUUID();
     expect(client.serverHearingReady?.()).toBe(false);
   }finally{client.close();}
 });
 it('renews only in sync, retains an unexpired lease while waiting, and falls back on expiry or a negative ACK',async()=>{
   const b=bot(),ids:string[]=[],heard:NearbyVoiceHearing[]=[];
   b.player={uuid:randomUUID()};
   b.on('write',(_name:string,p:any)=>{if(p.channel==='mcagent:voice')ids.push(JSON.parse(p.data.subarray(1)).requestId);});
   const lane=new ProximityVoiceLane({config:()=>({enabled:true,audioProducerUrl:'',outputMode:'game-only'}),
     context:()=>({bot:b,generation:'join',world:{key:'minecraft:overworld'},stillCurrent:()=>true,
       serverSupportsPluginVoice:true,serverHearing:true,disableAutoSpeech(){throw Error('unexpected');},
       nativeUpload:async()=>({requestId:randomUUID(),state:'sent'})}),
     blob:()=>null,hearing:r=>heard.push(r),changed:()=>{}});
   const now=vi.spyOn(Date,'now').mockReturnValue(1000);
   try{
     lane.sync();captionAck(b,ids[0]!);
     now.mockReturnValue(20999);lane.sync();expect(ids).toHaveLength(1);
     now.mockReturnValue(21000);lane.sync();lane.sync();expect(ids).toHaveLength(2);
     expect(lane.serverHearingReady()).toBe(true);
     now.mockReturnValue(31000);captionAck(b,ids[0]!);
     expect(lane.serverHearingReady()).toBe(false);
     wire(b,{type:'nearby_voice',speaker:'Speaker',speakerUuid:randomUUID(),utteranceId:randomUUID(),text:'hello'});
     expect(heard).toEqual([]);
     captionAck(b,ids[1]!);
     expect(lane.serverHearingReady()).toBe(true);
     now.mockReturnValue(41000);lane.sync();captionAck(b,ids[2]!,{asrReady:false,asrLeaseMs:0});
     expect(lane.serverHearingReady()).toBe(false);
     expect(ids).toHaveLength(3);
   }finally{now.mockRestore();await lane.stop();}
 });
 it('opts into acknowledged server captions without modifying native uploads, receipts or auto speech',async()=>{
   const b=bot(),outgoing:any[]=[],heard:NearbyVoiceHearing[]=[],uploads:string[]=[],channels:string[]=[];
   b.player={uuid:randomUUID()};
   let supported=false,enabled=false,auto=0,revision=1;
   b.on('write',(_name:string,p:any)=>{
     channels.push(p.channel);
     if(p.channel==='mcagent:voice')outgoing.push(JSON.parse(p.data.subarray(1)));
   });
   const context=():ProximityVoiceContext=>{
     const rev=revision;
     return {bot:b,generation:'join',world:{key:'minecraft:overworld',revision:rev},stillCurrent:()=>rev===revision,
       serverSupportsPluginVoice:supported,serverHearing:enabled,disableAutoSpeech(){auto++;},
       nativeUpload:async(_audio,opts)=>{uploads.push(opts!.requestId!);return {requestId:opts!.requestId!,state:'sent'};}};
   };
   const lane=new ProximityVoiceLane({config:()=>({enabled:true,audioProducerUrl:'',outputMode:'game-only'}),
     context,blob:()=>({bytes:wav(),mime:'audio/wav'}),hearing:r=>heard.push(r),changed:()=>{}});
   const row={type:'nearby_voice',speaker:'Speaker',speakerUuid:randomUUID(),utteranceId:randomUUID(),text:'hello'};
   try{
     enabled=true;lane.sync();enabled=false;supported=true;lane.sync();
     expect(channels).toEqual([]);
     enabled=true;lane.sync();lane.sync();
     expect(outgoing).toMatchObject([{op:'subscribe',captions:'events'}]);
     const first=outgoing[0].requestId;
     captionAck(b,randomUUID());wire(b,row);
     expect(lane.serverHearingReady()).toBe(false);
     expect(lane.canSpeak()).toBe(true);
     expect(heard).toEqual([]);
     captionAck(b,first);
     expect(lane.serverHearingReady()).toBe(true);
     wire(b,row);wire(b,row);
     expect(heard).toHaveLength(1);
     const id=randomUUID();
     expect((await lane.call({action:'upload',audio_handle:'fixture',requestId:id})).failed).toBeUndefined();
     await eventually(()=>uploads.length===1);
     receipt(b,id,'failed');
     expect((await lane.call({requestId:id})).data).toMatchObject({game:{state:'sent'}});
     expect(uploads).toEqual([id]);
     revision++;
     expect(lane.serverHearingReady()).toBe(false);
     lane.sync();
     captionAck(b,first);
     expect(lane.serverHearingReady()).toBe(false);
     captionAck(b,outgoing[1].requestId);
     expect(lane.serverHearingReady()).toBe(true);
     b.emit('spawn');
     expect(lane.serverHearingReady()).toBe(false);
     captionAck(b,outgoing[2].requestId);
     expect(lane.serverHearingReady()).toBe(true);
     enabled=false;lane.sync();
     expect(lane.serverHearingReady()).toBe(false);
     expect(lane.canSpeak()).toBe(true);
     wire(b,{...row,utteranceId:randomUUID()});
     expect(heard).toHaveLength(1);
     enabled=true;lane.sync();
     captionAck(b,outgoing[3].requestId);
     b.emit('end');
     expect(lane.serverHearingReady()).toBe(false);
     lane.disconnect();
     expect(auto).toBe(0);
     expect(outgoing.every(r=>r.op==='subscribe'&&r.captions==='events')).toBe(true);
     expect(channels).not.toContain('minecraft:unregister');
     expect(b._client.listenerCount('custom_payload')).toBe(0);
   }finally{await lane.stop();}
 });
 it('keeps caption-only subscription failures isolated from SVC output',async()=>{
   const b=bot();
   b._client.write=()=>{throw Error('unavailable');};
   const lane=new ProximityVoiceLane({config:()=>({enabled:true,audioProducerUrl:'',outputMode:'game-only'}),
     context:()=>({bot:b,generation:'join',world:{key:'minecraft:overworld'},stillCurrent:()=>true,
       serverSupportsPluginVoice:true,serverHearing:true,disableAutoSpeech(){throw Error('unexpected');},
       nativeUpload:async()=>({requestId:randomUUID(),state:'sent'})}),
     blob:()=>null,hearing:()=>{},changed:()=>{}});
   try {
     lane.sync();
     expect(lane.serverHearingReady()).toBe(false);
     expect(lane.canSpeak()).toBe(true);
     expect(b._client.listenerCount('custom_payload')).toBe(0);
   }finally{await lane.stop();}
 });
 it('uses the existing authenticated SVC transport and keeps a single native voice receipt without sending global text',async()=>{
   const b=bot(), id=randomUUID(), uploads:string[]=[], writes:unknown[]=[], changes:GameVoiceReceipt[]=[];
   b.on('write',(...args:unknown[])=>writes.push(args));
   const bytes=wav(); const http=createServer((_req,res)=>{
     res.writeHead(200,{'content-type':'audio/wav','x-voice-artifact-id':id,'x-voice-audio-sha256':createHash('sha256').update(bytes).digest('hex')});res.end(bytes);
   });
   await new Promise<void>(resolve=>http.listen(0,'127.0.0.1',resolve));
   const context:ProximityVoiceContext={bot:b,generation:'join-1',world:{key:'minecraft:world_new'},stillCurrent:()=>true,
     disableAutoSpeech(){throw Error('mcagent channel unavailable');},
     nativeUpload:async(audio,options)=>{expect(audio).toEqual(bytes);uploads.push(options!.requestId!);
       return {requestId:options!.requestId!,state:'sent'};}};
   const lane=new ProximityVoiceLane({config:()=>({enabled:true,audioProducerUrl:'http://127.0.0.1:'+(http.address() as any).port,outputMode:'game-only'}),
     context:()=>context,blob:()=>null,hearing:()=>{},changed:r=>changes.push(r)});
   try{
     expect(JSON.parse((await lane.call({action:'status'})).text)).toMatchObject({connected:true,transport:'simple-voice-chat',autoSpeechOffRequested:false});
     const args={action:'speak',requestId:id,text:'小鱼，你好呀。'};
     await lane.call(args); await eventually(()=>changes.some(r=>r.game.state==='sent'));
     await lane.call(args); const receipt=JSON.parse((await lane.call({requestId:id})).text);
     expect(receipt).toMatchObject({requestId:id,game:{state:'sent'},recipientHeard:'unknown',nearbyText:{state:'unavailable'}});
     expect(writes).toEqual([]);expect(uploads).toEqual([id]);
   }finally{await lane.stop();http.closeAllConnections();http.close();}
 });
 it('summarizes recent status without replaying voice content and keeps each full receipt by ID',async()=>{
   const f=laneFixture({speechSource:'server',caption:true});
   try {
     const ids=Array.from({length:7},()=>randomUUID());
     for(const requestId of ids) {
       expect((await f.lane.call({action:'speak',requestId,text:'private fixture audio'})).failed).toBeUndefined();
       await eventually(()=>f.changes.some(r=>r.requestId===requestId && r.game.state==='sent' && r.nearbyText?.state==='sent'));
     }
     const summary=(await f.lane.call({action:'status'})).text;
     const recent=JSON.parse(summary).recent;
     expect(recent.map((r:any)=>r.requestId)).toEqual(ids.slice(-6));
     expect(recent[0]).toMatchObject({world:{key:'minecraft:town'},game:{state:'sent'},nearbyText:{state:'sent'},recipientHeard:'unknown'});
     expect(summary).not.toMatch(/private fixture|fingerprint|timings|audioProducerUrl|deliveries/);
     expect(summary.length).toBeLessThan(2400);
     for (const requestId of [ids[0],ids[6]]) {
       const full=JSON.parse((await f.lane.call({action:'status',requestId})).text);
       expect(full).toMatchObject({requestId,nearbyText:{deliveries:[{text:'private fixture audio'}]},fingerprint:expect.any(String)});
     }
     expect(f.ops.filter(op=>op==='say')).toHaveLength(7);
   } finally {await f.lane.stop();}
 });
 it('sends one server-selected utterance without WAV production and keeps a durable receipt',async()=>{
   const file=join(await mkdtemp(join(tmpdir(),'server-voice-')),'ledger.json');
   const f=laneFixture({file,speechSource:'server',caption:true,url:'unused by server speech'});
   const args={action:'speak',text:'\u4e00\u8d77\u53bb\u516c\u4f1a\u5427',requestId:randomUUID()};
   try{
     expect(JSON.parse((await f.lane.call({})).text).speechSource).toBe('server');
     expect((await f.lane.call(args)).failed).toBeUndefined();
     await eventually(()=>f.changes.some(r=>r.game.state==='sent'&&r.nearbyText?.state==='sent'));
     expect(f.outgoing.filter(r=>r.op==='say')).toEqual([{op:'say',text:args.text,requestId:args.requestId}]);
     expect(f.ops).not.toContain('begin');expect(f.parts).toHaveLength(0);
     expect(f.texts).toMatchObject([{text:args.text,voiceRequestId:args.requestId}]);
     expect(f.changes.at(-1)).toMatchObject({speechSource:'server',generationComplete:null,recipientHeard:'unknown',
       game:{state:'sent'},nearbyText:{state:'sent'},broadcast:{requested:false,state:'not-requested'},
       timings:{serverRequestedAt:expect.any(String)}});
     expect((await f.lane.call({...args,text:'changed'})).text).toContain('VOICE_REQUEST_ID_REUSED_WITH_DIFFERENT_CONTENT');
     await f.lane.call(args);expect(f.ops.filter(op=>op==='say')).toHaveLength(1);
   }finally{await f.lane.stop();}
   const next=laneFixture({file});
   try{
     expect((await next.lane.call(args)).data).toMatchObject({game:{state:'sent'},speechSource:'server'});
     expect(next.ops).not.toContain('say');expect(next.ops).not.toContain('begin');
   }finally{await next.lane.stop();}
 });
 it('rejects overlong UTF-16 lines, commands and server-to-live routing before any speech or text effect',async()=>{
   const f=laneFixture({speechSource:'server',caption:true}),live=laneFixture({speechSource:'server',live:true,caption:true});
   try{
     expect((await f.lane.call({action:'speak',text:'\u{1f98a}'.repeat(101)})).text).toContain('VOICE_TEXT_MAX_200');
     expect((await f.lane.call({action:'speak',text:' /spawn'})).text).toContain('VOICE_TEXT_NOT_A_COMMAND');
     expect((await live.lane.call({action:'speak',text:'hello'})).text).toContain('VOICE_SERVER_SPEECH_GAME_ONLY');
     expect(f.ops).not.toContain('say');expect(live.ops).not.toContain('say');
     expect(f.texts).toHaveLength(0);expect(live.texts).toHaveLength(0);
     expect((await f.lane.call({action:'speak',text:'\u{1f98a}'.repeat(100)})).failed).toBeUndefined();
     await eventually(()=>f.changes.some(r=>r.game.state==='sent'));
   }finally{await f.lane.stop();await live.lane.stop();}
 });
 it('continues to accept manual WAV uploads on the server speech setting',async()=>{
   const f=laneFixture({speechSource:'server'});
   try{
     expect((await f.lane.call({action:'upload',audio_handle:'audio:wave'})).failed).toBeUndefined();
     await eventually(()=>f.changes.some(r=>r.game.state==='sent'));
     expect(Buffer.concat(f.parts)).toEqual(wav());expect(f.ops).not.toContain('say');
   }finally{await f.lane.stop();}
 });
 it('keeps an in-flight server say unknown after a world change and never replays it',async()=>{
   const f=laneFixture({speechSource:'server',holdSpeech:true});
   const args={action:'speak',text:'hello',requestId:randomUUID()};
   try{
     await f.lane.call(args);expect(f.ops.filter(op=>op==='say')).toHaveLength(1);
     f.setWorld('minecraft:another');f.lane.sync();
     await eventually(()=>f.changes.some(r=>r.game.state==='unknown'));
     expect((await f.lane.call(args)).data).toMatchObject({game:{state:'unknown'},recipientHeard:'unknown'});
     expect(f.ops.filter(op=>op==='say')).toHaveLength(1);
   }finally{await f.lane.stop();}
 });
 it('exposes measured overlong synthesis as a non-retryable repairable failure, keeping delivered text separate',async()=>{
   let synthesis=0;const server=createServer(async(req,res)=>{synthesis++;for await(const _ of req){}
     res.writeHead(400,{'Content-Type':'application/json'}).end(JSON.stringify({error:'do not copy provider internals',diagnostic:{protocol:'voice-artifact-error/v1',code:'VOICE_AUDIO_DURATION_EXCEEDED',retryable:false,durationMs:38080.7256,maxDurationMs:30000,secret:'do not copy'}}));});
   await new Promise<void>(ok=>server.listen(0,'127.0.0.1',ok));const f=laneFixture({url:'http://127.0.0.1:'+(server.address() as any).port,caption:true,live:true});
   try {const args={action:'speak',text:'This is a complete authored utterance.',requestId:randomUUID()};await f.lane.call(args);
     await eventually(()=>f.changes.some(r=>r.game.state==='failed'&&r.nearbyText?.state==='sent'));
     const row=f.changes.at(-1)!;expect(row.game).toMatchObject({state:'failed',retryable:false,audioError:{code:'VOICE_AUDIO_DURATION_EXCEEDED',durationMs:38080.7256,maxDurationMs:30000},nextStep:expect.stringContaining('更简短的完整台词')});
     expect(JSON.stringify(row)).not.toContain('do not copy');expect(f.ops).not.toContain('begin');expect(f.ops).not.toContain('say');expect(row.broadcast.state).toBe('not-submitted');expect(row.recipientHeard).toBe('unknown');
     await f.lane.call(args);expect(synthesis).toBe(1);expect(f.texts).toHaveLength(1);
   }finally{await f.lane.stop();server.closeAllConnections();await new Promise<void>(ok=>server.close(()=>ok()));}
 });
 it.each(['not-json',JSON.stringify({diagnostic:{protocol:'voice-artifact-error/v1',code:'VOICE_AUDIO_DURATION_EXCEEDED',durationMs:1,maxDurationMs:30000,retryable:false}}),'x'.repeat(10000)])('bounds and distrusts producer error bodies (%#)',async body=>{
   const server=createServer(async(req,res)=>{for await(const _ of req){}res.writeHead(400,{'Content-Type':'application/json'}).end(body);});
   await new Promise<void>(ok=>server.listen(0,'127.0.0.1',ok));const f=laneFixture({url:'http://127.0.0.1:'+(server.address() as any).port});
   try{await f.lane.call({action:'speak',text:'hello'});await eventually(()=>f.changes.some(r=>r.game.state==='failed'));const row=f.changes.at(-1)!;
     expect(row.game.reason).toBe('Error: VOICE_ARTIFACT_HTTP_400');expect(row.game.audioError).toBeUndefined();expect(f.ops).not.toContain('begin');
   }finally{await f.lane.stop();server.closeAllConnections();await new Promise<void>(ok=>server.close(()=>ok()));}
 });
 it('never uploads explicitly incomplete generated audio or replaces false with unknown',async()=>{
   const server=createServer(async(req,res)=>{for await(const _ of req){}res.writeHead(200,{'Content-Type':'audio/wav','X-Voice-Generation-Complete':'false'}).end(wav());});
   await new Promise<void>(ok=>server.listen(0,'127.0.0.1',ok));const f=laneFixture({url:'http://127.0.0.1:'+(server.address() as any).port});
   try {await f.lane.call({action:'speak',text:'不应播放的截断台词。'});await eventually(()=>f.changes.some(r=>r.game.state==='failed'));
     expect(f.changes.at(-1)!.generationComplete).toBe(false);expect(f.ops).not.toContain('begin');}
   finally{await f.lane.stop();server.closeAllConnections();await new Promise<void>(ok=>server.close(()=>ok()));}
 });
 it('acknowledges without blocking a body queue, and persists same-ID dedup across instances',async()=>{const dir=await mkdtemp(join(tmpdir(),'mc-voice-')),file=join(dir,'ledger.json'),f=laneFixture({file}),id=randomUUID();
   const admission=await f.lane.call({action:'upload',audio_handle:'audio:1',requestId:id});expect(admission.failed).toBeUndefined();expect((admission.data as any).recipientHeard).toBe('unknown');
   await eventually(()=>f.changes.some(r=>r.game.state==='sent'));const count=f.ops.filter(op=>op==='begin').length;
   await f.lane.call({action:'upload',audio_handle:'audio:1',requestId:id});expect(f.ops.filter(op=>op==='begin').length).toBe(count);await f.lane.stop();
   expect(JSON.parse(await readFile(file,'utf8')).requests[0].game.state).toBe('sent');
   const next=laneFixture({file});await next.lane.call({action:'upload',audio_handle:'audio:1',requestId:id});expect(next.ops).not.toContain('begin');await next.lane.stop();
 });
 it('keeps game-only output separate and labels transcript native-world delivery without inventing source world',async()=>{const f=laneFixture();await f.lane.call({});const row={type:'nearby_voice',speaker:'小鱼',speakerUuid:randomUUID(),utteranceId:randomUUID(),text:'我在这里'};
   wire(f.b,row);expect(f.heard[0].row.speakerUuid).toBe(row.speakerUuid);expect(f.heard[0].world.key).toBe('minecraft:town');expect(f.heard[0].row.world).toBeUndefined();
   f.setWorld('minecraft:other_town');f.lane.sync();wire(f.b,row);expect(f.heard.length).toBe(1);expect(f.b._client.listenerCount('custom_payload')).toBe(1);await f.lane.stop();
 });
 it('live mode fans out exactly one generated WAV; broadcast failure does not erase game transmission',async()=>{
   let synthesis=0,broadcast=0;const bytes=wav(),server=createServer(async(req,res)=>{if(req.url==='/api/voice-artifacts'){synthesis++;for await(const _ of req){}res.writeHead(200,{'Content-Type':'audio/wav','X-Voice-Generation-Complete':'null'}).end(bytes);}else {broadcast++;res.writeHead(503).end();}});
   await new Promise<void>(ok=>server.listen(0,'127.0.0.1',ok));const url='http://127.0.0.1:'+(server.address() as any).port,f=laneFixture({url,live:true});
   try {const id=randomUUID();await f.lane.call({action:'speak',text:'小鱼，等我一下。',requestId:id});await eventually(()=>f.changes.some(r=>r.game.state==='sent'&&r.broadcast.state==='failed'));
     expect(synthesis).toBe(1);expect(broadcast).toBe(1);expect(Buffer.concat(f.parts)).toEqual(bytes);expect(f.ops).not.toContain('say');const row=f.changes.at(-1)!;expect(row.generationComplete).toBeNull();expect(row.audioSha256).toBe(createHash('sha256').update(bytes).digest('hex'));
   }finally{await f.lane.stop();server.closeAllConnections();await new Promise<void>(ok=>server.close(()=>ok()));}
 });
 it('world change cancels a pending synthesis before audio upload or broadcast',async()=>{let release!:()=>void;const waiting=new Promise<void>(ok=>{release=ok;});const server=createServer(async(req,res)=>{for await(const _ of req){}await waiting;res.end(wav());});await new Promise<void>(ok=>server.listen(0,'127.0.0.1',ok));
   const f=laneFixture({url:'http://127.0.0.1:'+(server.address() as any).port});try {await f.lane.call({action:'speak',text:'我过来了'});f.setWorld('minecraft:another');f.lane.sync();release();await eventually(()=>f.changes.some(r=>r.game.state==='unknown'));expect(f.ops).not.toContain('begin');}
   finally{release();await f.lane.stop();server.closeAllConnections();await new Promise<void>(ok=>server.close(()=>ok()));}
 });
 it('does not admit two concurrent uploads or reuse one request for different content',async()=>{const f=laneFixture(),id=randomUUID();const [one,two]=await Promise.all([f.lane.call({action:'upload',audio_handle:'h',requestId:id}),f.lane.call({action:'upload',audio_handle:'h',requestId:randomUUID()})]);expect([one,two].filter(r=>r.failed).length).toBe(1);
   await eventually(()=>f.changes.some(r=>r.game.state==='sent'));const conflict=await f.lane.call({action:'speak',text:'changed',requestId:id});expect(conflict.failed).toBe(true);await f.lane.stop();
 });
});

describe('paired nearby text and latency',()=>{
 it('sends durable text before slow TTS finishes and never repeats either effect for the same request',async()=>{
   const dir=await mkdtemp(join(tmpdir(),'paired-voice-')),file=join(dir,'ledger.json'),id=randomUUID();
   let release!:()=>void,syntheses=0;const waiting=new Promise<void>(ok=>{release=ok;});
   const server=createServer(async(req,res)=>{syntheses++;for await(const _ of req){}await waiting;res.end(wav());});
   await new Promise<void>(ok=>server.listen(0,'127.0.0.1',ok));const url='http://127.0.0.1:'+(server.address() as any).port;
   const f=laneFixture({file,url,caption:true});
   try {const args={action:'speak',text:'小鱼，我在这里。',requestId:id};await f.lane.call(args);
     await eventually(()=>f.texts.length===1&&syntheses===1);expect(f.ops).not.toContain('begin');
     expect(f.texts[0]).toMatchObject({text:args.text,voiceRequestId:id,recipientRead:'unknown'});
     await f.lane.call(args);expect(f.texts).toHaveLength(1);release();
     await eventually(()=>f.changes.some(r=>r.game.state==='sent'&&r.nearbyText?.state==='sent'));
     const row=f.changes.at(-1)!;expect(row.timings?.serverSentAt).toBeTruthy();
     expect(Date.parse(row.nearbyText!.deliveries[0]!.sentAt)).toBeLessThanOrEqual(Date.parse(row.timings!.audioReadyAt!));
     await f.lane.stop();const next=laneFixture({file,url,caption:true});
     await next.lane.call(args);expect(next.texts).toHaveLength(0);expect(next.ops).not.toContain('begin');expect(syntheses).toBe(1);await next.lane.stop();
   }finally{release();await f.lane.stop();server.closeAllConnections();await new Promise<void>(ok=>server.close(()=>ok()));}
 });
 it('keeps a delivered caption when generated audio is incomplete, with no server TTS or upload',async()=>{
   const server=createServer(async(req,res)=>{for await(const _ of req){}res.writeHead(200,{'X-Voice-Generation-Complete':'false'}).end(wav());});
   await new Promise<void>(ok=>server.listen(0,'127.0.0.1',ok));const f=laneFixture({url:'http://127.0.0.1:'+(server.address() as any).port,caption:true});
   try {await f.lane.call({action:'speak',text:'文字已发，音频仍需核验。'});await eventually(()=>f.changes.some(r=>r.game.state==='failed'&&r.nearbyText?.state==='sent'));
     expect(f.texts).toHaveLength(1);expect(f.ops).not.toContain('begin');expect(f.ops).not.toContain('say');
   }finally{await f.lane.stop();server.closeAllConnections();await new Promise<void>(ok=>server.close(()=>ok()));}
 });
 it('splits only long chat transport at Unicode-safe limits, never the synthesis request',async()=>{
   const text='一起去探索🦊。'.repeat(45);let synthesis=0,body:any;
   const server=createServer(async(req,res)=>{synthesis++;let raw='';for await(const chunk of req)raw+=chunk;body=JSON.parse(raw);res.end(wav());});
   await new Promise<void>(ok=>server.listen(0,'127.0.0.1',ok));const f=laneFixture({url:'http://127.0.0.1:'+(server.address() as any).port,caption:true});
   try {await f.lane.call({action:'speak',text});await eventually(()=>f.changes.some(r=>r.nearbyText?.state==='sent'));
     expect(f.texts.length).toBeGreaterThan(1);expect(f.texts.map(r=>r.text).join('')).toBe(text);expect(f.texts.every(r=>r.text.length<=256&&r.text.isWellFormed())).toBe(true);
     expect(synthesis).toBe(1);expect(body.text).toBe(text);
   }finally{await f.lane.stop();server.closeAllConnections();await new Promise<void>(ok=>server.close(()=>ok()));}
 });
 it('does not fall back to another text channel when the adapter has no nearby route',async()=>{
   const f=laneFixture();try{const result=await f.lane.call({action:'upload',audio_handle:'audio:1',text:'仅附近'});
     expect(result.data).toMatchObject({nearbyText:{state:'unavailable'}});await eventually(()=>f.changes.some(r=>r.game.state==='sent'));expect(f.texts).toHaveLength(0);
   }finally{await f.lane.stop();}
 });
 it('prevents command/newline injection into captions without discarding an independent audio upload',async()=>{
   for(const text of ['/tell Other private','hello\n/command']){const f=laneFixture({caption:true});try{
     await f.lane.call({action:'upload',audio_handle:'audio:1',text});await eventually(()=>f.changes.some(r=>r.game.state==='sent'));
     expect(f.texts).toHaveLength(0);expect(f.changes.at(-1)?.nearbyText?.state).toBe('failed');
   }finally{await f.lane.stop();}}
 });
 it('does not send delayed caption fragments or audio to a new world',async()=>{
   const f=laneFixture({caption:true});try{await f.lane.call({action:'upload',audio_handle:'audio:1',text:'甲'.repeat(600)});
     await eventually(()=>f.texts.length===1);f.setWorld('minecraft:other');f.lane.sync();await f.lane.stop();expect(f.texts).toHaveLength(1);
     expect(f.changes.at(-1)?.nearbyText?.state).toBe('failed');
   }finally{await f.lane.stop();}
 });
 it('checks cancellation within an upload burst and does not finish partial audio',async()=>{
   const b=bot(),voice=attachProximityVoice(b),id=randomUUID(),abort=new AbortController(),ops:string[]=[];let frames=0;
   b.on('write',(_name:string,p:any)=>{if(p.channel!=='mcagent:voice')return;if(p.data[0]===2){frames++;abort.abort();}else{const r=JSON.parse(p.data.subarray(1));ops.push(r.op);if(r.op==='begin')receipt(b,id,'uploading');}});
   expect((await voice.upload(wav(3),{requestId:id,signal:abort.signal})).state).toBe('unknown');expect(frames).toBe(1);expect(ops).not.toContain('finish');voice.close();
 });
});

it('rejects unverified new speech before either output, preserving idempotent reads of an earlier request',async()=>{
  const f=laneFixture({speechSource:'server',caption:true});
  let blocked=false;
  const refusal={failed:true,text:'not confirmed',data:{sent:false,terminal:true}};
  (f.lane as any).options.speechRejection=()=>blocked?refusal:undefined;
  const args={action:'speak',requestId:randomUUID(),text:'大家都到了'};
  try{
    expect((await f.lane.call(args)).failed).toBeUndefined();
    await eventually(()=>f.changes.some(r=>r.game.state==='sent'&&r.nearbyText?.state==='sent'));
    blocked=true;
    expect((await f.lane.call(args)).data).toMatchObject({game:{state:'sent'}});
    const other=randomUUID();
    expect(await f.lane.call({...args,requestId:other})).toEqual(refusal);
    expect((await f.lane.call({action:'status',requestId:other})).text).toContain('VOICE_REQUEST_NOT_IN_THIS_CLIENT_LEDGER');
    expect(f.texts).toHaveLength(1);
    expect(f.ops.filter(op=>op==='say')).toHaveLength(1);
  }finally{await f.lane.stop();}
});
