/**
 * Touhou Little Maid body: an existing TLM maid NPC owned by the authenticated player, controlled through the Qiandengji maid bridge
 * (qiandengji-maids/v1). Reuses paper/integrations/touhou-maids/agent/maid-port.mjs unchanged: `createMaidPort(bot)` (plugin channel
 * `qiandengji:maid_request` with `/qdmaid` + `QD_MAID` system-line fallback, request pacing, reply correlation, effect verification),
 * `MAID_TOOL` (action catalog + schema) and its write/receipt rules (writes need a retained requestId; unknown is never retried).
 *
 * The maid is autonomous (native TLM AI): body-neutral motion verbs such as move/attack/mine are NOT offered; the harness sets modes
 * (follow/stay/sit/task/schedule) and reads context/inventory/receipts instead.
 */
import { createMaidPort, MAID_TOOL } from '../../../../paper/integrations/touhou-maids/agent/maid-port.mjs';
import { ArgumentError, BaseBodyAdapter, type BodyAdapterOptions, only, optInt, str } from './base.ts';
import type { ActionReceipt, ActionSupport, ActionVerb, BodyAction, BodyCapabilities, BodyEventKind, BodyIdentity, BodySnapshot, NativeActionInfo } from './types.ts';
import { BODY_PROTOCOL } from './types.ts';
import { observation, workSample } from './observation.ts';
import { chatIdentity } from './chat.ts';

/** Mineflayer-like owner connection required by createMaidPort (raw client with uuid + chat + messagestr events). */
export interface MaidConnectionLike {
  _client: { uuid?: string; write: (...a: any[]) => void; on: (...a: any[]) => unknown; off: (...a: any[]) => unknown; once: (...a: any[]) => unknown };
  chat: (text: string) => void;
  on: (...a: any[]) => unknown;
  off: (...a: any[]) => unknown;
  player?: { uuid?: string };
}
interface MaidPort { request(args: Record<string, unknown>): Promise<unknown>; close(): void; readonly transport: string; readonly workshopSupported: boolean }
interface MaidPortOptions { timeoutMs?: number; onDialogue?: (v: MaidReply) => void; onLifecycle?: (v: MaidReply) => void; onChatResult?: (v: MaidReply) => void }
/** maid-port.mjs is untyped JS; this is its documented signature. */
const openMaidPort = createMaidPort as unknown as (bot: MaidConnectionLike, options: MaidPortOptions) => MaidPort;
interface MaidReply { ok: boolean; action?: string; requestId?: string; status?: string; reason?: string; error?: string; data?: Record<string, any>; sampledAt?: string; retryAllowed?: false; operationId?: string }

export interface MaidAdapterOptions extends BodyAdapterOptions {
  connection: MaidConnectionLike;
  /** Exact companion UUID. Without it, only a single verified owned body can be bound. */
  companionId?: string;
  /** @deprecated Use companionId. Retained for established body bindings. */
  maidId?: string;
  serverId: string;
  timeoutMs?: number;
  /** Read `context` every pollMs to report life/position changes (0 = off). Default 0 (lifecycle events are pushed by the bridge). */
  pollMs?: number;
  /** Query `receipt` for accepted (pending/reserved) writes every resultPollMs (0 = off). Default 3000. Never re-sends the write. */
  resultPollMs?: number;
}

const WRITES = new Set(['brain', 'chat', 'talk', 'follow', 'recall', 'stay', 'speak', 'ack', 'sit', 'task', 'make', 'schedule', 'pickup', 'transfer', 'equip', 'skin', 'voice', 'voice-test', 'mute', 'resource-pack', 'rename', 'cast']);
const ALL_ACTIONS: string[] = (MAID_TOOL.parameters.properties.action as { enum: string[] }).enum;

