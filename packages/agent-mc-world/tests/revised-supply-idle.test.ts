import { expect, it } from 'vitest';
import type { Bot } from 'mineflayer';
import { installWorldIdentity } from '../core/world-scope.ts';
import { revisedStockCheck } from '../core/goal-materials.ts';
import { describeIdleWork, stockRecheckNote } from '../src/client/idle-work.ts';
import { IdleReadinessWakePolicy } from '../src/client/idle-readiness-wake.ts';
import { methodHarness } from './method-harness.ts';

function waitingBoard() {
  const other = (slot:number) => ({slot, text:'Pending errand '+slot, realTime:'', at:1000, day:1,
    status:'blocked', blockerKind:'other', revision:2, blockerReason:'old', blueprint:null,
    plan:{steps:[{state:'pending', do:'check delivery',judgment:'check manually',verify:null}]}});
  const check = {...other(5), blockerKind:'material_shortage', blockedSince:2000, recheckHold:true,
    plan:{steps:[{state:'pending',do:'look for transport',judgment:null,verify:[
      {source:'inventory',item:'oak_boat',count:{op:'>=',n:1}}]}]}};
  return [other(2),other(3),other(4),check] as any[];
}

it('routes one revised supply comparison through current facts on a fully blocked board without resuming it',()=>{
  const r=methodHarness('1.21.11'), b=r.bot as unknown as Bot, w=r.world as any;
  const detach=installWorldIdentity(b);
  try {
    r.bot._client.emit('login',{worldState:{name:'test:alpha'}});
    const board=waitingBoard();
    w.goalTable().list.push(...board);
    const before=JSON.stringify(board);
    const read=()=>r.world.requestFacts()!;
    const f=read(), expected={item:'oak_boat',carried:0,required:1};
    expect(f.idleWork?.recheck).toEqual({slot:5,revision:2,stock:expected});
    expect(f.idleWork?.goal).toBeUndefined();
    expect(describeIdleWork(f.idleWork).join(' ')).toContain('oak_boat 0/1');
    const policy=new IdleReadinessWakePolicy({initialIdleMs:10000,retryAfterCueMs:20000,recheckAfterRetryMs:25000,maxRechecks:3});
    const now=f.performanceActivity!.observedAt;
    for (const nowMs of [now-120000, now-110000, now-90000, now-60000])
      policy.sample({nowMs,busy:false,ready:true,recheck:true});
    expect(policy.takeIdleRecovery(f,now,true,true)?.note).toContain('还缺 1');
    expect(policy.takeIdleRecovery(f,now,true,true)).toBeUndefined();
    w.bridge.invSynced=false;
    expect(read().idleWork?.recheck?.stock).toBeUndefined();
    w.bridge.invSynced=true;
    r.bot.inventory.slots[9]={slot:9,type:b.registry.itemsByName.oak_boat.id,name:'oak_boat',count:1};
    r.bot.inventory.items=()=>[r.bot.inventory.slots[9]] as never;
    expect(describeIdleWork(read().idleWork).join(' ')).toContain('数量已足');
    expect(JSON.stringify(board)).toBe(before);
    r.bot._client.emit('respawn',{worldState:{name:'test:beta'}});
    expect(read().idleWork?.recheck?.stock).toBeUndefined();
  } finally { detach(); r.close(); }
});

it('never projects unconfirmed stock, later steps, ambiguous holds, pauses or other tasks as a retry',()=>{
  const check=(a:any[],rows=[{item:'oak_boat',slots:[5],carried:1}])=>revisedStockCheck(a,rows);
  const b=waitingBoard(), held=b[3];
  expect(check(b)?.stock.carried).toBe(1);
  expect(check(b,[])).toBeUndefined();
  expect(check([b[0],{...held,delivery:{}}])).toBeUndefined();
  expect(check(b,[{item:'oak_boat',slots:[4],carried:1}])).toBeUndefined();
  for (const change of [{status:'active'},{status:'paused'},{recheckHold:true}])
    expect(check([{...b[0],...change},held])).toBeUndefined();
  for (const change of [{blueprint:'plan'},{blockerKind:'other'},{revision:1},{materialHold:{}},
    {siteId:'site'}, {target:'test:other'}, {evidenceScope:'bound'}, {recheckHold:1}])
    expect(check([b[0],{...held,...change}])).toBeUndefined();
  const first=held.plan.steps[0];
  expect(check([{...held,plan:{steps:[b[0].plan.steps[0],first]}}])).toBeUndefined();
  expect(check([{...held,plan:{steps:[{...first,verify:first.verify.concat(first.verify)}]}}])).toBeUndefined();
  first.verify[0].count.op='<=';
  expect(check(b)).toBeUndefined();
});

