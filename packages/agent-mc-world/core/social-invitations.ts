import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SocialScope } from './social-roster.ts';

export type InvitationStatus = 'pending' | 'running' | 'blocked' | 'fulfilled' | 'cancelled' | 'expired';

export interface InvitationPendingFollowUp {
  channel: 'public' | 'private';
  to?: string;
  draftText: string;
  reason: string;
  createdAt: number;
  earliestSendAt: number;
  coalescedCount: number;
  receiptVersion?: number;
}

export interface InvitationTelemetry {
  taskTerminal?: {
    at: number;
    kind: string;
    taskId?: number;
    receiptVersion: number;
    reason?: string;
  };
  meetVerification?: {
    at: number;
    distanceBlocks: number | null;
    verified: boolean;
  };
  clientSend?: {
    at: number;
    status: string;
    channel: string;
    callId?: string;
    messagePreview?: string;
  };
  audioPlayback?: {
    requestId: string;
    state: string;
    admittedAt?: number;
    firstFrameAt?: number;
    completedAt?: number;
  };
}

export interface SocialInvitationRecord {
  invitationId: string;
  scope: SocialScope;
  serverRealm: string;
  worldKey: string | null;
  inviter: string;
  inviterUuid?: string;
  channel: 'public' | 'private' | 'nearby';
  sourceMessageId?: string;
  acceptedAt: number;
  expiresAt: number;
  status: InvitationStatus;
  taskId?: number;
  taskReceiptVersion: number;
  blockedReason?: string;
  meetVerifiedAt?: number;
  blockedExplainedAt?: number;
  blockedExplainedVersion?: number;
  pendingFollowUp?: InvitationPendingFollowUp;
  unknownDeliveryAt?: number;
  telemetry: InvitationTelemetry;
}

interface InvitationStore {
  version: 1;
  scope: SocialScope;
  invitations: Record<string, SocialInvitationRecord>;
}

export const MEET_VERIFICATION_RADIUS_BLOCKS = 6;
export const DEFAULT_INVITATION_TTL_MS = 10 * 60_000;
const MAX_RECORDS = 64;

