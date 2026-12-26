/**
 * 背包的读法与等待:按名字数数、找那一件、以及放置/合成/拾取后等服务端回话确认增量。
 *
 * 只读背包与等确认,不决定拿什么;该拿哪把工具在 tools.ts。
 */
import type { Bot } from 'mineflayer';
import { isAnyBoatEntityName } from './boat-entities.ts';
import { localBoatHint } from './boat-recovery.ts';
import { itemMatchesPick, pickLabel, pickMissText, pickTargetOf } from './item-pick.ts';
import { isRealId, matchItemName, qualifiedItemKey, type NameRegistry } from './chests.ts';
import { readMapId, type ItemLike } from './item-facts.ts';
import { SkillBlocked, checkAbort, sleep, type SkillContext } from './skill-context.ts';
import { zhLegacyItemId, zhName } from './names.ts';
import { itemCustomName } from './item-display.ts';
import { inventoryReadConfirmed } from './inventory-window-sync.ts';


/** 原版背包格数:9 快捷栏 + 27 主仓。盔甲 4 格与副手 1 格不在其中 */
export const INVENTORY_SLOTS = 36;

/** 副手在玩家窗口里的槽号。它和盔甲槽一样不在 `items()` 里 */
const OFF_HAND_SLOT = 45;

/** 副手里挂着的那一件;空着是 null */
export function offHandItem(bot: Bot): InvItem | null {
  return (bot.inventory?.slots?.[OFF_HAND_SLOT] as InvItem | null | undefined) ?? null;
}

/** 拿到主手能用的东西:包里的,加上副手那一件(排在最后) */
export function itemsInReach(bot: Bot): InvItem[] {
  const off = offHandItem(bot);
  return [...(bot.inventory?.items?.() ?? []), ...(off ? [off] : [])];
}

/**
 * equip 的找法:已注册 ID 只认自身；其余查询先找显示名，再按类别后缀/前缀匹配。
 * 副手那件也在候选里;同一档名字下包里的先于副手的。
 */
export function invItemNamed(bot: Bot, want: string, pick?: string): InvItem | undefined {
  return itemNamedAmong(bot, itemsInReach(bot), want, pick);
}

function itemNamedAmong(bot: Bot, candidates: InvItem[], want: string, pick?: string): InvItem | undefined {
  const items = candidates
    .filter((i) => itemMatchesPick(pick, i, bot.registry as never));
  const qualified = qualifiedItemKey(bot.registry, want);
  if (qualified !== null) return items.find((i) => i.name === want || i.name === qualified);
  const exact = items.find((i) => i.name === want);
  if (exact || isRealId(bot.registry, want)) return exact;
  const customHit = items.find((i) => itemCustomName(i) === want);
  if (customHit) return customHit;
  const legacyId = zhLegacyItemId(want);
  if (legacyId) {
    const aliased = items.find((i) => i.name === legacyId);
    if (aliased) return aliased;
  }
  return items.find((i) => zhName(i.name) === want)
    ?? items.find((i) => i.name.endsWith(`_${want}`))
    ?? items.find((i) => i.name.startsWith(`${want}_`));
}

export type WornDestination = 'head' | 'torso' | 'legs' | 'feet';
/** Read-only selection. Worn armor never joins ordinary crafting/mining stock. */
export function wornItemNamed(bot: Bot, want: string, pick?: string): { item: InvItem; destination: WornDestination; slot: number } | null {
  if (typeof bot.getEquipmentDestSlot !== 'function') return null;
  const destinations: WornDestination[] = ['head', 'torso', 'legs', 'feet'];
  const rows = destinations.map(destination => {
    const slot = bot.getEquipmentDestSlot(destination);
    return { destination, slot, item: bot.inventory?.slots?.[slot] as InvItem | null | undefined };
  }).filter((row): row is { destination: WornDestination; slot: number; item: InvItem } => !!row.item);
  const item = itemNamedAmong(bot, rows.map(row => row.item), want, pick);
  return rows.find(row => row.item === item) ?? null;
}

/** invItemNamed 的名字口径,摊开给"这个名字下有哪几件"用 */
export function namedLike(want: string, name: string, reg?: NameRegistry | null): boolean {
  return matchItemName(want, name, reg)
    || (qualifiedItemKey(reg, want) === null && !isRealId(reg, want) && name.startsWith(`${want}_`));
}

