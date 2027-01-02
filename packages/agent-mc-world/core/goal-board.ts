import { ASIDE_GUIDE, asideLine, editAside, parseAside, repurposesSlot, type AsideEdit, type GoalAside } from './goal-aside.ts';
import { observePhysicalAction } from './goal-physical-witness.ts';
import { arrivalHeight } from './goal-measurements.ts';
import { boatRequirement, validBoatReturn } from './goal-boat-return.ts';
import { stepIntent, addedArrivalPathIssue, arrivalPathStep, legacyWalkContract, maintenanceWalk, overlapsPath, sameEndpoints, pathConflict, separateWalkCheck, walkCheckHint, pathContract, pathProbes, lostPathProbe, deferredSurvey, roadPlanIssue, trailPlanHint } from './goal-path.ts';
import { acquisitionRequest, acquisitionSummary, acquisitionPending, readAcquisition, resolveInventoryLabel } from './goal-acquisition.ts';
import { attestedChange, observedProduction, productionRequest } from './goal-production.ts';
import { reportsPendingStep } from './goal-output.ts';
import { harvestClaimIssue, harvestScope } from './goal-harvest.ts';
import { depositDiscrepancy, prepareDepositJudgment } from './goal-deposit.ts';
import { passageContract, passageHint, validPassage } from './goal-passage.ts';
import { stockLabels, deliveryTarget, outstandingDelivery, pendingHandoffStock, type Delivery } from './goal-delivery.ts';
import { zhName } from './names.ts';
import { GEAR_SLOT_INDEX } from './gear-slots.ts';
import { heldBlockerView, heldInventoryChecks, heldInventoryText, namedCollection } from './goal-materials.ts';
import { isDeepStrictEqual } from 'node:util';
import { scalarPausePair } from '../src/contracts/tool-diagnostics.ts';
import { currentExploration, explorationSummary, matchesExplorationReceipt, sighting, type ExplorationEvidence } from './goal-exploration.ts';
import { goalAttention } from './goal-attention.ts';
import { evidenceExcerpt } from '../src/contracts/evidence-text.ts';
import { isObservedAir, matchesObservedBlock } from './block-evidence.ts';
import {
  GOAL_PLAN_SCHEMA, goalVariantIssue, goalPositionHint, evaluateGoalPath, planEvidenceIssue, isStepReady, confirmedFreeSlots, goalInventoryPlan, goalPlanDoneIssue, goalPlanSummary, milestoneLabel, goalRegionIssue, judgmentNeedsReview, parseGoalPlan, recordGoalJudgment, reopenGoalJudgment,
  type GoalCompare, type GoalPlan, type GoalProbe, type GoalProbeContext,
} from './goal-plan.ts';
import { type PwsrTableDecl, PWSR_OVERNIGHT_NOTE } from './realm-tables.ts';
import { normalizeLegacyMcZhText } from './names.ts';


// ---------------------------------------------------------------------------
// mc_goal:PWSR 表其一(最小实例)
// ---------------------------------------------------------------------------

/** 目标的格数上限。五格是刻意的小:它是她的注意力清单,不是待办数据库 */
export const GOAL_SLOTS = 5;

/** 一条目标。`slot` 是她认的号(#1..#5);撤掉之后那个号空出来,下一次 add 补上 */
export interface MinecraftGoal {
  exploration?: ExplorationEvidence[];
  /** Saved intention checkpoint time; never the time of a current observation. */
  recoveredAt?: number;
  revision?: number;
  /** Earliest receipt that can establish fresh production for the current plan. */
  revisionStartedAt?: number;
  slot: number;
  text: string;
  /** 可选的追踪分类；自由文本，常见值如收集、击杀、捕获、探索、建造、种植。 */
  kind?: string | null;
  /** 被计数的物品、实体、地点或工程阶段。 */
  target?: string | null;
  progress?: { current: number; total: number | null; unit: string | null } | null;
  plan: GoalPlan;
  /** 关联的蓝图键；未绑定为 null。 */
  blueprint: string | null;
  /** 关联的项目/工地/结构标识（可选）。 */
  /** Server-issued attempt binding. Never accepted in model input. */
  evidenceScope?: string;
  projectId?: string | null;
  siteId?: string | null;
  structureId?: string | null;
  /** 目标板调度状态（缺省视为 active）。 */
  status?: 'active' | 'paused' | 'blocked';
  /** 结构化阻塞类型：用于无须依赖自然语言正则即可识别缺料保护等状态。 */
  blockerKind?: GoalBlockerKind | null;
  /** Internal only. Evidence for an explicitly declared, purely material wait. */
  materialHold?: { revision:number; bill:{item:string;required:number}[] };
  blockerReason?: string | null;
  /** 实体告示牌/成书锚点坐标。 */
  signAnchor?: { x: number; y: number; z: number; dimension: string; text?: string } | null;
  /** 最近一次推进时间戳。 */
  lastProgressAt?: number;
  blockedSince?: number;
  /** A deliberate change of focus, distinct from a successful step. */
  resumedAt?: number;
  /** Revising a plan does not clear the previous hold or verify a new attempt. */
  recheckHold?: boolean;
  /** Set when a revision removed or relaxed a mechanical verification criterion. */
  criteriaWeakened?: boolean;
  /** Quantity promised in a target, independent of the route and current stock. */
  delivery?: Delivery;
  /** 登记那一刻的游戏内天数;拿不到(没连上/服务端没给)为 null */
  day: number | null;
  /** 登记那一刻的现实时刻(部署时区的 nowIso 串) */
  realTime: string;
  /** 登记那一刻的毫秒戳,只用来算「挂了多久」 */
  at: number;
}

export type GoalBlockerKind = 'material_shortage' | 'access' | 'dependency' | 'other';

export interface GoalTable {
  list: MinecraftGoal[];
  aside?: GoalAside;
}

/** A blocked plan can outlive every item condition in its earlier
 * revisions. A name in the old reason selects a live *display* fact only.
 * Do not infer acquisition, inventory stock, task progress or a release. */
function heldEquipmentReading(reason:string, goal:MinecraftGoal, ctx:GoalProbeContext) {
  if (!ctx.realm || !ctx.dimension || !ctx.inventoryRegistry || !ctx.equipment || ctx.inventoryInFlight ||
      ctx.inventoryReady?.()!==true || ctx.world.inventoryReady?.()===false || ctx.cursorClear?.()!==true ||
      goalRegionIssue(goal.plan,ctx.dimension) || ctx.otherAssignment?.(goal)) return;
  const gear=ctx.equipment();
  const shown:string[]=[];
  for (const [slot] of GEAR_SLOT_INDEX) {
    const item=gear[slot];
    if (!item || !/^[a-z][a-z0-9_]{0,63}$/u.test(item) || !Object.hasOwn(ctx.inventoryRegistry,item)) continue;
    const name=zhName(item);
    const localized=/^[\p{Script=Han}]{2,15}$/u.test(name);
    if (!(localized&&reason.includes(name)) &&
        !new RegExp('(?:^|[^a-z0-9_:/.-])(?:minecraft:)?'+item+'(?![a-z0-9_:/-])','i').test(reason)) continue;
    shown.push(slot+'='+(localized?name:item));
    if (shown.length===2) break;
  }
  if (shown.length) return '现装备 '+shown.join('、');
}

/** Per-read presentation for snapshots, handoff and reminders. Keep the
 * registered wording on the board and never infer a release from a hold. */
export function goalInventoryView(goals: MinecraftGoal[], ctx?: GoalProbeContext): MinecraftGoal[] {
  if (!ctx) return goals;
  let space: number | null | undefined;
  return goals.map(goal => {
    if (goal.status === 'paused' || goal.status === 'blocked' || goal.recheckHold) {
      // A full bag at the time of a hold is historical. Put the current reading
      // before the clipped reason, never clear a hold or modify a saved plan.
      const reason = goal.blockerReason;
      if (!reason) return goal;
      const parts:string[]=[];
      const gear=heldEquipmentReading(reason,goal,ctx);
      if (gear) parts.push(gear);
      if (/背包|满包|包满|腾格|清包|\b(?:bag|inventory)\b/iu.test(reason)) {
        if (space === undefined) space = confirmedFreeSlots(ctx);
        if (space !== null) parts.push('现空'+space+'格');
      }
      const rows=heldInventoryChecks([goal],ctx).slice(0,3);
      const held=heldInventoryText(rows);
      if (held) parts.push('随身'+held);
      if (!parts.length) return goal;
      const current = parts.join('，');
      const prefix = current+'；'+(goal.status==='paused'?'暂停时':'受阻时')+'：';
      return { ...goal, blockerReason: prefix + reason,
        [heldBlockerView]: { reason, current, items:rows.map(row=>row.item) } };
    }
    const plan = goalInventoryPlan(goal.plan, ctx);
    return plan === goal.plan ? goal : { ...goal, plan };
  });
}

function nextGoalSlot(table: GoalTable): number | undefined {
  const used = new Set(table.list.map(goal => goal.slot));
  for (let slot = 1; slot <= GOAL_SLOTS; slot++) {
    if (!used.has(slot)) return slot;
  }
  return undefined;
}

const GOAL_BOARD_FULL = `目标板 ${GOAL_SLOTS}/${GOAL_SLOTS} 已满，本次未登记。不影响正常行动或短时同行，按手头约定决定。同一件事用 {} 找原槽。${ASIDE_GUIDE}确已取消才用 drop:{slot,expectedRevision,reason}。`;

/** 登记时刻。现实时刻是主口径(跨场次可对账),游戏内天数只够当一句现场描述 */
export interface GoalStamp {
  day: number | null;
  realTime: string;
  at: number;
}

/**
 * 蓝图键 → 那一条目标尾巴上的进度短句(「已施工 34%,还缺石头 50」)。
 * 接不上蓝图表(纯函数单测、那张图还没装载)时返回 null,由 `goalLine` 退回「待装载」——
 * 不拿一个假的百分比充数。
 */
type BlueprintNote = (key: string) => string | null;

/** 一条目标怎么念,不带蓝图尾巴(蓝图事实自己占一句的地方用它) */
function goalBody(g: MinecraftGoal): string {
  const plan = goalPlanSummary(g.plan);
  const missingProof = roadPlanIssue(g.text,g.plan) ?? planEvidenceIssue(g.plan,g.text);
  const compactReason = g.blockerReason
    ? evidenceExcerpt(g.blockerReason,48)
    : '';
  const statusTag = g.status === 'blocked'
    ? `[阻塞${compactReason ? `:${compactReason}` : ''}]`
    : g.status === 'paused' ? `[暂停${compactReason ? ':' + compactReason : ''}]` : '';
  const next = g.status !== 'blocked' && g.status !== 'paused' ? plan.next : null;
  const nextText = next && (stepIntent(next) + (arrivalPathStep(g.text,next) ? '（勿用路面验到场）' : ''));
  const review = g.plan.steps.findIndex(judgmentNeedsReview);
  const facts = [
    g.kind ? `类型:${g.kind}` : '',
    g.target ? `对象:${g.target}` : '',
    g.progress
      ? `登记进度:${g.progress.current}${g.progress.total === null ? '' : `/${g.progress.total}`}`
        + `${g.progress.unit ? ` ${g.progress.unit}` : ''}（非实时观测）`
      : '',
    missingProof ? '里程碑待复核；用 revise 补验收。'+missingProof :
      `里程碑:${milestoneLabel(g.plan,plan)}${nextText ? `;下一步:${nextText}` : ''}`,
    g.delivery && outstandingDelivery(g) ? '待交付:'+g.delivery.item+'×'+g.delivery.required : '',
    g.criteriaWeakened ? '原核验已放宽' : '',
    review >= 0 ? `第${review + 1}步原判断未达标，用 reopen 重开`+passageHint(g.plan.steps[review]!) : '',
  ].filter(Boolean);
  return `#${g.slot} v${g.revision??1}${statusTag} ${g.text}[${facts.join(';')}]`;
}

/** 一条目标怎么念 */
export function goalLine(g: MinecraftGoal, note?: BlueprintNote): string {
  const bpKey = g.blueprint ?? (g.kind === 'build' ? g.target : null);
  if (!bpKey) return goalBody(g);
  const bpNote = note?.(bpKey);
  if (!g.blueprint && !bpNote) return goalBody(g);
  return `${goalBody(g)}(蓝图 ${bpKey}:${bpNote ?? '待装载'})`;
}

/** 目标登记时间与已挂时长；先报现实时间，游戏内天数作为括注。 */
export function goalAge(g: MinecraftGoal, now: number): string {
  const mins = Math.max(0, Math.round((now - g.at) / 60_000));
  const span = mins < 60 ? `${mins} 分钟` : `${Math.floor(mins / 60)} 小时 ${mins % 60} 分`;
  const clock = `${Number(g.realTime.slice(5, 7))}-${Number(g.realTime.slice(8, 10))} ${g.realTime.slice(11, 16)}`;
  const inGame = g.day === null ? '' : `(挂上那会儿游戏里是第 ${g.day} 天)`;
  return `从现实 ${clock} 挂到现在,挂了 ${span}${inGame}`;
}

/** Display only. A legacy goal remains in its original slot until the owner
 * explicitly revises or pauses it. No waypoint or action is inferred. */
export function goalRegionReview(g: MinecraftGoal, world?: string | null): string | undefined {
  if (g.status === 'paused' || g.status === 'blocked') return;
  const issue = goalRegionIssue(g.plan, world, true);
  if (issue) return `#${g.slot} v${g.revision ?? 1} 用 mc_goal revise 核对原计划。${issue}`;
}

