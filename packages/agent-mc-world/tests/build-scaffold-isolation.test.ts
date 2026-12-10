import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { describe, expect, it, vi } from 'vitest';
import {
  enterBlueprintBuildScaffold,
  enterBuildModePathGuard,
  installPathfinderPerf,
  isBuildModePathGuardActive,
  reapplyBuildModePathGuard,
  setSiteZones,
} from '../core/pathfinder-perf.ts';
import { reapplyWalkOnlyPath, walkOnlyPath } from '../core/travel.ts';
import { scaffoldNames } from '../core/placement.ts';
import { defaultPolicy, FALLBACK_DEFAULTS } from '../core/policy.ts';
import { isBuildModeDedicatedScaffold, isBuildModePathScaffold } from '../core/scaffold-material.ts';
import { acceptBlueprint } from '../core/blueprint-plan.ts';
import { BlueprintBook } from '../core/blueprint-book.ts';
import { parseBlueprintArgs } from '../core/blueprint-submission.ts';
import { clearBlueprintConflicts, gradeSiteArea } from '../core/skills-build.ts';
import { skillExcavate } from '../core/skills-dig.ts';
import {
  armTemporaryScaffoldPlacement,
  prepareTemporaryScaffoldPlacement,
  reclaimPendingTemporaryScaffold,
  recordTemporaryScaffold,
} from '../core/temporary-scaffold.ts';
import type { SkillContext } from '../core/skill-context.ts';

const require = createRequire(import.meta.url);
const registry = require('minecraft-data')('1.21.1');
const pathfinderPkg = require('mineflayer-pathfinder');
const { Movements } = pathfinderPkg;

function makeMockBlock(name: string, pos: Vec3) {
  const def = registry.blocksByName[name]!;
  return {
    name,
    type: def.id,
    stateId: def.defaultState,
    position: pos.floored(),
    boundingBox: name === 'air' ? 'empty' : 'block',
    shapes: name === 'air' ? [] : [[0, 0, 0, 1, 1, 1]],
    diggable: name !== 'air',
    getProperties: () => ({}),
  };
}

