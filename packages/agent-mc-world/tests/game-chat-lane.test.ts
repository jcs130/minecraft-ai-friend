import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  GameChatLane, gameChatAddress, parseGameChatDraft, trustedGameChatSender, type GameChatMessage,
} from '../core/game-chat-lane.ts';

const val = (id: string, override: Partial<GameChatMessage> = {}): GameChatMessage => ({
  id, scope: 'overworld-1', channel: 'public', speaker: 'Alice', speakerUuid: 'alice-id',
  text: '可米你好', observedAt: Date.now(), opensConversation: true, ...override,
});

function setup() {
  const state = { scope: 'overworld-1' };
  const reply = vi.fn(async () => '{"kind":"reply","text":"你好！"}');
  const send = vi.fn<ConstructorParameters<typeof GameChatLane>[0]['send']>(() => true);
  const settled = vi.fn<ConstructorParameters<typeof GameChatLane>[0]['settled']>();
  const lane = new GameChatLane({ reply, send, settled, current: scope => scope === state.scope });
  return { lane, state, reply, send, settled };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it('treats direct aliases, explicit third-party address and incidental mentions differently', () => {
  const own = ['ag_cormy', '可米', 'CorMy', '小.猫'];
  const other = ['FiShy', '大肥鱼'];
  expect(gameChatAddress('可米去哪里呀', own, other)).toBe('self');
  expect(gameChatAddress('你好可米！', own, other)).toBe('self');
  expect(gameChatAddress('@AG_CORMY　晚上好', own, other)).toBe('self');
  expect(gameChatAddress('小.猫：看我', own, other)).toBe('self');
  expect(gameChatAddress('小猫看我', own, other)).toBe('none');
  expect(gameChatAddress('@Fishy 可米也是猫娘吗', own, other)).toBe('other');
  expect(gameChatAddress('大肥鱼你说话好人机', own, other)).toBe('other');
  expect(gameChatAddress('Fishy: 你好，可米', own, other)).toBe('other');
  expect(gameChatAddress('我就是大肥鱼，等会儿找可米', own, other)).toBe('none');
});

it('requires a native UUID matching the online player profile', () => {
  const uuid = '41e53157-df02-4c3b-afba-037a8e33fa39';
  expect(trustedGameChatSender(uuid.toUpperCase().replace(/-/g, ''), uuid)).toBe(uuid);
  expect(trustedGameChatSender(undefined, uuid)).toBeNull();
  expect(trustedGameChatSender('bad-profile', 'bad-profile')).toBeNull();
  expect(trustedGameChatSender(uuid, '3f55f218-dc30-4396-8cb2-ab86d6389154')).toBeNull();
});

it('gathers multiple different speakers in one public batch and claims a repeated input only once', async () => {
  const { lane, reply, send, settled } = setup();
  expect(lane.receive(val('ambience', { opensConversation: false }))).toBe(false);
  const alice = val('alice');
  expect(lane.receive(alice)).toBe(true);
  const bob = val('bob', { speaker: 'Bob', speakerUuid: 'bob-id', opensConversation: false, text: '我也在这儿' });
  expect(lane.receive(bob)).toBe(true);
  expect(lane.receive(bob)).toBe(true);
  await vi.advanceTimersByTimeAsync(699);
  expect(reply).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(reply).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledWith(expect.objectContaining({
    scope: 'overworld-1', channel: 'public', messages: [alice, bob],
  }), '你好！');
  expect(settled).toHaveBeenCalledOnce();
  expect(settled).toHaveBeenCalledWith(expect.anything(), 'sent', '你好！', undefined);
  expect(lane.receive(bob)).toBe(true);
  await vi.advanceTimersByTimeAsync(700);
  expect(send).toHaveBeenCalledOnce();
});

it('isolates two whisper recipients from public and nearby speech', async () => {
  const { lane, reply, send, settled } = setup();
  send.mockImplementation(batch => batch.channel === 'nearby' ? 'voice-request-native' : true);
  expect(lane.receive(val('1', { channel: 'private' }))).toBe(true);
  expect(lane.receive(val('2', { channel: 'private', speaker: 'Bob', speakerUuid: 'bob-id' }))).toBe(true);
  expect(lane.receive(val('3', { channel: 'nearby' }))).toBe(true);
  expect(lane.receive(val('4'))).toBe(true);
  await vi.advanceTimersByTimeAsync(700);
  expect(reply).toHaveBeenCalledTimes(4);
  expect(send.mock.calls.map(([batch]) => [batch.channel, batch.recipient?.name, batch.messages.length])).toEqual([
    ['private', 'Alice', 1], ['private', 'Bob', 1], ['nearby', undefined, 1], ['public', undefined, 1],
  ]);
  expect(settled).toHaveBeenCalledWith(expect.objectContaining({ channel: 'nearby' }), 'voice-queued', '你好！', 'voice-request-native');
});

it('hands explicit gameplay invitations over with their original channel and avoids a model call', async () => {
  const { lane, reply, send, settled } = setup();
  expect(lane.receive(val('party', { channel: 'private', text: '可米，和我一起去村庄吧' }))).toBe(true);
  await vi.advanceTimersByTimeAsync(700);
  expect(reply).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  expect(settled).toHaveBeenCalledOnce();
  expect(settled).toHaveBeenCalledWith(expect.objectContaining({
    recipient: { name: 'Alice', uuid: 'alice-id' },
  }), 'handoff', undefined, undefined);
});

it('preserves the original input for a safe fallback after rejected model or failed transport', async () => {
  const { lane, reply, send, settled } = setup();
  reply.mockRejectedValueOnce(new Error('synthetic gateway error'));
  expect(lane.receive(val('one'))).toBe(true);
  await vi.advanceTimersByTimeAsync(700);
  expect(send).not.toHaveBeenCalled();
  expect(settled).toHaveBeenLastCalledWith(expect.objectContaining({ messages: [expect.objectContaining({ id: 'one' })] }),
    'failed', undefined, undefined);

  send.mockReturnValueOnce(false);
  expect(lane.receive(val('two'))).toBe(true);
  await vi.advanceTimersByTimeAsync(700);
  expect(settled).toHaveBeenLastCalledWith(expect.objectContaining({ messages: [expect.objectContaining({ id: 'two' })] }),
    'failed', '你好！', undefined);

  send.mockImplementationOnce(() => { throw new Error('uncertain dispatch'); });
  expect(lane.receive(val('three'))).toBe(true);
  await vi.advanceTimersByTimeAsync(700);
  expect(settled).toHaveBeenLastCalledWith(expect.anything(), 'unknown-delivery', '你好！', undefined);
});

it('does not send after reconnect, an expired response, or an equivalent foreground dispatch', async () => {
  const { lane, state, reply, send, settled } = setup();
  let release: ((value: string) => void) | undefined;
  const draft = () => new Promise<string>(resolve => { release = resolve; });
  reply.mockImplementationOnce(draft);
  expect(lane.receive(val('one'))).toBe(true);
  await vi.advanceTimersByTimeAsync(700);
  state.scope = 'nether-2';
  release?.('{"kind":"reply","text":"你好"}');
  await vi.advanceTimersByTimeAsync(0);
  expect(send).not.toHaveBeenCalled();
  expect(settled).not.toHaveBeenCalled();

  reply.mockImplementationOnce(draft);
  expect(lane.receive(val('two', { scope: state.scope }))).toBe(true);
  await vi.advanceTimersByTimeAsync(18_100);
  release?.('{"kind":"reply","text":"你好"}');
  await vi.advanceTimersByTimeAsync(0);
  expect(send).not.toHaveBeenCalled();
  expect(settled).toHaveBeenLastCalledWith(expect.anything(), 'cancelled', undefined, undefined);

  reply.mockImplementationOnce(draft);
  expect(lane.receive(val('three', { scope: state.scope }))).toBe(true);
  await vi.advanceTimersByTimeAsync(700);
  lane.ownerSent(state.scope, 'public');
  release?.('{"kind":"reply","text":"你好"}');
  await vi.advanceTimersByTimeAsync(0);
  expect(send).not.toHaveBeenCalled();
  expect(settled).toHaveBeenCalledOnce();
});

it('cannot turn model output into commands or move a reply onto a different channel', () => {
  expect(parseGameChatDraft('{"kind":"reply","text":"你好呀","channel":"public","to":"Someone"}'))
    .toEqual({ kind: 'reply', text: '你好呀' });
  expect(parseGameChatDraft('{"kind":"reply","text":"我马上过去"}')).toEqual({ kind: 'handoff' });
  expect(() => parseGameChatDraft('{"kind":"reply","text":"／home"}')).toThrow();
  expect(() => parseGameChatDraft(JSON.stringify({ kind: 'reply', text: 'hi\n/spawn' }))).toThrow();
  expect(() => parseGameChatDraft('one freeform line')).toThrow();
});
