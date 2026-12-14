import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { NumenTurnPoll } from '../src/turn-poll.ts';

const now = 1_800_000_000_000;
const body = 'body-test', world = 'minecraft:overworld', id = 'original-sequence';
const stepId = (n:number) => 'csk_' + createHash('sha256').update(id+':'+n).digest('hex').slice(0,36);
const sent = {op:'skill_submit', request_id:id, steps:[{skill:'goto', at:[-455,82,-410], radius:1}]};
const accepted = {request_id:id, status:'accepted', terminal:false, steps_completed:0, outcomes:[], toolkit_version:'0.2.2'};
const child = {skill:'goto', request_id:stepId(1), status:'accepted', dimension:world,
  target:{x:-455,y:82,z:-410,radius:1}, origin_scene:{dimension:world,block:[-463,82,-422]}};
const running = {...accepted, outcomes:[child]};
const read = {op:'skill_status', request_id:id};
const state = {body, control:'ready', health:{lifecycle:'ready', connected:true},
  snapshot:{sampled_at:new Date(now).toISOString(),life_state:'alive',dimension:world,
    health:20,food:19,entities:[],position:{x:-455,y:82,z:-430}}};
const run = (p:NumenTurnPoll, op:Record<string,unknown>, r:unknown, dt=0) => {
  p.submitted(op, now);
  return p.receipt(op,r,now+dt);
};
function active() {
  const p = new NumenTurnPoll();
  p.bind(body);
  assert.equal(run(p,sent,accepted),undefined);
  return p;
}

test('new authorized sequence only subscribes to a native result of the matching running parent',()=>{
  const p = active();
  const r = run(p,read,running);
  assert.equal(r?.pendingEventKey?.length,64);
  assert.equal(r?.backgroundPoll,undefined);
  assert.deepEqual(run(p,read,running),r);
  assert.deepEqual(run(p,{op:'result',request_id:id},running),r);
  assert.notEqual(run(p,{op:'skill_status'},running)?.pendingEventKey,r?.pendingEventKey);
  assert.notEqual(run(active(),read,running)?.pendingEventKey,r?.pendingEventKey);
  assert.equal(run(p,{op:'result'},running),undefined);
  assert.equal(run(p,{...read,request_id:'other-123'},running),undefined);
  assert.equal(run(p,{op:'result',request_id:child.request_id},
    {request_id:child.request_id,verb:'move',status:'accepted',terminal:false}),undefined);
  assert.equal(run(p,{op:'act',verb:'move'},accepted),undefined);
});

test('unknown or unrelated child, stale read, old journal, terminal and invalidation cannot yield',()=>{
  const p = new NumenTurnPoll();
  p.bind(body);
  assert.equal(run(p,read,running),undefined);
  assert.equal(run(active(),read,running,5001),undefined);
  for(const bad of [
    {...accepted}, {...running,request_id:'different'}, {...running,steps_completed:1},
    {...running,reason:'sequence_interrupted'}, {...running,terminal:true},
    ...['unknown','failed','rejected','completed','expired'].map(status=>({...running,status})),
    ...[{request_id:'wrong'},{status:'unknown'},{status:'rejected'},{skill:'take'},
      {target:{...child.target,x:-456}}, {target:{...child.target,radius:2}},
      {origin_scene:{...child.origin_scene,dimension:'minecraft:the_end'}}].map(patch=>({...running,outcomes:[{...child,...patch}]}))
  ]) assert.equal(run(active(),read,bad),undefined);
  for(const patch of [{request_id:'other123'},{status:'unknown'},{status:'rejected'},{terminal:true},running]){
    const q = new NumenTurnPoll();
    q.bind(body);
    run(q,sent,{...accepted,...patch});
    assert.equal(run(q,read,running),undefined);
  }
});

test('completion before submit response, late reads, death and handoff retire the subscription',()=>{
  const p = new NumenTurnPoll();
  p.bind(body);
  p.submitted(sent,now);
  p.ended({...running,status:'completed',terminal:true});
  p.receipt(sent,accepted,now+1);
  assert.equal(run(p,read,running),undefined);
  for(const invalidate of [
    (q:NumenTurnPoll)=>q.ended({...running,status:'unknown'}),
    (q:NumenTurnPoll)=>q.bind('other-seat'),
    (q:NumenTurnPoll)=>q.reset(),
    (q:NumenTurnPoll)=>q.submitted({op:'act',verb:'stop'}),
    (q:NumenTurnPoll)=>q.submitted({...sent,request_id:'other-sequence'}),
  ]) {
    const q = active();
    q.submitted(read,now);
    invalidate(q);
    assert.equal(q.receipt(read,running,now+2),undefined);
    assert.equal(run(q,read,running),undefined);
  }
});

test('relative positions resolve only against native original step origin, preserving step index',()=>{
  const p = new NumenTurnPoll();
  p.bind(body);
  run(p,{...sent,steps:[{skill:'eat'},{...sent.steps[0],at:['~8','~','~12'],dimension:'overworld'}]},accepted);
  const receipt = {...running, steps_completed:1, outcomes:[
    {skill:'eat',status:'completed',request_id:stepId(1)},
    {...child,request_id:stepId(2)},
  ]};
  assert.ok(run(p,read,receipt)?.pendingEventKey);
  assert.equal(run(p,read,running),undefined);
  assert.equal(run(p,read,{...receipt,outcomes:[{...receipt.outcomes[0],status:'unknown'},receipt.outcomes[1]]}),undefined);
});

