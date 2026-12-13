import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SocialRosterBook } from '../core/social-roster.ts';
import { minecraftCommunicationEvent } from '../src/contracts/communication.ts';
import {
  GameChatLane, gameChatAddress, parseGameChatDraft, requestsGameIdentity, trustedGameChatSender, type GameChatMessage,
} from '../core/game-chat-lane.ts';

const val = (id: string, override: Partial<GameChatMessage> = {}): GameChatMessage => ({
  id, scope: 'overworld-1', channel: 'public', speaker: 'Alice', speakerUuid: 'alice-id',
  text: '可米你好', observedAt: Date.now(), opensConversation: true, ...override,
});

function setup(shouldHandoff?: ConstructorParameters<typeof GameChatLane>[0]['shouldHandoff']) {
  const state = { scope: 'overworld-1' };
  const reply = vi.fn(async () => '{"kind":"reply","text":"你好！"}');
  const send = vi.fn<ConstructorParameters<typeof GameChatLane>[0]['send']>(() => true);
  const settled = vi.fn<ConstructorParameters<typeof GameChatLane>[0]['settled']>();
  const lane = new GameChatLane({ reply, send, settled, shouldHandoff, current: scope => scope === state.scope });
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

it('preserves identity questions for the main loop when a speaker has no verified cue', async () => {
  const known = vi.fn(() => false);
  const { lane, reply, send, settled } = setup(batch => batch.messages.some(row => requestsGameIdentity(row.text) && !known()));
  expect(lane.receive(val('identity', { text: '知道我是谁么' }))).toBe(true);
  await vi.advanceTimersByTimeAsync(700);
  expect(reply).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  expect(settled).toHaveBeenCalledWith(expect.objectContaining({ messages: [expect.objectContaining({ text: '知道我是谁么' })] }),
    'handoff', undefined, undefined);
  known.mockReturnValue(true);
  expect(lane.receive(val('known-identity', { text: '我说我就是 Alice' }))).toBe(true);
  await vi.advanceTimersByTimeAsync(700);
  expect(reply).toHaveBeenCalledOnce();
  expect(requestsGameIdentity('可米，我名字拼音是扛枪。')).toBe(true);
  expect(requestsGameIdentity('你是谁呀？')).toBe(false);
});

it('projects pinned, exact same-realm speaker identity without private notes or scores', () => {
  const scope = { realm: 'test:one', account: 'bot', agent: 'chat' };
  const uuid = '41e53157-df02-4c3b-afba-037a8e33fa39';
  const other = '3f55f218-dc30-4396-8cb2-ab86d6389154';
  const book = new SocialRosterBook(null);
  book.setProfile(scope, { account: 'Alice', uuid, aliases: ['正名'], relation: '同伴', notes: '私密笔记' });
  expect(book.chatIdentity(scope, 'Alice', uuid)).toBeNull();
  book.setProfile(scope, { account: 'Alice', pinned: true });
  expect(book.chatIdentity(scope, 'Alice', uuid.replaceAll('-', ''))).toEqual({ aliases: ['正名'], relation: '同伴' });
  expect(book.chatIdentity(scope, 'Alice', other)).toBeNull();
  expect(book.chatIdentity({ ...scope, realm: 'test:two' }, 'Alice', uuid)).toBeNull();
  book.setProfile(scope, { account: 'Mallory', uuid });
  expect(book.chatIdentity(scope, 'Alice', uuid)).toBeNull();
});

it('preserves verified contact metadata in the public host communication projection', () => {
  const meta = { contactIdentityVerified: true, contactRealm: 'test:one', contactAccount: 'Alice',
    senderUuid: '41e53157-df02-4c3b-afba-037a8e33fa39', observedAt: 100, notes: '私密笔记' };
  const event = { type: 'minecraft.chat', origin: 'external', source: 'minecraft', ts: new Date(100).toISOString(),
    senderKey: 'Alice', text: '可米，你好', meta } as const;
  const projected = minecraftCommunicationEvent(event);
  const { notes: _private, ...allowed } = meta;
  expect(projected?.senderKey).toBe('Alice');
  expect(projected?.meta).toEqual(allowed);
  expect(minecraftCommunicationEvent({ ...event, meta: { ...meta, direction: 'outgoing' } })).toBeUndefined();
});

it('routes a name immediately followed by a first-person proposal about the addressee', () => {
  const self = ['小橙'], peers = ['小蓝','小橙子'];
  expect(gameChatAddress('小橙我要把你营地上面的平台拆了，不好看', self, peers)).toBe('self');
  expect(gameChatAddress('小橙我想跟你一起走', self, peers)).toBe('self');
  expect(gameChatAddress('小蓝我要把你家的门装好，小橙知道吗', self, peers)).toBe('other');
  expect(gameChatAddress('小橙子我准备去你家', self, peers)).toBe('other');
  expect(gameChatAddress('小橙我认识，刚见过她', self, peers)).toBe('none');
  expect(gameChatAddress('我听见小橙说我要把你家门装上', self, peers)).toBe('none');
});
