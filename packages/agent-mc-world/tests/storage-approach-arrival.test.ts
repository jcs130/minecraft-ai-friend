import type { Bot } from 'mineflayer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Vec3 } from 'vec3';
import { runSkill } from '../core/executor.ts';
import { goals, gotoGoal } from '../core/travel.ts';
import { methodHarness } from './method-harness.ts';
import type { SkillContext } from '../core/skill-context.ts';

const rigs: ReturnType<typeof methodHarness>[] = [];
afterEach(() => {
  for (const h of rigs.splice(0)) h.close();
  vi.useRealTimers();
});

function trip(options: {reject?:boolean; near?:boolean; escape?:boolean; staged?:boolean; block?:string; throughSkill?:boolean; version?:string} = {}) {
  vi.useFakeTimers();
  const h=methodHarness(options.version ?? '1.21.1');
  rigs.push(h);
  const bot=h.bot as unknown as Bot;
  h.bot.physicsEnabled=false;
  h.set(4,64,0,options.block ?? 'chest');
  const at=new Vec3(4,64,0);
  const goal=options.near ? new goals.GoalNear(4,64,0,1) : new goals.GoalBlock(4,64,0);
  let finish!:()=>void;
  const release=vi.fn((next:unknown)=>{
    h.bot.pathfinder.goal=next as never;
    if(next===null)finish();
  });
  let moving=true;
  const go=vi.fn(async(next:unknown)=>{
    h.bot.pathfinder.goal=next as never;
    await new Promise<void>((ok,fail)=>{finish=()=>options.reject?fail(new Error('goal cleared')):ok();});
  });
  Object.assign(h.bot.pathfinder,{isMoving:()=>moving,isMining:()=>false,isBuilding:()=>false,goto:go,setGoal:release});
  const state={active:options.escape ?? false};
  const ctx={taskId:5,aborted:()=>false,escape:state} as unknown as SkillContext;
  const result=(options.throughSkill
    ? runSkill(bot,{skill:'goto',at:[4,64,0],exact:true},ctx)
    : gotoGoal(bot,goal,ctx,undefined,options.staged ?? true))
    .then(()=>null,error=>error);
  const update=(status:string)=>h.bot.emit('path_update',{status,path:[at]});
  const park=async(x=3.5)=>{
    await vi.advanceTimersByTimeAsync(400);
    update('partial');
    h.bot.entity.position.set(x,64,0.5);
    await vi.advanceTimersByTimeAsync(220);
    moving=false;
  };
  return {h,bot,goal,release,go,park,update,result,finish:()=>finish(),drive:()=>{moving=true;}};
}

describe('precise travel ending beside a visible storage block',()=>{
  it.each(['1.21.1','1.21.11'])('preserves the non-arrival at the skill boundary on %s',async version=>{
    const t=trip({throughSkill:true,version,block:'barrel'});
    await t.park();
    await vi.advanceTimersByTimeAsync(2150);
    expect(t.go).toHaveBeenCalledTimes(1);
    expect(t.release).toHaveBeenCalledWith(null);
    expect(await t.result).toMatchObject({code:'storage-approach-only',message:expect.stringContaining('barrel')});
  });

  it.each([false,true])('stops a silent partial path before unwedge without claiming a visit (reject=%s)',async reject=>{
    const t=trip({reject});
    await t.park();
    await vi.advanceTimersByTimeAsync(2100);
    expect(t.release).toHaveBeenCalledWith(null);
    const err=await t.result;
    expect(err).toMatchObject({code:'storage-approach-only'});
    expect(err.message).toContain('chest');
    expect(err.message).toContain('未开箱');
    expect(err.message).toContain('take');
    expect(t.go).toHaveBeenCalledTimes(1);
    expect(t.h.bot.currentWindow).toBeNull();
    expect(t.bot.entity.position.equals(new Vec3(3.5,64,0.5))).toBe(true);
  });

  it.each(['wall','unloaded','escape','water','other-owner','running','valid-route','internal','ordinary','airborne','controls'])(
    'leaves %s to its normal travel contract',async kind=>{
      const t=trip({escape:kind==='escape',staged:kind!=='internal',block:kind==='ordinary'?'stone':'chest'});
      await t.park(kind==='wall'?2.5:3.5);
      if(kind==='wall'){t.h.set(3,64,0,'stone');t.h.set(3,65,0,'stone');}
      if(kind==='unloaded'){const original=t.bot.blockAt.bind(t.bot);vi.spyOn(t.bot,'blockAt').mockImplementation((v,...rest)=>v.x===4?null:original(v,...rest));}
      if(kind==='water'){t.h.set(3,64,0,'water');Object.assign(t.bot.entity,{isInWater:true});}
      if(kind==='other-owner') t.h.bot.pathfinder.goal=new goals.GoalBlock(4,64,0) as never;
      if(kind==='running') t.drive();
      if(kind==='valid-route') t.update('success');
      if(kind==='airborne') t.h.bot.entity.onGround=false;
      if(kind==='controls') t.h.bot.setControlState('forward',true);
      await vi.advanceTimersByTimeAsync(2050);
      expect(t.release).not.toHaveBeenCalled();
      t.h.bot.entity.position.set(4.5,64.875,0.5);
      t.finish();
      await t.result;
    });

  it('does not join quiet intervals across a path reset or a resumed step',async()=>{
    const t=trip();
    const listeners=t.h.bot.listenerCount('path_reset');
    await t.park();
    await vi.advanceTimersByTimeAsync(1050);
    t.h.bot.emit('path_reset','goal_updated');
    await vi.advanceTimersByTimeAsync(1050);
    t.h.bot.setControlState('forward',true);
    await vi.advanceTimersByTimeAsync(300);
    t.h.bot.setControlState('forward',false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.release).not.toHaveBeenCalled();
    t.h.bot.entity.position.set(4.5,64.875,0.5);
    t.finish();
    expect(await t.result).toBeNull();
    expect(t.h.bot.listenerCount('path_reset')).toEqual(listeners);
  });

  it('a normal neighbour goal still arrives and brief pauses on a precise path are not evidence',async()=>{
    for(const near of [true,false]){
      const t=trip({near});await t.park();
      await vi.advanceTimersByTimeAsync(near?1950:800);
      if(!near)t.h.bot.entity.position.set(4.5,64.875,0.5);
      t.finish();
      expect(await t.result).toBeNull();
      expect(t.release).not.toHaveBeenCalled();
    }
  });
});
