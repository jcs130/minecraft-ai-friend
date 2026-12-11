/**
 * 社区标准 Minecraft 蓝图文件导入器（零外部依赖纯 TypeScript 实现）。
 *
 * 参考 GitHub 开源实现规范：
 * - Litematica `.litematic`（maruohon/litematica & EndingCredits/litematic-viewer：多区域合并、负尺寸归一、64-bit 紧凑跨字位解包）
 * - Sponge `.schem` v2 / v3（PrismarineJS/prismarine-schematic & WorldEdit：LEB128 VarInt 解码）
 * - 原版结构方块 / MineColonies 结构 `.nbt`（misode/deepslate & ldtteam/minecolonies-schematics）
 *
 * 自动完成：方块状态规范化、0/90/180/270° 旋转（含 facing/axis 属性旋转）、技术方块过滤、
 * 外轮廓空气转 structure_void，以及 Cormy 蓝图体量上限护栏。
 */
import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import {
  AXIS_ORDER,
  parseBlockState,
  type SizeXYZ,
} from './blueprint.ts';

const SCHEMATIC_MAX_SIDE = 64;
const SCHEMATIC_MAX_VOLUME = 32_768;

export type SchematicSiteMode = 'new' | 'retrofit';

export interface SchematicBlueprintSubmission {
  key: string;
  name: string;
  site_mode: SchematicSiteMode;
  size_xyz: SizeXYZ;
  axis_order: typeof AXIS_ORDER;
  palette: string[];
  layers: number[][][];
}

export type SchematicFormat = 'litematic' | 'schem' | 'nbt';

export interface SchematicImportOptions {
  key: string;
  name?: string;
  siteMode?: SchematicSiteMode;
  rotate?: 0 | 90 | 180 | 270;
  replace?: Readonly<Record<string, string>>;
  preserveInteriorAir?: boolean;
}

export interface SchematicImportResult {
  format: SchematicFormat;
  sourceName: string;
  submission: SchematicBlueprintSubmission;
  stats: {
    sizeXYZ: [number, number, number];
    solidBlocks: number;
    paletteSize: number;
    strippedTechnicalBlocks: number;
    rotatedDeg: 0 | 90 | 180 | 270;
  };
  warnings: string[];
}

type NbtValue =
  | number
  | bigint
  | string
  | Uint8Array
  | Int32Array
  | BigInt64Array
  | NbtValue[]
  | { [key: string]: NbtValue };

const TAG_END = 0;
const TAG_BYTE = 1;
const TAG_SHORT = 2;
const TAG_INT = 3;
const TAG_LONG = 4;
const TAG_FLOAT = 5;
const TAG_DOUBLE = 6;
const TAG_BYTE_ARRAY = 7;
const TAG_STRING = 8;
const TAG_LIST = 9;
const TAG_COMPOUND = 10;
const TAG_INT_ARRAY = 11;
const TAG_LONG_ARRAY = 12;

/** 轻量级 Java Edition Big-Endian NBT 二进制解析器。 */
class NbtReader {
  private pos = 0;
  private readonly view: DataView;
  private readonly buf: Buffer;

