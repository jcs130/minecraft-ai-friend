/**
 * 蓝图施工备料拆解器：把多材质蓝图的最终方块清单拆解为可执行的生存工序：
 * ① 随身与箱库直取（成品/半成品/原料）
 * ② 原材料采集清单（自动扣减已有成品与半成品）
 * ③ 烧炼与合成工序（拓扑有序，含燃料估算与切石机/多炉提示）
 * ④ 施工辅材、专用泥土脚手架与工具准备
 * ⑤ 稀缺/异群系装饰料本地替代提示（replace_material）
 */
import type { BlueprintPlan, BlueprintStep, ItemTally } from './blueprint-plan.ts';
import { billForSteps } from './blueprint-plan.ts';
import type { SizeXYZ } from './blueprint.ts';
import { zhName } from './names.ts';

export interface BlueprintPrepStock {
  carried?: ItemTally;
  stored?: ItemTally;
}

export interface PrepWithdrawItem {
  item: string;
  count: number;
  role: '成品' | '半成品' | '原料' | '辅材';
}

export interface PrepGatherItem {
  item: string;
  need: number;
  have: number;
  missing: number;
  how: string;
}

export interface PrepSmeltTask {
  input: string;
  output: string;
  count: number;
  fuelCoal: number;
}

export interface PrepCraftTask {
  output: string;
  count: number;
  inputs: Array<{ item: string; count: number }>;
  station: '工作台' | '切石机/工作台' | '斧头右键剥皮';
  depth: number;
}

export interface PrepAuxiliaryItem {
  label: string;
  item: string;
  recommended: number;
  carried: number;
  stored: number;
  note: string;
}

export interface PrepSubstitutionHint {
  from: string;
  missing: number;
  suggestedTo: string;
  reason: string;
}

export interface BlueprintPrepPlan {
  key: string;
  name: string | null;
  sizeXYZ: SizeXYZ;
  remainingSteps: number;
  remainingCells: number;
  withdraw: PrepWithdrawItem[];
  gather: PrepGatherItem[];
  smelt: PrepSmeltTask[];
  craft: PrepCraftTask[];
  totalFuelCoal: number;
  fuelMissing: number;
  auxiliary: PrepAuxiliaryItem[];
  substitutions: PrepSubstitutionHint[];
}

interface RecipeRule {
  kind: 'craft' | 'smelt' | 'strip';
  outputCount: number;
  inputs: Array<{ item: string; count: number }>;
  station?: '工作台' | '切石机/工作台' | '斧头右键剥皮';
}

const WOOD_SPECIES = ['oak', 'spruce', 'birch', 'jungle', 'acacia', 'dark_oak', 'mangrove', 'cherry'] as const;
const DYE_COLORS = [
  'white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray',
  'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black',
] as const;

const SCARCE_SUBSTITUTIONS: Readonly<Record<string, { to: string; reason: string }>> = {
  shroomlight: { to: 'lantern', reason: '下界菌光体难获取，可换灯笼或荧石' },
  glowstone: { to: 'lantern', reason: '下界荧石需进下界，可换灯笼' },
  white_terracotta: { to: 'birch_planks', reason: '染色陶瓦需烧黏土并配染料，可换白桦木板/平滑砂岩/圆石' },
  red_terracotta: { to: 'bricks', reason: '红陶瓦需黏土与红色染料，可换红砖/云杉木板' },
  purple_terracotta: { to: 'dark_oak_planks', reason: '紫陶瓦需黏土与紫色染料，可换深色橡木/深板岩砖' },
  terracotta: { to: 'spruce_planks', reason: '陶瓦需大量黏土烧制，可换本地木板或石砖' },
  cherry_planks: { to: 'spruce_planks', reason: '樱花木仅产于樱花林，可换本地木板' },
  stripped_cherry_log: { to: 'stripped_spruce_log', reason: '樱花原木仅产于樱花林，可换本地原木' },
  dark_oak_planks: { to: 'spruce_planks', reason: '深色橡木若当地稀缺，可换云杉/橡木木板' },
  stripped_dark_oak_log: { to: 'spruce_log', reason: '深色橡木原木若当地稀缺，可换本地原木' },
  purple_stained_glass: { to: 'glass', reason: '染色玻璃需染料，可换透明玻璃' },
  white_stained_glass: { to: 'glass', reason: '白染色玻璃需染料，可换透明玻璃' },
  lime_stained_glass: { to: 'glass', reason: '黄绿染色玻璃需染料，可换透明玻璃' },
  white_wool: { to: 'spruce_planks', reason: '白羊毛需剪羊，可换本地木板或平滑砂岩' },
  bricks: { to: 'stone_bricks', reason: '红砖需大量水底黏土烧制，可换石砖' },
};

