// Original client travel-poll regression vectors, rc.154 (77f36da), run directly
// against the shared declarations and implementation with the same digest.
import {test} from 'vitest';
import {createHash} from 'node:crypto';
import {createTurnPoll, ObservationDisclosure, type RunningTaskRead} from '../src/client/turn-poll.ts';
const {travelPoll, runningQueueSubscription, pendingEventKey, repeatReadKey, movingSummaryPoll,
  observationKey, runningTaskPoll} = createTurnPoll(s => createHash('sha256').update(s).digest('hex'));
import assert from 'node:assert/strict';
const q = { observedAt: 10000, hold: null, waiting: [], running: { id: 1, stepIndex: 0,
  pos: { x: 40, z: 0 }, travel: { dimension: 'custom', destination: [0,70,0] } } };
function poll(current: unknown, args = {}) {
  return travelPoll('r','mc_queue',args,{data:{protocol:'agent-mc/task-queue-read/v1',current}},()=>null,11000);
}
test('travel progress tracks remaining horizontal distance and separates job changes', () => {
  const first = poll(q)!;
  assert.equal(first.progress,-20);
  const next = poll({...q,running:{...q.running,pos:{x:35,z:0}}})!;
  assert.equal(next.key,first.key);
  assert.ok(next.progress>first.progress);
  assert.notEqual(poll({...q,waiting:[{id:4}]})?.key,first.key);
  assert.notEqual(poll({...q,running:{...q.running,id:3}})?.key,first.key);
  assert.notEqual(poll({...q,running:{...q.running,travel:{...q.running.travel,dimension:'other'}}})?.key,first.key);
});
test('no hint for stale, held, terminal, detailed or targeted queries', () => {
  for (const current of [null,{...q,observedAt:0},{...q,hold:'blocked'},{...q,running:null},
      {...q,running:{...q.running,pos:{x:1,z:1}}}]) assert.equal(poll(current),undefined);
  assert.equal(poll(q,{detail:'full'}),undefined);
  assert.equal(poll(q,{taskId:2}),undefined);
});
test('only repeated identical read evidence qualifies, never writes, changed facts or paging',()=>{
  const mem=(action:string,revision:number)=>travelPoll('r','mc_memory',{action},
    {meta:{gameMemory:{scopeKey:'s',entries:[{id:'e',revision}]}}},()=>q,11000);
  assert.ok(mem('search',1));
  assert.notEqual(mem('search',1)?.key,mem('search',2)?.key);
  assert.equal(mem('remember',1),undefined);
  const obs=(data:unknown)=>travelPoll('r','mc_observe',{}, {data},()=>q,11000);
  assert.ok(obs({changed:false}));
  assert.equal(obs({changed:true}),undefined);
  assert.equal(obs({changed:false,next_safe_read:{cursor:1}}),undefined);
});
test('counted work requires a strict native increase in one unfinished step',()=>{
  const sample=(done:number,total=3,extra:Record<string,unknown>={})=>({...q,running:{
    id:45,stepIndex:1,skill:'tunnel',count:{done,total},...extra}});
  const first=poll(sample(1))!;
  assert.equal(first.progress,1);
  assert.deepEqual(poll(sample(1,3,{pos:{x:900,z:1},elapsedMs:1234})),first);
  assert.deepEqual(poll(sample(2)),{...first,progress:2});
  assert.equal(poll(sample(0))!.progress,0);
  assert.notEqual(poll(sample(1,4))?.key,first.key);
  assert.notEqual(poll(sample(1,3,{stepIndex:2}))?.key,first.key);
  const collect=poll(sample(1,3,{skill:'collect'}))!;
  assert.equal(collect.progress,1);
  assert.notEqual(collect.key,first.key);
  for(const bad of [sample(-1),sample(0,0),sample(1.5),sample(3),sample(4),sample(1,Infinity),
    sample(1,3,{skill:'swim'}),{...sample(2),hold:'blocked'},{...sample(2),observedAt:0}])
    assert.equal(poll(bad),undefined);
  assert.equal(poll(sample(2),{detail:'full'}),undefined);
  assert.equal(poll(sample(2),{taskId:45}),undefined);
});

test('summary hints follow observed world, parameters and anchor, not field order or floating scene changes',()=>{
  const scope={scope:'s',world:'minecraft:world_new'};
  const data={status:'complete',query_anchor:[-871,62,388],visible:2};
  const key=repeatReadKey('r','mc_observe',{b:1,a:2},{data},scope)!;
  assert.equal(key.length,64);
  assert.equal(key,repeatReadKey('r','mc_observe',{a:2,b:1},{data:{...data,status:'reused',changed:false}},scope));
  assert.equal(key,repeatReadKey('r','mc_observe',{a:2,b:1,detail:'summary'},{data:{...data,visible:3,status:'throttled'}},scope));
  assert.notEqual(key,repeatReadKey('r','mc_observe',{a:3,b:1},{data},scope));
  assert.notEqual(key,repeatReadKey('r','mc_observe',{a:2,b:1},{data},{...scope,world:'other'}));
  assert.notEqual(key,repeatReadKey('r','mc_observe',{a:2,b:1},{data:{...data,query_anchor:[1,2,3]}},scope));
  for(const extra of [{next_safe_read:{}},{detail:'full'},{next_cursor:'a'},{status:'invalid_arguments'},
    {query_anchor:null},{query_anchor:[0,1]},{query_anchor:[1,2,NaN]}])
    assert.equal(repeatReadKey('r','mc_observe',{},{data:{...data,...extra}},scope),undefined);
  assert.equal(repeatReadKey('r','mc_observe',{cursor:'c'},{data},scope),undefined);
  assert.equal(repeatReadKey('r','mc_observe',{},{data,failed:true},scope),undefined);
  assert.equal(repeatReadKey('r','mc_observe',{},{data},{scope:'s'}),undefined);
});
test('only a live asynchronous review carries a duplicate pending event key',()=>{
  const a={jobId:'same',kind:'view',status:'accepted',acceptedAt:'2026-01-01T00:00:00Z'};
  const key=pendingEventKey('r','mc_review_view',{meta:{analysis:a}})!;
  assert.equal(key.length,64);
  assert.equal(key,pendingEventKey('r','mc_review_view',{meta:{analysis:{...a,status:'running'}}}));
  assert.notEqual(key,pendingEventKey('other','mc_review_view',{meta:{analysis:a}}));
  for(const extra of [{kind:'battle'},{status:'completed'},{endedAt:'now'},{jobId:''},{acceptedAt:null}])
    assert.equal(pendingEventKey('r','mc_review_view',{meta:{analysis:{...a,...extra}}}),undefined);
  assert.equal(pendingEventKey('r','mc_review_view',{meta:{submapReused:a}}),undefined);
  assert.equal(pendingEventKey('r','mc_review_view',{failed:true,meta:{analysis:a}}),undefined);
  assert.equal(pendingEventKey('r','mc_analyze',{meta:{analysis:a}}),undefined);
});

