import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { describe, expect, it, vi } from 'vitest';
import { orderedPlacementFaces } from '../core/block-orientation.ts';
import { usableReferenceForMaterial } from '../core/placement.ts';
import { precheckStep, precheckSteps, type PrecheckDeps } from '../core/precheck.ts';
import { skillBuild } from '../core/skills-build.ts';
import type { SkillContext } from '../core/skill-context.ts';
import { MinecraftWorld, BLUEPRINT_PENDING_CONSUMPTION_TTL_MS } from '../core/world.ts';
import { MINECRAFT_CLIENT_DEFAULTS } from '../src/client/config.ts';

const req = createRequire(createRequire(import.meta.url).resolve('mineflayer'));
const registry = req('prismarine-registry')('1.21.1');
const Item = req('prismarine-item')(registry);
const Block = req('prismarine-block')(registry);

function makeBlock(name: string, pos: Vec3) {
  const b = Block.fromStateId(registry.blocksByName[name].minStateId, 0);
  b.position = pos.clone();
  return b;
}

function makeDeps(blocks: Map<string, string>): PrecheckDeps {
  return {
    resolve: (at) => Array.isArray(at) && at.length === 3 ? { x: Number(at[0]), y: Number(at[1]), z: Number(at[2]) } : null,
    blockAt: (cell) => {
      const name = blocks.get(`${cell.x},${cell.y},${cell.z}`) ?? 'air';
      return makeBlock(name, new Vec3(cell.x, cell.y, cell.z));
    },
    cellsOf: (call) => {
      if ('anchors' in call && Array.isArray(call.anchors)) {
        return call.anchors.map((a) => ({ x: Number(a[0]), y: Number(a[1]), z: Number(a[2]) }));
      }
      return null;
    },
  } as unknown as PrecheckDeps;
}

describe('torch & non-replaceable cell placement guards', () => {
  it('excludes ceiling underside (down) from torch placement faces', () => {
    expect(orderedPlacementFaces(null, undefined, 'torch')).toEqual(['up', 'north', 'south', 'west', 'east']);
    expect(orderedPlacementFaces(null, undefined, 'soul_torch')).not.toContain('down');
    expect(orderedPlacementFaces(null, undefined, 'cobblestone')).toContain('down');
  });

  it('rejects chest tops and ceiling undersides as torch supports while keeping solid floors and walls', () => {
    const worldBlocks = new Map<string, string>([
      ['0,63,0', 'chest'],
      ['0,65,0', 'stone'],
      ['1,64,0', 'stone'],
      ['2,63,0', 'stone'],
    ]);
    const bot = {
      registry,
      blockAt: (p: Vec3) => makeBlock(worldBlocks.get(`${p.x},${p.y},${p.z}`) ?? 'air', p),
    } as unknown as Bot;

    expect(usableReferenceForMaterial(bot, { x: 0, y: 64, z: 0 }, 'up', 'torch')).toBeNull();
    expect(usableReferenceForMaterial(bot, { x: 0, y: 64, z: 0 }, 'down', 'torch')).toBeNull();
    expect(usableReferenceForMaterial(bot, { x: 0, y: 64, z: 0 }, 'west', 'torch')?.name).toBe('stone');
    expect(usableReferenceForMaterial(bot, { x: 2, y: 64, z: 0 }, 'up', 'torch')?.name).toBe('stone');
    // Normal blocks can still attach to chest or ceiling underside (while sneaking).
    expect(usableReferenceForMaterial(bot, { x: 0, y: 64, z: 0 }, 'up', 'cobblestone')?.name).toBe('chest');
    expect(usableReferenceForMaterial(bot, { x: 0, y: 64, z: 0 }, 'down', 'cobblestone')?.name).toBe('stone');
  });

  it('treats a cell occupied by a non-replaceable non-solid block (torch) as occupied instead of spamming placeBlock', async () => {
    const dirt = new Item(registry.itemsByName.dirt.id, 8);
    const placeBlock = vi.fn();
    const bot = {
      registry,
      entity: { position: new Vec3(0.5, 64, 0.5), width: 0.6, height: 1.8 },
      game: { dimension: 'overworld' },
      entities: {},
      heldItem: dirt,
      inventory: { items: () => [dirt], slots: [dirt] },
      blockAt: (p: Vec3) => {
        if (p.y < 64) return makeBlock('stone', p);
        if (p.x === 1 && p.y === 64 && p.z === 0) return makeBlock('torch', p);
        return makeBlock('air', p);
      },
      equip: vi.fn(),
      placeBlock,
      setControlState: vi.fn(),
    } as unknown as Bot;
    const ctx = { aborted: () => false } as SkillContext;

    await expect(skillBuild(bot, { skill: 'build', material: 'dirt', anchors: [[1, 64, 0]] }, ctx))
      .rejects.toThrow(/没有一格空着.*火把/);
    expect(placeBlock).not.toHaveBeenCalled();
  });
});

