/** Bounded discovery from the current snapshot and the scoped exploration ledger. */
import type { ExploreMap } from './explored.ts';
import type { MinecraftServerGuide } from './server-guide.ts';
import type { WorldSnapshot } from './terrain.ts';
import { DIRECTION_ZH, type Direction } from './terrain.ts';

const COMPASS_ORDER: Direction[] = [
  'north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest',
];

export interface ExplorationPulseInput {
  snapshot: WorldSnapshot;
  exploredMap?: ExploreMap;
  activeGoalsCount: number;
  working: boolean;
  serverGuideEntries?: ReadonlyArray<Pick<MinecraftServerGuide['entries'][number], 'id' | 'title'> & { summary?: string }>;
}

export interface ExplorationPulse {
  gearTier: 'basic' | 'iron' | 'diamond+';
  shallowDirections: string[];
  exploredDirections: number;
  maxDistance: number;
  missingMilestones: string[];
  hasVerticalTools: boolean;
  serverHighlights: string[];
  guideTopic?: { id: string; title: string; summary: string; index: string };
  activeGoalsCount: number;
  working: boolean;
}

export function buildExplorationPulse(input: ExplorationPulseInput): ExplorationPulse {
  const { inventory, equipment, invSynced } = input.snapshot;
  const carried = invSynced ? [...inventory, ...equipment]
    .filter(item => item.name && (item.count ?? 1) > 0)
    .map(item => item.name.replace(/^minecraft:/u, '')) : [];
  const hasAny = (re: RegExp) => carried.some(name => re.test(name));
  const gearTier: ExplorationPulse['gearTier'] = hasAny(/(?:diamond|netherite)_(?:pickaxe|sword|chestplate)/)
    ? 'diamond+'
    : hasAny(/iron_(?:pickaxe|sword|chestplate)/)
      ? 'iron'
      : 'basic';

  const missingMilestones: string[] = [];
  if (input.snapshot.invSynced) {
    if (gearTier === 'basic') missingMilestones.push('铁器/铁甲');
    if (!hasAny(/shield/)) missingMilestones.push('盾牌');
    if (!hasAny(/(?:^|_)(?:boat|chest_boat|raft|chest_raft)$/)) missingMilestones.push('船或木筏');
    if (!hasAny(/(?:ladder|scaffolding)/)) missingMilestones.push('梯子/脚手架');
    if (!hasAny(/(?:^|_)bed$/)) missingMilestones.push('随身床');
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
    gearTier,
    shallowDirections: shallowDirections.sort((a, b) => a.distance - b.distance)
      .map(({ direction, distance }) => distance > 0 ? `${direction}(${distance}格)` : direction),
    exploredDirections,
    maxDistance,
    missingMilestones,
    hasVerticalTools,
    serverHighlights: guideTopic ? [guideTopic.title] : [],
    ...(guideTopic ? { guideTopic } : {}),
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
  const parts = [summarizeExplorationFrontier(pulse)];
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
    : '空闲时可用 mc_options {intent:"explore"} 比较新方向，按需用 mc_goal 登记，核验路线后行动。';
  const text = `[探索与成长脉搏] ${parts.join('；')}。${hint}`;
  return text.length > 380 ? `${text.slice(0, 377)}...` : text;
}
