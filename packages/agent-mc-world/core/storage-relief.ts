import type { Bot } from 'mineflayer';
import type { SkillContext } from './skill-context.ts';
import { inventoryReadConfirmed } from './inventory-window-sync.ts';
import type { ItemLike } from './item-facts.ts';
import { itemCustomName } from './item-display.ts';

type StockContext = Pick<SkillContext, 'deliveryStock'|'materialFloor'>;

/** Only read physical player slots. A prepared box is an alternative, never
 * proof of placement, permission, capacity, or progress on a crafting goal. */
export function portableStorageAdvice(bot: Bot, ctx: StockContext, excluded?: string): string {
  const slots=bot.inventory?.slots;
  if (!Array.isArray(slots) || slots.length<45 || bot.currentWindow ||
      bot.inventory.selectedItem || !inventoryReadConfirmed(bot)) return '';
  const stock=new Map<string,number>();
  for (const item of slots.slice(9,45)) {
    if (!item || (item.name!=='chest' && item.name!=='barrel') || item.name===excluded ||
        !Number.isSafeInteger(item.count) || item.count<1 ||
        itemCustomName(item) || item.nbt) continue;
    const details:ItemLike=item;
    if (details.components?.length || details.componentMap?.size) continue;
    stock.set(item.name,(stock.get(item.name)??0)+item.count);
  }
  if (!stock.size) return '';
  const deliveries=ctx.deliveryStock?.();
  for (const [id,n] of stock) {
    const reserve=Math.max(0,ctx.materialFloor?.(id)??0,deliveries?.get(id)??0);
    if (n>reserve) return '随身有未预留的 '+id+'×'+(n-reserve)+'。只为收纳无需再造。可在允许施工、不挡路且底部有永久支撑的位置用 build 放置，确认后按实测库存 stow 余料。';
  }
  return '';
}
