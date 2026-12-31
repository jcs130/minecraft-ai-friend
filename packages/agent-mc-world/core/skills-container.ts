import { coldFoodInput, foodPreparation, spareWheat } from './vanilla-food.ts';
/**
 * 进出容器与工作站:pickup、toss、stow、take、smelt、enchant、brew、transit。
 *
 * 每一次存取都以回读槽位为准;开窗与账本在 containers.ts。
 */
import type { Bot } from 'mineflayer';
import { TOSS_SETTLE_MS } from './discard-policy.ts';
import { furnaceSources } from './craft-product.ts';
import { mealExcluded } from './auto-meal.ts';
import { emergencyTakeGuard } from './emergency-supply.ts';
import { carriedItemVariant } from './carried-inventory.ts';
import { planStowTransfer, stationBagRoom, transferInventoryStackConfirmed, discardCursorConfirmed, discardInventorySlotConfirmed } from './inventory-transfer.ts';
import { assertInventoryClicksReady, clickInventoryConfirmed, inventoryClickState, inventoryCursorRecoveryHint,
  assertStorageWritable, confirmContainerTransfer, isInventoryClickError, resumeInventoryCursor } from './inventory-click-sync.ts';
import pathfinderPkg from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { localBoatHint } from './boat-recovery.ts';
import { isAnyBoatEntityName } from './boat-entities.ts';
import {
  INVENTORY_SLOTS, awaitInvConfirm, invCount, invCountIn, invGains, invGainsSplit, invSnapshot,
  heldInventoryCursor, itemAsked, itemIdHint, itemPredOf, lootNote, storageSelectorHint, missingTossItem, moveExactSlot, noSuchItem, playerInvIn, type InvItem,
  type InvPred,
} from './inventory.ts';
import { isSpawnAnchorBlock } from './policy.ts';
import { roman, zhDimension, zhEnchant, zhEntity, zhName } from './names.ts';
import { Aborted, SkillBlocked, SkillNoop, checkAbort, sleep, type SkillContext } from './skill-context.ts';
import { AIR_NAMES, LIQUIDS, blockAtCell, cellKeyOf, cellText, dimensionOf, feetOf, resolveAt, unloadedApproachNote } from './cell-facts.ts';
import { droppedStackOf, type ItemStack } from './terrain.ts';
import { flushActionAim } from './action-orientation.ts';
import { CONTAINER_FIND, FURNACE_KINDS, matchItemName, matchMaterialName, qualifiedItemKey } from './chests.ts';
import { assertBlockVisibleForInteraction, dropGoal, gotoGoal, reachCell } from './travel.ts';
import { type SkillCall } from './skills.ts';
import { itemMatchesPick, pickMissText, pickTargetOf, pickedText, type PickTarget } from './item-pick.ts';
import {
  AUTO_CONTAINER_OPEN_LIMIT, clearStorageMenu, clearStorageWriteFailure, containerStacks,
  findContainers, furnaceDoneAt, furnaceReadings, noContainerNearby, openContainerBlock, openNearbyContainer, reachStorageCell,
  openWindowGuarded, orderForStow, orderForTake, rememberTakeMiss, takeShortageText, rememberChest, refreshObservedWindow, rememberNonStorageMenu, nextFurnaceOutputWaitMs,
  rememberStorageAccessFailure, rememberStorageWriteFailure, slotStack, smeltPerItemMs,
  BREW_BOTTLE_SLOTS, BREW_FUEL_SLOT, BREW_INPUT_SLOT, BREW_PROP_FUEL, BREW_PROP_TIME,
  brewStandText, potionText, windowProp, WINDOW_SETTLE_MS,
  type GenericWindow,
} from './containers.ts';
import { openEntityStorageWindow, StorageOpenError } from './storage-window.ts';
import { contentsText, zhErrorText } from './receipt.ts';
import { ShowPacer } from './show.ts';
import { type Anchor, type Cell } from './geometry.ts';
import { FURNACE_STATION, dropCapacityIssue, ensureStation, type Station, type StationAt } from './placement.ts';
import { readEnchants, type ItemEnchant } from './item-facts.ts';
import { classifyItem } from './item-categories.ts';
import { itemCustomName } from './item-display.ts';
import { readWorldIdentity, worldDimensionOf } from './world-scope.ts';
import { portableStorageAdvice } from './storage-relief.ts';
import { meleeWeaponScore } from './item-categories.ts';
import { normalizeDimension } from './escape.ts';
import { consumesOpenWindow, entityStorageKind, selectionMenuTitle } from './window-semantics.ts';
import {
  detectNestedContainerMenu, formatNestedContainerMenuHint, stowToNestedContainerMenu, takeFromNestedContainerMenu,
  type NestedContainerMenu, type NestedSightedMatch,
} from './nested-container-menu.ts';
import { carriedBoatUseHint } from './water-voyage.ts';
import { containerReadConfirmed, inventoryReadConfirmed } from './inventory-window-sync.ts';
import { withdrawStack } from './container-withdraw.ts';
import { observedEntity } from './perception-sight.ts';
import { enchantOnceConfirmed } from './enchantment-confirm.ts';
import { approachContainer, ContainerWaterApproachBlocked } from './container-water-footing.ts';
import type { StepDecision } from './step-decision.ts';

const { goals } = pathfinderPkg;

/** 这一步净增的东西里哪些是重生锚(床/重生锚的物品形态) */
export function gainedAnchors(before: Map<string, number>, bot: Bot): string[] {
  const out: string[] = [];
  for (const [name, n] of invSnapshot(bot)) {
    if (n > (before.get(name) ?? 0) && isSpawnAnchorBlock(name)) out.push(zhName(name));
  }
  return out;
}

/** 床或重生锚进入、离开背包时，报告物品形态，并提示重生点依赖已放置且有效的床或锚。 */
export function anchorInHandNote(bot: Bot, ctx: SkillContext, names: string[], verb: string): string {
  if (names.length === 0) return '';
  const anchor = ctx.spawnAnchor?.();
  const where = anchor
    ? `(重生点记在${anchor.dimension ? zhDimension(anchor.dimension) : '维度未明'} `
      + `${cellText({ x: Math.floor(anchor.x), y: Math.floor(anchor.y), z: Math.floor(anchor.z) })})`
    : '(现在已经没有个人重生点了)';
  return ` —— ${verb}的${names.join('、')}是你的重生锚${where},它已经不在原来那一格摆着了,` +
    '重生点随之作废;放回去再睡一次才算数。';
}

export async function skillPickup(bot: Bot, ctx: SkillContext, item?: string): Promise<string> {
  const before = invSnapshot(bot);
  // 刚打死的东西掉落物实体还没生成:先等一小会儿再判"附近有没有"
  await sleep(500);
  let walked = 0;
  let capacityStop: string | null = null;
  const attempted = new Set<string>();
  for (let i = 0; i < 8; i++) {
    checkAbort(ctx);
    const me = bot.entity.position;
    let nearest: { id: string; pos: { x: number; y: number; z: number }; d: number } | null = null;
    for (const id of Object.keys(bot.entities)) {
      if (attempted.has(id)) continue;
      const e = bot.entities[id];
      if (!e?.position || e.isValid === false) continue;
      const stack = droppedStackOf(e, bot.registry?.items);
      if (!stack) continue;
      if (item && !matchItemName(item, stack.name, bot?.registry)) continue;
      // An explicit item request can recover a discarded item; an unqualified
      // loot sweep must not walk straight back to our own recent discard.
      if (!item && isRecentDiscard(bot, e)) continue;
      const d = e.position.distanceTo(me);
      if (d > 24 || (nearest && d >= nearest.d)) continue;
      const issue = dropCapacityIssue(bot, [stack.name], ctx.inventorySynced);
      if (issue) { capacityStop = issue; continue; }
      nearest = { id, pos: e.position, d };
    }
    if (!nearest) break;
    attempted.add(nearest.id);
    await gotoGoal(bot, new goals.GoalNear(nearest.pos.x, nearest.pos.y, nearest.pos.z, 0.5), ctx).catch((err) => {
      if (err instanceof Aborted) throw err;
      checkAbort(ctx);
    });
    walked++;
    await sleep(300);
    checkAbort(ctx);
  }
  const anchorNote = anchorInHandNote(bot, ctx, gainedAnchors(before, bot), '捡起来');
  // 指定物品时，验收按同一匹配规则区分目标增量与沿途拾得。
  if (item !== undefined) {
    const { wanted, alongside } = invGainsSplit(before, bot, item);
    const along = alongside.length > 0 ? `;顺手带进包的:${alongside.join('、')}` : '';
    if (wanted.length > 0) return `捡了 ${wanted.join('、')}${along}${anchorNote}`;
    if (alongside.length > 0) {
      throw new SkillBlocked(`没捡到${zhName(item)}${along.replace(/^;/, ',')}${anchorNote}`);
    }
  }
  const gains = invGains(before, bot);
  if (gains.length > 0) return `捡了 ${gains.join('、')}${anchorNote}`;
  if (capacityStop && !walked) throw new SkillBlocked(capacityStop);
  const boat = !item || isAnyBoatEntityName(item) ? localBoatHint(bot) : '';
  const hint = boat ? `；${boat}` : '';
  if (walked > 0) {
    const occupied = bot.inventory.items().length;
    throw new SkillBlocked(`尝试靠近 ${walked} 处掉落物,一样都没进包;当前主背包占用 ${occupied}/${INVENTORY_SLOTS},空 ${Math.max(0, INVENTORY_SLOTS - occupied)} 格${hint}`);
  }
  // 地上本来就没有可捡的 = 无事可做,不是没做成(见 SkillNoop)
  throw new SkillNoop((item ? `附近没有${zhName(item)}掉落物,包里也没多出什么` : '附近没有掉落物,包里也没多出什么') + hint);
}

/**
 * 抛远的落点找多远(格)。原版丢出的物品初速 0.3 格/刻沿视线、另加 0.1 向上,空中每刻
 * 重力 0.04、阻力 0.98,落地摩擦 0.6:平扔停在约 3.3 格外,抬头 40° 约 3.7 格外,所以
 * 4 格是优先选择的开阔长度，不是允许丢弃的前提；狭窄或未知现场仍允许调用方丢弃。
 * 拾取和库存净变化由服务端结算，远端读数仅帮助选择方向，不能保证不会捡回。
 */
export const TOSS_RANGE = { min: 4, max: 8 } as const;
/** Mineflayer lookAt uses atan2(delta.y, horizontal): positive pitch looks UP. */
export const TOSS_PITCH = (40 * Math.PI) / 180;
/** 找方向时按这个角度间隔扫一圈(度) */
export const TOSS_YAW_STEP = 30;

/** `toss` 带 at 时的瞄准上限:手扔的抛物线大致就到这儿,再远只是把东西丢在半路 */
export const TOSS_AIM_MAX = 8;
interface LocalDiscard {
  fullBefore: boolean;
  at:number; after:number; x:number; y:number; z:number; scope:string;
  // Number of observed large rebounds, never the number of click packets.
  rebounds:number;
}
const recentTosses = new WeakMap<Bot, Map<string, LocalDiscard>>();
const recentDiscards = new WeakMap<Bot, Map<Bot['entity'], number>>();
const TOSS_MEMORY_MS = 120_000;

export function isRecentDiscard(bot: Bot, entity: Bot['entity']): boolean {
  const records = recentDiscards.get(bot);
  if (!records) return false;
  for (const [drop, at] of records) if (Date.now() - at >= TOSS_MEMORY_MS) records.delete(drop);
  return records.has(entity);
}

function rememberDiscard(bot: Bot, entity: Bot['entity']): void {
  let records = recentDiscards.get(bot);
  if (!records) { records = new Map(); recentDiscards.set(bot, records); }
  records.set(entity, Date.now());
  while (records.size > 64) records.delete(records.keys().next().value!);
}

/**
 * toss 按当前 yaw/pitch 给物品初速度，须预先转向。
 * 纯读已加载格。先找抬头抛的方向:齐眼与头上一层从 1 格起连续为空;抬头抛的物品
 * 升到脚下约 2.4 格高,两格高的通道顶会挡住。没有就找平扔的方向:脚下与齐眼两层为空,
 * 平扔最高到脚下约 1.8 格,两格高的通道够用。选择已测空隙最长的方向，同距取首。
 * 没有已测空隙返回 null；这是方向建议，不是丢弃许可，不寻路或修改方块。
 */
function retreatSurface(read: (x:number,y:number,z:number)=>ReturnType<Bot['blockAt']>, pos:Vec3, dx:number, dz:number, ahead:number): string | null {
  // Farmland's top is 1/16 below the adjoining full block.
  const feet = Math.floor(pos.y + 0.125);
  for (const sx of [-0.3,0.3]) for (const sz of [-0.3,0.3]) {
    const x=Math.floor(pos.x+dx*ahead+sx), z=Math.floor(pos.z+dz*ahead+sz);
    const below=read(x,feet-1,z);
    if (!below?.shapes?.some(s=>s[0]===0 && s[2]===0 && s[3]===1 && s[5]===1 && s[4]>=0.9375 && s[4]<=1)
      || ['magma_block','cactus','campfire','soul_campfire','powder_snow'].includes(below.name))
      return '脚下缺少平稳落脚面';
    for (const y of [feet,feet+1]) {
      const cell=read(x,y,z);
      if (!cell || !(AIR_NAMES.has(cell.name) || (cell.boundingBox==='empty' && retreatPassable.has(cell.name))))
        return '退路经过'+(cell?.name ?? '未加载格');
    }
  }
  return null;
}
const retreatPassable=new Set(['torch','wall_torch','soul_torch','soul_wall_torch','short_grass','tall_grass','fern','wheat','carrots','potatoes','beetroots']);

export function planTossThrow(bot: Bot): { yaw: number; pitch: number; distance: number } | null {
  // Unknown geometry cannot establish a clear throw; the caller may still discard.
  if (typeof bot.blockAt !== 'function' || typeof bot.look !== 'function') return null;
  const me = bot.entity.position;
  const feetY = Math.floor(me.y);
  const clear = (b: ReturnType<Bot['blockAt']>): boolean =>
    b !== null && b.boundingBox === 'empty' && !LIQUIDS.has(b.name);
  const throws: Array<{ pitch: number; layers: readonly number[] }> = [
    { pitch: TOSS_PITCH, layers: [1, 2] },
    { pitch: 0, layers: [0, 1] },
  ];
  let best: { yaw: number; pitch: number; distance: number } | null = null;
  let bestRetreat = -1;
  const cells=new Map<string,ReturnType<Bot['blockAt']>>();
  const read=(x:number,y:number,z:number)=>{
    const key=x+','+y+','+z;
    if (!cells.has(key)) cells.set(key,blockAtCell(bot,{x,y,z}));
    return cells.get(key) ?? null;
  };
  for (const { pitch, layers } of throws) {
    for (let deg = 0; deg < 360; deg += TOSS_YAW_STEP) {
      const rad = (deg * Math.PI) / 180;
      // mineflayer 的 yaw:0 = -Z(北),向 -X 增大。这两行与 skillFish 的算法同一套
      const dx = -Math.sin(rad);
      const dz = -Math.cos(rad);
      let reach = 0;
      for (let d = 0.25; d <= TOSS_RANGE.max; d += 0.25) {
        // Include the first metre and a drop's width; integer-only rays miss
        // a nearby wall when the player stands against a cell boundary.
        if (![-0.15, 0.15].every(side => layers.every(dy => clear(read(
          Math.floor(me.x + dx*d + dz*side),feetY+dy,Math.floor(me.z + dz*d - dx*side)))))) break;
        reach = d;
      }
      if (!reach) continue;
      const usable=Math.min(reach,TOSS_RANGE.min), previous=best?Math.min(best.distance,TOSS_RANGE.min):0;
      if (usable<previous) continue;
      let retreat=0;
      if (bot.entity.onGround) for (const step of [0,0.35,0.75,1.1,1.45,1.8,2]) {
        if (retreatSurface(read,me,-dx,-dz,step)) break;
        retreat=step;
      }
      if (!best || usable>previous || retreat>bestRetreat || (retreat===bestRetreat && reach>best.distance)) {
        best={yaw:rad,pitch,distance:reach};bestRetreat=retreat;
      }
    }
  }
  return best;
}

/** yaw 弧度 → 八向汉字。只用来在回执里说清「往哪边扔的」 */
export function yawCompass(yaw: number): string {
  const names = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];
  const dx = -Math.sin(yaw);
  const dz = -Math.cos(yaw);
  // 屏幕坐标里 -Z 是北、+X 是东;atan2 取正东为 0 再按 45° 分档
  const deg = ((Math.atan2(dx, -dz) * 180) / Math.PI + 360) % 360;
  return names[Math.round(deg / 45) % 8];
}

// The server owns throw velocity. Use the pickup-delay window for separation
// without turning away from a recipient, starting a path, or extending settlement.
async function settleToss(bot: Bot, ctx: SkillContext, origin: Vec3, yaw: number, drops: Set<number>): Promise<string> {
  const until = Date.now() + TOSS_SETTLE_MS;
  const dx = Math.sin(yaw), dz = Math.cos(yaw);
  const startEntity = bot.entity;
  let reason='移动控制已占用';
  const distanceBack = () => (bot.entity.position.x - origin.x) * dx + (bot.entity.position.z - origin.z) * dz;
  const canStepBack = (): boolean => {
    const pos = bot.entity.position;
    if (bot.entity !== startEntity || !bot.entity.onGround || (bot as Bot & {vehicle?: unknown}).vehicle || bot.currentWindow ||
        bot.pathfinder?.isMoving?.() || Math.abs(pos.y - origin.y) > 0.25 ||
        Math.abs(Math.atan2(Math.sin(bot.entity.yaw-yaw), Math.cos(bot.entity.yaw-yaw))) > 0.12) {reason='站位、朝向或移动控制已变化';return false;}
    for (const id of drops) {
      const item = bot.entities[id]?.position;
      if (item && (item.x - pos.x) * dx + (item.z - pos.z) * dz > 0.1) {reason='掉落物在退路上';return false;}
    }
    for (const ahead of [0, 0.35, 0.75]) {
      const blocked=retreatSurface((x,y,z)=>blockAtCell(bot,{x,y,z}),pos,dx,dz,ahead);
      if (blocked) {reason=blocked;return false;}
    }
    return true;
  };
  let pressed = false;
  try {
    const controls = ['forward','back','left','right','jump','sprint','sneak'] as const;
    if (typeof bot.setControlState === 'function' && bot.controlState && !controls.some(key => bot.controlState[key])) {
      for (let ticks = 0; ticks < 18 && distanceBack() < 2 && canStepBack(); ticks++) {
        checkAbort(ctx);
        if (controls.some(key => key !== 'back' && bot.controlState[key])) break;
        if (!pressed) { bot.setControlState('back', true); pressed = true; reason='未测到位置变化'; }
        await sleep(50);
      }
    }
  } finally {
    if (pressed) bot.setControlState('back', false);
  }
  const moved = startEntity === bot.entity ? distanceBack() : 0;
  while (Date.now() < until) {
    checkAbort(ctx);
    await sleep(Math.min(100, until - Date.now()));
  }
  return moved > 0.1 ? `抛出后实测后退${moved.toFixed(1)}格` : `未确认后退（${reason}），仍有回拾可能`;
}

export function cursorTossIssue(
  bot: Bot,
  call: Extract<SkillCall, { skill: 'toss' }>,
  cursor = heldInventoryCursor(bot),
): string | null {
  if (!cursor) return '当前光标没有物品；未操作背包槽。';
  const query = call.item.trim().toLowerCase();
  const exact = query === cursor.name || qualifiedItemKey(bot.registry, query) === cursor.name;
  if (!exact || !itemMatchesPick(call.pick, cursor, bot.registry as never))
    return `本次抛物未命中光标；当前不会操作背包槽。 ${inventoryCursorRecoveryHint(cursor)}`;
  if (classifyItem(cursor, bot.registry as never).protected)
    return '受保护物品不能从光标直接丢弃。' + inventoryCursorRecoveryHint(cursor);
  if (call.at !== undefined || call.target !== undefined)
    return '光标物品只能原地丢弃。若要定向抛物或交付，先归还光标物品。';
  if (!Number.isSafeInteger(call.count) || call.count < 1 || call.count > cursor.count)
    return '光标没有指定数量的物品，未丢弃';
  return null;
}

