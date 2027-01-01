import { coldFoodInput } from './vanilla-food.ts';
/**
 * 容器与工作站的窗口:找到哪一个、开得稳、槽位怎么排、这一次看见了什么记进账本。
 *
 * 只管开窗与读写槽位,存什么取什么由技能族决定。
 */
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { type Cell } from './geometry.ts';
import { SkillBlocked, checkAbort, sleep, type SkillContext } from './skill-context.ts';
import { assertBlockVisibleForInteraction, blockedBlueprintExit, breakPermissionNote, canObserveCellFromFeet, digBlock, reachCell, tryAlternateEntryStaging } from './travel.ts';
import { firstBlockingBlock, interactionBlockVisible } from './perception-sight.ts';
import { LIQUIDS, PLACE_REACH, blockAtCell, cellText, dimensionOf, nearLavaAt } from './cell-facts.ts';
import { containerReadConfirmed } from './inventory-window-sync.ts';
import { readWorldIdentity } from './world-scope.ts';
import { goalStockSamples, personalDepositText } from './goal-materials.ts';
import { isProtectedBuiltBlock, structureProtectionEvidence } from './navigation-stewardship.ts';
import { isGravityBlock, isSpawnAnchorBlock } from './policy.ts';
import { isStorageBlock } from './storage-removal.ts';
import { equipToolFor } from './tools.ts';
import { zhName } from './names.ts';
import { moveExactSlot, playerInvIn, type InvPred } from './inventory.ts';
import { mealExcluded } from './auto-meal.ts';
import { readDurability, readEnchants, readPotionName, type EnchantRegistry, type ItemLike } from './item-facts.ts';
import { itemCustomName } from './item-display.ts';
import {
  CONTAINER_FIND, ChestBook, FURNACE_KINDS, chestBlockName, hasItem, hasRoom, type ChestRecord,
} from './chests.ts';
import { bodyInWater, type ItemStack } from './terrain.ts';
import { contentsText } from './receipt.ts';
import { selectionMenuTitle, viewOnlyWindow, VIEW_ONLY_NOTE } from './window-semantics.ts';
import { assertStorageWritable } from './inventory-click-sync.ts';
import { detectNestedContainerMenu, formatNestedContainerMenuHint } from './nested-container-menu.ts';
import { approachContainer } from './container-water-footing.ts';
import { canonicalStorageTargetKey, checkStorageTaskOpenRetry, hasScopedStorageWindows, openStorageWindow, storageOpenBackoff } from './storage-window.ts';


/** 三种磨损态的铁砧都认 */
export const ANVIL_BLOCKS = ['anvil', 'chipped_anvil', 'damaged_anvil'] as const;
/** 找工作方块的半径,与 smelt 找炉子一个量级 */
export const STATION_FIND_R = 16;
/** 放料/取货后等服务端回灌窗口槽位 */
export const WINDOW_SETTLE_MS = 600;

export interface StationWindow {
  id: number;
  type: string;
  slots: Array<{ name: string; type: number; count: number } | null>;
  inventoryStart: number;
  inventoryEnd: number;
}

export function findStationCell(bot: Bot, names: readonly string[]): Cell | null {
  const reg = bot.registry.blocksByName as unknown as Record<string, { id: number } | undefined>;
  const ids = names.map((n) => reg[n]?.id).filter((n): n is number => typeof n === 'number');
  if (ids.length === 0) return null;
  const found = bot.findBlocks({ matching: ids, maxDistance: STATION_FIND_R, count: 1 });
  return found.length > 0 ? { x: found[0].x, y: found[0].y, z: found[0].z } : null;
}

/** 走到 cell、开它的窗;那一格不是这种工作方块当场说清 */
export async function openStationWindow(
  bot: Bot, ctx: SkillContext, cell: Cell, blockNames: readonly string[], zhStation: string,
): Promise<{ win: StationWindow; blockName: string }> {
  await reachCell(bot, cell, ctx, { preserveTerrainWhenObstructed: true });
  checkAbort(ctx);
  const block = blockAtCell(bot, cell);
  if (!block) throw new SkillBlocked(`${cellText(cell)} 所在区块没加载`);
  if (!blockNames.includes(block.name)) {
    throw new SkillBlocked(`${cellText(cell)} 那一格是${zhName(block.name)},不是${zhStation}`);
  }
  const open = () => {
    assertBlockVisibleForInteraction(bot, cell, `打开${zhStation}`);
    return (bot as unknown as { openBlock(b: unknown): Promise<StationWindow> }).openBlock(block);
  };
  const expectedType = blockNames.some((name) => name.endsWith('anvil')) ? 'anvil' : 'grindstone';
  const matches = (win: StationWindow) => String(win.type).replace(/^minecraft:/, '') === expectedType;
  let win = await openWindowGuarded(bot, ctx, open);
  if (!matches(win)) {
    ctx.diag?.write({ lane: 'skill', event: 'station-window-mismatch', incident: true,
      msg: `打开${zhStation}却收到${win.type}窗口，关闭后重开一次`,
      data: { expectedType, actualType: String(win.type), windowId: win.id } });
    bot.closeWindow(win as Parameters<Bot['closeWindow']>[0]);
    await sleep(300);
    checkAbort(ctx);
    win = await open();
    if (!matches(win)) {
      bot.closeWindow(win as Parameters<Bot['closeWindow']>[0]);
      throw new SkillBlocked(`打开${zhStation}却连续收到${win.type}窗口；已关闭错窗，没有移动物品。等服务端窗口同步后再试`, [], 'server');
    }
  }
  return { win, blockName: block.name };
}

/**
 * 把包里符合判据的一件挪进窗口的某个格。
 *
 * 找料照**开着的那扇窗**自己的账读(见 playerInvIn),槽位号也只在那扇窗里成立。
 * 一格一件的按槽位挪(见 moveExactSlot):`transfer` 按类型找槽,同 id 的几件在它
 * 眼里没有分别,点名挑的那一件就白挑了。
 */
export async function putIntoStation(
  bot: Bot, win: StationWindow, pred: InvPred, destSlot: number, asked: string,
): Promise<void> {
  const occupying = win.slots[destSlot];
  if (occupying) {
    throw new SkillBlocked(`工作站输入格 ${destSlot + 1} 已有${itemCustomName(occupying) ?? zhName(occupying.name)}，不能再放${asked}；先关窗等物品回包并核对窗口，不要为此丢背包物品`, [], 'server');
  }
  const item = playerInvIn(bot, win).items().find((i) => pred(i.name, i));
  if (!item) throw new SkillBlocked(`包里没有${asked}`);
  try {
    if (item.count === 1) {
      await moveExactSlot(bot, item.slot, destSlot);
      return;
    }
    await (bot as unknown as { transfer(o: Record<string, unknown>): Promise<void> }).transfer({
      window: win, itemType: item.type, metadata: null, count: 1,
      sourceStart: win.inventoryStart, sourceEnd: win.inventoryEnd,
      destStart: destSlot, destEnd: destSlot + 1,
    });
  } catch (err) {
    const message = (err as Error).message;
    if (!/destination full|invalid operation/i.test(message)) throw err;
    const now = win.slots[destSlot];
    throw new SkillBlocked(
      `工作站输入格 ${destSlot + 1} 放不进${asked}`
      + (now ? `，格里现在是${itemCustomName(now) ?? zhName(now.name)}` : '，窗口槽位状态可能还没同步')
      + '；这不是背包空位的判据，不要丢物品腾格。先关窗等服务端回灌再核对',
      [], 'server',
    );
  }
}