/** 世界快照的目标尾行；空表也渲染，其内容参与快照指纹。 */
export function goalSnapshotLine(list: readonly MinecraftGoal[], note?: BlueprintNote, world?: string | null): string {
  if (list.length === 0) return `目标:0 条(${GOAL_SLOTS} 格全空,用 mc_goal 挂)`;
  const rendered = list.map((g) => {
    const issue = goalRegionReview(g, world);
    return issue || [goalLine(g, note), explorationSummary(g, world)].filter(Boolean).join(' ');
  }).join(' · ');
  const allStalled = list.every((g) => g.status === 'blocked' || g.status === 'paused');
  const stalledBuildWithMaterial = allStalled && list.some((g) =>
    (g.kind === 'build' || Boolean(g.blueprint))
    && /缺|羊毛|材料|蓝图/u.test(g.blockerReason ?? ''));
  const pivotHint = allStalled
    ? '（当前无活跃目标：勿原地站着发呆或连调 end_turn 空等搭档；先排障，暂时无解就保留原目标挂起，立即用 mc_do 做一件单人能验收的事（取粮烹饪、钓鱼、探索、整理或 mc_goal 新增单人目标）；条件变化后核实再 resume。'
      + (stalledBuildWithMaterial
        ? '若建造目标因缺稀缺材料阻塞，可直接用 mc_blueprint {"replace_material":{"key":"<蓝图键>","from":"<缺料英文id>","to":"<已有建材英文id>"}} 一键换料并 mc_goal {"resume":<槽位号>} 恢复施工，勿干等玩家上线；'
        : '')
      + '可整理背包或用 mc_observe {mode:"scene_graph"} 勘察）'
    : '';
  return `目标:${rendered}${pivotHint}`;
}

type GoalProgressRevision = { current: number; total?: number | null; unit?: string | null };

type GoalOp =
  | AsideEdit
  | { kind: 'query'; sightings?: number }
  | {
      kind: 'add';
      text: string;
      blueprint: string | null;
      trackingKind: string | null;
      target: string | null;
      projectId: string | null;
      siteId: string | null;
      structureId: string | null;
      progress: { current: number; total: number | null; unit: string | null } | null;
      plan: GoalPlan;
    }
  | { kind: 'revise'; slot:number; expectedRevision:number; text:string; plan:GoalPlan; reason:string; restartAttempt?:boolean; progress?: GoalProgressRevision | null; blueprint?: string | null; target?: string | null; projectId?: string | null; siteId?: string | null; structureId?: string | null }
  | { kind: 'done'; slot: number }
  | { kind: 'milestone'; slot: number; step: number; judgment: string; evidenceId?: string }
  | { kind: 'reopen'; slot: number; step: number; reason: string }
  | { kind: 'block'; slot: number; reason: string; step?: number; blockerKind?: GoalBlockerKind }
  | { kind: 'pause'; slot: number; reason?: string }
  | { kind: 'resume'; slot: number }
  | { kind: 'anchorSign'; slot: number; pos: readonly [number, number, number]; dimension?: string; text?: string }
  | { kind: 'drop'; slot: number; confirmation?: { expectedRevision: number; reason: string; cancelProject?: string } };

function nonNegativeNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function optionalText(value: unknown): string | null | { error: true } {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') return { error: true };
  return value.trim() || null;
}

function resolveGoalStep(
  raw: unknown,
  slot: number,
  table: GoalTable | undefined,
  fieldLabel: string,
): number | { error: string } {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 1) return raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (/^[1-9]\d*$/.test(trimmed)) return Number(trimmed);
    if (trimmed) {
      const goal = table?.list.find((item) => item.slot === slot);
      if (goal) {
        const idx = goal.plan.steps.findIndex((s) => s.id === trimmed);
        if (idx >= 0) return idx + 1;
        if (/^#[^#]/.test(trimmed)) {
          const alias = goal.plan.steps.findIndex(s => s.id === trimmed.slice(1));
          if (alias >= 0) return alias + 1;
        }
        // Keep numeric and declared id handles stable. Never infer a step
        // from a substring, its order of completion or a partial label.
        const normTrimmed = normalizeLegacyMcZhText(trimmed);
        const matches = goal.plan.steps.flatMap((step, index) => (step.do === trimmed || step.do === normTrimmed) ? [index + 1] : []);
        if (matches.length === 1) return matches[0];
        if (matches.length > 1) return { error: `${fieldLabel} 步骤重名，请用序号 ${matches.join('、')} 或 id 明确指定。` };
        const ids = goal.plan.steps.map((s, i) => (s.id ? `${i + 1}(${s.id})` : `${i + 1}`)).join('、');
        return { error: `${fieldLabel} 找不到步骤 "${trimmed}"（#${slot} 可用步骤：${ids}）` };
      }
    }
  }
  return { error: `${fieldLabel} 要从 1 开始的序号、步骤 id 或唯一完整步骤文字` };
}

// An unbound procurement list can drift into a second slot after a handoff.
// Only reject the same identified design AND the same itemized bill. Explicit
// differences in site/project/target always win over this conservative check.
function repeatedSupplyGoal(list: MinecraftGoal[], op: Extract<GoalOp, {kind:'add'}>): string | undefined {
  function signature(text: string) {
    const s = text.normalize('NFKC');
    if (!/(备料|收集材料|筹料|gather supplies|stockpile)/iu.test(s) || !/(蓝图|blueprint)/iu.test(s)) return;
    const keys = s.match(/[a-zA-Z][a-zA-Z0-9]*(?:[-_][a-zA-Z0-9]+)+/gu) ?? [];
    if (keys.length !== 1 || /-?\d+\s*[, ]\s*-?\d+/u.test(s)) return;
    const counts = Array.from(s.matchAll(/(?:^|[(,、;:\s])([\p{Script=Han}a-zA-Z_]{2,24})\s*[×*]?\s*(\d{1,5})(?=[,、;)\s]|$)/gu),
      m => m[1] + ':' + m[2]);
    if (new Set(counts).size >= 3) return [keys[0], ...counts.sort()].join('|');
  }
  const key = signature(op.text);
  if (!key) return;
  const match = list.find(g => (['siteId','projectId','structureId','target','blueprint'] as const)
    .every(k => (g[k] ?? null) === (op[k] ?? null)) && signature(g.text) === key);
  if (match) return '同一蓝图和备料清单已在 #' + match.slot + ' v' + (match.revision ?? 1)
    + '，未新增。核对原目标后用 revise 更新；不同工程请明确 siteId 或 projectId。';
}

/** Explicit permanent cancellation / abandonment / duplicate-merge clauses. */
export function isExplicitPermanentCancel(reason: string): boolean {
  return /(?:已(?:经)?(?:明确)?(?:取消|撤销|终止|作废)|永久(?:取消|撤销)|合并到|重复目标|不再承接|不再继续|明确放弃|彻底取消)/u.test(reason)
    || /\b(?:permanently (?:cancell?ed|abandoned|dropped)|cancell?ed by (?:the )?(?:owner|player|host|user)|no longer (?:needed|continuing|pursuing)|duplicate goal|superseded by)\b/iu.test(reason);
}

/** Recognize material/supply shortage statements across Chinese & English phrasings,
 * including bare reasons like "材料不足" and quantified items like "缺两块橡木板，补齐后续建". */
export function isMaterialShortageReason(reason: string): boolean {
  if (/(?:材料|物资|原料|建材|库存|木料|木头|原木|木板|圆石|石头|石砖|方块|工具|羊毛|铁锭?|金锭?|铜锭?|煤炭?|砖|玻璃|沙子?|泥土)(?:还|暂时|目前|依然|仍)?(?:不够|不足|不够用|短缺|用完了?|耗尽|还差|缺(?:少|货|口)?)/u.test(reason)) return true;
  if (/(?:缺料|缺材|缺方块|缺建材|材料缺口|物资短缺)/u.test(reason)) return true;
  if (/(?:还差|还缺|尚缺|缺少|缺了|缺)\s*(?:[\d一二两三四五六七八九十百千万几多少]+\s*(?:个|块|组|份|根|把|条|朵|张|颗|片)?)?\s*(?:[橡云白桦丛林金合欢深色樱花红树竹绯红诡异圆黑深板岩砂红青绿白灰黄蓝紫粉橙棕淡石木铁金铜煤]{0,4})?(?:材料|物资|原料|建材|木料|木头|原木|木板|圆石|石头|石砖|方块|工具|羊毛|铁锭?|金锭?|铜锭?|煤炭?|砖|玻璃|沙子?|泥土|火把|栅栏|梯子|楼梯|台阶)/u.test(reason)) return true;
  return /\b(?:short on|out of|not enough|insufficient|missing|lack(?:ing)?) (?:[\d]+ )?(?:[a-z_]+ )?(?:materials?|supplies|resources|blocks|wood|planks|logs|stone|cobblestone|iron|wool|glass|bricks?)\b/iu.test(reason);
}

/** Classify explicit deferral or temporary material-shortage clauses in a
 * drop reason. Returns null for permanent cancellations or unrelated drops. */
export function isTemporaryDeferralReason(reason: string): 'defer' | 'shortage' | null {
  if (isExplicitPermanentCancel(reason)) return null;
  if (isMaterialShortageReason(reason)) return 'shortage';
  // A task noun need not be a separate word in Chinese. Match the *end*
  // of a decision clause so "修桥暂缓" counts, but "暂停站" is not a decision.
  const clauses = reason.normalize('NFKC').split(/[，,。；;：:！!？?\n]/u).map(s => s.trim());
  const defer = clauses.some(s =>
    /(?:暂缓|暂停|搁置一下|先搁置|稍后继续|稍后再做|明天再做|补齐后再|补齐后续建|凑齐后再|齐了再)(?=$|\s|等|建|盖|做|续|来)/u.test(s)
    || /(?:稍后|以后|改天|明天|白天|天亮|回头|之后|下次).{0,12}再(?:回来|试|探|找|走|做|建|采|继续|恢复|顺手)/u.test(s)
    || /先(?:转去|转做|做|去做)(?:其他|别的)/u.test(s)
    || /\b(?:pause|paused|defer|deferred)(?: (?:this|it|the goal))?(?:[.!]?$| for now\b| until\b)/iu.test(s)
    || /\b(?:resume|retry|try again|come back|continue) (?:later|tomorrow|after|when|at dawn)\b/iu.test(s));
  if (defer) return 'defer';
  return null;
}

/** Revision protects against a changed row, not a valid revision copied from
 * the wrong row. A duplicate claim must not silently cancel a third slot.
 * Compare only installed identities. Wording and similar titles do not prove
 * that a commitment was completed, cancelled or belongs to another attempt. */
