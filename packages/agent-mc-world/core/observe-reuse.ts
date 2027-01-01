/**
 * Compact the model-facing text of overlapping visible samples. The caller
 * still supplies freshly sampled readout, summary and continuation data.
 */

import { createHash } from 'node:crypto';
import { remainingTravelDistance } from '../src/contracts/travel-distance.ts';
import { VOXEL_BUDGET, SPATIAL_QUERY_LIMITS } from './voxel-query-contract.ts';

/** Only broad, fully accounted terrain fans can share a cadence with a
 * default summary. Keep targeted rays, entity hits and unknowns independent.
 * This key describes the request geometry, NEVER the result of a scan. */
export function terrainFan(args:Record<string,unknown>):string|undefined {
  if (args.mode!=='rays' || (args.detail??'summary')!=='summary' ||
      Object.keys(args).some(k=>k!=='mode' && k!=='detail' && k!=='rays') ||
      !Array.isArray(args.rays) || args.rays.length<3 || args.rays.length>16) return;
  const sectors = new Set<number>();
  for (const v of args.rays) {
    if (!Array.isArray(v) || v.length!==3 || !v.every(Number.isFinite)) return;
    // Tuple order is [relative pitch, relative yaw, range]. Looking straight
    // up and down from one heading is not a horizontal terrain survey.
    const [pitch,yaw,range]=v;
    if (Math.abs(pitch)>90 || Math.abs(yaw)>180 || range<=0 || range>SPATIAL_QUERY_LIMITS.range) return;
    if (Math.abs(pitch)<=45 && range>=6) sectors.add((Math.round(yaw/90)%4+4)%4);
  }
  if (sectors.size>=3) return JSON.stringify(args.rays);
}

export function completeTerrainFan(data:Record<string,unknown>):boolean {
  return data.kind==='rays' && data.status==='complete' && data.complete===true
    && Array.isArray(data.unreadEntityIds) && !data.unreadEntityIds.length
    && Array.isArray(data.rays) && data.rays.length>=3
    && data.rays.every(r=>!r?.entity && (r?.first==='block' || r?.first==='clear'));
}

// A moving fight generates new anchors and revisions. Count polling cadence,
// never pretend fresh observations are identical or a pending action.
export class CombatSummaryCadence {
  private samples: number[] = [];
  private health = 0;
  private suspended?: number;
  private scene?: string;
  private fan?: { key: string; at: number };
  reset() { this.samples = []; this.health = 0; this.suspended=undefined; this.scene=undefined; this.fan=undefined; }
  record(now: number, health: number, eligible: boolean, suspended?:number, fan?:string, scene?:string): boolean {
    if(this.suspended!==suspended || this.scene!==scene)this.reset();
    if (!eligible || !Number.isFinite(health) || health <= 10 || health < this.health) {
      this.reset();
      return false;
    }
    this.health = health;
    // When the same task remains suspended behind autonomous combat, a
    // normal model turn may take 4–5s. Still require four fresh, safe reads.
    this.suspended=suspended;
    this.scene=scene;
    const limit=suspended!==undefined && Number.isSafeInteger(suspended) && suspended>0 ? 16_000 : 6500;
    // Allow a first explicit scan even after three summaries. A previous
    // window, clock reset or different bearing cannot spend this allowance.
    if (fan !== undefined) {
      if (this.fan?.key !== fan || now < this.fan.at || now - this.fan.at > limit) this.samples = [];
      this.fan = { key: fan, at: now };
    }
    this.samples = this.samples.filter(t => now >= t && now - t <= limit);
    this.samples.push(now);
    if (this.samples.length < 4) return false;
    this.samples = [];
    this.fan = undefined;
    return true;
  }
}

