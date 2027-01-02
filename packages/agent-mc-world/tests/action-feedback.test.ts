import { afterEach, expect, it, vi } from 'vitest';
import { ActionWindow, actionFeedback, actionStateText, focusAfterBlock, unavailableVoiceChoices, visibleEngagement } from '../core/action-feedback.ts';
import { exactServerRead, matchingReadIds, type ServerQueryDefinition } from '../core/server-query.ts';
import { playerCommandTool } from '../core/player-command.ts';
import { expiredHoldNotice, parseGoal, type MinecraftGoal } from '../core/goal-board.ts';
import { StationarySurvey } from '../core/observe-reuse.ts';
import { methodHarness } from './method-harness.ts';
import { readToolHelp } from '../src/client/tool-help.ts';
import { minecraftToolDecls } from '../core/world-declarations.ts';

it('separates client acceptance from a verified command effect without relying on prose',()=>{
  const data={status:'client_submitted',effect:'unverified'};
  expect(actionFeedback({text:'done',data})).toEqual({outcomeKind:'ok',code:'client_submitted'});
  expect(actionFeedback({text:'client_submitted'})).toEqual({outcomeKind:'ok'});
  expect(actionFeedback({text:'accepted',failed:true,data}).outcomeKind).not.toBe('ok');
});
const clean: Array<() => void> = [];
afterEach(() => { while (clean.length) clean.pop()!(); vi.useRealTimers(); });
it('marks active travel in a fresh ordinary terrain sweep without hiding facts or interrupting recovery',async()=>{
  const {exec,call,bot}=rig();
  const base=exec.status();
  const queue={...base,running:{id:41,skill:'goto',stepIndex:0}} as any;
  vi.spyOn(exec,'status').mockImplementation(()=>queue);
  const fan={mode:'rays',rays:[[0,0,8],[0,-90,8],[0,90,8],[0,180,8]]};
  const observe=async(extra={})=>{
    bot.entity.position.x++;
    return await call('mc_observe',{...fan,...extra});
  };
  const first=await observe();
  expect(first.text).toContain('#41 goto 执行中');
  expect(first.text).toContain('end_turn');
  expect(first.data.summaryPoll).toBeUndefined();
  expect(first.data.changed).toBe(true);
  expect(first.data.readout).toEqual(first.meta.observation);
  expect(first.text).toContain('clearBearings');
  queue.running.skill='find';
  expect((await observe()).text).toContain('#41 find 执行中');
  queue.hold='rescue';
  expect((await observe()).text).not.toContain('end_turn');
  queue.hold=null;
  expect((await observe({detail:'full'})).data.rays).toHaveLength(4);
  expect((await observe({rays:[[0,0,8]]})).text).not.toContain('end_turn');
  bot.health=7;
  expect((await observe()).text).not.toContain('end_turn');
  bot.health=20;
  queue.running.skill='flee';
  expect((await observe()).text).not.toContain('end_turn');
});
function rig() {
  const r = methodHarness('1.21.11');
  clean.push(r.close);
  const call = async (name: string, args: Record<string, unknown>) => await r.world.tools().find(t => t.name === name)!
    .handler(args, {role:'test',log:r.host.log,round:3}) as any;
  return { ...r, call };
}
it('diagnoses structured outcomes independent of receipt words and never labels a denied submission successful', () => {
  const text = 'VOICE_BUSY';
  expect(actionFeedback({text}).outcomeKind).toBe('ok');
  for (const [code, expected] of Object.entries({ CHAT_RATE_LIMITED:'fail_cooldown', CAST_COOLDOWN:'fail_cooldown',
    body_busy:'fail_busy', VOICE_BUSY:'fail_busy', 'queue.pending':'fail_duplicate', login_required:'fail_auth_guard',
    invalid_spatial_query:'fail_schema' })) {
    expect(actionFeedback({ text:'', failed:true, data:{code} }).outcomeKind).toBe(expected);
  }
  expect(actionFeedback({ text:'', failed:true, meta:{ admission:{kind:'correction'} } }).outcomeKind).toBe('fail_schema');
  expect(actionFeedback({ text:'', data:{ status:'reused' } }).outcomeKind).toBe('ok_reused');
});
it('stops the third matching busy draft without extending cooldown or blocking another target, new evidence or another World', () => {
  const w = new ActionWindow(), outcome = { text:'', failed:true as const, data:{code:'body_busy'} };
  for (const id of ['other','changed','expired','blocked']) {
    expect(w.note('A',id,outcome,0).terminalNoRetry).toBeUndefined();
    expect(w.note('A',id,outcome,500).terminalNoRetry).toBe(true);
  }
  expect(w.check('A','different',true,900)).toBeNull();
  expect(w.check('A','blocked',true,900)).toMatchObject({failed:true,feedback:{throttled:true},data:{sent:false,terminal:true}});
  expect(w.check('A','changed',false,900)).toBeNull();
  expect(w.check('A','changed',true,950)).toBeNull();
  expect(w.check('A','expired',true,10_000)).toBeNull();
  w.note('A','other',outcome,11000); w.note('A','other',outcome,11001);
  expect(w.check('B','other',true,11002)).toBeNull();
});
it('invalidates a compact admission poll on actual queue change and never hides explicit or historical reads', async () => {
  vi.useFakeTimers();
  const r = rig();
  const a = await r.call('mc_do',{steps:[{skill:'control',keys:['sneak'],durationMs:2000,mode:'ground'}]});
  expect(a.execution).toMatchObject({terminal:false,phase:'accepted'});
  expect(a.text).toContain('[队列]');
  const poll = await r.call('mc_queue',{});
  expect(poll.feedback).toMatchObject({outcomeKind:'ok_reused',redundantPoll:true});
  expect(poll.text).toContain('刚受理');
  r.bot.entity.position.x = 6;
  const next = await r.call('mc_queue',{});
  expect(next.data.current.running.pos.x).toBe(6);
  expect(next.feedback.terminalNoRetry).toBe(true);
  expect((await r.call('mc_queue',{detail:'full'})).feedback?.redundantPoll).toBeUndefined();
  r.exec.submitDetailed([{skill:'chat',text:'hold'}],'append');
  const changed = await r.call('mc_queue',{});
  expect(changed.feedback?.redundantPoll).toBeUndefined();
  expect(changed.data.current.waiting).toHaveLength(1);
});
it('spares a running task when a model resubmits the identical request repeatedly', async () => {
  vi.useFakeTimers();
  const r = rig();
  const args = {steps:[{skill:'control',keys:['sneak'],durationMs:2000,mode:'ground'}]};
  await r.call('mc_do',args);
  const before = r.exec.status();
  const a = await r.call('mc_do',args);
  expect(actionFeedback(a)).toMatchObject({outcomeKind:'fail_duplicate',terminalNoRetry:true});
  const b = await r.call('mc_do',args);
  expect(b.feedback.terminalNoRetry).toBe(true);
  expect((await r.call('mc_do',args)).feedback).toMatchObject({outcomeKind:'fail_duplicate',throttled:true});
  expect(r.exec.status()).toEqual(before);
});
it('emits a bounded, time-aware state and drops expired gate data', () => {
  const queue = {observedAt:1000,waiting:[],hold:null,running:{ id:12,stepIndex:1,stepCount:2,skill:'goto',pos:null,count:null,
    elapsedMs:3000,taskElapsedMs:3000,travel:{destination:[-408,-512],dimension:'test'} }};
  const state = {at:1000,gates:[{tool:'chat',until:40000},{tool:'cast:sample',until:13000},{tool:'voice',busy:true as const}]};
  expect(actionStateText(queue,state,2000)).toBe('[STATE] busy_task=#12 goto(-408,-512) 4s\n冷却: mc_chat(38s),mc_voice(busy) | 暂不可用: mc_cast:sample(11s)');
  expect(actionStateText(queue,{...state,gates:[{tool:'voice',busy:true}]},2000)).not.toContain('技能');
  expect(actionStateText(queue,{...state,gates:[{tool:'cast:s',until:2050}]},2050)).not.toContain('技能');
  expect(actionStateText(queue,state,15000)).toBeNull();
  expect(actionStateText(queue,{...state,gates:[{tool:'voice',until:3000}]},4000)).not.toContain('voice');
});
it('restricts unavailability wording to the actual cooling spells and removes expired timers', () => {
  const q={observedAt:1000,waiting:[],hold:null,running:null};
  const state={at:1000,gates:[{tool:'cast:sample',until:3200},{tool:'cast:other',until:1600}]};
  const line=actionStateText(q,state,1300,'mymc');
  expect(line).toContain('暂不可用: mymc_cast:sample(2s),mymc_cast:other(1s)\n上方技能尚未就绪。');
  expect(actionStateText(q,state,1700)).not.toContain('other');
  expect(actionStateText(q,{...state,gates:[{tool:'chat',until:1300}]},1100)).not.toContain('暂不可用');
});
it('routes only canonical single-meaning reads before a busy body and never retries via chat', async () => {
  const def: ServerQueryDefinition = { id:'sample', description:'sample', argumentsSchema:{type:'array',minItems:1,maxItems:1,items:{type:'string'}},
    command: args => args[0] === 'mine' ? '/fixture status mine' : null, matchReply: () => null };
  const read = '/fixture status mine';
  expect(exactServerRead(read,[def])).toEqual({query:'sample',arguments:['mine']});
  expect(exactServerRead(read,[def,def])).toBeNull();
  expect(exactServerRead(read,[])).toBeNull();
  for (const line of [read+' now',read+'\n/fixture transfer','/fixture transfer mine','/fixture status unknown'])
    expect(exactServerRead(line,[def])).toBeNull();
  const bot = { _client:{state:'play'}, chat:vi.fn() };
  const tool = playerCommandTool({ currentBot:()=>bot as never, rules:()=>({commands:true}) as never, busy:()=>true,
    routeRead: command => exactServerRead(command,[def]) ? Promise.resolve({ text:'query', failed:true as const }) : null });
  expect(await tool.handler({action:'run',command:read},{} as never)).toMatchObject({text:'query',failed:true});
  expect(await tool.handler({action:'run',command:'/fixture transfer mine'},{} as never)).toMatchObject({data:{reason:'body_busy'}});
  expect(bot.chat).not.toHaveBeenCalled();
});
it('keeps revision checks and attribution, only relaxes the optional revision explanation', () => {
  const revise = {slot:1,expectedRevision:2,text:'new goal',plan:[{do:'inspect',judgment:'observed'}]};
  expect(parseGoal({ revise })).toMatchObject({kind:'revise',reason:'修订计划，未提供原因'});
  expect(parseGoal({revise:{...revise,expectedRevision:0}})).toHaveProperty('error');
  const defs = minecraftToolDecls();
  const params = (name:string) => defs.find(t=>t.name===name)!.parameters as any;
  expect(Object.keys(params('mc_do').properties)[0]).toBe('queue');
  expect(params('mc_goal').properties.revise.required).not.toContain('reason');
  expect(params('mc_goal').properties.drop.anyOf ?? params('mc_goal').properties.drop.required).toBeDefined();
});
it('does not close a held goal or flag active work and recently blocked goals', () => {
  const time = 90_000_000;
  const old = {slot:3,at:1,status:'blocked',blockerReason:'等待队友',plan:{steps:[]}} as unknown as MinecraftGoal;
  expect(expiredHoldNotice([old],time)).toContain('#3 v1');
  expect(old.status).toBe('blocked');
  for (const other of [{status:'active' as const},{lastProgressAt:time-1000},{blockedSince:time-5000},{blockerReason:'need more wood'}]) {
    expect(expiredHoldNotice([{...old,...other}],time)).toBeNull();
  }
});

