import { blockIdOf, isAirState, isStructureVoidState, type NormalizedBlueprint } from './blueprint.ts';
import type { RehearsalVisualPayload } from './blueprint-rehearsal.ts';

/** Compact pure-client 3D God-View / Virtual Drone capture & live showcase types. */

export type GodViewLayout = 'quad' | 'hero' | 'iso_top' | 'compare' | 'rehearse';

export interface GodViewBlueprintPreview {
  name: string;
  anchor: [number, number, number];
  size: [number, number, number];
  palette: string[];
  /** Flat [lx, ly, lz, paletteIndex, ...] for non-air, non-structure_void blocks. */
  voxels: number[];
}

export interface GodViewOptions {
  target?: [number, number, number];
  cameraAt?: [number, number, number];
  bounds?: [number, number, number, number, number, number];
  /** Optional loaded blueprint key for pre-build or post-build 3D Design vs World compare. */
  blueprint?: string;
  /** Optional proposed world anchor [x,y,z] for pre-build VLM preview of an unbound blueprint. */
  anchor?: [number, number, number];
  label?: string;
  layout?: GodViewLayout;
  azimuthDeg?: number;
  elevationDeg?: number;
  distance?: number;
  fov?: number;
  showBounds?: boolean;
  showPlayer?: boolean;
  focusFade?: boolean;
  isolate?: 'cutout' | 'ghost' | 'off';
  isolateMargin?: number;
  span?: number;
  width?: number;
  height?: number;
  dimension?: string;
  /** Internal: bound blueprint 3D voxel payload for side-by-side Design vs Actual comparison. */
  blueprintPreview?: GodViewBlueprintPreview;
  /** Internal: 4-phase virtual rehearsal payload for storyboard PNG & live 3D playback. */
  rehearsal?: RehearsalVisualPayload;
}

export interface GodViewPanelMetadata {
  id: string;
  kind: 'perspective' | 'ortho_top';
  source?: 'blueprint' | 'world';
  label: string;
  azimuthDeg: number;
  elevationDeg: number;
  distance: number;
  cameraAt?: [number, number, number];
  viewport: { x: number; y: number; width: number; height: number };
}

export interface GodViewMetadata {
  schema: 'mc-godview/v1';
  capturedAt: string;
  dimension: string | null;
  width: number;
  height: number;
  layout: GodViewLayout;
  cameraMode?: 'orbit' | 'drone';
  hasBlueprintCompare?: boolean;
  hasRehearsal?: boolean;
  isolate?: 'cutout' | 'ghost' | 'off';
  cameraAdjusted?: boolean;
  fov: number;
  elevationDeg: number;
  target: {
    label: string;
    bounds: [number, number, number, number, number, number];
    center: [number, number, number];
    size: [number, number, number];
    explicitBounds: boolean;
  };
  player: { at: [number, number, number] };
  coverage: { meshed: number; total: number };
  panels: GodViewPanelMetadata[];
  source: 'client-loaded-world';
  layers: 'full-3d-exterior';
}

export interface GodViewBuildingEntry {
  key: string;
  name: string;
  bounds: [number, number, number, number, number, number];
  anchor: [number, number, number];
  size: [number, number, number];
  cursor: number | null;
  total: number | null;
  /** 实测完工百分比（0–100，未全完工封顶 99%），优先于卡住的连续游标展示。 */
  pct?: number | null;
  matchedCells?: number | null;
  totalCells?: number | null;
  /** 是否当前活跃在建/目标蓝图；上帝视角自动聚焦时优先锁定在建工程而非按走路距离跳到旧房。 */
  active?: boolean;
}

export interface GodViewShowcaseEvent {
  key: string;
  name: string;
  bounds?: [number, number, number, number, number, number];
  target?: [number, number, number];
  cameraAt?: [number, number, number];
  focus?: string;
  preset?: 'orbit' | 'iso' | 'top';
  durationMs?: number;
  rehearsal?: RehearsalVisualPayload;
}

