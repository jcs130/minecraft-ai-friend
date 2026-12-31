import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { afterEach, expect, it, vi } from 'vitest';
import { skillTrade } from '../core/skills-gather.ts';
import { skillConnectedMenuAction, skillMenuClick } from '../core/skills-menu.ts';
import type { SkillContext } from '../core/skill-context.ts';

const req = createRequire(createRequire(import.meta.url).resolve('mineflayer'));
const inject = req('./lib/plugins/villager.js');
const registry = req('prismarine-registry')('1.21.1');
afterEach(() => vi.useRealTimers());

function fixture(kind = 'minecraft:generic_9x5') {
  vi.useFakeTimers();
  const menu = Object.assign(new EventEmitter(), { id: 7, type: kind, title: 'Equipment catalog',
    inventoryStart: 45, inventoryEnd: 81, slots: Array(81).fill(null), trades: null as any });
  menu.slots[13] = { name: 'arrow', count: 1, customName: '查看箭矢', slot: 13 };
  const entity = { id: 9, name: 'villager', entityType: registry.entitiesByName.villager.id,
    position: new Vec3(1, 64, 0), height: 1.9, isValid: true };
  let aborted = false;
  const bot = Object.assign(new EventEmitter(), { registry, entities: { 9: entity },
    entity: { position: new Vec3(0, 64, 0), eyeHeight: 1.62 }, world: { raycast: () => null },
    inventory: { items: () => [], slots: Array(46).fill(null) }, currentWindow: null as any,
    _client: new EventEmitter(), supportFeature: (feature: string) => registry.supportFeature(feature),
    openEntity: vi.fn(async () => { bot.currentWindow = menu; bot.emit('windowOpen', menu); return menu; }),
    closeWindow: vi.fn((win: any) => { if (bot.currentWindow === win) bot.currentWindow = null; win.emit('close'); }),
    clickWindow: vi.fn(async () => { bot.closeWindow(menu); }),
  });
  inject(bot, { version: '1.21.1' });
  const preserved = () => undefined; bot._client.on('trade_list', preserved);
  const ctx = { aborted: () => aborted } as SkillContext;
  return { bot: bot as unknown as Bot, raw: bot, menu, ctx, entity, abort: () => { aborted = true; }, preserved };
}

it('retains the actual plugin window rejected by Mineflayer openVillager and permits a later menu step', async () => {
  const h = fixture();
  const result = await skillTrade(h.bot, { target: 'villager', entityId: 9 }, h.ctx);
  expect(result).toContain('Equipment catalog');
  expect(result).toContain('#13');
  expect(result).toContain('未成交');
  expect(h.raw.currentWindow).toBe(h.menu);
  expect(h.raw.closeWindow).not.toHaveBeenCalled();
  expect(h.raw._client.listeners('trade_list')).toEqual([h.preserved]);
  await expect(skillMenuClick(h.bot, { skill: 'menu_click', slot: 13 }, h.ctx)).resolves.toContain('点了菜单');
  expect(h.raw.clickWindow).toHaveBeenCalledWith(13, 0, 0);
});

it('does not reinterpret a vanilla trade index as a plugin button click', async () => {
  const h = fixture();
  await expect(skillTrade(h.bot, { target: 'villager', index: 13 }, h.ctx)).rejects.toMatchObject({
    decision: { next_safe_read: { tool: 'mc_window', arguments: {} } },
  });
  expect(h.raw.currentWindow).toBe(h.menu);
  expect(h.raw.clickWindow).not.toHaveBeenCalled();
  expect(h.raw._client.listeners('trade_list')).toEqual([h.preserved]);
});

it('pins the exact menu and rejects spending, player inventory and cancelled operations', async () => {
  const h = fixture(); h.raw.currentWindow = h.menu;
  h.menu.slots[14] = { name: 'diamond', count: 1, customName: '购买钻石' };
  h.menu.slots[48] = { name: 'diamond', count: 1, customName: '备用' };
  await expect(skillConnectedMenuAction(h.bot, { skill: 'menu_click', windowId: 8, slot: 13 }, h.ctx)).rejects.toThrow(/窗口已变化/);
  await expect(skillConnectedMenuAction(h.bot, { skill: 'menu_click', windowId: 7, slot: 14 }, h.ctx)).rejects.toThrow(/可能花费/);
  await expect(skillConnectedMenuAction(h.bot, { skill: 'menu_click', windowId: 7, slot: 48 }, h.ctx)).rejects.toThrow(/不在菜单区/);
  expect(h.raw.clickWindow).not.toHaveBeenCalled();
  await expect(skillConnectedMenuAction(h.bot, { skill: 'menu_click', windowId: 7, slot: 13 }, h.ctx)).resolves.toContain('点了菜单');
  expect(h.raw.clickWindow).toHaveBeenCalledTimes(1);
  expect(h.raw.clickWindow).toHaveBeenCalledWith(13, 0, 0);
  h.raw.currentWindow = h.menu;
  await expect(skillConnectedMenuAction(h.bot, { skill: 'menu_close', windowId: 7 }, h.ctx)).resolves.toContain('已关闭菜单 #7');
  h.raw.currentWindow = h.menu; h.abort();
  await expect(skillConnectedMenuAction(h.bot, { skill: 'menu_close', windowId: 7 }, h.ctx)).rejects.toThrow('aborted');
  expect(h.raw.currentWindow).toBe(h.menu);
});

