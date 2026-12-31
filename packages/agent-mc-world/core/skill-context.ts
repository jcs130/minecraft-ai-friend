/**
 * 技能执行的共享面:执行上下文、两种终态异常,以及 World 交给技能的只读取用口。
 *
 * 这里只有契约,没有技能逻辑:除 pathfinder 的目标类型外一律只取类型。
 * 执行器与各技能族都依赖它,它反过来不依赖两者中的任何一个。
 */
import type { Bot } from 'mineflayer';
import pathfinderPkg from 'mineflayer-pathfinder';
import type { Logger } from './support/host-contract.ts';
import type { ChestBook } from './chests.ts';
import type { WorksBook } from './works.ts';
import type { ScaffoldBook } from './scaffold-book.ts';
import type { MinecraftLog } from './log.ts';
import type { Direction } from './terrain.ts';
import type { SkillCall } from './skills.ts';
import type { PolicyDefaults, PolicySettings } from './policy.ts';
import type { NormalizedBlueprint, PositionXYZ } from './blueprint.ts';
import type { BlueprintPlan, BlueprintStep, ItemTally } from './blueprint-plan.ts';
import type { BowShotResult, RangedTarget } from './ranged.ts';
import type { ShowTempo } from './show.ts';
import type { FindObservationCache, SearchScope } from './search-observation.ts';
import type { NavigationCapabilities } from './navigation-capabilities.ts';
import type { StepDecision } from './step-decision.ts';

const { goals } = pathfinderPkg;

/** 一份代价配置下的试算结果:寻路器自己就是地形扫描器 */
export interface RouteProbe {
  /** The movement configuration and inventory actually used by this probe. */
  capabilities?: NavigationCapabilities;
  profile: 'style' | 'dig' | 'walk';
  status: 'complete' | 'partial' | 'noPath' | 'timeout';
  steps: number;
  /** Start cell and ordered native moves/actions for a complete, nonempty probe. */
  routeSignature?: string;
  /** 要垫的方块数 */
  place: number;
  /** 开门、开栅栏门等右键动作次数，不消耗垫脚方块。 */
  interact?: number;
  /** 要挖的方块数 */
  breaks: number;
  /** 这条路(或部分路)尽头离目标还有几格 */
  endDist: number;
  /**
   * A* closed set 大小；未运行试算时为 undefined。
   * 1 表示只展开起点，没有生成可行邻居。
   */
  visited?: number;
}

/**
 * 目标点分诊:A* 对"目标本身进不去"只会以 timeout 收场,10 格外的树冠会被
 * 说成"太远或太绕"。落脚预检与死角灌水(world.ts 纯函数)给出定性结论。
 */
export type TargetDiag =
  | { kind: 'open' }
  | { kind: 'occupied'; at: { x: number; y: number; z: number }; block: string }
  | { kind: 'noStand' }
  | { kind: 'noSupport'; at: { x: number; y: number; z: number } }
  | { kind: 'sealed'; size: number };

/** 技能受阻是业务终态；scene 携带受阻时的坐标、可见性与试算事实，随回执返回。 */
export class SkillBlocked extends Error {
  readonly scene: string[];
  /** 机器可读原因；调用方不靠中文回执做重复失败判定。 */
  readonly code?: 'target-not-visible' | 'target-not-ready' | 'container-window-changed' | 'merchant-window-closed' | 'storage-read-only' | 'container-window-rollback' | 'container-transfer-unconfirmed' | 'inventory-click-sync' | 'use-hand-changed' | 'resource-unavailable'
    | 'fishing-loot-unconfirmed' | 'fishing-reel-unconfirmed' | 'fishing-no-bite' | 'execution-context-changed' | 'pathfinder-no-path' | 'pathfinder-planning-stalled' | 'navigation-location-changed' | 'control-no-progress' | 'container-full' | 'protection-denied' | 'interaction-hand-unavailable' | 'food-not-consumable' | 'food-consumption-unconfirmed' | 'bed-sleep-unconfirmed' | 'attack-target-unconfirmed' | 'route-obstructed' | 'route-timeout' | 'placement-retry-cached' | 'shore-boat-prep-required'
    | 'control-left-water' | 'swim-left-water' | 'water-open-sea-no-boat' | 'unbreakable-block'
    | 'container-selector-unmatched' | 'storage-approach-only' | 'no-loaded-container' | 'nested-container-readonly'
    | 'inventory-read-unconfirmed' | 'inventory-discard-loop' | 'inventory-selector-unmatched' | 'craft-grid-shortage' | 'craft-grid-space' | 'book-not-writable'
    | 'craft-ingredients-short' | 'swim-low-oxygen' | 'swim-no-loaded-route' | 'swim-oxygen-unknown' | 'swim-water-unknown'
    | 'noStand' | 'noSupport' | 'sealed' | `protection.rule.${string}`;
  readonly decision?: Partial<StepDecision>;
  /**
   * 受阻来源：server 表示操作后的回读或服务端结果，local 表示本地前置判断。
   * 仅写入 World 诊断日志。
   */
  readonly source: 'server' | 'local';
  constructor(message: string, scene: string[] = [], source: 'server' | 'local' = 'local',
    code?: SkillBlocked['code'], decision?: Partial<StepDecision>) {
    super(message);
    this.scene = scene;
    this.source = source;
    this.code = code;
    this.decision = decision;
  }
}

