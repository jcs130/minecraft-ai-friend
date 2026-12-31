import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import { fixtureTerrain } from './fixture-terrain.ts';
import { afterEach, expect, it, vi } from 'vitest';
import { ChestBook } from '../core/chests.ts';
import { takeMissRemaining } from '../core/containers.ts';
import { skillSmelt, skillStow, skillTake, takeFromChestAt, takeFromOpenWindow, takeFromBrewingStand, takeFromFurnace } from '../core/skills-container.ts';
import { containerReadConfirmed, installInventoryWindowSyncGuard } from '../core/inventory-window-sync.ts';
import { skillEat } from '../core/skills-craft.ts';
import { Aborted } from '../core/skill-context.ts';
import { MINECRAFT_DEFAULTS } from '../core/config.ts';
import { InventoryClickSyncError } from '../core/inventory-click-sync.ts';

const mf = createRequire(createRequire(import.meta.url).resolve('mineflayer'));
afterEach(() => vi.useRealTimers());

// Real Mineflayer windows/deposit/close and production stow/batch/accounting.
// Only the server packets, nearby container port and task context are fake.
function rig(enabled = true, count = 3, version = '1.21.1', split?:number[]) {
  vi.useFakeTimers(); vi.setSystemTime(100000);
  const registry = mf('prismarine-registry')(version), Item = mf('prismarine-item')(registry);
  const controller = new AbortController(), notes: any[] = [], events: string[] = [];
  const clicks: any[] = [], closes: number[] = [], deposits: number[] = [];
  let stateId = 0, afterDeposit: (() => void) | undefined, secondFailure: Error | undefined;
  const client = Object.assign(new EventEmitter(), { write(name: string, packet: any) {
    if (name === 'close_window') closes.push(packet.windowId);
    if (name !== 'window_click') return;
    clicks.push({ ...packet, at: Date.now() });
    queueMicrotask(() => {
      const win = bot.currentWindow;
      client.emit('window_items', { windowId: win.id, stateId: ++stateId,
        items: win.slots.map((item: any) => Item.toNotch(item)), carriedItem: packet.cursorItem });
    });
  } });
  const bot: any = Object.assign(new EventEmitter(), { registry, version, _client: client,
    QUICK_BAR_START: 36, supportFeature: (name: string) => registry.supportFeature(name),
    entity: { id: 1, position: new Vec3(0, 64, 0) }, game: { dimension: 'overworld' },
    blockAt: fixtureTerrain(registry, [[new Vec3(1, 64, 0), 'chest']]),
  });
  mf('mineflayer/lib/plugins/inventory.js')(bot, { hideErrors: true });
  const names = split ? split.map(()=>'cobblestone') : ['oak_log', 'cobblestone', 'dirt'].slice(0, count);
  const raw = (name: string, n=1) => Item.toNotch(new Item(registry.itemsByName[name].id, n));
  const full = (win: any, stock = true) => client.emit('window_items', { windowId: win.id, stateId: ++stateId,
    items: Array.from({ length: win.slots.length }, (_, i) => stock && names[i - win.inventoryStart]
      ? raw(names[i - win.inventoryStart],split?.[i-win.inventoryStart]) : Item.toNotch(null)), carriedItem: Item.toNotch(null) });
  full(bot.inventory);
  bot.openContainer = async () => {
    client.emit('open_window', { windowId: 1, inventoryType: 2, windowTitle: '{"text":"Chest"}' });
    const win = bot.currentWindow; full(win);
    const deposit = win.deposit.bind(win);
    win.deposit = async (...args: any[]) => {
      deposits.push(args[0]);
      if (deposits.length === 2 && secondFailure) { controller.abort(); throw secondFailure; }
      await deposit(...args);
      afterDeposit?.();
    };
    return win;
  };
  const steps = names.map((item,i) => ({ skill: 'stow' as const, item, count: split?.[i]??1, at: [1, 64, 0] }));
  const absorb = vi.fn((_index: number, _text: string, _ok: boolean) => { events.push('absorb'); });
  const ownDeposits=vi.fn();
  const ctx: any = { chests:new ChestBook(null).forRealm('fixture',undefined,ownDeposits), aborted: () => controller.signal.aborted, abortedBy: () => 'stow-test-stop',
    signal: controller.signal, showTempo: () => enabled ? MINECRAFT_DEFAULTS.show : null,
    diag: { write: (note: any) => { notes.push(note); events.push(note.event); } },
    batch: { index: 0, steps, absorb },
  };
  return { bot, ctx, controller, notes, events, clicks, closes, deposits, absorb, ownDeposits,
    start: () => skillStow(bot, steps[0] as never, ctx),
    afterDeposit: (callback: () => void) => { afterDeposit = callback; },
    secondFailure: (error: Error) => { secondFailure = error; },
    replace: () => {
      client.emit('open_window', { windowId: 7, inventoryType: 2, windowTitle: 'Replacement' });
      full(bot.currentWindow, false);
    },
  };
}

it.each(['stow', 'take'] as const)('declines %s in a display-only chest before the first click', async (skill) => {
  const r = rig(false);
  const open = r.bot.openContainer;
  r.bot.openContainer = async () => {
    const win = await open();
    win.title = { text: 'Store ', extra: [{ text: '· §6仅查看' }] };
    return win;
  };
  const result = (skill === 'stow' ? r.start() : skillTake(r.bot,
    { skill: 'take', at: [1,64,0], item: 'oak_log', count: 1 }, r.ctx)).catch((error: unknown) => error);
  await vi.runAllTimersAsync();
  expect(await result).toMatchObject({code: 'storage-read-only', decision: {retryable:false}});
  expect(r.clicks).toEqual([]);
  expect(r.deposits).toEqual([]);
  expect(r.closes).toEqual([1]);
  expect(r.ownDeposits).not.toHaveBeenCalled();
  expect(r.ctx.chests.uniqueChestsIn('overworld')).toEqual([]);
});

