import { it, expect } from 'vitest';
import { runMinecraftTask, type MinecraftTaskBodyPort } from '../src/client/task-agent.ts';
import { MinecraftTaskWorker, createMinecraftTaskAgentTool } from '../src/client/task-worker.ts';
import type { MinecraftTaskStore } from '../src/client/task-store.ts';

function fixture() {
  let call = 0;
  const port: MinecraftTaskBodyPort = {
    journal: { run: 'r' }, toolPrefix: 'mymc',
    executionState: () => ({ run: 'r', generation: 1, phase: 'started', activeCount: 0, detachedCount: 0, pendingCalls: 0, pendingTactics: 0 }),
    status: () => ({ phase: 'started', connection: { ready: true }, latestCursor: 1 }),
    tools: () => [{ name: 'mymc_queue', description: 'read', parameters: { type: 'object' } }],
    currentFacts: () => ({ run:'r', protocol:'agent-mc/v1', observation:null, parts:[{key:'queue',text:'tick'}] }) as ReturnType<MinecraftTaskBodyPort['currentFacts']>,
    refreshFacts: async () => {}, task: () => null, events: async () => ({nextCursor:1}),
    pendingBarrier: () => null, acknowledgeBarrier: () => {},
    call: async (_,args) => {
      const i = ++call;
      return { text:'full original '+i, data:{protocol:'agent-mc/task-queue-read/v1',requestedId:args.taskId??null,
        current:{observedAt:i,waiting:[],hold:null,running:{id:6,stepIndex:i<3?0:1,stepCount:2,elapsedMs:i*1500,taskElapsedMs:i*1500,
          count:{done:i<4?1:2,total:3}}},
        last:i<5?null:{taskId:5,kind:'blocked',at:100} } };
    },
  };
  return port;
}
it('folds volatile repeated queue samples but preserves phase, count, terminal, full and requested task reads', async()=>{
  const out:string[]=[];
  const result=await runMinecraftTask(fixture(),'check', {maxTurns:12, decide: async input=>{
    const i=input.recent.length;
    const item=input.conversation?.at(-1);
    if(item?.type==='function_call_output') out.push(item.output);
    if(i===8)return {type:'finish',summary:'finished looking'};
    return {type:'call',tool:'mymc_queue',args:i===6?{detail:'full'}:i===7?{taskId:5}:{}};
  }});
  expect(result.status).toBe('reported');
  expect(result.report?.stepsSucceeded).toBe(0);
  expect(result.steps.map(step=>step.text?.startsWith('full'))).toEqual([true,false,true,true,true,false,true,true]);
  expect(out[1]).not.toContain('tick');
  expect(out[4]).toContain('full original 5');
});
it('does not present queue reads as completed body work or worker milestones', async()=>{
  const summaries:unknown[]=[];
  const milestones:unknown[]=[];
  const worker=new MinecraftTaskWorker(fixture(),{cooperative:true, onEvent:e=>{
    if(e.type==='minecraft.task_agent.progress' && e.meta.stepCount) milestones.push(e);
  }, decide: async input=>{
    if(input.recent.length===4){
      summaries.push(worker.activeSummary());
      return {type:'blocked',summary:'no new work'};
    }
    return {type:'call',tool:'mymc_queue',args:{}};
  }});
  worker.start('job1','r','monitor');
  await worker.settled('job1','r');
  expect(milestones).toHaveLength(0);
  expect(summaries[0]).toMatchObject({stepCount:0});
  expect(summaries[0]).not.toHaveProperty('lastStep');
});
it('does not merge queue samples from different level identities', async()=>{
  const body=fixture();
  let dimension='minecraft:overworld';
  const base=body.currentFacts;
  body.currentFacts=()=>({...base(),world:{schema:'agent-mc-world-identity/v1',key:dimension,uuid:null,instanceId:null,dimensionType:'minecraft:overworld',source:'vanilla-login',revision:1,observedAt:null}});
  const result=await runMinecraftTask(body,'check other level',{maxTurns:3,decide:async input=>{
    if(input.recent.length===2)return {type:'finish',summary:'observed'};
    dimension='minecraft:other';
    return {type:'call',tool:'mymc_queue',args:{}};
  }});
  expect(result.status).toBe('interrupted');
  expect(result.steps).toHaveLength(0);
});

