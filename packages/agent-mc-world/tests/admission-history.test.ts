import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { Vec3 } from 'vec3';
import { expect, it, vi } from 'vitest';
import { Executor } from '../core/executor.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { ServerActionWait } from '../core/server-action-wait.ts';
import { orderForStow, orderForTake, rememberStorageAccessFailure, rememberStorageWriteFailure } from '../core/containers.ts';
import { ChestBook } from '../core/chests.ts';
import { rememberTakeMiss, takeMissRemaining } from '../core/containers.ts';
import { parseSteps, type SkillCall } from '../core/skills.ts';
import { methodHarness } from './method-harness.ts';

const require = createRequire(createRequire(import.meta.url).resolve('mineflayer'));
const registry = require('minecraft-data')('1.21.1');
function rig() {
  const bot = Object.assign(new EventEmitter(), {
    registry, entity: { id: 1, position: new Vec3(.5,64,.5), yaw: 0, pitch: 0 },
    game: { dimension: 'overworld' }, inventory: { items: () => [], slots: Array(46).fill(null) },
    blockAt: (position: Vec3) => ({ name: 'chest', stateId: registry.blocksByName.chest.defaultState, position, boundingBox: 'block' }),
    entities: {}, players: {}, findBlocks: () => [], setControlState() {},
  });
  let id = 0;
  const exec = new Executor({ getBot: () => bot as never, nextId: () => ++id, report() {},
    busyWith: () => 'existing body owner',
    log: { child() { return this; }, info() {}, warn() {}, error() {}, debug() {}, trace() {}, emit() {} } as never });
  return { exec, bot };
}

function parsed(raw:unknown) {
  const result=parseSteps([raw]);
  if ('error' in result) throw Error(result.error);
  return result.steps;
}

function finishPoint(r:ReturnType<typeof rig>, raw:unknown, failed=true) {
  const e=r.exec as any, flag={epoch:e.executionEpoch,aborted:false};
  e.task={id:19,flag,steps:parsed(raw),stepLog:[{step:1,outcome:failed?'fail':'ok',why:null}]};
  e.finish(flag,{taskId:19,kind:failed?'blocked':'done',text:'opaque'});
}

it.each(['excavate','goto'])('keeps the queue when a blocked %s is projected onto XY instead of XZ',skill=>{
  const r=rig(), before=vi.fn();
  try {
    finishPoint(r,{skill,at:[3,73,-2]});
    const pending=r.exec.submitDetailed(parsed({skill:'goto',at:[18,5]}),'append');
    const outcome=r.exec.submitDetailed(parsed({skill:'goto',at:[3,73]}),'now',undefined,before);
    expect(outcome).toMatchObject({accepted:false,rejection:{kind:'correction',rule:'navigation.height-as-z'}});
    expect(outcome.receipt).toContain('[3,-2]');
    expect(before).not.toHaveBeenCalled();
    expect(r.exec.status().waiting.map(t=>t.id)).toEqual([pending.taskId]);
    expect(r.exec.submitDetailed(parsed({skill:'goto',at:[3,-2]}),'append').accepted).toBe(true);
  } finally {r.exec.shutdown();}
});

it.each(['explicit','relative','near','farOrigin','expired','world','succeeded','box','dryRun','newBot','differentX','differentZ'])
('respects legitimate destinations and stale evidence (%s)',variant=>{
  const r=rig();
  try {
    const y=variant==='near'?40:73;
    finishPoint(r,variant==='box'?{skill:'excavate',shape:'box',anchors:[[3,y,-2],[4,y,-2]]}:
      {skill:'excavate',at:[3,y,-2]},variant!=='succeeded');
    if (variant==='farOrigin') r.bot.entity.position=new Vec3(50,65,0);
    if (variant==='world') r.bot.game.dimension='the_nether';
    if (variant==='expired') vi.spyOn(Date,'now').mockReturnValue(Date.now()+31_000);
    if (variant==='newBot') (r.exec as any).opts.getBot=()=>({...r.bot});
    const at=variant==='explicit'?[3,64,y]:variant==='relative'?['~3','~73']:
      variant==='differentX'?[4,y]:variant==='differentZ'?[3,y+1]:[3,y];
    const out=r.exec.submitDetailed(parsed({skill:'goto',at,...(variant==='dryRun'?{dryRun:true}:{})}),'append');
    expect(out.rejection?.rule).not.toBe('navigation.height-as-z');
  } finally {if (variant==='expired') vi.restoreAllMocks(); r.exec.shutdown();}
});