const GATHER_HOW: Readonly<Record<string, string>> = {
  cobblestone: '挖石头/采矿',
  cobbled_deepslate: '深层挖深板岩',
  andesite: '挖安山岩矿脉',
  sand: '河岸/沙漠铲沙子',
  clay_ball: '河底/浅滩挖黏土块（1 块掉 4 黏土球）',
  clay: '精准采集或 4 黏土球合成黏土块',
  coal: '挖煤矿或熔炉烧原木制木炭',
  iron_ingot: '挖铁矿烧铁锭',
  wheat: '收割小麦',
  white_wool: '剪羊毛或 4 线合成',
  dirt: '就近铲泥土（建筑专用垫脚，勿用圆石）',
  scaffolding: '竹子+线合成（高层搭桥可选）',
};

function gatherHintFor(item: string): string {
  if (GATHER_HOW[item]) return GATHER_HOW[item];
  if (item.endsWith('_log')) return `砍对应树木采集${zhName(item)}`;
  if (item.endsWith('_dye')) return '采集对应花朵/材料合成染料';
  return `采集或箱库查找${zhName(item)}`;
}

/** 静态精确配方表（覆盖常见建材、木石加工、玻璃、灯笼与全部内置蓝图）。 */
function recipeFor(item: string): RecipeRule | null {
  // Stone & masonry
  if (item === 'stone') {
    return { kind: 'smelt', outputCount: 1, inputs: [{ item: 'cobblestone', count: 1 }] };
  }
  if (item === 'stone_bricks' || item === 'chiseled_stone_bricks') {
    return { kind: 'craft', outputCount: 4, inputs: [{ item: 'stone', count: 4 }], station: '切石机/工作台' };
  }
  if (item === 'stone_brick_slab') {
    return { kind: 'craft', outputCount: 6, inputs: [{ item: 'stone_bricks', count: 3 }], station: '切石机/工作台' };
  }
  if (item === 'stone_brick_stairs') {
    return { kind: 'craft', outputCount: 4, inputs: [{ item: 'stone_bricks', count: 6 }], station: '切石机/工作台' };
  }
  if (item === 'stone_brick_wall') {
    return { kind: 'craft', outputCount: 6, inputs: [{ item: 'stone_bricks', count: 6 }], station: '切石机/工作台' };
  }
  if (item === 'cobblestone_slab') {
    return { kind: 'craft', outputCount: 6, inputs: [{ item: 'cobblestone', count: 3 }], station: '切石机/工作台' };
  }
  if (item === 'cobblestone_stairs') {
    return { kind: 'craft', outputCount: 4, inputs: [{ item: 'cobblestone', count: 6 }], station: '切石机/工作台' };
  }
  if (item === 'cobblestone_wall') {
    return { kind: 'craft', outputCount: 6, inputs: [{ item: 'cobblestone', count: 6 }], station: '切石机/工作台' };
  }
  if (item === 'polished_andesite') {
    return { kind: 'craft', outputCount: 4, inputs: [{ item: 'andesite', count: 4 }], station: '切石机/工作台' };
  }
  if (item === 'polished_andesite_slab') {
    return { kind: 'craft', outputCount: 6, inputs: [{ item: 'polished_andesite', count: 3 }], station: '切石机/工作台' };
  }
  if (item === 'polished_deepslate') {
    return { kind: 'craft', outputCount: 4, inputs: [{ item: 'cobbled_deepslate', count: 4 }], station: '切石机/工作台' };
  }
  if (item === 'deepslate_bricks') {
    return { kind: 'craft', outputCount: 4, inputs: [{ item: 'polished_deepslate', count: 4 }], station: '切石机/工作台' };
  }
  if (item === 'deepslate_brick_slab') {
    return { kind: 'craft', outputCount: 6, inputs: [{ item: 'deepslate_bricks', count: 3 }], station: '切石机/工作台' };
  }
  if (item === 'deepslate_brick_wall') {
    return { kind: 'craft', outputCount: 6, inputs: [{ item: 'deepslate_bricks', count: 6 }], station: '切石机/工作台' };
  }
  if (item === 'bricks') {
    return { kind: 'craft', outputCount: 1, inputs: [{ item: 'brick', count: 4 }], station: '工作台' };
  }
  if (item === 'brick') {
    return { kind: 'smelt', outputCount: 1, inputs: [{ item: 'clay_ball', count: 1 }] };
  }
  if (item === 'brick_slab') {
    return { kind: 'craft', outputCount: 6, inputs: [{ item: 'bricks', count: 3 }], station: '切石机/工作台' };
  }
  if (item === 'sandstone') {
    return { kind: 'craft', outputCount: 1, inputs: [{ item: 'sand', count: 4 }], station: '工作台' };
  }
  if (item === 'smooth_sandstone') {
    return { kind: 'smelt', outputCount: 1, inputs: [{ item: 'sandstone', count: 1 }] };
  }
  if (item === 'cut_sandstone') {
    return { kind: 'craft', outputCount: 4, inputs: [{ item: 'sandstone', count: 4 }], station: '切石机/工作台' };
  }
  if (item === 'cut_sandstone_slab') {
    return { kind: 'craft', outputCount: 6, inputs: [{ item: 'cut_sandstone', count: 3 }], station: '切石机/工作台' };
  }
  if (item === 'terracotta') {
    return { kind: 'smelt', outputCount: 1, inputs: [{ item: 'clay', count: 1 }] };
  }
  if (item === 'clay') {
    return { kind: 'craft', outputCount: 1, inputs: [{ item: 'clay_ball', count: 4 }], station: '工作台' };
  }
  if (item === 'glass') {
    return { kind: 'smelt', outputCount: 1, inputs: [{ item: 'sand', count: 1 }] };
  }
  if (item === 'glass_pane') {
    return { kind: 'craft', outputCount: 16, inputs: [{ item: 'glass', count: 6 }], station: '工作台' };
  }
  if (item === 'lantern') {
    return { kind: 'craft', outputCount: 1, inputs: [{ item: 'torch', count: 1 }, { item: 'iron_nugget', count: 8 }], station: '工作台' };
  }
  if (item === 'iron_nugget') {
    return { kind: 'craft', outputCount: 9, inputs: [{ item: 'iron_ingot', count: 1 }], station: '工作台' };
  }
  if (item === 'torch') {
    return { kind: 'craft', outputCount: 4, inputs: [{ item: 'coal', count: 1 }, { item: 'stick', count: 1 }], station: '工作台' };
  }
  if (item === 'campfire') {
    return { kind: 'craft', outputCount: 1, inputs: [{ item: 'oak_log', count: 3 }, { item: 'stick', count: 3 }, { item: 'coal', count: 1 }], station: '工作台' };
  }
  if (item === 'hay_block') {
    return { kind: 'craft', outputCount: 1, inputs: [{ item: 'wheat', count: 9 }], station: '工作台' };
  }
  if (item === 'stick') {
    return { kind: 'craft', outputCount: 4, inputs: [{ item: 'oak_planks', count: 2 }], station: '工作台' };
  }

  for (const color of DYE_COLORS) {
    if (item === `${color}_terracotta`) {
      return { kind: 'craft', outputCount: 8, inputs: [{ item: 'terracotta', count: 8 }, { item: `${color}_dye`, count: 1 }], station: '工作台' };
    }
    if (item === `${color}_stained_glass`) {
      return { kind: 'craft', outputCount: 8, inputs: [{ item: 'glass', count: 8 }, { item: `${color}_dye`, count: 1 }], station: '工作台' };
    }
  }

  for (const wood of WOOD_SPECIES) {
    if (item === `${wood}_planks`) {
      return { kind: 'craft', outputCount: 4, inputs: [{ item: `${wood}_log`, count: 1 }], station: '工作台' };
    }
    if (item === `${wood}_slab`) {
      return { kind: 'craft', outputCount: 6, inputs: [{ item: `${wood}_planks`, count: 3 }], station: '工作台' };
    }
    if (item === `${wood}_stairs`) {
      return { kind: 'craft', outputCount: 4, inputs: [{ item: `${wood}_planks`, count: 6 }], station: '工作台' };
    }
    if (item === `${wood}_fence`) {
      return { kind: 'craft', outputCount: 3, inputs: [{ item: `${wood}_planks`, count: 4 }, { item: 'stick', count: 2 }], station: '工作台' };
    }
    if (item === `${wood}_fence_gate`) {
      return { kind: 'craft', outputCount: 1, inputs: [{ item: `${wood}_planks`, count: 2 }, { item: 'stick', count: 4 }], station: '工作台' };
    }
    if (item === `${wood}_door`) {
      return { kind: 'craft', outputCount: 3, inputs: [{ item: `${wood}_planks`, count: 6 }], station: '工作台' };
    }
    if (item === `${wood}_trapdoor`) {
      return { kind: 'craft', outputCount: 2, inputs: [{ item: `${wood}_planks`, count: 6 }], station: '工作台' };
    }
    if (item === `stripped_${wood}_log`) {
      return { kind: 'strip', outputCount: 1, inputs: [{ item: `${wood}_log`, count: 1 }], station: '斧头右键剥皮' };
    }
    if (item === `stripped_${wood}_wood`) {
      return { kind: 'craft', outputCount: 3, inputs: [{ item: `stripped_${wood}_log`, count: 4 }], station: '工作台' };
    }
  }

  return null;
}

