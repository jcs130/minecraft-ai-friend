import { setTimeout as delay } from 'node:timers/promises';
import type { SimpleVoiceChatPublicAudio, SimpleVoiceChatResult } from '../src/simple-voice-chat.ts';
import { withSvcSpeechFloor, type SvcSpeechFloorConfig, type SvcSpeechFloorEvent } from './svc-speech-floor.ts';

export interface ViewerSvcFrame {
  stream: number;
  sequence: number;
  self: boolean;
  opus: Buffer;
  ended: boolean;
}

type ViewerSink = { write: (frame: ViewerSvcFrame | null) => void; drain?: (stream: number) => Promise<void>;
  clip?: (stream: number, bytes: Buffer, frames: number, signal: AbortSignal) => Promise<boolean> };
type AudioFrame = Pick<ViewerSvcFrame, 'sequence' | 'opus' | 'ended'>;
type Capture = {
  requestId: string;
  config: SvcSpeechFloorConfig;
  signal: AbortSignal;
  generation: AbortSignal;
  viewers: ViewerSink[];
  frames: AudioFrame[];
  bytes: number;
  invalid: boolean;
};
type Clip = Pick<Capture, 'requestId' | 'config' | 'signal' | 'viewers' | 'frames'> & { deadline: number };
export type SvcBroadcastMirrorEvent = {
  requestId: string;
  state: 'queued' | 'played' | 'dropped';
  reason?: string;
  viewers?: number;
  frames?: number;
};

const FRAME_MS = 20;
const MAX_CLIP_FRAMES = 30_000 / FRAME_MS;
const MAX_CLIP_BYTES = 2 * 1024 * 1024;
const MAX_PENDING_CLIPS = 2;
const MAX_QUEUE_AGE_MS = 20_000;
const canDrain = (viewer: ViewerSink): viewer is ViewerSink & Required<Pick<ViewerSink, 'drain'>> =>
  typeof viewer.drain === 'function';

/** Incoming live packets stay direct. Only a complete, verified own clip may queue for broadcast. */
export class SvcViewerAudio {
  private readonly listeners = new Set<ViewerSink>();
  private readonly streams = new Map<string, { id: number; sequence: number; ended: boolean; at: number }>();
  private readonly queue: Clip[] = [];
  private readonly recentFloor = new Map<string, SvcSpeechFloorEvent>();
  private capture: Capture | null = null;
  private lifetime = new AbortController();
  private playback: Promise<void> | null = null;
  private nextId = 1;
  private readonly counts = { entityFrames: 0, positionalFrames: 0, selfFrames: 0, completedMirrors: 0, droppedMirrors: 0 };

  stats() { return { ...this.counts }; }

  constructor(private readonly options: {
    speechFloor?(): SvcSpeechFloorConfig | undefined;
    floorReceipt?(event: SvcSpeechFloorEvent): void;
    mirrorReceipt?(event: SvcBroadcastMirrorEvent): void;
    viewerDrain?(requestId: string, viewers: number): void;
  } = {}) {}

  get active() { return this.listeners.size > 0; }
  get clipSubscribers() { return [...this.listeners].filter(viewer => viewer.clip && viewer.drain).length; }
  get drainSubscribers() { return [...this.listeners].filter(canDrain).length; }

  floorStatus() {
    return { configured: Boolean(this.options.speechFloor?.()), mode: 'broadcast-only',
      recent: [...this.recentFloor.values()].map(event => ({ ...event })) };
  }

  settled(): Promise<void> { return this.playback ?? Promise.resolve(); }

