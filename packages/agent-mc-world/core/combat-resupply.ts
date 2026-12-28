import type { Bot } from 'mineflayer';
import { combatLoadout } from './combat-loadout.ts';
import { taggedCraftChoice } from './tagged-crafting.ts';

/** Advisory only. A bow in a slot is not proof of an operable weapon.
 * Ask the same versioned recipe matcher as craft, respecting all reservations.
 * Never start crafting, interrupt an escape or promise that a table is nearby.
 */
export function unarmedSupplyNote(bot:Bot, protectedStock:()=>ReadonlyMap<string,number>):string|undefined {
  if (bot.currentWindow || bot.inventory?.selectedItem) return;
  const kit=combatLoadout(bot);
  if (kit.canEngage!==false || !kit.choices?.some(c=>c.ranged)) return;
  const state=kit.arrows===0?'弓弩未就绪，普通箭 0，缺可用近战。':'弓弩未就绪，缺可用近战。';
  const keep=protectedStock();
  for (const item of ['iron_sword','stone_sword','wooden_sword']) {
    const recipe=taggedCraftChoice(bot,item,1,keep)?.recipe;
    if (!recipe?.inShape) continue;
    const used=new Map<string,number>();
    for(const ingredient of recipe.inShape.flat()) {
      if (!ingredient || ingredient.id<0) continue;
      const id=bot.registry.items[ingredient.id]?.name;
      if (!id) return state;
      used.set(id,(used.get(id)??0)+1);
    }
    const cost=Array.from(used,([k,n])=>k+'×'+n).join('、');
    return state+'脱险后可用未预留的 '+cost+(recipe.requiresTable?' 在工作台':'')+' 合成 '+item+'。';
  }
  return state+'换手不能补弹药，安全后再补给。';
}