/**
 * 报得出玩家物品栏的东西。`bot.inventory` 和打开的容器窗口都是 Window,
 * 两者的 `items()` 都只数 inventoryStart..inventoryEnd,也就是玩家那半边。
 */
export interface InvView {
  items(): InvItem[];
}

/**
 * 库存判据。第二个入参是那一摞东西本身:同 id 的几件靠挑选词分辨(item-pick),
 * 光看名字分不出来。只看名字的判据照旧写一元箭头。
 */
export type InvPred = (name: string, item: InvItem) => boolean;

/**
 * 容器开启时玩家库存以 currentWindow 为准；windowId 0 才更新 bot.inventory。
 * 点击预测也修改当前窗口，close() 的 copyInventory() 才回灌 bot.inventory。
 * 开窗期间的搬运增量须从窗口 items() 读取。
 */
export function playerInvIn(bot: Bot, win: unknown): InvView {
  return typeof (win as InvView | null)?.items === 'function' ? (win as InvView) : bot.inventory;
}

export function invCountIn(view: InvView, pred: InvPred): number {
  return view.items().filter((i) => pred(i.name, i)).reduce((s, i) => s + i.count, 0);
}

export function invCountByIdIn(view: InvView, id: number): number {
  return view.items().filter((i) => i.type === id).reduce((s, i) => s + i.count, 0);
}

export function invCount(bot: Bot, pred: InvPred): number {
  return invCountIn(bot.inventory, pred);
}

/** 这一步点名的是哪一件:名字口径 + 挑选词,两道都过才算 */
export function itemPredOf(bot: Bot, item: string, pick?: string): InvPred {
  return (n, it) => matchItemName(item, n, bot?.registry) && itemMatchesPick(pick, it, bot.registry as never);
}

/** A toss can name the cursor without finding that item in the player's slots. */
export function heldInventoryCursor(bot: Bot): InvItem | null {
  return (bot.currentWindow ?? bot.inventory)?.selectedItem ?? null;
}

/**
 * Copyable correction for a transposed storage ID. Never used for matching.
 * Check the connected registry, including suffix families. No inference about
 * counts, no translation of another namespace or of a valid selector.
 */
export function storageSelectorHint(bot: Bot, query: string): string {
  if (!query || query.length > 128 || !/^(?:minecraft:)?[a-z0-9]+(?:_[a-z0-9]+)+$/u.test(query)) return '';
  const ids = bot.registry?.itemsByName;
  const bare = query.replace(/^minecraft:/u, '');
  if (!ids || Object.hasOwn(ids, query) || Object.hasOwn(ids, bare)
    || Object.hasOwn(bot.registry?.blocksByName ?? {}, bare)) return '';
  const sameWords = bare.split('_').sort().join('_');
  let candidate: string | undefined;
  for (const id of Object.keys(ids)) {
    if (matchItemName(query, id, bot.registry)) return '';
    if (id.length !== bare.length || id.includes(':') || id.split('_').sort().join('_') !== sameWords) continue;
    if (candidate) return '';
    candidate = id;
  }
  return candidate
    ? `本服物品表未匹配「${query}」，请核对词序：${candidate}（${zhName(candidate)}）。未替换目标，不能据此判断库存。`
    : '';
}

/** 显示名未命中工具选择器时，报告实际库存中对应的注册表 ID，不自动改写选择器。 */
export function itemIdHint(bot: Bot, query: string, candidates: readonly { name: string }[]): string {
  const label = query.trim().toLowerCase();
  const ids = [...new Set(candidates.map(item => item.name))].filter(name =>
    !matchItemName(query, name, bot?.registry) && (zhName(name).toLowerCase() === label
      || bot.registry?.itemsByName?.[name]?.displayName?.toLowerCase() === label));
  return ids.length > 0
    ? `;显示名「${query}」对应当前物品 ID:${ids.join('、')}。普通物品参数请使用这些 ID；显示名不自动改写成 ID`
    : '';
}

