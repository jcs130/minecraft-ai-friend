/** Scaffold materials must retain a full collision cube in every block state. */
import type { Bot } from 'mineflayer';
import { isGroundedFacilityBlock } from './block-facilities.ts';

/**
 * 建造模式下专用的轻量可清理垫脚方块：仅限泥土类或竹脚手架，
 * 绝不把圆石、深板岩圆石、木板等建筑本体或地基填料用作施工临时垫脚。
 */
export const BUILD_MODE_DEDICATED_SCAFFOLDS: ReadonlySet<string> = new Set([
  'dirt', 'coarse_dirt', 'rooted_dirt', 'mud', 'scaffolding',
]);

/**
 * 建造模式寻路器 `scafoldingBlocks` 专用集合：
 * 必须具备完整 1×1×1 碰撞立方体（排除 6 格坍塌且潜行下沉的竹脚手架），
 * 且仅允许轻量易挖泥土类，彻底排除圆石/深板岩/木板等建材。
 */
export const BUILD_MODE_PATH_SCAFFOLDS: ReadonlySet<string> = new Set([
  'dirt', 'coarse_dirt', 'rooted_dirt', 'mud',
]);

export function isBuildModeDedicatedScaffold(name: string): boolean {
  return BUILD_MODE_DEDICATED_SCAFFOLDS.has(name.replace(/^minecraft:/u, ''));
}

export function isBuildModePathScaffold(name: string): boolean {
  return BUILD_MODE_PATH_SCAFFOLDS.has(name.replace(/^minecraft:/u, ''));
}

export function isGravityBlock(name: string): boolean {
  return ['sand', 'red_sand', 'gravel', 'suspicious_sand', 'suspicious_gravel',
    'anvil', 'chipped_anvil', 'damaged_anvil', 'dragon_egg', 'pointed_dripstone'].includes(name)
    || name.endsWith('_concrete_powder');
}

/** Shared by policy readouts, pathfinder and explicit placement. No implicit fallback. */
export function assessScaffoldMaterials(names: readonly string[], registry?: Bot['registry']) {
  const accepted: string[] = [], rejected: Array<{ name: string; reason: string }> = [];
  for (const raw of names) {
    const name = raw.replace(/^minecraft:/, '');
    const reason = isGravityBlock(name) ? '重力方块失去支撑会下落'
      : isGroundedFacilityBlock(name) ? '设施不作临时垫脚，需建造时单独放置'
      : registry && !isStableScaffoldMaterial(registry, name) ? '当前执行器不支持作为完整稳定垫脚支撑' : null;
    if (reason) rejected.push({ name, reason });
    else if (!accepted.includes(name)) accepted.push(name);
  }
  return { accepted, rejected, verified: !!registry };
}

interface CollisionRegistry {
  blocksByName: Record<string, { boundingBox?: string } | undefined>;
  blockCollisionShapes?: {
    blocks: Record<string, number | number[] | undefined>;
    shapes: Record<number, readonly (readonly number[])[] | undefined>;
  };
}

export function isStableScaffoldMaterial(registry: Bot['registry'], name: string): boolean {
  const id = name.replace(/^minecraft:/, '');
  if (isGravityBlock(id)) return false;
  const data = registry as unknown as CollisionRegistry;
  if (data.blocksByName[id]?.boundingBox !== 'block') return false;
  const collision = data.blockCollisionShapes;
  const ids = collision?.blocks[id];
  if (ids === undefined || !collision) return false;
  return (Array.isArray(ids) ? ids : [ids]).every(shapeId => {
    const boxes = collision.shapes[shapeId];
    return boxes?.length === 1 && boxes[0].length === 6
      && boxes[0].every((value, index) => value === (index < 3 ? 0 : 1));
  });
}