function duplicateDropIssue(slot: number, reason: string, board: readonly MinecraftGoal[]): string | undefined {
  if (!/重复|合并|去重|\b(?:duplicates?|merg(?:e|ed|ing)|superseded by)\b/iu.test(reason)) return;
  const refs = new Set(Array.from(reason.normalize('NFKC').matchAll(/#\s*(\d+)/gu), m => Number(m[1])));
  const peers = board.filter(g => g.slot !== slot && refs.has(g.slot));
  if (!peers.length) return;
  const prefix = '未撤销 #' + slot + '。';
  if (!refs.has(slot) && peers.length > 1) {
    return prefix + '合并理由只指向其他目标 ' + peers.map(g => '#' + g.slot).join('、')
      + '。核对要撤的原槽和保留项；补前提无需腾出槽位。';
  }
  const goal = board.find(g => g.slot === slot);
  if (!goal) return;
  const keys = ['evidenceScope','projectId','siteId','structureId'] as const;
  if (peers.every(other => keys.some(k => goal[k] && other[k] && goal[k] !== other[k]))) {
    return prefix + '所引目标绑定不同场次或工程，不能当作重复项合并。';
  }
}

/** Parsing and mutation share the same intent check. Typed callers can skip
 * parsing and the slot can acquire a new blocker between these two steps.
 * Refuse a conflicting write without inferring a pause, success or restoration. */
function dropRefusal(slot: number, reason: string, board: readonly MinecraftGoal[] = []):
  { error: string; code?: 'MATERIAL_SHORTAGE_DROP' } | undefined {
  const mismatch = duplicateDropIssue(slot, reason, board);
  if (mismatch) return { error: mismatch };
  const existing = board.find(g => g.slot === slot);
  // Keep cancellation separate from success. A short, explicit claim of
  // completion must use the real completion checks, even on a paused slot.
  if (/(?:^|[，,。；;！!\s])(?:本次|本|此|该|当前)?(?:目标(?:已|已经)?(?:达成|完成)|任务(?:已|已经)?完成|(?:goal|task) (?:achieved|completed|done))[。！.!\s]*$/iu.test(reason)) {
    return { error: '目标达成须先核验，再用 done 标记。drop 只用于撤销，不能代替验收；暂停时先核实条件、按需 resume。' };
  }
  const deferral = isTemporaryDeferralReason(reason);
  if (deferral === 'shortage') {
    return { code: 'MATERIAL_SHORTAGE_DROP', error: materialShortageDropError(slot) };
  }
  if (deferral === 'defer') {
    return { error: `未撤销 #${slot}。暂缓用 {"pause":${slot}} 保留进度，条件恢复用 {"resume":${slot}}。drop 是永久撤销。` };
  }
  // Structured state guard: if this goal is already structurally marked blocked
  // for material shortage, do not allow an unconfirmed non-permanent drop even
  // when the drop reason omits shortage keywords.
  if (!isExplicitPermanentCancel(reason)) {
    if (existing && (existing.blockerKind === 'material_shortage'
      || (existing.status === 'blocked' && isMaterialShortageReason(existing.blockerReason ?? '')))) {
      return {
        code: 'MATERIAL_SHORTAGE_DROP',
        error: materialShortageDropError(slot, `当前处于结构化缺料阻塞状态：${existing.blockerReason ?? '材料缺口未补齐'}`),
      };
    }
  }
}

/** Format a consistent MATERIAL_SHORTAGE_DROP rejection message. */
export function materialShortageDropError(slot: number, detail?: string): string {
  const lead = detail ? `（${detail}）` : '';
  return `未撤销 #${slot}${lead}。临时缺料不要用 drop 永久删除目标或原验收标准。先用 {"block":{"slot":${slot},"reason":"...","kind":"material_shortage"}} 或 {"pause":${slot}} 保留进度，核对随身与已观察箱子库存（取用箱内物品前须确认归属或已获授权），已登记实测缺口时随身补齐后自动恢复，否则核实再用 {"resume":${slot}} 继续。drop 仅用于已明确永久取消的目标。`;
}

function compareImplies(next: GoalCompare, prev: GoalCompare): boolean {
  if (prev.op === '>=') return (next.op === '>=' || next.op === '=') && next.n >= prev.n;
  if (prev.op === '<=') return (next.op === '<=' || next.op === '=') && next.n <= prev.n;
  return next.op === '=' && next.n === prev.n;
}

function probeImplies(next: GoalProbe, prev: GoalProbe): boolean {
  if (next.source !== prev.source) return false;
  if (prev.source === 'inventory' && next.source === 'inventory') {
    return next.item === prev.item && compareImplies(next.count, prev.count);
  }
  if (prev.source === 'blueprint' && next.source === 'blueprint') {
    if (next.key !== prev.key) return false;
    if (prev.loaded !== null && next.loaded !== prev.loaded) return false;
    if (prev.matched !== null && (!next.matched || !compareImplies(next.matched, prev.matched))) return false;
    return true;
  }
  if (prev.source === 'entity' && next.source === 'entity') {
    return next.type === prev.type && isDeepStrictEqual(next.region, prev.region) && compareImplies(next.count, prev.count);
  }
  if (prev.source === 'item' && next.source === 'item') {
    return next.item === prev.item && isDeepStrictEqual(next.region, prev.region) && compareImplies(next.count, prev.count);
  }
  if (prev.source === 'status' && next.source === 'status') {
    if (next.field !== prev.field) return false;
    if (typeof prev.equals === 'boolean') return next.equals === prev.equals;
    return typeof next.equals !== 'boolean' && compareImplies(next.equals, prev.equals);
  }
  return isDeepStrictEqual(next, prev);
}

/** Detect when a revision removed a mechanical verify probe or weakened a
 * required comparison so completion won't masquerade as proving the original plan. */
function didWeakenCriteria(before: GoalPlan['steps'], after: GoalPlan['steps']): boolean {
  const satisfies = (step: GoalPlan['steps'][number] | undefined, required: readonly GoalProbe[]): boolean =>
    Boolean(step?.verify?.length) && required.every(probe => step!.verify!.some(next => probeImplies(next, probe)));
  for (let i = 0; i < before.length; i++) {
    const prev = before[i];
    if (!prev?.verify?.length) continue;
    const byId = prev.id ? after.find(s => s.id === prev.id) : undefined;
    if (byId) {
      if (!satisfies(byId, prev.verify)) return true;
      continue;
    }
    const byDo = after.filter(s => s.do === prev.do);
    if (byDo.length > 0) {
      if (!byDo.some(s => satisfies(s, prev.verify!))) return true;
      continue;
    }
    if (!after.some(s => satisfies(s, prev.verify!))) return true;
  }
  return false;
}

/** `{}` = 查询；add/milestone/reopen/done/drop 一次只受理一个。 */
export function parseGoal(args: Record<string, unknown>, table?: GoalTable, world?: string | null): GoalOp | { error: string; code?: 'GOAL_BOARD_FULL' | 'MATERIAL_SHORTAGE_DROP' } {
  if (Object.hasOwn(args,'sightings')) {
    const slot=args.sightings;
    if (Object.keys(args).length!==1 || typeof slot!=='number' || !Number.isSafeInteger(slot) || slot<1 || slot>GOAL_SLOTS)
      return {error:'sightings 单独传 1..'+GOAL_SLOTS+' 的槽位号，只读取历史观察。'};
    return {kind:'query',sightings:slot};
  }
  args=scalarPausePair('mc_goal',args)??args;
  const operations = ['aside', 'add', 'revise', 'milestone', 'reopen', 'block', 'pause', 'resume', 'anchorSign', 'done', 'drop'] as const;
  const extras = Object.keys(args).filter((key) => !operations.some((operation) => operation === key));
  if (extras.length > 0) {
    return {
      error: `mc_goal 有未知字段: ${extras.join(', ')}。顶层每次只选一项：{} 查询；aside:{text,next} 临时打算；`
        + 'add:{text,plan:[{do,verify|judgment}],kind?,target?}；'
        + 'revise:{slot,expectedRevision,text,plan,reason}（reason 可省）；'
        + 'milestone:{slot,step,judgment,evidenceId?}；reopen:{slot,step,reason}；block/pause/anchorSign；resume:槽位号；done:槽位号；drop:{slot,expectedRevision,reason}。',
    };
  }
  const given = operations.filter((k) => args[k] !== undefined && args[k] !== null);
  if (given.length === 0) return { kind: 'query' };
  if (given.length > 1) {
    return { error: `一次只受理一件事,这次给了 ${given.join(' 和 ')};分开调用` };
  }
  const which = given[0];
  if (which === 'aside') return parseAside(args.aside);
  if (which === 'add' || which === 'revise') {
    const body = args[which];
    if (body && typeof body === 'object' && !Array.isArray(body)
      && (Object.hasOwn(body, 'judgment') || Object.hasOwn(body, 'verify'))) {
      return {error: `${which}.plan[i] 的 do 旁只写 judgment 或 verify 之一，不放在 ${which} 顶层。本次未写入。`};
    }
  }
  if (which === 'add') {
    const obj = args.add;
    if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) {
      return { error: 'add 要一个 {text, plan, kind?, target?, blueprint?, current?, total?, unit?, projectId?, siteId?, structureId?} 对象' };
    }
    if (table && nextGoalSlot(table) === undefined) return { error: GOAL_BOARD_FULL, code: 'GOAL_BOARD_FULL' };
    const body = obj as Record<string, unknown>;
    const fields = ['text', 'plan', 'blueprint', 'kind', 'target', 'current', 'total', 'unit', 'projectId', 'siteId', 'structureId'];
    const extras = Object.keys(body)
      .filter((key) => !fields.includes(key));
    if (extras.length > 0) return { error: `add 有未知字段: ${extras.join(', ')}；支持字段：${fields.join(', ')}。`
      + (extras.includes('type') ? '追踪类型使用 kind，不能写 type；本次未登记新目标。' : '本次未登记新目标。') };
    const { text, plan, blueprint, kind, target, current, total, unit, projectId, siteId, structureId } = body;
    if (typeof text !== 'string' || text.trim() === '') return { error: 'add.text 要一句话,不能空' };
    if (blueprint !== undefined && blueprint !== null && typeof blueprint !== 'string') {
      return { error: 'add.blueprint 要一个蓝图键(字符串)' };
    }
    const key = typeof blueprint === 'string' ? blueprint.trim() : '';
    const trackingKind = optionalText(kind);
    const trackedTarget = optionalText(target);
    const trackedUnit = optionalText(unit);
    const parsedProjectId = optionalText(projectId);
    const parsedSiteId = optionalText(siteId);
    const parsedStructureId = optionalText(structureId);
    if (trackingKind !== null && typeof trackingKind === 'object') return { error: 'add.kind 要一个字符串' };
    if (trackedTarget !== null && typeof trackedTarget === 'object') return { error: 'add.target 要一个字符串' };
    if (trackedUnit !== null && typeof trackedUnit === 'object') return { error: 'add.unit 要一个字符串' };
    if (parsedProjectId !== null && typeof parsedProjectId === 'object') return { error: 'add.projectId 要一个字符串' };
    if (parsedSiteId !== null && typeof parsedSiteId === 'object') return { error: 'add.siteId 要一个字符串' };
    if (parsedStructureId !== null && typeof parsedStructureId === 'object') return { error: 'add.structureId 要一个字符串' };
    const hasProgress = current !== undefined || total !== undefined || trackedUnit !== null;
    const currentNumber = current === undefined ? 0 : nonNegativeNumber(current);
    const totalNumber = total === undefined || total === null ? null : nonNegativeNumber(total);
    if (currentNumber === null) return { error: 'add.current 要一个非负数' };
    if (total !== undefined && total !== null && totalNumber === null) return { error: 'add.total 要一个非负数' };
    const parsedPlan = parseGoalPlan(plan, 'add.plan', world);
    if ('error' in parsedPlan) return parsedPlan;
    const proposal: Extract<GoalOp, {kind:'add'}> = {
      kind: 'add',
      text: normalizeLegacyMcZhText(text.trim()),
      blueprint: key === '' ? null : key,
      trackingKind,
      target: trackedTarget ? normalizeLegacyMcZhText(trackedTarget) : null,
      projectId: parsedProjectId,
      siteId: parsedSiteId,
      structureId: parsedStructureId,
      progress: hasProgress
        ? { current: currentNumber, total: totalNumber, unit: trackedUnit }
        : null,
      plan: parsedPlan,
    };
    const repeated = table && repeatedSupplyGoal(table.list, proposal);
    return repeated ? { error: repeated } : proposal;
  }
  if (which === 'revise') {
    const value=args.revise;
    if(!value || typeof value!=='object' || Array.isArray(value))return {error:'revise requires {slot, expectedRevision, text, plan, reason?, blueprint?, target?, progress?, projectId?, siteId?, structureId?}'};
    const r=value as Record<string,unknown>;
    const reviseExtras=Object.keys(r).filter(k=>!['slot','expectedRevision','text','plan','reason','blueprint','target','progress','projectId','siteId','structureId','restartAttempt'].includes(k));
    if(reviseExtras.length>0)return {error:`Unknown revision field: ${reviseExtras.join(', ')} (allowed: slot, expectedRevision, text, plan, reason, blueprint, target, progress, projectId, siteId, structureId, restartAttempt)`};
    if(!Number.isInteger(r.slot) || Number(r.slot)<1 || Number(r.slot)>GOAL_SLOTS || !Number.isInteger(r.expectedRevision) || Number(r.expectedRevision)<1)
      return {error:'Invalid goal slot or expectedRevision'};
    for (const field of ['text', 'reason'] as const) {
      if (field === 'reason' && r.reason === undefined) continue;
      if (typeof r[field] !== 'string' || !r[field].trim()) {
        return {error:`revise.${field} 必须是非空字符串（最多 2000 字符）；${field === 'text' ? '只改计划也须带上保留或修订后的目标 text。' : '请说明此次修订依据。'}本次未修订，原目标和版本保留。`};
      }
      if (r[field].length > 2000) {
        return {error:`revise.${field} 有 ${r[field].length} 字符，超过 2000；本次未修订，原目标和版本保留。`};
      }
    }
    if (r.restartAttempt !== undefined && typeof r.restartAttempt !== 'boolean')
      return {error:'revise.restartAttempt 必须是布尔值'};
    if (r.restartAttempt && (r.progress != null || typeof r.target !== 'string' || !r.target.trim() || r.blueprint != null))
      return {error:'重新挑战需要指定当前 target 和完整 plan，不能沿用进度或绑定蓝图'};
    let progress: GoalProgressRevision | null | undefined;
    if (r.progress === null) progress = null;
    else if (r.progress !== undefined) {
      if (typeof r.progress !== 'object' || Array.isArray(r.progress)) return {error:'revise.progress 要 {current,total?,unit?} 或 null'};
      const p = r.progress as Record<string, unknown>;
      if (Object.keys(p).some(k => !['current', 'total', 'unit'].includes(k))) return {error:'revise.progress 有未知字段'};
      const current = nonNegativeNumber(p.current);
      if (current === null) return {error:'revise.progress.current 要一个非负有限数'};
      progress = {current};
      if (p.total !== undefined) {
        const total = p.total === null ? null : nonNegativeNumber(p.total);
        if (total === null && p.total !== null) return {error:'revise.progress.total 要非负有限数或 null'};
        progress.total = total;
      }
      if (p.unit !== undefined) {
        const unit = optionalText(p.unit);
        if (unit !== null && typeof unit === 'object') return {error:'revise.progress.unit 要字符串或 null'};
        progress.unit = unit;
      }
    }
    const parsedBlueprint = r.blueprint === undefined ? undefined : optionalText(r.blueprint);
    const parsedTarget = r.target === undefined ? undefined : optionalText(r.target);
    const parsedProjectId = r.projectId === undefined ? undefined : optionalText(r.projectId);
    const parsedSiteId = r.siteId === undefined ? undefined : optionalText(r.siteId);
    const parsedStructureId = r.structureId === undefined ? undefined : optionalText(r.structureId);
    if (parsedBlueprint && typeof parsedBlueprint === 'object') return { error: 'revise.blueprint 要字符串或 null' };
    if (parsedTarget && typeof parsedTarget === 'object') return { error: 'revise.target 要字符串或 null' };
    if (parsedProjectId && typeof parsedProjectId === 'object') return { error: 'revise.projectId 要字符串或 null' };
    if (parsedSiteId && typeof parsedSiteId === 'object') return { error: 'revise.siteId 要字符串或 null' };
    if (parsedStructureId && typeof parsedStructureId === 'object') return { error: 'revise.structureId 要字符串或 null' };
    const plan=parseGoalPlan(r.plan,'revise.plan',world);if('error' in plan)return plan;
    return {kind:'revise',...(r.restartAttempt===true?{restartAttempt:true}:{}),slot:Number(r.slot),expectedRevision:Number(r.expectedRevision),text:normalizeLegacyMcZhText((r.text as string).trim()),plan,reason:r.reason === undefined ? '修订计划，未提供原因' : normalizeLegacyMcZhText((r.reason as string).trim()),
      ...(progress !== undefined ? {progress} : {}),
      ...(parsedBlueprint !== undefined ? { blueprint: parsedBlueprint } : {}),
      ...(parsedTarget !== undefined ? { target: parsedTarget ? normalizeLegacyMcZhText(parsedTarget) : null } : {}),
      ...(parsedProjectId !== undefined ? { projectId: parsedProjectId } : {}),
      ...(parsedSiteId !== undefined ? { siteId: parsedSiteId } : {}),
      ...(parsedStructureId !== undefined ? { structureId: parsedStructureId } : {})};
  }
  if (which === 'block') {
    const body = args.block;
    if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'block 要 {slot, reason, step?, kind?}' };
    const b = body as Record<string, unknown>;
    if (Object.keys(b).some(k => !['slot', 'reason', 'step', 'kind'].includes(k))) return { error: 'block 有未知字段' };
    if (typeof b.slot !== 'number' || !Number.isInteger(b.slot) || b.slot < 1 || b.slot > GOAL_SLOTS) return { error: `block.slot 要 1..${GOAL_SLOTS}` };
    const reason = optionalText(b.reason);
    if (!reason || typeof reason === 'object') return { error: 'block.reason 要非空说明' };
    if (b.kind !== undefined && (typeof b.kind !== 'string' || !['material_shortage', 'access', 'dependency', 'other'].includes(b.kind))) {
      return { error: 'block.kind 仅支持 material_shortage | access | dependency | other' };
    }
    let step: number | undefined;
    if (b.step !== undefined) {
      const resolved = resolveGoalStep(b.step, b.slot, table, 'block.step');
      if (typeof resolved !== 'number') return resolved;
      step = resolved;
    }
    return {
      kind: 'block', slot: b.slot, reason: normalizeLegacyMcZhText(reason),
      ...(step !== undefined ? { step } : {}),
      ...(typeof b.kind === 'string' ? { blockerKind: b.kind as GoalBlockerKind } : {}),
    };
  }
  if (which === 'pause') {
    const val = args.pause;
    if (typeof val === 'number') {
      if (!Number.isInteger(val) || val < 1 || val > GOAL_SLOTS) return { error: `pause 要 1..${GOAL_SLOTS} 的槽位号` };
      return { kind: 'pause', slot: val };
    }
    if (!val || typeof val !== 'object' || Array.isArray(val)) return { error: 'pause 要槽位号或 {slot, reason?}' };
    const p = val as Record<string, unknown>;
    if (Object.keys(p).some(k => !['slot', 'reason'].includes(k))) return { error: 'pause 有未知字段' };
    if (typeof p.slot !== 'number' || !Number.isInteger(p.slot) || p.slot < 1 || p.slot > GOAL_SLOTS) return { error: `pause.slot 要 1..${GOAL_SLOTS}` };
    const reason = p.reason === undefined ? undefined : optionalText(p.reason);
    if (reason && typeof reason === 'object') return { error: 'pause.reason 要字符串' };
    return { kind: 'pause', slot: p.slot, ...(typeof reason === 'string' ? { reason: normalizeLegacyMcZhText(reason) } : {}) };
  }
  if (which === 'anchorSign') {
    const val = args.anchorSign;
    if (!val || typeof val !== 'object' || Array.isArray(val)) return { error: 'anchorSign 要 {slot, pos:[x,y,z], dimension?, text?}' };
    const a = val as Record<string, unknown>;
    if (Object.keys(a).some(k => !['slot', 'pos', 'dimension', 'text'].includes(k))) return { error: 'anchorSign 有未知字段' };
    if (typeof a.slot !== 'number' || !Number.isInteger(a.slot) || a.slot < 1 || a.slot > GOAL_SLOTS) return { error: `anchorSign.slot 要 1..${GOAL_SLOTS}` };
    if (!Array.isArray(a.pos) || a.pos.length !== 3 || !a.pos.every(n => typeof n === 'number' && Number.isSafeInteger(n))) {
      return { error: 'anchorSign.pos 要三个整数 [x,y,z]' };
    }
    const dim = a.dimension === undefined ? undefined : optionalText(a.dimension);
    if (dim && typeof dim === 'object') return { error: 'anchorSign.dimension 要字符串' };
    const signText = a.text === undefined ? undefined : optionalText(a.text);
    if (signText && typeof signText === 'object') return { error: 'anchorSign.text 要字符串' };
    return { kind: 'anchorSign', slot: a.slot, pos: [a.pos[0] as number, a.pos[1] as number, a.pos[2] as number] as const,
      ...(typeof dim === 'string' ? { dimension: dim } : {}), ...(typeof signText === 'string' ? { text: normalizeLegacyMcZhText(signText) } : {}) };
  }
  if (which === 'milestone' || which === 'reopen') {
    const body = args[which];
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      return { error: `${which} 要一个 {slot,step,${which === 'milestone' ? 'judgment' : 'reason'}} 对象` };
    }
    const record = body as Record<string, unknown>;
    const allowed = which === 'milestone' ? ['slot', 'step', 'judgment', 'evidenceId'] : ['slot', 'step', 'reason'];
    const extras = Object.keys(record).filter((key) => !allowed.includes(key));
    if (extras.length > 0) return { error: `${which} 有未知字段: ${extras.join(', ')}` };
    const slot = record.slot;
    const step = record.step;
    if (typeof slot !== 'number' || !Number.isInteger(slot) || slot < 1 || slot > GOAL_SLOTS) {
      return { error: `${which}.slot 要一个 1..${GOAL_SLOTS} 的槽位号` };
    }
    const resolvedStep = resolveGoalStep(step, slot, table, `${which}.step`);
    if (typeof resolvedStep !== 'number') return resolvedStep;
    const note = optionalText(record[which === 'milestone' ? 'judgment' : 'reason']);
    if (note === null || typeof note === 'object') {
      return { error: `${which}.${which === 'milestone' ? 'judgment' : 'reason'} 要一句说明` };
    }
    const id = record.evidenceId;
    if (id !== undefined && (typeof id !== 'string' || !/^[a-f0-9]{16}$/.test(id))) return { error: 'evidenceId 仅用于本步地标观察或转存的 16 位编号。仅限小写十六进制。普通判断省略该字段，查询回执写入 judgment，仍须核验实际结果。' };
    const normalizedNote = normalizeLegacyMcZhText(note);
    return which === 'milestone'
      ? { kind: which, slot, step: resolvedStep, judgment: normalizedNote, ...(typeof id === 'string' ? { evidenceId: id } : {}) }
      : { kind: which, slot, step: resolvedStep, reason: normalizedNote };
  }
  if (which === 'drop' && typeof args.drop === 'object' && args.drop !== null && !Array.isArray(args.drop)) {
    const body = args.drop as Record<string, unknown>;
    const { slot, expectedRevision } = body;
    const reason = optionalText(body.reason);
    if (Object.keys(body).some(k => !['slot', 'expectedRevision', 'reason', 'cancelProject'].includes(k))
      || (body.cancelProject!==undefined && (typeof body.cancelProject!=='string' || !body.cancelProject.trim()))
      || typeof slot !== 'number' || !Number.isInteger(slot) || slot < 1 || slot > GOAL_SLOTS
      || typeof expectedRevision !== 'number' || !Number.isSafeInteger(expectedRevision) || expectedRevision < 1
      || typeof reason !== 'string' || reason.length > 2000) {
      return { error: '明确撤销用 drop:{slot,expectedRevision,reason}，说明撤销依据（1..2000 字）。临时受阻用 block。' };
    }
    const refused = dropRefusal(slot, reason, table?.list);
    if (refused) return refused;
    return { kind: 'drop', slot, confirmation: { expectedRevision, reason,
      ...(typeof body.cancelProject==='string' ? { cancelProject:body.cancelProject } : {}) } };
  }
  const n = args[which];
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > GOAL_SLOTS) {
    return { error: `${which} 要一个 1..${GOAL_SLOTS} 的槽位号,给的是 ${JSON.stringify(n)}` };
  }
  return { kind: which, slot: n };
}

