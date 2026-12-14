import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBodyAdapterWorld, MinecraftAgentClient, MINECRAFT_CLIENT_DEFAULTS, nullLogger, type EventEnvelope } from 'agent-mc-world/client';
import { expect, it } from 'vitest';
import { MaidBodyAdapter, NumenBodyAdapter, type BodyEvent, type NumenBodyPort } from '../../src/index.ts';
import { fakeMaidServer, OWNER } from './drivers.ts';
import { until } from '../helpers.ts';

async function numen() {
  let ms = Date.now(), generation = '1', writes = 0;
  const identity = { uuid: 'role-a', server: 'realm-a', name: 'Agent' };
  const reads: string[] = [], events: BodyEvent[] = [];
  let lookup = async (id: string) => ({ text: '', meta: { state: 'unknown', requestId: id } });
  const port: NumenBodyPort = {
    identity, connect: async () => ({ ...identity, ready: true }), disconnect: async () => {},
    facts: async () => ({ ...identity, sampledAt: ms, health: 20, food: 20, maxHealth: 20, dimension: 'overworld',
      position: [1, 64, 2] as const, workPending: false }),
    observe: async () => ({ ...identity, text: '', sampledAt: ms }),
    catalog: async () => [{ name: 'say', description: '', parameters: {} }],
    call: async () => { writes++; throw Error('lost acknowledgement'); },
    result: async id => { reads.push(id); return lookup(id); },
  };
  const body = new NumenBodyAdapter({ port: { ...port, generation: () => generation }, pollMs: 0, resultPollMs: 0,
    now: () => new Date(ms) });
  await body.spawn();
  body.subscribe(e => { if (e.kind === 'action_result') events.push(e); });
  const action = { requestId: 'original_1', verb: 'chat' as const, args: { text: 'hi' } };
  expect(await body.act(action)).toMatchObject({ status: 'unknown', retryAllowed: false });
  return { body, action, events, reads, writes: () => writes, advance: () => { ms += 30_000; },
    changeOwner: () => { generation = '2'; }, answer: (fn: typeof lookup) => { lookup = fn; } };
}

it('recovers a lost Numen acknowledgement with only the original ID, ignoring foreign and repeated results', async () => {
  const f = await numen();
  try {
    f.answer(async () => ({ text: '', meta: { requestId: 'foreign_2', state: 'completed' } }));
    await f.body.poll();
    await f.body.poll();
    expect(f.reads).toEqual([f.action.requestId]);
    expect(f.events).toHaveLength(0);
    f.advance();
    f.answer(async requestId => ({ text: 'done', meta: { requestId, state: 'completed' } }));
    await f.body.poll();
    await f.body.poll();
    expect(f.events.map(e => e.data.status)).toEqual(['completed']);
    expect(await f.body.act(f.action)).toMatchObject({ status: 'completed', requestId: f.action.requestId });
    expect(f.reads).toEqual([f.action.requestId, f.action.requestId]);
    expect(f.writes()).toBe(1);
  } finally { await f.body.destroy(); }
});

it('bounds automatic unknown checks and keeps manual result lookup available', async () => {
  const f = await numen();
  try {
    for (let i = 0; i < 12; i++) { f.advance(); await f.body.poll(); }
    expect(f.reads).toHaveLength(4);
    expect(f.events).toHaveLength(0);
    f.answer(async requestId => ({ text: 'done', meta: { requestId, state: 'completed' } }));
    expect(await f.body.result(f.action.requestId)).toMatchObject({ status: 'completed' });
    expect(f.events).toHaveLength(1);
    expect(f.writes()).toBe(1);
  } finally { await f.body.destroy(); }
});

it('does not import a late automatic result into another body generation', async () => {
  const f = await numen();
  try {
    f.answer(async requestId => { f.changeOwner(); return { text: 'late', meta: { requestId, state: 'completed' } }; });
    await f.body.poll();
    f.advance();
    await f.body.poll();
    expect(f.reads).toEqual([f.action.requestId]);
    expect(f.events).toHaveLength(0);
    expect(f.writes()).toBe(1);
  } finally { await f.body.destroy(); }
});

it('reconciles a maid reservation after an unknown receipt, single-flight and exactly once', async () => {
  let ms = Date.now();
  const receipt: Record<string, unknown> = { action: 'make', actorId: OWNER, status: 'unknown' };
  const server = fakeMaidServer({ receipt });
  const body = new MaidBodyAdapter({ connection: server.bot as never, serverId: 'one', resultPollMs: 0, now: () => new Date(ms) });
  const dataDir = await mkdtemp(join(tmpdir(), 'maid-original-'));
  const events: EventEnvelope[] = [];
  const client = new MinecraftAgentClient({ dataDir, log: nullLogger(),
    cfg: { ...structuredClone(MINECRAFT_CLIENT_DEFAULTS), host: 'fixture.invalid', username: 'Helper' },
    eventObservers: [e => { if (e.type === 'minecraft.action_result') events.push(e); }] }, createBodyAdapterWorld(body));
  try {
    await client.connect();
    const requestId = 'original_make';
    const action = { op: 'act', verb: 'craft', args: { workshopId: 'kitchen', recipeId: 'minecraft:bread' } };
    const started = await client.call('mc_body', action, { requestId });
    expect(started.execution).toMatchObject({ terminal: false, evidence: { requestId, status: 'accepted' } });
    await Promise.all([body.reconcile(), body.reconcile()]);
    expect(events).toHaveLength(0);
    Object.assign(receipt, { status: 'completed', goalCompleted: true, observation: {
      operationId: requestId, verified: true, effectsApplied: true, inventory: 'chest', workshopId: 'kitchen',
      recipeId: 'minecraft:bread', itemId: 'minecraft:bread', count: 1, quantity: 1, batches: 1 } });
    ms += 5_000;
    await Promise.all([body.reconcile(), body.reconcile()]);
    await body.reconcile();
    await until(() => events.length > 0);
    expect(events.map(e => e.execution)).toMatchObject([{ id: started.execution!.id, terminal: true,
      phase: 'completed', goalCompleted: false, evidence: { requestId, status: 'completed' } }]);
    expect(client.executionState().activeCount).toBe(0);
    expect(await body.result(requestId)).toMatchObject({ requestId, verb: 'craft', status: 'completed',
      data: { observation: { operationId: requestId, verified: true, count: 1 } } });
    const probes = server.commands.filter(c => c.startsWith('/qdmaid receipt '));
    expect(probes).toHaveLength(2);
    expect(probes.every(c => c.includes(' ' + requestId + ' '))).toBe(true);
    expect(server.writes()).toBe(1);
  } finally {
    await client.disconnect();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 3 });
  }
});
