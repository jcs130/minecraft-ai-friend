import { randomBytes } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { existsSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';
import { describe, expect, it } from 'vitest';
import { vint } from '../core/simple-voice-chat.mjs';
import {
  attachSimpleVoiceChat, createOfficialOpusCodec, type SimpleVoiceChatOpus,
} from '../src/simple-voice-chat.ts';

type Frame = { at: number; sequence: number; size: number; whisper: number };

function wav(durationMs: number) {
  const samples = durationMs * 48;
  const out = Buffer.alloc(44 + samples * 2);
  out.write('RIFF');
  out.writeUInt32LE(out.length - 8, 4);
  out.write('WAVEfmt ', 8);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(48_000, 24);
  out.writeUInt32LE(96_000, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36);
  out.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) {
    out.writeInt16LE(Math.round(6000 * Math.sin(2 * Math.PI * i / 120)), 44 + i * 2);
  }
  return out;
}

function secretPacket(key: Buffer, playerId: Buffer, port: number) {
  const header = Buffer.alloc(54);
  key.copy(header);
  header.writeInt32BE(port, 16);
  playerId.copy(header, 20);
  header.writeInt32BE(1024, 37);
  header.writeDoubleBE(48, 41);
  header.writeInt32BE(1000, 49);
  header[53] = 1;
  const host = Buffer.from(`127.0.0.1:${port}`);
  return Buffer.concat([header, vint(host.length), host, Buffer.from([1])]);
}

async function openPeer(opus: SimpleVoiceChatOpus) {
  const key = randomBytes(16);
  const playerId = randomBytes(16);
  const peer = new Worker(new URL('./fixtures/svc-loopback-peer.mjs', import.meta.url), {
    workerData: { key, playerId },
  });
  const frames: Frame[] = [];
  let failure: Error | undefined;
  peer.on('error', error => { failure = error; });
  peer.on('message', message => {
    if (message.type === 'frame') frames.push(message);
  });
  let voice: ReturnType<typeof attachSimpleVoiceChat> | undefined;
  const close = async () => {
    voice?.close();
    await peer.terminate();
  };
  const waitFor = async (predicate: () => boolean) => {
    const deadline = performance.now() + 6000;
    while (!predicate()) {
      if (failure) throw failure;
      if (performance.now() >= deadline) throw new Error(`SVC loopback timed out with ${frames.length} packets`);
      await sleep(5);
    }
  };
  try {
    const [{ port }] = await once(peer, 'message', { signal: AbortSignal.timeout(6000) });
    const client = Object.assign(new EventEmitter(), {
      state: 'play',
      write(_name: string, value: unknown) {
        if ((value as { channel?: string })?.channel === 'voicechat:request_secret') {
          client.emit('custom_payload', { channel: 'voicechat:secret', data: secretPacket(key, playerId, port) });
        }
      },
    });
    let worldAllowed = true;
    voice = attachSimpleVoiceChat(Object.assign(new EventEmitter(), { _client: client }), {
      opus, isAuthenticated: () => worldAllowed, bindHost: '127.0.0.1', timeoutMs: 6000,
    });
    await waitFor(() => voice!.state().udpValidated);
    const transition = (state: string) => {
      const previous = client.state;
      client.state = state;
      client.emit('state', state, previous);
    };
    const changeWorldScope = (allowed: boolean) => {
      worldAllowed = allowed;
      client.emit('respawn', {});
    };
    return { voice, frames, waitFor, close, transition, changeWorldScope };
  } catch (error) {
    await close();
    throw error;
  }
}

function assertSequence(frames: Frame[]) {
  expect(frames.map(({ sequence }) => sequence)).toEqual(frames.map((_, index) => index));
}

const testOpus = { encode: () => Buffer.from([0xf8, 0xff, 0xfe]) };

async function verifyStall(opus: SimpleVoiceChatOpus, stallMs = 325, verifyFiniteProducer = false) {
  const { voice, frames, waitFor, close } = await openPeer(opus);
  const durationMs = Math.ceil((stallMs + 1000) / 20) * 20;
  const packetCount = durationMs / 20;
  try {
    const source = wav(durationMs);
    const startAt = performance.now();
    const upload = voice.upload(source, { whisper: true });
    await waitFor(() => frames.length >= 6);

    // A separate receiving thread records UDP arrival while this one cannot run callbacks.
    const blockedAt = performance.now();
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, stallMs);
    const resumedAt = performance.now();

    const result = await upload;
    expect(result).toMatchObject({ state: 'sent', frames: packetCount, recipientHeard: 'unknown' });
    await waitFor(() => frames.some(({ size }) => size === 0));
    expect(frames).toHaveLength(packetCount + 1);
    assertSequence(frames);
    expect(frames.at(-1)).toMatchObject({ size: 0, whisper: 0 });
    expect(frames.slice(0, -1).every(({ size, whisper }) => size > 0 && whisper === 1)).toBe(true);
    const mediaFrames = frames.slice(0, -1);
    const whileBlocked = mediaFrames.filter(({ at }) => at >= blockedAt && at < resumedAt).length;
    const maxGap = Math.max(...mediaFrames.slice(1).map(({ at }, index) => at - mediaFrames[index].at));
    const timing = JSON.stringify({
      stalledMs: Math.round(resumedAt - blockedAt), whileBlocked, maxGapMs: Math.round(maxGap),
      firstPacketMs: Math.round(mediaFrames[0].at - startAt), underruns: result.timing?.underrunCount,
    });
    expect(maxGap, timing).toBeLessThan(120);
    expect(whileBlocked, timing).toBeGreaterThanOrEqual(Math.ceil(stallMs * .03));
    if (verifyFiniteProducer) {
      expect(result.timing?.underrunCount, timing).toBe(0);
      const nextStartAt = performance.now();
      await voice.upload(source);
      await waitFor(() => frames.length === (packetCount + 1) * 2);
      assertSequence(frames);
      expect(frames.at(-1)).toMatchObject({ size: 0, whisper: 0 });
      if (process.env.SVC_PACING_REPORT === '1') {
        console.info('native SVC finite WAV', timing, {
          steadyFirstPacketMs: Math.round(frames[packetCount + 1].at - nextStartAt),
        });
      }
    }
  } finally {
    await close();
  }
}

