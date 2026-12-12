import {
  attachSimpleVoiceChat as attach,
  parseVoicechatSecret as parseSecret,
  createOfficialOpusCodec as officialOpus,
} from '../core/simple-voice-chat.mjs';
import { pcm16Mono48kFromWav as wavToPcm } from '../core/simple-voice-chat-opus.mjs';
import { inspectVoiceWav } from '../core/proximity-voice.mjs';

export interface SimpleVoiceChatOpus {
  kind?: string;
  encode(frame: Int16Array, options?: { program?: boolean }): Promise<Buffer> | Buffer;
  decode?(frame: Buffer): Promise<Int16Array> | Int16Array;
  close?(): void;
}
export interface SimpleVoiceChatBot {
  _client: { state: string; write(name: string, value: unknown): void; on(name: string, fn: (value: any) => void): unknown; off(name: string, fn: (value: any) => void): unknown };
  on(name: string, fn: () => void): unknown;
  once(name: string, fn: () => void): unknown;
  off(name: string, fn: (value?: any) => void): unknown;
}
export interface SimpleVoiceChatResult {
  requestId: string;
  transport: 'simple-voice-chat';
  state: 'sent' | 'cancelled' | 'failed' | 'unknown';
  frames?: number;
  /** Local successful UDP writes of media frames. The ending empty packet is excluded. */
  timing?: { firstFrameAt:string; frameSpanMs:number; maxFrameGapMs:number; underrunCount?:number; maxBufferWaitMs?:number };
  reason?: string;
  recipientHeard: 'unknown';
}
export interface SimpleVoiceChatPlayerState {
  uuid:string; disabled:boolean; disconnected:boolean; groupId:string|null; observedAt:string;
}
export interface SimpleVoiceChatState {
  transport: 'simple-voice-chat';
  compatibilityVersion: number;
  channelPrefix?: 'voicechat' | 'vc';
  connected: boolean;
  udpPort: number | null;
  voiceHost: string;
  /** Last observed native handshake stage, independent of speech synthesis. */
  handshakePhase?: string;
  /** Where the UDP target came from. Does not expose the resolved address. */
  udpTargetSource?: 'advertised' | 'pinned-socket-peer' | 'socket-peer' | 'configured-server' | 'bind-host' | null;
  codec: number | null;
  keepAlive: number | null;
  receivedAudioFrames: number;
  voiceChatDistance: number | null;
  listener?: SimpleVoiceChatPlayerState | null;
  ownPlayer?: SimpleVoiceChatPlayerState | null;
  /** Server AuthenticateAck was received and decrypted (official writeServer layout). Not hearing evidence. */
  udpAuthenticated: boolean;
  /** Server answered ConnectionCheck (official AuthThread second phase). Not hearing evidence. */
  udpValidated: boolean;
  /** The server disabled groups or authenticated self state confirms an ungrouped microphone. */
  publicProximity?: boolean;
  recipientHeard: 'unknown';
}
export interface SimpleVoiceChatClient {
  transport: 'simple-voice-chat';
  compatibilityVersion: number;
  state(listenerUuid?:string): SimpleVoiceChatState;
  ready(signal?: AbortSignal): Promise<SimpleVoiceChatState>;
  upload(wav: Buffer, options?: { requestId?: string; signal?: AbortSignal; whisper?: boolean }): Promise<SimpleVoiceChatResult>;
  /** Send 48 kHz mono PCM frames as produced. Closing the readable signals normal end of input. */
  uploadFrames(source:ReadableStream<Int16Array>, options?:{requestId?:string; signal?:AbortSignal; whisper?:boolean; program?:boolean}):Promise<SimpleVoiceChatResult>;
  close(unregister?: boolean): void;
}
export type SimpleVoiceChatPublicAudio = { sequence: string; opus: Buffer; ended: boolean } & (
  { kind: 'incoming'; speakerUuid: string; channelUuid: string; distance: number; position?: { x: number; y: number; z: number } }
  | { kind: 'outgoing'; requestId: string }
);
export interface SimpleVoiceChatOptions {
  opus: SimpleVoiceChatOpus;
  isAuthenticated?: () => boolean;
  bindHost?: string;
  serverHost?: string;
  udpPort?: number;
  pinnedAddresses?: readonly string[];
  /** Resolve the SecretPacket voice host (may be a DNS name) to an IPv4 address. Fake 198.18/15 answers are rejected. */
  resolveUdpHost?: (host: string) => Promise<string>;
  compatibilityVersion?: number;
  fallbackCompatibilityVersions?: readonly number[];
  channelPrefix?: 'voicechat' | 'vc';
  timeoutMs?: number;
  onAudio?: (row: { kind: string; bytes: number; heard: 'unknown'; opus: Buffer; speakerUuid: string; channelUuid: string; sequence: string; ended: boolean;
    /** Locational packets use the channel ID as sender. These fields carry no identity proof. */
    distance?: number; position?: { x: number; y: number; z: number } }) => void;
  /** Optional in-process monitor of validated proximity packets and successful local writes. */
  publicAudioActive?: () => boolean;
  onPublicAudio?: (row: SimpleVoiceChatPublicAudio) => void;
  onState?: (row: Record<string, unknown>) => void;
}
export const attachSimpleVoiceChat: (bot: SimpleVoiceChatBot, options: SimpleVoiceChatOptions) => SimpleVoiceChatClient = attach;
export const parseVoicechatSecret: (data: Buffer) => {
  port: number; udpHost: string | null; udpPort: number; voiceHost: string;
  codec: number; mtuSize: number; voiceChatDistance: number; keepAlive: number;
  groupsEnabled: boolean; allowRecording: boolean | null; byteLength: number;
} | null = parseSecret;
export const createOfficialOpusCodec: (options: { jar: string; javaPath?: string; classDir?: string; sourcePath?: string }) => SimpleVoiceChatOpus = officialOpus;
export const pcm16Mono48kFromWav: (wav: Buffer) => Int16Array = wavToPcm;
export const SVC_COMPATIBILITY_VERSION = 20 as const;
export const SVC_CHANNELS = [
  'voicechat:secret', 'voicechat:state', 'voicechat:states', 'voicechat:remove_state',
  'voicechat:request_secret', 'voicechat:update_state',
] as const;
export { inspectVoiceWav };
export { SvcHearing, transcribeSvcWav, type SvcHearingOptions, type VoiceSpeaker, type VoiceTranscript } from '../core/svc-hearing.ts';
export {
  SvcAsrManager, resolveSvcAsrPlan,
  type SimpleVoiceChatAsrConfig, type SvcAsrDiagnostic, type SvcAsrMode, type SvcAsrState, type SvcAsrStatus,
} from '../core/svc-asr.ts';
