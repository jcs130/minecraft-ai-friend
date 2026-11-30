import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { MinecraftAgentClient, MINECRAFT_CLIENT_DEFAULTS, nullLogger, runMinecraftTask } from '../src/client/index.ts';
import type { World, WorldHost } from '../src/client/contracts.ts';
import { methodHarness } from './method-harness.ts';

async function fixture() {
  const rig = methodHarness('1.21.1');
  const directory = await mkdtemp(join(tmpdir(), 'mc-task-agent-'));
  const world: World = {
    id: 'minecraft',
    tools: () => rig.world.tools(),
    requestFacts: () => {
      const facts = rig.world.requestFacts()!;
      return { ...facts, parts: [...facts.parts!.filter(part => part.key !== 'lastTask'),
        { key: 'lastTask', text: 'Earlier task: old pickaxe equipped' }] };
    },
    connectionReadiness: () => ({ ready: true, phase: 'ready' }),
    envPromptVars: () => ({}),
    async start(host: WorldHost) { Object.assign(rig.world, { host }); },
    async stop() {},
  };
  const cfg = { ...structuredClone(MINECRAFT_CLIENT_DEFAULTS), host: 'fixture.invalid', username: 'TaskAgent' };
  const client = new MinecraftAgentClient({ cfg, dataDir: directory, log: nullLogger() }, world);
  await client.connect();
  return { rig, client, close: async () => {
    rig.close();
    await client.disconnect();
    await rm(directory, { recursive: true, force: true });
  } };
}

it('turns a goal into a real native action, carries a rejected call and terminal back to the model, then verifies the game effect', async () => {
  const { rig, client, close } = await fixture();
  try {
    const heading = Math.PI / 2;
    const result = await runMinecraftTask(client, 'Turn left to yaw 90 degrees with no movement', {
      tools: ['mc_do'],
      decide: async ({ recent, tools, facts }) => {
        expect(tools.map(tool => tool.name)).toEqual(['mc_do']);
        expect(tools[0].parameters).toMatchObject({ required: ['steps'], properties: { steps: { type: 'array' } } });
        expect(facts).not.toContain('Earlier task: old pickaxe equipped');
        if (recent.length === 0) {
          return { type: 'call', tool: 'mc_do', args: { steps: [{ skill: 'control', keys: ['not-a-key'] }] } };
        }
        if (recent.length === 1) {
          expect(recent[0].failed).toBe(true);
          return { type: 'call', tool: 'mc_do', args: { steps: [{ skill: 'control', yawDeg: 90, durationMs: 50 }] } };
        }
        expect(recent[1].execution).toMatchObject({ kind: 'task', phase: 'completed', terminal: true });
        return { type: 'finish', summary: 'Turned to yaw 90 degrees' };
      },
      verify: ({ steps }) => steps.at(-1)?.execution?.terminal === true
        && Math.abs(rig.bot.entity.yaw - heading) < 0.01
        && rig.bot.entity.position.distanceTo({ x: 0.5, y: 64, z: 0.5 }) < 0.01,
      maxTurns: 3,
    });
    expect(result).toMatchObject({ status: 'completed' });
    expect(client.request(result.steps[1].requestId)).toMatchObject({ status: 'returned' });
  } finally {
    await close();
  }
});

it('keeps a completion claim unverified and cancels a slow model without sending an action', async () => {
  const { client, close } = await fixture();
  try {
    const goal = 'Walk one block';
    const claimed = await runMinecraftTask(client, goal, {
      decide: async () => ({ type: 'finish', summary: 'Arrived' }),
    });
    expect(claimed.status).toBe('reported');
    let checks = 0;
    const rejected = await runMinecraftTask(client, goal, {
      maxTurns: 2,
      decide: async ({ verificationFailed }) => {
        expect(verificationFailed).toBe(checks > 0);
        return { type: 'finish', summary: 'Arrived' };
      },
      verify: () => { checks++; return false; },
    });
    expect(rejected.status).toBe('limit');
    expect(checks).toBe(2);

    const controller = new AbortController();
    const pending = runMinecraftTask(client, goal, {
      signal: controller.signal,
      decide: () => new Promise(() => controller.abort()),
    });
    await expect(pending).resolves.toMatchObject({ status: 'cancelled', steps: [] });
  } finally {
    await close();
  }
});

it('returns the admitted native ID after a deadline and refuses a new goal while that action remains active', async () => {
  const { client, close } = await fixture();
  try {
    const result = await runMinecraftTask(client, 'Wait briefly in place', {
      timeoutMs: 400,
      decide: async () => ({
        type: 'call', tool: 'mc_do',
        args: { steps: [{ skill: 'control', keys: ['sneak'], durationMs: 2000 }] },
      }),
    });
    expect(result.status).toBe('timed_out');
    expect(result.steps).toHaveLength(1);
    const step = result.steps[0];
    expect(step.execution).toMatchObject({ kind: 'task', terminal: false });
    expect(client.request(step.requestId)).toMatchObject({ status: 'returned' });
    const next = await runMinecraftTask(client, 'Move elsewhere', {
      decide: async () => { throw new Error('The active task must be reconciled first'); },
    });
    expect(next).toMatchObject({ status: 'blocked', steps: [] });
  } finally {
    await close();
  }
});
