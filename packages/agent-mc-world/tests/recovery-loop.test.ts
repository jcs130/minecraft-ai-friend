import {it,expect,afterEach} from 'vitest';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {RecoveryLoop, type RecoveryReceipt} from '../src/learning/recovery-loop.ts';
import {RecoveryHistory,changedApproach,verifiedEffect,type RecoveryStep} from '../src/learning/recovery-method.ts';
import {makeRecoveryReplay,parseProbeOrder,type RecoveryTrainer} from '../src/learning/recovery-replay.ts';
import {assessPracticeTrial} from '../src/learning/practice.ts';
import {recoveryInput,soilConflictEvidence} from '../core/recovery-input.ts';

const dirs:string[]=[];
afterEach(()=>{for(const dir of dirs.splice(0))rmSync(dir,{recursive:true,force:true});});
const world='minecraft:world_new';
let clock=Date.now();
const train:RecoveryTrainer=async()=>({order:['horizontal','inspect'],revision:'a'.repeat(64),calls:4,trials:6});
function setup(custom:RecoveryTrainer=train){
  const directory=mkdtempSync(join(tmpdir(),'recovery-'));dirs.push(directory);
  const opts={directory,scope:{server:'example',world,agent:'robot'},train:custom,adopt:()=>true,now:()=>clock};
  return {loop:new RecoveryLoop(opts),opts};
}
function step(success=false, x=20, dim=world):RecoveryStep{
  return {skill:'goto',practiceInput:{horizontal:success,exact:false},outcome:success?'ok':'fail',why:success?null:'noStand',
    observedEffect:{schema:'agent-mc-observed-effect/v1',skill:'goto',dimension:dim,at:[x,30,5],
      before:{at:new Date(clock-100).toISOString(),position:[1,60,5],inventory:{},target:null},
      after:{at:new Date(clock).toISOString(),position:[success?x:1,60,5],inventory:{},target:null},
      changed:{target:false,position:success,inventory:false,window:false},coverage:'client-visible-only',
      goalVerified:false,status:success?'changed':'unchanged'}};
}
function task(id:number,s=step()):RecoveryReceipt{return {id:'session:'+id,terminal:true,kind:'task',
  phase:s.outcome==='ok'?'completed':'blocked',evidence:{steps:[s]}};}
