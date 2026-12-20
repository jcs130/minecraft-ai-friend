/**
 * Multiplayer-safe navigation stewardship: protects player-built architectural blocks from
 * accidental pathfinder digging and caps automated vertical climbing to avoid sky-pillar grief.
 */
import type { Bot } from 'mineflayer';
import type { Movements } from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { CHEST_BLOCKS, FURNACE_BLOCKS } from './chests.ts';
import { cellKeyOf, cellText, NEIGHBORS6 } from './cell-facts.ts';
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
  'torch', 'wall_torch', 'soul_torch', 'soul_wall_torch', 'redstone_torch', 'redstone_wall_torch',
  'lever', 'tripwire_hook', 'flower_pot', 'campfire', 'soul_campfire', 'jukebox', 'note_block',
  'lodestone', 'decorated_pot', 'lightning_rod',
]);

const PROTECTED_PREFIXES = ['stripped_', 'polished_', 'chiseled_', 'smooth_', 'cut_', 'waxed_'];

const PROTECTED_SUFFIXES = [
  '_planks', '_slab', '_stairs', '_wall', '_fence', '_glass', '_glass_pane', '_bricks',
  '_concrete', '_terracotta', '_wool', '_carpet', '_sign', '_banner', '_copper', '_pillar',
  '_tiles', '_shulker_box', '_glazed_terracotta', '_pressure_plate', '_button', '_trapdoor',
  '_wood', '_hyphae',
];

const STANDING_ATTACHED_FIXTURES = new Set([
  'torch', 'soul_torch', 'redstone_torch', 'campfire', 'soul_campfire', 'flower_pot',
]);

const WALL_ATTACHED_FIXTURES = new Set([
  'ladder', 'wall_torch', 'soul_wall_torch', 'redstone_wall_torch', 'tripwire_hook',
]);

const NATURAL_LOG_RE = /^(?:(?:oak|spruce|birch|jungle|acacia|dark_oak|mangrove|cherry|pale_oak)_log|(?:crimson|warped)_stem)$/u;

const NATURAL_SOIL_FOUNDATIONS = new Set([
  'dirt', 'grass_block', 'podzol', 'coarse_dirt', 'rooted_dirt', 'moss_block',
  'mud', 'muddy_mangrove_roots', 'mangrove_roots', 'mycelium', 'snow_block',
  'netherrack', 'crimson_nylium', 'warped_nylium', 'sand', 'red_sand', 'gravel', 'clay',
]);

function cleanBlockName(name: string): string {
  return name.replace(/^minecraft:/u, '').toLowerCase();
}

function readBlockProps(block: { getProperties?: () => Record<string, unknown> } | null | undefined): Record<string, unknown> | undefined {
  if (!block || typeof block.getProperties !== 'function') return undefined;
  return block.getProperties();
}

export function isNaturalLogName(name: string): boolean {
  return NATURAL_LOG_RE.test(cleanBlockName(name));
}

export function isNaturalLeafBlock(
  block: { name?: string; getProperties?: () => Record<string, unknown> } | null | undefined,
): boolean {
  if (!block?.name) return false;
  const clean = cleanBlockName(block.name);
  if (clean === 'nether_wart_block' || clean === 'warped_wart_block') return true;
  if (!clean.endsWith('_leaves')) return false;
  const persistent = readBlockProps(block)?.persistent;
  return persistent !== true && persistent !== 'true';
}

/** True when a neighbor at (dx, dy, dz) relative to the support cell is physically attached to that face. */
export function isAttachedFixtureOnFace(
  name: string,
  dx: number,
  dy: number,
  dz: number,
  props?: Record<string, unknown>,
): boolean {
  const clean = cleanBlockName(name);
  if (!clean) return false;
  if (dy === 1 && dx === 0 && dz === 0) {
    if (isNavigationFixture(clean) || STANDING_ATTACHED_FIXTURES.has(clean)) return true;
    if (clean.endsWith('_carpet') || clean.endsWith('_pressure_plate')) return true;
    if ((clean.endsWith('_sign') && !clean.endsWith('_wall_sign') && !clean.endsWith('_hanging_sign') && !clean.endsWith('_wall_hanging_sign'))
      || (clean.endsWith('_banner') && !clean.endsWith('_wall_banner'))) return true;
    if (clean === 'lantern' || clean === 'soul_lantern') {
      return props?.hanging !== true && props?.hanging !== 'true';
    }
    if (clean.endsWith('_button') || clean === 'lever') {
      return props?.face === undefined || props.face === 'floor';
    }
    return false;
  }
  if (dy === -1 && dx === 0 && dz === 0) {
    if (clean === 'chain' || clean === 'bell' || clean.endsWith('_hanging_sign')) return true;
    if (clean === 'lantern' || clean === 'soul_lantern') {
      return props?.hanging === true || props?.hanging === 'true';
    }
    if (clean.endsWith('_button') || clean === 'lever') {
      return props?.face === 'ceiling';
    }
    return false;
  }
  if (dy === 0 && Math.abs(dx) + Math.abs(dz) === 1) {
    const expected = dx === 1 ? 'east' : dx === -1 ? 'west' : dz === 1 ? 'south' : 'north';
    if (WALL_ATTACHED_FIXTURES.has(clean) || clean.endsWith('_wall_sign')
      || clean.endsWith('_wall_banner') || clean.endsWith('_wall_hanging_sign')
      || clean.endsWith('_trapdoor')) {
      return props?.facing === undefined || props.facing === expected;
    }
    if (clean.endsWith('_button') || clean === 'lever') {
      return (props?.face === undefined || props.face === 'wall')
        && (props?.facing === undefined || props.facing === expected);
    }
  }
  return false;
}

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
  const clean = cleanBlockName(name);
  if (!clean) return false;
  if (isNavigationFixture(clean) || PROTECTED_EXACT.has(clean)) return true;
  if (PROTECTED_PREFIXES.some(prefix => clean.startsWith(prefix))) return true;
  return PROTECTED_SUFFIXES.some(suffix => clean.endsWith(suffix));
}

