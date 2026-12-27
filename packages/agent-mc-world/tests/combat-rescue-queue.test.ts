import { expect, it, vi } from 'vitest';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { CombatSession } from '../core/combat.ts';
import { Executor, type TaskReport, type SkillCall } from '../core/executor.ts';
import { methodHarness } from './method-harness.ts';

function combatMeal(denied=false) {
  const h=methodHarness('1.21.11');
  const bot=h.bot as unknown as Bot;
  const bag=['iron_sword','golden_apple','bread'].map((name,i)=>({
    name,type:bot.registry.itemsByName[name]!.id,count:i===1?2:1,slot:36+i,
  }));
  let release!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  const consume=vi.fn(async()=>{
    await gate;
    if (denied) throw new Error('服务器拒绝使用');
    bag[1]!.count--;
    bot._client.emit('entity_status',{entityId:bot.entity.id,entityStatus:9});
  });
  Object.assign(bot,{heldItem:bag[0],physicsEnabled:false,health:18,food:20,consume,
    equip:async (item:unknown)=>{Object.assign(bot,{heldItem:item});},
    deactivateItem:()=>{},lookAt:async()=>{},attack:()=>{},
    entities:{7:{id:7,name:'warden',isValid:true,height:2.9,width:.9,
      velocity:new Vec3(0,0,0),position:new Vec3(2.3,64,.5)}}});
  Object.assign(bot.world,{raycast:()=>null});
  Object.assign(bot.inventory,{items:()=>bag});
  let id=0, exec:Executor;
  const reports:TaskReport[]=[];
  const session=new CombatSession({
    getBot:()=>bot, log:h.host.log, emit:()=>{},
    tuning:()=>({enabled:true, engageRadius:3,chaseMax:6,maxSec:30,space:2.6,busyRatio:60,
      cooldownSec:60,fleeHealth:10,fight:'auto',arena:true}),
    envBusy:()=>false,taskEscaping:()=>exec.escaping,taskEating:()=>exec.eating,
    rescueMealQueued:()=>exec.rescueMealQueued,
    suspendTasks:r=>exec.suspend(r),resumeTasks:()=>exec.resume(),
  });
  exec=new Executor({getBot:()=>bot,log:h.host.log,nextId:()=>++id,report:r=>reports.push(r),
    busyWith:()=>session.active?'combat':null,
    bodyState:()=>({combatActive:session.active,environmentOwnerKind:null}),
    stopCombat:s=>session.standDown(s)});
  session.onHurtBy(7,'warden');
  expect(session.active).toBe(true);
  const token=exec.stopCurrent('deep fall');
  const submit=(mode:'replace'|'append'='replace',item='golden_apple',tail:SkillCall[]=[]) =>
    exec.submit([{skill:'eat',item},...tail],mode);
  const pulse=()=>exec.wakeRescueMeal(bot,step=>session.yieldToRescueMeal(bot,step));
  return {bot,exec,session,bag,consume,token,submit,pulse,reports,release,h,
    close(){release();exec.shutdown();session.stop();h.close();}};
}

it.each([false,true])('uses the exact queued request after landing during melee, denied=%s',async denied=>{
  const r=combatMeal(denied);
  try {
    r.submit();
    r.exec.submit([{skill:'chat',text:'后续'}],'append');
    expect(r.pulse()).toBe(false);
    Object.assign(r.bot,{health:6});
    r.bot.entity.onGround=false;
    expect(r.pulse()).toBe(false);
    r.bot.entity.onGround=true;
    // The initial retreat is still making progress. Further hits during it
    // warrant an explicit request. Nearby combat must respect the handoff.
    expect(r.pulse()).toBe(false);
    r.session.onHurtBy(7,'warden');
    r.session.onHurtBy(7,'warden');
    expect(r.pulse()).toBe(true);
    await vi.waitFor(()=>expect(r.consume).toHaveBeenCalledTimes(1));
    r.session.onHurtBy(7,'warden');
    expect(r.exec.eating).toBe(true);
    expect(r.session.active).toBe(false);
    expect(r.pulse()).toBe(false);
    r.release();
    await vi.waitFor(()=>expect(r.reports).toHaveLength(1));
    expect(r.reports[0]).toMatchObject({taskId:1,kind:denied?'blocked':'done'});
    expect(r.bag[1]!.count).toBe(denied?2:1);
    expect(r.h.said).toEqual([]);
    expect(r.exec.resumeQueue(r.token)).toBe(true);
    await vi.waitFor(()=>expect(r.h.said).toEqual(['后续']));
    expect(r.consume).toHaveBeenCalledTimes(1);
  } finally {r.close();}
});

it('keeps combat from consuming a second apple in parallel with the queued one', async()=>{
  const r=combatMeal();
  try {
    Object.assign(r.bot,{health:6});
    const check = ()=> (r.session as any).combatFood(r.bot);
    expect(check()?.name).toBe('golden_apple');
    r.submit();
    expect(r.exec.rescueMealQueued).toBe(true);
    // A safe interval opens in combat. The selector still ranks apples
    // first, but only the already queued command may use one.
    expect(check()?.name).toBe('golden_apple');
    expect((r.session as any).tryCombatFood(r.bot, [], Date.now()+5000)).toBe(false);
    expect(r.consume).not.toHaveBeenCalled();
    Object.assign(r.session,{state:'fighting'});
    expect(r.pulse()).toBe(true);
    await vi.waitFor(()=>expect(r.consume).toHaveBeenCalledTimes(1));
    r.release();
    await vi.waitFor(()=>expect(r.reports).toHaveLength(1));
    expect(r.reports[0]).toMatchObject({taskId:1,kind:'done'});
    expect(r.exec.rescueMealQueued).toBe(false);
    expect(r.exec.resumeQueue(r.token)).toBe(true);
    expect(r.bag[1]!.count).toBe(1);
  } finally {r.close();}
});

it.each(['cursor','external','environment','stopped','append','chain','burning','bread','creeper','eat-in-flight','equip-in-flight','dead','absent'])(
  'keeps unrelated leases and in-flight actions intact (%s)',why=>{
    const r=combatMeal();
    try {
      r.submit(why==='append'?'append':'replace',why==='bread'?'bread':'golden_apple',
        why==='chain'?[{skill:'chat',text:'后续'}]:[]);
      Object.assign(r.bot,{health:why==='dead'?0:6});
      Object.assign(r.session,{retreatHits:3});
      if(why==='cursor')Object.assign(r.bot.inventory,{selectedItem:r.bag[0]});
      if(why==='environment')r.exec.pauseForEnvironment('lava');
      if(why==='external')r.exec.pauseForExternal('maintenance');
      if(why==='stopped')r.exec.clear();
      if(why==='burning')r.h.set(0,64,0,'fire');
      if(why==='creeper')Object.assign(r.session,{state:'retreating',retreatWhy:'creeper-fuse'});
      if(why==='eat-in-flight')Object.assign(r.session,{eating:true});
      if(why==='equip-in-flight')Object.assign(r.session,{offhandEquipping:true});
      if(why==='absent')r.bag[1]!.count=0;
      expect(r.pulse()).toBe(false);
      expect(r.session.active).toBe(true);
      expect(r.consume).not.toHaveBeenCalled();
    } finally {r.close();}
  });
