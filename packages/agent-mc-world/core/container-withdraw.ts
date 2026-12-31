import { confirmContainerTransfer } from './inventory-click-sync.ts';
import type { Bot } from 'mineflayer';
import { isDeepStrictEqual } from 'node:util';
import { inventoryOrganizationKey, inventoryOrganizationLimit } from './inventory-organization.ts';
import { stationBagRoom, transferInventoryStackConfirmed } from './inventory-transfer.ts';
import { checkAbort, type SkillContext } from './skill-context.ts';

type Container = Awaited<ReturnType<Bot['openContainer']>>;
type Stack = NonNullable<Bot['heldItem']>;

function stackIdentity(item: Stack): unknown {
  const components = item as Stack & { components?: unknown[]; removedComponents?: unknown[] };
  return [item.type, item.metadata, item.nbt ?? null,
    components.components ?? [], components.removedComponents ?? []];
}

/** Mineflayer withdraw rejects every full inventory, including stacks with merge capacity. */
export async function withdrawStack(
  bot: Bot, window: Container, item: Stack, count: number, ctx: SkillContext, exact=false,
): Promise<void> {
  // Restrict component-sensitive moves to the requested slot, including the
  // source side. A type-wide withdraw can pick a different named variant or
  // keep swapping with a stack which looks compatible only by its type id.
  if (exact && (window!==bot.currentWindow || typeof bot.clickWindow!=='function'))
    throw new Error('无法逐槽确认目标要求的同类物品，未取物。');
  if(window===bot.currentWindow&&typeof bot.clickWindow==='function'){
    const key=inventoryOrganizationKey(item);
    const source=window.slots[item.slot];
    if(!source||item.slot<0||item.slot>=window.inventoryStart||
        source.count<count||inventoryOrganizationKey(source)!==key)
      throw new Error('取物前指定源槽已变化，未点击，请重新查看容器。');
    if(window.selectedItem)throw new Error('取物前光标已有物品，未拿起新物品。');
    const limit=inventoryOrganizationLimit(source);
    const mixed=window.slots.some(s=>s&&s.type===source.type&&s.metadata===source.metadata&&
      inventoryOrganizationKey(s)!==key);
    if(exact||mixed||limit!==source.stackSize){
      if(stationBagRoom(window,item.slot)<count)
        throw new Error('Unable to withdraw, Bot inventory is full. No compatible stack capacity.');
      await transferInventoryStackConfirmed(bot,window,item.slot,window.inventoryStart,window.inventoryEnd,count,ctx);
      return;
    }
  }
  // The standalone inventory is only refreshed on close. Within the same
  // window a previous withdrawal can have filled its last free slot. Native
  // transfer picks up the source *before* it checks for a destination.
  if (bot.inventory.emptySlotCount?.() !== 0
    && window.slots.slice(window.inventoryStart, window.inventoryEnd).includes(null)) {
    await confirmContainerTransfer(bot, window, () => window.withdraw(item.type, item.metadata ?? null, count));
    return;
  }
  const identity = stackIdentity(item);
  const compatible: Array<{ slot: number; capacity: number }> = [];
  for (let slot = window.inventoryStart; slot < window.inventoryEnd; slot++) {
    const target = window.slots[slot];
    if (target === null) compatible.push({ slot, capacity: item.stackSize });
    else if (target && target.count < target.stackSize && isDeepStrictEqual(stackIdentity(target), identity)) {
      compatible.push({ slot, capacity: target.stackSize - target.count });
    }
  }
  if (compatible.reduce((sum, target) => sum + target.capacity, 0) < count) {
    throw new Error('Unable to withdraw, Bot inventory is full. No compatible stack capacity.');
  }
  let remaining = count;
  for (const destination of compatible) {
    checkAbort(ctx);
    const amount = Math.min(remaining, destination.capacity);
    await confirmContainerTransfer(bot, window, () => bot.transfer({ window, itemType: item.type, metadata: item.metadata, count: amount,
      sourceStart: item.slot, sourceEnd: item.slot + 1,
      destStart: destination.slot, destEnd: destination.slot + 1 }));
    remaining -= amount;
    if (remaining === 0) return;
  }
}
