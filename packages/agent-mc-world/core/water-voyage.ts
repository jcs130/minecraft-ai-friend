/**
 * 通用 Minecraft 水路出海准备、小水沟识别、已确认岸点跟踪与水中重复失败断路器。
 *
 * 严格依赖当前已加载与真视线观测到的方块/实体/背包事实；不透视未加载区块，不写死任何服务器或角色设定。
 */
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { isAnyBoatEntityName, isPlainBoatEntityName } from './boat-entities.ts';
import { recentParkedBoat } from './boat-docking.ts';
import { observedBlock, observedEntity } from './perception-sight.ts';
import { bodyInWater, canSeeEntity, headInWater, WATER_BLOCKS } from './terrain.ts';
import { loadedDryBankCell } from './water-reflex-route.ts';
import { worldDimensionOf } from './world-scope.ts';
import { zhName } from './names.ts';
import { itemsInReach } from './inventory.ts';
import { resolveAnchors, type Anchor } from './geometry.ts';

export type WaterCrossingKind = 'none' | 'ditch' | 'long_water';

export interface WaterCrossingAssessment {
  kind: WaterCrossingKind;
  waterBlocks: number;
  entryDistance: number | null;
  firstWaterCell: [number, number, number] | null;
  lastShoreCell: [number, number, number] | null;
  oppositeBank: [number, number, number] | null;
  openEnded: boolean;
  targetDistance: number;
}

export interface ConfirmedShore {
  at: [number, number, number];
  observedAtMs: number;
  nearWater: boolean;
}

export interface ReturnShoreGuidance {
  at: [number, number, number];
  distanceBlocks: number;
  direction: string;
  source: 'nearby-observed' | 'last-confirmed-shore';
  /** Feet Y over the local water column when the dry destination is higher. */
  raisedAboveY?: number;
}

export type WaterFailureCategory =
  | 'craft_in_water'
  | 'swim_blocked'
  | 'goto_water_blocked'
  | 'boat_place_blocked'
  | 'boat_mount_blocked'
  | 'water_build_or_dig';

export interface VisibleEmptyBoat {
  entityId: number;
  name: string;
  distance: number;
  at: [number, number, number];
}

export type ShoreEmbarkationDecision =
  | { action: 'proceed'; crossing: WaterCrossingAssessment }
  | { action: 'use_carried_boat'; boatName: string; crossing: WaterCrossingAssessment; message: string }
  | { action: 'use_nearby_boat'; boat: VisibleEmptyBoat; crossing: WaterCrossingAssessment; message: string }
  | {
      action: 'craft_boat_on_shore';
      woodSummary: string;
      needsCraftingTable: boolean;
      freeSlots: number | null;
      crossing: WaterCrossingAssessment;
      message: string;
    }
  | { action: 'warn_no_wood'; crossing: WaterCrossingAssessment; message: string };

const COMPASS_8 = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'] as const;
/** 超过此连续水面宽度（或 ≥10 格且视野尽头仍为水面）视为需要船只规划的长距离水路。 */
export const LONG_WATER_MIN_BLOCKS = 14;
export const LONG_WATER_OPEN_ENDED_BLOCKS = 10;
/** 小水沟上限：连续水面 ≤10 格且可见对岸干燥落脚点时直接涉水/游过，不造船不放船。 */
export const DITCH_MAX_WATER_BLOCKS = 10;
/** 无船连续泡水超过此时长（或 15 秒内已漂移 ≥48 格）后，拦停继续用 goto 往开阔远海漂移。 */
export const OPEN_WATER_DRIFT_MS = 45_000;
export const OPEN_WATER_DRIFT_FAST_MS = 15_000;
export const OPEN_WATER_DRIFT_BLOCKS = 48;

export function compassDirectionFromDelta(dx: number, dz: number): string {
  if (!Number.isFinite(dx) || !Number.isFinite(dz) || (Math.abs(dx) < 1e-6 && Math.abs(dz) < 1e-6)) return '原地';
  return COMPASS_8[(Math.round(Math.atan2(dx, -dz) / (Math.PI / 4)) + 8) % 8]!;
}

export function isPlainBoatItemName(name: string): boolean {
  const n = String(name ?? '').toLowerCase();
  return (n === 'boat' || n.endsWith('_boat') || n.endsWith('_raft')) && !n.includes('chest');
}

export function isAnyBoatItemName(name: string): boolean {
  return /(?:^|_)(?:boat|chest_boat|raft|chest_raft)$/i.test(String(name ?? ''));
}

/** Only suggest placement for an identified, carried boat. No action is sent. */
export function carriedBoatUseHint(name: string): string {
  if (!isAnyBoatItemName(name)) return '';
  return '若要乘这艘，无需 take，靠近开阔水面用 ' + JSON.stringify({skill:'use',item:name}) + ' 放船，确认入水后再 ride。';
}

export function carriedBoatItems(bot: Bot, plainOnly = false): Array<{ name: string; count: number }> {
  const items = typeof bot.inventory?.items === 'function' ? itemsInReach(bot) : [];
  const counts = new Map<string, number>();
  for (const item of items) {
    if (!item?.name || !(item.count > 0)) continue;
    if (plainOnly ? !isPlainBoatItemName(item.name) : !isAnyBoatItemName(item.name)) continue;
    counts.set(item.name, (counts.get(item.name) ?? 0) + item.count);
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => Number(isPlainBoatItemName(b.name)) - Number(isPlainBoatItemName(a.name)) || a.name.localeCompare(b.name));
}

export function visibleEmptyBoatsNear(bot: Bot, maxRange = 12, plainOnly = false): VisibleEmptyBoat[] {
  const me = bot.entity?.position;
  if (!me || !bot.entities) return [];
  const results: VisibleEmptyBoat[] = [];
  for (const entity of Object.values(bot.entities)) {
    if (!entity || entity === bot.entity || entity.isValid === false || !entity.position) continue;
    if (!Number.isSafeInteger(entity.id)) continue;
    if (plainOnly ? !isPlainBoatEntityName(entity.name) : !isAnyBoatEntityName(entity.name)) continue;
    const dist = entity.position.distanceTo(me);
    if (!Number.isFinite(dist) || dist > maxRange) continue;
    const passengers = [
      ...(Array.isArray(entity.passengers) ? entity.passengers : []),
      ...Object.values(bot.entities).filter((e) => e?.vehicle === entity),
    ];
    if (passengers.length > 0) continue;
    const seen = typeof bot.blockAt === 'function'
      ? (observedEntity(bot, entity, false) || (typeof bot.world?.raycast === 'function' && canSeeEntity(bot, entity)))
      : true;
    if (!seen) continue;
    results.push({
      entityId: entity.id,
      name: String(entity.name ?? 'boat'),
      distance: Math.round(dist * 10) / 10,
      at: [Math.floor(entity.position.x), Math.floor(entity.position.y), Math.floor(entity.position.z)],
    });
  }
  return results.sort((a, b) => a.distance - b.distance);
}

