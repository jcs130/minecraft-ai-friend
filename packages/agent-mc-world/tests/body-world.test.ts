import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createBodyAdapterWorld, createMinecraftTaskAgentTool, createMinecraftTaskVerifier, MinecraftAgentClient, MINECRAFT_CLIENT_DEFAULTS,
  MinecraftTaskWorker, nullLogger, runMinecraftTask, validateMinecraftDoneChecks, BODY_PROTOCOL,
  type BodyAdapter, type BodyEvent, type BodyIdentity, type ActionReceipt } from '../src/client/index.ts';
import { classifyWake } from '../src/client/context-budget.ts';

function driver() {
  const identity: BodyIdentity = { kind: 'numen', name: 'A', bodyId: 'a', ownerId: 'owner',
    world: { serverId: 'one', worldKey: 'sky', dimension: 'minecraft:overworld' },
    scope: { realm: 'one', account: 'numen:a', agent: 'test' }, generation: 'v1' };
  const seen: string[] = [];
  const writes: string[] = [];
  let emit: ((event: BodyEvent) => void) | undefined;
  const state = { finished: false, stale: false, wrong: false, stops: 0, destroyed: 0, x: 0 };
  const receipt = (requestId: string): ActionReceipt => ({ requestId, verb: 'move',
    terminal: true, status: state.finished ? 'completed' : 'unknown', text: 'test', retryAllowed: false });
  const adapter: BodyAdapter = {
    kind: 'numen', identity: () => identity, lifecycle: () => 'ready',
    capabilities: () => ({ protocol: BODY_PROTOCOL, kind: 'numen', transport: 'fixture', actions: {
      move: { native: 'walk', args: [], async: true } }, nativeActions: [], events: ['whisper'], snapshot: ['position'],
      lifecycle: { spawn: 'attach', reconnect: true, destroy: 'release' }, perception: 'poll',
      safety: { antiCheatStop: false, paceLimits: false, nativeGuards: [] }, limits: [] }),
    spawn: async () => {}, reconnect: async () => {}, destroy: async () => { state.destroyed++; },
    act: async action => { writes.push(action.requestId!); return receipt(action.requestId!); },
    stop: async () => { state.stops++; return { ...receipt('stop_123'), verb: 'stop', status: 'completed' }; },
    result: async id => { seen.push(id); return receipt(state.wrong ? 'unrelated' : id); },
    snapshot: async () => ({ sampledAt: new Date(Date.now() - (state.stale ? 60000 : 0)).toISOString(), lifeState: 'alive',
      position: { x: state.x, y: 65, z: 5 }, dimension: 'minecraft:overworld', health: 20, maxHealth: 20,
      food: 18, inventory: [{ name: 'stone', count: 2 }], entities: null, text: 'here' }),
    subscribe: fn => { emit = fn; return () => { emit = undefined; }; },
    health: () => { throw Error('unused'); },
  };
  return { adapter, state, seen, writes, identity, send: (bodyId: string) => emit?.({ kind: 'whisper', bodyId,
    bodyKind: 'numen', severity: 1, at: new Date().toISOString(), text: 'hello', data: { uname: 'B' } }) };
}

async function fixture(d = driver()) {
  const dir = await mkdtemp(join(tmpdir(), 'core-body-'));
  const wakes: string[] = [];
  const world = createBodyAdapterWorld(d.adapter, { bodyId: 'a', serverId: 'one' });
  const client = new MinecraftAgentClient({ dataDir: dir, log: nullLogger(),
    cfg: { ...structuredClone(MINECRAFT_CLIENT_DEFAULTS), host: 'test.invalid', username: 'Body' },
    eventObservers: [e => wakes.push(classifyWake(e).category)] }, world);
  const close = async () => { await client.disconnect(); await rm(dir, { recursive: true, force: true, maxRetries: 3 }); };
  return { ...d, world, client, wakes, close };
}

