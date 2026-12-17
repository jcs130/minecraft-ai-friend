import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { describe, expect, it, vi } from 'vitest';
import { isReplaceableClutter } from '../core/cell-facts.ts';
import { BlueprintBook } from '../core/blueprint-book.ts';
import { acceptBlueprint, type BlueprintConflict } from '../core/blueprint-plan.ts';
import { observedBlock } from '../core/perception-sight.ts';
import { InventoryClickSyncError } from '../core/inventory-click-sync.ts';
import { type SkillContext } from '../core/skill-context.ts';
import { clearBlueprintConflicts, skillBuildBlueprint, skillLevelSite } from '../core/skills-build.ts';
import { buriedBlueprintNote } from '../core/blueprint-ground.ts';
import { parseSteps } from '../core/skills.ts';
import { chooseTool, miningToolPlan } from '../core/tools.ts';
import { methodHarness } from './method-harness.ts';

function buildRig() {
  const r = methodHarness('1.21.1');
  r.bot.physicsEnabled = false;
  const dug: number[][] = [];
  const placed: Array<{ x: number; y: number; z: number; name: string }> = [];
  const bot = r.bot as unknown as Bot;
  Object.assign((r.world as unknown as { bridge: Record<string, unknown> }).bridge, { retune() {} });
  Object.assign(bot, {
    canDigBlock: (block: NonNullable<ReturnType<Bot['blockAt']>>) =>
      r.bot.entity.position.distanceTo(block.position.offset(0.5, 0.5, 0.5)) <= 4.5,
    digTime: () => 20,
    dig: vi.fn(async (block: NonNullable<ReturnType<Bot['blockAt']>>) => {
      const { x, y, z } = block.position;
      dug.push([x, y, z]);
      r.set(x, y, z, 'air');
    }),
    equip: vi.fn(async (item: { name: string }) => {
      (bot as { heldItem: unknown }).heldItem = item;
    }),
    placeBlock: vi.fn(async (ref: { position: Vec3 }, face: Vec3) => {
      const target = ref.position.plus(face);
      const item = (bot as { heldItem?: { name: string; count: number } }).heldItem;
      const name = item?.name ?? 'oak_planks';
      r.set(target.x, target.y, target.z, name);
      placed.push({ x: target.x, y: target.y, z: target.z, name });
    }),
  });
  return { ...r, bot, dug, placed };
}

function deskOf(r: ReturnType<typeof methodHarness>) {
  const w = r.world as unknown as {
    blueprints: BlueprintBook;
    blueprintDesk(): import('../core/skill-context.ts').BlueprintDesk;
  };
  return {
    book: w.blueprints,
    desk: () => w.blueprintDesk(),
  };
}

function saveTestBlueprint(r: ReturnType<typeof methodHarness>, def: {
  key: string;
  name: string;
  site_mode: 'new' | 'retrofit';
  size_xyz: [number, number, number];
  palette: string[];
  layers: number[][][];
}): void {
  const accepted = acceptBlueprint({
    key: def.key,
    site_mode: def.site_mode,
    size_xyz: def.size_xyz,
    axis_order: 'YZX',
    palette: def.palette,
    layers: def.layers,
  });
  expect(accepted.ok).toBe(true);
  if (!accepted.ok) throw new Error(accepted.failures.map(f => f.reason).join('; '));
  deskOf(r).book.save({ key: def.key, name: def.name }, accepted);
}