it('closes the newly opened menu on cancellation and clears only its trade listeners', async () => {
  const h = fixture();
  h.raw.openEntity.mockImplementationOnce(async () => { h.raw.currentWindow = h.menu; h.abort(); return h.menu; });
  await expect(skillTrade(h.bot, { target: 'villager' }, h.ctx)).rejects.toThrow('aborted');
  expect(h.raw.currentWindow).toBeNull();
  expect(h.raw._client.listeners('trade_list')).toEqual([h.preserved]);
});

it('does not claim or close a pre-existing window when the entity interaction fails', async () => {
  const h = fixture(); h.raw.currentWindow = h.menu;
  h.raw.openEntity.mockRejectedValueOnce(new Error('interaction failed'));
  await expect(skillTrade(h.bot, { target: 'villager' }, h.ctx)).rejects.toThrow('没打开原版村民报价窗口');
  expect(h.raw.currentWindow).toBe(h.menu);
  expect(h.raw.closeWindow).not.toHaveBeenCalled();
  expect(h.raw._client.listeners('trade_list')).toEqual([h.preserved]);
});

function withShortcut() {
  const h = fixture();
  const slots: any[] = h.bot.inventory.slots;
  for (let i = 36; i < 45; ++i) slots[i] = { slot: i, name: 'dirt', count: 1 };
  slots[36] = { slot: 36, name: 'player_head', count: 1, customName: 'Quick access' };
  slots[37] = { slot: 37, name: 'bone', count: 1, components: [{type:'custom_data', data:{}}] };
  slots[38] = { slot: 38, name: 'stick', count: 1, nbt:{type:'compound',value:{}} };
  slots[41] = { slot: 41, name: 'bone', count: 2 };
  Object.assign(h.bot.inventory, { hotbarStart: 36 });
  const choose = vi.fn((i: number) => { h.bot.quickBarSlot = i; });
  Object.assign(h.bot, {quickBarSlot: 0, setQuickBarSlot: choose});
  Object.defineProperty(h.bot, 'heldItem', {get: () => slots[36 + h.bot.quickBarSlot!]});
  return { ...h, slots, choose };
}

it('prepares a vanilla merchant read without dispatching the currently held menu shortcut', async () => {
  const h = withShortcut();
  const call = skillTrade(h.bot, {target:'villager'}, h.ctx);
  await vi.advanceTimersByTimeAsync(10);
  await expect(call).resolves.toContain('未成交');
  expect(h.choose).toHaveBeenCalledWith(5);
  expect(h.raw.openEntity).toHaveBeenCalledOnce();
  expect(h.raw.clickWindow).not.toHaveBeenCalled();
  expect(h.bot.heldItem).toBe(h.slots[41]);
  expect(h.slots[36].name).toBe('player_head');
});

it.each(['no-slot','missed-selection','cursor','window'] as const)('blocks a risky merchant read before opening any window on %s', async mode => {
  const h = withShortcut();
  if (mode === 'no-slot') h.slots[41].customName = 'Quick access';
  if (mode === 'missed-selection') h.choose.mockImplementation(() => {});
  if (mode === 'cursor') h.raw.inventory = Object.assign(h.raw.inventory, { selectedItem: h.slots[41] });
  if (mode === 'window') h.raw.currentWindow = h.menu;
  await expect(skillTrade(h.bot, {target:'villager'}, h.ctx)).rejects.toMatchObject({code: 'interaction-hand-unavailable'});
  expect(h.raw.openEntity).not.toHaveBeenCalled();
  expect(h.raw.clickWindow).not.toHaveBeenCalled();
  expect(h.raw._client.listeners('trade_list')).toEqual([h.preserved]);
});

