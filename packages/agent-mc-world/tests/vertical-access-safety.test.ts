import type { Bot } from 'mineflayer';
import { describe, expect, it, vi } from 'vitest';
import { Vec3 } from 'vec3';
import { METHOD_LIMITS, MethodRunner, type MethodRun } from '../core/method-runner.ts';
import { Upkeep } from '../core/placement.ts';
import { SkillBlocked, type SkillContext } from '../core/skill-context.ts';
import { skillSurfaceLand } from '../core/skills-build.ts';
import { parseSteps } from '../core/skills.ts';
import {
  armTemporaryScaffoldPlacement, assertTemporaryScaffoldDigSafe, pendingTemporaryScaffolds,
  prepareTemporaryScaffoldPlacement, reclaimBambooTower, reclaimPendingTemporaryScaffold, recordTemporaryScaffold,
} from '../core/temporary-scaffold.ts';
import { prepareWorkRoutine, readWorkRoutine } from '../core/work-routines.ts';
import { methodHarness } from './method-harness.ts';

const ctx = () => ({ aborted: () => false, escape: { active: false } }) as unknown as SkillContext;
const tower = { base: [2, 64, 0] as [number, number, number], height: 2 };
const level = (i: number) => new Vec3(tower.base[0], tower.base[1] + i, tower.base[2]);
const fullShape = [[0, 0, 0, 1, 1, 1]];

function ownedTower(h: ReturnType<typeof methodHarness>, ownAbove = true) {
  const bot = h.bot as unknown as Bot;
  for (const i of [0, 1]) {
    const at = level(i), owned = i === 0 || ownAbove;
    const proof = owned ? prepareTemporaryScaffoldPlacement(bot, bot.blockAt(at)) : null;
    if (owned) expect(armTemporaryScaffoldPlacement(bot, at, 'scaffolding')).toBe(1);
    h.set(at.x, at.y, at.z, 'scaffolding');
    if (proof) recordTemporaryScaffold(bot, proof, bot.blockAt(at)!);
  }
  return bot;
}

describe('surface walk-only preference', () => {
  it('offers sky-visible destinations, leaves the roof untouched and restores the movement policy', async () => {
    const h = methodHarness('1.21.11');
    try {
      h.set(0, 66, 0, 'oak_planks');
      h.set(-1, 67, 0, 'oak_planks');
      const bot = h.bot as unknown as Bot;
      const originalScaffolds = [1, 2];
      const movements = { canDig: true, scafoldingBlocks: originalScaffolds };
      const dig = vi.fn();
      const goto = vi.fn(async (goal: { goals: Array<{ x: number; y: number; z: number }> }) => {
        expect(movements).toEqual({ canDig: false, scafoldingBlocks: [] });
        expect(goal.goals.length).toBeLessThanOrEqual(12);
        expect(goal.goals.some(g => g.x === -1 && g.y === 64 && g.z === 0)).toBe(false);
        const found = goal.goals.find(g => g.x === 1 && g.y === 64 && g.z === 0);
        expect(found).toBeDefined();
        h.bot.entity.position = new Vec3(found!.x + .5, found!.y, found!.z + .5);
      });
      Object.assign(h.bot, { dig });
      Object.assign(h.bot.pathfinder, { movements, goto });
      await expect(skillSurfaceLand(bot, ctx())).resolves.toContain('沿现有通路走到露天格');
      expect(goto).toHaveBeenCalledTimes(1);
      expect(dig).not.toHaveBeenCalled();
      expect(movements.scafoldingBlocks).toBe(originalScaffolds);
      expect(movements.canDig).toBe(true);
    } finally { h.close(); }
  });

  it('preserves the relocation outcome instead of starting a climb at the new position', async () => {
    const h = methodHarness('1.21.11');
    try {
      h.set(0, 66, 0, 'oak_planks');
      const dig = vi.fn();
      Object.assign(h.bot, { dig });
      Object.assign(h.bot.pathfinder, {
        movements: { canDig: true, scafoldingBlocks: [1] },
        goto: async () => { throw new SkillBlocked('位置变更', [], 'local', 'navigation-location-changed'); },
      });
      await expect(skillSurfaceLand(h.bot as unknown as Bot, ctx())).rejects.toMatchObject({ code: 'navigation-location-changed' });
      expect(dig).not.toHaveBeenCalled();
    } finally { h.close(); }
  });

  it('blocks after eight successful upward placements under a deep natural ceiling', async () => {
    const h = methodHarness('1.21.11');
    const climb = vi.spyOn(Upkeep.prototype, 'climb').mockImplementation(async () => {
      const { x, y, z } = h.bot.entity.position.floored();
      h.set(x, y, z, 'cobblestone');
      h.bot.entity.position.y = y + 1;
      return true;
    });
    try {
      h.set(0, 74, 0, 'stone');
      await expect(skillSurfaceLand(h.bot as unknown as Bot, ctx())).rejects.toThrow(/已向上攀爬 8 格/);
      expect(climb).toHaveBeenCalledTimes(8);
      expect(h.bot.blockAt(new Vec3(0, 72, 0)).name).toBe('air');
      expect(h.bot.blockAt(new Vec3(0, 74, 0)).name).toBe('stone');
    } finally { climb.mockRestore(); h.close(); }
  });

  it('does not extend a proven eight-block temporary pillar when surface is repeated', async () => {
    const h = methodHarness('1.21.11');
    const climb = vi.spyOn(Upkeep.prototype, 'climb');
    try {
      const bot = h.bot as unknown as Bot;
      for (let y = 64; y < 72; y++) {
        const at = new Vec3(0, y, 0);
        const proof = prepareTemporaryScaffoldPlacement(bot, bot.blockAt(at));
        expect(armTemporaryScaffoldPlacement(bot, at, 'cobblestone')).toBe(1);
        h.set(0, y, 0, 'cobblestone');
        recordTemporaryScaffold(bot, proof, bot.blockAt(at)!);
      }
      h.bot.entity.position = new Vec3(0.5, 72, 0.5);
      h.set(0, 74, 0, 'stone');
      await expect(skillSurfaceLand(bot, ctx())).rejects.toThrow(/脚下临时垫柱已有 8 格/);
      expect(climb).not.toHaveBeenCalled();
    } finally { climb.mockRestore(); h.close(); }
  });
});

