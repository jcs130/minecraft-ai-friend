/** Canonical spatial and identity contracts shared across P0-A memory/projects, P1 modular building/reviews, and P2 3D scene graph/loop guards. */
import { createHash } from 'node:crypto';

export type BlockPos = readonly [number, number, number];

export interface BBox3D {
  min: [number, number, number];
  max: [number, number, number];
}

export type Cardinal = 'north' | 'south' | 'east' | 'west';

export interface AnchorPose {
  pos: [number, number, number];
  facing?: Cardinal;
}

export interface WorldScopeRef {
  realm: string;
  worldKey: string | null;
  dimension: string;
}

export type OwnershipKind = 'self' | 'other_player' | 'shared' | 'vanilla' | 'protected' | 'unknown';

export interface EpistemicEnvelope {
  schema: string;
  observedAt: string;
  world: WorldScopeRef;
  source: string;
  verified: boolean;
}

export type SpatialIdPrefix = 'site' | 'struct' | 'proj' | 'zone' | 'room' | 'fix' | 'rev';

export function stablePrefixedId(prefix: SpatialIdPrefix, parts: readonly string[]): string {
  const digest = createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 12);
  return `${prefix}_${digest}`;
}

export function bboxFromAnchorSize(anchor: BlockPos, size: BlockPos): BBox3D {
  const dx = Math.max(0, Math.floor(size[0]) - 1);
  const dy = Math.max(0, Math.floor(size[1]) - 1);
  const dz = Math.max(0, Math.floor(size[2]) - 1);
  const minX = Math.floor(anchor[0]);
  const minY = Math.floor(anchor[1]);
  const minZ = Math.floor(anchor[2]);
  return {
    min: [minX, minY, minZ],
    max: [minX + dx, minY + dy, minZ + dz],
  };
}

export function bboxCenter(box: BBox3D): [number, number, number] {
  return [
    Math.floor((box.min[0] + box.max[0]) / 2),
    Math.floor((box.min[1] + box.max[1]) / 2),
    Math.floor((box.min[2] + box.max[2]) / 2),
  ];
}

export function bboxContains(box: BBox3D, pos: BlockPos): boolean {
  const x = Math.floor(pos[0]);
  const y = Math.floor(pos[1]);
  const z = Math.floor(pos[2]);
  return x >= box.min[0] && x <= box.max[0]
    && y >= box.min[1] && y <= box.max[1]
    && z >= box.min[2] && z <= box.max[2];
}

export function bboxIntersects(a: BBox3D, b: BBox3D): boolean {
  return a.min[0] <= b.max[0] && a.max[0] >= b.min[0]
    && a.min[1] <= b.max[1] && a.max[1] >= b.min[1]
    && a.min[2] <= b.max[2] && a.max[2] >= b.min[2];
}

export function bboxExpand(box: BBox3D, pad: number): BBox3D {
  const p = Math.max(0, Math.floor(pad));
  return {
    min: [box.min[0] - p, box.min[1] - p, box.min[2] - p],
    max: [box.max[0] + p, box.max[1] + p, box.max[2] + p],
  };
}
