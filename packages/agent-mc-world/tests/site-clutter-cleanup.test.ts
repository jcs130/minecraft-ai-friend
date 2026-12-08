import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Bot } from 'mineflayer';
import pathfinderPkg, { Movements } from 'mineflayer-pathfinder';
import AStar from 'mineflayer-pathfinder/lib/astar.js';
import Move from 'mineflayer-pathfinder/lib/move.js';
import type { Block } from 'prismarine-block';
import { Vec3 } from 'vec3';
import { describe, expect, it, vi } from 'vitest';
import { acceptBlueprint } from '../core/blueprint-plan.ts';
import { installPathfinderPerf, setSiteZones, type SiteZone } from '../core/pathfinder-perf.ts';
import { ScaffoldBook, scaffoldBookScope } from '../core/scaffold-book.ts';
import type { BlueprintDesk, SkillContext } from '../core/skill-context.ts';
import { parseSteps } from '../core/skills.ts';
import { skillBuild, skillBuildBlueprint } from '../core/skills-build.ts';
import { skillExcavate } from '../core/skills-dig.ts';
import {
  armTemporaryScaffoldPlacement,
  attachTemporaryScaffoldBook,
  prepareTemporaryScaffoldPlacement,
  reclaimPendingTemporaryScaffold,
  recordTemporaryScaffold,
} from '../core/temporary-scaffold.ts';
import { WorksBook } from '../core/works.ts';
import { installWorldIdentity } from '../core/world-scope.ts';

const { goals } = pathfinderPkg as unknown as { goals: { GoalNear: new (...a: number[]) => unknown } };

const require = createRequire(import.meta.url);
const dependency = createRequire(require.resolve('mineflayer'));
const registry = require('minecraft-data')('1.20.6') as Bot['registry'];
const Blocks = dependency('prismarine-block')('1.20.6') as typeof Block;
const World = dependency('prismarine-world')(registry);
const Chunk = dependency('prismarine-chunk')(registry);
const owner = { server: 'paper-tig.test:25565', account: 'offline:tested-player' };
const scope = scaffoldBookScope(owner, 'minecraft:overworld');

function makeBlock(name: string, pos: Vec3): Block {
  const def = registry.blocksByName[name];
  if (!def) throw new Error(`Unknown block in 1.20.6 registry: ${name}`);
  const b = Blocks.fromStateId(def.defaultState, 0);
  b.position = pos;
  return b;
}