export async function skillToss(
  bot: Bot,
  call: Extract<SkillCall, { skill: 'toss' }>,
  ctx: SkillContext,
): Promise<string> {
  assertInventoryClicksReady(bot);
  const { item, count, pick } = call;
  const cursor = heldInventoryCursor(bot);
  if (call.cursor) {
    const issue = cursorTossIssue(bot, call, cursor);
    if (issue) throw new SkillBlocked(issue);
  }
  if (cursor) {
    const issue = cursorTossIssue(bot, call, cursor);
    if (!issue) {
      const remaining = await discardCursorConfirmed(bot, count, ctx);
      return `已由服务端确认从光标丢弃${zhName(cursor.name)}×${count}；${remaining ? `光标仍有×${remaining}` : '光标已空'}。此操作不腾出背包槽，落点未核验。`;
    }
    // An unqualified match must not fall through to dropping a second copy from a slot.
    if (classifyItem(cursor, bot.registry as never).protected && !call.target
      && itemPredOf(bot, item, pick)(cursor.name, cursor)) throw new SkillBlocked(issue);
    // 光标挂着别的物品（例如钻石剑）而要丢背包里确实存在的低价值堆（例如凝灰岩）：
    // 先核对背包里真有待丢物品（避免未命中光标且包里也无此物时误发窗口点击）；
    // 有空槽/兼容堆时先归还光标再按正常流程丢弃；若背包 36 格全满且是原地整格丢弃，则先点击目标格把光标安全换进背包再丢弃目标格。
    const pred = itemPredOf(bot, item, pick);
    const bagItems = typeof bot.inventory?.items === 'function' ? bot.inventory.items() : [];
    const hasBagTarget = bagItems.some((stack) => stack.count > 0 && pred(stack.name, stack));
    if (!hasBagTarget) throw new SkillBlocked(issue);
    const slots = bot.inventory?.slots ?? [];
    const hasReturnSlot = slots.slice(9, 45).some((slotItem) => !slotItem
      || (slotItem.name === cursor.name && slotItem.count < (slotItem.stackSize ?? 64)));
    if (hasReturnSlot) {
      await resumeInventoryCursor(bot, () => checkAbort(ctx));
    } else if (!call.at && !call.target && !protectedTossItem(bot, item, pick, count)) {
      let swapSlot: number | null = null;
      let swapStack: (typeof slots)[number] | null = null;
      for (let slot = 9; slot < 45; slot++) {
        const candidate = slots[slot];
        if (!candidate || candidate.count <= 0 || !pred(candidate.name, candidate)) continue;
        if (classifyItem(candidate, bot.registry as never).protected) continue;
        if (candidate.count <= count) {
          swapSlot = slot;
          swapStack = candidate;
          break;
        }
      }
      if (swapSlot !== null && swapStack) {
        const savedName = cursor.name;
        const savedCount = cursor.count;
        const tossName = swapStack.name;
        const tossCount = swapStack.count;
        await clickInventoryConfirmed(bot, swapSlot, 0, 0, bot.inventory, () => checkAbort(ctx));
        const remaining = await discardCursorConfirmed(bot, tossCount, ctx);
        return `已将光标上的${zhName(savedName)}×${savedCount}安全换回背包，并由服务端确认丢弃${zhName(tossName)}×${tossCount}；`
          + `${remaining ? `光标仍有×${remaining}` : '光标已空'}。`;
      }
      throw new SkillBlocked(issue);
    } else {
      throw new SkillBlocked(issue);
    }
  }
  const protectedItem = protectedTossItem(bot, item, pick, count);
  if (protectedItem) throw new SkillBlocked(protectedItem);
  const pred = itemPredOf(bot, item, pick);
  const matched = typeof bot.inventory?.items === 'function' ? bot.inventory.items().filter((stack) => pred(stack.name, stack)) : [];
  if (!call.target && !pick) {
    const special = matched.find((stack) => classifyItem(stack, bot.registry as never).category === 'special' || Boolean(itemCustomName(stack)) || readEnchants(stack, bot.registry as never).length > 0);
    if (special) {
      const label = itemCustomName(special) ?? zhName(special.name);
      throw new SkillBlocked(`${label}是特殊物品或带有附魔或自定义名称，为防误丢禁止直接原地丢弃；请用 stow 存进箱子，或带 target 交付给玩家，或在 pick 中写明名称确认`);
    }
  }
  const registryName = matched[0]?.name ?? item;
  const have = invCount(bot, pred);
  if (have === 0) throw missingTossItem(bot, item, pick);
  const want = Math.min(count, have);
  if (!call.target) assertGoalSurplus(matched, want, ctx);
  // A player handoff or an aimed/picked throw is a distinct intention.
  const blind = !call.target && call.at===undefined && !pick && !call.cursor;
  const fullBefore = blind && !bot.currentWindow && inventoryReadConfirmed(bot)
    && bot.inventory.items().length === INVENTORY_SLOTS;
  const prior = blind ? recentDiscardStock(bot,registryName) : undefined;
  const pickedBack = prior && prior.gain>0 ? reboundText(registryName,prior.gain) : null;
  const rebounds = prior ? prior.rebounds + Number(prior.gain>=16) : 0;
  const body=bot.entity as Bot['entity'] & {isInWater?:boolean; isInLava?:boolean};
  // An entire kind was removed to make space, but it is back and the bag
  // remains full. Repeating it in reach of the same drops risks spending
  // another settlement cycle (including for a stack of just one item).
  if (fullBefore && prior?.emptiedFromFullBag && prior.gain > 0 && prior.distance <= TOSS_RANGE.max
      && body.onGround && !body.isInWater && !body.isInLava && bot.health > 8) {
    throw new SkillBlocked(reboundText(registryName, prior.gain)
      + '。背包仍满，未再次抛出。优先 stow，或移到新地点后核对空格。', [], 'local', 'inventory-discard-loop');
  }
  if (rebounds>=2 && prior && prior.gain>=16 && want>=16 && body.onGround && !body.isInWater && !body.isInLava &&
      bot.health>8 &&
      !bot.currentWindow && inventoryReadConfirmed(bot) && Array.isArray(bot.inventory?.slots) &&
      bot.inventory.slots.slice(9,45).filter(s=>s && s.count>0).length>=33) {
    const spare = portableStorageAdvice(bot,ctx,registryName);
    if (spare) throw new SkillBlocked('连续清包后'+zhName(registryName)+'同类库存又增，来源未确认。未再次抛物。'+spare+
      '确需换地点丢弃可指定 toss.at。', [], 'local', 'inventory-discard-loop');
  }
  if (call.target && call.at !== undefined) throw new SkillBlocked('toss 的 target 与 at 只能选一个');
  const recipient = call.target ? Object.values(bot.entities).find(entity =>
    entity.username === call.target && entity !== bot.entity && observedEntity(bot, entity)) : null;
  if (call.target && !recipient) throw new SkillBlocked(`当前看不见玩家 ${call.target}；先确认本人位置再交付`);
  let left = want;
  let tossed = 0;
  // 先转向再扔。两种瞄法:
  //   · 给了 at —— 朝那一格扔(以物易物把金锭扔到猪灵脚边就是这一形态)
  //   · 没给 —— 自己挑一个开阔方向;实际落点和是否会被捡回要等服务端结算
  const aim = recipient ? recipient.position : call.at === undefined ? null : resolveAt(bot, call.at);
  let where: string;
  if (aim) {
    const me = bot.entity.position;
    const offset = recipient ? 0 : 0.5;
    const flat = Math.hypot(aim.x + offset - me.x, aim.z + offset - me.z);
    if (recipient && flat < 2) throw new SkillBlocked('交付对象距自己不足2格；先拉开距离，避免把本人拾取当作对方领取，尚未抛出');
    if (recipient && flat > 4) throw new SkillBlocked('交付对象超过4格；先走近到2–4格并看向对方，尚未抛出');
    if (flat > TOSS_AIM_MAX) {
      throw new SkillBlocked(
        `${cellText(aim)} 离我 ${flat.toFixed(1)} 格,手扔够不着(最远约 ${TOSS_AIM_MAX} 格);先走近再扔`,
      );
    }
    if (typeof bot.lookAt === 'function') {
      checkAbort(ctx);
      await bot.lookAt(new Vec3(aim.x + offset, aim.y + (recipient ? 1.2 : 0.5), aim.z + offset), true);
    }
    // 落点不承诺:抛物线的终点是服务端算的,这里只说得出朝哪儿扔的、隔多远
    where = `朝${cellText(aim)}，相距${flat.toFixed(1)}格；落点未核验`;
  } else {
    const throwTo = planTossThrow(bot);
    checkAbort(ctx);
    if (throwTo) {
      await bot.look(throwTo.yaw, throwTo.pitch, true);
      where = `朝${yawCompass(throwTo.yaw)}${throwTo.pitch > 0 ? '抬头抛' : '平抛'}，已测${throwTo.distance}格空隙；落点未核验`;
    } else {
      where = '按当前朝向丢弃，抛物空间未确认，可能碰壁或被捡回；落点未核验';
    }
  }
  const existing = new Set(Object.keys(bot.entities ?? {}).map(Number));
  const collectors = new Set<number>();
  const drops = new Set<number>();
  const origin = bot.entity.position.clone();
  const track = (entity: Bot['entity']) => {
    const stack = droppedStackOf(entity);
    if (!existing.has(entity.id) && stack?.name === registryName && entity.position.distanceTo(origin) <= 2.5) {
      drops.add(entity.id);
      if (!recipient) rememberDiscard(bot, entity);
    }
  };
  const collect = (collector: Bot['entity'], entity: Bot['entity']) => { track(entity); if (drops.has(entity.id)) collectors.add(collector.id); };
  bot.on('entitySpawn', track); bot.on('entityUpdate', track); bot.on('playerCollect', collect);
  const picked: PickTarget[] = [];
  try {
  for (const it of bot.inventory.items().filter((i) => pred(i.name, i))) {
    checkAbort(ctx);
    if (left <= 0) break;
    const aimedYaw = bot.entity.yaw, aimedPitch = bot.entity.pitch;
    await flushActionAim(bot, ctx);
    if (Math.abs(Math.atan2(Math.sin(bot.entity.yaw - aimedYaw), Math.cos(bot.entity.yaw - aimedYaw))) > 0.02
      || Math.abs(bot.entity.pitch - aimedPitch) > 0.02 || bot.entity.position.distanceTo(origin) > 0.5) {
      throw new SkillBlocked(`抛物前身体或朝向已改变；本次已尝试抛出${tossed}，其余未抛，先核对现场`);
    }
    if (recipient && (bot.entities[recipient.id] !== recipient || !observedEntity(bot, recipient)
      || Math.hypot(recipient.position.x - bot.entity.position.x, recipient.position.z - bot.entity.position.z) < 2
      || Math.hypot(recipient.position.x - bot.entity.position.x, recipient.position.z - bot.entity.position.z) > 4)) {
      throw new SkillBlocked(`交付对象已移动或被遮挡；本次已尝试抛出${tossed}，其余未抛，先核对领取情况`);
    }
    const n = Math.min(it.count, left);
    const before = invCount(bot, (name) => name === it.name);
    const floor = !recipient ? ctx.materialFloor?.(it.name) ?? 0 : 0;
    if ((floor && n > before - floor) || (!recipient && underQualifiedFloor(bot.inventory.items(),it,n,ctx.transferRule?.(),36)))
      throw new SkillBlocked(goalHold(it.name));
    // 点名的那一件按槽位扔(bot.toss 按类型找槽,同 id 的几件在它眼里没分别)
    if (typeof bot.clickWindow === 'function' && bot.inventory?.slots)
      await discardInventorySlotConfirmed(bot, it.slot, n, ctx);
    else if (it.count === n && typeof bot.tossStack === 'function') await bot.tossStack(it as never);
    else await bot.toss(it.type, it.metadata ?? null, n);
    const moved = before - invCount(bot, (name) => name === it.name);
    if (moved <= 0) break;
    tossed += moved;
    left -= moved;
    // Remember the actual low-water mark, including attempts reacquired during
    // settlement; previously those failures never entered the repeat guard.
    if (blind && it.name===registryName) rememberToss(bot, registryName, rebounds, fullBefore);
    if (pick !== undefined) picked.push(pickTargetOf(it, bot.registry as never));
  }
  if (tossed === 0) throw new SkillBlocked(`${zhName(item)}没扔出去`);
  const retreat = await settleToss(bot, ctx, origin, bot.entity.yaw, drops);
  checkAbort(ctx);
  const netAway = have - invCount(bot, pred);
  if (netAway <= 0) {
    throw new SkillBlocked(`${zhName(item)}确实抛出×${tossed},但稍等后背包同类物品没有净减少;${retreat}。可能已自动捡回或同时拾得同类物品。先核对距离和抛物空间，换位置或方式；不要重复原地 toss 腾格`);
  }
  const anchor = isSpawnAnchorBlock(item) ? anchorInHandNote(bot, ctx, [zhName(item)], '扔掉') : '';
  // Vanilla collect packets identify entities, not the thrower's ownership. Nearby matching drops can merge.
  const seenPickup = recipient && collectors.has(recipient.id);
  const selfCollected = collectors.has(bot.entity.id) ? '；观察到本人拾取同类掉落物' : '';
  const delivery = recipient ? (seenPickup ? `；${call.target}拾取过同类掉落物，本次交付数量未确认，不自动重投`
    : '；对方领取未确认，先查回执/询问，不自动重投') : '；走近仍可能捡回';
  const stillFullNote = !recipient && typeof bot.inventory?.items === 'function' && bot.inventory.items().length >= 36
    ? '；背包空位仍为 0。'+(invCount(bot,pred)>0?'仍有同类，先核对剩余堆叠。':'该类已清空，检查新增物资。')+
      portableStorageAdvice(bot,ctx,registryName)
    : '';
  return `${pickedBack ? `上次记录：${pickedBack}。` : ''}抛出${picked.length ? pickedText(picked) : zhName(item)}×${tossed}；4秒后净少${netAway}${selfCollected}${delivery}${anchor}${stillFullNote}。${retreat}。${where}`;
  } finally { bot.off('entitySpawn', track); bot.off('entityUpdate', track); bot.off('playerCollect', collect); }
}

// A count increase can come from mining, a box, or a pickup. It cannot
// identify an entity. A world switch or respawn invalidates old evidence.
function discardScope(bot:Bot) {
  return worldDimensionOf(bot)+'/'+readWorldIdentity(bot).revision;
}
function recentDiscardStock(bot:Bot,name:string) {
  const prior=recentTosses.get(bot)?.get(name);
  const pos=bot.entity?.position;
  if (!prior || !pos || prior.scope!==discardScope(bot) || Date.now()<prior.at ||
      Date.now()-prior.at>=TOSS_MEMORY_MS || !inventoryReadConfirmed(bot) || bot.currentWindow) return;
  const gain=invCount(bot,n=>n===name)-prior.after;
  const distance=Math.hypot(pos.x-prior.x,pos.y-prior.y,pos.z-prior.z);
  if (distance>64 || (gain>0 && gain<16 && distance>8)) return;
  return { gain, rebounds:prior.rebounds, distance, emptiedFromFullBag:prior.fullBefore && prior.after===0 };
}
function reboundText(name:string,gain:number) {
  return zhName(name)+'抛出后同类又增'+gain+'，来源未确认，不能认定是原物又回到背包。考虑换位或存箱';
}
export function reacquiredTossNote(bot: Bot, item: string): string | null {
  if (typeof bot.inventory?.items !== 'function') return null;
  const stack = bot.inventory.items().find((candidate) => matchItemName(item, candidate.name, bot?.registry));
  const prior=stack && recentDiscardStock(bot,stack.name);
  return stack && prior && prior.gain>0 ? reboundText(stack.name,prior.gain) : null;
}
function rememberToss(bot: Bot, name: string, rebounds:number, fullBefore:boolean): void {
  const pos = bot.entity.position;
  let map = recentTosses.get(bot);
  if (!map) { map = new Map(); recentTosses.set(bot, map); }
  map.delete(name);
  map.set(name, { at: Date.now(), fullBefore, after: invCount(bot, candidate=>candidate===name),
    x: pos.x, y: pos.y, z: pos.z, scope:discardScope(bot), rebounds });
  while (map.size>64) map.delete(map.keys().next().value!);
}

/** Type-based partial toss must not select a stack excluded by the caller's pick. */
export function protectedTossItem(bot: Bot, item: string, pick?: string, count = 1): string | null {
  if (typeof bot.inventory?.items !== 'function') return null;
  if (typeof bot.clickWindow === 'function' && bot.inventory?.slots) return null;
  const all = bot.inventory.items();
  const pred = itemPredOf(bot, item, pick);
  const candidates = all.filter(stack => pred(stack.name, stack));
  let left = count;
  for (const stack of candidates) {
    if (left <= 0) break;
    const amount = Math.min(left, stack.count);
    const excludedVariant = all.some(other => other.type === stack.type
      && (other.metadata ?? 0) === (stack.metadata ?? 0) && !pred(other.name, other));
    if (excludedVariant && (amount < stack.count || typeof bot.tossStack !== 'function')) {
      return `${zhName(item)}有未被 pick 选中的同类型槽位变体；部分抛物按类型取槽，不能保证选中的是哪一叠。请整叠抛出所选槽位，或先分叠；尚未抛出`;
    }
    left -= amount;
  }
  return null;
}

/** 一次开窗里存一样东西的账 */
export interface StowEntry {
  /** 并进来的是这一单里的第几步(0 起);当前这一步是 null */
  stepIndex: number | null;
  item: string;
  count: number;
  /** 挑选词;不写 = 同 id 的几件不分辨 */
  pick?: string;
  pred: InvPred;
  /** 真正点走的那几件各自是什么。只在写了挑选词时记:回执要点名挑中的是哪几件 */
  picked: PickTarget[];
  /** 本次窗口首次点击前的匹配数量，关窗后按同一口径对账 */
  invBefore: number;
  deposited: number;
  /** 每步前后箱内同类物品的增量；库存回灌缺失时用它裁决。 */
  chestBefore: number;
  chestDelta: number;
  goalHeld?: boolean;
  /** 点不动的时候服务端/mineflayer 给的原话,翻好了带进回执:不拿猜测顶替 */
  failure: string | null;
  snap: ReturnType<typeof rememberChest>;
}

/** 一次开窗最多并几步:并太多这扇窗要开很久,反射抢占的窗口也跟着变大 */
export const STOW_BATCH_MAX = 6;

function goalHold(item:string) {
  return item + ' 已留作当前目标用料。只移出多余部分，改计划时先修订或暂停对应目标。';
}

/** Evaluate the actual stack identities, including fuzzy selectors. Authorize no
 * partial side effects for a request that would consume the reserved portion. */
export function assertGoalSurplus(stacks:readonly {name:string;count:number}[], wanted:number,
  ctx:Pick<SkillContext,'materialFloor'>) {
  const issue = goalSurplusIssue(stacks, wanted, ctx);
  if (issue) throw new SkillBlocked(issue);
}

type StockRule = ReturnType<NonNullable<SkillContext['transferRule']>>;

/** A mixed ID cannot be moved type-wide. Select surplus variants before
 * qualifying stacks, rechecking the open window after every acknowledgement. */
function stowSource(stacks: InvItem[], pred: InvPred, rule: StockRule, bar:number) {
  const first = stacks.find(it => pred(it.name, it));
  if (!first || !rule || first.name !== rule.item) return { item: first, exact: false };
  const other = stacks.find(it => it.name === first.name && pred(it.name,it) && !rule.accepts(it));
  const spare = rule.mainOnly && !other
    ? stacks.find(it => it.name===first.name && it.slot>=bar && pred(it.name,it)) : undefined;
  return {item: other ?? spare ?? first, exact: true};
}

function underQualifiedFloor(stacks: readonly InvItem[], source: InvItem, count:number, rule:StockRule, bar:number) {
  if (!rule || rule.item!==source.name || !rule.accepts(source)) return false;
  // Bar spares must not substitute for the required main-inventory floor.
  const main = rule.mainOnly && source.slot<bar;
  const held = stacks.reduce((sum,it)=>sum+(it.name===source.name && (!main || it.slot<bar) && rule.accepts(it) ? it.count : 0),0);
  return held-count < rule.need;
}

/** Unqualified items never satisfy a typed withdrawal. A named pick or
 * explicit whole-container sweep remains an independent instruction. */
function stockTake(bot: Bot, item:string, pick:string|undefined, ctx:SkillContext) {
  const matches=itemPredOf(bot,item,pick);
  const rule=pick===undefined ? ctx.transferRule?.() : undefined;
  if (!rule || item.replace(/^minecraft:/u,'')!==rule.item) return {pred:matches, exact:false};
  const pred:InvPred=(name, it)=>matches(name,it) && rule.accepts(it);
  return {pred, exact:true};
}

/** Re-evaluate at execution even when we have a snapshot at admission. */
export function goalSurplusIssue(stacks:readonly {name:string;count:number}[], wanted:number,
  ctx:Pick<SkillContext,'materialFloor'>): string | null {
  if (!ctx.materialFloor) return null;
  const counts = new Map<string,number>();
  for (const s of stacks) counts.set(s.name,(counts.get(s.name)??0)+s.count);
  for (const s of stacks) {
    if (wanted<=0) break;
    const move = Math.min(s.count,wanted);
    const left = counts.get(s.name)! - move;
    const floor = ctx.materialFloor(s.name);
    if (left<floor) {
      const carried = stacks.reduce((total, stack) => total + (stack.name === s.name ? stack.count : 0), 0);
      return goalHold(s.name) + (carried <= floor
        ? '这批 '+carried+' 个全部保留，改选非预留物品腾格。保护数量不代表缺口，不据此补采。'
        : '这批最多移出 '+(carried-floor)+' 个，需保留 '+floor+'。');
    }
    counts.set(s.name,left);
    wanted-=move;
  }
  return null;
}

/** 相邻 stow 指向同一箱子时共用窗口，不改变每一步的存放目标。 */
export function collectStowBatch(
  bot: Bot,
  ctx: SkillContext,
  found: Parameters<typeof orderForStow>[0],
  target: { x: number; y: number; z: number },
  at?: Anchor,
): Array<{ stepIndex: number; item: string; count: number; pick?: string }> {
  const b = ctx.batch;
  const out: Array<{ stepIndex: number; item: string; count: number; pick?: string }> = [];
  if (!b) return out;
  for (let i = b.index + 1; i < b.steps.length && out.length < STOW_BATCH_MAX - 1; i++) {
    const s = b.steps[i];
    if (s.skill !== 'stow') break;
    if (s.into === 'open') break;
    if ((s.at === undefined) !== (at === undefined)) break;
    // 她自己写了闸门或判据的步不并:并进来就等于替她跳过 needs、替她免掉 expect 裁决。
    // 缺省的因果闸不用管——它拦的是「上游没产出」,而下一行的包里没有正好覆盖那种情况。
    if (s.needs !== undefined || s.expect !== undefined) break;
    // 包里没有这样东西:别并,让它自己跑自己报「包里没有X」
    if (invCount(bot, itemPredOf(bot, s.item, s.pick)) === 0) break;
    const chest = s.at === undefined
      ? orderForStow(found, ctx, bot, s.item)[0]
      : resolveAt(bot, s.at);
    if (!chest || chest.x !== target.x || chest.y !== target.y || chest.z !== target.z) break;
    out.push({ stepIndex: i, item: s.item, count: s.count, ...(s.pick ? { pick: s.pick } : {}) });
  }
  return out;
}

/** 一样东西的回执;ok=false 的那句在当前步是 SkillBlocked 的理由,并进来的步则不并 */
export function stowReceipt(
  where: string,
  e: StowEntry,
  conf: Awaited<ReturnType<typeof awaitInvConfirm>> | null,
  /**
   * 这次开窗里同一样东西一共点走了几个。
   *
   * 双记账(点击侧 `deposited` / 库存侧 `conf.moved`)本身是对的:两个数不等正是它
   * 要暴露的 `copyInventory` 回灌差异。坏在措辞——一样东西拆成两堆点走时,两行
   * 「点走 64…少了 70」「点走 6…少了 70」读起来像搬了两次 70 个。
   * 合成一句「本次开窗合计」之后,两个数各自对应的量纲一眼看得出来。
   */
  windowTotal: number,
): { ok: boolean; text: string } {
  const name = zhName(e.item);
  // 点名存的时候,回执里那个名字得是**挑中的那几件**;只说 id 等于没回答「存的是哪本」
  const what = e.picked.length > 0 ? pickedText(e.picked) : name;
  const tail = `。箱里现在：${contentsText(e.snap.items)}`;
  if (e.deposited === 0) {
    return {
      ok: false,
      text: `${where}存不进${name}:${e.failure ?? '窗口里一格都没动(箱子满了或对不上)'}${tail}`,
    };
  }
  const want = Math.min(e.count, e.invBefore);
  const short = e.deposited < want && e.failure ? `;剩下的没存进去:${e.failure}` : '';
  const head = `往${where}存了${what}×${e.deposited}${short}`;
  if (conf === null) {
    return { ok: true, text: `${head},没来得及对账就被打断了,存没存进以箱里为准${tail}` };
  }
  if (conf.status === 'timeout') {
    if (e.chestDelta >= e.deposited) {
      return { ok: true, text: `${head};关窗后包里没回灌确认,箱内同类物品多了 ${e.chestDelta} 个${tail}` };
    }
    return { ok: false, text: `${where}尝试存${what}×${e.deposited},关窗后包里没少,箱内同类物品只多了 ${e.chestDelta} 个;这一步未确认成功${tail}` };
  }
  if (conf.status === 'rolled-back') {
    return { ok: false, text: `往${where}存${name}×${e.deposited}被服务端收回了,包里一个都没少${tail}` };
  }
  if (conf.moved !== windowTotal) {
    return {
      ok: true,
      text: `${head};本次开窗合计:点走 ${windowTotal},关窗后包里少了 ${conf.moved}${tail}`,
    };
  }
  // A verified transfer receipt reports only movement. The observed chest
  // contents stay available through the container/stock APIs.
  return { ok: true, text: e.chestDelta === e.deposited ? head : head + tail };
}

// A short transfer and the stock still carried are independent facts. The bag
// may have held less than requested, changed concurrently, or retained a reserve.
function partialStowReceipt(bot: Bot, pred: InvPred, requested: number, confirmed: number): string {
  const basis = `请求存入 ${requested} 个，已确认 ${confirmed} 个，请求差额 ${requested - confirmed} 个`;
  if (bot.currentWindow || heldInventoryCursor(bot) || !inventoryReadConfirmed(bot)
      || inventoryClickState(bot).phase !== 'ready') return basis + '；随身余量待核实，不要重发';
  const left = invCount(bot, pred);
  return basis + `；随身匹配余量 ${left} 个` + (left === 0 ? '，本次已无可续存物品' : '');
}

type StowPlanStep = { stepIndex: number | null; item: string; count: number; pick?: string };

type StowResult = { e: StowEntry; text: string; ok: boolean; decision?: Partial<StepDecision> };

function stowDecision(item: string, requested: number, confirmed: number | null): Partial<StepDecision> {
  const next = { tool: 'mc_bag', arguments: { item, detail: 'slots' } };
  if (confirmed === null) {
    return { status: 'unknown', reason: 'container-transfer-unconfirmed', unit: 'items', completed: null,
      remaining: null, retryable: false, next_safe_read: next,
      continue_when: '先核对随身和原容器的实际数量，不要直接重发。' };
  }
  const remaining = requested - confirmed;
  return { status: remaining ? 'partial' : 'completed', completed: confirmed, remaining,
    unit: 'items', retryable: false, next_safe_read: next };
}

