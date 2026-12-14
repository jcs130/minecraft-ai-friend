import { createHash } from 'node:crypto';
import { operationObservation } from '../../core/operation-experience.ts';
import type { ExecutionReceipt, ToolDef, ToolOutcome, WorldHost, WorldRequestFacts } from '../contracts/host.ts';
import type { ClientEnvironment } from './runtime.ts';
import { ACTION_VERBS, BODY_PROTOCOL, type ActionReceipt, type ActionVerb, type BodyAdapter,
  type BodyEvent, type BodyIdentity, type BodySnapshot } from './body-contract.ts';

const active = new WeakSet<BodyAdapter>();
const leases = new Set<string>();
const digest = (key: string) => createHash('sha256').update(key).digest('hex');
const transportId = (id: string) => /^[a-zA-Z0-9_-]{8,48}$/.test(id) ? id : 'b_' + digest(id).slice(0, 46);
const leaseKey = (id: BodyIdentity) => JSON.stringify([id.kind, id.world.serverId, id.bodyId]);
const binding = (id: BodyIdentity) => digest(JSON.stringify([leaseKey(id), id.ownerId,
  id.scope.realm, id.scope.account, id.scope.agent]));
const fence = (id: BodyIdentity) => JSON.stringify([binding(id), id.generation]);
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

function sampledFacts(id: BodyIdentity, sample: BodySnapshot): WorldRequestFacts {
  const { sampledAt: at, dimension, position, health, food, lifeState } = sample;
  const observation = operationObservation({ at, dimension, position, health, food, inventory: inventoryCounts(sample.inventory) });
  if (!observation) throw new Error('Body snapshot is stale or missing its original observation timestamp.');
  const text = JSON.stringify({ ...observation, lifeState, maxHealth: sample.maxHealth, entities: sample.entities, text: sample.text });
  return { text, snapshotTypes: ['minecraft.snapshot'], parts: [{ key: 'body', text }],
    decisionBoundary: JSON.stringify([fence(id), id.world.worldKey, dimension, lifeState]),
    experience: { scope: { ...id.scope }, observation: lifeState === 'alive' ? observation : null } };
}

/** Stable SDK execution IDs retain the transport ID and never refer to another account. */
function receiptOutcome(prefix: string, requestId: string, reply?: ActionReceipt): ToolOutcome {
  const receipt = reply?.requestId === requestId ? reply : undefined;
  const status = receipt?.status ?? 'unknown';
  const terminal = receipt?.terminal === true && status !== 'unknown' && status !== 'accepted';
  const phase = !terminal ? 'accepted' : status === 'completed' ? 'completed'
    : status === 'failed' || status === 'blocked_by_safety' ? 'blocked' : 'rejected';
  const execution: ExecutionReceipt = { kind: 'task', id: prefix + requestId, phase, terminal, goalCompleted: false,
    evidence: { requestId, status, ...(receipt?.executionId ? { nativeId: receipt.executionId } : {}) } };
  const text = receipt?.text ?? 'No matching receipt. Query the original request ID before issuing another action.';
  return { text: JSON.stringify({ requestId, status, terminal, text, retryAllowed: false }),
    ...(terminal && phase !== 'completed' ? { failed: true } : {}), execution,
    data: { requestId, status, terminal, retryAllowed: false, nativeId: receipt?.executionId, result: receipt?.data } };
}

export type BodyWorldSelection = { bodyId: string; serverId: string };

