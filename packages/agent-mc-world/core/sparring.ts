import type { Bot } from 'mineflayer';
import { zhEntity, zhName } from './names.ts';
import { isRangedWeaponName, weaponScore } from './weapon-capabilities.ts';

type Target = Bot['entities'][number];
const rounds = new WeakMap<Target, { bot: Bot; until: number }>();
const replyWindowMs = 30_000;

/** A late return hit belongs to the same bounded exchange, even after the task releases the hand. */
export function beginPlayerRound(bot: Bot, target: Target, bounded: boolean): () => void {
  if (target.type !== 'player') return () => {};
  if (!bounded) {
    rounds.delete(target);
    return () => {};
  }
  const round = { bot, until: Infinity };
  rounds.set(target, round);
  return () => { round.until = Date.now() + replyWindowMs; };
}

export function inPlayerRound(bot: Bot, target: Target | undefined | null): boolean {
  if (!target) return false;
  const round = rounds.get(target);
  return round?.bot === bot && round.until > Date.now();
}

export function isPlayerMeleeWeapon(name: string): boolean {
  return weaponScore(name) >= 30;
}

/** Defer a healthy unarmed player hit without choosing a body action. */
export function deferredPlayerContact(bot: Bot, target: Target | undefined, projectile: boolean, fleeHealth: number) {
  if (projectile || !Number.isFinite(bot.health) || bot.health <= 0 || bot.health < fleeHealth
    || target?.type !== 'player' || !target.isValid
    || !target.position || bot.entities[target.id] !== target) return null;
  const attackerHeld = target.heldItem?.name ?? target.equipment?.[0]?.name ?? null;
  if (attackerHeld && (isPlayerMeleeWeapon(attackerHeld) || isRangedWeaponName(attackerHeld))) return null;
  const who = target.username ?? zhEntity(target.name ?? 'player');
  const how = attackerHeld ? `拿着${zhName(attackerHeld)}` : '空手';
  return { who, attackerHeld,
    text: `玩家${who}${how}打了我一下(生命 ${Math.ceil(bot.health)}/20)，未自动拔剑反击。` };
}