const BOAT_WOOD_STEMS = [
  'oak', 'spruce', 'birch', 'jungle', 'acacia', 'dark_oak', 'mangrove', 'cherry', 'pale_oak', 'bamboo',
] as const;

export function carriedBoatWoodSummary(bot: Bot): {
  canCraftBoat: boolean;
  needsCraftingTable: boolean;
  freeSlots: number | null;
  summary: string;
  /** Minimum plank equivalents; the same-species shortage is part of the total. */
  shortage?:{same:number;total:number;species:string|null};
} {
  const items = typeof bot.inventory?.items === 'function' ? itemsInReach(bot) : [];
  const counts = new Map<string, number>();
  for (const item of items) {
    if (!item?.name || !(item.count > 0)) continue;
    counts.set(item.name, (counts.get(item.name) ?? 0) + item.count);
  }
  const hasTableInBag = (counts.get('crafting_table') ?? 0) > 0;
  const tableBlock = bot.registry?.blocksByName?.['crafting_table'];
  const hasTableNearby = Boolean(
    tableBlock && typeof bot.findBlocks === 'function'
      && bot.findBlocks({ matching: tableBlock.id, maxDistance: 12, count: 1 }).length > 0,
  );
  const needsCraftingTable = !hasTableInBag && !hasTableNearby;

  let bestSpecies: string | null = null;
  let bestPlanksTotal = 0;
  const parts: string[] = [];

  for (const species of BOAT_WOOD_STEMS) {
    const planks = counts.get(`${species}_planks`) ?? 0;
    const rawLogs = species === 'bamboo'
      ? (counts.get('bamboo_block') ?? 0) * 2
      : ((counts.get(`${species}_log`) ?? 0)
        + (counts.get(`stripped_${species}_log`) ?? 0)
        + (counts.get(`${species}_wood`) ?? 0)
        + (counts.get(`stripped_${species}_wood`) ?? 0)) * 4;
    const total = planks + rawLogs;
    if (total <= 0) continue;
    if (planks > 0) parts.push(`${zhName(`${species}_planks`)}×${planks}`);
    if (rawLogs > 0) {
      const logKey = species === 'bamboo' ? 'bamboo_block' : `${species}_log`;
      const logCount = counts.get(logKey) ?? Math.ceil(rawLogs / (species === 'bamboo' ? 2 : 4));
      parts.push(`${zhName(logKey)}×${logCount}`);
    }
    if (total > bestPlanksTotal) {
      bestPlanksTotal = total;
      bestSpecies = species;
    }
  }
  // 5 planks for the boat; +4 if a crafting table also needs to be crafted from same or any planks.
  const anyPlanksTotal = [...counts.entries()].reduce((sum, [name, count]) => {
    if (name.endsWith('_planks')) return sum + count;
    if (name.endsWith('_log') || name.endsWith('_wood') || name.endsWith('_stem') || name.endsWith('_hyphae')) return sum + count * 4;
    if (name === 'bamboo_block') return sum + count * 2;
    return sum;
  }, 0);
  const canCraftBoat = Boolean(
    bestSpecies && bestPlanksTotal >= 5 && (!needsCraftingTable || anyPlanksTotal >= 9),
  );
  const freeSlots = typeof bot.inventory?.emptySlotCount === 'function' ? bot.inventory.emptySlotCount() : null;
  return {
    canCraftBoat,
    needsCraftingTable,
    freeSlots,
    summary: parts.slice(0, 4).join('、') || '无足够同木种木料',
    ...(!canCraftBoat ? {shortage:{same:Math.max(0,5-bestPlanksTotal),
      total:Math.max(0,5-bestPlanksTotal,(needsCraftingTable?9:5)-anyPlanksTotal),species:bestSpecies}} : {}),
  };
}

function columnWaterAt(bot: Bot, x: number, baseY: number, z: number): number | null {
  for (const dy of [1, 0, -1, -2]) {
    const y = baseY + dy;
    const blk = bot.blockAt(new Vec3(x, y, z), false);
    if (!blk) return null;
    if (WATER_BLOCKS.has(blk.name)) return y;
  }
  return null;
}

function columnDryLandingAt(bot: Bot, x: number, baseY: number, z: number): [number, number, number] | null {
  for (const dy of [2, 1, 0, -1, -2]) {
    const cell = { x, y: baseY + dy, z };
    if (loadedDryBankCell(bot, cell)) return [cell.x, cell.y, cell.z];
  }
  return null;
}

/**
 * 沿目标或朝向采样当前已加载方块，区分「无水 / 小水沟(≤10格且可见对岸) / 长距离水路(≥14格或无对岸开阔水面)」。
 */
