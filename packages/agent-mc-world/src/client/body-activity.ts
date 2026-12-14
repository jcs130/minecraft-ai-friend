import { createHash } from 'node:crypto';
import type { WorldRequestFacts } from '../contracts/host.ts';
import { operationObservation } from '../../core/operation-experience.ts';

/** Derive from a timestamped sample. Reading the current view must never renew it. */
export function bodyActivity(facts: WorldRequestFacts | null, pending: boolean, nativePending?: boolean)
  : Pick<WorldRequestFacts, 'decisionStability' | 'performanceActivity'> {
  const o = operationObservation(facts?.experience?.observation);
  if (!o || !facts?.decisionBoundary) return {};
  const observedAt = Date.parse(o.at);
  const scopeId = createHash('sha256').update(facts.decisionBoundary).digest('hex');
  const reading: ReturnType<typeof bodyActivity> = {
    decisionStability: {
      sampledAtMs: observedAt, identity: scopeId, dimension: o.dimension,
      position: o.position ? [o.position.x, o.position.y, o.position.z] : null,
      health: o.health, food: o.food, guards: { pending, nativePending: nativePending ?? null },
    },
  };
  if (pending || typeof nativePending === 'boolean') {
    const mode = pending || nativePending ? 'busy' : 'idle';
    reading.performanceActivity = { observedAt, scopeId, activityId: scopeId + ':' + mode, mode };
  }
  return reading;
}
