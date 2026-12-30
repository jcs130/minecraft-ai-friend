import { observeBoatReturn } from './goal-boat-return.ts';
import { inventoryReadConfirmed } from './inventory-window-sync.ts';
import { dryLanding, goals, gotoGoalOnce, walkOnlyPath, Wedged } from './travel.ts';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { canSeeEntity, WATER_BLOCKS } from './terrain.ts';
import { checkAbort, sleep, SkillBlocked, type SkillContext } from './skill-context.ts';
import { boatContinuation, isAnyBoatEntityName, isPlainBoatEntityName } from './boat-entities.ts';
import { clearParkedBoat } from './boat-docking.ts';
import { equipHandConfirmed } from './equipment.ts';
import { itemsInReach } from './inventory.ts';
import { readDurability } from './item-facts.ts';
import { zhName } from './names.ts';
import { readWorldIdentity, worldDimensionOf } from './world-scope.ts';
import { attackCooldownMs } from './melee.ts';
import { tryBoatShorePickup } from './boat-shore-pickup.ts';

const BOAT_EYE_REACH = 3;
const BOAT_CENTER_REACH = 4.5;
const RECOVERY_APPROACH_RANGE = 7.5;
type Boat = NonNullable<Bot['entities'][number]>;
type RecoveryDeferral = { scope: string; player: Bot['entity']; reason: string; reopen: 'dry' | 'reach' | 'never' };
const deferredRecoveries = new WeakMap<Bot, WeakMap<Boat, RecoveryDeferral>>();

function recoveryScope(bot: Bot): string {
  return `${worldDimensionOf(bot)}@${readWorldIdentity(bot).revision}`;
}

const BOAT_RECOVERY_TOOL_SCORE: Readonly<Record<string, number>> = {
  netherite_axe: 60,
  diamond_axe: 50,
  iron_axe: 40,
  stone_axe: 30,
  golden_axe: 25,
  wooden_axe: 20,
  netherite_sword: 12,
  diamond_sword: 11,
  iron_sword: 10,
  stone_sword: 9,
  golden_sword: 8,
  wooden_sword: 7,
  trident: 6,
  mace: 6,
};

/** 优先挑选耐久可用的斧头拆船（1–2 下即破），无斧头时再回退近战武器或空手。 */
export function selectBoatRecoveryTool(bot: Bot): ReturnType<Bot['inventory']['items']>[number] | null {
  if (typeof bot.inventory?.items !== 'function') return null;
  const candidates = itemsInReach(bot).filter((item) => {
    if (!item?.name || !(item.count > 0)) return false;
    const dur = readDurability(item);
    return dur === null || dur.left > 0;
  });
  let best: ReturnType<Bot['inventory']['items']>[number] | null = null;
  let bestScore = -1;
  for (const item of candidates) {
    const score = BOAT_RECOVERY_TOOL_SCORE[item.name] ?? (item.name.endsWith('_axe') ? 15 : -1);
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }
  return best;
}

async function equipBoatRecoveryTool(
  bot: Bot,
  ctx: SkillContext,
): Promise<{ name: string; isAxe: boolean } | null> {
  const tool = selectBoatRecoveryTool(bot);
  if (!tool) return null;
  if (bot.heldItem?.name === tool.name) {
    return { name: tool.name, isAxe: tool.name.endsWith('_axe') };
  }
  if (typeof bot.equip !== 'function') return null;
  try {
    if (typeof bot.getEquipmentDestSlot === 'function' && Array.isArray(bot.inventory?.slots)) {
      await equipHandConfirmed(bot, tool, () => checkAbort(ctx));
    } else {
      await bot.equip(tool, 'hand');
    }
    return { name: tool.name, isAxe: tool.name.endsWith('_axe') };
  } catch (err) {
    // 换装被取消或受阻时按正常中断处理；其余非关键同步异常降级当前主手继续核验。
    if (err instanceof SkillBlocked && err.source === 'server') throw err;
    return bot.heldItem?.name === tool.name ? { name: tool.name, isAxe: tool.name.endsWith('_axe') } : null;
  }
}

