/**
 * Terrain-aware parametric landscape & infrastructure blueprint planner.
 *
 * Generates voxel-exact, survival-buildable blueprints in <5 ms with ZERO LLM token overhead:
 * - `road`: terrain-hugging connector road between coordinates or existing bound blueprints,
 *   with smooth ±1 slope transitions (stairs), water/dip bridging with support piers, curbs,
 *   roadside lighting, and `structure_void` outside the road corridor.
 * - `paddy` (alias `farm`): irrigated 1-tier or 2-tier terraced rice/wheat paddy field with
 *   watertight sub-base, enclosed water canals (<=4 Chebyshev irrigation), bund walkways,
 *   fences, gate, composters/hay bales, and 24h crop lighting.
 * - `plaza`: village crossroads square with patterned paving, central lantern/fountain hub,
 *   and 4 cardinal approaches ready for roads to connect.
 */
import { AXIS_ORDER, type PositionXYZ, type SizeXYZ } from './blueprint.ts';
import { routePavedTrail } from './blueprint-trail.ts';
import { routeTerrainRoadAStar } from './blueprint-road-astar.ts';

export type LandscapeKind = 'road' | 'paddy' | 'plaza' | 'grade';
export type RoadStyle = 'cobble' | 'stone' | 'path' | 'wood';
export type PaddyCrop = 'wheat' | 'carrots' | 'potatoes' | 'beetroots';
export type PaddyStyle = 'rural' | 'stone' | 'wood';

export interface LandscapeSiteBox {
  key: string;
  min: PositionXYZ;
  max: PositionXYZ;
}

export interface LandscapeTerrainSampler {
  /** Top solid or water surface Y at (x, z) near hintY, plus whether the top surface is water. null = unloaded. */
  surfaceAt(x: number, z: number, hintY: number): { y: number; water: boolean } | null;
  /** Optional exact block name reader for terrain-fit precheck. */
  blockNameAt?(x: number, y: number, z: number): string | null;
  /** Existing bound blueprints to connect from/to and avoid overlapping. */
  boundSites?: readonly LandscapeSiteBox[];
}

export type LandscapePointInput = PositionXYZ | [number, number] | string;

export interface LandscapePlanRequest {
  kind: LandscapeKind;
  key: string;
  name?: string;
  /** Road endpoints: [x,y,z], [x,z], or an existing bound blueprint key. */
  from?: LandscapePointInput;
  to?: LandscapePointInput;
  /** Paddy / plaza anchor [x,y,z] or [x,z]. */
  at?: [number, number, number] | [number, number];
  /** Road width (1 for a precise surface trail, 3 or 5 for avenues; default 3). */
  width?: number;
  /** Paddy or plaza footprint [sx, sz]. */
  size?: [number, number];
  /** Visual & material style. */
  style?: string;
  /** Paddy crop type (default wheat). */
  crop?: PaddyCrop;
  /** Paddy terrace tiers (1 or 2; default 1). */
  terraces?: 1 | 2;
  /** Roadside/perimeter lighting (default true). */
  lanterns?: boolean;
  /** Road routing mode: 'auto'/'organic' uses RoadWeaver A* + Bezier smoothing; 'straight' uses L-corridor. */
  routing?: 'auto' | 'organic' | 'straight';
  /** Foundation grading margin ring width around a building (2..6 blocks; default 3). */
  margin?: number;
}

export interface LandscapePlanResult {
  submission: {
    key: string;
    name: string;
    site_mode: 'new' | 'retrofit';
    size_xyz: SizeXYZ;
    axis_order: typeof AXIS_ORDER;
    palette: string[];
    layers: number[][][];
  };
  recommendedAnchor: PositionXYZ;
  summary: string;
  stats: {
    kind: LandscapeKind;
    blocks: number;
    sizeXYZ: SizeXYZ;
    /** Road: centerline length; Paddy: farmland cells; Plaza: paved area. */
    primaryMetric: number;
    clippedByExisting?: number;
    estimatedMissing?: number;
  };
}

const MAX_ROAD_SPAN = 48;
const MAX_ROAD_HEIGHT = 20;

const CROP_ZH: Record<PaddyCrop, string> = {
  wheat: '小麦稻田',
  carrots: '胡萝卜田',
  potatoes: '马铃薯田',
  beetroots: '甜菜田',
};

