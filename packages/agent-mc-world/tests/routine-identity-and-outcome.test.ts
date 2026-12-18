import { describe, expect, it } from 'vitest';
import type { Bot } from 'mineflayer';
import { installWorldIdentity } from '../core/world-scope.ts';
import { workTermination } from '../core/work-routines.ts';
import { methodHarness, methodEnded } from './method-harness.ts';

function fixture() {
  const h=methodHarness('1.21.11');
  const bot=h.bot as unknown as Bot;
  const undo=installWorldIdentity(bot);
  bot._client.emit('login',{worldState:{name:'minecraft:ridge',dimension:0,gamemode:0}});
  h.set(0,63,0,'stone');
  const call=h.world.tools().find(t=>t.name==='mc_script')!;
  return {
    close:()=>{ undo(); h.close(); },
    async routine(id:string,params:Record<string,unknown>,waitMs=0) {
      const r=await call.handler({routine:{op:'run',id,params},waitMs},{role:'main',log:h.host.log});
      if (!waitMs) expect(r.execution,r.text).toMatchObject({kind:'method',phase:'accepted',terminal:false});
      const run=await methodEnded(h,1);
      const e=h.host.events.find(e=>e.execution?.id===r.execution!.id&&e.execution?.terminal);
      return {run,meta:e?.meta,execution:e?.execution,admission:r.execution};
    },
  };
}
describe('built-in routine observations and terminals',()=>{
  it('preserves the same trusted blocker in a waited admission and the async method event',async()=>{
    const h=fixture();
    try {
      const out=await h.routine('camp_torch_patrol',{dimension:'minecraft:ridge',minHealth:80},3000);
      const terminal={kind:'method',id:out.execution?.id,phase:'blocked',terminal:true,
        evidence:{sourceHash:out.run.sourceHash,routine:{id:'camp_torch_patrol'},code:'low_health',work:{reason:'low_health'}}};
      expect(out.execution).toMatchObject(terminal);
      expect(out.admission).toMatchObject(terminal);
    } finally { h.close(); }
  });
  it.each([
    ['camp_torch_patrol',{}],
    ['restock',{chest:[1,64,0],items:[{item:'bread',count:1}]}],
    ['navigate_route',{waypoints:[[2,64,0]]}],
  ] as const)('recognizes the actual level before other checks in %s',async(id,extra)=>{
    const h=fixture();
    try {
      const out=await h.routine(id,{...extra,dimension:'minecraft:ridge',minHealth:80});
      expect(out.run.status).toBe('completed');
      expect(out.run.result).toMatchObject({outcome:'blocked',goalCompleted:false,reason:'low_health'});
      expect(out.execution).toMatchObject({kind:'method',terminal:true,phase:'blocked',goalCompleted:false,
        evidence:{code:'low_health',work:{outcome:'blocked'}}});
      expect(out.meta).toMatchObject({status:'completed'});
      expect(out.run.trace.some(t=>t.method==='do')).toBe(false);
    } finally {h.close()}
  });
  it('checks supplies in the actual world before going on a torch patrol',async()=>{
    const h=fixture();
    try{
      const out=await h.routine('camp_torch_patrol',{dimension:'minecraft:ridge'});
      expect(out.run.result).toMatchObject({outcome:'blocked',reason:'missing_torch'});
      expect(out.execution).toMatchObject({phase:'blocked',goalCompleted:false,evidence:{code:'missing_torch'}});
      expect(out.run.trace.some(t=>t.method==='do')).toBe(false);
    }finally{h.close()}
  });
  it('checks trusted identity, outcome, reason and terminal mode separately',()=>{
    const routine={id:'restock',version:1};
    const result={schema:'agent-mc.work/v1',routine:routine.id,version:1,outcome:'partial',goalCompleted:false,reason:'missing_stock'};
    const event={routine,status:'completed' as const,result};
    expect(workTermination(event)).toEqual({phase:'partial',code:'missing_stock'});
    expect(workTermination({...event,routine:undefined})).toEqual({phase:'completed'});
    expect(workTermination({...event,status:'cancelled'})).toEqual({phase:'cancelled'});
    expect(workTermination({...event,status:'validated'})).toEqual({phase:'validated'});
    expect(workTermination({...event,result:{...result,reason:'unbounded private details'}})).toEqual({phase:'partial',code:'work_partial'});
    expect(workTermination({...event,result:{...result,outcome:'completed',goalCompleted:true}})).toEqual({phase:'completed',code:'work_completed'});
    for(const patch of [{outcome:'completed'},{schema:''},{routine:'a'},{version:2}]) {
      expect(workTermination({...event,result:{...result,...patch}})).toEqual({phase:'blocked',code:'work_unverified'});
    }
  });
  it('does not report the dimension type as the current destination world',async()=>{
    const h=fixture();
    try{
      const out=await h.routine('navigate_route',{waypoints:[[0,64,0]],dimension:'overworld'});
      expect(out.run.result).toMatchObject({outcome:'blocked',reason:'dimension_mismatch',dimension:'minecraft:ridge'});
      expect(out.execution).toMatchObject({phase:'blocked',evidence:{code:'dimension_mismatch'}});
      expect(out.run.trace.some(t=>t.method==='do')).toBe(false);
    }finally{h.close()}
  });
  it('keeps no-op work out of progress credit in the right world',async()=>{
    const h=fixture();
    try{
      const out=await h.routine('navigate_route',{waypoints:[[0,64,0]],dimension:'ridge'});
      expect(out.run.result).toMatchObject({outcome:'noop'});
      expect(out.execution).toMatchObject({phase:'completed',goalCompleted:false,evidence:{code:'work_noop'}});
    }finally{h.close()}
  });
});
