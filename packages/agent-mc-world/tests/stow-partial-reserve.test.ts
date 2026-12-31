import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { Vec3 } from 'vec3';
import { fixtureTerrain } from './fixture-terrain.ts';
import { expect, it, vi } from 'vitest';
import { installWorldIdentity } from '../core/world-scope.ts';
import { rememberWindow, refreshObservedWindow } from '../core/containers.ts';
import { ChestBook } from '../core/chests.ts';
import { skillMenuClick } from '../core/skills-menu.ts';
import { planStowTransfer } from '../core/inventory-transfer.ts';
import { skillUse } from '../core/skills-interact.ts';
import { skillStow, skillTake } from '../core/skills-container.ts';
import { precheckStep } from '../core/precheck.ts';
import { storageSelectorHint } from '../core/inventory.ts';
import { skillOrganize } from '../core/skills-organize.ts';
import { installInventoryClickSync, inventoryClickState } from '../core/inventory-click-sync.ts';
import { installInventoryWindowSyncGuard } from '../core/inventory-window-sync.ts';

const mf = createRequire(createRequire(import.meta.url).resolve('mineflayer'));

// Actual Mineflayer deposit/close, complete native slot/cursor acknowledgements,
// and production stow/organize. Only server packets and nearby chests are fake.
function rig(capacity = 44, version = '1.21.1') {
  const cursorOnClose:string[]=[];
  const registry = mf('prismarine-registry')(version), Item = mf('prismarine-item')(registry);
  const notes: any[] = [], opens: number[] = [], deposits: number[][] = [];
  let stateId = 0, windowId = 0;
  const item = (name: string, count: number) => new Item(registry.itemsByName[name].id, count);
  const full = (win: any) => client.emit('window_items', { windowId: win.id, stateId: ++stateId,
    items: win.slots.map((it: any) => Item.toNotch(it)), carriedItem: Item.toNotch(win.selectedItem) });
  const client = Object.assign(new EventEmitter(), { write(name: string, packet: any) {
    if (name !== 'window_click') return;
    queueMicrotask(() => {
      const win = bot.currentWindow;
      assert.equal(win?.id, packet.windowId);
      full(win);
    });
  } });
  const bot: any = Object.assign(new EventEmitter(), { registry, version, _client: client,
    QUICK_BAR_START: 36, supportFeature: (name: string) => registry.supportFeature(name),
    entity: { id: 1, position: new Vec3(0, 64, 0) }, game: { dimension: 'overworld' },
    blockAt: fixtureTerrain(registry, [[new Vec3(1, 64, 0), 'chest'], [new Vec3(2, 64, 0), 'chest']]),
    findBlocks: () => [new Vec3(1, 64, 0), new Vec3(2, 64, 0)],
  });
  mf('mineflayer/lib/plugins/inventory.js')(bot, { hideErrors: true });
  installInventoryWindowSyncGuard(bot); installInventoryClickSync(bot);
  bot.inventory.updateSlot(9, item('wheat_seeds', 64));
  bot.inventory.updateSlot(10, item('wheat_seeds', 64));
  bot.inventory.updateSlot(11, item('wheat_seeds', 2));
  full(bot.inventory);
  const stock = () => bot.inventory.items().filter((it: any) => it.name === 'wheat_seeds')
    .reduce((n: number, it: any) => n + it.count, 0);
  bot.openContainer = async (block: any) => {
    const prior = bot.inventory.slots.slice(bot.inventory.inventoryStart, bot.inventory.inventoryEnd);
    client.emit('open_window', { windowId: ++windowId, inventoryType: 2, windowTitle: '{"text":"Chest"}' });
    const win = bot.currentWindow;
    prior.forEach((it: any, i: number) => win.updateSlot(win.inventoryStart + i, it));
    if (block.position.x === 1) {
      for (let i = 0; i < win.inventoryStart; i++) win.updateSlot(i, item('cobblestone', 64));
      win.updateSlot(0, item('wheat_seeds', 64 - capacity));
    }
    full(win); opens.push(block.position.x);
    const deposit = win.deposit.bind(win), close = win.close.bind(win);
    win.deposit = async (...args: any[]) => { deposits.push([block.position.x, args[2]]); return deposit(...args); };
    win.close = () => {
      // A full destination can leave a cursor remainder. The fake server returns
      // it on close and acknowledges all slots; the fixture never loses items.
      const held = win.selectedItem;
      if (held) {
        cursorOnClose.push(held.name);
        let left = held.count;
        for (let slot = win.inventoryStart; slot < win.inventoryEnd && left; slot++) {
          const stack = win.slots[slot];
          if (stack && (stack.type !== held.type || stack.count >= stack.stackSize)) continue;
          const n = Math.min(left, stack ? stack.stackSize - stack.count : held.stackSize);
          win.updateSlot(slot, item(held.name, (stack?.count ?? 0) + n)); left -= n;
        }
        assert.equal(left, 0); win.selectedItem = null; full(win);
      }
      close();
    };
    return win;
  };
  const controller = new AbortController();
  const ctx: any = { taskId: 'partial-stow', aborted: () => false, signal: controller.signal,
    diag: { write: (note: any) => notes.push(note) } };
  return { bot, ctx, stock, notes, opens, deposits, cursorOnClose, full };
}