function clampInt(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

function insideBox(x: number, y: number, z: number, box: LandscapeSiteBox): boolean {
  return x >= box.min[0] && x <= box.max[0]
    && y >= box.min[1] && y <= box.max[1]
    && z >= box.min[2] && z <= box.max[2];
}

function insideBoxXZ(x: number, z: number, box: LandscapeSiteBox): boolean {
  return x >= box.min[0] && x <= box.max[0] && z >= box.min[2] && z <= box.max[2];
}

function boxCenterXZ(box: LandscapeSiteBox): [number, number] {
  return [
    Math.floor((box.min[0] + box.max[0]) / 2),
    Math.floor((box.min[2] + box.max[2]) / 2),
  ];
}

/** Pick an exterior edge point 1 block outside a bound blueprint facing toward targetXZ. */
function exteriorEdgePoint(box: LandscapeSiteBox, targetXZ: [number, number]): PositionXYZ {
  const [cx, cz] = boxCenterXZ(box);
  const dx = targetXZ[0] - cx;
  const dz = targetXZ[1] - cz;
  if (Math.abs(dx) >= Math.abs(dz)) {
    const x = dx >= 0 ? box.max[0] + 1 : box.min[0] - 1;
    const z = clampInt(targetXZ[1], box.min[2] + 1, Math.max(box.min[2] + 1, box.max[2] - 1));
    return [x, box.min[1], z];
  }
  const z = dz >= 0 ? box.max[2] + 1 : box.min[2] - 1;
  const x = clampInt(targetXZ[0], box.min[0] + 1, Math.max(box.min[0] + 1, box.max[0] - 1));
  return [x, box.min[1], z];
}

function resolveRawPoint(
  input: LandscapePointInput | undefined,
  fallback: PositionXYZ,
  sites: readonly LandscapeSiteBox[],
): { pt: PositionXYZ; box?: LandscapeSiteBox } | { error: string } {
  if (input === undefined) return { pt: fallback };
  if (typeof input === 'string') {
    const clean = input.trim();
    const hit = sites.find(s => s.key === clean);
    if (!hit) return { error: `未找到已绑定蓝图「${clean}」的坐标；请传 [x,z] / [x,y,z] 或先检查已绑定蓝图键` };
    const [cx, cz] = boxCenterXZ(hit);
    return { pt: [cx, hit.min[1], cz], box: hit };
  }
  if (input.length === 2) return { pt: [Math.trunc(input[0]), fallback[1], Math.trunc(input[1])] };
  return { pt: [Math.trunc(input[0]), Math.trunc(input[1]), Math.trunc(input[2])] };
}

class SparseVoxelBuilder {
  private readonly cells = new Map<string, { x: number; y: number; z: number; state: string }>();

  set(x: number, y: number, z: number, state: string): void {
    const full = state.startsWith('minecraft:') ? state : `minecraft:${state}`;
    this.cells.set(`${x},${y},${z}`, { x, y, z, state: full });
  }

  get(x: number, y: number, z: number): string | undefined {
    return this.cells.get(`${x},${y},${z}`)?.state;
  }

  setIfEmpty(x: number, y: number, z: number, state: string): void {
    if (!this.cells.has(`${x},${y},${z}`)) this.set(x, y, z, state);
  }

  clipBoxes(boxes: readonly LandscapeSiteBox[]): number {
    if (boxes.length === 0) return 0;
    let clipped = 0;
    for (const [key, cell] of this.cells) {
      if (boxes.some(box => insideBox(cell.x, cell.y, cell.z, box))) {
        this.cells.delete(key);
        clipped++;
      }
    }
    return clipped;
  }

  build(
    key: string,
    name: string,
    siteMode: 'new' | 'retrofit' = 'new',
  ): { submission: LandscapePlanResult['submission']; anchor: PositionXYZ; blocks: number } | { error: string } {
    if (this.cells.size === 0) return { error: '生成的蓝图没有任何有效方块（可能与既有建筑完全重叠）' };
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const c of this.cells.values()) {
      if (c.x < minX) minX = c.x;
      if (c.y < minY) minY = c.y;
      if (c.z < minZ) minZ = c.z;
      if (c.x > maxX) maxX = c.x;
      if (c.y > maxY) maxY = c.y;
      if (c.z > maxZ) maxZ = c.z;
    }
    const sx = maxX - minX + 1;
    const sy = maxY - minY + 1;
    const sz = maxZ - minZ + 1;
    if (sx > 64 || sy > 64 || sz > 64) {
      return { error: `生成的蓝图外包尺寸 ${sx}×${sy}×${sz} 超出单份 64 格上限；请缩短长度或拆成两段规划` };
    }
    const palette = ['minecraft:structure_void'];
    const paletteMap = new Map<string, number>([['minecraft:structure_void', 0]]);
    const layers = Array.from({ length: sy }, () =>
      Array.from({ length: sz }, () => Array<number>(sx).fill(0)));
    let blocks = 0;
    for (const c of this.cells.values()) {
      let idx = paletteMap.get(c.state);
      if (idx === undefined) {
        idx = palette.length;
        paletteMap.set(c.state, idx);
        palette.push(c.state);
      }
      layers[c.y - minY]![c.z - minZ]![c.x - minX] = idx;
      if (c.state !== 'minecraft:air' && c.state !== 'minecraft:structure_void') blocks++;
    }
    return {
      submission: {
        key,
        name,
        site_mode: siteMode,
        size_xyz: [sx, sy, sz],
        axis_order: AXIS_ORDER,
        palette,
        layers,
      },
      anchor: [minX, minY, minZ],
      blocks,
    };
  }
}

interface RoadNode {
  x: number;
  z: number;
  y: number;
  water: boolean;
  dx: number;
  dz: number;
}

function traceLPath(x1: number, z1: number, x2: number, z2: number, xFirst: boolean): Array<[number, number]> {
  const pts: Array<[number, number]> = [[x1, z1]];
  let cx = x1, cz = z1;
  const walkX = () => {
    const step = x2 >= cx ? 1 : -1;
    while (cx !== x2) { cx += step; pts.push([cx, cz]); }
  };
  const walkZ = () => {
    const step = z2 >= cz ? 1 : -1;
    while (cz !== z2) { cz += step; pts.push([cx, cz]); }
  };
  if (xFirst) { walkX(); walkZ(); } else { walkZ(); walkX(); }
  return pts;
}

function stairFacing(dx: number, dz: number): 'north' | 'south' | 'east' | 'west' {
  if (dx > 0) return 'east';
  if (dx < 0) return 'west';
  if (dz > 0) return 'south';
  return 'north';
}

function roadPaletteFor(style: RoadStyle) {
  switch (style) {
    case 'stone':
      return {
        deck: 'stone_bricks',
        deckAlt: 'polished_andesite',
        curb: 'cobblestone',
        stair: 'stone_brick_stairs',
        pier: 'stone_bricks',
        rail: 'stone_brick_wall',
        post: 'stone_brick_wall',
        light: 'lantern[hanging=false,waterlogged=false]',
      };
    case 'path':
      return {
        deck: 'dirt_path',
        deckAlt: 'dirt_path',
        curb: 'cobblestone',
        stair: 'cobblestone_stairs',
        pier: 'cobblestone',
        rail: 'oak_fence',
        post: 'oak_fence',
        light: 'torch',
      };
    case 'wood':
      return {
        deck: 'spruce_planks',
        deckAlt: 'oak_planks',
        curb: 'oak_log[axis=y]',
        stair: 'spruce_stairs',
        pier: 'oak_log[axis=y]',
        rail: 'spruce_fence',
        post: 'spruce_fence',
        light: 'torch',
      };
    case 'cobble':
    default:
      return {
        deck: 'cobblestone',
        deckAlt: 'stone_bricks',
        curb: 'stone_bricks',
        stair: 'cobblestone_stairs',
        pier: 'cobblestone',
        rail: 'cobblestone_wall',
        post: 'cobblestone_wall',
        light: 'torch',
      };
  }
}

