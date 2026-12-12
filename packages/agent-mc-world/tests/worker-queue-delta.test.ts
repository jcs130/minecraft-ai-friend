import { it, expect } from 'vitest';
import { runMinecraftTask, type MinecraftTaskBodyPort } from '../src/client/task-agent.ts';
import { MinecraftTaskWorker } from '../src/client/task-worker.ts';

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
  expect(result.steps.map(step=>step.text)).toEqual(['full original 1','full original 2']);
});