it('skips a display and deposits only in the next writable chest in the same stow', async () => {
  const r=rig(false,1), {bot, ctx}=r;
  const cells=[new Vec3(1,64,0), new Vec3(0,64,2)];
  bot.blockAt=fixtureTerrain(bot.registry, cells.map(p=>[p,'chest'] as [Vec3,string]));
  bot.findBlocks=()=>cells;
  bot.entities={};
  const open=bot.openContainer;
  let openings=0;
  bot.openContainer = async () => {
    const win=await open();
    if (++openings===1) win.title='Display · 仅供查看';
    return win;
  };
  const result=skillStow(bot,{skill:'stow',item:'oak_log',count:1},ctx);
  await vi.runAllTimersAsync();
  await result;
  expect(openings).toBe(2);
  expect(r.deposits).toHaveLength(1);
  expect(r.ownDeposits).toHaveBeenCalledTimes(1);
  expect(r.ownDeposits.mock.calls[0][0]).toMatchObject({x:0,y:64,z:2});
});

it('records genuinely confirmed stow batch entries in the uninterrupted path', async () => {
  const r = rig(), operation = r.start();
  await vi.runAllTimersAsync(); await operation;
  expect(r.notes.filter(n => n.event === 'stow-done').map(n => [n.data.status, n.data.confirmed]))
    .toEqual([['confirmed', 1], ['confirmed', 1], ['confirmed', 1]]);
  expect(r.absorb.mock.calls.map(c => [c[0], c[2]])).toEqual([[1, true], [2, true]]);
  expect(r.ownDeposits.mock.calls.map(([at,item,n])=>[at.x,at.y,at.z,item,n])).toEqual(r.ctx.batch.steps.map((s:any)=>[1,64,0,s.item,1]));
  expect(r.closes).toEqual([1]);
});

it.each([['1.21.1',14],['1.21.11',14],['1.21.1',11],['1.21.11',11]] as const)(
  'accounts for a split stack as one confirmed transfer on %s with remainder %i', async (v, n) => {
  const r=rig(false,2,v,[64,n]);
  const action=r.start();
  await vi.runAllTimersAsync(); await action;
  expect(r.closes).toEqual([1]);
  expect(r.notes.filter(n=>n.event==='stow-done').map(n=>n.data.confirmed)).toEqual([64,n]);
  expect(r.ownDeposits).toHaveBeenCalledTimes(1);
  expect(r.ownDeposits.mock.calls[0].slice(1,3)).toEqual(['cobblestone',64+n]);
  expect(r.ownDeposits.mock.calls[0][4]).toMatchObject({before:64+n,after:0});
});

it.each(['click', 'close', 'disabled'] as const)('retains observed batch receipts before propagating %s cancellation', async phase => {
  const r = rig(phase !== 'disabled', phase === 'close' ? 2 : 3);
  if (phase === 'disabled') r.afterDeposit(() => { if (r.deposits.length === 2) r.controller.abort(); });
  const operation = r.start().catch(error => { r.events.push('rejected'); throw error; });
  const rejection = expect(operation).rejects.toMatchObject({ by: 'stow-test-stop' });
  if (phase !== 'disabled') {
    await vi.advanceTimersByTimeAsync(phase === 'click' ? 1200 : 1600);
    expect(r.deposits).toHaveLength(2);
    r.controller.abort();
  }
  await vi.runAllTimersAsync(); await rejection;
  expect(r.ownDeposits).not.toHaveBeenCalled();
  expect(r.deposits).toHaveLength(2); // Third planned transfer never starts.
  expect(r.closes).toEqual([1]);
  const done = r.notes.filter(n => n.event === 'stow-done');
  expect(done.map(n => [n.data.deposited, n.data.confirmed, n.data.status])).toEqual([[1, 0, 'none'], [1, 0, 'none']]);
  expect(r.absorb).toHaveBeenCalledTimes(1);
  expect(r.absorb.mock.calls[0]).toEqual([1, expect.stringContaining('没来得及对账'), true]);
  expect(r.events.indexOf('absorb')).toBeLessThan(r.events.indexOf('rejected'));
});

it('preserves the original native cancellation and does not invent a completed second deposit', async () => {
  const r = rig(false), original = new Aborted('native-deposit-stop');
  r.secondFailure(original);
  const operation = r.start().catch(error => error);
  await vi.runAllTimersAsync(); expect(await operation).toBe(original);
  expect(r.deposits).toHaveLength(2);
  expect(r.absorb.mock.calls[0]).toEqual([1, expect.any(String), false]);
  expect(r.notes.filter(n => n.event === 'stow-none').map(n => n.data.deposited)).toEqual([0]);
  expect(r.notes.find(n => n.event === 'stow-done').data).toMatchObject({ deposited: 1, confirmed: 0, status: 'none' });
});

it('keeps an unknown transfer unconfirmed when cancellation reaches the close boundary', async () => {
  const r = rig(false, 2);
  r.secondFailure(new InventoryClickSyncError('unknown native receipt', 'quarantined'));
  const rejection = expect(r.start()).rejects.toMatchObject({ by: 'stow-test-stop' });
  await vi.runAllTimersAsync(); await rejection;
  expect(r.absorb.mock.calls[0]).toEqual([1, expect.stringContaining('unknown native receipt'), false]);
  expect(r.notes.filter(n => n.event === 'stow-none')[0].data)
    .toMatchObject({ deposited: 0, confirmed: 0, status: 'none', failure: 'unknown native receipt' });
  expect(r.deposits).toHaveLength(2);
});