export const GODVIEW_COMPACT_SCHEMA = {
  type: 'object',
  description: 'Close-up 3D drone/orbit/compare/rehearse (<=96m): {blueprint?, anchor?:[x,y,z], target?, camera_at?, bounds?, layout?:compare|rehearse|quad|hero|iso_top, isolate?:cutout|ghost|off, azimuth?, elevation?, distance?, label?}.',
} as const;

export const GODVIEW_CAMERA_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  description: 'Close-up architectural orbit / drone framing within client-loaded chunks (<=96m). Supports both pre-build preview (blueprint + anchor) and post-build side-by-side 3D Design vs Actual comparison (compare).',
  properties: {
    blueprint: { type: 'string', maxLength: 48 },
    anchor: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 },
    target: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 },
    camera_at: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 },
    bounds: { type: 'array', items: { type: 'number' }, minItems: 6, maxItems: 6 },
    layout: { type: 'string', enum: ['quad', 'hero', 'iso_top', 'compare', 'rehearse'] },
    azimuth: { type: 'number' },
    elevation: { type: 'number', minimum: -85, maximum: 89 },
    distance: { type: 'number', minimum: 4, maximum: 96 },
    fov: { type: 'number', minimum: 25, maximum: 95 },
    show_bounds: { type: 'boolean' },
    focus_fade: { type: 'boolean' },
    isolate: { type: 'string', enum: ['cutout', 'ghost', 'off'] },
    isolate_margin: { type: 'number', minimum: 0, maximum: 16 },
    label: { type: 'string', maxLength: 40 },
  },
} as const;

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const coord = (v: unknown): v is number => finite(v) && Math.abs(v) <= 30_000_000;
const tuple = (v: unknown, n: number): v is number[] => Array.isArray(v) && v.length === n && v.every(coord);

/** Normalize snake_case or camelCase godview/drone inputs into canonical GodViewOptions. */
export function normalizeGodViewInput(raw: unknown): GodViewOptions | null {
  if (raw === undefined) return {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const g = raw as Record<string, unknown>;
  const aliasMap: Record<string, keyof GodViewOptions> = {
    blueprint: 'blueprint',
    key: 'blueprint',
    anchor: 'anchor',
    at: 'anchor',
    target: 'target',
    camera_at: 'cameraAt',
    cameraAt: 'cameraAt',
    bounds: 'bounds',
    label: 'label',
    layout: 'layout',
    azimuth: 'azimuthDeg',
    azimuthDeg: 'azimuthDeg',
    elevation: 'elevationDeg',
    elevationDeg: 'elevationDeg',
    distance: 'distance',
    fov: 'fov',
    show_bounds: 'showBounds',
    showBounds: 'showBounds',
    show_player: 'showPlayer',
    showPlayer: 'showPlayer',
    focus_fade: 'focusFade',
    focusFade: 'focusFade',
    isolate: 'isolate',
    isolate_margin: 'isolateMargin',
    isolateMargin: 'isolateMargin',
    span: 'span',
    width: 'width',
    height: 'height',
    dimension: 'dimension',
  };
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(g)) {
    const mapped = aliasMap[k];
    if (!mapped) return null;
    if (v !== undefined) out[mapped] = v;
  }
  if (godViewArgumentError('godview', out, false)) return null;
  return out as GodViewOptions;
}

