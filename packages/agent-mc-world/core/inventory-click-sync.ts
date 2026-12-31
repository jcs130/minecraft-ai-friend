import { SkillBlocked } from './skill-context.ts';
import { viewOnlyWindow, VIEW_ONLY_NOTE } from './window-semantics.ts';
import { classifyItem } from './item-categories.ts';
import { onConnectionEnd } from './connection-end.ts';
/** Inventory clicks complete only after a server snapshot includes their slots and cursor. */
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import type { Bot } from 'mineflayer';
import type { MinecraftLog } from './log.ts';
import { installInventoryComponentPrediction } from './inventory-component-prediction.ts';
import { installInventoryOffhandPrediction } from './inventory-offhand-prediction.ts';

// A complete container round trip can include several server ticks and plugin hooks.
export const INVENTORY_CLICK_CONFIRM_MS = 4_500;

type Packet = Record<string, unknown>;
type Window = NonNullable<Bot['currentWindow']>;
type Phase = 'ready' | 'pending' | 'quarantined';
type HandSelection = { readonly requested: number; confirmed?: number };
interface PendingClick {
  handSelection?: HandSelection;
  /** Native deposit/withdraw performs several internal clicks before returning. */
  transfer?: { clicks: number; previousStateId?: number; recent:string[] };
  settleConflict?: (seq: number) => void;
  beforeDispatch?: () => void;
  window: Window;
  sent: boolean;
  sentSeq: number;
  slot: number;
  button: number;
  mode: number;
  nativeSettled: boolean;
  localPlacement?: 'inline' | 'vetoed';
  createdSeq: number;
  expectedSlots: Map<number, string>;
  expectedCursor: string;
  beforeSlots: Map<number, string>;
  beforeCursor?: string;
  complete(error?: Error): void;
}
interface SyncState {
  phase: Phase;
  reason?: string;
  packetSeq: number;
  windows: WeakMap<object, number>;
  windowSerial: number;
  transportSeq: number;
  authority: WeakMap<Window, { seq: number; fullSeq: number; items: unknown[]; cursor: unknown }>;
  pending: PendingClick | null;
  lastPickupSeq?: number;
  click(slot: number, button: number, mode: number): Promise<void>;
  diag?: MinecraftLog;
  decode?: (value: unknown) => Window['selectedItem'];
}
const states = new WeakMap<Bot, SyncState>();
const require = createRequire(import.meta.url);

export class InventoryClickSyncError extends Error {
  readonly code = 'inventory-click-sync';
  readonly reason: 'pending' | 'quarantined' | 'rollback' | 'window-replaced';
  /** Origin of the evidence. A local guard can also report rollback before any packet. */
  readonly source: 'server' | 'local';
  constructor(message: string, reason: InventoryClickSyncError['reason'], source: InventoryClickSyncError['source'] = 'local') {
    super(message);
    this.name = 'InventoryClickSyncError';
    this.reason = reason;
    this.source = source;
  }
}

export function isInventoryClickError(error: unknown): boolean {
  return error instanceof InventoryClickSyncError || (error !== null && typeof error === 'object'
    && 'code' in error && error.code === 'inventory-click-sync');
}

export function inventoryClickState(bot: Bot): { phase: Phase; reason?: string; packetSeq: number } {
  const state = states.get(bot);
  return { phase: state?.phase ?? 'ready', reason: state?.reason, packetSeq: state?.packetSeq ?? 0 };
}

export function assertInventoryClicksReady(bot: Bot): void {
  const state = states.get(bot);
  if (state && state.phase !== 'ready') {
    throw new InventoryClickSyncError(`库存点击暂缓：${state.reason ?? '上一笔点击仍在等待服务端完整同步'}，保留窗口和游标`,
      state.phase === 'pending' ? 'pending' : 'quarantined');
  }
}

/**
 * 若当前仅有一笔正常在途点击（phase==='pending'），短时等待其服务端同步完成再继续，
 * 避免反射战斗换剑与主脑任务换手在 100–300ms 竞态窗口内立刻误报失败；
 * 若已进入 quarantined 安全屏障则立刻抛出，绝不绕过屏障。
 */
export async function waitForPendingInventoryClick(
  bot: Bot,
  timeoutMs = 1_500,
  checkActive?: () => void,
): Promise<void> {
  const state = states.get(bot);
  if (!state || state.phase === 'ready') return;
  if (state.phase !== 'pending') {
    assertInventoryClicksReady(bot);
    return;
  }
  const deadline = Date.now() + Math.max(0, timeoutMs);
  while (state.phase === 'pending' && Date.now() < deadline) {
    checkActive?.();
    await new Promise<void>((resolve) => setTimeout(resolve, 25));
  }
  checkActive?.();
  assertInventoryClicksReady(bot);
}

/** Use the latest packet-backed cursor before authorizing an outside click. */
export function assertAuthoritativeInventoryCursor(bot: Bot, window: Window,
  expected: Pick<NonNullable<Window['selectedItem']>, 'type' | 'count' | 'metadata' | 'nbt'>, emptySlot?: number): void {
  const state = states.get(bot);
  const frame = state?.authority.get(window);
  const cursor = frame && state?.decode?.(frame.cursor);
  if (activeWindow(bot) !== window || !cursor
    || cursor.count !== expected.count || !sameInventoryStack(cursor, expected)) {
    throw new InventoryClickSyncError('当前窗口的服务端光标物品未确认或已变化；未继续丢弃，先重新读取背包', 'rollback');
  }
  if (emptySlot !== undefined && (!frame || !state?.decode || frame.items[emptySlot] === undefined
    || state.decode(frame.items[emptySlot]) !== null)) {
    throw new InventoryClickSyncError('服务端未确认目标格为空；光标归还取消', 'rollback');
  }
}

/** Never guess the first empty slot after a partial resync. The server frame
 * and live window must agree on the destination before any click is attempted. */
