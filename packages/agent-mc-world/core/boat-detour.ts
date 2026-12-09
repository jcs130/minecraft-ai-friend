export interface BoatPoint { x: number; y: number; z: number }

const DIRS_8: readonly [number, number][] = [
  [1, 0], [0, 1], [-1, 0], [0, -1],
  [1, 1], [1, -1], [-1, 1], [-1, -1],
];

function smoothBoatPath(
  start: BoatPoint,
  raw: BoatPoint[],
  clear: (from: BoatPoint, to: BoatPoint) => boolean,
): BoatPoint[] {
  if (raw.length <= 1) return raw;
  const out: BoatPoint[] = [];
  let anchor = start;
  let i = 0;
  while (i < raw.length) {
    let furthest = i;
    for (let j = raw.length - 1; j > i; j--) {
      if (clear(anchor, raw[j])) { furthest = j; break; }
    }
    out.push(raw[furthest]);
    anchor = raw[furthest];
    i = furthest + 1;
  }
  return out;
}

function searchBoatDetour(
  start: BoatPoint,
  goal: BoatPoint,
  clear: (from: BoatPoint, to: BoatPoint) => boolean,
  spacing: number,
  radius: number,
  limit: number,
): BoatPoint[] | null {
  const distance = (p: BoatPoint) => Math.hypot(goal.x - p.x, goal.z - p.z);
  const initial = distance(start);
  if (!Number.isFinite(initial) || initial < 2.5) return null;
  type Node = { p: BoatPoint; ix: number; iz: number; g: number; parent: Node | null };
  const first: Node = { p: { ...start }, ix: 0, iz: 0, g: 0, parent: null };
  const open: Node[] = [first], best = new Map<string, number>([['0,0', 0]]);
  for (let expanded = 0; open.length && expanded < limit; expanded++) {
    open.sort((a, b) => a.g + distance(a.p) - b.g - distance(b.p));
    const n = open.shift()!;
    if (n.g !== best.get(`${n.ix},${n.iz}`)) continue;
    const d = distance(n.p);
    // Rejoin the original heading only after measurable progress AND a checked
    // clear forward segment. Lateral/brief reverse edges are allowed en route.
    const ahead = d > 0 ? { x: n.p.x + (goal.x - n.p.x) / d * Math.min(3, d),
      y: start.y, z: n.p.z + (goal.z - n.p.z) / d * Math.min(3, d) } : n.p;
    if (n.parent && (d <= 2.5 || (initial - d >= 2 && clear(n.p, ahead)))) {
      const path: BoatPoint[] = [];
      for (let p: Node | null = n; p?.parent; p = p.parent) path.push(p.p);
      return smoothBoatPath(start, path.reverse(), clear);
    }
    for (const [dx, dz] of DIRS_8) {
      const ix = n.ix + dx, iz = n.iz + dz;
      if (Math.hypot(ix * spacing, iz * spacing) > radius) continue;
      const stepCost = Math.hypot(dx, dz) * spacing;
      const key = `${ix},${iz}`, g = n.g + stepCost;
      if (g >= (best.get(key) ?? Infinity)) continue;
      const p = { x: start.x + ix * spacing, y: start.y, z: start.z + iz * spacing };
      if (!clear(n.p, p)) continue;
      best.set(key, g); open.push({ p, ix, iz, g, parent: n });
    }
  }
  return null;
}

/** A bounded, same-surface water detour; not a claim that an entire waterway is open.
 * Every edge is checked by the same hull/water probe used during execution.
 * Phase 1 searches a fine 0.5-block 8-way grid up to 8 blocks for tight gaps;
 * Phase 2 expands to a 1.0-block 8-way grid up to 18 blocks for wider river bends
 * and peninsulas, smoothing valid straight segments without emitting speculative paths.
 */
export function boatDetour(start: BoatPoint, goal: BoatPoint,
  clear: (from: BoatPoint, to: BoatPoint) => boolean): BoatPoint[] | null {
  return searchBoatDetour(start, goal, clear, 0.5, 8, 768)
    ?? searchBoatDetour(start, goal, clear, 1.0, 18, 1024);
}
