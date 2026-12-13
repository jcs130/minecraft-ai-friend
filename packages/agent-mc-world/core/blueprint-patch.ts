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

export type BlueprintMaterialRole =
  | 'air'
  | 'bed'
  | 'door'
  | 'trapdoor'
  | 'fence_gate'
  | 'storage'
  | 'station'
  | 'light'
  | 'climb'
  | 'window'
  | 'stairs'
  | 'slab'
  | 'wall_or_fence'
  | 'decor_small'
  | 'structural';

const STORAGE_IDS = new Set([
  'chest', 'trapped_chest', 'barrel', 'ender_chest', 'shulker_box',
]);

const STATION_IDS = new Set([
  'crafting_table', 'furnace', 'blast_furnace', 'smoker', 'stonecutter',
  'anvil', 'chipped_anvil', 'damaged_anvil', 'enchanting_table', 'brewing_stand',
  'loom', 'cartography_table', 'smithing_table', 'grindstone', 'composter',
  'lectern', 'cauldron', 'water_cauldron', 'lava_cauldron', 'powder_snow_cauldron',
  'beacon', 'respawn_anchor', 'jukebox', 'note_block', 'crafter',
]);

const LIGHT_IDS = new Set([
  'torch', 'wall_torch', 'soul_torch', 'soul_wall_torch', 'redstone_torch', 'redstone_wall_torch',
  'lantern', 'soul_lantern', 'glowstone', 'sea_lantern', 'shroomlight', 'redstone_lamp',
  'jack_o_lantern', 'ochre_froglight', 'verdant_froglight', 'pearlescent_froglight',
  'campfire', 'soul_campfire', 'end_rod', 'candle',
]);

const DECOR_SMALL_IDS = new Set([
  'flower_pot', 'bookshelf', 'chiseled_bookshelf', 'bell', 'chain', 'iron_chain',
  'painting', 'item_frame', 'glow_item_frame', 'armor_stand', 'decorated_pot',
  'dandelion', 'poppy', 'blue_orchid', 'allium', 'azure_bluet', 'oxeye_daisy',
  'cornflower', 'lily_of_the_valley', 'sunflower', 'rose_bush', 'peony', 'lilac',
  'wither_rose', 'torchflower', 'pink_petals', 'wildflowers', 'cactus_flower',
]);

const ROLE_LABEL_ZH: Record<BlueprintMaterialRole, string> = {
  air: '空气',
  bed: '床（功能家具）',
  door: '门（通行构件）',
  trapdoor: '活板门',
  fence_gate: '栅栏门',
  storage: '储物容器（箱子/木桶）',
  station: '功能工作站',
  light: '照明光源',
  climb: '攀爬构件（梯子/脚手架）',
  window: '透光窗体（玻璃/铁栏杆）',
  stairs: '楼梯（斜坡/屋檐）',
  slab: '台阶（半砖）',
  wall_or_fence: '矮墙/栅栏',
  decor_small: '小摆件/装饰物',
  structural: '结构实体方块',
};

/** 识别方块在蓝图中的语义角色（家具/门窗/照明/楼梯/实体墙块等），防止换料时把床、花盆、门、楼梯错换成普通石头。 */
export function classifyBlueprintMaterialRole(raw: string): BlueprintMaterialRole {
  const id = blockIdOf(normalizeMaterialStateArg(raw)).replace(/^minecraft:/u, '');
  if (!id || id === 'air' || id === 'cave_air' || id === 'void_air') return 'air';
  if (id.endsWith('_bed')) return 'bed';
  if (id.endsWith('_door')) return 'door';
  if (id.endsWith('_trapdoor')) return 'trapdoor';
  if (id.endsWith('_fence_gate')) return 'fence_gate';
  if (STORAGE_IDS.has(id) || id.endsWith('_shulker_box')) return 'storage';
  if (STATION_IDS.has(id)) return 'station';
  if (LIGHT_IDS.has(id) || id.endsWith('_candle')) return 'light';
  if (id === 'ladder' || id === 'scaffolding') return 'climb';
  if (id === 'glass' || id === 'tinted_glass' || id === 'glass_pane' || id === 'iron_bars'
    || id.endsWith('_stained_glass') || id.endsWith('_stained_glass_pane')) return 'window';
  if (id.endsWith('_stairs')) return 'stairs';
  if (id.endsWith('_slab')) return 'slab';
  if (id.endsWith('_wall') || id.endsWith('_fence')) return 'wall_or_fence';
  if (DECOR_SMALL_IDS.has(id) || id.startsWith('potted_') || id.endsWith('_tulip')
    || id.endsWith('_carpet') || id.endsWith('_banner') || id.endsWith('_wall_banner')
    || id.endsWith('_sign') || id.endsWith('_wall_sign') || id.endsWith('_hanging_sign')
    || id.endsWith('_button') || id.endsWith('_pressure_plate')) return 'decor_small';
  return 'structural';
}

