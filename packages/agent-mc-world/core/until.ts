/**
 * 早停名单:find 与 tunnel 声明的 `until`,把类别名摊成方块 id,一路上撞见就收工。
 *
 * 只认名单与判定,收不收工由技能自己决定。
 */
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { UNTIL_CATEGORIES } from './skills.ts';
import { matchBlockIds } from './travel.ts';
import { canSeeBlockAt } from './terrain.ts';
import { zhName } from './names.ts';
import { observedBlock } from './perception-sight.ts';
import { blockToolData, harvestToolNames, minHarvestTool } from './tools.ts';
import { itemsInReach } from './inventory.ts';
import { cellKeyOf, cellText } from './cell-facts.ts';

/**
 * `until` 的早停名单 → 方块 id 集合。
 *
 * `#类别` 先探一次 registry 的 tag 数据面(本仓库钉住的版本没有这一面,留着是为了
 * 将来有了就自动走过去),取不到落到 `UNTIL_CATEGORIES` 那几个内置类别。
 * 认不出的名字不抛错 —— 早停是这一单的副条件,它认不出来不该把整步判死;
 * 认不出哪几个由回执点名(静默吃掉参数是这条链上最贵的一类失败)。
 */
export function untilBlockIds(bot: Bot, until: readonly string[]): { ids: number[]; unknown: string[] } {
  const byName = bot.registry.blocksByName as Record<string, { id: number; name: string }>;
  const tags = (bot.registry as unknown as { blockTags?: Record<string, string[]> }).blockTags;
  const ids = new Set<number>();
  const unknown: string[] = [];
  for (const raw of until) {
    const name = raw.replace(/^minecraft:/, '');
    if (name.startsWith('#')) {
      const bare = name.slice(1);
      const tagged = tags && Object.hasOwn(tags, bare) ? tags[bare] : tags?.[`minecraft:${bare}`];
      if (tagged) {
        for (const n of tagged) {
          const b = byName[n.replace(/^minecraft:/, '')];
          if (b) ids.add(b.id);
        }
        continue;
      }
      const pred = Object.hasOwn(UNTIL_CATEGORIES, bare) ? UNTIL_CATEGORIES[bare] : undefined;
      if (!pred) { unknown.push(name); continue; }
      for (const b of Object.values(byName)) if (pred(b.name)) ids.add(b.id);
      continue;
    }
    const matched = matchBlockIds(bot, name);
    if (matched.length === 0) { unknown.push(name); continue; }
    for (const id of matched) ids.add(id);
  }
  return { ids: [...ids], unknown };
}

/** `until` 命中的那一格 */
export interface UntilHit { x: number; y: number; z: number; what: string; name?: string }

/** 同种暴露或已挖目标的分组汇总，方便决定工具等级与是否就地 `collect` */
export interface UntilVeinSummary {
  name: string;
  what: string;
  count: number;
  nearest: { x: number; y: number; z: number };
  needTool: string | null;
}

const UNTIL_SCAN_CANDIDATE_CAP = 256;
const UNTIL_VISIBLE_HIT_CAP = 32;

function isUntilBlockVisible(bot: Bot, p: { x: number; y: number; z: number }): boolean {
  return (typeof (bot as { canSeeBlock?: unknown }).canSeeBlock === 'function'
    && typeof (bot.world as { raycast?: unknown } | undefined)?.raycast === 'function'
    && canSeeBlockAt(bot, p)) || observedBlock(bot, p);
}

function findCandidatePositions(bot: Bot, ids: readonly number[], radius: number): Vec3[] {
  if (ids.length === 0) return [];
  if (typeof bot.findBlocks === 'function') {
    return bot.findBlocks({ matching: [...ids], maxDistance: radius, count: Infinity });
  }
  if (radius > 6 || typeof bot.blockAt !== 'function' || !bot.entity?.position) return [];
  const idSet = new Set(ids);
  const pos = bot.entity.position;
  const cx = Math.floor(pos.x);
  const cy = Math.floor(pos.y);
  const cz = Math.floor(pos.z);
  const r = Math.ceil(radius);
  const r2 = radius * radius;
  const hits: Array<{ p: Vec3; d2: number }> = [];
  for (let dx = -r; dx <= r; dx++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dz = -r; dz <= r; dz++) {
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 > r2) continue;
        const p = new Vec3(cx + dx, cy + dy, cz + dz);
        const b = bot.blockAt(p, false);
        if (b && idSet.has(b.type)) hits.push({ p, d2 });
      }
    }
  }
  hits.sort((a, b) => a.d2 - b.d2);
  return hits.map((h) => h.p);
}

