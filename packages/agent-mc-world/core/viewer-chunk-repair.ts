/** Pure helpers for bounding, prioritizing, and validating viewer chunk-repair streaming. */

export const CHUNK_REPAIR_INTERVAL_MS = 400;
export const CLIENT_CHUNK_REQUEST_INTERVAL_MS = 1000;
export const MAX_CHUNKS_PER_REPAIR = 16;
export const MAX_CLIENT_MISSING_CHUNK_REQUEST = 16;

export interface ChunkOrigin {
  x: number;
  z: number;
}

export function isChunkInView(
  { x, z }: ChunkOrigin, centerChunkX: number, centerChunkZ: number, viewDistance: number,
): boolean {
  return Math.abs(x / 16 - centerChunkX) < viewDistance && Math.abs(z / 16 - centerChunkZ) < viewDistance;
}

export function expectedStreamedChunkCount(viewDistance: number): number {
  const radius = Math.max(0, Math.floor(viewDistance) - 1);
  const side = radius * 2 + 1;
  return side * side;
}

/**
 * Compute missing block-origin `{ x, z }` coordinates in increasing distance from `(centerChunkX, centerChunkZ)`.
 */
export function nearestMissingChunkCoords(
  centerChunkX: number,
  centerChunkZ: number,
  viewDistance: number,
  streamedChunks: ReadonlySet<string>,
  hasColumn: (chunkX: number, chunkZ: number) => boolean,
  limit = MAX_CHUNKS_PER_REPAIR,
): { expected: number; coords: ChunkOrigin[] } {
  const radius = Math.max(0, Math.floor(viewDistance) - 1);
  const expected = expectedStreamedChunkCount(viewDistance);
  const maxItems = Math.max(1, Math.floor(limit));
  const offsets: Array<{ dx: number; dz: number; distSq: number }> = [];
  for (let dx = -radius; dx <= radius; dx++) {
    for (let dz = -radius; dz <= radius; dz++) {
      offsets.push({ dx, dz, distSq: dx * dx + dz * dz });
    }
  }
  offsets.sort((a, b) => a.distSq - b.distSq || a.dx - b.dx || a.dz - b.dz);

  const coords: ChunkOrigin[] = [];
  for (const { dx, dz } of offsets) {
    const chunkX = centerChunkX + dx;
    const chunkZ = centerChunkZ + dz;
    const x = chunkX * 16;
    const z = chunkZ * 16;
    if (streamedChunks.has(`${x},${z}`)) continue;
    if (!hasColumn(chunkX, chunkZ)) continue;
    coords.push({ x, z });
    if (coords.length >= maxItems) break;
  }
  return { expected, coords };
}

/**
 * Validate and sort a browser `requestMissingChunks` payload within `viewDistance`.
 */
export function parseMissingChunkRequest(
  payload: unknown,
  centerChunkX: number,
  centerChunkZ: number,
  viewDistance: number,
  limit = MAX_CLIENT_MISSING_CHUNK_REQUEST,
): ChunkOrigin[] {
  const raw = payload && typeof payload === 'object' ? (payload as { chunks?: unknown }).chunks : undefined;
  if (!Array.isArray(raw) || raw.length > MAX_CLIENT_MISSING_CHUNK_REQUEST) return [];
  const maxDist = Math.max(1, Math.floor(viewDistance));
  const maxItems = Math.max(1, Math.floor(limit));
  const seen = new Set<string>();
  const valid: Array<{ x: number; z: number; distSq: number }> = [];

  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const { x, z } = item as { x?: unknown; z?: unknown };
    if (!Number.isSafeInteger(x) || !Number.isSafeInteger(z)) continue;
    const bx = x as number;
    const bz = z as number;
    if (bx % 16 !== 0 || bz % 16 !== 0 || !isChunkInView({ x: bx, z: bz }, centerChunkX, centerChunkZ, maxDist)) continue;
    const dx = bx / 16 - centerChunkX;
    const dz = bz / 16 - centerChunkZ;
    const key = `${bx},${bz}`;
    if (seen.has(key)) continue;
    seen.add(key);
    valid.push({ x: bx, z: bz, distSq: dx * dx + dz * dz });
  }

  valid.sort((a, b) => a.distSq - b.distSq || a.x - b.x || a.z - b.z);
  return valid.slice(0, maxItems).map(({ x, z }) => ({ x, z }));
}