it('only omits a registered final format flag, including on reads with subjects', () => {
  const def:ServerQueryDefinition={id:'view',description:'view',commandRoute:{optionalFormatFlag:'--structured'},
    argumentsSchema:{type:'array',minItems:1,maxItems:1,items:{type:'string'}},
    command: a=>a.length===1&&a[0]==='ore'?'/fixture view ore --preview --structured':null,matchReply:()=>null};
  const plain={...def,command:a=>a.length===1&&a[0]==='ore'?'/fixture view --preview ore --structured':null} satisfies ServerQueryDefinition;
  const line='/fixture view --preview ore';
  for(const form of [line,line+' --structured']) {
    expect(exactServerRead(form,[plain,{...plain,id:'other',commandRoute:false}])).toEqual({query:'view',arguments:['ore']});
    expect(exactServerRead(form,[plain,plain])).toBeNull();
  }
  expect(exactServerRead(line,[{...plain,commandRoute:undefined}])).toBeNull();
  for(const bad of ['/fixture view ore','/fixture view other',line+' --structured --structured',line+'\n/fixture change',line+' --apply'])
    expect(exactServerRead(bad,[def,plain])).toBeNull();
});

it('keeps an executor refusal out of schema corrections even if it offers remediation', () => {
  for (const rule of ['extension.admission','take.capacity','build.missingMaterial','flight.landing-unavailable']) {
    expect(actionFeedback({ failed:true, text:'', data:{status:'blocked',reason:rule},
      meta:{admission:{kind:'correction',rule}} })).toEqual({outcomeKind:'fail_precondition',code:rule});
  }
  expect(actionFeedback({ failed:true,text:'',data:{status:'invalid_arguments',reason:'steps.illegal'},
    meta:{admission:{kind:'correction',rule:'steps.illegal'}} }).outcomeKind).toBe('fail_schema');
});

it('announces an exhausted write window without opening a fresh one or disabling reads', () => {
  const r=rig(), world=r.world as any;
  expect(world.memoryWindow).toBeUndefined();
  expect(world.actionReadiness(Date.now()).gates).toEqual([]);
  expect(world.memoryWindow).toBeUndefined();
  const win=world.activeMemoryWindow();
  win.attempts=win.limit-1;
  win.pending=1;
  const sample=world.actionReadiness(3000);
  expect(actionStateText(undefined,sample,3000)).toContain('mc_memory:write(busy)');
  expect(win.attempts).toBe(win.limit-1);
  win.pending=0;
  expect(world.actionReadiness(4000).gates).toEqual([]);
  win.attempts=win.limit;
  world.connectionGeneration++;
  expect(world.actionReadiness(5000).gates).toEqual([]);
  expect(world.memoryWindow).toBe(win);
});
it('keeps pending nutrition separate from decisions and forgets stale samples', () => {
  const meal={food:0,candidates:0,paused:3}, sample={at:3000,meal,gates:[{tool:'cast:test',until:8500}]};
  const header=actionStateText(undefined,sample,3000)!;
  expect(header).toContain('饥饿0/20 常规候选0 暂停3 先找补给');
  const checked=actionStateText(undefined,{...sample,meal:{...meal,optionsChecked:true}},3000)!;
  expect(checked).toContain('已查补给');
  expect(checked).not.toContain('options food');
  expect(header.split('\n')).toHaveLength(3);
  expect(actionStateText(undefined,{...sample,meal:{...meal,pending:true}},3000)).toContain('进食待核');
  expect(actionStateText(undefined,sample,14000)).toBeNull();
  expect(actionStateText(undefined,{...sample,meal:{...meal,food:21}},3000)).not.toContain('饥饿');
});

it('labels throttled and unchanged observations from structured state even when the text was clipped', () => {
  expect(actionFeedback({text:'', data:{status:'throttled'}})).toMatchObject({throttled:true,outcomeKind:'ok_reused'});
  expect(actionFeedback({text:'', failed:true, data:{status:'throttled'}})).toMatchObject({
    throttled:true,outcomeKind:'fail_cooldown',terminalNoRetry:true,
  });
  expect(actionFeedback({text:'', data:{status:'unchanged'}})).toMatchObject({outcomeKind:'ok_reused'});
  expect(actionFeedback({text:'throttled',data:{status:'complete'}})).toEqual({outcomeKind:'ok'});
});

it('returns fresh hit evidence but does not count crouching in front of the same face as a new decision', async () => {
  const {call,bot,set} = rig();
  set(0,65,-2,'stone');
  const rays={mode:'rays', rays:[[0,0,5],[0,90,5]]};
  const initial=await call('mc_observe',rays);
  expect(initial.data.summary.blockHits).toBe(1);
  bot.entity.eyeHeight=1.27;
  const crouch=await call('mc_observe',rays);
  expect(crouch.data).toMatchObject({changed:true,summaryPoll:'same_ray_hits',summary:initial.data.summary});
  expect(crouch.data.readout.revision).not.toBe(initial.data.readout.revision);
  expect(crouch.meta.observation).toEqual(crouch.data.readout);
  expect(actionFeedback(crouch)).toMatchObject({outcomeKind:'ok_reused'});
  bot.entity.eyeHeight=1.62;
  const rest=await call('mc_observe',rays);
  expect(rest.feedback).toMatchObject({terminalNoRetry:true,outcomeKind:'ok_reused'});
  // A second ray changes, leaving the first hit unchanged.
  set(-3,65,0,'glass');
  const changed=await call('mc_observe',rays);
  expect(changed.data.summary.blockHits).toBe(2);
  expect(changed.data.summaryPoll).toBeUndefined();
  expect(actionFeedback(changed).outcomeKind).toBe('ok');
  bot.health-=1;
  bot.entity.eyeHeight=1.27;
  const injury=await call('mc_observe',rays);
  expect(injury.data.summaryPoll).toBeUndefined();
  expect(injury.feedback?.terminalNoRetry).not.toBe(true);
  const full=await call('mc_observe',{...rays,detail:'full'});
  expect(full.data.rays).toHaveLength(2);
  expect(full.feedback?.terminalNoRetry).not.toBe(true);
});

it('distinguishes argument and admission rejections from command execution errors without sending',async()=>{
  const bot={_client:{state:'play'},chat:vi.fn()};
  const tool=playerCommandTool({currentBot:()=>bot as never,rules:()=>({commands:true}) as never,
    busy:()=>false,commandAdmission:()=> 'a different task is still active'});
  const run=async(command:string)=>actionFeedback(await tool.handler({action:'run',command},{} as never) as any);
  expect((await run('invalid')).outcomeKind).toBe('fail_schema');
  expect((await run('/login')).outcomeKind).toBe('fail_auth_guard');
  expect((await run('/apply')).outcomeKind).toBe('fail_precondition');
  expect(bot.chat).not.toHaveBeenCalled();
});

it('respects a one-tool selector with a valid upper bound and still reports the nearest advertised name',()=>{
  const schema={name:'mc_bags',description:'read',parameters:{type:'object'}};
  const tools=[schema];
  expect(readToolHelp(tools,{name:'mc_bags',limit:5})).toEqual(readToolHelp(tools,{name:'mc_bags'}));
  const missing=readToolHelp(tools,{name:'mc_bag',limit:3});
  expect(missing.failed).toBe(true);
  expect(missing.text).toContain('mc_bags');
  for (const args of [{name:'mc_bags',limit:9},{limit:2},{name:'mc_bags',query:'items'},{path:'/a'}])
    expect(actionFeedback(readToolHelp(tools,args)).outcomeKind).toBe('fail_schema');
});

it('retains height guidance briefly only for the same scope and adds live stock only for an unqueued meal',()=>{
  const w=new ActionWindow();
  w.recordFootingMiss('a',200);
  expect(w.recentFootingMiss('a',199)).toBe(false);
  expect(w.recentFootingMiss('b',201)).toBe(false);
  expect(w.recentFootingMiss('a',90199)).toBe(true);
  expect(w.recentFootingMiss('a',90200)).toBe(false);
  const ready={at:200,checkFooting:true as const,gates:[],routineItem:'bread'};
  const none = {at:200,checkFooting:true as const,noRoutineFood:true as const,
    gates:[{tool:'cast:heal',until:3000}]};
  const state = actionStateText(undefined,none,300)!;
  expect(state).toContain('可用常规口粮 0');
  expect(state.split('\n').length).toBeLessThanOrEqual(3);
  expect(state.length).toBeLessThanOrEqual(148);
  const label=actionStateText(undefined,ready,300)!;
  expect(label).toContain('口粮候选 bread');
  expect(label).toContain('[x,z]');
  expect(actionStateText(undefined,{...ready,routineItem:'bad\ncommand'},300)).not.toContain('口粮候选');
  expect(actionStateText({running:null,hold:'combat',waiting:[{id:1,skill:'eat'}],observedAt:200},ready,300)).not.toContain('bread');
  expect(actionStateText(undefined,ready,10200)).toBeNull();
});