describe('native SVC microphone pacing', () => {
  it('preserves UDP cadence and sequence during a 325 ms main-thread stall', async () => {
    await verifyStall(testOpus);
  }, 16_000);

  const officialJar = process.env.SVC_OFFICIAL_JAR;
  it.skipIf(!officialJar || !existsSync(officialJar))('produces and paces Concentus WAV frames through a three-second game-thread stall', async () => {
    const codec = createOfficialOpusCodec({ jar: officialJar!, javaPath: process.env.SVC_JAVA });
    try {
      await verifyStall(codec, 3000, true);
    } finally {
      codec.close?.();
    }
  }, 20_000);

  it('releases the first stream frame when its producer has yet to send EOF', async () => {
    const { voice, frames, waitFor, close } = await openPeer(testOpus);
    try {
      let source!: ReadableStreamDefaultController<Int16Array>;
      const stream = new ReadableStream<Int16Array>({ start(controller) { source = controller; } });
      const upload = voice.uploadFrames(stream);
      source.enqueue(new Int16Array(960));
      await waitFor(() => frames.length >= 1);
      expect(frames[0]).toMatchObject({ sequence: 0, size: 3 });
      source.close();
      expect(await upload).toMatchObject({ state: 'sent', frames: 1 });
      await waitFor(() => frames.length >= 2);
      expect(frames[1]).toMatchObject({ sequence: 1, size: 0 });
    } finally {
      await close();
    }
  }, 16_000);

  it('ends a cancelled utterance exactly once and keeps the next utterance in the same native sequence', async () => {
    const { voice, frames, waitFor, close } = await openPeer(testOpus);
    try {
      const abort = new AbortController();
      const upload = voice.upload(wav(1400), { signal: abort.signal, whisper: true });
      await waitFor(() => frames.length >= 6);
      await expect(voice.upload(wav(120))).rejects.toThrow('SVC_UPLOAD_ALREADY_PENDING');
      abort.abort();
      const cancelled = await upload;
      expect(cancelled).toMatchObject({ state: 'cancelled', recipientHeard: 'unknown' });
      await waitFor(() => frames.some(({ size }) => size === 0));
      const firstEnd = frames.findIndex(({ size }) => size === 0);
      expect(firstEnd).toBe(cancelled.frames);
      expect(firstEnd).toBeLessThan(70);
      expect(await voice.upload(wav(120))).toMatchObject({ state: 'sent', frames: 6, recipientHeard: 'unknown' });
      await waitFor(() => frames.filter(({ size }) => size === 0).length >= 2);
      expect(frames).toHaveLength(firstEnd + 8);
      expect(frames.slice(firstEnd + 1, -1).every(({ size, whisper }) => size > 0 && whisper === 0)).toBe(true);
      expect(frames.at(-1)).toMatchObject({ size: 0, whisper: 0 });
      assertSequence(frames);
    } finally {
      await close();
    }
  }, 16_000);

  it.each(['configuration', 'world change'] as const)('drops buffered media and its empty marker on %s, keeping the next job usable', async (boundary) => {
    const { voice, frames, waitFor, close, transition, changeWorldScope } = await openPeer(testOpus);
    try {
      const upload = voice.upload(wav(1400));
      await waitFor(() => frames.length >= 6);
      const leftAt = performance.now();
      if (boundary === 'configuration') {
        transition('configuration');
        transition('play');
      } else {
        changeWorldScope(false);
        changeWorldScope(true);
      }
      await expect(upload).resolves.toMatchObject({ state: 'cancelled' });
      await sleep(100);
      expect(frames.some(frame => frame.size === 0 || frame.at > leftAt + 20)).toBe(false);
      const priorFrames = frames.length;
      await expect(voice.upload(wav(120))).resolves.toMatchObject({ state: 'sent', frames: 6 });
      await waitFor(() => frames.some(frame => frame.size === 0));
      expect(frames).toHaveLength(priorFrames + 7);
      assertSequence(frames);
    } finally {
      await close();
    }
  }, 16_000);
});
