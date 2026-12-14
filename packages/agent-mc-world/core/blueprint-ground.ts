import type { NormalizedBlueprint } from './blueprint.ts';
import type { Bot } from 'mineflayer';
import type { BlueprintSite } from './skill-context.ts';
import { isAirState, isStructureVoidState, type PositionXYZ } from './blueprint.ts';
import { blockAtCell, AIR_NAMES, isReplaceableClutter } from './cell-facts.ts';

/** Supplied by an extension after checking the current grant, realm and owner.
 * groundBlockY is the surface cell, standingY the air cell above it. */
export interface ResidentialGrade {
  min: readonly number[];
  max: readonly number[];
  groundBlockY: number;
  standingY: number;
  margin?: number;
}

/** An optional, read-only candidate for a surface house. Never bind or move
 * the project. Do not relocate an unrelated site or reshape a linear work. */
export function residentialAnchor(
  blueprint: NormalizedBlueprint, grade: ResidentialGrade | undefined,
  requested?: Readonly<PositionXYZ> | null,
): PositionXYZ | null {
  if (!grade || blueprint.site_mode !== 'new') return null;
  const [w,h,d] = blueprint.size_xyz;
  const { min, max, groundBlockY: y, standingY, margin = 0 } = grade;
  if (w < 3 || h < 3 || d < 3 || min.length !== 3 || max.length !== 3
    || ![...min, ...max, margin, y, standingY].every(Number.isSafeInteger)
    || margin < 0 || standingY !== y+1 || y < min[1] || y+h-1 > max[1]) return null;
  const x0 = min[0]+margin, x1 = max[0]-margin-w+1;
  const z0 = min[2]+margin, z1 = max[2]-margin-d+1;
  if (x0 > x1 || z0 > z1) return null;
  if (requested && (requested[0] < min[0] || requested[0]+w-1 > max[0]
    || requested[2] < min[2] || requested[2]+d-1 > max[2])) return null;
  let floor = 0;
  for (const row of blueprint.layers[0]) for (const block of row)
    if (!isStructureVoidState(block) && !isAirState(block)) floor++;
  if (floor < Math.max(5, w*d*0.4)) return null;
  if (requested && requested[0] >= x0 && requested[0] <= x1 && requested[2] >= z0 && requested[2] <= z1)
    return [requested[0], y, requested[2]];
  return [Math.floor((x0+x1)/2), y, Math.floor((z0+z1)/2)];
}

// Natural ground only. Roofs, floors, log piles and foliage are not a datum.
const soil = new Set(['grass_block', 'dirt', 'coarse_dirt', 'rooted_dirt', 'podzol', 'mycelium',
  'dirt_path', 'mud', 'clay', 'stone', 'granite', 'andesite', 'diorite', 'gravel', 'sand', 'red_sand',
  'sandstone', 'red_sandstone', 'snow_block', 'moss_block', 'tuff', 'deepslate', 'netherrack', 'end_stone']);

/** Detect a *broad* cut, not a loose block or a slope on one side. The inside
 * catches new sites; the untouched ring still works after someone cleared a pit.
 * Do not treat missing chunks as votes in favour of digging or report hidden
 * blocks. Return a suggestion only; relocating a binding is a separate action. */
export function buriedBlueprintNote(bot: Bot, site: Pick<BlueprintSite, 'key' | 'blueprint' | 'anchor' | 'residentialGrade'>, anchor: Readonly<PositionXYZ>): string | null {
  const [w, h, d] = site.blueprint.size_xyz;
  if (site.blueprint.site_mode !== 'new' || h < 3 || w < 3 || d < 3) return null;
  const [x, y, z] = anchor;
  const surface = residentialAnchor(site.blueprint, site.residentialGrade, anchor);
  if (surface && y < surface[1]) {
    return '「'+site.key+'」基底 Y'+y+' 低于地块地表 Y'+surface[1]+'，未清场、未改绑。'
      + '齐地试算 at:['+surface.join(',')+']，站立 Y'+(surface[1]+1)+'。地权下界不是地面。'
      + (site.anchor ? '已有绑定先核对现场，改绑不会搬房子。' : '')
      + '仅明确设计地下空间才用 allowBuried:true。';
  }
  if (typeof bot.blockAt !== 'function') return null;
  const axis = (n: number) => Array.from({ length: Math.min(n, 9) }, (_, i) => Math.round(i * (n-1) / Math.min(n-1, 8)));
  const xs = axis(w), zs = axis(d);
  function ground(wx: number, wz: number): number | null {
    // Bound the scan per column. Only count continuous soil rising at least
    // one full block above the blueprint base. Ignore floating roofs.
    for (let dy = 0; dy <= 8; dy++) {
      const b = blockAtCell(bot, { x: wx, y: y + dy, z: wz });
      if (!b) return null;
      if (soil.has(b.name) && b.boundingBox === 'block') continue;
      return dy >= 2 && (AIR_NAMES.has(b.name) || isReplaceableClutter(b.name)) ? y + dy - 1 : null;
    }
    return y+8; // lower bound, never guess the surface beyond this scan
  }
  const heights: number[] = [];
  function sample(dx: number, dz: number) {
    const top = ground(x + dx, z + dz);
    if (top !== null) heights.push(top);
  }
  // The bounding box includes the roof overhang. Count only solid floor
  // cells, otherwise a fully buried 7x5 floor under a 9x7 roof scores 55%.
  let count = 0;
  for (const dx of xs) for (const dz of zs) {
    const state = site.blueprint.layers[0][dz][dx];
    if (isStructureVoidState(state) || isAirState(state)) continue;
    count++;
    sample(dx, dz);
  }
  let area = '底层';
  if (count < 5 || heights.length < count * .6) {
    heights.length = 0;
    for (const dx of xs) { sample(dx, -1); sample(dx, d); }
    for (const dz of zs) { sample(-1, dz); sample(w, dz); }
    count = 2 * (xs.length + zs.length);
    area = '外圈';
    if (heights.length < count * .6) return null;
  }
  const top = heights.sort((a, b) => a - b)[Math.floor(heights.length / 2)];
  const suggestion = top === y + 8 ? '地表超出测量范围，先到地面复测。'
    : `地表方块约 Y${top}，若底层是地板，齐平试算 at:[${x},${top},${z}]，站立 Y${top+1}。核对门口净空和支撑。`;
  return `「${site.key}」基底 Y${y} 低于地表，${area} ${heights.length}/${count} 个采样点高出基底。未清场、未改绑。`
    + suggestion + (site.anchor ? '已绑定工地先检查现有建筑，改绑不会搬房子。' : '')
    + '仅明确设计地下空间才用 allowBuried:true；confirm 只确认冲突清理。';
}
