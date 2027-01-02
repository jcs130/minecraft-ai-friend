import { describe, expect, it } from 'vitest';
import { IdleReadinessWakePolicy as ExtensionWakePolicy } from '../src/extension.ts';
import { acceptedIdleWork, currentIdleWork, describeIdleWork, idleTaskEffect, IdleReadinessWakePolicy } from '../src/index.ts';

describe('IdleReadinessWakePolicy', () => {
  it('exposes the same controller through the SDK and the extension boundary', () => {
    expect(ExtensionWakePolicy).toBe(IdleReadinessWakePolicy);
  });

  it('issues at most two cues for continuous idle readiness', () => {
    const policy = new IdleReadinessWakePolicy();
    const tick = (nowMs: number) => policy.sample({ nowMs, ready: true, busy: false });

    expect(tick(1_000)).toBeNull();
    expect(tick(90_999)).toBeNull();
    expect(tick(91_000)).toBe('initial');
    expect(tick(91_001)).toBeNull();
    expect(tick(270_999)).toBeNull();
    expect(tick(271_000)).toBe('retry');
    expect(tick(1_500_000)).toBeNull();
  });

  it('can change both thresholds while preserving reset and one retry per idle period', () => {
    const policy = new IdleReadinessWakePolicy({ initialIdleMs: 30_000, retryAfterCueMs: 45_000 });
    const tick = (nowMs: number, busy = false) => policy.sample({ nowMs, ready: true, busy });

    expect(tick(0)).toBeNull();
    expect(tick(29_999)).toBeNull();
    expect(tick(31_000)).toBe('initial');
    expect(tick(75_999)).toBeNull();
    expect(tick(76_000)).toBe('retry');
    expect(tick(900_000)).toBeNull();
    expect(tick(901_000, true)).toBeNull();
    expect(tick(902_000)).toBeNull();
    expect(tick(932_000)).toBe('initial');
  });

  it('rejects invalid threshold settings', () => {
    expect(() => new IdleReadinessWakePolicy({ initialIdleMs: 0 })).toThrow(/initialIdleMs/);
    expect(() => new IdleReadinessWakePolicy({ retryAfterCueMs: 1.5 })).toThrow(/retryAfterCueMs/);
    expect(() => new IdleReadinessWakePolicy({ retryAfterCueMs: Infinity })).toThrow(/retryAfterCueMs/);
    expect(() => new IdleReadinessWakePolicy({ recheckAfterRetryMs: 1 })).toThrow(/recheckAfterRetryMs/);
  });

  it('rechecks a blocked body at a slower rate and stays quiet once the host clears the blocker', () => {
    const policy = new IdleReadinessWakePolicy({
      initialIdleMs: 35_000, retryAfterCueMs: 90_000, recheckAfterRetryMs: 300_000,
    });
    const tick = (nowMs: number, recheck = true, busy = false) => policy.sample({ nowMs, ready: true, busy, recheck });
    expect(tick(0)).toBeNull();
    expect(tick(35_000)).toBe('initial');
    expect(tick(125_000)).toBe('retry');
    expect(tick(424_999)).toBeNull();
    expect(tick(425_000)).toBe('recheck');
    expect(tick(425_001)).toBeNull();
    expect(tick(725_000, false)).toBeNull();
    expect(tick(730_000)).toBe('recheck');
    expect(tick(740_000, true, true)).toBeNull();
    expect(tick(741_000)).toBeNull();
    expect(tick(776_000)).toBe('initial');
  });

  it('counts the retry delay from actual emission after a skipped sample', () => {
    const policy = new IdleReadinessWakePolicy();
    const tick = (nowMs: number) => policy.sample({ nowMs, ready: true, busy: false });

    expect(tick(0)).toBeNull();
    expect(tick(120_000)).toBe('initial');
    expect(tick(299_999)).toBeNull();
    expect(tick(300_000)).toBe('retry');
  });

  it('keeps an attested bounded wait quiet and caps recovery follow-up', () => {
    const policy = new IdleReadinessWakePolicy({ initialIdleMs: 60, retryAfterCueMs: 120,
      recheckAfterRetryMs: 120, maxRechecks: 1 });
    const tick = (nowMs: number, waitingUntilMs?: number, ready = true) =>
      policy.sample({ nowMs, ready, busy: false, recheck: true, waitingUntilMs });
    expect(tick(0, 500)).toBeNull();
    expect(tick(499, 500)).toBeNull();
    expect(tick(500, 500)).toBeNull();
    expect(tick(560)).toBe('initial');
    expect(tick(680)).toBe('retry');
    expect(tick(800)).toBe('recheck');
    expect(tick(1_000)).toBeNull();
    expect(tick(1_001, undefined, false)).toBeNull();
    expect(tick(1_100)).toBeNull();
  });

  it('starts a fresh quiet period after native work', () => {
    const policy = new IdleReadinessWakePolicy();
    const tick = (nowMs: number, busy = false) => policy.sample({ nowMs, ready: true, busy });

    expect(tick(0)).toBeNull();
    expect(tick(90_000)).toBe('initial');
    expect(tick(200_000, true)).toBeNull();
    expect(tick(201_000)).toBeNull();
    expect(tick(290_999)).toBeNull();
    expect(tick(291_000)).toBe('initial');
  });

  it('clears evidence after readiness is lost or the connection is replaced', () => {
    const policy = new IdleReadinessWakePolicy();
    const tick = (nowMs: number, ready = true) => policy.sample({ nowMs, ready, busy: false });

    expect(tick(0)).toBeNull();
    expect(tick(90_000)).toBe('initial');
    expect(tick(600_000, false)).toBeNull();
    expect(tick(601_000)).toBeNull();
    expect(tick(650_000)).toBeNull();
    policy.reset();
    expect(tick(680_000)).toBeNull();
    expect(tick(769_999)).toBeNull();
    expect(tick(770_000)).toBe('initial');
  });

  it('ignores invalid time and does not issue a cue after a backwards clock jump', () => {
    const policy = new IdleReadinessWakePolicy();
    const tick = (nowMs: number) => policy.sample({ nowMs, ready: true, busy: false });

    expect(tick(Number.POSITIVE_INFINITY)).toBeNull();
    expect(tick(100_000)).toBeNull();
    expect(tick(10_000)).toBeNull();
    expect(tick(190_000)).toBe('initial');
    expect(tick(100_000)).toBeNull();
    expect(tick(370_000)).toBe('retry');
  });
});

