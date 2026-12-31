import { EventEmitter } from 'node:events';
import { expect, it } from 'vitest';
import type { Bot } from 'mineflayer';
import { tradeSettlement, watchMerchantQuotes } from '../core/merchant-observation.ts';
import { parseSteps } from '../core/skills.ts';

const row = { inputItem1: {name:'wheat', count:20, type:1}, outputItem: {name:'emerald',count:1,type:2},
  realPrice:15, hasItem2:false, tradeDisabled:false, nbTradeUses:1, maximumNbTradeUses:4 };

it('reconciles both sides and the adjusted price, and does not count unrelated gains',()=>{
  const before=new Map([['wheat',42],['emerald',1]]);
  const after=new Map([['wheat',12],['emerald',3]]);
  expect(tradeSettlement(row,2,before,after)).toEqual({
    matched:true,inputs:[{item:'wheat',count:30}],output:{item:'emerald',count:2},
  });
  for(const next of [before,new Map([['wheat',12]]),new Map([['emerald',3]]),new Map([['wheat',11],['emerald',3]])])
    expect(tradeSettlement(row,2,before,next).matched).toBe(false);
  expect(tradeSettlement({...row,hasItem2:true},2,before,after).matched).toBe(false);
});

it('reads prices only from a matching live native screen without introducing any new click path',()=>{
  const client=new EventEmitter(), w={id:7,type:'minecraft:merchant'};
  const bot={_client:client,currentWindow:w,registry:'1.21.1'} as unknown as Bot;
  const watcher=watchMerchantQuotes(bot);
  const preview=()=>watcher.preview(bot.currentWindow!);
  try {
    client.emit('trade_list',{windowId:8,trades:[row]});
    expect(preview()).toBe('');
    client.emit('trade_list',{windowId:7,trades:[row]});
    expect(preview()).toContain('wheat×15→emerald×1');
    expect(watcher.preview({...bot.currentWindow!} as never)).toBe('');
    bot.currentWindow = {...bot.currentWindow!};
    expect(preview()).toBe(''); // The id has been reused.
    client.emit('trade_list',{windowId:7,trades:[row]});
    expect(preview()).toContain('wheat×15→emerald×1');
  } finally {watcher.release();}
  expect(client.listenerCount('trade_list')).toBe(0);
  expect(preview()).toBe('');
});

it.each([{target:'251'}, {target:'村民',item:'villager'}, {target:'villager',item:'villager'}])(
  'separates types, numbers and carried items in use %j', args=>{
    expect(parseSteps([{skill:'use',...args}])).toHaveProperty('error');
  });
