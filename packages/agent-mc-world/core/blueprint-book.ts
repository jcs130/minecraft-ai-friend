import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  AXIS_ORDER, type BlueprintLabel, type NormalizedBlueprint, type PositionXYZ, type SizeXYZ,
  type VoxelMetrics,
} from './blueprint.ts';
import {
  acceptBlueprint, billForSteps, blueprintProgress, type BlueprintBillLine, type BlueprintPlan, type BlueprintStep,
} from './blueprint-plan.ts';
import {
  blueprintContentHash, createBlueprintVersion, createBlueprintVersionId,
  type BlueprintVersionIdentity,
} from './blueprint-resource.ts';
import type { SkillCall } from './skills.ts';
import type { BlueprintSurvey } from './executor.ts';
import { zhName } from './names.ts';
import { normalizeDimension } from './escape.ts';


// mc_blueprint：蓝图设计与施工绑定。

/**
 * 蓝图项目（含同名设计、修订及材料替换）仅在原服原世界复用。通用模板另由 catalog 提供。
 * 施工绑定（锚点、游标）按 realmKey 隔离；旧世界绑定保留，切回后可继续访问。
 * PwsrTables 只登记公告与现状视图，不持有设计数据。
 */
export interface BlueprintDesign {
  key: string;
  name: string | null;
  /** 每次保存都新建；同内容重复保存也是两个版本。 */
  versionId: string;
  /** 规范化矩阵的 SHA-256；标签、时间与施工进度不参与。 */
  contentHash: string;
  /** 后台构思交稿时绑定不可变 job id；前台直接保存为 null。 */
  sourceJobId: string | null;
  /** Only set by the one-wide terrain planner. Never inferred from a key. */
  pavedTrail?: true;
  blueprint: NormalizedBlueprint;
  plan: BlueprintPlan;
  metrics: VoxelMetrics;
  savedAt: number;
  /** 本进程从 data/ 缓存装回来的(连接回执要把这件事说出来) */
  restored: boolean;
}

/** 施工游标反映上次施工的进度，不持续回读世界；回执须注明读数时点。 */
export const CURSOR_AS_OF = '截至上次施工';

const RESERVE_MAX_AGE = 24 * 60 * 60 * 1_000;
const RESERVE_MAX_ITEMS = 128;
type ReserveHistory = { at: number; scope: string; rows: [string, number][] };

/** Reject the entire reading on corruption. A partial list could release protected supplies. */
function validReserveRows(design: BlueprintDesign, rows: [string, number][]): boolean {
  if (!Array.isArray(rows) || !rows.length || rows.length > RESERVE_MAX_ITEMS) return false;
  const limits = new Map(billForSteps(design.plan.steps).lines.map(line => [line.item, line.need]));
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== 2) return false;
    const [item, need] = row;
    if (typeof item !== 'string' || item.length > 128 || !Number.isSafeInteger(need)
      || need < 1 || need > (limits.get(item) ?? 0)) return false;
    limits.delete(item);
  }
  return true;
}

/** 一张图在某个世界里的施工绑定。游标 = 已完成的 IR 步数(从头连着那些)，另记录实测已完成步数/格数。 */
interface BlueprintBinding {
  dimension: string;
  anchor: PositionXYZ;
  cursor: number;
  doneSteps?: number;
  matchedCells?: number;
  totalCells?: number;
  at: number;
  survey: BlueprintSurvey | null;
  startedAt: number | null;
  /** First real start of a material-only continuation at the same site.
   * Never authorizes a build or verifies the current revision. */
  continuedFrom?: number;
  /** Retain protection across a new revision, without carrying over progress. */
  protectExisting?: boolean;
  reserveHistory?: ReserveHistory;
}

/** 缓存文件里一份设计的样子:palette 编码,与她交上来的 save 同形 */
interface CachedBlueprint {
  key: string;
  name: string | null;
  savedAt: number;
  version_id?: string;
  content_hash?: string;
  source_job_id?: string | null;
  paved_trail?: true;
  size_xyz: SizeXYZ;
  site_mode?: 'new' | 'retrofit';
  axis_order: string;
  palette: string[];
  layers: number[][][];
}

interface BlueprintCacheFile {
  version: 3 | 4;
  /** v4 keeps each editable design alongside its own map, not in the shared catalog. */
  projects?: Record<string, CachedBlueprint[]>;
  designs: CachedBlueprint[];
  /** realmKey → dimension → 键 → 绑定 */
  sites: Record<string, Record<string, Record<string, BlueprintBinding>>>;
}

/**
 * 规范化蓝图 → palette 编码(落盘用)。索引矩阵避免重复写完整状态串，读回时
 * 原路再走一遍受理管线。
 */
