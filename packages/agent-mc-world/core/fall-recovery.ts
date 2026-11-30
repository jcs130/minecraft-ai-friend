import type { Bot } from 'mineflayer';
import { hasDryFooting } from './skills-build.ts';
import { bodyInWater, hazardTouch } from './terrain.ts';
import { blockAtCell } from './cell-facts.ts';
import { headWaterObservation } from './water-observation.ts';

export type FallRecoverySurface = 'dry' | 'water-surface';

const UNSAFE_BLOCKS = new Set([
  'cactus', 'sweet_berry_bush', 'wither_rose', 'powder_snow',
  'campfire', 'soul_campfire', 'magma_block', 'fire', 'soul_fire', 'lava',
]);

/** Observe where recovery is possible. The caller still verifies stability and retains its own hold. */
export function readFallRecoverySurface(bot: Bot): FallRecoverySurface | null {
  const position = bot.entity?.position;
  if (!position || !Number.isFinite(bot.health) || bot.health <= 0) return null;

  const dry = hasDryFooting(bot);
  if (!dry && !(bodyInWater(bot) && headWaterObservation(bot).wet === false
    && bot.blockAt(position.offset(0, 1, 0))?.boundingBox === 'empty')) return null;

  const touch = hazardTouch(bot);
  if (touch.touching !== null || touch.onFire) return null;
  for (let x = Math.floor(position.x - 0.31); x <= Math.floor(position.x + 0.31); x++) {
    for (let z = Math.floor(position.z - 0.31); z <= Math.floor(position.z + 0.31); z++) {
      for (let y = Math.floor(position.y - 0.05); y <= Math.floor(position.y + 1.79); y++) {
        const block = blockAtCell(bot, { x, y, z });
        if (block && UNSAFE_BLOCKS.has(block.name)) return null;
      }
    }
  }
  return dry ? 'dry' : 'water-surface';
}
