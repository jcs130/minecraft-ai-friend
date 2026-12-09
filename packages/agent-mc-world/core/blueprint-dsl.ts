import {
  AXIS_ORDER,
  CARDINAL_VECTORS,
  canonicalizeBlockState,
  formatBlockState,
  parseBlockState,
  type Cardinal,
  type SizeXYZ,
} from './blueprint.ts';

export const MAX_DSL_VOLUME = 4096;
export const MAX_DSL_OPS = 256;
export const MAX_DSL_BLEND = 16;

const OP_FIELDS = {
  set: ['at', 'block'],
  fill: ['from', 'to', 'block', 'blend'],
  walls: ['from', 'to', 'block', 'blend', 'corners'],
  frame: ['from', 'to', 'pillar', 'beam_x', 'beam_z'],
  gable_roof: ['from', 'to', 'axis', 'stair', 'trim_stair', 'slab', 'gable_fill'],
  hip_roof: ['from', 'to', 'stair', 'slab'],
  window: ['at', 'facing', 'width', 'height', 'pane', 'sill', 'shutter'],
  door: ['at', 'facing', 'block', 'hinge', 'clear_front_back'],
  staircase: ['from', 'facing', 'height', 'block', 'support', 'clear_headroom'],
  plinth: ['from', 'to', 'block', 'blend', 'corners', 'cap'],
  porch: ['at', 'facing', 'width', 'depth', 'height', 'floor', 'pillar', 'roof', 'fence', 'lantern'],
  chimney: ['at', 'height', 'block', 'blend', 'cap', 'smoke'],
  flower_box: ['at', 'facing', 'width', 'soil', 'trim', 'flower'],
  lantern_post: ['at', 'facing', 'height', 'base', 'post', 'arm', 'lantern'],
  archway: ['at', 'facing', 'width', 'height', 'block', 'stair'],
} satisfies Record<string, readonly string[]>;
export const BLUEPRINT_OP_NAMES = Object.keys(OP_FIELDS);

type XYZ = [number, number, number];

function isIntTuple3(v: unknown, path: string): XYZ | string {
  if (!Array.isArray(v) || v.length !== 3 || ![v[0], v[1], v[2]].every(Number.isSafeInteger)) {
    return `${path} 必须是 3 个整数 [x,y,z]`;
  }
  return v as XYZ;
}

function isCardinalDir(v: unknown): v is Cardinal {
  return v === 'north' || v === 'south' || v === 'west' || v === 'east';
}

function normalizeState(raw: unknown, path: string): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof raw !== 'string' || raw.length > 512 || !raw.trim()) {
    return { ok: false, error: `${path} 需要 1..512 字符的方块状态字符串` };
  }
  const trimmed = raw.trim();
  const prefixed = trimmed.split('[', 1)[0]!.includes(':') ? trimmed : `minecraft:${trimmed}`;
  try {
    return { ok: true, value: canonicalizeBlockState(prefixed, path) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : `${path} 方块状态不合法` };
  }
}

function mergeProps(baseState: string, overrides: Record<string, string>): string {
  const parsed = parseBlockState(baseState);
  return formatBlockState({
    id: parsed.id,
    properties: { ...parsed.properties, ...overrides },
  });
}

function isAxisBlock(state: string): boolean {
  const id = parseBlockState(state).id.replace(/^minecraft:/, '');
  return /(_log|_wood|_stem|_hyphae|_pillar)$/.test(id)
    || id === 'basalt' || id === 'polished_basalt' || id === 'bone_block'
    || id === 'hay_block' || id === 'chain' || id === 'deepslate' || id === 'purpur_pillar';
}

function parseBlend(raw: unknown, path: string):
  { ok: true; entries: Array<{ state: string; weight: number }>; total: number } | { ok: false; error: string } {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_DSL_BLEND) {
    return { ok: false, error: `${path} 必须是 1..${MAX_DSL_BLEND} 个材料的数组` };
  }
  const out: Array<{ state: string; weight: number }> = [];
  let total = 0;
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i] as Record<string, unknown> | undefined;
    if (!item || typeof item !== 'object' || Array.isArray(item)
      || Object.keys(item).some(key => key !== 'block' && key !== 'weight')) {
      return { ok: false, error: `${path}[${i}] 需要 {block, weight?}` };
    }
    const weight = item.weight === undefined ? 1 : item.weight;
    if (typeof weight !== 'number' || !Number.isFinite(weight) || weight <= 0) {
      return { ok: false, error: `${path}[${i}].weight 必须是有限正数` };
    }
    const norm = normalizeState(item.block, `${path}[${i}].block`);
    if (!norm.ok) return norm;
    out.push({ state: norm.value, weight });
    total += weight;
  }
  if (!Number.isFinite(total)) return { ok: false, error: `${path} 权重总和超出范围` };
  return { ok: true, entries: out, total };
}

function hashCell(x: number, y: number, z: number, seed: number): number {
  let h = (x * 374761393 + y * 668265263 + z * 2147483647 + seed * 1597334677) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = h ^ (h >>> 16);
  return (h >>> 0) / 4294967296;
}

function pickBlend(entries: Array<{ state: string; weight: number }>, total: number, x: number, y: number, z: number, seed: number): string {
  let target = hashCell(x, y, z, seed) * total;
  for (const e of entries) {
    target -= e.weight;
    if (target <= 0) return e.state;
  }
  return entries[entries.length - 1]!.state;
}