it('keeps the original route when an append repeats it, allows a new tail and a revised queued plan', () => {
  const {exec}=rig();
  const original:SkillCall[]=[{skill:'goto',at:[10,64,10]},{skill:'goto',at:[12,64,10]}];
  const tail:SkillCall={skill:'goto',at:[15,64,10]};
  try {
    expect(exec.submitDetailed(original,'append').accepted).toBe(true);
    const repeated=exec.submitDetailed([...original,tail],'append');
    expect(repeated.accepted).toBe(false);
    expect(repeated.receipt).toContain('第 3 步');
    expect(exec.status().waiting).toHaveLength(1);
    expect(exec.submitDetailed([...original,tail],'replace').accepted).toBe(true);
    expect(exec.submitDetailed([{skill:'goto',at:[16,64,10]}],'append').accepted).toBe(true);
  } finally { exec.shutdown(); }
});

it('admits same-container take/stow and its following retry with a history note', () => {
  const r = rig();
  const steps: SkillCall[] = [{ skill: 'use', at: [1,64,0] },
    { skill: 'take', item: 'dirt', count: 8, from: 'open' }, { skill: 'stow', item: 'dirt', count: 8, into: 'open' }];
  try {
    const first = r.exec.submitDetailed(steps, 'append');
    expect(first.accepted).toBe(true);
    expect(first.receipt).toContain('复核提示');
    const next = r.exec.submitDetailed([{ skill: 'use', at: [1,64,0] },
      { skill: 'stow', item: 'dirt', count: 4, into: 'open' }], 'append');
    expect(next.accepted).toBe(true);
    expect(r.exec.status().waiting).toHaveLength(2);
  } finally { r.exec.shutdown(); }
});

it('allows a fresh inspection immediately after a successful earlier peek', () => {
  const r = rig();const steps: SkillCall[] = [{ skill: 'use', at: [1,64,0] }];
  try {
    (r.exec as any).inspections.record(steps, 'minecraft:overworld', [{ step: 1, outcome: 'ok', line: '箱里: dirt' }], Date.now());
    const result = r.exec.submitDetailed(steps, 'append');
    expect(result.accepted).toBe(true);
    expect(result.receipt).toContain('箱内物品');
  } finally { r.exec.shutdown(); }
});

it('does not turn an old pinned route into a ban on a new request', () => {
  const r = rig();
  try {
    Object.assign(r.exec, { spatialFailures: [{ at: Date.now(), count: 3, dimension: 'overworld',
      from: { x:.5,y:64,z:.5 }, target: { x:8,y:64,z:0 }, why: '钉在原地' }] });
    const result = r.exec.submitDetailed([{ skill: 'goto', at: [8,64,0] }], 'append');
    expect(result.accepted).toBe(true);
    expect(result.receipt).toContain('上次卡在');
  } finally { r.exec.shutdown(); }
});

it('does not carry legacy terrain hints into a different actual world with the same dimension type', () => {
  const r = rig();
  const bot = Object.assign(r.bot, { _client: new EventEmitter() });
  const dispose = installWorldIdentity(bot as never);
  try {
    bot._client.emit('login', { worldState: { name: 'custom:surface', dimension: 0, gamemode: 0 } });
    Object.assign(r.exec, { spatialFailures: [{ at: Date.now(), count: 3, dimension: 'overworld',
      from: { x:.5,y:64,z:.5 }, target: { x:8,y:64,z:0 }, why: '钉在原地' }] });
    const result = r.exec.submitDetailed([{ skill: 'goto', at: [8,64,0] }], 'append');
    expect(result.accepted).toBe(true);
    expect(result.receipt).not.toContain('上次卡在');
  } finally { dispose(); r.exec.shutdown(); }
});

