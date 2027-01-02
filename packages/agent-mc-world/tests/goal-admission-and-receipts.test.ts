import { afterEach, expect, it, vi } from 'vitest';
import { methodHarness } from './method-harness.ts';
import { goalAttention, goalContinuity, goalContinuityLine } from '../core/goal-attention.ts';
import { recordExploration, wantsExploration } from '../core/goal-exploration.ts';

const plan = [{do:'核对交付', judgment:'journal 已结算'}];
const rigs: ReturnType<typeof methodHarness>[] = [];
const setup = () => {
  const r = methodHarness('1.21.1');
  rigs.push(r);
  return r;
};
afterEach(() => { for(const r of rigs.splice(0)) r.close(); vi.useRealTimers(); });

it('keeps a measured zero-stock pause across reads until the item arrives or the bounded hold expires',()=>{
  const w=setup().world as any;
  const inv=new Map<string,number>(), start=Date.now();
  let observedAt=start;
  w.goalInventoryContext=()=>({observedAt,realm:'demo',dimension:'overworld',connectionGeneration:7,
    inventoryReady:()=>true,world:{inventory:()=>inv}});
  w.setGoal({add:{text:'灯台检查',plan}});
  expect(w.setGoal({pause:1,reason:'施工缺红石；库房待核'})).toContain('已暂停');
  observedAt+=28_000;
  inv.set('stone',4);
  expect(w.setGoal({resume:1})).toContain('redstone');
  expect(w.goalTable().list[0].status).toBe('paused');
  inv.set('redstone',1);
  expect(w.setGoal({resume:1})).toContain('已恢复');
  inv.clear();
  w.setGoal({pause:{slot:1,reason:'missing redstone'}});
  expect(w.setGoal({resume:1})).toContain('仍暂停');
  observedAt+=120_000;
  expect(w.setGoal({resume:1})).toContain('已恢复');
  w.setGoal({pause:{slot:1,reason:'并不缺红石，等同伴'}});
  expect(w.setGoal({resume:1})).toContain('已恢复');
});

it('pivots on a temporary evidence hold without requiring a journal refresh or rewriting a goal',()=>{
  const w=setup().world as any, now=Date.now();
  w.setGoal({add:{text:'check the crossing',plan}});
  const first=w.goalTable().list[0].slot;
  w.extensionGoalDeferral=(g:{slot:number},time:number)=>g.slot===first&&time<now+100?'no new evidence':undefined;
  const idle=w.sceneGoals(null,now);
  expect(idle.first).toBeUndefined();
  expect(idle.admissionReview).toBeUndefined();
  expect(idle.deferred).toContain('no new evidence');
  w.setGoal({add:{text:'restore food reserves',plan}});
  const board=structuredClone(w.goalTable().list);
  expect(board).toHaveLength(2);
  const focus=w.sceneGoals(null,now);
  expect(focus.first?.slot).toBe(board.find((g:{slot:number})=>g.slot!==first).slot);
  expect(focus.ordered.at(-1)).toMatchObject({slot:first,status:'blocked'});
  expect(w.sceneGoals(null,now+100).deferred).toBe('');
  expect(w.goalTable().list).toEqual(board);
});

