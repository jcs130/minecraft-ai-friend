/**
 * Lightweight 3D Camp Scene Graph around the bot's working area.
 * Combines persistent blueprint bindings, WorksBook clusters, deduplicated ChestBook storage,
 * and strictly loaded nearby facilities, lighting, and open buildable pads.
 */
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { AIR_NAMES, dimensionOf } from './cell-facts.ts';
import { chestBlockName, deduplicateDoubleChests, type ChestBook, type ChestRecord } from './chests.ts';
import type { BlueprintBook } from './blueprint-book.ts';
import { planStructureReviewViewpoints, type StructureReviewViewpoint } from './blueprint-design.ts';
import { normalizeDimension } from './escape.ts';
import {
  type BBox3D,
  type OwnershipKind,
  type WorldScopeRef,
  bboxCenter,
  bboxContains,
  bboxExpand,
  bboxFromAnchorSize,
  bboxIntersects,
  stablePrefixedId,
} from './spatial-contracts.ts';
import type { WorksBook } from './works.ts';
import { readWorldIdentity } from './world-scope.ts';

export interface SceneGraphDeps {
  blueprints?: BlueprintBook | null;
  works?: WorksBook | null;
  chests?: ChestBook | null;
  realm?: string;
  worldKey?: string | null;
}

export interface SceneStructureNode {
  id: string;
  source: 'blueprint' | 'works';
  key: string;
  name: string | null;
  ownership: OwnershipKind;
  bbox: BBox3D;
  center: [number, number, number];
  distance: number;
  progress?: { cursor: number; total: number; pct: number };
  completed?: boolean;
  cellCount?: number;
  kinds?: string[];
  reviewViewpoints?: StructureReviewViewpoint[];
}

export interface SceneStorageNode {
  id: string;
  at: [number, number, number];
  block: string;
  distance: number;
  itemKinds: number;
  relation: 'inside' | 'adjacent_to' | 'standalone';
  structureKey: string | null;
  ownership: OwnershipKind;
}

export interface SceneFacilitySummary {
  total: number;
  examples: Array<{
    at: [number, number, number];
    block: string;
    distance: number;
    relation: 'inside' | 'adjacent_to' | 'standalone';
    structureKey: string | null;
  }>;
}

export interface SceneBuildablePad {
  id: string;
  anchor: [number, number, number];
  size: [number, number, number];
  bbox: BBox3D;
  surface: string;
  maxSlope: number;
  distance: number;
  nearStructure?: { key: string; direction: string; distance: number };
}

export interface SceneGraphRelation {
  from: string;
  to: string;
  kind: 'inside' | 'adjacent_to' | 'near';
  direction: string;
  distance: number;
}

const NATURAL_GROUND_BLOCKS = new Set([
  'grass_block', 'dirt', 'coarse_dirt', 'rooted_dirt', 'podzol', 'mycelium',
  'sand', 'red_sand', 'sandstone', 'red_sandstone', 'stone', 'gravel', 'clay',
  'mud', 'packed_mud', 'moss_block', 'snow_block', 'terracotta', 'calcite',
  'tuff', 'smooth_basalt', 'deepslate', 'andesite', 'diorite', 'granite',
]);

const REPLACEABLE_SURFACE_CLUTTER = new Set([
  'air', 'cave_air', 'void_air', 'short_grass', 'tall_grass', 'grass',
  'fern', 'large_fern', 'dead_bush', 'dandelion', 'poppy', 'blue_orchid',
  'allium', 'azure_bluet', 'red_tulip', 'orange_tulip', 'white_tulip',
  'pink_tulip', 'oxeye_daisy', 'cornflower', 'lily_of_the_valley', 'snow',
  'leaf_litter', 'pink_petals', 'wildflowers', 'moss_carpet', 'vine',
  'glow_lichen', 'hanging_roots', 'sweet_berry_bush', 'bush',
  'short_dry_grass', 'tall_dry_grass', 'firefly_bush', 'azalea',
  'flowering_azalea', 'brown_mushroom', 'red_mushroom', 'lily_pad',
]);

const PROTECTED_OR_STRUCTURE_RE = /(?:_log|_wood|_stem|_hyphae|_planks|_bricks|_stairs|_slab|_wall|_fence|_fence_gate|_door|_trapdoor|_bed|_sign|_banner|chest|barrel|shulker_box|furnace|smoker|blast_furnace|crafting_table|anvil|enchanting_table|smithing_table|stonecutter|loom|cartography_table|grindstone|brewing_stand|composter|farmland|wheat|carrots|beetroots|potatoes|glass|pane|wool|torch|lantern|campfire|water|lava)$/;

