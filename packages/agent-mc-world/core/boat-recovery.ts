import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { canSeeEntity } from './terrain.ts';
import { checkAbort, sleep, SkillBlocked, type SkillContext } from './skill-context.ts';
import { boatContinuation, isAnyBoatEntityName, isPlainBoatEntityName } from './boat-entities.ts';
import { goals, gotoGoalOnce, walkOnlyPath } from './travel.ts';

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

const SHORE_HAZARDS = new Set([
  'lava', 'flowing_lava', 'fire', 'soul_fire', 'cactus',
  'magma_block', 'campfire', 'soul_campfire', 'sweet_berry_bush', 'wither_rose',
]);

function boatEyeReachDistance(bot: Bot, boat: { position: Vec3; width?: number; height?: number }): number {
  const pos = bot.entity.position;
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
  return boatEyeReachDistance(bot, boat) <= 3.5
    && boat.position.distanceTo(bot.entity.position) <= 4.5
    && canSeeEntity(bot, boat);
}

async function walkToRecoverShoreSpot(
  bot: Bot,
  boat: NonNullable<Bot['entities'][number]>,
  ctx: SkillContext,
): Promise<void> {
  if (typeof bot.blockAt !== 'function' || typeof bot.pathfinder?.goto !== 'function') return;
  const base = boat.position.floored();
  const isPassableDry = (b: ReturnType<Bot['blockAt']>) =>
    Boolean(b && b.boundingBox === 'empty' && b.name !== 'water' && b.name !== 'flowing_water' && !SHORE_HAZARDS.has(b.name));
  const candidates: Array<{ cell: Vec3; boatDist: number; botDist: number }> = [];
  for (let dx = -3; dx <= 3; dx++) {
    for (let dz = -3; dz <= 3; dz++) {
      for (let dy = -1; dy <= 2; dy++) {
        const cx = base.x + dx;
        const cy = base.y + dy;
        const cz = base.z + dz;
        const stand = bot.blockAt(new Vec3(cx, cy - 1, cz));
        if (!stand || stand.boundingBox !== 'block' || SHORE_HAZARDS.has(stand.name)) continue;
        const feet = bot.blockAt(new Vec3(cx, cy, cz));
        const head = bot.blockAt(new Vec3(cx, cy + 1, cz));
        if (!isPassableDry(feet) || !isPassableDry(head)) continue;
        const boatDist = Math.hypot(cx + 0.5 - boat.position.x, cz + 0.5 - boat.position.z);
        if (boatDist > 3.4) continue;
        const cell = new Vec3(cx, cy, cz);
        const botDist = Math.hypot(cx + 0.5 - bot.entity.position.x, cy - bot.entity.position.y, cz + 0.5 - bot.entity.position.z);
        if (botDist > 7.5) continue;
        candidates.push({ cell, boatDist, botDist });
      }
    }
  }
  if (!candidates.length) return;
  candidates.sort((a, b) => (a.boatDist - b.boatDist) || (a.botDist - b.botDist));
  const release = walkOnlyPath(bot);
  try {
    for (const candidate of candidates.slice(0, 3)) {
      checkAbort(ctx);
      try {
        await gotoGoalOnce(bot, new goals.GoalBlock(candidate.cell.x, candidate.cell.y, candidate.cell.z), ctx, 6_000);
        return;
      } catch (err) {
        if (err && typeof err === 'object' && 'name' in err && (err as { name: string }).name === 'Aborted') throw err;
      }
    }
  } finally {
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
  const requireEmptyGroundedBoat = () => {
    const reasons: string[] = [];
    if (mounted()) reasons.push('自己当前仍乘坐载具');
    if (bot.entity.onGround !== true) reasons.push('自己尚未确认着地');
    if (!Array.isArray(boat.passengers)) reasons.push('船的乘客名单未同步');
    const passengers = [...(Array.isArray(boat.passengers) ? boat.passengers : []),
      ...Object.values(bot.entities).filter(e => e?.vehicle === boat)];
    if (passengers.length) reasons.push(`船已有乘客（实体编号 ${[...new Set(passengers.map(e => e.id))].slice(0, 4).join('、')}）`);
    if (reasons.length) throw new SkillBlocked(`回收前提未满足：${reasons.join('；')}。已停止，未攻击；未报告的条件不是失败原因，不推测乘客身份。`);
  };
  requireEmptyGroundedBoat();
  if (!isBoatWithinRecoverReach(bot, boat) && boat.position.distanceTo(bot.entity.position) <= 7.5) {
    await walkToRecoverShoreSpot(bot, boat, ctx);
    checkAbort(ctx);
    if (bot.entities[entityId] === boat && boat.isValid) requireEmptyGroundedBoat();
  }
  const lastBoatPos = boat.position.clone();
  for (; hits < 8; hits++) {
    checkAbort(ctx);
    if (bot.entities[entityId] !== boat || !boat.isValid) break;
    requireEmptyGroundedBoat();
    if (!isBoatWithinRecoverReach(bot, boat)) {
      const dist = boat.position.distanceTo(bot.entity.position).toFixed(1);
      const bx = Math.floor(boat.position.x), by = Math.floor(boat.position.y), bz = Math.floor(boat.position.z);
      throw new SkillBlocked(`点名空船 #${entityId} 在 (${bx}, ${by}, ${bz})（距当前约 ${dist} 格），不在3格内可见范围，未追船；先走到船旁 2–3 格干燥岸边再回收`);
    }
    await bot.lookAt(boat.position.offset(0, .3, 0)); checkAbort(ctx);
    // Revalidate after the awaited look; a passenger may have boarded meanwhile.
    if (bot.entities[entityId] !== boat || !boat.isValid) break;
    requireEmptyGroundedBoat();
    bot.attack(boat); await sleep(350);
  }
  checkAbort(ctx);
  if (bot.entities[entityId] === boat && boat.isValid) throw new SkillBlocked(`空船仍在（尝试${hits}次），服务端未确认破坏；没有无限攻击`, [], 'server');
  const deadline = Date.now() + 500;
  while (counts() <= before && Date.now() < deadline) {
    await sleep(100);
    checkAbort(ctx);
  }
  const gained = counts() - before;
  const nearbyDrop = gained > 0 ? null : Object.values(bot.entities ?? {}).find(e =>
    e && e.isValid !== false && (e.name === 'item' || e.type === 'object')
    && e.position && e.position.distanceTo(lastBoatPos) <= 6);
  const dropHint = nearbyDrop
    ? `附近掉落物见于 (${Math.floor(nearbyDrop.position.x)}, ${Math.floor(nearbyDrop.position.y)}, ${Math.floor(nearbyDrop.position.z)})，可用 pickup 收取；`
    : '先观察掉落物，再用 pickup 点名原船物品，';
  return `点名空船 entityId=${entityId} 已从当前实体列表消失；随身普通船净变化 ${gained >= 0 ? '+' : ''}${gained}。`
    + (gained > 0 ? '观察到船物品增加，按具体物品回读核验。' : `尚未确认收进背包；${dropHint}不能把消失当作已回收。`);
}
