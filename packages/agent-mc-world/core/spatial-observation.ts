import { observedBlock, observedEntity, observationTransparent, opaqueEyeVoxel } from './perception-sight.ts';
/** Native, bounded voxel and collision-ray observations of the current connection. */
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { AIR_NAMES, LIQUIDS } from './cell-facts.ts';
import { SkillBlocked } from './skill-context.ts';
import { spatialSites } from './spatial-site.ts';
import { signTextSnapshot, type SignTextSnapshot } from './sign-read.ts';
import { footingFromBot } from './footing.ts';
import {SPATIAL_QUERY_LIMITS,DEFAULT_VOXEL_BOUNDS,VOXEL_CURSOR_MAX_LENGTH,VOXEL_CURSOR_PATTERN} from './voxel-query-contract.ts';
export {DEFAULT_VOXEL_BOUNDS} from './voxel-query-contract.ts';
export {
  SPATIAL_QUERY_SCHEMA,
  SPATIAL_QUERY_EXAMPLE,
  spatialArgumentDiagnostic,
  spatialLegalExampleForMode,
} from './spatial-query-schema.ts';
import { openVoxelQuery, voxelPage, visibleVoxelCells, voxelContinuation, type VoxelInput, type VoxelQuery } from './voxel-paging.ts';
import { spatialReadout, SPATIAL_READOUT_TEXT_RESERVE } from './spatial-readout.ts';
import { readWorldIdentity } from './world-scope.ts';
import { nativeBodyReadiness } from './body-readiness.ts';
import { dryIdleSurface } from './hazard-geometry.ts';
import { bearing } from './terrain.ts';

type Point = [number, number, number];
type Box = [number, number, number, number, number, number];
export type SpatialRay = [pitchDeg: number, yawDeg: number, range: number];
export type SpatialDetailMode = 'summary' | 'full';
export type SpatialObserveInput =
  | (VoxelInput & { detail?: SpatialDetailMode })
  | { mode: 'rays'; rays: SpatialRay[]; detail?: SpatialDetailMode }
  | { mode: 'sites'; sites: Point[]; detail?: SpatialDetailMode }
  | { mode: 'summary'; detail?: SpatialDetailMode };

export const SPATIAL_OBSERVATION_LIMITS = SPATIAL_QUERY_LIMITS;
/** Immediate host-tool budget. SDK and queued observation retain their existing ceilings. */
export const SPATIAL_TOOL_TEXT_CAP = 7_500;
export const DEFAULT_SPATIAL_RAYS: SpatialRay[] = [-15, 0, 15].flatMap(pitch =>
  [-30, -15, 0, 15, 30].map(yaw => [pitch, yaw, 24] as SpatialRay));

export function parseSpatialObservation(c: Record<string, unknown>): SpatialObserveInput | { error: string } {
  const unexpected=Object.keys(c).find(k=>!['mode','bounds','cursor','format','sites','rays','detail','skill','needs','expect'].includes(k));
  if(unexpected)return {error:`observe 不收 ${unexpected}；没有改读为其他参数或选择目标`};
  if (c.detail !== undefined && c.detail !== 'summary' && c.detail !== 'full') {
    return { error: 'observe.detail 只认 summary 或 full' };
  }
  const detailOpt = c.detail === undefined ? {} : { detail: c.detail as SpatialDetailMode };
  if (c.mode === 'summary') {
    if (c.bounds !== undefined || c.rays !== undefined || c.sites != null || c.cursor !== undefined || c.format !== undefined) {
      return { error: 'mode:summary 不收 bounds/rays/sites/cursor/format' };
    }
    return { mode: 'summary', ...detailOpt };
  }
  if (c.format !== undefined && c.mode !== 'voxels') return { error: 'observe.format 只用于 mode:voxels' };
  if (c.cursor !== undefined && c.mode !== 'voxels') return { error: 'observe.cursor 只用于 mode:voxels；原样使用返回的 next.arguments，不与 sites/rays 混用' };
  if (c.mode === 'sites') {
    if (c.bounds != null || c.rays != null) return { error: 'sites 不收 bounds/rays；sites 是绝对方块坐标' };
    if (!Array.isArray(c.sites) || !c.sites.length || c.sites.length > SPATIAL_OBSERVATION_LIMITS.sites
      || c.sites.some(p => !Array.isArray(p) || p.length !== 3 || p.some(n => !Number.isSafeInteger(n) || Math.abs(n) > 30_000_000))) {
      return { error: `sites 要 1-${SPATIAL_OBSERVATION_LIMITS.sites} 组绝对整数坐标 [x,y,z]（每项 ±30000000）；每格分别检查，不投影前一步改造` };
    }
    if (new Set(c.sites.map(p => p.join(','))).size !== c.sites.length) return { error: 'sites 含重复坐标；同一格只查一次' };
    return { mode: 'sites', sites: c.sites.map(p => [...p] as Point), ...detailOpt };
  }
  if (c.sites != null) return { error: 'sites 只用于 mode:sites' };
  if (c.mode === 'voxels') {
    if (c.rays !== undefined) return { error: 'voxels 不收 rays' };
    if (c.format !== undefined && c.format !== 'visible' && c.format !== 'dense') return { error: 'observe.format 只认 visible（默认可见表面）或 dense（显式逐格碰撞读数）' };
    const format = c.format === undefined ? {} : { format: c.format as 'visible' | 'dense' };
    if (c.cursor !== undefined) {
      if (c.bounds !== undefined || typeof c.cursor !== 'string' || c.cursor.length > VOXEL_CURSOR_MAX_LENGTH || !VOXEL_CURSOR_PATTERN.test(c.cursor)) {
        return { error: 'observe.cursor 要返回的完整续读字符串（≤1024字符），与 bounds 互斥；例：原样提交 next.arguments' };
      }
      return { mode: 'voxels', cursor: c.cursor, ...format, ...detailOpt };
    }
    const b = c.bounds ?? DEFAULT_VOXEL_BOUNDS;
    if (!Array.isArray(b) || b.length !== 6 || b.some(n => !Number.isInteger(n) || Math.abs(n) > SPATIAL_OBSERVATION_LIMITS.offset)) {
      return { error: `bounds 要六个 -${SPATIAL_OBSERVATION_LIMITS.offset}..${SPATIAL_OBSERVATION_LIMITS.offset} 的整数，顺序 xmin,ymin,zmin,xmax,ymax,zmax；相对脚下格` };
    }
    if (b.slice(0, 3).some((n, i) => n > b[i + 3])) {
      const ordered = [0, 1, 2].map(i => Math.min(b[i], b[i + 3]))
        .concat([0, 1, 2].map(i => Math.max(b[i], b[i + 3])));
      return { error: `bounds 的最小值不能大于最大值；同一区域的升序边界为 ${JSON.stringify(ordered)}，请核对相对坐标后重新提交；尚未读取` };
    }
    return { mode: 'voxels', bounds: [...b] as Box, ...format, ...detailOpt };
  }
  if (c.mode === 'rays') {
    if (c.bounds !== undefined) return { error: 'rays 不收 bounds' };
    const rays = c.rays ?? DEFAULT_SPATIAL_RAYS;
    if (!Array.isArray(rays) || !rays.length || rays.length > SPATIAL_OBSERVATION_LIMITS.rays
      || rays.some(r => !Array.isArray(r) || r.length !== 3 || r.some(n => typeof n !== 'number' || !Number.isFinite(n))
        || Math.abs(r[0]) > 90 || Math.abs(r[1]) > 180 || r[2] <= 0 || r[2] > SPATIAL_OBSERVATION_LIMITS.range)) {
      return { error: `rays 要 1-${SPATIAL_OBSERVATION_LIMITS.rays} 组 [相对pitch角,相对yaw角,距离]；角度范围 ±90/±180，距离 >0 且 ≤${SPATIAL_OBSERVATION_LIMITS.range} 格` };
    }
    return { mode: 'rays', rays: rays.map(r => [...r] as SpatialRay), ...detailOpt };
  }
  return { error: 'observe 的 mode 要 summary/sites/voxels/rays' };
}