test('ordinary moving summaries compare confirmed travel progress without anchoring the key to each feet cell',()=>{
  function sample(z:number) {
    const travel={dimension:'custom',destination:[-684,61,435]};
    const running={id:146,stepIndex:0,skill:'goto',pos:{x:-684,y:61,z},travel};
    const route={generation:1,positionEpoch:1,risks:[] as string[],fighting:false,environment:null,windowOpen:false,
      cursorOccupied:false,hold:null,speedBlocksPerSec:4,task:{id:146}};
    return {reply:{data:{mode:'summary',detail:'summary',status:'partial',changed:true,query_anchor:[-684,61,z],
      readout:{worldKey:'custom',scanComplete:true,remainingCount:0,unknownCount:z%13},footing:{kind:'support',grounded:true}}},
      facts:{world:{key:'custom'},liveQueue:{observedAt:1000,running,hold:null,waiting:[]},
        decision:{sampledAtMs:1000,state:{connection:{ready:true},constraints:{body:null},danger:{hostileCount:0,water:false},health:21,food:20}},
        decisionStability:{sampledAtMs:1000,route}}};
  }
  const read=(s:ReturnType<typeof sample>,args:Record<string,unknown>={mode:'summary'})=>
    movingSummaryPoll('run',args,s.reply,s.facts,1100);
  const disclosure=new ObservationDisclosure();
  const verified=(s:ReturnType<typeof sample>, step=0, at=1100, args={})=>disclosure.reviewRead(
    disclosure.epoch,'world',3,'mc_observe',args,
    {data:{...s.reply.data,summaryPoll:'advancing_travel',travelSample:{task:146,step}}},s.facts,false,at);
  assert.equal(verified(sample(460)),'yield');
  assert.equal(verified(sample(460),1),'normal');
  assert.equal(verified(sample(460),0,9800),'normal');
  assert.equal(verified(sample(460),0,1100,{cursor:'next'}),'normal');
  for (const change of [(s:any)=>s.facts.decision.state.food=5,(s:any)=>s.facts.decision.state.danger.hostileCount++,
    (s:any)=>s.facts.decisionStability.route.journeyReason='cue',(s:any)=>s.facts.liveQueue.running.id++,
    (s:any)=>s.reply.data.readout.remainingCount=3,(s:any)=>s.reply.data.next_safe_read={}]) {
    const unsafe=sample(460); change(unsafe); assert.equal(verified(unsafe),'normal');
  }
  const first=read(sample(460))!;
  assert.equal(first.key.length,64);
  for(const z of [457,455,453,451,449,447,445,443]){
    const s=sample(z), original=structuredClone(s), next=read(s)!;
    assert.equal(next.key,first.key);
    assert.ok(next.progress>first.progress);
    assert.deepEqual(s,original);
  }
  assert.deepEqual(read(sample(460),{}),first);
  assert.ok(read(sample(462))!.progress<first.progress);
  assert.equal(read(sample(439)),undefined);
  for(const args of [{detail:'full'},{mode:'rays'},{at:[0,0,0]},{cursor:'c'},{radius:2}])assert.equal(read(sample(460),args),undefined);
  for(const patch of [{risks:['low-health']},{fighting:true},{environment:'rescue'},{hold:'blocked'},{speedBlocksPerSec:0},
    {task:null},{journeyReason:'cue'},{windowOpen:true},{cursorOccupied:true}]){
    const s=sample(460);Object.assign(s.facts.decisionStability.route,patch);assert.equal(read(s),undefined);
  }
  for(const patch of [{next_safe_read:{}},{next_cursor:'c'},{status:'blocked'},{query_anchor:[3,2,1]},{footing:null}]){
    const s=sample(460);Object.assign(s.reply.data,patch);assert.equal(read(s),undefined);
  }
  const stale=sample(460);stale.facts.decision.sampledAtMs=-5000;assert.equal(read(stale),undefined);
  const other=sample(460);other.facts.world.key='other';assert.equal(read(other),undefined);
  const danger=sample(460);danger.facts.decision.state.danger.hostileCount=1;assert.equal(read(danger),undefined);
});