describe('native bamboo collapse', () => {
  it('keeps bamboo out of ordinary cleanup and digs just the base after a scoped review', async () => {
    const h = methodHarness('1.21.11');
    try {
      const bot = ownedTower(h);
      const dig = vi.fn(async (block: NonNullable<ReturnType<Bot['blockAt']>>) => {
        assertTemporaryScaffoldDigSafe(bot, block);
        expect(block.position).toEqual(level(0));
        for (const i of [0, 1]) {
          const at = level(i);
          h.set(at.x, at.y, at.z, 'air');
        }
      });
      Object.assign(h.bot, { dig, canDigBlock: () => true, canSeeBlock: () => true, digTime: () => 0 });
      await expect(reclaimPendingTemporaryScaffold(bot, ctx())).resolves.toContain('竹脚手架可能整柱坍塌');
      await expect(reclaimBambooTower(bot, ctx(), tower, true)).resolves.toContain('未动工，已核验');
      expect(dig).not.toHaveBeenCalled();
      await expect(reclaimBambooTower(bot, ctx(), tower)).resolves.toContain('确认 2 格竹脚手架拆除');
      expect(dig).toHaveBeenCalledTimes(1);
      expect(pendingTemporaryScaffolds(bot)).toEqual([]);
    } finally { h.close(); }
  });

  it.each(['partly foreign', 'side branch', 'occupant', 'roof'] as const)('cannot collapse a column with %s', async fault => {
    const h = methodHarness('1.21.11');
    try {
      const bot = ownedTower(h, fault !== 'partly foreign');
      const dig = vi.fn();
      Object.assign(h.bot, { dig, canDigBlock: () => true, canSeeBlock: () => true, digTime: () => 0 });
      if (fault === 'side branch') h.set(3, 65, 0, 'scaffolding');
      if (fault === 'occupant') Object.assign(h.bot.entities, { player: { position: new Vec3(2.5, 66, 0.5), type: 'player' } });
      if (fault === 'roof') h.set(2, 66, 0, 'oak_planks');
      await expect(reclaimBambooTower(bot, ctx(), tower)).rejects.toThrow(/未拆脚手架/);
      expect(dig).not.toHaveBeenCalled();
    } finally { h.close(); }
  });
});

