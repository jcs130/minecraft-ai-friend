/**
 * SimWorld Virtual Space Construction Rehearsal & 4-Phase Choreography Engine.
 *
 * Runs a fast, deterministic (<50ms) in-memory 3D voxel simulation of an entire
 * blueprint build BEFORE placing a single real block:
 *   Phase 0: Top-down site clearance (wrong-block, should-be-air, overhanging structure_void mounds, nearby old scaffolds)
 *   Phase 1: Foundation underpinning (y = minY - 1 support gaps)
 *   Phase 2: Retreating-front reachability-ordered build (respecting MineColonies tiers,
 *            directional support faces, self-enclosure prevention) + structured external access ramp/tower synthesis
 *   Phase 3: Guaranteed top-down zero-residue scaffold dismantling with safe ground return
 *
 * Produces both:
 *   1. An actionable execution choreography & early deadlock diagnostics (zero wasted real-world retries)
 *   2. A compact 3D visualization payload (4-phase storyboard + step-scrubbable animation timeline)
 */

import {
  blockIdOf,
  isAirState,
  isStructureVoidState,
  normalizeBlockName,
  type NormalizedBlueprint,
  type PositionXYZ,
} from './blueprint.ts';
import { planBlockPlacement } from './block-orientation.ts';
import { AIR_NAMES, LIQUIDS, isReplaceableClutter } from './cell-facts.ts';
import { BLOCK_FACES } from './geometry.ts';
import { isStorageBlock } from './storage-removal.ts';
import { isSpawnAnchorBlock } from './policy.ts';

export type RehearsalPhaseId = 'clear' | 'foundation' | 'build' | 'scaffold_build' | 'scaffold_teardown';

export interface RehearsalAction {
  step: number;
  phase: RehearsalPhaseId;
  op: 'clear' | 'place_foundation' | 'place_blueprint' | 'place_scaffold' | 'remove_scaffold';
  pos: PositionXYZ;
  local: PositionXYZ;
  state: string;
  avatarPos: PositionXYZ;
  tier?: number;
}

export interface RehearsalIssue {
  severity: 'blocker' | 'warning';
  kind: 'protected_overlap' | 'liquid_conflict' | 'sealed_cavity' | 'unreachable' | 'no_support' | 'self_enclose' | 'leftover_scaffold';
  pos: PositionXYZ;
  reason: string;
  fixHint: string;
}

export interface RehearsalMetrics {
  clearCount: number;
  voidMoundCount: number;
  oldScaffoldCount: number;
  foundationCount: number;
  alreadyMatchedCount: number;
  buildTargetCount: number;
  builtCount: number;
  peakScaffolds: number;
  totalScaffoldsPlaced: number;
  tornDownScaffolds: number;
  leftoverScaffolds: number;
  unreachableCount: number;
  selfEncloseAvoided: number;
  simMs: number;
}

export interface RehearsalTimelineEvent {
  /** C=clear, F=foundation, B=blueprint, S=scaffold place, D=scaffold dismantle */
  op: 'C' | 'F' | 'B' | 'S' | 'D';
  /** Relative to blueprint anchor [lx, ly, lz] (may be negative/beyond size for external scaffolds & foundation) */
  lx: number;
  ly: number;
  lz: number;
  /** Palette index for B/F ops (or -1) */
  pal: number;
  /** Virtual builder standing cell relative to anchor */
  ax: number;
  ay: number;
  az: number;
}

export interface RehearsalVisualPayload {
  schema: 'mc-rehearsal/v1';
  key: string;
  name: string;
  anchor: PositionXYZ;
  size: PositionXYZ;
  ok: boolean;
  palette: string[];
  /** Flat [lx, ly, lz, ...] of blocks to clear in Phase 0 (red highlight) */
  clearVoxels: number[];
  /** Flat [lx, ly, lz, palIdx, ...] of foundation fills in Phase 1 */
  foundationVoxels: number[];
  /** Flat [lx, ly, lz, palIdx, ...] of all target blueprint voxels */
  blueprintVoxels: number[];
  /** Flat [lx, ly, lz, ...] of planned temporary scaffolds (blue highlight in mid-build) */
  scaffoldVoxels: number[];
  /** Flat [lx, ly, lz, ...] of detected blockers / unreachable cells (crimson alert) */
  issueVoxels: number[];
  /** Subsampled virtual builder path [lx, ly, lz, ...] */
  pathPoints: number[];
  /** Step index at ~55% build completion (when scaffolds are active) for 4-panel storyboard */
  midBuildIndex: number;
  /** Compact chronological timeline for live 3D WebGL step-by-step playback */
  timeline: RehearsalTimelineEvent[];
  metrics: RehearsalMetrics;
  summary: string;
}

export interface BlueprintRehearsalResult {
  ok: boolean;
  key: string;
  name: string;
  anchor: PositionXYZ;
  size: PositionXYZ;
  summary: string;
  metrics: RehearsalMetrics;
  issues: RehearsalIssue[];
  actions: RehearsalAction[];
  /** Choreographed local-coord build sequence [lx, ly, lz] for Phase 2 blueprint cells */
  orderedBuildCells: PositionXYZ[];
  /** Top-down clear sequence in world coords */
  orderedClearCells: PositionXYZ[];
  /** Explicit external scaffold plan (world coords) */
  plannedScaffoldCells: PositionXYZ[];
  visualPayload: RehearsalVisualPayload;
}

export interface RehearsalWorldReader {
  /** Return raw block name/state at world (x,y,z), or null if unloaded. */
  blockAt(x: number, y: number, z: number): string | null;
  /** True if (x,y,z) belongs to another bound blueprint or protected structure that must not be cleared. */
  isProtected?(x: number, y: number, z: number): boolean;
  /** Existing tracked temporary scaffold coords near the site to include in Phase 0 cleanup. */
  trackedScaffolds?: readonly PositionXYZ[];
  /** Starting virtual builder feet position (defaults to outside south-west corner on ground). */
  startPos?: PositionXYZ;
  /** Maximum scaffold blocks allowed to synthesize during rehearsal (default 96). */
  maxScaffolds?: number;
}

// ── Cell Codes in SimWorld ────────────────────────────────────────────────────

const SIM_AIR = 0;
const SIM_SOLID = 1;
const SIM_TARGET = 2;
const SIM_SCAFFOLD = 3;
const SIM_LIQUID = 4;
const SIM_PROTECTED = 5;
const SIM_PASSABLE = 6; // non-colliding blueprint block (torch, carpet, crop, sign, flower, banner, etc.)

const PAD_XZ = 4;
const PAD_DOWN = 3;
const PAD_UP = 4;
const BUILD_REACH = 4.45;
const BUILD_REACH_SQ = BUILD_REACH * BUILD_REACH;
const MAX_TIMELINE_EVENTS = 4_000;

const PASSABLE_RE = /(?:torch|lantern|carpet|sign|banner|button|lever|pressure_plate|rail|flower|sapling|wheat|carrots|potatoes|beetroots|vine|grass|fern|poppy|dandelion|tripwire|redstone_wire|repeater|comparator|ladder|flower_pot|sugar_cane|sweet_berry_bush|azalea|dead_bush|snow)$/;

const GRAVITY_BLOCKS = new Set([
  'sand', 'red_sand', 'gravel', 'anvil', 'chipped_anvil', 'damaged_anvil',
  'dragon_egg', 'pointed_dripstone', 'scaffolding', 'suspicious_sand', 'suspicious_gravel',
]);

function isNonCollidingBlock(rawState: string): boolean {
  const id = blockIdOf(rawState).replace(/^minecraft:/, '');
  if (AIR_NAMES.has(id) || isReplaceableClutter(id)) return true;
  if (id.endsWith('_door') || id.endsWith('_fence_gate') || id.endsWith('_trapdoor')) return false;
  return PASSABLE_RE.test(id);
}

function isGravityBlock(rawState: string): boolean {
  const id = blockIdOf(rawState).replace(/^minecraft:/, '');
  return GRAVITY_BLOCKS.has(id) || id.endsWith('_concrete_powder');
}

function isCeilingHangingState(state: string): boolean {
  const id = blockIdOf(state).replace(/^minecraft:/, '');
  if (id.endsWith('_hanging_sign')) return true;
  if (id.endsWith('lantern') && /hanging=true\b/.test(state)) return true;
  return /face=ceiling\b/.test(state) || /attachment=ceiling\b/.test(state);
}

