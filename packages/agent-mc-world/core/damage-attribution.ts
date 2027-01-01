import type { Bot } from 'mineflayer';
import { entitySpecies } from './entity-native-state.ts';
import { runtimeRegistryName } from './runtime-registry.ts';

/** Java carries source IDs plus one. Other body adapters may already have decoded them. */
export interface DamagePacket {
  entityId: number;
  sourceTypeId?: number;
  sourceCauseId?: number;
  sourceDirectId?: number;
  sourcePosition?: { x: number; y: number; z: number } | null;
  nativeSourceType?: string;
  nativeDecodedIds?: boolean;
}

export function damageIds(p: DamagePacket) {
  const decode = (raw?: number) => {
    if (raw === undefined || !Number.isSafeInteger(raw)) return null;
    const id = p.nativeDecodedIds === true ? raw : raw - 1;
    return id >= 0 ? id : null;
  };
  return { causeId: decode(p.sourceCauseId), directId: decode(p.sourceDirectId) };
}

const living = new Set(['mob', 'hostile', 'animal', 'passive', 'ambient', 'water_creature', 'player']);
const ranged = new Set(['arrow', 'trident', 'mob_projectile', 'fireball', 'unattributed_fireball', 'thrown', 'wither_skull']);

export function damageAttribution(bot: Bot, p: DamagePacket) {
  const { causeId, directId } = damageIds(p);
  const sourceType = p.nativeDecodedIds === true && typeof p.nativeSourceType === 'string'
    && /^[a-z0-9_:/.]{1,160}$/.test(p.nativeSourceType)
    ? p.nativeSourceType : p.sourceTypeId !== undefined
      ? runtimeRegistryName(bot, 'minecraft:damage_type', p.sourceTypeId) : null;
  const cause = causeId === null ? undefined : bot.entities?.[causeId];
  const direct = directId === null ? undefined : bot.entities?.[directId];
  const causeName = entitySpecies(bot, cause);
  const directName = direct === cause ? causeName : entitySpecies(bot, direct);
  const category = (entity: Bot['entity'] | undefined, name: string | null) =>
    (name && bot.registry?.entitiesByName?.[name]?.type) || entity?.type;
  const kind = sourceType?.replace(/^minecraft:/, '') ?? '';
  const directType = category(direct, directName);
  const projectile = directType === 'projectile' || ranged.has(kind);
  // A missing owner cannot turn an arrow into an enemy. Never target a projectile
  // or a known non-living cause. A verified hit from an unnamed mob stays actionable.
  const causeType = category(cause, causeName);
  const actorId = causeId !== null
    ? (causeId === bot.entity?.id || causeType === 'projectile' || causeName === 'armor_stand' ? null : causeId)
    : direct?.isValid && directId !== bot.entity?.id && !projectile && directName !== 'armor_stand'
      && living.has(directType ?? '') ? directId : null;
  const actorEntity = actorId === null ? undefined : causeId === null ? direct : cause;
  const actorName = actorId === null ? null : causeId === null ? directName : causeName;
  return { sourceType, causeId, directId, causeName, directName, direct, actorId, actorEntity, actorName, projectile };
}

/** Only describe the verified impact. In particular an arrow identifies no shooter. */
export function unresolvedImpact(sourceType: string | null, projectile: boolean): string {
  switch (sourceType?.replace(/^minecraft:/, '')) {
    case 'arrow': return '中箭了，没看清射手';
    case 'trident': return '被三叉戟击中，没看清对方';
    case 'mob_attack': case 'player_attack': case 'mob_attack_no_aggro': return '遭到近战攻击，没看清对方';
    case 'explosion': case 'player_explosion': return '受到爆炸伤害，来源未确认';
    default: return projectile ? '被投射物击中，没看清对方' : '受到攻击，没看清对方';
  }
}