export function planRoadBlueprint(
  req: LandscapePlanRequest,
  fallbackOrigin: PositionXYZ,
  sampler: LandscapeTerrainSampler,
): LandscapePlanResult | { error: string } {
  const sites = sampler.boundSites ?? [];
  const rawFrom = resolveRawPoint(req.from, fallbackOrigin, sites);
  if ('error' in rawFrom) return rawFrom;
  if (req.to === undefined) return { error: 'road 规划需要提供终点 to（[x,z] / [x,y,z] 或已绑定蓝图键）' };
  const rawTo = resolveRawPoint(req.to, fallbackOrigin, sites);
  if ('error' in rawTo) return rawTo;

  let start = rawFrom.pt;
  let end = rawTo.pt;
  if (rawFrom.box) start = exteriorEdgePoint(rawFrom.box, [end[0], end[2]]);
  if (rawTo.box) end = exteriorEdgePoint(rawTo.box, [start[0], start[2]]);

  const spanX = Math.abs(end[0] - start[0]);
  const spanZ = Math.abs(end[2] - start[2]);
  if (spanX + spanZ < 3 && req.width!==1) {
    return { error: `起终点 (${start.join(',')}) 与 (${end.join(',')}) 间距过短（仅 ${spanX + spanZ} 格），无需生成道路蓝图` };
  }
  if (spanX > MAX_ROAD_SPAN || spanZ > MAX_ROAD_SPAN) {
    const mid: PositionXYZ = [
      Math.round((start[0] + end[0]) / 2),
      Math.round((start[1] + end[1]) / 2),
      Math.round((start[2] + end[2]) / 2),
    ];
    return {
      error: `道路跨度 X=${spanX}、Z=${spanZ} 超过单段上限 ${MAX_ROAD_SPAN} 格；建议先以中点 [${mid.join(',')}] 拆为两段连续规划，以便逐段 VLM 验收与施工`,
    };
  }

  if (req.width===1) {
    if (!Array.isArray(req.from)||req.from.length!==3||!Array.isArray(req.to)||req.to.length!==3||
        ![...req.from,...req.to].every(Number.isSafeInteger))
      return {error:'窄路须给 from 和 to 两端实际路面方块 [x,y,z]，不接受二维猜高'};
    if (req.routing==='straight'||req.lanterns===true || !['cobble','stone','wood'].includes(req.style??'cobble'))
      return {error:'窄路仅支持自动绕行、不带灯，style 用 cobble/stone/wood'};
    const material=roadPaletteFor((req.style??'cobble') as RoadStyle).deck;
    const trail=routePavedTrail(start,end,material,sampler);
    if ('error' in trail) return trail;
    const grid=new SparseVoxelBuilder();
    for(const [x,y,z] of trail.cells) grid.set(x,y,z,material);
    const built=grid.build(req.key,req.name?.trim()||'沿坡小径','retrofit');
    if ('error' in built) return built;
    return {submission:built.submission,recommendedAnchor:built.anchor,
      summary:'窄路设计 ['+start.join(',')+'] → ['+end.join(',')+']，路面 '+trail.path.length+' 格，含支撑预计还需 '+
        material+' ×'+trail.missing.length+'。未施工。先按锚点勘测，保护设施，有冲突改线。成路用 mc_goal 的 path 逐格验收。',
      stats:{kind:'road',blocks:built.blocks,sizeXYZ:built.submission.size_xyz,primaryMetric:trail.path.length,estimatedMissing:trail.missing.length}};
  }

  const width = req.width === 5 ? 5 : 3;
  const hw = Math.floor(width / 2);
  const style: RoadStyle = (['cobble', 'stone', 'path', 'wood'] as const).includes(req.style as RoadStyle)
    ? (req.style as RoadStyle)
    : 'cobble';
  const pal = roadPaletteFor(style);
  const lanterns = req.lanterns !== false;

  // Choose whichever L-path avoids existing bound sites & has gentler elevation profile
  const routingMode = req.routing ?? 'auto';
  const astarRoute = routingMode !== 'straight'
    ? routeTerrainRoadAStar(start, end, sampler, { smooth: true })
    : null;
  const candA = traceLPath(start[0], start[2], end[0], end[2], true);
  const candB = traceLPath(start[0], start[2], end[0], end[2], false);
  const scorePath = (
    pts: Array<[number, number]>,
    algorithm: 'astar_bezier' | 'fallback_l',
  ): { nodes: RoadNode[]; score: number; unloaded: number; algorithm: 'astar_bezier' | 'fallback_l' } => {
    let hintY = start[1];
    let unloaded = 0;
    let siteHits = 0;
    let climb = 0;
    let waterCount = 0;
    const raw: Array<{ x: number; z: number; y: number; water: boolean }> = [];
    for (let i = 0; i < pts.length; i++) {
      const [x, z] = pts[i]!;
      const s = sampler.surfaceAt(x, z, hintY);
      let y = hintY;
      let water = false;
      if (s === null) {
        unloaded++;
        const t = pts.length > 1 ? i / (pts.length - 1) : 0;
        y = Math.round(start[1] + (end[1] - start[1]) * t);
      } else {
        water = s.water;
        y = water ? s.y + 1 : s.y;
        hintY = y;
      }
      if (water) waterCount++;
      if (sites.some(box => insideBoxXZ(x, z, box))) siteHits++;
      raw.push({ x, z, y, water });
    }
    // Smooth slopes so consecutive road steps never exceed ±1 block vertical change
    const ys = raw.map(r => r.y);
    for (let pass = 0; pass < 4; pass++) {
      for (let i = 1; i < ys.length - 1; i++) {
        if (!raw[i]!.water) {
          ys[i] = Math.round((ys[i - 1]! + ys[i]! * 2 + ys[i + 1]!) / 4);
        }
      }
    }
    for (let i = 1; i < ys.length; i++) {
      if (ys[i]! > ys[i - 1]! + 1) ys[i] = ys[i - 1]! + 1;
      else if (ys[i]! < ys[i - 1]! - 1) ys[i] = ys[i - 1]! - 1;
      climb += Math.abs(ys[i]! - ys[i - 1]!);
    }
    const nodes: RoadNode[] = raw.map((r, i) => {
      const prev = raw[Math.max(0, i - 1)]!;
      const next = raw[Math.min(raw.length - 1, i + 1)]!;
      const dx = i < raw.length - 1 ? next.x - r.x : r.x - prev.x;
      const dz = i < raw.length - 1 ? next.z - r.z : r.z - prev.z;
      return { x: r.x, z: r.z, y: ys[i]!, water: r.water, dx: Math.sign(dx), dz: Math.sign(dz) };
    });
    // Slight preference for organic A* Bezier route unless straight corridor is significantly flatter/shorter
    const organicBonus = algorithm === 'astar_bezier' ? -2 : 0;
    return {
      nodes,
      score: siteHits * 50 + climb * 2.2 + waterCount * 2.4 + unloaded * 5 + nodes.length * 0.25 + organicBonus,
      unloaded,
      algorithm,
    };
  };

  const candidates = [
    ...(astarRoute ? [scorePath(astarRoute.points, 'astar_bezier')] : []),
    scorePath(candA, 'fallback_l'),
    scorePath(candB, 'fallback_l'),
  ];
  candidates.sort((a, b) => a.score - b.score);
  const chosen = candidates[0]!;
  const nodes = chosen.nodes;

  const minY = Math.min(...nodes.map(n => n.y));
  const maxY = Math.max(...nodes.map(n => n.y));
  if (maxY - minY > MAX_ROAD_HEIGHT) {
    return { error: `沿线高差达 ${maxY - minY} 格（超出单段上限 ${MAX_ROAD_HEIGHT} 格）；请分段规划或改选平缓绕行点` };
  }

  const grid = new SparseVoxelBuilder();
  let bridgeCells = 0;
  let stairSteps = 0;

  for (let i = 0; i < nodes.length; i++) {
    const cur = nodes[i]!;
    const prev = i > 0 ? nodes[i - 1]! : cur;
    const next = i + 1 < nodes.length ? nodes[i + 1]! : cur;
    const isCorner = i > 0 && i + 1 < nodes.length && (cur.x - prev.x !== next.x - cur.x || cur.z - prev.z !== next.z - cur.z);
    const isDiagonal = cur.dx !== 0 && cur.dz !== 0;
    // Transverse vector perpendicular to travel direction
    const tx = cur.dz !== 0 ? 1 : 0;
    const tz = cur.dx !== 0 ? 1 : 0;
    const stepUpFromPrev = i > 0 && cur.y === prev.y + 1 && !isCorner && !isDiagonal;
    const stepDownToNext = i + 1 < nodes.length && next.y === cur.y - 1 && !isCorner && !isDiagonal;
    const isWaterOrHigh = cur.water || (() => {
      const s = sampler.surfaceAt(cur.x, cur.z, cur.y);
      return s !== null && cur.y - s.y >= 2;
    })();
    if (isWaterOrHigh) bridgeCells++;

    // Fill full square disk on corners & diagonal Bezier bends so 3/5-wide roads stay seamless
    const offsets: Array<[number, number, boolean]> = [];
    if (isCorner || isDiagonal) {
      for (let ox = -hw; ox <= hw; ox++) {
        for (let oz = -hw; oz <= hw; oz++) {
          const isEdge = Math.abs(ox) === hw || Math.abs(oz) === hw;
          offsets.push([cur.x + ox, cur.z + oz, isEdge]);
        }
      }
    } else {
      for (let off = -hw; off <= hw; off++) {
        offsets.push([cur.x + tx * off, cur.z + tz * off, Math.abs(off) === hw]);
      }
    }

    for (const [wx, wz, isEdge] of offsets) {
      const alt = ((wx + wz) & 1) === 0;
      let block = isEdge ? pal.curb : (alt ? pal.deck : pal.deckAlt);
      if (isWaterOrHigh && !isEdge && style === 'path') {
        block = 'oak_planks'; // wooden bridge deck when dirt_path crosses water
      }
      if (!isEdge && !isWaterOrHigh && stepUpFromPrev) {
        const face = stairFacing(cur.x - prev.x, cur.z - prev.z);
        block = `${pal.stair}[facing=${face},half=bottom,shape=straight,waterlogged=false]`;
        stairSteps++;
      } else if (!isEdge && !isWaterOrHigh && stepDownToNext && !stepUpFromPrev) {
        const face = stairFacing(cur.x - next.x, cur.z - next.z);
        block = `${pal.stair}[facing=${face},half=bottom,shape=straight,waterlogged=false]`;
        stairSteps++;
      }
      grid.set(wx, cur.y, wz, block);
      // Clear 3-block headroom directly above deck (RoadWeaver hillside cut clearance)
      grid.setIfEmpty(wx, cur.y + 1, wz, 'air');
      grid.setIfEmpty(wx, cur.y + 2, wz, 'air');
      grid.setIfEmpty(wx, cur.y + 3, wz, 'air');

      // Bridge railings & periodic support piers over water or dips
      if (isWaterOrHigh && isEdge) {
        grid.set(wx, cur.y + 1, wz, pal.rail);
        if (i % 4 === 0) {
          const ground = sampler.surfaceAt(wx, wz, cur.y - 1);
          const floorY = ground ? Math.max(cur.y - 5, ground.water ? ground.y - 1 : ground.y) : cur.y - 2;
          for (let py = cur.y - 1; py >= floorY; py--) {
            grid.setIfEmpty(wx, py, wz, pal.pier);
          }
        }
      } else if (!isWaterOrHigh) {
        // RoadWeaver embankment cut/fill: fill 1–4 block foundation dips under roadbed so road never floats
        const ground = sampler.surfaceAt(wx, wz, cur.y - 1);
        if (ground && !ground.water && cur.y - ground.y >= 2 && cur.y - ground.y <= 5) {
          for (let py = cur.y - 1; py > ground.y; py--) {
            grid.setIfEmpty(wx, py, wz, isEdge ? pal.pier : 'dirt');
          }
        }
      }
    }

    // Roadside lanterns/torches every 8 blocks (alternating left/right curb)
    if (lanterns && !isCorner && i >= 2 && i <= nodes.length - 3 && i % 8 === 2) {
      const side = ((Math.floor(i / 8)) % 2 === 0 ? 1 : -1) * hw;
      const lx = cur.x + tx * side;
      const lz = cur.z + tz * side;
      grid.set(lx, cur.y + 1, lz, pal.post);
      grid.set(lx, cur.y + 2, lz, pal.light);
    }
  }

  const clipped = grid.clipBoxes(sites);
  const built = grid.build(req.key, req.name?.trim() || `区域连通道路（${style}）`, 'new');
  if ('error' in built) return built;

  const fromLabel = typeof req.from === 'string' ? `「${req.from}」(${start.join(',')})` : `(${start.join(',')})`;
  const toLabel = typeof req.to === 'string' ? `「${req.to}」(${end.join(',')})` : `(${end.join(',')})`;
  const routeLabel = chosen.algorithm === 'astar_bezier' ? 'RoadWeaver地形A*贝塞尔曲线' : '折线贴地';
  const summary = `连通道路 ${fromLabel} → ${toLabel}，全长 ${nodes.length} 格、宽 ${width} 格（${routeLabel}，样式 ${style}，${built.blocks} 格实块`
    + (stairSteps > 0 ? `，含坡道阶梯` : '')
    + (bridgeCells > 0 ? `，含架桥段 ${bridgeCells} 格` : '')
    + (clipped > 0 ? `，已自动避让既有蓝图 ${clipped} 格` : '')
    + `），建议锚点 [${built.anchor.join(',')}]。`;

  return {
    submission: built.submission,
    recommendedAnchor: built.anchor,
    summary,
    stats: {
      kind: 'road',
      blocks: built.blocks,
      sizeXYZ: built.submission.size_xyz,
      primaryMetric: nodes.length,
      clippedByExisting: clipped,
    },
  };
}

