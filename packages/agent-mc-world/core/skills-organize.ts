import type { Bot } from 'mineflayer';
import type { SkillCall } from './skills.ts';
import { Aborted, SkillBlocked, checkAbort, type SkillContext } from './skill-context.ts';
import { inventoryReadConfirmed } from './inventory-window-sync.ts';
import { confirmedCursorDestination, assertAuthoritativeInventoryCursor, clickInventoryConfirmed, inventoryClickState, inventoryCursorRecoveryHint,
  assertStorageWritable, isInventoryClickError } from './inventory-click-sync.ts';
import { itemPredOf, invCountIn, playerInvIn, type InvItem } from './inventory.ts';
import { itemMatchesPick } from './item-pick.ts';
import { zhName } from './names.ts';
import { listBotRepairableDuplicates, skillCraft } from './skills-craft.ts';
import { skillStow, skillToss } from './skills-container.ts';
import { consumesOpenWindow, selectionMenuTitle } from './window-semantics.ts';
import { classifyItem, ITEM_CATEGORY_LABELS, meleeWeaponScore } from './item-categories.ts';
import { REPAIR_FOR_SPACE, inventoryOrganizationKey, inventoryOrganizationLimit, inventoryOrganizationTotals, organizationSlotState,
  planInventoryOrganization, inventoryOrganizationPlanView, planInventoryShortcutExchange,
  type InventoryDisposition, type OrganizationMove, type OrganizationStack } from './inventory-organization.ts';

type Call = Extract<SkillCall, { skill: 'organize' }>;
type Window = NonNullable<Bot['currentWindow']>;
const activeWindow = (bot: Bot): Window => bot.currentWindow ?? bot.inventory;
const cells = (win: Window) => win.slots as Array<OrganizationStack | null>;

function sameWindow(bot: Bot, win: Window, read = true): void {
  if (activeWindow(bot) !== win) throw new SkillBlocked('整理窗口已关闭或被替换，后续点击未发送', [], 'local', 'container-window-changed');
  if (read && !inventoryReadConfirmed(bot)) throw new SkillBlocked('槽位或光标尚未确认；先读取新状态，整理不会自动重放', [], 'server', 'inventory-click-sync');
}

function rangeOf(win: Window, call: Call): { start: number; end: number } {
  if ((call.target ?? 'inventory') === 'open') {
    if (win.id === 0 || win.inventoryStart <= 0) throw new SkillBlocked('整理当前容器须先打开真实储物窗口');
    assertStorageWritable(win);
    const menu = selectionMenuTitle(win.title, win);
    if (menu) throw new SkillBlocked(`${menu}是选择菜单，图标不是储物物品`);
    if (!/generic_9x[1-6]|generic_3x3|hopper|shulker|chest|dispenser|dropper/i.test(String(win.type)))
      throw new SkillBlocked(`窗口类型 ${win.type} 未声明普通储物槽；工作站输入/输出格不能按仓库排序`);
    return { start: 0, end: win.inventoryStart };
  }
  const start = win.inventoryStart, end = win.inventoryEnd - (call.includeHotbar ? 0 : 9);
  if (start < 0 || end <= start) throw new SkillBlocked('未收到可整理的玩家背包槽位');
  return { start, end };
}

/** Number-key exchanges never expose a carried stack or temporarily empty a full
 * bag. A scratch shortcut is allowed only inside the explicitly included range.
 * Each click still has its own authoritative boundary; partial/unknown exchanges
 * are retained rather than followed by inverse clicks on cancellation. */
