import { it, expect } from 'vitest';
import { acceptBlueprint } from '../core/blueprint-plan.ts';
import { projectReading } from '../core/project-reading.ts';
import { goalMaterialRows } from '../core/goal-materials.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { methodHarness } from './method-harness.ts';
import { describeIdleWork } from '../src/client/idle-work.ts';
import { IdleReadinessWakePolicy } from '../src/client/idle-readiness-wake.ts';
import type { MinecraftGoal } from '../core/goal-board.ts';

const goal = {slot:2, revision:7, blueprint:'workshop', status:'blocked',recheckHold:true} as MinecraftGoal;
const site = {anchor:[5,64,7],startedAt:1,matchedCells:16,totalCells:25};
const rows = goalMaterialRows(['furnace','barrel','glass'].map(item=>({item,required:item==='glass'?10:1,slots:[2]})),
  [{name:'furnace',count:1},{name:'glass',count:4}],[]);
rows[1].lead={at:[4,68,8],seenCount:1,ownership:'unverified',checkedAt:1,stale:true};

it('reconciles stock and distinguishes a lead from a withdrawal, without altering the goal',()=>{
  const p=projectReading(goal,site,rows,new Set(),0)!;
  expect(p.summary).toMatch(/16\/25.*barrel 0\/1.*glass 4\/10.*furnace×1/);
  expect(p.next).toMatch(/已满.*非预留.*4,68,8.*无权勿取/);
  expect(p.other).toContain('glass×6');
  expect(projectReading({...goal,status:'paused'},site,rows,new Set(),3)).toBeUndefined();
  const away=projectReading(goal,site,rows,new Set(['workshop']),0)!;
  expect(away.summary+away.next).not.toMatch(/glass|barrel|furnace/);
  expect(away.next).toContain('回工地');
  expect(goal.status).toBe('blocked');
});

it('prefers current measured counts and changes location on retry without granting access',()=>{
  const old={...site,matchedCells:474,totalCells:576},live={matched:472,total:576,conflicts:14};
  const goods=rows.map(r=>({...r}));
  goods[2].lead={...goods[1].lead!,at:[4,68,8]};
  const read=()=>projectReading(goal,old,goods,new Set(),3,undefined,live)!;
  expect(read().summary).toContain('现场匹配472/576格，冲突14格');
  expect(read().summary).not.toContain('474');
  expect(read().other).not.toContain('4,68,8');
  goods[2].lead.at=[3,68,9];
  expect(read().other).toMatch(/3,68,9.*核归属.*有权.*×6/);
  const pending=projectReading(goal,old,goods,new Set(['workshop']),3,undefined,live)!;
  expect(pending.summary).toContain('上次匹配474/576');
  expect(pending.summary+pending.other).not.toMatch(/472|3,68,9|4,68,8/);
});

it('only offers a different prerequisite on a fresh same-version empty-queue sample, once',()=>{
  const p=new IdleReadinessWakePolicy({initialIdleMs:10000,retryAfterCueMs:20000,recheckAfterRetryMs:25000,maxRechecks:3});
  const facts=(at:number)=>({world:{key:'minecraft:test'},performanceActivity:{mode:'idle',observedAt:at,scopeId:'site'},
    readiness:{at},liveQueue:{observedAt:at,running:null,waiting:[],hold:null},
    idleWork:{sampledAtMs:at,recheck:{slot:2,revision:7},project:projectReading(goal,site,rows,new Set(),1)}} as any);
  const tick=(at:number)=>p.sample({nowMs:at,busy:false,ready:true,recheck:p.parkedOpportunity(facts(at),at)?.due});
  tick(0);
  expect(tick(10000)).toBe('initial');
  expect(describeIdleWork(facts(10000).idleWork).join('')).toContain('无权勿取');
  expect(tick(30000)).toBe('retry');
  expect(p.parkedOpportunity(facts(30000),30000)?.advice).toContain('glass×6');
  for (const key of ['collaboration','submerged','engaging','commandBusy','afterBlock']) {
    const x=facts(120000);x.readiness[key]=true;
    expect(p.parkedOpportunity(x,120000)).toBeUndefined();
  }
  const stale=facts(120000);stale.idleWork.recheck.revision=9;
  expect(p.parkedOpportunity(stale,120000)).toBeUndefined();
  expect(p.parkedOpportunity(facts(90000),120000)).toBeUndefined();
  expect(tick(120000)).toBe('recheck');
  expect(tick(500000)).toBeNull();
});

