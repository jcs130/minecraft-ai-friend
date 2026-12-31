import { expect, it, vi } from 'vitest';
import { MinecraftPlanningSupport, complexMinecraftGoal, renderPlanAdvice } from '../core/planning-support.ts';
import { MinecraftAnalysisJobs, type MinecraftAnalysisReceipt } from '../core/analysis-jobs.ts';
import type { TaskReport } from '../core/executor.ts';
import type { MinecraftGoal } from '../core/goal-board.ts';
import type { MinecraftPlanningRequest } from '../src/contracts/planning.ts';

const suggestion={next:'核对入口',verify:'通行实测',alternative:'移至可达一侧'};
function goal(size=3):MinecraftGoal {
  return {slot:1,text:'修路',day:null,realTime:'T',revision:1,blueprint:null,at:123,
    plan:{readyAnnounced:false,steps:Array.from({length:size},(_,i)=>({
      do:'目标'+i,judgment:null,verify:null,state:'pending' as const,completedAt:null,evidence:null
    }))}};
}
const report=(taskId:number,skill='use',kind='blocked',code?:string)=>({
  report:{taskId,kind,text:'远处，先靠近',steps:[{skill,outcome:kind==='done'?'ok':'fail',code}]} as TaskReport,
});
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function setup() {
  const fixture={scope:'a',position:[1,4,7] as [number,number,number],goal:goal(),stock:vi.fn(()=>[['stone',24]] as [string,number][])};
  const published:MinecraftAnalysisReceipt[]=[];
  const jobs=new MinecraftAnalysisJobs(value=>published.push(value));
  const planner=new MinecraftPlanningSupport();
  const call=vi.fn(async (_input:MinecraftPlanningRequest,_signal:AbortSignal)=>suggestion);
  const send=(event:Parameters<MinecraftPlanningSupport['consider']>[0],at=10)=>
    planner.consider(event,jobs,call,()=>fixture,at);
  return {fixture,published,jobs,call,send,planner};
}
function stockCase() {
  const h=setup();
  const {fixture}=h;
  Object.assign(fixture,{inventoryRegistry:{wheat:{}}});
  fixture.goal.plan.steps[0]!.verify=[{source:'inventory',item:'wheat',count:{op:'>=',n:9}}];
  fixture.stock.mockReturnValue([...Array.from({length:16},(_,i):[string,number]=>['other_'+i,1]),['wheat',1]]);
  return h;
}
it('grounds the first exact inventory floor before sampling and rejects a remote total-as-shortfall',async()=>{
  const {call,send,published,fixture}=stockCase();
  call.mockResolvedValue({...suggestion,next:'确认现有小麦缺口为9，未成交前不重派。'});
  send({goal:fixture.goal});
  await tick();
  const input=call.mock.calls[0]?.[0];
  expect(input?.sampledStock).toHaveLength(16);
  expect(input?.goal?.checks[0]).toContain('wheat 实有1，目标至少9，还差8');
  expect(published[0]?.text).toContain('wheat 实有1，目标至少9，还差8');
  expect(published[0]?.text).not.toContain('缺口为9');
  expect(published[0]?.text).toContain('未成交前不重派');
  expect(published[0]?.text).toContain(suggestion.alternative);
  expect(fixture.goal.plan.steps[0]?.state).toBe('pending');
});
it('does not infer an empty bag when the inventory window is unsettled',async()=>{
  const {fixture,call,published,send}=stockCase();
  fixture.stock.mockReturnValue(undefined as never);
  call.mockResolvedValue({...suggestion,alternative:'还差 9 个。'});
  send({goal:fixture.goal});
  await tick();
  expect(call.mock.calls[0]?.[0].goal?.checks[0]).toContain('随身未核实');
  expect(published[0]?.text).toContain('随身未核实');
  expect(published[0]?.text).not.toMatch(/还差|实有/);
});
it('discards stock-specific advice when the relevant item changes in flight',async()=>{
  const {fixture,call,published,send}=stockCase();
  const waiting=Promise.withResolvers<typeof suggestion>();
  call.mockReturnValueOnce(waiting.promise);
  send({goal:fixture.goal});
  await tick();
  fixture.stock.mockReturnValue([['wheat',9]]);
  waiting.resolve(suggestion);
  await tick();
  expect(published).toEqual([]);
});
it('keeps advice when unrelated items change and does not count a surplus as proof of a sale',async()=>{
  const {fixture,call,published,send}=stockCase();
  fixture.stock.mockReturnValue([['wheat',10]]);
  const waiting=Promise.withResolvers<typeof suggestion>();
  call.mockReturnValueOnce(waiting.promise);
  send({goal:fixture.goal});
  await tick();
  fixture.stock.mockReturnValue([['torch',3],['wheat',10]]);
  waiting.resolve({...suggestion,next:'需要先核对两名商人的身份'});
  await tick();
  expect(published[0]?.text).toContain('wheat 实有10，目标至少9，已够');
  expect(published[0]?.text).toContain('需要先核对两名商人');
  expect(fixture.goal.plan.steps[0]?.state).toBe('pending');
});
it('leaves aggregate, upper-bound and ambiguous inventory criteria to the normal verifier',async()=>{
  for (const item of ['free_slots','planks','unknown','wheat']) {
    const {fixture,call,published,send}=stockCase();
    fixture.goal.plan.steps[0]!.verify=[{source:'inventory',item,count:{op:item==='wheat'?'<=':'>=',n:9}}];
    send({goal:fixture.goal});
    await tick();
    expect(call.mock.calls[0]?.[0].goal?.checks[0]).toContain('"source":"inventory"');
    expect(published[0]?.text).not.toContain('实有');
  }
});
it('uses a confirmed zero only for known exact items and leaves other steps untouched',async()=>{
  const {fixture,call,send,published}=stockCase();
  fixture.stock.mockReturnValue([['wheat_seeds',73]]);
  send({goal:fixture.goal});
  await tick();
  expect(call.mock.calls[0]?.[0].goal?.checks[1]).toBe('待验');
  expect(published[0]?.text).toContain('wheat 实有0，目标至少9，还差9');
});
it('does not reinterpret a combined prerequisite as a single quantity or bypass dependencies',async()=>{
  for (const locked of [true,false]) {
    const {fixture,call,published,send}=stockCase();
    const first=fixture.goal.plan.steps[0]!;
    if (locked) first.dependsOn=['other'];
    else first.verify!.push({source:'inventory',item:'torch',count:{op:'>=',n:2}});
    send({goal:fixture.goal});
    await tick();
    expect(call.mock.calls[0]?.[0].goal?.checks[0]).toContain('"source":"inventory"');
    expect(published[0]?.text).not.toContain('实有');
  }
});
it('selects active complex goals, keeping short independent actions local',()=>{
  expect(complexMinecraftGoal(goal(1))).toBe(false);
  expect(complexMinecraftGoal(goal(2))).toBe(false);
  const g=goal(2);
  g.plan.steps[1]!.dependsOn=['a'];
  expect(complexMinecraftGoal(g)).toBe(true);
  expect(complexMinecraftGoal({...g,status:'paused'})).toBe(false);
  expect(complexMinecraftGoal({...g,recheckHold:true})).toBe(false);
  expect(complexMinecraftGoal(goal(3))).toBe(true);
  const h=goal();h.plan.steps[0]!.state='verified';
  expect(complexMinecraftGoal(h)).toBe(false);
});
it('offers a single read-only suggestion without blocking the action lane or updating progress', async()=>{
  const {send,fixture,jobs,call,published}=setup();
  const original=structuredClone(fixture.goal);
  expect(send({goal:{...goal(),slot:2}})).toBeUndefined();
  expect(send({goal:fixture.goal})?.trigger).toBe('complex-goal');
  expect(send({goal:fixture.goal})).toBeUndefined();
  expect(call).not.toHaveBeenCalled();
  expect(jobs.hasAnyActive('planning')).toBe(false);
  expect(jobs.hasActive('planning')).toBe(true);
  await tick();
  expect(call).toHaveBeenCalledOnce();
  expect(fixture.goal).toEqual(original);
  expect(published[0]?.text).toContain('未执行、未验收');
  expect(published[0]?.status).toBe('completed');
  expect(send({goal:fixture.goal},120000)).toBeUndefined();
});
it('does not count duplicate IDs, passive reads, transient failures, damage or unrelated work',async()=>{
  const {send,fixture,call}=setup();
  for (const id of [1,2]) {
    send(report(id,'look'));
    send(report(id,'attack'));
    send(report(id,'build','blocked','queue.pending'));
    send({...report(id),report:{...report(id).report,hurt:true} as TaskReport});
    send(report(8,'craft'));
    send(report(id,'use','cancelled'));
  }
  expect(fixture.stock).not.toHaveBeenCalled();
  send(report(10,'use'));
  expect(send(report(11,'menu_click'))?.trigger).toBe('repeated-block');
  send(report(12,'use'));
  await tick();
  expect(call).toHaveBeenCalledOnce();
  expect(call.mock.calls[0]?.[0].attempts.map(x=>x.id)).toEqual([10,11]);
  expect(send(report(13),80_000)).toBeUndefined();
});
it('separates worlds, revisions, time windows and distant interactions',async()=>{
  const {fixture,send,call}=setup();
  send(report(10));fixture.scope='b';send(report(11));
  fixture.goal.revision=2;send(report(12));
  fixture.position=[1,80,6];send(report(13));
  send(report(14),130000);
  await tick();expect(call).not.toHaveBeenCalled();
  expect(send(report(15),130010)).toBeDefined();
  await tick();expect(call).toHaveBeenCalledOnce();
});
it.each(['world','progress','revision','distance','succeeded','cancelled'])('discards late advice after %s', async(reason)=>{
  const {fixture,send,call,jobs,published}=setup();
  const paused=Promise.withResolvers<typeof suggestion>();
  call.mockReturnValueOnce(paused.promise);
  send(report(1));send(report(2));
  await tick();
  expect(call).toHaveBeenCalledOnce();
  if (reason==='world') fixture.scope='elsewhere';
  if (reason==='progress') fixture.goal.progress={current:2,total:3,unit:null};
  if (reason==='revision') fixture.goal.revision=2;
  if (reason==='distance') fixture.position=[30,4,7];
  if (reason==='succeeded') send(report(3,'use','done'));
  if (reason==='cancelled') jobs.cancelAll();
  paused.resolve(suggestion);
  await tick();
  expect(published).toEqual([]);
});
it('uses bounded evidence, omits unrelated private fields and unconfirmed inventory',async()=>{
  const {fixture,send,call}=setup();
  fixture.goal.text='修路 player:Someone /msg example never_send';
  fixture.stock.mockReturnValueOnce(undefined as never);
  const err={refused:{skill:'build',reason:'missing side; api_key=hidden-token'}};
  send(err);send(err);
  await tick();
  const sample=call.mock.calls[0]?.[0];
  expect(sample?.attempts[0]?.blocked).toContain('missing side');
  expect(JSON.stringify(sample)).not.toMatch(/Someone|never_send|example|hidden-token|sampledStock/);
});
it('does not let an inspection-only receipt clear the unresolved interaction',async()=>{
  const h=setup();
  h.send(report(1));
  const inspected=report(2,'use','done');
  inspected.report.steps![0]!.observation={kind:'merchant-window',action:'inspect',tradeSubmitted:false};
  expect(h.send(inspected)?.trigger).toBe('repeated-block');
  await tick();
  expect(h.call.mock.calls[0]![0].attempts.at(-1)?.code).toBe('merchant.inspection-only');
  const ok=setup();
  ok.send(report(1));
  ok.send(report(2,'use','done'));
  expect(ok.send(report(3))).toBeUndefined();
  expect(ok.call).not.toHaveBeenCalled();
});
it('never asks for another goal when repeated verification belongs to a different slot', async()=>{
  const h=setup();
  const nope={refused:{skill:'verify_goal',goalSlot:7,reason:'no progress'}};
  h.send(nope);h.send(nope);
  expect(h.fixture.stock).not.toHaveBeenCalled();
  const own={refused:{...nope.refused,goalSlot:1}};
  h.send(own);
  expect(h.send(own)?.trigger).toBe('repeated-block');
  await tick();
  expect(h.call).toHaveBeenCalledOnce();
});
it('skips new reviews while work is running and drops a recommendation when another order starts',async()=>{
  const h=setup();
  const work={pendingWork:44 as number|undefined};
  Object.assign(h.fixture,work);
  expect(h.send({goal:h.fixture.goal})).toBeUndefined();
  expect(h.call).not.toHaveBeenCalled();
  const later=Promise.withResolvers<typeof suggestion>();
  h.call.mockReturnValueOnce(later.promise);
  Object.assign(h.fixture,{pendingWork:undefined});
  h.send({goal:h.fixture.goal});
  await tick();
  Object.assign(h.fixture,{pendingWork:45});
  later.resolve(suggestion);
  await tick();
  expect(h.call).toHaveBeenCalledOnce();
  expect(h.published).toEqual([]);
});
it('uses a local check for outstanding receipts even with a custom provider',async()=>{
  const h=setup();
  h.fixture.goal.plan.steps[0]!.judgment='原单未决';
  h.send({goal:h.fixture.goal});
  await tick();
  expect(h.call).not.toHaveBeenCalled();
  expect(h.published[0]?.text).toContain('不重派');
  expect(h.published[0]?.text).toContain('实测');
});
it('does not clear a merchant failure when the client closed the inspection before cleanup',async()=>{
  const h=setup();
  h.send(report(1));
  const inspected=report(2,'use','done');
  inspected.report.steps![0]!.observation={kind:'merchant-window',action:'inspect',tradeSubmitted:false};
  inspected.report.steps!.push({skill:'menu_close',outcome:'noop'} as NonNullable<TaskReport['steps']>[number]);
  expect(h.send(inspected)?.trigger).toBe('repeated-block');
  await tick();
  expect(h.call.mock.calls[0]![0].attempts.at(-1)?.code).toBe('merchant.inspection-only');
});
it('rejects unusable advice',()=>{
  for (const next of ['','a'.repeat(341),'/op x','https://example.invalid']) {
    expect(()=>renderPlanAdvice({...suggestion,next})).toThrow();
  }
});
