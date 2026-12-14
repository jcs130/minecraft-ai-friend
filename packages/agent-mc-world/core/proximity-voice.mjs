// Canonical dependency-free mcagent:voice client; never creates a connection or model.
import {randomUUID,createHash} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {readNearbySpeaker} from './nearby-speaker.mjs';
const CHANNEL='mcagent:voice',UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const terminal=new Set(['sent','failed','cancelled','unknown','not_found']);
const states=new Set([...terminal,'uploading','queued','playing','subscribed']),attached=new WeakMap();
export function inspectVoiceWav(wav){
  return inspectPcmWav(wav,4*1024*1024,30000);
}
export function inspectPcmWav(wav,maxBytes,maxMs){
  if(!Buffer.isBuffer(wav)||wav.length<44||wav.length>maxBytes||wav.toString('ascii',0,4)!=='RIFF'||wav.toString('ascii',8,12)!=='WAVE')throw Error('VOICE_PCM16_WAV_REQUIRED');
  let fmt,bytes,offset;
  for(let at=12;at+8<=wav.length;){const size=wav.readUInt32LE(at+4),kind=wav.toString('ascii',at,at+4);
    if(kind==='data'){offset=at+8;bytes=size;break;}
    if(at+8+size>wav.length)throw Error('VOICE_WAV_TRUNCATED');
    if(kind==='fmt '){if(size<16)throw Error('VOICE_PCM16_WAV_REQUIRED');fmt={format:wav.readUInt16LE(at+8),channels:wav.readUInt16LE(at+10),sampleRate:wav.readUInt32LE(at+12),bits:wav.readUInt16LE(at+22)};}
    at+=8+size+(size%2);
  }
  if(!fmt||fmt.format!==1||fmt.bits!==16||![1,2].includes(fmt.channels)||fmt.sampleRate<8000||fmt.sampleRate>96000||!offset||!bytes||offset+bytes>wav.length||bytes%(fmt.channels*2))throw Error('VOICE_PCM16_WAV_REQUIRED');
  const durationMs=bytes/(fmt.channels*2*fmt.sampleRate)*1000;if(durationMs<100||durationMs>maxMs)throw Error(maxMs===30000?'VOICE_DURATION_0_1_TO_30_SECONDS':'SVC_PROGRAM_DURATION_EXCEEDED');
  return{...fmt,durationMs,bytes:wav.length,samples:bytes/(fmt.channels*2)};
}
export function attachProximityVoice(bot,{onHearing,onResult,isAuthenticated,seenUtterances=new Set(),timeoutMs=110000,captionsOnly=false}={}){
  const ready=()=>bot?._client?.state==='play'&&(!isAuthenticated||isAuthenticated());
  if(!ready())throw Error('VOICE_AUTHENTICATED_PLAY_REQUIRED');
  if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>300000)throw Error('VOICE_TIMEOUT_INVALID');
  if(captionsOnly&&(!onHearing||attached.has(bot)))throw Error('VOICE_CAPTIONS_UNAVAILABLE');
  attached.get(bot)?.close();
  const pending=new Map(),lastResults=new Map();let closed=false,uploading=false;
  let subscriptionId=null,requestedAt=0,leaseUntil=0,listener=null;
  const self=()=>{
    const id=bot.player?.uuid??bot.entity?.uuid??bot._client.uuid;
    return typeof id==='string'&&UUID.test(id)?id.toLowerCase():null;
  };
  const serverHearingReady=()=>captionsOnly&&!closed&&ready()&&Date.now()<leaseUntil&&listener!==null&&listener===self();
  const send=row=>{if(closed||!ready())throw Error('VOICE_NOT_CONNECTED');bot._client.write('custom_payload',{channel:CHANNEL,data:Buffer.concat([Buffer.from([1]),Buffer.from(JSON.stringify(row))])});};
  const subscribe=()=>{
    subscriptionId=randomUUID();requestedAt=Date.now();
    send({op:'subscribe',requestId:subscriptionId,captions:onHearing?'events':'chat'});
  };
  const register=()=>{
    subscriptionId=null;leaseUntil=0;listener=null;
    if(closed||!ready())return;
    bot._client.write('custom_payload',{channel:'minecraft:register',data:Buffer.from(CHANNEL)});
    subscribe();
  };
  const payload=packet=>{
    if(closed||!ready()||packet.channel!==CHANNEL||!Buffer.isBuffer(packet.data)||packet.data[0]!==1||packet.data.length>16001)return;
    let row;try{row=JSON.parse(packet.data.subarray(1).toString('utf8'));}catch{return;}
    if(!row||typeof row!=='object'||Array.isArray(row))return;
    if(row.type==='nearby_voice'){
      if(captionsOnly&&!serverHearingReady())return;
      if(typeof row.text!=='string'||!row.text.trim()||row.text.length>4000||!UUID.test(row.utteranceId??'')||!UUID.test(row.speakerUuid??'')||typeof row.speaker!=='string'||row.speaker.length>64)return;
      const key=row.speakerUuid.toLowerCase()+':'+row.utteranceId.toLowerCase();if(seenUtterances.has(key))return;
      seenUtterances.add(key);while(seenUtterances.size>512)seenUtterances.delete(seenUtterances.values().next().value);
      const speakerOrigin=readNearbySpeaker(row.speakerOrigin,row.speakerUuid);
      onHearing?.({type:'nearby_voice',speaker:row.speaker,speakerUuid:row.speakerUuid,utteranceId:row.utteranceId,text:row.text,
        ...(speakerOrigin?{speakerOrigin}:{})});return;
    }
    if(row.type!=='voice_result'||!UUID.test(row.requestId??'')||!states.has(row.state))return;
    if(captionsOnly){
      if(row.requestId!==subscriptionId)return;
      subscriptionId=null;listener=self();
      // A subscription alone says nothing about microphone ASR. Bound leases
      // from send time so late or replayed replies cannot extend coverage.
      leaseUntil=row.state==='subscribed'&&row.captionMode==='events'&&row.captionsEnabled===true&&
        row.asrCoverage==='svc_microphone_best_effort'&&row.asrReady===true&&
        typeof row.listenerId==='string'&&row.listenerId.toLowerCase()===listener&&
        Number.isSafeInteger(row.asrLeaseMs)&&row.asrLeaseMs>0?requestedAt+Math.min(row.asrLeaseMs,30000):0;
      return;
    }
    const details=row;
    row={type:'voice_result',requestId:row.requestId,state:row.state,reason:typeof row.reason==='string'?row.reason.slice(0,240):''};
    if(typeof details.nextStep==='string')row.nextStep=details.nextStep.replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,600);
    // A server send event cannot attest that a client actually played or heard audio.
    if(details.actualHearingVerified===false)row.actualHearingVerified=false;
    const d=details.delivery;
    if(d&&Number.isSafeInteger(d.packetOffers)&&d.packetOffers>=0&&d.packetOffers<=1_000_000&&Number.isSafeInteger(d.listenerCount)&&d.listenerCount>=0&&d.listenerCount<=128&&typeof d.listenersTruncated==='boolean')
      row.delivery={packetOffers:d.packetOffers,listenerCount:d.listenerCount,listenersTruncated:d.listenersTruncated};
    lastResults.set(row.requestId,row);while(lastResults.size>128)lastResults.delete(lastResults.keys().next().value);
    onResult?.(row);const wait=pending.get(row.requestId);if(!wait)return;
    wait.last=row;if(wait.until(row)){clearTimeout(wait.timer);pending.delete(row.requestId);wait.resolve(row);}
  };
  const exchange=(row,until=result=>terminal.has(result.state),signal)=>{
    if(captionsOnly)throw Error('VOICE_CAPTIONS_ONLY');
    if(!UUID.test(row.requestId??''))throw Error('VOICE_REQUEST_UUID_REQUIRED');if(pending.has(row.requestId))throw Error('VOICE_REQUEST_ALREADY_PENDING');
    return new Promise((resolve,reject)=>{
      const finish=value=>{clearTimeout(wait.timer);signal?.removeEventListener('abort',abort);pending.delete(row.requestId);resolve(value);};
      const abort=()=>finish({requestId:row.requestId,state:'unknown',reason:'VOICE_CANCELLED_QUERY_SAME_REQUEST_DO_NOT_REPLAY'});
      const wait={resolve:finish,until,last:null,timer:setTimeout(()=>finish({type:'voice_result',requestId:row.requestId,state:'unknown',reason:'VOICE_TIMEOUT_QUERY_SAME_REQUEST_DO_NOT_REPLAY',lastState:wait.last?.state??null}),timeoutMs)};
      if(signal?.aborted){abort();return;}
      signal?.addEventListener('abort',abort,{once:true});pending.set(row.requestId,wait);
      try{send(row);}catch(error){clearTimeout(wait.timer);signal?.removeEventListener('abort',abort);pending.delete(row.requestId);reject(error);}});
  };
  const ended=()=>close(false);
  const close=(unregister=true)=>{if(closed)return;
    // Other transports may still require speaker_binding on this same channel.
    if(captionsOnly)unregister=false;
    if(unregister&&onHearing&&ready())try{send({op:'subscribe',requestId:randomUUID(),captions:'chat'});}catch{}
    if(unregister&&bot?._client?.state==='play')try{bot._client.write('custom_payload',{channel:'minecraft:unregister',data:Buffer.from(CHANNEL)});}catch{}
    closed=true;bot._client.off('custom_payload',payload);bot.off('spawn',register);bot.off('end',ended);
    for(const [requestId,wait]of pending){clearTimeout(wait.timer);wait.resolve({requestId,state:'unknown',reason:'VOICE_CONNECTION_ENDED_DO_NOT_REPLAY'});}pending.clear();if(attached.get(bot)?.close===close)attached.delete(bot);
  };
  const voice={
    serverHearingReady,
    refreshHearing(){
      if(!captionsOnly||closed||!ready()||Date.now()-requestedAt<20000)return;
      try{subscribe();}catch{subscriptionId=null;leaseUntil=0;}
    },
    say(text,{requestId=randomUUID(),voice,signal}={}){if(typeof text!=='string'||!text.trim()||text.length>200)throw Error('VOICE_TEXT_MAX_200');return exchange({op:'say',requestId,text,...(voice?{voice}:{})},undefined,signal);},
    status(requestId){return exchange({op:'status',requestId},()=>true);},
    async upload(wav,{requestId=randomUUID(),signal}={}){
      if(uploading)throw Error('VOICE_UPLOAD_ALREADY_PENDING');inspectVoiceWav(wav);uploading=true;
      try{const result=await exchange({op:'begin',requestId,format:'wav',bytes:wav.length,sha256:createHash('sha256').update(wav).digest('hex')},row=>row.state==='uploading'||row.state==='queued'||row.state==='playing'||terminal.has(row.state),signal);
        if(result.state!=='uploading')return result;const raw=Buffer.from(requestId.replaceAll('-',''),'hex');
        for(let at=0,sequence=0;at<wav.length;at+=16384,sequence++){
          if(closed||!ready()||signal?.aborted)return{requestId,state:'unknown',reason:'VOICE_UPLOAD_CONNECTION_CHANGED_OR_CANCELLED_DO_NOT_REPLAY'};
          const last=lastResults.get(requestId);if(last&&terminal.has(last.state))return last;
          const header=Buffer.alloc(21);header[0]=2;raw.copy(header,1);header.writeInt32BE(sequence,17);bot._client.write('custom_payload',{channel:CHANNEL,data:Buffer.concat([header,wav.subarray(at,at+16384)])});
          // Yield every bounded 64 KiB burst so cancellation, incoming receipts and
          // the existing game connection can progress; no fixed sleep per packet.
          if((sequence+1)%4===0||at+16384>=wav.length)await sleep(0);
        }return exchange({op:'finish',requestId},undefined,signal);
      }finally{uploading=false;}
    },close,
  };
  bot._client.on('custom_payload',payload);bot.on('spawn',register);bot.once('end',ended);attached.set(bot,voice);
  try{register();}catch(error){close(false);throw error;}
  return voice;
}
