import { EventEmitter } from 'node:events';
import type { Bot } from 'mineflayer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installNativeBodyReadiness, nativeBodyBlockedReason, setNativeBodyRestriction } from '../core/body-readiness.ts';
import { installServerChatPolicy } from '../core/server-profiles.ts';
import { installWorldIdentity, readWorldIdentity } from '../core/world-scope.ts';
import { validServerWorldRestriction, WorldReturnGuard, worldRestrictionReason } from '../core/world-restriction.ts';
import { MinecraftWorld } from '../core/world.ts';

const allowed = 'example:play';
const restricted = 'minecraft:overworld';
const command = '/warp play';
const rule = { allowedWorlds: [allowed], returnFrom: [restricted], returnCommand: command };

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function body() {
  const client = Object.assign(new EventEmitter(), { state: 'play' });
  const bot = Object.assign(new EventEmitter(), {
    _client: client, game: { dimension: 'overworld' },
    health: 20, physicsEnabled: true, entity: { position: { x: 0, y: 64, z: 0 } },
  });
  installNativeBodyReadiness(bot);
  installWorldIdentity(bot as unknown as Bot);
  setNativeBodyRestriction(bot, () => worldRestrictionReason(rule, readWorldIdentity(bot as unknown as Bot).key));
  return bot;
}

function enter(bot: ReturnType<typeof body>, key?: string) {
  bot._client.emit('respawn', { worldState: key === undefined ? {} : { name: key } });
  bot.emit('respawn');
}

function setup() {
  const stop = vi.fn(), event = vi.fn();
  const send = vi.fn<(bot: object, command: string) => 'waiting' | 'submitted' | 'retry' | 'rejected'>(() => 'submitted');
  let bot: ReturnType<typeof body> | null = body();
  const guard = new WorldReturnGuard({
    rule, stop, event, send,
    read: () => bot ? { bot, key: readWorldIdentity(bot as unknown as Bot).key } : null,
  });
  return { guard, stop, event, send, bot, setBody: (replacement: typeof bot) => { bot = replacement; } };
}

it('validates native keys and a single permitted return command', () => {
  expect(validServerWorldRestriction(rule)).toBe(true);
  expect(validServerWorldRestriction({ allowedWorlds: [allowed] })).toBe(true);
  expect(validServerWorldRestriction({ ...rule, allowedWorlds: ['overworld'] })).toBe(false);
  expect(validServerWorldRestriction({ ...rule, returnFrom: [allowed] })).toBe(false);
  expect(validServerWorldRestriction({ ...rule, returnCommand: '/warp play\n/op person' })).toBe(false);
  expect(validServerWorldRestriction({ allowedWorlds: [], returnCommand: command })).toBe(false);
});

it('halts immediately on entry into a different native world with the same dimension and waits for a trusted landing', () => {
  const { guard, stop, event, send, bot } = setup();
  enter(bot, allowed);
  bot._client.emit('position');
  bot.emit('physicsTick');
  guard.observe();
  expect(nativeBodyBlockedReason(bot, 'goto')).toBeNull();
  enter(bot, restricted);
  guard.observe();
  expect(stop).toHaveBeenCalledOnce();
  expect(nativeBodyBlockedReason(bot, 'goto')).toContain(restricted);
  expect(nativeBodyBlockedReason(bot, 'chat')).toContain(restricted);
  expect(send).not.toHaveBeenCalled();
  send.mockReturnValueOnce('waiting');
  vi.advanceTimersByTime(1);
  expect(send.mock.calls).toEqual([[bot, command]]);
  bot._client.emit('position');
  guard.observe();
  vi.advanceTimersByTime(250);
  expect(event.mock.calls.filter(([item]) => item === 'command')).toEqual([['command', restricted, 1]]);
  enter(bot, allowed);
  guard.observe();
  expect(event).toHaveBeenLastCalledWith('restored', allowed, 1);
  expect(nativeBodyBlockedReason(bot, 'dig')).toContain('等待位置同步');
  bot._client.emit('position');
  bot.emit('physicsTick');
  expect(nativeBodyBlockedReason(bot, 'dig')).toBeNull();
  vi.advanceTimersByTime(35_000);
  expect(send).toHaveBeenCalledTimes(2);
});