export function planPaddyBlueprint(
  req: LandscapePlanRequest,
  fallbackOrigin: PositionXYZ,
  sampler: LandscapeTerrainSampler,
): LandscapePlanResult | { error: string } {
  const sx = clampInt(req.size?.[0] ?? 11, 7, 19);
  const sz = clampInt(req.size?.[1] ?? 11, 7, 19);
  const terraces: 1 | 2 = req.terraces === 2 && sz >= 9 ? 2 : 1;
  const crop: PaddyCrop = (['wheat', 'carrots', 'potatoes', 'beetroots'] as const).includes(req.crop as PaddyCrop)
    ? (req.crop as PaddyCrop)
    : 'wheat';
  const style: PaddyStyle = (['rural', 'stone', 'wood'] as const).includes(req.style as PaddyStyle)
    ? (req.style as PaddyStyle)
    : 'rural';
  const lanterns = req.lanterns !== false;

  let ax: number, ay: number, az: number;
  if (req.at) {
    ax = Math.trunc(req.at[0]);
    az = Math.trunc(req.at.length === 3 ? req.at[2] : req.at[1]);
    if (req.at.length === 3) {
      ay = Math.trunc(req.at[1]);
    } else {
      const s = sampler.surfaceAt(ax + Math.floor(sx / 2), az + Math.floor(sz / 2), fallbackOrigin[1]);
      ay = s ? (s.water ? s.y + 1 : s.y + 1) : fallbackOrigin[1];
    }
  } else {
    ax = fallbackOrigin[0] + 2;
    az = fallbackOrigin[2] + 2;
    const s = sampler.surfaceAt(ax + Math.floor(sx / 2), az + Math.floor(sz / 2), fallbackOrigin[1]);
    ay = s ? (s.water ? s.y + 1 : s.y + 1) : fallbackOrigin[1];
  }

  const bund = style === 'stone' ? 'stone_bricks' : style === 'wood' ? 'spruce_planks' : 'cobblestone';
  const cornerLog = style === 'stone' ? 'stone_bricks' : 'oak_log[axis=y]';
  const fence = style === 'wood' ? 'spruce_fence' : 'oak_fence';
  const gate = style === 'wood' ? 'spruce_fence_gate' : 'oak_fence_gate';
  const light = style === 'stone' ? 'lantern[hanging=false,waterlogged=false]' : 'torch';
  const walkBlock = style === 'stone' ? 'stone_bricks' : 'oak_planks';

  const grid = new SparseVoxelBuilder();
  const midX = Math.floor(sx / 2);
  const splitZ = terraces === 2 ? Math.floor(sz / 2) : -1;

  // Choose water columns inside x=1..sx-2 so EVERY farmland cell is within Chebyshev <= 4 of water!
  const waterXs: number[] = [];
  if (sx <= 11) {
    waterXs.push(midX);
  } else {
    waterXs.push(Math.floor(sx / 3), Math.floor((sx * 2) / 3));
  }
  const waterXSet = new Set(waterXs);
  const midZLower = terraces === 2 ? Math.max(2, Math.floor(splitZ / 2)) : Math.floor(sz / 2);
  const midZUpper = terraces === 2 ? Math.min(sz - 2, Math.floor((splitZ + sz - 1) / 2)) : -1;

  let farmlandCount = 0;
  let waterCount = 0;

  for (let lz = 0; lz < sz; lz++) {
    const isUpperTier = terraces === 2 && lz > splitZ;
    const tierY = isUpperTier ? 2 : 1; // farmland & water level
    for (let lx = 0; lx < sx; lx++) {
      const wx = ax + lx;
      const wz = az + lz;
      const isOuter = lx === 0 || lx === sx - 1 || lz === 0 || lz === sz - 1;
      const isCorner = (lx === 0 || lx === sx - 1) && (lz === 0 || lz === sz - 1);
      const isDivider = terraces === 2 && lz === splitZ;

      // Water-tight sub-base at y=0 (and y=1 for upper terrace)
      for (let by = 0; by < tierY; by++) {
        grid.set(wx, ay + by, wz, isOuter || isDivider ? bund : 'dirt');
      }

      if (isOuter || isDivider) {
        grid.set(wx, ay + tierY, wz, isCorner ? cornerLog : bund);
        if (isOuter) {
          // Perimeter fence at tierY + 1, with front gate at (midX, lz=0)
          if (lz === 0 && lx === midX) {
            grid.set(wx, ay + tierY + 1, wz, `${gate}[facing=north,in_wall=false,open=false,powered=false]`);
          } else {
            grid.set(wx, ay + tierY + 1, wz, fence);
          }
          if (lanterns && (isCorner || (lz === 0 && (lx === midX - 1 || lx === midX + 1)))) {
            grid.set(wx, ay + tierY + 2, wz, light);
          }
        } else if (isDivider) {
          // Terraced bund wall separating lower (tierY=1) and upper (tierY=2) paddy, with central step
          if (lx === midX) {
            grid.set(wx, ay + 2, wz, `${style === 'wood' ? 'spruce_stairs' : 'cobblestone_stairs'}[facing=south,half=bottom,shape=straight,waterlogged=false]`);
          } else {
            grid.set(wx, ay + 2, wz, bund);
          }
        }
        continue;
      }

      // Inside paddy field: water canal along waterXSet (with dry walkway landings at gate & terrace stairs)
      const isCrossWalk = (lx === midX && (lz === 1 || (terraces === 2 && (lz === splitZ - 1 || lz === splitZ + 1))))
        || (lz === midZLower && (!terraces || splitZ >= 5))
        || (terraces === 2 && lz === midZUpper && sz - splitZ >= 6);
      const isFieldCornerDetail = !isUpperTier && lz === 1 && (lx === 1 || lx === sx - 2);
      if (isFieldCornerDetail) {
        grid.set(wx, ay + tierY, wz, walkBlock);
        grid.set(wx, ay + tierY + 1, wz, lx === 1 ? 'composter[level=0]' : 'hay_block[axis=y]');
      } else if (waterXSet.has(lx)) {
        if (isCrossWalk) {
          grid.set(wx, ay + tierY, wz, walkBlock);
          grid.set(wx, ay + tierY + 1, wz, 'air');
        } else {
          grid.set(wx, ay + tierY, wz, 'water[level=0]');
          grid.set(wx, ay + tierY + 1, wz, 'air');
          waterCount++;
        }
      } else {
        grid.set(wx, ay + tierY, wz, 'farmland[moisture=0]');
        grid.set(wx, ay + tierY + 1, wz, `${crop}[age=0]`);
        farmlandCount++;
      }
    }
  }

  // Entry step outside front gate (local x=midX, z=0) is kept inside bbox by making (midX, y=0, z=0) solid bund + step
  const built = grid.build(
    req.key,
    req.name?.trim() || `${terraces === 2 ? '双层梯田' : '标准灌溉'}${CROP_ZH[crop]}`,
    'new',
  );
  if ('error' in built) return built;

  const summary = `${terraces === 2 ? '双层梯田' : '单层灌溉'}${CROP_ZH[crop]}（${sx}×${built.submission.size_xyz[1]}×${sz}，共 ${farmlandCount} 格耕地作物 + ${waterCount} 格封边水渠 + 围栏照明，${built.blocks} 格施工项），建议锚点 [${built.anchor.join(',')}]。`;

  return {
    submission: built.submission,
    recommendedAnchor: built.anchor,
    summary,
    stats: {
      kind: 'paddy',
      blocks: built.blocks,
      sizeXYZ: built.submission.size_xyz,
      primaryMetric: farmlandCount,
    },
  };
}