/** Detail reads never refresh world facts, reconcile stock or advance a plan. */
export function goalSightings(table: GoalTable, slot: number, world?: string | null): string {
  const g = table.list.find(item => item.slot === slot);
  if (!g || !world || !currentExploration(g, world).length) return '#'+slot+' 本世界当前步骤暂无可引用的历史观察。';
  return '#'+slot+' v'+(g.revision ?? 1)+' '+explorationSummary(g, world, true);
}

/** 查询那一份:列全,每条带登记时长。不带过夜提醒 —— 看一眼不是写 */
function renderGoalQuery(
  list: readonly MinecraftGoal[],
  now: number,
  note?: BlueprintNote,
  world?: string | null,
  materialSummary?: (g: MinecraftGoal) => string | null,
  boundHint?: GoalProbeContext['boundTrailHint'],
  otherAssignment?: GoalProbeContext['otherAssignment'],
): string {
  if (list.length === 0) {
    return `暂态里一条目标都没有(${GOAL_SLOTS} 格全空)。`
      + '要接着上次干,从你的笔记里读回来重新挂(mc_goal 的 add)。';
  }
  return [
    `挂着 ${list.length} 条(共 ${GOAL_SLOTS} 格):`,
    ...list.flatMap((g) => {
      const region = goalRegionReview(g, world);
      const inactive=!region&&otherAssignment?.(g);
      if(inactive)return ['#'+g.slot+' v'+(g.revision??1)+' ['+(g.status??'active')+'·暂不推进] '+(g.target??g.text.slice(0,60))+' '+inactive];
      const head = region ? region + ' 原意：' + g.text : `${goalLine(g, note)} —— ${goalAge(g, now)}`;
      const refs = [
        g.projectId ? `project:${g.projectId}` : '',
        g.siteId ? `site:${g.siteId}` : '',
        g.structureId ? `structure:${g.structureId}` : '',
      ].filter(Boolean);
      const anchorLine = g.signAnchor
        ? `  告示牌锚点: (${g.signAnchor.x},${g.signAnchor.y},${g.signAnchor.z}) [${g.signAnchor.dimension}]${g.signAnchor.text ? ` "${g.signAnchor.text}"` : ''}`
        : null;
      const invalidProof = planEvidenceIssue(g.plan,g.text);
      const currentStep = !region && !invalidProof ? goalPlanSummary(g.plan).next : null;
      const matLine = materialSummary?.(g) ?? null;
      const walk=legacyWalkContract(g,list,world);
      return [
        head,
        ...(refs.length ? [`  归属标识: ${refs.join(', ')}`] : []),
        ...(anchorLine ? [anchorLine] : []),
        ...(walk ? ['  仅修订本项验走步骤 verify='+JSON.stringify(walk)+'，替换该步 judgment。未自动改计划或计进度。'] : []),
        ...(matLine ? [`  ${matLine}`] : []),
        ...[explorationSummary(g, world, 'board')].filter(Boolean),
        ...(g.recoveredAt === undefined ? [] : [`  意图恢复自 ${new Date(g.recoveredAt).toISOString()}；历史判断保留，机械条件重新现读，未重放动作。`]),
        ...g.plan.steps.map((step, index) => {
          const paths=step.verify?.filter(p=>p.source==='path') ?? [];
          const path=paths[0];
          const visit=path && arrivalPathStep(g.text,step);
          const guide=path && !visit && step.state==='pending' && !g.blueprint && path.dimension===world && g.status!=='paused';
          const blocked=g.status==='blocked' || !!step.blocker;
          const bound=guide ? boundHint?.(path,blocked) : undefined;
          const action=stepIntent(step)+(step===currentStep ? goalPositionHint(step,world) : '');
          const detail=paths.map(pathContract).join('；');
          const binding=path ? (action.includes(' · '+detail) ? '' : ' · '+detail) +
            (visit ? '；旧路面核验不证明到场，勿据此铺路' : '') +
            (guide ? (bound ? '；'+bound : blocked ? '' : separateWalkCheck(g.text,g.plan) ? '；'+walkCheckHint(path) : trailPlanHint(path)) : '') : '';
          const routeEvidence=path && step.evidence && 'results' in step.evidence
            ? step.evidence.results.find(r=>r.text.startsWith(path.is+' 路面 '))?.text : undefined;
          const state = step.state === 'verified' ? (invalidProof ? '条件待复核' : '机械旁证符合')
            : judgmentNeedsReview(step,index) ? '原判断待重开'
            : step.state === 'judged' ? '已判断'
              : step.blocker ? `阻塞:${step.blocker.reason}` : '待完成';
          const stepIdTag = step.id ? `#${step.id} ` : '';
          const depTag = step.dependsOn?.length ? ` [依赖:${step.dependsOn.join(',')}]` : '';
          const observed = step.evidence && 'note' in step.evidence && step.evidence.observation;
          return `  ${index + 1}. ${stepIdTag}[${state}] ${action}${depTag}` + binding + (routeEvidence && path ? ' · '+routeEvidence.replace(path.is+' 路面 '+path.at.join(',')+' → '+path.to.join(',')+'：','') : '') + (observed && observed.world === world ? ' · ' + sighting(observed) : '');
        }),
      ];
    }),
  ].join('\n');
}

/**
 * 结案时那句对账提示(不绑蓝图的条目)。**只跟 done**:add/drop 都不提 ——
 * 结论落笔的时刻只有一个,别处提就是噪音。
 */
const GOAL_DONE_CHECK_HINT = '结案前想对一眼世界的话,mc_check 能按断言对账。';

