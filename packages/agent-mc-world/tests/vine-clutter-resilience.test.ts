import { describe, expect, it, vi } from 'vitest';
import { Vec3 } from 'vec3';
import { isVanillaPlaceReplaceable } from '../core/cell-facts.ts';
import { installPathfinderPerf, enterBuildModePathGuard } from '../core/pathfinder-perf.ts';
import { skillBuild, skillBuildBlueprint } from '../core/skills-build.ts';
import { BlueprintBook } from '../core/blueprint-book.ts';
import { acceptBlueprint } from '../core/blueprint-plan.ts';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SkillContext } from '../core/skill-context.ts';
import pathfinderPkg from 'mineflayer-pathfinder';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const mcData = require('minecraft-data')('1.21.1');
const { Movements } = pathfinderPkg;

function makeBlock(name: string, x: number, y: number, z: number, opts: { boundingBox?: string; shapes?: number[][]; diggable?: boolean } = {}) {
  const isAir = name === 'air' || name === 'cave_air' || name === 'void_air';
  const isEmpty = isAir || name === 'vine' || name === 'torch' || name === 'short_grass';
  const bb = opts.boundingBox ?? (isEmpty ? 'empty' : 'block');
  const shapes = opts.shapes ?? (bb === 'block' ? [[0, 0, 0, 1, 1, 1]] : []);
  return {
    name,
    type: mcData.blocksByName[name]?.id ?? 1,
    stateId: mcData.blocksByName[name]?.defaultState ?? 1,
    boundingBox: bb,
    shapes,
    diggable: opts.diggable ?? !isAir,
    position: new Vec3(x, y, z),
    getProperties: () => ({}),
  };
}

