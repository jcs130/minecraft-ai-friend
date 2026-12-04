import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CombatSession, type CombatTuning } from '../core/combat.ts';
import { Executor, type TaskReport } from '../core/executor.ts';
import { MinecraftLog } from '../core/log.ts';
import { bestHotbarWeapon } from '../core/melee.ts';
import { installInventoryClickSync } from '../core/inventory-click-sync.ts';
import { installInventoryWindowSyncGuard } from '../core/inventory-window-sync.ts';
import type { Logger } from '../src/client/contracts.ts';

const log = { child() { return this; }, info() {}, warn() {}, error() {}, debug() {}, trace() {}, emit() {} } as unknown as Logger;
const mineflayerRequire = createRequire(createRequire(import.meta.url).resolve('mineflayer'));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
});

afterEach(() => {
  vi.useRealTimers();
});

function makeItem(name: string, slot: number, count = 1, stackSize = 1) {
  return { name, slot, type: slot + 100, count, stackSize, metadata: 0 };
}

function makeFullBagBot(options: { includeHotbarWeapon?: boolean } = {}) {
  const bot = new EventEmitter() as unknown as Record<string, any> & EventEmitter;
  const attacks: number[] = [];
  const quickBarCalls: number[] = [];
  const slots: Array<ReturnType<typeof makeItem> | null> = Array(46).fill(null);

  for (let s = 9; s < 45; s++) {
    slots[s] = makeItem('cobblestone', s, 64, 64);
  }
  slots[9] = makeItem('netherite_sword', 9, 1, 1);
  if (options.includeHotbarWeapon) {
    slots[37] = makeItem('iron_sword', 37, 1, 1);
  }
  const cursorPickaxe = makeItem('diamond_pickaxe', -1, 1, 1);

  bot.entity = {
    id: 1,
    position: new Vec3(0.5, 64, 0.5),
    yaw: 0,
    velocity: new Vec3(0, 0, 0),
    onGround: true,
  };
  bot.health = 20;
  bot.quickBarSlot = 0;
  bot.heldItem = slots[36];
  bot.supportFeature = (feature: string) => feature === 'stateIdUsed';
  bot.getEquipmentDestSlot = (dest: string) => (dest === 'hand' ? 36 + (bot.quickBarSlot ?? 0) : 45);
  bot.setQuickBarSlot = (index: number) => {
    quickBarCalls.push(index);
    bot.quickBarSlot = index;
    bot.heldItem = slots[36 + index];
  };
  bot.inventory = {
    hotbarStart: 36,
    inventoryStart: 9,
    inventoryEnd: 45,
    slots,
    selectedItem: cursorPickaxe,
    items: () => slots.slice(9, 45).filter(Boolean),
  };
  bot.currentWindow = null;
  bot.registry = { entitiesByName: { piglin: { metadataKeys: ['flags', 'baby'] } } };
  bot.entities = {
    7: {
      id: 7,
      name: 'skeleton',
      isValid: true,
      position: new Vec3(2.2, 64, 0.5),
      height: 1.95,
      width: 0.6,
      velocity: { x: 0, y: 0, z: 0 },
    },
  };
  bot.equip = async () => {
    throw new Error('should not use unconfirmed bot.equip under stateIdUsed');
  };
  bot.lookAt = async () => {};
  bot.attack = (target: { id: number }) => { attacks.push(target.id); };
  bot.setControlState = () => {};
  bot.controlState = {};
  bot.blockAt = (p: { y: number }) => ({
    name: p.y < 64 ? 'stone' : 'air',
    boundingBox: p.y < 64 ? 'block' : 'empty',
    getProperties: () => ({}),
    shapes: p.y < 64 ? [[0, 0, 0, 1, 1, 1]] : [],
  });
  bot.world = { raycast: () => null };
  bot.pathfinder = { setGoal: () => {} };

  return { bot: bot as unknown as Bot & EventEmitter, attacks, quickBarCalls };
}

function makeTuning(over: Partial<CombatTuning> = {}): CombatTuning {
  return {
    enabled: true,
    engageRadius: 3,
    chaseMax: 6,
    maxSec: 30,
    space: 2.6,
    busyRatio: 60,
    cooldownSec: 60,
    fleeHealth: 10,
    fight: 'auto',
    ...over,
  };
}