interface Material {
  name: string;
  stateId: number;
  properties: Record<string, string | number | boolean> | null;
  air: boolean;
  liquid: boolean;
  /** Local boxes; null means the collision geometry was not supplied. */
  collision: Box[] | null;
  vision: 'transparent'|'shape-dependent'|'unknown';
  sign?: SignTextSnapshot;
}
type Sample = { material: Material } | { unknown: 'unloaded' | 'read-budget' | 'occluded' };
interface EntityObservation {
  id: number;
  name: string;
  position: Point;
  bounds: Box | null;
}
type BlockHit = { kind: 'block'; distance: number; point: Point; cell: Point; material: Material; bounds: Box };
type EntityHit = { kind: 'entity'; distance: number; point: Point; entity: EntityObservation };
type UnknownHit = { kind: 'unknown'; distance: number; cell: Point; reason: 'unloaded' | 'collision-unread' | 'read-budget' | 'occluded' };
type ClearHit = { kind: 'clear'; distance: number };

const EPSILON = 1e-8;
const round = (n: number): number => Math.round(n * 1e6) / 1e6;
const pointOf = (p: { x: number; y: number; z: number }): Point => [p.x, p.y, p.z];
const atDistance = (o: Point, d: Point, t: number): Point => o.map((n, i) => round(n + d[i] * t)) as Point;
const worldBox = (local: Box, cell: Point): Box => local.map((n, i) => n + cell[i % 3]) as Box;

/** Slab intersection, including an eye already inside a collision box. */
function intersect(origin: Point, direction: Point, box: Box, range: number): number | null {
  let near = 0, far = range;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(direction[i]) < EPSILON) {
      if (origin[i] < box[i] || origin[i] > box[i + 3]) return null;
    } else {
      const a = (box[i] - origin[i]) / direction[i], b = (box[i + 3] - origin[i]) / direction[i];
      near = Math.max(near, Math.min(a, b));
      far = Math.min(far, Math.max(a, b));
      if (near > far + EPSILON) return null;
    }
  }
  return near <= range ? near : null;
}

function rayDirection(yaw: number, pitch: number): Point {
  return [-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)];
}

function collisionRay(origin: Point, direction: Point, range: number, read: (cell: Point) => Sample): BlockHit | UnknownHit | ClearHit {
  const cell = origin.map(Math.floor) as Point;
  const step = direction.map(n => n < -EPSILON ? -1 : n > EPSILON ? 1 : 0);
  const delta = direction.map((n, i) => step[i] ? Math.abs(1 / n) : Infinity);
  const edge = cell.map((n, i) => step[i] ? ((step[i] > 0 ? n + 1 : n) - origin[i]) / direction[i] : Infinity);
  let entered = 0;
  while (entered <= range) {
    const end = Math.min(range, ...edge);
    let hit: BlockHit | null = null, unknown: UnknownHit | null = null;
    // Fences and moving shapes can extend outside their owner cell. Include a
    // one-cell collar; unknown geometry there makes this interval unverified.
    for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) {
      const owner: Point = [cell[0] + x, cell[1] + y, cell[2] + z];
      const sample = read(owner);
      const reason = 'unknown' in sample ? sample.unknown : sample.material.collision === null ? 'collision-unread' : null;
      if (reason) {
        unknown ??= { kind: 'unknown', distance: round(entered), cell: owner, reason };
        continue;
      }
      if (!('material' in sample)) continue;
      for (const shape of sample.material.collision!) {
        const bounds = worldBox(shape, owner), distance = intersect(origin, direction, bounds, range);
        if (distance !== null && distance + EPSILON >= entered && distance <= end + EPSILON && (!hit || distance < hit.distance)) {
          hit = { kind: 'block', distance, point: atDistance(origin, direction, distance), cell: owner, material: sample.material, bounds };
        }
      }
    }
    if (unknown) return unknown;
    if (hit) return { ...hit, distance: round(hit.distance) };
    if (end >= range) return { kind: 'clear', distance: range };
    // Cross all tied faces, so negative coordinates and diagonal corners do not
    // leave the ray in a cell it has already exited.
    for (let i = 0; i < 3; i++) if (edge[i] <= end + EPSILON) { cell[i] += step[i]; edge[i] += delta[i]; }
    entered = end;
  }
  return { kind: 'clear', distance: range };
}

/** Detect when the player's eye point is physically enclosed by opaque collision geometry. */
export function eyeInsideOpaqueBlock(bot: Bot): { sampledAt: string; block: string; at: Point } | null {
  const inside = opaqueEyeVoxel(bot);
  return inside && { sampledAt: new Date().toISOString(), block: inside.name,
    at: [inside.cell.x, inside.cell.y, inside.cell.z] };
}

/** A conservative, local preflight for first-person visual requests. */
export function nearCameraWall(bot: Bot, fov: number) {
  const self = bot.entity;
  if (!self?.position || typeof bot.blockAt !== 'function') return null;
  const { eyeHeight } = self as (Bot['entity'] & { eyeHeight?: number });
  if (![self.yaw,self.pitch,eyeHeight].every(Number.isFinite)) return null;
  const position = pointOf(self.position);
  if (!position.every(Number.isFinite)) return null;
  // Nearby actors can be useful even when terrain fills the rest of the view.
  if (Object.values(bot.entities ?? {}).some(entity => entity !== self && entity.isValid !== false
      && entity.position && Math.hypot(entity.position.x-self.position.x,entity.position.y-self.position.y,
        entity.position.z-self.position.z) < 3)) return null;
  const eye: Point = [position[0], position[1] + eyeHeight!, position[2]];
  const yaw = self.yaw, pitch = self.pitch, forward = rayDirection(yaw,pitch);
  const right: Point = [Math.cos(yaw),0,-Math.sin(yaw)];
  const up: Point = [Math.sin(yaw)*Math.sin(pitch),Math.cos(pitch),Math.cos(yaw)*Math.sin(pitch)];
  const scale = Math.tan(fov * Math.PI / 360) * .58;
  const cache = new Map<string,Sample>();
  let requiresImage = false;
  const read = (cell: Point): Sample => {
    const key = cell.join(',');
    const cached = cache.get(key);
    if (cached) return cached;
    const block = bot.blockAt(new Vec3(...cell), false);
    if (!block) return { unknown:'unloaded' };
    if (/sign|banner|door|portal|chest|lectern|spawner|shulker|barrel|furnace|button|lever|water|lava|item_frame/.test(block.name))
      requiresImage = true;
    const material: Material = {
      name:block.name,stateId:block.stateId,properties:null,air:AIR_NAMES.has(block.name),liquid:LIQUIDS.has(block.name),
      collision:block.shapes?.map(shape=>[...shape] as Box) ?? null,
      vision:observationTransparent(block.name) ? 'transparent' : block.shapes ? 'shape-dependent' : 'unknown',
    };
    const sample = {material};
    cache.set(key,sample);
    return sample;
  };
  const solid = (hit: ReturnType<typeof collisionRay>): hit is BlockHit => hit.kind === 'block'
    && hit.material.vision === 'shape-dependent'
    && hit.material.collision?.some(box=>box.join(',') === '0,0,0,1,1,1') === true;
  const center = collisionRay(eye, forward, 1.2, read);
  if (!solid(center) || requiresImage) return null;
  const hits = [center];
  for (const x of [-1,0,1]) for (const y of [-1,0,1]) {
    if (!x && !y) continue;
    const ray = forward.map((component,i)=>component + right[i]! * x * scale * 16/9 + up[i]! * y * scale) as Point;
    const length = Math.hypot(...ray);
    const hit = collisionRay(eye, ray.map(n=>n/length) as Point, 2.6, read);
    if (!solid(hit) || requiresImage) return null;
    hits.push(hit);
  }
  return { sampledAt: new Date().toISOString(), source: 'local-voxel-collision' as const, position,
    centralWall: { block: center.material.name, at: center.cell, distance: center.distance },
    opaqueRays: hits.length, checkedRays: 9,
    farthestHit: Math.max(...hits.map(hit=>hit.distance)) };
}

