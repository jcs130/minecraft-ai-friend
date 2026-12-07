/**
 * Multiplayer-safe navigation stewardship: protects player-built architectural blocks from
 * accidental pathfinder digging and caps automated vertical climbing to avoid sky-pillar grief.
 */
import type { Bot } from 'mineflayer';
import type { Movements } from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { CHEST_BLOCKS, FURNACE_BLOCKS } from './chests.ts';
import { cellText } from './cell-facts.ts';
import type { Cell } from './geometry.ts';
import { zhName } from './names.ts';
import { observedBlock } from './perception-sight.ts';
import { isSpawnAnchorBlock } from './policy.ts';

export const MAX_SURFACE_CLIMB = 8;

const NAVIGATION_FIXTURES = new Set<string>([
  ...CHEST_BLOCKS, ...FURNACE_BLOCKS, 'crafting_table', 'bookshelf', 'enchanting_table', 'cake',
  'brewing_stand', 'lectern', 'smithing_table', 'anvil', 'chipped_anvil', 'damaged_anvil',
  'beacon', 'cauldron', 'water_cauldron', 'lava_cauldron', 'powder_snow_cauldron',
  'rail', 'powered_rail', 'detector_rail', 'activator_rail', 'spawner', 'trial_spawner', 'vault',
]);

const PROTECTED_EXACT = new Set([
  'glass', 'glass_pane', 'tinted_glass', 'bricks', 'nether_bricks', 'red_nether_bricks',
  'mud_bricks', 'prismarine_bricks', 'end_stone_bricks', 'quartz_block', 'lantern', 'soul_lantern',
  'iron_bars', 'chain', 'amethyst_block', 'prismarine', 'dark_prismarine', 'purpur_block',
  'bookshelf', 'chiseled_bookshelf', 'hay_block', 'dried_kelp_block', 'bamboo_mosaic',
  'redstone_lamp', 'glowstone', 'sea_lantern', 'shroomlight', 'bell', 'composter', 'barrel',
  'loom', 'cartography_table', 'fletching_table', 'stonecutter', 'grindstone', 'ladder', 'scaffolding',
]);

const PROTECTED_PREFIXES = ['stripped_', 'polished_', 'chiseled_', 'smooth_', 'cut_', 'waxed_'];

const PROTECTED_SUFFIXES = [
  '_planks', '_slab', '_stairs', '_wall', '_fence', '_glass', '_glass_pane', '_bricks',
  '_concrete', '_terracotta', '_wool', '_carpet', '_sign', '_banner', '_copper', '_pillar',
  '_tiles', '_shulker_box', '_glazed_terracotta', '_pressure_plate', '_button', '_trapdoor',
];

/** Doors and gates are walkable through interaction, so preserve them even when optional protection is off. */
export function isNavigationFixture(name: string): boolean {
  return NAVIGATION_FIXTURES.has(name) || isSpawnAnchorBlock(name)
    || name.endsWith('_door') || name.endsWith('_fence_gate');
}

const supportProtection = new WeakSet<Movements>();

export function protectsStructureSupport(movements: Movements): boolean {
  return supportProtection.has(movements);
}

/** Classifies block material, not its placement history. Ordinary mining materials remain diggable. */
export function isProtectedBuiltBlock(name: string): boolean {
  const clean = name.replace(/^minecraft:/u, '').toLowerCase();
  if (!clean) return false;
  if (isNavigationFixture(clean) || PROTECTED_EXACT.has(clean)) return true;
  if (PROTECTED_PREFIXES.some(prefix => clean.startsWith(prefix))) return true;
  return PROTECTED_SUFFIXES.some(suffix => clean.endsWith(suffix));
}

/** Preserve a visible architectural block or the block directly beneath a visible fixture.
 * Ordinary rock and logs have many uses and do not establish a structure on their own. */
export function structureProtectionEvidence(bot: Bot, block: { name: string; position: Cell }, explicitStorageRemoval = false):
  { at: Cell; name: string; role: 'material' | 'fixture-above' } | null {
  const at = block.position;
  if (!explicitStorageRemoval && isProtectedBuiltBlock(block.name) && observedBlock(bot, at)) {
    return { at, name: block.name, role: 'material' };
  }
  const above = new Vec3(at.x, at.y + 1, at.z);
  const fixture = bot.blockAt(above, false);
  if (fixture && isNavigationFixture(fixture.name) && observedBlock(bot, above) && observedBlock(bot, at)) {
    return { at: above, name: fixture.name, role: 'fixture-above' };
  }
  return null;
}

export function structureProtectionNote(evidence: NonNullable<ReturnType<typeof structureProtectionEvidence>>): string {
  const observed = `${cellText(evidence.at)} 的${zhName(evidence.name)}`;
  return evidence.role === 'material'
    ? `${observed} 属于应保留的建材或设施，来源未核实，没拆`
    : `${observed} 是可见设施，保留其下方方块`;
}

/** Keep original fixture protection and optionally include ordinary architectural blocks. */
export function applyBuiltBlockProtection(bot: Bot, movements: Movements, includeBuilt = true): number {
  if (includeBuilt) supportProtection.add(movements);
  else supportProtection.delete(movements);
  const blocks = bot.registry?.blocksByName as Record<string, { id: number } | undefined> | undefined;
  if (!blocks) return 0;
  const protect = includeBuilt ? isProtectedBuiltBlock : isNavigationFixture;
  let added = 0;
  for (const [name, block] of Object.entries(blocks)) {
    if (!block || !protect(name)) continue;
    if (!movements.blocksCantBreak.has(block.id)) {
      movements.blocksCantBreak.add(block.id);
      added++;
    }
  }
  return added;
}