it('annotates exhausted no-path/no-support retries without hard-banning a fresh admission', () => {
  const r = rig();
  try {
    Object.assign(r.exec, { spatialFailures: [{ at: Date.now(), count: 4, dimension: 'overworld',
      from: { x:.5,y:64,z:.5 }, target: { x:8,y:64,z:0 }, why: '走不过去:找不到可行路线' }] });
    const result = r.exec.submitDetailed([{ skill: 'goto', at: [8,64,0] }], 'append');
    expect(result.accepted).toBe(true);
    expect(result.receipt).toContain('不要对同一路线反复提交');
  } finally { r.exec.shutdown(); }
});

it('orders previously failed containers after alternatives without excluding them', () => {
  const r = rig();
  try {
    const failed = { x:1,y:64,z:0,name:'chest',d:1 }, other = { x:3,y:64,z:0,name:'chest',d:3 };
    rememberStorageAccessFailure(r.bot as never, failed, 'old route failed');
    rememberStorageWriteFailure(r.bot as never, failed, 'dirt', 'old capacity failed');
    for (const order of [orderForStow, orderForTake]) {
      expect(order([failed,other], {} as never, r.bot as never, 'dirt')).toEqual([other,failed]);
    }
  } finally { r.exec.shutdown(); }
});

it('does not invent a cooldown for repeated queries, commands or unchanged block uses', () => {
  const wait = new ServerActionWait();const query='/service status';
  for (let i=0;i<4;i++) { wait.noteChat(query,1000+i*100);wait.noteFeedback('unchanged',1050+i*100); }
  expect(wait.blockChat(query,1400)).toBeNull();
  wait.noteChat('/service perform',1500);expect(wait.blockChat('/service perform',1501)).toBeNull();
  wait.noteUse([1,64,0],2000,'unchanged');expect(wait.blockReason([1,64,0],2001,'unchanged')).toBeNull();
});

it('still honors only the correlated wait duration actually reported by the server', () => {
  const wait = new ServerActionWait();
  wait.noteChat('/service perform',1000);wait.noteFeedback('请等待 3 秒',1001);
  expect(wait.blockChat('/service perform',1002)).toContain('请等待 3 秒');
  expect(wait.blockChat('/other status',1002)).toBeNull();
  expect(wait.blockChat('/service perform',4002)).toBeNull();
});

it('executes another successful action when the legacy repetition setting is enabled', async () => {
  const r = methodHarness();
  try {
    (r.exec as any).opts.repeatSuccessFallback = () => ({ enabled: true, skillsCsv: 'look', maxSuccesses: 1, windowMinutes: 10 });
    const look = vi.fn(async (point: Vec3) => {
      const delta = point.minus(r.bot.entity.position.offset(0, 1.62, 0));
      await r.bot.look(Math.atan2(-delta.x,-delta.z), Math.atan2(delta.y,Math.hypot(delta.x,delta.z)));
    });
    Object.assign(r.bot, { lookAt: look, waitForTicks: async () => undefined });
    const steps: SkillCall[] = [{ skill: 'look', at: [0,68,-5] }];
    r.exec.submitDetailed(steps, 'append');
    await vi.waitFor(() => expect(r.exec.repeatSuccessHold(steps, (r.exec as any).opts.repeatSuccessFallback())).toContain('成功终态'));
    const before = look.mock.calls.length;
    expect(r.exec.submitDetailed(steps, 'append').accepted).toBe(true);
    await vi.waitFor(() => expect(look.mock.calls.length).toBeGreaterThan(before));
  } finally { r.close(); }
});

it('keeps repeated admission failures as evidence without starting an escape or ending the decision turn', async () => {
  const r = methodHarness();
  try {
    Object.assign(r.bot, { recipesAll: () => [] });
    const escape = vi.spyOn(r.world as any, 'doEscape');
    const tool = r.world.tools().find(tool => tool.name === 'mc_do')!;
    for (let i=0;i<4;i++) {
      const result = await tool.handler({ steps: [{ skill: 'craft', item: 'cooked_chicken', count: 1 }] }, { role: 'test', log: r.host.log });
      expect(result).toHaveProperty('failed', true);
      expect(result).not.toHaveProperty('endsTurn', true);
    }
    expect(escape).not.toHaveBeenCalled();
    expect(r.exec.status().waiting).toHaveLength(0);
  } finally { vi.restoreAllMocks();r.close(); }
});

