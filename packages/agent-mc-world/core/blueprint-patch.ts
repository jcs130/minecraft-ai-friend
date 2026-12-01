import { encodeBlueprint } from './blueprint-book.ts';
import { acceptBlueprint, renderBlueprintFailures, type BlueprintPlan } from './blueprint-plan.ts';
import {
  canonicalizeBlockState, type NormalizedBlueprint, type VoxelMetrics,
} from './blueprint.ts';

export const BLUEPRINT_CELL_INSPECT_LIMIT = 24;
export const BLUEPRINT_PATCH_LIMIT = 256;
export const BLUEPRINT_CELL_STATE_LIMIT = 512;
export type BlueprintCellPosition = readonly [x: number, y: number, z: number];

export interface BlueprintCellEdit {
  at: BlueprintCellPosition;
  from: string;
  to: string;
}

export function isBlueprintCellPosition(value: unknown): value is BlueprintCellPosition {
  return Array.isArray(value) && value.length === 3
    && [value[0], value[1], value[2]].every(coordinate => Number.isSafeInteger(coordinate) && coordinate >= 0);
}

function blueprintCell(base: NormalizedBlueprint, at: unknown): string | undefined {
  if (!isBlueprintCellPosition(at)) return;
  const [x, y, z] = at;
  return base.layers[y]?.[z]?.[x];
}

function locationText(at: unknown, size: readonly number[]): string {
  return `局部坐标 ${JSON.stringify(at)} 必须是图内的 [x,y,z] 整数，图纸尺寸 ${size.join('×')}`;
}

export function readBlueprintCellStates(base: NormalizedBlueprint, cells: readonly BlueprintCellPosition[]):
  { ok: true; cells: { at: BlueprintCellPosition; state: string }[] } | { ok: false; error: string } {
  if (!Array.isArray(cells) || cells.length < 1 || cells.length > BLUEPRINT_CELL_INSPECT_LIMIT) {
    return { ok: false, error: `一次查看 1–${BLUEPRINT_CELL_INSPECT_LIMIT} 个局部格` };
  }
  const result: { at: BlueprintCellPosition; state: string }[] = [];
  for (const at of cells) {
    const state = blueprintCell(base, at);
    if (state === undefined) return { ok: false, error: locationText(at, base.size_xyz) };
    result.push({ at: [at[0], at[1], at[2]], state });
  }
  return { ok: true, cells: result };
}

/** Edit a validated copy of the current design. Unlisted cells keep their exact prior state. */
export function prepareBlueprintPatch(base: NormalizedBlueprint, edits: readonly BlueprintCellEdit[]):
  { ok: true; blueprint: NormalizedBlueprint; plan: BlueprintPlan; metrics: VoxelMetrics; changedCells: number }
    | { ok: false; error: string } {
  if (!Array.isArray(edits) || edits.length < 1 || edits.length > BLUEPRINT_PATCH_LIMIT) {
    return { ok: false, error: `一次修订 1–${BLUEPRINT_PATCH_LIMIT} 个局部格` };
  }
  const pending = new Map<string, { at: BlueprintCellPosition; state: string }>();
  for (const edit of edits) {
    const at = edit?.at;
    const previous = blueprintCell(base, at);
    if (previous === undefined) return { ok: false, error: locationText(at, base.size_xyz) };
    const key = at.join(',');
    if (pending.has(key)) return { ok: false, error: `修订重复填写同一个局部格 [${key}]` };
    if ([edit.from, edit.to].some(state =>
      typeof state !== 'string' || state.length === 0 || state.length > BLUEPRINT_CELL_STATE_LIMIT)) {
      return { ok: false, error: `[${key}] 的 from 与 to 需要完整 Java 方块状态串` };
    }
    try {
      const expected = canonicalizeBlockState(edit.from, `[${key}].from`);
      if (expected !== previous) {
        return { ok: false, error: `[${key}] 在原图里是 ${previous}，与 from 不一致。请重新查看图纸` };
      }
      const state = canonicalizeBlockState(edit.to, `[${key}].to`);
      pending.set(key, { at, state });
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  const revised: NormalizedBlueprint = {
    ...base,
    layers: base.layers.map(layer => layer.map(row => [...row])),
  };
  let changedCells = 0;
  for (const { at: [x, y, z], state } of pending.values()) {
    if (revised.layers[y]![z]![x] === state) continue;
    revised.layers[y]![z]![x] = state;
    changedCells++;
  }
  if (changedCells === 0) return { ok: false, error: '修订没有改变任何格' };

  const accepted = acceptBlueprint(encodeBlueprint(revised));
  if (!accepted.ok || !accepted.blueprint || !accepted.plan || !accepted.metrics) {
    return { ok: false, error: renderBlueprintFailures(accepted.failures) };
  }
  if (accepted.repair.applied) {
    return { ok: false, error: '修订需要完整方块属性，编译器不会补写图纸。'
      + accepted.repair.actions.map(action => action.message).join('、') };
  }
  return {
    ok: true, blueprint: accepted.blueprint, plan: accepted.plan, metrics: accepted.metrics, changedCells,
  };
}