function mixedFish(version: string) {
  const r = rig(44,version);
  const { bot } = r;
  const Item = mf('prismarine-item')(bot.registry);
  const fish = (n:number, label?:string) => {
    const item = new Item(bot.registry.itemsByName.cod.id,n);
    if (!label) return item;
    return Item.fromNotch({...Item.toNotch(item),addedComponentCount:1,removedComponentCount:0,removeComponents:[],
      components:[{type:'custom_name',data:{type:'compound',value:{text:{type:'string',value:label}}}}]});
  };
  function stock(items:any[]) {
    return items.filter(s=>s.name==='cod').reduce((a,s)=>{
      a[s.components?.length ? 1 : 0] += s.count;
      return a;
    },[0,0]);
  }
  r.ctx.materialFloor = (name:string) => name==='cod' ? 3 : 0;
  r.ctx.transferRule = () => ({item:'cod',need:3,mainOnly:true,accepts:(it:any)=>!it.components?.length});
  return {...r,fish,stock};
}

it.each(['1.21.1','1.21.11'])('stows six variant stacks without losing the two eligible units on %s',async version=>{
  const {bot,ctx,full,fish,stock,cursorOnClose}=mixedFish(version);
  bot.inventory.updateSlot(10,fish(1,'first'));
  bot.inventory.updateSlot(16,fish(2));
  for (const i of [17,19,23,28,31,35]) bot.inventory.updateSlot(i,fish(1,'v'+i));
  full(bot.inventory);
  expect(stock(bot.inventory.items())).toEqual([2,7]);
  const win=await bot.openContainer({position:new Vec3(2,64,0)});
  await skillStow(bot,{skill:'stow',item:'cod',count:6,into:'open'},ctx);
  expect(stock(win.containerItems())).toEqual([0,6]);
  expect(stock(win.items())).toEqual([2,1]);
  expect(cursorOnClose).toEqual([]);
  expect(win.selectedItem).toBeNull();
});

it.each(['1.21.1','1.21.11'])('withdraws only eligible stacks despite earlier equal IDs in the %s window',async version=>{
  const {bot,ctx,fish,full,stock}=mixedFish(version);
  const win=await bot.openContainer({position:new Vec3(2,64,0)});
  win.updateSlot(0,fish(1,'first'));
  win.updateSlot(1,fish(2));
  full(win);
  await skillTake(bot,{skill:'take',item:'cod',count:2,from:'open'},ctx);
  expect(stock(win.containerItems())).toEqual([0,1]);
  expect(stock(win.items())).toEqual([2,0]);
  expect(win.selectedItem).toBeNull();
});

it.each(['1.21.1','1.21.11'])('does not use the hotbar as proof of sufficient main stock on %s',async version=>{
  const {bot,ctx,fish,full,stock}=mixedFish(version);
  bot.inventory.updateSlot(16,fish(3));
  bot.inventory.updateSlot(36,fish(3));
  full(bot.inventory);
  await skillStow(bot,{skill:'stow',item:'cod',count:3,at:[2,64,0]},ctx);
  expect(stock(bot.inventory.items())).toEqual([3,0]);
  expect(bot.inventory.slots[16]?.count).toBe(3);
  expect(bot.inventory.slots[36]).toBeNull();
});

