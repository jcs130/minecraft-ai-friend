import { createSocket } from 'node:dgram';
import { performance } from 'node:perf_hooks';
import { parentPort, workerData } from 'node:worker_threads';
import { encryptedSvcPacket, SVC_FRAME_MS, SVC_SEND_AHEAD_FRAMES, vint } from './simple-voice-chat-wire.mjs';
import { createPreparedOfficialOpusCodec, SVC_MAX_OPUS_BYTES, voiceWavFrames } from './simple-voice-chat-opus.mjs';

const socket = createSocket('udp4');
const liveGeneration = workerData.liveGeneration;
const streamStartDelayMs = 160;
let endpoint = null;
let generation = -1;
let sequence = 0n;
let active = null;
let closed = false;
let encoder;
// A game tick can stall while the socket thread continues at 20ms. Bound
// outstanding monitor copies to one full 30s broadcast, including its end
// marker. Never stall the game's send clock waiting for a viewer.
const maxMonitorPending = 30_000 / SVC_FRAME_MS + 1;
const maxMonitorBytes = 2 * 1024 * 1024;
let monitorBytes = 0;
let monitorPending = 0;

const post = data => parentPort.postMessage(data);
const cancelReason = 'SVC_UPLOAD_CANCELLED_OR_DISCONNECTED';

function udpError(error) {
  return typeof error?.code === 'string' ? error.code : 'SVC_UDP_WRITE_FAILED';
}

function mediaError(error) {
  post({ type: 'socketError', fatal: false, reason: udpError(error) });
  return 'SVC_UDP_WRITE_FAILED';
}

function isLive(requestedGeneration, blockMedia) {
  return !closed && endpoint?.generation === requestedGeneration
    && (!liveGeneration || Atomics.load(liveGeneration, 0) === requestedGeneration)
    && (!blockMedia || Atomics.load(blockMedia, 0) === 0);
}

function send(packet, destination, done) {
  try {
    socket.send(packet, destination.port, destination.address, done);
  } catch (error) {
    done(error);
  }
}

function writeMic(job, opus, done) {
  const sequenceBytes = Buffer.alloc(8);
  sequenceBytes.writeBigInt64BE(sequence);
  const whisper = Buffer.from([opus.length > 0 && job.whisper ? 1 : 0]);
  const body = Buffer.concat([vint(opus.length), opus, sequenceBytes, whisper]);
  try {
    const packet = encryptedSvcPacket(endpoint, 1, body);
    if (!isLive(job.generation, job.blockMedia)) {
      settle(job, 'cancelled', cancelReason);
      return;
    }
    sequence++;
    send(packet, endpoint, done);
  } catch (error) {
    done(error);
  }
}

function monitor(job, opus, ended = false) {
  if (!job.monitor || monitorPending >= maxMonitorPending || monitorBytes + opus.length > maxMonitorBytes) return;
  monitorBytes += opus.length;
  monitorPending++;
  post({ type: 'monitor', generation: job.generation, id: job.id, sequence: job.frames.toString(), opus: Uint8Array.from(opus), ended });
}

function settle(job, state, reason) {
  if (active !== job) return;
  clearTimeout(job.timer);
  clearTimeout(job.bufferTimer);
  active = null;
  if (state !== 'sent') discardEncoding(job);
  post({
    type: 'result', id: job.id, state, frames: job.frames,
    ...(job.frames ? { timing: {
      firstFrameAt: job.firstFrameAt,
      frameSpanMs: Math.round(job.lastWrite - job.firstWrite),
      maxFrameGapMs: Math.round(job.maxGap),
      underrunCount: job.underruns,
      maxBufferWaitMs: Math.round(job.maxBufferWait),
    } } : {}),
    ...(reason ? { reason } : {}),
  });
}