it('records interrupted observations without closing or transferring into a replacement window', async () => {
  const r = rig(), operation = r.start();
  const rejection = expect(operation).rejects.toBeInstanceOf(Aborted);
  await vi.advanceTimersByTimeAsync(1200);
  r.replace(); await vi.runAllTimersAsync(); await rejection;
  expect(r.deposits).toHaveLength(2);
  expect(r.closes).toEqual([]);
  expect(r.bot.currentWindow.id).toBe(7);
  expect(r.clicks.every(click => click.windowId === 1)).toBe(true);
  expect(r.notes.filter(n => n.event === 'stow-done').map(n => [n.data.status, n.data.confirmed]))
    .toEqual([['timeout', 0], ['timeout', 0]]);
  expect(r.absorb.mock.calls[0]).toEqual([1, expect.stringContaining('包里没回灌确认'), true,
    expect.objectContaining({ status:'unknown', unit:'items', completed:null, remaining:null, retryable:false })]);
});

it.each(['at','open'] as const)('distinguishes a verified container selector miss from an attempted transfer (%s)',async source=>{
  const r=rig(false);
  const call={skill:'take' as const,item:'bread',count:3};
  const cell=new Vec3(1,64,0);
  if(source==='open') await r.bot.openContainer();
  const run=source==='open' ? takeFromOpenWindow(r.bot,{...call,from:'open'},r.ctx)
    : takeFromChestAt(r.bot,call,cell,r.bot.blockAt(cell),r.ctx);
  const blocked=expect(run).rejects.toMatchObject({code:'container-selector-unmatched',
    decision:{status:'blocked',completed:0,remaining:3,unit:'items'}});
  await Promise.all([blocked,vi.runAllTimersAsync()]);
  expect(r.clicks).toHaveLength(0);
});

it.each(['missing-slots','not-confirmed','withdraw-error'] as const)('does not report a missing selector on %s',async state=>{
  const r=rig(false), cell=new Vec3(1,64,0);
  const open=r.bot.openContainer;
  let attempts=0;
  r.bot.openContainer=async()=>{
    const win=await open();
    if(state==='missing-slots')delete win.slots[0];
    else {
      const Item=mf('prismarine-item')(r.bot.registry);
      win.updateSlot(0,new Item(r.bot.registry.itemsByName.bread.id,2));
      win.withdraw=async()=>{attempts++;if(state==='withdraw-error')throw Error('network interrupt');};
    }
    return win;
  };
  const run=takeFromChestAt(r.bot,{skill:'take',item:'bread',count:1},cell,r.bot.blockAt(cell),r.ctx);
  const blocked=expect(run).rejects.toMatchObject(state==='missing-slots'
    ? {code:'inventory-read-unconfirmed'} : {code:'container-transfer-unconfirmed', decision:{status:'unknown',completed:null}});
  await Promise.all([blocked,vi.runAllTimersAsync()]);
  expect(attempts).toBe(state==='missing-slots'?0:1);
});

it('distinguishes missing named food from a failed consumption', async()=>{
  const r=rig(false);
  await expect(skillEat(r.bot,'bread')).rejects.toMatchObject({code:'inventory-selector-unmatched'});
  expect(r.clicks).toHaveLength(0);
});

it('does not equate player-only sync with a container snapshot, even when a numeric window id is reused',async()=>{
  const {bot}=rig(false);
  installInventoryWindowSyncGuard(bot);
  const old=await bot.openContainer();
  expect(containerReadConfirmed(bot,old)).toBe(true);
  old.close();
  bot._client.emit('open_window',{windowId:1,inventoryType:2,windowTitle:'{"text":"Chest"}'});
  const win=bot.currentWindow;
  const Item=mf('prismarine-item')(bot.registry);
  const empty=(window:any)=>({windowId:window.id,stateId:3,items:window.slots.map(()=>Item.toNotch(null)),carriedItem:Item.toNotch(null)});
  bot._client.emit('window_items',empty(bot.inventory));
  expect(containerReadConfirmed(bot,win)).toBe(false);
  expect(containerReadConfirmed(bot,old)).toBe(false);
  bot._client.emit('window_items',empty(win));
  expect(containerReadConfirmed(bot,win)).toBe(true);
  win.close();
});

async function settled<T>(promise:Promise<T>) {
  const [result]=await Promise.all([promise.then(value=>({value}),error=>({error})),vi.runAllTimersAsync()]);
  return result;
}

it.each(['loaded-empty','unloaded','short','withdraw-failed','verified'] as const)(
  'requires an actual inventory change after automatic chest lookup (%s)',async mode=>{
    const {bot,ctx}=rig(false);
    const cell=new Vec3(1,64,0);
    bot.entities={};
    bot.findBlocks=()=>mode==='unloaded'?[]:[cell];
    const open=bot.openContainer;
    const Item=mf('prismarine-item')(bot.registry);
    const bread=(count:number)=>new Item(bot.registry.itemsByName.bread.id,count);
    bot.openContainer=async()=>{
      const win=await open();
      if(mode==='loaded-empty')return win;
      win.updateSlot(0,bread(2));
      win.withdraw=async()=>{
        if(mode==='withdraw-failed')throw new Error('response not verified');
        win.updateSlot(0,null);
        win.updateSlot(win.inventoryStart+4,bread(2));
        if(mode==='short') {
          const close=win.close.bind(win);
          win.close=()=>{close();bot.inventory.updateSlot(bot.inventory.inventoryStart+4,bread(1))};
        }
      };
      return win;
    };
    const result=await settled(skillTake(bot,{skill:'take',item:'bread',count:2},ctx));
    if(mode==='verified')expect(result).toMatchObject({value:expect.stringContaining('×2')});
    else if(mode==='loaded-empty'||mode==='unloaded')expect(result).toMatchObject({error:{
      code:mode==='loaded-empty'?'container-selector-unmatched':'no-loaded-container'}});
    else expect(result).toMatchObject({error:{code:'container-transfer-unconfirmed',decision:{status:'unknown',remaining:null}}});
  });