export function encodeBlueprint(bp: NormalizedBlueprint): Omit<CachedBlueprint, 'key' | 'name' | 'savedAt'> {
  const index = new Map<string, number>();
  const palette: string[] = [];
  const layers = bp.layers.map((layer) => layer.map((row) => row.map((state) => {
    let at = index.get(state);
    if (at === undefined) {
      at = palette.length;
      index.set(state, at);
      palette.push(state);
    }
    return at;
  })));
  return {
    size_xyz: [...bp.size_xyz],
    site_mode: bp.site_mode,
    axis_order: AXIS_ORDER,
    palette,
    layers,
  };
}

/** 三分账单要的两栏库存;账本口径全是「上次看见」,措辞照此 */
export interface BlueprintStock {
  carried: Record<string, number>;
  stored: Record<string, number>;
}

/**
 * 蓝图表:装载的设计 + 各世界的施工绑定 + data/ 缓存。
 *
 * 落盘生态照 chests.json 那一份(同步写、坏文件当没有、file=null 时纯内存)。
 */
export class BlueprintBook {
  private readonly projects = new Map<string, Map<string, BlueprintDesign>>();
  private projectSpace(realm: string, dimension: string) {
    return JSON.stringify([realm, normalizeDimension(dimension)]);
  }
  private readonly legacyDesigns = new Map<string, BlueprintDesign>();
  private get designs() {
    const key = this.projectSpace(this.currentRealm, this.currentDimension);
    let space = this.projects.get(key);
    if (!space) this.projects.set(key, space = new Map());
    return space;
  }
  protected readonly sites = new Map<string, Map<string, Map<string, BlueprintBinding>>>();
  /** 当前世界的命名空间键;空串 = 还没认过世界(她连上之前交的图落在这里) */
  protected currentRealm = '';
  protected currentDimension = 'minecraft:overworld';

  constructor(
    protected readonly file: string | null,
    /** 三分账单的两栏库存;拿不到(没连上服务器)给空表 */
    protected readonly stock: () => BlueprintStock = () => ({ carried: {}, stored: {} }),
    protected readonly warn: (msg: string, data?: unknown) => void = () => {},
    private readonly resolveReserveScope?: () => string | undefined,
  ) {
    this.load();
  }

  /** 切到某个世界的施工命名空间(旧世界那一份原样留着) */
  useRealm(key: string, dimension = 'minecraft:overworld'): void {
    this.currentRealm = key;
    this.currentDimension = normalizeDimension(dimension);
  }

  get realm(): string {
    return this.currentRealm;
  }

  get dimension(): string {
    return this.currentDimension;
  }

  get(key: string): BlueprintDesign | undefined {
    return this.designs.get(key);
  }

  list(): BlueprintDesign[] {
    return [...this.designs.values()].sort((a, b) => a.savedAt - b.savedAt);
  }

  keys(): string[] {
    return this.list().map((d) => d.key);
  }

  /** 本进程从缓存装回来的份数(连接回执那一句) */
  restoredCount(): number {
    return this.list().filter((d) => d.restored).length;
  }

  /** 整图覆盖撤销旧工地；局部修订只保留锚点，施工与调查证据都须重新读取。 */
  save(label: BlueprintLabel, accepted: {
    blueprint: NormalizedBlueprint;
    plan: BlueprintPlan;
    metrics: VoxelMetrics;
  }, identity: BlueprintVersionIdentity = createBlueprintVersion(accepted.blueprint), sourceJobId: string | null = null,
  at = Date.now(), options?: { preserveAnchors?: boolean; continueWork?: boolean; pavedTrail?: boolean }): BlueprintDesign {
    if (!identity.versionId.trim() || identity.contentHash !== blueprintContentHash(accepted.blueprint)) {
      throw new Error('蓝图版本身份与规范化内容不一致');
    }
    const design: BlueprintDesign = {
      key: label.key,
      name: label.name,
      versionId: identity.versionId,
      contentHash: identity.contentHash,
      sourceJobId,
      ...(options?.pavedTrail && accepted.blueprint.site_mode==='retrofit' ? {pavedTrail:true as const} : {}),
      blueprint: accepted.blueprint,
      plan: accepted.plan,
      metrics: accepted.metrics,
      savedAt: at,
      restored: false,
    };
    const replaced = this.designs.has(label.key);
    this.designs.set(label.key, design);
    if (replaced) {
      const space = this.space(this.currentRealm, this.currentDimension);
      const binding = space.get(label.key);
      if (binding && options?.preserveAnchors) {
        space.set(label.key, {
          dimension: binding.dimension,
          anchor: binding.anchor,
          cursor: 0,
          at,
          survey: null,
          // A change of material in the unbuilt part keeps the same job. The
          // new version still invalidates every quantity, survey and receipt.
          startedAt: null,
          ...(options.continueWork && (binding.continuedFrom ?? binding.startedAt)!=null
            ? {continuedFrom:binding.continuedFrom ?? binding.startedAt!} : {}),
          ...(binding.startedAt !== null || binding.protectExisting ? { protectExisting: true } : {}),
        });
      } else space.delete(label.key);
    }
    this.persist();
    return design;
  }