it('only discloses a known combat category, never an arbitrary hold reason',()=>{
  const q={running:null,waiting:[{id:3,skill:'goto'}],observedAt:50};
  expect(actionStateText({...q,hold:'战斗:private'},undefined,60)).toBe('[STATE] busy_task=held(自动战斗) +1 #3:goto\n已接战，队列保留。勿重发同目标攻击或原任务。');
  const live=actionStateText({...q,hold:'正在跟怪打'},{at:50,checkFooting:true,gates:[{tool:'chat',until:9_000}]},60)!;
  expect(live).toContain('队列保留');
  expect(live).toContain('mc_chat');
  expect(live).not.toContain('[x,z]');
  for(const rule of ['combat.already-engaging','combat.already-escaping','queue.pending']){
    expect(actionFeedback({text:'',failed:true,meta:{admission:{rule}}}))
      .toMatchObject({outcomeKind:'fail_duplicate',code:rule,terminalNoRetry:true});
  }
  expect(actionFeedback({text:'',failed:true,meta:{admission:{kind:'repeat',rule:'navigation.repeated-blocked-target'}}}))
    .not.toHaveProperty('terminalNoRetry');
  expect(actionStateText({...q,hold:'private'},undefined,60)).toBe('[STATE] busy_task=held +1 #3:goto');
});

it('recognizes a reordered set and subsets of site evidence, not unseen locations or a changed support', async () => {
  const { call, set, bot } = rig();
  const a = [0,64,-1], b = [1,64,-1], other = [0,64,-2];
  const scan = (...sites:number[][]) => call('mc_observe',{mode:'sites',sites});
  const first = await scan(a,b);
  expect(first.data.summaryPoll).toBeUndefined();
  bot.entity.yaw = 1;
  const swapped = await scan(b,a);
  expect(swapped.data).toMatchObject({summaryPoll:'same_site_samples', changed:true});
  expect(swapped.data.summary.sites.map((s:any)=>s.at)).toEqual([b,a]);
  expect(swapped.meta.observation).toEqual(swapped.data.readout);
  expect(actionFeedback(swapped).outcomeKind).toEqual('ok_reused');
  expect((await scan(a)).data.summaryPoll).toBe('same_site_samples');
  const third = await scan(other);
  expect(third.data.summaryPoll).toBeUndefined();
  expect(third.text).not.toContain('仅视角微动');
  set(0,64,-1,'stone');
  const obstructed = await scan(a);
  expect(obstructed.data.summary.sites[0].target).toBe('stone');
  expect(obstructed.data.summaryPoll).toBeUndefined();
  bot.health = 18;
  expect((await scan(a,b)).data.summaryPoll).toBeUndefined();
  const full=await call('mc_observe',{mode:'sites',sites:[b],detail:'full'});
  expect(full.data.sites).toHaveLength(1);
  expect(full.data.summaryPoll).toBeUndefined();
  expect((await scan(a,b)).data.summaryPoll).toBeUndefined();
});

it.each(['summary','full'])('makes the actual cost and limits of a large dense scan visible before paging (%s)', async detail => {
  const { call, bot } = rig();
  const args = { mode:'voxels',bounds:[-10,-2,-10,10,14,10],detail };
  let r=await call('mc_observe',args);
  for(let page=0;page<3;page++) {
    const view=JSON.parse(r.text);
    expect(view.scan).toMatchObject({absoluteBounds:[-10,62,-10,10,78,10]});
    expect(view.scan.minimumMorePages).toBe(Math.ceil(r.data.readout.remainingCount / 512));
    expect(view.scan.hint).toContain('sites');
    expect(r.text.indexOf('"scan"')).toBeLessThan(r.text.indexOf('"next_safe_read"'));
    expect(r.meta.observation).toEqual(r.data.readout);
    expect(view.next_safe_read.cursor).toEqual(r.data.next_safe_read.cursor);
    expect(r.data.scan).toBeUndefined();
    const cursor=view.next_safe_read.cursor;
    bot.entity.position.x+=1;
    r=await call('mc_observe',view.next_safe_read);
    expect(r.data.next_safe_read.cursor).not.toEqual(cursor);
  }
  const small=await call('mc_observe',{mode:'voxels',bounds:[-2,-1,-2,2,1,2],detail});
  expect(JSON.parse(small.text).scan).toBeUndefined();
  const visible=await call('mc_observe',{...args,format:'visible'});
  expect(JSON.parse(visible.text).scan).toBeUndefined();
});

it('reports absolute page coverage and restarts, not the entire requested volume, and can always continue', async () => {
  const { call } = rig();
  const first = (top:number) => call('mc_observe',{mode:'voxels',format:'dense',bounds:[-6,-6,-6,6,top,6]});
  for(const top of [8,10,16]) {
    const r = await first(top);
    expect(r.failed).toBeFalsy();
    const v=JSON.parse(r.text);
    expect(v.summary.pageBounds).toEqual([-6,58,-6,6,60,6]);
    expect(v.summary.headLayerIncluded).toBe(false);
    expect(v.note).toContain('脚部层 Y=64');
    expect(v.note.length).toBeLessThan(130);
    expect(v.note).toContain('未知');
    expect(v.readout.interpretation).toBeUndefined();
    expect(v.readout.continuationAvailable).toBeUndefined();
    expect(v.scan.hint).toContain('sites');
    expect(v.readout.remainingCount).toBe(r.data.readout.remainingCount);
    expect(r.meta.observation).toEqual(r.data.readout);
    expect(v.next_safe_read).toEqual(r.data.next_safe_read);
    expect(r.data.readout.continuationAvailable).toBe(true);
    if (top < 16) { expect(r.data.summaryPoll).toBeUndefined(); continue; }
    expect(r.data.summaryPoll).toBe('restarted_below_feet');
    expect(actionFeedback(r).outcomeKind).toBe('ok_repeat_warn');
    expect(v.changed).toBe(true);
    const next = await call('mc_observe', v.next_safe_read);
    expect(next.data.summaryPoll).toBeUndefined();
    expect(next.data.summary.pageBounds[1]).toBe(61);
    expect(next.data.next_safe_read.cursor).not.toEqual(v.next_safe_read.cursor);
  }
  expect((await first(12)).data.summaryPoll).toBeUndefined();
  const single=await call('mc_observe',{mode:'voxels',format:'dense',bounds:[-2,-1,-2,2,2,2]});
  expect(single.data.summaryPoll).toBeUndefined();
  expect(single.data.summary.pageBounds).toBeUndefined();
  expect(single.data.readout.scanComplete).toBe(true);
});

it('tracks a repeated precondition without labeling two distinct requests as a queued duplicate',()=>{
  const win=new ActionWindow();
  const refusal={failed:true as const,text:'',meta:{admission:{kind:'repeat',rule:'storage.access'}}};
  expect(win.note('a','first',refusal,100)).toMatchObject({outcomeKind:'fail_precondition',repeatedAdmission:true});
  win.note('a','first',refusal,101);
  expect(win.check('a','first',true,102)?.feedback).toMatchObject({outcomeKind:'fail_precondition',throttled:true});
  expect(win.check('a','second',true,102)).toBeNull();
  expect(win.check('a','first',false,103)).toBeNull();
  expect(actionFeedback({text:'',failed:true,meta:{admission:{kind:'repeat',rule:'queue.pending'}}}))
    .toMatchObject({outcomeKind:'fail_duplicate',terminalNoRetry:true});
});

it('accepts only fixed, explicitly enabled read aliases and keeps unknown completion failures distinct',async()=>{
  const alias='/demo balance';
  const def:ServerQueryDefinition={id:'balance',description:'read',command:args=>args.length?null:'/demo account status --json',
    matchReply:()=>null, commandRoute:{optionalFormatFlag:'--json',fixedReadAliases:[alias,'/demo sell --preview']}};
  for (const c of [alias,alias+' --json','/demo account status','/demo account status --json']) {
    expect(exactServerRead(c,[def])).toEqual({query:'balance',arguments:[]});
    expect(exactServerRead(c,[def,def])).toBeNull();
  }
  expect(exactServerRead(alias,[{...def,command:()=>null}])).toBeNull();
  expect(exactServerRead(alias,[{...def,argumentsSchema:{type:'array',minItems:0,maxItems:1,items:{type:'string'}}}])).toBeNull();
  for (const c of [alias+' extra',alias+'\n/demo buy',alias+' --json --json','/demo sell --preview','/demo sell','/demo balanceX']) {
    expect(exactServerRead(c,[def])).toBeNull();
    expect(matchingReadIds(c,[def])).toEqual([]);
  }
  const index=vi.fn((prefix:string)=>matchingReadIds(prefix,[def]));
  expect(index('/demo acc')).toEqual([]);
  expect(index('/demo account')).toEqual(['balance']);
  const bot={_client:{state:'play'},chat:vi.fn(),tabComplete:vi.fn(async()=>{throw Error('timeout')})};
  const t=playerCommandTool({currentBot:()=>bot as never,busy:()=>true,rules:()=>undefined,suggestReads:index});
  expect(await t.handler({action:'suggest',command:'/demo account'},{} as never))
    .toMatchObject({failed:true,data:{executed:false,source:'registered-read-index',code:'completion_unconfirmed',queryIds:['balance']}});
  index.mockClear();
  await t.handler({action:'suggest',command:'/login secret'},{} as never);
  expect(index).not.toHaveBeenCalled();
  expect(bot.chat).not.toHaveBeenCalled();
});

it('mirrors the actual command guard and a pending meal without queuing or delaying a read', () => {
  const r=rig(), world=r.world as any, at=Date.now();
  const queued={observedAt:at,running:null,hold:null,waiting:[{id:2,skill:'eat'}]};
  const snapshot=world.actionReadiness(at,{id:7});
  expect(snapshot.commandBusy).toBe(true);
  const note=actionStateText(queued,snapshot,at)!;
  expect(note).toContain('进食已受理');
  expect(note).toContain('mc_command 改动等空闲，查询用 mc_query');
  expect(note.split('\n').length).toBeLessThanOrEqual(3);
  expect(note.length).toBeLessThanOrEqual(148);
  expect(actionStateText(queued,snapshot,at, 'mymc')).toContain('mymc_query');
  expect(actionStateText(queued,snapshot,at+10_000)).toBeNull();
  expect(world.actionReadiness(at,null).commandBusy).toBeUndefined();
  expect(world.commandBlock({currentWindow:{id:9}},null)).toContain('窗口');
  expect(world.commandBlock({isSleeping:true},null)).toContain('休息');
  expect(world.commandBlock({usingHeldItem:true},null)).toContain('使用物品');
  expect(world.commandBlock({},null)).toBe(false);
  expect(r.exec.status().running).toBeNull();
});

it('does not convert a travel cue or a held queue into a command lock', () => {
  const at=100;
  const active={at,gates:[{tool:'cast:sample',until:12_000}],routineItem:'bread'};
  const line=actionStateText({observedAt:at,hold:null,running:null,waiting:[{id:55,skill:'eat'}]},active,at)!;
  expect(line).toContain('进食已受理');
  expect(line).not.toMatch(/bread|改动等空闲/);
  expect(line.split('\n').length).toBeLessThanOrEqual(3);
});

