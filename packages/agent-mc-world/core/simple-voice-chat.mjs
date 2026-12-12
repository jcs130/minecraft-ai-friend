/**
 * Native Simple Voice Chat client for an existing authenticated Mineflayer play connection.
 * Contract reused from jcs130/minecraft-ai-friend loopback clients that already completed
 * encrypted UDP auth and synthetic Opus exchange against real SVC Bukkit 2.6.27:
 *   paper/integrations/login-guard/tests/protocol/live_svc.mjs
 *   paper/integrations/touhou-maids/tests/svc-receiver.mjs
 *   paper/integrations/proximity-voice/tests/delivery-integration.mjs
 * Distinct from the optional mcagent:voice / attachProximityVoice bridge.
 * Secret material is kept in process memory only and is never logged or returned.
 */
import { createDecipheriv, randomUUID } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';
import { inspectVoiceWav } from './proximity-voice.mjs';
import { SvcPlayerStates, formatUuid } from './svc-player-states.mjs';
import { officialOpusWorkerOptions, voiceWavFrames, SVC_FRAME_SAMPLES, SVC_MAX_OPUS_BYTES, SVC_SAMPLE_RATE } from './simple-voice-chat-opus.mjs';
import { encryptedSvcPacket, readv, SVC_SEND_AHEAD_FRAMES } from './simple-voice-chat-wire.mjs';

export { vint, readv, SvcFrameClock } from './simple-voice-chat-wire.mjs';

export const SVC_COMPATIBILITY_VERSION = 20;
export const SVC_CHANNELS = [
  'voicechat:secret', 'voicechat:state', 'voicechat:states', 'voicechat:remove_state',
  'voicechat:request_secret', 'voicechat:update_state',
];
const REGISTER = Buffer.from(SVC_CHANNELS.join('\0'));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const attached = new WeakMap();

/** Parse a received voicechat:secret body. Official SecretPacket 2.6.x field order. Never returns the key. */
export function parseVoicechatSecret(data) {
  if (!Buffer.isBuffer(data) || data.length < 55) return null;
  const port = data.readInt32BE(16);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const playerUuid = data.subarray(20, 36);
  const codec = data[36];
  const mtuSize = data.readInt32BE(37);
  const voiceChatDistance = data.readDoubleBE(41);
  const keepAlive = data.readInt32BE(49);
  const groupsEnabled = !!data[53];
  const [hostLen, hostAt] = readv(data, 54);
  if (hostLen < 0 || hostAt + hostLen > data.length) return null;
  const voiceHost = data.toString('utf8', hostAt, hostAt + hostLen);
  let allowRecording = null, at = hostAt + hostLen;
  if (at < data.length) { allowRecording = !!data[at]; at += 1; }
  let udpHost = null, udpPort = port;
  if (/^\d+$/.test(voiceHost)) {
    udpPort = Number(voiceHost);
  } else if (voiceHost) {
    const cut = voiceHost.lastIndexOf(':');
    if (cut > 0 && /^\d+$/.test(voiceHost.slice(cut + 1))) {
      udpHost = voiceHost.slice(0, cut);
      udpPort = Number(voiceHost.slice(cut + 1));
    } else udpHost = voiceHost;
  }
  if (!Number.isInteger(udpPort) || udpPort < 1 || udpPort > 65535) return null;
  return {
    port, udpHost, udpPort, playerUuid, codec, mtuSize, voiceChatDistance,
    keepAlive, groupsEnabled, voiceHost, allowRecording, byteLength: data.length,
  };
}

function requestSecretBody(version = SVC_COMPATIBILITY_VERSION) {
  const body = Buffer.alloc(4);
  body.writeInt32BE(version);
  return body;
}

/** RFC 2544 benchmark range used by fake-IP / intercepting resolvers; never a real voice server. */
const fakeAddress = (ip) => /^198\.(18|19)\./.test(ip);
const normalizeUdpPeer = (host) => {
  if (typeof host !== 'string') return null;
  const trimmed = host.trim();
  const unwrapped = trimmed.toLowerCase().startsWith('::ffff:') ? trimmed.slice(7) : trimmed;
  return isIP(unwrapped) === 4 && !fakeAddress(unwrapped) ? unwrapped : null;
};
async function defaultResolveUdpHost(host) {
  if (isIP(host)) return host;
  const { address } = await dnsLookup(host, { family: 4 });
  return address;
}