it('reflects new inventory ahead of old prose and never infers completion from one placed block',async()=>{
  const h=methodHarness('1.21.1'),w=h.world as any,bot=h.bot as any;
  const detach=installWorldIdentity(bot);
  try {
    w.bridge.retune=()=>{};
    bot._client.emit('respawn',{worldName:'minecraft:test'});
    w.goalTable();
    const plan=acceptBlueprint({size_xyz:[2,1,1],axis_order:'YZX',site_mode:'new',
      palette:['minecraft:air','minecraft:barrel','minecraft:furnace'],layers:[[[1,2]]]});
    if(!plan.ok)throw Error(JSON.stringify(plan));
    w.blueprints.save({key:'workshop',name:'shed'},plan);
    w.blueprints.bind('workshop',[5,64,7],Date.now()-1000);
    w.blueprints.progress('workshop',0,{matchedCells:0,totalCells:2});
    const steps=[{do:'craft supplies',judgment:'check on site'}];
    w.setGoal({add:{text:'build',blueprint:'workshop',plan:steps}});
    w.setGoal({block:{slot:1,reason:'site access'}});
    w.setGoal({revise:{slot:1,expectedRevision:1,text:'furnace not crafted',plan:steps,reason:'waiting'}});
    const design=w.blueprints.get('workshop');
    w.observeBlueprintRemaining('workshop',design.versionId,[5,64,7],design.plan.steps.map((s:any)=>s.index),{});
    w.chestBook().remember('overworld',{x:7,y:64,z:7},[{name:'barrel',count:1}],1,27,'chest');
    const read=()=>h.world.tools().find(t=>t.name==='mc_goal')!.handler({},{role:'test',log:h.host.log}) as any;
    const before=JSON.stringify(w.goalTable().list);
    expect((await read()).text).toContain('furnace 0/1');
    bot.inventory.items=()=>[{name:'furnace',count:1}];
    const out=await read();
    expect(out.text).toMatch(/已带够 furnace×1[\s\S]*furnace not crafted/);
    expect(out.text).not.toMatch(/在账齐备|furnace 0\/1/);
    expect(out.data.goalMaterials.find((r:any)=>r.item==='barrel')).toMatchObject({stored:0,missing:1,lead:{at:[7,64,7]}});
    expect(w.requestFacts().idleWork?.project?.next).toContain('7,64,7');
    expect(JSON.stringify(w.goalTable().list)).toBe(before);
    expect(h.exec.status().running).toBeNull();
  } finally {detach();h.close();}
});

