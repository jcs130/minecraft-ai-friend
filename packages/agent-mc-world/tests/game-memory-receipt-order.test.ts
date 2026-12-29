import { afterEach, expect, it, vi } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GameMemoryBook, MemoryReceiptConflict, type GameMemoryContext } from '../core/game-memory.ts';
import { GameMemoryService } from '../core/game-memory-service.ts';
import { observedEffect } from '../core/observed-effect.ts';
import { rideSubject } from '../core/recovery-input.ts';
import type { TaskReport } from '../core/executor.ts';
import type { EffectSample } from '../src/contracts/observed-effect.ts';
import { MINECRAFT_DEFAULTS } from '../core/config.ts';
import { MinecraftWorld } from '../core/world.ts';
import { roadNoteConflict } from '../core/path-claims.ts';
import { methodHarness } from './method-harness.ts';

const root: string[]=[];
const now=Date.now()-1;
const at=(s:number)=>new Date(now+s*1000).toISOString();
type Step=NonNullable<TaskReport['steps']>[number];
function sample(second:number,patch:Partial<EffectSample>={}):EffectSample {
  return {at:at(second),target:null,position:[1,64,1],inventory:{},...patch};
}
function setup() {
  const dir=mkdtempSync(join(tmpdir(),'mc-ordered-evidence-'));
  root.push(dir);
  const reports=new Map<number,TaskReport>(), versions=new Map<number,number>();
  const ctx:GameMemoryContext={scope:{realm:'test',account:'test',agent:'test'},dimension:'overworld',
    taskReceipts:{epoch:'active',reports,versions}};
  const book=new GameMemoryBook(dir,()=>now);
  const report=(id:number,...steps:Step[])=>{
    reports.set(id,{taskId:id,text:'',kind:steps.some(s=>s.outcome==='fail')?'blocked':'done',steps});
    versions.set(id,versions.size+1);
  };
  const note={action:'remember',kind:'lesson',summary:'乘船 #2 受阻，附近无安全岸点可下船',
    content:'驾驶途中曾停住，已下船并回收船物品入包。',source:{kind:'agent_note'}};
  const write=(args:Record<string,unknown>={})=>book.execute({...note,...args},ctx);
  return {ctx,book,dir,reports,versions,report,note,write};
}
afterEach(()=>{for(const d of root.splice(0))rmSync(d,{force:true,recursive:true});});
const drive:Step={step:1,skill:'ride',outcome:'fail',why:'still short of destination',
  rideEvidence:rideSubject({skill:'ride',to:[33,64,1]},{id:77,name:'oak_boat'}),
  observedEffect:observedEffect('ride','overworld',null,sample(-17),sample(-15))};
const pickup:Step={step:2,skill:'ride',outcome:'ok',why:null,
  rideEvidence:{...rideSubject({skill:'ride',target:'boat',recover:true,entityId:77},null)!,dryAfter:true},
  observedEffect:observedEffect('ride','overworld',null,sample(-4),sample(-3,{inventory:{oak_boat:1}}))};