function orderedBox(a: XYZ, b: XYZ): { x0: number; y0: number; z0: number; x1: number; y1: number; z1: number } {
  return {
    x0: Math.min(a[0], b[0]), y0: Math.min(a[1], b[1]), z0: Math.min(a[2], b[2]),
    x1: Math.max(a[0], b[0]), y1: Math.max(a[1], b[1]), z1: Math.max(a[2], b[2]),
  };
}

function oppositeDir(dir: Cardinal): Cardinal {
  if (dir === 'north') return 'south';
  if (dir === 'south') return 'north';
  if (dir === 'west') return 'east';
  return 'west';
}

/** Compile high-level declarative building ops into palette + layers submission for `acceptBlueprint`. */
export function compileBlueprintOps(
  args: Record<string, unknown>,
): { submission: Record<string, unknown> } | { error: string } {
  const { size_xyz: rawSize, site_mode: siteMode, ops, fill_default: fillDefault } = args;
  if (siteMode !== 'new' && siteMode !== 'retrofit') return { error: 'site_mode 要填 new 或 retrofit' };
  if (!Array.isArray(rawSize) || rawSize.length !== 3
    || ![rawSize[0], rawSize[1], rawSize[2]].every(v => Number.isSafeInteger(v) && v >= 1)) {
    return { error: 'size_xyz 要填 [X,Y,Z] 三个正整数' };
  }
  const [sx, sy, sz] = rawSize as SizeXYZ;
  if (sx * sy * sz > MAX_DSL_VOLUME) {
    return { error: `蓝图范围超过 ${MAX_DSL_VOLUME} 格，请拆成可分别预演的模块` };
  }
  if (!Array.isArray(ops) || ops.length === 0 || ops.length > MAX_DSL_OPS) {
    return { error: `ops 要有 1..${MAX_DSL_OPS} 条建造原语` };
  }
  if (fillDefault !== undefined && fillDefault !== 'air' && fillDefault !== 'structure_void') {
    return { error: 'fill_default 只能是 air 或 structure_void' };
  }

  const defaultBlock = fillDefault === 'air'
    ? 'minecraft:air'
    : fillDefault === 'structure_void'
      ? 'minecraft:structure_void'
      : siteMode === 'retrofit' ? 'minecraft:structure_void' : 'minecraft:air';

  const grid: string[][][] = Array.from({ length: sy }, () =>
    Array.from({ length: sz }, () => Array<string>(sx).fill(defaultBlock)));

  const inBounds = (x: number, y: number, z: number): boolean =>
    x >= 0 && x < sx && y >= 0 && y < sy && z >= 0 && z < sz;

  const checkBox = (box: ReturnType<typeof orderedBox>, path: string): string | null => {
    if (!inBounds(box.x0, box.y0, box.z0) || !inBounds(box.x1, box.y1, box.z1)) {
      return `${path} 坐标超出 size_xyz [0..${sx - 1}, 0..${sy - 1}, 0..${sz - 1}]`;
    }
    return null;
  };

  const paint = (x: number, y: number, z: number, state: string): void => {
    if (inBounds(x, y, z)) grid[y]![z]![x] = state;
  };

  for (let idx = 0; idx < ops.length; idx++) {
    const raw = ops[idx] as Record<string, unknown> | undefined;
    const p = `ops[${idx}]`;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: `${p} 必须是对象` };
    const op = raw.op;
    if (typeof op !== 'string' || !Object.hasOwn(OP_FIELDS, op)) {
      return { error: `${p}.op 必须是 ${BLUEPRINT_OP_NAMES.join('/')}` };
    }
    const allowed: readonly string[] = OP_FIELDS[op as keyof typeof OP_FIELDS];
    const unknown = Object.keys(raw).find(key => key !== 'op' && !allowed.includes(key));
    if (unknown !== undefined) {
      return { error: `${p} 不支持字段 ${unknown.slice(0, 80)}；${op} 可用字段：${allowed.join('/')}` };
    }

    if (op === 'set') {
      const at = isIntTuple3(raw.at, `${p}.at`);
      if (typeof at === 'string') return { error: at };
      if (!inBounds(at[0], at[1], at[2])) return { error: `${p}.at 超出 size_xyz 范围` };
      const blk = normalizeState(raw.block, `${p}.block`);
      if (!blk.ok) return { error: blk.error };
      paint(at[0], at[1], at[2], blk.value);
      continue;
    }

    if (op === 'fill' || op === 'walls' || op === 'frame') {
      const from = isIntTuple3(raw.from, `${p}.from`);
      if (typeof from === 'string') return { error: from };
      const to = isIntTuple3(raw.to, `${p}.to`);
      if (typeof to === 'string') return { error: to };
      const box = orderedBox(from, to);
      const bErr = checkBox(box, p);
      if (bErr) return { error: bErr };

      if (op === 'frame') {
        const pillarRes = normalizeState(raw.pillar, `${p}.pillar`);
        if (!pillarRes.ok) return { error: pillarRes.error };
        const pillarY = isAxisBlock(pillarRes.value) ? mergeProps(pillarRes.value, { axis: 'y' }) : pillarRes.value;
        const beamXNorm = raw.beam_x !== undefined ? normalizeState(raw.beam_x, `${p}.beam_x`) : pillarRes;
        if (!beamXNorm.ok) return { error: beamXNorm.error };
        const beamZNorm = raw.beam_z !== undefined ? normalizeState(raw.beam_z, `${p}.beam_z`) : pillarRes;
        if (!beamZNorm.ok) return { error: beamZNorm.error };
        const beamX = isAxisBlock(beamXNorm.value) ? mergeProps(beamXNorm.value, { axis: 'x' }) : beamXNorm.value;
        const beamZ = isAxisBlock(beamZNorm.value) ? mergeProps(beamZNorm.value, { axis: 'z' }) : beamZNorm.value;

        for (const cy of [box.y0, box.y1]) {
          for (let x = box.x0; x <= box.x1; x++) {
            paint(x, cy, box.z0, beamX);
            paint(x, cy, box.z1, beamX);
          }
          for (let z = box.z0; z <= box.z1; z++) {
            paint(box.x0, cy, z, beamZ);
            paint(box.x1, cy, z, beamZ);
          }
        }
        for (let y = box.y0; y <= box.y1; y++) {
          for (const [cx, cz] of [[box.x0, box.z0], [box.x1, box.z0], [box.x0, box.z1], [box.x1, box.z1]] as const) {
            paint(cx, y, cz, pillarY);
          }
        }
        continue;
      }

      const blend = raw.blend !== undefined ? parseBlend(raw.blend, `${p}.blend`) : null;
      if (blend && !blend.ok) return { error: blend.error };
      if (raw.block !== undefined && raw.blend !== undefined) {
        return { error: `${p}.block 和 blend 二选一` };
      }
      const baseRes = blend ? null : normalizeState(raw.block, `${p}.block`);
      if (baseRes && !baseRes.ok) return { error: baseRes.error };
      const cornerRes = op === 'walls' && raw.corners !== undefined
        ? normalizeState(raw.corners, `${p}.corners`) : null;
      if (cornerRes && !cornerRes.ok) return { error: cornerRes.error };
      const cornerState = cornerRes && isAxisBlock(cornerRes.value)
        ? mergeProps(cornerRes.value, { axis: 'y' }) : cornerRes?.value ?? null;

      for (let y = box.y0; y <= box.y1; y++) {
        for (let z = box.z0; z <= box.z1; z++) {
          for (let x = box.x0; x <= box.x1; x++) {
            if (op === 'walls' && x !== box.x0 && x !== box.x1 && z !== box.z0 && z !== box.z1) continue;
            const isCorner = (x === box.x0 || x === box.x1) && (z === box.z0 || z === box.z1);
            if (op === 'walls' && isCorner && cornerState) {
              paint(x, y, z, cornerState);
            } else {
              const state = blend ? pickBlend(blend.entries, blend.total, x, y, z, idx + 1) : baseRes!.value;
              paint(x, y, z, state);
            }
          }
        }
      }
      continue;
    }

    if (op === 'gable_roof') {
      const from = isIntTuple3(raw.from, `${p}.from`);
      if (typeof from === 'string') return { error: from };
      const to = isIntTuple3(raw.to, `${p}.to`);
      if (typeof to === 'string') return { error: to };
      const box = orderedBox(from, to);
      const bErr = checkBox(box, p);
      if (bErr) return { error: bErr };
      const axis = raw.axis;
      if (axis !== 'x' && axis !== 'z') return { error: `${p}.axis 必须是 'x' 或 'z'` };
      const stairRes = normalizeState(raw.stair, `${p}.stair`);
      if (!stairRes.ok) return { error: stairRes.error };
      const trimRes = raw.trim_stair !== undefined ? normalizeState(raw.trim_stair, `${p}.trim_stair`) : stairRes;
      if (!trimRes.ok) return { error: trimRes.error };
      const slabRes = raw.slab !== undefined ? normalizeState(raw.slab, `${p}.slab`) : null;
      if (slabRes && !slabRes.ok) return { error: slabRes.error };
      const gableRes = raw.gable_fill !== undefined ? normalizeState(raw.gable_fill, `${p}.gable_fill`) : null;
      if (gableRes && !gableRes.ok) return { error: gableRes.error };

      const span = axis === 'z' ? (box.x1 - box.x0 + 1) : (box.z1 - box.z0 + 1);
      const maxSteps = Math.floor((span + 1) / 2);
      if (box.y1 - box.y0 + 1 < maxSteps) return { error: `${p} 人字屋顶至少需要 ${maxSteps} 层` };
      for (let k = 0; k < maxSteps; k++) {
        const y = box.y0 + k;
        if (axis === 'z') {
          const left = box.x0 + k, right = box.x1 - k;
          for (let z = box.z0; z <= box.z1; z++) {
            const isGableEnd = z === box.z0 || z === box.z1;
            const sBase = isGableEnd ? trimRes.value : stairRes.value;
            if (left === right) {
              paint(left, y, z, slabRes ? mergeProps(slabRes.value, { type: 'bottom' }) : mergeProps(sBase, { facing: 'east', half: 'bottom' }));
            } else {
              paint(left, y, z, mergeProps(sBase, { facing: 'east', half: 'bottom' }));
              paint(right, y, z, mergeProps(sBase, { facing: 'west', half: 'bottom' }));
            }
          }
          if (gableRes) {
            for (const zEnd of [box.z0, box.z1]) {
              for (let x = left + 1; x <= right - 1; x++) {
                paint(x, y, zEnd, gableRes.value);
              }
            }
          }
        } else {
          const north = box.z0 + k, south = box.z1 - k;
          for (let x = box.x0; x <= box.x1; x++) {
            const isGableEnd = x === box.x0 || x === box.x1;
            const sBase = isGableEnd ? trimRes.value : stairRes.value;
            if (north === south) {
              paint(x, y, north, slabRes ? mergeProps(slabRes.value, { type: 'bottom' }) : mergeProps(sBase, { facing: 'south', half: 'bottom' }));
            } else {
              paint(x, y, north, mergeProps(sBase, { facing: 'south', half: 'bottom' }));
              paint(x, y, south, mergeProps(sBase, { facing: 'north', half: 'bottom' }));
            }
          }
          if (gableRes) {
            for (const xEnd of [box.x0, box.x1]) {
              for (let z = north + 1; z <= south - 1; z++) {
                paint(xEnd, y, z, gableRes.value);
              }
            }
          }
        }
      }
      continue;
    }

    if (op === 'hip_roof') {
      const from = isIntTuple3(raw.from, `${p}.from`);
      if (typeof from === 'string') return { error: from };
      const to = isIntTuple3(raw.to, `${p}.to`);
      if (typeof to === 'string') return { error: to };
      const box = orderedBox(from, to);
      const bErr = checkBox(box, p);
      if (bErr) return { error: bErr };
      const stairRes = normalizeState(raw.stair, `${p}.stair`);
      if (!stairRes.ok) return { error: stairRes.error };
      const slabRes = raw.slab !== undefined ? normalizeState(raw.slab, `${p}.slab`) : null;
      if (slabRes && !slabRes.ok) return { error: slabRes.error };

      const courses = Math.ceil(Math.min(box.x1 - box.x0 + 1, box.z1 - box.z0 + 1) / 2);
      if (box.y1 - box.y0 + 1 < courses) return { error: `${p} 四坡屋顶至少需要 ${courses} 层` };
      for (let k = 0; ; k++) {
        const y = box.y0 + k;
        const xMin = box.x0 + k, xMax = box.x1 - k;
        const zMin = box.z0 + k, zMax = box.z1 - k;
        if (y > box.y1 || xMin > xMax || zMin > zMax) break;
        if (xMin === xMax || zMin === zMax) {
          for (let x = xMin; x <= xMax; x++) {
            for (let z = zMin; z <= zMax; z++) {
              paint(x, y, z, slabRes
                ? mergeProps(slabRes.value, { type: 'bottom' })
                : mergeProps(stairRes.value, { facing: xMin === xMax ? 'east' : 'south', half: 'bottom' }));
            }
          }
          break;
        }
        for (let x = xMin; x <= xMax; x++) {
          paint(x, y, zMin, mergeProps(stairRes.value, { facing: 'south', half: 'bottom' }));
          paint(x, y, zMax, mergeProps(stairRes.value, { facing: 'north', half: 'bottom' }));
        }
        for (let z = zMin + 1; z <= zMax - 1; z++) {
          paint(xMin, y, z, mergeProps(stairRes.value, { facing: 'east', half: 'bottom' }));
          paint(xMax, y, z, mergeProps(stairRes.value, { facing: 'west', half: 'bottom' }));
        }
      }
      continue;
    }

    if (op === 'window') {
      const at = isIntTuple3(raw.at, `${p}.at`);
      if (typeof at === 'string') return { error: at };
      if (!isCardinalDir(raw.facing)) return { error: `${p}.facing 必须是 north/south/west/east` };
      const width = raw.width === undefined ? 1 : raw.width;
      const height = raw.height === undefined ? 1 : raw.height;
      if (typeof width !== 'number' || !Number.isSafeInteger(width) || width < 1 || width > 5) return { error: `${p}.width 必须是 1..5` };
      if (typeof height !== 'number' || !Number.isSafeInteger(height) || height < 1 || height > 3) return { error: `${p}.height 必须是 1..3` };
      const paneRes = normalizeState(raw.pane === undefined ? 'minecraft:glass_pane' : raw.pane, `${p}.pane`);
      if (!paneRes.ok) return { error: paneRes.error };
      const sillRes = raw.sill !== undefined ? normalizeState(raw.sill, `${p}.sill`) : null;
      if (sillRes && !sillRes.ok) return { error: sillRes.error };
      const shutterRes = raw.shutter !== undefined ? normalizeState(raw.shutter, `${p}.shutter`) : null;
      if (shutterRes && !shutterRes.ok) return { error: shutterRes.error };

      const [outX, , outZ] = CARDINAL_VECTORS[raw.facing];
      const dx = outX === 0 ? 1 : 0;
      const dz = outZ === 0 ? 1 : 0;
      for (let i = 0; i < width; i++) {
        for (let j = 0; j < height; j++) {
          const cx = at[0] + i * dx, cy = at[1] + j, cz = at[2] + i * dz;
          if (!inBounds(cx, cy, cz)) return { error: `${p} 窗户第 (${cx},${cy},${cz}) 格超出 size_xyz 范围` };
          paint(cx, cy, cz, paneRes.value);
        }
        if (sillRes) {
          const sill: XYZ = [at[0] + i * dx + outX, at[1] - 1, at[2] + i * dz + outZ];
          if (!inBounds(...sill)) return { error: `${p}.sill 窗台格 (${sill.join(',')}) 超出 size_xyz 范围` };
          const sillState = sillRes.value.includes('_stairs')
            ? mergeProps(sillRes.value, { facing: oppositeDir(raw.facing), half: 'top' })
            : sillRes.value.includes('_slab')
              ? mergeProps(sillRes.value, { type: 'top' })
              : sillRes.value.includes('_trapdoor')
                ? mergeProps(sillRes.value, { facing: raw.facing, half: 'top', open: 'false' })
                : sillRes.value;
          paint(...sill, sillState);
        }
      }
      if (shutterRes) {
        const shutterState = shutterRes.value.includes('_trapdoor')
          ? mergeProps(shutterRes.value, { facing: raw.facing, half: 'bottom', open: 'true' })
          : shutterRes.value;
        for (let j = 0; j < height; j++) {
          const left: XYZ = [at[0] - dx + outX, at[1] + j, at[2] - dz + outZ];
          const right: XYZ = [at[0] + width * dx + outX, at[1] + j, at[2] + width * dz + outZ];
          if (!inBounds(...left) || !inBounds(...right)) return { error: `${p}.shutter 窗板超出 size_xyz 范围` };
          paint(...left, shutterState);
          paint(...right, shutterState);
        }
      }
      continue;
    }

    if (op === 'door') {
      const at = isIntTuple3(raw.at, `${p}.at`);
      if (typeof at === 'string') return { error: at };
      if (!isCardinalDir(raw.facing)) return { error: `${p}.facing 必须是 north/south/west/east` };
      if (!inBounds(at[0], at[1], at[2]) || !inBounds(at[0], at[1] + 1, at[2])) {
        return { error: `${p} 门坐标 [y, y+1] 超出 size_xyz 范围` };
      }
      if (raw.hinge !== undefined && raw.hinge !== 'left' && raw.hinge !== 'right') {
        return { error: `${p}.hinge 必须是 left 或 right` };
      }
      if (raw.clear_front_back !== undefined && typeof raw.clear_front_back !== 'boolean') {
        return { error: `${p}.clear_front_back 必须是布尔值` };
      }
      const hinge = raw.hinge === 'right' ? 'right' : 'left';
      const doorRes = normalizeState(raw.block === undefined ? 'minecraft:oak_door' : raw.block, `${p}.block`);
      if (!doorRes.ok) return { error: doorRes.error };
      paint(at[0], at[1], at[2], mergeProps(doorRes.value, { facing: raw.facing, half: 'lower', hinge, open: 'false' }));
      paint(at[0], at[1] + 1, at[2], mergeProps(doorRes.value, { facing: raw.facing, half: 'upper', hinge, open: 'false' }));
      if (raw.clear_front_back ?? siteMode === 'new') {
        const [outX, , outZ] = CARDINAL_VECTORS[raw.facing];
        for (const dy of [0, 1]) {
          paint(at[0] + outX, at[1] + dy, at[2] + outZ, 'minecraft:air');
          paint(at[0] - outX, at[1] + dy, at[2] - outZ, 'minecraft:air');
        }
      }
      continue;
    }

    if (op === 'staircase') {
      const from = isIntTuple3(raw.from, `${p}.from`);
      if (typeof from === 'string') return { error: from };
      if (!isCardinalDir(raw.facing)) return { error: `${p}.facing 必须是 north/south/west/east` };
      const height = raw.height;
      if (typeof height !== 'number' || !Number.isSafeInteger(height) || height < 1 || height > 64) {
        return { error: `${p}.height 必须是 1..64` };
      }
      if (raw.clear_headroom !== undefined && typeof raw.clear_headroom !== 'boolean') {
        return { error: `${p}.clear_headroom 必须是布尔值` };
      }
      const stairRes = normalizeState(raw.block, `${p}.block`);
      if (!stairRes.ok) return { error: stairRes.error };
      const support = raw.support !== undefined ? normalizeState(raw.support, `${p}.support`) : null;
      if (support && !support.ok) return { error: support.error };
      const [dx, , dz] = CARDINAL_VECTORS[raw.facing];
      const stepState = mergeProps(stairRes.value, { facing: raw.facing, half: 'bottom' });
      for (let i = 0; i < height; i++) {
        const cx = from[0] + i * dx, cy = from[1] + i, cz = from[2] + i * dz;
        if (!inBounds(cx, cy, cz)) return { error: `${p} 第 ${i + 1} 级台阶 (${cx},${cy},${cz}) 超出 size_xyz 范围` };
        if (support) {
          for (let y = from[1]; y < cy; y++) paint(cx, y, cz, support.value);
        }
        paint(cx, cy, cz, stepState);
        if (raw.clear_headroom ?? siteMode === 'new') {
          paint(cx, cy + 1, cz, 'minecraft:air');
          paint(cx, cy + 2, cz, 'minecraft:air');
        }
      }
      continue;
    }

    if (op === 'plinth') {
      const from = isIntTuple3(raw.from, `${p}.from`);
      if (typeof from === 'string') return { error: from };
      const to = isIntTuple3(raw.to, `${p}.to`);
      if (typeof to === 'string') return { error: to };
      const box = orderedBox(from, to);
      const bErr = checkBox(box, p);
      if (bErr) return { error: bErr };
      if (raw.block !== undefined && raw.blend !== undefined) return { error: `${p}.block 和 blend 二选一` };
      const blend = raw.blend !== undefined ? parseBlend(raw.blend, `${p}.blend`) : null;
      if (blend && !blend.ok) return { error: blend.error };
      const baseRes = blend ? null : normalizeState(raw.block === undefined ? 'minecraft:cobblestone' : raw.block, `${p}.block`);
      if (baseRes && !baseRes.ok) return { error: baseRes.error };
      const cornerRes = raw.corners !== undefined ? normalizeState(raw.corners, `${p}.corners`) : null;
      if (cornerRes && !cornerRes.ok) return { error: cornerRes.error };
      const cornerState = cornerRes && isAxisBlock(cornerRes.value)
        ? mergeProps(cornerRes.value, { axis: 'y' }) : cornerRes?.value ?? null;
      const capRes = raw.cap !== undefined ? normalizeState(raw.cap, `${p}.cap`) : null;
      if (capRes && !capRes.ok) return { error: capRes.error };

      for (let y = box.y0; y <= box.y1; y++) {
        for (let z = box.z0; z <= box.z1; z++) {
          for (let x = box.x0; x <= box.x1; x++) {
            const isCorner = (x === box.x0 || x === box.x1) && (z === box.z0 || z === box.z1);
            if (isCorner && cornerState) {
              paint(x, y, z, cornerState);
            } else {
              paint(x, y, z, blend ? pickBlend(blend.entries, blend.total, x, y, z, idx + 1) : baseRes!.value);
            }
          }
        }
      }
      if (capRes) {
        const capState = capRes.value.includes('_slab')
          ? mergeProps(capRes.value, { type: 'top' }) : capRes.value;
        for (let z = box.z0; z <= box.z1; z++) {
          for (let x = box.x0; x <= box.x1; x++) {
            const onEdge = x === box.x0 || x === box.x1 || z === box.z0 || z === box.z1;
            const isCorner = (x === box.x0 || x === box.x1) && (z === box.z0 || z === box.z1);
            if (!onEdge || (isCorner && cornerState)) continue;
            paint(x, box.y1, z, capState);
          }
        }
      }
      continue;
    }

    if (op === 'porch') {
      const at = isIntTuple3(raw.at, `${p}.at`);
      if (typeof at === 'string') return { error: at };
      if (!isCardinalDir(raw.facing)) return { error: `${p}.facing 必须是 north/south/west/east` };
      const width = raw.width === undefined ? 3 : raw.width;
      const depth = raw.depth === undefined ? 2 : raw.depth;
      const height = raw.height === undefined ? 3 : raw.height;
      if (typeof width !== 'number' || !Number.isSafeInteger(width) || width < 1 || width > 7) {
        return { error: `${p}.width 必须是 1..7` };
      }
      if (typeof depth !== 'number' || !Number.isSafeInteger(depth) || depth < 1 || depth > 5) {
        return { error: `${p}.depth 必须是 1..5` };
      }
      if (typeof height !== 'number' || !Number.isSafeInteger(height) || height < 2 || height > 5) {
        return { error: `${p}.height 必须是 2..5` };
      }
      const floorRes = normalizeState(raw.floor === undefined ? 'minecraft:oak_planks' : raw.floor, `${p}.floor`);
      if (!floorRes.ok) return { error: floorRes.error };
      const pillarRes = normalizeState(raw.pillar === undefined ? 'minecraft:oak_fence' : raw.pillar, `${p}.pillar`);
      if (!pillarRes.ok) return { error: pillarRes.error };
      const pillarState = isAxisBlock(pillarRes.value) ? mergeProps(pillarRes.value, { axis: 'y' }) : pillarRes.value;
      const roofRes = normalizeState(raw.roof === undefined ? 'minecraft:oak_slab' : raw.roof, `${p}.roof`);
      if (!roofRes.ok) return { error: roofRes.error };
      const fenceRes = raw.fence !== undefined ? normalizeState(raw.fence, `${p}.fence`) : null;
      if (fenceRes && !fenceRes.ok) return { error: fenceRes.error };
      const lanternRes = raw.lantern !== undefined ? normalizeState(raw.lantern, `${p}.lantern`) : null;
      if (lanternRes && !lanternRes.ok) return { error: lanternRes.error };

      const [outX, , outZ] = CARDINAL_VECTORS[raw.facing];
      const latX = outX === 0 ? 1 : 0;
      const latZ = outZ === 0 ? 1 : 0;
      const minLat = -Math.floor((width - 1) / 2);
      const maxLat = Math.ceil((width - 1) / 2);
      const roofState = roofRes.value.includes('_slab')
        ? mergeProps(roofRes.value, { type: 'bottom' })
        : roofRes.value.includes('_stairs')
          ? mergeProps(roofRes.value, { facing: oppositeDir(raw.facing), half: 'bottom' })
          : roofRes.value;

      for (let d = 0; d < depth; d++) {
        for (let lat = minLat; lat <= maxLat; lat++) {
          const cx = at[0] + d * outX + lat * latX;
          const cz = at[2] + d * outZ + lat * latZ;
          for (let y = at[1]; y <= at[1] + height; y++) {
            if (!inBounds(cx, y, cz)) return { error: `${p} 门廊 (${cx},${y},${cz}) 超出 size_xyz 范围` };
          }
          paint(cx, at[1], cz, floorRes.value);
          for (let y = at[1] + 1; y < at[1] + height; y++) {
            paint(cx, y, cz, 'minecraft:air');
          }
          paint(cx, at[1] + height, cz, roofState);
        }
      }
      const pillarLats = minLat === maxLat ? [minLat] : [minLat, maxLat];
      for (const lat of pillarLats) {
        const px = at[0] + (depth - 1) * outX + lat * latX;
        const pz = at[2] + (depth - 1) * outZ + lat * latZ;
        for (let y = at[1] + 1; y < at[1] + height; y++) {
          paint(px, y, pz, pillarState);
        }
        if (fenceRes && minLat < maxLat) {
          for (let d = 0; d < depth - 1; d++) {
            paint(at[0] + d * outX + lat * latX, at[1] + 1, at[2] + d * outZ + lat * latZ, fenceRes.value);
          }
        }
      }
      if (lanternRes && height >= 3) {
        const dMid = Math.floor((depth - 1) / 2);
        const lx = at[0] + dMid * outX;
        const lz = at[2] + dMid * outZ;
        const lId = parseBlockState(lanternRes.value).id.replace(/^minecraft:/, '');
        const lanternState = lId.endsWith('lantern') ? mergeProps(lanternRes.value, { hanging: 'true' }) : lanternRes.value;
        paint(lx, at[1] + height - 1, lz, lanternState);
      }
      continue;
    }

    if (op === 'chimney') {
      const at = isIntTuple3(raw.at, `${p}.at`);
      if (typeof at === 'string') return { error: at };
      const height = raw.height;
      if (typeof height !== 'number' || !Number.isSafeInteger(height) || height < 2 || height > 16) {
        return { error: `${p}.height 必须是 2..16` };
      }
      if (raw.smoke !== undefined && typeof raw.smoke !== 'boolean') {
        return { error: `${p}.smoke 必须是布尔值` };
      }
      if (raw.block !== undefined && raw.blend !== undefined) return { error: `${p}.block 和 blend 二选一` };
      const blend = raw.blend !== undefined ? parseBlend(raw.blend, `${p}.blend`) : null;
      if (blend && !blend.ok) return { error: blend.error };
      const baseRes = blend ? null : normalizeState(raw.block === undefined ? 'minecraft:cobblestone' : raw.block, `${p}.block`);
      if (baseRes && !baseRes.ok) return { error: baseRes.error };
      const capRes = raw.cap !== undefined ? normalizeState(raw.cap, `${p}.cap`) : null;
      if (capRes && !capRes.ok) return { error: capRes.error };

      for (let i = 0; i < height; i++) {
        if (!inBounds(at[0], at[1] + i, at[2])) return { error: `${p} 烟囱 (${at[0]},${at[1] + i},${at[2]}) 超出 size_xyz 范围` };
      }
      const withSmoke = raw.smoke === true;
      const topIsCap = Boolean(capRes && (!withSmoke || height >= 3));
      const smokeIndex = withSmoke ? (topIsCap ? height - 2 : height - 1) : -1;
      const capIndex = topIsCap ? height - 1 : -1;

      for (let i = 0; i < height; i++) {
        const y = at[1] + i;
        if (i === smokeIndex) {
          paint(at[0], y, at[2], 'minecraft:campfire[lit=true]');
        } else if (i === capIndex && capRes) {
          const capState = capRes.value.includes('_slab')
            ? mergeProps(capRes.value, { type: 'bottom' })
            : capRes.value.includes('_trapdoor')
              ? mergeProps(capRes.value, { half: 'bottom', open: 'false' })
              : capRes.value;
          paint(at[0], y, at[2], capState);
        } else {
          paint(at[0], y, at[2], blend ? pickBlend(blend.entries, blend.total, at[0], y, at[2], idx + 1) : baseRes!.value);
        }
      }
      continue;
    }

    if (op === 'flower_box') {
      const at = isIntTuple3(raw.at, `${p}.at`);
      if (typeof at === 'string') return { error: at };
      if (!isCardinalDir(raw.facing)) return { error: `${p}.facing 必须是 north/south/west/east` };
      const width = raw.width === undefined ? 1 : raw.width;
      if (typeof width !== 'number' || !Number.isSafeInteger(width) || width < 1 || width > 5) {
        return { error: `${p}.width 必须是 1..5` };
      }
      const soilRes = normalizeState(raw.soil === undefined ? 'minecraft:grass_block' : raw.soil, `${p}.soil`);
      if (!soilRes.ok) return { error: soilRes.error };
      const flowerRes = normalizeState(raw.flower === undefined ? 'minecraft:poppy' : raw.flower, `${p}.flower`);
      if (!flowerRes.ok) return { error: flowerRes.error };
      const trimRes = raw.trim === undefined
        ? normalizeState('minecraft:spruce_trapdoor', `${p}.trim`)
        : raw.trim === '' ? null : normalizeState(raw.trim, `${p}.trim`);
      if (trimRes && !trimRes.ok) return { error: trimRes.error };

      const [outX, , outZ] = CARDINAL_VECTORS[raw.facing];
      const dx = outX === 0 ? 1 : 0;
      const dz = outZ === 0 ? 1 : 0;
      for (let i = 0; i < width; i++) {
        const sxCell = at[0] + i * dx, syCell = at[1], szCell = at[2] + i * dz;
        if (!inBounds(sxCell, syCell, szCell) || !inBounds(sxCell, syCell + 1, szCell)) {
          return { error: `${p} 花箱 (${sxCell},${syCell},${szCell}) 超出 size_xyz 范围` };
        }
        paint(sxCell, syCell, szCell, soilRes.value);
        paint(sxCell, syCell + 1, szCell, flowerRes.value);
        if (trimRes) {
          const tx = sxCell + outX, tz = szCell + outZ;
          if (!inBounds(tx, syCell, tz)) return { error: `${p}.trim 花箱镶边 (${tx},${syCell},${tz}) 超出 size_xyz 范围` };
          const trimState = trimRes.value.includes('_trapdoor')
            ? mergeProps(trimRes.value, { facing: raw.facing, half: 'bottom', open: 'true' })
            : trimRes.value.includes('_slab')
              ? mergeProps(trimRes.value, { type: 'top' })
              : trimRes.value;
          paint(tx, syCell, tz, trimState);
        }
      }
      continue;
    }

    if (op === 'lantern_post') {
      const at = isIntTuple3(raw.at, `${p}.at`);
      if (typeof at === 'string') return { error: at };
      if (!isCardinalDir(raw.facing)) return { error: `${p}.facing 必须是 north/south/west/east` };
      const height = raw.height === undefined ? 4 : raw.height;
      if (typeof height !== 'number' || !Number.isSafeInteger(height) || height < 3 || height > 7) {
        return { error: `${p}.height 必须是 3..7` };
      }
      const postRes = normalizeState(raw.post === undefined ? 'minecraft:spruce_fence' : raw.post, `${p}.post`);
      if (!postRes.ok) return { error: postRes.error };
      const baseRes = raw.base !== undefined ? normalizeState(raw.base, `${p}.base`) : postRes;
      if (!baseRes.ok) return { error: baseRes.error };
      const armRes = raw.arm !== undefined ? normalizeState(raw.arm, `${p}.arm`) : postRes;
      if (!armRes.ok) return { error: armRes.error };
      const lanternRes = normalizeState(raw.lantern === undefined ? 'minecraft:lantern' : raw.lantern, `${p}.lantern`);
      if (!lanternRes.ok) return { error: lanternRes.error };

      const [outX, , outZ] = CARDINAL_VECTORS[raw.facing];
      const armX = at[0] + outX, armZ = at[2] + outZ;
      for (let i = 0; i < height; i++) {
        if (!inBounds(at[0], at[1] + i, at[2])) return { error: `${p} 灯柱超出 size_xyz 范围` };
      }
      if (!inBounds(armX, at[1] + height - 1, armZ) || !inBounds(armX, at[1] + height - 2, armZ)) {
        return { error: `${p} 灯臂/悬灯超出 size_xyz 范围` };
      }
      for (let i = 0; i < height; i++) {
        const res = i === 0 ? baseRes.value : postRes.value;
        paint(at[0], at[1] + i, at[2], isAxisBlock(res) ? mergeProps(res, { axis: 'y' }) : res);
      }
      paint(armX, at[1] + height - 1, armZ, armRes.value);
      const lId = parseBlockState(lanternRes.value).id.replace(/^minecraft:/, '');
      const lanternState = lId.endsWith('lantern') ? mergeProps(lanternRes.value, { hanging: 'true' }) : lanternRes.value;
      paint(armX, at[1] + height - 2, armZ, lanternState);
      continue;
    }

    if (op === 'archway') {
      const at = isIntTuple3(raw.at, `${p}.at`);
      if (typeof at === 'string') return { error: at };
      if (!isCardinalDir(raw.facing)) return { error: `${p}.facing 必须是 north/south/west/east` };
      const width = raw.width === undefined ? 5 : raw.width;
      const height = raw.height === undefined ? 4 : raw.height;
      if (typeof width !== 'number' || !Number.isSafeInteger(width) || width < 3 || width > 7) {
        return { error: `${p}.width 必须是 3..7` };
      }
      if (typeof height !== 'number' || !Number.isSafeInteger(height) || height < 3 || height > 7) {
        return { error: `${p}.height 必须是 3..7` };
      }
      const blockRes = normalizeState(raw.block === undefined ? 'minecraft:stone_bricks' : raw.block, `${p}.block`);
      if (!blockRes.ok) return { error: blockRes.error };
      const stairRes = normalizeState(raw.stair === undefined ? 'minecraft:stone_brick_stairs' : raw.stair, `${p}.stair`);
      if (!stairRes.ok) return { error: stairRes.error };

      const [outX, , outZ] = CARDINAL_VECTORS[raw.facing];
      const dx = outX === 0 ? 1 : 0;
      const dz = outZ === 0 ? 1 : 0;
      for (let i = 0; i < width; i++) {
        for (let j = 0; j < height; j++) {
          const cx = at[0] + i * dx, cy = at[1] + j, cz = at[2] + i * dz;
          if (!inBounds(cx, cy, cz)) return { error: `${p} 拱门 (${cx},${cy},${cz}) 超出 size_xyz 范围` };
          if (i === 0 || i === width - 1 || j === height - 1) {
            paint(cx, cy, cz, blockRes.value);
          } else {
            paint(cx, cy, cz, 'minecraft:air');
          }
        }
      }
      const leftFacing: Cardinal = dx === 1 ? 'west' : 'north';
      const rightFacing: Cardinal = dx === 1 ? 'east' : 'south';
      paint(at[0] + dx, at[1] + height - 2, at[2] + dz, mergeProps(stairRes.value, { facing: leftFacing, half: 'top' }));
      paint(at[0] + (width - 2) * dx, at[1] + height - 2, at[2] + (width - 2) * dz, mergeProps(stairRes.value, { facing: rightFacing, half: 'top' }));
      continue;
    }

  }

  // Deduplicate exact states into palette + layers index matrix
  const palette: string[] = [];
  const indexByState = new Map<string, number>();
  const layers = grid.map(layer => layer.map(row => row.map(state => {
    let index = indexByState.get(state);
    if (index === undefined) {
      index = palette.length;
      palette.push(state);
      indexByState.set(state, index);
    }
    return index;
  })));

  return {
    submission: {
      site_mode: siteMode,
      size_xyz: [sx, sy, sz],
      axis_order: AXIS_ORDER,
      palette,
      layers,
    },
  };
}
