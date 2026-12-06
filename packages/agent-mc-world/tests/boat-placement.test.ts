import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { methodHarness } from './method-harness.ts';
import { reachableBoatWaterAim } from '../core/boat-placement.ts';
import { useBoat } from '../core/skills-interact.ts';

const fixtures: ReturnType<typeof methodHarness>[]=[];
afterEach(()=>{for(const h of fixtures.splice(0))h.close();vi.useRealTimers();});
function shore(){
  const h=methodHarness('1.21.11'); fixtures.push(h);
  const bot=h.bot as unknown as Bot;
  bot.physicsEnabled=false;
  bot.entity.position.set(.8,65,.2);bot.entity.onGround=true;bot.entity.yaw=Math.PI;
  for(let x=-6;x<=6;x++)for(let z=-6;z<=6;z++){
    h.set(x,62,z,'water');h.set(x,63,z,'air');h.set(x,64,z,'air');
  }
  h.set(0,64,0,'sand');
  const aims:Vec3[]=[];
  bot.lookAt=async p=>{
    aims.push(p.clone());
    const d=p.minus(bot.entity.position.offset(0,1.62,0));
    bot.entity.yaw=Math.atan2(-d.x,-d.z);
    bot.entity.pitch=Math.atan2(d.y,Math.hypot(d.x,d.z));
  };
  bot.waitForTicks=async()=>{};
  bot.inventory.items=(()=>[{name:'jungle_boat',count:1}]) as never;
  return {bot,h,aims};
}
describe('automatic boat launch geometry',()=>{
  it('rejects the shore replay with a single full northern neighbour, but accepts a bottom slab',()=>{
    const {bot,h}=shore(),at={x:0,y:62,z:2};
    expect(reachableBoatWaterAim(bot,at)).toBe(true);
    h.set(0,62,1,'sand');
    expect(reachableBoatWaterAim(bot,at)).toBe(false);
    h.set(0,62,1,'stone_slab');
    expect(reachableBoatWaterAim(bot,at)).toBe(true);
    h.set(1,63,3,'stone');
    expect(reachableBoatWaterAim(bot,at)).toBe(false);
  });
  it('enforces actual block reach instead of a fixed five-block allowance',()=>{
    const {bot}=shore(),at={x:0,y:62,z:2};
    Object.assign(bot.entity,{attributes:{'minecraft:block_interaction_range':{value:4}}});
    expect(reachableBoatWaterAim(bot,at)).toBe(false);
  });
  it('avoids a blocked launch and a recently unconfirmed launch without blindly resending',async()=>{
    const {bot,h,aims}=shore(); h.set(0,62,1,'sand');
    const activate=vi.fn(async()=>{});
    await expect(useBoat(bot,null,'jungle_boat','船',activate)).rejects.toThrow('未确认放置');
    expect(activate).toHaveBeenCalledTimes(1);
    expect(aims[0]!.floored().toArray()).not.toEqual([0,62,2]);
    await expect(useBoat(bot,null,'jungle_boat','船',activate)).rejects.toThrow('未确认放置');
    expect(aims[1]!.floored().equals(aims[0]!.floored())).toBe(false);
    expect(activate).toHaveBeenCalledTimes(2);
  });
  it('does not use a stale aim when the actual transmitted heading changed',async()=>{
    const {bot}=shore();
    bot.waitForTicks=async()=>{bot.entity.pitch=.3;};
    const activate=vi.fn(async()=>{});
    await expect(useBoat(bot,null,'jungle_boat','船',activate)).rejects.toThrow('已不可达');
    expect(activate).not.toHaveBeenCalled();
  });
  it('revalidates a changed diagonal collision before dispatch',async()=>{
    const {bot,h}=shore();
    const look=bot.lookAt;
    bot.lookAt=async p=>{await look(p,true);h.set(Math.floor(p.x)+1,63,Math.floor(p.z)+1,'sand');};
    const activate=vi.fn(async()=>{});
    await expect(useBoat(bot,null,'jungle_boat','船',activate)).rejects.toThrow('已不可达');
    expect(activate).not.toHaveBeenCalled();
  });
});
import * as docking from '../core/boat-docking.ts';
it.each(['confirmed','readback-only','two-consumed','respawn','ambiguous'] as const)(
  'only grants docking provenance to a single same-body native placement (%s)', async mode=>{
    vi.useFakeTimers();
    const {bot,aims}=shore();
    let count=2;
    bot.inventory.items=(()=>[{name:'jungle_boat',count}]) as never;
    const spy=vi.spyOn(docking,'recordPlacedBoat');
    try {
      const result=useBoat(bot,null,'jungle_boat','船',async()=>{
        count-=mode==='two-consumed'?2:1;
        const boat={id:90,name:'jungle_boat',isValid:true,passengers:[],position:aims[0]!.clone()} as unknown as Bot['entity'];
        bot.entities[90]=boat;
        if(mode!=='readback-only') bot.emit('entitySpawn',boat);
        if(mode==='respawn') bot.emit('respawn');
        if(mode==='ambiguous') bot.emit('entitySpawn',{...boat,id:91} as Bot['entity']);
      }).catch((e:Error)=>e.message);
      await vi.advanceTimersByTimeAsync(800);
      const receipt=await result;
      expect(spy).toHaveBeenCalledTimes(mode==='confirmed'?1:0);
      if(mode==='confirmed') expect(spy).toHaveBeenCalledWith(bot,bot.entities[90]);
      if(mode==='respawn') expect(receipt).toContain('角色或世界已改变');
    } finally { spy.mockRestore(); }
  },
);

it('refuses an explicitly requested water cell intersecting a single shore neighbour',async()=>{
  const {h,bot}=shore(); h.set(0,62,1,'sand');
  const send=vi.fn(async()=>{});
  await expect(useBoat(bot,{x:0,y:62,z:2},'jungle_boat','船',send)).rejects.toThrow('完整船体净空');
  expect(send).not.toHaveBeenCalled();
});