it.each(['1.21.1','1.21.11'])('withdraws the qualified slot from a named %s chest',async version=>{
  const {bot,ctx,fish,full,stock}=mixedFish(version);
  const open=bot.openContainer;
  bot.openContainer=async (block:any)=>{
    const win=await open(block);
    win.updateSlot(0,fish(1,'first'));
    win.updateSlot(1,fish(2));
    full(win);
    return win;
  };
  await skillTake(bot,{skill:'take',item:'cod',count:2,at:[2,64,0]},ctx);
  expect(stock(bot.inventory.items())).toEqual([2,0]);
});

it.each(['1.21.1','1.21.11'])('keeps a live qualifying reserve in the %s direct stow lane',async version=>{
  const {bot,ctx,fish,full,stock,cursorOnClose}=mixedFish(version);
  bot.inventory.updateSlot(12,fish(3));
  for (const i of [18,19,20]) bot.inventory.updateSlot(i,fish(1,'v'+i));
  full(bot.inventory);
  await skillStow(bot,{skill:'stow',item:'cod',count:3,at:[2,64,0]},ctx);
  expect(stock(bot.inventory.items())).toEqual([3,0]);
  expect(cursorOnClose).toEqual([]);
});

it.each(['stow', 'organize'] as const)('preserves the explicit reserve through %s after a partially committed full destination', async mode => {
  const r = rig();
  const text = mode === 'organize'
    ? await skillOrganize(r.bot, { skill: 'organize', rules: [{ item: 'wheat_seeds', keep: 32, action: 'stow' }] }, r.ctx)
    : await skillStow(r.bot, { skill: 'stow', item: 'wheat_seeds', count: 98 }, r.ctx);
  expect(r.stock()).toBe(32);
  expect(r.opens).toEqual([1, 2]);
  expect(r.deposits[0]).toEqual([1, 44]);
  expect(r.cursorOnClose).toEqual([]);
  expect(r.deposits.filter(([chest]) => chest === 2).reduce((sum, [, count]) => sum + count, 0)).toBe(54);
  expect(r.notes.filter(n => n.event === 'stow-done').map(n => n.data))
    .toMatchObject([{ deposited: 44, confirmed: 44, chestDelta: 44, status: 'confirmed' },
      { deposited: 54, confirmed: 54, chestDelta: 54, status: 'confirmed' }]);
  expect(text).toContain('共存进小麦种子×98');
  expect(r.bot.inventory.selectedItem).toBeNull();
  expect(inventoryClickState(r.bot).phase).toBe('ready');
});

it.each(['1.21.1', '1.21.11'])('distinguishes a short request from real remaining stock on %s', async version => {
  const r = rig(48, version);
  const Item = mf('prismarine-item')(r.bot.registry);
  r.bot.inventory.updateSlot(9, new Item(r.bot.registry.itemsByName.wheat_seeds.id, 45));
  r.bot.inventory.updateSlot(10, null);
  r.bot.inventory.updateSlot(11, null);
  r.ctx.partial = vi.fn();
  r.ctx.recordDecision = vi.fn();
  const text = await skillStow(r.bot, { skill:'stow', item:'wheat_seeds', count:64, at:[1,64,0] }, r.ctx);
  expect(r.stock()).toBe(0);
  expect(r.ctx.recordDecision).toHaveBeenCalledWith(expect.objectContaining({
    status:'partial', completed:45, remaining:19, retryable:false,
  }));
  expect(r.ctx.partial).toHaveBeenCalledWith(expect.stringMatching(/请求差额 19.*随身匹配余量 0/));
  expect(text).toContain('随身匹配余量 0');
  expect(r.opens).toEqual([1]);
});

it.each(['1.21.1', '1.21.11'])('reconciles a partial stow in an already open window on %s', async version => {
  const r = rig(44, version);
  await r.bot.openContainer({ position: new Vec3(2, 64, 0) });
  r.ctx.partial = vi.fn();
  r.ctx.recordDecision = vi.fn();
  const text = await skillStow(r.bot, { skill:'stow', item:'wheat_seeds', count:140, into:'open' }, r.ctx);
  expect(r.stock()).toBe(0);
  expect(r.ctx.recordDecision).toHaveBeenCalledWith(expect.objectContaining({
    status:'partial', completed:130, remaining:10, retryable:false,
  }));
  expect(r.ctx.partial).toHaveBeenCalledWith(expect.stringMatching(/请求差额 10.*随身匹配余量 0/));
  expect(text).toContain('随身匹配余量 0');
  expect(r.opens).toEqual([2]);
});

