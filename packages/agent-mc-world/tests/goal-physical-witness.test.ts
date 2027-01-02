import { expect, it } from 'vitest';
import { applyGoal, parseGoal, type GoalTable } from '../core/goal-board.ts';
import { restoreGoalCheckpoint } from '../core/goal-checkpoint.ts';
import { coordinateGoalPlan, goalPlanSummary, judgmentNeedsReview, type GoalProbeContext } from '../core/goal-plan.ts';
import { observedEffect } from '../core/observed-effect.ts';
import type { EffectSample } from '../src/contracts/observed-effect.ts';

const dimension='minecraft:overworld';
const scope={realm:'test-realm',agent:'helper',account:'traveller'};
const iso=(t:number)=>new Date(t).toISOString();
const meet={do:'确认Scout_3位置并会合',judgment:'收到位置后到达'};
const food={do:'吃面包补饱食度',judgment:'实测进食成功'};
const bag={source:'inventory',item:'bread',count:'>=1'};
const ridge={do:'登上山脊',judgment:'到达 Y≥120'};
const title='补粮后与Scout_3会合，一起登高看日落（Y≥120山脊）';
const peerNote='在身边看到了 Scout_3';
const locate='对方告知坐标 (32,68,124)，位置已确认';
const ctx=(data:Partial<GoalProbeContext>={})=>({
  dimension,observedAt:200,position:()=>[30,68,120],...data,
} as GoalProbeContext);
function act(t:GoalTable,args:Record<string,unknown>,at=200,context?:GoalProbeContext,world=dimension){
  const op=parseGoal(args,t,world);
  if ('error' in op) return op.error;
  return applyGoal(t,op,{at,day:1,realTime:iso(at)},undefined,undefined,world,undefined,undefined,context);
}
function board(plan:unknown[],text='今日行程'){
  const t:GoalTable={list:[]};
  const result=act(t,{add:{text,plan}},100);
  if(!t.list.length)throw Error(result);
  return t;
}
const copy=(t:GoalTable)=>({list:restoreGoalCheckpoint(
  structuredClone({schema:'agent-mc-goals/v1',scope,savedAt:400,goals:t.list}),scope)});
const mark=(t:GoalTable,judgment:string,context?:GoalProbeContext,step=1,at=200)=>
  act(t,{milestone:{slot:1,step,judgment}},at,context);
const progress=(t:GoalTable)=>goalPlanSummary(t.list[0]!.plan).completed;
function meal(item='bread',when=160,world=dimension,remaining=1) {
  const reading=(at:number,n:number):EffectSample=>({at:iso(at),target:null,inventory:{[item]:n},position:[31,68,123]});
  return {at:when+1,steps:[{skill:'eat',outcome:'ok',observedEffect:
    observedEffect('eat',world,null,reading(when-4,2),reading(when,remaining))}]};
}

it('requires the named player at the end of a lookup or a trip, including a reloaded plan',()=>{
  const named=(n:string)=>ctx({visiblePeerDistance:id=>id===n?3:undefined});
  for(const text of [
    '查询 Scout_3 当前公开位置并前往会合',
    '查明 Scout_3 的最新坐标后，再去当面碰头。',
    '核实 Scout_3 现在的位置，然后到场汇合',
    '前往 Scout_3 所在高地 (25,132,0) 会合',
    '赶到 Scout_3 所在的木屋（-13，65，1）与其碰头',
    '到达 Scout_3 所在位置后见面',
  ]) {
    const step={do:text,judgment:'到达后先与 Scout_3 当面会合，不独自离开'};
    const t=board([step]);
    for(const c of [ctx(),named('Scout_30'),{...named('Scout_3'),dimension:'minecraft:other'}]){
      expect(mark(t,'前置补给已完成。现去查询 Scout_3 位置并会合。',c),text).toContain('会合');
      expect(mark(t,peerNote,c),text).toContain('会合');
      expect(progress(t),text).toBe(0);
    }
    act(t,{done:1});
    expect(t.list).toHaveLength(1);
    mark(t,peerNote,named('Scout_3'));
    expect(progress(t),text).toBe(1);
    expect(progress(copy(t)),text).toBe(1);
    const actual=t.list[0]!.plan!.steps[0]!.evidence!;
    if (!('physical' in actual)) throw Error('unwitnessed meeting');
    delete actual.physical;
    expect(progress(copy(t)),text).toBe(0);
  }
});

