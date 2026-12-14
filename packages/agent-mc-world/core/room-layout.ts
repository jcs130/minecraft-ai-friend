import { blockIdOf, isAirState, normalizeBlockName } from './blueprint.ts';
import { blueprintCollisionShapes } from './blueprint-registry.ts';
import { isGravityBlock } from './scaffold-material.ts';

const sides = [[0, -1, 'north'], [1, 0, 'east'], [0, 1, 'south'], [-1, 0, 'west']] as const;

/** Proposed world cells only. A structure_void leaves the real terrain unknown.
 * Enter through an existing opening and reject leaks in the two-high enclosure. */
export function roomLayout(
  blueprint: { layers: readonly (readonly (readonly string[])[])[] },
  anchor: readonly number[],
): string | null {
  const { layers } = blueprint;
  const h = layers.length, d = layers[0]?.length ?? 0, w = layers[0]?.[0]?.length ?? 0;
  if (anchor.length !== 3 || ![0, 1, 2].every(i => Number.isSafeInteger(anchor[i]) && Math.abs(anchor[i]) <= 30_000_000)
    || w < 5 || d < 5 || h < 4 || Math.max(w, d, h) > 64 || w * d * h > 4096) return null;
  const inside = (x: number, z: number) => x >= 0 && x < w && z >= 0 && z < d;
  const key = (x: number, z: number) => z * w + x;
  const top = new Int16Array(w * d).fill(-1);
  const blocks: string[] = [];
  const solid = new Set<string>();
  const names = new Map<string, string>();
  for (let y = 0; y < h; y++) {
    if (layers[y]?.length !== d) return null;
    for (let z = 0; z < d; z++) {
      if (layers[y][z]?.length !== w) return null;
      for (let x = 0; x < w; x++) {
        const raw = layers[y][z][x];
        if (typeof raw !== 'string' || !raw || raw.length > 256) return null;
        const state = normalizeBlockName(raw);
        if (!names.has(state)) {
          if (names.size >= 128) return null;
          const id = blockIdOf(state).replace(/^minecraft:/, '');
          names.set(state, id);
          if (!isAirState(state) && !isGravityBlock(id) && !['magma_block', 'powder_snow'].includes(id)) {
            try {
              const shapes = blueprintCollisionShapes(state);
              if (shapes?.length === 1 && shapes[0].join(',') === '0,0,0,1,1,1') solid.add(state);
            } catch { return null; }
          }
        }
        blocks.push(state);
        if (solid.has(state)) top[key(x, z)] = y;
      }
    }
  }
  const at = (x: number, y: number, z: number) => blocks[y * d * w + key(x, z)];
  const world = (x: number, y: number, z: number) => `[${anchor[0] + x},${anchor[1] + y},${anchor[2] + z}]`;
  let attempts = 0;
  for (let y = 1; y < h - 2; y++) {
    const open = (x: number, z: number) => isAirState(at(x, y, z)) && isAirState(at(x, y + 1, z));
    const floor = (x: number, z: number) => solid.has(at(x, y - 1, z));
    const window = (x: number, z: number) => /(?:^|_)(?:glass|glass_pane|iron_bars|fence)$/.test(names.get(at(x, y + 1, z))!);
    const wall = (x: number, z: number) => inside(x, z) && solid.has(at(x, y, z))
      && (solid.has(at(x, y + 1, z)) || window(x, z));
    // An interior partition can have a clear cell immediately behind it.
    // Require a clear line all the way to the edge for exterior openings.
    const facesOutside = (x: number, z: number, dx: number, dz: number, door: boolean) => {
      for (let u = x + dx, v = z + dz; inside(u, v); u += dx, v += dz) {
        if (door ? !open(u, v) : !isAirState(at(u, y + 1, v))) return false;
      }
      return true;
    };
    for (let z = 0; z < d; z++) for (let x = 0; x < w; x++) {
      if (!floor(x, z) || !open(x, z) || top[key(x, z)] < y + 2) continue;
      for (const [dx, dz, side] of sides) {
        const ix = x - dx, iz = z - dz, ox = x + dx, oz = z + dz;
        if (!inside(ix, iz) || !open(ix, iz) || !floor(ix, iz)
          || !wall(x + dz, z - dx) || !wall(x - dz, z + dx)
          || (inside(ox, oz) && !open(ox, oz))) continue;
        if (++attempts > 16) return null;
        if (!facesOutside(x, z, dx, dz, true)) continue;
        const cells = [[ix, iz]];
        const seen = new Set([key(ix, iz)]);
        let sealed = true, pane = '', paneRank = 0;
        for (let i = 0; i < cells.length && sealed; i++) {
          const [u, v] = cells[i];
          if (top[key(u, v)] < y + 2) { sealed = false; break; }
          for (const [a, b] of sides) {
            const nx = u + a, nz = v + b;
            if (nx === x && nz === z) continue;
            if (!inside(nx, nz)) { sealed = false; break; }
            if (wall(nx, nz)) {
              const rank = names.get(at(nx, y + 1, nz))!.includes('glass') ? 3 : window(nx, nz) ? 2 : 1;
              if (rank > paneRank && facesOutside(nx, nz, a, b, false)) {
                pane = world(nx, y + 1, nz);
                paneRank = rank;
              }
              continue;
            }
            if (!open(nx, nz) || !floor(nx, nz)) { sealed = false; break; }
            const k = key(nx, nz);
            if (!seen.has(k)) { seen.add(k); cells.push([nx, nz]); }
          }
        }
        if (!sealed || !pane || cells.length < 9) continue;
        // Keep the entrance clear. Prefer a bed along the far wall, with
        // another row of floor space beside it.
        for (const [u, v] of cells.reverse()) {
          for (const [a, b, facing] of sides) {
            if (a * dx + b * dz !== 0 || (x - u) * dx + (z - v) * dz < 3) continue;
            if (![0, 1, 2].every(i => [0, 1, 2].every(j => {
              const tx = u + a * i + dx * j, tz = v + b * i + dz * j;
              return inside(tx, tz) && seen.has(key(tx, tz));
            }))) continue;
            const step = inside(ox, oz) && floor(ox, oz) ? '' : '，外侧支撑未确认，若高出地面先核对屋外步级';
            return `蓝图候选（世界坐标，留空处须现场核对净空和支撑，勿直接拆改）：床脚${world(u, y, v)}→床头${world(u + a, y, v + b)} facing=${facing}；`
              + `门洞下${world(x, y, z)}上${world(x, y + 1, z)}，朝外${side}，外侧脚格${world(ox, y, oz)}、门槛支撑${world(ox, y - 1, oz)}${step}；窗位${pane}（核对是否有玻璃）。`;
          }
        }
      }
    }
  }
  return null;
}
