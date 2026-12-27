import { describe, expect, it, vi } from 'vitest';
import type { Bot } from 'mineflayer';
import type { TaskReport } from '../core/executor.ts';
import { methodHarness } from './method-harness.ts';
import { installWorldIdentity, nativeWorldEpoch } from '../core/world-scope.ts';
import { LocalRouteLoop, LocalRetreatSeries } from '../core/local-route-loop.ts';

const point = (x:number,z=0,y=64) => ({x,y,z});
const scope = 'realm/actor/world/connection';
const ring = [point(0),point(4),point(4,-3),point(4,-6),point(0)];
function replay(points = ring, times = [0,14_203,34_557,39_897], loop = new LocalRouteLoop()) {
  const notes = times.map((t,i) => loop.record(scope,points[i]!,points[i+1]!,t));
  return {loop,notes};
}

describe('cross-task local walking loop', () => {
  it('catches a return over four independent horizontal legs without assuming an unreachable goal', () => {
    const {notes,loop} = replay();
    expect(notes.slice(0,3)).toEqual(['','','']);
    expect(notes[3]).toMatch(/4 段.*17 格.*回到.*原目标.*侧路.*补给/);
    expect(loop.hint(scope,point(1),45_000)).toBe(notes[3]);
  });
  it('recognizes return to an interior point even after a long approach and one-block steps', () => {
    const points = [point(-16),point(-1),point(0),point(2),point(3),point(1,-1),point(5,-1),point(1,-1)];
    const {notes}=replay(points,[0,31_266,48_723,57_514,106_761,117_439,136_607]);
    expect(notes.slice(0,-1).every(t=>!t)).toBe(true);
    expect(notes.at(-1)).toMatch(/回到/);
  });
  it.each([
    ['straight progress',[0,2,4,6,8,10,12].map(x=>point(x))],
    ['small detour',[point(0),point(3),point(3,1),point(6,1),point(6)]],
    ['progress around a corner',[point(0),point(3),point(6),point(6,3),point(6,6)]],
    ['climbing a staircase',ring.map((p,i)=>({...p,y:64+i}))],
    ['short local adjustments',[0,2,0,2,0].map(x=>point(x))],
    ['no movement',[0,3,0,0,3].map(x=>point(x))],
  ] as const)('ignores %s', (_,points) => {
    expect(replay([...points],points.slice(1).map((_,i)=>i*15_000)).notes.every(t=>!t)).toBe(true);
  });
  it.each([
    [0,900,1800,2500],
    [0,12_000,80_000,95_000],
    [0,62_000,124_000,165_000],
    [0,12_000,9_000,48_000],
  ])('does not stitch rapid, interrupted or stale samples (%i,%i,%i,%i)', (...times) => {
    expect(replay(ring,times).notes.every(t=>!t)).toBe(true);
  });
  it.each(['combat','world change','position discontinuity','invalid reading'])('breaks continuity on %s', reason => {
    const {loop}=replay(ring,[0,14_203,34_557]);
    if(reason==='combat')loop.clear();
    const p = reason==='position discontinuity'?point(7,-6):reason==='invalid reading'?point(NaN):ring[3]!;
    expect(loop.record(reason==='world change'?'other':scope,p,ring[4]!,39_897)).toBe('');
  });
  it('allows a passive fact reader to inspect without retiring evidence',()=>{
    const {loop}=replay();
    expect(loop.peek('other',point(0),40_000)).toBe('');
    expect(loop.peek(scope,point(0),40_000)).toContain('回到');
  });
  it.each(['departure','expiry','stairs','new connection','reset'])('retires a previous warning on %s', reason => {
    const {loop}=replay();
    if(reason==='reset')loop.clear();
    const p = reason==='departure'?point(10):reason==='stairs'?point(0,0,66):point(0);
    const time = reason==='expiry'?110_000:40_000;
    expect(loop.hint(reason==='new connection'?'other':scope,p,time)).toBe('');
    expect(loop.hint(scope,point(0),time+1)).toBe('');
  });
});

