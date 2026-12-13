import assert from 'node:assert/strict';
import test from 'node:test';
import {NumenRecovery} from '../src/autonomy.ts';

function harness(check = async()=>({idle:true})) {
  const queue:any[]=[];
  const monitor = new NumenRecovery({pushDeferred(e,o){
    assert.equal(o?.trigger,'piggyback');
    queue.push(e);
  }},check);
  const repeat=(n=3)=>{
    for(let i=0;i<n;i++){
      for(const delta of ['same',' response']) monitor.tap.onEvent({type:'response.output_text.delta',delta} as any);
      monitor.end();
    }
  };
  return {queue,monitor,repeat};
}
test('66 quiet turns grant neither a new model loop nor a game operation',async()=>{
  const {queue,monitor,repeat}=harness();
  assert.equal(monitor.tap.externalizes?.({} as any),false);
  const stages=[];
  for(let i=0;i<66;i++){
    repeat(1);
    if(queue.length){
      const item=queue.shift();
      stages.push([i+1,item.meta.stage]);
      const text=await item.render();
      assert.ok(text && !text.includes('same response'));
    }
  }
  assert.deepEqual(stages,[[3,'inspect'],[6,'replan'],[9,'wait']]);
});
test('busy / maintenance / errors suppress delivery',async()=>{
  for(const gate of [async()=>({idle:false}), async()=>{throw Error('offline');}]){
    const {queue,repeat}=harness(gate);
    repeat();
    assert.equal(await queue[0].render(),null);
  }
});
test('handoff, new event or close invalidates even a check already in flight',async()=>{
  for(const op of ['close','interrupt'] as const){
    const {queue,repeat,monitor}=harness();
    repeat();
    const pending=queue[0].render();
    monitor[op]();
    assert.equal(await pending,null);
  }
});
test('interrupts, aborts, normal tools, incomplete turns and unknowns are not idle',()=>{
  const {queue,monitor,repeat}=harness();
  for(let i=0;i<12;i++){
    repeat(2);
    if(i%4===0)monitor.tap.onAbort?.('preempt');
    if(i%4===1)monitor.receipt({op:'act'},{status:'unknown'});
    if(i%4===2)monitor.tap.onEvent({type:'response.output_item.added',item:{type:'function_call'}} as any);
    monitor.end(i%4===3);
  }
  assert.equal(queue.length,0);
});
test('three repeated reads with distinct IDs remain reads',()=>{
  const {queue,monitor}=harness();
  for(let i=0;i<3;i++){
    monitor.receipt({op:'act',verb:'command',args:{line:'/mycli guild status'},request_id:String(i)},{status:'completed'});
    monitor.end();
  }
  assert.equal(queue[0].meta.reason,'read');
});
import {createHash} from 'node:crypto';
import {SeatActivities} from '../src/activities.ts';
test('attach contributes a single personal historical clue with no raw commands or activation',async()=>{
  const history={scope:'historical',stale:true,observedAt:Date.now()-1000,
    objectives:[{kind:'contract',id:'expedition',progress:1,target:3,missing:['natural_structure_interior'],note:'PRIVATE'}]};
  const {queue,monitor}=harness(async()=>({idle:true,history}));
  monitor.attach();
  assert.equal(queue.length,1);
  const text=await queue[0].render();
  assert.match(text,/仅历史.*contract:expedition 1\/3.*天然结构.*journal mine --json/);
  assert.doesNotMatch(text,/PRIVATE/);
  history.observedAt-=86400000;
  assert.doesNotMatch(new SeatActivities().describe({idle:true,history},'initial'),/expedition/);
});
test('failed move changes route without charging an unrelated activity or another goal',()=>{
  const a=new SeatActivities();
  a.describe({idle:true},'initial');
  a.note('walk1','local','blocked');
  assert.match(a.describe({idle:true},'replan'),/numen_inventory/);
  const b={idle:true,history:{scope:'historical',stale:true,observedAt:Date.now(),
    objectives:[{kind:'contract',id:'second'}]}};
  assert.match(a.describe(b,'replan'),/numen_survey/);
});
const request_id='example12345';
const submit={op:'skill_submit',request_id,steps:[{skill:'craft'}]};
const result={request_id,status:'completed',terminal:true,steps_completed:1,outcomes:[{skill:'craft',status:'completed',
  request_id:'csk_'+createHash('sha256').update(request_id+':1').digest('hex').slice(0,36)}]};
test('only the original sequence and verified children renew a depleted recovery allowance',()=>{
  const {queue,monitor,repeat}=harness();
  repeat(9);
  assert.equal(queue.length,3);
  monitor.sequence(result);
  monitor.submitted(submit);
  monitor.receipt(submit,{status:'accepted',request_id});
  monitor.end();
  monitor.sequence({...result,request_id:'other12345'});
  repeat(3);
  assert.equal(queue.length,3);
  monitor.sequence(result);
  repeat(9);
  assert.equal(queue.length,6);
  monitor.sequence(result);
  repeat(3);
  assert.equal(queue.length,6);
});
test('foreign child, partial craft, unknown, and completed travel cannot complete a crafting goal',()=>{
  for (const data of [{...result,outcomes:[{...result.outcomes[0],request_id:'other'}]},
    {...result,steps_completed:0},{...result,terminal:false,status:'unknown'},
    {...result,outcomes:[{...result.outcomes[0],skill:'goto'}]}]) {
    const {queue,monitor,repeat}=harness();
    repeat(9);
    monitor.submitted(submit);
    monitor.sequence(data);
    repeat(3);
    assert.equal(queue.length,3);
  }
});
const arrival={dimension:'minecraft:overworld',start:[-10,70,5],end:[-9,70,6]};
const step={...result.outcomes[0],skill:'goto',arrival};
function nextReview(check=async()=>({idle:true}),native=true) {
  const h=harness(check);
  h.monitor.submitted({...submit,steps:[{skill:'goto'}]});
  h.monitor.sequence({...result,outcomes:[step]},native);
  return h;
}
test('the observed cell follows a matching live sequence, never a queue lookup or stale lease',async()=>{
  const {queue,monitor}=nextReview();
  const cue=queue.shift();
  assert.equal(cue.meta.stage,'arrival');
  assert.match(await cue.render(),/落脚 minecraft:overworld \(-9,70,6\).*numen_survey/);
  assert.equal(await cue.render(),null);
  monitor.sequence({...result,outcomes:[step]},true);
  assert.equal(queue.length,0);
  assert.equal(nextReview(undefined,false).queue.length,0);
  const b=nextReview(async()=>({idle:false}));
  assert.equal(await b.queue[0].render(),null);
  const c=nextReview();
  c.monitor.close();
  assert.equal(await c.queue[0].render(),null);
});
test('a route review rechecks location and cannot privately extend the model loop',()=>{
  const seat=new SeatActivities();
  const review=(id:string,now=1,end=arrival.end,realm=arrival.dimension)=>
    seat.afterArrival({idle:true},id,realm,arrival.start,end,now);
  assert.equal(review('nomove',1,arrival.start),'');
  assert.equal(review('bad',1,[NaN,70,6]),'');
  assert.equal(review('unknown',1,arrival.end,'unknown world'),'');
  assert.match(review('first'),/numen_survey/);
  assert.match(review('second'),/停止沿原方向/);
  assert.equal(review('third'),'');
  assert.equal(review('first',480001),'');
  assert.match(review('fresh',480001),/numen_survey/);
});