it('retains a partial receipt with a single explicitly selected full chest', async () => {
  const r = rig();
  r.ctx.partial = vi.fn();
  r.ctx.recordDecision = vi.fn();
  const text = await skillStow(r.bot, { skill: 'stow', item: 'wheat_seeds', count: 98, at: [1, 64, 0] }, r.ctx);
  expect(r.ctx.partial).toHaveBeenCalledOnce();
  expect(r.ctx.recordDecision).toHaveBeenCalledWith(expect.objectContaining({
    status: 'partial', unit: 'items', completed: 44, remaining: 54, retryable: false,
  }));
  expect(r.stock()).toBe(86);
  expect(r.ctx.partial).toHaveBeenCalledWith(expect.stringMatching(/请求差额 54.*随身匹配余量 86/));
  expect(r.opens).toEqual([1]);
  expect(text).toContain('小麦种子×44');
  expect(text).toContain('剩下的没存进去');
  expect(r.notes.find(n => n.event === 'stow-done').data).toMatchObject({ deposited: 44, confirmed: 44 });
});

it('can continue past a completely full chest without inventing a partial transfer', async () => {
  const r = rig(0);
  const text = await skillStow(r.bot, { skill: 'stow', item: 'wheat_seeds', count: 98 }, r.ctx);
  expect(text.slice(0,88)).toContain('实际存入1处：[2,64,0]×98');
  expect(text).not.toContain('分 2 口箱子');
  expect(text.indexOf('[2,64,0]')).toBeLessThan(text.indexOf('(1, 64, 0)'));
  expect(r.stock()).toBe(32);
  expect(r.notes.find(n => n.event === 'stow-none').data).toMatchObject({ deposited: 0, confirmed: 0, chestDelta: 0 });
});

it('counts the two compatible chests as one verified transfer, not two full successes', async () => {
  const r = rig();
  r.ctx.partial = vi.fn();
  r.ctx.recordDecision = vi.fn();
  const text = await skillStow(r.bot, { skill: 'stow', item: 'wheat_seeds', count: 98 }, r.ctx);
  expect(text.slice(0,88)).toContain('实际存入2处：[1,64,0]×44、[2,64,0]×54');
  expect(r.ctx.partial).not.toHaveBeenCalled();
  expect(r.ctx.recordDecision).toHaveBeenCalledOnce();
  expect(r.ctx.recordDecision).toHaveBeenCalledWith(expect.objectContaining({
    status: 'completed', unit: 'items', completed: 98, remaining: 0,
  }));
});


it('names the confirmed destination before a long failed access message in the short task receipt', async () => {
  const r = rig(0);
  const open = r.bot.openContainer;
  r.bot.openContainer = async (b: any) => {
    if (b.position.x === 1) throw new Error('unavailable first window ' + 'x'.repeat(180));
    return open(b);
  };
  const text = await skillStow(r.bot, { skill: 'stow', item: 'wheat_seeds', count: 98 }, r.ctx);
  expect(text.slice(0,100)).toContain('实际存入1处：[2,64,0]×98');
  expect(text).toContain('unavailable first window');
  expect(r.stock()).toBe(32);
  expect(r.opens).toEqual([2]);
});

it('does not attribute a child transfer to an entire organization plan', async () => {
  const r = rig();
  r.ctx.recordDecision = vi.fn();
  await skillOrganize(r.bot, { skill: 'organize', rules: [{ item: 'wheat_seeds', keep: 32, action: 'stow' }] }, r.ctx);
  expect(r.ctx.recordDecision).not.toHaveBeenCalledWith(expect.objectContaining({ unit:'items', completed:98 }));
});

it('stops without opening a second chest when the returned bag disagrees with the transfer', async () => {
  const r = rig(), open = r.bot.openContainer;
  r.bot.openContainer = async (block: unknown) => {
    const win = await open(block), close = win.close;
    win.close = () => {
      close();
      const Item = mf('prismarine-item')(r.bot.registry);
      // 44 moved in the open chest but a net loss of only 43 in the returned bag.
      r.bot.inventory.updateSlot(25, new Item(r.bot.registry.itemsByName.wheat_seeds.id, 1));
    };
    return win;
  };
  await expect(skillStow(r.bot, { skill: 'stow', item: 'wheat_seeds', count: 98 }, r.ctx))
    .rejects.toMatchObject({ code: 'container-transfer-unconfirmed',
      decision: { status:'unknown', completed:null, remaining:null, unit:'items', retryable:false } });
  expect(r.opens).toEqual([1]);
  expect(r.stock()).toBe(87);
});