/**
 * 条件不成立且没有可作用对象时的无操作终态，不计失败。
 * 继承 SkillBlocked 以共用捕获路径，需要区分终态的调用方再单独判断。
 */
export class SkillNoop extends SkillBlocked {}

/**
 * 一张已装载的蓝图,连同它在**这个世界**里的施工绑定。
 * 设计跨世界(她画的图不属于某个存档),锚点与游标只在这个世界里算数。
 */
export interface BlueprintSite {
  /** Current, scoped server measurement, never persisted as site authority. */
  residentialGrade?: import('./blueprint-ground.ts').ResidentialGrade;
  key: string;
  /** World 给出的不可复用版本身份；旧施工台架可省略，省略时不取得工程材料许可。 */
  versionId?: string;
  name: string | null;
  blueprint: NormalizedBlueprint;
  plan: BlueprintPlan;
  /** 蓝图 [0,0,0] 落在世界的哪一格;这个世界里还没开工时 null */
  anchor: PositionXYZ | null;
  /** 已完成的 IR 步数(从头连着那些) */
  cursor: number;
  /** 改造模式的最近一次初探；没有或新建模式为 null。 */
  survey?: BlueprintSurvey | null;
  /** null 表示只完成了初探，尚未动工；旧施工面可省略。 */
  startedAt?: number | null;
  protectExisting?: boolean;
  pavedTrail?: true;
}

export interface BlueprintSurvey {
  at: number;
  matched: number;
  missing: number;
  unknown: number;
  wrongBlock: number;
  shouldBeAir: number;
  samples: string[];
}

/**
 * 蓝图施工面。装载表与缓存归 World 持有(world.ts 的 BlueprintBook),执行器只经
 * 这个口取用 —— 与 `spawnAnchor` 同一种接法:World 是唯一写入口,技能只读,
 * 外加一个纯机械的游标回写(进度变化**不是**语义写,不触发任何过夜提醒)。
 */
export interface BlueprintDesk {
  get(key: string): BlueprintSite | null;
  /** The body has traversed every consecutive surface cell with feet on it. */
  walkedTrail?(cells: PositionXYZ[], material: string): void;
  keys(): string[];
  /** 采集搭车认的那一张:被目标点名的,或者一共就装载了一张;说不清时 null */
  activeKey(): string | null;
  /** Last bound work site for evidence only. Never selects a design to execute. */
  recentBuildKey?(): string | null;
  /** A unique active construction goal, never inferred from the order of the blueprint catalog. */
  projectBuildKey?(): string | null;
  /** 首次开工登记锚点(realm 域) */
  bind(key: string, anchor: PositionXYZ): void;
  /** 改造模式的初探结果与锚点。 */
  survey(key: string, anchor: PositionXYZ, result: BlueprintSurvey): void;
  /** 进度游标与实测完工度回写 */
  progress(key: string, cursor: number, metrics?: { doneSteps?: number; matchedCells?: number; totalCells?: number }): void;
  /** 已有施工回读的事实；未加载的目标仍保留在待放置集合中。 */
  observeRemaining?(key: string, versionId: string, anchor: PositionXYZ,
    remainingSteps: readonly number[], placements: Readonly<Record<number, readonly PositionXYZ[]>>, complete?: boolean): void;
  /** 最近施工回读的材料需求；不产生额外方块扫描。 */
  remainingBill?(key: string): readonly BlueprintStep[];
  retryResourceState?(): unknown;
  /** 三分账单的「在箱」一栏(容器账本合计;口径是「上次看见」) */
  stored(): ItemTally;
}