/** 一件东西的读数:耐久 + 附魔,回执格式统一 */
export function stationItemFacts(bot: Bot, item: { name: string } | null): string {
  if (!item) return '';
  const parts: string[] = [];
  const dur = readDurability(item as never);
  if (dur) parts.push(`耐久 ${dur.left}/${dur.max}`);
  const ench = readEnchants(item as never, bot.registry as never);
  parts.push(ench.length > 0 ? `附魔 ${ench.map((e) => `${e.name}${e.level}`).join('、')}` : '没有附魔');
  return parts.join(',');
}

export function findContainers(bot: Bot, range: number): Array<{ x: number; y: number; z: number; name: string; d: number }> {
  const registry = bot.registry?.blocksByName as Record<string, { id: number } | undefined> | undefined;
  if (!registry || !bot.entity?.position || typeof bot.findBlocks !== 'function' || typeof bot.blockAt !== 'function') return [];
  const ids = CONTAINER_FIND
    .map((n) => registry[n]?.id)
    .filter((id): id is number => id !== undefined);
  if (ids.length === 0) return [];
  const me = bot.entity.position;
  const found = bot.findBlocks({ matching: ids, maxDistance: range, count: 16 });
  const out: Array<{ x: number; y: number; z: number; name: string; d: number }> = [];
  for (const p of found) {
    const b = bot.blockAt(p);
    if (!b) continue;
    out.push({ x: p.x, y: p.y, z: p.z, name: b.name, d: p.distanceTo(me) });
  }
  out.sort((a, b) => a.d - b.d);
  return out;
}

/**
 * 报告本维度账本中最近箱子的上次观测位置与取整直线距离；没有则返回 null。
 * 不跨维度比较坐标，也不决定走过去或放新箱子。
 */
export function knownChestNote(bot: Bot, chests: ChestBook | undefined): string | null {
  const me = bot.entity.position;
  let best: { rec: ChestRecord; d: number } | null = null;
  for (const rec of chests?.chestsIn(dimensionOf(bot)) ?? []) {
    const d = Math.hypot(rec.x - me.x, rec.y - me.y, rec.z - me.z);
    if (!best || d < best.d) best = { rec, d };
  }
  if (!best) return null;
  const r = best.rec;
  const origin = r.placedAt !== undefined ? '你放的' : '你开过的';
  // The ledger is a previous observation, not a live block lookup. Retain it
  // when the block changes, but show the contradiction before suggesting travel.
  const live = typeof bot.blockAt === 'function' ? blockAtCell(bot, r) : null;
  const clock = new Date(r.observedAt ?? NaN);
  const observed = Number.isFinite(clock.getTime()) ? clock.toISOString() : '时间未知';
  const current = !live ? '该格当前未加载，现状未知'
    : CONTAINER_FIND.includes(live.name) ? `该格现读为${zhName(live.name)}，内容仍须开窗核验`
      : `该格现读为${zhName(live.name)}，不是容器，不能沿用旧箱位置与库存`;
  return `;账上本维度最近的是${origin}${zhName(chestBlockName(r))}`
    + ` (${r.x}, ${r.y}, ${r.z}),直线 ${Math.round(best.d)} 格(历史观测 ${observed})；${current}`;
}

/** 附近一个容器都扫不到:两处(stow / take)共用同一句措辞与同一段账本补注 */
export function noContainerNearby(bot: Bot, ctx: SkillContext, carried = ''): SkillBlocked {
  if (!bot.registry?.blocksByName || !bot.entity?.position
    || typeof bot.findBlocks !== 'function' || typeof bot.blockAt !== 'function') {
    return new SkillBlocked(`${carried}当前已加载方块中的容器未能扫描，附近是否有储物点还需确认${bot.entity?.position ? knownChestNote(bot, ctx.chests) ?? '' : ''}`);
  }
  return new SkillBlocked(`${carried}当前已加载方块中，32 格内未找到可识别的容器；未加载区域与插件虚拟仓储未由此查询确认${knownChestNote(bot, ctx.chests) ?? ''}`,
    [], 'local', 'no-loaded-container');
}

/**
 * 箱内容按「名字 + 附魔」并栈,与背包同一条线(原版里带不同附魔的同名物品不能堆叠)。
 * 只按名字并,五本各不相同的附魔书会念成「附魔书×5」:数量读得到,哪一本在里面读不到,
 * 于是也点不了名(见 item-pick)。
 */
export function containerStacks(win: {
  title?: unknown;
  containerItems?: () => Array<ItemLike & { count: number }>;
  slots?: Array<(ItemLike & { count: number }) | null>;
  inventoryStart?: number;
}, registry?: EnchantRegistry | null, bot?: Bot): { items: ItemStack[]; usedSlots: number; slots: number } {
  const raw = typeof win.containerItems === 'function'
    ? win.containerItems()
    : (win.slots ?? []).slice(0, win.inventoryStart ?? 27).filter((s): s is ItemLike & { count: number } => s != null);
  const merged = new Map<string, ItemStack>();
  for (const it of raw) {
    const ench = readEnchants(it as never, registry as never);
    const potion = readPotionName(it as never);
    const displayName = itemCustomName(it);
    const durability = readDurability(it);
    // Classify native stacks before the inventory book drops custom components.
    const excluded = !!bot && mealExcluded(bot, it);
    const key = JSON.stringify([it.name, displayName, ench, potion, durability, excluded]);
    const cur = merged.get(key);
    if (cur) cur.count += it.count;
    else {
      merged.set(key, {
        name: it.name, count: it.count, ...(excluded ? { mealExcluded: true as const } : {}),
        ...(displayName ? { displayName } : {}), ...(durability ? { durability } : {}),
        ...(ench.length > 0 ? { enchantments: ench } : {}), ...(potion ? { potion } : {}),
      });
    }
  }
  return {
    items: [...merged.values()],
    usedSlots: raw.length,
    slots: win.inventoryStart ?? 27,
  };
}

// A window id can be reused after close. Only a real block opening binds this window object.
const observedWindows = new WeakMap<object, {
  book: ChestBook; body: Bot; scope: string; dimension: string; at: Cell; kind: string;
}>();
function currentStorageBinding(bot: Bot, win: Parameters<typeof containerStacks>[0]) {
  const binding = observedWindows.get(win);
  if (!binding || viewOnlyWindow(win.title) || bot !== binding.body || bot.currentWindow !== win || dimensionOf(bot) !== binding.dimension
    || binding.scope !== containerKey(bot, binding.at)) return;
  return binding;
}

/** Only a bound physical container may update the chest book. A reused menu
 * number, an arbitrary GUI or a same-type respawn is not such evidence. */