it.each(['1.21.1','1.21.11'])('leaves the source slot alone when a %s chest has no destination',async version=>{
  const r=rig(0,version);
  const job=skillStow(r.bot,{skill:'stow',item:'wheat_seeds',count:3,at:[1,64,0]},r.ctx);
  await expect(job).rejects.toThrow(/空格|空位|已满/);
  expect(r.opens).toEqual([1]);
  expect(r.deposits).toEqual([]);
  expect(r.cursorOnClose).toEqual([]);
  expect(r.stock()).toBe(130);
  expect(r.bot.inventory.selectedItem).toBeNull();
});

it('checks each new destination in a shared window and still permits a later compatible stack',async()=>{
  const r=rig(2),open=r.bot.openContainer;
  const Item=mf('prismarine-item')(r.bot.registry);
  const item=(name:string,count:number)=>new Item(r.bot.registry.itemsByName[name].id,count);
  r.bot.inventory.updateSlot(12,item('cooked_chicken',3));
  r.bot.inventory.updateSlot(13,item('cooked_cod',2));
  r.bot.openContainer=async(block:unknown)=>{
    const win=await open(block);
    win.updateSlot(1,item('cooked_cod',62));
    return win;
  };
  const steps=['wheat_seeds','cooked_chicken','cooked_cod'].map((item,i)=>({skill:'stow' as const,
    item,count:i===1?3:2,at:[1,64,0] as [number,number,number]}));
  const absorb=vi.fn();
  r.ctx.batch={index:0,steps,absorb};
  await skillStow(r.bot,steps[0]!,r.ctx);
  expect(r.opens).toEqual([1]);
  expect(r.cursorOnClose).toEqual([]);
  expect(r.deposits).toEqual([[1,2],[1,2]]);
  expect(r.notes.filter(e=>e.event.startsWith('stow-')).map(e=>[e.data.item,e.data.deposited]))
    .toEqual([['wheat_seeds',2],['cooked_chicken',0],['cooked_cod',2]]);
  expect(r.bot.inventory.items().filter((i:any)=>i.name==='cooked_chicken')).toMatchObject([{count:3}]);
  expect(r.bot.inventory.items().some((i:any)=>i.name==='cooked_cod')).toBe(false);
  expect(r.stock()).toBe(128);
});

it('accounts for stack patches and never treats a different variant or a player slot as free space', () => {
  const source = { name: 'paper', type: 5, count: 8, stackSize: 64,
    components: [{ type: 'minecraft:max_stack_size', data: 8 }] };
  const named = { ...source, count: 1, nbt: { name: 'keep' } };
  const slots = [named, { ...source, count: 6 }, null];
  expect(planStowTransfer({ slots, inventoryStart: 2 }, source, 8)).toMatchObject({ count: 2, exact: true });
  expect(planStowTransfer({ slots, inventoryStart: 1 }, source, 8).count).toBe(0);
  expect(planStowTransfer({ slots, inventoryStart: 3, selectedItem: named }, source, 8).count).toBe(0);
});

it('still accounts for a partial server transfer if the last free slot fills after preflight', async () => {
  const r = rig(), open = r.bot.openContainer;
  r.bot.openContainer = async (block: unknown) => {
    const win = await open(block);
    if (win.id === 1) {
      const deposit = win.deposit.bind(win), other = win.slots[1];
      win.updateSlot(1, null);
      win.deposit = async (...args: unknown[]) => {
        win.updateSlot(1, other);
        return deposit(...args);
      };
    }
    return win;
  };
  await skillStow(r.bot, { skill: 'stow', item: 'wheat_seeds', count: 98 }, r.ctx);
  expect(r.deposits[0]).toEqual([1, 64]);
  expect(r.notes.filter(n => n.event === 'stow-done').map(n => n.data))
    .toMatchObject([{ confirmed: 44 }, { confirmed: 54 }]);
  expect(r.stock()).toBe(32);
});

