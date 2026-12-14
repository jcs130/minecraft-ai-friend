import type { MinecraftTaskDoneCheck } from './task-agent.ts';

/** Validate the entire ticket before dispatch. Dropping a clause would weaken the goal. */
export function validateMinecraftDoneChecks(input: unknown): MinecraftTaskDoneCheck[] {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > 8) throw new TypeError('doneChecks must be an array of at most 8 checks.');
  return Array.from(input, (raw: unknown, index): MinecraftTaskDoneCheck => {
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const check = raw as Record<string, unknown>;
      const { kind, item, count, at, radius, key, minCursor } = check;
      const only = (...keys: string[]) => Object.keys(check).every(k => k === 'kind' || keys.includes(k));
      const positive = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
      if (kind === 'inventory_at_least' && only('item','count') && typeof item === 'string'
          && item.trim().replace(/^minecraft:/u, '').trim() && positive(count))
        return { kind, item: item.trim(), count };
      if (kind === 'reach_position' && only('at','radius') && Array.isArray(at) && at.length === 3
          && Array.from(at).every(Number.isFinite)
          && (radius === undefined || (typeof radius === 'number' && Number.isFinite(radius) && radius > 0)))
        return { kind, at: [at[0],at[1],at[2]], ...(radius !== undefined ? { radius } : {}) };
      if (typeof key === 'string' && key.trim()) {
        if (kind === 'blueprint_complete' && only('key')) return { kind, key: key.trim() };
        if (kind === 'blueprint_progress' && only('key','minCursor') && (minCursor === undefined || positive(minCursor)))
          return { kind, key: key.trim(), ...(minCursor !== undefined ? { minCursor } : {}) };
      }
    }
    throw new TypeError(`Invalid doneChecks[${index}]. Supply one complete supported check with valid fields.`);
  });
}
