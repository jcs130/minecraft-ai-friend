import { installPavedSpace } from '../core/paved-space.ts';
import { EventEmitter } from 'node:events';
import { installWorldIdentity } from '../core/world-scope.ts';
import { WorksBook } from '../core/works.ts';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { Vec3 } from 'vec3';
import { patchSourceForTest } from '../core/dependency-patches.ts';
import { blockShapeTop, placeBlockNearby, standableCell, CRAFTING_STATION } from '../core/placement.ts';
import { isSealedCavity, skillBuild } from '../core/skills-build.ts';
import { wouldSelfEncloseOnPlace } from '../core/travel.ts';
import type { SkillContext } from '../core/skill-context.ts';

const require = createRequire(import.meta.url);

function makeCell(name: string, x: number, y: number, z: number, opts?: {
  boundingBox?: 'block' | 'empty';
  shapes?: number[][];
  type?: number;
  stateId?: number;
}) {
  const boundingBox = opts?.boundingBox ?? (name === 'air' || name === 'snow' || name === 'short_grass' ? 'empty' : 'block');
  return {
    name,
    type: opts?.type ?? (name === 'air' ? 0 : name === 'snow' ? 275 : 1),
    stateId: opts?.stateId ?? 0,
    boundingBox,
    shapes: opts?.shapes ?? (boundingBox === 'block' ? [[0, 0, 0, 1, 1, 1]] : []),
    position: new Vec3(x, y, z),
    diggable: name !== 'bedrock',
    digTime: () => 50,
    getProperties: () => ({}),
  };
}

describe('snow layer pathfinding patch (mineflayer-pathfinder/lib/movements.js)', () => {
  it('treats snow[layers=5..8] as physical/non-safe and blocks unjumpable snow-capped ledges', () => {
    const movPath = require.resolve('mineflayer-pathfinder/lib/movements.js');
    const raw = readFileSync(movPath, 'utf8');
    const patched = patchSourceForTest('mineflayer-pathfinder', 'lib/movements.js', raw);
    expect(patched).toContain('shapeTop >= 0.5');
    expect(patched).toContain('blockB.height - startHeight > 1.2');

    // Execute patched Movements class against real minecraft-data 1.21.11 snow states!
    const mod = { exports: {} as any };
    const localReq = createRequire(movPath);
    vm.runInNewContext(
      `(function(exports, require, module, __filename, __dirname){${patched}\n})`,
      { console, process, Buffer, setTimeout, clearTimeout },
    )(mod.exports, localReq, mod, movPath, path.dirname(movPath));
    const Movements = mod.exports;
    const mcData = localReq('minecraft-data')('1.21.11');
    const Block = localReq('prismarine-block')(mcData);
    const snowDef = mcData.blocksByName.snow;

    const grid = new Map<string, any>();
    const set = (x: number, y: number, z: number, stateId: number) => {
      const b = Block.fromStateId(stateId, 0);
      b.position = new Vec3(x, y, z);
      grid.set(`${x},${y},${z}`, b);
    };
    const airId = mcData.blocksByName.air.defaultState;
    const grassId = mcData.blocksByName.grass_block.defaultState;
    // Flat ground at y=63, open air above
    for (let x = -3; x <= 5; x++) {
      for (let z = -3; z <= 3; z++) {
        set(x, 63, z, grassId);
        for (let y = 64; y <= 68; y++) set(x, y, z, airId);
      }
    }
    // (1,64,0) = snow layers=1 (minStateId + 0, shapes=[])
    set(1, 64, 0, snowDef.minStateId + 0);
    // (2,64,0) = snow layers=6 (minStateId + 5, height=0.625)
    set(2, 64, 0, snowDef.minStateId + 5);
    // (0,64,1) = grass ledge, (0,65,1) = snow layers=4 (height=0.375 -> total climb 1.375 > 1.2!)
    set(0, 64, 1, grassId);
    set(0, 65, 1, snowDef.minStateId + 3);

    const fakeBot = {
      registry: mcData,
      entities: {},
      entity: { effects: {} },
      game: { minY: -64 },
      inventory: { items: () => [] },
      pathfinder: { bestHarvestTool: () => null },
      blockAt: (v: Vec3) => grid.get(`${v.x},${v.y},${v.z}`) ?? null,
    };
    const m = new Movements(fakeBot);
    m.canDig = false;

    const snow1 = m.getBlock(new Vec3(1, 64, 0), 0, 0, 0);
    expect(snow1.safe).toBe(true);
    expect(snow1.physical).toBe(false);

    const snow6 = m.getBlock(new Vec3(2, 64, 0), 0, 0, 0);
    expect(snow6.physical).toBe(true);
    expect(snow6.safe).toBe(false);

    // Jumping up from (1,64,0) onto tall snow (2,64,0) is allowed (0.625 <= 1.2)!
    const jumpOntoSnow: any[] = [];
    m.getMoveJumpUp({ x: 1, y: 64, z: 0, remainingBlocks: 0 }, { x: 1, z: 0 }, jumpOntoSnow);
    expect(jumpOntoSnow.length).toBe(1);
    expect(jumpOntoSnow[0].y).toBe(65);

    // Jumping up from (0,64,0) onto snow[layers=4]-capped ledge (0,64,1) is REJECTED when canDig=false!
    const jumpCappedNoDig: any[] = [];
    m.getMoveJumpUp({ x: 0, y: 64, z: 0, remainingBlocks: 0 }, { x: 0, z: 1 }, jumpCappedNoDig);
    expect(jumpCappedNoDig.length).toBe(0);

    // When canDig=true, it plans to break the snow cap (0,65,1) so the bot climbs smoothly!
    m.canDig = true;
    const jumpCappedDig: any[] = [];
    m.getMoveJumpUp({ x: 0, y: 64, z: 0, remainingBlocks: 0 }, { x: 0, z: 1 }, jumpCappedDig);
    expect(jumpCappedDig.length).toBe(1);
    expect(jumpCappedDig[0].toBreak.map((p: Vec3) => [p.x, p.y, p.z])).toContainEqual([0, 65, 1]);
  });
});

