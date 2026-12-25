import '../core/dependency-patches.ts';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { afterEach, expect, it, vi } from 'vitest';
import { rideDrive, useBoat, skillRide } from '../core/skills-interact.ts';
import { noSuchItem } from '../core/inventory.ts';
import { skillPickup } from '../core/skills-container.ts';
import { localBoatHint, recoverBoat } from '../core/boat-recovery.ts';
import { methodHarness } from './method-harness.ts';
import {createRequire} from 'node:module';
import pathfinder from 'mineflayer-pathfinder';

afterEach(() => vi.useRealTimers());

it('does not approach a boat before discovering a confirmed full hand and bag',async()=>{
  const h=methodHarness('1.21.11'),bot=h.bot as unknown as Bot;
  try {
    Object.assign(bot.world,{raycast:()=>null});
    bot.entities[19]={id:19,name:'oak_boat',type:'other',isValid:true,position:new Vec3(6.5,64,.5),width:1.4,height:.6,passengers:[]} as never;
    const stack={name:'lead',count:1,type:bot.registry.itemsByName.lead!.id};
    bot.inventory.slots.fill(stack as never,9,45);
    const approach=vi.fn(),unequip=vi.fn(),mount=vi.fn();
    Object.assign(bot,{heldItem:stack,unequip,mount,pathfinder:{goto:approach,setGoal:approach}});
    await expect(skillRide(bot,{skill:'ride',target:'boat',entityId:19},{aborted:()=>false} as never)).rejects.toThrow(/背包已满.*未靠近/u);
    expect(approach).not.toHaveBeenCalled();
    expect(unequip).not.toHaveBeenCalled();
    expect(mount).not.toHaveBeenCalled();
  } finally { h.close(); }
});

it.each([true,false])('uses the native passenger acknowledgement before driving a chosen boat: acknowledged=%s',async acknowledge=>{
  vi.useFakeTimers();const h=methodHarness('1.21.1'),bot=h.bot as unknown as Bot;
  for(let x=-2;x<=10;x++)for(let z=-2;z<=2;z++)h.set(x,63,z,'water');
  const req=createRequire(createRequire(import.meta.url).resolve('mineflayer'));
  Object.assign(bot,{supportFeature:bot.registry.supportFeature});const self=bot.entity;
  req('mineflayer/lib/plugins/entities.js')(bot);bot.entity=self;bot.entities[self.id]=self;
  const boat={id:9,name:'boat',type:'other',isValid:true,position:new Vec3(1.5,64,.5),width:1.4,height:.6,passengers:[]};
  bot.entities[9]=boat as never;
  Object.assign(bot,{unequip:vi.fn(async()=>{}),lookAt:vi.fn(async()=>{}),getControlState:(key:string)=>h.keys[key]});
  Object.assign(bot.game,{minY:-64,height:384});
  Object.assign(bot.world,{getBlockStateId:(at:any)=>bot.blockAt(at)!.stateId,getColumn:()=>({}),raycast:()=>null}); // open fixture
  pathfinder.pathfinder(bot);
  const packets:{name:string;data:any}[]=[];
  bot._client.write=((name:string,data:any)=>{
    packets.push({name,data});
    if(name==='use_entity'&&acknowledge){bot._client.emit('set_passengers',{entityId:9,passengers:[self.id]});bot.physicsEnabled=false;}
  }) as never;
  try{
    const attempt=skillRide(bot,{skill:'ride',target:'boat',entityId:9},{aborted:()=>false} as never).catch(e=>e);
    await vi.advanceTimersByTimeAsync(4_000);const receipt=await attempt;
    expect(packets.some(p=>p.name==='use_entity'&&p.data.target===9),String(receipt)).toBe(true);
    if(!acknowledge){expect(receipt).toBeInstanceOf(Error);expect(packets.some(p=>p.name==='vehicle_move')).toBe(false);return;}
    expect(receipt).toContain('骑上');expect(bot.vehicle).toBe(bot.entities[9]);
    const drive=rideDrive(bot,{aborted:()=>false} as never,{x:8,y:64,z:0});
    await vi.advanceTimersByTimeAsync(3_000);expect(await drive).toContain('船');
    expect(packets.some(p=>p.name==='vehicle_move')).toBe(true);
    expect(bot.vehicle?.position.x).toBeGreaterThan(6);
    expect(bot.vehicle!.position.distanceTo(new Vec3(8.5,64,.5))).toBeLessThanOrEqual(2.5);
    expect(bot.vehicle).toBe(bot.entities[9]);
  }finally{h.close();}
});