  /** 仅卸载本工地，其他世界同名设计及绑定不变。 */
  unload(key: string): { had: boolean; boundHere: boolean } {
    const had = this.designs.delete(key);
    const boundHere = this.space(this.currentRealm, this.currentDimension).delete(key);
    if (had || boundHere) this.persist();
    return { had, boundHere };
  }

  binding(key: string): BlueprintBinding | undefined {
    return this.sites.get(this.currentRealm)?.get(this.currentDimension)?.get(key);
  }

  private reserveScope(design: BlueprintDesign, site: BlueprintBinding): string | undefined {
    const owner = this.resolveReserveScope?.();
    if (!owner || !this.currentRealm || site.dimension !== this.currentDimension
      || site.startedAt === null || !Number.isSafeInteger(site.startedAt)
      || !site.anchor.every(Number.isSafeInteger)) return;
    return createHash('sha256').update(JSON.stringify([owner, this.currentRealm, this.currentDimension,
      design.key, design.versionId, design.contentHash, site.anchor, site.startedAt])).digest('hex');
  }

  /** Only a complete on-site reading may replace this one historical reservation. */
  rememberReserveBill(key: string, lines: readonly { item: string; need: number }[], now = Date.now()): void {
    const site = this.binding(key), design = this.get(key);
    if (!site || !design || site.startedAt === null || !Number.isSafeInteger(now) || now < site.startedAt
      || !Array.isArray(lines) || lines.length > RESERVE_MAX_ITEMS) return;
    const scope = this.reserveScope(design, site);
    if (!scope) return;
    const rows: [string, number][] = [];
    for (const line of lines) {
      if (!line || !Number.isSafeInteger(line.need) || line.need < 0) return;
      if (line.need > 0) rows.push([line.item, line.need]);
    }
    const prev = site.reserveHistory;
    if (!rows.length) {
      if (prev?.scope !== scope) return;
      delete site.reserveHistory;
    } else {
      if (!validReserveRows(design, rows)) return;
      // Passive rechecks often see the same site. Avoid rewriting the whole book on every poll.
      if (prev?.scope === scope && now >= prev.at && now - prev.at < 60_000
        && rows.length === prev.rows.length && rows.every(([id, n], i) =>
          id === prev.rows[i][0] && n === prev.rows[i][1])) return;
      site.reserveHistory = { scope, at: now, rows };
    }
    this.persist();
  }

  /** Inventory protection only. These counts never establish a material shortage or progress. */
  reserveBill(key: string, now = Date.now()): { item: string; need: number }[] | undefined {
    const site = this.binding(key), saved = site?.reserveHistory;
    if (!site || !saved || site.startedAt === null || saved.at < site.startedAt
      || !Number.isSafeInteger(now) || saved.at > now || now - saved.at >= RESERVE_MAX_AGE) return;
    const design = this.get(key);
    if (!design || saved.scope !== this.reserveScope(design, site)) return;
    return saved.rows.map(([item, need]) => ({ item, need }));
  }

  /** Return all bound blueprints in the active realm & dimension paired with design metadata. */
  listBindings(): Array<{
    key: string;
    name: string | null;
    dimension: string;
    anchor: PositionXYZ;
    size: SizeXYZ;
    cursor: number;
    total: number;
    pct: number;
    doneSteps: number;
    matchedCells: number | null;
    totalCells: number;
    updatedAt: number;
    startedAt: number | null;
  }> {
    const space = this.sites.get(this.currentRealm)?.get(this.currentDimension);
    if (!space) return [];
    const out: Array<{
      key: string;
      name: string | null;
      dimension: string;
      anchor: PositionXYZ;
      size: SizeXYZ;
      cursor: number;
      total: number;
      pct: number;
      doneSteps: number;
      matchedCells: number | null;
      totalCells: number;
      updatedAt: number;
      startedAt: number | null;
    }> = [];
    for (const [key, bound] of space.entries()) {
      const design = this.designs.get(key);
      if (!design) continue;
      const eff = this.effectiveProgress(design, bound);
      out.push({
        key,
        name: design.name,
        dimension: bound.dimension,
        anchor: [...bound.anchor] as PositionXYZ,
        size: [...design.blueprint.size_xyz] as SizeXYZ,
        cursor: bound.cursor,
        total: design.plan.steps.length,
        pct: eff.pct,
        doneSteps: eff.doneSteps,
        matchedCells: eff.matchedCells,
        totalCells: eff.totalCells,
        updatedAt: bound.at,
        startedAt: bound.startedAt,
      });
    }
    return out;
  }