export function isObservedStorageWindow(bot: Bot, win: NonNullable<Bot['currentWindow']>): boolean {
  if (!observedWindows.has(win)) return false;
  if (!currentStorageBinding(bot, win))
    throw new SkillBlocked('储物窗口已失效，未点击，请重新打开确认', [], 'local', 'container-window-changed');
  return true;
}

export function refreshObservedWindow(bot:Bot,win:Parameters<typeof containerStacks>[0]) {
  const binding = currentStorageBinding(bot, win);
  if (!binding || !bot.currentWindow || !containerReadConfirmed(bot, bot.currentWindow)) return;
  const contents=containerStacks(win, bot.registry as never, bot);
  binding.book.remember(binding.dimension,binding.at,contents.items,contents.usedSlots,contents.slots,binding.kind);
  return binding;
}

export function rememberChest(
  ctx: SkillContext,
  bot: Bot,
  pos: { x: number; y: number; z: number },
  win: Parameters<typeof containerStacks>[0],
): { items: ItemStack[]; usedSlots: number; slots: number } {
  const snap = containerStacks(win, bot.registry as never, bot);
  if (viewOnlyWindow(win.title)) {
    rememberNonStorageMenu(bot, pos, true);
    return snap;
  }
  clearStorageMenu(bot, pos);
  const route = storageObservations.get(bot)?.get(containerKey(bot, pos));
  if (route) {
    route.access = undefined;
    route.routeFail = undefined;
    // A later window observation supersedes an earlier no-room refusal. Keep
    // protection and other server refusals until a successful write confirms them.
    if (route.write && snap.usedSlots < snap.slots) {
      for (const [item, failure] of route.write) {
        if (/没空位|已满|full/i.test(failure.why)) route.write.delete(item);
      }
    }
  }
  const kind=bot.blockAt?.(new Vec3(pos.x,pos.y,pos.z))?.name;
  ctx.chests?.remember(dimensionOf(bot), pos, snap.items, snap.usedSlots, snap.slots,kind);
  if(ctx.chests && kind && CONTAINER_FIND.includes(kind)) observedWindows.set(win, {
    book: ctx.chests, body: bot, scope: containerKey(bot, pos), dimension: dimensionOf(bot),
    at: { x: pos.x, y: pos.y, z: pos.z }, kind,
  });
  return snap;
}

/**
 * 原版烧一件的耗时:熔炉 200 刻(10 秒);高炉与烟熏炉减半(100 刻)。
 * 这是确定性数值,所以熔炉的到期**可以**估;作物不行(随机刻),别把这条挪去作物。
 */
export function smeltPerItemMs(blockName: string): number {
  return blockName === 'furnace' ? 10_000 : 5_000;
}

/** 熔炉/高炉/烟熏炉窗口属性:0=剩余燃刻,1=单份燃料总刻,2=当前烧炼刻,3=单件烧炼总刻 */
export const FURNACE_PROP_FUEL = 0;
export const FURNACE_PROP_TOTAL_FUEL = 1;
export const FURNACE_PROP_PROGRESS = 2;
export const FURNACE_PROP_TOTAL_PROGRESS = 3;

/**
 * 读取熔炉的炉火与烧炼进度比例。
 * 原版冷炉点火时常按 property 0→1、2→3 的顺序推包；Mineflayer 在 0/2 先到时会把
 * fuel/progress 算成 0 且不随 1/3 更新，且可能漏掉开窗瞬间的首批属性包。
 * 优先使用连接级 trackWindowProps 记录的原生属性包，缺失时再回退到窗口对象字段。
 */
export function furnaceReadings(
  bot: Bot | undefined,
  win: unknown,
  blockName: string,
): { fuel: number; progress: number; fuelTicks: number | null; progressTicks: number | null } {
  const w = win as { id?: number; fuel?: number | null; progress?: number | null };
  const fuelTicks = bot ? windowProp(bot, w, FURNACE_PROP_FUEL) : null;
  const totalFuelTicks = bot ? windowProp(bot, w, FURNACE_PROP_TOTAL_FUEL) : null;
  const progressTicks = bot ? windowProp(bot, w, FURNACE_PROP_PROGRESS) : null;
  const totalProgressTicks = bot ? windowProp(bot, w, FURNACE_PROP_TOTAL_PROGRESS) : null;
  const fallbackFuel = typeof w.fuel === 'number' && Number.isFinite(w.fuel) && w.fuel > 0 ? w.fuel : 0;
  const fallbackProgress = typeof w.progress === 'number' && Number.isFinite(w.progress) && w.progress > 0 ? w.progress : 0;
  const fuel = fuelTicks !== null
    ? (fuelTicks > 0 ? (totalFuelTicks && totalFuelTicks > 0 ? Math.min(1, fuelTicks / totalFuelTicks) : 1) : 0)
    : fallbackFuel;
  const defaultTotalProgress = smeltPerItemMs(blockName) / 50;
  const progress = progressTicks !== null
    ? (progressTicks > 0
      ? Math.min(1, progressTicks / (totalProgressTicks && totalProgressTicks > 0 ? totalProgressTicks : defaultTotalProgress))
      : 0)
    : fallbackProgress;
  return { fuel, progress, fuelTicks, progressTicks };
}

/** Derive the next single unit from a measured batch estimate. Never use the
 * whole batch duration to suppress a read, even with many inputs remaining. */
export function nextFurnaceOutputWaitMs(block: string, count: number, doneAt: number | null, now: number): number {
  if (doneAt === null || !Number.isSafeInteger(count) || count < 1) return 0;
  const per = smeltPerItemMs(block);
  const remaining = doneAt - now - per * (count - 1);
  return remaining > 0 && remaining <= per ? remaining : 0;
}

/** 槽位有料不能证明正在烧炼;估时需要炉火和进度读数同时确认。 */
export function furnaceDoneAt(
  win: unknown,
  input: ItemStack | null,
  blockName: string,
  now: number,
  bot?: Bot,
): number | null {
  const { fuel, progress } = furnaceReadings(bot, win, blockName);
  return input && fuel > 0 && progress > 0
    ? now + (input.count - progress) * smeltPerItemMs(blockName)
    : null;
}

/** 窗口 slots 里的一格转成账本的 ItemStack;空格与读不出都算 null */
export function slotStack(win: unknown, i: number): ItemStack | null {
  const slots = (win as { slots?: Array<{ name?: string; count?: number } | null> }).slots;
  const s = slots?.[i];
  return s && typeof s.name === 'string' && typeof s.count === 'number'
    ? containerStacks({ containerItems: () => [s as ItemLike & { count: number }] }).items[0] ?? null
    : null;
}

/**
 * 窗口属性(craft_progress_bar)按窗口号记最后一次的值。原版在开窗后紧跟着推送,
 * 技能拿到窗口时往往已经推完,临时挂监听会漏,所以一条连接挂一次常驻的。
 * 同号窗口重开(open_window)时清掉旧值。
 */
const windowProps = new WeakMap<object, Map<number, Map<number, number>>>();