  subscribe(write: ViewerSink['write'], drain?: ViewerSink['drain'], clip?: ViewerSink['clip']) {
    const listener = { write, drain, clip };
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
      if (!this.active) this.streams.clear();
    };
  }

  reset() {
    for (const key of Object.keys(this.counts) as (keyof typeof this.counts)[]) this.counts[key] = 0;
    const hadAudio = this.streams.size > 0 || this.playback !== null || this.capture !== null;
    this.streams.clear();
    this.lifetime.abort(Error('connection-changed'));
    this.lifetime = new AbortController();
    this.capture = null;
    for (const clip of this.queue.splice(0)) this.record(clip.requestId, 'dropped', { reason: 'connection-changed' });
    if (hadAudio) for (const listener of this.listeners) listener.write(null);
  }

  /** Start a passive tap on a public native UDP send. Completing it never awaits broadcast. */
  beginNativeSend(requestId: string, signal?: AbortSignal): (result?: SimpleVoiceChatResult) => void {
    const config = this.options.speechFloor?.();
    const viewers = [...this.listeners].filter(canDrain);
    if (!config || viewers.length === 0 || this.capture) return () => {};
    const generation = this.lifetime.signal;
    const capture: Capture = { requestId, config: { ...config }, generation,
      signal: signal ? AbortSignal.any([generation, signal]) : generation,
      viewers, frames: [], bytes: 0, invalid: false };
    this.capture = capture;
    return result => {
      if (this.capture !== capture) return;
      this.capture = null;
      if (capture.generation.aborted || result?.state !== 'sent') {
        this.record(requestId, 'dropped', { reason: 'native-send-incomplete' });
        return;
      }
      if (capture.invalid || result.requestId !== requestId || result.frames !== capture.frames.length - 1
        || capture.frames.length < 2 || capture.frames.at(-1)?.ended !== true) {
        this.record(requestId, 'dropped', { reason: 'native-monitor-incomplete' });
        return;
      }
      const old = this.queue.length >= MAX_PENDING_CLIPS ? this.queue.shift() : undefined;
      if (old) this.record(old.requestId, 'dropped', { reason: 'queue-full' });
      // A completed native send is independent of the caller's remaining turn.
      const clip: Clip = { requestId, config: capture.config, signal: capture.generation,
        viewers: capture.viewers, frames: capture.frames, deadline: Date.now() + MAX_QUEUE_AGE_MS };
      this.queue.push(clip);
      this.record(requestId, 'queued', { frames: result.frames });
      this.startPlayback();
    };
  }

  private record(requestId: string, state: SvcBroadcastMirrorEvent['state'],
    detail?: Pick<SvcBroadcastMirrorEvent, 'reason' | 'viewers' | 'frames'>) {
    if (state === 'played') this.counts.completedMirrors++;
    if (state === 'dropped') this.counts.droppedMirrors++;
    try { this.options.mirrorReceipt?.({ requestId, state, ...detail }); }
    catch { /* Audio ownership and game delivery do not depend on diagnostics. */ }
  }

  private startPlayback() {
    if (this.playback) return;
    // The UDP promise and its caller remain independent of a queued broadcast.
    this.playback = Promise.resolve().then(async () => {
      for (let clip = this.queue.shift(); clip; clip = this.queue.shift()) await this.play(clip);
    }).finally(() => {
      this.playback = null;
      if (this.queue.length > 0) this.startPlayback();
    });
  }

  private async play(clip: Clip) {
    const viewers = clip.viewers.filter(canDrain);
    const playing = new Set<(typeof viewers)[number]>();
    const clips: Promise<boolean>[] = [];
    let confirmed = 0;
    const stream = this.nextId++;
    const check = () => {
      clip.signal.throwIfAborted();
      const current = this.options.speechFloor?.();
      if (current?.url !== clip.config.url || current?.agent !== clip.config.agent) throw Error('floor-changed');
      if (Date.now() >= clip.deadline) throw Error('expired');
      if (!viewers.some(viewer => this.listeners.has(viewer))) throw Error('no-current-viewers');
    };
    try {
      await withSvcSpeechFloor({
        config: clip.config, requestId: clip.requestId, signal: clip.signal, check,
        transmit: async signal => {
          // Send confirmed speech as a single bounded binary message. The
          // browser's audio clock is independent of game/pathfinder ticks.
          const local = viewers.filter(v => v.clip && this.listeners.has(v));
          if (local.length) {
            const count = clip.frames.length - 1;
            const bytes = Buffer.alloc(clip.frames.reduce((total, f) => total + (f.ended ? 0 : 2 + f.opus.length), 0));
            let offset = 0;
            for (const f of clip.frames) {
              if (f.ended) break;
              bytes.writeUInt16LE(f.opus.length, offset);
              offset += 2;
              offset += f.opus.copy(bytes, offset);
            }
            signal.throwIfAborted();
            for (const viewer of local) clips.push(viewer.clip!(stream, bytes, count, signal).catch(() => false));
            this.counts.selfFrames += count;
          }
          const legacy = viewers.filter(v => !v.clip);
          if (!legacy.length) return;
          // Expiry applies before start only. Once granted, pace monotonically at native 20 ms cadence
          // so coarse OS timer ticks (e.g. Windows 15.625 ms) do not stretch 20 ms frames to 31.25 ms.
          let nextAt = performance.now();
          for (const packet of clip.frames) {
            signal.throwIfAborted();
            let wrote = false;
            for (const viewer of legacy) {
              if (!this.listeners.has(viewer)) continue;
              playing.add(viewer);
              viewer.write({ ...packet, stream, self: true });
              wrote = true;
            }
            if (!wrote) return;
            if (!packet.ended) {
              if (!local.length) this.counts.selfFrames++;
              nextAt += FRAME_MS;
              const now = performance.now();
              if (now - nextAt >= FRAME_MS * 4) nextAt = now;
              const waitMs = Math.ceil(nextAt - now);
              if (waitMs > 0) await delay(waitMs, undefined, { signal });
            }
          }
        },
        drain: async () => {
          const [results] = await Promise.all([Promise.all(clips), Promise.all([...playing].map(viewer => viewer.drain(stream)))]);
          confirmed = playing.size + results.filter(Boolean).length;
          if (!confirmed) return;
          try { this.options.viewerDrain?.(clip.requestId, confirmed); }
          catch { /* The completed renderer acknowledgement still releases its lease. */ }
        },
        publish: event => {
          this.recentFloor.set(event.leaseId, event);
          if (this.recentFloor.size > 8) this.recentFloor.delete(this.recentFloor.keys().next().value!);
          this.options.floorReceipt?.(event);
        },
      });
      if (!confirmed) throw Error('viewer-playback-unconfirmed');
      this.record(clip.requestId, 'played', { viewers: confirmed, frames: clip.frames.length - 1 });
    } catch (error) {
      const cause = clip.signal.aborted ? clip.signal.reason : error;
      const reason = cause instanceof Error && /^[a-zA-Z0-9_-]{1,60}$/.test(cause.message)
        ? cause.message : 'broadcast-unavailable';
      this.record(clip.requestId, 'dropped', { reason });
    }
  }

  publish(packet: SimpleVoiceChatPublicAudio, now = Date.now()) {
    if (!this.active || packet.opus.length > 4096 || packet.ended !== (packet.opus.length === 0)) return;
    const sequence = Number(packet.sequence);
    if (!Number.isSafeInteger(sequence) || sequence < 0) return;
    const self = packet.kind === 'outgoing';
    const capture = this.capture;
    if (self && (this.options.speechFloor?.() || capture?.requestId === packet.requestId)) {
      if (!capture || capture.requestId !== packet.requestId || capture.signal.aborted || capture.invalid) return;
      if (sequence !== capture.frames.length || capture.frames.at(-1)?.ended
        || capture.frames.length > MAX_CLIP_FRAMES || capture.bytes + packet.opus.length > MAX_CLIP_BYTES) {
        capture.invalid = true;
        capture.frames.length = 0;
        return;
      }
      capture.bytes += packet.opus.length;
      capture.frames.push({ sequence, opus: Buffer.from(packet.opus), ended: packet.ended });
      return;
    }
    const key = self ? `own:${packet.requestId}` : `${packet.speakerUuid}/${packet.channelUuid}`;
    let stream = this.streams.get(key);
    if (stream && now - stream.at > 30_000) {
      this.streams.delete(key);
      stream = undefined;
    }
    if (stream && sequence <= stream.sequence) return;
    if (!stream || stream.ended) {
      if (packet.ended) return;
      if (this.streams.size >= 32 && !stream) {
        for (const [id, row] of this.streams) if (now - row.at > 30_000) this.streams.delete(id);
        if (this.streams.size >= 32) return;
      }
      stream = { id: this.nextId++, sequence, ended: false, at: now };
      this.streams.set(key, stream);
    }
    stream.sequence = sequence;
    stream.ended = packet.ended;
    stream.at = now;
    if (!packet.ended) this.counts[self ? 'selfFrames' : packet.position ? 'positionalFrames' : 'entityFrames']++;
    const frame = { stream: stream.id, sequence, self, opus: packet.opus, ended: packet.ended };
    for (const listener of this.listeners) listener.write(frame);
  }
}
