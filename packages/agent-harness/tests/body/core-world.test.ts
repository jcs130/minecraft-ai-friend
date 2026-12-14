import { expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBodyAdapterWorld, MinecraftAgentClient, MINECRAFT_CLIENT_DEFAULTS,
  createMinecraftTaskVerifier, runMinecraftTask, nullLogger, type EventEnvelope } from 'agent-mc-world/client';
import { DRIVERS } from './drivers.ts';

for (const [name, make] of DRIVERS) {
  it(`drives ${name} through the public MC client with one writer and scoped receipts`, async () => {
    const driver = await make();
    const dataDir = mkdtempSync(join(tmpdir(), 'body-core-'));
    const events: EventEnvelope[] = [];
    const client = new MinecraftAgentClient({ dataDir, log: nullLogger(), eventObservers: [event => events.push(event)],
      cfg: { ...structuredClone(MINECRAFT_CLIENT_DEFAULTS), host: 'fixture.invalid', username: 'BodyTest' } },
      createBodyAdapterWorld(driver.body));
    try {
      await client.connect();
      const id = driver.body.identity()!;
      const catalog = await client.call('mc_body', { op: 'catalog' });
      expect(JSON.parse(catalog.text).kind).toBe(id.kind);
      expect(client.tools().some(t => t.name === 'mc_script')).toBe(false);
      expect(client.inspectCall('mc_body', { op: 'observe' }).readOnly).toBe(true);
      const seen = await client.call('mc_body', { op: 'observe' });
      expect(JSON.parse(seen.text).at).toBeTruthy();
      // The ordinary fake World, Numen status/battlefield and maid context
      // contain no server-verified visible players. A roster is insufficient.
      expect(client.currentFacts().socialPeers).toBeUndefined();
      const before = driver.sent();
      expect((await client.call('mc_body', { op: 'act', verb: driver.unsupportedVerb })).failed).toBe(true);
      expect(driver.sent()).toBe(before);
      const requestId = 'host:test/' + 'x'.repeat(65);
      const args = { op: 'act', ...driver.supported };
      const receipt = await client.call('mc_body', args, { requestId });
      expect(receipt.execution?.goalCompleted).toBe(false);
      expect(receipt.data?.requestId).toMatch(/^[a-zA-Z0-9_-]{8,48}$/);
      expect(await client.call('mc_body', args, { requestId })).toEqual(receipt);
      await driver.finish();
      const result = await client.call('mc_body', { op: 'result', requestId });
      expect(result.execution).toMatchObject({ id: receipt.execution?.id, terminal: true, phase: 'completed', goalCompleted: false });
      expect(driver.sent()).toBe(before + 1);
      const report = await runMinecraftTask(client, 'Describe current position', {
        verify: createMinecraftTaskVerifier(client), role: 'builder', maxTurns: 1,
        decide: async state => {
          expect(state.tools.some(t => t.name === 'mc_body')).toBe(true);
          return { type: 'finish', summary: 'ready' };
        },
      });
      expect(report.status).toBe('reported');
      await driver.kill();
      expect(events.some(event => event.type === 'minecraft.death' || event.type === 'minecraft.lifecycle')).toBe(true);
    } finally {
      await client.disconnect();
      await driver.close();
      rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
}