/**
 * 绑了蓝图的条目 done 时那份现场 diff。**不拦 done** —— 干没干完是她的裁决,
 * 系统只把账摊开:对上多少格、缺哪几格、冲突多少格。
 */
type GoalSurvey = (key: string) => string | null;

/** 「其余 N 条没动」:照 mc_policy 本周的 diff 口径,回执只说这一次发生了什么 */
function restText(list: readonly MinecraftGoal[]): string {
  return list.length === 0 ? '别的没有了' : `其余 ${list.length} 条没动`;
}

// After the first acceptance, currentExploration has already advanced. Use
// only the saved receipt for a read-only replay, never as fresh evidence.
export function recordedMilestone(goal: MinecraftGoal, op: Extract<GoalOp, {kind:'milestone'}>,
  world?: string | null): string | undefined {
  if (goal.slot !== op.slot || (goal.status && goal.status !== 'active') || roadPlanIssue(goal.text,goal.plan)) return;
  const step = goal.plan.steps[op.step - 1];
  if (step?.state !== 'judged' || !step.judgment || step.blocker || judgmentNeedsReview(step,op.step-1)) return;
  const evidence = step.evidence;
  if (!evidence || !('note' in evidence) || evidence.note !== op.judgment) return;
  if (evidence.physical && evidence.physical.dimension!==world) return;
  if (evidence.heightSample && evidence.heightSample.dimension!==world) return;
  if (evidence.passage && evidence.passage.dimension!==world) return;
  if (evidence.acquisition && evidence.acquisition.dimension!==world) return;
  if (evidence.observation) {
    if (!matchesExplorationReceipt(goal, evidence.observation, world, op.step, op.evidenceId)) return;
  } else if (op.evidenceId !== evidence.depositId) return;
  const next = goalPlanSummary(goal.plan).next;
  return '原步骤已登记，无新进展，保留原证据。' + (next ? '下一步 ' + next.do : '需另核验目标。');
}

/** Moving a route checkpoint must not silently turn a pending, measured
 * collection into a sighting. Reuse the actual probe, never a guessed ID or
 * quantity. New scope, explicit replacement checks and projects stay opt-in. */
function carriedRouteCheck(goal: MinecraftGoal, edit: Extract<GoalOp,{kind:'revise'}>, items?:Readonly<Record<string,unknown>>) {
  if (!items || edit.restartAttempt || edit.target===null || goal.evidenceScope || goal.delivery
    || (edit.target!==undefined && edit.target!==goal.target)
    || goal.blueprint || edit.blueprint || goal.siteId || edit.siteId || goal.projectId || edit.projectId
    || goal.structureId || edit.structureId || edit.plan.steps.some(step=>step.verify?.length || step.dependsOn?.length)) return;
  const label=namedCollection(goal.text,items);
  if (!label || !isDeepStrictEqual(namedCollection(edit.text,items),label)) return;
  if (goal.target && goal.target!==label.item && !isDeepStrictEqual(namedCollection(goal.target,items),label)) return;
  const measured=goal.plan.steps.filter(s=>s.verify?.length);
  if (measured.length!==1 || measured[0].state!=='pending' || measured[0].verify?.length!==1) return;
  const check=measured[0].verify[0];
  if (check.source!=='inventory' || check.item!==label.item || check.count.op!=='>=' || check.count.n!==label.required) return;
  return {item:check.item,required:check.count.n,check};
}

function sameSubject(goal: MinecraftGoal, edit: Extract<GoalOp, {kind:'revise'}>): boolean {
  if (edit.restartAttempt || goal.text !== edit.text) return false;
  for (const field of ['blueprint','target','projectId','siteId','structureId'] as const) {
    if (edit[field] !== undefined && edit[field] !== (goal[field] ?? null)) return false;
  }
  return true;
}

// A location check measures the character. It cannot replace a measured
// block in an otherwise identical step. Retargeting a block, splitting off
// a travel step, and explicitly changing the objective remain possible.
function lostBlockCheck(goal: MinecraftGoal, edit: Extract<GoalOp, {kind:'revise'}>) {
  if (!sameSubject(goal, edit)) return;
  for (const [index, step] of edit.plan.steps.entries()) {
    if (!step.verify?.length || !step.verify.every(p => p.source === 'position')) continue;
    const original = goal.plan.steps.filter(s => s.do === step.do);
    if (original.length !== 1) continue;
    const block = original[0].verify?.find(p => p.source === 'block');
    if (block?.source !== 'block') continue;
    const targetKept = edit.plan.steps.some(s => s.verify?.some(p =>
      p.source === 'block' && p.is === block.is && p.at.every((n,i)=>n===block.at[i])));
    if (!targetKept) return { step: index + 1, block };
  }
}

// Compare the requested plan, not runtime observations attached to it. A
// changed rationale or current revision is not a new step or a new attempt.
function sameGoalIntent(goal: MinecraftGoal, edit: Extract<GoalOp, {kind:'revise'}>): boolean {
  if (!sameSubject(goal, edit)) return false;
  if (edit.progress === null && goal.progress != null) return false;
  if (edit.progress && (edit.progress.current !== goal.progress?.current ||
      edit.progress.total !== undefined && edit.progress.total !== (goal.progress?.total ?? null) ||
      edit.progress.unit !== undefined && edit.progress.unit !== (goal.progress?.unit ?? null))) return false;
  const proposed = edit.plan.steps;
  return goal.plan.steps.length === proposed.length && goal.plan.steps.every((step, i) => {
    const next = proposed[i];
    return step.id === next.id && step.do === next.do && step.judgment === next.judgment &&
      isDeepStrictEqual(step.dependsOn ?? [], next.dependsOn ?? []) &&
      isDeepStrictEqual(step.verify, next.verify);
  });
}

/** A lower bound on aggregate stock applies to the total, never to one
 * inventory or one chest. Reject a contradictory claim only. No prose can
 * establish ownership, add to a stack or count as a transfer receipt. */
function combinedStockShortfall(goal:MinecraftGoal, index:number, evidence:string) {
  const action=goal.plan.steps[index]!.do.normalize('NFKC');
  if (!/(?:清点|核对|核实|确认|盘点)/u.test(action) || !/(?:仓库|箱内|箱子|库存)/u.test(action)) return;
  const combined=(s:string)=>/(?:随身|背包)/u.test(s) && /(?:仓库|箱内|箱子|库存)/u.test(s);
  const title=goal.text.normalize('NFKC');
  // A step with its own aggregate check takes precedence over a headline.
  // The headline can constrain a final stock review, never an early subtask.
  const source=combined(action) && /总数|合计/u.test(action) ? action
    : index===goal.plan.steps.length-1 && combined(title) && /目标(?:总数|合计)/u.test(title) ? title : '';
  if (!source || /(?:能否|是否|调查|历史|往期|原目标|上次|此前|预计|如果|假如|分别|各自|各需|[?])/u.test(source+' '+action)) return;
  const limits=[...source.matchAll(/(?:总数|合计)\s*(?:≥|>=|不少于|至少)\s*([1-9]\d{0,6})\s*(根|个|块|件|枚|份|张|颗|支|条|只|本|组)/gu)];
  if (limits.length!==1) return;
  const [,amount,unit]=limits[0]!;
  const totals=[...evidence.matchAll(/(?:^|[,。;!\n:])\s*(?:(?:本次|现|实测|实际|两处|二者|当前)\s*)?(?:合计|总计|总数(?:为|是)?)\s*[:=]?\s*(\d{1,7})\s*(根|个|块|件|枚|份|张|颗|支|条|只|本|组)(?=\s*(?:[,。;!≥><=]|$))/gu)];
  if (totals.length!==1 || totals[0]![2]!==unit) return;
  const actual=Number(totals[0]![1]);
  if (actual<Number(amount)) return '第 '+(index+1)+' 步报告合计 '+actual+'/'+amount+unit+'，还差 '+(Number(amount)-actual)+unit+'。按当前版本补齐并核对归属；约定确有变化先用 revise 说明依据';
}

// This is a contradiction check, never proof of completion. A saved current
// count is historical and cannot override a live verify or a later observation.
function judgmentDiscrepancy(goal: MinecraftGoal, index: number, note: string): string | null {
  const step = goal.plan.steps[index];
  if (!step?.judgment || step.verify) return null;
  // Read only an explicit closing clause. A "last batch" count, date,
  // coordinate, or earlier partial result is not the final total.
  const conclusion = note.normalize('NFKC').trim().replace(/[。，,;!\s]+$/u, '');
  const mismatch = harvestClaimIssue(harvestScope(goal.target,step),note)
    ?? combinedStockShortfall(goal,index,conclusion);
  if (mismatch) return mismatch;
  const claim = /(?:^|[，,。;!\n])\s*(?:本步|本目标|合计|总计)?(?:改按(?:实际|实做|实测)?|仅完成了?|只完成了?|实做|最终完成|实际完成|(?:完成)?进度:?)\s*(\d{1,7}|[零一二三四五六七八九十两])(?:\s*\/\s*(\d{1,7}))?\s*([\p{L}]{0,16}?)(?:收口|结案|算完成|完成)?$/u.exec(conclusion);
  if (!claim) return null;
  const integer = (s: string) => /^\d+$/u.test(s) ? Number(s) : '零一二三四五六七八九十'.indexOf(s.replace('两', '二'));
  const quantities = (s: string) => [...s.normalize('NFKC').matchAll(
    /(?<![\d.第十百千万一二三四五六七八九两×xX/~-])(\d{1,7}|[一二三四五六七八九十两])\s*(格|块|株|棵|个|件|只|座|组|张|趟)/gu,
  )].map(m => ({ total: integer(m[1]), unit: m[2] }));
  // Prefer the declared total on a single-step goal. For legacy free-form
  // goals require the same unique amount in both the title and step.
  const declared = goal.progress;
  let quota: { total: number; unit: string } | undefined;
  if (goal.plan.steps.length === 1 && declared?.total && (declared.unit || claim[2])) {
    quota = { total: declared.total, unit: declared.unit ?? '' };
  } else {
    if (/(?:至多|最多|上限|范围|以内|是否|能否|检查|调查|[~～至到-]\s*\d)/u.test(step.do)) return null;
    const title = quantities(goal.text), action = quantities(step.do);
    if (title.length !== 1 || action.length !== 1 || title[0].total !== action[0].total || title[0].unit !== action[0].unit) return null;
    quota = action[0];
  }
  if (claim[2] && Number(claim[2]) !== quota.total) return null;
  if (claim[3] ? claim[3] !== quota.unit : !claim[2]) return null;
  const actual = integer(claim[1]);
  if (actual >= quota.total) return null;
  return `第 ${index + 1} 步只报告 ${actual}/${quota.total} ${quota.unit}。保留原定额，补齐并核实；确需调整范围请用 revise 写明依据`;
}

/** Give the model one concrete, current difference even when an earlier
 * structural check rejected closure before the plan could advance. Never
 * infer placement from the carried item or an older observation. */
export function pendingBlockHint(goal: MinecraftGoal, dimension?: string | null, ctx?: GoalProbeContext): string {
  if (!dimension || !ctx?.visibleCell || dimension !== ctx.dimension || (goal.status && goal.status !== 'active')) return '';
  const {next} = goalPlanSummary(goal.plan);
  if (!next?.verify || !isStepReady(goal.plan, goal.plan.steps.indexOf(next))) return '';
  let unseen = '';
  for (const probe of next.verify) {
    if (probe.source !== 'block' || !/^[a-z0-9_:./-]{1,96}$/u.test(probe.is)) continue;
    const label = '[' + probe.at.join(',') + '] 要 ' + probe.is;
    try {
      const cell = ctx.visibleCell(...probe.at) ? ctx.world.cell(...probe.at) : null;
      const actual = cell?.state.split('[')[0];
      if (!actual) {
        unseen ||= label + '，尚未看清，不判缺失。换到能看见该格的位置再核对。';
      } else if (!matchesObservedBlock(probe.is, actual) && /^[a-z0-9_:./-]{1,96}$/u.test(actual)) {
        return label + '，实见 ' + actual + '。按原要求补正，若核验条件确实写错再 revise。';
      }
    } catch { /* A failed read cannot change the verdict or invent a fresh fact. */ }
  }
  return unseen;
}

/** Diagnose a standing cell used as a block coordinate. Never substitute
 * the support for the specified material check, or award credit for it. */
function footingCorrection(goal: MinecraftGoal, dimension?: string | null, ctx?: GoalProbeContext): string {
  if (!ctx || !dimension || dimension !== ctx.dimension) return '';
  const step = goalPlanSummary(goal.plan).next;
  if (step?.verify?.length !== 1 || step.verify[0].source !== 'block') return '';
  const probe = step.verify[0];
  if (isObservedAir(probe.is)) return '';
  const [x,y,z] = probe.at;
  try {
    const pos = ctx.position();
    const atFeet = Math.floor(pos[0]) === x && Math.floor(pos[2]) === z && Math.abs(pos[1]-y) < 0.04;
    if (!atFeet && (!/(?:脚下|支撑|落脚|站位|站立|footing|underfoot|beneath)/iu.test(step.do) ||
        Math.hypot(x+.5-pos[0],y-pos[1],z+.5-pos[2]) > 4.5 || !ctx.visibleCell?.(x,y-1,z))) return '';
    const here = ctx.world.cell(x,y,z);
    if (!here || !isObservedAir(here.state.split('[')[0])) return '';
    const below = ctx.world.cell(x,y-1,z);
    if (!below?.solid || !matchesObservedBlock(probe.is,below.state.split('[')[0])) return '';
    return '现场 ['+probe.at+'] 是空气，正下方 ['+[x,y-1,z]+'] 才是 '+probe.is+
      '。若核对脚下支撑，用 revise 修订 #'+goal.slot+' 的 block.at；站位保留原高度。未代改或计完成。';
  } catch {
    // The site may have left the loaded area. The original condition remains binding.
    return '';
  }
}

