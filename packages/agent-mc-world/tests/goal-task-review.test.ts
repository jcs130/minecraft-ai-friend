import {expect, it, vi} from 'vitest';
import {methodHarness} from './method-harness.ts';
import {installWorldIdentity} from '../core/world-scope.ts';
import {observedEffect} from '../core/observed-effect.ts';
import type {EffectSample} from '../src/contracts/observed-effect.ts';
import {stepDecision} from '../core/step-decision.ts';

const map = 'minecraft:second_map';
const goal = {add:{text:'补木料再制工具',plan:[
  {do:'只采天然原木',judgment:'核实实际采集结果'},
  {do:'用原木制作工作台和石镐',judgment:'有实际产物'},
]}};
const request = {milestone:{slot:1,step:1,judgment:'已采集并实际收到四根原木'}};
function row(id:number, item:string, qty:number, skill='collect', dimension=map) {
  const sample=(after:boolean): EffectSample => ({
    at:new Date().toISOString(), target:null,position:null,window:null,inventory:{[item]:after?qty:0},
  });
  const effect=observedEffect(skill,dimension,null,sample(false),sample(true));
  return {kind:'done',taskId:id,at:Date.now(),steps:[{skill, outcome:'ok',observedEffect:effect,
    decision:stepDecision('ok',undefined,undefined,{unit:'items',completed:qty,producedItem:item})}]};
}
function fixture(version='1.21.1'){
  const r=methodHarness(version),w=r.world as any;
  const detach=installWorldIdentity(r.bot as never);
  r.bot._client.emit('login',{worldName:map});
  const get=(args:object)=>w.setGoal(args) as string;
  expect(get(goal)).toContain('0/2');
  const table=w.goalTable(), original=table.list[0];
  const stock=[{name:'jungle_log',count:3},{name:'stone_pickaxe',count:1}];
  r.bot.inventory.items=()=>stock as never;
  let active:number|null=24;
  const status=r.exec.status();
  vi.spyOn(r.exec,'status').mockImplementation(()=>({...status,running:active===null?null:{id:active,label:'合成',skill:'craft'}}) as never);
  const put=(receipt:ReturnType<typeof row>)=>w.taskReadouts.set(receipt.taskId,receipt);
  const logs=row(22,'jungle_log',4);
  // Bones collected during the same action are only a correlated change.
  logs.steps[0]!.observedEffect.before.inventory!.bone=6;
  logs.steps[0]!.observedEffect.after.inventory!.bone=10;
  put(logs);
  const output:string[]=[];
  vi.spyOn(w,'emit').mockImplementation(((type:string,text:string)=>{
    if(type==='minecraft.event'&&text.includes('登记曾等'))output.push(text);
  }) as never);
  const tick=()=>w.publishGoalPlanEdges('piggyback');
  const busy=(id:number|null)=>active=id;
  return {get,original,put,busy,tick,w,output,close(){detach();r.close();}};
}

it.each(['1.21.1','1.21.11'])('rechecks the exact pending step after crafting consumes part of a real gain (%s)',version=>{
  const f=fixture(version);
  try{
    expect(f.get(request)).toContain('暂不能登记');
    const boards=f.w.goalTable();
    const saved=JSON.stringify(boards.list);
    f.put(row(24,'jungle_planks',4,'craft'));
    f.busy(25);
    f.tick();
    expect(f.output).toEqual([]);
    expect(f.get(request)).toContain('任务#25');
    // The terminal is recorded after both effects. A timestamp from the
    // first recipe could make the second one look like a future event.
    const table=row(25,'crafting_table',1,'craft');
    const pick=row(25,'stone_pickaxe',1,'craft');
    f.put({...pick,steps:[...table.steps,...pick.steps]});
    f.busy(null);
    const check=f.get({});
    expect(check).toContain('0/2');
    expect(check).toContain('#22 collect jungle_log+4(现3)');
    expect(check).toContain('#24 craft jungle_planks+4(现0)');
    expect(check).toContain('#25 craft crafting_table+1(现0)');
    expect(check).toContain('#25 craft stone_pickaxe+1(现1)');
    expect(check).not.toContain('oak_log');
    expect(f.get({done:1})).toContain('仍未登记');
    expect(f.output).toEqual([]);
    f.tick();f.tick();
    expect(f.output).toHaveLength(1);
    expect(f.output[0]).toContain('登记曾等任务#25');
    expect(f.output[0]).not.toContain(request.milestone.judgment);
    expect(JSON.stringify(boards.list)).toBe(saved);
    expect(f.get(request)).toContain('这次登记');
    expect(f.get({})).not.toContain('登记曾等');
    expect(f.get({})).toContain('1/2');
    f.tick();
    expect(f.output).toHaveLength(1);
  }finally{f.close();}
});

