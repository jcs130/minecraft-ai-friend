import type { WorldRequestFacts } from '../contracts/host.ts';

export interface CompanionContact {
  /** Dispatch admission, not proof of delivery. Unknown outcomes still count. */
  at: number;
  worldKey: string;
  peer: string;
  replyToMessageId?: string;
}

export interface CompanionContext {
  facts: Pick<WorldRequestFacts, 'world' | 'decisionStability' | 'performanceActivity' | 'socialRequest'>;
  /** The host must opt into this activity and supply the current permitted peers. */
  allowedPeers: readonly string[];
  range: number;
  canSpeak: boolean;
  canWalk: boolean;
  recent: readonly CompanionContact[];
  now: number;
}

export type CompanionTurn = { peer: string; distance: number } & (
  | { kind: 'reply'; replyToMessageId: string }
  | { kind: 'approach' | 'listen' | 'meet' }
);

/**
 * Rank a short social opportunity ahead of aimless roaming. Never grants a
 * tool, emits speech or queues movement. Recompute at dispatch, including
 * the host's own authorization, execution barrier, cooldowns and safety.
 */
export function companionTurn(c: CompanionContext): CompanionTurn | null {
  const { now, range, facts } = c;
  const d = facts.decisionStability, route = d?.route, key = facts.world?.key;
  const origin = d?.position;
  if (!key || !route || !origin || origin.length !== 3 || !origin.every(Number.isFinite)
    || !Number.isFinite(now) || !Number.isFinite(range) || range <= 0
    || !Number.isFinite(d.sampledAtMs) || now < d.sampledAtMs || now - d.sampledAtMs > 3500
    || d.guards.pending || d.guards.nativePending || route.task || route.waiting?.length || route.hold
    || route.fighting || route.windowOpen || (facts.performanceActivity && facts.performanceActivity.mode !== 'idle')) return null;
  const request = facts.socialRequest;
  const addressed = request && request.channel === 'public' && request.messageId
    && request.reply?.replyToMessageId === request.messageId && request.observedAt <= now && request.expiresAt > now
    ? request : null;
  if (request && !addressed) return null;
  const peers = route.entities.flatMap(e => {
    if (e.kind !== 'player' || e.visible !== true || !Number.isInteger(e.id) || !c.allowedPeers.includes(e.name)
      || !e.position || e.position.length !== 3 || !e.position.every(Number.isFinite)) return [];
    const distance = Math.hypot(...e.position.map((x, i) => x - origin[i]));
    return [{ peer: e.name, distance }];
  }).sort((a, b) => a.distance - b.distance);
  // Never substitute another nearby player for an absent speaker.
  const target = addressed ? peers.find(x => x.peer === addressed.speaker) : peers[0];
  if (!target || peers.filter(x => x.peer === target.peer).length !== 1) return null;
  const history = c.recent.filter(x => x.peer === target.peer && x.worldKey === key && x.at <= now);
  const contacted = history.some(x => now - x.at < 600_000);
  if (addressed && history.some(x => x.replyToMessageId === addressed.messageId)) return { ...target, kind: 'listen' };
  if (target.distance > range) {
    // A live invitation can justify closing a short gap; a name in chat is never a destination.
    if (c.canWalk && target.distance <= range * 2 && (addressed || !contacted)) return { ...target, kind: 'approach' };
    return null;
  }
  if (addressed && c.canSpeak) return { ...target, kind: 'reply', replyToMessageId: addressed.messageId };
  if (addressed || history.some(x => now - x.at < 25_000)) return { ...target, kind: 'listen' };
  return !contacted && c.canSpeak ? { ...target, kind: 'meet' } : null;
}
