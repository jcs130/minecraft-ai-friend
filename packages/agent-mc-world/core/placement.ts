/**
 * 把东西放下去:贴哪一面、站哪儿放得着、放完回读确认,以及随手补光与耗材许可。
 *
 * 只管一格一格地放与站位,放什么、放成什么形状由技能族决定。
 */
import { pavingConflict } from './paved-space.ts';
import { AsyncLocalStorage } from 'node:async_hooks';
import { setImmediate as yieldPlacementSearch } from 'node:timers/promises';
import type { Bot } from 'mineflayer';
import pathfinderPkg, { type PartiallyComputedPath } from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { chestBlockName, matchItemName, matchMaterialName } from './chests.ts';
import { blockStateItem, cropPlantingItem } from './blueprint-registry.ts';
import { BLOCK_FACES, FACE_NAMES, cellOnFace, resolveAnchors, type BlockFace, type Cell } from './geometry.ts';
import { bodyInWater, droppedStackOf, hazardTouch, isDark, isNight, pocketScan, sampleLight } from './terrain.ts';
import {
  AIR_NAMES, BUILD_CELL_CAP, FACE_TRY_ORDER, LIQUIDS, NO_PLACE_REFERENCE, PLACE_REACH, blockAtCell, cellKeyOf,
  cellText, chebyshev, dimensionOf, feetOf, isReplaceableClutter, isVanillaPlaceReplaceable, nearLavaAt, refCellOf, shapeCells, skyBlocked, solidAt,
} from './cell-facts.ts';
import {
  Aborted, SkillBlocked, checkAbort, sleep, type BlueprintSite, type ResourcePlacementPermit,
  type SkillContext,
} from './skill-context.ts';
import { zhName } from './names.ts';
import { breakPermissionNote, digBlock, dryLanding, gotoGoal, gotoGoalOnce, GoalVisibleBlockReach, reachCell, walkOnlyPath, Wedged, withParkourSuspended } from './travel.ts';
import { placementApproach, PlacementRouteBlocked } from './placement-approach.ts';
import { approachContainer, ContainerWaterApproachBlocked } from './container-water-footing.ts';
import { INVENTORY_SLOTS, heldInventoryCursor, invCount, type InvItem } from './inventory.ts';
import type { ItemLike } from './item-facts.ts';
import { inventoryReadConfirmed } from './inventory-window-sync.ts';
import { forgetPlaced } from './placed-ledger.ts';
import { contentsText, type PlaceCall, zhErrorText } from './receipt.ts';
import { isTorchItem, torchList } from './torch-material.ts';
import { FALLBACK_DEFAULTS } from './policy.ts';
import { type PositionXYZ } from './blueprint.ts';
import { assessScaffoldMaterials, BUILD_MODE_PATH_SCAFFOLDS, isBuildModePathScaffold } from './scaffold-material.ts';
import { isBuildModePathGuardActive } from './pathfinder-perf.ts';
import { captureTemporaryScaffoldScope, isAnyTemporaryScaffoldCell, prepareTemporaryScaffoldPlacement, recordTemporaryScaffold } from './temporary-scaffold.ts';
import { canClickBlockFace, currentEyeHeight, interactionBlockVisible, observedBlock } from './perception-sight.ts';
import { isGroundedFacilityBlock } from './block-facilities.ts';
export { GROUNDED_FACILITY_BLOCKS, isGroundedFacilityBlock } from './block-facilities.ts';
import { flightState } from './flight.ts';
import { equipHandConfirmed } from './equipment.ts';
import { PlacementRetryDeferred } from './placement-miss-state.ts';
import { orderedPlacementFaces, planBlockPlacement } from './block-orientation.ts';
import { withPlacementStyle } from './mineflayer-fixes.ts';
import { readWorldIdentity } from './world-scope.ts';

const { goals } = pathfinderPkg;

type PlacementClient = {
  write(name: string, packet?: { location?: Cell; direction?: number; hand?: number }): unknown;
  serializer?: { writable: boolean };
};
const observedPlacementClients = new WeakSet<PlacementClient>();
const placementDispatch = new AsyncLocalStorage<{
  client: PlacementClient; ref: Cell; direction: number; onSent?: () => void; beforeSend?: () => void; active: boolean;
}>();

/** Correlate only the native packet for this call, including across Mineflayer's awaited look. */
async function placeWithDispatch(bot: Bot, ref: Parameters<Bot['placeBlock']>[0],
  face: BlockFace, onSent?: () => void, beforeSend?: () => void): Promise<void> {
  const client = bot._client as unknown as PlacementClient | undefined;
  const vector = new Vec3(...BLOCK_FACES[face]);
  if ((!onSent && !beforeSend) || !client?.write) {
    beforeSend?.();
    return bot.placeBlock(ref, vector);
  }
  if (!observedPlacementClients.has(client)) {
    const original = client.write;
    client.write = function (name, packet) {
      const owner = placementDispatch.getStore();
      const at = packet?.location;
      const matches = name === 'block_place' && owner?.active && owner.client === client
        && client.serializer?.writable !== false && packet?.hand !== 1 && packet?.direction === owner.direction
        && at?.x === owner.ref.x && at?.y === owner.ref.y && at?.z === owner.ref.z;
      if (matches) owner.beforeSend?.();
      const result = original.call(this, name, packet);
      if (matches) owner.onSent?.();
      return result;
    };
    observedPlacementClients.add(client);
  }
  const owner = { client, ref: ref.position, direction: FACE_NAMES.indexOf(face), onSent, beforeSend, active: true };
  try {
    await placementDispatch.run(owner, () => bot.placeBlock(ref, vector));
  } finally {
    owner.active = false;
  }
}

/**
 * a deployment body guard (deployment-structure-safety.mjs, safety profile)
 * refuses placements by throwing `LOCAL_*: reason` BEFORE any packet is sent. Those must reach the
 * agent as a local refusal, never be swallowed as "the server did not accept it".
 */
export function localGuardRefusal(error: unknown): SkillBlocked | null {
  if (error instanceof SkillBlocked) return error;
  const message = error instanceof Error ? error.message : '';
  if (!/^LOCAL_[A-Z_]+:/.test(message)) return null;
  return new SkillBlocked(`本地保护拒绝(没有向服务端发包，不是服务端拒绝): ${message}`, [], 'local', 'protection-denied');
}

/**
 * 放置验收按「目标方块由这份材料放出」匹配。
 * 材料选择仍走精确 ID；落地方块再经 registry 映回物品，收住 torch→wall_torch 等原版形态转换。
 */
export function matchPlacedMaterialName(bot: Bot, material: string, blockName: string): boolean {
  if (matchMaterialName(bot.registry, material, blockName)) return true;
  if (!blockName) return false;
  const placedBy = cropPlantingItem(blockName) ?? blockStateItem(`minecraft:${blockName}`).item;
  return placedBy !== null && matchMaterialName(bot.registry, material, placedBy);
}

/** 封闭空腔报告数值；只有非露天探查才报告与更大空间连通。 */
export function pushPocketLine(bot: Bot, lines: string[], cells: Cell[], airCells: Cell[]): void {
  if (airCells.length === 0) return;
  const read = (x: number, y: number, z: number) => {
    const b = bot.blockAt(new Vec3(x, y, z));
    return b ? { name: b.name, solid: b.boundingBox === 'block' } : null;
  };
  const pocket = pocketScan(read, airCells);
  if (pocket !== null) {
    lines.push(`这片空气是封死的,连它外面一共约 ${pocket} 格。`);
    return;
  }
  const cx = Math.round(cells.reduce((s, c) => s + c.x, 0) / cells.length);
  const cy = Math.round(cells.reduce((s, c) => s + c.y, 0) / cells.length);
  const cz = Math.round(cells.reduce((s, c) => s + c.z, 0) / cells.length);
  if (skyBlocked(bot, cx, cy + 1, cz)) {
    lines.push('这片空气连着更大的空间(灌了 128 格还没摸到边)。');
  }
}

/**
 * 跳起来把方块垫到自己脚下。成功 = 脚下那一格变成了要放的东西。
 *
 * 判据不能是"那一格实心了":火把、树苗这些没有碰撞箱,按实心判会把放成功的一律当失败
 * (`placeIntoCell` 早就改过,这里漏了)。给了 material 就按名字比对,不给(垫脚上行)
 * 仍按实心判——那条路要的就是站得上去。
 */
export async function jumpPlaceBelow(bot: Bot, ctx: SkillContext, material?: string,
  onSent?: () => void, beforeSend?: () => void): Promise<boolean> {
  const feet = bot.entity.position.floored();
  const below = bot.blockAt(feet.offset(0, -1, 0));
  if (!below || below.boundingBox !== 'block') return false;
  for (let attempt = 0; attempt < 3; attempt++) {
    checkAbort(ctx);
    await bot.lookAt(feet.offset(0.5, 0, 0.5), true);
    try {
      bot.setControlState('jump', true);
      const airborne = Date.now() + 1_200;
      // The target is the original feet cell. At +0.95 the player's hitbox still
      // overlaps it, so Paper rejects the placement even though the bot is airborne.
      while (bot.entity.position.y - feet.y < 1.05 && Date.now() < airborne) {
        checkAbort(ctx);
        await sleep(25);
      }
      if (bot.entity.position.y - feet.y >= 1.05) {
        await placeWithDispatch(bot, below, 'up', onSent, beforeSend);
      }
    } catch (err) {
      if (err instanceof Aborted || err instanceof SkillBlocked) throw err;
      if (err instanceof PlacementRetryDeferred) throw new SkillBlocked(err.message, [], 'local', err.code);
      const refusal = localGuardRefusal(err);
      if (refusal) throw refusal;
      /* 时机不对就再跳一次 */
    } finally {
      bot.setControlState('jump', false);
    }
    await sleep(400);
    const now = bot.blockAt(feet);
    if (!now) continue;
    if (material ? matchPlacedMaterialName(bot, material, now.name) : now.boundingBox === 'block') return true;
  }
  return false;
}

/** 垫脚失败时报告脚下格实际内容，不选择清理或绕行方案。 */
export function padFailure(bot: Bot): string {
  const feet = feetOf(bot);
  const here = bot.blockAt(new Vec3(feet.x, feet.y, feet.z));
  const below = bot.blockAt(new Vec3(feet.x, feet.y - 1, feet.z));
  // 人在哪由调用方报一次;这里只说那一格的实情
  const at = '垫不上脚下那一格';
  if (!below || below.boundingBox !== 'block') {
    return `${at}:下面 ${cellText({ x: feet.x, y: feet.y - 1, z: feet.z })} 是` +
      `${below ? zhName(below.name) : '没加载的区块'},没有能贴着放的实心面`;
  }
  if (here && here.name !== 'air') return `${at}:那一格现在是${zhName(here.name)}`;
  return `${at}:那一格仍是空气,未确认垫脚方块`;
}

/** 原版无法在其顶面立放火把的常见非整顶方块（箱子 0.875 高、耕地/土径 0.9375 高、附魔台 0.75 高等）。 */
const NON_TORCH_TOP_SUPPORTS = new Set([
  'chest', 'trapped_chest', 'ender_chest', 'farmland', 'dirt_path',
  'enchanting_table', 'cake', 'brewing_stand', 'composter',
]);

/** 可点击的施工参照；服务端是否接受由放置后的目标回读确认。 */
export function usableReference(bot: Bot, cell: Cell, face: BlockFace): ReturnType<Bot['blockAt']> {
  const ref = blockAtCell(bot, refCellOf(cell, face));
  if (!ref || ref.boundingBox !== 'block' || NO_PLACE_REFERENCE.has(ref.name)) return null;
  return ref;
}

