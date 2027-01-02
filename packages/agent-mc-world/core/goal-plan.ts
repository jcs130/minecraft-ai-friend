import { stockActionIssue } from './goal-stock-actions.ts';
import { missingAscent, physicalJudgmentIssue, physicalProbeIssue, type PhysicalWitness } from './goal-physical-witness.ts';
import { heightIssue, progressIssue, type HeightSample } from './goal-measurements.ts';
import { boatRequirement, validBoatReturn, type BoatReturn } from './goal-boat-return.ts';
import { inventoryMinimum, acquisitionValid, acquisitionPending, acquisitionRequest, type AcquisitionReceipt } from './goal-acquisition.ts';
import { incompleteBlockCheck, unresolvedConnection } from './goal-path.ts';
import { passageIssue, type PassageReceipt } from './goal-passage.ts';
import { PathSurvey, type PathProbe } from './path-proof.ts';
import { attestedChange, type ProductionChange, type ProductionReport } from './goal-production.ts';
import { invalidMiningJudgment, netYieldAction, pendingSiteDelivery, reportedNetYield, reportsPendingStep, sightingDenied, sourceStillMissing, unresolvedOutput } from './goal-output.ts';
import { diffBlueprint } from './blueprint-plan.ts';
import { matchesObservedBlock } from './block-evidence.ts';
import { CHECK_BOX_CELL_CAP, evalAssert, type CheckResult, type CheckWorld, type CheckVerdict } from './check.ts';
import { GEAR_SLOT_INDEX } from './gear-slots.ts';
import { normalizeLegacyMcZhText, zhName } from './names.ts';
import type { EquipmentSample, ObservedEffect } from '../src/contracts/observed-effect.ts';
import type { PositionXYZ } from './blueprint.ts';

const GOAL_PLAN_MAX_STEPS = 12;
const GOAL_PLAN_MAX_PROBES_PER_STEP = 8;
const GOAL_PLAN_MAX_PROBES = 24;
const GOAL_PLAN_MAX_REPORTED_ERRORS = 8;

const gearSlots=GEAR_SLOT_INDEX.map(([slot])=>slot);
const GOAL_PROBE_FIELDS: Record<string, readonly string[]> = {
  block: ['source', 'at', 'is'],
  inventory: ['source', 'item', 'count'],
  blueprint: ['source', 'key', 'loaded', 'matched'],
  position: ['source', 'region', 'dimension'],
  entity: ['source', 'type', 'region', 'dimension', 'count'],
  item: ['source', 'item', 'region', 'dimension', 'count'],
  status: ['source', 'field', 'equals'],
  equipment: ['source', 'slot', 'item'],
  path: ['source', 'at', 'to', 'is', 'dimension', 'minCells', 'walk'],
};

export type GoalCompare = { op: '=' | '>=' | '<='; n: number };
type Region = { min: PositionXYZ; max: PositionXYZ; dimension: string };

export type GoalProbe =
  | PathProbe
  | { source: 'block'; at: PositionXYZ; is: string }
  | { source: 'inventory'; item: string; count: GoalCompare }
  | { source: 'equipment'; slot: keyof EquipmentSample; item: string }
  | { source: 'blueprint'; key: string; loaded: boolean | null; matched: GoalCompare | null }
  | { source: 'position'; region: Region }
  | { source: 'entity'; type: string; region: Region; count: GoalCompare }
  | { source: 'item'; item: string; region: Region; count: GoalCompare }
  | {
      source: 'status';
      field: 'health' | 'food' | 'oxygen' | 'burning';
      equals: boolean | GoalCompare;
    };

interface GoalEvidence {
  observedAt: number;
  connectionGeneration: number;
  realm: string;
  dimension: string;
  verdict: CheckVerdict;
  results: CheckResult[];
}

interface GoalJudgmentEvidence {
  heightSample?: HeightSample;
  physical?: PhysicalWitness;
  boatReturn?: BoatReturn;
  passage?: PassageReceipt;
  production?: ProductionChange;
  acquisition?: AcquisitionReceipt;
  depositId?: string;
  verifiedAttempt?: string;
  observation?: import('./goal-exploration.ts').ExplorationEvidence;
  judgedAt: number;
  note: string;
}

interface GoalPlanStep {
  id?: string;
  dependsOn?: string[];
  do: string;
  verify: GoalProbe[] | null;
  judgment: string | null;
  state: 'pending' | 'verified' | 'judged';
  evidence: GoalEvidence | GoalJudgmentEvidence | null;
  completedAt: number | null;
  /** Do not reuse a disputed physical readback on the same reopened step. */
  physicalSince?: number;
  blocker?: { reason: string; blockedAt: number } | null;
}

export interface GoalPlan {
  steps: GoalPlanStep[];
  readyAnnounced: boolean;
}

export interface GoalEntityReading {
  type: string;
  position: PositionXYZ;
}

export interface GoalItemReading {
  item: string;
  count: number;
  position: PositionXYZ;
}

/** A server extension may restrict which carried stacks count toward a live
 * objective. This projection may only subtract. Keep the physical inventory
 * for transfer, stored items, explicit bag claims and negative assertions. */
export function goalInventory(ctx: Pick<GoalProbeContext, 'world' | 'eligibleStock'>) {
  const physical = ctx.world.inventory();
  if (!ctx.eligibleStock?.size) return physical;
  const view = new Map(physical);
  for (const [item, limit] of ctx.eligibleStock) {
    const count = physical.get(item);
    if (count !== undefined) view.set(item, Math.min(count, validStockLimit(limit)));
  }
  return view;
}

export function validStockLimit(limit: number | undefined): number {
  return typeof limit === 'number' && Number.isSafeInteger(limit) && limit >= 0 ? limit : 0;
}

/** Current read facade. Every function is evaluated from the live Mineflayer state. */
export interface GoalProbeContext {
  /** Current scoped goal constraints, supplied by the active extension only. */
  eligibleStock?: ReadonlyMap<string, number>;
  observedAt: number;
  connectionGeneration: number;
  realm: string;
  dimension: string;
  world: CheckWorld;
  visibleCell?(x:number, y:number, z:number): boolean;
  productionReports?():Iterable<ProductionReport>;
  /** Current, visible, unambiguous account in this body and world. Never TAB distance or a chat position. */
  visiblePeerDistance?(account:string):number|undefined;
  /** A delayed pickup may only close the last observation while the same body is at rest. */
  mayReadLatePickup?():boolean;
  pathProof?(probe: PathProbe): CheckResult;
  /** One complete, uniquely anchored retrofit in this live world. No credit. */
  boundPavingLength?(probe:PathProbe):number|undefined;
  /** Read-only, same-session traversal trace. Never substitutes for the final path check. */
  recentWalk?(probe:PathProbe):string|undefined;
  /** A different exclusive assignment is active. Display only. */
  otherAssignment?(goal: Readonly<import('./goal-board.ts').MinecraftGoal>):string|undefined;
  /** Read-only guidance. Not an input to verification. */
  boundTrailHint?(probe: PathProbe, blocked?: boolean): string | undefined;
  /** A step-bound observation of the body, never sourced from a tool argument. */
  boatReturn?(): BoatReturn | undefined;
  passage?(step: GoalPlanStep): PassageReceipt | undefined;
  inventoryInFlight?: {taskId:number; step:number; skill:string};
  inventoryReady?(): boolean;
  /** Resolve literal item labels for display. Never a source of counts. */
  inventoryRegistry?: Readonly<Record<string,unknown>>;
  blockRegistry?: Readonly<Record<string,unknown>>;
  cursorClear?(): boolean;
  /** Validated plank tag for this game version, never chest contents or logs. */
  plankItems?(): readonly string[] | undefined;
  /** Confirmed empty main and hotbar slots only. Not a promise that any particular stack fits. */
  freeInventorySlots?(): number | null;
  equipment?(): EquipmentSample;
  position(): readonly [number, number, number];
  status(): Readonly<{
    health: number;
    food: number;
    oxygen: number;
    burning: boolean;
  }>;
  entities(): readonly GoalEntityReading[];
  items(): readonly GoalItemReading[];
}

type GoalPlanTransition =
  | { kind: 'advance'; from: number; to: number; total: number; next: string | null; evidence: string[] }
  | { kind: 'regress'; from: number; to: number; total: number; step: number; evidence: string[] }
  | { kind: 'ready'; total: number };

interface GoalPlanCoordination {
  transitions: GoalPlanTransition[];
  completed: number;
  total: number;
  next: GoalPlanStep | null;
  ready: boolean;
  blocker: GoalEvidence | null;
}

const VEC3_SCHEMA = {
  type: 'array',
  minItems: 3,
  maxItems: 3,
  items: { type: 'integer' },
};

const REGION_SCHEMA = {
  type: 'array',
  minItems: 2,
  maxItems: 2,
  items: VEC3_SCHEMA,
  description: '两角格均含 [[x1,y1,z1],[x2,y2,z2]]，须给 dimension。position 比脚下所在格，坐标向下取整，不扫描区域。entity/item 最多 4096 格并须完整加载。',
};

const COMPARE_SCHEMA = {
  anyOf: [{ type: 'number' }, { type: 'string' }],
  description: '非负数表示恰好；也可写 ">=8" / "<=2"。',
};

/** Flat fields stay visible to tool decoders that discard fields nested under oneOf. */
const GOAL_PROBE_SCHEMA = {
  type: 'object',
  description: '现读你指定的条件。它必须直接证明本步成果；读数符合不核验条件与步骤的语义关系。source 决定字段：block(at,is)；path(at,to,is,dimension,minCells?) 验路面连通，到场用 position；inventory(item,count)；equipment(slot,item)；blueprint(key,loaded?/matched?)；position(region,dimension)；entity(type,region,dimension,count)；item(item,region,dimension,count)；status(field,equals)。',
  properties: {
    source: {
      type: 'string',
      enum: ['block', 'path', 'inventory', 'blueprint', 'position', 'entity', 'item', 'status', 'equipment'],
    },
    at: VEC3_SCHEMA,
    to: VEC3_SCHEMA,
    walk: {type:'boolean',description:'path 设置 true 还须用 follow_route 的 blueprint 从 at 沿成品验走到 to。'},
    minCells: {type:'integer', minimum:2, maximum:256, description:'path 最短路格数下限。at/to 均为路面方块，不是脚坐标。'},
    is: { type: 'string', description: 'block 只收物理方块 id；mc_map 登记用 judgment。' },
    item: { type: 'string', description: '精确物品 id。仅 inventory 支持 planks 合计木板、free_slots 数背包空格。equipment 查穿戴或副手，item 查掉落，均不证明曾领取。' },
    slot: { type: 'string', enum: gearSlots, description: 'equipment 按 mc_bag 槽名。整套逐槽列条件。' },
    type: { type: 'string', description: 'entity 的精确实体 id。' },
    count: COMPARE_SCHEMA,
    key: { type: 'string', description: 'blueprint 的蓝图键。' },
    loaded: { type: 'boolean', description: 'blueprint 是否已装载。' },
    matched: COMPARE_SCHEMA,
    region: REGION_SCHEMA,
    dimension: { type: 'string', description: 'region 取当前实际的世界键，原样复制现场世界，不用维度类型代替。' },
    field: { type: 'string', enum: ['health', 'food', 'oxygen', 'burning'], description: 'status 只支持这四项；装备、任务或副本状态不在此字段中。' },
    equals: {
      anyOf: [{ type: 'number' }, { type: 'string' }, { type: 'boolean' }],
      description: 'status 的目标值；数值状态也可写 ">=8" / "<=2"。',
    },
  },
  required: ['source'],
};

export const GOAL_PLAN_SCHEMA = {
  type: 'array',
  minItems: 1,
  maxItems: GOAL_PLAN_MAX_STEPS,
  description: '按执行顺序列里程碑。每步恰好给 verify 或 judgment；verify 数组按 AND 求值。只在读数能直接证明本步成果时用 verify；信息理解、对话和服务端命令回执用 judgment 登记实际依据。登记只维护计划，不启动或暂停身体任务；参数错误时保持原成果语义，不换成无关条件凑通过。',
  items: {
    type: 'object',
    properties: {
      id: { type: 'string', description: '可选步骤 ID（用于 DAG dependsOn）。' },
      dependsOn: { type: 'array', items: { type: 'string' }, maxItems: 8, description: '可选前置步骤 ID 或 1-based 序号；无循环依赖，可并行推进。' },
      do: { type: 'string', description: '这一步要实施什么。' },
      verify: {
        anyOf: [
          GOAL_PROBE_SCHEMA,
          { type: 'array', items: GOAL_PROBE_SCHEMA, minItems: 1, maxItems: GOAL_PLAN_MAX_PROBES_PER_STEP },
          { type: 'string' },
          { type: 'null' },
        ],
        description: '直接证明本步成果的当前读数，或最多 8 个读数组成的 AND 数组。最近已通过的机械步骤会继续现读，条件不再符合时登记进度可退回。若传入纯字符串说明，将自动按 judgment 登记。若要保存一次已经发生的动作及其回执，用 judgment；当前库存不等于历史采集、消耗或交付量，离开区域也不否定曾经到达。无关状态不能代替成果。',
      },
      judgment: {
        anyOf: [{ type: 'string' }, { type: 'null' }],
        description: '说明需要核对的成果与证据来源；完成时用 milestone 引用实际观察、对方回复或服务端回执。适合已发生的动作与净变化，保留来源时间；它是宿主判断，不是核心独立证明。前提被新证据否定时用 reopen/revise 订正，不必填一个无关的 verify。',
      },
    },
    required: ['do'],
  },
};

