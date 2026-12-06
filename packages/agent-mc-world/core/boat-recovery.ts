import { dryLanding, goals, gotoGoalOnce, walkOnlyPath } from './travel.ts';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { canSeeEntity, WATER_BLOCKS } from './terrain.ts';
import { checkAbort, sleep, SkillBlocked, type SkillContext } from './skill-context.ts';
import { boatContinuation, isAnyBoatEntityName, isPlainBoatEntityName } from './boat-entities.ts';
import { equipHandConfirmed } from './equipment.ts';
import { itemsInReach } from './inventory.ts';
import { readDurability } from './item-facts.ts';
import { zhName } from './names.ts';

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
  return seen ? boatContinuation(seen.name!, seen.id, false) : '';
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
  return boatEyeReachDistance(bot, boat) <= 3
    && boat.position.distanceTo(bot.entity.position) <= 4.5;
}

async function walkToRecoverShoreSpot(
  bot: Bot,
  boat: NonNullable<Bot['entities'][number]>,
  ctx: SkillContext,
): Promise<void> {
  const movement = bot.pathfinder?.movements;
  if (!movement || typeof bot.blockAt !== 'function' || !Array.isArray(movement.exclusionAreasStep) || typeof bot.pathfinder.goto !== 'function') return;
  const base = boat.position.floored();
  const candidates: Array<{ cell: Vec3; botDist: number }> = [];
  for (let dx = -3; dx <= 3; dx++) {
    for (let dz = -3; dz <= 3; dz++) {
      for (let dy = -1; dy <= 2; dy++) {
        const cx = base.x + dx;
        const cy = base.y + dy;
        const cz = base.z + dz;
        const boatDist = Math.hypot(cx + 0.5 - boat.position.x, cz + 0.5 - boat.position.z);
        if (boatDist < 1.1 || boatEyeReachDistance(bot, boat, new Vec3(cx + .5, cy, cz + .5)) > 2.85) continue;
        const cell = new Vec3(cx, cy, cz);
        const botDist = Math.hypot(cx + 0.5 - bot.entity.position.x, cy - bot.entity.position.y, cz + 0.5 - bot.entity.position.z);
        if (botDist > 7.5 || cell.equals(bot.entity.position.floored()) || !dryLanding(bot, cell)) continue;
        candidates.push({ cell, botDist });
      }
    }
  }
  if (!candidates.length) return;
  const spot = candidates.sort((a, b) => a.botDist - b.botDist)[0].cell;
  // One bounded approach. Never retry a cancelled or cross-world walk.
  const dryOnly = (block: { name?: string; isWaterlogged?: boolean }) =>
    block.isWaterlogged || WATER_BLOCKS.has(block.name ?? '') ? 100 : 0;
  const release = walkOnlyPath(bot);
  movement.exclusionAreasStep.push(dryOnly);
  try {
    await gotoGoalOnce(bot, new goals.GoalBlock(spot.x, spot.y, spot.z), ctx, 6_000);
  } finally {
    const index = movement.exclusionAreasStep.indexOf(dryOnly);
    if (index >= 0) movement.exclusionAreasStep.splice(index, 1);
    release();
  }
}

