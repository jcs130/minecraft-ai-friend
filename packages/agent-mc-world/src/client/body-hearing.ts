import { createHash } from 'node:crypto';
import { validateVoiceSample, type VoiceTranscriber } from '../../core/local-asr.ts';
export { localWhisperTranscriber, localWavTranscriber } from '../../core/local-asr.ts';
import type { BodyIdentity } from './body-contract.ts';

/** Set by the transport at capture, never inferred from an ASR string or the current position. */
interface HearingStamp {
  channel: 'nearby-voice';
  listenerId: string;
  serverId: string;
  generation: string;
  worldKey: string;
  worldId?: string | null;
  instanceId?: string | null;
  speakerId: string;
  speaker: string;
  utteranceId: string;
  /** Milliseconds since the Unix epoch at the start of the utterance. */
  observedAt: number;
}
export type BodyHearingCapture = HearingStamp & (
  | { source: 'server-transcript'; text: string }
  | { source: 'audio'; wav: Buffer }
);
export type BodyTranscriber = VoiceTranscriber;
export interface BodyHearingPort {
  /** Only complete, authorized inbound nearby utterances for this listener. */
  subscribe(listener: (row: BodyHearingCapture) => void): () => void;
  /** Omit on text-only servers. No automatic microphone, network or model discovery. */
  transcribe?: BodyTranscriber;
}
export interface BodyTranscript {
  bodyKind: BodyIdentity['kind']; bodyId: string; generation: string;
  channel: 'nearby-voice'; source: 'server-transcript' | 'local-asr';
  speakerId: string; listenerId: string; uname: string; chatBody: string;
  utteranceId: string; messageId: string; observedAt: number; worldKey: string;
  transcript: true; untrusted: true;
}

const valid = (s: unknown): s is string => typeof s === 'string' && !!s && s.length <= 256
  && s === s.trim() && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(s);
const fresh = (at: number) => Number.isSafeInteger(at) && at <= Date.now() && Date.now() - at <= 18_000;
const clean = (s: unknown) => typeof s === 'string'
  ? s.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').trim().slice(0, 2000) : '';