async function stowIntoOne(
  bot: Bot, ctx: SkillContext, target: ReturnType<typeof findContainers>[number], plan: StowPlanStep[], show: ShowPacer, explicitAt = false,
): Promise<{ done: StowResult[]; aborted: Aborted | null }> {
  const where = `(${target.x}, ${target.y}, ${target.z}) 的${zhName(target.name)}`;
  let chest: Awaited<ReturnType<Bot['openContainer']>>;
  try {
    checkAbort(ctx);
    await show.openGap();
    chest = await openNearbyContainer(bot, target, ctx);
  } catch (err) {
    if (err instanceof Aborted || err instanceof ContainerWaterApproachBlocked || isInventoryClickError(err)
      || (err instanceof SkillBlocked && (err.code === 'navigation-location-changed' || err.code === 'storage-read-only'))) throw err;
    const why = zhErrorText((err as Error).message);
    if (!(err instanceof StorageOpenError)) rememberStorageAccessFailure(bot, target, why);
    throw err instanceof SkillBlocked
      ? new SkillBlocked(`${where}打不开:${why}`, err.scene, err.source, err.code, err.decision)
      : new SkillBlocked(`${where}打不开:${why}`);
  }
  const menu = selectionMenuTitle(chest.title, chest);
  if (menu) {
    show.closeWindow(chest as never, () => chest.close());
    rememberNonStorageMenu(bot, target);
    ctx.diag?.write({ lane: 'skill', event: 'stow-menu-skip', taskId: ctx.taskId,
      msg: `${where}打开的是${menu}，跳过并寻找普通箱子`, data: { at: target, menu } });
    throw new SkillBlocked(`${where}打开的是${menu}选择菜单`);
  }
  const nestedMenu = detectNestedContainerMenu(chest);
  if (nestedMenu) {
    rememberNonStorageMenu(bot, target);
    if (!explicitAt) {
      show.closeWindow(chest as never, () => chest.close());
      ctx.diag?.write({ lane: 'skill', event: 'stow-nested-menu-skip', taskId: ctx.taskId,
        msg: `${where}打开的是嵌套子箱菜单(${nestedMenu.entries.length}项)，自动巡箱已跳过`, data: { at: target } });
      throw new SkillBlocked(`${where}是嵌套子箱菜单（共 ${nestedMenu.entries.length} 个子容器入口），自动找箱已跳过；要存入该菜单箱请显式指定 at:[${target.x},${target.y},${target.z}]`);
    }
    const first = plan[0]!;
    const pred = itemPredOf(bot, first.item, first.pick);
    const invBefore = invCount(bot, pred);
    const want = Math.min(first.count, invBefore);
    let nestedRes: Awaited<ReturnType<typeof stowToNestedContainerMenu>> | null = null;
    let abortedNested: Aborted | null = null;
    try {
      nestedRes = await stowToNestedContainerMenu({
        bot,
        initialOuter: chest,
        reopenOuter: () => openNearbyContainer(bot, target, ctx),
        menu: nestedMenu,
        pred,
        want,
        ctx,
      });
    } catch (err) {
      if (!(err instanceof Aborted)) throw err;
      abortedNested = err;
    }
    if (!nestedRes?.notMenu) {
      if (bot.currentWindow) bot.closeWindow(bot.currentWindow);
      const deposited = nestedRes?.deposited ?? 0;
      if (deposited <= 0 && !abortedNested) {
        const hint = formatNestedContainerMenuHint(nestedMenu, target);
        throw new SkillBlocked(
          nestedRes?.readOnlyChild
            ? `${where}的嵌套子箱（已尝试 ${nestedRes.visitedLabels.join('、')}）拒绝直接拖拽存入（只读/命令托管面板）；请改用该服对应的仓库存入命令或菜单按钮。${hint}`
            : `${where}的嵌套子箱当前没有可存入的未满子容器。${hint}`,
        );
      }
      const conf = deposited > 0 ? await awaitInvConfirm(() => invCount(bot, pred), invBefore, -1, ctx).catch(err => {
        if (!(err instanceof Aborted)) throw err;
        abortedNested ??= err;
        return null;
      }) : null;
      const confirmedMoved = conf?.status === 'confirmed' ? conf.moved : deposited;
      const entry: StowEntry = {
        stepIndex: null, item: first.item, count: first.count, pick: first.pick, pred, picked: [],
        invBefore, deposited: confirmedMoved, failure: null, chestBefore: 0, chestDelta: confirmedMoved,
        snap: { items: [], usedSlots: 0, slots: 27 },
      };
      return {
        done: [{
          e: entry,
          ok: confirmedMoved > 0,
          text: `往${where}的嵌套子箱（${nestedRes?.visitedLabels.join('、') ?? ''}）存进${zhName(first.item)}×${confirmedMoved}`,
          decision: stowDecision(first.item, first.count, confirmedMoved > 0 ? confirmedMoved : null),
        }],
        aborted: abortedNested,
      };
    }
  }
  clearStorageMenu(bot, target);
  const entries: StowEntry[] = [];
  const openingCounts=new Map<string,number>();
  let openedAt=0;
  // Each selector can match a different subset of the same item (pick, tag, etc.).
  const totals = new Map<InvPred, number>();
  /** 抢占落在半路:已经点进去的那几样照样要关窗对账、照样要落回执,不能当没发生过 */
  let aborted: Aborted | null = null;
  try {
    await show.beat('open');
    // 进度只能照窗口自己的账读(见 playerInvIn);每轮重取,别拿旧数组接着走
    const view = playerInvIn(bot, chest);
    // Full slot acknowledgements may refresh bot.inventory between two deposits.
    // Freeze the opening balance once, but size each click from the live window.
    openedAt=Date.now();
    for (const it of view.items()) openingCounts.set(it.name,(openingCounts.get(it.name)??0)+it.count);
    const opening = plan.map(p => {
      const pred = itemPredOf(bot, p.item, p.pick);
      totals.set(pred, 0);
      return { p, pred, invBefore: invCountIn(view, pred) };
    });
    for (const { p, pred, invBefore } of opening) {
      const e: StowEntry = {
        stepIndex: p.stepIndex, item: p.item, count: p.count, pick: p.pick, pred, picked: [],
        invBefore, deposited: 0, failure: null,
        chestBefore: containerStacks(chest, bot.registry as never).items
          .filter((stack) => matchItemName(p.item, stack.name, bot?.registry)).reduce((sum, stack) => sum + stack.count, 0),
        chestDelta: 0,
        snap: { items: [], usedSlots: 0, slots: 27 },
      };
      entries.push(e);
      const want = Math.min(p.count, invCountIn(view, pred));
      if (!want) e.failure = '窗口内随身已无匹配物品，未再点击';
      try {
        while (e.deposited < want) {
          checkAbort(ctx);
          const rule = ctx.transferRule?.();
          const stacks = view.items();
          const { item: it, exact } = stowSource(stacks, pred, rule, chest.inventoryEnd-9);
          if (!it) break;
          const requested = Math.min(it.count, want - e.deposited);
          const before = invCountIn(view, (name) => name === it.name);
          const floor = ctx.materialFloor?.(it.name) ?? 0;
          if ((floor && before - requested < floor) || underQualifiedFloor(stacks,it,requested,rule,chest.inventoryEnd-9)) { e.goalHeld=true; e.failure=goalHold(it.name); break; }
          const plan = planStowTransfer(chest, it, requested);
          if (exact) plan.exact = true;
          const n = plan.count;
          if (!n) { e.failure = plan.failure!; break; }
          if (plan.exact && typeof bot.clickWindow !== 'function') { e.failure = '无法安全区分同类物品，未搬动'; break; }
          const storedBefore = containerStacks(chest, bot.registry as never).items
            .filter(stack => stack.name === it.name).reduce((sum, stack) => sum + stack.count, 0);
          const heldBefore = chest.selectedItem?.name === it.name ? chest.selectedItem.count : 0;
          // undefined = 按类型搬(没点名,或这一摞不止一件);数字 = 点名搬进这一格;
          // null = 该点名搬,可箱里没有空格了
          const into = e.pick !== undefined && typeof bot.clickWindow !== 'function' && it.count === 1 ? chest.firstEmptyContainerSlot() : undefined;
          if (into === null) {
            e.failure = '箱子里没有空格了,点名的那件放不进去';
            break;
          }
          // Resolve against the actual stack before the click mutates its slot.
          const matches = opening.filter(row => row.pred(it.name, it));
          const credit = (moved: number) => {
            e.deposited += moved;
            for (const { pred } of matches) totals.set(pred, totals.get(pred)! + moved);
          };
          try {
            if ((e.pick !== undefined || plan.exact) && typeof bot.clickWindow === 'function')
              await transferInventoryStackConfirmed(bot, chest, it.slot, 0, chest.inventoryStart, n, ctx);
            else if (into === undefined) await confirmContainerTransfer(bot, chest, () => chest.deposit(it.type, it.metadata ?? null, n));
            else await confirmContainerTransfer(bot, chest, () => moveExactSlot(bot, it.slot, into));
          } catch (err) {
            if (err instanceof Aborted || (isInventoryClickError(err) && !ctx.aborted())) throw err;
            e.failure = zhErrorText((err as Error).message);
            // Native deposit may move a prefix then throw when the destination
            // fills. Count only confirmed changes in both books, excluding the
            // cursor remainder; otherwise the next chest repeats that quota.
            if (bot.currentWindow === chest && inventoryReadConfirmed(bot)) {
              const held = chest.selectedItem?.name === it.name ? chest.selectedItem.count : 0;
              const lost = before - invCountIn(view, name => name === it.name) - held + heldBefore;
              const gained = containerStacks(chest, bot.registry as never).items
                .filter(stack => stack.name === it.name).reduce((sum, stack) => sum + stack.count, 0) - storedBefore;
              const moved = Math.max(0, Math.min(n, lost, gained));
              credit(moved);
              if (moved > 0 && e.pick !== undefined) e.picked.push(pickTargetOf(it, bot.registry as never));
            }
            break;
          }
          const moved = before - invCountIn(view, (name) => name === it.name);
          if (moved <= 0) break;
          credit(moved);
          if (e.pick !== undefined) e.picked.push(pickTargetOf(it, bot.registry as never));
          await show.beat('click');
        }
      } catch (err) {
        if (!(err instanceof Aborted)) throw err;
        aborted = err;
      }
      // 每样各存一份关窗时刻的箱内容:三条回执同刻送达,各说各那一步做完时箱里有什么
      e.snap = rememberChest(ctx, bot, target, chest);
      e.chestDelta = Math.max(0, e.snap.items
        .filter((stack) => matchItemName(p.item, stack.name, bot?.registry)).reduce((sum, stack) => sum + stack.count, 0)
        - e.chestBefore);
      if (aborted) break;
    }
    // Interrupted transfers still need their per-entry receipts and batch absorb.
    // Presentation must neither rethrow over the original abort nor bypass that
    // accounting when cancellation first arrives during the close dwell.
    if (!aborted) {
      try { await show.beat('close'); }
      catch (err) {
        if (!(err instanceof Aborted)) throw err;
        aborted = err;
      }
    }
  } finally {
    show.closeWindow(chest as never, () => chest.close());
  }

  // 每步按箱内实际增量核对；背包按这个选择器在整次开窗的累计出账核对。
  const done: StowResult[] = [];
  const confirmed=new Map<string,{count:number;index:number}>();
  for (const e of entries) {
    let conf: Awaited<ReturnType<typeof awaitInvConfirm>> | null = null;
    if (e.deposited > 0) {
      try {
        conf = await awaitInvConfirm(() => invCount(bot, e.pred), e.invBefore, -1, ctx);
      } catch (err) {
        if (!(err instanceof Aborted)) throw err;
        aborted ??= err; // 对账途中被抢占:回执降级成「没来得及对账」,不假装确认过
      }
    }
    const windowTotal = totals.get(e.pred)!;
    const r = stowReceipt(where, e, conf, windowTotal);
    const exact = e.item.replace(/^minecraft:/,'');
    const verified = conf?.status === 'confirmed' && r.ok && e.deposited > 0
      && conf.moved === windowTotal && e.chestDelta === e.deposited;
    ctx.diag?.write({
      lane: 'skill', event: e.deposited === 0 ? 'stow-none' : 'stow-done', taskId: ctx.taskId,
      msg: `${where}:窗口里点走${zhName(e.item)} ${e.deposited} 个,${conf ? '关窗后包里少了 ' + conf.moved + ' 个' : '未做关窗后对账'}`,
      data: {
        at: target, item: e.item, want: Math.min(e.count, e.invBefore), deposited: e.deposited,
        confirmed: verified ? e.deposited : 0, chestDelta: e.chestDelta, windowTotal, windowMoved: conf?.moved ?? null,
        status: conf?.status === 'confirmed' && !verified ? 'unknown' : conf?.status ?? 'none', failure: e.failure,
        batchedInto: e.stepIndex === null ? null : (ctx.batch?.index ?? null),
      },
    });
    if (verified
      && e.snap.items.filter(s=>matchItemName(e.item,s.name,bot.registry)).every(s=>s.name===exact)
      && e.snap.items.some(s=>s.name===exact)) {
      const entry=confirmed.get(exact);
      if (entry) entry.count+=e.deposited;
      else confirmed.set(exact,{count:e.deposited,index:done.length});
    }
    if (verified) clearStorageWriteFailure(bot, target, e.item);
    else if (!r.ok && (e.deposited > 0 || invCount(bot, e.pred) > 0))
      rememberStorageWriteFailure(bot, target, e.item, e.failure ?? r.text);
    // An attempted click and the pre-close chest contents alone do not prove a transfer.
    const decision = conf && e.deposited > 0 ? stowDecision(e.item, e.count, verified ? e.deposited : null) : undefined;
    if (conf?.status === 'rolled-back' && decision) decision.reason = 'container-window-rollback';
    done.push({ e, ...r, decision });
  }

  // Step receipts stay separate. The latest deposit ledger has one row per
  // item and cell, so publish exactly one sum for this opening, never across
  // two openings. Selectors, partial ACKs and unrelated items cannot supply
  // a pre-transfer inventory proof unless the exact item also reconciles.
  for (const [item,{count,index}] of confirmed) {
    const before=openingCounts.get(item)??0, after=invCount(bot,name=>name===item);
    const last=entries.at(-1)!.snap.items;
    const chestAfter=last.reduce((n,s)=>n+(s.name===item?s.count:0),0);
    const balance=!aborted && before-after===count ? {openedAt,before,after,chestAfter}:undefined;
    if (balance) done[index]!.text+='；关窗后随身余'+after;
    const hint=ctx.chests?.confirmedDeposit?.(target,item,count,Date.now(),balance);
    if (typeof hint==='string' && hint) done[index]!.text+='；'+hint;
  }
  return { done, aborted };
}

const CLOCKWISE: Record<string, Cell> = {
  north: { x: 1, y: 0, z: 0 }, east: { x: 0, y: 0, z: 1 }, south: { x: -1, y: 0, z: 0 }, west: { x: 0, y: 0, z: -1 },
};
const COUNTER_CLOCKWISE: Record<string, Cell> = {
  north: { x: -1, y: 0, z: 0 }, east: { x: 0, y: 0, z: -1 }, south: { x: 1, y: 0, z: 0 }, west: { x: 0, y: 0, z: 1 },
};

/**
 * 大箱子另一半所在的格;单箱和非箱子为 null。原版判据:type=left 的另一半在朝向的
 * 顺时针一侧,type=right 在逆时针一侧。两半开出来是同一扇窗。
 */
export function chestPartnerCell(bot: Bot, cell: Cell): Cell | null {
  const props = blockAtCell(bot, cell)?.getProperties?.() as { facing?: string; type?: string } | undefined;
  const side = props?.type === 'left' ? CLOCKWISE : props?.type === 'right' ? COUNTER_CLOCKWISE : null;
  const d = side && props?.facing ? side[props.facing] : undefined;
  return d ? { x: cell.x + d.x, y: cell.y, z: cell.z + d.z } : null;
}

// A read-only refusal is neither a path failure nor proof that the item is
// missing. Preserve the decision only if every inspected source said so.
function rejectAllViewOnly(failures: SkillBlocked[], attempts: number): void {
  if (attempts && failures.length === attempts && failures.every(e => e.code === 'storage-read-only'))
    throw failures[0];
}

// Preserve a route diagnosis only when *every* attempted candidate failed on
// that same approach. An opened/empty container, access refusal or mixed
// evidence must never be relabelled as an unreachable route.
function commonAccessFailure(failures: SkillBlocked[], attempts: number): SkillBlocked['code'] {
  if (!attempts || failures.length !== attempts) return;
  const code = failures[0].code;
  if (code !== 'control-no-progress' && code !== 'pathfinder-no-path'
      && code !== 'pathfinder-planning-stalled' && code !== 'route-timeout') return;
  if (failures.every(err => err.source === 'local' && err.code === code)) return code;
}

export async function skillStow(
  bot: Bot, call: Extract<SkillCall, { skill: 'stow' }>, ctx: SkillContext,
): Promise<string> {
  const { item, count, pick } = call;
  if (call.at !== undefined && call.into === 'open') {
    throw new SkillBlocked('stow 的 at 与 into:open 只能选一个');
  }
  if (ctx.materialFloor) {
    const selected = itemPredOf(bot,item,pick);
    assertGoalSurplus(playerInvIn(bot,bot.currentWindow??bot.inventory).items().filter(s=>selected(s.name,s)),count,ctx);
  }
  if (call.into === 'open') return stowIntoOpenWindow(bot, call, ctx);
  if (invCountIn(playerInvIn(bot, bot.currentWindow ?? bot.inventory), itemPredOf(bot, item, pick)) === 0) {
    if (!pick && !bot.currentWindow && !heldInventoryCursor(bot) && inventoryReadConfirmed(bot) &&
        Object.hasOwn(bot.registry?.itemsByName??{},item) && !isAnyBoatEntityName(item)) {
      throw new SkillBlocked('包里没有'+zhName(item)+'，当前随身可存数量为 0。未存入，旧清单和箱内数量不算随身。若只为腾格，跳过此物，不必重新取来存。', [], 'local','inventory-selector-unmatched');
    }
    throw noSuchItem(bot, item, pick);
  }
  const found = call.at === undefined ? findContainers(bot, 32) : (() => {
    const cell = resolveAt(bot, call.at!);
    const block = bot.blockAt(new Vec3(cell.x, cell.y, cell.z));
    if (!block) throw new SkillBlocked(`指定的 (${cell.x}, ${cell.y}, ${cell.z}) 方块数据尚未加载;先走近或用 find chest 找已可见的箱子`);
    if (!CONTAINER_FIND.includes(block.name)) {
      const stale = ctx.chests?.forget(dimensionOf(bot), cell) ?? false;
      throw new SkillBlocked(`指定的 (${cell.x}, ${cell.y}, ${cell.z}) 实际是${zhName(block.name)},不是储物箱;用 find chest 找已可见的箱子`
        + (stale ? ';已从仓储账移除这个过期坐标' : ''));
    }
    const d = bot.entity.position.distanceTo(new Vec3(cell.x, cell.y, cell.z));
    if (d > 32) throw new SkillBlocked(`指定储物箱距离 ${Math.round(d)} 格;先走到 32 格内再存`);
    return [{ x: cell.x, y: cell.y, z: cell.z, name: block.name, d }];
  })();
  if (found.length === 0) {
    const miss=noContainerNearby(bot,ctx);
    const spare=portableStorageAdvice(bot,ctx,item);
    if (!spare) throw miss;
    throw new SkillBlocked(spare+miss.message,miss.scene,miss.source,miss.code,miss.decision);
  }
  const pred = itemPredOf(bot, item, pick);
  const bestCarriedWeaponScoreBefore = typeof bot.inventory?.items === 'function'
    ? bot.inventory.items().reduce((best, s) => Math.max(best, meleeWeaponScore(s, bot.registry as never)), 0)
    : 0;
  const want = Math.min(count, invCount(bot, pred));
  const show = new ShowPacer(() => ctx.showTempo?.() ?? null, { bot, ctx });
  const ordered = call.at === undefined ? orderForStow(found, ctx, bot, item) : found;
  if (!ordered.length) throw new SkillBlocked('候选箱子最近未能打开，内容未知；稍后再试或用 stow.at 指定需要核对的箱子');
  const lines: Array<{ ok: boolean; text: string }> = [];
  // Only completed deposits are destinations. Failed candidates still belong
  // in diagnostics but may take up the entire short task preview.
  const destinations: string[] = [];
  const opened: Cell[] = [];
  let waterBlocked: ContainerWaterApproachBlocked | null = null;
  let stored = 0;
  const accessFailures: SkillBlocked[] = [];
  let routeFailStreak = 0;
  let stoppedForRoute = false;
  for (const target of ordered.slice(0, AUTO_CONTAINER_OPEN_LIMIT)) {
    if (stored >= want || invCount(bot, pred) === 0) break;
    if (opened.some((c) => {
      const p = chestPartnerCell(bot, c);
      return p !== null && p.x === target.x && p.y === target.y && p.z === target.z;
    })) continue;
    const here: StowPlanStep = { stepIndex: null, item, count: want - stored, ...(pick ? { pick } : {}) };
    const plan = opened.length === 0 ? [here, ...collectStowBatch(bot, ctx, found, target, call.at)] : [here];
    let result: Awaited<ReturnType<typeof stowIntoOne>>;
    try {
      result = await stowIntoOne(bot, ctx, target, plan, show, call.at !== undefined);
    } catch (err) {
      if (!(err instanceof SkillBlocked) || err.code === 'navigation-location-changed' || isInventoryClickError(err)) throw err;
      if (err instanceof ContainerWaterApproachBlocked) {
        if (stored === 0) throw err;
        waterBlocked = err;
        lines.push({ ok: false, text: err.message });
        break;
      }
      accessFailures.push(err);
      lines.push({ ok: false, text: err.message });
      // 自身卡死原地时不再继续对后续候选箱子逐一耗尽超时（避免 organize 连卡 40-80 秒）
      if (err.code === 'control-no-progress' || /钉在原地|一格都没挪动过/u.test(err.message)) {
        stoppedForRoute = true;
        break;
      }
      if (err.code === 'pathfinder-planning-stalled' || err.code === 'route-timeout' || err.code === 'pathfinder-no-path') {
        routeFailStreak++;
        if (routeFailStreak >= 2) { stoppedForRoute = true; break; }
      } else { routeFailStreak = 0; }
      continue;
    }
    routeFailStreak = 0;
    opened.push(target);
    const [mine, ...batched] = result.done;
    // 同窗失败也登记，下一步不立即重开同一扇服务端窗口。
    for (const d of batched) {
      if (d.e.stepIndex === null) continue;
      const reconciliation = d.decision?.status === 'partial'
        ? partialStowReceipt(bot, d.e.pred, d.e.count, d.e.deposited) + '。'
        : d.decision?.status === 'unknown' ? '数量待核实，勿重发。' : '';
      const receipt = `(跟第 ${(ctx.batch?.index ?? 0) + 1} 步同一次开窗)${reconciliation}${d.text}`;
      if (d.decision) ctx.batch?.absorb(d.e.stepIndex, receipt, d.ok, d.decision);
      else ctx.batch?.absorb(d.e.stepIndex, receipt, d.ok);
    }
    lines.push({ ok: mine.ok, text: mine.text });
    if (result.aborted) throw result.aborted;
    if (mine.decision?.status === 'unknown') {
      const code = mine.decision.reason === 'container-window-rollback' ? 'container-window-rollback' : 'container-transfer-unconfirmed';
      throw new SkillBlocked(lines.map(l => l.text).join(';') + '。本次存物未完整核对，已停止换箱，勿直接重发。',
        [], 'server', code, { ...mine.decision, completed: stored || null });
    }
    if (mine.ok && mine.e.deposited > 0) {
      stored += mine.e.deposited;
      destinations.push(`[${target.x},${target.y},${target.z}]×${mine.e.deposited}`);
    }
    if (mine.e.goalHeld) break;
  }
  const anyOk = lines.some((l) => l.ok);
  let text = lines.map((l) => l.text).join(';');
  if (lines.length > 1 && destinations.length) {
    const left = Math.min(want - stored, invCount(bot, pred));
    const tail = left > 0 ? `;还有${zhName(item)}×${left}没放下,${waterBlocked || stoppedForRoute ? '已暂停继续找箱' : '本次候选箱子已试完'}` : '';
    text = `共存进${zhName(item)}×${stored}，实际存入${destinations.length}处：${destinations.join('、')}${tail}。${text}`;
  }
  if (!anyOk) {
    rejectAllViewOnly(accessFailures, lines.length);
    const code = commonAccessFailure(accessFailures, lines.length);
    if (code) text += '。没能走到箱边，箱内物资和空位未知；先核对高度和入口，或指定能靠近的箱子。';
    if (call.at===undefined && (code || stoppedForRoute)) text=portableStorageAdvice(bot,ctx,item)+text;
    throw new SkillBlocked(text || '附近没有当前可存物的容器', [], 'local', code);
  }
  if (waterBlocked) {
    ctx.partial?.('已有存物回执，仍有未完成的存物；上岸后核对箱内和背包再继续');
    ctx.recordDecision?.({ ...waterBlocked.decision, status: 'partial', unit: 'items', completed: null, remaining: null });
  } else {
    if (stored < count) {
      const partial = partialStowReceipt(bot, pred, count, stored);
      ctx.partial?.(partial);
      text = partial + '。' + text;
    }
    ctx.recordDecision?.(stowDecision(item, count, stored));
  }
  const anchor = isSpawnAnchorBlock(item) ? anchorInHandNote(bot, ctx, [zhName(item)], '存走') : '';
  const remainingBestWeapon = stored > 0 && bestCarriedWeaponScoreBefore >= 500 && typeof bot.inventory?.items === 'function'
    ? bot.inventory.items().reduce((best, s) => Math.max(best, meleeWeaponScore(s, bot.registry as never)), 0)
    : bestCarriedWeaponScoreBefore;
  const weaponWarn = stored > 0 && bestCarriedWeaponScoreBefore >= 500 && remainingBestWeapon < bestCarriedWeaponScoreBefore - 50
    ? `（⚠ 提示：已将当前最强武器${zhName(item)}存入仓库，随身剩余武器较弱，下次外出记得取回）`
    : '';
  return `${text}${anchor}${weaponWarn}`;
}