/** 校验 replace_material 的语义兼容性；不合理则返回明确中文报错与同类替代建议，兼容返回 null。 */
export function validateBlueprintMaterialReplacement(fromRaw: string, toRaw: string): string | null {
  const fromId = blockIdOf(normalizeMaterialStateArg(fromRaw)).replace(/^minecraft:/u, '');
  const toId = blockIdOf(normalizeMaterialStateArg(toRaw)).replace(/^minecraft:/u, '');
  const fromRole = classifyBlueprintMaterialRole(fromId);
  const toRole = classifyBlueprintMaterialRole(toId);
  if (fromRole === 'air' || toRole === 'air') {
    // 小摆件（如花盆/地毯）允许显式换成 air 省去可选装饰，避免被迫塞成实心石块；其余功能或结构块不允许静默换空。
    if (fromRole === 'decor_small' && toRole === 'air') return null;
    if (fromRole === 'air') return `不能用 replace_material 批量填充空气格；需要加方块请用 patch`;
    return `不能把「${fromId}」（${ROLE_LABEL_ZH[fromRole]}）整图替换成空气；如需局部删改请用 patch`;
  }
  if (fromRole === toRole) {
    if (fromRole === 'station') {
      const furnaceGroup = new Set(['furnace', 'blast_furnace', 'smoker']);
      const anvilGroup = new Set(['anvil', 'chipped_anvil', 'damaged_anvil']);
      const sameStation = (furnaceGroup.has(fromId) && furnaceGroup.has(toId))
        || (anvilGroup.has(fromId) && anvilGroup.has(toId));
      if (!sameStation && fromId !== toId) {
        return `「${fromId}」与「${toId}」属于不同用途的功能工作站，不能互相替换；请备料合成原工作站`;
      }
    }
    return null;
  }
  // 小摆件允许换成照明光源（如花盆→灯笼/火把）或空置(air)，绝不允许换成圆石/木板等实心大块。
  if (fromRole === 'decor_small' && toRole === 'light') return null;
  // 栅栏/矮墙允许换成铁栏杆（window 类中的栏杆形态）；窗体缺玻璃时也允许换成木栅栏（中世纪透光木窗格）
  if (fromRole === 'wall_or_fence' && toId === 'iron_bars') return null;
  if (fromRole === 'window' && toId.endsWith('_fence')) return null;
  const suggestion = suggestBlueprintSubstitute(fromId);
  const hint = suggestion
    ? `请改用同类替代「${suggestion.to}」（${suggestion.note}）或先凑齐原料合成原件`
    : '请先备料合成原件（不可用普通实体方块敷衍替代）';
  return `语义不兼容：不能把${ROLE_LABEL_ZH[fromRole]}「${fromId}」替换成${ROLE_LABEL_ZH[toRole]}「${toId}」；${hint}`;
}