it.each(['1.21.1', '1.21.11'])('round-trips placement identity, boarding, driving, dismount and recovery through the Java %s codec', async version => {
  vi.useFakeTimers();
  const h = methodHarness(version), bot = h.bot as unknown as Bot;
  for (let x = -2; x <= 10; x++) for (let z = -2; z <= 2; z++) h.set(x, 63, z, 'water');
  const req = createRequire(createRequire(import.meta.url).resolve('mineflayer'));
  const protocol = req('minecraft-protocol');
  const session = { state: 'play', version };
  const outgoing = protocol.createSerializer({ ...session, isServer: false });
  const serverReader = protocol.createDeserializer({ ...session, isServer: true });
  const incoming = protocol.createSerializer({ ...session, isServer: true });
  const botReader = protocol.createDeserializer({ ...session, isServer: false });
  const read = (name: string, params: object) => {
    const packet = botReader.parsePacketBuffer(incoming.createPacketBuffer({ name, params })).data;
    bot._client.emit(packet.name, packet.params);
  };
  const self = bot.entity;
  const boatName = version === '1.21.11' ? 'spruce_boat' : 'boat';
  const boatId = 9;
  const item = { name: 'spruce_boat', count: 1, type: bot.registry.itemsByName.spruce_boat.id };
  const ctx = { aborted: () => false } as never;
  Object.assign(bot, { supportFeature: bot.registry.supportFeature, unequip: async () => {}, lookAt: async (p:Vec3) => pointEyes(bot,p),
    waitForTicks: async () => {}, getControlState: (key: string) => h.keys[key] });
  req('mineflayer/lib/plugins/entities.js')(bot);
  bot.entity = self;
  bot.entities[self.id] = self;
  Object.assign(bot.game, { minY: -64, height: 384 });
  Object.assign(bot.world, { getBlockStateId: (at: Vec3) => bot.blockAt(at)!.stateId, getColumn: () => ({}), raycast: () => null });
  bot.inventory.items = (() => item.count ? [item] : []) as never;
  pathfinder.pathfinder(bot);
  const writes: { name: string; params: Record<string, any> }[] = [];
  bot._client.write = ((name: string, params: object) => {
    const packet = serverReader.parsePacketBuffer(outgoing.createPacketBuffer({ name, params })).data;
    writes.push(packet);
    if (packet.name === 'use_entity' && packet.params.target === boatId && packet.params.mouse === 0) {
      read('set_passengers', { entityId: boatId, passengers: [self.id] });
      bot.physicsEnabled = false;
    }
    if ((packet.name === 'player_input' && packet.params.inputs.shift)
      || (packet.name === 'steer_vehicle' && packet.params.jump === 2)) {
      read('set_passengers', { entityId: boatId, passengers: [] });
    }
    if ((packet.name === 'use_entity' && packet.params.target === boatId && packet.params.mouse === 1)
      || (packet.name === 'attack' && packet.params.entityId === boatId)) {
      read('entity_destroy', { entityIds: [boatId] });
      item.count++;
    }
  }) as never;
  async function settle(stage: string, promise: Promise<string>) {
    let ready = false;
    const outcome = promise.catch(err => err as Error).finally(() => { ready = true; });
    for (let elapsed = 0; elapsed < 5000 && !ready; elapsed += 100) await vi.advanceTimersByTimeAsync(100);
    if (!ready) throw new Error(`${stage} did not settle in the protocol fixture`);
    const result = await outcome;
    if (result instanceof Error) throw result;
    return result;
  }
  try {
    const placed = await settle('placement', useBoat(bot, { x: 1, y: 64, z: 0 }, item.name, '云杉木船', async () => {
      item.count--;
      read('spawn_entity', { entityId: boatId, objectUUID: '00000000-0000-0000-0000-000000000009',
        type: bot.registry.entitiesByName[boatName].id, x: 1.5, y: 64, z: .5,
        velocity: { x: 0, y: 0, z: 0 }, pitch: 0, yaw: 0, headPitch: 0, objectData: 0 });
    }));
    expect(placed).toContain('entityId=9');
    expect(bot.entities[boatId].name).toBe(boatName);
    await settle('boarding', skillRide(bot, { skill: 'ride', target: 'boat', entityId: boatId }, ctx));
    expect(bot.vehicle).toBe(bot.entities[boatId]);
    await settle('driving', rideDrive(bot, ctx, { x: 8, y: 64, z: 0 }));
    const moved = writes.filter(packet => packet.name === 'vehicle_move');
    expect(moved.at(-1)?.params.x).toBeGreaterThan(6);
    if (version === '1.21.11') expect(writes.find(packet => packet.name === 'look')?.params.flags).toMatchObject({ onGround: false });
    expect(noSuchItem(bot, 'spruce_boat').message).toContain('正在乘船 #9');
    item.count = 1;
    const duplicate = vi.fn(async () => {});
    await expect(useBoat(bot, null, item.name, '云杉木船', duplicate, ctx)).rejects.toThrow('明确给 at');
    expect(duplicate).not.toHaveBeenCalled();
    item.count = 0;
    const dismounted = await settle('dismount', skillRide(bot, { skill: 'ride', off: true, keepBoat: true }, ctx));
    expect(dismounted).toContain('保留原船');
    expect(bot.vehicle).toBeFalsy();
    if (version === '1.21.11') {
      expect(writes.filter(packet => packet.name === 'player_input').map(packet => [packet.params.inputs.shift, packet.params.inputs.jump]))
        .toEqual([[true, false], [false, false]]);
    }
    bot.entity.position.set(bot.entities[boatId].position.x - 1, 64, .5);
    h.set(Math.floor(bot.entity.position.x), 63, 0, 'stone');
    bot.entity.onGround = true;
    const hull = bot.entities[boatId]!;
    expect(localBoatHint(bot, hull)).toContain('"entityId":9');
    expect(localBoatHint(bot, hull)).toContain('"recover":true');
    expect(localBoatHint(bot, {id:9})).toBe(''); // reused ID cannot authorize a different hull
    const ray = bot.world.raycast;
    Object.assign(bot.world, {raycast: () => ({name:'stone'})});
    expect(localBoatHint(bot)).toBe('');
    Object.assign(bot.world, {raycast:ray});
    const pickup = skillPickup(bot,ctx).catch((e: Error)=>e.message);
    expect(await settle('pickup without a dropped item', pickup)).toContain('整船 #9 不能用 pickup');
    expect(bot.entities[boatId]).toBe(hull);
    expect(item.count).toBe(0);
    const recovered = await settle('recovery', recoverBoat(bot, boatId, ctx));
    expect(recovered).toContain('1');
    expect(bot.entities[boatId]).toBeUndefined();
    expect(item.count).toBe(1);
  } finally { h.close(); }
});

