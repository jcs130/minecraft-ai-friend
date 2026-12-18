import type { Bot } from 'mineflayer';
import type { Cell } from './geometry.ts';
import { NEIGHBORS6, blockAtCell, cellKeyOf } from './cell-facts.ts';
import { captureTemporaryScaffoldScope } from './temporary-scaffold.ts';
import { SkillBlocked } from './skill-context.ts';

// Short-lived navigation evidence, never a record of a failed block click.
const MAX_TARGETS = 64;
const WINDOW_MS = 60_000;
type Failure = {
  current: () => boolean;
  terrain: string;
  until: number;
  failures: number;
  stances: Map<string, { feet: Cell; terrain: string }>;
};
const byBot = new WeakMap<Bot, Map<string, Failure>>();

export class PlacementRouteBlocked extends SkillBlocked {
  constructor(reason: string, readonly canReplan: boolean, code: SkillBlocked['code'] = 'route-obstructed') {
    super(reason, [], 'local', code);
  }
}

/** Local geometry is used only to invalidate a prior route, never to disclose hidden blocks. */
export function approachTerrain(bot: Bot, cell: Cell): string {
  const cells = [cell, ...NEIGHBORS6.map(([dx, dy, dz]) => ({ x: cell.x + dx, y: cell.y + dy, z: cell.z + dz }))];
  return JSON.stringify(cells.map(at => {
    const b = blockAtCell(bot, at);
    return b ? [b.name, b.stateId] : null;
  }));
}

/** Share failed walk endpoints between manual builds and blueprint steps on the same body.
 * A failure excludes only the attempted endpoint. Recompute reach and sight on every call.
 * The first failure starts a finite window; further unsuccessful probes cannot extend it. */
export function placementApproach(bot: Bot, target: Cell, material: string) {
  const key = cellKeyOf(target) + ':' + material.replace(/^minecraft:/u, '');
  const recent = byBot.get(bot) ?? new Map<string, Failure>();
  const now = Date.now();
  const terrain = approachTerrain(bot, target);
  let previous = recent.get(key);
  if (previous && (previous.until <= now || !previous.current() || previous.terrain !== terrain)) {
    recent.delete(key);
    previous = undefined;
  }
  const current = captureTemporaryScaffoldScope(bot);
  const entry: Failure = previous ?? { current, terrain, until: now + WINDOW_MS, failures: 0, stances: new Map() };
  for (const [k, s] of entry.stances) {
    if (s.terrain !== approachTerrain(bot, s.feet)) entry.stances.delete(k);
  }
  return {
    retry: entry.failures > 0,
    excluded: (at: Cell) => entry.stances.has(cellKeyOf(at)),
    failed(at?: Cell): boolean {
      if (!current() || entry.until <= Date.now() || terrain !== approachTerrain(bot, target)) return false;
      if (at && entry.stances.size < 8) {
        const feet = { x: at.x, y: at.y, z: at.z };
        entry.stances.set(cellKeyOf(feet), { feet, terrain: approachTerrain(bot, feet) });
      }
      entry.failures++;
      recent.delete(key);
      recent.set(key, entry);
      if (recent.size > MAX_TARGETS) recent.delete(recent.keys().next().value!);
      byBot.set(bot, recent);
      return entry.failures <= 2;
    },
    clear() {
      if (current() && recent.get(key) === entry) recent.delete(key);
    },
  };
}
