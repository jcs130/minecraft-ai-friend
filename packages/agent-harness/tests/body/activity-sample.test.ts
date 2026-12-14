import { expect, it } from 'vitest';
import { guardBody, MaidBodyAdapter, NumenBodyAdapter, type NumenBodyPort } from '../../src/index.ts';
import { fakeMaidServer } from './drivers.ts';

function numen(transport = 'numen-hosted') {
  let now = Date.now(), calls = 0, generation: string | null = 'lease-1';
  const identity = { uuid: 'role-a', server: 'one', name: 'Helper' };
  const facts = { ...identity, sampledAt: now, health: 20, maxHealth: 20, food: 20, dimension: 'minecraft:overworld',
    worldKey: 'minecraft:field', position: [1, 64, 2] as const, workPending: false };
  const port: NumenBodyPort = {
    identity, connect: async () => ({ ...identity, ready: true }), disconnect: async () => {}, catalog: async () => [],
    facts: async () => { calls++; return facts; },
    observe: async () => { throw Error('no extra observations'); },
    call: async () => { throw Error('no commands'); }, result: async () => { throw Error('no lookups'); },
  };
  const body = new NumenBodyAdapter({ port: { ...port, transport, generation: () => generation }, now: () => new Date(now),
    pollMs: 0, resultPollMs: 0 });
  return { body, facts, reads: () => calls, advance: (ms: number) => { now += ms; },
    lease: (id: string | null) => { generation = id; } };
}

it('projects original Numen facts without polling, timestamp renewal or carrying idle across a handoff', async () => {
  const f = numen();
  try {
    await f.body.spawn();
    const levels: Array<string | undefined> = [];
    f.body.subscribe(e => {
      if (e.kind === 'status' || e.kind === 'dimension') levels.push(f.body.activitySample()?.worldKey);
    });
    expect(f.body.activitySample()).toBeNull();
    await f.body.poll();
    const first = { observedAt: f.facts.sampledAt, worldKey: f.facts.worldKey, generation: 'lease-1', workPending: false };
    f.advance(500);
    f.facts.workPending = true;
    expect(f.body.activitySample()).toEqual(first);
    expect(f.reads()).toBe(1);
    f.facts.sampledAt += 500;
    f.facts.worldKey = 'minecraft:other';
    await f.body.poll();
    expect(f.body.activitySample()).toEqual({ ...first, worldKey: f.facts.worldKey, observedAt: f.facts.sampledAt, workPending: true });
    expect(levels).toEqual(['minecraft:field', 'minecraft:other']);
    f.lease('lease-2');
    expect(f.body.activitySample()).toBeNull();
    await f.body.poll();
    expect(f.body.activitySample()?.generation).toBe('lease-2');
    f.advance(10_001);
    expect(f.body.activitySample()).toBeNull();
    expect(f.reads()).toBe(3);
  } finally { await f.body.destroy(); }
});

it('rejects missing Numen work and level evidence and does not mistake an empty mcbot job ledger for idle', async () => {
  const f = numen(), local = numen('mcbot');
  try {
    await f.body.spawn();
    for (const attrs of [{ worldKey: undefined }, { worldKey: 'minecraft:field', workPending: 'false' },
      { workPending: undefined }, { workPending: false, health: 0 }]) {
      Object.assign(f.facts, attrs);
      await f.body.poll();
      expect(f.body.activitySample()).toBeNull();
    }
    await local.body.spawn();
    await local.body.poll();
    expect(local.body.activitySample()).toBeNull();
    expect((await local.body.snapshot()).workPending).toBeUndefined();
    local.facts.workPending = true;
    await local.body.poll();
    expect(local.body.activitySample()?.workPending).toBe(true);
  } finally { await f.body.destroy(); await local.body.destroy(); }
});

it('preserves the vision producer and suppresses readiness under a safety halt', async () => {
  const f = numen();
  const vision = { modes: ['first'] as const, capture: async () => { throw Error('no capture'); } };
  const guarded = guardBody(Object.assign(f.body, { vision }));
  try {
    await guarded.spawn();
    await f.body.poll();
    expect(guarded.vision).toBe(vision);
    expect(guarded.activitySample?.()?.workPending).toBe(false);
    await guarded.trip('operator pause');
    expect(guarded.activitySample?.()).toBeNull();
    expect(f.reads()).toBe(1);
  } finally { await guarded.destroy(); }
});

it('requires explicit, fresh and loaded maid context; never infers idle from life or a receipt', async () => {
  let now = Date.now();
  const generation = 'a'.repeat(64);
  const context: Record<string, unknown> = { generationSha256: generation };
  const server = fakeMaidServer({ context, at: () => new Date(now).toISOString() });
  const body = new MaidBodyAdapter({ connection: server.bot as never, serverId: 'one', resultPollMs: 0, now: () => new Date(now) });
  try {
    await body.spawn();
    expect(body.activitySample()).toBeNull();
    context.workPending = false;
    await body.poll();
    const count = server.commands.length, observedAt = now;
    now += 50;
    expect(body.activitySample()).toEqual({ generation, worldKey: 'minecraft:overworld', observedAt, workPending: false });
    expect(server.commands.length).toBe(count);
    context.workPending = true;
    await body.poll();
    expect(body.activitySample()?.workPending).toBe(true);
    for (const attrs of [{ loaded: false }, { loaded: true, generationSha256: '' }, { generationSha256: generation, worldKey: null }]) {
      Object.assign(context, attrs);
      await body.poll();
      expect(body.activitySample()).toBeNull();
    }
  } finally { await body.destroy(); }
});