  /** Return bound blueprint metadata if `pos` falls inside an active/bound design footprint here. */
  siteAt(pos: PositionXYZ): { key: string; name: string | null; anchor: PositionXYZ; cursor: number; total: number } | null {
    const space = this.sites.get(this.currentRealm)?.get(this.currentDimension);
    if (!space) return null;
    for (const [key, bound] of space.entries()) {
      const design = this.designs.get(key);
      if (!design) continue;
      const [sx, sy, sz] = design.blueprint.size_xyz;
      const [ax, ay, az] = bound.anchor;
      if (pos[0] >= ax && pos[0] < ax + sx
        && pos[1] >= ay && pos[1] < ay + sy
        && pos[2] >= az && pos[2] < az + sz) {
        return {
          key,
          name: design.name,
          anchor: bound.anchor,
          cursor: bound.cursor,
          total: design.plan.steps.length,
        };
      }
    }
    return null;
  }

  hasBinding(key: string): boolean {
    return !!this.binding(key);
  }

  /** 首次开工登记锚点(realm 域);再给一个不同的锚点 = 换地方重盖,游标归零 */
  bind(key: string, anchor: PositionXYZ, at = Date.now()): void {
    const prev = this.binding(key);
    const moved = !prev || prev.anchor.some((v, i) => v !== anchor[i]);
    this.space(this.currentRealm, this.currentDimension).set(key, {
      dimension: this.currentDimension,
      anchor: [...anchor] as PositionXYZ,
      ...(!moved && { doneSteps: prev.doneSteps, matchedCells: prev.matchedCells, totalCells: prev.totalCells }),
      cursor: moved ? 0 : prev.cursor,
      at,
      survey: moved ? null : prev.survey,
      startedAt: moved ? at : (prev.startedAt ?? at),
      ...(!moved && prev.continuedFrom!=null ? {continuedFrom:prev.continuedFrom} : {}),
      ...(!moved && prev.reserveHistory ? { reserveHistory: prev.reserveHistory } : {}),
    });
    this.persist();
  }

  /** 改造模式只登记探测锚点与现场账，不把它算作开工。 */
  survey(key: string, anchor: PositionXYZ, result: BlueprintSurvey): void {
    const prev = this.binding(key);
    const moved = !prev || prev.anchor.some((v, i) => v !== anchor[i]);
    this.space(this.currentRealm, this.currentDimension).set(key, {
      dimension: this.currentDimension,
      anchor: [...anchor] as PositionXYZ,
      ...(!moved && { doneSteps: prev.doneSteps, matchedCells: prev.matchedCells, totalCells: prev.totalCells }),
      cursor: moved ? 0 : prev.cursor,
      at: result.at,
      survey: result,
      startedAt: moved ? null : prev.startedAt,
      ...(!moved && prev.continuedFrom!=null ? {continuedFrom:prev.continuedFrom} : {}),
      ...(!moved && prev.protectExisting ? { protectExisting: true } : {}),
      ...(!moved && prev.reserveHistory ? { reserveHistory: prev.reserveHistory } : {}),
    });
    this.persist();
  }

  /** 进度游标与实测匹配格数写回。**纯机械变化**:落盘归落盘,回执那边一个字都不许催她写笔记 (PWSR 收紧第二条)。 */
  progress(
    key: string,
    cursor: number,
    metrics?: { doneSteps?: number; matchedCells?: number; totalCells?: number },
  ): void {
    const prev = this.binding(key);
    if (!prev) return;
    const nextDone = metrics?.doneSteps ?? prev.doneSteps;
    const nextMatched = metrics?.matchedCells ?? prev.matchedCells;
    const nextTotal = metrics?.totalCells ?? prev.totalCells;
    if (prev.cursor === cursor && prev.doneSteps === nextDone
      && prev.matchedCells === nextMatched && prev.totalCells === nextTotal) return;
    this.space(this.currentRealm, this.currentDimension).set(key, {
      ...prev,
      cursor,
      at: Date.now(),
      ...(nextDone !== undefined ? { doneSteps: nextDone } : {}),
      ...(nextMatched !== undefined ? { matchedCells: nextMatched } : {}),
      ...(nextTotal !== undefined ? { totalCells: nextTotal } : {}),
    });
    this.persist();
  }