describe('idle work progress evidence', () => {
  it('does not restart the idle interval for a read, chat, or accepted dry run', () => {
    const execution = { kind: 'task', id: 'real:1', phase: 'accepted', terminal: false, goalCompleted: false } as const;
    const reply = { text: 'same receipt', execution };
    for (const step of [{ skill: 'observe' }, { skill: 'chat' }, { skill: 'build', dryRun: true }])
      expect(acceptedIdleWork('mc_do', { steps: [step] }, reply)).toBe(false);
    expect(acceptedIdleWork('mc_do', { steps: [{ skill: 'build' }] }, reply)).toBe(true);
    expect(acceptedIdleWork('mc_do', { steps: [{ skill: 'build' }] }, { text: 'runtime returned early' })).toBe(false);
  });

  it('uses explicit partial effects and never counts a read-only or window-only terminal', () => {
    const terminal = (skill: string, changed: Record<string, boolean>, outcome = 'ok') => ({
      execution: { kind: 'task', id: 'real:1', phase: 'blocked', terminal: true, goalCompleted: false,
        evidence: { steps: [{ skill, outcome, observedEffect: { schema: 'agent-mc-observed-effect/v1', changed } }] } } as const,
    });
    expect(idleTaskEffect(terminal('stow', { inventory: true }, 'partial'))).toBe(true);
    expect(idleTaskEffect(terminal('use', { window: true }))).toBe(false);
    expect(idleTaskEffect(terminal('observe', { position: true }))).toBe(false);
    expect(idleTaskEffect(terminal('build', { target: true }, 'fail'))).toBe(false);
  });

  it('renders one fresh unfinished goal and a furnace estimate only as background work', () => {
    const facts = { text: '', snapshotTypes: [], idleWork: { sampledAtMs: 30_000,
      goal: { slot: 2, revision: 3, text: '备好远行工具', next: '补供给', completed: 0, total: 2 },
      furnace: { at: [2, 64, 2] as const, loadedAtMs: 25_000, estimatedDoneAtMs: 90_000 } } };
    expect(currentIdleWork(facts, 29_999)).toBeUndefined();
    expect(currentIdleWork(facts, 40_001)).toBeUndefined();
    const lines = describeIdleWork(currentIdleWork(facts, 30_000));
    expect(lines[0]).toContain('#2 v3');
    expect(lines[1]).toContain('预计剩 60 秒');
    expect(lines[1]).toContain('身体可以同时做别的事');
  });
});

