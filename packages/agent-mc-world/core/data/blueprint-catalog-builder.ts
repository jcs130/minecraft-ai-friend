import type { SizeXYZ } from '../blueprint.ts';

export type BlueprintCategory = '住宅大厅' | '城堡防御' | '村落工坊' | '东方奇幻' | '园林地标';

interface BlueprintMetadata {
  id: string;
  name: string;
  category?: BlueprintCategory;
  description: string;
  keywords: readonly string[];
  caveat: string;
  size: SizeXYZ;
}

export interface OriginalBlueprintAsset extends BlueprintMetadata {
  palette: string[];
  counts: number[];
  layers: number[][][];
}

export interface BlueprintGrid {
  set(block: string, x: number, y: number, z: number): void;
  fill(block: string, x1: number, y1: number, z1: number, x2: number, y2: number, z2: number): void;
}

export type CardinalFacing = 'north' | 'south' | 'east' | 'west';

/** Canonical multi-part door (lower + upper) accepted strictly by acceptBlueprint. */
export function setDoor(
  set: BlueprintGrid['set'],
  wood: 'oak' | 'spruce' | 'dark_oak' | 'birch' | 'cherry' | 'jungle',
  x: number,
  y: number,
  z: number,
  facing: CardinalFacing,
  hinge: 'left' | 'right' = 'left',
): void {
  set(`${wood}_door[facing=${facing},half=lower,hinge=${hinge},open=false,powered=false]`, x, y, z);
  set(`${wood}_door[facing=${facing},half=upper,hinge=${hinge},open=false,powered=false]`, x, y + 1, z);
}

/** Canonical multi-part bed (foot at x,y,z; head offset along facing) accepted strictly by acceptBlueprint. */
export function setBed(
  set: BlueprintGrid['set'],
  color: 'red' | 'white' | 'blue' | 'pink' | 'purple' | 'brown' | 'cyan',
  x: number,
  y: number,
  z: number,
  facing: CardinalFacing,
): void {
  const dx = facing === 'east' ? 1 : facing === 'west' ? -1 : 0;
  const dz = facing === 'south' ? 1 : facing === 'north' ? -1 : 0;
  set(`${color}_bed[facing=${facing},occupied=false,part=foot]`, x, y, z);
  set(`${color}_bed[facing=${facing},occupied=false,part=head]`, x + dx, y, z + dz);
}

export const chestState = (facing: CardinalFacing) => `chest[facing=${facing},type=single,waterlogged=false]`;
export const barrelState = (facing: CardinalFacing | 'up' = 'up') => `barrel[facing=${facing},open=false]`;
export const furnaceState = (facing: CardinalFacing) => `furnace[facing=${facing},lit=false]`;
export const smokerState = (facing: CardinalFacing) => `smoker[facing=${facing},lit=false]`;
export const ladderState = (facing: CardinalFacing) => `ladder[facing=${facing},waterlogged=false]`;

/** Author original presets as shapes. Untouched cells preserve the actual terrain. */
export function blueprint(metadata: BlueprintMetadata, draw: (grid: BlueprintGrid) => void): OriginalBlueprintAsset {
  const [width, height, depth] = metadata.size;
  const palette = ['minecraft:structure_void'];
  const layers = Array.from({ length: height }, () =>
    Array.from({ length: depth }, () => Array<number>(width).fill(0)));
  function set(block: string, x: number, y: number, z: number) {
    const row = layers[y]?.[z];
    if (!row || row[x] === undefined) throw new RangeError(`${metadata.id}: out of bounds at ${x},${y},${z}`);
    const state = block.startsWith('minecraft:') ? block : `minecraft:${block}`;
    let index = palette.indexOf(state);
    if (index < 0) {
      index = palette.length;
      palette.push(state);
    }
    row[x] = index;
  }
  draw({
    set,
    fill(block, x1, y1, z1, x2, y2, z2) {
      for (let y = y1; y <= y2; y++) {
        for (let z = z1; z <= z2; z++) {
          for (let x = x1; x <= x2; x++) set(block, x, y, z);
        }
      }
    },
  });
  const counts = palette.slice(1).map(() => 0);
  for (const layer of layers) for (const row of layer) for (const cell of row) {
    if (cell > 0) counts[cell - 1]++;
  }
  return { ...metadata, palette, counts, layers };
}