it.each(['one', 'none', 'ambiguous', 'removed', 'other-wood', 'chest'] as const)('reports a newly observed boat identity without substituting an unrelated boat: %s', async mode => {
  vi.useFakeTimers(); const h = methodHarness('1.21.1');
  let count = 1;
  const boat = (id: number) => ({ id, name: 'boat', isValid: true, position: new Vec3(1.5, 64, .5) });
  Object.assign(h.bot, { lookAt: vi.fn(async () => {}), waitForTicks: vi.fn(async () => {}) });
  h.bot.inventory.items = (() => count ? [{ name: 'spruce_boat', count, type: h.bot.registry.itemsByName.spruce_boat.id }] : []) as never;
  Object.assign(h.bot.entities, { 8: boat(8) });
  try {
    const result = useBoat(h.bot as unknown as Bot, { x: 1, y: 64, z: 0 }, 'spruce_boat', '云杉木船', async () => {
      count = 0;
      const name = mode === 'other-wood' ? 'oak_boat' : mode === 'chest' ? 'chest_boat' : 'boat';
      if (mode !== 'none') Object.assign(h.bot.entities, { 9: { ...boat(9), name, isValid: mode !== 'removed' } });
      if (mode === 'ambiguous') Object.assign(h.bot.entities, { 10: boat(10) });
    });
    await vi.advanceTimersByTimeAsync(1000);
    const text = await result;
    expect(text).toContain('1 → 0');
    if (mode === 'one') {
      expect(text).toContain('entityId=9');
      expect(text).toContain('"entityId":9');
    } else {
      expect(text).toMatch(/未确认|不能确认/);
      expect(text).not.toContain('"entityId":');
    }
    expect(text).not.toContain('entityId=8');
  } finally { h.close(); }
});

