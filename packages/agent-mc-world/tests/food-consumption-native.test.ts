import { Vec3 } from 'vec3';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import type { Bot } from 'mineflayer';
import { afterEach, expect, it, vi } from 'vitest';
import { skillEat, consumeHeldFood, equipNamed } from '../core/skills-craft.ts';
import { installInventoryClickSync } from '../core/inventory-click-sync.ts';
import { installInventoryWindowSyncGuard } from '../core/inventory-window-sync.ts';
import { lastAteOf } from '../core/placed-ledger.ts';
import { stepDecision } from '../core/step-decision.ts';

const require = createRequire(import.meta.url), mf = createRequire(require.resolve('mineflayer'));

/** Pinned inventory/consume plugin with independent server slots and selected hand. */
function foodServer(version = '1.21.1', protectShortcut = true) {
  const registry = require('minecraft-data')(version), Item = mf('prismarine-item')(registry);
  const server = mf('prismarine-windows')(version).createWindow(0, 'minecraft:inventory', 'Inventory');
  const client = Object.assign(new EventEmitter(), { write: (_name: string, _packet: any) => {} });
  const bot = Object.assign(new EventEmitter(), {
    registry, version, _client: client, QUICK_BAR_START: 36,
    entity: { id: 7, yaw: 0, pitch: 0, effects: {} }, game: { gameMode: 'survival' },
    supportFeature: (name: string) => registry.supportFeature(name),
    getEquipmentDestSlot: (name: string) => name === 'hand' ? 36 + bot.quickBarSlot : 45,
  }) as unknown as Bot;
  mf('mineflayer/lib/plugins/inventory.js')(bot, { hideErrors: true });
  mf('mineflayer/lib/plugins/simple_inventory.js')(bot);
  mf('mineflayer/lib/plugins/health.js')(bot, { respawn: false });
  bot.quickBarSlot = 0;
  let stateId = 0, selected = 0, onUse: () => void = () => {};
  const packets: Array<{ name: string; packet: any }> = [];
  const full = () => client.emit('window_items', { windowId: 0, stateId: ++stateId,
    items: server.slots.map((item: unknown) => Item.toNotch(item)), carriedItem: Item.toNotch(server.selectedItem) });
  const seed = (slot: number, name: string, count = 1, custom = false) => {
    const item = new Item(registry.itemsByName[name].id, count);
    if (custom) {
      const name = { type: 'custom_name', data: { type: 'string', value: 'Protected shortcut' } };
      item.components.push(name); item.componentMap.set(name.type, name);
    }
    server.updateSlot(slot, item);
  };
  const health = (food: number) => client.emit('update_health', { health: 10, food, foodSaturation: 0 });
  client.write = (name, packet) => {
    packets.push({ name, packet: structuredClone(packet) });
    if (name === 'held_item_slot') selected = packet.slotId;
    if (name === 'window_click') {
      const protectedMove = protectShortcut && (packet.slot === 36 || packet.mode === 2 && packet.mouseButton === 0);
      if (!protectedMove) server.acceptClick({ ...packet, item: server.slots[packet.slot] });
      setTimeout(full, 50);
    }
    if (name === 'use_item') onUse();
  };
  installInventoryWindowSyncGuard(bot); installInventoryClickSync(bot);
  for (let slot = 9; slot < 45; slot++) seed(slot, 'stone');
  seed(36, 'player_head', 1, true); seed(9, 'cooked_cod', 2); full(); health(2);
  return { bot, client, server, packets, full, seed, health,
    hand: () => server.slots[36 + selected],
    use: (handler: () => void) => { onUse = handler; },
    finish: () => client.emit('entity_status', { entityId: bot.entity.id, entityStatus: 9 }),
    lose: (slot: number, count: number) => {
      const old = server.slots[slot];
      server.updateSlot(slot, old.count > count ? new Item(old.type, old.count - count) : null); full();
    },
  };
}

afterEach(() => vi.useRealTimers());

it('consumes an exact namespaced vanilla food once without treating other namespaces as vanilla',async()=>{
  vi.useFakeTimers();const r=foodServer();r.seed(9,'golden_apple',3);r.full();
  await expect(skillEat(r.bot,'other:golden_apple')).rejects.toThrow('other:golden_apple');
  expect(r.packets.some(p=>p.name==='use_item')).toBe(false);
  r.use(()=>{expect(r.hand()?.name).toBe('golden_apple');setTimeout(()=>{r.lose(37,1);r.health(6);r.finish();},1600);});
  const result=skillEat(r.bot,'minecraft:golden_apple');await vi.runAllTimersAsync();
  expect(await result).toContain('饥饿 2 → 6');expect(r.server.slots[37]?.count).toBe(2);
  expect(r.packets.filter(p=>p.name==='use_item')).toHaveLength(1);
});

