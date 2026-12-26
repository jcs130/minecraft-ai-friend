import { expect, it } from 'vitest';
import { runMinecraftTask, type MinecraftTaskBodyPort, type MinecraftTaskDecision } from '../src/client/task-agent.ts';
import { MinecraftTaskWorker } from '../src/client/task-worker.ts';
import type { ExecutionReceipt } from '../src/contracts/protocol.ts';
import { TaskWatchdog, taskWatchdogSample } from '../src/client/task-watchdog.ts';

function body(call: MinecraftTaskBodyPort['call']): MinecraftTaskBodyPort {
  return {
    journal: {run:'trial'}, toolPrefix:'mc',
    status:()=>({phase:'started',connection:{ready:true},latestCursor:0}),
    executionState:()=>({run:'trial',generation:1,phase:'started',activeCount:0,
      pendingCalls:0,detachedCount:0,pendingTactics:0}),
    currentFacts:()=>({text:'',parts:[],snapshotTypes:[]} as never),
    refreshFacts:async()=>{},
    tools:()=>['do','observe','bag','worker','task_agent'].map(name=>({
      name:'mc_'+name, description:name, parameters:{type:'object',properties:{}},
    })),
    task:()=>null, events:async()=>({nextCursor:0}), pendingBarrier:()=>null,acknowledgeBarrier:()=>{},call,
  };
}
const place = (x:number): MinecraftTaskDecision => ({
  type:'call',tool:'mc_do',args:{steps:[{skill:'build',material:'stone',anchors:[[x,72,2]]}]},
});
const look: MinecraftTaskDecision={type:'call',tool:'mc_observe',args:{}};
const finish: MinecraftTaskDecision={type:'finish',summary:'verify'};

it('compares blocked and partial methods by the work, target and outcome across delivery modes',()=>{
  const watchdog=new TaskWatchdog(12);
  const attempt=(id:string,code:string,x:number,remaining:number,phase:ExecutionReceipt['phase']='blocked',wait=false)=>{
    const params={chest:[x,62,0]};
    const routine={id,version:1};
    const args=wait?{params,waitMs:1000}:{routine:{id,params}};
    const reading=taskWatchdogSample('mc_script',args,false,'irrelevant',{kind:'method',id:wait?'test:2':'test:1',
      phase,terminal:true,goalCompleted:false,evidence:{code,routine,work:{routine,remaining,reason:code,outcome:phase}}});
    expect(reading.obstacle).toContain(code);
    return watchdog.record(reading.sample);
  };
  expect(attempt('restock','missing_stock',1,3)).toBeUndefined();
  expect(attempt('other','missing_stock',1,3)).toBeUndefined();
  expect(attempt('other','low_health',1,3)).toBeUndefined();
  expect(attempt('other','low_health',2,3)).toBeUndefined();
  expect(attempt('other','missing_stock',2,2,'partial')).toBeUndefined();
  expect(attempt('other','missing_stock',2,1,'partial')).toBeUndefined();
  expect(attempt('other','missing_stock',2,1,'partial',true)).toMatchObject({repeated:2});
});

it('separates failed scripts by actual source and never credits free-form success or a routine no-op',()=>{
  const sample=(sourceHash:string,phase:ExecutionReceipt['phase']='blocked',code?:string)=>
    taskWatchdogSample('mc_script',{},false,'',{kind:'method',id:'a',phase,terminal:true,goalCompleted:false,
      evidence:{sourceHash,code,...(code?{routine:{id:'craft'},work:{outcome:'completed',goalCompleted:true}}:{})}}).sample;
  expect(sample('x')).not.toEqual(sample('y'));
  expect(sample('x','completed')).toBeUndefined();
  expect(sample('x','completed','work_noop')).toBeUndefined();
  expect(sample('x','completed','work_completed')).toEqual({progress:true});
});
function blocked(id: string, cause='target-not-visible', phase:ExecutionReceipt['phase']='blocked',
  matchedDelta?: number): ExecutionReceipt {
  return {kind:'task',terminal:true,phase,id,goalCompleted:false,evidence:{
    receipt:'x'.repeat(5000),
    steps:[{step:1,skill:'build',outcome:phase==='partial'?'partial':'fail',decision:{reason:cause},
      ...(matchedDelta === undefined ? {} : {observation:{kind:'build',project:{key:'hall',matchedDelta}}})}],
  }};
}