/** 存进已经打开的服务端容器窗口；物品名和位置都从窗口读，不猜玩家头或槽位。 */
async function awaitCurrentWindow(bot: Bot, ctx: SkillContext): Promise<Bot['currentWindow']> {
  for (let attempt = 0; attempt < 15 && !bot.currentWindow; attempt++) {
    checkAbort(ctx);
    await sleep(100);
  }
  checkAbort(ctx);
  return bot.currentWindow;
}

/** Never send a click to a replacement window, including within an absorbed batch. */
function requireSameWindow(bot: Bot, win: NonNullable<Bot['currentWindow']>): void {
  if (bot.currentWindow !== win) throw new SkillBlocked(
    '容器窗口已关闭或被替换，不能继续本次存取或整理', [], 'local', 'container-window-changed');
  assertStorageWritable(win);
}

type CompactStack = { type: number; metadata?: number; count: number; stackSize?: number;
  nbt?: unknown; components?: unknown; removedComponents?: unknown; name?: string };

/** 1.20.6 物品组件决定能否堆叠；仅比较 type/name 会把不同附魔或自定义物品混为一谈。 */
export function compactStackKey(item: CompactStack): string {
  return JSON.stringify([item.type, item.metadata ?? 0, item.nbt ?? null,
    item.components ?? [], item.removedComponents ?? []]);
}

/** 只整理已打开容器的槽位，不碰玩家背包，也不丢弃或改造装备。 */
export async function skillCompact(bot: Bot, ctx: SkillContext): Promise<string> {
  const win = await awaitCurrentWindow(bot, ctx);
  if (!win || win.inventoryStart <= 0 || win.inventoryEnd <= win.inventoryStart) {
    throw new SkillBlocked('当前没有打开可整理的容器；先用 use 打开箱子，或输入服务端提供的打开仓库命令');
  }
  const menu = selectionMenuTitle(win.title, win);
  if (menu) {
    bot.closeWindow(win);
    throw new SkillBlocked(`${menu}是选择菜单，图标不是实际物品，不能整理`);
  }
  requireSameWindow(bot, win);
  ctx.holdWindow?.(win);
  const cells = win.slots as Array<CompactStack | null>;
  const limit = win.inventoryStart;
  const free = (): number => cells.slice(0, limit).filter((s) => !s).length;
  const beforeFree = free();
  let merges = 0;
  let failure: string | null = null;
  const keepOpen = consumesOpenWindow(ctx.batch?.steps[ctx.batch.index + 1]);
  let completed = false;
  try {
    for (let dest = 0; dest < limit; dest++) {
      checkAbort(ctx);
      requireSameWindow(bot, win);
      const target = cells[dest];
      if (!target) continue;
      const max = target.stackSize ?? (bot.registry.itemsByName as Record<string, { stackSize?: number }> | undefined)
        ?.[target.name ?? '']?.stackSize ?? 1;
      if (max <= 1 || target.count >= max) continue;
      const key = compactStackKey(target);
      for (let source = dest + 1; source < limit && cells[dest]?.count! < max; source++) {
        checkAbort(ctx);
        requireSameWindow(bot, win);
        const stack = cells[source];
        if (!stack || compactStackKey(stack) !== key) continue;
        const before = cells[source]?.count ?? 0;
        try { await bot.moveSlotItem(source, dest); }
        catch (error) {
          if (error instanceof Aborted || isInventoryClickError(error) || (error instanceof SkillBlocked && error.code === 'container-window-changed')) throw error;
          failure = zhErrorText((error as Error).message); break;
        }
        requireSameWindow(bot, win);
        if ((cells[source]?.count ?? 0) < before) merges++;
      }
      if (failure) break;
    }
    completed = failure === null;
    if (completed && keepOpen) ctx.holdWindow?.(win);
  } finally {
    if (bot.currentWindow === win && (!completed || !keepOpen || ctx.aborted())) bot.closeWindow(win);
  }
  const afterFree = free();
  ctx.diag?.write({ lane: 'skill', event: 'container-compact', taskId: ctx.taskId,
    msg: `容器整理:合堆 ${merges} 次，空格 ${beforeFree}→${afterFree}`,
    data: { merges, beforeFree, afterFree, failure },
  });
  return `容器同类物品合堆 ${merges} 次，空格 ${beforeFree}→${afterFree}`
    + (failure ? `；有点击未完成:${failure}` : '')
    + (afterFree === 0 ? '；已无可合并的物品，需把多余装备取到其他仓库才能继续收奖励' : '；重新打开奖励箱可领取待入箱奖励');
}

interface OpenTransferReceipt {
  ok: boolean;
  partial?: string;
  text: string;
  decision?: Partial<StepDecision>;
  code?: SkillBlocked['code'];
}

function noOpenTransfer(item: string, count: number, text: string): OpenTransferReceipt {
  return { ok: false, text, decision: { status: 'blocked', unit: 'items', completed: 0, remaining: count,
    retryable: false, next_safe_read: { tool: 'mc_bag', arguments: { item, detail: 'slots' } } } };
}

// Check every indexed slot: Array.every skips holes in a partial inventory.
function confirmedContainerCount(bot: Bot, win: NonNullable<Bot['currentWindow']>, pred: InvPred): number | null {
  if (!containerReadConfirmed(bot, win) || !Number.isSafeInteger(win.inventoryStart)
    || win.inventoryStart <= 0 || win.slots.length < win.inventoryStart) return null;
  let count = 0;
  for (let i = 0; i < win.inventoryStart; i++) {
    const item = win.slots[i];
    if (item === null) continue;
    if (!item || typeof item.name !== 'string' || !item.name
      || !Number.isSafeInteger(item.count) || item.count <= 0) return null;
    if (pred(item.name, item)) count += item.count;
  }
  return count;
}

function containerSelectorMissing(bot: Bot, win: NonNullable<Bot['currentWindow']>, pred: InvPred): boolean {
  return confirmedContainerCount(bot, win, pred) === 0;
}

function containerCount(win: NonNullable<Bot['currentWindow']>, pred: InvPred): number {
  return win.slots.slice(0, win.inventoryStart)
    .reduce((total, item) => total + (item && pred(item.name, item) ? item.count : 0), 0);
}

type TransferDirection = 'take' | 'stow';

// A trailing unconditional menu_close is the settlement boundary of a grouped
// transfer. Closing *after* the receipt would freeze provisional slot counts
// into an unknown outcome even though this very batch owns the final close.
function transferWindowPlan(batch: SkillContext['batch'], lastIndex: number | undefined) {
  const index = lastIndex === undefined ? -1 : lastIndex + 1;
  const next = batch?.steps[index];
  const close = next?.skill === 'menu_close' && next.needs === undefined && next.expect === undefined;
  return {
    retain: !close && consumesOpenWindow(next),
    close(bot: Bot, win: NonNullable<Bot['currentWindow']>) {
      if (bot.currentWindow !== win || inventoryClickState(bot).phase !== 'ready') return false;
      bot.closeWindow(win);
      if (close && !bot.currentWindow) batch!.absorb(index, '存取后已关闭原容器 #' + win.id);
      return true;
    },
  };
}
// Only provisional transfers in this exact window can affect its later reconciliation.
const retainedTransfers = new WeakMap<NonNullable<Bot['currentWindow']>, Array<{ item: string; direction: TransferDirection }>>();

function openTransferReceipt(
  item: string, requested: number, attempted: number, containerDelta: number, carriedDelta: number | null,
  direction: TransferDirection, retained: boolean, failure: string | null, bot: Bot, win: NonNullable<Bot['currentWindow']>,
  stowMatch?: InvPred,
): OpenTransferReceipt {
  const verb = direction === 'take' ? '取出' : '存入';
  const next = { tool: 'mc_bag', arguments: { item, detail: 'slots' } };
  // A simultaneous pickup or use can change carried stock without moving an item in this container.
  const moved = Math.min(carriedDelta ?? 0, containerDelta, attempted, requested);
  const prior = retainedTransfers.get(win) ?? [];
  const opposite = prior.some(entry => entry.direction !== direction && (matchItemName(item, entry.item, bot.registry)
    || matchItemName(entry.item, item, bot.registry)));
  if (retained && moved > 0) {
    prior.push({ item, direction });
    retainedTransfers.set(win, prior);
  }
  if (moved <= 0 || retained || opposite) {
    const pending = retained && moved > 0;
    const explanation = pending ? `当前窗口暂见双方变化 ${moved} 个，窗口保持打开；关窗后再核对最终数量`
      : opposite ? '同一窗口已对该物品做过反向操作，最终净数无法证明本步数量'
      : '未确认容器与随身槽有对应的数量变化';
    const text = `已尝试${verb}${zhName(item)}；${explanation}${failure ? '（' + failure + '）' : ''}。勿直接重发。`;
    return {
      ok: pending, text, code: 'container-transfer-unconfirmed',
      decision: {
        status: 'unknown', reason: 'container-transfer-unconfirmed', completed: null, remaining: null,
        unit: 'items', retryable: false, next_safe_read: next,
        continue_when: '先核对随身和原容器的实际数量，再决定是否需要补取或补存。',
      },
    };
  }
  const remaining = requested - moved;
  const text = direction === 'take' ? `从当前窗口取出${zhName(item)}×${moved}` : `往当前打开的容器存了${zhName(item)}×${moved}`;
  const source = direction === 'take' ? `包里多了 ${moved} 个` : '关窗后已核对随身减少';
  const partial = remaining && direction === 'stow' && stowMatch
    ? partialStowReceipt(bot, stowMatch, requested, moved) : undefined;
  return {
    ok: true,
    ...(partial ? { partial } : {}),
    text: partial ? text + '；' + partial
      : text + (remaining ? `（请求 ${requested}，已确认 ${moved}，差 ${remaining}）` : '') + '；' + source,
    decision: {
      status: remaining ? 'partial' : 'completed', completed: moved, remaining,
      unit: 'items', retryable: false, next_safe_read: next,
    },
  };
}

function finishOpenTransfer(first: OpenTransferReceipt, ctx: SkillContext): void {
  if (!first.ok) throw new SkillBlocked(first.text, [], 'local', first.code, first.decision);
  if (first.decision) ctx.recordDecision?.(first.decision);
  if (first.decision?.status === 'partial') {
    ctx.partial?.(first.partial ?? `已确认 ${first.decision.completed} 个，还差 ${first.decision.remaining} 个；先核对再补足`);
  }
  if (first.decision?.status === 'unknown') ctx.partial?.('当前为留窗读数，本步的最终数量待关窗核对');
}

export async function stowIntoOpenWindow(
  bot: Bot, call: Extract<SkillCall, { skill: 'stow' }>, ctx: SkillContext,
): Promise<string> {
  const win = await awaitCurrentWindow(bot, ctx);
  if (!win || win.inventoryStart <= 0 || win.inventoryEnd <= win.inventoryStart) {
    throw new SkillBlocked('当前没有打开可存东西的容器窗口;先用 use 打开要存入的物品或容器');
  }
  const menu = selectionMenuTitle(win.title, win);
  if (menu) {
    bot.closeWindow(win);
    throw new SkillBlocked(`${menu}是领奖或选择菜单，槽位图标是按钮，不是可存放物品的容器；改用真正可存放的箱子`);
  }
  requireSameWindow(bot, win);
  ctx.holdWindow?.(win);
  const view = playerInvIn(bot, win);
  const plan: Array<{ stepIndex: number | null; call: Extract<SkillCall, { skill: 'stow' }> }> = [
    { stepIndex: null, call },
  ];
  const batch = ctx.batch;
  if (batch) {
    const names = [call.item];
    for (let i = batch.index + 1; i < batch.steps.length; i++) {
      const next = batch.steps[i];
      if (next.skill !== 'stow' || next.into !== 'open' || next.needs !== undefined || next.expect !== undefined) break;
      if (names.some((name) => matchItemName(name, next.item, bot?.registry) || matchItemName(next.item, name, bot?.registry))) break;
      plan.push({ stepIndex: i, call: next });
      names.push(next.item);
    }
  }
  const entries: Array<{
    stepIndex: number | null; item: string; pick?: string; pred: InvPred;
    ids:Set<string>; before: number; wanted: number; requested: number; attempted: number; containerDelta: number; moved: number; failure: string | null;
  }> = [];
  const lastIndex = plan.at(-1)?.stepIndex ?? batch?.index;
  const windowPlan = transferWindowPlan(batch, lastIndex);
  let retained = windowPlan.retain;
  let boundWindow: ReturnType<typeof refreshObservedWindow>;
  let transfersCompleted = false;
  try {
    for (const step of plan) {
      requireSameWindow(bot, win);
      const pred = itemPredOf(bot, step.call.item, step.call.pick);
      const entry = {
        stepIndex: step.stepIndex, item: step.call.item, pick: step.call.pick, pred,
        before: invCountIn(view, pred), wanted: Math.min(step.call.count, invCountIn(view, pred)),
        ids:new Set<string>(), requested: step.call.count, attempted: 0, containerDelta: 0, moved: 0, failure: null as string | null,
      };
      entries.push(entry);
      const containerBefore = containerCount(win, pred);
      while (entry.moved < entry.wanted) {
        checkAbort(ctx);
        requireSameWindow(bot, win);
        const rule = ctx.transferRule?.();
        const stacks = view.items();
        const { item: next, exact } = stowSource(stacks, pred, rule, win.inventoryEnd-9);
        if (!next) break;
        const requested = Math.min(next.count, entry.wanted - entry.moved);
        const floor = ctx.materialFloor?.(next.name) ?? 0;
        if ((floor && invCountIn(view,name=>name===next.name) - requested < floor) || underQualifiedFloor(stacks,next,requested,rule,win.inventoryEnd-9)) {
          entry.failure=goalHold(next.name);
          break;
        }
        const plan = planStowTransfer(win, next, requested);
        if (exact) plan.exact = true;
        const amount = plan.count;
        if (!amount) { entry.failure = plan.failure!; break; }
        if (plan.exact && typeof bot.clickWindow !== 'function') { entry.failure = '无法安全区分同类物品，未搬动'; break; }
        const old = invCountIn(view, pred);
        try {
          if ((entry.pick || plan.exact) && typeof bot.clickWindow === 'function') {
            entry.attempted = entry.moved + amount;
            await transferInventoryStackConfirmed(bot, win, next.slot, 0, win.inventoryStart, amount, ctx);
          } else if (entry.pick && next.count === 1) {
            const empty = win.slots.slice(0, win.inventoryStart).findIndex((it) => it === null);
            if (empty < 0) { entry.failure = '容器没有空格了'; break; }
            entry.attempted = entry.moved + 1;
            await confirmContainerTransfer(bot, win, () => moveExactSlot(bot, next.slot, empty));
          } else {
            entry.attempted = entry.moved + amount;
            await confirmContainerTransfer(bot, win, () => bot.transfer({ window: win, itemType: next.type, metadata: next.metadata ?? null,
              count: amount, sourceStart: entry.pick ? next.slot : win.inventoryStart,
              sourceEnd: entry.pick ? next.slot + 1 : win.inventoryEnd,
              destStart: 0, destEnd: win.inventoryStart }));
          }
        } catch (err) {
          if (err instanceof Aborted || isInventoryClickError(err) || (err instanceof SkillBlocked && err.code === 'container-window-changed')) throw err;
          entry.failure = zhErrorText((err as Error).message);
          break;
        }
        requireSameWindow(bot, win);
        const delta = old - invCountIn(view, pred);
        if (delta <= 0) { entry.failure = '窗口里一格都没动'; break; }
        entry.ids.add(next.name);
        entry.moved += delta;
      }
      requireSameWindow(bot, win);
      entry.containerDelta = containerCount(win, pred) - containerBefore;
    }
    boundWindow=refreshObservedWindow(bot,win);
    transfersCompleted = true;
  } finally {
    retained &&= transfersCompleted && !ctx.aborted()
      && entries.every((entry) => entry.moved > 0 && entry.failure === null);
    if (!retained) windowPlan.close(bot, win);
  }
  let first: OpenTransferReceipt | null = null;
  let completed = false;
  let allOk = true;
  try {
    for (const entry of entries) {
      let result: OpenTransferReceipt;
      if (entry.wanted <= 0) {
        result = noOpenTransfer(entry.item, entry.requested, noSuchItem(bot, entry.item, entry.pick).message);
      } else if (entry.attempted <= 0) {
        result = noOpenTransfer(entry.item, entry.requested, `当前窗口没有存进${zhName(entry.item)}:${entry.failure ?? '可能已经满了或服务端拒绝了'}`);
      } else {
        const conf = await awaitInvConfirm(() => {
          if (!retained) return inventoryReadConfirmed(bot) ? invCount(bot, entry.pred) : entry.before;
          if (bot.currentWindow !== win) throw new SkillBlocked('存物对账时容器窗口已关闭或被替换，不能确认本次存入',
            [], 'local', 'container-window-changed');
          return invCountIn(view, entry.pred);
        }, entry.before, -1, ctx, retained ? WINDOW_SETTLE_MS : 0);
        result = openTransferReceipt(entry.item, entry.requested, entry.attempted, entry.containerDelta,
          conf.status === 'confirmed' ? conf.moved : null, 'stow', retained, entry.failure, bot, win, entry.pred);
        if(boundWindow && conf.status==='confirmed' && result.ok && conf.moved===entry.containerDelta && conf.moved===entry.moved && conf.moved>0 && entry.ids.size===1)
          boundWindow.book.confirmedDeposit?.(boundWindow.at,[...entry.ids][0],conf.moved,Date.now());
      }
      allOk &&= result.ok;
      if (entry.stepIndex === null) first = result;
      else batch?.absorb(entry.stepIndex, `(跟第 ${batch.index + 1} 步同一次开窗)${result.text}`, result.ok, result.decision);
    }
    finishOpenTransfer(first!, ctx);
    completed = true;
    if (retained && allOk) ctx.holdWindow?.(win);
    return first!.text;
  } finally {
    if (bot.currentWindow === win && (!completed || !allOk || ctx.aborted()) && inventoryClickState(bot).phase === 'ready') bot.closeWindow(win);
  }
}

/**
 * take 的 at 形态:点名哪一格容器。炉子有输入原料时 all:true 只取输出；
 * 点名 item 可取回原料或燃料。箱子族走 openContainer。
 */
export async function skillTakeAt(
  bot: Bot,
  call: Extract<SkillCall, { skill: 'take' }>,
  ctx: SkillContext,
): Promise<string> {
  const cell = resolveAt(bot, call.at!);
  const rescue = emergencyTakeGuard(call);
  if (rescue) {
    if (!rescue()) throw new SkillBlocked('补给条件已变化，未移动或打开容器');
  } else {
    checkAbort(ctx);
    const issue = unloadedApproachNote(bot, cell);
    if (issue) throw new SkillBlocked(issue, [], 'local', 'target-not-ready');
    await reachStorageCell(bot, cell, ctx);
  }
  checkAbort(ctx);
  const block = blockAtCell(bot, cell);
  if (!block) throw new SkillBlocked(`${cellText(cell)} 所在区块没加载`);
  if (FURNACE_KINDS.has(block.name)) return takeFromFurnace(bot, call, cell, block, ctx);
  if (block.name === 'brewing_stand') return takeFromBrewingStand(bot, call, cell, block, ctx);
  if (CONTAINER_FIND.includes(block.name)) return takeFromChestAt(bot, call, cell, block, ctx);
  const stale = ctx.chests?.forget(dimensionOf(bot), cell) ?? false;
  throw new SkillBlocked(`${cellText(cell)} 那一格是${zhName(block.name)},不是箱子、炉子或酿造台,take 掏不了它`
    + (stale ? ';已从仓储账移除这个过期坐标' : ''));
}

/** Every expected item must increase in a confirmed player inventory. A second
 * type or a larger unrelated gain cannot cover a missing stack. */
async function confirmWithdrawals(
  bot: Bot, ctx: SkillContext, before: ReadonlyMap<string, number>,
  expected: ReadonlyMap<string, number>, where: string,
): Promise<void> {
  const confirmed = () => {
    if (bot.currentWindow || !inventoryReadConfirmed(bot) || !expected.size) return 0;
    const now = invSnapshot(bot);
    for (const [name, amount] of expected) {
      if (!(amount > 0) || (now.get(name) ?? 0) - (before.get(name) ?? 0) < amount) return 0;
    }
    return 1;
  };
  const conf = await awaitInvConfirm(confirmed, 0, 1, ctx, 100);
  if (conf.status !== 'confirmed') throw unverifiedWithdrawal(where, conf.status);
}

function unverifiedWithdrawal(where: string, status?: 'rolled-back' | 'timeout', prior?: number): SkillBlocked {
  const why = status === 'rolled-back' ? '先前读到的增量已回退' : '背包增量未完整确认';
  return new SkillBlocked(`${where}已尝试取物，${why}。${prior ? `其他容器此前已确认 ${prior} 个。` : ''}先核对背包，不要重放。`,
    [], 'server', status === 'rolled-back' ? 'container-window-rollback' : 'container-transfer-unconfirmed',
    { status: 'unknown', completed: prior || null, remaining: null, unit: 'items', retryable: false,
      next_safe_read: { tool: 'mc_bag', arguments: {} } });
}

type StationItem = { name: string; count: number };
type TakeCall = Extract<SkillCall, { skill: 'take' }>;

function stationTakeLimit(where: string, raw: Bot['currentWindow'], slot: number, source: StationItem,
  amount: number, output: boolean): SkillBlocked | undefined {
  const { name, count } = source;
  if (output && amount < count)
    return new SkillBlocked(`${where}输出槽有 ${name}×${count}，只要 ${amount} 件，余量无法放回，未取。确需整槽再指定 item:"${name}",count:${count}`,
      [], 'local', 'target-not-ready');
  if (raw && stationBagRoom(raw, slot) < amount)
    return new SkillBlocked(`${where}取 ${name}×${amount} 前背包兼容空间不足或光标非空，未拿起该槽`, [], 'local', 'container-full');
  return undefined;
}

