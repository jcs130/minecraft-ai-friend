import type { WorldRequestFacts } from '../contracts/host.ts';
import { declinesInvitation, MEET_VERIFICATION_RADIUS_BLOCKS } from '../../core/social-invitations.ts';

export interface CompanionContact {
  /** Dispatch admission, not proof of delivery. Unknown outcomes still count. */
  at: number;
  worldKey: string;
  peer: string;
  replyToMessageId?: string;
}

export interface CompanionPolicy {
  /** Exact names permitted for this activity. Empty by default. No new tools or permissions. */
  allowedPeers: readonly string[];
  range?: number;
  canSpeak: boolean;
  canWalk: boolean;
}

export interface CompanionContext extends CompanionPolicy {
  facts: Pick<WorldRequestFacts, 'world' | 'decisionStability' | 'performanceActivity' | 'socialRequest'
    | 'socialPeers' | 'socialQuietUntil'>;
  recent?: readonly CompanionContact[];
  now: number;
}

type Position = readonly [number, number, number];
type Peer = { name: string; id?: number; position: Position; distance: number };
export type CompanionTurn = { peer: string; distance: number } & (
  | ({ kind: 'reply' } & NonNullable<WorldRequestFacts['socialRequest']>['reply'])
  | { kind: 'approach' | 'listen' | 'meet' }
);

const fresh = (at: number, now: number) => Number.isSafeInteger(at) && now >= at && now - at <= 3500;
const vec = (p: unknown): p is Position => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite);

/** One visibility rule for native player readings and identity-fenced snapshots.
 * A roster entry, the chat author's position, or a dimension type cannot qualify. */
export function visibleCompanions(facts: CompanionContext['facts'], allowed: readonly string[], now: number): Peer[] {
  const d = facts.decisionStability, key = facts.world?.key, origin = d?.position;
  if (!key?.trim() || key === '*' || !d || !vec(origin) || !fresh(d.sampledAtMs, now)) return [];
  const peers: Peer[] = [];
  function add(name: string, position: unknown, id?: number) {
    if (!allowed.includes(name) || !/^[.*]?[\p{L}\p{N}_.-]{1,32}$/u.test(name) || !vec(position)) return;
    const distance = Math.hypot(...position.map((value, i) => value - origin![i]));
    if (Number.isFinite(distance)) peers.push({ name, position, distance, ...(id === undefined ? {} : { id }) });
  }
  const sample = facts.socialPeers;
  if (sample) {
    if (sample.worldKey !== key || sample.sampledAtMs !== d.sampledAtMs || !Array.isArray(sample.players)) return [];
    for (const player of sample.players) add(player.account, player.position);
  } else {
    for (const e of d.route?.entities ?? [])
      if (e.kind === 'player' && e.playerVerified === true && e.visible === true && e.id !== null && Number.isInteger(e.id))
        add(e.name,e.position,e.id);
  }
  const unique = new Set(peers.map(x => x.name));
  if (unique.size !== peers.length) return [];
  return peers.sort((a,b) => a.distance - b.distance);
}