it('refuses an apparent arrival that the server corrects during settlement', async () => {
  vi.useFakeTimers();
  const h = methodHarness('1.21.11'), bot = h.bot as unknown as Bot;
  for (let x = -2; x <= 10; x++) for (let z = -2; z <= 2; z++) h.set(x, 63, z, 'water');
  const vehicle = { id: 9, name: 'spruce_boat', position: new Vec3(.5, 64, .5), width: 1.4, height: .6 };
  bot.physicsEnabled = false;
  Object.assign(bot, { vehicle });
  let corrected = false;
  bot._client.write = ((name: string, data: { x: number }) => {
    if (name !== 'vehicle_move' || corrected || data.x < 6) return;
    corrected = true;
    setTimeout(() => bot._client.emit('vehicle_move', { x: .5, y: 64, z: .5 }), 100);
  }) as never;
  try {
    const riding = rideDrive(bot, { aborted: () => false } as never, { x: 8, y: 64, z: 0 }).catch(error => error);
    await vi.advanceTimersByTimeAsync(2000);
    expect(await riding).toMatchObject({ message: expect.stringContaining('尚未确认抵达') });
    expect(bot.vehicle).toBe(vehicle);
    expect(bot._client.listenerCount('vehicle_move')).toBe(0);
  } finally { h.close(); }
});

it('stops at a real boat hull obstacle while keeping the rider aboard and releasing the correction listener', async () => {
  const h = methodHarness('1.21.1'); h.bot.physicsEnabled = false;
  for (let x = -2; x <= 10; x++) for (let z = -2; z <= 2; z++) h.set(x, 63, z, 'water');
  const vehicle = { id: 9, name: 'boat', isValid: true, position: new Vec3(.5, 64, .5), width: 1.4, height: .6 };
  const dismount = vi.fn(() => { (h.bot as any).vehicle = null; });
  Object.assign(h.bot, { vehicle, dismount });
  for (let z = -2; z <= 2; z++) for (let y = 64; y <= 68; y++) h.set(1, y, z, 'stone');
  const before = h.bot._client.listenerCount('vehicle_move');
  try {
    await expect(rideDrive(h.bot as unknown as Bot, { aborted: () => false } as never, { x: 8, y: 64, z: 0 }))
      .rejects.toThrow(/停在/);
    expect(dismount).not.toHaveBeenCalled();
    expect((h.bot as any).vehicle).toBe(vehicle);
    expect(h.bot._client.listenerCount('vehicle_move')).toBe(before);
  } finally { h.close(); }
});

function pointEyes(bot: Bot, target: Vec3) {
  const d = target.minus(bot.entity.position.offset(0, 1.62, 0));
  bot.entity.yaw = Math.atan2(-d.x,-d.z);
  bot.entity.pitch = Math.atan2(d.y,Math.hypot(d.x,d.z));
}