export function trackWindowProps(bot: Bot): void {
  const byWindow = new Map<number, Map<number, number>>();
  windowProps.set(bot, byWindow);
  const client = (bot as unknown as { _client: { on(n: string, f: (p: Record<string, number>) => void): void } })._client;
  client.on('open_window', (p) => { byWindow.delete(p.windowId); });
  client.on('craft_progress_bar', (p) => {
    let props = byWindow.get(p.windowId);
    if (!props) byWindow.set(p.windowId, props = new Map());
    props.set(p.property, p.value);
  });
}

/** 这扇窗口某条属性最后收到的值;没收到过返回 null */
export function windowProp(bot: Bot, win: { id?: number }, property: number): number | null {
  if (win.id === undefined) return null;
  return windowProps.get(bot)?.get(win.id)?.get(property) ?? null;
}

/** 酿造台窗口属性:0 = 剩余酿造刻(400 起倒数,0 = 没在酿),1 = 剩余燃料轮数(0–20) */
export const BREW_PROP_TIME = 0;
export const BREW_PROP_FUEL = 1;
/** 酿造台的窗口槽位(原版固定):0-2 三个瓶位,3 材料位,4 燃料位 */
export const BREW_BOTTLE_SLOTS = [0, 1, 2] as const;
export const BREW_INPUT_SLOT = 3;
export const BREW_FUEL_SLOT = 4;

/** 一件药水念成「药水(水瓶)×1」;不是药水就只有名字和数量 */
export function potionText(stack: ItemLike & { count: number } | null): string {
  if (!stack) return '空';
  const potion = readPotionName(stack as never);
  return `${itemCustomName(stack) ?? zhName(stack.name)}${potion === null ? '' : `(${potion})`}×${stack.count}`;
}

/** 酿造台现在的样子:三个瓶位、材料、燃料轮数、在不在酿;右键看台与 brew 回执共用 */
export function brewStandText(
  bot: Bot, win: { id?: number; slots: Array<{ name: string; count: number } | null> },
): string {
  const bottles = BREW_BOTTLE_SLOTS.map((s) => win.slots[s] ?? null).filter((s) => s !== null);
  const fuelLeft = windowProp(bot, win, BREW_PROP_FUEL);
  const brewTicks = windowProp(bot, win, BREW_PROP_TIME);
  const fuelSlot = win.slots[BREW_FUEL_SLOT];
  const fuel = `燃料${fuelLeft === null ? '读数没收到' : `还能烧 ${fuelLeft}/20 轮`}`
    + (fuelSlot ? `(燃料位另有${itemCustomName(fuelSlot) ?? zhName(fuelSlot.name)}×${fuelSlot.count})` : '(燃料位空)');
  const brewing = brewTicks === null
    ? '酿造进度读数没收到'
    : brewTicks > 0 ? `正在酿,还剩约 ${Math.ceil(brewTicks / 20)} 秒` : '没在酿';
  const input = win.slots[BREW_INPUT_SLOT] ?? null;
  return `瓶位${bottles.length > 0 ? bottles.map((s) => potionText(s)).join('、') : '空'},`
    + `材料位${input ? potionText(input) : '空'},${fuel},${brewing}`;
}

/**
 * 右键开出来的窗口在关窗前记进容器账本,回执带上看见了什么。
 * 箱子族整窗记;炉子族记三槽位,有炉火和进度读数才估到期。不是容器就什么都不做。
 */
export function rememberWindow(
  bot: Bot,
  ctx: SkillContext,
  cell: Cell,
  blockName: string,
  win: NonNullable<Bot['currentWindow']>,
  disposition?: 'closing' | 'handoff',
): string {
  if (viewOnlyWindow(win.title)) {
    if (CONTAINER_FIND.includes(blockName)) rememberNonStorageMenu(bot, cell, true);
    const shown = containerStacks(win, bot.registry as never).items;
    return '。' + VIEW_ONLY_NOTE + (shown.length ? '展示内容 ' + contentsText(shown.slice(0, 6), true).slice(0, 200) : '');
  }
  const menu = selectionMenuTitle(win.title, win);
  if (menu) {
    if (CONTAINER_FIND.includes(blockName)) rememberNonStorageMenu(bot, cell);
    return `。打开的是${menu}选择菜单，不能当储物箱存东西`;
  }
  if (CONTAINER_FIND.includes(blockName)) {
    const nested = detectNestedContainerMenu(win);
    if (nested) {
      rememberNonStorageMenu(bot, cell);
      const snap = containerStacks(win as Parameters<typeof containerStacks>[0], bot.registry as never);
      return `。箱里:${contentsText(snap.items)}。${formatNestedContainerMenuHint(nested, cell)}`;
    }
    const snap = rememberChest(ctx, bot, cell, win as Parameters<typeof containerStacks>[0]);
    // Say how this window was consumed before a long list can hide it.
    // Only real storage gets this hint. Selection and nested menus are separate.
    const hint = disposition === 'closing'
      ? '。本次只读后自动关窗，勿抢点菜单。取存直接用 take 或 stow，at:['+cell.x+','+cell.y+','+cell.z+']'
      : '';
    return hint+`。箱里:${contentsText(snap.items, true)}`;
  }
  if (FURNACE_KINDS.has(blockName)) {
    const state = { input: slotStack(win, 0), fuel: slotStack(win, 1), output: slotStack(win, 2) };
    const now = Date.now();
    const expected = furnaceDoneAt(win, state.input, blockName, now, bot);
    ctx.chests?.rememberFurnace(dimensionOf(bot), cell, blockName, state, now, expected);
    const slot = (s: ItemStack | null): string => (s ? `${s.displayName ?? zhName(s.name)}×${s.count}` : '空');
    const slots = `。炉里:输入${slot(state.input)},燃料${slot(state.fuel)},输出${slot(state.output)}。`;
    const readings = furnaceReadings(bot, win, blockName);
    if (state.input && readings.progress > 0) {
      return slots+'烧炼进度读数 '+Math.round(readings.progress*100)+'%，核对炉火和输出再取，不要重复投料。';
    }
    const recipe = !state.output && !(readings.fuel > 0) && coldFoodInput(state.input,cell);
    if (recipe) return slots+'未确认火候或进度。'+recipe;
    return slots + `装料点火用 smelt 的 input、fuel 和 at:[${cell.x},${cell.y},${cell.z}]；`
      + '手持材料右键是打开窗口，不是写入输入槽或燃料槽。'
      + `取货用 take 的 at:[${cell.x},${cell.y},${cell.z}]。烧炼是否启动以炉火与进度读数为准，产物以输出槽为准`;
  }
  if (blockName === 'brewing_stand') return `。台里:${brewStandText(bot, win as never)}`;
  return '';
}

