/**
 * 营地日常「烟火气」只读巡检与智能分箱路由（参考车万女仆 TaskTorch / TaskNormalFarm / TaskFeedAnimal / 仓管归类
 * 与 Baritone FarmProcess）。
 *
 * 设计约束：
 * - 纯本地同步只读扫描（<2ms），不触发 LLM、不动身体队列、零常驻提示词开销。
 * - 仅在 mc_options {intent:"inspire"} 抽签或 mc_bag {detail:"camp"} 查询时按需计算。
 */
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { FEED_ITEMS, metaOf, type FactBot, type FactEntity } from './animal-state.ts';
import type { ChestInventoryEntry } from './resource-planner.ts';
import { classifyItem, type ItemCategory } from './item-categories.ts';

export type CellXYZ = [number, number, number];

const NON_SPAWNABLE_EXACT = new Set([
  'air', 'cave_air', 'void_air', 'water', 'lava', 'bedrock', 'barrier', 'glass', 'tinted_glass',
  'ice', 'packed_ice', 'blue_ice', 'farmland', 'dirt_path', 'soul_sand', 'honey_block', 'slime_block',
  'chest', 'trapped_chest', 'ender_chest', 'barrel', 'furnace', 'blast_furnace', 'smoker',
  'crafting_table', 'stonecutter', 'anvil', 'chipped_anvil', 'damaged_anvil', 'enchanting_table',
  'brewing_stand', 'cauldron', 'composter', 'hopper', 'lectern', 'loom', 'grindstone', 'smithing_table',
  'scaffolding', 'ladder', 'torch', 'wall_torch', 'soul_torch', 'lantern', 'soul_lantern',
  'campfire', 'soul_campfire', 'snow', 'powder_snow', 'hay_block', 'moss_carpet',
]);

const NON_SPAWNABLE_SUFFIXES = [
  '_leaves', '_slab', '_stairs', '_fence', '_fence_gate', '_wall', '_door', '_trapdoor',
  '_carpet', '_bed', '_glass', '_glass_pane', '_sign', '_button', '_pressure_plate', '_rail',
];

const AIR_NAMES = new Set(['air', 'cave_air', 'void_air']);

export const FARM_CROP_MAX_AGE: Readonly<Record<string, number>> = Object.freeze({
  wheat: 7,
  carrots: 7,
  potatoes: 7,
  beetroots: 3,
});

export const FARM_CROP_SEEDS: Readonly<Record<string, string>> = Object.freeze({
  wheat: 'wheat_seeds',
  carrots: 'carrot',
  potatoes: 'potato',
  beetroots: 'beetroot_seeds',
});

export interface DarkFloorSpot {
  floor: CellXYZ;
  air: CellXYZ;
  light: number;
}

export interface HomesteadPulse {
  center: CellXYZ;
  radius: number;
  darkHotspots: DarkFloorSpot[];
  zeroLightCount: number;
  matureCrops: Array<{ at: CellXYZ; crop: string }>;
  emptyFarmland: CellXYZ[];
  breedablePairs: Array<{ species: string; adults: number; feedItem: string; carriedFeed: number }>;
  bagFreeSlots: number;
  carriedTorchCount: number;
  summaryLine: string;
}

export function isTorchSpawnableFloor(blockName: string, boundingBox?: string): boolean {
  const clean = blockName.replace(/^minecraft:/u, '');
  if (boundingBox !== undefined && boundingBox !== 'block') return false;
  if (NON_SPAWNABLE_EXACT.has(clean)) return false;
  if (NON_SPAWNABLE_SUFFIXES.some((s) => clean.endsWith(s))) return false;
  return true;
}

/** 贪心间距筛选暗处插火把点位：严格优先 0 照度刷怪点，再按距离近优先，任意两点间距 ≥ minSpacing。 */
export function pickSpacedTorchSpots(
  candidates: readonly DarkFloorSpot[],
  origin: CellXYZ,
  minSpacing = 6,
  maxCount = 8,
): DarkFloorSpot[] {
  const sorted = [...candidates].sort((a, b) => {
    const aZero = a.light === 0 ? 0 : 1;
    const bZero = b.light === 0 ? 0 : 1;
    if (aZero !== bZero) return aZero - bZero;
    if (a.light !== b.light) return a.light - b.light;
    const da = (a.air[0] - origin[0]) ** 2 + (a.air[1] - origin[1]) ** 2 + (a.air[2] - origin[2]) ** 2;
    const db = (b.air[0] - origin[0]) ** 2 + (b.air[1] - origin[1]) ** 2 + (b.air[2] - origin[2]) ** 2;
    return da - db;
  });
  const chosen: DarkFloorSpot[] = [];
  const minSq = minSpacing * minSpacing;
  for (const cand of sorted) {
    if (chosen.length >= maxCount) break;
    const tooClose = chosen.some((p) => {
      const dx = p.air[0] - cand.air[0];
      const dy = p.air[1] - cand.air[1];
      const dz = p.air[2] - cand.air[2];
      return dx * dx + dy * dy + dz * dz < minSq;
    });
    if (!tooClose) chosen.push(cand);
  }
  return chosen;
}

