import { expect, it, vi } from 'vitest';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { Reflexes } from '../core/executor.ts';
import { eyeObstruction } from '../core/eye-obstruction.ts';
import type { DamageEvidence } from '../core/damage-evidence.ts';
import { methodHarness } from './method-harness.ts';

function camp(version='1.21.1') {
  const h=methodHarness(version);
  h.bot.entity.position = new Vec3(-679.973,63,432.937);
  h.set(-680,64,432,'oak_leaves');
  const dig=vi.fn(async()=>{});
  const bot=Object.assign(h.bot,{dig}) as unknown as Bot;
  const reflex=new Reflexes({getBot:()=>bot,antiLava:()=>false,report:vi.fn(),pauseEnvironment:()=>null} as never);
  const internal=reflex as unknown as {
    onEnvironmentHurt(bot:Bot,now:number,e:DamageEvidence):void;
    antiSuffocate(bot:Bot,hurting?:boolean,inWall?:boolean):Promise<void>;
  };
  const hit=(sourceType:string,origin:'packet'|'event'='packet')=>internal.onEnvironmentHurt(bot,Date.now(),{
    origin,sourceType,sequence:1,causeId:null,directId:null,actor:null,projectile:false,sourcePosition:null,
  });
  return {h,bot,reflex,internal,hit,dig};
}


it.each(['1.21.1','1.21.11'])('clears the obstructing gravity block before any neighbour on %s',async version=>{
  const {h,bot,internal,dig,reflex}=camp(version);
  bot.entity.position=new Vec3(10.5,54,10.5);
  h.set(10,55,10,'gravel');
  h.set(11,55,10,'stone');
  h.set(11,54,10,'stone');
  h.set(9,55,10,'air');
  h.set(9,54,10,'stone');
  await internal.antiSuffocate(bot,true,true);
  expect(dig.mock.calls).toMatchObject([[{name:'gravel',position:new Vec3(10,55,10)},true]]);
  expect(reflex.environmentOwnerKind).toBe('suffocation');
  h.set(10,55,10,'air');
  await internal.antiSuffocate(bot);
  expect(reflex.envActive).toBe(false);
  expect(dig).toHaveBeenCalledTimes(1);
});
it('opens the actual eye column twice when gravel refills it, without side mining',async()=>{
  const {h,bot,internal,dig,reflex}=camp();
  bot.entity.position=new Vec3(10.5,54,10.5);
  for(const y of [54,55,56])h.set(10,y,10,'gravel');
  for(const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1]] as const) {
    h.set(10+dx,54,10+dz,'stone');h.set(10+dx,55,10+dz,'stone');
  }
  const {interactionBlockVisible}=await import('../core/perception-sight.ts');
  expect(interactionBlockVisible(bot,new Vec3(10,55,10))).toBe(true);
  expect(interactionBlockVisible(bot,new Vec3(11,55,10))).toBe(false);
  await internal.antiSuffocate(bot,true,true);
  // The next falling block occupies the same cell before the next tick.
  h.set(10,56,10,'air');
  await internal.antiSuffocate(bot);
  h.set(10,55,10,'air');
  await internal.antiSuffocate(bot);
  expect(dig.mock.calls).toMatchObject([0,1].map(()=>[{name:'gravel',position:new Vec3(10,55,10)},true]));
  expect(reflex.envActive).toBe(false);
});
it('never starts overlapping rescue digs or blindly digs through a protected cell',async()=>{
  const {h,bot,internal,dig}=camp();
  h.set(-680,64,432,'sand');
  dig.mockRejectedValueOnce(new Error('protected'));
  await Promise.all([internal.antiSuffocate(bot,true,true),internal.antiSuffocate(bot)]);
  await internal.antiSuffocate(bot);
  expect(dig).toHaveBeenCalledTimes(1);
  expect(dig.mock.calls[0]).toMatchObject([{name:'sand'},true]);
});

it.each(['1.21.1','1.21.11'])('reacts to confirmed in_wall in leaves, releases on clearance on %s',async version=>{
  const {h,bot,reflex,internal,hit,dig}=camp(version);
  hit('minecraft:fall'); hit('minecraft:in_wall','event');
  expect(dig).not.toHaveBeenCalled();
  expect(reflex.envActive).toBe(false);
  hit('minecraft:in_wall');await Promise.resolve();
  expect(dig).toHaveBeenCalledTimes(1);
  expect(dig.mock.calls[0]).toMatchObject([{name:'oak_leaves'},true]);
  expect(reflex.environmentOwnerKind).toBe('suffocation');
  h.set(-680,64,432,'air');h.set(-680,64,433,'glass');
  await internal.antiSuffocate(bot);
  expect(dig).toHaveBeenCalledTimes(1);
  expect(reflex.envActive).toBe(false);
});
it('prefers the opaque block actually overlapping the eye box and leaves partial shapes alone',()=>{
  const {h,bot}=camp();
  h.set(-680,64,433,'oak_log');
  expect(eyeObstruction(bot)?.name).toBe('oak_log');
  h.set(-680,64,433,'air');h.set(-680,64,432,'oak_slab');
  expect(eyeObstruction(bot)).toBeNull();
  h.set(-679,64,432,'oak_log');
  expect(eyeObstruction(bot)).toBeNull();
});
