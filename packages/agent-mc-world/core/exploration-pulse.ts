/** Bounded discovery from the current snapshot and the scoped exploration ledger. */
import type { TaskReport } from './executor.ts';
import type { ExploreMap } from './explored.ts';
import type { MinecraftServerGuide } from './server-guide.ts';
import type { WorldSnapshot } from './terrain.ts';
import { DIRECTION_ZH, type Direction } from './terrain.ts';

const COMPASS_ORDER: Direction[] = [
  'north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest',
];

export interface ExplorationPacingLoop {
  minutes: number;
  pathBlocks: number;
  spanBlocks: number;
  netBlocks: number;
  distinctChunks: number;
}

/** Tracks recent real observed XZ positions to detect prolonged in-place pacing / circling. */
export class ExplorationLoopTracker {
  private scope = '';
  private points: Array<{ x: number; z: number; at: number }> = [];
  private static readonly WINDOW_MS = 12 * 60_000;
  private static readonly MIN_SPAN_MS = 2 * 60_000;
  private static readonly MIN_STEP_BLOCKS = 6;
  private static readonly TELEPORT_RESET_BLOCKS = 96;
  private static readonly MAX_POINTS = 160;

  reset(): void {
    this.scope = '';
    this.points = [];
  }

  observe(scope: string, x: number, z: number, now = Date.now()): void {
    if (!scope || !Number.isFinite(x) || !Number.isFinite(z)) return;
    if (this.scope !== scope) {
      this.scope = scope;
      this.points = [{ x, z, at: now }];
      return;
    }
    const last = this.points.at(-1);
    if (!last) {
      this.points.push({ x, z, at: now });
      return;
    }
    const dist = Math.hypot(x - last.x, z - last.z);
    if (dist > ExplorationLoopTracker.TELEPORT_RESET_BLOCKS) {
      this.points = [{ x, z, at: now }];
      return;
    }
    if (dist >= ExplorationLoopTracker.MIN_STEP_BLOCKS) {
      this.points.push({ x, z, at: now });
      if (this.points.length > ExplorationLoopTracker.MAX_POINTS) this.points.shift();
    }
    this.prune(now);
  }

  private prune(now: number): void {
    const cutoff = now - ExplorationLoopTracker.WINDOW_MS;
    while (this.points.length > 2 && this.points[0]!.at < cutoff) {
      this.points.shift();
    }
  }

  assess(now = Date.now(), scope = this.scope): ExplorationPacingLoop | null {
    if (scope !== this.scope) return null;
    const points = this.points.filter(p => p.at >= now - ExplorationLoopTracker.WINDOW_MS);
    if (points.length < 6) return null;
    const first = points[0]!;
    const last = points[points.length - 1]!;
    const elapsedMs = last.at - first.at;
    if (elapsedMs < ExplorationLoopTracker.MIN_SPAN_MS) return null;
    let pathBlocks = 0;
    let minX = first.x, maxX = first.x, minZ = first.z, maxZ = first.z;
    const chunks = new Set<string>();
    for (let i = 0; i < points.length; i++) {
      const p = points[i]!;
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.z < minZ) minZ = p.z;
      if (p.z > maxZ) maxZ = p.z;
      chunks.add(`${Math.floor(p.x / 16)},${Math.floor(p.z / 16)}`);
      if (i > 0) {
        const prev = points[i - 1]!;
        pathBlocks += Math.hypot(p.x - prev.x, p.z - prev.z);
      }
    }
    const spanBlocks = Math.hypot(maxX - minX, maxZ - minZ);
    const netBlocks = Math.hypot(last.x - first.x, last.z - first.z);
    const pathToSpan = pathBlocks / Math.max(24, spanBlocks);
    if (pathBlocks < 160 || spanBlocks > 220 || pathToSpan < 2.2 || netBlocks > Math.max(80, spanBlocks * 0.65)) {
      return null;
    }
    return {
      minutes: Math.max(2, Math.round(elapsedMs / 60_000)),
      pathBlocks: Math.round(pathBlocks),
      spanBlocks: Math.round(spanBlocks),
      netBlocks: Math.round(netBlocks),
      distinctChunks: chunks.size,
    };
  }
}

type RouteSample = {
  now: number;
  world: string;
  canEscape: boolean;
  reports: ReadonlyMap<number, { at: number; kind: string; steps?: TaskReport['steps'] }>;
};
type Feet = [number, number, number];
const known = (p: Feet | null | undefined): p is Feet => p?.length === 3 && p.every(Number.isFinite);
const dist = (p: Feet, q: Feet) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);

/** Read the current session's terminal receipts, not the requested destinations.
 * A walk can fail after making substantial progress. Look for a stationary
 * suffix or a genuine return, and stop at the first gap, success or other task. */
