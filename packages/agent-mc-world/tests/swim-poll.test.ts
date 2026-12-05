import { afterEach, expect, it, vi } from 'vitest';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { activeSurfaceSwim, lastSwimResult, planSwim, skillSwim } from '../core/swim-route.ts';
import { methodHarness } from './method-harness.ts';

const cleanup: Array<()=>void>=[];
afterEach(()=>{for(const close of cleanup.splice(0)) close();vi.useRealTimers()});
function pool(){
  vi.useFakeTimers();
  const h=methodHarness('1.21.1');cleanup.push(h.close);
  for(let x=-2;x<=36;x++)for(let z=-2;z<=2;z++)for(let y=63;y<=65;y++)h.set(x,y,z,'water');
  const bot=h.bot as unknown as Bot;
  bot.entity.position=new Vec3(.5,65,.5);bot.entity.onGround=false;bot.oxygenLevel=20;
  const call=async(name:string,args:Record<string,unknown>)=>await h.world.tools().find(t=>t.name===name)!.handler(args,{role:'test',log:h.host.log,round:1}) as any;
  return {...h,bot,call};
}
it('measures 3D distance to the target cell center and reports the same repair for dry and live failures',async()=>{
  const {bot}=pool(),ctx={taskId:7,aborted:()=>false};
  expect((await planSwim(bot,[32,65,0])).reason).not.toBe('target_out_of_range');
  const at:[number,number,number]=[20,89,15];
  const plan=JSON.parse(await skillSwim(bot,{at,dryRun:true},ctx));
  expect(plan).toMatchObject({reason:'target_out_of_range',rangeFailure:{limit:32,distance:Math.hypot(20,24,15)}});
  expect(plan.rangeFailure.guidance).toContain('中间水格');
  await expect(skillSwim(bot,{at},ctx)).rejects.toThrow(/target_out_of_range.*34.66.*32.*dryRun/);
  expect(lastSwimResult(bot)?.reason).toBe('target_out_of_range');
});
it('reports live and queued duplicates by original ID without suggesting a polling loop',async()=>{
  const {call,exec}=pool();
  const step=(x:number)=>({steps:[{skill:'swim',at:[x,65,0]}]});
  await call('mc_do',step(24));await call('mc_do',{queue:'append',...step(25)});
  const before=exec.status();
  for(const [x,id,phase] of [[24,before.running!.id,'running'],[25,before.waiting[0]!.id,'waiting']] as const){
    const result=await call('mc_do',step(x));
    expect(result.data).toMatchObject({reason:'queue.pending',existingTask:{id,phase},next_safe_read:null});
    expect(result.meta.admission.existingTask).toEqual({id,phase});
    expect(result.text).toContain('#'+id);expect(result.text).toContain('终态由事件流送达');
  }
  expect(exec.status().waiting).toEqual(before.waiting);
});
it('offers horizontal progress only for a live, breathing, safe surface leg',async()=>{
  const {world,bot,call,exec}=pool();
  const read=async()=>(await call('mc_queue',{})).data.current.running?.travel;
  await call('mc_do',{steps:[{skill:'swim',at:[24,65,0]}]});
  expect(await read()).toBeUndefined();
  await vi.advanceTimersByTimeAsync(1150);
  const id=exec.status().running!.id;
  expect(activeSurfaceSwim(bot,id+1,Date.now())).toBeNull();
  expect(activeSurfaceSwim(bot,id,Date.now()+2000)).toBeNull();
  expect(await read()).toMatchObject({destination:[24,65,0]});
  expect(world.requestFacts()?.liveQueue?.running?.travel?.destination).toEqual([24,65,0]);
  bot.health=3;expect(await read()).toBeUndefined();bot.health=20;
  bot.oxygenLevel=3;bot.emit('breath');expect(await read()).toBeUndefined();
  bot.oxygenLevel=20;bot.emit('breath');expect(await read()).toBeDefined();
  bot.entities[999]={id:999,type:'mob',name:'zombie',position:bot.entity.position.clone()} as any;
  expect(await read()).toBeUndefined();delete bot.entities[999];
  expect(await read()).toBeDefined();
  (world as any).lastDamageNoticeAt=Date.now();expect(await read()).toBeUndefined();
});
it('never exposes a dive as interruptible surface travel',async()=>{
  const {bot,call,exec}=pool();
  await call('mc_do',{steps:[{skill:'swim',at:[6,64,0]}]});
  await vi.advanceTimersByTimeAsync(600);
  expect(exec.status().running?.skill).toBe('swim');
  expect(activeSurfaceSwim(bot,exec.status().running!.id,Date.now())).toBeNull();
});