  /** 真实完工百分比：当游标被中层单步卡住但后层已实测建好时，按实测 matchedCells/totalCells 展示真实进度。 */
  effectiveProgress(design: BlueprintDesign, bound: BlueprintBinding | undefined): {
    pct: number;
    doneSteps: number;
    matchedCells: number | null;
    totalCells: number;
  } {
    const cursor = bound?.cursor ?? 0;
    const p = blueprintProgress(design.plan.steps, cursor);
    const doneSteps = Math.max(p.steps.done, bound?.doneSteps ?? 0);
    const totalCells = bound?.totalCells && bound.totalCells > 0 ? bound.totalCells : design.plan.placeCells;
    const matchedCells = typeof bound?.matchedCells === 'number' && bound.matchedCells >= 0
      ? Math.min(totalCells, bound.matchedCells)
      : null;
    const ratio = matchedCells !== null && totalCells > 0
      ? matchedCells / totalCells
      : p.ratio;
    const clampedDoneSteps = Math.min(p.steps.total, doneSteps);
    const allStepsDone = p.steps.total > 0 ? clampedDoneSteps >= p.steps.total : true;
    const allCellsDone = matchedCells === null ? allStepsDone : matchedCells >= totalCells;
    const rawPct = Math.round(ratio * 100);
    // 只要还有未完成步骤或未齐格，绝不四舍五入虚报 100%，避免「99%→100%→99%」来回横跳。
    const pct = allStepsDone && allCellsDone
      ? 100
      : Math.min(99, Math.max(0, rawPct));
    return {
      pct,
      doneSteps: clampedDoneSteps,
      matchedCells,
      totalCells,
    };
  }

  /** Compact, stable reminder. Every entry comes from the active map's binding
   * table. A completed cursor is historical, not authority to remove blocks. */
  nearbyRecord(pos: { x:number; y:number; z:number }, active: string | null, goals: ReadonlySet<string>): string | null {
    const near = this.listBindings().filter(b => Math.hypot(
      b.anchor[0] + b.size[0]/2 - pos.x, b.anchor[1] + b.size[1]/2 - pos.y,
      b.anchor[2] + b.size[2]/2 - pos.z) <= 56);
    if (!near.length) return null;
    const rank = (b: typeof near[number]) => b.key === active ? 0 : goals.has(b.key) && b.pct < 100 ? 1
      : b.startedAt !== null && b.pct < 100 ? 2 : goals.has(b.key) ? 3 : 4;
    // Do not reorder on sub-block player motion. Explicit queries still
    // contain each name, footprint and binding, including dormant projects.
    const focus = near.sort((a,b) => rank(a)-rank(b) || b.updatedAt-a.updatedAt || a.key.localeCompare(b.key))[0]!;
    if (rank(focus) === 4) return `蓝图绑定${near.length}处，详查 mc_blueprint`;
    const state = focus.startedAt === null ? '未开工' : focus.matchedCells === null
      ? `上次游标${focus.cursor}/${focus.total}，待核`
      : `上次匹配${focus.matchedCells}/${focus.totalCells}格`;
    return `蓝图${focus.key}[${focus.anchor.join(',')}] ${state}`
      + (near.length > 1 ? `，另${near.length-1}处` : '');
  }

  siteFacts(): string {
    const lines = this.list().flatMap(design => {
      const bound = this.binding(design.key);
      if (!bound) return [];
      const far = bound.anchor.map((n, axis) => n + design.blueprint.size_xyz[axis] - 1);
      const eff = this.effectiveProgress(design, bound);
      const matchStr = eff.matchedCells !== null ? `，实测 ${eff.pct}%（${eff.matchedCells}/${eff.totalCells} 格）` : '';
      return [`key=${JSON.stringify(design.key)} 版本=${design.versionId}，原点 (${bound.anchor.join(', ')})，` +
        `设计方块范围 (${bound.anchor.join(', ')})–(${far.join(', ')})，` +
        `施工游标 ${bound.cursor}/${design.plan.steps.length}${matchStr}（${CURSOR_AS_OF}）`];
    });
    return lines.length
      ? `当前维度的已绑定蓝图设计记录：\n${lines.join('\n')}\n现场缺口用 checks:[{blueprint:对应key}] 对账；设计范围与施工游标各有来源，现场完成须核验。`
      : '当前维度没有已绑定的蓝图设计记录。';
  }

