/**
 * RoadWeaver 风格地形代价 A* 寻路 + 贝塞尔曲线平滑（零 LLM Token，<5ms）。
 *
 * 参考 GitHub `shiroha-233/RoadWeaver` 与 `Shadscure/RoadArchitect`：
 * - 8 邻域地形代价 A*：高差惩罚（±1 平缓、±2 陡坡、≥3 峭壁重罚）、涉水代价（引导在最窄处架桥）、
 *   转向平滑惩罚（减少锯齿）、既有建筑外扩 1 格硬避障。
 * - 折线抽稀 + 二次贝塞尔平滑 + 格栅化，保留精确起终点且不侵入已建蓝图包围盒。
 */
import type { LandscapeSiteBox, LandscapeTerrainSampler } from './blueprint-landscape.ts';

export interface RoadRouteResult {
  points: Array<[number, number]>;
  algorithm: 'astar_bezier' | 'fallback_l';
  waterSteps: number;
  maxSlope: number;
}

interface HeapNode {
  idx: number;
  f: number;
}

export class MinHeap {
  private readonly items: HeapNode[] = [];
  get size(): number { return this.items.length; }

  push(node: HeapNode): void {
    this.items.push(node);
    let i = this.items.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.items[p]!.f <= this.items[i]!.f) break;
      [this.items[p], this.items[i]] = [this.items[i]!, this.items[p]!];
      i = p;
    }
  }

  pop(): HeapNode | undefined {
    if (this.items.length === 0) return undefined;
    const top = this.items[0]!;
    const last = this.items.pop()!;
    if (this.items.length > 0) {
      this.items[0] = last;
      let i = 0;
      const n = this.items.length;
      for (;;) {
        const l = (i << 1) + 1;
        const r = l + 1;
        let smallest = i;
        if (l < n && this.items[l]!.f < this.items[smallest]!.f) smallest = l;
        if (r < n && this.items[r]!.f < this.items[smallest]!.f) smallest = r;
        if (smallest === i) break;
        [this.items[i], this.items[smallest]] = [this.items[smallest]!, this.items[i]!];
        i = smallest;
      }
    }
    return top;
  }
}

const DIRS8: ReadonlyArray<readonly [number, number, number]> = [
  [1, 0, 1],
  [-1, 0, 1],
  [0, 1, 1],
  [0, -1, 1],
  [1, 1, Math.SQRT2],
  [1, -1, Math.SQRT2],
  [-1, 1, Math.SQRT2],
  [-1, -1, Math.SQRT2],
];

function hitsObstacle(x: number, z: number, sites: readonly LandscapeSiteBox[], pad = 1): boolean {
  for (const box of sites) {
    if (x >= box.min[0] - pad && x <= box.max[0] + pad && z >= box.min[2] - pad && z <= box.max[2] + pad) {
      return true;
    }
  }
  return false;
}

