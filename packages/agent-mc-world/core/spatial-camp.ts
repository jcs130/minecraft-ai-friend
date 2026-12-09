import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { AIR_NAMES, dimensionOf } from './cell-facts.ts';
import { observeSpatial } from './spatial-observation.ts';
import { isTemporaryScaffoldBlock, pendingTemporaryScaffolds } from './temporary-scaffold.ts';
import { SPATIAL_QUERY_LIMITS, voxelVolume, type VoxelBox, type VoxelPoint } from './voxel-query-contract.ts';

const CAMP_BOUNDS: VoxelBox = [-4, -4, -4, 4, 1, 4];
const CARDINAL = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const SURFACE_MATERIALS = new Set(['cobblestone', 'cobbled_deepslate', 'dirt', 'coarse_dirt', 'gravel', 'stone']);
const HAZARDS = new Set(['lava', 'fire', 'soul_fire', 'magma_block', 'cactus', 'sweet_berry_bush', 'powder_snow']);
const CONTAINERS = /(?:^|_)(?:chest|barrel|shulker_box|hopper|dispenser|dropper|furnace|smoker|brewing_stand)$/;
const STRUCTURE = /(?:^|_)(?:log|wood|stem|hyphae|roots|leaves|brick|bricks|stairs|slab|planks|door|trapdoor|window|glass|pane|wall|fence|fence_gate|sign|banner|bed|torch|lantern|campfire|crafting_table|farmland|wheat|carrots|beetroots|potatoes)$/;
const DETAIL_LIMIT = 10;

type Material = { name: string; stateId?: number; liquid?: boolean; properties?: Record<string, unknown> | null; collision?: number[][] | null };
type ReadCell = (at: VoxelPoint) => Material | null;
type BlockRole = 'container' | 'building_tree_or_crop' | 'mineral' | 'hazard_or_fluid' | 'unknown_role';
type Edge = { at: VoxelPoint; kind: 'drop' | 'hazard_or_fluid' | 'unknown'; minimumDrop: number | null; exactDrop: number | null;
  obstacle?: { at: VoxelPoint; block: string }; knownBottom?: VoxelPoint };
type VisibleBlock = { at: VoxelPoint; block: string; role: BlockRole; ownership?: 'self' | 'legacy' | 'blueprint' };
type OwnCellResolver = (at: VoxelPoint, blockName: string) => 'self' | 'legacy' | 'blueprint' | null;
type VerifiedScaffold = { at: VoxelPoint; block: string; evidence: 'native_temporary_placement'; directlyBelowFeet: boolean };

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function integerTuple(value: unknown, length: number): value is number[] {
  return Array.isArray(value) && value.length === length && value.every(Number.isSafeInteger);
}

function atHeight([x, y, z]: VoxelPoint, delta: number): VoxelPoint { return [x, y + delta, z]; }
function neighbors([x, y, z]: VoxelPoint): VoxelPoint[] { return CARDINAL.map(([dx, dz]) => [x + dx, y, z + dz]); }
function dryAir(block: Material | null): boolean { return !!block && AIR_NAMES.has(block.name) && block.collision?.length === 0; }
function wetOrHarmful(block: Material): boolean {
  return block.liquid === true || HAZARDS.has(block.name) || block.name === 'water'
    || block.properties?.waterlogged === true || block.properties?.waterlogged === 'true';
}
function fullFloor(block: Material | null): boolean {
  return !!block && !wetOrHarmful(block) && Array.isArray(block.collision) && block.collision.some(shape =>
    Array.isArray(shape) && shape.length === 6 && shape.every((value, axis) => value === (axis < 3 ? 0 : 1)));
}

function role(block: Material): BlockRole {
  if (CONTAINERS.test(block.name)) return 'container';
  if (STRUCTURE.test(block.name)) return 'building_tree_or_crop';
  if (/(?:^|_)ore$|^ancient_debris$/.test(block.name)) return 'mineral';
  if (wetOrHarmful(block)) return 'hazard_or_fluid';
  return 'unknown_role';
}

function edgeEvidence(read: ReadCell, at: VoxelPoint): Edge | null {
  const above = read(atHeight(at, 1));
  const feet = read(at);
  if (!feet || !above) return { at, kind: 'unknown', minimumDrop: null, exactDrop: null };
  for (const [block, location] of [[feet, at], [above, atHeight(at, 1)]] as const) {
    if (wetOrHarmful(block)) return { at, kind: 'hazard_or_fluid', minimumDrop: null, exactDrop: null,
      obstacle: { at: location, block: block.name } };
  }
  if (!dryAir(feet) || !dryAir(above)) return null;

  let observedAirBelow = 0;
  for (let depth = 1; depth <= 4; depth++) {
    const below = atHeight(at, -depth);
    const floor = read(below);
    if (floor && wetOrHarmful(floor)) return { at, kind: 'hazard_or_fluid', minimumDrop: observedAirBelow, exactDrop: null,
      obstacle: { at: below, block: floor.name } };
    if (dryAir(floor)) { observedAirBelow++; continue; }
    if (floor && fullFloor(floor)) return observedAirBelow >= 2
      ? { at, kind: 'drop', minimumDrop: observedAirBelow, exactDrop: observedAirBelow, knownBottom: below }
      : null;
    break;
  }
  return { at, kind: observedAirBelow >= 2 ? 'drop' : 'unknown', minimumDrop: observedAirBelow, exactDrop: null };
}