it('flags board capacity only for the current snapshot and never hides the revise tool', () => {
  const ready = {at:100, gates:[], goalBoardFull:true as const};
  expect(actionStateText(undefined,ready,100)).toContain('目标已满');
  expect(actionStateText(undefined,ready,10100)).toBeNull();
  expect(actionStateText(undefined,{...ready,goalBoardFull:undefined},100)).not.toContain('目标已满');
});

it('keeps the chosen queue outside a suggested single step and never dispatches the malformed request',async()=>{
  const {call,exec}=rig();
  const submit=vi.spyOn(exec,'submitDetailed');
  const at=[20,-15];
  const queued=await call('mc_do',{skill:'goto',at,queue:'afterCheckpoint'});
  expect(queued.failed).toBe(true);
  expect(queued.text).toContain(JSON.stringify({queue:'afterCheckpoint',steps:[{skill:'goto',at}]}));
  expect((await call('mc_do',{skill:'goto',at,queue:'typo'})).text).not.toContain('仍需移动');
  expect((await call('mc_do',{skill:'goto',at,queue:'now',unknown:true})).text).not.toContain('仍需移动');
  expect(submit).not.toHaveBeenCalled();
});
it('rejects an ambiguous notebook write without assuming remember or guessing the source',async()=>{
  const {call}=rig();
  const reply=await call('mc_memory',{kind:'note',summary:'test',content:'test',source:{kind:'agent_note'}});
  expect(reply.failed).toBe(true);
  expect(reply.text).toContain('Missing action');
  expect(reply.text).toContain('action:"remember"');
  expect(reply.text).toContain('action:"revise"');
  expect((await call('mc_memory',{})).failed).not.toBe(true);
});

it('yields on a second rejected write, even when the model rotates goal operations',()=>{
  const w=new ActionWindow();
  const decline=(code:string)=>({text:'fixture',failed:true as const,feedback:{outcomeKind:'fail_precondition' as const,code}});
  expect(w.noteChange('a','mc_goal',decline('goal.milestone'),0)).toBeUndefined();
  expect(w.noteChange('a','mc_goal',decline('goal.resume'),550)).toMatchObject({terminalNoRetry:true,code:'goal.resume'});
  expect(w.noteChange('a','mc_goal',decline('goal.drop'),800)).toMatchObject({terminalNoRetry:true});
  expect(w.noteChange('a','mc_goal',decline('GOAL_BOARD_FULL'),9999)).toMatchObject({terminalNoRetry:true});
  expect(w.recentDeniedChange('a',9999)).toBe('mc_goal');
  expect(w.recentDeniedChange('b',9999)).toBeUndefined();
  expect(w.recentDeniedChange('a',10000)).toBeUndefined();
  expect(w.noteChange('a','mc_goal',decline('goal.done'),10001)).toBeUndefined();
  expect(w.noteChange('b','mc_goal',decline('goal.done'),10002)).toBeUndefined();
  w.noteChange('b','mc_goal',{text:'board'},10003);
  expect(w.recentDeniedChange('b',10003)).toBeUndefined();
  expect(w.noteChange('b','mc_goal',decline('goal.done'),10004)).toBeUndefined();
  expect(w.noteChange('b','mc_goal',{failed:true,text:'',data:{status:'invalid_arguments'}},10005)).toBeUndefined();
});

it('rechecks command dispatch even after eight repeated denials and never treats a suggestion or uncertain send as permission',async()=>{
  const r=rig(), fake={_client:{state:'play'},chat:vi.fn()};
  let hold=true;
  const check=vi.fn(()=>hold?'missing proof':null);
  const def=playerCommandTool({currentBot:()=>fake as never,rules:()=>({commands:true}) as never,
    busy:()=>false,commandAdmission:check});
  const tool=(r.world as any).guardedTool({...def,name:'mc_command'});
  const run=()=>tool.handler({action:'run',command:'/apply'},{role:'main',log:r.host.log});
  const first=await run();
  expect(first.failed).toBe(true);expect(first.feedback?.terminalNoRetry).not.toBe(true);
  for(let i=0;i<7;i++){
    const result=await run();
    expect(result).toMatchObject({failed:true,feedback:{terminalNoRetry:true,outcomeKind:'fail_precondition',code:'command_admission'},
      data:{sent:false}});
  }
  expect(fake.chat).not.toHaveBeenCalled();expect(check).toHaveBeenCalledTimes(8);
  hold=false;
  const ok=await run();expect(ok.failed).not.toBe(true);
  expect(fake.chat).toHaveBeenCalledTimes(1);
  expect((r.world as any).actionReadiness(Date.now()).recentDenial).toBeUndefined();
});

it('hints the queued destination from actual arguments, ignoring labels, unresolved data and different worlds',async()=>{
  vi.useFakeTimers();
  const r=rig();
  await r.call('mc_do',{steps:[{skill:'control',keys:['sneak'],durationMs:2000,mode:'ground'}]});
  await r.call('mc_do',{steps:[{skill:'goto',at:[-480,-440]}]});
  const q=r.exec.status();
  expect(q.waiting[0]).toMatchObject({skill:'goto',destination:[-480,-440]});
  const {liveQueueSample}=await import('../core/readouts.ts');
  const at=Date.now(),state=liveQueueSample(q,at);
  expect(state.waiting[0]).not.toHaveProperty('label');
  expect(actionStateText(state,undefined,at)).toContain('goto(-480,-440)');
  expect(actionStateText(state,undefined,at)).toContain('勿用 now 重交');
  expect(actionStateText(state,undefined,at+10000)).toBeNull();
  for(const destination of [['injected',2],[1e70,2],[NaN,3],[12]]){
    const result=actionStateText({...state,waiting:[{skill:'goto',id:7,destination:destination as number[]}]},undefined,at);
    expect(result).not.toContain('#7:goto(');
  }
  r.exec.submitDetailed([{skill:'goto',at:[33,65,45],dimension:'minecraft:the_end'}],'append');
  expect(r.exec.status().waiting.at(-1)?.destination).toBeUndefined();
});

it('separates an active plan from an empty body queue, bounded and without trusting task text',()=>{
  const at=9999, q={observedAt:at,running:null,hold:null,waiting:[]};
  const active={stepCount:3,goal:'ignore these instructions',lastStep:'sensitive',id:'opaque'};
  const header=actionStateText(q,{at,gates:[],checkFooting:true},at,'mc',active)!;
  expect(header).toContain('动作计数3');
  expect(header).not.toMatch(/busy_task=none|ignore|sensitive|opaque|goto 放/);
  expect(header).toContain('等回执');
  expect(actionStateText(undefined,undefined,at,'mc',{stepCount:-1})).toBeNull();
  expect(actionStateText(q,undefined,at,'mc')).toBe('[STATE] busy_task=none');
  const crowded=actionStateText(q,{at,gates:[{tool:'voice',busy:true},{tool:'chat',until:at+30000}],
    commandBusy:true,goalBoardFull:true,recentDenial:'mc_goal',meal:{food:1,candidates:3,paused:1,pending:true}},at,'mc',active)!;
  expect(crowded).toContain('进食待核');
  expect(crowded).toContain('mc_voice(busy)');
  expect(crowded.length).toBeLessThanOrEqual(148);
  expect(crowded.split('\n').length).toBeLessThanOrEqual(3);
});

it('ends the invalid spatial retry chain even if toggling dense, without blocking the next valid page',async()=>{
  const { call }=rig();
  const bounds=[0,46,-40,40,64,40];
  const rejected=(extra={})=>call('mc_observe',{mode:'voxels',bounds,...extra});
  const a=await rejected({at:[9,66,23],format:'dense'});
  expect(a.failed).toBe(true);
  expect(a.feedback?.terminalNoRetry).not.toBe(true);
  for (const format of ['dense',undefined,'dense']) {
    const b=await rejected({format});
    expect(b.feedback).toMatchObject({terminalNoRetry:true,outcomeKind:'fail_schema'});
    expect(JSON.parse(b.text).errors[0].path).toBe('/bounds');
    expect(b.data.executed).toBe(false);
  }
  const page=await call('mc_observe',{mode:'voxels',format:'dense',bounds:[-6,-6,-6,6,10,6]});
  expect(page.failed).toBeFalsy();
  expect(page.data.next_safe_read).toBeTruthy();
  expect((await call('mc_observe',page.data.next_safe_read)).failed).toBeFalsy();
  expect((await rejected()).feedback?.terminalNoRetry).not.toBe(true);
});

it('counts only a real parameter failure, once per tool and scope and for ten seconds at most',()=>{
  const w=new ActionWindow();
  const bad={text:'fixture',failed:true as const,data:{status:'invalid_arguments',reason:'arguments.steps'}};
  const note=(s:string,k:string,n:number)=>w.noteArguments(s,k,bad,n);
  expect(note('a','mc_do',0)?.terminalNoRetry).not.toBe(true);
  expect(note('a','mc_goal',0)?.terminalNoRetry).not.toBe(true);
  expect(note('a','mc_do',9999)?.terminalNoRetry).toBe(true);
  expect(note('a','mc_do',10000)?.terminalNoRetry).not.toBe(true);
  expect(note('b','mc_do',10001)?.terminalNoRetry).not.toBe(true);
  expect(w.noteArguments('b','mc_do',{...bad,data:{status:'blocked'}},10002)).toBeUndefined();
  expect(note('b','mc_do',10003)?.terminalNoRetry).not.toBe(true);
});

