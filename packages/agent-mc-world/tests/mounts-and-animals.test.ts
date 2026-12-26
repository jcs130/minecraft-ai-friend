import '../core/dependency-patches.ts';
import { createRequire } from 'node:module';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  animalStateNote,
  metaOf,
  readBodyArmor,
  readHasChest,
  readHorseTamed,
  readSaddled,
} from '../core/animal-state.ts';
import { MethodRunner, type MethodRun } from '../core/method-runner.ts';
import { describeSkill } from '../core/receipt.ts';
import { parseSteps } from '../core/skills.ts';
import { findChestMinecarts } from '../core/skills-container.ts';
import { rideDrive, skillLead, skillRide, skillUse } from '../core/skills-interact.ts';
import { SkillBlocked, type SkillContext } from '../core/skill-context.ts';
import { prepareWorkRoutine, listWorkRoutines } from '../core/work-routines.ts';
import { methodApiHelp } from '../core/method-api.ts';
import { methodHarness } from './method-harness.ts';

const req = createRequire(createRequire(import.meta.url).resolve('mineflayer'));
const protocol = req('minecraft-protocol');
const { createSerializer, createDeserializer, states } = protocol;

afterEach(() => vi.useRealTimers());

function makeCtx(): SkillContext {
  return { aborted: () => false } as SkillContext;
}

function addInvStack(bot: any, name: string, count: number, slot = 36): { name: string; count: number; type: number; metadata: number; slot: number } {
  const regItem = bot.registry.itemsByName[name];
  const stack = { name, count, type: regItem?.id ?? 1, metadata: 0, slot };
  const items = bot.inventory.items() as Array<typeof stack>;
  const updated = [...items, stack];
  bot.inventory.slots[slot] = stack;
  bot.inventory.items = () => updated.filter(s => s.count > 0);
  return stack;
}

function setEntityMeta(bot: any, entity: { name: string; metadata?: unknown[] }, key: string, value: unknown): void {
  const keys: string[] = bot.registry?.entitiesByName?.[entity.name]?.metadataKeys ?? [];
  const idx = keys.indexOf(key);
  if (idx < 0) throw new Error(`missing metadataKey ${key} for ${entity.name}`);
  entity.metadata ??= [];
  entity.metadata[idx] = value;
}