export interface LogClusterScan {
  cells: Cell[];
  cellKeys: Set<string>;
  hasNaturalLeaves: boolean;
  hasHorizontalAxis: boolean;
  builtContact: { at: Cell; name: string } | null;
  nonSoilFoundation: { at: Cell; name: string } | null;
}

const LOG_CLUSTER_CELL_CAP = 64;

/** Bounded 26-neighbor scan of connected same-species logs to distinguish natural trees from cabins/beams. */
export function scanLogCluster(bot: Bot, start: { name: string; position: Cell }): LogClusterScan {
  const targetClean = cleanBlockName(start.name);
  const origin: Cell = { x: start.position.x, y: start.position.y, z: start.position.z };
  const cells: Cell[] = [];
  const cellKeys = new Set<string>([cellKeyOf(origin)]);
  const queue: Cell[] = [origin];
  let hasNaturalLeaves = false;
  let hasHorizontalAxis = false;
  let builtContact: { at: Cell; name: string } | null = null;
  let nonSoilFoundation: { at: Cell; name: string } | null = null;

  for (let head = 0; head < queue.length && cells.length < LOG_CLUSTER_CELL_CAP; head++) {
    const c = queue[head]!;
    const current = bot.blockAt(new Vec3(c.x, c.y, c.z), false);
    if (!current || cleanBlockName(current.name) !== targetClean) continue;
    cells.push(c);
    const axis = readBlockProps(current)?.axis;
    if (axis === 'x' || axis === 'z') hasHorizontalAxis = true;

    for (const [dx, dy, dz] of NEIGHBORS6) {
      const nPos: Cell = { x: c.x + dx, y: c.y + dy, z: c.z + dz };
      const nb = bot.blockAt(new Vec3(nPos.x, nPos.y, nPos.z), false);
      if (!nb) continue;
      if (!builtContact && isProtectedBuiltBlock(nb.name) && observedBlock(bot, nPos)) {
        builtContact = { at: nPos, name: nb.name };
      }
      if (dy === -1 && cleanBlockName(nb.name) !== targetClean) {
        const belowClean = cleanBlockName(nb.name);
        if (!nonSoilFoundation && nb.boundingBox === 'block'
          && !NATURAL_SOIL_FOUNDATIONS.has(belowClean) && !isNaturalLogName(belowClean)
          && !belowClean.endsWith('_leaves') && observedBlock(bot, nPos)) {
          nonSoilFoundation = { at: nPos, name: nb.name };
        }
      }
    }

    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          if (dx === 0 && dy === 0 && dz === 0) continue;
          const nPos: Cell = { x: c.x + dx, y: c.y + dy, z: c.z + dz };
          const nb = bot.blockAt(new Vec3(nPos.x, nPos.y, nPos.z), false);
          if (!nb) continue;
          if (!hasNaturalLeaves && isNaturalLeafBlock(nb)) hasNaturalLeaves = true;
          if (cleanBlockName(nb.name) !== targetClean) continue;
          if (Math.abs(nPos.x - origin.x) > 8 || Math.abs(nPos.z - origin.z) > 8
            || nPos.y - origin.y < -10 || nPos.y - origin.y > 20) continue;
          const k = cellKeyOf(nPos);
          if (cellKeys.has(k) || queue.length >= LOG_CLUSTER_CELL_CAP * 2) continue;
          cellKeys.add(k);
          queue.push(nPos);
        }
      }
    }
  }

  return { cells, cellKeys, hasNaturalLeaves, hasHorizontalAxis, builtContact, nonSoilFoundation };
}

/**
 * A 2x2 giant trunk exhausts a 64-log breadth-first search before its crown.
 * Check a single continuous upright column, never bridges between touching
 * trees. No borrowing a hedge or using a leaf as permission to dismantle a beam.
 */