async function runBracket(id: string, params: Record<string, unknown>, options: {
  dimension?: string; nameAfter?: string; wallShape?: number[][]; facing?: string; done?: boolean;
} = {}) {
  const writes: unknown[] = [];
  const byCell = new Map<string, { name: string; facing?: string }>();
  const state = () => ({ sampledAt: 'fixture', connectionGeneration: 1,
    snapshot: { invSynced: true, dimension: options.dimension ?? 'overworld', health: 20,
      inventory: [{ name: 'ladder', count: 20 }, { name: 'scaffolding', count: 20 }] } });
  let done!: (r: MethodRun) => void;
  const terminal = new Promise<MethodRun>(resolve => { done = resolve; });
  const runner = new MethodRunner({ nativeMethods: ['blockAt'], onFinish: done, call: async (method, args) => {
    if (method === 'state') return state();
    if (method === 'mineflayer') {
      const [at] = args.args as [{ x: number; y: number; z: number }];
      const seen = byCell.get([at.x, at.y, at.z].join(','));
      return { value: { name: seen?.name ?? (at.z === -1 ? 'stone' : 'air'),
        stateId: 1, position: at,
        shapes: at.z === -1 ? options.wallShape ?? fullShape : [], properties: { facing: seen?.facing } } };
    }
    expect(method).toBe('do');
    const [step] = args.steps as Array<{ skill: string; material?: string; expect?: { at: number[] }; tower?: typeof tower }>;
    expect(parseSteps([step])).toHaveProperty('steps');
    writes.push(step);
    if (step.expect && step.material) byCell.set(step.expect.at.join(','),
      { name: options.nameAfter ?? step.material, facing: options.facing ?? 'south' });
    const confirmed = options.done !== false;
    return { done: confirmed, taskId: writes.length, receipt: confirmed ? 'verified' : 'blocked',
      steps: [{ outcome: confirmed ? 'ok' : 'fail' }], state: state() };
  } });
  runner.start(prepareWorkRoutine(id, params));
  return { result: await terminal, writes };
}

describe('reviewed work routines through the method sandbox', () => {
  it('fits the declared complete ladder and scaffold heights inside real method budgets', async () => {
    const cases = [
      ['install_ladder_shaft', { wallFace: 'north', height: 7 }, 'ladder'],
      ['bamboo_scaffold_tower', { mode: 'build', height: 10 }, 'scaffolding'],
    ] as const;
    for (const [id, options, material] of cases) {
      const done = await runBracket(id, { ...options, dimension: 'overworld', base: tower.base });
      expect(done.result).toMatchObject({ status: 'completed', result: { goalCompleted: true } });
      expect(done.result.trace.length).toBeLessThanOrEqual(METHOD_LIMITS.calls);
      expect(done.writes).toHaveLength(options.height);
      const delta = material === 'ladder' ? { at: [2, 64, -1], face: 'south' } : { at: [2, 63, 0], face: 'up' };
      expect(done.writes[0]).toMatchObject({ skill: 'build', on: [delta], expect: { at: tower.base, block: material } });
      expect(() => prepareWorkRoutine(id, { ...options, height: options.height + 1, dimension: 'overworld', base: tower.base })).toThrow();
    }
  });

  it('rejects a half-height wall or wrong native ladder facing without claiming the ladder installed', async () => {
    const params = { ...tower, dimension: 'overworld', wallFace: 'north' };
    const half = await runBracket('install_ladder_shaft', params, { wallShape: [[0, 0, 0, 1, .5, 1]] });
    expect(half.writes).toEqual([]);
    expect(half.result).toMatchObject({ result: { reason: 'no_solid_wall' } });
    const wrong = await runBracket('install_ladder_shaft', params, { facing: 'west' });
    expect(wrong.writes).toHaveLength(1);
    expect(wrong.result).toMatchObject({ result: { reason: 'ladder_place_failed', goalCompleted: false } });
  });

  it('checks dimension and requires the native completion receipt for teardown', async () => {
    const params = { ...tower, dimension: 'overworld', mode: 'teardown' };
    const wrong = await runBracket('bamboo_scaffold_tower', params, { dimension: 'the_end' });
    expect(wrong.writes).toEqual([]);
    expect(wrong.result).toMatchObject({ result: { reason: 'dimension_mismatch' } });
    const failed = await runBracket('bamboo_scaffold_tower', params, { done: false });
    expect(failed.writes).toEqual([{ skill: 'cleanup', tower }]);
    expect(failed.result).toMatchObject({ result: { goalCompleted: false, reason: 'teardown_unconfirmed' } });
    expect(readWorkRoutine('bamboo_scaffold_tower').code).not.toContain('excavate');
  });
});
