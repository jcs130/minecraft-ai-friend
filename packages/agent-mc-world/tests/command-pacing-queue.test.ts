import { afterEach, expect, it, vi } from 'vitest';
import { installServerChatPolicy, needsCommandPacingWait, withCommandPacing } from '../core/server-profiles.ts';
afterEach(() => vi.useRealTimers());
function setup() {
  vi.useFakeTimers({ now: 0 });
  const bot = { chat: vi.fn((line: string) => { sent.push(line); }) };
  const sent: string[] = [];
  installServerChatPolicy(bot, { commands: { mode: 'all', minIntervalMs: 100 } });
  return { bot, sent };
}
it('holds only the send slot and recalculates after a synchronous intervening command', async () => {
  const {bot,sent} = setup();
  let finish!: () => void;
  const reply = new Promise<void>(resolve => {finish = resolve;});
  const first = withCommandPacing(bot, undefined, () => {bot.chat('/one');return reply;});
  expect(sent).toEqual(['/one']);
  // Same deadline as the waiting request but first in the timer queue.
  setTimeout(() => bot.chat('/reflex'),100);
  const next = withCommandPacing(bot,undefined,()=>bot.chat('/two'));
  await vi.advanceTimersByTimeAsync(200);
  await next;
  expect(sent).toEqual(['/one','/reflex','/two']);
  finish();await first;
});
it('cancels while behind other callers, enforces a total deadline and recovers after throws',async()=>{
  const {bot,sent} = setup();
  bot.chat('/one');
  const next = withCommandPacing(bot,undefined,()=>bot.chat('/two'));
  const a = new AbortController();
  const cancel = withCommandPacing(bot,a.signal,()=>bot.chat('/aborted'));
  const timeout = withCommandPacing(bot,undefined,()=>bot.chat('/late'),50);
  const check = expect(timeout).rejects.toThrow(/LOCAL_COMMAND_TIMEOUT/);
  a.abort();
  await expect(cancel).rejects.toThrow();
  await vi.advanceTimersByTimeAsync(200);
  await next; await check;
  await expect(withCommandPacing(bot,undefined,()=>{throw Error('dispatch');})).rejects.toThrow('dispatch');
  expect(needsCommandPacingWait(bot)).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
  expect(sent).toEqual(['/one','/two']);
});