/** Stateless advice. Re-evaluate at dispatch, including actual host permission and receipt barriers. */
export function companionTurn(c: CompanionContext): CompanionTurn | null {
  const { now, facts, range = MEET_VERIFICATION_RADIUS_BLOCKS } = c;
  const d = facts.decisionStability, route = d?.route, activity = facts.performanceActivity;
  if (!Number.isFinite(range) || range <= 0 || !d?.guards || d.guards.pending || d.guards.nativePending
    || route?.task || route?.waiting?.length || route?.hold || route?.fighting || route?.windowOpen
    || activity?.mode !== 'idle' || !fresh(activity.observedAt, now)) return null;
  const request = facts.socialRequest;
  if (request && (request.channel !== 'public' || !request.messageId || request.reply?.replyToMessageId !== request.messageId
    || !(request.observedAt <= now && request.expiresAt > now) || declinesInvitation(request.text))) return null;
  if (!request && now < (facts.socialQuietUntil ?? 0)) return null;
  const peers = visibleCompanions(facts, c.allowedPeers, now);
  const chosen = request ? peers.find(x => x.name === request.speaker) : peers[0];
  if (!chosen) return null;
  const target = { peer: chosen.name, distance: chosen.distance };
  const history = (c.recent ?? []).filter(x => x.peer === target.peer && x.worldKey === facts.world?.key && x.at <= now);
  const contacted = history.some(x => now - x.at < 600_000);
  if (request && history.some(x => x.replyToMessageId === request.messageId)) return { ...target, kind: 'listen' };
  if (target.distance > range) {
    // A greeting is not a summons. Never infer a destination from chat text.
    if (c.canWalk && target.distance <= range * 2 && (request
        ? request.intent === 'invite' || request.intent === 'help' : !contacted)) return { ...target, kind: 'approach' };
    return null;
  }
  if (request && c.canSpeak) return { ...target, kind: 'reply', replyToMessageId: request.messageId,
    ...(request.invitation ? { invitationId: request.invitation.invitationId,
      taskReceiptVersion: request.invitation.taskReceiptVersion } : {}) };
  if (request || history.some(x => now - x.at < 25_000)) return { ...target, kind: 'listen' };
  return !contacted && c.canSpeak ? { ...target, kind: 'meet' } : null;
}

/** Host-independent model guidance. The host supplies only its installed tool name. */
export function companionGuidance(turn: CompanionTurn | null, tool = 'mc_chat'): string {
  if (!turn) return '';
  const who = turn.peer + '（实见 ' + turn.distance.toFixed(1) + ' 格）';
  switch (turn.kind) {
    case 'reply': {
      const { kind: _, peer: _peer, distance: _distance, ...binding } = turn;
      return who + ' 正在叫你。合适时先用 ' + tool + ' 按原绑定 ' + JSON.stringify(binding)
        + ' 回应，依据实况协商可同行的一小步。不要重复邀请、代答或把发送当作对方接受。';
    }
    case 'listen': return '现在只观察和等待。' + who + ' 已在眼前，无须靠得更近。等待新消息或状态变化，不要重复喊话。';
    case 'approach': return who + ' 在视野内。若安全且允许，可走近再核对双方位置，勿追踪失去视野的人。';
    case 'meet': return '遇到 ' + who + '。先听同伴，合适时可结合眼前见闻商量一件小事。不要抢答或重复邀请。';
  }
}

/** Short current-scene view for hosts selecting the existing communication
 * partition. Raw player text remains in the untrusted source fact. */
export function communicationFacts(facts: WorldRequestFacts, policy: CompanionPolicy | undefined,
  available: boolean, now: number, prefix: 'mc' | 'mymc'): WorldRequestFacts {
  const request = facts.socialRequest;
  const turn = available && policy ? companionTurn({ ...policy, facts, now }) : null;
  const tool = prefix + '_chat';
  const hint = companionGuidance(turn, tool);
  // A contact is not a commitment. Do not turn a missing peer, a busy body or
  // a host restriction into an invitation or an independent dispatch permit.
  const text = hint || (request ? '公开点名 ' + request.speaker + '，原消息 ' + JSON.stringify(request.messageId)
    + '。' + (policy || !available ? '仅作上下文，待核对权限、现场和原回执。' : '获准回复时使用原 replyToMessageId，勿代答。') : '');
  if (!text) return facts;
  const parts = facts.parts ?? (facts.text ? [{ key:'world', text:facts.text }] : []);
  const prior = parts.find(p => p.key === 'communication');
  const communication = { key:'communication', text: prior ? prior.text + '\n' + text : text };
  const next = [communication, ...parts.filter(p => p.key !== 'communication')];
  return { ...facts, parts: next, text: next.map(p => p.text).join('\n'),
    ...(facts.partKeys && !facts.partKeys.includes('communication') ? { partKeys:[...facts.partKeys, 'communication'] } : {}) };
}