/** A failed discard never broadens its selector or retries. Query only the slots eligible for toss. */
export function missingTossItem(bot: Bot, item: string, pick?: string): SkillBlocked {
  const read = 'mc_bag ' + JSON.stringify({ detail: 'slots', item });
  if (!inventoryReadConfirmed(bot)) return new SkillBlocked(`背包玩家槽未同步；同步后查询 ${read}。`);
  const stock = bot.inventory.items();
  const label = item.trim().toLowerCase();
  const named = stock.filter(stack => itemCustomName(stack)?.trim().toLowerCase() === label);
  if (!named.length) {
    const same = pick && stock.filter(stack => matchItemName(item, stack.name, bot.registry));
    const reason = same && same.length ? noSuchItem(bot, item, pick, same).message : `抛物选择器「${item}」未命中当前背包`;
    return new SkillBlocked(`先查 ${read}。${reason}。`);
  }
  const prefix = `抛物选择器未命中；同名显示物品有 ${named.length} 个槽。先查 ${read}。`;
  if (named.length !== 1) return new SkillBlocked(prefix);
  const candidate = named[0];
  const selector = { item: candidate.name, pick: pick || item };
  // The action uses substring matching for pick. An exact display-name lookup
  // alone cannot ensure that the action would choose only this same stack.
  const matchesSelector = itemPredOf(bot, selector.item, selector.pick);
  const matches = stock.filter(stack => matchesSelector(stack.name, stack));
  return new SkillBlocked(matches.length === 1 && matches[0] === candidate
    ? `${prefix} 当前仅此槽符合 ${JSON.stringify(selector)}；请核对后再决定。` : prefix);
}

/**
 * 包里没有这一步要的东西。两句话分开:连 id 都没有,还是有 id 而挑选词一件都没命中 ——
 * 后者要把同 id 的那几件各自是什么摆出来,她下一步要么改挑选词要么改主意。
 */
export function noSuchItem(
  bot: Bot, item: string, pick?: string, candidates?: readonly ItemLike[],
): SkillBlocked {
  if (!inventoryReadConfirmed(bot)) {
    return new SkillBlocked(`背包玩家槽还没完整同步，无法确认有没有${zhName(item)}`, [], 'local', 'inventory-read-unconfirmed');
  }
  const unmatched = (message:string) => new SkillBlocked(message, [], 'local', 'inventory-selector-unmatched');
  const same = candidates ?? bot.inventory.items().filter((i) => matchItemName(item, i.name, bot?.registry));
  if (pick && same.length > 0) {
    const targets = same.map((i) => pickTargetOf(i, bot.registry as never));
    return unmatched(pickMissText('包里', item, pick, targets));
  }
  const stock = itemsInReach(bot);
  const hint = itemIdHint(bot, item, stock) || storageSelectorHint(bot, item);
  const missing = hint ? `物品选择器「${item}」未命中当前库存${hint}` : `包里没有${zhName(item)}`;
  if (isAnyBoatEntityName(item.replace(/^minecraft:/, ''))) {
    const boat = localBoatHint(bot);
    const other = [...new Set(stock.map(i => i.name).filter(isAnyBoatEntityName))].slice(0, 4);
    return unmatched([missing, boat, other.length ? '随身其他船型：' + other.join('、') : '',
      boat ? '' : '先查 mc_options intent:water 的附近船和木料；长水路可按当前配方造船'].filter(Boolean).join('；'));
  }
  const available = [...new Set(stock.map((i) => i.name))];
  return unmatched(`${missing}${available.length > 0 ? `；可用工具物品名: ${available.join('、')}` : ''}`);
}

/** 「附魔书(带「无限」的)」:点名到具体一件时,受阻话里也要带上挑选词 */
export function itemAsked(item: string, pick?: string): string {
  return `${zhName(item)}${pick ? `(带「${pick}」的)` : ''}`;
}

/** 有实际物品时优先显示名称；挑选回执同时附上附魔与耐久。 */
export function askedLabel(bot: Bot, name: string, pick?: string, item?: ItemLike | null): string {
  if (!item) return zhName(name);
  return pick ? pickLabel(pickTargetOf(item, bot.registry as never)) : itemCustomName(item) ?? zhName(item.name);
}

/**
 * 点名那一件的搬运:直接点它所在的那一格。
 *
 * `deposit`/`withdraw`/`transfer` 都按物品类型找槽(mineflayer 的 nbt 参数比的是
 * 1.20.5 之前的 NBT,组件时代的附魔在它眼里一律为空),同 id 的几件对它没有分别 ——
 * 挑中哪一件全看槽位顺序。所以点名到具体一件时只能按槽位搬。
 * 只用在**一格一件**的东西上:能堆叠的一摞里每件都一样,按类型搬本来就没有歧义。
 */
export async function moveExactSlot(bot: Bot, from: number, to: number): Promise<void> {
  await bot.moveSlotItem(from, to);
}

