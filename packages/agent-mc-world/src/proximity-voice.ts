import {attachProximityVoice as attach,inspectVoiceWav as inspect} from '../core/proximity-voice.mjs';
import type { NearbySpeakerOrigin } from '../core/nearby-speaker.mjs';
export { readNearbySpeaker } from '../core/nearby-speaker.mjs';
export type { NearbySpeakerOrigin } from '../core/nearby-speaker.mjs';
export interface ProximityVoiceBot {
 player?:{uuid?:string};entity?:{uuid?:string};
 _client:{uuid?:string;state:string;write(name:string,value:unknown):void;on(name:string,fn:(value:any)=>void):unknown;off(name:string,fn:(value:any)=>void):unknown};
 on(name:string,fn:()=>void):unknown;once(name:string,fn:()=>void):unknown;off(name:string,fn:()=>void):unknown;
}
export interface NearbyVoiceHearing {type:'nearby_voice';speaker:string;speakerUuid:string;utteranceId:string;text:string;speakerOrigin?:NearbySpeakerOrigin}
export interface ProximityVoiceResult {type?:'voice_result';requestId:string;state:'uploading'|'queued'|'playing'|'sent'|'failed'|'cancelled'|'unknown'|'not_found'|'subscribed';reason?:string;lastState?:string|null;nextStep?:string;actualHearingVerified?:false;delivery?:{packetOffers:number;listenerCount:number;listenersTruncated:boolean}}
export interface ProximityVoiceClient {
 /** Only a current, listener-bound SVC microphone ASR lease can suppress local ASR. */
 serverHearingReady?():boolean;
 /** Renew a captions-only subscription from the caller's sync loop. */
 refreshHearing?():void;
 say(text:string,options?:{requestId?:string;voice?:string;signal?:AbortSignal}):Promise<ProximityVoiceResult>;
 upload(wav:Buffer,options?:{requestId?:string;signal?:AbortSignal}):Promise<ProximityVoiceResult>;
 status(requestId:string):Promise<ProximityVoiceResult>;close():void;
}
export interface ProximityVoiceOptions {onHearing?:(row:NearbyVoiceHearing)=>void;onResult?:(row:ProximityVoiceResult)=>void;isAuthenticated?:()=>boolean;seenUtterances?:Set<string>;timeoutMs?:number;
 /** Receive acknowledged captions only. Leave shared channel ownership and all output to the host. */
 captionsOnly?:boolean;
}
export const attachProximityVoice:(bot:ProximityVoiceBot,options?:ProximityVoiceOptions)=>ProximityVoiceClient=attach;
export const inspectVoiceWav:(wav:Buffer)=>{format:number;channels:number;sampleRate:number;bits:number;durationMs:number;bytes:number;samples:number}=inspect;