const ARRIVAL_CLAIM_RE = /(?:(?:^|[\s，。！!?~～、,]|我|这边|终于|刚刚?|已经)(?:赶?到了|到啦|到咯|到喽|到你那儿?了)(?![吗没？?])|我?已经?(?:到了|赶到了)|到你(?:这|边|身边|附近)了|见面了|找到你了|就在你旁边|\bI(?:'m| am) here\b|\barrived\b)/iu;
const PROGRESS_CLAIM_RE = /(?:正在(?:过来|过去|赶来|找你)|马上就?到|快到了|这就(?:过来|过去)|已经在路上|\bon my way\b|\bcoming now\b)/iu;

const BLOCK_EXPLANATION = /(?:过不去|来不了|没法过去|走不了|到不了|被.{0,16}挡|受阻|卡住|绕不过|过不来|进不去|没到|路断|blocked|can(?:not|'t) reach)/iu;

export function isMeetingClaim(text: string): boolean {
  return ARRIVAL_CLAIM_RE.test(text) || PROGRESS_CLAIM_RE.test(text);
}

/** Apply the same withdrawal boundary to verified public, private and spoken turns. */
export function declinesInvitation(text: string, directed = true): boolean {
  // A-not-A questions contain the negated substring without refusing anything.
  const body = text.normalize('NFKC').replace(/要不要|用不用|需不需要/gu, '');
  if (/(?:不用|不必|不要|无需|别)(?:再)?(?:过?来(?!无恙)|找我|跟[着随]?我|靠近)|取消(?:约定|邀约|会面)|\b(?:don['’]?t (?:come|follow)|cancel (?:the )?(?:meeting|invitation))\b/iu.test(body)) return true;
  return directed && /(?:不用|不必|不要|无需|别)(?:再)?(?:一起|帮|给)|不缺|不需要|先不找|算了|\b(?:no need|never mind|nevermind|don['’]?t help)\b/iu.test(body);
}

function normKey(value: string): string {
  return value.normalize('NFKC').trim().toLowerCase();
}

function isTerminal(status: InvitationStatus): boolean {
  return status === 'fulfilled' || status === 'cancelled' || status === 'expired';
}

function cloneRecord(record: SocialInvitationRecord): SocialInvitationRecord {
  return structuredClone(record);
}

/**
 * Scope-isolated persistence and state guard for explicitly accepted meet/visit invitations.
 * Intentionally separated from GameMemoryBook so transient task states never pollute long-term player notes.
 */
export class SocialInvitationBook {
  private readonly caches = new Map<string, InvitationStore>();

  constructor(
    private readonly dir: string | null,
    private readonly now: () => number = Date.now,
  ) {}

  private scopeHash(scope: SocialScope): string {
    return createHash('sha256')
      .update(JSON.stringify([scope.realm, scope.account, scope.agent]))
      .digest('hex');
  }

  private fileOf(scope: SocialScope): string | null {
    return this.dir ? join(this.dir, `${this.scopeHash(scope)}.json`) : null;
  }

  private loadStore(scope: SocialScope, forceDisk = false): InvitationStore {
    const hash = this.scopeHash(scope);
    if (!forceDisk) {
      const cached = this.caches.get(hash);
      if (cached) return cached;
    }
    const file = this.fileOf(scope);
    const invitations: Record<string, SocialInvitationRecord> = Object.create(null);
    const store: InvitationStore = { version: 1, scope: { ...scope }, invitations };
    if (file && existsSync(file)) {
      try {
        const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<InvitationStore> | null;
        if (parsed?.version === 1
          && parsed.scope?.realm === scope.realm
          && parsed.scope.account === scope.account
          && parsed.scope.agent === scope.agent
          && parsed.invitations && typeof parsed.invitations === 'object' && !Array.isArray(parsed.invitations)) {
          for (const [id, rec] of Object.entries(parsed.invitations)) {
            if (rec && typeof rec === 'object' && typeof rec.invitationId === 'string' && typeof rec.inviter === 'string') {
              invitations[id] = {
                ...rec,
                telemetry: rec.telemetry && typeof rec.telemetry === 'object' ? rec.telemetry : {},
              };
            }
          }
        }
      } catch {
        // Recover with an empty store rather than breaking chat or world ticks.
      }
    }
    this.caches.set(hash, store);
    return store;
  }

  private saveStore(scope: SocialScope, store: InvitationStore): void {
    const entries = Object.entries(store.invitations);
    if (entries.length > MAX_RECORDS) {
      const evictable = entries
        .filter(([, rec]) => isTerminal(rec.status))
        .sort((a, b) => a[1].acceptedAt - b[1].acceptedAt);
      let excess = entries.length - MAX_RECORDS;
      for (const [id] of evictable) {
        if (excess <= 0) break;
        delete store.invitations[id];
        excess -= 1;
      }
    }
    const file = this.fileOf(scope);
    if (!file) return;
    mkdirSync(this.dir!, { recursive: true });
    const temp = `${file}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temp, `${JSON.stringify(store, null, 2)}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      renameSync(temp, file);
    } finally {
      if (existsSync(temp)) rmSync(temp, { force: true });
    }
  }

  private expireDue(store: InvitationStore, now: number): boolean {
    let changed = false;
    for (const rec of Object.values(store.invitations)) {
      if (!isTerminal(rec.status) && now >= rec.expiresAt) {
        rec.status = 'expired';
        rec.pendingFollowUp = undefined;
        changed = true;
      }
    }
    return changed;
  }

  reload(scope: SocialScope, at = this.now()): SocialInvitationRecord[] {
    const store = this.loadStore(scope, true);
    if (this.expireDue(store, at)) this.saveStore(scope, store);
    return Object.values(store.invitations).map(cloneRecord);
  }

  /** Explicitly commit an accepted meet/visit invitation. Never call on passive incoming messages. */
  accept(scope: SocialScope, input: {
    invitationId?: string;
    serverRealm?: string;
    worldKey?: string | null;
    inviter: string;
    inviterUuid?: string;
    channel: 'public' | 'private' | 'nearby';
    sourceMessageId?: string;
    ttlMs?: number;
    taskReceiptVersion?: number;
    at?: number;
  }): SocialInvitationRecord {
    const now = input.at ?? this.now();
    const store = this.loadStore(scope);
    this.expireDue(store, now);
    const id = input.invitationId?.trim() || `inv-${randomUUID()}`;
    const record: SocialInvitationRecord = {
      invitationId: id,
      scope: { ...scope },
      serverRealm: input.serverRealm ?? scope.realm,
      worldKey: input.worldKey ?? null,
      inviter: input.inviter.trim(),
      ...(input.inviterUuid ? { inviterUuid: input.inviterUuid.toLowerCase() } : {}),
      channel: input.channel,
      ...(input.sourceMessageId ? { sourceMessageId: input.sourceMessageId } : {}),
      acceptedAt: now,
      expiresAt: now + Math.max(10_000, input.ttlMs ?? DEFAULT_INVITATION_TTL_MS),
      status: 'pending',
      taskReceiptVersion: input.taskReceiptVersion ?? 0,
      telemetry: {},
    };
    store.invitations[id] = record;
    this.saveStore(scope, store);
    return cloneRecord(record);
  }

  get(scope: SocialScope, invitationId: string, at = this.now()): SocialInvitationRecord | null {
    const store = this.loadStore(scope);
    if (this.expireDue(store, at)) this.saveStore(scope, store);
    const rec = store.invitations[invitationId];
    return rec ? cloneRecord(rec) : null;
  }

  /** Read-only projection. A snapshot must never expire, save or replay an invitation. */
  activeHere(scope: SocialScope, world: string, at = this.now()): SocialInvitationRecord[] {
    const store = this.loadStore(scope);
    return Object.values(store.invitations)
      .filter(i => i.worldKey === world && i.serverRealm === scope.realm && i.acceptedAt <= at && i.expiresAt > at && !isTerminal(i.status))
      .sort((a,b) => b.acceptedAt - a.acceptedAt).map(cloneRecord);
  }

  pendingHere(scope: SocialScope, world: string, at = this.now(), visible = (_: SocialInvitationRecord) => true): string[] {
    return this.activeHere(scope, world, at)
      .filter(i => i.channel === 'public' && i.unknownDeliveryAt === undefined && visible(i)).slice(0,3)
      .map(i => i.inviter + '（'
        + (i.status === 'blocked' ? '受阻，待重新核对' : '已约见，未核实会合') + '）');
  }

  list(scope: SocialScope, at = this.now()): SocialInvitationRecord[] {
    const store = this.loadStore(scope);
    if (this.expireDue(store, at)) this.saveStore(scope, store);
    return Object.values(store.invitations).map(cloneRecord);
  }

  activeFor(scope: SocialScope, inviterOrUuid: string, at = this.now(), channel?: SocialInvitationRecord['channel']): SocialInvitationRecord | null {
    const store = this.loadStore(scope);
    if (this.expireDue(store, at)) this.saveStore(scope, store);
    const needle = normKey(inviterOrUuid);
    const matches = Object.values(store.invitations)
      .filter(rec => !isTerminal(rec.status) && (!channel || rec.channel === channel)
        && (normKey(rec.inviter) === needle || (rec.inviterUuid && normKey(rec.inviterUuid) === needle)))
      .sort((a, b) => b.acceptedAt - a.acceptedAt);
    return matches[0] ? cloneRecord(matches[0]) : null;
  }

  linkTask(scope: SocialScope, invitationIdOrInviter: string, taskId: number, receiptVersion: number, at = this.now()): SocialInvitationRecord | null {
    const store = this.loadStore(scope);
    this.expireDue(store, at);
    const needle = normKey(invitationIdOrInviter);
    const target = store.invitations[invitationIdOrInviter]
      ?? Object.values(store.invitations)
        .filter(rec => !isTerminal(rec.status) && (normKey(rec.inviter) === needle || (rec.inviterUuid && normKey(rec.inviterUuid) === needle)))
        .sort((a, b) => b.acceptedAt - a.acceptedAt)[0];
    if (!target || isTerminal(target.status)) return null;
    target.pendingFollowUp = undefined;
    target.taskId = taskId;
    target.status = 'running';
    target.taskReceiptVersion = Math.max(target.taskReceiptVersion, receiptVersion);
    target.blockedReason = undefined;
    this.saveStore(scope, store);
    return cloneRecord(target);
  }

  recordTaskReport(scope: SocialScope, input: {
    taskId?: number;
    kind: string;
    text: string;
    receiptVersion: number;
    playerDistanceBlocks?: number | null;
    at?: number;
  }): SocialInvitationRecord[] {
    if (input.taskId === undefined) return [];
    const now = input.at ?? this.now();
    const store = this.loadStore(scope);
    let changed = this.expireDue(store, now);
    const updated: SocialInvitationRecord[] = [];
    for (const rec of Object.values(store.invitations)) {
      if (rec.taskId !== input.taskId || isTerminal(rec.status)) continue;
      if (input.receiptVersion <= rec.taskReceiptVersion) continue;
      rec.pendingFollowUp = undefined;
      changed = true;
      rec.taskReceiptVersion = Math.max(rec.taskReceiptVersion, input.receiptVersion);
      rec.telemetry.taskTerminal = {
        at: now,
        kind: input.kind,
        taskId: input.taskId,
        receiptVersion: input.receiptVersion,
        ...(input.kind === 'blocked' || input.kind === 'partial' || input.kind === 'cancelled'
          ? { reason: input.text.slice(0, 160) }
          : {}),
      };
      if (input.kind === 'blocked' || input.kind === 'partial') {
        rec.status = 'blocked';
        rec.blockedReason = input.text.slice(0, 240);
      } else if (input.kind === 'cancelled') {
        rec.status = 'cancelled';
        rec.pendingFollowUp = undefined;
      } else if (input.kind === 'done') {
        const dist = input.playerDistanceBlocks ?? null;
        const verified = dist !== null && Number.isFinite(dist) && dist <= MEET_VERIFICATION_RADIUS_BLOCKS;
        rec.telemetry.meetVerification = { at: now, distanceBlocks: dist, verified };
        if (verified) {
          rec.status = 'fulfilled';
          rec.meetVerifiedAt = now;
          rec.pendingFollowUp = undefined;
        } else {
          rec.status = 'pending';
        }
      }
      updated.push(cloneRecord(rec));
    }
    if (changed) this.saveStore(scope, store);
    return updated;
  }

  verifyProximity(scope: SocialScope, inviter: string, distanceBlocks: number, at = this.now()): SocialInvitationRecord | null {
    if (!Number.isFinite(distanceBlocks) || distanceBlocks > MEET_VERIFICATION_RADIUS_BLOCKS) return null;
    const now = at;
    const store = this.loadStore(scope);
    let changed = this.expireDue(store, now);
    const key = normKey(inviter);
    const target = Object.values(store.invitations)
      .filter(rec => !isTerminal(rec.status) && normKey(rec.inviter) === key)
      .sort((a, b) => b.acceptedAt - a.acceptedAt)[0];
    if (!target) {
      if (changed) this.saveStore(scope, store);
      return null;
    }
    target.status = 'fulfilled';
    target.meetVerifiedAt = now;
    target.pendingFollowUp = undefined;
    target.telemetry.meetVerification = { at: now, distanceBlocks, verified: true };
    this.saveStore(scope, store);
    return cloneRecord(target);
  }

  cancel(scope: SocialScope, invitationIdOrInviter: string, reason = 'cancelled', at = this.now()): SocialInvitationRecord | null {
    const store = this.loadStore(scope);
    const needle = normKey(invitationIdOrInviter);
    const target = store.invitations[invitationIdOrInviter]
      ?? Object.values(store.invitations)
        .filter(rec => !isTerminal(rec.status) && normKey(rec.inviter) === needle)
        .sort((a, b) => b.acceptedAt - a.acceptedAt)[0];
    if (!target) return null;
    target.status = 'cancelled';
    target.blockedReason = reason.slice(0, 160);
    target.pendingFollowUp = undefined;
    target.telemetry.taskTerminal = target.telemetry.taskTerminal ?? {
      at,
      kind: 'cancelled',
      ...(target.taskId !== undefined ? { taskId: target.taskId } : {}),
      receiptVersion: target.taskReceiptVersion,
      reason: reason.slice(0, 160),
    };
    this.saveStore(scope, store);
    return cloneRecord(target);
  }

  invalidateRealm(scope: SocialScope, currentRealm: string, at = this.now()): number {
    const store = this.loadStore(scope);
    let invalidated = 0;
    for (const rec of Object.values(store.invitations)) {
      if (rec.serverRealm !== currentRealm && (!isTerminal(rec.status) || rec.pendingFollowUp)) {
        if (!isTerminal(rec.status)) rec.status = 'cancelled';
        rec.blockedReason = 'server_realm_changed';
        rec.pendingFollowUp = undefined;
        invalidated += 1;
      }
    }
    if (this.expireDue(store, at) || invalidated > 0) this.saveStore(scope, store);
    return invalidated;
  }

  /**
   * Gate speech making location/progress claims against current invitation state, receipt version,
   * and verified physical proximity so delayed drafts cannot misreport blocked runs or unverified arrivals.
   */
  evaluateSpeechClaim(scope: SocialScope, input: {
    invitationId?: string;
    inviter?: string;
    text: string;
    draftReceiptVersion?: number;
    currentTaskReceiptVersion: number;
    playerDistanceBlocks?: number | null;
    at?: number;
  }): { allowed: boolean; reason?: string; invitationId?: string; status?: InvitationStatus } {
    const now = input.at ?? this.now();
    const store = this.loadStore(scope);
    if (this.expireDue(store, now)) this.saveStore(scope, store);

    const rec = input.invitationId
      ? store.invitations[input.invitationId]
      : input.inviter
        ? Object.values(store.invitations)
          .filter(r => normKey(r.inviter) === normKey(input.inviter!))
          .sort((a, b) => b.acceptedAt - a.acceptedAt)[0]
        : undefined;
    if (!rec) return input.invitationId ? { allowed: false, reason: 'unknown_invitation' } : { allowed: true };

    if (rec.unknownDeliveryAt !== undefined) {
      return { allowed: false, reason: 'unknown_previous_delivery', invitationId: rec.invitationId, status: rec.status };
    }
    const dist = input.playerDistanceBlocks ?? null;
    const withinMeetRadius = dist !== null && Number.isFinite(dist) && dist >= 0 && dist <= MEET_VERIFICATION_RADIUS_BLOCKS;

    if (ARRIVAL_CLAIM_RE.test(input.text) && (!withinMeetRadius || rec.status === 'cancelled' || rec.status === 'expired')) {
      return {
        allowed: false,
        reason: 'arrival_claim_unverified',
        invitationId: rec.invitationId,
        status: rec.status,
      };
    }

    if (PROGRESS_CLAIM_RE.test(input.text)) {
      if (rec.status === 'blocked' || rec.status === 'cancelled' || rec.status === 'expired' || rec.status === 'fulfilled') {
        return {
          allowed: false,
          reason: `stale_progress_draft_${rec.status}`,
          invitationId: rec.invitationId,
          status: rec.status,
        };
      }
      if (input.draftReceiptVersion !== undefined && input.draftReceiptVersion < Math.max(rec.taskReceiptVersion, input.currentTaskReceiptVersion)) {
        return {
          allowed: false,
          reason: 'stale_receipt_version',
          invitationId: rec.invitationId,
          status: rec.status,
        };
      }
    }

    if (rec.status === 'blocked' && BLOCK_EXPLANATION.test(input.text) && rec.blockedExplainedAt !== undefined && rec.blockedExplainedVersion === rec.taskReceiptVersion) {
      return {
        allowed: false,
        reason: 'duplicate_blocked_explanation',
        invitationId: rec.invitationId,
        status: rec.status,
      };
    }

    return { allowed: true, invitationId: rec.invitationId, status: rec.status };
  }

  recordRateLimitedFollowUp(scope: SocialScope, invitationId: string, input: {
    channel: 'public' | 'private';
    to?: string;
    draftText: string;
    cooldownRemainingMs: number;
    reason: string;
    at?: number;
  }): SocialInvitationRecord | null {
    const now = input.at ?? this.now();
    const store = this.loadStore(scope);
    const rec = store.invitations[invitationId];
    if (!rec || rec.channel !== input.channel || rec.expiresAt <= now || isTerminal(rec.status)
      || rec.unknownDeliveryAt !== undefined || (input.channel === 'private' && normKey(input.to ?? '') !== normKey(rec.inviter))) return null;
    rec.pendingFollowUp = {
      channel: input.channel,
      ...(input.to ? { to: input.to } : {}),
      draftText: input.draftText,
      receiptVersion: rec.taskReceiptVersion,
      reason: input.reason.slice(0, 120),
      createdAt: rec.pendingFollowUp?.createdAt ?? now,
      earliestSendAt: now + Math.max(1_000, input.cooldownRemainingMs),
      coalescedCount: (rec.pendingFollowUp?.coalescedCount ?? 0) + 1,
    };
    this.saveStore(scope, store);
    return cloneRecord(rec);
  }

  clearPendingFollowUp(scope: SocialScope, invitationId: string, reason?: string): void {
    const store = this.loadStore(scope);
    const rec = store.invitations[invitationId];
    if (!rec?.pendingFollowUp) return;
    rec.pendingFollowUp = undefined;
    if (reason) rec.blockedReason = reason.slice(0, 160);
    this.saveStore(scope, store);
  }

  dueFollowUps(scope: SocialScope, currentRealm: string, at = this.now()): Array<{
    invitation: SocialInvitationRecord;
    followUp: InvitationPendingFollowUp;
  }> {
    const store = this.loadStore(scope);
    let changed = this.expireDue(store, at);
    const due: Array<{ invitation: SocialInvitationRecord; followUp: InvitationPendingFollowUp }> = [];
    for (const rec of Object.values(store.invitations)) {
      if (!rec.pendingFollowUp) continue;
      if (isTerminal(rec.status) || rec.serverRealm !== currentRealm || rec.unknownDeliveryAt !== undefined
        || rec.pendingFollowUp.channel !== rec.channel
        || rec.pendingFollowUp.receiptVersion !== rec.taskReceiptVersion) {
        rec.pendingFollowUp = undefined;
        changed = true;
        continue;
      }
      if (at >= rec.pendingFollowUp.earliestSendAt) {
        due.push({ invitation: cloneRecord(rec), followUp: { ...rec.pendingFollowUp } });
      }
    }
    if (changed) this.saveStore(scope, store);
    return due;
  }

  recordClientSend(scope: SocialScope, invitationId: string, input: {
    status: 'sent' | 'voice-queued' | 'rejected' | 'unknown-delivery';
    channel: string;
    callId?: string;
    text?: string;
    at?: number;
  }): SocialInvitationRecord | null {
    const now = input.at ?? this.now();
    const store = this.loadStore(scope);
    const rec = store.invitations[invitationId];
    if (!rec) return null;
    rec.telemetry.clientSend = {
      at: now,
      status: input.status,
      channel: input.channel,
      ...(input.callId ? { callId: input.callId } : {}),
      ...(input.text ? { messagePreview: input.text.slice(0, 80) } : {}),
    };
    if (input.status === 'sent' || input.status === 'voice-queued') {
      rec.pendingFollowUp = undefined;
      if (rec.status === 'blocked' && BLOCK_EXPLANATION.test(input.text ?? '')) {
        rec.blockedExplainedAt = now;
        rec.blockedExplainedVersion = rec.taskReceiptVersion;
      }
    } else if (input.status === 'unknown-delivery') {
      rec.unknownDeliveryAt = now;
      rec.pendingFollowUp = undefined;
    }
    this.saveStore(scope, store);
    return cloneRecord(rec);
  }

  recordAudioPlayback(scope: SocialScope, requestId: string, state: string, at = this.now(), invitationId?: string): SocialInvitationRecord | null {
    const store = this.loadStore(scope);
    const target = (invitationId ? store.invitations[invitationId] : undefined)
      ?? Object.values(store.invitations).find(rec => rec.telemetry.audioPlayback?.requestId === requestId);
    if (!target) return null;
    const prev = target.telemetry.audioPlayback;
    const next: NonNullable<InvitationTelemetry['audioPlayback']> = {
      requestId,
      state,
      ...(prev?.admittedAt !== undefined ? { admittedAt: prev.admittedAt } : {}),
      ...(prev?.firstFrameAt !== undefined ? { firstFrameAt: prev.firstFrameAt } : {}),
      ...(prev?.completedAt !== undefined ? { completedAt: prev.completedAt } : {}),
    };
    if ((state === 'queued' || state === 'admitted') && next.admittedAt === undefined) next.admittedAt = at;
    if ((state === 'first-frame' || state === 'playing') && next.firstFrameAt === undefined) next.firstFrameAt = at;
    if (['sent', 'failed', 'cancelled', 'unknown'].includes(state)) next.completedAt = at;
    target.telemetry.audioPlayback = next;
    this.saveStore(scope, store);
    return cloneRecord(target);
  }
}
