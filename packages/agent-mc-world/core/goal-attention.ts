import type { MinecraftGoal } from './goal-board.ts';
import { goalPlanSummary } from './goal-plan.ts';
import { trustedGameChatSender } from './game-chat-lane.ts';
import type { WorldSnapshot } from './terrain.ts';

type Encounter = { name: string; uuid: string; at: number };
type Scene = {
  recent: readonly Encounter[];
  players: Record<string, { uuid?: string } | undefined>;
  entities: WorldSnapshot['entities'];
};

/** One projection for the limited handoff, idle decision and snapshot. It never edits
 * the board, claims consent, dispatches movement or looks up hidden coordinates. */
export function goalAttention(goals: MinecraftGoal[], now: number, scene?: Scene) {
  const active = goals.flatMap(goal => {
    if (goal.status === 'paused' || goal.status === 'blocked') return [];
    const next = goalPlanSummary(goal.plan).next;
    if (!next || next.blocker) return [];
    const settled = goal.plan.steps.reduce((at, step) =>
      step.state !== 'pending' && step.completedAt && step.completedAt <= now
        ? Math.max(at, step.completedAt) : at, 0);
    const activity = Math.max(goal.at || 0, goal.lastProgressAt || 0, settled);
    // A freshly added side note shouldn't displace a task with recent
    // progress. Explicit resume is also a choice. Neither is a permanent lock.
    const engaged = Math.max(settled, goal.resumedAt ?? 0);
    return [{ goal, activity, engaged: engaged > 0 && engaged <= now && now - engaged < 15 * 60_000 ? engaged : 0 }];
  }).sort((a, b) => b.engaged - a.engaged || b.activity - a.activity || a.goal.slot - b.goal.slot);
  let first = active[0]?.goal;
  let cue: string | undefined;
  if (scene?.recent.length) {
    for (const {goal, activity} of active) {
      if (!/^(?:social|社交|同行)$/iu.test(goal.kind ?? '') || activity > now || now - activity > 600_000) continue;
      // Use an exact account in the current goal, never a nickname, roster entry or a quoted chat.
      const intention = [goal.target, goal.text, ...goal.plan.steps.map(s => s.do)].join(' ');
      const peer = scene.recent.find(p => p.at >= goal.at && p.at <= now && now - p.at < 90_000
        && /^[a-zA-Z0-9_]{3,16}$/u.test(p.name)
        && trustedGameChatSender(p.uuid, scene.players[p.name]?.uuid)
        && new RegExp('(?:^|[^A-Za-z0-9_])' + p.name + '(?![A-Za-z0-9_])', 'iu').test(intention));
      if (!peer) continue;
      first = goal;
      const visible = scene.entities.find(e => e.kind === 'player' && e.visible && e.name === peer.name
        && trustedGameChatSender(e.uuid, peer.uuid));
      const status = !visible ? '刚才在身边，当前未看见，勿假定已跟上'
        : visible.distance <= 6 ? '在身边，出发前确认对方意愿' : '现在已拉开距离，留意是否跟得上';
      cue = '同行目标 #' + goal.slot + '：' + peer.name + status + '。';
      break;
    }
  }
  const live = active.map(a => a.goal);
  const ordered = first ? [first, ...live.filter(g => g !== first), ...goals.filter(g => !live.includes(g))] : goals;
  return { first, ordered, cue };
}

function clip(value: string, size: number) {
  const s = value.replace(/\s+/gu, ' ').trim();
  return s.length > size ? s.slice(0, size - 1).replace(/[\uD800-\uDBFF]$/u, '') + '…' : s;
}

/** Put the actionable step, versioned index and any hold before the host's
 * text limit. Full evidence and coordinates stay in the scoped goal query. */
export function goalContinuityLine(attention: ReturnType<typeof goalAttention>): string {
  const { first, ordered } = attention;
  const ref = (g: MinecraftGoal) => '#' + g.slot + ' v' + (g.revision ?? 1);
  const index = ordered.map(g => ref(g) + (g.status === 'blocked' ? '阻' : g.status === 'paused'
    ? '停' : !goalPlanSummary(g.plan).next ? '待验' : g === first ? '当前' : '候')).join(' ');
  const plan = first && goalPlanSummary(first.plan);
  const head = first && plan?.next
    ? '目标:' + ref(first) + ' ' + clip(first.text, 40) + ' 里程碑:' + plan.completed + '/' + plan.total
      + ' 下一步:' + clip(plan.next.do, 64)
    : '目标:暂无可执行步骤，核验待验项目或重新评估阻碍';
  const hold = ordered.find(g => g.status === 'blocked' && g.recheckHold)
    ?? ordered.find(g => g.status === 'blocked')
    ?? (!first ? ordered.find(g => g.status === 'paused') : undefined);
  const why = hold ? ' · ' + ref(hold) + (hold.recheckHold ? '已改计划，旧阻塞待核实:' : hold.status === 'paused' ? '暂停:' : '阻塞:')
    + clip(hold.blockerReason ?? '查原目标', 24) + '，条件变化核实后 resume' : '';
  const rest = ordered.filter(g => g !== first).map(g => ref(g) + ' ' + clip(g.text, 25));
  return [clip(head + ' · ' + index + why, 265), ...rest].join(' · ');
}
