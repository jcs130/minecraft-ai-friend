import { describe, expect, it } from 'vitest';
import { MaidBodyAdapter, MineflayerBodyAdapter, NumenBodyAdapter, type NumenBodyPort } from '../../src/index.ts';
import { fakeMaidServer } from './drivers.ts';

const ms = Date.parse('2026-12-01T16:00:00Z');
const now = () => new Date(ms);
const stamp = (offset: number) => new Date(ms + offset).toISOString();

describe('body evidence', () => {
  it('uses exact structured Mineflayer observations and leaves missing or invalid inventory unknown', async () => {
    const observation = { at: stamp(-1234), dimension: 'minecraft:overworld', position: { x: 1.2, y: 64, z: 4.7 },
      health: 16.5, food: 7, inventory: { apple: 4, coal: 1 } as Record<string, number> | null };
    const facts = { experience: { observation }, parts: [
      { key: 'place', text: '脚下是草方块，站在格 (50, 12, -37)' },
      { key: 'body', text: '生命 20/20，饥饿 20/20' }, { key: 'inventoryIds', text: 'apple x900' },
    ] };
    const adapter = new MineflayerBodyAdapter({ username: 'Komi', now }).attach({
      call: async () => ({ text: '' }), connect: async () => {}, disconnect: async () => {},
      status: () => ({ phase: 'started', connection: null, facts }),
    });
    const { at, ...expected } = observation;
    expect(await adapter.snapshot()).toMatchObject({ sampledAt: at, lifeState: 'alive', ...expected });
    observation.inventory = null;
    expect((await adapter.snapshot()).inventory).toBeNull();
    observation.inventory = { apple: -2, coal: 1 };
    expect((await adapter.snapshot()).inventory).toBeNull();
    observation.at = stamp(-6000);
    expect(await adapter.snapshot()).toMatchObject({ sampledAt: observation.at, lifeState: 'unknown', inventory: null, position: null, health: null });
  });

  it('never renews stale Numen facts with a fresh text read or treats idle as success', async () => {
    const identity = { uuid: 'role-1', server: 'realm-a', name: 'Test' };
    const sample = { ...identity, sampledAt: ms - 6000, health: 20, food: 20, maxHealth: 20, dimension: 'minecraft:overworld',
      position: [1, 64, 2] as const, workPending: false };
    const queries: string[] = [];
    const port: NumenBodyPort = {
      identity, connect: async () => ({ ...identity, ready: true }), disconnect: async () => {},
      facts: async () => sample, observe: async () => ({ ...identity, text: 'fresh', sampledAt: ms }),
      catalog: async () => [{ name: 'say', description: '', parameters: {} }],
      call: async () => ({ text: 'sent', meta: { state: 'partial' } }),
      result: async id => { queries.push(id); return { text: 'in progress', meta: { state: 'partial' } }; },
    };
    const body = new NumenBodyAdapter({ port, pollMs: 0, resultPollMs: 0, now });
    try {
      await body.spawn();
      expect(await body.snapshot()).toMatchObject({ sampledAt: stamp(-6000), position: null, lifeState: 'unknown', health: null });
      expect((await body.act({ requestId: 'numen-123', verb: 'chat', args: { text: 'hi' } })).status).toBe('accepted');
      await body.poll();
      expect(queries).toHaveLength(0);
      sample.sampledAt = ms - 500;
      await body.poll();
      expect(queries).toEqual(['numen-123']);
      expect(body.health().counters.completed).toBe(0);
      expect(await body.snapshot()).toMatchObject({ sampledAt: stamp(-500), position: { x: 1, y: 64, z: 2 }, health: 20 });
      sample.uuid = 'wrong-role';
      await expect(body.snapshot()).rejects.toThrow(/identity mismatch/);
    } finally { await body.destroy(); }
  });

  it('looks up the original maid operation after restart without sending a new write', async () => {
    const server = fakeMaidServer();
    const body = new MaidBodyAdapter({ connection: server.bot as never, serverId: 'test', resultPollMs: 0 });
    try {
      await body.spawn();
      expect(await body.result('maid-original')).toMatchObject({ requestId: 'maid-original', status: 'completed' });
      expect(server.commands.at(-1)).toContain(' maid-original ');
      expect(server.writes()).toBe(0);
    } finally { await body.destroy(); }
  });

  it('only counts unlocked native maid backpack IDs, never display names, locked slots or equipment', async () => {
    const slot = { id: 'minecraft:apple', name: 'Diamond', count: 2, slot: 0 };
    const inventory = { slots: [slot, { ...slot, slot: 1 }, { ...slot, slot: 30 }], mainHand: slot };
    const context = { loaded: true, lastSeenAlive: { position: { x: 77, y: 99, z: 10 } } };
    let inventoryAge = -850;
    const server = fakeMaidServer({ inventory, context, at: action => stamp(action === 'inventory' ? inventoryAge : -10) });
    const body = new MaidBodyAdapter({ connection: server.bot as never, serverId: 'test', resultPollMs: 0, now });
    try {
      await body.spawn();
      expect(await body.snapshot()).toMatchObject({ sampledAt: stamp(-850), inventory: { 'minecraft:apple': 4 } });
      slot.count = -1;
      expect((await body.snapshot()).inventory).toBeNull();
      slot.count = 1;
      inventoryAge = -10000;
      expect((await body.snapshot()).inventory).toBeNull();
      context.loaded = false;
      expect(await body.snapshot()).toMatchObject({ lifeState: 'unloaded', position: null, inventory: null });
    } finally { await body.destroy(); }
  });
});
