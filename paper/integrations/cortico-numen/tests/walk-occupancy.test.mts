import assert from 'node:assert/strict';
import test from 'node:test';
import { NumenRecovery, verifiedSeatCheck } from '../src/autonomy.ts';
import numen from '../src/index.ts';

const id='original_walk';
const origin={x:-543,z:-439,column:true,dimension:'minecraft:overworld'};
const move=(request_id:string,dx=0,dz=0)=>({
  op:'act',verb:'move',name:undefined,request_id,args:{...origin,x:origin.x+dx,z:origin.z+dz},
});
const proposal=move('other_walk',5);
const read={op:'result',request_id:id};
const pending={request_id:id,verb:'move',status:'unknown',terminal:false,retry_allowed:false};
const proof={state:'released',reason:'confirmed_stop',requestId:id,target:origin,effects:'unknown'};
const stopped={...pending,walkOccupancy:proof};
const terminal={request_id:id,verb:'move',status:'failed',terminal:true};
const sequence={op:'skill_submit',request_id:id,steps:[{skill:'goto',at:[-513,67,-430]}]};
function setup() {
  const notices:any[]=[];
  const r=new NumenRecovery({pushDeferred(e,o){notices.push({e,o});}},async()=>({idle:true}));
  r.bind('qa-body');
  return {r,notices};
}

test('only a fresh SDK bodyReady sample is eligible, not just a completed ledger head',()=>{
  const now=100000;
  const idleWork={worldKey:'minecraft:overworld',sampledAtMs:now-10000,bodyReady:true};
  const gate={idle:true,idleWork};
  assert.equal(verifiedSeatCheck(gate,now),gate);
  for (const raw of [{idle:true},{...gate,idle:false},...[
    {sampledAtMs:now+1},{sampledAtMs:now-10001},{sampledAtMs:null},
    {bodyReady:1},{bodyReady:undefined},{worldKey:''},{worldKey:'overworld'}
  ].map(extra=>({idle:true,idleWork:{...idleWork,...extra}}))]) {
    assert.equal(verifiedSeatCheck(raw,now),false);
  }
});

test('autonomous ticks after reattachment restore the original watch and never retry the write',async()=>{
  const real=Date.now;
  let now=real();
  try {
    Date.now=()=>now;
    for(const released of [false,true]){
      const {r,notices}=setup();
      const rows=[{requestId:id,target:origin,released:true}];
      r.restoreColumns('other-body',rows);
      assert.equal(r.conflict(proposal),undefined);
      r.restoreColumns('qa-body',rows);
      r.restoreColumns('qa-body',rows);
      r.attach();
      assert.equal(r.conflict(proposal),id);
      const calls:string[]=[];
      for(let i=0;i<80;i++){
        now+=5000;
        await r.observeIdle(async key=>{calls.push(key);return released ? stopped : pending;});
      }
      assert.deepEqual(calls,Array(released?1:4).fill(id));
      assert.equal(r.conflict(proposal),released?undefined:id);
      assert.equal(r.conflict(move('repeat_walk')),id);
      assert.equal(r.conflict({op:'status'}),undefined);
      assert.equal(r.conflict(read),undefined);
      assert.equal(r.blockedAdvice(id).next_safe_read,undefined);
      const idle=notices.filter(n=>n.e.meta.reason?.startsWith('native_idle_'));
      if(released) assert.ok(idle.length>0 && idle.length<=2);
      else {
        assert.equal(idle.length,0);
        const hints=notices.filter(n=>n.e.meta.stage==='reconcile');
        assert.equal(hints.length,1);
        assert.match(await hints[0].e.render(),/整理已有记忆或计划/);
      }
      r.close();
    }
  } finally {Date.now=real;}
});

