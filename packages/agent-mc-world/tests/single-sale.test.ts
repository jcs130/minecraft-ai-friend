import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import type { Bot } from 'mineflayer';
import { afterEach, expect, it, vi } from 'vitest';
import { playerCommandTool } from '../core/player-command.ts';
import { applyServerProfile, validateServerProfile } from '../core/server-profiles.ts';
import { installOrphanWindowClose } from '../core/orphan-windows.ts';
import { skillMenuClick } from '../core/skills-menu.ts';
import { parseSteps } from '../core/skills.ts';
import { installWorldIdentity } from '../core/world-scope.ts';

afterEach(() => vi.restoreAllMocks());
const ctx = { aborted: () => false };
const req = createRequire(createRequire(import.meta.url).resolve('mineflayer'));
const registry = req('prismarine-registry')('1.21.11');
const Item = req('prismarine-item')(registry);
async function fixture(enabled = true) {
  const sale = { username: 'tester', command: '/market', title: '市场', slot: 12,
    item: 'cobblestone', unitPrice: '0.1', keep: 64, currency: '金币' as const, marker: 'PublicBukkitValues',
    lore: ['价格:{price} {currency}/个', '左键购买 1 个', '右键出售 1 个', 'Shift+左键购买 1 组', 'Shift+右键出售 1 组'] };
  const policy = { commands: { mode: 'all' as const }, singleSale: enabled ? sale : undefined };
  const scope = { profile: 'island' };
  const item = (itemCount: number, components: unknown[] = []) => Item.fromNotch({
    itemId: registry.itemsByName.cobblestone.id, itemCount, components, removeComponents: [],
  });
  const stock = item(64), extra = item(1);
  const lore: unknown[] = ['价格:0.1 金币/个', ...sale.lore.slice(1)].map(text =>
    ({ type: 'compound', value: { text: { type: 'string', value: text } } }));
  const icon = item(1, [
    { type: 'custom_data', data: { type: 'compound', value: { PublicBukkitValues: { type: 'compound', value: {} } } } },
    { type: 'lore', data: lore },
  ]);
  const win = { title: sale.title, id: 16, inventoryStart: 45, slots: Array(81).fill(null), selectedItem: null as unknown };
  win.slots[12] = icon;
  win.slots[45] = stock;
  win.slots[46] = extra;
  const click = vi.fn(async () => {});
  const bot = Object.assign(new EventEmitter(), {
    _client: Object.assign(new EventEmitter(), { state: 'play', write: vi.fn() }), username: sale.username, health: 20,
    inventory: { slots: [stock, extra] }, clickWindow: click, chat: vi.fn(),
  }) as unknown as Bot;
  installWorldIdentity(bot);
  installOrphanWindowClose(bot);
  bot._client.emit('login', { worldName: 'example:one' } as never);
  const { handler } = playerCommandTool({ currentBot: () => bot, rules: () => policy,
    activeProfile: () => scope.profile, busy: () => false });
  await handler({ action: 'run', command: sale.command }, {} as never);
  Object.assign(bot, { currentWindow: win });
  bot._client.emit('open_window', { windowId: 16, windowTitle: sale.title } as never);
  bot._client.emit('window_items', { windowId: 16, items: win.slots } as never);
  bot.emit('windowOpen', win as never);
  const quote = async () => {
    const response = await handler({ action: 'window' }, {} as never);
    const match = /"sellOneQuote":"([^"]+)"/u.exec(typeof response === 'string' ? response : response.text);
    return match?.[1];
  };
  const step = { skill: 'menu_click' as const, slot: 12, button: 'right' as const, sellOneQuote: await quote() };
  return { bot, scope, sale, stock, icon, lore, win, click, step, quote };
}

it('keeps normal market clicks blocked, even in a configured profile', async () => {
  for (const enabled of [false, true]) {
    const { bot, click, step } = await fixture(enabled);
    expect(!!step.sellOneQuote).toBe(enabled);
    await expect(skillMenuClick(bot, { ...step, sellOneQuote: undefined }, ctx)).rejects.toThrow('拒绝点击');
    expect(click).not.toHaveBeenCalled();
  }
});

