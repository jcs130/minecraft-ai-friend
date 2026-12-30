import { it, expect } from 'vitest';
import { MinecraftWorld } from '../core/world.ts';
import { MINECRAFT_CLIENT_DEFAULTS } from '../src/client/config.ts';
import { createGoalClosureHandler } from '../src/client/goal-closure.ts';

it.each(['running','waiting'])('reports the original %s task for done as well as milestone', async phase=>{
  const w=new MinecraftWorld({cfg:structuredClone(MINECRAFT_CLIENT_DEFAULTS)}) as any;
  const tool=w.tools().find((x:any)=>x.name==='mc_goal');
  await tool.handler({add:{text:'visit',plan:[{do:'walk',judgment:'arrival'}]}},{});
  const current={id:41,label:'step',skill:'goto'};
  let busy=true;
  w.executor={status:()=>({running:busy&&phase==='running'?current:null,
    waiting:busy&&phase==='waiting'?[current]:[]})};
  for(const args of [{done:1},{milestone:{slot:1,step:1,judgment:'seen'}},{done:1}]) {
    expect(await tool.handler(args,{})).toMatchObject({failed:true,data:{status:'waiting_for_task',
      waitingTaskId:41,executed:false,changed:false},feedback:{terminalNoRetry:true}});
  }
  busy=false;
  const recheck=await tool.handler({done:1},{});
  expect(recheck.failed).toBe(true);
  expect(recheck.data?.status).not.toBe('waiting_for_task');
  expect(recheck.text).not.toContain('同一拒绝结果');
});
it('does not fold a pending decision into an evidence failure',()=>{
  const check=createGoalClosureHandler({state:()=>({slot:2,identity:'2:1',phase:'pending'}),
    invoke:()=>({text:'still walking',accepted:false,waitingTaskId:8}),log:(_,s)=>s});
  expect(check({done:2})).toMatchObject({text:'still walking',data:{waitingTaskId:8}});
  expect(check({done:2})).toMatchObject({text:'still walking',data:{waitingTaskId:8}});
});