test('direct column stop leaves effects unknown and only permits disjoint horizontal targets',()=>{
  for (const initial of [undefined,pending,{...pending,status:'accepted'}]) {
    const {r}=setup();
    r.receipt(move(id),initial);
    assert.equal(r.conflict(proposal),id);
    r.receipt(read,stopped);
    assert.equal(r.conflict(proposal),undefined);
    assert.equal(r.conflict(move('other_walk',0,-5)),undefined);
    assert.equal(r.conflict(move('other_walk',-4,4)),id);
    assert.equal(r.conflict(move('other_walk')),id);
    assert.equal(r.conflict(move(id,10)),id);
    assert.equal(r.conflict(read),undefined);
    assert.equal(r.conflict({op:'act',verb:'stop',request_id:'stop_walk'}),undefined);
    assert.equal(r.conflict({op:'act',verb:'craft',request_id:'new_craft'}),undefined);
    for (const op of [
      {...sequence,request_id:'new_steps'}, {...proposal,verb:'native',name:'move'},
      {...proposal,steps:sequence.steps}, {...proposal,request_id:undefined},
      {...proposal,args:{x:-513,y:67,z:-430}},
      ...[{x:1.5},{z:NaN},{x:30_000_001},{column:1},{y:64},{radius:0},{dimension:undefined},
        {dimension:'minecraft:aincrad'}].map(extra=>({...proposal,args:{...proposal.args,...extra}})),
    ]) assert.equal(r.conflict(op),id);
    r.receipt({...read,op:'skill_status'},terminal);
    assert.equal(r.conflict(move('other_walk')),id);
    r.receipt(read,terminal);
    assert.equal(r.conflict(move('other_walk')),undefined);
    r.close();
  }
});

test('only the top-level bridge proof on the matching result read for a tracked column counts',()=>{
  const {r}=setup();
  r.receipt(move(id),stopped);
  assert.equal(r.conflict(proposal),id);
  for (const op of [{...read,op:'skill_status'},{...read,request_id:'another_id'},{op:'status'}]) {
    r.receipt(op,stopped);
    assert.equal(r.conflict(proposal),id);
  }
  for (const bad of [
    undefined,{...pending,data:{walkOccupancy:proof},text:JSON.stringify(stopped)},
    ...[{request_id:'another_id'},{verb:'craft'},{dispatch_skipped:true},{status:'accepted'},
      {terminal:true},{terminal:undefined},{retry_allowed:true},{retry_allowed:undefined}]
      .map(extra=>({...stopped,...extra})),
    ...[{requestId:'another_id'},{state:'active'},{reason:'timed_out'},{effects:'completed'},
      {target:{...origin,z:0}},{target:{...origin,dimension:'minecraft:aincrad'}},
      {target:{...origin,column:1}},{target:{...origin,y:67}}]
      .map(extra=>({...stopped,walkOccupancy:{...proof,...extra}})),
  ]) {
    r.receipt(read,bad);
    assert.equal(r.conflict(proposal),id);
  }
  r.receipt(read,stopped);
  assert.equal(r.conflict(proposal),undefined);
  r.receipt(read,pending);
  assert.equal(r.conflict(proposal),id);
  r.close();
});

test('a skill sequence or XYZ move can never be released by a column response',()=>{
  for (const op of [sequence,{...move(id),args:{x:1,y:2,z:3}},{...move(id),args:{...origin,column:false}}]) {
    const {r}=setup();
    r.submitted(op);
    r.receipt(op,{request_id:id,status:'unknown',terminal:false});
    r.receipt(read,stopped);
    assert.equal(r.conflict(proposal),id);
    r.close();
  }
});

test('a new unverified move owns a separate lock; stale reads cannot restore a closed seat',()=>{
  const {r}=setup();
  r.receipt(move(id),pending);
  r.receipt(read,stopped);
  r.handoff();
  assert.equal(r.conflict(proposal),undefined);
  const second=proposal.request_id;
  const third=move('third_walk',-9);
  r.receipt(proposal,{...pending,request_id:second});
  r.receipt(read,stopped);
  assert.equal(r.conflict(third),second);
  r.receipt({...read,request_id:second},{...terminal,request_id:second});
  assert.equal(r.conflict(third),undefined);
  r.close();
  r.receipt(read,stopped);
  assert.equal(r.conflict(third),id);
});

