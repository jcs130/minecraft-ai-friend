import { CARDINAL_VECTORS, parseBlockState, type Cardinal } from './blueprint.ts';
import { FACE_TRY_ORDER } from './cell-facts.ts';
import type { BlockFace } from './geometry.ts';

export interface PlacementGuidance {
  preferredFaces?: BlockFace[];
  half?: 'top' | 'bottom';
  lookYaw?: number;
  lookPitch?: number;
  cursor?: [number, number, number];
}

const OPPOSITE_CARDINAL: Record<Cardinal, Cardinal> = {
  north: 'south',
  south: 'north',
  west: 'east',
  east: 'west',
};

const AXIS_FACES: Record<'x' | 'y' | 'z', BlockFace[]> = {
  y: ['up', 'down'],
  x: ['east', 'west'],
  z: ['north', 'south'],
};

const TOP_HALF_FACES: BlockFace[] = ['down', 'north', 'south', 'east', 'west'];
const BOTTOM_HALF_FACES: BlockFace[] = ['up', 'north', 'south', 'east', 'west'];

const FRONT_FACING_BLOCKS = new Set([
  'chest', 'trapped_chest', 'ender_chest', 'furnace', 'blast_furnace', 'smoker',
  'loom', 'stonecutter', 'lectern', 'barrel', 'carved_pumpkin', 'jack_o_lantern',
  'dispenser', 'dropper', 'observer', 'piston', 'sticky_piston', 'chiseled_bookshelf',
  'campfire', 'soul_campfire', 'repeater', 'comparator', 'big_dripleaf', 'crafter',
  'calibrated_sculk_sensor',
]);

const ANVIL_BLOCKS = new Set(['anvil', 'chipped_anvil', 'damaged_anvil']);

const CCW_CARDINAL: Record<Cardinal, Cardinal> = {
  north: 'west',
  west: 'south',
  south: 'east',
  east: 'north',
};

function isFrontFacingBlock(name: string): boolean {
  return FRONT_FACING_BLOCKS.has(name) || name.endsWith('_glazed_terracotta');
}

const WALL_MOUNTED_BLOCKS = new Set([
  'wall_torch', 'soul_wall_torch', 'redstone_wall_torch',
  'ladder', 'lever', 'tripwire_hook',
]);

/** 火把类物品只能立于顶面(up)或贴于四个侧面(wall_torch)，绝不能倒贴天花板底面(down)。 */
const TORCH_LIKE_ITEMS = new Set(['torch', 'soul_torch', 'redstone_torch']);
const TORCH_FACES: readonly BlockFace[] = ['up', 'north', 'south', 'west', 'east'];

function isCardinal(value: string | undefined): value is Cardinal {
  return value === 'north' || value === 'south' || value === 'west' || value === 'east';
}

function isWallMountedBlock(name: string): boolean {
  return WALL_MOUNTED_BLOCKS.has(name)
    || name.endsWith('_wall_sign')
    || name.endsWith('_wall_hanging_sign')
    || name.endsWith('_wall_banner')
    || name.endsWith('_button');
}

function isFaceMountedBlock(name: string): boolean {
  return name === 'lever' || name.endsWith('_button');
}

/** Verify only geometry that native placement controls, ignoring neighbor-derived states. */
export function placementGeometryMatches(expected: string, actual: string): boolean {
  const target = readState(expected);
  const observed = readState(actual);
  if (!target || !observed || target.id !== observed.id) return false;
  const name = target.id.replace(/^minecraft:/, '');
  const props = target.properties;
  let keys: string[] = [];
  if (name.endsWith('_stairs') || name.endsWith('_trapdoor')) keys = ['facing', 'half'];
  else if (name.endsWith('_slab') && props.type !== 'double') keys = ['type'];
  else if (props.axis === 'x' || props.axis === 'y' || props.axis === 'z') keys = ['axis'];
  else if (name.endsWith('_door')) keys = ['facing', 'half', 'hinge'];
  else if (name.endsWith('_bed')) keys = ['facing', 'part'];
  else if (name === 'lantern' || name === 'soul_lantern') keys = ['hanging'];
  else if (isFaceMountedBlock(name)) keys = ['facing', 'face'];
  else if (name === 'hopper' || ANVIL_BLOCKS.has(name)) keys = ['facing'];
  else if (isWallMountedBlock(name) || isFrontFacingBlock(name) || name.endsWith('_fence_gate')) keys = ['facing'];
  return keys.every(key => props[key] === undefined || observed.properties[key] === props[key]);
}

function readState(value: string): ReturnType<typeof parseBlockState> | null {
  try {
    return parseBlockState(value.split('[', 1)[0]!.includes(':') ? value : `minecraft:${value}`);
  } catch {
    return null;
  }
}

export function oppositeCardinal(facing: Cardinal): Cardinal {
  return OPPOSITE_CARDINAL[facing];
}

/** Convert Minecraft block cardinal direction to Mineflayer yaw (`atan2(-dx, -dz)`). */
export function cardinalToMineflayerYaw(facing: Cardinal): number {
  switch (facing) {
    case 'north': return 0;
    case 'west': return Math.PI / 2;
    case 'south': return Math.PI;
    case 'east': return -Math.PI / 2;
  }
}