export function confirmedCursorDestination(bot: Bot, window: Window, start: number, end: number): number {
  const state = states.get(bot);
  const frame = state?.authority.get(window);
  if (!state?.decode || !frame) return -1;
  for (let slot = start; slot < end; slot++) {
    if (!window.slots[slot] && frame.items[slot] !== undefined && state.decode(frame.items[slot]) === null) return slot;
  }
  return -1;
}

const VALUABLE_CURSOR_ITEM_RE = /^(?:diamond_|netherite_|iron_|golden_)|(?:_sword|_pickaxe|_axe|_shovel|_hoe|bow|crossbow|shield|elytra|totem_of_undying|trident|mace)$/u;

export function inventoryCursorRecoveryHint(item: { name: string; count: number }): string {
  const returnHint = '有空格优先 {"skill":"organize","returnCursor":true,"includeHotbar":true} 仅归还光标。';
  if (classifyItem(item).protected || VALUABLE_CURSOR_ITEM_RE.test(item.name)) {
    return `光标仍持有重要物品 ${item.name}×${item.count}。${returnHint}背包满时可直接 {"skill":"toss","item":"<包内低价值物品>","count":64} 自动把光标物品安全换回背包并丢弃该格，不要误丢 ${item.name}。`;
  }
  const discard = { skill: 'toss', item: item.name, count: Math.min(64, item.count), cursor: true };
  return `光标仍持有 ${item.name}×${item.count}。${returnHint}若确认可以丢弃，可执行 ${JSON.stringify(discard)}（只操作光标）。`;
}

function canonical(value: unknown): unknown {
  if (typeof value === 'bigint') return { int64: value.toString() };
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
      .map(([key, child]) => [key, canonical(child)]));
  }
  return value;
}

/** Stack compatibility includes component patches; count and slot do not identify the item. */
export function sameInventoryStack(a: unknown, b: unknown): boolean {
  return inventoryStackKind(a) === inventoryStackKind(b);
}

/** Canonical native material and components, independent of slot and quantity. */
export function inventoryStackKind(value: unknown): string {
  const item = value as { type: number; metadata?: number | null; nbt?: unknown;
    components?: unknown[]; removedComponents?: unknown[] };
  return JSON.stringify(canonical({ type: item.type, metadata: item.metadata ?? null, nbt: item.nbt ?? null,
    components: [...(item.components ?? [])].map(canonical).sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y))),
    removedComponents: [...(item.removedComponents ?? [])].sort() }));
}

function stackKey(value: unknown): string {
  const item = value as { present?: boolean; blockId?: number; itemCount?: number; itemId?: number;
    itemDamage?: number; nbtData?: unknown; components?: unknown[]; removeComponents?: unknown[] } | null;
  if (!item || item.present === false || item.blockId === -1 || !item.itemCount) return 'null';
  return JSON.stringify(canonical({ id: item.itemId ?? item.blockId, count: item.itemCount,
    damage: item.itemDamage ?? 0, nbt: item.nbtData ?? null,
    components: [...(item.components ?? [])].map(canonical).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    removed: [...(item.removeComponents ?? [])].sort() }));
}

/** Bounded identity evidence; custom names, lore, profiles and other item data stay private. */
function stackSummary(key: string | undefined): unknown {
  if (key === undefined) return undefined;
  if (key === 'null') return null;
  const stack = JSON.parse(key) as { id: number; count: number; damage: number; nbt: unknown;
    components: unknown[]; removed: unknown[] };
  return { itemId: stack.id, count: stack.count, damage: stack.damage,
    identitySha256: createHash('sha256').update(JSON.stringify({ nbt: stack.nbt,
      components: stack.components, removed: stack.removed })).digest('hex') };
}

function mismatchDetails(pending: PendingClick, frame: { items: unknown[]; cursor: unknown }, slots: number[], cursorMatches: boolean) {
  return { mode: pending.mode, button: pending.button,
    slotDetails: slots.slice(0, 8).map(slot => ({ slot, before: stackSummary(pending.beforeSlots.get(slot)),
      expected: stackSummary(pending.expectedSlots.get(slot)), actual: stackSummary(stackKey(frame.items[slot])) })),
    omittedSlotDetails: Math.max(0, slots.length - 8),
    ...(!cursorMatches ? { cursorDetails: { before: stackSummary(pending.beforeCursor),
      expected: stackSummary(pending.expectedCursor), actual: stackSummary(stackKey(frame.cursor)) } } : {}) };
}

function windowSerial(state: SyncState, window: object): number {
  let serial = state.windows.get(window);
  if (serial === undefined) { serial = ++state.windowSerial; state.windows.set(window, serial); }
  return serial;
}

function record(state: SyncState, event: string, data: Record<string, unknown>): void {
  state.diag?.write({ lane: 'inventory', event, msg: '库存点击服务端同步', data });
}

function activeWindow(bot: Bot): Window { return bot.currentWindow ?? bot.inventory; }

/** Mirror the player rows that the server actually sent in the active container.
 * The window sync guard already mirrors the visible slots. The click guard
 * needs the same raw evidence after close, otherwise it can keep a pre-open
 * cursor/occupied slot and attempt to return an item that was already stowed.
 * This is NOT a complete window-0 packet and cannot acknowledge a click. */
function mirrorContainerSlots(bot: Bot, state: SyncState, window: Window, seq: number,
  items: unknown[], onlySlot?: number, cursor?: unknown): void {
  if (window === bot.inventory || window !== bot.currentWindow || window.id === 0
    || window.inventoryEnd - window.inventoryStart !== bot.inventory.inventoryEnd - bot.inventory.inventoryStart
    || (state.pending && state.pending.window !== window)) return;
  const player = state.authority.get(bot.inventory);
  if (!player) return;
  const first = window.inventoryStart;
  for (let slot = first; slot < window.inventoryEnd && slot < items.length; slot++) {
    if (onlySlot !== undefined && slot !== onlySlot) continue;
    if (items[slot] !== undefined) player.items[bot.inventory.inventoryStart + slot - first] = items[slot];
  }
  // Never create a player cursor from a carried container item. Closing the
  // container can put that item away automatically. A confirmed empty cursor
  // does invalidate an older one left behind in the inactive player window.
  if (cursor !== undefined && stackKey(cursor) === 'null') {
    player.cursor = cursor;
    bot.inventory.selectedItem = null;
  }
  player.seq = seq;
}