export function orderForStow(
  found: Array<{ x: number; y: number; z: number; name: string; d: number }>,
  ctx: SkillContext,
  bot: Bot,
  item: string,
): typeof found {
  const dim = dimensionOf(bot);
  const nearWithRoom: typeof found = [];
  const nearUnseen: typeof found = [];
  const farWithRoom: typeof found = [];
  const farUnseen: typeof found = [];
  const full: typeof found = [];
  const recentFailures: typeof found = [];
  // 堆叠上限是物品自带的属性(原版:大多 64,鸡蛋/雪球 16,工具/桶 1),registry 里就有
  const stackMax = (bot.registry.itemsByName as Record<string, { stackSize?: number } | undefined>)
    ?.[item]?.stackSize ?? 64;
  for (const s of found) {
    if (storageOpenBackoff(bot, s) || readOnlyObserved(bot, s, STORAGE_ACCESS_RETRY_MS)) continue;
    if (chestLidBlocker(bot, s)) { recentFailures.push(s); continue; }
    if (storageHistoryNote(bot, s, item)) { recentFailures.push(s); continue; }
    const rec = ctx.chests?.get(dim, s);
    if (rec && !hasRoom(rec, item, stackMax, bot?.registry)) full.push(s);
    else if (s.d <= 8) (rec ? nearWithRoom : nearUnseen).push(s);
    else (rec ? farWithRoom : farUnseen).push(s);
  }
  return uniqueStorage(bot, [...nearWithRoom, ...nearUnseen, ...farWithRoom, ...farUnseen, ...full, ...recentFailures]);
}

