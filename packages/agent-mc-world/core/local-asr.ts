import { inspectVoiceWav } from '../src/proximity-voice.ts';
import { transcribeSvcWav } from './svc-hearing.ts';

export interface VoiceSampleIdentity { speakerId: string; utteranceId: string; observedAt: number }
export type VoiceTranscriber = (wav: Buffer, signal: AbortSignal, stamp: VoiceSampleIdentity) => Promise<string>;

export function validateVoiceSample(wav: Buffer) {
  if (!Buffer.isBuffer(wav) || wav.length > 400_000) throw Error('ASR_INVALID_WAV');
  const info = inspectVoiceWav(wav);
  if (info.sampleRate !== 16000 || info.channels !== 1 || info.durationMs > 12000) throw Error('ASR_INVALID_WAV');
  return info;
}

function loopback(endpoint: string) {
  const url = new URL(endpoint);
  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)
      || url.username || url.password || url.search || url.hash)
    throw Error('A loopback HTTP inference URL without credentials is required');
  return url.href;
}

/** Starting/stopping a shared speech service belongs to its owner. */
export function localWhisperTranscriber(endpoint: string) {
  const url = loopback(endpoint);
  return (wav: Buffer, signal: AbortSignal) => {
    validateVoiceSample(wav);
    return transcribeSvcWav(url, wav, signal);
  };
}

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
/** Raw WAV HTTP adapter. No credential in serializable config, redirects or replay of uncertain requests. */
export function localWavTranscriber(endpoint: string, getToken: () => string): VoiceTranscriber {
  const url = loopback(endpoint);
  return async (wav, signal, {speakerId, utteranceId}) => {
    signal.throwIfAborted();
    if (validateVoiceSample(wav).durationMs < 200) return '';
    if (!uuid.test(speakerId) || !uuid.test(utteranceId)) throw Error('ASR_INVALID_IDENTITY');
    const token = getToken();
    if (!token || /\s/u.test(token)) throw Error('ASR_TOKEN_UNAVAILABLE');
    const res = await fetch(url, { method: 'POST', body: new Uint8Array(wav),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'audio/wav',
        'X-Actor': speakerId, 'X-Request-Id': utteranceId }, signal, redirect: 'error' });
    if (res.status !== 200) {
      await res.body?.cancel();
      throw Error('ASR_HTTP_' + res.status);
    }
    const result = await res.json() as {state?: string; text?: string};
    if (result?.state === 'silence' && result.text === '') return '';
    if (result?.state !== 'transcribed' || typeof result.text !== 'string') throw Error('ASR_INVALID_RESPONSE');
    return result.text.trim().slice(0, 2000);
  };
}
