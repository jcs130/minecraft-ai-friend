import {strict as assert} from 'node:assert';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {NumenRecovery} from '../src/autonomy.ts';
const row=(id:string,goal:string,at:number,n=0)=>({
  request_id:id,verb:'command',status:'completed',terminal:true,
  objectiveFrame:{kind:'journal',observedAt:at,objectives:[
    {key:'contract:'+goal,instance:'contract:'+goal+':one',observedAt:at,progress:n,target:10,
      phase:'active',missing:['natural_structure_interior']},
    {key:'story:b',instance:'story:b:two',observedAt:at,phase:'active'}]}});
function setup(){
  const notices:any[]=[];
  const r=new NumenRecovery({pushDeferred(e,o){notices.push({e,o});}},async()=>({idle:true}));
  function journal(id:string,goal:string,at:number,n=0) {
    r.receipt({op:'act',verb:'command',args:{line:'/mycli journal mine --json'},request_id:id},row(id,goal,at,n));
    r.end();
  }
  return {r,notices,journal};
}
test('same-run blocks switch to a separately verified active goal without giving up the first',async()=>{
  const {r,notices,journal}=setup();
  const now=Date.now();
  journal('read0001','a',now-1500);
  for (const id of ['read0002','read0003']) {
    r.receipt({op:'act',verb:'command',args:{line:'/mycli guild status'},request_id:id},
      {status:'completed',terminal:true,request_id:id,objectiveFrame:{kind:'detail',key:'contract:a',progress:0,target:10,phase:'find_target'}});
    r.end();
  }
  assert.equal(notices.length,1);
  assert.match(await notices[0].e.render(),/contract:a 0\/10.*story:b/);
  assert.equal(r.guard('/mycli guild accept a'),'already_active');
  assert.equal(r.guard('mycli 公会 接单 a --json'),'already_active');
  journal('read0004','a',now-250,1);
  assert.equal(await notices[0].e.render(),null);
  r.receipt({op:'act',verb:'command',request_id:'abandon01'},{
    request_id:'abandon01',terminal:true,status:'completed',data:{reason:'contract_abandoned',receipt:{type:'guild_contract',id:'a'}}});
  assert.equal(r.guard('/mycli guild accept a'),'just_released');
  assert.equal(r.guard('/mycli guild accept b'),undefined);
  assert.equal(r.guard('/mycli guild abandon --json'),'verify_exact_active_contract');
});
test('event slots survive more than 16 refused and retired sequences',()=>{
  const {r,notices}=setup();
  for(let idx=0;idx<48;idx++) {
    const request_id='submitted_'+idx;
    const op={op:'skill_submit',request_id,steps:[{skill:'goto'}]};
    r.submitted(op);
    if (idx%3===0) r.receipt(op,{status:'rejected',request_id,reason:'body_busy'});
    if (idx%3===1) r.receipt(op,{status:'failed',request_id:'older_request',terminal:true});
    if (idx%3===2) {
      r.sequence({request_id,status:'unknown',terminal:false},true);
      r.receipt({op:'skill_status',request_id},{request_id,status:'failed',terminal:true});
    }
  }
  const request_id='next_good_one';
  r.submitted({op:'skill_submit',request_id,steps:[{skill:'goto'}]});
  r.sequence({request_id,terminal:true,status:'completed',steps_completed:1,
    outcomes:[{skill:'goto',status:'completed',request_id:'csk_'+createHash('sha256').update(request_id+':1').digest('hex').slice(0,36),
      arrival:{dimension:'minecraft:overworld',start:[0,64,0],end:[2,64,0]}}]},true);
  assert.equal(notices[0].e.meta.stage,'arrival');
});
test('old direct results release their own watch without charging another job',()=>{
  const {r,journal,notices}=setup();
  const at=Date.now();
  journal('read0001','a',at-1000);
  for (const id of ['first_move','other_move']) {
    r.receipt({op:'act',verb:'move',request_id:id},{request_id:id,status:'accepted',terminal:false}); r.end();
  }
  journal('read0002','b',at-500);
  for (const id of ['first_move','other_move']) {
    r.receipt({op:'result',request_id:id},{request_id:id,status:'failed',terminal:true}); r.end();
  }
  assert.equal(notices.length,0);
});
test('a readback budget cannot silently lose an uncertain action, handoff is not disconnect',async()=>{
  const {r,notices}=setup();
  const real=Date.now;
  let now=real();
  try {
    Date.now=()=>now;
    const receipts:string[]=[];
    const id='original_1';
    r.receipt({op:'act',verb:'move',request_id:id},{request_id:id,status:'unknown',terminal:false});r.end();
    r.handoff();
    for(let i=0;i<15;i++){
      now+=10000;
      await r.observeIdle(async k=>{receipts.push(k);return {request_id:'unrelated',status:'completed',terminal:true};});
    }
    assert.deepEqual(receipts,[id,id,id,id]);
    assert.equal(notices.filter(n=>n.e.meta.stage==='reconcile').length,1);
    assert.equal(notices[0].o.trigger,'flush');
    assert.match(await notices[0].e.render(),/original_1/);
    r.receipt({op:'result',request_id:id},{request_id:id,status:'failed',terminal:true});
    assert.equal(await notices[0].e.render(),null);
  } finally {Date.now=real; r.close();}
});
test('bounded host cues use the existing body control and vanish at release',async()=>{
  const {r,notices}=setup();
  const real=Date.now;
  let now=real();
  try {
    Date.now=()=>now;
    for(let i=0;i<80;i++){
      now+=5000;
      const count=notices.length;
      await r.observeIdle(async()=>assert.fail());
      if(notices.length>count) assert.ok(await notices.at(-1)!.e.render());
    }
    assert.deepEqual(notices.map(n=>n.e.meta.reason),['native_idle_initial','native_idle_retry']);
    assert.equal(await notices[1].e.render(),null);
    r.close();
    assert.equal(await notices[1].e.render(),null);
  } finally {Date.now=real; r.close();}
});