function uniqueStorage<T extends { x: number; y: number; z: number }>(bot: Bot, targets: T[]): T[] {
  const seen = new Set<string>();
  return targets.filter(target => {
    const key = canonicalStorageTargetKey(bot, target);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

interface StorageObservation {
  menu?: { name: string | null; stateId: number | null; viewOnlyAt?: number };
  access?: { from: { x: number; y: number; z: number }; atMs: number; why: string };
  routeFail?: { atMs: number; why: string };
  write?: Map<string, { atMs: number; why: string }>;
}

/** Access failure is local to the failed stand position; another approach may work. */
export const STORAGE_ACCESS_RETRY_MS = 120_000;
export const STORAGE_ACCESS_RETRY_DISTANCE = 8;
export const AUTO_CONTAINER_OPEN_LIMIT = 3;
const storageObservations = new WeakMap<Bot, Map<string, StorageObservation>>();

function containerKey(bot: Bot, spot: { x: number; y: number; z: number }): string {
  const world = readWorldIdentity(bot);
  return JSON.stringify([world.key ?? dimensionOf(bot),world.revision,spot.x,spot.y,spot.z]);
}

function storageRecord(bot: Bot, spot: { x: number; y: number; z: number }): StorageObservation {
  let map = storageObservations.get(bot);
  if (!map) {
    map = new Map();
    storageObservations.set(bot, map);
  }
  const key = containerKey(bot, spot);
  let rec = map.get(key);
  if (!rec) {
    rec = {};
    if (map.size >= 512) map.delete(map.keys().next().value!);
    map.set(key, rec);
  }
  return rec;
}

function blockIdentity(bot: Bot, spot: { x: number; y: number; z: number }): { name: string | null; stateId: number | null } {
  const block = bot.blockAt?.(new Vec3(spot.x, spot.y, spot.z));
  return { name: block?.name ?? null, stateId: block?.stateId ?? null };
}

function currentMenu(bot: Bot, spot: Cell, rec: StorageObservation) {
  if (rec.menu) {
    const current = blockIdentity(bot, spot);
    if ((rec.menu.name && current.name && rec.menu.name !== current.name)
      || (rec.menu.stateId !== null && current.stateId !== null && rec.menu.stateId !== current.stateId)) {
      rec.menu = undefined;
    }
  }
  return rec.menu;
}

// Only a short retry delay. Expiry permits a new opening, not reuse of a
// superseded stock count. An ordinary re-open clears the negative observation.
export function readOnlyObserved(bot: Bot, spot: Cell, maxAge = Infinity): boolean {
  const map = storageObservations.get(bot);
  if (!map) return false;
  const rec = map.get(containerKey(bot, spot));
  if (!rec || rec.menu?.viewOnlyAt === undefined) return false;
  const since = currentMenu(bot, spot, rec)?.viewOnlyAt;
  return since !== undefined && Date.now() - since < maxAge;
}

export function availableStorageRecord(bot: Bot, rec: ChestRecord): boolean {
  return !readOnlyObserved(bot, rec) && (!rec.partner || !readOnlyObserved(bot, rec.partner));
}

export function storageHistoryNote(bot: Bot, spot: { x: number; y: number; z: number }, item?: string): string | null {
  const rec = storageObservations.get(bot)?.get(containerKey(bot, spot));
  if (!rec) return null;
  const menu = currentMenu(bot, spot, rec);
  if (menu) return menu.viewOnlyAt !== undefined ? '上次窗口标明仅查看' : '上次打开的是选择菜单';
  if (rec.access) {
    const pos = bot.entity.position;
    const moved = Math.hypot(pos.x - rec.access.from.x, pos.y - rec.access.from.y, pos.z - rec.access.from.z);
    if (Date.now() - rec.access.atMs < STORAGE_ACCESS_RETRY_MS && moved < STORAGE_ACCESS_RETRY_DISTANCE) {
      return `从当前站位上次没走到:${rec.access.why}`;
    }
    rec.access = undefined;
  }
  if (item) {
    const write = rec.write?.get(item);
    if (write && Date.now() - write.atMs < STORAGE_ACCESS_RETRY_MS) return `上次存${zhName(item)}被拒绝:${write.why}`;
    if (write) rec.write?.delete(item);
  }
  return null;
}

/** 直达一口刚刚寻路失败的箱子同样会重走失败路线；短暂冷却后再试。 */
export function recentStorageRouteFailure(bot: Bot, spot: { x: number; y: number; z: number }): string | null {
  const access = storageObservations.get(bot)?.get(containerKey(bot, spot))?.routeFail;
  if (!access || Date.now() - access.atMs >= STORAGE_ACCESS_RETRY_MS) return null;
  if (bot.entity.position.distanceTo(new Vec3(spot.x, spot.y, spot.z)) <= 4) return null;
  return access.why;
}

export function rememberNonStorageMenu(bot: Bot, spot: Cell, viewOnly = false): void {
  const rec = storageRecord(bot, spot);
  rec.menu = { ...blockIdentity(bot, spot), ...(viewOnly ? { viewOnlyAt:Date.now() } : {}) };
  rec.access = undefined;
}

export function clearStorageMenu(bot: Bot, spot: { x: number; y: number; z: number }): void {
  const rec = storageObservations.get(bot)?.get(containerKey(bot, spot));
  if (rec) rec.menu = undefined;
}

export function rememberStorageAccessFailure(bot: Bot, spot: { x: number; y: number; z: number }, why: string): void {
  const pos = bot.entity.position;
  const record = storageRecord(bot, spot);
  record.access = { from: { x: pos.x, y: pos.y, z: pos.z }, atMs: Date.now(), why: why.slice(0, 180) };
  record.routeFail = { atMs: Date.now(), why: why.slice(0, 180) };
}

export function rememberStorageWriteFailure(bot: Bot, spot: { x: number; y: number; z: number }, item: string, why: string): void {
  const rec = storageRecord(bot, spot);
  rec.write ??= new Map();
  rec.write.set(item, { atMs: Date.now(), why: why.slice(0, 180) });
}

export function clearStorageWriteFailure(bot: Bot, spot: { x: number; y: number; z: number }, item: string): void {
  storageObservations.get(bot)?.get(containerKey(bot, spot))?.write?.delete(item);
}

// A completed, empty selector is stronger evidence than an old chest note.
// Key by the actual immutable window reading: any new observation (even in
// the same millisecond) replaces the record and immediately allows a retry.
const emptyTakeReads = new WeakMap<Bot, WeakMap<ChestRecord, {item:string; scope:string; at:number; until:number}>>();
export function rememberTakeMiss(bot:Bot, book:ChestBook|undefined, cell:Cell, item:string, now=Date.now()):void {
  const row = book?.get?.(dimensionOf(bot),cell);
  if (!row?.observedAt || !bot.registry?.itemsByName?.[item] || hasItem(row,item,bot.registry)
    || now < row.observedAt || now-row.observedAt > 5_000) return;
  let until: number;
  if (row.furnace) {
    // Only an actual failed withdrawal at this reading starts the wait. A
    // load reminder for the whole stack is not evidence the output is empty.
    const {input,output,expectedDoneAt} = row.furnace;
    if (row.observedAt !== now || !row.name || !FURNACE_KINDS.has(row.name)
      || !input || output || expectedDoneAt === null) return;
    const wait = nextFurnaceOutputWaitMs(row.name, input.count, expectedDoneAt, now);
    if (!wait) return;
    until = now + wait;
  } else {
    if (row.slots !== 27 && row.slots !== 54) return;
    until = now + 90_000;
  }
  let reads = emptyTakeReads.get(bot);
  if (!reads) { reads = new WeakMap(); emptyTakeReads.set(bot,reads); }
  reads.set(row,{item,scope:containerKey(bot,row),at:now,until});
}

export function takeMissRemaining(bot:Bot, row:ChestRecord | undefined, item:string, now=Date.now()):number {
  const miss = row && emptyTakeReads.get(bot)?.get(row);
  if (!row || !miss || miss.item !== item || miss.scope !== containerKey(bot,row)
    || now < miss.at || hasItem(row,item,bot.registry)) return 0;
  return Math.max(0,miss.until - now);
}

/** Give the agent a concrete alternative, not a dump of unrelated slots.
 * Only confirmed personal stock is suggested for retrieval. */
export function takeShortageText(bot: Bot, book: ChestBook | undefined, item: string, now=Date.now()): string {
  if (!book || !bot.registry?.itemsByName?.[item]) return '';
  const seen = goalStockSamples(book.uniqueChestsIn(dimensionOf(bot)).filter(c => availableStorageRecord(bot,c)),[],now)
    .filter(s=>s.item===item).sort((a,b)=>b.checkedAt-a.checkedAt)[0];
  if (seen) return '本人'+seen.source+'上次有 '+item+'×'+seen.count+'，核实再取。';
  // This optional live read is a lead only. Never turn a server-side store
  // into a coordinate, issue commands or credit the item to the bag.
  try {
    const other = book.otherStorage?.(item,dimensionOf(bot),now);
    if (other && other.item === item && !other.at && Number.isSafeInteger(other.count) && other.count > 0
        && other.checkedAt <= now && now - other.checkedAt < 60_000 && typeof other.source==='string'
        && other.source.trim() && other.source.length<=160 && !/[\u0000-\u001f\u007f]/u.test(other.source)) {
      return '另有独立仓储记录 '+item+'×'+other.count+'（'+other.source+'）。与此处实体箱分开，未取出，取后按随身增量核实。';
    }
  } catch { /* An unavailable optional store must not replace the physical failure. */ }
  // A recent personal deposit in shared storage is a clue only. It never
  // offsets a shortage or authorizes automatic retrieval.
  const hint = book.depositHint?.(item, dimensionOf(bot));
  return hint && !readOnlyObserved(bot, {x:hint.at[0],y:hint.at[1],z:hint.at[2]}) ? personalDepositText([hint]) : '暂无已确认存货的本人实体箱，其他仓储另查。';
}

export function orderForTake(
  found: Array<{ x: number; y: number; z: number; name: string; d: number }>,
  ctx: SkillContext,
  bot: Bot,
  item: string,
): typeof found {
  const dim = dimensionOf(bot);
  const nearbyStocked: typeof found = [];
  const nearbyUnseen: typeof found = [];
  const fartherStocked: typeof found = [];
  const fartherUnseen: typeof found = [];
  const knownEmpty: typeof found = [];
  const recentFailures: typeof found = [];
  for (const s of found) {
    if (storageOpenBackoff(bot, s) || readOnlyObserved(bot, s, STORAGE_ACCESS_RETRY_MS)) continue;
    const rec = ctx.chests?.latestContents?.(dim, s) ?? ctx.chests?.get(dim, s);
    if (takeMissRemaining(bot,rec,item)) continue;
    if (chestLidBlocker(bot, s)) { recentFailures.push(s); continue; }
    if (storageHistoryNote(bot, s)) { recentFailures.push(s); continue; }
    if (rec && hasItem(rec, item, bot?.registry)) {
      const fresh = rec.observedAt && rec.observedAt <= Date.now() && Date.now()-rec.observedAt <= 30*60_000;
      (s.d <= 8 ? nearbyStocked : fresh && rec.owner === 'self' ? fartherStocked : fartherUnseen).push(s);
    }
    else if (!rec) (s.d <= 8 ? nearbyUnseen : fartherUnseen).push(s);
    else knownEmpty.push(s);
  }
  return uniqueStorage(bot, [...nearbyStocked, ...fartherStocked, ...nearbyUnseen, ...fartherUnseen, ...knownEmpty, ...recentFailures]);
}

/** mineflayer 拿错窗口身份时抛的话:「Non-container window used as a container」一族 */
export function isWindowIdentityError(err: unknown): boolean {
  return err instanceof Error && / window used as a /i.test(err.message);
}

/**
 * 开容器前退役遗留窗口；返回窗口身份不符时关闭并重开一次，连续失败才受阻。
 * 此处校验窗口身份，窗口状态版本由 mineflayer-fixes 的 stateId 守卫处理。
 */
export async function openWindowGuarded<T>(bot: Bot, ctx: SkillContext, open: () => Promise<T>): Promise<T> {
  const cur = bot.currentWindow;
  if (cur) {
    ctx.diag?.write({
      lane: 'skill', event: 'stale-window-retire',
      msg: `开容器前发现还挂着窗口${cur.id}(${cur.type}),先关掉`,
      data: { windowId: cur.id, type: String(cur.type) },
    });
    bot.closeWindow(cur);
    await sleep(150);
  }
  try {
    return await open();
  } catch (err) {
    if (!isWindowIdentityError(err)) throw err;
    const w = bot.currentWindow;
    ctx.diag?.write({
      lane: 'skill', event: 'window-identity-retry',
      msg: `开出来的窗口身份不对(${w ? `窗口${w.id} ${w.type}` : '窗口已不在'}),强制关窗重开一次`,
      data: { windowId: w?.id, type: w ? String(w.type) : null },
    });
    if (w) bot.closeWindow(w);
    await sleep(300);
    try {
      return await open();
    } catch (err2) {
      if (!isWindowIdentityError(err2)) throw err2;
      throw new SkillBlocked(
        '窗口串号了:上一个界面窗口没退干净,这次开容器拿到的是错的窗口身份;' +
        '已强制关窗重试一次仍没成。东西都还在,没有丢——过几秒再开一次多半就好',
      );
    }
  }
}

const CHEST_LID_BLOCKS = new Set(['chest', 'trapped_chest', 'ender_chest']);
const CHEST_PARTNER_CLOCKWISE: Record<string, [number, number]> = {
  north: [1, 0], east: [0, 1], south: [-1, 0], west: [0, -1],
};
const NON_BLOCKING_LID_EXACT = new Set([
  'air', 'cave_air', 'void_air', 'water', 'lava', 'glass', 'tinted_glass', 'ice',
  'chest', 'trapped_chest', 'ender_chest', 'anvil', 'chipped_anvil', 'damaged_anvil',
  'enchanting_table', 'hopper', 'cauldron', 'water_cauldron', 'lava_cauldron', 'powder_snow_cauldron',
  'beacon', 'spawner', 'trial_spawner', 'scaffolding', 'farmland', 'dirt_path',
  'honey_block', 'slime_block', 'glowstone', 'sea_lantern', 'brewing_stand', 'bell',
  'lectern', 'stonecutter', 'grindstone', 'composter', 'daylight_detector',
  'campfire', 'soul_campfire', 'soul_sand', 'mud', 'tnt', 'piston', 'sticky_piston',
  'observer', 'redstone_block', 'cactus', 'cake', 'dragon_egg', 'end_portal_frame',
  'bamboo', 'chorus_plant', 'chorus_flower', 'conduit', 'decorated_pot', 'crafter',
  'heavy_core', 'vault', 'sniffer_egg', 'turtle_egg',
]);
const NON_BLOCKING_LID_SUFFIXES = [
  '_glass', '_pane', '_slab', '_stairs', '_chest', '_leaves', '_fence', '_wall',
  '_trapdoor', '_door', '_bed', '_bars', '_carpet', '_sign', '_banner', '_button',
  '_pressure_plate', '_gate', '_shulker_box', '_head', '_skull', '_lantern', '_candle',
  '_amethyst_bud', '_cluster', '_coral', '_coral_fan', '_rail', '_grate', '_bulb',
];

function isFullOpaqueChestLidBlocker(block: ReturnType<Bot['blockAt']>): boolean {
  if (!block) return false;
  if (block.boundingBox !== 'block') return false;
  if ((block as { transparent?: boolean }).transparent === true) return false;
  if (NON_BLOCKING_LID_EXACT.has(block.name)) return false;
  if (NON_BLOCKING_LID_SUFFIXES.some((s) => block.name.endsWith(s))) return false;
  if (Array.isArray(block.shapes) && block.shapes.length > 0) {
    const fullCube = block.shapes.some((s) =>
      s.length === 6 && s[0]! <= 0.001 && s[1]! <= 0.001 && s[2]! <= 0.001
      && s[3]! >= 0.999 && s[4]! >= 0.999 && s[5]! >= 0.999);
    if (!fullCube) return false;
  }
  return true;
}

/** 检出箱子（含双箱另一半）上方直接压死的实心不透明方块；未加载或未遮挡返回 null。 */
export function chestLidBlocker(
  bot: Bot,
  pos: { x: number; y: number; z: number },
): { chestCell: Cell; blockerCell: Cell; blockerName: string } | null {
  if (typeof bot.blockAt !== 'function') return null;
  const origin = new Vec3(pos.x, pos.y, pos.z);
  const block = bot.blockAt(origin);
  if (!block || !CHEST_LID_BLOCKS.has(block.name)) return null;
  const halves: Vec3[] = [origin];
  if (block.name === 'chest' || block.name === 'trapped_chest') {
    const props = block.getProperties?.();
    const half = props?.type;
    const dir = CHEST_PARTNER_CLOCKWISE[String(props?.facing)];
    if (dir && (half === 'left' || half === 'right')) {
      const sign = half === 'left' ? 1 : -1;
      const partnerPos = origin.offset(dir[0] * sign, 0, dir[1] * sign);
      const partner = bot.blockAt(partnerPos);
      const partnerProps = partner?.getProperties?.();
      if (partner?.name === block.name && partnerProps?.facing === props?.facing
        && partnerProps?.type === (half === 'left' ? 'right' : 'left')) {
        halves.push(partnerPos);
      }
    }
  }
  for (const halfPos of halves) {
    const abovePos = halfPos.offset(0, 1, 0);
    const above = bot.blockAt(abovePos);
    if (isFullOpaqueChestLidBlocker(above)) {
      return {
        chestCell: { x: halfPos.x, y: halfPos.y, z: halfPos.z },
        blockerCell: { x: abovePos.x, y: abovePos.y, z: abovePos.z },
        blockerName: above!.name,
      };
    }
  }
  return null;
}

export function assertChestLidUnobstructed(bot: Bot, pos: { x: number; y: number; z: number }): void {
  const hit = chestLidBlocker(bot, pos);
  if (!hit) return;
  const builtOptIn = !isStorageBlock(hit.blockerName) && !isSpawnAnchorBlock(hit.blockerName)
    && isProtectedBuiltBlock(hit.blockerName);
  const remedy = builtOptIn
    ? `若确认归属自己或可拆，先用 {"skill":"excavate","at":[${hit.blockerCell.x},${hit.blockerCell.y},${hit.blockerCell.z}],"built":"remove"} 挖掉上方阻挡块，或换一口上方无遮挡的箱子`
    : `可先挖掉上方阻挡块 ${cellText(hit.blockerCell)}，或换一口上方无遮挡的箱子`;
  throw new SkillBlocked(
    `${cellText(hit.chestCell)} 的箱盖被正上方 ${cellText(hit.blockerCell)} 的${zhName(hit.blockerName)}压住打不开；${remedy}`,
    [], 'local',
  );
}

/** 仅对非建筑、非容器、非床、无服务端禁挖且上方无液体/重力块塌落的松散自然阻挡块允许开箱前自动清开。 */
export function canAutoClearChestLidBlocker(
  bot: Bot,
  hit: NonNullable<ReturnType<typeof chestLidBlocker>>,
): boolean {
  if (typeof bot.dig !== 'function' || typeof bot.blockAt !== 'function') return false;
  const blockerPos = new Vec3(hit.blockerCell.x, hit.blockerCell.y, hit.blockerCell.z);
  const blocker = bot.blockAt(blockerPos);
  if (!blocker || blocker.diggable === false) return false;
  if (isStorageBlock(blocker.name) || isSpawnAnchorBlock(blocker.name)) return false;
  if (isProtectedBuiltBlock(blocker.name)) return false;
  if (structureProtectionEvidence(bot, blocker) !== null) return false;
  if (breakPermissionNote(bot, blocker)) return false;
  if (nearLavaAt(bot, hit.blockerCell)) return false;
  const aboveBlocker = bot.blockAt(blockerPos.offset(0, 1, 0));
  if (aboveBlocker && (LIQUIDS.has(aboveBlocker.name) || isGravityBlock(aboveBlocker.name))) return false;
  return true;
}

/** 开箱前自动清开安全自然阻挡块（如泥土/圆石）；若为建筑块/高风险块或清理失败，则明确报阻并给出拆除指引。 */
export async function ensureChestLidUnobstructed(
  bot: Bot,
  pos: { x: number; y: number; z: number },
  ctx: SkillContext,
): Promise<void> {
  for (let pass = 0; pass < 2; pass++) {
    checkAbort(ctx);
    const hit = chestLidBlocker(bot, pos);
    if (!hit) return;
    if (!canAutoClearChestLidBlocker(bot, hit)) {
      assertChestLidUnobstructed(bot, pos);
    }
    const blockerPos = new Vec3(hit.blockerCell.x, hit.blockerCell.y, hit.blockerCell.z);
    let blocker = bot.blockAt(blockerPos);
    if (!blocker) return;
    if ((typeof bot.canDigBlock === 'function' && !bot.canDigBlock(blocker)) || !interactionBlockVisible(bot, hit.blockerCell)) {
      try {
        await reachCell(bot, hit.blockerCell, ctx, { preserveTerrainWhenObstructed: true });
      } catch {
        assertChestLidUnobstructed(bot, pos);
      }
      checkAbort(ctx);
      blocker = bot.blockAt(blockerPos);
      if (!blocker || (typeof bot.canDigBlock === 'function' && !bot.canDigBlock(blocker)) || !interactionBlockVisible(bot, hit.blockerCell)) {
        assertChestLidUnobstructed(bot, pos);
      }
    }
    try {
      await equipToolFor(bot, blocker!, ctx);
      await digBlock(bot, blocker!, ctx);
      ctx.diag?.write({
        lane: 'skill', event: 'chest-lid-cleared', taskId: ctx.taskId,
        msg: `开箱前自动清开箱盖正上方 ${cellText(hit.blockerCell)} 的${zhName(hit.blockerName)}`,
        data: hit,
      });
    } catch (err) {
      if (err instanceof SkillBlocked) {
        throw new SkillBlocked(
          `${cellText(hit.chestCell)} 的箱盖被正上方 ${cellText(hit.blockerCell)} 的${zhName(hit.blockerName)}压住，自动清理未成（${err.message}）；可换工具/先挖掉该格，或换一口无遮挡的箱子`,
          [], err.source, err.code,
        );
      }
      throw err;
    }
  }
  assertChestLidUnobstructed(bot, pos);
}

/** A no-path result can miss an exposed side one careful step away. Never
 * mistake a simulated view for the real line of sight needed to open. */
export async function reachStorageCell(bot: Bot, cell: Cell, ctx: SkillContext): Promise<void> {
  const initial = readWorldIdentity(bot);
  try {
    await approachContainer(bot, () => reachCell(bot, cell, ctx, { preserveTerrainWhenObstructed: true }));
  } catch (error) {
    if (!(error instanceof SkillBlocked) || error.code !== 'pathfinder-no-path' || error.source !== 'local'
      || error.decision?.retryable === false) throw error;
    checkAbort(ctx);
    const stable = () => {
      const here = readWorldIdentity(bot);
      return here.revision === initial.revision && here.key === initial.key && bot.entity?.onGround
        && !(bot as Bot & {vehicle?: unknown}).vehicle && !bodyInWater(bot);
    };
    const distance = (p: Vec3) => Math.hypot(p.x-cell.x-.5, p.y-cell.y-.5, p.z-cell.z-.5);
    if (!stable() || distance(bot.entity.position) > 9) throw error;
    const reached = () => distance(bot.entity.position) <= PLACE_REACH && interactionBlockVisible(bot, cell);
    if (reached()) return;
    if (distance(bot.entity.position) <= PLACE_REACH + 2.2) {
      await tryAlternateEntryStaging(bot, cell, ctx, Date.now(), feet =>
        stable() && distance(feet.offset(.5,0,.5)) <= PLACE_REACH && canObserveCellFromFeet(bot,feet,cell));
      checkAbort(ctx);
      if (!stable()) throw error;
      if (reached()) return;
    }
    if (interactionBlockVisible(bot, cell)) throw error;
    const wall = firstBlockingBlock(bot,cell,true);
    const hint = blockedBlueprintExit(bot,cell,ctx) ?? (wall
      ? `容器方向被 ${wall.name} ${cellText(wall.cell)} 遮住。先绕到看得见操作面的位置或改用可达补给。` : undefined);
    if (!hint) throw error;
    throw new SkillBlocked(hint + error.message, error.scene, error.source, error.code, {
      ...error.decision, retryable: false, continue_when: '出口、站位或容器可见性改变后再试',
    });
  }
}

export async function openNearbyContainer(
  bot: Bot,
  spot: { x: number; y: number; z: number; name: string },
  ctx: SkillContext,
): Promise<Awaited<ReturnType<Bot['openContainer']>>> {
  // 已够得到时直接开窗。近处强制寻路可能把人从箱边挪开甚至超时，
  // 令「先取大背包、再存箱」只做成前半步，反而重新塞满随身栏。
  checkAbort(ctx);
  const initialBlocker = chestLidBlocker(bot, spot);
  if (initialBlocker && !canAutoClearChestLidBlocker(bot, initialBlocker)) {
    assertChestLidUnobstructed(bot, spot);
  }
  if (hasScopedStorageWindows(bot)) checkStorageTaskOpenRetry(bot, spot, ctx);
  await reachStorageCell(bot, spot, ctx);
  const block = bot.blockAt(new Vec3(spot.x, spot.y, spot.z));
  if (!block) throw new SkillBlocked(`${zhName(spot.name)}不见了`);
  return openContainerBlock(bot, block, ctx);
}

export async function openContainerBlock(
  bot: Bot, block: NonNullable<ReturnType<Bot['blockAt']>>, ctx: SkillContext,
): Promise<Awaited<ReturnType<Bot['openContainer']>>> {
  await ensureChestLidUnobstructed(bot, block.position, ctx);
  const assertReachable = () => assertBlockVisibleForInteraction(bot, block.position, '打开容器');
  const win = hasScopedStorageWindows(bot)
    ? await openStorageWindow(bot, block, ctx, assertReachable)
    : await openWindowGuarded(bot, ctx, () => {
      assertReachable();
      return bot.openContainer(block);
    });
  if (viewOnlyWindow(win.title)) {
    if (bot.currentWindow === win) {
      rememberNonStorageMenu(bot, block.position, true);
      bot.closeWindow(win);
    }
    assertStorageWritable(win);
  }
  return win;
}

export interface GenericWindow {
  id?: number;
  type?: string;
  slots: Array<{ name: string; count: number; slot: number } | null>;
  items(): Array<{ name: string; count: number; slot: number }>;
  close(): void;
}

