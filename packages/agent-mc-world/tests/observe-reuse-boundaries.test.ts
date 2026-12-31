import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { Vec3 } from 'vec3';
import { MINECRAFT_DEFAULTS } from '../core/config.ts';
import { buildObserveHistoryEntry, findReusableObservation } from '../core/observe-reuse.ts';
import { MinecraftWorld } from '../core/world.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { methodHarness } from './method-harness.ts';

it('breaks nearby summary reuse when exits, structures, entities, coverage or requested range change', () => {
  const sample = (changes: {
    anchor?: [number, number, number]; bounds?: number[]; exit?: string;
    entityId?: number; block?: string; blockAtX?: number; unloaded?: number;
  } = {}) => buildObserveHistoryEntry({
    mode: 'voxels', anchor: changes.anchor ?? [0, 64, 0], observedAt: '2026-01-01T00:00:00Z', observedAtMs: 1_000,
    footing: { kind: 'support', block: 'stone', grounded: true },
    summary: { openExits: [changes.exit ?? 'east'], materials: [{ name: 'stone', cells: 8 }] },
    data: {
      kind: 'voxels', format: 'visible', requested_bounds: changes.bounds ?? [-2, 63, -2, 2, 65, 2],
      focus: { entities: [{ id: changes.entityId ?? 3, name: 'zombie', distance: 2 }] },
      coverage: { unloadedCount: changes.unloaded ?? 0, omittedDetailCount: 0, remainingCount: 0 },
      blocks: [[changes.blockAtX ?? 0, 64, 1, 0]], palette: [{ name: changes.block ?? 'stone', stateId: 1 }],
    },
  })!;

  const previous = sample();
  const reuse = (current: ReturnType<typeof sample>) =>
    findReusableObservation([previous], current, { nowMs: 1_500, movingTask: true });
  expect(reuse(sample({ bounds: [-1, 63, -2, 3, 65, 2], anchor: [1, 64, 0] }))).not.toBeNull();
  expect(reuse(sample({ bounds: [11, 63, -2, 15, 65, 2], anchor: [13, 64, 0] }))).toBeNull();
  expect(reuse(sample({ exit: 'west' }))).toBeNull();
  expect(reuse(sample({ block: 'powder_snow' }))).toBeNull();
  expect(reuse(sample({ blockAtX: 1 }))).toBeNull();
  expect(reuse(sample({ entityId: 4 }))).toBeNull();
  expect(reuse(sample({ unloaded: 1 }))).toBeNull();
  expect(findReusableObservation([previous, sample({ exit: 'west' })], sample(), { nowMs: 1_500, movingTask: true })).toBeNull();
});

it('returns current sites, rays and dense scans, and retains the current cursor and frame on visible reuse', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-observe-reuse-boundaries-'));
  const world = new MinecraftWorld({ cfg: structuredClone(MINECRAFT_DEFAULTS), dataDir: dir });
  const r = methodHarness('1.21.1', () => world);
  try {
    installWorldIdentity(r.bot);
    r.bot._client.emit('login', { worldName: 'minecraft:overworld' });
    const observe = world.tools().find(t => t.name === 'mc_observe')!;
    const run = (args: Record<string, unknown>) => observe.handler(args, { role: 'test', log: r.host.log }) as Promise<{
      text: string; data: Record<string, unknown>; meta: { observation: unknown };
    }>;

    const sites = { mode: 'sites', sites: [[0, 64, 1]] };
    const firstSite = await run(sites);
    r.set(0, 64, 1, 'oak_planks');
    const changedSite = await run(sites);
    expect(changedSite.data.status).not.toBe('reused');
    expect(changedSite.meta.observation).not.toEqual(firstSite.meta.observation);
    expect(JSON.parse(changedSite.text).summary.sites).toEqual([expect.objectContaining({ target: 'oak_planks' })]);
    r.set(0, 64, 1, 'air');

    await run({ mode: 'rays', rays: [[0, 0, 2]] });
    const longRay = await run({ mode: 'rays', rays: [[0, 0, 4]] });
    expect(longRay.data.status).not.toBe('reused');
    expect(JSON.parse(longRay.text).summary.furthestClear.range).toBe(4);

    const dense = { mode: 'voxels', format: 'dense', bounds: [-1, -1, -1, 1, 2, 1] };
    await run(dense);
    r.bot.entity.yaw = 0.1;
    expect((await run(dense)).data.status).not.toBe('reused');

    const wide = { mode: 'voxels', format: 'visible', bounds: [-10, -1, -10, 10, 4, 10] };
    const initial = await run(wide);
    expect(initial.data.next_safe_read).toBeDefined();
    r.bot.entity.position = new Vec3(0.6, 64, 0.5);
    const reused = await run(wide);
    expect(reused.data.status).toBe('reused');
    expect(reused.data.next_safe_read).toBeDefined();
    expect(JSON.parse(reused.text).next_safe_read).toEqual(reused.data.next_safe_read);
    expect(reused.data.frame).toMatchObject({ position: [0.6, 64, 0.5] });
    expect(reused.meta.observation).toEqual(reused.data.readout);
    expect((await run(reused.data.next_safe_read as Record<string, unknown>)).data.status).not.toBe('reused');
  } finally {
    r.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

import {presentedRaySummary} from '../core/observe-reuse.ts';

it('keeps clear tilted beams out of the walking bearings without changing the native scan',()=>{
  const summary={checked:4,clearRays:3,unknownRays:1,clearBearings:['north','east','south'],
    furthestClear:{worldBearing:'east',range:64}};
  const rays=[{first:'clear',direction:[0,0,-1],worldBearing:'north',range:7},
    {first:'clear',direction:[.707,.707,0],worldBearing:'east',range:64,pitchDeg:0},
    {first:'clear',direction:[0,-.3,.95],worldBearing:'south',range:12},
    {first:'unknown',direction:[1,0,0],worldBearing:'east',range:32}];
  const data={rays},before=structuredClone({summary,data});
  expect(presentedRaySummary(summary,data)).toMatchObject({clearRays:3,clearBearings:['north'],
    unknownRays:1,tiltedClear:{up:1,down:1},furthestClear:{worldBearing:'north',range:7}});
  expect({summary,data}).toEqual(before);
  const vertical=presentedRaySummary({clearRays:1,furthestClear:{worldBearing:null,range:8}},{rays:[
    {first:'clear',direction:[0,1,0],worldBearing:null,range:8}]});
  expect(vertical).not.toHaveProperty('furthestClear');
  expect(vertical.tiltedClear).toEqual({up:1});
});