/**
 * 1.21.9+ set_player_inventory uses vanilla Inventory indices (0-8 hotbar, 9-35 main,
 * 36-39 armor feet-to-head, 40 offhand), not window 0 slot indices (36-44 hotbar, 9-35 main,
 * 5-8 armor head-to-feet, 45 offhand). Matches Mineflayer's inventory plugin mapping.
 */
function playerInventorySlotToWindow(slotId: number): number | null {
  if (!Number.isInteger(slotId) || slotId < 0 || slotId > 40) return null;
  if (slotId <= 8) return slotId + 36;
  if (slotId >= 36 && slotId <= 39) return 44 - slotId;
  if (slotId === 40) return 45;
  return slotId;
}

function applyAuthoritativeFrame(state: SyncState, window: Window, frame: {items: unknown[]; cursor: unknown}): void {
  const writable=window as unknown as {updateSlot(slot:number,item:Window['selectedItem']):void};
  frame.items.forEach((item,slot)=>writable.updateSlot(slot,state.decode!(item)));
  window.selectedItem=state.decode!(frame.cursor);
}

/** A fresh player snapshot after dispatch can restore access, never prove a closed container click. */
function reconcileClosedContainerClick(bot: Bot, state: SyncState, pending: PendingClick): boolean {
  if (!pending.sent || (pending.transfer && !pending.nativeSettled) ||
      pending.window === bot.inventory || activeWindow(bot) !== bot.inventory || !state.decode) return false;
  const frame = state.authority.get(bot.inventory);
  if (!frame || frame.fullSeq <= pending.sentSeq) return false;
  applyAuthoritativeFrame(state, bot.inventory, frame);
  state.phase = 'ready'; state.reason = undefined; state.pending = null;
  record(state, 'click-reconciled', { packetSeq: state.packetSeq, sentSeq: pending.sentSeq, slot: pending.slot,
    windowId: pending.window.id, recoveredWindowId: bot.inventory.id, fullSnapshotSeq: frame.fullSeq,
    windowClosedBeforeConfirm: true });
  pending.complete(new InventoryClickSyncError(
    '容器窗口已关闭，已按完整服务端背包快照恢复库存访问；本次点击未确认成功，未重试',
    'rollback', 'server'));
  return true;
}

/** A pickup can join the newly selected stack between prediction and
 * acknowledgement. This only proves a hand selection, never acquisition,
 * consumption, deposit, delivery, or the cause of the increased count. */
function selectedStackGrowth(bot:Bot, click:PendingClick, items:unknown[], differences:number[]) {
  const w=click.window, src=click.slot, dest=w.hotbarStart+click.button;
  if (!click.handSelection || click.mode!==2 || click.button<0 || click.button>8 ||
      w!==bot.inventory || bot.currentWindow || w.selectedItem || w.id!==0 ||
      !(src>=w.inventoryStart && src<w.hotbarStart) ||
      click.expectedSlots.size!==2 || click.beforeSlots.size!==2 ||
      differences.length!==1 || differences[0]!==dest ||
      click.expectedCursor!=='null' || click.beforeCursor!=='null') return;
  const key=click.expectedSlots.get(dest), fromHand=click.beforeSlots.get(dest);
  if (!key || key==='null' || !fromHand || click.beforeSlots.get(src)!==key ||
      click.expectedSlots.get(src)!==fromHand || stackKey(items[src])!==fromHand) return;
  const expected=JSON.parse(key) as {id:number;count:number};
  // Same-kind stacks make a refused swap plus a concurrent pickup ambiguous.
  if (!Number.isSafeInteger(expected.id) || expected.count!==click.handSelection.requested ||
      (fromHand!=='null' && JSON.parse(fromHand).id===expected.id)) return;
  const actual=items[dest] as {itemCount?:number}|null, local=w.slots[dest];
  const limit=bot.registry?.items?.[expected.id]?.stackSize;
  if (!actual || !local || !Number.isSafeInteger(limit) || !limit || limit<=1 ||
      !Number.isSafeInteger(actual.itemCount) || local.type!==expected.id || local.count!==actual.itemCount ||
      !(local.count>expected.count && local.count<=limit) ||
      stackKey({...actual,itemCount:expected.count})!==key) return;
  return local.count;
}

