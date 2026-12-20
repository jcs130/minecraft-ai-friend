import { describe, expect, it } from 'vitest';
import { LocalRouteLoop } from '../core/local-route-loop.ts';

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
