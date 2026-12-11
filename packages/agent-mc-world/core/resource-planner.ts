/**
 * 确定性零-Token 生存备料依赖树规划器（借鉴 AltoClef TaskCatalogue / ResourceTask / SmeltInFurnaceTask）。
 *
 * 将任意目标清单（建筑蓝图缺料、家具/工具/灯笼/食物补给）在 <5ms 内确定性拆解为：
 * 1. 随身扣减 + 最近箱库精确坐标直取（withdrawals: [{ chest, item, count }]，尽量合并同箱少跑腿）
 * 2. 仍缺原材料采集清单（gather）
 * 3. 熔炉烧炼工序 + 燃料核算（smelt，支持 coal / charcoal 自动回退）
 * 4. 自底向上拓扑合成工序（craft，先中间料后成品）
 * 5. AltoClef 风格受保护物资列表（protectedItems，防止加工中途误烧或误存所需原料）
 */
import type { ItemTally } from './blueprint-plan.ts';
import { zhName } from './names.ts';

export interface ResourceTarget {
  item: string;
  count: number;
}

export interface ChestInventoryEntry {
  at: [number, number, number];
  items: Record<string, number>;
  freeSlots?: number;
}

export interface ResourceWithdrawLeg {
  chest: [number, number, number];
  item: string;
  count: number;
  role: '成品' | '半成品' | '原料' | '辅材';
}

export interface ResourceWithdrawSummary {
  item: string;
  count: number;
  role: '成品' | '半成品' | '原料' | '辅材';
}

export interface ResourceGatherItem {
  item: string;
  need: number;
  have: number;
  missing: number;
  how: string;
}

export interface ResourceSmeltTask {
  input: string;
  output: string;
  count: number;
  fuelCoal: number;
}

export interface ResourceCraftTask {
  output: string;
  count: number;
  inputs: Array<{ item: string; count: number }>;
  station: '工作台' | '切石机/工作台' | '斧头右键剥皮';
  depth: number;
}

export interface ResourceDependencyInput {
  targets: readonly ResourceTarget[];
  carried?: ItemTally;
  stored?: ItemTally;
  chests?: readonly ChestInventoryEntry[];
  origin?: [number, number, number];
  label?: string;
}

export interface ResourceDependencyPlan {
  label: string;
  targets: ResourceTarget[];
  withdrawals: ResourceWithdrawLeg[];
  withdrawSummary: ResourceWithdrawSummary[];
  gather: ResourceGatherItem[];
  smelt: ResourceSmeltTask[];
  craft: ResourceCraftTask[];
  totalFuelCoal: number;
  fuelMissing: number;
  recommendedFuel: 'coal' | 'charcoal';
  protectedItems: string[];
  readyToExecuteLocal: boolean;
}

export interface SurvivalRecipeRule {
  kind: 'craft' | 'smelt' | 'strip';
  outputCount: number;
  inputs: Array<{ item: string; count: number }>;
  station?: '工作台' | '切石机/工作台' | '斧头右键剥皮';
}

export const WOOD_SPECIES = [
  'oak', 'spruce', 'birch', 'jungle', 'acacia', 'dark_oak', 'mangrove', 'cherry',
] as const;

export const DYE_COLORS = [
  'white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray',
  'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black',
] as const;

const GATHER_HOW: Readonly<Record<string, string>> = {
  cobblestone: '挖石头/采矿',
  cobbled_deepslate: '深层挖深板岩',
  andesite: '挖安山岩矿脉',
  diorite: '挖闪长岩',
  granite: '挖花岗岩',
  sand: '河岸/沙漠铲沙子',
  gravel: '河滩/地下挖沙砾',
  clay_ball: '河底/浅滩挖黏土块（1 块掉 4 黏土球）',
  clay: '精准采集或 4 黏土球合成黏土块',
  coal: '挖煤矿或熔炉烧原木制木炭',
  charcoal: '熔炉烧任意原木制木炭',
  raw_iron: '下矿挖铁矿石',
  raw_gold: '下矿挖金矿石',
  raw_copper: '下矿挖铜矿石',
  iron_ingot: '挖铁矿烧铁锭',
  gold_ingot: '挖金矿烧金锭',
  copper_ingot: '挖铜矿烧铜锭',
  redstone: '深层挖红石矿',
  lapis_lazuli: '地下挖青金石矿',
  flint: '挖沙砾概率掉落燧石',
  wheat: '收割成熟小麦',
  potato: '收割成熟马铃薯',
  carrot: '收割成熟胡萝卜',
  sugar_cane: '河岸收割甘蔗',
  bamboo: '竹林采竹子',
  pumpkin: '野外/农田采南瓜',
  egg: '鸡舍捡鸡蛋',
  leather: '牧场养牛或箱库获取皮革',
  string: '打蜘蛛或拆蛛网获取线',
  bone: '打骷髅获取骨头',
  beef: '牧场获取生牛肉',
  porkchop: '牧场获取生猪排',
  mutton: '牧场获取生羊肉',
  chicken: '牧场获取生鸡肉',
  cod: '河海钓鱼获取生鳕鱼',
  salmon: '河海钓鱼获取生鲑鱼',
  white_wool: '剪羊毛或 4 线合成',
  dirt: '就近铲泥土（建筑专用垫脚，勿用圆石）',
  scaffolding: '竹子+线合成（高层搭桥可选）',
};