/** A complete authoritative frame may be finished by later slot/cursor packets. */
function confirmPendingClick(bot: Bot, state: SyncState, source: 'window_items' | 'set_slot', stateId: unknown): void {
  const pending = state.pending, window = activeWindow(bot), frame = state.authority.get(window);
  if (state.phase !== 'pending' || !pending?.sent || (pending.transfer && !pending.nativeSettled)
    || pending.window !== window || !frame
    || frame.fullSeq <= pending.sentSeq) return;
  const mismatchedSlots = [...pending.expectedSlots].filter(([slot, key]) => stackKey(frame.items[slot]) !== key)
    .map(([slot]) => slot);
  const cursorMatches = stackKey(frame.cursor) === pending.expectedCursor;
  const grew=cursorMatches && source==='window_items' && frame.fullSeq===frame.seq && pending.handSelection
    && mismatchedSlots.length ? selectedStackGrowth(bot,pending,frame.items,mismatchedSlots) : undefined;
  if (grew!==undefined && pending.handSelection) {
    pending.handSelection.confirmed=grew;
    record(state,'hand-selection-count-increase',{slot:pending.slot,destination:window.hotbarStart+pending.button,
      expected:pending.handSelection.requested,observed:grew,packetSeq:frame.seq,sentSeq:pending.sentSeq});
  } else if (mismatchedSlots.length || !cursorMatches) {
    if (source === 'window_items') record(state, 'click-snapshot-mismatch', { packetSeq: frame.seq,
      sentSeq: pending.sentSeq, windowId: window.id, windowSerial: windowSerial(state, window),
      slot: pending.slot, stateId, mismatchedSlots, cursorMatches,
      ...mismatchDetails(pending, frame, mismatchedSlots, cursorMatches) });
    // An empty, matching cursor after a full reply can be a declined move.
    // Allow late slot corrections before reconciling as *not confirmed*.
    if (cursorMatches && pending.expectedCursor === 'null' && mismatchedSlots.length
      && (pending.transfer || (window === bot.inventory && pending.slot >= window.inventoryStart
        && pending.slot < window.inventoryEnd && [0, 2, 4].includes(pending.mode)))) {
      pending.settleConflict?.(frame.seq);
    }
    return;
  }
  state.phase = 'ready'; state.reason = undefined; state.pending = null;
  // A following left click can be vetoed after Mineflayer predicted its
  // destination locally, but before it wrote a packet. Only an immediately
  // preceding, fully acknowledged player pickup can witness that prediction.
  if (source === 'window_items' && window === bot.inventory && pending.mode === 0 && pending.button === 0
    && pending.slot >= window.inventoryStart && pending.slot < window.inventoryEnd
    && pending.expectedSlots.get(pending.slot) === 'null' && pending.expectedCursor !== 'null') {
    state.lastPickupSeq = frame.fullSeq;
  }
  record(state, 'click-confirmed', { packetSeq: frame.seq, sentSeq: pending.sentSeq,
    windowId: window.id, windowSerial: windowSerial(state, window), slot: pending.slot, stateId, source });
  pending.complete();
}

/** Cursor-only packets use signed -1 or unsigned 255 in the 1.20.6 protocol. */
export function isInventoryCursorPacket(packet: { windowId?: number; slot?: number }): boolean {
  return (packet.windowId === -1 || packet.windowId === 255) && packet.slot === -1;
}

