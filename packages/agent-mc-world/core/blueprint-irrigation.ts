/** Water has no dig operation. Keep site geometry, supply and actual source state separate. */
import { Vec3 } from 'vec3';
import { Upkeep, siteAtCellAnywhere } from './placement.ts';
import type { Bot } from 'mineflayer';
import { type BlueprintConflict } from './blueprint-plan.ts';
import { blockIdOf, normalizeBlockName, type PositionXYZ } from './blueprint.ts';
import { AIR_NAMES, blockAtCell, blockProp, cellText } from './cell-facts.ts';
import type { Cell } from './geometry.ts';
import { clearInteractionRay, currentEyeHeight } from './perception-sight.ts';
import { enterBlueprintBuildScaffold } from './pathfinder-perf.ts';
import { Aborted, checkAbort, SkillBlocked, type SkillContext, type BlueprintSite } from './skill-context.ts';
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

/** An empty bucket after use is not evidence of irrigation. Outside an
 * anchored crop bed, ordinary bucket use keeps vanilla semantics. */
export function irrigationUseSite(ctx: SkillContext, cell: Cell, out: Cell): BlueprintSite | undefined {
  const desk = ctx.blueprints?.();
  if (!desk) return;
  for (const key of desk.keys()) {
    const site=desk.get(key);
    if (!site?.anchor || site.startedAt === null) continue;
    const [x,y,z]=site.anchor, [w,h,d]=site.blueprint.size_xyz;
    const covers=(p:Cell)=>p.x>=x && p.x<x+w && p.z>=z && p.z<z+d && p.y>=y && p.y<y+h+1;
    if (!covers(cell) && !covers(out)) continue;
    if (!site.plan.steps.some(s=>s.item==='water_bucket')
      || !site.plan.steps.some(s=>blockIdOf(s.state)==='minecraft:farmland')) continue;
    const wanted=site.blueprint.layers[out.y-y]?.[out.z-z]?.[out.x-x];
    if (out.y!==cell.y+1 || !wanted || blockIdOf(normalizeBlockName(wanted))!=='minecraft:water') {
      throw new SkillBlocked(site.key+' '+cellText(out)+' 不是蓝图水渠；直接倒水会冲掉作物。请用原蓝图 build 核对渠底、占格和水源，未倒水');
    }
    return site;
  }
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

export async function approachPour(bot: Bot, floor: Cell, ctx: SkillContext, siteKey: string, rim?: {site:BlueprintSite; anchor:PositionXYZ; channel:Cell}): Promise<void> {
  if (canPourFrom(bot, floor)) return;
  const routes = rim && typeof bot.setControlState === 'function'
    ? irrigationRim(bot, rim.site, rim.anchor, rim.channel) : [];
  if (routes.length && routes[0].start === undefined && await reachRim(bot,ctx,routes,floor)) return;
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
    if (routes.length && routes[0].start && await reachRim(bot,ctx,routes,floor)) return;
    await gotoGoalOnce(bot, new PourReach(floor.x, floor.y, floor.z, 4), ctx, 5000);
  } finally {
    restore();
  }
  if (!canPourFrom(bot, floor)) throw new SkillBlocked(cellText(floor) + ' 顶面还被挡住，未倒水，需走到能看清渠底的位置');
}


// A fence is 1.5 blocks tall. Pathfinder's integer feet nodes cannot represent
// standing on it, even when it is the only safe place to see a channel end.
const sides = [[1,0],[-1,0],[0,1],[0,-1]] as const;
type Rim = { path: Cell[]; start?: Cell; pads: number; cost: number };

function open(bot: Bot, c: Cell) {
  const b = blockAtCell(bot, c);
  return !!b && AIR_NAMES.has(b.name);
}

function fenceTop(bot: Bot, c: Cell): boolean {
  const b = blockAtCell(bot, c);
  return !!b?.name.endsWith('_fence') && b.shapes?.some(s =>
    s[0] < 0.5 && s[3] > 0.5 && s[2] < 0.5 && s[5] > 0.5 && s[4] === 1.5)
    && [1,2,3].every(n => open(bot,{...c, y:c.y+n}));
}

/** Search only the connected, built fence in this design. Never use crops,
 * other plots, isolated posts, unknown terrain or water as a take-off cell. */