describe('P0 + P1 mounts, minecarts, and animal husbandry', () => {
  it('reads 1.21.5+ equipment saddles, tamed equines, chested mounts, and body armor accurately', () => {
    const h11 = methodHarness('1.21.11');
    const h1 = methodHarness('1.21.1');
    try {
      const bot11 = h11.bot as any;
      const bot1 = h1.bot as any;

      const pig11 = { id: 1, name: 'pig', metadata: [], equipment: [null, null, null, null, null, null, null, { name: 'saddle' }] };
      const strider11 = { id: 2, name: 'strider', metadata: [], equipment: Array(8).fill(null) };
      const horse11 = { id: 3, name: 'horse', metadata: [], equipment: [null, null, null, null, null, null, { name: 'diamond_horse_armor' }, { name: 'saddle' }] };
      setEntityMeta(bot11, horse11, 'flags', 0x02);
      const llama11 = { id: 4, name: 'llama', metadata: [], equipment: [null, null, null, null, null, null, { name: 'red_carpet' }, null] };
      setEntityMeta(bot11, llama11, 'flags', 0x02);
      setEntityMeta(bot11, llama11, 'chest', true);
      const wolf11 = { id: 5, name: 'wolf', metadata: [], equipment: [null, null, null, null, null, null, { name: 'wolf_armor' }, null] };
      setEntityMeta(bot11, wolf11, 'flags', 0x04 | 0x01);
      bot11.player = { uuid: 'me-uuid' };
      setEntityMeta(bot11, wolf11, 'owneruuid', 'me-uuid');

      expect(readSaddled(bot11, pig11)).toBe(true);
      expect(readSaddled(bot11, strider11)).toBe(false);
      expect(readSaddled(bot11, horse11)).toBe(true);
      expect(readSaddled(bot11, wolf11)).toBeNull();
      expect(readHorseTamed(bot11, horse11)).toBe(true);
      expect(readHorseTamed(bot11, llama11)).toBe(true);
      expect(readHorseTamed(bot11, { name: 'skeleton_horse', metadata: Array(32).fill(0) })).toBe(false);
      expect(readHasChest(bot11, llama11)).toBe(true);
      expect(readHasChest(bot11, wolf11)).toBeNull();
      expect(readBodyArmor(wolf11)).toBe('wolf_armor');
      expect(readBodyArmor(horse11)).toBe('diamond_horse_armor');
      expect(readBodyArmor(llama11)).toBe('red_carpet');

      const wolfNote = animalStateNote(bot11, wolf11);
      expect(wolfNote).toContain('已驯服');
      expect(wolfNote).toContain('主人是你');
      expect(wolfNote).toContain('坐着');
      expect(wolfNote).toContain('穿戴 狼铠');
      expect(wolfNote).not.toContain('无鞍');

      const llamaNote = animalStateNote(bot11, llama11);
      expect(llamaNote).toContain('已驯服');
      expect(llamaNote).toContain('已装箱');
      expect(llamaNote).toContain('红色地毯');

      const pig1 = { id: 6, name: 'pig', metadata: [] };
      setEntityMeta(bot1, pig1, 'saddle', true);
      expect(metaOf(bot1, pig1, 'saddle')).toBe(true);
      expect(readSaddled(bot1, pig1)).toBe(true);
    } finally {
      h11.close();
      h1.close();
    }
  });

  it('auto-stops wolf taming immediately once tamedByMe turns true without wasting bones or sitting', async () => {
    vi.useFakeTimers();
    const h = methodHarness('1.21.1');
    try {
      const bot = h.bot as any;
      bot.physicsEnabled = false;
      bot.world.raycast = () => null;
      bot.player = { uuid: 'player-me' };
      bot.lookAt = vi.fn(async () => {});
      const bones = addInvStack(bot, 'bone', 6);
      bot.heldItem = bones;
      bot.equip = vi.fn(async () => { bot.heldItem = bones; });
      const wolf: any = { id: 10, name: 'wolf', isValid: true, position: new Vec3(1.5, 64, 0.5), height: 0.85, metadata: [] };
      bot.entities = { 10: wolf };
      let clicks = 0;
      bot.useOn = vi.fn(async () => {
        clicks += 1;
        bones.count -= 1;
        if (clicks === 3) {
          setEntityMeta(bot, wolf, 'owneruuid', 'player-me');
          setEntityMeta(bot, wolf, 'flags', 0x04);
        }
      });

      const pending = skillUse(bot, { skill: 'use', target: 'wolf', entityId: 10, item: 'bone', times: 6 }, makeCtx());
      await vi.advanceTimersByTimeAsync(3_000);
      const res = await pending;

      expect(clicks).toBe(3);
      expect(bones.count).toBe(3);
      expect(res).toContain('共 3/6 次');
      expect(res).toContain('已成功驯服并归属本人');
      expect(res).toContain('"sit":false');
    } finally {
      h.close();
    }
  });

  it('supports explicit sit:true/false on own tamed pets and rejects noop/untamed/foreign pets', async () => {
    vi.useFakeTimers();
    const h = methodHarness('1.21.1');
    try {
      const bot = h.bot as any;
      bot.physicsEnabled = false;
      bot.world.raycast = () => null;
      bot.player = { uuid: 'player-me' };
      bot.lookAt = vi.fn(async () => {});
      bot.unequip = vi.fn(async () => { bot.heldItem = null; });
      const wolf: any = { id: 12, name: 'wolf', isValid: true, position: new Vec3(1.5, 64, 0.5), height: 0.85, metadata: [] };
      setEntityMeta(bot, wolf, 'owneruuid', 'player-me');
      setEntityMeta(bot, wolf, 'flags', 0x04); // standing
      const wildWolf: any = { id: 13, name: 'wolf', isValid: true, position: new Vec3(2.0, 64, 0.5), height: 0.85, metadata: [] };
      setEntityMeta(bot, wildWolf, 'flags', 0);
      const otherWolf: any = { id: 14, name: 'wolf', isValid: true, position: new Vec3(2.0, 64, 1.5), height: 0.85, metadata: [] };
      setEntityMeta(bot, otherWolf, 'owneruuid', 'other-uuid');
      setEntityMeta(bot, otherWolf, 'flags', 0x04);
      bot.entities = { 12: wolf, 13: wildWolf, 14: otherWolf };

      let clicks = 0;
      bot.useOn = vi.fn(async (target: any) => {
        clicks += 1;
        const cur = Number(metaOf(bot, target, 'flags') ?? 0);
        setEntityMeta(bot, target, 'flags', cur ^ 0x01);
      });

      const sitPending = skillUse(bot, { skill: 'use', target: 'wolf', entityId: 12, sit: true }, makeCtx());
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await sitPending).toContain('坐下待命');
      expect(clicks).toBe(1);

      const noopPending = skillUse(bot, { skill: 'use', target: 'wolf', entityId: 12, sit: true }, makeCtx());
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await noopPending).toContain('未重复点击');
      expect(clicks).toBe(1);

      const standPending = skillUse(bot, { skill: 'use', target: 'wolf', entityId: 12, sit: false }, makeCtx());
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await standPending).toContain('站立跟随');
      expect(clicks).toBe(2);

      await expect(skillUse(bot, { skill: 'use', target: 'wolf', entityId: 13, sit: true }, makeCtx())).rejects.toThrow('尚未驯服');
      await expect(skillUse(bot, { skill: 'use', target: 'wolf', entityId: 14, sit: true }, makeCtx())).rejects.toThrow('主人不是你');
    } finally {
      h.close();
    }
  });

  it('recognizes chest_boat and hopper_minecart as storage containers on use and findChestMinecarts', async () => {
    vi.useFakeTimers();
    const h = methodHarness('1.21.11');
    try {
      const bot = h.bot as any;
      bot.physicsEnabled = false;
      bot.world.raycast = () => null;
      bot.lookAt = vi.fn(async () => {});
      const chestBoat = { id: 20, name: 'oak_chest_boat', isValid: true, position: new Vec3(2.0, 64, 0.5), height: 0.6 };
      const hopperCart = { id: 21, name: 'hopper_minecart', isValid: true, position: new Vec3(4.0, 64, 0.5), height: 0.7 };
      bot.entities = { 20: chestBoat, 21: hopperCart };

      const found = findChestMinecarts(bot, 32);
      expect(found.map(f => f.name)).toEqual(['oak_chest_boat', 'hopper_minecart']);

      const planks = { name: 'oak_planks', displayName: 'Oak Planks', count: 4, type: bot.registry.itemsByName.oak_planks.id, metadata: 0 };
      const fakeWin = {
        id: 7,
        type: 'minecraft:generic_9x3',
        title: '{"translate":"entity.minecraft.oak_chest_boat"}',
        slots: [planks, ...Array(26).fill(null), ...Array(36).fill(null)],
        inventoryStart: 27,
        inventoryEnd: 63,
      };
      bot.closeWindow = vi.fn(() => { bot.currentWindow = null; });
      bot.useOn = vi.fn(async () => { bot.currentWindow = fakeWin; });

      const pending = skillUse(bot, { skill: 'use', target: 'oak_chest_boat', entityId: 20 }, makeCtx());
      await vi.advanceTimersByTimeAsync(1_000);
      const res = await pending;
      expect(res).toContain('开出了它的箱子窗口');
      expect(res).toContain('橡木木板(oak_planks)×4');
      expect(res).not.toContain('这是交互界面');
    } finally {
      h.close();
    }
  });

  it('probes wolf_armor, chest on donkey, water_bucket fish capture, and bowl on mooshroom', async () => {
    vi.useFakeTimers();
    const h = methodHarness('1.21.1');
    try {
      const bot = h.bot as any;
      bot.physicsEnabled = false;
      bot.world.raycast = () => null;
      bot.lookAt = vi.fn(async () => {});

      const wolfArmor = addInvStack(bot, 'wolf_armor', 1, 36);
      const chestItem = addInvStack(bot, 'chest', 1, 37);
      const waterBucket = addInvStack(bot, 'water_bucket', 1, 38);
      const bowl = addInvStack(bot, 'bowl', 1, 39);
      const wolf = { id: 30, name: 'wolf', isValid: true, position: new Vec3(1.2, 64, 0.5), height: 0.85, metadata: [] };
      const donkey = { id: 31, name: 'donkey', isValid: true, position: new Vec3(1.5, 64, 0.5), height: 1.3, metadata: [] };
      const cod = { id: 32, name: 'cod', isValid: true, position: new Vec3(1.5, 64, 1.0), height: 0.3, metadata: [] };
      const mooshroom = { id: 33, name: 'mooshroom', isValid: true, position: new Vec3(1.5, 64, -0.5), height: 1.4, metadata: [] };
      bot.entities = { 30: wolf, 31: donkey, 32: cod, 33: mooshroom };
      bot.equip = vi.fn(async (item: any) => {
        const found = bot.inventory.items().find((s: any) => s.type === item.type);
        bot.heldItem = found ?? null;
      });
      bot.useOn = vi.fn(async (target: any) => {
        if (target === wolf && bot.heldItem?.name === 'wolf_armor') wolfArmor.count = 0;
        if (target === donkey && bot.heldItem?.name === 'chest') chestItem.count = 0;
        if (target === cod && bot.heldItem?.name === 'water_bucket') {
          waterBucket.count = 0;
          addInvStack(bot, 'cod_bucket', 1, 40);
        }
        if (target === mooshroom && bot.heldItem?.name === 'bowl') {
          bowl.count = 0;
          addInvStack(bot, 'mushroom_stew', 1, 41);
        }
      });

      const run = async (call: any) => {
        const p = skillUse(bot, call, makeCtx());
        await vi.advanceTimersByTimeAsync(1_000);
        return await p;
      };

      expect(await run({ skill: 'use', target: 'wolf', entityId: 30, item: 'wolf_armor' })).toContain('包里狼铠 1 → 0 个');
      expect(await run({ skill: 'use', target: 'donkey', entityId: 31, item: 'chest' })).toContain('包里箱子 1 → 0 个');
      expect(await run({ skill: 'use', target: 'cod', entityId: 32, item: 'water_bucket' })).toContain('包里鳕鱼桶 0 → 1 个');
      expect(await run({ skill: 'use', target: 'mooshroom', entityId: 33, item: 'bowl' })).toContain('包里蘑菇煲 0 → 1 个');
    } finally {
      h.close();
    }
  });

  it('places minecart on rails cleanly and blocks placement on non-rail blocks', async () => {
    vi.useFakeTimers();
    const h = methodHarness('1.21.1');
    try {
      const bot = h.bot as any;
      bot.physicsEnabled = false;
      bot.lookAt = vi.fn(async () => {});
      const cart = addInvStack(bot, 'minecart', 1, 36);
      bot.heldItem = cart;
      bot.equip = vi.fn(async () => { bot.heldItem = cart; });
      h.set(1, 64, 0, 'rail');
      h.set(2, 64, 0, 'stone');

      await expect(skillUse(bot, { skill: 'use', item: 'minecart', at: [2, 64, 0] }, makeCtx())).rejects.toThrow('不是铁轨');
      expect(cart.count).toBe(1);

      bot.activateBlock = vi.fn(async () => {
        cart.count = 0;
        bot.entities[77] = { id: 77, name: 'minecart', isValid: true, position: new Vec3(1.5, 64.06, 0.5) };
      });
      const pending = skillUse(bot, { skill: 'use', item: 'minecart', at: [1, 64, 0] }, makeCtx());
      await vi.advanceTimersByTimeAsync(1_000);
      const res = await pending;
      expect(res).toContain('entityId=77');
      expect(res).toContain('"skill":"ride","target":"minecart","entityId":77');
    } finally {
      h.close();
    }
  });

  it.each(['1.21.1', '1.21.11'] as const)('serializes mount & minecart control packets natively on %s', version => {
    const ser = createSerializer({ state: states.PLAY, version, isServer: false });
    const des = createDeserializer({ state: states.PLAY, version, isServer: true });

    for (const actionId of ['open_inventory', 'start_riding_jump', 'stop_riding_jump']) {
      const buf = ser.createPacketBuffer({
        name: 'entity_action',
        params: { entityId: 1, actionId, jumpBoost: actionId === 'start_riding_jump' ? 80 : 0 },
      });
      const parsed = des.parsePacketBuffer(buf).data;
      expect(parsed.name).toBe('entity_action');
      expect(parsed.params.actionId).toBe(actionId);
    }

    if (version === '1.21.11') {
      const buf = ser.createPacketBuffer({ name: 'player_input', params: { inputs: { forward: true } } });
      const parsed = des.parsePacketBuffer(buf).data;
      expect(parsed.name).toBe('player_input');
      expect(parsed.params.inputs.forward).toBe(true);
    } else {
      const buf = ser.createPacketBuffer({ name: 'steer_vehicle', params: { sideways: 0, forward: 0.98, jump: 0 } });
      const parsed = des.parsePacketBuffer(buf).data;
      expect(parsed.name).toBe('steer_vehicle');
      expect(parsed.params.forward).toBeCloseTo(0.98, 2);
    }
  });

  it('tames untamed horse via ride.tame, installs saddle via HorseWindow, jumps, and drives', async () => {
    vi.useFakeTimers();
    const h = methodHarness('1.21.1');
    try {
      const bot = h.bot as any;
      bot.physicsEnabled = false;
      bot.world.raycast = () => null;
      bot.lookAt = vi.fn(async () => {});
      bot.unequip = vi.fn(async () => { bot.heldItem = null; });
      const saddle = { ...addInvStack(bot, 'saddle', 1, 36), stackSize: 1 };
      const horse: any = {
        id: 41, name: 'horse', isValid: true, position: new Vec3(1.5, 64, 0.5),
        width: 1.4, height: 1.6, metadata: [],
      };
      setEntityMeta(bot, horse, 'flags', 0);
      bot.entities = { 41: horse };

      let mountTry = 0;
      bot.mount = vi.fn(() => {
        mountTry += 1;
        bot.vehicle = horse;
        if (mountTry < 3) {
          setTimeout(() => { bot.vehicle = null; }, 200);
        } else {
          setTimeout(() => { setEntityMeta(bot, horse, 'flags', 0x02); }, 200);
        }
      });

      const tamePending = skillRide(bot, { skill: 'ride', target: 'horse', entityId: 41, tame: true }, makeCtx());
      await vi.advanceTimersByTimeAsync(10_000);
      const tameRes = await tamePending;
      expect(mountTry).toBe(3);
      expect(tameRes).toContain('已驯服马');
      expect(tameRes).toContain('"equip":"saddle"');

      // Ensure driving without saddle is blocked with equip hint
      await expect(rideDrive(bot, makeCtx(), { x: 5, y: 64, z: 0 })).rejects.toThrow('ride","equip":"saddle"');

      // Install saddle via open_inventory + HorseWindow
      const sentPackets: Array<{ name: string; data: any }> = [];
      const horseWin: any = {
        id: 9,
        type: 'HorseWindow',
        slots: [null, null, ...Array(36).fill(null)],
        inventoryStart: 2,
        inventoryEnd: 38,
        selectedItem: null,
      };
      horseWin.slots[29] = saddle; // 2 + (36 - 9)
      bot._client.write = (name: string, data: any) => {
        sentPackets.push({ name, data });
        if (name === 'entity_action' && data.actionId === 'open_inventory') {
          setTimeout(() => {
            bot.currentWindow = horseWin;
            bot._client.emit('open_horse_window', { windowId: 9, nbSlots: 0, entityId: 41 });
            bot._client.emit('window_items', { windowId: 9, items: horseWin.slots });
          }, 50);
        } else if (name === 'entity_action' && data.actionId === 'stop_riding_jump') {
          setTimeout(() => { horse.position.y += 0.25; }, 50);
        } else if (name === 'vehicle_move') {
          horse.position.set(data.x, data.y, data.z);
          bot.emit('entityMoved', horse);
        }
      };
      bot.closeWindow = vi.fn(() => { bot.currentWindow = null; });
      bot.clickWindow = vi.fn(async (slot: number, _btn: number, mode: number) => {
        if (slot === 29 && mode === 0) {
          horseWin.selectedItem = horseWin.slots[29];
          horseWin.slots[29] = null;
        } else if (slot === 0 && mode === 0) {
          horseWin.slots[0] = horseWin.selectedItem;
          horseWin.selectedItem = null;
          setEntityMeta(bot, horse, 'flags', 0x02 | 0x04);
        }
      });

      const equipPending = skillRide(bot, { skill: 'ride', equip: 'saddle' }, makeCtx());
      await vi.advanceTimersByTimeAsync(2_000);
      const equipRes = await equipPending;
      expect(equipRes).toContain('已给马装上鞍');
      expect(sentPackets).toContainEqual({
        name: 'entity_action',
        data: { entityId: 1, actionId: 'open_inventory', jumpBoost: 0 },
      });

      const jumpPending = skillRide(bot, { skill: 'ride', jump: 80 }, makeCtx());
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await jumpPending).toContain('蓄力 80');
      expect(sentPackets).toContainEqual({
        name: 'entity_action',
        data: { entityId: 1, actionId: 'start_riding_jump', jumpBoost: 80 },
      });
      expect(sentPackets).toContainEqual({
        name: 'entity_action',
        data: { entityId: 1, actionId: 'stop_riding_jump', jumpBoost: 0 },
      });
      horse.position.y = 64;

      // Drive saddled + tamed horse cleanly with onGround: true
      for (let x = -2; x <= 6; x++) {
        for (let z = -2; z <= 2; z++) h.set(x, 63, z, 'grass_block');
      }
      const drivePending = rideDrive(bot, makeCtx(), { x: 4, y: 64, z: 0 });
      await vi.advanceTimersByTimeAsync(4_000);
      const driveRes = await drivePending;
      expect(driveRes).toContain('骑着马到了');
      const vehicleMoves = sentPackets.filter(p => p.name === 'vehicle_move');
      expect(vehicleMoves.length).toBeGreaterThan(0);
      expect(vehicleMoves.every(p => p.data.onGround === true)).toBe(true);

      // Llama refuses rider steering and hints lead
      bot.vehicle = { id: 42, name: 'llama', position: new Vec3(0.5, 64, 0.5), width: 0.9, height: 1.87 };
      await expect(rideDrive(bot, makeCtx(), { x: 4, y: 64, z: 0 })).rejects.toThrow('"skill":"lead"');
    } finally {
      h.close();
    }
  });

  it('drives minecarts along rails using player_input on 1.21.11 and steer_vehicle on 1.21.1, and blocks off-rail carts', async () => {
    for (const version of ['1.21.11', '1.21.1'] as const) {
      vi.useFakeTimers();
      const h = methodHarness(version);
      try {
        const bot = h.bot as any;
        bot.physicsEnabled = false;
        bot.supportFeature = (f: string) => f === 'newPlayerInputPacket' && version === '1.21.11';
        for (let x = 0; x <= 6; x++) h.set(x, 64, 0, 'rail');
        const cart = { id: 60, name: 'minecart', isValid: true, position: new Vec3(0.5, 64.06, 0.5), width: 0.98, height: 0.7 };
        bot.vehicle = cart;

        const packets: Array<{ name: string; data: any }> = [];
        bot._client.write = (name: string, data: any) => {
          packets.push({ name, data });
          const forward = (name === 'player_input' && data.inputs?.forward === true)
            || (name === 'steer_vehicle' && data.forward > 0);
          if (forward && cart.position.x < 4.5) {
            cart.position.x += 0.4;
          }
        };

        const pending = rideDrive(bot, makeCtx(), { x: 4, y: 64, z: 0 });
        await vi.advanceTimersByTimeAsync(2_000);
        const res = await pending;
        expect(res).toContain('乘矿车到了');
        if (version === '1.21.11') {
          expect(packets.some(p => p.name === 'player_input' && p.data.inputs?.forward === true)).toBe(true);
          expect(packets[packets.length - 1]).toEqual({ name: 'player_input', data: { inputs: {} } });
        } else {
          expect(packets.some(p => p.name === 'steer_vehicle' && p.data.forward === 0.98)).toBe(true);
          expect(packets[packets.length - 1]).toEqual({ name: 'steer_vehicle', data: { sideways: 0, forward: 0, jump: 0 } });
        }

        // Off-rail cart blocks before sending control packets
        cart.position.set(10.5, 64.06, 10.5);
        await expect(rideDrive(bot, makeCtx(), { x: 14, y: 64, z: 10 })).rejects.toThrow('不在铁轨上');
      } finally {
        h.close();
      }
      vi.useRealTimers();
    }
  });

  it('targets exact entityId on lead, gives version-agnostic missing-lead hint, and formats new skill descriptions', async () => {
    vi.useFakeTimers();
    const h = methodHarness('1.21.1');
    try {
      const bot = h.bot as any;
      bot.physicsEnabled = false;
      bot.world.raycast = () => null;
      bot.lookAt = vi.fn(async () => {});

      await expect(skillLead(bot, { skill: 'lead', target: 'llama', entityId: 52 }, makeCtx()))
        .rejects.toThrow('mc_knowledge {kind:"recipe",query:"lead"}');

      const leads = addInvStack(bot, 'lead', 2, 36);
      bot.equip = vi.fn(async () => { bot.heldItem = leads; });
      const llamaA: any = { id: 51, name: 'llama', isValid: true, position: new Vec3(1.0, 64, 0.5), height: 1.87 };
      const llamaB: any = { id: 52, name: 'llama', isValid: true, position: new Vec3(2.0, 64, 0.5), height: 1.87 };
      bot.entities = { 51: llamaA, 52: llamaB };
      const attached: number[] = [];
      bot.useOn = vi.fn(async (target: any) => {
        attached.push(target.id);
        leads.count -= 1;
        target.vehicle = bot.entity;
      });

      const pending = skillLead(bot, { skill: 'lead', target: 'llama', entityId: 52 }, makeCtx());
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await pending).toContain('拴上羊驼了');
      expect(attached).toEqual([52]);

      await expect(skillLead(bot, { skill: 'lead', target: 'llama', entityId: 99 }, makeCtx()))
        .rejects.toThrow('还牵着');
      llamaB.vehicle = null;
      await expect(skillLead(bot, { skill: 'lead', target: 'llama', entityId: 99 }, makeCtx()))
        .rejects.toThrow('点名实体 99');

      expect(parseSteps([{ skill: 'use', target: 'wolf', sit: true }])).toHaveProperty('steps');
      expect(parseSteps([{ skill: 'ride', target: 'horse', tame: true }])).toHaveProperty('steps');
      expect(parseSteps([{ skill: 'ride', equip: 'saddle' }])).toHaveProperty('steps');
      expect(parseSteps([{ skill: 'ride', jump: 80 }])).toHaveProperty('steps');
      expect(parseSteps([{ skill: 'lead', target: 'llama', entityId: 52 }])).toHaveProperty('steps');
      expect(describeSkill({ skill: 'use', target: 'wolf', sit: true })).toContain('坐下');
      expect(describeSkill({ skill: 'ride', target: 'horse', tame: true })).toContain('驯服');
      expect(describeSkill({ skill: 'ride', equip: 'saddle' })).toContain('装上鞍');
      expect(describeSkill({ skill: 'ride', jump: 80 })).toContain('起跳');
      expect(describeSkill({ skill: 'lead', target: 'llama', entityId: 52 })).toContain('#52');
    } finally {
      h.close();
    }
  });

  it('executes built-in tame_pet, breed_pair, and tame_and_saddle_mount routines via MethodRunner', async () => {
    const runRig = async (id: string, params: Record<string, unknown>, initialInv: Record<string, number>,
      evidence?: { tameReceipt?: string; feedInventoryUnsynced?: boolean }) => {
      const inv = { ...initialInv };
      const actions: Array<Record<string, any>> = [];
      let tick = 0;
      let vehicle: any = null;
      const state = () => ({
        sampledAt: new Date(1000 + ++tick).toISOString(),
        connectionGeneration: 1,
        combatActive: false,
        snapshot: {
          invSynced: evidence?.feedInventoryUnsynced !== true || actions.length === 0,
          health: 20,
          food: 20,
          dimension: 'overworld',
          position: { x: 0.5, y: 64, z: 0.5 },
          vehicle,
          inventory: Object.entries(inv).filter(([, c]) => c > 0).map(([name, count]) => ({ name, count })),
        },
      });
      let finish!: (run: MethodRun) => void;
      const done = new Promise<MethodRun>(r => { finish = r; });
      const runner = new MethodRunner({
        onFinish: finish,
        call: async (method, args) => {
          if (method === 'state') return state();
          const step = (args.steps as Array<Record<string, any>>)[0];
          actions.push(step);
          let receipt = 'ok';
          if (step.skill === 'use' && step.item === 'bone') {
            inv.bone -= 1;
            receipt = '骨头右键狼 entityId=10 共 2/8 次：已成功驯服并归属本人';
          } else if (step.skill === 'use' && step.item === 'wheat') {
            inv.wheat -= 1;
            receipt = '小麦右键了牛';
          } else if (step.skill === 'ride' && step.tame) {
            vehicle = { entityId: step.entityId, name: step.target };
            receipt = evidence?.tameReceipt ?? '已驯服马 entityId=41';
          } else if (step.skill === 'ride' && step.equip === 'saddle') {
            inv.saddle -= 1;
            receipt = '已给马装上鞍';
          }
          return { accepted: true, done: true, kind: 'done', taskId: actions.length, steps: [{ outcome: 'ok' }], receipt, state: state() };
        },
      });
      runner.start(prepareWorkRoutine(id, params));
      return { run: await done, actions };
    };

    const tameRes = await runRig('tame_pet', { dimension: 'overworld', target: 'wolf', entityId: 10, item: 'bone', sitAfter: false }, { bone: 5 });
    expect(tameRes.run.status).toBe('completed');
    expect((tameRes.run.result as any).goalCompleted).toBe(true);
    expect(tameRes.actions.map(a => a.skill)).toEqual(['use', 'use']);
    expect(tameRes.actions[1].sit).toBe(false);

    const dupBreed = await runRig('breed_pair', { dimension: 'overworld', target: 'cow', item: 'wheat', entityIds: [10, 10] }, { wheat: 4 });
    expect((dupBreed.run.result as any).reason).toBe('distinct_entity_ids_required');
    expect(dupBreed.actions).toHaveLength(0);

    const okBreed = await runRig('breed_pair', { dimension: 'overworld', target: 'cow', item: 'wheat', entityIds: [10, 11] }, { wheat: 4 });
    expect((okBreed.run.result as any).goalCompleted).toBe(true);
    expect(okBreed.run.result).toMatchObject({ outcome: 'completed', fed: 2, offspringConfirmed: null });
    expect(okBreed.actions.map(a => a.entityId)).toEqual([10, 11]);

    const unknownBreed = await runRig('breed_pair', { dimension: 'overworld', target: 'cow', item: 'wheat', entityIds: [10, 11] },
      { wheat: 4 }, { feedInventoryUnsynced: true });
    expect(unknownBreed.run.result).toMatchObject({ goalCompleted: false, reason: 'breed_feed_unconfirmed', fed: 0, offspringConfirmed: null });
    expect(unknownBreed.actions.map(a => a.entityId)).toEqual([10]);

    const mountRes = await runRig('tame_and_saddle_mount', { dimension: 'overworld', target: 'horse', entityId: 41 }, { saddle: 1 });
    expect((mountRes.run.result as any).goalCompleted).toBe(true);
    expect(mountRes.actions).toEqual([
      { skill: 'ride', target: 'horse', entityId: 41, tame: true },
      { skill: 'ride', target: 'horse', entityId: 41, equip: 'saddle' },
    ]);

    const wrongMount = await runRig('tame_and_saddle_mount', { dimension: 'overworld', target: 'horse', entityId: 41 },
      { saddle: 1 }, { tameReceipt: '已驯服马 entityId=410' });
    expect(wrongMount.run.result).toMatchObject({ goalCompleted: false, reason: 'mount_tame_unconfirmed' });
    expect(wrongMount.actions).toHaveLength(1);

    expect(() => prepareWorkRoutine('breed_pair', { dimension: 'overworld', target: 'cow', item: 'lava_bucket', entityIds: [10, 11] }))
      .toThrow(/不会对 cow 使用 lava_bucket/);
  });

  it('serves on-demand api manuals and scenario-filtered routine lists without polluting unrelated turns', () => {
    expect(methodApiHelp('index')).toContain('animals');
    const mobility = methodApiHelp('mobility');
    expect(mobility).not.toContain('不支持马/驴/骡驾驶');
    expect(mobility).toContain('player_input');
    expect(mobility).toContain('steer_vehicle');

    const animals = methodApiHelp('animals');
    expect(animals).toContain('tamedByMe');
    expect(animals).toContain('breed_pair');
    expect(animals).toContain('wolf_armor');

    const mountList = listWorkRoutines('mounts').map(r => r.id);
    expect(mountList).toEqual(['ride_route', 'tame_and_saddle_mount']);
    const animalList = listWorkRoutines('animals').map(r => r.id);
    expect(animalList).toEqual(['tame_pet', 'breed_pair', 'tame_and_saddle_mount', 'camp_animal_care']);
    expect(() => listWorkRoutines('invented')).toThrow('未知工作脚本分类');
  });
});
