import { describe, expect, it } from 'vitest';
import { enclosedFarm, farmRouteHint } from '../core/farm-entry.ts';
import { reviewBlueprintDesign } from '../core/blueprint-design.ts';
import type { NormalizedBlueprint } from '../core/blueprint.ts';
import type { BlueprintDesk } from '../core/skill-context.ts';
import { parseSteps } from '../core/skills.ts';
import { planBlockPlacement, placementGeometryMatches } from '../core/block-orientation.ts';

function field(): NormalizedBlueprint {
  return { size_xyz:[9,3,9], site_mode:'new', layers:Array.from({length:3}, (_,y) =>
    Array.from({length:9}, (_,z) => Array.from({length:9}, (_,x) => {
      if (!y) return 'minecraft:dirt';
      if (y===2) return 'minecraft:air';
      if (x===0 || z===0 || x===8 || z===8) return 'minecraft:oak_fence[north=false]';
      return x===4 || z===4 ? 'minecraft:water[level=0]' : 'minecraft:farmland[moisture=0]';
    }))) };
}

describe('fenced plot access', () => {
  it('reports a sealed farm before building and avoids channels or low headroom', () => {
    const plan = field();
    plan.layers[2]![5]![0] = 'minecraft:stone';
    const plot = enclosedFarm(plan)!;
    expect(plot.y).toBe(1);
    expect(plot.candidates.length).toBe(23);
    expect(plot.candidates.some(p => p.x===4 || p.z===4 || p.x===0 && p.z===5)).toBe(false);
    expect(reviewBlueprintDesign(plan)[0]?.reason).toContain('未留步行入口');
  });
  it.each(['air','structure_void','oak_fence_gate[facing=east]'])('does not diagnose a solid perimeter with %s on one side', id => {
    const plan = field();
    plan.layers[1]![5]![0] = 'minecraft:' + id;
    expect(enclosedFarm(plan)).toBeUndefined();
  });
  it('does not diagnose unrelated enclosures', () => {
    const plan = field();
    plan.layers[1] = plan.layers[1]!.map(row => row.map(s => s.includes('farmland') ? 'minecraft:grass_block' : s));
    expect(enclosedFarm(plan)).toBeUndefined();
  });
  it('only uses the local desk and a visible barrier, and avoids hints from inside or far away', () => {
    const desk = {keys:()=>['plot'], get:()=>({blueprint:field(),anchor:[10,60,20]})} as unknown as BlueprintDesk;
    const target = {x:12,y:62,z:25};
    const start = {x:9.5,y:61,z:25.5};
    expect(farmRouteHint(desk,start,target,p=>p.z===25)).toContain('[10,61,25]');
    expect(farmRouteHint(desk,start,target,()=>false)).toBeUndefined();
    expect(farmRouteHint(desk,target,target,()=>true)).toBeUndefined();
    expect(farmRouteHint(desk,start,{...target,x:100},()=>true)).toBeUndefined();
    expect(farmRouteHint(desk,{...start,y:42},target,()=>true)).toBeUndefined();
  });
  it.each(['','minecraft:'])('separates %sgate orientation from inventory on both placement forms', prefix => {
    for (const spec of [{at:[2,3,4]}, {on:[{at:[2,2,4],face:'up'}]}]) {
      const result = parseSteps([{skill:'build',material:prefix+'oak_fence_gate[facing=east]',...spec}]);
      if ('error' in result) throw new Error(result.error);
      const step = result.steps[0]!;
      expect(step).toMatchObject({material:'oak_fence_gate',state:'minecraft:oak_fence_gate[facing=east]'});
      if (!('state' in step)) throw new Error('missing state');
      expect(planBlockPlacement(step.state)?.lookYaw).toBeDefined();
      expect(placementGeometryMatches(step.state!, 'minecraft:oak_fence_gate[facing=north,open=false]')).toBe(false);
    }
  });
  it('never silently drops impossible gate state claims', () => {
    expect(parseSteps([{skill:'build',material:'oak_fence_gate[facing=up,open=true]',at:[1,2,3]}])).toHaveProperty('error');
  });
});