/**
 * 路标取用面(World 持有 mc_map 那张表;执行器只读)。
 *
 * 它只喂**回执侧的机械计算**:把一个裸坐标相对化成她认得的地方,把"这一单的目标
 * 落进了她自己圈的危险区"当场陈述一句。两件事都不改变任何执行 —— 走不走、盖不盖
 * 是她的权衡,系统只出事实(PWSR 主客观纪律)。
 */
export interface MarkDesk {
  /** 「离「新家」82 格」;`approx` 用于上界估算(「约 130 格」)。没有近处路标时 null */
  near(pos: { x: number; y: number; z: number }, approx?: boolean): string | null;
  /** 离这一点最近的那处路标本体:同一处路标的两个距离要对得起来时用它 */
  nearest(pos: { x: number; y: number; z: number }): { name: string; x: number; y: number; z: number } | null;
  /** 这一格落进的、**她自己标的**危险区名字;没有则空数组 */
  danger(pos: { x: number; y: number; z: number }): string[];
  /** `radius` 格以内那几处路标的名字与登记时刻;没有则空数组 */
  around(pos: { x: number; y: number; z: number }, radius: number): Array<{ name: string; at: number }>;
}

/**
 * 危险区那一句。**措辞铁律(PWSR 主客观纪律):** 参照系永远归她 ——
 * 「你标记的危险区」是事实,「这里危险」「建议绕开」是系统在替她判断。
 * 只陈述,不拦不劝:圈是她画的,她比系统更清楚圈里为什么危险、这一趟值不值。
 */
export function dangerNoteText(names: readonly string[], what: string): string | null {
  if (names.length === 0) return null;
  return `${what}落在你标记的危险区${names.map((n) => `「${n}」`).join('、')}里`;
}

export type ResourcePlacementPermit =
  | { ok: true; finish(placed: boolean): void | Promise<void> }
  | { ok: false; reason: string };

export interface BlueprintPlacementIntent {
  key: string;
  versionId: string;
  anchor: PositionXYZ;
  at: PositionXYZ;
  aborted: () => boolean;
}

export type ResourcePlacementGate = (item: string, intent?: BlueprintPlacementIntent) => ResourcePlacementPermit;

/** 试算用的只读判据:不占串行闸、不扣账,因此也没有 finish */
export type ResourcePlacementPreview = (item: string) => { ok: boolean; reason?: string };

