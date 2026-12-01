import type { Bot } from 'mineflayer';
import { cellKeyOf, dimensionOf } from './cell-facts.ts';
import type { Cell } from './geometry.ts';
import { readWorldIdentity } from './world-scope.ts';

const BACKOFF_MS = 60_000;
const MAX_CELLS = 256;
type Miss = { block: string; until: number };
const backoffs = new WeakMap<Bot, { scope: string; cells: Map<string, Miss> }>();

function currentScope(bot: Bot): string {
  return readWorldIdentity(bot).key ?? dimensionOf(bot);
}

function currentBackoff(bot: Bot): Map<string, Miss> | undefined {
  const entry = backoffs.get(bot);
  if (!entry) return undefined;
  if (entry.scope === currentScope(bot)) return entry.cells;
  backoffs.delete(bot);
  return undefined;
}

/** Only route searches consume this evidence; explicit building can still retry. */
export function recordPathSupportMiss(bot: Bot, cell: Cell, block: string, now = Date.now()): void {
  const cells = currentBackoff(bot) ?? new Map<string, Miss>();
  backoffs.set(bot, { scope: currentScope(bot), cells });
  const key = cellKeyOf(cell);
  cells.delete(key);
  cells.set(key, { block, until: now + BACKOFF_MS });
  if (cells.size > MAX_CELLS) cells.delete(cells.keys().next().value!);
}

export function clearPathSupportMiss(bot: Bot, cell: Cell): void {
  currentBackoff(bot)?.delete(cellKeyOf(cell));
}

export function pathSupportBackoffs(bot: Bot | undefined, now: number): ReadonlyMap<string, Miss> | undefined {
  const cells = bot && currentBackoff(bot);
  if (!cells?.size) return undefined;
  // All entries have the same lifetime and are inserted newest-last.
  for (const [key, miss] of cells) {
    if (miss.until > now) break;
    cells.delete(key);
  }
  return cells.size ? cells : undefined;
}
