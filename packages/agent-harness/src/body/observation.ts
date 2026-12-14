import { operationObservation, type OperationObservation } from 'agent-mc-world/client';
import type { BodyIdentity } from './types.ts';

/** Synchronous projection only. A missing native work bit or a dimension type
 * without a level key must never be interpreted as idle. */
export function workSample(id: BodyIdentity | null, observedAt: number, workPending: unknown, now: Date) {
  const worldKey = id?.world.worldKey, generation = id?.generation;
  if (typeof worldKey !== 'string' || !worldKey.trim() || worldKey.trim() === '*'
      || typeof generation !== 'string' || !generation.trim() || generation.trim() === '*'
      || typeof workPending !== 'boolean' || !Number.isSafeInteger(observedAt)
      || observedAt > now.getTime() || now.getTime() - observedAt > 10_000) return null;
  return { observedAt, workPending, worldKey, generation };
}

/** Use the same freshness and value checks as the core verifier. Receipt time cannot renew old data. */
export function observation(timestamp: unknown, now: Date, fields: Partial<Omit<OperationObservation, 'at'>> = {}) {
  const ms = typeof timestamp === 'number' ? timestamp : typeof timestamp === 'string' ? Date.parse(timestamp) : NaN;
  const sampledAt = Number.isFinite(new Date(ms).getTime()) ? new Date(ms).toISOString() : '';
  const current = operationObservation({
    dimension: null, position: null, health: null, food: null, inventory: null, ...fields, at: sampledAt,
  }, now.getTime());
  // A partial or malformed bag cannot establish absence, even when some item counts were valid.
  if (current && fields.inventory && (Array.isArray(fields.inventory) || typeof fields.inventory !== 'object' ||
    Object.keys(current.inventory ?? {}).length !== Object.keys(fields.inventory).length)) current.inventory = null;
  return { sampledAt, current };
}