test('only fresh matching ongoing queue samples can wait for a task event',()=>{
  const s={scope:'a',realm:'1',world:'w'};
  const active={id:9,skill:'take',stepIndex:0,count:{done:0,total:2}};
  const q={observedAt:4000,waiting:[],running:active};
  const d={protocol:'agent-mc/task-queue-read/v1',requestedId:null,current:q,last:null};
  const key=runningQueueSubscription('r',s,{},d,5000);
  assert.ok(key);
  const changed=(r:object)=>runningQueueSubscription('r',s,{}, {...d,current:{...q,running:{...active,...r}}},5000);
  assert.equal(changed({pos:{x:1},elapsedMs:10,taskElapsedMs:44}),key);
  for(const change of [{id:10},{stepIndex:1},{count:{done:1,total:2}}])assert.notEqual(changed(change),key);
  assert.notEqual(runningQueueSubscription('r',{...s,realm:'2'},{},d,5000),key);
  for(const args of [{taskId:9},{detail:'full'}])assert.equal(runningQueueSubscription('r',s,args,d,5000),undefined);
  for(const change of [{running:null},{hold:'paused'},{observedAt:-1000}])
    assert.equal(runningQueueSubscription('r',s,{},{...d,current:{...q,...change}},5000),undefined);
});
test('alternating scans retire only on confirmed repeats, never on fresh reads, pages or changed anchors',()=>{
  const sample={query_anchor:[1,2,3],changed:false,status:'unchanged'};
  const g=new ObservationDisclosure();
  const scans=()=>{for(let i=0;i<7;i++)assert.equal(g.record(g.epoch,'a',{mode:i%2?'rays':'sites'},
    i===4?sample:{...sample,status:'partial',changed:true},1000+i),false)};
  scans();
  assert.equal(g.record(g.epoch,'a',{},sample,1008),true);
  assert.equal(g.available(26007),false);
  assert.equal(g.available(26008),true);
  g.reset();
  for (const fresh of [{changed:true},{query_anchor:[2,3,4]},{next_safe_read:{}},{readout:{continuationAvailable:true}}]){
    scans();assert.equal(g.record(g.epoch,'a',{},{...sample,...fresh},1008),false);g.reset();
  }
  for(const args of [{cursor:'c'},{detail:'full'},{format:'dense'}]){
    scans();assert.equal(g.record(g.epoch,'a',args,sample,1008),false);g.reset();
  }
  scans();
  assert.equal(g.record(g.epoch,'b',{},sample,1008),false);
  const previous=g.epoch;
  g.reset();scans();
  assert.equal(g.record(previous,'a',{},sample,1008),false);
  assert.equal(g.record(g.epoch,'a',{},sample,50000),false);
});

const active: RunningTaskRead = {
  run:'a', scope:{scope:'body', world:'minecraft:overworld'}, emitsTerminalEvent:true,
  observedAt:5000, id:'operation-a', stepIndex:0, skill:'goto', context:{radius:1},
  travel:{destination:[0,70,0]},
};
test('other bodies share observation keys and the original distance buckets',()=>{
  const anchor=[5,6,7], params={purpose:'ground', detail:'summary'};
  const scope={scope:'body',world:'overworld'};
  assert.equal(observationKey('r',scope,params,anchor),
    repeatReadKey('r','mc_observe',params,{data:{query_anchor:anchor,status:'complete'}},scope));
  const sample=(x:number)=>runningTaskPoll({...active,travel:{destination:[0,70,0],position:{x,z:0}}},5001);
  const first=sample(40)?.backgroundPoll;
  assert.ok(first);
  for(const x of [42,40,39,38,32,8]){
    assert.equal(sample(x)?.backgroundPoll?.key, first.key);
    assert.equal(sample(x)?.backgroundPoll?.progress,poll({...q,running:{...q.running,pos:{x,z:0}}})?.progress);
    assert.ok(!sample(x)?.pendingEventKey);
  }
  assert.ok(!sample(7)?.backgroundPoll);
  assert.equal(sample(NaN),undefined);
});

test('pending work cannot be subscribed without a fresh correlated event source',()=>{
  const read=(extra:Partial<RunningTaskRead>)=>runningTaskPoll({...active,...extra},5001);
  const subscription=read({})?.pendingEventKey;
  assert.equal(subscription?.length,64);
  assert.equal(read({observedAt:4999})?.pendingEventKey,subscription);
  for(const other of [{id:'other'},{stepIndex:1},{context:{radius:2}},{skill:'swim'},
    {travel:{destination:[0,71,0]}},{scope:{...active.scope,world:'minecraft:the_end'}},{run:'b'}])
    assert.notEqual(read(other)?.pendingEventKey,subscription);
  for(const missing of [{emitsTerminalEvent:false},{id:''},{stepIndex:-1},{run:''},
    {observedAt:0},{observedAt:6002},{scope:{scope:'b'}},{travel:{destination:[1,NaN]}}])
    assert.equal(read(missing),undefined);
});

test('a combat burst rotates only the next brief disclosure, without claiming unchanged results',()=>{
  const g=new ObservationDisclosure();
  const sample={summaryPoll:'active_combat',query_anchor:[1,2,3],status:'complete',mode:'summary',changed:true};
  const take=(patch={},args={mode:'summary'})=>g.record(g.epoch,'s',args,{...sample,...patch},5000);
  assert.equal(take(),false);
  assert.equal(g.available(6100),false);
  assert.equal(g.available(6500),true);
  g.reset();
  for(const patch of [{next_safe_read:{}},{readout:{continuationAvailable:true}},{summaryPoll:null},{status:'blocked'}]){
    take(patch);assert.equal(g.available(5100),true);
  }
  take({},{mode:'sites'});assert.equal(g.available(5100),true);
  take();g.reset();assert.equal(g.available(5001),true);
});

test('a fresh combat fan is never a stale read; pages and entity hits stay available',()=>{
  const g=new ObservationDisclosure();
  const args={mode:'rays',rays:[[0,0,8],[-90,0,8],[90,0,8]]};
  const sample={summaryPoll:'active_combat',query_anchor:[1,2,3],status:'complete',mode:'rays',changed:true,
    summary:{entityHits:0,unknownRays:0}};
  assert.equal(g.record(g.epoch,'s',args,sample,5000),false);
  assert.equal(g.available(6100),false);
  assert.equal(g.available(6500),true);
  for(const patch of [{next_safe_read:{}},{readout:{continuationAvailable:true}},{summaryPoll:null},
    {summary:{entityHits:1,unknownRays:0}},{status:'partial'},{summary:{entityHits:0,unknownRays:1}}]) {
    g.reset();
    assert.equal(g.record(g.epoch,'s',args,{...sample,...patch},6000),false);
    assert.equal(g.available(6050),true);
  }
});