export function godViewArgumentError(mode: unknown, godview: unknown, includeHud: unknown): string | undefined {
  if (mode !== 'godview') return godview === undefined ? undefined : 'godview 参数只用于 mode=godview';
  if (includeHud === true) return 'godview 不支持 include_hud；建筑标注已包含在画面中';
  if (godview === undefined) return undefined;
  if (!godview || typeof godview !== 'object' || Array.isArray(godview)) return 'godview 必须是对象';
  const g = godview as Record<string, unknown>;
  const allowed = new Set([
    'blueprint', 'key', 'anchor', 'at',
    'target', 'cameraAt', 'camera_at', 'bounds', 'label', 'layout', 'azimuthDeg', 'azimuth',
    'elevationDeg', 'elevation', 'distance', 'fov', 'showBounds', 'show_bounds', 'showPlayer', 'show_player',
    'focusFade', 'focus_fade', 'isolate', 'isolateMargin', 'isolate_margin', 'span', 'width', 'height', 'dimension',
  ]);
  if (Object.keys(g).some(k => !allowed.has(k))) return 'godview 含未知字段';
  const bpVal = g.blueprint ?? g.key;
  const anchorVal = g.anchor ?? g.at;
  if (bpVal !== undefined && (typeof bpVal !== 'string' || !bpVal.trim() || bpVal.length > 48)) {
    return 'godview.blueprint 必须是 1..48 字符的蓝图键';
  }
  if (anchorVal !== undefined && !tuple(anchorVal, 3)) return 'godview.anchor 必须是有限坐标 [x,y,z]';
  const targetVal = g.target;
  const cameraAtVal = g.cameraAt ?? g.camera_at;
  const azimuthVal = g.azimuthDeg ?? g.azimuth;
  const elevationVal = g.elevationDeg ?? g.elevation;
  const showBoundsVal = g.showBounds ?? g.show_bounds;
  const showPlayerVal = g.showPlayer ?? g.show_player;
  const focusFadeVal = g.focusFade ?? g.focus_fade;
  if (targetVal !== undefined && !tuple(targetVal, 3)) return 'godview.target 必须是有限坐标 [x,y,z]';
  if (cameraAtVal !== undefined && !tuple(cameraAtVal, 3)) return 'godview.camera_at 必须是有限坐标 [x,y,z]';
  if (cameraAtVal !== undefined && targetVal !== undefined) {
    const d = Math.hypot(
      (cameraAtVal as number[])[0] - (targetVal as number[])[0],
      (cameraAtVal as number[])[1] - (targetVal as number[])[1],
      (cameraAtVal as number[])[2] - (targetVal as number[])[2],
    );
    if (d < 1.5 || d > 128) return 'godview.camera_at 与 target 的距离需在 1.5..128 格之间';
  }
  if (g.bounds !== undefined) {
    if (!tuple(g.bounds, 6)) return 'godview.bounds 必须是 [minX,minY,minZ,maxX,maxY,maxZ]';
    const [x0, y0, z0, x1, y1, z1] = g.bounds;
    if (x1 < x0 || y1 < y0 || z1 < z0 || x1 - x0 > 256 || y1 - y0 > 256 || z1 - z0 > 256) {
      return 'godview.bounds 各轴边长需在 0..256 格之间';
    }
  }
  if (g.layout !== undefined && !['quad', 'hero', 'iso_top', 'compare', 'rehearse'].includes(String(g.layout))) {
    return 'godview.layout 只能是 quad、hero、iso_top、compare 或 rehearse';
  }
  if (g.fov !== undefined && (!finite(g.fov) || g.fov < 25 || g.fov > 95)) return 'godview.fov 范围 25..95';
  if (elevationVal !== undefined) {
    const minEl = cameraAtVal !== undefined ? -85 : 8;
    const maxEl = cameraAtVal !== undefined ? 89 : 86;
    if (!finite(elevationVal) || elevationVal < minEl || elevationVal > maxEl) {
      return `godview.elevation 范围 ${minEl}..${maxEl}`;
    }
  }
  if (azimuthVal !== undefined && (!finite(azimuthVal) || Math.abs(azimuthVal) > 3600)) {
    return 'godview.azimuth 必须是有限角度';
  }
  if (g.distance !== undefined && (!finite(g.distance) || g.distance < 4 || g.distance > 96)) {
    return 'godview.distance 范围 4..96 格';
  }
  if (g.span !== undefined && (!finite(g.span) || g.span < 6 || g.span > 96)) {
    return 'godview.span 范围 6..96 格';
  }
  if (g.label !== undefined && (typeof g.label !== 'string' || g.label.length > 40)) {
    return 'godview.label 长度最多 40 字';
  }
  if (showBoundsVal !== undefined && typeof showBoundsVal !== 'boolean') return 'godview.show_bounds 只能是 boolean';
  if (showPlayerVal !== undefined && typeof showPlayerVal !== 'boolean') return 'godview.show_player 只能是 boolean';
  if (focusFadeVal !== undefined && typeof focusFadeVal !== 'boolean') return 'godview.focus_fade 只能是 boolean';
  if (g.isolate !== undefined && !['cutout', 'ghost', 'off'].includes(String(g.isolate))) {
    return 'godview.isolate 只能是 cutout、ghost 或 off';
  }
  const isolateMarginVal = g.isolateMargin ?? g.isolate_margin;
  if (isolateMarginVal !== undefined && (!finite(isolateMarginVal) || isolateMarginVal < 0 || isolateMarginVal > 16)) {
    return 'godview.isolate_margin 范围 0..16';
  }
  return undefined;
}