/** Bound visibility work to the closest hulls. Never substitute another boat after dismount. */
export function localBoatHint(bot: Bot, previous?: { id?: number }): string {
  const mounted = (bot as Bot & { vehicle?: { id: number; name?: string } }).vehicle;
  if (mounted && isAnyBoatEntityName(mounted.name) && Number.isSafeInteger(mounted.id))
    return boatContinuation(mounted.name!, mounted.id, true);
  if (!bot.entity?.position || !bot.world?.raycast) return '';
  const near = Object.values(bot.entities ?? {}).filter(e => e?.isValid !== false && Number.isSafeInteger(e?.id)
    && (!previous || e === previous) && isAnyBoatEntityName(e.name) && e.position?.distanceTo(bot.entity.position) <= 8)
    .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position)).slice(0, 4);
  const seen = near.find(e => canSeeEntity(bot, e));
  return seen ? boatRecoveryHold(bot, seen.id) ?? boatContinuation(seen.name!, seen.id, false) : '';
}

function boatEyeReachDistance(bot: Bot, boat: { position: Vec3; width?: number; height?: number }, pos = bot.entity.position): number {
  const maybeEye = (bot.entity as { eyeHeight?: number }).eyeHeight;
  const eyeHeight = typeof maybeEye === 'number' ? maybeEye : 1.62;
  const eyeY = pos.y + eyeHeight;
  const hw = ((typeof boat.width === 'number' && boat.width > 0) ? boat.width : 1.375) / 2;
  const h = (typeof boat.height === 'number' && boat.height > 0) ? boat.height : 0.5625;
  const cx = Math.max(boat.position.x - hw, Math.min(pos.x, boat.position.x + hw));
  const cy = Math.max(boat.position.y, Math.min(eyeY, boat.position.y + h));
  const cz = Math.max(boat.position.z - hw, Math.min(pos.z, boat.position.z + hw));
  return Math.hypot(pos.x - cx, eyeY - cy, pos.z - cz);
}

function isBoatWithinRecoverReach(bot: Bot, boat: { position: Vec3; width?: number; height?: number }): boolean {
  return boatEyeReachDistance(bot, boat) <= BOAT_EYE_REACH
    && boat.position.distanceTo(bot.entity.position) <= BOAT_CENTER_REACH;
}

function isDryFooting(bot: Bot): boolean {
  return bot.entity?.onGround === true && bot.entity.position !== undefined
    && typeof bot.blockAt === 'function' && dryLanding(bot, bot.entity.position.floored());
}

/** Query only. A repeat may not interrupt another body action while the recovery is deferred. */
export function boatRecoveryHold(bot: Bot, entityId: number): string | null {
  const boat = bot.entities?.[entityId];
  if (!boat?.isValid) return null;
  const hold = deferredRecoveries.get(bot)?.get(boat);
  if (!hold || hold.scope !== recoveryScope(bot) || bot.entity !== hold.player) return null;
  const mounted = (bot as Bot & { vehicle?: unknown }).vehicle;
  if (hold.reopen !== 'never' && !mounted && isDryFooting(bot)
    && (hold.reopen === 'dry' || (isBoatWithinRecoverReach(bot, boat)
      && typeof bot.world?.raycast === 'function' && canSeeEntity(bot, boat)))) return null;
  return hold.reason;
}

function deferRecovery(bot: Bot, boat: Boat, detail: string, reopen: RecoveryDeferral['reopen']): SkillBlocked {
  const scope = recoveryScope(bot);
  const berth = boat.position.floored().toArray().join(', ');
  const next = reopen !== 'never'
    ? '继续原路线；只在顺路抵达可回收岸点时重试。'
    : '本次回收已结束，继续原路线。';
  const reason = `本次不再追船 #${boat.id}，最后核对 ${worldDimensionOf(bot)} (${berth})。${detail}${next}`;
  let holds = deferredRecoveries.get(bot);
  if (!holds) deferredRecoveries.set(bot, holds = new WeakMap());
  holds.set(boat, { scope, player: bot.entity, reason, reopen });
  return new SkillBlocked(reason, [], reopen === 'never' ? 'server' : 'local');
}