function connectInventory(bot: Bot) {
  const registry = mineflayerRequire('prismarine-registry')('1.21.11');
  const Item = mineflayerRequire('prismarine-item')(registry);
  const inventory = bot.inventory.items().map(item => [item.slot, new Item(registry.itemsByName[item.name].id, item.count)] as const);
  const cursor = new Item(registry.itemsByName.diamond_pickaxe.id, 1);
  const clicks: Array<{ slot: number; cursorItem: unknown }> = [];
  const client = Object.assign(new EventEmitter(), {
    write(name: string, packet: { slot: number; cursorItem: unknown }) {
      if (name === 'window_click') clicks.push(packet);
    },
  });
  Object.assign(bot, { _client: client, version: '1.21.11', registry, QUICK_BAR_START: 36,
    supportFeature: (name: string) => registry.supportFeature(name) });
  mineflayerRequire('mineflayer/lib/plugins/inventory.js')(bot, { hideErrors: true });
  installInventoryWindowSyncGuard(bot);
  installInventoryClickSync(bot);
  let stateId = 0;
  const slots = bot.inventory.slots.map(() => Item.toNotch(null));
  for (const [slot, item] of inventory) slots[slot] = Item.toNotch(item);
  const sendInventory = (carriedItem: unknown) => client.emit('window_items', {
    windowId: bot.inventory.id, stateId: ++stateId, items: slots, carriedItem,
  });
  sendInventory(Item.toNotch(cursor));
  return { clicks, acknowledgeEmptyCursor: () => sendInventory(Item.toNotch(null)) };
}