describe('ground reference before destructive blueprint work', () => {
  function home(r: ReturnType<typeof buildRig>, mode: 'new' | 'retrofit' = 'new') {
    saveTestBlueprint(r, {
      key: 'sunken', name: 'House', site_mode: mode, size_xyz: [3, 3, 3], palette: ['minecraft:oak_planks'],
      layers: Array.from({ length: 3 }, () => Array.from({ length: 3 }, () => [0, 0, 0])),
    });
    const ctx = { aborted: () => false, escape: { active: false }, noLight: true, partial: vi.fn(),
      blueprints: () => deskOf(r).desk() } as unknown as SkillContext;
    const call = { skill: 'build' as const, blueprint: 'sunken', at: [1, 68, 1] as [number,number,number], confirm: true };
    return { ctx, call, site: deskOf(r).desk().get('sunken')! };
  }
  it('stops a Y68 foundation under Y70 terrain before binding or digging, even with confirm', async () => {
    const r = buildRig();
    try {
      const { ctx, call } = home(r);
      for (let x = 1; x <= 3; x++) for (let z = 1; z <= 3; z++)
        for (let y = 68; y <= 70; y++) r.set(x, y, z, y === 70 ? 'grass_block' : 'dirt');
      expect(await skillBuildBlueprint(r.bot, { ...call, dryRun: true }, ctx)).toContain('at:[1,70,1]，站立 Y71');
      await expect(skillBuildBlueprint(r.bot, call, ctx)).rejects.toThrow(/低于地表/);
      expect(deskOf(r).desk().get('sunken')?.anchor).toBeNull();
      expect(await skillBuildBlueprint(r.bot, { ...call, dryRun: true, allowBuried: true }, ctx)).not.toContain('低于地表');
      expect(r.dug).toEqual([]);
      expect(r.placed).toEqual([]);
    } finally { r.close(); }
  });

  it('excludes void eaves from the 7x5 floor under a 9x7 roof', () => {
    const r = buildRig();
    try {
      const floor = Array.from({ length: 7 }, (_, z) =>
        Array.from({ length: 9 }, (_, x) => x && z && x < 8 && z < 6 ? 0 : 1));
      saveTestBlueprint(r, {
        key: 'eaves', name: 'Eaves', site_mode: 'new', size_xyz: [9, 3, 7],
        palette: ['minecraft:oak_planks', 'minecraft:structure_void'],
        layers: [floor, floor, floor.map(row => row.map(() => 0))],
      });
      for (let x = 1; x <= 7; x++) for (let z = 1; z <= 5; z++)
        for (let y = 68; y <= 70; y++) r.set(x, y, z, 'dirt');
      const site = deskOf(r).desk().get('eaves')!;
      expect(buriedBlueprintNote(r.bot, site, [0, 68, 0])).toContain('35/35');
      expect(buriedBlueprintNote(r.bot, site, [0, 70, 0])).toBeNull();
      expect(buriedBlueprintNote(r.bot, site, [0, 71, 0])).toBeNull();
    } finally { r.close(); }
  });

  it('does not shave the perimeter of an existing pit to match a mistaken low foundation', async () => {
    const r = buildRig();
    try {
      const { ctx } = home(r);
      deskOf(r).book.bind('sunken', [1, 68, 1]);
      for (let x = 0; x <= 4; x++) for (let z = 0; z <= 4; z++)
        if (!x || !z || x === 4 || z === 4) for (let y = 68; y <= 70; y++) r.set(x, y, z, 'dirt');
      const level = { skill: 'level' as const, blueprint: 'sunken' };
      await expect(skillLevelSite(r.bot, level, ctx)).rejects.toThrow(/外圈/);
      expect(await skillLevelSite(r.bot, { ...level, dryRun: true }, ctx)).toContain('Y70');
      expect(r.dug).toEqual([]);
      expect(r.placed).toEqual([]);
    } finally { r.close(); }
  });

  it('leaves a one-sided slope, canopy, flush floor and retrofit alone', () => {
    for (const mode of ['new', 'retrofit'] as const) {
      const r = buildRig();
      try {
        const { site, call } = home(r, mode);
        for (let x = 1; x <= 3; x++) for (let z = 1; z <= 3; z++) {
          r.set(x, 68, z, 'dirt');
          if (mode === 'retrofit' || x === 1) r.set(x, 69, z, 'dirt');
          r.set(x, 71, z, 'oak_leaves');
        }
        expect(buriedBlueprintNote(r.bot, site, call.at)).toBeNull();
      } finally { r.close(); }
    }
  });

  it('requires an explicit boolean on blueprint build and level', () => {
    for (const skill of ['build','level']) {
      const step = { skill, blueprint: 'sunken', allowBuried: true };
      expect(parseSteps([step])).toMatchObject({ steps: [expect.objectContaining({ allowBuried: true })] });
      expect(parseSteps([{ ...step, allowBuried: 'true' }])).toHaveProperty('error');
    }
  });
});

