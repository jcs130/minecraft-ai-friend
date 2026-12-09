import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import mcData from 'minecraft-data';
import { describe, expect, it, vi } from 'vitest';
import { BlueprintBook } from '../core/blueprint-book.ts';
import { acceptBlueprint } from '../core/blueprint-plan.ts';
import { ensureAxeForWoodWork, isWoodDemolitionBlock } from '../core/skills-dig.ts';
import { skillBuildBlueprint } from '../core/skills-build.ts';
import type { SkillContext } from '../core/skill-context.ts';
import { narrateWorldSegments } from '../core/terrain.ts';
import type { WorldSnapshot } from '../core/types.ts';
import {
  MinecraftAgentClient,
  MINECRAFT_CLIENT_DEFAULTS,
  MinecraftTaskWorker,
  nullLogger,
  type MinecraftTaskBodyPort,
} from '../src/client/index.ts';
import { MinecraftClientWorld } from '../src/client/world.ts';

const registry121 = mcData('1.21.1');

function makeItem(name: string, count: number, slot = 36) {
  const def = registry121.itemsByName[name];
  if (!def) throw new Error(`unknown item ${name}`);
  return { name, type: def.id, count, slot, metadata: 0, maxDurability: null, durabilityUsed: 0 };
}

function makeBlock(name: string, x: number, y: number, z: number) {
  const def = registry121.blocksByName[name]!;
  return {
    name,
    type: def.id,
    stateId: def.defaultState,
    position: new Vec3(x, y, z),
    boundingBox: name === 'air' ? 'empty' : 'block',
    shapes: name === 'air' ? [] : [[0, 0, 0, 1, 1, 1]],
    diggable: name !== 'air',
    getProperties: () => ({}),
  };
}