it('ignores effects measured after the terminal without dropping earlier steps',()=>{
  const f=fixture();
  try {
    f.get(request);
    const table=row(24,'crafting_table',1,'craft');
    const future=row(24,'stone_pickaxe',1,'craft');
    future.steps[0]!.observedEffect.after.at=new Date(table.at+1).toISOString();
    f.put({...table,steps:[...table.steps,...future.steps]});
    f.busy(null);
    const review=f.get({});
    expect(review).toContain('#24 craft crafting_table+1(现0)');
    expect(review).not.toContain('stone_pickaxe+1');
  } finally { f.close(); }
});

it.each(['revision','connection','realm','task','world','pause','drop','attempt','age','other step','suspension'] as const)
('does not transfer rejected judgments across %s boundaries',kind=>{
  const f=fixture();
  try{
    f.get(request);
    expect(f.w.goalReviews.has(f.original)).toBe(true);
    const terminal=row(24,'jungle_planks',4,'craft');
    if(kind==='revision')f.original.revision=2;
    if(kind==='connection')f.w.connectionGeneration++;
    if(kind==='realm')f.w.clearTaskProjection();
    if(kind==='world')vi.spyOn(f.w,'goalProbeContext').mockReturnValue({...f.w.goalProbeContext(f.w.bridge.bot),dimension:'minecraft:overworld'});
    if(kind==='task')terminal.taskId++;
    if(kind==='pause')f.original.status='paused';
    if(kind==='drop')f.w.goalTable().list=[structuredClone(f.original)];
    if(kind==='attempt')f.original.evidenceScope='different';
    if(kind==='other step')f.original.plan.steps[0].state='judged';
    if(kind==='age')vi.spyOn(f.w,'goalProbeContext').mockReturnValue({...f.w.goalProbeContext(f.w.bridge.bot),observedAt:Date.now()+601_000});
    if(kind==='suspension')terminal.kind='suspended';
    f.put(terminal);
    f.busy(null);
    f.tick();
    expect(f.output).toEqual([]);
    expect(f.get({})).not.toContain('登记曾等');
  }finally{f.close();}
});

it('keeps a cancelled task unverified and ignores foreign, unmatched and missing observations',()=>{
  const f=fixture();
  try{
    f.get(request);
    const wrong=row(23,'diamond',1,'craft');
    wrong.steps[0]!.decision.producedItem='stick';
    f.put(wrong);
    f.put(row(21,'gold_ingot',1,'collect','minecraft:overworld'));
    f.put({...row(24,'oak_log',16),kind:'cancelled'});
    f.w.bridge.invSynced=false;
    f.busy(null);
    f.tick();
    expect(f.output[0]).toContain('任务#24（cancelled）');
    expect(f.output[0]).toContain('jungle_log+4(现待核)');
    expect(f.output[0]).not.toMatch(/diamond|gold_ingot|oak_log/);
    expect(f.original.plan.steps[0].state).toBe('pending');
  }finally{f.close();}
});

it('keeps independent objectives distinct while surfacing the earlier pending check on a new proposal',()=>{
  const f=fixture();
  try {
    f.get(request);
    f.put(row(24,'jungle_planks',4,'craft'));
    f.busy(null);
    const next=f.get({add:{text:'新的林场采集',plan:[{do:'采橡木',verify:{source:'inventory',item:'oak_log',count:'>=1'}}]}});
    expect(next).toContain('挂上 #2');
    expect(next).toContain('#1 v1 第1步登记曾等任务#24');
    expect(next).toContain('jungle_log+4(现3)');
    f.tick();
    expect(f.w.goalTable().list.map((g: any)=>g.plan.steps[0].state)).toEqual(['pending','pending']);
    expect(f.output).toHaveLength(1);
  } finally { f.close(); }
});