  /** 目标行尾巴那一句(goalLine 的 BlueprintNote);没装载返回 null */
  noteOf(key: string, remainingSteps?: readonly BlueprintStep[]): string | null {
    const design = this.designs.get(key);
    if (!design) return null;
    const bound = this.binding(key);
    const cursor = bound?.cursor ?? 0;
    const progress = blueprintProgress(design.plan.steps, cursor);
    const eff = this.effectiveProgress(design, bound);
    if (bound && bound.startedAt !== null && eff.pct === 100) {
      return eff.matchedCells === null ? `游标到末尾，现场待核(${CURSOR_AS_OF})`
        : `上次匹配 ${eff.matchedCells}/${eff.totalCells}格(${CURSOR_AS_OF})`;
    }
    const short = this.shortest(design, cursor, remainingSteps);
    const miss = short?.item === 'water_bucket'
      ? ',水源余量须到场复核（桶可反复装水，勿照旧估算造桶）'
      : short ? `,还缺${zhName(short.item)} ${short.missing}` : '';
    if (!bound) return `已装载,还没开工${miss}`;
    const anchorTag = `锚点[${bound.anchor.join(',')}]`;
    if (bound.startedAt === null) {
      if (!bound.survey) return `${anchorTag}已保留,新版本待复测${miss}`;
      const conflicts = bound.survey.wrongBlock + bound.survey.shouldBeAir;
      return `已初探(${anchorTag}),还没开工${conflicts > 0 ? `,冲突 ${conflicts} 格` : ''}${miss}`;
    }
    const cellDetail = eff.matchedCells !== null && (eff.pct !== Math.round(progress.ratio * 100)
      || progress.steps.done === progress.steps.total)
      ? `(${eff.matchedCells}/${eff.totalCells}格,游标${cursor}/${progress.steps.total},${CURSOR_AS_OF})`
      : `(${CURSOR_AS_OF})`;
    return `${anchorTag},已施工 ${eff.pct}%${cellDetail}${miss}`;
  }

  /** 剩余步里缺得最狠的那一样;不缺料返回 null。优先使用实测未建步清单，避免游标卡在中层时重复计算已建格。 */
  shortest(design: BlueprintDesign, cursor: number, remainingSteps?: readonly BlueprintStep[]): BlueprintBillLine | null {
    const stock = this.stock();
    const steps = remainingSteps ?? design.plan.steps.slice(cursor);
    const bill = billForSteps(steps, stock);
    return bill.lines.find((line) => line.missing > 0) ?? null;
  }

  /** 「暂态:」现状一行里蓝图那一段（压缩已完工旧图，突出在建工程防记混） */
  statusNote(realm: string): string {
    if (realm !== this.currentRealm) return '蓝图 0 份';
    const all = this.list();
    if (all.length === 0) return '蓝图 0 份';
    const restored = this.restoredCount();
    const activeItems: string[] = [];
    let completedCount = 0;
    let cursorOnly = 0;
    let draftCount = 0;
    for (const d of all) {
      const bound = this.sites.get(realm)?.get(this.currentDimension)?.get(d.key);
      if (!bound) {
        draftCount++;
        continue;
      }
      const progress = this.effectiveProgress(d, bound);
      if (bound.startedAt !== null && progress.pct === 100) {
        if (progress.matchedCells === null) cursorOnly++;
        else completedCount++;
        continue;
      }
      if (bound.startedAt === null) {
        const note = bound.survey
          ? `已初探(冲突 ${bound.survey.wrongBlock + bound.survey.shouldBeAir} 格)`
          : '新版本待复测';
        activeItems.push(`${d.key}[${bound.anchor.join(',')}] ${note}`);
      } else {
        const eff = this.effectiveProgress(d, bound);
        activeItems.push(`${d.key}[${bound.anchor.join(',')}] 已施工 ${eff.pct}%`);
      }
    }
    const parts: string[] = [];
    if (restored > 0) parts.push(`缓存 ${restored} 份已装回`);
    if (activeItems.length > 0) parts.push(`在建 ${activeItems.length} 处:${activeItems.join('、')}`);
    if (completedCount > 0) parts.push(`上次匹配齐全 ${completedCount} 处`);
    if (cursorOnly > 0) parts.push(`旧游标到末尾待核 ${cursorOnly} 处`);
    if (draftCount > 0) parts.push(`未开工草稿 ${draftCount} 份`);
    return `蓝图 ${all.length} 份(${parts.join(';')})`;
  }

  /** Do not leak the prior project's name or coordinates into a new world. */
  clearedNote(realm: string): string | null {
    const bound = [...(this.sites.get(realm)?.values() ?? [])].reduce((n, space) => n + space.size, 0);
    return bound ? '原世界蓝图与施工记录已隔离，返回原世界可继续' : null;
  }

  stat(): string {
    const n = this.designs.size;
    return n === 0 ? '(当前世界无蓝图)' : n + ' 份' + (!this.file || !existsSync(this.file) ? '(未落盘)' : '');
  }

  clear(): string {
    const n = this.designs.size;
    this.designs.clear();
    this.sites.get(this.currentRealm)?.delete(this.currentDimension);
    this.persist();
    return n === 0 ? '当前世界蓝图表本来就是空的' : '当前世界蓝图表已清空(' + n + ' 份设计连施工绑定一起)';
  }