function createRig(options?: { withPathfinder?: boolean; world?: string }) {
  const events = new EventEmitter();
  const client = new EventEmitter();
  const cells = new Map<string, Block>();
  const dug: string[] = [];
  const placed: Array<{ name: string; pos: [number, number, number] }> = [];
  const stock: Array<{ name: string; count: number; type: number }> = [
    { name: 'iron_pickaxe', count: 1, type: registry.itemsByName.iron_pickaxe.id },
  ];
  const movementsLog: Array<{ canDig: boolean; scaffoldingCount: number; goal: unknown }> = [];

  const getCell = (p: Vec3) => cells.get(`${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`) ?? makeBlock('air', p.floored());
  const seed = (name: string, p: Vec3) => {
    const f = p.floored();
    const b = makeBlock(name, f);
    cells.set(`${f.x},${f.y},${f.z}`, b);
    return b;
  };
  // Base stone ground at y = 63 across -12..12
  for (let x = -12; x <= 12; x++) {
    for (let z = -12; z <= 12; z++) seed('stone', new Vec3(x, 63, z));
  }

  const bot = Object.assign(events, {
    _client: client,
    registry,
    game: { dimension: 'overworld', minY: -64, height: 384 },
    entity: { position: new Vec3(0.5, 64, 0.5), width: 0.6, eyeHeight: 1.62, onGround: true, effects: {}, height: 1.8 },
    entities: {} as Record<string, unknown>,
    heldItem: null as null | { name: string; count: number; type: number },
    inventory: { items: () => stock, slots: [] },
    health: 20,
    food: 20,
    players: {},
    blockAt: (p: Vec3) => getCell(p),
    canDigBlock: (b: Block) => {
      const e = bot.entity.position;
      return Math.hypot(b.position.x + 0.5 - e.x, b.position.y + 0.5 - (e.y + 1.62), b.position.z + 0.5 - e.z) <= 4.5;
    },
    digTime: () => 20,
    canSeeBlock: () => true,
    waitForTicks: async () => undefined,
    clearControlStates: () => undefined,
    setControlState: () => undefined,
    lookAt: async () => undefined,
    unequip: async () => undefined,
    equip: async (itemOrType: number | { type: number; name: string }) => {
      const id = typeof itemOrType === 'number' ? itemOrType : itemOrType.type;
      const found = stock.find((s) => s.type === id) ?? null;
      bot.heldItem = found;
    },
    dig: async (block: Block) => {
      const f = block.position.floored();
      dug.push(`${f.x},${f.y},${f.z}`);
      const air = makeBlock('air', f);
      cells.set(`${f.x},${f.y},${f.z}`, air);
      events.emit('blockUpdate', block, air);
      const id = registry.itemsByName[block.name]?.id;
      if (id !== undefined) stock.push({ name: block.name, count: 1, type: id });
    },
    placeBlock: async (ref: Block, face: Vec3) => {
      const target = ref.position.plus(face).floored();
      const held = bot.heldItem ?? stock[0];
      if (!held) throw new Error('No item held');
      const before = getCell(target);
      const next = seed(held.name, target);
      placed.push({ name: held.name, pos: [target.x, target.y, target.z] });
      events.emit('blockUpdate', before, next);
    },
  }) as unknown as Bot;
  installWorldIdentity(bot);
  client.emit('login', { worldState: { name: options?.world ?? 'minecraft:overworld' } });

  if (options?.withPathfinder) {
    const movements = { canDig: true, scafoldingBlocks: [registry.itemsByName.cobblestone.id] };
    Object.assign(bot, {
      pathfinder: {
        movements,
        stop: () => undefined,
        setGoal: () => undefined,
        isMining: () => false,
        isBuilding: () => false,
        goto: async (goal: { x?: number; y?: number; z?: number }) => {
          movementsLog.push({
            canDig: movements.canDig,
            scaffoldingCount: movements.scafoldingBlocks.length,
            goal,
          });
          const p = bot.entity.position;
          const gx = goal.x ?? p.x;
          const gy = goal.y ?? p.y;
          const gz = goal.z ?? p.z;
          // For GoalNear(x, y, z, r), stand adjacent at (x - 1, 64, z) if ground is open
          const destX = Math.floor(gx) === Math.floor(p.x) ? gx : gx + (p.x < gx ? -1.5 : 1.5);
          bot.entity.position = new Vec3(destX, Math.max(64, gy), gz + 0.5);
        },
      },
    });
  }

  return { bot, client, events, cells, dug, placed, stock, seed, movementsLog };
}

