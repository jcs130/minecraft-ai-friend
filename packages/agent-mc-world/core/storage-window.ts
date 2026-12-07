import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { Aborted, SkillBlocked, checkAbort, sleep } from './skill-context.ts';
import { assertInventoryClicksReady } from './inventory-click-sync.ts';
import { inventoryReadConfirmed, observeInventoryDecodeFailure } from './inventory-window-sync.ts';
import { readWorldIdentity } from './world-scope.ts';
import { entityStorageKind, entityStorageWindow } from './window-semantics.ts';
import { isChestBoatEntityName } from './boat-entities.ts';
import { clearHandForBlockInteraction } from './hand-interaction.ts';
import { canSeeEntity } from './terrain.ts';

type Window = NonNullable<Bot['currentWindow']>;
type Block = NonNullable<ReturnType<Bot['blockAt']>>;
type Cell = { x: number; y: number; z: number };
type ActionContext = { aborted(): boolean; abortedBy?(): string | null; taskId?: number; signal?: AbortSignal };
type TaskOpenTimeout = { taskId: number; signal?: AbortSignal; from: Vec3 };
type StorageOpenFailure = { until: number; reason: string; taskTimeout?: TaskOpenTimeout };
const OPEN_DEADLINE_MS = 20_000;
const OPEN_BACKOFF_MS = 120_000;
const MAX_FAILED_STORAGE_TARGETS = 256;
const SAME_OPEN_ORIGIN_DISTANCE = 0.75;
const connected = new WeakSet<Bot>();
const active = new WeakSet<Bot>();
const failed = new WeakMap<Bot, Map<string, StorageOpenFailure>>();

/** Marks bodies using the native Minecraft core connection while retaining custom openContainer adapters. */
export function enableScopedStorageWindows(bot: Bot): void { connected.add(bot); }
export function hasScopedStorageWindows(bot: Bot): boolean { return connected.has(bot); }

export class StorageOpenError extends SkillBlocked {
  constructor(readonly reason: 'decode' | 'timeout' | 'window-mismatch' | 'server-closed' | 'task-timeout-backoff') {
    const detail = {
      decode: '窗口物品包解码失败，容器内容未知',
      timeout: '等待窗口物品包超时，容器内容未知',
      'task-timeout-backoff': '同一任务刚才在相同站位打开这个容器时等待窗口物品包超时，本步未再次开窗或存取；内容仍未知，可换箱或确认现场后另起任务复查',
      'window-mismatch': '收到的窗口与储物交互不符，容器内容未知',
      'server-closed': '服务器在窗口物品到达前关闭了窗口，容器内容未知',
    }[reason];
    super(detail, [], 'server');
  }
}

function cellKey(cell: Cell): string { return `${cell.x},${cell.y},${cell.z}`; }
function scopeKey(bot: Bot): string {
  const world = readWorldIdentity(bot);
  return JSON.stringify([world.key, world.revision, world.dimensionType]);
}

const clockwise: Record<string, [number, number]> = {
  north: [1, 0], east: [0, 1], south: [-1, 0], west: [0, -1],
};

export function canonicalStorageTargetKey(bot: Bot, cell: Cell): string {
  const position = new Vec3(cell.x, cell.y, cell.z);
  const block = bot.blockAt?.(position);
  const own = `${cellKey(cell)}:${block?.stateId ?? '?'}`;
  if (block?.name !== 'chest' && block?.name !== 'trapped_chest') return own;
  const properties = block.getProperties?.();
  const half = properties?.type;
  const direction = clockwise[String(properties?.facing)];
  if (!direction || (half !== 'left' && half !== 'right')) return own;
  const sign = half === 'left' ? 1 : -1;
  const other = bot.blockAt(position.offset(direction[0] * sign, 0, direction[1] * sign));
  const partner = other?.getProperties?.();
  if (other?.name !== block.name || partner?.facing !== properties?.facing
    || partner?.type !== (half === 'left' ? 'right' : 'left')) return own;
  return [own, `${cellKey(other.position)}:${other.stateId}`].sort().join('|');
}

function failedKey(bot: Bot, cell: Cell): string { return `${scopeKey(bot)}:${canonicalStorageTargetKey(bot, cell)}`; }

function liveStorageOpenFailure(bot: Bot, cell: Cell, now = Date.now()): StorageOpenFailure | undefined {
  const history = failed.get(bot);
  const key = failedKey(bot, cell);
  const value = history?.get(key);
  if (!value) return undefined;
  if (value.until > now) return value;
  history?.delete(key);
  return undefined;
}

export function storageOpenBackoff(bot: Bot, cell: Cell, now = Date.now()): string | undefined {
  return liveStorageOpenFailure(bot, cell, now)?.reason;
}