const ACTIONS: Partial<Record<ActionVerb, ActionSupport & { action: string }>> = {
  follow: { action: 'follow', native: '/qdmaid follow', async: false, args: [], notes: 'follows the owner (the authenticated player) only' },
  stay: { action: 'stay', native: '/qdmaid stay', async: false, args: [] },
  sit: { action: 'sit', native: '/qdmaid sit', async: false, args: [] },
  recall: { action: 'recall', native: '/qdmaid recall', async: false, args: [], notes: 'brings the companion to the owner; reports actual arrival' },
  chat: { action: 'speak', native: '/qdmaid speak', async: false, args: ['text'], notes: 'the companion says host-provided text (≤140 chars)' },
  equip: { action: 'equip', native: '/qdmaid equip', async: false, args: ['hand', 'slot'] },
  transfer: { action: 'transfer', native: '/qdmaid transfer', async: false, args: ['direction', 'slot', 'count', 'playerSlot'] },
  craft: { action: 'make', native: '/qdmaid make (workshop)', async: true, args: ['workshopId', 'recipeId', 'quantity', 'inventory'], notes: 'read workshop first; settles via receipt' },
  cast: { action: 'cast', native: '/qdmaid cast', async: true, args: ['spellId'], notes: 'read context.companion.rpg.spells first' },
  pickup: { action: 'pickup', native: '/qdmaid pickup', async: false, args: ['enabled'], notes: 'toggles native item pickup mode' },
  observe: { action: 'context', native: '/qdmaid context', async: false, args: [] },
  inventory: { action: 'inventory', native: '/qdmaid inventory', async: false, args: [] },
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RESOURCE_KEY = /^[a-z0-9_.-]+:[a-z0-9_./-]+$/;
const key = (v: unknown) => typeof v === 'string' && RESOURCE_KEY.test(v) ? v : null;
const uuid = (v: unknown) => typeof v === 'string' && UUID.test(v) ? v.toLowerCase() : null;
const generation = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v) ? v : null;

// Keep the original v1 request, owner and memory namespace. A supplied alias must agree.
function companionId(d?: { companionId?: unknown; maidId?: unknown }): string | null {
  if (!d) return null;
  const id = uuid(d.companionId === undefined ? d.maidId : d.companionId);
  return d.maidId !== undefined && uuid(d.maidId) !== id ? null : id;
}

/** Legacy dimension/position can be a registration record, including while the NPC is unloaded. */
function currentLevel(ctx: Record<string, any> | null) {
  const worldKey = ctx?.loaded === true && ctx.lifeState === 'alive' ? key(ctx.worldKey) : null;
  return { worldKey,
    uuid: worldKey ? uuid(ctx?.worldUuid) : null,
    instanceId: worldKey && typeof ctx?.instanceId === 'string' && ctx.instanceId.trim() ? ctx.instanceId : null,
    dimension: worldKey ? key(ctx?.dimensionType) : null };
}