export function survivalGatherHint(item: string): string {
  const clean = item.replace(/^minecraft:/u, '');
  if (GATHER_HOW[clean]) return GATHER_HOW[clean];
  if (clean.endsWith('_log')) return `砍对应树木采集${zhName(clean)}`;
  if (clean.endsWith('_wool')) return `剪对应颜色羊毛或白羊毛+染料`;
  if (clean.endsWith('_dye')) return '采集对应花朵/材料合成染料';
  return `采集或箱库查找${zhName(clean)}`;
}

const COOKING_RECIPES: Readonly<Record<string, string>> = {
  baked_potato: 'potato',
  cooked_beef: 'beef',
  cooked_porkchop: 'porkchop',
  cooked_mutton: 'mutton',
  cooked_chicken: 'chicken',
  cooked_rabbit: 'rabbit',
  cooked_cod: 'cod',
  cooked_salmon: 'salmon',
};

/** 静态精确配方库：覆盖建筑木石、家具、照明、农牧食物、工具与熔炼。 */
export function recipeForSurvivalItem(
  rawItem: string,
  opts: {
    preferCharcoal?: boolean;
    defaultWood?: (typeof WOOD_SPECIES)[number];
    availableRawOres?: ReadonlySet<string>;
  } = {},
): SurvivalRecipeRule | null {
  const item = rawItem.replace(/^minecraft:/u, '');
  const woodDefault = opts.defaultWood ?? 'oak';
  const defaultPlanks = `${woodDefault}_planks`;
  const defaultLog = `${woodDefault}_log`;

  // Ore smelting (auto-decompose into raw ore smelt when raw ore is already in bag/chests!)
  if (item === 'iron_ingot' && opts.availableRawOres?.has('raw_iron')) {
    return { kind: 'smelt', outputCount: 1, inputs: [{ item: 'raw_iron', count: 1 }] };
  }
  if (item === 'gold_ingot' && opts.availableRawOres?.has('raw_gold')) {
    return { kind: 'smelt', outputCount: 1, inputs: [{ item: 'raw_gold', count: 1 }] };
  }
  if (item === 'copper_ingot' && opts.availableRawOres?.has('raw_copper')) {
    return { kind: 'smelt', outputCount: 1, inputs: [{ item: 'raw_copper', count: 1 }] };
  }
  if (item === 'charcoal') return { kind: 'smelt', outputCount: 1, inputs: [{ item: defaultLog, count: 1 }] };

  // Food cooking & crafting
  if (COOKING_RECIPES[item]) {
    return { kind: 'smelt', outputCount: 1, inputs: [{ item: COOKING_RECIPES[item]!, count: 1 }] };
  }
  if (item === 'bread') return { kind: 'craft', outputCount: 1, inputs: [{ item: 'wheat', count: 3 }], station: '工作台' };
  if (item === 'hay_block') return { kind: 'craft', outputCount: 1, inputs: [{ item: 'wheat', count: 9 }], station: '工作台' };
  if (item === 'sugar') return { kind: 'craft', outputCount: 1, inputs: [{ item: 'sugar_cane', count: 1 }], station: '工作台' };
  if (item === 'pumpkin_pie') {
    return { kind: 'craft', outputCount: 1, inputs: [{ item: 'pumpkin', count: 1 }, { item: 'sugar', count: 1 }, { item: 'egg', count: 1 }], station: '工作台' };
  }
  if (item === 'golden_carrot') {
    return { kind: 'craft', outputCount: 1, inputs: [{ item: 'carrot', count: 1 }, { item: 'gold_nugget', count: 8 }], station: '工作台' };
  }
  if (item === 'bone_meal') return { kind: 'craft', outputCount: 3, inputs: [{ item: 'bone', count: 1 }], station: '工作台' };
  if (item === 'bowl') return { kind: 'craft', outputCount: 4, inputs: [{ item: defaultPlanks, count: 3 }], station: '工作台' };

  // Stone & masonry
  if (item === 'stone') return { kind: 'smelt', outputCount: 1, inputs: [{ item: 'cobblestone', count: 1 }] };
  if (item === 'smooth_stone') return { kind: 'smelt', outputCount: 1, inputs: [{ item: 'stone', count: 1 }] };
  if (item === 'smooth_stone_slab') return { kind: 'craft', outputCount: 6, inputs: [{ item: 'smooth_stone', count: 3 }], station: '切石机/工作台' };
  if (item === 'stone_bricks' || item === 'chiseled_stone_bricks') {
    return { kind: 'craft', outputCount: 4, inputs: [{ item: 'stone', count: 4 }], station: '切石机/工作台' };
  }
  if (item === 'stone_brick_slab') return { kind: 'craft', outputCount: 6, inputs: [{ item: 'stone_bricks', count: 3 }], station: '切石机/工作台' };
  if (item === 'stone_brick_stairs') return { kind: 'craft', outputCount: 4, inputs: [{ item: 'stone_bricks', count: 6 }], station: '切石机/工作台' };
  if (item === 'stone_brick_wall') return { kind: 'craft', outputCount: 6, inputs: [{ item: 'stone_bricks', count: 6 }], station: '切石机/工作台' };
  if (item === 'cobblestone_slab') return { kind: 'craft', outputCount: 6, inputs: [{ item: 'cobblestone', count: 3 }], station: '切石机/工作台' };
  if (item === 'cobblestone_stairs') return { kind: 'craft', outputCount: 4, inputs: [{ item: 'cobblestone', count: 6 }], station: '切石机/工作台' };
  if (item === 'cobblestone_wall') return { kind: 'craft', outputCount: 6, inputs: [{ item: 'cobblestone', count: 6 }], station: '切石机/工作台' };
  if (item === 'polished_andesite') return { kind: 'craft', outputCount: 4, inputs: [{ item: 'andesite', count: 4 }], station: '切石机/工作台' };
  if (item === 'polished_andesite_slab') return { kind: 'craft', outputCount: 6, inputs: [{ item: 'polished_andesite', count: 3 }], station: '切石机/工作台' };
  if (item === 'polished_andesite_stairs') return { kind: 'craft', outputCount: 4, inputs: [{ item: 'polished_andesite', count: 6 }], station: '切石机/工作台' };
  if (item === 'polished_deepslate') return { kind: 'craft', outputCount: 4, inputs: [{ item: 'cobbled_deepslate', count: 4 }], station: '切石机/工作台' };
  if (item === 'deepslate_bricks') return { kind: 'craft', outputCount: 4, inputs: [{ item: 'polished_deepslate', count: 4 }], station: '切石机/工作台' };
  if (item === 'deepslate_brick_slab') return { kind: 'craft', outputCount: 6, inputs: [{ item: 'deepslate_bricks', count: 3 }], station: '切石机/工作台' };
  if (item === 'deepslate_brick_stairs') return { kind: 'craft', outputCount: 4, inputs: [{ item: 'deepslate_bricks', count: 6 }], station: '切石机/工作台' };
  if (item === 'deepslate_brick_wall') return { kind: 'craft', outputCount: 6, inputs: [{ item: 'deepslate_bricks', count: 6 }], station: '切石机/工作台' };
  if (item === 'bricks') return { kind: 'craft', outputCount: 1, inputs: [{ item: 'brick', count: 4 }], station: '工作台' };
  if (item === 'brick') return { kind: 'smelt', outputCount: 1, inputs: [{ item: 'clay_ball', count: 1 }] };
  if (item === 'brick_slab') return { kind: 'craft', outputCount: 6, inputs: [{ item: 'bricks', count: 3 }], station: '切石机/工作台' };
  if (item === 'brick_stairs') return { kind: 'craft', outputCount: 4, inputs: [{ item: 'bricks', count: 6 }], station: '切石机/工作台' };
  if (item === 'flower_pot') return { kind: 'craft', outputCount: 1, inputs: [{ item: 'brick', count: 3 }], station: '工作台' };
  if (item === 'sandstone') return { kind: 'craft', outputCount: 1, inputs: [{ item: 'sand', count: 4 }], station: '工作台' };
  if (item === 'smooth_sandstone') return { kind: 'smelt', outputCount: 1, inputs: [{ item: 'sandstone', count: 1 }] };
  if (item === 'cut_sandstone') return { kind: 'craft', outputCount: 4, inputs: [{ item: 'sandstone', count: 4 }], station: '切石机/工作台' };
  if (item === 'cut_sandstone_slab') return { kind: 'craft', outputCount: 6, inputs: [{ item: 'cut_sandstone', count: 3 }], station: '切石机/工作台' };
  if (item === 'terracotta') return { kind: 'smelt', outputCount: 1, inputs: [{ item: 'clay', count: 1 }] };
  if (item === 'clay') return { kind: 'craft', outputCount: 1, inputs: [{ item: 'clay_ball', count: 4 }], station: '工作台' };
  if (item === 'glass') return { kind: 'smelt', outputCount: 1, inputs: [{ item: 'sand', count: 1 }] };
  if (item === 'glass_pane') return { kind: 'craft', outputCount: 16, inputs: [{ item: 'glass', count: 6 }], station: '工作台' };

  // Lighting, utilities & homestead furniture
  if (item === 'iron_nugget') return { kind: 'craft', outputCount: 9, inputs: [{ item: 'iron_ingot', count: 1 }], station: '工作台' };
  if (item === 'gold_nugget') return { kind: 'craft', outputCount: 9, inputs: [{ item: 'gold_ingot', count: 1 }], station: '工作台' };
  if (item === 'torch') {
    const fuel = opts.preferCharcoal ? 'charcoal' : 'coal';
    return { kind: 'craft', outputCount: 4, inputs: [{ item: fuel, count: 1 }, { item: 'stick', count: 1 }], station: '工作台' };
  }
  if (item === 'lantern') {
    return { kind: 'craft', outputCount: 1, inputs: [{ item: 'torch', count: 1 }, { item: 'iron_nugget', count: 8 }], station: '工作台' };
  }
  if (item === 'campfire') {
    const fuel = opts.preferCharcoal ? 'charcoal' : 'coal';
    return { kind: 'craft', outputCount: 1, inputs: [{ item: defaultLog, count: 3 }, { item: 'stick', count: 3 }, { item: fuel, count: 1 }], station: '工作台' };
  }
  if (item === 'stick') return { kind: 'craft', outputCount: 4, inputs: [{ item: defaultPlanks, count: 2 }], station: '工作台' };
  if (item === 'ladder') return { kind: 'craft', outputCount: 3, inputs: [{ item: 'stick', count: 7 }], station: '工作台' };
  if (item === 'scaffolding') return { kind: 'craft', outputCount: 6, inputs: [{ item: 'bamboo', count: 6 }, { item: 'string', count: 1 }], station: '工作台' };
  if (item === 'crafting_table') return { kind: 'craft', outputCount: 1, inputs: [{ item: defaultPlanks, count: 4 }], station: '工作台' };
  if (item === 'chest') return { kind: 'craft', outputCount: 1, inputs: [{ item: defaultPlanks, count: 8 }], station: '工作台' };
  if (item === 'barrel') {
    return { kind: 'craft', outputCount: 1, inputs: [{ item: defaultPlanks, count: 6 }, { item: `${woodDefault}_slab`, count: 2 }], station: '工作台' };
  }
  if (item === 'furnace') return { kind: 'craft', outputCount: 1, inputs: [{ item: 'cobblestone', count: 8 }], station: '工作台' };
  if (item === 'smoker') return { kind: 'craft', outputCount: 1, inputs: [{ item: 'furnace', count: 1 }, { item: defaultLog, count: 4 }], station: '工作台' };
  if (item === 'blast_furnace') {
    return { kind: 'craft', outputCount: 1, inputs: [{ item: 'furnace', count: 1 }, { item: 'iron_ingot', count: 5 }, { item: 'smooth_stone', count: 3 }], station: '工作台' };
  }
  if (item === 'stonecutter') return { kind: 'craft', outputCount: 1, inputs: [{ item: 'iron_ingot', count: 1 }, { item: 'stone', count: 3 }], station: '工作台' };
  if (item === 'composter') return { kind: 'craft', outputCount: 1, inputs: [{ item: `${woodDefault}_slab`, count: 7 }], station: '工作台' };
  if (item === 'paper') return { kind: 'craft', outputCount: 3, inputs: [{ item: 'sugar_cane', count: 3 }], station: '工作台' };
  if (item === 'book') return { kind: 'craft', outputCount: 1, inputs: [{ item: 'paper', count: 3 }, { item: 'leather', count: 1 }], station: '工作台' };
  if (item === 'bookshelf') return { kind: 'craft', outputCount: 1, inputs: [{ item: defaultPlanks, count: 6 }, { item: 'book', count: 3 }], station: '工作台' };
  if (item === 'item_frame') return { kind: 'craft', outputCount: 1, inputs: [{ item: 'stick', count: 8 }, { item: 'leather', count: 1 }], station: '工作台' };
  if (item === 'painting') return { kind: 'craft', outputCount: 1, inputs: [{ item: 'stick', count: 8 }, { item: 'white_wool', count: 1 }], station: '工作台' };
  if (item === 'rail') return { kind: 'craft', outputCount: 16, inputs: [{ item: 'iron_ingot', count: 6 }, { item: 'stick', count: 1 }], station: '工作台' };
  if (item === 'powered_rail') {
    return { kind: 'craft', outputCount: 6, inputs: [{ item: 'gold_ingot', count: 6 }, { item: 'stick', count: 1 }, { item: 'redstone', count: 1 }], station: '工作台' };
  }
  if (item === 'hopper') return { kind: 'craft', outputCount: 1, inputs: [{ item: 'iron_ingot', count: 5 }, { item: 'chest', count: 1 }], station: '工作台' };
  if (item === 'cauldron') return { kind: 'craft', outputCount: 1, inputs: [{ item: 'iron_ingot', count: 7 }], station: '工作台' };

  // Survival tools & gear
  if (item === 'bucket') return { kind: 'craft', outputCount: 1, inputs: [{ item: 'iron_ingot', count: 3 }], station: '工作台' };
  if (item === 'shears') return { kind: 'craft', outputCount: 1, inputs: [{ item: 'iron_ingot', count: 2 }], station: '工作台' };
  if (item === 'flint_and_steel') return { kind: 'craft', outputCount: 1, inputs: [{ item: 'iron_ingot', count: 1 }, { item: 'flint', count: 1 }], station: '工作台' };
  if (item === 'fishing_rod') return { kind: 'craft', outputCount: 1, inputs: [{ item: 'stick', count: 3 }, { item: 'string', count: 2 }], station: '工作台' };
  if (item === 'shield') return { kind: 'craft', outputCount: 1, inputs: [{ item: defaultPlanks, count: 6 }, { item: 'iron_ingot', count: 1 }], station: '工作台' };

  for (const [tier, mat] of [['stone', 'cobblestone'], ['iron', 'iron_ingot']] as const) {
    if (item === `${tier}_pickaxe`) return { kind: 'craft', outputCount: 1, inputs: [{ item: mat, count: 3 }, { item: 'stick', count: 2 }], station: '工作台' };
    if (item === `${tier}_axe`) return { kind: 'craft', outputCount: 1, inputs: [{ item: mat, count: 3 }, { item: 'stick', count: 2 }], station: '工作台' };
    if (item === `${tier}_shovel`) return { kind: 'craft', outputCount: 1, inputs: [{ item: mat, count: 1 }, { item: 'stick', count: 2 }], station: '工作台' };
    if (item === `${tier}_hoe`) return { kind: 'craft', outputCount: 1, inputs: [{ item: mat, count: 2 }, { item: 'stick', count: 2 }], station: '工作台' };
    if (item === `${tier}_sword`) return { kind: 'craft', outputCount: 1, inputs: [{ item: mat, count: 2 }, { item: 'stick', count: 1 }], station: '工作台' };
  }

  // Color-patterned terracotta, stained glass, carpets, beds
  for (const color of DYE_COLORS) {
    if (item === `${color}_terracotta`) {
      return { kind: 'craft', outputCount: 8, inputs: [{ item: 'terracotta', count: 8 }, { item: `${color}_dye`, count: 1 }], station: '工作台' };
    }
    if (item === `${color}_stained_glass`) {
      return { kind: 'craft', outputCount: 8, inputs: [{ item: 'glass', count: 8 }, { item: `${color}_dye`, count: 1 }], station: '工作台' };
    }
    if (item === `${color}_carpet`) {
      return { kind: 'craft', outputCount: 3, inputs: [{ item: `${color}_wool`, count: 2 }], station: '工作台' };
    }
    if (item === `${color}_bed`) {
      return { kind: 'craft', outputCount: 1, inputs: [{ item: `${color}_wool`, count: 3 }, { item: defaultPlanks, count: 3 }], station: '工作台' };
    }
  }

  // Wood families
  for (const wood of WOOD_SPECIES) {
    if (item === `${wood}_planks`) return { kind: 'craft', outputCount: 4, inputs: [{ item: `${wood}_log`, count: 1 }], station: '工作台' };
    if (item === `${wood}_slab`) return { kind: 'craft', outputCount: 6, inputs: [{ item: `${wood}_planks`, count: 3 }], station: '工作台' };
    if (item === `${wood}_stairs`) return { kind: 'craft', outputCount: 4, inputs: [{ item: `${wood}_planks`, count: 6 }], station: '工作台' };
    if (item === `${wood}_fence`) return { kind: 'craft', outputCount: 3, inputs: [{ item: `${wood}_planks`, count: 4 }, { item: 'stick', count: 2 }], station: '工作台' };
    if (item === `${wood}_fence_gate`) return { kind: 'craft', outputCount: 1, inputs: [{ item: `${wood}_planks`, count: 2 }, { item: 'stick', count: 4 }], station: '工作台' };
    if (item === `${wood}_door`) return { kind: 'craft', outputCount: 3, inputs: [{ item: `${wood}_planks`, count: 6 }], station: '工作台' };
    if (item === `${wood}_trapdoor`) return { kind: 'craft', outputCount: 2, inputs: [{ item: `${wood}_planks`, count: 6 }], station: '工作台' };
    if (item === `${wood}_sign`) return { kind: 'craft', outputCount: 3, inputs: [{ item: `${wood}_planks`, count: 6 }, { item: 'stick', count: 1 }], station: '工作台' };
    if (item === `${wood}_boat`) return { kind: 'craft', outputCount: 1, inputs: [{ item: `${wood}_planks`, count: 5 }], station: '工作台' };
    if (item === `stripped_${wood}_log`) return { kind: 'strip', outputCount: 1, inputs: [{ item: `${wood}_log`, count: 1 }], station: '斧头右键剥皮' };
    if (item === `stripped_${wood}_wood`) return { kind: 'craft', outputCount: 3, inputs: [{ item: `stripped_${wood}_log`, count: 4 }], station: '工作台' };
  }

  return null;
}