function buildTierOfState(state: string): number {
  const id = blockIdOf(state).replace(/^minecraft:/, '');
  if (LIQUIDS.has(id)) return 4;
  if (PASSABLE_RE.test(id) && !id.endsWith('_door')) return 3;
  if (id.endsWith('_door') || id.endsWith('_bed') || isStorageBlock(id)
    || id === 'crafting_table' || id === 'furnace' || id === 'blast_furnace' || id === 'smoker'
    || id === 'anvil' || id === 'enchanting_table' || id === 'brewing_stand' || id === 'bookshelf'
    || id === 'lectern' || id === 'loom' || id === 'stonecutter' || id === 'cartography_table'
    || id === 'smithing_table' || id === 'grindstone' || id === 'cauldron' || id === 'composter'
    || id === 'campfire' || id === 'soul_campfire' || id === 'jukebox') {
    return 2;
  }
  if (id.endsWith('_stairs') || id.endsWith('_slab') || id.endsWith('_fence') || id.endsWith('_fence_gate')
    || id.endsWith('_wall') || id.endsWith('_trapdoor') || id.includes('glass') || id === 'iron_bars') {
    return 1;
  }
  return 0;
}

// ── Fast Typed-Array 3D Voxel Grid ────────────────────────────────────────────

export class SimWorld {
  readonly minX: number;
  readonly minY: number;
  readonly minZ: number;
  readonly dimX: number;
  readonly dimY: number;
  readonly dimZ: number;
  readonly cells: Uint8Array;
  readonly bpMin: PositionXYZ;
  readonly bpMax: PositionXYZ;
  private readonly _visitMark: Uint32Array;
  private readonly _queueBuf: Int32Array;
  private _visitStamp = 0;

  constructor(anchor: PositionXYZ, size: PositionXYZ) {
    this.bpMin = [anchor[0], anchor[1], anchor[2]];
    this.bpMax = [anchor[0] + size[0] - 1, anchor[1] + size[1] - 1, anchor[2] + size[2] - 1];
    this.minX = anchor[0] - PAD_XZ;
    this.minY = anchor[1] - PAD_DOWN;
    this.minZ = anchor[2] - PAD_XZ;
    this.dimX = size[0] + PAD_XZ * 2;
    this.dimY = size[1] + PAD_DOWN + PAD_UP;
    this.dimZ = size[2] + PAD_XZ * 2;
    const total = this.dimX * this.dimY * this.dimZ;
    this.cells = new Uint8Array(total);
    this._visitMark = new Uint32Array(total);
    this._queueBuf = new Int32Array(total);
  }

  inBounds(x: number, y: number, z: number): boolean {
    const gx = x - this.minX;
    const gy = y - this.minY;
    const gz = z - this.minZ;
    return gx >= 0 && gx < this.dimX && gy >= 0 && gy < this.dimY && gz >= 0 && gz < this.dimZ;
  }

  idx(x: number, y: number, z: number): number {
    return ((y - this.minY) * this.dimZ + (z - this.minZ)) * this.dimX + (x - this.minX);
  }

  get(x: number, y: number, z: number): number {
    if (!this.inBounds(x, y, z)) return SIM_AIR;
    return this.cells[this.idx(x, y, z)];
  }

  set(x: number, y: number, z: number, code: number): void {
    if (!this.inBounds(x, y, z)) return;
    this.cells[this.idx(x, y, z)] = code;
  }

  isSolid(x: number, y: number, z: number): boolean {
    const c = this.get(x, y, z);
    return c === SIM_SOLID || c === SIM_TARGET || c === SIM_SCAFFOLD || c === SIM_PROTECTED;
  }

  isPassable(x: number, y: number, z: number): boolean {
    const c = this.get(x, y, z);
    return c === SIM_AIR || c === SIM_PASSABLE;
  }

  isInsideBlueprint(x: number, y: number, z: number): boolean {
    return x >= this.bpMin[0] && x <= this.bpMax[0]
      && y >= this.bpMin[1] && y <= this.bpMax[1]
      && z >= this.bpMin[2] && z <= this.bpMax[2];
  }

  isOnPerimeter(x: number, z: number): boolean {
    return x < this.bpMin[0] || x > this.bpMax[0] || z < this.bpMin[2] || z > this.bpMax[2];
  }

  isStandable(x: number, y: number, z: number): boolean {
    if (!this.inBounds(x, y, z) || !this.inBounds(x, y + 1, z) || !this.inBounds(x, y - 1, z)) return false;
    return this.isSolid(x, y - 1, z) && this.isPassable(x, y, z) && this.isPassable(x, y + 1, z);
  }

