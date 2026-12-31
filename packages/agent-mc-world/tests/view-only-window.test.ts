import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { availableStorageRecord, orderForStow, orderForTake, readOnlyObserved, rememberWindow } from '../core/containers.ts';
import { clickInventoryConfirmed, confirmContainerTransfer } from '../core/inventory-click-sync.ts';
import { skillMenuClick } from '../core/skills-menu.ts';
import { consumesOpenWindow, viewOnlyWindow } from '../core/window-semantics.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { Executor } from '../core/executor.ts';

const at = { x: 2, y: 64, z: 1 }, spot = { ...at, name:'barrel', d:2 };
function rig() {
  vi.useFakeTimers();
  const block = {name:'barrel', stateId:10};
  const win = { id:3, title:'Storage · §6仅查看', inventoryStart:9, inventoryEnd:45,
    slots:[{name:'wheat', count:32}] };
  const client = new EventEmitter();
  const bot = Object.assign(new EventEmitter(), {
    entity:{position:new Vec3(0,64,0)}, game:{dimension:'overworld'}, _client:client,
    registry:{ itemsByName:{wheat:{stackSize:64}} }, currentWindow:win, clickWindow:vi.fn(),
    blockAt: (p: Vec3) => p.y === at.y ? block : null,
  }) as any;
  const remember = vi.fn(), ctx = { chests:{ remember, get:()=>undefined }, aborted:()=>false } as any;
  const observe = () => rememberWindow(bot,ctx,at,spot.name,win as never,'closing');
  return {bot, client, ctx, win, block, remember, observe};
}

afterEach(() => vi.useRealTimers());

describe('display-only storage', () => {
  it('accepts explicit standalone text and NBT access labels, not substrings', () => {
    for (const label of ['Box · §e仅查看', 'Storage [Read-only]', '【僅供查看】', 'View Only',
      {type:'compound',value:{text:{type:'string',value:'仓库 | 只读'}}}]) expect(viewOnlyWindow(label)).toBe(true);
    for (const label of ['Read only tools', 'Books', 'Only', '查看详情', 'Not read only', '只读书', undefined])
      expect(viewOnlyWindow(label)).toBe(false);
  });

  it('distinguishes organizing a bag from operating on the previous window', () => {
    expect(consumesOpenWindow({skill:'organize'})).toBe(false);
    expect(consumesOpenWindow({skill:'organize',target:'inventory'})).toBe(false);
    expect(consumesOpenWindow({skill:'organize',target:'open'})).toBe(true);
    expect(consumesOpenWindow({skill:'organize',into:'open'})).toBe(true);
  });

  it('keeps inspection, excludes both halves and automatic candidates, permits a fresh check', () => {
    const r=rig();
    expect(r.observe()).toMatch(/仅查看.*展示内容.*32/);
    expect(r.remember).not.toHaveBeenCalled();
    expect(availableStorageRecord(r.bot,{...at, x:1, partner:at} as never)).toBe(false);
    for (const order of [orderForTake, orderForStow]) expect(order([spot], r.ctx, r.bot, 'wheat')).toEqual([]);
    vi.advanceTimersByTime(121_000);
    expect(readOnlyObserved(r.bot,at,120_000)).toBe(false);
    expect(availableStorageRecord(r.bot,at as never)).toBe(false);
    r.win.title='Storage';
    expect(r.observe()).toContain('箱里');
    expect(r.remember).toHaveBeenCalledTimes(1);
    expect(availableStorageRecord(r.bot,at as never)).toBe(true);
    for (const order of [orderForTake, orderForStow]) expect(order([spot], r.ctx, r.bot, 'wheat')).toEqual([spot]);
  });

  it('does not carry access observations across bodies, replacements or native worlds', () => {
    const r=rig(), other=rig();
    const dispose=installWorldIdentity(r.bot);
    r.client.emit('login',{worldName:'minecraft:overworld'});
    r.observe();
    expect(readOnlyObserved(r.bot,at)).toBe(true);
    expect(readOnlyObserved(other.bot,at)).toBe(false);
    r.block.stateId++;
    expect(readOnlyObserved(r.bot,at)).toBe(false);
    r.observe();
    r.client.emit('respawn',{worldName:'minecraft:another'});
    expect(readOnlyObserved(r.bot,at)).toBe(false);
    dispose();
  });

  it('refuses display transfers and menu clicks without invoking them', async () => {
    const r=rig(), transfer=vi.fn();
    const blocked={ code:'storage-read-only', decision:{retryable:false} };
    await expect(confirmContainerTransfer(r.bot,r.bot.currentWindow,transfer)).rejects.toMatchObject(blocked);
    await expect(skillMenuClick(r.bot,{skill:'menu_click',slot:0},r.ctx)).rejects.toMatchObject(blocked);
    await expect(clickInventoryConfirmed(r.bot,0,0,0)).rejects.toMatchObject(blocked);
    await expect(clickInventoryConfirmed(r.bot,15,0,1)).rejects.toMatchObject(blocked);
    expect(r.bot.clickWindow).not.toHaveBeenCalled();
    expect(transfer).not.toHaveBeenCalled();
    r.win.title='Normal chest';
    await confirmContainerTransfer(r.bot,r.bot.currentWindow,transfer);
    expect(transfer).toHaveBeenCalledTimes(1);
  });

  it('holds a duplicate transfer before queue replacement, while standalone inspection stays available', () => {
    const r=rig(), exec=new Executor({getBot:()=>r.bot} as never) as any;
    r.observe();
    r.bot.currentWindow=null;
    const use={skill:'use',at:[2,64,1]}, take={skill:'take',item:'wheat',count:1};
    expect(exec.storageWindowNote([use])).toBeNull();
    expect(exec.storageWindowNote([use,{...take,from:'open'}])).toContain('仅查看');
    expect(exec.storageWindowNote([{...take,at:use.at}])).toContain('仅查看');
    expect(exec.storageWindowNote([{...take,at:[1,64,1]}])).toBeNull();
    vi.advanceTimersByTime(30_001);
    expect(exec.storageWindowNote([{...take,at:use.at}])).toBeNull();
  });
});