describe('build-mode scaffold isolation & blueprint/foundation protection', () => {
  it('restricts build-mode pathfinder to canDig=false and dedicated dirt-only scaffolds (never cobblestone/planks)', () => {
    installPathfinderPerf();
    const dirtId = registry.itemsByName['dirt'].id;
    const cobbleId = registry.itemsByName['cobblestone'].id;
    const planksId = registry.itemsByName['oak_planks'].id;

    const bot = Object.assign(new EventEmitter(), {
      registry,
      version: '1.21.1',
      entity: { id: 1, position: new Vec3(0.5, 64, 0.5), onGround: true },
      game: { dimension: 'overworld', minY: -64, height: 384 },
      entities: {},
      blockAt: (p: Vec3) => makeMockBlock(p.y < 64 ? 'stone' : 'air', p),
      world: {},
      pathfinder: {} as { movements?: unknown },
    }) as unknown as Bot;

    const m = new Movements(bot);
    m.canDig = true;
    m.allow1by1towers = false;
    m.scafoldingBlocks = [cobbleId, dirtId, planksId];
    bot.pathfinder.movements = m;

    expect(isBuildModeDedicatedScaffold('dirt')).toBe(true);
    expect(isBuildModeDedicatedScaffold('scaffolding')).toBe(true);
    expect(isBuildModeDedicatedScaffold('cobblestone')).toBe(false);
    expect(isBuildModeDedicatedScaffold('oak_planks')).toBe(false);
    expect(isBuildModePathScaffold('dirt')).toBe(true);
    expect(isBuildModePathScaffold('cobblestone')).toBe(false);
    expect(isBuildModePathScaffold('scaffolding')).toBe(false);

    // High-layer blueprint scaffold lease: canDig=false, cobblestone & planks stripped, dirt kept.
    const releaseHigh = enterBlueprintBuildScaffold(bot, { siteKey: 'castle-v2', intended: new Set(['1,65,0']) });
    try {
      expect(m.canDig).toBe(false);
      expect(m.allow1by1towers).toBe(true);
      expect(m.scafoldingBlocks).toContain(dirtId);
      expect(m.scafoldingBlocks).not.toContain(cobbleId);
      expect(m.scafoldingBlocks).not.toContain(planksId);
    } finally {
      releaseHigh();
    }
    expect(m.canDig).toBe(true);
    expect(m.allow1by1towers).toBe(false);
    expect(m.scafoldingBlocks).toEqual([cobbleId, dirtId, planksId]);

    // Low-layer build guard (allowScaffold: false): walk-only (canDig=false, scafoldingBlocks=[]).
    const releaseLow = enterBuildModePathGuard(bot, { allowScaffold: false });
    try {
      expect(m.canDig).toBe(false);
      expect(m.scafoldingBlocks).toEqual([]);
      expect(m.allow1by1towers).toBe(false);
    } finally {
      releaseLow();
    }
    expect(m.canDig).toBe(true);
    expect(m.scafoldingBlocks).toEqual([cobbleId, dirtId, planksId]);

    // If user policy had cobblestone-only scaffold (non-empty), build mode strips cobblestone
    // and falls back to dedicated dirt scaffolds instead of silently disabling build scaffolding.
    m.scafoldingBlocks = [cobbleId];
    const releaseCobbleOnly = enterBlueprintBuildScaffold(bot, { siteKey: 'castle-v2' });
    try {
      expect(m.canDig).toBe(false);
      expect(m.scafoldingBlocks).toContain(dirtId);
      expect(m.scafoldingBlocks).not.toContain(cobbleId);
      expect(m.allow1by1towers).toBe(true);
    } finally {
      releaseCobbleOnly();
    }
    expect(m.scafoldingBlocks).toEqual([cobbleId]);

    // If user policy explicitly disabled scaffolding (scaffold: []), build mode honors disabled scaffolding.
    m.scafoldingBlocks = [];
    const releaseDisabled = enterBlueprintBuildScaffold(bot, { siteKey: 'castle-v2' });
    try {
      expect(m.canDig).toBe(false);
      expect(m.scafoldingBlocks).toEqual([]);
      expect(m.allow1by1towers).toBe(false);
    } finally {
      releaseDisabled();
    }
  });

  it('protects both blueprint interiors and y=minY-1 foundations in pathfinder safeToBreak and temporary-scaffold cleanup', async () => {
    installPathfinderPerf();
    const cells = new Map<string, string>([
      ['0,63,0', 'dirt'],        // foundation right below blueprint at (0,64,0)
      ['0,64,0', 'cobblestone'], // blueprint wall cell
      ['10,63,0', 'dirt'],       // outside blueprint
    ]);
    const dug: string[] = [];
    const bot = Object.assign(new EventEmitter(), {
      registry,
      version: '1.21.1',
      entity: { id: 1, position: new Vec3(0.5, 64, 2.5), eyeHeight: 1.62, onGround: true },
      game: { dimension: 'overworld', minY: -64, height: 384 },
      entities: {},
      inventory: { items: () => [], slots: Array(46).fill(null) },
      blockAt: (p: Vec3) => {
        const fp = p.floored();
        const key = `${fp.x},${fp.y},${fp.z}`;
        return makeMockBlock(cells.get(key) ?? (fp.y < 63 ? 'stone' : 'air'), fp);
      },
      canDigBlock: () => true,
      dig: vi.fn(async (b: { position: Vec3 }) => {
        dug.push(`${b.position.x},${b.position.y},${b.position.z}`);
        cells.set(`${b.position.x},${b.position.y},${b.position.z}`, 'air');
      }),
      world: {},
      pathfinder: {} as { movements?: unknown },
    }) as unknown as Bot;

    const m = new Movements(bot);
    m.canDig = true;
    bot.pathfinder.movements = m;
    const zone = { key: 'keep-v1', min: [0, 64, 0] as const, max: [4, 70, 4] as const, materials: ['cobblestone'] };
    setSiteZones(m, () => [zone]);
    (m as unknown as { __siteZones: readonly typeof zone[] | null }).__siteZones = [zone];

    // Inside blueprint AND y=minY-1 foundation are both non-breakable by pathfinder!
    expect(m.safeToBreak(bot.blockAt(new Vec3(0, 64, 0))!)).toBe(false);
    expect(m.safeToBreak(bot.blockAt(new Vec3(0, 63, 0))!)).toBe(false);
    // Outside blueprint remains breakable by ordinary pathfinder.
    expect(m.safeToBreak(bot.blockAt(new Vec3(10, 63, 0))!)).toBe(true);

    // Even if a temporary scaffold record existed at foundation (0,63,0), reclaim MUST keep it intact.
    const accepted = acceptBlueprint({
      site_mode: 'new', axis_order: 'YZX', size_xyz: [1, 1, 1],
      palette: ['minecraft:cobblestone'],
      layers: [[[0]]],
    });
    const book = new BlueprintBook(null);
    book.save({ key: 'keep-v1', name: '主堡' }, { blueprint: accepted.blueprint!, plan: accepted.plan!, metrics: accepted.metrics! });
    book.bind('keep-v1', [0, 64, 0]);

    cells.set('0,63,0', 'air');
    const proof = prepareTemporaryScaffoldPlacement(bot, bot.blockAt(new Vec3(0, 63, 0)));
    armTemporaryScaffoldPlacement(bot, { x: 0, y: 63, z: 0 }, 'dirt');
    cells.set('0,63,0', 'dirt');
    recordTemporaryScaffold(bot, proof, bot.blockAt(new Vec3(0, 63, 0))!);

    const ctx = {
      aborted: () => false,
      blueprints: () => ({
        get: (k: string) => {
          const d = book.get(k);
          const b = book.binding(k);
          return d ? { key: d.key, versionId: d.versionId, name: d.name, blueprint: d.blueprint, plan: d.plan, anchor: b?.anchor ?? null, cursor: b?.cursor ?? 0 } : null;
        },
        keys: () => book.keys(),
        activeKey: () => 'keep-v1',
        bind: () => {},
        survey: () => {},
        progress: () => {},
        stored: () => ({}),
      }),
    } as unknown as SkillContext;

    const note = await reclaimPendingTemporaryScaffold(bot, ctx);
    expect(dug).not.toContain('0,63,0');
    expect(note).toContain('位于已绑定蓝图结构格内');
  });

  it('locks walkOnlyPath during gradeSiteArea (level) and protects bound blueprints from cross-clear and ordinary excavate', async () => {
    const cells = new Map<string, string>([
      ['0,64,0', 'cobblestone'], // bound blueprint cell
      ['0,63,0', 'dirt'],        // bound blueprint foundation
      ['0,63,1', 'air'],         // expose south face of (0,63,0) so visibility passes and preserveStructure is tested
      ['2,63,0', 'air'],         // pit to fill during level
    ]);
    const dirtItem = { name: 'dirt', count: 16, type: registry.itemsByName.dirt.id, slot: 36 };
    const slots: Array<unknown> = Array(46).fill(null);
    slots[36] = dirtItem;
    const movements = { canDig: true, scafoldingBlocks: [registry.itemsByName.cobblestone.id, registry.itemsByName.dirt.id] };
    const observedDuringPlace: Array<{ canDig: boolean; scaffold: number[] }> = [];

    const bot = Object.assign(new EventEmitter(), {
      registry,
      version: '1.21.1',
      entity: { id: 1, position: new Vec3(1.5, 64, 1.5), eyeHeight: 1.62, width: 0.6, height: 1.8, onGround: true, velocity: new Vec3(0, 0, 0) },
      game: { dimension: 'overworld', gameMode: 'survival' },
      entities: {},
      quickBarSlot: 0,
      heldItem: dirtItem,
      inventory: { hotbarStart: 36, items: () => [dirtItem], slots },
      setQuickBarSlot: vi.fn(),
      setControlState: vi.fn(),
      equip: vi.fn(async () => {}),
      canDigBlock: () => true,
      dig: vi.fn(async () => {}),
      placeBlock: vi.fn(async (ref: { position: Vec3 }, face: Vec3) => {
        observedDuringPlace.push({ canDig: movements.canDig, scaffold: [...movements.scafoldingBlocks] });
        const dest = ref.position.plus(face).floored();
        cells.set(`${dest.x},${dest.y},${dest.z}`, 'dirt');
      }),
      blockAt: (p: Vec3) => {
        const fp = p.floored();
        const key = `${fp.x},${fp.y},${fp.z}`;
        if (cells.has(key)) return makeMockBlock(cells.get(key)!, fp);
        return makeMockBlock(fp.y <= 63 ? 'stone' : 'air', fp);
      },
      pathfinder: { movements, goto: vi.fn(async () => {}), setGoal: vi.fn() },
    }) as unknown as Bot;

    const accepted = acceptBlueprint({
      site_mode: 'new', axis_order: 'YZX', size_xyz: [1, 1, 1],
      palette: ['minecraft:cobblestone'],
      layers: [[[0]]],
    });
    const book = new BlueprintBook(null);
    book.save({ key: 'existing-keep', name: '已有主堡' }, { blueprint: accepted.blueprint!, plan: accepted.plan!, metrics: accepted.metrics! });
    book.bind('existing-keep', [0, 64, 0]);
    const ctx = {
      aborted: () => false,
      blueprints: () => ({
        get: (k: string) => {
          const d = book.get(k);
          const b = book.binding(k);
          return d ? { key: d.key, versionId: d.versionId, name: d.name, blueprint: d.blueprint, plan: d.plan, anchor: b?.anchor ?? null, cursor: b?.cursor ?? 0 } : null;
        },
        keys: () => book.keys(),
        activeKey: () => 'existing-keep',
        bind: () => {},
        survey: () => {},
        progress: () => {},
        stored: () => ({}),
      }),
    } as unknown as SkillContext;

    // 1. gradeSiteArea locks walkOnlyPath throughout pit filling and restores movements afterwards.
    const res = await gradeSiteArea(bot, {
      minX: 1, maxX: 2, minZ: 0, maxZ: 0, groundY: 63, clearHeight: 2, fillDepth: 2,
    }, ctx);
    expect(res.filled).toBe(1);
    expect(observedDuringPlace).toEqual([{ canDig: false, scaffold: [] }]);
    expect(movements.canDig).toBe(true);
    expect(movements.scafoldingBlocks).toEqual([registry.itemsByName.cobblestone.id, registry.itemsByName.dirt.id]);

    // 2. Another blueprint's clearBlueprintConflicts MUST NOT demolish existing-keep's solid block!
    await expect(clearBlueprintConflicts(bot, [{
      kind: 'wrong-block',
      pos: [0, 64, 0],
      local: [0, 0, 0],
      actual: 'minecraft:cobblestone',
      expect: 'minecraft:air',
    }], ctx, [], { siteKey: 'new-tower', confirmed: true })).rejects.toThrow(/已有蓝图「existing-keep」/);

    // 3. Ordinary excavate (without built:"remove") MUST NOT dig bound blueprint foundation (0,63,0)!
    await expect(skillExcavate(bot, {
      skill: 'excavate',
      shape: 'box',
      fill: 'solid',
      anchors: [[0, 63, 0], [0, 63, 0]],
    }, ctx)).rejects.toThrow(/没拆|保留/);
    expect(bot.dig).not.toHaveBeenCalled();

    // 4. Oversized design.size (e.g. 20x20x20=8000) is rejected upfront with modular split guidance, while 12x10x12=1440 passes.
    const oversized = parseBlueprintArgs({
      design: { key: 'huge-castle', brief: '大城堡', size: [20, 20, 20] },
    }, true);
    expect('error' in oversized && oversized.error).toMatch(/2800/);
    const modular = parseBlueprintArgs({
      design: { key: 'keep-mod', brief: '主堡模块', size: [12, 10, 12] },
    }, true);
    expect('kind' in modular && modular.kind).toBe('design');
  });

  it('keeps cobblestone out of scaffolds across bridge.retune(), near active cobblestone sites, and in Upkeep scaffoldNames', () => {
    installPathfinderPerf();
    const dirtId = registry.itemsByName['dirt'].id as number;
    const cobbleId = registry.itemsByName['cobblestone'].id as number;
    const bag: Array<{ type: number; count: number; name: string; nbt: null; metadata: number }> = [
      { type: cobbleId, count: 64, name: 'cobblestone', nbt: null, metadata: 0 },
    ];
    const bot = Object.assign(new EventEmitter(), {
      registry,
      version: '1.21.1',
      entity: { id: 1, position: new Vec3(2.5, 64, 2.5), onGround: true },
      game: { dimension: 'overworld', minY: -64, height: 384 },
      entities: {},
      inventory: { items: () => bag, slots: Array(46).fill(null) },
      blockAt: (p: Vec3) => makeMockBlock(p.y < 64 ? 'stone' : 'air', p),
      world: {},
      pathfinder: {} as { movements?: unknown },
    }) as unknown as Bot;

    const m = new Movements(bot) as unknown as {
      canDig: boolean;
      allow1by1towers: boolean;
      scafoldingBlocks: number[];
      getScaffoldingItem(): { name: string } | null;
    };
    m.canDig = true;
    m.allow1by1towers = false;
    m.scafoldingBlocks = [dirtId, cobbleId];
    bot.pathfinder.movements = m;

    const accepted = acceptBlueprint({
      site_mode: 'new', axis_order: 'YZX', size_xyz: [4, 2, 4],
      palette: ['minecraft:air', 'minecraft:cobblestone'],
      layers: [
        [[1, 1, 1, 1], [1, 0, 0, 1], [1, 0, 0, 1], [1, 1, 1, 1]],
        [[1, 1, 1, 1], [1, 0, 0, 1], [1, 0, 0, 1], [1, 1, 1, 1]],
      ],
    });
    expect(accepted.ok).toBe(true);
    const book = new BlueprintBook(null);
    book.save({ key: 'castle-keep-v3', name: '主堡' }, { blueprint: accepted.blueprint!, plan: accepted.plan!, metrics: accepted.metrics! });
    book.bind('castle-keep-v3', [0, 64, 0]);
    const policySettings = { ...defaultPolicy(), scaffold: ['dirt', 'cobblestone'] };
    const ctx = {
      aborted: () => false,
      escape: { active: false },
      policy: { get: () => policySettings, defaults: () => FALLBACK_DEFAULTS },
      blueprints: () => ({
        get: (k: string) => {
          const d = book.get(k);
          const b = book.binding(k);
          return d ? { key: d.key, versionId: d.versionId, name: d.name, blueprint: d.blueprint, plan: d.plan, anchor: b?.anchor ?? null, cursor: b?.cursor ?? 0 } : null;
        },
        keys: () => book.keys(),
        activeKey: () => 'castle-keep-v3',
        bind: () => {},
        survey: () => {},
        progress: () => {},
        stored: () => ({}),
      }),
    } as unknown as SkillContext;

    // 1. Inside enterBlueprintBuildScaffold, simulate bridge.retune() overwriting movements mid-build!
    const releaseBuild = enterBlueprintBuildScaffold(bot, { siteKey: 'castle-keep-v3' });
    try {
      expect(isBuildModePathGuardActive(bot)).toBe(true);
      // Simulate bridge.applyTuning() clobbering movements when cobblestone inventory changes:
      m.canDig = true;
      m.scafoldingBlocks = [dirtId, cobbleId];
      reapplyBuildModePathGuard(bot);
      reapplyWalkOnlyPath(bot);
      expect(m.canDig).toBe(false);
      expect(m.scafoldingBlocks).toContain(dirtId);
      expect(m.scafoldingBlocks).not.toContain(cobbleId);
      // Bag only has cobblestone -> getScaffoldingItem() MUST return null, never cobblestone!
      expect(m.getScaffoldingItem()).toBeNull();
      // Upkeep scaffoldNames MUST also exclude cobblestone during build mode guard.
      expect(scaffoldNames(ctx, bot)).not.toContain('cobblestone');
      expect(scaffoldNames(ctx, bot)).toContain('dirt');

      // Nested walkOnlyPath inside build mode survives simulated retune() and restores dirt-only on exit!
      const releaseWalk = walkOnlyPath(bot);
      try {
        m.canDig = true;
        m.scafoldingBlocks = [dirtId, cobbleId];
        reapplyBuildModePathGuard(bot);
        reapplyWalkOnlyPath(bot);
        expect(m.canDig).toBe(false);
        expect(m.scafoldingBlocks).toEqual([]);
      } finally {
        releaseWalk();
      }
      expect(m.canDig).toBe(false);
      expect(m.scafoldingBlocks).toContain(dirtId);
      expect(m.scafoldingBlocks).not.toContain(cobbleId);

      // Adding dirt lets build mode scaffold with dirt cleanly.
      bag.push({ type: dirtId, count: 16, name: 'dirt', nbt: null, metadata: 0 });
      expect(m.getScaffoldingItem()?.name).toBe('dirt');
    } finally {
      releaseBuild();
    }
    expect(isBuildModePathGuardActive(bot)).toBe(false);
    expect(m.canDig).toBe(true);
    expect(m.scafoldingBlocks).toEqual([dirtId, cobbleId]);

    // 2. Outside build mode guard, when standing within 6 blocks of active cobblestone castle,
    //    both getScaffoldingItem() and scaffoldNames() refuse cobblestone even when dirt runs out!
    setSiteZones(m as never, () => [{
      key: 'castle-keep-v3', min: [0, 64, 0], max: [3, 69, 3], materials: ['cobblestone'],
    }]);
    bag.splice(1, 1); // only cobblestone left
    expect(m.getScaffoldingItem()).toBeNull();
    expect(scaffoldNames(ctx, bot)).not.toContain('cobblestone');
    // Carrying dirt still works near the castle!
    bag.push({ type: dirtId, count: 8, name: 'dirt', nbt: null, metadata: 0 });
    expect(m.getScaffoldingItem()?.name).toBe('dirt');
    expect(scaffoldNames(ctx, bot)).toEqual(['dirt']);
  });
});