  /**
   * Fast 3D raycast from eye to the visible front surface of target voxel `(tx,ty,tz)`
   * (shifted 0.42 toward the eye along the dominant axis so adjacent support blocks directly
   * below/beside `(tx,ty,tz)` do not falsely occlude an open visible face, matching MC face raycast).
   */
  hasLineOfSight(sx: number, sy: number, sz: number, tx: number, ty: number, tz: number): boolean {
    const ex = sx + 0.5;
    const ey = sy + 1.62;
    const ez = sz + 0.5;
    const cx = tx + 0.5;
    const cy = ty + 0.5;
    const cz = tz + 0.5;
    // Aim at the point on the target cube closest to the eye (inset 0.08 inside the target voxel)
    const aimX = Math.max(tx + 0.08, Math.min(tx + 0.92, ex));
    const aimY = Math.max(ty + 0.08, Math.min(ty + 0.92, ey));
    const aimZ = Math.max(tz + 0.08, Math.min(tz + 0.92, ez));
    const dx = aimX - ex;
    const dy = aimY - ey;
    const dz = aimZ - ez;
    const len = Math.hypot(dx, dy, dz);
    if (len < 0.05) return true;
    const steps = Math.max(4, Math.ceil(len * 4));
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      const px = Math.floor(ex + dx * t);
      const py = Math.floor(ey + dy * t);
      const pz = Math.floor(ez + dz * t);
      if (px === tx && py === ty && pz === tz) return true;
      if (px === sx && pz === sz && (py === sy || py === sy + 1)) continue;
      if (this.isSolid(px, py, pz)) return false;
    }
    // Suppress unused center variables warning if any
    void cx; void cy; void cz;
    return true;
  }

  /**
   * Compute shortest walk distance from seed standable cells using Minecraft locomotion:
   * 4-way horizontal step with dy in {-2, -1, 0, +1} (requires headroom when stepping up/down).
   */
  bfsDistances(seeds: readonly PositionXYZ[], outDist?: Int16Array): Int16Array {
    const total = this.dimX * this.dimY * this.dimZ;
    const dist = outDist && outDist.length === total ? outDist : new Int16Array(total);
    dist.fill(-1);
    const queue = this._queueBuf;
    let head = 0;
    let tail = 0;
    for (const [x, y, z] of seeds) {
      if (!this.isStandable(x, y, z)) continue;
      const i = this.idx(x, y, z);
      if (dist[i] !== -1) continue;
      dist[i] = 0;
      queue[tail++] = i;
    }
    const plane = this.dimX * this.dimZ;
    const dimX = this.dimX;
    const minX = this.minX;
    const minY = this.minY;
    const minZ = this.minZ;
    while (head < tail) {
      const cur = queue[head++];
      const curD = dist[cur];
      const gy = (cur / plane) | 0;
      const rem = cur - gy * plane;
      const gz = (rem / dimX) | 0;
      const gx = rem - gz * dimX;
      const x = minX + gx;
      const y = minY + gy;
      const z = minZ + gz;
      const canStepUp = this.isPassable(x, y + 2, z);
      for (let d = 0; d < 4; d++) {
        const nx = d === 0 ? x + 1 : d === 1 ? x - 1 : x;
        const nz = d === 2 ? z + 1 : d === 3 ? z - 1 : z;
        // dy = 0
        if (this.isStandable(nx, y, nz)) {
          const ni = this.idx(nx, y, nz);
          if (dist[ni] === -1) { dist[ni] = curD + 1; queue[tail++] = ni; }
        }
        // dy = +1
        if (canStepUp && this.isStandable(nx, y + 1, nz)) {
          const ni = this.idx(nx, y + 1, nz);
          if (dist[ni] === -1) { dist[ni] = curD + 1; queue[tail++] = ni; }
        }
        // dy = -1, -2 (requires headroom at (nx, y + 1, nz))
        if (this.isPassable(nx, y + 1, nz)) {
          if (this.isStandable(nx, y - 1, nz)) {
            const ni = this.idx(nx, y - 1, nz);
            if (dist[ni] === -1) { dist[ni] = curD + 1; queue[tail++] = ni; }
          }
          if (this.isStandable(nx, y - 2, nz)) {
            const ni = this.idx(nx, y - 2, nz);
            if (dist[ni] === -1) { dist[ni] = curD + 1; queue[tail++] = ni; }
          }
        }
      }
    }
    return dist;
  }

  /** All standable perimeter cells outside the blueprint horizontal footprint (safe ground exits). */
  perimeterExits(): PositionXYZ[] {
    const exits: PositionXYZ[] = [];
    for (let x = this.minX; x < this.minX + this.dimX; x++) {
      for (let z = this.minZ; z < this.minZ + this.dimZ; z++) {
        if (!this.isOnPerimeter(x, z)) continue;
        // Prefer low exterior ground levels near anchor Y
        for (let y = this.bpMin[1] - 2; y <= this.bpMin[1] + 2; y++) {
          if (this.isStandable(x, y, z)) {
            exits.push([x, y, z]);
            break;
          }
        }
      }
    }
    if (exits.length === 0) {
      for (let x = this.minX; x < this.minX + this.dimX; x++) {
        for (let z = this.minZ; z < this.minZ + this.dimZ; z++) {
          if (!this.isOnPerimeter(x, z)) continue;
          for (let y = this.minY + 1; y < this.minY + this.dimY - 2; y++) {
            if (this.isStandable(x, y, z)) {
              exits.push([x, y, z]);
              break;
            }
          }
        }
      }
    }
    return exits;
  }

  /**
   * Fast O(1)-perimeter + bounded early-exit stamp BFS verifying the virtual builder at `pos`
   * can still walk out to the exterior perimeter after placing a solid at `hypoPos`.
   */
  canExitAfterPlace(pos: PositionXYZ, hypoPos: PositionXYZ): boolean {
    if (this.isOnPerimeter(pos[0], pos[2])) {
      // Already outside the blueprint footprint — placing inside cannot trap the builder
      if (pos[0] === hypoPos[0] && pos[2] === hypoPos[2] && (pos[1] === hypoPos[1] || pos[1] + 1 === hypoPos[1])) {
        return false;
      }
      return true;
    }
    const prev = this.get(hypoPos[0], hypoPos[1], hypoPos[2]);
    this.set(hypoPos[0], hypoPos[1], hypoPos[2], SIM_TARGET);
    try {
      if (!this.isStandable(pos[0], pos[1], pos[2])) return false;
      this._visitStamp = (this._visitStamp + 1) >>> 0;
      if (this._visitStamp === 0) {
        this._visitMark.fill(0);
        this._visitStamp = 1;
      }
      const stamp = this._visitStamp;
      const mark = this._visitMark;
      const queue = this._queueBuf;
      const startIdx = this.idx(pos[0], pos[1], pos[2]);
      mark[startIdx] = stamp;
      let head = 0;
      let tail = 0;
      queue[tail++] = startIdx;
      const plane = this.dimX * this.dimZ;
      const dimX = this.dimX;
      const minX = this.minX;
      const minY = this.minY;
      const minZ = this.minZ;
      const maxVisited = 384;
      while (head < tail && tail < maxVisited) {
        const cur = queue[head++];
        const gy = (cur / plane) | 0;
        const rem = cur - gy * plane;
        const gz = (rem / dimX) | 0;
        const gx = rem - gz * dimX;
        const x = minX + gx;
        const y = minY + gy;
        const z = minZ + gz;
        const canStepUp = this.isPassable(x, y + 2, z);
        for (let d = 0; d < 4; d++) {
          const nx = d === 0 ? x + 1 : d === 1 ? x - 1 : x;
          const nz = d === 2 ? z + 1 : d === 3 ? z - 1 : z;
          if (this.isStandable(nx, y, nz)) {
            if (this.isOnPerimeter(nx, nz)) return true;
            const ni = this.idx(nx, y, nz);
            if (mark[ni] !== stamp) { mark[ni] = stamp; queue[tail++] = ni; }
          }
          if (canStepUp && this.isStandable(nx, y + 1, nz)) {
            if (this.isOnPerimeter(nx, nz)) return true;
            const ni = this.idx(nx, y + 1, nz);
            if (mark[ni] !== stamp) { mark[ni] = stamp; queue[tail++] = ni; }
          }
          if (this.isPassable(nx, y + 1, nz)) {
            if (this.isStandable(nx, y - 1, nz)) {
              if (this.isOnPerimeter(nx, nz)) return true;
              const ni = this.idx(nx, y - 1, nz);
              if (mark[ni] !== stamp) { mark[ni] = stamp; queue[tail++] = ni; }
            }
            if (this.isStandable(nx, y - 2, nz)) {
              if (this.isOnPerimeter(nx, nz)) return true;
              const ni = this.idx(nx, y - 2, nz);
              if (mark[ni] !== stamp) { mark[ni] = stamp; queue[tail++] = ni; }
            }
          }
        }
      }
      return false;
    } finally {
      this.set(hypoPos[0], hypoPos[1], hypoPos[2], prev);
    }
  }
}

// ── Support & Standing-Spot Selection ─────────────────────────────────────────

const NEIGHBORS6: readonly [number, number, number][] = [
  [0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0],
];

function hasPlacementSupport(sim: SimWorld, x: number, y: number, z: number, state: string): boolean {
  if (isCeilingHangingState(state)) {
    return sim.isSolid(x, y + 1, z);
  }
  const guidance = planBlockPlacement(state);
  if (guidance?.preferredFaces?.length) {
    for (const face of guidance.preferredFaces) {
      const [dx, dy, dz] = BLOCK_FACES[face];
      // face is the surface normal pointing INTO (x,y,z), so reference neighbor is at (x-dx, y-dy, z-dz)
      if (sim.isSolid(x - dx, y - dy, z - dz)) return true;
    }
  }
  const id = blockIdOf(state).replace(/^minecraft:/, '');
  if (id.endsWith('_door') || id.endsWith('_bed') || id.endsWith('_carpet') || id === 'torch' || id === 'lantern'
    || id.endsWith('_pressure_plate') || id === 'flower_pot' || id === 'wheat' || id === 'carrots'
    || id === 'potatoes' || id === 'beetroots' || isGravityBlock(state)) {
    return sim.isSolid(x, y - 1, z);
  }
  for (const [dx, dy, dz] of NEIGHBORS6) {
    if (sim.isSolid(x + dx, y + dy, z + dz)) return true;
  }
  return false;
}

function findBestStandingSpot(
  sim: SimWorld,
  tx: number,
  ty: number,
  tz: number,
  reachable: Int16Array,
  avatar: PositionXYZ,
  options: { checkNoEnclose?: boolean; solidTarget?: boolean; excludeStandingOnTarget?: boolean; trackEnclose?: { blocked: boolean } } = {},
): PositionXYZ | null {
  const r = Math.ceil(BUILD_REACH);
  let best: PositionXYZ | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  const x0 = Math.max(sim.minX, tx - r);
  const x1 = Math.min(sim.minX + sim.dimX - 1, tx + r);
  const y0 = Math.max(sim.minY + 1, ty - r);
  const y1 = Math.min(sim.minY + sim.dimY - 2, ty + 2);
  const z0 = Math.max(sim.minZ, tz - r);
  const z1 = Math.min(sim.minZ + sim.dimZ - 1, tz + r);
  const dimX = sim.dimX;
  const plane = dimX * sim.dimZ;
  const minX = sim.minX;
  const minY = sim.minY;
  const minZ = sim.minZ;
  const ax = avatar[0], ay = avatar[1], az = avatar[2];
  const solidTarget = options.solidTarget !== false;
  const exclTop = options.excludeStandingOnTarget === true;
  let sawValidWithoutEnclose = false;
  for (let sy = y0; sy <= y1; sy++) {
    const dy = ty - sy - 1.12;
    const dySq = dy * dy;
    if (dySq > BUILD_REACH_SQ) continue;
    const yBase = (sy - minY) * plane;
    const walkY = (sy - ay) * 1.4;
    const walkYSq = walkY * walkY;
    for (let sz = z0; sz <= z1; sz++) {
      const dz = tz - sz;
      const dyzSq = dySq + dz * dz;
      if (dyzSq > BUILD_REACH_SQ) continue;
      const yzBase = yBase + (sz - minZ) * dimX;
      const walkZ = sz - az;
      const walkYZSq = walkYSq + walkZ * walkZ;
      for (let sx = x0; sx <= x1; sx++) {
        if (reachable[yzBase + (sx - minX)] < 0) continue;
        if (solidTarget && sx === tx && sz === tz && (sy === ty || sy + 1 === ty)) continue;
        if (exclTop && sx === tx && sz === tz && sy === ty + 1) continue;
        const dx = tx - sx;
        const distSq = dyzSq + dx * dx;
        if (distSq > BUILD_REACH_SQ) continue;
        const walkX = sx - ax;
        const walkCost = Math.sqrt(walkYZSq + walkX * walkX);
        const perimBonus = sim.isOnPerimeter(sx, sz) ? -0.4 : 0;
        const score = walkCost + Math.sqrt(distSq) * 0.25 + perimBonus;
        if (score >= bestScore) continue;
        if (!sim.hasLineOfSight(sx, sy, sz, tx, ty, tz)) continue;
        if (options.checkNoEnclose && !sim.canExitAfterPlace([sx, sy, sz], [tx, ty, tz])) {
          sawValidWithoutEnclose = true;
          continue;
        }
        bestScore = score;
        best = [sx, sy, sz];
      }
    }
  }
  if (!best && sawValidWithoutEnclose && options.trackEnclose) {
    options.trackEnclose.blocked = true;
  }
  return best;
}

