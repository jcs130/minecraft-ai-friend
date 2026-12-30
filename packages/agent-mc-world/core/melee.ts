import { suppressSpeciesThreat, creeperFuseActive } from './entity-threat.ts';
/**
 * 动手那几下:挑兵器、够不够得着、挥击与冷却、远程接管的判据,以及附近敌对生物的读数。
 *
 * attack 技能与自保反射共用这一层;谁占着身体不在这里决定。
 */
import { piglinIsHostile } from './piglin.ts';
import { fatalDamageText, ownKillCredit } from './mob-death.ts';
import { sleep, type TaskAttackLease } from './skill-context.ts';
import { canSeeEntity, headInWater, positiveDimension } from './terrain.ts';
import {
  HYBRID_MELEE_AT, HYBRID_RANGED_AT, KITE_MAX_RANGE, KITE_MIN_RANGE, hasRangedLos, hasReadyRangedWeapon,
  type BowShotResult, type RangedTarget,
} from './ranged.ts';
import { type AttackMode } from './skills.ts';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import pathfinderPkg from 'mineflayer-pathfinder';
import { Aborted, SkillBlocked, SkillNoop, checkAbort, type SkillContext } from './skill-context.ts';
import { equipHandConfirmed, unequipSlotConfirmed } from './equipment.ts';
import { beginPlayerRound, isPlayerMeleeWeapon } from './sparring.ts';
import { attackIdentity } from './registry-target.ts';
import { isKnownTarget } from './entity-facts.ts';
import { dropGoal, findEntity, gotoGoal, levelTravelGoal, walkOnlyPath } from './travel.ts';
import { zhEntity } from './names.ts';
import { chooseHybridWeapon, type HybridWeapon } from './ranged.ts';
import { zhErrorText } from './receipt.ts';
import { itemsInReach } from './inventory.ts';
import { inventoryReadConfirmed } from './inventory-window-sync.ts';
import type { AttackEvidence } from '../src/contracts/attack-evidence.ts';
import { readDurability } from './item-facts.ts';
import { weaponScore } from './weapon-capabilities.ts';
import { corridorSafe } from './idle-actions.ts';
export { weaponScore, WEAPON_KIND_SCORE, WEAPON_TIER_SCORE } from './weapon-capabilities.ts';

const { goals } = pathfinderPkg;

export type HurtSource = Parameters<Bot['attack']>[0];

/** entityHurt 不带 source 时(旧协议路径)回退猜攻击者的距离上限,沿用旧判据的 6 格 */
export const REFLEX_HURT_FALLBACK_RANGE = 6;

/** Unattributed projectile damage can come from archers well outside melee range. */
export const REFLEX_RANGED_HURT_RANGE = 20;
const RANGED_HOSTILE = new Set(['skeleton', 'stray', 'bogged', 'pillager', 'witch',
  'blaze', 'ghast', 'illusioner', 'breeze']);

/** Candidate only: the protocol did not prove which distant mob fired. */
export function nearestRangedHostileWithin(bot: Bot, radius: number): HurtSource | null {
  let best: HurtSource | null = null;
  let bestD = radius;
  for (const entity of Object.values(bot.entities)) {
    if (!entity?.position || entity.isValid === false || entity === bot.entity ||
        !RANGED_HOSTILE.has(entity.name ?? '') ||
        Math.abs(entity.position.y - bot.entity.position.y) > 6) continue;
    const distance = entity.position.distanceTo(bot.entity.position);
    if (distance < bestD) { bestD = distance; best = entity as HurtSource; }
  }
  return best;
}

/** 半径内最近的敌对生物；排除玩家和自身，没有则返回 null。 */
export function nearestHostileWithin(bot: Bot, radius: number): HurtSource | null {
  let best: HurtSource | null = null;
  let bestD = radius;
  for (const id of Object.keys(bot.entities)) {
    const e = bot.entities[id as unknown as number];
    if (!e?.position || e.type === 'player' || e === bot.entity) continue;
    const name = e.name ?? '';
    if (suppressSpeciesThreat(bot, e) || (!HOSTILE.has(name) && !(name === 'piglin' && piglinIsHostile(bot, e)))) continue;
    const d = e.position.distanceTo(bot.entity.position);
    if (d < bestD) { bestD = d; best = e as unknown as HurtSource; }
  }
  return best;
}

/** 剑 1.6 攻速 → 满伤间隔 625ms;冷却不满就挥是软伤害。战斗会话与技能共用一份 */
export function meleeCooldownMs(bot: Bot): number {
  return attackCooldownMs(bot);
}

export function meleeWeapons(bot: Bot): ReturnType<Bot['inventory']['items']> {
  return itemsInReach(bot).filter(item => (item.count ?? 1) > 0 && weaponScore(item.name) >= 0
    && (readDurability(item)?.left ?? 1) > 0);
}

export function bestWeapon(bot: Bot, order: readonly string[] = []): ReturnType<Bot['inventory']['items']>[number] | null {
  const items = meleeWeapons(bot);
  for (const name of order) {
    const preferred = items.find(item => item.name === name);
    if (preferred) return preferred;
  }
  let best: ReturnType<Bot['inventory']['items']>[number] | null = null;
  let score = -1;
  for (const item of items) {
    const s = weaponScore(item.name);
    if (s > score) { score = s; best = item; }
  }
  return best;
}

/** Select the best melee weapon already seated in the 9-slot hotbar (selectable without window clicks). */
export function bestHotbarWeapon(bot: Bot, order: readonly string[] = []): ReturnType<Bot['inventory']['items']>[number] | null {
  const start = bot.inventory?.hotbarStart ?? 36;
  const items = meleeWeapons(bot).filter(item => typeof item.slot === 'number' && item.slot >= start && item.slot < start + 9);
  for (const name of order) {
    const preferred = items.find(item => item.name === name);
    if (preferred) return preferred;
  }
  let best: ReturnType<Bot['inventory']['items']>[number] | null = null;
  let score = -1;
  for (const item of items) {
    const s = weaponScore(item.name);
    if (s > score) { score = s; best = item; }
  }
  return best;
}

