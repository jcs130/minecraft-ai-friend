/**
 * 跨重连/区块卸载保留的自建临时垫脚持久化账本。
 * 仅记录经原生放置证据确认的自建临时方块；恢复与清理时仍须经完整权限、方块身份与物理安全复核。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { SiteZone } from './pathfinder-perf.ts';
import { cellKey } from './works.ts';

export interface ScaffoldCell {
  name: string;
  stateId: number;
  site: string | null;
  at: number;
}

export interface ScaffoldHit extends ScaffoldCell {
  x: number;
  y: number;
  z: number;
}

type ScaffoldFile = Record<string, Record<string, ScaffoldCell>>;
type StoredScaffolds = { active: ScaffoldFile; legacy: Record<string, unknown> };

const MAX_PER_DIMENSION = 2048;
const SCOPE_VERSION = 'scaffold/v1';

export interface ScaffoldOwner {
  server: string;
  account: string;
}

export function scaffoldBookScope(owner: ScaffoldOwner, nativeWorld: string): string {
  return JSON.stringify([SCOPE_VERSION, owner.server, owner.account, nativeWorld]);
}

function isScopedKey(key: string): boolean {
  try {
    const fields: unknown = JSON.parse(key);
    return Array.isArray(fields) && fields.length === 4 && fields[0] === SCOPE_VERSION
      && fields.slice(1).every(value => typeof value === 'string' && value.length > 0);
  } catch { return false; }
}

function parseCellKey(key: string): [number, number, number] | null {
  const parts = key.split(',');
  if (parts.length !== 3) return null;
  const nums = parts.map(Number);
  return nums.every((n) => Number.isSafeInteger(n)) ? (nums as [number, number, number]) : null;
}

function parseFile(raw: string): StoredScaffolds {
  const active: ScaffoldFile = {};
  const legacy: Record<string, unknown> = Object.create(null);
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return { active, legacy };
  }
  if (typeof data !== 'object' || data === null) return { active, legacy };
  for (const [dim, cells] of Object.entries(data as Record<string, unknown>)) {
    // Old dimension-only keys cannot establish removal authority in multi-world servers.
    if (!isScopedKey(dim)) { legacy[dim] = cells; continue; }
    if (typeof cells !== 'object' || cells === null) continue;
    const kept: Record<string, ScaffoldCell> = {};
    for (const [key, value] of Object.entries(cells as Record<string, unknown>)) {
      if (!parseCellKey(key) || typeof value !== 'object' || value === null) continue;
      const entry = value as Partial<ScaffoldCell>;
      if (typeof entry.name !== 'string' || !entry.name
        || typeof entry.stateId !== 'number' || !Number.isSafeInteger(entry.stateId) || entry.stateId < 0) continue;
      kept[key] = {
        name: entry.name,
        stateId: entry.stateId,
        site: typeof entry.site === 'string' && entry.site ? entry.site : null,
        at: typeof entry.at === 'number' && Number.isFinite(entry.at) ? entry.at : 0,
      };
    }
    if (Object.keys(kept).length > 0) active[dim] = kept;
  }
  return { active, legacy };
}

function loadScaffolds(file: string | null): StoredScaffolds {
  if (!file || !existsSync(file)) return { active: {}, legacy: {} };
  try {
    return parseFile(readFileSync(file, 'utf8'));
  } catch {
    return { active: {}, legacy: {} };
  }
}

/** 找出坐标所属或紧邻外圈的蓝图工地键；超出所有工地外扩边距时返回 null。 */
export function matchingSiteZoneKey(
  zones: readonly SiteZone[],
  x: number,
  y: number,
  z: number,
  margin = 3,
): string | null {
  for (const zone of zones) {
    if (
      x >= zone.min[0] - margin && x <= zone.max[0] + margin
      && y >= zone.min[1] - 1 && y <= zone.max[1] + 2
      && z >= zone.min[2] - margin && z <= zone.max[2] + margin
    ) {
      return zone.key;
    }
  }
  return null;
}