it('does not use an earlier success or a nearby body as a receipt for a future meeting',()=>{
  const pending='已取出补给，机关仍受阻。现去查询 Scout_3 位置并会合。';
  const spot=ctx({visiblePeerDistance:n=>n==='Scout_3'?2:undefined});
  const t=board([meet]);
  for(const message of [pending,'我现在准备与 Scout_3 会合','接下来去和 Scout_3 见面','只拿到了坐标，正在前往会合点','On my way to meet Scout_3']){
    expect(mark(t,message,spot)).toContain('会合');
    expect(progress(t)).toBe(0);
  }
  mark(t,'已经和 Scout_3 当面会合，下一步一起去吃饭。',spot);
  expect(progress(t)).toBe(1);
});

it('distinguishes an assigned meeting from directions, alternatives, multiple people and relayed plans',()=>{
  for(const text of [
    '查询 Scout_3 当前公开位置','查询 Scout_3 的会合地点','问 Scout_3 如何到会合点',
    '查询 Scout_3 的坐标或前往会合','查询 Scout_3 与 Guest_9 会合的地点',
    '前往 Scout_3 所在的木屋与队友会合','确认 Scout_3 是否愿意见面',
    '转达“查询 Scout_3 位置并前往会合”','查询 Scout_3 位置并前往会合点查看营地',
  ]) {
    const t=board([{do:text,judgment:'回报查询情况'}]);
    mark(t,'已把问路信息交给对方。');
    expect(progress(t),text).toBe(1);
  }
});

it('does not let possession stand for eating or a known location stand for meeting',()=>{
  const t:GoalTable={list:[]};
  expect(act(t,{add:{text:title,plan:[{do:food.do,verify:bag},meet]}})).toContain('进食');
  expect(t.list).toEqual([]);
  const u=board([meet]);
  expect(mark(u,locate,ctx())).toContain('会合');
  expect(mark(u,'已经面对面了',ctx())).toContain('会合');
  expect(progress(u)).toBe(0);
  act(u,{done:1});expect(u.list).toHaveLength(1);
});

it('binds a single exact peer to a local visible reading and retains that visit after the player leaves',()=>{
  const t=board([meet]);
  const matches=(distance:number)=>ctx({visiblePeerDistance:n=>n==='Scout_3'?distance:undefined});
  for(const distance of [6.01,-1,NaN,Infinity])expect(mark(t,peerNote,matches(distance))).toContain('会合');
  expect(mark(t,peerNote,{...matches(2),dimension:'minecraft:elsewhere'})).toContain('会合');
  expect(mark(t,peerNote,{...matches(2),observedAt:0},1,20_000)).toContain('会合');
  expect(mark(t,'还没见到对方',matches(2))).toContain('会合');
  mark(t,peerNote,matches(6));
  expect(progress(t)).toBe(1);
  const saved=copy(t);
  expect(progress(saved)).toBe(1);
  act(saved,{done:1},450,undefined,'minecraft:elsewhere');expect(saved.list).toHaveLength(1);
  act(saved,{done:1},460);expect(saved.list).toHaveLength(0);
  const step=t.list[0]!.plan.steps[0]!;
  step.do='与Scout_30会合';
  expect(judgmentNeedsReview(step)).toBe(true);
  expect(progress(copy(t))).toBe(0);
});

it('refuses a stale or fabricated judgment from an older checkpoint, without deleting the goal',()=>{
  const t=board([meet]);
  Object.assign(t.list[0]!.plan.steps[0]!,{state:'judged',completedAt:200,evidence:{judgedAt:200,note:locate}});
  const saved=copy(t);
  expect(progress(saved)).toBe(0);
  expect(act(saved,{done:1},411)).toMatch(/重开|reopen/);
  expect(saved.list).toHaveLength(1);
});