export function irrigationRim(bot: Bot, site: BlueprintSite, anchor: PositionXYZ, channel: Cell): Rim[] {
  const [ax,ay,az] = anchor, y = channel.y;
  const layer = site.blueprint.layers[y-ay];
  if (!layer) return [];
  const p = bot.entity.position;
  const pending: Cell[][] = [[channel]], seen = new Set<string>(), out: Rim[] = [];
  for (let i=0; i<pending.length && i<64; i++) {
    const path = pending[i], head = path[0];
    if (path.length>24) continue;
    for (const [dx,dz] of sides) {
      const x=head.x+dx, z=head.z+dz, c={x,y,z};
      const want=layer[z-az]?.[x-ax];
      if (want && blockIdOf(normalizeBlockName(want)).endsWith('_fence')) {
        if (seen.has(x+','+z) || !fenceTop(bot,c)) continue;
        seen.add(x+','+z);
        const next=[c,...path.slice(0,-1)];
        if (Math.abs(p.y-y-1.5)<0.08 && Math.hypot(p.x-x-.5,p.z-z-.5)<.56 && bot.entity.onGround) {
          return [{path:next,pads:0,cost:0}];
        }
        pending.push([c,...path]);
      } else if (i && (x<ax || x>=ax+site.blueprint.size_xyz[0] || z<az || z>=az+site.blueprint.size_xyz[2])) {
        // The outside step should reach y+1; the last half-block is a short hop.
        for (let pads=0;pads<=2;pads++) {
          const ground=blockAtCell(bot,{x,y:y-pads,z});
          if (!ground || AIR_NAMES.has(ground.name)) continue;
          const start={x,y:y-pads+1,z};
          if (ground.shapes?.some(s=>s[0]===0&&s[2]===0&&s[3]===1&&s[4]===1&&s[5]===1)
            && !/farmland|magma|campfire|cactus|powder_snow|leaves|chest|barrel|slime_block|honey_block/.test(ground.name)
            && Array.from({length:pads+3},(_,k)=>open(bot,{...start,y:start.y+k})).every(Boolean)) {
            const d=Math.hypot(x+.5-p.x,z+.5-p.z,start.y-p.y);
            out.push({path:path.slice(0,-1),start,pads,cost:d+path.length*.65+pads*5});
          }
          break;
        }
      }
    }
  }
  return out.sort((a,b)=>a.cost-b.cost);
}

export async function treadIrrigationRim(bot: Bot, ctx: SkillContext, target: Cell, hop: boolean) {
  const y=target.y+1.5, x=target.x+.5, z=target.z+.5;
  const distance=()=>Math.hypot(bot.entity.position.x-x,bot.entity.position.z-z);
  const near=()=>distance()<.22 && Math.abs(bot.entity.position.y-y)<.08 && bot.entity.onGround;
  if (near()) return;
  const until=Date.now()+1900;
  try {
    bot.setControlState('sprint',false);
    for(let i=0;Date.now()<until && i<34;i++) {
      checkAbort(ctx);
      const p=bot.entity.position;
      if (!fenceTop(bot,target) || p.y<y-.65 || p.y>y+1.5 || distance()>1.7) break;
      if (near()) return;
      const jumping=hop && i<5 && p.y<y+.05;
      bot.setControlState('jump',jumping);
      bot.setControlState('sneak',!hop || i>=6);
      if (distance()>.14) await bot.lookAt(new Vec3(x,p.y+currentEyeHeight(bot),z),true);
      checkAbort(ctx);
      bot.setControlState('forward',distance()>(hop ? .36 : .15));
      await bot.waitForTicks(1);
    }
    if (!near()) throw new SkillBlocked('围栏顶尚未站稳，停止移动，未隔栏操作');
  } finally {
    bot.setControlState('forward',false);
    bot.setControlState('jump',false);
    bot.setControlState('sneak',false);
  }
}

async function reachRim(bot: Bot, ctx: SkillContext, routes: Rim[], floor: Cell) {
  const upkeep=new Upkeep(bot,ctx);
  for (const {path,start,pads} of routes.slice(0,3)) {
    if (start) {
      const release=walkOnlyPath(bot);
      try {
        await gotoGoalOnce(bot,new goals.GoalBlock(start.x,start.y,start.z),ctx,5500);
      } catch (e) {
        if (e instanceof Aborted) throw e;
        continue;
      } finally {release()}
      if (canPourFrom(bot,floor)) return true;
      for(let k=0;k<pads;k++) {
        checkAbort(ctx);
        const feet=bot.entity.position.floored();
        if (!bot.entity.onGround || feet.x!==start.x || feet.z!==start.z || feet.y!==start.y+k
          || siteAtCellAnywhere(ctx,feet) || !open(bot,feet) || !open(bot,{...feet,y:feet.y+3})
          || !fenceTop(bot,path[0])) throw new SkillBlocked('围栏外垫脚位变化，暂停复核');
        if(!await upkeep.climb()) throw new SkillBlocked('围栏外需临时施工踏步：'+upkeep.why('climb'));
      }
    }
    for(let i=0;i<path.length;i++) {
      await treadIrrigationRim(bot,ctx,path[i],!!start && i===0);
      if(canPourFrom(bot,floor)) return true;
    }
    break;
  }
  return false;
}

export function sourceAt(bot: Bot, c: Cell): boolean {
  const b = blockAtCell(bot, c);
  return b?.name === 'water' && blockProp(b, 'level') === '0';
}