describe('combat cursor deadlock recovery', () => {
  it('falls back to a hotbar melee weapon via setQuickBarSlot when cursor-return fails on a full bag', async () => {
    const diag = new MinecraftLog();
    const { bot, attacks, quickBarCalls } = makeFullBagBot({ includeHotbarWeapon: true });
    expect(bestHotbarWeapon(bot)?.name).toBe('iron_sword');

    const events: string[] = [];
    const session = new CombatSession({
      diag,
      getBot: () => bot,
      tuning: () => makeTuning(),
      envBusy: () => false,
      suspendTasks: () => {},
      resumeTasks: () => null,
      emit: (text) => events.push(text),
      log,
    });

    expect(session.onHurtBy(7, 'skeleton')).toBe(true);
    await vi.advanceTimersByTimeAsync(20);

    expect(quickBarCalls).toEqual([1]);
    expect(bot.heldItem?.name).toBe('iron_sword');
    expect(events.some(t => t.includes('改用快捷栏里的铁剑迎敌'))).toBe(true);
    expect(diag.after(0).find(e => e.event === 'arm-hotbar-fallback')?.data).toMatchObject({
      weapon: 'netherite_sword',
      fallback: 'iron_sword',
      slot: 37,
    });

    // Advance physics ticks across swing prep/cooldown with the hotbar iron_sword instead of retreating.
    for (let i = 0; i < 30; i++) {
      bot.emit('physicsTick');
      await vi.advanceTimersByTimeAsync(50);
    }
    expect(attacks).toContain(7);
    session.stop();
  });

  it('allows queue:"now" toss({ cursor: true }) to preempt hurt retreat and protects it via exec.equipping', async () => {
    const diag = new MinecraftLog();
    const { bot, attacks } = makeFullBagBot({ includeHotbarWeapon: false });
    const { clicks, acknowledgeEmptyCursor } = connectInventory(bot);
    const reports: TaskReport[] = [];
    let nextId = 0;
    let exec!: Executor;

    const session = new CombatSession({
      diag,
      getBot: () => bot,
      tuning: () => makeTuning(),
      envBusy: () => false,
      taskEquipping: () => exec?.equipping ?? false,
      suspendTasks: (reason) => exec.suspend(reason),
      resumeTasks: () => exec.resume(),
      emit: () => {},
      log,
    });
    exec = new Executor({
      getBot: () => bot,
      report: r => reports.push(r),
      log,
      nextId: () => ++nextId,
      busyWith: () => (session.active ? '正在跟怪打' : null),
      stopCombat: (first) => session.standDown(first),
    });

    try {
      expect(session.onHurtBy(7, 'skeleton')).toBe(true);
      await vi.advanceTimersByTimeAsync(50);
      // equipHandConfirmed failed -> transitioned to retreating while recently hurt.
      bot.emit('physicsTick');
      await vi.advanceTimersByTimeAsync(50);
      expect(session.active).toBe(true);

      // Even immediately after taking arrow damage during retreat, cursor toss must preempt!
      expect(session.onHurtBy(7, 'skeleton')).toBe(true);
      const wrongItem = exec.submitDetailed([{ skill: 'toss', item: 'iron_pickaxe', count: 1, cursor: true }], 'now');
      expect(wrongItem).toMatchObject({ accepted: false, rejection: { rule: 'toss.cursor' } });
      const wrongCount = exec.submitDetailed([{ skill: 'toss', item: 'diamond_pickaxe', count: 2, cursor: true }], 'now');
      expect(wrongCount).toMatchObject({ accepted: false, rejection: { rule: 'toss.cursor' } });
      const directional = exec.submitDetailed([{ skill: 'toss', item: 'diamond_pickaxe', count: 1, cursor: true, at: [2, 64, 0] }], 'now');
      expect(directional).toMatchObject({ accepted: false, rejection: { rule: 'toss.cursor' } });
      expect(session.active).toBe(true);
      expect(clicks).toEqual([]);
      const receipt = exec.submit([{ skill: 'toss', item: 'diamond_pickaxe', count: 1, cursor: true }], 'now');
      expect(receipt).toContain('已经放开手');
      expect(session.active).toBe(false);
      expect(exec.equipping).toBe(true);

      // Incoming arrow hits while toss({ cursor: true }) is resolving must NOT re-enter combat.
      expect(session.onHurtBy(7, 'skeleton')).toBe(true);
      await vi.advanceTimersByTimeAsync(100);
      expect(session.active).toBe(false);
      expect(attacks).toEqual([]);
      expect(clicks).toHaveLength(1);
      expect(clicks[0].slot).toBe(-999);
      expect(reports).toEqual([]);
      acknowledgeEmptyCursor();
      await vi.advanceTimersByTimeAsync(300);
      expect(bot.inventory.selectedItem).toBeNull();
      expect(reports).toEqual([expect.objectContaining({ kind: 'done',
        steps: [expect.objectContaining({ decision: expect.objectContaining({ status: 'completed' }) })] })]);
      expect(exec.equipping).toBe(false);
    } finally {
      session.stop();
    }
  });

  it('yields stalled retreat early after equip failure instead of holding body for 240s, while preserving normal stalled retreat', async () => {
    const diag = new MinecraftLog();
    const { bot } = makeFullBagBot({ includeHotbarWeapon: false });
    // Surround bot with stone walls so movement stalls in every direction.
    (bot as unknown as Record<string, any>).blockAt = (p: { x: number; y: number; z: number }) => {
      const solid = p.y < 64 || Math.abs(Math.floor(p.x)) >= 1 || Math.abs(Math.floor(p.z)) >= 1;
      return {
        name: solid ? 'stone' : 'air',
        boundingBox: solid ? 'block' : 'empty',
        getProperties: () => ({}),
        shapes: solid ? [[0, 0, 0, 1, 1, 1]] : [],
      };
    };

    const events: string[] = [];
    const results: Array<{ reason: string }> = [];
    let resumed = 0;
    const session = new CombatSession({
      diag,
      getBot: () => bot,
      tuning: () => makeTuning({ maxSec: 240 }),
      envBusy: () => false,
      suspendTasks: () => {},
      resumeTasks: () => { resumed++; return null; },
      emit: (text) => events.push(text),
      report: (r) => results.push({ reason: r.reason }),
      log,
    });

    expect(session.onHurtBy(7, 'skeleton')).toBe(true);
    await vi.advanceTimersByTimeAsync(20);
    // Tick once -> meleeHandReady sees failed attempt -> begins retreat with fromEquipFailure=true.
    bot.emit('physicsTick');
    await vi.advanceTimersByTimeAsync(100);

    // Simulate arrow hits + 8s timeout while cornered/stalled.
    session.onHurtBy(7, 'skeleton');
    session.onHurtBy(7, 'skeleton');
    Object.assign(session as unknown as Record<string, unknown>, {
      retreatStartedAt: Date.now() - 9_000,
      retreatProgressAt: Date.now() - 9_000,
    });
    bot.emit('physicsTick');

    expect(session.active).toBe(false);
    expect(resumed).toBe(1);
    expect(results).toEqual([{ reason: 'stuck' }]);
    expect(events.some(t => t.includes('先交还身体处理游标或背包'))).toBe(true);
    expect(diag.after(0).find(e => e.event === 'retreat-equip-deadlock')).toBeDefined();
    expect(session.onHurtBy(7, 'skeleton', true)).toBe(true);
    expect(session.active).toBe(false);
    bot.inventory.selectedItem = null;
    expect(session.onHurtBy(7, 'skeleton', true)).toBe(true);
    expect(session.active).toBe(true);

    // Verify normal low-HP stalled retreat (no equip failure) still emits retreat-extended and does not yield early.
    const normalDiag = new MinecraftLog();
    const { bot: lowHpBot } = makeFullBagBot({ includeHotbarWeapon: false });
    (lowHpBot as unknown as Record<string, any>).health = 5;
    (lowHpBot as unknown as Record<string, any>).entities[7].name = 'zombie';
    (lowHpBot as unknown as Record<string, any>).entities[7].position = new Vec3(5, 64, 0.5);
    const normalSession = new CombatSession({
      diag: normalDiag,
      getBot: () => lowHpBot,
      tuning: () => makeTuning({ maxSec: 240, fleeHealth: 10 }),
      envBusy: () => false,
      suspendTasks: () => {},
      resumeTasks: () => null,
      emit: () => {},
      log,
    });
    normalSession.onHurtBy(7, 'zombie');
    Object.assign(normalSession as unknown as Record<string, unknown>, {
      retreatStartedAt: Date.now() - 9_000,
      retreatProgressAt: Date.now() - 9_000,
    });
    lowHpBot.emit('physicsTick');

    expect(normalSession.active).toBe(true);
    expect(normalDiag.after(0).find(e => e.event === 'retreat-extended')).toBeDefined();
    expect(normalDiag.after(0).find(e => e.event === 'retreat-equip-deadlock')).toBeUndefined();
    normalSession.stop();
  });
});