it('permits one fresh recovery on repeated refusals after exhausting ordinary cues, without polling or waking a held body', () => {
  const p = new IdleReadinessWakePolicy({initialIdleMs:10, retryAfterCueMs:20, recheckAfterRetryMs:25, maxRechecks:1});
  const sample=(nowMs:number, busy=false, waitingUntilMs?:number)=>p.sample({nowMs,ready:true,busy,waitingUntilMs,recheck:true});
  expect([sample(0), sample(10), sample(30), sample(55), sample(150)]).toEqual([null,'initial','retry','recheck',null]);
  p.noteRefusal(155);
  expect(sample(165)).toBeNull();
  p.noteRefusal(60_155);
  expect(sample(60_160)).toBe('recheck');
  p.noteRefusal(60_180); p.noteRefusal(60_220);
  expect(sample(120_250)).toBeNull();
  expect(sample(190_250)).toBeNull();
  p.noteRefusal(190_260); p.noteRefusal(190_270);
  p.clearRefusals();
  expect(sample(190_280)).toBeNull();
  p.noteRefusal(190_290); p.noteRefusal(190_300);
  expect(sample(190_320,false,230_000)).toBeNull();
  expect(sample(230_050)).toBeNull();
  expect(sample(230_051,true)).toBeNull();
});

it('uses only live hunger evidence in idle guidance, retaining the goal without replaying an unsafe route', () => {
  const idleWork = { sampledAtMs: 2_000, goal: { slot: 2, revision: 7, text: '爬山', next: '照旧登顶', completed: 1, total: 3 },
    meal: { food: 0, candidates: 0, paused: 3 } };
  const line = describeIdleWork(currentIdleWork({ idleWork }, 3_000)).join(' ');
  expect(line).toContain('候选 0 件，另有 3 件暂停尝试');
  expect(line).toContain('mc_options {"intent":"food"}');
  expect(line).toContain('#2 v7（1/3）');
  expect(line).not.toContain('照旧登顶');
  expect(describeIdleWork(currentIdleWork({ idleWork }, 12_001))).toEqual([]);
  const render = (patch: object) => describeIdleWork({ ...idleWork, meal: { ...idleWork.meal, ...patch } }).join(' ');
  expect(render({ pending: true })).toContain('勿重发');
  expect(render({ optionsChecked: true })).toContain('勿循环查询');
  expect(render({ optionsChecked: true })).not.toContain('mc_options');
  expect(render({ pending: true })).not.toContain('mc_options');
  expect(render({ candidates: 1 })).toContain('核对口粮');
  expect(render({ food: 9 })).toContain('照旧登顶');
  expect(render({ food: -1 })).toContain('照旧登顶');
});

