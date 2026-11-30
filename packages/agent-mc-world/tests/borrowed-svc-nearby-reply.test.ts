import { EventEmitter } from 'node:events';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installWorldIdentity } from '../core/world-scope.ts';
import { createBorrowedSimpleVoiceChat } from '../src/client/borrowed-svc.ts';

const transport = vi.hoisted(() => ({ state: vi.fn(), upload: vi.fn(), close: vi.fn() }));
vi.mock('../src/simple-voice-chat.ts', () => ({
  attachSimpleVoiceChat: () => transport,
  createOfficialOpusCodec: () => ({}),
}));

const speakerUuid = '12345678-0000-4000-8000-123456789abc';
const reply = { id: 'conversation:15', text: '一起走吧。', speakerUuid };
const authenticated = { udpAuthenticated: true, udpValidated: true, voiceChatDistance: 16 };

function fixture() {
  const client = Object.assign(new EventEmitter(), { state: 'play' });
  const entity = { id: 2, isValid: true, position: new Vec3(3, 64, 0) };
  const bot = Object.assign(new EventEmitter(), {
    _client: client,
    username: 'agent',
    entity: { id: 1, position: new Vec3(0, 64, 0) },
    entities: { 2: entity },
    players: { tester: { uuid: speakerUuid, username: 'tester', entity } },
    world: { raycast: vi.fn(() => null as unknown) },
  });
  let current: Bot | null = bot as unknown as Bot;
  const dispose = installWorldIdentity(current);
  client.emit('login', { worldState: { name: 'minecraft:overworld' } });
  const svc = createBorrowedSimpleVoiceChat({
    config: () => ({ enabled: true, officialJar: '', javaPath: '', compatibilityVersion: 20,
      publicChatArtifactUrl: 'http://127.0.0.1:9999' }),
    currentBot: () => current, blob: () => null,
  });
  return { svc, client, entity, bot, close: async () => { current = null; await svc.stop(); dispose(); } };
}

function wavResponse(init?: RequestInit) {
  const wav = Buffer.alloc(44 + 19_200);
  wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVE', 8);
  wav.write('fmt ', 12); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22); wav.writeUInt32LE(48000, 24); wav.writeUInt32LE(96000, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(19_200, 40);
  const { requestId, text } = JSON.parse(String(init?.body));
  expect(text).toBe(reply.text);
  return new Response(new Uint8Array(wav), { headers: { 'x-voice-artifact-id': requestId } });
}

beforeEach(() => {
  transport.state.mockReturnValue(authenticated);
  transport.upload.mockResolvedValue({ state: 'sent', frames: 10 });
});

afterEach(() => vi.resetAllMocks());

describe('borrowed native SVC nearby reply', () => {
  it('queues one voice artifact with its own receipt and preserves the read receipt boundary', async () => {
    const f = fixture();
    const synth = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => wavResponse(init));
    try {
      const requestId = f.svc.nearbyReply(reply);
      expect(requestId).toBeTruthy();
      expect(f.svc.nearbyReply(reply)).toBe(requestId);
      await vi.waitFor(() => expect(f.svc.status().publicSpeech[0]).toMatchObject({
        requestId, nearbyReplyId: reply.id, state: 'sent', recipientHeard: 'unknown', frames: 10,
      }));
      expect(f.svc.status().publicSpeech[0]).not.toHaveProperty('chatId');
      expect(synth).toHaveBeenCalledTimes(1);
      expect(transport.upload).toHaveBeenCalledTimes(1);
    } finally { await f.close(); synth.mockRestore(); }
  });

  it('returns no accepted request or receipt for a new reply when the voice queue is full', async () => {
    const f = fixture();
    const synth = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => wavResponse(init));
    try {
      const first = f.svc.nearbyReply(reply);
      expect(first).toBeTruthy();
      for (let i = 1; i < 8; i++) expect(f.svc.nearbyReply({ ...reply, id: 'queued-' + i })).toBeTruthy();
      expect(f.svc.nearbyReply({ ...reply, id: 'overflow' })).toBeUndefined();
      expect(f.svc.nearbyReply(reply)).toBe(first);
      expect(f.svc.status().publicSpeech).toHaveLength(8);
      expect(f.svc.status().publicSpeech.some(row => 'nearbyReplyId' in row && row.nearbyReplyId === 'overflow')).toBe(false);
      await vi.waitFor(() => expect(transport.upload).toHaveBeenCalledTimes(8));
      expect(synth).toHaveBeenCalledTimes(8);
    } finally { await f.close(); synth.mockRestore(); }
  });

  it('rejects missing, far, obscured and grouped players before synthesis', async () => {
    const f = fixture();
    const synth = vi.spyOn(globalThis, 'fetch');
    try {
      expect(f.svc.nearbyReply({ ...reply, speakerUuid: 'not-a-uuid' })).toBeUndefined();
      expect(f.svc.nearbyReply({ ...reply, speakerUuid: '21345678-0000-4000-8000-123456789abc' })).toBeUndefined();
      f.entity.position.x = 17;
      expect(f.svc.nearbyReply(reply)).toBeUndefined();
      f.entity.position.x = 3;
      f.bot.world.raycast.mockReturnValue({});
      expect(f.svc.nearbyReply(reply)).toBeUndefined();
      f.bot.world.raycast.mockReturnValue(null);
      transport.state.mockReturnValue({ ...authenticated, ownPlayer: { groupId: 'group' } });
      expect(f.svc.nearbyReply(reply)).toBeUndefined();
      transport.state.mockReturnValue({ ...authenticated, udpValidated: false });
      expect(f.svc.nearbyReply(reply)).toBeUndefined();
      expect(synth).not.toHaveBeenCalled();
    } finally { await f.close(); synth.mockRestore(); }
  });

  it.each(['walks out of range', 'changes world'])('discards an audio artifact when the listener %s during synthesis', async (change) => {
    const f = fixture();
    const started = Promise.withResolvers<void>(), ready = Promise.withResolvers<void>();
    const synth = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      started.resolve();
      await ready.promise;
      return wavResponse(init);
    });
    try {
      const requestId = f.svc.nearbyReply(reply);
      expect(requestId).toBeTruthy();
      await started.promise;
      if (change === 'changes world') f.client.emit('respawn', { worldState: { name: 'other:overworld' } });
      else f.entity.position.x = 17;
      ready.resolve();
      await vi.waitFor(() => expect(f.svc.status().publicSpeech[0]).toMatchObject({ requestId, state: 'failed' }));
      expect(transport.upload).not.toHaveBeenCalled();
    } finally { await f.close(); synth.mockRestore(); }
  });
});
