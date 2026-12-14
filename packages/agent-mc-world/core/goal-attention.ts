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
    const activity = Math.max(goal.at || 0, goal.lastProgressAt || 0);
    return [{ goal, activity }];
  }).sort((a, b) => b.activity - a.activity || a.goal.slot - b.goal.slot);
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
  const ordered = first && first !== goals[0] ? [first, ...goals.filter(g => g !== first)] : goals;
  return { first, ordered, cue };
}