/** 最近邻蛇形排序，减少田间往返走动。 */
export function orderNearestCells<T extends { at: CellXYZ }>(items: readonly T[], start: CellXYZ): T[] {
  const pool = [...items];
  const ordered: T[] = [];
  let cur: CellXYZ = start;
  while (pool.length > 0) {
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < pool.length; i++) {
      const p = pool[i]!.at;
      const d = (p[0] - cur[0]) ** 2 + (p[1] - cur[1]) ** 2 + (p[2] - cur[2]) ** 2;
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    const [next] = pool.splice(bestIdx, 1);
    ordered.push(next!);
    cur = next!.at;
  }
  return ordered;
}

/** 轻量级本地只读营地烟火气巡检（2 格步长扫描照度，全量读取 12 格内耕地与附近动物）。 */
export function scanHomesteadPulse(
  bot: Bot,
  options: { center?: CellXYZ; radius?: number; lightThreshold?: number } = {},
): HomesteadPulse | null {
  const pos = bot.entity?.position;
  if (!pos || typeof bot.blockAt !== 'function') return null;
  const center: CellXYZ = options.center ?? [Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z)];
  const radius = Math.max(6, Math.min(16, Math.floor(options.radius ?? 12)));
  const lightThreshold = Math.max(0, Math.min(7, Math.floor(options.lightThreshold ?? 3)));

  // 1. Dark floor spots (2-block stride for speed: <= 600 block lookups)
  const rawDark: DarkFloorSpot[] = [];
  for (let dx = -radius; dx <= radius; dx += 2) {
    for (let dz = -radius; dz <= radius; dz += 2) {
      if (dx * dx + dz * dz > radius * radius) continue;
      for (let dy = 3; dy >= -3; dy--) {
        const ax = center[0] + dx;
        const ay = center[1] + dy;
        const az = center[2] + dz;
        const foot = bot.blockAt(new Vec3(ax, ay, az));
        if (!foot || !AIR_NAMES.has(foot.name)) continue;
        const below = bot.blockAt(new Vec3(ax, ay - 1, az));
        if (!below || !isTorchSpawnableFloor(below.name, below.boundingBox)) continue;
        const head = bot.blockAt(new Vec3(ax, ay + 1, az));
        if (!head || !AIR_NAMES.has(head.name)) continue;
        const light = typeof foot.light === 'number' && Number.isFinite(foot.light) ? foot.light : 15;
        if (light <= lightThreshold) {
          rawDark.push({ floor: [ax, ay - 1, az], air: [ax, ay, az], light });
        }
        break;
      }
    }
  }
  const darkHotspots = pickSpacedTorchSpots(rawDark, center, 6, 8);
  const zeroLightCount = darkHotspots.filter((s) => s.light === 0).length;

  // 2. Mature crops & bare farmland
  const matureCrops: Array<{ at: CellXYZ; crop: string }> = [];
  const emptyFarmland: CellXYZ[] = [];
  const farmRadius = Math.min(12, radius);
  const farmPositions = typeof bot.findBlocks === 'function'
    ? bot.findBlocks({
      point: new Vec3(center[0], center[1], center[2]),
      matching: (b) => b.name === 'farmland',
      maxDistance: farmRadius,
      count: 64,
    })
    : [];
  for (const fp of farmPositions) {
    const abovePos = new Vec3(fp.x, fp.y + 1, fp.z);
    const above = bot.blockAt(abovePos);
    if (!above) continue;
    const maxAge = FARM_CROP_MAX_AGE[above.name];
    if (maxAge !== undefined) {
      const rawAge = above.getProperties?.()?.age;
      const age = typeof rawAge === 'number' ? rawAge : typeof rawAge === 'string' && /^\d+$/.test(rawAge) ? Number(rawAge) : NaN;
      if (Number.isInteger(age) && age >= maxAge) {
        matureCrops.push({ at: [fp.x, fp.y + 1, fp.z], crop: above.name });
      }
    } else if (AIR_NAMES.has(above.name)) {
      emptyFarmland.push([fp.x, fp.y + 1, fp.z]);
    }
  }

  // 3. Inventory counts & free slots
  const carriedCounts = new Map<string, number>();
  const items = bot.inventory?.items?.() ?? [];
  for (const it of items) carriedCounts.set(it.name, (carriedCounts.get(it.name) ?? 0) + it.count);
  const storageSlots = bot.inventory?.slots?.slice(9, 45) ?? [];
  const bagFreeSlots = storageSlots.length === 36
    ? storageSlots.filter((s) => s == null).length
    : Math.max(0, 36 - items.length);
  const carriedTorchCount = carriedCounts.get('torch') ?? 0;

  // 4. Breedable adult animal pairs nearby (check FEED_ITEMS + carried stock)
  const speciesCounts = new Map<string, number>();
  const animalRadius = Math.min(18, radius + 4);
  for (const ent of Object.values(bot.entities ?? {})) {
    if (!ent || !ent.name || !ent.position) continue;
    if (!Object.hasOwn(FEED_ITEMS, ent.name)) continue;
    const dist = Math.hypot(ent.position.x - center[0], ent.position.y - center[1], ent.position.z - center[2]);
    if (dist > animalRadius) continue;
    const baby = metaOf(bot as unknown as FactBot, ent as unknown as FactEntity, 'baby');
    if (baby === true) continue;
    speciesCounts.set(ent.name, (speciesCounts.get(ent.name) ?? 0) + 1);
  }
  const breedablePairs: HomesteadPulse['breedablePairs'] = [];
  for (const [species, adults] of speciesCounts) {
    if (adults < 2 || adults >= 10) continue;
    const feeds = FEED_ITEMS[species] ?? [];
    const bestFeed = feeds.find((f) => (carriedCounts.get(f) ?? 0) >= 2) ?? feeds[0];
    if (!bestFeed) continue;
    breedablePairs.push({
      species,
      adults,
      feedItem: bestFeed,
      carriedFeed: carriedCounts.get(bestFeed) ?? 0,
    });
  }
  breedablePairs.sort((a, b) => Number(b.carriedFeed >= 2) - Number(a.carriedFeed >= 2) || b.adults - a.adults);

  const parts: string[] = [];
  if (darkHotspots.length > 0) parts.push(`暗处缺灯 ${darkHotspots.length} 处${zeroLightCount > 0 ? `（含 0 照度刷怪点 ${zeroLightCount} 处）` : ''}`);
  if (matureCrops.length > 0) parts.push(`成熟作物 ${matureCrops.length} 格可收种`);
  if (emptyFarmland.length > 0) parts.push(`空耕地 ${emptyFarmland.length} 格`);
  if (breedablePairs.length > 0) {
    const ready = breedablePairs.filter((p) => p.carriedFeed >= 2);
    parts.push(ready.length > 0
      ? `可立即喂养繁殖 ${ready.map((p) => `${p.species}(${p.adults}只)`).join('/')}`
      : `附近成年动物 ${breedablePairs.map((p) => `${p.species}(${p.adults}只)`).join('/')}`);
  }
  if (bagFreeSlots <= 8) parts.push(`背包空位偏紧（剩 ${bagFreeSlots} 格）`);

  const summaryLine = parts.length > 0
    ? `营地日常巡检（r=${radius}）：${parts.join('；')} — 可用 mc_script {"routine":{"op":"list","category":"homestead"}} 查看自运维脚本。`
    : `营地日常巡检（r=${radius}）：照明、农田、牧场与背包状态均良好。`;

  return {
    center,
    radius,
    darkHotspots,
    zeroLightCount,
    matureCrops: orderNearestCells(matureCrops, center),
    emptyFarmland,
    breedablePairs,
    bagFreeSlots,
    carriedTorchCount,
    summaryLine,
  };
}

export interface ChestTidyRule {
  at: CellXYZ;
  categories: ItemCategory[];
  items: string[];
}

/**
 * 根据已知箱子历史内容自动推导「同类归同箱」路由规则（供 camp_storage_tidy 使用）。
 * - 每只箱子提取出现最多的前 12 个物品作为精确亲和列表，以及主要物品大类（material / consumable / misc / tool）。
 */
export function inferCampChestRouting(chests: readonly ChestInventoryEntry[]): ChestTidyRule[] {
  const rules: ChestTidyRule[] = [];
  for (const ch of chests.slice(0, 8)) {
    const entries = Object.entries(ch.items)
      .filter(([, count]) => typeof count === 'number' && count > 0)
      .sort((a, b) => b[1] - a[1]);
    const catScores = new Map<ItemCategory, number>();
    for (const [name, count] of entries) {
      const cat = classifyItem({ name }).category;
      catScores.set(cat, (catScores.get(cat) ?? 0) + count);
    }
    const topCats = [...catScores.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 2)
      .map(([c]) => c);
    rules.push({
      at: [ch.at[0], ch.at[1], ch.at[2]],
      categories: topCats,
      items: entries.slice(0, 12).map(([name]) => name),
    });
  }
  return rules;
}
