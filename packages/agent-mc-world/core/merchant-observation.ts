import type { Bot } from 'mineflayer';
import { createRequire } from 'node:module';
import type { VillagerWindow } from './skills-gather.ts';
import { viewerItem, viewerTradeList } from './viewer-state.ts';

type Offer = NonNullable<VillagerWindow['trades']>[number];
type Stock = ReadonlyMap<string,number>;

/** Match the exact debit and credit of one quote after close. Inventory deltas
 * alone are never a server contract, goal or profession progress receipt. */
export function tradeSettlement(offer:Offer, times:number, before:Stock, after:Stock) {
  const price = offer.realPrice ?? offer.inputItem1.count;
  const inputs = [{item:offer.inputItem1.name,count:price * times}];
  if (offer.hasItem2 && offer.inputItem2)
    inputs.push({item:offer.inputItem2.name,count:offer.inputItem2.count * times});
  const output = {item:offer.outputItem.name,count:offer.outputItem.count * times};
  const expected = new Map<string,number>();
  const change = (item:string) => (after.get(item) ?? 0) - (before.get(item) ?? 0);
  for (const {item,count} of inputs) expected.set(item,(expected.get(item) ?? 0)+count);
  const matched = (!offer.hasItem2 || !!offer.inputItem2) && !expected.has(output.item)
    && Number.isSafeInteger(output.count) && output.count > 0 && change(output.item) === output.count
    && [...expected].every(([item,n]) => Number.isSafeInteger(n) && n > 0 && change(item) === -n);
  return {matched, inputs, output};
}

// Read the same native packet as the viewer. Never call openVillager, fake
// another entity's type, or reinterpret a menu slot as a quote number.
export function watchMerchantQuotes(bot:Bot) {
  const client = bot._client;
  let observed:Bot['currentWindow'] = null;
  let latest:unknown;
  let active=true;
  const listen = (packet:unknown) => {
    if (!packet || typeof packet !== 'object' || !('windowId' in packet)
      || !active || !bot.currentWindow || !Number.isSafeInteger(packet.windowId)
      || packet.windowId !== bot.currentWindow.id || String(bot.currentWindow.type) !== 'minecraft:merchant') return;
    observed = bot.currentWindow;
    latest = packet;
  };
  const watching = typeof client?.on === 'function' && typeof client?.removeListener === 'function';
  if (watching) client.on('trade_list',listen);
  return {
    release(){
      active=false;
      observed=null;
      latest=undefined;
      if (watching) client.removeListener('trade_list',listen);
    },
    preview(window:NonNullable<Bot['currentWindow']>) {
      const packet = observed === window ? latest : undefined;
      if (bot.currentWindow !== window || !packet || String(window.type) !== 'minecraft:merchant') return '';
      try {
        const req = createRequire(import.meta.url);
        const Item = createRequire(req.resolve('mineflayer'))('prismarine-item')(bot.registry);
        const result = viewerTradeList(packet, value => {
          if (!value || typeof value !== 'object') return null;
          return viewerItem('name' in value ? value : Item.fromNotch(value));
        });
        if (!result?.offers.length) return '';
        const offers = result.offers.slice(0,6).map(({input,secondInput,output,realPrice,disabled}) =>
          input.name+'×'+(realPrice ?? input.count)+(secondInput?'+'+secondInput.name+'×'+secondInput.count:'')
          +'→'+output.name+'×'+output.count+(disabled?'(已锁)':''));
        return '。同窗报价预览（非槽号）'+offers.join('，').slice(0,360);
      } catch { return ''; } // Incomplete price data never authorizes an action.
    }
  };
}