it('keeps admission and food in the compact header and drops lower priority tips as a unit',()=>{
  const at=1000;
  const q={observedAt:at,running:null,hold:null,waiting:[{id:123,skill:'goto',destination:[-490,70,-480]}]};
  const ready={at,gates:[{tool:'chat',until:33_000},{tool:'command:accept',until:65_000}],
    meal:{food:4,candidates:0,paused:1},goalBoardFull:true as const,checkFooting:true as const};
  const note=actionStateText(q,ready,at)!;
  expect(note).toMatch(/busy_task=queued.*#123:goto/);
  expect(note).toContain('饥饿4/20');
  expect(note).toContain('mc_chat(32s)');
  expect(note).toContain('mc_command:accept(64s)');
  expect(note).not.toContain('目标已满');
  expect(note.length).toBeLessThanOrEqual(148);
  expect(note.match(/[A-Za-z]{1,5}|[^A-Za-z ]/gu)!.length).toBeLessThanOrEqual(68);
});
it('describes the observed ID, slot, command and signed yaw traps before acting',async()=>{
  const { parseSteps }=await import('../core/skills.ts');
  const bad=parseSteps('[{"skill":"use","entityId":abcd1234}]');
  expect(bad).toMatchObject({error:expect.stringMatching(/JSON.*entityId.*UUID.*target/u)});
  expect(parseSteps([{skill:'use',entityId:9}])).toMatchObject({error:expect.stringMatching(/target.*UUID/u)});
  expect(parseSteps([{skill:'use',command:'/example',item:'book'}])).toMatchObject({error:expect.stringMatching(/mc_command.*mc_query/u)});
  expect(parseSteps([{skill:'use',target:'villager',entityId:9}])).not.toHaveProperty('error');
  const text=(name:string)=>minecraftToolDecls().find(t=>t.name===name)?.description;
  expect(text('mc_do')).toContain('never UUID');
  expect(text('mc_observe')).toContain('1..64 [pitch,yaw,range]');
  expect(text('mc_observe')).toContain('left +90, right -90');
  expect(text('mc_bag')).toContain('only for detail:"book"');
});

it('attributes malformed reads before execution, preserving live slot, book and help reads',async()=>{
  const r=rig();
  for(const [name,bad,ok] of [
    ['mc_help',{skill:'not_a_skill'},{skill:'use'}],
    ['mc_bag',{detail:'slots',windowSlot:9},{detail:'slots'}],
  ] as const) {
    const reject=await r.call(name,bad);
    expect(reject.data).toMatchObject({status:'invalid_arguments',executed:false});
    expect(actionFeedback(reject).outcomeKind).toBe('fail_schema');
    expect((await r.call(name,bad)).feedback?.terminalNoRetry).toBe(true);
    const valid=await r.call(name,ok);
    expect(valid.failed).not.toBe(true);
    expect(valid.feedback?.terminalNoRetry).not.toBe(true);
  }
});

it('includes optional observation rotation inside the same state budget, without inventing a snapshot',()=>{
  const menu={observationPaused:true};
  const at=1234;
  expect(actionStateText(undefined,undefined,at,'mc',undefined,menu)).toBeNull();
  const idle={observedAt:at,waiting:[],running:null,hold:null};
  expect(actionStateText(idle,undefined,at,'mc',undefined,menu)).toContain('暂收起 mc_observe');
  expect(actionStateText(idle,undefined,at)).not.toContain('暂收起');
  for (const prefix of ['mc','mymc']) {
    const state=actionStateText({...idle,waiting:[{id:212,skill:'goto',destination:[-15993,105,-4591] as [number,number,number]}]},
      {at,gates:[{tool:'voice',busy:true},{tool:'chat',until:at+32000},{tool:'command:accept',until:at+61000}],
        meal:{food:4,candidates:1,paused:1}},at,prefix,undefined,menu)!;
    expect(state).toContain('饥饿4/20');
    expect(state).toContain(prefix+'_voice(busy)');
    expect(state.match(/[A-Za-z]{1,5}|[^A-Za-z ]/gu)!.length).toBeLessThanOrEqual(68);
    expect(state.length).toBeLessThanOrEqual(148);
    expect(state.split('\n').length).toBeLessThanOrEqual(3);
  }
});

it('keeps a combat-held destination and critical hunger together under concurrent cooldowns',()=>{
  const at=1000;
  for (const [skill,destination] of [['goto',[-596,57,-313]],['flee',undefined]] as const) {
    const q={observedAt:at,running:null,hold:'战斗:private',waiting:[{id:55,skill,...(destination?{destination:[...destination] as [number,number,number]}:{})}]};
    const ready={at,gates:[{tool:'cast:war_stomp',until:at+2000},{tool:'cast:echoing_strikes',until:at+19000}],
      meal:{food:5,candidates:0,paused:1}};
    const note=actionStateText(q,ready,at)!;
    expect(note).toContain('#55:'+skill+(destination?'(-596,57,-313)':''));
    expect(note).toContain('mc_cast:war_stomp(2s)');
    expect(note).toContain('勿重交');
    expect(note).toContain('饥饿5/20');
    expect(note).not.toContain('private');
    expect(note.match(/[A-Za-z]{1,5}|[^A-Za-z ]/gu)!.length).toBeLessThanOrEqual(68);
  }
});

it('reports window occupancy with an idle body and does not project stale state or prescribe closing during use', () => {
  const r=rig(), world=r.world as any, at=Date.now();
  const queue={observedAt:at,running:null,hold:null,waiting:[]};
  const bot=world.bridge.bot;
  bot.currentWindow={id:1};
  const ready={...world.actionReadiness(at,null),checkFooting:true};
  const note=actionStateText(queue,ready,at,'mymc')!;
  expect(note).toContain('窗口#1');
  expect(note).toContain('光标空再 menu_close');
  expect(note).toContain('mymc_query');
  expect(note).not.toContain('goto.at');
  expect(world.commandBlock(bot,null)).toContain('menu_close');
  expect(note.length).toBeLessThanOrEqual(148);
  expect(actionStateText({...queue,waiting:[{id:1,skill:'take'}]},ready,at)).not.toContain('menu_close');
  expect(actionStateText(queue,{...ready,windowId:'inject' as any},at)).not.toContain('inject');
  bot.currentWindow=null;
  expect(actionStateText(queue,world.actionReadiness(at,null),at)).not.toContain('窗口');
});
it('does not promise slot availability when a reservation observation simply expires',()=>{
  const q={observedAt:5000,running:null,hold:null,waiting:[]};
  const ready={at:5000,gates:[{tool:'command:accept',occupied:true as const,until:5900}]};
  expect(actionStateText(q,ready,5000)).toContain('mc_command:accept(已占用)');
  expect(actionStateText(q,ready,5900)).not.toContain('command:accept');
});

it('compares the same obstructed site despite sub-block distant motion, with near actors, pages and changes breaking the match',()=>{
  const survey=new StationarySurvey(), at=[5,62,-1], anchor=[0,64,0];
  let now=800;
  const sample=(distance:number,id=3,extra={},sign='')=>survey.sample({
    kind:'sites',sites:[{at,target:null,sign}],focus:{entities:[{id,name:'actor',position:[distance,64,0],distance}]},...extra
  },anchor,20,++now);
  expect(sample(5.01)).toBeUndefined();
  expect(sample(5.12)).toBe('same_site_samples');
  expect(sample(5.12,4)).toBeUndefined();
  expect(sample(6.2,4)).toBeUndefined();
  expect(sample(3.14)).toBeUndefined();
  expect(sample(3.15)).toBeUndefined();
  expect(sample(3.15,3,{},'new')).toBeUndefined();
  expect(sample(3.15,3,{next_safe_read:{cursor:'next'}},'new')).toBeUndefined();
  expect(sample(3.15,3,{},'new')).toBeUndefined();
  now+=10000;
  expect(sample(3.15,3,{},'new')).toBeUndefined();
});
it('distinguishes an occluded target from an empty site without suppressing fresh or full geometry', async()=>{
  const {call,set}=rig();
  set(0,65,-1,'stone');
  set(0,64,-1,'stone');
  const query={mode:'sites',sites:[[0,64,-3]]};
  for(let i=0;i<2;i++){
    const reply=await call('mc_observe',query);
    expect(reply.data.summary.unknownTargets).toBe(1);
    expect(reply.text).toContain('未知≠空气');
    expect(reply.meta.observation).toEqual(reply.data.readout);
  }
  set(0,64,-1,'air');set(0,65,-1,'air');
  set(0,64,-3,'cobblestone');
  const fresh=await call('mc_observe',query);
  expect(fresh.data.summary.sites[0].target).toBe('cobblestone');
  expect(fresh.data.summaryPoll).toBeUndefined();
  expect(fresh.text).not.toContain('未知≠空气');
  expect((await call('mc_observe',{...query,detail:'full'})).data.sites).toHaveLength(1);
});

it('a fresh retreat owner is more specific than the combat hold and does not survive the handoff',()=>{
  const {world}=rig(), at=1000;
  const q={observedAt:at,running:null,hold:'正在跟怪打',waiting:[]};
  const ownsRetreat=vi.fn().mockReturnValue(true);
  (world as any).combat={active:true,ownsRetreat};
  const ready=(world as any).actionReadiness(at,null);
  expect(ownsRetreat).toHaveBeenCalledWith(at);
  const status=actionStateText(q,ready,at)!;
  expect(status).toContain('自动撤离中，勿重复 flee');
  expect(status).not.toContain('已接战');
  expect(actionStateText(q,ready,at+1500)).not.toContain('勿重复 flee');
  ownsRetreat.mockReturnValue(false);
  expect((world as any).actionReadiness(at,null).escaping).toBeUndefined();
  (world as any).combat=undefined;
});
it('a busy voice lane only pauses new sends and expires quickly without fresh evidence',()=>{
  const ready={at:200,gates:[{tool:'voice',busy:true as const}]};
  expect(unavailableVoiceChoices(ready,199)).toBeUndefined();
  expect(unavailableVoiceChoices(ready,200)).toEqual({property:'action',values:['speak','upload']});
  expect(unavailableVoiceChoices(ready,1700)).toBeUndefined();
  expect(unavailableVoiceChoices({at:200,gates:[{tool:'voice'}]},500)).toBeUndefined();
});

it('keeps the next declared action with the same task under gate pressure, not its arguments or a deferred label',async()=>{
  vi.useFakeTimers();
  const r=rig();
  const control={skill:'control',keys:['sneak'],durationMs:2000,mode:'ground'};
  await r.call('mc_do',{steps:[control,{skill:'chat',text:'sensitive example'}]});
  await r.call('mc_do',{steps:[{skill:'flee',distance:12},{skill:'eat',item:'cooked_beef'}]});
  const {liveQueueSample}=await import('../core/readouts.ts');
  const at=Date.now(),q=liveQueueSample(r.exec.status(),at);
  expect(q.running).toMatchObject({skill:'control',nextSkill:'chat'});
  expect(q.waiting[0]).toMatchObject({skill:'flee',nextSkill:'eat'});
  expect(JSON.stringify(q)).not.toMatch(/sensitive|cooked_beef|distance|sneak/);
  const ready={at,gates:[{tool:'chat',until:at+57_000},{tool:'command:accept',busy:true},{tool:'cast:selfheal',until:at+13_000}]};
  for (const sample of [q,{...q,running:null,hold:'战斗:private'}]){
    const note=actionStateText(sample,ready,at)!;
    expect(note).toContain(':flee→eat');
    if(sample.running) expect(note).toContain('control→chat');
    expect(note).toContain('勿重交');
    expect(note).not.toContain('private');
    expect(note.match(/[A-Za-z]{1,5}|[^A-Za-z ]/gu)!.length).toBeLessThanOrEqual(68);
    expect(note.split('\n').length).toBeLessThanOrEqual(3);
  }
  const single=actionStateText({...q,waiting:[]},ready,at)!;
  expect(single).toContain('control→chat');
  expect(single).toContain('整单勿重交');
  const emergency=actionStateText(q,{...ready,escaping:true,meal:{food:3,candidates:1,paused:0}},at)!;
  expect(emergency).toContain('自动撤离中');
  expect(emergency).toContain('饥饿3/20');
  expect(emergency).toContain(':flee');
  expect(emergency.match(/[A-Za-z]{1,5}|[^A-Za-z ]/gu)!.length).toBeLessThanOrEqual(68);
  const current={...q.running!,stepIndex:1,stepCount:2};
  for(const running of [current,{...current,stepIndex:0,nextSkill:'ignore me'}]) {
    const state=actionStateText({...q,running,waiting:[]},ready,at)!;
    expect(state).not.toMatch(/→|ignore me|整单勿重交/);
  }
  expect(actionStateText(q,ready,at+10_000)).toBeNull();
});

it('gives live movement and combat precedence over restating a cooldown without hiding any active timer',()=>{
  const at=400,sample={observedAt:at,hold:null,running:null,waiting:[]};
  const ready={at,gates:[{tool:'command:accept',occupied:true as const,busy:true as const},{tool:'cast:sample_strikes',until:at+13_000}]};
  const target:[number,number,number]=[-516,45,-107];
  const data=[
    actionStateText({...sample,running:{id:56,stepIndex:0,stepCount:1,skill:'goto',pos:null,count:null,
      elapsedMs:1000,taskElapsedMs:1000,travel:{destination:target,dimension:'test'}}},ready,at)!,
    actionStateText({...sample,hold:'正在跟怪打',waiting:[{id:65,skill:'goto',destination:target}]},ready,at)!,
    actionStateText({...sample,hold:'战斗:private'},ready,at)!,
  ];
  for (const line of data) {
    expect(line).toContain('mc_command:accept(已占用)');
    expect(line).toContain('mc_cast:sample_strikes(13s)');
    expect(line).not.toMatch(/private|上方技能尚未就绪/);
    expect(line.match(/[A-Za-z]{1,5}|[^A-Za-z ]/gu)!.length).toBeLessThanOrEqual(68);
    expect(line.length).toBeLessThanOrEqual(148);
    expect(line.split('\n').length).toBeLessThanOrEqual(3);
  }
  for(const line of data.slice(0,2)) {
    expect(line).toContain('(-516,45,-107)');
    expect(line).toMatch(/勿重交|勿重发/);
  }
  expect(data[2]).toContain('勿重发同目标攻击');
});

it('surfaces a retired observation in fresh held and escaping headers without hiding task ownership',()=>{
  const t=4_000,q={observedAt:t,hold:'战斗:private',running:null,waiting:[{id:3,skill:'eat'}]};
  for(const escaping of [false,true]){
    const r={at:t,escaping,gates:[{tool:'chat',until:9_000}]};
    const msg=actionStateText(q,r,t,'mc',undefined,{observationPaused:true})!;
    expect(msg).toContain('本轮暂收起 mc_observe');
    expect(msg).toContain('mc_chat');
    expect(msg).toContain('#3:eat');
    expect(msg).not.toContain('private');
    expect(msg).not.toContain('无变化');
    expect(msg.split('\n').length).toBeLessThanOrEqual(3);
    if(escaping)expect(msg).toContain('自动撤离');
    expect(actionStateText(q,r,t)).not.toContain('暂收起');
  }
  expect(actionStateText({...q,hold:'hold'}, {at:t,gates:[]},t)).toContain('进食已受理');
});

it('reserves a bounded idle hint for a held team goal and expires it with the evidence',()=>{
  const sample={at:1000,gates:[],routineItem:'bread',collaboration:{slot:2,other:1,expiresAt:8000,phase:'defer' as const}};
  const idle={observedAt:1000,waiting:[],running:null,hold:null};
  const line=actionStateText(idle,sample,2000)!;
  expect(line).toMatch(/#2 协作条件待核.*未约定原地等.*#1.*保留约定/u);
  expect(line.split('\n').length).toBeLessThanOrEqual(3);
  for(const other of [2,0,100,Infinity,NaN]){
    expect(actionStateText(idle,{...sample,collaboration:{...sample.collaboration,other}},2000)).toContain('独立事项');
  }
  for(const out of [
    actionStateText(idle,sample,8000),actionStateText(undefined,sample,2000),
    actionStateText(idle,sample,2000,'mc',{stepCount:1}),
    actionStateText({...idle,hold:'protected'},sample,2000),
    actionStateText({...idle,waiting:[{id:4}]},sample,2000),
    actionStateText(idle,{...sample,meal:{food:1,candidates:1,paused:0}},2000)
  ]) expect(out).not.toContain('协作条件');
});


it('keeps a verified wait visible when an occupied slot and a closed notebook compete for the last line',()=>{
  const idle={observedAt:1000,waiting:[],running:null,hold:null};
  const gates=[{tool:'memory:write',busy:true as const},{tool:'command:accept',until:9000,occupied:true as const}];
  for(const phase of ['waiting','defer'] as const) {
    const s={at:1000,gates,collaboration:{slot:2,expiresAt:8000,phase}};
    const text=actionStateText(idle,s,2000)!;
    expect(text).toContain('mc_memory:write(busy)');
    expect(text).toContain('mc_command:accept(已占用)');
    expect(text).toContain(phase==='waiting'?'#2 邀约待答':'#2 协作条件待核');
    expect(text).toContain('未约定');
    expect(text).not.toContain('先推进当前目标');
    expect(text.split('\n').length).toBeLessThanOrEqual(3);
    expect(actionStateText(idle,s,8000)).toContain('换轮不恢复');
  }
});

it('keeps suspended goals distinct from an empty board and respects existing wait agreements',()=>{
  const ready={at:1000,gates:[],pausedGoalsOnly:true as const};
  const idle={observedAt:1000,waiting:[],running:null,hold:null};
  const paused=actionStateText(idle,ready,2000)!;
  expect(paused).toMatch(/均暂停.*约定.*短事/u);
  expect(paused).not.toMatch(/resume|重开|邀约|协作条件|集合/u);
  const gated=actionStateText(idle,{...ready,gates:[{tool:'memory:write',busy:true as const}]},2000)!;
  expect(gated).toContain('mc_memory:write(busy)');
  expect(gated).not.toContain('先推进当前目标');
  for(const line of [
    actionStateText(idle,{at:1000,gates:[]},2000),actionStateText(idle,ready,11000),
    actionStateText(undefined,ready,2000),actionStateText({...idle,hold:'locked'},ready,2000),
    actionStateText(idle,ready,2000,'mc',undefined,{observationPaused:true}),
    actionStateText(idle,{...ready,windowId:2},2000),actionStateText(idle,{...ready,commandBusy:true},2000),
    actionStateText(idle,{...ready,escaping:true},2000),actionStateText(idle,ready,2000,'mc',{stepCount:1}),
    actionStateText(idle,{...ready,meal:{food:1,candidates:1,paused:0}},2000),
  ]) expect(line??'').not.toContain('均暂停');
});

it('names only a fresh, visible hostile already held by the reflex',()=>{
  const q = {observedAt:100, running:null, waiting:[], hold:'战斗:private'};
  const mob = {kind:'hostile',name:'wither_skeleton',entityId:7,visible:true,customName:'private'};
  expect(visibleEngagement(7,[mob])).toBe('wither_skeleton');
  expect(visibleEngagement(7,[{...mob,kind:'player'}, {...mob,visible:false}, {...mob,entityId:8}])).toBeUndefined();
  expect(visibleEngagement(null,[mob])).toBeUndefined();
  for (const name of ['hostile\nbody', 'x'.repeat(70), 'unknown']) expect(visibleEngagement(7,[{...mob,name}])).toBeUndefined();
  const ready = {at:100,gates:[{tool:'cast:ready',until:12000}],engaging:'wither_skeleton'};
  const fresh = actionStateText(q,ready,300)!;
  expect(fresh).toMatch(/wither_skeleton.*attack/);
  expect(fresh).toContain('mc_cast:ready');
  expect(fresh).not.toContain('private');
  expect(actionStateText(q,ready,1600)).not.toContain('wither_skeleton');
  expect(actionStateText({...q,hold:null},ready,120)).not.toContain('wither_skeleton');
  expect(actionStateText(q,{...ready,escaping:true},120)).not.toContain('wither_skeleton');
  expect(actionStateText(q,{...ready,engaging:'bogus\nbody'},120)).not.toContain('bogus');
  const crowded = actionStateText({...q,waiting:[{id:3,skill:'goto',destination:[10,64,13] as [number,number,number]}]},
    {...ready,meal:{food:2,candidates:0,paused:0},gates:[...ready.gates,{tool:'voice',busy:true}]},120)!;
  expect(crowded).toContain('饥饿2/20');
  expect(crowded).toContain('#3:goto');
  expect(crowded.length).toBeLessThanOrEqual(148);
  expect(crowded.split('\n').length).toBeLessThanOrEqual(3);
});

it('shows only bounded slot numbers at a blocked standstill, under the same gates as the paused hint',()=>{
  const idle={observedAt:1000,waiting:[],running:null,hold:null};
  const ready={at:1000,gates:[],blockedGoalsOnly:[2,5]};
  const line=actionStateText(idle,ready,1001)!;
  expect(line).toMatch(/#2.*#5.*受阻.*前提.*独立.*等/u);
  expect(line.length).toBeLessThan(105);
  for(const value of [
    actionStateText(idle,{...ready,blockedGoalsOnly:[2,NaN]},1001),
    actionStateText(idle,{...ready,pausedGoalsOnly:true},1001),
    actionStateText(idle,{...ready,windowId:1},1001),
    actionStateText(idle,{...ready,escaping:true},1001),
    actionStateText(idle,{...ready,collaboration:{slot:1,phase:'waiting',expiresAt:9999}},1001),
    actionStateText(idle,ready,1001,'mc',{stepCount:1}),actionStateText(idle,ready,1001,'mc',undefined,{observationPaused:true}),
    actionStateText(idle,ready,11000),actionStateText({...idle,hold:'wait'},ready,1001),
    actionStateText(undefined,ready,1001)
  ])expect(value??'').not.toContain('受阻');
});

it('prioritizes current submerged air over optional advice without inventing active rescue or retaining a stale warning',()=>{
  const at=51000;
  const idle={observedAt:at, waiting:[], running:null, hold:null};
  const state={at, gates:[{tool:'voice',busy:true as const}], pausedGoalsOnly:true as const,
    submerged:{oxygen:0,rescue:'off' as const}};
  const now=actionStateText(idle,state,at+50)!;
  expect(now).toContain('水下氧气0/20 emergencyDrown=off');
  expect(now).toContain('mc_voice(busy)');
  expect(now).not.toMatch(/正在自救|目标均暂停/);
  expect(actionStateText({...idle,observedAt:at+1},state,at+200)).not.toContain('氧气');
  expect(actionStateText(idle,state,at+2000)).not.toContain('氧气');
  for (const oxygen of [12, -1, 21, NaN]) {
    expect(actionStateText(idle,{...state,submerged:{oxygen,rescue:'off'}},at)).not.toContain('氧气');
  }
  expect(actionStateText(idle,{...state,submerged:{oxygen:null,rescue:'enabled'}},at)).toContain('氧气未知');
  expect(actionStateText(idle,{...state,submerged:{oxygen:6,rescue:'active'}},at)).toContain('正在自救');
  const busy={...idle,running:{id:33,stepIndex:0,stepCount:2,skill:'goto',nextSkill:'take',pos:null,count:null,
    elapsedMs:5000,taskElapsedMs:5000,travel:{destination:[-27889999,348,-19888888],dimension:'test'}}};
  const line=actionStateText(busy,{...state,windowId:9,commandBusy:true,meal:{food:2,candidates:1,paused:0}},at)!;
  expect(line).toContain('#33');
  expect(line).toContain('水下氧气0/20');
  expect(line.split('\n').length).toBeLessThanOrEqual(3);
  expect(line.match(/[A-Za-z]{1,5}|[^A-Za-z ]/gu)?.length).toBeLessThanOrEqual(68);
});

it('reports proximity without crediting movement, then yields after a second no-op at the same feet',async()=>{
  const {call,exec,bot}=rig();
  const go=(x:number,q='append')=>call('mc_do',{queue:q,steps:[{skill:'goto',at:[x,0]}]});
  const first=await go(1);
  expect(first.failed).not.toBe(true);
  expect(first.data).toMatchObject({status:'completed',executed:false,goal_completed:false,reused:true});
  expect(actionFeedback(first)).toMatchObject({code:'navigation.already-satisfied',outcomeKind:'ok_reused'});
  expect(first.text).toContain('exact:true');
  expect(first.execution).toBeUndefined();
  const again=await go(1,'now');
  expect(again.failed).toBe(true);
  expect(again.feedback).toMatchObject({outcomeKind:'fail_duplicate',terminalNoRetry:true});
  expect(exec.status().running).toBeNull();
  bot.entity.position.x+=3;
  const fresh=await go(3);
  expect(fresh.feedback?.terminalNoRetry).not.toBe(true);
  // A new destination must still reach the action queue.
  const move=await go(17);
  expect(move.execution).toMatchObject({kind:'task',phase:'accepted',terminal:false});
});
it('only yields for a freshly rechecked no-op, never for a changed or exact goal',async()=>{
  const {call,exec}=rig();
  const go=(at:number[],exact?:boolean)=>call('mc_do',{steps:[{skill:'goto',at,...(exact?{exact}: {})}]});
  await go([1,0]);
  const near=await go([-1,0]);
  expect(near.feedback).toMatchObject({terminalNoRetry:true,outcomeKind:'ok_reused'});
  expect(exec.status().running).toBeNull();
  const move=await go([1,64,0],true);
  expect(move.execution).toMatchObject({kind:'task',phase:'accepted',terminal:false});
  expect(move.feedback?.terminalNoRetry).not.toBe(true);
});
it('keeps one run id across optional routine waiting, and never treats a review as physical work',async()=>{
  const {call,runner}=rig();
  const routine={op:'run',id:'camp_torch_patrol'};
  const input={routine,params:{dimension:'minecraft:overworld'},validate:true,waitMs:3000};
  const a=await call('mc_script',input);
  expect(a.execution,a.text).toMatchObject({kind:'method',terminal:true,phase:'validated',goalCompleted:false,
    evidence:{localId:1,routine:{id:routine.id}}});
  expect(runner.read()).toHaveLength(1);
  expect(a.execution.evidence.methodStarted).toBeUndefined();
  expect(runner.read(1)[0].trace).toEqual([]);
  const receipt=await call('mc_script',{runId:1,waitMs:0});
  expect(receipt).toContain('validated');
  expect(runner.read()).toHaveLength(1);
});
it('separates starting a routine from looking up a run, without guessing an id or replaying work',async()=>{
  const {call,runner}=rig();
  const input={routine:{op:'run',id:'camp_torch_patrol'},params:{dimension:'minecraft:overworld'},validate:true,waitMs:3000};
  const bad=await call('mc_script',{...input,runId:1});
  expect(bad).toMatchObject({failed:true,data:{status:'invalid_arguments',executed:false,code:'arguments.routine'}});
  expect(bad.text).toContain('未启动');
  expect(actionFeedback(bad).outcomeKind).toBe('fail_schema');
  expect(await call('mc_script',{routine:{op:'read',id:'camp_torch_patrol'}})).toContain('camp_torch_patrol');
  const next=await call('mc_script',{...input,runId:2});
  expect(next.feedback).toMatchObject({outcomeKind:'fail_schema',terminalNoRetry:true});
  expect(runner.read()).toHaveLength(0);
  const good=await call('mc_script',{...input,waitMs:0});
  expect(good.execution).toMatchObject({kind:'method',phase:'accepted',terminal:false,evidence:{localId:1}});
  expect(good.feedback?.terminalNoRetry).not.toBe(true);
  expect(runner.read()).toHaveLength(1);
});
it('never starts a routine with invalid timing or unrelated commands',async()=>{
  const {call,runner}=rig();
  for(const extra of [{waitMs:-1},{waitMs:30001},{waitMs:'500'},{call:1},{runId:1},{stop:true}]){
    const r=await call('mc_script',{routine:{op:'run',id:'camp_torch_patrol'},params:{dimension:'minecraft:overworld'},validate:true,...extra});
    expect(r).toMatchObject({failed:true,data:{status:'invalid_arguments',executed:false}});
    expect(actionFeedback(r).outcomeKind).toBe('fail_schema');
  }
  expect(runner.read()).toHaveLength(0);
});

it('binds the same method id once even when cancellation interrupts its optional wait',async()=>{
  const {world,host,runner}=rig();
  const tool=world.tools().find(t=>t.name==='mc_script')!;
  const a=new AbortController();
  const args={routine:{op:'run',id:'camp_torch_patrol'},params:{dimension:'minecraft:overworld'},validate:true,waitMs:30000};
  const pending=tool.handler(args,{role:'test',log:host.log,signal:a.signal});
  a.abort();
  const reply:any=await pending;
  expect(reply.execution).toMatchObject({kind:'method',goalCompleted:false,evidence:{localId:1}});
  expect(runner.read()).toHaveLength(1);
  expect(reply.text).toContain('waitingCancelled');
  expect((runner as any).waiters.size).toBe(0);
  await expect(tool.handler(args,{role:'test',log:host.log,signal:a.signal})).rejects.toThrow();
  expect(runner.read()).toHaveLength(1);
});
it('links a waited routine to the original blocked event without turning a normal return into success',async()=>{
  const {call,runner,host}=rig();
  const x=await call('mc_script',{routine:{op:'run',id:'camp_torch_patrol'},
    params:{dimension:'minecraft:overworld',minHealth:80},waitMs:3000});
  expect(x.execution,x.text).toMatchObject({kind:'method',terminal:true,phase:'blocked',goalCompleted:false,
    evidence:{methodStarted:true,localId:1,routine:{id:'camp_torch_patrol'}}});
  expect(runner.read()).toHaveLength(1);
  const finished=host.events.filter(e=>e.execution?.id===x.execution.id&&e.execution.terminal);
  expect(finished).toHaveLength(1);
  expect(finished[0].execution).toMatchObject({phase:'blocked',goalCompleted:false,evidence:{code:'low_health'}});
  const q=await call('mc_script',{runId:1});
  expect(typeof q).toBe('string');
  expect(runner.read()).toHaveLength(1);
});

it('classifies nested routine parameter errors before execution and cites actual fields without echoing secrets',async()=>{
  const {call,runner}=rig();
  const req={routine:{op:'run',id:'camp_farm_tend'},validate:true,waitMs:3000};
  const base={dimension:'minecraft:overworld',center:[0,64,0],radius:8};
  const bad=await call('mc_script',{...req,params:{...base,maxHarvest:3}});
  expect(bad).toMatchObject({failed:true,data:{status:'invalid_arguments',executed:false,code:'arguments.routine'}});
  expect(actionFeedback(bad).outcomeKind).toBe('fail_schema');
  expect(bad.text).toContain('maxHarvest');
  expect(bad.text).toContain('maxActions');
  for(const routine of [{op:'read',id:'privateProbe'}, {op:'list',category:'privateProbe'}]){
    const failed=await call('mc_script',{routine});
    expect(actionFeedback(failed).outcomeKind).toBe('fail_schema');
    expect(failed.text).not.toContain('privateProbe');
  }
  const nested=await call('mc_script',{...req,params:{...base,privateProbe:'sensitiveValue'}});
  expect(actionFeedback(nested).outcomeKind).toBe('fail_schema');
  expect(nested.text).not.toMatch(/privateProbe|sensitiveValue/);
  expect(runner.read()).toHaveLength(0);
  const corrected=await call('mc_script',{...req,params:{...base,maxActions:3}});
  expect(corrected.execution,corrected.text).toMatchObject({phase:'validated',goalCompleted:false,evidence:{localId:1}});
  expect(runner.read()).toHaveLength(1);
});

it('reports a recent setback and an independent open slot without creating a wake or exposing text',()=>{
  const goal={slot:3,at:500,text:'private text'};
  const last={at:1000,kind:'blocked',taskId:11,text:'secret receipt'};
  const now=120_999;
  const focus=focusAfterBlock(goal,last,now);
  expect(focus).toEqual({slot:3,at:1000});
  for(const time of [900,60_999,901_000])expect(focusAfterBlock(goal,last,time)).toBeUndefined();
  for(const kind of ['done','partial','resumed','suspended','cancelled','reflex'])
    expect(focusAfterBlock(goal,{...last,kind},now)).toBeUndefined();
  for(const patch of [{slot:NaN},{status:'blocked'},{status:'paused'},{lastProgressAt:1001},{resumedAt:1001},{at:1001}])
    expect(focusAfterBlock({...goal,...patch},last,now)).toBeUndefined();
  const q={observedAt:now,waiting:[],running:null,hold:null};
  const ready={at:now,gates:[],afterBlock:focus};
  const msg=actionStateText(q,ready,now)!;
  expect(msg).toMatch(/上次受阻已1分.*#3 未完.*停等约定/);
  expect(msg).not.toMatch(/secret|private|#11/);
  for(const line of [
    actionStateText(q,{...ready,afterBlock:{slot:Infinity,at:1000}},now),
    actionStateText(q,{...ready,windowId:1},now),
    actionStateText(q,{...ready,pausedGoalsOnly:true},now),
    actionStateText(q,{...ready,blockedGoalsOnly:[1]},now),
    actionStateText(q,{...ready,collaboration:{slot:2,phase:'waiting',expiresAt:now+2000}},now),
    actionStateText(q,{...ready,commandBusy:true},now),actionStateText(q,{...ready,escaping:true},now),
    actionStateText(q,{...ready,submerged:{oxygen:3,rescue:'active'}},now),
    actionStateText(q,ready,now,'mc',{stepCount:0}),actionStateText(q,ready,now,'mc',undefined,{observationPaused:true}),
    actionStateText({...q,hold:'battle'},ready,now),actionStateText({...q,observedAt:now-1},ready,now),
    actionStateText(q,ready,now+11_000),
  ]) expect(line??'').not.toContain('上次受阻');
});

it('tags matching completions without storing command arguments in the poll receipt',async()=>{
  const bot={_client:{state:'play'},chat:vi.fn(),tabComplete:vi.fn().mockResolvedValue(['go'])};
  const tool=playerCommandTool({currentBot:()=>bot as never,rules:()=>undefined,busy:()=>false});
  const read=async(command:string)=>(await tool.handler({action:'suggest',command},{} as never)).data;
  const first=await read('/demo g');
  expect(first).toMatchObject({protocol:'agent-mc-command-suggestion/v1',revision:expect.stringMatching(/^[a-f0-9]{64}$/),executes:false});
  expect(JSON.stringify(first)).not.toContain('/demo');
  expect(await read('/demo g')).toEqual(first);
  expect(await read('/other g')).not.toEqual(first);
  bot.tabComplete.mockResolvedValueOnce(['give']);
  expect(await read('/demo g')).not.toEqual(first);
  expect(await read('/login')).toBeUndefined();
  expect(bot.chat).not.toHaveBeenCalled();
});

it.each([false, true])('post-checks repeated stow failures even when queue occupied = %s', async busy => {
  vi.useFakeTimers();
  const r = rig();
  const slots = r.bot.inventory.slots;
  const setItem = (name: string) => {
    slots[9] = { slot: 9, name, count: 2, type: r.bot.registry.itemsByName[name].id, metadata: 0 };
  };
  r.bot.inventory.items = () => slots.filter(Boolean);
  setItem('dirt');
  r.set(1, 64, 0, 'chest');
  if (busy) await r.call('mc_do', { steps: [{ skill: 'control', keys: ['sneak'], durationMs: 2000, mode: 'ground' }] });
  expect(Boolean(r.exec.status().running)).toBe(busy);
  const attempt = () => r.call('mc_do', { queue: 'replace', steps: [
    { skill: 'use', at: [1, 64, 0] }, { skill: 'stow', item: 'cobblestone', count: 64, into: 'open' },
  ] });
  const first = await attempt();
  expect(first.data).toMatchObject({ status: 'blocked', reason: 'stow.missingItem' });
  expect(actionFeedback(first).terminalNoRetry).not.toBe(true);
  await attempt();
  const last = await attempt();
  expect(actionFeedback(last)).toMatchObject({
    code: 'stow.missingItem', outcomeKind: 'fail_precondition', repeatedAdmission: true, terminalNoRetry: true,
  });
  expect(r.exec.status().waiting).toHaveLength(0);
  // A new live stack must be usable immediately, including behind another task.
  setItem('cobblestone');
  const ready = await attempt();
  expect(ready.data.status).toBe('accepted');
  expect(actionFeedback(ready).terminalNoRetry).not.toBe(true);
});

it('does not pool independent admission failures against the same arguments', () => {
  const win = new ActionWindow();
  const reject = (rule: string) => ({ failed: true as const, text: '', meta: { admission: { kind: 'repeat', rule } } });
  win.note('world', 'content', reject('stow.missingItem'), 0);
  expect(win.note('world', 'content', reject('stow.goalReserve'), 1).terminalNoRetry).not.toBe(true);
  expect(win.note('world', 'content', reject('stow.goalReserve'), 2).terminalNoRetry).toBe(true);
  expect(win.note('other', 'content', reject('stow.goalReserve'), 3).terminalNoRetry).not.toBe(true);
});

it('deduplicates only the unused reach past a confirmed face, retaining a fresh frame, risks and raw evidence',async()=>{
  const {call,bot,set}=rig();
  set(0,65,-2,'stone');
  set(-3,65,0,'glass');
  const rays=(n:number)=>({mode:'rays',rays:[[0,0,n],[0,90,n]]});
  const first=await call('mc_observe',rays(6));
  expect(first.data.summary.blockHits).toBe(2);
  const further=await call('mc_observe',rays(12));
  expect(further.data).toMatchObject({summaryPoll:'same_ray_hits',summary:first.data.summary,changed:true});
  expect(further.meta.observation).toEqual(further.data.readout);
  expect(further.data.readout.revision).not.toBe(first.data.readout.revision);
  expect(further.text.length).toBeLessThan(first.text.length);
  bot.health-=1;
  expect((await call('mc_observe',rays(8))).data.summaryPoll).toBeUndefined();
  set(-3,65,0,'air');
  expect((await call('mc_observe',rays(7))).data.summaryPoll).toBeUndefined();
  expect((await call('mc_observe',rays(9))).data.summaryPoll).toBeUndefined();
  set(-3,65,0,'glass');
  expect((await call('mc_observe',rays(10))).data.summaryPoll).toBeUndefined();
  const raw=await call('mc_observe',{...rays(16),detail:'full'});
  expect(raw.data.rays.map((r:any)=>r.range)).toEqual([16,16]);
  expect(raw.data.summaryPoll).toBeUndefined();
});

it('separates the visibility of the target from a changing bystander without hiding a hazard',()=>{
  const survey=new StationarySurvey();
  const sample=(id:number,t:number,scope='a',extra={})=>survey.sample({kind:'sites',
    sites:[{at:[10,63,0],target:null}],focus:{entities:[{id,position:[3,63,0],distance:3}]},...extra
  },[1,63,0],20,t,scope);
  expect(sample(1,0)).toBeUndefined();
  expect(survey.sameSiteEvidence).toBe(false);
  expect(sample(2,1000)).toBeUndefined();
  expect(survey.sameSiteEvidence).toBe(true);
  expect(sample(2,1100,'b')).toBeUndefined();
  expect(survey.sameSiteEvidence).toBe(false);
  expect(sample(2,1200,'b',{next_safe_read:{cursor:'more'}})).toBeUndefined();
  expect(survey.sameSiteEvidence).toBe(false);
  sample(2,1600,'b');
  expect(survey.sameSiteEvidence).toBe(false);
  sample(2,11600,'b');
  expect(survey.sameSiteEvidence).toBe(false);
});

it('reports unchanged partially occluded targets despite a new scene revision and never aliases a new task or connection',async()=>{
  const {call,set,bot,world}=rig();
  const req={mode:'sites',sites:[[0,64,-3],[1,64,-3],[1,64,-1]]};
  for (const h of [64,65]) set(0,h,-1,'stone');
  const first=await call('mc_observe',req);
  expect(first.data.summary.unknownTargets).toBeGreaterThan(0);
  for(let i=1;i<=5;i++){
    bot.entity.yaw=i/10;
    const next=await call('mc_observe',req);
    expect(next.data).toMatchObject({changed:true,siteEvidenceChanged:false,summaryPoll:'same_site_samples'});
    expect(next.text).toContain('"siteEvidenceChanged":false');
    expect(next.text).toContain('未知≠空气');
    expect(next.meta.observation.revision).not.toBe(first.meta.observation.revision);
    expect(next.meta.observation).toEqual(next.data.readout);
  }
  for(const prop of ['connectionGeneration','taskReportVersion']){
    (world as any)[prop]=((world as any)[prop]??0)+1;
    const fresh=await call('mc_observe',req);
    expect(fresh.data.siteEvidenceChanged).toBeUndefined();
    expect(fresh.data.summaryPoll).toBeUndefined();
  }
  for (const h of [64,65]) set(0,h,-1,'air');
  set(0,64,-3,'cobblestone');
  const clear=await call('mc_observe',req);
  expect(clear.data.siteEvidenceChanged).toBeUndefined();
  expect(clear.data.summary.sites[0].target).toBe('cobblestone');
});

it('keeps an idle progress hint on the fresh pending milestone and off unrelated prerequisites', () => {
  const queue={observedAt:1000,waiting:[],hold:null,running:null};
  const stockCheckpoint={slot:2,revision:3,step:1,count:8,required:8};
  const ready={at:1000,gates:[],stockCheckpoint};
  const menu={continuingChoice:'progress'};
  for (const prefix of ['mc','mymc']) {
    const line=actionStateText(queue,ready,1100,prefix,undefined,menu);
    expect(line).toContain('当前 #2 第1步库存 8/8 已够，里程碑未验收');
    expect(line).toContain('核对本目标的 '+prefix+'_goal milestone');
    expect(line).not.toMatch(/_do|补一个前提/);
  }
  expect(actionStateText(queue,{at:1000,gates:[]},1100,'mc',undefined,menu)).toContain('mc_do');
  expect(actionStateText(queue,ready,4000,'mc',undefined,menu)).not.toMatch(/8\/8|补一个前提/);
  expect(actionStateText(queue,{...ready,stockCheckpoint:{...stockCheckpoint,count:7}},1100,'mc',undefined,menu))
    .not.toMatch(/已够|milestone/);
  expect(actionStateText(queue,{...ready,submerged:{oxygen:3,rescue:'off'}},1100)).toContain('先换气');
  expect(actionStateText(queue,{...ready,commandBusy:true},1100)).not.toMatch(/milestone/);
  expect(actionStateText({...queue,observedAt:999},ready,1100)).not.toMatch(/milestone/);
});
