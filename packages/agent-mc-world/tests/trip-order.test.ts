import { describe, it, expect } from 'vitest';
import { methodHarness } from './method-harness.ts';
import { worldDimensionOf } from '../core/world-scope.ts';
import { parseSteps } from '../core/skills.ts';

const walk=(x:number,z:number)=>({skill:'goto',at:[x,64,z]});
const take=(z:number)=>({skill:'take',item:'bone_meal',count:1,at:[10,64,z]});
const back=[walk(-2,-2),walk(0,0)];
function rig(version:string) {
  const r=methodHarness(version);
  const exec=r.exec as any;
  const tool=r.world.tools().find(t=>t.name==='mc_do')!;
  function trip(raw:unknown[]) {
    const p=parseSteps(raw);
    if ('error' in p) throw Error(p.error);
    const flag={epoch:exec.executionEpoch,aborted:false};
    const now=Date.now();
    exec.task={id:72,flag,steps:p.steps,stepLog:[],stepIndex:0,startedAt:now,stepStartedAt:now,
      enqueuedAt:now,count:null,escape:{active:false},startObservation:{position:{x:.5,y:64,z:.5},
        dimension:worldDimensionOf(r.bot as never)}};
  }
  trip([walk(10,-283)]);
  r.bot.entity.position.set(10.5,64,-30.5);
  const call=(steps:unknown[],queue?:string)=>tool.handler({steps,...(queue?{queue}:{})},{role:'test',log:r.host.log});
  const close=()=>{exec.task=null;exec.queue=[];r.close();};
  return {...r,exec,trip,call,close};
}

for (const version of ['1.21.1','1.21.11']) describe('ordered long trip '+version,()=>{
  it('keeps the outward leg, takes the load at arrival, then permits the return',async()=>{
    const r=rig(version);
    try {
      const active=r.exec.task;
      const result=await r.call(back);
      expect(result).toMatchObject({failed:true,meta:{admission:{rule:'queue.route-order'}}});
      expect(JSON.stringify(result)).toContain('先办事再返回');
      expect(r.exec.task).toBe(active);
      expect(active.flag.aborted).toBe(false);
      expect(r.exec.queue).toHaveLength(0);
      await r.call([take(-283),...back]);
      expect(r.exec.queue.map((t:any)=>t.steps.map((s:any)=>s.skill))).toEqual([['take','goto','goto']]);
    } finally { r.close(); }
  });
  it.each(['append','replace'])('keeps a deliberate round trip via %s',async mode=>{
    const r=rig(version);
    try {await r.call(back,mode);expect(r.exec.queue).toHaveLength(1);} finally{r.close();}
  });
  it.each(['take','stow'])('keeps a local %s out of the tail of a departure',async skill=>{
    const r=rig(version);
    try {
      r.bot.entity.position.set(10.5,64,-.5);
      r.set(10,64,0,'chest');
      const step={...take(0),skill};
      expect(await r.call([step])).toMatchObject({failed:true,meta:{admission:{rule:'queue.route-order'}}});
      await r.call([step],'afterCheckpoint');
      expect(r.exec.queue).toHaveLength(1);
      expect(r.exec.queue[0].checkpointRequest).toBe(true);
    }finally{r.close();}
  });
  it('checks unloaded off-route clicks without vetoing an on-route stop',async()=>{
    const r=rig(version);
    try {
      r.trip([walk(27,-94)]);
      Object.assign(r.bot,{blockAt:()=>null});
      expect(await r.call([take(-283)],'afterCheckpoint')).toMatchObject({failed:true,meta:{admission:{rule:'queue.route-order'}}});
      expect(r.exec.queue).toHaveLength(0);
      await r.call([take(-94)],'afterCheckpoint');
      expect(r.exec.queue).toHaveLength(1);
    }finally{r.close();}
  });
  it('never applies the empty return rule to a now interruption or a queued return with work',async()=>{
    const r=rig(version);
    try {
      expect(r.exec.tripOrderNote(back,'now',true)).toBeNull();
      expect(r.exec.tripOrderNote([take(-283),...back],'replace',true)).toBeNull();
      expect(r.exec.tripOrderNote(back,'replace',false)).toBeNull();
      r.exec.task.flag.aborted=true;
      expect(r.exec.tripOrderNote(back,'replace',true)).toBeNull();
    }finally{r.close();}
  });
  it.each(['short','work','cross-world','onward','vertical'])('allows %s routing',async kind=>{
    const r=rig(version);
    try {
      if(kind==='short')r.trip([walk(12,-40)]);
      if(kind==='work')r.trip([walk(10,-283),take(-283)]);
      if(kind==='cross-world')r.exec.task.startObservation.dimension='minecraft:other';
      await r.call(kind==='onward'?[walk(80,-100)]:kind==='vertical'?[{skill:'goto',at:[0,89,0]}]:back);
      expect(r.exec.queue).toHaveLength(1);
    }finally{r.close();}
  });
});