  constructor(buf: Buffer) {
    this.buf = buf;
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  private ensure(bytes: number): void {
    if (this.pos + bytes > this.buf.length) {
      throw new Error(`NBT 数据意外截断（偏移 ${this.pos}，需要 ${bytes} 字节）`);
    }
  }

  readU8(): number {
    this.ensure(1);
    return this.buf[this.pos++]!;
  }

  readI8(): number {
    this.ensure(1);
    const v = this.view.getInt8(this.pos);
    this.pos += 1;
    return v;
  }

  readI16(): number {
    this.ensure(2);
    const v = this.view.getInt16(this.pos, false);
    this.pos += 2;
    return v;
  }

  readU16(): number {
    this.ensure(2);
    const v = this.view.getUint16(this.pos, false);
    this.pos += 2;
    return v;
  }

  readI32(): number {
    this.ensure(4);
    const v = this.view.getInt32(this.pos, false);
    this.pos += 4;
    return v;
  }

  readI64(): bigint {
    this.ensure(8);
    const v = this.view.getBigInt64(this.pos, false);
    this.pos += 8;
    return v;
  }

  readF32(): number {
    this.ensure(4);
    const v = this.view.getFloat32(this.pos, false);
    this.pos += 4;
    return v;
  }

  readF64(): number {
    this.ensure(8);
    const v = this.view.getFloat64(this.pos, false);
    this.pos += 8;
    return v;
  }

  readString(): string {
    const len = this.readU16();
    this.ensure(len);
    const s = this.buf.subarray(this.pos, this.pos + len).toString('utf8');
    this.pos += len;
    return s;
  }

  readPayload(tag: number): NbtValue {
    switch (tag) {
      case TAG_BYTE: return this.readI8();
      case TAG_SHORT: return this.readI16();
      case TAG_INT: return this.readI32();
      case TAG_LONG: return this.readI64();
      case TAG_FLOAT: return this.readF32();
      case TAG_DOUBLE: return this.readF64();
      case TAG_BYTE_ARRAY: {
        const len = this.readI32();
        if (len < 0) throw new Error(`无效 ByteArray 长度 ${len}`);
        this.ensure(len);
        const out = new Uint8Array(this.buf.buffer, this.buf.byteOffset + this.pos, len).slice();
        this.pos += len;
        return out;
      }
      case TAG_STRING: return this.readString();
      case TAG_LIST: {
        const elemTag = this.readU8();
        const len = this.readI32();
        if (len < 0) throw new Error(`无效 List 长度 ${len}`);
        const out: NbtValue[] = [];
        for (let i = 0; i < len; i++) out.push(this.readPayload(elemTag));
        return out;
      }
      case TAG_COMPOUND: {
        const obj: Record<string, NbtValue> = {};
        for (;;) {
          const childTag = this.readU8();
          if (childTag === TAG_END) break;
          const name = this.readString();
          obj[name] = this.readPayload(childTag);
        }
        return obj;
      }
      case TAG_INT_ARRAY: {
        const len = this.readI32();
        if (len < 0) throw new Error(`无效 IntArray 长度 ${len}`);
        this.ensure(len * 4);
        const out = new Int32Array(len);
        for (let i = 0; i < len; i++) out[i] = this.readI32();
        return out;
      }
      case TAG_LONG_ARRAY: {
        const len = this.readI32();
        if (len < 0) throw new Error(`无效 LongArray 长度 ${len}`);
        this.ensure(len * 8);
        const out = new BigInt64Array(len);
        for (let i = 0; i < len; i++) out[i] = this.readI64();
        return out;
      }
      default:
        throw new Error(`未知 NBT 标签类型 ${tag}`);
    }
  }

  readRoot(): { name: string; value: Record<string, NbtValue> } {
    const rootTag = this.readU8();
    if (rootTag !== TAG_COMPOUND) {
      throw new Error(`NBT 根节点必须是 Compound（收到 tag=${rootTag}）`);
    }
    const name = this.readString();
    const value = this.readPayload(TAG_COMPOUND) as Record<string, NbtValue>;
    return { name, value };
  }
}

export function parseNbtBuffer(raw: Buffer): { name: string; value: Record<string, NbtValue> } {
  const unzipped = raw.length >= 2 && raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw) : raw;
  return new NbtReader(unzipped).readRoot();
}

const TECHNICAL_BLOCKS = new Set([
  'structure_block', 'structure_void', 'jigsaw', 'command_block', 'chain_command_block',
  'repeating_command_block', 'barrier', 'light', 'debug_stick', 'moving_piston',
]);

const AIR_BLOCKS = new Set(['air', 'cave_air', 'void_air']);

function asCompound(v: NbtValue | undefined): Record<string, NbtValue> | null {
  if (!v || typeof v !== 'object' || Array.isArray(v) || ArrayBuffer.isView(v)) return null;
  return v as Record<string, NbtValue>;
}

