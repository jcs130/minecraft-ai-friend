import { randomUUID } from 'node:crypto';
import type { Bot } from 'mineflayer';
import { SkillBlocked } from './skill-context.ts';
import { readOpenWindow } from './window-readout.ts';
import { readWorldIdentity } from './world-scope.ts';
import { serverWindows } from './orphan-windows.ts';
import { unwrapNbt } from './nbt-text.mjs';
import { validSingleSale, type SingleSaleRule } from './server-profiles.ts';

type Source = {
  activeProfile?(): string | undefined;
  currentBot(): Bot | null;
  rules(): { singleSale?: SingleSaleRule } | undefined;
};
interface Session {
  source: Source;
  profile: string;
  rule: SingleSaleRule;
  world: string;
  revision: number;
  window: Bot['currentWindow'];
  expires: number;
  quote?: { id: string; count: number };
  dispose(): void;
}
const sessions = new WeakMap<Bot, Session>();

/** Only the next native window opened by the configured player command can qualify. */
export function armSingleSale(bot: Bot, command: string, source: Source) {
  sessions.get(bot)?.dispose();
  const rule = source.rules()?.singleSale;
  const profile = source.activeProfile?.();
  const identity = readWorldIdentity(bot);
  if (!validSingleSale(rule) || !profile || !identity.key || rule.username !== bot.username
    || rule.command !== command || bot.currentWindow || serverWindows(bot)?.current()) return;
  const dispose = () => {
    bot.off('windowOpen', open);
    if (sessions.get(bot) === s) sessions.delete(bot);
  };
  const open = (win: NonNullable<Bot['currentWindow']>) => {
    if (Date.now() > s.expires) return dispose();
    s.window = win;
    s.expires = Date.now() + 45_000;
  };
  const s: Session = { source, profile, rule: structuredClone(rule), world: identity.key, revision: identity.revision,
    window: null, expires: Date.now() + 5000, dispose };
  sessions.set(bot, s);
  bot.once('windowOpen', open);
  return dispose;
}

function plainCount(items: Bot['inventory']['slots'], item: string): number {
  let count = 0;
  for (const stack of items) {
    if (!stack || stack.name !== item) continue;
    const extra = stack as typeof stack & { componentMap?: Map<string, unknown>; components?: unknown[]; removedComponents?: unknown[] };
    if (!Number.isSafeInteger(stack.count) || stack.count <= 0 || stack.nbt || stack.customName
      || extra.componentMap?.size || extra.components?.length || extra.removedComponents?.length) return -1;
    count += stack.count;
  }
  return count;
}

function exactText(value: unknown, depth = 0): string | null {
  if (depth > 16) return null;
  if (typeof value === 'string') return value.length <= 1024 ? value : null;
  if (Array.isArray(value)) {
    if (value.length > 64) return null;
    const parts = value.map(part => exactText(part, depth + 1));
    return parts.includes(null) ? null : parts.join('');
  }
  if (!value || typeof value !== 'object') return null;
  const part = value as Record<string, unknown>;
  if (Object.keys(part).some(k => !['text','extra','color','bold','italic','underlined','strikethrough','obfuscated','font','shadow_color'].includes(k))
    || part.obfuscated || part.strikethrough || (part.text === undefined && part.extra === undefined)) return null;
  return exactText([part.text ?? '', ...(Array.isArray(part.extra) ? part.extra : part.extra === undefined ? [] : [null])], depth + 1);
}

function exactLore(item: unknown): string[] | null {
  const components = (item as { components?: Array<{ type: string; data: unknown }> } | null)?.components;
  const lore = components?.filter(c => c.type === 'lore' || c.type === 'minecraft:lore');
  if (lore?.length !== 1 || !Array.isArray(lore[0].data) || lore[0].data.length > 32) return null;
  const lines: string[] = [];
  for (const raw of lore[0].data) {
    const text = exactText(unwrapNbt(raw));
    if (text === null || text.length > 160) return null;
    const line = text.replace(/§[0-9a-fklmnorx]/gi, '').trim();
    if (line) lines.push(line);
  }
  return lines;
}

