import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { AIR_NAMES, blockProp } from './cell-facts.ts';
import { WATER_BLOCKS } from './fluid-blocks.ts';
import type { Cell } from './geometry.ts';
import { clearInteractionRay, currentEyeHeight } from './perception-sight.ts';
import { waterAtPoint } from './water-observation.ts';
import { readWorldIdentity } from './world-scope.ts';

// BoatItem uses the first fluid/block hit and tests the entire hull there.
// A clear ray to a water cell alone is insufficient, even with three open sides.
export function boatWaterAimY(bot: Bot, cell: Cell): number | null {
  const at = new Vec3(cell.x,cell.y,cell.z);
  const water = bot.blockAt(at,false), above = bot.blockAt(at.offset(0,1,0),false);
  if (!water || !WATER_BLOCKS.has(water.name) || !above || !AIR_NAMES.has(above.name)) return null;
  const level = water.name === 'water' || water.name === 'flowing_water'
    ? Number(blockProp(water,'level') ?? water.metadata) : 0;
  if (!Number.isInteger(level) || level < 0 || level > 15) return null;
  return cell.y + .88 - (level >= 8 ? 0 : level) / 9;
}

function clearHull(bot: Bot, hit: Vec3): boolean {
  const half = 1.375 / 2, top = hit.y + .5625;
  // Include diagonals and shapes extending up from the cell below (e.g. fences).
  for (let x=Math.floor(hit.x-half); x<=Math.floor(hit.x+half); x++)
    for (let z=Math.floor(hit.z-half); z<=Math.floor(hit.z+half); z++)
      for (let y=Math.floor(hit.y)-1; y<=Math.floor(top); y++) {
        const block=bot.blockAt(new Vec3(x,y,z),false);
        if (!block || (block.boundingBox==='block' && !block.shapes?.length)) return false;
        for (const [x0,y0,z0,x1,y1,z1] of block.shapes ?? []) {
          if (x+x0<hit.x+half && x+x1>hit.x-half && y+y0<top && y+y1>hit.y
            && z+z0<hit.z+half && z+z1>hit.z-half) return false;
        }
      }
  return true;
}

// Probe just before each cell exit. On this descending ray that is the lowest
// point in that cell, so even a short intersection with earlier water counts.
function clearFluidRay(bot: Bot, eye: Vec3, hit: Vec3): boolean {
  const d=hit.minus(eye), cuts=[1];
  for (const axis of ['x','y','z'] as const) {
    for (let n=Math.floor(Math.min(eye[axis],hit[axis]))+1;n<Math.max(eye[axis],hit[axis]);n++)
      cuts.push((n-eye[axis])/d[axis]);
  }
  return cuts.every(t=>waterAtPoint(bot,eye.plus(d.scaled(Math.max(0,t-1e-6))))===false);
}

export function reachableBoatWaterAim(bot: Bot, cell: Cell, phase: 'select' | 'surface-first' | 'send' | 'explicit-send' = 'select'): boolean {
  const y=boatWaterAimY(bot,cell);
  if (y===null) return false;
  const eye=bot.entity.position.offset(0,currentEyeHeight(bot),0);
  const aim=new Vec3(cell.x+.5,y,cell.z+.5);
  if (phase!=='explicit-send' && Math.hypot(aim.x-eye.x,aim.z-eye.z)<1.35) return false;
  // Selection while submerged is provisional. Recheck from the actual eyes
  // after surfacing, immediately before dispatch.
  if (phase==='surface-first' && eye.y<=y+.15) return clearHull(bot,aim);
  const attrs=(bot.entity as Bot['entity'] & { attributes?: Record<string,{value:number}> }).attributes;
  const range=attrs?.['minecraft:block_interaction_range']?.value ?? attrs?.block_interaction_range?.value
    ?? (bot.game?.gameMode==='creative' ? 5 : 4.5);
  const surface=y+(8/9-.88);
  if (eye.y<=surface) return false;
  // Mineflayer sends yaw/pitch, not a target cell. The eyes can move during
  // the look tick, or another turn can change the transmitted heading.
  const {yaw,pitch}=bot.entity;
  const direction=phase==='send' || phase==='explicit-send'
    ? new Vec3(-Math.sin(yaw)*Math.cos(pitch),Math.sin(pitch),-Math.cos(yaw)*Math.cos(pitch))
    : aim.minus(eye);
  if (!(direction.y<0)) return false;
  const hit=eye.plus(direction.scaled((surface-eye.y)/direction.y));
  if (Math.abs(hit.x-eye.x)<.6875+.3 && Math.abs(hit.z-eye.z)<.6875+.3
    && bot.entity.position.y<hit.y+.5625 && eye.y>hit.y) return false;
  return Math.floor(hit.x)===cell.x && Math.floor(hit.z)===cell.z && eye.distanceTo(hit)<=range
    && clearHull(bot,hit) && clearInteractionRay(bot,eye,hit) && clearFluidRay(bot,eye,hit);
}

/** Keep a player's existing view when it already selects a verified water surface. */
export function selectedBoatWaterCell(bot: Bot): Cell | null {
  const { yaw, pitch, position } = bot.entity;
  if (!Number.isFinite(yaw) || !Number.isFinite(pitch) || pitch >= 0) return null;
  const eye = position.offset(0, currentEyeHeight(bot), 0);
  const ray = new Vec3(-Math.sin(yaw)*Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw)*Math.cos(pitch));
  const checked = new Set<string>();
  for (let t = .2; t <= 5.01; t += .2) {
    const cell = eye.plus(ray.scaled(t)).floored();
    const key = cell.toString();
    if (checked.has(key)) continue;
    checked.add(key);
    if (!recentBoatMiss(bot, cell) && reachableBoatWaterAim(bot, cell, 'explicit-send')) return cell;
  }
  return null;
}

const misses=new WeakMap<Bot,Map<string,number>>();
function placementKey(bot: Bot, cell: Cell): string {
  const world=readWorldIdentity(bot);
  return [world.key ?? world.dimensionType,world.revision,cell.x,cell.y,cell.z].join(':');
}
export function recentBoatMiss(bot: Bot, cell: Cell): boolean {
  return (misses.get(bot)?.get(placementKey(bot,cell)) ?? 0)>Date.now();
}
export function noteBoatMiss(bot: Bot, cell: Cell): void {
  const recent=misses.get(bot) ?? new Map<string,number>();
  const now=Date.now();
  for (const [key,until] of recent) if (until<=now || recent.size>=12) recent.delete(key);
  recent.set(placementKey(bot,cell),now+15_000);
  misses.set(bot,recent);
}
