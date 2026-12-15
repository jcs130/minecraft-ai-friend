import { createHash, randomUUID } from 'node:crypto';
import { normalizeDimension } from '../../core/escape.ts';
import { operationObservation } from '../../core/operation-experience.ts';
import type { ExecutionReceipt, ToolDef, ToolOutcome, WorldHost, WorldRequestFacts } from '../contracts/host.ts';
import type { ClientEnvironment } from './runtime.ts';
import { bodyActivity, nativeActivity } from './body-activity.ts';
import { createBodyNotebook } from './body-notebook.ts';
import type { GameMemoryBook } from '../../core/game-memory.ts';
import { createBodyHearing } from './body-hearing.ts';
import { createBodyVision } from './body-vision.ts';
import { ACTION_VERBS, BODY_PROTOCOL, type ActionReceipt, type ActionVerb, type BodyAdapter,
  type BodyEvent, type BodyIdentity, type BodySnapshot } from './body-contract.ts';

const active = new WeakSet<BodyAdapter>();
const leases = new Set<{ kind: BodyAdapter['kind']; keys: Set<string> }>();
const digest = (key: string) => createHash('sha256').update(key).digest('hex');
const transportId = (id: string) => /^[a-zA-Z0-9_-]{8,48}$/.test(id) ? id : 'b_' + digest(id).slice(0, 46);
const binding = (id: BodyIdentity) => digest(JSON.stringify([id.kind, id.world.serverId, id.bodyId, id.ownerId,
  id.scope.realm, id.scope.account, id.scope.agent]));
const fence = (id: BodyIdentity) => JSON.stringify([binding(id), id.generation]);
// A fresh generation may retrieve an original receipt, but only for the very same body and level.
const executionPrefix = (id: BodyIdentity) => 'body:' + digest(JSON.stringify([binding(id),
  id.world.worldKey, id.world.uuid, id.world.instanceId, id.world.dimension])) + ':';
type Request = { prefix: string; requestId: string; verb: ActionVerb; native?: string; dispatching?: boolean };
const executionId = (r: Request) => r.prefix + r.requestId + ':' + r.verb + (r.native ? ':' + r.native : '');
const nativeProof = (r: ActionReceipt) => r.executionId || r.executionKind
  ? digest(JSON.stringify([r.executionId, r.executionKind])) : undefined;
function parseExecution(prefix: string, id: string): Request | null {
  const match = id.startsWith(prefix) && /^([a-zA-Z0-9_-]{8,48}):([a-z_]+)(?::([a-f0-9]{64}))?$/.exec(id.slice(prefix.length));
  if (!match || !ACTION_VERBS.includes(match[2] as ActionVerb)) return null;
  return { prefix, requestId: match[1]!, verb: match[2] as ActionVerb, native: match[3] };
}
const guide = 'Use mc_body catalog for supported verbs, observe for current evidence, act for one advertised action. '
  + 'Read result by the original requestId. Never retry an unknown write. An accepted action or a stop request does not prove completion.';

function inventoryCounts(raw: unknown): Record<string, number> | null {
  if (!raw || typeof raw !== 'object') return null;
  const counts = new Map<string, number>();
  const stacks = Array.isArray(raw) ? raw : Object.entries(raw).map(([name,count]) => ({name,count}));
  for (const stack of stacks) {
    if (!stack || typeof stack.name !== 'string' || !Number.isSafeInteger(stack.count) || stack.count < 0) return null;
    counts.set(stack.name, (counts.get(stack.name) ?? 0) + stack.count);
  }
  return Object.fromEntries(counts);
}

const freshPeerFrame = (at: number, now = Date.now()) =>
  Number.isSafeInteger(at) && at <= now && now - at <= 3500;