test('an unverified operation retains its conflict lock after probes retire without starving new watches', async()=>{
  const {r,notices}=setup();
  const real=Date.now;
  let now=real();
  const queried=new Set<string>();
  try {
    Date.now=()=>now;
    for(let i=0;i<12;i++){
      const id='unclear_'+i;
      r.receipt({op:'act',request_id:id,verb:'move'},{request_id:id,status:'accepted',terminal:false});
      for (let j=0;j<4;j++) {
        now+=14000;
        await r.observeIdle(async key=>{queried.add(key);return {request_id:key,status:'unknown'};});
      }
    }
    assert.equal(queried.size,12);
    assert.equal(notices.filter(n=>n.e.meta.stage==='reconcile').length,12);
    assert.equal(r.conflict({op:'status'}),undefined);
    assert.equal(r.conflict({op:'result',request_id:'unclear_0'}),undefined);
    assert.equal(r.conflict({op:'act',verb:'move',request_id:'next_move'}),'unclear_0');
    assert.equal(r.conflict({op:'skill_submit',steps:[{skill:'goto'}],request_id:'next_move'}),'unclear_0');
    assert.equal(r.conflict({op:'act',verb:'craft',request_id:'unrelated'}),undefined);
    for(let i=0;i<5;i++){
      now+=5000;
      await r.observeIdle(async()=>assert.fail('no further probes'));
    }
    assert.ok(notices.some(n=>n.e.meta.reason==='native_idle_initial'));
    for(let i=0;i<12;i++){
      const request_id='unclear_'+i;
      r.receipt({op:'result',request_id},{request_id,status:'failed',terminal:true});
    }
    assert.equal(r.conflict({op:'act',verb:'move',request_id:'next_move'}),undefined);
  } finally { Date.now=real; r.close(); }
});

test('a refused quote and an empty stock list move the planner on; skipped retries are not extra outcomes',async()=>{
  const {r,notices,journal}=setup();
  journal('read0001','a',Date.now()-1000);
  const quote={kind:'gameplay_command',reason:'not_recyclable_or_protected',
    receipt:{type:'MC_ARENA_ECONOMY',action:'quote',scope:'bag',slot:13}};
  for(const [id,extra] of [['quote001',' 71'],['quote002','']] as const){
    const skip=id==='quote002';
    r.receipt({op:'act',verb:'command',request_id:id,args:{line:'/mycli trade recycle quote bag 13'+extra}},
      {request_id:id,verb:'command',terminal:true,status:skip?'blocked_by_safety':'rejected',
       dispatch_skipped:skip,data:quote});
    r.end();
  }
  assert.ok(!notices.some(n=>n.e.meta.reason==='route_replan'));
  r.receipt({op:'act',verb:'command',request_id:'empty001',args:{line:'/mycli trade recycle list'}},
    {request_id:'empty001',verb:'command',terminal:true,status:'completed',
      data:{kind:'gameplay_command',reason:'recycle_empty',
        receipt:{type:'MC_ARENA_ECONOMY',action:'list',total:0,eligibleSlots:[]}}});
  r.end();
  const plan=notices.filter(n=>n.e.meta.reason==='route_replan');
  assert.equal(plan.length,1);
  assert.match(await plan[0].e.render(),/story:b/);
});

test('native merchant timeouts use the core receipt budget without dispatching another order',async()=>{
  const real=Date.now;
  let now=real();
  try {
    Date.now=()=>now;
    for (const drop of [false,true]) {
      const {r}=setup();
      const id='preview_01';
      const op={op:'act',verb:'native',name:'trade',args:{operation:'preview'},request_id:id};
      const buy={...op,request_id:'second_02',args:{operation:'buy',offer:2}};
      r.submitted(op);
      r.receipt(op,drop ? undefined : {request_id:id,status:'unknown',terminal:false});
      assert.equal(r.conflict(buy),id);
      assert.equal(r.conflict({op:'act',verb:'command',request_id:'third_03'}),id);
      assert.equal(r.conflict({op:'act',verb:'stop',request_id:'stop_001'}),undefined);
      assert.equal(r.conflict({op:'result',request_id:id}),undefined);
      now+=5000;
      await r.observeIdle(async k=>{assert.equal(k,id);return {request_id:'somebody_else',terminal:true,status:'completed'};});
      assert.equal(r.conflict(buy),id);
      now+=5000;
      await r.observeIdle(async k=>{assert.equal(k,id);return {request_id:id,terminal:true,status:'rejected'};});
      assert.equal(r.conflict(buy),undefined);
      r.close();
    }
  } finally {Date.now=real;}
});