/** A native timeout only blocks an identical follow-on attempt within the same task. */
export function checkStorageTaskOpenRetry(bot: Bot, cell: Cell, ctx: ActionContext): void {
  if (ctx.taskId === undefined) return;
  const timeout = liveStorageOpenFailure(bot, cell)?.taskTimeout;
  const position = bot.entity?.position;
  if (timeout?.taskId === ctx.taskId && timeout.signal === ctx.signal
    && position && position.distanceTo(timeout.from) < SAME_OPEN_ORIGIN_DISTANCE) {
    throw new StorageOpenError('task-timeout-backoff');
  }
}

/** Uses the installed Mineflayer window extensions and owns the wait itself. */
export async function openStorageWindow(
  bot: Bot, block: Block, ctx: ActionContext, assertReachable?: () => void,
): Promise<Awaited<ReturnType<Bot['openContainer']>>> {
  checkAbort(ctx);
  checkStorageTaskOpenRetry(bot, block.position, ctx);
  return openScopedStorageWindow(bot, ctx, () => {
    assertReachable?.();
    return bot.activateBlock(block);
  }, window =>
    /^minecraft:(generic|chest|dispenser|ender_chest|shulker_box|hopper|container|dropper|trapped_chest|barrel|[a-z_]+_shulker_box)/.test(String(window.type)),
    failedKey(bot, block.position));
}

/** Entity IDs are ephemeral; do not add them to coordinate storage backoff. */
export async function openEntityStorageWindow(
  bot: Bot, entity: NonNullable<Bot['entities'][string]>, ctx: ActionContext,
): Promise<Awaited<ReturnType<Bot['openContainer']>>> {
  const name = entity.name;
  const scope = scopeKey(bot);
  const assertTarget = () => {
    checkAbort(ctx);
    if (scopeKey(bot) !== scope) throw new Aborted('开载具容器期间连接或世界变化');
    if (!entityStorageKind(name) || bot.entities[entity.id] !== entity || entity.isValid === false
      || entity.name !== name || entity.position.distanceTo(bot.entity.position) > 3.5 || !canSeeEntity(bot, entity)) {
      throw new SkillBlocked(`载具容器 entityId=${entity.id} 已失效、被遮挡或不在交互距离内；重新观察`, [], 'local', 'container-window-changed');
    }
    if (isChestBoatEntityName(name) && (bot as Bot & { vehicle?: unknown }).vehicle) {
      throw new SkillBlocked('请先下坐骑并站到箱船旁，再打开储物窗口');
    }
  };
  const activate = async () => {
    assertTarget();
    await clearHandForBlockInteraction(bot, true);
    await bot.lookAt(entity.position.offset(0, (entity.height ?? 1) * 0.5, 0));
    assertTarget();
    if (bot.heldItem) throw new SkillBlocked('打开载具容器前主手已改变；没有继续右键');
    // Mineflayer openContainer(entity) forces sneaking:false. Empty chest boats
    // would mount the player instead of opening their inventory.
    const sneak = isChestBoatEntityName(name) && !(bot.getControlState?.('sneak') ?? bot.controlState?.sneak);
    if (sneak) bot.setControlState('sneak', true);
    try { await bot.useOn(entity); }
    finally { if (sneak) bot.setControlState('sneak', false); }
  };
  const accept = (window: Window) => entityStorageWindow(name, window);
  if (hasScopedStorageWindows(bot)) return openScopedStorageWindow(bot, ctx, activate, accept);
  // Custom BodyPorts do not install the native window snapshot observer.
  if (!isChestBoatEntityName(name)) {
    assertTarget();
    const window = await bot.openContainer(entity);
    if (bot.currentWindow !== window || !accept(window)) {
      if (window && bot.currentWindow === window) bot.closeWindow(window);
      throw new StorageOpenError('window-mismatch');
    }
    return window;
  }
  const previous = bot.currentWindow;
  await activate();
  for (let i = 0; i < 15; i++) {
    checkAbort(ctx);
    const window = bot.currentWindow;
    if (window && window !== previous) {
      if (accept(window)) return window as Awaited<ReturnType<Bot['openContainer']>>;
      bot.closeWindow(window);
      throw new StorageOpenError('window-mismatch');
    }
    await sleep(100);
  }
  throw new StorageOpenError('timeout');
}