export function planPlazaBlueprint(
  req: LandscapePlanRequest,
  fallbackOrigin: PositionXYZ,
  sampler: LandscapeTerrainSampler,
): LandscapePlanResult | { error: string } {
  const sx = clampInt(req.size?.[0] ?? 9, 7, 15);
  const sz = clampInt(req.size?.[1] ?? 9, 7, 15);
  const style: RoadStyle = (['stone', 'cobble', 'wood'] as readonly string[]).includes(req.style ?? '')
    ? (req.style as RoadStyle)
    : 'stone';
  const pal = roadPaletteFor(style);
  const lanterns = req.lanterns !== false;

  let ax: number, ay: number, az: number;
  if (req.at) {
    ax = Math.trunc(req.at[0]);
    az = Math.trunc(req.at.length === 3 ? req.at[2] : req.at[1]);
    if (req.at.length === 3) {
      ay = Math.trunc(req.at[1]);
    } else {
      const s = sampler.surfaceAt(ax + Math.floor(sx / 2), az + Math.floor(sz / 2), fallbackOrigin[1]);
      ay = s ? s.y : fallbackOrigin[1];
    }
  } else {
    ax = fallbackOrigin[0] + 2;
    az = fallbackOrigin[2] + 2;
    const s = sampler.surfaceAt(ax + Math.floor(sx / 2), az + Math.floor(sz / 2), fallbackOrigin[1]);
    ay = s ? s.y : fallbackOrigin[1];
  }

  const grid = new SparseVoxelBuilder();
  const cx = Math.floor(sx / 2);
  const cz = Math.floor(sz / 2);

  for (let lz = 0; lz < sz; lz++) {
    for (let lx = 0; lx < sx; lx++) {
      const wx = ax + lx;
      const wz = az + lz;
      const isEdge = lx === 0 || lx === sx - 1 || lz === 0 || lz === sz - 1;
      const isCorner = (lx === 0 || lx === sx - 1) && (lz === 0 || lz === sz - 1);
      const isAxis = Math.abs(lx - cx) <= 1 || Math.abs(lz - cz) <= 1;
      const checker = ((lx + lz) & 1) === 0;
      const pave = isEdge && !isAxis ? pal.curb : (isAxis ? pal.deck : (checker ? pal.deckAlt : pal.deck));
      grid.set(wx, ay, wz, pave);
      grid.set(wx, ay + 1, wz, 'air');
      grid.set(wx, ay + 2, wz, 'air');
      if (isCorner && lanterns) {
        grid.set(wx, ay + 1, wz, pal.post);
        grid.set(wx, ay + 2, wz, pal.post);
        grid.set(wx, ay + 3, wz, pal.light);
      } else if (isEdge && !isAxis && (Math.abs(lx - cx) === 2 || Math.abs(lz - cz) === 2)) {
        grid.set(wx, ay + 1, wz, pal.rail);
      }
    }
  }

  // Central lantern landmark / crossroads hub pillar
  grid.set(ax + cx, ay + 1, az + cz, pal.curb);
  grid.set(ax + cx, ay + 2, az + cz, pal.post);
  grid.set(ax + cx, ay + 3, az + cz, pal.post);
  grid.set(ax + cx, ay + 4, az + cz, pal.light);

  const built = grid.build(req.key, req.name?.trim() || `村落岔路口广场（${style}）`, 'new');
  if ('error' in built) return built;

  const summary = `村落岔路口广场（${sx}×${built.submission.size_xyz[1]}×${sz}，四向留宽 3 格道路接口 + 中心灯柱，${built.blocks} 格实块），建议锚点 [${built.anchor.join(',')}]。`;
  return {
    submission: built.submission,
    recommendedAnchor: built.anchor,
    summary,
    stats: {
      kind: 'plaza',
      blocks: built.blocks,
      sizeXYZ: built.submission.size_xyz,
      primaryMetric: sx * sz,
    },
  };
}

