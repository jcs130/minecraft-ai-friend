import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { acceptBlueprint } from '../core/blueprint-plan.ts';
import { compileBlueprintOps } from '../core/blueprint-dsl.ts';
import { parseSteps, parseScoutSteps } from '../core/skills.ts';
import { describeSkill } from '../core/receipt.ts';
import {
  auditBuiltStructureSite,
  formatSiteFinishAudit,
  skillBuildBlueprint,
  skillLevelSite,
} from '../core/skills-build.ts';
import { isBlueprintYardApronGround, skillCollect } from '../core/skills-gather.ts';
import type { BlueprintSite, SkillContext } from '../core/skill-context.ts';

const require = createRequire(import.meta.url);
const mf = createRequire(require.resolve('mineflayer'));
const registry121 = require('minecraft-data')('1.21.1');
const Item121 = mf('prismarine-item')(registry121);

afterEach(() => {
  vi.useRealTimers();
});

function makeItem(name: string, count = 1, slot = 36) {
  const def = registry121.itemsByName[name];
  if (!def) throw new Error(`Unknown item ${name}`);
  const item = new Item121(def.id, count);
  item.slot = slot;
  return item;
}

function createSimWorld(pos: [number, number, number] = [10.5, 64, 11.5]) {
  const overrides = new Map<string, string>();
  const key = (x: number, y: number, z: number) => `${x},${y},${z}`;
  const get = (x: number, y: number, z: number): string => overrides.get(key(x, y, z)) ?? (y < 64 ? 'stone' : 'air');
  const set = (x: number, y: number, z: number, name: string) => { overrides.set(key(x, y, z), name); };

  const makeBlock = (x: number, y: number, z: number) => {
    const name = get(x, y, z);
    const def = registry121.blocksByName[name];
    if (!def) throw new Error(`Unknown block ${name}`);
    const solid = name !== 'air' && name !== 'water' && name !== 'short_grass';
    return {
      name,
      type: def.id,
      stateId: def.defaultState,
      position: new Vec3(x, y, z),
      boundingBox: solid ? 'block' : 'empty',
      shapes: solid ? [[0, 0, 0, 1, 1, 1]] : [],
      diggable: name !== 'air' && name !== 'bedrock',
      hardness: def.hardness ?? 1,
      material: def.material,
      harvestTools: def.harvestTools,
      getProperties: () => ({}),
    };
  };

  const slots: Array<ReturnType<typeof makeItem> | null> = Array(46).fill(null);
  let nextSlot = 36;
  const give = (name: string, count: number) => {
    const existing = slots.find((s) => s?.name === name);
    if (existing) {
      existing.count += count;
      return;
    }
    const slot = nextSlot++;
    slots[slot] = makeItem(name, count, slot);
    if (!bot.heldItem) bot.heldItem = slots[slot];
  };

  const bot = Object.assign(new EventEmitter(), {
    registry: registry121,
    version: '1.21.1',
    entity: {
      id: 1,
      position: new Vec3(pos[0], pos[1], pos[2]),
      velocity: new Vec3(0, 0, 0),
      onGround: true,
      yaw: 0,
      pitch: 0,
      eyeHeight: 1.62,
      height: 1.8,
    },
    game: { dimension: 'overworld', gameMode: 'survival' },
    entities: {},
    players: {},
    health: 20,
    food: 20,
    quickBarSlot: 0,
    heldItem: null as ReturnType<typeof makeItem> | null,
    currentWindow: null,
    world: {
      raycast: () => null,
      getBlock: (p: Vec3) => makeBlock(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)),
    },
    inventory: {
      hotbarStart: 36,
      inventoryStart: 9,
      inventoryEnd: 45,
      slots,
      selectedItem: null,
      items: () => slots.slice(9, 45).filter((s): s is ReturnType<typeof makeItem> => Boolean(s && s.count > 0)),
    },
    blockAt: (p: Vec3) => makeBlock(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)),
    canSeeBlock: () => true,
    canDigBlock: (b: { position: Vec3; name: string }) =>
      b.name !== 'air' && b.name !== 'bedrock'
      && bot.entity.position.distanceTo(b.position.offset(0.5, 0.5, 0.5)) <= 5.5,
    digTime: () => 50,
    findBlocks: ({ matching, maxDistance = 48 }: { matching: number[]; maxDistance?: number }) => {
      const idSet = new Set(matching);
      const out: Vec3[] = [];
      for (const [k, name] of overrides.entries()) {
        const def = registry121.blocksByName[name];
        if (!def || !idSet.has(def.id)) continue;
        const [x, y, z] = k.split(',').map(Number);
        const v = new Vec3(x, y, z);
        if (bot.entity.position.distanceTo(v) <= maxDistance) out.push(v);
      }
      out.sort((a, b) => bot.entity.position.distanceTo(a) - bot.entity.position.distanceTo(b));
      return out;
    },
    setControlState() {},
    clearControlStates() {},
    controlState: {},
    lookAt: async () => {},
    look: async () => {},
    stopDigging() {},
    equip: async (item: { name: string }) => {
      bot.heldItem = slots.find((s) => s?.name === item.name && s.count > 0) ?? null;
    },
    setQuickBarSlot: (idx: number) => {
      bot.quickBarSlot = idx;
      bot.heldItem = slots[36 + idx];
    },
    dig: vi.fn(async (block: { position: Vec3; name: string }) => {
      const { x, y, z } = block.position;
      const oldName = get(x, y, z);
      set(x, y, z, 'air');
      if (oldName === 'dirt' || oldName === 'grass_block') give('dirt', 1);
      else if (oldName === 'stone' || oldName === 'cobblestone') give('cobblestone', 1);
    }),
    placeBlock: vi.fn(async (refBlock: { position: Vec3 }, faceVec: Vec3) => {
      const target = refBlock.position.plus(faceVec);
      const held = bot.heldItem;
      if (!held || held.count <= 0) throw new Error('empty hand');
      set(Math.floor(target.x), Math.floor(target.y), Math.floor(target.z), held.name);
      held.count--;
      if (held.count <= 0) {
        const idx = slots.indexOf(held);
        if (idx >= 0) slots[idx] = null;
        bot.heldItem = null;
      }
    }),
    pathfinder: { setGoal() {}, isMoving: () => false, goto: async () => {} },
  }) as unknown as Bot;

  const makeCtx = (sites?: Map<string, BlueprintSite>): SkillContext => {
    const intended = new Set<string>();
    const desk = sites
      ? {
          get: (k: string) => sites.get(k) ?? null,
          keys: () => [...sites.keys()],
          activeKey: () => [...sites.keys()][0] ?? null,
          bind: (k: string, anchor: [number, number, number]) => {
            const s = sites.get(k);
            if (s) {
              s.anchor = [...anchor];
              s.startedAt = Date.now();
            }
          },
          progress: (k: string, cursor: number) => {
            const s = sites.get(k);
            if (s) s.cursor = cursor;
          },
          stored: () => ({}),
        }
      : undefined;
    return {
      aborted: () => false,
      signal: new AbortController().signal,
      intended,
      escape: { active: false },
      blueprints: desk ? () => desk as never : undefined,
    } as unknown as SkillContext;
  };

  return { bot, get, set, give, makeCtx };
}