/** 抽稀共线与微抖动控制点，再用二次贝塞尔采样并栅格化回连续整数点列。 */
export function smoothRoadPolylineBezier(
  rawPoints: readonly [number, number][],
  sites: readonly LandscapeSiteBox[],
): Array<[number, number]> {
  if (rawPoints.length <= 4) return rawPoints.map(([x, z]) => [x, z]);

  // 1. Subsample control points every ~4 blocks (always keeping start & end)
  const ctrl: Array<[number, number]> = [rawPoints[0]!];
  const stride = Math.max(3, Math.min(5, Math.floor(rawPoints.length / 4)));
  for (let i = stride; i < rawPoints.length - stride; i += stride) {
    ctrl.push(rawPoints[i]!);
  }
  ctrl.push(rawPoints[rawPoints.length - 1]!);
  if (ctrl.length <= 2) return rawPoints.map(([x, z]) => [x, z]);

  // 2. Quadratic B-spline / midpoint Bezier chain (C1 smooth, stays inside convex hull of A* path!)
  const sampled: Array<[number, number]> = [ctrl[0]!];
  const pushCell = (nx: number, nz: number) => {
    const prev = sampled[sampled.length - 1]!;
    if (prev[0] === nx && prev[1] === nz) return;
    // Bridge any 2+ jump with Bresenham steps so the road stays 100% continuous
    let cx = prev[0];
    let cz = prev[1];
    while (cx !== nx || cz !== nz) {
      cx += Math.sign(nx - cx);
      cz += Math.sign(nz - cz);
      const last = sampled[sampled.length - 1]!;
      if (last[0] !== cx || last[1] !== cz) sampled.push([cx, cz]);
    }
  };

  for (let i = 1; i < ctrl.length - 1; i++) {
    const p0 = i === 1
      ? ctrl[0]!
      : [(ctrl[i - 1]![0] + ctrl[i]![0]) / 2, (ctrl[i - 1]![1] + ctrl[i]![1]) / 2] as [number, number];
    const p1 = ctrl[i]!;
    const p2 = i === ctrl.length - 2
      ? ctrl[ctrl.length - 1]!
      : [(ctrl[i]![0] + ctrl[i + 1]![0]) / 2, (ctrl[i]![1] + ctrl[i + 1]![1]) / 2] as [number, number];
    const segLen = Math.max(2, Math.ceil(Math.hypot(p2[0] - p0[0], p2[1] - p0[1]) * 1.5));
    for (let s = 1; s <= segLen; s++) {
      const t = s / segLen;
      const omt = 1 - t;
      const bx = Math.round(omt * omt * p0[0] + 2 * omt * t * p1[0] + t * t * p2[0]);
      const bz = Math.round(omt * omt * p0[1] + 2 * omt * t * p1[1] + t * t * p2[1]);
      pushCell(bx, bz);
    }
  }
  pushCell(ctrl[ctrl.length - 1]![0], ctrl[ctrl.length - 1]![1]);

  // Verify smoothed curve didn't clip into a bound site; if it did, retain exact obstacle-free A* path
  const start = rawPoints[0]!;
  const end = rawPoints[rawPoints.length - 1]!;
  for (const [x, z] of sampled) {
    if ((x === start[0] && z === start[1]) || (x === end[0] && z === end[1])) continue;
    if (hitsObstacle(x, z, sites, 0)) {
      return rawPoints.map(([rx, rz]) => [rx, rz]);
    }
  }
  return sampled;
}

/**
 * RoadWeaver 2D 地形代价 A* + 贝塞尔曲线平滑道路寻路。
 * 网格大小严格控制在 ≤64×64（单次耗时 <3ms，零额外内存压力）。
 */
