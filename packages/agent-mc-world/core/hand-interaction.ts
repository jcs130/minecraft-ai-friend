/** 纯方块交互时，避免自定义右键物品抢走开门/开箱子的服务端动作。 */
import type { Bot } from 'mineflayer';
import { AsyncLocalStorage } from 'node:async_hooks';
import { Aborted, SkillBlocked, sleep } from './skill-context.ts';
import { itemCustomName } from './item-display.ts';
import { CHEST_BLOCKS } from './chests.ts';
import { onConnectionEnd } from './connection-end.ts';
import { inventoryReadConfirmed } from './inventory-window-sync.ts';
import { refusedHotbarDestination } from './inventory-click-sync.ts';

const MECHANISM = /(^|_)(?:door|trapdoor|fence_gate|button)$/;
const BED = /(^|_)bed$/;
const UTILITY = new Set([
  'lever', ...CHEST_BLOCKS,
  'furnace', 'blast_furnace', 'smoker', 'crafting_table',
  'anvil', 'chipped_anvil', 'damaged_anvil', 'grindstone',
  'loom', 'stonecutter', 'cartography_table', 'smithing_table',
  'enchanting_table', 'brewing_stand', 'lectern',
]);

const ORDINARY_TOOL = /_(?:sword|pickaxe|axe|shovel|hoe)$/;
const NAVIGATION_MECHANISM = /(^|_)(?:door|fence_gate)$/;
const NAVIGATION_CONFIRM_MS = 1200;
const preparedInteractionHand = new AsyncLocalStorage<Bot>();

/** 调用方负责准备主手并在发包时核验；此调用中的导航包装不再更换主手。 */
export function withPreparedInteractionHand<T>(bot: Bot, action: () => T): T {
  return preparedInteractionHand.run(bot, action);
}

export function needsBareHandToInteract(name: string, heldItemName?: string | null): boolean {
  // 剑、镐等普通工具可以直接按原版机制开门和按按钮。只对可能把右键
  // 截走的道具腾手；否则满包时连受保护区域的门都打不开。
  if (MECHANISM.test(name)) return !heldItemName || !ORDINARY_TOOL.test(heldItemName);
  // Beds also accept ordinary tools. A full bag must not turn the optional
  // empty-hand preparation into a blanket refusal to attempt sleep.
  return UTILITY.has(name) || BED.test(name);
}

// These vanilla ingredients have no use action on a gate, door or trading
// villager. Not a general entity-use whitelist (a bone can tame a wolf).
const PASSIVE_INGREDIENTS = new Set([
  'stick','bone','coal','charcoal','flint','feather','paper','leather','brick',
  'iron_ingot','gold_ingot','copper_ingot','iron_nugget','gold_nugget','diamond','emerald','quartz',
]);

/** A menu item can intercept an interaction even when the crosshair is on a
 * villager. Only change the selection, never rearrange stacks or retry a swap.
 * Explicit empty-hand, item use, animal and vehicle interactions bypass this. */
export function selectNeutralInteractionHand(bot: Bot): boolean {
  const held = bot.heldItem;
  if (!held) return false;
  const bag = bot.inventory, start = bag?.hotbarStart, current = bot.quickBarSlot;
  const denied = bag && current != null && Number.isInteger(start) &&
    refusedHotbarDestination(bag, start + current);
  if (!denied && held.name !== 'player_head') return false;
  const blocked = (): never => {
    throw new SkillBlocked('主手物品可能拦截右键，未交互。先核对背包和光标，切到空快捷栏或普通材料；未移动物品。',
      [], 'local', 'interaction-hand-unavailable');
  };
  if (bot.currentWindow || !inventoryReadConfirmed(bot) || !bag || bag.selectedItem ||
      !Number.isInteger(start) || start < 0 || current == null || current < 0 || current > 8 ||
      typeof bot.setQuickBarSlot !== 'function' || bag.slots[start + current] !== held) return blocked();
  const neutral = (stack: NonNullable<Bot['heldItem']> & Parameters<typeof itemCustomName>[0]) =>
    PASSIVE_INGREDIENTS.has(stack.name) && stack.count > 0 && !itemCustomName(stack) &&
    !stack.nbt && !stack.components?.length && !stack.componentMap?.size;
  let fallback = -1, target = -1;
  for (let index = start; index < start + 9; index++) {
    if (index === start + current || refusedHotbarDestination(bag, index)) continue;
    const stack = bag.slots[index];
    if (stack === null) { target = index; break; }
    if (stack && fallback < 0 && neutral(stack)) fallback = index;
  }
  if (target < 0) target = fallback;
  if (target < 0) {
    // A plain vanilla head with no denied exchange can still be stowed normally.
    if (!denied && !itemCustomName(held)) return false;
    return blocked();
  }
  const candidate = bag.slots[target];
  bot.setQuickBarSlot(target - start);
  if (bot.inventory !== bag || bot.currentWindow || bag.selectedItem || !inventoryReadConfirmed(bot) ||
      bot.quickBarSlot !== target - start || bag.slots[target] !== candidate ||
      (candidate ? bot.heldItem !== candidate || !neutral(candidate) : !!bot.heldItem)) return blocked();
  return true;
}