async function trained(loop:RecoveryLoop){
  loop.observe(task(1));loop.observe(task(2));await loop.idle();
  expect(loop.snapshot().slots.height?.method?.adopted).toBe(false);
}
it('the isolated score measures probe availability and abstention; no synthetic movement or inventory',async()=>{
  const one={kind:'height' as const,ref:'a',options:['inspect','horizontal'] as ('inspect'|'horizontal')[]};
  const binding={instanceId:'b',realm:'lab',account:'self',agent:'test',isolated:true as const};
  expect(()=>makeRecoveryReplay(binding,one,one)).toThrow();
  const {practice,fixtures,baseline}=makeRecoveryReplay(binding,one,{...one,ref:'b'});
  for(const [order,pass] of [[['repeat'],false],[['horizontal'],false],[['inspect','horizontal'],false],[['horizontal','inspect'],true]] as const){
    const trial=await practice.execute({trialId:'case',methodId:'test',candidate:{...baseline,params:{order}},fixture:fixtures[0],durationMs:100},new AbortController().signal);
    const measured=assessPracticeTrial(trial,fixtures[0],binding);
    expect(measured.achieved).toBe(pass);expect(measured.measurements.distance).toBeNull();
    expect(measured.measurements.gained).toBeNull();
  }
  expect(parseProbeOrder({...baseline,code:'return somethingElse',params:{order:['horizontal']}})).toBeUndefined();
});
it('ignores duplicate, cancelled, nonterminal, cross-world, exact and unknown evidence',async()=>{
  const {loop}=setup();
  loop.observe(task(1));loop.observe(task(1));loop.observe({...task(2),phase:'cancelled'});
  loop.observe({...task(3),terminal:false});loop.observe(task(4,step(false,3,'minecraft:overworld')));
  loop.observe(task(5,{...step(),practiceInput:{exact:true}}));loop.observe(task(6,{...step(),observedEffect:undefined}));
  await loop.idle();expect(loop.snapshot().events.map(e=>e.event)).toEqual(['observed']);
});
it('exercises the last fallback after losing both stronger signals, then abstains',async()=>{
  const frame={kind:'height' as const,ref:'a',options:['last-footing','horizontal','inspect'] as const};
  const one={...frame,options:[...frame.options]};
  const binding={instanceId:'b',realm:'lab',account:'self',agent:'test',isolated:true as const};
  const {practice,fixtures,baseline}=makeRecoveryReplay(binding,one,{...one,ref:'b'});
  for(const order of [one.options.slice(0,2),one.options]){
    const trial=await practice.execute({trialId:'case',methodId:'test',candidate:{...baseline,params:{order}},fixture:fixtures[1],durationMs:100},new AbortController().signal);
    expect(trial.replay).toEqual({checks:4,passed:order.length===3?4:3});
  }
});
it('does not infer route inspection from inventory churn, sub-block drift or a 2D target with the same coordinates',()=>{
  const failed=step(),retry=step(true);
  const plan=new RecoveryHistory().incident(failed,'ref',clock)!.plans.find(p=>p.probe==='inspect')!;
  const before=retry.observedEffect!.before;
  before.inventory={stone:1};before.position=[1.5,60,5.1];
  expect(changedApproach(plan,failed,retry)).toBe(false);
  before.position=[4,60,5];
  expect(changedApproach(plan,failed,retry)).toBe(true);
  retry.observedEffect!.after.position=[20,30,5];
  expect(verifiedEffect(plan,retry)).toBe(false);
  retry.practiceInput!.horizontal=false;
  expect(verifiedEffect(plan,retry)).toBe(true);
});
it('checks both a replenished ingredient and its actual consumption, ignoring unrelated gains',()=>{
  const failed=step();
  failed.skill=failed.observedEffect!.skill='craft';
  failed.practiceInput={item:'torch',count:4};failed.why='缺少材料';
  const plan=new RecoveryHistory().incident(failed,'ref',clock)!.plans[0];
  const retry=structuredClone(failed),e=retry.observedEffect!;
  retry.outcome='ok';e.before.inventory={coal:1};e.after.inventory={coal:1,torch:4};
  expect(changedApproach(plan,failed,retry)).toBe(false);
  e.after.inventory={torch:4};
  expect(changedApproach(plan,failed,retry)).toBe(true);
  failed.observedEffect!.after.inventory=null;
  expect(changedApproach(plan,failed,retry)).toBe(false);
});
it('replays in the background once, requires a later matching real effect twice, then reuses after restart',async()=>{
  const {loop,opts}=setup();await trained(loop);
  expect(loop.observe(task(3))?.applied).toBe('horizontal');
  clock+=200;
  loop.observe(task(4,step(true,45)));
  loop.observe({...task(5,step(true)),phase:'cancelled'});
  expect(loop.snapshot().slots.height?.method?.wins).toBe(0);
  loop.observe(task(6,step(true)));loop.observe(task(6,step(true)));
  expect(loop.snapshot().slots.height?.method?.wins).toBe(1);
  expect(loop.observe(task(7))?.adopted).toBe(false);
  clock+=200;loop.observe(task(8,step(true)));
  expect(loop.snapshot().slots.height?.method?.adopted).toBe(true);
  loop.close();const again=new RecoveryLoop(opts);
  expect(again.observe(task(9))?.adopted).toBe(true);
  expect(new RecoveryLoop({...opts,scope:{...opts.scope,agent:'other'}}).snapshot().events).toEqual([]);
  expect(new RecoveryLoop({...opts,scope:{...opts.scope,server:'other'}}).snapshot().events).toEqual([]);
});
it('does not count acceptance, no movement, old observation, expiry, or a different target',async()=>{
  const {loop}=setup();await trained(loop);loop.observe(task(3));
  loop.observe(task(4,step(true)));clock+=200;
  const s=step(true);s.observedEffect!.after.position=[1,60,5];
  loop.observe(task(5,s));loop.observe(task(6));clock+=301000;loop.observe(task(7,step(true)));
  expect(loop.snapshot().slots.height?.method?.wins).toBe(0);
});
it('withdraws a method after two matching field failures and excludes its failed probe',async()=>{
  const {loop}=setup();await trained(loop);
  for(const n of [10,20]){
    loop.observe(task(n));clock+=200;
    loop.observe(task(n+1,{...step(),practiceInput:{horizontal:true}}));
  }
  expect(loop.snapshot().slots.height?.method).toBeUndefined();
  expect(loop.snapshot().slots.height?.excluded).toEqual(['horizontal']);
});
it('relearns a missing fallback after cooldown from two fresh incidents, then requires two real gains before reuse',async()=>{
  const {loop,opts}=setup(async input=>({
    order:input.excluded.includes('inventory')?['storage']:['storage','inventory'],
    revision:'a'.repeat(64),calls:4,trials:6
  }));
  function stock(source:number,success=false,known=false):RecoveryStep{
    const s=step(),e=s.observedEffect!;
    e.skill=s.skill='take';e.at=[source,64,7];
    s.practiceInput={item:'coal',count:2,...(known?{sources:[[8,64,7] as [number,number,number]]}:{})};
    s.outcome=success?'ok':'fail';s.why=success?null:'没有找到';
    if(success){e.changed.inventory=true;e.after.inventory={coal:2};e.status='changed';}
    return s;
  }
  // v1 ledgers could retain an exclusion after training a storage-only candidate.
  loop.observe(task(1,stock(1)));
  const saved=loop.snapshot(),slot=saved.slots.stock!;
  slot.samples=[];slot.excluded=['inventory'];slot.next=clock+10*60_000;
  writeFileSync(join(opts.directory,saved.key+'.json'),JSON.stringify(saved));
  loop.close();
  const active=new RecoveryLoop(opts);
  clock+=11*60_000;
  active.observe(task(2,stock(1,false,true)));active.observe(task(3,stock(1,false,true)));
  await active.idle();
  expect(active.snapshot().slots.stock?.method?.order).toEqual(['storage']);
  clock+=46*60_000;
  active.observe(task(4,stock(1)));active.observe(task(5,stock(1)));
  expect(active.snapshot().starts).toHaveLength(1);
  clock+=4*60_000;
  active.observe(task(6,stock(1)));active.observe(task(6,stock(1)));
  expect(active.snapshot().starts).toHaveLength(1);
  active.observe(task(7,stock(1)));await active.idle();
  expect(active.snapshot().slots.stock?.method).toMatchObject({order:['storage','inventory'],wins:0,adopted:false});
  expect(active.observe(task(8,stock(1)))?.applied).toBe('inventory');
  clock+=300;active.observe(task(9,stock(2,true)));
  expect(active.snapshot().slots.stock?.method).toMatchObject({wins:1,adopted:false});
  expect(active.observe(task(10,stock(1)))?.applied).toBe('storage');
  clock+=300;active.observe(task(11,stock(2,true)));
  expect(active.snapshot().slots.stock?.method).toMatchObject({wins:2,adopted:true});
  active.close();
  expect(new RecoveryLoop(opts).observe(task(12,stock(1)))?.adopted).toBe(true);
});
it('preserves the current candidate if the new replay fails or still lacks a matching probe',async()=>{
  let calls=0;
  const {loop}=setup(async()=>{
    if(++calls===2)throw Error('offline');
    return {order:['horizontal'],revision:'b'.repeat(64),calls:4,trials:6};
  });
  await trained(loop);
  const old=loop.snapshot().slots.height?.method;
  for(const n of [10,20]){
    clock+=16*60_000;
    loop.observe(task(n,step(false,2)));loop.observe(task(n+1,step(false,2)));await loop.idle();
    expect(loop.snapshot().slots.height?.method).toEqual(old);
  }
  expect(calls).toBe(3);
});
it('keeps new field evidence for the existing method if it becomes applicable during retraining',async()=>{
  let release!:()=>void;
  const latch=new Promise<void>(done=>{release=done;});
  let calls=0;
  const {loop}=setup(async()=>{
    if(++calls===1)return {order:['horizontal'],revision:'b'.repeat(64),calls:4,trials:6};
    await latch;
    return {order:['inspect'],revision:'c'.repeat(64),calls:4,trials:6};
  });
  await trained(loop);
  const old=loop.snapshot().slots.height?.method;
  clock+=16*60_000;
  loop.observe(task(3,step(false,2)));loop.observe(task(4,step(false,2)));
  await Promise.resolve();
  expect(loop.observe(task(5))?.job).toBe(old?.id);
  clock+=300;loop.observe(task(6,step(true)));
  release();await loop.idle();
  expect(loop.snapshot().slots.height?.method).toEqual({...old,wins:1});
  expect(loop.snapshot().events.at(-1)?.event).toBe('superseded');
});
it('does not promote even after verification if the host declines',async()=>{
  const {opts}=setup();
  const loop=new RecoveryLoop({...opts,adopt:()=>false});
  await trained(loop);
  for(const n of [3,5]){
    loop.observe(task(n));clock+=300;loop.observe(task(n+1,step(true)));
  }
  expect(loop.snapshot().slots.height?.method).toMatchObject({wins:2,adopted:false});
  expect(loop.observe(task(7))?.adopted).toBe(false);
});
it('cancels in-flight training on detach without resurrecting a late result',async()=>{
  let resolve!:()=>void;
  const latch=new Promise<void>(done=>{resolve=done});
  const {loop}=setup(async(...args)=>{await latch;return train(...args)});
  loop.observe(task(1));loop.observe(task(2));await Promise.resolve();
  loop.close();resolve();await loop.idle();expect(loop.snapshot().slots.height?.method).toBeUndefined();
});
it('backs off failed optimizers and cannot count two steps as two distinct tasks',async()=>{
  const {loop}=setup(async()=>{throw Error('offline')});
  loop.observe({...task(1),evidence:{steps:[step(),step()]}});expect(loop.snapshot().starts).toHaveLength(0);
  loop.observe(task(2));await loop.idle();for(let i=3;i<16;i++)loop.observe(task(i));
  expect(loop.snapshot().starts).toHaveLength(1);
});
it('prefers recorded alternatives with a real gain and keeps secrets/commands out of the input',()=>{
  const history=new RecoveryHistory(),e={...step().observedEffect!,skill:'take'};
  expect(recoveryInput({skill:'chat',text:'private'} as any,e)).toEqual({});
  const now=Date.now();
  const input=recoveryInput({skill:'take',item:'coal',count:2} as any,e,()=>[
    {x:1,y:64,z:4,observedAt:now-4_000_000},{x:1,y:64,z:5,observedAt:now}]);
  const s={...step(),...input,skill:'take',why:'没取到',observedEffect:e};
  const plan=history.incident(s,'ref',clock)!.plans[0];
  expect(plan.next.at).toEqual([1,64,5]);
  e.at=[1,64,5];s.outcome='ok';e.after.inventory={iron:2};expect(verifiedEffect(plan,s)).toBe(false);
  e.after.inventory={coal:2};expect(verifiedEffect(plan,s)).toBe(true);
});
it('uses actual fuel and rejects consuming the input or guessing an unknown inventory',()=>{
  const history=new RecoveryHistory(),e={...step().observedEffect!,skill:'smelt'};
  const s={...step(),skill:'smelt',why:'包里没有煤炭',observedEffect:e,practiceInput:{item:'oak_planks',fuel:'coal',count:8}};
  e.after.inventory={oak_planks:12};expect(history.incident(s,'k',clock)?.plans[0].probe).toBe('inventory');
  e.after.inventory.charcoal=1;expect(history.incident(s,'k',clock)?.plans[0].next.fuel).toBe('charcoal');
  e.after.inventory=null;expect(history.incident(s,'k',clock)).toBeUndefined();
});
it('accepts one measured face placement, not its reference block, footprint, or an occupied cell',()=>{
  const s=step(false),e=s.observedEffect!;
  e.skill=s.skill='build';
  const on=[{at:[20,29,5] as [number,number,number],face:'up' as const}];
  const call={skill:'build' as const,material:'torch',on};
  s.practiceInput=recoveryInput(call,e).practiceInput;
  expect(s.practiceInput).toEqual({item:'torch',count:1});
  const history=new RecoveryHistory();
  for(const text of ['一块都没放上:指名的那一面不是实心方块,贴不住','接近阶段受阻，尚未发出对该目标的放置']){
    s.detail={text};
    expect(history.incident(s,'x',clock)?.plans[0].next.at).toEqual([20,30,5]);
  }
  s.detail={text:'一块都没放上:没有一格空着，1 格被别的方块占着'};
  expect(history.incident(s,'x',clock)).toBeUndefined();
  expect(recoveryInput({...call,on:[...on,...on]},e)).toEqual({});
  expect(recoveryInput(call,{...e,at:null})).toEqual({});
  expect(recoveryInput({...call,temporary:true},e)).toEqual({});
});
it('separates 2D route failures from height misses and never treats wire Y=0 as a landing',()=>{
  const h=new RecoveryHistory(),s=step();s.practiceInput={horizontal:true,exact:false};
  s.observedEffect!.at=[20,0,5];s.detail={text:'走不过去: 找不到可行路线'};
  const incident=h.incident(s,'f',clock)!;
  expect(incident.frame.kind).toBe('horizontal-path');
  const plan=incident.plans[0];
  expect(plan.text).toContain('[20,5]');expect(plan.text).not.toContain('[20,0,5]');
  const ok=step(true);ok.observedEffect!.at=[20,0,5];ok.observedEffect!.after.position=[20,126,5];
  expect(verifiedEffect(plan,ok)).toBe(true);
  ok.practiceInput!.horizontal=false;expect(verifiedEffect(plan,ok)).toBe(false);
  s.practiceInput.exact=true;expect(h.incident(s,'exact',clock)).toBeUndefined();
});
it('recognizes a tunnel gap without mistaking water, spiral alignment, ore stops or a partial walk for completion',()=>{
  const h=new RecoveryHistory(),s=step(),e=s.observedEffect!;
  e.skill=s.skill='tunnel';
  const call={skill:'tunnel' as const,at:[20,30,5] as [number,number,number]};
  expect(recoveryInput({...call,spiral:true},e)).toEqual({});
  s.practiceInput=recoveryInput(call,e).practiceInput;
  for(const text of ['通道没挖通:再往前脚下就是水','螺旋楼梯起点错位','看见矿石，已停步']){
    s.detail={text};expect(h.incident(s,'x',clock)).toBeUndefined();
  }
  s.detail={text:'沿途线索：有缺口。竖井没到底:下面就是空的,再挖就是往下掉。'};
  const incident=h.incident(s,'blocked',clock)!;
  expect(incident.frame.kind).toBe('tunnel-gap');
  s.outcome='ok'; e.changed.position=true;e.after.position=[20,31,5];
  expect(verifiedEffect(incident.plans[0],s)).toBe(false);
  e.after.position=[20,30,5];
  expect(verifiedEffect(incident.plans[0],s)).toBe(true);
});