const MAX_PREVIEW_VOXELS = 12_000;

/**
 * Serialize a NormalizedBlueprint into a compact 3D preview payload + factual design summary
 * for pixel-aligned side-by-side Design vs Actual God-View rendering and VLM grounding.
 */
export function serializeBlueprintForGodView(
  blueprint: NormalizedBlueprint,
  anchor: readonly [number, number, number],
  displayName: string,
): { preview: GodViewBlueprintPreview; summary: string } | null {
  const [sx, sy, sz] = blueprint.size_xyz;
  if (sx < 1 || sy < 1 || sz < 1 || sx > 64 || sy > 64 || sz > 64) return null;
  const paletteIndex = new Map<string, number>();
  const palette: string[] = [];
  const voxels: number[] = [];
  const matCounts = new Map<string, number>();
  let hasDoor = false, hasStair = false, hasBed = false, hasStorage = false, hasWorkstation = false, hasLight = false;
  let hasFarmland = false, hasWater = false, hasCrop = false, hasRoadSurface = false;
  let topCrenellation = false;
  const layerCounts = new Array<number>(sy).fill(0);

  for (let y = 0; y < sy; y++) {
    const layer = blueprint.layers[y];
    if (!layer) continue;
    for (let z = 0; z < sz; z++) {
      const row = layer[z];
      if (!row) continue;
      for (let x = 0; x < sx; x++) {
        const state = row[x];
        if (!state || isAirState(state) || isStructureVoidState(state)) continue;
        if (voxels.length / 4 >= MAX_PREVIEW_VOXELS) return null;
        let idx = paletteIndex.get(state);
        if (idx === undefined) {
          idx = palette.length;
          paletteIndex.set(state, idx);
          palette.push(state);
        }
        voxels.push(x, y, z, idx);
        layerCounts[y]++;
        const bare = blockIdOf(state).replace(/^minecraft:/, '');
        matCounts.set(bare, (matCounts.get(bare) ?? 0) + 1);
        if (bare.endsWith('_door') || bare.endsWith('_fence_gate')) hasDoor = true;
        if (bare.endsWith('_stairs') || bare === 'ladder' || (y > 0 && y < sy - 1 && bare.endsWith('_slab') && x > 0 && x < sx - 1 && z > 0 && z < sz - 1)) hasStair = true;
        if (bare.endsWith('_bed')) hasBed = true;
        if (bare === 'chest' || bare === 'barrel' || bare === 'trapped_chest') hasStorage = true;
        if (bare === 'crafting_table' || bare === 'furnace' || bare === 'smoker' || bare === 'blast_furnace') hasWorkstation = true;
        if (/(?:^|_)(?:torch|lantern|campfire|glowstone|sea_lantern|shroomlight)$/.test(bare)) hasLight = true;
        if (bare === 'farmland') hasFarmland = true;
        if (bare === 'water') hasWater = true;
        if (bare === 'wheat' || bare === 'carrots' || bare === 'potatoes' || bare === 'beetroots') hasCrop = true;
        if (bare === 'dirt_path' || bare === 'cobblestone_wall' || bare === 'stone_brick_wall') hasRoadSurface = true;
        if (y >= sy - 2 && (bare.endsWith('_wall') || bare.endsWith('_slab')) && (x === 0 || x === sx - 1 || z === 0 || z === sz - 1)) {
          topCrenellation = true;
        }
      }
    }
  }
  const blockCount = voxels.length / 4;
  if (blockCount === 0) return null;

  const isPaddy = hasFarmland || hasCrop;
  const isOpenRoadOrPlaza = !isPaddy && sy <= 5 && Math.max(sx, sz) >= 9 && (hasRoadSurface || layerCounts[sy - 1] <= Math.ceil(sx * sz * 0.15));

  // Classify roof silhouette to prevent VLM false positives on flat crenellated castles / pavilions / open landscapes
  const topY = sy - 1;
  const topFill = layerCounts[topY] / Math.max(1, sx * sz);
  const subTopFill = sy >= 2 ? layerCounts[topY - 1] / Math.max(1, sx * sz) : 0;
  let roofHint = '自定义轮廓';
  if (isPaddy) {
    roofHint = '露天农田/梯田稻田（无屋顶，含灌溉水渠与耕地）';
  } else if (isOpenRoadOrPlaza) {
    roofHint = '露天道路/广场基建（无屋顶，含路面与路灯）';
  } else if (topCrenellation || (sy >= 5 && topFill < 0.35 && subTopFill < 0.45 && (layerCounts[Math.max(0, topY - 2)] / Math.max(1, sx * sz)) >= 0.4)) {
    roofHint = '平顶/垛口平台或角楼结构（顶层敞开属设计特征）';
  } else if (topFill < 0.35 && sy >= 5 && layerCounts[Math.max(0, topY - 1)] > layerCounts[topY]) {
    roofHint = '收尖坡顶/攒尖顶';
  } else if (topFill >= 0.55) {
    roofHint = '完整封顶平台';
  }

  const topMats = [...matCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([m]) => m)
    .join('/');
  const present = isPaddy
    ? [
        hasFarmland ? '耕地' : '',
        hasWater ? '灌溉水渠' : '',
        hasCrop ? '作物' : '',
        hasDoor ? '栅栏门' : '',
        hasLight ? '夜间照明' : '',
        hasStorage ? '收储木桶/箱' : '',
      ].filter(Boolean)
    : isOpenRoadOrPlaza
    ? [
        hasStair ? '坡道阶梯' : '',
        hasLight ? '路灯照明' : '',
        hasRoadSurface ? '路缘/护栏' : '',
      ].filter(Boolean)
    : [
        hasDoor ? '门' : '',
        hasStair ? '楼梯/梯子' : '',
        hasBed ? '床' : '',
        hasStorage ? '箱子/木桶' : '',
        hasWorkstation ? '工作台/熔炉' : '',
        hasLight ? '照明' : '',
      ].filter(Boolean);
  const missingCore = (isPaddy || isOpenRoadOrPlaza) ? [] : [
    !hasDoor ? '门' : '',
    sy >= 7 && !hasStair ? '上下楼梯' : '',
    !hasBed ? '床' : '',
    !hasStorage ? '箱子/木桶' : '',
    !hasWorkstation ? '工作台/熔炉' : '',
  ].filter(Boolean);

  const summary = `蓝图「${displayName}」(${sx}×${sy}×${sz}，共${blockCount}格实块；形态：${roofHint}；主材：${topMats}`
    + (present.length ? `；已含：${present.join('、')}` : '')
    + (missingCore.length ? `；设计未含：${missingCore.join('、')}` : (isPaddy || isOpenRoadOrPlaza ? '；露天基建/景观' : '；生活设施齐全'))
    + ')';

  return {
    preview: {
      name: displayName.slice(0, 40),
      anchor: [anchor[0], anchor[1], anchor[2]],
      size: [sx, sy, sz],
      palette,
      voxels,
    },
    summary,
  };
}
