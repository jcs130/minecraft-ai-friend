import { describe, expect, it, vi } from 'vitest';
import { acceptBlueprint } from '../core/blueprint-plan.ts';
import { BlueprintBook } from '../core/blueprint-book.ts';
import { MINECRAFT_TOOL_DECLS, MinecraftWorld } from '../core/world.ts';
import { MINECRAFT_CLIENT_DEFAULTS } from '../src/client/index.ts';
import { prepareBlueprintPatch, readBlueprintCellStates, type BlueprintCellEdit } from '../src/extension.ts';

const structureVoid = 'minecraft:structure_void';
const stone = 'minecraft:cobblestone';
const lower = 'minecraft:oak_door[facing=south,half=lower,hinge=left,open=false,powered=false]';
const upper = 'minecraft:oak_door[facing=south,half=upper,hinge=left,open=false,powered=false]';
const submission = {
  key: 'castle', site_mode: 'retrofit', size_xyz: [2, 3, 1], axis_order: 'YZX',
  palette: [structureVoid, stone, lower],
  layers: [[[1, 0]], [[2, 0]], [[1, 0]]],
};

describe('blueprint cell patches', () => {
  const restored = acceptBlueprint(submission, { restoreCached: true });
  const base = restored.blueprint!;
  const fixed: BlueprintCellEdit = { at: [0, 2, 0], from: stone, to: upper };

  it('repairs a legacy door companion, leaving other cells and clear intents untouched', () => {
    expect(restored.plan!.companionConflicts).toHaveLength(1);
    const result = prepareBlueprintPatch(base, [fixed]);
    expect(result).toMatchObject({
      ok: true, changedCells: 1,
      blueprint: { site_mode: 'retrofit', size_xyz: [2, 3, 1], layers: [
        [[stone, structureVoid]], [[lower, structureVoid]], [[upper, structureVoid]],
      ] },
    });
    expect(base.layers[2][0][0]).toBe(stone);
    expect(result.ok && result.plan.companionConflicts).toBeUndefined();
  });

  it('requires exact base state, rejects out-of-range and duplicate edits, and recompiles the full design', () => {
    expect(prepareBlueprintPatch(base, [{ ...fixed, at: [2, 2, 0] }]))
      .toMatchObject({ ok: false, error: expect.stringContaining('图内') });
    expect(prepareBlueprintPatch(base, [{ ...fixed, from: structureVoid }]))
      .toMatchObject({ ok: false, error: expect.stringContaining('与 from 不一致') });
    expect(prepareBlueprintPatch(base, [fixed, fixed]))
      .toMatchObject({ ok: false, error: expect.stringContaining('同一个') });
    expect(prepareBlueprintPatch(base, [{ ...fixed, to: stone }]))
      .toMatchObject({ ok: false, error: expect.stringContaining('没有改变') });
    expect(prepareBlueprintPatch(base, [{ ...fixed, to: 'minecraft:oak_door[half=upper]' }]))
      .toMatchObject({ ok: false, error: expect.stringContaining('完整方块属性') });
    expect(prepareBlueprintPatch(base, [{ ...fixed, to: 'minecraft:stone' }]))
      .toMatchObject({ ok: false, error: expect.stringContaining('伴随格') });
  });

  it('reads exact local states within a bounded request', () => {
    expect(readBlueprintCellStates(base, [[0, 1, 0], [1, 2, 0]])).toEqual({
      ok: true, cells: [{ at: [0, 1, 0], state: lower }, { at: [1, 2, 0], state: structureVoid }],
    });
    expect(readBlueprintCellStates(base, [[0, 1, 1]])).toHaveProperty('error');
    expect(readBlueprintCellStates(base, Array(25).fill([0, 0, 0]))).toHaveProperty('error');
  });

  it('uses the ordinary tool, protects the current version until accept, and keeps the anchor for resurvey', async () => {
    const world = new MinecraftWorld({ cfg: structuredClone(MINECRAFT_CLIENT_DEFAULTS) });
    await world.tools().find(entry => entry.name === 'mc_blueprint')!.handler({}, { role: 'test' });
    const book = (world as unknown as { blueprints: BlueprintBook }).blueprints;
    const design = book.save({ key: 'castle', name: 'Castle' }, {
      blueprint: base, plan: restored.plan!, metrics: restored.metrics!,
    });
    const tool = world.tools().find(entry => entry.name === 'mc_blueprint')!;
    const call = async (args: Record<string, unknown>) => {
      const result = await tool.handler(args, { role: 'test' });
      return typeof result === 'string' ? { text: result, meta: undefined, failed: false } : result;
    };

    await call({});
    book.bind('castle', [10, 64, 20]);
    book.progress('castle', 1);
    const summary = await call({ inspect: { key: 'castle' } });
    expect(summary.failed).not.toBe(true);
    expect(summary.meta).toMatchObject({ blueprintSummary: {
      key: 'castle', contentHash: design.contentHash, anchor: [10, 64, 20], cursor: 1,
    } });
    const read = await call({ inspect: { key: 'castle', cells: [[0, 2, 0]] } });
    expect(read.meta).toMatchObject({ blueprintCells: {
      contentHash: design.contentHash, anchor: [10, 64, 20], cells: [{ at: [0, 2, 0], state: stone }],
    } });
    const patch = await call({ patch: { key: 'castle', base_content_hash: design.contentHash, edits: [fixed] } });
    const draft = (patch.meta as { blueprintPatch: { versionId: string; contentHash: string } }).blueprintPatch;
    expect(patch.meta).toMatchObject({ blueprintPatch: { changedCells: 1, clearBefore: 0, clearAfter: 0 } });
    expect(book.get('castle')).toBe(design);
    expect(book.binding('castle')?.cursor).toBe(1);

    const accept = { accept: { key: 'castle', version_id: draft.versionId, content_hash: draft.contentHash } };
    const isBuildingBlueprint = vi.fn(() => true);
    Object.assign(world, { executor: { isBuildingBlueprint } });
    expect(await call(accept)).toMatchObject({ failed: true, text: expect.stringContaining('正在放置方块') });
    isBuildingBlueprint.mockReturnValue(false);
    expect(await call(accept)).toMatchObject({ text: expect.stringContaining('锚点已保留') });
    expect(book.binding('castle')).toMatchObject({ anchor: [10, 64, 20], cursor: 0, startedAt: null, survey: null, protectExisting: true });
    expect(book.get('castle')?.contentHash).toBe(draft.contentHash);
    expect(await call(accept)).toMatchObject({ text: expect.stringContaining('已经是当前可执行版本') });
    expect(await call({ patch: { key: 'castle', base_content_hash: design.contentHash, edits: [fixed] } }))
      .toMatchObject({ failed: true });
    const decl = MINECRAFT_TOOL_DECLS.find(entry => entry.name === 'mc_blueprint')!;
    expect(decl.readOnlyCall?.({ inspect: {} })).toBe(true);
    expect(decl.readOnlyCall?.({ patch: {} })).toBe(false);
  });

  it('refuses to accept a patch if the base version was replaced by a new save with the same contents', async () => {
    const world = new MinecraftWorld({ cfg: structuredClone(MINECRAFT_CLIENT_DEFAULTS) });
    await world.tools().find(entry => entry.name === 'mc_blueprint')!.handler({}, { role: 'test' });
    const book = (world as unknown as { blueprints: BlueprintBook }).blueprints;
    const label = { key: 'castle', name: 'Castle' };
    const content = { blueprint: base, plan: restored.plan!, metrics: restored.metrics! };
    const design = book.save(label, content);
    const tool = world.tools().find(entry => entry.name === 'mc_blueprint')!;
    const patch = await tool.handler({ patch: {
      key: 'castle', base_content_hash: design.contentHash, edits: [fixed],
    } }, { role: 'test' });
    if (typeof patch === 'string') throw new Error(patch);
    const draft = (patch.meta as { blueprintPatch: { versionId: string; contentHash: string } }).blueprintPatch;
    const replacement = book.save(label, content);
    expect(replacement.contentHash).toBe(design.contentHash);
    const stale = await tool.handler({ accept: {
      key: 'castle', version_id: draft.versionId, content_hash: draft.contentHash,
    } }, { role: 'test' });
    expect(stale).toMatchObject({ failed: true, text: expect.stringContaining('原图版本已变化') });
    expect(book.get('castle')).toBe(replacement);
  });

  it('stages replacements only for a site in its own realm', async () => {
    const world = new MinecraftWorld({ cfg: structuredClone(MINECRAFT_CLIENT_DEFAULTS) });
    await world.tools().find(entry => entry.name === 'mc_blueprint')!.handler({}, { role: 'test' });
    const book = (world as unknown as { blueprints: BlueprintBook }).blueprints;
    const tool = world.tools().find(entry => entry.name === 'mc_blueprint')!;
    const initial = {
      key: 'castle', site_mode: 'retrofit', size_xyz: [2, 1, 1], axis_order: 'YZX',
      palette: [structureVoid, stone, 'minecraft:air'], layers: [[[0, 1]]],
    };
    const call = async (args: Record<string, unknown>) => {
      const result = await tool.handler(args, { role: 'test' });
      return typeof result === 'string' ? { text: result, meta: undefined, failed: false } : result;
    };
    await call({ save: initial });
    const version = book.get('castle')!;
    book.bind('castle', [20, 80, 12]);
    book.progress('castle', 1);
    expect(await call({ save: initial })).toMatchObject({ text: expect.stringContaining('进度已保留') });
    const result = await call({ save: { ...initial, layers: [[[2, 1]]] } });
    expect(result.meta).toMatchObject({ blueprintReplacement: {
      clearBefore: 0, clearAfter: 1, preserveAnchors: true, baseContentHash: version.contentHash,
    } });
    expect(book.get('castle')).toBe(version);
    expect(book.binding('castle')?.cursor).toBe(1);
    const draft = (result.meta as { blueprintReplacement: { versionId: string; contentHash: string } }).blueprintReplacement;
    expect(await call({ accept: { key: 'castle', version_id: draft.versionId, content_hash: draft.contentHash } }))
      .toMatchObject({ text: expect.stringContaining('原工地锚点已保留') });
    expect(book.binding('castle')).toMatchObject({ anchor: [20, 80, 12], cursor: 0, startedAt: null, survey: null });
  });
});