async function shortcutSwap(bot: Bot, win: Window, move: OrganizationMove,
  range: { start: number; end: number }, ctx: SkillContext): Promise<boolean> {
  if (move.kind !== 'swap' || bot.supportFeature?.('stateIdUsed') !== true) return false;
  const exchanges = planInventoryShortcutExchange(cells(win), move, Math.max(range.start, win.inventoryStart),
    Math.min(range.end, win.inventoryEnd), win.hotbarStart);
  if (!exchanges) return false;
  const expected = new Map([...new Set(exchanges.flatMap(x => [x.slot, x.shortcut]))]
    .map(slot => [slot, organizationSlotState(cells(win)[slot])]));
  const unchanged = () => !win.selectedItem && [...expected].every(([slot, state]) => organizationSlotState(cells(win)[slot]) === state);
  let confirmed = 0;
  for (const { slot, shortcut, button } of exchanges) {
    sameWindow(bot, win); checkAbort(ctx);
    if (!unchanged()) throw new SkillBlocked('快捷换位前槽位或光标已变化；已发生的交换保留，后续点击未发送');
    const expectedSlot = expected.get(shortcut)!, expectedShortcut = expected.get(slot)!;
    await clickInventoryConfirmed(bot, slot, button, 2, win, () => {
      sameWindow(bot, win, false); checkAbort(ctx);
      if (win.selectedItem || [...expected].some(([index, state]) => organizationSlotState(cells(win)[index])
        !== (index === slot ? expectedSlot : index === shortcut ? expectedShortcut : state)))
        throw new SkillBlocked('快捷换位的槽位在派发前变化；后续点击未发送');
    });
    expected.set(slot, expectedSlot); expected.set(shortcut, expectedShortcut);
    sameWindow(bot, win);
    if (!unchanged())
      throw new SkillBlocked('快捷换位后的槽位或光标变化；已发生的交换保留，后续未执行');
    ctx.diag?.write({ lane: 'inventory', event: 'organize-shortcut-confirmed', taskId: ctx.taskId,
      msg: '整理快捷换位已获服务端确认；光标为空', data: { confirmed: ++confirmed, total: exchanges.length, slot, shortcut } });
  }
  return true;
}

/** One confirmed exchange; cancellation returns only the cursor this operation owns. */
async function performMove(bot: Bot, win: Window, move: OrganizationMove, ctx: SkillContext,
  shortcutRange?: { start: number; end: number }): Promise<void> {
  sameWindow(bot, win); checkAbort(ctx);
  const checkSlots = () => {
    sameWindow(bot, win); checkAbort(ctx);
    if (organizationSlotState(cells(win)[move.from]) !== move.source
      || organizationSlotState(cells(win)[move.to]) !== move.destination)
      throw new SkillBlocked('整理计划的源槽或目标槽已变化，剩余步骤未执行；先读取当前背包');
  };
  checkSlots();
  if (shortcutRange && await shortcutSwap(bot, win, move, shortcutRange, ctx)) return;
  const source = cells(win)[move.from]!, destination = cells(win)[move.to];
  const picked = { ...source, componentMap: source.componentMap };
  const priorDestination = destination ? { ...destination, componentMap: destination.componentMap } : null;
  const merged = move.kind === 'merge' && priorDestination;
  const count = merged ? Math.min(picked.count, (inventoryOrganizationLimit(priorDestination) ?? 1) - priorDestination.count) : picked.count;
  const placed = merged ? { ...priorDestination, count: priorDestination.count + count } : picked;
  const carried = merged ? picked.count > count ? { ...picked, count: picked.count - count } : null : priorDestination;
  let owned: string | null = null;
  try {
    await clickInventoryConfirmed(bot, move.from, 0, 0, win, () => {
      sameWindow(bot, win, false); checkAbort(ctx);
      if (cells(win)[move.from] || organizationSlotState(win.selectedItem) !== move.source
        || organizationSlotState(cells(win)[move.to]) !== move.destination)
        throw new SkillBlocked('派发前源槽或目标槽已变化，整理点击未发送');
    });
    if (organizationSlotState(win.selectedItem) !== move.source || cells(win)[move.from])
      throw new SkillBlocked('取起后源槽或光标已变化，保留现场；目标槽未点击');
    owned = move.source;
    checkAbort(ctx); sameWindow(bot, win);
    // The server may have changed a different slot while acknowledging
    // the pickup. Do not even start its local prediction in that case.
    if (organizationSlotState(cells(win)[move.to]) !== move.destination)
      throw new SkillBlocked('取起后目标槽已变化，停止本次交换；目标槽未点击');
    await clickInventoryConfirmed(bot, move.to, 0, 0, win, () => {
      sameWindow(bot, win, false); checkAbort(ctx);
      if (organizationSlotState(win.selectedItem) !== organizationSlotState(carried)
        || organizationSlotState(cells(win)[move.to]) !== organizationSlotState(placed))
        throw new SkillBlocked('整理期间目标槽或材料光标变化，停止本次交换');
    });
    owned = win.selectedItem ? organizationSlotState(win.selectedItem) : null;
  } finally {
    // Unknown acknowledgements never authorize a compensating click. Keep the cursor for recovery.
    if (owned && win.selectedItem && activeWindow(bot) === win && inventoryClickState(bot).phase === 'ready'
      && organizationSlotState(win.selectedItem) === owned) {
      const source = cells(win)[move.from], cursor = win.selectedItem as OrganizationStack;
      if (source && (inventoryOrganizationKey(source) !== inventoryOrganizationKey(cursor)
        || source.count + cursor.count > (inventoryOrganizationLimit(source) ?? 1)))
        throw new SkillBlocked('整理的返回槽已被其他物品占用，保留服务端光标；未继续交换');
      const returned = { ...cursor, componentMap: cursor.componentMap, count: (source?.count ?? 0) + cursor.count };
      await clickInventoryConfirmed(bot, move.from, 0, 0, win, () => {
        sameWindow(bot, win, false);
        if (win.selectedItem || organizationSlotState(cells(win)[move.from]) !== organizationSlotState(returned))
          throw new SkillBlocked('清理时材料或光标已变化，保留现场');
      });
    }
  }
  sameWindow(bot, win); checkAbort(ctx);
  if (win.selectedItem) throw new SkillBlocked('整理后光标仍持有物品，剩余动作未执行');
}