/** 结合待放材料的物理附着规则过滤参照方块（例如火把不能倒贴底面，也不能立在箱子等非整顶方块上）。 */
export function usableReferenceForMaterial(
  bot: Bot, cell: Cell, face: BlockFace, material?: string,
): ReturnType<Bot['blockAt']> {
  const ref = usableReference(bot, cell, face);
  if (!ref || !material) return ref;
  const clean = material.replace(/^minecraft:/u, '');
  if ((clean === 'redstone' || clean === 'redstone_wire') && face === 'up') {
    // Prefer top support. Never imply a side click makes floating wire valid.
    if (ref.name !== 'hopper' && ref.shapes?.length && ref.shapes.every(s => (s[4] ?? 0) < 0.99)) return null;
  }
  if (isTorchItem(clean)) {
    if (face === 'down') return null;
    if (face === 'up') {
      if (NON_TORCH_TOP_SUPPORTS.has(ref.name) || ref.name.endsWith('_bed')) return null;
      const shapes = (ref as { shapes?: number[][] }).shapes;
      if (Array.isArray(shapes) && shapes.length > 0 && shapes.every((box) => (box[4] ?? 1) < 0.99)) return null;
    }
  }
  return ref;
}

/** 可点击且正面可见无遮挡的施工参照。 */
export function usableVisibleReference(
  bot: Bot, cell: Cell, face: BlockFace, reach = 5.0, material?: string, eye?: Cell,
): ReturnType<Bot['blockAt']> {
  const ref = usableReferenceForMaterial(bot, cell, face, material);
  if (!ref) return null;
  const [dx, dy, dz] = BLOCK_FACES[face];
  if (!canClickBlockFace(bot, ref.position, { x: dx, y: dy, z: dz }, reach, eye)) return null;
  return ref;
}

/**
 * 六个面里第一个能当参照的;一个都没有时 null。
 *
 * 此读数只描述此刻的邻格，不能用于推断此前的放置是否发起。
 */
export function placeReferenceFace(bot: Bot, cell: Cell, face?: BlockFace): BlockFace | null {
  return (face ? [face] : FACE_TRY_ORDER).find((f) => usableReference(bot, cell, f) !== null) ?? null;
}

/**
 * 把一块材料放进指定格,返回贴的是哪一面(放不上返回 null)。
 *
 * 放置在原版里就是(参照方块,面)这一对:给了 `face` 就只点那一面,她说了贴哪儿
 * 就不必猜;没给就按 `FACE_TRY_ORDER` 挨个试,回执照实报最后贴上的是哪一面。
 * 成没成看的是"那一格变成了要放的东西",不是"那一格实心了" ——
 * 火把、树苗、种子这些没有碰撞箱,按实心判会把放成功的一律当失败。
 */
export async function placeIntoCell(
  bot: Bot, cell: Cell, material: string, ctx: SkillContext, face?: BlockFace,
  onDeferred?: (error: PlacementRetryDeferred) => void,
  onSent?: () => void,
  targetState?: string,
  beforeSend?: () => void,
): Promise<BlockFace | null> {
  const outcome = await tryPlaceIntoCell(bot, cell, material, ctx, face, onSent, targetState, beforeSend);
  if (outcome.kind === 'deferred') onDeferred?.(outcome.error);
  return outcome.kind === 'placed' ? outcome.face : null;
}

type CellPlacement = { kind: 'placed'; face: BlockFace } | { kind: 'no-reference' | 'unconfirmed' }
  | { kind: 'deferred'; error: PlacementRetryDeferred };

async function tryPlaceIntoCell(
  bot: Bot, cell: Cell, material: string, ctx: SkillContext, face?: BlockFace, onSent?: () => void,
  targetState?: string, beforeSend?: () => void,
): Promise<CellPlacement> {
  const became = (): boolean => {
    const b = blockAtCell(bot, cell);
    return b != null && matchPlacedMaterialName(bot, material, b.name);
  };
  const guidance = planBlockPlacement(targetState);
  const rawFaces = orderedPlacementFaces(guidance, face, material);
  const visibleFaces = rawFaces.filter((f) => usableVisibleReference(bot, cell, f, 5.0, material) !== null);
  const strictLos = (bot as { _cortiPlaceGuarded?: boolean })._cortiPlaceGuarded === true;
  const faces = strictLos
    ? visibleFaces
    : [...visibleFaces, ...rawFaces.filter((f) => !visibleFaces.includes(f))];
  // 潜行着放:mineflayer 的 _genericPlace 从不告诉服务端"我按着 shift"(它源码里那行
  // `// TODO: tell the server that we are sneaking while doing this` 还在)。不潜行时
  // 右键交互方块,服务端执行的是打开它而不是放方块——参照是门/箱子/工作台/熔炉时,
  // 六个面全试完也放不上一块。
  bot.setControlState('sneak', true);
  let deferred: PlacementRetryDeferred | null = null;
  let attempted = false;
  try {
    for (const f of faces) {
      checkAbort(ctx);
      // 实机（installMineflayerFixes）只尝试正面可见无遮挡的参照面；桩测保留优先可见面的回退。
      const ref = strictLos
        ? usableVisibleReference(bot, cell, f, 5.0, material)
        : usableReferenceForMaterial(bot, cell, f, material);
      if (!ref) continue;
      try {
        await withPlacementStyle(guidance, () => placeWithDispatch(bot, ref, f, onSent, beforeSend));
        attempted = true;
      } catch (error) {
        if (error instanceof Aborted) throw error;
        // Keep the existing face/cell iteration while retaining a local no-send reason for build.
        const refusal = localGuardRefusal(error);
        if (refusal) throw refusal;
        if (error instanceof PlacementRetryDeferred) {
          deferred = error;
          // 放置负缓存按目标格生效，换其它点击面必然命中同一缓存；立即跳出避免 6 面重复空转。
          break;
        }
        else attempted = true;
        // 服务端已明确拒绝或暂不能确认目标格，换面不会改变该格的保护判决。
        // 直接交还结构化受阻，避免把保护错误伪装成「服务端没认」。
        if (error instanceof SkillBlocked) throw error;
        continue;
      }
      await sleep(150);
      if (became()) return { kind: 'placed', face: f };
    }
  } finally {
    bot.setControlState('sneak', false);
  }
  if (attempted) return { kind: 'unconfirmed' };
  if (deferred) return { kind: 'deferred', error: deferred };
  return { kind: 'no-reference' };
}

/**
 * 放置前重新确认手持物，寻路挖掘可能已经换成工具；缺料返回 false。
 * 材料名按 build 同一规则匹配完整名或材料后缀。
 */
export async function ensureHolding(bot: Bot, material: string): Promise<boolean> {
  const fits = (n: string): boolean => matchMaterialName(bot.registry, material, n);
  if (bot.heldItem && fits(bot.heldItem.name)) return true;
  const item = bot.inventory.items().find((i) => fits(i.name));
  if (!item) return false;
  await equipHandConfirmed(bot, item);
  return true;
}

/** 背包至少有一个空槽，或已有目标物品的未满堆叠格时才可能接住新掉落物。 */
export function canInventoryAcceptDrops(bot: Bot, itemNames?: Iterable<string>): boolean {
  const items = bot.inventory?.items?.() ?? [];
  if (items.length < INVENTORY_SLOTS) return true;
  if (!itemNames) return false;
  const targets = new Set(itemNames);
  if (targets.size === 0) return false;
  return items.some((item) => targets.has(item.name) && item.count < (item.stackSize ?? bot.registry?.itemsByName?.[item.name]?.stackSize ?? 64));
}

// A full bag alone proves nothing. A partially filled compatible stack can
// receive the drop, and a pending inventory update cannot establish absence.
export function dropCapacityIssue(bot: Bot, names: Iterable<string>, synced?: () => boolean): string | null {
  if (!bot.inventory?.items || bot.currentWindow || !inventoryReadConfirmed(bot) || synced?.() === false) return null;
  const candidates = new Set(names);
  if (!candidates.size || canInventoryAcceptDrops(bot, candidates)) return null;
  return '背包 36/36，目标掉落没有能合并的余量。先把一整格非预留物资存入自己的容器，腾格后再采集或拾取；不要空捡。';
}

/** 扫掉落物的范围:脚边这一坑,不是半个区块 */
export const SWEEP_RANGE = 6;
export const SWEEP_DY = 3;
const SWEEP_DROP_APPROACH_MS = 3_000;

/**
 * 挖完在原地扫一遍掉落物:东西落在刚挖开的那个坑里,站在坑外挖的人不会自己捡。
 *
 * 范围必须卡死。放宽到 12 格时寻路会为了一件飘到高处的掉落物垫柱子爬上去,
 * 再把刚挖空的格子填回来——捡回的还不够填回去的。
 */
export async function sweepDrops(bot: Bot, ctx: SkillContext): Promise<void> {
  const triedIds = new Set<string>();
  for (let i = 0; i < 6; i++) {
    checkAbort(ctx);
    const items = bot.inventory?.items?.() ?? [];
    const invFull = items.length >= INVENTORY_SLOTS;
    const me = bot.entity.position;
    let nearest: { id: string; pos: { x: number; y: number; z: number }; d: number } | null = null;
    for (const id of Object.keys(bot.entities)) {
      if (triedIds.has(id)) continue;
      const e = bot.entities[id];
      if (!e?.position || (e.name !== 'item' && e.name !== 'item_stack')) continue;
      if (Math.abs(e.position.y - me.y) > SWEEP_DY) continue;
      if (invFull) {
        const droppedName = droppedStackOf(e, bot.registry?.items)?.name;
        if (!droppedName || !canInventoryAcceptDrops(bot, [droppedName])) continue;
      }
      const d = Math.hypot(e.position.x - me.x, e.position.z - me.z);
      if (d > 1.2 && d <= SWEEP_RANGE && (!nearest || d < nearest.d)) nearest = { id, pos: e.position, d };
    }
    if (!nearest) return;
    triedIds.add(nearest.id);
    await gotoGoalOnce(bot, new goals.GoalNear(nearest.pos.x, nearest.pos.y, nearest.pos.z, 0.5), ctx, SWEEP_DROP_APPROACH_MS)
      .catch(() => undefined);
    await sleep(250);
  }
}

/**
 * 维持条件:干活途中世界不对劲时,就地补一个有界的小动作,然后接着做原来那件事。
 *
 * 与反射层的分界是"要不要放下手上这件事":反射(岩浆、低血、溺水)打断并接管,
 * 走 `preempt()`;维持不打断,补一格、插一根,回到原来那一步。
 *
 * 三条,每条由四件事定义 —— 什么时候触发、补什么、料从哪来、没料就不做。
 * 料一律从常驻规矩(`mc_policy`)取,做过的进收工回执报数,没做成的单独可报。
 */
export type UpkeepKind = 'footing' | 'climb' | 'light';

/** 这一处补光属于哪个场合;`travel` 那一类由 `mc_policy` 的 `lightWhen` 决定做不做 */
export type LightOccasion = 'dig' | 'travel';

/** 一条条件的料:名单从设置来,包里有没有当场看。没料就不做,不是失败 */
export type Stock = { item: InvItem } | { why: string };

export type PermittedStock =
  | { item: InvItem; permit: Extract<ResourcePlacementPermit, { ok: true }> }
  | { why: string };

export function permitPlacement(ctx: SkillContext, item: string, preview = false, target?: Cell): ResourcePlacementPermit {
  // 试算不动世界:走只读判据,不取 permit —— 取了会在放置结算期把"上一块材料还在
  // 结算,这次放置稍后再试"塞进预览文案,而预览本来就不放任何东西
  if (preview) {
    const decision = ctx.previewResourcePlacement?.(item) ?? { ok: true };
    return decision.ok ? { ok: true, finish: () => {} } : { ok: false, reason: decision.reason ?? '' };
  }
  const intent = target && ctx.blueprintPlacement
    ? { ...ctx.blueprintPlacement, at: [target.x, target.y, target.z] as PositionXYZ, aborted: ctx.aborted }
    : undefined;
  return ctx.permitResourcePlacement?.(item, intent) ?? { ok: true, finish: () => {} };
}

