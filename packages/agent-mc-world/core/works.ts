/**
 * 按维度与坐标持久化已完成成果，跨任务保留。
 * 寻路禁止在登记格头顶垫脚、也不挖登记格；显式挖掘与放置仍执行，并在回执中报告涉及的成果数量。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** 登记的四类。`blueprint` 是蓝图施工占的格,`built` 是手工 build 放置的方块,`farmland` 是锄成的耕地,`crop` 是种下的作物 */
type WorkKind = 'blueprint' | 'built' | 'farmland' | 'crop';

const WORK_KIND_ZH: Record<WorkKind, string> = {
  blueprint: '建成的蓝图', built: '自建方块', farmland: '耕地', crop: '作物',
};

interface WorkCell {
  kind: WorkKind;
  /** 登记那一刻这一格是什么(蓝图记材料名、耕地记 farmland、作物记作物方块名) */
  block: string;
  /** 蓝图记图名,别的为 null */
  site: string | null;
  /** 原生世界标识(用于多世界同名维度隔离;历史条目可能为 null) */
  world?: string | null;
  /** 登记时刻(epoch ms) */
  at: number;
}

/** 落盘形状:维度 → "x,y,z" → 一格 */
type WorksFile = Record<string, Record<string, WorkCell>>;

const WORK_KINDS = new Set<string>(['blueprint', 'built', 'farmland', 'crop']);

export function cellKey(x: number, y: number, z: number): string {
  return `${x},${y},${z}`;
}

export function normalizeWorksDimension(dimension: string): string {
  const clean = dimension.trim();
  return clean.startsWith('minecraft:') ? clean.slice('minecraft:'.length) : clean;
}

const SOIL_EVOLUTION = new Set(['dirt', 'grass_block', 'farmland', 'coarse_dirt', 'rooted_dirt', 'mycelium', 'podzol', 'dirt_path']);
const COPPER_STAGE_RE = /^(?:waxed_)?(?:exposed_|weathered_|oxidized_)?(.+)$/u;

export function matchesWorkBlock(recorded: string, live: string): boolean {
  if (recorded === live) return true;
  if (SOIL_EVOLUTION.has(recorded) && SOIL_EVOLUTION.has(live)) return true;
  if (`stripped_${recorded}` === live || recorded === `stripped_${live}`) return true;
  if (recorded.includes('copper') && live.includes('copper')) {
    const a = COPPER_STAGE_RE.exec(recorded)?.[1];
    const b = COPPER_STAGE_RE.exec(live)?.[1];
    if (a && b && a === b) return true;
  }
  return false;
}

function parseFile(raw: string): WorksFile {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof data !== 'object' || data === null) return {};
  const out: WorksFile = {};
  for (const [dim, cells] of Object.entries(data as Record<string, unknown>)) {
    if (typeof cells !== 'object' || cells === null) continue;
    const kept: Record<string, WorkCell> = {};
    for (const [key, v] of Object.entries(cells as Record<string, unknown>)) {
      const c = v as Partial<WorkCell>;
      if (!WORK_KINDS.has(String(c.kind)) || typeof c.block !== 'string') continue;
      kept[key] = {
        kind: c.kind as WorkKind,
        block: c.block,
        site: typeof c.site === 'string' ? c.site : null,
        world: typeof c.world === 'string' && c.world.trim() ? c.world : null,
        at: typeof c.at === 'number' ? c.at : 0,
      };
    }
    if (Object.keys(kept).length > 0) {
      const normDim = normalizeWorksDimension(dim);
      out[normDim] = { ...(out[normDim] ?? {}), ...kept };
    }
  }
  return out;
}

export function loadWorks(file: string | null): WorksFile {
  if (!file || !existsSync(file)) return {};
  try {
    const raw = readFileSync(file, 'utf8').trim();
    return raw ? parseFile(raw) : {};
  } catch {
    return {};
  }
}

export interface WorkHit extends WorkCell {
  x: number;
  y: number;
  z: number;
}

export interface WorkSiteSummary {
  site: string;
  kinds: WorkKind[];
  cellCount: number;
  bbox: { min: [number, number, number]; max: [number, number, number] };
  world: string | null;
  lastAt: number;
}

export class WorksBook {
  private works: WorksFile;

  constructor(private readonly file: string | null) {
    this.works = loadWorks(file);
  }

  /** 登记一格。同一格重登(耕地被踩回去又锄一遍)覆盖旧的,时刻跟着刷新 */
  note(dimension: string, x: number, y: number, z: number, cell: Omit<WorkCell, 'at'>, now = Date.now()): void {
    const dim = (this.works[normalizeWorksDimension(dimension)] ??= {});
    dim[cellKey(x, y, z)] = { ...cell, world: cell.world ?? null, at: now };
    this.save();
  }