export function installInventoryClickSync(bot: Bot, diag?: MinecraftLog): void {
  const installed = states.get(bot);
  if (installed) { installed.diag ??= diag; return; }
  if (bot.supportFeature?.('stateIdUsed') !== true) return;
  const state: SyncState = { phase: 'ready', packetSeq: 0, windows: new WeakMap(), windowSerial: 0,
    transportSeq: 0, authority: new WeakMap(), pending: null, click: bot.clickWindow.bind(bot), diag };
  states.set(bot, state);
  const decode = (raw: unknown): Window['selectedItem'] => {
    if (!state.decode) {
      const factory = require(require.resolve('prismarine-item', { paths: [require.resolve('mineflayer')] })) as
        (registry: Bot['registry']) => { fromNotch(value: unknown): Window['selectedItem'] };
      state.decode = factory(bot.registry).fromNotch;
    }
    return state.decode(raw);
  };
  bot.clickWindow = (async (slot, button, mode) => {
    assertInventoryClicksReady(bot);
    guardContainerClick(bot.currentWindow, slot, mode);
    await state.click(slot, button, mode);
  }) as Bot['clickWindow'];
  const client = bot._client as unknown as {
    write(name: string, packet: Packet): void;
    on(name: string, listener: (packet: Packet, meta?: { name?: string }) => void): void;
  };
  const write = client.write.bind(client);
  client.write = (name, packet): void => {
    const seq = ++state.packetSeq;
    const pending = state.pending;
    if (name === 'window_click' && state.phase === 'quarantined') assertInventoryClicksReady(bot);
    if (name === 'window_click' && pending?.transfer && !pending.nativeSettled) {
      // Mineflayer's deposit/withdraw closes over its private clickWindow. Its
      // promise alone only proves prediction. Capture the last write per slot,
      // including the source and any return of untransferred items.
      if (state.phase !== 'pending' || activeWindow(bot) !== pending.window ||
          packet.windowId !== pending.window.id || packet.mode !== 0 || !Array.isArray(packet.changedSlots)
          || !Number.isInteger(packet.slot) || (packet.slot as number) < 0 || packet.cursorItem === undefined)
        throw new InventoryClickSyncError('搬物期间窗口或点击类型变化，停止余下操作', 'window-replaced');
      // The native mover awaits locally predicted clicks. A cursor swap
      // cycle can therefore starve timers (including our regular ACK timeout).
      // Stop before another packet in a repeated A/B loop. Count is part of
      // the stack key, so ordinary right-click splitting still makes progress.
      const signature=JSON.stringify([packet.slot,packet.mouseButton,stackKey(packet.cursorItem),
        (packet.changedSlots as Array<{location:number;item:unknown}>).map(c=>[c.location,stackKey(c.item)])]);
      const trail=pending.transfer.recent;
      if(pending.transfer.clicks>=256||(trail.length===4&&signature===trail[0]&&
          signature===trail[2]&&trail[1]===trail[3])){
        record(state,'transfer-interrupted',{windowId:pending.window.id,slot:packet.slot,clicks:pending.transfer.clicks});
        throw new InventoryClickSyncError('窗口搬物未继续推进，停止点击，等待服务端确认。','rollback');
      }
      if(trail.length===4)trail.shift();
      trail.push(signature);
      const frame = state.authority.get(pending.window);
      for (const change of packet.changedSlots as Array<{ location: number; item: unknown }>) {
        if (!pending.beforeSlots.has(change.location) && frame)
          pending.beforeSlots.set(change.location, stackKey(frame.items[change.location]));
        pending.expectedSlots.set(change.location, stackKey(change.item));
      }
      pending.transfer.clicks++;
      pending.transfer.previousStateId = packet.stateId as number | undefined;
      pending.slot = packet.slot as number;
      pending.button = packet.mouseButton as number;
      pending.sent = true; pending.sentSeq = seq;
      pending.expectedCursor = stackKey(packet.cursorItem);
      // Request the complete result on the existing final click, never add a click.
      if (pending.expectedCursor === 'null') packet.stateId = -1;
    } else if (name === 'window_click' && pending) {
      // A native click can wait (for example after digging) before writing.
      // Revalidate the originating operation at this actual dispatch boundary.
      const matchesClick = () => !pending.sent && activeWindow(bot) === pending.window && packet.windowId === pending.window.id
        && packet.slot === pending.slot && packet.mouseButton === pending.button && packet.mode === pending.mode;
      try { pending.beforeDispatch?.(); }
      catch (error) {
        if (pending.localPlacement === 'inline' && state.phase === 'pending' && matchesClick()
          && seq === pending.createdSeq + 1 && state.packetSeq === seq) pending.localPlacement = 'vetoed';
        throw error;
      }
      if (!matchesClick()) {
        state.phase = 'quarantined'; state.reason = '窗口变化或有并发库存点击';
        const error = new InventoryClickSyncError(state.reason, 'window-replaced');
        pending.complete(error);
        throw error;
      }
      const slots = packet.changedSlots as Array<{ location: number; item: unknown }>;
      const frame = state.authority.get(pending.window);
      const cursorOnly = pending.slot === -999 && pending.mode === 0;
      if (cursorOnly && (!frame || slots.length !== 0))
        throw new InventoryClickSyncError('窗口外丢弃预期仅改变光标；未发送本次点击', 'rollback');
      pending.sent = true; pending.sentSeq = seq;
      pending.beforeSlots = new Map(cursorOnly && frame
        ? frame.items.map((item, slot) => [slot, stackKey(item)])
        : frame ? slots.map(slot => [slot.location, stackKey(frame.items[slot.location])]) : []);
      // An emptied cursor alone could mean that a plugin moved the item into
      // a slot. For an outside drop, verify the window slots are unchanged.
      pending.expectedSlots = cursorOnly ? pending.beforeSlots : new Map(slots.map(slot => [slot.location, stackKey(slot.item)]));
      pending.expectedCursor = stackKey(packet.cursorItem);
      pending.beforeCursor = frame ? stackKey(frame.cursor) : undefined;
      const previousStateId = packet.stateId;
      // A state mismatch executes the click and asks Vanilla/Paper for the complete result.
      // This is the same click, with no retry or additional inventory operation.
      packet.stateId = -1;
      record(state, 'click-barrier', { packetSeq: seq, windowId: pending.window.id,
        windowSerial: windowSerial(state, pending.window), slot: pending.slot, previousStateId,
        mode: pending.mode, button: pending.button, touchedSlots: slots.map(slot => slot.location),
        ...(cursorOnly ? { cursorOnly: true } : {}) });
    }
    write(name, packet);
  };
  client.on('set_slot', (packet) => {
    const seq = ++state.packetSeq;
    const window = activeWindow(bot);
    if (isInventoryCursorPacket(packet) && packet.item !== undefined) {
      window.selectedItem = decode(packet.item);
      const frame = state.authority.get(window);
      if (frame) {
        frame.cursor = structuredClone(packet.item); frame.seq = seq;
        mirrorContainerSlots(bot, state, window, seq, [], undefined, frame.cursor);
      }
      confirmPendingClick(bot, state, 'set_slot', packet.stateId);
    } else {
      const target = packet.windowId === 0 ? bot.inventory : packet.windowId === window.id ? window : null;
      const frame = target ? state.authority.get(target) : undefined;
      if (frame && typeof packet.slot === 'number' && packet.slot >= 0 && packet.item !== undefined) {
        frame.items[packet.slot] = structuredClone(packet.item); frame.seq = seq;
        if (target) mirrorContainerSlots(bot, state, target, seq, frame.items, packet.slot);
        if (target === window) confirmPendingClick(bot, state, 'set_slot', packet.stateId);
      }
    }
  });
  // Modern protocols moved the cursor to a dedicated packet. Native 4.39.0
  // handles player slots but not this cursor, so keep the exact same barrier.
  client.on('set_cursor_item', (packet) => {
    if (packet.contents === undefined) return;
    const seq = ++state.packetSeq, window = activeWindow(bot);
    window.selectedItem = decode(packet.contents);
    const frame = state.authority.get(window);
    if (frame) {
      frame.cursor = structuredClone(packet.contents); frame.seq = seq;
      mirrorContainerSlots(bot, state, window, seq, [], undefined, frame.cursor);
    }
    confirmPendingClick(bot, state, 'set_slot', undefined);
  });
  // 1.21.9+ Paper/Vanilla sends server-initiated player inventory updates via
  // set_player_inventory instead of set_slot. Keep the authoritative player frame
  // updated so outside cursor drops (slot -999) compare against real current slots.
  client.on('set_player_inventory', (packet) => {
    if (packet.contents === undefined || typeof packet.slotId !== 'number') return;
    const windowSlot = playerInventorySlotToWindow(packet.slotId);
    if (windowSlot === null) return;
    const seq = ++state.packetSeq;
    const frame = state.authority.get(bot.inventory);
    if (frame && windowSlot < frame.items.length) {
      frame.items[windowSlot] = structuredClone(packet.contents);
      frame.seq = seq;
      if (activeWindow(bot) === bot.inventory) confirmPendingClick(bot, state, 'set_slot', undefined);
    }
  });
  client.on('window_items', (packet) => {
    const seq = ++state.packetSeq;
    const window = activeWindow(bot);
    const target = packet.windowId === 0 ? bot.inventory : window.id === packet.windowId ? window : null;
    if (!target) return;
    if (packet.carriedItem !== undefined) target.selectedItem = decode(packet.carriedItem);
    const items = packet.items as unknown[];
    const previousFrame = state.authority.get(target);
    if (previousFrame && items) {
      items.forEach((item, slot) => { previousFrame.items[slot] = structuredClone(item); });
      if (packet.carriedItem !== undefined) previousFrame.cursor = structuredClone(packet.carriedItem);
      previousFrame.seq = seq;
    }
    if (!items || items.length < target.slots.length || packet.carriedItem === undefined) return;
    const frame = { seq, fullSeq: seq, items: structuredClone(items), cursor: structuredClone(packet.carriedItem) };
    state.authority.set(target, frame);
    mirrorContainerSlots(bot, state, target, seq, frame.items, undefined, frame.cursor);
    // A full player snapshot can also race with the local close. Keep it for
    // rollback, but never unlock an active container based on player slots.
    if (target !== window) return;
    const pending = state.pending;
    if (pending && !pending.sent) {
      if (state.phase === 'quarantined' && pending.nativeSettled) restoreUnsentInventoryClick(bot, state, pending);
      return;
    }
    if (pending && seq <= pending.sentSeq) return;
    if (pending && reconcileClosedContainerClick(bot, state, pending)) return;
    // The failed operation has already returned. A later complete server view
    // can restore inventory access without claiming that the click succeeded.
    // Once the one click packet is sent, the pinned Mineflayer clickWindow only
    // waits for result-slot events; an unchanged crafting result can keep that
    // promise pending forever. It cannot send a second click. A fresh complete
    // server frame therefore releases this failed operation even if that passive
    // wait remains pending. Unsent delayed clicks keep the stricter guard above.
    if (state.phase === 'quarantined' && pending?.sent && (!pending.transfer || pending.nativeSettled)) {
      state.phase = 'ready'; state.reason = undefined; state.pending = null;
      record(state, 'click-recovered', { packetSeq: seq, windowId: window.id,
        windowSerial: windowSerial(state, window), failedSentSeq: pending.sentSeq });
      return;
    }
    if (pending && target === pending.window) {
      // A late frame from an earlier click is insufficient until its touched
      // slots and cursor match this click, including later server updates.
      confirmPendingClick(bot, state, 'window_items', packet.stateId);
    } else if (state.phase === 'quarantined') {
      state.phase = 'ready'; state.reason = undefined; state.pending = null;
      record(state, 'click-recovered', { packetSeq: seq, windowId: window.id, windowSerial: windowSerial(state, window) });
    }
  });
  const onOpen = (packet: Packet): void => {
    const seq = ++state.packetSeq;
    const window = bot.currentWindow;
    record(state, 'window-open-event', { packetSeq: seq, windowId: packet.windowId,
      inventoryType: packet.inventoryType, windowTitle: typeof packet.windowTitle === 'string' ? packet.windowTitle.slice(0, 160) : undefined,
      windowSerial: window ? windowSerial(state, window) : null });
    if (state.pending && window !== state.pending.window) {
      state.phase = 'quarantined'; state.reason = '未决点击期间窗口被替换';
      state.pending.complete(new InventoryClickSyncError(state.reason, 'window-replaced'));
    }
  };
  client.on('open_window', onOpen);
  client.on('open_horse_window', onOpen);
  client.on('close_window', (packet) => {
    ++state.packetSeq;
    record(state, 'window-close-event', { packetSeq: state.packetSeq, windowId: packet.windowId });
    if (state.pending) {
      state.phase = 'quarantined'; state.reason = '未决点击期间窗口被服务端关闭';
      state.pending.complete(new InventoryClickSyncError(state.reason, 'window-replaced'));
    }
  });
  client.on('packet', (packet, meta) => {
    const seq = ++state.transportSeq;
    if (!['open_window', 'open_horse_window', 'close_window'].includes(meta?.name ?? '')) return;
    const window = bot.currentWindow;
    record(state, 'window-packet-raw', { transportSeq: seq, packetName: meta?.name, windowId: packet.windowId,
      windowSerial: window ? windowSerial(state, window) : null });
  });
  onConnectionEnd(bot, () => {
    state.lastPickupSeq = undefined;
    if (!state.pending) return;
    state.phase = 'quarantined'; state.reason = '连接结束，库存点击未完成';
    state.pending.complete(new InventoryClickSyncError(state.reason, 'quarantined'));
  });
}