/** 已知有空背包格才 unequip；不能让 Mineflayer 在满包时把主手物品扔掉。 */
export async function clearHandForBlockInteraction(bot: Bot, requireEmpty = false): Promise<boolean> {
  if (!bot.heldItem) return false;
  const slots = bot.inventory?.slots;
  const hasRoom = Array.isArray(slots)
    ? slots.slice(9, 45).some((item) => item == null)
    : typeof bot.inventory?.items === 'function' && bot.inventory.items().length < 36;
  if (!requireEmpty && !hasRoom && typeof bot.equip === 'function') {
    const plainTool = bot.inventory.items().find((item) => ORDINARY_TOOL.test(item.name) && !itemCustomName(item));
    if (plainTool) {
      await bot.equip(plainTool, 'hand');
      if (bot.heldItem?.name === plainTool.name) return false;
    }
  }
  if (!hasRoom || typeof bot.unequip !== 'function') {
    if (requireEmpty) {
      throw new SkillBlocked('需要空手右键目标方块，但背包没有空格或无法腾空主手；没有继续右键，先整理背包或切到空快捷栏', [], 'local', 'interaction-hand-unavailable');
    }
    throw new SkillBlocked('需要空手操作门或功能方块，但背包没有空格且找不到可安全右键的普通工具；先整理背包或切到空快捷栏', [], 'local', 'interaction-hand-unavailable');
  }
  await bot.unequip('hand');
  if (bot.heldItem) throw new SkillBlocked('尝试腾空主手后仍拿着物品；这次没有继续右键', [], 'local', 'interaction-hand-unavailable');
  return true;
}

// The approach itself can put the player in the water. Reject only when
// all 36 main slots are known occupied; recheck at actual interaction time.
export function checkBoatBoardingSpace(bot: Bot): void {
  if (!bot.heldItem || bot.currentWindow || !inventoryReadConfirmed(bot)) return;
  const slots=bot.inventory?.slots;
  if (!Array.isArray(slots) || slots.length<45) return;
  for (let i=9; i<45; i++) if (!slots[i] || !(slots[i]!.count>0)) return;
  throw new SkillBlocked(
    '主手有物品且背包已满，无法安全腾空主手。未靠近船或尝试上船，未丢物。先安全存放一组非预留物资，再上船。',
    [], 'local', 'interaction-hand-unavailable',
  );
}

/** 切到空快捷栏或在有背包空格时 unequip；绝不在满包时直接调 unequip 扔掉主手物品。 */
export async function safeEmptyHand(bot: Bot, actionLabel: string): Promise<void> {
  if (!bot.heldItem) return;
  const slots = bot.inventory?.slots;
  if (Array.isArray(slots) && typeof bot.setQuickBarSlot === 'function') {
    for (let i = 0; i < 9; i++) {
      if (slots[36 + i] == null) {
        bot.setQuickBarSlot(i);
        if (!bot.heldItem) return;
      }
    }
  }
  const hasRoom = Array.isArray(slots)
    ? slots.slice(9, 45).some((item) => item == null)
    : typeof bot.inventory?.items === 'function' && bot.inventory.items().length < 36;
  if (!hasRoom || typeof bot.unequip !== 'function') {
    const label = itemCustomName(bot.heldItem) ?? bot.heldItem.name;
    throw new SkillBlocked(
      `主手拿着${label}，背包已满（0 空格）无法安全腾空主手；为防止误丢装备，未继续${actionLabel}。请先存箱或清理杂物留出空位`,
      [], 'local', 'interaction-hand-unavailable',
    );
  }
  await bot.unequip('hand');
  if (bot.heldItem) {
    throw new SkillBlocked(`主手尚未确认空出，未继续${actionLabel}`, [], 'local', 'interaction-hand-unavailable');
  }
}

interface NavigationInteractionFailure {
  sequence: number;
  goal: NonNullable<Bot['pathfinder']['goal']>;
  error: SkillBlocked;
}
const navigationHands = new WeakMap<Bot, {
  generation: number; sequence: number; closed: boolean; failure: NavigationInteractionFailure | null;
}>();

type InteractionBlock = Parameters<Bot['activateBlock']>[0];
type NavigationUseBot = Bot & {
  cortiNavigateUse?: (block: InteractionBlock | null, expectedOpen?: boolean) => Promise<void>;
};

function blockOpen(block: InteractionBlock | null): boolean | null {
  const value = block?.getProperties?.().open;
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false') return false;
  return null;
}