function asNumber(v: NbtValue | undefined): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'bigint') return Number(v);
  return null;
}

function formatPaletteEntry(entry: Record<string, NbtValue>): string {
  const rawName = typeof entry.Name === 'string' ? entry.Name.trim() : 'minecraft:air';
  const name = rawName.includes(':') ? rawName : `minecraft:${rawName}`;
  const props = asCompound(entry.Properties);
  if (!props) return name;
  const pairs = Object.entries(props)
    .filter(([, val]) => typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean')
    .map(([k, val]) => [k, String(val)] as const)
    .sort((a, b) => a[0].localeCompare(b[0]));
  if (pairs.length === 0) return name;
  return `${name}[${pairs.map(([k, val]) => `${k}=${val}`).join(',')}]`;
}

const CW_CARDINAL: Readonly<Record<string, string>> = {
  north: 'east',
  east: 'south',
  south: 'west',
  west: 'north',
};

function rotateCardinal(dir: string, turns: number): string {
  let cur = dir;
  for (let i = 0; i < turns; i++) cur = CW_CARDINAL[cur] ?? cur;
  return cur;
}

/** 顺时针旋转 Java 方块状态属性（facing / axis / 墙体四向连接 / 告示牌 rotation）。 */
export function rotateBlockStateCW(state: string, degrees: 0 | 90 | 180 | 270): string {
  const turns = (degrees / 90) & 3;
  if (turns === 0) return state;
  let parsed: ReturnType<typeof parseBlockState>;
  try {
    parsed = parseBlockState(state.includes(':') ? state : `minecraft:${state}`);
  } catch {
    return state;
  }
  const props: Record<string, string> = { ...parsed.properties };
  let changed = false;

  if (props.facing && CW_CARDINAL[props.facing]) {
    props.facing = rotateCardinal(props.facing, turns);
    changed = true;
  }
  if ((props.axis === 'x' || props.axis === 'z') && (turns % 2 === 1)) {
    props.axis = props.axis === 'x' ? 'z' : 'x';
    changed = true;
  }
  if (props.rotation !== undefined && /^\d+$/.test(props.rotation)) {
    props.rotation = String((Number(props.rotation) + turns * 4) % 16);
    changed = true;
  }
  if (props.north !== undefined || props.east !== undefined || props.south !== undefined || props.west !== undefined) {
    const orig = { north: props.north, east: props.east, south: props.south, west: props.west };
    for (const dir of ['north', 'east', 'south', 'west'] as const) {
      const targetDir = rotateCardinal(dir, turns);
      if (orig[dir] !== undefined) props[targetDir] = orig[dir]!;
    }
    changed = true;
  }

  if (!changed) return state;
  const entries = Object.entries(props).sort((a, b) => a[0].localeCompare(b[0]));
  return `${parsed.id}[${entries.map(([k, v]) => `${k}=${v}`).join(',')}]`;
}

interface RawVoxelGrid {
  format: SchematicFormat;
  sourceName: string;
  sizeX: number;
  sizeY: number;
  sizeZ: number;
  cells: Map<string, string>; // "x,y,z" -> blockState
}

/** 解析 Litematica `.litematic` 多区域位打包结构。 */
function decodeLitematic(root: Record<string, NbtValue>, fallbackName: string): RawVoxelGrid {
  const regions = asCompound(root.Regions);
  if (!regions || Object.keys(regions).length === 0) {
    throw new Error('.litematic 缺少 Regions 数据');
  }
  const meta = asCompound(root.Metadata);
  const sourceName = (typeof meta?.Name === 'string' && meta.Name.trim()) || fallbackName;

  interface RegionBlock { x: number; y: number; z: number; state: string }
  const placed: RegionBlock[] = [];
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  for (const regRaw of Object.values(regions)) {
    const reg = asCompound(regRaw);
    if (!reg) continue;
    const posC = asCompound(reg.Position);
    const sizeC = asCompound(reg.Size);
    const palList = Array.isArray(reg.BlockStatePalette) ? reg.BlockStatePalette : null;
    const statesArr = reg.BlockStates instanceof BigInt64Array ? reg.BlockStates : null;
    if (!posC || !sizeC || !palList || !statesArr) continue;

    const px = asNumber(posC.x) ?? 0;
    const py = asNumber(posC.y) ?? 0;
    const pz = asNumber(posC.z) ?? 0;
    const sx = asNumber(sizeC.x) ?? 0;
    const sy = asNumber(sizeC.y) ?? 0;
    const sz = asNumber(sizeC.z) ?? 0;
    const absX = Math.abs(sx);
    const absY = Math.abs(sy);
    const absZ = Math.abs(sz);
    if (absX <= 0 || absY <= 0 || absZ <= 0) continue;

    const originX = sx < 0 ? px + sx + 1 : px;
    const originY = sy < 0 ? py + sy + 1 : py;
    const originZ = sz < 0 ? pz + sz + 1 : pz;

    const palette = palList.map((entry) => {
      const c = asCompound(entry);
      return c ? formatPaletteEntry(c) : 'minecraft:air';
    });
    const bits = Math.max(2, Math.ceil(Math.log2(Math.max(2, palette.length))));
    const mask = (1n << BigInt(bits)) - 1n;
    const total = absX * absY * absZ;

    for (let idx = 0; idx < total; idx++) {
      const startBit = idx * bits;
      const startLong = startBit >> 6;
      const bitOffset = startBit & 63;
      if (startLong >= statesArr.length) break;

      const lo = BigInt.asUintN(64, statesArr[startLong]!);
      let palIdxBig: bigint;
      if (bitOffset + bits <= 64) {
        palIdxBig = (lo >> BigInt(bitOffset)) & mask;
      } else {
        const hi = startLong + 1 < statesArr.length ? BigInt.asUintN(64, statesArr[startLong + 1]!) : 0n;
        palIdxBig = ((lo >> BigInt(bitOffset)) | (hi << BigInt(64 - bitOffset))) & mask;
      }
      const state = palette[Number(palIdxBig)] ?? 'minecraft:air';
      const bare = state.split('[', 1)[0]!.replace(/^minecraft:/u, '');
      if (AIR_BLOCKS.has(bare)) continue;

      const lx = idx % absX;
      const lz = Math.floor(idx / absX) % absZ;
      const ly = Math.floor(idx / (absX * absZ));
      const wx = originX + lx;
      const wy = originY + ly;
      const wz = originZ + lz;
      if (wx < minX) minX = wx;
      if (wy < minY) minY = wy;
      if (wz < minZ) minZ = wz;
      if (wx > maxX) maxX = wx;
      if (wy > maxY) maxY = wy;
      if (wz > maxZ) maxZ = wz;
      placed.push({ x: wx, y: wy, z: wz, state });
    }
  }

  if (placed.length === 0) throw new Error('.litematic 不包含任何非空气方块');
  const cells = new Map<string, string>();
  for (const b of placed) {
    cells.set(`${b.x - minX},${b.y - minY},${b.z - minZ}`, b.state);
  }
  return {
    format: 'litematic',
    sourceName,
    sizeX: maxX - minX + 1,
    sizeY: maxY - minY + 1,
    sizeZ: maxZ - minZ + 1,
    cells,
  };
}

/** 解析 Sponge `.schem` v2 / v3（VarInt BlockData）。 */
function decodeSpongeSchem(root: Record<string, NbtValue>, fallbackName: string): RawVoxelGrid {
  const holder = asCompound(root.Schematic) ?? root;
  const width = asNumber(holder.Width);
  const height = asNumber(holder.Height);
  const length = asNumber(holder.Length);
  if (!width || !height || !length || width <= 0 || height <= 0 || length <= 0) {
    throw new Error('.schem 缺少有效 Width/Height/Length');
  }
  const blocksNode = asCompound(holder.Blocks);
  const paletteCompound = asCompound(blocksNode?.Palette ?? holder.Palette);
  const rawData = (blocksNode?.Data ?? holder.BlockData) as Uint8Array | undefined;
  if (!paletteCompound || !(rawData instanceof Uint8Array)) {
    throw new Error('.schem 缺少 Palette 或 BlockData');
  }

  const byIdx = new Map<number, string>();
  for (const [state, idxVal] of Object.entries(paletteCompound)) {
    const idx = asNumber(idxVal);
    if (idx !== null) byIdx.set(idx, state.includes(':') ? state : `minecraft:${state}`);
  }

  const cells = new Map<string, string>();
  const total = width * height * length;
  let cursor = 0;
  for (let i = 0; i < total && cursor < rawData.length; i++) {
    let val = 0;
    let shift = 0;
    for (;;) {
      if (cursor >= rawData.length) break;
      const b = rawData[cursor++]!;
      val |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) break;
      shift += 7;
      if (shift > 35) throw new Error('.schem BlockData VarInt 溢出');
    }
    const state = byIdx.get(val) ?? 'minecraft:air';
    const bare = state.split('[', 1)[0]!.replace(/^minecraft:/u, '');
    if (AIR_BLOCKS.has(bare)) continue;
    const x = i % width;
    const z = Math.floor(i / width) % length;
    const y = Math.floor(i / (width * length));
    cells.set(`${x},${y},${z}`, state);
  }

  if (cells.size === 0) throw new Error('.schem 不包含任何非空气方块');
  const meta = asCompound(holder.Metadata);
  const sourceName = (typeof meta?.Name === 'string' && meta.Name.trim()) || fallbackName;
  return { format: 'schem', sourceName, sizeX: width, sizeY: height, sizeZ: length, cells };
}