/** No server reply is due for a synchronous veto. The older frame is usable
 * only if the whole view agreed immediately before the prediction, down to
 * stack components and cursor. Any intervening packet disarms this path. */
function canUndoPlacement(bot: Bot, state: SyncState, click: PendingClick): boolean {
  const w = click.window;
  if (!click.beforeDispatch || w !== bot.inventory || click.mode !== 0 || click.button !== 0
    || click.slot < w.inventoryStart || click.slot >= w.inventoryEnd || !w.selectedItem
    || state.lastPickupSeq !== click.createdSeq || !state.decode) return false;
  const frame = state.authority.get(w);
  if (!frame || frame.fullSeq !== click.createdSeq || frame.items.length !== w.slots.length) return false;
  const matches = (local: Window['selectedItem'], raw: unknown) => {
    const actual = state.decode!(raw);
    return actual && local ? actual.count === local.count && sameInventoryStack(actual, local) : !actual && !local;
  };
  return matches(w.selectedItem, frame.cursor) && frame.items.every((item, i) => matches(w.slots[i], item));
}

/** A delayed native click must settle before a newer window snapshot can release its reservation. */
function restoreUnsentInventoryClick(bot: Bot, state: SyncState, pending: PendingClick): void {
  if (pending.sent || !pending.nativeSettled || state.pending !== pending || state.phase !== 'quarantined') return;
  const window = activeWindow(bot);
  const frame = state.authority.get(window);
  if (!frame || !state.decode) return;
  const localVeto = pending.localPlacement === 'vetoed' && pending.window === window
    && state.packetSeq === pending.createdSeq + 1 && frame.fullSeq === pending.createdSeq
    && state.lastPickupSeq === pending.createdSeq;
  if (!localVeto && frame.fullSeq <= pending.createdSeq) return;
  // A blocked native closure may already have changed the local window optimistically.
  // Reapply the complete server view and every subsequent server slot/cursor update.
  applyAuthoritativeFrame(state,window,frame);
  state.phase = 'ready'; state.reason = undefined; state.pending = null;
  record(state, 'click-unsent-recovered', { packetSeq: state.packetSeq, snapshotSeq: frame.seq, localVeto,
    windowId: window.id, windowSerial: windowSerial(state, window) });
}