export function classifyWaterCrossing(
  bot: Bot,
  target: { x: number; y?: number; z: number } | { dx: number; dz: number },
  opts?: { maxScan?: number },
): WaterCrossingAssessment {
  const pos = bot.entity?.position;
  if (!pos || typeof bot.blockAt !== 'function') {
    return { kind: 'none', waterBlocks: 0, entryDistance: null, firstWaterCell: null, lastShoreCell: null, oppositeBank: null, openEnded: false, targetDistance: 0 };
  }
  let dx: number;
  let dz: number;
  let targetDistance: number;
  if ('dx' in target) {
    const mag = Math.hypot(target.dx, target.dz);
    if (mag < 1e-6) {
      return { kind: 'none', waterBlocks: 0, entryDistance: null, firstWaterCell: null, lastShoreCell: null, oppositeBank: null, openEnded: false, targetDistance: 0 };
    }
    dx = target.dx / mag;
    dz = target.dz / mag;
    targetDistance = opts?.maxScan ?? 32;
  } else {
    const rawDx = target.x - pos.x;
    const rawDz = target.z - pos.z;
    targetDistance = Math.hypot(rawDx, rawDz);
    if (targetDistance < 1e-6) {
      return { kind: 'none', waterBlocks: 0, entryDistance: null, firstWaterCell: null, lastShoreCell: null, oppositeBank: null, openEnded: false, targetDistance: 0 };
    }
    dx = rawDx / targetDistance;
    dz = rawDz / targetDistance;
  }

  const scanLimit = opts?.maxScan ?? 32;
  const targetScan = Math.min(scanLimit, Math.max(1, Math.ceil(targetDistance)));
  const maxLoopScan = Math.min(scanLimit + 12, 48);
  const baseY = Math.floor(pos.y);
  let waterBlocks = 0;
  let maxWaterRun = 0;
  let currentWaterRun = 0;
  let entryDistance: number | null = null;
  let firstWaterCell: [number, number, number] | null = null;
  let lastShoreCell: [number, number, number] | null = null;
  let oppositeBank: [number, number, number] | null = null;
  let openEnded = false;
  let lastColumnKey = '';

  // 先扫描到目标距离；若目标落在未见对岸的水面中，沿同一方向继续前探完整水面宽度（离岸 ≥4 格出发时补足入水后的 30 格水面扫描），
  // 防止离岸 8–12 格出发时因总距截断把 20–30 格有限河道误判为无尽开阔水域。
  for (let d = 0; d <= maxLoopScan; d++) {
    const effectiveLimit = entryDistance !== null && entryDistance >= 4
      ? Math.min(maxLoopScan, entryDistance + Math.min(scanLimit, 30))
      : scanLimit;
    if (d > effectiveLimit) break;
    if (d > targetScan && (entryDistance === null || oppositeBank !== null || currentWaterRun === 0)) {
      break;
    }
    const cx = Math.floor(pos.x + dx * d);
    const cz = Math.floor(pos.z + dz * d);
    const key = `${cx},${cz}`;
    if (key === lastColumnKey) continue;
    lastColumnKey = key;

    const centerBlock = bot.blockAt(new Vec3(cx, baseY, cz), false);
    if (!centerBlock) {
      if (currentWaterRun > 0) openEnded = true;
      break;
    }

    const dry = columnDryLandingAt(bot, cx, baseY, cz);
    const waterY = dry ? null : columnWaterAt(bot, cx, baseY, cz);
    if (waterY !== null) {
      if (entryDistance === null) {
        entryDistance = d;
        firstWaterCell = [cx, waterY, cz];
      }
      waterBlocks++;
      currentWaterRun++;
      if (currentWaterRun > maxWaterRun) maxWaterRun = currentWaterRun;
    } else if (dry && entryDistance === null) {
      lastShoreCell = dry;
    } else if (dry && entryDistance !== null && waterBlocks > 0) {
      oppositeBank = dry;
      break;
    } else if (currentWaterRun > 0) {
      currentWaterRun = 0;
    }
  }

  if (entryDistance !== null && oppositeBank === null && currentWaterRun > 0) {
    openEnded = true;
  }

  const effectiveWater = Math.max(maxWaterRun, waterBlocks);
  let kind: WaterCrossingKind = 'none';
  if (effectiveWater > 0) {
    if (oppositeBank !== null && effectiveWater <= DITCH_MAX_WATER_BLOCKS) {
      kind = 'ditch';
    } else if (effectiveWater >= LONG_WATER_MIN_BLOCKS || (effectiveWater >= LONG_WATER_OPEN_ENDED_BLOCKS && openEnded)) {
      kind = 'long_water';
    } else if (bodyInWater(bot) && effectiveWater >= LONG_WATER_OPEN_ENDED_BLOCKS && oppositeBank === null && targetDistance >= 18) {
      kind = 'long_water';
    } else if (effectiveWater <= DITCH_MAX_WATER_BLOCKS && (oppositeBank !== null || targetDistance <= 14)) {
      kind = 'ditch';
    } else {
      kind = 'ditch';
    }
  }

  return {
    kind,
    waterBlocks: effectiveWater,
    entryDistance,
    firstWaterCell,
    lastShoreCell,
    oppositeBank,
    openEnded,
    targetDistance: Math.round(targetDistance),
  };
}

/** 结合当前行进方向或朝向判断周围水体是小水沟还是长距离水域。 */
export function assessSurroundingWaterCrossing(
  bot: Bot,
  destination?: readonly number[] | null,
): WaterCrossingAssessment {
  const pos = bot.entity?.position;
  if (!pos || typeof bot.blockAt !== 'function') {
    return { kind: 'none', waterBlocks: 0, entryDistance: null, firstWaterCell: null, lastShoreCell: null, oppositeBank: null, openEnded: false, targetDistance: 0 };
  }
  if (destination && destination.length >= 2 && Number.isFinite(destination[0]) && Number.isFinite(destination.at(-1))) {
    return classifyWaterCrossing(bot, { x: destination[0]!, z: destination.at(-1)! }, { maxScan: 32 });
  }
  const yaw = typeof bot.entity.yaw === 'number' && Number.isFinite(bot.entity.yaw) ? bot.entity.yaw : 0;
  const ahead = classifyWaterCrossing(bot, { dx: -Math.sin(yaw), dz: -Math.cos(yaw) }, { maxScan: 28 });
  if (ahead.kind !== 'none' || !bodyInWater(bot)) return ahead;
  // 若已泡在水里且面朝岸边，再探四向看是否其实处于开阔水域中。
  let widest = ahead;
  for (const dir of [{ dx: 0, dz: -1 }, { dx: 1, dz: 0 }, { dx: 0, dz: 1 }, { dx: -1, dz: 0 }]) {
    const probe = classifyWaterCrossing(bot, dir, { maxScan: 24 });
    if (probe.waterBlocks > widest.waterBlocks) widest = probe;
  }
  return widest;
}

/**
 * 出海前在干岸上核验：
 * - 小水沟（≤10 格且可见对岸）直接走/游过，不劝坐船不造船；
 * - 长距离水路（≥14 格或 ≥10 格无尽水面）：先核对随身船或近处空船，无船但有木料则要求先在当前岸点造 1 条船再下水。
 */
