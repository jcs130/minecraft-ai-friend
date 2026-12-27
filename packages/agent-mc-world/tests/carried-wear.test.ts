import { createRequire } from 'node:module';
import { expect, it } from 'vitest';
import { CarriedInventoryObserver, carriedInventoryText, routineWear } from '../core/carried-inventory.ts';
import { methodHarness } from './method-harness.ts';

function pick(damage?:number, name='stone_pickaxe') {
  return { type:200, count:1, name, metadata:0,
    components: damage === undefined ? [] : [{type:'damage', data:damage}] };
}

it.each(['1.21.1','1.21.11'])('keeps wear in detailed receipts without new purchases or repeated wakeups (%s)',async version=>{
  const h=methodHarness(version);
  try {
    const world=h.world as any, bot=h.bot as any;
    const slots=bot.inventory.slots;
    bot.inventory.items=()=>slots.slice(9,45).filter(Boolean);
    const damage=(n?:number)=>{slots[9]={...pick(n),type:bot.registry.itemsByName.stone_pickaxe.id};world.reportWorldDelta()};
    const query=()=>world.tools().find((v:any)=>v.name==='mc_bag').handler({detail:'changes'},{role:'test',log:h.host.log});
    const brief=()=>world.requestFacts().parts.find((p:any)=>p.key==='carriedInventory').text;
    damage();
    damage(1);
    const one=brief();
    const first=(await query()).data;
    expect(first.durabilityOnly).toMatchObject({name:'stone_pickaxe',before:131,after:130,max:131});
    expect(first.changes).toHaveLength(2);
    expect(one).toContain('总数未变');
    expect(one).not.toMatch(/0→1|1→0|#[0-9a-f]+/);
    damage(4);
    expect(brief()).toBe(one);
    const second=await query();
    expect(second.data.durabilityOnly).toMatchObject({before:130,after:127});
    expect(second.data.revision).not.toBe(first.revision);
    expect(second.text).toContain('耐久 130→127');
    expect(h.host.pushOpts[h.host.events.findLastIndex(e=>e.meta?.carriedInventory)]?.deliver).toBe(false);
    damage(128);
    expect(brief()).toContain('耐久 127→3');
    expect(h.host.pushOpts[h.host.events.findLastIndex(e=>e.meta?.carriedInventory)]?.deliver).not.toBe(false);
    damage(12);
    expect(brief()).toContain('耐久 3→119');
    expect(h.host.pushOpts[h.host.events.findLastIndex(e=>e.meta?.carriedInventory)]?.deliver).not.toBe(false);
    slots[9]=null;
    world.reportWorldDelta();
    expect((await query()).data.durabilityOnly).toBeUndefined();
    expect(brief()).toContain('1→0');
  } finally { h.close(); }
});

it.each(['move','rename','enchant','other','also food','trade','repair data','removed','second','invalid','custom max'])(
  'requires only the damage on a unique same-slot tool to change: %s', mode=>{
    const slots=Array(46).fill(null),o=new CarriedInventoryObserver();
    slots[9]=pick(3);
    if(mode==='second')slots[10]=pick(5);
    if(mode==='other')slots[9]=pick(3,'paper');
    o.read(slots,'a',true);
    slots[9]=pick(4);
    switch(mode){
      case 'move': slots[10]=slots[9];slots[9]=null;break;
      case 'rename': slots[9].customName='new'; break;
      case 'enchant': slots[9].components.push({type:'enchantments',data:{levels:[1]}});break;
      case 'other': slots[9]=pick(4,'paper');break;
      case 'also food': slots[10]={name:'bread',type:50,count:1};break;
      case 'trade': slots[9].nbt={value:{Lore:'new'}}; break;
      case 'repair data': slots[9].components.push({type:'repair_cost',data:2});break;
      case 'removed': slots[9].removedComponents=['unbreakable'];break;
      case 'invalid': slots[9]=pick(-1);break;
      case 'custom max': slots[9].components.push({type:'max_damage',data:80});break;
    }
    const after=o.read(slots,'b',true);
    expect(after.changed).toBe(true);
    expect(after.reading.durabilityOnly).toBeUndefined();
    expect(carriedInventoryText(after.reading)).not.toContain('总数未变');
  });

const dep = createRequire(createRequire(import.meta.url).resolve('mineflayer'));

it.each(['1.21.1', '1.21.11'])('recognizes ordinary wear after decoding real set_slot packets (%s)', version => {
  const registry = dep('prismarine-registry')(version);
  const Item = dep('prismarine-item')(registry);
  const protocol = dep('minecraft-protocol');
  const writer = protocol.createSerializer({ state: 'play', isServer: true, version });
  const reader = protocol.createDeserializer({ state: 'play', isServer: false, version });
  const slots = Array(46).fill(null);
  const observer = new CarriedInventoryObserver();
  function update(damage?: number, custom = false) {
    const item = Item.toNotch(new Item(registry.itemsByName.stone_pickaxe.id, 1));
    if (damage != null) {
      item.components = [{ type: 'damage', data: damage }];
      item.addedComponentCount = 1;
    }
    const packet = writer.createPacketBuffer({
      name: 'set_slot', params: { windowId: 0, stateId: 1, slot: 9, item },
    });
    const decoded = reader.parsePacketBuffer(packet).data.params;
    const stack = Item.fromNotch(decoded.item);
    // Mineflayer can retain legacy NBT alongside the modern component patch.
    if (custom) stack.nbt = { type: 'compound', name: '', value: {
      ...stack.nbt?.value, owner: { type: 'string', value: 'changed' }
    } };
    slots[decoded.slot] = stack;
    return observer.read(slots, new Date().toISOString(), true).reading;
  }
  update();
  const first = update(1);
  expect(first.durabilityOnly).toMatchObject({ before: 131, after: 130 });
  expect(routineWear(first)).toBe(true);
  expect(routineWear(update(9))).toBe(true);
  expect(routineWear(update(130))).toBe(false);
  const repair = update(7);
  expect(repair.durabilityOnly).toMatchObject({ before: 1, after: 124 });
  expect(routineWear(repair)).toBe(false);
  const variant = update(8, true);
  expect(variant.durabilityOnly).toBeUndefined();
  expect(variant.changes).toHaveLength(2);
});

it.each(['1.21.1','1.21.11'])('remembers a published hotbar move before a later wear packet (%s)', version => {
  const load = createRequire(createRequire(import.meta.url).resolve('mineflayer'));
  const registry = load('prismarine-registry')(version);
  const Item = load('prismarine-item')(registry);
  const protocol = load('minecraft-protocol');
  const writer = protocol.createSerializer({ state: 'play', isServer: true, version });
  const reader = protocol.createDeserializer({ state: 'play', isServer: false, version });
  const o = new CarriedInventoryObserver(), slots = Array(46).fill(null);
  function at(slot: number, damage: number, publish = true) {
    const item = Item.toNotch(new Item(registry.itemsByName.wooden_hoe.id, 1));
    item.components = [{ type: 'damage', data: damage }];
    item.addedComponentCount = 1;
    const packet = writer.createPacketBuffer({ name:'set_slot', params:{ windowId:0, stateId:1, slot, item } });
    const update = reader.parsePacketBuffer(packet).data.params;
    slots.fill(null);
    slots[update.slot] = Item.fromNotch(update.item);
    return o.read(slots, 'slot-' + slot + '-' + damage, publish);
  }
  const baseline = at(9, 2);
  const moved = at(36, 2);
  expect(moved.changed).toBe(false);
  expect(moved.reading.revision).toBe(baseline.reading.revision);
  const wear = at(36, 3);
  expect(wear.reading.durabilityOnly).toMatchObject({ name:'wooden_hoe', before:57, after:56 });
  expect(routineWear(wear.reading)).toBe(true);
  const preview = at(9, 3, false);
  expect(preview.changed).toBe(false);
  const ambiguous = at(9, 4);
  expect(ambiguous.reading.durabilityOnly).toBeUndefined();
  expect(routineWear(ambiguous.reading)).toBe(false);
  expect(carriedInventoryText(ambiguous.reading)).toContain('同类净变化 0');
  expect(ambiguous.reading.changes).toHaveLength(2);
});

it('distinguishes a simultaneous slot and variant change from stock loss without muting the event', () => {
  const o = new CarriedInventoryObserver(), slots = Array(46).fill(null);
  slots[9] = pick(1);
  o.read(slots, 'before', true);
  slots[9] = null;
  slots[36] = pick(2);
  const { reading } = o.read(slots, 'after', true);
  expect(routineWear(reading)).toBe(false);
  expect(carriedInventoryText(reading)).toContain('同类净变化 0');
  expect(carriedInventoryText(reading)).not.toContain('仅耐久');
  expect(carriedInventoryText({ ...reading, omittedChanges: 1 })).not.toContain('同类净变化 0');
  expect(carriedInventoryText({ ...reading, offset: 2 })).not.toContain('同类净变化 0');
  slots[36] = null;
  const lost = o.read(slots, 'lost', true).reading;
  expect(carriedInventoryText(lost)).not.toContain('同类净变化 0');
  expect(carriedInventoryText(lost)).toContain('1→0');
});
