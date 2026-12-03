import { describe, expect, it } from 'vitest';
import {
  CHUNK_REPAIR_INTERVAL_MS,
  CLIENT_CHUNK_REQUEST_INTERVAL_MS,
  MAX_CHUNKS_PER_REPAIR,
  MAX_CLIENT_MISSING_CHUNK_REQUEST,
  expectedStreamedChunkCount,
  nearestMissingChunkCoords,
  parseMissingChunkRequest,
} from '../core/viewer-chunk-repair.ts';

describe('viewer chunk repair helpers', () => {
  it('computes dynamic expected chunk counts and orders nearest missing columns first', () => {
    expect(CHUNK_REPAIR_INTERVAL_MS).toBe(400);
    expect(CLIENT_CHUNK_REQUEST_INTERVAL_MS).toBe(1000);
    expect(MAX_CHUNKS_PER_REPAIR).toBe(16);
    expect(expectedStreamedChunkCount(3)).toBe(25);
    expect(expectedStreamedChunkCount(5)).toBe(81);

    const streamed = new Set(['-16,-16', '0,-16']);
    const loadedColumns = new Set(['-2,-1', '-1,-1', '0,-1', '-1,-2', '-1,0', '0,0', '2,2']);
    const { expected, coords } = nearestMissingChunkCoords(
      -1,
      -1,
      3,
      streamed,
      (cx, cz) => loadedColumns.has(`${cx},${cz}`),
      4,
    );

    expect(expected).toBe(25);
    expect(coords).toEqual([
      { x: -32, z: -16 },
      { x: -16, z: -32 },
      { x: -16, z: 0 },
      { x: 0, z: 0 },
    ]);
  });

  it('validates, deduplicates, bounds, and prioritizes requestMissingChunks payloads', () => {
    expect(MAX_CLIENT_MISSING_CHUNK_REQUEST).toBe(16);
    const parsed = parseMissingChunkRequest(
      {
        chunks: [
          { x: 15, z: 0 },          // non-multiple of 16 -> rejected
          { x: 160, z: 0 },         // out of range for viewDistance=5 -> rejected
          { x: NaN, z: 0 },         // invalid -> rejected
          { x: 32, z: 0 },
          { x: -16, z: 0 },
          { x: -16, z: 0 },         // duplicate -> ignored
          { x: 0, z: 16 },
        ],
      },
      0,
      0,
      5,
    );

    expect(parsed).toEqual([
      { x: -16, z: 0 },
      { x: 0, z: 16 },
      { x: 32, z: 0 },
    ]);
  });

  it('rejects oversized input before inspecting individual entries', () => {
    const chunks: Array<{ x: number; z: number }> = [];
    for (let dx = -4; dx <= 4; dx++) {
      for (let dz = -4; dz <= 4; dz++) {
        chunks.push({ x: dx * 16, z: dz * 16 });
      }
    }
    expect(parseMissingChunkRequest({ chunks }, 0, 0, 5)).toEqual([]);
    expect(parseMissingChunkRequest({ chunks: chunks.slice(0, 16) }, 0, 0, 5)).toHaveLength(16);
  });
});
