import { createHash, randomUUID } from 'node:crypto';
import { inspectVoiceWav } from './proximity-voice.mjs';
import type { ChatDeliveryReceipt } from '../src/contracts/chat-delivery.ts';
import type { SimpleVoiceChatResult } from '../src/simple-voice-chat.ts';

interface Connection {
  current(): boolean;
  /** An outbound public send can only stand in for an untargeted nearby voice call. */
  canReuseForPublicVoice?(): boolean;
  send(bytes:Buffer, requestId:string, signal:AbortSignal):Promise<{state:string;frames?:number;reason?:string;timing?:SimpleVoiceChatResult['timing']}>;
}
type SpeechSource = { chatId: string } | { nearbyReplyId: string };
type Receipt = SpeechSource & {
  requestId:string; state:string; recipientHeard:'unknown'; frames?:number;
  sha256?:string; reason?:string; at:string;
  timing?: SimpleVoiceChatResult['timing'];
};
const crossToolWindowMs = 5_000;
const speechKey = (text: string) => createHash('sha256').update(text.trim()).digest('hex');

/** A confirmed text send or scoped voice reply owns one artifact and no body lease. */
export class SvcPublicSpeech {
  private tail:Promise<void> = Promise.resolve();
  private lifetime = new AbortController();
  private recent = new Map<string,Receipt>();
  private readonly chatMatches = new Map<string, { key: string; admittedAt: number; producer: string; current: () => boolean }>();
  private pending = 0;

  constructor(private readonly publish:(receipt:Readonly<Receipt>)=>void = ()=>{}) {}
  status() { return [...this.recent.values()].slice(-8).map(row=>({...row})); }
  receipt(requestId: string) {
    const row = [...this.recent.values()].find(receipt => receipt.requestId === requestId);
    return row ? { ...row } : null;
  }
  /** Reuse only recently admitted public chat sent through this exact microphone route. */
  recentChatSpeech(text: string, producer: string, now = Date.now()) {
    const match = this.chatMatches.get(speechKey(text));
    if (!match || match.producer !== producer || now < match.admittedAt || now - match.admittedAt >= crossToolWindowMs || !match.current()) return;
    const row = this.recent.get(match.key);
    if (row && 'chatId' in row && ['queued', 'synthesizing', 'uploading', 'sent'].includes(row.state)) return { ...row };
  }
  disconnect() {
    this.lifetime.abort();
    this.lifetime = new AbortController();
    this.chatMatches.clear();
  }
  enqueue(chat:ChatDeliveryReceipt, producer:string|undefined, connection:Connection|null) {
    if (!producer || chat.channel!=='public' || chat.to || chat.voiceRequestId || chat.status!=='sent') return;
    return this.enqueueSpeech('chat:' + chat.id, { chatId: chat.id }, chat.text, chat.sentAt, producer, connection);
  }

  enqueueNearby(reply: { id: string; text: string }, producer: string, connection: Connection) {
    if (!reply.id.trim() || reply.id.length > 200 || reply.text.length > 300) return;
    return this.enqueueSpeech('nearby:' + reply.id, { nearbyReplyId: reply.id },
      reply.text, new Date().toISOString(), producer, connection);
  }

  private enqueueSpeech(key: string, source: SpeechSource, text: string, at: string, producer: string, connection: Connection | null) {
    if (!text.trim() || /^\s*\//u.test(text)) return;
    const previous = this.recent.get(key);
    if (previous) return previous.requestId;
    if ('nearbyReplyId' in source && (!connection?.current() || this.pending >= 8)) return;
    const requestId = randomUUID();
    const receipt: Receipt = { ...source, requestId, state: 'queued', recipientHeard: 'unknown', at };
    this.recent.set(key, receipt);
    while(this.recent.size>128)this.recent.delete(this.recent.keys().next().value!);
    const record=(state:string,reason?:string)=>{
      receipt.state=state;
      if(reason)receipt.reason=reason;
      this.publish({...receipt});
    };
    if (!connection || !connection.current()) { record('failed','SVC_NOT_READY'); return requestId; }
    if(this.pending>=8){record('failed','SVC_PUBLIC_QUEUE_FULL');return requestId;}
    if ('chatId' in source && connection.canReuseForPublicVoice?.() === true) {
      const digest = speechKey(text);
      this.chatMatches.delete(digest);
      this.chatMatches.set(digest, { key, admittedAt: Date.now(), producer,
        current: () => connection.current() && connection.canReuseForPublicVoice?.() === true });
      while (this.chatMatches.size > 128) this.chatMatches.delete(this.chatMatches.keys().next().value!);
    }
    this.pending++;
    const signal=AbortSignal.any([this.lifetime.signal,AbortSignal.timeout(60_000)]);
    const current=()=>{signal.throwIfAborted();if(!connection.current())throw Error('SVC_CONNECTION_CHANGED');};
    this.tail=this.tail.then(async()=>{
      try {
        current();
        const url=new URL(producer);
        if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.search||url.hash)throw Error('SVC_ARTIFACT_URL_INVALID');
        url.pathname=url.pathname.replace(/\/$/,'')+'/api/voice-artifacts';
        record('synthesizing');
        const response=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},redirect:'error',
          body:JSON.stringify({requestId,text}),signal});
        const reader=response.body?.getReader();
        if(!reader)throw Error('SVC_ARTIFACT_EMPTY');
        const chunks:Uint8Array[]=[];
        try {
          if(!response.ok){
            let detail = '';
            try {
              const errChunks: Uint8Array[] = [];
              let errSize = 0;
              while (errSize < 2048) {
                const { value, done } = await reader.read();
                if (done) break;
                errChunks.push(value);
                errSize += value.length;
              }
              const parsed = JSON.parse(Buffer.concat(errChunks).toString('utf8')) as {
                error?: unknown;
                diagnostic?: { code?: unknown };
              };
              const code = typeof parsed?.diagnostic?.code === 'string' ? parsed.diagnostic.code : '';
              const msg = typeof parsed?.error === 'string' ? parsed.error : '';
              detail = [code, msg].filter(Boolean).join(': ').slice(0, 140);
            } catch {}
            throw Error('SVC_ARTIFACT_HTTP_' + response.status + (detail ? ': ' + detail : ''));
          }
          if(response.headers.get('x-voice-artifact-id')!==requestId)throw Error('SVC_ARTIFACT_ID_MISMATCH');
          if(response.headers.get('x-voice-generation-complete')==='false')throw Error('SVC_ARTIFACT_INCOMPLETE');
          let size=0;
          for(;;){const {value,done}=await reader.read();if(done)break;
            size+=value.length;if(size>4*1024*1024)throw Error('SVC_ARTIFACT_TOO_LARGE');chunks.push(value);}
        } finally {await reader.cancel().catch(()=>{});reader.releaseLock();}
        const wav=Buffer.concat(chunks);
        inspectVoiceWav(wav);
        receipt.sha256=createHash('sha256').update(wav).digest('hex');
        const advertised=response.headers.get('x-voice-audio-sha256');
        if(advertised && advertised!==receipt.sha256)throw Error('SVC_ARTIFACT_HASH_MISMATCH');
        current();record('uploading');
        const result=await connection.send(wav,requestId,signal);
        receipt.frames=result.frames;
        if(result.timing)receipt.timing={...result.timing};
        record(result.state,result.reason);
      } catch(error){record(signal.aborted?'cancelled':'failed',String(error).slice(0,180));}
      finally {this.pending--;}
    });
    return requestId;
  }
}