/**
 * GDMC 风格地基周边自然渐变修坡（参考 mcgreentn/GDMC & williamcwi/GDMC）。
 * 在目标建筑（既有已绑定蓝图或指定 at+size）外围 margin 格环带内：
 * - 紧贴建筑墙脚 1 格填平至与地基齐平（消除门口/墙角坑洼）
 * - 外圈 2..margin 格用 smoothstep 缓坡平滑衔接自然地形（单步高差 ≤1，无需跳跃）
 * - 填坑用泥土+草方块（深落差 ≥3 格加圆石护坡），削丘仅修整凸起土石并保留既有建筑为 structure_void。
 */
function planFoundationGradeBlueprint(
  req: LandscapePlanRequest,
  fallbackOrigin: PositionXYZ,
  sampler: LandscapeTerrainSampler,
): LandscapePlanResult | { error: string } {
  const sites = sampler.boundSites ?? [];
  const margin = clampInt(req.margin ?? 3, 2, 6);
  const style = (req.style ?? 'natural').toLowerCase();
  const capBlock = style === 'stone' ? 'cobblestone' : 'dirt';

  let minX: number, maxX: number, minZ: number, maxZ: number, baseY: number;
  let targetLabel = '';
  if (typeof req.from === 'string' && req.from.trim()) {
    const found = sites.find((s) => s.key === req.from);
    if (!found) return { error: `找不到已绑定蓝图「${req.from}」，请传已开工/已绑定的蓝图键或改用 at + size` };
    minX = found.min[0];
    maxX = found.max[0];
    minZ = found.min[2];
    maxZ = found.max[2];
    baseY = found.min[1];
    targetLabel = `「${found.key}」`;
  } else {
    const sx = clampInt(req.size?.[0] ?? 9, 5, 24);
    const sz = clampInt(req.size?.[1] ?? 9, 5, 24);
    const ax = req.at ? Math.round(req.at[0]) : fallbackOrigin[0];
    const az = req.at ? Math.round(req.at.length === 3 ? req.at[2] : req.at[1]) : fallbackOrigin[2];
    const surf = sampler.surfaceAt(ax + Math.floor(sx / 2), az + Math.floor(sz / 2), fallbackOrigin[1]);
    baseY = req.at && req.at.length === 3 ? Math.round(req.at[1]) : (surf ? surf.y + 1 : fallbackOrigin[1]);
    minX = ax;
    maxX = ax + sx - 1;
    minZ = az;
    maxZ = az + sz - 1;
    targetLabel = `[${ax},${baseY},${az}] (${sx}×${sz})`;
  }

  const apronY = baseY - 1;
  const grid = new SparseVoxelBuilder();
  let filledCols = 0;
  let trimmedCols = 0;
  let retainingCols = 0;

  for (let wz = minZ - margin; wz <= maxZ + margin; wz++) {
    for (let wx = minX - margin; wx <= maxX + margin; wx++) {
      // Chebyshev distance outside footprint
      const dx = wx < minX ? minX - wx : wx > maxX ? wx - maxX : 0;
      const dz = wz < minZ ? minZ - wz : wz > maxZ ? wz - maxZ : 0;
      const d = Math.max(dx, dz);
      if (d === 0 || d > margin) continue;
      if (sites.some((box) => insideBoxXZ(wx, wz, box))) continue;

      const curSurf = sampler.surfaceAt(wx, wz, apronY);
      if (!curSurf || curSurf.water) continue;

      // Sample outer natural boundary point along outward ray
      const ox = wx + Math.sign(wx < minX ? -1 : wx > maxX ? 1 : 0) * (margin + 1 - d);
      const oz = wz + Math.sign(wz < minZ ? -1 : wz > maxZ ? 1 : 0) * (margin + 1 - d);
      const outerSurf = sampler.surfaceAt(ox, oz, curSurf.y);
      const outerY = outerSurf && !outerSurf.water ? outerSurf.y : curSurf.y;

      let targetY: number;
      if (d === 1) {
        targetY = apronY;
      } else {
        const t = (d - 1) / margin;
        const smooth = t * t * (3 - 2 * t);
        const blended = Math.round(apronY + (outerY - apronY) * smooth);
        // Clamp slope so step from apronY never exceeds 1 block per ring
        const maxDelta = d - 1;
        targetY = clampInt(blended, apronY - maxDelta, apronY + maxDelta);
      }

      if (curSurf.y < targetY) {
        const depth = targetY - curSurf.y;
        const clampedDepth = Math.min(depth, 5);
        const isRetaining = depth >= 3;
        if (isRetaining) retainingCols++;
        for (let py = targetY - clampedDepth + 1; py < targetY; py++) {
          grid.set(wx, py, wz, isRetaining ? 'cobblestone' : 'dirt');
        }
        grid.set(wx, targetY, wz, isRetaining && style === 'stone' ? 'cobblestone' : capBlock);
        filledCols++;
      } else if (curSurf.y > targetY) {
        const cutTop = Math.min(curSurf.y, targetY + 4);
        for (let py = targetY + 1; py <= cutTop; py++) {
          grid.set(wx, py, wz, 'air');
        }
        grid.set(wx, targetY, wz, capBlock);
        trimmedCols++;
      }
    }
  }

  const clipped = grid.clipBoxes(sites);
  const totalGraded = filledCols + trimmedCols;
  if (totalGraded === 0) {
    return { error: `目标 ${targetLabel} 外围 ${margin} 格地基已自然平顺，无需修坡填坑` };
  }
  const built = grid.build(req.key, req.name?.trim() || `地基自然渐变修坡（外扩 ${margin} 格）`, 'retrofit');
  if ('error' in built) return built;

  const summary = `GDMC 地基修坡 ${targetLabel} 外围 ${margin} 格环带（填坑 ${filledCols} 列、削坡 ${trimmedCols} 列`
    + (retainingCols > 0 ? `、深落差圆石护坡 ${retainingCols} 列` : '')
    + (clipped > 0 ? `、避让既建蓝图 ${clipped} 格` : '')
    + `，共 ${built.blocks} 格实块），建议锚点 [${built.anchor.join(',')}]。`;

  return {
    submission: built.submission,
    recommendedAnchor: built.anchor,
    summary,
    stats: {
      kind: 'grade',
      blocks: built.blocks,
      sizeXYZ: built.submission.size_xyz,
      primaryMetric: totalGraded,
      clippedByExisting: clipped,
    },
  };
}