/** 按策略优先级选择有库存且获放置许可的第一种材料。 */
export function permittedStockFor(
  bot: Bot,
  names: string[] | null,
  label: string,
  ctx: SkillContext,
  preview = false,
): PermittedStock {
  // An explicitly disabled policy is independent of inventory or region permissions.
  const scaffold = label === '垫脚';
  const synced = () => (ctx.inventorySynced?.() ?? true) && inventoryReadConfirmed(bot);
  if (!names) {
    if (scaffold) {
      const configured = ctx.policy?.get().scaffold ?? (ctx.policy?.defaults() ?? FALLBACK_DEFAULTS).scaffold;
      if (configured.length) {
        const check = assessScaffoldMaterials(configured, bot.registry);
        const alternatives = synced() ? carriedScaffoldCandidates(bot, bot.inventory.items()) : [];
        return { why: `垫脚名单已配置但没有可执行材料：${check.rejected.map(r => `${r.name}: ${r.reason}`).join('；')}`
          + `。这不是地形不可达或设置关闭；${alternatives.length ? `当前背包可支持候选 ${alternatives.join('、')}，${scaffoldChangeHint(alternatives)}` : '可用 mc_bag {detail:"slots"} 核对随身材料，或选择其他路线'}` };
      }
    }
    return { why: `${label}名单是空的(设置里关了)` };
  }
  if (scaffold && !synced()) return { why: '垫脚材料的随身槽位尚未同步，数量未知；本处未发起放置。同步后可用 mc_bag {detail:"slots"} 核对。' };
  const items = bot.inventory.items();
  let denied = '';
  for (const name of names) {
    const item = items.find((candidate) => matchItemName(name, candidate.name, bot?.registry));
    if (!item) continue;
    const permit = permitPlacement(ctx, item.name, preview);
    if (permit.ok) return { item, permit };
    denied ||= permit.reason || `${label}材料未获本次使用许可`;
  }
  if (denied) return { why: denied };
  const missing = `${label}名单里的方块包里都没有(${names.map(n => zhName(n)).join('、')})`;
  if (!scaffold) return { why: missing };
  const alternatives = carriedScaffoldCandidates(bot, items);
  const next = alternatives.length
    ? `随身另有可垫候选 ${alternatives.join('、')}，${scaffoldChangeHint(alternatives)}`
    : '可用 mc_bag {detail:"slots"} 核对随身槽位；若材料在随身容器里，先开容器并取到随身槽再用。存取步骤见 mc_help {skill:"take"}';
  return { why: `${missing}；本处未发起放置，区域放置权限未由此核实。${next}` };
}

/** A straight tower consumes one block per step. Only reject a known deficit
 * over visible air. A nearer ceiling may drop new support on the way up. */
export function towerStockGap(bot: Bot, ctx: SkillContext, feet: Cell, remaining: number): string | undefined {
  if (!Number.isSafeInteger(remaining) || remaining < 2 || ctx.escape?.active
      || bot.game?.gameMode === 'creative' || bot.entity?.onGround !== true
      || bot.currentWindow || !bot.inventory?.items || bot.health <= 10 || !bot.registry?.blocksByName
      || !inventoryReadConfirmed(bot) || ctx.inventorySynced?.() === false || heldInventoryCursor(bot)
      || siteAtCell(ctx, feet)) return;
  const names = scaffoldNames(ctx, bot);
  if (!names?.length) return;
  const amounts = new Map<string, number>();
  const custom = new Set<string>();
  for (const item of bot.inventory.items()) {
    const variant = item as ItemLike;
    if (variant.nbt || variant.componentMap?.size || variant.components?.length) custom.add(item.name);
    if (!Number.isSafeInteger(item.count) || item.count < 0) return;
    if (item.count) amounts.set(item.name, (amounts.get(item.name) ?? 0) + item.count);
  }
  const selected = names.filter(n => amounts.has(n));
  const count = (n: string) => amounts.get(n) ?? 0;
  const available = selected.reduce((sum, n) => sum + count(n), 0);
  // Bound ray work for long shafts. Fall back to the existing stepwise
  // checks whenever movement or new drops could materially change the result.
  if (available >= remaining || available >= 16 || bodyInWater(bot)) return;
  const danger = hazardTouch(bot);
  if (danger.touching || danger.submerged || danger.onFire) return;
  for (let dy = 1; dy <= available + 2; dy++) {
    const p = { ...feet, y: feet.y + dy };
    if (!observedBlock(bot, p) || !AIR_NAMES.has(blockAtCell(bot, p)?.name ?? '')) return;
  }
  // Preserve the specific reservation error. Never acquire a placement permit.
  const allowed = (n: string) => ctx.previewResourcePlacement?.(n)?.ok !== false;
  if (selected.some(n => !allowed(n))) return;
  const extra = isBuildModePathGuardActive(bot) ? [] :
    assessScaffoldMaterials([...amounts.keys()], bot.registry).accepted
      .filter(n => !names.includes(n) && !custom.has(n) && allowed(n)).sort((a,b) => count(b) - count(a)).slice(0,4);
  const missing = remaining - available;
  const short = missing - extra.reduce((sum,n) => sum + count(n), 0);
  const other = extra.length
    ? '名单外 ' + extra.map(n => n + '×' + count(n)).join('、')
      + (short > 0 ? '，连这些也用上仍差 ' + short + '。' : '，确认可消耗才考虑追加，别覆盖原名单。')
    : '';
  return '还需垫 ' + remaining + ' 格，名单内随身 ' + available + '，至少差 ' + missing + '。' + other
    + '仅按现有库存，未计途中掉落。'
    + '原地重试不会补料。先补材料或找出口，只需部分高度就缩短目标。'
    + (!available && !extra.length ? '可查 mc_bag {"detail":"storage"}；若材料在随身容器里，先开容器并取到随身槽再用。' : '');
}

function scaffoldChangeHint(candidates: readonly string[]): string {
  // Example only. Never implicitly replace the player's material policy.
  return `确认可消耗后可自行选择是否替换名单，示例 mc_policy ${JSON.stringify({ scaffold: [candidates[0]] })}`;
}

function carriedScaffoldCandidates(bot: Bot, items: readonly InvItem[]): string[] {
  if (!bot.registry?.blocksByName) return [];
  const carried = items.filter(item => item.count > 0).map(item => item.name);
  return assessScaffoldMaterials(carried, bot.registry).accepted.slice(0, 4);
}

/**
 * 插下去到服务端把新光照推回来之间有一拍,这段时间那一片读到的还是黑。
 * 离上一根火把这么近就不再判黑:原版火把光源 14、每格衰减 1,6 格外仍有 8。
 */
export const TORCH_SPACING = 6;
/** 亮度众数要按面连通漫 96 格,挖一块查一次不值;两秒一次跟得上走路的速度 */
export const LIGHT_CHECK_MS = 2_000;
/**
 * 火把先贴四面墙,贴不住才落到地上。
 * 竖井里脚下那一格就是下一铲,插在地上一挖就跟着掉;墙上那根整条井都留得住。
 */
export const TORCH_FACES: readonly BlockFace[] = ['north', 'south', 'west', 'east', 'up'];

/** 一次技能执行期间的维持条件账:做成几次、上一次没做成是为什么 */
export class Upkeep {
  private padded = 0;
  private lit = 0;
  private litName = 'torch';
  private lastTorch: Cell | null = null;
  /**
   * 上次补光失败的格；与只记录成功的 lastTorch 分开去重。
   * 脚下格改变后失效，不使用时间冷却。
   */
  private lastLightMiss: Cell | null = null;
  private lastLightCheck = 0;
  private readonly missed = new Map<UpkeepKind, string>();

  constructor(private readonly bot: Bot, private readonly ctx: SkillContext) {}

  /** 垫脚格只有在回读确认为所用材料后才计入完成。 */
  async footing(cell: Cell, noReferenceHint?: string): Promise<boolean> {
    // 身体占据的放置格会被服务端拒绝，须在发包前检查 occupiedByMe。
    if (occupiedByMe(this.bot, cell)) {
      this.missed.set('footing', `${cellText(cell)} 是我自己站着的那一格,人在里面放不进方块`);
      return false;
    }
    const site = siteAtCell(this.ctx, cell);
    if (site) {
      this.missed.set('footing', siteRefusalText(site, cell));
      return false;
    }
    // 只擦进去几厘米也拒。退半步是这一格唯一的自救,退不开就点名,不发那一包
    if (hitboxBlocks(this.bot, cell) && !(await stepOffCell(this.bot, this.ctx, cell))) {
      this.missed.set('footing', `${cellText(cell)} 被我自己的身子压着一角,退不开半步,放不进方块`);
      return false;
    }
    const stock = permittedStockFor(this.bot, scaffoldNames(this.ctx, this.bot), '垫脚', this.ctx);
    if ('why' in stock) {
      this.missed.set('footing', stock.why);
      return false;
    }
    let outcome: CellPlacement | undefined;
    try {
      await this.bot.equip(stock.item, 'hand');
      outcome = await tryPlaceIntoCell(this.bot, cell, stock.item.name, this.ctx);
    } finally {
      await stock.permit.finish(outcome?.kind === 'placed');
    }
    if (outcome.kind !== 'placed') {
      const reason = outcome.kind === 'deferred' ? outcome.error.message
        : outcome.kind === 'no-reference' ? `${cellText(cell)} 放置时没有可贴的实心面，本次未发包；${noReferenceHint ?? '可另选参照或路线'}`
        : `尝试用${zhName(stock.item.name)}填充 ${cellText(cell)}，未确认放置成功；回读：${blockAtCell(this.bot, cell)?.name ?? '区块未加载'}。可另选实心参照或路线`;
      this.missed.set('footing', reason);
      return false;
    }
    this.padded++;
    return true;
  }

  /** 上不去 → 跳起来把方块垫到自己脚下。占位的是谁由 `padFailure` 点名 */
  async climb(): Promise<boolean> {
    // 垫的是脚这一格(jumpPlaceBelow 跳起来往 feet 里放),判的也是它
    const feet = feetOf(this.bot);
    const site = siteAtCell(this.ctx, feet);
    if (site) {
      this.missed.set('climb', siteRefusalText(site, feet));
      return false;
    }
    const stock = permittedStockFor(this.bot, scaffoldNames(this.ctx, this.bot), '垫脚', this.ctx);
    if ('why' in stock) {
      this.missed.set('climb', stock.why);
      return false;
    }
    let placed = false;
    const proof = prepareTemporaryScaffoldPlacement(this.bot, blockAtCell(this.bot, feet));
    try {
      await this.bot.equip(stock.item, 'hand');
      placed = await jumpPlaceBelow(this.bot, this.ctx, stock.item.name);
      const support = blockAtCell(this.bot, feet);
      if (placed && support) recordTemporaryScaffold(this.bot, proof, support);
    } finally {
      await stock.permit.finish(placed);
    }
    if (!placed) {
      this.missed.set('climb', padFailure(this.bot));
      return false;
    }
    return true;
  }