it('reads the actual meal outcome and consumes its evidence only once within a plan',()=>{
  const t=board([food,{...food,do:'吃掉面包'}]);
  const note='本人吃掉了一块面包';
  const failed=meal();failed.steps[0]!.outcome='fail';
  for (const row of [failed,meal('apple'),meal('bread',98),meal('bread',158,'minecraft:other'),meal('bread',170,dimension,2)]) {
    expect(mark(t,note,ctx({productionReports:()=>[row]}))).toContain('进食');
    expect(progress(t)).toBe(0);
  }
  const first=meal();
  mark(t,note,ctx({productionReports:()=>[first]}));expect(progress(t)).toBe(1);
  expect(mark(t,note,ctx({productionReports:()=>[first]}),2,220)).toContain('进食');
  mark(t,note,ctx({productionReports:()=>[first,meal('bread',233)]}),2,250);
  expect(progress(copy(t))).toBe(2);
});

const sourceAction = {do:'从箱子 [31,68,124] 取出一份面包', judgment:'按箱子所在格与净增量确认'};
function taken(item='bread',when=140,world=dimension,x=31,after=2) {
  const reading=(at:number,n:number):EffectSample=>({at:iso(at),target:{name:'chest',stateId:1234},inventory:{[item]:n},position:[31,68,123]});
  return {at:when+1,steps:[{skill:'take',outcome:'ok',observedEffect:
    observedEffect('take',world,[x,68,124],reading(when-4,1),reading(when,after))}]};
}

it('does not credit a pre-existing item as a withdrawal or a subsequent meal',()=>{
  const compound='从补给箱领取面包并食用一份';
  for(const text of [compound,'从指定补给箱中取出一份面包','先从箱子拿面包，再吃掉一个','取出面包并吃掉','Take bread from the chest and eat it','Withdraw one bread from a barrel']){
    const t:GoalTable={list:[]};
    expect(act(t,{add:{text:'补给',plan:[{do:text,verify:bag}]}})).toMatch(/取出|领取|进食/);
    expect(t.list).toHaveLength(0);
  }
  const t:GoalTable={list:[]};
  expect(act(t,{add:{text:'补给',plan:[{do:compound,judgment:'箱子有面包'}]}})).toMatch(/分开|拆分/);
  expect(act(t,{add:{text:compound,plan:[{do:'备好面包',verify:bag}]}})).toMatch(/分开|拆分/);
  expect(t.list).toHaveLength(0);
  for(const text of ['背包至少有一份面包','储备面包，饿了再吃','面包不够时从箱子取','从箱子取或自己制作面包','与朋友讨论从箱子取面包','备好供别人食用的面包','Prepare bread to eat later','Carry bread from a chest or craft it']) {
    expect(board([{do:text,verify:bag}]).list).toHaveLength(1);
  }
});

it('retains old stock-only goals after reload but invalidates the mismatched evidence',()=>{
  const t=board([{do:'准备好食物',verify:bag}]);
  const step=t.list[0]!.plan!.steps[0]!;
  const prior=ctx({inventoryReady:()=>true,world:{inventory:()=>new Map([['bread',1]])} as GoalProbeContext['world']});
  expect(coordinateGoalPlan(t.list[0]!.plan!,prior).completed).toBe(1);
  step.do='从补给箱拿出面包并吃掉一份';
  const resumed=copy(t);
  expect(resumed.list[0]?.plan?.steps[0]?.do).toBe(step.do);
  expect(progress(resumed)).toBe(0);
  expect(act(resumed,{done:1},500)).toContain('分开');
  expect(resumed.list).toHaveLength(1);
});

it('requires withdrawal in this plan and at the requested container before crediting a separate meal',()=>{
  const t=board([sourceAction,food],'从补给箱领取面包并食用一份');
  const note='从箱子取到了面包，随身 1→2';
  const failed=taken();failed.steps[0]!.outcome='fail';
  const pickup=taken();pickup.steps[0]!.skill='pickup';
  const wrong=taken();wrong.steps[0]!.observedEffect.before.target!.name='barrel';
  for(const report of [failed,pickup,wrong,taken('apple'),taken('bread',88),taken('bread',140,'minecraft:other'),taken('bread',140,dimension,32),taken('bread',140,dimension,31,1),meal()]){
    expect(mark(t,note,ctx({productionReports:()=>[report]}))).toContain('取出');
    expect(progress(t)).toBe(0);
  }
  const reports=ctx({productionReports:()=>[taken(),meal()]});
  mark(t,note,reports);expect(progress(copy(t))).toBe(1);
  expect(mark(t,'已吃了一份面包',ctx({productionReports:()=>[taken()]}),2)).toContain('进食');
  mark(t,'已吃下一份面包，背包 2→1',reports,2);expect(progress(copy(t))).toBe(2);
  const other=copy(t);
  other.list[0]!.plan!.steps[0]!.do='从箱子 [29,68,124] 取出一份面包';
  expect(progress(copy(other))).toBeLessThan(2);
});