/**
 * 就地更新目标表并以 diff 回执；done 与 drop 分别表示完成和放弃。
 * 仅成功写入时附过夜提醒。
 */
export function applyGoal(
  table: GoalTable,
  op: GoalOp,
  stamp: GoalStamp,
  note?: BlueprintNote,
  survey?: GoalSurvey,
  world?: string | null,
  materialSummary?: (g: MinecraftGoal) => string | null,
  confirmedNewAttempt?: string,
  ctx?: GoalProbeContext,
  onAccepted?: () => void,
  items?: Readonly<Record<string,unknown>>,
  verifiedAttempt?: string,
): string {
  // A successful read or idempotent request is accepted. Any refusal, including
  // a preflight exit in the world, leaves this signal unset.
  if (op.kind === 'aside') return editAside(table, op, stamp.at, onAccepted);
  if (op.kind === 'query') {
    onAccepted?.();
    if (op.sightings!=null) return goalSightings(table,op.sightings,world);
    const board = renderGoalQuery(goalInventoryView(table.list, ctx), stamp.at, note, world, materialSummary, ctx?.boundTrailHint,ctx?.otherAssignment);
    return [asideLine(table.aside, stamp.at, true), board].filter(Boolean).join('\n');
  }
  if (op.kind === 'add' || op.kind === 'revise') {
    // Standalone consumers can parse a request before a respawn.
    const issue = goalRegionIssue(op.plan, world) ?? goalVariantIssue(op.plan,items??ctx?.inventoryRegistry) ?? (op.kind==='add' ? addedArrivalPathIssue(op.text,op.plan) : undefined) ?? roadPlanIssue(op.text,op.plan) ?? planEvidenceIssue(op.plan,op.text);
    if (issue) return '[mc_goal 失败] ' + issue;
  }
  if (op.kind === 'add') {
    const inspection=!op.blueprint && !op.progress && !op.projectId && !op.siteId && !op.structureId && op.trackingKind!=='build' && op.trackingKind!=='建造'
      ? separateWalkCheck(op.text,op.plan) ?? (!op.target && world && ctx?.dimension===world && ctx.boundPavingLength
        ? maintenanceWalk(table.list,op.plan,world,ctx.boundPavingLength) : undefined) : undefined;
    const road=table.list.find(g=>pathConflict(g.plan,op.plan,inspection));
    if (road) return '[mc_goal 失败] 两端已在 #'+road.slot+' 登记，沿原目标继续，勿重复建项。';
    const repeated = repeatedSupplyGoal(table.list, op);
    if (repeated) return '[mc_goal 失败] ' + repeated;
    const slot = nextGoalSlot(table);
    if (slot === undefined) return GOAL_BOARD_FULL;
    const dupSlots = op.trackingKind && op.target
      ? table.list
          .filter((g) => g.kind === op.trackingKind && g.target === op.target)
          .map((g) => `#${g.slot}(v${g.revision ?? 1})`)
      : [];
    const goal: MinecraftGoal = {
      slot, revision:1,
      text: op.text,
      blueprint: op.blueprint,
      kind: op.trackingKind,
      target: op.target,
      ...(op.projectId ? { projectId: op.projectId } : {}),
      ...(op.siteId ? { siteId: op.siteId } : {}),
      ...(op.structureId ? { structureId: op.structureId } : {}),
      lastProgressAt: stamp.at,
      // 绑了蓝图就只有一套账:计数器那一套当场丢掉,不进表
      progress: op.blueprint ? null : op.progress,
      plan: op.plan,
      ...stamp,
    };
    const delivery=!goal.blueprint && deliveryTarget(goal.target,items);
    if(delivery)goal.delivery=delivery;
    table.list.push(goal);
    onAccepted?.();
    table.list.sort((a, b) => a.slot - b.slot);
    const rest = table.list.filter((g) => g.slot !== slot);
    const dropped = op.blueprint && op.progress
      ? `(计数没收:这条的进度以蓝图游标为准)` : '';
    const dupNote = dupSlots.length > 0
      ? ` ⚠ 槽位 ${dupSlots.join('、')} 已挂同类目标，建议用 revise 合并或 drop 清理重复旧项，避免占满 ${GOAL_SLOTS} 格。`
      : '';
    const bpHint = (op.trackingKind === 'build' || op.trackingKind === '建造') && !op.blueprint
      ? ' 建造目标建议先用 mc_blueprint 查看/设计蓝图并绑定 blueprint，再用 mc_do build {blueprint, at} 施工。'
      : '';
    return `这次挂上 ${goalLine(goal, note)}${dropped};${restText(rest)}。${PWSR_OVERNIGHT_NOTE}${dupNote}${bpHint}${footingCorrection(goal,world,ctx)}`;
  }
  const hit = table.list.find((g) => g.slot === op.slot);
  if (!hit) {
    return `#${op.slot} 那一格本来就空着,什么都没动。\n${renderGoalQuery(table.list, stamp.at, note, world, materialSummary)}`;
  }
  if(op.kind==='revise') {
    const revision=hit.revision??1;
    if(revision!==op.expectedRevision)return `#${op.slot} 未修订：expectedRevision ${op.expectedRevision} 与当前 ${revision} 不符。`;
    if (hit.blueprint && op.progress !== undefined) return `#${op.slot} 未修订：蓝图目标的进度以蓝图游标为准，不另设登记计数。`;
    if(op.restartAttempt && (hit.blueprint || !confirmedNewAttempt?.trim() || confirmedNewAttempt.length>160
      || hit.evidenceScope===confirmedNewAttempt || op.progress!=null || !op.target || op.blueprint))
      return `#${op.slot} 未修订：须确认本人新的有效场次，旧计划与凭证保留。`;
    const arrivalIssue=addedArrivalPathIssue(op.text,op.plan,hit.plan);
    if (arrivalIssue) return '#'+op.slot+' 未修订：'+arrivalIssue;
    const lostPath=lostPathProbe(hit.plan,op.plan);
    const audit = lostPath && world && op.plan.steps.length < GOAL_PLAN_SCHEMA.maxItems
      && !op.restartAttempt && !hit.evidenceScope && !hit.delivery && !hit.progress && !op.progress
      && !hit.kind && (!hit.target || hit.target === world) && (op.target === undefined || op.target === hit.target)
      && !hit.blueprint && !op.blueprint && !hit.projectId && !op.projectId && !hit.siteId && !op.siteId
      && !hit.structureId && !op.structureId ? deferredSurvey(hit, op.text, op.plan, world) : undefined;
    if (lostPath && !audit) return '#'+op.slot+' 未修订：须保留原世界、两端、铺材和最低格数的连通核验，约定验走时保留方向和 walk。原步骤 verify='
      +JSON.stringify(lostPath)+(hit.plan.steps.some(s=>arrivalPathStep(hit.text,s)===lostPath)
        ? '。旧步骤把到场写成了路面核验。保留原记录，勿据此铺路。可暂停该项，'+ASIDE_GUIDE
        : '。可直接按原计划施工；延长路段另加一步，勿替换原段。');
    const paths=pathProbes(op.plan);
    const upgrade=legacyWalkContract(hit,table.list,world);
    const walk=paths[0];
    const strengthens=upgrade && paths.length===1 && walk?.walk && !op.blueprint && !op.projectId && !op.siteId &&
      !op.structureId && !op.progress && !op.restartAttempt && !op.target &&
      walk.dimension===upgrade.dimension && walk.is===upgrade.is && walk.minCells>=upgrade.minCells &&
      walk.at.join()===upgrade.at.join() && walk.to.join()===upgrade.to.join();
    if (upgrade && !strengthens) return '#'+op.slot+' 未修订：旧项仍承诺逐格验走，需保留原段并补 verify='+
      JSON.stringify(upgrade)+'。其他地点的工作另立目标，不覆盖原项。';
    // A previously static survey cannot turn into a second owner of a
    // walk that was admitted independently after the survey was created.
    const previousPaths=pathProbes(hit.plan);
    const newWalks=paths.filter(p=>p.walk && !previousPaths.some(old=>old.walk && sameEndpoints(old,p)));
    const otherOwner=newWalks.length && table.list.find(g=>g!==hit && pathProbes(g.plan).some(other=>other.walk &&
      newWalks.some(p=>sameEndpoints(other,p))));
    if (otherOwner) return '#'+op.slot+' 未修订：两端已在 #'+otherOwner.slot+' 登记验走，保留原检查，勿重复建项。';
    const conflict=table.list.find(g=>g!==hit && overlapsPath(g.plan,op.plan,hit.plan) &&
      !(strengthens && !pathConflict(g.plan,op.plan,walk)));
    if (conflict) return '#'+op.slot+' 未修订：两端已在 #'+conflict.slot+' 登记，别把另一项目的路段加进来。';
    const lost=lostBlockCheck(hit,op);
    if (lost) return `#${op.slot} 未修订：第${lost.step}步仍需核对 ${lost.block.is}。position 只核对本人到达，不能证明方块。换位置请保留 source:"block" 和 is，用实测格更新 at。若只改为赶路，请同步改写步骤。`;
    const retained=carriedRouteCheck(hit,op,items);
    let plan = audit ? {...op.plan, steps:[...op.plan.steps, audit]} : op.plan;
    if (retained) {
      const action='确认随身 '+retained.item+' 至少 '+retained.required+' 个';
      if (plan.steps.length>=GOAL_PLAN_SCHEMA.maxItems)
        return '#'+op.slot+' 未修订：请为原核验保留一步「'+action+'」，或明确更改目标。';
      plan={...plan,steps:[...plan.steps,{do:action,verify:[structuredClone(retained.check)],
        judgment:null,state:'pending',evidence:null,completedAt:null}]};
    }
    const walkReceipt=paths.length===1 && walk?.walk && world && ctx?.dimension===world && walk.dimension===world &&
        (!hit.status || hit.status==='active') ? ctx.recentWalk?.(walk) : undefined;
    if (sameGoalIntent(hit, {...op,plan})) {
      onAccepted?.();
      return JSON.stringify({protocol:'agent-mc/v1', kind:'goal-unchanged', slot:hit.slot,
        goalId:`${hit.slot}:${hit.at}:${hit.realTime}`, revision, changed:false, goalCompleted:false,
        status:hit.status ?? 'active', reason:'same-plan',walkReceipt,
        next:'当前计划已登记，原进度、验收与阻塞记录保留。不要重复修订。按现有步骤行动或核实阻碍，有新依据再调整。'});
    }
    if (!op.restartAttempt && table.list.length >= GOAL_SLOTS && repurposesSlot(op.reason, !!hit.evidenceScope, op.text, hit.text)) {
      return '#'+op.slot+' 未修订：不能因满板把独立事项写进原验收。'+ASIDE_GUIDE;
    }
    // An active measured handoff can lack a formal delivery target. Editing
    // the route must not silently discard its inventory floor. Pausing still
    // suspends reservation; an edit while paused must be safe on resume.
    if (items && !op.restartAttempt && op.target !== null && !deliveryTarget(op.target,items)) {
      const prior = pendingHandoffStock({...hit,status:'active'},items);
      if (prior.length) {
        const proposed = pendingHandoffStock({...hit,status:'active',plan,blueprint:op.blueprint ?? hit.blueprint},items);
        const lost = prior.find(old => !proposed.some(next => next.item===old.item && next.required>=old.required));
        if (lost) return `#${op.slot} 未修订：原计划为交付预留 ${lost.item}×${lost.required}。保留 inventory 核验和对应的交接步骤；等人可先暂停。确已另约才明确改交付目标，解除约定用 revise.target:null 说明原因。`;
      }
    }
    const before=structuredClone({text:hit.text,plan:hit.plan,progress:hit.progress??null,revision});
    const carried=outstandingDelivery(hit,items);
    if(op.restartAttempt){
      hit.evidenceScope=confirmedNewAttempt;
      hit.progress=null;
    }
    if (op.progress === null) hit.progress = null;
    else if (op.progress !== undefined) hit.progress = {
      current: op.progress.current,
      total: op.progress.total === undefined ? hit.progress?.total ?? null : op.progress.total,
      unit: op.progress.unit === undefined ? hit.progress?.unit ?? null : op.progress.unit,
    };
    if (op.blueprint !== undefined) {
      hit.blueprint = op.blueprint;
      if (op.blueprint) hit.progress = null;
    }
    if (op.target !== undefined) hit.target = op.target;
    // Revising a route is not consent to discard a quantified promise. An
    // explicit null, another contract/run or a new quantified target is.
    const delivery=hit.blueprint||op.target===null ? undefined :
      deliveryTarget(op.target,items) ?? (op.restartAttempt ? undefined : carried);
    if(delivery)hit.delivery=delivery;
    else delete hit.delivery;
    if (op.projectId !== undefined) hit.projectId = op.projectId;
    if (op.siteId !== undefined) hit.siteId = op.siteId;
    if (op.structureId !== undefined) hit.structureId = op.structureId;
    const criteriaWeakened = (!retained && didWeakenCriteria(before.plan.steps, plan.steps))
      || !!carried && !op.restartAttempt && (!delivery || delivery.item!==carried.item || delivery.required<carried.required);
    if (criteriaWeakened) hit.criteriaWeakened = true;
    hit.text=op.text;hit.plan=plan;hit.revision=revision+1;
    hit.revisionStartedAt=stamp.at;
    if (hit.status === 'blocked') hit.recheckHold = true;
    delete hit.exploration;
    onAccepted?.();
    return JSON.stringify({protocol:'agent-mc/v1',kind:'goal-revision',goalId:`${hit.slot}:${hit.at}:${hit.realTime}`,
      slot:hit.slot,revision:hit.revision,status:hit.status??'active',
      walkReceipt,
      footingHint:footingCorrection(hit,world,ctx) || undefined,
      ...(hit.status==='paused' ? {
        next:'只更新了计划，#'+hit.slot+' 仍暂停，未投入执行。要继续原目标请用 mc_goal {"resume":'+hit.slot+'}，不必再修订。'
      } : hit.recheckHold ? { previousBlocker: hit.blockerReason ?? null,
        next: '仅修订计划，未解除旧阻塞。核实当前条件已恢复后用 mc_goal {"resume":' + hit.slot + '}，不用重建目标。' } : {}),
      ...(audit ? {retainedSurveyStep:plan.steps.length,
        surveyNote:'独立连通核验保留在末步，先做前面的工作。未验证路面前不能登记完成。'} : {}),
      ...(retained ? {retainedInventory:{item:retained.item,required:retained.required},
        inventoryNote:'路线已更新，原随身数量核验保留在最后一步。发现位置还需采集入包。若改为仅探路，请明确更改目标。'} : {}),
      ...(criteriaWeakened ? { criteriaWeakened: true,
        verificationNote: '原机械核验条件已移除或放宽；后续完成仅代表修订后范围，不代表原计划已全部达成。' } : {}),
      ...(delivery?{delivery}:{}),
      ...(op.restartAttempt?{attemptRestarted:true}:{}),hostAuthored:true,reason:op.reason,before,after:{text:hit.text,plan:hit.plan,progress:hit.progress??null,revision:hit.revision},goalCompleted:false});
  }
  if (op.kind === 'block') {
    const blockerKind = op.blockerKind ?? (isMaterialShortageReason(op.reason) ? 'material_shortage' : 'other');
    const step = op.step === undefined ? undefined : hit.plan.steps[op.step - 1];
    // Re-reporting a hold must not restart its clock, erase a measured stock
    // prerequisite or invalidate a pending review. A new step is a new fact.
    if ((op.step === undefined || (step?.state === 'pending' && step.blocker?.reason === op.reason))
        && hit.status === 'blocked' && hit.blockerReason === op.reason && hit.blockerKind === blockerKind
        && !hit.recheckHold) {
      onAccepted?.();
      return `#${op.slot} 已因同一原因阻塞，未更改。核实条件恢复后用 {"resume":${op.slot}}。`;
    }
    if (op.step !== undefined) {
      const targetStep = hit.plan.steps[op.step - 1];
      if (!targetStep) return `#${op.slot} 未标记阻塞：没有第 ${op.step} 步。`;
      if (targetStep.state !== 'pending') {
        const correction = targetStep.state === 'judged' ? '若原判断错误，先用 reopen 重开该步。' : '若现场已变，请重新核验。';
        return `#${op.slot} 未标记阻塞：第 ${op.step} 步已有完成记录。请核对目标与当前待办步骤。${correction}`;
      }
      targetStep.blocker = { reason: op.reason, blockedAt: stamp.at };
    }
    if (hit.status !== 'blocked' || hit.blockerReason !== op.reason) hit.blockedSince = stamp.at;
    hit.status = 'blocked';
    delete hit.recheckHold;
    hit.blockerReason = op.reason;
    delete hit.materialHold;
    hit.blockerKind = blockerKind;
    onAccepted?.();
    return `已将 #${op.slot}${op.step ? ' 第' + op.step + '步' : ''} 标记为阻塞（${op.reason}）。先排障或换方法，暂时无解可做别的；条件变化后核实再用 {"resume":${op.slot}}。${PWSR_OVERNIGHT_NOTE}`;
  }
  if (op.kind === 'pause') {
    if (hit.status === 'paused' && !hit.recheckHold && !hit.materialHold && (op.reason === undefined || hit.blockerReason)) {
      onAccepted?.();
      return `#${op.slot} 已暂停，未更改。`;
    }
    delete hit.materialHold;
    hit.status = 'paused';
    onAccepted?.();
    delete hit.recheckHold;
    if (op.reason !== undefined && !hit.blockerReason) hit.blockerReason = op.reason;
    return `已暂停 #${op.slot}${hit.blockerReason ? `（${hit.blockerReason}）` : ''}，条件变化后核实再用 {"resume":${op.slot}}。${PWSR_OVERNIGHT_NOTE}`;
  }
  if (op.kind === 'resume') {
    onAccepted?.();
    if ((hit.status ?? 'active') === 'active' && !hit.blockerReason && !hit.plan.steps.some(step => step.blocker)) {
      return `#${op.slot} 当前已活跃，未更改进度。`;
    }
    hit.status = 'active';
    hit.blockerReason = null;
    delete hit.materialHold;
    hit.blockerKind = null;
    delete hit.recheckHold;
    hit.resumedAt = stamp.at;
    hit.lastProgressAt = stamp.at;
    for (const step of hit.plan.steps) {
      if (step.blocker) delete step.blocker;
    }
    return `已恢复 #${op.slot} 为活动状态。${PWSR_OVERNIGHT_NOTE}`;
  }
  if (op.kind === 'anchorSign') {
    const dim = op.dimension ?? world ?? 'overworld';
    onAccepted?.();
    hit.signAnchor = { x: op.pos[0], y: op.pos[1], z: op.pos[2], dimension: dim, ...(op.text ? { text: op.text } : {}) };
    return `已登记 #${op.slot} 的告示牌锚点 (${op.pos.join(',')}) [${dim}]。${PWSR_OVERNIGHT_NOTE}`;
  }
  if (op.kind === 'drop') {
    const revision = hit.revision ?? 1;
    if (op.confirmation && op.confirmation.expectedRevision !== revision) {
      return `[mc_goal 失败] #${hit.slot} 未撤销，expectedRevision 与当前 v${revision} 不符。用 {} 核对。`;
    }
    if (op.confirmation) {
      const refused = dropRefusal(hit.slot, op.confirmation.reason, table.list);
      if (refused) return '[mc_goal 失败] ' + refused.error;
    }
    if (!op.confirmation && (hit.status === 'blocked' || hit.status === 'paused' || hit.plan.steps.some(s => s.blocker))) {
      return `[mc_goal 失败] #${hit.slot} v${revision} 未撤销。先排障，暂时无解可做别的；条件变化后核实再用 {"resume":${hit.slot}}。仅确已取消才用 drop:{slot,expectedRevision,reason}。`;
    }
  }
  if (hit.status === 'paused' && (op.kind === 'milestone' || op.kind === 'done')) {
    return `[mc_goal 失败] #${hit.slot} 已暂停，先确认可继续再用 {"resume":${hit.slot}} 恢复核验。`;
  }
  // A goal-wide hold must be cleared explicitly. Step-scoped blockers are
  // handled by the plan, so unrelated branches can still make progress.
  if ((op.kind === 'milestone' || op.kind === 'done') && hit.status === 'blocked'
    && !hit.plan.steps.some(step => step.blocker)) {
    return `#${op.slot} ${op.kind === 'done' ? '还不能结案' : '判断没登记'}：仍有阻塞记录，解除后用 resume 恢复再核验。`;
  }
  if (op.kind === 'milestone') {
    // Restored plans may predate physical checks. Do not award subjective
    // credit and only discover the missing verification on the final close.
    const missingProof = roadPlanIssue(hit.text,hit.plan) ?? planEvidenceIssue(hit.plan,hit.text);
    if (missingProof) return '判断未登记：先用 revise 修订原槽。'+missingProof;
    const prior = recordedMilestone(hit, op, world);
    if (prior) return prior;
    const sightings = op.evidenceId ? currentExploration(hit, world).filter(e => e.step === op.step) : [];
    const evidence = op.evidenceId && sightings.find(e => e.id === op.evidenceId);
    const deposit=op.step===2 && op.evidenceId && ctx && ctx.dimension===world && !evidence
      ? prepareDepositJudgment(hit,op.evidenceId,ctx,op.judgment):undefined;
    if (op.evidenceId && !evidence && !deposit) {
      const last = sightings.at(-1);
      const correction = last
        ? '用 mc_goal {} 对照观察记录，仅在确实相符时引用。最近一条 ' + sighting(last)
        : '先核对本步地标或入箱回执、目标和数量。不要猜 evidenceId。普通判断有实据时省略此字段，写入 judgment；未核实则继续。';
      return '判断未登记：观察编号不属于当前世界、目标版本或步骤。#' + op.slot + ' v' +
        (hit.revision ?? 1) + ' 第' + op.step + '步。' + correction;
    }
    // Check the original claim before replacing any quantities with the
    // measured receipt. A pickup alone cannot close a still-open step.
    if (hit.plan.steps[op.step-1]?.judgment && reportsPendingStep(op.judgment,op.step)) {
      return '#'+op.slot+' 第'+op.step+'步仍为待办，未登记完成。阶段发现可以记下，达标后再登记；有阻碍用 block。';
    }
    const conflict = judgmentDiscrepancy(hit, op.step - 1, op.judgment)
      ?? (ctx && ctx.dimension===world ? depositDiscrepancy(hit,ctx,op.judgment) : undefined);
    if (conflict) return `#${op.slot} 判断没登记：${conflict}。`;
    const link = evidence ? { observation: structuredClone(evidence) }
      : deposit ? { depositId: op.evidenceId }
      : verifiedAttempt && verifiedAttempt === hit.evidenceScope ? { verifiedAttempt } : undefined;
    const step = hit.plan.steps[op.step - 1];
    let production;
    if (step?.state==='pending' && !link && world && ctx?.dimension===world && ctx.productionReports
        && productionRequest(step)) {
      let since=Math.max(hit.at, hit.revisionStartedAt ?? 0);
      for(const previous of hit.plan.steps) {
        if (previous.evidence && 'production' in previous.evidence && previous.evidence.production && productionRequest(previous)===productionRequest(step))
          since=Math.max(since,previous.evidence.production.observedAt+1);
      }
      production=observedProduction(step,ctx.productionReports(),world,since,stamp.at,op.judgment);
      if (production && !attestedChange(step,op.judgment,production)) {
        return '#'+op.slot+' 判断没登记。本次实测成品入包 '+production.item+' '+production.before+'→'+production.after+
          '，请核对是否符合本步，不要重复制作。';
      }
    }
    // For concrete inventory comparisons record the measured result, not
    // inferred quantities from narration. Never use a bare kill as a pickup.
    const request=step?.state==='pending' && acquisitionRequest(step);
    let acquisition;
    // A verified server attempt or a reward does not identify the source
    // of a crop. Only local action readbacks can satisfy that requirement.
    if (request && (!link || request.via==='harvest' && !op.evidenceId) && ctx && world && ctx.dimension===world) {
      let since=Math.max(hit.at, hit.revisionStartedAt??0, hit.recoveredAt??0, hit.resumedAt??0);
      if (request.via==='minimum' && ctx.inventoryRegistry &&
          !resolveInventoryLabel(ctx.inventoryRegistry,stockLabels(ctx.inventoryRegistry),request.item)) {
        return '#'+op.slot+' 判断没登记。当前物品表无法唯一识别「'+request.item+
          '」。先核对准确 ID，再用 revise 修订本步的 inventory 验收条件，不要重采或重交原说明。';
      }
      if (request.via==='drop' || request.via==='harvest') for (const prior of hit.plan.steps) {
        const proof=prior.evidence && 'acquisition' in prior.evidence && prior.evidence.acquisition;
        if (proof && proof.via===request.via && (proof.via==='drop' || request.via==='harvest' && request.item===proof.item))
          since=Math.max(since,proof.observedAt+1);
      }
      acquisition=readAcquisition(step,request,op.judgment,ctx,since,stamp.at,stockLabels,hit.target);
      if (acquisition && acquisitionPending(step,op.judgment)) {
        return '#'+op.slot+' 判断没登记，原文仍待核对。'+acquisitionSummary(acquisition)+'，请按读数核对，不要重复行动。';
      }
    }
    const judgment=acquisition ? acquisitionSummary(acquisition) : op.judgment;
    const target=step?.state==='pending' && passageContract(step);
    const trip=target && target.to && world && ctx?.dimension===world ? ctx.passage?.(step!) : undefined;
    const proof=acquisition ? {acquisition} : production ? {production} : link;
    const passage=trip && target && trip.dimension===world && validPassage(target,trip)
      && trip.startedAt>=Math.max(hit.at,hit.revisionStartedAt??0,hit.recoveredAt??0,hit.resumedAt??0)
      && trip.arrivedAt<=stamp.at ? trip : undefined;
    const linkProof = passage ? {...proof,passage} : proof;
    let boatReturn;
    if (step?.state === 'pending' && boatRequirement(step) && world && ctx?.dimension === world) {
      const sample = ctx.boatReturn?.();
      let since = Math.max(hit.at, hit.revisionStartedAt??0, hit.recoveredAt??0, hit.resumedAt??0);
      for (const prior of hit.plan.steps) {
        const r = prior.evidence && 'boatReturn' in prior.evidence && prior.evidence.boatReturn;
        if (r) since = Math.max(since, r.pickedAt+1);
      }
      if (sample?.dimension === world && validBoatReturn(step,sample,since,stamp.at)) boatReturn = sample;
    }
    // Only the live body supplies the Y reading. Do not accept it as a tool argument.
    const heightSample = step?.state === 'pending' && arrivalHeight(step) && world && ctx?.dimension === world
      ? {dimension: world, y: Math.floor(ctx.position()[1]), observedAt: stamp.at} : undefined;
    let physical;
    if (step?.state==='pending' && step.judgment && world && ctx?.dimension===world) {
      let since=Math.max(hit.at,hit.revisionStartedAt??0,hit.recoveredAt??0,hit.resumedAt??0,step.physicalSince??0);
      for (const prior of hit.plan.steps) {
        const witnessed=prior.evidence && 'physical' in prior.evidence && prior.evidence.physical;
        if (witnessed && (witnessed.kind==='meal' || witnessed.kind==='withdrawal')) since=Math.max(since,witnessed.observedAt+1);
      }
      physical=observePhysicalAction(step,ctx,since,stamp.at);
    }
    const links = {...linkProof,...(boatReturn?{boatReturn}:{}),...(physical?{physical}:{})};
    const result = recordGoalJudgment(deposit?.plan ?? hit.plan, op.step, judgment, stamp.at,
      heightSample ? {...links,heightSample} : links);
    if (!result.ok) {
      if (result.incomplete) return `#${op.slot} 判断没登记：${result.error}。`;
      const support = footingCorrection(hit,world,ctx);
      if (support) return '#'+op.slot+' 判断没登记。'+support;
      const probe=hit.plan.steps[op.step-1]?.verify;
      const walk = probe?.find(p=>p.source==='path' && p.walk);
      if (walk?.source==='path') {
        const recent=ctx && ctx.dimension===world && world===walk.dimension && ctx.recentWalk?.(walk);
        return '#'+op.slot+' 判断没登记：'+result.error+'。'+(recent || walkCheckHint(walk));
      }
      if (probe?.some(p=>p.source==='equipment')) return `#${op.slot} 判断没登记：${result.error}。核对 mc_bag 的 equipment，整套需逐槽核验。`;
      if (!probe?.some(p=>p.source==='inventory')) return '#'+op.slot+' 判断没登记：'+result.error.replace(/。?$/u,'。');
      return `#${op.slot} 判断没登记：${result.error}。（若是放下/消耗物品类步骤，勿用 inventory 数量核验；可改用 mc_goal {"revise":{"slot":${hit.slot},"expectedRevision":${hit.revision ?? 1},...}} 把该步 verify 改为 judgment 说明，勿重复提交 milestone）`;
    }
    deposit?.commit();
    hit.lastProgressAt = stamp.at;
    onAccepted?.();
    const next = result.next ? `；下一步 #${result.completed + 1} ${result.next.do}` : '；全部步骤已登记，仍要现读机械旁证后才能 done';
    const travel=passage ? '实走脚位 ['+passage.from+'] '+passage.originBlock+' → ['+passage.to+'] '+passage.landingBlock+'。' : '';
    return travel+(deposit?'第1步用入箱前随身实测，非当前持有或新采凭证。':'')+`这次登记 #${op.slot} 第 ${op.step}/${result.total} 项现场判断：${judgment}${next}。${PWSR_OVERNIGHT_NOTE}`;
  }
  if (op.kind === 'reopen') {
    const result = reopenGoalJudgment(hit.plan, op.step);
    if (!result.ok) return `#${op.slot} 没有重开：${result.error}。`;
    hit.plan.steps[op.step-1]!.physicalSince=stamp.at;
    if (hit.exploration) hit.exploration = hit.exploration.filter(e => e.step < op.step);
    onAccepted?.();
    return `这次重开 #${op.slot} 第 ${op.step}/${result.total} 项判断（${op.reason}）；进度回到 ${result.completed}/${result.total}。${PWSR_OVERNIGHT_NOTE}`;
  }
  if (op.kind === 'done') {
    const pathIssue=roadPlanIssue(hit.text,hit.plan) ?? planEvidenceIssue(hit.plan,hit.text);
    if (pathIssue) return '#'+op.slot+' 还不能结案：'+pathIssue;
    for (const path of pathProbes(hit.plan)) {
      if (!world || !ctx || ctx.dimension!==world || path.dimension!==world)
        return '#'+op.slot+' 还不能结案：需要本世界当前的路面连通实证。';
      const proof=evaluateGoalPath(path,ctx);
      if (proof.verdict!=='ok') return '#'+op.slot+' 还不能结案：'+proof.text;
    }
    const issue = goalPlanDoneIssue(hit.plan);
    if (issue) {
      const support = footingCorrection(hit,world,ctx);
      if (support) return '#'+op.slot+' 还不能结案。'+support;
      const blockHint = pendingBlockHint(hit,world,ctx);
      const {next}=goalPlanSummary(hit.plan);
      const step=next ? hit.plan.steps.indexOf(next)+1 : 0;
      const guidance=step && next?.judgment && !next.blocker && !hit.plan.steps.some(judgmentNeedsReview)
        ? ' 对照「'+evidenceExcerpt(next.judgment,72)+'」核实，有实证再用 mc_goal milestone(slot='+op.slot+',step='+step+',judgment) 登记，勿重复执行已完成动作。'
        : '';
      return '#'+op.slot+' 还不能结案：'+issue+'。'+(blockHint || guidance);
    }
    const debt=outstandingDelivery(hit,items);
    if(debt)return '#'+op.slot+' 还不能结案：待交付 '+debt.item+'×'+debt.required+'。准备完毕、等待联络不是交付。确已交接时用交接步骤记录收方确认实收的数量与物品；约定取消才用 revise.target:null 注明原因。';
    for (const [index, step] of hit.plan.steps.entries()) {
      if (step.state !== 'judged' || !step.evidence || !('note' in step.evidence)) continue;
      if (step.evidence.acquisition && step.evidence.acquisition.dimension!==world)
        return '#'+op.slot+' 还不能结案。第 '+(index+1)+' 步的物资回执来自其他世界。';
      if (step.evidence.physical && step.evidence.physical.dimension!==world)
        return '#'+op.slot+' 还不能结案。第 '+(index+1)+' 步的现场行动来自其他世界。';
      if (step.evidence.heightSample && step.evidence.heightSample.dimension!==world)
        return '#'+op.slot+' 还不能结案。第 '+(index+1)+' 步的高度读数来自其他世界。';
      if (step.evidence.boatReturn && step.evidence.boatReturn.dimension!==world)
        return '#'+op.slot+' 还不能结案。第 '+(index+1)+' 步的收船回执不属于当前世界。';
      if (step.evidence.passage && step.evidence.passage.dimension!==world)
        return '#'+op.slot+' 还不能结案。第 '+(index+1)+' 步的实走回执不属于当前世界。';
      if (step.evidence.production && step.evidence.production.dimension!==world)
        return '#'+op.slot+' 还不能结案。第 '+(index+1)+' 步的成品回执来自其他世界。';
      const conflict = judgmentDiscrepancy(hit, index, step.evidence.note);
      if (conflict) return `#${op.slot} 还不能结案：${conflict}。可用 reopen 重开该步。`;
    }
  }
  table.list = table.list.filter((g) => g.slot !== op.slot);
  onAccepted?.();
  const verb = op.kind === 'done'
    ? (hit.plan.steps.some(step => step.judgment)
      ? '已按宿主判断结案；判断原文已登记，系统未独立证明目标完成'
      : '已按现场条件核验结案；只证明所列条件，不判定条件与目标的语义关系')
      + (hit.criteriaWeakened ? '（注：本目标曾修订并移除或放宽原机械核验条件，仅代表修订后范围结案，不代表初始计划已全部达成）' : '')
    : '撤了(不是干完,是不干了)' + (op.confirmation ? '，原因：' + op.confirmation.reason : '');
  // 蓝图那一条的游标摆在最前面:她按这个数决定"这算不算干完"
  const head = hit.blueprint
    ? `蓝图「${hit.blueprint}」现在${note?.(hit.blueprint) ?? '待装载'};` : '';
  // 结案的那一刻是结论落进笔记之前最后一次能对账的时刻:绑了图就摊现场的账,
  // 没绑图就只说一句这条路存在。撤掉(drop)不提 —— 那本来就不是一个结论。
  // 对不上世界(没连上服务器)时不硬凑一份账,那一行整个不出现。
  const reckoning = op.kind !== 'done' ? null
    : hit.blueprint ? survey?.(hit.blueprint) ?? null
      : GOAL_DONE_CHECK_HINT;
  const tail = reckoning === null ? '' : `\n${reckoning}`;
  return `${head}${goalBody(hit)} ${verb},${goalAge(hit, stamp.at)};${restText(table.list)}。`
    + PWSR_OVERNIGHT_NOTE + tail;
}