// Count fresh progress only. A stop, turn away, damage, or task/scene
// change invalidates the streak. Never reuse a sample or gate a tool here.
export class TravelSummaryCadence {
  private previous?: { key:string; distance:number; at:number; first:number; health:number; count:number };
  reset() { this.previous = undefined; }
  record(now:number, health:number, sample?:{ task:number; step:number; dimension:string; destination:number[]; anchor:number[]; survey?:true }) {
    const dest = sample?.destination;
    if (!sample || !dest || !sample.dimension || ![2,3].includes(dest.length) || sample.anchor.length !== 3
        || ![now,health,sample.task,sample.step,...dest,...sample.anchor].every(Number.isFinite)
        || health <= 10 || health < (this.previous?.health ?? 0)) {
      this.reset();
      return false;
    }
    const measure=remainingTravelDistance(dest,sample.anchor[0]!,sample.anchor[1],sample.anchor[2]!);
    if (!measure || measure.distance <= 6 || !Number.isFinite(measure.distance)) { this.reset(); return false; }
    const {distance}=measure;
    const key = JSON.stringify([sample.task,sample.step,sample.dimension,dest]);
    const prev = this.previous;
    const advancing = prev && key === prev.key && now >= prev.at && now-prev.first <= 12_000
      && prev.distance-distance >= 0.75;
    // A fan may only bridge two plain summaries. It neither starts nor
    // ends a poll, and consecutive fans may be inspecting a feature.
    if (sample.survey && (!advancing || prev.count !== 1)) { this.reset(); return false; }
    const count = advancing ? prev.count + 1 : 1;
    this.previous = {key,distance,at:now,first:advancing ? prev.first : now,health,count};
    if (count < 3) return false;
    this.reset();
    return true;
  }
}

type Bounds = [number, number, number, number, number, number];

export interface ObserveHistoryEntry {
  mode: string;
  format: string;
  anchor: [number, number, number];
  worldBounds: Bounds;
  observedAt: string;
  observedAtMs: number;
  footingExact: string;
  footingClass: string;
  entitiesKey: string;
  structuresKey: string;
  geometryKey: string;
  coverageKey: string;
  materials: ReadonlyMap<string, number>;
  openExitsKey: string;
}

interface ObserveReuseMatch {
  entry: ObserveHistoryEntry;
  ageMs: number;
  movedBlocks: number;
}

const AMBIENT_TERRAIN_MATERIAL_RE = /^(?:grass_block|short_grass|tall_grass|dirt|coarse_dirt|rooted_dirt|podzol|mud|sand|red_sand|gravel|clay|snow|snow_block|ice|packed_ice|blue_ice|stone|deepslate|granite|diorite|andesite|tuff|calcite|.*terracotta|.*leaves|fern|large_fern|dead_bush|dandelion|poppy|seagrass|tall_seagrass|kelp|moss_block|moss_carpet|mycelium|sandstone|red_sandstone)$/;

function footingSignatures(footing: unknown) {
  const f = footing && typeof footing === 'object' ? footing as { kind?: unknown; block?: unknown; grounded?: unknown } : {};
  const exact = JSON.stringify([f.kind ?? null, f.block ?? null, f.grounded ?? null]);
  // A moving body can briefly alternate between supported and airborne.
  // Unverified support and fluid contact stay distinct.
  const coarse = f.kind === 'support' || f.kind === 'air' ? 'terrestrial' : exact;
  return { exact, coarse };
}

function entitiesSignature(entities: unknown): string {
  if (!Array.isArray(entities)) return '[]';
  const rows = entities
    .filter((e): e is { id?: unknown; name?: unknown; distance?: unknown } => Boolean(e && typeof e === 'object'))
    .map((e) => JSON.stringify([e.id ?? null, e.name ?? null,
      typeof e.distance === 'number' && e.distance <= 4 ? 'near' : 'visible']));
  return JSON.stringify(rows.sort());
}

function materialsMapFromSummary(summary: Record<string, unknown>): Map<string, number> {
  const out = new Map<string, number>();
  if (!Array.isArray(summary.materials)) return out;
  for (const row of summary.materials) {
    if (!row || typeof row !== 'object') continue;
    const material = row as { name?: unknown; cells?: unknown };
    if (typeof material.name === 'string' && typeof material.cells === 'number' && Number.isFinite(material.cells)) {
      out.set(material.name, material.cells);
    }
  }
  return out;
}

