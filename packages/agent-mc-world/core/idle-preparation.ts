import type { Bot } from 'mineflayer';
import { recentMissedCasts } from './fishing.ts';
import type { IdleWorkFacts } from '../src/client/idle-work.ts';
import type { WorldSnapshot } from './terrain.ts';
import { planInventoryOrganization, type OrganizationStack } from './inventory-organization.ts';
import { craftNeeds, type CraftRecipeLike } from './skills-craft.ts';

export type Preparation = NonNullable<IdleWorkFacts['preparation']>;
const armor = [['chest','chestplate'], ['legs','leggings'], ['head','helmet'], ['feet','boots']] as const;

// Only a proposal. Use player slots, never a container, never consume a reservation.
// The client recipe book estimates material costs; it cannot attest station access or server acceptance.
export function idlePreparation(bot: Bot, snap: Pick<WorldSnapshot,'invSynced'|'equipment'|'inventory'|'cursorItem'>,
  reserved: readonly {item:string;required:number}[]): Preparation | undefined {
  const slots = bot.inventory?.slots;
  if (!snap.invSynced || !Array.isArray(snap.equipment) || !Array.isArray(snap.inventory)
    || snap.cursorItem || bot.currentWindow || bot.inventory?.selectedItem || !slots || slots.length < 45) return;
  const free = slots.slice(9,45).filter(s=>!s).length;
  if (!free) {
    // Only run the component-aware planner when ordinary stacking could actually help.
    const seen = new Set<string>();
    if (slots.slice(9,45).some(it => {
      if (!it || it.stackSize <= 1 || it.count >= it.stackSize) return false;
      if (seen.has(it.name)) return true;
      seen.add(it.name);
      return false;
    })) {
      const plan = planInventoryOrganization(slots as unknown as OrganizationStack[],9,45,false);
      if (plan.expectedFree > 0) return {kind:'merge', free, steps:[{skill:'organize',sort:false,includeHotbar:true}],
        note:'满包，按当前物品组件合堆预计腾 '+plan.expectedFree+' 格。可用 organize sort:false includeHotbar:true，再核空位后按需取物。'};
    }
  }
  const empty = armor.filter(([slot])=>!snap.equipment.some(g=>g.slot===slot));
  const held = (id:string)=>snap.inventory.reduce((n,it)=>n+(it.name===id ? it.count : 0),0);
  const available = (id:string)=>held(id)-(reserved.find(r=>r.item===id)?.required ?? 0);
  const spares = empty.map(([,part])=>snap.inventory.find(it=>it.name.endsWith('_'+part)));
  const spare = spares.find(it=>it && available(it.name)>0 && !it.displayName && !it.enchantments?.length
    && (!it.durability || it.durability.left>0) && held(it.name)===1
    && /^(?:leather|chainmail|iron|golden|diamond|netherite|turtle)_(?:helmet|chestplate|leggings|boots)$/.test(it.name));
  if (spare) return {kind:'equip', free, steps:[{skill:'equip',item:spare.name}],
    note:'空护甲槽有随身备件 '+spare.name+'，可核对后 equip，复查穿戴'+(!free?'和腾出的空位再取物':'')+'。'};
  if (!free) return {kind:'storage', free, steps:[],
    note:'满包，未找到可靠合堆或直接穿戴的腾格方案。别反复取物或空转存，查本人可用的存放处，保留目标用料，整堆存一格再核对。'};
  const iron=available('iron_ingot');
  if (iron<=0 || !empty.length || typeof bot.recipesAll!=='function') return;
  const items=bot.registry?.itemsByName, ingot=items?.iron_ingot?.id;
  if (ingot==null) return;
  let cost=0;
  const steps: Extract<Preparation,{kind:'craft'}>['steps'][number][]=[];
  for(const [i,[,part]] of empty.entries()) {
    const item='iron_'+part, id=items[item]?.id;
    if (id==null || spares[i] || held(item)>0) continue;
    let recipes:CraftRecipeLike[];
    try {
      recipes=bot.recipesAll(id,null,true as never) as unknown as CraftRecipeLike[];
    } catch { continue; } // An optional or switching registry must not break requestFacts.
    if (!Array.isArray(recipes)) continue;
    const needs=recipes.filter(r=>r?.result?.id===id && r.result.count===1 && r.requiresTable)
      .map(craftNeeds).find(row=>row.size===1 && row.has(ingot));
    if(!needs) continue;
    const n=needs.get(ingot)!;
    if (cost+n>iron) continue;
    cost+=n;
    steps.push({skill:'craft',item},{skill:'equip',item});
  }
  if (!steps.length) return;
  const parts=steps.filter(x=>x.skill==='craft').map(x=>x.item).join('、');
  // requestFacts uses scanBlocks:false. Never equate missing terrain data
  // with a missing station, or dispatch a chain on the strength of ingots alone.
  const need='空护甲槽可补 '+parts+'。扣除预留后随身铁锭 '+iron+'，本版配方共需 '+cost+'。';
  if (available('crafting_table')>0) return {kind:'craft', free, iron, cost, station:'carried', steps,
    note:need+'随身有工作台，确认地点允许使用。先只做一件，入包后 equip 用 item 指定同件并验收，受阻停下。'};
  // A reserved table, planks or a server-specific recipe cannot authorize a new craft.
  let canCraft=false;
  const table=items.crafting_table?.id;
  if (held('crafting_table')===0 && table!=null) {
    try {
      const recipes=bot.recipesAll(table,null,false as never) as unknown as CraftRecipeLike[];
      canCraft=Array.isArray(recipes) && recipes.some(r=>{
        if (r?.requiresTable!==false || r.result?.id!==table || r.result.count!==1) return false;
        const input=craftNeeds(r);
        if (input.size!==1) return false;
        const [[id,n]]=[...input];
        const name=bot.registry.items[id]?.name;
        return n===4 && !!name?.endsWith('_planks') && available(name)>=n;
      });
    } catch { /* optional recipe unavailable: request confirmation only */ }
  }
  return {kind:'craft',free,iron,cost,station:canCraft?'can-craft':'unconfirmed',
    steps:canCraft?[{skill:'craft',item:'crafting_table'}]:[],
    note:'先解决工作台，未确认可用前不排合成护甲或穿戴。'+
      (canCraft?'手头木板够用；若无可用工作台，先只做一个 crafting_table，核对入包。'
        :'随身无可用工作台。就近找已有工作台，或在安全处备齐 4 块可用木板；已查无台就先补给或换地点。')+need};

}

/** Project one optional pastime from current gear. A covered cast can run for
 * a minute; after a real local miss give the other items a turn instead. */
export function leisureItem(bot: Bot | undefined, snap: Pick<WorldSnapshot,'invSynced'|'inventory'>, now:number) {
  if (!snap.invSynced) return;
  const p=bot?.entity?.position;
  const recent=p && recentMissedCasts(bot,now).some(({landing})=>Math.hypot(
    landing.x+.5-p.x, landing.z+.5-p.z, landing.y-p.y)<=16);
  return (['fishing_rod','filled_map','writable_book'] as const)
    .find(id=>(id!=='fishing_rod' || !recent) && snap.inventory?.some(s=>s.name===id && s.count>0));
}