test('rebinding revokes old proof; only a fresh lookup on the original body may reverify',()=>{
  const {r}=setup();
  r.receipt(move(id),pending);
  r.receipt(read,stopped);
  assert.equal(r.conflict(proposal),undefined);
  const before={...read};
  r.submitted(before);
  r.bind('qa-body');
  r.receipt(before,stopped);
  assert.equal(r.conflict(proposal),id);
  r.receipt(read,stopped);
  assert.equal(r.conflict(proposal),undefined);
  r.bind('another-body');
  r.receipt(read,stopped);
  assert.equal(r.conflict(proposal),id);
  r.close();
});

test('a late lookup cannot override a newer inconclusive read or a malformed terminal',async()=>{
  const real=Date.now;
  let now=real();
  try {
    Date.now=()=>now;
    const {r}=setup();
    r.receipt(move(id),pending);
    now+=5000;
    const inFlight=r.observeIdle(async()=>stopped);
    r.receipt(read,pending);
    await inFlight;
    assert.equal(r.conflict(proposal),id);
    const previous={...read},latest={...read};
    r.submitted(previous);
    r.submitted(latest);
    r.receipt(latest,pending);
    r.receipt(previous,stopped);
    assert.equal(r.conflict(proposal),id);
    for (const extra of [{verb:'command'},{dispatch_skipped:true},{status:['completed']}]) {
      now+=15000;
      await r.observeIdle(async()=>({...terminal,...extra}));
      assert.equal(r.conflict(proposal),id);
    }
    r.close();
  } finally {Date.now=real;}
});

test('original automatic read stops after release, and retirement still allows explicit proof',async()=>{
  const real=Date.now;
  let now=real();
  try {
    Date.now=()=>now;
    for (const automatic of [true,false]) {
      const {r,notices}=setup();
      r.receipt(move(id),{...pending,status:'accepted'});
      const calls:string[]=[];
      for (let i=0;i<6;i++) {
        now+=15000;
        await r.observeIdle(async key=>{calls.push(key);return automatic ? stopped : pending;});
      }
      assert.deepEqual(calls,Array(automatic ? 1 : 4).fill(id));
      assert.equal(notices[0].e.meta.stage,automatic ? 'walk_released' : 'reconcile');
      if (automatic) assert.match(await notices[0].e.render(),/未知.*不得重发/);
      else {
        assert.equal(r.conflict(proposal),id);
        r.receipt(read,stopped);
        assert.equal(await notices[0].e.render(),null);
      }
      assert.equal(r.conflict(proposal),undefined);
      assert.equal(r.conflict(move('same_target')),id);
      r.receipt(read,terminal);
      assert.equal(await notices[0].e.render(),null);
      r.close();
    }
  } finally {Date.now=real;}
});

test('an automatic read in flight cannot undo terminal results or release a departed attachment',async()=>{
  const real=Date.now;
  let now=real();
  try {
    Date.now=()=>now;
    for (const close of [false,true]) {
      const {r,notices}=setup();
      r.receipt(move(id),pending);
      now+=5000;
      const checking=r.observeIdle(async()=>stopped);
      if (close) r.close(); else r.receipt(read,terminal);
      await checking;
      assert.equal(notices.length,0);
      assert.equal(r.conflict(proposal),close ? id : undefined);
      assert.equal(r.conflict(move('same_target')),close ? id : undefined);
      r.close();
    }
  } finally {Date.now=real;}
});