  /** 一批一起登记(蓝图完工):只落一次盘 */
  noteMany(
    dimension: string,
    cells: ReadonlyArray<{ x: number; y: number; z: number } & Omit<WorkCell, 'at'>>,
    now = Date.now(),
  ): void {
    if (cells.length === 0) return;
    const dim = (this.works[normalizeWorksDimension(dimension)] ??= {});
    for (const c of cells) {
      dim[cellKey(c.x, c.y, c.z)] = { kind: c.kind, block: c.block, site: c.site, world: c.world ?? null, at: now };
    }
    this.save();
  }

  at(dimension: string, x: number, y: number, z: number): WorkCell | null {
    return this.works[normalizeWorksDimension(dimension)]?.[cellKey(x, y, z)] ?? null;
  }

  has(dimension: string, x: number, y: number, z: number): boolean {
    return this.at(dimension, x, y, z) !== null;
  }

  /** True only when this cell was recorded in the exact same native world with a matching/evolved block. */
  isVerifiedOwn(
    dimension: string,
    x: number,
    y: number,
    z: number,
    blockName: string,
    worldKey: string | null,
  ): boolean {
    if (!worldKey) return false;
    const cell = this.at(dimension, x, y, z);
    if (!cell || !cell.world) return false;
    return cell.world === worldKey && matchesWorkBlock(cell.block, blockName);
  }

  /** True when this cell belongs to the named blueprint site in the same native world or legacy untagged record. */
  isSiteWork(
    dimension: string,
    x: number,
    y: number,
    z: number,
    siteKey: string,
    worldKey: string | null,
  ): boolean {
    const cell = this.at(dimension, x, y, z);
    if (!cell || cell.site !== siteKey) return false;
    return cell.world === null || (worldKey !== null && cell.world === worldKey);
  }

  /** 这一批格子里哪些在登记上;按传入顺序返回 */
  inCells(
    dimension: string,
    cells: ReadonlyArray<{ x: number; y: number; z: number }>,
  ): WorkHit[] {
    const dim = this.works[normalizeWorksDimension(dimension)];
    if (!dim) return [];
    const out: WorkHit[] = [];
    for (const c of cells) {
      const hit = dim[cellKey(c.x, c.y, c.z)];
      if (hit) out.push({ ...hit, x: c.x, y: c.y, z: c.z });
    }
    return out;
  }

  /** 显式认领旧版无 world 标记的记录；不会放宽 isVerifiedOwn 的严格校验。 */
  claimLegacyWorld(dimension: string, worldKey: string, filterSites?: ReadonlySet<string>): number {
    if (!worldKey) return 0;
    const dim = this.works[normalizeWorksDimension(dimension)];
    if (!dim) return 0;
    let claimed = 0;
    for (const cell of Object.values(dim)) {
      if (cell.world !== null) continue;
      if (filterSites && filterSites.size > 0 && (!cell.site || !filterSites.has(cell.site))) continue;
      cell.world = worldKey;
      claimed++;
    }
    if (claimed > 0) this.save();
    return claimed;
  }

  /** 显式认领指定坐标框内（如已确认蓝图工地内）的旧版无 world 标记记录。 */
  claimLegacyInBox(
    dimension: string,
    worldKey: string,
    min: readonly [number, number, number],
    max: readonly [number, number, number],
  ): number {
    if (!worldKey) return 0;
    const dim = this.works[normalizeWorksDimension(dimension)];
    if (!dim) return 0;
    let claimed = 0;
    for (const [k, cell] of Object.entries(dim)) {
      if (cell.world !== null) continue;
      const parts = k.split(',');
      if (parts.length !== 3) continue;
      const x = Number(parts[0]), y = Number(parts[1]), z = Number(parts[2]);
      if (x >= min[0] && x <= max[0] && y >= min[1] && y <= max[1] && z >= min[2] && z <= max[2]) {
        cell.world = worldKey;
        claimed++;
      }
    }
    if (claimed > 0) this.save();
    return claimed;
  }

  /** 撤销一格的登记:她把它拆了/挖了,登记不该留着骗下一次 */
  forget(dimension: string, x: number, y: number, z: number): void {
    const norm = normalizeWorksDimension(dimension);
    const dim = this.works[norm];
    if (!dim?.[cellKey(x, y, z)]) return;
    delete dim[cellKey(x, y, z)];
    if (Object.keys(dim).length === 0) delete this.works[norm];
    this.save();
  }