export function attachSimpleVoiceChat(bot, {
  onAudio, onState, onPublicAudio, publicAudioActive, isAuthenticated, opus, bindHost = '0.0.0.0', resolveUdpHost = defaultResolveUdpHost,
  serverHost, udpPort, pinnedAddresses,
  compatibilityVersion = SVC_COMPATIBILITY_VERSION, fallbackCompatibilityVersions, channelPrefix = 'voicechat', timeoutMs = 15000,
} = {}) {
  const prefix = channelPrefix === 'vc' ? 'vc' : 'voicechat';
  const ch = (name) => `${prefix}:${name}`;
  const registerBuffer = prefix === 'voicechat'
    ? REGISTER
    : Buffer.from(['secret', 'state', 'states', 'remove_state', 'request_secret', 'update_state'].map(ch).join('\0'));
  const versionCandidates = [
    compatibilityVersion,
    ...(Array.isArray(fallbackCompatibilityVersions)
      ? fallbackCompatibilityVersions.filter((v) => Number.isInteger(v) && v > 0 && v !== compatibilityVersion)
      : []),
  ];
  let versionIndex = 0;
  let activeCompatibilityVersion = versionCandidates[0];
  const pinnedSet = new Set((pinnedAddresses ?? []).map(normalizeUdpPeer).filter(Boolean));
  const ready = () => bot?._client?.state === 'play' && (!isAuthenticated || isAuthenticated());
  if (!ready()) throw Error('SVC_AUTHENTICATED_PLAY_REQUIRED');
  if (!opus || typeof opus.encode !== 'function') throw Error('SVC_OPUS_CODEC_REQUIRED');
  const workerOpus = officialOpusWorkerOptions(opus);
  if (udpPort !== undefined && (!Number.isSafeInteger(udpPort) || udpPort < 1 || udpPort > 65535)) throw Error('SVC_UDP_PORT_INVALID');
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300000) throw Error('SVC_TIMEOUT_INVALID');
  attached.get(bot)?.close();
  const connectionLifetime = new AbortController();
  let voiceSession = new AbortController();
  const peers = new SvcPlayerStates();
  let closed = false, key, uuid, secretMeta = null, socketWorker = null, keepalive = null, udpAuthenticated = false, udpValidated = false, udpAddress = null, resolveError = null, authTimer = null, authTries = 0;
  let generation = 0, activeUpload = null;
  const liveGeneration = new Int32Array(new SharedArrayBuffer(4));
  let receivedAudioFrames = 0;
  let handshakePhase = 'binding', udpTargetSource = null, secretTimer = null;
  const stopSecretTimer = () => { clearTimeout(secretTimer); secretTimer = null; };
  const isPublicProximity = () => {
    if (!secretMeta || !uuid) return false;
    const self = peers.get(formatUuid(uuid, 0));
    return !self?.groupId && (secretMeta.groupsEnabled === false || Boolean(self && !self.disconnected));
  };
  const stateOf = (listenerUuid) => ({
    transport: 'simple-voice-chat',
    compatibilityVersion: activeCompatibilityVersion,
    channelPrefix: prefix,
    connected: !closed && ready() && !!secretMeta && !!udpAddress,
    udpPort: secretMeta?.udpPort ?? null,
    voiceHost: secretMeta?.voiceHost ?? '',
    handshakePhase,
    udpTargetSource,
    codec: secretMeta?.codec ?? null,
    keepAlive: secretMeta?.keepAlive ?? null,
    voiceChatDistance: secretMeta?.voiceChatDistance ?? null,
    ...(listenerUuid ? {listener: peers.get(listenerUuid), ownPlayer:uuid ? peers.get(formatUuid(uuid,0)) : null} : {}),
    receivedAudioFrames,
    // True only after the server's AuthenticateAck datagram was decrypted. Still not hearing evidence.
    udpAuthenticated: !closed && udpAuthenticated,
    /** Server answered ConnectionCheck (official AuthThread second phase). */
    udpValidated: !closed && udpValidated,
    publicProximity: !closed && isPublicProximity(),
    recipientHeard: 'unknown',
  });
  const emitState = (row) => {
    if (row.state !== 'udp-send-failed') handshakePhase = row.state;
    try { onState?.({ ...row, handshakePhase, udpTargetSource, udpPort: secretMeta?.udpPort ?? null }); } catch {}
  };
  const canMonitor = () => {
    if (!onPublicAudio || !udpValidated || !uuid || !ready()) return false;
    const own = peers.get(formatUuid(uuid, 0));
    if (!own || own.disabled || own.disconnected || own.groupId) return false;
    try { return publicAudioActive?.() ?? true; } catch { return false; }
  };
  const monitor = (row) => { try { onPublicAudio?.(row); } catch {} };

  const send = (id, body = Buffer.alloc(0)) => {
    if (closed || !key || !uuid || !socketWorker || !secretMeta || !udpAddress) throw Error('SVC_NOT_CONNECTED');
    socketWorker.postMessage({ type: 'wire', packet: encryptedSvcPacket({ key, uuid }, id, body),
      port: secretMeta.udpPort, address: udpAddress });
  };

  const onUdp = (packet, rinfo) => {
    if (closed || !key || !uuid) return;
    try {
      // voiceHost may be a DNS name (e.g. "voice.example:24454"); replies come from its resolved address.
      if (!udpAddress || rinfo.address !== udpAddress) return;
      if (rinfo.port !== secretMeta.udpPort) return;
      if (packet[0] !== 255 || packet.length < 2) return;
      // Server-to-client datagrams follow official NetworkMessage.writeServer: magic, then a
      // length-prefixed ciphertext. Only client-to-server datagrams carry the player UUID
      // (readPacketServer), so the receive path must not skip 16 bytes here.
      const [len, at] = readv(packet, 1);
      const enc = packet.subarray(at, at + len);
      const dec = createDecipheriv('aes-128-gcm', key, enc.subarray(0, 12));
      dec.setAuthTag(enc.subarray(-16));
      const data = Buffer.concat([dec.update(enc.subarray(12, -16)), dec.final()]);
      if (data[0] === 6) {
        if (!udpAuthenticated) { udpAuthenticated = true; emitState({ state: 'udp-authenticated', ...stateOf() }); }
        if (!udpValidated) send(9);
      }
      else if (data[0] === 10) {
        if (udpAuthenticated && !udpValidated) {
          udpValidated = true; stopAuthLoop();
          bot._client.write('custom_payload', {channel:ch('update_state'),data:Buffer.from([0])});
          emitState({ state: 'udp-validated', ...stateOf() });
        }
      }
      else if (data[0] === 8) send(8);
      else if (data[0] === 9) send(10);
      else if (data[0] === 2 || data[0] === 3 || data[0] === 4) {
        const pos = data[0] === 4 ? 57 : 33;
        const [size, start] = readv(data, pos);
        const tail = start + size;
        if (size < 0 || size > 4096 || tail + 8 + (data[0] === 3 ? 1 : 5) > data.length) return;
        if (size > 0) receivedAudioFrames++;
        const hear = onAudio && udpAuthenticated;
        // Nearby PlayerSoundPacket (non-whisper) and LocationalSoundPacket may be relayed to the viewer.
        const share = ((data[0] === 2 && (data[tail + 12] & 1) === 0) || data[0] === 4) && canMonitor();
        if (hear || share) {
          const frame = {channelUuid:formatUuid(data,1),speakerUuid:formatUuid(data,17),
            sequence:data.readBigInt64BE(tail).toString(),ended:size===0,opus:Buffer.from(data.subarray(start,tail)),
            ...(data[0] === 4 ? { distance: data.readFloatBE(tail + 8),
              position: { x: data.readDoubleBE(33), y: data.readDoubleBE(41), z: data.readDoubleBE(49) } } : {})};
          if (share) monitor({ kind: 'incoming', ...frame, distance: data.readFloatBE(tail + 8) });
          if (hear) onAudio({kind:data[0]===3?'group':data[0]===4?'positional':'nearby',bytes:size,heard:'unknown', ...frame});
        }
      }
    } catch { /* malformed datagrams are dropped; they are not hearing evidence */ }
  };

  // Official ClientVoicechatConnection.AuthThread: resend Authenticate every second until the
  // AuthenticateAck arrives, then ConnectionCheck every second until ConnectionCheckAck.
  // A single datagram is not enough over a real network / proxy (first packets are often lost).
  const AUTH_INTERVAL_MS = 1000, AUTH_MAX_TRIES = 30;
  const stopAuthLoop = () => { if (authTimer) { clearInterval(authTimer); authTimer = null; } };
  const authStep = () => {
    if (closed || !udpAddress) { stopAuthLoop(); return; }
    if (udpValidated) { stopAuthLoop(); return; }
    if (++authTries > AUTH_MAX_TRIES) {
      stopAuthLoop();
      emitState({ state: udpAuthenticated ? 'udp-validate-timeout' : 'udp-auth-timeout', tries: authTries - 1, ...stateOf() });
      return;
    }
    try { if (!udpAuthenticated) send(5, Buffer.concat([uuid, key])); else send(9); } catch {}
  };
  const startAuthLoop = () => {
    stopAuthLoop(); authTries = 0;
    authStep();
    authTimer = setInterval(authStep, AUTH_INTERVAL_MS);
    authTimer.unref?.();
  };

  const onPayload = (packet) => {
    if (closed || !ready() || !Buffer.isBuffer(packet.data)) return;
    if (packet.channel !== ch('secret') && packet.channel !== 'voicechat:secret' && packet.channel !== 'vc:secret') {
      peers.update(packet.channel, packet.data);
      return;
    }
    const parsed = parseVoicechatSecret(packet.data);
    if (!parsed) {
      emitState({ state: 'secret-invalid', reason: 'SVC_SECRET_INVALID' });
      return;
    }
    stopSecretTimer();
    const socketPeer = normalizeUdpPeer(bot._client?.socket?.remoteAddress);
    const socketPeerSource = socketPeer && pinnedSet.has(socketPeer) ? 'pinned-socket-peer' : 'socket-peer';
    udpTargetSource = parsed.udpHost ? 'advertised' : socketPeer ? socketPeerSource : serverHost ? 'configured-server' : 'bind-host';
    if (!parsed.udpHost) parsed.udpHost = socketPeer || serverHost || bindHost;
    if (udpPort !== undefined) parsed.udpPort = udpPort;
    const same = key?.equals(packet.data.subarray(0,16)) && uuid?.equals(packet.data.subarray(20,36))
      && parsed.udpHost === secretMeta?.udpHost && parsed.udpPort === secretMeta?.udpPort;
    if (same && udpValidated) return;
    if (key && !same) {
      Atomics.store(liveGeneration, 0, ++generation);
      socketWorker?.postMessage({ type: 'invalidate', generation });
      voiceSession.abort(); voiceSession = new AbortController();
      peers.rows.clear(); udpAuthenticated = false; udpValidated = false;
      stopAuthLoop(); clearInterval(keepalive); keepalive = null;
    }
    key = Buffer.from(packet.data.subarray(0, 16));
    uuid = Buffer.from(packet.data.subarray(20, 36));
    secretMeta = parsed;
    udpAddress = null; resolveError = null;
    emitState({ state: 'secret-received', ...stateOf() });
    const meta = secretMeta;
    Promise.resolve().then(() => resolveUdpHost(meta.udpHost)).then((address) => {
      if (closed || secretMeta !== meta) return;
      if (!address || !isIP(address) || fakeAddress(address)) throw Error('SVC_UDP_HOST_UNRESOLVED');
      udpAddress = address;
      if (!socketWorker) return;
      socketWorker.postMessage({ type: 'configure', generation, key, uuid, port: meta.udpPort, address });
      startAuthLoop();
      if (!keepalive) {
        const interval = Number.isInteger(meta.keepAlive) && meta.keepAlive >= 200 ? meta.keepAlive : 1000;
        keepalive = setInterval(() => { if (udpAuthenticated) { try { send(8); } catch {} } }, interval);
      }
      emitState({ state: 'udp-auth-sent', ...stateOf() });
    }).catch((err) => {
      if (closed || secretMeta !== meta) return;
      resolveError = String(err?.message || err).includes('SVC_') ? String(err.message) : 'SVC_UDP_HOST_UNRESOLVED';
      emitState({ state: 'udp-host-unresolved', reason: resolveError, recipientHeard: 'unknown' });
    });
  };

  const sendSecretRequest = (registerChannels) => {
    if (closed || !ready()) return;
    stopSecretTimer();
    activeCompatibilityVersion = versionCandidates[versionIndex] ?? compatibilityVersion;
    emitState({ state: versionIndex === 0 ? 'request-secret' : 'version-fallback', compatibilityVersion: activeCompatibilityVersion });
    secretTimer = setTimeout(() => {
      secretTimer = null;
      if (closed || secretMeta || !ready()) return;
      if (versionIndex + 1 < versionCandidates.length) {
        versionIndex += 1;
        sendSecretRequest(false);
        return;
      }
      emitState({ state: 'secret-timeout', reason: 'SVC_HANDSHAKE_TIMEOUT', compatibilityVersion: activeCompatibilityVersion });
    }, timeoutMs);
    secretTimer.unref?.();
    if (registerChannels) {
      bot._client.write('custom_payload', { channel: 'minecraft:register', data: Buffer.from(registerBuffer) });
    }
    bot._client.write('custom_payload', { channel: ch('request_secret'), data: requestSecretBody(activeCompatibilityVersion) });
  };
  const handshake = () => {
    versionIndex = 0;
    sendSecretRequest(true);
  };

  const close = (unregister = true) => {
    if (closed) return;
    closed = true;
    stopSecretTimer();
    Atomics.store(liveGeneration, 0, -1);
    connectionLifetime.abort();
    if (keepalive) { clearInterval(keepalive); keepalive = null; }
    stopAuthLoop();
    try { bot._client.off('custom_payload', onPayload); } catch {}
    try { bot._client.off('state', onProtocolState); } catch {}
    try { bot._client.off('respawn', onProtocolRespawn); } catch {}
    try { bot.off('end', ended); } catch {}
    if (unregister && bot?._client?.state === 'play') {
      try { bot._client.write('custom_payload', { channel: 'minecraft:unregister', data: Buffer.from(registerBuffer) }); } catch {}
    }
    activeUpload?.finish({ state: 'cancelled', reason: 'SVC_UPLOAD_CANCELLED_OR_DISCONNECTED' });
    if (socketWorker) {
      const worker = socketWorker;
      socketWorker = null;
      // Retire the worker's encoder as well as its socket. The generation
      // fence already prevents it from writing any more media.
      const timeout = setTimeout(() => void worker.terminate().catch(() => {}), 1000);
      timeout.unref();
      worker.once('exit', () => clearTimeout(timeout));
      worker.postMessage({ type: 'close' });
    }
    key = undefined; uuid = undefined; secretMeta = null; udpAuthenticated = false; udpValidated = false; udpAddress = null;
    peers.rows.clear();
    if (attached.get(bot)?.close === close) attached.delete(bot);
    emitState({ state: 'closed', recipientHeard: 'unknown' });
  };
  const ended = () => close(false);
  const onProtocolState = state => { if (state !== 'play') activeUpload?.suspend(); };
  const onProtocolRespawn = () => { if (!ready()) activeUpload?.suspend(); };

  const onSocketMessage = message => {
    if (closed) return;
    switch (message.type) {
      case 'bound': handshake(); break;
      case 'datagram': onUdp(Buffer.from(message.packet), message); break;
      case 'credit': if (activeUpload?.id === message.id) activeUpload.credit(); break;
      case 'result': if (activeUpload?.id === message.id) activeUpload.finish(message); break;
      case 'monitor':
        socketWorker?.postMessage({ type: 'monitor-consumed', bytes: message.opus.byteLength });
        if (message.generation === generation && activeUpload?.id === message.id && canMonitor()) {
          monitor({ kind: 'outgoing', requestId: message.id, sequence: message.sequence,
            opus: Buffer.from(message.opus), ended: message.ended });
        }
        break;
      case 'socketError':
        emitState({ state: 'udp-send-failed', reason: message.reason });
        if (message.fatal) close();
        break;
    }
  };
  const workerEnded = () => {
    if (closed) return;
    activeUpload?.finish({ state: 'failed', reason: 'SVC_UDP_WORKER_EXIT' });
    emitState({ state: 'udp-send-failed', reason: 'SVC_UDP_WORKER_EXIT' });
    close();
  };

  const waitReady = async (signal, requireAuth = false) => {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (closed) throw Error('SVC_CONNECTION_ENDED');
      if (signal?.aborted) throw Error('SVC_CANCELLED');
      if (secretMeta && socketWorker && udpAddress && (!requireAuth || udpAuthenticated)) return;
      if (resolveError) throw Error(resolveError);
      await sleep(20);
    }
    if (requireAuth && udpAddress) throw Error('SVC_UDP_AUTH_TIMEOUT');
    throw Error(secretMeta ? 'SVC_UDP_HOST_UNRESOLVED' : 'SVC_HANDSHAKE_TIMEOUT');
  };

  const client = {
    transport: 'simple-voice-chat',
    get compatibilityVersion() { return activeCompatibilityVersion; },
    state: stateOf,
    async ready(signal) { await waitReady(signal); return stateOf(); },
    async upload(wav, options = {}) {
      inspectVoiceWav(wav);
      return workerOpus
        ? uploadSource(null, options, true, wav)
        : uploadSource(ReadableStream.from(voiceWavFrames(wav)), options, true);
    },
    uploadFrames(source, options) { return uploadSource(source, options); },
    close,
  };

  async function uploadSource(source, { requestId = randomUUID(), signal, whisper = false, program = false } = {}, completeSource = false, wav) {
    if (!UUID.test(requestId)) throw Error('SVC_REQUEST_UUID_REQUIRED');
    if (activeUpload) throw Error('SVC_UPLOAD_ALREADY_PENDING');
    const reader = wav ? null : source.getReader();
    const session = voiceSession;
    const lifetime = AbortSignal.any([session.signal, connectionLifetime.signal, ...(signal ? [signal] : [])]);
    const socket = socketWorker;
    const stopReading = () => { void reader?.cancel(lifetime.reason).catch(() => {}); };
    const cancellation = { state: 'cancelled', frames: 0, reason: 'SVC_UPLOAD_CANCELLED_OR_DISCONNECTED' };
    const receipt = ({ state, frames = 0, timing, reason }) => ({ requestId, transport: 'simple-voice-chat', state, frames,
      ...(timing ? { timing } : {}), ...(reason ? { reason } : {}), recipientHeard: 'unknown' });
    const completion = Promise.withResolvers();
    const stopEncoding = new AbortController();
    const producerSignal = AbortSignal.any([lifetime, stopEncoding.signal]);
    const blockMedia = new Int32Array(new SharedArrayBuffer(4));
    let credited = SVC_SEND_AHEAD_FRAMES, queued = 0, wake = null, result;
    let started = false, drained = false, cancelling = false;
    const notify = () => { wake?.(); wake = null; };
    const post = (type, fields = {}) => socket.postMessage({ type, id: requestId, ...fields });
    const cancelled = () => closed || lifetime.aborted || !ready();
    const cancel = () => {
      if (!ready()) Atomics.store(blockMedia, 0, 1);
      stopReading(); notify();
      if (started && !result && !cancelling && !closed && socket === socketWorker) {
        cancelling = true;
        post('cancel');
      }
    };
    activeUpload = {
      id: requestId,
      credit() { credited++; notify(); },
      suspend() { Atomics.store(blockMedia, 0, 1); cancel(); },
      finish(message) {
        if (result) return;
        result = message;
        completion.resolve(message);
        stopEncoding.abort();
        if (!drained) stopReading();
        notify();
      },
    };
    // The socket thread owns finite official WAVs and UDP timing. A live
    // stream or a host-supplied codec can still fill the same microphone window.
    lifetime.addEventListener('abort', cancel, { once: true });
    try {
      if (!socket || cancelled()) return receipt(cancellation);
      await waitReady(lifetime, true);
      if (cancelled()) return receipt(result ?? cancellation);
      const monitor = !whisper && !program && canMonitor();
      if (wav) {
        const bytes = Uint8Array.from(wav);
        socket.postMessage({ type: 'start', id: requestId, generation, whisper, completeSource, blockMedia, monitor, wav: bytes }, [bytes.buffer]);
      } else {
        post('start', { generation, whisper, completeSource, blockMedia, monitor });
      }
      started = true;
      while (reader && !cancelled() && !result) {
        if (!credited) await new Promise(resolve => { wake = resolve; });
        if (cancelled() || result) break;
        const { done, value } = await reader.read();
        if (cancelled() || result) break;
        if (done) { drained = true; post('finish'); break; }
        if (!(value instanceof Int16Array) || value.length !== SVC_FRAME_SAMPLES) throw Error('SVC_PCM_960_REQUIRED');
        if (queued >= SVC_SAMPLE_RATE * (program ? 300 : 30) / SVC_FRAME_SAMPLES) throw Error('SVC_AUDIO_DURATION_EXCEEDED');
        const encoded = await encodeOrAbort(opus, value, producerSignal, program);
        if (cancelled() || result) break;
        if (!(encoded instanceof Uint8Array) || !encoded.length || encoded.length > SVC_MAX_OPUS_BYTES) throw Error('SVC_OPUS_FRAME_INVALID');
        credited--; queued++;
        post('frame', { opus: encoded });
      }
      if (cancelled()) cancel();
      const ended = await completion.promise;
      if (ended.state === 'failed') throw Error(ended.reason ?? 'SVC_UDP_WRITE_FAILED');
      return receipt(ended);
    } catch (error) {
      if (result?.state === 'failed') throw Error(result.reason ?? 'SVC_UDP_WRITE_FAILED', { cause: error });
      if (cancelled() || result?.state === 'cancelled') {
        cancel();
        return receipt(started ? await completion.promise : result ?? cancellation);
      }
      cancel();
      if (started) await completion.promise;
      throw error;
    } finally {
      lifetime.removeEventListener('abort', cancel);
      if (!drained) stopReading();
      reader?.releaseLock();
      activeUpload = null;
    }
  }
  socketWorker = new Worker(new URL('./simple-voice-chat-udp-worker.mjs', import.meta.url), {
    workerData: { bindHost, liveGeneration, opus: workerOpus }, execArgv: [], env: {},
  });
  socketWorker.on('message', onSocketMessage);
  socketWorker.once('error', workerEnded);
  socketWorker.once('exit', workerEnded);
  bot._client.on('custom_payload', onPayload);
  bot._client.on('state', onProtocolState);
  bot._client.on('respawn', onProtocolRespawn);
  bot.once('end', ended);
  attached.set(bot, client);
  return client;
}

async function encodeOrAbort(opus, frame, signal, program = false) {
  signal.throwIfAborted();
  const interrupted = Promise.withResolvers();
  const abort = () => interrupted.reject(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  try { return await Promise.race([opus.encode(frame, program ? { program: true } : undefined), interrupted.promise]); }
  finally { signal.removeEventListener('abort', abort); }
}

export { createOfficialOpusCodec, pcm16Mono48kFromWav, pcmFrames, SVC_SAMPLE_RATE, SVC_FRAME_SAMPLES } from './simple-voice-chat-opus.mjs';