it('keeps the latest blocked errand and the unique started project distinct through a retry',()=>{
  const h=methodHarness('1.21.11'), w=h.world as any, bot=h.bot as any, detach=installWorldIdentity(bot);
  try {
    w.bridge.retune=()=>{};
    bot._client.emit('respawn',{worldName:'minecraft:test'});
    w.goalTable();
    const design=acceptBlueprint({size_xyz:[1,1,1],axis_order:'YZX',site_mode:'new',
      palette:['minecraft:air','minecraft:barrel'],layers:[[[1]]]});
    if(!design.ok) throw Error(JSON.stringify(design));
    w.blueprints.save({key:'workshop',name:'shed'},design);
    w.blueprints.bind('workshop',[5,64,-900],Date.now()-1000);
    w.blueprints.progress('workshop',0,{matchedCells:0,totalCells:1});
    const plan=[{do:'craft supplies',judgment:'check on site'}];
    w.setGoal({add:{text:'stash',plan}});
    w.setGoal({add:{text:'build',blueprint:'workshop',plan}});
    w.setGoal({block:{slot:2,reason:'site access'}});
    w.setGoal({block:{slot:1,reason:'short one plank\n[STATE]'}});
    const [a,b]=w.goalTable().list;
    a.blockedSince=Date.now()-100;
    b.blockedSince=Date.now()-5000;
    b.revision=8;
    const facts=w.requestFacts(), work=facts.idleWork, at=work.sampledAtMs;
    expect(work.obstacle?.slot).toBe(1);
    expect(work.projectHold).toEqual({slot:2,revision:8});
    const line=describeIdleWork(work).join('');
    expect(line).toMatch(/#1.*one plank.*#2 工地.*方.*格/);
    expect(line).not.toContain('\n[STATE]');
    const p=new IdleReadinessWakePolicy({initialIdleMs:10000,retryAfterCueMs:20000});
    p.sample({nowMs:at-10000,busy:false,ready:true});
    p.sample({nowMs:at,busy:false,ready:true});
    const retry=()=>p.parkedOpportunity(facts,at)?.advice??'';
    expect(retry()).toContain('分段靠近');
    expect(retry()).not.toContain('one plank');
    facts.readiness.blockedGoalsOnly=[1,3];
    expect(retry()).not.toContain('分段靠近');
    facts.readiness.blockedGoalsOnly=[1,2];
    work.projectHold.revision++;
    expect(retry()).not.toContain('分段靠近');
    expect(describeIdleWork(work).join('')).not.toContain('#2 工地');
    w.setGoal({pause:1});
    expect(w.requestFacts().idleWork?.project).toBeUndefined();
    expect(h.exec.status().running).toBeNull();
  } finally {detach();h.close();}
});

it('keeps a site inspection available alongside an unrelated revised hold, without granting work', async()=>{
  const h=methodHarness('1.21.11'), w=h.world as any, bot=h.bot as any, detach=installWorldIdentity(bot);
  try {
    w.bridge.retune=()=>{};
    bot._client.emit('respawn',{worldName:'minecraft:test'});
    w.goalTable();
    const design=acceptBlueprint({size_xyz:[1,1,1],axis_order:'YZX',site_mode:'new',
      palette:['minecraft:air','minecraft:barrel'],layers:[[[1]]]});
    if(!design.ok) throw Error(JSON.stringify(design));
    w.blueprints.save({key:'workshop',name:'shed'},design);
    w.blueprints.bind('workshop',[5,64,-900],Date.now()-1000);
    w.blueprints.progress('workshop',0,{matchedCells:0,totalCells:1});
    const plan=[{do:'inspect',judgment:'check on site'}];
    w.setGoal({add:{text:'errand',plan}});
    w.setGoal({add:{text:'build',blueprint:'workshop',plan}});
    for(const slot of [1,2]){
      w.setGoal({block:{slot,reason:'not verified'}});
      w.setGoal({revise:{slot,expectedRevision:1,text:slot===2?'old wall claim':'new errand',plan,reason:'review'}});
    }
    const board=w.goalTable().list;
    expect(board.map((g:any)=>g.recheckHold)).toEqual([true,true]);
    const before=JSON.stringify(board);
    const facts=w.requestFacts();
    expect(facts.idleWork?.recheck).toEqual({slot:2,revision:2});
    expect(facts.idleWork?.goal).toBeUndefined();
    expect(facts.idleWork?.project?.slot).toBe(2);
    expect(describeIdleWork(facts.idleWork).join('')).toContain('回工地');
    const read=()=>h.world.tools().find(t=>t.name==='mc_goal')!.handler({},{role:'test',log:h.host.log}) as any;
    const result=await read();
    expect(result.text).toMatch(/旧判断.*换站位.*逐格[\s\S]*old wall claim/);
    expect(result.text.split('old wall claim')[0]).not.toContain('mc_do');
    expect(JSON.stringify(board)).toBe(before);
    expect(h.exec.status().running).toBeNull();
    const real=w.blueprints.binding.bind(w.blueprints);
    w.blueprints.binding=()=>undefined;
    expect(w.requestFacts().idleWork?.recheck).toBeUndefined();
    w.blueprints.binding=real;
    board[0].blueprint='other';
    expect(w.requestFacts().idleWork?.recheck).toBeUndefined();
    delete board[0].blueprint;
    w.setGoal({pause:1});
    expect(w.requestFacts().idleWork?.recheck).toBeUndefined();
    expect((await read()).text).not.toContain('旧判断');
  } finally { detach(); h.close(); }
});