interface VoxelCoverage {
  requestedBounds:number[]; requestedCount:number; origin:number[]; returnedCount:number; remainingCount:number;
  observedCount?:number; unknownCount?:number; invisibleCount?:number; unloadedCount?:number;
  omittedDetailCount?:number; airCount?:number; partialReasons:string[];
}
function surfaceRegions(blocks:number[][]):number[][] {
  const rows=new Map<string,{y:number;z:number;xs:number[]}>();
  for(const [x,y,z] of blocks){const key=`${y},${z}`;if(!rows.has(key))rows.set(key,{y,z,xs:[]});rows.get(key)!.xs.push(x);}
  const regions:number[][]=[];
  for(const {y,z,xs} of rows.values()){
    xs.sort((a,b)=>a-b);let lo=xs[0],hi=lo;
    for(const x of xs.slice(1)){if(x===hi+1)hi=x;else{regions.push([lo,y,z,hi,y,z]);lo=hi=x;}}
    regions.push([lo,y,z,hi,y,z]);
  }
  return regions;
}
/** Add one machine envelope to both upstream formats before their response-size check. */
function voxelReceipt<T extends {coverage:VoxelCoverage;observedAt:string;next:ReturnType<typeof voxelContinuation>;
  complete:boolean;bounds?:number[];blocks?:number[][]}>(result:T) {
  const c=result.coverage, observed=c.observedCount ?? c.returnedCount+(c.airCount??0);
  const unknown=c.unknownCount ?? (c.invisibleCount??0)+(c.unloadedCount??0)+(c.omittedDetailCount??0);
  const step=result.next?.arguments.steps[0];
  const next_safe_read=step ? {mode:step.mode,format:step.format,cursor:step.cursor} : null;
  return {...result, requested_bounds:c.requestedBounds,requested_count:c.requestedCount,
    returned_regions:result.bounds?[result.bounds]:surfaceRegions(result.blocks??[]),
    returned_count:c.returnedCount,observed_count:observed,partial_reason:c.partialReasons.join('+')||null,
    reason:c.partialReasons.join('+')||null,remaining_count:c.requestedCount-c.returnedCount,
    remaining_after_page:c.remainingCount,unobserved_count:c.requestedCount-observed,
    coordinate_system:'absolute_block',units:'blocks',query_anchor:c.origin,observed_at:result.observedAt,
    complete_scope:'scan_exhausted_and_current_page_readable',
    requested_offsets:c.requestedBounds.map((n,i)=>n-c.origin[i%3]),
    completed:{returned_count:c.returnedCount,observed_count:observed},
    remaining:{outside_page:c.requestedCount-c.returnedCount,unknown_in_page:unknown},
    retryable:false,retry_after:null,next_cursor:step?.cursor??null,next_safe_read};
}

const CARDINAL_EXITS: ReadonlyArray<readonly [string, number, number]> = [
  ['north', 0, -1],
  ['south', 0, 1],
  ['east', 1, 0],
  ['west', -1, 0],
];

// Same-level exit candidates, not route guarantees. Never fetch additional or hidden cells.
function observedDryFloor(m: Material): boolean {
  if (m.air || m.liquid || !dryIdleSurface(m.name, m.properties?.waterlogged) || !m.collision?.length) return false;
  // Require a measured top under the cell centre. Reject fences and other shapes
  // protruding into the 0.6-wide body, even when the owner's cell is below it.
  return m.collision.every(s => s.length === 6 && s.every(Number.isFinite)
      && !(s[4] > 1 && s[0] < .8 && s[3] > .2 && s[2] < .8 && s[5] > .2))
    && m.collision.some(s => s[4] === 1 && s[1] < 1 && s[0] <= .5 && s[3] > .5 && s[2] <= .5 && s[5] > .5);
}

function observedCardinalExits(feet: Point, sampleMap: Map<string, Sample>): string[] {
  const [fx, fy, fz] = feet;
  const exits: string[] = [];
  for (const [dir, dx, dz] of CARDINAL_EXITS) {
    const f = sampleMap.get(`${fx + dx},${fy},${fz + dz}`);
    const h = sampleMap.get(`${fx + dx},${fy + 1},${fz + dz}`);
    const b = sampleMap.get(`${fx + dx},${fy - 1},${fz + dz}`);
    if (
      f && 'material' in f && f.material.air &&
      h && 'material' in h && h.material.air &&
      b && 'material' in b && observedDryFloor(b.material)
    ) {
      exits.push(dir);
    }
  }
  return exits;
}

/** A page can begin sixteen layers below the player. In that case its material
 * counts alone say little about the next step. A separate local sample measures
 * at most 4 directions × 3 distances × 5 heights. Never extrapolate a path
 * between samples, bypass visibility, advance the cursor or count them as page
 * coverage. Coordinates below are absolute candidate feet, not support blocks. */
function localColumnSamples(q: VoxelQuery, feet: Point, read: (p: Point) => Sample) {
  const b = q.bounds;
  const volume = (b[3] - b[0] + 1) * (b[4] - b[1] + 1) * (b[5] - b[2] + 1);
  if (q.format !== 'dense' || q.offset !== 0 || volume <= SPATIAL_OBSERVATION_LIMITS.cells ||
      b[1] > -1 || b[4] < 1 || q.origin.some((v, i) => feet[i] !== v)) return;
  const stand: Point[] = [], liquid: Point[] = [];
  let sampled = 0;
  for (const [, dx, dz] of CARDINAL_EXITS) for (const distance of [1, 3, 6]) {
    const x = dx * distance, z = dz * distance;
    if (x < b[0] || x > b[3] || z < b[2] || z > b[5]) continue;
    const at = (dy: number): Point => [feet[0] + x, feet[1] + dy, feet[2] + z];
    const column = new Map<number, Material>();
    for (let dy = Math.max(-2, b[1]); dy <= Math.min(2, b[4]); ++dy) {
      const sample = read(at(dy));
      ++sampled;
      if ('material' in sample) column.set(dy, sample.material);
    }
    if (column.get(0)?.liquid) liquid.push(at(0));
    for (const dy of [0, 1, -1]) {
      const support = column.get(dy - 1);
      if (support && observedDryFloor(support) && column.get(dy)?.air && column.get(dy + 1)?.air) {
        stand.push(at(dy));
        break;
      }
    }
  }
  return sampled ? { sampled, stand, liquid } : undefined;
}