function nativePeers(id: BodyIdentity, sample: BodySnapshot): WorldRequestFacts['socialPeers'] {
  const frame = sample.socialPeers, p = sample.position, { world } = id;
  const known = (value: unknown) => typeof value === 'string' && !!value && value === value.trim() && value !== '*';
  if (!frame || sample.lifeState !== 'alive' || !p || ![p.x, p.y, p.z].every(Number.isFinite)
    || !known(frame.bodyId) || !known(frame.generation) || !known(frame.serverId) || !known(frame.worldKey)
    || frame.bodyKind !== id.kind || frame.bodyId !== id.bodyId || frame.generation !== id.generation
    || frame.serverId !== world.serverId || frame.worldKey !== world.worldKey
    || (frame.worldId ?? null) !== (world.uuid ?? null) || (frame.instanceId ?? null) !== (world.instanceId ?? null)
    || frame.sampledAtMs !== Date.parse(sample.sampledAt) || !freshPeerFrame(frame.sampledAtMs)
    || !Array.isArray(frame.players)) return;
  // Keep no reference to driver-owned rows. Ambiguous duplicate accounts
  // must not be disambiguated by picking the nearer or more visible row.
  const self = [id.name, id.bodyId, id.scope.account].map(value => value?.toLowerCase());
  const seen = new Set<string>();
  const players = [];
  for (const row of frame.players) {
    if (typeof row?.account !== 'string' || !/^[.*]?[\p{L}\p{N}_.-]{1,32}$/u.test(row.account)) continue;
    const key = row.account.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    const pos = row.position;
    if (self.includes(key) || row.kind !== 'player' || row.verified !== true || row.visible !== true
      || !Array.isArray(pos) || pos.length !== 3 || ![pos[0], pos[1], pos[2]].every(Number.isFinite)) continue;
    players.push({ account: row.account, position: [pos[0], pos[1], pos[2]] as const });
  }
  if (players.length) return { worldKey: frame.worldKey, sampledAtMs: frame.sampledAtMs, players };
}

function sampledFacts(id: BodyIdentity, sample: BodySnapshot): WorldRequestFacts {
  const { sampledAt: at, dimension, position, health, food, lifeState } = sample;
  const observation = operationObservation({ at, dimension, position, health, food, inventory: inventoryCounts(sample.inventory) });
  if (!observation) throw new Error('Body snapshot is stale or missing its original observation timestamp.');
  // Keep the original time on explicit reads and structured evidence. Hosts
  // diff the body part by value, so re-sampling alone must not change it.
  const { at: observedAt, ...state } = observation;
  const body = { ...state, lifeState, maxHealth: sample.maxHealth, entities: sample.entities, text: sample.text };
  const socialPeers = nativePeers(id, sample);
  return { text: JSON.stringify({ at: observedAt, ...body }), snapshotTypes: ['minecraft.snapshot'],
    ...(socialPeers && { socialPeers }),
    parts: [{ key: 'body', text: JSON.stringify(body) }],
    decisionBoundary: JSON.stringify([fence(id), executionPrefix(id), dimension, lifeState]),
    experience: { scope: { ...id.scope }, observation: lifeState === 'alive' ? observation : null } };
}

/** Stable SDK execution IDs retain the transport ID and never refer to another account. */
function receiptOutcome(id: string | undefined, requestId: string, receipt?: ActionReceipt): ToolOutcome {
  const status = receipt?.status ?? 'unknown';
  const terminal = receipt?.terminal === true
    && ['completed', 'failed', 'rejected', 'unsupported', 'blocked_by_safety'].includes(status);
  const phase = !terminal ? 'accepted' : status === 'completed' ? 'completed'
    : status === 'failed' || status === 'blocked_by_safety' ? 'blocked' : 'rejected';
  const execution: ExecutionReceipt | undefined = id ? { kind: 'task', id, phase, terminal, goalCompleted: false,
    evidence: { requestId, status, ...(receipt ? { verb: receipt.verb } : {}),
      ...(receipt?.executionKind ? { nativeKind: receipt.executionKind } : {}),
      ...(receipt?.executionId ? { nativeId: receipt.executionId } : {}) } } : undefined;
  const text = receipt?.text ?? 'No matching receipt. Query the original request ID before issuing another action.';
  return { text: JSON.stringify({ requestId, status, terminal, text, retryAllowed: false }),
    ...(terminal && phase !== 'completed' ? { failed: true } : {}), ...(execution ? { execution } : {}),
    data: { requestId, status, terminal, retryAllowed: false, nativeId: receipt?.executionId, result: receipt?.data } };
}

export type BodyWorldSelection = { bodyId: string; serverId: string };

/** Companion transcripts must enter through BodyHearingPort, never through the
 * ordinary event projection which assigns the *current* body generation.
 * Mineflayer already admitted its native voice envelopes in MinecraftWorld. */
