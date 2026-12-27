/** Compact geometry facts for a few candidate build/standing cells. No actions. */
import { BLOCK_FACES } from './geometry.ts';
import { observedCrop } from './crop-evidence.ts';

type Point = [number, number, number];
type Box = [number, number, number, number, number, number];
type Coverage = number | null;
type Material = {
  name: string;
  properties: Record<string, string | number | boolean> | null;
  collision: Box[] | null;
  liquid: boolean;
};
type Sample = { material: Material } | { unknown: string };
type Read = (cell: Point) => Sample;
const EPS = 1e-8;
const round = (n: number) => Math.round(n * 1e6) / 1e6;
const shapesOf = (s: Sample): Box[] | null => 'material' in s && s.material.collision?.every(b =>
  b.length === 6 && b.every(Number.isFinite) && [0, 1, 2].every(i => b[i] <= b[i + 3])) ? s.material.collision : null;

/** Union area on a unit face; overlapping boxes must not inflate coverage. */
function faceArea(shapes: Box[] | null, axis: number, positive: boolean): Coverage {
  if (shapes === null) return null;
  const [a, b] = [0, 1, 2].filter(i => i !== axis);
  const rects = shapes.filter(s => s[axis + 3] - s[axis] > EPS
    && Math.abs(s[axis + (positive ? 3 : 0)] - (positive ? 1 : 0)) < EPS)
    .map(s => [Math.max(0, s[a]), Math.max(0, s[b]), Math.min(1, s[a + 3]), Math.min(1, s[b + 3])])
    .filter(r => r[2] > r[0] && r[3] > r[1]);
  const edges = [...new Set(rects.flatMap(r => [r[0], r[2]]))].sort((x, y) => x - y);
  let area = 0;
  for (let i = 1; i < edges.length; i++) {
    const x = (edges[i - 1] + edges[i]) / 2;
    const intervals = rects.filter(r => r[0] <= x && r[2] >= x).map(r => [r[1], r[3]]).sort((u, v) => u[0] - v[0]);
    let end = 0, length = 0;
    for (const [lo, hi] of intervals) { length += Math.max(0, hi - Math.max(lo, end)); end = Math.max(end, hi); }
    area += (edges[i] - edges[i - 1]) * length;
  }
  return round(area);
}

const overlaps = (a: Box, b: Box) => [0, 1, 2].every(i => a[i] < b[i + 3] - EPS && a[i + 3] > b[i] + EPS);

/** A requested cell can be the step itself or the air just below/above it. */
function stepLanding(read: Read, at: Point) {
  let blocked: { supportAt: Point; topY: number; clearance: 'blocked'; next: null } | null = null;
  for (const offset of [0, -1, 1]) {
    const supportAt: Point = [at[0], at[1] + offset, at[2]];
    const support = read(supportAt);
    if (!('material' in support) || !/_(slab|stairs)$/.test(support.material.name)
        || support.material.properties?.waterlogged === true || support.material.properties?.waterlogged === 'true') continue;
    const shapes = shapesOf(support);
    if (!shapes?.length) continue;
    const topY = round(supportAt[1] + Math.max(...shapes.map(shape => shape[4])));
    if (topY < at[1]) continue;
    const position: Point = [at[0] + .5, topY, at[2] + .5];
    const body = spatialBody(read, position);
    // On ordinary stairs, half of a centered 0.6×0.6 footprint reaches the upper tread.
    if (body.supportArea < .18 - EPS) continue;
    if (body.collision || body.water || body.hazard) {
      blocked ??= { supportAt, topY, clearance: 'blocked', next: null };
      continue;
    }
    const feet: Point = [at[0], Math.floor(topY), at[2]];
    return {
      supportAt, topY,
      clearance: body.unknown ? 'unknown' as const : 'clear' as const,
      next: {
        skill: 'goto' as const, at: feet, exact: true as const,
        // An exact goto accepts integer cells; it cannot verify fractional height.
        ...((body.unknown || !Number.isInteger(topY)) ? { dryRun: true as const, walkOnly: true as const } : {}),
      },
    };
  }
  return blocked;
}