function stockQty(tally: ItemTally | undefined, item: string): number {
  const v = tally?.[item];
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.floor(v)) : 0;
}

function stockFamilyQty(tally: ItemTally | undefined, suffix: string): number {
  let sum = 0;
  for (const [k, v] of Object.entries(tally ?? {})) {
    if ((k === suffix || k.endsWith(`_${suffix}`)) && typeof v === 'number' && Number.isFinite(v)) {
      sum += Math.max(0, Math.floor(v));
    }
  }
  return sum;
}

function stockFuelQty(tally: ItemTally | undefined): number {
  return stockQty(tally, 'coal') + stockQty(tally, 'charcoal');
}

function stockDedicatedScaffoldQty(tally: ItemTally | undefined): number {
  return stockQty(tally, 'dirt') + stockQty(tally, 'coarse_dirt') + stockQty(tally, 'rooted_dirt') + stockQty(tally, 'mud');
}

/**
 * 为已装载蓝图生成完整的“取仓 → 采原料 → 烧炼/合成加工 → 辅材脚手架/工具”四段施工备料计划。
 */
export function buildBlueprintPrepPlan(
  target: { key: string; name?: string | null; sizeXYZ: SizeXYZ; steps: readonly BlueprintStep[] },
  stock: BlueprintPrepStock = {},
): BlueprintPrepPlan {
  const bill = billForSteps(target.steps, stock);
  const remainingCells = target.steps.reduce((sum, step) => sum + step.cells, 0);

  // 可消耗库存池（先扣随身，再扣箱库并登记取仓清单）
  const availCarried = new Map<string, number>();
  const availStored = new Map<string, number>();
  for (const [k, v] of Object.entries(stock.carried ?? {})) {
    if (typeof v === 'number' && v > 0) availCarried.set(k, Math.floor(v));
  }
  for (const [k, v] of Object.entries(stock.stored ?? {})) {
    if (typeof v === 'number' && v > 0) availStored.set(k, Math.floor(v));
  }

  const withdrawMap = new Map<string, { count: number; role: PrepWithdrawItem['role'] }>();
  const recordWithdraw = (item: string, count: number, role: PrepWithdrawItem['role']) => {
    if (count <= 0) return;
    const prev = withdrawMap.get(item);
    if (prev) prev.count += count;
    else withdrawMap.set(item, { count, role });
  };

  const consumeFromStock = (item: string, need: number, role: PrepWithdrawItem['role']): number => {
    let rem = need;
    const c = availCarried.get(item) ?? 0;
    if (c > 0) {
      const takeC = Math.min(c, rem);
      availCarried.set(item, c - takeC);
      rem -= takeC;
    }
    if (rem > 0) {
      const s = availStored.get(item) ?? 0;
      if (s > 0) {
        const takeS = Math.min(s, rem);
        availStored.set(item, s - takeS);
        recordWithdraw(item, takeS, role);
        rem -= takeS;
      }
    }
    return rem;
  };

  const smeltMap = new Map<string, PrepSmeltTask>();
  const craftMap = new Map<string, PrepCraftTask>();
  const rawNeedMap = new Map<string, number>();
  const rawMissingMap = new Map<string, number>();
  const substitutions: PrepSubstitutionHint[] = [];

  const addCraft = (
    output: string,
    count: number,
    inputs: Array<{ item: string; count: number }>,
    station: PrepCraftTask['station'],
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

  const addSmelt = (input: string, output: string, count: number) => {
    const prev = smeltMap.get(output);
    if (prev) {
      prev.count += count;
      prev.fuelCoal = Math.ceil(prev.count / 8);
    } else {
      smeltMap.set(output, { input, output, count, fuelCoal: Math.ceil(count / 8) });
    }
  };

  const resolveItem = (item: string, need: number, depth: number, visiting: Set<string>): void => {
    if (need <= 0) return;
    const role: PrepWithdrawItem['role'] = depth === 0 ? '成品' : recipeFor(item) ? '半成品' : '原料';
    const short = consumeFromStock(item, need, role);
    if (short <= 0) return;

    const rule = !visiting.has(item) ? recipeFor(item) : null;
    if (!rule) {
      rawNeedMap.set(item, (rawNeedMap.get(item) ?? 0) + need);
      rawMissingMap.set(item, (rawMissingMap.get(item) ?? 0) + short);
      return;
    }

    const batches = Math.ceil(short / rule.outputCount);
    const produced = batches * rule.outputCount;
    const batchInputs = rule.inputs.map((inp) => ({ item: inp.item, count: inp.count * batches }));

    if (rule.kind === 'smelt') {
      addSmelt(batchInputs[0]!.item, item, produced);
    } else {
      addCraft(item, produced, batchInputs, rule.station ?? '工作台', depth);
    }

    const nextVisiting = new Set(visiting);
    nextVisiting.add(item);
    for (const inp of batchInputs) {
      resolveItem(inp.item, inp.count, depth + 1, nextVisiting);
    }
  };

  for (const line of bill.lines) {
    resolveItem(line.item, line.need, 0, new Set());
    if (line.missing > 0 && SCARCE_SUBSTITUTIONS[line.item]) {
      const sub = SCARCE_SUBSTITUTIONS[line.item]!;
      substitutions.push({
        from: line.item,
        missing: line.missing,
        suggestedTo: sub.to,
        reason: sub.reason,
      });
    }
  }

  const smelt = [...smeltMap.values()].sort((a, b) => b.count - a.count || a.output.localeCompare(b.output));
  const totalFuelCoal = smelt.reduce((sum, s) => sum + s.fuelCoal, 0);
  let fuelMissing = 0;
  if (totalFuelCoal > 0) {
    const haveCoalC = availCarried.get('coal') ?? 0;
    const haveCharC = availCarried.get('charcoal') ?? 0;
    let rem = totalFuelCoal;
    const useCoalC = Math.min(haveCoalC, rem);
    availCarried.set('coal', haveCoalC - useCoalC);
    rem -= useCoalC;
    const useCharC = Math.min(haveCharC, rem);
    availCarried.set('charcoal', haveCharC - useCharC);
    rem -= useCharC;
    if (rem > 0) {
      const haveCoalS = availStored.get('coal') ?? 0;
      const useCoalS = Math.min(haveCoalS, rem);
      availStored.set('coal', haveCoalS - useCoalS);
      recordWithdraw('coal', useCoalS, '辅材');
      rem -= useCoalS;
    }
    if (rem > 0) {
      const haveCharS = availStored.get('charcoal') ?? 0;
      const useCharS = Math.min(haveCharS, rem);
      availStored.set('charcoal', haveCharS - useCharS);
      recordWithdraw('charcoal', useCharS, '辅材');
      rem -= useCharS;
    }
    fuelMissing = rem;
    if (fuelMissing > 0) {
      rawNeedMap.set('coal', (rawNeedMap.get('coal') ?? 0) + totalFuelCoal);
      rawMissingMap.set('coal', (rawMissingMap.get('coal') ?? 0) + fuelMissing);
    }
  }

  // Sort craft tasks bottom-up (deepest raw->intermediate first, final shaped blocks last!)
  const craft = [...craftMap.values()].sort((a, b) => b.depth - a.depth || b.count - a.count || a.output.localeCompare(b.output));

  const gather: PrepGatherItem[] = [...rawMissingMap.entries()]
    .filter(([, missing]) => missing > 0)
    .map(([item, missing]) => {
      const have = stockQty(stock.carried, item) + stockQty(stock.stored, item);
      const need = Math.max(missing, rawNeedMap.get(item) ?? missing);
      return { item, need, have, missing, how: gatherHintFor(item) };
    })
    .sort((a, b) => b.missing - a.missing || a.item.localeCompare(b.item));

  const withdraw: PrepWithdrawItem[] = [...withdrawMap.entries()]
    .map(([item, rec]) => ({ item, count: rec.count, role: rec.role }))
    .sort((a, b) => b.count - a.count || a.item.localeCompare(b.item));

  // Auxiliary scaffolding, tools, torches, and workstations
  const auxiliary: PrepAuxiliaryItem[] = [];
  const [, sizeY] = target.sizeXYZ;
  if (sizeY >= 5 || remainingCells >= 120) {
    const recDirt = Math.min(128, Math.max(32, sizeY * 6));
    const carriedDirt = stockDedicatedScaffoldQty(stock.carried);
    const storedDirt = stockDedicatedScaffoldQty(stock.stored);
    const note = carriedDirt >= recDirt
      ? '随身专用泥土垫脚充足（严禁用圆石/木板建材垫脚）'
      : storedDirt > 0
        ? `建筑模式仅用泥土类垫脚，先从箱子取泥土或就近铲补至 ${recDirt} 块`
        : `建筑模式仅用泥土类垫脚，开工前就近铲 ${Math.max(16, recDirt - carriedDirt)} 块泥土备脚手架`;
    auxiliary.push({
      label: '专用泥土脚手架',
      item: 'dirt',
      recommended: recDirt,
      carried: carriedDirt,
      stored: storedDirt,
      note: sizeY >= 12 ? `${note}（高达 ${sizeY} 格，有竹子也可另备竹脚手架）` : note,
    });
  }

  const hasMasonry = bill.lines.some((l) => /stone|brick|andesite|deepslate|sandstone|terracotta/.test(l.item));
  const hasWood = bill.lines.some((l) => /planks|log|wood|fence|slab|stairs/.test(l.item));
  if (hasMasonry) {
    auxiliary.push({
      label: '镐子（采石/清错块）',
      item: 'pickaxe',
      recommended: 1,
      carried: stockFamilyQty(stock.carried, 'pickaxe'),
      stored: stockFamilyQty(stock.stored, 'pickaxe'),
      note: '推荐铁镐及以上，兼顾采石与清理冲突块',
    });
  }
  if (hasWood) {
    auxiliary.push({
      label: '斧头（砍树/木构施工）',
      item: 'axe',
      recommended: 1,
      carried: stockFamilyQty(stock.carried, 'axe'),
      stored: stockFamilyQty(stock.stored, 'axe'),
      note: bill.lines.some((l) => l.item.startsWith('stripped_'))
        ? '砍树并可右键给原木剥皮（或 replace_material 换普通原木省剥皮）'
        : '砍树备木及清理错放木块',
    });
  }
  auxiliary.push({
    label: '铲子（整平地基/挖泥土沙子）',
    item: 'shovel',
    recommended: 1,
    carried: stockFamilyQty(stock.carried, 'shovel'),
    stored: stockFamilyQty(stock.stored, 'shovel'),
    note: '开工前 level 整平与挖脚手架泥土/沙子',
  });
  const recTorch = Math.min(32, Math.max(12, Math.ceil(remainingCells / 30)));
  auxiliary.push({
    label: '工地照明火把',
    item: 'torch',
    recommended: recTorch,
    carried: stockQty(stock.carried, 'torch'),
    stored: stockQty(stock.stored, 'torch'),
    note: '夜间持续施工防刷怪',
  });
  if (smelt.length > 0) {
    const totalSmeltCount = smelt.reduce((sum, s) => sum + s.count, 0);
    const recFurnaces = totalSmeltCount >= 128 ? 4 : totalSmeltCount >= 48 ? 2 : 1;
    auxiliary.push({
      label: '熔炉与燃料',
      item: 'furnace',
      recommended: recFurnaces,
      carried: stockQty(stock.carried, 'furnace'),
      stored: stockQty(stock.stored, 'furnace'),
      note: `共需烧炼 ${totalSmeltCount} 块（约需煤炭/木炭 ${totalFuelCoal}，当前可用燃料 ${stockFuelQty(stock.carried) + stockFuelQty(stock.stored)}）；${recFurnaces > 1 ? `建议并排 ${recFurnaces} 台熔炉并行烧炼提速` : '1 台熔炉即可'}`,
    });
  }
  const hasStoneCuts = craft.some((c) => c.station === '切石机/工作台');
  if (hasStoneCuts) {
    auxiliary.push({
      label: '切石机（可选省料）',
      item: 'stonecutter',
      recommended: 1,
      carried: stockQty(stock.carried, 'stonecutter'),
      stored: stockQty(stock.stored, 'stonecutter'),
      note: '切石砖/半砖/楼梯/石墙 1:1 零浪费（无切石机也可用工作台合成）',
    });
  }

  return {
    key: target.key,
    name: target.name ?? null,
    sizeXYZ: [...target.sizeXYZ],
    remainingSteps: target.steps.length,
    remainingCells,
    withdraw,
    gather,
    smelt,
    craft,
    totalFuelCoal,
    fuelMissing,
    auxiliary,
    substitutions,
  };
}

/** 渲染可读、低噪音、可直接按阶段排工的备料拆解清单。 */
export function formatBlueprintPrepPlan(plan: BlueprintPrepPlan, options: { compact?: boolean } = {}): string {
  const compact = options.compact === true;
  const maxRows = compact ? 5 : 12;
  const lines: string[] = [
    `[施工备料拆解 · ${plan.key}${plan.name ? `「${plan.name}」` : ''}] 尺寸 ${plan.sizeXYZ.join('×')}，剩余 ${plan.remainingCells} 格 / ${plan.remainingSteps} 步`,
  ];

  if (plan.withdraw.length > 0) {
    const items = plan.withdraw.slice(0, maxRows).map((w) => `${zhName(w.item)}(${w.item})×${w.count}[${w.role}]`);
    const more = plan.withdraw.length > maxRows ? ` 等 ${plan.withdraw.length} 项` : '';
    lines.push(`① 箱库直取（mc_do take，支持单步 1-1728）：${items.join('、')}${more}`);
  } else {
    lines.push('① 箱库直取：无需额外从箱子取料（或箱账暂无对应库存）');
  }

  if (plan.gather.length > 0) {
    const items = plan.gather.slice(0, maxRows).map((g) => `${zhName(g.item)}(${g.item})还缺 ${g.missing}（${g.how}）`);
    const more = plan.gather.length > maxRows ? ` 等 ${plan.gather.length} 项` : '';
    lines.push(`② 原料采集（先采源头再加工）：${items.join('；')}${more}`);
  } else {
    lines.push('② 原料采集：现有成品+原料已齐，无需外出采集');
  }

  if (plan.smelt.length > 0 || plan.craft.length > 0) {
    const proc: string[] = [];
    if (plan.smelt.length > 0) {
      const sText = plan.smelt.slice(0, compact ? 3 : 8)
        .map((s) => `${zhName(s.input)}×${s.count}→${zhName(s.output)}(煤${s.fuelCoal})`)
        .join('、');
      proc.push(`烧炼[共需煤/木炭 ${plan.totalFuelCoal}${plan.fuelMissing > 0 ? `，缺 ${plan.fuelMissing}` : ''}]: ${sText}`);
    }
    if (plan.craft.length > 0) {
      const cText = plan.craft.slice(0, compact ? 4 : 10)
        .map((c) => `${c.inputs.map((i) => `${zhName(i.item)}×${i.count}`).join('+')}→${zhName(c.output)}×${c.count}[${c.station}]`)
        .join('；');
      proc.push(`合成加工(按顺序): ${cText}`);
    }
    lines.push(`③ 加工工序：${proc.join(' | ')}`);
  } else {
    lines.push('③ 加工工序：成品已齐，无需烧炼或合成');
  }

  if (plan.auxiliary.length > 0) {
    const auxRows = (compact ? plan.auxiliary.slice(0, 3) : plan.auxiliary)
      .map((a) => `${a.label}(建议 ${a.recommended}，随身 ${a.carried}/箱 ${a.stored}：${a.note})`);
    lines.push(`④ 辅材/脚手架/工具：${auxRows.join('；')}`);
  }

  if (plan.substitutions.length > 0) {
    const subRows = plan.substitutions.slice(0, compact ? 2 : 5)
      .map((s) => `${s.from}(缺${s.missing})→可换 ${s.suggestedTo}（${s.reason}）`);
    lines.push(`⑤ 本地快捷换料（可选，0 消耗）：${subRows.join('；')} — 用 mc_blueprint {"replace_material":{"key":"${plan.key}","from":"${plan.substitutions[0]!.from}","to":"${plan.substitutions[0]!.suggestedTo}"}}`);
  }

  return lines.join('\n');
}
