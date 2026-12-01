import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { MinecraftAgentClient, MINECRAFT_CLIENT_DEFAULTS, nullLogger } from '../src/client/index.ts';
import { MinecraftClientWorld } from '../src/client/world.ts';

it('stages a scoped compact design through the host callback while the native SDK turn is open', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'mc-design-ipc-'));
  const cfg = { ...structuredClone(MINECRAFT_CLIENT_DEFAULTS), host: 'offline.invalid', username: 'Fixture' };
  const world = new MinecraftClientWorld({ cfg, dataDir,
    extension: { module: new URL('./fixtures/blueprint-design-engine.mjs', import.meta.url).href, tools: [] } });
  const client = new MinecraftAgentClient({ cfg, dataDir, log: nullLogger(), autoAcknowledgeBarriers: true,
    cognition: async (request, signal) => {
      expect(request.tools).toEqual(['mc_blueprint_submit']);
      const jobId = request.brief.match(/job_id (\S+)。/)?.[1];
      expect(jobId).toBeTruthy();
      const args = { key: 'arch', job_id: jobId, site_mode: 'new', size_xyz: [1, 1, 1],
        palette: ['minecraft:stone'], layers: ['0'] };
      expect(await client.call('mc_blueprint_submit', { ...args, key: 'other' }, { signal })).toMatchObject({ failed: true });
      const submitted = await client.call('mc_blueprint_submit', args, { signal });
      expect(submitted.failed).not.toBe(true);
      return { text: 'fixture plan' };
    } }, world);
  try {
    await client.connect();
    const turn = await client.beginTurn();
    const outcome = await client.call('mc_blueprint',
      { design: { key: 'arch', name: 'Arch', brief: 'One visible stone for the fixture.' } }, { turnId: turn.id });
    expect(outcome.failed).not.toBe(true);
    expect(outcome.meta?.blueprintDesignJobId).toBeTruthy();
    await expect.poll(async () => (await client.call('mc_blueprint', {}, { turnId: turn.id })).text,
      { timeout: 2500 }).toContain('Arch');
    expect(await client.call('mc_blueprint_submit', { key: 'arch', job_id: outcome.meta?.blueprintDesignJobId }))
      .toMatchObject({ failed: true });
  } finally {
    await client.disconnect();
    rmSync(dataDir, { recursive: true, force: true });
  }
}, 15_000);