it('dirt that now reads as grass is scoped to one design version and anchor, not an arbitrary material substitution',()=>{
  const rows=[{kind:'wrong-block',pos:[1,2,3] as [number,number,number],expect:'minecraft:dirt',actual:'minecraft:grass_block[snowy=false]'}];
  const other={...rows[0],actual:'minecraft:stone'};
  const read=(v:string,x:number)=>soilConflictEvidence(v,[x,2,3],[...rows,other],()=>false)!;
  const a=read('v1',1);
  expect(a).toMatchObject({grown:1,recorded:0,exact:false,conflicts:2});
  expect(a.binding).not.toBe(read('v2',1).binding);
  expect(a.binding).not.toBe(read('v1',2).binding);
  expect(soilConflictEvidence('v1',[1,2,3],[other],()=>true)).toBeUndefined();
});
it('repeated soil conflicts trigger a read-only comparison, never clear permission or credit for just consuming materials',async()=>{
  const {loop}=setup(async()=>({order:['site-history','inspect'],revision:'c'.repeat(64),calls:4,trials:6}));
  const soil=(exact=false,binding='1'.repeat(64),recorded=1):RecoveryStep=>{
    const s=step();s.skill=s.observedEffect!.skill='build';s.observedEffect!.changed.inventory=true;
    s.practiceInput={site:{binding,conflicts:8,grown:5,recorded,exact}};
    s.outcome=exact?'ok':'fail';s.why='现场比蓝图多出 8 个冲突格';return s;
  };
  const fallback=new RecoveryHistory().incident(soil(false,'1'.repeat(64),0),'r',clock);
  expect(fallback?.frame.options).toEqual(['inspect']);
  loop.observe(task(1,soil()));loop.observe(task(2,soil()));await loop.idle();
  expect(loop.observe(task(3,soil()))?.applied).toBe('site-history');
  clock+=250;
  loop.observe(task(4,soil(true,'2'.repeat(64))));
  expect(loop.snapshot().slots['soil-drift']?.method?.wins).toBe(0);
  loop.observe(task(5,soil(true)));
  expect(loop.snapshot().slots['soil-drift']?.method?.wins).toBe(1);
  const plan=fallback!.plans[0];
  expect(verifiedEffect(plan,{...soil(),outcome:'ok'})).toBe(false);
  expect(verifiedEffect(plan,{...soil(true),outcome:'partial'})).toBe(false);
});

