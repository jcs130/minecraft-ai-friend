/**
 * Shared item classification, protection, and melee ranking rules used by
 * hand-safety, organized storage, toss/stow guardrails, and warehouse queries.
 */
import type { NameRegistry } from './chests.ts';
import { itemCustomName } from './item-display.ts';
import {
  type Durability, type EnchantRegistry, type ItemEnchant, type ItemLike,
  readDurability, readEnchants,
} from './item-facts.ts';
import { FOOD_COOKING } from './vanilla-food.ts';

export type ItemCategory = 'weapon_gear' | 'tool' | 'consumable' | 'material' | 'misc' | 'special';

export const ITEM_CATEGORIES: readonly ItemCategory[] = [
  'weapon_gear', 'tool', 'consumable', 'material', 'misc', 'special',
];

export const ITEM_CATEGORY_LABELS: Readonly<Record<ItemCategory, string>> = Object.freeze({
  weapon_gear: '武器装备',
  tool: '实用工具',
  consumable: '消耗品',
  material: '耗材建材',
  misc: '杂物',
  special: '特殊珍贵',
});

const CATEGORY_ALIASES: Readonly<Record<string, ItemCategory>> = Object.freeze({
  weapon_gear: 'weapon_gear', weapon: 'weapon_gear', weapons: 'weapon_gear',
  gear: 'weapon_gear', armor: 'weapon_gear', equipment: 'weapon_gear',
  '武器装备': 'weapon_gear', '武器': 'weapon_gear', '装备': 'weapon_gear', '护甲': 'weapon_gear',
  tool: 'tool', tools: 'tool', '实用工具': 'tool', '工具': 'tool',
  consumable: 'consumable', consumables: 'consumable', food: 'consumable',
  '消耗品': 'consumable', '补给': 'consumable', '食物': 'consumable',
  material: 'material', materials: 'material', supplies: 'material',
  '耗材建材': 'material', '耗材': 'material', '建材': 'material', '材料': 'material',
  misc: 'misc', junk: 'misc', clutter: 'misc', '杂物': 'misc', '垃圾': 'misc',
  special: 'special', precious: 'special',
  '特殊珍贵': 'special', '特殊': 'special', '珍贵': 'special',
});

export function parseItemCategory(input: string): ItemCategory | null {
  const key = input.trim().toLowerCase();
  return CATEGORY_ALIASES[key] ?? null;
}

export interface ItemClassification {
  category: ItemCategory;
  label: string;
  protected: boolean;
  valuable: boolean;
  reason?: string;
}

export type ClassifiableItem = ItemLike & {
  name: string;
  customName?: unknown;
  displayName?: string | null;
  durability?: Durability | null;
  enchantments?: readonly ItemEnchant[];
};

const WEAPON_GEAR_EXACT = new Set([
  'trident', 'mace', 'bow', 'crossbow', 'shield',
  'turtle_helmet', 'elytra', 'totem_of_undying', 'wolf_armor',
]);
const WEAPON_GEAR_SUFFIXES = [
  '_sword', '_helmet', '_chestplate', '_leggings', '_boots', '_horse_armor',
];

const TOOL_EXACT = new Set([
  'shears', 'flint_and_steel', 'fishing_rod', 'carrot_on_a_stick', 'warped_fungus_on_a_stick',
  'compass', 'recovery_compass', 'clock', 'spyglass', 'brush',
  'bucket', 'water_bucket', 'lava_bucket', 'milk_bucket', 'powder_snow_bucket',
  'lead', 'saddle', 'minecart', 'chest_minecart',
]);
const TOOL_SUFFIXES = ['_pickaxe', '_axe', '_shovel', '_hoe', '_boat', '_chest_boat', '_raft', '_chest_raft'];

const SPECIAL_EXACT = new Set([
  'enchanted_book', 'written_book', 'writable_book', 'filled_map', 'map', 'name_tag',
  'nether_star', 'dragon_egg', 'heart_of_the_sea', 'heavy_core', 'beacon', 'conduit',
  'ender_chest', 'shulker_box', 'trial_key', 'ominous_trial_key', 'echo_shard',
]);