function pump(job) {
  if (active !== job || job.writing || job.timer) return;
  if (!isLive(job.generation, job.blockMedia)) {
    settle(job, 'cancelled', cancelReason);
    return;
  }
  const terminal = job.stop ?? (job.eof && !job.queue.length ? {
    state: job.frames ? 'sent' : 'failed',
    reason: job.frames ? undefined : 'SVC_AUDIO_EMPTY',
  } : null);
  if (terminal && !job.frames) {
    settle(job, terminal.state, terminal.reason);
    return;
  }
  if (!terminal && !job.queue.length) {
    job.waitingAt = job.next;
    return;
  }
  if (!terminal && job.next === null && !job.eof && job.queue.length < SVC_SEND_AHEAD_FRAMES) {
    if (job.completeSource) return;
    job.bufferUntil ??= performance.now() + streamStartDelayMs;
    const delay = Math.ceil(job.bufferUntil - performance.now());
    if (delay > 0) {
      job.bufferTimer ??= setTimeout(() => {
        job.bufferTimer = null;
        pump(job);
      }, delay);
      return;
    }
  }
  clearTimeout(job.bufferTimer);
  job.bufferTimer = null;

  const now = performance.now();
  if (!terminal && job.waitingAt !== null) {
    const waited = now - job.waitingAt;
    if (Math.round(waited) > 0) {
      job.underruns++;
      job.maxBufferWait = Math.max(job.maxBufferWait, waited);
    }
    job.waitingAt = null;
  }
  const slot = job.next ?? now;
  if (!job.stop && now < slot) {
    job.timer = setTimeout(() => {
      job.timer = null;
      pump(job);
    }, Math.ceil(slot - now));
    return;
  }

  job.writing = true;
  if (terminal) {
    writeMic(job, Buffer.alloc(0), error => {
      if (active !== job) return;
      const result = job.stop ?? terminal;
      if (error) settle(job, 'failed', mediaError(error));
      else {
        monitor(job, Buffer.alloc(0), true);
        settle(job, result.state, result.reason);
      }
    });
    return;
  }

  const opus = job.queue.shift();
  // Keep a monotonic 20 ms cadence across OS timer jitter (e.g. Windows 15.6 ms tick
  // overshooting a single 20 ms sleep by ~11 ms). Only rebase after a real >=80 ms stall.
  job.next = (now - slot >= SVC_FRAME_MS * 4 ? now : slot) + SVC_FRAME_MS;
  writeMic(job, opus, error => {
    if (active !== job) return;
    job.writing = false;
    if (error) {
      stopJob(job, 'failed', mediaError(error));
      return;
    }
    const written = performance.now();
    if (!job.frames) {
      job.firstFrameAt = new Date().toISOString();
      job.firstWrite = written;
    } else {
      job.maxGap = Math.max(job.maxGap, written - job.lastWrite);
    }
    job.lastWrite = written;
    monitor(job, opus);
    job.frames++;
    if (job.source) void fillFiniteWav(job);
    else post({ type: 'credit', id: job.id });
    pump(job);
  });
}

/** Read and encode ahead inside the same worker that owns the send clock. */
async function fillFiniteWav(job) {
  if (job.encoding || job.eof || job.stop || active !== job) return;
  job.encoding = true;
  let codec;
  try {
    codec = encoder ??= createPreparedOfficialOpusCodec(workerData.opus);
    while (job.queue.length < SVC_SEND_AHEAD_FRAMES && !job.stop && active === job) {
      if (!isLive(job.generation, job.blockMedia)) {
        settle(job, 'cancelled', cancelReason);
        break;
      }
      const frame = job.source.next();
      if (frame.done) {
        job.eof = true;
        pump(job);
        break;
      }
      const opus = await codec.encode(frame.value);
      if (active !== job || job.stop) break;
      if (!opus.length || opus.length > SVC_MAX_OPUS_BYTES) throw Error('SVC_OPUS_FRAME_INVALID');
      job.queue.push(opus);
      pump(job);
    }
  } catch {
    // A fatal codec error should not poison the next authorized utterance.
    if (encoder === codec) discardEncoding(job);
    if (active === job) stopJob(job, 'failed', 'SVC_OFFICIAL_OPUS_ENCODE_FAILED');
  } finally {
    job.encoding = false;
  }
}

