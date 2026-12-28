/**
 * Observed world blocks, not inventory families or schematic instructions.
 * An unloaded cell and a structure_void marker never establish free space.
 */
export const AIR_NAMES = new Set(['air', 'cave_air', 'void_air']);

const vanillaId = (id: string) => id.replace(/^minecraft:/, '');

export function isObservedAir(id: string): boolean {
  return AIR_NAMES.has(vanillaId(id));
}

/** A current-state check and a before/after credit must use the same equivalence. */
export function matchesObservedBlock(expected: string, actual: string): boolean {
  return isObservedAir(expected) ? isObservedAir(actual) : vanillaId(actual) === vanillaId(expected);
}