export function assessShoreEmbarkation(
  bot: Bot,
  target: { x: number; y?: number; z: number },
): ShoreEmbarkationDecision {
  const pos = bot.entity?.position;
  const mounted = Boolean((bot as Bot & { vehicle?: unknown }).vehicle);
  if (!pos || mounted || bot.entity.onGround !== true || bodyInWater(bot) || headInWater(bot)) {
    return {
      action: 'proceed',
      crossing: { kind: 'none', waterBlocks: 0, entryDistance: null, firstWaterCell: null, lastShoreCell: null, oppositeBank: null, openEnded: false, targetDistance: 0 },
    };
  }
  const crossing = classifyWaterCrossing(bot, target, { maxScan: 32 });
  const waterIntoTarget = crossing.entryDistance !== null
    ? Math.max(0, crossing.targetDistance - crossing.entryDistance)
    : 0;
  // 短途 12-19 格直接往未见对岸的开阔深海走（目标深入水体 ≥8 格）同样属于下海硬游，须在干岸先核验准备。
  const shortOpenWaterPlunge = crossing.openEnded
    && crossing.oppositeBank === null
    && crossing.targetDistance >= 12
    && waterIntoTarget >= 8;
  if (crossing.kind !== 'long_water' || (crossing.targetDistance < 20 && !shortOpenWaterPlunge)) {
    return { action: 'proceed', crossing };
  }
  // 只有当水体确实就在前方近岸处（≤12格）才提前在岸上拦住做准备，远处的湖海留待走到岸边再准备。
  if (crossing.entryDistance === null || crossing.entryDistance > 12) {
    return { action: 'proceed', crossing };
  }
  // Reaching a visible empty boat is itself preparation. A boat near the
  // starting point must not exempt an unrelated destination farther out.
  if (approachingBoat(bot, target.x, target.z)) return { action: 'proceed', crossing };
  const shoreCell = `[${Math.floor(pos.x)}, ${Math.floor(pos.y)}, ${Math.floor(pos.z)}]`;
  const carried = carriedBoatItems(bot);
  if (carried.length > 0) {
    const boat = carried[0]!;
    const nearbyBoat = visibleEmptyBoatsNear(bot, 12)[0];
    // The first water column is a route sample, often touching the bank or
    // under the player. Only the actual launch can check the ray and hull.
    const edge = crossing.firstWaterCell ? `水边[${crossing.firstWaterCell.join(',')}]仅标水域边界。` : '';
    const approach = crossing.entryDistance > 3 && crossing.lastShoreCell
      ? `先走到水边干燥岸点 [${crossing.lastShoreCell.join(', ')}]，`
      : `在当前岸点 ${shoreCell}，`;
    const reuseNote = nearbyBoat
      ? `（岸边 ${nearbyBoat.distance} 格已有可见空船 ${nearbyBoat.name}#${nearbyBoat.entityId}，也可直接 {"skill":"ride","target":"boat","entityId":${nearbyBoat.entityId}} 上船以免重复放船）`
      : '';
    const launchStep = `${edge}${approach}用 {"skill":"use","item":"${boat.name}"} 自动选开阔水面放船，不用 swap_hands；按新船回执 entityId 上船。${reuseNote}`;
    return {
      action: 'use_carried_boat',
      boatName: boat.name,
      crossing,
      message: `前方为长距离水路（已观测连续水面约 ${crossing.waterBlocks} 格${crossing.openEnded ? '且延伸至视野边缘' : ''}），不要空身直接下水硬游。`
        + `你随身已有 ${zhName(boat.name)}×${boat.count}，无需再造船；${launchStep}`,
    };
  }
  const nearby = visibleEmptyBoatsNear(bot, 24);
  if (nearby.length > 0) {
    const boat = nearby[0]!;
    return {
      action: 'use_nearby_boat',
      boat,
      crossing,
      message: `前方为长距离水路（连续水面约 ${crossing.waterBlocks} 格），岸边 ${boat.distance} 格已有可见空船 ${boat.name}#${boat.entityId}（位于 [${boat.at.join(', ')}]）。`
        + `优先直接上船 {"skill":"ride","target":"boat","entityId":${boat.entityId}}，不要重复造船或直接下水硬游。`,
    };
  }
  const parked = recentParkedBoat(bot, 160);
  if (parked) {
    const boat = { entityId: parked.entityId, name: parked.name, at: parked.at, distance: parked.distance };
    return {
      action: 'use_nearby_boat',
      boat,
      crossing,
      message: `前方长水路约 ${crossing.waterBlocks} 格。原船泊位 [${parked.at.join(', ')}]（约 ${parked.distance} 格）。`
        + (parked.loaded ? `沿岸靠近，核实空座再上船 {"skill":"ride","target":"boat","entityId":${parked.entityId}}。`
          : '原船未加载，只是历史位置。沿岸靠近复查，不要按旧编号上船。')
        + '不要在无树岛上盲目找木头造船或空身下海。',
    };
  }
  const wood = carriedBoatWoodSummary(bot);
  if (wood.canCraftBoat) {
    const spaceHint = wood.freeSlots === 0 ? '先腾出至少 1 格背包空位，再' : '';
    const stepHint = wood.needsCraftingTable
      ? '先在当前干燥岸点 craft crafting_table，再 craft 对应木种的 *_boat（1 条即可）'
      : '直接在当前干燥岸点用附近/随身工作台 craft 对应木种的 *_boat（1 条即可）';
    return {
      action: 'craft_boat_on_shore',
      woodSummary: wood.summary,
      needsCraftingTable: wood.needsCraftingTable,
      freeSlots: wood.freeSlots,
      crossing,
      message: `前方为长距离水路（已观测连续水面约 ${crossing.waterBlocks} 格），当前无船但随身有木料（${wood.summary}）。`
        + `请先留在当前干燥岸点 ${shoreCell} 完成出海准备：${spaceHint}${stepHint}，然后放船下水；切勿下水后再造船。`,
    };
  }
  const shortage=wood.shortage;
  const required=shortage ? '按木板折算至少还需 '+shortage.total+' 块'
    +(wood.needsCraftingTable?'（含工作台）':'')
    +(shortage.same ? '，其中 '+shortage.same+' 块'+(shortage.species?'补'+zhName(shortage.species+'_planks'):'须同种'):'')+'。' : '';
  const openSeaWarning = crossing.openEnded && crossing.oppositeBank === null
    ? '不要空身用 goto 下海硬游，请先沿陆路寻找木材造船、改沿干岸绕行；如确需下水涉险请显式使用 swim。'
    : '建议先在岸上备木造船或沿陆路绕行。';
  return {
    action: 'warn_no_wood',
    crossing,
    message: `前方为长距离水路（已观测连续水面约 ${crossing.waterBlocks} 格${crossing.openEnded ? '且延伸至视野边缘' : ''}），当前无船且随身木料不足（${wood.summary}）；${required}${openSeaWarning}`,
  };
}