/** Native takeInput/takeFuel/takeOutput and putAway consume an entire slot.
 * Hold one shared budget across all station slots. Only the real window can
 * split a stack; furnace outputs reject returning a cursor remainder. */
function stationTake(bot: Bot, ctx: SkillContext, call: TakeCall, window: object, where: string) {
  const expected = new Map<string, number>();
  let taken = 0;
  let limit: SkillBlocked | undefined;
  const remaining = () => call.all ? Infinity : (call.count ?? 1) - taken;
  const active = () => !limit && remaining() > 0;
  const grab = async (slot: number, source: StationItem, read: () => StationItem | null, whole: () => Promise<unknown>,
    output = false): Promise<number> => {
    checkAbort(ctx);
    if (!active()) return 0;
    const { name, count } = source;
    const amount = Math.min(count, remaining());
    const current = bot.currentWindow;
    const raw = current === window && Array.isArray(current.slots) && Number.isInteger(current.inventoryStart) ? current : null;
    if (raw ? raw.slots[slot] !== source : amount < count || (current && current !== window) || 'inventoryStart' in window)
      throw new SkillBlocked('未锁定工作站窗口和槽位，无法安全定量取物，未点击', [], 'local', 'container-window-changed');
    limit = stationTakeLimit(where, raw, slot, source, amount, output);
    if (limit) return 0;
    try {
      if (raw) await transferInventoryStackConfirmed(bot, raw, slot, raw.inventoryStart, raw.inventoryEnd, amount, ctx);
      else await whole(); // high-level station adapters without raw slots, whole stack only
    } catch (error) {
      if (error instanceof Aborted || isInventoryClickError(error)) throw error;
      throw unverifiedWithdrawal(where);
    }
    const after = read();
    if (after ? after.name !== name || after.count !== count - amount : amount !== count)
      throw unverifiedWithdrawal(where);
    taken += amount;
    expected.set(name, (expected.get(name) ?? 0) + amount);
    return amount;
  };
  const confirm = async (before: ReadonlyMap<string, number>, balance = ''): Promise<string> => {
    if (!taken && limit) throw limit;
    if (!taken) return '';
    await confirmWithdrawals(bot, ctx, before, expected, where);
    const short = !!limit || (!call.all && remaining() > 0);
    const want = call.all ? (limit ? null : taken) : (call.count ?? 1);
    if (want !== null) ctx.progress?.(taken, want);
    ctx.recordDecision?.({ status: short ? 'partial' : 'completed', completed: taken,
      remaining: want === null ? null : want - taken, unit: 'items', retryable: false,
      ...(short ? { next_safe_read: { tool: 'mc_bag', arguments: { detail: 'slots' } } } : {}) });
    if (!short) return '';
    const note = `实际取出 ${taken}${want === null ? '' : '/' + want}；${limit?.message ?? (balance || '槽内符合的物品不足')}`;
    ctx.partial?.(note);
    return '；' + note;
  };
  return { active, grab, confirm, expected };
}

function furnaceInputTake(cell: Cell, input: { name: string; count: number }): string {
  return JSON.stringify({ skill: 'take', at: [cell.x, cell.y, cell.z], item: input.name, count: input.count });
}

export async function takeFromFurnace(
  bot: Bot,
  call: Extract<SkillCall, { skill: 'take' }>,
  cell: Cell,
  block: NonNullable<ReturnType<Bot['blockAt']>>,
  ctx: SkillContext,
): Promise<string> {
  const where = `(${cell.x}, ${cell.y}, ${cell.z}) 的${zhName(block.name)}`;
  const show = new ShowPacer(() => ctx.showTempo?.() ?? null, { bot, ctx });
  await show.openGap();
  let furnace: Awaited<ReturnType<Bot['openFurnace']>>;
  try {
    furnace = await openWindowGuarded(bot, ctx, () => {
      assertBlockVisibleForInteraction(bot, cell, `打开${zhName(block.name)}`);
      return bot.openFurnace(block);
    });
  } catch (err) {
    if (err instanceof Aborted || err instanceof SkillBlocked) throw err;
    throw new SkillBlocked(`打不开 ${where}: ${zhErrorText((err as Error).message)}`);
  }
  const before = invSnapshot(bot);
  const pred: InvPred | null = call.item
    ? (name, stack) => matchMaterialName(bot.registry, call.item!, name)
      && itemMatchesPick(call.pick, stack, bot.registry as never)
    : null;
  const parts: string[] = [];
  const transfer = stationTake(bot, ctx, call, furnace, where);
  let recoveredRawWheat = 0;
  let furnaceOutput: {item:string; count:number} | undefined;
  let leftBehind: string | null = null;
  let partialBalance = '';
  let pendingInput: string | null = null;
  let emptyOutput = '';
  try {
    await show.beat('open');
    const grab = async (
      slot: number, label: string, read: () => StationItem | null, out: () => Promise<unknown>,
    ): Promise<void> => {
      if (!transfer.active()) return;
      const s = read();
      if (!s) return;
      if (pred && !pred(s.name, s as never)) {
        leftBehind = leftBehind ?? `${zhName(s.name)}×${s.count} 不是要取的,留在炉里`;
        return;
      }
      const amount = await transfer.grab(slot, s, read, out, slot === 2);
      if (slot === 0 && s.name === 'wheat' && amount > 0) recoveredRawWheat = amount;
      if (slot === 2 && amount > 0) furnaceOutput = {item:s.name,count:amount};
      if (!amount) return;
      const left = read()?.count ?? 0;
      parts.push(`${label}${zhName(s.name)}×${amount}${left ? `（该槽余${left}）` : ''}`);
      await show.beat('click');
    };
    await grab(2, '输出槽的', () => furnace.outputItem() ?? null, () => furnace.takeOutput());
    const tookOutput = parts.length > 0;
    const input = furnace.inputItem();
    if (call.all && input) {
      pendingInput = `${zhName(input.name)}×${input.count}`;
      leftBehind = `输入槽还有${pendingInput},原料和燃料留在炉里;要收回请用 take 的 item+count 点名`;
    } else {
      await grab(0, '没烧完的', () => furnace.inputItem() ?? null, () => furnace.takeInput());
      await grab(1, '没烧掉的燃料', () => furnace.fuelItem() ?? null, () => furnace.takeFuel());
    }
    // 槽位剩什么重新入账;估时还需确认炉火与进度。
    const state = {
      input: furnace.inputItem() ?? null,
      fuel: furnace.fuelItem() ?? null,
      output: furnace.outputItem() ?? null,
    };
    const now = Date.now();
    const doneAt = furnaceDoneAt(furnace, state.input, block.name, now, bot);
    ctx.chests?.rememberFurnace(dimensionOf(bot), cell, block.name, state, now, doneAt);
    // Report both sides of a short transfer only after confirming the inventory
    // delta. A raw stack is not an output, nor proof the next item is cooking.
    if (tookOutput && state.input && !state.output && call.item && !call.all) {
      const remaining = nextFurnaceOutputWaitMs(block.name, state.input.count, doneAt, now);
      const next = remaining > 0
        ? `按当前进度约 ${Math.ceil(remaining / 1000)} 秒后核对下一件，不用重复投料`
        : !state.fuel && !(furnaceReadings(bot, furnace, block.name).fuel > 0)
          ? `燃料槽空，未确认炉火；确认停炉且有权收回原料再用 ${furnaceInputTake(cell, state.input)}`
          : '先核对炉火与进度，不用重复投料';
      const gained = [...transfer.expected].map(([name, n]) => name + '×' + n).join('、');
      partialBalance = `入包 ${gained}；输入槽 ${state.input.name}×${state.input.count}；${next}`;
    }
    if (!parts.length && state.input && !state.output) {
      if (call.item && !call.pick && !call.all && doneAt !== null) {
        rememberTakeMiss(bot, ctx.chests, cell, call.item, now);
      }
      // One item can be ready long before the whole input stack. Never
      // infer production from occupied slots, or re-submit the smelt.
      const remaining = nextFurnaceOutputWaitMs(block.name, state.input.count, doneAt, now);
      emptyOutput = remaining > 0
        ? `。输出槽空，已读到炉火和进度，按当前速度约 ${Math.ceil(remaining / 1000)} 秒后再核对下一件，不用重复投料`
        : '。输出槽空，未同时确认有效炉火和进度。不要反复取货，先核对配方和燃料';
    }
    await show.beat('close');
  } finally {
    show.closeWindow(furnace as never, () => furnace.close());
  }
  const short = await transfer.confirm(before, partialBalance);
  if (furnaceOutput) ctx.recordDecision?.({furnaceOutput});
  ctx.diag?.write({
    lane: 'skill', event: parts.length === 0 ? 'take-none' : 'take-done', taskId: ctx.taskId,
    msg: `${where}:取走 ${parts.length} 个槽(${parts.join('、') || '空'})`,
    data: { at: cell, from: block.name, parts, item: call.item ?? null },
  });
  if (parts.length === 0) {
    throw new SkillBlocked(
      pendingInput
        ? `${where}没有取出输出槽物品;${leftBehind}${emptyOutput}`
        : call.item
        ? `${where}三个槽里没有${zhName(call.item)}${leftBehind ? `(${leftBehind})` : ''}${emptyOutput}`
        : `${where}三个槽都是空的,没东西可取`,
    );
  }
  const head = `从${where}取了:${parts.join('、')}${leftBehind ? `;${leftBehind}` : ''}`;
  let preparation = '';
  if (recoveredRawWheat && !bot.currentWindow && inventoryReadConfirmed(bot) && !heldInventoryCursor(bot)) {
    const carried = invSnapshot(bot).get('wheat') ?? 0;
    const balance = spareWheat(carried, ctx.materialFloor?.('wheat') ?? 0);
    if (balance && carried >= (before.get('wheat') ?? 0) + recoveredRawWheat) {
      const next = balance.free >= 3
        ? '可用'+balance.free+'，做一份用 {"skill":"craft","item":"bread","count":1}'
        : balance.gap;
      preparation = '。小麦仅取回原料。'+balance.stock+'，'+next+'。'+foodPreparation('wheat')+'，以本服配方为准。';
    }
  }
  return `${head};包里多了 ${invGains(before, bot).join('、') || '(没读出增量)'}${short}${preparation}`;
}

export async function takeFromChestAt(
  bot: Bot,
  call: Extract<SkillCall, { skill: 'take' }>,
  cell: Cell,
  block: NonNullable<ReturnType<Bot['blockAt']>>,
  ctx: SkillContext,
): Promise<string> {
  const where = `(${cell.x}, ${cell.y}, ${cell.z}) 的${zhName(block.name)}`;
  assertBlockVisibleForInteraction(bot, cell, `打开${zhName(block.name)}`);
  // Read player slots before opening. A goal can never add a selection to a
  // withdrawal. It can only influence the order of an explicit all:true.
  const preferred = call.all && !call.item && !call.pick ? ctx.missingGoalStock?.() : undefined;
  const show = new ShowPacer(() => ctx.showTempo?.() ?? null, { bot, ctx });
  await show.openGap();
  let chest: Awaited<ReturnType<Bot['openContainer']>>;
  try {
    chest = await openContainerBlock(bot, block, ctx);
  } catch (err) {
    if (err instanceof Aborted || err instanceof SkillBlocked) throw err;
    throw new SkillBlocked(`打不开 ${where}: ${zhErrorText((err as Error).message)}`);
  }
  const before = invSnapshot(bot);
  const {pred,exact} = call.item && !call.all ? stockTake(bot,call.item,call.pick,ctx)
    : {pred:call.item ? itemPredOf(bot,call.item,call.pick) : () => true, exact:false};
  let want = call.count ?? 1;
  const taken = new Map<string, number>();
  let took = 0;
  let failure: string | null = null;
  let noRoom = false;
  let missing = false, attempted = false;
  let nestedMenu: NestedContainerMenu | null = null;
  let nestedVisited: string[] = [];
  let nestedSighted: NestedSightedMatch[] = [];
  let nestedReadOnly = false;
  let snap: ReturnType<typeof rememberChest> = { items: [], usedSlots: 0, slots: 27 };
  try {
    await show.beat('open');
    // Freeze the denominator before any click. A late deposit is not part
    // of this request and freeing a slot does not mean the box is empty.
    if (call.all) {
      const initial = confirmedContainerCount(bot, chest, pred);
      if (initial === null) throw new SkillBlocked('容器槽位未完整确认，未开始整箱取物。请先核对窗口',
        [], 'local', 'inventory-read-unconfirmed');
      want = initial;
    }
    const matches = (typeof chest.containerItems === 'function' ? chest.containerItems() : [])
      .filter((i: InvItem) => pred(i.name, i));
    const rescue=emergencyTakeGuard(call);
    if (rescue && (!rescue() || chest.inventoryStart !== 27 || detectNestedContainerMenu(chest)
      || !matches.length || matches.some(it => mealExcluded(bot,it) || carriedItemVariant(it,itemCustomName(it))))) {
      throw new SkillBlocked('应急口粮未能在本人单箱中确认，未取物');
    }
    if (matches.length === 0 && call.item) {
      const candidateMenu = detectNestedContainerMenu(chest);
      if (candidateMenu) {
        rememberNonStorageMenu(bot, cell);
        const nestedRes = await takeFromNestedContainerMenu({
          bot,
          initialOuter: chest,
          reopenOuter: () => openContainerBlock(bot, block, ctx),
          menu: candidateMenu,
          requestedItem: call.item,
          pred,
          want,
          ctx,
        });
        if (!nestedRes.notMenu) {
          nestedMenu = candidateMenu;
          nestedVisited = nestedRes.visitedLabels;
          nestedSighted = nestedRes.sightedMatches;
          nestedReadOnly = nestedRes.readOnlyChild;
          took = nestedRes.took;
          for (const [k, v] of nestedRes.taken) taken.set(k, (taken.get(k) ?? 0) + v);
        }
      }
    }
    if (!nestedMenu) {
      missing = matches.length === 0 && containerSelectorMissing(bot, chest, pred);
      const view = playerInvIn(bot, chest);
      if (preferred?.length && matches.length>1 && !detectNestedContainerMenu(chest)) {
        const slots=chest.slots.slice(chest.inventoryStart,chest.inventoryEnd);
        const free=slots.filter(it=>it===null).length;
        if (slots.length===INVENTORY_SLOTS && free>0 && free<matches.length) {
          // A pickup on approach can invalidate an earlier zero. Move just
          // one plain stack per still missing item to the front, stably.
          const need=new Set(preferred);
          for (const item of slots) if (item) need.delete(item.name);
          const first = new Set<(typeof matches)[number]>();
          for (const item of matches) {
            if (!need.has(item.name) || carriedItemVariant(item, itemCustomName(item))) continue;
            first.add(item);
            need.delete(item.name);
          }
          matches.sort((a,b) => Number(first.has(b)) - Number(first.has(a)));
        }
      }
      for (const it of matches) {
        if (took >= want) break;
        checkAbort(ctx);
        const n = Math.min(it.count, want - took);
        const beforeN = invCountIn(view, (name) => name === it.name);
        try {
          attempted = true;
          await withdrawStack(bot, chest, it, n, ctx, exact);
        } catch (err) {
          if (err instanceof Aborted || isInventoryClickError(err)) throw err;
          if (/inventory is full/i.test((err as Error).message)) noRoom = true;
          failure = zhErrorText((err as Error).message);
          break;
        }
        const moved = invCountIn(view, (name) => name === it.name) - beforeN;
        if (moved <= 0) break;
        took += moved;
        taken.set(it.name, (taken.get(it.name) ?? 0) + moved);
        await show.beat('click');
      }
      snap = rememberChest(ctx, bot, cell, chest);
    } else {
      snap = containerStacks(chest, bot.registry as never);
    }
    await show.beat('close');
  } finally {
    if (bot.currentWindow && bot.currentWindow !== chest) {
      bot.closeWindow(bot.currentWindow);
    } else {
      show.closeWindow(chest as never, () => chest.close());
    }
  }
  ctx.diag?.write({
    lane: 'skill', event: took === 0 ? 'take-none' : 'take-done', taskId: ctx.taskId,
    msg: `${where}:窗口里点出 ${took} 个`,
    data: { at: cell, item: call.item ?? null, requested: want, took, failure, noRoom, nested: Boolean(nestedMenu) },
  });
  if (nestedMenu) {
    if (took === 0) {
      const hint = formatNestedContainerMenuHint(nestedMenu, cell);
      if (nestedReadOnly && nestedSighted.length > 0) {
        const hitText = nestedSighted.slice(0, 4).map(h => {
          const itemLabel = h.displayName ? `${h.displayName}(${zhName(h.id)})` : zhName(h.id);
          const globalNote = h.globalSlot !== null ? `，推算全局槽号 ${h.globalSlot}` : '';
          return `子箱「${h.entry.name}」${h.childTitle ? `（窗口「${h.childTitle}」）` : ''}槽位 #${h.slot}${globalNote} 有 ${itemLabel}×${h.count}`;
        }).join('；');
        throw new SkillBlocked(
          `已在${where}的嵌套子箱中找到目标物品（${hitText}），但该服务端分页子界面拦截了直接拖拽取物（只读展示面板）；`
            + '请按该服仓库取物命令（用对应页码与全局槽号核实取出）或菜单按钮操作，无需再盲猜地面箱。',
          [], 'server', 'nested-container-readonly', {
            status: 'blocked', completed: 0, remaining: want, unit: 'items',
            next_safe_read: { tool: 'mc_bag', arguments: {} },
          },
        );
      }
      throw new SkillBlocked(
        `${where}的嵌套子箱（已翻查 ${nestedVisited.join('、') || '0 个非空子箱'}）里没找到${itemAsked(call.item!, call.pick)}。${hint}`,
        [], 'local', 'container-selector-unmatched', {
          status: 'blocked', completed: 0, remaining: want, unit: 'items',
          next_safe_read: { tool: 'mc_bag', arguments: {} },
        },
      );
    }
    await confirmWithdrawals(bot, ctx, before, taken, where);
    const what = [...taken].map(([n, c]) => `${zhName(n)}×${c}`).join('、');
    const short = call.item && took < (call.count ?? 1) ? `(要 ${call.count ?? 1} 个,嵌套子箱里就取到这么多)` : '';
    ctx.progress?.(took, want);
    const balance = takeBalance(bot, call.item, call.pick);
    if (took < want) ctx.partial?.(`实际取出 ${took}/${want}；其余未取${balance}`);
    return `从${where}的嵌套子箱（${nestedVisited.join('、')}）取出${what}${short}${balance}`;
  }
  const inside = `箱里现在:${contentsText(snap.items, took === 0 && !!call.item)}`;
  if (took === 0) {
    if (noRoom) {
      throw new SkillBlocked(`背包 ${INVENTORY_SLOTS} 格全满了,${where}的东西取不出来。${inside}`,
        [], 'local', 'container-full', { completed: 0, remaining: want, unit: 'items',
          next_safe_read: { tool: 'mc_bag', arguments: {} } });
    }
    if (attempted) throw unverifiedWithdrawal(failure ? `${where}（${failure}）` : where);
    if (!missing) throw new SkillBlocked('容器槽位未完整确认，无法判断是否有目标物品。请重新核对窗口',
      [], 'local', 'inventory-read-unconfirmed');
    const identity = call.item ? storageSelectorHint(bot, call.item) : '';
    if (!identity && call.item && !call.pick) rememberTakeMiss(bot,ctx.chests,cell,call.item);
    const alternative = identity || (call.item && !call.pick ? takeShortageText(bot,ctx.chests,call.item) : '');
    throw new SkillBlocked(call.item
      ? `${where}里没取到${itemAsked(call.item, call.pick)}。${carriedTakeNote(bot, call.item, call.pick)}${alternative}${inside}` : `${where}是空的,没东西可取`,
      [], 'local', 'container-selector-unmatched', { status: 'blocked', completed: 0,
        remaining: want, unit: 'items', next_safe_read: { tool: 'mc_bag', arguments: {} } });
  }
  await confirmWithdrawals(bot, ctx, before, taken, where);
  const what = [...taken].map(([n, c]) => `${zhName(n)}×${c}`).join('、');
  const short = call.item && took < want
    ? `(要 ${want} 个,${noRoom ? '背包空间不足' : failure ? '其余未确认' : '箱里就这么多'})`
    : '';
  const head = `从${where}取出${what}${short}${failure && !short ? `(没取完:${failure})` : ''}`;
  ctx.progress?.(took, want);
  const incomplete = took < want;
  const uncertain = incomplete && Boolean(failure && !noRoom);
  const balance = uncertain ? '' : takeBalance(bot, call.item, call.pick);
  ctx.recordDecision?.({
    status: uncertain ? 'unknown' : incomplete ? 'partial' : 'completed',
    completed: took, remaining: uncertain ? null : Math.max(0, want - took), unit: 'items', retryable: false,
    ...(incomplete ? { next_safe_read: { tool: 'mc_bag', arguments: { detail: 'slots' } } } : {}),
  });
  if (incomplete) {
    const reason = noRoom ? '背包空间不足' : call.all || uncertain ? '其余未确认，先核对背包和原箱' : '来源不足';
    // Only partial() reaches some hosts. Keep the source and a bounded
    // transfer/holding split there too, especially when juggling full bags.
    let bulk = '';
    if (noRoom && call.all && !call.item && !call.pick) {
      const samples = [...taken].slice(0, 4).map(([name, delta]) => {
        const now = exactCarriedCount(bot, name);
        return (name.length > 36 ? name.slice(0, 35) + '…' : name) + '+' + delta + (now == null ? '' : '(现' + now + ')');
      });
      bulk = `；从${where}已取 ${samples.join('、')}${taken.size > samples.length ? '等' + taken.size + '种' : ''}` +
        '。存回原箱再取 all 可能又取回刚存的物品；搬空请换存放处，只取所需用 item/count';
    }
    ctx.partial?.(`实际取出 ${took}/${want}；${reason}${balance}${bulk}`);
  }
  return `${head}${balance}。${inside}`;
}

