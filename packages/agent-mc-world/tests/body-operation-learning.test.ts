import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { OperationExperienceBook } from '../core/operation-experience.ts';
import type { WorldRequestFacts } from '../src/contracts/host.ts';
import { BODY_PROTOCOL, createBodyAdapterWorld, MinecraftAgentClient, MINECRAFT_CLIENT_DEFAULTS, nullLogger,
  type ActionReceipt, type BodyAdapter, type BodyIdentity } from '../src/client/index.ts';

it.each(['numen', 'maid'] as const)('%s reads reconcile the original action without creating learning trials', async kind => {
  const dir = await mkdtemp(join(tmpdir(), 'body-learning-'));
  const identity: BodyIdentity = { kind, name: 'Helper', bodyId: 'a', ownerId: 'owner', generation: '1',
    world: { serverId: 'one', worldKey: 'sky', dimension: 'minecraft:overworld' },
    scope: { realm: 'one', account: kind + ':a', agent: 'test' } };
  const writes: string[] = [];
  const receipt = (requestId: string, done = false): ActionReceipt => ({
    requestId, verb: 'move', terminal: done, status: done ? 'completed' : 'unknown', retryAllowed: false, text: '' });
  let finished = false;
  const adapter: BodyAdapter = {
    kind, identity: () => identity, lifecycle: () => 'ready',
    capabilities: () => ({ protocol: BODY_PROTOCOL, kind, transport: 'fixture',
      actions: { move: { native: 'walk', args: [], async: true } }, nativeActions: [], events: [], snapshot: ['position'],
      lifecycle: { spawn: 'attach', reconnect: true, destroy: 'release' }, perception: 'poll',
      safety: { antiCheatStop: false, paceLimits: false, nativeGuards: [] }, limits: [] }),
    spawn: async () => {}, reconnect: async () => {}, destroy: async () => {},
    act: async action => { writes.push(action.requestId!); return receipt(action.requestId!); },
    result: async id => receipt(id, finished),
    snapshot: async () => ({ sampledAt: new Date().toISOString(), lifeState: 'alive',
      position: { x: 0, y: 65, z: 5 }, dimension: identity.world.dimension, health: 20, maxHealth: 20,
      food: 18, inventory: [], entities: null, text: 'here' }),
    subscribe: () => () => {}, stop: async () => { throw Error('unexpected stop'); }, health: () => { throw Error('unused'); },
  };
  const world = createBodyAdapterWorld(adapter);
  const client = new MinecraftAgentClient({ dataDir: dir, log: nullLogger(),
    cfg: { ...structuredClone(MINECRAFT_CLIENT_DEFAULTS), host: 'test.invalid', username: 'Body' } }, world);
  try {
    await client.connect();
    const catalog = await client.call('mc_body', { op: 'catalog' });
    const observation = await client.call('mc_body', { op: 'observe' });
    const scope = (world.requestFacts!() as WorldRequestFacts).experience!.scope;
    const requestId = 'original_walk';
    const action = await client.call('mc_body', { op: 'act', verb: 'move' }, { requestId });
    const poll = () => client.call('mc_body', { op: 'result', requestId });
    const pending = await poll();
    expect(pending.execution).toMatchObject({ id: action.execution!.id, terminal: false });
    expect(client.status().learning.pendingExecutions).toBe(1);
    finished = true;
    const terminal = await poll();
    expect(terminal.execution).toMatchObject({ id: action.execution!.id, terminal: true });
    const replay = await poll();
    expect(client.status().learning).toMatchObject({ recordingFailures: 0, pendingExecutions: 0 });
    expect(writes).toEqual([requestId]);
    const rows = new OperationExperienceBook(join(dir, 'minecraft-memory')).list(scope);
    expect(rows.entries.map(r => r.requestId)).toEqual([requestId]);
    expect(rows.entries[0]).toMatchObject({ tool: 'mc_body', execution: {
      id: action.execution!.id, terminal: true, phase: 'completed' }, goalVerified: false });
    expect(action.meta?.experience).toMatchObject({ id: rows.entries[0].id });
    for (const read of [catalog, observation, pending, terminal, replay]) {
      expect(read.failed).not.toBe(true);
      expect(read.meta?.experience).toBeUndefined();
    }
  } finally {
    await client.disconnect();
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});