/**
 * 判断干岸出发前的出海核验是否应拦停本次 goto：
 * - 前方是有明确可见对岸且宽度 ≤36 格的有限河道时，不拦停 goto（直接涉水/游过只需约 10 秒，避免强行上船/浅岸卡船/下船被拒死循环）；
 * - 开阔海域（openEnded 或无对岸）或 >36 格宽水域：有船/可造船时先完成出海准备，无船无木料且无对岸时拦停误下海。
 */
export function shouldBlockShoreEmbarkation(
  decision: ShoreEmbarkationDecision,
): decision is Exclude<ShoreEmbarkationDecision, { action: 'proceed' }> {
  if (decision.action === 'proceed') return false;
  if (!decision.crossing.openEnded
    && decision.crossing.oppositeBank !== null
    && decision.crossing.waterBlocks <= 36) {
    return false;
  }
  if (decision.action === 'use_carried_boat'
    || decision.action === 'use_nearby_boat'
    || decision.action === 'craft_boat_on_shore') {
    return true;
  }
  if (decision.action === 'warn_no_wood') {
    return decision.crossing.openEnded && decision.crossing.oppositeBank === null;
  }
  return false;
}

function hasWaterNearCell(bot: Bot, x: number, y: number, z: number, radius = 4): boolean {
  for (let dx = -radius; dx <= radius; dx += 2) {
    for (let dz = -radius; dz <= radius; dz += 2) {
      if (dx === 0 && dz === 0) continue;
      for (const dy of [0, -1]) {
        const blk = bot.blockAt(new Vec3(x + dx, y + dy, z + dz), false);
        if (blk && WATER_BLOCKS.has(blk.name)) return true;
      }
    }
  }
  return false;
}

/** Only the player's own uninterrupted loaded water column is evidence.
 * A submerged ceiling, a bubble exit or a different body of water is not. */
function waterlineY(bot: Bot): number | undefined {
  const p = bot.entity?.position;
  if (!p || typeof bot.blockAt !== 'function' || bot.entity.onGround ||
      (bot as Bot & { vehicle?: unknown }).vehicle || (bot.entity as { vehicle?: unknown }).vehicle) return;
  const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
  for (let dy = 0; dy <= 3; dy++) {
    const block = bot.blockAt(new Vec3(x, y + dy, z), false);
    if (!block) return;
    if (WATER_BLOCKS.has(block.name)) continue;
    if (dy > 0 && /^(?:air|cave_air|void_air)$/u.test(block.name)) return y + dy;
    return;
  }
}

/** 扫描当前周围近场已加载且真视线可见的最近干燥上岸格。 */
export function findNearestObservedDryBank(bot: Bot, maxRadius = 12): [number, number, number] | null {
  const pos = bot.entity?.position;
  if (!pos || typeof bot.blockAt !== 'function') return null;
  const ox = Math.floor(pos.x);
  const oy = Math.floor(pos.y);
  const oz = Math.floor(pos.z);
  let bestAt: [number, number, number] | null = null;
  let bestDistSq = Number.POSITIVE_INFINITY;
  const line = waterlineY(bot);
  // A higher deck may be dry but the water jump cannot clear the lip.
  // Keep it as a landmark, looking past it for a lower, visible exit.
  let raised: [number, number, number] | null = null;
  for (let r = 1; r <= maxRadius; r++) {
    for (let dx = -r; dx <= r; dx++) {
      for (let dz = -r; dz <= r; dz++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
        for (const dy of [1, 0, 2, -1]) {
          const cell = { x: ox + dx, y: oy + dy, z: oz + dz };
          if (!loadedDryBankCell(bot, cell)) continue;
          if (!observedBlock(bot, { x: cell.x, y: cell.y - 1, z: cell.z })) continue;
          if (line !== undefined && cell.y > line) {
            raised ??= [cell.x, cell.y, cell.z];
            continue;
          }
          const distSq = dx * dx + dz * dz + dy * dy;
          if (distSq < bestDistSq) {
            bestDistSq = distSq;
            bestAt = [cell.x, cell.y, cell.z];
          }
        }
      }
    }
    if (bestAt) return bestAt;
  }
  return raised;
}

/** 记录当前连接/维度下已实地站稳确认的干燥岸点，落水受阻时可准确指引回岸。 */
export class ConfirmedShoreTracker {
  private scopeKey = '';
  private shores: ConfirmedShore[] = [];

  clear(): void {
    this.scopeKey = '';
    this.shores = [];
  }

  private ensureScope(scope: string, generation: string, dimension: string): void {
    const key = `${scope}|${generation}|${dimension}`;
    if (this.scopeKey !== key) {
      this.scopeKey = key;
      this.shores = [];
    }
  }