/** 当前已打开的容器窗口是取物来源；不走世界里的箱子搜索与寻路。 */
export async function takeFromOpenWindow(
  bot: Bot, call: Extract<SkillCall, { skill: 'take' }>, ctx: SkillContext,
): Promise<string> {
  const win = await awaitCurrentWindow(bot, ctx);
  if (!win || win.inventoryStart <= 0 || win.inventoryEnd <= win.inventoryStart) {
    throw new SkillBlocked('当前没有打开可取东西的容器窗口;先用 use 打开要取物的窗口');
  }
  const menu = selectionMenuTitle(win.title, win);
  if (menu) {
    bot.closeWindow(win);
    throw new SkillBlocked(`${menu}是选择菜单，槽位图标是按钮，不是可取走的物品；请使用菜单操作或服务端提供的文字命令`);
  }
  requireSameWindow(bot, win);
  ctx.holdWindow?.(win);
  const view = playerInvIn(bot, win);
  const plan: Array<{ stepIndex: number | null; call: Extract<SkillCall, { skill: 'take' }> }> = [
    { stepIndex: null, call },
  ];
  const batch = ctx.batch;
  if (batch) {
    const names = [call.item!];
    for (let i = batch.index + 1; i < batch.steps.length; i++) {
      const next = batch.steps[i];
      if (next.skill !== 'take' || next.from !== 'open' || next.needs !== undefined || next.expect !== undefined) break;
      if (names.some((name) => matchItemName(name, next.item!, bot?.registry) || matchItemName(next.item!, name, bot?.registry))) break;
      plan.push({ stepIndex: i, call: next });
      names.push(next.item!);
    }
  }
  const entries: Array<{
    stepIndex: number | null; item: string; pick?: string; pred: InvPred;
    before: number; wanted: number; attempted: number; containerDelta: number; moved: number; failure: string | null;
    observed: ReturnType<typeof containerStacks>; sourceMissing: boolean;
  }> = [];
  const lastIndex = plan.at(-1)?.stepIndex ?? batch?.index;
  const windowPlan = transferWindowPlan(batch, lastIndex);
  let retained = windowPlan.retain;
  let transfersCompleted = false;
  try {
    for (const step of plan) {
      requireSameWindow(bot, win);
      const item = step.call.item!;
      const {pred,exact} = stockTake(bot,item,step.call.pick,ctx);
      const entry = {
        stepIndex: step.stepIndex, item, pick: step.call.pick, pred,
        before: invCountIn(view, pred), wanted: step.call.count ?? 1,
        attempted: 0, containerDelta: 0, moved: 0, failure: null as string | null,
        observed: containerStacks(win, bot.registry as never),
        sourceMissing: containerSelectorMissing(bot, win, pred),
      };
      entries.push(entry);
      const containerBefore = containerCount(win, pred);
      while (entry.moved < entry.wanted) {
        checkAbort(ctx);
        requireSameWindow(bot, win);
        const source = win.slots.findIndex((it, i) => i < win.inventoryStart && it && pred(it.name, it));
        if (source < 0) break;
        const stack = win.slots[source]!;
        const amount = Math.min(stack.count, entry.wanted - entry.moved);
        const old = invCountIn(view, pred);
        try {
          if (typeof win.type === 'string' && /^(?:minecraft:)?(?:furnace|smoker|blast_furnace|brewing_stand)$/.test(win.type)) {
            const limit = stationTakeLimit('当前窗口', win, source, stack, amount, source === 2 && !win.type.endsWith('brewing_stand'));
            if (limit) { entry.failure = limit.message; break; }
            entry.attempted = entry.moved + amount;
            await transferInventoryStackConfirmed(bot, win, source, win.inventoryStart, win.inventoryEnd, amount, ctx);
          } else if (exact) {
            if (typeof bot.clickWindow!=='function') { entry.failure='无法按槽位核验同类物品，未搬动'; break; }
            entry.attempted = entry.moved + amount;
            await transferInventoryStackConfirmed(bot, win, source, win.inventoryStart, win.inventoryEnd, amount, ctx);
          } else if (entry.pick && stack.count === 1) {
            const destination = win.slots.findIndex((it, i) => i >= win.inventoryStart && i < win.inventoryEnd && it === null);
            if (destination < 0) { entry.failure = '背包里没有空格了'; break; }
            entry.attempted = entry.moved + 1;
            await confirmContainerTransfer(bot, win, () => moveExactSlot(bot, source, destination));
          } else {
            entry.attempted = entry.moved + amount;
            await confirmContainerTransfer(bot, win, () => bot.transfer({ window: win, itemType: stack.type, metadata: stack.metadata ?? null,
              count: amount, sourceStart: entry.pick ? source : 0, sourceEnd: entry.pick ? source + 1 : win.inventoryStart,
              destStart: win.inventoryStart, destEnd: win.inventoryEnd }));
          }
        } catch (err) {
          if (err instanceof Aborted || isInventoryClickError(err) || (err instanceof SkillBlocked && err.code === 'container-window-changed')) throw err;
          entry.failure = zhErrorText((err as Error).message);
          break;
        }
        requireSameWindow(bot, win);
        const delta = invCountIn(view, pred) - old;
        if (delta <= 0) { entry.failure = '窗口里一格都没动'; break; }
        entry.moved += delta;
      }
      requireSameWindow(bot, win);
      entry.containerDelta = containerBefore - containerCount(win, pred);
    }
    refreshObservedWindow(bot,win);
    transfersCompleted = true;
  } finally {
    retained &&= transfersCompleted && !ctx.aborted()
      && entries.every((entry) => entry.moved > 0 && entry.failure === null);
    if (!retained && windowPlan.close(bot, win)) {
      // 服务端自定义大背包关窗后若立即打开地面箱，后一窗口偶发超时。
      // 等关窗同步过一拍，再让同一任务后续的 stow 开下一个容器。
      await sleep(WINDOW_SETTLE_MS);
    }
  }
  let first: OpenTransferReceipt | null = null;
  let completed = false;
  let allOk = true;
  try {
    for (const entry of entries) {
      let result: OpenTransferReceipt;
      if (entry.attempted === 0) {
        const bagKnown = inventoryReadConfirmed(bot);
        const identity = entry.sourceMissing ? storageSelectorHint(bot, entry.item) : '';
        result = noOpenTransfer(entry.item, entry.wanted,
            `当前窗口没取到${itemAsked(entry.item, entry.pick)}${entry.failure ? `:${entry.failure}` : ''}`
              + itemIdHint(bot, entry.item, entry.observed.items)
              + `;实际容器里有:${contentsText(entry.observed.items, true).split('、').slice(0, 8).join('、')}`
              + `${entry.observed.items.length > 8 ? '等' : ''}`
              + (identity ? '；' + identity : bagKnown
                ? `;包里已有该物品×${entry.before}。以当前开窗和背包为准，别据旧公告重复取；改取窗口现有物品或做别的事`
                : '；背包玩家槽未完整同步，已有数量待核对；先以当前窗口内容为准'));
        if (!entry.failure) {
          result.code = entry.sourceMissing ? 'container-selector-unmatched' : 'inventory-read-unconfirmed';
          if (!entry.sourceMissing) result.text = '容器槽位未完整确认，无法判断是否有目标物品。请重新核对窗口';
          result.decision = { ...result.decision, reason: result.code };
        }
      } else {
        const conf = await awaitInvConfirm(() => {
          if (!retained) return inventoryReadConfirmed(bot) ? invCount(bot, entry.pred) : entry.before;
          if (bot.currentWindow !== win) throw new SkillBlocked('取物对账时容器窗口已关闭或被替换，不能确认本次取出',
            [], 'local', 'container-window-changed');
          return invCountIn(view, entry.pred);
        }, entry.before, 1, ctx, retained ? WINDOW_SETTLE_MS : 0);
        result = openTransferReceipt(entry.item, entry.wanted, entry.attempted, entry.containerDelta,
          conf.status === 'confirmed' ? conf.moved : null, 'take', retained, entry.failure, bot, win);
      }
      allOk &&= result.ok;
      if (entry.stepIndex === null) first = result;
      else batch?.absorb(entry.stepIndex, `(跟第 ${batch.index + 1} 步同一次开窗)${result.text}`, result.ok, result.decision);
    }
    finishOpenTransfer(first!, ctx);
    completed = true;
    if (retained && allOk) ctx.holdWindow?.(win);
    return first!.text;
  } finally {
    if (bot.currentWindow === win && (!completed || !allOk || ctx.aborted()) && inventoryClickState(bot).phase === 'ready') bot.closeWindow(win);
  }
}

type BotEntity = NonNullable<Bot['entities'][string]>;

/**
 * 附近的实体储物容器，由近到远。它们会动，不写入方块容器账本。
 */
export function findChestMinecarts(
  bot: Bot, range: number,
): Array<{ x: number; y: number; z: number; name: string; d: number; entity: BotEntity }> {
  const me = bot.entity.position;
  const out: Array<{ x: number; y: number; z: number; name: string; d: number; entity: BotEntity }> = [];
  for (const e of Object.values(bot.entities)) {
    if (!e?.position || e.isValid === false || !e.name || !entityStorageKind(e.name)) continue;
    const d = e.position.distanceTo(me);
    if (d > range) continue;
    const p = e.position.floored();
    out.push({ x: p.x, y: p.y, z: p.z, name: e.name, d, entity: e });
  }
  return out.sort((a, b) => a.d - b.d);
}

/** 走到实体容器跟前，再用原实体和本次窗口来存取。 */
async function openChestMinecart(
  bot: Bot, cart: BotEntity, ctx: SkillContext,
): Promise<Awaited<ReturnType<Bot['openContainer']>>> {
  await approachContainer(bot, () => gotoGoal(bot, new goals.GoalFollow(cart, 2), ctx));
  checkAbort(ctx);
  return openEntityStorageWindow(bot, cart, ctx);
}

function exactCarriedCount(bot: Bot, item: string, pick?: string): number | undefined {
  // Never infer carried stock from a container, aliases or the cursor. The
  // requested transfer is still allowed when room exists for another item.
  if (bot.currentWindow || heldInventoryCursor(bot) || !inventoryReadConfirmed(bot)
    || !Object.hasOwn(bot.registry?.itemsByName ?? {}, item)) return undefined;
  const matches = itemPredOf(bot, item, pick);
  return invCount(bot, (name, stack) => name === item && matches(name, stack));
}

// The transfer delta belongs to this request. The balance is a separate
// reading after close, never the old count plus a forecast or a chest count.
function takeBalance(bot: Bot, item?: string, pick?: string): string {
  if (!item || pick) return '';
  const n = exactCarriedCount(bot, item);
  return n ? '；现随身 ' + item + '×' + n : '';
}

export function carriedTakeNote(bot: Bot, item?: string, pick?: string): string {
  if (!item) return '';
  const n = exactCarriedCount(bot, item, pick);
  return n ? '随身已有 ' + item + '×' + n + '，take 是从容器另取。' + carriedBoatUseHint(item) : '';
}

export async function skillTake(bot: Bot, call: Extract<SkillCall, { skill: 'take' }>, ctx: SkillContext): Promise<string> {
  if (call.from === 'open') return takeFromOpenWindow(bot, call, ctx);
  if (call.at) return skillTakeAt(bot, call, ctx);
  const item = call.item!; // parse 保证:没有 at 就一定有 item
  const count = call.count ?? 1;
  const {pred,exact} = stockTake(bot,item,call.pick,ctx);
  const found = findContainers(bot, 32);
  const carts = findChestMinecarts(bot, 32);
  if (found.length === 0 && carts.length === 0) throw noContainerNearby(bot, ctx, carriedTakeNote(bot, item, call.pick));
  // 运输矿车会动,不进容器账本,排在箱子后面
  const ordered: Array<(typeof found)[number] & { entity?: BotEntity }> = [
    ...orderForTake(found, ctx, bot, item), ...carts,
  ];
  if (ordered.length === 0) throw new SkillBlocked('附近容器暂不适合自动开箱；内容未知，可换箱或指明一格复查');
  const notes: string[] = [];
  let waterBlocked: ContainerWaterApproachBlocked | null = null;
  let got = 0;
  let missing = 0;
  /** 拿不出来是因为包满了:这一条决定结论句的主语,不能让"箱子里没取到"顶上去 */
  let noRoom = false;
  // 巡回取最多开 3 口箱:一单共享一份节拍预算,不按箱翻倍
  const show = new ShowPacer(() => ctx.showTempo?.() ?? null, { bot, ctx });
  const inspected = ordered.slice(0, AUTO_CONTAINER_OPEN_LIMIT);
  const accessFailures: SkillBlocked[] = [];
  let identity = '';
  for (const target of inspected) {
    if (got >= count) break;
    checkAbort(ctx);
    const at = `(${target.x}, ${target.y}, ${target.z})${target.entity ? ` 的${zhEntity(target.name)} entityId=${target.entity.id}` : ''}`;
    let chest;
    try {
      await show.openGap();
      chest = target.entity
        ? await openChestMinecart(bot, target.entity, ctx)
        : await openNearbyContainer(bot, target, ctx);
    } catch (err) {
      if (err instanceof Aborted || isInventoryClickError(err) || (err instanceof SkillBlocked && err.code === 'navigation-location-changed')) throw err;
      if (err instanceof ContainerWaterApproachBlocked) {
        if (got === 0) throw err;
        waterBlocked = err;
        notes.push(err.message);
        break;
      }
      const why = zhErrorText((err as Error).message);
      if (err instanceof SkillBlocked) accessFailures.push(err);
      if (err instanceof SkillBlocked && err.code === 'storage-read-only') {
        notes.push(`${at} ${why}`);
        continue;
      }
      if (!target.entity && !(err instanceof StorageOpenError)) rememberStorageAccessFailure(bot, target, why);
      notes.push(`${at} 打不开:${why}`);
      continue;
    }
    const menu = selectionMenuTitle(chest.title, chest);
    if (menu) {
      show.closeWindow(chest as never, () => chest.close());
      if (!target.entity) rememberNonStorageMenu(bot, target);
      notes.push(`${at} 打开的是${menu}选择菜单`);
      continue;
    }
    if (!target.entity) {
      const nestedAuto = detectNestedContainerMenu(chest);
      if (nestedAuto) {
        show.closeWindow(chest as never, () => chest.close());
        rememberNonStorageMenu(bot, target);
        notes.push(`${at} 是嵌套子箱菜单（共 ${nestedAuto.entries.length} 个子入口），自动巡箱已跳过；要从该菜单箱取物请指定 at:[${target.x},${target.y},${target.z}]`);
        continue;
      }
      clearStorageMenu(bot, target);
    }
    // 开窗期间 bot.inventory 冻在开窗前那本账,正好是 close() 之后要对的账底
    const invBefore = invCount(bot, pred);
    let took = 0;
    /** 点不动的时候服务端/mineflayer 给的原话:不拿猜测顶替 */
    let failure: string | null = null;
    let empty = false, sourceMissing = false;
    let snap: ReturnType<typeof rememberChest>;
    let beforeOpen: ReturnType<typeof containerStacks>;
    try {
      await show.beat('open');
      beforeOpen = containerStacks(chest, bot.registry as never);
      const matches = (typeof chest.containerItems === 'function' ? chest.containerItems() : [])
        .filter((i: InvItem) => pred(i.name, i));
      if (matches.length === 0) {
        empty = true;
        sourceMissing = containerSelectorMissing(bot, chest, pred);
      } else {
        // 进度只能照窗口自己的账读(见 playerInvIn)
        const view = playerInvIn(bot, chest);
        for (const it of matches) {
          if (got + took >= count) break;
          checkAbort(ctx);
          const n = Math.min(it.count, count - got - took);
          const before = invCountIn(view, (name) => name === it.name);
          // 点名的那一件按槽位掏(withdraw 按类型找槽,同 id 的几件对它没分别)
          const into = call.pick !== undefined && it.count === 1 ? chest.firstEmptyInventorySlot() : undefined;
          if (into === null) {
            noRoom = true;
            failure = '背包里没有空格了';
            break;
          }
          try {
            if (into === undefined) await withdrawStack(bot, chest, it, n, ctx, exact);
            else await confirmContainerTransfer(bot, chest, () => moveExactSlot(bot, it.slot, into));
          } catch (err) {
            if (err instanceof Aborted || isInventoryClickError(err)) throw err;
            if (/inventory is full/i.test((err as Error).message)) noRoom = true;
            failure = zhErrorText((err as Error).message);
            break;
          }
          const moved = invCountIn(view, (name) => name === it.name) - before;
          if (moved <= 0) break;
          took += moved;
          await show.beat('click');
        }
      }
      snap = target.entity ? containerStacks(chest, bot.registry as never) : rememberChest(ctx, bot, target, chest);
      await show.beat('close');
    } finally {
      show.closeWindow(chest as never, () => chest.close());
    }

    if (empty) {
      if (!sourceMissing) {
        notes.push(`${at} 的源槽位不完整，不能判断是否有目标物`);
        continue;
      }
      identity ||= storageSelectorHint(bot, item);
      if (!identity && !target.entity && !call.pick) rememberTakeMiss(bot,ctx.chests,target,item);
      missing++;
      // 有同 id 的几件而挑选词一件没中:摆出箱里那几件各自是什么,别只说「没有」
      const same = beforeOpen!.items.filter((i) => matchItemName(item, i.name, bot?.registry));
      notes.push(call.pick && same.length > 0
        ? pickMissText(`${at} `, item, call.pick, same)
        : `${at} 未匹配${zhName(item)}${itemIdHint(bot, item, beforeOpen!.items)}`);
      continue;
    }
    // close() 里的 copyInventory() 才把窗口那本账灌回 bot.inventory
    const conf = took > 0
      ? await awaitInvConfirm(() => !bot.currentWindow && inventoryReadConfirmed(bot) ? invCount(bot, pred) : invBefore,
        invBefore, 1, ctx, 100)
      : null;
    ctx.diag?.write({
      lane: 'skill', event: took === 0 ? 'take-none' : 'take-done', taskId: ctx.taskId,
      msg: `${at}:窗口里点出${zhName(item)} ${took} 个,关窗后包里多了 ${conf?.moved ?? 0} 个`,
      data: {
        at: { x: target.x, y: target.y, z: target.z }, item, took, confirmed: conf?.moved ?? 0,
        status: conf?.status ?? 'none', failure,
      },
    });
    if (took === 0 && noRoom) {
      notes.push(`${at} 有${zhName(item)}但${failure ?? '背包没有空位'}。开箱时：${contentsText(beforeOpen.items)}`);
      break;
    }
    if (!conf || conf.status !== 'confirmed' || conf.moved < took) {
      throw unverifiedWithdrawal(failure ? `${at}（${failure}）` : at,
        conf?.status === 'rolled-back' ? 'rolled-back' : 'timeout', got);
    }
    got += took;
    const short = failure ? `(没取够:${failure})` : '';
    notes.push(`${at} 取出${zhName(item)}×${took}${short}，箱里现在：${contentsText(snap.items)}`);
    if (noRoom) break;
  }
  if (got === 0) {
    // 包满时以背包容量为受阻原因，不能表述为箱内没有目标物。
    const lead = noRoom
      ? `背包 ${INVENTORY_SLOTS} 格全满了,${itemAsked(item, call.pick)}取不出来`
      : `附近箱子里没取到${itemAsked(item, call.pick)}`;
    rejectAllViewOnly(accessFailures, inspected.length);
    const routeCode = commonAccessFailure(accessFailures, inspected.length);
    if (routeCode) throw new SkillBlocked(`${lead}。没能走到容器边，里面的物资未知；先核对高度和入口。${notes.join('；')}`, [], 'local', routeCode);
    const code = noRoom ? 'container-full' : missing === inspected.length ? 'container-selector-unmatched' : undefined;
    if (noRoom) identity = '';
    throw new SkillBlocked(`${lead}。${carriedTakeNote(bot, item, call.pick)}${identity}${notes.join('；')}`, [], 'local', code, { status: 'blocked',
      completed: 0, remaining: count, unit: 'items', next_safe_read: { tool: 'mc_bag', arguments: identity ? {} : { item } } });
  }
  // 差多少说多少:`取出了×4` 对一句「要 16 个」是半截事实,她会当成到齐了往下走
  const short = got < count ? `(要 ${count} 个,${waterBlocked ? '已暂停继续找箱' : noRoom ? '背包满了,没处放' : '附近箱子里就取到这些'})` : '';
  const balance = takeBalance(bot, item, call.pick);
  const head = `从箱子取出了${zhName(item)}×${got}${short}${balance}`;
  if (got < count) {
    ctx.partial?.(waterBlocked ? '上岸后核对已经取出的数量，再补剩余物品' : `只确认取出 ${got}/${count}，其余未取${balance}`);
    ctx.recordDecision?.({ ...waterBlocked?.decision, status: 'partial', unit: 'items',
      completed: got, remaining: count - got });
  }
  return `${head}。${notes.join('；')}`;
}

/**
 * 输入槽只有一格:同一次只烧一种。注册表里的真实 id 只认它自己(cod 不认 cooked_cod),
 * 类别名才按后缀挑;同名的那一摞排最前,其余挑最多的那一摞。
 */
export function pickSmeltInput(bot: Bot, item: string) {
  return bot.inventory.items()
    .filter((i) => matchMaterialName(bot.registry, item, i.name))
    .sort((a, b) => Number(b.name === item) - Number(a.name === item) || b.count - a.count)[0];
}

/**
 * smelt 确认烧炼启动后结束，不等待世界侧烧完或宣称实际产量。
 * 回执提供炉位、投入量、预计完成时间和取货方式；expectedDoneAt 到期由账本通知。
 * 未开窗炉子的槽位不持续同步，实际产物须取货时读取。
 */
const COMMON_FURNACE_FUELS = new Set([
  'coal_block', 'coal', 'charcoal', 'blaze_rod', 'lava_bucket', 'dried_kelp_block', 'stick',
]);

function isFurnaceFuelName(name: string): boolean {
  return COMMON_FURNACE_FUELS.has(name)
    || name.endsWith('_planks') || name.endsWith('_log') || name.endsWith('_wood');
}

function availableFuelHints(bot: Bot, excludeName: string): string {
  const counts = new Map<string, number>();
  for (const item of bot.inventory.items()) {
    if (item.name === excludeName || !isFurnaceFuelName(item.name)) continue;
    counts.set(item.name, (counts.get(item.name) ?? 0) + item.count);
  }
  const alts = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([name, count]) => `${zhName(name)}(${name})×${count}`);
  return alts.length > 0 ? `；包里另有可用燃料:${alts.join('、')}` : '';
}

function nearbyFurnaceHints(bot: Bot, ctx: SkillContext, skipKey?: string): string {
  const seen = new Set<string>(skipKey ? [skipKey] : []);
  const coords: string[] = [];
  const push = (x: number, y: number, z: number) => {
    const key = `${x},${y},${z}`;
    if (seen.has(key) || coords.length >= 3) return;
    seen.add(key);
    coords.push(cellText({ x, y, z }));
  };
  for (const p of bot.findBlocks?.({ matching: (b) => Boolean(b && FURNACE_KINDS.has(b.name)), maxDistance: 16, count: 4 }) ?? []) {
    push(p.x, p.y, p.z);
  }
  const pos = bot.entity?.position;
  for (const r of ctx.chests?.loadedFurnaces(dimensionOf(bot)) ?? []) {
    if (pos && Math.hypot(r.x + 0.5 - pos.x, r.y - pos.y, r.z + 0.5 - pos.z) > 16) continue;
    push(r.x, r.y, r.z);
  }
  return coords.length > 0 ? `；附近炉子:${coords.join('、')}` : '；附近16格未见炉子,可省略at自动找/放';
}

function smeltOutputInputHint(bot: Bot, requested: string): string {
  const key = requested.trim().toLowerCase().replace(/^minecraft:/u, '');
  const rawCandidates = furnaceSources(key);
  if (!rawCandidates.length) return '';
  const held = rawCandidates
    .map((name) => ({ name, count: invCount(bot, (n) => n === name) }))
    .filter((entry) => entry.count > 0);
  if (held.length > 0) {
    const best = held[0]!;
    return `；提示：smelt.input 填待烧原料而非成品，烧${zhName(key)}请填 input:"${best.name}"（包里现有${zhName(best.name)}×${best.count}）`;
  }
  return `；提示：smelt.input 填待烧原料而非成品，烧${zhName(key)}需先备原料 ${rawCandidates[0]} 并填 input:"${rawCandidates[0]}"`;
}

/**
 * 建材类木料作燃料时按本次原料件数按需投放（含 1 个余量），避免烧 4 块沙子却把整组 63 块建筑木板全塞进燃料槽；
 * 煤炭/木炭/烈焰棒等专用燃料沿用整组投放上限。
 */
export function plannedSmeltFuelCount(fuelItemName: string, inputWant: number, carriedCount: number): number {
  const maxCarried = Math.min(carriedCount, 64);
  if (maxCarried <= 1) return maxCarried;
  const name = fuelItemName.toLowerCase();
  let itemsPerFuel: number | null = null;
  if (/(?:_planks|_log|_wood|_stairs|_fence|_fence_gate|_trapdoor|_door|crafting_table|chest|barrel)$/.test(name)) {
    itemsPerFuel = 1.5;
  } else if (/(?:_slab|wooden_)/.test(name)) {
    itemsPerFuel = 0.75;
  } else if (name === 'stick' || name === 'bamboo' || name === 'scaffolding' || name.endsWith('_sapling')) {
    itemsPerFuel = 0.5;
  }
  if (itemsPerFuel === null) return maxCarried;
  const needed = Math.ceil(Math.max(1, inputWant) / itemsPerFuel) + 1;
  return Math.min(maxCarried, Math.max(1, needed));
}