  /**
   * 连通区域光照众数 ≤1 时补光，与快照的黑暗判据一致。
   * avoid 标出接下来要挖的格，不能用作火把支撑面。
   * dig 场合补光；travel 场合仅在 lightWhen 为 anywhere 时补光。
   */
  async light(avoid?: (c: Cell) => boolean, occasion: LightOccasion = 'dig'): Promise<void> {
    if (this.ctx.noLight) return;
    if (occasion === 'travel' && (this.ctx.policy?.get().lightWhen ?? 'dig') !== 'anywhere') return;
    const names = lightNames(this.ctx, this.bot.registry);
    if (!names) return;
    const now = Date.now();
    if (now - this.lastLightCheck < LIGHT_CHECK_MS) return;
    this.lastLightCheck = now;
    const feet = feetOf(this.bot);
    if (this.lastTorch && chebyshev(feet, this.lastTorch) < TORCH_SPACING) return;
    if (this.lastLightMiss && cellKeyOf(this.lastLightMiss) === cellKeyOf(feet)) return;
    if (!isDark(sampleLight(this.bot, isNight(this.bot.time?.timeOfDay ?? 0)))) return;
    const occupied = blockAtCell(this.bot, feet);
    if (occupied && names.some((name) => matchPlacedMaterialName(this.bot, name, occupied.name))) {
      this.lastTorch = feet;
      return;
    }
    // 与 build 共用 boundingBox 为 block 的占位判据；耕地和塌落沙砾可能落在脚下取整格内。
    if (occupied && occupied.boundingBox === 'block') {
      this.lastLightMiss = feet;
      this.missed.set('light', `我站的这一格 ${occupantText(this.bot, feet)},火把插不进去`);
      return;
    }
    const synced = () => !this.bot.currentWindow && !this.bot.inventory?.selectedItem
      && inventoryReadConfirmed(this.bot) && this.ctx.inventorySynced?.() !== false;
    if (!synced()) return;
    const stock = permittedStockFor(this.bot, names, '照明', this.ctx);
    if ('why' in stock) {
      this.missed.set('light', stock.why);
      return;
    }
    let on: BlockFace | null = null;
    try {
      await this.bot.equip(stock.item, 'hand');
      for (const f of TORCH_FACES) {
        if (!synced() || this.bot.heldItem?.name !== stock.item.name) {
          this.missed.set('light', '主手未确认拿稳火把，停止补光');
          return;
        }
        if (avoid?.(refCellOf(feet, f))) continue;
        on = await placeIntoCell(this.bot, feet, stock.item.name, this.ctx, f);
        if (on) break;
      }
    } finally {
      await stock.permit.finish(on !== null);
    }
    if (!on) {
      this.lastLightMiss = feet;
      this.missed.set('light', `拿${zhName(stock.item.name)}放了,四面墙和脚下都没贴住`);
      return;
    }
    // 有意插下去的那一根由这里点名报数,不能再被贴成「路上垫脚/搭路用掉了」
    forgetPlaced(this.bot, feet);
    this.lit++;
    this.litName = stock.item.name;
    this.lastTorch = feet;
    this.lastLightMiss = null;
  }

  /** 上一次没做成是为什么;这一趟没试过就是空串 */
  why(kind: UpkeepKind): string {
    return this.missed.get(kind) ?? '';
  }

  /**
   * 做过的事进收工回执。`climb` 不在这里 —— 它的次数就是调用方自己的进度数
   * (塔的格数、爬到露天上来的格数),再报一遍就是同一件事说两遍。
   */
  tally(): string[] {
    const out: string[] = [];
    if (this.padded > 0) out.push(`路上有 ${this.padded} 格没底,垫上了`);
    if (this.lit > 0) out.push(`顺手插了 ${this.lit} 根${zhName(this.litName)}`);
    const darkWhy = this.missed.get('light');
    if (darkWhy) out.push(`有一段黑着没插上:${darkWhy}`);
    return out;
  }
}

/**
 * 一格放不上时,那一格里现在是什么。
 *
 * 六面都试过还是没放上,原因几乎总在这一格自己身上:火把、墙上火把、树苗、作物这些
 * 没有碰撞箱、`classify` 当空格,可服务端顶不掉,放几次都白搭。回执必须点名占位的是谁——
 * 只说"剩 1 格放不上"读不出下一步该拆什么。
 */
export function occupantOf(bot: Bot, c: Cell): string {
  const b = blockAtCell(bot, c);
  if (!b) return '区块没加载';
  if (b.name === 'air') return '仍是空气,未确认放置成功;该读数不证明保护或管制';
  return `现在是${zhName(b.name)}`;
}

export function occupantText(bot: Bot, c: Cell): string {
  return `${cellText(c)} ${occupantOf(bot, c)}`;
}

/** Readback geometry is evidence; it is not an inferred server permission verdict. */
export function placementReadback(bot: Bot, c: Cell): string {
  const below = { x: c.x, y: c.y - 1, z: c.z };
  const b = blockAtCell(bot, below);
  return `${occupantText(bot, c)};下方 ${cellText(below)} `
    + (b ? `${zhName(b.name)},collision=${JSON.stringify(b.shapes ?? null)}` : '未加载,支撑未知');
}

/**
 * 多格家具的占位:床横着占两格、门与高草竖着占两格。
 *
 * 不维护表——从 minecraft-data 的方块状态推:`part:head/foot` = 横向两格(16 种床),
 * `half:upper/lower` = 纵向两格(30 种门/高草/大蕨/向日葵…)。
 * 楼梯活板门那 76 种的 `half` 是 `top/bottom`,只占半格,两个值集合交集为 0,不会误判。
 */
export type Footprint = 'single' | 'horizontal' | 'vertical';

export function footprintOf(bot: Bot, material: string): Footprint {
  const def = (bot.registry.blocksByName as Record<string, { states?: Array<{ name: string; values?: string[] }> } | undefined>)[material];
  for (const s of def?.states ?? []) {
    if (s.name === 'part' && s.values?.includes('head')) return 'horizontal';
    if (s.name === 'half' && s.values?.includes('upper')) return 'vertical';
  }
  return 'single';
}

/** 一格能不能让东西占进去:空着(或能被顶掉),且脚下踩得住 */
export function footFree(bot: Bot, c: Cell): boolean {
  const b = blockAtCell(bot, c);
  return b != null && b.boundingBox !== 'block';
}

/**
 * 多格家具放不下时的现场:附近哪些位置的占位是**够的**。
 * 她从快照里看不到"哪儿有连续两格空位",只能靠一次次试——这是照实回报,不是代她决定。
 */
export function footprintScene(bot: Bot, center: Cell, material: string, fp: Footprint): string[] {
  const R = 8;
  const label = zhName(material);
  const fits: Array<{ text: string; d: number }> = [];
  const me = bot.entity?.position ?? { x: center.x, y: center.y, z: center.z };
  const pairs: Array<[number, number, number]> = fp === 'vertical'
    ? [[0, 1, 0]]
    : [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]];
  for (let dx = -R; dx <= R; dx++) {
    for (let dy = -2; dy <= 2; dy++) {
      for (let dz = -R; dz <= R; dz++) {
        const a = { x: center.x + dx, y: center.y + dy, z: center.z + dz };
        if (!footFree(bot, a)) continue;
        if (!solidAt(bot, { x: a.x, y: a.y - 1, z: a.z })) continue;
        for (const [ox, oy, oz] of pairs) {
          const b = { x: a.x + ox, y: a.y + oy, z: a.z + oz };
          if (!footFree(bot, b)) continue;
          if (fp === 'horizontal' && !solidAt(bot, { x: b.x, y: b.y - 1, z: b.z })) continue;
          fits.push({
            text: `${cellText(a)}+${cellText(b)}`,
            d: Math.hypot(a.x + 0.5 - me.x, a.y - me.y, a.z + 0.5 - me.z),
          });
          break;
        }
      }
    }
  }
  const how = fp === 'vertical' ? '上下连续两格空、脚下实心' : '横着连续两格空、脚下都实心';
  if (fits.length === 0) return [`${R} 格内没有${how}的位置,放不下${label}`];
  // 候选只按距离排序，不作位置优劣推荐。
  fits.sort((p, q) => p.d - q.d);
  const shown = fits.slice(0, FOOTPRINT_SPOTS_MAX);
  return [
    `${label}要占两格。${R} 格内${how}的位置有 ${fits.length} 处:${shown.map((f) => f.text).join('、')}`
    + (fits.length > shown.length ? `(共 ${fits.length} 处,按远近取前 ${shown.length})` : ''),
  ];
}

/** Bounded, read-only alternatives to a standing light. Points are
 * destination cells, not their support. A visible face is not a permit. */
export function standingLightCandidates(
  bot: Bot, target: Cell, material: string,
  allow?: (cell: Cell, material: string) => boolean,
): Cell[] {
  const item = material.replace(/^minecraft:/u, '');
  const at = bot.entity?.position;
  if (!at || ![at.x,at.y,at.z].every(Number.isFinite) || ![target.x,target.y,target.z].every(Number.isSafeInteger)
    || !['torch','soul_torch','copper_torch'].includes(item)
    || Math.hypot(at.x-target.x-.5, at.y-target.y, at.z-target.z-.5)>7) return [];
  const nearby: {cell: Cell; distance: number}[] = [];
  // Start with same-height neighbours. Limit narrow-phase ray tests
  // even in an obstructed room or across a column boundary.
  for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) {
    const x = target.x+dx, z = target.z+dz;
    for (const y of [target.y, target.y+1, target.y-1]) {
      if (!dx && !dz && y===target.y) continue; // A ground anchor can be one below the actual air cell.
      const cell = {x,y,z}, distance = Math.hypot(x+.5-at.x, y-at.y, z+.5-at.z);
      if (distance>PLACE_REACH || hitboxBlocks(bot,cell)) continue;
      const slot = blockAtCell(bot,cell);
      if (!slot || !AIR_NAMES.has(slot.name)) continue;
      const support = usableReferenceForMaterial(bot,cell,'up',item);
      if (!support || isGroundedFacilityBlock(support.name) || support.name.endsWith('_fence')
          || support.name.endsWith('_wall') || support.name.endsWith('_gate') || support.name.endsWith('_door')) continue;
      nearby.push({cell,distance:distance+Math.abs(y-target.y)});
    }
  }
  const result:Cell[] = [];
  for (const {cell} of nearby.sort((a,b)=>a.distance-b.distance).slice(0,12)) {
    if (!usableVisibleReference(bot,cell,'up',PLACE_REACH,item) || allow && !allow(cell,item)) continue;
    result.push(cell);
    if (result.length===2) break;
  }
  return result;
}

/**
 * 指定单格已被占时，报告附近实测为空、脚下有支撑的候选格。
 * 这是几何读数，不声称服务端保护许可或放置动作一定成功。
 */
export function singlePlaceScene(bot: Bot, center: Cell, material: string): string[] {
  const R = 5;
  const me = bot.entity?.position ?? { x: center.x, y: center.y, z: center.z };
  const fits: Array<{ cell: Cell; d: number }> = [];
  for (let dx = -R; dx <= R; dx++) {
    for (let dz = -R; dz <= R; dz++) {
      for (const dy of [0, -1, 1]) {
        const cell = { x: center.x + dx, y: center.y + dy, z: center.z + dz };
        const block = blockAtCell(bot, cell);
        // 没有碰撞箱的装饰物仍占据方块格；这里只报告已经读到的空气。
        if (!block || !AIR_NAMES.has(block.name)) continue;
        if (!solidAt(bot, { x: cell.x, y: cell.y - 1, z: cell.z })) continue;
        if (materialCollides(bot, material) && hitboxBlocks(bot, cell)) continue;
        fits.push({ cell, d: Math.hypot(cell.x + 0.5 - me.x, cell.y - me.y, cell.z + 0.5 - me.z) });
      }
    }
  }
  if (fits.length === 0) return [`${R} 格内没读到脚下有支撑的空位；请换地方或先清障`];
  fits.sort((a, b) => a.d - b.d);
  const shown = fits.slice(0, FOOTPRINT_SPOTS_MAX);
  return [`${R} 格内实测几何空位 ${fits.length} 处:${shown.map((f) => cellText(f.cell)).join('、')}`
    + (fits.length > shown.length ? `(按距离只列前 ${shown.length} 处)` : '')
    + `；仅是空位，是否放成以实际回读为准；未生效后可查询保护原因`];
}

/** 候选位置一次列几处;排序判据是离她多远,越靠前越近 */
export const FOOTPRINT_SPOTS_MAX = 5;

/** 一处要放的地方:落点那一格,以及她指名的贴面(没指名 = null,由执行器挑) */
export interface BuildSpot { cell: Cell; face: BlockFace | null; targetState?: string; inBlueprint?: boolean }