it.each(['furnace','brewing_stand'] as const)('an empty source after a click is not a confirmed gain (%s)',async kind=>{
  const {bot,ctx}=rig(false);
  const cell=new Vec3(1,64,0);
  bot.blockAt=fixtureTerrain(bot.registry,[[cell,kind]]);
  const Item=mf('prismarine-item')(bot.registry);
  const item=new Item(bot.registry.itemsByName.coal.id,2);
  const take={skill:'take' as const,all:true as const};
  bot.openFurnace=async()=>{
    let held=true;
    return {outputItem:()=>held?item:null,inputItem:()=>null,fuelItem:()=>null,
      takeOutput:async()=>{held=false},close:()=>{}};
  };
  bot.openBlock=async()=>{
    const slots=[null,null,null,item,null];item.slot=3;
    bot.putAway=async()=>{slots[3]=null};
    return {type:'minecraft:brewing_stand',slots,close:()=>{}};
  };
  const fn=kind==='furnace'?takeFromFurnace:takeFromBrewingStand;
  const result=await settled(fn(bot,take,cell,bot.blockAt(cell),ctx));
  expect(result).toMatchObject({error:{code:'container-transfer-unconfirmed',decision:{status:'unknown'}}});
});

it.each(['matching','partial','different','only-one','rolled-back'] as const)(
  'checks the complete multi-stack player delta by item after closing a chest (%s)',async mode=>{
    const {bot,ctx}=rig(false);
    const cell=new Vec3(1,64,0), open=bot.openContainer;
    const Item=mf('prismarine-item')(bot.registry);
    const item=(name:string,n:number)=>new Item(bot.registry.itemsByName[name].id,n);
    bot.openContainer=async()=>{
      const win=await open();
      win.updateSlot(0,item('bread',2));
      win.updateSlot(1,item('apple',1));
      win.withdraw=async(type:number)=>{
        const i=type===bot.registry.itemsByName.bread.id?0:1;
        const taken=win.slots[i];
        win.updateSlot(i,null);win.updateSlot(win.inventoryStart+4+i,taken);
      };
      const close=win.close.bind(win);
      win.close=()=>{
        close();
        const s=bot.inventory.inventoryStart+4;
        if(mode==='partial')bot.inventory.updateSlot(s,item('bread',1));
        if(mode==='different')bot.inventory.updateSlot(s,item('apple',3));
        if(mode==='only-one')bot.inventory.updateSlot(s+1,null);
        if(mode==='rolled-back')setTimeout(()=>bot.inventory.updateSlot(s+1,null),40);
      };
      return win;
    };
    const result=await settled(takeFromChestAt(bot,{skill:'take',all:true},cell,bot.blockAt(cell),ctx));
    if(mode==='matching')expect(result).toMatchObject({value:expect.stringContaining('×2')});
    else expect(result).toMatchObject({error:{
      code:mode==='rolled-back'?'container-window-rollback':'container-transfer-unconfirmed',
      decision:{status:'unknown',retryable:false}
    }});
  });

it('does not try a different chest after an unconfirmed transfer', async()=>{
  const {bot,ctx}=rig(false);
  const cells=[new Vec3(1,64,0),new Vec3(0,64,1)];
  bot.blockAt=fixtureTerrain(bot.registry,cells.map(cell=>[cell,'chest'] as [Vec3,string]));
  bot.entities={};
  bot.findBlocks=()=>cells;
  const open=bot.openContainer, Item=mf('prismarine-item')(bot.registry);
  bot.openContainer=vi.fn(async()=>{
    const win=await open();
    win.updateSlot(0,new Item(bot.registry.itemsByName.bread.id,1));
    win.withdraw=async()=>{};
    return win;
  });
  const result=await settled(skillTake(bot,{skill:'take',item:'bread',count:1},ctx));
  expect(result).toMatchObject({error:{code:'container-transfer-unconfirmed'}});
  expect(bot.openContainer).toHaveBeenCalledTimes(1);
});

it.each([true, false])('preserves click uncertainty without trying another chest (explicit=%s)', async explicit => {
  const { bot, ctx } = rig(false);
  const cells = [new Vec3(1,64,0), new Vec3(0,64,1)];
  bot.blockAt = fixtureTerrain(bot.registry, cells.map(cell => [cell,'chest'] as [Vec3,string]));
  bot.entities = {};
  bot.findBlocks = () => cells;
  const error = new InventoryClickSyncError('unverified transfer', 'rollback', 'server');
  const withdraw = vi.fn().mockRejectedValue(error);
  const open = bot.openContainer, Item = mf('prismarine-item')(bot.registry);
  bot.openContainer = vi.fn(async () => {
    const win = await open();
    win.updateSlot(0, new Item(bot.registry.itemsByName.bread.id, 1));
    win.withdraw = withdraw;
    return win;
  });
  const call = { skill:'take', item:'bread', count:1 } as const;
  const operation = explicit ? takeFromChestAt(bot, call, cells[0], bot.blockAt(cells[0]), ctx) : skillTake(bot, call, ctx);
  await Promise.all([expect(operation).rejects.toBe(error), vi.runAllTimersAsync()]);
  expect(bot.openContainer).toHaveBeenCalledOnce();
  expect(withdraw).toHaveBeenCalledOnce();
});