async function walkDryRecovery(bot: Bot, goal: InstanceType<typeof goals.Goal>, ctx: SkillContext, budget: number): Promise<void> {
  const movement = bot.pathfinder.movements;
  // Pathfinder treats a movement cost of 100 as non-traversable.
  const dryOnly = (block: { name?: string; isWaterlogged?: boolean }) =>
    block.isWaterlogged || WATER_BLOCKS.has(block.name ?? '') ? 100 : 0;
  const release = walkOnlyPath(bot);
  movement.exclusionAreasStep.push(dryOnly);
  try {
    await gotoGoalOnce(bot, goal, ctx, budget);
  } finally {
    const index = movement.exclusionAreasStep.indexOf(dryOnly);
    if (index >= 0) movement.exclusionAreasStep.splice(index, 1);
    release();
  }
}

async function walkToRecoverShoreSpot(
  bot: Bot,
  boat: Boat,
  ctx: SkillContext,
): Promise<boolean> {
  const movement = bot.pathfinder?.movements;
  if (!movement || !Array.isArray(movement.exclusionAreasStep) || typeof bot.pathfinder.goto !== 'function') return false;
  const base = boat.position.floored();
  const candidates: Array<{ cell: Vec3; botDist: number }> = [];
  for (let dx = -3; dx <= 3; dx++) {
    for (let dz = -3; dz <= 3; dz++) {
      for (let dy = -1; dy <= 2; dy++) {
        const cx = base.x + dx;
        const cy = base.y + dy;
        const cz = base.z + dz;
        const boatDist = Math.hypot(cx + 0.5 - boat.position.x, cz + 0.5 - boat.position.z);
        const feet = new Vec3(cx + .5, cy, cz + .5);
        if (boatDist < 1.1 || boatEyeReachDistance(bot, boat, feet) > BOAT_EYE_REACH
          || boat.position.distanceTo(feet) > BOAT_CENTER_REACH) continue;
        const cell = new Vec3(cx, cy, cz);
        const botDist = Math.hypot(cx + 0.5 - bot.entity.position.x, cy - bot.entity.position.y, cz + 0.5 - bot.entity.position.z);
        if (botDist > RECOVERY_APPROACH_RANGE || cell.equals(bot.entity.position.floored()) || !dryLanding(bot, cell)) continue;
        candidates.push({ cell, botDist });
      }
    }
  }
  if (!candidates.length) return false;
  const spots = candidates.sort((a, b) => a.botDist - b.botDist).slice(0, 6)
    .map(({ cell }) => new goals.GoalBlock(cell.x, cell.y, cell.z));
  const goal = spots.length > 1 ? new goals.GoalCompositeAny(spots) : spots[0];
  await walkDryRecovery(bot, goal, ctx, 4_000);
  return true;
}

