/** Pure block roles shared by movement, storage and placement policies.
 * A solid full cube need not be an expendable support. No bot or world imports. */
/** 炉子族方块名(原版三种炉子;槽位名照原版 input/fuel/output) */
export const FURNACE_BLOCKS = ['furnace', 'smoker', 'blast_furnace'] as const;

/** 箱子族方块名(能当仓库用的那些);工作台、炉子族、酿造台都不在内 */
export const CHEST_BLOCKS = [
  'chest', 'trapped_chest', 'barrel', 'ender_chest',
  'shulker_box', 'white_shulker_box', 'orange_shulker_box', 'magenta_shulker_box', 'light_blue_shulker_box',
  'yellow_shulker_box', 'lime_shulker_box', 'pink_shulker_box', 'gray_shulker_box', 'light_gray_shulker_box',
  'cyan_shulker_box', 'purple_shulker_box', 'blue_shulker_box', 'brown_shulker_box', 'green_shulker_box',
  'red_shulker_box', 'black_shulker_box',
] as const;

const storageNames = new Set<string>([
  ...CHEST_BLOCKS, ...FURNACE_BLOCKS, 'hopper', 'dispenser', 'dropper', 'brewing_stand',
  'crafter', 'chiseled_bookshelf', 'decorated_pot', 'lectern', 'jukebox',
]);

export function isStorageBlock(name: string): boolean { return storageNames.has(name.replace(/^minecraft:/, '')); }

/** 床与重生锚属于固定资产，只允许显式指明位置后搬拆。 */
export function isSpawnAnchorBlock(name: string): boolean {
  return name === 'respawn_anchor' || /(^|_)bed$/.test(name);
}

export const GROUNDED_FACILITY_BLOCKS = new Set([
  'crafting_table', 'furnace', 'blast_furnace', 'smoker', 'chest', 'trapped_chest', 'ender_chest',
  'barrel', 'anvil', 'chipped_anvil', 'damaged_anvil', 'brewing_stand', 'enchanting_table',
  'smithing_table', 'stonecutter', 'grindstone', 'loom', 'cartography_table', 'lectern',
  'campfire', 'soul_campfire', 'composter', 'cauldron', 'beacon', 'jukebox', 'note_block',
]);

export function isGroundedFacilityBlock(name: string): boolean {
  const short = name.replace(/^minecraft:/u, '');
  return GROUNDED_FACILITY_BLOCKS.has(short) || isStorageBlock(short) || isSpawnAnchorBlock(short)
    || short.endsWith('_bed') || short.endsWith('_shulker_box');
}
