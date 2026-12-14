import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import {
  BODY_PROTOCOL, compactFacts, createBodyAdapterWorld, currentIdleWork, FactUpdateStream,
  MinecraftAgentClient, MINECRAFT_CLIENT_DEFAULTS, nullLogger,
  type BodyAdapter, type BodySnapshot, type ClientEnvironment, type IdleWorkFacts,
} from '../src/client/index.ts';

async function withClient(world: ClientEnvironment, run: (client: MinecraftAgentClient) => Promise<void>) {
  const dataDir = await mkdtemp(join(tmpdir(), 'body-continuity-'));
  const client = new MinecraftAgentClient({ dataDir, log: nullLogger(),
    cfg: { ...structuredClone(MINECRAFT_CLIENT_DEFAULTS), host: 'fixture.invalid', username: 'FactsTest' } }, world);
  try {
    await client.connect();
    await run(client);
  } finally {
    await client.disconnect();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 3 });
  }
}

it('projects current work to the host planner without adding model context or carrying it through disconnects', async () => {
  let ready = true;
  const work: IdleWorkFacts = { sampledAtMs: Date.now(),
    goal: { slot: 2, revision: 4, text: 'roof', next: 'stairs', completed: 1, total: 3 },
    blockedBuild: { slot: 2, revision: 4, text: 'roof', blueprintKey: 'house',
      missingItem: 'oak_stairs', missingCount: 4, suggestedTo: 'birch_stairs' } };
  await withClient({
    id: 'fixture', tools: () => [], envPromptVars: () => null, async start() {}, async stop() {},
    connectionReadiness: () => ({ ready, phase: ready ? 'ready' : 'reconnecting' }),
    requestFacts: () => ({ text: '', snapshotTypes: [], idleWork: work }),
  }, async client => {
    const facts = client.currentFacts();
    expect(currentIdleWork(facts, Date.now())).toEqual(work);
    expect(compactFacts(facts)).not.toHaveProperty('idleWork');
    expect(JSON.stringify(facts.parts)).not.toContain('oak_stairs');
    work.goal!.completed++;
    expect(facts.idleWork!.goal!.completed).toBe(1);
    expect(client.currentFacts().idleWork!.goal!.completed).toBe(2);
    ready = false;
    expect(client.currentFacts()).not.toHaveProperty('idleWork');
    ready = true;
    work.sampledAtMs = Date.now() - 10_001;
    expect(client.currentFacts()).not.toHaveProperty('idleWork');
    work.sampledAtMs = Date.now() + 60_000;
    expect(client.currentFacts()).not.toHaveProperty('idleWork');
  });
});

it('re-sampling an unchanged body advances evidence time without invalidating the body part', async () => {
  const sample: BodySnapshot = { sampledAt: '', lifeState: 'alive', health: 20, maxHealth: 20, food: 18,
    position: { x: 1, y: 65, z: 2 }, dimension: 'minecraft:overworld', inventory: { stone: 2 },
    entities: [{ id: 123 }], text: 'standing' };
  const unexpected = () => { throw new Error('No actions expected'); };
  const adapter: BodyAdapter = {
    kind: 'numen', lifecycle: () => 'ready',
    identity: () => ({ kind: 'numen', name: 'A', bodyId: 'body-a', ownerId: 'owner', generation: '1',
      world: { serverId: 'one', worldKey: 'sky', dimension: sample.dimension },
      scope: { realm: 'one', account: 'numen:a', agent: 'test' } }),
    capabilities: () => ({ protocol: BODY_PROTOCOL, kind: 'numen', transport: 'fixture', actions: {},
      nativeActions: [], events: [], snapshot: ['position', 'health', 'entities', 'text'],
      lifecycle: { spawn: 'attach', reconnect: false, destroy: 'release' }, perception: 'poll',
      safety: { antiCheatStop: false, paceLimits: false, nativeGuards: [] }, limits: [] }),
    async spawn() {}, async destroy() {}, snapshot: async () => structuredClone(sample),
    subscribe: () => () => {}, reconnect: unexpected, act: unexpected, stop: unexpected, result: unexpected, health: unexpected,
  };
  await withClient(createBodyAdapterWorld(adapter), async client => {
    const stream = new FactUpdateStream();
    const t = Date.now() - 100;
    sample.sampledAt = new Date(t).toISOString();
    const direct = await client.call('mc_body', { op: 'observe' });
    expect(JSON.parse(direct.text)).toMatchObject({ at: sample.sampledAt, entities: sample.entities, text: sample.text });
    const first = client.currentFacts();
    stream.commit(stream.preview(compactFacts(first)));

    sample.sampledAt = new Date(t + 1).toISOString();
    await client.refreshFacts(new AbortController().signal);
    const next = client.currentFacts();
    expect(next.observation?.at).toBe(sample.sampledAt);
    expect(next.decisionStability?.sampledAtMs).toBe(t + 1);
    expect(next.parts.find(p => p.key === 'body')!.text).toBe(first.parts.find(p => p.key === 'body')!.text);
    const patch = stream.preview(compactFacts(next));
    expect(patch).toMatchObject({ kind: 'patch', observedAt: sample.sampledAt });
    expect(patch.values).not.toHaveProperty('body');
    stream.commit(patch);

    sample.health = 17;
    await client.refreshFacts(new AbortController().signal);
    expect(stream.preview(compactFacts(client.currentFacts())).values.body).toMatchObject({ health: 17, lifeState: 'alive' });
  });
});
