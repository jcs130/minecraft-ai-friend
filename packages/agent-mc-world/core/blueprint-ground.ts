import type { Bot } from 'mineflayer';
import type { BlueprintSite } from './skill-context.ts';
import { isAirState, isStructureVoidState, type PositionXYZ } from './blueprint.ts';
import { blockAtCell, AIR_NAMES, isReplaceableClutter } from './cell-facts.ts';

// Natural ground only. Roofs, floors, log piles and foliage are not a datum.
const soil = new Set(['grass_block', 'dirt', 'coarse_dirt', 'rooted_dirt', 'podzol', 'mycelium',
  'dirt_path', 'mud', 'clay', 'stone', 'granite', 'andesite', 'diorite', 'gravel', 'sand', 'red_sand',
  'sandstone', 'red_sandstone', 'snow_block', 'moss_block', 'tuff', 'deepslate', 'netherrack', 'end_stone']);

/** Detect a *broad* cut, not a loose block or a slope on one side. The inside
 * catches new sites; the untouched ring still works after someone cleared a pit.
 * Do not treat missing chunks as votes in favour of digging or report hidden
 * blocks. Return a suggestion only; relocating a binding is a separate action. */
export function buriedBlueprintNote(bot: Bot, site: BlueprintSite, anchor: Readonly<PositionXYZ>): string | null {
  const [w, h, d] = site.blueprint.size_xyz;
  if (site.blueprint.site_mode !== 'new' || h < 3 || w < 3 || d < 3) return null;
  const [x, y, z] = anchor;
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