it('keeps the only unverified assignment visible and reads it once off the snapshot path',async()=>{
  const {actionStateText}=await import('../core/action-feedback.ts');
  const {describeIdleWork}=await import('../src/client/idle-work.ts');
  const r=setup(), w=r.world as any;
  const now=Date.now();
  w.extensionGoalScope=()=> 'self:bound';
  w.setGoal({add:{text:'check the crossing',plan}});
  const board=w.goalTable().list;
  const entry=board[0];
  entry.evidenceScope='self:bound';
  const before=structuredClone(board);
  let held=true;
  w.extensionGoalAdmission=()=>held?'not current':null;
  const read=vi.fn(async()=>({delivered:true}));
  w.extensionGoalRefresh=()=>held?{key:'sample1',read}:undefined;
  w.goalWorld=()=> 'overworld';
  w.canIdle=()=>false;
  const view=w.sceneGoals(null,now);
  expect(view.first).toBeUndefined();
  expect(view.admissionReview).toEqual([{slot:1,revision:1}]);
  const work=w.idleWorkFacts({dimension:'overworld',position:r.bot.entity.position},view.ordered,now,view);
  expect(work.goal).toBeUndefined();
  expect(describeIdleWork(work).join('')).toContain('#1 v1');
  const ready={at:now,gates:[],goalBoardFull:true,admissionReview:work.admissionReview};
  const queue={observedAt:now,running:null,hold:null,waiting:[]};
  expect(actionStateText(queue,ready,now)).toMatch(/#1 前提待核.*保留原槽/u);
  expect(actionStateText({...queue,hold:'combat'},ready,now)).not.toContain('前提待核');
  expect(actionStateText(queue,ready,now+11_000)).toBeNull();
  w.refreshGoalProof(now);
  expect(read).not.toHaveBeenCalled();
  w.canIdle=()=>true;
  for (const status of ['paused','blocked']) {
    entry.status=status;
    expect(w.sceneGoals(null,now).admissionReview).toBeUndefined();
    w.refreshGoalProof(now);
  }
  if (before[0].status===undefined) delete entry.status; else entry.status=before[0].status;
  expect(read).not.toHaveBeenCalled();
  w.refreshGoalProof(now);
  await Promise.resolve();
  w.refreshGoalProof(now+121_000);
  expect(read).toHaveBeenCalledTimes(1);
  expect(w.sceneGoals(null,now).first).toBeUndefined();
  held=false;
  expect(w.sceneGoals(null,now).first.slot).toBe(1);
  expect(w.sceneGoals(null,now).admissionReview).toBeUndefined();
  expect(board).toEqual(before);
});

it.each([false,true])('reviews a held goal once without requiring random idle behavior (enabled=%s)',async enabled=>{
  const {world,bot,said,keys}=setup(), w=world as any;
  Object.assign(w.cfg.idle,{enabled,allowMovement:false});
  Object.assign(bot.pathfinder,{isMoving:()=>false});
  Object.assign(bot,{getControlState:(key:string)=>!!keys[key as keyof typeof keys]});
  w.setGoal({add:{text:'inspect the crossing',plan}});
  const board=w.goalTable().list;
  board[0].evidenceScope='fixture:crossing';
  const original=structuredClone(board), now=Date.now();
  const read=vi.fn(async()=>({status:'sent'}));
  w.goalWorld=()=> 'fixture:field';
  w.extensionGoalAdmission=()=> 'awaiting current facts';
  w.extensionGoalRefresh=()=>({key:'fixture:observation',read});

  expect(w.canIdle()).toBe(enabled);
  expect(w.sceneGoals(null,now).admissionReview).toEqual([{slot:1,revision:1}]);
  expect(read).not.toHaveBeenCalled();
  // A veto does not spend the one read allowed for this observation.
  const blocked=(obj:any,key:string,value:unknown)=>{
    const old=obj[key];
    try {
      obj[key]=value;
      w.refreshGoalProof(now);
      expect(read,key).not.toHaveBeenCalled();
    } finally { obj[key]=old; }
  };
  blocked(w.bridge,'connected',false);
  blocked(w.bridge,'invSynced',false);
  blocked(w,'shuttingDown',true);
  blocked(w,'host',undefined);
  blocked(w.executor,'status',()=>({running:{id:1},waiting:[],hold:null}));
  blocked(w.executor,'status',()=>({running:null,waiting:[{id:2}],hold:null}));
  blocked(w.executor,'status',()=>({running:null,waiting:[],hold:'safety'}));
  blocked(w,'combat',{active:true});
  blocked(w,'reflexes',{envActive:true});
  blocked(w,'idleQuietUntil',now+60_000);
  blocked(w,'idleBehavior',{active:true});
  blocked(bot,'currentWindow',{id:7});
  blocked(bot.inventory,'selectedItem',{name:'stone'});
  blocked(bot.entity,'onGround',false);
  blocked(bot.pathfinder,'isMoving',()=>true);
  blocked(keys,'forward',true);
  w.refreshGoalProof(now);
  await Promise.resolve();
  w.refreshGoalProof(now+121_000);
  expect(read).toHaveBeenCalledTimes(1);
  expect(w.sceneGoals(null,now).first).toBeUndefined();
  expect(board).toEqual(original);
  expect(w.canIdle()).toBe(enabled);
  expect(w.cfg.idle.allowMovement).toBe(false);
  expect(said).toEqual([]);
  expect(Object.values(keys).some(Boolean)).toBe(false);
});

it('selects the one refreshable witness among historical slots without selecting a job',()=>{
  const w=setup().world as any;
  const now=Date.now();
  w.setGoal({add:{text:'older contract',plan}});
  w.setGoal({add:{text:'latest contract',plan}});
  const board=w.goalTable().list;
  for(const row of board)row.evidenceScope='bound:'+row.slot;
  w.goalWorld=()=> 'overworld';
  w.canIdle=()=>true;
  w.extensionGoalAdmission=()=> 'not verified';
  const read=vi.fn(async()=>{});
  w.extensionGoalRefresh=(g:any)=>({key:'sample'+g.slot,read});
  w.refreshGoalProof(now);
  expect(read).not.toHaveBeenCalled();
  w.extensionGoalRefresh=(g:any)=>g.slot===2?{key:'sample2',read}:undefined;
  w.extensionGoalAdmission=(g:any)=>g.slot===2?'not verified':null;
  w.refreshGoalProof(now+1);
  expect(read).not.toHaveBeenCalled();
  w.extensionGoalAdmission=()=> 'not verified';
  expect(w.sceneGoals(null,now).admissionReview).toHaveLength(2);
  w.refreshGoalProof(now+2);
  expect(read).toHaveBeenCalledTimes(1);
  expect(w.sceneGoals(null,now).first).toBeUndefined();
});

it('coalesces stale evidence by identity, including pending reads and unknown delivery',async()=>{
  const {GoalProofReader}=await import('../core/goal-attention.ts');
  const reader=new GoalProofReader(), report=vi.fn();
  let settle!:()=>void;
  const read=vi.fn(()=>new Promise<void>(resolve=>{settle=resolve;}));
  reader.tryRead(1,{key:'one',read},report);
  reader.tryRead(65_000,{key:'two',read},report);
  expect(read).toHaveBeenCalledTimes(1);
  settle();await Promise.resolve();
  const lost=vi.fn(async()=>{throw Error('timeout');});
  reader.tryRead(66_000,{key:'two',read:lost},report);
  await Promise.resolve();
  reader.tryRead(160_000,{key:'two',read:lost},report);
  reader.tryRead(170_000,{key:'one',read:lost},report);
  expect(lost).toHaveBeenCalledTimes(1);
  expect(report.mock.calls).toEqual([[false],[true]]);
});

it('refuses entity and item names as physical goal blocks without modifying an existing goal', async()=>{
  const r=setup(), w=r.world as any;
  const cmd=w.tools().find((t:any)=>t.name==='mc_goal')!;
  const call=(args:unknown)=>cmd.handler(args,{role:'main',log:r.host.log});
  const check=(is:string)=>({text:'记录勘查地点',plan:[{do:'核对目标格',verify:{source:'block',at:[1,64,2],is}}]});
  for(const is of ['marker','minecraft:marker','bread']) {
    const out=await call({add:check(is)});
    expect(out).toMatchObject({failed:true,feedback:{outcomeKind:'fail_schema'}});
    if (is.includes('marker')) expect(out.text).toMatch(/mc_map.*judgment.*position/u);
  }
  expect(w.goalTable().list).toHaveLength(0);
  await call({add:check('chest')});
  expect(await call({revise:{slot:1,expectedRevision:1,...check('marker')}})).toMatchObject({failed:true});
  expect(w.goalTable().list).toMatchObject([{revision:1,plan:{steps:[{verify:[{is:'chest'}]}]}}]);
  const {goalBlockTypeIssue}=await import('../core/goal-plan.ts');
  const custom={...w.goalTable().list[0].plan,steps:[{verify:[{source:'block',is:'example:marker'}]}]};
  expect(goalBlockTypeIssue(custom,r.bot.registry)).toBeUndefined();
  const incomplete={blocksByName:{},entitiesByName:{'example:marker':{}}};
  expect(goalBlockTypeIssue(custom,incomplete)).toBeUndefined();
});

it('keeps one slot per exclusive server identity across aliases, with independent subgoals', () => {
  const w = setup().world as any;
  w.extensionGoalIdentity = (g:any) => /订单|交付/.test(g.text) ? 'order:9' : undefined;
  w.extensionGoalScope = (g:any) => w.extensionGoalIdentity(g);
  w.setGoal({add:{text:'交付样本', target:'port', plan}});
  expect(w.goalClosure({add:{text:'完成本周订单', plan}})).toMatchObject({failed:true, text:expect.stringContaining('#1 v1')});
  w.setGoal({add:{text:'收集样本', target:'port', plan}});
  const revise = {expectedRevision:1, text:'订单进展', plan, reason:'更新计划'};
  expect(w.goalClosure({revise:{...revise,slot:2}})).toMatchObject({failed:true});
  expect(w.goalClosure({revise:{...revise,slot:1}})).toContain('goal-revision');
  expect(w.goalTable().list).toMatchObject([{revision:2,evidenceScope:'order:9'},{revision:1}]);
});
it('does not persist an availability conflict as a goal, or erase a pre-existing goal on projection', () => {
  const w=setup().world as any;
  w.setGoal({add:{text:'调查地点',plan}});
  w.setGoal({add:{text:'领取订单',plan}});
  const before = structuredClone(w.goalTable().list);
  let availableOnly=true;
  w.extensionGoalAdmission = (g:any)=>availableOnly && g.text.includes('订单') ? '尚未接取' : null;
  expect(w.goalClosure({add:{text:'交付订单',plan}})).toMatchObject({failed:true});
  const view=w.sceneGoals(null,Date.now());
  expect(view.first.slot).toBe(1);
  expect(goalContinuityLine(view)).toContain('尚未接取');
  expect(w.goalTable().list).toEqual(before);
  availableOnly=false;
  expect(w.sceneGoals(null,Date.now()).deferred).toBe('');
});
it('separates an authoritative counter from a geographically observed landmark', () => {
  const w=setup().world as any;
  w.setGoal({add:{text:'探索附近',kind:'explore',plan}});
  const g=w.goalTable().list[0];
  expect(wantsExploration(g)).toBe(false);
  expect(recordExploration(g,[{world:'minecraft:overworld',source:'visible-block',label:'bell',
    at:[0,64,1],observer:[0,64,0],seenAt:g.at+10}])).toEqual([]);
  g.plan.steps[0].do='调查地标';
  expect(wantsExploration(g)).toBe(true);
});
it('refreshes the body while avoiding a repeat of the same terminal across adjacent turns',async()=>{
  vi.useFakeTimers();
  const r=setup(), w=r.world as any;
  const queue=r.world.tools().find(t=>t.name==='mc_queue')!;
  const call=async(round:number,args={})=>await queue.handler(args,{role:'test',log:r.host.log,round}) as any;
  w.onTaskReport({kind:'blocked',taskId:7,text:'任务#7脚前无支撑'});
  expect((await call(1)).text).toContain('脚前无支撑');
  w.onTurnEnded();
  const next=await call(2);
  expect(next.text).toContain('历史 #7');
  expect(next.text).not.toContain('脚前无支撑');
  expect(next.data.last.taskId).toBe(7);
  expect((await call(3,{taskId:7})).text).toContain('脚前无支撑');
  w.onTaskReport({kind:'done',taskId:8,text:'任务#8已抵达'});
  expect((await call(4)).text).toContain('已抵达');
});

it('requires an explicit validated new attempt and resets progress without adding another slot',()=>{
 const w=setup().world as any;
 let scope:string|undefined='attempt:a';
 w.extensionGoalScope=(g:any)=>g.target==='current'||g.target==='old'?scope:undefined;
 w.setGoal({add:{text:'原计划',target:'old',plan:[{id:'first',...plan[0]},...plan]}});
 expect(w.setGoal({milestone:{slot:1,step:'#first',judgment:'已核验'}})).not.toContain('找不到步骤');
 const revise={slot:1,expectedRevision:1,text:'新计划',reason:'更换场次',target:'current',plan,restartAttempt:true};
 const get=()=>w.goalTable().list[0],prev=JSON.stringify(get());
 expect(get().evidenceScope).toBe('attempt:a');
 for(const invalid of [{},{restartAttempt:'yes'},{evidenceScope:'forged'},{progress:{current:1}},{target:'unknown'},{expectedRevision:7}]){
   w.setGoal({revise:{...revise,...invalid}});
   expect(JSON.stringify(get())).toBe(prev);
 }
 scope=undefined;
 w.setGoal({revise});
 expect(JSON.stringify(get())).toBe(prev);
 scope='attempt:b';
 const result=JSON.parse(w.setGoal({revise}));
 expect(result).toMatchObject({attemptRestarted:true,goalCompleted:false});
 expect(get()).toMatchObject({evidenceScope:'attempt:b',revision:2,target:'current',progress:null});
 expect(w.goalTable().list).toHaveLength(1);
 expect(get().plan.steps[0].evidence).toBeFalsy();
 expect(JSON.stringify(get().plan)).not.toContain('已核验');
});

it('retains a complete object and judgment example when hiding goal step fields',async()=>{
  const {GOAL_PLAN_OUTLINE:guide}=await import('../src/client/index.ts');
  const {parseGoal}=await import('../core/goal-board.ts');
  expect(guide).toContain('仅判断步');
  expect(guide).toContain('暂缓用 pause:slot');
  expect(guide).toContain('永久撤销才用 drop:');
  expect(guide).toContain('自动核验');
  expect(guide).toContain('reason 写在 revise 内');
  const [stock,handOff]=guide.slice(guide.indexOf('{"add"')).split('。')[0]!.split(' 或 ').map(x=>parseGoal(JSON.parse(x)));
  expect(stock).toMatchObject({kind:'add',plan:{steps:[{verify:[{source:'inventory',item:'bread'}],judgment:null}]}});
  expect(handOff).toMatchObject({kind:'add',plan:{steps:[{verify:null,judgment:'核对收货回执'}]}});
  for(const m of guide.matchAll(/\{"source":"(?:block|position)".*?\}/g)){
    expect(parseGoal({add:{text:'Check',plan:[{do:'inspect',verify:JSON.parse(m[0])}]}})).toMatchObject({kind:'add'});
  }
});

it('tells an accepted legacy verify string from an actual proof without changing evidence or revision JSON',()=>{
  const w=setup().world as any;
  const legacy=[{do:'Collect',verify:'have 10 apples'}];
  expect(w.setGoal({add:{text:'Collect',plan:legacy}})).toContain('按 judgment 登记');
  expect(w.goalTable().list[0].plan.steps[0]).toMatchObject({state:'pending',judgment:'have 10 apples',verify:null});
  const revise={slot:1,expectedRevision:1,text:'Now have 11',plan:[{do:'Count',verify:'have 11 apples'}]};
  expect(JSON.parse(w.setGoal({revise}))).toMatchObject({kind:'goal-revision',goalCompleted:false,verificationNote:expect.stringContaining('按 judgment 登记')});
  expect(w.setGoal({revise})).not.toContain('按 judgment 登记');
  expect(w.setGoal({add:{text:'Confirm delivery',plan}})).not.toContain('按 judgment 登记');
});

it('shows a waiting prerequisite with an unrelated active slot without dispatching it or persisting the order',async()=>{
  const w=setup().world as any, now=Date.now(), expiresAt=now+5000;
  w.setGoal({add:{text:'盘点木料',plan}});
  w.setGoal({add:{text:'共同搭桥',plan}});
  const goals=w.goalTable().list, original=structuredClone(goals);
  const need={attempt:'example',expiresAt,slots:[2],label:'搭桥',required:2,confirmed:2,participationReady:false,verify:'核距离',invite:'联系'};
  w.extensionGoalRequirement=()=>need;
  const {GoalFeasibility}=await import('../core/goal-feasibility.ts');
  const check=new GoalFeasibility();
  w.goalAdjustment=(at:number)=>check.evaluate('test',need,[],at);
  const scene=()=>w.sceneGoals(null,now);
  expect(scene()).toMatchObject({collaboration:{phase:'defer',slot:2,other:1,expiresAt},first:{slot:1}});
  expect(w.sceneGoals(null,expiresAt).collaboration).toBeUndefined();
  expect(goals).toEqual(original);
  need.participationReady=true;
  expect(scene().collaboration).toBeUndefined();
  need.participationReady=false;
  goals[0].status='paused';
  expect(scene().collaboration.other).toBeUndefined();
  goals[1].status='blocked';
  expect(scene().collaboration).toBeUndefined();
});
it('keeps a scoped recheck visible when admission expires without reviving or inviting for the blocked goal',async()=>{
  const w=setup().world as any, now=Date.now(), expiresAt=now+5000;
  w.setGoal({add:{text:'盘点木料',plan}});
  w.setGoal({add:{text:'共同搭桥',plan}});
  const goals=w.goalTable().list, original=structuredClone(goals);
  const need={attempt:'one',expiresAt,slots:[2],required:2,confirmed:1,label:'搭桥',verify:'核实工程状态',invite:'联系',recheckOnly:true};
  w.extensionGoalRequirement=()=>need;
  w.extensionGoalAdmission=(goal:any)=>goal.slot===2?'确认记录已过期，需再核实':null;
  const {GoalFeasibility}=await import('../core/goal-feasibility.ts');
  const check=new GoalFeasibility();
  w.goalAdjustment=(at:number)=>check.evaluate('test',need,[{account:'Friend',familiarity:10}],at);
  const scene=(at=now)=>w.sceneGoals(null,at);
  expect(scene().deferred).toContain('#2');
  expect(scene().ordered.find((g:any)=>g.slot===2).status).toBe('blocked');
  expect(scene().collaboration).toMatchObject({phase:'defer',slot:2,other:1,expiresAt});
  expect(scene().adjustment.partner).toBeUndefined();
  expect(scene().first.slot).toBe(1);
  expect(goals).toEqual(original);
  expect(scene(expiresAt).collaboration).toBeUndefined();
  need.recheckOnly=false;
  expect(scene().collaboration).toBeUndefined();
  need.recheckOnly=true;
  for(const status of ['paused','blocked']){
    goals[1].status=status;
    expect(scene().collaboration).toBeUndefined();
  }
  goals[1].status='active';
  goals[1].recheckHold=true;
  expect(scene().collaboration).toBeUndefined();
});
it('calls current measurement progress automatic, not a manual milestone or verified outcome', async()=>{
  const {renderGoalPlanTransition}=await import('../core/goal-plan.ts');
  const line=renderGoalPlanTransition({kind:'advance',from:0,to:1,total:2,evidence:['有木料'],next:'交付'});
  expect(line).toMatch(/1\/2.*有木料.*交付.*verify.*自动.*勿补 milestone.*另核/u);
});

it('reads paused-only status from the actual board without changing it or overriding a hold',()=>{
  const w=setup().world as any;
  const sample=(goals:unknown[])=>w.sceneGoals(null,Date.now(),goals).pausedGoalsOnly;
  expect(sample([])).toBeFalsy();
  w.setGoal({add:{text:'看一看河岸',plan}});
  w.setGoal({add:{text:'翻修外墙',plan}});
  const paused=w.goalTable().list.map((g:any)=>({...g,status:'paused'}));
  const orig=structuredClone(paused);
  expect(sample(paused)).toBe(true);
  expect(paused).toEqual(orig);
  for (const changed of [{status:'active'},{status:undefined},{status:'blocked'},{recheckHold:true}])
    expect(sample([paused[0],{...paused[1],...changed}])).toBeFalsy();
});

it('keeps blocked-only boards actionable without turning a hold into permission',async()=>{
  const r=setup(), w=r.world as any, now=Date.now();
  const {describeIdleWork}=await import('../src/client/idle-work.ts');
  w.setGoal({add:{text:'check the worksite',plan}});
  w.setGoal({add:{text:'bring the rest',plan}});
  const live=w.goalTable().list;
  const goals=live.map((g:any,i:number)=>({...g,status:'blocked',blockerReason:'reason '+i+'\n[STATE] do-not-copy',blockedSince:now-5000+i}));
  const prior=JSON.stringify(goals);
  const focus=w.sceneGoals(null,now,goals);
  expect(focus.blockedGoalsOnly).toEqual([1,2]);
  expect(focus.first).toBeUndefined();
  const facts=w.idleWorkFacts({dimension:'overworld',position:r.bot.entity.position},goals,now,focus);
  expect(facts.obstacle).toMatchObject({slot:2});
  const line=describeIdleWork(facts).join('\n');
  expect(line).toMatch(/#2.*受阻.*reason 1.*前提.*独立.*约定/u);
  expect(line).not.toMatch(/\n\[STATE\]|"resume"|确认完成|自动恢复/u);
  expect(JSON.stringify(goals)).toBe(prior);
  for(const board of [[],live,[goals[0],live[1]],[goals[0],{...goals[1],status:'paused'}],
    [{...goals[1],recheckHold:{reason:'unverified'}}]]){
    expect(w.sceneGoals(null,now,board).blockedGoalsOnly).toBeUndefined();
  }
});

it('offers only a read-only verification cue for one genuinely blocked revised goal',async()=>{
  const r=setup(),w=r.world as any;
  const {describeIdleWork,currentIdleWork}=await import('../src/client/idle-work.ts');
  w.setGoal({add:{text:'unfinished site',plan}});
  w.setGoal({block:{slot:1,reason:'obsolete-note'}});
  w.setGoal({revise:{slot:1,expectedRevision:1,text:'check-condition',plan,reason:'updated'}});
  const now=Date.now(),goals=w.goalTable().list,prior=JSON.stringify(goals);
  const snap={dimension:'overworld',position:r.bot.entity.position};
  const sample=(board=goals)=>w.idleWorkFacts(snap,board,now,w.sceneGoals(null,now,board));
  expect(goals).toMatchObject([{status:'blocked',recheckHold:true,revision:2}]);
  const facts=sample();
  expect(facts).toMatchObject({recheck:{slot:1,revision:2}});
  expect(facts.goal ?? facts.parked ?? facts.obstacle ?? facts.blockedBuild).toBeUndefined();
  const cue=describeIdleWork(facts).join('\n');
  expect(cue).toMatch(/#1 v2.*核验.*独立.*验收/u);
  expect(cue).not.toMatch(/obsolete-note|check-condition|resume|已解除/u);
  expect(currentIdleWork({idleWork:facts},now+10001)).toBeUndefined();
  expect(describeIdleWork({...facts,meal:{food:3,candidates:1,paused:0}}).join('')).not.toContain('核验一处');
  for(const change of [{status:'paused'},{status:'active'},{recheckHold:false},{recheckHold:{}}])
    expect(sample([{...goals[0],...change}])?.recheck).toBeUndefined();
  expect(sample([...goals,{...goals[0],slot:2}])?.recheck).toBeUndefined();
  w.goalConflict=()=> 'derived';
  expect(sample()?.recheck).toBeUndefined();
  w.goalConflict=()=>undefined;
  w.extensionGoalRequirement=()=>({slots:[1],expiresAt:now+1000});
  w.goalAdjustment=()=>({phase:'defer'});
  expect(sample()?.recheck).toBeUndefined();
  expect(JSON.stringify(goals)).toBe(prior);
  expect(r.exec.status()).toMatchObject({running:null,waiting:[]});
});

it('keeps a unique revised site inspectable on a full blocked board without resuming any slot',async()=>{
  const r=setup(), w=r.world as any, now=Date.now();
  const {describeIdleWork}=await import('../src/client/idle-work.ts');
  const snap={dimension:'overworld',position:r.bot.entity.position};
  w.setGoal({add:{text:'check the worksite',plan}});
  const board:any[]=[1,2,3,4].map(slot=>({...w.goalTable().list[0],slot,at:now-1000,text:'blocked action '+slot,
    status:'blocked',blockerReason:'old',revision:1}));
  Object.assign(board[1],{blueprint:'west-farm',kind:'build',revision:2,recheckHold:true});
  const sample=(goals:any[])=>w.idleWorkFacts(snap,goals,now,w.sceneGoals(null,now,goals));
  const before=JSON.stringify(board);
  const work=sample(board);
  expect(work.recheck).toEqual({slot:2,revision:2});
  expect(work.goal ?? work.parked ?? work.obstacle ?? work.blockedBuild).toBeUndefined();
  expect(describeIdleWork(work).join('')).toMatch(/#2 v2.*核验/);
  for(const delta of [{status:'active'},{status:'paused'},{recheckHold:true},{blueprint:'second-site'}]){
    expect(sample([{...board[0],...delta},...board.slice(1)])?.recheck).toBeUndefined();
  }
  expect(JSON.stringify(board)).toBe(before);
  expect(r.exec.status()).toMatchObject({running:null,waiting:[]});
});

it('keeps assertion truth separate from a successful read and from goal credit',async()=>{
  const r=setup(),w=r.world as any;
  const cmd=w.tools().find((t:any)=>t.name==='mc_check')!;
  const call=(checks:unknown)=>cmd.handler({checks},{role:'main',log:r.host.log});
  const inv={inv:{sand:1}};
  expect(await call([])).toMatchObject({failed:true,feedback:{outcomeKind:'fail_schema'},data:{verified:null}});
  expect(await call([{}])).toMatchObject({failed:true,feedback:{outcomeKind:'fail_schema'},data:{verdicts:['error']}});
  const bad=await call([inv]);
  expect(bad).toMatchObject({feedback:{outcomeKind:'ok',code:'checks.unmet'},data:{verified:false,verdicts:['bad']}});
  expect(bad.failed).toBeUndefined();
  expect(bad.execution).toBeUndefined();
  expect(bad.text).toBe(w.runCheck({checks:[inv]}));
  expect(await call([inv])).toMatchObject({feedback:{outcomeKind:'ok_repeat_warn',code:'checks.unmet'}});
  const item={name:'sand',count:1,slot:9};
  r.bot.inventory.slots[9]=item;
  (r.bot.inventory as any).items=()=>[item];
  expect(await call([inv])).toMatchObject({feedback:{outcomeKind:'ok',code:'checks.matched'},data:{verified:true,verdicts:['ok']}});
  expect(await call([inv,{}])).toMatchObject({feedback:{code:'checks.partial'},data:{verified:null,verdicts:['ok','error']}});
  w.bridge.invSynced=false;
  expect(await call([inv])).toMatchObject({feedback:{code:'checks.inconclusive'},data:{verified:null}});
  const peek=w.checkWorld(r.bot);
  w.checkWorld=()=>({...peek,cell:()=>null});
  const missing=await call([{at:[1,64,0],is:'stone'}]);
  expect(missing).toMatchObject({feedback:{outcomeKind:'ok',code:'checks.inconclusive'},data:{verified:null,verdicts:['unknown']}});
  expect(missing.failed).toBeUndefined();
  expect(r.exec.status()).toMatchObject({running:null,waiting:[]});
});

it('gives the current paused slots without claiming a standing pause order or reactivating work',async()=>{
  const r=setup(), w=r.world as any, now=Date.now();
  const {describeIdleWork,currentIdleWork}=await import('../src/client/idle-work.ts');
  w.setGoal({add:{text:'unfinished site',plan}});
  const goals=w.goalTable().list.map((g:any)=>({...g,status:'paused',blockerReason:'private-note'}));
  const prior=JSON.stringify(goals);
  const focus=w.sceneGoals(null,now,goals);
  const snap={dimension:'overworld',position:r.bot.entity.position,invSynced:true,inventory:[{name:'fishing_rod',count:1}]};
  const facts=w.idleWorkFacts(snap,goals,now,focus);
  expect(facts).toMatchObject({parked:{slots:[1],item:'fishing_rod'}});
  expect(facts.goal).toBeUndefined();
  expect(currentIdleWork({idleWork:facts},now+10001)).toBeUndefined();
  const text=describeIdleWork(facts).join('\n');
  expect(text).toMatch(/#1.*停手.*守约.*自主.*钓竿/u);
  expect(text).not.toMatch(/private-note|恢复工程|resume|水边就在|正在钓鱼|已获许可/u);
  const missing=w.idleWorkFacts({...snap,invSynced:false},goals,now,focus);
  expect(missing.parked.item).toBeUndefined();
  expect(describeIdleWork(missing).join('\n')).toContain('inspire');
  expect(describeIdleWork({...facts,meal:{food:2,candidates:1,paused:0}}).join('\n')).not.toMatch(/钓竿|inspire/);
  expect(JSON.stringify(goals)).toBe(prior);
  const held=[{...goals[0],recheckHold:{reason:'unverified'}}];
  expect(w.idleWorkFacts(snap,held,now,w.sceneGoals(null,now,held))?.parked).toBeUndefined();
});

it('keeps repeated identical edits out of revision events and goal storage', () => {
  const w=setup().world as any;
  const changed = vi.spyOn(w,'emit');
  const save = vi.spyOn(w.goalCheckpoints,'save');
  const original = {text:'Walk the road',plan};
  w.setGoal({add:original});
  const revised = {text:'Visit the landmark',plan,slot:1,expectedRevision:1,reason:'Road closed'};
  expect(w.goalClosure({revise:revised})).toContain('"kind":"goal-revision"');
  const writes = save.mock.calls.length;
  const before = structuredClone(w.goalTable().list[0]);
  for (let i=0;i<8;i++) {
    const again = w.goalClosure({revise:{...revised,expectedRevision:2}});
    expect(JSON.parse(again)).toMatchObject({kind:'goal-unchanged',revision:2,changed:false,goalCompleted:false});
  }
  expect(w.goalTable().list[0]).toEqual(before);
  expect(save).toHaveBeenCalledTimes(writes);
  expect(changed.mock.calls.filter(([name])=>name==='minecraft.goal.revision')).toHaveLength(1);
  expect(w.goalClosure({revise:revised})).toMatchObject({failed:true});
});

it('surfaces only an inspection for a unique revised bound attempt on a blocked board',()=>{
  const r=setup(), w=r.world as any, now=Date.now();
  w.setGoal({add:{text:'verify a bound attempt',plan}});
  const board=[1,2,3,4,5].map(slot=>({...w.goalTable().list[0],slot,text:'different goal '+slot,at:now-2000,status:'blocked',blockerReason:'old',revision:3}));
  Object.assign(board[3],{recheckHold:true,evidenceScope:'bound:1'});
  const sample=(rows:any[])=>w.idleWorkFacts({dimension:'overworld',position:r.bot.entity.position},rows,now,w.sceneGoals(null,now,rows));
  const before=JSON.stringify(board);
  expect(sample(board)?.recheck).toEqual({slot:4,revision:3});
  expect(sample(board)?.goal).toBeUndefined();
  expect(JSON.stringify(board)).toBe(before);
  for (const change of [{status:'paused'},{status:'active'},{recheckHold:true}])
    expect(sample([{...board[0],...change},...board.slice(1)])?.recheck).toBeUndefined();
  expect(sample(board.map(g=>({...g,evidenceScope:undefined})))?.recheck).toBeUndefined();
  r.exec.shutdown();
});

it('keeps a parked attempt authoritative over a reordered draft without transferring its evidence', () => {
  const w = setup().world as any;
  w.setGoal({add:{text:'核对新线路',plan}});
  w.setGoal({add:{text:'老工程',plan}});
  const table=w.goalTable();
  const [draft,owner]=table.list;
  owner.evidenceScope='work:7';
  owner.status='paused';
  w.extensionGoalIdentity=(g:any)=>g.text.includes('线路')?'work:7':undefined;
  w.extensionGoalScope=w.extensionGoalIdentity;
  w.bindGoalAttempts(table);
  expect(draft.evidenceScope).toBeUndefined();
  expect(w.sceneGoals(null,Date.now()).first).toBeFalsy();
  expect(w.goalClosure({add:{text:'再核线路',plan}})).toMatchObject({failed:true});
  expect(owner.status).toBe('paused');
  expect(table.list).toHaveLength(2);
});

it('keeps a paused owner and blocked aliases parked without silencing independent recovery',async()=>{
  const { IdleReadinessWakePolicy }=await import('../src/client/idle-readiness-wake.ts');
  const r=setup(), w=r.world as any, now=Date.now();
  const board=[
    {slot:4,text:'draft',status:'blocked',revision:3,plan,blockerReason:'stale alias',blockedSince:now-50},
    {slot:1,text:'bound',status:'paused',revision:9,plan,evidenceScope:'project:9'},
    {slot:3,text:'errand',status:'blocked',revision:2,plan,blockerReason:'no stock',blockedSince:now-200},
  ];
  const copy=structuredClone(board);
  w.extensionGoalIdentity=(g:any)=>g.text==='draft'?'project:9':undefined;
  const view=w.sceneGoals(null,now,board);
  expect(view.first).toBeFalsy();
  expect(view.deferred).toContain('#4');
  expect(view.inactiveMixGoals).toEqual({paused:[1],blocked:[4,3]});
  const work=w.idleWorkFacts({dimension:'overworld',position:r.bot.entity.position},board,now,view);
  expect(work.inactiveMix.obstacle?.slot).toBe(3);
  expect(JSON.stringify(work)).not.toContain('stale alias');
  const facts:any={idleWork:work,world:{key:'world'},performanceActivity:{mode:'idle',scopeId:'one',observedAt:now},
    readiness:{at:now,gates:[],inactiveMixGoals:view.inactiveMixGoals},liveQueue:{observedAt:now,running:null,hold:null,waiting:[]}};
  const p=new IdleReadinessWakePolicy({initialIdleMs:10_000,retryAfterCueMs:20_000,recheckAfterRetryMs:25_000});
  for(const nowMs of [now-120_000,now-110_000,now-90_000]) p.sample({nowMs,ready:true,busy:false});
  expect(p.parkedOpportunity(facts,now)?.due).toBe(true);
  expect(p.takeIdleRecovery(facts,now)?.attempt).toBe(1);
  expect(board).toEqual(copy);
  for (const change of [{status:'active'},{recheckHold:true}]) {
    expect(w.sceneGoals(null,now,[{...board[0],...change},...board.slice(1)]).inactiveMixGoals).toBeUndefined();
  }
});

it('routes only independent activity while all runnable goals are deferred by the pack', async()=>{
  const {describeIdleWork}=await import('../src/client/idle-work.ts');
  const {IdleReadinessWakePolicy}=await import('../src/client/idle-readiness-wake.ts');
  const r=setup(), w=r.world as any, now=Date.now();
  w.setGoal({add:{text:'project',plan}});
  const saved=w.goalTable().list[0].plan;
  const board=[{slot:1,text:'project',plan:saved,revision:7,evidenceScope:'test:1',status:'active'},
    {slot:3,text:'old',plan,revision:5,status:'blocked',blockerReason:'old proof',blockedSince:now-100}];
  const copy=structuredClone(board);
  w.extensionGoalDeferral=(g:any,t:number)=>g.slot===1 && t<=now?'untrusted report':undefined;
  w.extensionGoalAdmission=(g:any)=>g.slot===3?'unrelated old order':null;
  const view=w.sceneGoals(null,now,board);
  expect(view.admissionReview).toBeUndefined();
  expect(view.first).toBeFalsy();
  const idleWork=w.idleWorkFacts({dimension:'overworld',position:r.bot.entity.position},board,now,view);
  expect(idleWork.independentWhileDeferred).toEqual([1]);
  const note=describeIdleWork(idleWork).join(' ');
  expect(note).toContain('保留暂缓目标 #1');
  expect(note).not.toMatch(/untrusted|old proof|#3|resume/);
  const policy=new IdleReadinessWakePolicy({initialIdleMs:10_000,retryAfterCueMs:20_000,recheckAfterRetryMs:25_000});
  for(const nowMs of [now-120_000,now-110_000,now-90_000]) policy.sample({nowMs,ready:true,busy:false});
  const facts:any={idleWork,world:{key:'a'},performanceActivity:{mode:'idle',observedAt:now,scopeId:'one'},
    readiness:{at:now,gates:[]},liveQueue:{observedAt:now,running:null,hold:null,waiting:[]}};
  expect(policy.takeIdleRecovery({...facts,readiness:{...facts.readiness,submerged:true}},now)).toBeUndefined();
  expect(policy.takeIdleRecovery(facts,now,true)?.attempt).toBe(1);
  expect(w.sceneGoals(null,now+1,board).first?.slot).toBe(1);
  for(const extra of [{slot:2,text:'fresh',plan:saved},{slot:2,text:'pending',status:'blocked',recheckHold:true,plan:saved}])
    expect(w.sceneGoals(null,now,[...board,extra]).independentWhileDeferred).toBeUndefined();
  expect(board).toEqual(copy);
});

it('keeps a safe alternative across stored state transitions and unrelated admission failures',async()=>{
  const {describeIdleWork}=await import('../src/client/idle-work.ts');
  const r=setup(), w=r.world as any, now=Date.now();
  w.setGoal({add:{text:'project',plan}});
  const saved=w.goalTable().list[0].plan;
  w.extensionGoalDeferral=(g:any)=>g.slot===1?'scheduling':undefined;
  for(const status of ['active','paused','blocked']) for(const rejects of [false,true]){
    w.extensionGoalAdmission=(g:any)=>rejects&&g.slot===3?'expired':null;
    const goals=[{slot:1,text:'project',status,evidenceScope:'job:7',plan:saved,blockerReason:'pending',blockedSince:now-900},
      {slot:3,text:'old',status:'blocked',blockerReason:'obsolete',blockedSince:now-100,plan:saved}];
    const project=(board:any[])=>w.idleWorkFacts({dimension:'overworld',position:r.bot.entity.position},board,now,w.sceneGoals(null,now,board));
    const work=project(goals);
    const hint=describeIdleWork(work).join(' ');
    expect(hint.length).toBeGreaterThan(0);
    expect(work?.goal).toBeUndefined();
    if(rejects)expect(hint).not.toContain('obsolete');
    if(status==='blocked'&&rejects){
      expect(work.independentWhileDeferred).toEqual([1,3]);
      expect(project([{...goals[0],recheckHold:true},goals[1]])?.independentWhileDeferred).toBeUndefined();
      expect(project([{...goals[0],status:'blocked',blockerReason:undefined}])?.independentWhileDeferred).toEqual([1]);
    }
  }
});

it('closes a verified walk past an existing shelter without accepting unbuilt housing', () => {
  const w=setup().world as any;
  const check=vi.spyOn(w,'checkManualShelter').mockReturnValue({cells:[],defect:'NO_NEW_WALLS'});
  const visit={do:'实地核对草地',judgment:'记录草地区域可见物'};
  w.setGoal({add:{text:'到自建木屋北侧草地短探并返回',plan:[visit]}});
  w.setGoal({milestone:{slot:1,step:1,judgment:'实测北侧地表为草方块，路边有两朵蒲公英，已原路返回。'}});
  const walk=w.setGoal({done:1});
  expect(w.goalTable().list,walk).toHaveLength(0);
  expect(check).not.toHaveBeenCalled();
  w.setGoal({add:{text:'在林地新建一座木屋',plan:[{do:'搭完木屋',judgment:'实地检查房体'}]}});
  const home=w.setGoal({milestone:{slot:1,step:1,judgment:'实地检查确认小屋已经建好，墙面和屋顶齐全。'}});
  expect(home).toContain('NO_NEW_WALLS');
  expect(w.goalTable().list).toHaveLength(1);
});

it('preserves a step-specific hold clock across identical reports without conflating a second step or a new reason',()=>{
  const r=setup(), w=r.world as any;
  const time=vi.spyOn(Date,'now').mockReturnValue(1000000);
  try {
    w.setGoal({add:{text:'查验林道',plan:[...plan,{do:'到另一端核验',judgment:'取回实测记录'}]}});
    const block=(step:number,reason='需要授权')=>w.setGoal({block:{slot:1,step,reason}});
    block(1);
    const goal=w.goalTable().list[0];
    expect(goal.plan.steps[0].blocker.blockedAt).toBe(1000000);
    const saved=structuredClone(goal);
    time.mockReturnValue(1300000);
    expect(block(1)).toContain('未更改');
    expect(goal).toEqual(saved);
    block(2);
    expect(goal.plan.steps[1].blocker.blockedAt).toBe(1300000);
    block(1,'需在入口换票');
    expect(goal.plan.steps[0].blocker.blockedAt).toBe(1300000);
    expect(goal.blockerReason).toBe('需在入口换票');
  } finally {time.mockRestore();}
});

it('projects only the scheduled goal and latest holds, with objective identity and the unmet condition before any log',()=>{
  const {world}=setup(), w=world as any;
  w.setGoal({add:{text:'去渡口',plan}});
  w.setGoal({add:{text:'验证桥面',plan:[{do:'核实桥板缺口',judgment:'现场验收结果'}]}});
  w.setGoal({block:{slot:1,step:1,reason:'等待'.repeat(42)+'。拿到通行许可后再来。'}});
  const goals=w.goalTable().list;
  const saved=structuredClone(goals);
  const view=goalAttention(goals,Date.now());
  const card=goalContinuity(view.ordered,view.first,'minecraft:overworld')!;
  expect(card.focus).toContain('#2 v1');
  expect(card.focus).toContain('核实桥板缺口');
  expect(card.holds[0]).toContain('拿到通行许可后再来');
  expect(card.index).toContain('#1 v1阻');
  expect(card.focus).not.toContain('等待');
  expect(goalContinuity(goals,view.first,null)).toBeUndefined();
  expect(goalContinuity([],view.first,'overworld')).toBeUndefined();
  expect(goals).toEqual(saved);
});

it('keeps the latest local resume conditions on a full board without letting a pause or array order bury them', () => {
  const w=setup().world as any;
  w.setGoal({add:{text:'修理通道',plan}});
  const seed=w.goalTable().list[0];
  const goals=[1,2,3,4,5].map((slot,i)=>({
    ...structuredClone(seed), slot, status:slot===5?'paused':'blocked',
    blockedSince:[300,100,400,200,500][i], blockerReason:'恢复条件'+slot,
  }));
  const before=structuredClone(goals);
  for(const board of [goals,[...goals].reverse()]) {
    const view=goalAttention(board,1000);
    const card=goalContinuity(view.ordered,view.first,'minecraft:overworld')!;
    expect(card.holds).toEqual([expect.stringContaining('恢复条件3'),expect.stringContaining('恢复条件1')]);
    expect(card.index).toContain('#5 v1停');
    expect(card.focus).toContain('暂无可执行步骤');
    expect(card.focus).not.toContain('待做');
  }
  expect(goals).toEqual(before);
});

it('retains the other local blocked goals as separate unverified leads even when two newer holds fill the detail budget',()=>{
  const w=setup().world as any;
  w.setGoal({add:{text:'安排补给',plan}});
  const seed=w.goalTable().list[0];
  const list=[1,2,3,4].map(slot=>({
    ...structuredClone(seed), slot, revision:slot+2, status:'blocked', evidenceScope:'run:'+slot,
    target:[2,3].includes(slot)?'修理通道':'第七批供货', blockedSince:[10,30,40,20][slot-1],
    blockerReason:'条件'+slot,
  }));
  list[0].plan.steps[0].do='核实木板×4';
  list[3].plan.steps[0].do='取得砂砾×8';
  const before=structuredClone(list);
  for(const board of [list,[...list].reverse()]) {
    const card=goalContinuity(board,undefined,'minecraft:overworld')!;
    expect(card.holds).toEqual([expect.stringContaining('条件3'),expect.stringContaining('条件2')]);
    expect(card.focus).toContain('#4 第七批供货「取得砂砾×8」');
    expect(card.focus).toContain('#1 第七批供货「核实木板×4」');
    expect(card.focus).toContain('分别核验');
    expect(card.focus).not.toContain('run:');
    expect(card.index).toContain('#1 v3阻');
    expect(card.index).toContain('#4 v6阻');
    expect(card.focus.length).toBeLessThanOrEqual(175);
  }
  expect(list).toEqual(before);
});

it('keeps paused, held, foreign, non-actionable and untrusted entries out of the short local prerequisite list',()=>{
  const w=setup().world as any;
  w.setGoal({add:{text:'查看入口',plan}});
  const seed=w.goalTable().list[0];
  const board=[1,2,3,4,5].map(slot=>({
    ...structuredClone(seed),slot,status:'blocked',blockedSince:10-slot,target:'备用口粮'+slot,
  }));
  board[2].status='paused';
  board[3].recheckHold=true;
  board[4].plan.steps[0].verify=[{source:'path',dimension:'another_world'}];
  const render=()=>goalContinuity(board,undefined,'minecraft:overworld')!.focus;
  expect(render()).not.toContain('备用口粮');
  board[4].plan.steps[0].verify=undefined;
  board[4].plan.steps[0].do='/example warp old';
  expect(render()).toContain('备用口粮5');
  expect(render()).not.toContain('warp');
  board[4].target='unsafe://example';
  expect(render()).not.toContain('unsafe');
  board[4].target='备用口粮5';
  board[4].plan.steps=[];
  expect(render()).not.toContain('备用口粮');
  board[4].plan=structuredClone(seed.plan);
  board[0].status='active';
  expect(goalContinuity(board,board[0],'minecraft:overworld')!.focus).not.toContain('备用口粮5');
});

it('returns the original version when an unbound subplan copies the pending first actions with tighter checks',()=>{
  const w=setup().world as any;
  w.goalWorld=()=> 'minecraft:overworld';
  const head=['准备石料做支架','切割木板做顶棚','安装门口的围栏'].map(action=>({do:action,judgment:'现场查看实物'}));
  const original={text:'修建山顶木屋并核实入口通行',target:'minecraft:overworld',plan:[...head,{do:'验证来回通行',judgment:'实际走通'}]};
  w.setGoal({add:original});
  const before=structuredClone(w.goalTable().list);
  const subplan=[{do:head[0]!.do,verify:{source:'inventory',item:'stone',count:2}},...head.slice(1)];
  const proposal={text:'准备山顶木屋所需的前半段材料',plan:subplan};
  expect(w.setGoal({add:proposal})).toMatch(/#1 v1.*revise.*target/);
  expect(w.goalTable().list).toEqual(before);
  expect(w.setGoal({add:{...proposal,target:'east_site'}})).toContain('#2');
});

it('never equates two jobs by title, short shared steps, a foreign plan, or an extension-owned attempt',()=>{
  const w=setup().world as any;
  w.goalWorld=()=> 'minecraft:overworld';
  const head=['准备石料做支架','切割木板做顶棚','安装门口的围栏'].map(action=>({do:action,judgment:'现场查看实物'}));
  w.setGoal({add:{text:'修建山顶木屋',plan:[...head,{do:'验证来回通行',judgment:'实际走通'}]}});
  const old=w.goalTable().list[0];
  const proposal={text:'山顶木屋材料',plan:{steps:head}};
  const conflict=()=>w.goalConflict(proposal,[old]);
  expect(conflict()).toContain('#1');
  expect(w.goalConflict({...proposal,text:'建造南侧货仓'},[old])).toBeNull();
  expect(w.goalConflict({...proposal,plan:{steps:head.slice(0,2)}},[old])).toBeNull();
  for(const patch of [{evidenceScope:'a'},{siteId:'other'},{target:'minecraft:outside'},{status:'blocked'},{status:'paused'}]) {
    expect(w.goalConflict(proposal,[{...old,...patch}])).toBeNull();
  }
  w.extensionGoalIdentity=(g:any)=>g===old?'test:bound':undefined;
  expect(conflict()).toBeNull();
});
