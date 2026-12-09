import { describe, expect, it, vi } from 'vitest';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import pathfinderPkg from 'mineflayer-pathfinder';
import { BlueprintBook } from '../core/blueprint-book.ts';
import { acceptBlueprint } from '../core/blueprint-plan.ts';
import { BlueprintResourceLedger } from '../core/blueprint-resource.ts';
import { ChestBook } from '../core/chests.ts';
import { SkillBlocked } from '../core/skill-context.ts';
import { skillBuildBlueprint } from '../core/skills-build.ts';
import { runSkill } from '../core/executor.ts';
import { observeSceneGraph } from '../core/scene-graph.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { WorksBook } from '../core/works.ts';
import { MinecraftWorld } from '../core/world.ts';
import { MINECRAFT_DEFAULTS } from '../core/config.ts';
import { methodHarness } from './method-harness.ts';

describe('closure-mainline-47 fixes', () => {
  it('allows placementDecision for started unreserved blueprints while rejecting version mismatches', () => {
    const ledger = new BlueprintResourceLedger();
    ledger.sync([{ key: 'other-site', versionId: 'bpv_other', remaining: [] }]);

    expect(
      ledger.placementDecision('cobblestone', { cobblestone: 12 }, Date.now(), {
        key: 'castle-v1',
        versionId: 'bpv_castle',
      }),
    ).toEqual({ ok: true, source: 'project' });

    expect(
      ledger.placementDecision('cobblestone', { cobblestone: 12 }, Date.now(), {
        key: 'other-site',
        versionId: 'bpv_stale',
      }),
    ).toMatchObject({ ok: false, reason: expect.stringContaining('版本已变化') });
  });

  it('includes top failure reason in partial blueprint receipt and retry error message', async () => {
    const r = methodHarness('1.21.1');
    try {
      r.bot.physicsEnabled = false;
      for (let x = 0; x <= 6; x++) {
        for (let z = 0; z <= 6; z++) r.set(x, 63, z, 'grass_block');
      }
      r.bot.entity.position = new Vec3(2.5, 64, 2.5);
      const accepted = acceptBlueprint({
        site_mode: 'new',
        size_xyz: [1, 1, 1],
        axis_order: 'YZX',
        palette: ['minecraft:air', 'minecraft:oak_door[facing=north,half=lower,hinge=left,open=false,powered=false]'],
        layers: [[[1]]],
      });
      if (!accepted.ok || !accepted.blueprint || !accepted.plan || !accepted.metrics) {
        throw new Error('Failed to compile test blueprint');
      }
      const book = (r.world as unknown as { blueprints: BlueprintBook }).blueprints;
      book.save({ key: 'door-test', name: 'Door Test' }, {
        blueprint: accepted.blueprint,
        plan: accepted.plan,
        metrics: accepted.metrics,
      });

      const partials: string[] = [];
      const ctx = {
        aborted: () => false,
        escape: { active: false },
        blueprints: () => (r.world as unknown as { blueprintDesk(): any }).blueprintDesk(),
        partial: (text: string) => partials.push(text),
      };

      const receipt = await skillBuildBlueprint(
        r.bot as unknown as Bot,
        { skill: 'build', blueprint: 'door-test', at: [1, 64, 1] },
        ctx as never,
      );
      expect(receipt).toContain('橡木门');
      expect(partials.length).toBe(1);
      expect(partials[0]).toContain('受阻');
      expect(partials[0]).toContain('橡木门');

      await expect(
        skillBuildBlueprint(
          r.bot as unknown as Bot,
          { skill: 'build', blueprint: 'door-test', at: [1, 64, 1] },
          ctx as never,
        ),
      ).rejects.toThrow(/上次受阻：.*橡木门/);
    } finally {
      r.close();
    }
  });

  it('lets confirm:true clear legacy own WorksBook blocks while still protecting chests and beds', async () => {
    const r = methodHarness('1.21.1');
    try {
      r.bot.physicsEnabled = false;
      Object.assign((r.world as unknown as { bridge: Record<string, unknown> }).bridge, { retune() {} });
      installWorldIdentity(r.bot);
      r.bot._client.emit('login', { worldState: { name: 'minecraft:world_new' } });
      for (let x = -2; x <= 4; x++) {
        for (let z = -2; z <= 4; z++) r.set(x, 63, z, 'grass_block');
      }
      r.bot.entity.position = new Vec3(0.5, 64, 0.5);
      Object.assign(r.bot, {
        canDigBlock: () => true,
        digTime: () => 10,
        dig: vi.fn(async (block: NonNullable<ReturnType<Bot['blockAt']>>) => {
          r.set(block.position.x, block.position.y, block.position.z, 'air');
        }),
        equip: vi.fn(async () => {}),
      });

      const pickItem = r.bot.registry.itemsByName['iron_pickaxe'];
      (r.bot.inventory as { items: () => unknown[] }).items = () => [{
        name: 'iron_pickaxe',
        type: pickItem.id,
        count: 1,
        slot: 36,
      }];
      const works = (r.world as unknown as { works: WorksBook }).works;
      works.note('overworld', 1, 64, 1, {
        kind: 'blueprint',
        block: 'cobblestone_stairs',
        site: 'legacy-castle',
        world: null,
      });
      r.set(1, 64, 1, 'cobblestone_stairs');

      const accepted = acceptBlueprint({
        site_mode: 'new',
        size_xyz: [1, 1, 1],
        axis_order: 'YZX',
        palette: ['minecraft:air'],
        layers: [[[0]]],
      });
      if (!accepted.ok || !accepted.blueprint || !accepted.plan || !accepted.metrics) {
        throw new Error('Failed to compile test blueprint');
      }
      const book = (r.world as unknown as { blueprints: BlueprintBook }).blueprints;
      book.save({ key: 'legacy-castle', name: 'Legacy Castle' }, {
        blueprint: accepted.blueprint,
        plan: accepted.plan,
        metrics: accepted.metrics,
      });

      const ctx = {
        aborted: () => false,
        escape: { active: false },
        works,
        blueprints: () => (r.world as unknown as { blueprintDesk(): any }).blueprintDesk(),
      };

      const done = await skillBuildBlueprint(
        r.bot as unknown as Bot,
        { skill: 'build', blueprint: 'legacy-castle', at: [1, 64, 1], confirm: true },
        ctx as never,
      );
      expect(done).toContain('清场完成');
      expect(r.bot.blockAt(new Vec3(1, 64, 1))?.name).toBe('air');

      // Storage chests and beds must STILL be refused even with confirm:true!
      r.set(1, 64, 1, 'chest');
      await expect(
        skillBuildBlueprint(
          r.bot as unknown as Bot,
          { skill: 'build', blueprint: 'legacy-castle', at: [1, 64, 1], confirm: true },
          ctx as never,
        ),
      ).rejects.toThrow(/保留|容器|箱子|没拆/);

      r.set(1, 64, 1, 'red_bed');
      await expect(
        skillBuildBlueprint(
          r.bot as unknown as Bot,
          { skill: 'build', blueprint: 'legacy-castle', at: [1, 64, 1], confirm: true },
          ctx as never,
        ),
      ).rejects.toThrow(/保留|床|出生点|没拆/);
    } finally {
      r.close();
    }
  });

  it('excludes blocked and paused goals from idleWorkFacts', () => {
    const world = new MinecraftWorld({ cfg: structuredClone(MINECRAFT_DEFAULTS) });
    const now = Date.now();
    const snap = { position: { x: 0, y: 64, z: 0 }, dimension: 'overworld' } as never;
    const blockedGoal = {
      slot: 2,
      revision: 8,
      text: 'v8 下矿挖铁',
      kind: 'gather' as const,
      target: null,
      blueprint: null,
      progress: null,
      status: 'blocked' as const,
      blockerReason: 'stuck',
      lastProgressAt: now,
      day: 1,
      realTime: new Date(now).toISOString(),
      at: now,
      plan: { steps: [{ do: '回 (-529,-50,56)', verify: null, judgment: '到达', state: 'pending' as const, evidence: null, completedAt: null }], readyAnnounced: false },
    };
    expect((world as any).idleWorkFacts(snap, [blockedGoal], now)).toBeUndefined();
    const activeGoal = { ...blockedGoal, status: 'active' as const, blockerReason: null };
    const work = (world as any).idleWorkFacts(snap, [blockedGoal, activeGoal], now);
    expect(work?.goal?.slot).toBe(2);
  });

  it('finds buildablePads on moss_carpet clutter and falls back to slope<=2 camp terrain', () => {
    const r = methodHarness('1.21.1');
    try {
      for (let x = -18; x <= 18; x++) {
        for (let z = -18; z <= 18; z++) {
          const ridge = x > 4 && (x + z) % 4 === 0 ? 1 : 0;
          r.set(x, 63 + ridge, z, 'grass_block');
          if ((x + z) % 3 === 0) r.set(x, 64 + ridge, z, 'moss_carpet');
        }
      }
      r.bot.entity.position = new Vec3(0.5, 64, 0.5);
      const graph = observeSceneGraph(
        r.bot as never,
        { blueprints: new BlueprintBook(null), works: new WorksBook(null), chests: new ChestBook(null) },
        { radius: 14 },
      );
      expect(graph.buildablePads.length).toBeGreaterThan(0);
    } finally {
      r.close();
    }
  });

  it('retries probeRoutesAsync once on minor same-world drift and stops if world identity changed', async () => {
    const r = methodHarness('1.21.1');
    try {
      const bot = r.bot as unknown as Bot;
      pathfinderPkg.pathfinder(bot);
      installWorldIdentity(bot);
      bot._client.emit('login', { worldState: { name: 'minecraft:world_new' } });
      for (let x = -4; x <= 14; x++) {
        for (let z = -4; z <= 4; z++) r.set(x, 63, z, 'stone');
      }
      bot.entity.position = new Vec3(0.5, 64, 0.5);

      let attempt = 0;
      const probeRoutesAsync = vi.fn(async () => {
        attempt++;
        if (attempt === 1) {
          bot.entity.position = new Vec3(1.5, 64, 0.5);
          throw new SkillBlocked('drift', [], 'local', 'navigation-location-changed');
        }
        return [{ profile: 'walk' as const, status: 'partial' as const, endDist: 1, steps: 0, place: 0, breaks: 0 }];
      });

      const dryReceipt = await runSkill(bot, { skill: 'goto', at: [10, 64, 0], dryRun: true }, {
        aborted: () => false,
        probeRoutesAsync,
      });
      expect(probeRoutesAsync).toHaveBeenCalledTimes(2);
      expect(dryReceipt).toContain('只靠走');

      // Cross-world switch between probe attempts MUST NOT retry!
      attempt = 0;
      const worldChangeProbe = vi.fn(async () => {
        attempt++;
        bot._client.emit('respawn', { worldState: { name: 'minecraft:overworld' } });
        throw new SkillBlocked('world changed', [], 'local', 'navigation-location-changed');
      });
      await expect(
        runSkill(bot, { skill: 'goto', at: [10, 64, 0], dryRun: true }, {
          aborted: () => false,
          probeRoutesAsync: worldChangeProbe,
        }),
      ).rejects.toMatchObject({ code: 'navigation-location-changed' });
      expect(worldChangeProbe).toHaveBeenCalledTimes(1);
    } finally {
      r.close();
    }
  });
});
