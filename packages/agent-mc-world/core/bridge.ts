import { createHash } from 'node:crypto';
import { setImmediate as yieldEventLoop } from 'node:timers/promises';
import { attachConnectedViewer } from './viewer-attachment.ts';
import { configuredViewerServerJoin, hasPrivateViewerServerPeer } from './viewer-server-join.ts';
import { installDeathLifecycle } from './death-lifecycle.ts';
import { declareDecodedChannels } from './decoded-channels.ts';
import { installConfigurationPhaseGuard, configurationTransportReady } from './configuration-round.ts';
import { installNativeBodyReadiness } from './body-readiness.ts';
import { installRespawnWatchdog } from './respawn-watchdog.ts';
import { installPlayerLoadedAck } from './player-loaded.ts';
import { installPacketTrace } from './packet-trace.ts';
import { installServerScreens } from './server-screens.ts';
import { installWorldIdentity, readWorldIdentity, worldDimensionOf } from './world-scope.ts';
/** Protection replies name a server level; Mineflayer dimension is only its physics type.
 * Retain the legacy type key only when no native level name was received. */
function protectionWorld(bot: mineflayer.Bot): string {
  return readWorldIdentity(bot).key ?? String(bot.game.dimension);
}

/**
 * 管理 Mineflayer 连接、重连和 prismarine-viewer。
 * 重连会替换 bot 实例，World 与执行器须通过 bridge.bot 取得当前实例。
 */
import mineflayer from 'mineflayer';
import { pinnedJavaProtocolStack, resolveJavaProtocolStack, skipsAutoProtocolProbe,
  UnsupportedJavaProtocolError, type JavaProtocolStack } from './experimental-26.2.ts';
import { isIP } from 'node:net';
import pathfinderPkg, { pathfinder, Movements } from 'mineflayer-pathfinder';

// goals 不是 cjs-module-lexer 能静态识别的命名导出,只能从默认导出上取
const { goals } = pathfinderPkg;
import { Vec3 } from 'vec3';
import { installNavigationFallCosts, navigationFallBudget, setNavigationFallMode } from './navigation-fall.ts';
import type { Logger } from './support/host-contract.ts';
import type { RouteProbe, TargetDiag } from './executor.ts';
import { Aborted, SkillBlocked } from './skill-context.ts';
import type { MinecraftLog } from './log.ts';
import { DEFAULT_BLUEPRINT_MC_VERSION, setBlueprintMcVersion } from './blueprint-registry.ts';
import { DIG_UNCONFIRMED_EVENT, installMineflayerFixes, installOffsetShapes, installPathfinderToolSelection } from './mineflayer-fixes.ts';
import { inventoryReadConfirmed } from './inventory-window-sync.ts';
import { installNavigationBareHand } from './hand-interaction.ts';
import { installDoorWaypointRepair, groundPathIssueOf } from './path-waypoints.ts';
import {
  installPathfinderPerf, reapplyBuildModePathGuard, setDigBackoff, setNoPlaceCells, setProtectedCells,
  setProtectedPlaceCells, setSiteZones, type SiteZone,
} from './pathfinder-perf.ts';
import { BREAK_ACL_CHANNEL, BreakPermissions } from './break-permissions.ts';
import {
  type BlockProtectionPort, type ProtectReply, NearbyProtectionBackoff, holdUnverifiedPathAction,
  selectHeldPathAction, protectionCheck, protectInDeclaredRegions, type ProtectAction, type ProtectCell, type ProtectStatus,
} from './protection-port.ts';
import { assessScaffoldMaterials } from './scaffold-material.ts';
import { isTemporaryScaffoldCell } from './temporary-scaffold.ts';
import { applyBuiltBlockProtection } from './navigation-stewardship.ts';
import type { ShowTempo } from './show.ts';
import { diagnoseTargetSpace, probeBlockInfo, bodyInWater, canSeeEntity } from './terrain.ts';
import { activeMovementPosture, goalOwnerOf, isParkourSuspended, reapplyWalkOnlyPath, recordEffectiveMovementPosture, registerMovementPostureSync, walkOnlyPath } from './travel.ts';
import { groundedBoatHulls, overlapsBoatHull, type GroundedBoatHull } from './boat-entities.ts';
import { HOSTILE } from './melee.ts';
import type { MovementPosture } from './policy.ts';
import { installPartialBlockStartRepair } from './pathfinder-start.ts';
import { installNavigationBoundaryGuard } from './navigation-boundary.ts';
import { installLevelGapJumps } from './navigation-gap-jump.ts';

import { watchFlightAbilities } from './flight.ts';
import { trackWindowProps } from './containers.ts';
import { installTreadWater } from './travel.ts';
import { installBreathingReadings } from './breathing.ts';
import { installServerRecipeBook } from './server-recipe-book.ts';
import { trackMaps } from './map-view.ts';
import { trackDamageSources } from './damage-source.ts';
import { installRuntimeRegistry } from './runtime-registry.ts';
import { MinecraftAuthentication, protocolVersion } from '../src/client/authentication.ts';
import { installServerLogin, serverLoginFailureText } from './server-login.mjs';
import { resolveMinecraftConnectCandidates } from './connect-endpoint.ts';
import { endMinecraftBot } from './bot-end.ts';
import net from 'node:net';
import { installOrphanWindowClose } from './orphan-windows.ts';
import { installSpawnMovementHold, type SpawnHold } from './spawn-hold.ts';
import { installWindowTitleUnwrap } from './window-protocol.ts';
import { installServerDisplay } from './server-display.ts';
import { installMountedLook } from '../src/mounted-look.ts';
import { errorFailure, kickFailure } from './link.ts';


/**
 * Dial the configured name through the candidate list (pinned, system, public,
 * DoH) with a bounded per-address timeout; the handshake keeps the configured
 * hostname. A pre-connected socket is handed to minecraft-protocol, which then
 * needs the `connect` event re-emitted to send its handshake.
 */
function makePublicDnsConnect(host: string, port: number, handshakeHost: string | undefined,
  dial: { pinnedAddresses?: readonly string[]; dohResolvers?: readonly string[]; connectTimeoutMs?: number; log?: Logger; current: () => boolean }) {
  return (client: { setSocket(socket: import('node:net').Socket): void; emit(event: string, ...args: unknown[]): void }) => {
    const timeoutMs = Math.min(Math.max(dial.connectTimeoutMs ?? 8000, 1000), 60000);
    let attached = false;
    void resolveMinecraftConnectCandidates({ host, port, handshakeHost, publicDnsFallback: true,
      pinnedAddresses: dial.pinnedAddresses, dohResolvers: dial.dohResolvers }).then(async ({ candidates }) => {
      let lastError: unknown = null;
      for (const candidate of candidates) {
        if (!dial.current()) return;
        const socket = net.connect(candidate.port, candidate.host);
        try {
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => reject(Object.assign(new Error(`connect ETIMEDOUT ${candidate.host}:${candidate.port}`), { code: 'ETIMEDOUT' })), timeoutMs);
            socket.once('connect', () => { clearTimeout(timer); resolve(); });
            socket.once('error', (err) => { clearTimeout(timer); reject(err); });
          });
        } catch (err) {
          lastError = err; socket.destroy();
          dial.log?.warn(`minecraft 候选地址不可达 ${candidate.host}:${candidate.port}(${candidate.source}): ${err instanceof Error ? err.message : String(err)}`);
          continue;
        }
        if (!dial.current()) { socket.destroy(); return; }
        socket.removeAllListeners('error');
        dial.log?.info(`minecraft 已连上 ${candidate.host}:${candidate.port}(${candidate.source})，握手主机 ${handshakeHost ?? host}`);
        client.setSocket(socket);
        attached = true;
        client.emit('connect');
        return;
      }
      throw lastError ?? new Error(`no reachable address for ${host}:${port}`);
    }).catch((err: unknown) => {
      if (!dial.current()) return;
      client.emit('error', err);
      // minecraft-protocol installs its close -> end handler in setSocket.
      // Exhausted candidates have no attached transport to deliver that end.
      if (!attached) client.emit('end', 'connectFailed');
    });
  };
}

export interface BridgeOptions {
  host: string;
  port: number;
  username: string;
  version: string;
  /** Handshake/SNI host when `host` is a resolved IP. */
  fakeHost?: string;
  /** Retry public DNS when the system resolver returns a fake 198.18.0.0/15 address. Default true. */
  publicDnsFallback?: boolean;
  /** When false, a dropped connection stays stopped until an explicit reconnect. Default true. */
  autoReconnect?: boolean;
  /** Operator-pinned IPs dialed first (handshake keeps the configured hostname). */
  connectAddresses?: string[];
  /** JSON DoH resolver base URLs used when the system resolver returns a fake address. */
  dohResolvers?: string[];
  /** Per-address TCP connect timeout, default 8000 ms. */
  connectTimeoutMs?: number;
  /** Only transient disconnects extend beyond the normal retry budget. */
  reconnectMode?: 'bounded' | 'persistent';
  /** Consecutive failed reconnects before stopping or entering slow recovery. */
  maxReconnectAttempts?: number;
  keepAliveTimeoutMs?: number;
  viewDistance?: number;
  deathRespawnDelayMs?: number;
  authentication?: MinecraftAuthentication;
  /** Private account configuration, reread for every network connection. Empty disables automatic login. */
  loginConfigFile?: () => string;
  /** Confirmation policy, evaluated once per connection; default plugin. */
  loginConfirmation?: () => 'plugin' | 'mc-auth-success';
  /** prismarine-viewer 网页端口;0=不开 viewer */
  viewerPort: number;
  viewerMaxSessions?: number;
  viewerAssetsDir?: string;
  viewerSpeakerName?: string;
  viewerSpeechSourceId?: string;
  svcViewerAudio?: import('./svc-viewer-audio.ts').SvcViewerAudio;
  viewerServerAddress?: string;
  viewerServerTitle?: string;
  buildingDiff?: () => Promise<Awaited<ReturnType<typeof import('./viewer-blueprint-diff.ts').liveBlueprintDiff>>>;
  buildingCatalog?: () => readonly import('./visual-godview.ts').GodViewBuildingEntry[];
  performanceBridge?: import('./relay-port.ts').RelayConfiguration;
  remoteTextures?: boolean;
  localPlayerSkin?: () => import('./viewer-local-skin.ts').LocalPlayerSkin | null;
  log: Logger;
  /** World 日志;不给就不记(合成与放置的包流走它) */
  diag?: MinecraftLog;
  /** 寻路垫脚方块名单(顺序即优先级,空数组=禁垫);spawn 与风格热改时求值 */
  scaffoldBlocks?: () => string[];
  /** 挖/垫代价系数(mc_policy 的 travel 档位);spawn 与设置热改时求值 */
  movementCosts?: () => { placeCost: number; digCost: number };
  jumpMode?: () => import('./policy.ts').JumpMode;
  fallMode?: () => import('./navigation-fall.ts').FallMode;
  posture?: () => MovementPosture;
  avoidBlocks?: () => readonly string[];
  avoidMobs?: () => readonly string[];
  avoidMobRadius?: () => number;
  sneakBlocked?: () => boolean;
  /** Protect player-built architectural blocks from automatic pathfinder breaking (default true). */
  protectBuiltBlocks?: () => boolean;
  /** Allow automatic 1x1 vertical pillaring in pathfinder (default false). */
  allow1by1towers?: () => boolean;
  /** 当前执行器任务号，供异步物理刻异常与决策链关联。 */
  taskId?: () => number | null;
  /** 本服务端拒绝过的方块持久缓存；无目录时只保存在本次连接。 */
  protectionFile?: string | null;
  /** Optional proactive server permission queries; default is diagnosis after a failed effect. */
  protectionPreflight?: () => boolean;
  /** 服务端声明过的方块保护区；区内挖/放在发包前先向服务端查询。返回范围说明，区外 null。 */
  protectedRegion?: (dimension: string, cell: ProtectCell) => string | null;
  /** Explicit live permission for passive water ascent; omitted means no automatic treading. */
  antiDrown?: () => boolean;
  emergencyAscentActive?: () => boolean;
  /** 由服务器扩展显式配置的按格保护频道。 */
  protectionChannel?: string;
  /** 已绑定蓝图范围，含完工建筑；自动寻路不在范围内挖掘或搭路。每次搜索现取。 */
  blueprintZones?: () => readonly SiteZone[];
  /**
   * 成果登记里的一格(维度已由调用方合上)。寻路器不往登记格自己、也不往它头顶
   * 垫脚搭路,也不把它排进挖掘计划;走不受限。每次候选移动生成时现问。
   */
  workCell?: (x: number, y: number, z: number) => boolean;
  /** 容器 GUI 演出节拍;摄像机没开/演出关着时回 null(craft 用,每次 bot.craft 现取) */
  showTempo?: () => ShowTempo | null;
  /** spawn 完成(含重连后) */
  onSpawn: () => void;
  /** Called once per authenticated, playable connection. Packs may announce their own channels here. */
  onServerReady?: (bot: mineflayer.Bot, reconnect: boolean) => void;
  /** 连接创建后立即接收聊天和欢迎信息；此时实体及背包可能尚未就绪。 */
  onBotCreated?: (bot: mineflayer.Bot) => void;
  /** 同一连接内的死亡重生；连接代次和资源保持不变。 */
  onRespawn?: () => void;
  /** First server position after initial join or a native respawn/dimension packet, already applied by Mineflayer. */
  onSpawnPosition?: (landing: { x: number; y: number; z: number; dimension: string }) => void;
  /** 断线后通知；attempt 为本次断线前连续连接失败次数，连接成功归零。 */
  onDisconnect: (reason: string, willReconnect: boolean, attempt: number) => void;
  /** 连接告警通过 World 事件通道投递。 */
  onAlarm?: (text: string) => void;
  /** 停止期间不创建连接或安排重连。 */
  shuttingDown?: () => boolean;
  /** Whether the host actually manages this server process, independent of its address. */
  managedServer?: () => boolean;
}