test('two short-window repeat observations retire discovery, while a fresh result, new page or scope still wins',()=>{
  const g=new ObservationDisclosure(),a={mode:'rays'},s={...a,query_anchor:[0,1,2],changed:true,status:'complete',summaryPoll:'same_ray_hits'};
  assert.equal(g.record(g.epoch,'a',a,s,1500),false);
  assert.equal(g.record(g.epoch,'a',a,s,9000),true);
  assert.equal(g.available(9100),false);
  assert.equal(g.record(g.epoch,'a',a,{...s,summaryPoll:undefined},9200),false);
  assert.equal(g.available(9201),true);
  for(const change of [{next_safe_read:{}},{status:'partial'},{query_anchor:[1,1,2]}]){
    g.reset();
    assert.equal(g.record(g.epoch,'a',a,s,10000),false);
    assert.equal(g.record(g.epoch,'a',a,{...s,...change},11000),false);
  }
  g.reset();
  assert.equal(g.record(g.epoch,'a',a,s,1000),false);
  assert.equal(g.record(g.epoch,'a',a,s,11000),false);
  assert.equal(g.record(g.epoch,'b',a,s,11001),false);
});

test('verified site permutations can yield once even if unknown neighbours keep the sample partial', () => {
  const g = new ObservationDisclosure(), args={mode:'sites',sites:[[0,1,2]]};
  const sample = {mode:'sites',query_anchor:[0,1,2],status:'partial',changed:true,
    summaryPoll:'same_site_samples',readout:{scanComplete:true}};
  const take=(t:number,patch={})=>g.record(g.epoch,'a',args,{...sample,...patch},t);
  assert.equal(take(1),false);
  assert.equal(take(100),true);
  assert.equal(g.available(101),false);
  assert.equal(take(102,{summaryPoll:null}),false);
  assert.equal(g.available(102),true);
  for (const patch of [{readout:{scanComplete:false}},{next_safe_read:args},{readout:{scanComplete:true,continuationAvailable:true}}]) {
    g.reset();
    assert.equal(take(110),false);
    assert.equal(take(111,patch),false);
    assert.equal(g.available(112),true);
  }
});

test('in-flight repeat calls do not reopen a retired menu or renew its lease',()=>{
  const g=new ObservationDisclosure(),args={mode:'sites',sites:[[0,1,2]]};
  const sample={mode:'sites',query_anchor:[0,1,2],status:'partial',changed:true,
    summaryPoll:'same_site_samples',readout:{scanComplete:true}};
  const take=(t:number,patch={})=>g.record(g.epoch,'a',args,{...sample,...patch},t);
  assert.equal(take(100),false);
  assert.equal(take(200),true);
  assert.equal(take(6000),true);
  assert.equal(g.available(25199),false);
  assert.equal(g.available(25200),true);
  assert.equal(take(26000),false);
  assert.equal(take(26100),true);
  assert.equal(take(26200,{next_safe_read:args}),false);
  assert.equal(g.available(26300),true);
});

const rested = (at=1000) => ({
  liveQueue:{observedAt:at, running:null, waiting:[], hold:null},
  readiness:{at, gates:[]}, performanceActivity:{observedAt:at,mode:'idle'},
});
const repeatHere={mode:'summary',query_anchor:[3,70,-1],status:'unchanged',changed:false};

test('idle repeated summaries offer a different tool exactly once without reopening observation',()=>{
  const g=new ObservationDisclosure();
  const take=(now:number, sample:unknown=repeatHere)=>g.recordForTurn(g.epoch,'r',{mode:'summary'},sample,rested(now),now);
  assert.equal(take(1000),'normal');
  assert.equal(take(1100,{...repeatHere,status:'reused'}),'alternative');
  assert.equal(g.available(1101),false);
  assert.equal(take(1101),'yield');
  assert.equal(take(24999),'yield');
  assert.equal(g.available(26100),true);
  assert.equal(take(29000,{...repeatHere,status:'complete',changed:true}),'normal');
  assert.equal(g.available(29001),true);
});

test('immediate verified reuse after a complete idle baseline offers one decision without a long cooldown',()=>{
  const g=new ObservationDisclosure();
  const args={mode:'summary'};
  const baseline={...repeatHere,status:'complete',changed:true};
  assert.equal(g.recordForTurn(g.epoch,'r',args,baseline,undefined,1000),'normal');
  assert.equal(g.recordForTurn(g.epoch,'r',args,repeatHere,rested(2000),2000),'alternative');
  assert.equal(g.available(2001),false);
  assert.equal(g.available(5000),true);
  g.reset();
  assert.equal(g.recordForTurn(g.epoch,'r',args,baseline,undefined,6000),'normal');
  assert.equal(g.recordForTurn(g.epoch,'r',args,repeatHere,rested(7000),7000),'alternative');
  g.reset();
  assert.equal(g.available(7001),true);
});

test('one repeat never rotates on active work, hazards, paging, changed samples, stale or mismatched facts',()=>{
  const baseline={...repeatHere,status:'complete',changed:true};
  const idle=rested(2000);
  const take=(base:object=baseline,sample:object=repeatHere,facts:unknown=idle,at=2000,scope='r')=>{
    const g=new ObservationDisclosure();
    g.recordForTurn(g.epoch,'r',{},base,undefined,1000);
    assert.equal(g.recordForTurn(g.epoch,scope,{},sample,facts,at),'normal');
    assert.equal(g.available(at+1),true);
  };
  for(const patch of [{submerged:true},{engaging:true},{escaping:true},{meal:true},{commandBusy:true},{windowId:1}])
    take(baseline,repeatHere,{...idle,readiness:{...idle.readiness,...patch}});
  for(const patch of [{running:{id:1}},{waiting:[{}]},{hold:'cast'}])
    take(baseline,repeatHere,{...idle,liveQueue:{...idle.liveQueue,...patch}});
  take(baseline,repeatHere,rested(7001),7001);
  take(baseline,repeatHere,rested(-1000));
  take(baseline,repeatHere,null);
  take(baseline,repeatHere,idle,2000,'r2');
  take(baseline,{...repeatHere,query_anchor:[3,70,0]});
  take(baseline,baseline);
  take(baseline,{...repeatHere,next_cursor:'more'});
  take({...baseline,status:'partial'});
  take({...baseline,readout:{scanComplete:false}});
  take({...baseline,next_safe_read:{}});
});