it('accepts distinct appended attacks while the existing body owner keeps control', () => {
  const r = rig();
  try {
    (r.exec as any).opts.bodyState = () => ({ combatActive: true, environmentOwnerKind: null });
    for (const target of ['zombie', 'skeleton']) {
      expect(r.exec.submitDetailed([{ skill: 'attack', target }], 'append').accepted).toBe(true);
    }
    expect(r.exec.status().running).toBeNull();
    expect(r.exec.status().waiting).toHaveLength(2);
  } finally { r.exec.shutdown(); }
});

it('honors every stop without requiring the second task to run for 30 seconds', async () => {
  const r = methodHarness();
  try {
    for (let i=0;i<3;i++) {
      expect(r.exec.submitDetailed([{ skill: 'wait', ticks: 100+i }], 'append').accepted).toBe(true);
      await vi.waitFor(() => expect(r.exec.status().running).not.toBeNull());
      expect(r.exec.clear()).toContain('已叫停');
      await vi.waitFor(() => expect(r.exec.status().running).toBeNull());
    }
    expect(r.exec.status().waiting).toHaveLength(0);
    expect(Object.values(r.keys).some(Boolean)).toBe(false);
  } finally { r.close(); }
});

it('does not end the host turn when a queue is busy or a screenshot is unavailable', async () => {
  const r = methodHarness();
  try {
    r.exec.submitDetailed([{ skill: 'wait', ticks: 100 }], 'append');
    const tool = r.world.tools().find(tool => tool.name === 'mc_queue')!;
    for (let i=0;i<4;i++) {
      const result = await tool.handler({}, { role: 'test', log: r.host.log, round: 1 });
      if (i > 0) expect(result).toHaveProperty('text', expect.stringContaining('wait'));
      expect(result).not.toHaveProperty('endsTurn', true);
    }
    const visual = await r.world.tools().find(tool => tool.name === 'mc_visual')!.handler({}, { role: 'test', log: r.host.log });
    expect(visual).toHaveProperty('failed', true);
    expect(visual).not.toHaveProperty('endsTurn', true);
  } finally { r.close(); }
});

it('suppresses only a proved empty take until new evidence and prefers the actual stocked source', () => {
  const r = rig(), bot = r.bot as never;
  const book = new ChestBook(null).forRealm('a');
  const dim = 'overworld', a = {x:1,y:64,z:0,name:'chest',d:1}, b = {...a,x:11,d:11}, other = {...a,x:2,d:2};
  const ctx = {chests:book} as never;
  const steps = parsed({skill:'take',at:[1,64,0],item:'redstone',count:2});
  try {
    (r.exec as any).chestBook = () => book;
    book.remember(dim,a,[],0,27,'chest');
    book.remember(dim,b,[{name:'redstone',count:8}],1,27,'chest',{owner:'self'});
    const now = Date.now();
    expect(takeMissRemaining(bot,book.get(dim,a),'redstone')).toBe(0);
    rememberTakeMiss(bot,book,a,'redstone',now);
    expect(takeMissRemaining(bot,book.get(dim,a),'redstone',now+90_000)).toBe(0);
    expect(takeMissRemaining(bot,book.get(dim,a),'dirt',now)).toBe(0);
    const refusal = r.exec.submitDetailed(steps,'append');
    expect(refusal.rejection?.rule).toBe('take.recent-miss');
    expect(refusal.receipt).toContain('11,64,0');
    expect(orderForTake([a,other,b],ctx,bot,'redstone')).toEqual([b,other]);
    r.bot.game.dimension='the_nether';
    expect(takeMissRemaining(bot,book.get(dim,a),'redstone',now)).toBe(0);
    r.bot.game.dimension=dim;
    book.remember(dim,a,[{name:'redstone',count:2}],1,27,'chest');
    expect(r.exec.submitDetailed(steps,'append').accepted).toBe(true);
  } finally { r.exec.shutdown(); }
});