function surfaceSignatures(data: Record<string, unknown>): { structures: string; geometry: string } {
  const palette = Array.isArray(data.palette)
    ? data.palette as Array<{ name: string; stateId?: number; properties?: unknown; sign?: unknown }>
    : null;
  if (!palette) return { structures: '', geometry: '' };
  const structures: string[] = [];
  const geometry: string[] = [];
  if (data.format === 'visible' && Array.isArray(data.blocks)) {
    for (const [x, y, z, index] of data.blocks as Array<[number, number, number, number]>) {
      const material = palette[index];
      if (!material) continue;
      const cell = JSON.stringify([x, y, z, material.name, material.stateId ?? null, material.sign ?? null]);
      geometry.push(cell);
      if (!AMBIENT_TERRAIN_MATERIAL_RE.test(material.name)) structures.push(cell);
    }
  } else if (data.format === 'dense' && Array.isArray(data.cells)
    && Array.isArray(data.bounds) && data.bounds.length === 6 && data.bounds.every(Number.isInteger)) {
    const bounds = data.bounds as Bounds;
    const nx = bounds[3] - bounds[0] + 1;
    const nz = bounds[5] - bounds[2] + 1;
    const cells = data.cells as number[];
    for (let idx = 0; idx < cells.length; idx++) {
      const index = cells[idx]!;
      if (index < 0) continue;
      const material = palette[index];
      if (!material) continue;
      const dx = idx % nx;
      const rem = (idx - dx) / nx;
      const dz = rem % nz;
      const dy = (rem - dz) / nz;
      const cell = JSON.stringify([
        bounds[0] + dx, bounds[1] + dy, bounds[2] + dz,
        material.name, material.stateId ?? null, material.sign ?? null,
      ]);
      geometry.push(cell);
      if (material.name !== 'air' && material.name !== 'cave_air' && material.name !== 'void_air'
        && !AMBIENT_TERRAIN_MATERIAL_RE.test(material.name)) {
        structures.push(cell);
      }
    }
  } else {
    return { structures: '', geometry: '' };
  }
  const digest = (items: string[]) => createHash('sha256').update(items.sort().join('\n')).digest('hex');
  return { structures: digest(structures), geometry: digest(geometry) };
}

function fractionCoveredByPrevious(previous: Bounds, current: Bounds): number {
  const x = Math.max(0, Math.min(previous[3], current[3]) - Math.max(previous[0], current[0]) + 1);
  const y = Math.max(0, Math.min(previous[4], current[4]) - Math.max(previous[1], current[1]) + 1);
  const z = Math.max(0, Math.min(previous[5], current[5]) - Math.max(previous[2], current[2]) + 1);
  const volume = (current[3] - current[0] + 1) * (current[4] - current[1] + 1) * (current[5] - current[2] + 1);
  return x * y * z / volume;
}

export function buildObserveHistoryEntry(input: {
  mode: string;
  anchor: [number, number, number];
  observedAt: string;
  observedAtMs: number;
  footing: unknown;
  summary: Record<string, unknown>;
  data: Record<string, unknown>;
}): ObserveHistoryEntry | null {
  const { data, summary } = input;
  if (data.kind !== 'voxels' || (data.format !== 'visible' && data.format !== 'dense')
    || (input.mode !== 'summary' && input.mode !== 'voxels')) return null;
  const bounds = data.requested_bounds;
  if (!Array.isArray(bounds) || bounds.length !== 6 || !bounds.every(Number.isInteger)) return null;
  const focus = data.focus as { entities?: unknown } | undefined;
  const coverage = data.coverage as { unloadedCount?: number; omittedDetailCount?: number; remainingCount?: number } | undefined;
  const footing = footingSignatures(input.footing);
  const surface = surfaceSignatures(data);
  return {
    mode: input.mode,
    format: data.format,
    anchor: input.anchor,
    worldBounds: [...bounds] as Bounds,
    observedAt: input.observedAt,
    observedAtMs: input.observedAtMs,
    footingExact: footing.exact,
    footingClass: footing.coarse,
    entitiesKey: entitiesSignature(focus?.entities),
    structuresKey: surface.structures,
    geometryKey: surface.geometry,
    coverageKey: JSON.stringify([coverage?.unloadedCount ?? null, coverage?.omittedDetailCount ?? null,
      coverage?.remainingCount === undefined ? null : coverage.remainingCount > 0]),
    materials: materialsMapFromSummary(summary),
    openExitsKey: JSON.stringify([Array.isArray(summary.openExits) ? [...summary.openExits].sort() : [], summary.nearFeet ?? null]),
  };
}

