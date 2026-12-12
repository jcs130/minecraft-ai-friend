import { SvcPerformance, songEndpoint } from '../core/svc-performance.ts';
import { SvcPublicSpeech } from '../core/svc-public-speech.ts';
import type { ChatDeliveryReceipt } from '../src/contracts/chat-delivery.ts';
import { EventEmitter } from 'node:events';
import { createSocket } from 'node:dgram';
import { createDecipheriv, createCipheriv, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { describe, expect, it, afterEach, vi } from 'vitest';
import {
  attachSimpleVoiceChat, parseVoicechatSecret, createOfficialOpusCodec,
  inspectVoiceWav, SVC_COMPATIBILITY_VERSION, SVC_CHANNELS, type SimpleVoiceChatPublicAudio,
} from '../src/simple-voice-chat.ts';
import { SIMPLE_VOICE_CHAT_TOOL, SimpleVoiceChatLane } from '../core/simple-voice-chat-lane.ts';
import { MinecraftWorld } from '../core/world.ts';
import { PROXIMITY_VOICE_TOOL } from '../core/proximity-voice-lane.ts';
import { vint, readv, SvcFrameClock } from '../core/simple-voice-chat.mjs';
import { pcm16Mono48kFromWav, SVC_FRAME_SAMPLES } from '../core/simple-voice-chat-opus.mjs';

// Official SVC jar (Concentus codec) is not redistributed; point SVC_OFFICIAL_JAR at a local copy.
const OFFICIAL_JAR = process.env.SVC_OFFICIAL_JAR || '';
const JAVA = process.env.SVC_JAVA || (process.env.JAVA_HOME ? join(process.env.JAVA_HOME, 'bin/java') : 'java');
const HAS_JAR = !!OFFICIAL_JAR && existsSync(OFFICIAL_JAR);
const itJar = it.skipIf(!HAS_JAR);
const JAVAC = JAVA.replace(/java$/, 'javac');

function makeWav(durationMs = 200, sampleRate = 48000) {
  const samples = Math.round(sampleRate * durationMs / 1000);
  const data = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) data.writeInt16LE(Math.round(8000 * Math.sin(2 * Math.PI * 440 * i / sampleRate)), i * 2);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + data.length, 4); header.write('WAVE', 8);
  header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22); header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write('data', 36); header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

function secretPacket({ port, key, uuid, host }: { port: number; key: Buffer; uuid: Buffer; host: string }) {
  const hostBuf = Buffer.from(host, 'utf8');
  const out = Buffer.alloc(55 + hostBuf.length + 10);
  key.copy(out, 0);
  out.writeInt32BE(port, 16);
  uuid.copy(out, 20);
  out[36] = 0;
  out.writeInt32BE(1024, 37);
  out.writeDoubleBE(48, 41);
  out.writeInt32BE(1000, 49);
  out[53] = 1;
  let at = 54;
  const vintBuf = vint(hostBuf.length);
  vintBuf.copy(out, at); at += vintBuf.length;
  hostBuf.copy(out, at); at += hostBuf.length;
  out[at++] = 1;
  return out.subarray(0, at);
}

