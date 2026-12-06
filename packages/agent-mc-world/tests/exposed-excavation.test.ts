import { ChestBook } from '../core/chests.ts';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { expect, it, vi } from 'vitest';
import type { BlueprintConflict } from '../core/blueprint-plan.ts';
import { observedBlock } from '../core/perception-sight.ts';
import { SkillBlocked, type SkillContext } from '../core/skill-context.ts';
import { clearBlueprintConflicts } from '../core/skills-build.ts';
import { skillExcavate, skillTunnel } from '../core/skills-dig.ts';
import { methodHarness } from './method-harness.ts';

vi.mock('../core/travel.ts', async original => ({
  ...await original<typeof import('../core/travel.ts')>(),
  gotoGoal: async (bot: Bot, goal: { x: number; y: number; z: number }) => {
    const probe = (bot as Bot & { planFixtureApproach?: () => void }).planFixtureApproach;
    probe?.();
    bot.entity.position = new Vec3(goal.x + 0.5, goal.y, goal.z + 0.5);
  },
}));

function excavationRig() {
  const r = methodHarness('1.21.1');
  r.bot.physicsEnabled = false;
  const dug: number[][] = [];
  const bot = r.bot as unknown as Bot;
  Object.assign(bot, {
    canDigBlock: () => true,
    digTime: () => 40,
    dig: vi.fn(async (block: NonNullable<ReturnType<Bot['blockAt']>>) => {
      const { x, y, z } = block.position;
      expect(observedBlock(bot, block.position)).toBe(true);
      dug.push([x, y, z]);
      r.set(x, y, z, 'air');
    }),
  });
  const partial = vi.fn();
  const ctx = { aborted: () => false, escape: { active: false }, noLight: true, partial } as SkillContext;
  return { ...r, bot, dug, ctx, partial };
}

it('returns to a missed high cell after mining the visible lip but leaves the far side of an out-of-plan wall alone', async () => {
  const r = excavationRig();
  try {
    for (const [x, y, z] of [[1, 66, 0], [2, 67, 0], [2, 65, 1], [2, 66, 1], [2, 67, 1],
      [1, 65, 1], [1, 66, 1], [1, 67, 1], [1, 65, 2], [1, 66, 2], [1, 67, 2]]) {
      r.set(x, y, z, 'dirt');
    }
    const upper = new Vec3(2, 67, 0);
    expect(observedBlock(r.bot, upper)).toBe(false);
    expect(observedBlock(r.bot, new Vec3(1, 66, 0))).toBe(true);
    const receipt = await skillExcavate(r.bot, { skill: 'excavate', shape: 'box', anchors: [[1, 66, 0], [2, 67, 0]] }, r.ctx);
    expect(receipt).toContain('挖开了 2/2 块');
    expect(r.dug).toEqual([[1, 66, 0], [2, 67, 0]]);
    expect(r.partial).not.toHaveBeenCalled();
    expect(r.bot.blockAt(new Vec3(1, 66, 1))?.name).toBe('dirt');
  } finally { r.close(); }
});

it('resumes only previously approved blueprint conflicts revealed by another clearing row', async () => {
  const r = excavationRig();
  const conflicts: BlueprintConflict[] = [[1, 66, 0], [2, 67, 0]].map(raw => {
    const pos = raw as [number, number, number];
    return { pos, local: pos, actual: 'dirt', expect: 'air', kind: 'should-be-air' };
  });
  try {
    for (const { pos } of conflicts) r.set(...pos, 'dirt');
    const goto = vi.fn(async () => { r.bot.entity.position = new Vec3(3.5, 67, 0.5); });
    Object.assign(r.bot.pathfinder, { movements: { canDig: true, scafoldingBlocks: [] }, goto });
    expect(observedBlock(r.bot, new Vec3(2, 67, 0))).toBe(false);
    const notes: string[] = [];
    await clearBlueprintConflicts(r.bot, conflicts, r.ctx, notes);
    expect(goto).not.toHaveBeenCalled();
    expect(r.dug).toEqual([[1, 66, 0], [2, 67, 0]]);
    expect(r.partial).not.toHaveBeenCalled();
  } finally { r.close(); }
});