/** Plan face preference, click half, and look yaw from a serialized Java block-state string. */
export function planBlockPlacement(state: string | undefined): PlacementGuidance | null {
  if (!state || typeof state !== 'string') return null;
  const parsed = readState(state);
  if (!parsed) return null;
  const name = parsed.id.replace(/^minecraft:/, '');
  const props = parsed.properties;
  const facing = props.facing;

  if (name.endsWith('_stairs')) {
    const half = props.half === 'top' || props.half === 'bottom' ? props.half : 'bottom';
    return {
      ...(isCardinal(facing) ? { lookYaw: cardinalToMineflayerYaw(facing) } : {}),
      half,
      preferredFaces: half === 'top' ? TOP_HALF_FACES : BOTTOM_HALF_FACES,
    };
  }

  if (name.endsWith('_slab')) {
    if (props.type === 'top') return { half: 'top', preferredFaces: TOP_HALF_FACES };
    if (props.type === 'bottom') return { half: 'bottom', preferredFaces: BOTTOM_HALF_FACES };
    return null;
  }

  if (props.axis === 'x' || props.axis === 'y' || props.axis === 'z') {
    return { preferredFaces: AXIS_FACES[props.axis] };
  }

  if (name.endsWith('_door') || name.endsWith('_bed') || name.endsWith('_fence_gate')) {
    let cursor: PlacementGuidance['cursor'];
    if (name.endsWith('_door') && isCardinal(facing) && (props.hinge === 'left' || props.hinge === 'right')) {
      // Vanilla chooses by click position when neighboring blocks/doors do not force the hinge.
      const [dx, , dz] = CARDINAL_VECTORS[facing];
      const offset = props.hinge === 'right' ? 0.25 : -0.25;
      cursor = [0.5 - dz * offset, 1, 0.5 + dx * offset];
    }
    return {
      ...(isCardinal(facing) ? { lookYaw: cardinalToMineflayerYaw(facing) } : {}),
      ...(name.endsWith('_fence_gate') ? {} : { preferredFaces: ['up'] }),
      ...(cursor ? { cursor } : {}),
    };
  }

  if (name.endsWith('_trapdoor')) {
    const half = props.half === 'top' || props.half === 'bottom' ? props.half : undefined;
    return {
      ...(isCardinal(facing) ? { lookYaw: cardinalToMineflayerYaw(oppositeCardinal(facing)) } : {}),
      ...(half ? { half } : {}),
      preferredFaces: [
        ...(half === 'top' ? ['down'] as const : half === 'bottom' ? ['up'] as const : ['up', 'down'] as const),
        ...(isCardinal(facing) ? [facing] : ['north', 'south', 'east', 'west'] as const),
      ],
    };
  }

  if (name === 'lantern' || name === 'soul_lantern') {
    if (props.hanging === 'true') return { preferredFaces: ['down'] };
    if (props.hanging === 'false') return { preferredFaces: ['up'] };
    return { preferredFaces: ['up', 'down'] };
  }

  if (name === 'hopper') {
    if (facing === 'down') return { preferredFaces: ['up', 'down'] };
    if (isCardinal(facing)) return { preferredFaces: [oppositeCardinal(facing)] };
    return null;
  }

  if (ANVIL_BLOCKS.has(name) && isCardinal(facing)) {
    // Vanilla AnvilBlock rotates 90° CW from player horizontal facing.
    return { lookYaw: cardinalToMineflayerYaw(CCW_CARDINAL[facing]), preferredFaces: ['up'] };
  }

  if ((name.endsWith('_sign') || name.endsWith('_banner')) && !name.includes('_wall_')
    && props.rotation !== undefined && /^\d+$/.test(props.rotation)) {
    // Vanilla standing sign/banner: rotation 0=south, 4=west, 8=north, 12=east (player faces opposite).
    const rot = Number(props.rotation) & 15;
    const lookYaw = Math.PI - (rot * Math.PI) / 8;
    const normYaw = Math.atan2(Math.sin(lookYaw), Math.cos(lookYaw));
    return { lookYaw: normYaw, preferredFaces: ['up'] };
  }

  if (isFaceMountedBlock(name) && isCardinal(facing) && (props.face === 'floor' || props.face === 'ceiling')) {
    return {
      preferredFaces: [props.face === 'floor' ? 'up' : 'down'],
      lookYaw: cardinalToMineflayerYaw(facing),
    };
  }

  if (isWallMountedBlock(name) && isCardinal(facing)) {
    return { preferredFaces: [facing] };
  }

  if (isFrontFacingBlock(name) && isCardinal(facing)) {
    return { lookYaw: cardinalToMineflayerYaw(oppositeCardinal(facing)) };
  }
  if (isFrontFacingBlock(name) && (facing === 'up' || facing === 'down')) {
    return { lookYaw: 0, lookPitch: facing === 'up' ? -Math.PI / 2 : Math.PI / 2 };
  }

  return null;
}

/** A specified placement state restricts which reference faces can produce it. */
export function orderedPlacementFaces(
  guidance: PlacementGuidance | null,
  explicitFace?: BlockFace,
  material?: string,
): BlockFace[] {
  const cleanMat = material?.replace(/^minecraft:/u, '');
  const defaultFaces = cleanMat && TORCH_LIKE_ITEMS.has(cleanMat) ? TORCH_FACES : FACE_TRY_ORDER;
  const faces = guidance?.preferredFaces ?? defaultFaces;
  if (explicitFace) return faces.includes(explicitFace) ? [explicitFace] : [];
  return [...faces];
}