  protected space(realm: string, dimension: string): Map<string, BlueprintBinding> {
    let dimensions = this.sites.get(realm);
    if (!dimensions) {
      dimensions = new Map();
      this.sites.set(realm, dimensions);
    }
    const dim = normalizeDimension(dimension);
    let space = dimensions.get(dim);
    if (!space) {
      space = new Map();
      dimensions.set(dim, space);
    }
    return space;
  }

  protected load(): void {
    if (!this.file || !existsSync(this.file)) return;
    let data: BlueprintCacheFile;
    try {
      const raw = readFileSync(this.file, 'utf8').trim();
      if (!raw) return;
      data = JSON.parse(raw) as BlueprintCacheFile;
    } catch (e) {
      this.warn('蓝图缓存读不出来,按没有处理', { err: String(e) });
      return;
    }
    const restoreDesign = (cached: CachedBlueprint, destination: Map<string, BlueprintDesign>) => {
      // 原路再走一遍受理:registry 换了版本、格式改了口径,这里就是唯一的把关处
      const accepted = acceptBlueprint(cached, { restoreCached: true });
      if (!accepted.ok || !accepted.blueprint || !accepted.plan || !accepted.metrics) {
        this.warn('蓝图缓存里有一份现在过不了校验,没装回', {
          key: cached?.key, why: accepted.failures[0]?.reason,
        });
        return;
      }
      destination.set(cached.key, {
        key: cached.key,
        name: cached.name ?? null,
        ...(() => {
          const contentHash = blueprintContentHash(accepted.blueprint!);
          const cachedIdentityValid = typeof cached.version_id === 'string'
            && cached.version_id.trim() !== ''
            && cached.content_hash === contentHash;
          if (cached.version_id && !cachedIdentityValid) {
            this.warn('蓝图缓存的版本身份与内容摘要对不上,按实际内容重建身份', { key: cached.key });
          }
          return {
            versionId: cachedIdentityValid ? cached.version_id! : createBlueprintVersionId(),
            ...(cachedIdentityValid && cached.paved_trail===true && accepted.blueprint!.site_mode==='retrofit'
              ? {pavedTrail:true as const} : {}),
            // 缓存中的摘要只作诊断数据；装回时以规范化内容重算，避免身份与内容脱节。
            contentHash,
            sourceJobId: cachedIdentityValid && typeof cached.source_job_id === 'string'
              ? cached.source_job_id
              : null,
          };
        })(),
        blueprint: accepted.blueprint,
        plan: accepted.plan,
        metrics: accepted.metrics,
        savedAt: typeof cached.savedAt === 'number' ? cached.savedAt : Date.now(),
        restored: true,
      });
    };
    for (const cached of data.designs ?? []) restoreDesign(cached, this.legacyDesigns);
    if (data.version === 4) {
      for (const [key, records] of Object.entries(data.projects ?? {})) {
        const designs = new Map<string, BlueprintDesign>();
        for (const cached of records) restoreDesign(cached, designs);
        this.projects.set(key, designs);
      }
    }
    const restore = (
      bind: Partial<BlueprintBinding>,
    ): Omit<BlueprintBinding, 'dimension'> | null => {
      if (!Array.isArray(bind?.anchor) || bind.anchor.length !== 3) return null;
      return {
        anchor: [Number(bind.anchor[0]), Number(bind.anchor[1]), Number(bind.anchor[2])],
        cursor: typeof bind.cursor === 'number' ? bind.cursor : 0,
        ...(typeof bind.doneSteps === 'number' ? { doneSteps: bind.doneSteps } : {}),
        ...(typeof bind.matchedCells === 'number' ? { matchedCells: bind.matchedCells } : {}),
        ...(typeof bind.totalCells === 'number' ? { totalCells: bind.totalCells } : {}),
        at: typeof bind.at === 'number' ? bind.at : Date.now(),
        survey: bind.survey && typeof bind.survey === 'object' ? bind.survey : null,
        ...(bind.protectExisting === true ? { protectExisting: true } : {}),
        ...(typeof bind.continuedFrom==='number' && Number.isSafeInteger(bind.continuedFrom)
          && bind.continuedFrom>0 && bind.continuedFrom<=(bind.at??0) && (bind.protectExisting || bind.startedAt!=null)
          ? {continuedFrom:bind.continuedFrom} : {}),
        startedAt: bind.startedAt === null
          ? null
          : typeof bind.startedAt === 'number'
            ? bind.startedAt
            : (typeof bind.at === 'number' ? bind.at : Date.now()),
      };
    };
    for (const [realm, dimensions] of Object.entries(data.sites ?? {})) {
      for (const [dimension, binds] of Object.entries(dimensions)) {
        const dim = normalizeDimension(dimension);
        const space = this.space(realm, dim);
        for (const [key, bind] of Object.entries(binds)) {
          const restored = restore(bind);
          if (!restored) continue;
          const history = bind.reserveHistory;
          if (data.version === 4 && history && typeof history.scope === 'string'
            && /^[a-f0-9]{64}$/.test(history.scope) && Number.isSafeInteger(history.at)) {
            const design = this.projects.get(this.projectSpace(realm, dim))?.get(key);
            if (design && validReserveRows(design, history.rows)) {
              restored.reserveHistory = { scope: history.scope, at: history.at, rows: history.rows };
            }
          }
          space.set(key, { ...restored, dimension: dim });
          // Only an explicit v3 site binding authorizes import. Never infer ownership
          // from a matching project name, last login or the dimension type alone.
          if (data.version !== 4 && this.legacyDesigns.has(key)) {
            const id = this.projectSpace(realm, dim);
            let bucket = this.projects.get(id);
            if (!bucket) this.projects.set(id, bucket = new Map());
            bucket.set(key, this.legacyDesigns.get(key)!);
          }
        }
      }
    }
  }