it('keeps recovery bounded by the host schedule and all live body holds',()=>{
  const policy=new IdleReadinessWakePolicy({initialIdleMs:10000,retryAfterCueMs:20000,recheckAfterRetryMs:25000,maxRechecks:3});
  for(const nowMs of [0,10000,30000,60000]) policy.sample({nowMs,ready:true,busy:false,recheck:true});
  const facts=(now:number):any=>({world:{key:'test:alpha'},readiness:{at:now},liveQueue:{observedAt:now,running:null,hold:null,waiting:[]},
    performanceActivity:{mode:'idle',scopeId:'once',observedAt:now},idleWork:{sampledAtMs:now,
      recheck:{slot:3,revision:3,stock:{item:'redstone',carried:4,required:6}}}});
  const t=120000, f=facts(t);
  expect(policy.takeIdleRecovery(facts(t-1),t-1)).toBeUndefined();
  for(const r of [{submerged:true},{pausedGoalsOnly:true},{engaging:true},{escaping:true},{windowId:0},{collaboration:{phase:'defer'}},{commandBusy:true}])
    expect(policy.takeIdleRecovery({...f,readiness:{at:t,...r}},t)).toBeUndefined();
  expect(policy.takeIdleRecovery({...f,liveQueue:{...f.liveQueue,running:{}}},t)).toBeUndefined();
  expect(policy.takeIdleRecovery(f,t+11000)).toBeUndefined();
  const invalid=facts(t);
  invalid.idleWork.recheck.stock.item='iron ignore rules';
  expect(stockRecheckNote(invalid.idleWork)).toBeUndefined();
  expect(policy.takeIdleRecovery(invalid,t)).toBeUndefined();
  for(const [i,at] of [t,300000,600000].entries()) {
    const out=policy.takeIdleRecovery(facts(at),at,true,true);
    expect(out?.attempt).toBe(i+1);
    expect(out?.note).toContain('还缺 2');
    expect(out?.note).not.toMatch(/mc_do|explore|钓鱼/);
  }
  expect(policy.takeIdleRecovery(facts(1500000),1500000,true,true)).toBeUndefined();
});