function chooseDefaultWood(carried: ReadonlyMap<string, number>, stored: ReadonlyMap<string, number>): (typeof WOOD_SPECIES)[number] {
  let best: (typeof WOOD_SPECIES)[number] = 'oak';
  let bestScore = -1;
  for (const w of WOOD_SPECIES) {
    const score = (carried.get(`${w}_planks`) ?? 0) + (stored.get(`${w}_planks`) ?? 0)
      + ((carried.get(`${w}_log`) ?? 0) + (stored.get(`${w}_log`) ?? 0)) * 4;
    if (score > bestScore) {
      bestScore = score;
      best = w;
    }
  }
  return bestScore > 0 ? best : 'oak';
}

function distSq(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  const dx = a[0] - b[0];
  const dy = a[1] - b[1];
  const dz = a[2] - b[2];
  return dx * dx + dy * dy + dz * dz;
}

/**
 * 构建确定性零-Token 备料依赖树：
 * - 优先消耗随身库存，其次从最近已选箱库分配精确坐标取货步骤
 * - 自动按可用库存挑选木种与煤/木炭燃料
 * - 输出受保护物资列表（protectedItems）与自底向上加工步骤
 */
export function buildResourceDependencyPlan(input: ResourceDependencyInput): ResourceDependencyPlan {
  const mergedTargets = new Map<string, number>();
  for (const t of input.targets) {
    const clean = String(t.item || '').trim().replace(/^minecraft:/u, '');
    const cnt = Math.floor(Number(t.count));
    if (!clean || !Number.isFinite(cnt) || cnt <= 0) continue;
    mergedTargets.set(clean, (mergedTargets.get(clean) ?? 0) + cnt);
  }
  const targets: ResourceTarget[] = [...mergedTargets.entries()].map(([item, count]) => ({ item, count }));

  const availCarried = new Map<string, number>();
  for (const [k, v] of Object.entries(input.carried ?? {})) {
    if (typeof v === 'number' && v > 0) availCarried.set(k.replace(/^minecraft:/u, ''), Math.floor(v));
  }

  // Mutable chest pools sorted by proximity to origin
  interface MutableChest {
    key: string;
    at: [number, number, number];
    items: Map<string, number>;
    dist: number;
  }
  const chests: MutableChest[] = (input.chests ?? []).map((c) => {
    const m = new Map<string, number>();
    for (const [k, v] of Object.entries(c.items)) {
      if (typeof v === 'number' && v > 0) m.set(k.replace(/^minecraft:/u, ''), Math.floor(v));
    }
    return {
      key: `${c.at[0]},${c.at[1]},${c.at[2]}`,
      at: [c.at[0], c.at[1], c.at[2]] as [number, number, number],
      items: m,
      dist: input.origin ? distSq(c.at, input.origin) : 0,
    };
  }).sort((a, b) => a.dist - b.dist || a.key.localeCompare(b.key));

  // Aggregate stored tally (from chests if provided, supplemented with fallback `stored` delta)
  const availStoredFallback = new Map<string, number>();
  const chestTotals = new Map<string, number>();
  for (const c of chests) {
    for (const [k, v] of c.items) chestTotals.set(k, (chestTotals.get(k) ?? 0) + v);
  }
  for (const [k, v] of Object.entries(input.stored ?? {})) {
    if (typeof v !== 'number' || v <= 0) continue;
    const clean = k.replace(/^minecraft:/u, '');
    const extra = Math.floor(v) - (chestTotals.get(clean) ?? 0);
    if (extra > 0) availStoredFallback.set(clean, extra);
  }

  const totalStoredInitial = new Map<string, number>();
  for (const [k, v] of chestTotals) totalStoredInitial.set(k, v);
  for (const [k, v] of availStoredFallback) totalStoredInitial.set(k, (totalStoredInitial.get(k) ?? 0) + v);

  const coalStock = (availCarried.get('coal') ?? 0) + (totalStoredInitial.get('coal') ?? 0);
  const charcoalStock = (availCarried.get('charcoal') ?? 0) + (totalStoredInitial.get('charcoal') ?? 0);
  const preferCharcoal = coalStock === 0 && charcoalStock > 0;
  const defaultWood = chooseDefaultWood(availCarried, totalStoredInitial);
  const availableRawOres = new Set<string>();
  for (const ore of ['raw_iron', 'raw_gold', 'raw_copper']) {
    if ((availCarried.get(ore) ?? 0) + (totalStoredInitial.get(ore) ?? 0) > 0) availableRawOres.add(ore);
  }

  const visitedChests = new Set<string>();
  const withdrawLegMap = new Map<string, ResourceWithdrawLeg>();
  const withdrawSummaryMap = new Map<string, ResourceWithdrawSummary>();

  const recordSummary = (item: string, count: number, role: ResourceWithdrawSummary['role']) => {
    if (count <= 0) return;
    const prev = withdrawSummaryMap.get(item);
    if (prev) prev.count += count;
    else withdrawSummaryMap.set(item, { item, count, role });
  };

  const recordLeg = (chest: [number, number, number], item: string, count: number, role: ResourceWithdrawLeg['role']) => {
    if (count <= 0) return;
    const key = `${chest[0]},${chest[1]},${chest[2]}|${item}`;
    const prev = withdrawLegMap.get(key);
    if (prev) prev.count += count;
    else withdrawLegMap.set(key, { chest, item, count, role });
    visitedChests.add(`${chest[0]},${chest[1]},${chest[2]}`);
  };

  const consumeFromStock = (item: string, need: number, role: ResourceWithdrawLeg['role']): number => {
    let rem = need;
    const c = availCarried.get(item) ?? 0;
    if (c > 0) {
      const takeC = Math.min(c, rem);
      availCarried.set(item, c - takeC);
      rem -= takeC;
    }
    if (rem > 0 && chests.length > 0) {
      // Prefer already-visited chests first so Cormy visits fewer chests overall, then nearest chest.
      const ordered = [...chests].sort((a, b) =>
        (Number(visitedChests.has(b.key)) - Number(visitedChests.has(a.key)))
        || (a.dist - b.dist)
        || ((b.items.get(item) ?? 0) - (a.items.get(item) ?? 0)));
      for (const ch of ordered) {
        if (rem <= 0) break;
        const avail = ch.items.get(item) ?? 0;
        if (avail <= 0) continue;
        const take = Math.min(avail, rem);
        ch.items.set(item, avail - take);
        recordLeg(ch.at, item, take, role);
        recordSummary(item, take, role);
        rem -= take;
      }
    }
    if (rem > 0) {
      const s = availStoredFallback.get(item) ?? 0;
      if (s > 0) {
        const takeS = Math.min(s, rem);
        availStoredFallback.set(item, s - takeS);
        recordSummary(item, takeS, role);
        rem -= takeS;
      }
    }
    return rem;
  };

  const smeltMap = new Map<string, ResourceSmeltTask>();
  const craftMap = new Map<string, ResourceCraftTask>();
  const rawNeedMap = new Map<string, number>();
  const rawMissingMap = new Map<string, number>();
  const protectedSet = new Set<string>();

  const addCraft = (
    output: string,
    count: number,
    inputs: Array<{ item: string; count: number }>,
    station: ResourceCraftTask['station'],
    depth: number,
  ) => {
    const prev = craftMap.get(output);
    if (prev) {
      prev.count += count;
      prev.depth = Math.max(prev.depth, depth);
      for (const inp of inputs) {
        const slot = prev.inputs.find((x) => x.item === inp.item);
        if (slot) slot.count += inp.count;
        else prev.inputs.push({ ...inp });
      }
    } else {
      craftMap.set(output, { output, count, inputs: inputs.map((x) => ({ ...x })), station, depth });
    }
  };

  const addSmelt = (inputItem: string, output: string, count: number) => {
    const prev = smeltMap.get(output);
    if (prev) {
      prev.count += count;
      prev.fuelCoal = Math.ceil(prev.count / 8);
    } else {
      smeltMap.set(output, { input: inputItem, output, count, fuelCoal: Math.ceil(count / 8) });
    }
  };

  const resolve = (item: string, need: number, depth: number, visiting: Set<string>): void => {
    if (need <= 0) return;
    protectedSet.add(item);
    const rule = !visiting.has(item) ? recipeForSurvivalItem(item, { preferCharcoal, defaultWood, availableRawOres }) : null;
    const role: ResourceWithdrawLeg['role'] = depth === 0 ? '成品' : rule ? '半成品' : '原料';
    const short = consumeFromStock(item, need, role);
    if (short <= 0) return;

    if (!rule) {
      rawNeedMap.set(item, (rawNeedMap.get(item) ?? 0) + need);
      rawMissingMap.set(item, (rawMissingMap.get(item) ?? 0) + short);
      return;
    }

    const batches = Math.ceil(short / rule.outputCount);
    const produced = batches * rule.outputCount;
    const leftover = produced - short;
    if (leftover > 0) {
      availCarried.set(item, (availCarried.get(item) ?? 0) + leftover);
    }
    const batchInputs = rule.inputs.map((inp) => ({ item: inp.item, count: inp.count * batches }));

    if (rule.kind === 'smelt') {
      addSmelt(batchInputs[0]!.item, item, produced);
    } else {
      addCraft(item, produced, batchInputs, rule.station ?? '工作台', depth);
    }

    const nextVisiting = new Set(visiting);
    nextVisiting.add(item);
    for (const inp of batchInputs) {
      resolve(inp.item, inp.count, depth + 1, nextVisiting);
    }
  };

  for (const t of targets) {
    resolve(t.item, t.count, 0, new Set());
  }

  const smelt = [...smeltMap.values()].sort((a, b) => b.count - a.count || a.output.localeCompare(b.output));
  const totalFuelCoal = smelt.reduce((sum, s) => sum + s.fuelCoal, 0);
  let fuelMissing = 0;
  let recommendedFuel: 'coal' | 'charcoal' = preferCharcoal ? 'charcoal' : 'coal';
  if (totalFuelCoal > 0) {
    const firstFuel = preferCharcoal ? 'charcoal' : 'coal';
    const secondFuel = preferCharcoal ? 'coal' : 'charcoal';
    protectedSet.add(firstFuel);
    let rem = consumeFromStock(firstFuel, totalFuelCoal, '辅材');
    if (rem > 0) {
      const rem2 = consumeFromStock(secondFuel, rem, '辅材');
      if (rem2 < rem) {
        protectedSet.add(secondFuel);
        if (rem === totalFuelCoal) recommendedFuel = secondFuel;
      }
      rem = rem2;
    }
    fuelMissing = rem;
    if (fuelMissing > 0) {
      rawNeedMap.set('coal', (rawNeedMap.get('coal') ?? 0) + totalFuelCoal);
      rawMissingMap.set('coal', (rawMissingMap.get('coal') ?? 0) + fuelMissing);
    }
  }

  const craft = [...craftMap.values()].sort((a, b) => b.depth - a.depth || b.count - a.count || a.output.localeCompare(b.output));

  const gather: ResourceGatherItem[] = [...rawMissingMap.entries()]
    .filter(([, missing]) => missing > 0)
    .map(([item, missing]) => {
      const have = (input.carried?.[item] ?? 0) + (totalStoredInitial.get(item) ?? 0);
      const need = Math.max(missing, rawNeedMap.get(item) ?? missing);
      return { item, need, have, missing, how: survivalGatherHint(item) };
    })
    .sort((a, b) => b.missing - a.missing || a.item.localeCompare(b.item));

  const withdrawals = [...withdrawLegMap.values()].sort((a, b) =>
    `${a.chest[0]},${a.chest[1]},${a.chest[2]}`.localeCompare(`${b.chest[0]},${b.chest[1]},${b.chest[2]}`)
    || b.count - a.count
    || a.item.localeCompare(b.item));

  const withdrawSummary = [...withdrawSummaryMap.values()].sort((a, b) => b.count - a.count || a.item.localeCompare(b.item));

  const hasLocalWork = withdrawals.length > 0 || smelt.length > 0 || craft.length > 0;
  const readyToExecuteLocal = gather.length === 0 && hasLocalWork;

  return {
    label: input.label ?? targets.map((t) => `${zhName(t.item)}×${t.count}`).slice(0, 3).join('、'),
    targets,
    withdrawals,
    withdrawSummary,
    gather,
    smelt,
    craft,
    totalFuelCoal,
    fuelMissing,
    recommendedFuel,
    protectedItems: [...protectedSet].sort(),
    readyToExecuteLocal,
  };
}

