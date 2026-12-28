import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { spawnAt, type SpawnTarget } from './escape.ts';
import { isSpawnAnchorBlock } from './policy.ts';
import { worldDimensionOf } from './world-scope.ts';

/** Resolve only the block actually used. Vanilla stores the head of a bed even on a foot click. */
export function respawnBlockTarget(bot: Bot, at: readonly number[]): SpawnTarget | undefined {
  if (!bot.game?.dimension) return;
  // The dimension type decides bed mechanics. A confirmed physical bed
  // belongs to the actual world, including custom worlds of the same type.
  const dimension = worldDimensionOf(bot);
  const position = new Vec3(at[0], at[1], at[2]);
  const block = bot.blockAt(position);
  if (!block || !isSpawnAnchorBlock(block.name)) return;
  if (block.name === 'respawn_anchor') return spawnAt(position, dimension, 'anchor');
  const { part, facing } = block.getProperties();
  if (part === 'head') return spawnAt(position, dimension, 'bed');
  if (part !== 'foot') return;
  const offsets = { north: [0, -1], east: [1, 0], south: [0, 1], west: [-1, 0] } as const;
  if (facing !== 'north' && facing !== 'east' && facing !== 'south' && facing !== 'west') return;
  const [dx, dz] = offsets[facing];
  const head = bot.blockAt(position.offset(dx, 0, dz));
  if (head?.name === block.name && head.getProperties().part === 'head' && head.getProperties().facing === facing) {
    return spawnAt(head.position, dimension, 'bed');
  }
}