/** 解析原版结构方块 / MineColonies 标准 `.nbt`。 */
function decodeVanillaStructureNbt(root: Record<string, NbtValue>, fallbackName: string): RawVoxelGrid {
  const sizeArr = Array.isArray(root.size) ? root.size.map(asNumber) : null;
  if (!sizeArr || sizeArr.length !== 3 || sizeArr.some((n) => n === null || n <= 0)) {
    throw new Error('.nbt 结构文件缺少有效 size [x,y,z]');
  }
  const [sizeX, sizeY, sizeZ] = sizeArr as [number, number, number];
  const rawPalette = Array.isArray(root.palette)
    ? root.palette
    : Array.isArray(root.palettes) && Array.isArray(root.palettes[0])
      ? root.palettes[0] as NbtValue[]
      : null;
  const blocks = Array.isArray(root.blocks) ? root.blocks : null;
  if (!rawPalette || !blocks) {
    throw new Error('.nbt 结构文件缺少 palette 或 blocks');
  }

  const palette = rawPalette.map((entry) => {
    const c = asCompound(entry);
    return c ? formatPaletteEntry(c) : 'minecraft:air';
  });

  const cells = new Map<string, string>();
  for (const item of blocks) {
    const c = asCompound(item);
    if (!c) continue;
    const posArr = Array.isArray(c.pos) ? c.pos.map(asNumber) : null;
    const stateIdx = asNumber(c.state);
    if (!posArr || posArr.length !== 3 || stateIdx === null) continue;
    const [x, y, z] = posArr as [number, number, number];
    const state = palette[stateIdx] ?? 'minecraft:air';
    const bare = state.split('[', 1)[0]!.replace(/^minecraft:/u, '');
    if (AIR_BLOCKS.has(bare)) continue;
    cells.set(`${x},${y},${z}`, state);
  }

  if (cells.size === 0) throw new Error('.nbt 结构文件不包含任何非空气方块');
  const sourceName = (typeof root.author === 'string' && root.author.trim())
    ? `${fallbackName} (${root.author.trim()})`
    : fallbackName;
  return { format: 'nbt', sourceName, sizeX, sizeY, sizeZ, cells };
}

