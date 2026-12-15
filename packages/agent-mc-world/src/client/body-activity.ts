import { createHash } from 'node:crypto';
import type { WorldRequestFacts } from '../contracts/host.ts';
import { healthLimit } from '../../core/entity-max-health.ts';
import { operationObservation } from '../../core/operation-experience.ts';
import type { BodyAdapter, BodyIdentity } from './body-contract.ts';

/** Activity-only heartbeats cannot make a stale inventory, pose or perception current. */
export function nativeActivity(adapter: BodyAdapter, id: BodyIdentity, scopeId: string, pending: boolean, asOf?: number)
  : WorldRequestFacts['performanceActivity'] {
  try {
    if (!adapter.activitySample || adapter.lifecycle() !== 'ready' || !id.generation?.trim()
      || !id.world.worldKey?.trim() || id.world.worldKey === '*') return;
    const row = adapter.activitySample();
    // Synchronous adapters may timestamp the reading inside activitySample().
    // Even one clock tick between entry and sampling used to lose the wake.
    const now = asOf ?? Date.now();
    if (!row || row.worldKey !== id.world.worldKey || row.generation !== id.generation
      || !Number.isSafeInteger(row.observedAt) || row.observedAt > now || now - row.observedAt > 10_000
      || typeof row.workPending !== 'boolean') return;
    const mode = pending || row.workPending ? 'busy' : 'idle';
    return { observedAt: row.observedAt, scopeId, activityId: scopeId + ':' + mode, mode };
  } catch { return; }
}

/** Derive from a timestamped sample. Reading the current view must never renew it. */
export function bodyActivity(facts: WorldRequestFacts | null, pending: boolean, nativePending?: boolean, maxHealth?: number | null)
  : Pick<WorldRequestFacts, 'decisionStability' | 'performanceActivity'> {
  const o = operationObservation(facts?.experience?.observation);
  if (!o || !facts?.decisionBoundary) return {};
  const observedAt = Date.parse(o.at);
  const scopeId = createHash('sha256').update(facts.decisionBoundary).digest('hex');
  const reading: ReturnType<typeof bodyActivity> = {
    decisionStability: {
      sampledAtMs: observedAt, identity: scopeId, dimension: o.dimension,
      position: o.position ? [o.position.x, o.position.y, o.position.z] : null,
      health: o.health, maxHealth: healthLimit(o.health, maxHealth), food: o.food, guards: { pending, nativePending: nativePending ?? null },
    },
  };
  if (pending || typeof nativePending === 'boolean') {
    const mode = pending || nativePending ? 'busy' : 'idle';
    reading.performanceActivity = { observedAt, scopeId, activityId: scopeId + ':' + mode, mode };
  }
  return reading;
}
