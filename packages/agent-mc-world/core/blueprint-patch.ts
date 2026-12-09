import { encodeBlueprint } from './blueprint-book.ts';
import { acceptBlueprint, renderBlueprintFailures, type BlueprintPlan } from './blueprint-plan.ts';
import { completeBlockStateDefaults } from './blueprint-registry.ts';
import {
  blockIdOf, canonicalizeBlockState, formatBlockState, parseBlockState,
  type NormalizedBlueprint, type VoxelMetrics,
} from './blueprint.ts';

export const BLUEPRINT_CELL_INSPECT_LIMIT = 24;
export const BLUEPRINT_PATCH_LIMIT = 256;
export const BLUEPRINT_REPLACE_LIMIT = 16;
export const BLUEPRINT_CELL_STATE_LIMIT = 512;
export type BlueprintCellPosition = readonly [x: number, y: number, z: number];

export interface BlueprintCellEdit {
  at: BlueprintCellPosition;
  from: string;
  to: string;
}

export interface BlueprintMaterialReplacement {
  from: string;
  to: string;
  y_min?: number;
  y_max?: number;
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

function normalizeMaterialStateArg(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return trimmed;
  const bracket = trimmed.indexOf('[');
  const head = bracket >= 0 ? trimmed.slice(0, bracket) : trimmed;
  const tail = bracket >= 0 ? trimmed.slice(bracket) : '';
  return head.includes(':') ? `${head}${tail}` : `minecraft:${head}${tail}`;
}

/** 判断两种建材是否属于同一结构族（如各类木板互换、圆石/圆石墙/石砖等同类石材互换），用于中途缺料续建时自动保护已建下层。 */
export function sameBuildingMaterialFamily(fromRaw: string, toRaw: string): boolean {
  const norm = (s: string) => blockIdOf(normalizeMaterialStateArg(s)).replace(/^minecraft:/u, '');
  const a = norm(fromRaw);
  const b = norm(toRaw);
  if (!a || !b || a === b) return false;
  for (const suffix of ['_planks', '_log', '_wood', '_stairs', '_slab', '_fence', '_wall', '_bricks', '_concrete', '_terracotta', '_glass', '_glass_pane']) {
    if (a.endsWith(suffix) && b.endsWith(suffix)) return true;
  }
  const stoneBase = (id: string): string => id
    .replace(/_(wall|stairs|slab)$/u, '')
    .replace(/_brick$/u, '_bricks');
  const stoneSet = new Set([
    'cobblestone', 'mossy_cobblestone', 'stone', 'stone_bricks', 'mossy_stone_bricks', 'cracked_stone_bricks',
    'andesite', 'polished_andesite', 'diorite', 'polished_diorite', 'granite', 'polished_granite',
    'deepslate', 'cobbled_deepslate', 'deepslate_bricks', 'deepslate_tiles', 'polished_deepslate',
    'smooth_stone', 'sandstone', 'smooth_sandstone', 'cut_sandstone', 'bricks', 'mud_bricks', 'blackstone',
    'polished_blackstone', 'polished_blackstone_bricks',
  ]);
  if (stoneSet.has(stoneBase(a)) && stoneSet.has(stoneBase(b))) return true;
  const woodBase = (id: string): boolean => /_(planks|log|wood|fence|slab|stairs|trapdoor)$/u.test(id);
  const woodPrefix = (id: string): string => id.replace(/_(planks|log|wood|fence|slab|stairs|trapdoor)$/u, '');
  return woodBase(a) && woodBase(b) && woodPrefix(a) === woodPrefix(b);
}

/**
 * 批量按材质替换蓝图中的方块（如 white_wool → spruce_planks 或 oak_stairs → spruce_stairs），
 * 自动保留目标方块兼容的属性（如朝向/上下半格/轴向）并完整重编译校验。
 */
export function prepareBlueprintMaterialReplace(
  base: NormalizedBlueprint,
  replacements: readonly BlueprintMaterialReplacement[],
  options?: { skipCell?: (x: number, y: number, z: number, fromId: string) => boolean },
): {
  ok: true;
  blueprint: NormalizedBlueprint;
  plan: BlueprintPlan;
  metrics: VoxelMetrics;
  changedCells: number;
  preservedCells: number;
  appliedSummary: string[];
} | { ok: false; error: string } {
  if (!Array.isArray(replacements) || replacements.length < 1 || replacements.length > BLUEPRINT_REPLACE_LIMIT) {
    return { ok: false, error: `一次换料支持 1–${BLUEPRINT_REPLACE_LIMIT} 条规则` };
  }
  const rules: Array<{
    fromId: string;
    fromProps: Record<string, string>;
    toId: string;
    toDefaults: Record<string, string>;
    toExplicitProps: Record<string, string>;
    yMin: number;
    yMax: number;
    label: string;
    count: number;
  }> = [];
  const maxY = base.size_xyz[1] - 1;
  for (const [idx, rule] of replacements.entries()) {
    const rawFrom = typeof rule?.from === 'string' ? normalizeMaterialStateArg(rule.from) : '';
    const rawTo = typeof rule?.to === 'string' ? normalizeMaterialStateArg(rule.to) : '';
    if (!rawFrom || !rawTo || rawFrom.length > BLUEPRINT_CELL_STATE_LIMIT || rawTo.length > BLUEPRINT_CELL_STATE_LIMIT) {
      return { ok: false, error: `replacements[${idx}] 需要有效的方块英文 id（from 与 to）` };
    }
    try {
      const parsedFrom = parseBlockState(rawFrom, `replacements[${idx}].from`);
      const parsedTo = parseBlockState(rawTo, `replacements[${idx}].to`);
      const completed = completeBlockStateDefaults(formatBlockState({ id: parsedTo.id, properties: {} }), `replacements[${idx}].to`);
      const toDefaults = parseBlockState(completed.state, `replacements[${idx}].to`).properties;
      const yMin = rule.y_min === undefined ? 0 : Math.max(0, rule.y_min);
      const yMax = rule.y_max === undefined ? maxY : Math.min(maxY, rule.y_max);
      if (yMin > yMax) return { ok: false, error: `replacements[${idx}] 的 y_min(${yMin}) 不能大于 y_max(${yMax})` };
      rules.push({
        fromId: parsedFrom.id,
        fromProps: parsedFrom.properties,
        toId: parsedTo.id,
        toDefaults,
        toExplicitProps: parsedTo.properties,
        yMin,
        yMax,
        label: `${parsedFrom.id.replace(/^minecraft:/, '')}→${parsedTo.id.replace(/^minecraft:/, '')}`,
        count: 0,
      });
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  const revised: NormalizedBlueprint = {
    ...base,
    layers: base.layers.map(layer => layer.map(row => [...row])),
  };
  let changedCells = 0;
  let preservedCells = 0;
  for (let y = 0; y < revised.layers.length; y++) {
    const plane = revised.layers[y]!;
    for (let z = 0; z < plane.length; z++) {
      const row = plane[z]!;
      for (let x = 0; x < row.length; x++) {
        const current = row[x]!;
        let cellId = blockIdOf(current);
        let cellParsed: ReturnType<typeof parseBlockState> | null = null;
        for (const rule of rules) {
          if (y < rule.yMin || y > rule.yMax) continue;
          if (cellId !== rule.fromId) continue;
          cellParsed ??= parseBlockState(current);
          const fromEntries = Object.entries(rule.fromProps);
          if (fromEntries.length > 0 && !fromEntries.every(([k, v]) => cellParsed!.properties[k] === v)) continue;
          if (options?.skipCell?.(x, y, z, rule.fromId)) {
            preservedCells++;
            break;
          }
          const nextProps: Record<string, string> = { ...rule.toDefaults };
          for (const [k, v] of Object.entries(cellParsed.properties)) {
            if (Object.hasOwn(nextProps, k)) nextProps[k] = v;
          }
          for (const [k, v] of Object.entries(rule.toExplicitProps)) {
            nextProps[k] = v;
          }
          const nextState = formatBlockState({ id: rule.toId, properties: nextProps });
          if (nextState !== current) {
            row[x] = nextState;
            cellId = rule.toId;
            cellParsed = { id: rule.toId, properties: nextProps };
            changedCells++;
            rule.count++;
          }
          break;
        }
      }
    }
  }
  if (changedCells === 0) {
    return {
      ok: false,
      error: preservedCells > 0
        ? `蓝图里匹配的 ${preservedCells} 格均已在现场建好（only_unbuilt 已保留），没有剩余未建格需要换料；若确实要连已建方块一起替换请传 only_unbuilt:false`
        : `蓝图里没有找到可替换的目标方块（${rules.map(r => r.fromId.replace(/^minecraft:/, '')).join('、')}）`,
    };
  }
  const accepted = acceptBlueprint(encodeBlueprint(revised));
  if (!accepted.ok || !accepted.blueprint || !accepted.plan || !accepted.metrics) {
    return { ok: false, error: renderBlueprintFailures(accepted.failures) };
  }
  return {
    ok: true,
    blueprint: accepted.blueprint,
    plan: accepted.plan,
    metrics: accepted.metrics,
    changedCells,
    preservedCells,
    appliedSummary: rules.filter(r => r.count > 0).map(r => `${r.label}×${r.count}`),
  };
}
