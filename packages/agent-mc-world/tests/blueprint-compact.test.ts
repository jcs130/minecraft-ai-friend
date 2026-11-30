import { describe, expect, it } from 'vitest';
import { acceptBlueprint } from '../core/blueprint-plan.ts';
import { BLUEPRINT_SUBMIT_TOOL, decodeBlueprintSubmission } from '../src/extension.ts';

const floor = Array<string>(15).fill('1'.repeat(21)).join('/');
const empty = Array<string>(15).fill('0'.repeat(21)).join('/');
const plan = {
  key: 'castle', job_id: 'bpj_test', site_mode: 'new', size_xyz: [21, 13, 15],
  palette: ['minecraft:structure_void', 'minecraft:cobblestone'],
  layers: [floor, ...Array<string>(12).fill(empty)],
};

describe('compact blueprint submission', () => {
  it('exports the flat schema used by connected hosts', () => {
    expect(BLUEPRINT_SUBMIT_TOOL.name).toBe('mc_blueprint_submit');
    expect(BLUEPRINT_SUBMIT_TOOL.parameters.properties.layers.items).toEqual({ type: 'string' });
    expect(BLUEPRINT_SUBMIT_TOOL.parameters.required).toContain('job_id');
  });

  it('decodes and compiles a 4,095-cell plan without guessing geometry', () => {
    const decoded = decodeBlueprintSubmission(plan);
    if ('error' in decoded) throw new Error(decoded.error);
    const accepted = acceptBlueprint(decoded.submission);
    expect(accepted.failures).toEqual([]);
    expect(accepted.metrics?.totalCells).toBe(4095);
    expect(accepted.plan?.placeCells).toBe(315);
  });

  it('decodes multi-character palette vocabulary by assigning one glyph per cell', () => {
    const palette = Array<string>(11).fill('minecraft:cobblestone');
    const result = decodeBlueprintSubmission({ ...plan, size_xyz: [2, 1, 1], palette, layers: ['a9'] });
    expect(result).toMatchObject({ submission: { layers: [[[10, 9]]] } });
  });

  it('reports exact malformed rows, out-of-palette cells and oversized designs', () => {
    expect(decodeBlueprintSubmission({ ...plan, size_xyz: [21, 14, 15] }))
      .toMatchObject({ error: expect.stringContaining('超过 4096 格') });
    expect(decodeBlueprintSubmission({ ...plan, layers: [['1'], ...plan.layers.slice(1)] }))
      .toEqual({ error: 'layers[0] 应是用 / 分行的字符串' });
    expect(decodeBlueprintSubmission({ ...plan, layers: [`a${floor.slice(1)}`, ...plan.layers.slice(1)] }))
      .toMatchObject({ error: expect.stringContaining('layers[0] 第 1 行第 1 格字符 "a" 不在 palette') });
    expect(decodeBlueprintSubmission({ ...plan, size_xyz: [2, 1, 2], layers: ['0/001'] }))
      .toMatchObject({ error: expect.stringContaining('layers[0] 第 1 行应宽 2 格，实际 1 格') });
  });
});