  record(bot: Bot, scope: string, generation: string, nowMs = Date.now()): ConfirmedShore | null {
    const pos = bot.entity?.position;
    if (!pos || typeof bot.blockAt !== 'function') return null;
    const dim = worldDimensionOf(bot);
    this.ensureScope(scope, generation, dim);
    if (bot.entity.onGround !== true || bodyInWater(bot) || headInWater(bot)) return null;
    if ((bot as Bot & { vehicle?: unknown }).vehicle) return null;
    const feet = { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) };
    if (!loadedDryBankCell(bot, feet)) return null;
    const nearWater = hasWaterNearCell(bot, feet.x, feet.y, feet.z, 4);
    const entry: ConfirmedShore = { at: [feet.x, feet.y, feet.z], observedAtMs: nowMs, nearWater };
    const existingIdx = this.shores.findIndex(
      (s) => Math.hypot(s.at[0] - feet.x, s.at[2] - feet.z) <= 6 && Math.abs(s.at[1] - feet.y) <= 2,
    );
    if (existingIdx >= 0) {
      this.shores.splice(existingIdx, 1);
    }
    this.shores.unshift(entry);
    if (this.shores.length > 6) this.shores.length = 6;
    return entry;
  }

  latest(scope: string, generation: string, dimension: string): ConfirmedShore | null {
    const key = `${scope}|${generation}|${dimension}`;
    if (this.scopeKey !== key || this.shores.length === 0) return null;
    return this.shores.find((s) => s.nearWater) ?? this.shores[0] ?? null;
  }

  bestReturnShore(bot: Bot, scope: string, generation: string): ReturnShoreGuidance | null {
    const pos = bot.entity?.position;
    if (!pos) return null;
    const dim = worldDimensionOf(bot);
    const key = `${scope}|${generation}|${dim}`;
    const nearby = findNearestObservedDryBank(bot, 12);
    const line = waterlineY(bot);
    const raised = ([x, y, z]: [number, number, number]) => line !== undefined && y > line
      && Math.hypot(x + 0.5 - pos.x, z + 0.5 - pos.z) <= 12;
    const stored = this.scopeKey === key && this.shores.length > 0
      ? [...this.shores].sort((a, b) => {
          const da = Math.hypot(a.at[0] - pos.x, a.at[2] - pos.z) - (a.nearWater ? 4 : 0);
          const db = Math.hypot(b.at[0] - pos.x, b.at[2] - pos.z) - (b.nearWater ? 4 : 0);
          return da - db;
        })[0]!
      : null;

    let chosen: { at: [number, number, number]; source: ReturnShoreGuidance['source'] } | null = null;
    if (nearby && stored) {
      const dn = Math.hypot(nearby[0] - pos.x, nearby[2] - pos.z);
      const ds = Math.hypot(stored.at[0] - pos.x, stored.at[2] - pos.z);
      const highKnown = raised(stored.at), highSeen = raised(nearby);
      // A distant historical position is not evidence of a lower exit here.
      const useObserved = ds > 12 || (highKnown === highSeen ? dn <= ds : !highSeen);
      chosen = useObserved
        ? { at: nearby, source: 'nearby-observed' } : { at: stored.at, source: 'last-confirmed-shore' };
    } else if (nearby) {
      chosen = { at: nearby, source: 'nearby-observed' };
    } else if (stored) {
      chosen = { at: stored.at, source: 'last-confirmed-shore' };
    }
    if (!chosen) return null;
    const dx = chosen.at[0] + 0.5 - pos.x;
    const dz = chosen.at[2] + 0.5 - pos.z;
    return {
      at: chosen.at,
      distanceBlocks: Math.max(1, Math.round(Math.hypot(dx, dz))),
      direction: compassDirectionFromDelta(dx, dz),
      source: chosen.source,
      ...(raised(chosen.at) ? { raisedAboveY: line } : {}),
    };
  }
}

export function formatReturnShoreHint(shore: ReturnShoreGuidance | null): string {
  if (!shore) {
    return '当前未记录近处已确认岸点，请先观察周围浅水/岸线并上岸站稳，不要在水里原地反复重试。';
  }
  const [sx, sy, sz] = shore.at;
  const label = shore.source === 'nearby-observed' ? '近岸干燥落脚点' : '最近已确认干燥岸点';
  if (shore.raisedAboveY !== undefined) {
    return '干地 ['+shore.at.join(', ')+'] 高过本地水线 Y'+shore.raisedAboveY+'，只是地标。别顶墙跳或把干地当 swim 目标。沿外侧找低岸、梯子或已核实的返程方式，脚下站稳才算上岸。';
  }
  const moveHint = shore.distanceBlocks > 28
    ? `请先用二维 {"skill":"goto","at":[${sx},${sz}]} 或分段 swim 游回岸边站稳`
    : `请先用 {"skill":"goto","at":[${sx},${sy},${sz}]} 或二维 [${sx},${sz}] 游回岸上站稳`;
  return `${label} [${sx}, ${sy}, ${sz}]（${shore.direction}约 ${shore.distanceBlocks} 格）；${moveHint}。`;
}

export function classifyWaterFailure(skill: string, reasonText: string): WaterFailureCategory | null {
  const text = String(reasonText ?? '');
  if (skill === 'craft' && /工作台|水中|泡在水里|实心平整地面|脚边一圈八格/.test(text)) return 'craft_in_water';
  if ((skill === 'excavate' || skill === 'tunnel' || skill === 'build' || skill === 'place')
    && /没有挖得动的方块|水×|脚下就是水|没有能贴着放的实心方块|水中/.test(text)) {
    return 'water_build_or_dig';
  }
  if (skill === 'swim') return 'swim_blocked';
  if (skill === 'goto' && /水路受阻|没有核实到该高度可站立|已离开水体|目标附近有能容身的空位|planning_budget_exhausted/.test(text)) {
    return 'goto_water_blocked';
  }
  if (skill === 'use' && /船|boat|raft/i.test(text)) return 'boat_place_blocked';
  if (skill === 'ride' && /船|boat|raft/i.test(text)) return 'boat_mount_blocked';
  return null;
}

interface WaterFailureEntry {
  movementKey?: string;
  scopeKey: string;
  category: WaterFailureCategory;
  count: number;
  lastAtMs: number;
  lastPos: [number, number, number];
  lastReason: string;
}

type WaterStep = { skill: string; item?: string; at?: unknown; dryRun?: boolean; groundY?: boolean; walkOnly?: boolean; exact?: boolean };

// Internal only. Never infer retry identity by parsing translated task prose.
export const WATER_RETRY_KEY = Symbol('waterRetryKey');
export function waterRetryKey(step?: WaterStep): string | null | undefined {
  if (step?.dryRun) return null;
  if (!step || !['goto', 'swim'].includes(step.skill) || !Array.isArray(step.at)) return undefined;
  return JSON.stringify([step.skill, step.at, !!step.groundY, !!step.walkOnly, !!step.exact]);
}

function waterDestination(bot: Bot, step: WaterStep) {
  const at = step.at;
  if (!Array.isArray(at) || ![2, 3].includes(at.length)
    || !at.every(v => typeof v === 'number' || typeof v === 'string')) return null;
  const origin = bot.entity.position.floored();
  const cells = resolveAnchors([(at.length === 2 ? [at[0], '~', at[1]] : at) as Anchor], origin);
  return Array.isArray(cells) ? cells[0] : null;
}