export class MaidBodyAdapter extends BaseBodyAdapter {
  readonly kind = 'maid' as const;
  private port: MaidPort | null = null;
  private maidId: string | null;
  private name: string | null = null;
  private lastContext: Record<string, any> | null = null;
  private contextAt = NaN;
  private contextOwner: string | null = null;
  private readonly issued = new Map<string, string>();
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private resultTimer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly options: MaidAdapterOptions) {
    super(options.now, options.hearing);
    this.maidId = companionId(options);
    if (this.maidId === null && (options.companionId !== undefined || options.maidId !== undefined))
      throw new ArgumentError('Invalid or conflicting companion identity');
  }

  private owner(): string | null { return this.options.connection._client.uuid ?? this.options.connection.player?.uuid ?? null; }

  identity(): BodyIdentity | null {
    if (!this.maidId) return null;
    return { kind: 'maid', bodyId: this.maidId, name: this.name, ownerId: this.owner(),
      world: { serverId: this.options.serverId, ...currentLevel(this.lastContext) },
      scope: { realm: this.options.serverId, account: `maid:${this.maidId}`, agent: (this.name ?? this.maidId).toLowerCase() },
      generation: generation(this.lastContext?.generationSha256) };
  }

  activitySample() {
    // Older controllers omit workPending. Loaded/alive or an empty local
    // receipt list says nothing about work that the server is still doing.
    if (this.state !== 'ready' || !this.contextOwner || this.contextOwner !== uuid(this.owner())) return null;
    return workSample(this.identity(), this.contextAt, this.lastContext?.workPending, this.now());
  }

  capabilities(): BodyCapabilities {
    const actions: BodyCapabilities['actions'] = {};
    for (const [verb, s] of Object.entries(ACTIONS) as Array<[ActionVerb, ActionSupport & { action: string }]>) {
      if (verb === 'craft' && this.port && !this.port.workshopSupported) continue;
      const { action: _a, ...support } = s; actions[verb] = support;
    }
    actions.stop = { native: '/qdmaid stay', async: false, args: [], notes: 'stop = switch to stay mode (no generic cancel in TLM)' };
    const parameters = MAID_TOOL.parameters;
    const routingKeys = new Set(['action', 'requestId', 'maidId', 'companionId']);
    const schema = { ...parameters, properties: Object.fromEntries(Object.entries(parameters.properties)
      .filter(([key]) => !routingKeys.has(key))),
      required: parameters.required.filter(key => !routingKeys.has(key)) };
    const nativeActions: NativeActionInfo[] = ALL_ACTIONS.map(a => ({ name: a, readOnly: !WRITES.has(a) || a === 'brain',
      description: `Companion ${a}`, schema }));
    const events: BodyEventKind[] = ['dialogue', 'death', 'respawn', 'lifecycle', 'action_result', 'safety', ...(this.options.pollMs ? ['status', 'dimension'] as BodyEventKind[] : [])];
    return { protocol: BODY_PROTOCOL, kind: 'maid', transport: this.port ? `maid-${this.port.transport}` : 'maid', actions, nativeActions, events,
      snapshot: ['lifeState', 'dimension', 'position', 'inventory', 'text'],
      lifecycle: { spawn: 'bind-existing', reconnect: true, destroy: 'detach' }, perception: this.options.pollMs ? 'push+poll' : 'push',
      safety: { antiCheatStop: true, paceLimits: true, nativeGuards: ['maid-port command pacing (80ms plugin / 1.1s chat)', 'max 8 pending', 'TLM ownership', 'no automatic retry/recreate'] },
      limits: ['Autonomous NPC: no direct move/attack/mine/place; use modes (follow/stay/sit/task/schedule) and recall.',
        'Only binds an existing owned companion.', 'Uses the owner connection; when it closes the port closes (no auto reconnect inside maid-port).'] };
  }

  protected connected(): boolean { return !!this.port && (this.state === 'ready' || this.state === 'dead'); }

  protected async doSpawn(): Promise<void> {
    if (!this.port) {
      this.port = openMaidPort(this.options.connection, { timeoutMs: this.options.timeoutMs ?? 5000,
        onDialogue: (v: MaidReply) => this.onDialogue(v), onLifecycle: (v: MaidReply) => this.onLifecycle(v), onChatResult: (v: MaidReply) => this.onChatResult(v) });
      this.options.connection._client.once('end', () => { this.port = null; this.lastContext = null; if (this.state !== 'destroyed') this.setState('detached', 'owner connection closed'); });
    }
    if (!this.maidId) {
      const list = await this.port.request({ action: 'list' }) as MaidReply;
      const rows = list.ok && list.data ? ('companions' in list.data ? list.data.companions : list.data.maids) : undefined;
      if (!Array.isArray(rows) || rows.length !== 1 || !companionId(rows[0])) throw new Error('Expected one owned companion or a configured companionId');
      if (list.data?.companions !== undefined && list.data?.maids !== undefined &&
          (!Array.isArray(list.data.maids) || list.data.maids.length !== 1 || companionId(list.data.maids[0]) !== companionId(rows[0]) ||
           (list.data.maids[0]?.ownerId !== undefined && uuid(list.data.maids[0].ownerId) !== uuid(this.owner()))))
        throw new Error('Conflicting companion rosters');
      if (rows[0].ownerId !== undefined && (!uuid(this.owner()) || uuid(rows[0].ownerId) !== uuid(this.owner())))
        throw new Error('Companion owner mismatch');
      this.maidId = companionId(rows[0]); this.name = rows[0].name ?? null;
    }
    const ctx = await this.port.request({ action: 'context', maidId: this.maidId }) as MaidReply;
    if (!this.validContext(ctx)) throw new Error(`companion context unavailable: ${ctx.reason ?? ctx.error ?? ctx.status ?? 'unverified context'}`);
    this.applyContext(ctx);
    if (this.options.pollMs) { this.pollTimer = setInterval(() => void this.poll(), this.options.pollMs); this.pollTimer.unref?.(); }
    const rms = this.options.resultPollMs ?? 3000;
    if (rms > 0) { this.resultTimer = setInterval(() => void this.reconcile(), rms); this.resultTimer.unref?.(); }
  }

  /** Settle pending or uncertain writes by the original operationId. */
  async reconcile(): Promise<void> {
    await this.reconcileReceipts();
  }

  protected async doDestroy(): Promise<void> {
    if (this.pollTimer) clearInterval(this.pollTimer); if (this.resultTimer) clearInterval(this.resultTimer);
    this.pollTimer = this.resultTimer = null;
    this.port?.close(); this.port = null; this.lastContext = null;
  }

  private validContext(reply: MaidReply): boolean {
    return reply.ok && this.mine(reply) && !!observation(reply.sampledAt, this.now()).current;
  }

  private applyContext(reply: MaidReply): void {
    const data = reply.data!, observedAt = Date.parse(reply.sampledAt!);
    if (this.lastContext && observedAt < this.contextAt) return;
    const prev = this.lastContext;
    this.lastContext = { ...data };
    this.contextAt = observedAt;
    this.contextOwner = uuid(this.owner());
    if (typeof data.name === 'string') this.name = data.name;
    if (data.lifeState === 'dead' && this.state === 'ready') this.state = 'dead';
    if (data.lifeState === 'alive' && this.state === 'dead') this.state = 'ready';
    if (prev && prev.lifeState !== data.lifeState) this.emit({ kind: data.lifeState === 'dead' ? 'death' : data.lifeState === 'alive' ? 'respawn' : 'status',
      text: `伙伴 ${this.name ?? this.maidId} ${prev.lifeState} → ${data.lifeState}`, data: { lifeState: data.lifeState } });
    const from = currentLevel(prev).worldKey, to = currentLevel(data).worldKey;
    if (from && to && from !== to) this.emit({ kind: 'dimension', text: `伙伴世界 ${from} → ${to}`, data: { from, to } });
  }

  async poll(): Promise<void> {
    if (!this.port || !this.maidId) return;
    const port = this.port;
    try { const r = await port.request({ action: 'context', maidId: this.maidId }) as MaidReply;
      if (this.port === port && this.validContext(r)) this.applyContext(r);
    } catch (error) { this.fail(error); }
  }

  private mine(v: MaidReply): boolean {
    return !!this.maidId && companionId(v.data) === this.maidId &&
      (v.data?.ownerId === undefined || (!!uuid(this.owner()) && uuid(v.data.ownerId) === uuid(this.owner())));
  }

  private onDialogue(v: MaidReply): void {
    if (!this.mine(v)) return;
    const d = v.data!;
    const speaker = d.speaker ?? d.playerName ?? null;
    this.emit({ kind: 'dialogue', text: String(d.text ?? d.message ?? 'dialogue'), severity: 3,
      data: { eventId: d.eventId, sessionKey: d.sessionKey, speaker, ...chatIdentity({ ...d, speaker }, this.name),
        memoryNamespace: d.memoryNamespace ?? null, untrusted: true }, raw: v });
  }
  private onLifecycle(v: MaidReply): void {
    if (!this.mine(v)) return;
    const d = v.data!;
    if (d.lifeState === 'dead') {
      if (this.state === 'ready') this.state = 'dead';
      const death = d.death ?? {};
      this.emit({ kind: 'death', text: `[伙伴·死亡] ${death.name ?? this.name ?? ''}${death.position ? ` @ ${JSON.stringify(death.position)}` : ''}`, data: { lifeState: 'dead', death, eventId: v.requestId }, raw: v });
    } else if (d.recovery) {
      if (this.state === 'dead') this.state = 'ready';
      this.emit({ kind: 'respawn', text: `[伙伴·恢复] ${d.recovery.name ?? this.name ?? ''}（观察时间，不是实际复活时间）`, data: { lifeState: d.lifeState, recovery: d.recovery }, raw: v });
    } else this.emit({ kind: 'lifecycle', text: `伙伴状态 ${d.lifeState}`, data: { lifeState: d.lifeState }, raw: v });
    // A recovery announcement is not a new loaded context.
    if (this.lastContext) this.lastContext = { ...this.lastContext, lifeState: d.lifeState, loaded: false };
  }
  private onChatResult(v: MaidReply): void {
    if (!this.mine(v)) return;
    const d = v.data!;
    const id = String(d.operationId ?? v.requestId);
    const ok = d.status === 'replied';
    const reply = d.observation?.reply;
    if (this.issued.get(id) === 'chat' && (!d.action || d.action === 'chat'))
      this.settle(id, ok ? 'completed' : d.status === 'unknown' ? 'unknown' : 'failed', ok ? `回复：${reply ?? ''}` : `chat ${d.status}`, d, v);
    else this.emit({ kind: 'dialogue', text: ok ? String(reply ?? '') : `chat ${d.status}`,
      data: { operationId: id, status: d.status, ...chatIdentity({ outgoing: true }, this.name), conversation: d.observation?.conversation ?? null }, raw: v });
  }

  /** Unified verb → maid-port request args (validated again by maidCommand inside the port). */
  private map(a: BodyAction & { verb: ActionVerb; requestId: string }): Record<string, unknown> {
    const args = a.args ?? {};
    const base = { maidId: this.maidId, requestId: a.requestId };
    if (a.verb === 'native') {
      const act = a.name!;
      if (('maidId' in args || 'companionId' in args) && companionId(args) !== this.maidId)
        throw new ArgumentError('companionId must match the bound body');
      const extra = { ...args }; delete extra.companionId; delete extra.maidId; delete extra.requestId; delete extra.action;
      return act === 'list' || act === 'nearby' ? { action: act, ...(WRITES.has(act) ? { requestId: a.requestId } : {}), ...extra }
        : { action: act, maidId: this.maidId, ...(WRITES.has(act) && !(act === 'brain' && extra.choice === undefined) ? { requestId: a.requestId } : {}), ...extra };
    }
    if (a.verb === 'stop') return { action: 'stay', ...base };
    const s = ACTIONS[a.verb];
    if (!s) throw new ArgumentError(`unsupported verb ${a.verb}`);
    switch (a.verb) {
      case 'follow': case 'stay': case 'sit': case 'recall':
        only(args, a.verb === 'follow' ? ['player'] : [], a.verb);
        if (a.verb === 'follow' && args.player !== undefined) throw new ArgumentError('a companion only follows its owner; omit player');
        return { action: s.action, ...base };
      case 'chat': only(args, ['text'], 'chat'); return { action: 'speak', ...base, text: str(args.text, 'text', 140) };
      case 'equip': only(args, ['hand', 'slot'], 'equip'); return { action: 'equip', ...base, hand: args.hand ?? 'main', slot: optInt(args.slot, 'slot', 0, 255) };
      case 'transfer': only(args, ['direction', 'slot', 'count', 'playerSlot'], 'transfer');
        return { action: 'transfer', ...base, direction: args.direction, slot: args.slot, count: args.count ?? 1, ...(args.playerSlot !== undefined ? { playerSlot: args.playerSlot } : {}) };
      case 'craft': only(args, ['workshopId', 'recipeId', 'quantity', 'inventory'], 'craft');
        return { action: 'make', ...base, workshopId: args.workshopId, recipeId: args.recipeId, ...(args.quantity !== undefined ? { quantity: args.quantity } : {}), ...(args.inventory ? { inventory: args.inventory } : {}) };
      case 'cast': only(args, ['spellId'], 'cast'); return { action: 'cast', ...base, spellId: str(args.spellId, 'spellId', 48) };
      case 'pickup': only(args, ['enabled'], 'pickup'); return { action: 'pickup', ...base, enabled: args.enabled ?? true };
      case 'observe': only(args, [], 'observe'); return { action: 'context', maidId: this.maidId };
      case 'inventory': only(args, [], 'inventory'); return { action: 'inventory', maidId: this.maidId };
      default: throw new ArgumentError(`unsupported verb ${a.verb}`);
    }
  }

  protected async doAct(action: BodyAction & { verb: ActionVerb; requestId: string }): Promise<ActionReceipt> {
    if (action.verb === 'stop') return this.doStop('stop requested', action.requestId);
    const req = this.map(action);
    if (req.requestId && WRITES.has(String(req.action))) {
      this.issued.set(action.requestId, String(req.action));
      if (this.issued.size > 500) this.issued.delete(this.issued.keys().next().value!);
    }
    const r = await this.port!.request(req) as MaidReply;
    return this.fromReply(action.requestId, action.verb, String(req.action), r);
  }

  private fromReply(requestId: string, verb: ActionVerb, action: string, r: MaidReply): ActionReceipt {
    if (r.status === 'not_dispatched') return this.receipt(requestId, verb, 'rejected', `not dispatched: ${r.reason ?? r.error ?? 'refused'}`, { data: r });
    if (!r.ok) {
      const unknown = r.status === 'unknown' || r.status === 'unavailable';
      return this.receipt(requestId, verb, unknown ? 'unknown' : 'failed', r.error ?? r.reason ?? 'companion bridge refused', { executionId: requestId, data: r });
    }
    const d = r.data ?? {};
    if ((('companionId' in d || 'maidId' in d) && !this.mine(r)) ||
        (d.ownerId !== undefined && (!uuid(this.owner()) || uuid(d.ownerId) !== uuid(this.owner()))))
      return this.receipt(requestId, verb, 'unknown', 'Companion identity mismatch');
    if (action === 'context') {
      if (!this.validContext(r)) return this.receipt(requestId, verb, 'unknown', 'Unverified companion context');
      this.applyContext(r);
    }
    if (WRITES.has(action) && ((d.operationId !== undefined && d.operationId !== requestId)
      || (d.action !== undefined && d.action !== action) || (d.requestId !== undefined && d.requestId !== requestId)))
      return this.receipt(requestId, verb, 'unknown', 'Companion action or original request ID mismatch');
    const status = typeof d.status === 'string' ? d.status : null;
    // chat/make/cast may be pending: settle later through chat-result or receipt.
    if (status && ['pending', 'reserved', 'running', 'accepted'].includes(status)) return this.receipt(requestId, verb, 'accepted', `${action} ${status}`, { executionId: requestId, data: d });
    if (status && ['rejected', 'cancelled', 'failed'].includes(status)) return this.receipt(requestId, verb, 'failed', `${action} ${status}${d.nextStep ? `: ${d.nextStep}` : ''}`, { executionId: requestId, data: d });
    if (status === 'unknown' || (action === 'receipt' && (d.terminal === false || !['applied', 'completed', 'replied'].includes(status ?? '')
      || (d.action === 'walk' && !walkProven(d)))))
      return this.receipt(requestId, verb, 'unknown', `${action} result unknown; query receipt, do not retry`, { executionId: requestId });
    return this.receipt(requestId, verb, 'completed', summarize(action, d), { executionId: requestId, data: d });
  }

  protected async doResult(requestId: string): Promise<ActionReceipt | null> {
    const known = this.receipts.get(requestId);
    if (!this.port || !this.maidId) return null;
    const native = this.issued.get(requestId) ?? (known && ACTIONS[known.verb]?.action) ?? (known?.verb === 'stop' ? 'stay' : undefined);
    const r = await this.port.request({ action: 'receipt', maidId: this.maidId, operationId: requestId, ...(native && WRITES.has(native) ? { operationAction: native } : {}) }) as MaidReply;
    if (!r.ok || !this.mine(r) || r.data?.operationId !== requestId ||
        (r.data.requestId !== undefined && r.data.requestId !== requestId) ||
        (r.data.ownerId !== undefined && uuid(r.data.ownerId) !== uuid(this.owner())) ||
        (native && native !== r.data.action) || (!WRITES.has(r.data.action) && r.data.action !== 'walk')) return null;
    const verb = known?.verb ?? (Object.keys(ACTIONS) as ActionVerb[]).find(v => ACTIONS[v]?.action === r.data?.action) ?? 'native';
    return this.fromReply(requestId, verb, 'receipt', r);
  }

  protected async doStop(reason: string, requestId: string): Promise<ActionReceipt> {
    const r = await this.port!.request({ action: 'stay', maidId: this.maidId, requestId }) as MaidReply;
    if (r.ok && [...this.receipts.values()].some(v => v.status === 'accepted' || v.status === 'unknown'))
      return this.receipt(requestId, 'stop', 'unknown', 'Stay mode cannot confirm cancellation of a pending maid operation');
    return this.fromReply(requestId, 'stop', 'stay', r.ok ? r : { ...r, error: `${r.error ?? r.reason ?? 'stay failed'} (${reason})` });
  }

  async snapshot(signal?: AbortSignal): Promise<BodySnapshot> {
    signal?.throwIfAborted();
    const port = this.port;
    if (!port || !this.maidId) throw new Error('No connected maid to sample');
    const [c, i] = await Promise.all([port.request({ action: 'context', maidId: this.maidId }),
      port.request({ action: 'inventory', maidId: this.maidId }).catch(() => null)]) as [MaidReply, MaidReply | null];
    signal?.throwIfAborted();
    if (port !== this.port || !c.ok || !this.mine(c)) throw new Error('No matching companion context');
    const ctx = c.data!, now = this.now();
    const live = ctx.lifeState === 'alive' && ctx.loaded === true;
    const level = currentLevel(ctx);
    const p = level.worldKey ? ctx.position : null;
    const bag = live && i?.ok && this.mine(i) && observation(i.sampledAt, now).current && observation(c.sampledAt, now).current
      ? backpackCounts(i.data!) : null;
    const stamp = bag ? Math.min(Date.parse(c.sampledAt!), Date.parse(i!.sampledAt!)) : c.sampledAt;
    const { sampledAt, current } = observation(stamp, now, {
      position: Array.isArray(p) && p.length === 3 ? { x: p[0], y: p[1], z: p[2] } : p,
      dimension: level.dimension, health: live ? ctx.health : null, inventory: bag,
    });
    if (current && !this.validContext(c)) throw new Error('Companion context identity mismatch');
    if (current) this.applyContext(c);
    else this.lastContext = null;
    return { sampledAt, lifeState: !current ? 'unknown' : live ? 'alive' : ctx.lifeState === 'dead' ? 'dead'
        : ctx.loaded === false || ctx.lifeState === 'unloaded_or_unavailable' ? 'unloaded' : 'unknown',
      position: current?.position ?? null, dimension: current?.dimension ?? null, health: current?.health ?? null,
      maxHealth: current && live && Number.isFinite(ctx.maxHealth) ? ctx.maxHealth : null, food: null,
      inventory: current?.inventory ?? null, entities: null, text: current ? summarize('context', ctx) : null, raw: ctx };
  }

  protected healthExtra() { return { extra: { transport: this.port?.transport ?? null, workshop: this.port?.workshopSupported ?? false, companionId: this.maidId } }; }
}