describe('blueprint clearing & placement engineering resilience', () => {
  it('skips retained-only gaps without spending the failure streak and still builds mixed steps', async () => {
    const r = buildRig();
    try {
      const materials = ['oak_planks', 'birch_planks'];
      saveTestBlueprint(r, {
        key: 'retained', name: 'Retained', site_mode: 'new', size_xyz: [2, 1, 7],
        palette: materials.map(name => 'minecraft:' + name),
        layers: [Array.from({ length: 7 }, (_, z) => [z % 2, z % 2])],
      });
      // Six two-cell steps already match on one side. The seventh has a free target.
      for (let z = -6; z <= 0; z++) {
        r.set(2, 64, z, 'stone');
        if (z < 0) r.set(1, 64, z, materials[Math.abs(z) % 2]);
      }
      (r.bot.inventory as { items: () => unknown[] }).items = () => materials.map((name, i) => ({
        name, type: r.bot.registry.itemsByName[name].id, count: 8, slot: 36 + i,
      }));
      const partial = vi.fn();
      const ctx = { aborted: () => false, escape: { active: false }, noLight: true, partial,
        blueprints: () => deskOf(r).desk() } as unknown as SkillContext;
      const text = await skillBuildBlueprint(r.bot, {
        skill: 'build', blueprint: 'retained', at: [1, 64, -6], skipConflicts: true,
      }, ctx);
      expect(r.dug).toEqual([]);
      expect(r.placed).toEqual([{ x: 1, y: 64, z: 0, name: 'oak_planks' }]);
      expect(text).toContain('7/14 格');
      expect(text).toContain('跳过了 7 个冲突格');
      expect(text).not.toMatch(/连着 5 步|整张图施工完了/);
      expect(partial).toHaveBeenCalled();
    } finally { r.close(); }
  });

  it('treats surface flowers/clutter as replaceable and allows bare-hand leaves/snow clearing', () => {
    for (const block of ['dandelion', 'poppy', 'cornflower', 'moss_carpet', 'sweet_berry_bush', 'leaf_litter', 'snow']) {
      expect(isReplaceableClutter(block)).toBe(true);
    }
    const r = methodHarness('1.21.1');
    try {
      const pickItem = r.bot.registry.itemsByName['iron_pickaxe'];
      (r.bot.inventory as { items: () => unknown[] }).items = () => [{
        name: 'iron_pickaxe',
        type: pickItem.id,
        count: 1,
        slot: 36,
      }];
      for (const blockName of ['birch_leaves', 'snow_block', 'snow', 'poppy', 'leaf_litter']) {
        const block = { name: blockName, harvestTools: { [r.bot.registry.itemsByName['shears']?.id ?? 359]: true } };
        const clearDecision = chooseTool(r.bot as unknown as Bot, block, { clearing: true }, miningToolPlan(undefined));
        expect(clearDecision.error).toBeNull();
        expect(clearDecision.canDrop).toBe(true);
      }
    } finally {
      r.close();
    }
  });

  it('escalates from visible-only clearing to walk-only occluded approach when visible progress stalls', async () => {
    const r = buildRig();
    try {
      r.set(6, 64, 0, 'dirt');
      const goto = vi.fn(async (goal: { x: number; y: number; z: number }) => {
        r.bot.entity.position = new Vec3(goal.x - 1.5, 64, goal.z + 0.5);
      });
      Object.assign(r.bot.pathfinder, { movements: { canDig: true, scafoldingBlocks: [] }, goto });
      expect(r.bot.canDigBlock(r.bot.blockAt(new Vec3(6, 64, 0))!)).toBe(false);
      const conflicts: BlueprintConflict[] = [
        { pos: [6, 64, 0], local: [0, 0, 0], actual: 'dirt', expect: 'air', kind: 'should-be-air' },
      ];
      const ctx = { aborted: () => false, escape: { active: false }, noLight: true } as SkillContext;
      const notes: string[] = [];
      await clearBlueprintConflicts(r.bot, conflicts, ctx, notes);
      expect(goto).toHaveBeenCalled();
      expect(r.dug).toEqual([[6, 64, 0]]);
    } finally {
      r.close();
    }
  });

  it('auto-caps lower layers when only high-altitude (localY >= 2) conflicts remain unreachable before walls are built', async () => {
    const r = buildRig();
    try {
      saveTestBlueprint(r, {
        key: 'tall-hut',
        name: 'Tall Hut',
        site_mode: 'new',
        size_xyz: [1, 3, 1],
        palette: ['minecraft:oak_planks'],
        layers: [[[0]], [[0]], [[0]]],
      });
      r.set(1, 66, 0, 'oak_leaves');
      const item = r.bot.registry.itemsByName['oak_planks'];
      (r.bot.inventory as { items: () => unknown[] }).items = () => [{
        name: 'oak_planks',
        type: item.id,
        count: 8,
        slot: 36,
      }];
      (r.bot as { heldItem: unknown }).heldItem = { name: 'oak_planks', type: item.id, count: 8, slot: 36 };
      // Leave [1,66,0] unreachable on the first pass (far high leaf) while [1,64,0] & [1,65,0] are clear and reachable.
      const origCanDig = r.bot.canDigBlock;
      r.bot.canDigBlock = (block: NonNullable<ReturnType<Bot['blockAt']>>) =>
        block.position.y >= 66 ? false : origCanDig.call(r.bot, block);
      const goto = vi.fn(async () => {});
      Object.assign(r.bot.pathfinder, { movements: { canDig: true, scafoldingBlocks: [] }, goto });
      const partial = vi.fn();
      const ctx = {
        aborted: () => false,
        escape: { active: false },
        noLight: true,
        partial,
        blueprints: () => deskOf(r).desk(),
      } as unknown as SkillContext;

      const text = await skillBuildBlueprint(r.bot, {
        skill: 'build',
        blueprint: 'tall-hut',
        at: [1, 64, 0],
        confirm: true,
      }, ctx);

      expect(text).toContain('我这一趟放上了 2 步');
      expect(text).toContain('连续游标 2/3');
      expect(text).toContain('高层（第 2 层及以上）');
      expect(partial).toHaveBeenCalled();
      expect(r.placed).toEqual([
        { x: 1, y: 64, z: 0, name: 'oak_planks' },
        { x: 1, y: 65, z: 0, name: 'oak_planks' },
      ]);
    } finally {
      r.close();
    }
  });

  it('recovers from one transient inventory-click-sync during blueprint placement and skips anchor lock when 0 steps progress', async () => {
    const r = buildRig();
    try {
      saveTestBlueprint(r, {
        key: 'tiny-hut',
        name: 'Tiny Hut',
        site_mode: 'new',
        size_xyz: [1, 1, 1],
        palette: ['minecraft:oak_planks'],
        layers: [[[0]]],
      });
      const item = r.bot.registry.itemsByName['oak_planks'];
      (r.bot.inventory as { items: () => unknown[] }).items = () => [{
        name: 'oak_planks',
        type: item.id,
        count: 4,
        slot: 36,
      }];
      let attempts = 0;
      (r.bot as { heldItem: unknown }).heldItem = null;
      (r.bot as { equip: unknown }).equip = vi.fn(async (invItem: { name: string }) => {
        attempts++;
        if (attempts === 1) throw new InventoryClickSyncError('slot 36 desync', 'rollback');
        (r.bot as { heldItem: unknown }).heldItem = invItem;
      });
      const ctx = {
        aborted: () => false,
        escape: { active: false },
        noLight: true,
        blueprints: () => deskOf(r).desk(),
      } as unknown as SkillContext;

      const text = await skillBuildBlueprint(r.bot, {
        skill: 'build',
        blueprint: 'tiny-hut',
        at: [1, 64, 0],
      }, ctx);
      expect(attempts).toBe(2);
      expect(text).toContain('我这一趟放上了 1 步');
      expect(r.placed).toEqual([{ x: 1, y: 64, z: 0, name: 'oak_planks' }]);

      // Also verify 0-progress firstStart does not permanently bind anchor
      saveTestBlueprint(r, {
        key: 'unbound-hut',
        name: 'Unbound Hut',
        site_mode: 'new',
        size_xyz: [1, 1, 1],
        palette: ['minecraft:oak_planks'],
        layers: [[[0]]],
      });
      (r.bot.inventory as { items: () => unknown[] }).items = () => [];
      (r.bot as { heldItem: unknown }).heldItem = null;
      const failText = await skillBuildBlueprint(r.bot, {
        skill: 'build',
        blueprint: 'unbound-hut',
        at: [2, 64, 0],
      }, ctx);
      expect(failText).toContain('放上了 0 步');
      expect(deskOf(r).desk().get('unbound-hut')?.anchor).toBeNull();
    } finally {
      r.close();
    }
  });

  it('proceeds directly on retrofit + confirm:true when conflicts are only replaceable clutter', async () => {
    const r = buildRig();
    try {
      saveTestBlueprint(r, {
        key: 'retro-shed',
        name: 'Retro Shed',
        site_mode: 'retrofit',
        size_xyz: [1, 1, 1],
        palette: ['minecraft:oak_planks'],
        layers: [[[0]]],
      });
      r.set(1, 64, 0, 'short_grass');
      const item = r.bot.registry.itemsByName['oak_planks'];
      (r.bot.inventory as { items: () => unknown[] }).items = () => [{
        name: 'oak_planks',
        type: item.id,
        count: 4,
        slot: 36,
      }];
      (r.bot as { heldItem: unknown }).heldItem = { name: 'oak_planks', type: item.id, count: 4, slot: 36 };
      const ctx = {
        aborted: () => false,
        escape: { active: false },
        noLight: true,
        blueprints: () => deskOf(r).desk(),
      } as unknown as SkillContext;

      const text = await skillBuildBlueprint(r.bot, {
        skill: 'build',
        blueprint: 'retro-shed',
        at: [1, 64, 0],
        confirm: true,
      }, ctx);
      expect(text).not.toContain('完成并保存了初始探测;这一次没有改动任何方块');
      expect(text).toContain('我这一趟放上了 1 步');
      expect(r.placed).toEqual([{ x: 1, y: 64, z: 0, name: 'oak_planks' }]);
    } finally {
      r.close();
    }
  });
});