function tallTrunk(bot: Bot, start: {name:string;position:Cell}): Set<string> | null {
  const species=cleanBlockName(start.name);
  if (!/^(?:spruce|jungle)_log$/.test(species)) return null;
  const {x,y,z}=start.position;
  let base=y;
  while (base>y-40) {
    const below=bot.blockAt(new Vec3(x,base-1,z),false);
    if(!below) return null;
    if(cleanBlockName(below.name)!==species) {
      if(!NATURAL_SOIL_FOUNDATIONS.has(cleanBlockName(below.name))) return null;
      break;
    }
    base--;
  }
  if(base<=y-40) return null;
  const cells=new Set<string>(), foliage=new Set<string>();
  const leaves=species.replace(/_log$/,'_leaves');
  for(let h=base;h<=base+40;h++) {
    const p=new Vec3(x,h,z);
    const log=bot.blockAt(p,false);
    if(!log) return null;
    if(cleanBlockName(log.name)!==species) {
      if(isProtectedBuiltBlock(log.name)) return null;
      return cells.size>=12 && foliage.size>=3 && cells.has(cellKeyOf(start.position)) ? cells : null;
    }
    if(readBlockProps(log)?.axis!=='y') return null;
    cells.add(cellKeyOf(p));
    for(const [dx,dy,dz] of NEIGHBORS6) {
      if(dy<0) continue;
      const q=p.offset(dx,dy,dz);
      const b=bot.blockAt(q,false);
      if(!b || isProtectedBuiltBlock(b.name)) return null;
      if(cleanBlockName(b.name)===species && ['x','z'].includes(String(readBlockProps(b)?.axis))) return null;
      if(h>=base+10 && cleanBlockName(b.name)===leaves && isNaturalLeafBlock(b)) foliage.add(cellKeyOf(q));
    }
  }
  return null;
}

/** Connected cells belonging to a verified natural tree (leaves present, no visible built blocks attached). */
export function connectedNaturalTreeCells(bot: Bot, block: { name: string; position: Cell }): Set<string> | null {
  if (!isNaturalLogName(block.name)) return null;
  const scan = scanLogCluster(bot, block);
  if (scan.builtContact || scan.nonSoilFoundation || scan.hasHorizontalAxis) return null;
  if (!scan.hasNaturalLeaves) return tallTrunk(bot, block);
  return new Set(scan.cells.map(cellKeyOf));
}

/** Preserve a visible architectural block, fixture-bearing support, or structural log assembly.
 * Ordinary rock remains diggable unless supporting an attached fixture. */
export function structureProtectionEvidence(bot: Bot, block: { name: string; position: Cell }, explicitStorageRemoval = false):
  { at: Cell; name: string; role: 'material' | 'fixture-above' | 'fixture-attached' | 'built-log' } | null {
  const at = block.position;
  if (!explicitStorageRemoval && isProtectedBuiltBlock(block.name) && observedBlock(bot, at)) {
    return { at, name: block.name, role: 'material' };
  }
  const above = new Vec3(at.x, at.y + 1, at.z);
  const fixture = bot.blockAt(above, false);
  if (fixture && isNavigationFixture(fixture.name) && observedBlock(bot, above) && observedBlock(bot, at)) {
    return { at: above, name: fixture.name, role: 'fixture-above' };
  }
  for (const [dx, dy, dz] of NEIGHBORS6) {
    const neighborPos = new Vec3(at.x + dx, at.y + dy, at.z + dz);
    const neighbor = bot.blockAt(neighborPos, false);
    if (!neighbor) continue;
    if (isAttachedFixtureOnFace(neighbor.name, dx, dy, dz, readBlockProps(neighbor))
      && observedBlock(bot, neighborPos) && observedBlock(bot, at)) {
      return { at: neighborPos, name: neighbor.name, role: 'fixture-attached' };
    }
  }
  if (isNaturalLogName(block.name) && observedBlock(bot, at)) {
    const scan = scanLogCluster(bot, block);
    if (scan.builtContact) {
      return { at: scan.builtContact.at, name: scan.builtContact.name, role: 'built-log' };
    }
    if (!scan.hasNaturalLeaves && (scan.hasHorizontalAxis || scan.nonSoilFoundation)) {
      return { at: scan.nonSoilFoundation?.at ?? at, name: scan.nonSoilFoundation?.name ?? block.name, role: 'built-log' };
    }
  }
  return null;
}

export function structureProtectionNote(evidence: NonNullable<ReturnType<typeof structureProtectionEvidence>>): string {
  const observed = `${cellText(evidence.at)} 的${zhName(evidence.name)}`;
  if (evidence.role === 'material' && CHEST_BLOCKS.some(name=>name===evidence.name))
    return `${observed} 触发本地容器保护，来源未核实，没拆。未测试开箱权限，归属未知；获准取物时用 take 指定 at、item 和 count`;
  if (evidence.role === 'material') return `${observed} 属于应保留的建材或设施，来源未核实，没拆`;
  if (evidence.role === 'fixture-above') return `${observed} 是可见设施，保留其下方方块`;
  if (evidence.role === 'fixture-attached') return `${observed} 附着在该方块上，保留其支撑方块`;
  return `原木结构与已建构件相关（见 ${observed}），判定为建筑原木，没拆`;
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