describe('independent choices while a project is paused', () => {
  function facts(at: number) {
    return {
      world: { key:'minecraft:ridge' },
      performanceActivity: { mode:'idle', observedAt:at, activityId:'idle', scopeId:'ridge' },
      liveQueue: { observedAt:at, running:null, waiting:[], hold:null },
      readiness: { at, gates:[], pausedGoalsOnly:true },
      idleWork: { sampledAtMs:at, parked:{slots:[2]} },
    } as Parameters<IdleReadinessWakePolicy['parkedOpportunity']>[0] & {};
  }
  function quiet() {
    const p = new IdleReadinessWakePolicy({initialIdleMs:10_000, retryAfterCueMs:20_000,
      recheckAfterRetryMs:25_000, maxRechecks:3});
    const tick = (at:number) => p.sample({nowMs:at, ready:true, busy:false,
      recheck:p.parkedOpportunity(facts(at),at)?.due});
    expect(tick(0)).toBeNull();
    expect(tick(10_000)).toBe('initial');
    expect(tick(30_000)).toBe('retry');
    return {p,tick};
  }
  it('spends just one existing follow-up after two minutes, never a repeating task', () => {
    const {p,tick}=quiet();
    const f=facts(119_999);
    expect(p.parkedOpportunity(f,119_999)?.advice).toContain('walkOnly');
    expect(p.parkedOpportunity(f,119_999,true)?.advice).toContain('"explore"');
    expect(tick(119_999)).toBeNull();
    expect(tick(120_000)).toBe('recheck');
    for (const at of [150_000,300_000,1_800_000]) expect(tick(at)).toBeNull();
    expect(f.idleWork?.parked?.slots).toEqual([2]);
    p.reset();
    expect(p.parkedOpportunity(facts(2_000_000),2_000_000)).toBeUndefined();
  });
  it('does not lose the choice when a paused project becomes a confirmed blocker', () => {
    const {p}=quiet(), at=120_000, f=facts(at);
    delete f.idleWork!.parked;
    f.idleWork!.obstacle={slot:2,revision:3,reason:'private noted blocker'};
    expect(p.parkedOpportunity(f,at)).toBeUndefined();
    delete f.readiness!.pausedGoalsOnly;
    f.readiness!.blockedGoalsOnly=[1];
    expect(p.parkedOpportunity(f,at)).toBeUndefined();
    f.readiness!.blockedGoalsOnly=[2];
    const offered=p.parkedOpportunity(f,at,true);
    expect(offered?.due).toBe(true);
    expect(offered?.advice).toMatch(/#2.*受阻.*不重复结案/);
    expect(offered?.advice).not.toContain('private');
  });
  it.each([false, true])('keeps an unsupplied manual build on its actual prerequisite, explore=%s', canExplore => {
    const {p}=quiet(), at=120_000, f=facts(at);
    delete f.idleWork!.parked;
    delete f.readiness!.pausedGoalsOnly;
    f.readiness!.blockedGoalsOnly=[1,2];
    f.idleWork!.obstacle={slot:2,revision:4,reason:'圆石用完，平台缺4格，private text'};
    expect(describeIdleWork(f.idleWork)[0]).toContain('库存');
    const offered=p.parkedOpportunity(f,at,canExplore);
    expect(offered?.due).toBe(true);
    expect(offered?.advice).toMatch(/#1\/#2.*受阻.*#2 v4.*库存.*来源/);
    expect(offered?.advice).not.toMatch(/private|探路|返程|explore|walkOnly|mc_do|resume/);
    f.idleWork!.obstacle={slot:1,revision:5,reason:'入口被挡住'};
    const route=p.parkedOpportunity(f,at,canExplore)?.advice;
    expect(route).toMatch(/#1 v5.*入口/);
    expect(route).not.toMatch(/库存|来源|探路|返程|explore|walkOnly|mc_do/);
    f.idleWork!.obstacle={slot:1,revision:6,reason:'private request'};
    expect(p.parkedOpportunity(f,at,canExplore)?.advice).not.toMatch(/private|入口|库存|返程|explore|walkOnly/);
    f.idleWork!.obstacle.revision=0;
    expect(p.parkedOpportunity(f,at,canExplore)).toBeUndefined();
  });
  it('needs fresh simultaneous evidence, not just a parked board', () => {
    const {p}=quiet(), at=130_000, f=facts(at);
    for (const patch of [
      {readiness:undefined}, {world:undefined}, {liveQueue:undefined},
      {liveQueue:{...f.liveQueue,observedAt:at-1}}, {liveQueue:{...f.liveQueue,hold:'combat'}},
      {liveQueue:{...f.liveQueue,waiting:[{id:1}]}}, {idleWork:{...f.idleWork,sampledAtMs:at-1}},
      {performanceActivity:{...f.performanceActivity,mode:'travel'}},
      ...['windowId','engaging','commandBusy','escaping','collaboration','afterBlock','meal','submerged'].map(
        key=>({readiness:{...f.readiness,[key]:true}})),
    ]) expect(p.parkedOpportunity({...f,...patch} as typeof f,at)).toBeUndefined();
    expect(p.parkedOpportunity(f,at+10_001)).toBeUndefined();
    expect(p.parkedOpportunity(f,at-1)).toBeUndefined();
    f.idleWork!.parked!.night=true;
    expect(p.parkedOpportunity(f,at,true)?.advice).not.toContain('"explore"');
    p.sample({nowMs:at,ready:true,busy:false,waitingUntilMs:at+100});
    expect(p.parkedOpportunity(f,at)).toBeUndefined();
  });
});

it('bounds autonomous recovery separately from read-only retries and respects current ownership', () => {
  const policy=new IdleReadinessWakePolicy({initialIdleMs:10_000,retryAfterCueMs:20_000,recheckAfterRetryMs:25_000});
  for (const nowMs of [0,10_000,30_000]) policy.sample({nowMs,ready:true,busy:false});
  const f=(at:number):any=>({world:{key:'world'},performanceActivity:{mode:'idle',scopeId:'body',observedAt:at},
    liveQueue:{observedAt:at,running:null,hold:null,waiting:[]},readiness:{at,gates:[]},
    idleWork:{sampledAtMs:at,obstacle:{slot:1,reason:'blocked',revision:1}}});
  const held=f(120_000); held.liveQueue.hold='external';
  expect(policy.takeIdleRecovery(held,120_000)).toBeUndefined();
  expect(policy.takeIdleRecovery(f(120_000),140_000)).toBeUndefined();
  const active=f(120_000);active.readiness.collaboration={phase:'waiting'};
  expect(policy.takeIdleRecovery(active,120_000)).toBeUndefined();
  for(const [n,t] of [120_000,300_000,600_000].entries()){
    expect(policy.takeIdleRecovery(f(t),t,true)?.attempt).toBe(n+1);
    expect(policy.takeIdleRecovery(f(t),t)).toBeUndefined();
  }
  expect(policy.takeIdleRecovery(f(1_200_000),1_200_000)).toBeUndefined();
  policy.reset();
  expect(policy.takeIdleRecovery(f(1_300_000),1_300_000)).toBeUndefined();
});

it('keeps a low-rate autonomous choice after three idle attempts without overriding waits or crossing worlds', () => {
  const policy=new IdleReadinessWakePolicy({initialIdleMs:10_000,retryAfterCueMs:20_000,recheckAfterRetryMs:25_000});
  for(const nowMs of [0,10_000,30_000]) policy.sample({nowMs,ready:true,busy:false});
  const f=(at:number):any=>({world:{key:'world'},performanceActivity:{mode:'idle',scopeId:'body',observedAt:at},
    liveQueue:{observedAt:at,running:null,hold:null,waiting:[]},readiness:{at,gates:[]},
    idleWork:{sampledAtMs:at,inactiveMix:{paused:[1],blocked:[2]},solo:{item:'fishing_rod'}}});
  for(const t of [120_000,300_000,600_000]) expect(policy.takeIdleRecovery(f(t),t,true,true)).toBeDefined();
  expect(policy.continuingChoice(f(650_000),650_000)).toBe('fish');
  expect(policy.takeIdleRecovery(f(1_319_999),1_319_999,true,true)).toBeUndefined();
  const t=1_320_000;
  for (const hold of [
    (x:any)=>{x.world.key='elsewhere';},(x:any)=>{x.readiness.gates=[{tool:'do',busy:true}];},
    (x:any)=>{x.readiness.submerged=true;},(x:any)=>{x.idleWork.meal={};},
    (x:any)=>{x.liveQueue.hold='owner';},(x:any)=>{x.readiness.collaboration={phase:'waiting'};},
    (x:any)=>{x.liveQueue.running={};},(x:any)=>{x.idleWork.sampledAtMs--;},
  ]) {
    const x=f(t); hold(x);
    expect(policy.continuingChoice(x,t)).toBeUndefined();
    expect(policy.takeIdleRecovery(x,t,true,true)).toBeUndefined();
  }
  expect(policy.takeIdleRecovery(f(t),t,true)).toBeUndefined();
  expect(policy.takeIdleRecovery(f(t),t,true,true)?.note).toContain('钓竿');
  expect(policy.takeIdleRecovery(f(t),t,true,true)).toBeUndefined();
  expect(policy.takeIdleRecovery(f(54_000_000),54_000_000,true,true)?.attempt).toBe(5);
  policy.reset();
  expect(policy.continuingChoice(f(t),t)).toBeUndefined();
});

it('uses the available alternative and respects night even on the first recovery cue',()=>{
  for(const [night,item,advice] of [[false,'filled_map','补绘'],[false,'writable_book','亲自走通'],[true,'fishing_rod','先睡']] as const){
    const policy=new IdleReadinessWakePolicy({initialIdleMs:10_000,retryAfterCueMs:20_000,recheckAfterRetryMs:25_000});
    for(const nowMs of [0,10_000,30_000]) policy.sample({nowMs,ready:true,busy:false});
    const at=120_000;
    const facts:any={world:{key:'world'},performanceActivity:{mode:'idle',scopeId:'body',observedAt:at},
      liveQueue:{observedAt:at,running:null,hold:null,waiting:[]},readiness:{at,gates:[]},
      idleWork:{sampledAtMs:at,inactiveMix:{paused:[1],blocked:[2]},solo:{item,night}}};
    const cue=policy.takeIdleRecovery(facts,at,true,true);
    expect(cue?.note).toContain(advice);
    expect(cue?.note).not.toContain('有钓竿');
  }
});

describe('continuous autonomy after the last goal closes',()=>{
  function started() {
    const p=new IdleReadinessWakePolicy({initialIdleMs:10_000,retryAfterCueMs:20_000,recheckAfterRetryMs:25_000});
    expect([0,10_000,30_000].map(nowMs=>p.sample({nowMs,ready:true,busy:false}))).toEqual([null,'initial','retry']);
    return p;
  }
  function reading(at:number):any {
    return {world:{key:'test:river'},performanceActivity:{mode:'idle',scopeId:'player',observedAt:at},
      liveQueue:{observedAt:at,running:null,hold:null,waiting:[]},readiness:{at,gates:[]},
      idleWork:{sampledAtMs:at,solo:{night:false,item:'fishing_rod',afterTask:43}}};
  }
  it('allows two advisory decisions on existing samples and never auto-repeats a dropped goal',()=>{
    const p=started();
    const pulse=(at:number)=>p.takeIdleRecovery(reading(at),at,true,true);
    expect(pulse(119_999)).toBeUndefined();
    expect(p.takeIdleRecovery(reading(120_000),120_000,true)).toBeUndefined();
    const first=pulse(120_000);
    expect(first?.attempt).toBe(1);
    expect(first?.note).toContain('目标板为空');
    expect(first?.note).toContain('钓竿');
    expect(first?.note).toContain('停手');
    expect(pulse(299_999)).toBeUndefined();
    const second=reading(300_000);
    second.idleWork.solo={afterTask:43,night:true};
    const again=p.takeIdleRecovery(second,300_000,true,true);
    expect(again?.note).toContain('天黑');
    expect(again?.attempt).toBe(2);
    expect(pulse(600_000)).toBeUndefined();
    expect(pulse(1_400_000)).toBeUndefined();
    p.reset();
    expect(pulse(2_000_000)).toBeUndefined();
  });

  it('does not infer permission from a missing board, mixed controls, stale readings, or holds',()=>{
    const p=started(), at=120_000;
    for(const patch of [
      {idleWork:{sampledAtMs:at}}, {idleWork:{sampledAtMs:at,solo:{night:false}}},
      {idleWork:{sampledAtMs:at,solo:{afterTask:-3}}},
      {idleWork:{...reading(at).idleWork,projectHold:{slot:2,revision:1}}},
      {idleWork:{...reading(at).idleWork,goal:{slot:2}}},
      {idleWork:{...reading(at).idleWork,sampledAtMs:at-1}},
      {performanceActivity:{...reading(at).performanceActivity,mode:'travel'}},
      {liveQueue:{...reading(at).liveQueue,waiting:[3]}},
      ...[{collaboration:{phase:'defer'}},{submerged:true},{windowId:0},{engaging:'mob'},{escaping:true},
        {pausedGoalsOnly:true},{blockedGoalsOnly:[2]},{meal:{pending:true}},{gates:[{tool:'mc_do',busy:true}]}]
        .map(value=>({readiness:{at,...value}})),
    ]) expect(p.takeIdleRecovery({...reading(at),...patch},at,false,true)).toBeUndefined();
    expect(p.takeIdleRecovery(reading(at),at+11_000,true,true)).toBeUndefined();
    expect(p.takeIdleRecovery(reading(at),at,false,true)?.attempt).toBe(1);
    const changed=reading(300_000);
    changed.world.key='test:lake';
    expect(p.takeIdleRecovery(changed,300_000,false,true)).toBeUndefined();
  });

  it.each(['1.21.1','1.21.11'])('exposes the confirmed empty board from the native %s body only after completed work',async version=>{
    const {methodHarness}=await import('./method-harness.ts');
    const {installWorldIdentity}=await import('../core/world-scope.ts');
    const h=methodHarness(version);
    const detach=installWorldIdentity(h.bot as never);
    try {
      const w=h.world as any;
      h.bot._client.emit('login',{worldState:{name:'test:river'},worldName:'test:river'});
      const solo=()=>w.requestFacts().idleWork?.solo;
      expect(solo()).toBeUndefined();
      const at=Date.now();
      for (const kind of ['blocked','cancelled','partial']) {
        w.lastFinishedTask={at,kind,text:'not completed',taskId:43};
        expect(solo()).toBeUndefined();
      }
      w.lastFinishedTask={at:at-601_000,kind:'done',text:'old',taskId:43};
      expect(solo()).toBeUndefined();
      w.lastFinishedTask={at,kind:'done',text:'done',taskId:43};
      const facts=w.requestFacts(), stamp=facts.performanceActivity.observedAt;
      expect(facts.idleWork?.solo).toMatchObject({afterTask:43});
      const policy=new IdleReadinessWakePolicy({initialIdleMs:10_000,retryAfterCueMs:20_000,recheckAfterRetryMs:25_000});
      for(const delta of [120_000,110_000,90_000]) policy.sample({nowMs:stamp-delta,ready:true,busy:false});
      expect(policy.takeIdleRecovery(facts,stamp,true,true)?.attempt).toBe(1);
      w.bridge.invSynced=false;
      expect(solo()).toBeUndefined();
      w.bridge.invSynced=true;
      const goal=w.tools().find((t:any)=>t.name==='mc_goal');
      await goal.handler({add:{text:'看一看河岸',plan:[{do:'实地走至岸边',judgment:'看到河流'}]}},{role:'test',log:h.host.log});
      expect(w.goalTable().list).toHaveLength(1);
      expect(solo()?.afterTask).toBeUndefined();
      h.bot._client.emit('respawn',{worldState:{name:'test:lake'},worldName:'test:lake'});
      expect(solo()?.afterTask).toBeUndefined();
    }finally{detach();h.close();}
  });
});

it('uses existing cues to expose a confirmed clear board without waking earlier or restoring work', () => {
  const policy = new IdleReadinessWakePolicy({ initialIdleMs:10_000, retryAfterCueMs:20_000 });
  const work = { sampledAtMs:10_000, solo:{night:false,afterTask:38} };
  expect(policy.sample({nowMs:0,ready:true,busy:false})).toBeNull();
  expect(policy.sample({nowMs:10_000,ready:true,busy:false})).toBe('initial');
  const line=describeIdleWork(currentIdleWork({idleWork:work},10_000)).join('');
  expect(line).toContain('#38 已结束，当前目标板为空');
  expect(line).toContain('单次委托');
  expect(line).toContain('获准持续自主');
  expect(policy.sample({nowMs:12_000,ready:true,busy:false})).toBeNull();
  expect(policy.sample({nowMs:30_000,ready:true,busy:false})).toBe('retry');
  expect(describeIdleWork(currentIdleWork({idleWork:work},30_000))).toEqual([]);
  expect(describeIdleWork({sampledAtMs:1,solo:{night:true}})).toEqual([]);
  expect(describeIdleWork({sampledAtMs:1,solo:{night:true,afterTask:0}})).toEqual([]);
  const other={...work,parked:{slots:[1],night:true as const}};
  expect(describeIdleWork(other).join('')).not.toContain('目标板为空');
});

it('keeps a recovery reminder tied to the same active revision when enough stock awaits verification',()=>{
  const policy=new IdleReadinessWakePolicy({initialIdleMs:10_000,retryAfterCueMs:20_000,recheckAfterRetryMs:25_000});
  for (const nowMs of [0,10_000,30_000]) policy.sample({nowMs,ready:true,busy:false});
  const at=120_000;
  const facts:any={world:{key:'world'},performanceActivity:{mode:'idle',scopeId:'body',observedAt:at},
    liveQueue:{observedAt:at,running:null,hold:null,waiting:[]},
    readiness:{at,gates:[],stockCheckpoint:{slot:1,revision:2,step:3,count:10,required:8}},
    idleWork:{sampledAtMs:at,goal:{slot:2,revision:2}}};
  expect(policy.takeIdleRecovery(facts,at,true)).toBeUndefined();
  facts.idleWork.goal={slot:1,revision:1};
  expect(policy.takeIdleRecovery(facts,at,true)).toBeUndefined();
  facts.idleWork.goal.revision=2;
  facts.idleWork.preparation={note:'prepare unrelated stock',steps:[]};
  expect(policy.preparationOpportunity(facts,at)).toBeUndefined();
  expect(policy.followThrough(facts,at)).toBeUndefined();
  const later={...facts,performanceActivity:{...facts.performanceActivity,observedAt:at+1},
    liveQueue:{...facts.liveQueue,observedAt:at+1},readiness:{...facts.readiness,at:at+1},
    idleWork:{...facts.idleWork,sampledAtMs:at+1}};
  expect(policy.followThrough(later,at+1)?.note).toContain('当前 #1 第3步库存 10/8 已够，里程碑未验收');
  expect(policy.takeIdleRecovery(facts,at+3000,true)).toBeUndefined();
  const notice=policy.takeIdleRecovery(facts,at,true);
  expect(notice?.attempt).toBe(1);
  expect(notice?.note).toContain('当前 #1 第3步库存 10/8 已够，里程碑未验收');
  expect(notice?.note).not.toMatch(/mc_do|补前提|缺料/);
  expect(policy.takeIdleRecovery(facts,at,true)).toBeUndefined();
});