/**
 * 周身有没有碰到早停名单里的东西。
 *
 * 只认看得见的目标，与 find/collect 共用同一条物理视线规则。findBlocks 可查到埋在墙后的目标，
 * 但未露出的目标不能成为 tunnel 的终点，否则后续 collect 无法接手；同时结合六面可见判定
 * 避免狭长巷道/螺旋梯脚边的墙面矿石被单条中心射线漏判。
 */
export function untilHit(bot: Bot, ids: readonly number[], radius: number): UntilHit | null {
  if (ids.length === 0) return null;
  const found = findCandidatePositions(bot, ids, radius);
  const p = found.find((q) => isUntilBlockVisible(bot, q));
  if (!p) return null;
  const name = bot.blockAt(p)?.name ?? 'unknown';
  return { x: p.x, y: p.y, z: p.z, what: zhName(name), name };
}

/**
 * 列出周身视野内所有露出的早停目标（按由近到远），可选排除进入动作前已可见的旧位置。
 */
export function visibleUntilHits(
  bot: Bot,
  ids: readonly number[],
  radius: number,
  excludeKeys?: ReadonlySet<string>,
): UntilHit[] {
  if (ids.length === 0) return [];
  const found = findCandidatePositions(bot, ids, radius);
  const out: UntilHit[] = [];
  let scanned = 0;
  for (const q of found) {
    if (++scanned > UNTIL_SCAN_CANDIDATE_CAP || out.length >= UNTIL_VISIBLE_HIT_CAP) break;
    if (excludeKeys?.has(cellKeyOf(q))) continue;
    if (!isUntilBlockVisible(bot, q)) continue;
    const name = bot.blockAt(q)?.name ?? 'unknown';
    out.push({ x: q.x, y: q.y, z: q.z, what: zhName(name), name });
  }
  return out;
}

/** 按方块类型汇总矿脉块数、最近坐标以及当前随身工具是否够级收获。 */
export function summarizeUntilHits(bot: Bot, hits: readonly UntilHit[]): UntilVeinSummary[] {
  const groups = new Map<string, UntilVeinSummary>();
  const pos = bot.entity?.position;
  const distance = (p: { x: number; y: number; z: number }) =>
    pos ? Math.hypot(p.x + 0.5 - pos.x, p.y + 0.5 - pos.y, p.z + 0.5 - pos.z) : Infinity;
  const bagItems = typeof bot.inventory?.items === 'function' ? itemsInReach(bot) : null;
  for (const hit of hits) {
    const key = hit.name ?? hit.what;
    const existing = groups.get(key);
    if (existing) {
      existing.count++;
      if (distance(hit) < distance(existing.nearest)) {
        existing.nearest = { x: hit.x, y: hit.y, z: hit.z };
      }
      continue;
    }
    let needTool: string | null = null;
    if (hit.name && bagItems && bot.registry) {
      const harvest = harvestToolNames(bot, blockToolData(bot, hit.name));
      if (harvest.length > 0 && !bagItems.some((item) => item.count > 0 && harvest.includes(item.name))) {
        needTool = minHarvestTool(bot, hit.name);
      }
    }
    groups.set(key, {
      name: hit.name ?? key,
      what: hit.what,
      count: 1,
      nearest: { x: hit.x, y: hit.y, z: hit.z },
      needTool,
    });
  }
  return [...groups.values()];
}

export function formatUntilVeinSummary(groups: readonly UntilVeinSummary[], limit = 4): string {
  const text = groups.slice(0, limit).map((g) => {
    const idTag = g.name && g.name !== g.what ? `(${g.name})` : '';
    const toolWarn = g.needTool ? `，包里缺${zhName(g.needTool)}及以上，先别用低级镐挖碎` : '';
    return `${g.what}${idTag}×${g.count}(最近 ${cellText(g.nearest)}${toolWarn})`;
  }).join('、');
  return groups.length > limit ? `${text} 等共 ${groups.length} 种` : text;
}

/** 行军途中每走完一段扫一次早停的半径(格) */
export const UNTIL_TRAVEL_RADIUS = 16;
/** 挖通道每挖完一格扫一次早停的半径(格):坑壁上露出来的那一圈 */
export const UNTIL_DIG_RADIUS = 4;

/** 认不出的早停名字那一句;全认得出返回空串 */
export function untilUnknownNote(unknown: readonly string[]): string {
  return unknown.length > 0 ? `(until 里的 ${unknown.join('、')} 认不出来,这几样没算进去)` : '';
}