describe('closure-mainline-76 fixes', () => {
  it('auto-crafts best available axe before bulk wood demolition and skips small/hand/existing-axe cases', async () => {
    const ctx: SkillContext = { aborted: () => false, signal: new AbortController().signal };

    // 1. Recognizes wood demolition blocks
    const regBot = { registry: registry121 } as unknown as Bot;
    expect(isWoodDemolitionBlock(regBot, 'oak_planks')).toBe(true);
    expect(isWoodDemolitionBlock(regBot, 'spruce_stairs')).toBe(true);
    expect(isWoodDemolitionBlock(regBot, 'crafting_table')).toBe(true);
    expect(isWoodDemolitionBlock(regBot, 'cobblestone')).toBe(false);

    // 2. Auto-crafts stone_axe when cobblestone + sticks + nearby crafting_table are present for >=4 wood blocks
    const slots: Array<ReturnType<typeof makeItem> | null> = Array(46).fill(null);
    slots[36] = makeItem('cobblestone', 6, 36);
    slots[37] = makeItem('stick', 4, 37);
    const crafted: string[] = [];
    const tableBlock = makeBlock('crafting_table', 1, 64, 0);
    const stoneAxeId = registry121.itemsByName['stone_axe']!.id;
    const cobbleId = registry121.itemsByName['cobblestone']!.id;
    const stickId = registry121.itemsByName['stick']!.id;
    const stoneAxeRecipe = {
      result: { id: stoneAxeId, count: 1 },
      requiresTable: true,
      delta: [
        { id: cobbleId, count: -3 },
        { id: stickId, count: -2 },
        { id: stoneAxeId, count: 1 },
      ],
      inShape: [
        [{ id: cobbleId }, { id: cobbleId }],
        [{ id: cobbleId }, { id: stickId }],
        [{ id: -1 }, { id: stickId }],
      ],
    };
    const bot = Object.assign(new EventEmitter(), {
      registry: registry121,
      version: '1.21.1',
      entity: { id: 1, position: new Vec3(0.5, 64, 0.5), eyeHeight: 1.62, onGround: true, velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0 },
      game: { dimension: 'overworld', minY: -64, height: 384 },
      entities: {},
      players: {},
      currentWindow: null,
      quickBarSlot: 0,
      heldItem: slots[36],
      inventory: {
        hotbarStart: 36,
        inventoryStart: 9,
        inventoryEnd: 45,
        selectedItem: null,
        slots,
        items: () => slots.slice(9, 45).filter(Boolean),
        emptySlotCount: () => slots.slice(9, 45).filter(s => s === null).length,
      },
      findBlock: ({ matching }: { matching: number | number[] | ((b: any) => boolean) }) => {
        const hit = typeof matching === 'number'
          ? matching === tableBlock.type
          : Array.isArray(matching)
            ? matching.includes(tableBlock.type)
            : matching(tableBlock);
        return hit ? tableBlock : null;
      },
      findBlocks: ({ matching }: { matching: number | number[] | ((b: any) => boolean) }) => {
        const hit = typeof matching === 'number'
          ? matching === tableBlock.type
          : Array.isArray(matching)
            ? matching.includes(tableBlock.type)
            : matching(tableBlock);
        return hit ? [tableBlock.position] : [];
      },
      blockAt: (p: Vec3) => {
        const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
        if (x === 1 && y === 64 && z === 0) return tableBlock;
        if (y === 64 && z === 2 && x >= 0 && x <= 3) return makeBlock('oak_planks', x, y, z);
        return makeBlock(y < 64 ? 'stone' : 'air', x, y, z);
      },
      recipesAll: (itemId: number) => (itemId === stoneAxeId ? [stoneAxeRecipe] : []),
      recipesFor: (itemId: number, _meta: unknown, _min: unknown, table: unknown) => {
        if (itemId === stoneAxeId && table) return [stoneAxeRecipe];
        return [];
      },
      lookAt: vi.fn(async () => {}),
      craft: vi.fn(async (recipe: any) => {
        const outName = registry121.items[recipe.result.id]!.name;
        crafted.push(outName);
        slots[38] = makeItem(outName, 1, 38);
      }),
      pathfinder: { setGoal() {}, isMoving: () => false, goto: vi.fn(async () => {}) },
    }) as unknown as Bot;

    const fourPlanks = [0, 1, 2, 3].map(x => ({ x, y: 64, z: 2 }));
    // Under threshold (<4) -> no craft
    expect(await ensureAxeForWoodWork(bot, fourPlanks.slice(0, 3), ctx)).toBeNull();
    expect(crafted).toEqual([]);
    // Explicit hand -> no craft
    expect(await ensureAxeForWoodWork(bot, fourPlanks, ctx, 'hand')).toBeNull();
    expect(crafted).toEqual([]);
    // Bulk wood (>=4) without axe -> crafts stone_axe
    const note = await ensureAxeForWoodWork(bot, fourPlanks, ctx);
    expect(note).toContain('石斧');
    expect(crafted).toEqual(['stone_axe']);
    // Second call already has stone_axe -> no duplicate craft
    expect(await ensureAxeForWoodWork(bot, fourPlanks, ctx)).toBeNull();
    expect(crafted).toEqual(['stone_axe']);
  });

  it('reports working in place instead of standing still when narrating active body work', () => {
    const snap: WorldSnapshot = {
      dimension: 'overworld',
      world: { key: 'minecraft:overworld', dimensionType: 'minecraft:overworld', source: 'vanilla' },
      gameMode: 'survival',
      position: { x: -120, y: 64, z: 96 },
      facing: 'west',
      motion: 'still',
      heading: null,
      standingOn: 'grass_block',
      onGround: true,
      inWater: false,
      oxygen: 20,
      biome: 'plains',
      timeOfDay: 6000,
      raining: false,
      light: 15,
      realTime: '2026-12-09 22:00',
      health: 20,
      maxHealth: 20,
      food: 20,
      xpLevel: 5,
      invSynced: true,
      heldItem: 'stone_axe',
      inventory: [],
      equipment: [],
      effects: [],
      entities: [],
      entitiesOmitted: 0,
      blocksScanned: true,
      nearbyBlocks: [],
      terrain: [],
      players: [],
    };
    const idleSegs = narrateWorldSegments(snap, null, null, 'current', undefined, false);
    const workSegs = narrateWorldSegments(snap, null, null, 'current', undefined, true);
    expect(idleSegs.find(s => s.key === 'place')?.text).toContain('我站着没动');
    expect(workSegs.find(s => s.key === 'place')?.text).toContain('我正原地作业');
    expect(workSegs.find(s => s.key === 'place')?.text).not.toContain('我站着没动');
  });

  it('refuses blueprint completion when even one extra block remains inside the blueprint volume, and completes only on 0-diff exact match', async () => {
    const book = new BlueprintBook();
    const accepted = acceptBlueprint({
      key: 'exact-box',
      site_mode: 'new' as const,
      size_xyz: [2, 1, 1] as [number, number, number],
      axis_order: 'YZX' as const,
      palette: ['minecraft:air', 'minecraft:oak_planks'],
      layers: [[[1, 0]]],
    });
    expect(accepted.ok).toBe(true);
    book.save({ key: 'exact-box', name: '精确小框' }, {
      blueprint: accepted.blueprint!,
      plan: accepted.plan!,
      metrics: accepted.metrics!,
    });

    // World has expected oak_planks already at (0,64,0) AND 1 extra dirt block at (1,64,0) which blueprint expects to be air ('.')
    const blocks = new Map<string, string>([
      ['0,64,0', 'oak_planks'],
      ['1,64,0', 'dirt'],
    ]);
    const invItems = [makeItem('oak_planks', 16, 36)];
    const bot = Object.assign(new EventEmitter(), {
      registry: registry121,
      version: '1.21.1',
      entity: { id: 1, position: new Vec3(0.5, 64, 2.5), onGround: true },
      game: { dimension: 'overworld', minY: -64, height: 384 },
      entities: {},
      heldItem: invItems[0],
      inventory: {
        items: () => invItems,
        slots: Array.from({ length: 45 }, (_, i) => invItems.find(it => it.slot === i) ?? null),
      },
      blockAt: (p: Vec3) => {
        const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
        const name = blocks.get(`${x},${y},${z}`) ?? (y < 64 ? 'stone' : 'air');
        return makeBlock(name, x, y, z);
      },
      equip: vi.fn(async (item: any) => { (bot as any).heldItem = item; }),
      lookAt: vi.fn(async () => {}),
      placeBlock: vi.fn(async () => {}),
      pathfinder: { setGoal() {}, isMoving: () => false, goto: vi.fn(async () => {}) },
    }) as unknown as Bot;

    const desk = {
      get: (k: string) => {
        const d = book.get(k);
        if (!d) return null;
        const b = book.binding(k);
        return {
          key: d.key, name: d.name, blueprint: d.blueprint, plan: d.plan, versionId: d.versionId,
          anchor: b?.anchor ?? null, cursor: b?.cursor ?? 0, startedAt: b?.startedAt ?? null, survey: b?.survey ?? null,
        };
      },
      bind: (k: string, at: [number, number, number]) => book.bind(k, at),
      progress: (k: string, cursor: number) => book.progress(k, cursor),
      survey: (k: string, anchor: [number, number, number], s: any) => book.survey(k, anchor, s),
      keys: () => book.keys(),
      activeKey: () => 'exact-box',
      stored: () => new Map<string, number>(),
    };

    const partials: string[] = [];
    const ctx: SkillContext = {
      aborted: () => false,
      signal: new AbortController().signal,
      blueprints: () => desk as never,
      partial: (msg) => { partials.push(msg); },
    };

    // With skipConflicts:true, the 1 extra dirt block remains -> MUST NOT declare complete!
    const partialReceipt = await skillBuildBlueprint(
      bot,
      { skill: 'build', blueprint: 'exact-box', at: [0, 64, 0], skipConflicts: true },
      ctx,
    );
    expect(partialReceipt).toContain('未达到逐格完全匹配');
    expect(partialReceipt).toContain('多 1 格');
    expect(partialReceipt).not.toContain('整张图施工完了');
    expect(partials.some(p => p.includes('未达到逐格完全匹配'))).toBe(true);

    // Once the extra block is removed -> 0 missing, 0 wrong, 0 extra -> exact match complete!
    blocks.delete('1,64,0');
    partials.length = 0;
    const exactReceipt = await skillBuildBlueprint(
      bot,
      { skill: 'build', blueprint: 'exact-box', at: [0, 64, 0] },
      ctx,
    );
    expect(exactReceipt).toContain('逐格完全匹配（0 少、0 错、0 多）');
    expect(partials).toEqual([]);
  });

  it('injects live site dossier and exact-match execution contract into blueprintDesign cognition request', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'mc-design-site-'));
    const cfg = { ...structuredClone(MINECRAFT_CLIENT_DEFAULTS), host: 'offline.invalid', username: 'Fixture' };
    let capturedBrief = '';
    const world = new MinecraftClientWorld({
      cfg,
      dataDir,
      extension: { module: new URL('./fixtures/blueprint-design-engine.mjs', import.meta.url).href, tools: [] },
    });
    const client = new MinecraftAgentClient({
      cfg,
      dataDir,
      log: nullLogger(),
      autoAcknowledgeBarriers: true,
      cognition: async (request, signal) => {
        capturedBrief = request.brief;
        expect(request.tools).toEqual(['mc_blueprint_submit']);
        const jobId = request.brief.match(/job_id (\S+)。/)?.[1];
        expect(jobId).toBeTruthy();
        await client.call('mc_blueprint_submit', {
          job_id: jobId,
          key: 'site_cabin',
          site_mode: 'new',
          size_xyz: [3, 3, 3],
          ops: [{ op: 'set', at: [0, 0, 0], block: 'minecraft:oak_planks' }],
        }, { signal });
        return { text: 'designed' };
      },
    }, world);
    try {
      await client.connect();
      const turn = await client.beginTurn();
      const outcome = await client.call('mc_blueprint', {
        design: {
          key: 'site_cabin',
          name: '精准木屋',
          at: [-120, 64, 96],
          size: [7, 5, 7],
          brief: '按现场地形建一栋紧凑木屋。',
        },
      }, { turnId: turn.id });
      expect(outcome.failed).not.toBe(true);
      await expect.poll(() => capturedBrief.length > 0, { timeout: 2500 }).toBe(true);
      expect(capturedBrief).toContain('[现场实测地形与既有方块]');
      expect(capturedBrief).toContain('(-120,64,96)');
      expect(capturedBrief).toContain('7×5×7');
      expect(capturedBrief).toContain('多一格、少一格、错一格材质或朝向都不算完工');
    } finally {
      await client.disconnect();
      rmSync(dataDir, { recursive: true, force: true });
    }
  }, 15_000);

  it('exposes activeSummary while MinecraftTaskWorker is running and clears it on settlement', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'mc-worker-summary-'));
    let releaseDecision!: () => void;
    const waitDecision = new Promise<void>(resolve => { releaseDecision = resolve; });
    const body: MinecraftTaskBodyPort = {
      journal: { run: 'run-1', dataDir, scope: 'test' },
      toolPrefix: 'mc_',
      executionState: () => ({ run: 'run-1', generation: 1, phase: 'idle', activeCount: 0, detachedCount: 0, pendingCalls: 0, pendingTactics: 0 }),
      status: () => ({ phase: 'started', connection: { ready: true }, latestCursor: 1 }),
      tools: () => [],
      refreshFacts: async () => {},
      currentFacts: () => null,
      call: async () => ({ text: 'ok', failed: false }),
      task: () => null,
      events: async () => ({ nextCursor: 1 }),
      pendingBarrier: () => null,
      acknowledgeBarrier: () => {},
    };
    const events: string[] = [];
    const worker = new MinecraftTaskWorker(body, {
      cooperative: true,
      onEvent: (e) => { events.push(e.type); },
      decide: async () => {
        await waitDecision;
        return { type: 'finish', summary: 'done' };
      },
    });
    try {
      expect(worker.activeSummary()).toBeNull();
      worker.start('job-1', 'run-1', '拆掉旧木板并按精确蓝图施工');
      const summary = worker.activeSummary();
      expect(summary).toMatchObject({
        id: 'job-1',
        run: 'run-1',
        goal: '拆掉旧木板并按精确蓝图施工',
        stepCount: 0,
      });
      expect(events).toContain('minecraft.task_agent.accepted');
      releaseDecision();
      await worker.settled('job-1', 'run-1');
      expect(worker.activeSummary()).toBeNull();
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
