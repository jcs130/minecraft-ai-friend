import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { expect, it, vi } from 'vitest';
import { SkillBlocked, type SkillContext } from '../core/skill-context.ts';
import { skillTunnel } from '../core/skills-dig.ts';
import { methodHarness } from './method-harness.ts';

vi.mock('../core/travel.ts', async original => ({
  ...await original<typeof import('../core/travel.ts')>(),
  gotoGoal: async (bot: Bot, goal: Vec3) => {
    bot.entity.position = new Vec3(goal.x + .5, goal.y, goal.z + .5);
  },
}));

function descent() {
  const r = methodHarness('1.21.1');
  r.bot.physicsEnabled = false;
  const progress = vi.fn((done: number, total: number) => {
    // Bound the old loop even when every pathfinder call resolves immediately.
    if (done > total) throw new Error('tunnel progress exceeded its route');
  });
  const ctx = { aborted: () => false, escape: { active: false }, noLight: true, progress } as unknown as SkillContext;
  const run = (y: number) => skillTunnel(r.bot as unknown as Bot, { skill: 'tunnel', at: [0, y, 3], until: [] }, ctx);
  return { ...r, progress, run };
}

it('blocks a three-step descent before a level detour would create an in-place vertical step', async () => {
  const r = descent();
  try {
    // There is a walkable surface at y=64, but the intended stairs have no support.
    r.set(0, 62, 1, 'air');
    r.set(0, 62, 2, 'air');
    const result = r.run(61);
    await expect(result).rejects.toBeInstanceOf(SkillBlocked);
    await expect(result).rejects.toMatchObject({
      message: expect.stringMatching(/前面 \(0, 63, 1\) 脚下悬空.*45°/),
      decision: { completed: 0, remaining: 3 },
    });
    expect(r.progress).not.toHaveBeenCalled();
    expect(r.bot.entity.position).toEqual(new Vec3(.5, 64, .5));
  } finally { r.close(); }
});

it('preserves two confirmed steps when a second gap would leave only a shaft at the destination', async () => {
  const r = descent();
  try {
    r.set(0, 62, 1, 'air');
    r.set(0, 63, 2, 'air');
    r.set(0, 61, 3, 'air');
    await expect(r.run(62)).rejects.toMatchObject({
      message: expect.stringContaining('前面 (0, 62, 3) 脚下悬空'),
      decision: { completed: 2, remaining: 1 },
    });
    expect(r.progress.mock.calls).toEqual([[1, 3], [2, 3]]);
    expect(r.bot.entity.position).toEqual(new Vec3(.5, 63, 2.5));
  } finally { r.close(); }
});

it.each([true, false])('finishes supported 45° stairs with or without a feasible level detour (detour=%s)', async detour => {
  const r = descent();
  try {
    if (detour) r.set(0, 62, 1, 'air');
    const targetY = detour ? 62 : 61;
    for (let z = 1; z <= 3; z++) {
      for (let y = 63; y >= targetY + 3 - z; y--) r.set(0, y, z, 'air');
    }
    await expect(r.run(targetY)).resolves.toContain('挖通了');
    expect(r.progress.mock.calls).toEqual([[1, 3], [2, 3], [3, 3]]);
    expect(r.bot.entity.position).toEqual(new Vec3(.5, targetY, 3.5));
  } finally { r.close(); }
});