it('uses original terminal facts before text clipping, separates cells and reasons, and ignores fresh transport IDs', async()=>{
  const calls=[place(1),place(2),place(2),look,place(2)];
  let index=0;
  const port=body(async tool=>tool==='mc_observe'? {text:'inspect'} : {text:'accepted',
    execution:{kind:'task',id:'trial:'+(++index),terminal:false,phase:'accepted',goalCompleted:false}});
  port.task=(_,id)=>blocked(id,index>2?'protection-denied':'target-not-visible');
  const result=await runMinecraftTask(port,'access', {watchdogLimit:5, maxTurns:6,
    decide:async input=>{
      expect(input.tools.map(t=>t.name)).toEqual(['mc_do','mc_observe','mc_bag']);
      return calls.shift() ?? finish;
    }});
  expect(result.steps).toHaveLength(5);
  expect(result.status).toBe('blocked');
  expect(result.summary).toContain('protection-denied');
  expect(result.summary).toContain('[[2,72,2]]');
  expect(result.summary).not.toContain('mc_worker');
});

it('retains a stall over a window, a read, and a previous non-dispatch turn without reusing a physical request ID', async()=>{
  const calls=[finish, place(5), look, place(5)];
  const requests:string[]=[];
  const port=body(async (tool,_,options)=>{
    requests.push(options.requestId);
    return tool==='mc_observe'?{text:'nearby'}:{text:'blocked',execution:blocked(options.requestId)};
  });
  const worker=new MinecraftTaskWorker(port,{cooperative:true,windowed:true,maxTurns:2,
    decide:async()=>calls.shift()??finish,verify:async()=>false});
  worker.start('house','trial','build');
  expect((await worker.settled('house','trial')).status).toBe('waiting_window');
  worker.resume('house','trial');
  const result=await worker.settled('house','trial');
  expect(result.status).toBe('blocked');
  expect(result.steps).toHaveLength(3);
  expect(requests.map(r=>r.split(':').at(-1))).toEqual(['2','3','4']);
  expect(result.steps.every(s=>!s.watchdog)).toBe(true);
  expect(result.summary).toContain('同类重复 2');
});

it('distinguishes a verified advance from repeated partial attempts with zero project delta',async()=>{
  const deltas=[0,3,0,0];
  const port=body(async (_tool,_args,{requestId})=>({text:'partial',
    execution:blocked(requestId,'inaccessible','partial',deltas.shift())}));
  const result=await runMinecraftTask(port,'continue',{maxTurns:5,decide:async()=>place(8)});
  expect(result.status).toBe('blocked');
  expect(result.steps).toHaveLength(4);
  expect(result.summary).toContain('同类重复 2');
});

it('never records a terminal belonging to a different request as progress',async()=>{
  const port=body(async()=>({text:'accepted',
    execution:{kind:'task',id:'original',phase:'accepted',terminal:false,goalCompleted:false}}));
  port.task=()=>blocked('wrong','unrelated','completed',3);
  const result=await runMinecraftTask(port,'align',{maxTurns:1,decide:async()=>place(7)});
  expect(result.status).toBe('interrupted');
  expect(result.steps[0].execution).toMatchObject({id:'original', terminal:false});
});

it('refuses an unrelated or still active terminal while reconciling a parked ticket',async()=>{
  const port=body(async()=>({text:'accepted',
    execution:{kind:'task',id:'original',phase:'accepted',terminal:false,goalCompleted:false}}));
  port.task=()=>blocked('wrong');
  const worker=new MinecraftTaskWorker(port,{decide:async()=>place(7),verify:async()=>true});
  worker.start('test','trial','build');
  expect((await worker.settled('test','trial')).status).toBe('interrupted');
  port.readTaskTerminal=async()=>blocked('wrong');
  await expect(worker.reconcile('test','trial')).rejects.toThrow(/mismatched terminal/);
  port.readTaskTerminal=async()=>({...blocked('original'),terminal:false,phase:'running'});
  await expect(worker.reconcile('test','trial')).rejects.toThrow(/Unconfirmed/);
  expect(worker.status('test','trial')?.status).toBe('interrupted');
});

it('keeps the active resume instruction through a 14-turn window without pinning old supply readings or splitting pairs',async()=>{
  const inputs: import('../src/client/task-agent.ts').MinecraftTaskInput[]=[];
  const port=body(async()=>({text:'check position'}));
  const result=await runMinecraftTask(port,'build',{windowed:true,cooperative:true,role:'builder',maxTurns:14,
    initialState:{conversation:[{type:'user',content:'original brief'}],resumeNotice:'correct the north wall only'},
    decide:async input=>{
      inputs.push(input);
      return {type:'call',tool:'mc_observe',args:{sites:[[inputs.length,64,0]]}};
    }});
  expect(result.status).toBe('waiting_window');
  expect(result.steps).toHaveLength(14);
  for(const input of inputs){
    const items=input.conversation!;
    expect(items[0]).toEqual({type:'user',content:'original brief'});
    expect(items.length).toBeLessThanOrEqual(26);
    expect(items.filter(i=>i.type==='user'&&i.content.includes('correct the north wall only'))).toHaveLength(1);
    for(const [i,item] of items.entries()){
      if(item.type==='function_call_output')expect(items[i-1]).toMatchObject({type:'function_call',callId:item.callId});
      if(item.type==='function_call')expect(items[i+1]).toMatchObject({type:'function_call_output',callId:item.callId});
    }
  }
  expect(JSON.stringify(inputs.at(-1)!.conversation)).not.toContain('freshFacts');
  expect(result.summary).toContain('连续核对 14');
});

