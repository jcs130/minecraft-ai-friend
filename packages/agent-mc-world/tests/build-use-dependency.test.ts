import { beforeEach, expect, it, vi } from 'vitest';
import { methodHarness } from './method-harness.ts';
import { SkillBlocked } from '../core/skill-context.ts';
import type { SkillCall } from '../core/skills.ts';

const skills = vi.hoisted(() => ({ craft: vi.fn(), build: vi.fn(), use: vi.fn() }));
vi.mock('../core/skills-craft.ts', async original => ({
  ...await original<typeof import('../core/skills-craft.ts')>(), skillCraft: skills.craft,
}));
vi.mock('../core/skills-build.ts', async original => ({
  ...await original<typeof import('../core/skills-build.ts')>(), skillBuild: skills.build,
}));
vi.mock('../core/skills-interact.ts', async original => ({
  ...await original<typeof import('../core/skills-interact.ts')>(), skillUse: skills.use,
}));

beforeEach(() => {
  vi.resetAllMocks();
  skills.craft.mockRejectedValue(new SkillBlocked('fixture craft: no inventory space'));
  skills.build.mockRejectedValue(new SkillBlocked('fixture build: refused'));
  skills.use.mockResolvedValue('fixture use');
});

const build: SkillCall = { skill: 'build', material: 'chest', shape: 'line', anchors: [[1, 64, 0], [2, 64, 0]] };
const use: SkillCall = { skill: 'use', at: [2, 64, 0] };

async function submit(steps: SkillCall[]) {
  const r = methodHarness();
  try {
    const stack = { name: 'oak_planks', type: r.bot.registry.itemsByName.oak_planks.id, count: 8, slot: 36 };
    r.bot.inventory.slots[36] = stack as never;
    r.bot.inventory.items = () => [stack] as never;
    Object.assign(r.bot, { recipesAll: () => [] });
    r.set(0, 64, 1, 'crafting_table');
    r.bot.findBlocks = () => [r.bot.entity.position.floored().offset(0, 0, 1)] as never;
    const queue = r.exec.submitDetailed([...steps, { skill: 'chat', text: 'done with fixture' }], 'append');
    expect(queue.accepted, JSON.stringify(queue)).toBe(true);
    await vi.waitFor(() => expect(r.said, r.host.events.map(event => event.text).join('\n')).toContain('done with fixture'));
    return r.host.events.map(event => String(event.text)).join('\n');
  } finally { r.close(); }
}

it('skips use of the same cell when the earlier build is skipped after a failed craft', async () => {
  const output = await submit([{ skill: 'craft', item: 'chest', count: 1 }, { ...build, needs: [1] }, use]);
  expect(skills.build).not.toHaveBeenCalled();
  expect(skills.use).not.toHaveBeenCalled();
  expect(output).toContain('第 2 步没有在同一格完成建造');
  expect(output).toContain('卡在第 1 步');
});

it('blocks use after a directly failed build, but allows a different cell and explicit independent use', async () => {
  const unrelated: SkillCall = { ...use, at: [-1, 64, 0] };
  const override: SkillCall = { ...use, needs: [] };
  await submit([build, use, unrelated, override]);
  expect(skills.build).toHaveBeenCalledTimes(1);
  expect(skills.use.mock.calls.map(([, call]) => call.at)).toEqual([unrelated.at, override.at]);
});