function blockedWalks(route: RouteSample, snapshot: WorldSnapshot): number {
  const { now, reports, world } = route;
  if (!world || !Number.isFinite(now) || reports.size < 3 || snapshot.inWater || snapshot.vehicle
      || snapshot.health === null || snapshot.health <= Math.max(6, (snapshot.maxHealth ?? 20) * .3)) return 0;
  const { x, y, z } = snapshot.position;
  const here: Feet = [x, y, z];
  if (!known(here)) return 0;
  let last = here, later = now, distance = 0, count = 0;
  for (const row of [...reports.values()].reverse()) {
    if (row.kind !== 'blocked' || row.steps?.length !== 1 || !Number.isFinite(row.at)
        || row.at > later || later - row.at > 75_000 || now - row.at > 180_000) break;
    const step = row.steps[0]!, effect = step.observedEffect;
    if (step.skill !== 'goto' || step.outcome !== 'fail'
        || (step.code !== 'pathfinder-no-path' && step.code !== 'pathfinder-planning-stalled')
        || effect?.skill !== 'goto' || effect.dimension !== world) break;
    const a = effect.before.position, b = effect.after.position;
    if (!known(a) || !known(b) || dist(last, b) > 2 || dist(a, b) > 72) break;
    distance += dist(a, b);
    later = row.at;
    last = a;
    const net = dist(here, a);
    if (++count >= 3 && ((distance <= 2 && net <= 1) ||
        (distance >= 12 && net <= Math.min(8, distance * .25)))) return count;
  }
  return 0;
}

export interface ExplorationPulseInput {
  route?: RouteSample;
  snapshot: WorldSnapshot;
  exploredMap?: ExploreMap;
  activeGoalsCount: number;
  working: boolean;
  serverGuideEntries?: ReadonlyArray<Pick<MinecraftServerGuide['entries'][number], 'id' | 'title'> & { summary?: string }>;
  pacingLoop?: ExplorationPacingLoop | null;
}

export interface ExplorationPulse {
  recovery?: string;
  gearTier: 'basic' | 'iron' | 'diamond+';
  shallowDirections: string[];
  exploredDirections: number;
  maxDistance: number;
  missingMilestones: string[];
  hasVerticalTools: boolean;
  carriedMaps: { filled: number; empty: number } | null;
  pacingLoop: ExplorationPacingLoop | null;
  serverHighlights: string[];
  guideTopic?: { id: string; title: string; summary: string; index: string };
  activeGoalsCount: number;
  working: boolean;
}

export function buildExplorationPulse(input: ExplorationPulseInput): ExplorationPulse {
  const { inventory, equipment, invSynced } = input.snapshot;
  const carriedItems = invSynced ? [...inventory, ...equipment]
    .filter(item => item.name && (item.count ?? 1) > 0) : [];
  const carried = carriedItems.map(item => item.name.replace(/^minecraft:/u, ''));
  const hasAny = (re: RegExp) => carried.some(name => re.test(name));
  const countOf = (target: string) => carriedItems
    .filter(item => item.name.replace(/^minecraft:/u, '') === target)
    .reduce((sum, item) => sum + (item.count ?? 1), 0);
  const carriedMaps = invSynced ? { filled: countOf('filled_map'), empty: countOf('map') } : null;
  const gearTier: ExplorationPulse['gearTier'] = hasAny(/(?:diamond|netherite)_(?:pickaxe|sword|chestplate)/)
    ? 'diamond+'
    : hasAny(/iron_(?:pickaxe|sword|chestplate)/)
      ? 'iron'
      : 'basic';

  const failures = !input.working && input.route ? blockedWalks(input.route, input.snapshot) : 0;
  let recovery: string | undefined;
  if (failures) {
    const tool = invSynced && !hasAny(/(?:^|_)pickaxe$/)
      ? '随身未见镐，' + (hasAny(/^crafting_table$/) ? '有工作台可核对制镐材料。' : '需要开挖先找可用工具或工作台。') : '';
    recovery = `最近 ${failures} 次步行寻路受阻，仍在原处附近。${tool}保留目标，先沿来路找已走通的出口，别连续换方向盲走。`
      + (input.route?.canEscape ? '确实无路且本服允许才考虑 mc_escape，先核对落点，勿反复传送。' : '');
  }

  const missingMilestones: string[] = [];
  if (input.snapshot.invSynced) {
    if (gearTier === 'basic') missingMilestones.push('铁器/铁甲');
    if (!hasAny(/shield/)) missingMilestones.push('盾牌');
    if (!hasAny(/(?:^|_)(?:boat|chest_boat|raft|chest_raft)$/)) missingMilestones.push('船或木筏');
    if (!hasAny(/(?:ladder|scaffolding)/)) missingMilestones.push('梯子/脚手架');
    if (!hasAny(/(?:^|_)bed$/)) missingMilestones.push('随身床');
    if (carriedMaps && carriedMaps.filled === 0 && carriedMaps.empty === 0) missingMilestones.push('探索地图');
  }

  const hasVerticalTools = input.snapshot.invSynced && hasAny(/(?:ladder|scaffolding)/);
  const map = input.exploredMap ?? {};
  const shallowDirections: { direction: string; distance: number }[] = [];
  let exploredDirections = 0;
  let maxDistance = 0;

  for (const dir of COMPASS_ORDER) {
    const rec = map[dir];
    if (!rec) {
      shallowDirections.push({ direction: DIRECTION_ZH[dir], distance: 0 });
    } else {
      exploredDirections++;
      if (rec.distance > maxDistance) maxDistance = rec.distance;
      if (rec.distance < 150) shallowDirections.push({ direction: DIRECTION_ZH[dir], distance: rec.distance });
    }
  }

  // Sample time, never poll count. Re-reading facts must not advance a cursor,
  // change the current suggestion or manufacture an "explored" achievement.
  const entries = input.serverGuideEntries ?? [];
  const slot = Math.max(0, Math.floor((Date.parse(input.snapshot.realTime) || 0) / 900_000));
  const topic = entries.length ? entries[slot % entries.length] : undefined;
  const short = (value: string, max: number) => {
    const chars = Array.from(value.replace(/\s+/gu, ' ').trim());
    return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : chars.join('');
  };
  const guideTopic = topic && {
    id: topic.id, title: short(topic.title, 24), summary: short(topic.summary ?? '', 70),
    index: short(entries.map(e => `${e.id} ${short(e.title, 18)}`).join(' / '), 190),
  };

  return {
    ...(recovery ? { recovery } : {}),
    gearTier,
    shallowDirections: shallowDirections.sort((a, b) => a.distance - b.distance)
      .map(({ direction, distance }) => distance > 0 ? `${direction}(${distance}格)` : direction),
    exploredDirections,
    maxDistance,
    missingMilestones,
    hasVerticalTools,
    serverHighlights: guideTopic ? [guideTopic.title] : [],
    ...(guideTopic ? { guideTopic } : {}),
    carriedMaps,
    pacingLoop: input.pacingLoop ?? null,
    activeGoalsCount: input.activeGoalsCount,
    working: input.working,
  };
}