function scoped() {
  const port=fixture(), base=port.currentFacts;
  let key='minecraft:first', revision=1;
  port.currentFacts=()=>({...base(),world:{schema:'agent-mc-world-identity/v1',key,uuid:null,instanceId:null,dimensionType:'minecraft:overworld',source:'vanilla-login',revision,observedAt:null}});
  return {port, move(next:string){key=next;revision++}};
}
it('does not expose or overwrite a ticket from another level on the same connection',async()=>{
  const {port,move}=scoped();
  const worker=new MinecraftTaskWorker(port,{decide:async()=>({type:'blocked',summary:'only in original world'})});
  worker.start('site','r','work on first world');
  await worker.settled('site','r');
  move('minecraft:second');
  expect(worker.status('site','r')).toBeNull();
  expect(worker.inspectTicket('site')).toBeNull();
  expect(await worker.reconcile('site','r')).toBeNull();
  expect(worker.listTickets()).toHaveLength(0);
  expect(()=>worker.resume('site','r')).toThrow();
  expect(()=>worker.start('site','r','second')).toThrow();
  worker.start('site2','r','new site');
  await worker.settled('site2','r');
  move('minecraft:first');
  expect(worker.listTickets().map(t=>t.id)).toEqual(['site']);
});
it('keeps old unscoped checkpoints hidden when the native map is now available',async()=>{
  const port=fixture(), worker=new MinecraftTaskWorker(port,{decide:async()=>({type:'blocked',summary:'legacy'})});
  worker.start('old','r','old');
  await worker.settled('old','r');
  port.currentFacts=scoped().port.currentFacts;
  expect(worker.inspectTicket('old')).toBeNull();
  expect(()=>worker.resume('old','r')).toThrow();
});
it('does not run the next step after transit and does not expose delayed results',async()=>{
  const {port,move}=scoped();
  let decisions=0;
  port.call=async()=>{ move('minecraft:second'); return {text:'first receipt'}; };
  const worker=new MinecraftTaskWorker(port,{decide:async()=>{decisions++;return {type:'call',tool:'mymc_queue',args:{}}}});
  worker.start('work','r','one');
  const result=await worker.settled('work','r');
  expect(result).toMatchObject({status:'interrupted',steps:[]});
  expect(decisions).toBe(1);
  move('minecraft:first');
  expect(worker.inspectTicket('work')?.status).toBe('interrupted');
});
it('supports cancellation by original run/ID when disconnected without disclosing the old ticket',async()=>{
  const {port}=scoped();
  const worker=new MinecraftTaskWorker(port,{decide:async()=>({type:'blocked',summary:'legacy'})});
  worker.start('site','r','first');
  const settled=worker.settled('site','r');
  port.currentFacts=fixture().currentFacts;
  expect(worker.cancel('site','r')).toEqual({id:'site',run:'r',status:'cancelling',result:null});
  expect((await settled).steps).toEqual([]);
});

it('sorts dated checkpoints ahead of undated imports before limiting and keeps the active ticket first',async()=>{
  const {port}=scoped();
  const worker=new MinecraftTaskWorker(port,{decide:async()=>({type:'blocked',summary:'lost daylight'})});
  worker.start('today','r','roof');
  await worker.settled('today','r');
  const store=(worker as unknown as {store:MinecraftTaskStore}).store;
  const recent=store.read('today')!;
  const legacy=Array.from({length:10},(_,i)=>({...recent,updatedAt:i%2?'unavailable':undefined,
    snapshot:{...recent.snapshot,id:'old-'+i,run:'prior'}}));
  store.entries=function*(){ yield* legacy; yield {...recent,updatedAt:'2005-04-03T00:00:00Z',snapshot:{...recent.snapshot,id:'dated'}}; yield recent; };
  expect(worker.listTickets(2).map(x=>x.id)).toEqual(['today','dated']);
  worker.start('active','r','check floor');
  expect(worker.listTickets(1)[0]?.id).toBe('active');
  await worker.settled('active','r');
});

it('separates the current resume run from the prior ticket receipt without switching or replaying an explicit stale run', async()=>{
  const {port,move}=scoped();
  let calls=0;
  const worker=new MinecraftTaskWorker(port,{decide:async()=>{calls++;return {type:'blocked',summary:'stop'};}});
  worker.start('site','r','check floor');
  await worker.settled('site','r');
  const store=(worker as unknown as {store:MinecraftTaskStore}).store;
  const entry=store.read('site')!;
  store.save({...entry,snapshot:{...entry.snapshot, run:'past'}});
  const tool=createMinecraftTaskAgentTool(worker,{currentRun:()=>port.journal.run});
  const invoke=async(args:Record<string,unknown>)=>await tool.handler(args,{} as never) as any;
  const list=await invoke({action:'list',run:'past'});
  expect(list.data).toMatchObject({run:'r',tickets:[{id:'site',run:'past',resumable:true}]});
  expect(list.text).toMatch(/resume.*omit run/i);
  const wrong=await invoke({action:'resume',id:'site',run:'past'});
  expect(wrong).toMatchObject({failed:true,data:{executed:false},feedback:{code:'worker_ticket_unavailable',terminalNoRetry:true}});
  expect(wrong.text).toMatch(/resume.*omit run/i);
  expect(calls).toBe(1);
  move('minecraft:second');
  expect((await invoke({action:'resume',id:'site'})).failed).toBe(true);
  expect(calls).toBe(1);
  move('minecraft:first');
  expect((await invoke({action:'resume',id:'site'})).data).toMatchObject({id:'site',run:'r',status:'running'});
  await worker.settled('site','r');
  expect(calls).toBe(2);
});