function campReport(
  data: unknown,
  liveBot?: Bot,
  cleanupAvailable = false,
  maxExamples = DETAIL_LIMIT,
  nearbyFirst = false,
  ownCell?: OwnCellResolver,
) {
  if (!record(data) || data.source !== 'client-visible-world' || data.kind !== 'voxels' || data.format !== 'dense'
      || typeof data.observedAt !== 'string' || !integerTuple(data.bounds, 6) || !record(data.frame)
      || !integerTuple(data.frame.feet, 3) || !Array.isArray(data.cells) || !Array.isArray(data.palette)) {
    throw new TypeError('营地复核需要同次的原生 client-visible-world 密集观测。');
  }
  const bounds = [...data.bounds] as VoxelBox;
  const [left, bottom, north, right, top, south] = bounds;
  const volume = voxelVolume(bounds);
  if (left > right || bottom > top || north > south || volume > SPATIAL_QUERY_LIMITS.cells || volume !== data.cells.length) {
    throw new RangeError('营地复核收到不完整的密集观测页或越界格数。');
  }
  const origin = [...data.frame.feet] as VoxelPoint;
  const { cells, palette } = data;
  const read: ReadCell = ([x, y, z]) => {
    if (x < left || x > right || y < bottom || y > top || z < north || z > south) return null;
    const block = palette[cells[((y - bottom) * (south - north + 1) + z - north) * (right - left + 1) + x - left]];
    return record(block) && typeof block.name === 'string' ? block as Material : null;
  };

  const verifiedScaffolds = new Map<string, VerifiedScaffold>();
  if (liveBot) for (const pending of pendingTemporaryScaffolds(liveBot)) {
    if (pending.invalid || pending.dimension !== dimensionOf(liveBot)) continue;
    const at: VoxelPoint = [pending.x, pending.y, pending.z];
    const observed = read(at);
    if (observed?.name !== pending.name) continue;
    const block = liveBot.blockAt(new Vec3(...at), false);
    if (!block || block.stateId !== observed.stateId || !isTemporaryScaffoldBlock(liveBot, block)) continue;
    verifiedScaffolds.set(at.join(','), { at, block: block.name, evidence: 'native_temporary_placement',
      directlyBelowFeet: at.join(',') === atHeight(origin, -1).join(',') });
  }

  const walkable = (point: VoxelPoint) => dryAir(read(point)) && dryAir(read(atHeight(point, 1))) && fullFloor(read(atHeight(point, -1)));
  const reachable: VoxelPoint[] = walkable(origin) ? [origin] : [];
  const visited = new Set(reachable.map(at => at.join(',')));
  const sides = new Map<string, VoxelPoint>();
  for (let i = 0; i < reachable.length; i++) for (const point of neighbors(reachable[i])) {
    const key = point.join(',');
    if (visited.has(key)) continue;
    if (walkable(point)) { visited.add(key); reachable.push(point); }
    else sides.set(key, point);
  }

  const edges: Edge[] = [];
  const reviewObstructions: Array<{ at: VoxelPoint; block: string; support: VoxelPoint; classification: 'unverified_origin' }> = [];
  const protectedBlocks = new Map<string, VisibleBlock>();
  for (const at of sides.values()) {
    const edge = edgeEvidence(read, at);
    if (edge) edges.push(edge);

    for (const location of [at, atHeight(at, 1)]) {
      const block = read(location);
      if (!block || dryAir(block) || verifiedScaffolds.has(location.join(','))) continue;
      const support = atHeight(location, -1);
      const supportedSingleBlock = location === at && SURFACE_MATERIALS.has(block.name) && fullFloor(block)
        && fullFloor(read(support)) && dryAir(read(atHeight(location, 1))) && neighbors(location).every(point => dryAir(read(point)));
      if (supportedSingleBlock) reviewObstructions.push({ at: location, block: block.name, support, classification: 'unverified_origin' });
      else {
        const ownership = ownCell?.(location, block.name) ?? undefined;
        protectedBlocks.set(location.join(','), { at: location, block: block.name, role: role(block), ...(ownership ? { ownership } : {}) });
      }
    }
  }
  // Preserve visible things that affect work even when the current surface was
  // too occluded to establish a route. This never looks beyond the same page.
  for (let y = bottom; y <= top; y++) for (let z = north; z <= south; z++) for (let x = left; x <= right; x++) {
    const location: VoxelPoint = [x, y, z];
    if (verifiedScaffolds.has(location.join(','))) continue;
    const block = read(location);
    if (!block) continue;
    const kind = role(block);
    if (kind === 'container' || kind === 'building_tree_or_crop') {
      const ownership = ownCell?.(location, block.name) ?? undefined;
      protectedBlocks.set(location.join(','), { at: location, block: block.name, role: kind, ...(ownership ? { ownership } : {}) });
    }
  }
  const relevantEdges = edges.filter(edge => edge.kind !== 'unknown');
  const unknowns = edges.filter(edge => edge.kind === 'unknown');
  const sourceRevision = record(data.readout) && typeof data.readout.revision === 'string' ? data.readout.revision : null;
  const distance = (at: VoxelPoint) => Math.hypot(at[0]-origin[0], at[1]-origin[1], at[2]-origin[2]);
  const detail = <T extends VoxelPoint | { at: VoxelPoint }>(rows: T[]) => ({
    total: rows.length,
    examples: (nearbyFirst ? [...rows].sort((a, b) =>
      distance(Array.isArray(a) ? a : a.at) - distance(Array.isArray(b) ? b : b.at)) : rows).slice(0, maxExamples),
  });
  const ownBlocksCount = [...protectedBlocks.values()].filter(b => b.ownership !== undefined).length;
  return {
    protocol: 'agent-mc-camp-layout/v1' as const,
    source: 'client-visible-world' as const,
    sourceRevision,
    observedAt: data.observedAt,
    world: data.world ?? null,
    dimension: typeof data.dimension === 'string' ? data.dimension : null,
    origin,
    scannedBounds: bounds,
    unknownCells: cells.filter(index => index === -1).length,
    remainingCells: record(data.coverage) && typeof data.coverage.remainingCount === 'number' ? data.coverage.remainingCount : null,
    levelRoute: { confirmedStart: reachable.length > 0, ...detail(reachable) },
    hazards: detail(relevantEdges),
    unknownEdges: detail(unknowns),
    verifiedTemporaryScaffolds: { checked: liveBot !== undefined, ...detail([...verifiedScaffolds.values()]) },
    reviewObstructions: detail(reviewObstructions),
    protectedBlocks: detail([...protectedBlocks.values()]),
    ...(ownBlocksCount > 0 ? { ownBlocksCount } : {}),
    interpretation: '这是当前脚下附近的局部报告。只看 scannedBounds 内的可见格，范围外和遮挡处未核实。要清场先用 sites 核对实际改动位置。'
      + '同一高度已观察到支撑和两格空气的相邻格可用来选路。'
      + (cleanupAvailable
        ? '已登记垫脚要经过原生 cleanup 检查承重、站位与权限。'
        : '此入口仅给出垫脚证据，不能确认可以拆除。')
      + '杂块候选另核实归属和用途。墙、树、容器、作物、矿物、不明材质和遮挡格不作为清理目标。坑深为实见下界。',
  };
}

