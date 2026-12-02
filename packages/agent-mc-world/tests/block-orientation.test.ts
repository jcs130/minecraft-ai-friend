import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { describe, expect, it, vi } from 'vitest';
import { cardinalToMineflayerYaw, orderedPlacementFaces, planBlockPlacement } from '../core/block-orientation.ts';
import { installMineflayerFixes } from '../core/mineflayer-fixes.ts';
import { placeIntoCell } from '../core/placement.ts';
import { stepToBuildCall } from '../core/blueprint-plan.ts';
import type { SkillContext } from '../core/skill-context.ts';

const require = createRequire(import.meta.url);
const registry = require('minecraft-data')('1.21.1');
const depRequire = createRequire(require.resolve('mineflayer'));
const Blocks = depRequire('prismarine-block')('1.21.1');

const noopLog = {
  child() { return this; },
  info() {},
  warn() {},
  error() {},
  debug() {},
  trace() {},
  emit() {},
};

const mkBlock = (name: string, position: Vec3) => {
  const b = Blocks.fromStateId(registry.blocksByName[name].defaultState, 0);
  b.position = position;
  return b;
};

describe('block-orientation P0 placement guidance', () => {
  it('plans stairs, slabs, logs, doors, trapdoors, lanterns, wall torches, and furnaces accurately', () => {
    expect(planBlockPlacement('minecraft:oak_stairs[facing=east,half=top]')).toEqual({
      lookYaw: cardinalToMineflayerYaw('east'),
      half: 'top',
      preferredFaces: ['down', 'north', 'south', 'east', 'west', 'up'],
    });
    expect(planBlockPlacement('spruce_slab[type=bottom]')).toEqual({
      half: 'bottom',
      preferredFaces: ['up', 'north', 'south', 'east', 'west', 'down'],
    });
    expect(planBlockPlacement('minecraft:spruce_log[axis=x]')).toEqual({
      preferredFaces: ['east', 'west'],
    });
    expect(planBlockPlacement('minecraft:oak_door[facing=south,half=lower]')).toEqual({
      lookYaw: cardinalToMineflayerYaw('south'),
      preferredFaces: ['up'],
    });
    expect(planBlockPlacement('minecraft:spruce_trapdoor[facing=west,half=top,open=false]')).toEqual({
      lookYaw: cardinalToMineflayerYaw('east'),
      half: 'top',
      preferredFaces: ['down', 'north', 'south', 'east', 'west', 'up'],
    });
    expect(planBlockPlacement('minecraft:lantern[hanging=true]')).toEqual({
      preferredFaces: ['down'],
    });
    expect(planBlockPlacement('minecraft:wall_torch[facing=north]')).toEqual({
      preferredFaces: ['north'],
    });
    expect(planBlockPlacement('minecraft:furnace[facing=north]')).toEqual({
      lookYaw: cardinalToMineflayerYaw('south'),
    });
    expect(orderedPlacementFaces(planBlockPlacement('minecraft:spruce_log[axis=x]'))).toEqual([
      'east', 'west', 'up', 'down', 'north', 'south',
    ]);
  });

  it('propagates state from stepToBuildCall and applies lookYaw + half in placeIntoCell + placeOnce', async () => {
    const call = stepToBuildCall({
      index: 0,
      state: 'minecraft:oak_stairs[facing=east,half=top,shape=straight,waterlogged=false]',
      item: 'oak_stairs',
      method: { kind: 'place' },
      from: [1, 2, 3],
      to: [1, 2, 3],
      cells: 1,
      y: 2,
    }, [10, 60, 20]);
    expect(call.state).toBe('minecraft:oak_stairs[facing=east,half=top,shape=straight,waterlogged=false]');

    const cells = new Map<string, string>();
    // Support above at (1, 66, 0) for top-half inverted stair, and floor below at (1, 64, 0)
    cells.set(new Vec3(1, 66, 0).toString(), 'stone');
    cells.set(new Vec3(1, 64, 0).toString(), 'stone');
    const lookCalls: Array<[number, number, boolean | undefined]> = [];
    const genericCalls: Array<{ ref: Vec3; face: Vec3; opts: Record<string, unknown> }> = [];

    const bot = Object.assign(new EventEmitter(), {
      _client: Object.assign(new EventEmitter(), { write: vi.fn(), serializer: { writable: true } }),
      registry,
      version: '1.21.1',
      game: { dimension: 'overworld', gameMode: 'survival' },
      player: { ping: 20 },
      entity: {
        position: new Vec3(0.5, 64, 0.5),
        yaw: 0,
        pitch: 0,
        height: 1.8,
        eyeHeight: 1.62,
        width: 0.6,
        onGround: true,
        effects: {},
        velocity: new Vec3(0, 0, 0),
      },
      entities: {},
      heldItem: { name: 'oak_stairs', count: 8 },
      inventory: { items: () => [{ name: 'oak_stairs', count: 8 }], slots: Array(46).fill(null) },
      currentWindow: null,
      setControlState: vi.fn(),
      look: vi.fn(async (yaw: number, pitch: number, force?: boolean) => {
        lookCalls.push([yaw, pitch, force]);
        bot.entity.yaw = yaw;
        bot.entity.pitch = pitch;
      }),
      lookAt: vi.fn(async () => {}),
      craft: vi.fn(async () => {}),
      dig: vi.fn(async () => {}),
      _updateBlockState: vi.fn(),
      openContainer: vi.fn(async () => {}),
      clickWindow: vi.fn(async () => {}),
      blockAt: (pos: Vec3) => {
        const key = pos.floored().toString();
        return mkBlock(cells.get(key) ?? (pos.y < 64 ? 'stone' : 'air'), pos.floored());
      },
      placeBlock: vi.fn(async () => {}),
      _genericPlace: vi.fn(async (ref: { position: Vec3 }, faceVec: Vec3, opts: Record<string, unknown>) => {
        genericCalls.push({ ref: ref.position, face: faceVec, opts });
        const dest = ref.position.plus(faceVec);
        cells.set(dest.toString(), 'oak_stairs');
        bot.emit('blockUpdate', mkBlock('air', dest), mkBlock('oak_stairs', dest));
      }),
    }) as unknown as Bot;

    installMineflayerFixes(bot, noopLog as never);
    const ctx = { aborted: () => false } as unknown as SkillContext;
    const landedFace = await placeIntoCell(
      bot,
      { x: 1, y: 65, z: 0 },
      'oak_stairs',
      ctx,
      undefined,
      undefined,
      undefined,
      call.state,
    );

    expect(landedFace).toBe('down');
    expect(lookCalls).toEqual([[cardinalToMineflayerYaw('east'), 0, true]]);
    expect(genericCalls).toHaveLength(1);
    expect(genericCalls[0]!.face.y).toBe(-1);
    expect(genericCalls[0]!.opts).toMatchObject({ half: 'top', forceLook: 'ignore', swingArm: 'right' });
  });
});
