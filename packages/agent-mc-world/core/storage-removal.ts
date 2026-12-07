import { AsyncLocalStorage } from 'node:async_hooks';
import type { Bot } from 'mineflayer';
import { CHEST_BLOCKS, FURNACE_BLOCKS, type ChestRecord } from './chests.ts';
import { zhName } from './names.ts';
import { SkillBlocked, checkAbort } from './skill-context.ts';
import { readWorldIdentity } from './world-scope.ts';
import { droppedStackOf } from './terrain.ts';

type Block = NonNullable<ReturnType<Bot['blockAt']>>;
type Cell = { x: number; y: number; z: number };
type ActionContext = { aborted(): boolean; abortedBy?(): string | null };
const storageNames = new Set<string>([
  ...CHEST_BLOCKS, ...FURNACE_BLOCKS, 'hopper', 'dispenser', 'dropper', 'brewing_stand',
  'crafter', 'chiseled_bookshelf', 'decorated_pot', 'lectern', 'jukebox',
]);

export function isStorageBlock(name: string): boolean { return storageNames.has(name.replace(/^minecraft:/, '')); }

interface Intent {
  bot: Bot;
  block: Block;
  key: string | null;
  dimension: string | null;
  revision: number;
  ctx: ActionContext;
  consumed: boolean;
}
const activeRemovals = new WeakSet<Bot>();
const currentRemoval = new AsyncLocalStorage<Intent>();

/** Explicit one-cell intent expires as soon as the single dig call returns. */
export async function withStorageRemoval<T>(bot: Bot, block: Block, ctx: ActionContext, action: () => Promise<T>): Promise<T> {
  checkAbort(ctx);
  if (!isStorageBlock(block.name)) throw new SkillBlocked('storage:remove 指定的格子不是储物容器');
  if (activeRemovals.has(bot)) throw new SkillBlocked('上一笔主动拆除尚未结束');
  const { key, dimensionType, revision } = readWorldIdentity(bot);
  const intent = { bot, block, key, dimension: dimensionType, revision, ctx, consumed: false };
  activeRemovals.add(bot);
  try {
    return await currentRemoval.run(intent, action);
  } finally {
    intent.consumed = true;
    activeRemovals.delete(bot);
  }
}

/** Called at the confirmed dig boundary, immediately before native Mineflayer can send a packet. */
export function assertStorageDigAllowed(bot: Bot, block: Block): void {
  if (!isStorageBlock(block.name)) return;
  const intent = currentRemoval.getStore();
  const world = readWorldIdentity(bot);
  const pos = block.position;
  if (!intent || intent.bot !== bot || intent.consumed || intent.key !== world.key || intent.dimension !== world.dimensionType
    || intent.revision !== world.revision || !intent.block.position.equals(pos)
    || intent.block.name !== block.name || intent.block.stateId !== block.stateId
    || bot.pathfinder?.isMining?.() === true) {
    throw new SkillBlocked(`(${pos.x}, ${pos.y}, ${pos.z}) 的${zhName(block.name)}是储物容器，已保留；主动拆除请单格 excavate storage:"remove"`);
  }
  checkAbort(intent.ctx);
  intent.consumed = true;
}

export function storageRemovalDropNote(bot: Bot, cell: Cell, beforeIds: ReadonlySet<string>): string {
  const items = Object.entries(bot.entities ?? {}).flatMap(([id, entity]) => {
    if (beforeIds.has(id) || !entity.position || Math.hypot(entity.position.x - cell.x - 0.5,
      entity.position.y - cell.y - 0.5, entity.position.z - cell.z - 0.5) > 3) return [];
    const stack = droppedStackOf(entity, bot.registry.items);
    return stack ? [`${zhName(stack.name)}×${stack.count}`] : [];
  });
  return items.length
    ? `拆除后附近新见掉落 ${items.slice(0, 8).join('、')}${items.length > 8 ? `等 ${items.length} 堆` : ''}`
    : '拆除后未确认附近新掉落';
}


/** Compare net inventory gains only. Drops, the old reading and deposits are independent evidence. */
export function storageRecoveryNote(name: string, record: ChestRecord | undefined, partner: Cell | null,
  before: ReadonlyMap<string, number>, after: ReadonlyMap<string, number>): string {
  const next = '搬家需以新址开箱核对为准，可用 mc_bag detail:storage + at 查记录';
  if (partner) return `原大箱已拆分，重看另一半 (${partner.x},${partner.y},${partner.z})。${next}`;
  if (name === 'ender_chest') return '末影箱内容按账号共享，另开末影箱核对';
  if (name.endsWith('shulker_box')) return `潜影盒可携物，核对盒子入包和重放后的内容。${next}`;
  if (!record?.observedAt || (record.name ?? 'chest') !== name) return '旧内容未知，核对附近掉落和背包。' + next;
  if (!record.items.length) return '上次读到空箱。' + next;
  const totals = new Map<string, number>();
  for (const item of record.items) totals.set(item.name, (totals.get(item.name) ?? 0) + item.count);
  const gaps: string[] = [];
  for (const [id, count] of totals) {
    const gained = Math.max(0, (after.get(id) ?? 0) - (before.get(id) ?? 0));
    const missing = count - Math.max(0, gained - Number(id === name));
    if (missing > 0) gaps.push(`${zhName(id)}×${missing}`);
  }
  return (gaps.length
    ? `对照上次读数，背包净增尚未覆盖 ${gaps.slice(0, 5).join('、')}${gaps.length > 5 ? '等 ' + gaps.length + ' 类' : ''}，核对地面与已转存物资，不能据此断定丢失。`
    : '背包净增覆盖上次读数，物品来源未核实。') + next;
}