const WORKSTATION_BLOCKS = new Set([
  'crafting_table', 'furnace', 'smoker', 'blast_furnace', 'anvil',
  'chipped_anvil', 'damaged_anvil', 'enchanting_table', 'smithing_table',
  'stonecutter', 'loom', 'cartography_table', 'grindstone', 'brewing_stand',
  'composter',
]);

const LIGHT_BLOCKS = new Set([
  'torch', 'wall_torch', 'soul_torch', 'soul_wall_torch',
  'lantern', 'soul_lantern', 'campfire', 'soul_campfire',
  'glowstone', 'sea_lantern', 'shroomlight', 'jack_o_lantern',
  'redstone_lamp', 'end_rod', 'ochre_froglight', 'verdant_froglight', 'pearlescent_froglight',
]);

const VISIBLE_CONTAINER_RE = /(?:^|_)(?:chest|barrel|shulker_box)$/;

function blockProp(block: { getProperties?: () => Record<string, unknown> } | null | undefined, key: string): string | undefined {
  if (!block || typeof block.getProperties !== 'function') return undefined;
  const val = block.getProperties()?.[key];
  return val === undefined || val === null ? undefined : String(val);
}

function compassDirection(dx: number, dz: number): string {
  if (dx === 0 && dz === 0) return 'here';
  const ew = Math.abs(dx) >= Math.abs(dz) * 0.45 ? (dx > 0 ? 'east' : 'west') : '';
  const ns = Math.abs(dz) >= Math.abs(dx) * 0.45 ? (dz > 0 ? 'south' : 'north') : '';
  return [ns, ew].filter(Boolean).join('-') || 'near';
}

function classifyRelation(
  pos: [number, number, number],
  structures: readonly SceneStructureNode[],
): { relation: 'inside' | 'adjacent_to' | 'standalone'; structureKey: string | null; structureId: string | null } {
  for (const s of structures) {
    if (bboxContains(s.bbox, pos)) {
      return { relation: 'inside', structureKey: s.key, structureId: s.id };
    }
  }
  for (const s of structures) {
    if (bboxContains(bboxExpand(s.bbox, 3), pos)) {
      return { relation: 'adjacent_to', structureKey: s.key, structureId: s.id };
    }
  }
  return { relation: 'standalone', structureKey: null, structureId: null };
}

function dist3(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return Math.round(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) * 10) / 10;
}

