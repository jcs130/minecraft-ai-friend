import { createHash } from 'node:crypto';
import type { MinecraftGoal } from './goal-board.ts';
import { discoverySubjects, materialOutput, miningOutcome, netYieldAction } from './goal-output.ts';
import { goalPlanSummary } from './goal-plan.ts';

type Point = [number, number, number];
export interface ExplorationObservation {
  world: string;
  seenAt: number;
  observer: Point;
  source: 'native-biome' | 'visible-block';
  label: string;
  at: Point;
}
export interface ExplorationEvidence extends ExplorationObservation {
  id: string;
  revision: number;
  step: number;
}
const point = (p: unknown): p is Point => Array.isArray(p) && p.length === 3 && p.every(Number.isSafeInteger);
const valid = (o: ExplorationObservation) => !!o && typeof o.world === 'string' && /^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(o.world)
  && Number.isSafeInteger(o.seenAt) && o.seenAt > 0 && o.seenAt <= 8.64e15 && point(o.at) && point(o.observer)
  && typeof o.label === 'string' && /^[a-z0-9_.:/-]{1,96}$/.test(o.label) && o.label !== 'unknown'
  && (o.source === 'visible-block' || (o.source === 'native-biome' && String(o.at) === String(o.observer)));
const limit = 16;

export function wantsExploration(g: MinecraftGoal): boolean {
  const step = goalPlanSummary(g.plan).next;
  if (!step?.judgment || miningOutcome(step) || materialOutput(step) || netYieldAction(step)) return false;
  // A broad "explore" category is also used for progression goals. A biome
  // sighting cannot verify a server status check, delivery or clearance.
  const criterion = step.do + ' ' + step.judgment;
  if (/(?:\b[\w.-]+\.status\b|\b(?:runId|partySize|journal|contract|floor)\b|交付|已提交|已受理|达标|结算|通关|清层|委托回执|领取奖励|任务回执)/iu.test(criterion)
    && !/(?:地标|群系|地形|发现地点|地貌|探路|\b(?:landmarks?|biomes?|scout)\b)/iu.test(criterion)) return false;
  // The title describes the whole trip. After a survey the same trip
  // can include unrelated production, storage or construction steps.
  const search = /探索|探险|地标|探路|群系|地形|发现地点|新地点|地貌|\b(?:explor\w*|landmarks?|scout|biomes?)\b/iu;
  return search.test(criterion) || discoverySubjects(step).length > 0 || (g.plan.steps.length === 1 && search.test([g.kind, g.text].join(' ')));
}

function idOf(g: MinecraftGoal, e: Omit<ExplorationEvidence, 'id'>): string {
  return createHash('sha256').update(JSON.stringify([g.slot, g.at, g.realTime, e.revision, e.step, e.world,
    e.source, e.label, e.at, e.observer, e.seenAt])).digest('hex').slice(0, 16);
}

/** Check the identity of a stored observation without making it eligible for a new step. */
export function matchesExplorationReceipt(g: MinecraftGoal, e: ExplorationEvidence, world: string | null | undefined,
  step: number, reference?: string): boolean {
  return valid(e) && e.world === world && e.seenAt >= g.at && e.step === step && e.revision === (g.revision ?? 1)
    && (reference === undefined || reference === e.id) && e.id === idOf(g, e);
}

// Evidence belongs to this goal revision. A sighting is neither arrival at the block nor proof of novelty.
export function validateExploration(g: MinecraftGoal): void {
  const list = g.exploration;
  if (list === undefined) return;
  if (!Array.isArray(list) || list.length > limit || list.some(e => !valid(e) || e.seenAt < g.at || e.revision !== (g.revision ?? 1)
    || !Number.isInteger(e.step) || !g.plan.steps[e.step - 1]?.judgment || e.id !== idOf(g, e))) {
    throw Error('Invalid exploration evidence');
  }
}

export function recordExploration(g: MinecraftGoal, observations: ExplorationObservation[]): ExplorationEvidence[] {
  if (!wantsExploration(g)) return [];
  const step = goalPlanSummary(g.plan).completed + 1, revision = g.revision ?? 1;
  const fresh: ExplorationEvidence[] = [];
  for (const o of observations) {
    if (!valid(o) || o.seenAt < g.at) continue;
    // Keep local first sightings stable, including at biome boundaries. The same
    // biome far away can still provide a distinct observation beyond a goal anchor.
    if (g.exploration?.some(e => e.step === step && e.revision === revision && e.world === o.world
      && e.source === o.source && e.label === o.label
      && Math.hypot(e.at[0] - o.at[0], e.at[2] - o.at[2]) < (o.source === 'native-biome' ? 256 : 64))) continue;
    // Do not perpetually rotate a dense site through the bounded buffer. Reserve
    // capacity for new biomes and limit repeated sightings of the same block.
    const local = currentExploration(g, o.world);
    if (o.source === 'visible-block' && (local.filter(e => e.source === o.source).length >= 8
      || local.filter(e => e.source === o.source && e.label === o.label).length >= 2)) continue;
    const data = { ...o, step, revision };
    const e = { ...data, id: idOf(g, data) };
    g.exploration = [...g.exploration ?? [], e].slice(-limit);
    fresh.push(e);
  }
  return fresh;
}

export function currentExploration(g: MinecraftGoal, world?: string | null): ExplorationEvidence[] {
  if (!wantsExploration(g)) return [];
  const step = goalPlanSummary(g.plan).completed + 1;
  return (g.exploration ?? []).filter(e => e.world === world && e.step === step && e.revision === (g.revision ?? 1));
}
export function sighting(e: ExplorationEvidence): string {
  return e.id + ' ' + new Date(e.seenAt).toISOString() + ' ' + e.world + ' '
    + (e.source === 'native-biome' ? '到访群系 ' : '从 (' + e.observer + ') 看见方块 ') + e.label + ' (' + e.at + ')';
}
export function explorationSummary(g: MinecraftGoal, world?: string | null, full: boolean | 'board' = false): string {
  const entries = currentExploration(g, world);
  if (!entries.length) return wantsExploration(g) ? '本世界本步暂无自动旁证；请核对具体地点、时间与所见，单凭赶路不能结案。' : '';
  const step = entries[0].step;
  if (full === 'board' && entries.length > 2) {
    // The journal, IDs and observation timestamps stay intact. A board refresh
    // should not send every old landmark for every open project on each turn.
    return '历史观察待判断（非进度）：'+sighting(entries.at(-1)!)
      +'。共 '+entries.length+' 条，按需 mc_goal {"sightings":'+g.slot+'} 核对本步全部旁证。';
  }
  if (!full) return '待判断的历史观察 ' + sighting(entries.at(-1)!)
    + '（非完成证明，mc_goal {} 查看，符合才用 milestone.evidenceId 引用）';
  return '历史观察待判断（不证明当前仍在场、首次发现或目标完成）：' + entries.map(sighting).join('；')
    + '。对照「' + g.plan.steps[step - 1].judgment?.slice(0, 96) + '」，符合才用 mc_goal.milestone'
    + '（slot=' + g.slot + '、step=' + step + '、evidenceId、judgment）；否则继续。';
}