describe('adapter ownership and result semantics', () => {
  it('validates the full set before starting the worker, including duplicate IDs', async () => {
    const { client, close } = await fixture();
    try {
      await client.connect();
      const doneChecks = [{ kind: 'inventory_at_least' as const, item: 'stone', count: 2 }];
      for (const bad of [null, {}, new Array(2), Array(9).fill(doneChecks[0]),
        [...doneChecks, { kind: 'typo' }], [{ ...doneChecks[0], count: 0.5 }], [{ ...doneChecks[0], typo: true }],
        [{ kind: 'reach_position', at: [NaN, 5, 2] }], [{ kind: 'reach_position', at: [1, 2, 3], radius: -1 }],
        [{ kind: 'blueprint_progress', key: 'K', minCursor: 0 }]])
        expect(() => validateMinecraftDoneChecks(bad)).toThrow(/doneChecks/);
      const worker = new MinecraftTaskWorker(client, { verify: createMinecraftTaskVerifier(client),
        decide: async () => ({ type: 'finish', summary: 'already present' }) });
      const run = client.journal.run;
      worker.start('A', run, 'stone', { doneChecks });
      expect(() => worker.start('A', run, 'stone')).toThrow(/different doneChecks/);
      expect((await worker.settled('A', run)).status).toBe('completed');
      const tool = createMinecraftTaskAgentTool(worker, { currentRun: () => run });
      const status = await tool.handler({ action: 'status', id: 'A', run: 'wrong-run' }, { role: 'test', log: nullLogger() });
      expect(status).toMatchObject({ failed: true });
      expect(worker.start('A', run, 'stone', { doneChecks }).status).toBe('completed');
    } finally { await close(); }
  });

  it('fails closed on stale observations, filters foreign events and fences changed generations', async () => {
    const { client, identity, state, writes, send, wakes, close } = await fixture();
    try {
      await client.connect();
      expect(client.currentFacts().world?.key).toBe('sky');
      send('foreign'); send('a');
      expect(wakes).toEqual(['whisper']);
      await client.refreshFacts(new AbortController().signal);
      expect(client.currentFacts().observation?.position?.x).toBe(0);
      state.stale = true;
      await expect(client.refreshFacts(new AbortController().signal)).rejects.toThrow(/stale/);
      expect(client.currentFacts().observation).toBeNull();
      identity.generation = 'v2';
      expect((await client.call('mc_body', { op: 'act', verb: 'move' })).failed).toBe(true);
      expect(writes).toHaveLength(0);
      expect(client.status().connection?.ready).toBe(false);
    } finally { await close(); }
  });

  it('does not release the first owner on a duplicate client or accept a mismatched selection', async () => {
    const first = await fixture(), other = await fixture(first);
    try {
      await first.client.connect();
      await expect(other.client.connect()).rejects.toThrow(/already under control/);
      expect(first.state.destroyed).toBe(0);
      expect(first.client.status().connection?.ready).toBe(true);
    } finally { await other.close(); await first.close(); }
    const d = driver();
    d.identity.bodyId = 'foreign';
    const bad = await fixture(d);
    try { await expect(bad.client.connect()).rejects.toThrow(/mismatch/); }
    finally { await bad.close(); }
  });

  it('keeps unknown results fenced after cancellation, then resolves only the original ID and verifies fresh facts', async () => {
    const { client, state, seen, writes, close } = await fixture();
    try {
      await client.connect();
      const run = client.journal.run;
      const worker = new MinecraftTaskWorker(client, { verify: createMinecraftTaskVerifier(client),
        decide: async () => ({ type: 'call', tool: 'mc_body', args: { op: 'act', verb: 'move' } }) });
      worker.start('A', run, 'move', { doneChecks: [{ kind: 'reach_position', at: [100, 65, 5] }] });
      await vi.waitFor(() => expect(seen.length).toBeGreaterThan(0));
      worker.cancel('A', run);
      expect((await worker.settled('A', run)).status).toBe('interrupted');
      expect(state.stops).toBe(1);
      expect(() => worker.resume('A', run)).toThrow(/original body request/);
      expect((await client.call('mc_body', { op: 'act', verb: 'move' })).failed).toBe(true);
      state.wrong = state.finished = true;
      await expect(worker.reconcile('A', run)).rejects.toThrow(/outstanding/);
      state.wrong = false;
      expect((await worker.reconcile('A', run))?.status).not.toBe('completed');
      state.x = 100;
      expect((await worker.reconcile('A', run))?.status).toBe('completed');
      expect(writes).toHaveLength(1);
      expect([...new Set(seen)]).toEqual(writes);
    } finally { await close(); }
  });

  it('verifies the bound blueprint record, never a rounded 100% in the display or a different key', async () => {
    const { client, close } = await fixture();
    try {
      await client.connect();
      const rows = [{ key: 'gate', cursor: 999, total: 1000, completed: false, percent: 99 }];
      const query = vi.spyOn(client, 'call').mockResolvedValue({ text: 'gate 100%', data: { blueprintProgress: rows } });
      vi.spyOn(client, 'tools').mockReturnValue([{ ...client.tools()[0]!, name: 'mc_blueprint' }]);
      const check = () => createMinecraftTaskVerifier(client)({ goal: 'gate', before: client.currentFacts(),
        after: client.currentFacts(), steps: [], trigger: 'finish',
        doneChecks: [{ kind: 'blueprint_complete', key: 'gate' }, { kind: 'blueprint_progress', key: 'gate', minCursor: 1000 }] },
      new AbortController().signal);
      expect(await check()).toMatchObject({ verified: false });
      expect(query).toHaveBeenCalledOnce();
      Object.assign(rows[0]!, { key: 'another', cursor: 1000, completed: true, percent: 100 });
      expect(await check()).toMatchObject({ verified: false });
      rows[0]!.key = 'gate';
      expect(await check()).toMatchObject({ verified: true });
    } finally { await close(); }
  });

  it('does not treat a nonfinite position or an inherited inventory name as success', async () => {
    const { client, close } = await fixture();
    try {
      await client.connect();
      const result = await runMinecraftTask(client, 'missing item', { verify: createMinecraftTaskVerifier(client),
        doneChecks: [{ kind: 'inventory_at_least', item: 'constructor', count: 1 }],
        maxTurns: 1, decide: async () => ({ type: 'finish', summary: 'finished' }) });
      expect(result.status).not.toBe('completed');
      const after = client.currentFacts();
      after.observation!.position!.x = NaN;
      const verified = await createMinecraftTaskVerifier(client)({ goal: 'move', before: after, after, steps: [],
        doneChecks: [{ kind: 'reach_position', at: [0, 65, 5] }], trigger: 'finish' }, new AbortController().signal);
      expect(verified).toMatchObject({ verified: false });
    } finally { await close(); }
  });
});
