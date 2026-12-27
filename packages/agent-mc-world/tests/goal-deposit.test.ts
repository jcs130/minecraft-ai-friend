import { expect, it } from 'vitest';
import { applyGoal, parseGoal, type GoalTable } from '../core/goal-board.ts';
import { coordinateGoalPlan, type GoalProbeContext } from '../core/goal-plan.ts';
import { depositHint, linkDeposit } from '../core/goal-deposit.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { MinecraftWorld } from '../core/world.ts';
import { MINECRAFT_CLIENT_DEFAULTS } from '../src/client/config.ts';
import type { Bot } from 'mineflayer';
import { methodHarness } from './method-harness.ts';

const cell = {x: 8, y: 65, z: -3};
const item = 'cobblestone';
const project = () => ({text:'收集32个圆石存进基地箱子',plan:[
  {do:'收集一些圆石或石头用于建筑', verify:{source:'inventory', item, count:'>=32'}},
  {do:'把收集的圆石存进基地箱子', judgment:'箱子圆石数量增加'},
]});
function idOf(hint?:string) {
  const id=hint?.match(/evidenceId:"([a-f0-9]{16})"/)?.[1];
  expect(id,hint).toBeTruthy();
  return id!;
}
const judgment='已核实箱内圆石从88增至140，存入52个圆石';
function fixture() {
  const ctx={observedAt:160, realm:'unit',dimension:'minecraft:world_new',connectionGeneration:5,
    inventoryReady:()=>true, world:{inventoryReady:()=>true,inventory:()=>new Map()}} as unknown as GoalProbeContext;
  const table:GoalTable={list:[]};
  function run(input:Record<string,unknown>,at=160) {
    const op=parseGoal(input,table,ctx.dimension);
    if ('error' in op) throw new Error(op.error);
    return applyGoal(table,op,{at,realTime:'test',day:null},undefined,undefined,ctx.dimension,undefined,undefined,ctx);
  }
  run({add:project()},50);
  const g=table.list[0]!;
  function send() {
    return linkDeposit(table.list,ctx,cell,item,52,150,{before:52,after:0,openedAt:100});
  }
  return {table,g,ctx,run,send};
}

it('requires an explicit storage judgment, credits the historical checkpoint only once, leaves live inventory empty',()=>{
  const {g,table,ctx,run,send}=fixture();
  const second=structuredClone(g); second.slot=2; table.list.push(second);
  const before=structuredClone(table),hint=send(),evidenceId=idOf(hint);
  expect(hint).toContain('#1/#2');
  expect(depositHint(g,ctx)).toContain(evidenceId);
  expect(table).toEqual(before);
  for (const input of [{slot:1,step:1,evidenceId,judgment},{slot:1,step:2,evidenceId:'0000000000000000',judgment},
    {slot:1,step:2,judgment},{slot:1,step:2,evidenceId,judgment:'存入104个圆石'},{slot:1,step:2,evidenceId,judgment:'尚未完成，等待存入'}]) {
    expect(run({milestone:input})).not.toContain('这次登记');
    expect(table).toEqual(before);
  }
  const milestone={slot:1,step:2,judgment,evidenceId};
  expect(run({milestone})).toContain('这次登记');
  expect(g.plan.steps.map(s=>s.state)).toEqual(['verified','judged']);
  expect(g.plan.steps[0]?.evidence).toMatchObject({observedAt:100,verdict:'ok'});
  expect(g.plan.steps[1]?.evidence).toMatchObject({depositId:evidenceId});
  expect(run({milestone})).toContain('原步骤已登记');
  expect(run({milestone:{...milestone,slot:2}})).not.toContain('这次登记');
  expect(second).toEqual(before.list[1]);
  coordinateGoalPlan(g.plan,ctx);
  expect(g.plan.steps.map(s=>s.state)).toEqual(['verified','judged']);
  expect(ctx.world.inventory().size).toBe(0);
  expect(table.list).toHaveLength(2);
  run({done:1});
  expect(table.list).toEqual([second]);
});

it('binds evidence to the live goal revision, scope, connection and unchanged synchronized balance',()=>{
  const {g,ctx,send}=fixture();
  const id=idOf(send());
  for (const patch of [{realm:'other'},{dimension:'minecraft:overworld'},{connectionGeneration:6},
    {observedAt:149},{observedAt:900151},{inventoryReady:()=>false},{world:{inventory:()=>new Map([[item,1]])}}]) {
    expect(depositHint(g,{...ctx,...patch} as GoalProbeContext)).toBeUndefined();
  }
  expect(depositHint(structuredClone(g),ctx)).toBeUndefined();
  expect(depositHint(g,ctx)).toContain(id);
  g.revision=2;
  expect(depositHint(g,ctx)).toBeUndefined();
  g.revision=1;
  g.plan=structuredClone(g.plan);
  expect(depositHint(g,ctx)).toBeUndefined();
});