it('rejects double spending and out-of-order take and eat receipts even on reloaded plans',()=>{
  const take={do:'从箱子取出面包',judgment:'见到取出回执'};
  const t=board([take,take,food]);
  const reports=ctx({productionReports:()=>[taken(),meal(),taken('bread',180)]});
  mark(t,'已取出面包 1→2',ctx({productionReports:()=>[taken()]}));
  const restarted=copy(t);expect(progress(restarted)).toBe(1);
  mark(restarted,'旧读数不能算第二次取出面包',reports,2,450);expect(progress(restarted)).toBe(1);
  mark(t,'再次取出面包 1→2',ctx({productionReports:()=>[taken()]}),2);expect(progress(t)).toBe(1);
  const result=mark(t,'第二次从箱子取出面包',reports,2);expect(progress(t),result).toBe(2);
  mark(t,'已经吃掉一块',reports,3);expect(progress(t)).toBe(2);
  mark(t,'现在吃掉一块，库存 2→1',ctx({productionReports:()=>[meal('bread',190)]}),3);
  expect(progress(copy(t))).toBe(3);
});

it('keeps the height objective separate from collecting directions and meeting',()=>{
  const t:GoalTable={list:[]};
  expect(act(t,{add:{text:title,plan:[food,meet]}})).toContain('Y≥120');
  expect(t.list).toHaveLength(0);
  const u=board([food,meet,ridge],title);
  mark(u,'消耗面包一份',ctx({productionReports:()=>[meal()]}));
  mark(u,peerNote,ctx({visiblePeerDistance:()=>3}),2,210);
  expect(mark(u,'站上山脊了',ctx(),3,220)).toContain('Y=68');
  expect(progress(u)).toBe(2);
  mark(u,'实测山脊高度为 121',ctx({position:()=>[38,121,84]}),3,230);
  expect(progress(copy(u))).toBe(3);
});

it('leaves supplies, directions, alternatives, and explicitly checking hunger alone',()=>{
  for(const text of ['准备面包以便补给','带上够吃的面包','备好与Scout_3会合前的食物','领取食用物资','留面包给朋友吃']) {
    expect(board([{do:text,verify:bag}]).list).toHaveLength(1);
  }
  expect(board([{do:'恢复饱食度',verify:{source:'status',field:'food',equals:'>=16'}}]).list).toHaveLength(1);
  for(const text of ['询问Scout_3会合地点','约好与Scout_3会合时间','确认Scout_3的位置','到达 Y≥70 或在山下会合','调查Scout_3是否到场']) {
    const t=board([{do:text,judgment:'查清下一站'}],'查明能否登高到 Y≥120');
    mark(t,'已确认目的地是村庄南门'); expect(progress(t)).toBe(1);
  }
});
it('blocks stale consumption after reopening even across a reload and lets a new meal count',()=>{
  const t=board([food]);
  const note='面包实际扣了一份';
  mark(t,note,ctx({productionReports:()=>[meal()]}));
  expect(progress(t)).toBe(1);
  act(t,{reopen:{slot:1,step:1,reason:'重做并重新取证'}},240);
  expect(progress(t)).toBe(0);
  const saved=copy(t);
  mark(saved,note,ctx({productionReports:()=>[meal()]}),1,430);
  expect(progress(saved)).toBe(0);
  mark(saved,note,ctx({productionReports:()=>[meal('bread',440)]}),1,450);
  expect(progress(saved)).toBe(1);
});