/** Explicit empty-boat recovery, never the combat target selector or an auto-dismount. */
export async function recoverBoat(bot: Bot, entityId: number, ctx: SkillContext): Promise<string> {
  const mounted = () => (bot as Bot & { vehicle?: unknown }).vehicle;
  if (mounted()) throw new SkillBlocked('先确认安全岸点并下船，再回收空船；本次未攻击');
  const boat = bot.entities[entityId];
  if (!boat || !isPlainBoatEntityName(boat.name) || !boat.isValid) throw new SkillBlocked('点名的普通船已不可见；没有改打附近同类，先核对掉落物与库存');
  const counts = () => bot.inventory.items().filter(i => /_boat$|_raft$/.test(i.name) && !i.name.includes('chest'))
    .reduce((sum, i) => sum + i.count, 0);
  const before = counts(); let hits = 0;
  const requireEmptyGroundedBoat = (allowApproach = false) => {
    const reasons: string[] = [];
    if (mounted()) reasons.push('自己当前仍乘坐载具');
    if (bot.entity.onGround !== true) reasons.push('自己尚未确认着地');
    if (!Array.isArray(boat.passengers)) reasons.push('船的乘客名单未同步');
    const passengers = [...(Array.isArray(boat.passengers) ? boat.passengers : []),
      ...Object.values(bot.entities).filter(e => e?.vehicle === boat)];
    if (passengers.length) reasons.push(`船已有乘客（实体编号 ${[...new Set(passengers.map(e => e.id))].slice(0, 4).join('、')}）`);
    if (reasons.length) throw new SkillBlocked(`回收前提未满足：${reasons.join('；')}。已停止，未攻击；未报告的条件不是失败原因，不推测乘客身份。`);
    const distance = boat.position.distanceTo(bot.entity.position);
    if (!Number.isFinite(distance) || distance > 8 || !canSeeEntity(bot, boat))
      throw new SkillBlocked('未确认近处可见原船 #' + entityId + '，未继续追船。先从岸边重新观察，勿替换船号或声称已回收。');
    if (!allowApproach && !isBoatWithinRecoverReach(bot, boat))
      throw new SkillBlocked('可见原船 #' + entityId + ' 位于 (' + boat.position.floored().toArray().join(', ') + ')，距离约 ' + distance.toFixed(2) + ' 格，超过回收范围。沿岸找距船不超过 3 格的干燥落脚点，站稳再用原船号回收；没有安全落点就记泊位。未继续追船。');
  };
  checkAbort(ctx);
  requireEmptyGroundedBoat(true);
  if (!isBoatWithinRecoverReach(bot, boat) && boat.position.distanceTo(bot.entity.position) <= 7.5) {
    await walkToRecoverShoreSpot(bot, boat, ctx);
    checkAbort(ctx);
    if (bot.entities[entityId] !== boat || !boat.isValid) throw new SkillBlocked('接近时已失去原船，未确认回收；重新观察，不替换目标。');
  }
  requireEmptyGroundedBoat();
  const lastBoatPos = boat.position.clone();
  const equippedTool = await equipBoatRecoveryTool(bot, ctx);
  checkAbort(ctx);
  if (bot.entities[entityId] !== boat || !boat.isValid) {
    throw new SkillBlocked('准备工具时已失去原船，未确认回收；重新观察，不替换目标。');
  }
  let aimedPos: Vec3 | null = null;
  // 船只伤害会按每 tick -1 衰减：优先用斧头 1–2 下拆船，空手/武器也用较快节奏避免回血。
  const hitDelayMs = equippedTool?.isAxe ? 240 : equippedTool ? 200 : 180;
  for (; hits < 8; hits++) {
    checkAbort(ctx);
    if (bot.entities[entityId] !== boat || !boat.isValid) break;
    requireEmptyGroundedBoat();
    if (!aimedPos || boat.position.distanceTo(aimedPos) > 0.2) {
      await bot.lookAt(boat.position.offset(0, .3, 0)); checkAbort(ctx);
      aimedPos = boat.position.clone();
    }
    // Revalidate after the awaited look; a passenger may have boarded meanwhile.
    if (bot.entities[entityId] !== boat || !boat.isValid) break;
    requireEmptyGroundedBoat();
    bot.attack(boat); await sleep(hitDelayMs);
  }
  checkAbort(ctx);
  if (bot.entities[entityId] === boat && boat.isValid) {
    const toolNote = equippedTool ? `已手持${zhName(equippedTool.name)}` : '当前无斧头/近战工具，空手伤害衰减快';
    throw new SkillBlocked(`空船仍在（尝试${hits}次，${toolNote}），服务端未确认破坏；没有无限攻击`, [], 'server');
  }
  const deadline = Date.now() + 500;
  while (counts() <= before && Date.now() < deadline) {
    await sleep(100);
    checkAbort(ctx);
  }
  const gained = counts() - before;
  const nearbyDrop = gained > 0 ? null : Object.values(bot.entities ?? {}).find(e =>
    e && e.isValid !== false && e.name === 'item'
    && e.position && e.position.distanceTo(lastBoatPos) <= 6 && canSeeEntity(bot, e));
  const dropHint = nearbyDrop
    ? `附近有未核实种类的掉落物见于 (${Math.floor(nearbyDrop.position.x)}, ${Math.floor(nearbyDrop.position.y)}, ${Math.floor(nearbyDrop.position.z)})，先核对物品再用 pickup 收取；`
    : '先观察掉落物，再用 pickup 点名原船物品，';
  const toolSummary = equippedTool ? `（使用${zhName(equippedTool.name)}）` : '';
  return `点名空船 entityId=${entityId} 已从当前实体列表消失${toolSummary}；随身普通船净变化 ${gained >= 0 ? '+' : ''}${gained}。`
    + (gained > 0 ? '观察到船物品增加，按具体物品回读核验。' : `尚未确认收进背包；${dropHint}不能把消失当作已回收。`);
}