export function formatResourceDependencyPlan(
  plan: ResourceDependencyPlan,
  options: { compact?: boolean; dimension?: string; furnaceAt?: [number, number, number] } = {},
): string {
  const compact = options.compact === true;
  const maxRows = compact ? 5 : 10;
  const lines: string[] = [
    `[备料依赖树 · ${plan.label}] 目标：${plan.targets.map((t) => `${zhName(t.item)}(${t.item})×${t.count}`).join('、')}`,
  ];

  if (plan.withdrawals.length > 0) {
    const byChest = new Map<string, ResourceWithdrawLeg[]>();
    for (const w of plan.withdrawals) {
      const k = `[${w.chest.join(',')}]`;
      const arr = byChest.get(k) ?? [];
      arr.push(w);
      byChest.set(k, arr);
    }
    const parts = [...byChest.entries()].slice(0, compact ? 3 : 6).map(([k, legs]) =>
      `${k} 取 ${legs.slice(0, 4).map((l) => `${zhName(l.item)}(${l.item})×${l.count}`).join('、')}`);
    lines.push(`① 精确箱库直取：${parts.join('；')}`);
  } else if (plan.withdrawSummary.length > 0) {
    lines.push(`① 箱库直取：${plan.withdrawSummary.slice(0, maxRows).map((w) => `${zhName(w.item)}(${w.item})×${w.count}`).join('、')}`);
  } else {
    lines.push('① 箱库直取：随身已覆盖或箱库无对应库存');
  }

  if (plan.gather.length > 0) {
    lines.push(`② 仍缺原料采集：${plan.gather.slice(0, maxRows).map((g) => `${zhName(g.item)}(${g.item})缺 ${g.missing}（${g.how}）`).join('；')}`);
  } else {
    lines.push('② 原料状态：全部原料/成品已齐，可直接加工，无需外出采集');
  }

  if (plan.smelt.length > 0 || plan.craft.length > 0) {
    const proc: string[] = [];
    if (plan.smelt.length > 0) {
      proc.push(`烧炼[需${zhName(plan.recommendedFuel)} ${plan.totalFuelCoal}${plan.fuelMissing > 0 ? `，缺 ${plan.fuelMissing}` : ''}]: ${plan.smelt.slice(0, compact ? 3 : 6).map((s) => `${zhName(s.input)}×${s.count}→${zhName(s.output)}`).join('、')}`);
    }
    if (plan.craft.length > 0) {
      proc.push(`合成(由底向上): ${plan.craft.slice(0, compact ? 4 : 8).map((c) => `${zhName(c.output)}×${c.count}[${c.station}]`).join('→')}`);
    }
    lines.push(`③ 加工工序：${proc.join(' | ')}`);
  }

  if (plan.readyToExecuteLocal) {
    const dim = options.dimension ?? 'overworld';
    const payload: Record<string, unknown> = {
      dimension: dim,
      ...(plan.withdrawals.length > 0 ? {
        withdrawals: plan.withdrawals.slice(0, 8).map((w) => ({ chest: w.chest, item: w.item, count: w.count })),
      } : {}),
      ...(plan.smelt.length > 0 ? {
        smelts: plan.smelt.slice(0, 4).map((s) => ({ input: s.input, count: s.count, fuel: plan.recommendedFuel })),
      } : {}),
      ...(options.furnaceAt && plan.smelt.length > 0 ? { furnace: options.furnaceAt } : {}),
      ...(plan.craft.filter((c) => c.station !== '斧头右键剥皮').length > 0 ? {
        crafts: plan.craft.filter((c) => c.station !== '斧头右键剥皮').slice(0, 8).map((c) => ({ item: c.output, count: c.count })),
      } : {}),
    };
    lines.push(`④ 一键确定性执行（0 额外轮次）：mc_script {"routine":{"op":"run","id":"supply_chain"},"params":${JSON.stringify(payload)}}`);
  }

  return lines.join('\n');
}
