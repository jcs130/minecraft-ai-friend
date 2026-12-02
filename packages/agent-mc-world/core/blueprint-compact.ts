import { AXIS_ORDER, type SizeXYZ } from './blueprint.ts';
import { BLUEPRINT_OP_NAMES, compileBlueprintOps, MAX_DSL_BLEND, MAX_DSL_OPS, MAX_DSL_VOLUME } from './blueprint-dsl.ts';
import type { ToolDef } from '../src/contracts/host.ts';

const PALETTE_GLYPHS = '0123456789abcdefghijklmnopqrstuvwxyz';
const LOCAL_COORDINATES = { type: 'array', items: { type: 'integer', minimum: 0 }, minItems: 3, maxItems: 3 };
const BLOCK_STATE = { type: 'string', maxLength: 512 };
const FACING = { type: 'string', enum: ['north', 'south', 'west', 'east'] };

export const BLUEPRINT_SUBMIT_TOOL = {
  name: 'mc_blueprint_submit',
  tags: ['write'],
  description: 'Submit the current design job as one compact blueprint, either via declarative ops (preferred for buildings) or raw palette+layers. Saves the design only; does not build.',
  parameters: {
    type: 'object',
    properties: {
      key: { type: 'string' },
      job_id: { type: 'string', description: 'Copy the current design job ID exactly.' },
      site_mode: { type: 'string', enum: ['new', 'retrofit'] },
      size_xyz: { type: 'array', items: { type: 'integer', minimum: 1 }, minItems: 3, maxItems: 3 },
      fill_default: { type: 'string', enum: ['air', 'structure_void'], description: 'Ops background: new defaults to air, retrofit to structure_void.' },
      ops: {
        type: 'array', minItems: 1, maxItems: MAX_DSL_OPS,
        description: 'Local [x,y,z], inclusive from/to. Example: {op:"fill",from:[0,0,0],to:[4,0,4],block:"stone"}. Excludes palette and layers.',
        items: {
          type: 'object',
          description: 'set(at,block); fill/walls(from,to,block or blend); frame(from,to,pillar); gable_roof(from,to,axis,stair); hip_roof(from,to,stair); window/door(at,facing); staircase(from,facing,height,block).',
          required: ['op'],
          additionalProperties: false,
          properties: {
            op: { type: 'string', enum: BLUEPRINT_OP_NAMES },
            from: LOCAL_COORDINATES, to: LOCAL_COORDINATES, at: LOCAL_COORDINATES,
            block: BLOCK_STATE, corners: BLOCK_STATE, pillar: BLOCK_STATE,
            beam_x: BLOCK_STATE, beam_z: BLOCK_STATE,
            axis: { type: 'string', enum: ['x', 'z'], description: 'Gable ridge direction.' },
            stair: BLOCK_STATE, trim_stair: BLOCK_STATE, slab: BLOCK_STATE, gable_fill: BLOCK_STATE,
            facing: FACING, width: { type: 'integer', minimum: 1, maximum: 5 },
            height: { type: 'integer', minimum: 1, maximum: 64, description: 'Window 1–3; staircase 1–64.' },
            pane: BLOCK_STATE, sill: BLOCK_STATE, shutter: BLOCK_STATE,
            hinge: { type: 'string', enum: ['left', 'right'] },
            clear_front_back: { type: 'boolean' },
            clear_headroom: { type: 'boolean' },
            support: { ...BLOCK_STATE, description: 'Staircase underbody material.' },
            blend: {
              type: 'array', minItems: 1, maxItems: MAX_DSL_BLEND,
              items: {
                type: 'object', required: ['block'], additionalProperties: false,
                properties: { block: BLOCK_STATE, weight: { type: 'number', exclusiveMinimum: 0 } },
              },
            },
          },
        },
      },
      palette: {
        type: 'array', items: { type: 'string' }, minItems: 1, maxItems: PALETTE_GLYPHS.length,
        description: 'Java block states in glyph order 0..9, then a..z (required only when using layers). Use minecraft:structure_void for untouched cells.',
      },
      layers: {
        type: 'array', items: { type: 'string' }, minItems: 1,
        description: 'One string per Y layer, with Z rows separated by / and exactly X palette glyphs per row. Example for 2×1×2: ["01/10"].',
      },
    },
    required: ['key', 'job_id', 'site_mode', 'size_xyz'],
    additionalProperties: false,
  },
} satisfies Omit<ToolDef, 'handler'>;

