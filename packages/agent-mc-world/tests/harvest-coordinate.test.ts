import { createRequire } from 'node:module';
import type { Bot } from 'mineflayer';
import pathfinder from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { describe, expect, it, vi } from 'vitest';
import { assertExactCollectTarget, collectVisible, skillCollect } from '../core/skills-gather.ts';
import { structureProtectionNote } from '../core/navigation-stewardship.ts';
import { skillHarvest } from '../core/skills-harvest.ts';
import { cropAgeAt } from '../core/terrain.ts';
import { diagText } from '../core/travel.ts';
import type { SkillContext } from '../core/skill-context.ts';
import { installPartialBlockStartRepair } from '../core/pathfinder-start.ts';
import { installPathfinderPerf } from '../core/pathfinder-perf.ts';
import { methodHarness } from './method-harness.ts';

const req = createRequire(createRequire(import.meta.url).resolve('mineflayer'));
const registry = req('prismarine-registry')('1.20.6');
const Block = req('prismarine-block')(registry);

describe('exact crop cells at the Mineflayer boundary', () => {
  it('distinguishes a wrong harvest target and local preservation from a denied container interaction',()=>{
    const h=methodHarness('1.21.11'), at={x:2,y:64,z:0};
    try {
      h.set(2,64,0,'chest');
      const bot=h.bot as unknown as Bot;
      Object.assign(bot,{canSeeBlock:()=>true});
      const mine=()=>assertExactCollectTarget(bot,at,'cobblestone');
      expect(mine).toThrow(/指定采集 cobblestone.*实际是 chest.*未尝试打开容器.*take/);
      expect(mine).not.toThrow(/需要 cobblestone/);
      expect(structureProtectionNote({at,name:'barrel',role:'material'}))
        .toMatch(/本地容器保护.*未测试开箱权限，归属未知/);
    } finally { h.close(); }
  });
  it.each([false, true])('accepts plain crop coordinates and checks past the first block for walls (%s)', blocked => {
    const at = {x:-8,y:64,z:13};
    const wheat = {name:'wheat',boundingBox:'empty',position:new Vec3(at.x,at.y,at.z),getProperties:()=>({age:'7'})};
    const bot = {
      entity:{position:new Vec3(-8,64,10),eyeHeight:1.62},
      blockAt(p: Vec3) { return p.floored().equals(wheat.position) ? wheat : null; },
      canSeeBlock:()=>false,
      world:{raycast:(_eye: Vec3, _direction: Vec3, distance: number) =>
        blocked && distance >= 2 ? {name:'stone',position:new Vec3(-8,65,12)} : null},
    };
    expect(cropAgeAt(bot,at)).toEqual({value:7,max:7});
    expect(collectVisible(bot as never,at)).toBe(!blocked);
  });

  it('reports occlusion/distance cleanly for exact harvest cells instead of suggesting direction search', async () => {
    const at = { x: -8, y: 64, z: 20 };
    const wheat = Block.fromProperties(registry.blocksByName.wheat.id, { age: 7 });
    wheat.position = new Vec3(at.x, at.y, at.z);
    const bot = {
      registry,
      entity: { position: new Vec3(-8, 64, 10), eyeHeight: 1.62 },
      inventory: { items: () => [] },
      blockAt: (p: Vec3) => (p.floored().equals(wheat.position) ? wheat : null),
      findBlocks: () => [],
      canSeeBlock: () => false,
      world: { raycast: () => ({ name: 'stone', position: new Vec3(-8, 65, 14) }) },
    };
    const err = await skillCollect(bot as never, 'wheat', 1, { aborted: () => false } as never, false, true, undefined, at).catch(e => e);
    expect(err.message).toContain('视线被遮挡');
    expect(err.message).not.toContain('direction');
    await expect(skillHarvest(bot as never, { skill: 'harvest', block: 'carrots', at: [at.x, at.y, at.z], replant: true },
      { aborted: () => false } as SkillContext)).rejects.toMatchObject({ code: 'target-not-visible' });
    expect(diagText({ kind: 'noStand' })).toContain('只需水平接近时用二维 [x, z]');
    expect(diagText({ kind: 'noSupport', at: { x: 1, y: 70, z: 2 } })).toContain('先核对实际脚部高度');
  });

  it('tries a close native path to a drop whose item position is inside the partial farmland voxel', async () => {
    vi.useFakeTimers();
    const h = methodHarness('1.21.11');
    const bot = h.bot as unknown as Bot;
    try {
      h.set(2, 63, 0, 'farmland');
      h.set(2, 64, 0, bot.registry.blocksByName.wheat.maxStateId);
      const item = { name: 'wheat', count: 0, type: bot.registry.itemsByName.wheat.id };
      const drop = { id: 2, name: 'item', position: new Vec3(2.6, 63.96, .5), isValid: true, item };
      Object.assign(bot, {
        supportFeature: (name: string) => bot.registry.supportFeature(name),
        isAlive: true, getControlState: (key: string) => h.keys[key],
        canDigBlock: () => true, canSeeBlock: () => true, digTime: () => 1,
        dig: async () => { h.set(2, 64, 0, 'air'); Object.assign(bot.entities, { 2: drop }); },
      });
      Object.assign(bot.world, { raycast: () => null, getBlockStateId: (at: Vec3) => bot.blockAt(at)?.stateId, getColumn: () => ({}) });
      Object.assign(bot.game, { minY: -64, height: 384 });
      bot.inventory.items = () => item.count > 0 ? [item as never] : [];
      pathfinder.pathfinder(bot);
      installPathfinderPerf();
      installPartialBlockStartRepair(bot);
      const orderedRadii: number[] = [];
      bot.on('goal_updated', goal => {
        if (goal instanceof pathfinder.goals.GoalNear) orderedRadii.push(goal.rangeSq);
      });
      // Model only the server pickup receipt. The player position and path
      // progress still come from the actual 1.21.11 physics and pathfinder.
      bot.on('physicsTick', () => {
        if (bot.entities[2] && Math.abs(bot.entity.position.x - drop.position.x) <= .55) {
          item.count++; delete bot.entities[2];
        }
      });
      const result = skillHarvest(bot, { skill: 'harvest', block: 'wheat', at: [2, 64, 0] },
        { aborted: () => false } as SkillContext).catch(error => error);
      await vi.advanceTimersByTimeAsync(9_000);
      expect(await result).toContain('1 个');
      expect(orderedRadii).toEqual([1, 0]);
      expect(bot.entity.position.x).toBeGreaterThan(2);
      expect(item.count).toBe(1);
    } finally { h.close(); vi.useRealTimers(); }
  });
});
