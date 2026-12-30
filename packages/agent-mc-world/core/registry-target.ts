import type { Bot } from 'mineflayer';

/** A qualified attack names a registered entity type, never a username.
 * In particular a valid block/item id must not become a player selector. */
export function attackIdentity(bot: Pick<Bot, 'registry'>, target: string) {
  if (!target.includes(':')) return { name: target, entityOnly: false };
  if (!/^minecraft:[a-z][a-z0-9_]*$/u.test(target)) return null;
  const name = target.slice('minecraft:'.length);
  const entities = bot.registry?.entitiesByName;
  if (name === 'player' || !entities || !Object.hasOwn(entities, name) || !entities[name]) return null;
  return { name, entityOnly: true };
}

/** Bridge a real vanilla resource ID to Prismarine's bare registry keys.
 * Unknown namespaces and category-like resource IDs remain unchanged. */
export function registryTargetName(bot: Pick<Bot, 'registry'>, name: string): string {
  if (!name.startsWith('minecraft:')) return name;
  const bare = name.slice('minecraft:'.length);
  const registry = bot.registry as Bot['registry'] & { entitiesByName?: Record<string, unknown> };
  return registry.blocksByName?.[bare] || registry.itemsByName?.[bare] || registry.entitiesByName?.[bare]
    ? bare : name;
}