// Checked before consumable so hazardous items (rotten_flesh, spider_eye, etc.) stay misc.
const MISC_EXACT = new Set([
  'rotten_flesh', 'spider_eye', 'poisonous_potato', 'pufferfish',
  'leaf_litter', 'vine', 'dirt', 'coarse_dirt', 'rooted_dirt',
  'gravel', 'diorite', 'granite', 'andesite', 'tuff', 'netherrack',
  'short_grass', 'tall_grass', 'fern', 'dead_bush', 'poppy', 'dandelion',
  'azure_bluet', 'oxeye_daisy', 'cornflower', 'lily_of_the_valley',
  'sunflower', 'lilac', 'rose_bush', 'peony', 'pink_petals',
  'feather', 'string', 'bone', 'gunpowder', 'leather', 'rabbit_hide',
  'ink_sac', 'glow_ink_sac', 'slime_ball', 'egg', 'brown_egg', 'blue_egg',
  'snowball', 'flint', 'clay_ball', 'phantom_membrane',
  'bamboo', 'kelp', 'sugar_cane', 'cocoa_beans', 'wheat',
  'nautilus_shell', 'armadillo_scute', 'paper', 'book', 'bowl',
  'glass_bottle', 'ominous_bottle', 'suspicious_stew',
  'fermented_spider_eye', 'magma_cream', 'ghast_tear',
]);
const MISC_SUFFIXES = ['_leaves', '_sapling', '_seeds', '_dye'];

const CONSUMABLE_EXACT = new Set([
  ...Object.keys(FOOD_COOKING).filter((k) => k !== 'kelp'),
  ...Object.values(FOOD_COOKING),
  'bread', 'apple', 'golden_apple', 'enchanted_golden_apple', 'golden_carrot',
  'carrot', 'potato', 'baked_potato', 'beetroot', 'beetroot_soup',
  'mushroom_stew', 'rabbit_stew', 'melon_slice', 'sweet_berries', 'glow_berries',
  'pumpkin_pie', 'cookie', 'cake', 'honey_bottle', 'chorus_fruit', 'tropical_fish',
  'potion', 'splash_potion', 'lingering_potion',
  'arrow', 'spectral_arrow', 'tipped_arrow',
  'firework_rocket', 'ender_pearl',
  'torch', 'soul_torch', 'lantern', 'soul_lantern',
  'bone_meal', 'experience_bottle',
]);

const MATERIAL_EXACT = new Set([
  'stick', 'cobblestone', 'cobbled_deepslate', 'stone', 'deepslate', 'smooth_stone',
  'sandstone', 'sand', 'red_sand', 'obsidian', 'crying_obsidian',
  'glass', 'tinted_glass', 'bricks', 'stone_bricks', 'nether_bricks',
  'moss_block', 'moss_carpet', 'hay_block', 'dripstone_block',
  'quartz_block', 'smooth_quartz', 'copper_block', 'iron_block', 'gold_block',
  'diamond_block', 'emerald_block', 'netherite_block', 'coal_block', 'redstone_block', 'lapis_block',
  'coal', 'charcoal', 'iron_ingot', 'gold_ingot', 'copper_ingot',
  'netherite_ingot', 'netherite_scrap', 'ancient_debris', 'diamond', 'emerald',
  'lapis_lazuli', 'redstone', 'quartz', 'amethyst_shard',
  'raw_iron', 'raw_gold', 'raw_copper', 'iron_nugget', 'gold_nugget',
  'blaze_rod', 'blaze_powder',
  'crafting_table', 'furnace', 'blast_furnace', 'smoker',
  'chest', 'trapped_chest', 'barrel', 'anvil', 'chipped_anvil', 'damaged_anvil',
  'grindstone', 'smithing_table', 'enchanting_table', 'brewing_stand',
  'stonecutter', 'loom', 'cartography_table', 'lectern',
  'campfire', 'soul_campfire', 'ladder', 'scaffolding', 'rail', 'powered_rail',
]);
const MATERIAL_SUFFIXES = [
  '_log', '_stem', '_wood', '_hyphae', '_planks',
  '_glass', '_glass_pane', '_stairs', '_slab', '_wall', '_fence', '_fence_gate',
  '_door', '_trapdoor', '_button', '_pressure_plate', '_sign',
  '_wool', '_carpet', '_terracotta', '_concrete', '_bed',
];

const PROTECTED_VALUABLES = new Set([
  'diamond', 'diamond_block', 'emerald', 'emerald_block',
  'netherite_ingot', 'netherite_scrap', 'ancient_debris', 'netherite_block',
  'enchanted_golden_apple', 'golden_apple', 'totem_of_undying',
  'nether_star', 'heavy_core', 'heart_of_the_sea',
]);

const SECONDARY_VALUABLES = new Set([
  'iron_ingot', 'gold_ingot', 'iron_block', 'gold_block',
  'ender_pearl', 'blaze_rod', 'shulker_shell',
]);

