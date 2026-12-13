import { isAnyBoatEntityName } from './boat-entities.ts';
import { createHash } from 'node:crypto';
import type { BodyPerformanceReading } from '../src/contracts/host.ts';

const TRAVEL_SKILLS = new Set(['goto', 'find', 'follow', 'ride', 'transit']);

export function readBodyPerformance(input: {
  now: number;
  scope: readonly unknown[];
  horizontalVelocity: number;
  navigating: boolean;
  riding: boolean;
  vehicle?: { id: number; name?: string; isValid?: boolean;
    position: { x: number; y: number; z: number } } | null;
  needsAttention: boolean;
  playerCursor?: BodyPerformanceReading['inventoryRecovery'];
  running?: { id: number; skill?: string } | null;
  waiting: number;
}): BodyPerformanceReading {
  let mode: BodyPerformanceReading['mode'] = 'busy';
  if (!input.needsAttention && !input.playerCursor && Number.isFinite(input.horizontalVelocity)) {
    const moving = input.horizontalVelocity > 0.03;
    if (input.running && moving && (input.navigating || input.riding) && TRAVEL_SKILLS.has(input.running.skill ?? '')) {
      mode = 'travel';
    } else if (!input.running && !input.waiting && !moving && !input.navigating && !input.riding) {
      mode = 'idle';
    }
  }
  const scopeId = createHash('sha256').update(JSON.stringify(input.scope)).digest('hex').slice(0, 24);
  const reading: BodyPerformanceReading = { mode, observedAt: input.now, scopeId, activityId: `${scopeId}:${input.running?.id ?? mode}` };
  if (input.playerCursor && !input.needsAttention && !input.running && !input.waiting
    && !input.navigating && !input.riding && Number.isFinite(input.horizontalVelocity) && input.horizontalVelocity <= 0.03) {
    reading.inventoryRecovery = { ...input.playerCursor };
  }
  // A passenger's velocity may remain stale after mounting. Hosts measure hull
  // displacement over the entire quiet window. Never turn this into idle animation.
  const hull = input.vehicle;
  if (input.riding && !input.needsAttention && !input.running && !input.waiting && !input.navigating
    && Number.isFinite(input.horizontalVelocity) && hull?.position && hull.isValid !== false
    && isAnyBoatEntityName(hull.name) && Number.isSafeInteger(hull.id) && hull.id >= 0) {
    const { x, y, z } = hull.position;
    if ([x, y, z].every(Number.isFinite)) {
      reading.parkedBoatId = hull.id;
      reading.parkedBoatPosition = { x, y, z };
    }
  }
  return reading;
}
