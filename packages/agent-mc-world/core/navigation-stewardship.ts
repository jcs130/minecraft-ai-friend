/**
 * Multiplayer-safe navigation stewardship: protects player-built architectural blocks from
 * accidental pathfinder digging and caps automated vertical climbing to avoid sky-pillar grief.
 */
import type { Bot } from 'mineflayer';
import type { Movements } from 'mineflayer-pathfinder';
import { CHEST_BLOCKS, FURNACE_BLOCKS } from './chests.ts';
import { isSpawnAnchorBlock } from './policy.ts';

export const MAX_SURFACE_CLIMB = 8;

const NAVIGATION_FIXTURES = new Set<string>([
  ...CHEST_BLOCKS, ...FURNACE_BLOCKS, 'crafting_table', 'bookshelf', 'enchanting_table', 'cake',
  'brewing_stand', 'lectern', 'smithing_table', 'anvil', 'chipped_anvil', 'damaged_anvil',
  'beacon', 'cauldron', 'water_cauldron', 'lava_cauldron', 'powder_snow_cauldron',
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
function isNavigationFixture(name: string): boolean {
  return NAVIGATION_FIXTURES.has(name) || isSpawnAnchorBlock(name)
    || name.endsWith('_door') || name.endsWith('_fence_gate');
}

/** Classifies block material, not its placement history. Ordinary mining materials remain diggable. */
export function isProtectedBuiltBlock(name: string): boolean {
  const clean = name.replace(/^minecraft:/u, '').toLowerCase();
  if (!clean) return false;
  if (isNavigationFixture(clean) || PROTECTED_EXACT.has(clean)) return true;
  if (PROTECTED_PREFIXES.some(prefix => clean.startsWith(prefix))) return true;
  return PROTECTED_SUFFIXES.some(suffix => clean.endsWith(suffix));
}

/** Keep original fixture protection and optionally include ordinary architectural blocks. */
export function applyBuiltBlockProtection(bot: Bot, movements: Movements, includeBuilt = true): number {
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
