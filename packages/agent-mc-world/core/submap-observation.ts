import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { observedBlock } from './perception-sight.ts';
import { bodyInWater, headInWater, WATER_BLOCKS } from './terrain.ts';
import { zhName } from './names.ts';

export function submapMedium(bot: Bot): string {
  const vehicle = (bot as Bot & { vehicle?: { name?: string } }).vehicle ?? (bot.entity as { vehicle?: { name?: string } } | undefined)?.vehicle;
  if (vehicle?.name && /boat|raft/i.test(vehicle.name)) return '乘船';
  if (headInWater(bot)) return '水下';
  if (bodyInWater(bot)) return '水面';
  return '陆地';
}

const SUBMAP_PASSABLE_RE = /(?:grass|fern|flower|tulip|orchid|poppy|dandelion|rose|daisy|vine|kelp|seagrass|lily_pad|snow|torch|sapling|sugar_cane|reed|mushroom|carpet)$/i;

function isSubmapPassable(name: string): boolean {
  return name === 'air' || name === 'cave_air' || name === 'void_air' || WATER_BLOCKS.has(name)
    || SUBMAP_PASSABLE_RE.test(name);
}

export function cardinalClearanceText(bot: Bot, dx: number, dz: number, eyeY: number, inWater: boolean): string {
  const pos = bot.entity.position;
  const ox = Math.floor(pos.x);
  const oy = Math.floor(pos.y);
  const oz = Math.floor(pos.z);
  const maxRange = 48;
  let firstShore: number | null = null;
  for (let d = 1; d <= maxRange; d++) {
    const bx = ox + dx * d;
    const bz = oz + dz * d;
    const eyeBlock = bot.blockAt(new Vec3(bx, eyeY, bz));
    if (!eyeBlock) return `通${d - 1}m(未载)`;
    if (!isSubmapPassable(eyeBlock.name)) {
      const label = zhName(eyeBlock.name).replace(/\s+/g, '').slice(0, 4);
      return `${label || '障'}${d}m`;
    }
    if (inWater && firstShore === null) {
      const feet = bot.blockAt(new Vec3(bx, oy, bz));
      const below = bot.blockAt(new Vec3(bx, oy - 1, bz));
      if (feet && below && observedBlock(bot, { x: bx, y: oy - 1, z: bz }) && !WATER_BLOCKS.has(feet.name) && !WATER_BLOCKS.has(below.name)
        && isSubmapPassable(feet.name) && !isSubmapPassable(below.name)) {
        firstShore = d;
      }
    }
  }
  if (firstShore !== null) return `岸${firstShore}m`;
  return inWater ? `水域${maxRange}m+` : `开阔${maxRange}m+`;
}

export function upClearanceText(bot: Bot, eyeY: number, inWater: boolean): string {
  const pos = bot.entity.position;
  const ox = Math.floor(pos.x);
  const oz = Math.floor(pos.z);
  const maxRange = 48;
  let firstSurface: number | null = null;
  for (let d = 1; d <= maxRange; d++) {
    const blk = bot.blockAt(new Vec3(ox, eyeY + d, oz));
    if (!blk) return `通${d - 1}m(未载)`;
    if (!isSubmapPassable(blk.name)) {
      const label = zhName(blk.name).replace(/\s+/g, '').slice(0, 4);
      return `${label || '顶'}${d}m`;
    }
    if (inWater && firstSurface === null && !WATER_BLOCKS.has(blk.name)) {
      firstSurface = d;
    }
  }
  if (firstSurface !== null) return `出水${firstSurface}m`;
  return inWater ? `深水${maxRange}m+` : '露天';
}

export function downClearanceText(bot: Bot, feetY: number): string {
  const pos = bot.entity.position;
  const ox = Math.floor(pos.x);
  const oz = Math.floor(pos.z);
  const maxRange = 48;
  let waterDepth = 0;
  for (let d = 1; d <= maxRange; d++) {
    const blk = bot.blockAt(new Vec3(ox, feetY - d, oz));
    if (!blk) return `通${d - 1}m(未载)`;
    if (blk.name === 'lava' || blk.name === 'flowing_lava') return `岩浆${d}m`;
    if (WATER_BLOCKS.has(blk.name)) {
      waterDepth++;
      continue;
    }
    if (!isSubmapPassable(blk.name)) {
      if (waterDepth > 0) return `水深${d}m`;
      if (d === 1) {
        const label = zhName(blk.name).replace(/\s+/g, '').slice(0, 4);
        return `${label || '地'}1m`;
      }
      return `悬空${d - 1}m`;
    }
  }
  return waterDepth > 0 ? `水深${maxRange}m+` : `悬空${maxRange}m+`;
}