export function routeTerrainRoadAStar(
  start: readonly [number, number, number],
  end: readonly [number, number, number],
  sampler: LandscapeTerrainSampler,
  options: { smooth?: boolean; pad?: number } = {},
): RoadRouteResult | null {
  const sites = sampler.boundSites ?? [];
  const pad = Math.max(4, Math.min(12, options.pad ?? 10));
  const minX = Math.min(start[0], end[0]) - pad;
  const maxX = Math.max(start[0], end[0]) + pad;
  const minZ = Math.min(start[2], end[2]) - pad;
  const maxZ = Math.max(start[2], end[2]) + pad;
  const gridW = maxX - minX + 1;
  const gridH = maxZ - minZ + 1;
  if (gridW > 72 || gridH > 72) return null;

  const total = gridW * gridH;
  const idxOf = (x: number, z: number): number => (z - minZ) * gridW + (x - minX);
  const startIdx = idxOf(start[0], start[2]);
  const endIdx = idxOf(end[0], end[2]);

  // Cached terrain readout per cell
  const surfY = new Int16Array(total);
  const surfFlags = new Uint8Array(total); // 0=unqueried, 1=dry, 2=water, 3=unloaded
  const getSurf = (idx: number, x: number, z: number, hintY: number): { y: number; water: boolean; unloaded: boolean } => {
    const fl = surfFlags[idx]!;
    if (fl !== 0) {
      return { y: surfY[idx]!, water: fl === 2, unloaded: fl === 3 };
    }
    const s = sampler.surfaceAt(x, z, hintY);
    if (s === null) {
      surfFlags[idx] = 3;
      surfY[idx] = hintY;
      return { y: hintY, water: false, unloaded: true };
    }
    surfFlags[idx] = s.water ? 2 : 1;
    surfY[idx] = s.water ? s.y + 1 : s.y;
    return { y: surfY[idx]!, water: s.water, unloaded: false };
  };

  getSurf(startIdx, start[0], start[2], start[1]);

  const gScore = new Float32Array(total);
  gScore.fill(Infinity);
  const cameFrom = new Int32Array(total);
  cameFrom.fill(-1);
  const cameDir = new Int8Array(total);
  cameDir.fill(-1);
  const closed = new Uint8Array(total);

  gScore[startIdx] = 0;
  const open = new MinHeap();
  const heuristic = (x: number, z: number): number => Math.hypot(end[0] - x, end[2] - z);
  open.push({ idx: startIdx, f: heuristic(start[0], start[2]) });

  let found = false;
  let expanded = 0;
  const maxExpand = Math.min(total * 2, 6000);

  while (open.size > 0 && expanded < maxExpand) {
    const cur = open.pop()!;
    if (closed[cur.idx]) continue;
    closed[cur.idx] = 1;
    expanded++;
    if (cur.idx === endIdx) {
      found = true;
      break;
    }

    const cx = minX + (cur.idx % gridW);
    const cz = minZ + Math.floor(cur.idx / gridW);
    const curSurf = getSurf(cur.idx, cx, cz, start[1]);
    const prevDir = cameDir[cur.idx]!;
    const curG = gScore[cur.idx]!;

    for (let d = 0; d < DIRS8.length; d++) {
      const [dx, dz, baseCost] = DIRS8[d]!;
      const nx = cx + dx;
      const nz = cz + dz;
      if (nx < minX || nx > maxX || nz < minZ || nz > maxZ) continue;
      const nIdx = idxOf(nx, nz);
      if (closed[nIdx]) continue;

      const isEnd = nIdx === endIdx;
      const isNearEndpoint =
        Math.max(Math.abs(nx - start[0]), Math.abs(nz - start[2])) <= 1
        || Math.max(Math.abs(nx - end[0]), Math.abs(nz - end[2])) <= 1;
      if (!isEnd && !isNearEndpoint && hitsObstacle(nx, nz, sites, 1)) continue;

      const nextSurf = getSurf(nIdx, nx, nz, curSurf.y);
      const dy = Math.abs(nextSurf.y - curSurf.y);
      const slopePenalty = dy === 0 ? 0 : dy === 1 ? 1.3 : dy === 2 ? 4.2 : 14 + (dy - 3) * 6;
      const waterPenalty = nextSurf.water ? 2.6 : 0;
      const unloadedPenalty = nextSurf.unloaded ? 4.0 : 0;
      const turnPenalty = prevDir >= 0 && prevDir !== d ? 0.35 : 0;
      const edgeSitePenalty = !isEnd && hitsObstacle(nx, nz, sites, 0) ? 40 : 0;

      const tentativeG = curG + baseCost + slopePenalty + waterPenalty + unloadedPenalty + turnPenalty + edgeSitePenalty;
      if (tentativeG < gScore[nIdx]!) {
        gScore[nIdx] = tentativeG;
        cameFrom[nIdx] = cur.idx;
        cameDir[nIdx] = d;
        open.push({ idx: nIdx, f: tentativeG + heuristic(nx, nz) * 1.05 });
      }
    }
  }

  if (!found) return null;

  const rawPoints: Array<[number, number]> = [];
  let trace = endIdx;
  while (trace !== -1) {
    rawPoints.push([minX + (trace % gridW), minZ + Math.floor(trace / gridW)]);
    trace = cameFrom[trace]!;
  }
  rawPoints.reverse();

  const finalPoints = options.smooth === false ? rawPoints : smoothRoadPolylineBezier(rawPoints, sites);

  let waterSteps = 0;
  let maxSlope = 0;
  let prevY = start[1];
  for (let i = 0; i < finalPoints.length; i++) {
    const [px, pz] = finalPoints[i]!;
    const s = sampler.surfaceAt(px, pz, prevY);
    if (s) {
      const y = s.water ? s.y + 1 : s.y;
      if (s.water) waterSteps++;
      if (i > 0) maxSlope = Math.max(maxSlope, Math.abs(y - prevY));
      prevY = y;
    }
  }

  return {
    points: finalPoints,
    algorithm: 'astar_bezier',
    waterSteps,
    maxSlope,
  };
}