const RECONNECT_DELAYS_MS = [3_000, 10_000, 30_000, 60_000];
const MAINTENANCE_RECONNECT_DELAYS_MS = [3_000, 5_000, 10_000, 15_000];
const TRANSIENT_MAINTENANCE_RE = /MC_AUTH_UNAVAILABLE|Proxy shutting down|Server is restarting|登录保护准备中|正在重启/i;
/** 严格登录确认模式进入 retrying 后继续等待迟到 MC_AUTH_SUCCESS 的硬上限；超时自动重连避免永久卡在代理等待大厅。 */
const STRICT_AUTH_RETRY_GRACE_MS = 90_000;
/** 未完成登录/进服前在等待大厅虚空坠亡时的快速重连宽限。 */
const LIMBO_DEATH_RECONNECT_MS = 15_000;
// Authenticate once per connection. A rejection must win over an accompanying socket error.
const ACCESS_REJECTED = [
  /白名单|封禁|封号|同名在线|已在线|重复登录|(?:异地|异处|别处|另一|另外|他处|其他|其它).{0,16}(?:登[录入]|上线)/,
  /密码(?:错误|有误|不正确)|错误的密码|拒绝了本次登录|账号配置|登录配置无效|登录未通过|二次验证|双重验证/,
  /wrong password|(?:invalid|incorrect)[ _-](?:password|credentials|session)|password (?:is )?(?:wrong|incorrect|invalid)/i,
  /duplicate[ _-]login|logged in (?:from another|elsewhere)|already (?:logged in|connected|online)|name_taken|white[ _-]?list|\bbanned\b|disconnect\.banned/i,
  /unverified_username|failed to verify username|MC_AUTH_(?:FAILED|2FA)|\b(?:2fa|mfa)\b|outdated[ _-](?:client|server)/i,
  /incompatible client|disconnect\.incompatible|^版本:|被服务器断开\(版本\)/i,
];
const TRANSIENT_FAILURE = [
  /^网络:|ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|EPIPE|timed?[ _-]?out|socket[ _-]?closed/i,
  /(?:connection|server)[ _-]?(?:closed|reset|refused|lost|shutdown|restarting)|keep[ _-]?alive|maintenance|temporarily unavailable|authservers_down|server_full|server is full/i,
  /维护|服务器关闭|服务器已满|断开连接|未进入世界|滞留超时|登录确认超时|未识别到服务器登录提示/,
];
function accessRejected(reason: string): boolean {
  // The built-in timeout message distinguishes an absent receipt from rejected credentials.
  const text = reason.replace(/§[0-9a-fk-or]/gi, '').replace('不等于密码错误', '');
  return ACCESS_REJECTED.some(pattern => pattern.test(text));
}
const SLOW_RETRY_CAP_MS = 300_000;
const STABLE_CONNECTION_MS = 60_000;
/** Consecutive reconnects after a dropped attempt; further retries need an explicit start. */
export const MAX_RECONNECT_ATTEMPTS = 5;

const DIG_BACKOFF_TRIES = 3;

const DIG_BACKOFF_MS = 60_000;

interface Cell { x: number; y: number; z: number }

const cellKey = (p: Cell): string => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;

/** 卡住瞬间只读脚边的门状态；不把整片方块快照塞进每轮模型上下文。 */
export function nearbyDoorStates(bot: Pick<mineflayer.Bot, 'entity' | 'blockAt'>): Array<{
  x: number; y: number; z: number; name: string; open: boolean | null; half: string | null;
}> {
  const at = bot.entity?.position;
  if (!at) return [];
  const cx = Math.floor(at.x), cy = Math.floor(at.y), cz = Math.floor(at.z);
  const found: ReturnType<typeof nearbyDoorStates> = [];
  for (let dy = -1; dy <= 1; dy++) for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) {
    const x = cx + dx, y = cy + dy, z = cz + dz;
    const block = bot.blockAt(new Vec3(x, y, z));
    if (!block || (!block.name.endsWith('_door') && !block.name.endsWith('_fence_gate'))) continue;
    const props = typeof block.getProperties === 'function' ? block.getProperties() : {};
    const open = props.open === true || props.open === 'true' ? true
      : props.open === false || props.open === 'false' ? false : null;
    found.push({ x, y, z, name: block.name, open, half: typeof props.half === 'string' ? props.half : null });
  }
  return found.slice(0, 16);
}

/** 「暂时挖不动」的一格,连同它进退避的时刻 */
interface DigBackoffCell extends Cell {
  since: number;
}

/** 本机端口连续拒连达到此次数时，提示检查服务器是否已启动。 */
const REFUSED_ALARM_AT = 5;
const REFUSED_ALARM_EVERY = 10;
/** 连续连接被拒绝达到阈值后的重试间隔。 */
const REFUSED_DELAY_MS = 120_000;

function isLocalHost(host: string): boolean {
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '0.0.0.0';
}

/** 路线试算的总超时与单次迭代预算；partial 时继续原搜索。 */
const PROBE_TIMEOUT_MS = 400;
const PROBE_TICK_MS = 60;
const PROBE_WALL_MS = 500;
const COOPERATIVE_PROBE_TICK_MS = 12;

interface ProbePath {
  status: string;
  /** A* closed set 大小;=1 表示只展开了起点 */
  visitedNodes?: number;
  path: Array<{ x: number; y: number; z: number; parkour?: boolean; toBreak?: unknown[]; toPlace?: Array<{ useOne?: boolean }> }>;
}

/** 最后一次检测到水后禁用疾跑的物理 tick 数；20 tick 约一秒。 */
const SPRINT_WET_TICKS = 40;

const WATER_BLOCKS = new Set(['water', 'bubble_column', 'kelp', 'kelp_plant', 'seagrass', 'tall_seagrass']);
const MOB_AVOID_TAG = Symbol('policyMobAvoid');
const BOAT_AVOID_TAG = Symbol('boatAvoid');
const MOB_AVOID_LOOKAHEAD = 16;
const policyAvoidBlocksByMovements = new WeakMap<Movements, Set<number>>();
const postureSyncByBot = new WeakMap<mineflayer.Bot, () => void>();

/** 水面附近与移动姿态控制：按 activeMovementPosture / mc_policy.posture 同步疾跑、跑酷与蹲伏状态。 */
export function installMovementPostureDriver(
  bot: mineflayer.Bot,
  movements: Movements,
  opts: Pick<BridgeOptions, 'posture' | 'sneakBlocked' | 'jumpMode'>,
): () => void {
  let wet = 0;
  let heldSneak = false;
  const inWater = (): boolean => Boolean((bot.entity as unknown as { isInWater?: boolean }).isInWater);
  const sync = (): void => {
    if (!bot.entity) return;
    const feet = typeof bot.blockAt === 'function' ? bot.blockAt(bot.entity.position) : null;
    const soaked = inWater() || (feet !== null && WATER_BLOCKS.has(feet.name));
    const effective = activeMovementPosture(bot) ?? opts.posture?.() ?? 'auto';
    recordEffectiveMovementPosture(bot, effective);
    movements.allowSprinting = (effective === 'auto' || effective === 'sprint') && wet === 0;
    movements.allowParkour = effective === 'sneak' || isParkourSuspended(bot) ? false : (opts.jumpMode?.() ?? 'gap') !== 'off';
    if (effective === 'sneak' && !soaked && !bodyInWater(bot) && !opts.sneakBlocked?.()) {
      if (typeof bot.setControlState === 'function') {
        bot.setControlState('sprint', false);
        bot.setControlState('sneak', true);
        heldSneak = true;
      }
    } else if (heldSneak) {
      if (typeof bot.setControlState === 'function') bot.setControlState('sneak', false);
      heldSneak = false;
    }
  };
  const onTick = (): void => {
    if (!bot.entity) return;
    const feet = typeof bot.blockAt === 'function' ? bot.blockAt(bot.entity.position) : null;
    const soaked = inWater() || (feet !== null && WATER_BLOCKS.has(feet.name));
    wet = soaked ? SPRINT_WET_TICKS : Math.max(0, wet - 1);
    sync();
  };
  bot.on('physicsTick', onTick);
  postureSyncByBot.set(bot, sync);
  const unregisterTravelSync = registerMovementPostureSync(bot, sync);
  return () => {
    unregisterTravelSync();
    if (postureSyncByBot.get(bot) === sync) postureSyncByBot.delete(bot);
    if (typeof bot.off === 'function') bot.off('physicsTick', onTick);
    else (bot as { removeListener?: (ev: string, fn: () => void) => void }).removeListener?.('physicsTick', onTick);
    if (heldSneak && typeof bot.setControlState === 'function') {
      bot.setControlState('sneak', false);
      heldSneak = false;
    }
    recordEffectiveMovementPosture(bot, null);
  };
}

/** prismarine-viewer 只用到 mineflayer() 这一个入口 */
interface ViewerModule {
  mineflayer(bot: mineflayer.Bot, opts: { port: number; firstPerson: boolean }): void;
}

/** 上游 viewer.close() 不返回 Promise，关闭后轮询端口是否可绑定，超时记录警告。 */
const VIEWER_RELEASE_MS = 3_000;
const VIEWER_RELEASE_POLL_MS = 50;