/** 1.9+ 攻速换算的满伤间隔。剑 1.6、斧 1.0,不满就挥是软伤害。 */
export function attackCooldownMs(bot: Bot): number {
  const name = bot.heldItem?.name ?? '';
  if (name.endsWith('_sword')) return 625;
  if (name.endsWith('_axe')) return 1_000;
  if (name === 'trident' || name.endsWith('_trident')) return 900;
  if (name === 'mace') return 1_667;
  if (name.endsWith('_pickaxe')) return 850;
  if (name.endsWith('_shovel') || name.endsWith('_hoe')) return 1_000;
  return 250;
}

export const MELEE_REACH = 3.2;
export const MELEE_CHASE = 8;
const MELEE_DIRECT_APPROACH_STALL_MS = 3_000;
const MELEE_APPROACH_GAIN = 0.35;
export const HOP_MS = 280;
export const STRAFE_MS = 400;

export function releaseMelee(bot: Bot): void {
  for (const k of ['forward', 'back', 'left', 'right', 'sprint', 'jump'] as const) {
    bot.setControlState(k, false);
  }
}

export async function aimAt(bot: Bot, entity: { position: { offset(x: number, y: number, z: number): unknown }; height?: number }): Promise<void> {
  await bot.lookAt(entity.position.offset(0, positiveDimension(entity.height, 1.6), 0) as never, true);
}

/**
 * 跳劈:落地才跳,下落才出手。冲刺中 crit 不成,先松 sprint。
 * 等不到下落(测试假实体没有速度)就 HOP_MS 后挥,不堵死循环。
 */
export async function hopCrit(bot: Bot): Promise<void> {
  if ((bot.entity as { isInWater?: boolean }).isInWater) return;
  if (bot.entity.onGround === false) return;
  bot.setControlState('sprint', false);
  bot.setControlState('jump', true);
  const deadline = Date.now() + HOP_MS;
  while (Date.now() < deadline) {
    await sleep(50);
    const vy = (bot.entity as { velocity?: { y?: number } }).velocity?.y;
    if (typeof vy === 'number' && vy < 0) break;
  }
  bot.setControlState('jump', false);
}

export function pressMelee(bot: Bot, entity: { position: { distanceTo(o: unknown): number }; name?: string }, strafeLeft: boolean | null): void {
  const d = entity.position.distanceTo(bot.entity.position);
  // Match combat CREEPER_SAFE (3.6) when fuse is lit; keep the old 3-block
  // back-off for an unlit creeper so spacing still allows a melee window.
  const creeperBack = entity.name === 'creeper' && (
    creeperFuseActive(bot, entity) ? d < 3.6 : d < 3
  );
  if (creeperBack) {
    bot.setControlState('forward', false);
    bot.setControlState('back', true);
    bot.setControlState('sprint', false);
  } else {
    bot.setControlState('back', false);
    bot.setControlState('forward', d > 1.6);
    bot.setControlState('sprint', d > 2.4);
  }
  bot.setControlState('left', strafeLeft === true);
  bot.setControlState('right', strafeLeft === false);
}

export async function meleeSwing(
  bot: Bot,
  entity: Parameters<Bot['attack']>[0],
  beforeAttack?: () => void | boolean,
): Promise<boolean> {
  await hopCrit(bot);
  await aimAt(bot, entity);
  if (beforeAttack?.() === false) return false;
  bot.attack(entity);
  return true;
}

/** 水下攻击回执附氧气读数，不额外用氧气阈值阻断主动攻击。 */
export function underwaterOxygenNote(bot: Bot): string {
  if (!headInWater(bot)) return '';
  return `;人在水下,氧气 ${Math.max(0, Math.min(20, bot.oxygenLevel ?? 20))}/20`;
}

export function rangedTargetOf(entity: NonNullable<Bot['entities'][string]>): RangedTarget {
  return {
    id: entity.id,
    ...(typeof entity.uuid === 'string' ? { uuid: entity.uuid } : {}),
    position: entity.position,
    ...(entity.height === undefined ? {} : { height: entity.height }),
    ...(entity.width === undefined ? {} : { width: entity.width }),
  };
}

export function forcedRangedIssue(bot: Bot, target: RangedTarget, preference?: string): string | null {
  if (!hasReadyRangedWeapon(bot, preference)) {
    const weapon = preference ? `指定远程武器 ${preference}` : '自动远程武器';
    return `当前${weapon}不可用；核对耐久、弹药或附魔`;
  }
  if (!hasRangedLos(bot, target)) return '目标被方块挡住,没有射线';
  return null;
}

export function rangedBlockedText(result: Exclude<BowShotResult, { kind: 'released' }>): string {
  if (result.reason === 'no_arrow') return '普通箭用完了';
  if (result.reason === 'no_los') return '目标被方块挡住,没有射线';
  if (result.reason === 'no_solution') return '这段距离没有可用的远程弹道';
  if (result.reason === 'too_close') return '目标贴得太近，无法安全远程出手';
  if (result.cause === 'bow_lost') return '选用的远程武器不再可用';
  if (result.cause === 'charge_unconfirmed') return '未确认弩已装填，停止发射';
  if (result.cause === 'launch_unconfirmed') return '未观察到发射证据，出手结果未知';
  if (result.cause === 'bot_lost') return '连接断了';
  if (result.cause === 'target_lost') return '目标离开视野了';
  return '这次远程出手在发射前被取消了';
}