test('a hold, motion, stale snapshots and a live owner never get the optional decision',()=>{
  const idle=rested(),f=(patch:object)=>({...idle,...patch});
  for(const facts of [null,{},rested(-1200),rested(2300),
    ...[{running:{id:1}},{waiting:[{id:2}]},{hold:'combat'},{observedAt:0}].map(p=>f({liveQueue:{...idle.liveQueue,...p}})),
    ...[{windowId:0},{escaping:true},{commandBusy:true},{at:0}].map(p=>f({readiness:{...idle.readiness,...p}})),
    f({performanceActivity:undefined}),f({performanceActivity:{mode:'idle',observedAt:0}}),
    ...['busy','travel'].map(mode=>f({performanceActivity:{mode,observedAt:1000}}))]){
    const g=new ObservationDisclosure();
    assert.equal(g.recordForTurn(g.epoch,'r',{},repeatHere,idle,1000),'normal');
    assert.equal(g.recordForTurn(g.epoch,'r',{},repeatHere,facts,2100),'yield',JSON.stringify(facts));
    assert.equal(g.recordForTurn(g.epoch,'r',{},repeatHere,rested(2101),2101),'yield');
  }
});

test('the alternative only applies to a successful plain summary in the same epoch and scope',()=>{
  const f=rested(), g=new ObservationDisclosure();
  for (const [args,sample] of [
    [{mode:'sites'},{...repeatHere,mode:'sites'}],
    [{mode:'summary',extra:true},repeatHere],
    [{},{...repeatHere,status:'throttled'}],
    [{},{...repeatHere,summaryPoll:'active_combat'}],
  ] as const){
    g.reset();
    assert.equal(g.recordForTurn(g.epoch,'r',{},repeatHere,f,1000),'normal');
    assert.equal(g.recordForTurn(g.epoch,'r',args,sample,f,1100),'yield');
  }
  g.reset();
  const previous=g.epoch;
  assert.equal(g.recordForTurn(previous,'r',{},repeatHere,f,1200),'normal');
  assert.equal(g.recordForTurn(previous,'another',{},repeatHere,f,1300),'normal');
  g.reset();
  assert.equal(g.recordForTurn(previous,'another',{},repeatHere,f,1400),'normal');
  assert.equal(g.recordForTurn(g.epoch,'another',{},repeatHere,f,1500),'normal');
  assert.equal(g.recordForTurn(g.epoch,'another',{}, {...repeatHere,next_safe_read:{}},f,1600),'normal');
  assert.equal(g.available(1601),true);
});

test('mixed reads count once per decision wave; fresh, paged, delayed and intervening writes never retire a turn',()=>{
  const g=new ObservationDisclosure(), facts={liveQueue:{running:null,hold:null,waiting:[],observedAt:100},readiness:{at:100}};
  const data={mode:'summary',status:'reused',changed:false,query_anchor:[0,1,2]};
  const review=(r:number,tool='mc_observe',args={},out:unknown=data,scope='id',epoch=g.epoch)=>
    g.reviewRead(epoch,scope,r,tool,args,{data:out},facts,true,100);
  const warm=()=>{
    g.finishEvidence();
    for(let i=0;i<8;i++) assert.equal(review(1),'normal');
    assert.equal(review(2,'mc_bag'),'normal');
    assert.equal(review(3,'mc_goal'),'normal');
    assert.equal(review(4,'mc_knowledge'),'decide');
    assert.equal(review(4,'mc_options'),'normal');
    assert.equal(review(5,'mc_options'),'normal');
  };
  warm();assert.equal(review(6),'yield');
  for(const args of [{cursor:'next'},{detail:'full'},{format:'dense'}]) {
    warm();assert.equal(review(6,'mc_observe',args),'normal');
  }
  for(const other of [{...data,changed:true},{...data,next_safe_read:{}},{...data,query_anchor:[4,1,2]}]) {
    warm(); assert.equal(review(6,'mc_observe',{},other),'normal');
  }
  for(const tool of ['mc_goal','mc_command','mc_memory','mc_do','mc_chat']){
    warm();assert.equal(review(6,tool,{revise:{}}),'normal');
    assert.equal(review(7),'normal');
  }
  warm();assert.equal(review(6,'mc_observe',{},data,'new'),'normal');
  warm();const first=g.epoch;g.reset();assert.equal(review(6,'mc_observe',{},data,'id',first),'normal');
});

