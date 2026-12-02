import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { MinecraftAgentClient, MINECRAFT_CLIENT_DEFAULTS, nullLogger } from '../src/client/index.ts';
import { MinecraftClientWorld } from '../src/client/world.ts';

it.each([
  { format: 'layers', shape: { palette: ['minecraft:stone'], layers: ['0'] } },
  { format: 'ops', shape: { ops: [{ op: 'set', at: [0, 0, 0], block: 'minecraft:stone' }] } },
])('stages a scoped $format design while the native SDK turn is open', async ({ shape }) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'mc-design-ipc-'));
  const cfg = { ...structuredClone(MINECRAFT_CLIENT_DEFAULTS), host: 'offline.invalid', username: 'Fixture' };
  const compact = { key: 'arch', site_mode: 'new', size_xyz: [1, 1, 1], ...shape };
  let releaseCognition!: () => void;
  const finishCognition = new Promise<void>(resolve => { releaseCognition = resolve; });
  const world = new MinecraftClientWorld({ cfg, dataDir,
    extension: { module: new URL('./fixtures/blueprint-design-engine.mjs', import.meta.url).href, tools: [] } });
  const client = new MinecraftAgentClient({ cfg, dataDir, log: nullLogger(), autoAcknowledgeBarriers: true,
    cognition: async (request, signal) => {
      expect(request.tools).toEqual(['mc_blueprint_submit']);
      const jobId = request.brief.match(/job_id (\S+)。/)?.[1];
      expect(jobId).toBeTruthy();
      const args = { ...compact, job_id: jobId };
      expect(await client.call('mc_blueprint_submit', { ...args, key: 'other' }, { signal })).toMatchObject({ failed: true });
      expect(await client.call('mc_blueprint_submit', { ...args, job_id: 'other-job' }, { signal })).toMatchObject({ failed: true });
      const submitted = await client.call('mc_blueprint_submit', args, { signal });
      expect(submitted.failed).not.toBe(true);
      await finishCognition;
      return { text: 'fixture plan' };
    } }, world);
  try {
    await client.connect();
    const turn = await client.beginTurn();
    const { latestCursor } = await client.events();
    const outcome = await client.call('mc_blueprint',
      { design: { key: 'arch', name: 'Arch', brief: 'One visible stone for the fixture.' } }, { turnId: turn.id });
    expect(outcome.failed).not.toBe(true);
    const jobId = outcome.meta?.blueprintDesignJobId;
    expect(jobId).toBeTruthy();
    const submit = { ...compact, job_id: jobId };
    // A named ready draft is already visible while cognition is finishing.
    let stagedVersion: string | undefined;
    await expect.poll(async () => {
      const status = await client.call('mc_blueprint', {}, { turnId: turn.id });
      stagedVersion = status.text.match(/arch「Arch」 (\S+) hash:.*已完整,待 accept/u)?.[1];
      return stagedVersion;
    }, { timeout: 2500 }).toBeTruthy();
    expect((await client.call('mc_blueprint_submit', submit)).text).toBe(`本轮已交稿，版本 ${stagedVersion}。`);

    releaseCognition();
    await expect.poll(async () => (await client.events({ after: latestCursor })).events.some(event =>
      event.type === 'minecraft.event' && event.text.includes('「arch」「Arch」的构思出来了,图已经装载好。')),
    { timeout: 2500 }).toBe(true);
    expect(await client.call('mc_blueprint_submit', submit)).toMatchObject({ failed: true });
    const loaded = await client.call('mc_blueprint', {}, { turnId: turn.id });
    expect(loaded.text).toContain(`[version:${stagedVersion};`);
  } finally {
    releaseCognition();
    await client.disconnect();
    rmSync(dataDir, { recursive: true, force: true });
  }
}, 15_000);
