import {it,expect,vi} from 'vitest';
import {MinecraftWorld} from '../core/world.ts';
import {MINECRAFT_CLIENT_DEFAULTS} from '../src/client/config.ts';
import {createMinecraftTaskAgentTool,nullLogger} from '../src/client/index.ts';
import {actionFeedback} from '../core/action-feedback.ts';

const ctx={role:'main' as const,log:nullLogger()};
const fixture=()=>{
  const w=new MinecraftWorld({cfg:structuredClone(MINECRAFT_CLIENT_DEFAULTS)});
  const invoke=async(name:string,args:Record<string,unknown>)=>
    await w.tools().find(t=>t.name===name)!.handler(args,ctx as never) as any;
  return {w,invoke};
};
it('only unwraps an extra pair of JSON quotes on defined read selectors and marks the receipt',async()=>{
 const {invoke}=fixture();
 for(const [name,key,word] of [['mc_help','skill','build'],['mc_memory','action','help']] as const){
  const args={[key]:JSON.stringify(word)},before=JSON.stringify(args);
  const baseline=await invoke(name,{[key]:word});
  const x=await invoke(name,args);
  expect(x).toMatchObject({feedback:{outcomeKind:'ok',code:'arguments.adjusted'}});
  expect(x.failed).toBeUndefined();
  expect(x.text).toBe(typeof baseline==='string'?baseline:baseline.text);
  expect(JSON.stringify(args)).toBe(before);
 }
 for(const denied of ['remember','revise','archive','service','sync','experience','capture','consolidate','"search"']){
   const x=await invoke('mc_memory',{action:JSON.stringify(denied)});
   expect(x.failed).toBe(true);
   expect(x.feedback?.code).not.toBe('arguments.adjusted');
 }
 const unknown=await invoke('mc_help',{skill:'"not_in_this_build"'});
 expect(unknown.failed).toBe(true);
 expect(unknown.feedback?.code).not.toBe('arguments.adjusted');
});
it('keeps carried slots separate from container history even when many locations arrive together',async()=>{
 const {invoke}=fixture();
 for(let j=0;j<5;j++){
   const args={detail:'slots',at:[1+j,2,3]};
   const x=await invoke('mc_bag',args);
   expect(x).toMatchObject({failed:true,data:{status:'invalid_arguments',executed:false,code:'invalid_storage_lookup',
     correction_choices:[{detail:'slots'},{detail:'storage',at:args.at}]}});
   expect(x.data.containers).toBeUndefined();
 }
 const x=await invoke('mc_bag',{detail:'slots',query:'private',at:[1,2,3]});
 expect(x.failed).toBe(true);
 expect(x.data.correction_choices).toBeUndefined();
 expect(x.text).not.toContain('private');
});
it('diagnoses worker handles and bounds without dispatching, replaying or echoing model input',async()=>{
 const worker={activeTask:()=>null,listTickets:vi.fn(()=>[]),status:vi.fn(()=>null),inspectTicket:vi.fn(()=>null),wait:vi.fn(),start:vi.fn()};
 const tool=createMinecraftTaskAgentTool(worker as never,{name:'mc_worker',currentRun:()=>'run'});
 const call=async(a:any)=>await tool.handler(a,ctx as never) as any;
 for(const waitMs of [120000,-1,null,'2000',1.5]){
  const x=await call({action:'wait',id:'private-id',waitMs});
  expect(x.failed).toBe(true);
  expect(x.text).toContain('30000');
  expect(actionFeedback(x)).toMatchObject({outcomeKind:'fail_schema',code:'arguments.worker_wait'});
  expect(x.data.executed).toBe(false);
 }
 expect(worker.wait).not.toHaveBeenCalled();
 const missing=await call({action:'status',id:'private-id'});
 expect(missing).toMatchObject({failed:true,data:{executed:false,next_safe_read:{tool:'mc_worker',arguments:{action:'list'}}},
   feedback:{outcomeKind:'fail_precondition',code:'worker_ticket_unavailable',terminalNoRetry:true}});
 expect(JSON.stringify(missing)).not.toContain('private-id');
 expect(worker.listTickets).not.toHaveBeenCalled();
 expect(worker.start).not.toHaveBeenCalled();
 for(const n of [0,30000])await call({action:'wait',id:'id',waitMs:n});
 expect(worker.wait).toHaveBeenCalledTimes(2);
});
it('separates invalid analysis syntax and missing analysis records from execution failures',async()=>{
 const {invoke}=fixture();
 for(const op of ['status','cancel']){
   for(const job_id of [undefined,'',' ', 'x'.repeat(41)]){
    const x=await invoke('mc_analyze',{op,job_id});
    expect(actionFeedback(x)).toMatchObject({outcomeKind:'fail_schema',code:'arguments.analysis_id'});
   }
   const x=await invoke('mc_analyze',{op,job_id:'private'});
   expect(actionFeedback(x)).toMatchObject({outcomeKind:'fail_precondition',code:'analysis_job_unavailable'});
   expect(x.text).not.toContain('private');
 }
});
it('never infers a cancel/resume target from an explicitly invalid handle',async()=>{
  const worker={activeTask:vi.fn(()=>({id:'current'})),listTickets:vi.fn(()=>[{id:'next',resumable:true}]),cancel:vi.fn(),resume:vi.fn()};
  const tool=createMinecraftTaskAgentTool(worker as never,{currentRun:()=>'run'});
  for(const action of ['cancel','resume']){
    for(const bad of [null,42,[],{},'  ','x'.repeat(260)]){
      for(const arg of [{id:bad},{run:bad}]){
        const receipt=await tool.handler({action,...arg},ctx as never);
        expect(receipt).toMatchObject({failed:true,feedback:{outcomeKind:'fail_schema',code:'arguments.worker_handle'}});
      }
    }
  }
  for(const method of Object.values(worker))expect(method).not.toHaveBeenCalled();
});