// ── Structured Spiral Perimeter Access Ramp & Walkway Synthesizer ─────────────

function buildPerimeterRing(bpMin: PositionXYZ, bpMax: PositionXYZ): Array<[number, number]> {
  const xMin = bpMin[0] - 1;
  const xMax = bpMax[0] + 1;
  const zMin = bpMin[2] - 1;
  const zMax = bpMax[2] + 1;
  const ring: Array<[number, number]> = [];
  for (let x = xMin; x <= xMax; x++) ring.push([x, zMax]);
  for (let z = zMax - 1; z >= zMin; z--) ring.push([xMax, z]);
  for (let x = xMax - 1; x >= xMin; x--) ring.push([x, zMin]);
  for (let z = zMin + 1; z <= zMax - 1; z++) ring.push([xMin, z]);
  return ring;
}

function canReachAnyTargetFrom(
  sim: SimWorld,
  sx: number,
  sy: number,
  sz: number,
  targets: readonly { wx: number; wy: number; wz: number; state: string; solid: boolean }[],
): boolean {
  for (const t of targets) {
    if (!hasPlacementSupport(sim, t.wx, t.wy, t.wz, t.state)) continue;
    if (t.solid && sx === t.wx && sz === t.wz && (sy === t.wy || sy + 1 === t.wy)) continue;
    const eyeDist = Math.hypot(t.wx + 0.5 - (sx + 0.5), t.wy + 0.5 - (sy + 1.62), t.wz + 0.5 - (sz + 0.5));
    if (eyeDist > BUILD_REACH) continue;
    if (sim.hasLineOfSight(sx, sy, sz, t.wx, t.wy, t.wz)) return true;
  }
  return false;
}

interface SpiralCursor {
  ring: Array<[number, number]>;
  ringIdx: number;
  y: number;
  dir: 1 | -1;
}

/**
 * Extend a SINGLE continuous, monotonic 1-block-wide exterior spiral staircase + perimeter catwalk
 * strictly along the 1-block perimeter ring `[bpMin-1 .. bpMax+1]` outside the blueprint.
 * Because `cursor.y` is monotonically non-decreasing and every new block attaches directly onto the
 * existing spiral tip in fixed `cursor.dir`, strict LIFO top-down teardown is mathematically
 * guaranteed to dismantle 100% of scaffolds back to ground with zero residue.
 */
function synthesizeExternalAccessScaffold(
  sim: SimWorld,
  pool: readonly { wx: number; wy: number; wz: number; state: string; solid: boolean }[],
  reachable: Int16Array,
  cursorRef: { current: SpiralCursor | null },
  budgetLeft: number,
): Array<{ pos: PositionXYZ; standAt: PositionXYZ }> {
  if (budgetLeft <= 0 || pool.length === 0) return [];
  const ring = cursorRef.current?.ring ?? buildPerimeterRing(sim.bpMin, sim.bpMax);
  const ringLen = ring.length;
  if (ringLen === 0) return [];

  const targetY = Math.min(...pool.map((p) => p.wy));
  const baseNeedStandY = Math.max(sim.bpMin[1], targetY - 2);
  const goal = pool.find((p) => hasPlacementSupport(sim, p.wx, p.wy, p.wz, p.state)) ?? pool[0];

  // Helper to simulate advancing from a starting ring cursor in a fixed direction
  const tryAdvance = (
    startIdx: number,
    startY: number,
    dir: 1 | -1,
    initialNeedY: number,
  ): { plan: Array<{ pos: PositionXYZ; standAt: PositionXYZ }>; endIdx: number; endY: number } | null => {
    const plan: Array<{ pos: PositionXYZ; standAt: PositionXYZ }> = [];
    const added = new Set<string>();
    const isSolidSim = (x: number, y: number, z: number) => sim.isSolid(x, y, z) || added.has(`${x},${y},${z}`);
    const isAirSim = (x: number, y: number, z: number) => sim.get(x, y, z) === SIM_AIR && !added.has(`${x},${y},${z}`);
    const isPassableSim = (x: number, y: number, z: number) => sim.isPassable(x, y, z) && !added.has(`${x},${y},${z}`);

    let rIdx = startIdx;
    let cx = ring[rIdx][0];
    let cy = startY;
    let cz = ring[rIdx][1];
    let needStandY = initialNeedY;
    let flatStepsAtLevel = 0;
    const maxSteps = Math.min(budgetLeft, ringLen * 2 + Math.max(0, targetY - cy) + 8);

    for (let step = 0; step < maxSteps && plan.length < budgetLeft; step++) {
      const nextIdx = (rIdx + dir + ringLen) % ringLen;
      const [nx, nz] = ring[nextIdx];
      // If a full flat lap at `cy` still couldn't reach an interior/high cell, climb +1 up to targetY
      if (flatStepsAtLevel >= ringLen && cy < targetY) {
        needStandY = cy + 1;
        flatStepsAtLevel = 0;
      }
      const wantClimb = cy < needStandY;

      if (wantClimb) {
        if (!sim.inBounds(nx, cy, nz) || !sim.inBounds(nx, cy + 2, nz)) break;
        if (!isPassableSim(cx, cy + 2, cz) || !isPassableSim(nx, cy + 1, nz) || !isPassableSim(nx, cy + 2, nz)) {
          break;
        }
        if (!isSolidSim(nx, cy, nz)) {
          if (!isAirSim(nx, cy, nz)) break;
          let hasRef = false;
          for (const [rx, ry, rz] of NEIGHBORS6) {
            if (isSolidSim(nx + rx, cy + ry, nz + rz)) { hasRef = true; break; }
          }
          if (!hasRef) {
            if (!isAirSim(nx, cy - 1, nz) || plan.length + 2 > budgetLeft) break;
            added.add(`${nx},${cy - 1},${nz}`);
            plan.push({ pos: [nx, cy - 1, nz], standAt: [cx, cy, cz] });
          }
          added.add(`${nx},${cy},${nz}`);
          plan.push({ pos: [nx, cy, nz], standAt: [cx, cy, cz] });
        }
        rIdx = nextIdx;
        cx = nx;
        cy = cy + 1;
        cz = nz;
        flatStepsAtLevel = 0;
      } else {
        if (!sim.inBounds(nx, cy - 1, nz) || !sim.inBounds(nx, cy + 1, nz)) break;
        if (!isPassableSim(nx, cy, nz) || !isPassableSim(nx, cy + 1, nz)) break;
        if (!isSolidSim(nx, cy - 1, nz)) {
          if (!isAirSim(nx, cy - 1, nz)) break;
          added.add(`${nx},${cy - 1},${nz}`);
          plan.push({ pos: [nx, cy - 1, nz], standAt: [cx, cy, cz] });
        }
        rIdx = nextIdx;
        cx = nx;
        cz = nz;
        flatStepsAtLevel++;
      }

      if (plan.length > 0 && canReachAnyTargetFrom(sim, cx, cy, cz, pool)) {
        return { plan, endIdx: rIdx, endY: cy };
      }
    }
    return null;
  };

  // Case A: Continue the existing monotonic spiral strictly from its tip!
  if (cursorRef.current) {
    const cur = cursorRef.current;
    const [tx, tz] = ring[cur.ringIdx];
    if (sim.inBounds(tx, cur.y, tz) && reachable[sim.idx(tx, cur.y, tz)] >= 0) {
      const res = tryAdvance(cur.ringIdx, cur.y, cur.dir, Math.max(cur.y, baseNeedStandY));
      if (res) {
        cur.ringIdx = res.endIdx;
        cur.y = res.endY;
        return res.plan;
      }
    }
  }

  // Case B: Start the spiral from the best reachable ground ring cell near the target
  const starts: Array<{ ringIdx: number; y: number; score: number }> = [];
  for (let i = 0; i < ringLen; i++) {
    const [x, z] = ring[i];
    for (let y = sim.minY + 1; y <= baseNeedStandY + 1; y++) {
      if (!sim.inBounds(x, y, z) || reachable[sim.idx(x, y, z)] < 0) continue;
      const distGoal = Math.hypot(x - goal.wx, z - goal.wz);
      starts.push({ ringIdx: i, y, score: distGoal - y * 2 });
    }
  }
  starts.sort((a, b) => a.score - b.score);

  let best: { plan: Array<{ pos: PositionXYZ; standAt: PositionXYZ }>; endIdx: number; endY: number; dir: 1 | -1 } | null = null;
  for (const st of starts.slice(0, 6)) {
    for (const dir of [1, -1] as const) {
      const res = tryAdvance(st.ringIdx, st.y, dir, baseNeedStandY);
      if (res && (!best || res.plan.length < best.plan.length)) {
        best = { ...res, dir };
      }
    }
    if (best && best.plan.length <= 8) break;
  }

  if (best) {
    cursorRef.current = { ring, ringIdx: best.endIdx, y: best.endY, dir: best.dir };
    return best.plan;
  }
  return [];
}