// Learn only from an authoritative *unchanged* number-key exchange. This is a
// destination preference for the next operation, never permission to retry.
const refusedDestinations = new WeakMap<Window, Map<number, { stack: string; until: number }>>();
function destinationKey(w: Window, slot: number) {
  const item = w.slots[slot];
  return item ? inventoryStackKind(item) + ':' + item.count : 'empty';
}
export function refusedHotbarDestination(window: Window, slot: number, now = Date.now()) {
  const cache = refusedDestinations.get(window), entry = cache?.get(slot);
  if (!entry) return false;
  if (entry.until > now && entry.stack === destinationKey(window, slot)) return true;
  cache!.delete(slot);
  return false;
}

export function assertStorageWritable(win?: { title?: unknown } | null): void {
  if (viewOnlyWindow(win?.title))
    throw new SkillBlocked(VIEW_ONLY_NOTE, [], 'local', 'storage-read-only', { retryable: false });
}

// Shift-click from the player side also targets storage. Ordinary clicks on
// the player's own slots (in particular returning a cursor stack) remain legal.
function guardContainerClick(win: Window | null, slot: number, mode: number): void {
  if (win && slot >= 0 && (slot < win.inventoryStart || mode === 1 || mode === 6)) assertStorageWritable(win);
}

export async function clickInventoryConfirmed(bot: Bot, slot: number, button: number, mode: number,
  expectedWindow?: Window, beforeDispatch?: () => void, handSelection?: HandSelection): Promise<void> {
  guardContainerClick(bot.currentWindow, slot, mode);
  installInventoryClickSync(bot);
  const state = states.get(bot);
  if (!state) { await bot.clickWindow(slot, button, mode); return; }
  return dispatchConfirmed(bot, state, slot, button, mode, expectedWindow, beforeDispatch, handSelection);
}

/** Retain the native transfer strategy, but do not close or credit a chest
 * until the actual touched slots and cursor have a post-dispatch witness. */
export async function confirmContainerTransfer(bot: Bot, window: Window, transfer: () => Promise<void>): Promise<void> {
  assertStorageWritable(window);
  const state = states.get(bot);
  if (!state) return transfer();
  if (window !== bot.currentWindow || !window.id)
    throw new InventoryClickSyncError('搬物窗口已被替换，未发出点击', 'window-replaced');
  return dispatchConfirmed(bot, state, -1, 0, 0, window, undefined, undefined, transfer);
}