/** One trusted adapter, owned from start until stop. No automatic fallback, login provider or planner. */
export function createBodyAdapterWorld(adapter: BodyAdapter, expected?: BodyWorldSelection): ClientEnvironment {
  const selected = expected && { ...expected };
  if (selected && (!selected.bodyId?.trim() || !selected.serverId?.trim())) throw Error('Expected bodyId and serverId are required.');
  let host: WorldHost | undefined;
  let detach: (() => void) | undefined;
  let owner = false;
  let lease: string | undefined;
  let bound: string | undefined;
  let prefix = '';
  let pending: string | undefined;
  let facts: WorldRequestFacts | null = null;
  let sampleEpoch = 0;
  let world: WorldRequestFacts['world'];

  function currentFacts(): WorldRequestFacts | null {
    const id = identity();
    if (!id) return null;
    // Report only native level keys. A dimension type is not a level identity.
    const key = id.world.worldKey;
    if (key !== (world?.key ?? null)) {
      facts = null;
      ++sampleEpoch;
      world = { schema: 'agent-mc-world-identity/v1', key, uuid: null, instanceId: null,
        dimensionType: id.world.dimension, source: 'unknown', revision: (world?.revision ?? 0) + 1,
        observedAt: new Date().toISOString() };
    }
    return { ...(facts ?? { text: '', snapshotTypes: [], experience: { scope: { ...id.scope }, observation: null } }),
      ...(world ? { world } : {}) };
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
    currentFacts();
    const epoch = ++sampleEpoch;
    facts = null;
    const id = identity();
    if (!id) throw Error('Body ownership changed.');
    const snap = await adapter.snapshot(signal);
    signal?.throwIfAborted();
    if (!currentFacts() || epoch !== sampleEpoch) throw Error('Body sample superseded.');
    facts = sampledFacts(id, snap);
    return facts;
  }

  async function lookup(id: string, signal?: AbortSignal) {
    const requestId = transportId(id);
    const reply = await adapter.result(requestId, signal);
    signal?.throwIfAborted();
    const outcome = receiptOutcome(prefix, requestId, identity() ? reply : undefined);
    if (outcome.execution?.terminal && pending === requestId) pending = undefined;
    return outcome;
  }

  async function emit(event: BodyEvent) {
    const id = identity();
    if (!id || !host || event.bodyKind !== id.kind || (event.bodyId && event.bodyId !== id.bodyId)) return;
    const target = host;
    const kind = event.kind === 'whisper' ? 'chat' : event.kind;
    const meta = { ...event.data, bodyKind: id.kind, bodyId: id.bodyId, generation: id.generation,
      ...(event.kind === 'whisper' ? { channel: 'private' } : {}) };
    // Never adopt an arbitrary execution from a chat/event packet. Confirm through the original port.
    const execution = kind === 'action_result' && pending ? (await lookup(pending)).execution : undefined;
    if (target !== host || !identity()) return;
    await target.pushEvent({ type: 'minecraft.' + kind, ts: event.at, source: 'minecraft', origin: 'external',
      text: event.text, meta, ...(execution ? { execution } : {}) },
      { trigger: event.severity === 3 ? 'interrupt' : event.severity === 2 || execution?.terminal ? 'flush' : 'piggyback' });
  }

  async function stop() {
    if (!owner) return;
    host = undefined;
    bound = undefined;
    facts = null;
    ++sampleEpoch;
    try {
      try { detach?.(); } finally { detach = undefined; await adapter.destroy(); }
    } finally {
      active.delete(adapter);
      if (lease) leases.delete(lease);
      lease = undefined;
      owner = false;
    }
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
      if (args.op === 'catalog') return { text: JSON.stringify(caps) };
      if (args.op === 'observe') return { text: (await refreshFacts(signal)).text };
      if (args.op === 'result' && typeof args.requestId === 'string' && args.requestId)
        return lookup(args.requestId, signal);
      if (args.op === 'stop') {
        // Stop is a separate control request. Only the original terminal settles pending work.
        if (args.requestId !== undefined && (typeof args.requestId !== 'string' || transportId(args.requestId) !== pending))
          return { failed: true, text: 'Stop request does not own the outstanding action.' };
        const r = await adapter.stop('Host requested stop');
        const confirmed = !!identity() && r.status === 'completed' && r.terminal;
        return { text: JSON.stringify({ stopConfirmed: confirmed, pending, requestId: r.requestId, text: r.text }),
          data: { stopConfirmed: confirmed, pending }, ...(!confirmed ? { failed: true } : {}) };
      }
      if (args.op !== 'act' || !callId || args.requestId !== undefined || adapter.lifecycle() !== 'ready')
        return { failed: true, text: 'Use act with a ready body and a stable host call ID, or result with the original requestId.' };
      if (pending) return { failed: true, text: 'Unresolved body action. Query result for requestId=' + pending };
      const verb = args.verb as ActionVerb;
      if (!ACTION_VERBS.includes(verb) || (verb === 'native'
        ? !caps.nativeActions.some(n => n.name === args.name)
        : !caps.actions[verb] || args.name !== undefined))
        return { failed: true, text: 'Unsupported action. Read mc_body catalog for this body.' };
      const requestId = transportId(callId);
      pending = requestId;
      facts = null;
      ++sampleEpoch;
      let reply: ActionReceipt | undefined;
      try {
        reply = await adapter.act({ requestId, verb, ...(verb === 'native' ? { name: String(args.name) } : {}),
          args: (args.args ?? {}) as Record<string,unknown> }, signal);
      } catch { /* Transport errors after dispatch require a lookup, never another write. */ }
      const out = receiptOutcome(prefix, requestId, identity() && reply?.verb === verb ? reply : undefined);
      if (out.execution?.terminal && pending === requestId) pending = undefined;
      return out;
    },
  };

  return {
    id: 'minecraft-' + adapter.kind, environment: () => guide,
    tools() {
      if (!host || !identity()) return [tool];
      const caps = adapter.capabilities();
      const verbs = ACTION_VERBS.filter(v => v === 'native' ? caps.nativeActions.length > 0 : !!caps.actions[v]);
      const properties = tool.parameters.properties as Record<string, unknown>;
      return [{ ...tool, parameters: { ...tool.parameters, properties: { ...properties,
        verb: verbs.length ? { type: 'string', enum: verbs } : false } } }];
    },
    envPromptVars: () => ({ world: 'Minecraft', body: adapter.kind, instructions: guide }),
    async start(target) {
      if (active.has(adapter)) throw Error('Body adapter already under control.');
      active.add(adapter);
      owner = true;
      try {
        await adapter.spawn();
        const id = adapter.identity();
        const caps = adapter.capabilities();
        if (!id || id.kind !== adapter.kind || caps.kind !== id.kind || caps.protocol !== BODY_PROTOCOL
            || adapter.lifecycle() !== 'ready' || !id.bodyId || !id.world.serverId
            || !id.scope.realm || !id.scope.account || !id.scope.agent
            || (selected && (selected.bodyId !== id.bodyId || selected.serverId !== id.world.serverId)))
          throw Error('Body protocol, readiness or identity mismatch.');
        const key = leaseKey(id);
        if (leases.has(key)) throw Error('Selected body already under control.');
        leases.add(key);
        lease = key;
        bound = fence(id);
        prefix = 'body:' + binding(id) + ':';
        host = target;
        detach = adapter.subscribe(event => { void emit(event).catch(() => target.log.warn('Body event could not be delivered.')); });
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
    bodyExecutionId: requestId => host && identity() ? prefix + transportId(requestId) : null,
    async pollTaskTerminal(kind, id, signal) {
      if (!host || kind !== 'task' || !id.startsWith(prefix) || !identity()) return null;
      const requestId = id.slice(prefix.length);
      if (!/^[a-zA-Z0-9_-]{8,48}$/.test(requestId)) return null;
      const out = await lookup(requestId, signal);
      return out.execution?.terminal ? out.execution : null;
    },
  };
}