export function attackStats(stats: TaskAttackLease): string {
  const thrown = stats.tridents ? `，投出三叉戟 ${stats.tridents} 支` : '';
  return `挥击 ${stats.swings} 次命中 ${stats.meleeHits} 次，弓或弩发射 ${stats.arrows} 次${thrown}，观察到远程命中 ${stats.rangedHits} 次` +
    `${stats.hurts > 0 ? `，期间挨打 ${stats.hurts} 次` : ''}`;
}

export function pressRanged(
  bot: Bot,
  distance: number,
  mode: AttackMode,
  strafeLeft: boolean,
): { retreating: boolean } {
  const kite = mode === 'kite';
  const retreat = distance <= HYBRID_MELEE_AT || (kite && distance < KITE_MIN_RANGE);
  const p = bot.entity.position, yaw = bot.entity.yaw;
  // Validate the short control corridor before pressing a key. In particular,
  // resuming an interrupted kite must not walk straight back into the same fire.
  const safe = (angle: number) => corridorSafe(bot, p, p.offset(-Math.sin(angle), 0, -Math.cos(angle)));
  const forward = kite && distance > KITE_MAX_RANGE && safe(yaw);
  const backward = retreat && safe(yaw + Math.PI);
  const lateral = kite && distance >= KITE_MIN_RANGE && distance <= KITE_MAX_RANGE;
  const left = lateral && strafeLeft && safe(yaw + Math.PI / 2);
  const right = lateral && !strafeLeft && safe(yaw - Math.PI / 2);
  bot.setControlState('jump', false);
  bot.setControlState('forward', forward);
  bot.setControlState('back', backward);
  bot.setControlState('sprint', forward);
  bot.setControlState('left', left);
  bot.setControlState('right', right);
  return { retreating: backward };
}

/** 一只在 32 格内的敌对生物读数 */
export interface HostileRead {
  e: NonNullable<Bot['entities'][string]>;
  d: number;
}

/** 32 格内所有敌对生物,由近到远。piglin 只在真敌对时算数(见 piglinIsHostile) */
export function hostilesAround(bot: Bot, from: { x: number; y: number; z: number }): HostileRead[] {
  const out: HostileRead[] = [];
  for (const id of Object.keys(bot.entities)) {
    const e = bot.entities[id];
    if (!e?.position || !e.name) continue;
    if (suppressSpeciesThreat(bot, e) || (!HOSTILE.has(e.name) && !(e.name === 'piglin' && piglinIsHostile(bot, e)))) continue;
    const d = e.position.distanceTo(from as never);
    if (d <= 32) out.push({ e, d });
  }
  return out.sort((a, b) => a.d - b.d);
}

export function nearestHostileTo(bot: Bot, from: { x: number; y: number; z: number }): HostileRead | null {
  return hostilesAround(bot, from)[0] ?? null;
}

export const HOSTILE = new Set([
  'zombie', 'skeleton', 'creeper', 'spider', 'cave_spider', 'enderman', 'witch',
  'slime', 'phantom', 'drowned', 'husk', 'stray', 'pillager', 'vindicator',
  'ravager', 'vex', 'evoker', 'silverfish', 'zombie_villager', 'blaze', 'ghast',
  'magma_cube', 'wither_skeleton', 'warden', 'bogged', 'breeze',
  'piglin_brute', 'hoglin', 'zoglin', 'endermite', 'illusioner', 'guardian',
]);

/**
 * 找目标半径放宽的几种。末地主岛十根黑曜石柱围成半径约 42 的圈,柱高到 100 多格:
 * 对面柱顶的水晶水平 84 格、高差 60 格上下,直线约 110 格;龙绕柱飞同一个范围。
 * 实际看得到多远由服务端的实体下发距离决定(Paper 的 entity-tracking-range.other 默认 64)。
 */
const FAR_TARGETS: Record<string, number> = { end_crystal: 128, ender_dragon: 128 };

export function attackTargetRadius(target: string): number { return FAR_TARGETS[target.replace(/^minecraft:/u, '').toLowerCase()] ?? 32; }

/** Preemption and execution must see the same live entity, not just the same label. */
export function visibleAttackTarget(
  bot: Bot, target: string, entityId?: number, radius = attackTargetRadius(target),
): NonNullable<Bot['entities'][string]> | null {
  const kind = attackIdentity(bot, target);
  if (!kind) return null;
  return findEntity(bot, kind.name, radius, candidate =>
    candidate.isValid !== false && (!kind.entityOnly || candidate.type !== 'player')
    && (entityId === undefined || candidate.id === entityId) && canSeeEntity(bot, candidate));
}

/**
 * 末影水晶不是活物,打掉时只有移除包,没有死亡状态;服务端紧接着在它的坐标上炸一次,
 * 爆炸包只发给 64 格内的玩家。爆心就是水晶坐标,0.5 格只容浮点误差。
 */
const CRYSTAL_BLAST_MATCH = 0.5;
/** 移除包与爆炸包在服务端同一刻先后发出;移除先到时再等两刻收爆炸包 */
const CRYSTAL_BLAST_WAIT_MS = 100;

interface ExplosionPacket {
  x?: number; y?: number; z?: number;
  /** 1.21.11 起爆心收进 center */
  center?: { x: number; y: number; z: number };
}

const BOSS_ATTACK_DEADLINE_MS = 180_000;
const DEFAULT_ATTACK_DEADLINE_MS = 45_000;
const HIGH_HP_BOSS_TARGETS = new Set(['warden', 'wither', 'ender_dragon', 'elder_guardian', 'ravager']);

/** High-HP boss targets need longer than 45s to resolve cleanly in melee or kiting. */
export function attackDeadlineMs(targetName: string): number {
  return HIGH_HP_BOSS_TARGETS.has(targetName) ? BOSS_ATTACK_DEADLINE_MS : DEFAULT_ATTACK_DEADLINE_MS;
}

