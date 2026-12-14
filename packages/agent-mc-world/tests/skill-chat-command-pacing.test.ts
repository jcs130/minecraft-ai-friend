import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Executor, type TaskReport } from '../core/executor.ts';
import { installServerChatPolicy, withCommandPacing } from '../core/server-profiles.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import type { InventoryCommandDispatch } from '../core/command-inventory-arrival.ts';

const registry = createRequire(createRequire(import.meta.url).resolve('mineflayer'))('minecraft-data')('1.21.1');
const executors: Executor[] = [];
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(100_000); });
afterEach(() => { for (const exec of executors.splice(0)) exec.shutdown(); vi.useRealTimers(); });

function rig(interval = 1000, inventoryCommand?: InventoryCommandDispatch) {
  const writes: string[] = [], reports: TaskReport[] = [];
  const client = Object.assign(new EventEmitter(), { state: 'play' });
  const bot = Object.assign(new EventEmitter(), {
    _client: client, registry, version: '1.21.1', health: 20, food: 20, entities: {}, players: {},
    entity: { id: 1, position: new Vec3(.5, 64, .5), onGround: true }, game: { dimension: 'overworld' },
    inventory: { items: () => [], slots: Array(46).fill(null) }, currentWindow: null,
    blockAt: (position: Vec3) => ({ name: position.y < 64 ? 'stone' : 'air', position,
      boundingBox: position.y < 64 ? 'block' : 'empty', getProperties: () => ({}) }),
    chat: (text: string) => { writes.push(text); if (text === '/uncertain') throw Error('unknown transport result'); },
    setControlState: vi.fn(), clearControlStates: vi.fn(), pathfinder: { stop: vi.fn(), setGoal: vi.fn() },
  }) as unknown as Bot;
  const state = { bot, generation: 1, deny: false };
  installWorldIdentity(bot);
  client.emit('login', { worldName: 'minecraft:overworld' });
  installServerChatPolicy(bot, { commands: { mode: 'all', block: ['denied'], minIntervalMs: interval },
    privateMessages: false }, Date.now, () => state.deny ? 'policy changed' : null);
  const dispatch = vi.fn((_text: string, send: () => void) => send());
  const log = { child() { return this; }, info() {}, warn() {}, error() {}, debug() {}, trace() {}, emit() {} };
  let id = 0;
  const exec = new Executor({ getBot: () => state.bot, report: r => reports.push(r), log: log as never,
    searchContext: () => ({ realm: 'test', connectionGeneration: state.generation }),
    nextId: () => ++id, fleeHealth: () => 0, chatDispatch: dispatch, inventoryCommand });
  executors.push(exec);
  const submit = (...lines: string[]) => exec.submitDetailed(lines.map(text => ({ skill: 'chat' as const, text })), 'append');
  return { bot, state, writes, reports, exec, submit, dispatch, client };
}

it('keeps multi-step slash commands in order, sharing the queue with other callers and leaving public speech alone', async () => {
  const r = rig();
  r.submit('/first', 'hello', '/second', '/third');
  await vi.advanceTimersByTimeAsync(100);
  expect(r.writes).toEqual(['/first', 'hello']);
  const other = withCommandPacing(r.bot, undefined, () => r.bot.chat('/read'));
  await vi.advanceTimersByTimeAsync(900);
  expect(r.writes).toEqual(['/first', 'hello', '/second']);
  await vi.advanceTimersByTimeAsync(2100);
  await other;
  expect(r.writes).toEqual(['/first', 'hello', '/second', '/read', '/third']);
  expect(r.reports.at(-1)?.kind).toBe('done');
});

it.each(['cancel', 'replace', 'generation', 'world', 'disconnect', 'window'])('never sends stale steps after %s', async why => {
  const r = rig();
  r.bot.chat('/prior');
  const job = r.submit('/first', '/second');
  await vi.advanceTimersByTimeAsync(100);
  if (why === 'cancel') r.exec.cancelTask(job.taskId!, 'test');
  if (why === 'replace') r.state.bot = {} as Bot;
  if (why === 'generation') r.state.generation++;
  if (why === 'world') r.client.emit('respawn', { worldName: 'minecraft:other' });
  if (why === 'disconnect') r.client.state = 'disconnected';
  if (why === 'window') (r.bot as any).currentWindow = { id: 17 };
  await vi.advanceTimersByTimeAsync(4000);
  expect(r.writes).toEqual(['/prior']);
  expect(r.dispatch).not.toHaveBeenCalled();
});

it('starts inventory correlation only at dispatch and frees the pacing slot before the receipt', async () => {
  let confirm!: (text: string) => void;
  const correlate = vi.fn<InventoryCommandDispatch>((_, text, send) => {
    if (text !== '/take') return;
    send();
    return new Promise(resolve => { confirm = resolve; });
  });
  const r = rig(500, correlate);
  r.bot.chat('/prior');
  r.submit('/take', 'received');
  await vi.advanceTimersByTimeAsync(300);
  expect(correlate).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(200);
  const independent = withCommandPacing(r.bot, undefined, () => r.bot.chat('/read'));
  await vi.advanceTimersByTimeAsync(500);
  await independent;
  expect(r.writes).toEqual(['/prior', '/take', '/read']);
  confirm('inventory verified');
  await vi.advanceTimersByTimeAsync(100);
  expect(r.writes).toEqual(['/prior', '/take', '/read', 'received']);
});

it('does not retry an uncertain write', async () => {
  const r = rig();
  r.bot.chat('/prior');
  r.submit('/uncertain');
  await vi.advanceTimersByTimeAsync(8000);
  expect(r.writes).toEqual(['/prior', '/uncertain']);
  expect(r.reports.at(-1)?.kind).toBe('blocked');
});

it('rechecks current policy at dispatch and never suggests a construction worker for chat refusals', async () => {
  const r = rig();
  r.bot.chat('/prior');
  r.submit('/changed', '/denied', '/denied', '/denied', '/msg Alex test');
  await vi.advanceTimersByTimeAsync(100);
  r.state.deny = true;
  await vi.advanceTimersByTimeAsync(3000);
  expect(r.writes).toEqual(['/prior']);
  const terminal = r.reports.at(-1);
  expect(terminal?.kind).toBe('blocked');
  expect(terminal?.text).toContain('policy changed');
  expect(terminal?.text).not.toMatch(/mc_worker|技能内部错误/);
});

it('expires before writing when the minimum interval exceeds the pacing deadline', async () => {
  const r = rig(8000);
  r.bot.chat('/prior');
  r.submit('/late');
  await vi.advanceTimersByTimeAsync(9000);
  expect(r.writes).toEqual(['/prior']);
  expect(r.reports.at(-1)?.text).toContain('LOCAL_COMMAND_TIMEOUT');
});
