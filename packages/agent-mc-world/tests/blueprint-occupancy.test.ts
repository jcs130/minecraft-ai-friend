import { mkdtempSync, readFileSync, writeFileSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { BlueprintBook } from '../core/blueprint-book.ts';
import { acceptBlueprint, diffBlueprint } from '../core/blueprint-plan.ts';
import { Executor } from '../core/executor.ts';
import type { BlueprintDesk } from '../core/skill-context.ts';
import { skillBuildBlueprint } from '../core/skills-build.ts';
import { nullLogger } from '../core/support/runtime.mjs';

const lower = 'minecraft:oak_door[half=lower,facing=south,hinge=left,open=false,powered=false]';
const upper = lower.replace('half=lower', 'half=upper');
const wall = 'minecraft:cobblestone_wall';
const shape = (companion: string | null, count = 1) => ({
  key: 'test-camp',
  site_mode: 'retrofit',
  size_xyz: [count, companion === null ? 2 : 3, 1],
  axis_order: 'YZX',
  palette: ['minecraft:stone', lower, companion ?? 'minecraft:structure_void'],
  layers: companion === null
    ? [[Array(count).fill(0)], [Array(count).fill(1)]]
    : [[Array(count).fill(0)], [Array(count).fill(1)], [Array(count).fill(2)]],
});

it.each([wall, 'minecraft:air', lower])('rejects a door that would overwrite %s in its upper cell', state => {
  const accepted = acceptBlueprint(shape(state, 13));
  expect(accepted.ok).toBe(false);
  const conflicts = accepted.failures.filter(failure => failure.reason.includes('伴随格'));
  expect(conflicts).toHaveLength(13);
  expect(conflicts[12]).toMatchObject({
    path: 'layers[2][0][12]',
    reason: expect.stringContaining('会占用这个伴随格'),
  });
});

it('keeps a legitimate door pair and permits unspecified/outside companion cells', () => {
  const paired = acceptBlueprint(shape(upper));
  expect(paired.ok).toBe(true);
  expect(paired.plan?.checks).toHaveLength(1);
  expect(acceptBlueprint(shape('minecraft:structure_void')).ok).toBe(true);
  expect(acceptBlueprint(shape(null)).ok).toBe(true);
});

it('rejects a bed whose head would occupy another explicit target', () => {
  const accepted = acceptBlueprint({
    ...shape(null, 2),
    palette: ['minecraft:stone', 'minecraft:white_bed[facing=east,occupied=false,part=foot]'],
    layers: [[[0, 0]], [[1, 0]]],
  });
  expect(accepted).toMatchObject({
    ok: false,
    failures: [expect.objectContaining({ path: 'layers[1][0][1]', reason: expect.stringContaining('white_bed') })],
  });
});

it('restores a previous conflicting design and refuses the whole construction request before effects', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'blueprint-companion-'));
  const cache = join(dir, 'blueprints.json');
  try {
    const old = new BlueprintBook(cache);
    const accepted = acceptBlueprint(shape(wall), { restoreCached: true });
    const stored = old.save({ key: 'test-camp', name: 'Test' }, {
      blueprint: accepted.blueprint!, plan: accepted.plan!, metrics: accepted.metrics!,
    });
    old.bind(stored.key, [10, 64, 12], 1);
    old.progress(stored.key, 2);
    const bytes = readFileSync(cache, 'utf8');
    const loaded = new BlueprintBook(cache);
    const design = loaded.get(stored.key)!;
    expect(design).toMatchObject({ versionId: stored.versionId, contentHash: stored.contentHash, restored: true });
    expect(loaded.binding(stored.key)).toMatchObject({ anchor: [10, 64, 12], cursor: 2 });

    const desk: BlueprintDesk = {
      get: () => ({ ...design, anchor: [10, 64, 12], cursor: 2 }),
      keys: () => [stored.key], activeKey: () => stored.key, stored: () => ({}),
      bind: vi.fn(), progress: vi.fn(), survey: vi.fn(), observeRemaining: vi.fn(),
    };
    const blockAt = vi.fn();
    const nextId = vi.fn(() => 1);
    const beforeEnqueue = vi.fn();
    const executor = new Executor({
      getBot: () => null, blueprints: () => desk, log: nullLogger(), nextId, report: vi.fn(),
    });
    try {
      const build = { skill: 'build', blueprint: stored.key, confirm: true } as const;
      const rejection = executor.submitDetailed(
        [{ skill: 'excavate', shape: 'box', anchors: [[10, 64, 12], [12, 65, 14]] }, build], 'now',
        undefined, beforeEnqueue,
      );
      expect(rejection).toMatchObject({
        accepted: false, rejection: { rule: 'blueprint.companion-conflict' },
        receipt: expect.stringContaining('layers[2][0][0]'),
      });
      expect(nextId).not.toHaveBeenCalled();
      expect(beforeEnqueue).not.toHaveBeenCalled();
      await expect(skillBuildBlueprint({ blockAt } as never, { ...build, skipConflicts: true }, {
        blueprints: () => desk,
      } as never)).rejects.toThrow('伴随格冲突');
      expect(blockAt).not.toHaveBeenCalled();
      expect(desk.bind).not.toHaveBeenCalled();
      expect(desk.observeRemaining).not.toHaveBeenCalled();
      expect(readFileSync(cache, 'utf8')).toBe(bytes);
    } finally {
      executor.shutdown();
    }
  } finally {
    rmSync(cache, { force: true });
    rmdirSync(dir);
  }
});

