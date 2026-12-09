import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { MinecraftAgentClient, MINECRAFT_CLIENT_DEFAULTS, nullLogger, runMinecraftTask, type MinecraftTaskBodyPort } from '../src/client/index.ts';
import { createMinecraftMcpServer } from '../src/mcp/server.ts';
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

it('executes a known dependent batch through SDK and MCP without asking the optional worker', async () => {
  const { rig, client, close } = await fixture();
  const decide = vi.fn(async () => { throw new Error('A known batch requires no worker inference'); });
  const server = createMinecraftMcpServer(client, 'native-batch-test', { taskAgent: { decide } });
  const [left, right] = InMemoryTransport.createLinkedPair();
  const host = new Client({ name: 'outside-host', version: '1' });
  try {
    const first = await client.submitActionBatch({
      steps: [{ skill: 'control', yawDeg: 90, durationMs: 50 },
        { skill: 'control', yawDeg: 90, durationMs: 50, needs: [1] }],
      queue: 'append',
    }, { requestId: 'known-sdk-batch' });
    expect(first.execution).toMatchObject({ kind: 'task', terminal: false, goalCompleted: false });
    await expect.poll(() => client.task('task', first.execution!.id)).toMatchObject({
      phase: 'completed', terminal: true, goalCompleted: false,
    });
    expect(Math.abs(rig.bot.entity.yaw)).toBeCloseTo(Math.PI);

    await server.connect(left);
    await host.connect(right);
    const names = (await host.listTools()).tools.map(tool => tool.name);
    expect(names).toEqual(expect.arrayContaining(['mc_do', 'mc_task_agent']));
    const second = await host.callTool({ name: 'mc_do', arguments: {
      steps: [{ skill: 'control', yawDeg: -90, durationMs: 50 },
        { skill: 'control', yawDeg: -90, durationMs: 50, needs: [1] }],
      queue: 'append',
    } });
    const execution = second.structuredContent?.execution as { id: string };
    expect(execution).toMatchObject({ kind: 'task', terminal: false, goalCompleted: false });
    await expect.poll(() => client.task('task', execution.id)).toMatchObject({
      phase: 'completed', terminal: true, goalCompleted: false,
    });
    expect(rig.bot.entity.yaw).toBeCloseTo(0);
    expect(decide).not.toHaveBeenCalled();
  } finally {
    await host.close();
    await server.close();
    await close();
  }
});