it.each(['changed-hand','despawned','interrupted'] as const)('rechecks the selected stack and live target on %s', async mode => {
  const h = withShortcut();
  h.choose.mockImplementation(index => {
    h.bot.quickBarSlot = index;
    if (mode === 'changed-hand') h.slots[41].customName = 'Changed';
    if (mode === 'despawned') h.entity.isValid = false;
    if (mode === 'interrupted') h.abort();
  });
  await expect(skillTrade(h.bot, {target:'villager'}, h.ctx)).rejects.toThrow();
  expect(h.raw.openEntity).not.toHaveBeenCalled();
  expect(h.raw.clickWindow).not.toHaveBeenCalled();
  expect(h.raw._client.listeners('trade_list')).toEqual([h.preserved]);
});

it('leaves a normal trading hand alone', async () => {
  const h = withShortcut();
  h.slots[36] = { slot: 36, name: 'emerald', count: 1 };
  await expect(skillTrade(h.bot, {target:'villager'}, h.ctx)).resolves.toContain('未成交');
  expect(h.choose).not.toHaveBeenCalled();
  expect(h.raw.openEntity).toHaveBeenCalledOnce();
});

it('keeps native merchant quotation behavior and closes its completed read window', async () => {
  const h = fixture('minecraft:merchant');
  setTimeout(() => { h.menu.trades = [{ inputItem1: { name: 'emerald', count: 1 }, hasItem2: false,
    outputItem: { name: 'arrow', count: 16 }, tradeDisabled: false, nbTradeUses: 0, maximumNbTradeUses: 12 }];
    h.menu.emit('ready'); }, 1);
  const result = skillTrade(h.bot, { target: 'villager' }, h.ctx);
  await vi.advanceTimersByTimeAsync(10);
  expect(await result).toContain('报价:1号');
  expect(h.raw.currentWindow).toBeNull();
  expect(h.raw._client.listeners('trade_list')).toEqual([h.preserved]);
});

function sale(outcome:'debit-credit'|'no-delta'|'window-changed'|'unconfirmed') {
  const h=fixture('minecraft:merchant');
  const recordObservation=vi.fn(), partial=vi.fn();
  Object.assign(h.entity, {metadata:[{villagerProfession:5}]});
  const items=[{name:'wheat',count:19}];
  const payment=vi.fn(async () => {
    if(outcome==='unconfirmed') throw new Error('close during confirmation');
    if(outcome==='debit-credit') {
      items[0].count=4;
      items.push({name:'emerald',count:1});
    }
  });
  Object.assign(h.raw.inventory,{items:()=>items});
  setTimeout(()=>{
    Object.assign(h.menu,{trades:[{inputItem1:{name:'wheat',count:20}, realPrice:15,hasItem2:false,
      outputItem:{name:'emerald',count:1}, tradeDisabled:false,nbTradeUses:2,maximumNbTradeUses:12}],trade:payment});
    if(outcome==='window-changed') h.raw.currentWindow = {...h.menu};
    h.menu.emit('ready');
  },1);
  const result=skillTrade(h.bot,{target:'villager',index:1,item:'wheat'},Object.assign(h.ctx,{recordObservation,partial}));
  return {h,result,payment,recordObservation,partial};
}

it('projects a settled profession sale only after the matching native window closes and the bag changes',async()=>{
  const h=sale('debit-credit');
  await vi.advanceTimersByTimeAsync(300);
  expect(await h.result).toContain('成交 1 次');
  expect(h.recordObservation).toHaveBeenCalledWith(expect.objectContaining({kind:'merchant-trade',profession:'农民',
    offer:1,matched:true,tradeSubmitted:true,inputs:[{item:'wheat',count:15}],output:{item:'emerald',count:1}}));
  expect(h.h.raw.currentWindow).toBeNull();
  expect(h.payment).toHaveBeenCalledOnce();
  expect(h.partial).not.toHaveBeenCalled();
});

it.each(['unconfirmed','no-delta'] as const)('keeps %s as an uncertain payment, with no blind retry',async outcome=>{
  const h=sale(outcome);
  await vi.advanceTimersByTimeAsync(300);
  expect(await h.result).toMatch(/先.*[背库]/);
  expect(h.payment).toHaveBeenCalledOnce();
  expect(h.partial).toHaveBeenCalledOnce();
  expect(h.recordObservation).toHaveBeenCalledWith(expect.objectContaining({matched:false}));
});

it('rejects a replacement screen even when its id is reused before spending',async()=>{
  const h=sale('window-changed');
  const caught=expect(h.result).rejects.toThrow('未付款');
  await vi.advanceTimersByTimeAsync(300);
  await caught;
  expect(h.payment).not.toHaveBeenCalled();
  expect(h.h.raw.currentWindow?.id).toBe(h.h.menu.id);
  expect(h.recordObservation).not.toHaveBeenCalled();
});