it('rejects mismatched items, short or unbalanced transfers and unrelated or held goals',()=>{
  const {g,ctx,table,send}=fixture();
  for (const [name,count,before,after] of [[item,31,31,0],[item,52,53,0],[item,52,84,32],['dirt',52,52,0]] as const) {
    expect(linkDeposit(table.list,ctx,cell,name,count,150,{before,after,openedAt:100})).toBeUndefined();
  }
  for (const fields of [{status:'paused'},{status:'blocked'},{resumedAt:120},{revisionStartedAt:110},
    {at:101},{target:'house'},{evidenceScope:{}},{projectId:'design'},{blueprint:'cabin'},{delivery:{}},
    {text:'留在背包，不要存'},{text:'上交圆石'},{materialHold:{}}]) {
    expect(linkDeposit([{...g,...fields} as typeof g],ctx,cell,item,52,150,{before:52,after:0,openedAt:100})).toBeUndefined();
  }
  for (const doText of ['把圆石交付给同伴','把圆石楼梯存进箱子','把深板岩圆石存进箱子','把圆石存进箱子 [8,65,1]','把104个圆石存进箱子']) {
    g.plan.steps[1]!.do=doText;
    expect(send()).toBeUndefined();
  }
  g.plan.steps[1]!.do='把圆石存进附近箱子';
  expect(send()).toContain('evidenceId');
});

it.each(['1.21.1','1.21.11'])('routes %s receipts through the live chest and board interfaces',version=>{
  const cfg={...structuredClone(MINECRAFT_CLIENT_DEFAULTS),username:'fixture'};
  const h=methodHarness(version,()=>new MinecraftWorld({cfg}));
  const detach=installWorldIdentity(h.bot as unknown as Bot);
  try {
    h.bot._client.emit('login',{worldState:{name:'test:alpha'}});
    const w=h.world as any;
    expect(w.setGoal({add:project()})).toContain('这次挂上');
    const t=Date.now();
    const book=w.chestBook();
    w.connectionGeneration++;
    expect(book.confirmedDeposit(cell,item,52,t,{before:52,after:0,openedAt:t})).toBeUndefined();
    const hint=w.chestBook().confirmedDeposit(cell,item,52,t,{before:52,after:0,openedAt:t});
    const evidenceId=idOf(hint);
    const rows=w.currentGoalMaterials(true);
    expect(rows[0]).toMatchObject({carried:0,required:32,missing:32,depositReview:expect.stringContaining(evidenceId)});
    expect(w.currentGoalMaterials(false)[0]).not.toHaveProperty('depositReview');
    expect(w.setGoal({})).toContain(evidenceId);
    expect(w.setGoal({milestone:{slot:1,step:2,judgment,evidenceId}})).toContain('这次登记');
    expect(w.goalTable().list[0].plan.steps.map((s:any)=>s.state)).toEqual(['verified','judged']);
    w.setGoal({done:1});
    expect(w.goalTable().list).toEqual([]);
  } finally { detach(); h.close(); }
});

it('permits the same wording when the scoped transfer is the independent evidence', () => {
  const { g, run, send } = fixture();
  const evidenceId = idOf(send());
  const milestone = { slot: 1, step: 2, judgment: g.plan.steps[1]!.judgment, evidenceId };
  expect(run({ milestone: { ...milestone, evidenceId: '0000000000000000' } })).not.toContain('这次登记');
  expect(run({ milestone })).toContain('这次登记');
  expect(g.plan.steps[1]!.evidence).toMatchObject({ note: milestone.judgment, depositId: evidenceId });
  expect(run({ milestone })).toContain('原步骤已登记');
});

