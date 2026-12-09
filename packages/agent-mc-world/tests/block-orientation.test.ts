import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { describe, expect, it, vi } from 'vitest';
import { cardinalToMineflayerYaw, orderedPlacementFaces, placementGeometryMatches, planBlockPlacement } from '../core/block-orientation.ts';
import { installMineflayerFixes } from '../core/mineflayer-fixes.ts';
import { placeIntoCell } from '../core/placement.ts';
import { acceptBlueprint, diffBlueprint, stepToBuildCall, type BlueprintStep } from '../core/blueprint-plan.ts';
import { runBlueprintStep, verifyBlueprintStepChecks, worldStateAt } from '../core/skills-build.ts';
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
      preferredFaces: ['down', 'north', 'south', 'east', 'west'],
    });
    expect(planBlockPlacement('spruce_slab[type=bottom]')).toEqual({
      half: 'bottom',
      preferredFaces: ['up', 'north', 'south', 'east', 'west'],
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
      preferredFaces: ['down', 'west'],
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
      'east', 'west',
    ]);
    expect(orderedPlacementFaces(planBlockPlacement('spruce_log[axis=x]'), 'up')).toEqual([]);
    expect(planBlockPlacement('oak_door[facing=north,hinge=right]')?.cursor).toEqual([0.75, 1, 0.5]);
    expect(planBlockPlacement('oak_door[facing=north,hinge=left]')?.cursor).toEqual([0.25, 1, 0.5]);
    expect(planBlockPlacement('lever[face=floor,facing=east]')?.preferredFaces).toEqual(['up']);
  });

  it('sends the requested native click half and look direction through the Mineflayer packet encoder', async () => {
    const step: BlueprintStep = {
      index: 0,
      state: 'minecraft:oak_stairs[facing=east,half=top,shape=straight,waterlogged=false]',
      item: 'oak_stairs',
      method: { kind: 'place' },
      from: [1, 2, 3],
      to: [1, 2, 3],
      cells: 1,
      y: 2,
    };
    const call = stepToBuildCall(step, [10, 60, 20]);
    expect(call.state).toBe('minecraft:oak_stairs[facing=east,half=top,shape=straight,waterlogged=false]');

    const cells = new Map<string, string>();
    // A side support exercises the cursor half. A floor support may only place the bottom state.
    cells.set(new Vec3(2, 65, 0).toString(), 'stone');
    cells.set(new Vec3(1, 64, 0).toString(), 'stone');
    const lookCalls: Array<[number, number, boolean | undefined]> = [];
    const wireOrder: Array<{ name: string; packet: Record<string, unknown> }> = [];
    const packets: Array<Record<string, unknown>> = [];

    const bot = Object.assign(new EventEmitter(), {
      _client: Object.assign(new EventEmitter(), {
        serializer: { writable: true },
        write: vi.fn((name: string, packet: Record<string, unknown>) => {
          wireOrder.push({ name, packet });
          if (name !== 'block_place') return;
          packets.push(packet);
          const dest = new Vec3(1, 65, 0);
          cells.set(dest.toString(), 'oak_stairs');
          bot.emit('blockUpdate', mkBlock('air', dest), mkBlock('oak_stairs', dest));
        }),
      }),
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
      supportFeature: (feature: string) => registry.supportFeature(feature),
      setControlState: vi.fn(),
      swingArm: vi.fn(),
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
    }) as unknown as Bot;

    depRequire('mineflayer/lib/plugins/generic_place')(bot);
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

    expect(landedFace).toBe('west');
    expect(lookCalls).toEqual([[cardinalToMineflayerYaw('east'), 0, true]]);
    expect(bot.lookAt).not.toHaveBeenCalled();
    expect(packets).toEqual([expect.objectContaining({ direction: 4, cursorY: 0.75 })]);
    // Regression: Mineflayer's `bot.look(..., true)` does not write a `look` packet synchronously;
    // `placeOnce` must flush `look` on the wire BEFORE `block_place` so the server uses the target yaw.
    const firstPlaceIdx = wireOrder.findIndex((p) => p.name === 'block_place');
    const lookBeforePlace = wireOrder.slice(0, firstPlaceIdx).find((p) => p.name === 'look');
    expect(lookBeforePlace?.packet).toMatchObject({
      yaw: 270,
      pitch: 0,
      onGround: true,
      flags: { onGround: true, hasHorizontalCollision: false },
    });
    cells.delete(new Vec3(1, 65, 0).toString());
    await expect(runBlueprintStep(bot, step, [0, 63, -3], ctx))
      .rejects.toThrow(/放置回读.*目标是.*facing=east,half=top/);
    expect(packets).toHaveLength(2);
  });

  it('flushes exact Notchian yaw for all 4 stair facings before block_place and replaces wrong-facing stairs when confirmed', async () => {
    const cases: Array<{ facing: 'north' | 'south' | 'east' | 'west'; expectedYaw: number }> = [
      { facing: 'north', expectedYaw: 180 },
      { facing: 'south', expectedYaw: 0 },
      { facing: 'west', expectedYaw: 90 },
      { facing: 'east', expectedYaw: 270 },
    ];
    for (const { facing, expectedYaw } of cases) {
      const dest = new Vec3(1, 65, 0);
      const wire: Array<{ name: string; packet: Record<string, unknown> }> = [];
      let placedBlock: ReturnType<typeof mkBlock> | null = null;
      const bot = Object.assign(new EventEmitter(), {
        _client: Object.assign(new EventEmitter(), {
          serializer: { writable: true },
          write: vi.fn((name: string, packet: Record<string, unknown>) => {
            wire.push({ name, packet });
            if (name !== 'block_place') return;
            const b = mkBlock('cobblestone_stairs', dest);
            b.getProperties = () => ({ facing, half: 'bottom', shape: 'straight', waterlogged: false });
            placedBlock = b;
            bot.emit('blockUpdate', mkBlock('air', dest), b);
          }),
        }),
        registry,
        version: '1.21.1',
        game: { dimension: 'overworld', gameMode: 'survival' },
        player: { ping: 20 },
        entity: {
          position: new Vec3(0.5, 64, 0.5),
          yaw: 1.23,
          pitch: 0.4,
          height: 1.8,
          eyeHeight: 1.62,
          width: 0.6,
          onGround: true,
          effects: {},
          velocity: new Vec3(0, 0, 0),
        },
        entities: {},
        heldItem: { name: 'cobblestone_stairs', count: 8 },
        inventory: { items: () => [{ name: 'cobblestone_stairs', count: 8 }], slots: Array(46).fill(null) },
        currentWindow: null,
        supportFeature: (feature: string) => registry.supportFeature(feature),
        setControlState: vi.fn(),
        swingArm: vi.fn(),
        // Simulate Mineflayer's `bot.look(..., true)`: mutates entity.yaw only, never writes a packet!
        look: vi.fn(async (yaw: number, pitch: number) => {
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
          const p = pos.floored();
          if (p.equals(dest)) return placedBlock ?? mkBlock('air', p);
          return mkBlock(p.y < 65 ? 'stone' : 'air', p);
        },
        placeBlock: vi.fn(async () => {}),
      }) as unknown as Bot;
      depRequire('mineflayer/lib/plugins/generic_place')(bot);
      installMineflayerFixes(bot, noopLog as never);
      const ctx = { aborted: () => false } as unknown as SkillContext;
      const landed = await placeIntoCell(
        bot,
        { x: 1, y: 65, z: 0 },
        'cobblestone_stairs',
        ctx,
        undefined,
        undefined,
        undefined,
        `minecraft:cobblestone_stairs[facing=${facing},half=bottom,shape=straight,waterlogged=false]`,
      );
      expect(landed).toBe('up');
      const placeIdx = wire.findIndex((p) => p.name === 'block_place');
      expect(placeIdx).toBeGreaterThan(0);
      const lastLookBeforePlace = [...wire.slice(0, placeIdx)].reverse().find((p) => p.name === 'look');
      expect(lastLookBeforePlace?.packet.yaw).toBe(expectedYaw);
      expect(lastLookBeforePlace?.packet.pitch).toBe(0);
    }

    // Wrong-facing existing stair must NOT be skipped as "already matching" by skillBuild;
    // when confirmedClearCells includes the cell, skillBuild digs and replaces it cleanly.
    const target = new Vec3(1, 65, 0);
    const wrongStair = mkBlock('cobblestone_stairs', target);
    wrongStair.getProperties = () => ({ facing: 'east', half: 'bottom', shape: 'inner_right', waterlogged: false });
    let currentBlock = wrongStair;
    let dug = 0;
    const wire2: Array<{ name: string; packet: Record<string, unknown> }> = [];
    const stairItem = { name: 'cobblestone_stairs', count: 8, type: registry.itemsByName.cobblestone_stairs.id, slot: 36 };
    const pickItem = { name: 'wooden_pickaxe', count: 1, type: registry.itemsByName.wooden_pickaxe.id, slot: 37 };
    const slots2: Array<unknown> = Array(46).fill(null);
    slots2[36] = stairItem;
    slots2[37] = pickItem;
    const bot2 = Object.assign(new EventEmitter(), {
      _client: Object.assign(new EventEmitter(), {
        serializer: { writable: true },
        write: vi.fn((name: string, packet: Record<string, unknown>) => {
          wire2.push({ name, packet });
          if (name !== 'block_place') return;
          const b = mkBlock('cobblestone_stairs', target);
          b.getProperties = () => ({ facing: 'south', half: 'bottom', shape: 'straight', waterlogged: false });
          currentBlock = b;
          bot2.emit('blockUpdate', mkBlock('air', target), b);
        }),
      }),
      registry,
      version: '1.21.1',
      game: { dimension: 'overworld', gameMode: 'survival' },
      player: { ping: 20 },
      entity: {
        position: new Vec3(0.5, 64, 0.5),
        yaw: -Math.PI / 2,
        pitch: 0,
        height: 1.8,
        eyeHeight: 1.62,
        width: 0.6,
        onGround: true,
        effects: {},
        velocity: new Vec3(0, 0, 0),
      },
      entities: {},
      quickBarSlot: 0,
      heldItem: stairItem,
      inventory: { hotbarStart: 36, items: () => [stairItem, pickItem], slots: slots2 },
      setQuickBarSlot: vi.fn((slot: number) => {
        bot2.quickBarSlot = slot;
        bot2.heldItem = (slots2[36 + slot] ?? null) as never;
      }),
      currentWindow: null,
      supportFeature: (feature: string) => registry.supportFeature(feature),
      setControlState: vi.fn(),
      swingArm: vi.fn(),
      look: vi.fn(async (yaw: number, pitch: number) => { bot2.entity.yaw = yaw; bot2.entity.pitch = pitch; }),
      lookAt: vi.fn(async () => {}),
      craft: vi.fn(async () => {}),
      equip: vi.fn(async (item: { slot?: number }) => {
        if (typeof item.slot === 'number' && item.slot >= 36) bot2.setQuickBarSlot(item.slot - 36);
        else bot2.heldItem = item as never;
      }),
      canDigBlock: () => true,
      digTime: () => 50,
      dig: vi.fn(async () => {
        dug++;
        currentBlock = mkBlock('air', target);
      }),
      _updateBlockState: vi.fn(),
      openContainer: vi.fn(async () => {}),
      clickWindow: vi.fn(async () => {}),
      blockAt: (pos: Vec3) => {
        const p = pos.floored();
        if (p.equals(target)) return currentBlock;
        return mkBlock(p.y < 65 ? 'stone' : 'air', p);
      },
      placeBlock: vi.fn(async () => {}),
    }) as unknown as Bot;
    depRequire('mineflayer/lib/plugins/generic_place')(bot2);
    installMineflayerFixes(bot2, noopLog as never);
    const step: BlueprintStep = {
      index: 0,
      state: 'minecraft:cobblestone_stairs[facing=south,half=bottom,shape=straight,waterlogged=false]',
      item: 'cobblestone_stairs',
      method: { kind: 'place' },
      from: [0, 0, 0],
      to: [0, 0, 0],
      cells: 1,
      y: 0,
    };
    const ctx2 = { aborted: () => false } as unknown as SkillContext;
    await runBlueprintStep(bot2, step, [1, 65, 0], ctx2, undefined, undefined, new Set(['1,65,0']));
    expect(dug).toBe(1);
    expect(worldStateAt(bot2, { x: 1, y: 65, z: 0 })).toContain('facing=south');
    const placeIdx2 = wire2.findIndex((p) => p.name === 'block_place');
    const lookBefore2 = [...wire2.slice(0, placeIdx2)].reverse().find((p) => p.name === 'look');
    expect(lookBefore2?.packet.yaw).toBe(0);
  });

  it('keeps a same-type wrong stair and a wrong door companion out of completed steps', () => {
    const accepted = acceptBlueprint({
      site_mode: 'retrofit', axis_order: 'YZX', size_xyz: [2, 2, 1],
      palette: [
        'minecraft:oak_stairs[facing=east,half=top]',
        'minecraft:oak_door[facing=south,half=lower,hinge=right]',
        'minecraft:structure_void',
        'minecraft:oak_door[facing=south,half=upper,hinge=right]',
      ],
      layers: [[[0, 1]], [[2, 3]]],
    });
    expect(accepted.failures).toEqual([]);
    const correctStair = mkBlock('oak_stairs', new Vec3(0, 0, 0));
    correctStair.getProperties = () => ({ facing: 'east', half: 'top', shape: 'outer_right', waterlogged: true });
    const observed = worldStateAt({ blockAt: () => correctStair } as unknown as Bot, { x: 0, y: 0, z: 0 });
    expect(placementGeometryMatches(accepted.blueprint!.layers[0]![0]![0]!, observed!)).toBe(true);
    const diff = diffBlueprint(accepted.blueprint!, accepted.plan!, [10, 60, 20], (x, y) => {
      if (x === 10) return 'oak_stairs[facing=west,half=top]';
      return y === 60 ? 'oak_door[facing=south,half=lower,hinge=right,open=false]'
        : 'oak_door[facing=south,half=upper,hinge=left]';
    });
    expect(diff.doneSteps).toEqual([]);
    expect(diff.conflicts).toEqual([
      expect.objectContaining({ actual: 'minecraft:oak_stairs[facing=west,half=top]', pos: [10, 60, 20] }),
      expect.objectContaining({ actual: 'minecraft:oak_door[facing=south,half=upper,hinge=left]', pos: [11, 61, 20] }),
    ]);
    const door = mkBlock('oak_door', new Vec3(11, 61, 20));
    door.getProperties = () => ({ facing: 'south', half: 'upper', hinge: 'left' });
    const doorStep = accepted.plan!.steps.find(step => step.item === 'oak_door')!;
    expect(() => verifyBlueprintStepChecks(
      { blockAt: () => door } as unknown as Bot, doorStep, [10, 60, 20], accepted.plan!.checks,
    )).toThrow('hinge=left');
  });
});
