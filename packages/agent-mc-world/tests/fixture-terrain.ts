import { createRequire } from 'node:module';
import type { Bot } from 'mineflayer';
import type { Vec3 } from 'vec3';

const require = createRequire(import.meta.url);
const fromMineflayer = createRequire(require.resolve('mineflayer'));

/** Loaded air around the listed fixture blocks, using their native collision shapes. */
export function fixtureTerrain(registry: Bot['registry'], entries: readonly (readonly [Vec3, string])[]) {
  const Block = fromMineflayer('prismarine-block')(registry);
  const cells = new Map(entries.map(([position, name]) => [position.toString(), name]));
  return (position: Vec3): NonNullable<ReturnType<Bot['blockAt']>> => {
    const cell = position.floored();
    const name = cells.get(cell.toString()) ?? 'air';
    const block = Block.fromStateId(registry.blocksByName[name].minStateId, 0);
    block.position = cell;
    return block;
  };
}