describe('site clutter & persistent scaffold cleanup', () => {
  it('persists confirmed temporary scaffolds in ScaffoldBook and reclaims them after chunkColumnUnload using walkOnly without placing new blocks', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'scaffold-book-'));
    try {
      const file = join(dir, 'minecraft-scaffolds.json');
      const book = new ScaffoldBook(file);
      const works = new WorksBook(null);
      const r = createRig({ withPathfinder: true });
      attachTemporaryScaffoldBook(r.bot, book, undefined, owner);

      // Bot stands at (0.5, 64, 0.5) and places 2 temporary cobble blocks far at x=9 (out of reach) stacked vertically
      const p1 = new Vec3(9, 64, 0);
      const p2 = new Vec3(9, 65, 0);
      for (const p of [p1, p2]) {
        const before = r.bot.blockAt(p);
        const proof = prepareTemporaryScaffoldPlacement(r.bot, before);
        armTemporaryScaffoldPlacement(r.bot, p);
        r.seed('cobblestone', p);
        recordTemporaryScaffold(r.bot, proof, r.bot.blockAt(p)!);
      }
      expect(book.count(scope)).toBe(2);

      // Chunk unload + reconnect reload: persisted book keeps entries across reload
      r.events.emit('chunkColumnUnload', new Vec3(0, 0, 0));
      const reloadedBook = new ScaffoldBook(file);
      expect(reloadedBook.count(scope)).toBe(2);

      // Protect a permanent works cell from ever being touched even if somehow present
      works.note('overworld', 9, 64, 0, { kind: 'blueprint', block: 'cobblestone', site: 'tower' });
      const ctx = {
        aborted: () => false,
        works,
        scaffolds: reloadedBook,
      } as unknown as SkillContext;

      const receipt = await reclaimPendingTemporaryScaffold(r.bot, ctx, {
        move: true,
        stepOff: true,
        includePersisted: true,
      });

      // Top block (9,65,0) walked up to and reclaimed under walkOnly; bottom (9,64,0) is protected by WorksBook
      expect(r.dug).toEqual(['9,65,0']);
      expect(receipt).toContain('拆除 1 块');
      expect(reloadedBook.has(scope, 9, 65, 0)).toBe(false);
      expect(reloadedBook.has(scope, 9, 64, 0)).toBe(false);
      expect(r.movementsLog.length).toBeGreaterThan(0);
      expect(r.movementsLog.every((m) => m.canDig === false && m.scaffoldingCount === 0)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reclaims a proven scaffold after reconnect only in its original native world, server and account', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'scaffold-isolation-'));
    try {
      const file = join(dir, 'minecraft-scaffolds.json');
      const original = createRig({ world: 'minecraft:world_new' });
      attachTemporaryScaffoldBook(original.bot, new ScaffoldBook(file), undefined, owner);
      const at = new Vec3(3, 64, 0);
      const proof = prepareTemporaryScaffoldPlacement(original.bot, original.bot.blockAt(at));
      armTemporaryScaffoldPlacement(original.bot, at);
      original.seed('cobblestone', at);
      recordTemporaryScaffold(original.bot, proof, original.bot.blockAt(at)!);

      const reclaim = async (world: string, matchOwner?: typeof owner) => {
        const r = createRig({ world, withPathfinder: true });
        r.seed('cobblestone', at);
        const book = new ScaffoldBook(file);
        attachTemporaryScaffoldBook(r.bot, book, undefined, matchOwner);
        const ctx = { aborted: () => false, works: new WorksBook(null), scaffolds: book } as unknown as SkillContext;
        await reclaimPendingTemporaryScaffold(r.bot, ctx, { move: true, includePersisted: true });
        return { r, ctx };
      };

      const otherWorld = await reclaim('minecraft:overworld', owner);
      expect(otherWorld.r.dug).toEqual([]);
      await expect(skillBuild(otherWorld.r.bot, { skill: 'build', anchors: [[3, 64, 0]], material: 'stone' }, otherWorld.ctx))
        .rejects.toThrow('没有一格空着');
      expect(otherWorld.r.dug).toEqual([]);
      expect((await reclaim('minecraft:world_new', { ...owner, server: 'other.test:25565' })).r.dug).toEqual([]);
      expect((await reclaim('minecraft:world_new', { ...owner, account: 'offline:other' })).r.dug).toEqual([]);
      expect((await reclaim('minecraft:world_new')).r.dug).toEqual([]);
      expect((await reclaim('minecraft:world_new', owner)).r.dug).toEqual(['3,64,0']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ignores legacy dimension-only records and rejects replacements with the same name and a different state', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'scaffold-opaque-'));
    try {
      const file = join(dir, 'minecraft-scaffolds.json');
      const at = new Vec3(3, 64, 0);
      const r = createRig();
      r.seed('cobblestone', at);
      const legacy = { overworld: { '3,64,0': { name: 'cobblestone', site: null, at: 1 } } };
      writeFileSync(file, JSON.stringify(legacy));
      const book = new ScaffoldBook(file);
      expect(book.count()).toBe(0);
      const log = r.seed('oak_log', new Vec3(4, 64, 0));
      const otherAxis = Blocks.fromStateId(log.stateId + 1, 0);
      expect(otherAxis.name).toBe(log.name);
      book.note(scope, 4, 64, 0, log.name, otherAxis.stateId);
      attachTemporaryScaffoldBook(r.bot, book, undefined, owner);
      const ctx = { aborted: () => false, scaffolds: book } as unknown as SkillContext;
      await reclaimPendingTemporaryScaffold(r.bot, ctx, { includePersisted: true });
      expect(r.dug).toEqual([]);
      expect(book.count()).toBe(0);
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(legacy);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('drops cleanup authority when the world changes during equipment selection', async () => {
    const r = createRig();
    const book = new ScaffoldBook(null);
    attachTemporaryScaffoldBook(r.bot, book, undefined, owner);
    const at = new Vec3(3, 64, 0);
    const block = r.seed('cobblestone', at);
    book.note(scope, at.x, at.y, at.z, block.name, block.stateId);
    const equip = r.bot.equip.bind(r.bot);
    vi.spyOn(r.bot, 'equip').mockImplementation(async (...args) => {
      await equip(...args);
      r.client.emit('respawn', { worldState: { name: 'minecraft:world_new' } });
      r.client.emit('respawn', { worldState: { name: 'minecraft:overworld' } });
    });
    const ctx = { aborted: () => false, scaffolds: book } as unknown as SkillContext;
    await reclaimPendingTemporaryScaffold(r.bot, ctx, { includePersisted: true });
    expect(r.dug).toEqual([]);
    expect(book.count(scope)).toBe(1);
  });

  it('steps off top of a 2-block temporary pillar and dismantles both blocks top-down under walkOnly', async () => {
    const r = createRig({ withPathfinder: true });
    const book = new ScaffoldBook(null);
    attachTemporaryScaffoldBook(r.bot, book);
    for (const y of [64, 65]) {
      const p = new Vec3(4, y, 0);
      const proof = prepareTemporaryScaffoldPlacement(r.bot, r.bot.blockAt(p));
      armTemporaryScaffoldPlacement(r.bot, p);
      r.seed('cobblestone', p);
      recordTemporaryScaffold(r.bot, proof, r.bot.blockAt(p)!);
    }
    // Stand right on top of the 2-block temporary pillar at (4.5, 66, 0.5)
    r.bot.entity.position = new Vec3(4.5, 66, 0.5);
    const ctx = { aborted: () => false, scaffolds: book } as unknown as SkillContext;

    const receipt = await reclaimPendingTemporaryScaffold(r.bot, ctx, {
      move: true,
      stepOff: true,
      includePersisted: true,
    });

    expect(r.dug).toEqual(['4,65,0', '4,64,0']);
    expect(receipt).toContain('拆除 2 块');
    expect(r.bot.blockAt(new Vec3(4, 65, 0))?.name).toBe('air');
    expect(r.bot.blockAt(new Vec3(4, 64, 0))?.name).toBe('air');
    expect(r.movementsLog.every((m) => m.canDig === false && m.scaffoldingCount === 0)).toBe(true);
  });

  it('walks around an occluding wall in skillExcavate using walkOnly before rechecking visibility and digging', async () => {
    const r = createRig({ withPathfinder: true });
    // Put a wall at x=2 obstructing sight from bot at (0.5,64,0.5) to target clutter block at (5,64,0)
    r.seed('stone', new Vec3(2, 64, 0));
    r.seed('stone', new Vec3(2, 65, 0));
    r.seed('cobblestone', new Vec3(5, 64, 0));
    // Override pathfinder.goto so walking goes to the open side (6.5, 64, 0.5) with clear LoS to (5,64,0)
    (r.bot as any).pathfinder.goto = async () => {
      r.movementsLog.push({
        canDig: (r.bot as any).pathfinder.movements.canDig,
        scaffoldingCount: (r.bot as any).pathfinder.movements.scafoldingBlocks.length,
        goal: 'around-wall',
      });
      r.bot.entity.position = new Vec3(6.5, 64, 0.5);
    };

    const ctx = { aborted: () => false } as unknown as SkillContext;
    const out = await skillExcavate(r.bot, {
      skill: 'excavate',
      shape: 'box',
      fill: 'solid',
      anchors: [[5, 64, 0], [5, 64, 0]],
    }, ctx);

    expect(out).toContain('挖开了 1/1 块');
    expect(r.dug).toEqual(['5,64,0']);
    expect(r.movementsLog.some((m) => m.canDig === false && m.scaffoldingCount === 0)).toBe(true);
  });

  it('scopes blueprint conflicts to stopAfter+1, auto-clears replaceable clutter in new mode, and rejects confirm+skipConflicts together', async () => {
    expect(parseSteps([
      { skill: 'build', blueprint: 'tower', confirm: true, skipConflicts: true },
    ])).toHaveProperty('error');

    const accepted = acceptBlueprint({
      key: 'mini-tower',
      site_mode: 'new',
      size_xyz: [1, 3, 1],
      axis_order: 'YZX',
      palette: ['minecraft:cobblestone'],
      layers: [[[0]], [[0]], [[0]]],
    });
    expect(accepted.ok).toBe(true);

    const r = createRig({ withPathfinder: true });
    r.stock.push({ name: 'cobblestone', count: 16, type: registry.itemsByName.cobblestone.id });
    // Ground clutter (oak_leaves) at y=64 (layer 0), and an obstructing stone block at high layer y=66 (layer 2)
    r.seed('oak_leaves', new Vec3(2, 64, 0));
    r.seed('stone', new Vec3(2, 66, 0));

    const desk: BlueprintDesk = {
      get: () => ({
        key: 'mini-tower',
        versionId: 'v1',
        name: 'Mini',
        blueprint: accepted.blueprint!,
        plan: accepted.plan!,
        anchor: [2, 64, 0],
        cursor: 0,
        survey: null,
        startedAt: null,
      }),
      keys: () => ['mini-tower'],
      activeKey: () => 'mini-tower',
      stored: () => ({}),
      bind: vi.fn(),
      survey: vi.fn(),
      progress: vi.fn(),
    };

    const ctx = {
      aborted: () => false,
      blueprints: () => desk,
    } as unknown as SkillContext;

    // stopAfter: 0 checks only layers 0..1; leaves is not in 1.20.6 REPLACEABLE_CLUTTER, wait: let's test BOTH:
    // 1) short_grass on layer 0 auto-clears without confirm:true and ignores layer 2 stone because stopAfter:0 checks <= layer 1!
    r.seed('short_grass', new Vec3(2, 64, 0));
    const msg = await skillBuildBlueprint(r.bot, {
      skill: 'build',
      blueprint: 'mini-tower',
      at: [2, 64, 0],
      stopAfter: 0,
    }, ctx);

    expect(msg).toContain('开工前清掉了 1 个冲突格');
    expect(r.dug).toContain('2,64,0');
    expect(r.dug).not.toContain('2,66,0');
    expect(r.bot.blockAt(new Vec3(2, 64, 0))?.name).toBe('cobblestone');
  });

  it('adds high perimeter placement penalty in pathfinder within 2 blocks outside active SiteZones', () => {
    installPathfinderPerf();
    const world = new World(null).sync;
    for (let cx = -1; cx <= 1; cx++) {
      for (let cz = -1; cz <= 1; cz++) world.setColumn(cx, cz, new Chunk({ minY: -64, worldHeight: 384 }));
    }
    const STONE = registry.blocksByName.stone.defaultState;
    for (let x = -4; x <= 10; x++) {
      for (let z = -4; z <= 10; z++) {
        for (let y = 60; y <= 63; y++) world.setBlockStateId(new Vec3(x, y, z), STONE);
      }
    }
    // Bridge gap at x=3, z=0: ground removed across x=3..4 except z=3 where a walk detour exists
    for (let z = -2; z <= 2; z++) {
      for (let y = 61; y <= 63; y++) world.setBlockStateId(new Vec3(3, y, z), 0);
    }
    const bot = {
      registry,
      version: '1.20.6',
      world,
      blockAt: (p: Vec3) => world.getBlock(p),
      inventory: { items: () => [{ type: registry.itemsByName.dirt.id, count: 16, name: 'dirt', nbt: null, metadata: 0 }] },
      entity: { position: new Vec3(2.5, 64, 0.5), effects: {}, height: 1.8 },
      entities: {},
      game: { minY: -64, height: 384 },
      pathfinder: { bestHarvestTool: () => null },
    };
    const site: SiteZone = { key: 'house', min: [4, 64, -2], max: [8, 68, 2], materials: [] };

    const runSearch = (zones?: SiteZone[]) => {
      const m = new Movements(bot as never);
      if (zones) setSiteZones(m, () => zones);
      m.scafoldingBlocks = [registry.itemsByName.dirt.id];
      m.allowParkour = false;
      (m as any).clearCollisionIndex();
      (m as any).updateCollisionIndex();
      const start = new (Move as any)(2, 64, 0, 8, 0);
      const astar = new (AStar as any)(start, m, new goals.GoalNear(4, 64, 0, 0), 2000, 40, -1);
      let res = astar.compute();
      while (res.status === 'partial') res = astar.compute();
      return {
        status: res.status,
        places: (res.path as Array<{ toPlace?: Array<{ useOne?: boolean }> }>).reduce(
          (n, mv) => n + (mv.toPlace ?? []).filter((p) => !p.useOne).length,
          0,
        ),
        cost: res.cost as number,
      };
    };

    const withoutSite = runSearch();
    const withSite = runSearch([site]);
    expect(withoutSite.status).toBe('success');
    expect(withSite.status).toBe('success');
    // Without active site perimeter penalty, bridging directly across (3,63,0) costs ~2 and places 1 block;
    // with active site perimeter (+12 place cost), A* walks around via z=3 with 0 blocks placed!
    expect(withoutSite.places).toBeGreaterThan(0);
    expect(withSite.places).toBe(0);
  });

  it('auto-clears own temporary scaffold or replaceable clutter in non-blueprint skillBuild while rejecting foreign blocks', async () => {
    const r = createRig({ withPathfinder: true });
    const book = new ScaffoldBook(null);
    attachTemporaryScaffoldBook(r.bot, book);
    r.stock.push({ name: 'oak_planks', count: 8, type: registry.itemsByName.oak_planks.id });

    // Cell (2,64,0) holds our own temporary cobblestone scaffold; cell (3,64,0) holds foreign unowned stone
    const pTemp = new Vec3(2, 64, 0);
    const proof = prepareTemporaryScaffoldPlacement(r.bot, r.bot.blockAt(pTemp));
    armTemporaryScaffoldPlacement(r.bot, pTemp);
    r.seed('cobblestone', pTemp);
    recordTemporaryScaffold(r.bot, proof, r.bot.blockAt(pTemp)!);

    const ctx = { aborted: () => false, scaffolds: book } as unknown as SkillContext;
    const out = await skillBuild(r.bot, {
      skill: 'build',
      material: 'oak_planks',
      anchors: [[2, 64, 0]],
    }, ctx);

    expect(out).toContain('放下了橡木木板');
    expect(r.dug).toEqual(['2,64,0']);
    expect(r.bot.blockAt(pTemp)?.name).toBe('oak_planks');
    expect(book.has('overworld', 2, 64, 0)).toBe(false);

    // Foreign permanent stone in (3,64,0) must still block
    r.seed('stone', new Vec3(3, 64, 0));
    await expect(skillBuild(r.bot, {
      skill: 'build',
      material: 'oak_planks',
      anchors: [[3, 64, 0]],
    }, ctx)).rejects.toThrow('被别的方块占着');
  });

  it('clears replaceable snow layers in blueprint and single-block build without requiring a shovel', async () => {
    const accepted = acceptBlueprint({
      key: 'snow-clear-test',
      site_mode: 'new',
      size_xyz: [1, 3, 1],
      axis_order: 'YZX',
      palette: ['minecraft:oak_planks'],
      layers: [[[0]], [[0]], [[0]]],
    });
    expect(accepted.ok).toBe(true);

    // 1) Blueprint site clearing on `snow` (which normally requires a shovel to preserve snowballs) succeeds with only iron_pickaxe in stock.
    const r = createRig({ withPathfinder: true });
    r.stock.push({ name: 'oak_planks', count: 8, type: registry.itemsByName.oak_planks.id });
    r.seed('snow', new Vec3(2, 64, 0));

    const desk: BlueprintDesk = {
      get: () => ({
        key: 'snow-clear-test',
        versionId: 'v1',
        name: 'SnowClear',
        blueprint: accepted.blueprint!,
        plan: accepted.plan!,
        anchor: [2, 64, 0],
        cursor: 0,
        survey: null,
        startedAt: null,
      }),
      keys: () => ['snow-clear-test'],
      activeKey: () => 'snow-clear-test',
      stored: () => ({}),
      bind: vi.fn(),
      survey: vi.fn(),
      progress: vi.fn(),
    };

    const msg = await skillBuildBlueprint(r.bot, {
      skill: 'build',
      blueprint: 'snow-clear-test',
      at: [2, 64, 0],
      confirm: true,
    }, {
      aborted: () => false,
      blueprints: () => desk,
    } as unknown as SkillContext);

    expect(msg).toContain('开工前清掉了 1 个冲突格');
    expect(r.dug).toContain('2,64,0');
    expect(r.bot.blockAt(new Vec3(2, 64, 0))?.name).toBe('oak_planks');

    // 2) Non-blueprint skillBuild auto-clears `snow` without a shovel in stock.
    r.seed('snow', new Vec3(0, 64, 2));
    const single = await skillBuild(r.bot, {
      skill: 'build',
      material: 'oak_planks',
      anchors: [[0, 64, 2]],
    }, { aborted: () => false } as unknown as SkillContext);

    expect(single).toContain('放下了橡木木板');
    expect(r.dug).toContain('0,64,2');
    expect(r.bot.blockAt(new Vec3(0, 64, 2))?.name).toBe('oak_planks');
  });
});