/** One listener per body. Jobs neither acquire a movement lease nor grant identity or command authority. */
export function createBodyHearing(port: BodyHearingPort, current: () => BodyIdentity | null,
  deliver: (row: BodyTranscript) => void | Promise<void>, warn?: (code: string) => void) {
  const seen = new Map<string, number>();
  const attempted = new Map<string, number>();
  const canonical = (id: string) => /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id) ? id.toLowerCase() : id;
  const keyFor = (speaker: string, utterance: string) =>
    createHash('sha256').update(JSON.stringify([scope, canonical(speaker), canonical(utterance)])).digest('hex');
  function remember(map: Map<string, number>, key: string) {
    if (map.size >= 512) map.delete(map.keys().next().value!);
    map.set(key, Date.now() + 18000);
  }
  function known(map: Map<string, number>, key: string) {
    return (map.get(key) ?? -1) >= Date.now();
  }
  const jobs = new Map<string, AbortController>();
  let closed = false;
  let scope = '';
  function invalidate() {
    scope = '';
    for (const job of jobs.values()) job.abort();
    jobs.clear();
  }
  function refresh() {
    if (closed) return null;
    const id = current();
    const next = id && valid(id.bodyId) && valid(id.generation) && valid(id.world.serverId) && valid(id.world.worldKey)
      ? JSON.stringify([id.kind, id.bodyId, id.generation, id.ownerId, id.scope.realm, id.scope.account, id.scope.agent,
          id.world.serverId, id.world.worldKey, id.world.uuid, id.world.instanceId, id.world.dimension]) : '';
    if (scope !== next) { invalidate(); scope = next; }
    return next ? id : null;
  }
  async function accept(input: BodyHearingCapture) {
    const id = refresh();
    if (!id || !input || input.channel !== 'nearby-voice' || !fresh(input.observedAt)
        || !valid(input.speaker) || !valid(input.speakerId) || !valid(input.utteranceId)
        || input.listenerId !== id.bodyId || input.generation !== id.generation
        || input.serverId !== id.world.serverId || input.worldKey !== id.world.worldKey
        || (input.worldId ?? null) !== (id.world.uuid ?? null) || (input.instanceId ?? null) !== (id.world.instanceId ?? null)
        || input.speakerId.toLowerCase() === id.bodyId.toLowerCase() || input.speaker.toLowerCase() === id.name?.toLowerCase()) return;
    const raw = input as unknown as Record<string, unknown>;
    if (raw.outgoing || raw.self || raw.whisper || raw.partial || raw.archiveOnly || raw.private
        || (raw.direction != null && raw.direction !== 'incoming')
        || (raw.deliveryScope != null && raw.deliveryScope !== 'nearby')
        || (raw.recipientId != null && raw.recipientId !== id.bodyId)) return;
    const { speakerId, speaker, listenerId, utteranceId, observedAt, worldKey, generation, source } = input;
    const key = keyFor(speakerId, utteranceId);
    if (known(seen,key)) return;
    const started = scope;
    let chatBody: string;
    if (source === 'server-transcript') {
      chatBody = clean(input.text);
      if (!chatBody) return;
      jobs.get(key)?.abort();
    } else if (source === 'audio' && port.transcribe && !known(attempted,key) && !jobs.has(key) && jobs.size < 4) {
      validateVoiceSample(input.wav);
      const wav = Buffer.from(input.wav);
      const job = new AbortController();
      jobs.set(key, job);
      const timer = setTimeout(() => {
        if (jobs.get(key) !== job) return;
        jobs.delete(key);
        job.abort();
        warn?.('ASR_TIMEOUT');
      }, Math.min(6000, observedAt + 18000 - Date.now()));
      job.signal.addEventListener('abort', () => {
        clearTimeout(timer);
        if (jobs.get(key) === job) jobs.delete(key);
      }, { once: true });
      try {
        // Allow the same delivery batch's native transcript to win without starting inference.
        await Promise.resolve();
        if (!refresh() || scope !== started || job.signal.aborted) return;
        // Silence, timeouts and unknown delivery never authorize another submission.
        // An independently attested server transcript may still complete this utterance.
        remember(attempted,key);
        chatBody = clean(await port.transcribe(wav, job.signal, { speakerId, utteranceId, observedAt }));
        if (!chatBody || !refresh() || job.signal.aborted || scope !== started || !fresh(observedAt)) return;
      } catch {
        if (!job.signal.aborted) warn?.('ASR_FAILED');
        return;
      } finally {
        clearTimeout(timer);
        if (jobs.get(key) === job) jobs.delete(key);
      }
    } else return;
    if (known(seen,key) || closed) return;
    remember(seen,key);
    await deliver({ bodyKind: id.kind, bodyId: listenerId, generation, channel: 'nearby-voice',
      source: source === 'audio' ? 'local-asr' : 'server-transcript', speakerId, listenerId, uname: speaker,
      chatBody, utteranceId, messageId: key, observedAt, worldKey, transcript: true, untrusted: true });
  }
  const unsubscribe = port.subscribe(input => { void accept(input).catch(() => warn?.('BODY_HEARING_FAILED')); });
  return {
    refresh, invalidate,
    /** A native transport already validated this envelope. Retain its original delivery policy. */
    claimNative(speaker: unknown, utterance: unknown) {
      if (!refresh() || !valid(speaker) || !valid(utterance)) return false;
      const key = keyFor(speaker, utterance);
      if (known(seen,key)) return false;
      remember(seen,key);
      jobs.get(key)?.abort();
      return true;
    },
    close() { if (!closed) { closed = true; invalidate(); seen.clear(); attempted.clear(); unsubscribe(); } },
  };
}