it('opens the visible upper face of a descending passage before trying its previously hidden foot cell', async () => {
  const r = excavationRig();
  try {
    r.set(1, 63, 0, 'dirt');
    r.set(1, 64, 0, 'dirt');
    expect(observedBlock(r.bot, new Vec3(1, 63, 0))).toBe(false);
    expect(observedBlock(r.bot, new Vec3(1, 64, 0))).toBe(true);
    await expect(skillTunnel(r.bot, { skill: 'tunnel', at: [1, 63, 0] }, r.ctx)).resolves.toContain('挖通了');
    expect(r.dug).toEqual([[1, 64, 0], [1, 63, 0]]);
    expect(r.bot.entity.position).toEqual(new Vec3(1.5, 63, 0.5));
  } finally { r.close(); }
});

it('keeps a wholly occluded target blocked and never asks the server to dig it', async () => {
  const r = excavationRig();
  try {
    r.set(1, 66, 0, 'dirt');
    r.set(2, 67, 0, 'dirt');
    const goal = { skill: 'excavate', shape: 'box', anchors: [[2, 67, 0], [2, 67, 0]] } as const;
    const outcome = skillExcavate(r.bot, { ...goal, anchors: [[2, 67, 0], [2, 67, 0]] }, r.ctx);
    await expect(outcome).rejects.toBeInstanceOf(SkillBlocked);
    await expect(outcome).rejects.toMatchObject({ code: 'target-not-visible' });
    expect(r.dug).toEqual([]);
  } finally { r.close(); }
});

it('keeps an occluded target blocked when walk-only navigation cannot reach a visible position', async () => {
  const r = excavationRig();
  const movements = { canDig: true, scafoldingBlocks: [1] };
  const goto = vi.fn(async () => {
    expect(movements.canDig).toBe(false);
    expect(movements.scafoldingBlocks).toEqual([]);
    throw new SkillBlocked('no walk-only route');
  });
  const planFixtureApproach = vi.fn();
  Object.assign(r.bot.pathfinder, { movements, goto });
  Object.assign(r.bot, { planFixtureApproach });
  try {
    r.set(1, 66, 0, 'dirt');
    r.set(2, 67, 0, 'dirt');
    await expect(skillExcavate(r.bot, { skill: 'excavate', shape: 'box',
      anchors: [[2, 67, 0], [2, 67, 0]] }, r.ctx)).rejects.toMatchObject({ code: 'target-not-visible' });
    expect(goto).toHaveBeenCalledOnce();
    expect(planFixtureApproach).not.toHaveBeenCalled();
    expect(r.dug).toEqual([]);
    expect(r.bot.blockAt(new Vec3(1, 66, 0))?.name).toBe('dirt');
    expect(movements).toEqual({ canDig: true, scafoldingBlocks: [1] });
  } finally { r.close(); }
});

it('leaves the body available after two failed approaches to a visible wall instead of trying each block', async () => {
  const r = excavationRig();
  const planFixtureApproach = vi.fn(() => { throw new SkillBlocked('fixture path stalled'); });
  Object.assign(r.bot, { canDigBlock: () => false, planFixtureApproach });
  try {
    for (let z = -3; z <= 3; z++) r.set(6, 64, z, 'dirt');
    await expect(skillExcavate(r.bot, { skill: 'excavate', shape: 'box',
      anchors: [[6, 64, -3], [6, 64, 3]] }, r.ctx)).rejects.toThrow('连续 2 次接近仍没有挖成');
    expect(planFixtureApproach).toHaveBeenCalledTimes(2);
    expect(r.dug).toEqual([]);
  } finally { r.close(); }
});


it.each([true, false])('retires old stock only after explicit removal is visible (removed=%s)', async removed => {
  const r = excavationRig();
  const at = new Vec3(1, 66, 0);
  const retire = vi.fn();
  const book = new ChestBook(null).forRealm('here', undefined, undefined, retire);
  r.ctx.chests = book;
  try {
    r.set(1, 66, 0, 'chest');
    book.remember('overworld', at, [{ name:'coal', count:7 }], 1, 27, 'chest');
    if (!removed) r.bot.dig = vi.fn(async () => undefined);
    const result = skillExcavate(r.bot, {skill:'excavate', shape:'box', anchors:[[1,66,0],[1,66,0]],storage:'remove'}, r.ctx);
    if (removed) {
      expect(await result).toMatch(/净增尚未覆盖 .*×7.*新址/);
      expect(retire).toHaveBeenCalledTimes(1);
      expect(book.get('overworld',at)).toBeUndefined();
    } else {
      await expect(result).rejects.toThrow(/未能在原世界确认/);
      expect(retire).not.toHaveBeenCalled();
      expect(book.get('overworld',at)?.items[0].count).toBe(7);
    }
  } finally { r.close(); }
});
