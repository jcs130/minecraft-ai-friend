import { describe, expect, it, vi } from 'vitest';
import { Vec3 } from 'vec3';
import { botMaxHealth, effectiveFleeHealth } from '../core/entity-threat.ts';
import { viewerItem } from '../core/viewer-state.ts';
import { viewerEntity } from '../core/modern-viewer.ts';
import { MinecraftWorld } from '../core/world.ts';

describe('closure-mainline-116 fixes', () => {
  it('reads dynamic max HP from entity attributes and scales fleeHealth only for high-HP RPG servers', () => {
    expect(botMaxHealth({ health: 18 })).toBe(20);
    expect(botMaxHealth({ health: 28, entity: { attributes: { 'minecraft:generic.max_health': { value: 88 } } } })).toBe(88);
    expect(botMaxHealth({
      health: 40,
      entity: { attributes: { 'generic.max_health': { value: 20, modifiers: [{ amount: 68, operation: 0 }] } } },
    })).toBe(88);

    expect(effectiveFleeHealth(10, 20)).toBe(10);
    expect(effectiveFleeHealth(10, 88)).toBe(22);
    expect(effectiveFleeHealth(0, 88)).toBe(0);
    expect(effectiveFleeHealth(30, 88)).toBe(30);
  });

  it('keeps distant hostile sightings piggyback, suppresses LOS flicker, and ignores NoAI named display mobs', () => {
    const emitted: Array<{ text: string; urgent: boolean; trigger?: string }> = [];
    let raycastResult: unknown = null;
    const zombieFar = {
      id: 101,
      name: 'zombie',
      type: 'mob',
      height: 1.95,
      position: new Vec3(26.5, 64, 0.5),
      velocity: new Vec3(0, 0, 0),
      metadata: [],
    };
    const zombieClose = {
      id: 102,
      name: 'zombie',
      type: 'mob',
      height: 1.95,
      position: new Vec3(7.5, 64, 0.5),
      velocity: new Vec3(0, 0, 0),
      metadata: [],
    };
    const staticNpcMob = {
      id: 103,
      name: 'zombie',
      type: 'mob',
      height: 1.95,
      position: new Vec3(4.5, 64, 0.5),
      velocity: new Vec3(0, 0, 0),
      // index 2 = custom_name, index 15 = mob_flags (bit 1 = NoAI)
      metadata: [0, 300, JSON.stringify({ text: '试炼雕像' }), true, false, false, 0, 0, 0, 20, 0, false, 0, 0, null, 1],
    };
    const bot = {
      username: 'ag_CorMy',
      entity: { id: 1, position: new Vec3(0.5, 64, 0.5), yaw: 0, pitch: 0, height: 1.8 },
      entities: { 101: zombieFar, 103: staticNpcMob } as Record<number, any>,
      players: {},
      inventory: {
        items: () => [{ name: 'bow', count: 1 }, { name: 'arrow', count: 16 }],
      },
      world: { raycast: () => raycastResult },
      blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
      registry: {
        entitiesByName: {
          zombie: {
            metadataKeys: [
              'shared_flags', 'air_supply', 'custom_name', 'custom_name_visible', 'silent', 'no_gravity',
              'pose', 'ticks_frozen', 'living_flags', 'health', 'effect_particles', 'effect_ambience',
              'arrow_count', 'stinger_count', 'sleeping_pos', 'mob_flags',
            ],
          },
        },
      },
    } as any;

    const world = Object.create(MinecraftWorld.prototype) as any;
    world.proximity = new Map();
    world.companions = new Map();
    world.flocks = new Map();
    world.proximityBot = bot;
    world.playerProximityTick = () => {};
    world.journeyTick = () => {};
    world.executor = null;
    world.combat = null;
    world.emit = (_type: string, text: string, urgent: boolean, opts?: { trigger?: string }) => {
      emitted.push({ text, urgent, trigger: opts?.trigger });
    };

    // 1. Far mob (26 blocks) -> piggyback, NOT urgent; NoAI named NPC mob -> suppressed completely
    world.proximityTick(bot);
    expect(emitted).toHaveLength(1);
    expect(emitted[0]!.text).toContain('僵尸');
    expect(emitted[0]!.text).not.toContain('试炼雕像');
    expect(emitted[0]!.urgent).toBe(false);
    expect(emitted[0]!.trigger).toBe('piggyback');

    // 2. Brief LOS occlusion on 26-block mob (< 6s) -> does NOT evict or re-emit when LOS returns
    emitted.length = 0;
    raycastResult = { name: 'oak_leaves' };
    world.proximityTick(bot);
    expect(world.proximity.has(101)).toBe(true);
    raycastResult = null;
    world.proximityTick(bot);
    expect(emitted).toHaveLength(0);

    // 3. Close mob (7.5 blocks) -> urgent wake when idle
    bot.entities[102] = zombieClose;
    world.proximityTick(bot);
    expect(emitted).toHaveLength(1);
    expect(emitted[0]!.urgent).toBe(true);
    expect(emitted[0]!.trigger).toBeUndefined();
  });

  it('compacts bulky RPG custom_data components in compact viewerItem mode while preserving visuals', () => {
    const rpgSword = {
      name: 'diamond_sword',
      type: 800,
      count: 1,
      metadata: 0,
      displayName: 'Diamond Sword',
      components: [
        { type: 'custom_model_data', data: 42 },
        { type: 'enchantments', data: { enchantments: [{ id: 1, level: 5 }] } },
        { type: 'custom_data', data: { hugeRpgBlob: 'x'.repeat(8000) } },
        { type: 'attribute_modifiers', data: Array.from({ length: 20 }, (_, i) => ({ id: `attr_${i}`, amount: i })) },
      ],
      nbt: { type: 'compound', value: { legacyBlob: { type: 'string', value: 'y'.repeat(4000) } } },
    };
    const full = viewerItem(rpgSword);
    const compact = viewerItem(rpgSword, { compact: true });
    expect(JSON.stringify(full).length).toBeGreaterThan(10000);
    expect(JSON.stringify(compact).length).toBeLessThan(800);
    expect(compact?.enchanted).toBe(true);
    expect((compact?.components as Array<{ type: string }>).map(c => c.type)).toEqual(['custom_model_data', 'enchantments']);
    expect(compact?.nbt).toBeUndefined();
  });

  it('projects mounted maid/passenger position from its boat hull instead of stale boarding coords', () => {
    const boat: any = {
      id: 50,
      name: 'oak_boat',
      type: 'object',
      isValid: true,
      position: new Vec3(120, 63, 40),
      yaw: 1.2,
      pitch: 0,
      height: 0.5625,
      passengers: [],
    };
    const maid: any = {
      id: 51,
      name: 'allay',
      type: 'mob',
      isValid: true,
      position: new Vec3(0, 64, 0), // Mineflayer leaves passenger pos frozen at boarding dock
      yaw: 0,
      pitch: 0,
      height: 0.6,
      width: 0.35,
      vehicle: boat,
      metadata: [],
    };
    boat.passengers = [maid];
    const bot = {
      entity: { id: 1, position: new Vec3(120, 63.5, 40) },
      entities: { 50: boat, 51: maid },
      registry: { entitiesByName: { allay: { width: 0.35, height: 0.6 }, oak_boat: { width: 1.375, height: 0.5625 } } },
    } as any;
    const serialized = viewerEntity(bot, maid);
    expect(serialized.pos).toEqual(boat.position);
    expect(serialized.vehicleId).toBe(50);
    expect(serialized.riding).toBe(true);
    expect(serialized.seatIndex).toBe(0);
  });
});