/**
 * 目标表陈旧的判定线:表非空、这么久没有任何一次 mc_goal 写入,而且这中间 World
 * 真的做完了活。三条都成立才是「在干活却没记账」;少了第三条,单纯的"她在跟观众
 * 聊天"也会被判成陈旧。
 */
export const GOAL_STALE_MS = 45 * 60_000;
export const GOAL_STALE_TASKS = 3;
/** 响过一次之后的冷却;她不记账就每 45 分钟再提一次,由每小时预算兜底 */
export const GOAL_STALE_COOLDOWN_MS = 45 * 60_000;
/** 高频碎片执行（15 分钟内完成 ≥20 单却零次 mc_goal 写入）的较早提醒线，仍受每小时上限约束。 */
export const GOAL_HIGH_CHURN_MS = 15 * 60_000;
export const GOAL_HIGH_CHURN_TASKS = 20;
export const GOAL_HIGH_CHURN_COOLDOWN_MS = 20 * 60_000;
/** 更新类提醒的每小时预算。超了静默跳过 —— 补一句"我本来还想提醒"就是又一条提醒 */
export const GOAL_NOTICE_HOURLY_CAP = 2;

export function isGoalBoardStale(sinceMs: number, tasks: number, sinceNoticeMs: number, recentTasks = tasks, hasGoal = true): boolean {
  const normalStale = hasGoal && sinceMs >= GOAL_STALE_MS && tasks >= GOAL_STALE_TASKS && sinceNoticeMs >= GOAL_STALE_COOLDOWN_MS;
  const highChurnStale = sinceMs >= GOAL_HIGH_CHURN_MS
    && recentTasks >= GOAL_HIGH_CHURN_TASKS
    && sinceNoticeMs >= GOAL_HIGH_CHURN_COOLDOWN_MS;
  return normalStale || highChurnStale;
}