describe('precheck fixes for tool:hand and use-on-air placeables', () => {
  it('accepts tool:"hand" on excavate without false missing-item or drop warnings', () => {
    const blocks = new Map<string, string>([['1,64,0', 'cobblestone']]);
    const bot = {
      registry,
      entity: { position: new Vec3(0.5, 64, 0.5) },
      game: { dimension: 'overworld' },
      inventory: { items: () => [], slots: [] },
    } as unknown as Bot;
    const note = precheckStep(
      bot,
      { skill: 'excavate', shape: 'box', anchors: [[1, 64, 0], [1, 64, 0]], tool: 'hand' },
      makeDeps(blocks),
    );
    expect(note).toBeNull();
  });

  it('flags use with a placeable block on an air cell at step 0 and suggests build, but skips after earlier steps', () => {
    const log = new Item(registry.itemsByName.jungle_log.id, 5);
    const blocks = new Map<string, string>([['1,64,0', 'air'], ['1,63,0', 'oak_log']]);
    const bot = {
      registry,
      entity: { position: new Vec3(0.5, 64, 0.5) },
      game: { dimension: 'overworld' },
      inventory: { items: () => [log], slots: [log] },
    } as unknown as Bot;

    const note = precheckStep(
      bot,
      { skill: 'use', item: 'jungle_log', at: [1, 64, 0] },
      makeDeps(blocks),
    );
    expect(note).toMatchObject({ level: 'hard', rule: 'use.placeableOnAir' });
    expect(note?.text).toContain('"skill":"build"');
    expect(note?.text).toContain('"material":"jungle_log"');

    const batchHits = precheckSteps(
      bot,
      [
        { skill: 'build', material: 'oak_log', anchors: [[1, 64, 0]] },
        { skill: 'use', item: 'jungle_log', at: [1, 64, 0] },
      ],
      makeDeps(blocks),
    );
    expect(batchHits.some((h) => h.note.rule === 'use.placeableOnAir')).toBe(false);
  });
});