/** Default Agent view: sparse visible non-air surfaces, no hidden/interior grid. */
function visibleVoxelObservation(q: VoxelQuery, common: { source: string; observedAt: string; dimension: string | null; frame: unknown }, read: (p: Point)=>Sample,
  textBudget: number) {
  const all=visibleVoxelCells(q), samples: Array<{at:Point;sample:Sample}>=[];
  let visible=0;
  // Bounded local visibility checks; no chunk requests or automatic next call.
  const scanCap=SPATIAL_OBSERVATION_LIMITS.visibleScans;
  for(let i=q.offset;i<all.length && samples.length<scanCap && visible<SPATIAL_OBSERVATION_LIMITS.cells;i++) {
    const sample=read(all[i]);samples.push({at:all[i],sample});
    if('material' in sample && !sample.material.air)visible++;
  }
  let take=samples.length, textLimited=false, omitDetail=false;
  for(;;) {
    const palette:Material[]=[], ids=new Map<string,number>(), blocks:Array<[number,number,number,number]>=[];
    const sampleMap = new Map<string, Sample>();
    let invisibleCount=0,unloadedCount=0,airCount=0,omittedDetailCount=0;
    for(const {at,sample} of samples.slice(0,take)) {
      sampleMap.set(`${at[0]},${at[1]},${at[2]}`, sample);
      if('unknown' in sample){if(sample.unknown==='unloaded')unloadedCount++;else invisibleCount++;continue;}
      if(sample.material.air){airCount++;continue;}
      if(omitDetail){omittedDetailCount++;continue;}
      const key=JSON.stringify(sample.material);let id=ids.get(key);
      if(id===undefined){id=palette.length;ids.set(key,id);palette.push(sample.material);}
      blocks.push([...at,id]);
    }
    const feet = (common.frame as { feet?: Point } | undefined)?.feet ?? q.origin;
    const openExits = observedCardinalExits(feet, sampleMap);
    const end=q.offset+take,remaining=all.length-end;
    const partialReasons=[...(remaining?[textLimited?'text_budget':'scan_or_surface_budget']:[]),
      ...(invisibleCount?['不可见']:[]),...(unloadedCount?['未加载']:[]),...(omittedDetailCount?['细节未返回']:[])];
    const result=voxelReceipt({...common,kind:'voxels' as const,format:'visible' as const,
      status:partialReasons.length?'partial' as const:'complete' as const,complete:partialReasons.length===0,
      ...(openExits.length > 0 ? { openExits } : {}),
      coverage:{coordinateFrame:'absolute block coordinates; inclusive bounds',origin:q.origin,
        requestedBounds:q.bounds.map((n,i)=>n+q.origin[i%3]),requestedCount:all.length,
        previouslyScannedCount:q.offset,scannedCount:take,remainingCount:remaining,
        returnedCount:blocks.length,invisibleCount,unloadedCount,airCount,omittedDetailCount,
        readAttemptedCount:samples.length,unreturnedAttemptedCount:samples.length-take,partialReasons},
      palette,order:'blocks:[absolute x,y,z,palette index]',blocks,next:voxelContinuation(q,end),
      note:'仅返回当前视线可见的非空气表面方块；遮挡/超距部分为不可见，不展开格子，不能据此断言不存在。未加载、细节未返回分别计数。空气数量不证明净空或安全通行。按原点由近到远检查，预算内最多512个表面；按需续读，每页新现场，非同刻快照。'});
    if(JSON.stringify(result).length<=textBudget-SPATIAL_READOUT_TEXT_RESERVE)return result;
    textLimited=true;
    if(take>1){take=Math.max(1,Math.floor(take/2));continue;}
    if (omitDetail) throw new SkillBlocked('当前观测的最小页超过字符预算，请缩小读取范围。');
    omitDetail=true;
  }
}