it('surveys a door upper cell while the lower cell is still missing', () => {
  const accepted = acceptBlueprint(shape(upper));
  expect(accepted.ok).toBe(true);
  const diff = diffBlueprint(accepted.blueprint!, accepted.plan!, [100, 64, 100], (_x, y) => {
    if (y === 64) return 'stone';
    return y === 66 ? 'cobblestone_wall' : 'air';
  });
  expect(diff).toMatchObject({ matched: 1, missing: 1, cursor: 1, conflictCounts: { 'wrong-block': 1 } });
  expect(diff.conflicts).toEqual([{
    pos: [100, 66, 100], local: [0, 2, 0], expect: 'minecraft:oak_door',
    actual: 'minecraft:cobblestone_wall', kind: 'wrong-block',
  }]);
  const unloaded = diffBlueprint(accepted.blueprint!, accepted.plan!, [100, 64, 100], (_x, y) =>
    y === 64 ? 'stone' : y === 66 ? null : 'air');
  expect(unloaded.unknown).toBe(1);
});

it('migrates only bound v3 projects and keeps equal names separate across realms, overwrites, unloads and restarts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'blueprint-world-'));
  const file = join(dir, 'blueprints.json');
  const a = JSON.stringify(['a', ['vanilla-world', 'minecraft:overworld']]);
  const b = JSON.stringify(['a', ['vanilla-world', 'minecraft:second']]);
  const c = JSON.stringify(['b', ['vanilla-world', 'minecraft:overworld']]);
  try {
    const accepted = acceptBlueprint(shape(wall), { restoreCached: true });
    const design = { blueprint: accepted.blueprint!, plan: accepted.plan!, metrics: accepted.metrics! };
    const label = { key: 'hut', name: 'A' };
    const first = new BlueprintBook(file);
    first.useRealm(a);
    const original = first.save(label, design);
    first.bind('hut', [3,4,5]);
    first.progress('hut', 1);
    const snapshot = JSON.parse(readFileSync(file, 'utf8'));
    const legacy = Object.values(snapshot.projects)[0] as any[];
    writeFileSync(file, JSON.stringify({version:3, designs:[...legacy,{...legacy[0],key:'unbound'}], sites:snapshot.sites}));
    const next = new BlueprintBook(file);
    next.useRealm(a); expect(next.keys()).toEqual(['hut']);
    expect(next.get('hut')?.versionId).toBe(original.versionId);
    for (const realm of [b,c]) {
      next.useRealm(realm); expect(next.keys()).toEqual([]);
      expect(next.hasBinding('hut')).toBe(false);
      next.save({ ...label, name:realm }, design);
      next.bind('hut', [8,9,10]);
    }
    next.unload('hut');
    const last = new BlueprintBook(file);
    last.useRealm(a);
    expect(last.get('hut')?.versionId).toBe(original.versionId);
    expect(last.binding('hut')).toMatchObject({anchor:[3,4,5],cursor:1});
    last.useRealm(b);expect(last.get('hut')?.name).toBe(b);
    last.useRealm(c);expect(last.keys()).toEqual([]);
  } finally { rmSync(dir, {recursive:true,force:true}); }
});