  /** Summarize persisted work clusters near an optional anchor in `dimension`. */
  summarizeSites(
    dimension: string,
    near?: { x: number; y: number; z: number },
    maxRadius = 48,
  ): WorkSiteSummary[] {
    const dim = this.works[normalizeWorksDimension(dimension)];
    if (!dim) return [];
    const groups = new Map<string, {
      site: string;
      kinds: Set<WorkKind>;
      cellCount: number;
      min: [number, number, number];
      max: [number, number, number];
      world: string | null;
      lastAt: number;
    }>();
    for (const [k, cell] of Object.entries(dim)) {
      const parts = k.split(',');
      if (parts.length !== 3) continue;
      const x = Number(parts[0]), y = Number(parts[1]), z = Number(parts[2]);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
      if (near && Math.hypot(x - near.x, y - near.y, z - near.z) > maxRadius) continue;
      const site = cell.site?.trim()
        || `${cell.kind}_${Math.floor(x / 16)}_${Math.floor(z / 16)}`;
      let entry = groups.get(site);
      if (!entry) {
        entry = {
          site,
          kinds: new Set<WorkKind>([cell.kind]),
          cellCount: 1,
          min: [x, y, z],
          max: [x, y, z],
          world: cell.world ?? null,
          lastAt: cell.at,
        };
        groups.set(site, entry);
      } else {
        entry.kinds.add(cell.kind);
        entry.cellCount++;
        if (x < entry.min[0]) entry.min[0] = x;
        if (y < entry.min[1]) entry.min[1] = y;
        if (z < entry.min[2]) entry.min[2] = z;
        if (x > entry.max[0]) entry.max[0] = x;
        if (y > entry.max[1]) entry.max[1] = y;
        if (z > entry.max[2]) entry.max[2] = z;
        if (!entry.world && cell.world) entry.world = cell.world;
        if (cell.at > entry.lastAt) entry.lastAt = cell.at;
      }
    }
    return [...groups.values()]
      .sort((a, b) => b.cellCount - a.cellCount || b.lastAt - a.lastAt)
      .slice(0, 16)
      .map(g => ({
        site: g.site,
        kinds: [...g.kinds],
        cellCount: g.cellCount,
        bbox: { min: g.min, max: g.max },
        world: g.world,
        lastAt: g.lastAt,
      }));
  }

  /** Site anchors only. Never treat the placement ledger itself as proof of completion. */
  recentManualBuild(dimension: string, world: string, since: number): Array<[number, number, number]> {
    const cells = Object.entries(this.works[normalizeWorksDimension(dimension)] ?? {})
      .filter(([,r]) => r.kind === 'built' && r.at >= since && r.world === world
        && !/(?:torch|lantern|sign|flower|button|ladder|chest|crafting_table|furnace)$/.test(r.block))
      .sort((a,b)=>b[1].at-a[1].at).slice(0,1024);
    return cells.map(([key]) => key.split(',').map(Number) as [number, number, number]);
  }

  count(dimension?: string): number {
    if (dimension !== undefined) return Object.keys(this.works[normalizeWorksDimension(dimension)] ?? {}).length;
    return Object.values(this.works).reduce((n, d) => n + Object.keys(d).length, 0);
  }

  stat(): string {
    const n = this.count();
    if (!this.file || !existsSync(this.file)) return n === 0 ? '(无文件)' : `${n} 格(未落盘)`;
    const kb = (statSync(this.file).size / 1024).toFixed(1);
    return `${n} 格 / ${kb}KB`;
  }

  clear(): string {
    const n = this.count();
    this.works = {};
    if (this.file) {
      mkdirSync(dirname(this.file), { recursive: true });
      writeFileSync(this.file, '{}\n', 'utf8');
    }
    return n === 0 ? '成果登记是空的' : `成果登记已清空(${n} 格)`;
  }

  private save(): void {
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(this.works)}\n`, 'utf8');
    renameSync(tmp, this.file);
  }
}

/**
 * 「这一框里有你 N 格登记的耕地/作物」那句。按类别合并计数,各报最早那一笔的时刻;
 * 一格都没有返回 null(不出这一行)。
 */
export function worksNote(hits: readonly WorkHit[], clock: (ms: number) => string): string | null {
  if (hits.length === 0) return null;
  const byKind = new Map<WorkKind, { n: number; at: number }>();
  for (const h of hits) {
    const cur = byKind.get(h.kind);
    if (cur) { cur.n++; cur.at = Math.min(cur.at, h.at); } else byKind.set(h.kind, { n: 1, at: h.at });
  }
  const bits = [...byKind].map(([kind, v]) => `${v.n} 格${WORK_KIND_ZH[kind]}(记于 ${clock(v.at)})`);
  return `这一框里有你${bits.join('、')}`;
}