export function findReusableObservation(
  history: readonly ObserveHistoryEntry[],
  current: ObserveHistoryEntry,
  options: { nowMs: number; movingTask: boolean },
): ObserveReuseMatch | null {
  for (let i = history.length - 1; i >= 0; i--) {
    const prev = history[i]!;
    if (prev.format !== current.format) continue;
    const ageMs = options.nowMs - prev.observedAtMs;
    if (ageMs < 0) continue;
    const horizontal = Math.hypot(current.anchor[0] - prev.anchor[0], current.anchor[2] - prev.anchor[2]);
    const vertical = Math.abs(current.anchor[1] - prev.anchor[1]);
    const activeWindow = options.movingTask && ageMs <= 5_000 && horizontal <= 14 && vertical <= 5;
    const calmWindow = ageMs <= 12_000 && horizontal <= 4 && vertical <= 2;
    if ((!activeWindow && !calmWindow) || fractionCoveredByPrevious(prev.worldBounds, current.worldBounds) < 0.5) continue;

    // Compare the newest relevant sample only. Skipping a changed sample in
    // favour of an older match would hide a change the caller last saw.
    if (activeWindow ? prev.footingClass !== current.footingClass : prev.footingExact !== current.footingExact) return null;
    const sameBounds = current.worldBounds.every((coordinate, i) => coordinate === prev.worldBounds[i]);
    if (prev.entitiesKey !== current.entitiesKey || prev.structuresKey !== current.structuresKey
      || prev.openExitsKey !== current.openExitsKey || prev.coverageKey !== current.coverageKey
      || (sameBounds && prev.geometryKey !== current.geometryKey)) return null;
    if (!activeWindow) {
      const newMaterial = [...current.materials].some(([name, cells]) => !prev.materials.has(name)
        && (cells >= 8 || horizontal <= 1));
      const removedMaterial = horizontal <= 1 && [...prev.materials.keys()].some(name => !current.materials.has(name));
      if (newMaterial || removedMaterial) return null;
    }

    const movedBlocks = Math.round(Math.hypot(horizontal, vertical) * 10) / 10;
    return { entry: prev, ageMs, movedBlocks };
  }
  return null;
}

/** Water moves the eye across voxel boundaries every tick. Always sample and
 * return the full machine result. Only compress rapid default text polls, using
 * a fixed baseline so that drifting away cannot extend the window forever. */
export class WaterPollWindow {
  private prior?: { at: number; pos: number[]; key: string; polls: number };
  reset(): void { this.prior = undefined; }
  sample(input: { at: number; pos: number[]; air: number | null; headWet: boolean; health: number;
    summary: Record<string,unknown>; task?: number; footing: unknown; entities: unknown; hazards: boolean }): number {
    const { at, pos, summary, air, headWet, health, task } = input;
    if (input.hazards || !Number.isFinite(health) || health <= 8 || (headWet && (air == null || air < 10))) {
      this.reset();
      return 0;
    }
    const names = [...materialsMapFromSummary(summary).keys()].sort();
    if (names.some(name => /lava|magma|fire|cactus|bubble_column|powder_snow/.test(name))) {
      this.reset();
      return 0;
    }
    const key = JSON.stringify([headWet, health, task, entitiesSignature(input.entities),
      footingSignatures(input.footing).exact, summary.openExits, names.filter(name => name !== 'water' && !AMBIENT_TERRAIN_MATERIAL_RE.test(name))]);
    const p = this.prior;
    if (!p || at < p.at || at - p.at >= 6000 || key !== p.key ||
      Math.hypot(pos[0]-p.pos[0],pos[2]-p.pos[2]) > 4 || Math.abs(pos[1]-p.pos[1]) > 2) {
      this.prior = {at, pos:[...pos], key, polls:0};
      return 0;
    }
    return ++p.polls;
  }
}

/** Compact summary payload for LLM text (full raw summary remains in data). */
export function compactSummaryForText(summary: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...summary };
  if (out.omittedMaterials === 0) delete out.omittedMaterials;
  if (Array.isArray(out.entities)) {
    out.entities = out.entities.map((row) => {
      if (!row || typeof row !== 'object') return row;
      const e = row as Record<string, unknown>;
      if (typeof e.distance === 'number' && Number.isFinite(e.distance)) {
        return { ...e, distance: Math.round(e.distance * 10) / 10 };
      }
      return e;
    });
  }
  return out;
}

/** Compact a fresh collision scan for language consumers. A free ray looking
 * over a wall or down a shaft is not an opening along the ground. Use the
 * actual world vector, not a pitch offset from an already tilted camera.
 * Preserve the protocol summary, comparison key and the original frame. */