it('retains target and evidence rules on revision, malformed copies, and independent addon consumers',()=>{
  const t=board([meet]);
  const old=structuredClone(t);
  const r=act(t,{revise:{slot:1,expectedRevision:1,text:'出发',plan:[{do:'eat bread',verify:bag}]}});
  expect(r).toContain('进食');
  expect(t).toEqual(old);
  const position={source:'position',dimension,region:[[10,64,2],[12,66,3]]};
  expect(act({list:[]},{add:{text:'同行',plan:[{do:'meet up with Scout_3',verify:position}]}})).toContain('会合');
  expect(act({list:[]},{add:{text:title,plan:[{do:'登高',verify:position}]}})).toContain('Y≥120');
  expect(board([{do:'登高',verify:{...position,region:[[10,120,2],[12,123,3]]}}],title).list).toHaveLength(1);
  mark(t,peerNote,ctx({visiblePeerDistance:()=>1}));
  const evidence=t.list[0]!.plan.steps[0]!.evidence!;
  if (!('physical' in evidence) || !evidence.physical) throw Error('expected a bound sample');
  Object.assign(evidence.physical,{uuid:'test',extra:'unexpected'});
  const persisted=JSON.stringify(copy(t));
  expect(persisted).not.toMatch(/"uuid"|unexpected/);
  evidence.physical.observedAt=23;
  expect(progress(copy(t))).toBe(0);
});

it('samples the active player in sight rather than a roster entry, camera, spoofed name or stale entity',async()=>{
  const {MinecraftWorld}=await import('../core/world.ts');
  const {Vec3}=await import('vec3');
  const {MINECRAFT_CLIENT_DEFAULTS}=await import('../src/client/config.ts');
  const stranger='11111111-1111-4111-b111-111111111111';
  const account='11111111-1111-4111-a111-111111111111';
  const peer={id:2,username:'Scout_3',type:'player',uuid:account,height:1.8,position:new Vec3(2,69,0),invisible:false};
  const player={entity:peer,uuid:account,username:peer.username,gamemode:0};
  const entities:Record<number,typeof peer>={2:peer};
  const players:Record<string,typeof player>={Scout_3:player};
  let wall=false;
  const bot={
    health:19,game:{dimension},entity:{id:1,uuid:stranger,position:new Vec3(2,69,4),yaw:0,pitch:0},
    entities,players,blockAt:(p:InstanceType<typeof Vec3>)=>wall&&p.z===2
      ?{name:'stone',position:p.floored(),boundingBox:'block',shapes:[[0,0,0,1,1,1]]}
      :{name:'air',position:p.floored(),boundingBox:'empty',shapes:[]},
  };
  class Probe extends MinecraftWorld {
    camera='';
    protected override realmKey(){return 'isolated';}
    protected override isCamera(name:string){return name===this.camera;}
    read(){return this.goalProbeContext(bot as never).visiblePeerDistance!('scout_3');}
  }
  const w=new Probe({cfg:structuredClone(MINECRAFT_CLIENT_DEFAULTS),botName:'fixture'});
  expect(w.read()).toBe(4);
  peer.invisible=true;expect(w.read()).toBeUndefined();peer.invisible=false;
  wall=true;expect(w.read()).toBeUndefined();wall=false;
  w.camera='Scout_3';expect(w.read()).toBeUndefined();w.camera='';
  player.gamemode=3;expect(w.read()).toBeUndefined();player.gamemode=0;
  players.SCOUT_3={...player,username:'SCOUT_3'};expect(w.read()).toBeUndefined();delete players.SCOUT_3;
  peer.uuid=stranger;expect(w.read()).toBeUndefined();peer.uuid=account;
  player.uuid='22222222-2222-4222-a222-222222222222';expect(w.read()).toBeUndefined();player.uuid=account;
  entities[2]={...peer};expect(w.read()).toBeUndefined();entities[2]=peer;
  peer.position.y+=8;expect(w.read()).toBeUndefined();
},30_000);


const acceptance={do:'到场提交验收',judgment:'复核后 ready=true 或验收通过'};
it('does not advance to delivery while a required check is negative, even after reload',()=>{
  for(const note of [
    '开关已经操作，实测输出 0/2，未通过',
    '读回 {"ready":false}。下一步检查接线。',
    '验收失败，等修好再验收通过',
    '验收未通过，接下来先修电路',
    'check result: ready=false, still blocked',
  ]){
    const t=board([acceptance]);
    const issue=mark(t,note,ctx());
    expect(progress(t),note).toBe(0);
    expect(issue).toMatch(/验收|通过/);
    const saved=board([acceptance]);
    mark(saved,'收到 ready=true，现场验收通过',ctx());
    expect(progress(saved)).toBe(1);
    (saved.list[0]!.plan!.steps[0]!.evidence as {note:string}).note=note;
    const restored=copy(saved);
    expect(progress(restored)).toBe(0);
    expect(judgmentNeedsReview(restored.list[0]!.plan!.steps[0]!)).toBe(true);
  }
});
it('keeps a completed diagnosis distinct from approval, and allows later positive evidence',()=>{
  for(const [step,note] of [
    [acceptance,'原先未通过；修复后实测 ready=true'],
    [acceptance,'最初 ready=false，复验已通过'],
    [{do:'观察现场',judgment:'查明是否验收通过，记录失败也算'},'查明故障，验收未通过'],
    [{do:'核对输出',judgment:'如实记录验收结果'},'检查过了，输出 0/2，未通过'],
  ] as const){
    const t=board([step]);
    const result=mark(t,note,ctx());
    expect(progress(t),result).toBe(1);
  }
});