test('tool lookup errors never settle the write or simulate rejection of its original ID',async()=>{
  const {r}=setup();
  const w:any=numen.create({cfg:{},timezone:'UTC'} as any);
  w.recovery=r;
  w.ready=true;
  const calls:string[]=[];
  let answer:object={error:'request_id_not_found'};
  w.child={stdin:{write(line:string) {
    const input=JSON.parse(line);
    calls.push(input.op);
    w.waiting.get(input.id)({id:input.id,...answer});
  }}};
  const invoke=(name:string,input:object)=>w.tools().find((t:any)=>t.name===name).handler(input,{role:'qa'});
  r.receipt(move(id),pending);
  for (const name of ['numen_result','numen_queue']) {
    const out=await invoke(name,{requestId:id});
    assert.equal(JSON.parse(out.text).status,'unknown');
    assert.equal(r.conflict(proposal),id);
  }
  answer={result:stopped};
  const lookup=await invoke('numen_result',{requestId:id});
  assert.deepEqual(JSON.parse(lookup.text),stopped);
  const duplicate=await invoke('numen_move',origin);
  assert.equal(JSON.parse(duplicate.text).original_request_id,id);
  assert.deepEqual(calls,['result','skill_status','result']);
  answer={result:terminal};
  await invoke('numen_result',{requestId:id});
  assert.equal(r.conflict(move('same_target')),undefined);
  answer={error:'invalid_request_id'};
  assert.equal(JSON.parse((await invoke('numen_move',origin)).text).status,'failed');
  assert.equal(r.conflict(proposal),undefined);
  r.close();
});
test('a new level never claims the old coordinates or inherits another seat',()=>{
  const {r}=setup();
  const other='minecraft:aincrad';
  const there=(dx:number)=>({...proposal,args:{...origin,dimension:other,x:origin.x+dx}});
  r.receipt(move(id),pending);
  r.receipt(read,{...stopped,walkOccupancy:{...proof,currentWorldKey:'not-a-key'}});
  assert.equal(r.conflict(there(9)),id);
  r.receipt(read,{...stopped,walkOccupancy:{...proof,currentWorldKey:other}});
  assert.equal(r.conflict(proposal),id); // previous level
  assert.equal(r.conflict(there(0)),id);
  assert.equal(r.conflict(there(-4)),id);
  assert.equal(r.conflict(there(-5)),undefined);
  assert.equal(r.conflict({...there(12),request_id:id}),id);
  assert.equal(r.conflict({...sequence,request_id:'another_sequence'}),id);
  r.bind('qa-body');
  assert.equal(r.conflict(there(-5)),id);
  r.close();
});

test('an idle sample across dungeon travel updates the live level without retrying or claiming the walk',async()=>{
  const real=Date.now;
  let now=real();
  try {
    Date.now=()=>now;
    const other='minecraft:aincrad';
    const there={...proposal,args:{...proposal.args,dimension:other}};
    const sample={bodyReady:true as const,worldKey:other,sampledAtMs:now-10001};
    const r=new NumenRecovery({pushDeferred(){}},async()=>({idle:true,idleWork:sample}));
    r.bind('qa-body');
    r.receipt(move(id),pending);
    r.receipt(read,stopped);
    r.attach();
    const reads:string[]=[];
    const readOnce=async(key:string)=>{reads.push(key);return stopped};
    now+=5000;
    await r.observeIdle(readOnce);
    assert.equal(r.conflict(there),id); // stale sample
    now+=5000;
    sample.sampledAtMs=now;
    await r.observeIdle(readOnce);
    assert.equal(r.conflict(there),undefined);
    assert.equal(r.conflict(proposal),id);
    assert.equal(r.conflict({...there,args:{...origin,dimension:other}}),id);
    assert.deepEqual(reads,[]);
    r.close();
  } finally {Date.now=real;}
});