/** minecraft-data 的 drops 简表不含概率或依方块状态变化的掉落；补充表用于入包对账。 */
export function probabilisticDropsOf(name: string): string[] {
  if (name === 'sweet_berry_bush') return ['sweet_berries'];
  if (['short_grass', 'tall_grass', 'grass', 'fern', 'large_fern'].includes(name)) return ['wheat_seeds'];
  if (name === 'dead_bush') return ['stick'];
  if (name.endsWith('_leaves')) {
    return [
      'stick',
      name.replace('_leaves', '_sapling'), // 没有对应树苗的(红树/杜鹃)对不上就是对不上,无害
      ...(name === 'oak_leaves' || name === 'dark_oak_leaves' ? ['apple'] : []),
    ];
  }
  return [];
}

/**
 * 挖这些方块会掉出什么物品。核对入包数要认掉落物:挖 coal_ore 进包的是 coal,
 * 挖 stone 进包的是 cobblestone,按方块名去数永远数出 0。
 */
export function dropNamesOf(bot: Bot, blockIds: number[], tool?: string): Set<string> {
  const blocks = bot.registry.blocks as unknown as Record<number, { name: string; drops?: unknown[] }>;
  const items = bot.registry.items as unknown as Record<number, { name: string }>;
  const names = new Set<string>();
  for (const id of blockIds) {
    const b = blocks[id];
    if (!b) continue;
    names.add(b.name);
    // A spare stick slot cannot receive a sheared leaf. Keep probabilistic
    // byproducts for ordinary harvesting, not the shears material contract.
    if (tool === 'shears' && b.name.endsWith('_leaves')) continue;
    for (const d of b.drops ?? []) {
      const itemId = typeof d === 'number' ? d : (d as { drop?: number } | null)?.drop;
      if (itemId !== undefined && items[itemId]) names.add(items[itemId].name);
    }
    for (const n of probabilisticDropsOf(b.name)) names.add(n);
  }
  return names;
}

export function invCountById(bot: Bot, id: number): number {
  return invCountByIdIn(bot.inventory, id);
}

/** 合成产物必须持续存在的稳定窗口。 */
export const CRAFT_SETTLE_MS = 600;

/** 等物品栏的账落到位最多等这么久。 */
export const INV_CONFIRM_MS = 2_000;
/** 挖下来的东西进包要等的上限:原版掉落物 10 tick 可拾取,再给一点走过去的余量 */
export const PICKUP_SETTLE_MS = 800;

/**
 * 对账结果。三种下场分得开,是为了让回执照实说,而不是一律报"失败":
 * - `confirmed` 服务端的账已经变了,`moved` 是稳定后的实际变化量;
 * - `rolled-back` 变过又被收回,这是**确认没成**;
 * - `timeout` 等到超时账都没动,这是**没等到确认**,成没成都还不知道。
 */
export type InvConfirm =
  | { moved: number; status: 'confirmed' }
  | { moved: 0; status: 'rolled-back' | 'timeout' };

/**
 * 等物品栏的账相对 `before` 朝 `dir` 方向变化(dir=1 是多出来,-1 是少掉),
 * 返回稳定后的变化量。
 *
 * `settleMs > 0` 时增量还得在这段窗口里持续存在才算数——合成走这一条:
 * 服务端可能先把产物塞进来再撤回,单次读取会把临时产物误报成功。
 * 容器关闭后读 window 0 的回灌；同窗连续存取则读该窗口的玩家槽并等待稳定，
 * 关闭或替换的窗口不能继续用于对账。
 */
export async function awaitInvConfirm(
  read: () => number,
  before: number,
  dir: 1 | -1,
  ctx: SkillContext,
  settleMs = 0,
): Promise<InvConfirm> {
  const deadline = Date.now() + INV_CONFIRM_MS;
  while (Date.now() < deadline) {
    checkAbort(ctx);
    const moved = (read() - before) * dir;
    if (moved > 0) {
      if (settleMs <= 0) return { moved, status: 'confirmed' };
      const settleUntil = Date.now() + settleMs;
      while (Date.now() < settleUntil) {
        checkAbort(ctx);
        await sleep(100);
      }
      const settled = (read() - before) * dir;
      return settled > 0 ? { moved: settled, status: 'confirmed' } : { moved: 0, status: 'rolled-back' };
    }
    await sleep(100);
  }
  return { moved: 0, status: 'timeout' };
}