/** 自动检测并解析 `.litematic` / `.schem` / `.nbt` 二进制缓冲为 Cormy BlueprintSubmission。 */
export function importSchematicBuffer(
  raw: Buffer,
  fileHint: string,
  options: SchematicImportOptions,
): SchematicImportResult {
  const { value: root } = parseNbtBuffer(raw);
  const ext = path.extname(fileHint).toLowerCase();
  const baseName = path.basename(fileHint, ext) || options.key;

  let decoded: RawVoxelGrid;
  if (root.Regions && typeof root.Regions === 'object') {
    decoded = decodeLitematic(root, baseName);
  } else if (root.Schematic || (root.Width !== undefined && (root.BlockData !== undefined || root.Blocks !== undefined))) {
    decoded = decodeSpongeSchem(root, baseName);
  } else if (Array.isArray(root.size) && Array.isArray(root.blocks)) {
    decoded = decodeVanillaStructureNbt(root, baseName);
  } else {
    throw new Error(`无法识别蓝图文件格式（${fileHint}）；支持 Litematica .litematic、Sponge .schem、原版结构 .nbt`);
  }

  const rotate = options.rotate ?? 0;
  const turns = (rotate / 90) & 3;
  const outX = turns % 2 === 1 ? decoded.sizeZ : decoded.sizeX;
  const outY = decoded.sizeY;
  const outZ = turns % 2 === 1 ? decoded.sizeX : decoded.sizeZ;

  if (outX > SCHEMATIC_MAX_SIDE || outY > SCHEMATIC_MAX_SIDE || outZ > SCHEMATIC_MAX_SIDE) {
    throw new Error(`蓝图尺寸 ${outX}×${outY}×${outZ} 超出单边上限 ${SCHEMATIC_MAX_SIDE} 格；请选用较小建筑或拆分模块`);
  }
  const volume = outX * outY * outZ;
  if (volume > SCHEMATIC_MAX_VOLUME) {
    throw new Error(`蓝图外包体积 ${outX}×${outY}×${outZ}=${volume} 超出上限 ${SCHEMATIC_MAX_VOLUME} 格`);
  }

  const replaceMap = new Map<string, string>();
  for (const [from, to] of Object.entries(options.replace ?? {})) {
    replaceMap.set(from.replace(/^minecraft:/u, ''), to.replace(/^minecraft:/u, ''));
  }

  const palette: string[] = ['minecraft:structure_void'];
  const palIndex = new Map<string, number>([['minecraft:structure_void', 0]]);
  const idxOf = (state: string): number => {
    let idx = palIndex.get(state);
    if (idx === undefined) {
      idx = palette.length;
      palette.push(state);
      palIndex.set(state, idx);
    }
    return idx;
  };

  const layers: number[][][] = Array.from({ length: outY }, () =>
    Array.from({ length: outZ }, () => Array<number>(outX).fill(0)),
  );

  let solidBlocks = 0;
  let strippedTechnicalBlocks = 0;
  const warnings: string[] = [];

  for (const [key, origState] of decoded.cells) {
    const [sx, sy, sz] = key.split(',').map(Number) as [number, number, number];
    const bare = origState.split('[', 1)[0]!.replace(/^minecraft:/u, '');
    if (TECHNICAL_BLOCKS.has(bare)) {
      strippedTechnicalBlocks++;
      continue;
    }

    let state = origState;
    const swapped = replaceMap.get(bare);
    if (swapped) {
      const bracket = origState.indexOf('[');
      state = `minecraft:${swapped}${bracket >= 0 ? origState.slice(bracket) : ''}`;
    }
    state = rotateBlockStateCW(state, rotate);

    // Rotate coordinates clockwise around Y: (x, z) -> (sizeZ - 1 - z, x) per 90° CW turn
    let rx = sx;
    let rz = sz;
    let curW = decoded.sizeX;
    let curD = decoded.sizeZ;
    for (let t = 0; t < turns; t++) {
      const nx = curD - 1 - rz;
      const nz = rx;
      rx = nx;
      rz = nz;
      const tmp = curW;
      curW = curD;
      curD = tmp;
    }
    if (rx < 0 || rx >= outX || sy < 0 || sy >= outY || rz < 0 || rz >= outZ) continue;
    layers[sy]![rz]![rx] = idxOf(state);
    solidBlocks++;
  }

  if (solidBlocks === 0) {
    throw new Error('过滤空气与技术方块后没有剩余可施工方块');
  }
  if (strippedTechnicalBlocks > 0) {
    warnings.push(`已自动过滤 ${strippedTechnicalBlocks} 格技术/命令方块（structure_block/jigsaw/barrier 等）`);
  }

  const submission: SchematicBlueprintSubmission = {
    key: options.key,
    name: options.name?.trim() || decoded.sourceName,
    site_mode: options.siteMode ?? 'new',
    size_xyz: [outX, outY, outZ],
    axis_order: AXIS_ORDER,
    palette,
    layers,
  };

  return {
    format: decoded.format,
    sourceName: decoded.sourceName,
    submission,
    stats: {
      sizeXYZ: [outX, outY, outZ],
      solidBlocks,
      paletteSize: palette.length,
      strippedTechnicalBlocks,
      rotatedDeg: rotate,
    },
    warnings,
  };
}