/** Interpret one authority-filtered dense page; no live access to placement proofs. */
export function reviewCampLayout(data: unknown) { return campReport(data); }

/** A small, fresh, player-visible survey around the current standing position. */
export function observeCampLayout(
  bot: Bot,
  options: { cleanupAvailable?: boolean; maxExamples?: number; maxTextChars?: number; ownCell?: OwnCellResolver } = {},
) {
  const catalog = campReport(
    observeSpatial(bot, { mode: 'voxels', format: 'dense', bounds: CAMP_BOUNDS }), bot, options.cleanupAvailable ?? true,
    Math.min(DETAIL_LIMIT, Math.max(1, Math.floor(options.maxExamples ?? DETAIL_LIMIT))),
    options.maxTextChars !== undefined,
    options.ownCell,
  );
  if (options.maxTextChars === undefined) return catalog;
  const detail = <T extends { total: number; examples: unknown[] }>(group: T, take: number) =>
    ({ ...group, examples: group.examples.slice(0, take), omittedExamples: group.total - Math.min(take, group.examples.length) });
  for (let take = DETAIL_LIMIT; take >= 0; take--) {
    const result = { ...catalog, levelRoute: detail(catalog.levelRoute, take), hazards: detail(catalog.hazards, take),
      unknownEdges: detail(catalog.unknownEdges, take),
      verifiedTemporaryScaffolds: detail(catalog.verifiedTemporaryScaffolds, take),
      reviewObstructions: detail(catalog.reviewObstructions, take), protectedBlocks: detail(catalog.protectedBlocks, take) };
    if (JSON.stringify(result).length <= options.maxTextChars) return result;
  }
  throw new RangeError('营地概览超过字符预算，请使用 sites 单独核对附近格。');
}

export type CampLayoutReport = ReturnType<typeof reviewCampLayout>;