test('a ladder traverse cannot borrow ordinary walk confirmation or progress',()=>{
  const p = new NumenTurnPoll();
  p.bind(body);
  const viaLadder = [-463,82,-422];
  const step = {skill:'goto', dimension:world, at:sent.steps[0].at, walkOnly:true, viaLadder};
  run(p,{...sent,steps:[step]},accepted);
  const target = {x:-455,y:82,z:-410,walkOnly:true};
  for(const t of [target,{...target,viaLadder}])
    assert.equal(run(p,read,{...running,outcomes:[{...child,target:t}]}),undefined);
});

test('remaining distance uses an independent current body read, no progress from waiting or origin',()=>{
  const p = active();
  assert.ok(run(p,read,running)?.pendingEventKey);
  const sample = (z:number) => {
    const status = {...state,snapshot:{...state.snapshot,position:{...state.snapshot.position,z}}};
    const hint = run(p,{op:'status'},status);
    assert.equal(hint?.repeatReadKey?.length,64);
    assert.ok(!hint?.pendingEventKey && !hint?.backgroundPoll);
    return run(p,read,running)?.backgroundPoll;
  };
  const first = sample(-430)!;
  assert.equal(first.progress,-10);
  assert.deepEqual(sample(-430),first);
  assert.deepEqual(sample(-426),{...first,progress:-8});
  assert.deepEqual(sample(-434),{...first,progress:-12});
  assert.equal(sample(-417),undefined);
  sample(-426);
  assert.equal(run(p,read,running,2501)?.backgroundPoll,undefined);
});

test('unsafe or mismatched snapshots suppress yielding; no cached position survives a stale or dangerous read',()=>{
  for(const patch of [{body:'unrelated'},{control:'maintenance'},{health:{connected:false}},
      ...[{health:5},{food:1},{life_state:'dead'},{entities:[{hostile:true}]},{dimension:'minecraft:the_nether'},
          {sampled_at:new Date(now-9000).toISOString()}].map(diff=>({snapshot:{...state.snapshot,...diff}}))]){
    const p = active();
    run(p,{op:'status'},state);
    run(p,{op:'status'},{...state,...patch});
    assert.equal(run(p,read,running),undefined);
  }
});

test('only matching successful terrain reads have repeat hints; no identity is based on model text',()=>{
  const p = active();
  const op = {op:'act',verb:'native',name:'survey',request_id:'survey01',args:{ladders:true}};
  const sample = {dimension:world,origin:[-450,67,-410],ladders:{state:'found',limited:false,segments:[]}};
  const reply = {request_id:op.request_id,verb:'native',status:'completed',terminal:true,data:{survey:sample}};
  const key = run(p,op,reply)!;
  assert.equal(key.repeatReadKey?.length,64);
  assert.deepEqual(Object.keys(key),['repeatReadKey']);
  assert.deepEqual(run(p,{...op,request_id:'survey02'},{...reply,request_id:'survey02',text:'edited'}),key);
  for(const diff of [{origin:[-451,67,-410]},{dimension:'minecraft:the_end'}])
    assert.notEqual(run(p,op,{...reply,data:{survey:{...sample,...diff}}})?.repeatReadKey,key.repeatReadKey);
  assert.equal(run(p,op,{...reply,request_id:'other-op'}),undefined);
  assert.equal(run(p,op,{...reply,status:'unknown'}),undefined);
  assert.equal(run(p,op,{...reply,data:{survey:{...sample,ladders:{...sample.ladders,limited:true}}}}),undefined);
  assert.equal(run(p,{...op,name:'trade'},reply),undefined);
});

test('empty stock has one per-body read key; failed, skipped, stale and quote calls never yield',()=>{
  const p=new NumenTurnPoll();
  p.bind(body);
  const op={op:'act',verb:'command',args:{line:'/mycli trade recycle list'},request_id:id};
  const receipt={type:'MC_ARENA_ECONOMY',action:'list',total:0,eligibleSlots:[]};
  const data={kind:'gameplay_command',reason:'recycle_empty',receipt};
  const r={request_id:id,status:'completed',verb:'command',terminal:true,data};
  const key=run(p,op,r);
  assert.ok(key?.repeatReadKey && !key.pendingEventKey && !key.backgroundPoll);
  const next={...op,request_id:'next_read',args:{line:'/mycli trade recycle list 1 --json'}};
  assert.deepEqual(run(p,next,{...r,request_id:next.request_id}),key);
  for(const row of [{...r,status:'rejected'}, {...r,terminal:false},{...r,dispatch_skipped:true},
      {...r,request_id:next.request_id},{...r,data:{...data,receipt:{...receipt,total:1}}},
      {...r,data:{...data,receipt:{...receipt,eligibleSlots:[13]}}}]) assert.equal(run(p,op,row),undefined);
  for(const action of ['quote bag 13 71','sell 123','list 2']) {
    assert.equal(run(p,{...op,args:{line:'/mycli trade recycle '+action}},r),undefined);
  }
  assert.equal(run(p,op,r,5001),undefined);
  p.bind('second-body');
  assert.notDeepEqual(run(p,op,r),key);
});
