/** Water has no dig operation. Keep site geometry, supply and actual source state separate. */
import type { Bot } from 'mineflayer';
import { type BlueprintConflict } from './blueprint-plan.ts';
import { blockIdOf, normalizeBlockName, type PositionXYZ } from './blueprint.ts';
import { AIR_NAMES, blockAtCell, blockProp, cellText } from './cell-facts.ts';
import type { Cell } from './geometry.ts';
import { clearInteractionRay, currentEyeHeight } from './perception-sight.ts';
import { enterBlueprintBuildScaffold } from './pathfinder-perf.ts';
import { Aborted, SkillBlocked, type SkillContext, type BlueprintSite } from './skill-context.ts';
import { goals, gotoGoalOnce, walkOnlyPath } from './travel.ts';

export function waterDisplacement(c: BlueprintConflict): boolean {
  if (c.kind !== 'wrong-block' || blockIdOf(normalizeBlockName(c.actual)) !== 'minecraft:water') return false;
  // Only known water-displacing solids. Fences, slabs, stairs and other waterloggable
  // cells require drainage, not a speculative replacement or a dig into the pond.
  return displacesWater(c.expect);
}

function displacesWater(state: string): boolean {
  const id = blockIdOf(normalizeBlockName(state));
  return /^minecraft:(?:dirt|farmland|coarse_dirt|grass_block|stone|cobblestone|deepslate|cobbled_deepslate|stone_bricks|bricks|glass|sandstone|clay|mud|\w+_(?:planks|log|wood|concrete|terracotta|stained_glass))$/u.test(id);
}

export function sameObstruction(entry: BlueprintConflict, now: string | null): boolean {
  if (!now) return false;
  const actual = normalizeBlockName(now);
  const id = blockIdOf(actual);
  if (id === 'minecraft:water' || id === 'minecraft:lava' || AIR_NAMES.has(id.slice(10))) return false;
  const seen = normalizeBlockName(entry.actual);
  const wanted = normalizeBlockName(entry.expect);
  if (id !== blockIdOf(seen) || actual === wanted) return false;
  // A geometry conflict may deliberately have the same block id, but never dig
  // a corrected/replaced block on the strength of an earlier survey.
  return id !== blockIdOf(wanted) || (seen.includes('[') && actual === seen);
}

export function checkChannel(bot: Bot, cell: Cell, site: BlueprintSite, anchor: PositionXYZ): void {
  const b = blockAtCell(bot, cell);
  if (!b || !(AIR_NAMES.has(b.name) || b.name === 'water')) {
    throw new SkillBlocked(cellText(cell) + ' 水渠被' + (b?.name ?? '未加载区块') + '占用，先核对并清掉该格，未倒水');
  }
  const floor = blockAtCell(bot, { ...cell, y: cell.y - 1 });
  if (!floor || floor.boundingBox !== 'block') throw new SkillBlocked(cellText(cell) + ' 水渠底部未封住，先补底，未倒水');
  for (const [dx, dz] of [[1,0],[-1,0],[0,1],[0,-1]]) {
    const side = { x: cell.x + dx, y: cell.y, z: cell.z + dz };
    const target = site.blueprint.layers[side.y - anchor[1]]?.[side.z - anchor[2]]?.[side.x - anchor[0]];
    if (!target || !displacesWater(target)) continue;
    const edge = blockAtCell(bot, side);
    if (!edge || edge.boundingBox !== 'block') throw new SkillBlocked(cellText(side) + ' 渠边未封住，先补岸，未倒水');
  }
}

/** A bucket uses the server eye ray, not the use_on block coordinates. */
export function canPourFrom(bot: Bot, floor: Cell, feet: Cell = bot.entity.position): boolean {
  const eye = { x:feet.x, y:feet.y + currentEyeHeight(bot), z:feet.z };
  const top = { x:floor.x + 0.5, y:floor.y + 1.001, z:floor.z + 0.5 };
  return eye.y > top.y && Math.hypot(eye.x-top.x, eye.y-top.y, eye.z-top.z) <= 4.4
    && clearInteractionRay(bot, eye, top);
}

export async function approachPour(bot: Bot, floor: Cell, ctx: SkillContext, siteKey: string): Promise<void> {
  if (canPourFrom(bot, floor)) return;
  class PourReach extends goals.GoalNear {
    override isEnd(node: Parameters<InstanceType<typeof goals.GoalNear>['isEnd']>[0]): boolean {
      if (Math.abs(node.x-floor.x)>4 || Math.abs(node.z-floor.z)>4) return false;
      const below = blockAtCell(bot,{ x:node.x,y:node.y-1,z:node.z });
      return node.y <= floor.y + 3 && below?.name !== 'farmland' && canPourFrom(bot, floor, {x:node.x+0.5,y:node.y,z:node.z+0.5});
    }
  }
  const release = walkOnlyPath(bot);
  try {
    await gotoGoalOnce(bot, new PourReach(floor.x, floor.y, floor.z, 4), ctx, 3000);
  } catch (err) {
    if (err instanceof Aborted) throw err;
  } finally {
    release();
  }
  if (canPourFrom(bot, floor)) return;
  // The existing construction lease permits only policy-approved temporary footing;
  // no routing through the fence, no digging and no placement on intended cells.
  const restore = enterBlueprintBuildScaffold(bot, { siteKey, intended:ctx.intended });
  try {
    await gotoGoalOnce(bot, new PourReach(floor.x, floor.y, floor.z, 4), ctx, 5000);
  } finally {
    restore();
  }
  if (!canPourFrom(bot, floor)) throw new SkillBlocked(cellText(floor) + ' 顶面还被挡住，未倒水，需走到能看清渠底的位置');
}

export function sourceAt(bot: Bot, c: Cell): boolean {
  const b = blockAtCell(bot, c);
  return b?.name === 'water' && blockProp(b, 'level') === '0';
}