export async function skillSmelt(
  bot: Bot,
  item: string,
  count: number,
  fuelName: string,
  ctx: SkillContext,
  pinAt?: Anchor,
): Promise<string> {
  const input = pickSmeltInput(bot, item);
  if (!input) {
    const cell = pinAt === undefined ? null : resolveAt(bot, pinAt);
    const seen = cell && ctx.chests?.get?.(dimensionOf(bot), cell)?.furnace?.input;
    const hint = cell && seen && seen.name === item.replace(/^minecraft:/, '')
      ? `；上次见输入槽 ${seen.name}×${seen.count}，并非随身；先核对，已停炉且有权收回才用 ${furnaceInputTake(cell, seen)}`
      : '';
    throw new SkillBlocked(`包里没有${zhName(item)}${smeltOutputInputHint(bot, item)}${hint}`);
  }
  // 要烧的那样东西自己不当燃料:同一摞既进输入槽又进燃料槽,账对不上,
  // 而且一句 smelt log 能把要烧的原木先烧光
  if (matchMaterialName(bot.registry, fuelName, input.name)) {
    throw new SkillBlocked(`${zhName(input.name)}正是要烧的东西,不能拿它自己当燃料`);
  }
  const fuelItem = bot.inventory.items()
    .filter((i) => i.name !== input.name && matchMaterialName(bot.registry, fuelName, i.name))
    .sort((a, b) => b.count - a.count)[0];
  // Only an explicit station and a literal fuel id can reuse its live slot.
  // A missing bag item must never cause automatic station placement or a
  // search for someone else's furnace.
  const fuelId = fuelItem?.name ?? fuelName.replace(/^minecraft:/u, '');
  if (!fuelItem && (!pinAt || fuelId === 'bucket' || !Object.hasOwn(bot.registry.itemsByName, fuelId))) {
    throw new SkillBlocked(`包里没有${zhName(fuelName)}${availableFuelHints(bot, input.name)}。若自己的炉子里已有燃料，指定 at 和槽内燃料的准确 id。`);
  }
  const want = Math.min(count, invCount(bot, (n) => n === input.name));
  const fuelUse = fuelItem ? plannedSmeltFuelCount(fuelId, want, invCount(bot, (n) => n === fuelId)) : 0;

  let at: StationAt;
  if (pinAt) {
    // 指定了炉子就用那一座:她点名的决定不再被"就近"覆盖
    const cell = resolveAt(bot, pinAt);
    await reachCell(bot, cell, ctx, { preserveTerrainWhenObstructed: true });
    const block = bot.blockAt(new Vec3(cell.x, cell.y, cell.z));
    if (!block || !FURNACE_KINDS.has(block.name)) {
      throw new SkillBlocked(
        `(${cell.x}, ${cell.y}, ${cell.z}) 那一格是${block ? zhName(block.name) : '没加载的区块'},不是炉子${nearbyFurnaceHints(bot, ctx, cellKeyOf(cell))}`,
      );
    }
    at = {
      x: cell.x, y: cell.y, z: cell.z, name: block.name, block, placed: false,
      note: `用了指定的${zhName(block.name)} (${cell.x}, ${cell.y}, ${cell.z})`,
    };
  } else {
    // 还烧着别的东西的炉子不挑(账本口径:输入槽有别的料且没到点)。同料的炉子照常
    // 复用——往里续料是同一炉的事。被跳过的每一座连着原因进回执
    const now = Date.now();
    const busy = new Map<string, string>();
    for (const r of ctx.chests?.loadedFurnaces(dimensionOf(bot)) ?? []) {
      const f = r.furnace;
      if (!f?.input || f.input.name === input.name) continue;
      if (f.expectedDoneAt !== null && f.expectedDoneAt <= now) continue;
      busy.set(`${r.x},${r.y},${r.z}`, `(${r.x}, ${r.y}, ${r.z}) 输入槽上次见${zhName(f.input.name)}×${f.input.count}`);
    }
    at = await ensureStation(bot, FURNACE_STATION, ctx, {
      skip: (c) => busy.get(`${c.x},${c.y},${c.z}`) ?? null,
    });
  }
  // 用的是哪一座、包里还剩几个,由工作站那一步自己报;自备的不是路上的耗材
  const station = `${at.note};`;
  const atLog = { x: at.x, y: at.y, z: at.z, name: at.name };
  const show = new ShowPacer(() => ctx.showTempo?.() ?? null, { bot, ctx });
  await show.openGap();
  let furnace: Awaited<ReturnType<Bot['openFurnace']>>;
  try {
    furnace = await openWindowGuarded(bot, ctx, () => {
      assertBlockVisibleForInteraction(bot, at, `打开${zhName(at.name)}`);
      return bot.openFurnace(at.block);
    });
  } catch (err) {
    if (err instanceof Aborted || err instanceof SkillBlocked) throw err;
    throw new SkillBlocked(`${station}打不开 (${at.x}, ${at.y}, ${at.z}) 的${zhName(at.name)}: ${zhErrorText((err as Error).message)}`);
  }

  const where = `(${at.x}, ${at.y}, ${at.z}) 的${zhName(at.name)}`;
  const cell = { x: at.x, y: at.y, z: at.z };
  const slot = (s: ItemStack | null): string => s ? `${zhName(s.name)}×${s.count}` : '空';
  const describeFurnaceState = (): {
    slots: string; burning: string; progress: string; fuelLevel: number; progressLevel: number;
  } => {
    const readings = furnaceReadings(bot, furnace, at.name);
    const slots = `输入槽${slot(furnace.inputItem() ?? null)},燃料槽${slot(furnace.fuelItem() ?? null)},输出槽${slot(furnace.outputItem() ?? null)}`;
    const burning = readings.fuel > 0 ? '炉火读数正在燃烧' : '未确认炉火正在燃烧';
    const progress = readings.progress > 0 ? `烧炼进度读数 ${Math.round(readings.progress * 100)}%` : '未确认烧炼进度';
    return { slots, burning, progress, fuelLevel: readings.fuel, progressLevel: readings.progress };
  };
  const confirmFuelSlot = () => {
    const existingFuel = furnace.fuelItem() ?? null;
    if (existingFuel?.name === 'bucket') {
      throw new SkillBlocked(`${station}${where}燃料槽内是空桶，不能当燃料。请先核对炉火和归属，有权收取再取走空桶，或另选炉子。`);
    }
    if (existingFuel && existingFuel.name !== fuelId) {
      const cur = describeFurnaceState();
      throw new SkillBlocked(
        `${station}${where}燃料槽已有${zhName(existingFuel.name)}×${existingFuel.count}，不能直接混放${zhName(fuelId)}`
        + `（当前${cur.slots}，${cur.burning}）。`
        + `有权使用时可指定 at:[${at.x},${at.y},${at.z}] 和 fuel:"${existingFuel.name}" 沿用槽内燃料，或先用 {"skill":"take","at":[${at.x},${at.y},${at.z}],"item":"${existingFuel.name}","count":${existingFuel.count}} 取出原有燃料`,
      );
    }
    if (!fuelItem && (!existingFuel || !Number.isSafeInteger(existingFuel.count) || existingFuel.count < 1)) {
      throw new SkillBlocked(`${station}包里没有${zhName(fuelId)}，指定炉的燃料槽也未确认有该燃料。本次未投入原料${availableFuelHints(bot,input.name)}`);
    }
    return existingFuel;
  };
  const inputMatches: InvPred = (name) => name === input.name;
  const fuelMatches: InvPred = (name) => name === fuelId;
  let staleNote = '';
  let inputBefore = 0;
  let inputCarriedBefore = 0;
  let inputToPut = want;
  let fuelBefore = 0;
  let fuelCarriedBefore = 0;
  let alreadySmelting = false;
  let fuelToPut = fuelUse;
  let outputBefore: ItemStack | null = null;
  /** 正常收尾和中断都将当前窗口实际槽位写入容器账本。 */
  const record = (): {
    input: ItemStack | null; fuel: ItemStack | null; output: ItemStack | null;
    doneAt: number | null; fuelLevel: number; progress: number;
  } => {
    const state = {
      input: furnace.inputItem() ?? null,
      fuel: furnace.fuelItem() ?? null,
      output: furnace.outputItem() ?? null,
    };
    const now = Date.now();
    const readings = furnaceReadings(bot, furnace, at.name);
    const doneAt = furnaceDoneAt(furnace, state.input, at.name, now, bot);
    ctx.chests?.rememberFurnace(dimensionOf(bot), cell, at.name, state, now, doneAt);
    return { ...state, doneAt, fuelLevel: readings.fuel, progress: readings.progress };
  };
  let loaded: ReturnType<typeof record> | undefined;
  try {
    try {
      show.bindWindow(furnace);
      await show.beat('open');
      if (!inventoryReadConfirmed(bot)) {
        throw new SkillBlocked('炉子窗口的玩家槽还没完整同步，不能核对下料前的物品数量',
          [], 'server', 'target-not-ready');
      }
      const carried = playerInvIn(bot, furnace);
      // 上一炉的残留:成品先收走,否则新产物挤不进输出槽;还烧着别的就不硬塞
      const stale = furnace.outputItem();
      if (stale) {
        confirmFuelSlot();
        if (!fuelItem) throw new SkillBlocked(`${station}沿用炉内燃料前先核对输出槽${slot(stale)}，有权取走才用 take。本次未收取成品或投入原料。`);
        const staleName = stale.name;
        const staleCount = stale.count;
        await furnace.takeOutput().catch(() => undefined);
        const remaining = furnace.outputItem();
        const taken = staleCount - (remaining?.name === staleName ? remaining.count : 0);
        staleNote = taken > 0
          ? `先收走了上一炉剩在输出槽的${zhName(staleName)}×${taken};`
          : `上一炉的${zhName(staleName)}×${staleCount}仍在输出槽;`;
        await show.beat('click');
      }
      const leftover = furnace.inputItem();
      if (leftover && leftover.name !== input.name) {
        const cur = describeFurnaceState();
        throw new SkillBlocked(
          `${station}${where}输入槽还留着${zhName(leftover.name)}×${leftover.count}（当前${cur.slots}，${cur.burning}），`
          + ((!cur.fuelLevel && !cur.progressLevel && !furnace.outputItem() && coldFoodInput(leftover,at))
            || `先处理已有原料，或用 ${furnaceInputTake(at,leftover)} 收回`),
        );
      }
      inputBefore = leftover?.count ?? 0;
      const inputStackSize = Math.max(1, input.stackSize ?? 64);
      const inputRoom = Math.max(0, inputStackSize - inputBefore);
      if (inputRoom <= 0) {
        const cur = describeFurnaceState();
        throw new SkillBlocked(
          `${station}${where}输入槽已满（${cur.slots}，${cur.burning}，${cur.progress}），当前无法继续投入${zhName(input.name)}`,
        );
      }
      inputToPut = Math.min(want, inputRoom);

      const existingFuel = confirmFuelSlot();
      fuelBefore = existingFuel?.count ?? 0;
      const fuelStackSize = Math.max(1, fuelItem?.stackSize ?? 64);
      const fuelRoom = Math.max(0, fuelStackSize - fuelBefore);
      fuelToPut = Math.min(fuelUse, fuelRoom);

      try {
        requireSameWindow(bot, furnace);
        fuelCarriedBefore = invCountIn(carried, fuelMatches);
        if (fuelItem && fuelToPut > 0) {
          await furnace.putFuel(fuelItem.type, fuelItem.metadata ?? null, fuelToPut);
          await show.beat('click');
          // Mineflayer may expose a predicted fuel slot before the server rolls it back.
          const fuelSettleAt = Date.now() + WINDOW_SETTLE_MS;
          const fuelDeadline = Date.now() + WINDOW_SETTLE_MS * 2;
          while (Date.now() < fuelDeadline && (Date.now() < fuelSettleAt
            || (!furnace.fuelItem() && !(furnaceReadings(bot, furnace, at.name).fuel > 0)))) {
            checkAbort(ctx);
            requireSameWindow(bot, furnace);
            await sleep(50);
          }
        }
        requireSameWindow(bot, furnace);
        const fuelAfterPut = furnaceReadings(bot, furnace, at.name).fuel;
        // An ignited lava bucket can already have become an empty bucket.
        // Recheck the exact type only for resident fuel we haven't supplied.
        const fuelAtTransfer = fuelItem ? furnace.fuelItem() : confirmFuelSlot();
        if (!fuelAtTransfer && !(fuelAfterPut > 0)) {
          ctx.diag?.write({
            lane: 'craft', event: 'smelt-fuel-unconfirmed', taskId: ctx.taskId,
            msg: `${where}:未确认燃料${zhName(fuelId)}入槽，本次原料未投入`,
            data: { at: atLog, requestedFuel: fuelId, fuelUse: fuelToPut,
              input: furnace.inputItem() ?? null, fuel: furnace.fuelItem() ?? null, fuelLevel: fuelAfterPut },
          });
          throw new SkillBlocked(`${station}${where}燃料槽未读到指定的${zhName(fuelId)}，炉火未起。`
            + `本次未放入${zhName(input.name)}，原有炉内物品保留。`
            + '先核对该物品能否作为这座炉子的燃料及窗口回执，再选择下一步；没有证据表明只是燃料数量不够',
          [], 'server', 'target-not-ready');
        }
        const inputAtTransfer = furnace.inputItem();
        if (inputAtTransfer && inputAtTransfer.name !== input.name) {
          throw new SkillBlocked(`${station}${where}的输入槽在下料前换了物品，未放入本次原料`, [], 'server', 'target-not-ready');
        }
        inputBefore = inputAtTransfer?.count ?? 0;
        inputCarriedBefore = invCountIn(carried, inputMatches);
        const existingOutput = furnace.outputItem();
        outputBefore = existingOutput ? { name: existingOutput.name, count: existingOutput.count } : null;
        alreadySmelting = inputBefore > 0 && furnaceReadings(bot, furnace, at.name).progress > 0;
        await furnace.putInput(input.type, input.metadata ?? null, inputToPut);
        const settleAt = Date.now() + WINDOW_SETTLE_MS;
        // 炉火点起来在画面上亮一拍再关窗
        await show.beat('result');
        // 槽位确认可能先于窗口进度包；短暂等回读，不用本地配方表排除自定义配方。
        const deadline = Date.now() + WINDOW_SETTLE_MS * 3;
        while (Date.now() < deadline) {
          checkAbort(ctx);
          requireSameWindow(bot, furnace);
          const output = furnace.outputItem();
          const readings = furnaceReadings(bot, furnace, at.name);
          if (Date.now() >= settleAt && (readings.progress > 0 || (output && (outputBefore === null
            || output.name !== outputBefore.name || output.count > outputBefore.count)))) break;
          await sleep(50);
        }
      } catch (err) {
        if (err instanceof Aborted || err instanceof SkillBlocked) throw err;
        const cur = describeFurnaceState();
        throw new SkillBlocked(
          `${station}往${where}里放东西失败: ${zhErrorText((err as Error).message)}（当前${cur.slots}，${cur.burning}）`,
        );
      }
    } finally {
      if (bot.currentWindow === furnace) loaded = record();
    }
  } finally {
    show.closeWindow(furnace as never, () => furnace.close());
  }
  if (!loaded) throw new SkillBlocked(`${station}${where}的窗口已关闭或被替换，不能确认本次下料`,
    [], 'server', 'container-window-changed');
  const perS = smeltPerItemMs(at.name) / 1000;
  const slots = `输入槽${slot(loaded.input)},燃料槽${slot(loaded.fuel)},输出槽${slot(loaded.output)}`;
  const burning = loaded.fuelLevel > 0 ? '炉火读数正在燃烧' : '未确认炉火正在燃烧';
  const progress = loaded.progress > 0 ? `烧炼进度读数 ${Math.round(loaded.progress * 100)}%` : '未确认烧炼进度';
  const outputAdvanced = loaded.output !== null
    && (outputBefore === null || loaded.output.name !== outputBefore.name
      || loaded.output.count > outputBefore.count);
  // An existing batch can finish during our click. It supplies no evidence of a new deposit.
  const inputSlotGain = loaded.input?.name === input.name ? loaded.input.count - inputBefore : 0;
  const fuelSlotGain = loaded.fuel?.name === fuelId ? loaded.fuel.count - fuelBefore : 0;
  const reconcileDecrease = (before: number, matches: InvPred) => awaitInvConfirm(
    () => !bot.currentWindow && inventoryReadConfirmed(bot) ? invCount(bot, matches) : before, before, -1, ctx,
  );
  const [inputBag, fuelBag] = await Promise.all([
    inputSlotGain > 0 ? reconcileDecrease(inputCarriedBefore, inputMatches) : undefined,
    fuelToPut > 0 && fuelSlotGain > 0 ? reconcileDecrease(fuelCarriedBefore, fuelMatches) : undefined,
  ]);
  const inputPlaced = Math.min(inputToPut, Math.max(0, inputSlotGain), inputBag?.moved ?? 0);
  const fuelPlaced = Math.min(fuelToPut, Math.max(0, fuelSlotGain), fuelBag?.moved ?? 0);
  ctx.diag?.write({
    lane: 'craft', event: 'smelt-loaded', taskId: ctx.taskId,
    msg: `${where}:${slots};${burning},${progress}`,
    data: {
      at: atLog, requested: { input: input.name, want: inputToPut, fuel: fuelId, fuelUse: fuelToPut },
      confirmed: { input: inputPlaced, fuel: fuelPlaced },
      ...loaded, expectedDoneAt: loaded.doneAt,
    },
  });
  if (inputPlaced <= 0) {
    throw new SkillBlocked(`${station}往${where}下料后读到:${slots}。未核实本次放入${zhName(input.name)}的数量，`
      + '已有进度或成品无法证明新原料已入炉；先核对炉槽和随身物品再决定是否续料。',
    [], 'server', 'container-transfer-unconfirmed', { status: 'unknown', unit: 'items', retryable: false });
  }
  if (!loaded.fuel && !(loaded.fuelLevel > 0) && !outputAdvanced) {
    throw new SkillBlocked(`${station}往${where}下料后读到:${slots}。燃料槽为空且炉火未起,没有新产物;未点火。`
      + `指定燃料${zhName(fuelId)}未确认生效，先核对燃料用法和窗口回执。原料仍在炉里,可点名 take 的 item+count 收回`,
    [], 'server', 'target-not-ready');
  }
  if (!(loaded.progress > 0) && !outputAdvanced) {
    const recovery = !loaded.output && !(loaded.fuelLevel > 0) && coldFoodInput(loaded.input, at);
    throw new SkillBlocked(`${station}在${where}下料后读到:${staleNote}${slots}。${burning},${progress}。`
      + '观察期内没有烧炼进度或新产物，未确认烧炼启动；槽位有物品不证明配方有效。'
      + (recovery || '原料和剩余燃料留在炉里，可点名 take 的 item+count 收回。先核对配方、燃料或输出槽再决定下一步'),
    [], 'server', 'target-not-ready');
  }
  const etaClock = loaded.doneAt !== null && ctx.clock ? `${ctx.clock(loaded.doneAt)} 左右,` : '';
  const estimate = loaded.doneAt === null ? '当前不估完成时间。'
    : `若燃料持续足够,预计 ${etaClock}${Math.max(0, Math.round((loaded.doneAt - Date.now()) / 1000))} 秒后出完,到时提醒查看。`;
  const byCategory = input.name === item ? '' : `(按类别名「${item}」挑中的)`;
  const fuelSummary = fuelToPut === 0
    ? `燃料槽已有${zhName(fuelId)}×${fuelBefore}未再补料`
    : fuelPlaced === fuelToPut ? `燃料${zhName(fuelId)}×${fuelPlaced}`
      : `新增燃料${zhName(fuelId)}${fuelPlaced > 0 ? `核实了×${fuelPlaced}` : '数量未确认'}`;
  const remaining = count - inputPlaced;
  if (remaining > 0) {
    ctx.recordDecision?.({ status: 'partial', unit: 'items', completed: inputPlaced, remaining, retryable: false });
    ctx.partial?.('先核对炉槽和随身物品，再决定是否续料');
  }
  const inputSummary = remaining > 0 ? `（请求 ${count}，其余 ${remaining} 件未核实入炉）` : '';
  // The short task receipt is often all the planner sees. Keep the confirmed
  // balance of this exact input ahead of furnace details and the ETA. Fuel
  // confirmation can finish later, so recheck the closed inventory first.
  const carriedNow = !bot.currentWindow && inventoryReadConfirmed(bot) ? invCount(bot, inputMatches) : undefined;
  const balance = carriedNow === undefined || inputBag?.status !== 'confirmed' || inputCarriedBefore - carriedNow !== inputBag.moved
    ? '随身余量待核对'
    : carriedNow === 0 ? '随身余0，勿续投，出成品后用 take 指定本炉 at'
      : `随身余${carriedNow}${count === 1 && carriedNow > 1 ? '，多件可用 count' : ''}`;
  const putIn = `核实投入${zhName(input.name)}×${inputPlaced}${byCategory}${inputSummary}，${balance},${fuelSummary};`;
  const mode = alreadySmelting ? '沿用原炉续料；' : '';
  return `${station}${putIn}${mode}在${where}下料后读到:${staleNote}${slots}。${burning},${progress}。` +
    `${zhName(at.name)}烧一件约 ${perS} 秒。${estimate}` +
    `输出槽有成品时取货:{"skill":"take","at":[${at.x},${at.y},${at.z}],"all":true}`;
}

// ── 附魔台 ────────────────────────────────────────────────────────────────────

/**
 * 附魔台周围哪些格算书架。原版判据:八个相邻方向各看一次,那个方向脚下与齐头两格
 * **都得是空气**(中间挡了火把/方块整条就不算),然后数它外面那一圈的书架。
 * 吃满是 15 座,再多不涨。
 */
export const BOOKSHELF_RING: ReadonlyArray<readonly [number, number]> = [
  [-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1],
];

export function countBookshelves(bot: Bot, cell: Cell): number {
  const shelf = (dx: number, dy: number, dz: number): number =>
    (blockAtCell(bot, { x: cell.x + dx, y: cell.y + dy, z: cell.z + dz })?.name === 'bookshelf' ? 1 : 0);
  const seen = new Set<string>();
  let n = 0;
  const take = (dx: number, dy: number, dz: number): void => {
    const key = `${dx},${dy},${dz}`;
    if (seen.has(key)) return;
    seen.add(key);
    n += shelf(dx, dy, dz);
  };
  for (const [dx, dz] of BOOKSHELF_RING) {
    const gapLow = blockAtCell(bot, { x: cell.x + dx, y: cell.y, z: cell.z + dz });
    const gapHigh = blockAtCell(bot, { x: cell.x + dx, y: cell.y + 1, z: cell.z + dz });
    if (!gapLow || !gapHigh || !AIR_NAMES.has(gapLow.name) || !AIR_NAMES.has(gapHigh.name)) continue;
    for (const dy of [0, 1]) {
      take(dx * 2, dy, dz * 2);
      if (dx !== 0 && dz !== 0) {
        take(dx * 2, dy, dz);
        take(dx, dy, dz * 2);
      }
    }
  }
  return n;
}

/** 附魔窗口的三档报价;`level` 是门槛等级,`hint` 是原版下手前显示的那一条附魔 */
export interface EnchantOffer {
  level: number;
  hint: ItemEnchant | null;
}

export interface EnchantWindow {
  id: number;
  enchantments: Array<{ level: number; expected: { enchant: number; level: number } }>;
  enchant(choice: number): Promise<unknown>;
  putTargetItem(item: unknown): Promise<void>;
  putLapis(item: unknown): Promise<void>;
  targetItem(): ReturnType<Bot['inventory']['items']>[number] | null;
  close(): void;
  slots: Array<{ name: string; count: number; slot: number } | null>;
  items(): ReturnType<Bot['inventory']['items']>;
}

/** 三档报价都到齐(原版靠 craft_progress_bar 分条推过来)才读得出;超时就说没读到 */
export async function awaitOffers(win: EnchantWindow, ctx: SkillContext): Promise<boolean> {
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline) {
    checkAbort(ctx);
    if (win.enchantments.length === 3 && win.enchantments.every((e) => Number.isFinite(e.level) && e.level >= 0)) return true;
    await sleep(80);
  }
  return false;
}

export function offerText(i: number, o: EnchantOffer): string {
  const known = o.hint ? `${zhEnchant(o.hint.name)}${roman(o.hint.level)}、` : '';
  return `  ${i + 1} 档 需 ${o.level} 级 + ${i + 1} 青金石:${known}[未知]`;
}

export const LAPIS = 'lapis_lazuli';