export function presentedRaySummary(summary: Record<string,unknown>,data:Record<string,unknown>) {
  const rows=data.rays;
  if(!Array.isArray(rows)||!rows.length)return summary;
  const out={...summary};
  const level=new Set<string>();
  let up=0,down=0,furthest:{worldBearing:string;range:number}|undefined;
  for(const r of rows){
    if(!r||r.first!=='clear')continue;
    const dy=r.direction?.[1];
    if(!Number.isFinite(dy)||!Number.isFinite(r.range))return summary;
    // Half a block vertical error over the entire beam at most.
    if(Math.abs(dy)*r.range>.5||Math.abs(dy)>.08||!r.worldBearing){
      if(dy>0)up++;else down++;
    }else{
      level.add(r.worldBearing);
      if(!furthest||r.range>furthest.range)furthest={worldBearing:r.worldBearing,range:r.range};
    }
  }
  if(up||down){
    if(level.size)out.clearBearings=[...level];else delete out.clearBearings;
    if(furthest)out.furthestClear=furthest;else delete out.furthestClear;
    out.tiltedClear={...(up?{up}:{}),...(down?{down}:{})};
  }
  for(const k of ['blockHits','entityHits','unknownRays','clearRays']){
    if(out[k]===0)delete out[k];
  }
  for(const k of ['nearestHit','furthestHit']){
    const hit=out[k] as Record<string,unknown>|undefined;
    if(!hit||typeof hit.distance!=='number')continue;
    const hitRay=rows.find(r=>r?.first===hit.kind&&r.worldBearing===hit.worldBearing&&
      (hit.kind==='entity'?r.entity:r.terrain)?.distance===hit.distance);
    const dy=hitRay?.direction?.[1];
    const angle=Number.isFinite(dy)&&Math.abs(dy)>.08&&Math.abs(dy)<=1?
      Math.round(Math.asin(dy)*180/Math.PI):undefined;
    out[k]={...hit,...(angle?{elevationDeg:angle}:{})};
  }
  return out;
}

/** Compact footing object for LLM text (omits redundant `at` when directly below query_anchor). */
export function compactFootingForText(footing: unknown, anchor: unknown): unknown {
  if (!footing || typeof footing !== 'object' || Array.isArray(footing)) return footing;
  const f = footing as Record<string, unknown>;
  const at = f.at as { x?: unknown; y?: unknown; z?: unknown } | undefined;
  if (at && Array.isArray(anchor) && anchor.length === 3
    && at.x === anchor[0] && at.y === Number(anchor[1]) - 1 && at.z === anchor[2]) {
    const { at: _omitted, ...rest } = f;
    return rest;
  }
  return f;
}

function isUnitCollision(collision: unknown): boolean {
  if (!Array.isArray(collision) || collision.length !== 1) return false;
  const box = collision[0];
  return Array.isArray(box) && box.length === 6
    && box[0] === 0 && box[1] === 0 && box[2] === 0 && box[3] === 1 && box[4] === 1 && box[5] === 1;
}

/** Compact LLM-facing `detail:"full"` payload while leaving `result.data` & `meta.observation` untouched. */
export function compactFullObserveForText(
  fullData: Record<string, unknown>,
  compactReadout?: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...fullData };
  const hasNextSafeRead = Boolean(out.next_safe_read);
  for (const key of ['source', 'complete_scope', 'units']) {
    delete out[key];
  }
  if (hasNextSafeRead) {
    delete out.next;
    delete out.next_cursor;
  }
  if (compactReadout) out.readout = compactReadout;
  if (out.world && typeof out.world === 'object' && !Array.isArray(out.world)) {
    const w = out.world as Record<string, unknown>;
    out.world = { key: w.key, ...(w.dimension ? { dimension: w.dimension } : {}) };
  }
  if (out.summary && typeof out.summary === 'object' && !Array.isArray(out.summary)) {
    const { unknownMeaning: _u, note: _n, ...restSummary } = compactSummaryForText(out.summary as Record<string, unknown>);
    out.summary = restSummary;
  }
  if (out.kind === 'voxels' && out.coverage && typeof out.coverage === 'object' && !Array.isArray(out.coverage)) {
    // These bounds and anchors are also present in the machine envelope.
    // Keep numerators, unknown reasons and per-page meaning in the model text.
    const { coordinateFrame: _frame, origin: _origin, requestedBounds: _requested,
      returnedBounds: _returned, selection: _selection, ...coverage } = out.coverage as Record<string, unknown>;
    out.coverage = coverage;
  }
  if (Array.isArray(out.palette)) {
    out.palette = out.palette.map((entry) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;
      const p = entry as Record<string, unknown>;
      const compact: Record<string, unknown> = { name: p.name };
      if (p.air === true) compact.air = true;
      if (p.liquid === true) compact.liquid = true;
      if (p.properties && typeof p.properties === 'object' && Object.keys(p.properties).length > 0) {
        compact.properties = p.properties;
      }
      if (p.sign !== undefined) compact.sign = p.sign;
      if (p.collision !== undefined && !isUnitCollision(p.collision)) {
        compact.collision = p.collision;
      }
      return compact;
    });
  }
  return out;
}