function makeWorldBot(blocks: Map<string, ReturnType<typeof makeBlock>>, pos = new Vec3(0.5, 64, 0.5)) {
  const key = (x: number, y: number, z: number) => `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
  const blockAt = (p: Vec3) => blocks.get(key(p.x, p.y, p.z)) ?? makeBlock('air', Math.floor(p.x), Math.floor(p.y), Math.floor(p.z));
  const dug: string[] = [];
  const placed: string[] = [];
  const invItems: Array<{ name: string; count: number; type: number; metadata: number; slot: number }> = [
    { name: 'cobblestone', count: 32, type: mcData.itemsByName.cobblestone.id, metadata: 0, slot: 36 },
    { name: 'torch', count: 16, type: mcData.itemsByName.torch.id, metadata: 0, slot: 37 },
    { name: 'scaffolding', count: 16, type: mcData.itemsByName.scaffolding.id, metadata: 0, slot: 38 },
  ];
  const bot: any = {
    version: '1.21.1',
    registry: mcData,
    entity: { position: pos.clone(), eyeHeight: 1.62, onGround: true, yaw: 0, pitch: 0 },
    entities: {},
    heldItem: invItems[0],
    on: vi.fn(),
    once: vi.fn(),
    off: vi.fn(),
    removeListener: vi.fn(),
    _client: { write: vi.fn(), serializer: { writable: true } },
    inventory: {
      items: () => invItems.filter(i => i.count > 0),
      slots: [],
      emptySlotCount: () => 20,
    },
    world: { getBlock: (p: Vec3) => blockAt(p), raycast: () => null },
    blockAt,
    digTime: () => 20,
    canDigBlock: (b: any) => b && b.diggable !== false && Math.hypot(b.position.x + 0.5 - bot.entity.position.x, b.position.y + 0.5 - (bot.entity.position.y + 1.62), b.position.z + 0.5 - bot.entity.position.z) <= 4.5,
    dig: vi.fn(async (b: any) => {
      const k = key(b.position.x, b.position.y, b.position.z);
      dug.push(`${b.name}@(${k})`);
      blocks.set(k, makeBlock('air', b.position.x, b.position.y, b.position.z));
    }),
    equip: vi.fn(async (item: any) => { bot.heldItem = item; }),
    setControlState: vi.fn(),
    clearControlStates: vi.fn(),
    lookAt: vi.fn(async () => {}),
    placeBlock: vi.fn(async (ref: any, face: Vec3) => {
      const dir = face.y < 0 ? 0 : face.y > 0 ? 1 : face.z < 0 ? 2 : face.z > 0 ? 3 : face.x < 0 ? 4 : 5;
      bot._client.write('block_place', { location: ref.position, direction: dir, hand: 0 });
      const dest = ref.position.plus(face);
      const k = key(dest.x, dest.y, dest.z);
      const mat = bot.heldItem?.name ?? 'cobblestone';
      placed.push(`${mat}@(${k})`);
      if (mat === 'scaffolding') {
        const below = blockAt(new Vec3(dest.x, dest.y - 1, dest.z));
        if (below.boundingBox !== 'block') return; // emulate vanilla unsupported side scaffolding drop
      }
      blocks.set(k, makeBlock(mat, dest.x, dest.y, dest.z));
    }),
    pathfinder: {
      movements: new Movements({ registry: mcData, version: '1.21.1' } as any),
      goto: vi.fn(async () => { throw new Error('no path'); }),
      setGoal: vi.fn(),
    },
    game: { dimension: 'minecraft:overworld', minY: -64, height: 384 },
    _dug: dug,
    _placed: placed,
  };
  return bot;
}

describe('vine & replaceable clutter resilience', () => {
  it('classifies vanilla replaceable plants while excluding non-replaceable flowers/carpets', () => {
    expect(isVanillaPlaceReplaceable('vine')).toBe(true);
    expect(isVanillaPlaceReplaceable('minecraft:vine[east=true]')).toBe(true);
    expect(isVanillaPlaceReplaceable('short_grass')).toBe(true);
    expect(isVanillaPlaceReplaceable('glow_lichen')).toBe(true);
    expect(isVanillaPlaceReplaceable('dandelion')).toBe(false);
    expect(isVanillaPlaceReplaceable('moss_carpet')).toBe(false);
    expect(isVanillaPlaceReplaceable('torch')).toBe(false);
  });

  it('marks vine and short_grass as replaceable in pathfinder search cache even in build mode (canDig=false)', () => {
    installPathfinderPerf();
    const vineState = mcData.blocksByName.vine.defaultState;
    const grassState = mcData.blocksByName.short_grass.defaultState;
    const flowerState = mcData.blocksByName.dandelion.defaultState;
    const stoneState = mcData.blocksByName.cobblestone.defaultState;
    const states = new Map<string, number>([
      ['0,64,0', vineState],
      ['1,64,0', grassState],
      ['2,64,0', flowerState],
      ['0,63,0', stoneState],
    ]);
    const bot: any = {
      version: '1.21.1',
      registry: mcData,
      world: {
        getBlockStateId: (p: Vec3) => states.get(`${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`) ?? 0,
        getColumn: () => ({}),
      },
      entity: { position: new Vec3(0.5, 64, 0.5), effects: {} },
      pathfinder: {
        movements: new Movements({ registry: mcData, version: '1.21.1' } as any),
        bestHarvestTool: () => null,
      },
    };
    const m = bot.pathfinder.movements;
    m.bot = bot;
    const release = enterBuildModePathGuard(bot, { allowScaffold: true });
    try {
      expect(m.canDig).toBe(false);
      // Trigger search cache construction via AStar compute wrapper
      const AStar = require('mineflayer-pathfinder/lib/astar.js');
      const goal = { heuristic: () => 0, isEnd: () => true, hasChanged: () => false };
      const astar = new AStar(new Vec3(0, 64, 0), m, goal, 50, 10);
      astar.compute();
      const cache = astar.__searchCache;
      m.__sliceCache = cache;
      const vineBlk = m.getBlock(new Vec3(0, 64, 0), 0, 0, 0);
      const grassBlk = m.getBlock(new Vec3(1, 64, 0), 0, 0, 0);
      const flowerBlk = m.getBlock(new Vec3(2, 64, 0), 0, 0, 0);
      expect(vineBlk.replaceable).toBe(true);
      expect(grassBlk.replaceable).toBe(true);
      expect(flowerBlk.replaceable).toBe(false);
    } finally {
      m.__sliceCache = null;
      release();
    }
  });

  it('auto-clears vine in target cell before placing even when temporary=true', async () => {
    const blocks = new Map<string, ReturnType<typeof makeBlock>>();
    blocks.set('0,63,0', makeBlock('cobblestone', 0, 63, 0));
    blocks.set('2,63,0', makeBlock('cobblestone', 2, 63, 0));
    blocks.set('2,64,0', makeBlock('vine', 2, 64, 0));
    const bot = makeWorldBot(blocks, new Vec3(0.5, 64, 0.5));
    const ctx: SkillContext = { aborted: () => false };

    const res = await skillBuild(bot, {
      skill: 'build',
      material: 'cobblestone',
      anchors: [[2, 64, 0]],
      temporary: true,
    }, ctx);

    expect(res).toContain('放下了圆石');
    expect(bot._dug).toContain('vine@(2,64,0)');
    expect(bot.blockAt(new Vec3(2, 64, 0)).name).toBe('cobblestone');
  });

  it('reports exact occluding wall instead of placement-retry-cached when auto-clear cannot see target', async () => {
    const blocks = new Map<string, ReturnType<typeof makeBlock>>();
    blocks.set('0,63,0', makeBlock('cobblestone', 0, 63, 0));
    blocks.set('1,64,0', makeBlock('cobblestone', 1, 64, 0));
    blocks.set('1,65,0', makeBlock('cobblestone', 1, 65, 0));
    blocks.set('2,63,0', makeBlock('cobblestone', 2, 63, 0));
    blocks.set('2,64,0', makeBlock('vine', 2, 64, 0));
    const bot = makeWorldBot(blocks, new Vec3(0.5, 64, 0.5));
    const ctx: SkillContext = { aborted: () => false };

    let err: any = null;
    try {
      await skillBuild(bot, {
        skill: 'build',
        material: 'torch',
        anchors: [[2, 64, 0]],
      }, ctx);
    } catch (e) {
      err = e;
    }
    expect(err).toBeTruthy();
    expect(err.code).not.toBe('placement-retry-cached');
    expect(String(err.message)).not.toContain('本机暂缓重复放置');
    expect(String(err.message)).toContain('自动清障未就绪');
    expect(String(err.message)).toContain('挡住');
  });

  it('explains scaffolding support rule when side-placing scaffolding over air fails to confirm', async () => {
    const blocks = new Map<string, ReturnType<typeof makeBlock>>();
    blocks.set('0,63,0', makeBlock('cobblestone', 0, 63, 0));
    // reference cobblestone at (2,64,1) has a directly visible north face toward (2,64,0);
    // below (2,64,0) is air (2,63,0) and no horizontal neighbor is scaffolding.
    blocks.set('2,64,1', makeBlock('cobblestone', 2, 64, 1));
    const bot = makeWorldBot(blocks, new Vec3(0.5, 64, 0.5));
    const ctx: SkillContext = { aborted: () => false };

    let err: any = null;
    try {
      await skillBuild(bot, {
        skill: 'build',
        material: 'scaffolding',
        anchors: [[2, 64, 0]],
      }, ctx);
    } catch (e) {
      err = e;
    }
    expect(err).toBeTruthy();
    expect(String(err.message)).toContain('竹脚手架下方悬空');
  });

  it('defers unreachable wild vines in should-be-air cells so blueprint placement still proceeds', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vine-bp-'));
    try {
      const book = new BlueprintBook(dir);
      const accepted = acceptBlueprint({
        key: 'mini-tower',
        site_mode: 'new',
        size_xyz: [5, 2, 1],
        axis_order: 'YZX',
        palette: ['minecraft:air', 'minecraft:cobblestone'],
        layers: [
          [[1, 0, 0, 0, 1]],
          [[1, 0, 0, 0, 0]],
        ],
      });
      expect(accepted.ok).toBe(true);
      if (!accepted.ok) throw new Error('bad blueprint');
      book.save({ key: 'mini-tower', name: 'Mini Tower' }, accepted);
      const desk: NonNullable<ReturnType<NonNullable<SkillContext['blueprints']>>> = {
        get: (k) => {
          const s = book.get(k);
          return s ? {
            key: s.key,
            name: s.name,
            blueprint: s.blueprint,
            plan: s.plan,
            anchor: s.anchor ?? null,
            progress: s.progress,
            versionId: s.versionId,
            digest: s.digest,
          } : null;
        },
        keys: () => book.keys(),
        bind: (k, a) => { book.bind(k, a); },
        progress: (k, c) => { book.progress(k, c); },
        stored: () => ({}),
        noteSurvey: () => {},
      };

      const blocks = new Map<string, ReturnType<typeof makeBlock>>();
      for (let x = 0; x <= 7; x++) {
        blocks.set(`${x},63,0`, makeBlock('cobblestone', x, 63, 0));
      }
      // Base layer already matches; upper layer still needs cobblestone at (2,65,0)
      blocks.set('2,64,0', makeBlock('cobblestone', 2, 64, 0));
      blocks.set('6,64,0', makeBlock('cobblestone', 6, 64, 0));
      // Wild vine in should-be-air cell (6,65,0) is > 4.5 blocks away (out of reach)
      blocks.set('6,65,0', makeBlock('vine', 6, 65, 0));

      const bot = makeWorldBot(blocks, new Vec3(0.5, 64, 0.5));
      const ctx: SkillContext = {
        aborted: () => false,
        blueprints: () => desk,
      };

      const receipt = await skillBuildBlueprint(bot, {
        skill: 'build',
        blueprint: 'mini-tower',
        at: [2, 64, 0],
        confirm: true,
      }, ctx);

      expect(bot.blockAt(new Vec3(2, 65, 0)).name).toBe('cobblestone');
      expect(receipt).toContain('自然藤蔓/薄雪/垫脚');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