function buildCompiledBlueprint(size: [number, number, number], ops: Parameters<typeof compileBlueprintOps>[0]['ops']) {
  const compiled = compileBlueprintOps({ site_mode: 'new', size_xyz: size, ops });
  if ('error' in compiled) throw new Error(compiled.error);
  const acc = acceptBlueprint(compiled.submission);
  if (!acc.ok || !acc.blueprint || !acc.plan) {
    throw new Error(`acceptBlueprint failed: ${JSON.stringify(acc.failures)}`);
  }
  return { blueprint: acc.blueprint, plan: acc.plan };
}

describe('closure-mainline-79 site grading, foundation underpinning & yard protection', () => {
  it('preserves terrain outside a sparse connector even after the project has finished', async () => {
    const sim = createSimWorld();
    const layers = [Array.from({length:8},(_,z)=>Array.from({length:8},(_,x)=>x===z?'minecraft:cobblestone':'minecraft:structure_void'))];
    const site = {key:'connector',anchor:[10,64,10],blueprint:{size_xyz:[8,1,8],layers},plan:{steps:[]}} as unknown as BlueprintSite;
    const ctx = sim.makeCtx(new Map([['connector',site]]));
    const call = {skill:'level',blueprint:'connector'} as const;
    expect(await skillLevelSite(sim.bot,{...call,dryRun:true},ctx)).toContain('保留原地形');
    await expect(skillLevelSite(sim.bot,call,ctx)).rejects.toThrow(/不能按最低层/);
    const audit = auditBuiltStructureSite(sim.bot,site,[10,64,10]);
    expect(audit.nonRectangular).toBe(true);
    expect(formatSiteFinishAudit(audit,'connector')).toContain('未做矩形地坪验收');
    expect(audit.perimeterPits).toEqual([]);
    expect(audit.perimeterClutter).toEqual([]);
  });

  it('parses level in blueprint and anchors modes, enforces caps, and supports mc_scout dryRun', () => {
    const bp = parseSteps([{ skill: 'level', blueprint: 'chips-house-simple', margin: 3 }]);
    expect('error' in bp).toBe(false);
    if (!('error' in bp)) {
      expect(bp.steps[0]).toMatchObject({ skill: 'level', blueprint: 'chips-house-simple', margin: 3 });
      expect(describeSkill(bp.steps[0]!)).toContain('整平蓝图「chips-house-simple」');
    }

    const box = parseSteps([{
      skill: 'level',
      anchors: [[-685, 66, 427], [-673, 66, 439]],
      material: 'dirt',
      clearHeight: 2,
      fillDepth: 4,
    }]);
    expect('error' in box).toBe(false);
    if (!('error' in box)) {
      expect(box.steps[0]).toMatchObject({ skill: 'level', material: 'dirt', clearHeight: 2, fillDepth: 4 });
    }

    const scout = parseScoutSteps([{ skill: 'level', blueprint: 'chips-house-simple' }]);
    expect('error' in scout).toBe(false);
    if (!('error' in scout)) {
      expect((scout.steps[0] as { dryRun?: boolean }).dryRun).toBe(true);
    }

    const both = parseSteps([{ skill: 'level', blueprint: 'a', anchors: [[0, 63, 0], [2, 63, 2]] }]);
    expect('error' in both).toBe(true);

    const diffY = parseSteps([{ skill: 'level', anchors: [[0, 63, 0], [4, 65, 4]] }]);
    expect('error' in diffY).toBe(true);

    const tooBig = parseSteps([{ skill: 'level', anchors: [[0, 63, 0], [20, 63, 20]] }]);
    expect('error' in tooBig).toBe(true);
  });

  it('audits 1-block shallow pits, >=2-block deep pits, foundation overhangs, and suggests level skill', () => {
    const sim = createSimWorld([10.5, 64, 10.5]);
    for (let x = 10; x <= 12; x++) for (let z = 10; z <= 12; z++) sim.set(x, 64, z, 'cobblestone');
    // 1-block shallow pit at (13, 63, 10) — (13, 62, 10) stays solid stone!
    sim.set(13, 63, 10, 'air');
    // 2-block deep pit at (14, 63..62, 11)
    sim.set(14, 63, 11, 'air');
    sim.set(14, 62, 11, 'air');
    // Foundation overhang under (10, 64, 10)
    sim.set(10, 63, 10, 'air');

    const { blueprint, plan } = buildCompiledBlueprint([3, 3, 3], [
      { op: 'fill', from: [0, 0, 0], to: [2, 0, 2], block: 'cobblestone' },
    ]);
    const site = { key: 'cottage-a', anchor: [10, 64, 10], blueprint, plan } as unknown as BlueprintSite;

    const audit = auditBuiltStructureSite(sim.bot, site, [10, 64, 10]);
    expect(audit.foundationUnsupported).toEqual([{ x: 10, y: 63, z: 10 }]);
    expect(audit.shallowPits).toEqual([{ x: 13, y: 63, z: 10 }]);
    expect(audit.deepPits).toEqual([{ x: 14, y: 63, z: 11 }]);
    expect(audit.perimeterPits.length).toBe(2);

    const text = formatSiteFinishAudit(audit, 'cottage-a');
    expect(text).toContain('含深坑 1、1 格浅坑 1');
    expect(text).toContain('{"skill":"level","blueprint":"cottage-a","margin":2}');
  });

  it('skillLevelSite dry-runs and grades bumps, 1-block shallow pits, and 2-block deep pits while preserving chests and blueprint walls', async () => {
    const sim = createSimWorld([13.5, 64, 10.5]);
    sim.give('dirt', 16);

    const { blueprint, plan } = buildCompiledBlueprint([2, 2, 2], [
      { op: 'fill', from: [0, 0, 0], to: [1, 0, 1], block: 'oak_planks' },
      { op: 'set', at: [0, 1, 0], block: 'oak_planks' },
      { op: 'set', at: [1, 1, 1], block: 'oak_planks' },
    ]);
    for (const [x, y, z] of [[10, 64, 10], [11, 64, 10], [10, 64, 11], [11, 64, 11], [10, 65, 10], [11, 65, 11]]) {
      sim.set(x, y, z, 'oak_planks');
    }

    // Yard hazards:
    sim.set(12, 64, 10, 'dirt');      // bump
    sim.set(12, 63, 12, 'air');       // 1-block shallow pit
    sim.set(13, 63, 11, 'air');       // 2-block deep pit
    sim.set(13, 62, 11, 'air');
    sim.set(12, 64, 11, 'chest');     // protected chest — must stay untouched

    const site: BlueprintSite = {
      key: 'mini-hut',
      anchor: [10, 64, 10],
      startedAt: Date.now(),
      cursor: plan.steps.length,
      blueprint,
      plan,
    } as unknown as BlueprintSite;
    const ctx = sim.makeCtx(new Map([['mini-hut', site]]));

    const preview = await skillLevelSite(sim.bot, { skill: 'level', blueprint: 'mini-hut', margin: 2, dryRun: true }, ctx);
    expect(preview).toContain('试算整平');
    expect(preview).toContain('1 格浅坑 1 处');
    expect(preview).toContain('深坑 1 处');
    expect(preview).toContain('需削平凸起/杂块 1 格');

    const res = await skillLevelSite(sim.bot, { skill: 'level', blueprint: 'mini-hut', margin: 2 }, ctx);
    expect(res).toContain('削平凸起/杂块 1 格');
    expect(res).toContain('填平坑洼/地基 3 格');
    expect(sim.get(12, 64, 10)).toBe('air');
    expect(sim.get(12, 63, 12)).toBe('dirt');
    expect(sim.get(13, 62, 11)).toBe('dirt');
    expect(sim.get(13, 63, 11)).toBe('dirt');
    expect(sim.get(12, 64, 11)).toBe('chest');
    expect(sim.get(10, 64, 10)).toBe('oak_planks');
    expect(sim.get(10, 65, 10)).toBe('oak_planks');
  });

  it('skillBuildBlueprint auto-underpins foundation holes before building and auto-grades perimeter pits on completion', async () => {
    const sim = createSimWorld([10.5, 64, 11.5]);
    sim.give('oak_planks', 8);
    sim.give('dirt', 12);

    const { blueprint, plan } = buildCompiledBlueprint([2, 1, 1], [
      { op: 'fill', from: [0, 0, 0], to: [1, 0, 0], block: 'oak_planks' },
    ]);
    // Foundation gap beneath (10, 64, 10), shallow pit at (12, 63, 10), loose dirt bump at (9, 64, 10)
    sim.set(10, 63, 10, 'air');
    sim.set(12, 63, 10, 'air');
    sim.set(9, 64, 10, 'dirt');

    const site: BlueprintSite = {
      key: 'step-pad',
      anchor: null,
      startedAt: null,
      cursor: 0,
      blueprint,
      plan,
    } as unknown as BlueprintSite;
    const ctx = sim.makeCtx(new Map([['step-pad', site]]));

    const receipt = await skillBuildBlueprint(
      sim.bot,
      { skill: 'build', blueprint: 'step-pad', at: [10, 64, 10] },
      ctx,
    );
    expect(receipt).toContain('开工前已自动补实 1 格地基悬空');
    expect(receipt).toContain('完工后已自动整平场地');
    expect(receipt).toContain('基本平整');
    expect(sim.get(10, 63, 10)).toBe('dirt');
    expect(sim.get(12, 63, 10)).toBe('dirt');
    expect(sim.get(9, 64, 10)).toBe('air');
    expect(sim.get(10, 64, 10)).toBe('oak_planks');
    expect(sim.get(11, 64, 10)).toBe('oak_planks');
  });

  it('skillBuildBlueprint surfaces a prominent leading warning on line 1 if yard pits remain without fill stock', async () => {
    const sim = createSimWorld([10.5, 64, 11.5]);
    sim.set(10, 64, 10, 'oak_planks');
    sim.set(11, 64, 10, 'oak_planks');
    sim.set(12, 63, 10, 'air');
    sim.set(12, 63, 11, 'air');
    sim.set(12, 63, 9, 'air');

    const { blueprint, plan } = buildCompiledBlueprint([2, 1, 1], [
      { op: 'fill', from: [0, 0, 0], to: [1, 0, 0], block: 'oak_planks' },
    ]);
    const site: BlueprintSite = {
      key: 'pitted-hut',
      anchor: [10, 64, 10],
      startedAt: Date.now(),
      cursor: plan.steps.length,
      blueprint,
      plan,
    } as unknown as BlueprintSite;
    const ctx = sim.makeCtx(new Map([['pitted-hut', site]]));

    const receipt = await skillBuildBlueprint(
      sim.bot,
      { skill: 'build', blueprint: 'pitted-hut' },
      ctx,
    );
    const firstLine = receipt.split('\n')[0]!;
    expect(firstLine).toContain('⚠场地仍有外圈坑洼3格未整平');
    expect(firstLine).toContain('level blueprint:"pitted-hut"');
  });

  it('skillCollect avoids digging dirt/stone inside a bound blueprint 4-block yard apron when outside candidates exist', async () => {
    const sim = createSimWorld([16.5, 64, 10.5]);
    const { blueprint, plan } = buildCompiledBlueprint([3, 1, 3], [
      { op: 'fill', from: [0, 0, 0], to: [2, 0, 2], block: 'oak_planks' },
    ]);
    const site: BlueprintSite = {
      key: 'home-yard',
      anchor: [10, 64, 10],
      startedAt: Date.now(),
      cursor: 0,
      blueprint,
      plan,
    } as unknown as BlueprintSite;
    const ctx = sim.makeCtx(new Map([['home-yard', site]]));

    // dirt #1 at (15, 64, 10) is INSIDE 4-block apron (x <= 16), right next to bot!
    // dirt #2 at (18, 64, 10) is OUTSIDE 4-block apron (x > 16), also within reach!
    sim.set(15, 64, 10, 'dirt');
    sim.set(18, 64, 10, 'dirt');

    expect(isBlueprintYardApronGround(sim.bot, new Vec3(15, 64, 10), ctx)).toBe(true);
    expect(isBlueprintYardApronGround(sim.bot, new Vec3(18, 64, 10), ctx)).toBe(false);

    await skillCollect(sim.bot, 'dirt', 1, ctx);
    expect(sim.get(18, 64, 10)).toBe('air');
    expect(sim.get(15, 64, 10)).toBe('dirt');
  });

  it('level anchors mode protects completed bound blueprints, cobblestone platforms, and ctx.works while breaking out of unreachable shave loops', async () => {
    const sim = createSimWorld([10.5, 64, 10.5]);
    sim.give('dirt', 8);

    // Completed blueprint at (8, 64, 8) size 2x2x2 (built of cobblestone + dirt interior accent)
    const { blueprint, plan } = buildCompiledBlueprint([2, 2, 2], [
      { op: 'fill', from: [0, 0, 0], to: [1, 0, 1], block: 'cobblestone' },
      { op: 'set', at: [0, 1, 0], block: 'cobblestone' },
    ]);
    sim.set(8, 64, 8, 'cobblestone');
    sim.set(9, 64, 8, 'cobblestone');
    sim.set(8, 64, 9, 'cobblestone');
    sim.set(9, 64, 9, 'cobblestone');
    sim.set(8, 65, 8, 'cobblestone');
    // Unregistered cobblestone platform outside blueprint (must NOT be auto-shaved!)
    sim.set(11, 64, 10, 'cobblestone');
    // ctx.works-recorded dirt planter at (11, 64, 11) (must NOT be auto-shaved!)
    sim.set(11, 64, 11, 'dirt');
    // Ordinary loose dirt bump at (12, 64, 10) (SHOULD be shaved!)
    sim.set(12, 64, 10, 'dirt');
    // Shallow pit at (10, 63, 11) in clear line of sight (SHOULD be filled!)
    sim.set(10, 63, 11, 'air');
    // 15 far unreachable dirt mounds at x=20..24 (beyond 5.5 reach — fail-streak cap must break at 6 instead of looping all 15!)
    for (let x = 20; x <= 24; x++) {
      for (let z = 10; z <= 12; z++) sim.set(x, 64, z, 'dirt');
    }

    const completedSite: BlueprintSite = {
      key: 'castle-v1',
      anchor: [8, 64, 8],
      startedAt: Date.now() - 60_000,
      cursor: plan.steps.length,
      blueprint,
      plan,
    } as unknown as BlueprintSite;
    const baseCtx = sim.makeCtx(new Map([['castle-v1', completedSite]]));
    const ctx: SkillContext = {
      ...baseCtx,
      works: {
        has: (_dim: string, x: number, y: number, z: number) => x === 11 && y === 64 && z === 11,
      } as never,
    };

    const res = await skillLevelSite(
      sim.bot,
      { skill: 'level', anchors: [[8, 63, 8], [24, 63, 12]] },
      ctx,
    );
    expect(res).toContain('削平凸起/杂块 1 格');
    expect(res).toContain('填平坑洼/地基 1 格');
    // Loose dirt bump shaved & pit filled
    expect(sim.get(12, 64, 10)).toBe('air');
    expect(sim.get(10, 63, 11)).toBe('dirt');
    // Completed castle, cobblestone platform, and ctx.works dirt all untouched!
    expect(sim.get(8, 64, 8)).toBe('cobblestone');
    expect(sim.get(8, 65, 8)).toBe('cobblestone');
    expect(sim.get(11, 64, 10)).toBe('cobblestone');
    expect(sim.get(11, 64, 11)).toBe('dirt');
    // Only 1 dig call actually ran (far mounds stopped at fail-streak cap without digging)
    expect((sim.bot.dig as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
  });

  it('marks retrofit first-time survey as partial (never completed/ok) with prominent leading not-started warning', async () => {
    const sim = createSimWorld([10.5, 64, 11.5]);
    sim.set(10, 64, 10, 'jungle_log'); // site conflict

    const compiled = compileBlueprintOps({
      site_mode: 'retrofit',
      size_xyz: [2, 1, 1],
      ops: [{ op: 'fill', from: [0, 0, 0], to: [1, 0, 0], block: 'oak_planks' }],
    });
    expect('error' in compiled).toBe(false);
    if ('error' in compiled) return;
    const acc = acceptBlueprint(compiled.submission);
    expect(acc.ok).toBe(true);
    if (!acc.ok || !acc.blueprint || !acc.plan) return;

    let savedSurvey: unknown = null;
    const site: BlueprintSite = {
      key: 'build-a',
      anchor: null,
      startedAt: null,
      survey: null,
      cursor: 0,
      blueprint: acc.blueprint,
      plan: acc.plan,
    } as unknown as BlueprintSite;
    const baseCtx = sim.makeCtx(new Map([['build-a', site]]));
    const desk = baseCtx.blueprints!() as any;
    desk.survey = (_k: string, _a: [number, number, number], s: unknown) => { savedSurvey = s; };
    const partials: string[] = [];
    const ctx: SkillContext = {
      ...baseCtx,
      partial: (why: string) => { partials.push(why); },
    };

    const receipt = await skillBuildBlueprint(
      sim.bot,
      { skill: 'build', blueprint: 'build-a', at: [10, 64, 10] },
      ctx,
    );
    expect(savedSurvey).toBeTruthy();
    expect(partials.length).toBe(1);
    expect(partials[0]).toContain('⚠尚未开工');
    expect(partials[0]).toContain('绝对不是施工完成');
    expect(partials[0]).toContain('"confirm":true');
    expect(receipt.split('\n')[0]).toContain('⚠尚未开工');
    // 0 blocks placed!
    expect(sim.get(10, 64, 10)).toBe('jungle_log');
    expect(sim.get(11, 64, 10)).toBe('air');
  });
});

it('keeps the remaining grade target in a compact receipt and leaves the workbench intact',async()=>{
  const sim=createSimWorld([10.5,64,10.5]);
  sim.give('dirt',1);
  sim.set(10,63,10,'crafting_table');
  sim.set(10,63,11,'air');
  sim.set(12,63,12,'air');
  const ctx=sim.makeCtx(new Map());
  const call={skill:'level',anchors:[[10,63,10],[12,63,12]]} as const;
  const first=await skillLevelSite(sim.bot,call as never,ctx);
  const remaining=sim.get(10,63,11)==='air'?[10,63,11]:[12,63,12];
  expect(first).toContain('填平坑洼/地基 1 格');
  expect(first.slice(0,120).replaceAll(' ','')).toContain(remaining.join(','));
  expect(first).not.toContain('可再跑一次');
  await expect(skillLevelSite(sim.bot,call as never,ctx)).rejects.toThrow(/待填/);
  expect(sim.get(10,63,10)).toBe('crafting_table');
});