test('a certified column permits only independent, single absolute walk-only waypoints',()=>{
  const {r}=setup();
  const step={skill:'goto',walkOnly:true,at:[-314,68,-2]};
  const go=(patch={})=>({...sequence,request_id:'new_path_1',steps:[{...step,...patch}]});
  r.receipt(move(id),pending);
  assert.equal(r.conflict(go()),id);
  const currentWorldKey='minecraft:aincrad';
  r.receipt(read,{...stopped,walkOccupancy:{...proof,currentWorldKey}});
  assert.equal(r.conflict(go()),undefined);
  assert.equal(r.conflict(go({dimension:currentWorldKey})),undefined);
  for (const patch of [{at:[origin.x+4,1,origin.z-4]},{at:[0,'~1',2]},{at:[1.2,2,3]},{walkOnly:false},
      {walkOnly:1},{room:{}},{radius:5},{viaLadder:{}},{dimension:origin.dimension},{dimension:null}]) {
    assert.equal(r.conflict(go(patch)),id);
  }
  assert.equal(r.conflict({...go(),steps:[step,step]}),id);
  assert.equal(r.conflict({...go(),request_id:id}),id);
  r.receipt(read,pending);
  assert.equal(r.conflict(go()),id);
  r.close();
});

test('include every proposed landing in the exclusion zone, never shrink an unresolved radius',async()=>{
  const {r}=setup();
  const go=(at:unknown,radius:unknown,more:object={})=>({op:'skill_submit',request_id:'test_radius_qa',
    steps:[{skill:'goto',walkOnly:true,at,radius,...more}]});
  const prior={...origin,x:-441,z:-393};
  const old=move(id);old.args=prior;
  r.receipt(old,pending);
  const independent=go([-490,67,-495],1);
  assert.equal(r.conflict(independent),id);
  r.receipt(read,{...stopped,walkOccupancy:{...proof,target:prior}});
  for(const at of [[-495,67,-499],[-490,67,-495],[-450,67,-400],[-500,67,-500],[-480,67,-480]]) {
    assert.equal(r.conflict(go(at,1)),undefined);
    assert.equal(r.conflict(go(at,2)),undefined);
  }
  for(let radius=1;radius<=4;radius++) {
    for(const sign of [-1,1]) {
      assert.equal(r.conflict(go([prior.x+sign*(radius+4),-25,prior.z],radius)),id);
      assert.equal(r.conflict(go([prior.x,90,prior.z+sign*(radius+5)],radius)),undefined);
    }
  }
  for(const a of [0,-1,5,NaN,'2',1.5,true,null,undefined]) assert.equal(r.conflict(go([0,1,2],a)),id);
  for(const extra of [{walkOnly:false},{dimension:'minecraft:aincrad'},{viaLadder:[0,1,2]},{room:{}}])
    assert.equal(r.conflict(go([0,1,2],2,extra)),id);
  assert.equal(r.conflict(go([-441,67,-393],1)),id);
  r.bind('qa-body');
  assert.equal(r.conflict(independent),id);
  r.close();
  const next=new NumenRecovery({pushDeferred(){}},async()=>({idle:true,
    idleWork:{bodyReady:true,worldKey:origin.dimension,sampledAtMs:Date.now()},
    releasedWaypoints:[{requestId:'test_radius_qa',at:[-490,67,-495],effects:'unknown',state:'released'}]}));
  next.bind('qa-body');
  next.submitted(independent);
  next.sequence({request_id:'test_radius_qa',status:'unknown',terminal:false},true);
  for(let i=0;i<6;i++) await next.observeIdle(async()=>pending);
  assert.equal(next.conflict(proposal),'test_radius_qa');
  next.close();
});