function discardEncoding(job) {
  if (!job.encoding || !encoder) return;
  const codec = encoder;
  encoder = undefined;
  codec.close();
}

function stopJob(job, state, reason) {
  job.stop ??= { state, reason };
  discardEncoding(job);
  job.queue.length = 0;
  clearTimeout(job.timer);
  clearTimeout(job.bufferTimer);
  job.timer = null;
  job.bufferTimer = null;
  pump(job);
}

function invalidate() {
  endpoint = null;
  if (active) settle(active, 'cancelled', cancelReason);
}

function close() {
  if (closed) return;
  closed = true;
  invalidate();
  encoder?.close();
  encoder = undefined;
  try { socket.close(); } catch { /* a failed bind has no socket to close */ }
  parentPort.close();
}

socket.on('message', (packet, { address, port }) => post({ type: 'datagram', packet, address, port }));
socket.on('error', error => {
  if (active) settle(active, 'failed', 'SVC_UDP_WRITE_FAILED');
  post({ type: 'socketError', fatal: true, reason: udpError(error) });
  close();
});
socket.bind(0, workerData.bindHost, () => post({ type: 'bound' }));
parentPort.on('close', close);
parentPort.on('message', message => {
  if (closed) return;
  switch (message.type) {
    case 'wire':
      send(Buffer.from(message.packet), message, error => {
        if (error) post({ type: 'socketError', fatal: false, reason: udpError(error) });
      });
      return;
    case 'configure':
      if (message.generation < generation) return;
      if (message.generation > generation) {
        invalidate();
        sequence = 0n;
        generation = message.generation;
      }
      endpoint = {
        generation, key: Buffer.from(message.key), uuid: Buffer.from(message.uuid),
        port: message.port, address: message.address,
      };
      return;
    case 'invalidate':
      if (message.generation >= generation) {
        if (message.generation > generation) sequence = 0n;
        generation = message.generation;
        invalidate();
      }
      return;
    case 'close': close(); return;
    case 'monitor-consumed':
      monitorPending = Math.max(0, monitorPending - 1);
      monitorBytes = Math.max(0, monitorBytes - message.bytes);
      return;
    case 'start': {
      const { id, generation: requested, whisper, completeSource, blockMedia, wav, monitor } = message;
      if (!isLive(requested, blockMedia)) {
        post({ type: 'result', id, state: 'cancelled', frames: 0, reason: cancelReason });
      } else if (active) {
        post({ type: 'result', id, state: 'failed', frames: 0, reason: 'SVC_UPLOAD_ALREADY_PENDING' });
      } else {
        const source = wav && voiceWavFrames(Buffer.from(wav.buffer, wav.byteOffset, wav.byteLength));
        active = { id, generation: requested, whisper, completeSource, blockMedia, monitor, queue: [], eof: false, stop: null,
          writing: false, timer: null, next: null, frames: 0, maxGap: 0, waitingAt: null,
          underruns: 0, maxBufferWait: 0, bufferTimer: null, bufferUntil: null, source, encoding: false };
        if (source) void fillFiniteWav(active);
      }
      return;
    }
    default:
      break;
  }
  const job = active;
  if (!job || job.id !== message.id) return;
  if (message.type === 'frame' && !job.stop && !job.eof) {
    if (job.queue.length >= SVC_SEND_AHEAD_FRAMES) stopJob(job, 'failed', 'SVC_AUDIO_BUFFER_FULL');
    else {
      job.queue.push(Buffer.from(message.opus));
      pump(job);
    }
  } else if (message.type === 'finish') {
    job.eof = true;
    pump(job);
  } else if (message.type === 'cancel') {
    stopJob(job, 'cancelled', cancelReason);
  }
});