function evaluatePadFootprint(
  bot: Bot,
  anchorX: number,
  originY: number,
  anchorZ: number,
  sizeX: number,
  sizeZ: number,
  occupiedBoxes: readonly BBox3D[],
  maxAllowedSlope = 1,
): { anchor: [number, number, number]; bbox: BBox3D; surface: string; maxSlope: number } | null {
  const tops: number[] = [];
  const surfaces = new Map<string, number>();

  for (let dz = 0; dz < sizeZ; dz++) {
    for (let dx = 0; dx < sizeX; dx++) {
      const wx = anchorX + dx;
      const wz = anchorZ + dz;
      let groundY: number | null = null;
      let groundName: string | null = null;

      for (let y = originY + 3; y >= originY - 4; y--) {
        const b = bot.blockAt(new Vec3(wx, y, wz), false);
        if (!b) return null;
        if (AIR_NAMES.has(b.name) || REPLACEABLE_SURFACE_CLUTTER.has(b.name)) continue;
        if (!NATURAL_GROUND_BLOCKS.has(b.name) || PROTECTED_OR_STRUCTURE_RE.test(b.name)) {
          return null;
        }
        groundY = y;
        groundName = b.name;
        break;
      }

      if (groundY === null || !groundName) return null;

      // Require 4 blocks of clean air/replaceable vegetation headroom above ground
      for (let clearY = groundY + 1; clearY <= groundY + 4; clearY++) {
        const above = bot.blockAt(new Vec3(wx, clearY, wz), false);
        if (!above) return null;
        if (!AIR_NAMES.has(above.name) && !REPLACEABLE_SURFACE_CLUTTER.has(above.name)) {
          return null;
        }
      }

      tops.push(groundY);
      surfaces.set(groundName, (surfaces.get(groundName) ?? 0) + 1);
    }
  }

  const minY = Math.min(...tops);
  const maxY = Math.max(...tops);
  const maxSlope = maxY - minY;
  if (maxSlope > maxAllowedSlope) return null;

  const anchor: [number, number, number] = [anchorX, minY + 1, anchorZ];
  const bbox = bboxFromAnchorSize(anchor, [sizeX, 6, sizeZ]);
  if (occupiedBoxes.some((box) => bboxIntersects(bboxExpand(box, 2), bbox))) {
    return null;
  }

  const dominantSurface = [...surfaces.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'grass_block';
  return { anchor, bbox, surface: dominantSurface, maxSlope };
}

/** Build a bounded 3D topological scene graph around the bot's current position. */
export function observeSceneGraph(
  bot: Bot,
  deps: SceneGraphDeps,
  options: { radius?: number; maxTextChars?: number } = {},
) {
  const pos = bot.entity?.position;
  if (!pos) throw new Error('body_unavailable');
  const radius = Math.max(8, Math.min(28, Math.floor(options.radius ?? 16)));
  const origin: [number, number, number] = [Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z)];
  const rawDim = dimensionOf(bot);
  const canonicalDim = normalizeDimension(rawDim);
  const scope: WorldScopeRef = {
    realm: deps.realm ?? '',
    worldKey: deps.worldKey ?? readWorldIdentity(bot).key,
    dimension: canonicalDim,
  };

  const structures: SceneStructureNode[] = [];
  const occupiedBoxes: BBox3D[] = [];

  for (const bound of deps.blueprints?.listBindings() ?? []) {
    const bbox = bboxFromAnchorSize(bound.anchor, bound.size);
    const center = bboxCenter(bbox);
    const distance = dist3(origin, center);
    if (distance > Math.max(radius, 48)) continue;
    const completed = bound.startedAt !== null && bound.total > 0 && bound.cursor >= bound.total;
    const pct = bound.total > 0 ? Math.round((bound.cursor / bound.total) * 100) : 0;
    const node: SceneStructureNode = {
      id: stablePrefixedId('struct', [canonicalDim, 'bp', bound.key]),
      source: 'blueprint',
      key: bound.key,
      name: bound.name,
      ownership: 'self',
      bbox,
      center,
      distance,
      progress: { cursor: bound.cursor, total: bound.total, pct },
      completed,
      ...(completed || pct >= 50 ? { reviewViewpoints: planStructureReviewViewpoints(bbox).slice(0, 3) } : {}),
    };
    structures.push(node);
    occupiedBoxes.push(bbox);
  }

  const workClusters = [
    ...(deps.works?.summarizeSites(rawDim, { x: origin[0], y: origin[1], z: origin[2] }, Math.max(radius, 36)) ?? []),
    ...(rawDim !== canonicalDim
      ? (deps.works?.summarizeSites(canonicalDim, { x: origin[0], y: origin[1], z: origin[2] }, Math.max(radius, 36)) ?? [])
      : []),
  ];
  const seenWorkKeys = new Set<string>();
  for (const w of workClusters) {
    if (seenWorkKeys.has(w.site)) continue;
    seenWorkKeys.add(w.site);
    if (structures.some((s) => bboxIntersects(s.bbox, w.bbox))) continue;
    const center = bboxCenter(w.bbox);
    structures.push({
      id: stablePrefixedId('struct', [canonicalDim, 'work', w.site]),
      source: 'works',
      key: w.site,
      name: null,
      ownership: 'self',
      bbox: w.bbox,
      center,
      distance: dist3(origin, center),
      cellCount: w.cellCount,
      kinds: w.kinds,
    });
    occupiedBoxes.push(w.bbox);
  }
  structures.sort((a, b) => a.distance - b.distance);

  // Storage (ChestBook deduplicated double chests)
  const rawChests: ChestRecord[] = [
    ...(deps.chests?.chestsIn(rawDim) ?? []),
    ...(rawDim !== canonicalDim ? (deps.chests?.chestsIn(canonicalDim) ?? []) : []),
  ];
  const uniqueChests = deduplicateDoubleChests(rawChests)
    .map((c) => {
      const at: [number, number, number] = [c.x, c.y, c.z];
      const distance = dist3(origin, at);
      const rel = classifyRelation(at, structures);
      return {
        id: stablePrefixedId('site', [canonicalDim, 'chest', `${c.x},${c.y},${c.z}`]),
        at,
        block: chestBlockName(c),
        distance,
        itemKinds: c.items.length,
        relation: rel.relation,
        structureKey: rel.structureKey,
        structureId: rel.structureId,
        ownership: (c.owner ?? 'unknown') as OwnershipKind,
      };
    })
    .filter((c) => c.distance <= Math.max(radius, 32))
    .sort((a, b) => a.distance - b.distance);

  // Visible scan within [-radius..radius] x [-4..+6]
  const beds: SceneFacilitySummary['examples'] = [];
  const workstations: SceneFacilitySummary['examples'] = [];
  const doors: SceneFacilitySummary['examples'] = [];
  const signs: SceneFacilitySummary['examples'] = [];
  const lights: SceneFacilitySummary['examples'] = [];
  const visibleContainers: SceneFacilitySummary['examples'] = [];
  let loadedBlocks = 0;
  let unloadedColumns = 0;

  for (let dz = -radius; dz <= radius; dz++) {
    for (let dx = -radius; dx <= radius; dx++) {
      const wx = origin[0] + dx;
      const wz = origin[2] + dz;
      const probeFoot = bot.blockAt(new Vec3(wx, origin[1], wz), false);
      if (!probeFoot) {
        unloadedColumns++;
        continue;
      }
      for (let dy = -4; dy <= 6; dy++) {
        const wy = origin[1] + dy;
        const b = bot.blockAt(new Vec3(wx, wy, wz), false);
        if (!b) continue;
        loadedBlocks++;
        if (AIR_NAMES.has(b.name)) continue;

        const at: [number, number, number] = [wx, wy, wz];
        const d = dist3(origin, at);
        const rel = classifyRelation(at, structures);
        const item = { at, block: b.name, distance: d, relation: rel.relation, structureKey: rel.structureKey };

        if (b.name.endsWith('_bed')) {
          if (blockProp(b, 'part') !== 'head') beds.push(item);
        } else if (WORKSTATION_BLOCKS.has(b.name)) {
          workstations.push(item);
        } else if ((b.name.endsWith('_door') && blockProp(b, 'half') !== 'upper') || b.name.endsWith('_fence_gate')) {
          doors.push(item);
        } else if (b.name.endsWith('_sign')) {
          signs.push(item);
        } else if (LIGHT_BLOCKS.has(b.name)) {
          lights.push(item);
        } else if (VISIBLE_CONTAINER_RE.test(b.name)) {
          visibleContainers.push(item);
          occupiedBoxes.push({ min: at, max: at });
        }
      }
    }
  }

  for (const list of [beds, workstations, doors, signs, lights, visibleContainers]) {
    list.sort((a, b) => a.distance - b.distance);
  }
  const lightsWithin12 = lights.filter((l) => l.distance <= 12).length;
  const lightingLevel = lightsWithin12 >= 4 ? 'lit' : lightsWithin12 >= 1 ? 'dim' : 'dark';

  // Candidate open flat buildable pads (check 7x7 first, fallback 5x5; widen scan & allow maxSlope <= 2 if 0 strict pads found)
  const rawPads: SceneBuildablePad[] = [];
  const collectPads = (scanRadius: number, maxAllowedSlope: number, allow5x5: boolean): void => {
    for (let dz = -scanRadius + 2; dz <= scanRadius - 6; dz += 3) {
      for (let dx = -scanRadius + 2; dx <= scanRadius - 6; dx += 3) {
        const ax = origin[0] + dx;
        const az = origin[2] + dz;
        const candidate7 = dz <= scanRadius - 8 && dx <= scanRadius - 8
          ? evaluatePadFootprint(bot, ax, origin[1], az, 7, 7, occupiedBoxes, maxAllowedSlope)
          : null;
        const candidate = candidate7 ?? (allow5x5
          ? evaluatePadFootprint(bot, ax, origin[1], az, 5, 5, occupiedBoxes, maxAllowedSlope)
          : null);
        if (!candidate) continue;
        const size: [number, number, number] = candidate7 ? [7, 6, 7] : [5, 6, 5];
        const padCenter = bboxCenter(candidate.bbox);
        const nearestStruct = structures[0];
        const nearStructure = nearestStruct ? {
          key: nearestStruct.key,
          direction: compassDirection(padCenter[0] - nearestStruct.center[0], padCenter[2] - nearestStruct.center[2]),
          distance: dist3(padCenter, nearestStruct.center),
        } : undefined;
        rawPads.push({
          id: stablePrefixedId('site', [canonicalDim, 'pad', `${candidate.anchor.join(',')}`]),
          anchor: candidate.anchor,
          size,
          bbox: candidate.bbox,
          surface: candidate.surface,
          maxSlope: candidate.maxSlope,
          distance: dist3(origin, candidate.anchor),
          ...(nearStructure ? { nearStructure } : {}),
        });
      }
    }
  };
  collectPads(radius, 1, true);
  if (rawPads.length === 0) {
    collectPads(Math.min(28, radius + 8), 2, true);
  }

  rawPads.sort((a, b) => a.maxSlope - b.maxSlope || b.size[0] - a.size[0] || a.distance - b.distance);
  const buildablePads: SceneBuildablePad[] = [];
  const padCap = rawPads.some((p) => p.maxSlope > 1) ? 5 : 3;
  for (const pad of rawPads) {
    if (buildablePads.some((kept) => bboxIntersects(bboxExpand(kept.bbox, 1), pad.bbox))) continue;
    buildablePads.push(pad);
    if (buildablePads.length >= padCap) break;
  }

  // Relations between storage/pads and structures
  const relations: SceneGraphRelation[] = [];
  for (const c of uniqueChests) {
    if (c.structureId) {
      const s = structures.find((st) => st.id === c.structureId);
      if (s) {
        relations.push({
          from: c.id,
          to: s.id,
          kind: c.relation === 'inside' ? 'inside' : 'adjacent_to',
          direction: compassDirection(c.at[0] - s.center[0], c.at[2] - s.center[2]),
          distance: dist3(c.at, s.center),
        });
      }
    }
  }
  for (const pad of buildablePads) {
    if (pad.nearStructure) {
      const s = structures.find((st) => st.key === pad.nearStructure?.key);
      if (s) {
        relations.push({
          from: pad.id,
          to: s.id,
          kind: 'near',
          direction: pad.nearStructure.direction,
          distance: pad.nearStructure.distance,
        });
      }
    }
  }

  const summarize = (rows: SceneFacilitySummary['examples'], cap = 4): SceneFacilitySummary => ({
    total: rows.length,
    examples: rows.slice(0, cap),
  });

  const buildPayload = (limits: { structCap: number; storageCap: number; facCap: number; padCap: number; relCap: number }) => ({
    protocol: 'agent-mc-scene-graph/v1' as const,
    observedAt: new Date().toISOString(),
    world: scope,
    origin,
    radius,
    coverage: { loadedBlocks, unloadedColumns },
    lighting: { countWithin12: lightsWithin12, level: lightingLevel, examples: lights.slice(0, limits.facCap) },
    structures: structures.slice(0, limits.structCap),
    storage: {
      total: uniqueChests.length,
      examples: uniqueChests.slice(0, limits.storageCap).map(({ structureId: _sid, ...rest }) => rest),
    },
    facilities: {
      beds: summarize(beds, limits.facCap),
      workstations: summarize(workstations, limits.facCap),
      doors: summarize(doors, limits.facCap),
      signs: summarize(signs, limits.facCap),
      visibleContainers: summarize(visibleContainers, limits.facCap),
    },
    buildablePads: buildablePads.slice(0, limits.padCap),
    relations: relations.slice(0, limits.relCap),
    note: '仅基于当前已加载方块、成果登记、去重容器账与已绑定蓝图生成的局部三维拓扑；未加载格与他人物权需先现场核验，buildablePads 为平整天然地表候选，不覆盖他人结构或水域。',
  });

  const maxChars = options.maxTextChars;
  let result = buildPayload({ structCap: 6, storageCap: 6, facCap: 4, padCap: 3, relCap: 8 });
  if (maxChars !== undefined) {
    const tiers = [
      { structCap: 5, storageCap: 4, facCap: 3, padCap: 3, relCap: 6 },
      { structCap: 4, storageCap: 3, facCap: 2, padCap: 2, relCap: 4 },
      { structCap: 3, storageCap: 2, facCap: 1, padCap: 2, relCap: 2 },
      { structCap: 2, storageCap: 1, facCap: 1, padCap: 1, relCap: 0 },
    ];
    for (const tier of tiers) {
      if (JSON.stringify(result).length <= maxChars) break;
      result = buildPayload(tier);
    }
    if (JSON.stringify(result).length > maxChars) {
      result = {
        ...result,
        structures: result.structures.slice(0, 1).map(({ reviewViewpoints: _rv, ...s }) => s),
        storage: { ...result.storage, examples: result.storage.examples.slice(0, 1) },
        buildablePads: result.buildablePads.slice(0, 1),
        relations: [],
      };
    }
  }
  return result;
}