// This is a manual judgment with no evidenceId. The same item may be
// deposited twice, and the destination may already have some in stock.
function multiDeposit() {
  const fx=fixture();
  const {table,ctx,run}=fx;
  const plan=[{do:'存进补给箱',judgment:'核对搬入数量'}];
  run({add:{text:'整理补给箱',plan}},65);
  const deliver=(item:string,n:number,opening:number,total:number,at:number,loc=cell)=>{
    const b={before:opening,after:opening-n,openedAt:at-1,chestAfter:total};
    linkDeposit(table.list,ctx,loc,item,n,at,b);
  };
  deliver(item,16,22,70,101);
  deliver('dirt',5,8,11,103);
  deliver(item,6,6,76,111);
  deliver('dirt',3,3,14,113);
  const judge=(judgment:string)=>run({milestone:{slot:2,step:1,judgment}});
  return {...fx,deliver,judge};
}
it('rejects copied cumulative stock, keeps the goal pending and lets an accurate delta close it',()=>{
  const {judge,table}=multiDeposit();
  const prior=structuredClone(table);
  const msg=judge('本人存了圆石76块、泥土14块到补给箱 (8,65,-3)，背包腾出了空位。');
  expect(msg).toContain('判断没登记');
  expect(msg).toContain('圆石×22');
  expect(msg).toContain('泥土×8');
  expect(table).toEqual(prior);
  expect(judge('本人存了圆石22块、泥土8块，箱内现有圆石76块、泥土14块。')).toContain('这次登记');
});
it.each(['本次存入76个圆石','存入了 cobblestone×76','本次存了泥土8块、圆石×76。','stowed 76 cobblestone'])('catches the explicit transfer %s',text=>{
  expect(multiDeposit().judge(text)).toContain('判断没登记');
});
it.each(['箱中现有圆石76块','箱子里现在存了圆石76块','上次存了圆石76块','准备存入76块圆石','此前多次累计存了圆石76块','往另一处存了圆石76块到(8,64,-3)','存了苔圆石76块','存入6个圆石，现有圆石76块','存了泥土8块，箱里存有圆石76块'])('does not reinterpret %s',text=>{
  expect(multiDeposit().judge(text)).toContain('这次登记');
});
it('never reuses a numerical coincidence across scope, plan, TTL or connection',()=>{
  for(const kind of ['realm','dimension','connection','plan','revision','time','future','other box']){
    const {ctx,table,judge,deliver}=multiDeposit();
    const goal=table.list[1]!;
    if(kind==='realm')ctx.realm='other';
    if(kind==='dimension')ctx.dimension='minecraft:overworld';
    if(kind==='connection')ctx.connectionGeneration++;
    if(kind==='plan')goal.plan=structuredClone(goal.plan);
    if(kind==='revision')goal.revision=9;
    if(kind==='time')ctx.observedAt+=240_000;
    if(kind==='future')ctx.observedAt=100;
    if(kind==='other box')deliver(item,5,5,76,122,{...cell,x:2});
    expect(judge('本次存了圆石76块'),kind).toContain('这次登记');
  }
});
it('keeps separate boxes separate and restores the guard for an unambiguous coordinate',()=>{
  const {judge,deliver}=multiDeposit();
  deliver(item,1,1,8,135,{...cell,x:2});
  expect(judge('本人存了圆石76块到(8,65,-3)')).toContain('圆石×22');
  expect(judge('本人存了圆石76块到(2,65,-3)')).toContain('这次登记');
});
it('drops an interrupted series, omits speculative quantities, and never substitutes them for a live probe',()=>{
  const {judge,deliver,ctx,table}=multiDeposit();
  deliver(item,7,9,88,136);
  expect(judge('存入圆石88块')).toContain('圆石×7');
  linkDeposit(table.list,ctx,cell,item,5,144,{before:7,after:2,openedAt:143});
  expect(judge('存入圆石88块')).toContain('这次登记');
});
it.each(['1.21.1','1.21.11'])('checks plain %s milestones against stock through the world port',version=>{
  const cfg={...structuredClone(MINECRAFT_CLIENT_DEFAULTS),username:'fixture'};
  const h=methodHarness(version,()=>new MinecraftWorld({cfg}));
  const detach=installWorldIdentity(h.bot as unknown as Bot);
  try{
    h.bot._client.emit('login',{worldState:{name:'test:alpha'}});
    const w=h.world as any;
    expect(w.setGoal({add:{text:'整理物资',plan:[{do:'存进补给箱',judgment:'核对搬入数量'}]}})).toContain('这次挂上');
    const t=Date.now();
    w.chestBook().confirmedDeposit(cell,item,14,t,{before:14,after:0,openedAt:t,chestAfter:79});
    const judge=(judgment:string)=>w.setGoal({milestone:{slot:1,step:1,judgment}});
    expect(judge('存入圆石79块')).toContain('判断没登记');
    expect(judge('存入圆石14块，原来有65块。')).toContain('这次登记');
  }finally{detach();h.close();}
});