it('orders matched receipts by report version, not task number, and disallows a stale draft before any indexing',async()=>{
  const {dir,book,note,ctx,report}=setup();
  report(2,drive);
  report(1,{step:1,skill:'goto',outcome:'ok',why:null},pickup);
  const service=new GameMemoryService(book,dir);
  await expect(service.execute(note,ctx,{mode:'local-vector'})).rejects.toThrow(/#2.*#1.*干地.*入包.*未证明原目标/);
  expect(readdirSync(dir)).toEqual([]);
  const ok=await service.execute({...note,summary:'乘船 #2 受阻，随后已上岸并收回船，目的地未到'},ctx);
  expect(ok.saved).toBe(true);
});

it('separates the unmet destination from dismount, footing, and actual pickup',()=>{
  const {report,write}=setup();
  report(2,drive);
  report(7,{...pickup,rideEvidence:{entityId:77,operation:'dismount',dryAfter:true},
    observedEffect:observedEffect('ride','overworld',null,sample(-6),sample(-5))});
  expect(()=>write()).toThrow(MemoryReceiptConflict);
  expect(write({summary:'乘船 #2 受阻，离远处目的地还差 10 格'}).saved).toBe(true);
  expect(write({summary:'乘船 #2 失败，无法回收船'}).saved).toBe(true);
  report(8,pickup);
  expect(()=>write({summary:'乘船 #2 受阻，无法回收船'})).toThrow(/已入包/);
});

it('keeps unrelated, stale, unobserved, cross-map and cross-epoch evidence out of the decision',()=>{
  const {report,write,versions}=setup();
  report(2,drive);
  report(3,{...pickup,rideEvidence:{entityId:78,operation:'recover',dryAfter:true}});
  report(4,{...pickup,observedEffect:undefined});
  report(5,{...pickup,observedEffect:{...pickup.observedEffect!,dimension:'minecraft:second'}});
  report(6,{...pickup,observedEffect:observedEffect('ride','overworld',null,sample(-40),sample(-39))});
  report(7,{...pickup,observedEffect:observedEffect('ride','overworld',null,sample(-4),sample(-3,{position:[30,64,1]}))});
  expect(write().saved).toBe(true);
  report(8,pickup);
  expect(write({source:{kind:'agent_note',reference:'other:2'}}).saved).toBe(true);
  expect(write({dimension:'minecraft:island'}).saved).toBe(true);
  expect(write({source:{kind:'user_report',speaker:'someone',reference:'message:2'}}).saved).toBe(true);
  versions.clear();
  expect(write({content:'A different visit'}).saved).toBe(true);
});

it('requires target, skill and readback for a cell claim, and preserves a fresh subsequent failure',()=>{
  const {report,write}=setup();
  const target={name:'oak_planks',stateId:3};
  const step:Step={step:1,skill:'build',why:null,outcome:'fail',practiceInput:{item:'oak_planks'},
    observedEffect:observedEffect('build','overworld',[1,67,0],sample(-14),sample(-12))};
  const done:Step={...step,outcome:'ok',
    observedEffect:observedEffect('build','overworld',[1,67,0],sample(-8),sample(-6,{target}))};
  const claim={summary:'[1,67,0] 放置受阻，无法补格'};
  report(20,step);
  report(21,done);
  expect(write({...claim,content:'Target before was unknown'}).saved).toBe(true);
  report(22,{...done,observedEffect:observedEffect('build','overworld',[1,67,0],
    sample(-5,{target:{name:'air',stateId:0}}),sample(-4,{target}))});
  expect(()=>write(claim)).toThrow(/#20.*#22.*oak_planks/);
  expect(write({summary:'[1,67,0] 寻路受阻'}).saved).toBe(true);
  expect(write({summary:'[2,67,0] 放置受阻'}).saved).toBe(true);
  report(23,{...step,observedEffect:observedEffect('build','overworld',[1,67,0],sample(-3),sample(-2))});
  expect(write(claim).saved).toBe(true);
});

it('does not infer a craft recovery from other items, too small a gain or an unsuccessful task',()=>{
  const {report,write}=setup();
  const op=(n:number):Step=>({step:1,skill:'craft',why:null,outcome:'ok',practiceInput:{item:'torch',count:4},
    observedEffect:observedEffect('craft','overworld',null,sample(-8),sample(-7,{inventory:{torch:n,paper:8}}))});
  const args={summary:'无法完成火把合成',source:{kind:'agent_note',reference:'task:9'}};
  report(9,{...op(0),outcome:'fail',observedEffect:observedEffect('craft','overworld',null,sample(-11),sample(-10))});
  report(10,op(1));
  report(11,{...op(4),outcome:'partial'});
  expect(write({...args,content:'pending'}).saved).toBe(true);
  report(12,op(4));
  expect(()=>write(args)).toThrow(/#9.*#12.*torch/);
});

it('rejects earlier observations for a revision and same-claim replacement even after restart',()=>{
  const {ctx,write,dir}=setup();
  const base={claimKey:'site.entrance',dimension:'minecraft:overworld',summary:'door installed',
    source:{kind:'agent_note',observedAt:at(-5)}};
  const {id} = write(base).entry as {id:string};
  const book=new GameMemoryBook(dir,()=>now);
  const late={action:'remember',kind:'task',summary:'door missing',content:'not installed',
    claimKey:'SITE.Entrance',source:{kind:'agent_note',observedAt:at(-30)},dimension:'overworld'};
  expect(()=>book.execute(late,ctx)).toThrow(MemoryReceiptConflict);
  expect(()=>book.execute({...late,action:'revise',id,expectedRevision:1},ctx)).toThrow(MemoryReceiptConflict);
  expect(book.execute({...late,dimension:'minecraft:island'},ctx).saved).toBe(true);
  expect(book.execute({action:'get',id},ctx).entry).toMatchObject({revision:1,summary:'door installed'});
  expect(book.execute({...late,source:{kind:'agent_note',observedAt:at(-1)}},ctx).supersededIds).toEqual([id]);
});

it('adds a current correction to recent hot and cold reads without changing history or disk',()=>{
  const {report,write,dir,ctx,book}=setup();
  report(2,drive);
  const {id}=write().entry as {id:string};
  const path=join(dir,readdirSync(dir)[0]);
  const original=readFileSync(path,'utf8');
  report(8,pickup);
  expect(()=>write()).toThrow(MemoryReceiptConflict);
  expect(book.execute({action:'get',id},ctx).entry).toMatchObject({newerReceipt:expect.stringContaining('#8')});
  expect(book.execute({action:'get',id,revision:1},ctx).entry).not.toHaveProperty('newerReceipt');
  expect((book.execute({action:'search',query:'受阻',asOf:at(0)},ctx).entries as unknown[])[0]).not.toHaveProperty('newerReceipt');
  expect(readFileSync(path,'utf8')).toBe(original);
  const saved=JSON.parse(original);
  const coldPath=path.slice(0,-5)+'.archive.jsonl';
  const archive=JSON.stringify({rotatedAt:at(0),entry:saved.entries[0]})+'\n';
  writeFileSync(coldPath,archive);
  writeFileSync(path,JSON.stringify({...saved,entries:[]}));
  const query={action:'search',query:'受阻'};
  expect(book.execute(query,ctx).entries).toMatchObject([{newerReceipt:expect.stringContaining('#8'),coldArchived:true}]);
  expect(new GameMemoryBook(dir,()=>now+600_000).execute(query,ctx).entries).toMatchObject([{coldArchived:true}]);
  expect((new GameMemoryBook(dir,()=>now+600_000).execute(query,ctx).entries as unknown[])[0]).not.toHaveProperty('newerReceipt');
  expect(readFileSync(coldPath,'utf8')).toBe(archive);
});

it('wires native reports through mc_memory without charging a write or treating the original goal as done',async()=>{
  const {dir,note}=setup();
  const rig=methodHarness('1.21.1',()=>new MinecraftWorld({cfg:structuredClone(MINECRAFT_DEFAULTS),dataDir:dir}));
  try {
    const native=rig.world as unknown as {onTaskReport:(r:TaskReport)=>void};
    native.onTaskReport({taskId:2,text:'blocked',kind:'blocked',steps:[drive]});
    native.onTaskReport({taskId:8,text:'done',kind:'done',steps:[pickup]});
    native.onTaskReport({taskId:2,text:'delayed duplicate',kind:'blocked',steps:[drive]});
    expect(native.lastFinishedTask).toMatchObject({taskId:8,kind:'done'});
    expect(native.taskReadouts.get(2).text).not.toContain('delayed duplicate');
    const tool=rig.world.tools().find(t=>t.name==='mc_memory')!;
    const send=(summary:string)=>tool.handler({...note,summary},{role:'main',log:rig.host.log});
    for(let i=0;i<3;i++) expect(await send(note.summary)).toMatchObject({failed:true,
      feedback:{code:'stale_task_evidence',terminalNoRetry:true},text:expect.stringContaining('#8')});
    expect(await send('乘船 #2 受阻，后来已收回船，目的地未到')).toMatchObject({meta:{gameMemory:{saved:true,goalCompleted:false}}});
  } finally { rig.close(); }
});

it('captures a native recovery operand before the entity disappears, plus grounded and inventory readback',async()=>{
  const r=methodHarness('1.21.11');
  try {
    const hull={id:7,name:'spruce_boat',isValid:true,passengers:[],position:r.bot.entity.position.offset(1,0,0)};
    Object.assign(r.bot.world,{raycast:()=>null});
    Object.assign(r.bot.inventory,{emptySlotCount:()=>9});
    Object.assign(r.bot,{entities:{7:hull},lookAt:async()=>{},attack:()=>{
      hull.isValid=false;
      Object.assign(r.bot.inventory,{items:()=>[{name:'spruce_boat',count:1}]});
    }});
    const native=r.world as unknown as {onTaskReport:(r:TaskReport)=>void};
    const report=vi.spyOn(native,'onTaskReport');
    expect(r.exec.submitDetailed([{skill:'ride',target:'boat',recover:true,entityId:7}],'append').accepted).toBe(true);
    await vi.waitFor(()=>expect(report).toHaveBeenCalled(),{timeout:3500});
    expect(report.mock.calls[0][0]).toMatchObject({kind:'done',steps:[{
      rideEvidence:{entityId:7,operation:'recover',dryAfter:true},
      observedEffect:{after:{inventory:{spruce_boat:1}},changed:{inventory:true}}}]});
  } finally { r.close(); }
});

it('checks walking and connectivity separately even when the same path is referenced by two goals',()=>{
  const {ctx,book,write}=setup();
  const dim='minecraft:overworld', at=[1,60,3],to=[25,66,9];
  const goals=[true,false].map((walk,i)=>({slot:i+1,plan:{steps:[{verify:[{
    source:'path',at,to,dimension:dim,is:'stone',minCells:20,walk,
  }]}]}})) as any;
  const road={summary:'石路连通核验通过',content:'从 (1,60,3) 附近沿石路实走到 (25,66,9)，全程脚下石头'};
  const old:any=write(road);
  let walked=false, paved=true;
  ctx.roadNoteReview=(note,writing)=>roadNoteConflict(note,writing,goals,dim,
    p=>({verdict:(p.walk?walked:paved)?'ok':'unknown',text:'surface only'}));
  expect(()=>write(road)).toThrow(MemoryReceiptConflict);
  expect(()=>write({action:'revise',id:old.entry.id,expectedRevision:1,...road})).toThrow('follow_route');
  const read=()=>book.execute({action:'get',id:old.entry.id},ctx) as any;
  expect(read().entry.newerReceipt).toContain('连续实走');
  expect((book.execute({action:'get',id:old.entry.id,revision:1},ctx) as any).entry.newerReceipt).toBeUndefined();
  expect(read().entry.revision).toBe(1);
  expect(()=>write({...road,content:'石路 (1,60,3) 连通核验通过，但未走完全程'})).not.toThrow();
  expect(()=>write({summary:'现场更正',content:'误将走到附近写成“全程实走”，尚未实走到 (25,66,9)'})).not.toThrow();
  expect(()=>write({...road,content:'另一处 (4,55,20) 实走到 (18,60,15)'})).not.toThrow();
  expect(()=>write({...road,dimension:'the_nether'})).not.toThrow(MemoryReceiptConflict);
  expect(()=>write({summary:'Wheat harvested',content:'I walked the trail (1,60,3)'})).toThrow(MemoryReceiptConflict);
  walked=true;
  expect(()=>write({...road,content:road.content+'，有新回执'})).not.toThrow();
  paved=false;
  expect(()=>write({...road,content:'小径 (1,60,3) 已连通。'})).toThrow('逐格连通');
});