async function loadedChest(version: string) {
  const r = rig(44, version), pos = { x: 1, y: 64, z: 0 };
  const book = new ChestBook(null).forRealm('test/shard');
  r.ctx.chests = book;
  const win = await r.bot.openContainer({ position: pos });
  const Item = mf('prismarine-item')(r.bot.registry);
  win.updateSlot(5, new Item(r.bot.registry.itemsByName.feather.id, 1));
  rememberWindow(r.bot, r.ctx, pos, 'chest', win);
  const count = () => book.latestContents('overworld', pos)?.items.find(it => it.name === 'feather')?.count ?? 0;
  expect(count()).toBe(1);
  return { r, pos, book, win, count };
}

it.each(['1.21.1', '1.21.11'])('refreshes only the observed %s chest after a menu withdrawal', async version => {
  const { r, win, count } = await loadedChest(version);
  await skillMenuClick(r.bot, { skill: 'menu_click', slot: 5 }, r.ctx);
  expect(win.selectedItem?.name).toBe('feather');
  expect(count()).toBe(0);
  // A cursor is not a personal inventory receipt.
  expect(r.bot.inventory.items().some((i: any) => i.name === 'feather')).toBe(false);
  win.close();
  expect(r.bot.inventory.items().find((i: any) => i.name === 'feather')?.count).toBe(1);
  expect(count()).toBe(0);
}, 10000);

it('never charges the prior chest for a replacement window, even with the same numeric id', async () => {
  const { r, win, count } = await loadedChest('1.21.11');
  const replacement = Object.assign(Object.create(Object.getPrototypeOf(win)), win);
  replacement.slots = win.slots.slice();
  replacement.slots[5] = null;
  r.bot.currentWindow = replacement;
  expect(refreshObservedWindow(r.bot, replacement)).toBeUndefined();
  expect(refreshObservedWindow(r.bot, win)).toBeUndefined();
  expect(count()).toBe(1);
});

it('rejects a stale physical window after a native world switch with the same dimension type', async () => {
  const { r, win, pos, count } = await loadedChest('1.21.11');
  installWorldIdentity(r.bot);
  const native = (event: string, name: string) => r.bot._client.emit(event, { worldState: { name, dimension: 0, gamemode: 0 } });
  native('login', 'test:hill');
  rememberWindow(r.bot, r.ctx, pos, 'chest', win);
  native('respawn', 'test:lake');
  // Simulate an adapter retaining a stale reference across a same-type respawn.
  r.bot.currentWindow = win;
  await expect(skillMenuClick(r.bot, { skill: 'menu_click', slot: 5 }, r.ctx)).rejects.toThrow(/窗口.*失效|世界.*变化/);
  expect(win.slots[5]?.name).toBe('feather');
  expect(count()).toBe(1);
}, 10000);

it.each(['1.21.1','1.21.11'])('preserves copyable chest IDs and distinguishes a wrong ID from a shortage (%s)', async version => {
  const {bot,ctx,opens} = rig(0,version);
  bot.entities = {};
  const pos = {x:1,y:64,z:0};
  const book = new ChestBook(null).forRealm('test/shard');
  ctx.chests = book;
  const Item = mf('prismarine-item')(bot.registry);
  const open = bot.openContainer;
  bot.openContainer = async (block: any) => {
    const win = await open(block);
    for (let i = 0; i < win.inventoryStart; i++) win.updateSlot(i, null);
    if (block.position.x === 1) {
      win.updateSlot(0, new Item(bot.registry.itemsByName.cooked_beef.id, 5));
      win.updateSlot(1, new Item(bot.registry.itemsByName.cod.id, 2));
    }
    return win;
  };
  const win = await bot.openContainer({position:pos});
  const line = rememberWindow(bot,ctx,pos,'chest',win);
  expect(line).toContain('牛排(cooked_beef)×5');
  expect(line).toContain('(cod)×2');
  win.close();
  const remaining = () => book.latestContents('overworld',pos)?.items.find(i => i.name === 'cooked_beef')?.count;
  const qty = () => bot.inventory.items().find((it: any) => it.name === 'cooked_beef')?.count ?? 0;
  const deps = {resolve:()=>null,blockAt:()=>null,chests:book} as any;
  const typo = {skill:'take',item:'beef_cooked',count:3} as const;
  expect(precheckStep(bot,typo,deps)).toMatchObject({level:'soft',text:expect.stringContaining('cooked_beef')});
  expect(precheckStep(bot,{...typo,skill:'stow'},deps)).toMatchObject({level:'hard',text:expect.stringContaining('cooked_beef')});
  expect(opens).toEqual([1]);
  await expect(skillTake(bot,typo,ctx)).rejects.toThrow('cooked_beef');
  const menu = await bot.openContainer({position:pos});
  const invalid = await skillTake(bot,{...typo,from:'open'},ctx).catch((e: Error) => e);
  expect(invalid).toBeInstanceOf(Error);
  expect((invalid as Error).message).toContain('cooked_beef');
  expect((invalid as Error).message).not.toContain('包里已有该物品×0');
  if (bot.currentWindow === menu) menu.close();
  expect(qty()).toBe(0);
  expect(remaining()).toBe(5);
  expect(bot.currentWindow).toBeNull();
  await skillTake(bot,{...typo,item:'cooked_beef'},ctx);
  expect(qty()).toBe(3);
  expect(remaining()).toBe(2);
});