export interface SkillContext {
  /** A server pack can narrow suggested alternatives. Never grants permission. */
  allowPlacementHint?: (cell: {x:number;y:number;z:number}, material:string) => boolean;
  /** Wet origin only for the continuation after a verified dry exit. */
  justLeftWaterAt?: { x: number; y: number; z: number };
  /** Immediately before a resolved recipe's first attempt, never a proof of output. */
  noteCraftAttempt?: (item: string, before: number) => void;
  /** Step-local only, never persisted as a building permission. */
  reportSiteCheck?: (check: import('./recovery-input.ts').SiteReadback)=>void;
  /** A completed, non-exact absolute goto immediately preceding a spiral in this task. */
  spiralApproach?: { x: number; y: number; z: number } | null;
  /** Same directional-find step across body suspension; never shared with another step. */
  findContinuation?: {
    origin: { x: number; z: number };
    completedDistance: number;
    interrupted: boolean;
  };
  /** Existing task revocation wakes presentation waits without canceling native receipts. */
  signal?: AbortSignal;
  aborted: () => boolean;
  /** A dispatched travel command may own one dimension change while its arrival is verified. */
  beginDimensionTransition?: (destination?: string) => () => void;
  /**
   * 在可按现场续做的原子动作边界请求让位。没有排队请求时不执行 settle；有请求时
   * 先等待 settle 完成，再复验身体与库存状态。让位抛出 Yielded，技能须透传 Aborted。
   * 容器事务与尚未确认的动作不属于检查点，嵌套收尾上下文应关闭 checkpoint。
   */
  checkpoint?: (settle?: () => Promise<void>) => Promise<void>;
  /** 谁把这一步打飞的(战斗/反射/mc_stop/顶替);没被打飞时 null */
  abortedBy?: () => string | null;
  log: Logger;
  /** 战斗中生命跌破此值就收手撤退;0 = 不撤 */
  fleeHealth: () => number;
  /** 技能正在脱身(flee/surface/战斗撤退)时置 true:反射不抢占正在逃的任务 */
  escape: { active: boolean };
  /** Optional early completion for this escape route only, not a general goto. */
  escapeClear?: (now: number) => boolean;
  /** 主动攻击独占身体与弓租约；被动战斗层只观察，不重复接管。 */
  attack: {
    acquire(targetId: number): TaskAttackLease;
    release(lease: TaskAttackLease): void;
    ranged?: TaskRangedActions;
  };
  /** World 日志;技能内部的判断过程记在这里 */
  diag?: MinecraftLog;
  /** 这一步属于哪个任务 */
  taskId: number;
  /** 计数类技能(collect/build/excavate/tunnel)每完成一个单位报一次;执行器据此出进度事件 */
  progress?: (done: number, total: number) => void;
  /** 当前技能阶段的现场读数；执行器在进度采样时现读，不计为已完成单位。 */
  progressDetail?: () => string;
  /** Structured evidence for the current step; observations never certify the Agent's goal. */
  recordObservation?: (value: Record<string, unknown>) => void;
  /** Confirmed positions of this manual build step only. Never a placement shortcut. */
  manualBuildCells?: Set<string>;
  manualApproach?: import('./build-evidence.ts').ManualBuildApproach;
  /** 常驻规矩(mc_policy;World 持有并落盘)。技能只读它,改由工具面走 */
  policy?: {
    get(): PolicySettings;
    /** 她没设过名单时用哪一份;与寻路器的垫脚名单同源(见 world.ts 的接线注释) */
    defaults(): PolicyDefaults;
  };
  /** 普通放置的材料许可；成功与否必须在同一 permit 上结算。 */
  permitResourcePlacement?: ResourcePlacementGate;
  /** Whether the current body has a confirmed native inventory in this connection. */
  inventorySynced?: () => boolean;
  /** 仅正式蓝图目标放置携带；垫脚和补光不使用这份身份。 */
  blueprintPlacement?: Omit<BlueprintPlacementIntent, 'at' | 'aborted'>;
  /** 试算的材料判据;不取 permit,免得预览文案说出结算期的话 */
  previewResourcePlacement?: ResourcePlacementPreview;
  /**
   * 这一步里被迫动用的、`reserve` 收着的家伙什。收着的那把是唯一挖得出掉落时的例外,
   * 由 `reserveNote` 摘成回执里的一句 —— 「策略被事实覆盖」必须看得见。
   */
  reserveHits?: ReserveHit[];
  /** 当前步骤的工具选择摘要；同一把连续使用只记一次。 */
  toolTrace?: ToolTrace;
  /**
   * 以三份代价配置试算路径，未连接时返回 null。
   * 试算与执行必须使用同一目标；水平寻路须显式传入 GoalNearXZ，省略时使用以 target 为中心、半径 1 的 GoalNear。
   */
  probeRoutes?: (
    target: { x: number; y: number; z: number },
    goal?: InstanceType<typeof goals.Goal>,
    /** Optional bounded subset; omitted keeps the complete comparison menu. */
    profiles?: readonly RouteProbe['profile'][],
  ) => RouteProbe[] | null;
  /** The same read-only query, yielding between bounded pathfinder slices. */
  probeRoutesAsync?: (
    target: { x: number; y: number; z: number },
    goal?: InstanceType<typeof goals.Goal>,
    profiles?: readonly RouteProbe['profile'][],
    cancelled?: () => boolean,
  ) => Promise<RouteProbe[] | null>;
  /** Recheck ordinary goto against the actual water position at each execution leg. */
  blockOpenWaterTravel?: (target: { x: number; y: number; z: number }) => string | null;
  /** 目标点分诊(落脚预检+死角灌水);没连上服务器时 null */
  probeTarget?: (target: { x: number; y: number; z: number }, options?: { exact?: boolean }) => TargetDiag | null;
  /**
   * 零位移探针里执行器自己看不见的那几格(战斗、环境 owner、队列冻结、断点)。
   * 只读,不改任何动作;不接 = 那几格记 null(台架)。
   */
  bodyState?: () => BodyStateProbe;
  /** `ts` 之后进「暂时挖不动」退避的格子(桥持有);受阻回执据此说清绕开了哪儿 */
  digBackoffSince?: (ts: number) => Array<{ x: number; y: number; z: number }>;
  /** 容器账本(World 持有,跨任务):箱子内容、炉子槽位与到期、自备工作站的来历 */
  chests?: ChestBook;
  /** Resolve once per operation; an explicit travel may cross worlds within the same task. */
  getChests?: () => ChestBook;
  /** Minimum carried units to retain for active goals, re-evaluated before transfers. */
  materialFloor?: (item:string)=>number;
  /** A scoped objective may require a subset of same-ID stacks.
   * The qualifier is local to this operation and never comes from tool input. */
  transferRule?: () => {
    item: string;
    need: number;
    mainOnly?: boolean;
    accepts: (stack: {name:string;count:number}) => boolean;
  } | undefined;
  /** Still owed in this world. Does not include project inputs or equipment. */
  deliveryStock?: () => ReadonlyMap<string, number>;
  /** Confirmed zero counts in the current goal view. Only orders an explicit bulk withdrawal. */
  missingGoalStock?: () => readonly string[];
  /**
   * 成果登记(World 持有,跨任务跨场次):她做成的蓝图格、耕地、作物。
   * 技能只往里记与读事实,不据此阻断任何动作。
   */
  works?: WorksBook;
  /** 跨区块卸载与重连保留的自建临时垫脚账本(World 持有)。 */
  scaffolds?: ScaffoldBook;
  /** 挂钟时刻 HH:MM:SS(与回执同一时区);账本里的 placedAt/到期估计都用它渲染 */
  clock?: (ms: number) => string;
  /** probe 差分的单槽记忆(执行器持有,跨任务;mc_stop 不清,重启清) */
  probeMemo?: { last: ProbeMemo | null; entries?: Map<number, ProbeMemo> };
  /** find 边走边找收工(走满/命中)落探索覆盖账本(World 持久化) */
  explored?: (dimension: string, direction: Direction, distance: number, biome: string) => void;
  /** find 的短期真实观察；只供回执，不改变动作。 */
  search: {
    history: FindObservationCache;
    scope(): SearchScope;
  };
  /** 容器 GUI 演出节拍;摄像机没开/演出关着时回 null,每单容器操作开工时现取一次 */
  showTempo?: () => ShowTempo | null;
  /** Retained container windows belong to this task and close on completion or cancellation. */
  holdWindow?: (window: NonNullable<Bot['currentWindow']>) => void;
  /**
   * 这一单还剩哪些步、当前是第几步,以及「这一步顺手把后面某一步也做掉了」的登记口。
   * 容器连续存取共用窗口时，登记过的后续步由执行器按各自结果落账。
   */
  batch?: {
    taskId?: number;
    steps: readonly SkillCall[];
    index: number;
    absorb(stepIndex: number, receipt: string, ok?: boolean, decision?: Partial<StepDecision>): void;
  };
  /** Actual amounts for the current step; never inferred from the text or from click acceptance. */
  recordDecision?: (decision: Partial<StepDecision>) => void;
  /** 登记部分完成：技能正常返回，任务终态为部分完成，gap 说明未完成的量。 */
  partial?: (gap: string) => void;
  /**
   * 刚刚有没有把重生点记到这张床上(World 听 set_spawn 系统消息)。白天点床原版是
   * 「先记重生点,再拒绝睡觉」,回执只说没躺下的话,那一次点击在她眼里就是纯空操作。
   */
  spawnNote?: () => string | null;
  /** 操作开始后服务端送来的短暂动作栏拒绝理由；只供这一步的回执读取。 */
  serverFeedbackSince?: (startedAt: number) => string | null;
  /**
   * 这一步有意放的那些格(cellKey),由 build 自己登记。执行器据此把「路上垫脚/搭路
   * 用掉了」那句里的落点摘掉,落点之外的放置仍是耗材,照报。执行器每步换一只新的,
   * 蓝图那层的内层 ctx 是浅拷贝,登记进的是同一只。
   */
  intended?: Set<string>;
  /** 禁止本步补光，供蓝图清场使用，避免在要求空置的格重新放火把。 */
  noLight?: boolean;
  /** 允许清场/自动清障时徒手清除地表杂物（雪层、藤蔓、枯叶等），不要求保掉落工具。 */
  clearing?: boolean;
  /** 本次清场归属的蓝图键 */
  clearingSite?: string;
  /** 调用方是否已显式 confirm:true 确认清除本次蓝图冲突格 */
  confirmedBlueprintClear?: boolean;
  /**
   * 个人重生点(床/重生锚)。undefined 表示尚未核实，null 表示已确认失效。
   * World 持有唯一写入口(setPersonalSpawn)，技能只读已观察到的状态。
   */
  spawnAnchor?: () => { x: number; y: number; z: number; dimension?: string } | null | undefined;
  /**
   * 蓝图施工面(World 持有);没接 = 这个部署没有蓝图能力,build 的 blueprint 形态
   * 会如实说"这边没装载"。采集搭车也读它。
   */
  blueprints?: () => BlueprintDesk;
  /**
   * 路标取用面(World 持有 mc_map);不接 = 这个部署没有路标(台架)。
   * 技能只读它做回执侧的机械并置,不改表也不改执行。
   */
  marks?: () => MarkDesk;
  /**
   * 这一步现在正躺在床上等醒(见 waitForWake)。进度事件据此换一句话说 ——
   * 等醒期间人本来就一动不动,周期进度报「进行中、挪了 0 格」会被读成卡住。
   * 技能自己置位与复位,执行器只读。
   */
  sleeping?: boolean;
}