function headingToSafety(bot: Bot, tx: number, tz: number, shore: ReturnShoreGuidance | null): boolean {
  const pos = bot.entity.position;
  if (shore) {
    const cur = Math.hypot(shore.at[0] - pos.x, shore.at[2] - pos.z);
    const next = Math.hypot(shore.at[0] - tx, shore.at[2] - tz);
    if (next <= 2 || next < cur - 2) return true;
  }
  if (Math.hypot(tx - pos.x, tz - pos.z) <= 12 && columnDryLandingAt(bot, tx, Math.floor(pos.y), tz)) return true;
  return approachingBoat(bot, tx, tz);
}

function approachingBoat(bot: Bot, tx: number, tz: number): boolean {
  const pos = bot.entity.position;
  const headingTo = (at: readonly [number, number, number], arrivalPad = 2): boolean => {
    const next = Math.hypot(at[0] - tx, at[2] - tz);
    // A destination well beyond the boat can still be closer to it than the
    // starting point. Only exempt boarding range or an approach before it.
    const bx = at[0] - pos.x, bz = at[2] - pos.z;
    return next <= arrivalPad || (next < Math.hypot(bx, bz) - 1.5 && (tx - at[0]) * bx + (tz - at[2]) * bz <= 0);
  };
  if (visibleEmptyBoatsNear(bot, 24).some(({ at }) => headingTo(at, 2))) return true;
  const parked = recentParkedBoat(bot, 160);
  if (parked && headingTo(parked.at, 6)) return true;
  return false;
}

/**
 * 水中同类失败断路器：防止在水里对同一类受阻（如水中造船、水中挖水/空中搭块、重复失败的 swim/goto）无限原地重试；
 * 触发后直接指引返回已确认的干燥岸点。登岸站稳或乘船前进后自动清零。
 */
export class WaterFailureGuard {
  private entries = new Map<WaterFailureCategory, WaterFailureEntry>();
  private scopeKey = '';
  private wetSinceMs: number | null = null;
  private wetStartPos: [number, number, number] | null = null;

  clear(): void {
    this.entries.clear();
    this.scopeKey = '';
    this.wetSinceMs = null;
    this.wetStartPos = null;
  }

  continuousWaterDurationMs(nowMs = Date.now()): number {
    return this.wetSinceMs === null ? 0 : Math.max(0, nowMs - this.wetSinceMs);
  }

  syncPosition(bot: Bot, scope: string, generation: string, nowMs = Date.now()): void {
    const dim = worldDimensionOf(bot);
    const key = `${scope}|${generation}|${dim}`;
    if (this.scopeKey !== key) {
      this.scopeKey = key;
      this.entries.clear();
      this.wetSinceMs = null;
      this.wetStartPos = null;
    }
    const mounted = (bot as Bot & { vehicle?: { name?: string } }).vehicle;
    const wet = typeof bot.blockAt === 'function' ? (bodyInWater(bot) || headInWater(bot)) : false;
    if ((bot.entity?.onGround === true && !wet)
      || (mounted && isAnyBoatEntityName(mounted.name))) {
      this.entries.clear();
      this.wetSinceMs = null;
      this.wetStartPos = null;
      return;
    }
    if (wet && !mounted && bot.entity?.position) {
      if (this.wetSinceMs === null) {
        this.wetSinceMs = nowMs;
        this.wetStartPos = [bot.entity.position.x, bot.entity.position.y, bot.entity.position.z];
      }
    }
  }

  recordFailure(
    bot: Bot,
    scope: string,
    generation: string,
    category: WaterFailureCategory,
    reasonText: string,
    nowMs = Date.now(),
    movementKey?: string,
  ): { count: number; shouldStopRetrying: boolean } {
    this.syncPosition(bot, scope, generation, nowMs);
    const pos = bot.entity?.position;
    const at: [number, number, number] = pos ? [pos.x, pos.y, pos.z] : [0, 0, 0];
    const prev = this.entries.get(category);
    const sameEpisode = Boolean(
      prev && prev.scopeKey === this.scopeKey
        && prev.movementKey === movementKey
        && nowMs - prev.lastAtMs <= 300_000
        && Math.hypot(at[0] - prev.lastPos[0], at[2] - prev.lastPos[2]) <= 24,
    );
    const count = sameEpisode ? prev!.count + 1 : 1;
    this.entries.set(category, {
      scopeKey: this.scopeKey,
      category,
      count,
      lastAtMs: nowMs,
      lastPos: at,
      lastReason: reasonText.slice(0, 120),
      movementKey,
    });
    return { count, shouldStopRetrying: count >= 2 };
  }

  /**
   * 受理新 mc_do 步骤前检测是否正在水中重复提交同一类已连续受阻的动作；
   * 返回岸点劝返提示时应直接拒绝本次重复重试（前往已确认岸点的移动除外）。
   */
  checkBlockedRetry(
    bot: Bot,
    scope: string,
    generation: string,
    steps: readonly WaterStep[],
    shore: ReturnShoreGuidance | null,
    nowMs = Date.now(),
  ): { blocked: true; category: WaterFailureCategory; count: number; message: string } | null {
    this.syncPosition(bot, scope, generation, nowMs);
    if (typeof bot.blockAt !== 'function' || (!bodyInWater(bot) && !headInWater(bot))) return null;
    const pos = bot.entity?.position;
    if (!pos || steps.length === 0) return null;
    const first = steps[0]!;

    if (first.dryRun) return null;

    let category: WaterFailureCategory | null = null;
    if (first.skill === 'craft') category = 'craft_in_water';
    else if (first.skill === 'excavate' || first.skill === 'tunnel' || first.skill === 'build' || first.skill === 'place') {
      category = 'water_build_or_dig';
    } else if (first.skill === 'swim') category = 'swim_blocked';
    else if (first.skill === 'goto') category = 'goto_water_blocked';
    else if (first.skill === 'use' && isAnyBoatItemName(String(first.item ?? ''))) category = 'boat_place_blocked';
    else if (first.skill === 'ride') category = 'boat_mount_blocked';

    if (!category) return null;
    const entry = this.entries.get(category);
    if (!entry || entry.scopeKey !== this.scopeKey || nowMs - entry.lastAtMs > 300_000) return null;
    if (entry.movementKey && entry.movementKey !== waterRetryKey(first)) return null;
    if (first.skill === 'goto' || first.skill === 'swim') {
      const target = waterDestination(bot, first);
      if (target && headingToSafety(bot, target.x, target.z, shore)) return null;
    }
    if (Math.hypot(pos.x - entry.lastPos[0], pos.z - entry.lastPos[2]) > 24) return null;

    // 水中造船/水中挖搭从第 1 次失败后就立即拦停重复，其余水中移动同类连续失败 ≥2 次后拦停。
    const threshold = (category === 'craft_in_water' || category === 'water_build_or_dig') ? 1 : 2;
    if (entry.count < threshold) return null;

    const categoryLabel: Record<WaterFailureCategory, string> = {
      craft_in_water: '水中合成/放工作台',
      water_build_or_dig: '水中挖掘/搭建',
      swim_blocked: '水路游泳受阻',
      goto_water_blocked: '水中寻路受阻',
      boat_place_blocked: '水中放船受阻',
      boat_mount_blocked: '水中上船受阻',
    };
    return {
      blocked: true,
      category,
      count: entry.count,
      message: `当前泡在水里，「${categoryLabel[category]}」已在附近连续受阻 ${entry.count} 次，已停止重复重试。`
        + (headInWater(bot)
          ? '头部仍在水下，请先用 surface 上浮换气。若上方受阻，先找可达的换气点。'
          : formatReturnShoreHint(shore)),
    };
  }