it('uses a standalone body port to verify the native effect without another inference', async () => {
  const { rig, client, close } = await fixture();
  try {
    const heading = Math.PI / 2;
    const port: MinecraftTaskBodyPort = {
      journal: { run: client.journal.run },
      toolPrefix: client.toolPrefix,
      executionState: client.executionState.bind(client),
      status: client.status.bind(client),
      tools: client.tools.bind(client),
      refreshFacts: client.refreshFacts.bind(client),
      currentFacts: client.currentFacts.bind(client),
      call: client.call.bind(client),
      task: client.task.bind(client),
      events: client.events.bind(client),
      pendingBarrier: client.pendingBarrier.bind(client),
      acknowledgeBarrier: client.acknowledgeBarrier.bind(client),
    };
    const result = await runMinecraftTask(port, 'Turn left to yaw 90 degrees with no movement', {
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
        throw new Error('The verified action should end the task without another model call');
      },
      verify: ({ goal, steps }) => {
        expect(goal).toBe('Turn left to yaw 90 degrees with no movement');
        expect(steps.at(-1)?.execution).toMatchObject({ kind: 'task', phase: 'completed', terminal: true });
        return Math.abs(rig.bot.entity.yaw - heading) < 0.01
          && rig.bot.entity.position.distanceTo({ x: 0.5, y: 64, z: 0.5 }) < 0.01;
      },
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

it('exposes an opt-in asynchronous MCP goal with run-scoped deduplication and cancellation', async () => {
  const { client, close } = await fixture();
  let inference = 0, cancelled!: () => void;
  const seenCancel = new Promise<void>(resolve => { cancelled = resolve; });
  const server = createMinecraftMcpServer(client, 'task-worker-test', { taskAgent: {
    decide: async (_input, signal) => {
      inference++;
      await new Promise<void>(resolve => signal.addEventListener('abort', resolve, { once: true }));
      cancelled();
      return { type: 'blocked', summary: 'cancelled' };
    },
  } });
  const [left, right] = InMemoryTransport.createLinkedPair();
  const host = new Client({ name: 'outside-host', version: '1' });
  try {
    await server.connect(left);
    await host.connect(right);
    const names = (await host.listTools()).tools.map(tool => tool.name);
    expect(names).toContain('mc_task_agent');
    expect(names.filter(name => name === 'mc_goal')).toHaveLength(1);
    expect(new Set(names).size).toBe(names.length);
    const run = client.status().run;
    const request = { id: 'same-goal', run, goal: 'Move to the stone step', action: 'start' };
    const tool = (args: Record<string, unknown>) => host.callTool({ name: 'mc_task_agent', arguments: args });
    const ready = client.status();
    vi.spyOn(client, 'status').mockReturnValueOnce({ ...ready, connection: { ready: false, phase: 'joining' } });
    expect((await tool(request)).structuredContent).toMatchObject({ failed: true, text: expect.stringContaining('No task was created') });
    expect(inference).toBe(0);
    expect((await tool(request)).structuredContent).toMatchObject({ data: { status: 'running', result: null } });
    expect((await tool(request)).structuredContent).toMatchObject({ data: { status: 'running' } });
    expect((await tool({ ...request, run: 'previous-runtime' })).isError).toBe(true);
    const observed = await host.callTool({ name: 'mc_connection', arguments: { action: 'status' } });
    expect(observed.isError).not.toBe(true);
    expect(inference).toBe(1);
    expect((await tool({ id: request.id, run, action: 'cancel' })).structuredContent).toMatchObject({ data: { status: 'cancelling' } });
    await seenCancel;
    expect((await tool({ id: request.id, run, action: 'status' })).structuredContent)
      .toMatchObject({ data: { status: 'cancelled', result: { steps: [] } } });
    expect((await tool(request)).structuredContent).toMatchObject({ data: { status: 'cancelled' } });
    expect(inference).toBe(1);
  } finally {
    await host.close();
    await server.close();
    await close();
  }
});

it('preserves structured briefing context outbound and returns lossless delta report inbound in cooperative mode', async () => {
  const { client, close } = await fixture();
  try {
    let seenBriefing: unknown;
    let seenFacts = '';
    const result = await runMinecraftTask(client, 'Place roof planks on cabin', {
      cooperative: true,
      context: 'anchor=[-660,63,240], use spruce_planks instead of white_wool',
      doneCriteria: 'roof layer completed with >=4 spruce_planks remaining',
      maxTurns: 3,
      decide: async (input) => {
        seenBriefing = input.briefing;
        seenFacts = input.facts;
        if (input.recent.length === 0) {
          return {
            type: 'call',
            tool: 'mc_do',
            args: { steps: [{ skill: 'control', yawDeg: 45, durationMs: 50 }] },
            note: 'turned at [-660,63,240], preparing roof batch',
          };
        }
        return {
          type: 'finish',
          summary: 'Roof framing checked and aligned',
          note: 'ready for next layer at [-660,63,240]',
        };
      },
    });
    expect(seenFacts).not.toContain('Earlier task: old pickaxe equipped');
    expect(seenBriefing).toMatchObject({
      context: 'anchor=[-660,63,240], use spruce_planks instead of white_wool',
      doneCriteria: 'roof layer completed with >=4 spruce_planks remaining',
    });
    expect(result.status).toBe('reported');
    expect(result.report).toMatchObject({
      stepsSucceeded: 1,
      stepsFailed: 0,
      lastTool: 'mc_do',
      finalScratchpad: 'ready for next layer at [-660,63,240]',
    });
    expect(typeof result.report?.elapsedMs).toBe('number');
  } finally {
    await close();
  }
});
