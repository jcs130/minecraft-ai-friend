/**
 * 蓝图施工备料拆解器：委托给确定性零-Token 备料依赖树规划器（resource-planner.ts），
 * 把多材质蓝图的最终方块清单拆解为可执行的生存工序：
 * ① 随身与精确箱库坐标直取（成品/半成品/原料/燃料）
 * ② 原材料采集清单（自动扣减已有成品与半成品）
 * ③ 烧炼与合成工序（拓扑有序，含燃料估算与切石机/多炉提示）
 * ④ 施工辅材、专用泥土脚手架与工具准备
 * ⑤ 稀缺/异群系装饰料本地替代提示（replace_material）
 * ⑥ 原料齐备时给出零思考轮次的一键 supply_chain 执行参数
 */
import type { BlueprintStep, ItemTally } from './blueprint-plan.ts';
import { billForSteps } from './blueprint-plan.ts';
import type { SizeXYZ } from './blueprint.ts';
import { zhName } from './names.ts';
import {
  buildResourceDependencyPlan,
  type ChestInventoryEntry,
  type ResourceWithdrawLeg,
} from './resource-planner.ts';

export interface BlueprintPrepStock {
  carried?: ItemTally;
  stored?: ItemTally;
  chests?: readonly ChestInventoryEntry[];
  origin?: [number, number, number];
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
  chestWithdrawals?: ResourceWithdrawLeg[];
  gather: PrepGatherItem[];
  smelt: PrepSmeltTask[];
  craft: PrepCraftTask[];
  totalFuelCoal: number;
  fuelMissing: number;
  recommendedFuel?: 'coal' | 'charcoal';
  protectedItems?: string[];
  readyToExecuteLocal?: boolean;
  auxiliary: PrepAuxiliaryItem[];
  substitutions: PrepSubstitutionHint[];
}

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

  const dep = buildResourceDependencyPlan({
    label: target.name ? `${target.key}「${target.name}」` : target.key,
    targets: bill.lines.map((l) => ({ item: l.item, count: l.need })),
    carried: stock.carried,
    stored: stock.stored,
    chests: stock.chests,
    origin: stock.origin,
  });

  const substitutions: PrepSubstitutionHint[] = [];
  for (const line of bill.lines) {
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

  const smelt = dep.smelt;
  const totalFuelCoal = dep.totalFuelCoal;
  const fuelMissing = dep.fuelMissing;
  const craft = dep.craft;
  const gather = dep.gather;
  const withdraw = dep.withdrawSummary;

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
    ...(dep.withdrawals.length > 0 ? { chestWithdrawals: dep.withdrawals } : {}),
    gather,
    smelt,
    craft,
    totalFuelCoal,
    fuelMissing,
    recommendedFuel: dep.recommendedFuel,
    protectedItems: dep.protectedItems,
    readyToExecuteLocal: dep.readyToExecuteLocal,
    auxiliary,
    substitutions,
  };
}

/** 渲染可读、低噪音、可直接按阶段排工的备料拆解清单。 */
export function formatBlueprintPrepPlan(
  plan: BlueprintPrepPlan,
  options: { compact?: boolean; dimension?: string; furnaceAt?: [number, number, number] } = {},
): string {
  const compact = options.compact === true;
  const maxRows = compact ? 5 : 12;
  const lines: string[] = [
    `[施工备料拆解 · ${plan.key}${plan.name ? `「${plan.name}」` : ''}] 尺寸 ${plan.sizeXYZ.join('×')}，剩余 ${plan.remainingCells} 格 / ${plan.remainingSteps} 步`,
  ];

  if (plan.chestWithdrawals && plan.chestWithdrawals.length > 0) {
    const byChest = new Map<string, ResourceWithdrawLeg[]>();
    for (const w of plan.chestWithdrawals) {
      const k = `[${w.chest.join(',')}]`;
      const arr = byChest.get(k) ?? [];
      arr.push(w);
      byChest.set(k, arr);
    }
    const grouped = [...byChest.entries()].slice(0, compact ? 3 : 6).map(([k, legs]) =>
      `${k} 取 ${legs.slice(0, 4).map((l) => `${zhName(l.item)}(${l.item})×${l.count}[${l.role}]`).join('、')}`);
    lines.push(`① 箱库精确直取（mc_do take 或 supply_chain）：${grouped.join('；')}`);
  } else if (plan.withdraw.length > 0) {
    const items = plan.withdraw.slice(0, maxRows).map((w) => `${zhName(w.item)}(${w.item})×${w.count}[${w.role}]`);
    const more = plan.withdraw.length > maxRows ? ` 等 ${plan.withdraw.length} 项` : '';
    lines.push(`① 箱库直取（按来源核对，实体箱用 mc_do take）：${items.join('、')}${more}`);
  } else {
    lines.push('① 箱库直取：未分配取料，账外库存仍需核对');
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
    lines.push(`⑤ 本地快捷换料（可选，0 消耗）：${subRows.join('；')} — 用 mc_blueprint {"replace_material":{"key":"${plan.key}","only_unbuilt":true,"from":"${plan.substitutions[0]!.from}","to":"${plan.substitutions[0]!.suggestedTo}"}}`);
  }

  if (!compact && plan.readyToExecuteLocal) {
    const dim = options.dimension ?? 'overworld';
    const craftable = plan.craft.filter((c) => c.station !== '斧头右键剥皮').slice(0, 8);
    const payload: Record<string, unknown> = {
      dimension: dim,
      ...(plan.chestWithdrawals?.length ? {
        withdrawals: plan.chestWithdrawals.slice(0, 8).map((w) => ({ chest: w.chest, item: w.item, count: w.count })),
      } : {}),
      ...(plan.smelt.length > 0 ? {
        smelts: plan.smelt.slice(0, 4).map((s) => ({ input: s.input, count: s.count, fuel: plan.recommendedFuel ?? 'coal' })),
      } : {}),
      ...(options.furnaceAt && plan.smelt.length > 0 ? { furnace: options.furnaceAt } : {}),
      ...(craftable.length > 0 ? {
        crafts: craftable.map((c) => ({ item: c.output, count: c.count })),
      } : {}),
    };
    lines.push(`⑥ 一键确定性备料（0 额外思考轮次）：mc_script {"routine":{"op":"run","id":"supply_chain"},"params":${JSON.stringify(payload)}}`);
  }

  return lines.join('\n');
}