it('passes a live quote through the skill parser, sends exactly one normal right click and never claims settlement', async () => {
  const { bot, click, step, quote } = await fixture();
  expect(await quote()).toBe(step.sellOneQuote);
  const parsed = parseSteps([step]);
  expect(parsed).toEqual({ steps: [step] });
  const pending = skillMenuClick(bot, step, ctx);
  await expect(skillMenuClick(bot, step, ctx)).rejects.toThrow('未点击');
  expect(await pending).toContain('成交未核实');
  expect(click.mock.calls).toEqual([[12, 1, 0]]);
  expect(await quote()).toBeUndefined();
});

it.each(['price', 'direction', 'extra', 'marker', 'truncated', 'unknown', 'closed', 'reserve', 'custom', 'cursor', 'permission', 'account', 'profile',
  'world', 'replacement', 'slot', 'buy', 'expired'])('fails closed when %s changes after quoting', async change => {
  const { bot, click, step, icon, lore, stock, win, sale, scope } = await fixture();
  expect(step.sellOneQuote).toBeTruthy();
  switch (change) {
    case 'price': lore[0] = '价格:0.01 金币/个'; break;
    case 'direction': lore[2] = '右键购买 1 个'; break;
    case 'extra': lore.push('另收点券'); break;
    case 'marker': icon.componentMap.delete('custom_data'); icon.components.shift(); break;
    case 'truncated': lore.push(...Array(30).fill(''), '另收费'); break;
    case 'unknown': lore.push({ translate: 'unrecognized' }); break;
    case 'closed': bot._client.emit('close_window', { windowId: 16 } as never); break;
    case 'reserve': stock.count = 63; break;
    case 'custom': Object.assign(stock, { components: [{ type: 'custom_data' }] }); break;
    case 'cursor': win.selectedItem = stock; break;
    case 'permission': sale.keep = 2; break;
    case 'account': Object.assign(bot, { username: 'other' }); break;
    case 'profile': scope.profile = 'elsewhere'; break;
    case 'world': bot._client.emit('respawn', { worldName: 'example:two' } as never); break;
    case 'replacement': Object.assign(bot, { currentWindow: { ...win } }); break;
    case 'slot': step.slot = 11; break;
    case 'buy': Object.assign(step, { button: 'left' }); break;
    case 'expired': vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 46_000); break;
  }
  await expect(skillMenuClick(bot, step, ctx)).rejects.toThrow('未点击');
  expect(click).not.toHaveBeenCalled();
});

it('carries the explicit policy only on the selected profile and rejects real money or incomplete rules', async () => {
  const { sale } = await fixture();
  const game = { host: 'example.test', safety: { singleSale: sale } };
  const active = applyServerProfile({ server: 'game', servers: { game, other: { host: 'other.test' } } }, {});
  expect(active.serverSafety?.singleSale).toEqual(sale);
  expect(applyServerProfile(active, { AGENT_MC_SERVER: 'other' }).serverSafety).toBeUndefined();
  for (const patch of [{ marker: '' }, { lore: ['右键购买 1 个'] }, { currency: 'USD' },
    { lore: [...sale.lore, '另收现金'] }]) {
    expect(validateServerProfile('game', { ...game, safety: { singleSale: { ...sale, ...patch } as typeof sale } })).not.toEqual([]);
  }
});

it('consumes an ambiguous transport attempt and rejects invalid profile grants', async () => {
  const { bot, click, step, sale } = await fixture();
  click.mockRejectedValueOnce(new Error('transport'));
  await expect(skillMenuClick(bot, step, ctx)).rejects.toThrow('点击结果未知');
  await expect(skillMenuClick(bot, step, ctx)).rejects.toThrow('未点击');
  expect(click).toHaveBeenCalledTimes(1);
  expect(validateServerProfile('island', { host: 'example.test', safety: {
    singleSale: { ...sale, unitPrice: '-1' },
  } })).toContain('island: invalid safety.singleSale rule');
});