it.each(['last-slot','ample','no-goal','pinned'] as const)('scopes chest priority to bulk pickup under slot pressure (%s)',async mode=>{
  const {bot,ctx}=rig(false);
  const cell=new Vec3(1,64,0),open=bot.openContainer;
  const Item=mf('prismarine-item')(bot.registry);
  const item=(name:string,n:number)=>new Item(bot.registry.itemsByName[name].id,n);
  const order:string[]=[];
  ctx.missingGoalStock=()=>{expect(bot.currentWindow).toBeFalsy();return mode==='no-goal'?[]:['arrow'];};
  bot.openContainer=async()=>{
    const win=await open();
    win.updateSlot(0,item('stone',2));
    win.updateSlot(1,item('arrow',6));
    if(mode!=='ample')for(let s=win.inventoryStart;s<win.inventoryEnd-1;s++)win.updateSlot(s,item('dirt',64));
    win.withdraw=async(type:number)=>{
      const src=win.slots.findIndex((stack:any,i:number)=>i<win.inventoryStart&&stack?.type===type);
      const dest=win.slots.findIndex((stack:any,i:number)=>i>=win.inventoryStart&&i<win.inventoryEnd&&!stack);
      if(dest<0)throw new Error('inventory is full');
      const stack=win.slots[src];
      order.push(stack.name);
      win.updateSlot(src,null);win.updateSlot(dest,stack);
    };
    return win;
  };
  const call=mode==='pinned'?{skill:'take' as const,item:'stone',count:2}:{skill:'take' as const,all:true as const};
  const result=await settled(takeFromChestAt(bot,call,cell,bot.blockAt(cell),ctx));
  expect(order).toEqual(mode==='last-slot'?['arrow']:mode==='ample'?['stone','arrow']:['stone']);
  expect(result).toHaveProperty('value');
});

it.each(['1.21.1', '1.21.11'])('stops before a stranded cursor and reports only verified bulk gains on %s', async version => {
  const { bot, ctx, clicks } = rig(false, 0, version);
  const cell = new Vec3(1, 64, 0), open = bot.openContainer;
  const Item = mf('prismarine-item')(bot.registry);
  const item = (name: string, n: number) => new Item(bot.registry.itemsByName[name].id, n);
  const sources = [['jungle_wood',1], ['stone',1], ['granite',5], ['sand',13]] as const;
  let closedWithCursor: string | undefined;
  bot.openContainer = async () => {
    const win = await open();
    sources.forEach(([name,n],i) => win.updateSlot(i, item(name,n)));
    for (let i = win.inventoryStart; i < win.inventoryEnd - 3; i++) win.updateSlot(i, item('dirt',64));
    const close = win.close.bind(win);
    win.close = () => { closedWithCursor = win.selectedItem?.name; close(); };
    return win;
  };
  ctx.progress = vi.fn(); ctx.partial = vi.fn(); ctx.recordDecision = vi.fn();
  const result = await settled(takeFromChestAt(bot, {skill:'take', all:true}, cell, bot.blockAt(cell), ctx));
  expect(result).toHaveProperty('value');
  expect(closedWithCursor).toBeUndefined();
  expect(clicks.filter(c => c.slot < 27).map(c => c.slot)).toEqual([0,1,2]);
  expect(ctx.progress).toHaveBeenCalledWith(7,20);
  expect(ctx.partial).toHaveBeenCalledWith(expect.stringContaining('7/20'));
  // The task stream may include only partial(), not the longer method result.
  const brief=ctx.partial.mock.lastCall[0];
  expect(brief).toContain('(1, 64, 0)');
  expect(brief).toContain('granite+5(现5)');
  expect(brief).toContain('stone+1(现1)');
  expect(brief).not.toContain('sand+');
  expect(brief).toMatch(/原箱.*all.*取回/u);
  expect(brief.length).toBeLessThan(200);
  expect(ctx.recordDecision).toHaveBeenCalledWith(expect.objectContaining({
    status: 'partial', unit:'items', completed:7, remaining:13, retryable:false
  }));
  for (const [name,n] of sources) {
    expect(bot.inventory.count(bot.registry.itemsByName[name].id,null)).toBe(name==='sand'?0:n);
  }
});

it.each(['empty-slot','merge-full','incompatible','short-read','late-arrival'] as const)(
  'anchors take-all to the source window at open with %s', async variant => {
    const {bot,ctx,clicks} = rig(false,0);
    const cell = new Vec3(1,64,0), open = bot.openContainer;
    const Item = mf('prismarine-item')(bot.registry);
    const item = (name:string, n:number) => new Item(bot.registry.itemsByName[name].id, n);
    bot.openContainer = async () => {
      const win = await open();
      win.updateSlot(0, item('sand',3));
      if (variant==='short-read') delete win.slots[4];
      if (variant==='merge-full'||variant==='incompatible') {
        for (let i=win.inventoryStart;i<win.inventoryEnd;i++) win.updateSlot(i,item('dirt',64));
        win.updateSlot(win.inventoryStart,item('sand',variant==='merge-full'?61:62));
      }
      if (variant==='late-arrival') {
        const withdraw = win.withdraw.bind(win);
        win.withdraw = async (...args: any[]) => { await withdraw(...args); win.updateSlot(1,item('apple',7)); };
      }
      return win;
    };
    ctx.recordDecision=vi.fn(); ctx.partial=vi.fn();
    const result=await settled(takeFromChestAt(bot,{skill:'take',all:true},cell,bot.blockAt(cell),ctx));
    if (variant==='short-read'||variant==='incompatible') {
      expect(result).toMatchObject({error:{code:variant==='short-read'?'inventory-read-unconfirmed':'container-full'}});
      expect(clicks).toHaveLength(0);
      expect(ctx.recordDecision).not.toHaveBeenCalled();
    } else {
      expect(result).toHaveProperty('value');
      expect(ctx.recordDecision).toHaveBeenCalledWith(expect.objectContaining({
        status:'completed',unit:'items',completed:3,remaining:0
      }));
      expect(bot.inventory.count(bot.registry.itemsByName.sand.id,null)).toBe(variant==='merge-full'?64:3);
      expect(bot.inventory.count(bot.registry.itemsByName.apple.id,null)).toBe(0);
    }
    expect(ctx.partial).not.toHaveBeenCalled();
  });