/** 端口可绑返回 true(探完即关) */
async function probePort(port: number): Promise<boolean> {
  const { createServer } = await import('node:net');
  return new Promise((resolve) => {
    const srv = createServer();
    srv.once('error', () => resolve(false));
    srv.listen(port, () => srv.close(() => resolve(true)));
  });
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * 每代连接登记监听端口、外部进程句柄等资源，失效时逆序关闭。
 * dispose 之后收到的注册立即执行 closer，回收异步启动迟到的资源。
 */
class ResourceBag {
  protected readonly closers: Array<{ name: string; close: () => Promise<void> | void }> = [];
  protected draining: Promise<void> | null = null;
  /** draining 在 dispose 的同步部分完成后赋值；此前由此标记阻止新资源登记。 */
  protected closed = false;

  constructor(protected readonly log: Logger) {}

  get disposed(): boolean {
    return this.closed;
  }

  register(name: string, close: () => Promise<void> | void): void {
    if (this.closed) {
      void this.run(name, close);
      return;
    }
    this.closers.push({ name, close });
  }

  dispose(): Promise<void> {
    if (this.draining !== null) return this.draining;
    this.closed = true;
    const items = this.closers.splice(0).reverse();
    this.draining = (async () => {
      for (const item of items) await this.run(item.name, item.close);
    })();
    return this.draining;
  }

  protected async run(name: string, close: () => Promise<void> | void): Promise<void> {
    try {
      await close();
    } catch (err) {
      this.log.warn(`${name} 关闭失败: ${(err as Error).message}`);
    }
  }
}

export class Bridge {
  protected readonly protection: BreakPermissions;
  protected serverProtection: BlockProtectionPort | null = null;
  private readonly observedPlaceDenials = new Map<string, { reply: ProtectReply; until: number }>();
  protected agentMana: { current: number; max: number } | null | undefined;
  protected _bot: mineflayer.Bot | null = null;
  /** An entity can exist before login/first spawn; it is not yet an operable body. */
  protected spawnedBot: mineflayer.Bot | null = null;
  protected protocolSpawned = false;
  protected loginConfirmation: 'plugin' | 'mc-auth-success' = 'plugin';
  protected serverLogin: ReturnType<typeof installServerLogin> | null = null;
  spawnHold: SpawnHold | null = null;
  protected started = false;
  protected stopped = false;
  protected reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private protocolProbe?: AbortController;
  protected reconnectAttempt = 0;
  // The public counter resets on activation. Do not reset backoff on a flapping connection.
  private recoveryFailures = 0;
  private readySince: number | null = null;
  protected lastError: Error | null = null;
  protected failure: string | null = null;
  /** 每次 connect 递增的连接世代；资源和迟到回调均据此判定归属。 */
  protected generation = 0;
  /** 已经作废的最高世代；世代单调作废，一代结束才有下一代。 */
  protected disposedThrough = -1;
  protected readonly bags = new Map<number, ResourceBag>();
  protected readonly disposing = new Set<Promise<void>>();
  protected viewer: {
    gen: number;
    url: string;
    kind: 'modern' | 'basic';
    dispose?: () => Promise<void>;
    resources?: import('./modern-viewer.ts').ModernViewerHandle['resources'];
    agentViews?: import('./viewer-agent-views.ts').AgentViewGallery;
    publishBuildings?: import('./modern-viewer.ts').ModernViewerHandle['publishBuildings'];
    showcaseBuilding?: import('./modern-viewer.ts').ModernViewerHandle['showcaseBuilding'];
  } | null = null;
  protected viewerStartup: { gen: number; phase: 'starting' | 'failed'; version: string; code: string | null; message: string | null } | null = null;
  protected _invSynced = false;
  protected _spawnPositionPending = true;
  protected scaffoldComplained = '';
  protected refusedStreak = 0;
  protected liveMovements: Movements | null = null;
  protected aclReplanTimer: ReturnType<typeof setTimeout> | null = null;
  private triggerProtectionBackoff: ((reply: ProtectReply) => void) | null = null;
  private deathRecovery: ReturnType<typeof installDeathLifecycle> | null = null;

  /**
   * 挖掘失败按格坐标记账；连续失败 DIG_BACKOFF_TRIES 次进入退避，
   * DIG_BACKOFF_MS 后过期。
   */
  protected digFails = new Map<string, { tries: number; lastAt: number; since: number | null; cell: Cell }>();

  protected createProtectionPort(_bot: mineflayer.Bot, _reply: (reply: ProtectReply) => void): BlockProtectionPort | null { return null; }
  protected attachServerProtocols(_bot: mineflayer.Bot, _generation: number): void {}
  protected viewerServerProtocol(): import('./viewer-extension.ts').ViewerServerProtocol | undefined { return undefined; }
  constructor(protected readonly opts: BridgeOptions) {
    this.protection = new BreakPermissions(opts.protectionFile ?? null, `${opts.host}:${opts.port}`);
  }

  /** 服务端明确拒绝破坏时记住真实挖掘格；没有可靠坐标就只记录事件，不乱猜。 */
  noteServerBreakDenied(reason: string): void {
    const bot = this._bot;
    if (!bot) return;
    const target = bot.targetDigBlock;
    const last = (bot as unknown as { cortiLastDigAttempt?: {
      at: number; x: number; y: number; z: number; type: number;
    } }).cortiLastDigAttempt;
    const p = target?.position ?? (last && Date.now() - last.at <= 5000 ? last : null);
    const type = target?.type ?? last?.type;
    if (!p || type === undefined) {
      this.opts.diag?.write({ lane: 'path', event: 'protection-unlocated',
        msg: `服务端拒绝破坏，但没读到这一刻的挖掘格：${reason}`, incident: true });
      return;
    }
    const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
    const dim = protectionWorld(bot);
    this.protection.noteDenied(dim, x, y, z, type);
    if (target?.position && typeof bot.stopDigging === 'function') bot.stopDigging();
    this.triggerProtectionBackoff?.({ action: 'break', status: 'deny', dimension: dim, x, y, z, reason });
    this.opts.diag?.write({ lane: 'path', event: 'protection-denied',
      msg: `服务端拒绝破坏 (${x}, ${y}, ${z})；寻路以后不再把这格列为可挖`,
      data: { cell: { x, y, z }, type, reason, protection: this.protection.status(dim) },
      incident: true, taskId: this.opts.taskId?.() ?? undefined });
  }

  /** 服务端明确拒绝放置时记录最近尝试格并触发退避重算。 */
  noteServerPlaceDenied(reason: string): void {
    const bot = this._bot;
    if (!bot) return;
    const dim = protectionWorld(bot);
    const lastPlace = (bot as unknown as { cortiLastPlaceAttempt?: { at: number; x: number; y: number; z: number } }).cortiLastPlaceAttempt;
    const pos = lastPlace && Date.now() - lastPlace.at <= 5000 ? lastPlace : bot.entity?.position;
    if (!pos) return;
    const x = Math.floor(pos.x), y = Math.floor(pos.y), z = Math.floor(pos.z);
    const reply: ProtectReply = { action: 'place', status: 'deny', dimension: dim, x, y, z, reason };
    const key = `${dim.replace(/^minecraft:/, '')}|${x},${y},${z}`;
    this.observedPlaceDenials.set(key, { reply, until: Date.now() + 300_000 });
    if (this.observedPlaceDenials.size > 1024) this.observedPlaceDenials.delete(this.observedPlaceDenials.keys().next().value!);
    this.triggerProtectionBackoff?.(reply);
    this.opts.diag?.write({ lane: 'path', event: 'protection-place-denied',
      msg: `服务端拒绝放置 (${x}, ${y}, ${z})；已缓存拒绝并触发保护退避`,
      data: { cell: { x, y, z }, reason },
      incident: true, taskId: this.opts.taskId?.() ?? undefined });
  }

  /** Cache exactly the denied action/cell. A late result cannot abort unrelated work. */
  noteServerActionDenied(reply: ProtectReply): boolean {
    const bot=this._bot;
    if (!bot || reply.status!=='deny' || reply.dimension.replace(/^minecraft:/,'')!==protectionWorld(bot).replace(/^minecraft:/,'')) return false;
    if (reply.action==='place') {
      const key=`${reply.dimension.replace(/^minecraft:/,'')}|${reply.x},${reply.y},${reply.z}`;
      this.observedPlaceDenials.set(key,{reply,until:Date.now()+300_000});
      if (this.observedPlaceDenials.size>1024) this.observedPlaceDenials.delete(this.observedPlaceDenials.keys().next().value!);
      return false;
    }
    const cell=bot.blockAt(new Vec3(reply.x,reply.y,reply.z),false);
    if (!cell || cell.name==='air' || cell.name==='cave_air' || cell.name==='void_air') return false;
    this.protection.noteDenied(protectionWorld(bot),reply.x,reply.y,reply.z,cell.type);
    const target=bot.targetDigBlock;
    const matches=!!target && target.position.x===reply.x && target.position.y===reply.y && target.position.z===reply.z;
    if (matches) bot.stopDigging();
    this.opts.diag?.write({lane:'path',event:'server-action-denied',incident:true,
      msg:`服务端拒绝 ${reply.action} (${reply.x}, ${reply.y}, ${reply.z})；保留原话并阻止同格重试`,
      data:{...reply,activeDig:matches},taskId:this.opts.taskId?.()??undefined});
    return matches;
  }

  protected observedPlaceDenial(dimension: string, cell: ProtectCell): ProtectReply | null {
    const key=`${dimension.replace(/^minecraft:/,'')}|${cell.x},${cell.y},${cell.z}`;
    const entry=this.observedPlaceDenials.get(key);
    if (entry && Date.now()<entry.until) return entry.reply;
    this.observedPlaceDenials.delete(key); return null;
  }

  /** 当前连接的 bot;未连接或重连中为 null。 */
  get bot(): mineflayer.Bot | null {
    return this.connected ? this._bot : null;
  }

  get agentManaState(): { current: number; max: number } | null | undefined {
    return this.agentMana;
  }

  /** 登录后收到窗口 0 的完整清单，且未被不完整容器窗覆盖。 */
  get invSynced(): boolean {
    const episode = (this._bot as { deathLifecycle?: import('./death-lifecycle.ts').DeathLifecycle } | null)?.deathLifecycle;
    return this._invSynced && (!episode || episode.inventorySynced === true)
      && (this._bot ? inventoryReadConfirmed(this._bot) : false);
  }

  /** Health/spawn can precede the authoritative position; neither is a spatial boundary. */
  get spawnPositionPending(): boolean { return this._spawnPositionPending; }

  /** Current connection spawned with finite feet in a loaded column. */
  protected get worldReady(): boolean {
    const bot = this._bot, position = bot?.entity?.position;
    if (this.stopped || !bot || !this.protocolSpawned || !position
      || ![position.x, position.y, position.z].every(Number.isFinite)) return false;
    try { return !!bot.world?.getColumnAt(position); } catch { return false; }
  }

  /** Session ownership only. A missing destination column must still block game actions and media. */
  retainsVoiceSession(bot: mineflayer.Bot): boolean {
    return !this.stopped && this._bot === bot && this.spawnedBot === bot
      && bot._client.state === 'play' && configurationTransportReady(bot._client)
      && (this.serverLogin?.ready() ?? true)
      && (this.loginConfirmation !== 'mc-auth-success' || this.serverLogin?.detail().authSuccessReceived === true);
  }

  get connected(): boolean {
    return this._bot !== null && this.spawnedBot === this._bot
      && configurationTransportReady(this._bot._client)
      && (this.serverLogin?.ready() ?? true)
      && (this.loginConfirmation !== 'mc-auth-success' || (this.worldReady
        && this.serverLogin?.detail().authSuccessReceived === true))
      && (this._bot as unknown as { entity?: unknown }).entity !== undefined;
  }

  get connectionState() {
    return { active: this.started, protocolState: this._bot?._client.state ?? 'closed',
      phase: this.stopped || !this.started ? 'stopped' : this.connected ? 'online'
        : this._bot ? 'connecting' : this.reconnectAttempt > 0 ? 'retrying' : 'connecting',
      failure: this.failure,
      spawnReceived: this.protocolSpawned, worldReady: this.worldReady, ready: this.connected, reconnects: this.reconnectAttempt,
      serverLogin: this.serverLogin?.detail() ?? { stage: 'disabled', attempted: false, reason: null, authSuccessReceived: false } };
  }

  /** 连接生命周期已启用；不要求当前已经完成登录。 */
  get active(): boolean {
    return this.started;
  }

  get reconnects(): number {
    return this.reconnectAttempt;
  }

  get viewerKind(): 'modern' | 'basic' | null {
    return this.viewer?.gen === this.generation ? this.viewer.kind : null;
  }

  get viewerUrl(): string | null {
    return this.viewer !== null && this.viewer.gen === this.generation ? this.viewer.url : null;
  }

  /** Operator metadata only. A connected game is independent of viewer startup. */
  get viewerState() {
    const version = this._bot?.version ?? null;
    if (this.opts.viewerPort <= 0) return { phase: 'disabled', version, code: null, message: '网页画面未启用。' };
    if (!this.connected) return { phase: 'waiting', version, code: null, message: null };
    if (this.viewerUrl) return { phase: 'ready', version, code: null,
      message:this.viewer?.resources?.mode==='compatible'?'已连接并使用兼容画面，部分新素材可稍后补全。':null,
      resources:this.viewer?.resources??null };
    if (this.viewerStartup?.gen === this.generation) {
      const { gen, ...state } = this.viewerStartup; return state;
    }
    return { phase: 'waiting', version, code: null, message: null };
  }

  get agentViews(): import('./viewer-agent-views.ts').AgentViewGallery | undefined {
    return this.viewer?.gen === this.generation ? this.viewer.agentViews : undefined;
  }

  publishViewerBuildings(buildings?: readonly import('./visual-godview.ts').GodViewBuildingEntry[]): void {
    if (this.viewer?.gen === this.generation) this.viewer.publishBuildings?.(buildings);
  }

  showcaseViewerBuilding(event: import('./visual-godview.ts').GodViewShowcaseEvent): void {
    if (this.viewer?.gen === this.generation) this.viewer.showcaseBuilding?.(event);
  }

  viewerResources() {
    return {...this.viewerState,directory:this.opts.viewerAssetsDir||null,
      repair:{guide:'https://github.com/jcs130/mc-visual-console/blob/main/docs/vanilla-viewer-resources.md',
        meaning:'The game stays connected. Missing prebuilt materials use a compatible picture with the actual registry; exact resources are optional improvements. Missing icons do not block the world.',
        retry:'mc_connection action:viewer-retry (same body, no reconnect or replay)'}};
  }

  /** Only restart a failed presentation server, never the Minecraft connection or its actions. */
  retryViewer() {
    const bot=this._bot;
    if(!this.connected||!bot?.entity)throw Error('Connect and authenticate the existing body before retrying its viewer.');
    if(this.viewerStartup?.gen===this.generation&&this.viewerStartup.phase==='starting')return this.viewerResources();
    const active=this.viewer;
    if(active?.gen===this.generation&&active.resources?.mode==='compatible'&&active.dispose){
      const gen=this.generation;
      this.viewer=null;
      const restarting={gen,phase:'starting' as const,version:bot.version,code:null,message:null};
      this.viewerStartup=restarting;
      void active.dispose().then(()=>{
        if(this.stopped||this._bot!==bot||this.generation!==gen||this.viewerStartup!==restarting)return;
        this.viewerStartup=null;this.startViewer(bot,gen);
      }).catch(()=>{
        if(this.viewerStartup!==restarting)return;
        this.viewerStartup={gen,phase:'failed',version:bot.version,code:'VIEWER_START_FAILED',message:'游戏仍在线，画面重试暂未完成，可稍后再试。'};
      });
      return this.viewerResources();
    }
    this.startViewer(bot,this.generation);
    return this.viewerResources();
  }

  /** 已作废代次使用关闭状态的 ResourceBag，迟到资源登记时立即关闭。 */
  protected bagFor(gen: number): ResourceBag {
    const existing = this.bags.get(gen);
    if (existing) return existing;
    const bag = new ResourceBag(this.opts.log);
    this.bags.set(gen, bag);
    if (gen <= this.disposedThrough) void this.disposeGeneration(gen);
    return bag;
  }

  /** 逆序关闭资源；返回值只等待调用时已登记的资源。 */
  protected disposeGeneration(gen: number): Promise<void> {
    const bag = this.bags.get(gen);
    this.disposedThrough = Math.max(this.disposedThrough, gen);
    if (!bag) return Promise.resolve();
    this.bags.delete(gen);
    const done = bag.dispose().finally(() => void this.disposing.delete(done));
    this.disposing.add(done);
    return done;
  }

  /** 等所有在途回收落地:端口释放必须排在新一代绑定之前 */
  protected async settleDisposals(): Promise<void> {
    while (this.disposing.size > 0) await Promise.allSettled([...this.disposing]);
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.stopped = false;
    this.failure = null;
    this.connect();
  }

  async stop(): Promise<void> {
    this.started = false;
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.aclReplanTimer) {
      clearTimeout(this.aclReplanTimer);
      this.aclReplanTimer = null;
    }
    const bot = this._bot;
    this._bot = null;
    this.spawnedBot = null;
    this.protocolSpawned = false;
    this.agentMana = undefined;
    this._invSynced = false;
    this.liveMovements = null;
    this.digFails.clear();
    this.reconnectAttempt = 0;
    this.recoveryFailures = 0;
    this.readySince = null;
    this.refusedStreak = 0;
    this.viewer = null;
    this.lastError = null;
    this.failure = null;
    this.serverLogin?.stop();
    if (bot) endMinecraftBot(bot, 'bridge-stop');
    this.disposedThrough = Math.max(this.disposedThrough, this.generation);
    for (const gen of [...this.bags.keys()].sort((a, b) => b - a)) {
      await this.disposeGeneration(gen);
    }
    await this.settleDisposals();
  }

  /**
   * 服务器进入 running 时取消退避并立即重连；已连接或正在连接时不操作。
   */
  reconnectNow(reason: string): void {
    if (!this.started || this.stopped || this.opts.shuttingDown?.() || this._bot !== null || this.protocolProbe) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.refusedStreak = 0;
    this.opts.log.info(`minecraft 立刻重连: ${reason}`);
    this.connect();
  }

  protected connect(): void {
    if (this.stopped || this.opts.shuttingDown?.()) return;
    if (this.aclReplanTimer) {
      clearTimeout(this.aclReplanTimer);
      this.aclReplanTimer = null;
    }
    this.serverLogin?.stop();
    this.serverLogin = null;
    this.protection.beginConnection();
    const { host, port, username, version, log } = this.opts;
    this.lastError = null;
    const gen = ++this.generation;
    for (const old of [...this.bags.keys()]) {
      if (old < gen) void this.disposeGeneration(old);
    }
    this.bagFor(gen);
    log.info(`minecraft 连接 ${host}:${port} as ${username} (${version})`);
    // 蓝图注册表按实际连接的版本走:写死 1.20.6 的话,1.21 上会拿旧表认方块状态与默认属性
    const requested = protocolVersion(version) || 'auto';
    if (requested !== 'auto' && setBlueprintMcVersion(requested)) {
      log.info(`蓝图注册表版本已跟随连接版本:${version}(原默认 ${DEFAULT_BLUEPRINT_MC_VERSION})`);
    }
    const handshakeHost = this.opts.fakeHost || (isIP(host) === 0 && host !== 'localhost' && host !== '127.0.0.1' && host !== '::1' ? host : undefined);
    const publicDns = this.opts.publicDnsFallback !== false && isIP(host) === 0 && host !== 'localhost' && host !== '127.0.0.1' && host !== '::1' && !host.endsWith('.localhost');
    const skipProtocolProbe = skipsAutoProtocolProbe(host);
    const botOptions = (stack: JavaProtocolStack): mineflayer.BotOptions => {
      const fakeHost = stack.endpoint?.fakeHost ?? handshakeHost;
      return {
        host: stack.endpoint?.host ?? host,
        port: stack.endpoint?.port ?? port,
        username, version: stack.minecraftVersion === 'auto' ? undefined : stack.minecraftVersion,
        ...(fakeHost ? { fakeHost } : {}),
        ...(publicDns && !stack.endpoint ? { connect: makePublicDnsConnect(host, port, handshakeHost, { pinnedAddresses: this.opts.connectAddresses, dohResolvers: this.opts.dohResolvers, connectTimeoutMs: this.opts.connectTimeoutMs, log: this.opts.log,
          current: () => !this.stopped && this.generation === gen && !this.opts.shuttingDown?.(),
        }) } : {}),
        ...(this.opts.authentication?.botOptions() ?? { auth: 'offline' as const }),
        checkTimeoutInterval: this.opts.keepAliveTimeoutMs ?? 60_000,
        ...(this.opts.viewDistance !== undefined ? { viewDistance: this.opts.viewDistance } : {}),
        chat: 'enabled',
        logErrors: false, respawn: false,
      };
    };
    const beginCreatedBot = (stack: JavaProtocolStack): void => {
      let bot: mineflayer.Bot;
      try {
        bot = stack.mineflayer.createBot(botOptions(stack));
      } catch (err) {
        this.failure = errorFailure(err instanceof Error ? err : new Error(String(err)));
        log.warn(`createBot 失败: ${this.failure}`);
        this.scheduleReconnect(this.failure);
        return;
      }
      if (stack.experimental) {
        log.info('minecraft 使用实验性 26.2 协议栈（非正式官方支持）');
      }
      log.info('minecraft Java 协议已选择', { requestedVersion: requested, connectionVersion: stack.minecraftVersion,
        protocol: stack.protocol ?? null, stack: stack.kind, endpointSource: stack.endpoint?.source ?? null, generation: gen });
      attachCreatedBot(bot);
    };
    const attachCreatedBot = (bot: mineflayer.Bot): void => {
    this._bot = bot;
    // Per-connection subsystems (readiness, world-identity, death/respawn, viewer, etc.)
    // legitimately attach >10 listeners to bot and bot._client, each disposed via bagFor(gen).
    const minListeners = 48;
    if (typeof bot.setMaxListeners === 'function'
      && (typeof bot.getMaxListeners !== 'function' || bot.getMaxListeners() < minListeners)) {
      bot.setMaxListeners(minListeners);
    }
    const clientEmitter = bot._client as unknown as { setMaxListeners?: (n: number) => void; getMaxListeners?: () => number } | undefined;
    if (typeof clientEmitter?.setMaxListeners === 'function'
      && (typeof clientEmitter.getMaxListeners !== 'function' || clientEmitter.getMaxListeners() < minListeners)) {
      clientEmitter.setMaxListeners(minListeners);
    }
    this.bagFor(gen).register('packet-trace', installPacketTrace(bot._client as never));
    this.bagFor(gen).register('server-screens', installServerScreens(bot as never));
    let activate = () => {};
    this.bagFor(gen).register('native-body-readiness', installNativeBodyReadiness(bot, (event, state) => {
      this.opts.diag?.write({ lane: 'world', event: `native-body-${event}`,
        msg: `原生身体边界 ${state.boundary}: ${state.phase}`,
        data: { connectionGeneration: gen, protocolState: bot._client.state, ...state } });
    }).dispose);
    this.bagFor(gen).register('world-identity', installWorldIdentity(bot));
    this._spawnPositionPending = true;
    this.deathRecovery = installDeathLifecycle(bot, this.opts.deathRespawnDelayMs,
      () => !this.stopped && this._bot === bot && this.generation === gen && !this.opts.shuttingDown?.(),
      () => this.serverLogin?.ready() ?? false);
    this.bagFor(gen).register('death-recovery', this.deathRecovery.dispose);
    this.bagFor(gen).register('respawn-watchdog', installRespawnWatchdog(bot as never, { onDiagnosis: (diag, final) => {
      this.opts.diag?.write({ lane: 'world', event: final ? 'respawn-stuck' : 'respawn-check',
        msg: `重生后身体${final ? '仍未恢复' : '未就绪'}: ${diag.phase}; 修复 ${diag.repairs.join(',') || '无'}`, data: { connectionGeneration: gen, ...diag } });
      this.opts.log.warn(`respawn ${final ? 'stuck' : 'check'}: ${JSON.stringify(diag)}`);
      if (final && this._bot === bot && this.generation === gen && !this.stopped) this.opts.onAlarm?.(
        `重生后身体仍未恢复(物理未更新;存活=${diag.isAlive},生命=${diag.health},区块已载入=${diag.chunkLoaded},服务端界面=${diag.serverWindow ?? '无'})。已按原版客户端做过一次重生/加载确认；不要反复发命令或断线，等待操作者处理。`);
    } }));
    this.bagFor(gen).register('configuration-phase-guard', installConfigurationPhaseGuard(bot));
    this.bagFor(gen).register('player-loaded-ack', installPlayerLoadedAck(bot as never));
    this.bagFor(gen).register('runtime-registry', installRuntimeRegistry(bot as never));
    bot._client.on('session', session => {
      if (this._bot === bot && this.generation === gen && !this.stopped) this.opts.authentication?.acceptProtocolSession(session);
    });
    bot.once('inject_allowed', () => {
      if (this._bot !== bot || this.generation !== gen || this.stopped) return;
      setBlueprintMcVersion(bot.version);
      // The built-in plugin loader runs first on inject_allowed. Register after
      // physics applies the position, not on forcedMove (delayed 1.5s after death).
      bot._client.on('position', () => {
        if (this._bot !== bot || this.generation !== gen || this.stopped) return;
        // Authentication can finish between the proxy's configuration round
        // and its first PLAY position. Retry only when the public bot is usable;
        // otherwise World.onSpawn sees null and never installs its listeners.
        activate();
        if (!this._spawnPositionPending) return;
        const p = bot.entity?.position;
        if (!p || ![p.x, p.y, p.z].every(Number.isFinite)) return;
        this._spawnPositionPending = false;
        if (this.spawnedBot === bot) this.opts.onSpawnPosition?.({ x: p.x, y: p.y, z: p.z,
          dimension: String(bot.game?.dimension ?? 'overworld') });
      });
    });
    const syncClientChatEnabled = () => {
      if (this.stopped || this._bot !== bot || this.generation !== gen) return;
      if (bot._client?.state !== 'play') return;
      try {
        (bot as { setSettings?: (opts: Record<string, unknown>) => void }).setSettings?.({ chat: 'enabled' });
      } catch {
        // ignore if client settings packet cannot be sent during transition
      }
    };
    bot.on('respawn', () => {
      if (this._bot === bot && this.generation === gen && !this.stopped) {
        this._spawnPositionPending = true;
        syncClientChatEnabled();
      }
    });
    // Authentication may finish after the user stopped a pending connection.
    bot._client.on('connect', () => {
      if (this.stopped || this._bot !== bot || this.generation !== gen) bot._client.end('Connection cancelled');
    });
    this.spawnedBot = null;
    this.protocolSpawned = false;
    this.opts.onBotCreated?.(bot);
    this.bagFor(gen).register('breathing-readings', installBreathingReadings(bot));
    this.bagFor(gen).register('server-recipe-book', installServerRecipeBook(bot));
    this.bagFor(gen).register('window-title-unwrap', installWindowTitleUnwrap(bot));
    this.bagFor(gen).register('server-display', installServerDisplay(bot).stop);
    this.bagFor(gen).register('orphan-windows', installOrphanWindowClose(bot));
    const spawnHold = installSpawnMovementHold(bot);
    this.spawnHold = spawnHold;
    this.bagFor(gen).register('spawn-hold', () => {
      spawnHold.dispose();
      if (this.spawnHold === spawnHold) this.spawnHold = null;
    });
    const confirmation = this.opts.loginConfirmation?.() ?? 'plugin';
    this.loginConfirmation = confirmation;
    const persistent = this.opts.reconnectMode === 'persistent' && this.opts.autoReconnect !== false;
    let loginRejected = false;
    let limboDeathPending = false;
    let strictRetryTimer: ReturnType<typeof setTimeout> | null = null;
    const clearStrictRetryTimer = (): void => {
      if (strictRetryTimer !== null) {
        clearTimeout(strictRetryTimer);
        strictRetryTimer = null;
      }
    };
    const armStrictReconnect = (delayMs: number, reasonText: string): void => {
      if (strictRetryTimer !== null) return;
      strictRetryTimer = setTimeout(() => {
        strictRetryTimer = null;
        if (this.stopped || this.opts.shuttingDown?.() || this._bot !== bot || this.generation !== gen ||
          this.spawnedBot === bot || (login.ready() && !(persistent && confirmation === 'mc-auth-success'))) return;
        log.warn(`minecraft 严格登录等待超时(${Math.round(delayMs / 1000)}s)，主动断开重连: ${reasonText}`);
        endMinecraftBot(bot, reasonText);
      }, delayMs);
      strictRetryTimer.unref?.();
    };
    const onPreAuthDeath = (): void => {
      if (this.stopped || this._bot !== bot || this.generation !== gen || this.spawnedBot === bot ||
        (login.ready() && !(persistent && confirmation === 'mc-auth-success')) || limboDeathPending) return;
      // Dying in a proxy auth limbo void before real world spawn means backend transfer stalled;
      // give a short grace window for late MC_AUTH_SUCCESS, then reconnect cleanly.
      // Repeated death packets must not keep extending the same grace period.
      limboDeathPending = persistent;
      clearStrictRetryTimer();
      armStrictReconnect(LIMBO_DEATH_RECONNECT_MS, '登录大厅异常坠亡未进入世界，将自动重连');
    };
    bot.on('death', onPreAuthDeath);
    this.bagFor(gen).register('strict-auth-retry-grace', () => {
      clearStrictRetryTimer();
      bot.off('death', onPreAuthDeath);
    });
    const login = installServerLogin(bot, { server: `${host}:${port}`, username,
      configFile: this.opts.loginConfigFile?.(), confirmation,
      report: status => {
        if (this.stopped || this._bot !== bot || this.generation !== gen) return;
        log.info(`minecraft authentication ${status.status}`, { username, server: `${host}:${port}`, reason: status.reason });
        // Socket end can race the queued blocked-login handler below.
        if (status.status === 'blocked' || status.reason === 'server-rejected') loginRejected = true;
        if (status.status === 'confirmed') {
          limboDeathPending = false;
          clearStrictRetryTimer();
          activate();
          if (persistent && confirmation === 'mc-auth-success' && this.spawnedBot !== bot) {
            armStrictReconnect(STRICT_AUTH_RETRY_GRACE_MS, '登录成功但未进入世界，将自动重连');
          }
        }
        if (status.status === 'required') {
          this.opts.onAlarm?.('服务器系统回执要求重新登录：网络连接保留，但当前操作授权未就绪。旧在线状态已经失效；保留目标，等待新的授权确认，不重复提交未生效的动作。');
        }
        // Strict attempts retain this connection for late success without password replay,
        // bounded by a hard grace timer so proxy limbo stalls still auto-recover.
        if (status.status === 'retrying' && confirmation === 'mc-auth-success') {
          armStrictReconnect(STRICT_AUTH_RETRY_GRACE_MS, `${serverLoginFailureText(status.reason) ?? '服务器登录未就绪'}（滞留超时），将自动重连`);
          return;
        }
        if (status.status === 'blocked' || status.status === 'retrying') queueMicrotask(() => {
          if (this.stopped || this.opts.shuttingDown?.() || this._bot !== bot || this.generation !== gen) return;
          clearStrictRetryTimer();
          if (status.status === 'blocked') {
            // An explicit rejection, 2FA or invalid local configuration needs
            // attention; do not resubmit that credential on every reconnect.
            this.stopped = true;
            endMinecraftBot(bot, '服务器登录未通过，请检查账号配置后明确重连');
          } else {
            // No authoritative confirmation arrived. This is a transient
            // connection attempt, so onGone retains normal retry/backoff.
            endMinecraftBot(bot, `${serverLoginFailureText(status.reason) ?? '服务器登录未就绪'}，将自动重连`);
          }
        });
      } });
    this.serverLogin = login;
    this.bagFor(gen).register('server-login', login.stop);
    this.bagFor(gen).register('flight-abilities', watchFlightAbilities(bot));
    this.attachServerProtocols(bot, gen);
    const protectionBackoff = new NearbyProtectionBackoff();
    let releaseProtectionWalk: (() => void) | null = null;
    type HeldPathAction = { action: ProtectAction; cell: ProtectCell; dimension: string; key: string; querying: boolean };
    let heldPathAction: HeldPathAction | null = null;
    const scheduleProtectionReplan = (): void => {
      if (this.aclReplanTimer) return;
      this.aclReplanTimer = setTimeout(() => {
        this.aclReplanTimer = null;
        if (this._bot === bot && this.liveMovements) bot.pathfinder.setMovements(this.liveMovements);
      }, 75);
    };
    this.triggerProtectionBackoff = (reply: ProtectReply): void => {
      if (this._bot !== bot || this.generation !== gen) return;
      if (protectionBackoff.note(reply, bot.entity?.position) && !releaseProtectionWalk) {
        releaseProtectionWalk = walkOnlyPath(bot);
        this.opts.diag?.write({ lane: 'path', event: 'protection-walk',
          msg: '附近多个方块的破坏/放置权限被拒，60 秒内只沿现有通路寻路',
          data: { position: bot.entity?.position, reason: reply.reason }, incident: true });
      }
      if (!bot.pathfinder?.isMining?.() && !bot.pathfinder?.isBuilding?.()) {
        scheduleProtectionReplan();
      }
    };
    this.bagFor(gen).register('protection-backoff-clear', () => {
      this.triggerProtectionBackoff = null;
    });
    const queryHeldAction = (): void => {
      if (this.opts.protectionPreflight?.() !== true) {
        if (heldPathAction) { heldPathAction = null; scheduleProtectionReplan(); }
        return;
      }
      const gate = heldPathAction;
      const protect = this.serverProtection;
      if (!gate || gate.querying || !protect || this._bot !== bot) return;
      const pos = bot.entity?.position;
      const distance = pos ? Math.hypot(pos.x - gate.cell.x, pos.y - gate.cell.y, pos.z - gate.cell.z) : Infinity;
      // 服务端只接受 16 格内的查询；远处节点绝不能试探性地得到 unknown 后触发重算。
      // 路径已截到改块动作之前；沿这个前缀靠近，不改变整条路线的移动规则。
      if (distance > 15) return;
      gate.querying = true;
      void protect.check(gate.action, gate.dimension, gate.cell).then(() => {
        if (heldPathAction === gate) {
          heldPathAction = null;
          scheduleProtectionReplan();
        }
      }).catch((error) => {
        if (heldPathAction !== gate) return;
        heldPathAction = null;
        this.opts.diag?.write({ lane: 'path', event: 'protection-check-error',
          msg: `寻路保护预检失败:${String(error)}`, incident: true });
        scheduleProtectionReplan();
      });
    };
    bot.on('physicsTick', () => {
      if (heldPathAction) queryHeldAction();
      if (!releaseProtectionWalk || protectionBackoff.active(bot.entity?.position,
        protectionWorld(bot))) return;
      releaseProtectionWalk();
      releaseProtectionWalk = null;
      if (this._bot === bot && this.liveMovements) bot.pathfinder.setMovements(this.liveMovements);
      this.opts.diag?.write({ lane: 'path', event: 'protection-walk-end',
        msg: '离开保护密集区域或退避到期，恢复普通寻路规则' });
    });
    this.serverProtection = this.createProtectionPort(bot, (reply) => {
        if (this._bot !== bot || !this.liveMovements
          || reply.dimension.replace(/^minecraft:/, '') !== protectionWorld(bot).replace(/^minecraft:/, '')) return;
        const resolvedHeldPath = heldPathAction && heldPathAction.key ===
          `${reply.action}|${reply.dimension.replace(/^minecraft:/, '')}|${reply.x},${reply.y},${reply.z}`;
        if (resolvedHeldPath) {
          heldPathAction = null;
          scheduleProtectionReplan();
        }
        if (reply.status === 'allow_likely') return;
        this.opts.diag?.write({ lane: 'path', event: 'agentfriend-protect',
          msg: `服务端保护预检 ${reply.status}: ${reply.action} (${reply.x}, ${reply.y}, ${reply.z}) ${reply.reason}`,
          data: reply.status === 'deny' ? { action: reply.action, status: reply.status, cell: [reply.x, reply.y, reply.z] }
            : { action: reply.action, status: reply.status, cell: [reply.x, reply.y, reply.z], reason: reply.reason },
          ...(reply.status === 'deny' ? { incident: true } : {}) });
        if (protectionBackoff.note(reply, bot.entity?.position) && !releaseProtectionWalk) {
          releaseProtectionWalk = walkOnlyPath(bot);
          this.opts.diag?.write({ lane: 'path', event: 'protection-walk',
            msg: '附近多个方块的破坏权限被拒或暂无法确认，60 秒内只沿现有通路寻路',
            data: { position: bot.entity?.position, reason: reply.reason }, incident: true });
        }
        // 实际 dig/place 的 fresh 预检被拒时，包装器会拒绝操作，上游随即以
        // dig_error/place_error 自己重算。这里再 reset 一次会撞上 equip 窗口的挖掘闩锁。
        if (!resolvedHeldPath && !bot.pathfinder?.isMining?.() && !bot.pathfinder?.isBuilding?.()) {
          scheduleProtectionReplan();
        }
      });
    if (this.serverProtection) this.opts.diag?.write({
      lane: 'path', event: 'agentfriend-protect-ready',
      msg: '方块保护回执已接入；默认仅在操作未生效后查询',
    });
    (bot as mineflayer.Bot & { cortiProtectionPreflight?: () => boolean }).cortiProtectionPreflight =
      () => this.opts.protectionPreflight?.() === true;
    const serverCheck=this.serverProtection ? protectionCheck(this.serverProtection, () => protectionWorld(bot),
      () => this.opts.protectionPreflight?.() === true) : null;
    const regionCheck=serverCheck?protectInDeclaredRegions(serverCheck,
      cell=>this.opts.protectedRegion?.(protectionWorld(bot),cell)??null,
      (reply,region,action,cell)=>{
        if(reply.status==='allow_likely')return;
        this.opts.diag?.write({lane:'path',event:'protected-region-check',incident:reply.status==='deny',
          msg:`${region} 内 ${action} (${cell.x}, ${cell.y}, ${cell.z}) 发包前查询：${reply.status} ${reply.reason}`,taskId:this.opts.taskId?.()??undefined});
      }):null;
    (bot as mineflayer.Bot & { cortiProtectCheck?: ReturnType<typeof protectionCheck> })
      .cortiProtectCheck = async (action,cell,phase) => {
        const denied=action==='place'?this.observedPlaceDenial(protectionWorld(bot),cell):null;
        if(denied)return denied;
        return regionCheck?regionCheck(action,cell,phase):null;
      };
    (bot as mineflayer.Bot & { cortiBreakVerdict?: (block: { position: { x: number; y: number; z: number }; type: number }) =>
      'allowed' | 'protected' | 'unknown' }).cortiBreakVerdict = (block) =>
      this.serverProtection?.verdict('break', protectionWorld(bot), block.position) === 'deny'
        ? 'protected'
        : this.protection.verdict(protectionWorld(bot), block.position.x, block.position.y, block.position.z, block.type);
    this._invSynced = false;
    // 包里地图的整张画面服务端只在登录后第一刻推一次,早于 spawn;挂在 spawn 上就只剩增量
    trackMaps(bot);
    trackDamageSources(bot);
    /** 修补须通过插件注入，等待 Mineflayer 的 inject_allowed。 */
    bot.loadPlugin((b) => installMineflayerFixes(b, log, this.opts.diag, this.opts.showTempo));
    bot.loadPlugin(installMountedLook);
    bot.loadPlugin(installOffsetShapes);
    bot.loadPlugin(pathfinder);
    if (this.serverProtection) {
      const protect = this.serverProtection;
      const clearHeldRoute = (): void => {
        heldPathAction = null;
      };
      bot.on('goal_updated', clearHeldRoute);
      bot.on('goal_reached', clearHeldRoute);
      bot.on('path_stop', clearHeldRoute);
      bot.on('path_update', (result) => {
        if (this._bot !== bot) return;
        if (this.opts.protectionPreflight?.() !== true) { heldPathAction = null; return; }
        const dimension = protectionWorld(bot);
        const gate = holdUnverifiedPathAction(result, bot.entity.position,
          (action, cell): ProtectStatus | null => protect.verdict(action, dimension, cell));
        if (!gate) return;
        const key = `${gate.action}|${dimension.replace(/^minecraft:/, '')}|${gate.cell.x},${gate.cell.y},${gate.cell.z}`;
        const candidate: HeldPathAction = { action: gate.action, cell: gate.cell, dimension, key, querying: false };
        const selected = selectHeldPathAction(heldPathAction, candidate);
        // The new path is already truncated at its first unverified action.
        // Finish the current query before allowing another path update to queue a different cell.
        if (selected !== candidate && selected.key !== key) return;
        if (gate.status !== null) {
          heldPathAction = null;
          scheduleProtectionReplan();
          return;
        }
        if (selected === candidate) {
          heldPathAction = candidate;
          this.opts.diag?.write({ lane: 'path', event: 'protection-path-hold',
            msg: `寻路将改动 (${gate.cell.x}, ${gate.cell.y}, ${gate.cell.z})，先等服务端 ${gate.action} 权限回执`,
            data: { action: gate.action, cell: gate.cell, safePrefix: gate.safePrefix },
          });
        }
        const distance = bot.entity.position.distanceTo(new Vec3(gate.cell.x, gate.cell.y, gate.cell.z));
        if (distance > 15) {
          if (selected === candidate) {
            this.opts.diag?.write({ lane: 'path', event: 'protection-distant-walk',
              msg: `前方 ${Math.round(distance)} 格才需改方块；先走现有通路，接近后再预检`,
              data: { action: gate.action, cell: gate.cell, safePrefix: gate.safePrefix },
            });
          }
        } else {
          queryHeldAction();
        }
      });
    }
    installPathfinderPerf(log);
    (bot._client as unknown as { on(ev: string, cb: (pkt: { windowId: number }) => void): void }).on(
      'window_items',
      (pkt) => {
        if (this._bot === bot && this.generation === gen && pkt.windowId === 0) this._invSynced = true;
      },
    );
    bot._client.on('custom_payload', (packet: { channel?: unknown; data?: unknown }) => {
      const expectedChannel = this.opts.protectionChannel || BREAK_ACL_CHANNEL;
      if (packet.channel !== expectedChannel) return;
      if (this._bot !== bot || this.generation !== gen) return;
      const result = this.protection.applyPacket(packet.channel, packet.data);
      this.opts.diag?.write({ lane: 'path', event: result ? 'protection-acl' : 'protection-acl-invalid',
        msg: result ? `收到了服务端方块保护清单 (${result})` : '服务端方块保护清单格式不符，未应用',
        data: { channel: packet.channel, result }, ...(result ? {} : { incident: true }) });
      // 一批区块加载只触发一次重算；相同 revision 续租不打断路线。
      if (result === 'changed' && this.liveMovements && !this.aclReplanTimer) {
        this.aclReplanTimer = setTimeout(() => {
          this.aclReplanTimer = null;
          if (this._bot === bot && this.generation === gen && this.liveMovements) {
            bot.pathfinder.setMovements(this.liveMovements);
          }
        }, 75);
      }
    });

    activate = () => {
      if (this.stopped || this._bot !== bot || this.generation !== gen || this.spawnedBot === bot
        || !this.protocolSpawned || !login.ready() || !configurationTransportReady(bot._client)
        || bot.entity === undefined || (confirmation === 'mc-auth-success' && !this.worldReady)) return;
      setBlueprintMcVersion(bot.version);
      clearStrictRetryTimer();
      this.spawnedBot = bot;
      this.readySince = Date.now();
      this.failure = null;
      this.lastError = null;
      this.reconnectAttempt = 0;
      this.refusedStreak = 0;
      this.installSpawnGear(bot, gen);
      // Only activate() runs after both server authentication and world spawn.
      try {
        this.opts.onServerReady?.(bot, this.opts.autoReconnect !== false && !this.opts.shuttingDown?.());
      } catch (error) {
        log.warn('Minecraft server-ready hook failed: ' + String(error));
      }
      declareDecodedChannels(bot._client,[this.opts.protectionChannel || BREAK_ACL_CHANNEL]);
      this.opts.onSpawn();
    };
    if (confirmation === 'mc-auth-success') {
      const onChunk = () => activate();
      bot.on('chunkColumnLoad', onChunk);
      this.bagFor(gen).register('login-world-readiness', () => { bot.off('chunkColumnLoad', onChunk); });
    }
    bot.on('spawn', () => {
      if (this.stopped || this._bot !== bot || this.generation !== gen) return;
      const wasReady = this.spawnedBot === bot;
      this.protocolSpawned = true;
      syncClientChatEnabled();
      activate();
      if (persistent && confirmation === 'mc-auth-success' && login.status().stage === 'disabled') {
        // A session-only login has no credential timer to detect a stalled limbo.
        armStrictReconnect(STRICT_AUTH_RETRY_GRACE_MS, '登录大厅等待授权超时，未进入世界，将自动重连');
      }
      if (wasReady && login.ready()) this.opts.onRespawn?.();
    });

    const onGone = (reason: string) => {
      if (this._bot !== bot || this.generation !== gen) return;
      this.failure = reason;
      login.stop();
      this._bot = null;
      this.spawnedBot = null;
      this.protocolSpawned = false;
      this.agentMana = undefined;
      this._invSynced = false;
      this.viewer = null;
      void this.disposeGeneration(gen);
      this.liveMovements = null;
      this.digFails.clear();
      this.serverProtection = null;
      heldPathAction = null;
      releaseProtectionWalk?.();
      releaseProtectionWalk = null;
      if (persistent && loginRejected) this.stopped = true;
      const attempt = this.reconnectAttempt;
      const willReconnect = this.scheduleReconnect(reason);
      this.opts.onDisconnect(reason, willReconnect, attempt);
    };
    bot.once('end', (reason) => {
      const end = String(reason);
      onGone(errorFailure(persistent && accessRejected(end) ? null : this.lastError, end));
    });
    bot.once('kicked', (reason) => onGone(kickFailure(reason)));
    bot.on('error', (err) => {
      if (this.stopped || this._bot !== bot || this.generation !== gen) return;
      this.lastError = err;
      this.failure = errorFailure(err);
      this.opts.authentication?.failPending();
      log.warn(`minecraft 连接错误: ${this.failure}`, { error: err.stack ?? err.message });
      this.noteConnectError(err);
    });
    };

    if (requested === 'auto' && !skipProtocolProbe) {
      const probe = new AbortController();
      this.protocolProbe = probe;
      this.bagFor(gen).register('protocol-status-probe', () => probe.abort());
      void resolveJavaProtocolStack({
        requestedVersion: requested,
        host,
        port,
        handshakeHost,
        publicDnsFallback: publicDns,
        pinnedAddresses: this.opts.connectAddresses,
        dohResolvers: this.opts.dohResolvers,
        connectTimeoutMs: this.opts.connectTimeoutMs,
        signal: probe.signal,
      }).then((stack) => {
        if (this.stopped || this.generation !== gen || this.opts.shuttingDown?.()) return;
        beginCreatedBot(stack);
      }).catch((err: unknown) => {
        if (this.stopped || this.generation !== gen) return;
        this.failure = errorFailure(err instanceof Error ? err : new Error(String(err)));
        log.warn(`协议栈解析失败: ${this.failure}`);
        if (err instanceof UnsupportedJavaProtocolError) {
          this.stopped = true;
          void this.disposeGeneration(gen);
          this.opts.onDisconnect(this.failure, false, this.reconnectAttempt);
          return;
        }
        this.scheduleReconnect(this.failure);
      }).finally(() => {
        if (this.protocolProbe === probe) this.protocolProbe = undefined;
      });
      return;
    }
    beginCreatedBot(pinnedJavaProtocolStack(requested));
  }

  /** 连续 ECONNREFUSED 达到阈值时告警，并延长重连间隔。其他错误重置计数。 */
  protected noteConnectError(err: Error): void {
    const code = (err as NodeJS.ErrnoException).code ?? '';
    if (code !== 'ECONNREFUSED' && !err.message.includes('ECONNREFUSED')) {
      this.refusedStreak = 0;
      return;
    }
    this.refusedStreak += 1;
    const n = this.refusedStreak;
    if (n < REFUSED_ALARM_AT || (n - REFUSED_ALARM_AT) % REFUSED_ALARM_EVERY !== 0) return;
    const where = `${this.opts.host}:${this.opts.port}`;
    this.opts.log.error(`minecraft 连续 ${n} 次被 ${where} 拒连:连接被拒绝`);
    this.opts.onAlarm?.(
      (this.opts.managedServer?.() ?? isLocalHost(this.opts.host))
        ? `连着 ${n} 次连不上 ${where}(连接被拒绝)。请在控制台检查受管服务器的运行状态。`
        : `连着 ${n} 次连不上 ${where}(连接被拒绝)。请检查服务器地址、端口与服务是否可用。`,
    );
  }

  /** 一条连接只装一次的那些东西(寻路器、挖掘退避、viewer);死亡重生不重装 */
  protected installSpawnGear(bot: mineflayer.Bot, gen: number): void {
    const log = this.opts.log;
    installPartialBlockStartRepair(bot);
    this.bagFor(gen).register('navigation-boundary', installNavigationBoundaryGuard(bot, this.opts.diag));
    installNavigationBareHand(bot);
    installPathfinderToolSelection(bot, log);
    const movements = new Movements(bot);
    movements.canDig = true;
    movements.allow1by1towers = this.opts.allow1by1towers?.() === true;
    this.applyTuning(bot, movements);
    this.liveMovements = movements;
    bot.pathfinder.setMovements(movements);
    bot.pathfinder.tickTimeout = 60;
    this.bagFor(gen).register('movement-posture', installMovementPostureDriver(bot, movements, this.opts));
    this.bagFor(gen).register('passive-water-input', installTreadWater(bot, this.opts.antiDrown, this.opts.emergencyAscentActive));
    trackWindowProps(bot);
    this.installDigBackoff(bot);
    installDoorWaypointRepair(bot);
    this.installPathDiag(bot);
    this.startViewer(bot, gen);
  }

  /** 把垫脚名单与挖/垫代价装到 movements 上;spawn 与风格热改共用 */
  protected applyTuning(bot: mineflayer.Bot, movements: Movements): void {
    const log = this.opts.log;

    setNavigationFallMode(bot, this.opts.fallMode ?? (() => 'survivable'));
    installNavigationFallCosts(bot, movements);
    // 原生高低差跑酷曾误跳门框；只恢复同高、完整支撑面之间的一格跨空。
    const jump = this.opts.jumpMode?.() ?? 'gap';
    const effectivePosture = activeMovementPosture(bot) ?? this.opts.posture?.() ?? 'auto';
    movements.allowParkour = effectivePosture === 'sneak' ? false : jump !== 'off';
    installLevelGapJumps(movements, jump === 'native' ? 'native' : 'gap');
    if (effectivePosture === 'sneak' || effectivePosture === 'walk') {
      movements.allowSprinting = false;
    }

    /**
     * 水路代价:游一步记 1 + 3,往水里跳也受 maxDropDown 约束(上游默认不限高)。
     * 在存档 33 西海台周边取直播里真实下过的 107 对起终点只算不走:成功路线上泡水的路点
     * 139 → 99,没有新增算不出的路,多垫 44 块方块;液体代价取 5 与 3 的结果逐条相同。
     */
    // 上游类型声明漏了 liquidCost,运行时字段在 Movements 上
    (movements as unknown as { liquidCost: number }).liquidCost = 3;
    movements.infiniteLiquidDropdownDistance = false;

    /** 上游 lava 的 diggable=true；额外加入 blocksCantBreak 禁止寻路挖掘。 */
    const lava = (bot.registry.blocksByName as Record<string, { id: number } | undefined>).lava;
    if (lava) movements.blocksCantBreak.add(lava.id);

    // 维度切换只由 transit 发起；普通寻路把传送面与门框当作空间边界。
    const portalBlocks = bot.registry.blocksByName as Record<string, { id: number } | undefined>;
    /** 传送门方块的 id;寻路器不在这些格子里、也不在它们头顶垫脚(末地传送门头顶垫一块就把门盖住) */
    const portalIds = new Set<number>();
    for (const name of [
      'nether_portal', 'end_portal', 'end_gateway',
      'obsidian', 'crying_obsidian', 'end_portal_frame',
    ]) {
      const portal = portalBlocks[name];
      if (!portal) continue;
      if (name === 'nether_portal' || name === 'end_portal' || name === 'end_gateway') {
        movements.blocksToAvoid.add(portal.id);
        portalIds.add(portal.id);
      }
      movements.blocksCantBreak.add(portal.id);
    }

    // Common protection also covers the same fixtures when surface checks the roof.
    movements.canOpenDoors = true;
    applyBuiltBlockProtection(bot, movements, this.opts.protectBuiltBlocks?.() !== false);
    const scaffolding = bot.registry.blocksByName.scaffolding;
    if (scaffolding) movements.climbables.add(scaffolding.id);

    const wanted = this.opts.scaffoldBlocks?.();
    if (wanted) {
      /** scafoldingBlocks 使用物品 ID；1.20.6 的物品和方块 ID 不同，须查询 itemsByName。 */
      const byName = bot.registry.itemsByName as Record<string, { id: number } | undefined>;
      // 重力方块失去支撑后会下落，不能作为寻路器按固定落点记账的垫脚料。
      const { accepted: usable, rejected } = assessScaffoldMaterials(wanted, bot.registry);
      const complaints = rejected.map(r => `scaffoldBlocks ${r.name}: ${r.reason}`);
      const ids = usable.map((n) => byName[n]?.id).filter((id): id is number => id !== undefined);
      movements.scafoldingBlocks = ids;
      const key = complaints.join('\n');
      if (key !== this.scaffoldComplained) {
        this.scaffoldComplained = key;
        for (const c of complaints) log.warn(c);
      }
    }
    setSiteZones(movements, this.opts.blueprintZones ?? null);
    // 判据对落点和落点下面那一格各问一次(见 setNoPlaceCells)
    const workCell = this.opts.workCell;
    setNoPlaceCells(movements, (x, y, z) => portalIds.has(bot.blockAt(new Vec3(x, y, z), false)?.type ?? -1)
      || (workCell?.(x, y, z) ?? false));
    // 成果登记格同挖不动的格一样排出寻路的挖掘计划;显式挖掘不经这里
    setDigBackoff(movements, (x, y, z) => this.digBackedOff(x, y, z) || (workCell?.(x, y, z) ?? false)
      || isTemporaryScaffoldCell(bot, { x, y, z }));
    setProtectedCells(movements, (x, y, z, type) =>
      (this.opts.protectionPreflight?.() === true
        ? this.protection.denied(protectionWorld(bot), x, y, z, type)
        : this.protection.verdict(protectionWorld(bot), x, y, z, type) === 'protected')
      || (this.serverProtection?.verdict('break', protectionWorld(bot), { x, y, z }) === 'deny')
      || (this.opts.protectionPreflight?.() === true
        && this.serverProtection?.verdict('break', protectionWorld(bot), { x, y, z }) === 'unknown'));
    setProtectedPlaceCells(movements, (x, y, z) => {
      if (this.observedPlaceDenial(protectionWorld(bot),{x,y,z})) return true;
      const verdict = this.serverProtection?.verdict('place', protectionWorld(bot), { x, y, z });
      return verdict === 'deny' || (this.opts.protectionPreflight?.() === true && verdict === 'unknown');
    });
    const costs = this.opts.movementCosts?.();
    if (costs) {
      movements.placeCost = costs.placeCost;
      movements.digCost = costs.digCost;
    }

    let prevAvoid = policyAvoidBlocksByMovements.get(movements);
    if (prevAvoid) {
      for (const id of prevAvoid) movements.blocksToAvoid.delete(id);
      prevAvoid.clear();
    }
    const extraAvoidBlocks = this.opts.avoidBlocks?.() ?? [];
    if (extraAvoidBlocks.length > 0) {
      const byBlockName = bot.registry.blocksByName as Record<string, { id: number } | undefined>;
      if (!prevAvoid) policyAvoidBlocksByMovements.set(movements, prevAvoid = new Set());
      for (const raw of extraAvoidBlocks) {
        const name = raw.trim().toLowerCase();
        const id = name ? byBlockName[name]?.id : undefined;
        if (id !== undefined && !movements.blocksToAvoid.has(id)) {
          movements.blocksToAvoid.add(id);
          prevAvoid.add(id);
        }
      }
    }

    const mvAny = movements as unknown as {
      exclusionAreasStep: Array<((block: { position?: { x: number; y: number; z: number } }) => number) & {
        [MOB_AVOID_TAG]?: boolean;
        [BOAT_AVOID_TAG]?: boolean;
      }>;
    };
    if (Array.isArray(mvAny.exclusionAreasStep)) {
      mvAny.exclusionAreasStep = mvAny.exclusionAreasStep.filter(
        fn => fn[MOB_AVOID_TAG] !== true && fn[BOAT_AVOID_TAG] !== true,
      );
    } else {
      mvAny.exclusionAreasStep = [];
    }
    let boatCachedAt = -Infinity;
    let cachedBoats: GroundedBoatHull[] = [];
    let cachedBoatDimension: string | undefined;
    let cachedVehicleId: number | undefined;
    const boatAvoidFn = ({ position }: { position?: { x: number; y: number; z: number } }): number => {
      const me = bot.entity?.position;
      if (!position || !me) return 0;
      const now = Date.now();
      const dimension = worldDimensionOf(bot);
      const vehicleId = (bot as mineflayer.Bot & { vehicle?: { id?: number } | null }).vehicle?.id;
      if (now - boatCachedAt >= 50 || cachedBoatDimension !== dimension || cachedVehicleId !== vehicleId) {
        boatCachedAt = now;
        cachedBoatDimension = dimension;
        cachedVehicleId = vehicleId;
        cachedBoats = groundedBoatHulls(bot, me, 48);
      }
      let penalty = 0;
      const next = { x: position.x + 0.5, y: position.y, z: position.z + 0.5 };
      for (const boat of cachedBoats) {
        if (position.y < Math.floor(boat.position.y) || !overlapsBoatHull(boat, next, 0.25)) continue;
        const dx = me.x - boat.position.x;
        const dz = me.z - boat.position.z;
        const mx = next.x - me.x;
        const mz = next.z - me.z;
        if (overlapsBoatHull(boat, me) && dx * mx + dz * mz >= 0 && Math.hypot(mx, mz) > 0.05) continue;
        // Forward movement queries feet twice and head once, with a hard cost cap of 100.
        penalty = Math.max(penalty, overlapsBoatHull(boat, next) ? 30 : 10);
      }
      return penalty;
    };
    (boatAvoidFn as { [BOAT_AVOID_TAG]?: boolean })[BOAT_AVOID_TAG] = true;
    mvAny.exclusionAreasStep.push(boatAvoidFn);

    const rawAvoidMobs = this.opts.avoidMobs?.() ?? [];
    const avoidMobRadius = this.opts.avoidMobRadius?.() ?? 0;
    if (rawAvoidMobs.length > 0 && avoidMobRadius > 0) {
      const wantedMobs = new Set(rawAvoidMobs.map(m => m.trim().toLowerCase()).filter(Boolean));
      if (wantedMobs.size > 0) {
        const avoidAllHostiles = wantedMobs.has('hostile');
        const scanRangeSquared = (avoidMobRadius + MOB_AVOID_LOOKAHEAD) ** 2;
        let cachedAt = -Infinity;
        let threats: Array<{ x: number; y: number; z: number; curD: number }> = [];
        const stepAvoidFn = ({ position }: { position?: { x: number; y: number; z: number } }): number => {
          if (!position || !bot.entity?.position || typeof bot.world?.raycast !== 'function') return 0;
          const goalOwner = goalOwnerOf(bot)?.kind;
          if (goalOwner === 'combat' || goalOwner === 'escape') return 0;
          const now = Date.now();
          if (now - cachedAt >= 50) {
            cachedAt = now;
            threats = [];
            const me = bot.entity.position;
            for (const ent of Object.values(bot.entities ?? {})) {
              if (!ent || ent === bot.entity || ent.isValid === false || !ent.position) continue;
              const name = (ent.name ?? '').toLowerCase();
              if (!name) continue;
              if (!wantedMobs.has(name) && !(avoidAllHostiles && HOSTILE.has(name))) continue;
              const { x, y, z } = ent.position;
              const horizontalDistance = (me.x - x) ** 2 + (me.z - z) ** 2;
              if (horizontalDistance + (me.y - y) ** 2 > scanRangeSquared || !canSeeEntity(bot, ent)) continue;
              threats.push({
                x, y, z, curD: Math.sqrt(horizontalDistance),
              });
            }
          }
          let penalty = 0;
          const bx = position.x + 0.5;
          const bz = position.z + 0.5;
          const yCap = Math.max(4, avoidMobRadius);
          for (const threat of threats) {
            if (Math.abs(position.y - threat.y) > yCap) continue;
            const d = Math.hypot(bx - threat.x, bz - threat.z);
            if (d >= avoidMobRadius) continue;
            if (threat.curD < avoidMobRadius && d > threat.curD + 0.25) {
              penalty = Math.max(penalty, Math.round(15 * (1 - d / avoidMobRadius)));
            } else {
              penalty = Math.max(penalty, Math.min(100, Math.round(80 * (1 - d / avoidMobRadius)) + 20));
            }
            if (penalty >= 100) return 100;
          }
          return penalty;
        };
        (stepAvoidFn as { [MOB_AVOID_TAG]?: boolean })[MOB_AVOID_TAG] = true;
        mvAny.exclusionAreasStep.push(stepAvoidFn);
      }
    }
  }

  /**
   * 挖掘失败退避的记账口。挂 mineflayer 的挖掘结局事件而不是寻路器的
   * `path_reset('dig_error')`:后者不带坐标,而退避是按格记的。
   */
  protected installDigBackoff(bot: mineflayer.Bot): void {
    bot.on('diggingAborted', (block) => this.noteDigFailure(block.position));
    bot.on('diggingCompleted', (block) => {
      this.digFails.delete(cellKey(block.position));
    });
    // mineflayer 的本地完成事件可能早于服务端确认；服务端不认时一次即退避。
    (bot as unknown as { on(event: string, listener: (block: { position: Cell }) => void): void })
      .on(DIG_UNCONFIRMED_EVENT, (block) => this.noteDigFailure(block.position, true));
  }

  protected noteDigFailure(p: Cell, unconfirmed = false): void {
    const now = Date.now();
    const key = cellKey(p);
    const rec = this.digFails.get(key);
    if (rec === undefined || now - rec.lastAt > DIG_BACKOFF_MS) {
      this.pruneDigFails(now);
      this.digFails.set(key, {
        tries: unconfirmed ? DIG_BACKOFF_TRIES : 1, lastAt: now, since: unconfirmed ? now : null,
        cell: { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) },
      });
      if (!unconfirmed) return;
    } else {
      rec.tries += unconfirmed ? DIG_BACKOFF_TRIES : 1;
      rec.lastAt = now;
      if (rec.tries < DIG_BACKOFF_TRIES || rec.since !== null) return;
      rec.since = now;
    }
    const blocked = this.digFails.get(key)!;
    this.opts.diag?.write({
      lane: 'path', event: 'dig-backoff',
      msg: `(${blocked.cell.x}, ${blocked.cell.y}, ${blocked.cell.z}) ${unconfirmed ? '服务端未确认挖掘' : `连挖 ${blocked.tries} 次没挖动`},`
        + `${DIG_BACKOFF_MS / 1000} 秒内寻路绕开`,
      data: { cell: blocked.cell, tries: blocked.tries, ms: DIG_BACKOFF_MS, unconfirmed },
    });
  }

  protected pruneDigFails(now: number): void {
    for (const [key, rec] of this.digFails) {
      if (now - rec.lastAt > DIG_BACKOFF_MS) this.digFails.delete(key);
    }
  }

  /** 这一格此刻挖不动(寻路器据此不把它排进 toBreak) */
  protected digBackedOff(x: number, y: number, z: number): boolean {
    if (this.digFails.size === 0) return false;
    const key = cellKey({ x, y, z });
    const rec = this.digFails.get(key);
    if (rec?.since == null) return false;
    if (Date.now() - rec.since <= DIG_BACKOFF_MS) return true;
    this.digFails.delete(key);
    return false;
  }

  /** `ts` 之后进退避的格子。goto 受阻回执据此说清「哪一格挖不动、绕开了」 */
  digBackoffSince(ts: number): DigBackoffCell[] {
    const now = Date.now();
    const out: DigBackoffCell[] = [];
    for (const rec of this.digFails.values()) {
      if (rec.since === null || rec.since < ts || now - rec.since > DIG_BACKOFF_MS) continue;
      out.push({ ...rec.cell, since: rec.since });
    }
    return out.sort((a, b) => a.since - b.since);
  }

  /** 移动风格热改:把新名单/代价装回当前 movements 并触发重算 */
  retune(): void {
    const bot = this._bot;
    if (!bot || !this.liveMovements || !(bot as { pathfinder?: unknown }).pathfinder) return;
    this.applyTuning(bot, this.liveMovements);
    postureSyncByBot.get(bot)?.();
    reapplyBuildModePathGuard(bot);
    reapplyWalkOnlyPath(bot);
    bot.pathfinder.setMovements(this.liveMovements);
  }

  /** getPathFromTo 生成器用于路线试算，避免 getPathTo 覆盖当前寻路的 A* 上下文。 */
  probeRoutes(
    target: { x: number; y: number; z: number },
    /** 试算与执行须使用同一目标。省略时使用以 target 为中心、半径 1 的 GoalNear；水平寻路显式传入 GoalNearXZ。 */
    goal: InstanceType<typeof goals.Goal> = new goals.GoalNear(target.x, target.y, target.z, 1),
    profiles: readonly RouteProbe['profile'][] = ['style', 'dig', 'walk'],
  ): RouteProbe[] | null {
    const bot = this._bot;
    if (!bot?.entity || typeof bot.pathfinder?.getPathFromTo !== 'function') return null;
    const output: RouteProbe[] = [];
    for (const row of this.probeRouteSlices(bot, target, goal, profiles, PROBE_TICK_MS)) {
      if (row) output.push(row);
    }
    return output;
  }

  /** A route probe on the action path must give packets, control and viewers a turn. */
  async probeRoutesAsync(
    target: { x: number; y: number; z: number },
    goal: InstanceType<typeof goals.Goal> = new goals.GoalNear(target.x, target.y, target.z, 1),
    profiles: readonly RouteProbe['profile'][] = ['style', 'dig', 'walk'],
    cancelled?: () => boolean,
  ): Promise<RouteProbe[] | null> {
    const bot = this._bot;
    if (!bot?.entity || typeof bot.pathfinder?.getPathFromTo !== 'function') return null;
    const start = bot.entity.position.clone();
    const world = readWorldIdentity(bot);
    const wasInPlay = bot._client?.state === 'play';
    // 在水里漂浮/游动时，多配置协程式探路切片期间的正常浮力起伏很容易超过 1.25 格；
    // 水中适当放宽位移容差，避免误触发 navigation-location-changed 掐断返岸路线，
    // 同时仍即时拦停真实传送、跨世界切换与断线。
    const startedWet = typeof bot.blockAt === 'function' && bodyInWater(bot);
    let corrected = false;
    const onPosition = () => { corrected = true; };
    const checkCurrent = () => {
      if (cancelled?.()) throw new Aborted();
      const current = readWorldIdentity(bot);
      const p = bot.entity?.position;
      if (corrected || this._bot !== bot || !p || current.key !== world.key || current.revision !== world.revision
        || current.dimensionType !== world.dimensionType || (wasInPlay && bot._client?.state !== 'play')
        || !(p.distanceTo(start) <= 1.25 || (startedWet && p.distanceTo(start) <= 2.5
          && Math.hypot(p.x - start.x, p.z - start.z) <= 1.75 && bodyInWater(bot)))) {
        throw new SkillBlocked('试算时身体位置或所在世界发生变化；请按新现场重新选路', [], 'local', 'navigation-location-changed');
      }
    };
    // A same-world position correction can be smaller than natural bobbing.
    const client = bot._client;
    client?.on?.('position', onPosition);
    try {
      checkCurrent();
      const output: RouteProbe[] = [];
      for (const row of this.probeRouteSlices(bot, target, goal, profiles, COOPERATIVE_PROBE_TICK_MS)) {
        if (row) output.push(row);
        await yieldEventLoop();
        checkCurrent();
      }
      return output;
    } finally {
      client?.off?.('position', onPosition);
    }
  }

  private *probeRouteSlices(
    bot: mineflayer.Bot, target: { x: number; y: number; z: number },
    goal: InstanceType<typeof goals.Goal>, profiles: readonly RouteProbe['profile'][], tickTimeout: number,
  ): Generator<RouteProbe | null> {
    const me = bot.entity.position.clone();
    const horizontal = goal instanceof goals.GoalNearXZ;
    const startDist = horizontal
      ? Math.hypot(me.x - target.x, me.z - target.z)
      : Math.hypot(me.x - target.x, me.y - target.y, me.z - target.z);
    for (const profile of [...new Set(profiles)]) {
      if (!['style', 'dig', 'walk'].includes(profile)) continue;
      const m = new Movements(bot);
      m.canDig = profile !== 'walk';
      m.allow1by1towers = profile === 'style' && this.opts.allow1by1towers?.() === true;
      this.applyTuning(bot, m);
      if (profile !== 'style') m.scafoldingBlocks = [];
      const capabilities = { maxDropDown: m.maxDropDown, fall: navigationFallBudget(bot), allowParkour: m.allowParkour, jumpMode: this.opts.jumpMode?.() ?? 'gap',
        canDig: m.canDig, scaffoldCount: m.countScaffoldingItems() };
      let result: ProbePath | null = null;
      try {
        const gen = bot.pathfinder.getPathFromTo(m, me, goal, {
          timeout: PROBE_TIMEOUT_MS, tickTimeout,
        });
        const deadline = Date.now() + PROBE_WALL_MS;
        for (const step of gen) {
          result = (step?.result ?? null) as ProbePath | null;
          if (!result || result.status !== 'partial' || Date.now() > deadline) break;
          yield null;
        }
      } catch (err) {
        this.opts.log.warn(`路线试算失败(${profile}): ${(err as Error).message}`);
      }
      if (!result) {
        yield { profile, status: 'noPath', steps: 0, place: 0, interact: 0, breaks: 0, endDist: startDist, capabilities };
        continue;
      }
      const path = result.path ?? [];
      const last = path[path.length - 1];
      const endDist = last
        ? horizontal
          ? Math.hypot(last.x - target.x, last.z - target.z)
          : Math.hypot(last.x - target.x, last.y - target.y, last.z - target.z)
        : startDist;
      let place = 0;
      let interact = 0;
      let breaks = 0;
      for (const mv of path) {
        // Pathfinder also stores door/gate clicks in toPlace; they consume no scaffold blocks.
        for (const action of mv.toPlace ?? []) {
          if (action.useOne === true) interact += 1;
          else place += 1;
        }
        breaks += mv.toBreak?.length ?? 0;
      }
      const status = result.status === 'success' ? 'complete'
        : result.status === 'partial' || result.status === 'timeout' || result.status === 'noPath'
          ? result.status as RouteProbe['status']
          : 'noPath';
      const routeSignature = status === 'complete' && path.length
        ? createHash('sha256').update(JSON.stringify([
          [Math.floor(me.x), Math.floor(me.y), Math.floor(me.z)],
          path.map(move => [move.x, move.y, move.z, move.parkour ?? false, move.toBreak ?? [], move.toPlace ?? []]),
        ])).digest('hex') : undefined;
      yield {
        profile, status, steps: path.length, place, interact, breaks, capabilities,
        ...(routeSignature ? { routeSignature } : {}),
        endDist: Math.round(endDist * 10) / 10,
        ...(typeof result.visitedNodes === 'number' ? { visited: result.visitedNodes } : {}),
      };
    }
  }

  /** 检查目标附近落脚格与最多 128 格的空间连通性；未加载区域不作封闭结论。 */
  probeTarget(target: { x: number; y: number; z: number }, options?: { exact?: boolean }): TargetDiag | null {
    const bot = this._bot;
    if (!bot?.entity) return null;
    const read = (x: number, y: number, z: number) => {
      const b = bot.blockAt(new Vec3(x, y, z));
      return b ? probeBlockInfo(b) : null;
    };
    const t = { x: Math.floor(target.x), y: Math.floor(target.y), z: Math.floor(target.z) };
    return diagnoseTargetSpace(read, t, options);
  }

  /** 每类寻路记录使用独立的五秒窗口；期间重复项计数，下一次输出附抑制数量。 */
  protected installPathDiag(bot: mineflayer.Bot): void {
    const diag = this.opts.diag;
    if (!diag) return;
    const RESET_ZH: Record<string, string> = {
      goal_updated: '目标更换', movements_updated: '移动规则更新', block_updated: '方块变化',
      chunk_loaded: '区块加载', goal_moved: '目标移动', dig_error: '挖掘失败',
      no_scaffolding_blocks: '没有搭路方块', place_error: '放置失败', stuck: '卡住',
    };
    // 抑制计数与时间窗按 key 独立记录；key 来自 RESET_ZH、update、goal、reached 的有限集合。
    const suppressed = new Map<string, number>();
    const lastAt = new Map<string, number>();
    let lastPath: Array<Record<string, unknown>> = [];
    let lastPathAt = 0;
    const write = (key: string, event: string, msg: string, data?: Record<string, unknown>, incident = false): void => {
      const now = Date.now();
      if (now - (lastAt.get(key) ?? 0) < 5_000) {
        suppressed.set(key, (suppressed.get(key) ?? 0) + 1);
        return;
      }
      const n = suppressed.get(key) ?? 0;
      const tail = n > 0 ? `(此前 ${n} 条同类未记)` : '';
      diag.write({ lane: 'path', event, msg: msg + tail, data,
        ...(incident ? { incident: true, taskId: this.opts.taskId?.() ?? undefined } : {}) });
      suppressed.set(key, 0);
      lastAt.set(key, now);
    };
    let reportedGeometryIssue = 0;
    bot.on('path_update', (r) => {
      const issue = groundPathIssueOf(bot);
      if (issue && issue.sequence > reportedGeometryIssue) {
        reportedGeometryIssue = issue.sequence;
        write('geometry-rejected', 'geometry-rejected', issue.reason, { ...issue }, true);
      }
      lastPath = r.path.slice(0, 8).map((mv) => ({
        at: [mv.x, mv.y, mv.z],
        break: (mv.toBreak ?? []).slice(0, 3).map((p) => [p.x, p.y, p.z]),
        interact: (mv.toPlace ?? []).filter((p) => 'useOne' in p && p.useOne).slice(0, 3).map((p) => [p.x, p.y, p.z]),
      }));
      lastPathAt = Date.now();
      write(`update:${r.status}`, 'update',
        `寻路 ${r.status}:${r.path.length} 步,搜了 ${r.visitedNodes} 节点/${Math.round(r.time)}ms`,
        { status: r.status, pathLen: r.path.length, visitedNodes: r.visitedNodes, timeMs: Math.round(r.time) });
    });
    bot.on('path_reset', (reason) => {
      const stuck = reason === 'stuck';
      const at = bot.entity?.position;
      write(`reset:${reason}`, 'reset', `寻路重置:${RESET_ZH[reason] ?? reason}`,
        stuck ? {
          reason,
          position: at ? { x: at.x, y: at.y, z: at.z } : null,
          doors: nearbyDoorStates(bot),
          canDig: bot.pathfinder?.movements?.canDig ?? null,
          canOpenDoors: bot.pathfinder?.movements?.canOpenDoors ?? null,
          protection: this.protection.status(protectionWorld(bot)),
          pathAgeMs: lastPathAt ? Date.now() - lastPathAt : null,
          path: lastPath,
        } : { reason }, stuck);
    });
    bot.on('goal_updated', (goal, dynamic) => {
      write(`goal:${goal ? 'set' : 'clear'}`, 'goal',
        goal ? `新寻路目标${dynamic ? '(动态)' : ''}:${goal.constructor?.name ?? 'Goal'}` : '寻路目标已撤销');
    });
    bot.on('goal_reached', () => {
      write('reached', 'reached', '寻路到达目标');
    });
  }

  /** 按需动态加载 viewer。 */
  protected loadViewer(): Promise<ViewerModule> {
    return import('prismarine-viewer') as unknown as Promise<ViewerModule>;
  }

  protected startViewer(bot: mineflayer.Bot, gen: number): void {
    if (this.opts.viewerPort <= 0 || this.viewerUrl !== null) return;
    if (this.viewerStartup?.gen === gen && this.viewerStartup.phase === 'starting') return;
    this.viewerStartup = { gen, phase: 'starting', version: bot.version, code: null, message: null };
    const port = this.opts.viewerPort;
    /** 上游 viewer 不暴露 http server 的 error 处理接口，启动前先探测端口；探测与绑定之间仍有竞争窗口。 */
    void (async () => {
      try {
        await this.settleDisposals();
        const free = await probePort(port);
        if (!free) {
          throw new Error('VIEWER_PORT_IN_USE');
        }
        let modernAssets = this.opts.viewerAssetsDir;
        let agentViews: import('./viewer-agent-views.ts').AgentViewGallery | undefined;
        let resources:import('./modern-viewer.ts').ModernViewerHandle['resources']|undefined;
        let publishBuildings: import('./modern-viewer.ts').ModernViewerHandle['publishBuildings'] | undefined;
        let showcaseBuilding: import('./modern-viewer.ts').ModernViewerHandle['showcaseBuilding'] | undefined;
        let dispose:(()=>Promise<void>)|undefined;
        // Numeric registries always match the body; missing exact materials use a clearly marked compatible picture.
        if (modernAssets) {
          if (this.stopped || this._bot !== bot || this.generation !== gen || this.bagFor(gen).disposed) return;
          const startup = new AbortController();
          const serverJoin = configuredViewerServerJoin(this.opts);
          const opening = attachConnectedViewer(bot, {
            signal: startup.signal, performanceBridge: this.opts.performanceBridge,
            remoteTextures: this.opts.remoteTextures, localPlayerSkin: this.opts.localPlayerSkin?.(),
            port, maxSessions: this.opts.viewerMaxSessions, assetsDir: modernAssets, speakerName: this.opts.viewerSpeakerName,
            speechSourceId: this.opts.viewerSpeechSourceId,
            svcViewerAudio: this.opts.svcViewerAudio,
            buildingCatalog: this.opts.buildingCatalog,
            buildingDiff: this.opts.buildingDiff,
            serverJoin: () => {
              if (this.stopped || this._bot !== bot || this.generation !== gen || startup.signal.aborted || !this.connected) return null;
              const socket = (bot._client as { socket?: { remoteAddress?: string } }).socket;
              return !this.opts.viewerServerAddress && hasPrivateViewerServerPeer(socket?.remoteAddress) ? null : serverJoin;
            },
            agentMana: () => this.agentMana, serverProtocol: this.viewerServerProtocol(),
          });
          let disposal: Promise<void> | undefined;
          dispose = () => disposal ??= (async () => {
            startup.abort();
            const handle = await opening.catch(() => undefined);
            if (handle) await this.releaseViewer(gen, port, handle.close);
          })();
          this.bagFor(gen).register('modern-viewer', dispose);
          const handle = await opening;
          agentViews = handle.agentViews;
          resources=handle.resources;
          publishBuildings = handle.publishBuildings;
          showcaseBuilding = handle.showcaseBuilding;
        } else {
          const mod = await this.loadViewer();
          if (this.stopped || this._bot !== bot || this.generation !== gen || this.bagFor(gen).disposed) return;
          mod.mineflayer(bot, { port, firstPerson: true });
          // 取得句柄后必须同步注册到资源袋，中间不能 await，以免 stop 时漏收。
          const close = (bot as unknown as { viewer?: { close?: () => void } }).viewer?.close;
          this.bagFor(gen).register('prismarine-viewer', () => this.releaseViewer(gen, port, close));
        }
        if (this.stopped || this.generation !== gen) return; // 旧代不得改新代状态
        this.viewer = { gen, url: `http://127.0.0.1:${port}`, kind: modernAssets ? 'modern' : 'basic', agentViews, resources, publishBuildings, showcaseBuilding, dispose };
        this.viewerStartup = null;
        this.opts.log.info(`minecraft viewer 已启动 http://127.0.0.1:${port}`);
      } catch (err) {
        if (this.stopped || this._bot !== bot || this.generation !== gen || this.bagFor(gen).disposed) return;
        const text = err instanceof Error ? err.message : '';
        const code = text === 'VIEWER_PORT_IN_USE' ? text : /VIEWER_ASSETS_MISSING|ENOENT/.test(text) ? 'VIEWER_ASSETS_MISSING'
          : /VERSION_MISMATCH|REGISTRY|资源不完整|VERSION_UNSUPPORTED/.test(text) ? 'VIEWER_ASSET_VERSION_MISMATCH' : 'VIEWER_START_FAILED';
        const message = code === 'VIEWER_PORT_IN_USE' ? '画面端口已被占用，请调整配置后重连。'
          : code === 'VIEWER_ASSETS_MISSING' ? `Java ${bot.version} 游戏已连接，可以继续行动和聊天。网页画面的基础资源暂不可用，可重试画面；精确材质不是连接前提。`
          : code === 'VIEWER_ASSET_VERSION_MISMATCH' ? `Java ${bot.version} 的画面资源或注册表未通过校验。`
          : '网页画面启动失败，请检查本机日志。';
        this.viewerStartup = {gen, phase:'failed', version:bot.version, code, message};
        this.opts.log.warn(`minecraft viewer 启动失败(不影响游玩): ${(err as Error).message}`);
      }
    })();
  }

  /** viewer.close() 不返回 Promise，关闭后通过端口绑定探测确认释放。 */
  protected async releaseViewer(gen: number, port: number, close?: () => Promise<void> | void): Promise<void> {
    if (this.viewer?.gen === gen) this.viewer = null;
    if (!close) {
      this.opts.log.warn(`viewer 没有暴露 close,端口 ${port} 无法主动释放`);
      return;
    }
    await close();
    const deadline = Date.now() + VIEWER_RELEASE_MS;
    for (;;) {
      if (await probePort(port)) return;
      if (Date.now() >= deadline) {
        this.opts.log.warn(`viewer 已关闭,端口 ${port} 在 ${VIEWER_RELEASE_MS / 1000}s 内仍不可绑定`);
        return;
      }
      await sleep(VIEWER_RELEASE_POLL_MS);
    }
  }

  protected scheduleReconnect(reason: string): boolean {
    if (!this.started || this.stopped || this.opts.shuttingDown?.() || this._bot || this.reconnectTimer) return false;
    if (this.opts.autoReconnect === false) {
      this.stopped = true;
      this.opts.log.warn(`minecraft 自动重连已关闭，不再重试: ${reason}`);
      return false;
    }
    const maxAttempts = Number.isInteger(this.opts.maxReconnectAttempts) && (this.opts.maxReconnectAttempts as number) > 0
      ? Math.min(this.opts.maxReconnectAttempts as number, 1000) : MAX_RECONNECT_ATTEMPTS;
    const persistent = this.opts.reconnectMode === 'persistent';
    if (persistent && accessRejected(reason)) {
      this.stopped = true;
      this.opts.log.warn('minecraft 停止自动重连：登录被拒或配置不兼容，需要人工确认');
      return false;
    }
    const maintenance = TRANSIENT_MAINTENANCE_RE.test(reason);
    const transient = maintenance || TRANSIENT_FAILURE.some(pattern => pattern.test(reason));
    if (this.reconnectAttempt >= maxAttempts && !(persistent && transient)) {
      this.stopped = true;
      this.opts.log.warn(`minecraft 停止自动重连：已连续 ${this.reconnectAttempt} 次未建立可用连接，需要明确重连`);
      return false;
    }
    const delays = maintenance ? MAINTENANCE_RECONNECT_DELAYS_MS : RECONNECT_DELAYS_MS;
    if (this.readySince !== null && Date.now() - this.readySince >= STABLE_CONNECTION_MS) this.recoveryFailures = 0;
    this.readySince = null;
    const failures = persistent ? this.recoveryFailures++ : this.reconnectAttempt;
    let delay = this.refusedStreak >= REFUSED_ALARM_AT
      ? REFUSED_DELAY_MS
      : delays[Math.min(failures, delays.length - 1)];
    if (persistent) {
      const over = failures - maxAttempts;
      if (over >= 0) delay = Math.max(delay, Math.min(SLOW_RETRY_CAP_MS, 30_000 * 2 ** Math.min(over, 4)));
      // Keep random spread even at the cap. No two timers for the same generation.
      delay = Math.round(delay * (0.8 + Math.random() * 0.2));
    }
    this.reconnectAttempt++;
    this.opts.log.info(`minecraft ${delay / 1000}s 后重连(第 ${this.reconnectAttempt} 次): ${reason}`);
    const generation = this.generation;
    const timer = setTimeout(() => {
      if (this.reconnectTimer !== timer) return;
      this.reconnectTimer = null;
      if (generation !== this.generation || this._bot || this.protocolProbe) return;
      this.connect();
    }, delay);
    this.reconnectTimer = timer;
    return true;
  }
}