test('goal reads retain complete fresh results, and only identical safe polls in the same turn can yield',()=>{
  const menu=new ObservationDisclosure();
  const q={running:{id:9,stepIndex:0,skill:'goto'},observedAt:200,waiting:[],hold:null};
  const data={goalMaterials:[{item:'bone',carried:16,required:32}], heldInventory:[
    {slot:2,step:1,item:'feather',carried:1,required:12,missing:11},
    {slot:'stray',step:1,item:'bone',carried:5,required:8},
    {slot:2,step:2,item:'invalid!',carried:1,required:10},
    {slot:2,step:3,item:'arrow',carried:45,required:59,missing:14},
  ]};
  const run=(r:number,text='v1',options:Record<string,unknown>={},scope='world',info:unknown=data,at=200)=>{
    const facts={liveQueue:q, readiness:{at:200,...options}};
    const receipt={text,data:info};
    menu.reviewRead(menu.epoch,scope,r,'mc_goal',{},receipt,facts,false,at);
    return menu.goalReadback(menu.epoch,scope,r,{},receipt,facts,s=>s,at);
  };
  assert.equal(run(1),undefined);
  assert.equal(run(1),undefined);
  const next=run(2);
  assert.match(next!.text,/bone 16\/32/u);
  assert.match(next!.text,/#2 feather 1\/12、#2 arrow 45\/59/u);
  assert.doesNotMatch(next!.text,/stray|invalid!|5\/8/u);
  assert.equal(next?.terminalNoRetry,undefined);
  assert.equal(run(3)?.terminalNoRetry,true);
  assert.equal(run(4,'v1',{},'world',{goalMaterials:[{item:'bone',carried:17,required:32}]}),undefined);
  assert.equal(run(5),undefined);
  assert.equal(run(6,'v2'),undefined);
  assert.equal(run(7,'v2',{},'another'),undefined);
  assert.equal(run(8,'v2',{engaging:true},'another'),undefined);
  assert.equal(run(9,'v2',{},'another'),undefined);
  menu.finishEvidence();
  assert.equal(run(10,'v2',{},'another'),undefined);
  assert.equal(run(11,'v2',{},'another',data,10000),undefined);
  assert.equal(run(12),undefined);
  q.running.id=10;
  assert.equal(run(13),undefined);
  menu.reviewRead(menu.epoch,'world',14,'mc_goal',{done:1},{failed:true},{},false,200);
  assert.equal(run(15),undefined);
  assert.equal(menu.goalReadback(menu.epoch,'world',15,{done:1},{text:'v1',data},{},s=>s,200),undefined);
  assert.deepEqual(data.goalMaterials[0],{item:'bone',carried:16,required:32});
});
test('safe idle repeated goal polls leave room to act but do not burn the full twelve rounds',()=>{
  const menu=new ObservationDisclosure(), facts={liveQueue:{running:null,observedAt:200,waiting:[],hold:null},readiness:{at:200}};
  for (let round=1;round<=6;round++){
    menu.reviewRead(menu.epoch,'world',round,'mc_goal',{},{},facts,false,200);
    const reply=menu.goalReadback(menu.epoch,'world',round,{},{text:'v1'},facts,s=>s,200);
    assert.equal(reply?.terminalNoRetry,round===6?true:undefined);
  }
});

test('full reads can suggest a decision, but only unchanged complete live scans yield',()=>{
  const g=new ObservationDisclosure();
  const facts={liveQueue:{running:null,hold:null,waiting:[],observedAt:200},readiness:{at:200}};
  const proof={protocol:'agent-mc-spatial-read/v1',historical:false,scanComplete:true,continuationAvailable:false,
    worldKey:'example:one',revision:'a'.repeat(64),selection:'b'.repeat(64)};
  const read=(r:number,patch={},args={},more={},f:unknown=facts)=>g.reviewRead(g.epoch,'s',r,'mc_observe',
    {mode:'voxels',detail:'full',...args},{data:{readout:{...proof,...patch},...more}},f,false,200+r);
  for(let i=1;i<=5;i++)assert.equal(read(i),i===4?'decide':'normal');
  assert.equal(read(6),'yield');
  assert.equal(read(7,{revision:'c'.repeat(64)}),'normal');
  assert.equal(read(8),'decide');
  assert.equal(read(9,{worldKey:'example:two'}),'normal');
  for(let i=10;i<=14;i++)assert.equal(read(i,{}, {}, {next_safe_read:{cursor:'next'}}),'normal');
  assert.equal(read(15,{}, {cursor:'next'}),'normal');
  assert.equal(read(16),'normal');
  let wave=17;
  for(const patch of [{historical:true},{worldKey:null},{continuationAvailable:true},{scanComplete:false},{revision:null}])
    for(let i=0;i<7;i++)assert.notEqual(read(wave++,patch),'yield');
  for(let r=wave;r<wave+7;r++)assert.notEqual(read(r,{}, {}, {},{...facts,readiness:{at:200,engaging:true}}),'yield');
});

test('vertical progress uses only a precise goal and a measured height, avoiding progress on metric changes',()=>{
  const climb=(y:number|undefined,destination=[0,70,0],x=1)=>poll({...q,running:{
    ...q.running,travel:{dimension:'custom',destination},pos:{x,y,z:0}
  }});
  const base=climb(50)!, next=climb(53)!;
  assert.ok(base && next && base.key===next.key && next.progress>base.progress);
  assert.ok(climb(51)!.progress<=next.progress);
  assert.equal(climb(undefined),undefined);
  assert.equal(climb(52,[0,0]),undefined);
  assert.equal(climb(69),undefined);
  assert.equal(climb(NaN,undefined,20),undefined);
  assert.notEqual(climb(undefined,undefined,20)!.key,climb(52,undefined,20)!.key);
});

test('interleaved live survey views must both repeat, with no intervening changes, before yielding',()=>{
  const sample=(change:number,unsafe=false)=>{
    const g=new ObservationDisclosure();
    const facts={liveQueue:{running:null,hold:null,waiting:[],observedAt:200},readiness:{at:200}};
    const out:string[]=[];
    for(let round=1;round<=6;round++){
      const mode=round%2?'voxels':'sites',selection=(round%2?'a':'b').repeat(64);
      const readout={protocol:'agent-mc-spatial-read/v1',historical:false,scanComplete:true,continuationAvailable:false,
        worldKey:'example:mine',selection,revision:(round===change?'f':'c').repeat(64)};
      const f=unsafe && round===5?{...facts,readiness:{at:200,submerged:true}}:facts;
      out.push(g.reviewRead(g.epoch,'same',round,'mc_observe',{mode,detail:'full'},{data:{readout}},f,false,205+round));
    }
    return out;
  };
  assert.deepEqual(sample(0),['normal','normal','normal','decide','normal','yield']);
  for(const r of [3,4,5,6]) assert.equal(sample(r).includes('yield'),false);
  assert.equal(sample(0,true).includes('yield'),false);
});

test('a repeated full terrain fan yields only as the same safe journey actually advances',()=>{
  const run=(override?:(s:any)=>void)=>{
    const g=new ObservationDisclosure();
    const reads=[54,52,51,48].map((z,i)=>{
      const rays=[[0,0,16],[0,90,12],[0,-90,12]];
      const travel={dimension:'overworld',destination:[0,62,0]};
      const running={id:33,stepIndex:0,skill:'goto',pos:{x:0,y:62,z},travel};
      const route={generation:1,positionEpoch:1,risks:[],fighting:false,environment:null,windowOpen:false,
        cursorOccupied:false,hold:null,speedBlocksPerSec:4,task:{id:33}};
      const data={kind:'rays',complete:true,status:'complete',frame:{feet:[0,62,z]},
        unreadEntityIds:[],rays:rays.map(()=>({first:'block'})),
        readout:{worldKey:'overworld',scanComplete:true,remainingCount:0,historical:false,continuationAvailable:false},
        focus:{footing:{kind:'support',grounded:true}}};
      const facts={world:{key:'overworld'},liveQueue:{observedAt:1000,running,hold:null,waiting:[]},
        decision:{sampledAtMs:1000,state:{connection:{ready:true},constraints:{body:null},danger:{hostileCount:0,water:false},health:20,food:19}},
        decisionStability:{sampledAtMs:1000,route}};
      const args={mode:'rays',detail:'full',rays};
      if(i===3)override?.({running,data,facts,args,route});
      return g.reviewRead(g.epoch,'scope',i+1,'mc_observe',args,{data},facts,false,1000+i*500);
    });
    return reads.at(-1);
  };
  assert.equal(run(),'yield');
  for(const patch of [(s:any)=>s.running.id++, (s:any)=>s.data.rays[1].first='unknown',
    (s:any)=>s.data.unreadEntityIds.push(4),(s:any)=>s.data.next_safe_read={cursor:'later'},
    (s:any)=>s.data.focus.footing.grounded=false,(s:any)=>s.route.journeyReason='cue',
    (s:any)=>s.args.rays[0][0]=90,(s:any)=>s.route.positionEpoch++,(s:any)=>s.facts.decision.state.health--,
    (s:any)=>s.facts.decision.state.danger.hostileCount++, (s:any)=>s.route.risks.push('lava'),
    (s:any)=>s.running.pos.z=50,(s:any)=>s.data.frame.feet[1]=33,(s:any)=>s.running.travel.destination=[12,62,1]])assert.notEqual(run(patch),'yield');
});

test('yield identical read-only completions only across safe consecutive rounds',()=>{
  const menu=new ObservationDisclosure();
  const ask=(r:number,revision='a',action='suggest',world='w',danger=false,failed=false)=>menu.reviewRead(
    menu.epoch,world,r,'mc_command',{action,command:'/help x'},
    {failed,data:{protocol:'agent-mc-command-suggestion/v1',executes:false,revision:revision.repeat(64)}},
    {liveQueue:{running:null,waiting:[],observedAt:100},readiness:{at:100,engaging:danger}},false,100+r);
  assert.deepEqual([ask(1),ask(2),ask(3)],['normal','decide','yield']);
  assert.equal(ask(4,'b'),'normal');
  assert.equal(ask(5,'b','run'),'normal');
  assert.equal(ask(6,'b'),'normal');
  assert.equal(ask(7,'b','suggest','other'),'normal');
  assert.equal(ask(8,'b','suggest','other',true),'normal');
  assert.equal(ask(9,'b','suggest','other'),'normal');
  assert.equal(ask(10,'b','suggest','other',false,true),'normal');
  assert.equal(ask(11,'b','suggest','other'),'normal');
  assert.equal(ask(11,'b','suggest','other'),'normal');
});

test('a completed full page of blind sites is a repeatable read scope, never a declaration of empty blocks',()=>{
  const scope={scope:'session',world:'custom'}, at=[1,70,0], args={mode:'sites',detail:'full',sites:[at]};
  const data={kind:'sites',source:'client-visible-world',status:'partial',world:{key:'custom'},frame:{feet:[40,72,0]},
    coverage:{requestedSites:1,unknownTargets:1,observedTargets:0,remainingCount:0},sites:[{at,target:null}]};
  const read=(extra={},request={})=>repeatReadKey('r','mc_observe',{...args,...request},{data:{...data,...extra}},scope);
  const key=read();
  assert.ok(key);
  assert.equal(key,read({observedAt:'different'}));
  assert.notEqual(key,read({frame:{feet:[41,72,0]}}));
  for(const extra of [{status:'complete'},{sites:[]},{sites:[{at,target:{block:'air'}}]},{sites:[{at:[0,0,0],target:null}]},
    {world:{key:'second'}},{coverage:{...data.coverage,remainingCount:1}},{frame:null},{next_safe_read:{}},{next_cursor:'x'}])
    assert.equal(read(extra),undefined);
  assert.equal(read({},{cursor:'c'}),undefined);
  assert.equal(read({},{mode:'summary'}),undefined);
  assert.equal(repeatReadKey('r','mc_observe',args,{data,failed:true},scope),undefined);
});

test('a blind full site check can measure travel only on the same live approach',()=>{
  const at=[1,70,0], args={mode:'sites',detail:'full',sites:[at]};
  const data={kind:'sites',source:'client-visible-world',status:'partial',observedAt:new Date(10000).toISOString(),
    world:{key:'custom'},frame:{feet:[40,72,0]},coverage:{requestedSites:1,unknownTargets:1,observedTargets:0,remainingCount:0},
    sites:[{at,target:null}]};
  const sample=(x:number,opts={},queue={},active={},patch={})=>travelPoll('r','mc_observe',{...args,...patch},
    {data:{...data,frame:{feet:[x,72,0]},...opts}},
    ()=>({...q,...queue,running:{...q.running,skill:'goto',pos:{x,y:72,z:0},...active}}),10000);
  const a=sample(40), b=sample(29);
  assert.ok(a && b);
  assert.equal(a.key,b.key);
  assert.ok(b.progress>a.progress);
  assert.equal(sample(41)?.progress,a.progress);
  assert.notEqual(a.key,sample(40,{},{},{id:2})?.key);
  for(const extra of [{world:{key:'other'}},{next_safe_read:{}},{sites:[{at,target:{block:'grass_block'}}]},
    {observedAt:new Date(0).toISOString()},{frame:{feet:[-120,72,40]}}])assert.equal(sample(40,extra),undefined);
  assert.equal(sample(40,{},{hold:'combat'}),undefined);
  assert.equal(sample(40,{},{},{skill:'flee'}),undefined);
  assert.equal(sample(40,{},{},{travel:{dimension:'custom',destination:[10,70,30]}}),undefined);
  assert.equal(sample(40,{},{},{},{cursor:'a'}),undefined);
  assert.equal(sample(4),undefined);
});

test('wide summary polls yield only after three safe forward rounds with the same task and sample',()=>{
  const run=(fan:boolean,patch?:(s:any)=>void,yaw=[0,90,-90],tail?:object)=>{
    const g=new ObservationDisclosure();
    return [52,50,48].map((z,i)=>{
      const rays=yaw.map((v,n)=>[0,v,n?12:16]);
      const travel={dimension:'w',destination:[0,62,0]};
      const running={id:33,stepIndex:0,skill:'goto',pos:{x:0,y:62,z},travel};
      const route={generation:1,positionEpoch:1,risks:[],fighting:false,environment:null,windowOpen:false,
        cursorOccupied:false,hold:null,speedBlocksPerSec:4,task:{id:33}};
      const args=fan?{mode:'rays',rays}:{mode:'summary'};
      const data={mode:args.mode,detail:'summary',status:'complete',query_anchor:[0,62,z],
        summary:fan?{checked:3,unknownRays:0,entityHits:0}:{},
        readout:{worldKey:'w',scanComplete:true,remainingCount:0,historical:false,continuationAvailable:false},
        footing:{kind:'support',grounded:true}};
      const facts={world:{key:'w'},liveQueue:{observedAt:1000,running,hold:null,waiting:[]},
        decision:{sampledAtMs:1000,state:{connection:{ready:true},constraints:{body:null},danger:{hostileCount:0,water:false},health:20,food:19}},
        decisionStability:{sampledAtMs:1000,route}};
      if(tail)(facts.liveQueue.waiting as object[]).push({...tail});
      if(i===2)patch?.({running,data,facts,args,route});
      return g.reviewRead(g.epoch,'scope',i+1,'mc_observe',args,{data},facts,false,1000+i*500);
    });
  };
  for(const yaw of [[0,45,-45],[135,-135,180],[-45,0,45]]) {
    assert.deepEqual(run(true,undefined,yaw),['normal','normal','yield']);
    assert.notEqual(run(true,s=>s.route.risks.push('lava'),yaw).at(-1),'yield');
    assert.notEqual(run(true,s=>s.data.summary.entityHits++,yaw).at(-1),'yield');
  }
  for(const yaw of [[0,44,-44],[0,44,46],[180,-180,0],[90,135,135]])
    assert.notEqual(run(true,undefined,yaw).at(-1),'yield');
  for(const fan of [true,false]){
    assert.deepEqual(run(fan),['normal','normal','yield']);
    const next={id:35,skill:'find',label:'scan'};
    assert.deepEqual(run(fan,undefined,undefined,next),['normal','normal','yield']);
    for (const change of [
      (s:any)=>s.facts.liveQueue.waiting[0].id++,
      (s:any)=>s.facts.liveQueue.waiting[0].skill='goto',
      (s:any)=>s.facts.liveQueue.hold='emergency',
      (s:any)=>s.route.journeyReason='cue',
      (s:any)=>s.route.environment='lava',
      (s:any)=>s.running.pos.z=50,
    ]) assert.equal(run(fan,change,undefined,next).at(-1),'normal');
    for(const blocked of [{}, {...next,id:30},{...next,skill:'attack'}, {...next,nextSkill:'break'}])
      assert.notEqual(run(fan,undefined,undefined,blocked).at(-1),'yield');
    for(const patch of [(s:any)=>s.running.id++,(s:any)=>s.data.summary.entities=[{}],(s:any)=>s.route.positionEpoch++,
      (s:any)=>s.facts.decision.state.health--,(s:any)=>s.route.risks.push('lava'),(s:any)=>s.data.next_safe_read={},
      (s:any)=>s.running.pos.z=50,(s:any)=>s.data.readout.worldKey='other',(s:any)=>s.facts.liveQueue.waiting.push({})])
      assert.notEqual(run(fan,patch).at(-1),'yield');
  }
  for (const p of [(s:any)=>s.data.summary.entityHits++, (s:any)=>s.data.summary.unknownRays++,
    (s:any)=>s.args.rays[0][0]=90,(s:any)=>s.args.rays[0][1]=23]) assert.notEqual(run(true,p).at(-1),'yield');
});

test('real adapter ordering keeps one decision history across summary, visible and dense reads',()=>{
  const f={liveQueue:{running:null,hold:null,waiting:[],observedAt:500},readiness:{at:500}};
  function waves(mutate?:(r:number,g:ObservationDisclosure,s:any)=>void) {
    const g=new ObservationDisclosure(),views:string[]=[];
    for (let r=1;r<=9;r++) {
      const args=[{mode:'summary'},{mode:'voxels',format:'dense',detail:'full'},{mode:'sites'}][r%3]!;
      const readout={protocol:'agent-mc-spatial-read/v1',historical:false,scanComplete:true,continuationAvailable:false,
        worldKey:'example:w',revision:'a'.repeat(64),selection:String(r%3).repeat(64)};
      const data={mode:args.mode,detail:args.detail??'summary',status:'partial',readout,query_anchor:[1,2,3]};
      mutate?.(r,g,data);
      const epoch=g.epoch;
      views.push(g.reviewRead(epoch,'s',r,'mc_observe',args,{data},f,false,500+r));
      g.recordForTurn(epoch,'s',args,data,f,500+r);
    }
    return views;
  }
  assert.equal(waves().indexOf('yield'),6);
  assert.equal(waves((r,g)=>{if(r===6)g.reset()}).includes('yield'),false);
  assert.equal(waves((r,_,d)=>{if(r===6)d.readout.revision='f'.repeat(64)}).includes('yield'),false);
  assert.equal(waves((r,_,d)=>{if(r===6)d.next_safe_read={cursor:'next'}}).includes('yield'),false);
  assert.equal(waves((r,_,d)=>{if(r===6)d.readout.worldKey='other'}).includes('yield'),false);
});

test('a repeated complete site sample lets the idle planner choose a different tool, never hides a follow-up page',()=>{
  const g=new ObservationDisclosure();
  const sample={mode:'sites',query_anchor:[1,2,3],status:'partial',changed:true,siteEvidenceChanged:false,
    summaryPoll:'same_site_samples',readout:{scanComplete:true}};
  const take=(at:number,more={})=>g.recordForTurn(g.epoch,'r',{mode:'sites',sites:[[4,5,6]]},{...sample,...more},rested(at),at);
  assert.equal(take(1000),'normal');
  assert.equal(take(1600),'alternative');
  assert.equal(take(1700),'yield');
  assert.equal(take(1800,{next_safe_read:{cursor:'more'}}),'normal');
  assert.equal(g.available(1800),true);
});