/** Identity of a *summary*, not a replacement for the precise readout. An
 * idle standing/sneaking change can move the point up the same vertical face.
 * Compare every ray (incl. direction, distance, bounds, block and state), not
 * just the nearest one. An actor, unknown space or a page always breaks reuse.
 */
export function raySummaryKey(data: Record<string,unknown>): string | undefined {
  const { rays, frame, focus } = data as {
    rays?: Array<{ terrain?: Record<string,unknown>; first:string; entity?:unknown }>;
    frame?: { position: unknown; yawDeg:number; pitchDeg:number };
    focus?: { entities?:unknown[] };
  };
  if (data.kind !== 'rays' || data.status !== 'complete' || !frame || !focus || !rays?.length ||
      data.next_safe_read || data.next_cursor || !Array.isArray(focus.entities) || focus.entities.length ||
      !Array.isArray(data.unreadEntityIds) || data.unreadEntityIds.length || data.complete !== true) return;
  const outputs = [];
  for (const r of rays) {
    const { terrain, ...rest } = r;
    if (r.entity || !terrain || r.first !== terrain.kind || !Number.isFinite(terrain.distance)) return;
    if (r.first === 'clear') { outputs.push(r); continue; }
    if (r.first !== 'block' || !Array.isArray(terrain.cell) || !terrain.bounds || !terrain.material) return;
    const { point, ...surface } = terrain;
    // A change in eye Y is harmless here only if both lateral components,
    // the actual distance and the entire collision surface stayed the same.
    if (!Array.isArray(point) || point.length !== 3) return;
    // If the first collision is inside both limits, the unused distance
    // beyond that face carries no observation. A clear ray above keeps its
    // full range; an unknown, changed collision or any actor cannot match.
    const { range, ...aim }=rest as Record<string,unknown>;
    if (typeof range!=='number' || !Number.isFinite(range) ||
        (terrain.distance as number)<0 || (terrain.distance as number)>=range) return;
    outputs.push({ ...aim, terrain:surface, x:point[0], z:point[2] });
  }
  return createHash('sha256').update(JSON.stringify([frame.position, frame.yawDeg, frame.pitchDeg, focus, outputs])).digest('hex');
}

// A site check compares the requested geometry. A distant bystander can
// move a fraction of a block without changing it. Preserve every actor and
// ordering, exact close-range poses, cell changes and approach to the body.
// This key never substitutes for an observation or removes a measured actor.
function siteContextActors(actors: unknown) {
  if (!Array.isArray(actors)) return actors;
  return actors.map(actor => {
    if (!actor || !Number.isFinite(actor.distance) || actor.distance < 4 ||
        !Number.isSafeInteger(actor.id) || !Array.isArray(actor.position) ||
        actor.position.length !== 3 || !actor.position.every(Number.isFinite)) return actor;
    return { ...actor, distance:Math.floor(actor.distance), position:actor.position.map(Math.floor) };
  });
}

// Never omit new samples or a paging cursor. The short-lived keys below
// compare *observed cells*, not query spelling, yaw, order or wall-clock time.
export class StationarySurvey {
  private context = '';
  private sites = new Map<string, { result: string; at: number; actors:string }>();
  // The requested blocks and the entire scene are different evidence.
  // A moving character must never make an occluded piston "new" or hide a threat.
  private stableTargets = false;
  get sameSiteEvidence() { return this.stableTargets; }
  private lowPages: number[] = [];

  reset() {
    this.context = '';
    this.sites.clear();
    this.stableTargets = false;
    this.lowPages = [];
  }