/**
 * 等这一次合成的产物出现在物品栏里**并且留得住**,返回实际多出来的数量;
 * 到点没出现、或出现后又被收回,都返回 0。
 */
export async function awaitCraftGain(bot: Bot, itemId: number, before: number, ctx: SkillContext): Promise<number> {
  const r = await awaitInvConfirm(
    () => invCountById(bot, itemId), before, 1, ctx, CRAFT_SETTLE_MS,
  );
  if (r.status === 'rolled-back') {
    ctx.diag?.write({
      lane: 'craft', event: 'rolled-back', taskId: ctx.taskId,
      msg: `产物入包后又没了:${CRAFT_SETTLE_MS}ms 后一个不剩(服务端收回了)`,
      data: { itemId, before },
    });
  }
  return r.moved;
}

/** 全物品栏按物品名计数;配 lootNote 求一步前后的净增 */
export function invSnapshot(bot: Bot): Map<string, number> {
  const m = new Map<string, number>();
  for (const it of bot.inventory.items()) m.set(it.name, (m.get(it.name) ?? 0) + it.count);
  return m;
}

/** 这一步实际进包了什么(净增部分);一样都没多也要说出来 */
export function lootNote(before: Map<string, number>, bot: Bot): string {
  const gains = invGains(before, bot);
  return gains.length > 0 ? `这一路拾取:${gains.join('、')}` : '这一路什么都没进包';
}

/** 与 lootNote 同口径的净增清单;没有净增返回空数组 */
export function invGains(before: Map<string, number>, bot: Bot): string[] {
  const gains: string[] = [];
  for (const [name, n] of invSnapshot(bot)) {
    const d = n - (before.get(name) ?? 0);
    if (d > 0) gains.push(`${zhName(name)}×${d}`);
  }
  return gains;
}

/** 原版拾取范围会同时吸入沿途物品；净增分为点名目标与顺路拾得两栏，均回报。 */
export function invGainsSplit(
  before: Map<string, number>, bot: Bot, item: string,
): { wanted: string[]; alongside: string[] } {
  const wanted: string[] = [];
  const alongside: string[] = [];
  for (const [name, n] of invSnapshot(bot)) {
    const d = n - (before.get(name) ?? 0);
    if (d <= 0) continue;
    (matchItemName(item, name, bot?.registry) ? wanted : alongside).push(`${zhName(name)}×${d}`);
  }
  return { wanted, alongside };
}

function variantKey(it: ItemLike): string {
  const data = it.componentMap ? [...it.componentMap.entries()] : it.nbt ?? null;
  return `${it.name}|${JSON.stringify(data, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))}`;
}

/** 按「名字 + 物品数据」分的库存,同名不同数据(放大后的地图)各算一份 */
export function invVariantSnapshot(bot: Bot): Map<string, number> {
  const m = new Map<string, number>();
  for (const it of bot.inventory.items()) {
    const key = variantKey(it as ItemLike);
    m.set(key, (m.get(key) ?? 0) + it.count);
  }
  return m;
}

/**
 * 名字总数没多、但换成了新数据的那几件(地图放大:纸×8 + 地图 → 新编号的地图)。
 * invGains 按名字算净增,这类配方在它眼里一样都没多。
 */
export function invVariantGains(before: Map<string, number>, bot: Bot): string[] {
  const out: string[] = [];
  for (const [key, n] of invVariantSnapshot(bot)) {
    const d = n - (before.get(key) ?? 0);
    if (d <= 0) continue;
    const it = bot.inventory.items().find((i) => variantKey(i as ItemLike) === key)!;
    const mapId = readMapId(it as ItemLike);
    out.push(`${itemCustomName(it) ?? zhName(it.name)}×${d}(换成了新的一份${mapId !== null ? `,地图编号 #${mapId}` : ''})`);
  }
  return out;
}

/** 与 invGains 反向:这一步从包里少掉了什么(手上用出去的、装到别处去的) */
export function invLosses(before: Map<string, number>, bot: Bot): string[] {
  const now = invSnapshot(bot);
  const losses: string[] = [];
  for (const [name, n] of before) {
    const d = n - (now.get(name) ?? 0);
    if (d > 0) losses.push(`${zhName(name)}×${d}`);
  }
  return losses;
}

/** 窗口/背包里的一摞。`slot` 是**它所在那扇窗**的槽位号,点名搬运只认它 */
export type InvItem = ReturnType<Bot['inventory']['items']>[number];