function readSpatialObservation(bot: Bot, input: SpatialObserveInput, maxTextChars?: number) {
  const parsed=parseSpatialObservation(input as unknown as Record<string,unknown>);
  if('error' in parsed)throw new SkillBlocked(parsed.error);
  input = parsed.mode === 'summary'
    ? { mode: 'voxels', bounds: DEFAULT_VOXEL_BOUNDS, format: 'visible' }
    : parsed;
  // Validate cursor scope before any block/entity read. No reanchoring on failure.
  const query = input.mode === 'voxels' ? openVoxelQuery(bot, input) : null;
  const position = pointOf(bot.entity.position), feet = position.map(Math.floor) as Point;
  // Mineflayer supplies eyeHeight at runtime; prismarine-entity's declarations omit it.
  const { eyeHeight } = bot.entity as Bot['entity'] & { eyeHeight?: number };
  const eye: Point = [position[0], position[1] + (eyeHeight ?? 1.62), position[2]];
  const frame = { position, feet, eye, eyeHeightSource: eyeHeight === undefined ? 'standing-default' : 'client',
    yawDeg: round(bot.entity.yaw * 180 / Math.PI), pitchDeg: round(bot.entity.pitch * 180 / Math.PI) };
  // This independent local view does not contribute to the requested grid's coverage.
  // A dense page may start at a remote corner or a prior cursor's original position.
  const focus = maxTextChars === undefined ? undefined : {
    footing: footingFromBot(bot),
    cells: [feet, eye.map(Math.floor) as Point].map(at => ({
      at, block: observedBlock(bot, { x: at[0], y: at[1], z: at[2] })
        ? bot.blockAt(new Vec3(...at), false)?.name ?? null : null,
    })),
    entities: Object.values(bot.entities).filter(e => e !== bot.entity && e.id !== bot.entity.id && e.position)
      .map(e => ({ e, distance: Math.hypot(e.position.x-position[0], e.position.y-position[1], e.position.z-position[2]) }))
      .filter(({ distance }) => distance <= 8)
      .sort((a, b) => a.distance - b.distance || a.e.id - b.e.id)
      .filter(({ e }) => observedEntity(bot, e)).slice(0, 3).map(({ e, distance }) => ({
        id: e.id, name: e.username ?? e.name ?? e.type, position: pointOf(e.position), distance: round(distance),
      })),
  };
  const observedAt = new Date().toISOString();
  const cache = new Map<string, Sample>();
  const attemptedCells = new Set<string>();
  const read = (cell: Point, page = true): Sample => {
    const key = cell.join(','), prior = cache.get(key);
    if (page) attemptedCells.add(key);
    if (prior) return prior;
    if (cache.size >= SPATIAL_OBSERVATION_LIMITS.reads) return { unknown: 'read-budget' };
    const block = bot.blockAt(new Vec3(...cell));
    if (block && input.mode !== 'rays' && !observedBlock(bot,{x:cell[0],y:cell[1],z:cell[2]})) {
      const sample: Sample = {unknown:'occluded'};
      cache.set(key,sample);return sample;
    }
    const sign = input.mode === 'sites' ? signTextSnapshot(block) : null;
    const sample: Sample = block ? { material: {
      name: block.name, stateId: block.stateId,
      properties: typeof block.getProperties === 'function' ? block.getProperties() : null,
      air: AIR_NAMES.has(block.name), liquid: LIQUIDS.has(block.name),
      collision: block.shapes === undefined ? null : block.shapes.map(s => [...s] as Box),
      vision: observationTransparent(block.name) ? 'transparent' : block.shapes === undefined ? 'unknown' : 'shape-dependent',
      ...(sign ? { sign } : {}),
    } } : { unknown: 'unloaded' };
    cache.set(key, sample);
    return sample;
  };
  const columns = focus && query && maxTextChars !== undefined && maxTextChars >= 7_000
    ? localColumnSamples(query, feet, at => read(at, false)) : undefined;
  const common = { source: 'client-visible-world' as const, observedAt,
    world: readWorldIdentity(bot), dimension: bot.game?.dimension ?? null, frame,
    ...(focus ? { focus: columns ? { ...focus, columns } : focus } : {}) };
  if (input.mode === 'sites') {
    const sites=spatialSites(read, input.sites).map(site => {
      const target = read(site.at), sign = 'material' in target ? target.material.sign : null;
      if (!sign) return site;
      if (maxTextChars === undefined) return { ...site, sign };
      const front = sign.front?.slice(0, 160) ?? null, back = sign.back?.slice(0, 160) ?? null;
      return { ...site, sign: { ...sign, front, back,
        truncated: sign.truncated || front !== sign.front || back !== sign.back } };
    });
    const selfFooting = {source:'client-contact' as const,...footingFromBot(bot)};
    for (let take = sites.length; take > 0; take--) {
      const page = sites.slice(0,take);
      const remainingCount = sites.length-take;
      const unknownTargets = page.filter(s=>s.target===null).length;
      const partial = remainingCount > 0 || unknownTargets > 0 || page.some(s=>s.body.unknown>0||s.landing?.clearance==='unknown'||s.below.topArea===null||s.faces.some(f=>f.area===null));
      const result = {
        ...common, position,kind:'sites' as const,status:partial?'partial' as const:'complete' as const, selfFooting,
        coverage:{requestedSites:sites.length,observedTargets:page.length-unknownTargets,unknownTargets,
          airTargets:page.filter(s=>s.target&&AIR_NAMES.has(s.target.block)).length,
          ...(maxTextChars !== undefined ? { returnedSites: take, remainingCount } : {})},
        ...(remainingCount > 0 ? { next_safe_read: { mode: 'sites' as const, sites: input.sites.slice(take) } } : {}),
        interpretation:'null=未知（遮挡、未加载或未核实），不等于空气、无支撑或不可达。仅 target.block 明示 air/cave_air/void_air 才是已观察空气；selfFooting 是本人当前接触，不代表候选落点。',
        sites: page, blockReads: cache.size,
        geometry: 'absolute cells; faces: ref+face=target, boundary area 0..1 (0 omitted, null unknown); body=0.6x1.8 centered, block collisions + 1-cell collar, first 3 hits/count, fluids by cell. landing.topY is the measured slab/stair top; next is null if blocked, a walk-only dry run if fractional/unknown, or an exact goto candidate. Route and placement still need verification.',
      };
      if (maxTextChars === undefined || JSON.stringify(result).length <= maxTextChars-SPATIAL_READOUT_TEXT_RESERVE) return result;
    }
    throw new SkillBlocked('单格观测超过字符预算，请另用读牌或局部观察工具核对细节。');
  }
  if (query?.format === 'visible') return visibleVoxelObservation(query,common,read,maxTextChars??SPATIAL_OBSERVATION_LIMITS.text);
  const entities: EntityObservation[] = Object.values(bot.entities).filter(e => e !== bot.entity && e.id !== bot.entity.id && observedEntity(bot,e)).map(e => {
    const p = pointOf(e.position);
    const bounds: Box | null = Number.isFinite(e.width) && e.width > 0 && Number.isFinite(e.height) && e.height > 0
      ? [p[0] - e.width / 2, p[1], p[2] - e.width / 2, p[0] + e.width / 2, p[1] + e.height, p[2] + e.width / 2] : null;
    return { id: e.id, name: e.username ?? e.name ?? e.type, position: p, bounds };
  }).sort((a, b) => {
    const distance = (at: Point) => Math.hypot(at[0]-position[0], at[1]-position[1], at[2]-position[2]);
    return (maxTextChars === undefined ? 0 : distance(a.position) - distance(b.position)) || a.id - b.id;
  });
  if (input.mode === 'rays' && entities.length > SPATIAL_OBSERVATION_LIMITS.entities) throw new SkillBlocked(`当前实体超过 ${SPATIAL_OBSERVATION_LIMITS.entities} 个，未返回不完整射线观测`);
  if (input.mode === 'voxels') {
    let cap: number = SPATIAL_OBSERVATION_LIMITS.cells, entityCap: number = SPATIAL_OBSERVATION_LIMITS.entities;
    let textLimited = false, omitDetail = false;
    for (;;) {
      const page = voxelPage(query!, cap), { bounds } = page;
      const exitSamples = new Map<string, Sample>();
      const palette: Material[] = [], paletteIds = new Map<string, number>(), cells: number[] = [];
      const counts: number[] = [], landmarks: Array<{ at: Point; palette: number; distance: number }> = [];
      let unknownCells = 0, invisibleCount=0, unloadedCount=0, omittedDetailCount=0;
      for (let y = bounds[1]; y <= bounds[4]; y++) for (let z = bounds[2]; z <= bounds[5]; z++) for (let x = bounds[0]; x <= bounds[3]; x++) {
        const sample: Sample = omitDetail ? { unknown: 'read-budget' } : read([x, y, z]);
        if (Math.abs(y - feet[1]) <= 1 && Math.abs(x - feet[0]) + Math.abs(z - feet[2]) === 1) {
          exitSamples.set(`${x},${y},${z}`, sample);
        }
        if ('unknown' in sample) {
          cells.push(-1); unknownCells++;
          if(sample.unknown==='unloaded')unloadedCount++;
          else if(sample.unknown==='occluded')invisibleCount++;
          else omittedDetailCount++;
          continue;
        }
        const key = JSON.stringify(sample.material);
        let id = paletteIds.get(key);
        if (id === undefined) { id = palette.length; paletteIds.set(key, id); palette.push(sample.material); }
        cells.push(id);
        counts[id] = (counts[id] ?? 0) + 1;
        if (/(?:^|_)(?:stairs|slab|ladder|door|trapdoor|fence_gate|sign)$/.test(sample.material.name)) {
          landmarks.push({ at: [x,y,z], palette: id, distance: round(Math.hypot(x-feet[0],y-feet[1],z-feet[2])) });
        }
      }
      const region = [...bounds] as Box;
      for (let i = 3; i < 6; i++) region[i]++;
      const nearby = entities.filter(e => e.bounds
        ? [0, 1, 2].every(i => e.bounds![i] < region[i + 3] && e.bounds![i + 3] > region[i])
        : [0, 1, 2].every(i => e.position[i] >= region[i] && e.position[i] < region[i + 3]));
      landmarks.sort((a,b) => a.distance-b.distance || a.at[1]-b.at[1] || a.at[2]-b.at[2] || a.at[0]-b.at[0]);
      const materialCounts = palette.map((p,id) => ({ palette:id, name:p.name, cells:counts[id] })).sort((a,b) => b.cells-a.cells);
      let signPreviews = 0;
      const materialLimit = maxTextChars === undefined ? 16 : 8;
      const landmarkLimit = maxTextChars === undefined ? 12 : 6;
      const summary = { observedCells: cells.length-unknownCells, totalCells: cells.length, unknownCells,
        unknownMeaning: '-1=不可见、未加载或细节未返回，不是空气或实心，也不能排除目标或通道；未返回区域不作地形判断',
        headLayerIncluded: bounds[1] <= feet[1]+1 && bounds[4] >= feet[1]+1,
        materials: materialCounts.slice(0,materialLimit), omittedMaterials: Math.max(0,materialCounts.length-materialLimit),
        landmarks: landmarks.slice(0,landmarkLimit).map(({ at,palette:id }) => {
          const sign = /(?:^|_)sign$/.test(palette[id].name) && signPreviews++ < 3
            ? signTextSnapshot(bot.blockAt(new Vec3(...at))) : null;
          return { at, name:palette[id].name, properties:palette[id].properties,
            ...(sign ? { sign:{...sign,front:sign.front?.slice(0,160)??null,back:sign.back?.slice(0,160)??null,
              truncated:sign.truncated||(sign.front?.length??0)>160||(sign.back?.length??0)>160} } : {}) };
        }),
        omittedLandmarks: Math.max(0,landmarks.length-landmarkLimit),
        note: '仅列实际观察到的地标；门、楼梯、牌子是核验线索，不证明入口、整条路线可达或施工权限。' };
      const partialReasons = [
        ...(page.coverage.remainingCount && !textLimited ? ['cell_budget'] : []),
        ...(textLimited ? ['text_budget'] : []), ...(unknownCells ? ['unknown_cells'] : []),
        ...(nearby.length > entityCap ? ['entity_budget'] : []),
      ];
      const openExits = observedCardinalExits(feet, exitSamples);
      const result = voxelReceipt({ ...common, ...(openExits.length ? { openExits } : {}), format:'dense' as const, kind: 'voxels' as const, status: partialReasons.length ? 'partial' as const : 'complete' as const,
        complete: partialReasons.length === 0, coverage: { ...page.coverage, observedCount: cells.length-unknownCells,
          unknownCount: unknownCells, invisibleCount, unloadedCount, omittedDetailCount, readAttemptedCount: attemptedCells.size,
          unreturnedAttemptedCount: Math.max(0,attemptedCells.size-cells.length),
          partialReasons, omittedEntityCount: Math.max(0,nearby.length-entityCap) }, next: page.next,
        bounds, summary, order: 'y,z,x; x fastest', palette, cells, unknownCells, entities: nearby.slice(0,entityCap),
        geometry: 'collision boxes in local block coordinates; null=unread, []=no collision; liquids remain materials; openExits are observed adjacent level candidates only, not verified routes' });
      if (JSON.stringify(result).length <= (maxTextChars ?? SPATIAL_OBSERVATION_LIMITS.text)-SPATIAL_READOUT_TEXT_RESERVE) return result;
      textLimited = true;
      // Keep closest entities after folding extra entities; shrink the contiguous
      // geometry page with a real cursor before losing the remaining encounters.
      const retained = maxTextChars === undefined ? 0 : 3;
      const currentEntities = Math.min(entityCap, nearby.length);
      if (currentEntities > retained) { entityCap = Math.max(retained, Math.floor(currentEntities / 2)); continue; }
      if (cap > 1) { cap = Math.max(1,Math.floor(cap/2)); continue; }
      if (currentEntities > 0) { entityCap = 0; continue; }
      // A pathological single material cannot fit: retain its coordinate as unknown.
      if (omitDetail) throw new SkillBlocked('当前观测的最小页超过字符预算，请缩小读取范围。');
      omitDetail = true;
    }
  }
  const unreadEntityIds = entities.filter(e => !e.bounds).map(e => e.id);
  const rays = input.rays.map(([pitchDeg, yawDeg, range]) => {
    const direction = rayDirection(bot.entity.yaw + yawDeg * Math.PI / 180, Math.max(-Math.PI / 2, Math.min(Math.PI / 2, bot.entity.pitch + pitchDeg * Math.PI / 180)));
    const terrain = collisionRay(eye, direction, range, read);
    let entity: EntityHit | null = null;
    for (const e of entities) {
      const distance = e.bounds ? intersect(eye, direction, e.bounds, range) : null;
      if (distance !== null && (!entity || distance < entity.distance)) entity = { kind: 'entity', distance, point: atDistance(eye, direction, distance), entity: e };
    }
    if (entity && (terrain.kind === 'unknown' || (terrain.kind !== 'clear' && entity.distance >= terrain.distance))) entity = null;
    if (entity) entity.distance = round(entity.distance);
    const entityBeforeTerrain = entity ? (entity.distance < terrain.distance || terrain.kind === 'clear' && entity.distance <= range
      ? true : terrain.kind === 'unknown' ? null : false) : null;
    const first = entityBeforeTerrain ? 'entity' : terrain.kind;
    return { pitchDeg, yawDeg, range, worldBearing: bearing(direction[0], direction[2]), direction: direction.map(round), terrain, entity,
      entityBeforeTerrain, first };
  });
  const result = { ...common, kind: 'rays' as const, rays, blockReads: cache.size, unreadEntityIds,
    geometry: 'Eye-origin collision rays. yawDeg and pitchDeg are offsets from the current view (positive left/up). worldBearing is the horizontal world compass (north=-Z, east=+X, vertical=null). Clearance along a ray does not verify footing. The one-cell shape collar stops verification at unknown cells; liquids and textures do not occlude; entities use connection-side boxes.' };
  if (maxTextChars === undefined) return result;

  const ids = unreadEntityIds.slice(0, 12);
  const omittedUnreadEntityCount = unreadEntityIds.length - ids.length;
  // Keep the explicitly requested first ray; then prefer the nearest observed
  // obstructions/actors, before supplying low-value distant clear rays.
  const priority = rays.map((_ray, index) => index).sort((a, b) => {
    const hit = (index: number) => (rays[index].entity as EntityHit | null)?.distance ?? rays[index].terrain.distance;
    return Number(b === 0) - Number(a === 0) || hit(a) - hit(b) || a - b;
  });
  for (let take = rays.length; take > 0; take = take === 1 ? 0 : Math.max(1, Math.floor(take * .75))) {
    const selected = new Set(priority.slice(0, take));
    const page = rays.filter((_ray, index) => selected.has(index));
    const continuation = input.rays.filter((_ray, index) => !selected.has(index));
    const unknownRays = page.filter(ray => ray.terrain.kind === 'unknown').length;
    const partial = continuation.length > 0 || unknownRays > 0 || unreadEntityIds.length > 0;
    const bounded = { ...result, rays: page, unreadEntityIds: ids, status: partial ? 'partial' as const : 'complete' as const,
      complete: !partial, coverage: { requestedRays: rays.length, returnedRays: page.length, unknownRays,
        remainingCount: continuation.length, omittedUnreadEntityCount },
      next_safe_read: continuation.length ? { mode: 'rays' as const, rays: continuation } : null,
      ...(continuation.length ? { partial_reason: 'text_budget', continuationNote: '再读取剩余相对角度会使用当时的视角与位置。' } : {}),
    };
    if (JSON.stringify(bounded).length <= maxTextChars - SPATIAL_READOUT_TEXT_RESERVE) return bounded;
  }
  throw new SkillBlocked('当前射线观测超过字符预算，请缩短范围或减少射线。');
}