it('auto-shifts own-column water target and aims at y+0.88 water surface when floating', async () => {
  const h = methodHarness('1.21.11');
  const bot = h.bot as unknown as Bot;
  bot.physicsEnabled = false;
  for (let x = -4; x <= 4; x++) {
    for (let z = -4; z <= 4; z++) {
      h.set(x, 61, z, 'water');
      h.set(x, 62, z, 'water');
      h.set(x, 63, z, 'air');
    }
  }
  bot.entity.position.set(0.5, 61.5, 0.5);
  bot.entity.yaw = 0; // facing north (-z)
  let count = 1;
  bot.inventory.items = (() => count ? [{ name: 'birch_boat', count, type: bot.registry.itemsByName.birch_boat.id }] : []) as never;
  const aimed: Vec3[] = [];
  Object.assign(bot, {
    lookAt: vi.fn(async (p: Vec3) => { aimed.push(p.clone()); pointEyes(bot,p); }),
    waitForTicks: vi.fn(async () => {}),
    setControlState: vi.fn(() => {}),
  });
  try {
    // Pass bot's own column water cell (0, 62, 0) while floating
    const out = await useBoat(bot, { x: 0, y: 62, z: 0 }, 'birch_boat', '白桦船', async () => {
      count = 0;
      const p = aimed.at(-1)!;
      Object.assign(bot.entities, { 42: { id: 42, name: 'birch_boat', isValid: true, position: new Vec3(p.x, 63, p.z) } });
    });
    expect(out).toContain('entityId=42');
    expect(aimed.length).toBe(1);
    expect(aimed[0].y).toBeCloseTo(62.88, 2);
    expect(Math.hypot(aimed[0].x - 0.5, aimed[0].z - 0.5)).toBeGreaterThanOrEqual(1.35);

    // With no safe water hit in the current view, null selects an open surface.
    aimed.length = 0;
    count = 1;
    bot.entity.pitch = 0;
    const outAuto = await useBoat(bot, null, 'birch_boat', '白桦船', async () => {
      count = 0;
      const p = aimed.at(-1)!;
      Object.assign(bot.entities, { 43: { id: 43, name: 'birch_boat', isValid: true, position: new Vec3(p.x, 63, p.z) } });
    });
    expect(outAuto).toContain('entityId=43');
    expect(aimed[0].y).toBeCloseTo(62.88, 2);
  } finally { h.close(); }
});

it.each(['clear', 'lower-water', 'glass', 'blocked-after-aim'] as const)(
  'places an unspecified boat only toward reachable shore water: %s', async mode => {
    const h = methodHarness('1.21.11');
    const bot = h.bot as unknown as Bot;
    bot.physicsEnabled = false;
    const waterY = mode === 'lower-water' ? 62 : 63;
    for (let x = 2; x <= 5; x++) {
      for (let z = -5; z <= 5; z++) {
        h.set(x, waterY, z, 'water');
        h.set(x, waterY + 1, z, 'air');
      }
    }
    const addGlass = () => {
      for (let z = -5; z <= 5; z++) for (let y = 64; y <= 66; y++) h.set(1, y, z, 'glass');
    };
    if (mode === 'glass') addGlass();
    const item = { name: 'birch_boat', count: 1, type: bot.registry.itemsByName.birch_boat.id };
    bot.inventory.items = (() => item.count ? [item] : []) as never;
    const aimed: Vec3[] = [];
    Object.assign(bot, {
      lookAt: vi.fn(async (point: Vec3) => {
        aimed.push(point); pointEyes(bot,point);
        if (mode === 'blocked-after-aim') addGlass();
      }),
      waitForTicks: vi.fn(async () => {}),
    });
    const activate = vi.fn(async () => {
      if (mode !== 'clear' && mode !== 'lower-water') return;
      const p = aimed[0]!;
      item.count--;
      bot.entities[42] = {
        id: 42, name: 'birch_boat', isValid: true, position: new Vec3(p.x, waterY + 1, p.z),
      } as never;
    });
    try {
      const result = useBoat(bot, null, item.name, '白桦船', activate);
      if (mode === 'clear' || mode === 'lower-water') {
        await expect(result).resolves.toContain('entityId=42');
        expect(aimed).toHaveLength(1);
        expect(aimed[0]?.x).toBeGreaterThanOrEqual(2.5);
        expect(aimed[0]?.y).toBeCloseTo(waterY + 0.88);
        expect(activate).toHaveBeenCalledOnce();
      } else if (mode === 'glass') {
        await expect(result).rejects.toThrow('未沿当前视线盲放');
        expect(aimed).toHaveLength(0);
        expect(activate).not.toHaveBeenCalled();
      } else {
        await expect(result).rejects.toThrow('已不可达');
        expect(aimed).toHaveLength(1);
        expect(activate).not.toHaveBeenCalled();
      }
    } finally { h.close(); }
  },
);