function reservedHearingEvent(event: BodyEvent, id: BodyIdentity): boolean {
  const data = event.data;
  if (!data) return false;
  if (data.hearing != null || data.source === 'server-transcript' || data.source === 'local-asr') return true;
  if (data.channel !== 'nearby-voice' && data.channel !== 'voice' && data.transcript !== true && data.voice !== true)
    return false;
  if (id.kind !== 'mineflayer' || event.kind !== 'chat' || event.bodyId !== id.bodyId
      || data.channel !== 'nearby-voice' || data.self || data.outgoing || data.whisper || data.direction === 'outgoing'
      || (data.generation != null && data.generation !== id.generation)) return true;
  // classifyMineflayerEvent keeps the original SDK envelope in raw, not data.
  const native = (event.raw as { meta?: Record<string, unknown> } | null)?.meta ?? data;
  return native.channel !== 'nearby-voice' || native.transcript !== true
    || (native.source !== 'mcagent:voice/nearby_voice' && native.source !== 'simple-voice-chat/asr')
    || typeof native.utteranceId !== 'string' || !native.utteranceId.trim()
    || (native.deliveryWorldKey != null && native.deliveryWorldKey !== id.world.worldKey);
}

/** One trusted adapter, owned from start until stop. No automatic fallback, login provider or planner. */
export function createBodyAdapterWorld(adapter: BodyAdapter, expected?: BodyWorldSelection): ClientEnvironment {
  const selected = expected && { ...expected };
  if (selected && (!selected.bodyId?.trim() || !selected.serverId?.trim())) throw Error('Expected bodyId and serverId are required.');
  let host: WorldHost | undefined;
  let detach: (() => void) | undefined;
  let hearing: ReturnType<typeof createBodyHearing> | undefined;
  const vision = adapter.vision && createBodyVision(adapter.vision, () => host,
    () => host && adapter.lifecycle() === 'ready' ? identity() : null);
  let owner = false;
  const lease = { kind: adapter.kind, keys: new Set<string>() };
  let bound: string | undefined;
  const recent = new Map<string, Request>();
  let pending: Request | undefined;
  let facts: WorldRequestFacts | null = null;
  let nativeWorkPending: boolean | undefined;
  let sampleEpoch = 0;
  let levelRevision = 0;
  let world: WorldRequestFacts['world'];
  let unknownRealm = randomUUID();
  let book: GameMemoryBook | undefined;
  // Bind evidence to the same physical level as receipts. A dimension type
  // or a display name is never a safe key for another session's notebook.
  function localScope(id: BodyIdentity) {
    return { ...id.scope, realm: id.world.worldKey?.trim() ? executionPrefix(id) : 'unbound:' + unknownRealm };
  }
  function bodyEvidenceScope() {
    const id = identity();
    return id && host && adapter.lifecycle() === 'ready' && id.world.worldKey?.trim() && id.world.worldKey !== '*'
      ? executionPrefix(id) : null;
  }
  const notebook = createBodyNotebook(() => {
    const id = identity();
    const dimension = id?.world.worldKey;
    if (!id || !book || !dimension?.trim() || dimension === '*' || !bodyEvidenceScope()) return null;
    const observed = facts?.experience?.observation;
    const scope = localScope(id);
    return { book, key: scope.realm, context: { scope, dimension,
      ...(observed?.dimension && world?.key === dimension && facts?.experience?.scope.realm === scope.realm
        ? { capture: () => ({ observedAt: observed.at, dimension, reference: 'mc_body/observe',
            content: JSON.stringify({ ...observed, dimension }) }) } : {}) } };
  }, refreshFacts);

  function currentFacts(): WorldRequestFacts | null {
    const id = identity();
    if (!id) return null;
    // Report only native level keys. A dimension type is not a level identity.
    const { worldKey: key, dimension, uuid = null, instanceId = null } = id.world;
    if (!world || key !== world.key || dimension !== world.dimensionType || uuid !== world.uuid || instanceId !== world.instanceId) {
      // Ports may learn the first level in snapshot(). Loss or replacement of a
      // known field, unlike initial discovery, invalidates an in-flight read.
      const changed = !!world && ((world.key !== null && key !== world.key)
        || (world.dimensionType !== null && dimension !== world.dimensionType)
        || (world.uuid !== null && uuid !== world.uuid)
        || (world.instanceId !== null && instanceId !== world.instanceId));
      if (!world || changed) { ++levelRevision; unknownRealm = randomUUID(); }
      facts = null;
      if (changed) { ++sampleEpoch; hearing?.invalidate(); vision?.invalidate(); }
      world = { schema: 'agent-mc-world-identity/v1', key, uuid, instanceId,
        dimensionType: dimension, source: 'unknown',
        revision: key === null ? 0 : levelRevision,
        observedAt: new Date().toISOString() };
    }
    const intention = notebook.intention();
    const activity = bodyActivity(facts, !!pending, facts ? nativeWorkPending : undefined);
    if (adapter.activitySample) {
      const native = nativeActivity(adapter, id, digest(JSON.stringify([bound, executionPrefix(id)])), !!pending);
      // An older idle heartbeat cannot overrule a fresh busy sample.
      if (!native || !activity.performanceActivity || native.observedAt > activity.performanceActivity.observedAt
          || (native.observedAt === activity.performanceActivity.observedAt && native.mode === 'busy'))
        activity.performanceActivity = native;
      if (activity.performanceActivity?.mode === 'idle') {
        try { if (adapter.health().safety?.halted) delete activity.performanceActivity; }
        catch { delete activity.performanceActivity; }
      }
    }
    const sampledAtMs = activity.performanceActivity?.observedAt ?? activity.decisionStability?.sampledAtMs;
    // Neither an idle heartbeat nor repeated reads can renew visual evidence.
    if (facts?.socialPeers && (adapter.lifecycle() !== 'ready' || !freshPeerFrame(facts.socialPeers.sampledAtMs)))
      delete facts.socialPeers;
    return { ...(facts ?? { text: '', snapshotTypes: [], experience: { scope: localScope(id), observation: null } }),
      ...(facts?.socialPeers && { socialPeers: structuredClone(facts.socialPeers) }),
      ...(sampledAtMs && (intention || activity.performanceActivity?.mode === 'idle') ? {
        idleWork: { sampledAtMs, ...(intention ? { intention } : {}),
          ...(activity.performanceActivity?.mode === 'idle' ? { bodyReady: true as const } : {}) },
      } : {}),
      ...(intention && sampledAtMs ? {
        parts: [...(facts?.parts ?? []), { key: 'intention', text: JSON.stringify({ historical: true, ...intention }) }],
      } : {}),
      ...activity, world };
  }

  function identity() {
    const current = owner && bound ? adapter.identity() : null;
    if (!current || fence(current) !== bound) {
      bound = undefined;
      facts = null;
      return null;
    }
    return current;
  }

  async function refreshFacts(signal?: AbortSignal) {
    if (!currentFacts()) throw Error('Body ownership changed.');
    const epoch = ++sampleEpoch;
    facts = null;
    const snap = await adapter.snapshot(signal);
    signal?.throwIfAborted();
    const id = identity();
    if (!id || !currentFacts() || epoch !== sampleEpoch) throw Error('Body sample superseded.');
    // Mineflayer observes the level key, while some companion ports only
    // report a dimension type. Never invent a level key from that type.
    const conflicts = world?.dimensionType && snap.dimension
      && normalizeDimension(world.dimensionType) !== normalizeDimension(snap.dimension)
      && (!world.key || normalizeDimension(world.key) !== normalizeDimension(snap.dimension));
    if (conflicts && world?.key) throw Error('Body sample and binding disagree on dimension.');
    // A keyless driver may still supply independently valid inventory/health.
    // A contradictory location must not leak through entity lists or prose.
    facts = sampledFacts(id, conflicts ? { ...snap, dimension: null, position: null, entities: null, text: null } : snap);
    if (facts.experience) facts.experience.scope = localScope(id);
    notebook.load();
    nativeWorkPending = snap.workPending ?? undefined;
    return facts;
  }

  function matches(r: Request, reply: ActionReceipt) {
    return r.requestId === reply.requestId && r.verb === reply.verb && (!r.native || r.native === nativeProof(reply));
  }

  function currentPrefix() {
    const id = identity();
    return id && host ? executionPrefix(id) : null;
  }

  async function lookup(id: string, signal?: AbortSignal, ticket?: Request) {
    const requestId = transportId(id);
    const known = recent.get(requestId);
    const expected = ticket ?? known;
    const prefix = currentPrefix();
    const target = host;
    // A bare historical lookup has no original verb or execution evidence.
    // Return its data without registering a new active task or settling an old one.
    const execution = expected ? executionId(expected) : undefined;
    const unknown = () => receiptOutcome(undefined, requestId);
    // The dispatch acknowledgement may still supply the authoritative native
    // execution ID. A concurrent result must not release the write barrier first.
    if (!prefix || known?.dispatching || (expected && expected.prefix !== prefix)
      || (known && known.prefix !== prefix)) return unknown();
    const reply = await adapter.result(requestId, signal);
    signal?.throwIfAborted();
    if (host !== target || currentPrefix() !== prefix || reply?.requestId !== requestId
      || !ACTION_VERBS.includes(reply.verb) || (known && !matches(known, reply)) || (ticket && !matches(ticket, reply)))
      return unknown();
    const outcome = receiptOutcome(execution, requestId, reply);
    if (outcome.execution?.terminal && pending === known) pending = undefined;
    return outcome;
  }

  async function emit(event: BodyEvent) {
    const id = identity();
    if (!id || !host || event.bodyKind !== id.kind || (event.bodyId && event.bodyId !== id.bodyId)) return;
    if (reservedHearingEvent(event, id)) return;
    // Some companions learn their first native key only on the first
    // status event. Rebind once per actual level without polling storage.
    if (['status','dimension','respawn','connection','lifecycle'].includes(event.kind)) notebook.load();
    if (hearing && id.kind === 'mineflayer' && event.kind === 'chat' && event.data?.channel === 'nearby-voice') {
      // Native and attached transports can observe one utterance. Its original
      // player UUID and occurrence ID survive the adapter's display projection.
      const m = (event.raw as { meta?: Record<string,unknown> } | null)?.meta ?? event.data;
      if (!id.world.worldKey || m.deliveryWorldKey !== id.world.worldKey
          || !hearing.claimNative(m.senderUuid, m.utteranceId)) return;
    }
    if (event.kind === 'dimension' || event.kind === 'respawn' || event.kind === 'connection'
        || event.kind === 'lifecycle') {
      ++sampleEpoch;
      facts = null;
      hearing?.invalidate();
      vision?.invalidate();
    }
    const target = host;
    const kind = event.kind === 'whisper' ? 'chat' : event.kind;
    const archived = event.data?.archiveOnly === true
      || (event.raw as { contextDelivery?: unknown } | null)?.contextDelivery === 'archive-only';
    const meta = { ...event.data, bodyKind: id.kind, bodyId: id.bodyId, generation: id.generation,
      ...(event.kind === 'whisper' ? { channel: 'private' } : {}) };
    // Never adopt an arbitrary execution from a chat/event packet. Confirm through the original port.
    const execution = !archived && kind === 'action_result' && pending && !pending.dispatching
      && (event.data?.requestId === undefined || event.data.requestId === pending.requestId)
      ? (await lookup(pending.requestId)).execution : undefined;
    if (target !== host || !identity()) return;
    await target.pushEvent({ type: 'minecraft.' + kind, ts: event.at, source: 'minecraft', origin: 'external',
      text: event.text, meta, ...(execution ? { execution } : {}) },
      archived ? { deliver: false } :
        { trigger: event.severity === 3 ? 'interrupt' : event.severity === 2 || execution?.terminal ? 'flush' : 'piggyback' });
  }

  async function stop() {
    if (!owner) return;
    host = undefined;
    book = undefined;
    notebook.load();
    vision?.invalidate();
    bound = undefined;
    world = undefined;
    facts = null;
    ++sampleEpoch;
    try {
      try { hearing?.close(); } finally {
        hearing = undefined;
        try { detach?.(); } finally { detach = undefined; await adapter.destroy(); }
      }
    } finally {
      active.delete(adapter);
      leases.delete(lease);
      lease.keys.clear();
      owner = false;
    }
  }

  function reserve(...ids: Array<BodyWorldSelection | undefined>) {
    const keys = ids.flatMap(id => id ? [JSON.stringify([id.serverId, id.bodyId])] : []);
    for (const other of leases) {
      if (other === lease || other.kind !== lease.kind) continue;
      // If the identity cannot be known until spawn, concurrent blind attaches
      // are unsafe. A host can supply an explicit selection for each driver.
      if (!other.keys.size || !keys.length) throw Error('Concurrent body attachment requires a known serverId and bodyId.');
      if (keys.some(key => other.keys.has(key))) throw Error('Selected body already under control.');
    }
    for (const key of keys) lease.keys.add(key);
    leases.add(lease);
  }

  const tool: ToolDef = {
    name: 'mc_body', description: guide, tags: ['read','act'], bodyControl: 'exclusive', interruptible: true,
    readOnlyCall: args => ['catalog','observe','result'].includes(String(args.op)),
    parameters: { type: 'object', required: ['op'], additionalProperties: false, properties: {
      op: { enum: ['catalog','observe','act','result','stop'] },
      verb: { type: 'string', enum: [...ACTION_VERBS] }, name: { type: 'string' }, args: { type: 'object' },
      requestId: { type: 'string', minLength: 1, maxLength: 256, description: 'Original ID for result only.' },
    } },
    handler: async (args, context) => {
      const { signal, callId } = context;
      signal?.throwIfAborted();
      if (!host || !identity()) return { failed: true, text: 'Body disconnected or identity changed.' };
      const caps = adapter.capabilities();
      if (args.op === 'catalog') return { text: JSON.stringify(hearing
        ? { ...caps, hearing: { channel: 'nearby-voice', audioInput: !!adapter.hearing?.transcribe } } : caps) };
      if (args.op === 'observe') return { text: (await refreshFacts(signal)).text };
      if (args.op === 'result' && typeof args.requestId === 'string' && args.requestId)
        return lookup(args.requestId, signal);
      if (args.op === 'stop') {
        // Stop is a separate control request. Only the original terminal settles pending work.
        if (args.requestId !== undefined && (typeof args.requestId !== 'string' || transportId(args.requestId) !== pending?.requestId))
          return { failed: true, text: 'Stop request does not own the outstanding action.' };
        const outstanding = pending?.requestId;
        const prefix = currentPrefix();
        if (!prefix || (pending && pending.prefix !== prefix))
          return { failed: true, text: 'Stop request belongs to another level.' };
        const r = await adapter.stop('Host requested stop');
        const confirmed = prefix === currentPrefix() && r.verb === 'stop' && !!r.requestId
          && r.requestId !== outstanding && r.status === 'completed' && r.terminal;
        return { text: JSON.stringify({ stopConfirmed: confirmed, pending: pending?.requestId, requestId: r.requestId, text: r.text }),
          data: { stopConfirmed: confirmed, pending: pending?.requestId }, ...(!confirmed ? { failed: true } : {}) };
      }
      if (args.op !== 'act' || !callId || args.requestId !== undefined || adapter.lifecycle() !== 'ready')
        return { failed: true, text: 'Use act with a ready body and a stable host call ID, or result with the original requestId.' };
      if (pending) return { failed: true, text: 'Unresolved body action. Query result for requestId=' + pending.requestId };
      const verb = args.verb as ActionVerb;
      if (!ACTION_VERBS.includes(verb) || (verb === 'native'
        ? !caps.nativeActions.some(n => n.name === args.name)
        : !caps.actions[verb] || args.name !== undefined))
        return { failed: true, text: 'Unsupported action. Read mc_body catalog for this body.' };
      const requestId = transportId(callId);
      const prefix = currentPrefix();
      if (!prefix || recent.has(requestId)) return { failed: true, text: 'Use result to reconcile the original request ID.' };
      const target = host;
      const dispatched: Request = { prefix, requestId, verb, dispatching: true };
      pending = dispatched;
      recent.set(requestId, dispatched);
      if (recent.size > 256) recent.delete(recent.keys().next().value!);
      facts = null;
      ++sampleEpoch;
      let reply: ActionReceipt | undefined;
      try {
        reply = await adapter.act({ requestId, verb, ...(verb === 'native' ? { name: String(args.name) } : {}),
          args: (args.args ?? {}) as Record<string,unknown> }, signal);
      } catch { /* Transport errors after dispatch require a lookup, never another write. */ }
      dispatched.dispatching = false;
      if (host !== target || prefix !== currentPrefix() || !reply || !matches(dispatched, reply)) reply = undefined;
      if (reply) dispatched.native = nativeProof(reply);
      const out = receiptOutcome(executionId(dispatched), requestId, reply);
      if (out.execution?.terminal && pending === dispatched) pending = undefined;
      return out;
    },
  };

  return {
    id: 'minecraft-' + adapter.kind, environment: () => guide, bodyEvidenceScope,
    tools() {
      const shared = [notebook.tool, ...(vision?.tools() ?? [])];
      if (!host || !identity()) return [tool, ...shared];
      const caps = adapter.capabilities();
      const verbs = ACTION_VERBS.filter(v => v === 'native' ? caps.nativeActions.length > 0 : !!caps.actions[v]);
      const properties = tool.parameters.properties as Record<string, unknown>;
      return [{ ...tool, parameters: { ...tool.parameters, properties: { ...properties,
        verb: verbs.length ? { type: 'string', enum: verbs } : false } } }, ...shared];
    },
    envPromptVars: () => ({ world: 'Minecraft', body: adapter.kind, instructions: guide }),
    async start(target) {
      if (active.has(adapter)) throw Error('Body adapter already under control.');
      // Preclaim every available identity before any spawn/attach side effect.
      // Some ports discover their final account only after login.
      const known = adapter.identity();
      reserve(selected, known?.world.serverId && known.bodyId
        ? { serverId: known.world.serverId, bodyId: known.bodyId } : undefined);
      active.add(adapter);
      owner = true;
      try {
        await adapter.spawn();
        const id = adapter.identity();
        const caps = adapter.capabilities();
        if (!id || id.kind !== adapter.kind || caps.kind !== id.kind || caps.protocol !== BODY_PROTOCOL
            || adapter.lifecycle() !== 'ready' || !id.bodyId?.trim() || !id.world.serverId?.trim()
            || !id.scope.realm?.trim() || !id.scope.account?.trim() || !id.scope.agent?.trim()
            || (selected && (selected.bodyId !== id.bodyId || selected.serverId !== id.world.serverId)))
          throw Error('Body protocol, readiness or identity mismatch.');
        reserve({ serverId: id.world.serverId, bodyId: id.bodyId });
        bound = fence(id);
        host = target;
        book = (target as WorldHost & { bodyGameMemory?: GameMemoryBook }).bodyGameMemory;
        detach = adapter.subscribe(event => { void emit(event).catch(() => target.log.warn('Body event could not be delivered.')); });
        if (adapter.hearing) hearing = createBodyHearing(adapter.hearing,
          () => host === target && adapter.lifecycle() === 'ready' ? identity() : null,
          async row => {
            await target.pushEvent({ type: 'minecraft.chat', source: 'minecraft', origin: 'external',
              ts: new Date(row.observedAt).toISOString(), senderKey: 'body-voice:' + row.speakerId,
              text: '[MC 附近语音] ' + row.uname + '：' + row.chatBody, meta: { ...row } }, { trigger: 'flush' });
          }, code => target.log.warn(code));
        notebook.load();
        // Re-sample only for a previously pinned project. No new timer,
        // no dispatch, and a newer host sample always supersedes this one.
        if (notebook.intention() && !adapter.activitySample) void refreshFacts(AbortSignal.timeout(5000)).catch(() => {});
      } catch (error) {
        await stop();
        throw error;
      }
    },
    stop, refreshFacts: async signal => { await refreshFacts(signal); },
    requestFacts: currentFacts,
    connectionReadiness() {
      const ready = !!identity() && adapter.lifecycle() === 'ready';
      return { ready, phase: ready ? 'ready' : 'disconnected', disconnectStopsBody: false };
    },
    bodyExecutionId(requestId: string, verb?: string) {
      const prefix = currentPrefix();
      if (!prefix) return null;
      const id = transportId(requestId);
      const known = recent.get(id);
      if (known) return known.prefix === prefix && (!verb || known.verb === verb) ? executionId(known) : null;
      return ACTION_VERBS.includes(verb as ActionVerb) ? executionId({ prefix, requestId: id, verb: verb as ActionVerb }) : null;
    },
    async pollTaskTerminal(kind, id, signal) {
      const prefix = currentPrefix();
      if (!prefix || kind !== 'task') return null;
      const ticket = parseExecution(prefix, id);
      if (!ticket) return null;
      const out = await lookup(ticket.requestId, signal, ticket);
      return out.execution?.terminal ? out.execution : null;
    },
  };
}
