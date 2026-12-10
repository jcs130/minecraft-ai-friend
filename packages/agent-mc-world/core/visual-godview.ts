/** Compact pure-client 3D God-View / Virtual Drone capture & live showcase types. */

export type GodViewLayout = 'quad' | 'hero' | 'iso_top';

export interface GodViewOptions {
  target?: [number, number, number];
  cameraAt?: [number, number, number];
  bounds?: [number, number, number, number, number, number];
  label?: string;
  layout?: GodViewLayout;
  azimuthDeg?: number;
  elevationDeg?: number;
  distance?: number;
  fov?: number;
  showBounds?: boolean;
  showPlayer?: boolean;
  focusFade?: boolean;
  span?: number;
  width?: number;
  height?: number;
  dimension?: string;
}

export interface GodViewPanelMetadata {
  id: string;
  kind: 'perspective' | 'ortho_top';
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
}

export const GODVIEW_COMPACT_SCHEMA = {
  type: 'object',
  description: 'Optional close-up drone/orbit camera (<=96m loaded chunks): {target:[x,y,z], camera_at?:[x,y,z], bounds?, layout?:hero|quad|iso_top, azimuth?, elevation?, distance?, fov?, show_bounds?, focus_fade?, label?}.',
} as const;

export const GODVIEW_CAMERA_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  description: 'Close-up architectural orbit / drone framing within client-loaded chunks (<=96m). Defaults to tight 24deg close-up 4-corner orbit with distant clutter softened.',
  properties: {
    target: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 },
    camera_at: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 },
    bounds: { type: 'array', items: { type: 'number' }, minItems: 6, maxItems: 6 },
    layout: { type: 'string', enum: ['quad', 'hero', 'iso_top'] },
    azimuth: { type: 'number' },
    elevation: { type: 'number', minimum: -85, maximum: 89 },
    distance: { type: 'number', minimum: 4, maximum: 96 },
    fov: { type: 'number', minimum: 25, maximum: 95 },
    show_bounds: { type: 'boolean' },
    focus_fade: { type: 'boolean' },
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
    'target', 'cameraAt', 'camera_at', 'bounds', 'label', 'layout', 'azimuthDeg', 'azimuth',
    'elevationDeg', 'elevation', 'distance', 'fov', 'showBounds', 'show_bounds', 'showPlayer', 'show_player',
    'focusFade', 'focus_fade', 'span', 'width', 'height', 'dimension',
  ]);
  if (Object.keys(g).some(k => !allowed.has(k))) return 'godview 含未知字段';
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
  if (g.layout !== undefined && !['quad', 'hero', 'iso_top'].includes(String(g.layout))) {
    return 'godview.layout 只能是 quad、hero 或 iso_top';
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
  return undefined;
}