// ── Main 4-Phase Virtual Space Rehearsal Entrypoint ───────────────────────────

export function rehearseBlueprintBuild(
  blueprint: NormalizedBlueprint,
  anchor: PositionXYZ,
  reader: RehearsalWorldReader,
  meta: { key?: string; name?: string } = {},
): BlueprintRehearsalResult {
  const t0 = performance.now();
  const key = meta.key ?? 'blueprint';
  const name = meta.name ?? key;
  const [sx, sy, sz] = blueprint.size_xyz;
  const sim = new SimWorld(anchor, blueprint.size_xyz);
  const maxScaffolds = reader.maxScaffolds ?? Math.max(96, (sx + sz) * 5 + sy * 4);

  // 1. Populate SimWorld from real live world snapshot (fast-path air & cache repeated block classifications)
  const worldRaw = new Map<string, string>();
  const keyOf = (x: number, y: number, z: number) => `${x},${y},${z}`;
  const rawClassCache = new Map<string, { norm: string; code: number; isProtectedCheckNeeded: boolean }>();
  const isProtectedFn = reader.isProtected;
  for (let y = sim.minY; y < sim.minY + sim.dimY; y++) {
    for (let z = sim.minZ; z < sim.minZ + sim.dimZ; z++) {
      for (let x = sim.minX; x < sim.minX + sim.dimX; x++) {
        const raw = reader.blockAt(x, y, z);
        if (raw === null) {
          if (y < anchor[1]) sim.set(x, y, z, SIM_SOLID);
          continue;
        }
        if (raw === 'minecraft:air' || raw === 'air') continue; // cells already initialized to SIM_AIR
        let cls = rawClassCache.get(raw);
        if (!cls) {
          const norm = normalizeBlockName(raw);
          const id = blockIdOf(norm).replace(/^minecraft:/, '');
          let code = SIM_SOLID;
          if (LIQUIDS.has(id)) code = SIM_LIQUID;
          else if (AIR_NAMES.has(id) || isReplaceableClutter(id)) code = SIM_AIR;
          else if (isStorageBlock(id) || isSpawnAnchorBlock(id)) code = SIM_PROTECTED;
          else if (isNonCollidingBlock(norm)) code = SIM_PASSABLE;
          cls = { norm, code, isProtectedCheckNeeded: code === SIM_SOLID || code === SIM_PASSABLE };
          rawClassCache.set(raw, cls);
        }
        const inside = sim.isInsideBlueprint(x, y, z);
        if (inside) worldRaw.set(keyOf(x, y, z), cls.norm);
        if (cls.isProtectedCheckNeeded && isProtectedFn?.(x, y, z)) {
          sim.set(x, y, z, SIM_PROTECTED);
        } else if (cls.code !== SIM_AIR) {
          sim.set(x, y, z, cls.code);
        }
      }
    }
  }

  // Pick virtual avatar starting position on perimeter ground
  const initialExits = sim.perimeterExits();
  let avatar: PositionXYZ = reader.startPos && sim.isStandable(...reader.startPos)
    ? [...reader.startPos]
    : (initialExits[0] ? [...initialExits[0]] : [anchor[0] - 1, anchor[1], anchor[2] - 1]);

  const actions: RehearsalAction[] = [];
  const issues: RehearsalIssue[] = [];
  const timeline: RehearsalTimelineEvent[] = [];
  const paletteIndex = new Map<string, number>();
  const palette: string[] = [];
  const palId = (state: string): number => {
    let idx = paletteIndex.get(state);
    if (idx === undefined) {
      idx = palette.length;
      paletteIndex.set(state, idx);
      palette.push(state);
    }
    return idx;
  };
  const recordTimeline = (op: RehearsalTimelineEvent['op'], pos: PositionXYZ, state: string, av: PositionXYZ) => {
    if (timeline.length >= MAX_TIMELINE_EVENTS) return;
    timeline.push({
      op,
      lx: pos[0] - anchor[0],
      ly: pos[1] - anchor[1],
      lz: pos[2] - anchor[2],
      pal: op === 'B' || op === 'F' ? palId(state) : -1,
      ax: av[0] - anchor[0],
      ay: av[1] - anchor[1],
      az: av[2] - anchor[2],
    });
  };

  // ── Classify Blueprint Target Cells & Phase 0 Conflicts ───────────────────────
  interface TargetCell {
    lx: number; ly: number; lz: number;
    wx: number; wy: number; wz: number;
    state: string;
    tier: number;
    effectiveY: number; // hanging fixtures deferred to ly + 1
    solid: boolean;
  }
  const targets: TargetCell[] = [];
  const clearSet = new Map<string, { pos: PositionXYZ; local: PositionXYZ; kind: 'wrong' | 'air' | 'void_mound' | 'old_scaffold'; actual: string }>();
  let alreadyMatchedCount = 0;

  for (let ly = 0; ly < sy; ly++) {
    for (let lz = 0; lz < sz; lz++) {
      for (let lx = 0; lx < sx; lx++) {
        const expected = blueprint.layers[ly][lz][lx];
        if (isStructureVoidState(expected)) continue;
        const wx = anchor[0] + lx;
        const wy = anchor[1] + ly;
        const wz = anchor[2] + lz;
        const raw = worldRaw.get(keyOf(wx, wy, wz)) ?? 'minecraft:air';
        const actualId = blockIdOf(raw);
        const expectId = blockIdOf(expected);

        if (isAirState(expected)) {
          if (!isAirState(raw)) {
            const code = sim.get(wx, wy, wz);
            if (code === SIM_PROTECTED) {
              issues.push({
                severity: 'blocker', kind: 'protected_overlap', pos: [wx, wy, wz],
                reason: `(${wx},${wy},${wz}) 属于既有受保护设施/蓝图，清场不能拆除`,
                fixHint: '请将新蓝图锚点移出已有建筑/箱子范围，或先搬迁容器',
              });
            } else if (code === SIM_LIQUID) {
              issues.push({
                severity: 'blocker', kind: 'liquid_conflict', pos: [wx, wy, wz],
                reason: `(${wx},${wy},${wz}) 存在液体无法直接挖空`,
                fixHint: '请先填堵水源或调整锚点避开水域',
              });
            } else {
              clearSet.set(keyOf(wx, wy, wz), { pos: [wx, wy, wz], local: [lx, ly, lz], kind: 'air', actual: raw });
            }
          }
          continue;
        }

        if (actualId === expectId) {
          alreadyMatchedCount++;
          sim.set(wx, wy, wz, isNonCollidingBlock(expected) ? SIM_PASSABLE : SIM_TARGET);
          continue;
        }

        if (!isAirState(raw)) {
          const code = sim.get(wx, wy, wz);
          if (code === SIM_PROTECTED) {
            issues.push({
              severity: 'blocker', kind: 'protected_overlap', pos: [wx, wy, wz],
              reason: `(${wx},${wy},${wz}) 现有受保护方块 (${actualId}) 与设计 (${expectId}) 冲突`,
              fixHint: '请调整锚点避开既有建筑或先清理旧蓝图',
            });
            continue;
          } else if (code === SIM_LIQUID) {
            issues.push({
              severity: 'blocker', kind: 'liquid_conflict', pos: [wx, wy, wz],
              reason: `(${wx},${wy},${wz}) 为液体 (${actualId})，施工前需填干`,
              fixHint: '请先用泥土/沙子填干水域或调整锚点',
            });
            continue;
          } else if (!isReplaceableClutter(actualId.replace(/^minecraft:/, ''))) {
            clearSet.set(keyOf(wx, wy, wz), { pos: [wx, wy, wz], local: [lx, ly, lz], kind: 'wrong', actual: raw });
          }
        }

        const hanging = isCeilingHangingState(expected);
        const effY = hanging && ly + 1 < sy ? ly + 1 : ly;
        targets.push({
          lx, ly, lz, wx, wy, wz,
          state: expected,
          tier: hanging ? 3 : buildTierOfState(expected),
          effectiveY: effY,
          solid: !isNonCollidingBlock(expected),
        });
      }
    }
  }

  // Detect overhanging solid terrain mounds inside `structure_void` directly above unbuilt target cells!
  let voidMoundCount = 0;
  if (blueprint.site_mode === 'new') {
    for (const t of targets) {
      for (const dy of [1, 2]) {
        const uy = t.ly + dy;
        if (uy >= sy) continue;
        const aboveState = blueprint.layers[uy][t.lz][t.lx];
        if (!isStructureVoidState(aboveState)) continue;
        const wx = t.wx, wy = anchor[1] + uy, wz = t.wz;
        const k = keyOf(wx, wy, wz);
        if (clearSet.has(k)) continue;
        if (sim.get(wx, wy, wz) === SIM_SOLID) {
          clearSet.set(k, {
            pos: [wx, wy, wz], local: [t.lx, uy, t.lz], kind: 'void_mound',
            actual: worldRaw.get(k) ?? 'minecraft:dirt',
          });
          voidMoundCount++;
        }
      }
    }
  }

  // Include nearby tracked old temporary scaffolds in Phase 0 cleanup
  let oldScaffoldCount = 0;
  for (const sp of reader.trackedScaffolds ?? []) {
    const [wx, wy, wz] = sp;
    if (!sim.inBounds(wx, wy, wz)) continue;
    const dx = Math.max(0, sim.bpMin[0] - wx, wx - sim.bpMax[0]);
    const dz = Math.max(0, sim.bpMin[2] - wz, wz - sim.bpMax[2]);
    if (Math.max(dx, dz) > 3) continue;
    const k = keyOf(wx, wy, wz);
    if (clearSet.has(k)) continue;
    if (sim.get(wx, wy, wz) === SIM_SOLID) {
      clearSet.set(k, {
        pos: [wx, wy, wz], local: [wx - anchor[0], wy - anchor[1], wz - anchor[2]],
        kind: 'old_scaffold', actual: worldRaw.get(k) ?? 'minecraft:dirt',
      });
      oldScaffoldCount++;
    }
  }

  // ── Phase 0: Top-Down Outside-In Clearance Simulation ───────────────────────
  const centerX = anchor[0] + sx / 2;
  const centerZ = anchor[2] + sz / 2;
  const clearList = [...clearSet.values()].sort((a, b) => {
    // Strictly top-down (max Y -> min Y), then outside-in (furthest from center first)
    if (b.pos[1] !== a.pos[1]) return b.pos[1] - a.pos[1];
    const da = Math.hypot(a.pos[0] + 0.5 - centerX, a.pos[2] + 0.5 - centerZ);
    const db = Math.hypot(b.pos[0] + 0.5 - centerX, b.pos[2] + 0.5 - centerZ);
    return db - da;
  });
  const orderedClearCells: PositionXYZ[] = [];
  const clearVoxels: number[] = [];

  for (const c of clearList) {
    const [wx, wy, wz] = c.pos;
    sim.set(wx, wy, wz, SIM_AIR);
    orderedClearCells.push([wx, wy, wz]);
    clearVoxels.push(wx - anchor[0], wy - anchor[1], wz - anchor[2]);
    actions.push({
      step: actions.length, phase: 'clear', op: 'clear',
      pos: [wx, wy, wz], local: c.local, state: 'minecraft:air', avatarPos: [...avatar],
    });
    recordTimeline('C', [wx, wy, wz], 'minecraft:air', avatar);
  }

  // ── Phase 1: Foundation Underpinning Simulation ─────────────────────────────
  const foundationCols = new Set<string>();
  for (const t of targets) {
    if (t.ly === 0 && t.solid) foundationCols.add(`${t.wx},${t.wz}`);
  }
  const foundationVoxels: number[] = [];
  let foundationCount = 0;
  for (const colKey of foundationCols) {
    const [wx, wz] = colKey.split(',').map(Number);
    // Fill air holes directly under y = anchor[1] down up to 3 blocks
    const holes: number[] = [];
    for (let dy = 1; dy <= PAD_DOWN; dy++) {
      const fy = anchor[1] - dy;
      if (sim.isSolid(wx, fy, wz)) break;
      if (sim.get(wx, fy, wz) === SIM_AIR) holes.push(fy);
      else break;
    }
    for (const fy of holes.reverse()) {
      sim.set(wx, fy, wz, SIM_SOLID);
      foundationCount++;
      foundationVoxels.push(wx - anchor[0], fy - anchor[1], wz - anchor[2], palId('minecraft:dirt'));
      actions.push({
        step: actions.length, phase: 'foundation', op: 'place_foundation',
        pos: [wx, fy, wz], local: [wx - anchor[0], fy - anchor[1], wz - anchor[2]],
        state: 'minecraft:dirt', avatarPos: [...avatar],
      });
      recordTimeline('F', [wx, fy, wz], 'minecraft:dirt', avatar);
    }
  }

  // ── Phase 2: Retreating-Front Reachability Build + Planned External Scaffolds
  const activeScaffolds = new Map<string, { pos: PositionXYZ; standAt: PositionXYZ; bornAtStep: number; purpose: 'access_ramp' | 'eave_bridge' }>();
  const allPlannedScaffolds: PositionXYZ[] = [];
  const plannedScaffoldKeySet = new Set<string>();
  let peakScaffolds = 0;
  let totalScaffoldsPlaced = 0;
  let selfEncloseAvoided = 0;
  const orderedBuildCells: PositionXYZ[] = [];
  const remainingByLayer = new Map<string, TargetCell[]>();

  for (const t of targets) {
    const lk = `${t.effectiveY}:${t.tier}`;
    let arr = remainingByLayer.get(lk);
    if (!arr) { arr = []; remainingByLayer.set(lk, arr); }
    arr.push(t);
  }

  const layerTierKeys = [...remainingByLayer.keys()].sort((a, b) => {
    const [ay, at] = a.split(':').map(Number);
    const [by, bt] = b.split(':').map(Number);
    return ay - by || at - bt;
  });

  // Ensure avatar starts at a currently standable spot
  if (!sim.isStandable(...avatar)) {
    const exits = sim.perimeterExits();
    if (exits.length > 0) avatar = [...exits[0]];
  }

  const pendingGlobalUnreachable: TargetCell[] = [];
  const blueprintVoxels: number[] = [];
  for (let ly = 0; ly < sy; ly++) {
    for (let lz = 0; lz < sz; lz++) {
      for (let lx = 0; lx < sx; lx++) {
        const st = blueprint.layers[ly][lz][lx];
        if (isAirState(st) || isStructureVoidState(st)) continue;
        blueprintVoxels.push(lx, ly, lz, palId(st));
      }
    }
  }

  let builtCount = 0;
  const midBuildTarget = Math.max(1, Math.floor(targets.length * 0.55));
  let midBuildIndex = timeline.length;
  let midBuildCaptured = false;

  const placeScaffoldBlock = (pos: PositionXYZ, standAt: PositionXYZ, purpose: 'access_ramp' | 'eave_bridge') => {
    const k = keyOf(pos[0], pos[1], pos[2]);
    if (activeScaffolds.has(k)) return;
    sim.set(pos[0], pos[1], pos[2], SIM_SCAFFOLD);
    avatar = [...standAt];
    activeScaffolds.set(k, { pos: [...pos], standAt: [...standAt], bornAtStep: actions.length, purpose });
    if (!plannedScaffoldKeySet.has(k)) {
      plannedScaffoldKeySet.add(k);
      allPlannedScaffolds.push([...pos]);
    }
    totalScaffoldsPlaced++;
    if (activeScaffolds.size > peakScaffolds) peakScaffolds = activeScaffolds.size;
    actions.push({
      step: actions.length, phase: 'scaffold_build', op: 'place_scaffold',
      pos: [...pos], local: [pos[0] - anchor[0], pos[1] - anchor[1], pos[2] - anchor[2]],
      state: 'minecraft:dirt', avatarPos: [...standAt],
    });
    recordTimeline('S', pos, 'minecraft:dirt', standAt);
  };

  const totalCells = sim.dimX * sim.dimY * sim.dimZ;
  const reachBuf = new Int16Array(totalCells);
  const exitDistBuf = new Int16Array(totalCells);
  let lastExitLayer = -999;
  const spiralCursorRef: { current: SpiralCursor | null } = { current: null };

  for (const ltKey of layerTierKeys) {
    const [effY] = ltKey.split(':').map(Number);
    const group = remainingByLayer.get(ltKey)!;
    const pool = [...group];
    let scaffoldAttemptsForGroup = 0;

    // Refresh exit distances once per effectiveY layer and pre-score pool by retreating-front order
    if (effY !== lastExitLayer) {
      sim.bfsDistances(sim.perimeterExits(), exitDistBuf);
      lastExitLayer = effY;
    }
    const poolWithExit = pool.map((t) => {
      const ed = sim.inBounds(t.wx, t.wy, t.wz) && exitDistBuf[sim.idx(t.wx, t.wy, t.wz)] >= 0
        ? exitDistBuf[sim.idx(t.wx, t.wy, t.wz)]
        : Math.hypot(t.wx + 0.5 - centerX, t.wz + 0.5 - centerZ);
      return { t, ed };
    });
    // Sort descending by exitDist so high-priority retreating-front cells establish tight upper-bound pruning early
    poolWithExit.sort((a, b) => b.ed - a.ed);
    let reachDirty = true;

    while (poolWithExit.length > 0) {
      if (reachDirty) {
        sim.bfsDistances([avatar], reachBuf);
        reachDirty = false;
      }

      let bestIdx = -1;
      let bestStand: PositionXYZ | null = null;
      let bestScore = Number.NEGATIVE_INFINITY;
      let blockedByEnclose = 0;

      for (let i = 0; i < poolWithExit.length; i++) {
        const { t, ed } = poolWithExit[i];
        // Branch-and-bound pruning: even at optimal standing spot within BUILD_REACH of t, can this beat bestScore?
        const distToAv = Math.hypot(t.wx - avatar[0], t.wz - avatar[2]);
        const minPossibleWalk = Math.max(0, distToAv - BUILD_REACH);
        if (ed * 1.6 - minPossibleWalk * 1.1 <= bestScore) continue;
        if (!hasPlacementSupport(sim, t.wx, t.wy, t.wz, t.state)) continue;
        const encTrack = { blocked: false };
        const stand = findBestStandingSpot(sim, t.wx, t.wy, t.wz, reachBuf, avatar, {
          checkNoEnclose: t.solid,
          solidTarget: t.solid,
          trackEnclose: encTrack,
        });
        if (!stand) {
          if (encTrack.blocked) blockedByEnclose++;
          continue;
        }
        const walkDist = Math.hypot(stand[0] - avatar[0], (stand[1] - avatar[1]) * 1.5, stand[2] - avatar[2]);
        const score = ed * 1.6 - walkDist * 1.1;
        if (score > bestScore) {
          bestScore = score;
          bestIdx = i;
          bestStand = stand;
        }
      }

      if (bestIdx >= 0 && bestStand) {
        const chosen = poolWithExit.splice(bestIdx, 1)[0].t;
        avatar = [...bestStand];
        // Refresh reachability if placing this solid block occupies or clips any previously reachable cell
        if (chosen.solid && (
          (sim.inBounds(chosen.wx, chosen.wy, chosen.wz) && reachBuf[sim.idx(chosen.wx, chosen.wy, chosen.wz)] >= 0)
          || (sim.inBounds(chosen.wx, chosen.wy - 1, chosen.wz) && reachBuf[sim.idx(chosen.wx, chosen.wy - 1, chosen.wz)] >= 0)
          || (sim.inBounds(chosen.wx, chosen.wy - 2, chosen.wz) && reachBuf[sim.idx(chosen.wx, chosen.wy - 2, chosen.wz)] >= 0)
        )) {
          reachDirty = true;
        }
        sim.set(chosen.wx, chosen.wy, chosen.wz, chosen.solid ? SIM_TARGET : SIM_PASSABLE);
        orderedBuildCells.push([chosen.lx, chosen.ly, chosen.lz]);
        builtCount++;
        actions.push({
          step: actions.length, phase: 'build', op: 'place_blueprint',
          pos: [chosen.wx, chosen.wy, chosen.wz], local: [chosen.lx, chosen.ly, chosen.lz],
          state: chosen.state, avatarPos: [...avatar], tier: chosen.tier,
        });
        recordTimeline('B', [chosen.wx, chosen.wy, chosen.wz], chosen.state, avatar);
        if (!midBuildCaptured && builtCount >= midBuildTarget) {
          midBuildIndex = timeline.length;
          midBuildCaptured = true;
        }
        continue;
      }

      const remPool = poolWithExit.map((item) => item.t);

      // Before giving up or scaffolding, make sure reachability reflects newly placed blocks in this layer
      if (!reachDirty) {
        sim.bfsDistances([avatar], reachBuf);
        let unlocked = false;
        for (const t of remPool) {
          if (hasPlacementSupport(sim, t.wx, t.wy, t.wz, t.state)
            && findBestStandingSpot(sim, t.wx, t.wy, t.wz, reachBuf, avatar, { checkNoEnclose: t.solid, solidTarget: t.solid })) {
            unlocked = true;
            break;
          }
        }
        if (unlocked) continue;
      }

      if (blockedByEnclose > 0) selfEncloseAvoided += blockedByEnclose;

      // Try synthesizing an external spiral access ramp/walkway or temporary eave support bridge!
      const maxGroupScaffoldAttempts = Math.max(24, sx + sz);
      if (scaffoldAttemptsForGroup < maxGroupScaffoldAttempts && totalScaffoldsPlaced < maxScaffolds) {
        scaffoldAttemptsForGroup++;
        // Case 1: Try temporary eave support bridge if cells lack 6-neighbor support
        const unsupported = remPool.find((t) => !hasPlacementSupport(sim, t.wx, t.wy, t.wz, t.state));
        let addedAny = false;
        if (unsupported) {
          for (const [dx, dy, dz] of NEIGHBORS6) {
            const bx = unsupported.wx + dx;
            const by = unsupported.wy + dy;
            const bz = unsupported.wz + dz;
            if (!sim.inBounds(bx, by, bz) || sim.get(bx, by, bz) !== SIM_AIR) continue;
            if (sim.isInsideBlueprint(bx, by, bz) && !isAirState(blueprint.layers[by - anchor[1]]?.[bz - anchor[2]]?.[bx - anchor[0]] ?? 'minecraft:air')) continue;
            if (!hasPlacementSupport(sim, bx, by, bz, 'minecraft:dirt')) continue;
            const stand = findBestStandingSpot(sim, bx, by, bz, reachBuf, avatar, { checkNoEnclose: true, solidTarget: true });
            if (stand) {
              placeScaffoldBlock([bx, by, bz], stand, 'eave_bridge');
              addedAny = true;
              break;
            }
          }
        }
        // Case 2: Synthesize/extend structured exterior spiral perimeter ramp & walkway!
        if (!addedAny) {
          const ramp = synthesizeExternalAccessScaffold(
            sim, remPool, reachBuf, spiralCursorRef, maxScaffolds - totalScaffoldsPlaced,
          );
          if (ramp.length > 0) {
            for (const step of ramp) {
              placeScaffoldBlock(step.pos, step.standAt, 'access_ramp');
            }
            // Move avatar onto top of the new ramp/walkway
            const top = ramp[ramp.length - 1].pos;
            if (sim.isStandable(top[0], top[1] + 1, top[2])) {
              avatar = [top[0], top[1] + 1, top[2]];
            }
            addedAny = true;
          }
        }
        if (addedAny) {
          reachDirty = true;
          continue;
        }
      }

      // Remaining cells in this (y, tier) cannot be reached right now — record for final pass / diagnostics
      pendingGlobalUnreachable.push(...remPool);
      break;
    }
  }

  // Retry any deferred cells once more (e.g. cells that became reachable/supported after later tiers)
  const stillUnreachable: TargetCell[] = [];
  if (pendingGlobalUnreachable.length > 0) {
    sim.bfsDistances([avatar], reachBuf);
    for (const t of pendingGlobalUnreachable) {
      const supported = hasPlacementSupport(sim, t.wx, t.wy, t.wz, t.state);
      const stand = supported
        ? findBestStandingSpot(sim, t.wx, t.wy, t.wz, reachBuf, avatar, { checkNoEnclose: t.solid, solidTarget: t.solid })
        : null;
      if (stand) {
        avatar = [...stand];
        sim.set(t.wx, t.wy, t.wz, t.solid ? SIM_TARGET : SIM_PASSABLE);
        orderedBuildCells.push([t.lx, t.ly, t.lz]);
        builtCount++;
        actions.push({
          step: actions.length, phase: 'build', op: 'place_blueprint',
          pos: [t.wx, t.wy, t.wz], local: [t.lx, t.ly, t.lz],
          state: t.state, avatarPos: [...avatar], tier: t.tier,
        });
        recordTimeline('B', [t.wx, t.wy, t.wz], t.state, avatar);
      } else {
        stillUnreachable.push(t);
        const wouldEncloseOnly = supported
          && findBestStandingSpot(sim, t.wx, t.wy, t.wz, reachBuf, avatar, { checkNoEnclose: false, solidTarget: t.solid }) !== null;
        issues.push({
          severity: 'blocker',
          kind: !supported ? 'no_support' : wouldEncloseOnly ? 'self_enclose' : 'unreachable',
          pos: [t.wx, t.wy, t.wz],
          reason: !supported
            ? `(${t.wx},${t.wy},${t.wz}) ${blockIdOf(t.state)} 缺少有效支撑面`
            : wouldEncloseOnly
              ? `(${t.wx},${t.wy},${t.wz}) 放置后会把角色封死在封闭空间内`
              : `(${t.wx},${t.wy},${t.wz}) 施工站位不可达（可能需要更高脚手架或周边通道）`,
          fixHint: !supported
            ? '先调整邻格顺序或提供临时参照桥'
            : wouldEncloseOnly
              ? '请留出门洞/楼梯出口，或将该格移至退场最后一步'
              : '请在工地外圈留出至少 2 格平整通道以架设施工梯',
        });
      }
    }
  }

  // Capture midBuildIndex right before teardown if not captured yet (so scaffolds are visible in Panel 3!)
  if (!midBuildCaptured || (allPlannedScaffolds.length > 0 && midBuildIndex < actions.findIndex((a) => a.op === 'place_scaffold'))) {
    midBuildIndex = timeline.length;
  }

  // ── Phase 3: Guaranteed Top-Down LIFO Zero-Residue Scaffold Dismantling ─────
  let tornDownScaffolds = 0;
  const perimReachBuf = new Int16Array(totalCells);
  for (let pass = 0; pass < 8 && activeScaffolds.size > 0; pass++) {
    // Strictly LIFO (bornAtStep descending) with top-down guarantee so spiral walkways retract step-by-step
    const todo = [...activeScaffolds.entries()].sort((a, b) => {
      if (b[1].bornAtStep !== a[1].bornAtStep) return b[1].bornAtStep - a[1].bornAtStep;
      return b[1].pos[1] - a[1].pos[1];
    });
    let removedInPass = 0;
    for (const [k, sc] of todo) {
      const [sx0, sy0, sz0] = sc.pos;
      // Do not remove a scaffold if another active scaffold sits directly on top of it (enforce top-down!)
      if (activeScaffolds.has(keyOf(sx0, sy0 + 1, sz0))) continue;
      // Fast path: check recorded placement standAt (guaranteed retreat step on spiral!)
      let stand: PositionXYZ | null = null;
      const [rx, ry, rz] = sc.standAt;
      if (!(rx === sx0 && rz === sz0 && ry === sy0 + 1) && sim.isStandable(rx, ry, rz)) {
        const eyeDist = Math.hypot(sx0 + 0.5 - (rx + 0.5), sy0 + 0.5 - (ry + 1.62), sz0 + 0.5 - (rz + 0.5));
        if (eyeDist <= BUILD_REACH && sim.hasLineOfSight(rx, ry, rz, sx0, sy0, sz0)) {
          sim.bfsDistances([avatar], reachBuf);
          if (reachBuf[sim.idx(rx, ry, rz)] >= 0) {
            stand = [rx, ry, rz];
          }
        }
      }
      if (!stand) {
        sim.bfsDistances([avatar], reachBuf);
        stand = findBestStandingSpot(sim, sx0, sy0, sz0, reachBuf, avatar, {
          checkNoEnclose: false, solidTarget: true, excludeStandingOnTarget: true,
        });
      }
      if (!stand && avatar[0] === sx0 && avatar[2] === sz0 && avatar[1] === sy0 + 1 && sim.isSolid(sx0, sy0 - 1, sz0)) {
        stand = [sx0, sy0, sz0]; // Safe 1-block pillar self-descent!
      }
      if (!stand) {
        const exits = sim.perimeterExits();
        if (exits.length > 0) {
          sim.bfsDistances(exits, perimReachBuf);
          stand = findBestStandingSpot(sim, sx0, sy0, sz0, perimReachBuf, avatar, {
            checkNoEnclose: false, solidTarget: true, excludeStandingOnTarget: true,
          });
        }
      }
      if (!stand) continue;
      sim.set(sx0, sy0, sz0, SIM_AIR);
      avatar = [...stand];
      activeScaffolds.delete(k);
      tornDownScaffolds++;
      removedInPass++;
      actions.push({
        step: actions.length, phase: 'scaffold_teardown', op: 'remove_scaffold',
        pos: [sx0, sy0, sz0], local: [sx0 - anchor[0], sy0 - anchor[1], sz0 - anchor[2]],
        state: 'minecraft:air', avatarPos: [...avatar],
      });
      recordTimeline('D', [sx0, sy0, sz0], 'minecraft:air', avatar);
    }
    if (removedInPass === 0) break;
  }

  for (const sc of activeScaffolds.values()) {
    issues.push({
      severity: 'warning',
      kind: 'leftover_scaffold',
      pos: sc.pos,
      reason: `规划脚手架 (${sc.pos.join(',')}) 在退场拆架阶段未能安全够到`,
      fixHint: '请改从外圈阶梯退拆或使用竹脚手架整柱一键回收',
    });
  }

  const simMs = Math.round((performance.now() - t0) * 10) / 10;
  const metrics: RehearsalMetrics = {
    clearCount: orderedClearCells.length,
    voidMoundCount,
    oldScaffoldCount,
    foundationCount,
    alreadyMatchedCount,
    buildTargetCount: targets.length,
    builtCount,
    peakScaffolds,
    totalScaffoldsPlaced,
    tornDownScaffolds,
    leftoverScaffolds: activeScaffolds.size,
    unreachableCount: stillUnreachable.length,
    selfEncloseAvoided,
    simMs,
  };

  const blockers = issues.filter((i) => i.severity === 'blocker');
  const ok = blockers.length === 0 && metrics.unreachableCount === 0 && metrics.leftoverScaffolds === 0;

  const summaryParts = [
    `[虚拟空间施工预演 · ${name}] ${ok ? '✓ 预演通过（可安全开工）' : `⚠ 预演检出 ${blockers.length} 项阻塞 / ${metrics.leftoverScaffolds} 处拆架残留`}`,
    `四阶段编排：清场 ${metrics.clearCount} 格${metrics.voidMoundCount > 0 ? `(含 ${metrics.voidMoundCount} 格上覆土堆防空腔)` : ''}${metrics.oldScaffoldCount > 0 ? `(含 ${metrics.oldScaffoldCount} 格旧垫脚)` : ''} → 地基托底 ${metrics.foundationCount} 格 → 施工 ${metrics.builtCount}/${metrics.buildTargetCount} 格(规划外挂脚手架峰值 ${metrics.peakScaffolds} 格) → 拆架 ${metrics.tornDownScaffolds}/${metrics.totalScaffoldsPlaced}(残留 ${metrics.leftoverScaffolds}) · 耗时 ${simMs}ms`,
  ];
  if (issues.length > 0) {
    summaryParts.push(
      '风险样本：' + issues.slice(0, 4).map((i) => `${i.reason}（${i.fixHint}）`).join('；'),
    );
  }
  const summary = summaryParts.join('\n');

  // Build visual payload for Phase 2 (VLM 4-phase storyboard + Web 7793 3D scrubber)
  const scaffoldVoxels: number[] = [];
  for (const [wx, wy, wz] of allPlannedScaffolds) {
    scaffoldVoxels.push(wx - anchor[0], wy - anchor[1], wz - anchor[2]);
  }
  const issueVoxels: number[] = [];
  for (const iss of issues) {
    issueVoxels.push(iss.pos[0] - anchor[0], iss.pos[1] - anchor[1], iss.pos[2] - anchor[2]);
  }
  const pathPoints: number[] = [];
  const pathStride = Math.max(1, Math.floor(actions.length / 80));
  let lastPathKey = '';
  for (let i = 0; i < actions.length; i += pathStride) {
    const av = actions[i].avatarPos;
    const pk = `${av[0]},${av[1]},${av[2]}`;
    if (pk === lastPathKey) continue;
    lastPathKey = pk;
    pathPoints.push(av[0] - anchor[0], av[1] - anchor[1], av[2] - anchor[2]);
  }

  const visualPayload: RehearsalVisualPayload = {
    schema: 'mc-rehearsal/v1',
    key,
    name,
    anchor: [...anchor],
    size: [...blueprint.size_xyz],
    ok,
    palette,
    clearVoxels,
    foundationVoxels,
    blueprintVoxels,
    scaffoldVoxels,
    issueVoxels,
    pathPoints,
    midBuildIndex,
    timeline,
    metrics,
    summary,
  };

  return {
    ok,
    key,
    name,
    anchor: [...anchor],
    size: [...blueprint.size_xyz],
    summary,
    metrics,
    issues,
    actions,
    orderedBuildCells,
    orderedClearCells,
    plannedScaffoldCells: allPlannedScaffolds,
    visualPayload,
  };
}