it('recovers a localized food request using the returned exact ID without replaying consumption', async () => {
  vi.useFakeTimers(); const r = foodServer();
  r.seed(9, 'cooked_beef', 19); r.full();
  await expect(skillEat(r.bot, '牛排')).rejects.toThrow('cooked_beef');
  expect(r.packets.some(p => p.name === 'use_item')).toBe(false);
  r.use(() => {
    expect(r.hand()?.name).toBe('cooked_beef');
    setTimeout(() => { r.lose(37, 1); r.health(10); r.finish(); }, 1_600);
  });
  const result = skillEat(r.bot, 'cooked_beef');
  await vi.runAllTimersAsync();
  expect(await result).toContain('饥饿 2 → 10');
  expect(r.server.slots[37]?.count).toBe(18);
  expect(r.packets.filter(p => p.name === 'use_item')).toHaveLength(1);
});

it.each(['1.21.1', '1.20.6'])('eats stored food after the real %s swap ACK without activating a protected shortcut', async version => {
  vi.useFakeTimers(); const r = foodServer(version);
  r.use(() => {
    expect(r.hand()?.name).toBe('cooked_cod');
    setTimeout(() => { r.lose(37, 1); r.health(7); r.finish(); }, 1_600);
  });
  const result = skillEat(r.bot, 'cooked_cod').then(text => ({ text }), error => ({ error }));
  await vi.advanceTimersByTimeAsync(49);
  expect(r.packets.some(p => p.name === 'use_item')).toBe(false);
  await vi.runAllTimersAsync(); expect(await result).toMatchObject({ text: expect.stringContaining('饥饿 2 → 7') });
  expect(r.server.slots[36]?.name).toBe('player_head');
  expect(r.server.slots[37]?.count).toBe(1);
  expect(r.packets.filter(p => p.name === 'use_item')).toHaveLength(1);
  expect(lastAteOf(r.bot)).not.toBeNull();
});

it('uses the confirmed hand path for named item interaction too', async () => {
  vi.useFakeTimers(); const r = foodServer();
  const result = equipNamed(r.bot, 'cooked_cod').then(text => ({ text }), error => ({ error }));
  await vi.runAllTimersAsync(); expect(await result).toEqual({ text: 'cooked_cod' });
  expect(r.hand()?.name).toBe('cooked_cod');
  expect(r.server.slots[36]?.name).toBe('player_head');
  expect(r.packets.some(p => p.name === 'use_item')).toBe(false);
});

it('does not record eating when a window replaces the inventory and two food items disappear', async () => {
  vi.useFakeTimers(); const r = foodServer('1.21.1', false);
  r.server.updateSlot(9, null);
  r.seed(36, 'cooked_cod', 2); r.full();
  r.use(() => {
    r.lose(36, 2);
    r.client.emit('open_window', { windowId: 1, inventoryType: 5, windowTitle: '{"text":"Container"}' });
    r.finish();
  });
  const result = consumeHeldFood(r.bot, 'cooked_cod');
  const rejected = expect(result).rejects.toMatchObject({ code: 'food-consumption-unconfirmed' });
  await vi.runAllTimersAsync(); await rejected;
  expect(stepDecision('fail', 'food-consumption-unconfirmed')).toMatchObject({ status: 'unknown', retryable: false,
    continue_when: expect.stringContaining('do not replay'), next_safe_read: { tool: 'mc_bag' } });
  expect(lastAteOf(r.bot)).toBeNull();
  expect(r.packets.filter(p => p.name === 'use_item')).toHaveLength(1);
});

it('keeps abnormal multi-item loss out of the meal ledger even without an open window', async () => {
  vi.useFakeTimers(); const r = foodServer('1.21.1', false);
  r.server.updateSlot(9, null);
  r.seed(36, 'cooked_cod', 2); r.full();
  r.use(() => { r.lose(36, 2); r.health(7); r.finish(); });
  const result = consumeHeldFood(r.bot, 'cooked_cod');
  const rejected = expect(result).rejects.toMatchObject({ code: 'food-consumption-unconfirmed', message: expect.stringContaining('2 → 0') });
  await vi.runAllTimersAsync(); await rejected;
  expect(lastAteOf(r.bot)).toBeNull();
});

it('does not equate a held-item change or single lost item with confirmed eating', async () => {
  vi.useFakeTimers(); const r = foodServer('1.21.1', false);
  r.server.updateSlot(9, null);
  r.seed(36, 'cooked_cod', 2); r.full();
  r.use(() => { r.lose(36, 1); }); // Native consume resolves on heldItemChanged, no consume status or nutrition.
  const result = consumeHeldFood(r.bot, 'cooked_cod');
  const rejected = expect(result).rejects.toMatchObject({ code: 'food-consumption-unconfirmed' });
  await vi.runAllTimersAsync(); await rejected;
  expect(lastAteOf(r.bot)).toBeNull();
});