function placement(ok:boolean):RecoveryStep {
  const base=step();
  const e=base.observedEffect!;
  const target={name:'air',stateId:0};
  return {skill:'build',outcome:ok?'ok':'fail',detail:{text:ok?'放下了灯笼':'接近阶段受阻'},
    practiceInput:{item:'lantern',count:1},
    observedEffect:{...e,skill:'build',at:[5,67,5],
      before:{...e.before,position:[1,62,5],inventory:{lantern:1},target},
      after:{...e.after,position:ok?[4,65,5]:[1,62,5],inventory:ok?{}:{lantern:1},
        target:ok?{name:'lantern',stateId:3}:target},
      status:ok?'changed':'unchanged',changed:{target:ok,inventory:ok,position:ok,window:false}}};
}
async function pendingPlacement(){
  const {loop}=setup(async()=>({order:['inspect'],revision:'e'.repeat(64),calls:4,trials:6}));
  loop.observe(task(1,placement(false)));
  loop.observe(task(2,placement(false)));
  await loop.idle();
  expect(loop.observe(task(3,placement(false)))?.applied).toBe('inspect');
  clock+=500;
  return loop;
}
it.each(['blocked','partial'])('credits a final verified build in a %s task only to the recovery probe',async phase=>{
  const loop=await pendingPlacement();
  const s=placement(true);
  const receipt={...task(4),phase,evidence:{steps:[step(),s]}};
  loop.observe(receipt);
  loop.observe(receipt);
  expect(receipt.phase).toBe(phase);
  expect(s.observedEffect?.goalVerified).toBe(false);
  expect(loop.snapshot().slots.support?.method).toMatchObject({wins:1,adopted:false});
});
it.each(['unobserved-tail','no-consumption','sub-block','wrong-cell','unknown-before','foreign','partial-step','no-change'])
('does not learn from a mixed placement without complete final evidence (%s)',async variant=>{
  const loop=await pendingPlacement();
  const s=placement(true),e=s.observedEffect!;
  if(variant==='no-consumption')e.after.inventory={lantern:1};
  if(variant==='sub-block')e.after.position=[1.5,62,5];
  if(variant==='wrong-cell')e.at=[6,67,5];
  if(variant==='unknown-before')e.before.target=null;
  if(variant==='foreign')e.dimension='minecraft:other';
  if(variant==='partial-step')s.outcome='partial';
  if(variant==='no-change')e.changed.target=false;
  loop.observe({...task(4),phase:'blocked',evidence:{steps:[step(),s,...(variant==='unobserved-tail'?[{}]:[])]}});
  expect(loop.snapshot().slots.support?.method).toMatchObject({wins:0,adopted:false});
});

it.each([false,true])('diagnoses only the current leg for a distant destination (horizontal=%s)', horizontal=>{
  const h=new RecoveryHistory(),s=step();
  s.practiceInput={horizontal,exact:false};
  s.detail={text:'走不过去: 找不到可行路线'};
  s.observedEffect!.at=[-299,horizontal?0:68,-195];
  const old=step(true,-299);
  old.observedEffect!.after.position=[-299,68,-195];
  h.record(old,clock);
  const plan=h.incident(s,'far',clock)!.plans[0];
  expect(plan.text).toContain('西北约 361 格');
  expect(plan.text).toContain('[1,60,5]');
  expect(plan.text).not.toContain('sites');
  expect(plan.text).toContain(horizontal?'[-299,-195]':'[-299,68,-195]');
  expect(plan.next.at).toEqual(s.observedEffect!.at);
  expect(verifiedEffect(plan,step(true,5))).toBe(false);
  s.observedEffect!.at=[2,horizontal?0:61,4];
  expect(h.incident(s,'near',clock)!.plans[0].text).toContain('sites');
  s.practiceInput.exact=true;
  expect(h.incident(s,'precise',clock)).toBeUndefined();
});