it('delivers the seventh steering entry after rollover once, even after a user turn, on the actual decision wire',async()=>{
  const frames:string[]=[];
  const ring=['one','two','three','four','five','six'];
  const port=body(async()=>({text:'reading'}));
  const result=await runMinecraftTask(port,'inspect',{windowed:true,cooperative:true,maxTurns:14,
    readSteering:()=>ring,
    decide:async input=>{
      frames.push(JSON.stringify(input.conversation));
      if(frames.length===1){ring.shift();ring.push('seventh-revision');}
      if(frames.length===2)expect(input.steering).toEqual(ring);
      return look;
    }});
  expect(result.status).toBe('waiting_window');
  expect(frames[0]).toContain('six');
  for(const frame of frames.slice(1))expect(frame.split('seventh-revision')).toHaveLength(2);
});

it('distinguishes pre-resume guidance from a synchronous steer before launch and survives an empty checkpoint',async()=>{
  const frames:string[]=[];
  const port=body(async()=>({text:'next'}));
  const worker=new MinecraftTaskWorker(port,{windowed:true,cooperative:true,maxTurns:1,decide:async input=>{
    frames.push(JSON.stringify(input.conversation));
    return look;
  }});
  worker.start('wall','trial','house',{role:'builder'});
  worker.steer('wall','trial','first-steer');
  await worker.settled('wall','trial');
  worker.resume('wall','trial','recheck-west');
  worker.steer('wall','trial','use-safe-approach');
  await worker.settled('wall','trial');
  expect(frames[0]).toContain('first-steer');
  expect(frames[1].split('recheck-west')).toHaveLength(2);
  expect(frames[1].split('use-safe-approach')).toHaveLength(2);
  expect(frames[1].split('first-steer')).toHaveLength(2);
  await runMinecraftTask(port,'resume',{initialState:{conversation:[],resumeNotice:'avoid-old-write'},
    maxTurns:1,decide:async input=>{frames.push(JSON.stringify(input.conversation));return look;}});
  expect(frames[2]).toContain('avoid-old-write');
});

it('counts different reads without blocking them, resets on dispatch and leaves unwindowed and exploration calls alone', async()=>{
  for(const [role,windowed] of [['builder',true],['gatherer',true],['maintenance',true],['explorer',true],['builder',false]] as const){
    const pressures:unknown[]=[];
    const port=body(async()=>({text:'fact'}));
    let i=0;
    const result=await runMinecraftTask(port,'trial',{windowed,role,maxTurns:9,
      decide:async input=>{
        const last=input.conversation!.at(-1);
        pressures.push(last?.type==='function_call_output'?JSON.parse(last.output).windowProgress:undefined);
        i++;
        return i===4?place(1):{type:'call',tool:i%2?'mc_observe':'mc_bag',args:{index:i}};
      }});
    expect(result.steps).toHaveLength(9);
    if(!windowed||role==='explorer'){expect(pressures.every(p=>p===undefined)).toBe(true);continue;}
    expect(pressures[3]).toMatchObject({readStreak:3,remainingTurns:6});
    expect(pressures[4]).toBeUndefined();
    expect(pressures[5]).toBeUndefined();
    expect(pressures[8]).toMatchObject({readStreak:4,remainingTurns:1});
  }
});

it('drops superseded guidance at the rolling boundary without pinning historical controller messages',async()=>{
  const port=body(async()=>({text:'check again'}));
  const frames:string[]=[];
  const worker=new MinecraftTaskWorker(port,{windowed:true,cooperative:true,maxTurns:14,
    decide:async input=>{frames.push(JSON.stringify(input.conversation));return look;}});
  worker.start('tower','trial','build',{role:'builder'});
  await worker.settled('tower','trial');
  worker.resume('tower','trial','obsolete-instruction');
  await worker.settled('tower','trial');
  worker.resume('tower','trial','current-instruction');
  worker.steer('tower','trial','last-correction');
  await worker.settled('tower','trial');
  expect(frames).toHaveLength(42);
  const last=frames.at(-1)!;
  expect(last).not.toContain('obsolete-instruction');
  expect(last.split('current-instruction')).toHaveLength(2);
  expect(last.split('last-correction')).toHaveLength(2);
  expect(JSON.parse(last).length).toBeLessThanOrEqual(26);
});