export class ScaffoldBook {
  private entries: ScaffoldFile;
  private readonly legacy: Record<string, unknown>;

  constructor(private readonly file: string | null) {
    const { active, legacy } = loadScaffolds(file);
    this.entries = active;
    this.legacy = legacy;
  }

  note(
    dimension: string,
    x: number,
    y: number,
    z: number,
    name: string,
    stateId: number,
    site: string | null = null,
    now = Date.now(),
  ): void {
    const clean = name.replace(/^minecraft:/u, '');
    if (!clean || !isScopedKey(dimension) || !Number.isSafeInteger(stateId) || stateId < 0) return;
    const dim = (this.entries[dimension] ??= {});
    dim[cellKey(x, y, z)] = { name: clean, stateId, site, at: now };
    const keys = Object.keys(dim);
    if (keys.length > MAX_PER_DIMENSION) {
      keys.sort((a, b) => dim[a]!.at - dim[b]!.at);
      const dropCount = keys.length - MAX_PER_DIMENSION;
      for (let i = 0; i < dropCount; i++) delete dim[keys[i]!];
    }
    this.save();
  }

  at(dimension: string, x: number, y: number, z: number): ScaffoldCell | null {
    return this.entries[dimension]?.[cellKey(x, y, z)] ?? null;
  }

  has(dimension: string, x: number, y: number, z: number): boolean {
    return this.at(dimension, x, y, z) !== null;
  }

  forget(dimension: string, x: number, y: number, z: number): void {
    const dim = this.entries[dimension];
    if (!dim?.[cellKey(x, y, z)]) return;
    delete dim[cellKey(x, y, z)];
    if (Object.keys(dim).length === 0) delete this.entries[dimension];
    this.save();
  }

  forgetMany(dimension: string, cells: Iterable<{ x: number; y: number; z: number } | string>): void {
    const dim = this.entries[dimension];
    if (!dim) return;
    let changed = false;
    for (const cell of cells) {
      const key = typeof cell === 'string' ? cell : cellKey(cell.x, cell.y, cell.z);
      if (dim[key]) {
        delete dim[key];
        changed = true;
      }
    }
    if (!changed) return;
    if (Object.keys(dim).length === 0) delete this.entries[dimension];
    this.save();
  }

  list(dimension: string): ScaffoldHit[] {
    const dim = this.entries[dimension];
    if (!dim) return [];
    const out: ScaffoldHit[] = [];
    for (const [key, cell] of Object.entries(dim)) {
      const coords = parseCellKey(key);
      if (!coords) continue;
      out.push({ ...cell, x: coords[0], y: coords[1], z: coords[2] });
    }
    return out;
  }

  near(dimension: string, center: { x: number; y: number; z: number }, radius: number): ScaffoldHit[] {
    return this.list(dimension).filter((hit) =>
      Math.hypot(hit.x + 0.5 - center.x, hit.y + 0.5 - center.y, hit.z + 0.5 - center.z) <= radius);
  }

  forSite(
    dimension: string,
    siteKey: string,
    zones: readonly SiteZone[] = [],
    margin = 3,
  ): ScaffoldHit[] {
    const siteZones = zones.filter((zone) => zone.key === siteKey);
    return this.list(dimension).filter((hit) =>
      hit.site === siteKey || matchingSiteZoneKey(siteZones, hit.x, hit.y, hit.z, margin) === siteKey);
  }

  count(dimension?: string): number {
    if (dimension !== undefined) return Object.keys(this.entries[dimension] ?? {}).length;
    return Object.values(this.entries).reduce((sum, dim) => sum + Object.keys(dim).length, 0);
  }

  clear(): string {
    const n = this.count();
    this.entries = {};
    this.save();
    return n === 0 ? '临时垫脚账本是空的' : `临时垫脚账本已清空(${n} 格)`;
  }

  private save(): void {
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, `${JSON.stringify({ ...this.legacy, ...this.entries })}\n`, 'utf8');
  }
}