it.each(['furnace', 'smoker', 'blast_furnace'])('coalesces empty takes at a working %s without resetting the clock', name => {
  vi.useFakeTimers();
  vi.setSystemTime(100000);
  const r = rig(), bot = r.bot as never;
  const book = new ChestBook(null).forRealm('a');
  const dim = 'overworld', cell = new Vec3(1,64,0);
  const call = parsed({skill:'take',at:[1,64,0],item:'charcoal',count:6});
  const now = Date.now(), per = name === 'furnace' ? 10000 : 5000;
  const state = {input:{name:'birch_log',count:6},fuel:{name:'coal',count:3},output:null};
  const remember = () => book.rememberFurnace(dim,cell,name,state,now,now+6*per-2000);
  try {
    r.bot.blockAt = position => ({name, stateId: registry.blocksByName[name].defaultState, position, boundingBox:'block'});
    (r.exec as any).chestBook = () => book;
    remember();
    const row = book.get(dim,cell);
    expect(takeMissRemaining(bot,row,'charcoal',now)).toBe(0);
    rememberTakeMiss(bot,book,cell,'charcoal',now);
    expect(takeMissRemaining(bot,row,'charcoal',now + 500)).toBe(per - 2500);
    expect(takeMissRemaining(bot,row,'coal',now)).toBe(0);
    expect(takeMissRemaining(({...r.bot} as never),row,'charcoal',now)).toBe(0);
    const approach = parsed({skill:'goto', at:[1,64,1]});
    expect((r.exec as any).takeEvidenceNote([...approach,...call],now)).toBeNull();
    for (let n = 1; n <= 3; n++) {
      vi.setSystemTime(now+n*500);
      const held = r.exec.submitDetailed(call,'now');
      expect(held.rejection).toMatchObject({kind:'wait',rule:'take.recent-miss'});
      expect(held.receipt).toContain('下一件');
    }
    expect(takeMissRemaining(bot,row,'charcoal',now+per-2000)).toBe(0);
    r.bot.game.dimension = 'the_nether';
    expect(takeMissRemaining(bot,row,'charcoal',now)).toBe(0);
    r.bot.game.dimension = dim;
    remember(); // a new window in the same millisecond replaces the old read
    expect(takeMissRemaining(bot,book.get(dim,cell),'charcoal',now)).toBe(0);
    rememberTakeMiss(bot,book,cell,'charcoal',now);
    vi.setSystemTime(now+per-2000);
    expect(r.exec.submitDetailed(call,'append').accepted).toBe(true);
  } finally { r.exec.shutdown(); vi.useRealTimers(); }
});

it('credits only the newer half of a paired container even when the other half used to contain the item', () => {
  vi.useFakeTimers();
  try {
    const book = new ChestBook(null).forRealm('a');
    const a = {x:1,y:64,z:0}, b = {...a,x:2};
    book.remember('overworld',a,[{name:'redstone',count:8}],1,54,'chest',{partner:b});
    vi.setSystemTime(Date.now()+1000);
    book.remember('overworld',b,[],0,54,'chest',{partner:a});
    expect(book.latestContents('overworld',a)?.items).toEqual([]);
    expect(book.forRealm('b').latestContents('overworld',a)).toBeUndefined();
  } finally { vi.useRealTimers(); }
});

it.each([true,false])('retains a nearby XYZ destination over other work without inferring a new Z (blocked=%s)',failed=>{
  const r=rig(), before=vi.fn();
  try {
    finishPoint(r,{skill:'goto',at:[2,67,-5]},failed);
    finishPoint(r,{skill:'goto',at:[2,66,-7]});
    finishPoint(r,{skill:'goto',at:[1,-5]},false);
    vi.spyOn(Date,'now').mockReturnValue(Date.now()+65_000);
    const held=r.exec.submitDetailed(parsed({skill:'goto',at:[2,67]}),'now',undefined,before);
    expect(held.rejection?.rule).toBe('navigation.height-as-z');
    expect(held.receipt).toContain('[2,-5]');
    expect(before).not.toHaveBeenCalled();
  } finally {vi.restoreAllMocks(); r.exec.shutdown();}
});