export async function skillAttack(
  bot: Bot,
  target: string,
  mode: AttackMode = 'auto',
  ctx: SkillContext,
  entityId?: number,
  weaponName?: string,
  times?: number,
  noRetreat = false,
): Promise<string> {
  const forcedRanged = mode === 'ranged' || mode === 'kite';
  if (times !== undefined && (!Number.isSafeInteger(times) || times < 1 || times > 64)) throw new SkillBlocked('attack.times 要 1–64 的整数');
  if (forcedRanged && weaponName === 'unarmed') throw new SkillBlocked('空手不能发射远程武器，请选择 melee');
  const identity = attackIdentity(bot, target);
  if (!identity || !isKnownTarget(bot, identity.name)) {
    // A displayed translation is not a player or entity identity. Give
    // the registry spelling only on an unambiguous round trip. Never retarget.
    const ids = /[\u4e00-\u9fff]/u.test(target) ? Object.keys(bot.registry.entitiesByName ?? {})
      .filter(id=>/^[a-z_]{1,64}$/.test(id) && id!=='player' && zhEntity(id)===target) : [];
    const hint = ids.length===1 ? '本版本该译名对应类型 '+ids[0]+'，请先核对可见实体。' : '';
    throw new SkillBlocked(`不认识「${target}」这种目标；${hint}attack.target 要实体英文类型或玩家名，数字实体编号另填 entityId 并同时提供实际类型；未选择或攻击其他实体`);
  }
  const radius = attackTargetRadius(target);
  const entity = visibleAttackTarget(bot, target, entityId);
  target = identity.name;
  if (!entity && entityId !== undefined) {
    throw new SkillBlocked(`当前连接 ${radius} 格内没有可见的 ${target} entityId=${entityId}；ID 失效、类型不符或被遮挡，未改打其他实体；重新观察`);
  }
  // 要打的东西不在场 = 无事可做:没打输,是没得打(见 SkillNoop)
  if (!entity) throw new SkillNoop(`附近 ${radius} 格内没看见${zhEntity(target)}，不能隔墙选它作攻击目标`);
  const ranged = ctx.attack.ranged;
  const heldName = bot.heldItem?.name;
  // On player targets without an explicit weapon parameter, honor whatever weapon the bot is already
  // holding in the main hand instead of forcibly disarming to bare hand; if empty-handed or holding a
  // non-weapon item, stay unarmed rather than auto-drawing a sword from the bag.
  const playerSparsHeld = entity.type === 'player' && !forcedRanged && weaponName === undefined;
  const heldMeleeWeapon = playerSparsHeld && heldName && isPlayerMeleeWeapon(heldName) ? heldName : undefined;
  const heldRangedWeapon = playerSparsHeld && mode === 'auto' && (heldName === 'bow' || heldName === 'crossbow')
    && ranged?.ready(bot, heldName)
    ? heldName
    : undefined;
  const effectiveWeaponName = weaponName ?? heldMeleeWeapon;
  const rangedPreference = forcedRanged ? weaponName : heldRangedWeapon;
  const locksRanged = forcedRanged || heldRangedWeapon !== undefined;
  const unarmed = weaponName === 'unarmed' || (playerSparsHeld && !heldMeleeWeapon && !heldRangedWeapon);
  const allowAutoRanged = !unarmed && mode === 'auto' && effectiveWeaponName === undefined && entity.type !== 'player';
  const rangedSelection = forcedRanged ? mode : `主手锁定 ${heldRangedWeapon}`;
  const attemptLimit = times ?? (unarmed && entity.type === 'player' ? 1 : undefined);
  const selectedWeapon = () => effectiveWeaponName === undefined ? bestWeapon(bot)
    : meleeWeapons(bot).find(item => item.name === effectiveWeaponName) ?? null;
  const requireSelectedWeapon = (): void => {
    if (effectiveWeaponName === undefined || effectiveWeaponName === 'unarmed') return;
    if (!inventoryReadConfirmed(bot) || (bot as Bot & {deathLifecycle?:{inventorySynced?:boolean}}).deathLifecycle?.inventorySynced === false)
      throw new SkillBlocked('当前背包尚未确认，不能核对指定武器');
    if (!forcedRanged && !selectedWeapon()) throw new SkillBlocked(`指定近战武器 ${effectiveWeaponName} 不可用；没有换用其他武器或空手攻击`, [], 'local', 'resource-unavailable');
  };
  requireSelectedWeapon();
  // Auto selects usable weapons, not an implicit unarmed fallback. Recheck at execution, after any earlier
  // equip/craft/container steps. This does not disable spell programs or the cornered self-defence policy.
  if (mode === 'auto' && !unarmed) {
    checkAbort(ctx);
    const synced = (bot as Bot & { deathLifecycle?: { inventorySynced?: boolean } }).deathLifecycle?.inventorySynced;
    if (!inventoryReadConfirmed(bot) || synced === false)
      throw new SkillBlocked('当前背包读数尚未确认，不能判定武器可用；先等服务器完整槽位，不按旧库存或空包开战');
    if (!bestWeapon(bot) && !ctx.attack.ranged?.ready(bot)) {
      throw new SkillBlocked(`当前没有可选近战武器，主手为 ${bot.heldItem?.name ?? '空手'}；`
        + (hasReadyRangedWeapon(bot) ? '有合用的远程装备，但远程控制器暂不可用' : '没有可用远程装备')
        + '；auto 未改为空手挥击，未开始攻击。补给后重新核对实际背包与主手；法术和避险可单独选择');
    }
  }
  const selectedUuid = typeof entity.uuid === 'string' ? entity.uuid : undefined;
  const checkNamedTarget = (requireSight = false): void => {
    if (entityId === undefined && !unarmed && entity.type !== 'player') return;
    checkAbort(ctx);
    if (bot.entities[entityId ?? entity.id] !== entity || entity.isValid === false
        || (selectedUuid !== undefined && entity.uuid !== selectedUuid)) {
      throw new SkillBlocked(`点名实体 entityId=${entity.id} 已失效；未改打其他实体，重新观察`, [], 'local', 'attack-target-unconfirmed');
    }
    // Ordinary brief occlusion keeps the existing 1.5-second tracking grace.
    // Recheck sight immediately before a physical swing or ranged preparation.
    if (requireSight && !canSeeEntity(bot, entity)) throw new SkillBlocked(`点名实体 entityId=${entity.id} 已被遮挡；未继续攻击，重新观察`, [], 'local', 'attack-target-unconfirmed');
  };
  if (forcedRanged) {
    const issue = forcedRangedIssue(bot, rangedTargetOf(entity), rangedPreference);
    if (!ranged || issue) {
      throw new SkillBlocked(`${issue ?? '远程控制器现在不可用'};${mode} 不会改用近战`);
    }
  }
  // 血线撤退只针对可能还手的目标；玩家、敌对生物及主动攻击的普通猪灵均适用。
  const attackName = entity.name ?? '';
  const dangerous = entity.type === 'player'
    || HOSTILE.has(attackName)
    // 这一步是**主动**打它:攻击本身就是挑衅,金甲带来的中立当场作废,所以 provoked 传真
    || (attackName === 'piglin' && piglinIsHostile(bot, entity, true));
  const stats = ctx.attack.acquire(entity.id);
  const endPlayerRound = beginPlayerRound(bot, entity, unarmed || times !== undefined);
  const deadline = Date.now() + attackDeadlineMs(attackName);
  let lastSwing = 0;
  let inMelee = false;
  let strafeLeft = false;
  let strafeAt = 0;
  let weapon: HybridWeapon = locksRanged
    || (allowAutoRanged && ranged?.ready(bot) && !bestWeapon(bot))
    ? 'ranged'
    : 'melee';
  let desperate = false;
  let retreatFailed = false;
  let chaseWithoutProgress = 0;
  let directApproach: { distance: number; since: number } | null = null;
  let rangedRetryAfter = 0;
  let tridentInFlightUntil = 0;
  let outOfSightSince = 0;
  let lastSwingMainHand: string | null | undefined;
  const attempts = () => stats.swings + stats.arrows + (stats.tridents ?? 0);
  const checkUnarmed = (): void => {
    checkAbort(ctx);
    if (!inventoryReadConfirmed(bot) || (bot as Bot & {deathLifecycle?: {inventorySynced?: boolean}}).deathLifecycle?.inventorySynced === false || bot.currentWindow || bot.inventory.selectedItem)
      throw new SkillBlocked('当前主手槽位、窗口或物品光标尚未就绪，未继续空手切磋');
  };
  const equipMelee = async (): Promise<void> => {
    ranged?.abort();
    if (unarmed) {
      checkUnarmed();
      if (bot.heldItem) {
        const inv = bot.inventory;
        const emptyHotbar = inv.slots.findIndex((item, i) => i >= inv.hotbarStart && i < inv.hotbarStart + 9 && item === null);
        if (emptyHotbar >= 0) bot.setQuickBarSlot(emptyHotbar - inv.hotbarStart);
        else if ((inv.firstEmptyInventorySlot?.() ?? -1) >= 0) await unequipSlotConfirmed(bot, 'hand');
        else throw new SkillBlocked('没有空格收起主手物品，未丢弃物品或出拳');
      }
      checkUnarmed();
      if (bot.heldItem) throw new SkillBlocked('主手仍有物品，未出拳');
      return;
    }
    requireSelectedWeapon();
    const best = selectedWeapon();
    if (!best || bot.heldItem?.name === best.name) return;
    checkAbort(ctx);
    const equipDeadline = Date.now() + 3_000;
    let active = true;
    const checkEquipmentActive = (): void => {
      checkAbort(ctx);
      checkNamedTarget();
      if (!active) throw new SkillBlocked('原攻击已结束，不继续换手');
      if (stats.disconnected) throw new SkillBlocked('换手期间连接断开');
      if (!noRetreat && !desperate && dangerous && ctx.fleeHealth() > 0 && (bot.health ?? 20) < ctx.fleeHealth()) {
        throw new SkillBlocked('换手等待期间生命低于撤退线，释放攻击任务的身体占用');
      }
      if (Date.now() >= equipDeadline) throw new SkillBlocked('换手超过3秒仍未确认，不重试库存操作');
    };
    let guard: ReturnType<typeof setInterval> | undefined;
    try {
      const interrupted = new Promise<never>((_resolve, reject) => {
        guard = setInterval(() => {
          try {
            checkEquipmentActive();
          } catch (error) { reject(error); }
        }, 50);
      });
      await Promise.race([equipHandConfirmed(bot, best, checkEquipmentActive), interrupted]);
    }
    catch (error) {
      checkAbort(ctx);
      throw new SkillBlocked(`近战武器 ${best.name} 换手失败:${String(error)};未改为空手攻击;${attackStats(stats)}`);
    }
    finally { active = false; if (guard !== undefined) clearInterval(guard); }
    checkAbort(ctx);
    if (bot.heldItem?.name !== best.name) {
      throw new SkillBlocked(`近战武器 ${best.name} 未在主手确认，实际为 ${bot.heldItem?.name ?? '空手'};未改为空手攻击;${attackStats(stats)}`);
    }
  };
  const releaseWalkOnly = walkOnlyPath(bot);
  const crystal = entity.name === 'end_crystal';
  const creeper = entity.name === 'creeper';
  const watchBlast = crystal || creeper;
  const blastMatchDist = creeper ? Math.max(CRYSTAL_BLAST_MATCH, 5.5) : CRYSTAL_BLAST_MATCH;
  let blasted = false;
  let onBlast: (() => void) | null = null;
  const onExplosion = (packet: ExplosionPacket): void => {
    const at = packet.center ?? packet;
    if (typeof at.x !== 'number' || typeof at.y !== 'number' || typeof at.z !== 'number') return;
    if (entity.position.distanceTo(new Vec3(at.x, at.y, at.z)) > blastMatchDist) return;
    blasted = true;
    onBlast?.();
  };
  if (watchBlast) bot._client.on('explosion', onExplosion);
  try {
    if (weapon === 'melee') await equipMelee();
    while (!stats.dead && !blasted && entity.isValid && Date.now() < deadline && (attemptLimit === undefined || attempts() < attemptLimit)) {
      // 某些寻路或远程回执会立即返回；每轮让出一个游戏 tick，避免空转饿死协议 keepalive。
      await sleep(50);
      checkAbort(ctx);
      if (stats.disconnected) throw new SkillBlocked(`连接断了,主动攻击已取消;${attackStats(stats)}`);
      if (stats.dead) break;
      checkNamedTarget();
      requireSelectedWeapon();
      if (!canSeeEntity(bot, entity)) {
        outOfSightSince ||= Date.now();
        directApproach = null;
        releaseMelee(bot);
        ranged?.abort();
        dropGoal(bot, 'task', '目标离开视线', ctx.diag);
        if (Date.now() - outOfSightSince >= 1_500) {
          throw new SkillBlocked(`${zhEntity(target)}离开视线，停止攻击;${attackStats(stats)}`, [], 'local', 'attack-target-unconfirmed');
        }
        continue;
      }
      outOfSightSince = 0;
      const floor = ctx.fleeHealth();
      if (!noRetreat && !desperate && dangerous && floor > 0 && (bot.health ?? 20) < floor) {
        // 撤退是任务的一部分:走完再汇报,不能丢下一个方向就报错收工
        releaseMelee(bot);
        ranged?.abort();
        ctx.escape.active = true;
        const hp = Math.ceil(bot.health ?? 0);
        const start = bot.entity.position.clone();
        const hurtMark = stats.hurts;
        const away = bot.entity.position.minus(entity.position).normalize().scaled(24);
        const dest = bot.entity.position.plus(away);
        let pathError: string | null = null;
        await gotoGoal(bot, levelTravelGoal(dest.x, dest.z), ctx).catch((error: unknown) => {
          if (error instanceof Aborted) throw error;
          pathError = error instanceof Error ? zhErrorText(error.message) : String(error);
        });
        const p = bot.entity.position;
        const moved = p.distanceTo(start);
        const distance = entity.position.distanceTo(p);
        const hurtAgain = stats.hurts > hurtMark;
        const safe = moved >= 3 && distance >= KITE_MIN_RANGE && !hurtAgain;
        if (stats.dead || !entity.isValid) break;
        if (safe) {
          throw new SkillBlocked(
            `${stats.swings > 0 ? '打到一半' : `没跟${zhEntity(target)}动手`},生命 ${hp}/20 低于撤退线;` +
              `确认撤开 ${Math.round(moved * 10) / 10} 格,现在离目标 ${Math.round(distance * 10) / 10} 格` +
              `${pathError ? `(${pathError})` : ''};${attackStats(stats)}${underwaterOxygenNote(bot)}`,
          );
        }
        // 跑不动或撤退中还在掉血时，血线的前提已经失效；本步继续持有身体回身还手。
        desperate = true;
        retreatFailed = true;
        ctx.escape.active = false;
        weapon = locksRanged ? 'ranged' : 'melee';
        if (weapon === 'melee') await equipMelee();
        ctx.diag?.write({
          lane: 'skill', event: 'attack-cornered', taskId: ctx.taskId,
          msg: `主动攻击撤退失败:只挪 ${Math.round(moved * 10) / 10} 格${hurtAgain ? ',仍在受击' : ''},回身还手`,
          data: { target, mode, moved, distance, hurtAgain, pathError },
        });
        continue;
      }
      const d = entity.position.distanceTo(bot.entity.position);
      const rangedReady = (locksRanged || allowAutoRanged) && Date.now() >= rangedRetryAfter && Boolean(ranged?.ready(bot, rangedPreference));
      if (weapon === 'ranged' && !rangedReady && Date.now() < tridentInFlightUntil) {
        pressRanged(bot, d, mode, strafeLeft);
        continue;
      }
      if (!locksRanged && !desperate && mode === 'auto' && weapon === 'ranged' && !rangedReady && !bestWeapon(bot)) {
        throw new SkillBlocked(`远程武器已不可用，且没有可切换的近战武器；未改为空手攻击;${attackStats(stats)}`);
      }
      const nextWeapon = locksRanged
        ? 'ranged'
        : mode === 'melee' || effectiveWeaponName !== undefined ? 'melee' : !desperate && rangedReady && !bestWeapon(bot)
          ? 'ranged' : chooseHybridWeapon(weapon, d, rangedReady);
      if (nextWeapon !== weapon) {
        weapon = nextWeapon;
        releaseMelee(bot);
        if (weapon === 'melee') await equipMelee();
      }

      if (weapon === 'ranged') {
        inMelee = false;
        directApproach = null;
        dropGoal(bot, 'task', '改用远程,寻路器让位', ctx.diag);
        if (!rangedReady || !ranged) {
          if (locksRanged) {
            throw new SkillBlocked(`${forcedRangedIssue(bot, rangedTargetOf(entity), rangedPreference) ?? '远程控制器现在不可用'};${rangedSelection} 不会改用近战;${attackStats(stats)}`);
          }
          weapon = 'melee';
          await equipMelee();
          continue;
        }
        if (Date.now() >= strafeAt) {
          strafeLeft = !strafeLeft;
          strafeAt = Date.now() + STRAFE_MS;
        }
        await aimAt(bot, entity);
        if (stats.dead) break;
        checkNamedTarget(true);
        const motion = pressRanged(bot, d, mode, strafeLeft);
        // Explicit kite asks for spacing first. Auto/ranged may shoot while
        // making room; the hybrid weapon preference is not a projectile range limit.
        // A blocked retreat is not a reason to withhold a valid shot forever.
        // The ranged controller still verifies LOS, ballistics and the attack lease.
        if (mode === 'kite' && d < KITE_MIN_RANGE && motion.retreating) {
          await sleep(50);
          continue;
        }
        const result = await ranged.shoot(rangedTargetOf(entity), stats.token, rangedPreference);
        checkAbort(ctx);
        // Count an actual release even if death arrives before its RPC settles.
        // A cancelled preparation is zero launches; a launch does not prove a kill.
        if (result.kind === 'released') {
          if (result.weapon === 'trident') {
            stats.tridents = (stats.tridents ?? 0) + 1;
            tridentInFlightUntil = result.hitWindow.until;
          } else stats.arrows += 1;
        }
        if (stats.dead) break;
        if (result.kind === 'released') {
          continue;
        }
        // 准备远程武器期间目标已消失，交给循环后的结算。
        if (result.cause === 'target_lost' && !entity.isValid) break;
        if (locksRanged) {
          throw new SkillBlocked(`${rangedBlockedText(result)};${rangedSelection} 不会改用近战;${attackStats(stats)}`);
        }
        if (
          result.reason === 'aborted' &&
          ['bot_lost', 'lease', 'death', 'target_lost'].includes(result.cause ?? '')
        ) {
          throw new SkillBlocked(`${rangedBlockedText(result)};${attackStats(stats)}`);
        }
        // 仍会选远程的距离上不改近战,射不出就受阻
        const away = entity.position.distanceTo(bot.entity.position);
        if (!bestWeapon(bot)) {
          throw new SkillBlocked(`${rangedBlockedText(result)};没有可切换的近战武器，未改为空手攻击;${attackStats(stats)}`);
        }
        if (chooseHybridWeapon('melee', away, Boolean(ranged.ready(bot))) === 'ranged') {
          throw new SkillBlocked(
            `${rangedBlockedText(result)};相距 ${Math.round(away * 10) / 10} 格,auto 在 ${HYBRID_RANGED_AT} 格外不改近战;` +
              `${attackStats(stats)}${underwaterOxygenNote(bot)}`,
          );
        }
        // 自动模式下无射线等即时失败，先尝试靠近，别在同一位置立即切回远程。
        rangedRetryAfter = Date.now() + 5_000;
        weapon = 'melee';
        await equipMelee();
        continue;
      }

      const directRange = d > MELEE_REACH && d <= MELEE_CHASE;
      if (!directRange) directApproach = null;
      else if (!directApproach || d <= directApproach.distance - MELEE_APPROACH_GAIN) {
        directApproach = { distance: d, since: Date.now() };
      }
      // Visible within the short chase band is not the same as reachable.
      // If turning and strafing fail to close range, let the normal walk-only route find an approach.
      const directStalled = directApproach !== null && Date.now() - directApproach.since >= MELEE_DIRECT_APPROACH_STALL_MS;
      if (d > MELEE_CHASE || directStalled) {
        if (directStalled) {
          ctx.diag?.write({ lane: 'skill', event: 'melee-approach-stalled', taskId: ctx.taskId,
            msg: '直接接近没有缩短到近战距离，释放按键并尝试寻路',
            data: { entityId: entity.id, distance: d, windowMs: MELEE_DIRECT_APPROACH_STALL_MS } });
        }
        directApproach = null;
        inMelee = false;
        releaseMelee(bot);
        const before = bot.entity.position.clone();
        try {
          await gotoGoal(bot, new goals.GoalFollow(entity, 2), ctx);
        } catch (error) {
          if (error instanceof Aborted) throw error;
          const why = error instanceof Error ? zhErrorText(error.message) : String(error);
          const message = `追不上${zhEntity(target)}: ${why};${attackStats(stats)}`;
          if (error instanceof SkillBlocked) {
            throw new SkillBlocked(message, error.scene, error.source, error.code, error.decision);
          }
          throw new SkillBlocked(message);
        }
        const afterDistance = entity.position.distanceTo(bot.entity.position);
        if (directStalled && entity.isValid && !stats.dead && afterDistance > MELEE_REACH
          && afterDistance >= d - MELEE_APPROACH_GAIN) {
          throw new SkillBlocked(`追不上${zhEntity(target)}: 尝试调整站位后仍未接近到出手距离;${attackStats(stats)}`,
            [], 'local', 'control-no-progress');
        }
        if (entity.isValid && !stats.dead && afterDistance > MELEE_CHASE && bot.entity.position.distanceTo(before) < 0.3) {
          chaseWithoutProgress++;
          if (chaseWithoutProgress >= 2) {
            throw new SkillBlocked(`追不上${zhEntity(target)}: 寻路返回了但位置没有前进;${attackStats(stats)}`,
              [], 'local', 'control-no-progress');
          }
          // pathfinder 可以在空路径上立刻 resolve；让协议与战斗事件有处理时间。
          await sleep(150);
        } else {
          chaseWithoutProgress = 0;
        }
        continue;
      }
      chaseWithoutProgress = 0;
      if (!inMelee) {
        dropGoal(bot, 'task', '够得着了,自己打', ctx.diag);
        inMelee = true;
      }
      if (Date.now() >= strafeAt) {
        strafeLeft = !strafeLeft;
        strafeAt = Date.now() + STRAFE_MS;
      }
      await aimAt(bot, entity);
      if (stats.dead) break;
      pressMelee(bot, entity, dangerous ? strafeLeft : null);
      if (d <= MELEE_REACH && Date.now() - lastSwing >= attackCooldownMs(bot)) {
        if (!unarmed && (weaponScore(bot.heldItem?.name ?? '') < 0 || effectiveWeaponName !== undefined && bot.heldItem?.name !== effectiveWeaponName)) await equipMelee();
        await meleeSwing(bot, entity, () => {
          if (stats.dead) throw new SkillBlocked('目标已确认死亡，未继续挥击');
          checkNamedTarget(true);
          requireSelectedWeapon();
          if (unarmed) {
            checkUnarmed();
            if (bot.heldItem) throw new SkillBlocked(`出拳前主手变为 ${bot.heldItem.name}，已收手；${attackStats(stats)}`);
          } else if (effectiveWeaponName !== undefined && bot.heldItem?.name !== effectiveWeaponName)
            throw new SkillBlocked(`主手已不再是指定武器 ${effectiveWeaponName}，未出手`);
          lastSwingMainHand = bot.heldItem?.name ?? null;
          stats.lastSwingAt = Date.now();
          stats.lastSwingTargetId = entity.id;
          stats.swings += 1;
        });
        lastSwing = Date.now();
      } else {
        await sleep(50);
      }
    }
    if (watchBlast && !blasted && !entity.isValid) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, CRYSTAL_BLAST_WAIT_MS);
        onBlast = () => { clearTimeout(timer); resolve(); };
      });
    }
  } catch (error) {
    // A matching death or target explosion may settle while navigation, aim or equipment is waiting.
    // Preserve that observed terminal, but never swallow cancellation or link loss.
    if (!((stats.dead || blasted) && !stats.disconnected && !ctx.aborted() && error instanceof SkillBlocked)) throw error;
  } finally {
    endPlayerRound();
    if (watchBlast) bot._client.removeListener('explosion', onExplosion);
    releaseMelee(bot);
    ranged?.abort();
    ctx.escape.active = false;
    ctx.attack.release(stats);
    releaseWalkOnly();
    let targetState: AttackEvidence['targetState'] = stats.dead ? 'death-observed'
      : blasted ? 'explosion-observed' : !entity.isValid || bot.entities[entity.id] !== entity
        || (selectedUuid !== undefined && entity.uuid !== selectedUuid) ? 'untracked' : 'unknown';
    if (targetState === 'unknown' && !stats.disconnected) {
      try { targetState = canSeeEntity(bot, entity) ? 'visible' : 'occluded'; } catch { /* unknown */ }
    }
    const evidence: AttackEvidence = { schema: 'agent-mc-attack-evidence/v1', sampledAt: new Date().toISOString(),
      target: { entityId: entity.id, uuid: selectedUuid ?? null, name: entity.username ?? entity.name ?? target }, targetState,
      deathObservedAt: typeof stats.deathObservedAt === 'number' ? new Date(stats.deathObservedAt).toISOString() : null,
      ownKillCredit: stats.fatalDamage ? ownKillCredit(bot, stats.fatalDamage) : null,
      ...(stats.fatalDamage ? { fatalDamage: stats.fatalDamage } : {}),
      attempts: { meleeSwings: stats.swings, arrowsReleased: stats.arrows,
        ...(stats.tridents ? { tridentsThrown: stats.tridents } : {}) },
      ...(lastSwingMainHand !== undefined ? {lastSwingMainHand} : {}),
      observedHits: { melee: stats.meleeHits, ranged: stats.rangedHits }, goalVerified: false };
    try { ctx.recordObservation?.({ ...evidence }); } catch { /* A failed evidence sink never changes the native verdict. */ }
  }
  const handNote = lastSwingMainHand === undefined ? '' : `；末次挥击主手=${lastSwingMainHand ?? '空手'}`;
  if (blasted) {
    // A nearby explosion is observed, but it does not identify who caused it.
    return creeper
      ? `苦力怕在原位自爆了（未击杀，${attackStats(stats)}）${underwaterOxygenNote(bot)}`
      : `${zhEntity(target)}在原位炸了(${attackStats(stats)})${underwaterOxygenNote(bot)}`;
  }
  if (crystal && !entity.isValid) {
    const away = Math.round(entity.position.distanceTo(bot.entity.position));
    throw new SkillBlocked(
      `${zhEntity(target)}不见了,没收到它原位的爆炸(消失时相距 ${away} 格);` +
        attackStats(stats),
    );
  }
  if (stats.dead) {
    if (stats.fatalDamage) return fatalDamageText(stats.fatalDamage) + '（' + attackStats(stats) + '）' + handNote;
    return `确认${zhEntity(target)}死亡，未确认本人击杀归属(${attackStats(stats)})${retreatFailed ? ';撤退期间观察到目标死亡' : ''}${underwaterOxygenNote(bot)}${handNote}`;
  }
  if (attemptLimit !== undefined && attempts() >= attemptLimit)
    return `对 ${entity.username ?? target} 已按约定出手 ${attempts()} 次，收手；${attackStats(stats)}${handNote}。胜负未判定。`;
  if (!entity.isValid) {
    throw new SkillBlocked(`交手中${zhEntity(target)}离开了视野,没有把“消失”算成击杀;${attackStats(stats)}${underwaterOxygenNote(bot)}`, [], 'local', 'attack-target-unconfirmed');
  }
  if (entity.isValid) {
    throw new SkillBlocked(
      `${attackStats(stats)}未确认${zhEntity(target)}死亡,超时收手${underwaterOxygenNote(bot)}`,
    );
  }
  throw new SkillBlocked(`没有确认${zhEntity(target)}死亡;${attackStats(stats)}`);
}
