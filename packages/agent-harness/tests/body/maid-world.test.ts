import { describe, expect, it } from 'vitest';
import { MaidBodyAdapter } from '../../src/index.ts';
import { fakeMaidServer, OWNER } from './drivers.ts';

const worldKey = 'minecraft:custom';
const worldUuid = '00000000-0000-0000-0000-000000000123';
const dimensionType = 'minecraft:overworld';

async function fixture(context: Record<string, unknown>, receipt?: Record<string, unknown>) {
  const server = fakeMaidServer({ context, receipt });
  const body = new MaidBodyAdapter({ connection: server.bot as never, serverId: 'world-fixture', resultPollMs: 0 });
  await body.spawn();
  return { body, server };
}

describe('original maid entity world and receipt proof', () => {
  it('separates level and dimension type, keeps the lease digest and invalidates an unloaded registration', async () => {
    const context = { loaded: true, worldKey, worldUuid, dimensionType, instanceId: 'room-A', generationSha256: 'a'.repeat(64) };
    const { body } = await fixture(context);
    try {
      expect(body.identity()).toMatchObject({ generation: context.generationSha256,
        world: { worldKey, uuid: worldUuid, dimension: dimensionType, instanceId: 'room-A' } });
      expect(await body.snapshot()).toMatchObject({ dimension: dimensionType, position: { x: 3, y: 65, z: 9 } });
      context.generationSha256 = 'b'.repeat(64);
      context.loaded = false;
      expect(await body.snapshot()).toMatchObject({ lifeState: 'unloaded', dimension: null, position: null });
      expect(body.identity()).toMatchObject({ generation: context.generationSha256,
        world: { worldKey: null, uuid: null, dimension: null, instanceId: null } });
    } finally { await body.destroy(); }
  });

  it.each([{ worldKey: null }, { loaded: undefined }, { worldKey: ' ' }])('never certifies old registration coordinates %o', async missing => {
    const { body } = await fixture({ ...missing, dimension: worldKey, position: [40,70,12] });
    try {
      expect(body.identity()).toMatchObject({ generation: null, world: { worldKey: null, dimension: null } });
      const seen = await body.snapshot();
      expect(seen).toMatchObject({ position: null, dimension: null });
      expect(seen.text).not.toContain(worldKey);
      expect(body.capabilities().actions.move).toBeUndefined();
    } finally { await body.destroy(); }
  });

  it('reconciles an original operation without substituting the active generation or assuming arrival', async () => {
    const actualPosition = { worldKey, worldUuid, dimension: worldKey, x: 3, y: 65, z: 9 };
    const receipt = { action: 'walk', ownerId: OWNER, status: 'completed', terminal: true, goalCompleted: true,
      actualPosition, observation: { arrived: true, actualPosition }, arguments: JSON.stringify({ x: 3, y: 65, z: 9 }),
      targetWorldKey: worldKey, targetWorldUuid: worldUuid, admissionGenerationSha256: 'a'.repeat(64) };
    const { body, server } = await fixture({ generationSha256: 'b'.repeat(64) }, receipt);
    try {
      const id = 'original_walk';
      receipt.targetWorldKey = 'minecraft:other';
      expect(await body.result(id)).toMatchObject({ requestId: id, status: 'unknown', retryAllowed: false });
      receipt.targetWorldKey = worldKey;
      actualPosition.z++;
      expect(await body.result(id)).toMatchObject({ status: 'unknown' });
      actualPosition.z--;
      receipt.terminal = false;
      expect(await body.result(id)).toMatchObject({ status: 'unknown' });
      receipt.terminal = true;
      expect(await body.result(id)).toMatchObject({ requestId: id, status: 'completed',
        data: { admissionGenerationSha256: 'a'.repeat(64) } });
      expect(server.commands.filter(c => c.startsWith('/qdmaid receipt ')).every(c => c.includes(' ' + id + ' '))).toBe(true);
      expect(server.writes()).toBe(0);
    } finally { await body.destroy(); }
  });

  it('keeps nonterminal and unknown receipt states unresolved and recovers the action after reconnect', async () => {
    const receipt = { status: 'running' };
    const { body, server } = await fixture({}, receipt);
    try {
      const id = 'prior_chat';
      expect(await body.result(id)).toMatchObject({ requestId: id, status: 'accepted', terminal: false, verb: 'chat' });
      receipt.status = 'unexpected';
      expect(await body.result(id)).toMatchObject({ status: 'unknown', retryAllowed: false });
      receipt.status = 'completed';
      expect(await body.result(id)).toMatchObject({ status: 'completed', verb: 'chat', executionId: id });
      expect(server.writes()).toBe(0);
    } finally { await body.destroy(); }
  });
});
