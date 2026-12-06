/**
 * Pure helpers for honest mc_observe reuse and LLM-facing summary text compaction.
 *
 * Reuse is only granted AFTER a fresh in-memory spatial sample confirms that
 * footing, notable nearby entities, non-ambient materials, and corridor exits did
 * not introduce new facts. Full reads (`detail:"full"`) and cursor continuations
 * always bypass reuse.
 */

export interface ObserveHistoryEntry {
  mode: string;
  format?: string;
  anchor: [number, number, number];
  worldBounds?: [number, number, number, number, number, number];
  observedAt: string;
  observedAtMs: number;
  revision: string;
  footingExact: string;
  footingClass: string;
  entitiesKey: string;
  materials: ReadonlyMap<string, number>;
  openExitsKey: string;
  raysKey?: string;
  sitesKey?: string;
}

export interface ObserveReuseMatch {
  entry: ObserveHistoryEntry;
  ageMs: number;
  movedBlocks: number;
}

const AMBIENT_TERRAIN_MATERIAL_RE = /^(?:grass_block|short_grass|tall_grass|dirt|coarse_dirt|rooted_dirt|podzol|mud|sand|red_sand|gravel|clay|snow|snow_block|powder_snow|ice|packed_ice|blue_ice|stone|deepslate|granite|diorite|andesite|tuff|calcite|.*terracotta|.*leaves|fern|large_fern|dead_bush|dandelion|poppy|seagrass|tall_seagrass|kelp|moss_block|moss_carpet|mycelium|sandstone|red_sandstone)$/;

const SUMMARY_DEFAULT_BOUNDS: readonly [number, number, number, number, number, number] = [-3, -1, -3, 3, 2, 3];

export function footingExactSignature(footing: unknown): string {
  if (!footing || typeof footing !== 'object') return 'none';
  const f = footing as { kind?: unknown; block?: unknown; grounded?: unknown };
  return JSON.stringify([f.kind ?? null, f.block ?? null, f.grounded ?? null]);
}

/**
 * Coarse safety class used while a movement task is actively running so normal
 * mid-jump `support <-> air` flicker does not look like a terrain/hazard change,
 * whereas entering or leaving water/lava/hazards ALWAYS breaks reuse.
 */
export function footingSafetyClass(footing: unknown): string {
  if (!footing || typeof footing !== 'object') return 'none';
  const f = footing as { kind?: unknown; block?: unknown };
  if (f.kind === 'fluid' || f.kind === 'hazard') return `${String(f.kind)}:${String(f.block ?? '')}`;
  if (f.kind === 'support' || f.kind === 'air' || f.kind === 'unknown') return 'terrestrial';
  return `${String(f.kind ?? 'other')}:${String(f.block ?? '')}`;
}

export function entitiesSignature(summary: Record<string, unknown>, runningTask: boolean): string {
  const entities = summary.entities;
  if (!Array.isArray(entities) || entities.length === 0) return '[]';
  const rows = entities
    .filter((e): e is { name?: unknown; distance?: unknown } => Boolean(e && typeof e === 'object'))
    .map((e) => {
      const name = String(e.name ?? '');
      const d = typeof e.distance === 'number' && Number.isFinite(e.distance) ? e.distance : 999;
      const band = runningTask
        ? (d <= 6 ? 'c' : 'n')
        : (d <= 4 ? 'c' : d <= 10 ? 'n' : 'm');
      return `${name}:${band}`;
    })
    .sort();
  return JSON.stringify(rows);
}

export function materialsMapFromSummary(summary: Record<string, unknown>): Map<string, number> {
  const out = new Map<string, number>();
  const mats = summary.materials;
  if (!Array.isArray(mats)) return out;
  for (const row of mats) {
    if (!row || typeof row !== 'object') continue;
    const m = row as { name?: unknown; cells?: unknown };
    if (typeof m.name === 'string' && typeof m.cells === 'number' && Number.isFinite(m.cells)) {
      out.set(m.name, m.cells);
    }
  }
  return out;
}

export function openExitsSignature(summary: Record<string, unknown>): string {
  const exits = summary.openExits;
  if (!Array.isArray(exits) || exits.length === 0) return '';
  return [...exits].map(String).sort().join(',');
}

export function raysSignature(summary: Record<string, unknown>): string {
  const bearings = Array.isArray(summary.clearBearings) ? [...summary.clearBearings].map(String).sort() : [];
  const hitCount = typeof summary.blockHits === 'number' ? summary.blockHits : 0;
  const entityHits = typeof summary.entityHits === 'number' ? summary.entityHits : 0;
  const unknownRays = typeof summary.unknownRays === 'number' ? summary.unknownRays : 0;
  return JSON.stringify([bearings, hitCount > 0, entityHits, unknownRays > 0]);
}

export function worldBoundsForObserve(
  anchor: [number, number, number],
  mode: string,
  query: Record<string, unknown>,
): [number, number, number, number, number, number] | undefined {
  const b = mode === 'voxels' && Array.isArray(query.bounds) && query.bounds.length === 6
    ? query.bounds
    : mode === 'summary'
      ? SUMMARY_DEFAULT_BOUNDS
      : null;
  if (!b || !b.every((v) => typeof v === 'number' && Number.isFinite(v))) return undefined;
  return [
    anchor[0] + Number(b[0]),
    anchor[1] + Number(b[1]),
    anchor[2] + Number(b[2]),
    anchor[0] + Number(b[3]),
    anchor[1] + Number(b[4]),
    anchor[2] + Number(b[5]),
  ];
}

