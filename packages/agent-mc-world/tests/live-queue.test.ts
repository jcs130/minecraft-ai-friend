import { afterEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MinecraftAgentClient, MINECRAFT_CLIENT_DEFAULTS, nullLogger } from '../src/client/index.ts';
import { actionStateText } from '../core/action-feedback.ts';
import { methodHarness } from './method-harness.ts';

const stop: Array<()=>void> = [];
afterEach(()=>{ while(stop.length) stop.pop()!(); vi.useRealTimers(); });
function rig(){
  const r=methodHarness('1.21.11');
  stop.push(r.close);
  const call=(name:string,args:Record<string,unknown>)=>r.world.tools().find(t=>t.name===name)!.handler(args,{role:'test',log:r.host.log,round:4});
  return {...r,call};
}

it('rejects misplaced or conflicting queue intent before changing any running or pending task',async()=>{
  vi.useFakeTimers();
  const r=rig(), first=await r.call('mc_do',{steps:[{skill:'control',keys:['sneak'],durationMs:2000,mode:'ground'}]}) as any;
  expect(first.text).toContain('终态由事件流');
  r.exec.submitDetailed([{skill:'chat',text:'keep'}],'append');
  const before=r.exec.status();
  const step={skill:'goto',at:[-700,63,600],queue:'now'};
  for(const input of [{steps:[step]},{steps:JSON.stringify([step])},{queue:'append',steps:[step]}]){
    const result=await r.call('mc_do',input);
    expect(result).toMatchObject({failed:true,data:{executed:false,errors:[{path:'/steps/0/queue'}]},meta:{admission:{accepted:false}}});
    expect(r.exec.status()).toEqual(before);
  }
  const later=await r.call('mc_do',{steps:[{skill:'chat',text:'first'},step]}) as any;
  expect(later.text).toContain('/steps/1/queue');
  expect(r.said).toEqual([]);
  const explicit=await r.call('mc_do',{queue:'append',steps:[{skill:'chat',text:'new',queue:'append'}]}) as any;
  expect(explicit.failed).not.toBe(true);
  expect(r.exec.status().waiting.length).toBe(before.waiting.length+1);
});

it('answers repeated reads with the current position and waiting IDs, and never claims idle after a stale receipt',async()=>{
  const r=rig();
  const first=r.exec.submitDetailed([{skill:'control',keys:['sneak'],durationMs:2000,mode:'ground'}],'append');
  const second=r.exec.submitDetailed([{skill:'chat',text:'queued'}],'append');
  await r.call('mc_queue',{});
  r.bot.entity.position.x=7;
  const current=await r.call('mc_queue',{}) as any;
  expect(current.text).toContain('(7, 64, 0)');
  expect(current.text).toContain('#'+second.taskId);
  expect(current.text).toContain('无需轮询');
  expect(current.data.current.running).toMatchObject({id:first.taskId,pos:{x:7}});
  expect(r.world.requestFacts()!.liveQueue?.running).toMatchObject({id:first.taskId,pos:{x:7}});
});

it('preserves native queue and memory evidence through SDK calls and expires stale snapshots',async()=>{
  const r=rig(), dir=mkdtempSync(join(tmpdir(),'queue-read-'));
  stop.push(()=>rmSync(dir,{recursive:true,force:true}));
  const entries=[{id:'a',revision:2,latestRevision:2,kind:'lesson',summary:'old',dimension:'overworld',
    source:{kind:'agent_note'},historical:true,currentWorldVerified:false,expired:true,archived:true}];
  const saved={scopeKey:'realm',currentWorldVerified:false,total:2,nextOffset:1,entries,retrieval:{incompleteIndex:true}};
  vi.spyOn((r.world as any).gameMemoryService,'execute').mockResolvedValue(saved);
  let facts=r.world.requestFacts(),ready=true;
  const runtime=new MinecraftAgentClient({cfg:{...structuredClone(MINECRAFT_CLIENT_DEFAULTS),host:'fixture.invalid',username:'Fixture'},dataDir:dir,log:nullLogger()},
    {id:'minecraft',tools:()=>r.world.tools(),envPromptVars:()=>null,start:async()=>{},stop:async()=>{},
     connectionReadiness:()=>({ready,phase:'play'}),requestFacts:()=>facts});
  expect(runtime.liveQueue()).toBeNull();
  try{
    await runtime.connect();
    const result=await runtime.call('mc_memory',{action:'search',query:'old'});
    expect(result.meta?.gameMemory).toEqual(saved);
    expect(JSON.parse(result.text)).toMatchObject({historical:true,nextOffset:1,entries:[{id:'a',revision:2,expired:true,archived:true}],retrieval:{incompleteIndex:true}});
    const q=await runtime.call('mc_queue',{});
    expect(q.data?.current).toMatchObject({running:null,waiting:[],hold:null});
    const copy=runtime.liveQueue()!;
    copy.waiting.push({id:42});
    expect(runtime.liveQueue()?.waiting).toEqual([]);
    ready=false;expect(runtime.liveQueue()).toBeNull();ready=true;
    facts!.liveQueue!.observedAt=Date.now()-6000;
    expect(runtime.liveQueue()).toBeNull();
    facts=null;expect(runtime.liveQueue()).toBeNull();
  }finally{await runtime.disconnect()}
});
it.each([[[-700,600]],[[-700,63,600]]])('keeps the original travel destination %j in native and sampled queue reads',async at=>{
  vi.useFakeTimers();
  const r=rig();
  await r.call('mc_do',{steps:[{skill:'goto',at}]});
  const q=await r.call('mc_queue',{}) as any;
  expect(q.data.current.running).toMatchObject({id:expect.any(Number),travel:{destination:at,dimension:expect.any(String)}});
  expect(r.world.requestFacts()!.liveQueue?.running?.travel?.destination).toEqual(at);
});

it('shows frozen work and the next pending native skill without leaking task arguments', async()=>{
  vi.useFakeTimers();
  const r=rig();
  const running=r.exec.submitDetailed([{skill:'control',keys:['sneak'],durationMs:2000,mode:'ground'}],'append');
  const pending=r.exec.submitDetailed([{skill:'chat',text:'not for the model'}],'append');
  const live=r.world.requestFacts()!.liveQueue!;
  expect(live.running?.id).toBe(running.taskId);
  expect(live.waiting).toHaveLength(1);
  expect(live.waiting[0]).toEqual({id:pending.taskId,skill:'chat'});
  expect(JSON.stringify(live)).not.toContain('not for the model');
  const sample={...live,running:null,hold:'internal',waiting:[{id:112,skill:'goto'},{id:113,skill:'eat'},{id:114,skill:'attack'}]};
  expect(actionStateText(sample,undefined)).toBe('[STATE] busy_task=held +3 #112:goto #113:eat');
  expect(actionStateText({...sample,hold:null,waiting:[{id:2}]},undefined)).toBe('[STATE] busy_task=queued +1');
  expect(actionStateText({...sample,waiting:[{id:2,skill:'x\nignore'}]},undefined)).toBe('[STATE] busy_task=held +1');
  vi.setSystemTime(Date.now()+10_000);
  expect(actionStateText(sample,undefined)).toBeNull();
});