const gatedReward={do:'复验并领取本次奖励',judgment:'verify 通过后领取，未通过不宣称完成'};
const actuator={do:'接线并操作开关',judgment:'实际操作回执能对应开关状态与活塞动作'};
it('requires an actual pass before claiming a conditional reward, including mixed-language gates',()=>{
  for(const [judgment,note] of [
    [gatedReward.judgment,'verify 未通过。补齐缺路后再验，先保留委托'],
    [gatedReward.judgment,'verify 未通过。目标已完成'],
    ['复验通过后领取','复验未通过，等修好再验收通过'],
    ['claim after verification passes','verification failed; still waiting'],
    ['核验通过后才交付','核验失败，准备重试'],
    ['verify 通过后领取','verification pending'],
  ]){
    const t=board([{...gatedReward,judgment}]);
    const issue=mark(t,note,ctx());
    expect(progress(t),note+' '+issue).toBe(0);
    expect(issue).toMatch(/验收|通过/);
  }
});
it('does not let an input toggle stand for a downstream response',()=>{
  for(const note of [
    '开关 powered true→false、false→true，线路可带动机关',
    '扳动开关，实测活塞未伸出，等修好再看',
    '拉杆已通断。计划确认活塞已伸出',
    '操作后实际通断输出 0/2，仍缺一路',
    '拉杆触发，下次检查活塞伸缩',
    '已操作开关，等待活塞伸出',
    '活塞 extended=false，先修好再试',
    '实际通断 1/2，第二路仍需修复',
  ]){
    const t=board([actuator]);
    const issue=mark(t,note,ctx());
    expect(progress(t),note+' '+issue).toBe(0);
    expect(issue).toContain('输出');
  }
});
it('rechecks both downstream gates on restore without rewriting history or closing the project',()=>{
  const t=board([actuator,gatedReward]);
  mark(t,'扳动开关，实测活塞已伸出又缩回',ctx());
  mark(t,'复验已通过，奖励已领取',ctx(),2,250);
  expect(progress(t)).toBe(2);
  const steps=t.list[0]!.plan!.steps;
  (steps[0].evidence as {note:string}).note='仅拉杆 powered false→true';
  (steps[1].evidence as {note:string}).note='verify 未通过，暂不可行';
  const notes=steps.map(s=>structuredClone(s.evidence));
  const restored=copy(t);
  const plan=restored.list[0]!.plan!;
  expect(goalPlanSummary(plan).completed).toBe(0);
  expect(plan.steps.map(judgmentNeedsReview)).toEqual([true,true]);
  expect(plan.steps.map(s=>s.evidence)).toEqual(notes);
  expect(goalPlanSummary(plan).next).toBe(plan.steps[0]);
});
it('preserves positive corrections, measurement-only work, and verified full output',()=>{
  for(const [step,note] of [
    [gatedReward,'原先未通过，修好后 verify 已通过，领取成功'],
    [gatedReward,'已通过验收，拿到奖励。规则：若未通过不领取'],
    [actuator,'开关已复位，实测通断输出：2/2'],
    [actuator,'拉杆打开后，黏性活塞 extended=true'],
    [{do:'检查电路',judgment:'观察开关和活塞是否动作'},'拉杆 powered true，活塞没动作'],
    [{do:'测试开关',judgment:'操作开关并记录 powered 状态'},'powered true→false'],
    [{do:'检查委托',judgment:'记录 verify 是否通过'},'verify 未通过'],
  ] as const){
    const t=board([step]);
    const result=mark(t,note,ctx());
    expect(progress(copy(t)),note+' '+result).toBe(1);
  }
});
