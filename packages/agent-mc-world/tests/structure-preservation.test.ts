import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { expect, it, vi } from 'vitest';
import { dimensionOf } from '../core/cell-facts.ts';
import { structureProtectionEvidence } from '../core/navigation-stewardship.ts';
import { configureObservationPolicy } from '../core/perception-sight.ts';
import type { SkillContext } from '../core/skill-context.ts';
import { skillExcavate, skillTunnel } from '../core/skills-dig.ts';
import { WorksBook } from '../core/works.ts';
import { methodHarness } from './method-harness.ts';

function fixture() {
  const world = methodHarness('1.21.1');
  const bot = world.bot as unknown as Bot;
  const dig = vi.fn(async (block: NonNullable<ReturnType<Bot['blockAt']>>) => {
    const { x, y, z } = block.position;
    world.set(x, y, z, 'air');
  });
  Object.assign(bot, { physicsEnabled: false, canDigBlock: () => true, digTime: () => 20, dig });
  const ctx = { aborted: () => false, noLight: true, works: new WorksBook(null) } as SkillContext;
  return { ...world, bot, ctx, dig };
}

it('shows only visible structural evidence, even with mineral vision deliberately enabled', () => {
  const h = fixture();
  try {
    configureObservationPolicy(h.bot, () => ({ mineralVision: true }));
    for (let y = 63; y <= 67; y++) for (let z = -1; z <= 1; z++) h.set(1, y, z, 'stone');
    h.set(2, 64, 0, 'oak_planks');
    expect(structureProtectionEvidence(h.bot, h.bot.blockAt(new Vec3(2, 64, 0))!)).toBeNull();
  } finally { h.close(); }
});

it('preserves unverified construction during a tight excavation and does not treat a matching plan ledger as permission', async () => {
  const h = fixture();
  try {
    h.set(1, 64, 0, 'oak_planks');
    h.ctx.works?.note(dimensionOf(h.bot), 1, 64, 0, { kind: 'blueprint', block: 'oak_planks', site: 'fixture' });
    const call: Parameters<typeof skillExcavate>[1] = { skill: 'excavate', shape: 'box', anchors: [[1, 64, 0], [1, 64, 0]] };
    await expect(skillExcavate(h.bot, { ...call, dryRun: true }, h.ctx))
      .resolves.toContain('来源未核实');
    await expect(skillExcavate(h.bot, call, h.ctx)).rejects.toMatchObject({ code: 'protection-denied' });
    expect(h.dig).not.toHaveBeenCalled();
  } finally { h.close(); }
});

it('keeps stone under a visible rail and still allows regular exposed mining next to it', async () => {
  const h = fixture();
  try {
    h.set(1, 64, 0, 'stone');
    h.set(1, 65, 0, 'rail');
    await expect(skillTunnel(h.bot, { skill: 'tunnel', at: [1, 64, 0] }, h.ctx))
      .rejects.toMatchObject({ code: 'protection-denied' });
    expect(h.dig).not.toHaveBeenCalled();
    h.set(1, 64, 1, 'dirt');
    await expect(skillExcavate(h.bot, { skill: 'excavate', shape: 'box', anchors: [[1, 64, 1], [1, 64, 1]] }, h.ctx))
      .resolves.toContain('挖开了 1/1 块');
    expect(h.dig).toHaveBeenCalledOnce();
    expect(h.bot.blockAt(new Vec3(1, 64, 0))?.name).toBe('stone');
  } finally { h.close(); }
});