it('accepts a genuine golden apple consumption with unchanged hunger', async () => {
  vi.useFakeTimers(); const r = foodServer('1.21.1', false);
  r.seed(36, 'golden_apple', 2); r.full(); r.health(20);
  r.use(() => { r.lose(36, 1); r.finish(); });
  const result = consumeHeldFood(r.bot, 'golden_apple');
  const success = expect(result).resolves.toContain('饥饿 20 → 20');
  await vi.runAllTimersAsync(); await success;
  expect(lastAteOf(r.bot)).not.toBeNull();
});

it('waits for a delayed nutrition packet after native heldItemChanged resolves early', async () => {
  vi.useFakeTimers(); const r = foodServer('1.21.1', false);
  r.server.updateSlot(9, null); r.seed(36, 'cooked_cod', 2); r.full();
  const listeners = r.client.listenerCount('entity_status');
  r.use(() => { r.lose(36, 1); setTimeout(() => r.health(7), 700); });
  const result = consumeHeldFood(r.bot, 'cooked_cod');
  await vi.advanceTimersByTimeAsync(500); expect(lastAteOf(r.bot)).toBeNull();
  await vi.runAllTimersAsync(); expect(await result).toContain('2 → 7');
  expect(r.client.listenerCount('entity_status')).toBe(listeners);
});

it('does not use food after its task loses control while the hand swap awaits ACK', async () => {
  vi.useFakeTimers(); const r = foodServer(); let active = true;
  const result = skillEat(r.bot, 'cooked_cod', () => { if (!active) throw new Error('Task cancelled'); })
    .then(text => ({ text }), error => ({ error }));
  await vi.advanceTimersByTimeAsync(10); active = false;
  await vi.runAllTimersAsync(); expect(await result).toMatchObject({ error: expect.any(Error) });
  expect(r.packets.some(p => p.name === 'use_item')).toBe(false);
  expect(lastAteOf(r.bot)).toBeNull();
});

it('reports a real milk drink without treating it as a meal', async () => {
  vi.useFakeTimers(); const r = foodServer('1.21.1', false);
  r.seed(36, 'milk_bucket'); r.full();
  r.use(() => { r.seed(36, 'bucket'); r.full(); r.finish(); });
  const result = consumeHeldFood(r.bot, 'milk_bucket');
  await vi.runAllTimersAsync(); expect(await result).toContain('喝了');
  expect(lastAteOf(r.bot)).toBeNull();
});

it.each([
  ['1.21.1', 'oak_sign', 'direct'],
  ['1.21.1', 'oak_wall_sign', 'above-table'],
  ['1.21.11', 'spruce_hanging_sign', 'direct'],
  ['1.21.11', 'spruce_wall_hanging_sign', 'above-table'],
  ['1.21.1', 'oak_wall_sign', 'behind-stone'],
  ['1.21.11', 'oak_sign', 'behind-stone'],
])('checks the native %s meal ray against selectable %s (%s)', async (version, sign, layout) => {
  vi.useFakeTimers();
  const r = foodServer(version);
  const Block = mf('prismarine-block')(r.bot.registry);
  const WorldSync = mf('prismarine-world/src/worldsync.js');
  const cell = (p: Vec3) => {
    if (layout === 'behind-stone' && p.y === 71 && p.z === -2) return 'stone';
    if (p.z !== -3) return 'air';
    if (layout === 'above-table' && p.y === 71) return 'crafting_table';
    return p.y === (layout === 'above-table' ? 72 : 71) ? sign : 'air';
  };
  const world = {
    getBlock(pos: Vec3) {
      const position = pos.floored();
      const block = Block.fromStateId(r.bot.registry.blocksByName[cell(position)].defaultState);
      block.position = position;
      return block;
    },
    raycast: WorldSync.prototype.raycast,
  };
  const look = vi.fn(async (_yaw: number, pitch: number) => { r.bot.entity.pitch = pitch; });
  Object.assign(r.bot.entity, { position: new Vec3(.5, 70, .5), yaw: 0, pitch: 0 });
  Object.assign(r.bot, { world, look });
  const pitch = layout === 'above-table' ? .18 : 0;
  const hit = world.raycast(new Vec3(.5, 71.62, .5), new Vec3(0, Math.sin(pitch), -Math.cos(pitch)), 5);
  expect(hit?.name).toBe(layout === 'behind-stone' ? 'stone' : undefined);
  let usedPitch = -1;
  r.use(() => {
    usedPitch = r.bot.entity.pitch;
    setTimeout(() => { r.lose(37, 1); r.health(7); r.finish(); }, 1600);
  });
  const result = skillEat(r.bot, 'cooked_cod');
  await vi.runAllTimersAsync();
  expect(await result).toContain('饥饿 2 → 7');
  if (layout === 'behind-stone') {
    expect(look).not.toHaveBeenCalled();
    expect(usedPitch).toBe(0);
  } else {
    // The near face of the sign is 2.5 blocks ahead. Clear its entire cell
    // before transmitting use, including when looking up from the workbench.
    expect(71.62 + Math.tan(usedPitch) * 2.5).toBeGreaterThan(layout === 'direct' ? 72 : 73);
  }
  expect(r.packets.filter(p => p.name === 'use_item')).toHaveLength(1);
});