it('does not redirect an exact selection, suffix family, mod ID, block, or ambiguous transposition', () => {
  const withIds = (...names: string[]) => ({
    registry: { itemsByName:Object.fromEntries(names.map(name=>[name,{}])), blocksByName:{stone_wall:{}} },
  }) as any;
  const bot = withIds('cooked_beef','wall_stone','red_wool','wool_red','small_red_wool',
    'red_oak_log','oak_red_log','dark_oak_fence','fence_oak','spruce_boat','oak_fence');
  for (const key of ['cooked_beef','mod:beef_cooked','stone_wall','red_wool','log_red_oak','minecraft:oak_fence','']) {
    expect(storageSelectorHint(bot,key)).toBe('');
  }
  expect(storageSelectorHint(withIds('oak_fence','oak_dark_fence','fence_dark'),'dark_fence')).toBe('');
  expect(storageSelectorHint(withIds('red_carpet','red_red_carpet'),'red_carpet')).toBe('');
  expect(storageSelectorHint({} as any,'beef_cooked')).toBe('');
  expect(storageSelectorHint(bot,'minecraft:boat_spruce')).toContain('spruce_boat');
});

// Full window_items acknowledgements can update the player slots before the
// next deposit. Every step still compares against the same opening balance.
for (const version of ['1.21.1', '1.21.11']) {
  it.each([
    { carried: 108, second: 44, balance: 0, remaining: 1 },
    { carried: 127, second: 45, balance: 18, remaining: 0 },
  ])('reconciles repeated stacks in one '+version+' window (carried $carried)', async ({ carried, second, balance, remaining }) => {
    const r = rig(44, version), Item = mf('prismarine-item')(r.bot.registry);
    const seeds = (n: number) => new Item(r.bot.registry.itemsByName.wheat_seeds.id, n);
    r.bot.inventory.updateSlot(10, seeds(carried - 64));
    r.bot.inventory.updateSlot(11, null);
    const steps = [64, 45].map(count => ({
      skill: 'stow' as const, at: [2,64,0] as [number,number,number], item: 'wheat_seeds', count,
    }));
    const absorb = vi.fn();
    r.ctx.batch = { index: 0, steps, absorb };
    const first = await skillStow(r.bot, steps[0]!, r.ctx);
    expect(r.opens).toEqual([2]);
    expect(r.deposits).toEqual([[2,64],[2,second]]);
    expect(r.stock()).toBe(balance);
    expect(r.notes.filter(n => n.event === 'stow-done').map(n => n.data)).toMatchObject([
      { confirmed: 64, windowTotal: 64 + second, windowMoved: 64 + second },
      { confirmed: second, windowTotal: 64 + second, windowMoved: 64 + second },
    ]);
    expect(r.cursorOnClose).toEqual([]);
    expect(absorb).toHaveBeenCalledTimes(1);
    expect(absorb).toHaveBeenCalledWith(1, expect.any(String), true, expect.objectContaining({
      status: remaining ? 'partial' : 'completed', completed: second, remaining, retryable: false,
    }));
    const text = absorb.mock.calls[0]![1] as string;
    expect(first + text).not.toContain('本次开窗合计');
    if (remaining) expect(text.slice(0, 119)).toMatch(/请求存入 45.*已确认 44.*请求差额 1.*随身匹配余量 0/);
    else expect(text).not.toContain('请求差额');
  });
}