/** Walk is a private controller operation. A historical result is not a new movement capability. */
function walkProven(d: Record<string, any>): boolean {
  const p = d.actualPosition;
  if (d.status !== 'completed' || d.goalCompleted !== true || d.observation?.arrived !== true
    || !key(d.targetWorldKey) || !uuid(d.targetWorldUuid) || p?.worldKey !== d.targetWorldKey
    || uuid(p?.worldUuid) !== uuid(d.targetWorldUuid) || (p.dimension !== undefined && p.dimension !== p.worldKey)) return false;
  let target = d.arguments;
  if (typeof target === 'string') {
    try { target = JSON.parse(target); } catch { return false; }
  }
  if (!['x','y','z'].every(axis => Number.isFinite(p[axis]) && Number.isFinite(target?.[axis]))) return false;
  return Math.hypot(p.x - target.x, p.y - target.y, p.z - target.z) <= 0.9;
}

/** HybridMaidPlugin.inventory includes locked backing slots. Ignore display names and separately listed gear. */
function backpackCounts(data: Record<string, unknown>): Record<string, number> | null {
  if (!Array.isArray(data.slots) || !Array.isArray(data.usableSlotIndexes)) return null;
  const unlocked = new Set(data.usableSlotIndexes);
  if (unlocked.size !== data.usableSlotIndexes.length || [...unlocked].some(s => !Number.isSafeInteger(s) || s < 0)) return null;
  const seen = new Set<number>(), counts = new Map<string, number>();
  for (const row of data.slots) {
    if (!Number.isSafeInteger(row?.slot) || row.slot < 0 || seen.has(row.slot)) return null;
    seen.add(row.slot);
    if (!unlocked.has(row.slot)) continue;
    if (typeof row.id !== 'string' || !/^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(row.id)
      || !Number.isSafeInteger(row.count) || row.count <= 0) return null;
    counts.set(row.id, (counts.get(row.id) ?? 0) + row.count);
  }
  return Object.fromEntries(counts);
}

function summarize(action: string, d: Record<string, any>): string {
  if (action === 'context') return `伙伴 ${d.name ?? companionId(d) ?? ''}：${d.lifeState ?? '状态未知'}${d.mode ? `，模式 ${d.mode}` : ''}，${currentLevel(d).worldKey ?? '未核实当前世界'}`;
  if (action === 'receipt') return `receipt ${d.action ?? ''} ${d.status ?? 'ok'}`;
  return `${action} ok${d.status ? ` (${d.status})` : ''}`;
}