/** Put coverage interpretation before dense geometry; keep the full native data. */
export function observeSpatial(bot: Bot, input: SpatialObserveInput, options: { maxTextChars?: number } = {}) {
  const body = nativeBodyReadiness(bot);
  if (body && (body.positionAt === null || body.phase === 'closed'))
    throw new SkillBlocked('当前登录/重生/切换后的服务器落点尚未确认；旧位置和旧方块不是当前空间现场，等待原生位置同步后重读。');
  const { maxTextChars } = options;
  if (maxTextChars !== undefined && (!Number.isSafeInteger(maxTextChars) || maxTextChars < 4096
    || maxTextChars > SPATIAL_OBSERVATION_LIMITS.text)) {
    throw new RangeError(`空间观测字符预算应是 4096–${SPATIAL_OBSERVATION_LIMITS.text} 的整数。`);
  }
  const data = readSpatialObservation(bot, input, maxTextChars);
  // Keep observed materials beside coverage, ahead of a long geometry body.
  const result = { readout: spatialReadout(data), ...('summary' in data ? { summary: data.summary } : {}), ...data };
  if (maxTextChars !== undefined && JSON.stringify(result).length > maxTextChars) {
    throw new SkillBlocked('当前观测超过字符预算，请缩小 bounds 或减少 sites。');
  }
  return result;
}