export function spatialSites(read: Read, sites: Point[]) {
  return sites.map(at => {
    const target = read(at), belowAt: Point = [at[0], at[1] - 1, at[2]], below = read(belowAt);
    const belowShapes = shapesOf(below);
    const faces = Object.entries(BLOCK_FACES).flatMap(([face, delta]) => {
      const direction = delta, axis = direction.findIndex(n => n !== 0);
      const ref = at.map((n, i) => n - direction[i]) as Point;
      const sample = read(ref), area = faceArea(shapesOf(sample), axis, direction[axis] > 0);
      // Known zero-area faces add no useful candidates; unknown faces remain explicit.
      return area === 0 ? [] : [{ ref, face, block: 'material' in sample ? sample.material.name : null, area }];
    });
    const bodyBox: Box = [at[0] + .2, at[1], at[2] + .2, at[0] + .8, at[1] + 1.8, at[2] + .8];
    const blockers: { at: Point; block: string }[] = [], fluids: { at: Point; block: string }[] = [];
    let unknown = 0;
    // Reuse the collar sample. Querying soil never authorizes a hidden plant lookup.
    let crop='material' in target
      ? observedCrop(at,target.material.name,target.material.properties?.age) : undefined;
    // Owner-cell collar includes fences/walls protruding above their own cell.
    for (let x = at[0] - 1; x <= at[0] + 1; x++) for (let y = at[1] - 1; y <= at[1] + 2; y++) for (let z = at[2] - 1; z <= at[2] + 1; z++) {
      const cell: Point = [x, y, z], sample = read(cell), shapes = shapesOf(sample);
      if (shapes === null) unknown++;
      if (!('material' in sample)) continue;
      const block = sample.material;
      if (x===at[0] && z===at[2] && y===at[1]+1 && 'material' in target && target.material.name==='farmland')
        crop=observedCrop(cell,block.name,block.properties?.age);
      if (shapes?.some(s => overlaps(bodyBox, s.map((n, i) => n + cell[i % 3]) as Box))) blockers.push({ at: cell, block: block.name });
      if ((block.liquid || block.properties?.waterlogged === true || block.properties?.waterlogged === 'true')
        && overlaps(bodyBox, [x, y, z, x + 1, y + 1, z + 1])) fluids.push({ at: cell, block: block.name });
    }
    const landing = stepLanding(read, at);
    return {
      at,
      observation: { target: 'unknown' in target ? target.unknown : 'observed', below: 'unknown' in below ? below.unknown : 'observed' },
      target: 'material' in target ? { block: target.material.name,
        ...(target.material.properties && Object.keys(target.material.properties).length ? { properties: target.material.properties } : {}) } : null,
      below: { block: 'material' in below ? below.material.name : null,
        topY: belowShapes?.length ? round(belowAt[1] + Math.max(...belowShapes.map(s => s[4]))) : null,
        topArea: faceArea(belowShapes, 1, true) },
      faces,
      body: { clear: blockers.length ? false : unknown ? null : true,
        blockers: blockers.length, hits: blockers.slice(0, 3), unknown,
        fluids: fluids.length, fluidHits: fluids.slice(0, 3) },
      ...(crop ? {crop} : {}),
      ...(landing ? { landing } : {}),
    };
  });
}

/** Actual (unrounded) player volume, including collision owners protruding from below.
 * A swept end is conservative at diagonal corners; unknown geometry fails closed.
 */
export function spatialBody(read: Read, at: Point, end: Point = at) {
  const box: Box = [Math.min(at[0], end[0]) - .3, Math.min(at[1], end[1]), Math.min(at[2], end[2]) - .3,
    Math.max(at[0], end[0]) + .3, Math.max(at[1], end[1]) + 1.8, Math.max(at[2], end[2]) + .3];
  const destinationBox: Box = [end[0] - .3, end[1], end[2] - .3, end[0] + .3, end[1] + 1.8, end[2] + .3];
  let unknown = false, collision = false, water = false, hazard = false, supportArea = 0, waterSupportArea = 0;
  for (let x = Math.floor(box[0]) - 1; x <= Math.floor(box[3]) + 1; x++)
    for (let y = Math.floor(box[1]) - 1; y <= Math.floor(box[4]); y++)
      for (let z = Math.floor(box[2]) - 1; z <= Math.floor(box[5]) + 1; z++) {
        const sample = read([x, y, z]), shapes = shapesOf(sample);
        if (shapes === null) unknown = true;
        if (!('material' in sample)) continue;
        const material = sample.material;
        const touching = overlaps(box, [x, y, z, x + 1, y + 1, z + 1]);
        if (touching && ['lava', 'fire', 'soul_fire', 'cactus', 'sweet_berry_bush', 'powder_snow'].includes(material.name)) hazard = true;
        if (overlaps(destinationBox, [x, y, z, x + 1, y + 1, z + 1]) && (['water', 'bubble_column', 'seagrass', 'tall_seagrass', 'kelp', 'kelp_plant'].includes(material.name)
          || material.properties?.waterlogged === true || material.properties?.waterlogged === 'true')) water = true;
        if (material.name === 'magma_block' && overlaps([box[0], box[1] - .05, box[2], box[3], box[4], box[5]], [x, y, z, x + 1, y + 1, z + 1])) hazard = true;
        if (shapes?.some(shape => overlaps(box, shape.map((n, i) => n + [x, y, z][i % 3]) as Box))) collision = true;
        if (['water', 'bubble_column', 'seagrass', 'tall_seagrass', 'kelp', 'kelp_plant'].includes(material.name)
          && y < end[1] - EPS && y + 1 >= end[1] - EPS) {
          waterSupportArea += Math.max(0, Math.min(x + 1, end[0] + .3) - Math.max(x, end[0] - .3))
            * Math.max(0, Math.min(z + 1, end[2] + .3) - Math.max(z, end[2] - .3));
        }
        // Clip top faces to the destination footprint; faceArea unions overlapping shapes.
        if (shapes) {
          const clipped = shapes.filter(shape => Math.abs(y + shape[4] - end[1]) < EPS).map(shape => [
            Math.max(shape[0], end[0] - .3 - x), 0, Math.max(shape[2], end[2] - .3 - z),
            Math.min(shape[3], end[0] + .3 - x), 1, Math.min(shape[5], end[2] + .3 - z),
          ] as Box).filter(shape => shape[3] > shape[0] && shape[5] > shape[2]);
          supportArea += faceArea(clipped, 1, true) ?? 0;
        }
      }
  return { unknown, collision, water, hazard, supportArea,
    supported: supportArea >= .36 - 1e-6, wetSupport: supportArea + waterSupportArea >= .36 - 1e-6 };
}