describe('unarmed local retreat evidence', () => {
  it('requires four restarts and at least a minute in one area', () => {
    const series = new LocalRetreatSeries(), actor = {};
    const times = [0,16,55,85,102];
    const hits = times.map((t,i) => series.record(actor,scope,point([0,0,-2,1,0][i]),t*1000,[5,6,6,7,4][i]));
    expect(hits).toEqual([undefined,undefined,undefined,undefined,{repeats:4,seconds:102}]);
    expect(series.record(actor,scope,point(0),103000,5)).toBeUndefined();
    for (let i = 0; i < 40; i++) expect(series.record(actor,scope,point(0),104000+i*1000,5)).toBeUndefined();
  });

  it.each(['actor','world','lost','expiry','clock','moved','progress','climbed','invalid'])(
    'drops evidence on %s', reason => {
      const s = new LocalRetreatSeries(), actor = {};
      for (const t of [0,16,55,85]) s.record(actor,scope,point(0),t*1000,6);
      const next = reason==='moved' ? point(9) : reason==='climbed' ? point(1,1,68) : point(0);
      expect(s.record(reason==='actor'?{}:actor,reason==='world'?'other':reason==='lost'?null:scope,
        next, reason==='expiry'?151000:reason==='clock'?80000:102000,
        reason==='progress'?4:reason==='invalid'?NaN:6)).toBeUndefined();
      expect(s.record(actor,scope,point(0),105000,6)).toBeUndefined();
    });


  it.each(['burst','not close','hit packets','ordinary retreat','mixed','progress','new body','different world','too fast'])(
    'bounds repeated unarmed defence only on the same interrupted walk (%s)', mode => {
      const history = new LocalRetreatSeries();
      const actor = {};
      for (let i = 0; i < 4; i++) {
        if (mode !== 'hit packets' || !i) {
          expect(history.record(actor, scope, point(0), i * (mode === 'too fast' ? 100 : 4000), 6)).toBeUndefined();
        }
        if (mode !== 'ordinary retreat' && !(mode === 'mixed' && i === 1)) history.markContact();
      }
      const outcome = history.record(mode === 'new body' ? {} : actor,
        mode === 'different world' ? 'elsewhere' : scope, point(mode === 'not close' ? 5 : 1),
        mode === 'too fast' ? 400 : 16000, mode === 'progress' ? 4.8 : 6);
      if (mode === 'burst') {
        expect(outcome).toMatchObject({ repeats: 4, seconds: 16 });
        expect(history.record(actor, scope, point(0), 17500, 6)).toBeUndefined();
      } else expect(outcome).toBeUndefined();
    });

  it.each(['unarmed','contact','arrival','weapon','armed-interrupt','inventory','low-hp'])(
    'checks a single interrupted walk after the combat owner releases it (%s)', async mode => {
      vi.useFakeTimers();
      const h = methodHarness('1.21.11');
      const b = h.bot as unknown as Bot;
      const dispose = installWorldIdentity(b);
      try {
        h.bot._client.emit('login',{worldState:{name:'minecraft:valley'}});
        const exec = h.exec as any, reports: TaskReport[] = [];
        let held = true;
        const walk = vi.fn(async () => {
          if (mode!=='arrival') throw new Error('expected dispatch, movement omitted');
        });
        Object.assign(h.bot.pathfinder, {goto:walk});
        Object.assign(exec.opts, {
          busyWith:()=>held?'combat':null, inventorySynced:()=>mode!=='inventory', fleeHealth:()=>10,
          report:(r:TaskReport)=>reports.push(r), ranged:{ready:()=>false,abort(){}},
        });
        expect(h.exec.submitDetailed([{skill:'goto',at:[0,0,6],groundY:true}], 'append').accepted).toBe(true);
        const q = exec.queue[0];
        const history = q.unarmedWalk = new LocalRetreatSeries();
        const epoch = JSON.stringify([nativeWorldEpoch(b),exec.executionEpoch]);
        if (mode==='contact') {
          for (const age of [12000,8000,4000]) {
            history.record(b.entity,epoch,b.entity.position,Date.now()-age,6);
            history.markContact();
          }
        } else for (const t of [0,16,55]) history.record(b.entity,epoch,b.entity.position,Date.now()-85000+t*1000,6);
        held = false;
        h.exec.resume();
        expect(exec.task?.unarmedWalk,JSON.stringify(reports.map(r=>r.text))).toBe(history);
        held = true;
        h.exec.suspend('unarmed', 'combat',mode==='armed-interrupt'?undefined:mode==='contact'?'unarmed-contact':'unarmed-hit');
        await vi.advanceTimersByTimeAsync(100);
        expect(exec.frozen?.unarmedWalk).toBe(mode==='armed-interrupt'?undefined:history);
        vi.setSystemTime(Date.now()+(mode==='contact'?4000:17000));
        if (mode==='arrival') h.bot.entity.position.z = 6.5;
        if (mode==='weapon') Object.assign(b.inventory,{items:()=>[{name:'iron_sword',count:1}]});
        if (mode==='low-hp') h.bot.health = 3;
        held = false;
        h.exec.resume();
        await vi.advanceTimersByTimeAsync(350);
        const blocked = mode==='unarmed' || mode==='contact';
        const stopped = reports.filter(r=>r.kind==='blocked' && r.text.includes(mode==='contact'?'空手防御':'空手撤退'));
        expect(stopped.length, JSON.stringify(reports.map(r=>r.text.slice(0,180)))).toBe(blocked?1:0);
        if (blocked) expect(walk).not.toHaveBeenCalled();
        else expect(walk).toHaveBeenCalled();
        if (mode==='arrival') expect(reports.some(r=>r.kind==='done'), JSON.stringify(reports)).toBe(true);
        if (blocked) {
          expect(stopped[0].steps?.at(-1)?.code).toBe('route-obstructed');
          expect(exec.queue).toHaveLength(0);
          expect(exec.task).toBeNull();
        }
      } finally { dispose(); h.close(); vi.useRealTimers(); }
    });
});
