import type { Move, Movements } from 'mineflayer-pathfinder';
import { isClimbableNavigationBlock } from './navigation-fall.ts';

/** Non-solid blocks that clamp horizontal velocity or halt sprint momentum in Minecraft physics. */
const PARKOUR_DRAG_BLOCKS = new Set(['cobweb', 'sweet_berry_bush', 'powder_snow', 'honey_block']);

type ParkourSample = {
  physical: boolean;
  height: number;
  climbable?: boolean;
  name?: string;
};

function blocksParkourMomentum(block: ParkourSample | null | undefined): boolean {
  if (!block) return false;
  if (block.climbable === true) return true;
  return typeof block.name === 'string'
    && (isClimbableNavigationBlock(block.name) || PARKOUR_DRAG_BLOCKS.has(block.name));
}

/** Restrict native parkour to a one-cell gap between full, level landing surfaces
 * in 'gap' mode, and prune physically impossible parkour jumps through climbables
 * (vines/ladders/scaffolding) or drag blocks in both 'gap' and 'native' modes.
 */
export function installLevelGapJumps(movements: Movements, mode: 'gap' | 'native' = 'gap'): void {
  type Node = { x: number; y: number; z: number };
  type Internal = Movements & {
    getMoveParkourForward(node: Node, dir: { x: number; z: number }, neighbors: Move[]): void;
    getBlock(node: Node, dx: number, dy: number, dz: number): ParkourSample;
    __levelGapJumps?: boolean;
    __gapJumpMode?: 'gap' | 'native';
  };
  const m = movements as Internal;
  m.__gapJumpMode = mode;
  if (m.__levelGapJumps) return;
  m.__levelGapJumps = true;
  const native = m.getMoveParkourForward;
  m.getMoveParkourForward = function (node, direction, neighbors) {
    // Cannot sprint-jump out of a climbable or drag block (e.g. vine/cobweb).
    if (blocksParkourMomentum(this.getBlock(node, 0, 0, 0))
      || blocksParkourMomentum(this.getBlock(node, 0, 1, 0))) return;

    const candidates: Move[] = [];
    native.call(this, node, direction, candidates);
    if (candidates.length === 0) return;

    const isCorridorClear = (move: Move): boolean => {
      const dist = Math.abs(move.x - node.x) + Math.abs(move.z - node.z);
      const maxDy = move.y > node.y ? 2 : 1;
      for (let step = 1; step <= dist; step++) {
        const dx = direction.x * step;
        const dz = direction.z * step;
        for (let dy = 0; dy <= maxDy; dy++) {
          if (blocksParkourMomentum(this.getBlock(node, dx, dy, dz))) return false;
        }
      }
      return true;
    };

    if (this.__gapJumpMode === 'native') {
      for (const move of candidates) {
        if (isCorridorClear(move)) neighbors.push(move);
      }
      return;
    }

    const start = this.getBlock(node, 0, -1, 0);
    if (!start.physical || Math.abs(start.height - node.y) > 1e-6) return;
    for (const move of candidates) {
      if (move.y !== node.y || Math.abs(move.x - node.x) + Math.abs(move.z - node.z) !== 2) continue;
      if (!isCorridorClear(move)) continue;
      const end = this.getBlock(move, 0, -1, 0);
      if (end.physical && Math.abs(end.height - move.y) < 1e-6) neighbors.push(move);
    }
  };
}