it.each(['short-source','uncertain-next','reverted'] as const)('separates a known gap from an uncertain click after a real gain (%s)', async mode => {
  const {bot,ctx} = rig(false,0);
  const cell = new Vec3(1,64,0), open = bot.openContainer;
  const Item = mf('prismarine-item')(bot.registry);
  let attempts = 0;
  bot.openContainer = async () => {
    const win = await open();
    win.updateSlot(0, new Item(bot.registry.itemsByName.sand.id,3));
    if (mode==='uncertain-next') win.updateSlot(1,new Item(bot.registry.itemsByName.apple.id,1));
    const withdraw=win.withdraw.bind(win), close=win.close.bind(win);
    win.withdraw=async (...args:any[])=>{
      if (++attempts===2) throw new Error('connection interrupted');
      await withdraw(...args);
    };
    if (mode==='reverted') win.close=()=>{ close(); for (let i=9;i<45;i++) bot.inventory.updateSlot(i,null); };
    return win;
  };
  ctx.partial=vi.fn(); ctx.recordDecision=vi.fn();
  const call = mode==='short-source' ? {skill:'take' as const,item:'sand',count:5} : {skill:'take' as const,all:true as const};
  const result = await settled(takeFromChestAt(bot,call,cell,bot.blockAt(cell),ctx));
  expect(attempts).toBe(mode==='uncertain-next'?2:1);
  if (mode==='reverted') {
    expect(result).toMatchObject({error:{code:'container-transfer-unconfirmed'}});
    expect(ctx.recordDecision).not.toHaveBeenCalled();
    expect(ctx.partial).not.toHaveBeenCalled();
  } else {
    expect(result).toHaveProperty('value');
    expect(ctx.partial).toHaveBeenCalledOnce();
    expect(ctx.partial.mock.lastCall[0]).not.toContain('原箱再取');
    expect(ctx.recordDecision).toHaveBeenCalledWith(expect.objectContaining({
      status:mode==='short-source'?'partial':'unknown',completed:3,remaining:mode==='short-source'?2:null,
      unit:'items',retryable:false,next_safe_read:{tool:'mc_bag',arguments:{detail:'slots'}}
    }));
  }
});

it.each(['1.21.1','1.21.11'])('keeps the confirmed balance distinct from one withdrawal and its shortfall on %s',async version=>{
  const {bot,ctx}=rig(false,0,version);
  const cell=new Vec3(1,64,0),open=bot.openContainer;
  const Item=mf('prismarine-item')(bot.registry);
  const stack=(n:number)=>new Item(bot.registry.itemsByName.raw_copper.id,n);
  ctx.partial=vi.fn();ctx.recordDecision=vi.fn();
  for(const [held,left] of [[0,8],[3,5],[6,2],[8,0]]){
    bot.inventory.updateSlot(9,held?stack(held):null);
    bot.openContainer=async()=>{
      const win=await open();
      if(held)win.updateSlot(win.inventoryStart,stack(held));
      if(left)win.updateSlot(0,stack(left));
      return win;
    };
    const result=await settled(takeFromChestAt(bot,{skill:'take',item:'raw_copper',count:3},cell,bot.blockAt(cell),ctx));
    if(left===0){
      expect(result).toMatchObject({error:{code:'container-selector-unmatched',message:expect.stringContaining('raw_copper×8')}});
    }else{
      expect(result).toMatchObject({value:expect.stringContaining('raw_copper×'+(held+Math.min(3,left)))});
    }
  }
  expect(ctx.partial).toHaveBeenCalledTimes(1);
  expect(ctx.partial).toHaveBeenCalledWith(expect.stringMatching(/实际取出 2\/3.*raw_copper×8/));
  expect(ctx.recordDecision).toHaveBeenLastCalledWith(expect.objectContaining({completed:2,remaining:1,retryable:false}));
});

it.each(['1.21.1', '1.21.11'])('shares a measured empty furnace read only until the next unit on %s', async version => {
  const s = stockStation(version, [['birch_log', 6], ['coal', 3], null]);
  const open = s.bot.openFurnace.bind(s.bot);
  s.bot.openFurnace = async (b: any) => Object.assign(await open(b), {fuel: 0.75, progress: 0.2});
  const response = await s.run('charcoal', 6);
  expect(response.error?.message).toContain('8 秒');
  const row = s.ctx.chests.get('overworld', new Vec3(1,64,0));
  expect(row.furnace.expectedDoneAt - row.observedAt).toBe(58_000);
  expect(takeMissRemaining(s.bot, row, 'charcoal', row.observedAt + 6000)).toBe(2000);
  expect(takeMissRemaining(s.bot, row, 'charcoal', row.observedAt + 8000)).toBe(0);
  expect(takeMissRemaining(s.bot, row, 'birch_log', row.observedAt)).toBe(0);
  expect(s.clicks).toHaveLength(0);
  expect(s.closes).toHaveLength(1);
});

it('does not turn idle input slots into a withdrawal lock', async () => {
  const s = stockStation('1.21.11', [['birch_log', 6], ['coal', 3], null]);
  expect((await s.run('charcoal', 6)).error?.message).toContain('未同时确认');
  const row = s.ctx.chests.get('overworld', new Vec3(1,64,0));
  expect(takeMissRemaining(s.bot, row, 'charcoal', row.observedAt)).toBe(0);
});

