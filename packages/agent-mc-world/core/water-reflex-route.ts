import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import type { Cell } from './geometry.ts';
import { WATER_BLOCKS } from './terrain.ts';

type Block = ReturnType<Bot['blockAt']>;

/** Java caves can contain breathable cave_air. Unloaded cells stay unknown. */
function air(block: Block): boolean {
  return block?.name === 'air' || block?.name === 'cave_air';
}

function water(block: Block): boolean {
  return Boolean(block && WATER_BLOCKS.has(block.name));
}

function open(block: Block): boolean {
  return air(block) || water(block);
}

function read(bot: Bot, x: number, y: number, z: number): Block {
  return bot.blockAt(new Vec3(x, y, z), false);
}

/** All three cells must be loaded and confirm dry, supported footing. */
export function loadedDryBankCell(bot: Bot, { x, y, z }: Cell): boolean {
  if (!air(read(bot, x, y, z)) || !air(read(bot, x, y + 1, z))) return false;
  const support = read(bot, x, y - 1, z);
  return support?.boundingBox === 'block' && !support.isWaterlogged && support.name !== 'magma_block';
}

function* nearbyColumns(base: Cell, radius: number): Generator<{ x: number; z: number }> {
  for (let r = 1; r <= radius; r += 1) {
    for (let dx = -r; dx <= r; dx += 1) {
      for (let dz = -r; dz <= r; dz += 1) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) === r) yield { x: base.x + dx, z: base.z + dz };
      }
    }
  }
}

/** Check both body cells along the line, including both sides of diagonal corners. */
function rowOpen(bot: Bot, from: Cell, to: Cell): boolean {
  const canPass = (x: number, z: number) =>
    open(read(bot, x, to.y, z)) && open(read(bot, x, to.y + 1, z));
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const steps = Math.max(Math.abs(dx), Math.abs(dz)) * 2;
  let lastX = from.x;
  let lastZ = from.z;
  if (!canPass(lastX, lastZ)) return false;
  for (let i = 1; i <= steps; i += 1) {
    const x = Math.floor(from.x + 0.5 + dx * i / steps);
    const z = Math.floor(from.z + 0.5 + dz * i / steps);
    if (x === lastX && z === lastZ) continue;
    if (!canPass(x, z)) return false;
    if (x !== lastX && z !== lastZ && (!canPass(lastX, z) || !canPass(x, lastZ))) return false;
    lastX = x;
    lastZ = z;
  }
  return true;
}

/** A water cell with air immediately over it, approached laterally before ascending. */
export function findWaterReflexBreathingCell(
  bot: Bot, maxR: number, maxUp: number, excluded: (cell: Cell) => boolean,
): Cell | null {
  const base = bot.entity.position.floored();
  const surface = (x: number, z: number): Cell | null => {
    for (let y = base.y; y <= base.y + maxUp; y += 1) {
      if (!water(read(bot, x, y, z))) return null;
      if (air(read(bot, x, y + 1, z))) return { x, y, z };
    }
    return null;
  };
  if (surface(base.x, base.z)) return null; // Existing column allows straight ascent.
  for (const { x, z } of nearbyColumns(base, maxR)) {
    const feet = surface(x, z);
    if (feet && !excluded(feet) && rowOpen(bot, base, { x, y: base.y, z })) return feet;
  }
  return null;
}

/** Loaded dry footing with a clear vertical-then-lateral route from the water. */
export function findWaterReflexBankCell(
  bot: Bot, maxR: number, maxUp: number, excluded: (cell: Cell) => boolean,
): Cell | null {
  const base = bot.entity.position.floored();
  for (const { x, z } of nearbyColumns(base, maxR)) {
    for (let y = base.y + maxUp; y >= base.y - 1; y -= 1) {
      const cell = { x, y, z };
      if (excluded(cell) || !loadedDryBankCell(bot, cell)) continue;
      let clear = true;
      for (let height = Math.min(base.y, y); height <= Math.max(base.y, y) + 1; height += 1) {
        if (!open(read(bot, base.x, height, base.z))) {
          clear = false;
          break;
        }
      }
      if (clear && rowOpen(bot, base, cell)) return cell;
    }
  }
  return null;
}