  /**
   * 持续无船泡在开阔水域中的防漂移断路器：
   * 防止通过连续 15-30 格成功回执的短途 goto 在深海中无限游离岸线。
   * 始终放行返岸 goto、朝可见对岸登岸、靠向可见空船以及显式 swim 下潜。
   */
  checkOpenWaterDrift(
    bot: Bot,
    scope: string,
    generation: string,
    steps: readonly WaterStep[],
    shore: ReturnShoreGuidance | null,
    nowMs = Date.now(),
  ): { blocked: true; reason: 'water-open-sea-no-boat'; wetDurationMs: number; message: string } | null {
    this.syncPosition(bot, scope, generation, nowMs);
    const mounted = (bot as Bot & { vehicle?: unknown }).vehicle;
    // 水下的水平水层不能证明有可放船的水面。放行换气路线，出水后沿用原泡水计时。
    if (mounted || typeof bot.blockAt !== 'function' || headInWater(bot) || !bodyInWater(bot)) return null;
    const pos = bot.entity?.position;
    if (!pos || steps.length === 0 || this.wetSinceMs === null || !this.wetStartPos) return null;

    const first = steps[0]!;
    if (first.skill !== 'goto' || first.dryRun) return null;
    const target = waterDestination(bot, first);
    if (!target) return null;
    const { x: tx, z: tz } = target;

    const wetDurationMs = Math.max(0, nowMs - this.wetSinceMs);
    const driftBlocks = Math.hypot(pos.x - this.wetStartPos[0], pos.z - this.wetStartPos[2]);
    const sustained = wetDurationMs >= OPEN_WATER_DRIFT_MS
      || (wetDurationMs >= OPEN_WATER_DRIFT_FAST_MS && driftBlocks >= OPEN_WATER_DRIFT_BLOCKS);
    if (!sustained) return null;

    if (headingToSafety(bot, tx, tz, shore)) return null;

    // 放行沿目标方向已实测可见干燥对岸的登岸 goto
    const crossing = classifyWaterCrossing(bot, { x: tx, z: tz }, { maxScan: 32 });
    if (crossing.kind !== 'long_water' || crossing.oppositeBank !== null) return null;

    const secs = Math.max(1, Math.round(wetDurationMs / 1000));
    const dwellText = secs >= 60 ? `${Math.floor(secs / 60)}分${secs % 60}秒` : `${secs}秒`;
    const carried = carriedBoatItems(bot);
    if (carried.length > 0) {
      const boat = carried[0]!;
      return {
        blocked: true,
        reason: 'water-open-sea-no-boat',
        wetDurationMs,
        message: `你已在水中无船持续游动约 ${dwellText}，前方 [${Math.round(tx)}, ${Math.round(tz)}] 仍为未见对岸的开阔水面，已拦停继续用 goto 空身向远海漂移。`
          + `你随身已有 ${zhName(boat.name)}×${boat.count}，无需再造船；请直接在身旁开阔水面 use item:${boat.name} 放船并按回执 entityId 用 ride 划船，或先返航上岸：${formatReturnShoreHint(shore)}`,
      };
    }
    const nearbyBoats = visibleEmptyBoatsNear(bot, 12);
    if (nearbyBoats.length > 0) {
      const boat = nearbyBoats[0]!;
      return {
        blocked: true,
        reason: 'water-open-sea-no-boat',
        wetDurationMs,
        message: `你已在水中无船持续游动约 ${dwellText}，前方仍为开阔水面，已拦停继续用 goto 向远海漂移。`
          + `身旁 ${boat.distance} 格已有空船 ${boat.name}#${boat.entityId}（[${boat.at.join(', ')}]），请优先靠近并 ride 上船，或先回岸：${formatReturnShoreHint(shore)}`,
      };
    }
    return {
      blocked: true,
      reason: 'water-open-sea-no-boat',
      wetDurationMs,
      message: `你已在水中无船持续游动约 ${dwellText}，前方 [${Math.round(tx)}, ${Math.round(tz)}] 仍为未见对岸的开阔水面（已测约 ${crossing.waterBlocks} 格），已拦停继续用 goto 空身向远海硬游。`
        + `${formatReturnShoreHint(shore)}如确需在当前水域下潜或短距涉水，请改用显式 swim。`,
    };
  }
}

/** Only repeat the horizontal landing correction while the actual sampled
 * shore and water still exist. A new foothold or a boat changes the problem. */
export function sameWaterLanding(
  bot: Bot, wet: { x:number; y:number; z:number }, tx:number, tz:number,
): boolean {
  const p = bot.entity?.position;
  if (!p || !bot.entity.onGround || (bot as Bot & { vehicle?:unknown }).vehicle || bot.entity.vehicle || !bot.blockAt
      || bodyInWater(bot) || headInWater(bot)) return false;
  const bank = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) };
  return loadedDryBankCell(bot, bank)
    && columnWaterAt(bot, wet.x, wet.y, wet.z) !== null
    && columnWaterAt(bot, tx, bank.y, tz) !== null
    && !columnDryLandingAt(bot, wet.x, wet.y, wet.z)
    && !columnDryLandingAt(bot, tx, bank.y, tz)
    && !approachingBoat(bot, tx, tz);
}