/** Explicit empty-boat recovery, never the combat target selector or an auto-dismount. */
export async function recoverBoat(bot: Bot, entityId: number, ctx: SkillContext,
  options?: { stationaryGuard: () => boolean; pickupGuard: () => boolean }): Promise<string> {
  const mounted = () => (bot as Bot & { vehicle?: unknown }).vehicle;
  if (mounted()) throw new SkillBlocked('先确认安全岸点并下船，再回收空船；本次未攻击');
  const boat = bot.entities[entityId];
  if (!boat || !isPlainBoatEntityName(boat.name) || !boat.isValid) throw new SkillBlocked('点名的普通船已不可见；没有改打附近同类，先核对掉落物与库存');
  const matchesItem = (name: string) => boat.name === 'boat' || boat.name === 'raft'
    ? isPlainBoatEntityName(name) : name === boat.name;
  const counts = () => bot.inventory.items().filter(i => matchesItem(i.name))
    .reduce((sum, i) => sum + i.count, 0);
  const player = bot.entity;
  const scope = recoveryScope(bot);
  const checkBody = () => {
    checkAbort(ctx);
    if (bot.entity !== player || scope !== recoveryScope(bot))
      throw new SkillBlocked('回收期间身体或世界已变化，停止操作', [], 'local', 'execution-context-changed');
  };
  let hits = 0;
  let attemptedApproach = false;
  // A skipped opportunistic pickup must not suppress a later explicit recovery.
  const reachFailure = () => options ? new SkillBlocked('船不在原地可达范围内，不追船') : deferRecovery(bot, boat,
    `眼到船体 ${boatEyeReachDistance(bot, boat).toFixed(2)}/${BOAT_EYE_REACH} 格，脚到船心 ${boat.position.distanceTo(bot.entity.position).toFixed(2)}/${BOAT_CENTER_REACH} 格。`
      + (attemptedApproach ? '一次沿岸接近后仍未达到回收条件。' : '没有可用的短距干岸接近。'), 'reach');
  const recoverableWalkFailure = (error: unknown) => error instanceof Wedged
    || (error instanceof SkillBlocked
      && (error.code === undefined
        || ['pathfinder-no-path', 'pathfinder-planning-stalled', 'route-timeout', 'route-obstructed', 'control-no-progress'].includes(error.code)));
  const occupants = () => [...(Array.isArray(boat.passengers) ? boat.passengers : []),
    ...Object.values(bot.entities).filter(e => e?.vehicle === boat)];
  const checkOriginal = () => {
    checkBody();
    if (bot.entities[entityId] !== boat || !boat.isValid)
      throw new SkillBlocked('接近时已失去原船，未确认回收；重新观察，不替换目标。');
  };
  // Exact goto can finish as the feet enter the target cell, a few ticks
  // before landing. Share one wait budget across entry and the dry approach.
  // The opportunistic docking path already settles independently.
  let settleMs = 500;
  const awaitDryContact = async () => {
    const body = player as typeof player & { isInWater?: boolean };
    while (settleMs > 0) {
      checkOriginal();
      if (player.onGround || body.isInWater || mounted()
        || !Array.isArray(boat.passengers) || occupants().length
        || typeof bot.blockAt !== 'function' || !player.position || boat.position.distanceTo(player.position) > 8) break;
      const feet = player.position.floored();
      if (!dryLanding(bot, feet) && !dryLanding(bot, feet.offset(0, -1, 0), true)) break;
      const wait = Math.min(50, settleMs);
      const started = Date.now();
      await sleep(wait);
      settleMs -= Math.max(wait, Date.now() - started);
    }
  };
  const requireEmptyGroundedBoat = () => {
    checkOriginal();
    const reasons: string[] = [];
    if (mounted()) reasons.push('自己当前仍乘坐载具');
    if (bot.entity.onGround !== true) reasons.push('自己尚未确认着地');
    else if (!isDryFooting(bot)) reasons.push('脚下未核实干燥地面（船顶也不算）');
    if (!Array.isArray(boat.passengers)) reasons.push('船的乘客名单未同步');
    const passengers = occupants();
    if (passengers.length) reasons.push(`船已有乘客（实体编号 ${[...new Set(passengers.map(e => e.id))].slice(0, 4).join('、')}）`);
    if (reasons.length) {
      const detail = `回收前提未满足：${reasons.join('；')}。已停止，未攻击。`;
      if (!options && !mounted() && !isDryFooting(bot) && boat.position.distanceTo(bot.entity.position) <= 8
        && typeof bot.world?.raycast === 'function' && canSeeEntity(bot, boat)) {
        throw deferRecovery(bot, boat, detail, 'dry');
      }
      throw new SkillBlocked(detail);
    }
    const distance = boat.position.distanceTo(bot.entity.position);
    if (!Number.isFinite(distance) || distance > 8 || typeof bot.world?.raycast !== 'function' || !canSeeEntity(bot, boat))
      throw new SkillBlocked('未确认近处可见原船 #' + entityId + '，未继续追船。先从岸边重新观察，勿替换船号或声称已回收。');
  };
  if (!options && !player.onGround) await awaitDryContact();
  const held = boatRecoveryHold(bot, entityId);
  if (held) throw new SkillBlocked(held);
  requireEmptyGroundedBoat();
  if (bot.inventory.emptySlotCount?.() === 0) {
    throw new SkillBlocked('背包未给船留空格，本次未动船；有空格再顺路回收。', [], 'local', 'container-full');
  }
  if (!options && !isBoatWithinRecoverReach(bot, boat) && boat.position.distanceTo(bot.entity.position) <= RECOVERY_APPROACH_RANGE) {
    try {
      attemptedApproach = await walkToRecoverShoreSpot(bot, boat, ctx);
    } catch (error) {
      checkBody();
      if (!recoverableWalkFailure(error)) throw error;
      attemptedApproach = true;
    }
    checkOriginal();
    if (!player.onGround) {
      await awaitDryContact();
      requireEmptyGroundedBoat();
    }
  }
  if (!isBoatWithinRecoverReach(bot, boat)) throw reachFailure();
  requireEmptyGroundedBoat();
  if (options && !options.stationaryGuard()) throw new SkillBlocked('自动回收条件变化，停止收船');
  const equippedTool = await equipBoatRecoveryTool(bot, ctx);
  checkBody();
  if (bot.entities[entityId] !== boat || !boat.isValid) {
    throw new SkillBlocked('准备工具时已失去原船，未确认回收；重新观察，不替换目标。');
  }
  const before = counts();
  const wasReady = inventoryReadConfirmed(bot);
  const dryBank = bot.entity.position.clone();
  const newDrops = new Map<Boat, Vec3>();
  let lastBoatPos = boat.position.clone();
  const noteSpawn = (entity: Boat) => {
    if (hits && entity.name === 'item' && entity.position?.distanceTo(lastBoatPos) <= 2.25)
      newDrops.set(entity, entity.position.clone());
  };
  const matchingDrops = () => [...newDrops].filter(([e, spawn]) => {
    if (spawn.distanceTo(lastBoatPos) > 2.25) return false;
    try { return matchesItem(e.getDroppedItem?.()?.name ?? ''); } catch { return false; }
  }).map(([e]) => e);
  const identifyDrop = () => {
    const candidates = matchingDrops();
    if (candidates.length !== 1) return null;
    const drop = candidates[0];
    return drop.isValid && bot.entities[drop.id] === drop && canSeeEntity(bot, drop) ? drop : null;
  };
  let aimedPos: Vec3 | null = null;
  // Charge the native attack, and sample disappearance before waiting for another swing.
  // Fixed 180–240ms swings caused the real server's accumulated damage to decay below the break threshold.
  const cooldown = attackCooldownMs(bot) + 50;
  const removed = () => bot.entities[entityId] !== boat || !boat.isValid;
  const attackDeadline = Date.now() + 3_650;
  const keys = boat.name ? bot.registry?.entitiesByName?.[boat.name]?.metadataKeys : undefined;
  const damageKey = keys?.indexOf('damage') ?? -1;
  const observedDamage = () => damageKey >= 0 && typeof boat.metadata?.[damageKey] === 'number'
    ? Number(boat.metadata[damageKey]) : null;
  let consecutiveUnconfirmed = 0;
  bot.on?.('entitySpawn', noteSpawn);
  try {
    while (hits < 12 && Date.now() < attackDeadline && consecutiveUnconfirmed < 3) {
      checkBody();
      if (bot.entities[entityId] !== boat || !boat.isValid) break;
      requireEmptyGroundedBoat();
      if (!isBoatWithinRecoverReach(bot, boat)) throw reachFailure();
      if (options && !options.stationaryGuard()) throw new SkillBlocked('自动回收条件变化，停止收船');
      if (!aimedPos || boat.position.distanceTo(aimedPos) > 0.2) {
        await bot.lookAt(boat.position.offset(0, .3, 0)); checkAbort(ctx);
        aimedPos = boat.position.clone();
      }
      // Revalidate after the awaited look; a passenger may have boarded meanwhile.
      if (bot.entities[entityId] !== boat || !boat.isValid) break;
      requireEmptyGroundedBoat();
      if (!isBoatWithinRecoverReach(bot, boat)) throw reachFailure();
      if (options && !options.stationaryGuard()) throw new SkillBlocked('自动回收条件变化，停止收船');
      lastBoatPos = boat.position.clone();
      const beforeHit = observedDamage();
      hits++;
      bot.attack(boat);
      for (let elapsed = 0; elapsed < cooldown && !removed(); elapsed += 50) {
        await sleep(Math.min(50, cooldown-elapsed));
        checkBody();
        if (elapsed === 100) {
          const afterHit = observedDamage();
          consecutiveUnconfirmed = beforeHit !== null && afterHit !== null && afterHit <= beforeHit
            ? consecutiveUnconfirmed + 1 : 0;
        }
      }
    }
    checkBody();
    if (bot.entities[entityId] === boat && boat.isValid) {
      const toolNote = equippedTool ? `已手持${zhName(equippedTool.name)}` : '当前无斧头/近战工具，空手伤害衰减快';
      if (options) throw new SkillBlocked('本次原地收船未获确认，保留手动处理选择');
      throw deferRecovery(bot, boat, `服务端未确认破坏（${hits} 次，${toolNote}）。`, 'never');
    }
    if (hits === 0) throw new SkillBlocked('原船在攻击前离开了观测范围，未确认回收；继续原路线。');
    // The hull is gone. Do not keep offering it during the separate pickup wait.
    clearParkedBoat(bot, entityId);
    const deadline = Date.now() + 850;
    let drop = identifyDrop();
    while (counts() <= before && !drop && Date.now() < deadline) {
      await sleep(50);
      checkBody();
      drop = identifyDrop();
    }
    let shallowPickup = '';
    if (!options && counts() === before && hits > 0 && drop && drop.position.distanceTo(bot.entity.position) <= 3.5
      && isDryFooting(bot) && dryLanding(bot, drop.position.floored())
      && Array.isArray(bot.pathfinder?.movements?.exclusionAreasStep) && typeof bot.pathfinder.goto === 'function') {
      const cell = drop.position.floored();
      try {
        await walkDryRecovery(bot, new goals.GoalBlock(cell.x, cell.y, cell.z), ctx, 2_000);
      } catch (error) {
        checkBody();
        if (!recoverableWalkFailure(error)) throw error;
      }
      checkBody();
    } else if (counts() === before && drop && isDryFooting(bot)) {
      shallowPickup = await tryBoatShorePickup(bot, dryBank, drop, ctx,
        () => bot.entity === player && scope === recoveryScope(bot) && (!options || options.pickupGuard()),
        () => counts() > before || matchingDrops().length !== 1);
    }
    while (counts() <= before && Date.now() < deadline) {
      await sleep(50);
      checkBody();
    }
    checkBody();
    const after = counts();
    const gained = after - before;
    observeBoatReturn(bot, boat, before, wasReady && inventoryReadConfirmed(bot) ? after : before);
    const dropHint = drop?.isValid && bot.entities[drop.id] === drop
      ? `对应物品最后见于 (${drop.position.floored().toArray().join(', ')})。`
      : '';
    const toolSummary = equippedTool ? `（使用${zhName(equippedTool.name)}）` : '';
    return `点名空船 entityId=${entityId} 已从当前实体列表消失${toolSummary}；随身普通船净变化 ${gained >= 0 ? '+' : ''}${gained}。`
      + (gained > 0 ? '已核实对应船物品入包。' : `尚未确认收进背包。${dropHint}本次回收结束。`)
      + (shallowPickup || (gained > 0 ? '' : '继续原路线。'));
  } catch (error) {
    // A cancelled pickup can race the server's entity removal packet.
    if (hits && removed() && bot.entity === player && scope === recoveryScope(bot)) clearParkedBoat(bot, entityId);
    throw error;
  } finally {
    bot.removeListener?.('entitySpawn', noteSpawn);
  }
}