/**
 * 行动回执包含部分完成，不能据此声称目标已完成。
 * **只陈述,不指派** —— 要不要记、记哪一条是她的事。
 */
export function staleGoalNotice(list: readonly MinecraftGoal[], sinceMs: number, tasks: number,
    focus = goalAttention([...list], Date.now())): string {
  const mins = Math.round(sinceMs / 60_000);
  // Slot numbers are stable handles, not priorities. Never surface an old
  // blocker as an alternative assignment next to the active handoff.
  const top = focus.first;
  const activity = `这段时间有 ${tasks} 条行动回执（含部分完成，目标进度以实际结果为准）`;
  if (!list.length) return `目标表已空 ${mins} 分钟，${activity}。若正在推进一件持续的事，可用 mc_goal 记下目标、已核实的进度和下一步。`;
  const intro = `目标表 ${mins} 分钟没动了，${activity}。`;
  if (!top) return intro + '现有目标暂无可执行步骤。用 mc_goal 核对待验或受阻原因，有新证据才恢复。';
  const step = goalPlanSummary(top.plan).next!;
  const next = step.do.replace(/\s+/gu, ' ').trim();
  const brief = evidenceExcerpt(next,72);
  const cue = step.verify ? '按登记条件自动核验' : '有实证用 milestone 登记';
  return intro + `当前 #${top.slot} v${top.revision ?? 1} 下一步:${brief}。mc_goal ${cue}，受阻时标明原因或 revise，勿仅因提醒切换目标。`;
}

/** Review holds separately from current priorities. A reminder never changes the board. */
export function expiredHoldNotice(goals: readonly MinecraftGoal[], now: number): string | null {
  const rows = goals.flatMap(goal => {
    if (goal.status !== 'blocked' && goal.status !== 'paused' && !goal.recheckHold) return [];
    const reason = goal.blockerReason ?? '';
    if (!/(?:过期|已结束|已失效|跨(?:服|世界|维度)|另一(?:个)?世界|缺少权限|未授权|无权限|等待(?:队友|其他玩家|对方|服主|服务器)|对方离线|expired|cross[-_ ](?:world|server)|external[-_ ]block|permission denied|awaiting (?:party|player|server))/iu.test(reason)) return [];
    const stamp = Math.max(goal.at, goal.lastProgressAt ?? 0, goal.blockedSince ?? 0,
      ...(goal.plan?.steps ?? []).map(s => s.blocker?.blockedAt ?? 0));
    if (!Number.isFinite(stamp) || now - stamp < 86_400_000) return [];
    return [`#${goal.slot} v${goal.revision ?? 1} (${Math.floor((now-stamp)/3_600_000)}h)`];
  });
  return rows.length ? '长期外部阻碍待复核 ' + rows.join('、') +
    '。mc_goal {} 核实有效期、地点和前提，能恢复就继续，仍受阻可暂挂。仅确认失效才按版本说明原因撤销。' : null;
}

/** 目标表在「暂态:」现状一行里那一段 */
export function goalTableStatus(t: GoalTable, note?: BlueprintNote): string {
  if (t.list.length === 0) return '目标 0 条';
  return `目标 ${t.list.length} 条(${t.list.map((g) => goalLine(g, note)).join(' · ')})`;
}

/** 目标表的登记项:骨架按 realm 存它,公告与现状一行的措辞在这里 */
export const GOAL_TABLE_DECL: PwsrTableDecl<GoalTable> = {
  key: 'goals',
  create: () => ({ list: [] }),
  cleared: (t) => t.list.length ? `${t.list.length} 条目标` : t.aside ? "临时打算" : null,
  status: (t) => goalTableStatus(t),
  hint: 'mc_goal',
};