/**
 * 附魔台:只看三档报价,或按一档下手。
 *
 * 必须自开窗口:`use` 右键附魔台开出来的窗口在 skillUse 里被无条件 closeWindow,
 * 而 rememberWindow 只认容器族与炉子族。这里走 mineflayer 的 openEnchantmentTable,
 * 收尾一律把物品与青金石取回来再关窗。
 *
 * **不推荐哪一档**:三档的数字与书架数都是事实,选哪档是她的权衡。
 */
export async function skillEnchant(
  bot: Bot,
  call: Extract<SkillCall, { skill: 'enchant' }>,
  ctx: SkillContext,
): Promise<string> {
  const cell = resolveAt(bot, call.at);
  await reachCell(bot, cell, ctx, { preserveTerrainWhenObstructed: true });
  checkAbort(ctx);
  const block = blockAtCell(bot, cell);
  if (!block) throw new SkillBlocked(`${cellText(cell)} 所在区块没加载`);
  if (block.name !== 'enchanting_table') {
    throw new SkillBlocked(`${cellText(cell)} 那一格是${zhName(block.name)},不是附魔台`);
  }
  if (!inventoryReadConfirmed(bot)) throw new SkillBlocked('背包尚未确认，不能选择附魔物品');
  const pred = itemPredOf(bot, call.item, call.pick);
  const target = bot.inventory.items().find((i) => pred(i.name, i));
  if (!target) throw noSuchItem(bot, call.item, call.pick);
  const already = readEnchants(target as never, bot.registry as never);
  const lapisHave = invCount(bot, (n) => n === LAPIS);
  const shelves = countBookshelves(bot, cell);
  const levelBefore = bot.experience?.level ?? 0;
  const where = `附魔台 (${cell.x}, ${cell.y}, ${cell.z})`;

  const win = await openWindowGuarded(
    bot, ctx, () => bot.openEnchantmentTable(block) as unknown as Promise<EnchantWindow>,
  );
  let offers: EnchantOffer[] = [];
  let done = '';
  try {
    const inWindow = (name: string) => win.items().find((i) => i.name === name);
    const item = win.items().find((i) => pred(i.name, i));
    if (!item) throw noSuchItem(bot, call.item, call.pick);
    await win.putTargetItem(item);
    const lapis = lapisHave > 0 ? inWindow(LAPIS) : undefined;
    if (lapis) await win.putLapis(lapis);
    if (!(await awaitOffers(win, ctx))) {
      throw new SkillBlocked(
        `${where}:放上${zhName(call.item)}${lapisHave > 0 ? `与青金石×${lapisHave}` : '(包里没有青金石)'}后,` +
        `服务端没给出报价。${already.length > 0 ? '这件东西已经附过魔,附魔台不收' : '等了 3 秒没读到'}`,
      );
    }
    offers = win.enchantments.map((e) => ({
      level: e.level,
      hint: e.expected.enchant >= 0
        ? {
          name: (bot.registry as unknown as { enchantments?: Record<number, { name?: string }> })
            .enchantments?.[e.expected.enchant]?.name ?? `#${e.expected.enchant}`,
          level: Math.max(1, e.expected.level),
        }
        : null,
    }));
    if (call.index !== undefined) {
      const i = call.index - 1;
      const need = call.index;
      const blockedBy: string[] = [];
      if (offers[i].level <= 0) blockedBy.push(`${call.index} 档这会儿没有报价`);
      if (levelBefore < offers[i].level) blockedBy.push(`要 ${offers[i].level} 级,现在 ${levelBefore} 级`);
      if (levelBefore < need) blockedBy.push(`还要至少 ${need} 级`);
      if (lapisHave < need) blockedBy.push(`要 ${need} 个青金石,包里 ${lapisHave} 个`);
      if (blockedBy.length > 0) {
        throw new SkillBlocked(`${where}:${call.index} 档下不了手——${blockedBy.join(';')}`);
      }
      await enchantOnceConfirmed(bot, win, i, ctx);
      await sleep(300);
      const after = win.targetItem();
      const got = after ? readEnchants(after as never, bot.registry as never) : [];
      done = `第 ${call.index} 档下手了:${zhName(call.item)} → `
        + `${got.length > 0 ? got.map((e) => `${zhEnchant(e.name)}${roman(e.level)}`).join('·') : '读不到附魔'}`;
    }
  } finally {
    // 东西一律取回来:窗口一关服务端会把留在槽里的丢在地上
    // Never clean up through a replacement window or a disconnected client.
    // close returns station inputs under the native server inventory contract.
    if (bot.currentWindow === (win as unknown) && bot._client?.state === 'play') {
      const left = win.targetItem();
      if (left) await bot.putAway(left.slot).catch(() => undefined);
      for (const s of [win.slots[1]]) if (s && bot.currentWindow === (win as unknown))
        await bot.putAway(s.slot).catch(() => undefined);
      if (bot.currentWindow === (win as unknown)) win.close();
    }
    await sleep(200);
  }
  const levelAfter = bot.experience?.level ?? 0;
  const lapisAfter = invCount(bot, (n) => n === LAPIS);
  const head = `${where}:等级 ${levelBefore} · 青金石 ${lapisHave} 个 · 周围有效书架 ${shelves} 座(吃满 15 座)`;
  const menu = offers.map((o, i) => offerText(i, o)).join('\n');
  const rule = '「需 N 级」是门槛;真扣掉的是档位号那么多级与同样多的青金石。'
    + '原版下手前每档只显示一条附魔,[未知] 是它没显示的那部分。';
  if (!done) {
    const worn = already.length > 0
      ? `\n${zhName(call.item)}身上已经有${already.map((e) => `${zhEnchant(e.name)}${roman(e.level)}`).join('·')}。`
      : '';
    return `${head}\n${menu}\n${rule}${worn}\n只看了报价,没下手。`;
  }
  return `${head}\n${menu}\n${done};等级 ${levelBefore} → ${levelAfter};青金石 ${lapisHave} → ${lapisAfter}。\n${rule}`;
}

// ── 酿造台 ────────────────────────────────────────────────────────────────────

/** 原版一轮酿造 400 刻 = 20 秒,与瓶数无关 */
export const BREW_ROUND_MS = 20_000;

export const BREW_STATION: Station = {
  kinds: ['brewing_stand'], label: '酿造台', hint: '先 craft 一个酿造台(1 根烈焰棒 + 3 块圆石)',
};

/** 酿造台开窗:mineflayer 的 openContainer 只认箱子族,酿造台走 openBlock */
async function openBrewingStand(
  bot: Bot, ctx: SkillContext, block: NonNullable<ReturnType<Bot['blockAt']>>,
): Promise<GenericWindow> {
  const win = await openWindowGuarded(bot, ctx, () => {
    assertBlockVisibleForInteraction(bot, block.position, '打开酿造台');
    return (bot as unknown as { openBlock(b: unknown): Promise<GenericWindow> }).openBlock(block);
  });
  if (win.type !== undefined && !win.type.startsWith('minecraft:brewing_stand')) {
    win.close();
    throw new SkillBlocked(`开出来的窗口是 ${win.type},不是酿造台`);
  }
  return win;
}

/**
 * 酿造:走到台边下料点火就走,与 smelt 同构(寻址三态 + 异步好了提醒 + take 取货)。
 *
 * 三段材料链、红石萤石互斥这些原版规矩不在这里判 —— 判了就是替她决定这一瓶该怎么配。
 * 台子收不收这一对材料由服务端说了算,回执报下料前后槽里各是什么。
 */
export async function skillBrew(
  bot: Bot,
  call: Extract<SkillCall, { skill: 'brew' }>,
  ctx: SkillContext,
): Promise<string> {
  const bottleHave = invCount(bot, (n) => n === call.bottle);
  if (bottleHave === 0) throw new SkillBlocked(`包里没有${zhName(call.bottle)}`);
  if (invCount(bot, (n) => n === call.input) === 0) throw new SkillBlocked(`包里没有${zhName(call.input)}`);

  let at: StationAt;
  if (call.at) {
    const cell = resolveAt(bot, call.at);
    await reachCell(bot, cell, ctx, { preserveTerrainWhenObstructed: true });
    const block = blockAtCell(bot, cell);
    if (!block || block.name !== 'brewing_stand') {
      throw new SkillBlocked(
        `${cellText(cell)} 那一格是${block ? zhName(block.name) : '没加载的区块'},不是酿造台`,
      );
    }
    at = {
      x: cell.x, y: cell.y, z: cell.z, name: block.name, block, placed: false,
      note: `用了指定的酿造台 ${cellText(cell)}`,
    };
  } else {
    at = await ensureStation(bot, BREW_STATION, ctx);
  }
  const cell = { x: at.x, y: at.y, z: at.z };
  const where = `酿造台 ${cellText(cell)}`;
  const show = new ShowPacer(() => ctx.showTempo?.() ?? null, { bot, ctx });
  await show.openGap();
  let win: GenericWindow;
  try {
    win = await openBrewingStand(bot, ctx, at.block);
  } catch (err) {
    if (err instanceof Aborted || err instanceof SkillBlocked) throw err;
    throw new SkillBlocked(`${at.note};打不开${where}: ${zhErrorText((err as Error).message)}`);
  }
  const want = Math.min(call.count, bottleHave);
  let loaded = 0;
  let fuelPut = false;
  let brewing = false;
  let stand = '';
  try {
    await show.beat('open');
    await sleep(WINDOW_SETTLE_MS);
    const grab = (name: string) => win.items().find((i) => i.name === name);
    const inSlot = (slot: number) => win.slots[slot] ?? null;
    // 烧着才酿:台里没剩燃料轮数、燃料位也空,才补一份;原版放进去的那份会立刻烧成 20 轮
    const fuelLeft = windowProp(bot, win, BREW_PROP_FUEL);
    if (!inSlot(BREW_FUEL_SLOT) && !(fuelLeft !== null && fuelLeft > 0)) {
      const fuel = grab(call.fuel);
      if (!fuel) {
        throw new SkillBlocked(
          `${at.note};${where}燃料 ${fuelLeft ?? '读数没收到'}/20 轮、燃料位空,包里也没有${zhName(call.fuel)}`,
        );
      }
      await bot.moveSlotItem(fuel.slot, BREW_FUEL_SLOT).catch(() => undefined);
      await sleep(WINDOW_SETTLE_MS);
      fuelPut = true;
    }
    for (const slot of BREW_BOTTLE_SLOTS.slice(0, want)) {
      if (inSlot(slot)) { loaded++; continue; }
      const bottle = grab(call.bottle);
      if (!bottle) break;
      await bot.moveSlotItem(bottle.slot, slot).catch(() => undefined);
      if (inSlot(slot)) loaded++;
      await show.beat('click');
    }
    const ingredient = grab(call.input);
    if (ingredient && !inSlot(BREW_INPUT_SLOT)) {
      await bot.moveSlotItem(ingredient.slot, BREW_INPUT_SLOT).catch(() => undefined);
      await show.beat('result');
    }
    if (!inSlot(BREW_INPUT_SLOT)) {
      throw new SkillBlocked(`${at.note};${where}的材料位没放进${zhName(call.input)},台子不收它`);
    }
    if (loaded === 0) throw new SkillBlocked(`${at.note};${where}的三个瓶位一个都没放进${zhName(call.bottle)}`);
    // 下完料等服务端下一刻开酿;酿造刻 > 0 才算点着了
    await sleep(WINDOW_SETTLE_MS);
    brewing = (windowProp(bot, win, BREW_PROP_TIME) ?? 0) > 0;
  } finally {
    const state = {
      input: slotStack(win, BREW_INPUT_SLOT),
      fuel: slotStack(win, BREW_FUEL_SLOT),
      output: slotStack(win, BREW_BOTTLE_SLOTS[0]),
    };
    const now = Date.now();
    ctx.chests?.rememberFurnace(
      dimensionOf(bot), cell, 'brewing_stand', state, now,
      brewing ? now + BREW_ROUND_MS : null,
    );
    stand = brewStandText(bot, win);
    show.closeWindow(win as never, () => win.close());
  }
  ctx.diag?.write({
    lane: 'craft', event: brewing ? 'brew-start' : 'brew-idle', taskId: ctx.taskId,
    msg: `${where}:${loaded} 瓶${call.bottle} + ${call.input}${brewing ? '' : ',没开酿'}`,
    data: {
      at: cell, bottles: loaded, input: call.input, fuel: call.fuel, fuelPut,
      fuelLeft: windowProp(bot, win, BREW_PROP_FUEL), brewTicks: windowProp(bot, win, BREW_PROP_TIME),
    },
  });
  const put = `${at.note};在${where}下了料${fuelPut ? `,燃料位补了${zhName(call.fuel)}` : ''}。台里现在:${stand}。`;
  if (!brewing) {
    throw new SkillBlocked(`${put}台子没开酿:这一对瓶和材料按原版酿不出东西,或者燃料没点着`, [], 'server');
  }
  const etaClock = ctx.clock ? `${ctx.clock(Date.now() + BREW_ROUND_MS)} 左右` : '20 秒后';
  return `${put}一轮约 20 秒(${etaClock}好,有事件提醒);这段时间不用守着。`
    + `取货:{"skill":"take","at":[${cell.x},${cell.y},${cell.z}],"all":true}`;
}

/** 酿造台取货:三个瓶位、材料与燃料共用同一数量上限 */
export async function takeFromBrewingStand(
  bot: Bot,
  call: Extract<SkillCall, { skill: 'take' }>,
  cell: Cell,
  block: NonNullable<ReturnType<Bot['blockAt']>>,
  ctx: SkillContext,
): Promise<string> {
  const where = `${cellText(cell)} 的酿造台`;
  const show = new ShowPacer(() => ctx.showTempo?.() ?? null, { bot, ctx });
  await show.openGap();
  let win: GenericWindow;
  try {
    win = await openBrewingStand(bot, ctx, block);
  } catch (err) {
    if (err instanceof Aborted || err instanceof SkillBlocked) throw err;
    throw new SkillBlocked(`打不开 ${where}: ${zhErrorText((err as Error).message)}`);
  }
  const before = invSnapshot(bot);
  const pred: InvPred | null = call.item ? itemPredOf(bot, call.item, call.pick) : null;
  const took: string[] = [];
  const transfer = stationTake(bot, ctx, call, win, where);
  let leftBehind: string | null = null;
  try {
    await show.beat('open');
    for (const slot of [...BREW_BOTTLE_SLOTS, BREW_INPUT_SLOT, BREW_FUEL_SLOT]) {
      if (!transfer.active()) break;
      const s = win.slots[slot];
      if (!s) continue;
      if (pred && !pred(s.name, s as never)) {
        leftBehind = leftBehind ?? `${zhName(s.name)}×${s.count} 不是要取的,留在台里`;
        continue;
      }
      const amount = await transfer.grab(slot, s, () => win.slots[slot], () => bot.putAway(slot));
      if (!amount) break;
      const left = win.slots[slot]?.count ?? 0;
      took.push(potionText({ ...s, count: amount }) + (left ? `（该槽余${left}）` : ''));
      await show.beat('click');
    }
    const state = {
      input: slotStack(win, BREW_INPUT_SLOT),
      fuel: slotStack(win, BREW_FUEL_SLOT),
      output: slotStack(win, BREW_BOTTLE_SLOTS[0]),
    };
    ctx.chests?.rememberFurnace(dimensionOf(bot), cell, 'brewing_stand', state, Date.now(), null);
  } finally {
    show.closeWindow(win as never, () => win.close());
  }
  const short = await transfer.confirm(before);
  if (took.length === 0) {
    throw new SkillBlocked(`${where}里没有取到东西${leftBehind ? `(${leftBehind})` : '(五个槽都空着)'}`);
  }
  return `从${where}取了 ${took.join('、')}${leftBehind ? `;${leftBehind}` : ''}。${lootNote(before, bot)}${short}`;
}

/**
 * 显式穿门只认当前维度里实际读到的下界传送门方块。寻路负责到门边，最后踏进
 * 门里的动作由这一步自己完成；维度未改变前绝不把“到了门口”当成完成。
 */
/** transit 认的三种门方块 */
export const PORTAL_BLOCKS = new Set(['nether_portal', 'end_portal', 'end_gateway']);
/**
 * 折跃门:人离门方块超过这么远就算已经被传走。两端相距约千格(外岛那头生成在离主岛门约 1024 格处);
 * 穿门前人先走到门边(GoalNear 半径 2),再一路朝门方块走,离它不会比走到门边那一刻更远。
 * 按离门方块算:从远处走过来时,出发点离门本来就可能超过这个数。
 */
const GATEWAY_JUMP_BLOCKS = 64;

/** 和 start 六邻接连成一片的同种门方块(含 start);一片的大小由原版门框决定 */
function portalCells(bot: Bot, start: Cell, kind: string): Cell[] {
  const out: Cell[] = [start];
  const seen = new Set([cellKeyOf(start)]);
  for (let i = 0; i < out.length; i++) {
    const c = out[i];
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
      const n = { x: c.x + dx, y: c.y + dy, z: c.z + dz };
      const key = cellKeyOf(n);
      if (seen.has(key)) continue;
      seen.add(key);
      if (blockAtCell(bot, n)?.name === kind) out.push(n);
    }
  }
  return out;
}

/** A transit owns permission to enter this connected gate, not every portal in the world. */
function allowSelectedPortal(bot: Bot, cells: readonly Cell[], goal: InstanceType<typeof goals.Goal>): () => void {
  const movements = bot.pathfinder.movements;
  const original = movements.getBlock;
  const selected = new Set(cells.map(cellKeyOf));
  const scoped: typeof original = function (this: typeof movements, pos, dx, dy, dz) {
    const b = original.call(this, pos, dx, dy, dz);
    // Retain collision, support, liquid, break and placement rules. Only lift the
    // normal no-portal walking exclusion for the explicitly requested component.
    if (bot.pathfinder.goal === goal && b.name === 'nether_portal' && b.boundingBox === 'empty'
      && b.position && selected.has(cellKeyOf(b.position))) {
      // Preserve full Block prototype methods outside the optimized search, and
      // never write task-scoped permission back into the search's shared cache.
      return Object.assign(Object.create(Object.getPrototypeOf(b)), b, { safe: true });
    }
    return b;
  };
  movements.getBlock = scoped;
  return () => { if (movements.getBlock === scoped) movements.getBlock = original; };
}

export async function skillTransit(
  bot: Bot,
  call: Extract<SkillCall, { skill: 'transit' }>,
  ctx: SkillContext,
): Promise<string> {
  const portal = resolveAt(bot, call.at);
  const block = blockAtCell(bot, portal);
  if (!block) throw new SkillBlocked(`${cellText(portal)} 所在区块没加载`);
  const kind = block.name;
  if (!PORTAL_BLOCKS.has(kind)) {
    throw new SkillBlocked(`${cellText(portal)} 是${zhName(kind)},不是传送门方块(下界传送门、末地传送门、末地折跃门)`);
  }

  const fromDimension = normalizeDimension(dimensionOf(bot));
  const portalCenter = new Vec3(portal.x + 0.5, portal.y + 0.5, portal.z + 0.5);
  // 折跃门在末地内部传送,维度不变,只看人离门方块多远
  const crossed = (): boolean => (kind === 'end_gateway'
    ? bot.entity.position.distanceTo(portalCenter) > GATEWAY_JUMP_BLOCKS
    : normalizeDimension(dimensionOf(bot)) !== fromDimension);
  // 走到这片门里任意一格门方块的边上。只围着给定那一格算半径时,3×3 末地传送门的中心格
  // 从门框上够不着,寻路器只能在门方块头顶垫块站上去,把门盖住
  const cells = portalCells(bot, portal, kind);
  if (kind === 'nether_portal') {
    // GoalNear can stop below a raised obsidian sill. Blind forward afterwards
    // cannot climb it. Let the real pathfinder jump/route onto the gate's floor,
    // with permission scoped to this gate and cleaned up on every exit path.
    const goal = new goals.GoalCompositeAny(cells.map(c => new goals.GoalBlock(c.x, c.y, c.z)));
    const restore = allowSelectedPortal(bot, cells, goal);
    try {
      await gotoGoal(bot, goal, ctx);
    } catch (error) {
      // A native dimension change may revoke the old route before goto settles.
      // Only actual transition evidence supersedes that path result.
      if (!crossed()) throw error;
    } finally { restore(); }
  } else {
    await gotoGoal(bot, new goals.GoalCompositeAny(cells.map((c) => new goals.GoalNear(c.x, c.y, c.z, 2))), ctx);
  }
  checkAbort(ctx);
  const reread = blockAtCell(bot, portal);
  if (!crossed() && reread?.name !== kind) {
    throw new SkillBlocked(`走到门边时 ${cellText(portal)} 已经不是${zhName(kind)}了`);
  }

  dropGoal(bot, 'task', '到门边了,自己走进去', ctx.diag);
  // 末地传送门是地面上一层,朝门方块低头走进去就掉进去;另两种是竖着的,平视
  const aimDy = kind === 'end_portal' ? 0.2 : 0.8;
  const nearestCell = (): Cell => {
    const p = bot.entity.position;
    let best = cells[0];
    let bestD = Infinity;
    for (const c of cells) {
      const d = Math.hypot(c.x + 0.5 - p.x, c.y + aimDy - p.y, c.z + 0.5 - p.z);
      if (d < bestD) { best = c; bestD = d; }
    }
    return best;
  };
  const deadline = Date.now() + 20_000;
  let touched = false;
  try {
    while (!crossed()) {
      checkAbort(ctx);
      const feet = feetOf(bot);
      const bodyInPortal = blockAtCell(bot, feet)?.name === kind
        || blockAtCell(bot, { x: feet.x, y: feet.y + 1, z: feet.z })?.name === kind;
      touched ||= bodyInPortal;
      if (Date.now() >= deadline) {
        const lids = kind === 'end_portal'
          ? cells.map((c) => blockAtCell(bot, { x: c.x, y: c.y + 1, z: c.z }))
            .filter((b): b is NonNullable<typeof b> => b?.boundingBox === 'block')
          : [];
        const covered = lids.length > 0
          ? `;这片门 ${cells.length} 格里有 ${lids.length} 格头顶压着方块(`
            + `${lids.map((b) => `${cellText(b.position)} ${zhName(b.name)}`).join('、')}),盖住的门格掉不进去`
          : '';
        const stuck = `维度仍是${zhDimension(fromDimension)}${covered}`;
        throw new SkillBlocked(touched
          ? `人进了 ${cellText(portal)} 的${zhName(kind)},等了 20 秒${kind === 'end_gateway' ? '人还在原地附近' : stuck}`
          : `朝 ${cellText(portal)} 的${zhName(kind)}走了 20 秒,身子一直没碰到门方块,停在 ${cellText(feet)};${stuck}`);
      }
      // 每一拍重新对准最近的门方块:跳着走会被框架和台阶带偏,只在出发时瞄一次会越走越远
      if (!bodyInPortal) {
        const c = nearestCell();
        await bot.lookAt(new Vec3(c.x + 0.5, c.y + aimDy, c.z + 0.5), true);
      }
      bot.setControlState('forward', !bodyInPortal);
      // 末地传送门四周的框架高 13/16 格、折跃门悬在基岩中间,平地都走不进去;没进门就一路跳
      bot.setControlState('jump', kind !== 'nether_portal' && !bodyInPortal);
      await sleep(100);
    }
  } finally {
    bot.setControlState('forward', false);
    bot.setControlState('sprint', false);
    bot.setControlState('jump', false);
  }

  const changedAt = Date.now();
  let last = bot.entity.position.clone();
  let stableAt = changedAt;
  while (Date.now() - changedAt < 3_000) {
    checkAbort(ctx);
    await sleep(100);
    const now = bot.entity.position;
    if (now.distanceTo(last) > 0.1) {
      last = now.clone();
      stableAt = Date.now();
    }
    if (Date.now() - changedAt >= 600 && Date.now() - stableAt >= 400) break;
  }
  const toDimension = normalizeDimension(dimensionOf(bot));
  const arrived = feetOf(bot);
  return `穿门成功:${zhDimension(fromDimension)} ${cellText(portal)} → `
    + `${zhDimension(toDimension)} ${cellText(arrived)}(两端都由这次维度切换实测)`;
}
