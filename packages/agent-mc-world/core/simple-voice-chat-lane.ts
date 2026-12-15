import { SvcHearing, transcribeSvcWav, type VoiceSpeaker, type VoiceTranscript } from './svc-hearing.ts';
import { SvcAsrManager, resolveSvcAsrPlan, type SimpleVoiceChatAsrConfig, type SvcAsrDiagnostic } from './svc-asr.ts';
import { SvcPerformance, songEndpoint } from './svc-performance.ts';
import { SvcPublicSpeech } from './svc-public-speech.ts';
import { withSvcSpeechFloor, type SvcSpeechFloorConfig, type SvcSpeechFloorEvent } from './svc-speech-floor.ts';
import type { ChatDeliveryReceipt } from '../src/contracts/chat-delivery.ts';
import { localWavTranscriber } from './local-asr.ts';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { ToolDef } from './support/host-contract.ts';
import { attachSimpleVoiceChat, createOfficialOpusCodec, type SimpleVoiceChatClient, type SimpleVoiceChatOpus, type SimpleVoiceChatOptions, type SimpleVoiceChatPublicAudio, type SimpleVoiceChatResult } from '../src/simple-voice-chat.ts';
import { inspectVoiceWav } from './proximity-voice.mjs';
import { resolveMinecraftConnectEndpoint } from './connect-endpoint.ts';
import type { SvcViewerAudio } from './svc-viewer-audio.ts';

/** Resolve an SVC voice host with the same public-DNS fallback as the game connection (box/fake-IP resolvers). */
export async function resolveSvcUdpHost(host: string): Promise<string> {
  const endpoint = await resolveMinecraftConnectEndpoint({ host, port: 24454, publicDnsFallback: true });
  return endpoint.host;
}

export interface SimpleVoiceChatConfig {
  enabled: boolean;
  /** Optional activation mode: 'on' (default when enabled), 'auto' (probe server SVC channels/commands first), 'off'. */
  mode?: 'auto' | 'on' | 'off';
  /** Optional official Simple Voice Chat jar for the Concentus codec. Not a TTS credential. */
  officialJar: string;
  javaPath: string;
  compatibilityVersion: number;
  bindHost?: string;
  /** Override the remote UDP port for a server behind an operator-provided port mapping. */
  udpPort?: number;
  transcriptionEndpoint?: string;
  /** Prefer acknowledged server captions for players. SVC playback and positional NPC hearing stay independent. */
  preferServerTranscripts?: boolean;
  publicChatArtifactUrl?: string;
  /** Opt in to live public proximity audio in this connection's web viewer. */
  viewerAudio?: boolean;
  /** Opt in to the host's shared audible playback queue. */
  speechFloor?: SvcSpeechFloorConfig;
  asr?: SimpleVoiceChatAsrConfig;
}
export interface NearbyVoiceReply {
  /** Stable ID of one authored reply, used for deduplication. */
  id: string;
  text: string;
  speakerUuid: string;
}

export interface SimpleVoiceChatContext {
  bot: Parameters<typeof attachSimpleVoiceChat>[0];
  stillCurrent(): boolean;
  /** Unlike UDP authentication, hearing is scoped to one ready world revision. */
  hearingScope?(): string | null;
  /** Keep a bound UDP socket during a readiness gap. Never authorizes media. */
  retainSession?(): boolean;
  /** Optional live server capability probe for mode:'auto'. */
  serverSvcProbe?(): { supported: boolean; channelPrefix: 'voicechat' | 'vc' };
  speaker?(uuid:string):VoiceSpeaker | undefined;
  hasCaption?(speakerUuid:string, channelUuid:string, capturedAt:number):boolean;
  /** Resolve a server-attested locational channel to the current visible projection, never by name. */
  positionVoiceSpeaker?(channelUuid:string):string | undefined;
  /** Current listener feet, only while the world is ready. Never used to infer speaker identity. */
  listenerPosition?(): { x: number; y: number; z: number } | undefined;
  nearbySpeaker?(uuid: string, distance: number, requireSoleNearby?: boolean): boolean;
  deliver?(row:VoiceTranscript):void;
}