const SCHEMATIC_EXTS = new Set(['.litematic', '.schem', '.nbt']);

export function defaultSchematicDirs(): string[] {
  const dirs: string[] = [];
  if (process.env.CORMY_SCHEMATICS_DIR?.trim()) {
    dirs.push(path.resolve(process.env.CORMY_SCHEMATICS_DIR.trim()));
  }
  dirs.push('I:\\Cormy\\schematics');
  dirs.push(path.resolve(process.cwd(), 'schematics'));
  return [...new Set(dirs)];
}

export function listLocalSchematics(extraDirs: readonly string[] = []): Array<{ name: string; fullPath: string; format: string; bytes: number }> {
  const dirs = [...new Set([...extraDirs, ...defaultSchematicDirs()])];
  const out: Array<{ name: string; fullPath: string; format: string; bytes: number }> = [];
  const seen = new Set<string>();
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (!SCHEMATIC_EXTS.has(ext)) continue;
      const fullPath = path.join(dir, entry.name);
      if (seen.has(fullPath)) continue;
      seen.add(fullPath);
      const stat = fs.statSync(fullPath);
      out.push({ name: entry.name, fullPath, format: ext.slice(1), bytes: stat.size });
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export function resolveSchematicFilePath(inputPath: string, extraDirs: readonly string[] = []): string | null {
  const trimmed = inputPath.trim();
  if (!trimmed) return null;
  if (path.isAbsolute(trimmed) && fs.existsSync(trimmed) && fs.statSync(trimmed).isFile()) {
    return trimmed;
  }
  for (const dir of [...new Set([...extraDirs, ...defaultSchematicDirs()])]) {
    const candidate = path.resolve(dir, trimmed);
    if (!candidate.startsWith(path.resolve(dir))) continue; // prevent path traversal outside schematic dir
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    for (const ext of SCHEMATIC_EXTS) {
      const withExt = candidate + ext;
      if (fs.existsSync(withExt) && fs.statSync(withExt).isFile()) return withExt;
    }
  }
  return null;
}

export function importSchematicFile(
  inputPath: string,
  options: SchematicImportOptions,
  extraDirs: readonly string[] = [],
): SchematicImportResult {
  const resolved = resolveSchematicFilePath(inputPath, extraDirs);
  if (!resolved) {
    const dirs = [...new Set([...extraDirs, ...defaultSchematicDirs()])];
    throw new Error(`找不到蓝图文件「${inputPath}」（已搜索：${dirs.join('、')}；支持 .litematic / .schem / .nbt）`);
  }
  const raw = fs.readFileSync(resolved);
  return importSchematicBuffer(raw, resolved, options);
}