function objectOf(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function unknownFields(body: Record<string, unknown>, allowed: readonly string[]): string[] {
  const keep = new Set(allowed);
  return Object.keys(body).filter((key) => !keep.has(key));
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function exactId(value: unknown): string | null {
  const raw = text(value);
  return raw?.toLowerCase().replace(/^minecraft:/, '') ?? null;
}

function parsePos(value: unknown, path: string): PositionXYZ | { error: string } {
  if (!Array.isArray(value) || value.length !== 3) return { error: `${path} 要 [x,y,z] 三个整数` };
  if (value.some((part) => typeof part !== 'number' || !Number.isFinite(part))) {
    return { error: `${path} 要 [x,y,z] 三个整数` };
  }
  return value.map((part) => Math.floor(part as number)) as PositionXYZ;
}

function parseCompare(value: unknown, path: string): GoalCompare | { error: string } {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return { op: '=', n: value };
  if (typeof value === 'string') {
    const found = /^\s*(>=|<=|=)?\s*(\d+(?:\.\d+)?)\s*$/.exec(value);
    if (found) return { op: (found[1] ?? '=') as GoalCompare['op'], n: Number(found[2]) };
  }
  return { error: `${path} 要非负数或 ">=8" / "<=2"` };
}

function parseRegion(body: Record<string, unknown>, path: string, cellCap: number | null = CHECK_BOX_CELL_CAP): Region | { error: string } {
  const dimension = text(body.dimension);
  const errors: string[] = dimension ? [] : [`${path}.dimension 要明确写维度`];
  if (!Array.isArray(body.region) || body.region.length !== 2) {
    return { error: [`${path}.region 要 [[x1,y1,z1],[x2,y2,z2]]`, ...errors].join('; ') };
  }
  const a = parsePos(body.region[0], `${path}.region[0]`);
  const b = parsePos(body.region[1], `${path}.region[1]`);
  if ('error' in a || 'error' in b) {
    return { error: [...('error' in a ? [a.error] : []), ...('error' in b ? [b.error] : []), ...errors].join('; ') };
  }
  const min: PositionXYZ = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.min(a[2], b[2])];
  const max: PositionXYZ = [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.max(a[2], b[2])];
  const dx = max[0] - min[0] + 1;
  const dy = max[1] - min[1] + 1;
  const dz = max[2] - min[2] + 1;
  const cells = dx * dy * dz;
  if (cellCap !== null && cells > cellCap) {
    // 将体积上限换算成边长，并报告本次三条边长，供调用方缩小范围。
    const edge = Math.floor(Math.cbrt(cellCap));
    errors.push(`${path}.region 共 ${cells} 格，超过一次能核的 ${cellCap} 格`
      + `(${cellCap} 格 ≈ ${edge}×${edge}×${edge};你这次是 ${dx}×${dy}×${dz})`);
  }
  if (errors.length || !dimension) return { error: errors.join('; ') };
  return { min, max, dimension };
}

/** Exact block IDs are not item aliases. Only suggest a stem if both
 * registries agree it exists, and preserve modded and real *_block IDs. */
export function alternateBlockId(id: string, blocks?: object, items?: object): string | undefined {
  if (!blocks || !items || !Object.hasOwn(blocks,'air') || !Object.hasOwn(blocks,'stone') ||
      !/^[a-z0-9_]+_block$/u.test(id) || Object.hasOwn(blocks,id) || Object.hasOwn(items,id)) return;
  const stem = id.slice(0,-'_block'.length);
  if (Object.hasOwn(blocks,stem) && Object.hasOwn(items,stem)) return stem;
}

/** Reject a known type or spelling mismatch on admission only. An incomplete registry
 * cannot exclude a modded block. Stored plans must remain readable/editable. */
export function goalBlockTypeIssue(plan:GoalPlan, registry?:{
  blocksByName?: object; itemsByName?: object; entitiesByName?: object;
}):string|undefined {
  const blocks=registry?.blocksByName;
  if (!blocks || !Object.hasOwn(blocks,'air') || !Object.hasOwn(blocks,'stone')) return;
  for (const [index,step] of plan.steps.entries()) {
    for (const probe of step.verify??[]) {
      if ((probe.source!=='block' && probe.source!=='path') || Object.hasOwn(blocks,probe.is)) continue;
      const id=probe.is;
      if (probe.source==='path') return '第 '+(index+1)+' 步的路面 '+id+' 不是本版注册方块。';
      const kind=registry?.entitiesByName && Object.hasOwn(registry.entitiesByName,id) ? '实体'
        : registry?.itemsByName && Object.hasOwn(registry.itemsByName,id) ? '物品' : undefined;
      if (kind) return '第 '+(index+1)+' 步的 '+id+' 是当前注册表的'+kind+'，不能用作方块核验。'
        +(id==='marker' ? 'mc_map 登记地标用 judgment 引用写入回执，证明到访另用 position。'
          : '请按实际条件用 inventory、entity 或物理方块 id。');
      const candidate=alternateBlockId(id,blocks,registry?.itemsByName);
      if (candidate) return '第 '+(index+1)+' 步当前版本没有方块 '+id+'，可核对 '+candidate+'。确认实际材料与地点后重新提交。';
    }
  }
}

function parseProbe(value: unknown, path: string): GoalProbe | { error: string } {
  const body = objectOf(value);
  if (!body) return { error: `${path} 要一个旁证对象` };
  const source = body.source;
  if (typeof source !== 'string') return { error: `${path}.source 要一个来源名` };
  if (!Object.hasOwn(GOAL_PROBE_FIELDS, source)) return { error: `${path}.source 不认识「${source}」` };
  const allowed = GOAL_PROBE_FIELDS[source];
  const extras = unknownFields(body, allowed);
  if (extras.length > 0) return { error: `${path} 有不属于 ${source} 的字段: ${extras.join(', ')}` };

  if (source === 'path') {
    const at=parsePos(body.at,path+'.at'), to=parsePos(body.to,path+'.to');
    if ('error' in at) return at;
    if ('error' in to) return to;
    const is=exactId(body.is), dimension=text(body.dimension);
    const minCells=body.minCells===undefined ? 2 : body.minCells;
    if (!is || !/^(?:[a-z0-9_.-]+:)?[a-z0-9_./-]{1,128}$/.test(is) || /^(?:air|cave_air|void_air|water|lava)$/.test(is))
      return {error:path+'.is 要一种实心路面方块 id'};
    if (!dimension || dimension.length>160) return {error:path+'.dimension 要当前世界键'};
    if (!(body.at as number[]).every(Number.isSafeInteger) || !(body.to as number[]).every(Number.isSafeInteger)
      || (at[0]===to[0] && at[2]===to[2]) || at.some((n,i)=>Math.abs(n-to[i]!)>128))
      return {error:path+' 的 at/to 要两个不同水平位置的路面整格坐标，每轴跨度≤128，长路分段核实'};
    if (typeof minCells!=='number' || !Number.isInteger(minCells) || minCells<2 || minCells>256)
      return {error:path+'.minCells 应为 2–256 的整数'};
    if (body.walk!==undefined && typeof body.walk!=='boolean') return {error:path+'.walk 要布尔值'};
    return { source, at, to, is, dimension, minCells, ...(body.walk===true?{walk:true as const}:{}) };
  }
  if (source === 'block') {
    const at = parsePos(body.at, `${path}.at`);
    if ('error' in at) return at;
    const is = exactId(body.is);
    return is ? { source, at, is } : { error: `${path}.is 要精确方块 id` };
  }
  if (source === 'equipment') {
    const slot=gearSlots.find(s=>s===body.slot);
    if (!slot) return {error:`${path}.slot 只收 ${gearSlots.join('/')}`};
    const item=exactId(body.item);
    if (!item || item==='air' || item.length>128 || !/^(?:[a-z0-9_.-]+:)?[a-z0-9_./-]+$/u.test(item))
      return {error:`${path}.item 要精确物品 id`};
    return {source,slot,item};
  }
  if (source === 'inventory') {
    const item = exactId(body.item);
    if (!item) return { error: `${path}.item 要精确物品 id` };
    const count = parseCompare(body.count, `${path}.count`);
    return 'error' in count ? count : { source, item, count };
  }
  if (source === 'blueprint') {
    const key = text(body.key);
    if (!key) return { error: `${path}.key 要蓝图键` };
    if (body.loaded !== undefined && typeof body.loaded !== 'boolean') {
      return { error: `${path}.loaded 只收 true/false` };
    }
    const matched = body.matched === undefined ? null : parseCompare(body.matched, `${path}.matched`);
    if (matched && 'error' in matched) return matched;
    const loaded = typeof body.loaded === 'boolean' ? body.loaded : null;
    if (loaded === null && matched === null) return { error: `${path} 至少给 loaded 或 matched。查是否存在用 loaded:true；进度用 matched:">=12"（12 改为实际目标格数），保留核验条件。查缺料请用物资读数。` };
    if (loaded === false && matched !== null) return { error: `${path} 不能同时要求 loaded=false 和 matched` };
    return { source, key, loaded, matched };
  }
  if (source === 'position') {
    // A foot-cell check reads no blocks. Counting probes still require an observable volume.
    const region = parseRegion(body, path, null);
    return 'error' in region ? region : { source, region };
  }
  if (source === 'entity') {
    const type = exactId(body.type);
    const validType = type !== null && /^(?:[a-z0-9_.-]+:)?[a-z0-9_./-]+$/.test(type);
    const region = parseRegion(body, path);
    const count = parseCompare(body.count, `${path}.count`);
    if (!type || !validType || 'error' in region || 'error' in count) return { error: [
      ...(!validType ? [`${path}.type 要精确实体注册 id，不是显示名；特定同伴身份及到达须用实际身份回执作 judgment`] : []),
      ...('error' in region ? [region.error] : []), ...('error' in count ? [count.error] : []),
    ].join('; ') };
    return { source, type, region, count };
  }
  if (source === 'item') {
    const item = exactId(body.item);
    const region = parseRegion(body, path);
    const count = parseCompare(body.count, `${path}.count`);
    if (!item || 'error' in region || 'error' in count) return { error: [
      ...(!item ? [`${path}.item 要精确物品 id`] : []),
      ...('error' in region ? [region.error] : []), ...('error' in count ? [count.error] : []),
    ].join('; ') };
    return { source, item, region, count };
  }
  const field = body.field;
  if (!['health', 'food', 'oxygen', 'burning'].includes(String(field))) {
    return { error: `${path}.field 只收 health/food/oxygen/burning` };
  }
  if (field === 'burning') {
    return typeof body.equals === 'boolean'
      ? { source: 'status', field, equals: body.equals }
      : { error: `${path}.equals 对 burning 只收 true/false` };
  }
  const equals = parseCompare(body.equals, `${path}.equals`);
  return 'error' in equals
    ? equals
    : { source: 'status', field: field as 'health' | 'food' | 'oxygen', equals };
}

function probeRepairHint(value: unknown, world?: string | null): string {
  // A server can host several independent worlds with the same dimension type.
  // Offline parsers have no live key. Keep their example explicitly a placeholder.
  const key = JSON.stringify(world === undefined ? 'minecraft:overworld' : world || '<当前世界键>');
  const regionHint = world ? '用当前世界键，坐标须重新核实。' : '';
  const source = objectOf(value)?.source;
  if (typeof source !== 'string' || !Object.hasOwn(GOAL_PROBE_FIELDS, source)) {
    return `source 只收 ${Object.keys(GOAL_PROBE_FIELDS).join('/')}。`;
  }
  let hint = `${source} 只收 ${GOAL_PROBE_FIELDS[source].join(', ')}。`;
  if (source === 'path') return hint+'at/to 是两端路面 [x,y,z]，is 为铺材 id，dimension 用当前世界键 '+key+'。';
  if (source === 'position' || source === 'item' || source === 'entity') hint += regionHint;
  if (source === 'blueprint') hint+='loaded 仅表示已加载，matched 检查现场匹配格数。加载记录不能证明竣工。';
  if (source === 'equipment') hint+='主手持用需用本步 judgment 核对实际持物回执。穿戴按 mc_bag 所示槽名填写，例 {"source":"equipment","slot":"head","item":"iron_helmet"}。';
  if (source === 'entity') {
    hint += 'type、region、dimension、count 全部必填；type 是实体注册 id，不是玩家或同伴显示名。'
      + '结构示例（请替换占位值）：'
      + '{"source":"entity","type":"zombie","region":[[0,63,0],[2,66,2]],"dimension":' + key + ',"count":">=1"}。'
      + '最多 4096 格；按种类计数不能证明某个特定同伴到达。';
  }
  if (source === 'position') {
    hint += '结构示例（请按实际目标替换占位值）：'
      + '{"source":"position","region":[[0,63,0],[2,66,2]],"dimension":' + key + '}。';
  }
  if (source === 'item') {
    hint += 'item 统计区域内的掉落物；结构示例（请替换占位值）：'
      + '{"source":"item","item":"arrow","region":[[0,63,0],[2,66,2]],"dimension":' + key + ',"count":">=1"}。';
    hint += '最多 4096 格且须完整加载；地上的物品或当前背包数量都不能证明领取奖励的历史动作。';
  }
  if (source === 'status') {
    if (Object.hasOwn(objectOf(value)!, 'item') || Object.hasOwn(objectOf(value)!, 'count'))
      hint += '背包数量用 {"source":"inventory","item":"torch","count":">=1"}，物品按实替换，木板合计填 planks，空格填 free_slots。';
    hint += 'field 只支持 health/food/oxygen/burning；前三项 equals 用非负数或比较式，burning 用布尔值。'
      + 'status 没有装备、任务或副本状态字段。穿戴用 source:"equipment" 和 slot、item。';
  }
  hint += '服务端命令结果、委托状态或历史动作成果应在本步改用 judgment，删除 verify；完成时再用 milestone 引用真实回执。';
  return hint;
}

/** Scope is optional only for offline parsing, e.g. when restoring an existing checkpoint. */
export function parseGoalPlan(value: unknown, planPath = 'add.plan', world?: string | null): GoalPlan | { error: string } {
  if (!Array.isArray(value) || value.length === 0) return { error: `${planPath} 至少要一步` };
  if (value.length > GOAL_PLAN_MAX_STEPS) {
    return { error: `${planPath} 一次最多 ${GOAL_PLAN_MAX_STEPS} 步` };
  }
  const steps: GoalPlanStep[] = [];
  const issues: string[] = [];
  const hints = new Set<string>();
  const reject = (error: string, probe?: unknown) => {
    issues.push(error);
    // Report a compact contract once per source, not once per bad probe.
    if (probe !== undefined && issues.length <= GOAL_PLAN_MAX_REPORTED_ERRORS) hints.add(probeRepairHint(probe, world));
  };
  let probeCount = 0;
  const rawStepIds: Array<string | undefined> = [];
  const rawDepends: Array<string[] | undefined> = [];
  const seenIds = new Set<string>();
  for (const [index, raw] of value.entries()) {
    const path = `${planPath}[${index}]`;
    const body = objectOf(raw);
    if (!body) { reject(`${path} 要一个对象`); continue; }
    const extras = unknownFields(body, ['do', 'verify', 'judgment', 'id', 'dependsOn']);
    if (extras.length > 0) reject(`${path} 有未知字段: ${extras.join(', ')}` +
      (extras.some(k => ['completedAt','state','evidence'].includes(k))
        ? '。完成时间、状态、证据只读。判断步有实据后用 milestone 登记，自动核验步等实际读数。' : ''));
    let stepId: string | undefined;
    if (body.id !== undefined && body.id !== null) {
      const parsedId = text(body.id);
      if (!parsedId || parsedId.length > 48) { reject(`${path}.id 要 1..48 字符的非空字符串`); }
      else if (seenIds.has(parsedId)) { reject(`${path}.id "${parsedId}" 重复`); }
      else { seenIds.add(parsedId); stepId = parsedId; }
    }
    let depsRaw: string[] | undefined;
    if (body.dependsOn !== undefined && body.dependsOn !== null) {
      if (!Array.isArray(body.dependsOn) || body.dependsOn.length > 8) {
        reject(`${path}.dependsOn 要最多 8 项的数组`);
      } else {
        const list: string[] = [];
        for (const [di, d] of body.dependsOn.entries()) {
          if (typeof d === 'number' && Number.isInteger(d) && d >= 1) list.push(String(d));
          else {
            const ds = text(d);
            if (!ds || ds.length > 48) reject(`${path}.dependsOn[${di}] 要步骤 ID 或正整数序号`);
            else list.push(ds);
          }
        }
        if (list.length > 0) depsRaw = [...new Set(list)];
      }
    }
    const rawAction = text(body.do);
    const action = rawAction ? normalizeLegacyMcZhText(rawAction) : null;
    if (!action) reject(`${path}.do 不能空`);
    // Public snapshots represent the unused branch as null. Accept that exact
    // round-trip without accepting two real criteria or weakening verification.
    const hasVerify = body.verify != null;
    const hasJudgment = body.judgment != null;
    if (hasVerify === hasJudgment) { reject(`${path} 要恰好给 verify 或 judgment`); continue; }
    if (hasJudgment || typeof body.verify === 'string') {
      const rawJudgment = text(hasJudgment ? body.judgment : body.verify);
      const judgment = rawJudgment ? normalizeLegacyMcZhText(rawJudgment) : null;
      if (!judgment) reject(`${path}.${hasJudgment ? 'judgment' : 'verify'} 不能空`);
      if (action && judgment) {
        steps.push({
          ...(stepId ? { id: stepId } : {}),
          ...(depsRaw ? { dependsOn: depsRaw } : {}),
          do: action, verify: null, judgment, state: 'pending', evidence: null, completedAt: null,
        });
        rawStepIds.push(stepId);
        rawDepends.push(depsRaw);
      }
      continue;
    }
    const rawProbes = Array.isArray(body.verify) ? body.verify : [body.verify];
    if (rawProbes.length === 0 || rawProbes.length > GOAL_PLAN_MAX_PROBES_PER_STEP) {
      reject(`${path}.verify 要 1..${GOAL_PLAN_MAX_PROBES_PER_STEP} 个旁证`);
      continue;
    }
    probeCount += rawProbes.length;
    if (probeCount > GOAL_PLAN_MAX_PROBES) {
      reject(`${planPath} 一共最多 ${GOAL_PLAN_MAX_PROBES} 个旁证`);
      break;
    }
    const probes: GoalProbe[] = [];
    for (const [probeIndex, rawProbe] of rawProbes.entries()) {
      const parsed = parseProbe(rawProbe, `${path}.verify[${probeIndex}]`);
      if ('error' in parsed) reject(parsed.error, rawProbe);
      else probes.push(parsed);
    }
    if (action) {
      steps.push({
        ...(stepId ? { id: stepId } : {}),
        ...(depsRaw ? { dependsOn: depsRaw } : {}),
        do: action, verify: probes, judgment: null, state: 'pending', evidence: null, completedAt: null,
      });
      rawStepIds.push(stepId);
      rawDepends.push(depsRaw);
    }
  }
  if (issues.length === 0 && steps.some(s => (s.dependsOn?.length ?? 0) > 0)) {
    const idToIndex = new Map<string, number>();
    steps.forEach((s, idx) => {
      if (s.id) idToIndex.set(s.id, idx);
    });
    const edges = new Map<number, number[]>();
    for (let i = 0; i < steps.length; i++) {
      const deps = rawDepends[i];
      if (!deps?.length) continue;
      const resolvedIndices: number[] = [];
      const canonicalDeps: string[] = [];
      for (const dep of deps) {
        let targetIdx = idToIndex.get(dep);
        if (targetIdx === undefined && /^[1-9]\d*$/.test(dep)) {
          const n = Number(dep) - 1;
          if (n >= 0 && n < steps.length) targetIdx = n;
        }
        if (targetIdx === undefined) {
          reject(`${planPath}[${i}].dependsOn 引用了不存在的步骤 "${dep}"`);
          continue;
        }
        if (targetIdx === i) {
          reject(`${planPath}[${i}].dependsOn 不能依赖自己`);
          continue;
        }
        resolvedIndices.push(targetIdx);
        canonicalDeps.push(steps[targetIdx]!.id ?? String(targetIdx + 1));
      }
      if (canonicalDeps.length > 0) steps[i]!.dependsOn = [...new Set(canonicalDeps)];
      edges.set(i, [...new Set(resolvedIndices)]);
    }
    // 3-color DFS cycle detection across DAG dependencies
    const color = new Uint8Array(steps.length);
    const hasCycle = (node: number): boolean => {
      color[node] = 1;
      for (const depIdx of edges.get(node) ?? []) {
        if (color[depIdx] === 1) return true;
        if (color[depIdx] === 0 && hasCycle(depIdx)) return true;
      }
      color[node] = 2;
      return false;
    };
    if (issues.length === 0) {
      for (let i = 0; i < steps.length; i++) {
        if (color[i] === 0 && hasCycle(i)) {
          reject(`${planPath} 的 dependsOn 存在循环依赖`);
          break;
        }
      }
    }
  }
  if (issues.length > 0) {
    const visible = issues.slice(0, GOAL_PLAN_MAX_REPORTED_ERRORS);
    const remaining = issues.length - visible.length;
    return { error: [
      ...visible,
      ...(remaining > 0 ? [`另有 ${remaining} 处错误；先修正以上问题后重新校验。`] : []),
      ...hints,
      ...(issues.length > 1 ? ['本次计划未采用任何部分；请一次修正这些独立问题，保持原目标成果与证据要求。'] : []),
    ].join('\n') };
  }
  const plan = { steps, readyAnnounced: false };
  const problem = goalRegionIssue(plan, world);
  return problem ? { error: problem } : plan;
}

/** A region is evidence in one concrete world. Never rebase coordinates from
 * a stored plan, even if the other world has the same dimension type. */
export function goalRegionIssue(plan: GoalPlan, world?: string | null, nextOnly = false): string | undefined {
  if (!world) return;
  const next = nextOnly ? goalPlanSummary(plan).next : undefined;
  for (const [i, step] of plan.steps.entries()) {
    if (nextOnly && step !== next) continue;
    if (step.verify?.some(p=>p.source==='path' && p.dimension!==world))
      return '第 '+(i+1)+' 步道路跨世界，须在 '+JSON.stringify(world)+' 重新核实两端。';
    const foreign = step.verify?.find(p => 'region' in p && p.region.dimension !== world);
    if (!foreign || !('region' in foreign)) continue;
    const other = JSON.stringify(foreign.region.dimension.slice(0, 80));
    return `第${i+1}步区域属于${other}，本表只核验当前世界 "dimension":${JSON.stringify(world)}。不能沿用异界坐标，先核实地点。`;
  }
}

function compare(actual: number, wanted: GoalCompare): boolean {
  return wanted.op === '=' ? actual === wanted.n : wanted.op === '>=' ? actual >= wanted.n : actual <= wanted.n;
}

function compareText(wanted: GoalCompare): string {
  return `${wanted.op}${wanted.n}`;
}

function intervalVerdict(min: number, max: number, wanted: GoalCompare): CheckVerdict {
  if (wanted.op === '=') {
    if (wanted.n < min || wanted.n > max) return 'bad';
    return min === max && min === wanted.n ? 'ok' : 'unknown';
  }
  if (wanted.op === '>=') return min >= wanted.n ? 'ok' : max < wanted.n ? 'bad' : 'unknown';
  return max <= wanted.n ? 'ok' : min > wanted.n ? 'bad' : 'unknown';
}

// Show only the current step's registered bounds. Never reuse stale positions,
// infer terrain safety or propose walking directly to a geometric centre.
export function goalPositionHint(step: Pick<GoalPlanStep,'verify'>, world?:string|null, at?:readonly number[]):string {
  const probe=step.verify?.find(p=>p.source==='position');
  if (!world || !probe || probe.region.dimension!==world) return '';
  const {min,max}=probe.region;
  const label=' 到场范围 ['+min+']~['+max+']';
  if (!at || at.length!==3 || !at.every(Number.isFinite)) return label;
  const gaps=at.flatMap((part,i)=>{
    const v=Math.floor(part);
    if (v>=min[i]! && v<=max[i]!) return [];
    return ['XYZ'[i]+'='+v+(v<min[i]!?' 低于'+min[i]:' 高于'+max[i])];
  });
  return label+(gaps.length?'；当前越界 '+gaps.join('、'):'');
}

// An off-site movement can be a real approach or dependency, but it isn't
// evidence that the destination is obstructed. Only question explicit links
// to a fresh single-leg failure. The caller owns connection/realm isolation.
export function offsiteVisitIssue(step:GoalPlanStep, reason:string, world:string|null, now:number, last:{
  taskId?:number; at:number; kind:string; steps?:readonly {skill?:string;outcome:string;observedEffect?:ObservedEffect}[];
}|null): string|undefined {
  if (!world || !last || last.kind!=='blocked' || last.taskId===undefined ||
      !Number.isSafeInteger(last.taskId) || last.taskId<=0 || !(now>=last.at && now-last.at<=120_000) || last.steps?.length!==1 ||
      step.state!=='pending' || step.verify?.length!==1 || step.verify[0]?.source!=='position') return;
  const region=step.verify[0].region;
  const leg=last.steps[0], effect=leg?.observedEffect;
  if (world!==region.dimension || leg?.skill!=='goto' || leg.outcome!=='fail' ||
      effect?.skill!=='goto' || effect.dimension!==world || effect.at?.length!==3 ||
      !effect.at.every(Number.isFinite)) return;
  const refs=Array.from(reason.matchAll(/(?:任务|\btask)\s*[#＃]\s*([1-9]\d*)\b/giu));
  if (refs.length!==1 || Number(refs[0]![1])!==last.taskId) return;
  // Y alone can differ dramatically even on a valid approach. A short local
  // adjustment, waypoint or named detour doesn't need any extra ceremony.
  const destination=effect.at;
  const far=([0,2] as const).some(i=>destination[i]<region.min[i]-48 || destination[i]>region.max[i]+48);
  if (!far || /(?:途经|中转|必经|绕行|绕路|前置|换乘|中途|过渡点|补给|\b(?:via|detour|waypoint|prerequisite)\b)/iu.test(reason)) return;
  return '任务#'+last.taskId+' 的目标 ['+effect.at+'] 离本步区域较远。'+goalPositionHint(step,world)+
    '。只证实该次移动受阻，未改本步。若确属必经或前置，说明关联；否则回到原范围核对。';
}

function inRegion(position: readonly [number, number, number], region: Region): boolean {
  // Regions include both endpoint cells. Navigation, positions, drops and
  // task movement edges must agree even on a one-cell goal at negative X/Z.
  return position.length === 3 && position.every((part, axis) => {
    const cell = Math.floor(part);
    return Number.isFinite(part) && cell >= region.min[axis] && cell <= region.max[axis];
  });
}

/** A task label, never a completion claim. Match the executor's own readback
 * to a newly verified step. A coincident judgment, held condition or earlier
 * verification cannot give the current action training credit. */
export function taskMilestoneProgress(
  goals: ReadonlyArray<{ slot:number; revision?:number; plan:GoalPlan; status?:string; recoveredAt?:number }>,
  steps: ReadonlyArray<{ outcome:string; skill?:string; observedEffect?:ObservedEffect }>,
  scope: Pick<GoalProbeContext,'realm'|'dimension'|'connectionGeneration'|'observedAt'>,
): { advanced:boolean; slot?:number; revision?:number; step?:number; source?:GoalProbe['source'] } {
  const effects = steps.flatMap(step => {
    const e=step.observedEffect;
    return e && e.schema==='agent-mc-observed-effect/v1' && e.skill===step.skill && e.dimension===scope.dimension &&
      (step.outcome==='ok'||step.outcome==='partial') ? [e] : [];
  });
  for (const goal of goals) {
    if (goal.status && goal.status!=='active') continue;
    for (const [index,step] of goal.plan.steps.entries()) {
      const proof=step.evidence, at=step.completedAt;
      if (step.state!=='verified' || step.verify?.length!==1 || !proof || !('verdict' in proof) || proof.verdict!=='ok' ||
          proof.realm!==scope.realm || proof.dimension!==scope.dimension ||
          proof.connectionGeneration!==scope.connectionGeneration || at===null || !Number.isFinite(at) ||
          !Number.isFinite(proof.observedAt) || proof.observedAt<at || proof.observedAt>scope.observedAt || at>scope.observedAt) continue;
      for (const probe of step.verify) {
        if (!effects.some(e => {
          const first=Date.parse(e.before.at), last=Date.parse(e.after.at);
          if (!Number.isFinite(first+last) || first>last || last>scope.observedAt ||
              at<=first || (goal.recoveredAt!==undefined && goal.recoveredAt>=first)) return false;
          if (probe.source==='position') {
            const a=e.before.position, b=e.after.position;
            return e.changed.position===true && probe.region.dimension===scope.dimension && a!==null && b!==null &&
              !inRegion(a,probe.region) && inRegion(b,probe.region);
          }
          if (probe.source==='equipment') {
            const a=e.before.equipment?.[probe.slot], b=e.after.equipment?.[probe.slot];
            // No credit for "already equipped", an unknown prestate or a change in a different slot.
            return e.skill==='equip' && e.changed.equipment===true && (a===null || (typeof a==='string' && a.length>0)) &&
              a!==probe.item && b===probe.item;
          }
          if (probe.source==='inventory') {
            const a=e.before.inventory,b=e.after.inventory;
            const item=probe.item.replace(/^minecraft:/,'');
            if (!a||!b||e.changed.inventory!==true||(!Object.hasOwn(a,item)&&!Object.hasOwn(b,item)))return false;
            const from=a[item]??0,to=b[item]??0;
            return !compare(from,probe.count)&&compare(to,probe.count);
          }
          if (probe.source==='block') {
            const before=e.before.target?.name, after=e.after.target?.name;
            return e.changed.target===true && !!e.at && e.at.every((v,i)=>v===probe.at[i]) &&
              !!before && !!after && !matchesObservedBlock(probe.is,before) && matchesObservedBlock(probe.is,after);
          }
          return false;
        }))continue;
        return {advanced:true,slot:goal.slot,revision:goal.revision??1,step:index+1,source:probe.source};
      }
    }
  }
  return {advanced:false};
}

function regionObservable(region: Region, world: CheckWorld): boolean {
  const y = Math.floor((region.min[1] + region.max[1]) / 2);
  const xs = new Set<number>([region.min[0], region.max[0]]);
  const zs = new Set<number>([region.min[2], region.max[2]]);
  for (let x = region.min[0]; x <= region.max[0]; x += 16) xs.add(x);
  for (let z = region.min[2]; z <= region.max[2]; z += 16) zs.add(z);
  for (const x of xs) for (const z of zs) if (world.cell(x, y, z) === null) return false;
  return true;
}

function evidenceResult(verdict: CheckVerdict, text: string): CheckResult {
  return { verdict, text };
}

/** A subjective milestone may describe a completed craft. That is not a
 * license to claim its intermediate output is still carried. Only compare
 * an explicit present bag list; a matching count NEVER verifies a step. */
export function carriedJudgmentConflict(note: string, ctx?: GoalProbeContext): string | undefined {
  if (!note || !ctx?.inventoryRegistry || ctx.inventoryReady?.() !== true || ctx.cursorClear?.() !== true
      || ctx.world.inventoryReady?.() === false) return;
  const statement = note.normalize('NFKC').trim();
  if (!/[×xX]/u.test(statement) ||
      /[?]|曾经|刚才|当时|之前|此前|当初|原本|上次|最初|历史|预期|计划|预计|如果|假如|是否|还需|目标是|并非|不是|例如|示例|原来|先前|那时|记录显示|上回|拿到时|原先|当日|昨[天日]|以往|以后|随后|要有|不在包|后续/u.test(statement)) return;
  for (const clause of statement.split(/[,。;!\n]/u)) {
    const list = /^(?:现在|当前|目前)?(?:背包里?|包里|随身)(?:现有|有|剩余|剩|:)?\s*(.+)$/u.exec(clause.trim())?.[1]
      ?? /^(.+?)\s*在(?:背)?包(?:里|中)?$/u.exec(clause.trim())?.[1];
    if (!list) continue;
    const entries = list.split('、').map(s =>
      /^((?:minecraft:)?[a-z][a-z0-9_]*|[\p{Script=Han}]{1,24})\s*[×xX]\s*([1-9]\d{0,5})$/u.exec(s.trim()));
    if (entries.some(e => !e)) continue;
    for (const entry of entries) {
      if (!entry) continue;
      const label = entry[1]!;
      const item = label === '木板' ? 'planks' : label.replace(/^minecraft:/u, '');
      // Use the existing version-specific plank set, never a guessed suffix.
      let count: number | null | undefined;
      if (Object.hasOwn(ctx.inventoryRegistry, item)) count = ctx.world.inventory().get(item) ?? 0;
      else if (item === 'planks' && !label.includes(':')) count = inventoryMeasure(ctx, item)?.measured;
      const claimed = Number(entry[2]);
      if (typeof count === 'number' && Number.isSafeInteger(count) && count >= 0 && count < claimed) {
        return '随身' + label + '实测' + count + '，少于写的' + claimed +
          '。分步产出可能已被后续消耗。已做成的东西不必重做，按实收成果修正判断，不要把过程数量写成余量。';
      }
    }
  }
}

/** Two explicit goal-level readings. Neither is an item that can be
 * transferred. A real registry id (e.g. legacy planks) always takes priority. */
function inventoryMeasure(ctx: GoalProbeContext, item: string) {
  if ((item !== 'planks' && item !== 'free_slots') || Object.hasOwn(ctx.inventoryRegistry ?? {}, item)) return;
  if (item === 'free_slots') return {label:'背包空格', measured:confirmedFreeSlots(ctx)};
  const label = '随身木板合计';
  if (ctx.inventoryReady?.() !== true || ctx.world.inventoryReady?.() === false || ctx.cursorClear?.() === false) return {label, measured:null};
  const ids = ctx.plankItems?.();
  if (!ids?.length) return {label, measured:null};
  const held = ctx.world.inventory();
  let total = 0;
  for (const id of new Set(ids)) {
    const n = held.get(id) ?? 0;
    if (!Number.isSafeInteger(n) || n < 0) return {label, measured:null};
    total += n;
  }
  return {label, measured:total};
}

/** A later holding can survive the consumption of its inputs. This is
 * current stock, not a claim that it came from any particular recipe.
 * Only describe the adjacent exact reading, never skip an earlier step. */
function nextHeldReading(plan: GoalPlan, index: number, ctx: GoalProbeContext) {
  const step = plan.steps[index+1];
  if (!step || step.state!=='pending' || step.verify?.length!==1 || step.dependsOn?.length
      || !ctx.inventoryRegistry || ctx.inventoryReady?.()!==true
      || ctx.cursorClear?.()===false || ctx.world.inventoryReady?.()===false) return;
  const p=step.verify[0];
  if (p?.source!=='inventory' || p.count.op!=='>=' || p.count.n<=0) return;
  const item=p.item.replace(/^minecraft:/u,'');
  if (!Object.hasOwn(ctx.inventoryRegistry,item)) return;
  const carried=goalInventory(ctx).get(item);
  if (carried===undefined || !Number.isSafeInteger(carried) || carried<p.count.n) return;
  return {step:index+2,item,carried,required:p.count.n};
}

/** Report the same observation as the checkpoint, including for a blocked
 * goal. A lower bound is not a demand to manufacture a concrete species. */
export function goalInventoryMeasures(goals: readonly {slot:number; status?:string; plan:GoalPlan}[], ctx?:GoalProbeContext) {
  const readings: {slot:number; step:number; item:string; label:string; measured:number|null;
    test:string; satisfied:boolean; short?:number; nextHeld?: ReturnType<typeof nextHeldReading>}[] = [];
  if (!ctx) return readings;
  for (const g of goals) {
    if (g.status === 'paused') continue;
    for (const [i,s] of (g.plan?.steps ?? []).entries()) {
      if (s.state !== 'pending') continue;
      for (const p of s.verify ?? []) {
        if (p.source !== 'inventory') continue;
        const row = inventoryMeasure(ctx,p.item);
        if (!row) continue;
        const nextHeld = row.measured!==null && p.count.op==='>=' && row.measured<p.count.n
          && !s.dependsOn?.length && s.verify?.length===1
          ? nextHeldReading(g.plan,i,ctx) : undefined;
        readings.push({slot:g.slot, step:i+1, item:p.item, ...row, test:compareText(p.count),
          ...(nextHeld ? {nextHeld} : {}),
          satisfied:row.measured!==null && compare(row.measured,p.count),
          ...(row.measured !== null && p.count.op !== '<=' ? {short:Math.max(0,p.count.n-row.measured)} : {})});
      }
    }
  }
  return readings;
}

export function goalMeasuresText(rows: ReturnType<typeof goalInventoryMeasures>) {
  return rows.slice(0,4).map(r => '#' + r.slot + ' 第' + r.step + '步' + r.label + ' ' +
    (r.measured ?? '未确认') + '（要' + r.test + (r.short ? '，还差' + r.short : '') + '）' +
    (r.nextHeld ? '。第'+r.nextHeld.step+'步已有 '+r.nextHeld.item+' '+r.nextHeld.carried+'/'+r.nextHeld.required+
      '。若本步只为它做准备，核实后用 revise 调整前置步骤，保留原地点和验收要求，勿重复采集。留存、交付仍按实核验。' : '')).join('、');
}

/** An alternative is a lead for replanning, never proof of an exact item
 * (in particular for a promise to deliver a specific tool). */
export function heldToolAlternatives(goals: readonly {slot:number;status?:string;plan:GoalPlan}[], ctx?:GoalProbeContext) {
  const rows:{slot:number;requested:string;held:string[]}[]=[];
  if (!ctx?.inventoryRegistry || ctx.cursorClear?.() === false || ctx.inventoryReady?.() !== true || ctx.world.inventoryReady?.() === false) return rows;
  let inv:ReadonlyMap<string,number> | undefined;
  const family = (name:string) => /^(?:wooden|golden|stone|iron|diamond|netherite|copper)_(pickaxe|axe|hoe|shovel|sword)$/u.exec(name)?.[1];
  for (const g of goals) {
    if (g.status !== 'blocked') continue;
    for (const step of g.plan?.steps ?? []) for (const p of step.verify ?? []) {
      if (step.state !== 'pending' || p.source !== 'inventory' || p.count.op === '<=' || p.count.n <= 0) continue;
      const kind=family(p.item);
      if (!kind || !Object.hasOwn(ctx.inventoryRegistry,p.item)) continue;
      inv ??=ctx.world.inventory();
      if ((inv.get(p.item) ?? 0) > 0) continue;
      const held=[...inv].filter(([id,n]) => n>0 && Object.hasOwn(ctx.inventoryRegistry!,id)
        && id !== p.item && family(id)===kind).map(([id])=>id).slice(0,3);
      if (held.length) rows.push({slot:g.slot,requested:p.item,held});
      if (rows.length===2) return rows;
    }
  }
  return rows;
}

export function toolAlternativeText(rows:ReturnType<typeof heldToolAlternatives>) {
  if (!rows.length) return '';
  return rows.map(r=>'#'+r.slot+' 缺'+r.requested+'，随身同类 '+r.held.join('/')).join('；')
    +'。自用先核实适用性，可 revise 保留原地点和成果要求；指定交付不可替代。';
}

export function evaluateGoalPath(probe:PathProbe, ctx:GoalProbeContext): CheckResult {
  if (ctx.dimension!==probe.dimension) return evidenceResult('unknown','道路不在当前世界');
  if (ctx.pathProof) return ctx.pathProof(probe);
  const [x,y,z]=ctx.position().map(Math.floor) as PositionXYZ;
  return new PathSurvey().verify(probe,'',[x,y-1,z],(a,b,c)=>ctx.world.cell(a,b,c));
}

/** Family names are not stacks. Only diagnose a missing literal when this
 * registry actually lists multiple concrete variants. Never pick one as
 * the condition or count an equipped piece as a spare. */
function variantItem(probe:GoalProbe, registry:GoalProbeContext['inventoryRegistry'], ctx?:GoalProbeContext) {
  if (!registry || (probe.source!=='inventory' && probe.source!=='equipment')) return;
  const {item}=probe;
  if (!Object.hasOwn(registry,'stone') || !Object.hasOwn(registry,'iron_ingot')
      || Object.hasOwn(registry,item) || !/^[a-z][a-z0-9_]{0,63}$/u.test(item)
      || (probe.source==='inventory' && (item==='planks' || item==='free_slots'))) return;
  const matches=(id:string)=>id.endsWith('_'+item) && /^[a-z0-9_]{1,96}$/u.test(id);
  const variants:string[]=[];
  for (const id of Object.keys(registry)) {
    if (matches(id)) variants.push(id);
    if (variants.length===2) break;
  }
  if (variants.length<2) return;
  const intro=item+' 不是本版精确物品 id。';
  if (ctx && !ctx.inventoryInFlight && ctx.inventoryReady?.()===true
      && ctx.world.inventoryReady?.()!==false && ctx.cursorClear?.()===true) {
    const gear=ctx.equipment?.();
    if (gear) for (const slot of gearSlots) {
      if (probe.source==='equipment' && slot!==probe.slot) continue;
      const id=gear[slot];
      if (!id || !matches(id) || !Object.hasOwn(registry,id)) continue;
      return intro+'当前 '+slot+'='+id+'。若核穿戴，可用 revise 改为 '+JSON.stringify({source:'equipment',slot,item:id})
        +'，整套分槽验。备件另核背包精确 id，勿把穿戴计入。';
    }
    for (const [id,n] of ctx.world.inventory()) if (Number.isSafeInteger(n) && n>0 && matches(id) && Object.hasOwn(registry,id))
      return intro+'包内有 '+id+'，未证实穿戴。用 revise 按实际要求选精确 id，穿戴用 equipment 分槽验。';
  }
  return intro+'请按目标选具体 id，如 '+variants.join(' 或 ')+'。背包用 inventory，穿戴用 equipment 分槽验。';
}

export function goalVariantIssue(plan:GoalPlan, registry:GoalProbeContext['inventoryRegistry']) {
  if (!registry) return;
  for (const [index,step] of plan.steps.entries()) for (const probe of step.verify??[]) {
    const issue=variantItem(probe,registry);
    if (issue) return '第 '+(index+1)+' 步的 '+issue;
  }
}

/** Feed the same repair to a restored goal, a failed check and its next
 * handoff. This is a fresh reading, never a mutation or a completion. */
export function pendingVariantHint(step:GoalPlanStep, ctx?:GoalProbeContext) {
  if (!ctx?.inventoryRegistry || step.state!=='pending' || step.blocker) return;
  for (const probe of step.verify??[]) {
    const issue=variantItem(probe,ctx.inventoryRegistry,ctx);
    if (issue) return issue;
  }
}

function evaluateProbe(probe: GoalProbe, ctx: GoalProbeContext): CheckResult {
  const variant=variantItem(probe,ctx.inventoryRegistry);
  if (variant) return evidenceResult('unknown',variant);
  if (probe.source==='path') return evaluateGoalPath(probe,ctx);
  if (probe.source === 'block') return evalAssert({ kind: 'at', at: probe.at, is: probe.is }, ctx.world);
  if ((probe.source==='inventory' || probe.source==='equipment') && ctx.inventoryReady?.()===false)
    return evidenceResult('unknown','物品栏未同步，等待服务端读数');
  if (probe.source==='equipment') {
    const id=ctx.equipment?.()[probe.slot];
    if (id===undefined) return evidenceResult('unknown',`读不到装备槽 ${probe.slot}`);
    return evidenceResult(id===probe.item ? 'ok' : 'bad',`${probe.slot}=${id??'空'}（要 ${probe.item}）`);
  }
  if (probe.source === 'inventory') {
    if (ctx.inventoryInFlight) return evidenceResult('unknown',
      '任务 #'+ctx.inventoryInFlight.taskId+' 尚在变动库存，等原回执后再验收');
    const measure = inventoryMeasure(ctx,probe.item);
    if (measure) return measure.measured === null
      ? evidenceResult('unknown',measure.label + '未确认，等待背包或物品表同步')
      : evidenceResult(compare(measure.measured, probe.count) ? 'ok' : 'bad',
          measure.label + ' ' + measure.measured + '（要 ' + compareText(probe.count) + '）');
    const raw = evalAssert({ kind: 'inv', want: [{ item: probe.item, ...probe.count }] }, ctx.world);
    // Never turn an unknown reading, a failed exact count or an actual
    // surplus into a pass by projecting a smaller subset of stacks.
    if (raw.verdict !== 'ok' || probe.count.op === '<=' || probe.count.n <= 0
        || !ctx.eligibleStock?.has(probe.item)) return raw;
    if (ctx.inventoryReady?.() === false || ctx.cursorClear?.() === false)
      return evidenceResult('unknown', '背包或光标尚未同步，等待真实库存');
    const usable = validStockLimit(ctx.eligibleStock.get(probe.item));
    return usable < probe.count.n
      ? evidenceResult('bad', probe.item + ' 当前合格数量 ' + usable + '/' + probe.count.n + '，同编号物品不一定符合条件')
      : raw;
  }
  if (probe.source === 'blueprint') {
    const site = ctx.world.site(probe.key);
    if (probe.loaded !== null && Boolean(site) !== probe.loaded) {
      return evidenceResult('bad', `蓝图「${probe.key}」loaded=${Boolean(site)}，要 ${probe.loaded}`);
    }
    if (!probe.matched) return evidenceResult('ok', `蓝图「${probe.key}」loaded=${Boolean(site)}`);
    if (!site) return evidenceResult('error', `蓝图「${probe.key}」没装载，读不到 matched`);
    if (!site.anchor) return evidenceResult('error', `蓝图「${probe.key}」还没绑工地锚点`);
    const diff = diffBlueprint(
      site.blueprint,
      site.plan,
      site.anchor,
      (x, y, z) => ctx.world.cell(x, y, z)?.state ?? null,
      { checkAir: true },
    );
    const verdict = intervalVerdict(diff.matched, diff.matched + diff.unknown, probe.matched);
    return evidenceResult(
      verdict,
      `蓝图「${probe.key}」现场对上 ${diff.matched}/${diff.total} 格，${diff.unknown} 格没加载（要 ${compareText(probe.matched)}）`,
    );
  }
  if (probe.source === 'position') {
    if (probe.region.dimension !== ctx.dimension) {
      return evidenceResult('unknown', `人在 ${ctx.dimension}，里程碑区域在 ${probe.region.dimension}`);
    }
    const position = ctx.position();
    const hit = inRegion(position, probe.region);
    return evidenceResult(hit ? 'ok' : 'bad', `位置 (${position.map(Math.floor).join(', ')}) ${hit ? '在' : '不在'}指定区域`
      + (hit?'':goalPositionHint({verify:[probe]},ctx.dimension,position)));
  }
  if (probe.source === 'status') {
    const actual = ctx.status()[probe.field];
    const hit = typeof probe.equals === 'boolean'
      ? actual === probe.equals
      : typeof actual === 'number' && compare(actual, probe.equals);
    return evidenceResult(hit ? 'ok' : 'bad', `${probe.field}=${String(actual)}（要 ${typeof probe.equals === 'boolean' ? String(probe.equals) : compareText(probe.equals)}）`);
  }
  const region = probe.region;
  if (region.dimension !== ctx.dimension) {
    return evidenceResult('unknown', `当前在 ${ctx.dimension}，计数区域在 ${region.dimension}`);
  }
  if (!regionObservable(region, ctx.world)) {
    return evidenceResult('unknown', '计数区域没有完整加载，当前实体表不能证明这里的总数');
  }
  if (probe.source === 'entity') {
    const actual = ctx.entities().filter((entity) => entity.type === probe.type && inRegion(entity.position, region)).length;
    return evidenceResult(compare(actual, probe.count) ? 'ok' : 'bad', `区域内 ${probe.type}=${actual}（要 ${compareText(probe.count)}）`);
  }
  const actual = ctx.items()
    .filter((item) => item.item === probe.item && inRegion(item.position, region))
    .reduce((sum, item) => sum + item.count, 0);
  return evidenceResult(compare(actual, probe.count) ? 'ok' : 'bad', `区域内掉落 ${probe.item}=${actual}（要 ${compareText(probe.count)}）`);
}

/** A mismatch is actionable evidence, never permission to change the owner's
 * predicate. Re-read on the call, and do not suggest moving or reacquiring gear. */
export function equippedGoalHint(plan: GoalPlan, ctx: GoalProbeContext): string | undefined {
  const step=goalPlanSummary(plan).next;
  if (step?.state!=='pending' || step.blocker) return;
  const repair=pendingVariantHint(step,ctx);
  if (repair) return repair;
  if (!step.verify?.some(p=>p.source==='inventory') || !ctx.equipment || ctx.inventoryReady?.()===false ||
      ctx.world.inventoryReady?.()===false || ctx.cursorClear?.()===false || ctx.inventoryInFlight) return;
  const gear=ctx.equipment(), bag=ctx.world.inventory();
  for (const p of step.verify) {
    if (p.source!=='inventory') continue;
    const n=bag.get(p.item)??0;
    if (n>=p.count.n || compare(n,p.count)) continue;
    const slot=gearSlots.find(k=>gear[k]===p.item);
    if (!slot) continue;
    return `${p.item} 在 ${slot}，包内 ${n} 件。若要验穿戴，用 revise 将该条件改为 `
      +JSON.stringify({source:'equipment',slot,item:p.item})+'，整套逐槽核验。若需包内备件则保留原条件。';
  }
}

/** An item upper bound can hold with every slot still occupied. Recognise
 * only explicit space-making steps, never stocking, delivery or a reason in
 * another step. Do not turn the text into an implicit numeric threshold. */
export function inventorySpaceProofIssue(step: Pick<GoalPlanStep,'do'|'verify'>): string | undefined {
  const checks=step.verify;
  if (!checks?.length || !checks.some(p=>p.source==='inventory' && p.item!=='free_slots'
      && (p.count.op==='<=' || p.count.op==='='))) return;
  if (!/(?:腾出?|空出|清出|留出|预留)(?:背包|随身)?(?:里|中|的)?(?:至少|不少于)?\s*(?:\d+|[一二三四五六七八九十几])?\s*(?:个)?(?:空[槽格位]|背包[槽格位]|格(?:背包)?空[位槽])|\b(?:free(?: up)?|make|clear|leave)\s+(?:at least )?(?:\d+ |a |an? extra )?(?:empty )?(?:inventory )?slots?\b/iu.test(step.do)) return;
  if (checks.some(p=>p.source==='inventory' && p.item==='free_slots' && p.count.op!=='<=' && p.count.n>0)) return;
  return '减少物品数未必腾格，整叠移走才空出一格。用 verify:{source:"inventory",item:"free_slots",count:">=1"}，需新增空位时按当前空槽数加需求量填写。';
}

type StockCheck = Pick<GoalPlanStep, 'do' | 'verify'>;

const surveyMismatch = '背包或穿戴只证明持有，不能证明现场探索。到访用本世界 position + region，找生物用 entity + region；分开登记备料与探索。若只想取物，目标和步骤都写取物。';
const onlyPersonalStock = (step: StockCheck) => !!step.verify?.length
  && step.verify.every(p => p.source === 'inventory' || p.source === 'equipment');

// Stock can come from any chest. Reject a plainly incompatible witness, but
// never infer a destination, a species or a completed visit from prose.
function fieldSurvey(text: string): boolean {
  // Parenthesized alternatives describe possible ways to get the item.
  // Preserve coordinates and a single explicit parenthesized instruction.
  text = text.normalize('NFKC').replace(/\([^()]*\)/gu, value => /[/|]|或|任选|\bor\b/iu.test(value) ? ' ' : value);
  const actions = /探索|探访|探查|勘察|踏勘|探路|侦察|\b(?:explor(?:e|ing)|survey(?:ing)?|scout(?:ing)?)\b/giu;
  for (const match of text.matchAll(actions)) {
    const before = text.slice(0, match.index).trimEnd();
    const after = text.slice(match.index! + match[0].length).trimStart();
    // The outing may just be the purpose of a supply or equipment step.
    if (/(?:为|用于|以便|准备|备好|计划|无需|不必|取消|暂停|不再)(?:去|继续)?$|\b(?:for|before|prepare to|ready to|no need to)$/iu.test(before)) continue;
    if (/^(?:前|用|所需|物资|装备|补给|准备|套装|方向|路线图|计划|建议|记录|笔记|日志|.{1,12}前(?:先|准备|备好|补充)|gear\b|supplies\b|equipment\b)/iu.test(after)) continue;
    if (/^(?:仍|依旧|依然|后改|过但|未果)/u.test(after) || /(?:已|已经|此前|先前)$/u.test(before)) continue;
    return true;
  }
  return false;
}

function stockCheckIssue(step: StockCheck) {
  return inventorySpaceProofIssue(step) ?? stockActionIssue(step.do,onlyPersonalStock(step))
    ?? (step.verify?.length ? physicalProbeIssue(step) : undefined)
    ?? (onlyPersonalStock(step) && fieldSurvey(step.do) ? surveyMismatch : undefined);
}

export function planEvidenceIssue(plan: GoalPlan, title?: string): string | undefined {
  for (const [i,step] of plan.steps.entries()) {
    const issue=stockCheckIssue(step);
    if (issue) return '第 '+(i+1)+' 步'+issue;
  }
  if (title && plan.steps.length && plan.steps.every(onlyPersonalStock)) {
    if (fieldSurvey(title)) return surveyMismatch;
    const issue=stockActionIssue(title,true);
    if (issue) return issue;
  }
  if (title) return missingAscent(plan,title);
}

/** Compatibility for existing callers that checked the slot-space criterion. */
export const planSpaceProofIssue = planEvidenceIssue;

function evaluateGoalStep(step: GoalPlanStep, ctx: GoalProbeContext): GoalEvidence {
  const mismatch = stockCheckIssue(step);
  const results = mismatch ? [evidenceResult('bad',mismatch)] : incompleteBlockCheck(step)
    ? [evidenceResult('bad','核验格数少于施工要求，修订为相应数量的方块读数或 path 连通核验')]
    : step.verify?.map((probe) => evaluateProbe(probe, ctx)) ?? [];
  const verdict: CheckVerdict = results.some((result) => result.verdict === 'error') ? 'error'
    : results.some((result) => result.verdict === 'bad') ? 'bad'
      : results.some((result) => result.verdict === 'unknown') ? 'unknown'
        : 'ok';
  return {
    observedAt: ctx.observedAt,
    connectionGeneration: ctx.connectionGeneration,
    realm: ctx.realm,
    dimension: ctx.dimension,
    verdict,
    results,
  };
}

/** Inspect one held condition on request. This is neither progress nor proof
 * that an unrelated blocker (such as authorization) has gone away. */
export function heldGoalCheck(plan: GoalPlan, ctx: GoalProbeContext): number | null {
  const step = plan.steps.find(s => s.blocker && s.verify?.length) ?? goalPlanSummary(plan).next;
  return step?.state === 'pending' && step.verify?.length && evaluateGoalStep(step, ctx).verdict === 'ok'
    ? plan.steps.indexOf(step) + 1 : null;
}

function hasDag(plan: GoalPlan): boolean {
  return plan.steps.some(s => (s.dependsOn?.length ?? 0) > 0);
}

function resolveDependencyIndex(plan: GoalPlan, dep: string): number {
  const byId = plan.steps.findIndex(s => s.id === dep);
  if (byId >= 0) return byId;
  if (/^[1-9]\d*$/.test(dep)) {
    const idx = Number(dep) - 1;
    if (idx >= 0 && idx < plan.steps.length) return idx;
  }
  return -1;
}

/** True when step `stepIndex` can be worked on (pending, not blocked, dependencies satisfied). */
export function isStepReady(plan: GoalPlan, stepIndex: number): boolean {
  return !plan.steps[stepIndex]?.blocker && isPendingStepWithMetDependencies(plan, stepIndex);
}

/** Read-only diagnostics can explain the current blocker. Execution and
 * evidence checks must still use isStepReady, including the hold itself. */
export function isPendingStepWithMetDependencies(plan: GoalPlan, stepIndex: number): boolean {
  const step = plan.steps[stepIndex];
  if (!step || step.state !== 'pending') return false;
  if (step.dependsOn?.length) {
    return step.dependsOn.every((dep) => {
      const idx = resolveDependencyIndex(plan, dep);
      return idx >= 0 && countsAsProgress(plan.steps[idx]!,idx);
    });
  }
  if (hasDag(plan)) return true;
  for (let i = 0; i < stepIndex; i++) {
    if (!countsAsProgress(plan.steps[i]!,i)) return false;
  }
  return true;
}

function countsAsProgress(step: GoalPlanStep, index:number) {
  return step.state !== 'pending' && !incompleteBlockCheck(step) && !stockCheckIssue(step) && !judgmentNeedsReview(step,index);
}

export function completedGoalSteps(plan: GoalPlan): number {
  if (hasDag(plan)) return plan.steps.filter(countsAsProgress).length;
  const first = plan.steps.findIndex((step,i) => !countsAsProgress(step,i));
  return first < 0 ? plan.steps.length : first;
}

export function goalPlanSummary(plan: GoalPlan): { completed: number; total: number; next: GoalPlanStep | null } {
  const completed = completedGoalSteps(plan);
  if (!hasDag(plan)) return { completed, total: plan.steps.length, next: plan.steps[completed] ?? null };
  const readyIdx = plan.steps.findIndex((_, idx) => isStepReady(plan, idx));
  const next = readyIdx >= 0 ? plan.steps[readyIdx]! : (plan.steps.find((s,i) => !countsAsProgress(s,i)) ?? null);
  return { completed, total: plan.steps.length, next };
}

/** Count valid milestones exactly as the planner does, but distinguish a
 * narrative acknowledgment from a measured result on both board surfaces. */
export function milestoneLabel(plan: GoalPlan, summary=goalPlanSummary(plan)): string {
  const credited=hasDag(plan) ? plan.steps.filter(countsAsProgress) : plan.steps.slice(0,summary.completed);
  const reported=credited.filter(step=>step.state==='judged').length;
  if (!reported) return summary.completed+'/'+summary.total;
  const checked=summary.completed-reported;
  return summary.completed===summary.total
    ? '实测'+checked+' 自评'+reported+' 共'+summary.total
    : summary.completed+'/'+summary.total+'（含自评'+reported+'）';
}

function latestMechanicalFrontier(plan: GoalPlan): number | null {
  if (hasDag(plan)) {
    for (let i = plan.steps.length - 1; i >= 0; i--) {
      if (plan.steps[i]!.state === 'verified' && plan.steps[i]!.verify) return i;
    }
    return null;
  }
  const completed = completedGoalSteps(plan);
  const index = completed - 1;
  return index >= 0 && plan.steps[index].verify ? index : null;
}

function evidenceText(evidence: GoalEvidence): string[] {
  return evidence.results.map((result) => result.text);
}

/** Display only. A pending judgment can repeat the stock prerequisite just
 * verified. Retire only a complete, unambiguous acquisition clause. The
 * inventory says nothing about provenance, a crafting receipt or site safety. */
export function goalInventoryPlan(plan: GoalPlan, ctx: GoalProbeContext): GoalPlan {
  const next = goalPlanSummary(plan).next;
  if (!next?.judgment || next.state !== 'pending' || next.blocker) return plan;
  const index = plan.steps.indexOf(next);
  if (!isStepReady(plan, index)) return plan;
  const prerequisites = hasDag(plan)
    ? (next.dependsOn ?? []).map(id => resolveDependencyIndex(plan, id)) : [index - 1];
  const action = /^(?:(?:取得|获取|获得|拿到|收集|合成|制作)(?:或(?:取得|获取|合成|制作))?|(?:get|obtain|acquire|craft)(?: or craft)?\s+)\s*(?:(\d+)\s*[个件根块份]?\s*)?(.+)$/iu.exec(next.do);
  if (!action || ctx.inventoryReady?.() === false || ctx.world.inventoryReady?.() === false) return plan;
  for (const i of prerequisites) {
    const step = plan.steps[i], evidence = step?.evidence;
    if (step?.state !== 'verified' || step.blocker || !evidence || !('verdict' in evidence)
      || evidence.verdict !== 'ok' || evidence.connectionGeneration !== ctx.connectionGeneration
      || evidence.realm !== ctx.realm || evidence.dimension !== ctx.dimension
      || !(evidence.observedAt <= ctx.observedAt)) continue;
    for (const probe of step.verify ?? []) {
      if (probe.source !== 'inventory' || probe.count.op === '<=' || !(probe.count.n > 0)
        || (action[1] && Number(action[1]) !== probe.count.n)) continue;
      const label = zhName(probe.item);
      const name = [label, probe.item, 'minecraft:' + probe.item].find(s => action[2].startsWith(s));
      if (!name) continue;
      const tail = action[2].slice(name.length).trim();
      // A longer name, a different amount or an explicit new use is not this clause.
      const delimiter = /^(?:[，,。；;]\s*|并(?:且)?|然后|and\s+)/iu.exec(tail);
      if (tail && !delimiter) continue;
      const count = goalInventory(ctx).get(probe.item);
      if (count === undefined || !Number.isSafeInteger(count) || !compare(count, probe.count)) continue;
      const remaining = tail.slice(delimiter?.[0].length ?? 0).trim() || '核实本步实际成果';
      const hint = `包内${label} ${count}（需${compareText(probe.count)}），此项已足，勿为此求料；${remaining}`;
      return { ...plan, steps: plan.steps.map(s => s === next ? { ...s, do: hint } : s) };
    }
  }
  return plan;
}

export function coordinateGoalPlan(plan: GoalPlan, ctx: GoalProbeContext): GoalPlanCoordination {
  const transitions: GoalPlanTransition[] = [];
  const before = completedGoalSteps(plan);
  const sampled = new Map<number, GoalEvidence>();
  const dagMode = hasDag(plan);
  // Recheck persistent structures before emitting ANY advance. A newly
  // satisfied later step must not transiently advertise 2/2 on a broken road.
  // Earlier resource and position checks remain historical evidence.
  let lostPath:number|null=null;
  for (let i=0;i<plan.steps.length;i++) {
    const prior=plan.steps[i]!;
    if (prior.state!=='verified') continue;
    const paths=prior.verify?.filter(p=>p.source==='path');
    if (!paths?.length) continue;
    const proof=evaluateGoalStep({...prior,verify:paths},ctx);
    if (proof.verdict!=='ok') { sampled.set(i,proof); lostPath=i; break; }
    if (paths.length===prior.verify!.length) sampled.set(i,proof);
  }
  if (lostPath===null && !dagMode) {
    let cursor = before;
    while (cursor < plan.steps.length) {
      const step = plan.steps[cursor];
      if (!step.verify || step.blocker) break;
      const evidence = evaluateGoalStep(step, ctx);
      sampled.set(cursor, evidence);
      step.evidence = evidence;
      if (evidence.verdict !== 'ok') break;
      step.state = 'verified';
      step.completedAt = ctx.observedAt;
      cursor++;
    }
  } else if (lostPath===null) {
    let progressed = true;
    while (progressed) {
      progressed = false;
      for (let i = 0; i < plan.steps.length; i++) {
        const step = plan.steps[i]!;
        if (step.state !== 'pending' || !step.verify || !isStepReady(plan, i)) continue;
        const evidence = evaluateGoalStep(step, ctx);
        sampled.set(i, evidence);
        step.evidence = evidence;
        if (evidence.verdict === 'ok') {
          step.state = 'verified';
          step.completedAt = ctx.observedAt;
          progressed = true;
        }
      }
    }
  }
  const advanced = completedGoalSteps(plan);
  if (advanced > before) {
    const evidence: string[] = [];
    for (let index = dagMode ? 0 : before; index < (dagMode ? plan.steps.length : advanced); index++) {
      if (dagMode && plan.steps[index]!.state !== 'verified') continue;
      const sampledEvidence = sampled.get(index);
      if (sampledEvidence) evidence.push(...evidenceText(sampledEvidence));
    }
    transitions.push({
      kind: 'advance', from: before, to: advanced, total: plan.steps.length,
      next: goalPlanSummary(goalInventoryPlan(plan, ctx)).next?.do ?? null, evidence,
    });
  }

  let blocker: GoalEvidence | null = null;
  const frontier = lostPath ?? latestMechanicalFrontier(plan);
  if (frontier !== null) {
    const step = plan.steps[frontier];
    const evidence = sampled.get(frontier) ?? evaluateGoalStep(step, ctx);
    step.evidence = evidence;
    if (evidence.verdict === 'bad' || (evidence.verdict!=='ok' && step.verify?.some(p=>p.source==='path'))) {
      const from = completedGoalSteps(plan);
      step.state = 'pending';
      step.completedAt = null;
      if (!dagMode) {
        for (let index = frontier + 1; index < plan.steps.length; index++) {
          if (plan.steps[index].state === 'verified') {
            plan.steps[index].state = 'pending';
            plan.steps[index].completedAt = null;
          }
        }
      } else {
        const regressed = new Set<number>([frontier]);
        let changed = true;
        while (changed) {
          changed = false;
          for (let i = 0; i < plan.steps.length; i++) {
            const depStep = plan.steps[i]!;
            if (depStep.state !== 'verified' || !depStep.dependsOn?.length) continue;
            if (depStep.dependsOn.some(d => regressed.has(resolveDependencyIndex(plan, d)))) {
              depStep.state = 'pending';
              depStep.completedAt = null;
              regressed.add(i);
              changed = true;
            }
          }
        }
      }
      const to = completedGoalSteps(plan);
      plan.readyAnnounced = false;
      transitions.push({
        kind: 'regress', from, to, total: plan.steps.length, step: frontier + 1,
        evidence: evidenceText(evidence),
      });
    } else if (evidence.verdict === 'unknown' || evidence.verdict === 'error') {
      blocker = evidence;
    }
  }

  const summary = goalPlanSummary(plan);
  const ready = summary.completed === summary.total && blocker === null && !plan.steps.some(s => s.blocker);
  if (!ready) plan.readyAnnounced = false;
  if (ready && !plan.readyAnnounced) {
    plan.readyAnnounced = true;
    transitions.push({ kind: 'ready', total: summary.total });
  }
  return { transitions, ...summary, ready, blocker };
}

/** 一句话说清这一步登记的机械旁证要什么。只复述登记内容,不加判断。 */
function describeProbes(probes: GoalProbe[] | null): string {
  if (!probes || probes.length === 0) return '没有登记旁证';
  return probes.map((p) => {
    switch (p.source) {
      case 'path': return p.at.join(',')+'→'+p.to.join(',')+' '+p.is+' 连通至少 '+p.minCells+' 格';
      case 'block': return `${p.at.join(',')} 那一格是 ${p.is}`;
      case 'inventory': return `包里 ${p.item} ${compareText(p.count)}（不含穿戴与副手）`;
      case 'equipment': return `装备槽 ${p.slot}=${p.item}`;
      case 'blueprint': return `蓝图 ${p.key}`;
      case 'position': return '人在指定区域里';
      case 'entity': return `区域内 ${p.type} ${compareText(p.count)}`;
      case 'item': return `区域内掉落物 ${p.item} ${compareText(p.count)}`;
      default: return `状态 ${p.field}`;
    }
  }).join('、');
}

// A host judgment is not independent proof. Reject explicit unfinished
// outcomes at the END only. A report may describe a resolved earlier failure.
function reportsUnfinishedOutcome(note: string): boolean {
  const result = note.trim().replace(/[.。！!…，,；;\s]+$/u, '');
  // A parenthesized shopping list after a pending step isn't evidence that
  // the step was finished. Only recognize a trailing shortage, never a past
  // shortage followed by a successful correction or an unrelated inventory.
  if (/(?:有待|待|还需|仍需|尚需)(?:补充|补齐|补装|补建|补做|补放|准备)(?:材料|物资|原料)?(?:\s*[（(]\s*(?:还差|还缺|尚缺|缺少|仍缺|缺|需)[^()（）\r\n]{1,120}[）)])?$/u.test(result)) {
    const tail = /[（(]([^()（）]*)[）)]$/u.exec(result)?.[1];
    if (!tail || !/(?:补齐|已完成|已放|已就位|已备好|不再缺|已解决|已补)/u.test(tail)) return true;
  }
  return /(?:^|[\s，,。；;：:])(?:(?:仅|只|大)?部分完成|只完成了?一部分|尚未完成|未完成|未完工|未通过验收|partially complete(?:d)?|incomplete|not (?:yet )?(?:done|complete(?:d)?))$/iu.test(result)
    || /(?:缺(?:少)?(?:材料|物资)|还需|尚需|仍需|有待|待)(?:补充|补齐|收尾|补装|补建|施工|完工|核验|验收)$/u.test(result);
}

// An entrance sighting can answer a survey question. It does not establish
// entry. Interpret explicit contradictions only for a step requiring access;
// the model's account remains a judgment, never independent verification.
function accessUnresolved(step: GoalPlanStep, note: string): boolean {
  const access = /进入|探入|深入|穿过|穿越|(?:探索|探查|抵达|到达).{0,28}(?:内部|深处|内侧)|\b(?:enter|go inside|explore .{0,24}interior|reach .{0,24}inside)\b/iu;
  const inspect = /是否|能否|可否|能不能|有没有|检查.{0,12}(?:阻塞|障碍|通行)|\b(?:whether|check if|assess access)\b/iu;
  const criterion = access.test(step.do) || inspect.test(step.do) ? step.do : step.judgment ?? '';
  const entryAt = criterion.search(access);
  const questionAt = criterion.search(inspect);
  if (entryAt < 0 || (questionAt >= 0 && questionAt < entryAt)) return false;

  const cannotEnter = /(?:无法|不能|未能|尚未|没能|没有|还没|未)(?:继续|再|顺利)?(?:进入|深入|通行|通过|穿过|进去|入内|前进)|进不去|\b(?:could not|cannot|unable to|couldn't) (?:enter|proceed|go (?:inside|deeper))\b/iu;
  const obstructed = /(?:入口|通道|门口|去路)(?:处|仍|还|依然){0,2}(?:被.{0,20})?(?:阻挡|堵住|挡住|拦住|封住|封锁|堵塞|封闭|受阻)|\bentrance (?:was |is )?(?:blocked|sealed)\b/iu;
  const outside = /(?:抵达|到达|来到|找到|发现|看见|只到|仅到).{0,20}(?:入口|门口|外侧)|\b(?:reached|found) (?:the )?entrance\b/iu;
  const entered = /(?:已|成功|顺利|实际|绕行|改道|并)(?:经|从.{1,16})?(?:进入|深入|穿过|穿越|探入|探索了?内部)|(?:探查|探索).{0,18}(?:内部|深处).{0,8}(?:完成|完毕)|\b(?:entered|went inside|explored the interior)\b/iu;
  let result: 'unknown' | 'outside' | 'inside' = 'unknown';
  for (const part of note.split(/[，,。；;！!\n]|(?:但是?|随后|后来|最终|\bbut\b)/iu)) {
    if (cannotEnter.test(part) || obstructed.test(part)) {
      result = 'outside';
    } else if (entered.test(part)
      && !/(?:计划|准备|打算|需要|还需|尝试|未能|尚未|没有|未成功|\bnot\b)/iu.test(part)) {
      result = 'inside';
    } else if (result === 'unknown' && outside.test(part)) {
      result = 'outside';
    }
  }
  return result === 'outside';
}

/** Reporting an attempted handoff is not the same as reporting receipt.
 * Check actual delivery judgments only. Asking if someone wants the items,
 * leaving a parcel for later and recording an absent player are distinct. */
function unconfirmedDelivery(step:GoalPlanStep,note:string) {
  const criterion=step.judgment?.trim()??'';
  if (!/(?:当面交接|确认(?:接收|收到).{0,8}交付|确认并交接|本人签收|完成交付|交付完成|交接完成|confirm(?:ed)? delivery|handed over in person)/iu.test(criterion)
    || !/交付|交接|递交|送给|交给|移交|hand (?:over|off)|deliver/iu.test(step.do)
    || /是否|能否|询问|确认需求|记录(?:结果|状态)|或(?:等待|登记|取消|暂存)|whether/iu.test(criterion)) return false;
  return !confirmsDelivery(note);
}

export function confirmsDelivery(note:string){
  let confirmed=false;
  for (const part of note.split(/[，,。;；!！\n]/u)) {
    if (/离线|不在线|未上线|不在场|等.{0,20}上线|拒收|未收到|没有收到|没收到|尚未领取|未领取|未接收|没能接收|未签收|(?:不能|未能|无法|未|没有|没法|尚未|还没|待).{0,8}(?:交付|交接|签收|收货|接收|确认)|(?:交付|交接|签收|接收).{0,6}(?:失败|未成|不了|不明|待确认)|\boffline\b|\b(?:not|cannot|unable to|failed to) (?:deliver|hand|receive)/iu.test(part)) {
      confirmed=false;
      continue;
    }
    if (/计划|拟|准备|打算|需要|尝试|等候|等待|还需|可用|预计|如果|能否|是否|明天|稍后|再交|届时|到时|未证实|待核|不代表|不确定|没有|不能|未确认|还没|未完成|pending|intend/iu.test(part)) continue;
    if (/(?:交接|交付|移交)(?:已|确认)?(?:完毕|完成|成功)|(?:已经?)(?:向.{1,20})?(?:当面)?(?:完成(?:了)?)?(?:交接|交付|移交|交给)|(?:确认|已)(?:收到|签收|收货|接收)|confirmed delivery|handed over in person/iu.test(part)) confirmed=true;
  }
  return confirmed;
}

// Arrival, sending an invite, getting a reply and actually setting off are
// separate milestones. Reject an explicit mismatch, never infer consent.
function missingSocialResult(step: GoalPlanStep, note: string): string | null {
  const criterion = step.judgment ?? '';
  const survey = /(?:是否|有没有|能否|有无).{0,14}(?:答复|回复|回应|回话|出发|同行)|\b(?:whether|check if)\b/iu;
  if (survey.test(criterion) || survey.test(step.do)) return null;
  const travel = /(?:一起|一同|共同|结伴|同行|两人|双方).{0,6}(?:走到|前往|移动|出发|抵达|到达|上路)|\b(?:set off|travel(?:led)?|depart(?:ed)?) together\b/iu;
  const exchange = /(?:收到|等到|等待|听到|听取|对方|有人|玩家).{0,10}(?:回复|回应|回话|答复|回答|确认)|已交流|相互交流|双方对话|商量好|达成一致|\b(?:reply from|receive .{0,8}reply|conversation)\b/iu;
  const send = /(?:发送|发出).{0,8}(?:消息|问候|私聊)|邀约|邀请|打招呼|问候|说话|\b(?:invite|greet|say hello)\b/iu;
  const required = travel.test(criterion) || exchange.test(criterion) || send.test(criterion) ? criterion : step.do;
  const journey = travel.test(required) && !/(?:同意|约定|约好|商量|答应|计划|邀请).{0,10}(?:同行|一起|共同|结伴|出发)/u.test(required);
  const reply = exchange.test(required);
  if (!journey && !reply && !send.test(required)) return null;

  const nearby = /贴近|接近|靠近|走近|身边|在场|在附近|看见|看到|视野出现|\b(?:nearby|approached|next to)\b/iu.test(note);
  const invited = /已.{0,6}(?:邀请|邀约|发出|打招呼|问候)|已发(?:送|了|出)|发了|\b(?:invited|sent|greeted)\b/iu.test(note);
  const waiting = /(?:等(?!到)|尚未|还没|未|没有|没等到).{0,12}(?:回复|答复|回应|回话|回答|答应)|\b(?:waiting for .{0,10}reply|no (?:reply|response))\b/iu.test(note);
  const answered = note.split(/[，,。；;！!\n]|(?:但是?|随后|后来|最终|\bbut\b)/iu).some(part =>
    !/(?:等待|未|还没|没有|等他|等她|等对方|\bnot\b)/iu.test(part)
    && /(?:回复|回话|回答|答复|回应)(?:了|说|道|[：:])|(?:收到|等到|听到|已有|已给出).{0,8}(?:回复|回应|答复)|已(?:经)?(?:交流|沟通|对话)|答应|拒绝|明确同意|\b(?:replied|responded|declined)\b/iu.test(part));
  if (journey) {
    const planned = /约好|同意|答应|准备|计划|等.{0,8}出发|还没出发|尚未出发|\bagreed to\b/iu;
    const moved = /(?:已经?|实际|随后|正在)(?:同行|(?:一起|一同|结伴|共同)(?:走|移动|出发|抵达|到达))|(?:同行|走了|移动了?)\s*\d+\s*格|\b(?:travelled|departed|set off) together\b/iu;
    if ((nearby || invited || waiting || planned.test(note)) && !moved.test(note)) return '结伴出发或同行的实际进展';
  } else if (reply) {
    if ((nearby || invited || waiting) && !answered) return '对方的实际回应，走近或发出邀约不足以证明已交流';
  } else if (nearby && !invited && !answered && !/发言|说了|问了|说过|打了招呼|聊了/u.test(note)) {
    return '实际发言，走近并不代表已打招呼';
  }
  return null;
}

// A sufficiency check ("is material enough?") must not be accepted as complete
// when the closing note still admits shortage or needing to gather more.
// Steps whose criterion explicitly asks to record/list gaps remain allowed.
function shortageContradictsStep(step: GoalPlanStep, note: string): boolean {
  const criterion = [step.do, step.judgment ?? ''].join(' ');
  const expectsSufficiency = /(?:是否够|够不够|够用|足够|备够|备齐|齐全|充足|准备就绪|\b(?:enough|sufficient)\b)/iu.test(criterion);
  if (!expectsSufficiency) return false;
  if (/(?:(?:记录|列出|登记|盘点|核清|统计).{0,10}缺口|记录实测.{0,10}缺口|盘点并记录|统计缺口)/u.test(step.judgment ?? '')) return false;
  const shortage = /(?:材料|物资|原料|木料|木头|原木|木板|圆石|石头|方块|工具|羊毛|铁锭?|砖|玻璃|沙子|泥土)(?:还|仍|依然)?(?:缺|不够|不足|还差|用完了?|耗尽)|(?:还缺|还差)(?:点|些|不少|\s*\d+\s*(?:个|块|组|份)?)?(?:材料|物资|原料|木头|原木|木板|圆石|石头|方块|羊毛|铁锭?|砖|玻璃|沙子|泥土)|(?:得|需|要|还得)再去(?:采|砍|挖|补|凑|收集)|\b(?:still (?:short|missing|need more)|not enough (?:materials?|supplies|wood|planks|logs|stone|iron|wool|glass|bricks?))\b/iu;
  const resolved = /(?:已|已经)(?:补齐|备齐|凑齐|够用|足够|采够|不再缺)|不再缺|\b(?:now enough|gathered enough|restocked|sufficient now|no longer short|have enough now)\b/iu;
  let state: 'unknown' | 'short' | 'ready' = 'unknown';
  for (const part of note.split(/[，,、。；;！!\n]|(?:但是?|不过|随后|后来|最终|\bbut\b)/iu)) {
    const hasShortage = shortage.test(part);
    const hasResolved = resolved.test(part);
    if (hasShortage) state = 'short';
    else if (hasResolved) state = 'ready';
  }
  return state === 'short';
}

/** An explicit current stock requirement can be displayed even if the route
 * involves storage. Displaying a quantity is never proof of a pickup. */
export function personalCountHint(judgment: string | null) {
  const floor=inventoryMinimum(judgment);
  if (floor?.personal) return {label:floor.label,required:floor.required};
}

/** Single read contract for held goals, active checkpoints and completion. */
export function confirmedFreeSlots(ctx?: GoalProbeContext): number | null {
  if (ctx?.inventoryReady?.() !== true || ctx.world.inventoryReady?.() === false) return null;
  const n = ctx.freeInventorySlots?.();
  return typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 36 ? n : null;
}

/** A personal slot minimum is separate from the quantity of an item.
 * Only accept a complete registered criterion, never a count in a title,
 * handoff or model response. "Enough" requires at least one physical slot.
 * Passing that lower bound doesn't prove that a particular pickup fits. */
export function carriedSpaceCriterion(step: Pick<GoalPlanStep,'judgment'> & Partial<Pick<GoalPlanStep,'verify'>>) {
  if (step.verify?.length || !step.judgment || !/空[位格]/u.test(step.judgment)) return;
  const parts = step.judgment.trim().replace(/[。.]$/u,'').split(/\s*[,，;；]\s*/u);
  if (parts.length > 2) return;
  const head = /^((?:自己(?:的)?|我的)?(?:背包[里中内]?|身上|随身))\s*(?:实测)?\s*/u.exec(parts[0]!);
  if (!head) return;
  const body = parts[0]!.slice(head[0].length);
  const item = parts.length === 2 ? head[1]! + body : undefined;
  if (item !== undefined && !personalCountHint(item)) return;
  const slot = parts[1] ?? body;
  const m = /^(?:空位|空格)\s*(?:(?:至少|不少于|>=|≥)\s*([1-9]\d?)\s*(?:格|个)?|充足|足够)$/u.exec(slot)
    ?? /^(?:至少|不少于)\s*([1-9]\d?)\s*个?空[格位]$/u.exec(slot);
  if (m) return { minimum: Number(m[1] ?? 1), item };
}

export function carriedSpaceGap(step: GoalPlanStep, ctx?: GoalProbeContext) {
  const need = carriedSpaceCriterion(step);
  if (!need) return;
  const free = confirmedFreeSlots(ctx);
  if (free === null || free < need.minimum) return { required: need.minimum, free };
}

export function goalSpaceGaps(goals: readonly {slot: number; status?: string; plan: GoalPlan}[], ctx?: GoalProbeContext) {
  return goals.flatMap(goal => {
    if ((goal.status && goal.status !== 'active')
      || !goal.plan?.steps?.some(s => s.state === 'pending' && /空[位格]/u.test(s.judgment ?? ''))) return [];
    const step = goalPlanSummary(goal.plan).next;
    const gap = step?.state === 'pending' && !step.blocker ? carriedSpaceGap(step, ctx) : undefined;
    return gap ? [{slot: goal.slot, ...gap}] : [];
  });
}

export function spaceGapText(gap: {required: number; free: number | null}) {
  const advice = gap.required > 36 ? '随身仅 36 格，修订所需格数。'
    : gap.free === null ? '等容器关闭、光标和背包同步。' : '先腾出 ' + (gap.required-gap.free) + ' 格，能叠放不等于有空格。';
  return '背包空格实测 ' + (gap.free ?? '未同步') + '/' + gap.required + '。' + advice;
}

export function goalSpaceText(gaps: ReturnType<typeof goalSpaceGaps>) {
  return gaps.map(g => '#' + g.slot + ' ' + spaceGapText(g)).join(' ');
}

/** Narrow bridge for old judgment-only collection steps. The quantity
 * must stand alone or be paired only with a personal slot requirement.
 * Never infer it from a title, transfer, NPC objective or past report. */
export function pickupThreshold(step:Pick<GoalPlanStep,'do'|'judgment'>) {
  if (!step.judgment || typeof step.do!=='string') return;
  const hit = inventoryMinimum(carriedSpaceCriterion(step)?.item ?? step.judgment);
  if (!hit || /他人|别人|同伴|队友|公会|箱|存储|仓库|仓储|领地|统计|估算|累计|合计|历史|交付|上交|递交|交易|提交|已用|消耗|放置|不需要|无需|不用|是否|记下|记录|如果|若|(?<![a-z])(?:total|deliver|deposit|store|trade|check)(?![a-z])/iu.test(step.do)) return;
  const {label,required}=hit;
  if(!hit.personal && !(step.do.includes(label) && /拾取|捡到|捡起|集齐|凑齐|凑足|收集|攒够|采集|拿到|备齐|备足|搜集|捡够/u.test(step.do))) return;
  return {label,required};
}

/** An admission of a numeric gap cannot be positive evidence. A newer
 * success report may supersede an earlier shortfall, never the reverse. */
function pickupShortfall(step:GoalPlanStep,note:string):boolean {
  if (!/(?:还[缺差]|仍[缺差]|距|差\s*[1-9])/u.test(note)) return false;
  const target=pickupThreshold(step);
  if(!target) return false;
  let missing=false, own=false;
  for(const clause of note.split(/[，,。!！;；\n]/u)) {
    if(!clause.trim()) continue;
    if(clause.includes(target.label)) {
      own=true;
      if(/已达(?:到|标)?|补齐|已够|已凑齐|已实收/u.test(clause)) missing=false;
    }
    if(!own) continue;
    const gap=/(?:距离?|离|目标)\s*([1-9]\d{0,5})\s*(?:根|个|块|件|枚|份|张|颗|支|条|只|本)?\s*(?:还|仍)?[差缺]\s*([1-9]\d{0,5})/u.exec(clause);
    if(gap && Number(gap[1])===target.required && Number(gap[2])<=target.required) missing=true;
    else if(/^(?:还|仍)[差缺]\s*([1-9]\d{0,5})\s*(?:根|个|块|件|枚|份|张|颗|支|条|只|本)?\s*$/u.test(clause.trim())) missing=true;
    if(!clause.includes(target.label)) own=false;
  }
  return missing;
}

/** Only reject a direct contradiction of a single explicit upper bound.
 * No inference from arbitrary coordinates, walking distance, old attempts,
 * or reports comparing several pairs. Passing this check proves nothing. */
function distanceJudgmentIssue(step: GoalPlanStep, note: string): string | undefined {
  if (!step.judgment || step.verify) return;
  const criterion = step.judgment.normalize('NFKC');
  if (/[?或]|是否|能否|无需|不要求|不限|任选|分别|\b(?:whether|or|optional)\b/iu.test(criterion)) return;
  const limits = [...criterion.matchAll(/(?:距离|相距|间距|\bdistance)\s*(?:≤|<=|不超过|至多|at most)\s*(\d{1,5}(?:\.\d{1,3})?)\s*(?:格|blocks?\b)/giu)];
  if (limits.length !== 1) return;
  const max = Number(limits[0]![1]);
  const current = note.normalize('NFKC').trim();
  if (/[?]|上次|曾经|起初|当时|原先|此前|历史|之前|若是|假如|如果|是否|预计|可能|原来|最初|修正前|移动前|\b(?:was|previously|before|if|would)\b/iu.test(current)) return;
  const measurements = [...current.matchAll(/(?:距离|相距|间距|\bdistance)\s*(?:仍为|为|约|实测|是|[:=]|is|of)?\s*(\d{1,5}(?:\.\d{1,3})?)\s*(?:格|blocks?\b)/giu)];
  if (measurements.length > 1) return;
  const distance = measurements.length ? Number(measurements[0]![1]) : undefined;
  const violation = /(?:^|[,;。\n])\s*(?:两点|实测|实际|仍)?超过\s*(\d{1,5}(?:\.\d{1,3})?)\s*格(?:阈值|上限|限制)/u.exec(current);
  const breached = violation && Number(violation[1]) === max;
  if (distance === undefined ? !breached : distance <= max) return;
  if (distance !== undefined && !breached) {
    const preceding = current.slice(0, measurements[0]!.index).split(/[,;。!\n]/u).at(-1)!.trim();
    if (!/^(?:实测|测得|直线|两点|两者|复测|最终|目前|当前|actual|measured)?$/iu.test(preceding)) return;
  }
  return '本步距离上限为' + max + '格，' + (distance !== undefined ? '回报距离约' + distance + '格' : '回执明确超限') +
    '。先调整位置并复测，未满足时保留本步，别直接结案。';
}

// A manual assessment can include route quality. Only disprove an explicit
// exact arrival, never turn a matching coordinate into proof of the work.
// Use the destination of the step, not its origin, a chest, or the headline.
export function exactArrivalIssue(step: GoalPlanStep, note: string,
  feet?: { x:number; y:number; z:number }): string | undefined {
  if (!step.judgment || step.verify) return;
  const canonical = (s:string) => s.normalize('NFKC').replace(/−/gu,'-');
  const criterion=canonical(step.judgment), action=canonical(step.do);
  if (!/(?:到达|抵达|站在|走到)(?:指定|目标|确切|精确)(?:的)?(?:坐标|格子|格)|\b(?:reach|at) (?:the )?exact (?:coordinates?|cell)\b/iu.test(criterion)
    || /附近|周边|周围|接近|邻域|误差|半径|范围|是否|能否|不必|无需|不要求|任选|或|任一|[?~]|\b(?:near|within|around|either|whether|optional|or)\b/iu.test(criterion+' '+action)) return;
  const triples=(s:string) => [...s.matchAll(/[\[(]\s*([+-]?\d{1,8})\s*,\s*([+-]?\d{1,5})\s*,\s*([+-]?\d{1,8})\s*[\])]/gu)];
  const points=triples(action);
  const targets=points.filter(m=>/(?:到达|到|至|抵达|前往|站在|\b(?:to|reach|arrive at))\s*(?:目标|指定)?\s*(?:坐标)?\s*$/iu.test(action.slice(0,m.index)));
  if (targets.length!==1 || targets[0]!==points.at(-1)) return;
  const destination=targets[0]!.slice(1).map(Number);
  if (triples(criterion).some(t=>t.slice(1).some((v,i)=>Number(v)!==destination[i]))) return;
  const claim=canonical(note), coords=triples(claim);
  if (coords.length!==1) return;
  const prefix=claim.slice(0,coords[0]!.index).trim();
  const current=/(?:^|[,;。!\n])\s*(?:(?:目前|当前|现在|此刻)?(?:我人|我|本人|人)?(?:位于|在|站在|所在位置|位置)|I am at|currently at)\s*[:=]?\s*$/iu.test(prefix);
  if (!current && !/(?:^|[,;。!\n])\s*(?:已经?|最终|实际|成功)?(?:抵达|到达|走到|到达了|实到|终点|最终位置|\b(?:reached|arrived at))\s*(?:坐标)?\s*[:=]?\s*$/iu.test(prefix)) return;
  const actual=coords[0]!.slice(1).map(Number);
  const live=current && feet ? [feet.x,feet.y,feet.z].map(Math.floor) : undefined;
  const wrong=(point:number[])=>point.some((v,i)=>v!==destination[i]);
  const discrepancy=wrong(actual) ? actual : live?.every(Number.isFinite) && wrong(live) ? live : undefined;
  if (!discrepancy) return;
  const dy=destination[1]!-discrepancy[1]!;
  return '本步终点 ('+destination.join(',')+')，'+(discrepancy===actual?'登记落点':'当前脚下')+' ('+discrepancy.join(',')+') 不符。'
    +(dy?'目标比落点'+(dy>0?'高':'低')+Math.abs(dy)+' 格，核对 Y 的正负和路线方向。':'')
    +'保留进度，检查路径和落脚点，受阻用 block。先用 position 核验终点，再单独核对工程质量。';
}

// Coordinates embedded in a transfer receipt locate a container. They do not
// establish that a new place was visited. Only rule out the clear conflict:
// mixed reports, a visit to a newly found cache and ordinary stock goals
// retain the existing judgment contract.
function stockReceiptForVisit(step: GoalPlanStep, note: string): boolean {
  const criterion = step.judgment;
  if (!criterion || !/(?:新(?:的)?(?:地点|位置|区域|地标)|\bnew (?:site|location|area|landmark)\b)/iu.test(criterion)
    || !/(?:坐标|\bcoordinates?\b)/iu.test(criterion)
    || !/(?:实到|到达|抵达|到访|走到|探访|前往|\b(?:visit|reach|arrive)\b)/iu.test(criterion)) return false;
  if (!/(?:取走|取出|存入|取回|拿出|背包(?:中|里)?(?:出现|新增)|\b(?:withdrew|withdrawn|deposited|took .{1,48} from)\b)/iu.test(note)) return false;
  const affirmative = note.replace(/(?:尚未|没有|未能|未|没)(?:实际)?(?:实到|到达|抵达|到访|走到|探访)|\b(?:did not|could not|never) (?:visit|reach|arrive)\b/giu, '');
  return !/(?:实到|抵达|到达|到访|来到|走到|探访|首次发现|新发现|发现了?新|\b(?:visited|reached|arrived|discovered)\b)/iu.test(affirmative);
}

/** Old checkpoints retain the original text and can be repaired with reopen. */
// A criterion belongs to the plan. Repeating it is not a measurement.
// The board can attach independent evidence from a scoped transfer, observation or server attempt.
type GoalReceiptLink = Pick<GoalJudgmentEvidence, 'observation' | 'depositId' | 'verifiedAttempt' | 'production' | 'acquisition' | 'passage' | 'boatReturn' | 'heightSample' | 'physical'>;

function repeatsCriterion(step: GoalPlanStep, note: string, receipt?: GoalReceiptLink): boolean {
  if (!step.judgment || receipt?.observation || receipt?.depositId || receipt?.verifiedAttempt) return false;
  const key = (text: string) => text.normalize('NFKC').replace(/\s+/gu, '')
    .replace(/≥/gu, '>=').replace(/≤/gu, '<=').replace(/[.。!]+$/u, '');
  // A model can also copy the action, or concatenate action + criterion.
  // Keep numbers, IDs and comparator semantics. A genuinely new fact is a different claim.
  const form = (s:string) => key(s).toLowerCase()
    .replace(/^(?:结果|判断|验收结果|完成情况|步骤|result|outcome):/u,'')
    .replace(/[。,;!、"'“”‘’「」]+/gu,'');
  const claim = form(note), action = form(step.do), check = form(step.judgment);
  return !claim || claim===check || claim===action || claim===action+check || claim===check+action;
}

// Distinguish three facts: the input changed, the downstream mechanism
// responded, and the end result was accepted. Narrative evidence can satisfy a
// judgment, never a server receipt or a live block probe.
function mechanismOutputIssue(criterion:string,note:string) {
  if(!/(?:开关|拉杆|按钮|switch|lever)/iu.test(criterion)
      || !/(?:活塞(?:的)?(?:动作|伸缩|伸出|响应|作动)|piston (?:movement|extension))/iu.test(criterion))return;
  let observed=false;
  for(const part of note.split(/[。;!\n]/u)){
    if(/(?:下次|待查|预计|希望|预期|计划|如果|等到|等待|应当|应该|待确认|待核|未核|将会|准备|想要|假设|是否|[?]|expect|pending|should)/iu.test(part))continue;
    // Output counts must be non-empty and complete. A lever state alone,
    // including a pair of powered transitions, says nothing about the piston.
    const signal=/(?:通断输出|实际通断|实测通断|outputs?)\s*[:=]?\s*(\d{1,6})\s*\/\s*(\d{1,6})(?!\d)/iu.exec(part);
    if(signal)observed=Number(signal[1])>0&&Number(signal[1])===Number(signal[2]);
    else if(/(?:活塞|piston)[^,;。]{0,14}(?:未伸出|未响应|没有动作|没动|无动作|未通电|未触发|did not move)/iu.test(part))observed=false;
    else if(/(?:活塞(?:均|都|实际|确实)?(?:已|已经|成功)?(?:伸出|伸缩|缩回|有动作|动作正常)|\bpiston (?:extended|moved)\b|\bextended["']?\s*[:=]\s*true\b)/iu.test(part))observed=true;
  }
  if(!observed)return '步要求机关输出实测。只看到输入端变化不能证明活塞动作，缺输出证据时保留待办或记录阻碍';
}
function acceptanceIssue(step:GoalPlanStep,note:string,attempt?:string) {
  const criterion=(step.judgment??'').normalize('NFKC');
  const text=note.normalize('NFKC');
  if (!criterion || /是否|不要求|无需|不必|无论|失败也|即使失败|(?:或|或者)\s*(?:未通过|失败)|\b(?:whether|regardless|or failed)\b/iu.test(criterion)) return;
  const output=mechanismOutputIssue(criterion,text);
  if(output)return output;
  const requiresPass=/(?:\b(?:ready|success|accepted|passed)["']?\s*[:=]\s*true\b|(?:验收|复验|核验|校验|\bverify|\bverification)\s*(?:成功|通过)|通过验收|(?:交付|提交|交单)成功|\b(?:verification pass(?:ed|es)|accepted by server)\b)/iu.test(criterion);
  if(!requiresPass)return;
  const conditionalReward=/(?:通过|成功|pass(?:ed|es)).{0,10}(?:领取|领奖|交付|交单|提交)|\b(?:claim|collect)\b.{0,24}\bafter\b/iu.test(criterion);
  // Only a concrete subsequent readback may supersede a denial. A general
  // claim of completion or a future retry is not evidence of approval.
  let approved:boolean|undefined;
  for(const m of text.matchAll(/(?:\b(?:ready|success|accepted|passed)["']?\s*[:=]\s*(?:true|false)\b|(?:验收|核验|交付|交单|提交|复验|校验|verify)\s*(?:不通过|失败|被拒|未成功|待核|待定)|(?:未能?|未获|没能?|没有)通过(?:验收)?|(?:核验|复验|验收|交付|交单|提交|校验|verify)\s*(?:已|已经)?(?:通过|成功)|(?:已|已经|最终|现已|成功)通过验收|\b(?:verification (?:failed|passed|pending)|not accepted)\b)/giu)) {
    const negative=/false|失败|被拒|未|不通过|没|failed|not accepted|待核|待定|pending/iu.test(m[0]);
    const prefix=text.slice(Math.max(0,m.index!-24),m.index);
    if(!negative && /(?:希望|等待|再查|需要|需要等到|应为|直到|目标|要求|确认是否|预期|期望|如果|准备|计划|若|等|再|when|until|expect)\s*[:：]?\s*["'{]*$/iu.test(prefix))continue;
    const tail=text.slice(m.index!+m[0].length);
    if(!negative && /^(?:后|才|再|的话|时|[?])/u.test(tail))continue;
    if(negative && /^(?:不(?:领奖|宣称|领取|认定)|也(?:不|算))/u.test(tail)
        && /(?:如果|假如|若|原则|约定|规则)\s*[:：]?\s*$/u.test(prefix))continue;
    approved=!negative;
  }
  if(approved===false || (conditionalReward&&!approved&&!attempt))return '步要求验收或交付成功，目前未证实通过。保留待办或记录阻碍，核对新的有效结果再继续，不要直接领奖';
}

// Every write and every projection of a restored judgment must apply
// the same rules. In particular a replay cannot turn a refusal into credit.
function judgmentIssue(step: GoalPlanStep, stepNumber: number, trimmed: string, at: number, receipt?: GoalReceiptLink):
  {ok:false; incomplete:true; error:string} | undefined {
  const unmet = acceptanceIssue(step,trimmed,receipt?.verifiedAttempt) ?? heightIssue(step, receipt?.heightSample, at) ?? physicalJudgmentIssue(step,trimmed,at,receipt?.physical)
    ?? progressIssue(step, trimmed, receipt?.verifiedAttempt);
  if (unmet) return {ok:false, incomplete:true, error:'第 '+stepNumber+' 步'+unmet};
  const boat = boatRequirement(step);
  if (boat && !validBoatReturn(step, receipt?.boatReturn, 0, Number.MAX_SAFE_INTEGER)) {
    return {ok:false, incomplete:true, error:'第 '+stepNumber+' 步缺'+(boat === 'voyage' ? '同一艘船的航行和' : '')+
      '实际收船入包回执。靠岸、下船或船消失不能证明入包。先保留泊位，条件不安全或归属不明用 block，不要追船或改写结论重试'};
  }
  if (boat && /(?:未(?:能|曾)?|没有|还没|尚未)(?:成功)?(?:回收|收船|入包)|尚未确认收进背包|净变化\s*\+?0(?!\d)|\b(?:not recovered|left moored)\b/iu.test(trimmed)
      && !/(?:后来|之后|随后|最终|现已|再|又).{0,18}(?:收回|回收成功|入包)/u.test(trimmed)) {
    return {ok:false, incomplete:true, error:'第 '+stepNumber+' 步说明与收船回执不符。先核对原船和入包时间，保留待办，不要重复收船'};
  }
  if (acquisitionPending(step,trimmed)) {
    return {ok:false,incomplete:true,error:'第 '+stepNumber+' 步入包结果仍未核实，先等掉落结算或查看背包。不要重做或把目击当成实收'};
  }
  if (!acquisitionValid(step,trimmed,receipt?.acquisition)) {
    const required=acquisitionRequest(step);
    if(required?.via==='harvest')return {ok:false,incomplete:true,error:'第 '+stepNumber+
      ' 步未登记。需本次同世界收割 '+required.item+' 实收入包 ≥'+required.required+
      '。取箱或领奖不能证明收割。已换来源就用 revise 按真实来源、成品和交付回执修订原目标，勿补做或重领'};
    const missing=required?.via==='minimum' ? '需同世界已同步的随身 '+required.item+' ≥'+required.required+'。先核对物品 ID、光标和实收数量，不要重复提交说明'
      : required?.via==='source' ? '需背包实有 '+required.item+' 或给出当前可见 '+required.block+' 的准确 [x,y,z]'
      : '需同世界本步的实测入包增量。等待同步，已有物资请直接核对库存，不要为补证重复攻击';
    return {ok:false,incomplete:true,error:'第 '+stepNumber+' 步缺实据，'+missing};
  }
  // A pillar can rescue the player. That alone cannot attest a second,
  // explicit stair-access condition. Leave observations of access open.
  if (/(?:且|并)(?:确认)?(?:螺旋)?(?:楼梯|台阶|阶梯)(?:能走|可走|能通行|可通行)/u.test(step.judgment??'')
      && /塔垫|垫柱|垫高|垫回|搭柱|传送|瞬移/u.test(trimmed)
      && !/(?:实走|走过|走通|走完)(?:了)?(?:螺旋)?(?:楼梯|台阶|阶梯)|(?:楼梯|台阶|阶梯)(?:已实走|已走通|实走通过)/u.test(trimmed)) {
    return {ok:false,incomplete:true,error:'脱困不等于楼梯已通。先保留安全落点，另行核实楼梯通行，无法验走时记录阻碍。'};
  }
  if (invalidMiningJudgment(step, trimmed, receipt?.observation)) {
    return { ok: false, incomplete: true, error: '第 ' + stepNumber + ' 步没登记，需本步实际产物，不能以地标或自行放宽条件替代' };
  }
  if (unresolvedConnection(step,trimmed))
    return {ok:false,incomplete:true,error:'回执明确仍未连通，保留原目标。沿已确认的端点补齐缺口后再验收'};
  if (reportsPendingStep(trimmed,stepNumber) || reportsUnfinishedOutcome(trimmed) || unresolvedOutput(step, trimmed) || sightingDenied(step, trimmed) || sourceStillMissing(step,trimmed)) {
    return { ok: false, incomplete: true, error: `第 ${stepNumber} 步回执明确说明仍有未完成项；保留待办。先补齐并核验，有阻碍用 block 记录，不要改写措辞重试` };
  }
  const missed=passageIssue(step,trimmed,receipt?.passage) ?? distanceJudgmentIssue(step,trimmed) ?? exactArrivalIssue(step,trimmed);
  if (missed) return {ok:false, incomplete:true, error:missed};
  if (accessUnresolved(step, trimmed)) {
    return { ok: false, incomplete: true, error: `第 ${stepNumber} 步要求实际进入或通过，当前只说明到达入口或通行受阻。保留待办，受阻用 block 记录，进入后按所见核验` };
  }
  if (stockReceiptForVisit(step, trimmed)) return {ok:false, incomplete:true, error:
    '第 '+stepNumber+' 步要核对新到访地点。箱子坐标和取物回执只能说明物资变动，不能证明探索。请核对实际到访地点和坐标，取物步骤可引用原回执，无需重取。'};
  if (pickupShortfall(step,trimmed)) return {ok:false, incomplete:true, error:
    '第 '+stepNumber+' 步回执仍有数量缺口，保留待办，补齐随身数量再核验。'};
  if (shortageContradictsStep(step, trimmed)) {
    return { ok: false, incomplete: true, error: `第 ${stepNumber} 步回执说明当前材料仍缺，未满足「够用/足够」条件；保留待办，先用 block 记录缺料阻碍并核对随身与已观察箱子库存（取用箱内物品前须确认归属），补齐后再登记` };
  }
  if (netYieldAction(step) && !reportedNetYield(trimmed)) {
    return { ok: false, incomplete: true, error: '第 ' + stepNumber
      + ' 步要求实收净增，请按实际新增数量核实。有阻碍先用 block 保留进度，不能用一次尝试或旧库存结案' };
  }
  if (pendingSiteDelivery(step, trimmed)) {
    return { ok: false, incomplete: true, error: '第 ' + stepNumber
      + ' 步要求在目的地安放。途中暂存不算送达；保留物品位置，受阻用 block，抵达后按实际放置位置核验' };
  }
  if (unconfirmedDelivery(step,trimmed)) return {ok:false,incomplete:true,error:
    '第 '+stepNumber+' 步缺实际交接结果。离线、备齐、发出消息或只见物品丢出均不能当作签收。保留约定，先补足剩余用料，等对方在场再核实，期间可做其他事。'};
  const missing = missingSocialResult(step, trimmed);
  if (missing) {
    return { ok: false, incomplete: true, error: `第 ${stepNumber} 步还缺${missing}。保留待办，按真实反馈登记，无需重复邀约` };
  }
  if (repeatsCriterion(step, trimmed, receipt)) {
    return { ok: false, incomplete: true, error: '第 ' + stepNumber
      + ' 步只重复了验收条件或步骤说明，未登记。核对实际数量或现场结果，受阻用 block，不要改写条件重试' };
  }
  if (!receipt?.verifiedAttempt && !attestedChange(step,trimmed,receipt?.production)) {
    return {ok:false,incomplete:true,error:'第 '+stepNumber+
      ' 步要求本次成品入包的实际变化。核对同世界制作或取出成品的回执，按“成品ID 前数→后数”登记；已有库存和投料不能证明产出。受阻用 block，勿重做或猜数'};
  }
}

// Array index (not the display number) also makes findIndex callbacks
// validate the same step as the original write.
export function judgmentNeedsReview(step: GoalPlanStep, index=0): boolean {
  if (step.state !== 'judged') return false;
  const evidence=step.evidence;
  return !step.judgment || !evidence || !('note' in evidence) || typeof evidence.note !== 'string'
    || !evidence.note.trim() || !!judgmentIssue(step, index+1, evidence.note, evidence.judgedAt, evidence);
}

export function recordGoalJudgment(
  plan: GoalPlan,
  stepNumber: number,
  note: string,
  at: number,
  receipt?: GoalReceiptLink,
): { ok: true; completed: number; total: number; next: GoalPlanStep | null } | { ok: false; error: string; incomplete?: true } {
  const index = stepNumber - 1;
  const step = plan.steps[index];
  if (!step) return { ok: false, error: `没有第 ${stepNumber} 个里程碑` };
  if (!step.judgment) {
    // 回执说明已登记的目标类型及其自动验收方式。
    const what = describeProbes(step.verify);
    const nextJudgment = plan.steps.findIndex((s, i) => i >= index && s.judgment !== null);
    const awaitingVisit=step.state==='pending' && step.verify?.some(p=>p.source==='position');
    return {
      ok: false,
      error: `第 ${stepNumber} 步登记的是机械核验(${what})，它会自己判定，不用也不能用判断代填`
        + (awaitingVisit ? '；先到原范围安全落脚，不能跳步' : nextJudgment >= 0 ? `；能登记判断的是第 ${nextJudgment + 1} 步` : '；这条目标里没有判断型里程碑'),
    };
  }
  const trimmed = normalizeLegacyMcZhText(note.trim());
  if (!trimmed) return { ok: false, error: 'judgment 说明不能空' };
  if (step.blocker) return { ok: false, incomplete: true, error: `第 ${stepNumber} 步仍有阻塞记录，解除后用 resume 恢复再核验` };
  if (judgmentNeedsReview(step,index)) return { ok: false, incomplete: true, error: `第 ${stepNumber} 步原判断尚未达标，先用 reopen 重开该步` };
  const completed = completedGoalSteps(plan);
  if (completed === plan.steps.length) {
    return { ok: false, error: `本目标共 ${plan.steps.length} 步，均已有里程碑记录，没有下一步。`
      + '请核对实际成果：判断记录有误用 reopen 重开对应步骤；计划改变用 revise 修订；只有目标实际达成才用 done 结案。原记录未改动。' };
  }
  if (hasDag(plan)) {
    if (step.state !== 'pending') {
      return { ok: false, error: `第 ${stepNumber} 步已登记过完成状态；若要重开请用 reopen` };
    }
    if (!isStepReady(plan, index)) {
      const pendingDeps = (step.dependsOn ?? [])
        .map(d => ({ d, idx: resolveDependencyIndex(plan, d) }))
        .filter(x => x.idx >= 0 && !countsAsProgress(plan.steps[x.idx]!,x.idx))
        .map(x => `第 ${x.idx + 1} 步「${plan.steps[x.idx]!.do}」`);
      return {
        ok: false,
        error: `第 ${stepNumber} 步的前置依赖尚未完成：${pendingDeps.join('、') || '步骤当前阻塞'}`,
      };
    }
  } else if (completed !== index) {
    const blocker = plan.steps[completed];
    return {
      ok: false,
      error: `当前应处理第 ${completed + 1} 步，不能越过前面的里程碑`
        + (blocker ? `；第 ${completed + 1} 步是「${blocker.do}」`
          + `(${blocker.judgment ? '判断型，核对成果后登记' : `机械核验:${describeProbes(blocker.verify)}`})` : ''),
    };
  }
  const issue=judgmentIssue(step,stepNumber,trimmed,at,receipt);
  if (issue) return issue;
  step.state = 'judged';
  step.evidence = { ...receipt, judgedAt: at, note: trimmed };
  step.completedAt = at;
  plan.readyAnnounced = false;
  return { ok: true, ...goalPlanSummary(plan) };
}

export function reopenGoalJudgment(
  plan: GoalPlan,
  stepNumber: number,
): { ok: true; completed: number; total: number; next: GoalPlanStep | null } | { ok: false; error: string } {
  const step = plan.steps[stepNumber - 1];
  if (!step) return { ok: false, error: `没有第 ${stepNumber} 个里程碑` };
  if (!step.judgment) return { ok: false, error: `第 ${stepNumber} 步不是判断里程碑` };
  if (step.state !== 'judged') return { ok: false, error: `第 ${stepNumber} 步还没有判断记录` };
  step.state = 'pending';
  step.evidence = null;
  step.completedAt = null;
  plan.readyAnnounced = false;
  return { ok: true, ...goalPlanSummary(plan) };
}

export function goalPlanDoneIssue(plan: GoalPlan): string | null {
  const issue=planEvidenceIssue(plan);
  if (issue) return issue;
  // Older persisted plans may already have an incomplete judgment. Do not
  // rewrite history or silently discard the outstanding work at close.
  const blocked = plan.steps.findIndex(s => s.blocker);
  if (blocked >= 0) return `第 ${blocked + 1} 步仍有阻塞记录，解除后用 resume 恢复再核验`;
  const partial = plan.steps.findIndex(judgmentNeedsReview);
  if (partial >= 0) return `第 ${partial + 1} 步判断仍有未完成项，用 reopen 重开该步后补齐并核验`;
  const summary = goalPlanSummary(plan);
  if (summary.completed < summary.total) {
    return `只有 ${summary.completed}/${summary.total} 项里程碑完成；下一步 #${summary.completed + 1} ${summary.next?.do}`;
  }
  const frontier = latestMechanicalFrontier(plan);
  if (frontier !== null) {
    const evidence = plan.steps[frontier].evidence;
    if (!evidence || !('verdict' in evidence) || evidence.verdict !== 'ok') {
      const detail = evidence && 'results' in evidence ? evidence.results.map((result) => result.text).join('；') : '没有新鲜旁证';
      return `最后一项机械旁证还不能结案：${detail}`;
    }
  }
  return null;
}

export function renderGoalPlanTransition(transition: GoalPlanTransition): string {
  if (transition.kind === 'advance') {
    const evidence = transition.evidence.length > 0 ? `：${transition.evidence.join('；')}` : '';
    const next = transition.next ? `；下一步 ${transition.next}` : '';
    return `登记条件符合，进度 ${transition.to}/${transition.total}${evidence}${next}；此前 verify 已自动核验，勿补 milestone，实际成果另核`;
  }
  if (transition.kind === 'regress') {
    return `第 ${transition.step}/${transition.total} 项当前旁证已失效：${transition.evidence.join('；')}；登记条件进度退回 ${transition.to}/${transition.total}`
      + '。这不否定此前动作已经发生；先核对该条件是否仍代表本步成果。历史动作及净变化应以原回执用 judgment 登记，条件选错时用 revise 修订，不要仅为恢复读数重做旧阶段。';
  }
  return `${transition.total} 项里程碑的登记条件均有记录；核对记录确实证明各阶段成果后，用 mc_goal done 明确结案`;
}