it('keeps a short same-window transfer unconfirmed when the player balance changes again on close', async () => {
  const r = rig(), open = r.bot.openContainer;
  r.bot.openContainer = async (block: unknown) => {
    const win = await open(block), close = win.close;
    win.close = () => {
      close();
      const Item = mf('prismarine-item')(r.bot.registry);
      r.bot.inventory.updateSlot(25, new Item(r.bot.registry.itemsByName.wheat_seeds.id, 1));
    };
    return win;
  };
  const steps = [64, 64, 12].map(count => ({
    skill: 'stow' as const, at: [2,64,0] as [number,number,number], item: 'wheat_seeds', count,
  }));
  const absorb = vi.fn();
  r.ctx.batch = { index: 0, steps, absorb };
  await expect(skillStow(r.bot, steps[0]!, r.ctx)).rejects.toMatchObject({code:'container-transfer-unconfirmed'});
  expect(r.stock()).toBe(1);
  expect(r.opens).toEqual([2]);
  expect(absorb).toHaveBeenCalledTimes(2);
  for (const [,text,,decision] of absorb.mock.calls) {
    expect(decision).toMatchObject({status:'unknown',completed:null,remaining:null,retryable:false});
    expect(text.slice(0,119)).toContain('待核实');
    expect(text).not.toContain('随身匹配余量');
  }
});

it('does not blame a full chest when an earlier click exhausted shared slots', async () => {
  const r = rig();
  r.bot.inventory.updateSlot(10, null);
  r.bot.inventory.updateSlot(11, null);
  const steps = [64, 4].map(count => ({
    skill: 'stow' as const, at: [2,64,0] as [number,number,number], item: 'wheat_seeds', count,
  }));
  const absorb = vi.fn();
  r.ctx.batch = { index: 0, steps, absorb };
  await skillStow(r.bot, steps[0]!, r.ctx);
  expect(r.deposits).toEqual([[2, 64]]);
  expect(r.stock()).toBe(0);
  expect(absorb).toHaveBeenCalledWith(1, expect.stringContaining('已无匹配物品'), false);
  expect(absorb.mock.calls[0]![1]).not.toContain('箱子满');
});

it.each(['1.21.1','1.21.11'])('distinguishes an inspected chest from an open transfer on %s',async version=>{
  const {bot,ctx,stock,deposits}=rig(44,version);
  bot.entity.position=new Vec3(0.5,64,0.5);
  bot.entity.eyeHeight=1.62;
  bot.entity.height=1.8;
  bot.entity.onGround=true;
  bot.entity.velocity=new Vec3(0,0,0);
  bot.entities={};
  bot.lookAt=async()=>{};
  bot.activateBlock=async (block:any)=>{await bot.openContainer(block);};
  ctx.chests=new ChestBook(null).forRealm('test/shard');
  const open={skill:'use' as const,at:[1,64,0] as [number,number,number]};
  const start=stock();
  const peek=await skillUse(bot,open,ctx);
  expect(peek).toContain('自动关窗');
  expect(peek).toContain('take 或 stow，at:[1,64,0]');
  expect(peek).toContain('箱里:');
  expect(bot.currentWindow).toBeFalsy();
  expect(stock()).toBe(start);
  expect(deposits).toHaveLength(0);
  const holdWindow=vi.fn();
  const handed=await skillUse(bot,open,{...ctx,holdWindow,batch:{index:0,steps:[open,{skill:'take',from:'open',item:'wheat_seeds',count:1}]}});
  expect(handed).not.toContain('自动关窗');
  expect(bot.currentWindow).toBeTruthy();
  expect(holdWindow).toHaveBeenCalledWith(bot.currentWindow);
  bot.currentWindow.close();
});

it.each(['1.21.1','1.21.11'])('keeps %s prior stock out of the transfer receipt and records it separately',async version=>{
  const r=rig(44,version),onDeposit=vi.fn();
  r.ctx.chests=new ChestBook(null).forRealm('fixture',undefined,onDeposit);
  const text=await skillStow(r.bot,{skill:'stow',item:'wheat_seeds',count:12,at:[1,64,0]},r.ctx);
  expect(r.stock()).toBe(118);
  expect(onDeposit.mock.calls[0]?.[4]).toMatchObject({before:130,after:118,chestAfter:32});
  expect(text).toContain('存了小麦种子×12');
  expect(text).not.toContain('小麦种子×32');
  expect(text).not.toContain('圆石×');
  expect(text).toContain('随身余118');
});
