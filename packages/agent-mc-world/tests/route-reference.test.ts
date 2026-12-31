import { describe, it, expect } from 'vitest';
import { opaqueRouteIssue, routeBearing, RouteLegs } from '../core/route-reference.ts';

const ref={world:'test:a',scope:'a1',slot:2,at:[-160,-370] as const};
const at=(x:number,z:number)=>routeBearing(ref,ref.world,{x,z})!;

it('does not adopt opaque attempt numbers as distant absolute waypoints', () => {
  const pasted = [395,188,42];
  const source = () => ['39518842-a532-4567-aa1b-ffffff004321'];
  const move = { skill:'goto',at:pasted };
  const check = (rows:unknown[], ids=source, world:string|null='test:field', from={x:0,z:0}) =>
    opaqueRouteIssue(rows as never,world,from,ids);
  expect(check([move])).toContain('编号');
  expect(check([{skill:'look'},move])).toContain('第 2 步');
  expect(check([move])).not.toContain('39518842');
  for (const step of [{...move,at:[395,188,41]},{...move,at:[-395,188,42]},
      {...move,at:['~395',188,42]},{...move,groundY:true},{...move,dryRun:true},
      {...move,dimension:'test:other'},{...move,skill:'flee'}]) expect(check([step])).toBeNull();
  expect(check([move],source,'test:field',{x:394,z:42})).toBeNull();
  expect(check([move],source,null)).toBeNull();
  expect(check([move],()=>['39518842','39518842-not-a-guid'])).toBeNull();
  expect(check([{skill:'server_travel'},move])).toBeNull();
  expect(check([{skill:'goto',at:[395,188,42]}],()=>[])).toBeNull();
  expect(opaqueRouteIssue([move] as never,'test:field',{x:0,z:0},source,()=>[395,42])).toBeNull();
  expect(check([{skill:'goto',at:[35,77,183]}],()=>{throw new Error('no unnecessary scans')})).toBeNull();
});

describe('an attested navigation reference stays separate from mission credit',()=>{
  it('distinguishes an opposite probe from crossing a ridge or finding an entrance',()=>{
    const b=at(0,0);
    expect(b.text).toContain('西北');
    expect(b.divergence([128,0])).toContain('[-160,-370]');
    expect(b.divergence([90,128,97])).toContain('远离');
    for(const destination of [[0,-64],[17,29],[80,-35],['~',90]]) expect(b.divergence(destination)).toBeUndefined();
    expect(at(-160,-367).divergence([-20,40])).toBeUndefined();
    expect(at(-160,-367).text).toContain('入口');
    expect(routeBearing(ref,'test:b',{x:1,z:1})).toBeUndefined();
  });
  it('reports signed net distance once for the same verified attempt only',()=>{
    const legs=new RouteLegs();
    legs.start(5,at(-160,0));
    expect(legs.finish(6,at(-160,-100))).toBe('');
    expect(legs.finish(5,at(-160,-100))).toContain('净接近100格');
    expect(legs.finish(5,at(-160,-200))).toBe('');
    legs.start(7,at(0,0));
    expect(legs.finish(7,at(90,100))).toContain('净远离');
    legs.start(8,at(0,0));
    expect(legs.finish(8,routeBearing({...ref,scope:'a2'},ref.world,{x:90,z:100}))).toBe('');
  });
});