function mechanismStateConfirmed(bot: Bot, block: InteractionBlock, open: boolean): boolean {
  if (blockOpen(block) !== open) return false;
  if (!block.name.endsWith('_door')) return true;
  const half = block.getProperties().half;
  if (half !== 'lower' && half !== 'upper') return false;
  const other = bot.blockAt(block.position.offset(0, half === 'lower' ? 1 : -1, 0));
  return other?.name === block.name && other.getProperties().half === (half === 'lower' ? 'upper' : 'lower')
    && blockOpen(other) === open;
}

/** Original interaction failure belonging to a particular path, never a world reachability verdict. */
export function navigationInteractionFailureOf(bot: Bot): NavigationInteractionFailure | null {
  return navigationHands.get(bot)?.failure ?? null;
}

/** 寻路器的 useOne 开门直接调用 bot.activateBlock，也须走同一条腾手规则。 */
export function installNavigationBareHand(bot: Bot): void {
  if (navigationHands.has(bot)) return;
  const state = { generation: 0, sequence: 0, closed: false, failure: null as NavigationInteractionFailure | null };
  navigationHands.set(bot, state);
  const invalidate = () => { state.generation++; };
  bot.on('goal_updated', invalidate);
  bot.on('path_reset', invalidate);
  onConnectionEnd(bot, () => {
    state.closed = true;
    bot.off('goal_updated', invalidate);
    bot.off('path_reset', invalidate);
    delete (bot as NavigationUseBot).cortiNavigateUse;
    navigationHands.delete(bot);
  });
  const original = bot.activateBlock.bind(bot);
  const activate = async (block: InteractionBlock | null, direction?: Parameters<Bot['activateBlock']>[1],
    cursorPos?: Parameters<Bot['activateBlock']>[2], expectedOpen?: boolean): Promise<void> => {
    if (preparedInteractionHand.getStore() === bot
      || (expectedOpen === undefined && (!block || !NAVIGATION_MECHANISM.test(block.name)))) {
      return original(block as InteractionBlock, direction, cursorPos);
    }
    const goal = bot.pathfinder?.isBuilding?.() ? bot.pathfinder.goal : null;
    const generation = state.generation;
    const stillOwnsPath = () => !state.closed && goal !== null && goal !== undefined
      && state.generation === generation && bot.pathfinder?.goal === goal;
    try {
      if (!block || !NAVIGATION_MECHANISM.test(block.name)) {
        throw new SkillBlocked('寻路交互位置的门已变化或未加载，先重新观察通路', [], 'local', 'route-obstructed');
      }
      if (expectedOpen !== undefined && !stillOwnsPath()) throw new Aborted('原寻路已结束，未继续右键');
      const readMechanism = () => {
        const current = bot.blockAt(block.position);
        if (current?.name !== block.name || blockOpen(current) === null) {
          throw new SkillBlocked(`门 ${block.position} 已变化或状态未同步，先重新观察通路`, [], 'local', 'route-obstructed');
        }
        return current;
      };
      if (expectedOpen !== undefined) {
        let current = readMechanism();
        if (blockOpen(current) !== expectedOpen) {
          if (!selectNeutralInteractionHand(bot) && needsBareHandToInteract(block.name, bot.heldItem?.name)) await clearHandForBlockInteraction(bot);
          if (!stillOwnsPath()) throw new Aborted('原寻路已结束，未继续右键');
          current = readMechanism();
          if (blockOpen(current) !== expectedOpen) await original(current, direction, cursorPos);
        }
        const deadline = Date.now() + NAVIGATION_CONFIRM_MS;
        while (stillOwnsPath()) {
          if (mechanismStateConfirmed(bot, readMechanism(), expectedOpen)) return;
          if (Date.now() >= deadline) {
            throw new SkillBlocked(`门 ${block.position} 未确认${expectedOpen ? '打开' : '关闭'}，本段已停止；核对门或选择其他通路`,
              [], 'local', 'route-obstructed');
          }
          await sleep(50);
        }
        throw new Aborted('原寻路已结束，未继续走门');
      }
      if (!selectNeutralInteractionHand(bot) && needsBareHandToInteract(block.name, bot.heldItem?.name)) await clearHandForBlockInteraction(bot);
      if (goal && !stillOwnsPath()) throw new Aborted('原寻路已结束，未继续右键');
      return await original(block, direction, cursorPos);
    } catch (error) {
      if (goal && stillOwnsPath()) {
        // Upstream useOne only logs/retries rejection and leaves `placing`
        // true. Stop this exact path once, before it can retry every tick;
        // gotoGoal reads the original cause instead of a later stall timeout.
        state.failure = { sequence: ++state.sequence, goal, error: error instanceof SkillBlocked
          ? error : new SkillBlocked(`寻路开门失败: ${error instanceof Error ? error.message : String(error)}`) };
        bot.pathfinder.setGoal(null);
      }
      throw error;
    }
  };
  bot.activateBlock = (block, direction, cursorPos) => activate(block, direction, cursorPos);
  (bot as NavigationUseBot).cortiNavigateUse = (block, expectedOpen) => activate(block, undefined, undefined, expectedOpen);
}
