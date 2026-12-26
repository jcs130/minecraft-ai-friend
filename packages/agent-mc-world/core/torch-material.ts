import type { Bot } from 'mineflayer';

// Automatic lighting places an item in the occupied feet cell. Only torches
// support both the wall and floor clicks used by this operation.
const TORCH_ITEMS = new Set(['torch', 'soul_torch', 'redstone_torch', 'copper_torch']);

export function isTorchItem(id: string, registry?: Bot['registry']): boolean {
  if (!TORCH_ITEMS.has(id)) return false;
  if (!registry?.blocksByName) return true;
  const b = registry.blocksByName[id];
  return !!b && b.boundingBox === 'empty' && b.emitLight > 0 && (!registry.itemsByName || !!registry.itemsByName[id]);
}

export function torchList(input: readonly string[], registry?: Bot['registry']): string[] {
  return [...new Set(input.map(id => id.trim().replace(/^minecraft:/u, '')).filter(id => isTorchItem(id, registry)))];
}
