import { describe, expect, it, vi } from 'vitest';
import { compileBlueprint } from '../core/blueprint-plan.ts';
import { liveBlueprintDiff } from '../core/viewer-blueprint-diff.ts';
import type { NormalizedBlueprint } from '../core/blueprint.ts';

function design(row: string[], depth = 1) {
  const blueprint: NormalizedBlueprint = { size_xyz: [row.length, 1, depth], site_mode: 'new',
    layers: [Array.from({length:depth}, () => row.map(s => 'minecraft:' + s))] };
  return { key: 'house', name: null, blueprint, plan: compileBlueprint(blueprint) };
}

describe('viewer live design comparison', () => {
  it('keeps unknown, wrong, missing, required air and unconstrained space distinct, returning no raw scene', async () => {
    const site = design(['stone','stone','stone','stone','air','structure_void','air','structure_void']);
    const blocks = ['stone','air','deepslate',null,'dirt','chest','air','air'];
    const result = await liveBlueprintDiff(site, [-17,64,12], (x,y,z) => y===64 && z===12 ? blocks[x+17] : null, () => true);
    expect(result).toMatchObject({layers:['+-!?x~..'], matched:1,total:4,anchor:[-17,64,12]});
    expect(JSON.stringify(result)).not.toContain('chest');
  });
  it('uses the same placement orientation test as construction', async () => {
    const result = await liveBlueprintDiff(design(['oak_log[axis=y]']), [0,64,0], ()=>'oak_log[axis=x]', ()=>true);
    expect(result?.layers).toEqual(['!']);
  });
  it('does not publish stale work after a session change, or read oversized volumes', async () => {
    const read = vi.fn(()=>'stone');
    expect(await liveBlueprintDiff(design(Array(16).fill('stone'), 20), [0,0,0], read, ()=>read.mock.calls.length < 10)).toBeNull();
    expect(read.mock.calls.length).toBeLessThan(256);
    read.mockClear();
    expect(await liveBlueprintDiff(design(Array(129).fill('stone')), [0,0,0], read, ()=>true)).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });
});