// Use real furnace / brewing layouts and Mineflayer's click, echo and close path.
// A bare takeInput/takeFuel/takeOutput or putAway would take an entire slot.
function stockStation(version: string, slots: Array<[string, number] | null>, brewing = false,
  capacity: 'empty' | 'full' | 'merge' = 'empty') {
  const { bot, ctx, clicks, closes } = rig(false, 0, version);
  const kind = brewing ? 'brewing_stand' : 'furnace';
  const cell = new Vec3(1, 64, 0);
  bot.blockAt = fixtureTerrain(bot.registry, [[cell, kind]]);
  const Item = mf('prismarine-item')(bot.registry);
  const type = mf('prismarine-windows')(version).windows['minecraft:' + kind].type;
  const raw = (pair?: [string, number] | null) => Item.toNotch(pair ? new Item(bot.registry.itemsByName[pair[0]].id, pair[1]) : null);
  const player = (i: number): [string, number] | null => capacity === 'empty' ? null
    : capacity === 'merge' && i === 0 ? ['cobblestone', 63] : ['dirt', 64];
  let win: any;
  const populate = (window: any) => bot._client.emit('window_items', {
    windowId: window.id, stateId: 0, carriedItem: raw(),
    items: Array.from({ length: window.slots.length }, (_, i) => i < window.inventoryStart
      ? raw(window === bot.inventory ? null : slots[i]) : raw(i < window.inventoryEnd ? player(i - window.inventoryStart) : null)),
  });
  populate(bot.inventory);
  mf('mineflayer/lib/plugins/furnace.js')(bot);
  bot.openBlock = async () => {
    bot._client.emit('open_window', { windowId: 12, inventoryType: type, windowTitle: '{"text":"Station"}' });
    win = bot.currentWindow;
    populate(win);
    return win;
  };
  ctx.recordDecision = vi.fn(); ctx.partial = vi.fn();
  const run = async (item?: string, count = 1, fromOpen = false) => {
    const call = item ? { skill: 'take' as const, item, count } : { skill: 'take' as const, all: true as const };
    if (fromOpen) { await bot.openBlock(); return settled(takeFromOpenWindow(bot, { ...call, from: 'open' } as never, ctx)); }
    const fn = brewing ? takeFromBrewingStand : takeFromFurnace;
    return settled(fn(bot, call, cell, bot.blockAt(cell), ctx));
  };
  return { bot, ctx, clicks, closes, run, slot: (i: number) => win.slots[i]?.count ?? 0,
    bag: (item: string) => bot.inventory.count(bot.registry.itemsByName[item].id, null) };
}

it.each(['1.21.1', '1.21.11'])('keeps both sides of a short furnace take and names the recoverable input on %s', async version => {
  const s = stockStation(version, [['salmon',1], null, ['cooked_salmon',1]]);
  const result = await s.run('cooked_salmon',2);
  expect(result.value).toContain('实际取出 1/2');
  const brief = s.ctx.partial.mock.calls[0][0] as string;
  expect(brief).toContain('cooked_salmon×1');
  expect(brief).toContain('输入槽 salmon×1');
  expect(brief).toContain('燃料槽空');
  expect(brief).toContain('"skill":"take","at":[1,64,0],"item":"salmon","count":1');
  expect([s.slot(0),s.bag('salmon'),s.bag('cooked_salmon')]).toEqual([1,0,1]);
  expect(s.ctx.recordDecision).toHaveBeenCalledWith(expect.objectContaining({completed:1,remaining:1,retryable:false}));
  const before = s.clicks.length;
  const tryNext = (at?: [number,number,number],item='salmon') => settled(skillSmelt(s.bot,item,1,'stick',s.ctx,at));
  const again = await tryNext([1,64,0]);
  expect(again.error?.message).toContain('上次见输入槽 salmon×1');
  expect(again.error?.message).toContain('有权');
  expect((await tryNext([2,64,0])).error?.message).not.toContain('上次见输入槽');
  expect((await tryNext([1,64,0],'cod')).error?.message).not.toContain('上次见输入槽');
  expect((await tryNext()).error?.message).not.toContain('上次见输入槽');
  s.bot.game.dimension = 'the_nether';
  expect((await tryNext([1,64,0])).error?.message).not.toContain('上次见输入槽');
  expect(s.clicks).toHaveLength(before);
  expect(s.closes).toEqual([12]);
});

it.each(['1.21.1','1.21.11'])('uses the next unit, not an early withdrawal, for a hot short take on %s', async version => {
  const s = stockStation(version, [['salmon',2], null, ['cooked_salmon',1]]);
  const open = s.bot.openFurnace.bind(s.bot);
  s.bot.openFurnace = async (b: any) => Object.assign(await open(b), {fuel:0.9,progress:0.2});
  await s.run('cooked_salmon',3);
  const brief = s.ctx.partial.mock.calls[0][0] as string;
  expect(brief).toContain('实际取出 1/3');
  expect(brief).toContain('输入槽 salmon×2');
  expect(brief).toContain('8 秒');
  expect(brief).not.toContain('"skill":"take"');
  expect([s.slot(0),s.bag('salmon'),s.bag('cooked_salmon')]).toEqual([2,0,1]);
});

it('does not advise withdrawing raw goods on a missing fire reading with fuel still in the furnace', async () => {
  const s = stockStation('1.21.11', [['salmon',1], ['coal',5], ['cooked_salmon',1]]);
  const result = await s.run('cooked_salmon',2);
  expect(result.value).toContain('实际取出 1/2');
  const brief = s.ctx.partial.mock.calls[0][0] as string;
  expect(brief).toContain('输入槽 salmon×1');
  expect(brief).not.toContain('"skill":"take"');
  expect(brief).not.toContain('燃料槽空');
  expect(s.slot(1)).toBe(5);
});