test('a late single-step walk may retire occupancy only from its own fresh bridge proof',async()=>{
  const clock=Date.now;
  let now=clock();
  try{
    Date.now=()=>now;
    const at=[origin.x,62,origin.z];
    const waypoint=(rid:string,patch:object={})=>({op:'skill_submit',request_id:rid,
      steps:[{skill:'goto',walkOnly:true,at:at.slice(),...patch}]});
    const one=waypoint(id);
    const next=waypoint('other_walk',{at:[at[0]+5,at[1],at[2]]});
    const proof={requestId:id,at,effects:'unknown',state:'released'};
    const idle=(items:object[],age=0)=>({idle:true,idleWork:{bodyReady:true,worldKey:origin.dimension,sampledAtMs:now-age},
      releasedWaypoints:items});
    const accepted={request_id:id,status:'accepted',terminal:false};
    const unknown={...accepted,status:'unknown'};
    for(const outcomeFirst of [false,true]){
      let gate:any=false;
      const r=new NumenRecovery({pushDeferred(){}},async()=>gate);
      r.bind('qa-body');
      r.submitted(one);
      if(!outcomeFirst) r.receipt(one,accepted);
      r.sequence({...unknown, ...idle([proof])},true);
      if(outcomeFirst) r.receipt(one,accepted);
      assert.equal(r.conflict(next),id);
      let reads=0;
      const sample=async()=>{now+=5000;await r.observeIdle(async req=>{reads++;assert.equal(req,id);return unknown;});};
      for(let i=0;i<80;i++) await sample();
      assert.equal(reads,4);
      for(const bad of [idle([]),idle([proof,proof]),idle([proof],10_001),idle([proof],-1),
        ...[{requestId:'other_one'},{radius:2},{at:[at[0],63,at[2]]},{effects:'ok'},{state:'running'}].map(p=>idle([{...proof,...p}]))]){
        gate=bad;
        await r.observeIdle(async()=>unknown);
        assert.equal(r.conflict(next),id);
      }
      gate=idle([proof]);
      await r.observeIdle(async()=>unknown);
      assert.equal(r.conflict(next),undefined);
      assert.equal(r.conflict(proposal),undefined);
      assert.equal(r.conflict({...next,request_id:id}),id);
      assert.equal(r.conflict(waypoint('new_walk',{at:[at[0]+9,62,at[2]],radius:4})),undefined);
      for(const extra of [{at:[at[0]+4,90,at[2]]},{walkOnly:false},{dimension:'minecraft:aincrad'},
                         {at:['~6',62,at[2]]}, {radius:0}, {radius:1,at:[at[0]+5,62,at[2]]}]) {
        assert.equal(r.conflict(waypoint('new_move',{at:[at[0]+9,62,at[2]],...extra})),id);
      }
      assert.equal(r.conflict({...next,steps:[...next.steps,...next.steps]}),id);
      assert.equal(reads,4);
      gate=idle([proof],10_001);
      await r.observeIdle(async()=>unknown);
      assert.equal(r.conflict(next),id);
      gate=idle([proof]);
      await r.observeIdle(async()=>unknown);
      assert.equal(r.conflict(next),undefined);
      r.bind('qa-body');
      assert.equal(r.conflict(next),id);
      r.close();
    }
  }finally{Date.now=clock;}
});

test('an inconclusive explicit read can only recheck once from fresh internal idle and matching history',async()=>{
  const other='minecraft:aincrad';
  const gate:any={idle:true,idleWork:{bodyReady:true,worldKey:other,sampledAtMs:Date.now()},recheckColumns:['different']};
  const r=new NumenRecovery({pushDeferred(){}},async()=>gate);
  r.bind('qa-body');
  r.receipt(move(id),pending);
  r.receipt(read,stopped);
  r.receipt({...read},pending);
  r.attach();
  const seen:string[]=[];
  const probe=async(key:string)=>{seen.push(key);return {...stopped,walkOccupancy:{...proof,currentWorldKey:other}};};
  await r.observeIdle(probe);
  assert.equal(r.conflict(proposal),id);
  gate.recheckColumns=[id];
  gate.idleWork.sampledAtMs=Date.now()-11000;
  await r.observeIdle(probe);
  assert.equal(r.conflict(proposal),id);
  assert.deepEqual(seen,[]);
  gate.idleWork.sampledAtMs=Date.now();
  await r.observeIdle(probe);
  await r.observeIdle(probe);
  assert.deepEqual(seen,[id]);
  assert.equal(r.conflict(proposal),id);
  assert.equal(r.conflict({...proposal,args:{...proposal.args,dimension:other}}),undefined);
  assert.equal(r.conflict(move('same_column')),id);
  r.close();
});