/** Decode model-authored ops or compact glyph rows before handing them to the ordinary blueprint validator. */
export function decodeBlueprintSubmission(
  args: Record<string, unknown>,
): { submission: Record<string, unknown> } | { error: string } {
  if (args.ops !== undefined && (args.layers !== undefined || args.palette !== undefined)) {
    return { error: 'ops 与 palette + layers 二选一，不要同时提交' };
  }
  if (args.ops !== undefined) {
    return compileBlueprintOps(args);
  }
  const { size_xyz: rawSize, palette, layers, site_mode: siteMode } = args;
  if (siteMode !== 'new' && siteMode !== 'retrofit') return { error: 'site_mode 要填 new 或 retrofit' };
  if (!Array.isArray(rawSize) || rawSize.length !== 3) return { error: 'size_xyz 要填 [X,Y,Z] 三个正整数' };
  for (const value of rawSize) {
    if (!Number.isSafeInteger(value) || value < 1) return { error: 'size_xyz 要填 [X,Y,Z] 三个正整数' };
  }
  const [sizeX, sizeY, sizeZ] = rawSize as SizeXYZ;
  if (sizeX * sizeY * sizeZ > MAX_DSL_VOLUME) {
    return { error: `蓝图范围超过 ${MAX_DSL_VOLUME} 格，请拆成可分别预演的模块` };
  }
  if (!Array.isArray(palette) || palette.length === 0 || palette.length > PALETTE_GLYPHS.length) {
    return { error: `palette 要有 1..${PALETTE_GLYPHS.length} 个方块状态` };
  }
  if (!Array.isArray(layers) || layers.length !== sizeY) return { error: `layers 需要 ${sizeY} 个字符串，每个是一层` };
  const dense: number[][][] = [];
  const layerLength = sizeX * sizeZ + sizeZ - 1;
  for (const [y, layer] of layers.entries()) {
    if (typeof layer !== 'string') return { error: `layers[${y}] 应是用 / 分行的字符串` };
    if (layer.length !== layerLength) {
      return { error: `layers[${y}] 需要 ${sizeZ} 行，每行 ${sizeX} 个字符，用 / 分行（共 ${layerLength} 个字符）` };
    }
    const rows = layer.split('/');
    if (rows.length !== sizeZ) return { error: `layers[${y}] 应有 ${sizeZ} 行，实际 ${rows.length} 行` };
    const decoded: number[][] = [];
    for (const [z, row] of rows.entries()) {
      if (row.length !== sizeX) return { error: `layers[${y}] 第 ${z + 1} 行应宽 ${sizeX} 格，实际 ${row.length} 格` };
      const cells: number[] = [];
      for (const [x, glyph] of [...row].entries()) {
        const index = PALETTE_GLYPHS.indexOf(glyph);
        if (index < 0 || index >= palette.length) {
          return { error: `layers[${y}] 第 ${z + 1} 行第 ${x + 1} 格字符 ${JSON.stringify(glyph)} 不在 palette；有效字符 ${PALETTE_GLYPHS.slice(0, palette.length)}` };
        }
        cells.push(index);
      }
      decoded.push(cells);
    }
    dense.push(decoded);
  }
  return { submission: { site_mode: siteMode, size_xyz: rawSize, axis_order: AXIS_ORDER, palette, layers: dense } };
}
