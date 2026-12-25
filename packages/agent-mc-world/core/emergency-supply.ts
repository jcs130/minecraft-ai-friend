import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import type { ChestRecord } from './chests.ts';
import type { SkillCall } from './skills.ts';
import { isRoutineFoodStack, isStoredMealCandidate, type FoodValue } from './nutrition.ts';
import { interactionBlockVisible } from './perception-sight.ts';

type Store = ChestRecord & { name: 'chest'|'barrel'; observedAt: number; placedAt: number };
type Ration = { store:Store; item:string; distance:number };

/** Emergency only. Access to a server, a remembered location or a shared camp
 * is never a grant to take food. Only a recently read, self-placed single store. */
export function emergencyRations(records: readonly ChestRecord[], realm:string, dimension:string,
  now:number, origin:{x:number;y:number;z:number}, foods:Record<string,FoodValue|undefined>,
  reserved:ReadonlySet<string>): Ration[] {
  const out:Ration[] = [];
  for (const c of records) {
    if (!realm || c.realm!==realm || c.dimension!==dimension || !c.placedAt || !c.observedAt
      || c.placedAt>c.observedAt || c.observedAt>now || now-c.observedAt>10*60_000
      || (c.owner!==undefined && c.owner!=='self') || c.provenance==='legacy' || c.provenance==='camp_sync'
      || c.partner || c.slots!==27 || (c.name!=='chest' && c.name!=='barrel')) continue;
    const distance = Math.hypot(c.x+.5-origin.x,c.y+.5-origin.y,c.z+.5-origin.z);
    if (!(distance<=3.5)) continue;
    for (const item of c.items) {
      // The withdrawal selects by base id. Never fetch a named or excluded
      // variant, even if another stack of that id is an ordinary food.
      if (reserved.has(item.name) || !isRoutineFoodStack(item,foods) ||
          c.items.some(s => s.name === item.name && !isStoredMealCandidate(s))) continue;
      out.push({store:c as Store,item:item.name,distance});
    }
  }
  return out.sort((a,b)=>a.distance-b.distance || (foods[b.item]?.foodPoints??0)-(foods[a.item]?.foodPoints??0));
}

export function inReach(bot:Bot,c:Store): boolean {
  const p=new Vec3(c.x,c.y,c.z);
  const block=bot.blockAt(p);
  return block?.name===c.name && (c.name!=='chest'||block.getProperties?.().type==='single')
    && bot.entity.position.distanceTo(p.offset(.5,.5,.5))<=3.5 && interactionBlockVisible(bot,p);
}

// The executor retains call identity. This guard cannot be supplied via the wire.
const withdrawals = new WeakMap<SkillCall,()=>boolean>();
export function emergencyTake(ration:Ration, stillSafe:()=>boolean): SkillCall {
  const {x,y,z}=ration.store;
  const call:SkillCall={skill:'take',item:ration.item,count:1,at:[x,y,z]};
  withdrawals.set(call,stillSafe);
  return call;
}
export function emergencyTakeGuard(call:SkillCall) { return withdrawals.get(call); }