export async function skillOrganize(bot: Bot, call: Call, ctx: SkillContext): Promise<string> {
  checkAbort(ctx);
  const initial = activeWindow(bot);
  sameWindow(bot, initial);
  if (call.returnCursor) {
    if (bot.currentWindow || initial !== bot.inventory || call.target === 'open' || call.rules
      || call.sort != null || call.repair || call.at || call.into) throw new SkillBlocked('只在本人背包归还光标；先关容器，另一步再整理或取舍');
    const item = initial.selectedItem;
    if (!item) return '当前光标为空，未移动物品';
    const range = rangeOf(initial, call);
    const firstFree = initial.slots.findIndex((s, i) => i >= range.start && i < range.end && !s);
    if (firstFree < 0) throw new SkillBlocked('指定范围无空格，光标原样保留；核对 mc_bag，不会自动丢弃或交换物品');
    const dest = confirmedCursorDestination(bot, initial, range.start, range.end);
    if (dest < 0) throw new SkillBlocked('服务端未确认目标格为空，保留光标；重新核对背包，勿丢弃', [], 'server', 'inventory-click-sync');
    const identity = organizationSlotState(item);
    const label = item.name + '×' + item.count;
    if (call.dryRun) return '试算：可把光标 ' + label + ' 放回空格 ' + dest + '，未点击';
    try {
      assertAuthoritativeInventoryCursor(bot, initial, item, dest);
      // Mineflayer applies the predicted slot before dispatch. Verify the packet-backed
      // precondition again, never the speculative client state, at the wire boundary.
      await clickInventoryConfirmed(bot, dest, 0, 0, initial, () => {
        checkAbort(ctx);
        assertAuthoritativeInventoryCursor(bot, initial, item, dest);
      });
    } catch (err) {
      if (!isInventoryClickError(err)) throw err;
      throw new SkillBlocked('光标归还未确认，先重新核对背包。' + (err as Error).message, [], 'server', 'inventory-click-sync');
    }
    sameWindow(bot, initial);
    if (initial.selectedItem || organizationSlotState(initial.slots[dest]) !== identity)
      throw new SkillBlocked('未核实光标和目标格，停止操作，不重复点击');
    return '已确认光标 ' + label + ' 归还至随身空格 ' + dest + '，光标已空；未排序或丢弃';
  }
  if (initial.selectedItem) throw new SkillBlocked(`先解决上一笔存取再整理。 ${inventoryCursorRecoveryHint(initial.selectedItem)}`);
  const initialRange = rangeOf(initial, call);
  const rules = call.rules ?? [];
  const keepFor = (item:string,keep:number) => Math.max(keep,ctx.materialFloor?.(item.replace(/^minecraft:/u,'')) ?? 0);
  // Disposition is not permission to move unrelated stacks or server-owned shortcut items.
  // Preserve ordinary organize and explicit true/false arrangement semantics.
  const arrange = rules.length === 0 || call.sort !== undefined;
  const preview = arrange
    ? planInventoryOrganization(cells(initial), initialRange.start, initialRange.end, call.sort !== false)
    : { range: initialRange, beforeFree: cells(initial).slice(initialRange.start, initialRange.end).filter(x => !x).length,
      expectedFree: cells(initial).slice(initialRange.start, initialRange.end).filter(x => !x).length,
      merges: 0, swaps: 0, moves: [] };
  if ((call.target ?? 'inventory') === 'open' && rules.length) throw new SkillBlocked('取舍 rules 针对随身背包；target:open 只整理当前容器');
  if ((call.target ?? 'inventory') === 'open' && call.repair) throw new SkillBlocked('合修受损重复工具只针对随身背包；target:open 只整理当前容器');
  const summarizeCategoryRule = (win: Window, rule: InventoryDisposition) => {
    const category = rule.category!;
    const reg = bot.registry as never;
    // Category and pick are an intersection, never permission to move the entire category.
    // A registry ID is exact (dirt must not also select coarse_dirt). Keep a textual pick
    // through the actual transfer so a different variant cannot be taken by name alone.
    const key = rule.pick?.trim().toLowerCase().replace(/^minecraft:/, '');
    const exact = key && Object.hasOwn(bot.registry?.itemsByName ?? {}, key) ? key : undefined;
    const stacks = playerInvIn(bot, win).items().filter(s => classifyItem(s, reg).category === category
      && (exact ? s.name === exact : itemMatchesPick(rule.pick, s, reg)));
    const eligible: InvItem[] = [];
    const skippedNames = new Set<string>();
    for (const s of stacks) {
      const cls = classifyItem(s, reg);
      const skip = rule.action === 'toss' ? cls.protected : (category !== 'weapon_gear' && cls.protected);
      if (skip || ctx.materialFloor?.(s.name)) skippedNames.add(s.name);
      else eligible.push(s);
    }
    if (category === 'weapon_gear') {
      eligible.sort((a, b) => meleeWeaponScore(b, reg) - meleeWeaponScore(a, reg) || a.name.localeCompare(b.name));
      const kept = eligible.slice(0, rule.keep);
      const excess = eligible.slice(rule.keep);
      const byName = new Map<string, number>();
      for (const s of excess) byName.set(s.name, (byName.get(s.name) ?? 0) + s.count);
      return { pick: exact ?? rule.pick, totalCount: stacks.reduce((n, s) => n + s.count, 0), keptCount: kept.reduce((n, s) => n + s.count, 0),
        surplus: excess.reduce((n, s) => n + s.count, 0), byName, skippedProtected: [...skippedNames] };
    }
    const totalEligible = eligible.reduce((n, s) => n + s.count, 0);
    let toRemove = Math.max(0, totalEligible - rule.keep);
    const byName = new Map<string, number>();
    for (const s of eligible) {
      if (toRemove <= 0) break;
      const take = Math.min(s.count, toRemove);
      byName.set(s.name, (byName.get(s.name) ?? 0) + take);
      toRemove -= take;
    }
    return { pick: exact ?? rule.pick, totalCount: stacks.reduce((n, s) => n + s.count, 0), keptCount: Math.min(totalEligible, rule.keep),
      surplus: [...byName.values()].reduce((n, c) => n + c, 0), byName, skippedProtected: [...skippedNames] };
  };
  if (call.dryRun) {
    const repairable = (call.target ?? 'inventory') === 'inventory'
      ? listBotRepairableDuplicates(bot).map(r => ({ item: r.itemName, damagedCount: r.damagedCount }))
      : [];
    return JSON.stringify({ schema: 'minecraft-inventory-organization/v1', dryRun: true,
      target: call.target ?? 'inventory', includeHotbar: call.includeHotbar ?? false, plan: inventoryOrganizationPlanView(preview),
      ...(call.repair || repairable.length ? { repairable } : {}),
      rules: rules.map(rule => {
        if (rule.category) {
          const s = summarizeCategoryRule(initial, rule);
          return { ...rule, categoryLabel: ITEM_CATEGORY_LABELS[rule.category], surplus: s.surplus,
            ...(s.skippedProtected.length ? { skippedProtected: s.skippedProtected } : {}) };
        }
        return { ...rule, surplus: Math.max(0, invCountIn(playerInvIn(bot, initial),
          itemPredOf(bot, rule.item!, rule.pick)) - keepFor(rule.item!,rule.keep)) };
      }), boundary: '只读计划，未点击、存放或丢弃；执行重新读取当前槽位。' });
  }

  const notes: string[] = [];
  // Rules are caller decisions, evaluated in order against fresh stock. The core has no junk whitelist.
  for (let ruleIndex = 0; ruleIndex < rules.length; ruleIndex++) {
    const rule = rules[ruleIndex];
    checkAbort(ctx);
    const win = activeWindow(bot); sameWindow(bot, win);
    if (rule.category) {
      const summary = summarizeCategoryRule(win, rule);
      const label = ITEM_CATEGORY_LABELS[rule.category] + (rule.pick ? '（筛选 ' + rule.pick + '）' : '');
      if (rule.pick && !summary.totalCount) {
        notes.push(label + ' 无匹配，未扩大到整类；精确指定物品请用 item 代替 category 和 pick');
        continue;
      }
      if (summary.skippedProtected.length) {
        notes.push(`${label}已跳过受保护物品：${summary.skippedProtected.join('、')}`);
      }
      if (summary.surplus === 0) {
        notes.push(`${label} 当前符合条件 ${summary.totalCount}，保留 ${rule.keep}；无需移出`);
        continue;
      }
      const entries = [...summary.byName.entries()].filter(([, moveCount]) => moveCount > 0);
      const transfers = entries.map(([itemName, moveCount]): Extract<SkillCall, { skill: 'stow' | 'toss' }> => rule.action === 'stow'
          ? {
            skill: 'stow', item: itemName, count: moveCount, ...(summary.pick ? { pick: summary.pick } : {}),
            ...(call.at ? { at: call.at } : {}), ...(call.into ? { into: call.into } : {}),
          }
          : { skill: 'toss', item: itemName, count: moveCount, ...(summary.pick ? { pick: summary.pick } : {}) });
      // Keep the parent's explicit open-window requirement through every rule.
      const stepList: SkillCall[] = [...transfers, call];
      const absorbed = new Map<number, { text: string; ok: boolean }>();
      for (let i = 0; i < entries.length; i++) {
        const [itemName] = entries[i]!;
        const prior = absorbed.get(i);
        if (prior?.ok) {
          notes.push(prior.text);
          continue;
        }
        checkAbort(ctx);
        const childCtx: SkillContext = {
          ...ctx,
          // Item counts belong to this transfer, not to the parent organization plan.
          recordDecision: undefined,
          holdWindow: undefined,
          batch: {
            index: i,
            steps: stepList,
            absorb: (stepIndex, text, ok) => { absorbed.set(stepIndex, { text, ok: ok !== false }); },
          },
        };
        try {
          const transfer = transfers[i];
          const text = transfer.skill === 'stow'
            ? await skillStow(bot, transfer, childCtx)
            : await (async () => {
              if (bot.currentWindow) { sameWindow(bot, bot.currentWindow); bot.closeWindow(bot.currentWindow); }
              return skillToss(bot, transfer, childCtx);
            })();
          notes.push(text);
        } catch (error) {
          ctx.diag?.write({ lane: 'skill', event: 'inventory-organize-partial', taskId: ctx.taskId,
            msg: '分类取舍步骤未完成，保留已发生的结果，不自动重复', data: { rule, itemName, notes, error: String(error) } });
          if (error instanceof SkillBlocked) throw new SkillBlocked(error.message, [...notes, ...error.scene], error.source, error.code, error.decision);
          throw error;
        }
      }
      continue;
    }
    const targetItem = rule.item!;
    const pred = itemPredOf(bot, targetItem, rule.pick), before = invCountIn(playerInvIn(bot, win), pred);
    const keep = keepFor(targetItem,rule.keep);
    const surplus = Math.max(0, before - keep);
    if (surplus === 0) { notes.push(`${targetItem} 当前 ${before}，保留 ${keep}；无需移出`); continue; }
    // Do not absorb future rules using stale counts: overlapping selectors have ordered semantics.
    // A retained open storage window is consumed by the next rule or the final arrangement phase.
    const steps: SkillCall[] = [{ skill: 'stow', item: targetItem, count: surplus }, call];
    const childCtx: SkillContext = { ...ctx, recordDecision: undefined, holdWindow: undefined,
      batch: { index: 0, steps, absorb: () => {} } };
    try {
      const text = rule.action === 'stow'
        ? await skillStow(bot, { skill: 'stow', item: targetItem, count: surplus, pick: rule.pick,
          ...(call.at ? { at: call.at } : {}), ...(call.into ? { into: call.into } : {}) }, childCtx)
        : await (async () => {
          if (bot.currentWindow) { sameWindow(bot, bot.currentWindow); bot.closeWindow(bot.currentWindow); }
          return skillToss(bot, { skill: 'toss', item: targetItem, count: surplus, pick: rule.pick }, childCtx);
        })();
      notes.push(text);
      const after = invCountIn(playerInvIn(bot, activeWindow(bot)), pred);
      const expected = Math.min(before, keep);
      if (after !== expected) throw new SkillBlocked(`${targetItem} 预期保留 ${expected}，实际 ${after}；取舍结果不符，后续动作未执行`);
    } catch (error) {
      ctx.diag?.write({ lane: 'skill', event: 'inventory-organize-partial', taskId: ctx.taskId,
        msg: '取舍步骤未完成，保留已发生的结果，不自动重复', data: { rule, notes, error: String(error) } });
      if (error instanceof SkillBlocked) throw new SkillBlocked(error.message, [...notes, ...error.scene], error.source, error.code, error.decision);
      throw error;
    }
  }
  const win = activeWindow(bot); sameWindow(bot, win);
  if (win.selectedItem) throw new SkillBlocked('取舍后光标仍持有物品，整理未继续', notes);
  if (call.repair) {
    const MAX_REPAIR_STEPS = 18;
    let repairs = 0;
    const repairedByName = new Map<string, number>();
    let repairStoppedReason: string | null = null;
    if (bot.currentWindow) { sameWindow(bot, bot.currentWindow); bot.closeWindow(bot.currentWindow); }
    for (let step = 0; step < MAX_REPAIR_STEPS; step++) {
      checkAbort(ctx);
      const candidates = listBotRepairableDuplicates(bot);
      if (candidates.length === 0) break;
      const cand = candidates[0]!;
      try {
        await skillCraft(
          bot,
          { skill: 'craft', grid: [[cand.itemName, cand.itemName]], count: 1 },
          { ...ctx, holdWindow: undefined, batch: undefined },
        );
        repairs++;
        repairedByName.set(cand.itemName, (repairedByName.get(cand.itemName) ?? 0) + 1);
      } catch (error) {
        if (error instanceof Aborted) throw error;
        if (isInventoryClickError(error) || (error instanceof SkillBlocked && error.code === 'inventory-click-sync')) {
          const partial = repairs > 0
            ? `已徒手 2×2 合并修复 ${repairs} 次（${[...repairedByName].map(([n, c]) => `${zhName(n)}×${c}`).join('、')}）`
            : '尚未完成合修';
          const scene = error instanceof SkillBlocked ? error.scene : [];
          throw new SkillBlocked((error as Error).message, [...notes, partial, ...scene], 'server', 'inventory-click-sync');
        }
        repairStoppedReason = error instanceof SkillBlocked ? error.message : String(error);
        break;
      }
    }
    if (repairs > 0) {
      notes.push(`徒手 2×2 合并修复 ${repairs} 次（${[...repairedByName].map(([n, c]) => `${zhName(n)}×${c}`).join('、')}）`);
    } else if (!repairStoppedReason) {
      notes.push('随身背包中无需要合修的受损普通重复工具');
    }
    if (repairStoppedReason) notes.push(`合修部分中断：${repairStoppedReason}`);
  }
  const postRepairWin = activeWindow(bot); sameWindow(bot, postRepairWin);
  if (postRepairWin.selectedItem) throw new SkillBlocked('合修后光标仍持有物品，整理未继续', notes);
  if (!arrange) {
    const next = ctx.batch?.steps[ctx.batch.index + 1];
    if (bot.currentWindow === postRepairWin && !consumesOpenWindow(next)) bot.closeWindow(postRepairWin);
    const result = '随身背包整理完成：仅执行指定取舍规则，未额外合堆或排序';
    ctx.diag?.write({ lane: 'skill', event: 'inventory-organize', taskId: ctx.taskId,
      msg: result, data: { target: 'inventory', rules: rules.length, merges: 0, swaps: 0, notes } });
    return [...notes, result].join('\n');
  }
  const range = rangeOf(postRepairWin, call), plan = planInventoryOrganization(cells(postRepairWin), range.start, range.end, call.sort !== false);
  const beforeTotals = inventoryOrganizationTotals(cells(postRepairWin));
  const untouched = cells(postRepairWin).map((stack, index) => index < range.start || index >= range.end ? organizationSlotState(stack) : null);
  let merges = 0, swaps = 0;
  if (bot.currentWindow === postRepairWin) ctx.holdWindow?.(postRepairWin);
  for (const move of plan.moves) {
    try { await performMove(bot, postRepairWin, move, ctx,
      (call.target ?? 'inventory') === 'inventory' && call.includeHotbar === true ? range : undefined); }
    catch (error) {
      const summary = `整理已确认合堆 ${merges} 次、换位 ${swaps} 次；剩余未执行，先核对槽位和光标`;
      ctx.diag?.write({ lane: 'skill', event: 'inventory-organize-partial', taskId: ctx.taskId,
        msg: summary, data: { merges, swaps, notes, error: String(error) } });
      if (isInventoryClickError(error)) throw new SkillBlocked((error as Error).message, [...notes, summary], 'server', 'inventory-click-sync');
      if (error instanceof SkillBlocked) throw new SkillBlocked(error.message, [...notes, summary, ...error.scene], error.source, error.code, error.decision);
      throw error;
    }
    if (move.kind === 'merge') merges++; else swaps++;
    if (inventoryOrganizationTotals(cells(win)) !== beforeTotals)
      throw new SkillBlocked('整理期间物品总量或数据发生额外变化，后续点击停止；先核对当前背包', notes, 'server');
    if (untouched.some((state, index) => state !== null && state !== organizationSlotState(cells(win)[index])))
      throw new SkillBlocked('整理范围以外的槽位发生变化，后续点击停止；先核对当前窗口', notes, 'server');
  }
  const afterFree = cells(postRepairWin).slice(range.start, range.end).filter(x => !x).length;
  const remainingRepairable = (call.target ?? 'inventory') === 'inventory' && !call.repair
    ? listBotRepairableDuplicates(bot)
    : [];
  const repairHint = remainingRepairable.length > 0
    ? `；包内有可徒手合修的受损重复工具：${remainingRepairable.map(r => `${zhName(r.itemName)}×${r.damagedCount}`).join('、')}（腾格可用 ${REPAIR_FOR_SPACE}，不重排）`
    : '';
  const result = `${(call.target ?? 'inventory') === 'inventory' ? '随身背包' : '当前容器'}整理完成：合堆 ${merges} 次、换位 ${swaps} 次，空格 ${plan.beforeFree}→${afterFree}；物品数据和总量已核对`
    + ((call.target ?? 'inventory') === 'inventory' && !call.includeHotbar ? '；快捷栏保持原位' : '')
    + repairHint;
  ctx.diag?.write({ lane: 'skill', event: 'inventory-organize', taskId: ctx.taskId,
    msg: result, data: { target: call.target ?? 'inventory', merges, swaps, beforeFree: plan.beforeFree, afterFree, rules: rules.length, notes } });
  const next = ctx.batch?.steps[ctx.batch.index + 1];
  if (bot.currentWindow === postRepairWin && !consumesOpenWindow(next)) bot.closeWindow(postRepairWin);
  return [...notes, result].join('\n');
}
