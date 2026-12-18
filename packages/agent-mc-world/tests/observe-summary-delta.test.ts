import { afterEach, describe, expect, it } from 'vitest';
import { Vec3 } from 'vec3';
import { methodHarness } from './method-harness.ts';
import { MINECRAFT_TOOL_DECLS } from '../core/world-declarations.ts';
import { compactToolSchema } from '../src/client/context-budget.ts';

const rigs: ReturnType<typeof methodHarness>[] = [];
afterEach(() => {
  for (const r of rigs.splice(0)) r.close();
});

function rig() {
  const r = methodHarness('1.21.1');
  rigs.push(r);
  return r;
}

describe('mc_observe summary and incremental delta cache', () => {
  it('returns compact summary on mode:"summary", reports unchanged on repeat, and emits delta on world change', async () => {
    const r = rig();
    const observe = r.world.tools().find(t => t.name === 'mc_observe')!;
    const ctx = { role: 'test', log: r.host.log };

    const first = await observe.handler({ mode: 'summary' }, ctx) as any;
    expect(first.failed).not.toBe(true);
    expect(first.data).toMatchObject({ mode: 'summary', detail: 'summary', changed: true });
    expect(first.data.cells).toBeUndefined();
    expect(first.data.summary).toMatchObject({ kind: 'voxels', format: 'visible' });
    expect(first.text.length).toBeLessThan(2000);
    const full = await observe.handler({ mode: 'summary', detail: 'full' }, ctx) as any;
    expect(full.data).toMatchObject({ kind: 'voxels', format: 'visible', blocks: expect.any(Array), palette: expect.any(Array) });

    const second = await observe.handler({ mode: 'summary' }, ctx) as any;
    expect(second.data).toMatchObject({ status: 'unchanged', mode: 'summary', changed: false });
    expect(second.data.delta).toBeUndefined();

    // Mutate a block within DEFAULT_VOXEL_BOUNDS and re-read summary.
    r.set(1, 64, 0, 'oak_log');
    const third = await observe.handler({ mode: 'summary' }, ctx) as any;
    expect(third.data).toMatchObject({ mode: 'summary', changed: true });
    expect(third.data.delta?.materials?.oak_log).toMatchObject({ before: 0, after: 1, delta: 1 });
  });

  it('defaults to compact voxel and ray reads and restores raw pages whenever requested', async () => {
    const r = rig();
    const observe = r.world.tools().find(t => t.name === 'mc_observe')!;
    const ctx = { role: 'test', log: r.host.log };

    // detail:"summary" omits raw cells array
    const sumOnly = await observe.handler({ mode: 'voxels', bounds: [-1, 0, -1, 1, 1, 1], detail: 'summary' }, ctx) as any;
    expect(sumOnly.data).toMatchObject({ mode: 'voxels', detail: 'summary' });
    expect(sumOnly.data.cells).toBeUndefined();

    const full1 = await observe.handler({ mode: 'voxels', bounds: [-1, 0, -1, 1, 1, 1], detail: 'full' }, ctx) as any;
    expect(Array.isArray(full1.data.cells)).toBe(true);
    expect(full1.data.cells.length).toBe(18);

    // Repeated identical read folds into compact unchanged receipt
    const repeat = await observe.handler({ mode: 'voxels', bounds: [-1, 0, -1, 1, 1, 1] }, ctx) as any;
    expect(repeat.data).toMatchObject({ status: 'unchanged', changed: false, detail: 'summary', mode: 'voxels' });
    expect(repeat.data.cells).toBeUndefined();
    expect(repeat.text.length).toBeLessThan(full1.text.length);

    // Explicit detail:"full" bypasses folding and returns full cells
    const forced = await observe.handler({ mode: 'voxels', bounds: [-1, 0, -1, 1, 1, 1], detail: 'full' }, ctx) as any;
    expect(forced.data.cells).toEqual(full1.data.cells);

    // Modifying a block invalidates the digest without re-expanding the arrays.
    r.set(0, 64, 1, 'cobblestone');
    const changed = await observe.handler({ mode: 'voxels', bounds: [-1, 0, -1, 1, 1, 1] }, ctx) as any;
    expect(changed.data.changed).toBe(true);
    expect(changed.data.cells).toBeUndefined();
    expect(changed.data.delta?.materials?.cobblestone?.delta).toBe(1);

    // Same repeat folding applies to rays
    r.bot.blockAt = (p: Vec3) => ({ name: p.y < 64 ? 'stone' : 'air', stateId: p.y < 64 ? 1 : 0, shapes: p.y < 64 ? [[0, 0, 0, 1, 1, 1]] : [], getProperties: () => ({}) }) as never;
    const rays1 = await observe.handler({ mode: 'rays', rays: [[0, 0, 12]] }, ctx) as any;
    expect(rays1.data).toMatchObject({ detail: 'summary', changed: true, summary: { checked: 1 } });
    expect(rays1.data.rays).toBeUndefined();
    const rays2 = await observe.handler({ mode: 'rays', rays: [[0, 0, 12]] }, ctx) as any;
    expect(rays2.data).toMatchObject({ status: 'unchanged', changed: false, mode: 'rays' });
    expect(rays2.data.rays).toBeUndefined();
    const raysFull = await observe.handler({ mode: 'rays', rays: [[0, 0, 12]], detail: 'full' }, ctx) as any;
    expect(raysFull.data.rays).toHaveLength(1);
  });

  it('summarizes visible near feet separately from a low dense page and preserves exact continuation', async () => {
    const r = rig(), observe = r.world.tools().find(t => t.name === 'mc_observe')!;
    const run = async (args: Record<string,unknown>) => await observe.handler(args,{role:'test',log:r.host.log}) as any;
    const box = {mode:'voxels', bounds:[-8,-8,-8,8,8,8]};
    const first = await run(box);
    const near = first.data.summary.nearFeet;
    expect(near.sampled).toBe(60);
    expect(near.stand).toContainEqual([1,64,0]);
    expect(near.stand).toContainEqual([0,64,-1]);
    expect(near.liquid).toEqual([]);
    expect(first.data.readout.remainingCount).toBe(4913 - 289);
    expect(first.text).toContain('不必翻页');
    const page = await run(first.data.next_safe_read);
    expect(page.data.summary.nearFeet).toBeUndefined();
    expect(page.data.readout.remainingCount).toBe(4913 - 2 * 289);
    expect(page.text).toContain('无需翻完');
    const full = await run({...box, detail:'full'});
    expect(full.data.coverage.readAttemptedCount).toBe(289);
    expect(full.data.cells).toHaveLength(289);
    expect(full.data.focus.columns).toEqual(near);
    expect(full.data.next_safe_read.cursor).toEqual(first.data.next_safe_read.cursor);
  });

  it('never promotes liquid, obstruction, hidden or out-of-bounds cells to standing samples', async () => {
    const r = rig(), observe = r.world.tools().find(t => t.name === 'mc_observe')!;
    const run = async (bounds:number[]) => await observe.handler({mode:'voxels',bounds},{role:'test',log:r.host.log}) as any;
    const b = [-5,-6,-5,5,5,5];
    const before = await run(b);
    r.set(1,64,0,'water');
    for(let y=64; y<67; ++y) for(let x=-2; x<=2; ++x) r.set(x,y,-1,'stone');
    const after = await run(b);
    expect(after.data.changed).toBe(true);
    const near = after.data.summary.nearFeet;
    expect(before.data.summary.nearFeet).not.toEqual(near);
    expect(near.stand).not.toContainEqual([1,64,0]);
    expect(near.liquid).toContainEqual([1,64,0]);
    expect(near.stand.every(([x,,z]:number[]) => Math.abs(x)<=5 && z>=0)).toBe(true);
    const small = await run([-2,-1,-2,2,2,2]);
    expect(small.data.summary.nearFeet).toBeUndefined();
    const high = await run([-8,2,-8,8,8,8]);
    expect(high.data.summary.nearFeet).toBeUndefined();
  });

  it('retains continuation and does not reuse a digest across connection generations', async () => {
    const r = rig(), observe = r.world.tools().find(t => t.name === 'mc_observe')!;
    const ctx = { role: 'test', log: r.host.log };
    const request = { mode: 'voxels', bounds: [-10, 0, -10, 10, 4, 10] };
    const first = await observe.handler(request, ctx) as any;
    expect(first.data).toMatchObject({ detail: 'summary', status: 'partial', changed: true });
    expect(first.data.cells).toBeUndefined();
    expect(first.data.next_safe_read.cursor).toEqual(expect.any(String));
    const repeated = await observe.handler(request, ctx) as any;
    expect(repeated.data).toMatchObject({ status: 'unchanged', changed: false });
    expect(repeated.data.next_safe_read).toEqual(first.data.next_safe_read);
    expect(repeated.meta.observation).toEqual(repeated.data.readout);
    expect(repeated.data.readout.revision).toMatch(/^[a-f0-9]{64}$/);
    expect(repeated.text).not.toContain('"revision":');
    const third = await observe.handler(request, ctx) as any;
    expect(JSON.parse(third.text).next_safe_read).toEqual(first.data.next_safe_read);
    expect(third.text).not.toContain('勿反复扫描');
    const next = await observe.handler({ ...JSON.parse(third.text).next_safe_read, detail: 'full' }, ctx) as any;
    expect(next.data.cells.length).toBeGreaterThan(0);
    expect(next.data.query_anchor).toEqual(first.data.query_anchor);
    Reflect.set(r.world, 'connectionGeneration', 1);
    const newConnection = await observe.handler(request, ctx) as any;
    expect(newConnection.data).toMatchObject({ detail: 'summary', changed: true });
    expect(newConnection.data.since).toBeUndefined();
  });

  it('omits collapsed array item prose description when compactToolSchema signatureChars is 0', () => {
    const mcDo = MINECRAFT_TOOL_DECLS.find(t => t.name === 'mc_do')!;
    const { schema } = compactToolSchema(mcDo, mcDo.parameters, {
      descriptionChars: 180,
      parameterChars: 0,
      collapseProperties: 24,
      nestedCollapseProperties: 8,
      signatureChars: 0,
    });
    const steps = (schema as { properties: { steps: { description?: unknown } } }).properties.steps;
    expect(steps.description).toBeUndefined();
    expect(schema).toMatchObject({properties:{lessonRef:{type:'string'}},required:['steps']});
  });
});