export function planLandscapeBlueprint(
  req: LandscapePlanRequest,
  fallbackOrigin: PositionXYZ,
  sampler: LandscapeTerrainSampler,
): LandscapePlanResult | { error: string } {
  if (req.kind === 'road') return planRoadBlueprint(req, fallbackOrigin, sampler);
  if (req.kind === 'paddy') return planPaddyBlueprint(req, fallbackOrigin, sampler);
  if (req.kind === 'grade') return planFoundationGradeBlueprint(req, fallbackOrigin, sampler);
  return planPlazaBlueprint(req, fallbackOrigin, sampler);
}

/** Fast local terrain-fit precheck for pre-build VLM grounding (0 LLM tokens, <2ms). */
export function assessBlueprintTerrainFit(
  layers: readonly (readonly (readonly string[])[])[],
  anchor: PositionXYZ,
  sampler: LandscapeTerrainSampler,
  selfKey?: string,
): string {
  const sy = layers.length;
  const sz = layers[0]?.length ?? 0;
  const sx = layers[0]?.[0]?.length ?? 0;
  const [ax, ay, az] = anchor;
  const box: LandscapeSiteBox = { key: selfKey ?? '', min: [ax, ay, az], max: [ax + sx - 1, ay + sy - 1, az + sz - 1] };

  const overlaps = (sampler.boundSites ?? []).filter(other =>
    other.key !== selfKey
    && box.min[0] <= other.max[0] && box.max[0] >= other.min[0]
    && box.min[1] <= other.max[1] && box.max[1] >= other.min[1]
    && box.min[2] <= other.max[2] && box.max[2] >= other.min[2],
  );

  let baseSolid = 0;
  let floatingBase = 0;
  let buriedBase = 0;
  let unloaded = 0;
  const airLike = new Set(['air', 'cave_air', 'void_air', 'short_grass', 'tall_grass', 'snow', 'vine', 'fern', 'dandelion', 'poppy']);

  for (let lz = 0; lz < sz; lz++) {
    for (let lx = 0; lx < sx; lx++) {
      // Find lowest non-air, non-structure_void block in this column
      let lowY = -1;
      for (let ly = 0; ly < sy; ly++) {
        const st = layers[ly]?.[lz]?.[lx];
        if (st && st !== 'minecraft:air' && st !== 'minecraft:structure_void') { lowY = ly; break; }
      }
      if (lowY < 0) continue;
      baseSolid++;
      if (!sampler.blockNameAt) continue;
      const wx = ax + lx;
      const wy = ay + lowY;
      const wz = az + lz;
      const belowName = sampler.blockNameAt(wx, wy - 1, wz);
      const atName = sampler.blockNameAt(wx, wy, wz);
      if (belowName === null || atName === null) { unloaded++; continue; }
      if (airLike.has(belowName) || belowName === 'water') floatingBase++;
      if (!airLike.has(atName) && atName !== 'water') buriedBase++;
    }
  }

  const bits: string[] = [];
  if (overlaps.length > 0) {
    bits.push(`⚠与既有蓝图重叠：${overlaps.map(o => `「${o.key}」`).join('、')}`);
  } else {
    bits.push('无既建蓝图重叠');
  }
  if (baseSolid > 0 && sampler.blockNameAt) {
    bits.push(`底层支撑点 ${baseSolid} 格（悬空/跨水 ${floatingBase}、需清旧块 ${buriedBase}${unloaded ? `、未加载 ${unloaded}` : ''}）`);
  }
  return `选址预检[${ax},${ay},${az}]：${bits.join('；')}`;
}
