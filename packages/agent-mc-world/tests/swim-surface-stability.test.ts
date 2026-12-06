import {it,vi,expect} from 'vitest';
import type {Bot} from 'mineflayer';
import {Vec3} from 'vec3';
import {skillSwim,lastSwimResult} from '../core/swim-route.ts';
import {methodHarness} from './method-harness.ts';
// The old 3-D intermediate sphere steered back toward passed cells while
// bobbing. The two-leg +12/-9 route turned >120 degrees 13 times in 334 ticks.
it.each([[14,65,0],[14,66,0],[12,66,-9]])('keeps a steady heading and waterline en route to %i %i %i',async(x,y,z)=>{
 vi.useFakeTimers();const h=methodHarness('1.21.11'),bot=h.bot as unknown as Bot;
 try{
  for(let i=-3;i<=17;i++)for(let j=-12;j<10;j++)for(let k=61;k<=65;k++)h.set(i,k,j,'water');
  h.bot.entity.position=new Vec3(.2,64.48,.92);h.bot.entity.onGround=false;
  const path:number[][]=[];
  h.bot.on('physicsTick',()=>{path.push([...h.bot.entity.position.toArray(),h.bot.entity.yaw]);});
  let ended=false,error='';
  const run=skillSwim(bot,{at:[x,y,z]},{aborted:()=>false}).catch(e=>{error=e.message;}).finally(()=>{ended=true;});
  for(let i=0;!ended&&i<500;i++)await vi.advanceTimersByTimeAsync(100);
  await run;
  const changes=path.slice(1).map((p,i)=>p.map((v,j)=>v-path[i]![j]!));
  const turns=changes.filter(p=>Math.cos(p[3]!)<-.5).length;
  const vertical=changes.reduce((a,p)=>a+Math.abs(p[1]!),0);
  const backwards=changes.filter(p=>p[0]!*x+p[2]!*z<-.01).length;
  const result=lastSwimResult(bot);
  const measured={ticks:path.length,turns,vertical,backwards};
  expect(result).toMatchObject({complete:true,replans:0,breathing:{end:{headWet:false}}});
  expect(h.bot.entity.position.distanceTo(new Vec3(x+.5,y,z+.5))).toBeLessThanOrEqual(.8);
  expect(measured).toMatchObject({turns:0,backwards:0});
  expect(vertical).toBeLessThan(9);
  expect(path.length).toBeLessThan(260);
  expect(Object.values(h.keys).some(Boolean)).toBe(false);
  expect(error).toBe('');
 }finally{h.close();vi.useRealTimers();}
});
