import { createRequire } from 'node:module';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { expect, it, vi } from 'vitest';
import { useOnce } from '../core/skills-interact.ts';
import { skillBuild, skillBuildBlueprint } from '../core/skills-build.ts';
import { parseSteps } from '../core/skills.ts';
import { SkillBlocked, type SkillContext } from '../core/skill-context.ts';

const req = createRequire(createRequire(import.meta.url).resolve('mineflayer'));
const registry = req('prismarine-registry')('1.21.1');
const Item = req('prismarine-item')(registry);
const Block = req('prismarine-block')(registry);

it.each(['air', 'cave_air', 'void_air', 'water', 'lava'])('reports the actual %s target before full-bag hand preparation', async name => {
  const slots = Array.from({ length: 46 }, (_, slot) => {
    if (slot < 9 || slot > 44) return null;
    const item = new Item(registry.itemsByName.stone_pickaxe.id, 1);
    item.slot = slot;
    return item;
  });
  const bot = {
    registry, entity: { position: new Vec3(1.5, 64, .5) }, game: { dimension: 'overworld' },
    heldItem: slots[36], inventory: { slots, items: () => slots.slice(9, 45), selectedItem: null },
    blockAt: (position: Vec3) => {
      const kind = position.y < 64 ? 'stone' : name;
      const block = Block.fromStateId(registry.blocksByName[kind].minStateId, 0);
      block.position = position.clone();
      return block;
    },
    equip: vi.fn(), unequip: vi.fn(), activateBlock: vi.fn(), activateItem: vi.fn(),
  };
  await expect(useOnce(bot as unknown as Bot, { skill: 'use', at: [1, 64, 0] },
    { aborted: () => false } as never)).rejects.toThrow('右键它不产生任何动作');
  expect(bot.equip).not.toHaveBeenCalled();
  expect(bot.unequip).not.toHaveBeenCalled();
  expect(bot.activateBlock).not.toHaveBeenCalled();
  expect(bot.activateItem).not.toHaveBeenCalled();
  expect(bot.heldItem).toBe(slots[36]);
});

const target = new Vec3(1, 64, 0);
const at: [number, number, number] = [target.x, target.y, target.z];
const ctx = { aborted: () => false } as SkillContext;

function placementRig(acknowledged = true) {
  const item = new Item(registry.itemsByName.torch.id, 2);
  let placed = false;
  const placeBlock = vi.fn(async (reference: {position: Vec3}, face: Vec3) => {
    expect(reference.position.plus(face)).toEqual(target);
    if (acknowledged) placed = true;
  });
  const bot = {
    registry, entity: { position: new Vec3(.5, 64, .5), width: .6, height: 1.8 },
    game: { dimension: 'overworld' }, entities: {}, heldItem: item,
    inventory: { items: () => [item], slots: [item] },
    blockAt: (p: Vec3) => {
      const name = p.y < 64 ? 'jungle_leaves' : placed && p.equals(target) ? 'torch' : 'air';
      const block = Block.fromStateId(registry.blocksByName[name].minStateId, 0);
      block.position = p;
      return block;
    },
    equip: vi.fn(), activateBlock: vi.fn(), activateItem: vi.fn(), placeBlock, setControlState: vi.fn(),
  };
  return { bot: bot as unknown as Bot, placeBlock };
}

it.each([false, true])('returns a separate, parseable placement step after clicking air (explicit item %s)', async explicit => {
  const { bot, placeBlock } = placementRig();
  const call = { skill: 'use' as const, at, face: 'up' as const, ...(explicit ? {item: 'torch'} : {}) };
  const failure = await useOnce(bot, call, ctx).catch(error => error);
  expect(failure).toBeInstanceOf(SkillBlocked);
  const step = { skill: 'build' as const, material: 'torch', anchors: [at] };
  expect(failure.decision.continue_when).toContain(JSON.stringify(step));
  expect(failure.decision.next_safe_read).toEqual({ tool: 'mc_help', arguments: { skill: 'build' } });
  expect(failure.scene.join(' ')).toContain('丛林树叶');
  expect(parseSteps([step])).toMatchObject({ steps: [step] });
  expect(bot.activateBlock).not.toHaveBeenCalled();
  expect(bot.activateItem).not.toHaveBeenCalled();
  expect(placeBlock).not.toHaveBeenCalled();
  await expect(skillBuild(bot, step, ctx)).resolves.toContain('放下了');
  expect(placeBlock).toHaveBeenCalledTimes(1);
  expect(bot.blockAt(target)?.name).toBe('torch');
});

it('keeps a native dispatch with an unchanged placement cell unconfirmed', async () => {
  const { bot, placeBlock } = placementRig(false);
  await expect(skillBuild(bot, {skill: 'build', material: 'torch', anchors: [at]}, ctx))
    .rejects.toThrow('未确认放置成功');
  expect(placeBlock).toHaveBeenCalledTimes(1);
  expect(bot.blockAt(target)?.name).toBe('air');
});

it('withholds hidden cells and the placement correction when the clicked air is occluded', async () => {
  const { bot, placeBlock } = placementRig();
  const read = bot.blockAt;
  bot.blockAt = p => {
    if (p.x !== 1) return read(p);
    const wall = Block.fromStateId(registry.blocksByName.stone.minStateId, 0);
    wall.position = p;
    return wall;
  };
  await expect(useOnce(bot, {skill: 'use', item: 'torch', at: [2, 64, 0]}, ctx))
    .rejects.toMatchObject({code: 'target-not-visible', scene: []});
  expect(placeBlock).not.toHaveBeenCalled();
});

it('returns the material and shape contracts for an unregistered blueprint without changing the world', async () => {
  const { bot, placeBlock } = placementRig();
  await expect(skillBuildBlueprint(bot, {skill: 'build', blueprint: 'box', at}, ctx))
    .rejects.toMatchObject({decision: {continue_when: expect.stringContaining('material'),
      next_safe_read: {tool: 'mc_help', arguments: {skill: 'build'}}}, scene: expect.arrayContaining([expect.stringContaining('两个对角坐标')])});
  expect(placeBlock).not.toHaveBeenCalled();
});