export function summarizeSpatialObservation(data: Record<string, unknown>): Record<string, unknown> {
  const kind = String(data.kind ?? '');
  if (kind === 'voxels') {
    const counts = new Map<string, number>();
    // Only this visible page carries absolute, line-of-sight-checked surface cells.
    // query_anchor is a scan origin, never an implied location for a material.
    const seen = new Map<string, Point>();
    const existing = data.summary as { materials?: Array<{ name?: string; cells?: number }>; omittedMaterials?: number;
      observedCells?: number; unknownCells?: number; headLayerIncluded?: boolean; landmarks?: Array<{ at: unknown; name: string }> } | undefined;
    if (Array.isArray(existing?.materials)) {
      for (const m of existing.materials) {
        if (typeof m?.name === 'string' && typeof m.cells === 'number') counts.set(m.name, (counts.get(m.name) ?? 0) + m.cells);
      }
      // Only index evidence returned on this exact dense page. No extra
      // world reads, no inference from aggregate counts or unknown cells.
      const {bounds:b,cells,palette,order}=data;
      if (data.format==='dense' && order==='y,z,x; x fastest' && Array.isArray(cells)
          && Array.isArray(palette) && Array.isArray(b) && b.length===6 && b.every(Number.isSafeInteger)) {
        const dx=b[3]-b[0]+1,dy=b[4]-b[1]+1,dz=b[5]-b[2]+1;
        if (dx>0 && dy>0 && dz>0 && cells.length===dx*dy*dz && cells.length<=SPATIAL_OBSERVATION_LIMITS.cells) {
          const feet=(data.frame as {feet?:Point}|undefined)?.feet;
          const dist=(p:Point)=>Array.isArray(feet)&&feet.every(Number.isFinite)
            ? Math.hypot(p[0]-feet[0],p[1]-feet[1],p[2]-feet[2]) : 0;
          for (let i=0;i<cells.length;i++) {
            const id=cells[i];
            if (!Number.isSafeInteger(id)||id<0||id>=palette.length) continue;
            const name=palette[id]?.name;
            if (!counts.has(name)||!name||/^(?:air|cave_air|void_air)$/.test(name)) continue;
            const p:Point=[b[0]+i%dx,b[1]+Math.floor(i/(dx*dz)),b[2]+Math.floor(i/dx)%dz];
            const old=seen.get(name);
            if (!old||dist(p)<dist(old)) seen.set(name,p);
          }
        }
      }
    } else if (Array.isArray(data.palette) && Array.isArray(data.blocks)) {
      const palette = data.palette as Array<{ name?: string }>;
      for (const entry of data.blocks as Array<[number, number, number, number]>) {
        const name = palette[entry[3]]?.name;
        if (!name) continue;
        counts.set(name, (counts.get(name) ?? 0) + 1);
        if (data.format === 'visible' && !seen.has(name) && entry.length === 4
            && entry.every(Number.isSafeInteger)) {
          // Visible pages are ordered by distance to the original scan anchor.
          seen.set(name, [entry[0], entry[1], entry[2]]);
        }
      }
    }
    const materials = [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 8)
      .map(([name, cells], rank) => {
        const seenAt = rank < 4 ? seen.get(name) : undefined;
        return seenAt ? { name, cells, seenAt } : { name, cells };
      });
    const landmarks = Array.isArray(existing?.landmarks)
      ? existing.landmarks.slice(0, 4).map(l => ({ at: l.at, name: l.name }))
      : [];
    const entities = Array.isArray(data.entities)
      ? (data.entities as Array<{ name?: string; position?: unknown }>).slice(0, 5).map(e => ({ name: e.name ?? 'entity', position: e.position }))
      : Array.isArray((data.focus as { entities?: Array<{ name?: string; distance?: number }> } | undefined)?.entities)
        ? (data.focus as { entities: Array<{ name?: string; distance?: number }> }).entities.slice(0, 5).map(e => ({ name: e.name ?? 'entity', distance: e.distance }))
        : [];
    const columns = (data.focus as {columns?: ReturnType<typeof localColumnSamples>} | undefined)?.columns;
    const cov = (data.coverage as { returnedCount?: number; unknownCount?: number; observedCount?: number } | undefined) ?? {};
    const openExits = Array.isArray(data.openExits)
      ? (data.openExits as unknown[]).filter((d): d is string => typeof d === 'string')
      : [];
    return {
      kind: 'voxels',
      format: data.format ?? 'dense',
      status: data.status ?? 'complete',
      observedCells: existing?.observedCells ?? data.observed_count ?? cov.observedCount ?? null,
      unknownCells: existing?.unknownCells ?? (data.readout as { unknownCount?: number | null } | undefined)?.unknownCount ?? cov.unknownCount ?? null,
      materials,
      omittedMaterials: (existing?.omittedMaterials ?? 0) + Math.max(0, counts.size - materials.length),
      ...(openExits.length ? { openExits } : {}),
      ...(data.format === 'dense' && data.next_safe_read && Array.isArray(data.bounds) ? {
        pageBounds: data.bounds,
        headLayerIncluded: existing?.headLayerIncluded,
      } : {}),
      ...(columns ? { nearFeet: columns } : {}),
      ...(landmarks.length ? { landmarks } : {}),
      ...(entities.length ? { entities } : {}),
    };
  }
  if (kind === 'rays') {
    const rays = Array.isArray(data.rays) ? data.rays as Array<Record<string, any>> : [];
    let blockHits = 0, entityHits = 0, clearRays = 0, unknownRays = 0;
    let nearestHit: Record<string, unknown> | null = null;
    let furthestHit: Record<string, unknown> | null = null;
    const clearBearings = new Set<string>();
    let furthestClear: { worldBearing: string | null; range: number } | null = null;
    for (const r of rays) {
      if (r.first === 'entity' && r.entity) {
        entityHits++;
        const dist = Number(r.entity.distance);
        if (!nearestHit || dist < Number(nearestHit.distance)) {
          nearestHit = { kind: 'entity', name: r.entity.entity?.name ?? 'entity', distance: dist, worldBearing: r.worldBearing ?? null };
        }
      } else if (r.terrain?.kind === 'block') {
        blockHits++;
        const dist = Number(r.terrain.distance);
        const hit = { kind: 'block', name: r.terrain.material?.name ?? 'block', distance: dist, worldBearing: r.worldBearing ?? null };
        if (!nearestHit || dist < Number(nearestHit.distance)) nearestHit = hit;
        if (!furthestHit || dist > Number(furthestHit.distance)) furthestHit = hit;
      } else if (r.terrain?.kind === 'clear') {
        clearRays++;
        if (typeof r.worldBearing === 'string' && r.worldBearing) clearBearings.add(r.worldBearing);
        const range = Number(r.range ?? r.terrain?.distance ?? 0);
        if (!furthestClear || range > furthestClear.range) {
          furthestClear = { worldBearing: typeof r.worldBearing === 'string' ? r.worldBearing : null, range };
        }
      } else {
        unknownRays++;
      }
    }
    const showFurthestHit = Boolean(
      furthestHit &&
      (!nearestHit ||
        furthestHit.worldBearing !== nearestHit.worldBearing ||
        Number(furthestHit.distance) > Number(nearestHit.distance) + 1),
    );
    return {
      kind: 'rays', status: data.status ?? 'complete', checked: rays.length,
      blockHits, entityHits, clearRays, unknownRays,
      ...(clearBearings.size > 0 ? { clearBearings: [...clearBearings] } : {}),
      ...(furthestClear ? { furthestClear } : {}),
      ...(nearestHit ? { nearestHit } : {}),
      ...(showFurthestHit && furthestHit ? { furthestHit } : {}),
    };
  }
  if (kind === 'sites') {
    const pages = Array.isArray(data.sites) ? data.sites as Array<Record<string, any>> : [];
    let unknownTargets = 0, bodyClearCount = 0;
    const sites = pages.map(s => {
      const targetBlock = s.target?.block ?? null;
      if (targetBlock === null) unknownTargets++;
      // A partially observed collision collar is not evidence of a blocker.
      // Conversely a clear body volume can still contain water.
      const body = s.body;
      const hits = Array.isArray(body?.hits) ? body.hits : undefined;
      const clear = hits?.length || body?.blockers > 0 || body?.clear === false ? false
        : hits && body.unknown === 0 && body.clear !== null ? true : null;
      if (clear) bodyClearCount++;
      const fluid = body?.fluidHits?.[0]?.block;
      // Only use properties of the visible target. A head alone never reveals its hidden base.
      const piston = targetBlock === 'piston' || targetBlock === 'sticky_piston' || targetBlock === 'piston_head';
      const props = piston ? s.target?.properties : undefined;
      return {
        at: s.at, target: targetBlock, clear,
        ...(typeof props?.facing === 'string' ? { facing:props.facing } : {}),
        ...(typeof props?.extended === 'boolean' ? { extended:props.extended } : {}),
        ...(s.crop ? {crop:s.crop} : {}),
        ...(s.below?.block ? { below: s.below.block } : {}),
        ...(hits?.[0]?.block ? { blocker: hits[0].block } : {}),
        ...(fluid ? { fluid } : {}),
        ...(s.landing?.next ? { next: s.landing.next } : {}),
      };
    });
    return { kind: 'sites', status: data.status ?? 'complete', total: sites.length, unknownTargets, bodyClearCount,
      ...(sites.some(s => s.target === 'piston_head')
        ? { pistonHint: '活塞头是伸出部分。先断电核对基座与伸向，勿拆推头或直接判缺料。放置可用 material:"sticky_piston[facing=east]" 等指定方向。' } : {}),
      ...(sites.some(s => s.clear === null || s.fluid)
        ? { clearanceRule: 'clear 只判断身体碰撞，null 表示净空未核实；有水不算干岸。' } : {}),
      sites };
  }
  return { kind, status: data.status ?? 'unknown' };
}