// A room may only have a doorway on its far side. For furniture near floor
// level, require a proven route to a real click face on the first approach.
// Keep elevated masonry and other work on the existing scaffold-capable path.
function roomPlacement(spot: BuildSpot, material: string, start: Cell): boolean {
  return spot.inBlueprint === true && isGroundedFacilityBlock(material)
    && Math.abs(start.y - spot.cell.y) <= 1;
}

/**
 * build 的两种入参落到同一批落点上:贴面形态给的是(参照方块,面),落点由这一对算出来;
 * 格子清单/形状形态给的是落点本身,贴哪一面由执行器挑。
 */
export function buildSpots(bot: Bot, call: PlaceCall & { state?: string }): BuildSpot[] {
  const spots: BuildSpot[] = [];
  const stateOpt = call.state ? { targetState: call.state } : {};
  if ('on' in call) {
    const refs = resolveAnchors(call.on.map((o) => o.at), feetOf(bot));
    if (!Array.isArray(refs)) throw new SkillBlocked(refs.error);
    for (const [i, ref] of refs.entries()) {
      spots.push({ cell: cellOnFace(ref, call.on[i].face), face: call.on[i].face, ...stateOpt });
    }
  } else {
    for (const cell of shapeCells(bot, call.shape, call.anchors, call.fill, BUILD_CELL_CAP)) {
      spots.push({ cell, face: null, ...stateOpt });
    }
  }
  const seen = new Set<string>();
  return spots.filter((s) => {
    const k = cellKeyOf(s.cell);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/**
 * Near an occluded target, GoalPlaceBlock's generic ray can accept the current
 * stance or an unusable face. Search a bounded walk-only route for a different
 * stance with the actual material/face constraints, then walk to its feet cell.
 * This runs BEFORE the placement. It never retries a sent or uncertain click.
 */
async function walkToPlacementFace(bot: Bot, spot: BuildSpot, ctx: SkillContext, material: string,
  history: ReturnType<typeof placementApproach>, onDestination: (at: Cell) => void): Promise<boolean> {
  const pf = bot.pathfinder;
  const { cell } = spot;
  const start = bot.entity.position.floored();
  if (!pf?.movements || typeof pf.getPathFromTo !== 'function' || pf.goal != null
    || bot.entity.onGround !== true || (bot as Bot & { vehicle?: unknown }).vehicle || occupiedByMe(bot, cell)) return false;
  checkAbort(ctx);
  const inScope = captureTemporaryScaffoldScope(bot);
  const before = blockAtCell(bot, cell);
  if (!before) throw new SkillBlocked('当前施工格未加载，不尝试换位放置', [], 'local', 'target-not-ready');
  const faces = orderedPlacementFaces(planBlockPlacement(spot.targetState), spot.face ?? undefined, material);
  const clickable = (eye?: Cell) => faces.some(f => usableVisibleReference(bot, cell, f, 4.6, material, eye));
  const goal = new goals.GoalNear(cell.x, cell.y, cell.z, PLACE_REACH);
  goal.isEnd = node => {
    if ((node.x === start.x && node.z === start.z)
      || (node.x === cell.x && node.z === cell.z)
      || Math.abs(node.y - start.y) > (history.retry ? 3 : 1)
      || Math.hypot(node.x - cell.x, node.z - cell.z) > 5 || history.excluded(node)) return false;
    const feet = new Vec3(node.x, node.y, node.z);
    return dryLanding(bot, feet) && !nearLavaAt(bot, feet)
      && clickable(feet.offset(.5, currentEyeHeight(bot), .5));
  };
  const restoreParkour = withParkourSuspended(bot);
  const release = walkOnlyPath(bot);
  try {
    // getPathTo would replace the live pathfinder context. Only consume a
    // complete, short route from the independent iterator, never a partial.
    // Nearby furniture behind a wall can require walking around to an
    // entrance. Bound total work and yield between slices; reach and sight
    // are checked from the destination rather than from the original feet.
    const movements = pf.movements;
    const room = roomPlacement(spot, material, start);
    const detourSteps = room || history.retry ? 28 : 16;
    const slices = room ? 12 : history.retry ? 8 : 4;
    const search = pf.getPathFromTo(movements, bot.entity.position, goal, {
      timeout: 15 * slices, tickTimeout: 16, optimizePath: false, searchRadius: detourSteps,
    });
    let plan: PartiallyComputedPath | undefined;
    for (let slice = 0; slice < slices; slice++) {
      plan = search.next().value?.result;
      if (plan?.status !== 'partial') break;
      await yieldPlacementSearch();
      checkAbort(ctx);
      if (!inScope() || pf.movements !== movements || pf.goal != null || !start.equals(bot.entity.position.floored())) {
        throw new SkillBlocked('施工换位探路中身体、形势或世界已变化，先复核现场', [], 'local', 'execution-context-changed');
      }
    }
    if (plan?.status !== 'success' || plan.path.length > detourSteps || plan.path.some(step =>
      step.toBreak.length || step.toPlace.length || step.parkour)) return false;
    const dest = plan.path.at(-1);
    if (!dest || !goal.isEnd(dest)) return false;
    checkAbort(ctx);
    onDestination(dest);
    ctx.diag?.write({ lane: 'skill', event: 'build-stance-detour', taskId: ctx.taskId,
      msg: '参照面受阻，沿已核实的步行路线换站位后复核', data: { target: cell, start,
        stance: { x: dest.x, y: dest.y, z: dest.z }, steps: plan.path.length, replan: history.retry } });
    await gotoGoalOnce(bot, new goals.GoalBlock(dest.x, dest.y, dest.z), ctx, Math.max(3_500, plan.path.length * 350));
    checkAbort(ctx);
    if (!inScope()) throw new SkillBlocked('施工换位期间世界或连接已变化', [], 'local', 'execution-context-changed');
    const after = blockAtCell(bot, cell);
    if (!after || before.stateId !== after.stateId || before.name !== after.name) {
      throw new SkillBlocked('施工换位时目标格已变化，先重新核验，未发出放置', [], 'local', 'target-not-ready');
    }
    if (!dryLanding(bot, bot.entity.position.floored()) || nearLavaAt(bot, bot.entity.position.floored())
      || hitboxBlocks(bot, cell) || !clickable()) {
      throw new SkillBlocked('施工换位后实测仍无可点击面，未发出放置', [], 'local', 'target-not-visible');
    }
    return true;
  } catch (err) {
    // A rejected goto can race a world switch. Never treat a stale route
    // as a placement miss and continue to another cell in the new world.
    if (!(err instanceof Aborted) && !inScope()) {
      throw new SkillBlocked('施工换位期间世界或连接已变化', [], 'local', 'execution-context-changed');
    }
    throw err;
  } finally {
    release();
    restoreParkour();
  }
}

/**
 * 走到"放得上这一格"的位置。落脚点不能选在要填的那一格里:GoalNear(c,2) 常把人送到
 * 目标格上站着,服务端随即以"那儿有个玩家"拒掉这一次放置。GoalPlaceBlock 的 `isStandingIn`
 * 把脚与脑袋两格都算作站在里面,并按视线求交挑落脚点,与服务端那一次射线判定同口径。
 */
export async function gotoPlaceable(
  bot: Bot, s: BuildSpot, ctx: SkillContext, onBlocked?: (cause: unknown) => void, occludedMaterial?: string,
): Promise<boolean> {
  // GoalPlaceBlock 的 faces 是"参照方块相对落点的方位",与面向量正好反向;
  // 不指名面时由它自己兜六个面。facing 也一律兜默认(不限朝向)
  const opts: Record<string, unknown> = { range: PLACE_REACH, LOS: true };
  if (s.face) {
    const [dx, dy, dz] = BLOCK_FACES[s.face];
    opts.faces = [new Vec3(-dx, -dy, -dz)];
  } else if (s.targetState) {
    const guidance = planBlockPlacement(s.targetState);
    if (guidance?.preferredFaces?.length) {
      opts.faces = guidance.preferredFaces.map((f) => {
        const [dx, dy, dz] = BLOCK_FACES[f];
        return new Vec3(-dx, -dy, -dz);
      });
    }
    if (guidance?.half) opts.half = guidance.half;
  }
  const world = (bot.world && typeof (bot.world as { getBlock?: unknown }).getBlock === 'function')
    ? bot.world
    : ({ getBlock: (pos: Vec3) => bot.blockAt(pos) } as unknown as Bot['world']);
  const placementGoal = () => new goals.GoalPlaceBlock(
    new Vec3(s.cell.x, s.cell.y, s.cell.z), world,
    opts as unknown as ConstructorParameters<typeof goals.GoalPlaceBlock>[2],
  );
  if (flightState(bot).flying) {
    checkAbort(ctx);
    const goal = placementGoal();
    // The upstream node test adds a ground-cell offset; airborne positions need the actual eyes.
    const eyeHeight = (bot.entity as typeof bot.entity & { eyeHeight?: number }).eyeHeight ?? 1.62;
    const atEye = bot.entity.position.offset(0, eyeHeight, 0);
    const face = (goal as typeof goal & {
      getFaceAndRef(position: Vec3): { face: Vec3; to: Vec3; ref: Vec3 } | null;
    }).getFaceAndRef(atEye);
    if (!hitboxBlocks(bot, s.cell) && face !== null) return true;
    throw new SkillBlocked(
      `当前悬停位置放不到 ${cellText(s.cell)}；先用 flight 调整空中位置，或 land 落地后再施工`,
    );
  }
  // A route failure is scoped to the physical target, not the submitting task.
  // Even on retry we probe again: a newly opened door may be far from the target.
  const here = feetOf(bot);
  const room = occludedMaterial && roomPlacement(s, occludedMaterial, here);
  const history = occludedMaterial && typeof bot.pathfinder?.getPathFromTo === 'function'
    && Math.hypot(here.x - s.cell.x, here.y - s.cell.y, here.z - s.cell.z) <= (room ? 12 : PLACE_REACH + 2)
    ? placementApproach(bot, s.cell, occludedMaterial) : undefined;
  let destination: Cell | undefined;
  try {
    if (history && occludedMaterial) {
      if (await walkToPlacementFace(bot, s, ctx, occludedMaterial, history, at => { destination = at; })) {
        history.clear();
        return true;
      }
      if (history.retry) {
        throw new PlacementRouteBlocked('复查未找到可安全步行且看得见参照面的新站位，已跳过原失败路线。先沿现有入口换到内侧或补其它可达格', false);
      }
      if (room) {
        throw new SkillBlocked('未找到能走到并看清指定贴面的室内站位，未尝试隔墙放置。先核对入口或补其它可达格',
          [], 'local', 'pathfinder-no-path');
      }
    }
    await gotoGoal(bot, placementGoal(), ctx);
    history?.clear();
    return true;
  } catch (err) {
    if (err instanceof Aborted || (err instanceof SkillBlocked
      && (err.code === 'navigation-location-changed' || err.code === 'execution-context-changed'))) throw err;
    checkAbort(ctx);
    const routing = err instanceof Wedged || (err instanceof SkillBlocked && err.source === 'local'
      && !(err instanceof PlacementRouteBlocked)
      && (!err.code || ['pathfinder-planning-stalled', 'control-no-progress', 'pathfinder-no-path',
        'route-timeout', 'route-obstructed', 'target-not-visible'].includes(err.code)));
    if (history && routing) {
      const canReplan = history.failed(destination);
      const where = destination ? '站位 ' + cellText(destination) : '当前路线';
      onBlocked?.(new PlacementRouteBlocked(where + ' 受阻，' + (canReplan ? '下次重新探查其他站位' : '先换施工面')
        + '。' + err.message, canReplan, err instanceof Wedged ? 'control-no-progress' : err.code));
    } else onBlocked?.(err);
    return false;
  }
}

/** 那一格现在是我自己占着的(脚或脑袋) */
export function occupiedByMe(bot: Bot, c: Cell): boolean {
  const f = feetOf(bot);
  return f.x === c.x && f.z === c.z && (f.y === c.y || f.y + 1 === c.y);
}

/** 玩家碰撞箱:0.6 见方、1.8 高,以脚下坐标为底面中心 */
export const PLAYER_HALF_WIDTH = 0.3;
export const PLAYER_HEIGHT = 1.8;
/** 「刚好贴着格子边」不算重叠:碰撞箱与方块共面时原版放得进去 */
export const HITBOX_EPS = 1e-3;

/**
 * 实体碰撞箱与格子擦边也算重叠，原版 isUnobstructed 会拒绝放置。
 * occupiedByMe 的中心格判断不足以覆盖宽 0.6 格的身体跨入邻格。
 */
export function hitboxBlocks(bot: Bot, c: Cell): boolean {
  const p = bot.entity?.position;
  if (!p) return false;
  const w = PLAYER_HALF_WIDTH;
  const e = HITBOX_EPS;
  return p.x - w < c.x + 1 - e && p.x + w > c.x + e
    && p.z - w < c.z + 1 - e && p.z + w > c.z + e
    && p.y < c.y + 1 - e && p.y + PLAYER_HEIGHT > c.y + e;
}

/**
 * 放下去会不会占住身位。原版只对**有碰撞箱**的方块查 `isUnobstructed`:火把、树苗、
 * 地毯这些放在自己身上照样成,不该为它们绕路。方块表里查不到这个名字(物品 id 与
 * 方块 id 不同名的那几样)时按占位算。
 */
export function materialCollides(bot: Bot, material: string): boolean {
  const byName = bot.registry.blocksByName as Record<string, { boundingBox?: string } | undefined>;
  const item = material.replace(/^minecraft:/, '');
  return byName[item === 'redstone' ? 'redstone_wire' : item]?.boundingBox !== 'empty';
}

/** Block collision top height within its own cell (0 when empty/no shapes). */
export function blockShapeTop(block: { shapes?: ReadonlyArray<readonly number[]> } | null | undefined): number {
  if (!block?.shapes?.length) return 0;
  let top = 0;
  for (const s of block.shapes) {
    if (Array.isArray(s) && typeof s[4] === 'number' && s[4] > top) top = s[4];
  }
  return top;
}

/**
 * 站得进人:这一格与它上面一格都容得下身子,脚下有实心底,三格都不是液体。
 * 岩浆的 boundingBox 是 empty,液体判据缺一格就等于把人往里送;多层积雪 (layers>=5) 同样有 >=0.5 碰撞盒。
 */
export function standableCell(bot: Bot, c: Cell): boolean {
  const feet = blockAtCell(bot, c);
  const head = blockAtCell(bot, { x: c.x, y: c.y + 1, z: c.z });
  const below = blockAtCell(bot, { x: c.x, y: c.y - 1, z: c.z });
  if (!feet || !head || !below) return false;
  if (feet.boundingBox !== 'empty' || head.boundingBox !== 'empty' || below.boundingBox !== 'block') return false;
  if (blockShapeTop(feet) >= 0.5 || blockShapeTop(head) >= 0.1) return false;
  return !LIQUIDS.has(feet.name) && !LIQUIDS.has(head.name) && !LIQUIDS.has(below.name);
}

/**
 * 身子擦进了要放的那一格时,退到哪一格去。按「退开之后不再重叠」排序,只收站得住的。
 *
 * 候选只取同层四邻:上下两层要么是要放的那一格本身、要么得先垫先挖,不属于"退半步"。
 */
export function stepOffCandidates(bot: Bot, c: Cell): Cell[] {
  const feet = feetOf(bot);
  return [
    { x: feet.x + 1, y: feet.y, z: feet.z }, { x: feet.x - 1, y: feet.y, z: feet.z },
    { x: feet.x, y: feet.y, z: feet.z + 1 }, { x: feet.x, y: feet.y, z: feet.z - 1 },
  ]
    // 站在格子正中时半宽 0.3 够不到一格开外,只要不与 `c` 同列就不会再重叠
    .filter((s) => !(s.x === c.x && s.z === c.z))
    .filter((s) => standableCell(bot, s))
    .sort((a, b) => Math.hypot(b.x - c.x, b.z - c.z) - Math.hypot(a.x - c.x, a.z - c.z));
}

/**
 * 把身子从 `c` 里挪出来。已经不重叠时直接 true;挪不开时 false,由调用方点名。
 *
 * 走的是寻路一格(GoalBlock),不是按方向键:方向键会和寻路器抢控制权,而这一步
 * 常发生在寻路器正挂着目标的时候。
 */
export async function stepOffCell(bot: Bot, ctx: SkillContext, c: Cell): Promise<boolean> {
  if (!hitboxBlocks(bot, c)) return true;
  for (const spot of stepOffCandidates(bot, c).slice(0, 2)) {
    checkAbort(ctx);
    try {
      await gotoGoal(bot, new goals.GoalBlock(spot.x, spot.y, spot.z), ctx);
    } catch (err) {
      if (err instanceof Aborted) throw err;
      continue;
    }
    if (!hitboxBlocks(bot, c)) return true;
  }
  return !hitboxBlocks(bot, c);
}

/** 放方块:只放贴得住的格,近的先;轮到自己站的那格就跳起来垫脚下,顶在脑袋上就先挪开一步 */
/** 几何试算报告目标区域内登记过的工作站和容器，仅报事实，不阻止操作。 */
export function stationNotes(bot: Bot, ctx: SkillContext, cells: readonly Cell[]): string[] {
  const recs = ctx.chests?.inCells(dimensionOf(bot), cells) ?? [];
  return recs.map((r) => {
    const what = zhName(chestBlockName(r));
    const origin = r.placedAt !== undefined
      ? `你${ctx.clock ? ` ${ctx.clock(r.placedAt)}` : ''}放的`
      : '你开过的';
    const inside = r.items.length > 0 ? `,里面:${contentsText(r.items)}` : '';
    return `这片罩住了${origin}${what} (${r.x}, ${r.y}, ${r.z})${inside}。`;
  });
}

/**
 * 放置结果以目标格的服务端回读为准；`bot.placeBlock` resolve 不代表服务端已接受
 * （已在 mineflayer-fixes 里包成"回读确认才算数"）。
 */
/** 无法放置工作站时，说明所放物品、用途及可尝试的下一步。 */
export function placeNoSpotText(bot: Bot, block: string, station: Station | null): string {
  const what = zhName(block);
  const left = invCount(bot, (n) => n === block || n.endsWith(`_${block}`));
  if (station) return `包里还有 ${left} 个${what}。脚边同层或低一格没有可直接点到的安全放置面。` +
    '先找附近现成工作站，或挪到实地边。只需一个能点到的空格和下方永久支撑，不要为此徒手挖整间或长隧道；保留地板。';
  return `要放的是${what}(包里还有 ${left} 个),但脚边一圈八格没有可放的空位。先挪到一块开阔的平地，保留地面。`;
}

/** 刚放下的那条船在哪儿:只认落点附近 4 格内的,别把水面上远处那条报成这一条 */
export function nearestBoat(bot: Bot, near: Cell): Cell | null {
  const at = new Vec3(near.x + 0.5, near.y, near.z + 0.5);
  let best: Cell | null = null;
  let bestD = 4;
  for (const id of Object.keys(bot.entities)) {
    const e = bot.entities[id];
    if (!e?.position || !/boat|raft/.test(e.name ?? '')) continue;
    const d = e.position.distanceTo(at);
    if (d >= bestD) continue;
    bestD = d;
    // 实体坐标取整用 floor:船停在 x=1.5 时它就在 (1,…) 这一格,round 会报成隔壁那格
    best = { x: Math.floor(e.position.x), y: Math.floor(e.position.y), z: Math.floor(e.position.z) };
  }
  return best;
}

/**
 * 垫脚材料名单；显式空名单返回 null，表示禁用。
 * 未设置时使用 policy.defaults()，与寻路器共用 cfg.scaffoldBlocks；未接 World 才用 FALLBACK_DEFAULTS。
 */
export function scaffoldNames(ctx: SkillContext, bot?: Bot): string[] | null {
  const listed = ctx.policy?.get().scaffold;
  if (listed && listed.length === 0) return null;
  const names = listed ?? (ctx.policy?.defaults() ?? FALLBACK_DEFAULTS).scaffold;
  // 重力方块剔掉,与寻路器那一半同源(bridge 给 scafoldingBlocks 时也剔):垫下去失去支撑
  // 就整块落地,垫不住。分叉的代价是受阻回执把沙砾、红沙当合法垫脚料原样念给她。
  const usable = assessScaffoldMaterials(names, bot?.registry).accepted;
  if (usable.length === 0) return null;
  // 建筑模式隔离期间（非脱困）：强制收口到专用泥土类垫脚，杜绝 Upkeep.footing/climb 在施工/清场时用圆石或木板垫脚。
  if (bot && !ctx.escape?.active && isBuildModePathGuardActive(bot)) {
    const dedicated = usable.filter((n) => isBuildModePathScaffold(n));
    for (const extra of BUILD_MODE_PATH_SCAFFOLDS) {
      if (!dedicated.includes(extra) && assessScaffoldMaterials([extra], bot.registry).accepted.length > 0) {
        dedicated.push(extra);
      }
    }
    return dedicated.length > 0 ? dedicated : null;
  }
  const sites = activeSites(ctx);
  if (sites.length === 0) return usable;
  const me = bot?.entity?.position;
  const nearMaterials = new Set<string>();
  const farMaterials = new Set<string>();
  for (const site of sites) {
    const box = siteBox(site, site.anchor!);
    const near = !ctx.escape?.active && me !== undefined && me !== null
      && me.x >= box.min[0] - 6 && me.x <= box.max[0] + 6
      && me.y >= box.min[1] - 4 && me.y <= box.max[1] + 6
      && me.z >= box.min[2] - 6 && me.z <= box.max[2] + 6;
    for (const step of site.plan.steps) {
      if (near) nearMaterials.add(step.item);
      else farMaterials.add(step.item);
    }
  }
  // 紧邻在建工地（6 格内且非脱困）硬禁止拿工地建材当垫脚；远距工地维持软降位，避免野外普通行动被远处蓝图卡死。
  const filtered = nearMaterials.size > 0
    ? usable.filter((n) => !nearMaterials.has(n))
    : usable;
  if (filtered.length === 0) {
    const fallback = [...BUILD_MODE_PATH_SCAFFOLDS].filter(
      (n) => !nearMaterials.has(n) && assessScaffoldMaterials([n], bot?.registry).accepted.length > 0,
    );
    return fallback.length > 0 ? fallback : [];
  }
  if (farMaterials.size === 0) return filtered;
  return [...filtered.filter((n) => !farMaterials.has(n)), ...filtered.filter((n) => farMaterials.has(n))];
}

/**
 * 在建的蓝图工地:已绑定锚点、游标还没走完的那些。
 *
 * 它们同时是三条规矩的取数口(全部只管"垫",不管走、挖、有意放置):工地建材垫脚
 * 降位(`scaffoldNames`)、工地体积禁垫(`siteAtCell`)。
 */
export function activeSites(ctx: SkillContext): BlueprintSite[] {
  const desk = ctx.blueprints?.();
  if (!desk) return [];
  const out: BlueprintSite[] = [];
  for (const key of desk.keys()) {
    const site = desk.get(key);
    if (site && site.anchor && site.cursor < site.plan.steps.length) out.push(site);
  }
  return out;
}

/** 在建工地要用到的物品名 */
export function siteMaterials(ctx: SkillContext): Set<string> {
  const out = new Set<string>();
  for (const site of activeSites(ctx)) {
    for (const step of site.plan.steps) out.add(step.item);
  }
  return out;
}

/** 工地体积:锚点到锚点 + 尺寸 − 1,含端点两格 */
export function siteBox(site: BlueprintSite, anchor: PositionXYZ): { min: PositionXYZ; max: PositionXYZ } {
  const s = site.blueprint.size_xyz;
  return { min: [...anchor], max: [anchor[0] + s[0] - 1, anchor[1] + s[1] - 1, anchor[2] + s[2] - 1] };
}

export function inBox(box: { min: PositionXYZ; max: PositionXYZ }, c: { x: number; y: number; z: number }): boolean {
  return c.x >= box.min[0] && c.x <= box.max[0]
    && c.y >= box.min[1] && c.y <= box.max[1]
    && c.z >= box.min[2] && c.z <= box.max[2];
}

/**
 * 返回垫脚或搭路落点所在的工地，无命中时为 null。
 * 蓝图施工与显式放置不使用此约束。
 */
export function siteAtCell(ctx: SkillContext, cell: { x: number; y: number; z: number }): BlueprintSite | null {
  // escape.active 时允许在工地内垫脚；临时放置仍由严格来源台账跟踪。
  if (ctx.escape.active) return null;
  return siteAtCellAnywhere(ctx, cell);
}

/** 不带自救豁免的原判定:surface 数「为脱困垫进工地几块」用它 */
export function siteAtCellAnywhere(ctx: SkillContext, cell: { x: number; y: number; z: number }): BlueprintSite | null {
  for (const site of activeSites(ctx)) {
    if (inBox(siteBox(site, site.anchor!), cell)) return site;
  }
  return null;
}

export function siteRefusalText(site: BlueprintSite, cell: { x: number; y: number; z: number }): string {
  return `${cellText(cell)} 在蓝图「${site.key}」工地里,不垫（若该蓝图已完工或不再续建，可用 mc_blueprint 清除/解绑，或改用显式 build 搭台阶）`;
}

/** 插一根用哪些;`null` = 这条关着 */
export function lightNames(ctx: SkillContext, registry?: Bot['registry']): string[] | null {
  const wanted = ctx.policy?.get().light ?? (ctx.policy?.defaults() ?? FALLBACK_DEFAULTS).light;
  const filtered = torchList(wanted, registry);
  return filtered.length ? filtered : null;
}

/**
 * 在邻格脚下垫一块,好让脚边放置有实心底。只垫一格,不自动连铺。
 *
 * 只走四个正方向。斜角贴不住:参照方块是脚下那一格,而 mineflayer 把面向量按
 * y→z→x 折成单轴(`generic_place.js` 的 `vectorToDirection`),`(1,0,1)` 发出去
 * 是"+z 面",服务端把方块放在 `stand+(0,0,1)`,回读却盯着 `stand+(1,0,1)` ——
 * 必然回读不到,还在别处留一块。
 */
export async function padAdjacent(bot: Bot, ctx: SkillContext, block: string, station: Station | null): Promise<boolean> {
  const stock = permittedStockFor(bot, scaffoldNames(ctx, bot), '垫脚', ctx);
  // 垫脚是"腾位置"这条路的最后一手:它也走不通时,受阻文案要说的是整件事
  // (在放什么、为谁放、该怎么办),不是"垫脚料没有"这半句
  if ('why' in stock) {
    throw new SkillBlocked(`${placeNoSpotText(bot, block, station)}(想就地垫一格腾位置也不行:${stock.why})`);
  }
  let placed = false;
  try {
    const me = bot.entity.position.floored();
    const stand = bot.blockAt(me.offset(0, -1, 0));
    if (!stand || stand.boundingBox !== 'block') return false;
    await bot.equip(stock.item, 'hand');
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      checkAbort(ctx);
      const spot = me.offset(dx, 0, dz);
      const at = bot.blockAt(spot);
      const below = bot.blockAt(spot.offset(0, -1, 0));
      if (!at || at.name !== 'air' || !below || below.boundingBox === 'block') continue;
      // 落的是 spot 下面那一格;在建工地体积里不垫
      if (siteAtCell(ctx, { x: spot.x, y: spot.y - 1, z: spot.z })) continue;
      if (!canClickBlockFace(bot, stand.position, { x: dx, y: 0, z: dz }, 4.6)) continue;
      const proof = prepareTemporaryScaffoldPlacement(bot, below);
      try {
        await bot.placeBlock(stand, new Vec3(dx, 0, dz));
      } catch {
        continue;
      }
      await sleep(200);
      const now = bot.blockAt(spot.offset(0, -1, 0));
      if (now && now.boundingBox === 'block') {
        recordTemporaryScaffold(bot, proof, now);
        placed = true;
        return true;
      }
    }
    return false;
  } finally {
    await stock.permit.finish(placed);
  }
}

/**
 * 脚边八选一放一块。**只给 craft/smelt 内部用**:她说的是"合成木镐",
 * 工作台放哪不在她的意图里,World 自己找地方是机械兜底。
 * 她显式指定位置的 place/use 不走这条,那条路的位置由她定。
 *
 * 兜底本身没错,错在它是哑的:放成之后把这一条从 `placedLedger` 摘掉,
 * 由调用方在回执里点名报出来(craft 的 `made`、smelt 的自备工作站一句)。
 * 台账剩下的才是寻路器垫脚/搭路的耗材。
 */
export function isGroundedStationSupport(
  bot: Bot,
  below: ReturnType<Bot['blockAt']>,
  ctx?: Pick<SkillContext, 'scaffolds'>,
): boolean {
  return Boolean(below && below.boundingBox === 'block' && !isAnyTemporaryScaffoldCell(bot, below.position, ctx));
}

export async function placeBlockNearby(
  bot: Bot,
  block: string,
  ctx: SkillContext,
  pad = false,
  /** 这一块是为哪一族工作站放的;受阻文案据此说清"为谁放"(null = 没有上文) */
  station: Station | null = null,
): Promise<{ x: number; y: number; z: number; name: string; block: NonNullable<ReturnType<Bot['blockAt']>> }> {
  const item = bot.inventory.items().find((i) => i.name === block || i.name.endsWith(`_${block}`));
  if (!item) throw new SkillBlocked(`包里没有${zhName(block)}`);
  if (station !== null && typeof bot.blockAt === 'function' && bodyInWater(bot)) {
    const left = invCount(bot, (n) => n === block || n.endsWith(`_${block}`));
    throw new SkillBlocked(
      `当前泡在水里，无法在水中放置${station.label}（包里还有 ${left} 个）；请勿在水中 excavate 或 build 垫脚，先返回已确认的干燥岸点站稳后再合成。`,
    );
  }
  const stillInScope = captureTemporaryScaffoldScope(bot);
  await equipHandConfirmed(bot, item, () => checkAbort(ctx));
  const me = bot.entity.position.floored();
  let tried = 0;
  let lastError = '';
  let vanished = false;
  let skippedScaffold = 0;
  let skippedPavement: string | undefined;
  const isDirectStationSlot = (at: NonNullable<ReturnType<Bot['blockAt']>>): boolean =>
    AIR_NAMES.has(at.name)
    || isVanillaPlaceReplaceable(at.name)
    || (at.name === 'snow' && blockShapeTop(at) === 0);
  const matchesStationBlock = (now: ReturnType<Bot['blockAt']>): boolean =>
    Boolean(now && (now.name === block || now.name.endsWith(`_${block}`)));
  const ringOffsets: ReadonlyArray<readonly [number, number]> = [
    [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1],
  ];
  // A player can be standing on the only block left after clearing a room.
  // A bench one level down sits flush with that block. Never dig, pad, cover a
  // facility, or use a submerged, unsupported or hidden spot in this fallback.
  const lowerSlot = (spot: Vec3): boolean => {
    const at = bot.blockAt(spot);
    const above = bot.blockAt(spot.offset(0, 1, 0));
    const below = bot.blockAt(spot.offset(0, -1, 0));
    return !!(at && above && below && AIR_NAMES.has(at.name) && AIR_NAMES.has(above.name)
      && !isGroundedFacilityBlock(below.name) && isGroundedStationSupport(bot, below, ctx)
      && blockShapeTop(below) === 1 && canClickBlockFace(bot, below.position, { x: 0, y: 1, z: 0 }, 4.6));
  };
  // _genericPlace 不代发潜行状态；须先按 sneak，避免右键参照方块触发交互。
  bot.setControlState('sneak', true);
  try {
    // 同层优先，工作站再试低一格的稳定地板，最后才清除同层的轻杂物。
    const passes = station ? ['direct', 'lower', 'clutter'] : ['direct', 'clutter'];
    for (const pass of passes) {
      const allowDigClutter = pass === 'clutter';
      for (const [dx, dz] of ringOffsets) {
        checkAbort(ctx);
        const spot = me.offset(dx, pass === 'lower' ? -1 : 0, dz);
        const reserved=pavingConflict(bot,'place',spot,block);
        if (reserved) { skippedPavement=reserved; continue; }
        if (pass === 'lower' && !lowerSlot(spot)) continue;
        let at = bot.blockAt(spot);
        const below = bot.blockAt(spot.offset(0, -1, 0));
        if (!at || !below || below.boundingBox !== 'block') continue;
        const direct = isDirectStationSlot(at);
        const diggableClutter = allowDigClutter && !direct && isReplaceableClutter(at.name)
          && breakPermissionNote(bot, at) === null && typeof bot.dig === 'function';
        if (!direct && !diggableClutter) continue;
        if (!canClickBlockFace(bot, below.position, { x: 0, y: 1, z: 0 }, 4.6)) continue;
        if (isAnyTemporaryScaffoldCell(bot, below.position, ctx)) {
          skippedScaffold++;
          continue;
        }
        if (diggableClutter) {
          bot.setControlState('sneak', false);
          try {
            await digBlock(bot, at, ctx);
          } catch (err) {
            if (err instanceof Aborted || !stillInScope()) throw err;
            lastError = zhErrorText((err as Error).message);
            bot.setControlState('sneak', true);
            continue;
          }
          bot.setControlState('sneak', true);
          at = bot.blockAt(spot);
          if (!at || !isDirectStationSlot(at)) continue;
          const reItem = bot.inventory.items().find((i) => i.name === block || i.name.endsWith(`_${block}`));
          if (reItem) await equipHandConfirmed(bot, reItem, () => checkAbort(ctx));
        }
        // 服务端撤回物品后应报告持有物失配,避免将其误报为位置不可放置。
        const held = bot.heldItem;
        if (!held || (held.name !== block && !held.name.endsWith(`_${block}`))) {
          ctx.diag?.write({
            lane: 'skill', event: 'place-not-held', taskId: ctx.taskId,
            msg: `要放${zhName(block)},手上却是${held ? zhName(held.name) : '空的'}`,
            data: { block, held: held?.name ?? null, inv: invCount(bot, (n) => n === block) },
          });
          throw new SkillBlocked(
            `要放${zhName(block)},手上却是${held ? zhName(held.name) : '空的'}(包和服务器对不上)`,
          );
        }
        tried++;
        try {
          await placeWithDispatch(bot, below, 'up', undefined, () => {
            checkAbort(ctx);
            if (!stillInScope()) throw new SkillBlocked('放置工作站前连接或世界已变化');
            const reserved=pavingConflict(bot,'place',spot,block);
            if (reserved) throw new SkillBlocked(reserved,[],'local','protection-denied');
            if (pass === 'lower' && (!lowerSlot(spot) || bodyInWater(bot))) {
              throw new SkillBlocked('低一格的工作站位置已不再适用，重新确认地面');
            }
            if (!isGroundedStationSupport(bot, bot.blockAt(spot.offset(0, -1, 0)), ctx)) {
              throw new SkillBlocked('放置工作站前支撑已变化，请选稳定的永久实心地面');
            }
          });
        } catch (err) {
          if (err instanceof Aborted || !stillInScope()) throw err;
          lastError = zhErrorText((err as Error).message);
          continue;
        }
        // 回读:服务端认了才算放下了
        await sleep(200);
        const now = bot.blockAt(spot);
        if (now && (matchesStationBlock(now) || (AIR_NAMES.has(at.name) && now.name !== 'air'))) {
          ctx.diag?.write({
            lane: 'skill', event: 'place-ok', taskId: ctx.taskId,
            msg: `${zhName(now.name)}放在了 (${spot.x}, ${spot.y}, ${spot.z})`,
            data: { block, spot: { x: spot.x, y: spot.y, z: spot.z }, readBack: now.name, tried },
          });
          forgetPlaced(bot, spot);
          return { x: spot.x, y: spot.y, z: spot.z, name: now.name, block: now };
        }
        vanished = true;
        ctx.diag?.write({
          lane: 'skill', event: 'place-vanished', taskId: ctx.taskId,
          msg: `${zhName(block)}放置没报错,回读 (${spot.x}, ${spot.y}, ${spot.z}) 仍是${now ? zhName(now.name) : '空气'}`,
          data: { block, spot: { x: spot.x, y: spot.y, z: spot.z }, held: invCount(bot, (n) => n === block) },
        });
      }
      if (tried > 0) break;
    }
  } finally {
    bot.setControlState('sneak', false);
  }
  const left = invCount(bot, (n) => n === block || n.endsWith(`_${block}`));
  const stock = `包里还有 ${left} 个`;
  if (vanished) {
    throw new SkillBlocked(`放了${zhName(block)},回读那一格还是空气,服务端没认。${stock}`);
  }
  if (tried > 0) {
    throw new SkillBlocked(`脚边 ${tried} 个位置都放不下${zhName(block)}(${lastError || '放置被拒'})。${stock}`);
  }
  if (station !== null || skippedScaffold > 0) {
    if (station !== null && bodyInWater(bot)) {
      throw new SkillBlocked(
        `当前泡在水里，无法在水中放置${station.label}（${stock}）；请勿在水中 excavate 或 build 垫脚，先返回已确认的干燥岸点站稳后再合成。`,
      );
    }
    if (skippedPavement) throw new SkillBlocked(skippedPavement,[],'local','protection-denied');
    const why = skippedScaffold > 0
      ? '脚边仅有临时垫脚可借力，为防设施悬空或卡死支撑，不在临时垫脚上放工作站'
      : '脚边没有稳定的永久实心落脚地面，不会为了放工作站凭空在半空伸临时垫脚';
    throw new SkillBlocked(`${placeNoSpotText(bot, block, station)}(${why}，先下到或走到实心平整地面)`);
  }
  if (pad) {
    const padded = await padAdjacent(bot, ctx, block, station);
    if (padded) return placeBlockNearby(bot, block, ctx, false, station);
  }
  throw new SkillBlocked(placeNoSpotText(bot, block, station));
}

/** 一族工作站:认哪些方块、回执里怎么称呼、一座都没有时往哪指 */
export type Station = { kinds: readonly string[]; label: string; hint: string };

/** 合成要的那一座 */
export const CRAFTING_STATION: Station = {
  kinds: ['crafting_table'], label: '工作台', hint: '先 craft 一个工作台(4 块木板)',
};

/** 烧炼要的那一座;哪种炉子能烧哪样由服务端说了算,这里只是"找个炉子" */
export const FURNACE_STATION: Station = {
  kinds: ['furnace', 'smoker', 'blast_furnace'], label: '炉子', hint: '先 craft 一个熔炉(8 个圆石)',
};

/** 走不到的工作站属于本次连接的现场事实；短期避开，到期或重连后可重试。 */
const stationFailures = new WeakMap<Bot, Map<string, number>>();
const STATION_RETRY_MS = 120_000;

function stationFailureKey(bot: Bot, at: { x: number; y: number; z: number; name: string }): string {
  return `${readWorldIdentity(bot).key ?? dimensionOf(bot)}:${at.name}:${at.x},${at.y},${at.z}`;
}

export function findStations(
  bot: Bot,
  range: number,
  kinds: readonly string[],
): Array<{ x: number; y: number; z: number; name: string; d: number }> {
  const ids = kinds
    .map((n) => (bot.registry.blocksByName as Record<string, { id: number } | undefined>)[n]?.id)
    .filter((id): id is number => id !== undefined);
  if (ids.length === 0) return [];
  const me = bot.entity.position;
  const out: Array<{ x: number; y: number; z: number; name: string; d: number }> = [];
  for (const p of bot.findBlocks({ matching: ids, maxDistance: range, count: 16 })) {
    const b = bot.blockAt(p);
    if (!b) continue;
    out.push({ x: p.x, y: p.y, z: p.z, name: b.name, d: p.distanceTo(me) });
  }
  out.sort((a, b) => a.d - b.d);
  return out;
}

export type StationAt = {
  x: number; y: number; z: number;
  name: string;
  block: NonNullable<ReturnType<Bot['blockAt']>>;
  /** 用了哪一座、包里还剩几个:这一步在世界里做的事,由调用方原样写进回执 */
  note: string;
  /** 这一座是这一步自备放下的(已入容器账本,placedAt 可查) */
  placed: boolean;
};

/**
 * 优先使用可及的现成工作站，否则就地放自备工作站；没有自备时才走向现成工作站。
 * 回执报告现成位置、距离和库存；自备工作站由 note 单独报告，不计寻路耗材。
 */
export async function ensureStation(
  bot: Bot,
  station: Station,
  ctx: SkillContext,
  // skip 报出「这一座为什么不能用」(比如炉子还烧着别的);null = 能用。
  // 被跳过的事实全部进回执/受阻文案——跳过是事实判断(它干不了这活),不是权衡
  opts?: { skip?: (c: { x: number; y: number; z: number }) => string | null },
): Promise<StationAt> {
  checkAbort(ctx);
  const { kinds, label, hint } = station;
  const stock = (): number => kinds.reduce((n, k) => n + invCount(bot, (x) => x === k), 0);
  const skipped: string[] = [];
  const failures = stationFailures.get(bot) ?? new Map<string, number>();
  stationFailures.set(bot, failures);
  const candidates: ReturnType<typeof findStations> = [];
  const canInteractNow = (c: { x: number; y: number; z: number }): boolean =>
    bot.entity.position.distanceTo(new Vec3(c.x + 0.5, c.y + 0.5, c.z + 0.5)) <= PLACE_REACH
    && interactionBlockVisible(bot, c);
  for (const s of findStations(bot, 32, kinds)) {
    const why = opts?.skip?.(s) ?? null;
    if (why) { skipped.push(why); continue; }
    const until = failures.get(stationFailureKey(bot, s)) ?? 0;
    if (until > Date.now() && !canInteractNow(s)) {
      skipped.push(`${label} (${s.x}, ${s.y}, ${s.z}) 上次走不过,${Math.ceil((until - Date.now()) / 1000)} 秒内先试别处`);
      continue;
    }
    if (until > 0) failures.delete(stationFailureKey(bot, s));
    candidates.push(s);
  }
  const near = candidates[0] ?? null;
  const nearWhere = near ? `(${near.x}, ${near.y}, ${near.z}),约 ${Math.round(near.d)} 格外` : null;
  const carried = kinds.find((k) => invCount(bot, (n) => n === k) > 0) ?? null;
  // Euclidean proximity can put a station under a protected floor ahead of an
  // accessible station. Prefer a confirmed existing route, using precisely the
  // same interaction goal as execution. Probes never mark a station unreachable.
  // Bound planning work; unknown/partial results retain the original fallback.
  let walking: (typeof candidates)[number] | undefined;
  if (!carried && ctx.probeRoutes && !candidates.some(canInteractNow)) {
    const deadline = performance.now() + 1000;
    for (const candidate of candidates) {
      checkAbort(ctx);
      if (performance.now() >= deadline) break;
      const probe = ctx.probeRoutes(candidate,
        new GoalVisibleBlockReach(bot, candidate, PLACE_REACH), ['walk'])
        ?.find(p => p.profile === 'walk');
      if (probe?.status === 'complete' && probe.breaks === 0 && probe.place === 0) {
        walking = candidate;
        candidates.splice(candidates.indexOf(candidate), 1);
        candidates.unshift(candidate);
        break;
      }
    }
  }
  // 只有“距离在 4 格内且看得见”的工作站才免走动，防止隔着泥土/楼板直接选用脚下炉子。
  candidates.sort((a, b) => Number(canInteractNow(b)) - Number(canInteractNow(a)));
  let attempted = false;
  for (const candidate of candidates) {
    if (carried !== null && !canInteractNow(candidate)) break;
    attempted = true;
    const release = candidate === walking ? walkOnlyPath(bot) : () => {};
    try {
      await approachContainer(bot, () => reachCell(bot, candidate, ctx, { preserveTerrainWhenObstructed: true }), label);
    } catch (err) {
      checkAbort(ctx);
      if (!(err instanceof SkillBlocked)) throw err;
      // Inventory/hand prerequisites do not improve by trying every station.
      // Return the real cause so queued recovery can run; do not mark the
      // station itself unreachable or blacklist it after inventory changes.
      if (err instanceof ContainerWaterApproachBlocked || err.code === 'interaction-hand-unavailable') throw err;
      failures.set(stationFailureKey(bot, candidate), Date.now() + STATION_RETRY_MS);
      skipped.push(`${label} (${candidate.x}, ${candidate.y}, ${candidate.z}) 走不过去:${err.message}`);
      continue;
    } finally {
      release();
    }
    const block = bot.blockAt(new Vec3(candidate.x, candidate.y, candidate.z));
    if (block && kinds.includes(block.name)) {
      ctx.diag?.write({
        lane: 'craft', event: 'station-reuse', taskId: ctx.taskId,
        msg: `用现成的${zhName(block.name)} (${candidate.x}, ${candidate.y}, ${candidate.z})`,
        data: { at: { x: candidate.x, y: candidate.y, z: candidate.z }, name: block.name, dist: candidate.d, carried: stock() },
      });
      const where = `(${candidate.x}, ${candidate.y}, ${candidate.z}),约 ${Math.round(candidate.d)} 格外`;
      return {
        x: candidate.x, y: candidate.y, z: candidate.z, name: block.name, block, placed: false,
        note: (skipped.length > 0 ? `${skipped.join(';')};` : '') + (carried !== null && candidate.d <= PLACE_REACH
          ? `用了手边现成的${zhName(block.name)} ${where}(包里还有 ${stock()} 个,没动)`
          : `包里没有${label},走过去用了现成的那个 ${where}`),
      };
    }
    skipped.push(`${label} (${candidate.x}, ${candidate.y}, ${candidate.z}) 到了却已不在`);
  }
  if (!carried) {
    throw new SkillBlocked((skipped.length > 0 ? `${skipped.join(';')};` : '') + (near || skipped.length > 0
      ? `目前没有可走到的${label},包里也没有。${hint}，或找另一座`
      : `32 格内没有${kinds.map((k) => zhName(k)).join('或')},包里也没有。${hint}`));
  }
  const spot = await placeBlockNearby(bot, carried, ctx, false, station);
  if (spot.name !== carried) {
    throw new SkillBlocked(`要放${zhName(carried)},那一格回读到的是${zhName(spot.name)},没放成`);
  }
  // 自备工作站按 placedAt 登记，同时记入本人自建账本 works（便于后续归属识别与主动清理）。
  ctx.chests?.rememberStation(dimensionOf(bot), spot, spot.name, Date.now());
  ctx.works?.note(dimensionOf(bot), spot.x, spot.y, spot.z, {
    kind: 'built',
    block: spot.name,
    site: null,
    world: readWorldIdentity(bot).key,
  });
  return {
    x: spot.x, y: spot.y, z: spot.z, name: spot.name, block: spot.block, placed: true,
    note: (skipped.length > 0 ? `${skipped.join(';')};` : '') + `放下了一个${zhName(spot.name)} (${spot.x}, ${spot.y}, ${spot.z})(包里还有 ${stock()} 个;` +
      `${nearWhere ? `附近现成的那个在 ${nearWhere},这趟${attempted ? '没走到' : '没去'}` : `32 格内没有可用的现成${label}`})`,
  };
}