export function summarizeExplorationFrontier(pulse: Pick<ExplorationPulse, 'shallowDirections' | 'maxDistance'>): string {
  if (!pulse.shallowDirections.length) return `八方均有 150 格以上的历史记录；单向最远 ${pulse.maxDistance} 格`;
  return `记录较少的方向：${pulse.shallowDirections.slice(0, 4).join('、')}；历史单向最远 ${pulse.maxDistance} 格，无数字表示未记载`;
}

/** Bounded present-tense factual summary encouraging exploration, clean vertical tools, and RSI self-evolution. */
export function renderExplorationPulse(pulse: ExplorationPulse): string {
  if (pulse.recovery) return '[探索与成长脉搏] ' + pulse.recovery;
  const parts = [summarizeExplorationFrontier(pulse)];
  if (pulse.pacingLoop) {
    const loop = pulse.pacingLoop;
    const mapHint = pulse.carriedMaps?.filled
      ? '用 mc_view_map 看图面未绘方向'
      : pulse.carriedMaps?.empty
        ? '用 use {item:"map"} 开随身空白地图'
        : '可核对配方做地图开图记边界（mc_options {intent:"explore"}）';
    parts.push(`近${loop.minutes}分钟累计行进${loop.pathBlocks}格但范围约${loop.spanBlocks}格（反复绕行）；${mapHint}或换方向突破`);
  }
  if (pulse.missingMilestones.length > 0) {
    parts.push(`当前${pulse.gearTier === 'basic' ? '仍处基础石木档' : `档位 ${pulse.gearTier}`}，随身未备：${pulse.missingMilestones.slice(0, 4).join('、')}`);
  }
  if (pulse.guideTopic) {
    parts.unshift(`本服手册待核实「${pulse.guideTopic.title}」${pulse.guideTopic.summary}（目录见 mc_options {intent:"explore"}）`);
  } else if (pulse.serverHighlights.length > 0) {
    parts.push(`本服玩法参考：${pulse.serverHighlights.join(' / ')}`);
  }
  const hint = pulse.working || pulse.activeGoalsCount > 0
    ? '按现有任务和目标安排探索；前沿记录不代表路线已验证。'
    : '可用 mc_options {intent:"explore"} 核验新方向并用 mc_goal 登记，或 {intent:"inspire"} 查玩法。';
  const text = `[探索与成长脉搏] ${parts.join('；')}。${hint}`;
  const cap = pulse.pacingLoop ? 480 : 440;
  return text.length > cap ? `${text.slice(0, cap - 3)}...` : text;
}
