import { setImmediate } from 'node:timers/promises';
import { isAirState, isStructureVoidState, normalizeBlockName, type PositionXYZ } from './blueprint.ts';
import { blueprintStepStateMatches, type BlueprintStep } from './blueprint-plan.ts';
import { placementGeometryMatches } from './block-orientation.ts';
import type { BlueprintDesign } from './blueprint-book.ts';

/** Viewer-only comparison. YZX, one character per cell. Never transmit raw world blocks.
 * + matches, - missing, ! mismatch, x occupied required air, ~ occupied unconstrained
 * space, ? unknown, . empty. Companion cells have markers but cost no material. */
export async function liveBlueprintDiff(
  design: Pick<BlueprintDesign, 'blueprint' | 'plan' | 'key' | 'name'>, anchor: PositionXYZ,
  read: (x: number, y: number, z: number) => string | null, current: () => boolean,
) {
  const { blueprint, plan } = design;
  const [sx, sy, sz] = blueprint.size_xyz;
  if (Math.max(sx, sy, sz) > 128 || sx * sy * sz > 65536 || !current()) return null;
  const offset = (x: number, y: number, z: number) => (y * sz + z) * sx + x;
  const steps = new Map<number, BlueprintStep>();
  for (const step of plan.steps) {
    for (let z = step.from[2]; z <= step.to[2]; z++)
      for (let x = step.from[0]; x <= step.to[0]; x++) steps.set(offset(x, step.y, z), step);
  }
  const companions = new Map(plan.checks.map(c => [offset(...c.pos), c.state]));
  const layers: string[] = [];
  let matched = 0, scanned = 0;
  for (let y = 0; y < sy; y++) {
    let cells = '';
    for (let z = 0; z < sz; z++) for (let x = 0; x < sx; x++) {
      if (++scanned % 256 === 0) {
        await setImmediate();
        if (!current()) return null;
      }
      const index = offset(x, y, z), step = steps.get(index), child = companions.get(index);
      const expected = blueprint.layers[y][z][x];
      const raw = read(anchor[0]+x, anchor[1]+y, anchor[2]+z);
      if (raw === null) { cells += '?'; continue; }
      const actual = normalizeBlockName(raw);
      if (step || child) {
        const ok = step ? blueprintStepStateMatches(step, actual) : placementGeometryMatches(child!, actual);
        if (ok && step) matched++;
        cells += ok ? '+' : isAirState(actual) ? '-' : '!';
      } else if (isStructureVoidState(expected)) cells += isAirState(actual) ? '.' : '~';
      else if (isAirState(expected)) cells += isAirState(actual) ? '.' : 'x';
      else cells += '?';
    }
    layers.push(cells);
  }
  return current() ? { key: design.key, name: design.name || design.key, anchor, size: blueprint.size_xyz,
    matched, total: plan.placeCells, layers } : null;
}