/** 上一次探查的指纹:形状+锚点(key)与读数(hash),都是 FNV-1a */
export interface ProbeMemo {
  key: number;
  hash: number;
  /** 同参同读数连续探查到第几次 */
  count: number;
  /** 上次回执的第一句,重复时带给她当参照 */
  summary: string;
}

/** 抢占方随异常一起走:message 就是日志与回执里那句「被谁打断的」 */
export class Aborted extends Error {
  readonly by: string | null;
  constructor(by: string | null = null) {
    super(by ? `aborted: ${by}` : 'aborted');
    this.by = by;
  }
}

/** 原任务在安全检查点让位后保存断点；继承 Aborted 以穿过技能的中止清理路径。 */
export class Yielded extends Aborted {
  constructor() {
    super('安全检查点让位');
  }
}

export type BodyInputContext = Pick<SkillContext, 'aborted' | 'abortedBy' | 'diag'> & { taskId?: number };

export function checkAbort(ctx: Pick<SkillContext, 'aborted' | 'abortedBy'>): void {
  if (ctx.aborted()) throw new Aborted(ctx.abortedBy?.() ?? null);
}

export async function sleep(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

export interface TaskRangedActions {
  ready(bot: Bot, preference?: string): boolean;
  shoot(target: RangedTarget, ownerToken: unknown, preference?: string): Promise<BowShotResult>;
  abort(): void;
}

export interface TaskAttackLease {
  token: object;
  targetId: number;
  swings: number;
  meleeHits: number;
  arrows: number;
  tridents?: number;
  rangedHits: number;
  hurts: number;
  lastHurtAt: number;
  lastSwingAt: number;
  lastSwingTargetId: number;
  dead: boolean;
  /** Exact target's native death event, not proof of our damage or kill. */
  deathObservedAt?: number | null;
  fatalDamage?: import('../src/contracts/mob-death.ts').MobDeathReceipt;
  disconnected: boolean;
}

/**
 * 零位移探针里执行器够不着的那几格。战斗与环境 owner 归 World 接线,
 * 队列冻结与断点归执行器自己,合成一只递给 SkillContext(见 `bodyState`)。
 */
export interface BodyStateProbe {
  /** 战斗会话正占着身体 */
  combatActive: boolean;
  /** 环境自保正占着身体(岩浆/溺水/窒息);没有时 null */
  environmentOwnerKind: 'lava' | 'drown' | 'suffocation' | null;
  /** 队列冻结令牌还在谁手上(冻结理由);没冻结时 null */
  queueHold: string | null;
  /** 战斗挂起的断点任务号;没有时 null */
  frozenTaskId: number | null;
}

export interface ToolTrace {
  last: string | null | undefined;
  notes: string[];
  near: Set<string>;
  /** First and latest readings at tool selection, independent of selection identity. */
  readings?: Map<string, { label: string; first: number; latest: number; max: number }>;
}

/** 收着的工具被选中时的回执事实。 */
export interface ReserveHit {
  tool: string;
  block: string;
  /** 名单外还剩的最好那把;一把不剩时 null */
  instead: string | null;
  reason?: 'only-capable' | 'override';
}

