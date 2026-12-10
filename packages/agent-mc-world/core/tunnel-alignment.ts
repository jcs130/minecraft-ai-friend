import type { Bot } from 'mineflayer';
import { LIQUIDS, blockAtCell, cellText } from './cell-facts.ts';
import type { Cell } from './geometry.ts';

export const OPEN_SKY_TOWER_MAX_RISE = 12;
export const OPEN_SKY_TOWER_MAX_Y = 160;
export const WORLD_TOWER_MAX_Y = 316;
const ISOLATED_PILLAR_DROP_CHECK = 6;
const NEARBY_STRUCTURE_RADIUS = 3;

/** Shared preview/execution diagnosis; never moves or changes the requested endpoint. */
export function spiralAlignmentError(start: Cell, target: Cell, projected = false): string | null {
  const run = Math.max(Math.abs(target.x - start.x), Math.abs(target.z - start.z));
  if (run === 0) return null;
  return `spiral 是垂直升降用的螺旋楼梯；${projected ? '预计起点' : '当前'}脚格 `
    + `(${start.x}, ${start.y}, ${start.z})，目标 (${target.x}, ${target.y}, ${target.z})，横向差 ${run} 格。`
    + 'at 的 X/Z 要与起点一致；若要从实际落脚格另起一段，'
    + `可用 at:["~",${target.y},"~"] 保留目标高度，不用先原地 goto。要对齐原计划起点时用 goto exact:true；斜通道不带 spiral。`;
}

/** 当前脚下有支撑，但四侧至少 6 格均为空（典型的孤立 1×1 高柱顶）。 */
export function isOnIsolatedPillar(bot: Bot, start: Cell): boolean {
  if (typeof bot?.blockAt !== 'function') return false;
  const footSupport = blockAtCell(bot, { x: start.x, y: start.y - 1, z: start.z });
  if (!footSupport || footSupport.boundingBox !== 'block') return false;
  const cardinals = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ] as const;
  let checkedCells = 0;
  for (const [dx, dz] of cardinals) {
    for (let dy = 0; dy <= ISOLATED_PILLAR_DROP_CHECK; dy++) {
      const b = blockAtCell(bot, { x: start.x + dx, y: start.y - dy, z: start.z + dz });
      if (!b) return false;
      checkedCells++;
      if (b.boundingBox === 'block' || LIQUIDS.has(b.name)) return false;
    }
  }
  return checkedCells > 0;
}

/**
 * 防止把 tunnel 向上直塔（Y 为正数，如 "~20"）误当成向下挖矿或反复在开放天空连环垫塔。
 * 地下出坑（头顶有岩顶）或紧贴崖壁/建筑登高（水平 3 格内上方有实体方块）照常放行。
 */
export function openSkyTowerIssue(bot: Bot, start: Cell, target: Cell, spiral = false): string | null {
  if (spiral) return null;
  const run = Math.max(Math.abs(target.x - start.x), Math.abs(target.z - start.z));
  const rise = target.y - start.y;
  if (run !== 0 || rise <= 0) return null;
  if (typeof bot?.blockAt !== 'function') return null;

  if (target.y > WORLD_TOWER_MAX_Y) {
    return `向上直塔目标 y=${target.y} 已超过安全建筑高度上限（y=${WORLD_TOWER_MAX_Y}）；请勿继续往上垫高。若困在高空柱顶，直接调用 mc_escape 返回安全地面`;
  }

  const scanTopY = Math.min(target.y + 2, start.y + 24);
  let hasObservedOverhead = false;
  for (let y = start.y + 2; y <= scanTopY; y++) {
    const overhead = blockAtCell(bot, { x: start.x, y, z: start.z });
    if (!overhead) return null;
    hasObservedOverhead = true;
    if (overhead.boundingBox === 'block' || LIQUIDS.has(overhead.name)) return null;
  }
  if (!hasObservedOverhead) return null;

  for (let dx = -NEARBY_STRUCTURE_RADIUS; dx <= NEARBY_STRUCTURE_RADIUS; dx++) {
    for (let dz = -NEARBY_STRUCTURE_RADIUS; dz <= NEARBY_STRUCTURE_RADIUS; dz++) {
      if (dx === 0 && dz === 0) continue;
      for (let y = start.y + 1; y <= scanTopY; y++) {
        const b = blockAtCell(bot, { x: start.x + dx, y, z: start.z + dz });
        if (!b) return null;
        if (b.boundingBox === 'block') return null;
      }
    }
  }

  if (isOnIsolatedPillar(bot, start)) {
    return `当前已站在孤立高柱顶 ${cellText(start)}，四周至少 ${ISOLATED_PILLAR_DROP_CHECK} 格悬空且头顶与周边 ${NEARBY_STRUCTURE_RADIUS} 格全是开放天空，不允许在柱顶继续往上垫塔。`
      + '注意：tunnel 的正数 Y（如 "~20"）是原地往上搭高塔，下矿找石头/矿石请写负数 Y（如 ["~","~-20","~"] 配 spiral:true）；若困在高空柱顶无法走下，直接调用 mc_escape 返回安全地面';
  }

  if (rise > OPEN_SKY_TOWER_MAX_RISE || target.y > OPEN_SKY_TOWER_MAX_Y) {
    return `纯开放天空直塔 ${cellText(start)}→${cellText(target)} 高度 ${rise} 格（目标 y=${target.y}），沿途及周边 ${NEARBY_STRUCTURE_RADIUS} 格内均无岩顶、崖壁或建筑，单次悬空搭塔上限 ${OPEN_SKY_TOWER_MAX_RISE} 格（且不超过 y=${OPEN_SKY_TOWER_MAX_Y}）。`
      + '注意：tunnel 的正数 Y（如 "~20"）是原地往上垫脚搭高塔，不是向下挖矿；下矿找石头/矿石请写负数 Y（如 ["~","~-20","~"] 配 spiral:true）或斜向下挖（如 ["~","~-10","~20"]）';
  }

  return null;
}
