import { createHash } from 'node:crypto';
import type { BodyPerformanceReading } from '../src/contracts/host.ts';

const TRAVEL_SKILLS = new Set(['goto', 'find', 'follow', 'ride', 'transit']);

export function readBodyPerformance(input: {
  now: number;
  scope: readonly unknown[];
  horizontalVelocity: number;
  navigating: boolean;
  riding: boolean;
  needsAttention: boolean;
  running?: { id: number; skill?: string } | null;
  waiting: number;
}): BodyPerformanceReading {
  let mode: BodyPerformanceReading['mode'] = 'busy';
  if (!input.needsAttention && Number.isFinite(input.horizontalVelocity)) {
    const moving = input.horizontalVelocity > 0.03;
    if (input.running && moving && (input.navigating || input.riding) && TRAVEL_SKILLS.has(input.running.skill ?? '')) {
      mode = 'travel';
    } else if (!input.running && !input.waiting && !moving && !input.navigating && !input.riding) {
      mode = 'idle';
    }
  }
  const scopeId = createHash('sha256').update(JSON.stringify(input.scope)).digest('hex').slice(0, 24);
  return { mode, observedAt: input.now, scopeId, activityId: `${scopeId}:${input.running?.id ?? mode}` };
}