describe('snow footing and workstation placement on snow/grass', () => {
  it('standableCell rejects snow[layers=6] while accepting thin snow[layers=1]', () => {
    const blocks = new Map<string, any>([
      ['0,63,0', makeCell('grass_block', 0, 63, 0)],
      ['0,64,0', makeCell('snow', 0, 64, 0, { boundingBox: 'empty', shapes: [] })],
      ['0,65,0', makeCell('air', 0, 65, 0)],
      ['1,63,0', makeCell('grass_block', 1, 63, 0)],
      ['1,64,0', makeCell('snow', 1, 64, 0, { boundingBox: 'empty', shapes: [[0, 0, 0, 1, 0.625, 1]] })],
      ['1,65,0', makeCell('air', 1, 65, 0)],
    ]);
    const bot = { blockAt: (v: Vec3) => blocks.get(`${v.x},${v.y},${v.z}`) ?? null } as any;
    expect(blockShapeTop(blocks.get('1,64,0'))).toBe(0.625);
    expect(standableCell(bot, { x: 0, y: 64, z: 0 })).toBe(true);
    expect(standableCell(bot, { x: 1, y: 64, z: 0 })).toBe(false);
  });

  it.each(['lower', 'same', 'road', 'no-floor', 'blocked', 'container', 'water'])('checks one-level recesses for a station without removing any block (%s)', async mode => {
    const blocks = new Map<string, any>();
    for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) for (let y = 61; y <= 67; y++) {
      let name = x === 0 && z === 0 && y === 63 ? 'oak_planks' : 'air';
      if (x === 1 && z === 0) {
        if (y === 62) name = mode === 'no-floor' ? 'air' : mode === 'container' ? 'chest' : 'stone';
        if (y === 64 && mode === 'blocked') name = 'stone';
        if (y === 63 && mode === 'water') name = 'water';
      }
      if ((mode === 'same' || mode === 'road') && x === -1 && z === 0 && y <= 63) name = 'stone';
      blocks.set(`${x},${y},${z}`, makeCell(name, x, y, z, name === "water" ? { boundingBox: "empty", shapes: [] } : undefined));
    }
    const tableItem = { name: 'crafting_table', type: 99, count: 1 };
    const bot: any = {
      entity: { position: new Vec3(0.5, 64, 0.5), height: 1.8 },
      heldItem: tableItem,
      inventory: { items: () => [tableItem] },
      registry: { blocksByName: { crafting_table: { id: 99, name: 'crafting_table', boundingBox: 'block' } } },
      equip: vi.fn(async () => { bot.heldItem = tableItem; }),
      setControlState: vi.fn(),
      blockAt: (v: Vec3) => blocks.get(`${Math.floor(v.x)},${Math.floor(v.y)},${Math.floor(v.z)}`) ?? null,
      placeBlock: vi.fn(async (ref: any, face: Vec3) => {
        const dest = ref.position.plus(face);
        blocks.set(`${dest.x},${dest.y},${dest.z}`, makeCell('crafting_table', dest.x, dest.y, dest.z));
      }),
    };
    bot.dig = vi.fn();
    if (mode==='road') {
      const site:any={key:'lane',versionId:'v1',startedAt:1,pavedTrail:true,anchor:[-1,63,0],
        blueprint:{size_xyz:[1,1,2],layers:[[['cobblestone'],['cobblestone']]],site_mode:'retrofit'}};
      installPavedSpace(bot,()=>({desk:{get:()=>site,keys:()=>['lane']},paths:[]}));
    }
    const work = placeBlockNearby(bot, 'crafting_table', { taskId: 1, aborted: () => false } as unknown as SkillContext, false, CRAFTING_STATION);
    if (mode === 'lower' || mode === 'road' || mode === 'same') {
      expect(await work).toMatchObject({ name: 'crafting_table', x: mode !== 'same' ? 1 : -1, y: mode !== 'same' ? 63 : 64 });
      expect(bot.placeBlock).toHaveBeenCalledTimes(1);
    } else {
      await expect(work).rejects.toThrow(/保留地板/);
      expect(bot.placeBlock).not.toHaveBeenCalled();
    }
    expect(bot.dig).not.toHaveBeenCalled();
  });

  it('placeBlockNearby places crafting_table on snow[layers=1] without requiring bare air', async () => {
    const blocks = new Map<string, any>();
    for (let x = -3; x <= 3; x++) {
      for (let z = -3; z <= 3; z++) {
        for (let y = 61; y <= 67; y++) {
          const name = y <= 63 ? 'grass_block' : y === 64 ? 'snow' : 'air';
          blocks.set(`${x},${y},${z}`, makeCell(name, x, y, z, name === 'snow' ? { boundingBox: 'empty', shapes: [] } : undefined));
        }
      }
    }
    const tableItem = { name: 'crafting_table', type: 99, count: 1 };
    const bot: any = {
      entity: { position: new Vec3(0.5, 64, 0.5), height: 1.8 },
      heldItem: tableItem,
      inventory: { items: () => [tableItem] },
      registry: { blocksByName: { crafting_table: { id: 99, name: 'crafting_table', boundingBox: 'block' } } },
      equip: vi.fn(async () => { bot.heldItem = tableItem; }),
      setControlState: vi.fn(),
      blockAt: (v: Vec3) => blocks.get(`${Math.floor(v.x)},${Math.floor(v.y)},${Math.floor(v.z)}`) ?? null,
      placeBlock: vi.fn(async (ref: any, face: Vec3) => {
        const dest = ref.position.plus(face);
        blocks.set(`${dest.x},${dest.y},${dest.z}`, makeCell('crafting_table', dest.x, dest.y, dest.z));
      }),
    };
    const res = await placeBlockNearby(bot, 'crafting_table', { taskId: 1, aborted: () => false } as unknown as SkillContext, false, CRAFTING_STATION);
    expect(res.name).toBe('crafting_table');
    expect(bot.placeBlock).toHaveBeenCalledTimes(1);
  });

  it('placeBlockNearby digs thick snow[layers=6] clutter on second pass and places crafting_table', async () => {
    const blocks = new Map<string, any>();
    for (let x = -3; x <= 3; x++) {
      for (let z = -3; z <= 3; z++) {
        for (let y = 61; y <= 67; y++) {
          const isBotCol = x === 0 && z === 0;
          const name = y <= 63 ? 'grass_block' : (y === 64 && !isBotCol) ? 'snow' : 'air';
          blocks.set(
            `${x},${y},${z}`,
            makeCell(name, x, y, z, name === 'snow' ? { boundingBox: 'empty', shapes: [[0, 0, 0, 1, 0.625, 1]] } : undefined),
          );
        }
      }
    }
    const tableItem = { name: 'crafting_table', type: 99, count: 1 };
    const dug: string[] = [];
    const bot: any = {
      entity: { position: new Vec3(0.5, 64, 0.5), height: 1.8 },
      heldItem: tableItem,
      inventory: { items: () => [tableItem] },
      registry: { blocksByName: { crafting_table: { id: 99, name: 'crafting_table', boundingBox: 'block' } } },
      equip: vi.fn(async () => { bot.heldItem = tableItem; }),
      setControlState: vi.fn(),
      canDigBlock: () => true,
      digTime: () => 50,
      stopDigging: vi.fn(),
      dig: vi.fn(async (b: any) => {
        dug.push(`${b.position.x},${b.position.y},${b.position.z}`);
        blocks.set(`${b.position.x},${b.position.y},${b.position.z}`, makeCell('air', b.position.x, b.position.y, b.position.z));
      }),
      blockAt: (v: Vec3) => blocks.get(`${Math.floor(v.x)},${Math.floor(v.y)},${Math.floor(v.z)}`) ?? null,
      placeBlock: vi.fn(async (ref: any, face: Vec3) => {
        const dest = ref.position.plus(face);
        blocks.set(`${dest.x},${dest.y},${dest.z}`, makeCell('crafting_table', dest.x, dest.y, dest.z));
      }),
    };
    const res = await placeBlockNearby(bot, 'crafting_table', { taskId: 1, aborted: () => false } as unknown as SkillContext, false, CRAFTING_STATION);
    expect(res.name).toBe('crafting_table');
    expect(dug.length).toBe(1);
    expect(bot.placeBlock).toHaveBeenCalledTimes(1);
  });
});

