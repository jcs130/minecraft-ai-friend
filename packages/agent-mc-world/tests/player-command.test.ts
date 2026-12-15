import { describe, expect, it, vi } from 'vitest';
import type { Bot } from 'mineflayer';
import { playerCommandTool } from '../core/player-command.ts';

function connection() {
  const bot = { _client: { state: 'play' }, chat: vi.fn(), tabComplete: vi.fn() };
  return { bot, wrapped: bot as unknown as Bot };
}

describe('Minecraft native player command tool', () => {
  it('uses the authenticated current bot and respects server-profile rules', async () => {
    const { bot, wrapped } = connection();
    const rules = { commands: { mode: 'allowlist' as const, allow: ['cd', 'qd status'], minIntervalMs: 0 } };
    const { handler } = playerCommandTool({ currentBot: () => wrapped, rules: () => rules, busy: () => false });
    const call = (command: string) => handler({ action: 'run', command }, {} as never);
    expect(await call('/cd')).toMatchObject({ data: { command: '/cd', status: 'client_submitted', effect: 'unverified' } });
    expect(await call('/qd status')).not.toHaveProperty('failed');
    expect(await call('/qd stop')).toMatchObject({ failed: true });
    expect(await call('/login fake')).toMatchObject({ failed: true });
    expect(await call('/cd\n/help')).toMatchObject({ failed: true });
    expect(bot.chat.mock.calls).toEqual([['/cd'], ['/qd status']]);
  });

  it('allows only observation while busy or without command configuration', async () => {
    const { bot, wrapped } = connection();
    bot.tabComplete.mockResolvedValue([{ match: 'cd' }, 'help']);
    const rules = { commands: { mode: 'all' as const } };
    let configured = false;
    const { handler } = playerCommandTool({ currentBot: () => wrapped, rules: () => configured ? rules : undefined, busy: () => true });
    const call = (action: string, command?: string) => handler({ action, ...(command === undefined ? {} : { command }) }, {} as never);
    expect(await call('suggest', '/')).toMatchObject({ text: expect.stringContaining('"suggestions":["cd","help"]') });
    expect(bot.tabComplete).toHaveBeenCalledWith('/', false, false, 1800);
    expect(await call('window')).toMatchObject({ data: { open: false } });
    expect(await call('run', '/cd')).toMatchObject({ text: expect.stringContaining('没有配置'), failed: true });
    configured = true;
    expect(await call('run', '/cd')).toMatchObject({
      text: expect.stringContaining('正在忙'), failed: true,
      data: { status: 'not_dispatched', terminal: true, retryable: false, sent: false, reason: 'body_busy' },
    });
    bot._client.state = 'configuration';
    expect(await call('suggest', '/')).toMatchObject({ failed: true });
    expect(bot.chat).not.toHaveBeenCalled();
  });
});
