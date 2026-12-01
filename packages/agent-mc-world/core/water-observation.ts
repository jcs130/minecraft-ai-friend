/** Loaded fluid geometry at the breathing point; unknown coverage stays unknown. */
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { WATER_BLOCKS } from './fluid-blocks.ts';
import type { Cell } from './geometry.ts';

type WaterBot = Pick<Bot, 'blockAt' | 'entity'>;
const containsWater = (block: ReturnType<Bot['blockAt']>) => !!block
  && (WATER_BLOCKS.has(block.name) || block.name === 'flowing_water' || block.isWaterlogged === true);

export function waterAtPoint(bot: Pick<Bot, 'blockAt'>, point: Vec3): boolean | null {
  const cell = point.floored(), block = bot.blockAt(cell, false);
  if (!block) return null;
  if (!containsWater(block)) return false;
  const above = bot.blockAt(cell.offset(0, 1, 0), false);
  if (containsWater(above)) return true;
  let level: unknown;
  try { level = block.getProperties?.().level; } catch { /* A partial client snapshot may lack properties. */ }
  if (level === undefined) level = block.metadata;
  if (block.isWaterlogged || (block.name !== 'water' && block.name !== 'flowing_water')) level = 0;
  const depth = typeof level === 'string' && /^\d+$/.test(level) ? Number(level) : level;
  if (typeof depth !== 'number' || !Number.isInteger(depth) || depth < 0 || depth > 15) return null;
  const height = (8 - (depth >= 8 ? 0 : depth)) / 9;
  if (point.y - cell.y < height) return true;
  return above ? false : null;
}

export function headWaterObservation(bot: WaterBot) {
  const entity = bot.entity as (Bot['entity'] & {eyeHeight?: number}) | undefined;
  const actual = entity?.eyeHeight;
  const measured = typeof actual === 'number' && Number.isFinite(actual) && actual > 0;
  const eyeHeight = measured ? actual : 1.62;
  const eye = entity?.position?.offset(0, eyeHeight, 0);
  return { wet: eye ? waterAtPoint(bot, eye) : null, eyeHeight,
    eyeHeightSource: measured ? 'client' as const : 'standing-default' as const,
    eyePosition: eye ? {x:eye.x,y:eye.y,z:eye.z} : null };
}

/** Centre-point geometry covers unloaded cells explicitly; physics detects immersed body edges. */
export function bodyWaterObservation(bot: WaterBot, headWet = headWaterObservation(bot).wet): boolean | null {
  const entity = bot.entity as (Bot['entity'] & { isInWater?: boolean }) | undefined;
  if (!entity?.position) return null;
  if (entity.isInWater === true) return true;
  const feetWet = waterAtPoint(bot, entity.position);
  if (feetWet === true || headWet === true) return true;
  return feetWet === null || headWet === null ? null : false;
}

/** The client reports grounded at a waterline edge while its centre crosses over water. */
export function findBorrowedWaterlineSupport(bot: WaterBot): Cell | null {
  const entity = bot.entity;
  if (!entity?.position || entity.onGround !== true || bodyWaterObservation(bot) !== false) return null;
  const feet = entity.position.floored();
  if (entity.position.y - feet.y > 0.08) return null;
  if (bot.blockAt(feet, false)?.boundingBox !== 'empty' ||
      bot.blockAt(feet.offset(0, 1, 0), false)?.boundingBox !== 'empty') return null;
  const below = feet.offset(0, -1, 0);
  const support = bot.blockAt(below, false);
  return support && (support.name === 'water' || support.name === 'flowing_water')
    ? { x: below.x, y: below.y, z: below.z }
    : null;
}

/** A short airborne stroke is still above the same loaded water, even when the physics flag drops. */
export function swimWaterlineCell(bot: WaterBot): Cell | null {
  const entity = bot.entity;
  if (!entity?.position || bodyWaterObservation(bot) !== false) return null;
  if (entity.onGround) return findBorrowedWaterlineSupport(bot);
  const below = entity.position.offset(0, -0.45, 0);
  if (waterAtPoint(bot, below) !== true || bot.blockAt(entity.position.floored(), false)?.boundingBox !== 'empty') return null;
  const cell = below.floored();
  return { x: cell.x, y: cell.y, z: cell.z };
}