function boxContainsWithMargin(
  outer: [number, number, number, number, number, number],
  inner: [number, number, number, number, number, number],
  hMargin: number,
  vMargin: number,
): boolean {
  return inner[0] >= outer[0] - hMargin && inner[3] <= outer[3] + hMargin
    && inner[2] >= outer[2] - hMargin && inner[5] <= outer[5] + hMargin
    && inner[1] >= outer[1] - vMargin && inner[4] <= outer[4] + vMargin;
}

function overlapRatioOfInner(
  a: [number, number, number, number, number, number],
  inner: [number, number, number, number, number, number],
): number {
  const ix = Math.max(0, Math.min(a[3], inner[3]) - Math.max(a[0], inner[0]) + 1);
  const iy = Math.max(0, Math.min(a[4], inner[4]) - Math.max(a[1], inner[1]) + 1);
  const iz = Math.max(0, Math.min(a[5], inner[5]) - Math.max(a[2], inner[2]) + 1);
  const innerVol = Math.max(1, (inner[3] - inner[0] + 1) * (inner[4] - inner[1] + 1) * (inner[5] - inner[2] + 1));
  return (ix * iy * iz) / innerVol;
}

export function buildObserveHistoryEntry(input: {
  mode: string;
  query: Record<string, unknown>;
  anchor: [number, number, number];
  observedAt: string;
  observedAtMs: number;
  revision: string;
  footing: unknown;
  summary: Record<string, unknown>;
  runningTask: boolean;
}): ObserveHistoryEntry {
  return {
    mode: input.mode,
    format: typeof input.query.format === 'string' ? input.query.format : undefined,
    anchor: input.anchor,
    worldBounds: worldBoundsForObserve(input.anchor, input.mode, input.query),
    observedAt: input.observedAt,
    observedAtMs: input.observedAtMs,
    revision: input.revision,
    footingExact: footingExactSignature(input.footing),
    footingClass: footingSafetyClass(input.footing),
    entitiesKey: entitiesSignature(input.summary, input.runningTask),
    materials: materialsMapFromSummary(input.summary),
    openExitsKey: openExitsSignature(input.summary),
    ...(input.mode === 'rays' ? { raysKey: raysSignature(input.summary) } : {}),
    ...(input.mode === 'sites' ? { sitesKey: JSON.stringify(input.query.sites ?? []) } : {}),
  };
}

function modesCompatible(a: string, b: string): boolean {
  if (a === b) return true;
  return (a === 'voxels' || a === 'summary') && (b === 'voxels' || b === 'summary');
}

export function findReusableObservation(
  history: readonly ObserveHistoryEntry[],
  current: ObserveHistoryEntry,
  options: { nowMs: number; runningTask: boolean },
): ObserveReuseMatch | null {
  for (let i = history.length - 1; i >= 0; i--) {
    const prev = history[i]!;
    if (!modesCompatible(prev.mode, current.mode)) continue;
    // Never satisfy a dense geometry request with an earlier visible-only scan.
    if (current.format === 'dense' && prev.format !== 'dense') continue;
    const ageMs = options.nowMs - prev.observedAtMs;
    if (ageMs < 0) continue;
    const hDist = Math.hypot(current.anchor[0] - prev.anchor[0], current.anchor[2] - prev.anchor[2]);
    const vDist = Math.abs(current.anchor[1] - prev.anchor[1]);
    const activeWindow = options.runningTask && ageMs <= 5_000 && hDist <= 14 && vDist <= 5;
    const calmWindow = ageMs <= 12_000 && hDist <= 4 && vDist <= 2;
    if (!activeWindow && !calmWindow) continue;

    if (activeWindow) {
      if (prev.footingClass !== current.footingClass) continue;
    } else if (prev.footingExact !== current.footingExact) {
      continue;
    }
    if (prev.entitiesKey !== current.entitiesKey) continue;

    if (current.mode === 'sites') {
      if (prev.sitesKey !== current.sitesKey) continue;
    } else if (current.mode === 'rays') {
      if (prev.raysKey !== current.raysKey) continue;
    } else {
      // Voxels / summary: never mask collapsed corridor exits or new structural/hazard/fluid blocks.
      if (prev.openExitsKey !== '' && current.openExitsKey === '') continue;
      let materialChanged = false;
      for (const [name, cells] of current.materials) {
        if (!prev.materials.has(name)) {
          if (!AMBIENT_TERRAIN_MATERIAL_RE.test(name)) { materialChanged = true; break; }
          if (!activeWindow && (cells >= 8 || hDist <= 1)) { materialChanged = true; break; }
        }
      }
      if (materialChanged) continue;
      for (const [name] of prev.materials) {
        if (!current.materials.has(name)) {
          if (!AMBIENT_TERRAIN_MATERIAL_RE.test(name)) { materialChanged = true; break; }
          if (!activeWindow && hDist <= 1) { materialChanged = true; break; }
        }
      }
      if (materialChanged) continue;
      if (prev.worldBounds && current.worldBounds && !activeWindow) {
        const covered = boxContainsWithMargin(prev.worldBounds, current.worldBounds, 2, 1)
          || overlapRatioOfInner(prev.worldBounds, current.worldBounds) >= 0.5;
        if (!covered) continue;
      }
    }

    const movedBlocks = Math.round(Math.hypot(
      current.anchor[0] - prev.anchor[0],
      current.anchor[1] - prev.anchor[1],
      current.anchor[2] - prev.anchor[2],
    ) * 10) / 10;
    return { entry: prev, ageMs, movedBlocks };
  }
  return null;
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