test('recheck hint does not grant progress, force polling or transfer across a rebind',async()=>{
  for (const rebind of [false,true]) {
    const gate={idle:true,idleWork:{bodyReady:true as const,worldKey:origin.dimension,sampledAtMs:Date.now()},recheckColumns:[id]};
    const r=new NumenRecovery({pushDeferred(){}},async()=>gate);
    r.bind('qa-body');
    r.receipt(move(id),pending);
    r.receipt(read,stopped);
    r.receipt({...read},pending);
    r.attach();
    const seen:string[]=[];
    for (let i=0;i<4;i++) await r.observeIdle(async key=>{
      seen.push(key);
      if (rebind) {r.bind('qa-body');return stopped;}
      return {...stopped,walkOccupancy:{...proof,requestId:'another-request'}};
    });
    assert.deepEqual(seen,[id]);
    assert.equal(r.conflict(proposal),id);
    r.close();
  }
});

test('a same-process radius hold needs its own fresh equal-radius bridge proof and both margins', async()=>{
  const clock=Date.now;
  let now=clock();
  const at=[origin.x,62,origin.z];
  const waypoint=(key:string,dx:number,radius?:number)=>({op:'skill_submit',request_id:key,
    steps:[{skill:'goto',walkOnly:true,at:[origin.x+dx,62,origin.z],dimension:origin.dimension,
      ...(radius===undefined?{}:{radius})}]});
  const old=waypoint(id,0,2);
  const free=waypoint('new_walk',9,2);
  const witness={requestId:id,at,radius:2,effects:'unknown',state:'released'};
  const gate=(items:object[],age=0)=>({idle:true,idleWork:{bodyReady:true,worldKey:origin.dimension,
    sampledAtMs:now-age},releasedWaypoints:items});
  let evidence:any=false;
  const r=new NumenRecovery({pushDeferred(){}},async()=>evidence);
  try {
    Date.now=()=>now;
    r.bind('qa-body');
    r.submitted(old);
    const unknown={request_id:id,status:'unknown',terminal:false};
    r.receipt(old,{...unknown,status:'accepted'});
    r.sequence({...unknown,...gate([witness])},true);
    let reads=0;
    for(let i=0;i<80;i++){
      now+=5000;
      await r.observeIdle(async req=>{reads++;assert.equal(req,id);return unknown;});
    }
    assert.equal(reads,4);
    for (const bad of [gate([]),gate([witness,witness]),gate([witness],10_001),
      ...[{radius:1},{radius:undefined},{radius:'2'},{radius:3},{requestId:'other_id'},
         {state:'running'},{effects:'completed'},{at:[origin.x+1,62,origin.z]}].map(p=>gate([{...witness,...p}]))]) {
      evidence=bad;
      await r.observeIdle(async()=>unknown);
      assert.equal(r.conflict(free),id);
    }
    evidence=gate([witness]);
    await r.observeIdle(async()=>unknown);
    assert.equal(r.conflict(free),undefined);
    assert.equal(r.conflict({...free,request_id:id}),id);
    for (const sign of [-1,1]) {
      for (const radius of [undefined,1,2,3,4]) {
        const edge=4+2+(radius??0);
        assert.equal(r.conflict(waypoint('new_walk',sign*edge,radius)),id);
        assert.equal(r.conflict(waypoint('new_walk',sign*(edge+1),radius)),undefined);
      }
      assert.equal(r.conflict(move('new_walk',sign*8)),id);
      assert.equal(r.conflict(move('new_walk',sign*9)),undefined);
    }
    r.bind('qa-body');
    assert.equal(r.conflict(free),id);
  }finally{r.close();Date.now=clock;}
});