type HearingFrame = Parameters<NonNullable<SimpleVoiceChatOptions['onAudio']>>[0];
const uuidPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
function inRange(live:SimpleVoiceChatContext, position: HearingFrame['position'], distance:number) {
  const me=live.listenerPosition?.();
  return !!me && !!position && Number.isFinite(distance) && distance > 0
    && Math.hypot(position.x-me.x,position.y-me.y,position.z-me.z)<=distance;
}

export const SIMPLE_VOICE_CHAT_TOOL: Omit<ToolDef, 'handler'> = {
  name: 'mc_svc', tags: ['speak'], bodyControl: 'independent',
  description: 'Native Simple Voice Chat client on the current authenticated connection. '
    + 'This is not mc_voice / mcagent:voice. {} reports handshake state. '
    + '{action:"upload",audio_handle,requestId?} sends a PCM16 WAV (0.1–30s) as official 48 kHz 20 ms Opus frames after request_secret and UDP auth. '
    + 'For nearby singing, songs lists available vocal track IDs; perform(trackId,requestId) returns immediately; status/cancel use that same requestId. Speech takes microphone priority and the song resumes. No body lease. '
    + 'sent means frames were written to UDP, not that anyone heard them. Cancel with AbortSignal via the host; close() leaves no UDP socket. '
    + 'Disabled by default. Requires an Opus codec (official SVC jar Concentus, or a provided codec).',
  parameters: { type: 'object', additionalProperties: false, properties: {
    action: { type: 'string', enum: ['status', 'upload', 'songs', 'perform', 'cancel'] },
    trackId:{type:'string',pattern:'^[A-Za-z0-9_-]{1,128}$'},
    audio_handle: { type: 'string', minLength: 1, maxLength: 300 },
    requestId: { type: 'string', format: 'uuid' },
    whisper: { type: 'boolean' },
    listenerUuid: {type:'string',format:'uuid',description:'status: read one player’s server-reported SVC state; null means unknown.'},
  } },
};

