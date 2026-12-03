import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { expect, it, vi } from 'vitest';
import { skillBuild } from '../core/skills-build.ts';
import { skillSmelt } from '../core/skills-container.ts';
import { SkillBlocked, type SkillContext } from '../core/skill-context.ts';
import { MINECRAFT_TOOL_DECLS } from '../core/world-declarations.ts';

vi.mock('../core/travel.ts', async original => ({
  ...await original<typeof import('../core/travel.ts')>(),
  gotoGoal: vi.fn(async () => undefined),
  reachCell: vi.fn(async () => undefined),
}));

const require = createRequire(createRequire(import.meta.url).resolve('mineflayer'));
const registry = require('prismarine-registry')('1.21.1');
const Block = require('prismarine-block')(registry);

function makeBot(items: { name: string; count: number }[], blockMap: Map<string, string>) {
  const at = (p: Vec3) => {
    const key = `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
    const name = blockMap.get(key) ?? 'air';
    const b = Block.fromProperties(registry.blocksByName[name].id, {});
    b.position = p.floored();
    return b;
  };
  const invItems = items.map(({ name, count }) => ({
    name,
    type: registry.itemsByName[name].id,
    count,
  }));
  const bot = Object.assign(new EventEmitter(), {
    registry,
    entity: { id: 1, position: new Vec3(0.5, 100, 0.5), onGround: true, height: 1.8, width: 0.6 },
    game: { dimension: 'overworld' },
    inventory: { items: () => invItems },
    blockAt: at,
    world: { getBlock: at },
    findBlocks: ({ matching, maxDistance, count }: { matching: (b: unknown) => boolean; maxDistance: number; count: number }) => {
      const out: Vec3[] = [];
      for (const [k, name] of blockMap.entries()) {
        const [x, y, z] = k.split(',').map(Number);
        const pos = new Vec3(x, y, z);
        if (pos.distanceTo(new Vec3(0.5, 100, 0.5)) > maxDistance) continue;
        if (matching({ name })) {
          out.push(pos);
          if (out.length >= count) break;
        }
      }
      return out;
    },
  }) as unknown as Bot;
  const ctx = { aborted: () => false, taskId: 1, partial: vi.fn(), clock: () => '14:20:00' } as unknown as SkillContext;
  return { bot, ctx };
}

it('includes compact occupant summary inline when skillBuild finds all target cells non-empty', async () => {
  const blocks = new Map<string, string>([
    ['-803,107,103', 'deepslate'],
    ['-804,107,103', 'cobblestone'],
  ]);
  const { bot, ctx } = makeBot([{ name: 'cobblestone', count: 16 }], blocks);
  const err = await skillBuild(bot, {
    skill: 'build',
    material: 'cobblestone',
    shape: 'line',
    anchors: [[-803, 107, 103], [-804, 107, 103]],
  }, ctx).catch(e => e);

  expect(err).toBeInstanceOf(SkillBlocked);
  expect((err as SkillBlocked).message).toContain('占格:');
  expect((err as SkillBlocked).message).toContain('(-803, 107, 103)');
  expect((err as SkillBlocked).message).toContain('读于 14:20:00');
});

it('lists alternative furnace fuels in inventory when skillSmelt lacks requested fuel', async () => {
  const { bot, ctx } = makeBot([
    { name: 'cobblestone', count: 16 },
    { name: 'coal_block', count: 4 },
    { name: 'oak_planks', count: 12 },
  ], new Map());
  const err = await skillSmelt(bot, 'cobblestone', 8, 'coal', ctx).catch(e => e);

  expect(err).toBeInstanceOf(SkillBlocked);
  expect((err as SkillBlocked).message).toContain('包里没有煤炭');
  expect((err as SkillBlocked).message).toContain('包里另有可用燃料:');
  expect((err as SkillBlocked).message).toContain('oak_planks');
  expect((err as SkillBlocked).message).toContain('coal_block');
});

it('surfaces nearby furnace coordinates or auto-find guidance when pinAt is not a furnace', async () => {
  const blocksWithFurnace = new Map<string, string>([
    ['-1,100,0', 'torch'],
    ['2,100,1', 'furnace'],
  ]);
  const r1 = makeBot([{ name: 'cobblestone', count: 8 }, { name: 'coal', count: 4 }], blocksWithFurnace);
  const err1 = await skillSmelt(r1.bot, 'cobblestone', 8, 'coal', r1.ctx, [-1, 100, 0]).catch(e => e);
  expect(err1).toBeInstanceOf(SkillBlocked);
  expect((err1 as SkillBlocked).message).toContain('不是炉子');
  expect((err1 as SkillBlocked).message).toContain('附近炉子:(2, 100, 1)');

  const blocksWithoutFurnace = new Map<string, string>([['-1,100,0', 'torch']]);
  const r2 = makeBot([{ name: 'cobblestone', count: 8 }, { name: 'coal', count: 4 }], blocksWithoutFurnace);
  const err2 = await skillSmelt(r2.bot, 'cobblestone', 8, 'coal', r2.ctx, [-1, 100, 0]).catch(e => e);
  expect(err2).toBeInstanceOf(SkillBlocked);
  expect((err2 as SkillBlocked).message).toContain('可省略at自动找/放');
});

it('marks mc_observe with snapshot tag so host handoff notes retain only the latest spatial read', () => {
  const decl = MINECRAFT_TOOL_DECLS.find(t => t.name === 'mc_observe');
  expect(decl).toBeDefined();
  expect(decl?.tags).toContain('read');
  expect(decl?.tags).toContain('snapshot');
});