async function openScopedStorageWindow(
  bot: Bot, ctx: ActionContext, activate: () => Promise<void>, accept: (window: Window) => boolean, key?: string,
): Promise<Awaited<ReturnType<Bot['openContainer']>>> {
  checkAbort(ctx);
  assertInventoryClicksReady(bot);
  if (active.has(bot)) throw new SkillBlocked('已有开箱正在等待回执');
  active.add(bot);
  const scope = scopeKey(bot);
  let attemptedFrom: Vec3 | undefined;
  try {
    if (bot.currentWindow) {
      if (!inventoryReadConfirmed(bot)) {
        throw new SkillBlocked('原窗口槽位尚未完整同步，保留窗口和游标，暂缓开箱', [], 'server');
      }
      bot.closeWindow(bot.currentWindow);
      await sleep(150);
      checkAbort(ctx);
    }
    if (scopeKey(bot) !== scope) throw new Aborted('开箱期间连接或世界变化');
    const window = await new Promise<Window>((resolve, reject) => {
      let finished = false;
      let owned: Window | null = null;
      let matchingWindow: Window | null = null;
      let decodeFailed = false;
      const client = bot._client;
      const finish = (window?: Window, error?: unknown, close = true): void => {
        if (finished) return;
        finished = true;
        clearTimeout(deadline);
        clearInterval(check);
        stopDecode?.();
        bot.removeListener('windowOpen', onWindow);
        bot.removeListener('end', onEnd);
        client.removeListener('open_window', onOpen);
        client.removeListener('close_window', onClose);
        client.removeListener('window_items', onSlots);
        client.removeListener('set_slot', onSlots);
        client.removeListener('respawn', onEnd);
        if (error) {
          try {
            if (close && owned && bot.currentWindow === owned) bot.closeWindow(owned);
          } catch { /* The operation can still retire after its connection closes. */ }
          reject(error);
        } else resolve(window!);
      };
      const onEnd = () => finish(undefined, new Aborted('开箱期间连接或世界变化'), false);
      const onAbort = () => finish(undefined, new Aborted(ctx.abortedBy?.() ?? null));
      const onOpen = (packet: { windowId: number }) => {
        const current = bot.currentWindow;
        if (!owned && current?.id === packet.windowId) owned = current;
      };
      const onClose = (packet: { windowId: number }) => {
        if (owned?.id === packet.windowId) finish(undefined, new StorageOpenError('server-closed'), false);
      };
      const onWindow = (window: Window): void => {
        if (window !== bot.currentWindow) return;
        // A window whose initial slots were already received can open within the native packet callback.
        if (!owned) owned = window;
        if (window !== owned || decodeFailed) return;
        if (scopeKey(bot) !== scope) { onEnd(); return; }
        if (ctx.aborted()) { onAbort(); return; }
        if (!accept(window)
          || typeof (window as Partial<Awaited<ReturnType<Bot['openContainer']>>>).withdraw !== 'function') {
          finish(undefined, new StorageOpenError('window-mismatch'));
        } else {
          matchingWindow = window;
          if (inventoryReadConfirmed(bot)) finish(window);
        }
      };
      const onSlots = (packet: { windowId: number }): void => {
        if (matchingWindow?.id === packet.windowId) queueMicrotask(() => {
          if (!finished && matchingWindow) onWindow(matchingWindow);
        });
      };
      const stopDecode = observeInventoryDecodeFailure(bot, failure => {
        if (failure.packet !== 'window_items' || !owned || failure.windowId !== owned.id || bot.currentWindow !== owned) return;
        decodeFailed = true;
        queueMicrotask(() => finish(undefined, new StorageOpenError('decode')));
      });
      const deadline = setTimeout(() => finish(undefined, new StorageOpenError('timeout')), OPEN_DEADLINE_MS);
      const check = setInterval(() => {
        if (ctx.aborted()) onAbort();
        else if (scopeKey(bot) !== scope) onEnd();
      }, 50);
      bot.on('windowOpen', onWindow);
      bot.once('end', onEnd);
      client.on('open_window', onOpen);
      client.on('close_window', onClose);
      client.on('window_items', onSlots);
      client.on('set_slot', onSlots);
      client.once('respawn', onEnd);
      Promise.resolve().then(() => {
        if (finished) return;
        checkAbort(ctx);
        attemptedFrom = bot.entity?.position?.clone();
        return activate();
      }).catch(error => finish(undefined, error));
    });
    if (key !== undefined) failed.get(bot)?.delete(key);
    return window as Awaited<ReturnType<Bot['openContainer']>>;
  } catch (error) {
    if (key !== undefined && error instanceof StorageOpenError) {
      const history = failed.get(bot) ?? new Map();
      failed.set(bot, history);
      history.delete(key);
      history.set(key, { until: Date.now() + OPEN_BACKOFF_MS, reason: error.message,
        ...(error.reason === 'timeout' && ctx.taskId !== undefined && attemptedFrom
          ? { taskTimeout: { taskId: ctx.taskId, signal: ctx.signal, from: attemptedFrom } } : {}) });
      while (history.size > MAX_FAILED_STORAGE_TARGETS) history.delete(history.keys().next().value!);
    }
    throw error;
  } finally {
    active.delete(bot);
  }
}