/** 按方块角色和当前随身库存，推荐语义合理的同类替换目标（床→床、门→门、灯→火把、墙→圆石墙、楼梯→楼梯）。 */
export function suggestBlueprintSubstitute(
  fromRaw: string,
  carried?: ReadonlyMap<string, number>,
): { to: string; note: string } | null {
  const fromId = blockIdOf(normalizeMaterialStateArg(fromRaw)).replace(/^minecraft:/u, '');
  // Operation inputs are never replacement blocks. In particular a bucket is one pour, not a floor tile.
  if (/^(?:water|lava|(?:\w+_)?bucket|(?:\w+_)?hoe|(?:\w+_)?shovel|\w+_seeds|potato|carrot|nether_wart)$/u.test(fromId)) return null;
  const role = classifyBlueprintMaterialRole(fromId);
  const pickCarried = (pred: (id: string) => boolean): string | null => {
    if (!carried) return null;
    const matches = [...carried.entries()]
      .filter(([id, count]) => count > 0 && id !== fromId && pred(id))
      .sort((a, b) => b[1] - a[1]);
    return matches[0]?.[0] ?? null;
  };
  switch (role) {
    case 'bed': {
      const owned = pickCarried((id) => id.endsWith('_bed'));
      const fallback = fromId === 'white_bed' ? 'red_bed' : 'white_bed';
      return { to: owned ?? fallback, note: '床只能换成其他颜色的床' };
    }
    case 'door': {
      const owned = pickCarried((id) => id.endsWith('_door') && id !== 'iron_door');
      const fallback = fromId === 'oak_door' ? 'spruce_door' : 'oak_door';
      return { to: owned ?? fallback, note: '门应换成其他木门，勿换铁门或实心块' };
    }
    case 'trapdoor': {
      const owned = pickCarried((id) => id.endsWith('_trapdoor') && id !== 'iron_trapdoor');
      const fallback = fromId === 'oak_trapdoor' ? 'spruce_trapdoor' : 'oak_trapdoor';
      return { to: owned ?? fallback, note: '活板门只换同类活板门' };
    }
    case 'fence_gate': {
      const owned = pickCarried((id) => id.endsWith('_fence_gate'));
      const fallback = fromId === 'oak_fence_gate' ? 'spruce_fence_gate' : 'oak_fence_gate';
      return { to: owned ?? fallback, note: '栅栏门只换同类栅栏门' };
    }
    case 'storage': {
      const owned = pickCarried((id) => id === 'chest' || id === 'barrel');
      const fallback = fromId === 'barrel' ? 'chest' : 'barrel';
      return { to: owned ?? fallback, note: '储物容器仅在箱子与木桶之间互换' };
    }
    case 'station': {
      if (fromId === 'blast_furnace' || fromId === 'smoker') {
        return { to: 'furnace', note: '高炉/烟熏炉可换普通熔炉' };
      }
      return null;
    }
    case 'light': {
      const owned = pickCarried((id) => LIGHT_IDS.has(id));
      const fallback = fromId === 'torch' ? 'lantern' : 'torch';
      return { to: owned ?? fallback, note: '照明光源只换火把/灯笼等同类光源' };
    }
    case 'climb':
      return { to: fromId === 'scaffolding' ? 'ladder' : 'scaffolding', note: '攀爬构件仅在梯子与脚手架间互换' };
    case 'window': {
      const owned = pickCarried((id) => classifyBlueprintMaterialRole(id) === 'window');
      const fallback = fromId.includes('pane') ? 'glass_pane' : 'glass';
      return { to: owned ?? (fallback === fromId ? 'iron_bars' : fallback), note: '窗户只换玻璃/玻璃板/铁栏杆' };
    }
    case 'stairs': {
      const owned = pickCarried((id) => id.endsWith('_stairs'));
      const stoneLike = /(?:stone|brick|deepslate|cobble|sandstone|andesite|diorite|granite|blackstone)/u.test(fromId);
      const fallback = stoneLike
        ? (fromId === 'cobblestone_stairs' ? 'stone_brick_stairs' : 'cobblestone_stairs')
        : (fromId === 'oak_stairs' ? 'spruce_stairs' : 'oak_stairs');
      return { to: owned ?? fallback, note: '楼梯只换同类楼梯以保持屋檐与台阶造型' };
    }
    case 'slab': {
      const owned = pickCarried((id) => id.endsWith('_slab'));
      const stoneLike = /(?:stone|brick|deepslate|cobble|sandstone|andesite|diorite|granite|blackstone)/u.test(fromId);
      const fallback = stoneLike
        ? (fromId === 'cobblestone_slab' ? 'stone_slab' : 'cobblestone_slab')
        : (fromId === 'oak_slab' ? 'spruce_slab' : 'oak_slab');
      return { to: owned ?? fallback, note: '台阶只换同类半砖台阶' };
    }
    case 'wall_or_fence': {
      const owned = pickCarried((id) => id.endsWith('_wall') || id.endsWith('_fence'));
      const fallback = fromId.endsWith('_wall')
        ? (fromId === 'cobblestone_wall' ? 'stone_brick_wall' : 'cobblestone_wall')
        : (fromId === 'oak_fence' ? 'spruce_fence' : 'oak_fence');
      return { to: owned ?? fallback, note: '矮墙/栅栏只换同类护栏或墙体' };
    }
    case 'decor_small': {
      if (fromId.endsWith('_carpet')) {
        const owned = pickCarried((id) => id.endsWith('_carpet'));
        return { to: owned ?? (fromId === 'white_carpet' ? 'light_gray_carpet' : 'white_carpet'), note: '地毯可换其他颜色地毯或 air' };
      }
      if (fromId.endsWith('_sign')) {
        const owned = pickCarried((id) => id.endsWith('_sign'));
        return { to: owned ?? (fromId === 'oak_sign' ? 'spruce_sign' : 'oak_sign'), note: '告示牌可换其他木质告示牌' };
      }
      return { to: 'air', note: '可选小摆件缺料时可先设 air 留空或改换灯笼，切勿换成圆石/木板' };
    }
    case 'structural': {
      const ownedSame = pickCarried((id) => classifyBlueprintMaterialRole(id) === 'structural' && sameBuildingMaterialFamily(fromId, id));
      const ownedAny = pickCarried((id) => /(?:_planks|_log|_wood|cobblestone|stone_bricks|cobbled_deepslate|deepslate_bricks|stone|sandstone|bricks)$/u.test(id));
      const fallback = fromId === 'cobblestone' ? 'oak_planks' : 'cobblestone';
      return { to: ownedSame ?? ownedAny ?? fallback, note: '同类结构实体建材替换' };
    }
    default:
      return null;
  }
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
      const semanticErr = validateBlueprintMaterialReplacement(parsedFrom.id, parsedTo.id);
      if (semanticErr) return { ok: false, error: semanticErr };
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
