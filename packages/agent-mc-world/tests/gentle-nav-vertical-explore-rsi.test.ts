import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Bot } from 'mineflayer';
import pathfinderPkg from 'mineflayer-pathfinder';
import { afterEach, describe, expect, it } from 'vitest';
import { Bridge } from '../core/bridge.ts';
import { MINECRAFT_DEFAULTS } from '../core/config.ts';
import { buildExplorationPulse, renderExplorationPulse } from '../core/exploration-pulse.ts';
import { GameMemoryBook, type GameMemoryContext } from '../core/game-memory.ts';
import { isProtectedBuiltBlock, applyBuiltBlockProtection, MAX_SURFACE_CLIMB } from '../core/navigation-stewardship.ts';
import { OperationExperienceBook } from '../core/operation-experience.ts';
import { minecraftOptionsFromSnapshot, readMinecraftOptions } from '../core/options.ts';
import { installPathfinderPerf } from '../core/pathfinder-perf.ts';
import { RsiDistiller } from '../core/rsi-loop.ts';
import type { SkillContext } from '../core/skill-context.ts';
import { skillSurfaceLand } from '../core/skills-build.ts';
import type { WorldSnapshot } from '../core/terrain.ts';
import { prepareWorkRoutine, readWorkRoutine } from '../core/work-routines.ts';
import { nullLogger } from '../src/client/index.ts';
import { methodHarness } from './method-harness.ts';