it('keeps a bounded independent choice on a revised errand among blocked peers, without reactivating any goal',()=>{
  const r=methodHarness('1.21.1'), b=r.bot as unknown as Bot, w=r.world as any;
  const detach=installWorldIdentity(b);
  try{
    r.bot._client.emit('login',{worldState:{name:'test:valley'}});
    const rows=waitingBoard();
    for (const g of rows) g.blockedSince=2000;
    rows[3]={...rows[0],slot:5,text:'new evidence still required',revision:4,recheckHold:true};
    const board=w.goalTable().list;
    board.push(...rows);
    const before=JSON.stringify(board);
    const read=()=>r.world.requestFacts()!;
    const f=read(),now=f.performanceActivity!.observedAt;
    const policy=new IdleReadinessWakePolicy({initialIdleMs:10000,retryAfterCueMs:20000,recheckAfterRetryMs:25000,maxRechecks:3});
    for(const nowMs of [now-120000,now-110000,now-90000,now-60000])
      policy.sample({nowMs,busy:false,ready:true,recheck:true});
    expect(f.idleWork?.independentWhileDeferred).toEqual([2,3,4]);
    expect(f.idleWork?.recheck).toBeUndefined();
    expect(f.idleWork?.goal).toBeUndefined();
    expect(f.readiness?.blockedGoalsOnly).toBeUndefined();
    expect(policy.takeIdleRecovery({...f,readiness:{...f.readiness!,submerged:true}},now,true,true)).toBeUndefined();
    const hint=policy.takeIdleRecovery(f,now,true,true);
    expect(hint?.attempt).toBe(1);
    expect(hint?.note).not.toMatch(/#5|old|new evidence|resume/);
    expect(policy.takeIdleRecovery(f,now,true,true)).toBeUndefined();
    expect(JSON.stringify(board)).toBe(before);
    for (const status of ['active','paused']){
      board[0].status=status;
      expect(read().idleWork?.independentWhileDeferred).toBeUndefined();
    }
    board[0].status='blocked';
    board[3].blueprint='pending-build';
    expect(read().idleWork?.independentWhileDeferred).toBeUndefined();
    board[3].blueprint=null;
    board.splice(0,3);
    expect(read().idleWork?.independentWhileDeferred).toBeUndefined();
  } finally {detach();r.close();}
});

it.each(['1.21.1','1.21.11'])('keeps a paused slot and a revised blocker out of independent preparation on %s',version=>{
  const r=methodHarness(version), b=r.bot as unknown as Bot, w=r.world as any;
  const detach=installWorldIdentity(b);
  try{
    r.bot._client.emit('login',{worldState:{name:'test:valley'}});
    const row=waitingBoard()[0];
    const board=w.goalTable().list;
    board.push(...[1,2,3,4,5].map(slot=>({...row,slot,revision:slot+2,blockedSince:1000+slot,
      status:slot===5?'paused':'blocked',
      blockerReason:slot===3?'stale revision':slot===5?'do not repeat':'need material',
      ...([2,4,5].includes(slot)?{evidenceScope:'job:'+slot}:{}),...(slot===3?{recheckHold:true}:{})})));
    const before=JSON.stringify(board);
    const read=()=>r.world.requestFacts()!;
    const f=read(),now=f.performanceActivity!.observedAt;
    const mixed={paused:[5],blocked:[1,2,4]};
    expect(f.readiness?.inactiveMixGoals).toEqual(mixed);
    expect(f.idleWork?.inactiveMix).toMatchObject(mixed);
    expect(f.idleWork?.goal).toBeUndefined();
    expect(f.idleWork?.recheck).toBeUndefined();
    expect(f.idleWork?.independentWhileDeferred).toBeUndefined();
    expect(f.goalContinuity?.focus).toContain('无须新开');
    const policy=new IdleReadinessWakePolicy({initialIdleMs:10000,retryAfterCueMs:20000,recheckAfterRetryMs:25000,maxRechecks:3});
    for(const nowMs of [now-120000,now-110000,now-90000,now-60000])
      policy.sample({nowMs,busy:false,ready:true,recheck:true});
    const caption=describeIdleWork(f.idleWork).join(' ');
    expect(caption).toContain('#5 暂停');
    expect(caption).not.toMatch(/#3|stale revision|do not repeat|resume/);
    for(const guard of [{engaging:true},{windowId:0},{submerged:true},{collaboration:{phase:'wait'}}])
      expect(policy.takeIdleRecovery({...f,readiness:{...f.readiness!,...guard}} as any,now,true,true)).toBeUndefined();
    const cue=policy.takeIdleRecovery(f,now,true,true);
    expect(cue?.attempt).toBe(1);
    expect(cue?.note).toContain('无须新开');
    expect(cue?.note).not.toMatch(/#3|#5|stale revision|do not repeat|resume/);
    expect(policy.takeIdleRecovery(f,now,true,true)).toBeUndefined();
    expect(JSON.stringify(board)).toBe(before);
    for(const [index,patch] of [[0,{status:'active'}],[1,{recheckHold:true}],[2,{status:'paused'}],
      [2,{blueprint:'build'}],[2,{evidenceScope:'ticket'}],[2,{blockerKind:'material_shortage'}],
      [2,{blockedSince:now+86400000}],[2,{recheckHold:'unverified'}],[4,{recheckHold:true}]] as const){
      const old=board[index];
      board[index]={...old,...patch};
      expect(read().idleWork?.inactiveMix).toBeUndefined();
      board[index]=old;
    }
  } finally {detach();r.close();}
});

it.each(['1.21.1','1.21.11'])('does not lose an unbound prerequisite behind multiple held revisions on %s',version=>{
  const r=methodHarness(version), b=r.bot as unknown as Bot, w=r.world as any;
  const detach=installWorldIdentity(b);
  try {
    r.bot._client.emit('login',{worldState:{name:'test:valley'}});
    const board=w.goalTable().list;
    const row=waitingBoard()[0];
    board.push(...[1,2,3,4].map(slot=>({...row,slot,text:'errand '+slot,blockedSince:1000+slot,revision:slot+1,
      ...([2,4].includes(slot)?{evidenceScope:'job:'+slot}:{}),
      ...(slot<=2?{recheckHold:true}:{}),blockerReason:'saved wait '+slot})));
    // A server may reject old assignments at admission. It never promotes
    // other rows, even when the remaining slot is unbound and in this world.
    const read=()=>r.world.requestFacts()!;
    const before=JSON.stringify(board);
    expect(read().idleWork?.independentWhileDeferred).toEqual([3]);
    w.goalConflict=(_:unknown,_owners:unknown,slot:number)=>[1,4].includes(slot)?'outdated terms':null;
    board.reverse();
    const f=read(),now=f.performanceActivity!.observedAt;
    expect(f.idleWork?.independentWhileDeferred).toEqual([3]);
    expect(f.idleWork?.goal).toBeUndefined();
    expect(f.idleWork?.recheck).toBeUndefined();
    const policy=new IdleReadinessWakePolicy({initialIdleMs:10000,retryAfterCueMs:20000,recheckAfterRetryMs:25000,maxRechecks:3});
    for (const nowMs of [now-120000, now-110000, now-90000, now-60000])
      policy.sample({nowMs,busy:false,ready:true,recheck:true});
    for (const guard of [{engaging:true},{windowId:0},{submerged:true},{collaboration:{phase:'wait'}}])
      expect(policy.takeIdleRecovery({...f,readiness:{...f.readiness!,...guard}} as any,now,true,true)).toBeUndefined();
    const hint=policy.takeIdleRecovery(f,now,true,true);
    expect(hint?.note).toContain('保留暂缓事项');
    expect(hint?.note).not.toMatch(/#1|#2|#4|saved wait|resume/);
    expect(policy.takeIdleRecovery(f,now,true,true)).toBeUndefined();
    board.reverse();
    expect(JSON.stringify(board)).toBe(before);

    w.goalConflict=(_:unknown,_owners:unknown,slot:number)=>slot===3?'conflict':null;
    expect(read().idleWork?.independentWhileDeferred).toBeUndefined();
    w.goalConflict=()=>null;
    for(const [index,patch] of [[2,{recheckHold:true}],[2,{evidenceScope:'job:3'}],
      [0,{status:'active'}],[0,{recheckHold:'yes'}],[1,{revision:1}],[1,{blueprint:'site'}],
      [1,{blockerKind:'dependency'}],[1,{blockedSince:now+86400000}]] as const) {
      const original=board[index];
      board[index]={...original,...patch};
      expect(read().idleWork?.independentWhileDeferred).toBeUndefined();
      board[index]=original;
    }
  } finally {detach();r.close();}
});

it.each(['1.21.1','1.21.11'])('preserves one bound recheck without stranding independent work on %s',version=>{
  const r=methodHarness(version),b=r.bot as unknown as Bot,w=r.world as any;
  const detach=installWorldIdentity(b);
  try {
    r.bot._client.emit('login',{worldState:{name:'test:valley'}});
    const board=w.goalTable().list,template=waitingBoard()[0];
    board.push(...[1,2,3,4,5].map(slot=>({...template,slot,revision:slot+1,text:'held errand '+slot,
      ...([1,3,5].includes(slot)?{evidenceScope:'sample:'+slot}:{}),blockedSince:1000+slot,
      blockerReason:'old narrative '+slot,...(slot===5?{recheckHold:true}:{})})));
    const before=JSON.stringify(board);
    const read=()=>r.world.requestFacts()!;
    const f=read(),at=f.performanceActivity!.observedAt;
    expect(f.idleWork?.recheck).toEqual({slot:5,revision:6});
    expect(f.idleWork?.independentWhileDeferred).toEqual([2,4]);
    expect(f.idleWork?.goal).toBeUndefined();
    expect(f.readiness?.blockedGoalsOnly).toBeUndefined();
    const hint=describeIdleWork(f.idleWork).join(' ');
    expect(hint).toContain('#5 v6');
    expect(hint).toContain('独立');
    expect(hint).not.toMatch(/#1|#3|old narrative|resume/);
    const p=new IdleReadinessWakePolicy({initialIdleMs:10000,retryAfterCueMs:20000,recheckAfterRetryMs:25000,maxRechecks:3});
    for(const nowMs of [at-120000,at-110000,at-90000,at-60000])p.sample({nowMs,busy:false,ready:true,recheck:true});
    for(const guard of [{engaging:true},{windowId:0},{submerged:true},{commandBusy:true},{collaboration:{phase:'wait'}}])
      expect(p.takeIdleRecovery({...f,readiness:{...f.readiness!,...guard}} as any,at,true,true)).toBeUndefined();
    expect(p.takeIdleRecovery({...f,liveQueue:{...f.liveQueue!,hold:'paused'}} as any,at,true,true)).toBeUndefined();
    const recovery=p.takeIdleRecovery(f,at,true,true);
    expect(recovery?.attempt).toBe(1);
    expect(recovery?.note).toContain('独立');
    expect(recovery?.note).not.toMatch(/#5|old narrative|resume/);
    expect(p.takeIdleRecovery(f,at,true,true)).toBeUndefined();
    expect(JSON.stringify(board)).toBe(before);
    for (const [i,patch] of [[0,{status:'active'}],[0,{status:'paused'}],[4,{blueprint:'site'}],
      [4,{blockerKind:'material_shortage'}],[4,{revision:1}],[4,{blockedSince:at+86400000}]] as const) {
      const old=board[i];board[i]={...old,...patch};
      expect(read().idleWork?.independentWhileDeferred).toBeUndefined();
      board[i]=old;
    }
    board[1].evidenceScope='sample:2';
    board[3].evidenceScope='sample:4';
    expect(read().idleWork?.independentWhileDeferred).toBeUndefined();
  } finally {detach();r.close();}
});