it.each(['1.21.1', '1.21.11'])('quantitative take caps station inputs and leaves other slots alone on %s', async version => {
  for (const [item, count] of [['cobblestone', 2], ['rotten_flesh', 8]] as const) {
    const s = stockStation(version, [[item, count], ['coal', 7], ['stone', 5]]);
    const remembered = vi.spyOn(s.ctx.chests, 'rememberFurnace');
    expect(await s.run(item)).toMatchObject({ value: expect.stringContaining(`该槽余${count - 1}`) });
    expect(remembered.mock.calls[0]?.[3]).toMatchObject({ input: { name: item, count: count - 1 } });
    expect([s.slot(0), s.slot(1), s.slot(2), s.bag(item)]).toEqual([count - 1, 7, 5, 1]);
    expect(s.ctx.recordDecision).toHaveBeenCalledWith(expect.objectContaining({ status: 'completed', completed: 1, remaining: 0 }));
    expect(s.closes).toEqual([12]);
  }
});

it('spends one budget across matching input and fuel slots, without touching output', async () => {
  const s = stockStation('1.21.11', [['oak_log', 2], ['oak_log', 16], ['charcoal', 5]]);
  expect(await s.run('oak_log', 3)).toHaveProperty('value');
  expect([s.slot(0), s.slot(1), s.slot(2), s.bag('oak_log')]).toEqual([0, 15, 5, 3]);
});

it.each([false, true])('does not lift an oversized read-only output even through an already open window (%s)', async open => {
  const s = stockStation('1.21.1', [null, ['coal', 4], ['iron_ingot', 5]]);
  const result = await s.run('iron_ingot', 1, open);
  expect(result).toMatchObject({ error: { message: expect.stringContaining('count:5') } });
  expect(s.clicks).toHaveLength(0);
  expect(s.bag('iron_ingot')).toBe(0);
});

it.each(['empty', 'full', 'merge'] as const)('preflights actual player slots before station clicks (%s)', async capacity => {
  const s = stockStation('1.21.11', [['cobblestone', 8]], false, capacity);
  const result = await s.run('cobblestone', 1);
  if (capacity === 'full') {
    expect(result).toMatchObject({ error: { code: 'container-full' } });
    expect(s.clicks).toHaveLength(0);
    expect(s.slot(0)).toBe(8);
  } else {
    expect(result).toHaveProperty('value');
    expect([s.slot(0), s.bag('cobblestone')]).toEqual([7, capacity === 'merge' ? 64 : 1]);
  }
});

it('reports only the actual gain and shortage when the station has too little', async () => {
  const s = stockStation('1.21.1', [null, ['coal', 3], ['iron_ingot', 2]]);
  expect(await s.run('iron_ingot', 5)).toHaveProperty('value');
  expect([s.bag('iron_ingot'), s.slot(1)]).toEqual([2, 3]);
  expect(s.ctx.partial).toHaveBeenCalledWith(expect.stringContaining('2/5'));
  expect(s.ctx.recordDecision).toHaveBeenCalledWith(expect.objectContaining({ status: 'partial', completed: 2, remaining: 3 }));
});

it('keeps all:true furnace input protection while taking complete output only', async () => {
  const s = stockStation('1.21.11', [['raw_iron', 3], ['coal', 5], ['iron_ingot', 4]]);
  expect(await s.run()).toHaveProperty('value');
  expect([s.bag('iron_ingot'), s.slot(0), s.slot(1), s.slot(2)]).toEqual([4, 3, 5, 0]);
});

it('limits both multi-bottle and ingredient withdrawals from brewing stands', async () => {
  for (const name of ['glass_bottle', 'nether_wart']) {
    const s = stockStation('1.21.11', [['glass_bottle', 1], ['glass_bottle', 1], null, ['nether_wart', 6]], true);
    expect(await s.run(name, 1)).toHaveProperty('value');
    expect(s.bag(name)).toBe(1);
    expect([s.slot(0), s.slot(1), s.slot(3)]).toEqual(name === 'glass_bottle' ? [0, 1, 6] : [1, 1, 5]);
  }
});

it('does not claim or repeat a station transfer rolled back after the close', async () => {
  const s = stockStation('1.21.11', [['cobblestone', 2]]);
  const open = s.bot.openBlock;
  s.bot.openBlock = async () => {
    const win = await open();
    const close = win.close.bind(win);
    win.close = () => { close(); setTimeout(() => s.bot.inventory.updateSlot(s.bot.inventory.inventoryStart, null), 40); };
    return win;
  };
  expect(await s.run('cobblestone')).toMatchObject({ error: {
    code: 'container-window-rollback', decision: { status: 'unknown', retryable: false },
  } });
  expect(s.ctx.recordDecision).not.toHaveBeenCalled();
  expect([s.bag('cobblestone'), s.closes.length]).toEqual([0, 1]);
});

it('a station reached via from:open also respects the exact selected source', async () => {
  const s = stockStation('1.21.1', [['cobblestone', 8], ['coal', 2], ['stone', 1]]);
  expect(await s.run('cobblestone', 1, true)).toHaveProperty('value');
  expect([s.slot(0), s.slot(1), s.slot(2), s.bag('cobblestone')]).toEqual([7, 2, 1, 1]);
});

it('reports partial, not full success if a second station slot no longer fits', async () => {
  const s = stockStation('1.21.11', [['cobblestone', 1], ['cobblestone', 2]], false, 'merge');
  expect(await s.run('cobblestone', 2)).toHaveProperty('value');
  expect([s.slot(0), s.slot(1), s.bag('cobblestone')]).toEqual([0, 2, 64]);
  expect(s.ctx.recordDecision).toHaveBeenCalledWith(expect.objectContaining({ status: 'partial', completed: 1, remaining: 1 }));
});