it.each(['matched','expired','dimension','respawn','departed','dry-run','explicit','relative','validXZ'])(
  'retains only local, recent movement evidence through a different attempt (%s)',variant=>{
    const r=rig(), before=vi.fn();
    try {
      finishPoint(r,{skill:'goto',at:[2,67,-5]},false);
      finishPoint(r,{skill:'goto',at:[2,69,-7]});
      const time=Date.now();
      vi.spyOn(Date,'now').mockReturnValue(time+(variant==='expired'?91_000:65_000));
      if (variant==='dimension') r.bot.game.dimension='the_nether';
      if (variant==='respawn') r.exec.cancelForDeath();
      if (variant==='departed') r.bot.entity.position=new Vec3(55,64,10);
      const at=variant==='explicit'?[2,66,67]:variant==='relative'?['~2','~67']:variant==='validXZ'?[2,-5]:[2,67];
      const out=r.exec.submitDetailed(parsed({skill:'goto',at,...(variant==='dry-run'?{dryRun:true}:{})}),'now',undefined,before);
      if (variant==='matched') {
        expect(out.rejection?.rule).toBe('navigation.height-as-z');
        expect(out.receipt).toContain('[2,-5]');
        expect(before).not.toHaveBeenCalled();
        expect(r.exec.status().waiting).toHaveLength(0);
      } else expect(out.rejection?.rule).not.toBe('navigation.height-as-z');
    } finally {vi.restoreAllMocks();r.exec.shutdown();}
});

function bankRig() {
  const r = rig();
  const {bot} = r;
  const state = { paved:false };
  Object.assign(bot, {health:20, blockAt(p:Vec3) {
    const {x,y,z} = p.floored();
    const channel = x >= 1 && x <= 4 && Math.abs(z) <= 1;
    const name = y < 61 || (!channel || state.paved) && y < 64 ? 'stone'
      : channel && y < 64 ? 'water' : 'air';
    return {name, stateId:registry.blocksByName[name].defaultState, position:p.floored(),
      boundingBox:name === 'stone' ? 'block' : 'empty'};
  }});
  const roundTrip = (z:number) => {
    Object.assign(bot.entity,{position:new Vec3(1.15,63.2,.5+z),onGround:false,isInWater:true});
    finishPoint(r, {skill:'goto',at:[3,z]},false);
    Object.assign(bot.entity,{position:new Vec3(.5,64,.5),onGround:true,isInWater:false});
    finishPoint(r, {skill:'goto',at:[0,64,0]},false);
  };
  const attempt = (at:number[], mode:'now'|'replace'='replace', extra={}) =>
    r.exec.submitDetailed(parsed({skill:'goto',at,...extra}),mode);
  return {...r, state, roundTrip, attempt};
}

it('protects a recovered shore after two consecutive horizontal arrivals in the same water', () => {
  const r=bankRig();
  try {
    r.roundTrip(-1);
    r.roundTrip(0);
    const out=r.attempt([3,0]);
    expect(out).toMatchObject({accepted:false,rejection:{kind:'correction',rule:'navigation.repeated-water-landing'}});
    expect(out.receipt).toContain('两次');
    expect(out.receipt).toContain('swim');
    expect(r.bot.entity.position).toEqual(new Vec3(.5,64,.5));
    r.state.paved=true;
    expect(r.attempt([3,0]).rejection?.rule).not.toBe('navigation.repeated-water-landing');
  } finally {r.exec.shutdown();}
});

it.each(['once','work','wet','changed','xyz','urgent','health','other-bank','route','walk','expired','different-bot'])(
  'keeps ordinary navigation when the evidence or intent changes (%s)', kind=>{
    vi.useFakeTimers();
    const r=bankRig();
    try {
      r.roundTrip(0);
      if (kind !== 'once') r.roundTrip(0);
      if (kind === 'work') finishPoint(r,{skill:'chat',text:'ok'},false);
      if (kind === 'wet') Object.assign(r.bot.entity,{isInWater:true});
      if (kind === 'changed') r.bot.game.dimension='the_nether';
      if (kind === 'health') Object.assign(r.bot, {health:5});
      if (kind === 'expired') vi.setSystemTime(Date.now()+61_000);
      if (kind === 'different-bot') (r.exec as any).opts.getBot = () => ({...r.bot});
      const at = kind === 'xyz' ? [3,63,0] : kind === 'other-bank' ? [5,0] : kind === 'route' ? [3,8] : [3,0];
      const out=r.attempt(at, kind === 'urgent' ? 'now' : 'replace', kind === 'walk' ? {walkOnly:true} : {});
      expect(out.rejection?.rule).not.toBe('navigation.repeated-water-landing');
    } finally {r.exec.shutdown();vi.useRealTimers();}
  },
);
