import type { Bot } from 'mineflayer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { acceptBlueprint } from '../core/blueprint-plan.ts';
import type { BlueprintSite, SkillContext } from '../core/skill-context.ts';
import { auditBuiltStructureSite, skillBuildBlueprint, skillLevelSite } from '../core/skills-build.ts';
import { methodHarness } from './method-harness.ts';

const close: Array<() => void> = [];
afterEach(() => { for (const dispose of close.splice(0)) dispose(); });

function yard(mode: 'new' | 'retrofit' = 'new') {
  const rig = methodHarness('1.21.1');
  close.push(rig.close);
  rig.bot.physicsEnabled = false;
  rig.bot.entity.position.set(.5, 65, .5);
  const desk = acceptBlueprint({
    key: 'hut', site_mode: mode, size_xyz: [3, 3, 3], axis_order: 'YZX',
    palette: ['minecraft:oak_planks', 'minecraft:structure_void'],
    layers: [0, 1, 1].map(id => Array.from({ length: 3 }, () => [id, id, id])),
  });
  if (!desk.ok || !desk.blueprint || !desk.plan) throw new Error(JSON.stringify(desk.failures));
  const site: BlueprintSite = {
    key: 'hut', name: 'Hut', anchor: [1, 64, 1], startedAt: 1,
    blueprint: desk.blueprint, plan: desk.plan, cursor: desk.plan.steps.length,
    residentialGrade: { min: [0, 61, 0], max: [4, 85, 4], groundBlockY: 64, standingY: 65 },
  };
  const ctx = {
    aborted: () => false, signal: new AbortController().signal, intended: new Set<string>(),
    escape: { active: false }, noLight: true,
    blueprints: () => ({
      get: () => site, keys: () => ['hut'], activeKey: () => 'hut',
      progress: vi.fn(), bind: vi.fn(), stored: () => ({}),
    }),
  } as unknown as SkillContext;
  for (let x = -1; x <= 5; x++) for (let z = -1; z <= 5; z++) {
    rig.set(x, 64, z, x >= 1 && x <= 3 && z >= 1 && z <= 3 ? 'oak_planks' : 'grass_block');
  }
  const dig = vi.fn(async (b: { position: { x: number; y: number; z: number } }) => {
    rig.set(b.position.x, b.position.y, b.position.z, 'air');
  });
  const placeBlock = vi.fn();
  const bot = Object.assign(rig.bot, {
    dig, placeBlock, digTime: () => 50, canDigBlock: () => true,
  }) as unknown as Bot;
  const audit = () => auditBuiltStructureSite(bot, site, site.anchor!, ctx);
  const level = (dryRun = true) => skillLevelSite(bot, { skill: 'level', blueprint: 'hut', dryRun }, ctx);
  return { ...rig, bot, ctx, site, dig, placeBlock, audit, level };
}

describe('residential yard and foundation heights', () => {
  it('leaves flush grass untouched in preview, level and automatic completion', async () => {
    const r = yard();
    expect(r.audit().perimeterClutter).toEqual([]);
    expect(await r.level()).toContain('目标地面层 y=64，地板托底 y=63');
    expect(await r.level(false)).toContain('没有改动方块');
    const receipt = await skillBuildBlueprint(r.bot, { skill: 'build', blueprint: 'hut' }, r.ctx);
    expect(receipt).toContain('基本平整');
    expect(r.dig).not.toHaveBeenCalled();
    expect(r.placeBlock).not.toHaveBeenCalled();
  });

  it('counts yard holes at floor height and foundation gaps one below, clipping the ring to the plot', async () => {
    const r = yard();
    r.set(1, 63, 1, 'air');
    r.set(0, 64, 1, 'air');
    r.set(0, 64, 2, 'air');
    r.set(0, 63, 2, 'air');
    r.set(4, 65, 2, 'dirt');
    r.set(-1, 64, 1, 'air');
    r.set(5, 65, 1, 'dirt');
    const audit = r.audit();
    expect(audit.foundationUnsupported).toEqual([{ x: 1, y: 63, z: 1 }]);
    expect(audit.shallowPits).toEqual([{ x: 0, y: 64, z: 1 }]);
    expect(audit.deepPits).toEqual([{ x: 0, y: 64, z: 2 }]);
    expect(audit.perimeterClutter.map(c => c.cell)).toEqual([{ x: 4, y: 65, z: 2 }]);
    const report = await r.level();
    expect(report).toContain('共需填方 4 格');
    expect(report).toContain('需削平凸起/杂块 1 格');
  });

  it('automatically removes a real bump, leaving the lawn and the adjacent plot alone', async () => {
    const r = yard();
    r.set(0, 65, 2, 'dirt');
    r.set(-1, 65, 2, 'dirt');
    const receipt = await skillBuildBlueprint(r.bot, { skill: 'build', blueprint: 'hut' }, r.ctx);
    expect(receipt).toContain('完工后已自动整平场地');
    expect(r.dig).toHaveBeenCalledTimes(1);
    expect(r.dig.mock.calls[0]?.[0].position).toMatchObject({ x: 0, y: 65, z: 2 });
    expect(r.audit().perimeterClutter).toEqual([]);
  });

  it('does not schedule fill or removal outside the vertical grant', async () => {
    const r = yard();
    r.site.residentialGrade = { min: [0, 64, 0], max: [4, 66, 4], groundBlockY: 64, standingY: 65 };
    r.set(1, 63, 1, 'air');
    r.set(0, 64, 1, 'air');
    r.set(0, 63, 1, 'air');
    r.set(0, 67, 2, 'dirt');
    expect(r.audit().foundationUnsupported).toEqual([]);
    const report = await r.level();
    expect(report).toContain('共需填方 1 格');
    expect(report).not.toContain('需削平');
  });

  it('keeps the established height on ordinary servers, retrofits and raised platforms', async () => {
    const plain = yard();
    delete plain.site.residentialGrade;
    expect(await plain.level()).toContain('目标地面层 y=63');
    expect(plain.audit().perimeterClutter.length).toBeGreaterThan(0);
    expect(await yard('retrofit').level()).toContain('目标地面层 y=63');
    const raised = yard();
    raised.site.anchor = [1, 67, 1];
    expect(await raised.level()).toContain('目标地面层 y=66');
    const malformed = yard();
    malformed.site.residentialGrade!.standingY = 66;
    expect(await malformed.level()).toContain('目标地面层 y=63');
  });
});
