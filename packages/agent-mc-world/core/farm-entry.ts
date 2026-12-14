import { blockIdOf, isAirState, type NormalizedBlueprint } from './blueprint.ts';
import type { BlueprintDesk } from './skill-context.ts';

type Point = { x: number; y: number; z: number };
const barrier = /_(?:fence|wall)$/;

/** Rectangular crop plots only. A gap (including unknown geometry) is not proof
 * of an enclosure. A missing corner alone is not a walkable side entrance. */
export function enclosedFarm(plan: NormalizedBlueprint) {
  const [w, h, d] = plan.size_xyz;
  if (w < 3 || d < 3 || w * h * d > 32768) return;
  const id = (x: number, y: number, z: number) => blockIdOf(plan.layers[y]?.[z]?.[x] ?? '');
  for (let y = 0; y < h; y++) {
    if (!barrier.test(id(1, y, 0))) continue;
    const sides: Array<{x:number; z:number; dx:number; dz:number}> = [];
    for (let x = 1; x < w - 1; x++) sides.push({x,z:0,dx:0,dz:1}, {x,z:d-1,dx:0,dz:-1});
    for (let z = 1; z < d - 1; z++) sides.push({x:0,z,dx:1,dz:0}, {x:w-1,z,dx:-1,dz:0});
    if (!sides.every(p => barrier.test(id(p.x, y, p.z)))) continue;
    if (!plan.layers[y]!.some(row => row.some(s => blockIdOf(s) === 'minecraft:farmland'))) continue;
    const clear = (x:number, z:number) => [1,2].every(dy =>
      y + dy >= h || isAirState(id(x,y+dy,z)));
    const candidates = sides.filter(({x,z,dx,dz}) =>
      id(x+dx,y,z+dz) === 'minecraft:farmland' && clear(x,z) && clear(x+dx,z+dz));
    return {y, candidates};
  }
}

/** Only diagnose an observed obstacle at a bound site. Never grant permission
 * to dig or treat a design as evidence of an actual fence. */
export function farmRouteHint(desk: BlueprintDesk, start: Point, goal: {x:number; z:number; y?:number},
  visibleBarrier: (p: Point) => boolean): string | undefined {
  for (const key of desk.keys()) {
    const site = desk.get(key);
    if (!site?.anchor) continue;
    const [x,y,z] = site.anchor;
    const [w,h,d] = site.blueprint.size_xyz;
    if (goal.x < x || goal.x >= x+w || goal.z < z || goal.z >= z+d ||
        (goal.y != null && (goal.y < y-1 || goal.y > y+h+1)) ||
        start.x < x-5 || start.x > x+w+5 || start.z < z-5 || start.z > z+d+5 ||
        (start.x >= x+1 && start.x < x+w-1 && start.z >= z+1 && start.z < z+d-1)) continue;
    const plot = enclosedFarm(site.blueprint);
    if (!plot || Math.abs(start.y-y-plot.y) > 2) continue;
    for (const p of plot.candidates) {
      const cell = {x:x+p.x, y:y+plot.y, z:z+p.z};
      if (Math.hypot(cell.x+.5-start.x,cell.z+.5-start.z) > 4 || !visibleBarrier(cell)) continue;
      return `农田 ${key} 的图纸四边围死，近处 [${cell.x},${cell.y},${cell.z}] 可见围挡。先查实际入口，勿重复走向地基；若有权改建，先确认内外落脚和净空、备好栅栏门并同步改图，再换一格、开门实走。不要拆他人围栏。`;
    }
  }
}