const MELEE_BASE_SCORE: Readonly<Record<string, number>> = Object.freeze({
  netherite_sword: 700,
  mace: 650,
  diamond_sword: 600,
  trident: 520,
  iron_sword: 450,
  netherite_axe: 430,
  diamond_axe: 380,
  stone_sword: 300,
  golden_sword: 220,
  wooden_sword: 180,
});

function bareId(name: string): string {
  return name.replace(/^minecraft:/, '');
}

function matchesAny(name: string, exact: ReadonlySet<string>, suffixes: readonly string[]): boolean {
  return exact.has(name) || suffixes.some((suffix) => name.endsWith(suffix));
}

function itemDisplayAndEnchants(
  item: ClassifiableItem,
  registry?: (NameRegistry & EnchantRegistry) | null,
): { displayName: string | null; enchants: readonly ItemEnchant[] } {
  const custom = itemCustomName(item);
  // Live prismarine-item objects always populate `displayName` with the registry English name (e.g. "Rotten Flesh"),
  // so only serialized `ItemStack` objects (no numeric `type`) use `displayName` as custom-name fallback.
  const hasRegistryShape = typeof (item as { type?: unknown }).type === 'number';
  const rawDisplay = !hasRegistryShape && typeof item.displayName === 'string' ? item.displayName.trim() : '';
  const regEntry = rawDisplay ? registry?.itemsByName?.[bareId(item.name)] as { displayName?: unknown } | undefined : undefined;
  const registryDefault = typeof regEntry?.displayName === 'string' ? regEntry.displayName.trim() : undefined;
  const displayName = custom ?? (rawDisplay && rawDisplay !== registryDefault ? rawDisplay : null);
  const enchants = (Array.isArray(item.enchantments) && item.enchantments.length > 0)
    ? item.enchantments
    : readEnchants(item, registry ?? undefined);
  return { displayName, enchants };
}

export function classifyItem(
  item: ClassifiableItem,
  registry?: (NameRegistry & EnchantRegistry) | null,
): ItemClassification {
  const name = bareId(item.name);
  const { displayName, enchants } = itemDisplayAndEnchants(item, registry);
  const hasSpecialMeta = Boolean(displayName) || enchants.length > 0;

  let category: ItemCategory;
  if (matchesAny(name, WEAPON_GEAR_EXACT, WEAPON_GEAR_SUFFIXES)) {
    category = 'weapon_gear';
  } else if (matchesAny(name, TOOL_EXACT, TOOL_SUFFIXES)) {
    category = 'tool';
  } else if (
    SPECIAL_EXACT.has(name)
    || name.endsWith('_shulker_box')
    || name.endsWith('_smithing_template')
    || name.startsWith('music_disc_')
    || hasSpecialMeta
  ) {
    category = 'special';
  } else if (matchesAny(name, MISC_EXACT, MISC_SUFFIXES)) {
    category = 'misc';
  } else if (CONSUMABLE_EXACT.has(name)) {
    category = 'consumable';
  } else if (matchesAny(name, MATERIAL_EXACT, MATERIAL_SUFFIXES)) {
    category = 'material';
  } else {
    category = 'misc';
  }

  const isProtected = category === 'weapon_gear'
    || category === 'special'
    || hasSpecialMeta
    || PROTECTED_VALUABLES.has(name);
  const valuable = isProtected || SECONDARY_VALUABLES.has(name);
  const reason = hasSpecialMeta
    ? '自定义命名或附魔物品'
    : category === 'weapon_gear'
      ? '武器装备类'
      : category === 'special'
        ? '特殊珍贵物品'
        : PROTECTED_VALUABLES.has(name)
          ? '高价值稀有资源'
          : undefined;

  return {
    category,
    label: ITEM_CATEGORY_LABELS[category],
    protected: isProtected,
    valuable,
    ...(reason ? { reason } : {}),
  };
}

export function isMeleeWeaponName(name: string): boolean {
  return Object.hasOwn(MELEE_BASE_SCORE, bareId(name));
}

export function meleeWeaponScore(
  item: ClassifiableItem,
  registry?: (NameRegistry & EnchantRegistry) | null,
): number {
  const name = bareId(item.name);
  const base = MELEE_BASE_SCORE[name] ?? 0;
  if (base === 0) return 0;
  const { displayName, enchants } = itemDisplayAndEnchants(item, registry);
  const enchantBonus = enchants.reduce((sum, entry) => sum + Math.max(0, entry.level) * 40, 0);
  const nameBonus = displayName ? 25 : 0;
  const durability = item.durability ?? readDurability(item);
  const total = base + enchantBonus + nameBonus;
  return durability && durability.left <= 3 ? Math.floor(total * 0.25) : total;
}