const dirs: string[] = [];
function tempDir(prefix = 'mc-gentle-nav-'): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('Gentle Multiplayer Navigation, Vertical Access, Exploration Pulse & RSI Learning', () => {
  it('protects built architectural blocks while leaving natural mining blocks diggable and keeps allow1by1towers off by default', () => {
    for (const built of ['oak_planks', 'minecraft:stone_brick_stairs', 'mossy_cobblestone_wall', 'glass', 'white_concrete', 'polished_andesite', 'scaffolding', 'ladder']) {
      expect(isProtectedBuiltBlock(built)).toBe(true);
    }
    for (const natural of ['stone', 'dirt', 'cobblestone', 'deepslate', 'coal_ore', 'netherrack', 'sand', 'gravel', 'oak_log', 'oak_leaves']) {
      expect(isProtectedBuiltBlock(natural)).toBe(false);
    }

    expect(MINECRAFT_DEFAULTS.protectBuiltBlocks).toBe(true);
    expect(MINECRAFT_DEFAULTS.allow1by1towers).toBe(false);

    const h = methodHarness('1.21.1');
    try {
      const bot = h.bot as unknown as Bot;
      pathfinderPkg.pathfinder(bot);
      installPathfinderPerf();
      class FixtureBridge extends Bridge {
        attach() { this._bot = bot; }
        tune() {
          const Movements = pathfinderPkg.Movements;
          const m = new Movements(bot);
          m.allow1by1towers = this.opts.allow1by1towers?.() === true;
          this.applyTuning(bot, m);
          return m;
        }
      }
      const bridge = new FixtureBridge({
        host: 'sandbox.invalid', port: 25565, username: 'CorMy', version: '1.21.1',
        viewerPort: 0, log: nullLogger(), onSnapshot() {}, onEvent() {}, onMessage() {},
      } as never);
      bridge.attach();
      const movements = bridge.tune();
      expect(movements.allow1by1towers).toBe(false);
      expect(movements.blocksCantBreak.has(bot.registry.blocksByName.oak_planks.id)).toBe(true);
      expect(movements.blocksCantBreak.has(bot.registry.blocksByName.stone_bricks.id)).toBe(true);
      expect(movements.blocksCantBreak.has(bot.registry.blocksByName.stone.id)).toBe(false);
      expect(applyBuiltBlockProtection(bot, movements)).toBe(0); // idempotent after tune()
    } finally {
      h.close();
    }
  });

  it('prevents surface from punching through built roofs and stops tall 1x1 sky-pillars beyond MAX_SURFACE_CLIMB', async () => {
    const h = methodHarness('1.21.1');
    try {
      // Built oak_planks roof at y=66 directly above bot at (0, 64, 0)
      h.set(0, 66, 0, 'oak_planks');
      // Seal perimeter at y=64..66 so no walk-out exists
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        for (let y = 64; y <= 67; y++) h.set(dx, y, dz, 'oak_planks');
      }
      const ctx: SkillContext = {
        aborted: () => false,
        abortedBy: () => undefined,
        escape: { active: false },
      } as unknown as SkillContext;
      Object.assign(h.bot, { dig: async () => { throw new Error('Should not dig protected roof'); } });
      await expect(skillSurfaceLand(h.bot as unknown as Bot, ctx)).rejects.toThrow(/人工建筑方块/);

      // Check MAX_SURFACE_CLIMB constant and ensure ladder/scaffolding guidance is intact
      expect(MAX_SURFACE_CLIMB).toBe(8);
    } finally {
      h.close();
    }
  });

  it('validates clean ladder-shaft and collapsible bamboo-scaffold work routines', () => {
    const ladderRead = readWorkRoutine('install_ladder_shaft');
    expect(ladderRead.code).toContain('ladder');
    const ladderReq = prepareWorkRoutine('install_ladder_shaft', {
      dimension: 'overworld', base: [10, 40, 10], wallFace: 'north', height: 12,
    });
    expect(ladderReq.name).toBe('work:install_ladder_shaft');

    const scaffoldReq = prepareWorkRoutine('bamboo_scaffold_tower', {
      dimension: 'overworld', base: [10, 64, 10], height: 8, mode: 'build',
    });
    expect(scaffoldReq.name).toBe('work:bamboo_scaffold_tower');
    const teardownReq = prepareWorkRoutine('bamboo_scaffold_tower', {
      dimension: 'overworld', base: [10, 64, 10], height: 8, mode: 'teardown',
    });
    expect(teardownReq.params).toMatchObject({ mode: 'teardown' });
    expect(() => prepareWorkRoutine('bamboo_scaffold_tower', {
      dimension: 'overworld', base: [10, 64, 10], height: 30, mode: 'build',
    })).toThrow();
  });

  it('renders Exploration Pulse and mc_options explore/vertical discovery for escaping camp loops', () => {
    const snap = {
      realTime: '2026-12-02T19:30:00+08:00',
      invSynced: true,
      inventory: [{ name: 'stone_pickaxe', count: 2 }, { name: 'cobblestone', count: 32 }],
      equipment: [],
      entities: [],
      food: 20,
      inWater: false,
      oxygen: 20,
    } as unknown as WorldSnapshot;

    const pulse = buildExplorationPulse({
      snapshot: snap,
      exploredMap: { north: { distance: 84, biome: 'jungle', at: 1 }, south: { distance: 118, biome: 'lukewarm_ocean', at: 1 } },
      activeGoalsCount: 0,
      adoptedMethodsCount: 0,
      distilledLessonsCount: 7,
      serverGuideEntries: [{ id: 'dungeons', title: '服务器副本' }, { id: 'skills', title: 'TIG 技能等级' }],
    });
    expect(pulse.gearTier).toBe('basic');
    expect(pulse.maxDistance).toBe(118);
    expect(pulse.shallowDirections).toContain('东北');
    expect(pulse.missingMilestones).toContain('木船跨海');
    expect(pulse.missingMilestones).toContain('梯子/脚手架');
    const line = renderExplorationPulse(pulse);
    expect(line).toContain('[探索与成长脉搏]');
    expect(line).toContain('mc_goal');
    expect(line).toContain('mc_options');

    const opts = minecraftOptionsFromSnapshot(snap, {}, { freeSlots: 6, task: null, travelling: false, restriction: null });
    const exploreOpts = readMinecraftOptions(opts, { intent: 'explore' }) as { options: Array<{ id: string }> };
    expect(exploreOpts.options.some(o => o.id === 'core.vertical-access')).toBe(true);
    expect(exploreOpts.options.some(o => o.id === 'core.exploration-frontier')).toBe(true);
  });

  it('normalizes minecraft:overworld operation dimensions in RsiDistiller and recalls both legacy and normalized lessons', () => {
    const dir = tempDir('mc-rsi-dim-');
    const scope = { realm: 'weak:tig:42539|', account: 'offline:ag_cormy', agent: 'CorMy' };
    const book = new OperationExperienceBook(dir);
    const obs = { at: new Date().toISOString(), dimension: 'minecraft:overworld', position: { x: 0, y: 64, z: 0 }, health: 20, food: 20 };

    for (let i = 1; i <= 2; i++) {
      const s = book.begin(scope, 'run-x', `req-${i}`, 'mc_do', { steps: [{ skill: 'tunnel', at: [1, 40, 1] }] }, obs);
      book.finish(scope, s.id, { text: 'accepted', failed: false, execution: { kind: 'task', id: `t:${i}`, phase: 'accepted', terminal: false, goalCompleted: false } }, obs, 10);
      book.terminal(scope, s.id, { kind: 'task', id: `t:${i}`, phase: 'blocked', terminal: true, goalCompleted: false,
        evidence: { steps: [{ step: 1, skill: 'tunnel', status: 'unchanged' }] } }, obs);
    }

    const distiller = new RsiDistiller(dir);
    const distilled = distiller.distillOperations({ scope, dimension: 'overworld' }, { minRepeats: 2 });
    expect(distilled.created).toBe(1);

    // Normalized dimension query hits newly distilled lesson
    const runtimeCtx: GameMemoryContext = { scope, dimension: 'overworld' };
    const hitNew = distiller.blockedHints(runtimeCtx, 'tunnel blocked', { skills: ['tunnel'] });
    expect(hitNew.lesson?.summary).toContain('tunnel');

    // Legacy lesson stored with "minecraft:overworld" is ALSO recalled under runtimeCtx ("overworld")
    new GameMemoryBook(dir).execute({
      action: 'remember',
      kind: 'lesson',
      summary: 'smelt 需要实心平地（旧维度格式）',
      content: 'legacy dimension test',
      tags: ['rsi-lesson', 'skill:smelt'],
      dimension: 'minecraft:overworld',
      source: { kind: 'agent_note', speaker: 'rsi-distiller', reference: 'legacy:1' },
    }, { scope, dimension: 'minecraft:overworld' });
    const hitLegacy = distiller.blockedHints(runtimeCtx, 'smelt blocked', { skills: ['smelt'] });
    expect(hitLegacy.lesson?.summary).toContain('smelt');
  });
});