it('bobs up via jump when eyes are submerged before placing boat on water surface and releases jump', async () => {
  const h = methodHarness('1.21.11');
  const bot = h.bot as unknown as Bot;
  bot.physicsEnabled = false;
  for (let x = -4; x <= 4; x++) {
    for (let z = -4; z <= 4; z++) {
      h.set(x, 61, z, 'water');
      h.set(x, 62, z, 'water');
      h.set(x, 63, z, 'air');
    }
  }
  bot.entity.position.set(0.5, 60.8, 0.5); // eyeY = 62.42 <= 62.88
  let count = 1;
  bot.inventory.items = (() => count ? [{ name: 'birch_boat', count, type: bot.registry.itemsByName.birch_boat.id }] : []) as never;
  const controls: Array<[string, boolean]> = [];
  const aimed: Vec3[] = [];
  let eyeAtAim = 0;
  Object.assign(bot, {
    setControlState: vi.fn((k: string, v: boolean) => {
      controls.push([k, v]);
      if (k === 'jump' && v) {
        setTimeout(() => { bot.entity.position.y = 61.6; }, 30);
      }
    }),
    lookAt: vi.fn(async (p: Vec3) => {
      pointEyes(bot,p);
      eyeAtAim = bot.entity.position.y + 1.62;
      aimed.push(p.clone());
    }),
    waitForTicks: vi.fn(async () => {}),
  });
  try {
    const out = await useBoat(bot, { x: 0, y: 62, z: -2 }, 'birch_boat', '白桦船', async () => {
      count = 0;
      const p = aimed.at(-1)!;
      Object.assign(bot.entities, { 44: { id: 44, name: 'birch_boat', isValid: true, position: new Vec3(p.x, 63, p.z) } });
    });
    expect(out).toContain('entityId=44');
    expect(eyeAtAim).toBeGreaterThan(62.88 + 0.15);
    expect(controls[0]).toEqual(['jump', true]);
    expect(controls.at(-1)).toEqual(['jump', false]);
  } finally { h.close(); }
});

it('uses swimming eye height, leaves an existing jump held and never places while still submerged', async () => {
  const h = methodHarness('1.21.11');
  try {
    const bot = h.bot as unknown as Bot;
    bot.physicsEnabled = false;
    bot.entity.position.set(0.5, 62, 0.5);
    Object.assign(bot.entity, { eyeHeight: 0.4 });
    h.set(0, 62, 0, 'water');
    h.set(0, 62, -2, 'water');
    h.set(0, 63, -2, 'air');
    bot.setControlState('jump', true);
    const dispatch = vi.fn();
    await expect(useBoat(bot, { x: 0, y: 62, z: -2 }, 'oak_boat', '船', dispatch)).rejects.toThrow('眼部尚未升到');
    expect(dispatch).not.toHaveBeenCalled();
    expect(bot.controlState.jump).toBe(true);
  } finally { h.close(); }
});