export class SimpleVoiceChatLane {
  private readonly publicSpeech = new SvcPublicSpeech(row=>this.options.publicSpeechReceipt?.({...row}));
  private uploadTail:Promise<void>=Promise.resolve();
  private floorLifetime = new AbortController();
  private readonly recentFloor = new Map<string, SvcSpeechFloorEvent>();
  private readonly performance=new SvcPerformance(row=>this.options.performanceReceipt?.({...row}));
  private microphone<T>(run:()=>Promise<T>):Promise<T>{
    const result=this.uploadTail.then(run);
    this.uploadTail=result.then(()=>{},()=>{});
    return result;
  }
  /** A single microphone stream serves captions, authored speech and file uploads. */
  private upload(client:SimpleVoiceChatClient, wav:Buffer, options:Parameters<SimpleVoiceChatClient['upload']>[1],
      nearbyStillAvailable?: () => boolean) {
    const scope=this.context;
    this.performance.yieldToSpeech();
    const check = () => {
      if (this.client !== client || !scope?.stillCurrent()) throw Error('SVC_CONNECTION_CHANGED');
      if (nearbyStillAvailable && !nearbyStillAvailable()) throw Error('SVC_NEARBY_SPEAKER_STALE');
    };
    const requestId = options?.requestId ?? randomUUID();
    return this.microphone(() => this.sendWithFloor(requestId, options?.signal, check,
      signal => client.upload(wav, { ...options, requestId, signal }), options?.whisper !== true));
  }
  private async sendWithFloor(requestId: string, signal: AbortSignal | undefined, check: () => void,
      transmit: (signal?: AbortSignal) => Promise<SimpleVoiceChatResult>, monitor = true) {
    if (this.options.viewerAudio) {
      signal?.throwIfAborted();
      check();
      const finish = monitor ? this.options.viewerAudio.beginNativeSend(requestId, signal) : undefined;
      try {
        const result = await transmit(signal);
        try { this.options.nativeSendReceipt?.(result); } catch { /* Native delivery already settled. */ }
        finish?.(result);
        return result;
      } finally {
        finish?.();
      }
    }
    const config = this.options.config().speechFloor;
    if (!config) {
      signal?.throwIfAborted();
      check();
      return transmit(signal);
    }
    const lifetime = AbortSignal.any([this.floorLifetime.signal, ...(signal ? [signal] : [])]);
    let drain = () => delay(400);
    return withSvcSpeechFloor({ config, requestId, signal: lifetime, check,
      transmit: playback => {
        drain = this.options.beginPlaybackDrain?.(requestId) ?? drain;
        return transmit(playback);
      },
      drain: () => drain(),
      publish: event => {
        this.recentFloor.set(event.leaseId, event);
        if (this.recentFloor.size > 8) this.recentFloor.delete(this.recentFloor.keys().next().value!);
        this.options.speechFloorReceipt?.(event);
      },
    });
  }
  private floorStatus() {
    if (this.options.viewerAudio) return this.options.viewerAudio.floorStatus();
    return { configured: !!this.options.config().speechFloor, recent: [...this.recentFloor.values()].map(row => ({ ...row })) };
  }
  speechUpload() {
    const client=this.client;
    if(!client || !this.context?.stillCurrent() || !client.state().udpValidated) return undefined;
    return (wav:Buffer,options?:Parameters<SimpleVoiceChatClient['upload']>[1])=>this.upload(client,wav,options);
  }
  private isActiveConfig(cfg: SimpleVoiceChatConfig): boolean {
    if (cfg.mode === 'off') return false;
    return cfg.mode === 'auto' ? cfg.enabled !== false : cfg.enabled;
  }
  publicChat(chat:ChatDeliveryReceipt) {
    const cfg=this.options.config();
    if (!this.isActiveConfig(cfg) || !cfg.publicChatArtifactUrl) return;
    const client=this.client, context=this.context;
    if (!client || !context || !context.stillCurrent()) return;
    const state = client.state();
    if (!state.udpAuthenticated || !state.udpValidated) return;
    return this.publicSpeech.enqueue(chat,cfg.publicChatArtifactUrl,{
      current:()=>this.client===client && context.stillCurrent() && client.state().udpAuthenticated && client.state().udpValidated,
      canReuseForPublicVoice:()=>client.state().publicProximity === true,
      send:(bytes,requestId,signal)=>this.upload(client,bytes,{requestId,signal}),
    });
  }
  recentPublicChatSpeech(text: string) {
    const cfg = this.options.config();
    if (this.isActiveConfig(cfg) && cfg.publicChatArtifactUrl) return this.publicSpeech.recentChatSpeech(text, cfg.publicChatArtifactUrl);
  }
  private nearbyReplyRoute(speakerUuid: string, requireSoleNearby: boolean) {
    const cfg = this.options.config();
    const client = this.client, context = this.context;
    const nearbySpeaker = context?.nearbySpeaker;
    if (!this.isActiveConfig(cfg) || !cfg.publicChatArtifactUrl || !client || !context || !nearbySpeaker
        || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(speakerUuid)) return;
    const uuid = speakerUuid.toLowerCase();
    const expiresAt = Date.now() + 15_000;
    const current = () => {
      if (Date.now() >= expiresAt || this.client !== client || !context.stillCurrent()) return false;
      const state = client.state(uuid);
      const distance = state.voiceChatDistance;
      return state.udpAuthenticated && state.udpValidated && !state.ownPlayer?.groupId
        && !state.listener?.disabled && !state.listener?.disconnected && !state.listener?.groupId
        && typeof distance === 'number' && Number.isFinite(distance) && distance > 0
        && nearbySpeaker(uuid, distance, requireSoleNearby);
    };
    if (current()) return {client, producer:cfg.publicChatArtifactUrl, current};
  }
  canReplyNearby(speakerUuid: string, requireSoleNearby = false): boolean {
    return this.nearbyReplyRoute(speakerUuid, requireSoleNearby) !== undefined;
  }
  nearbyReply(reply: NearbyVoiceReply, requireSoleNearby = false) {
    const route = this.nearbyReplyRoute(reply.speakerUuid, requireSoleNearby);
    if (!route) return;
    return this.publicSpeech.enqueueNearby(reply, route.producer, {
      current: route.current,
      send: (bytes, requestId, signal) => this.upload(route.client, bytes, { requestId, signal }, route.current),
    });
  }
  private hearing:SvcHearing | null=null;
  private receiveAudio(hearing:SvcHearing, frame:HearingFrame) {
    if(hearing!==this.hearing)return;
    if(frame.kind!=='positional') { hearing.receive(frame); return; }
    // A locational channel has no intrinsic speaker identity. Its public audio
    // is independent of this optional, strictly stronger transcript gate.
    const {channelUuid,position,distance}=frame;
    if(channelUuid!==frame.speakerUuid || !uuidPattern.test(channelUuid) || !position || distance===undefined)return;
    const lifetime=this.floorLifetime.signal;
    const verifiedSpeaker=()=>{
      try {
        const live=this.context;
        if(lifetime.aborted || !live?.positionVoiceSpeaker || !live.stillCurrent() || !inRange(live,position,distance))return;
        const state=this.client?.state(channelUuid);
        if(!state?.udpAuthenticated || !state.udpValidated || !state.publicProximity
          || state.ownPlayer?.disabled || state.ownPlayer?.disconnected || state.ownPlayer?.groupId)return;
        const uuid=live.positionVoiceSpeaker(channelUuid)?.toLowerCase();
        if(!uuid || !uuidPattern.test(uuid) || uuid===channelUuid || !live.nearbySpeaker?.(uuid,distance)
          || live.speaker?.(uuid)?.uuid.toLowerCase()!==uuid)return;
        return uuid;
      } catch { return; } // A missing or failing optional binding cannot authorize recognition.
    };
    const speakerUuid=verifiedSpeaker();
    if(speakerUuid)hearing.receive({...frame,kind:'nearby',speakerUuid},()=>verifiedSpeaker()===speakerUuid);
  }
  private readonly asr: SvcAsrManager;
  private client: SimpleVoiceChatClient | null = null;
  private context: SimpleVoiceChatContext | null = null;
  private codec: (SimpleVoiceChatOpus & { close?(): void }) | null = null;
  private readonly autoUnsupportedBots = new WeakSet<object>();
  private readonly autoConfirmedBots = new WeakSet<object>();
  private standbyPhase: string | null = null;
  constructor(private readonly options: {
    config: () => SimpleVoiceChatConfig;
    serverHost?: () => string;
    pinnedAddresses?: () => readonly string[] | undefined;
    performanceReceipt?:(receipt:Readonly<Record<string,unknown>>)=>void;
    publicSpeechReceipt?:(receipt:Readonly<Record<string,unknown>>)=>void;
    speechFloorReceipt?:(receipt:Readonly<SvcSpeechFloorEvent>)=>void;
    connectionDiagnostic?:(event:Readonly<Record<string,unknown>> & { phase: string })=>void;
    nativeSendReceipt?(receipt: Readonly<SimpleVoiceChatResult>): void;
    /** Optional playback acknowledgement for hosts mirroring a microphone stream.
     * The returned function drains this send attempt even after its cancellation.
     */
    beginPlaybackDrain?: (requestId: string) => () => Promise<void>;
    asrDiagnostic?: (diag: SvcAsrDiagnostic) => void;
    asr?: SvcAsrManager;
    blob: (handle: string) => VoiceBlob | null | Promise<VoiceBlob | null>;
    /** Optional host-provided Opus codec; otherwise the official SVC jar's Concentus is used. */
    opus?: () => SimpleVoiceChatOpus & { close?(): void };
    viewerAudio?: SvcViewerAudio;
    /** Optional resolver override (tests / hosts); defaults to public-DNS fallback. */
    resolveUdpHost?: (host: string) => Promise<string>;
  }) {
    this.asr = options.asr ?? new SvcAsrManager({ onDiagnostic: options.asrDiagnostic });
  }
  sync(context?: SimpleVoiceChatContext) {
    if (!context && this.client && this.context?.retainSession?.() && this.isActiveConfig(this.options.config())) return;
    if (this.client && this.context && (context && context.bot !== this.context.bot || !this.context.stillCurrent())) this.disconnect('connection-or-world-changed');
    if (context) this.context = context;
    const cfg = this.options.config();
    if (!this.isActiveConfig(cfg) || !this.context?.stillCurrent()) {
      this.standbyPhase = null;
      this.disconnect('disabled-or-stale');
      if (!this.isActiveConfig(cfg) || cfg.asr?.mode === 'off') void this.asr.stop();
      return;
    }
    const autoMode = cfg.mode === 'auto';
    const probe = this.context.serverSvcProbe?.();
    if (autoMode) {
      if (this.autoUnsupportedBots.has(this.context.bot as unknown as object)) {
        this.standbyPhase = 'auto-unsupported';
        if (this.client) this.disconnect('auto-unsupported');
        return;
      }
      if (probe && !probe.supported && !(this.client && this.autoConfirmedBots.has(this.context.bot as object))) {
        this.standbyPhase = 'standby-no-server-svc';
        if (this.client) this.disconnect('no-server-svc');
        void this.asr.stop();
        return;
      }
    }
    if (this.client) return;
    this.standbyPhase = null;
    this.lastError = null;
    try {
      const decoder=()=>this.options.opus ? this.options.opus() : createOfficialOpusCodec({jar:cfg.officialJar,javaPath:cfg.javaPath||undefined});
      this.codec ??= decoder();
      const live=this.context;
      const viewerAudio = cfg.viewerAudio ? this.options.viewerAudio : undefined;
      const asrPlan=resolveSvcAsrPlan(cfg);
      if(asrPlan.hearingEnabled && asrPlan.endpoint && live.speaker && live.deliver){
        const endpoint=asrPlan.endpoint;
        // A server profile cannot choose where a host credential goes.
        const raw=cfg.asr?.protocol==='wav-http' ? localWavTranscriber(endpoint,()=>
          process.env.AGENT_MC_ASR_ENDPOINT===endpoint ? process.env.AGENT_MC_ASR_TOKEN??'' : '') : undefined;
        void this.asr.ensureReady(cfg);
        this.hearing=new SvcHearing({
          decoder,
          timeoutMs:asrPlan.requestTimeoutMs,
          transcribe:async(wav,signal,stamp)=>{
            await this.asr.waitReady(signal);
            if(raw)return raw(wav,signal,stamp);
            return transcribeSvcWav(endpoint,wav,signal);
          },
          onError:(code,detail)=>this.asr.notifyTranscriptionError(code,detail),
          onSuccess:()=>this.asr.notifyTranscriptionSuccess(),
          speaker:live.speaker,
          hasCaption:live.hasCaption,
          deliver:live.deliver,
          current:live.stillCurrent,
          scope:live.hearingScope,
        });
      } else if (!asrPlan.hearingEnabled) {
        void this.asr.stop();
      }
      const hearing=this.hearing;
      this.client = attachSimpleVoiceChat(this.context.bot, {
        opus: this.codec, isAuthenticated: () => this.context!.stillCurrent(),
        compatibilityVersion: cfg.compatibilityVersion || 20,
        ...(autoMode ? { fallbackCompatibilityVersions: [20, 19, 18, 17], timeoutMs: 6000 } : {}),
        channelPrefix: probe?.channelPrefix ?? 'voicechat',
        bindHost: cfg.bindHost || '0.0.0.0',
        serverHost:this.options.serverHost?.(), udpPort:cfg.udpPort === 0 ? undefined : cfg.udpPort,
        pinnedAddresses: this.options.pinnedAddresses?.(),
        onAudio: hearing ? row=>this.receiveAudio(hearing,row) : undefined,
        onState: row => {
          const phase = String(row.state);
          if (phase === 'secret-received' || phase === 'udp-authenticated' || phase === 'udp-validated') {
            this.autoConfirmedBots.add(live.bot as unknown as object);
            this.autoUnsupportedBots.delete(live.bot as unknown as object);
          }
          if (phase === 'secret-received' || phase === 'closed') viewerAudio?.reset();
          this.options.connectionDiagnostic?.({
            phase,
            ...(typeof row.reason === 'string' && /^[A-Z0-9_]{1,60}$/.test(row.reason) ? { reason: row.reason } : {}),
            ...(typeof row.udpTargetSource === 'string' ? { udpTargetSource: row.udpTargetSource } : {}),
            ...(Number.isInteger(row.udpPort) ? { udpPort: row.udpPort } : {}),
            ...(Number.isInteger(row.tries) ? { tries: row.tries } : {}),
            ...(Number.isInteger(row.compatibilityVersion) ? { compatibilityVersion: row.compatibilityVersion } : {}),
            ...(typeof row.udpAuthenticated === 'boolean' ? { udpAuthenticated: row.udpAuthenticated } : {}),
            ...(typeof row.udpValidated === 'boolean' ? { udpValidated: row.udpValidated } : {}),
          });
          if (autoMode && phase === 'secret-timeout' && this.context?.bot === live.bot
            && !this.autoConfirmedBots.has(live.bot as unknown as object)) {
            this.autoUnsupportedBots.add(live.bot as unknown as object);
            this.standbyPhase = 'auto-unsupported';
            this.disconnect('auto-unsupported');
            void this.asr.stop();
            this.options.connectionDiagnostic?.({ phase: 'auto-disabled', reason: 'SVC_SERVER_UNSUPPORTED' });
          }
        },
        ...(viewerAudio ? {
          publicAudioActive: () => viewerAudio.active,
          onPublicAudio: (row: SimpleVoiceChatPublicAudio) => {
            if (!live.stillCurrent()) return;
            if (row.kind === 'incoming') {
              if (!Number.isFinite(row.distance) || row.distance <= 0) return;
              if (row.position) {
                // A server location channel need not represent any registered
                // entity. Its authenticated coordinates authorize audio only.
                if (!inRange(live,row.position,row.distance)) return;
              } else if (!live.speaker?.(row.speakerUuid) || !live.nearbySpeaker?.(row.speakerUuid, row.distance)) return;
            }
            viewerAudio.publish(row);
          },
        } : {}),
        resolveUdpHost: this.options.resolveUdpHost ?? resolveSvcUdpHost,
      });
    } catch (error) {
      this.client = null;
      this.hearing?.close();this.hearing=null;
      this.lastError = error instanceof Error ? error.message : 'SVC_ATTACH_FAILED';
      this.options.connectionDiagnostic?.({ phase: 'attach-failed', reason: 'SVC_ATTACH_FAILED' });
    }
  }
  private lastError: string | null = null;
  /** True while a native SVC client is attached to the current connection. */
  get attached(): boolean { return this.client !== null; }
  listenerStatus(uuid:unknown) {
    if (typeof uuid !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(uuid)) throw Error('SVC_LISTENER_UUID_REQUIRED');
    const state = this.context?.stillCurrent() ? this.client?.state(uuid) : undefined;
    return {listenerUuid:uuid.toLowerCase(), listener:state?.listener ?? null, ownPlayer:state?.ownPlayer ?? null,
      udpAuthenticated:state?.udpAuthenticated ?? false, udpValidated:state?.udpValidated ?? false,
      voiceChatDistance:state?.voiceChatDistance ?? null,recipientHeard:'unknown'};
  }
  status() {
    return {...(this.client?.state() ?? {handshakePhase:this.lastError?'attach-failed':(this.standbyPhase ?? 'unattached'),connected:false,udpAuthenticated:false,udpValidated:false,udpPort:null,reason:this.lastError,recipientHeard:'unknown'}),hearing:this.hearing?.status()??null, asr:this.asr.status(), publicSpeech:this.publicSpeech.status(),performance:this.performance.status(),speechFloor:this.floorStatus()};
  }
  /** Cancel in-flight audio uploads on same-connection world/dimension changes without tearing down the TCP-scoped SVC UDP session. */
  onWorldChange(reason = 'world-changed') {
    this.floorLifetime.abort();
    this.floorLifetime = new AbortController();
    this.hearing?.reset();
    this.performance.cancel(undefined, reason);
    this.publicSpeech.disconnect();
    this.options.viewerAudio?.reset();
  }
  disconnect(_reason?: string) {
    this.floorLifetime.abort();
    this.floorLifetime = new AbortController();
    this.performance.cancel(undefined,'connection-closed');
    this.publicSpeech.disconnect();
    this.hearing?.close();this.hearing=null;
    try { this.client?.close(); } catch {}
    this.client = null;
  }
  async stop() {
    this.disconnect('stop');
    if (this.options.config().speechFloor || this.options.viewerAudio) await this.uploadTail;
    await this.options.viewerAudio?.settled();
    await this.asr.stop();
    try { this.codec?.close?.(); } catch {}
    this.codec = null;
  }
  async call(args: Record<string, unknown> = {}, signal?: AbortSignal) {
    const cfg = this.options.config();
    const action = typeof args.action === 'string' ? args.action : 'status';
    const answer=(data:Record<string,unknown>)=>({text:'[mc_svc] '+JSON.stringify(data),data});
    if (action==='status' && args.listenerUuid!==undefined) return answer(this.listenerStatus(args.listenerUuid));
    if(action==='status' && typeof args.requestId==='string')
      return answer({requestId:args.requestId,performance:this.performance.status(args.requestId),
        publicSpeech:this.publicSpeech.receipt(args.requestId)});
    if(action==='cancel'){
      if(typeof args.requestId!=='string')throw Error('SVC_REQUEST_UUID_REQUIRED');
      const cancelRequested=this.performance.cancel(args.requestId);
      return answer({cancelRequested,performance:this.performance.status(args.requestId)});
    }
    if (!this.isActiveConfig(cfg)) {
      return { text: '[mc_svc] 未启用。这是原生 Simple Voice Chat 客户端，不是 mc_voice/mcagent:voice。在配置中打开 simpleVoiceChat.enabled 并提供 officialJar（官方 Concentus）后，才能在已认证连接上上传 WAV。', data: { transport: 'simple-voice-chat', enabled: false, asr: this.asr.status(), recipientHeard: 'unknown' } as Record<string, unknown> };
    }
    this.sync(this.context ?? undefined);
    if (!this.client) {
      const reasonText = this.lastError ?? (this.standbyPhase === 'standby-no-server-svc'
        ? '当前服务器未广播 Simple Voice Chat 通道/命令（自动待机）'
        : this.standbyPhase === 'auto-unsupported'
          ? '当前服务器 SVC 握手超时（已自动休眠，不占用语音资源）'
          : '未附着');
      return { text: `[mc_svc] 当前无法握手：${reasonText}。检查已认证 play、officialJar，以及服务端是否登记了 voicechat 通道。`, data: { transport: 'simple-voice-chat', enabled: true, connected: false, handshakePhase: this.standbyPhase ?? 'unattached', asr: this.asr.status(), recipientHeard: 'unknown' } as Record<string, unknown> };
    }
    if (action === 'status' || !action) {
      const state = {...this.client.state(), hearing:this.hearing?.status()??null, asr:this.asr.status(), performance:this.performance.status(),
        publicSpeech:this.publicSpeech.status(),speechFloor:this.floorStatus()};
      return { text: `[mc_svc] 原生 SVC 协议 ${state.compatibilityVersion}；${state.connected ? '已拿到密钥并解析语音地址' : '尚未完成握手'}；UDP 认证回执：${state.udpAuthenticated ? '已收到' : '未收到'}；recipientHeard=unknown。sent 不等于听见。`, data: { ...state } as Record<string, unknown> };
    }
    if(action==='songs' || action==='perform'){
      const origin=cfg.publicChatArtifactUrl, client=this.client,scope=this.context;
      if(!origin)throw Error('SVC_SONG_LIBRARY_NOT_CONFIGURED');
      if(action==='songs'){
        const response=await fetch(songEndpoint(origin),{redirect:'error',signal:AbortSignal.any([AbortSignal.timeout(5000),...(signal?[signal]:[])])});
        if(!response.ok)throw Error('SVC_SONG_CATALOG_UNAVAILABLE: '+response.status);
        const value=await response.json() as {tracks?:unknown[]};
        if(!Array.isArray(value.tracks))throw Error('SVC_SONG_CATALOG_INVALID');
        return answer({tracks:value.tracks});
      }
      const requestId=args.requestId??randomUUID();
      if(typeof requestId!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(requestId))throw Error('SVC_REQUEST_UUID_REQUIRED');
      if(typeof args.trackId!=='string')throw Error('SVC_SONG_ID_REQUIRED');
      const current = () => client === this.client && !!scope?.stillCurrent() && client.state().udpValidated;
      return answer(this.performance.start(origin,args.trackId,requestId,{current,
        send: async (frames, options) => {
          // A foreground utterance may interrupt a queued song segment. The
          // segment owner will resume at the last sent frame.
          const id = options?.requestId ?? requestId;
          try {
            return await this.sendWithFloor(id, options?.signal, () => {
              if (!current()) throw Error('SVC_CONNECTION_CHANGED');
            }, signal => client.uploadFrames(frames, { ...options, requestId: id, signal }), false);
          } catch (error) {
            if (!options?.signal?.aborted) throw error;
            return { requestId: id, state: 'cancelled', transport: 'simple-voice-chat', frames: 0, recipientHeard: 'unknown' };
          }
        },microphone:run=>this.microphone(run)}));
    }
    if (action === 'upload') {
      if (typeof args.audio_handle !== 'string' || !args.audio_handle) return { text: '[mc_svc] 需要 audio_handle 指向 PCM16 WAV。', data: { state: 'failed', reason: 'SVC_WAV_HANDLE_REQUIRED', recipientHeard: 'unknown' } as Record<string, unknown> };
      const client = this.client, scope = this.context;
      const blob = await this.options.blob(args.audio_handle);
      signal?.throwIfAborted();
      if (this.client !== client || !scope?.stillCurrent()) throw Error('SVC_CONNECTION_CHANGED');
      if (!blob || !/^audio\/(wav|x-wav|wave)$/.test(blob.mime ?? 'audio/wav')) return { text: '[mc_svc] audio_handle 必须是 PCM16 WAV blob。', data: { state: 'failed', reason: 'SVC_WAV_BLOB_REQUIRED', recipientHeard: 'unknown' } as Record<string, unknown> };
      const wav = Buffer.from(blob.bytes);
      inspectVoiceWav(wav);
      const requestId = typeof args.requestId === 'string' ? args.requestId : randomUUID();
      if (args.background === true) {
        void this.upload(client, wav, { requestId, whisper: args.whisper === true })
          .catch(() => {});
        return { text: `[mc_svc] 音频上传 ${requestId} 已异步受理，recipientHeard=unknown。`, data: { requestId, state: 'accepted', transport: 'simple-voice-chat', recipientHeard: 'unknown' } as Record<string, unknown> };
      }
      const result = await this.upload(client, wav, { requestId, whisper: args.whisper === true, signal });
      return { text: `[mc_svc] 状态 ${result.state}，recipientHeard=unknown。这不是听见证明。`, data: { ...result } as Record<string, unknown> };
    }
    return { text: '[mc_svc] 未知 action。支持 status、upload、songs、perform 和 cancel。', data: { state: 'failed', reason: 'SVC_ACTION_UNKNOWN', recipientHeard: 'unknown' } as Record<string, unknown> };
  }
}

export interface VoiceBlob { bytes: Uint8Array; mime?: string }