describe('goal blueprint drift guard & unfinished blueprint prioritization', () => {
  const simpleBox = (key: string, name: string) => ({
    save: {
      key,
      name,
      site_mode: 'new',
      size_xyz: [2, 2, 2],
      palette: ['minecraft:stone'],
      layers: [[[0, 0], [0, 0]], [[0, 0], [0, 0]]],
    },
  });

  it('rejects mc_goal revise swapping one blueprint into another and auto-binds blueprint from target', async () => {
    const world = new MinecraftWorld({ cfg: structuredClone(MINECRAFT_CLIENT_DEFAULTS) });
    const bpTool = world.tools().find((t) => t.name === 'mc_blueprint')!;
    const goalTool = world.tools().find((t) => t.name === 'mc_goal')!;
    const textOf = (r: unknown) => (typeof r === 'string' ? r : (r as { text: string }).text);

    await bpTool.handler(simpleBox('castle-keep-v2', '城堡二期'), {} as never);
    await bpTool.handler(simpleBox('east-outpost-mini-v1', '东林临时落脚点'), {} as never);

    // Add goal using target without explicit blueprint and Chinese-only text: should auto-bind blueprint.
    await goalTool.handler({
      add: {
        text: '城堡二期主塔施工',
        kind: 'build',
        target: 'castle-keep-v2',
        plan: [{ do: 'build castle-keep-v2', judgment: '完工' }],
      },
    }, {} as never);
    const queried = textOf(await goalTool.handler({}, {} as never));
    expect(queried).toContain('蓝图 castle-keep-v2');

    // Attempt to bait-and-switch via revise into east-outpost-mini-v1.
    const rejected = textOf(await goalTool.handler({
      revise: {
        slot: 1,
        expectedRevision: 1,
        text: '主城堡 east-outpost-mini-v1 施工',
        plan: [{ do: 'build east-outpost-mini-v1', judgment: '完工' }],
        reason: '换一个小工程',
      },
    }, {} as never));
    expect(rejected).toContain('不能用 revise 偷换成另一个蓝图');
    expect(rejected).toContain('castle-keep-v2');
    expect(rejected).toContain('east-outpost-mini-v1');

    // Legitimate revision on the same blueprint still succeeds.
    const ok = textOf(await goalTool.handler({
      revise: {
        slot: 1,
        expectedRevision: 1,
        text: '城堡二期 castle-keep-v2 换料续建',
        plan: [{ do: 'build castle-keep-v2', judgment: '完工' }],
        reason: '换料后继续',
      },
    }, {} as never));
    expect(ok).toContain('"kind":"goal-revision"');
  });

  it('prioritizes goal-linked and nearby recent blueprints ahead of older distant abandoned sites', async () => {
    const world = new MinecraftWorld({ cfg: structuredClone(MINECRAFT_CLIENT_DEFAULTS) }) as unknown as MinecraftWorld & {
      blueprints: { bind(key: string, anchor: [number, number, number], at?: number): void; progress(key: string, cursor: number): void };
      prioritizedUnfinishedBlueprints(pos: { x: number; y: number; z: number } | null): Array<{ design: { key: string }; dist: number | null; linked: boolean }>;
    };
    const bpTool = world.tools().find((t) => t.name === 'mc_blueprint')!;
    const goalTool = world.tools().find((t) => t.name === 'mc_goal')!;

    await bpTool.handler(simpleBox('old-far-hut', '远方旧小屋'), {} as never);
    await bpTool.handler(simpleBox('near-castle-v2', '城堡二期'), {} as never);
    world.blueprints.bind('old-far-hut', [-529, 71, 418], 1000);
    world.blueprints.progress('old-far-hut', 1);
    world.blueprints.bind('near-castle-v2', [-680, 70, 452], 2000);
    world.blueprints.progress('near-castle-v2', 1);

    await goalTool.handler({
      add: {
        text: '继续盖城堡二期',
        kind: 'build',
        target: 'near-castle-v2',
        plan: [{ do: 'build near-castle-v2', judgment: '完工' }],
      },
    }, {} as never);

    const ranked = world.prioritizedUnfinishedBlueprints({ x: -678, y: 65, z: 440 });
    expect(ranked[0]?.design.key).toBe('near-castle-v2');
    expect(ranked[0]?.linked).toBe(true);
    expect(ranked[1]?.design.key).toBe('old-far-hut');
    expect((ranked[1]?.dist ?? 0)).toBeGreaterThan(100);
  });

  it('settles blueprint consumption on transient drop-pickup and expires stale pending locks via TTL', async () => {
    const world = new MinecraftWorld({ cfg: structuredClone(MINECRAFT_CLIENT_DEFAULTS) }) as unknown as MinecraftWorld & {
      bridge: { bot: Bot; retune: () => void };
      blueprints: { bind(key: string, anchor: [number, number, number], at?: number): void };
      permitBlueprintResourcePlacement(item: string, intent: { key: string; versionId: string; anchor: [number, number, number]; at: [number, number, number]; aborted: () => boolean }): { ok: true; finish: (placed: boolean) => Promise<void> } | { ok: false; reason: string };
      blueprintOwnedConsumptions: Array<{ item: string; expiresAt?: number }>;
      settleBlueprintOwnedConsumptions(stock: Record<string, number>): Record<string, number>;
    };
    const bpTool = world.tools().find((t) => t.name === 'mc_blueprint')!;
    await bpTool.handler(simpleBox('sync-test', '同步测试'), {} as never);
    const design = (world as unknown as { blueprints: { get(k: string): { versionId: string } } }).blueprints.get('sync-test');

    let carriedCount = 5;
    let placedStone = false;
    const inv = Object.assign(new EventEmitter(), {
      items: () => [{ name: 'stone', count: carriedCount }],
      slots: [],
    });
    const bot = Object.assign(new EventEmitter(), {
      _client: { write: vi.fn(), once: vi.fn() },
      registry,
      game: { dimension: 'overworld', gameMode: 'survival' },
      inventory: inv,
      blockAt: (p: Vec3) => {
        if (p.x === 0 && p.y === 64 && p.z === 0) return makeBlock(placedStone ? 'stone' : 'air', p);
        return makeBlock('air', p);
      },
    }) as unknown as Bot;
    world.bridge = { bot, retune: vi.fn() };
    world.blueprints.bind('sync-test', [0, 64, 0], Date.now());

    // Case 1: Transient decrement (5 -> 4 -> 5 via same-tick pickup) settles cleanly without throwing!
    const permit = world.permitBlueprintResourcePlacement('stone', {
      key: 'sync-test',
      versionId: design.versionId,
      anchor: [0, 64, 0],
      at: [0, 64, 0],
      aborted: () => false,
    });
    expect(permit.ok).toBe(true);
    if (!permit.ok) throw new Error(permit.reason);
    placedStone = true;
    carriedCount = 4;
    inv.emit('updateSlot');
    carriedCount = 5; // Immediate pickup brings total back to 5
    inv.emit('updateSlot');
    await expect(permit.finish(true)).resolves.toBeUndefined();
    expect(world.blueprintOwnedConsumptions).toHaveLength(0);

    // Case 2: If a pending lock is somehow still present past TTL, settleBlueprintOwnedConsumptions prunes it instead of deadlocking forever.
    world.blueprintOwnedConsumptions.push({
      bot,
      life: 0,
      scope: (world as unknown as { blueprintResourceScope(k: string, v: string, a: [number, number, number]): string })
        .blueprintResourceScope('sync-test', design.versionId, [0, 64, 0]),
      intent: { key: 'sync-test', versionId: design.versionId, anchor: [0, 64, 0], at: [0, 64, 0], aborted: () => false },
      item: 'stone',
      step: { index: 0, state: 'minecraft:stone', item: 'stone', method: { kind: 'place' }, from: [0, 0, 0], to: [1, 0, 1], cells: 4, y: 0 },
      maxAfter: 4,
      expiresAt: Date.now() - BLUEPRINT_PENDING_CONSUMPTION_TTL_MS - 1,
    } as never);
    world.settleBlueprintOwnedConsumptions({ stone: 5 });
    expect(world.blueprintOwnedConsumptions).toHaveLength(0);
  });
});