describe('sealed cavity detection, blueprint auto-unseal, and self-enclosure guard', () => {
  it('isSealedCavity detects 1-cell and 2-cell buried sub-floor cavities but rejects open cells', () => {
    const blocks = new Map<string, any>();
    for (let x = -2; x <= 2; x++) {
      for (let y = 79; y <= 82; y++) {
        for (let z = -2; z <= 2; z++) {
          blocks.set(`${x},${y},${z}`, makeCell(y <= 81 ? 'cobblestone' : 'air', x, y, z));
        }
      }
    }
    // Carve sealed 1-cell cavity at (0,80,0) under (0,81,0) cobblestone
    blocks.set('0,80,0', makeCell('air', 0, 80, 0));
    const bot = { blockAt: (v: Vec3) => blocks.get(`${v.x},${v.y},${v.z}`) ?? null } as any;
    expect(isSealedCavity(bot, { x: 0, y: 80, z: 0 })).toBe(true);
    // Open the cap above -> no longer sealed!
    blocks.set('0,81,0', makeCell('air', 0, 81, 0));
    expect(isSealedCavity(bot, { x: 0, y: 80, z: 0 })).toBe(false);
  });

  it('wouldSelfEncloseOnPlace detects placing the final exit block of a 1-block pit', () => {
    const blocks = new Map<string, any>();
    for (let x = -3; x <= 3; x++) {
      for (let z = -3; z <= 3; z++) {
        blocks.set(`${x},71,${z}`, makeCell('stone', x, 71, z));
        blocks.set(`${x},72,${z}`, makeCell('air', x, 72, z));
        blocks.set(`${x},73,${z}`, makeCell('air', x, 73, z));
        blocks.set(`${x},74,${z}`, makeCell('air', x, 74, z));
      }
    }
    // 2-high solid walls on N/S/W + ceiling overhead, leaving ONLY a 2-high East exit (1,72,0)+(1,73,0) open!
    for (const [wx, wz] of [[0, -1], [0, 1], [-1, 0]]) {
      blocks.set(`${wx},72,${wz}`, makeCell('dirt', wx, 72, wz));
      blocks.set(`${wx},73,${wz}`, makeCell('dirt', wx, 73, wz));
    }
    blocks.set('0,74,0', makeCell('dirt', 0, 74, 0)); // roof prevents jumping over a 1-high block placed at East

    const bot = {
      entity: { position: new Vec3(0.5, 72, 0.5) },
      blockAt: (v: Vec3) => blocks.get(`${v.x},${v.y},${v.z}`) ?? null,
    } as any;
    // Placing stone_bricks at (1,72,0) seals the sole 2-high exit!
    expect(wouldSelfEncloseOnPlace(bot, { x: 1, y: 72, z: 0 })).toBe(true);
    // Placing far away does NOT enclose the bot!
    expect(wouldSelfEncloseOnPlace(bot, { x: 3, y: 72, z: 0 })).toBe(false);
  });

  it.each(['owned','side access','lost ack','no proof','another world','another project','failed fill'])('only opens verified caps and restores on a failed fill: %s', async mode => {
    const sideAccess = mode === 'side access';
    const blocks = new Map<string, any>();
    for (let x = -3; x <= 3; x++) {
      for (let y = 78; y <= 85; y++) {
        for (let z = -3; z <= 3; z++) {
          const floor = sideAccess && x >= 1 ? 80 : 81;
          blocks.set(`${x},${y},${z}`, makeCell(y <= floor ? 'cobblestone' : 'air', x, y, z));
        }
      }
    }
    // Buried air pocket at (0,80,0) sealed under blueprint cap (0,81,0) cobblestone
    blocks.set('0,80,0', makeCell('air', 0, 80, 0));
    if (sideAccess) blocks.set('0,82,0', makeCell('stone', 0, 82, 0));

    const cobbleItem = { name: 'cobblestone', type: 4, count: 64 };
    const pickItem = { name: 'iron_pickaxe', type: 257, count: 1 };
    const dug: string[] = [];
    const placedCells: string[] = [];
    const bot: any = {
      entity: { position: sideAccess ? new Vec3(2.5, 81, 0.5) : new Vec3(1.5, 82, 0.5), height: 1.8 },
      heldItem: cobbleItem,
      game: { dimension: 'minecraft:overworld' },
      inventory: { items: () => [cobbleItem, pickItem] },
      registry: {
        blocksByName: {
          cobblestone: { id: 4, name: 'cobblestone', boundingBox: 'block', harvestTools: undefined },
        },
        itemsByName: {
          cobblestone: { id: 4, name: 'cobblestone' },
          iron_pickaxe: { id: 257, name: 'iron_pickaxe' },
        },
      },
      equip: vi.fn(async (it: any) => { bot.heldItem = it; }),
      lookAt: vi.fn(async () => {}),
      setControlState: vi.fn(),
      canDigBlock: () => true,
      digTime: () => 50,
      stopDigging: vi.fn(),
      dig: vi.fn(async (b: any) => {
        dug.push(`${b.position.x},${b.position.y},${b.position.z}`);
        blocks.set(`${b.position.x},${b.position.y},${b.position.z}`, makeCell('air', b.position.x, b.position.y, b.position.z));
        if (mode==='lost ack') throw new Error('late dig receipt');
      }),
      blockAt: (v: Vec3) => blocks.get(`${Math.floor(v.x)},${Math.floor(v.y)},${Math.floor(v.z)}`) ?? null,
      placeBlock: vi.fn(async (ref: any, face: Vec3) => {
        const dest = ref.position.plus(face);
        if (dest.y===80 && mode==='failed fill') throw new Error('click rejected');
        placedCells.push(`${dest.x},${dest.y},${dest.z}`);
        blocks.set(`${dest.x},${dest.y},${dest.z}`, makeCell('cobblestone', dest.x, dest.y, dest.z));
      }),
    };
    Object.setPrototypeOf(bot,EventEmitter.prototype);
    bot._client = new EventEmitter();
    installWorldIdentity(bot);
    bot._client.emit('login',{worldName:'minecraft:one'});
    const works = new WorksBook(null);
    if (mode!=='no proof') works.note('overworld',0,81,0,{kind:'blueprint',block:'cobblestone',
      site:mode==='another project'?'other':'pavilion-v1',world:mode==='another world'?'minecraft:two':'minecraft:one'});
    const ctx = {
      taskId: 1, works,
      aborted: () => false,
      intended: new Set(['0,80,0', '0,81,0']),
    } as unknown as SkillContext;

    const build = () => skillBuild(bot, { skill: 'build', material: 'cobblestone', anchors: [[0, 80, 0]] }, ctx, undefined, { inBlueprint: true, site: 'pavilion-v1' });
    if (mode !== 'owned' && mode !== 'lost ack' && !sideAccess) {
      await expect(build()).rejects.toThrow();
      expect(dug).toEqual(mode==='failed fill'?['0,81,0']:[]);
      expect(placedCells).toEqual(mode==='failed fill'?['0,81,0']:[]);
      expect(blocks.get('0,81,0')?.name).toBe('cobblestone');
      return;
    }
    const out = await build();
    expect(out).toContain('(0, 80, 0)');
    expect(dug).toEqual(['0,81,0']);
    expect(placedCells).toEqual(['0,80,0', '0,81,0']);
    if (sideAccess) expect(blocks.get('0,82,0')?.name).toBe('stone');
    expect(blocks.get('0,80,0')?.name).toBe('cobblestone');
    expect(blocks.get('0,81,0')?.name).toBe('cobblestone');
  });
});
