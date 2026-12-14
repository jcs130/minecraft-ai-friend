/** A single contemporaneous sample. Hosts must discard it on a move, death or handoff.
 * A ladder's last observed rung is not necessarily its end or a safe stopping place. */
export type VerticalCell = readonly [number, number, number];
export interface VerticalSegment {
  bottomRung: VerticalCell;
  topRung: VerticalCell;
  rungCount: number;
  facing: 'north' | 'east' | 'south' | 'west';
  bottomEndObserved: boolean;
  topEndObserved: boolean;
  /** True only if every rung was observed, dry, continuous and facing the same way. */
  dry?: boolean;
  /** Clear, supported feet cells immediately beside the rungs. Never the ladder itself. */
  bottomLanding?: VerticalCell;
  topLanding?: VerticalCell;
}
export interface VerticalRouteFrame {
  origin: VerticalCell;
  segment: VerticalSegment;
  /** Body capability for a continuous, no-terrain-change traversal, zero if unsupported. */
  maxSpan: number;
}
export type VerticalRoute =
  | { stage: 'stop'; reason: 'invalid_survey' | 'unverified_column' | 'no_landing' |
      'between_landings' | 'outside_capability' }
  | { stage: 'approach'; at: VerticalCell }
  | { stage: 'traverse'; from: VerticalCell; via: VerticalCell; at: VerticalCell };

function cell(p: VerticalCell): boolean {
  return Array.isArray(p) && p.length === 3 && p.every(n => Number.isSafeInteger(n) && Math.abs(n) <= 30_000_000);
}

function adjacent(feet: VerticalCell, rung: VerticalCell): boolean {
  return cell(feet) && feet[1] === rung[1] &&
    Math.abs(feet[0] - rung[0]) + Math.abs(feet[2] - rung[2]) === 1;
}

/** Return just the next leg. Survey again *from* the landing before crossing.
 * A long ladder without intermediate platforms cannot be divided into mid-air stops.
 * The driver must replay the geometry checks before starting and verify its own final feet. */
export function evaluateVerticalRoute({ origin, segment: s, maxSpan }: VerticalRouteFrame): VerticalRoute {
  if (!s || !cell(origin) || !cell(s.bottomRung) || !cell(s.topRung) ||
      !['north', 'east', 'south', 'west'].includes(s.facing) ||
      s.bottomRung[0] !== s.topRung[0] || s.bottomRung[2] !== s.topRung[2] ||
      s.rungCount < 4 || s.rungCount !== s.topRung[1] - s.bottomRung[1] + 1)
    return { stage: 'stop', reason: 'invalid_survey' };
  if (s.bottomEndObserved !== true || s.topEndObserved !== true || s.dry !== true)
    return { stage: 'stop', reason: 'unverified_column' };
  const {bottomLanding: low, topLanding: high} = s;
  if (!low || !high || !adjacent(low, s.bottomRung) || !adjacent(high, s.topRung))
    return { stage: 'stop', reason: 'no_landing' };
  if (!Number.isSafeInteger(maxSpan) || maxSpan < s.rungCount - 1)
    return { stage: 'stop', reason: 'outside_capability' };
  const down = origin[1] === high[1];
  if (!down && origin[1] !== low[1]) return { stage: 'stop', reason: 'between_landings' };
  const from = down ? high : low;
  if (origin[0] !== from[0] || origin[2] !== from[2]) return { stage: 'approach', at: from };
  return { stage: 'traverse', from, via: down ? s.topRung : s.bottomRung, at: down ? low : high };
}