async function dispatchConfirmed(bot: Bot, state: SyncState, slot: number, button: number, mode: number,
  expectedWindow?: Window, beforeDispatch?: () => void, handSelection?: HandSelection,
  transfer?: () => Promise<void>): Promise<void> {
  assertInventoryClicksReady(bot);
  const window = activeWindow(bot);
  if (expectedWindow && expectedWindow !== window) throw new InventoryClickSyncError('合成期间窗口实例被替换，停止后续点击', 'window-replaced');
  installInventoryComponentPrediction(bot, window);
  installInventoryOffhandPrediction(bot, window);
  let complete!: (error?: Error) => void;
  const confirmation = new Promise<void>((resolve, reject) => {
    complete = (error): void => { if (error) reject(error); else resolve(); };
  });
  const pending: PendingClick = { window, sent: false, sentSeq: 0, slot, button, mode, beforeDispatch, handSelection,
    nativeSettled: false, createdSeq: state.packetSeq, expectedSlots: new Map(), beforeSlots: new Map(),
    expectedCursor: 'null', complete };
  if (transfer) pending.transfer = { clicks: 0, recent:[] };
  if (canUndoPlacement(bot, state, pending)) pending.localPlacement = 'inline';
  state.phase = 'pending'; state.pending = pending;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  const expire = (stableSeq?: number) => {
    if (state.pending !== pending || state.phase !== 'pending') return;
    const { slot, button, mode } = pending;
    if (stableSeq !== undefined && (!pending.nativeSettled || activeWindow(bot) !== window
      || state.authority.get(window)?.seq !== stableSeq || !state.decode)) return;
    if (reconcileClosedContainerClick(bot, state, pending)) return;
    const frame = state.authority.get(window);
    const fullAfterDispatch = pending.sent && !!frame && frame.fullSeq > pending.sentSeq;
    const mismatchedSlots = fullAfterDispatch
      ? [...pending.expectedSlots].filter(([index, key]) => stackKey(frame!.items[index]) !== key).map(([index]) => index) : [];
    const cursorMatches = fullAfterDispatch ? stackKey(frame!.cursor) === pending.expectedCursor : null;
    if (fullAfterDispatch && activeWindow(bot)===window && state.decode && (!transfer || pending.nativeSettled)) {
      // A denied/modified click can return its complete authoritative frame
      // before this deadline. It need not push a second identical frame later.
      // Finish this operation as failed, reconcile local prediction and permit
      // a new explicit operation. Never replay the sent click or report success.
      applyAuthoritativeFrame(state,window,frame!);
      state.phase='ready';state.reason=undefined;state.pending=null;
      const dest = window.hotbarStart + button;
      if (window === bot.inventory && mode === 2 && button >= 0 && button < 9 &&
          slot >= window.inventoryStart && slot < window.hotbarStart &&
          cursorMatches && pending.expectedCursor === 'null' && pending.beforeCursor === 'null' &&
          mismatchedSlots.includes(dest) && mismatchedSlots.includes(slot) &&
          [slot,dest].every(i => pending.beforeSlots.get(i) === stackKey(frame!.items[i]))) {
        let denied = refusedDestinations.get(window);
        if (!denied) refusedDestinations.set(window, denied = new Map());
        denied.set(dest, {stack: destinationKey(window, dest), until: Date.now()+120_000});
        record(state,'swap-destination-held',{slot:dest,windowId:window.id,holdMs:120_000});
      }
      record(state,'click-reconciled',{packetSeq:state.packetSeq,sentSeq:pending.sentSeq,slot,windowId:window.id,
        early:stableSeq!==undefined,fullSnapshotSeq:frame!.fullSeq,mismatchedSlots,cursorMatches,...mismatchDetails(pending,frame!,mismatchedSlots,cursorMatches!)});
      complete(new InventoryClickSyncError('服务端已返回完整库存状态，但与本次点击预测不同；本次操作未确认成功，已同步服务端状态并恢复后续库存访问，未重试','rollback','server'));
      return;
    }
    state.phase = 'quarantined'; state.reason = `点击窗口${window.id}槽${slot}后服务端未在 ${INVENTORY_CLICK_CONFIRM_MS}ms 内确认预期结果`;
    if (fullAfterDispatch) state.reason += `；已收到完整快照，但${mismatchedSlots.length ? `槽位${mismatchedSlots.join('、')}不一致` : '槽位已匹配'}、${cursorMatches ? '光标已匹配' : '光标不一致'}`;
    else state.reason += '；尚缺本次派发后的完整槽位和光标快照';
    record(state, 'click-quarantined', { packetSeq: state.packetSeq, sentSeq: pending.sentSeq, slot, windowId: window.id,
      fullAfterDispatch, fullSnapshotSeq: frame?.fullSeq ?? null, mismatchedSlots, cursorMatches,
      ...(fullAfterDispatch ? mismatchDetails(pending, frame!, mismatchedSlots, cursorMatches!) : {}) });
    complete(new InventoryClickSyncError(`${state.reason}，暂停库存点击并保留材料游标`, 'quarantined'));
  };
  const timer = setTimeout(expire, INVENTORY_CLICK_CONFIRM_MS);
  pending.settleConflict = (seq) => {
    clearTimeout(settleTimer);
    // Wait at least seven game ticks, or two measured round trips plus
    // scheduling margin. No full response or uncertain cursor keeps the
    // original deadline. Every relevant update supersedes the earlier one.
    const ping = bot.player?.ping;
    const wait = Math.max(350, Math.min(1500, 150 + 2 * (Number.isFinite(ping) && ping > 0 ? ping : 150)));
    settleTimer = setTimeout(() => expire(seq), wait);
  };
  // Mineflayer can resolve optimistically or keep waiting for an unchanged result slot.
  // Neither determines the result of this server snapshot barrier.
  let native: Promise<void>;
  try { native = transfer ? transfer() : state.click(slot, button, mode); }
  catch (error) { native = Promise.reject(error); }
  if (pending.localPlacement === 'inline') pending.localPlacement = undefined;
  const finishTransfer = (nativeError?: unknown) => {
    pending.nativeSettled = true;
    if (state.pending !== pending) return;
    if (state.phase !== 'pending') {
      // Only a settled native transfer can no longer dispatch another click.
      if (!pending.sent) restoreUnsentInventoryClick(bot, state, pending);
      else if (!reconcileClosedContainerClick(bot, state, pending) && state.decode && activeWindow(bot) === window) {
        const frame = state.authority.get(window);
        if (frame && frame.fullSeq > pending.sentSeq) {
          applyAuthoritativeFrame(state, window, frame);
          state.pending = null; state.phase = 'ready'; state.reason = undefined;
        }
      }
      return;
    }
    if (!pending.sent) {
      state.phase = 'ready'; state.pending = null;
      complete(nativeError instanceof Error ? nativeError :
        new InventoryClickSyncError('窗口搬物未发出点击，未确认物品变化', 'rollback'));
      return;
    }
    record(state,'click-barrier',{packetSeq:pending.sentSeq,windowId:window.id,windowSerial:windowSerial(state,window),
      slot:pending.slot,mode:pending.mode,button:pending.button,touchedSlots:[...pending.expectedSlots.keys()],
      previousStateId:pending.transfer?.previousStateId,nativeClicks:pending.transfer?.clicks});
    // A partial transfer can throw after the last synchronous prediction.
    // Keep that error, but first recover the authoritative result.
    if (nativeError !== undefined) pending.complete = error => complete(error ??
      (nativeError instanceof Error ? nativeError : new Error(String(nativeError))));
    confirmPendingClick(bot,state,'window_items',undefined);
  };
  void native.then(() => {
    if (transfer) return finishTransfer();
    pending.nativeSettled = true;
    if (!pending.sent) {
      state.phase = 'quarantined'; state.reason = '原生点击尚未发出，保留库存同步屏障';
      complete(new InventoryClickSyncError(state.reason, 'quarantined'));
      restoreUnsentInventoryClick(bot, state, pending);
    }
  }).catch((error: unknown) => {
    if (transfer) return finishTransfer(error);
    pending.nativeSettled = true;
    if (state.pending !== pending) return;
    state.phase = 'quarantined'; state.reason = String(error);
    complete(error instanceof Error ? error : new Error(String(error)));
    restoreUnsentInventoryClick(bot, state, pending);
  });
  try { await confirmation; } finally { clearTimeout(timer); clearTimeout(settleTimer); }
}

/** Restore a server-confirmed cursor before recipe admission counts the player inventory. */
export async function resumeInventoryCursor(bot: Bot, beforeDispatch?: () => void): Promise<void> {
  beforeDispatch?.();
  assertInventoryClicksReady(bot);
  const window = activeWindow(bot);
  for (let attempt = 0; window.selectedItem && attempt <= window.inventoryEnd - window.inventoryStart; attempt++) {
    beforeDispatch?.();
    const cursor = window.selectedItem;
    let dest: number | null = null;
    for (let slot = window.inventoryStart; slot < window.inventoryEnd; slot++) {
      const item = window.slots[slot];
      if (item && item.count < item.stackSize && sameInventoryStack(item, cursor)) { dest = slot; break; }
      if (!item && dest === null) dest = slot;
    }
    if (dest === null) throw new InventoryClickSyncError(
      `背包没有位置归还服务端游标物品。 ${inventoryCursorRecoveryHint(cursor)}`, 'rollback');
    await clickInventoryConfirmed(bot, dest, 0, 0, window, beforeDispatch);
    beforeDispatch?.();
  }
  if (window.selectedItem) throw new InventoryClickSyncError('服务端游标仍未归位，暂停配方预检', 'rollback');
}