export function computeSpatialDelta(prevSummary: Record<string, unknown>, nextSummary: Record<string, unknown>): Record<string, unknown> | null {
  const kind = String(nextSummary.kind ?? prevSummary.kind ?? '');
  if (kind === 'voxels') {
    const toMap = (s: Record<string, unknown>) => new Map(
      (Array.isArray(s.materials) ? s.materials as Array<{ name: string; cells: number }> : []).map(m => [m.name, m.cells]),
    );
    const prev = toMap(prevSummary), next = toMap(nextSummary);
    const materials: Record<string, { before: number | null; after: number | null; delta: number | null }> = {};
    for (const key of new Set([...prev.keys(), ...next.keys()])) {
      const a = prev.get(key) ?? (Number(prevSummary.omittedMaterials) > 0 ? null : 0);
      const b = next.get(key) ?? (Number(nextSummary.omittedMaterials) > 0 ? null : 0);
      if (a !== b) materials[key] = { before: a, after: b, delta: a === null || b === null ? null : b - a };
    }
    const prevEnt = JSON.stringify(prevSummary.entities ?? []), nextEnt = JSON.stringify(nextSummary.entities ?? []);
    const diff: Record<string, unknown> = {};
    if (Object.keys(materials).length > 0) diff.materials = materials;
    if (prevSummary.observedCells !== nextSummary.observedCells) diff.observedCells = { before: prevSummary.observedCells, after: nextSummary.observedCells };
    if (prevSummary.unknownCells !== nextSummary.unknownCells) diff.unknownCells = { before: prevSummary.unknownCells, after: nextSummary.unknownCells };
    if (prevEnt !== nextEnt) diff.entities = { before: prevSummary.entities ?? [], after: nextSummary.entities ?? [] };
    return Object.keys(diff).length > 0 ? diff : null;
  }
  if (kind === 'rays') {
    const diff: Record<string, unknown> = {};
    for (const k of ['blockHits', 'entityHits', 'clearRays', 'unknownRays'] as const) {
      if (prevSummary[k] !== nextSummary[k]) diff[k] = { before: prevSummary[k], after: nextSummary[k] };
    }
    if (JSON.stringify(prevSummary.nearestHit ?? null) !== JSON.stringify(nextSummary.nearestHit ?? null)) {
      diff.nearestHit = { before: prevSummary.nearestHit ?? null, after: nextSummary.nearestHit ?? null };
    }
    return Object.keys(diff).length > 0 ? diff : null;
  }
  if (kind === 'sites') {
    if (JSON.stringify(prevSummary.sites ?? []) === JSON.stringify(nextSummary.sites ?? [])) return null;
    return { sites: { before: prevSummary.sites ?? [], after: nextSummary.sites ?? [] } };
  }
  return null;
}

export function spatialObservationText(bot: Bot, input: SpatialObserveInput): string {
  const text = JSON.stringify(observeSpatial(bot, input));
  if (text.length > SPATIAL_OBSERVATION_LIMITS.text) throw new SkillBlocked(`空间观测超过 ${SPATIAL_OBSERVATION_LIMITS.text} 字符，未返回截断数据；请减少 sites/rays 或缩小 bounds`);
  return text;
}