it.each(['chest','barrel','furnace','shulker_box','cartography_table','ender_chest'])('aims off %s before the only food use, without sending clicks to a container',async name=>{
  vi.useFakeTimers();
  const r=foodServer();
  Object.assign(r.bot.entity,{position:new Vec3(0,70,0),yaw:0,pitch:0});
  const look=vi.fn(async(yaw:number,pitch:number)=>{r.bot.entity.pitch=pitch;});
  Object.assign(r.bot,{look,world:{raycast:(_:Vec3,dir:Vec3)=>dir.y<0.1?{name}:null}});
  r.use(()=>{
    expect(r.bot.entity.pitch).toBeGreaterThan(0.1);
    setTimeout(()=>{r.lose(37,1);r.health(7);r.finish();},1600);
  });
  const result=skillEat(r.bot,'cooked_cod');await vi.runAllTimersAsync();
  expect(await result).toContain('饥饿 2 → 7');
  expect(look).toHaveBeenCalledWith(0,expect.any(Number),true);
  expect(r.packets.filter(p=>p.name==='use_item')).toHaveLength(1);
});
it.each(['blocked','cancelled','changed','clear'])('meal preflight respects %s sight and ownership',async scenario=>{
  vi.useFakeTimers();
  const r=foodServer();let cancelled=false;
  Object.assign(r.bot.entity,{position:new Vec3(0,70,0),yaw:0,pitch:0});
  const look=vi.fn(async(yaw:number,pitch:number)=>{
    r.bot.entity.pitch=pitch; cancelled=scenario==='cancelled';
  });
  Object.assign(r.bot,{look,world:{raycast:(_:Vec3,dir:Vec3)=>scenario==='clear'?{name:'stone'}:
    scenario==='blocked'||dir.y===0||(scenario==='changed'&&r.bot.entity.pitch!==0)?{name:'chest'}:null}});
  r.use(()=>setTimeout(()=>{r.lose(37,1);r.health(7);r.finish();},1600));
  const result=skillEat(r.bot,'cooked_cod',()=>{if(cancelled)throw Error('ownership changed')}).catch(e=>e);
  await vi.runAllTimersAsync();
  const action=await result;
  if(scenario==='clear')expect(action).toContain('饥饿 2 → 7');
  else if(scenario==='cancelled')expect(action.message).toBe('ownership changed');
  else expect(action.code).toBe('target-not-ready');
  expect(look).toHaveBeenCalledTimes(['cancelled','changed'].includes(scenario)?1:0);
  expect(r.packets.filter(p=>p.name==='use_item')).toHaveLength(scenario==='clear'?1:0);
});

it('can turn away from a wall of chests to eat once without moving or clicking the container',async()=>{
  vi.useFakeTimers();
  const r=foodServer(),position=new Vec3(0,70,0);
  Object.assign(r.bot.entity,{position,yaw:0,pitch:0});
  const look=vi.fn(async(yaw:number,pitch:number)=>{Object.assign(r.bot.entity,{pitch,yaw});});
  Object.assign(r.bot,{look,world:{raycast:(_:Vec3,dir:Vec3)=>Math.abs(dir.x)<0.5?{name:'chest'}:null}});
  r.use(()=>setTimeout(()=>{r.lose(37,1);r.health(7);r.finish();},1600));
  const result=skillEat(r.bot,'cooked_cod',()=>{}).catch(e=>e);
  await vi.runAllTimersAsync();
  expect(String(await result)).toContain('饥饿 2 → 7');
  expect(r.bot.entity.position).toEqual(position);
  expect(look).toHaveBeenCalledTimes(1);
  expect(look.mock.calls[0][0]).not.toBe(0);
  expect(r.packets.filter(p=>p.name==='use_item')).toHaveLength(1);
});