  /** A completed end-to-end walk can identify a legacy road. Bind the
   * reservation to the same revision only, not to its name or progress. */
  rememberPavedTrail(key:string,version:string,anchor:PositionXYZ) {
    const design=this.get(key), site=this.binding(key);
    if (!design || design.versionId!==version || design.pavedTrail || design.blueprint.site_mode!=='retrofit' ||
        !site || site.startedAt==null || site.anchor.join(',')!==anchor.join(',')) return;
    design.pavedTrail=true;
    this.persist();
  }

  protected persist(): void {
    if (!this.file) return;
    const cache = (d: BlueprintDesign): CachedBlueprint => ({
        key: d.key,
        name: d.name,
        savedAt: d.savedAt,
        version_id: d.versionId,
        content_hash: d.contentHash,
        source_job_id: d.sourceJobId,
        ...(d.pavedTrail ? {paved_trail:true as const} : {}),
        ...encodeBlueprint(d.blueprint),
    });
    const out: BlueprintCacheFile = {
      version: 4,
      // Unbound legacy drafts are recoverable for explicit migration only.
      designs: [...this.legacyDesigns.values()].map(cache),
      projects: Object.fromEntries([...this.projects].filter(([, space]) => space.size)
        .map(([id, space]) => [id, [...space.values()].map(cache)])),
      sites: Object.fromEntries(
        [...this.sites].map(([realm, dimensions]) => [
          realm,
          Object.fromEntries(
            [...dimensions].filter(([, space]) => space.size > 0)
              .map(([dimension, space]) => [dimension, Object.fromEntries(space)]),
          ),
        ]).filter(([, dimensions]) => Object.keys(dimensions as object).length > 0),
      ),
    };
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      writeFileSync(this.file, `${JSON.stringify(out)}\n`, 'utf8');
    } catch (e) {
      this.warn('蓝图缓存落盘失败', { err: String(e) });
    }
  }
}

/** Protect the single-cell remove + pillar shortcut. A standalone remodel, an
 * unbound design, or a cell which no longer matches the design is not a match. */
export function blueprintScaffoldConflict(
  steps: readonly SkillCall[], book: Pick<BlueprintBook, 'siteAt' | 'get'>,
  confirmed: (at: PositionXYZ, step: BlueprintStep) => boolean,
): string | null {
  for (let i = 0; i < steps.length - 1; i++) {
    const cut = steps[i]!, place = steps[i + 1]!;
    if (cut.skill !== 'excavate' || cut.dryRun || cut.shape !== 'box' || cut.built !== 'remove'
      || place.skill !== 'build' || !('anchors' in place) || place.dryRun
      || (!place.temporary && !/^(?:minecraft:)?(?:dirt|scaffolding)$/.test(place.material))) continue;
    const start = cut.anchors[0];
    if (!start || !start.every(Number.isInteger)) continue;
    const at = start as PositionXYZ;
    const same = (p: readonly unknown[]) => at.every((v, j) => p[j] === v);
    if (!cut.anchors.every(same) || !place.anchors.some(same)) continue;
    const site = book.siteAt(at);
    if (!site) continue;
    const local = at.map((n,j) => n - site.anchor[j]!);
    const wanted = book.get(site.key)?.plan.steps.find(step =>
      local.every((n,j) => n >= step.from[j]! && n <= step.to[j]!));
    if (!wanted || wanted.item === place.material.replace(/^minecraft:/, '') || !confirmed(at, wanted)) continue;
    return '「' + site.key + '」的 (' + at.join(',') + ') 已符合蓝图。整批未执行，不能拆成品换垫脚。'
      + '从建筑外侧搭临时台阶，脚部落点在支撑块上方一格。确需改建请先改图或单独拆改。';
  }
  return null;
}