function eligibleStock(bot: Bot, s: Session): number | null {
  const win = bot.currentWindow, r = s.rule, identity = readWorldIdentity(bot);
  if (!win || win !== s.window || bot._client.state !== 'play' || s.source.currentBot() !== bot
    || s.source.activeProfile?.() !== s.profile || bot.username !== r.username
    || JSON.stringify(s.source.rules()?.singleSale) !== JSON.stringify(r)
    || identity.key !== s.world || identity.revision !== s.revision || Date.now() > s.expires
    || win.selectedItem || bot.inventory.selectedItem || bot.entity?.isValid === false || !(bot.health > 0)) return null;
  const tracked = serverWindows(bot)?.current();
  if (!tracked?.opened || tracked.adopted || tracked.id !== win.id || tracked.itemCount !== win.slots.length) return null;
  const menu = readOpenWindow(bot, { loreLines: 32 });
  const slot = menu.slots.find(x => x.slot === r.slot);
  if (menu.state !== 'tracked' || menu.title !== r.title || !slot || slot.id !== r.item || slot.count !== 1
    || !slot.customDataKeys?.includes(r.marker)
    || /点券|充值|人民币|现金|付费|\p{Sc}|usd|cny|rmb|cash|premium/iu.test(slot.name ?? '')) return null;
  // The normal readout can silently truncate long lore or skip unsupported components.
  // Match the complete native text instead, preserving whitespace inside amounts.
  const actual = exactLore(win.slots[r.slot]);
  const expected = r.lore.map(line => line.replaceAll('{price}', r.unitPrice).replaceAll('{currency}', r.currency));
  if (!actual || actual.length !== expected.length || actual.some((line, i) => line !== expected[i])) return null;
  const count = plainCount(bot.inventory.slots, r.item);
  return count > r.keep && count === plainCount(win.slots.slice(win.inventoryStart), r.item) ? count : null;
}

export function quoteSingleSale(bot: Bot): string | undefined {
  const s = sessions.get(bot);
  if (!s || !s.window) return;
  const count = eligibleStock(bot, s);
  if (count === null) {
    s.quote = undefined;
    return '本次没有可用的单件出售报价。核对窗口、价格、保留量、物品是否特殊和时效。不要盲点。';
  }
  if (s.quote?.count !== count) s.quote = { id: randomUUID(), count };
  const { item, slot, unitPrice, keep } = s.rule;
  const step = { skill: 'menu_click', slot, button: 'right', sellOneQuote: s.quote.id };
  return `仅可选卖自有余料 ${item} 一个换 ${unitPrice} ${s.rule.currency}，现有 ${count}，至少留 ${keep}。核对归属和用途后才可提交 mc_do ${JSON.stringify({ steps: [step] })}。窗口限一次，核对库存与余额，未知勿重试。`;
}

export async function submitSingleSale(bot: Bot, call: { slot?: number; name?: string; button?: string; sellOneQuote?: string }) {
  const s = sessions.get(bot);
  if (!s?.quote || !s.window || call.sellOneQuote !== s.quote.id || call.slot !== s.rule.slot
    || call.name || call.button !== 'right' || eligibleStock(bot, s) !== s.quote.count) {
    throw new SkillBlocked('单件出售报价无效、已用或条件已变化，未点击。先查原回执、库存、余额和当前窗口。');
  }
  s.dispose(); // Consume before dispatch, including transport errors and concurrent/replayed steps.
  const detail = `窗口 #${s.window.id} 第 ${s.rule.slot} 格右键出售 ${s.rule.item} 一个，报价 ${s.rule.unitPrice} ${s.rule.currency}，原有 ${s.quote.count}。`;
  const check = '成交未核实。查看服务端回执、库存和余额，不要重复提交。';
  try { await bot.clickWindow(s.rule.slot, 1, 0); }
  catch { throw new SkillBlocked(detail + '点击结果未知。' + check); }
  return detail + '已提交。' + check;
}
