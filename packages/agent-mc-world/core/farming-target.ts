/**
 * 右键锄地/种地时，只有明确点在土格上方的空气、且下方方块已加载并适用，
 * 才将点击面落到下方。草苗、火把等有内容的格子不在此处暗中清除。
 */
import type { Bot } from 'mineflayer';
import type { BlockFace, Cell } from './geometry.ts';
import { AIR_NAMES, LIQUIDS, blockAtCell, cellText } from './cell-facts.ts';
import { HOE_TILLED } from './blueprint-registry.ts';
import { SEED_CROP } from './placed-ledger.ts';
import { zhName } from './names.ts';
import { canClickBlockFace } from './perception-sight.ts';
import { inventoryReadConfirmed } from './inventory-window-sync.ts';

export const isHoeUseItem = (item: string): boolean => item === 'hoe' || item.endsWith('_hoe');

/** 原版作物不能种进液体；检查实际作物格，不把湿润土壤当成可用空间。 */
export function floodedCropSpace(bot: Bot, soil: Cell, item: string): string | null {
  if (SEED_CROP[item] === undefined && item !== 'nether_wart') return null;
  const cropCell = { x: soil.x, y: soil.y + 1, z: soil.z };
  const above = blockAtCell(bot, cropCell);
  if (!above || !LIQUIDS.has(above.name)) return null;
  return `${cellText(cropCell)} 是${zhName(above.name)}，占住了作物格，当前不能播种；没有发送使用。`
    + (above.name === 'water'
      ? '先探查这片水的 level=0 源方块，用空桶点源方块本身收水，等作物格不再被水覆盖后再播种；不能把桶点在下方耕地上'
      : '先处理液体并核验作物格，再决定播种');
}

export function farmingClickCell(bot: Bot, requested: Cell, item: string, face?: BlockFace): Cell | null {
  if (!isHoeUseItem(item) && SEED_CROP[item] === undefined && item !== 'nether_wart') return null;
  if (face && face !== 'up') return null;
  const upper = blockAtCell(bot, requested);
  if (!upper || !AIR_NAMES.has(upper.name)) return null;
  const below = { x: requested.x, y: requested.y - 1, z: requested.z };
  const soil = blockAtCell(bot, below);
  if (!soil) return null;
  if (isHoeUseItem(item) && HOE_TILLED[soil.name] !== undefined) return below;
  if (SEED_CROP[item] !== undefined && soil.name === 'farmland') return below;
  if (item === 'nether_wart' && soil.name === 'soul_sand') return below;
  return null;
}

/** A rejected click may need a different cell. Offer one verified face, never retarget the action. */
export function adjacentFarmFaceHint(
  bot: Bot, cell: Cell, item: string, protectedRegion?: (target: Cell) => string | null,
): string {
  // Advisory only. A missing chunk, stale inventory or a failing extension must never undo the rejection.
  try {
    if (!inventoryReadConfirmed(bot) || bot.currentWindow || bot.inventory.selectedItem
      || !bot.inventory.items().some(it => it.name === item && it.count > 0)) return '';
    const hoe = isHoeUseItem(item);
    const soil = item === 'nether_wart' ? 'soul_sand' : SEED_CROP[item] ? 'farmland' : null;
    if (!hoe && !soil) return '';
    const pos = bot.entity.position;
    if (Math.hypot(pos.x - cell.x - 0.5, pos.z - cell.z - 0.5) > 5 || Math.abs(pos.y - cell.y) > 4) return '';
    // Only the requested column and its eight neighbours. Check the likely floor first.
    for (const dy of [0, -1, 1, -2]) {
      for (const [dx, dz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        if (dx === 0 && dy === 0 && dz === 0) continue;
        const at = { x: cell.x + dx, y: cell.y + dy, z: cell.z + dz };
        const block = blockAtCell(bot, at);
        if (!block || (hoe
          ? block.name === 'farmland' || HOE_TILLED[block.name] !== 'farmland'
          : block.name !== soil)) continue;
        const above = { ...at, y: at.y + 1 };
        if (!AIR_NAMES.has(blockAtCell(bot, above)?.name ?? '')) continue;
        if (!canClickBlockFace(bot, at, { x: 0, y: 1, z: 0 }, 4.25)) continue;
        if (protectedRegion?.(at) || protectedRegion?.(above)) continue;
        const step = { skill: 'use', item, at: [at.x, at.y, at.z], face: 'up' };
        return `邻格${zhName(block.name)}上表面可见，确认地块和权限后可选 ${JSON.stringify(step)}；未代点`;
      }
    }
  } catch { /* Keep the original failure when a live read is interrupted. */ }
  return '';
}