// Official NetworkMessage.writeServer: magic 0xFF + varint length + iv/ciphertext/tag. No player UUID.
function serverDatagram(encrypted: Buffer) {
  return Buffer.concat([Buffer.from([255]), vint(encrypted.length), encrypted]);
}
function encryptFor(key: Buffer, plain: Buffer) {
  const iv = randomBytes(12), cipher = createCipheriv('aes-128-gcm', key, iv);
  return Buffer.concat([iv, cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
}

function fakeBot() {
  const client = new EventEmitter() as EventEmitter & { state: string; write: (name: string, pkt: any) => void };
  client.state = 'play';
  const writes: any[] = [];
  client.write = (name, pkt) => { writes.push({ name, ...pkt }); };
  const bot: any = { _client: client, on: client.on.bind(client), once: client.once.bind(client), off: client.off.bind(client), emit: client.emit.bind(client) };
  return { bot, client, writes };
}

async function listenUdp() {
  const sock = createSocket('udp4');
  const port: number = await new Promise((resolve) => sock.bind(0, '127.0.0.1', () => resolve(sock.address().port)));
  return { sock, port };
}

const clean: Array<() => void> = [];
afterEach(() => { for (const fn of clean.splice(0)) try { fn(); } catch {} });

describe('native Simple Voice Chat client (jcs130 contract + official codec)', () => {
  it('mirrors only authenticated public proximity frames and actual local UDP writes', async () => {
    const { sock, port } = await listenUdp();
    clean.push(() => sock.close());
    const key = randomBytes(16), uuid = randomBytes(16);
    const packetOpus = Buffer.from([0xf8, 0xff, 0xfe]);
    const incoming: string[] = [], gameWrites: Buffer[] = [], monitored: SimpleVoiceChatPublicAudio[] = [];
    const positional: unknown[] = [];
    let sendToClient: ((plain: Buffer) => void) | undefined;
    sock.on('message', (packet, { port: peerPort, address }) => {
      const [len, at] = readv(packet, 17);
      const enc = packet.subarray(at, at + len);
      const decipher = createDecipheriv('aes-128-gcm', key, enc.subarray(0, 12));
      decipher.setAuthTag(enc.subarray(-16));
      const plain = Buffer.concat([decipher.update(enc.subarray(12, -16)), decipher.final()]);
      const send = (data: Buffer) => sock.send(serverDatagram(encryptFor(key, data)), peerPort, address);
      if (plain[0] === 5) send(Buffer.from([6]));
      if (plain[0] === 9) { sendToClient = send; send(Buffer.from([10])); }
      if (plain[0] === 1) {
        const [size, start] = readv(plain, 1);
        if (size) gameWrites.push(plain.subarray(start, start + size));
      }
    });
    const { bot, client } = fakeBot();
    const voice = attachSimpleVoiceChat(bot, { opus: { encode: () => packetOpus }, bindHost: '127.0.0.1', timeoutMs: 8000,
      onAudio: row => { incoming.push(row.kind); if (row.kind==='positional') positional.push(row); },
      onPublicAudio: frame => monitored.push(frame) });
    clean.push(() => voice.close());
    client.emit('custom_payload', { channel: 'voicechat:secret', data: secretPacket({ port, key, uuid, host: `127.0.0.1:${port}` }) });
    await expect.poll(() => voice.state().udpValidated, { timeout: 5000 }).toBe(true);

    const ids = Buffer.concat([randomBytes(16), randomBytes(16)]);
    const sendAudio = (kind: number, sequence: number, whisper = false) => {
      const tail = Buffer.alloc(8); tail.writeBigInt64BE(BigInt(sequence));
      const range = Buffer.alloc(4); range.writeFloatBE(48);
      sendToClient!(Buffer.concat([Buffer.from([kind]), ids, vint(packetOpus.length), packetOpus, tail,
        kind === 2 ? range : Buffer.alloc(0), Buffer.from([whisper ? 1 : 0])]));
    };
    const ownState = (group?: Buffer) => client.emit('custom_payload', { channel: 'voicechat:state', data: Buffer.concat([
      Buffer.from([0, 0]), uuid, vint(4), Buffer.from('Self'), Buffer.from([group ? 1 : 0]), ...(group ? [group] : []),
    ]) });

    sendAudio(2, 1); // An unknown local group does not authorize relaying.
    await expect.poll(() => incoming.length).toBe(1);
    expect(monitored).toEqual([]);
    ownState();
    sendAudio(2, 2);
    sendAudio(3, 3);
    sendAudio(2, 4, true);
    await expect.poll(() => incoming.length).toBe(4);
    expect(monitored).toEqual([expect.objectContaining({ kind: 'incoming', opus: packetOpus, sequence: '2', distance: 48 })]);

    // A busy game tick used to drop every monitor frame after eight outstanding writes.
    const location = Buffer.alloc(24);
    location.writeDoubleBE(-21.5); location.writeDoubleBE(64, 8); location.writeDoubleBE(34.75, 16);
    const distance = Buffer.alloc(4); distance.writeFloatBE(20);
    sendToClient!(Buffer.concat([Buffer.from([4]), ids, location, vint(packetOpus.length), packetOpus, Buffer.alloc(8), distance, Buffer.of(0)]));
    await expect.poll(() => monitored.length).toBe(2);
    expect(monitored[1]).toMatchObject({ kind: 'incoming', position: { x: -21.5, y: 64, z: 34.75 }, distance: 20 });
    expect(positional).toMatchObject([{ kind:'positional', position:{ x:-21.5,y:64,z:34.75 }, distance:20,
      speakerUuid:expect.any(String), channelUuid:expect.any(String) }]);
    const uploading = voice.upload(makeWav(750));
    await expect.poll(() => gameWrites.length, { interval: 5 }).toBeGreaterThan(0);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 360);
    const normal = await uploading;
    expect(normal.state).toBe('sent');
    await expect.poll(() => gameWrites.length).toBe(normal.frames);
    const outgoing = monitored.filter(frame => frame.kind === 'outgoing');
    expect(outgoing.filter(frame => !frame.ended).map(frame => frame.opus)).toEqual(gameWrites);
    expect(outgoing.at(-1)).toMatchObject({ ended: true, opus: Buffer.alloc(0), requestId: normal.requestId });

    const monitorCount = monitored.length;
    ownState(randomBytes(16));
    sendAudio(2, 5);
    expect((await voice.upload(makeWav(110))).state).toBe('sent');
    ownState();
    expect((await voice.upload(makeWav(110), { whisper: true })).state).toBe('sent');
    expect(monitored).toHaveLength(monitorCount);
    expect(incoming).toHaveLength(6);
  }, 15_000);

  it('parses official SecretPacket order including voiceHost, without exposing the key', () => {
    const key = randomBytes(16), uuid = randomBytes(16);
    const body = secretPacket({ port: 24454, key, uuid, host: '127.0.0.1:24454' });
    const parsed = parseVoicechatSecret(body);
    expect(parsed).toMatchObject({ port: 24454, udpHost: '127.0.0.1', udpPort: 24454, voiceHost: '127.0.0.1:24454', keepAlive: 1000 });
    expect(JSON.stringify(parsed)).not.toContain(key.toString('hex'));
    expect(parsed).not.toHaveProperty('key');
    expect(parseVoicechatSecret(secretPacket({port:24454,key,uuid,host:'35527'}))).toMatchObject({udpHost:null,udpPort:35527});
    expect(parseVoicechatSecret(secretPacket({port:24454,key,uuid,host:'65536'}))).toBeNull();
    expect(SVC_COMPATIBILITY_VERSION).toBe(20);
    expect(SVC_CHANNELS).toContain('voicechat:request_secret');
  });

  it('reports a missing secret response without a synthesis or upload request', async () => {
    const { bot, writes } = fakeBot();
    const observed: unknown[] = [];
    const voice = attachSimpleVoiceChat(bot, {
      opus: { encode: () => Buffer.from([1]) },
      bindHost: '127.0.0.1',
      timeoutMs: 60,
      onState: event => observed.push(event),
    });
    clean.push(() => voice.close());
    await expect.poll(() => voice.state().handshakePhase, { timeout: 4_000 }).toBe('secret-timeout');
    expect(writes.filter(row => row.channel === 'voicechat:request_secret')).toHaveLength(1);
    expect(voice.state()).toMatchObject({ udpAuthenticated: false, udpValidated: false, udpTargetSource: null });
    expect(observed).toContainEqual(expect.objectContaining({ state: 'secret-timeout', reason: 'SVC_HANDSHAKE_TIMEOUT' }));
  });

  it('emits a redacted UDP route failure even without a Viewer audio subscription', async () => {
    const { bot, client, writes } = fakeBot();
    const host = 'private-voice.example.test';
    const key = randomBytes(16);
    const diagnostics: unknown[] = [];
    const lane = new SimpleVoiceChatLane({
      config: () => ({ enabled: true, officialJar: '', javaPath: '', compatibilityVersion: 20, viewerAudio: false }),
      blob: () => null,
      opus: () => ({ encode: () => Buffer.from([1]) }),
      resolveUdpHost: async () => { throw Error('SVC_UDP_HOST_UNRESOLVED'); },
      connectionDiagnostic: event => diagnostics.push(event),
    });
    clean.push(() => lane.disconnect());
    lane.sync({ bot, stillCurrent: () => true });
    await expect.poll(() => writes.some(row => row.channel === 'voicechat:request_secret'), { timeout: 4_000 }).toBe(true);
    client.emit('custom_payload', { channel: 'voicechat:secret', data: secretPacket({ port: 24454, key, uuid: randomBytes(16), host }) });
    await expect.poll(() => lane.status().handshakePhase).toBe('udp-host-unresolved');
    expect(diagnostics).toContainEqual(expect.objectContaining({ phase: 'udp-host-unresolved', udpTargetSource: 'advertised', reason: 'SVC_UDP_HOST_UNRESOLVED' }));
    expect(JSON.stringify(diagnostics)).not.toContain(host);
    expect(JSON.stringify(diagnostics)).not.toContain(key.toString('hex'));
  });

  it('resamples recorded-style WAV to official 960-sample 48 kHz frames', () => {
    const wav = makeWav(200, 44100);
    expect(inspectVoiceWav(wav).sampleRate).toBe(44100);
    const pcm = pcm16Mono48kFromWav(wav);
    expect(pcm.length).toBeGreaterThanOrEqual(SVC_FRAME_SAMPLES);
    expect(pcm.length).toBeCloseTo(48000 * 0.2, -2);
  });

  itJar('official Concentus in SVC 2.6.22 decodes frames this client would upload', async () => {
    expect(existsSync(OFFICIAL_JAR)).toBe(true);
    const codec = createOfficialOpusCodec({ jar: OFFICIAL_JAR, javaPath: JAVA });
    clean.push(() => codec.close?.());
    const wav = makeWav(240);
    const pcm = pcm16Mono48kFromWav(wav);
    const frame = pcm.subarray(0, SVC_FRAME_SAMPLES);
    const opus = await codec.encode(frame);
    expect(opus.length).toBeGreaterThan(0);
    expect(opus.length).toBeLessThanOrEqual(4096);
    const decoded = await codec.decode(opus);
    expect(decoded.length).toBe(SVC_FRAME_SAMPLES);
    // Energy survives official encode/decode; this is codec compatibility, not hearing.
    const energy = Array.from(decoded).reduce((s, v) => s + v * v, 0) / decoded.length;
    expect(energy).toBeGreaterThan(1000);
  }, 20000);

  itJar('completes request_secret, UDP auth, sends WAV as Opus, and a peer can decrypt+decode; sent is not heard', async () => {
    const { sock, port } = await listenUdp();
    clean.push(() => sock.close());
    const key = randomBytes(16), uuid = randomBytes(16);
    let authed = 0, checks = 0, received: Buffer[] = [], datagrams = 0, decryptErrors = 0;
    let peer: { port: number; address: string } | null = null;
    sock.on('message', (packet, rinfo) => {
      datagrams++;
      try {
        if (packet[0] !== 255 || packet.length < 18) return;
        const [len, at] = readv(packet, 17);
        const enc = packet.subarray(at, at + len);
        const dec = createDecipheriv('aes-128-gcm', key, enc.subarray(0, 12));
        dec.setAuthTag(enc.subarray(-16));
        const data = Buffer.concat([dec.update(enc.subarray(12, -16)), dec.final()]);
        if (data[0] === 9) checks++;
        if (data[0] === 5) {
          authed++;
          peer = { port: rinfo.port, address: rinfo.address };
          const iv = randomBytes(12), cipher = createCipheriv('aes-128-gcm', key, iv);
          const encrypted = Buffer.concat([iv, cipher.update(Buffer.from([6])), cipher.final(), cipher.getAuthTag()]);
          sock.send(serverDatagram(encrypted), rinfo.port, rinfo.address);
        } else if (data[0] === 1) {
          const [size, start] = readv(data, 1);
          if (size > 0) received.push(Buffer.from(data.subarray(start, start + size)));
        }
      } catch { decryptErrors++; }
    });

    const { bot, client, writes } = fakeBot();
    const codec = createOfficialOpusCodec({ jar: OFFICIAL_JAR, javaPath: JAVA });
    clean.push(() => codec.close?.());
    const voice = attachSimpleVoiceChat(bot, { opus: codec, bindHost: '127.0.0.1', timeoutMs: 8000 });
    clean.push(() => voice.close());
    await expect.poll(() => writes.some((w) => w.channel === 'voicechat:request_secret'), { timeout: 2500 }).toBe(true);
    expect(writes.some((w) => w.channel === 'voicechat:request_secret' && w.data.readInt32BE(0) === 20)).toBe(true);
    expect(writes.some((w) => w.channel === 'minecraft:register' && w.data.includes('voicechat:secret'))).toBe(true);
    client.emit('custom_payload', { channel: 'voicechat:secret', data: secretPacket({ port, key, uuid, host: `127.0.0.1:${port}` }) });
    await voice.ready();
    expect(voice.state().connected).toBe(true);
    expect(voice.state().recipientHeard).toBe('unknown');
    const result = await voice.upload(makeWav(200));
    expect(result).toMatchObject({ transport: 'simple-voice-chat', state: 'sent', recipientHeard: 'unknown' });
    expect(result.frames).toBeGreaterThan(0);
    expect(result.timing).toMatchObject({firstFrameAt:expect.any(String),frameSpanMs:expect.any(Number),maxFrameGapMs:expect.any(Number)});
    expect(authed, JSON.stringify({authed, datagrams, decryptErrors, udpPort: voice.state().udpPort, serverPort: port})).toBeGreaterThan(0);
    expect(received.length).toBeGreaterThan(0);
    const decoded = await codec.decode(received[0]);
    expect(decoded.length).toBe(SVC_FRAME_SAMPLES);
    const energy = Array.from(decoded).reduce((s, v) => s + v * v, 0) / decoded.length;
    expect(energy).toBeGreaterThan(1000);
    // Withhold source EOF until the independent UDP recipient has decoded the first frame.
    let stream!:ReadableStreamDefaultController<Int16Array>;
    let cancelled=false;
    const source=new ReadableStream<Int16Array>({start(controller){stream=controller;},cancel(){cancelled=true;}});
    const abort=new AbortController();
    const baseline=received.length;
    const streaming=voice.uploadFrames(source,{signal:abort.signal});
    stream.enqueue(pcm16Mono48kFromWav(makeWav(200)).slice(0,SVC_FRAME_SAMPLES));
    const deadline=Date.now()+3000;
    while(received.length===baseline && Date.now()<deadline) await new Promise(resolve=>setTimeout(resolve,10));
    expect(received.length).toBe(baseline+1);
    expect((await codec.decode(received[baseline])).length).toBe(SVC_FRAME_SAMPLES);
    await expect(voice.upload(makeWav(100))).rejects.toThrow('SVC_UPLOAD_ALREADY_PENDING');
    abort.abort();
    expect(await streaming).toMatchObject({state:'cancelled',frames:1,recipientHeard:'unknown'});
    expect(cancelled).toBe(true);
    expect(await voice.upload(makeWav(100))).toMatchObject({state:'sent'});
    // The client must decode the server's ack (official no-UUID layout) and answer with ConnectionCheck.
    expect(checks, 'client decoded AuthenticateAck and sent ConnectionCheck').toBeGreaterThan(0);
    expect(voice.state().udpAuthenticated).toBe(true);
    expect(JSON.stringify(writes)).not.toMatch(key.toString('hex'));
  }, 25000);

  itJar('decodes server sound packets in the official writeServer layout (player, group, location)', async () => {
    const { sock, port } = await listenUdp();
    clean.push(() => sock.close());
    const key = randomBytes(16), uuid = randomBytes(16);
    const heard: { kind: string; bytes: number; heard: string }[] = [];
    const codec = createOfficialOpusCodec({ jar: OFFICIAL_JAR, javaPath: JAVA });
    clean.push(() => codec.close?.());
    const frame = Buffer.from(await codec.encode(pcm16Mono48kFromWav(makeWav(200)).subarray(0, SVC_FRAME_SAMPLES)));
    sock.on('message', (packet, rinfo) => {
      try {
        const [len, at] = readv(packet, 17);
        const enc = packet.subarray(at, at + len);
        const dec = createDecipheriv('aes-128-gcm', key, enc.subarray(0, 12));
        dec.setAuthTag(enc.subarray(-16));
        const data = Buffer.concat([dec.update(enc.subarray(12, -16)), dec.final()]);
        if (data[0] !== 5) return;
        const send = (plain: Buffer) => sock.send(serverDatagram(encryptFor(key, plain)), rinfo.port, rinfo.address);
        send(Buffer.from([6]));
        const ids = Buffer.concat([randomBytes(16), randomBytes(16)]);
        const tail = Buffer.concat([vint(frame.length), frame, Buffer.alloc(8)]);
        const dist = Buffer.alloc(4); dist.writeFloatBE(48);
        send(Buffer.concat([Buffer.from([2]), ids, tail, dist, Buffer.from([0])]));
        send(Buffer.concat([Buffer.from([3]), ids, tail, Buffer.from([0])]));
        send(Buffer.concat([Buffer.from([4]), ids, Buffer.alloc(24), tail, dist, Buffer.from([0])]));
      } catch {}
    });
    const { bot, client } = fakeBot();
    const voice = attachSimpleVoiceChat(bot, {
      opus: codec, bindHost: '127.0.0.1', timeoutMs: 8000,
      onAudio: (row) => heard.push({ kind: row.kind, bytes: row.bytes, heard: row.heard }),
    });
    clean.push(() => voice.close());
    await new Promise((r) => setTimeout(r, 50));
    client.emit('custom_payload', { channel: 'voicechat:secret', data: secretPacket({port,key,uuid,host:`127.0.0.1:${port}`}) });
    await voice.ready();
    const end = Date.now() + 5000;
    while (heard.length < 3 && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
    expect(voice.state().udpAuthenticated).toBe(true);
    expect(heard.map((h) => h.kind).sort()).toEqual(['group', 'nearby', 'positional']);
    expect(heard.every((h) => h.bytes === frame.length && h.heard === 'unknown')).toBe(true);
  }, 25000);

  itJar('times out the handshake, cancels an in-flight upload, and cleans up sockets on close and disconnect', async () => {
    const { bot, client } = fakeBot();
    const codec = createOfficialOpusCodec({ jar: OFFICIAL_JAR, javaPath: JAVA });
    clean.push(() => codec.close?.());
    const voice = attachSimpleVoiceChat(bot, { opus: codec, bindHost: '127.0.0.1', timeoutMs: 80 });
    await expect(voice.ready()).rejects.toThrow(/SVC_HANDSHAKE_TIMEOUT/);
    voice.close();

    const again = attachSimpleVoiceChat(bot, { opus: codec, bindHost: '127.0.0.1', timeoutMs: 8000 });
    clean.push(() => again.close());
    const { sock, port } = await listenUdp();
    clean.push(() => sock.close());
    const key = randomBytes(16), uuid = randomBytes(16);
    sock.on('message', (packet, rinfo) => {
      try {
        if (packet[0] !== 255 || packet.length < 18) return;
        const [len, at] = readv(packet, 17);
        const enc = packet.subarray(at, at + len);
        const dec = createDecipheriv('aes-128-gcm', key, enc.subarray(0, 12));
        dec.setAuthTag(enc.subarray(-16));
        const data = Buffer.concat([dec.update(enc.subarray(12, -16)), dec.final()]);
        if (data[0] === 5) {
          const iv = randomBytes(12), cipher = createCipheriv('aes-128-gcm', key, iv);
          const encrypted = Buffer.concat([iv, cipher.update(Buffer.from([6])), cipher.final(), cipher.getAuthTag()]);
          sock.send(serverDatagram(encrypted), rinfo.port, rinfo.address);
        }
      } catch {}
    });
    await new Promise((r) => setTimeout(r, 50));
    client.emit('custom_payload', { channel: 'voicechat:secret', data: secretPacket({ port, key, uuid, host: `127.0.0.1:${port}` }) });
    await again.ready();
    const abort = new AbortController();
    const pending = again.upload(makeWav(800), { signal: abort.signal });
    abort.abort();
    const cancelled = await pending;
    expect(cancelled.state).toBe('cancelled');
    expect(cancelled.recipientHeard).toBe('unknown');
    const bot2 = fakeBot();
    const third = attachSimpleVoiceChat(bot2.bot, { opus: codec, bindHost: '127.0.0.1', timeoutMs: 200 });
    bot2.bot.emit('end');
    await expect(third.ready()).rejects.toThrow(/SVC_CONNECTION_ENDED|SVC_HANDSHAKE_TIMEOUT/);
  }, 25000);

  it('resolves a DNS voiceHost before UDP auth, accepts replies from the resolved address, and rejects fake-IP answers', async () => {
    const { sock, port } = await listenUdp();
    clean.push(() => sock.close());
    const key = randomBytes(16), uuid = randomBytes(16);
    sock.on('message', (packet, rinfo) => {
      try {
        const [len, at] = readv(packet, 17);
        const enc = packet.subarray(at, at + len);
        const dec = createDecipheriv('aes-128-gcm', key, enc.subarray(0, 12));
        dec.setAuthTag(enc.subarray(-16));
        const data = Buffer.concat([dec.update(enc.subarray(12, -16)), dec.final()]);
        if (data[0] === 5) sock.send(serverDatagram(encryptFor(key, Buffer.from([6]))), rinfo.port, rinfo.address);
      } catch {}
    });
    const codec = { encode: () => Buffer.from([248, 255, 254]) };
    const asked: string[] = [];
    const { bot, client } = fakeBot();
    const voice = attachSimpleVoiceChat(bot, {
      opus: codec, bindHost: '127.0.0.1', timeoutMs: 4000,
      resolveUdpHost: async (host) => { asked.push(host); return '127.0.0.1'; },
    });
    clean.push(() => voice.close());
    await new Promise((r) => setTimeout(r, 50));
    client.emit('custom_payload', { channel: 'voicechat:secret', data: secretPacket({ port, key, uuid, host: `voice.example.test:${port}` }) });
    await voice.ready();
    const end = Date.now() + 3000;
    while (!voice.state().udpAuthenticated && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
    expect(asked).toEqual(['voice.example.test']);
    expect(voice.state()).toMatchObject({ connected: true, udpAuthenticated: true, voiceHost: `voice.example.test:${port}` });

    const fake = fakeBot();
    const bad = attachSimpleVoiceChat(fake.bot, { opus: codec, bindHost: '127.0.0.1', timeoutMs: 2000, resolveUdpHost: async () => '198.18.0.1' });
    clean.push(() => bad.close());
    await new Promise((r) => setTimeout(r, 50));
    fake.client.emit('custom_payload', { channel: 'voicechat:secret', data: secretPacket({ port, key, uuid, host: `voice.example.test:${port}` }) });
    await expect(bad.ready()).rejects.toThrow(/SVC_UDP_HOST_UNRESOLVED/);
    expect(bad.state().connected).toBe(false);
  }, 15000);

  it('retries Authenticate like the official AuthThread when the first datagram is lost, then validates', async () => {
    const { sock, port } = await listenUdp();
    clean.push(() => sock.close());
    const key = randomBytes(16), uuid = randomBytes(16);
    let authSeen = 0, checkSeen = 0;
    sock.on('message', (packet, rinfo) => {
      try {
        const [len, at] = readv(packet, 17);
        const enc = packet.subarray(at, at + len);
        const dec = createDecipheriv('aes-128-gcm', key, enc.subarray(0, 12));
        dec.setAuthTag(enc.subarray(-16));
        const data = Buffer.concat([dec.update(enc.subarray(12, -16)), dec.final()]);
        if (data[0] === 5 && ++authSeen >= 2) sock.send(serverDatagram(encryptFor(key, Buffer.from([6]))), rinfo.port, rinfo.address);
        if (data[0] === 9 && ++checkSeen >= 1) sock.send(serverDatagram(encryptFor(key, Buffer.from([10]))), rinfo.port, rinfo.address);
      } catch {}
    });
    const states: string[] = [];
    const { bot, client } = fakeBot();
    const voice = attachSimpleVoiceChat(bot, { opus: { encode: () => Buffer.from([248, 255, 254]) }, serverHost:'127.0.0.1', udpPort:port, bindHost:'127.0.0.1', timeoutMs: 6000,
      onState: (row) => states.push(String(row.state)) });
    clean.push(() => voice.close());
    await new Promise((r) => setTimeout(r, 50));
    client.emit('custom_payload', { channel: 'voicechat:secret', data: secretPacket({port:24454,key,uuid,host:''}) });
    await voice.ready();
    const end = Date.now() + 5000;
    while (!voice.state().udpValidated && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
    expect(authSeen).toBeGreaterThanOrEqual(2);
    expect(voice.state()).toMatchObject({ udpAuthenticated: true, udpValidated: true, recipientHeard: 'unknown' });
    expect(states).toEqual(expect.arrayContaining(['secret-received', 'udp-auth-sent', 'udp-authenticated', 'udp-validated']));
  }, 15000);

  it('tracks only queried listeners, replaces a complete listing, and ignores partial updates', () => {
    const {bot,client}=fakeBot();
    const voice=attachSimpleVoiceChat(bot,{opus:{encode:()=>Buffer.from([1])},bindHost:'127.0.0.1'});
    clean.push(()=>voice.close());
    const id='12345678-1234-1234-1234-123456789abc', bytes=Buffer.from(id.replaceAll('-',''),'hex');
    const name=Buffer.from('来访者');
    const entry=Buffer.concat([Buffer.from([1,0]),bytes,vint(name.length),name,Buffer.from([1]),bytes]);
    const deliver=(channel:string,data:Buffer)=>client.emit('custom_payload',{channel:'voicechat:'+channel,data});
    deliver('states',Buffer.concat([Buffer.from([0,0,0,1]),entry]));
    expect(voice.state()).not.toHaveProperty('listener');
    expect(voice.state(id).listener).toMatchObject({uuid:id,disabled:true,disconnected:false,groupId:id});
    const update=Buffer.concat([Buffer.from([0,1]),entry.subarray(2,-17),Buffer.from([0])]);
    deliver('state',update);
    deliver('states',Buffer.concat([Buffer.from([0,0,0,2]),entry]));
    expect(voice.state(id).listener).toMatchObject({disabled:false,disconnected:true,groupId:null});
    deliver('states',Buffer.alloc(4)); expect(voice.state(id).listener).toBeNull();
    deliver('state',entry); deliver('remove_state',bytes); expect(voice.state(id).listener).toBeNull();
    deliver('state',entry); voice.close(); expect(voice.state(id).listener).toBeNull();
  });

  it('proves the public microphone from authenticated self state without exposing another listener', () => {
    const { bot, client } = fakeBot();
    const voice = attachSimpleVoiceChat(bot, {
      opus: { encode: () => Buffer.from([1]) },
      bindHost: '127.0.0.1',
      resolveUdpHost: async () => { throw Error('SVC_UDP_HOST_UNRESOLVED'); },
    });
    clean.push(() => voice.close());
    const self = randomBytes(16), peer = randomBytes(16), group = randomBytes(16);
    const secret = secretPacket({ port: 24454, key: randomBytes(16), uuid: self, host: 'voice.example.test' });
    const deliver = (channel: string, data: Buffer) => client.emit('custom_payload', { channel: 'voicechat:' + channel, data });
    const state = (player: Buffer, groupId?: Buffer) =>
      Buffer.concat([Buffer.from([0, 0]), player, Buffer.from([1, 97, groupId ? 1 : 0]), ...(groupId ? [groupId] : [])]);
    deliver('secret', secret);
    deliver('state', state(peer));
    expect(voice.state()).toMatchObject({ publicProximity: false });
    deliver('state', state(self, group));
    expect(voice.state()).toMatchObject({ publicProximity: false });
    deliver('state', state(self));
    expect(voice.state()).toMatchObject({ publicProximity: true });
    deliver('remove_state', self);
    expect(voice.state()).toMatchObject({ publicProximity: false });
    secret[53] = 0;
    deliver('secret', secret);
    expect(voice.state()).toMatchObject({ publicProximity: true });
  });

  it('reads one listener through the connection panel and tool without attaching or emitting an action', async () => {
    const id='12345678-1234-1234-1234-123456789abc';
    const lane=new SimpleVoiceChatLane({config:()=>({enabled:false,officialJar:'',javaPath:'',compatibilityVersion:20}),blob:()=>null});
    const world=Object.assign(Object.create(MinecraftWorld.prototype),{simpleVoiceChat:lane});
    const snapshot=await world.invokePanel('connection','svc.listener',[id]);
    expect(snapshot).toEqual((await lane.call({action:'status',listenerUuid:id})).data);
    expect(snapshot).toMatchObject({listenerUuid:id,listener:null,ownPlayer:null,udpValidated:false});
    await expect(world.invokePanel('connection','svc.listener',[])).rejects.toThrow('SVC_LISTENER_UUID_REQUIRED');
  });

  it('keeps regular Opus arrival slots across variable encode cost, then rebases after a stall without a catch-up burst', async () => {
    let now=0;
    const clock=new SvcFrameClock(()=>now,async (delay:number)=>{ now+=delay; });
    const arrival:number[]=[];
    // Slow encoder, late event loop, resumed frames, then the terminal empty packet.
    for(const delay of [3,8,11,4,75,4,10,0]) {
      now+=delay; await clock.waitForSlot(); arrival.push(now);
    }
    expect(arrival).toEqual([3,23,43,63,138,158,178,198]);
  });

  it('announces availability after UDP validation, invalidates it on rekey and reports asynchronous mic write errors', async () => {
    const {sock,port}=await listenUdp(), {bot,client,writes}=fakeBot();
    clean.push(()=>sock.close());
    const uuid=randomBytes(16), key=randomBytes(16);
    sock.on('message',(pkt,peer)=>{
      try {
        const [len,at]=readv(pkt,17), enc=pkt.subarray(at,at+len);
        const dec=createDecipheriv('aes-128-gcm',key,enc.subarray(0,12));
        dec.setAuthTag(enc.subarray(-16));
        const plain=Buffer.concat([dec.update(enc.subarray(12,-16)),dec.final()]);
        if (plain[0]===5 || plain[0]===9) sock.send(serverDatagram(encryptFor(key,Buffer.from([plain[0]===5?6:10]))),peer.port,peer.address);
      } catch { /* The original voice service cannot authenticate the new secret. */ }
    });
    let endpoint: Record<string, unknown> | undefined;
    let transport: Worker | undefined;
    let brokenPort = false;
    const realPost = Worker.prototype.postMessage;
    const post = vi.spyOn(Worker.prototype, 'postMessage').mockImplementation(function (this: Worker, message, transferList) {
      if (message.type === 'configure') { endpoint = message; transport = this; }
      if (brokenPort && message.type === 'start' && endpoint) realPost.call(this, { ...endpoint, port: 0 });
      realPost.call(this, message, transferList);
    });
    clean.push(() => post.mockRestore());
    const voice=attachSimpleVoiceChat(bot,{opus:{encode:()=>Buffer.from([1])},bindHost:'127.0.0.1',timeoutMs:2500});
    clean.push(()=>voice.close());
    const secret=(k:Buffer)=>client.emit('custom_payload',{channel:'voicechat:secret',data:secretPacket({port,key:k,uuid,host:'127.0.0.1'})});
    await vi.waitFor(()=>expect(writes.some(w=>w.channel==='voicechat:request_secret')).toBe(true));
    expect(writes.some(w=>w.channel==='voicechat:update_state')).toBe(false);
    secret(key);
    await vi.waitFor(()=>expect(voice.state().udpValidated).toBe(true));
    expect(writes.filter(w=>w.channel==='voicechat:update_state').map(w=>[...w.data])).toEqual([[0]]);
    try {
      expect(endpoint).toBeDefined();
      brokenPort = true;
      await expect(voice.upload(makeWav(120))).rejects.toThrow('SVC_UDP_WRITE_FAILED');
    } finally {
      if (transport && endpoint) realPost.call(transport, endpoint);
      post.mockRestore();
    }
    let audio!:ReadableStreamDefaultController<Int16Array>;
    const stream=new ReadableStream<Int16Array>({start(c){audio=c;}});
    const active=voice.uploadFrames(stream);
    audio.enqueue(new Int16Array(960));
    await new Promise(resolve=>setTimeout(resolve,45));
    secret(randomBytes(16));
    expect(voice.state()).toMatchObject({udpAuthenticated:false,udpValidated:false});
    await expect(active).resolves.toMatchObject({state:'cancelled',recipientHeard:'unknown'});
    expect(writes.filter(w=>w.channel==='voicechat:update_state')).toHaveLength(1);
  });

  it('is a different API from the mcagent:voice proximity bridge', async () => {
    const { attachProximityVoice } = await import('../src/proximity-voice.ts');
    expect(attachSimpleVoiceChat).not.toBe(attachProximityVoice);
    const { bot } = fakeBot();
    expect(() => attachSimpleVoiceChat(bot, { opus: undefined as never })).toThrow(/SVC_OPUS_CODEC_REQUIRED/);
  });
});

  it('exposes mc_svc as a distinct Agent tool from mc_voice', () => {
    expect(SIMPLE_VOICE_CHAT_TOOL.name).toBe('mc_svc');
    expect(PROXIMITY_VOICE_TOOL.name).toBe('mc_voice');
    expect(SIMPLE_VOICE_CHAT_TOOL.name).not.toBe(PROXIMITY_VOICE_TOOL.name);
    expect(SIMPLE_VOICE_CHAT_TOOL.description).toMatch(/not mc_voice/i);
  });

describe('confirmed public speech to native SVC',()=>{
  const chat:ChatDeliveryReceipt={protocol:'agent-mc/chat-delivery/v1',id:'send-1',text:'一起走吧',channel:'public',
    status:'sent',sentAt:new Date().toISOString(),recipientRead:'unknown',boundary:'client-transport'};
  it('shares one render ID, serializes sends, and excludes whispers and existing speech captions',async()=>{
    const {vi}=await import('vitest');
    const ids:string[]=[],sent:string[]=[];
    const wav=makeWav();
    vi.stubGlobal('fetch',async(_url:URL,options:RequestInit)=>{
      const {requestId,text}=JSON.parse(String(options.body)); expect(text).toBe(chat.text);ids.push(requestId);
      return new Response(new Uint8Array(wav),{headers:{'x-voice-artifact-id':requestId}});
    });
    try {
      const lane=new SvcPublicSpeech(), connection={current:()=>true,send:async(bytes:Buffer,id:string)=>{
        expect(bytes.equals(wav)).toBe(true);sent.push(id);return {state:'sent',frames:10,timing:{firstFrameAt:chat.sentAt,frameSpanMs:180,maxFrameGapMs:23}};
      }};
      const url='http://localhost';
      const first=lane.enqueue(chat,url,connection);
      expect(lane.enqueue(chat,url,connection)).toBe(first);
      for(const change of [{channel:'private' as const},{text:'/login secret'},{voiceRequestId:'caption'}])
        expect(lane.enqueue({...chat,...change},url,connection)).toBeUndefined();
      const second=lane.enqueue({...chat,id:'send-2'},url,connection);
      await vi.waitFor(()=>expect(sent).toEqual([first,second]));
      expect(ids).toEqual(sent);expect(lane.status()[1]).toMatchObject({state:'sent',frames:10,recipientHeard:'unknown',timing:{frameSpanMs:180,maxFrameGapMs:23}});
      expect(lane.receipt(first!)).toMatchObject({chatId:chat.id, requestId:first, state:'sent', recipientHeard:'unknown'});
      expect(lane.receipt('another-id')).toBeNull();
    } finally {vi.unstubAllGlobals();}
  });
  it('cancels queued audio on disconnect without replay into the next connection',async()=>{
    const {vi}=await import('vitest');
    const lane=new SvcPublicSpeech(),send=vi.fn();
    lane.enqueue(chat,'http://localhost',{current:()=>true,send});
    lane.disconnect();
    await vi.waitFor(()=>expect(lane.status()[0]?.state).toBe('cancelled'));
    expect(send).not.toHaveBeenCalled();
  });

  it('exposes the admitted public speech receipt only for the same current native route and recent exact line', async () => {
    const lane = new SvcPublicSpeech();
    const url = 'http://localhost';
    let current = true;
    let publicAudience = true;
    const send = vi.fn(async () => ({ state: 'sent', frames: 10 }));
    const connection = { current: () => current, canReuseForPublicVoice: () => publicAudience, send };
    const wav = makeWav();
    vi.stubGlobal('fetch', async (_url: URL, options: RequestInit) => {
      const { requestId } = JSON.parse(String(options.body));
      return new Response(new Uint8Array(wav), { headers: { 'x-voice-artifact-id': requestId } });
    });
    try {
      const original = lane.enqueue(chat, url, connection);
      expect(lane.recentChatSpeech(chat.text, url)).toMatchObject({ chatId: chat.id, requestId: original, state: 'queued' });
      expect(lane.recentChatSpeech(chat.text + '!', url)).toBeUndefined();
      expect(lane.recentChatSpeech(chat.text, 'http://localhost:2')).toBeUndefined();
      expect(lane.recentChatSpeech(chat.text, url, Date.now() + 5000)).toBeUndefined();
      current = false;
      expect(lane.recentChatSpeech(chat.text, url)).toBeUndefined();
      current = true;
      publicAudience = false;
      expect(lane.recentChatSpeech(chat.text, url)).toBeUndefined();
      publicAudience = true;
      await vi.waitFor(() => expect(lane.recentChatSpeech(chat.text, url)).toMatchObject({ requestId: original, state: 'sent' }));
      lane.disconnect();
      expect(lane.recentChatSpeech(chat.text, url)).toBeUndefined();
      expect(lane.receipt(original!)).toMatchObject({ state: 'sent' });
      current = false;
      lane.enqueue({ ...chat, id: 'offline' }, url, connection);
      expect(lane.recentChatSpeech(chat.text, url)).toBeUndefined();
      current = true;
      vi.stubGlobal('fetch', async () => new Response(null, { status: 503 }));
      const failed = lane.enqueue({ ...chat, id: 'failed' }, url, connection);
      await vi.waitFor(() => expect(lane.receipt(failed!)).toMatchObject({ state: 'failed' }));
      expect(lane.recentChatSpeech(chat.text, url)).toBeUndefined();
      const unverified = lane.enqueue({ ...chat, id: 'unverified-audience' }, url, { current: () => true, send });
      expect(lane.recentChatSpeech(chat.text, url)).toBeUndefined();
      await vi.waitFor(() => expect(lane.receipt(unverified!)).toMatchObject({ state: 'failed' }));
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      lane.disconnect();
      vi.unstubAllGlobals();
    }
  });
});

it('sends a long performance once, yields the microphone and resumes on the exact next frame',async()=>{
  const id='12345678-0000-4000-8000-123456789abc', opusMs=20, source=makeWav(31000,24000);
  // Give each frame a distinct sample to detect replay, loss, or skipping the interrupted frame.
  for(let i=0;i<(source.length-44)/2;i++)source.writeInt16LE(Math.floor(i/(24*opusMs)),44+i*2);
  expect(()=>inspectVoiceWav(source)).toThrow();
  const states:string[]=[],samples:number[]=[];
  const finished=Promise.withResolvers<void>();
  const performance=new SvcPerformance(row=>{states.push(row.state);if(['sent','cancelled','failed'].includes(row.state))finished.resolve();},async()=>source);
  let tail=Promise.resolve();
  function microphone<T>(run:()=>Promise<T>){const pending=tail.then(run);tail=pending.then(()=>{},()=>{});return pending;}
  const connection:Parameters<SvcPerformance['start']>[3]={
    current:()=>true,microphone,
    send:async(stream,opts)=>{
      const reader=stream.getReader();let frames=0;
      while(!opts?.signal?.aborted){
        const next=await reader.read();if(next.done)break;
        samples.push(next.value[0]);frames++;
        if(samples.length===3){performance.yieldToSpeech();void microphone(async()=>{states.push('speech');});}
      }
      await reader.cancel();
      return {state:opts?.signal?.aborted?'cancelled':'sent',frames,requestId:id,recipientHeard:'unknown',transport:'simple-voice-chat'};
    }
  };
  expect(SIMPLE_VOICE_CHAT_TOOL.bodyControl).toBe('independent');
  expect(performance.start('http://localhost','original',id,connection).state).toBe('queued');
  expect(performance.start('http://localhost','original',id,connection).requestId).toBe(id);
  expect(()=>performance.start('http://localhost','another',id,connection)).toThrow('CONFLICT');
  await finished.promise;
  expect(samples).toEqual(Array.from({length:1550},(_,i)=>i));
  expect(states.filter(s=>s==='sending')).toHaveLength(2);
  expect(states.indexOf('speech')).toBeLessThan(states.lastIndexOf('sending'));
  expect(performance.status(id)).toMatchObject({frames:1550,totalFrames:1550,state:'sent',recipientHeard:'unknown'});
  expect(performance.cancel(id)).toBe(false);
  expect(()=>songEndpoint('https://example.org','original')).toThrow();
});
it('cancels an outstanding fetch on connection loss and never sends on reconnect',async()=>{
  const finished=Promise.withResolvers<void>(),id='12345678-0000-4000-8000-123456789abc';
  const service=new SvcPerformance(row=>{if(row.state==='cancelled')finished.resolve();},async(_url,signal)=>
    new Promise<Buffer>((_resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true})));
  service.start('http://127.0.0.1','original',id,{current:()=>true,send:async()=>{throw Error('unexpected send');},microphone:run=>run()});
  expect(service.cancel(id,'connection-closed')).toBe(true);
  await finished.promise;
  expect(service.status(id)).toMatchObject({state:'cancelled',frames:0,reason:'connection-closed'});
});

describe('SVC UDP peer routing over connected game socket', () => {
  it('prefers pinned connected game TCP socket peer over configured serverHost when voicechat:secret omits host', async () => {
    const { bot, client, writes } = fakeBot();
    (client as { socket?: { remoteAddress?: string } }).socket = { remoteAddress: '223.112.227.130' };
    const asked: string[] = [];
    const states: Array<Record<string, unknown>> = [];
    const voice = attachSimpleVoiceChat(bot, {
      opus: { encode: () => Buffer.from([1]) },
      serverHost: 'play.simpfun.cn',
      pinnedAddresses: ['223.112.227.130'],
      bindHost: '127.0.0.1',
      timeoutMs: 2000,
      resolveUdpHost: async (host) => { asked.push(host); throw Error('SVC_UDP_HOST_UNRESOLVED'); },
      onState: (event) => states.push(event),
    });
    clean.push(() => voice.close());
    await expect.poll(() => writes.some((row) => row.channel === 'voicechat:request_secret')).toBe(true);
    client.emit('custom_payload', {
      channel: 'voicechat:secret',
      data: secretPacket({ port: 35527, key: randomBytes(16), uuid: randomBytes(16), host: '' }),
    });
    await expect.poll(() => asked.length).toBeGreaterThan(0);
    expect(asked[0]).toBe('223.112.227.130');
    expect(voice.state().udpTargetSource).toBe('pinned-socket-peer');
    expect(states).toContainEqual(expect.objectContaining({ udpTargetSource: 'pinned-socket-peer' }));
  });

  it('normalizes IPv4-mapped IPv6 socket peer as socket-peer when unpinned and preserves advertised voiceHost priority', async () => {
    const first = fakeBot();
    (first.client as { socket?: { remoteAddress?: string } }).socket = { remoteAddress: '::ffff:127.0.0.1' };
    const askedFirst: string[] = [];
    const v1 = attachSimpleVoiceChat(first.bot, {
      opus: { encode: () => Buffer.from([1]) },
      serverHost: 'play.simpfun.cn',
      bindHost: '127.0.0.1',
      timeoutMs: 2000,
      resolveUdpHost: async (host) => { askedFirst.push(host); throw Error('SVC_UDP_HOST_UNRESOLVED'); },
    });
    clean.push(() => v1.close());
    await expect.poll(() => first.writes.some((row) => row.channel === 'voicechat:request_secret')).toBe(true);
    first.client.emit('custom_payload', {
      channel: 'voicechat:secret',
      data: secretPacket({ port: 35527, key: randomBytes(16), uuid: randomBytes(16), host: '' }),
    });
    await expect.poll(() => askedFirst.length).toBeGreaterThan(0);
    expect(askedFirst[0]).toBe('127.0.0.1');
    expect(v1.state().udpTargetSource).toBe('socket-peer');

    const second = fakeBot();
    (second.client as { socket?: { remoteAddress?: string } }).socket = { remoteAddress: '223.112.227.130' };
    const askedSecond: string[] = [];
    const v2 = attachSimpleVoiceChat(second.bot, {
      opus: { encode: () => Buffer.from([1]) },
      serverHost: 'play.simpfun.cn',
      pinnedAddresses: ['223.112.227.130'],
      bindHost: '127.0.0.1',
      timeoutMs: 2000,
      resolveUdpHost: async (host) => { askedSecond.push(host); throw Error('SVC_UDP_HOST_UNRESOLVED'); },
    });
    clean.push(() => v2.close());
    await expect.poll(() => second.writes.some((row) => row.channel === 'voicechat:request_secret')).toBe(true);
    second.client.emit('custom_payload', {
      channel: 'voicechat:secret',
      data: secretPacket({ port: 35527, key: randomBytes(16), uuid: randomBytes(16), host: 'voice.example.net' }),
    });
    await expect.poll(() => askedSecond.length).toBeGreaterThan(0);
    expect(askedSecond[0]).toBe('voice.example.net');
    expect(v2.state().udpTargetSource).toBe('advertised');
  });

  it('rejects RFC 2544 fake-IP socket peers and falls back to configured serverHost', async () => {
    const { bot, client, writes } = fakeBot();
    (client as { socket?: { remoteAddress?: string } }).socket = { remoteAddress: '198.18.0.1' };
    const asked: string[] = [];
    const voice = attachSimpleVoiceChat(bot, {
      opus: { encode: () => Buffer.from([1]) },
      serverHost: 'play.simpfun.cn',
      pinnedAddresses: ['198.18.0.1'],
      bindHost: '127.0.0.1',
      timeoutMs: 2000,
      resolveUdpHost: async (host) => { asked.push(host); throw Error('SVC_UDP_HOST_UNRESOLVED'); },
    });
    clean.push(() => voice.close());
    await expect.poll(() => writes.some((row) => row.channel === 'voicechat:request_secret')).toBe(true);
    client.emit('custom_payload', {
      channel: 'voicechat:secret',
      data: secretPacket({ port: 35527, key: randomBytes(16), uuid: randomBytes(16), host: '' }),
    });
    await expect.poll(() => asked.length).toBeGreaterThan(0);
    expect(asked[0]).toBe('play.simpfun.cn');
    expect(voice.state().udpTargetSource).toBe('configured-server');
  });

  it('forwards pinnedAddresses through SimpleVoiceChatLane to tag connected peer as pinned-socket-peer', async () => {
    const { bot, client, writes } = fakeBot();
    (client as { socket?: { remoteAddress?: string } }).socket = { remoteAddress: '::ffff:223.112.227.130' };
    const asked: string[] = [];
    const diagnostics: Array<Record<string, unknown>> = [];
    const lane = new SimpleVoiceChatLane({
      config: () => ({ enabled: true, officialJar: '', javaPath: '', compatibilityVersion: 20, viewerAudio: false }),
      blob: () => null,
      opus: () => ({ encode: () => Buffer.from([1]) }),
      serverHost: () => 'play.simpfun.cn',
      pinnedAddresses: () => ['223.112.227.130'],
      resolveUdpHost: async (host) => { asked.push(host); throw Error('SVC_UDP_HOST_UNRESOLVED'); },
      connectionDiagnostic: (event) => diagnostics.push(event),
    });
    clean.push(() => lane.disconnect());
    lane.sync({ bot, stillCurrent: () => true });
    await expect.poll(() => writes.some((row) => row.channel === 'voicechat:request_secret'), { timeout: 4_000 }).toBe(true);
    client.emit('custom_payload', {
      channel: 'voicechat:secret',
      data: secretPacket({ port: 35527, key: randomBytes(16), uuid: randomBytes(16), host: '' }),
    });
    await expect.poll(() => asked.length).toBeGreaterThan(0);
    expect(asked[0]).toBe('223.112.227.130');
    expect(diagnostics).toContainEqual(expect.objectContaining({ udpTargetSource: 'pinned-socket-peer' }));
  });
});