  sample(data: Record<string, unknown>, anchor: readonly number[], health: number, now: number, scope = '') {
    const foot = data.focus as { cells?: unknown; footing?: unknown; entities?: unknown } | undefined;
    const actors = data.kind === 'sites' ? siteContextActors(foot?.entities) : foot?.entities;
    const context = JSON.stringify([scope, anchor, health, foot?.cells, foot?.footing, data.kind === 'sites' ? null : actors]);
    this.stableTargets = false;
    if (this.context !== context) { this.reset(); this.context = context; }
    const recent = (at: number) => now >= at && now - at < 10_000;
    if (data.kind === 'sites' && !data.next_safe_read && !data.next_cursor && Array.isArray(data.sites) && data.sites.length) {
      this.lowPages = [];
      const surroundings = JSON.stringify(actors ?? null);
      const batch = data.sites.map(s => ({ key: JSON.stringify(s.at), result: JSON.stringify(s), at: now, actors:surroundings }));
      // Look up every candidate before recording any from this request. A new
      // coordinate, obstruction, sign, shape or landing cancels repeat status.
      this.stableTargets = batch.every(s => {
        const last = this.sites.get(s.key);
        return last && recent(last.at) && last.result === s.result;
      });
      const same = this.stableTargets && batch.every(s => this.sites.get(s.key)?.actors === surroundings);
      for (const s of batch) {
        this.sites.delete(s.key);
        this.sites.set(s.key, s);
      }
      while (this.sites.size > 16) this.sites.delete(this.sites.keys().next().value!);
      return same ? 'same_site_samples' as const : undefined;
    }
    this.sites.clear();
    const coverage = data.coverage as { requestedBounds: number[]; returnedBounds: number[]; previouslyReturnedCount: number } | undefined;
    if (data.kind === 'voxels' && data.format === 'dense' && coverage?.previouslyReturnedCount === 0 &&
        data.next_safe_read && coverage.requestedBounds[4] >= anchor[1] && coverage.returnedBounds[4] < anchor[1]) {
      this.lowPages = this.lowPages.filter(recent).slice(-2);
      this.lowPages.push(now);
      // Different low slices are not the same observation. Warn about the
      // pattern, preserving the evidence and the ability to continue each scan.
      if (this.lowPages.length === 3) return 'restarted_below_feet' as const;
    } else this.lowPages = [];
    return undefined;
  }
}

/** A dense continuation is optional. Expose its cost before the cursor, even
 * when the text omits the detailed machine coverage or an all-unknown page.
 * The signed query's original absolute box survives movement between reads. */
export function denseScanPlan(data: Record<string, unknown>) {
  if (data.kind !== 'voxels' || data.format !== 'dense' || !data.next_safe_read) return;
  const c = data.coverage as { requestedCount: number; remainingCount: number; requestedBounds: number[];
    returnedBounds: number[]; observedCount: number } | undefined;
  if (!c || !(c.requestedCount > 3 * VOXEL_BUDGET && c.remainingCount > 0)) return;
  return {
    absoluteBounds: c.requestedBounds, pageBounds: c.returnedBounds,
    minimumMorePages: Math.ceil(c.remainingCount / VOXEL_BUDGET),
    hint: (c.observedCount === 0 ? '本页全未知，先换可见位置。' : '')
      + '核对用 sites（1–' + SPATIAL_QUERY_LIMITS.sites + ' 格）。续页限原范围。',
  };
}

export function densePageHint(data: Record<string, unknown>, cursor: boolean) {
  if (data.kind !== 'voxels' || data.format !== 'dense' || !data.next_safe_read) return '';
  const coverage = data.coverage as { origin?: number[]; returnedBounds?: number[]; requestedBounds?: number[] } | undefined;
  const box = coverage?.returnedBounds, y = coverage?.origin?.[1];
  if (!box || y === undefined) return '';
  const layer = box[1] === box[4] ? box[1] : box[1] + '…' + box[4];
  const first = '本页绝对 Y=' + layer + '，未列处未知。';
  if (cursor || !coverage?.requestedBounds || coverage.requestedBounds[4] < y || box[4] >= y + 1) return first;
  const missed = box[4] < y ? '脚部层 Y=' + y : '头部层 Y=' + (y + 1);
  if (coverage.requestedBounds[4] < y + 1 && box[4] >= y) return first;
  return first + '未到' + missed + '。扩框重扫底层；看身边用 summary。';
}