it('blocks unknown and other unlisted worlds without dispatch and does not renew on same-world respawn', () => {
  const { guard, stop, event, send, bot } = setup();
  guard.observe();
  vi.advanceTimersByTime(30_000);
  expect(stop).toHaveBeenCalledOnce();
  expect(send).not.toHaveBeenCalled();
  enter(bot, 'example:somewhere_else');
  guard.observe();
  vi.advanceTimersByTime(30_000);
  expect(send).not.toHaveBeenCalled();
  enter(bot, restricted);
  guard.observe();
  vi.advanceTimersByTime(1);
  enter(bot, restricted);
  guard.observe();
  expect(send).toHaveBeenCalledOnce();
  enter(bot);
  guard.observe();
  expect(nativeBodyBlockedReason(bot)).toContain('尚未收到');
  enter(bot, restricted);
  guard.observe();
  vi.advanceTimersByTime(20_000);
  expect(send).toHaveBeenCalledTimes(3);
  expect(event).toHaveBeenLastCalledWith('exhausted', restricted, 3);
  enter(bot, restricted);
  guard.observe();
  vi.advanceTimersByTime(35_000);
  expect(send).toHaveBeenCalledTimes(3);
});

it('does not replay a pending return against a replacement connection or after stop', () => {
  const { guard, send, bot, setBody } = setup();
  enter(bot, restricted);
  guard.observe();
  const replacement = body();
  enter(replacement, allowed);
  setBody(replacement);
  vi.advanceTimersByTime(1);
  expect(send).not.toHaveBeenCalled();
  enter(replacement, restricted);
  guard.observe();
  guard.clear();
  setBody(null);
  vi.advanceTimersByTime(35_000);
  expect(send).not.toHaveBeenCalled();
});

it('honors a local refusal, retryable pacing, and a bounded window for readiness', () => {
  const { guard, event, send, bot } = setup();
  enter(bot, restricted);
  send.mockReturnValueOnce('retry').mockReturnValueOnce('rejected');
  guard.observe();
  vi.advanceTimersByTime(1_501);
  expect(send).toHaveBeenCalledTimes(2);
  expect(event).toHaveBeenLastCalledWith('exhausted', restricted, 2);
  enter(bot, allowed);
  guard.observe();
  enter(bot, restricted);
  send.mockReturnValue('waiting');
  guard.observe();
  vi.advanceTimersByTime(31_000);
  expect(event).toHaveBeenLastCalledWith('exhausted', restricted, 0);
  expect(event.mock.calls.filter(([item]) => item === 'command')).toEqual([]);
});

it('stops live-shaped World execution and only sends the profile command after fresh server position', () => {
  const chat = vi.fn();
  const bot = Object.assign(body(), {
    chat, clearControlStates: vi.fn(), stopDigging: vi.fn(),
    pathfinder: { setGoal: vi.fn() },
  });
  const bridge = { bot, spawnPositionPending: false };
  const world = Object.assign(Object.create(MinecraftWorld.prototype), {
    cfg: { serverSafety: { worldRestriction: rule } }, bridge,
    connectionReadiness: () => ({ ready: true }),
    interruptIdle: vi.fn(), methods: { stop: vi.fn() },
    executor: { onConnectionLost: vi.fn() }, combat: { inhibit: vi.fn() },
    reflexes: { stop: vi.fn(), start: vi.fn() }, diag: { write: vi.fn() }, emit: vi.fn(),
  });
  installServerChatPolicy(bot, { commands: { mode: 'allowlist', allow: ['warp play'] } });
  enter(bot, allowed);
  world.observeWorldRestriction();
  enter(bot, restricted);
  bridge.spawnPositionPending = true;
  world.observeWorldRestriction();
  expect(world.executor.onConnectionLost).toHaveBeenCalledWith(expect.stringContaining(restricted));
  expect(world.methods.stop).toHaveBeenCalledWith(expect.stringContaining(restricted));
  expect(world.combat.inhibit).toHaveBeenCalledOnce();
  expect(world.reflexes.stop).toHaveBeenCalledOnce();
  expect(bot.clearControlStates).toHaveBeenCalledOnce();
  expect(world.enqueueTool('mc_do', {})).toMatchObject({ failed: true, data: { executed: false, reason: 'world_restricted' } });
  vi.advanceTimersByTime(1_000);
  expect(chat).not.toHaveBeenCalled();
  bot._client.emit('position');
  bridge.spawnPositionPending = false;
  world.observeWorldRestriction();
  expect(chat.mock.calls).toEqual([[command]]);
  expect(world.reflexes.start).not.toHaveBeenCalled();
  enter(bot, allowed);
  world.observeWorldRestriction();
  expect(world.reflexes.start).toHaveBeenCalledOnce();
  expect(world.diag.write.mock.calls.map(([record]: [{ event: string }]) => record.event)).toEqual([
    'world-restriction-blocked', 'world-return-command', 'world-restriction-restored',
  ]);
  vi.advanceTimersByTime(30_000);
  expect(chat.mock.calls).toEqual([[command]]);
});
