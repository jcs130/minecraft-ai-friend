/** Zero-LLM exploration, tech-progression, vertical-access, and RSI evolution radar. */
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
  adoptedMethodsCount: number;
  distilledLessonsCount: number;
  serverGuideEntries?: ReadonlyArray<Pick<MinecraftServerGuide['entries'][number], 'id' | 'title'>>;
}

export interface ExplorationPulse {
  gearTier: 'basic' | 'iron' | 'diamond+';
  shallowDirections: string[];
  exploredDirections: number;
  maxDistance: number;
  missingMilestones: string[];
  hasVerticalTools: boolean;
  serverHighlights: string[];
  activeGoalsCount: number;
  adoptedMethodsCount: number;
  distilledLessonsCount: number;
}

export function buildExplorationPulse(input: ExplorationPulseInput): ExplorationPulse {
  const counts = new Map<string, number>();
  if (input.snapshot.invSynced) {
    for (const item of input.snapshot.inventory) {
      counts.set(item.name, (counts.get(item.name) ?? 0) + item.count);
    }
    for (const eq of input.snapshot.equipment) {
      if (eq.name) counts.set(eq.name, (counts.get(eq.name) ?? 0) + (eq.count ?? 1));
    }
  }
  const hasAny = (re: RegExp) => [...counts.keys()].some(k => re.test(k));
  const gearTier: ExplorationPulse['gearTier'] = hasAny(/(?:diamond|netherite)_(?:pickaxe|sword|chestplate)/)
    ? 'diamond+'
    : hasAny(/iron_(?:pickaxe|sword|chestplate|ingot)/)
      ? 'iron'
      : 'basic';

  const missingMilestones: string[] = [];
  if (input.snapshot.invSynced) {
    if (gearTier === 'basic') missingMilestones.push('铁器/铁甲');
    if (!hasAny(/shield/)) missingMilestones.push('盾牌');
    if (!hasAny(/(?:^|_)(?:boat|chest_boat|raft)$/)) missingMilestones.push('木船跨海');
    if (!hasAny(/(?:ladder|scaffolding)/)) missingMilestones.push('梯子/脚手架');
    if (!hasAny(/(?:^|_)bed$/)) missingMilestones.push('随身床');
  }

  const hasVerticalTools = input.snapshot.invSynced && hasAny(/(?:ladder|scaffolding)/);
  const map = input.exploredMap ?? {};
  const shallowDirections: string[] = [];
  let exploredDirections = 0;
  let maxDistance = 0;

  for (const dir of COMPASS_ORDER) {
    const rec = map[dir];
    if (!rec) {
      shallowDirections.push(DIRECTION_ZH[dir]);
    } else {
      exploredDirections++;
      if (rec.distance > maxDistance) maxDistance = rec.distance;
      if (rec.distance < 150) shallowDirections.push(`${DIRECTION_ZH[dir]}(${rec.distance}格)`);
    }
  }

  const serverHighlights = (input.serverGuideEntries ?? [])
    .slice(0, 3)
    .map(e => e.title.slice(0, 18));

  return {
    gearTier,
    shallowDirections,
    exploredDirections,
    maxDistance,
    missingMilestones,
    hasVerticalTools,
    serverHighlights,
    activeGoalsCount: input.activeGoalsCount,
    adoptedMethodsCount: input.adoptedMethodsCount,
    distilledLessonsCount: input.distilledLessonsCount,
  };
}

/** Bounded present-tense factual summary encouraging exploration, clean vertical tools, and RSI self-evolution. */
export function renderExplorationPulse(pulse: ExplorationPulse): string {
  const parts: string[] = [];
  if (pulse.shallowDirections.length > 0) {
    parts.push(`待远探方向：${pulse.shallowDirections.slice(0, 4).join('、')}（当前最远 ${pulse.maxDistance} 格）`);
  } else {
    parts.push(`八方已探最远 ${pulse.maxDistance} 格`);
  }
  if (pulse.missingMilestones.length > 0) {
    parts.push(`当前${pulse.gearTier === 'basic' ? '仍处基础石木档' : `档位 ${pulse.gearTier}`}，随身未备：${pulse.missingMilestones.slice(0, 4).join('、')}`);
  }
  if (pulse.serverHighlights.length > 0) {
    parts.push(`本服玩法参考：${pulse.serverHighlights.join(' / ')}`);
  }
  const evo = `目标表 ${pulse.activeGoalsCount} 条 / 已晋升方法 ${pulse.adoptedMethodsCount} 个 / 沉淀教训 ${pulse.distilledLessonsCount} 条`;
  const hint = pulse.activeGoalsCount === 0
    ? '可设一条探索或升级 mc_goal，用 mc_options {intent:"explore"} 挑新去向，并用 mc_script/mc_memory 沉淀可复用做法。'
    : '继续推进当前探索目标，并将有效路线或经验沉淀为可复用方法与笔记。';
  const text = `[探索与成长脉搏] ${parts.join('；')}；${evo}。${hint}`;
  return text.length > 380 ? `${text.slice(0, 377)}...` : text;
}
