import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { MinecraftAgentClient, MINECRAFT_CLIENT_DEFAULTS, MINECRAFT_TASK_AGENT_TOOL, nullLogger } from '../src/client/index.ts';
import { createMinecraftMcpServer } from '../src/mcp/server.ts';
import type { World, WorldHost } from '../src/client/contracts.ts';
import { methodHarness } from './method-harness.ts';

async function fixture() {
  const rig = methodHarness('1.21.1');
  const directory = await mkdtemp(join(tmpdir(), 'mc-task-unified-'));
  const world: World = {
    id: 'minecraft',
    tools: () => rig.world.tools(),
    requestFacts: () => rig.world.requestFacts(),
    connectionReadiness: () => ({ ready: true, phase: 'ready' }),
    envPromptVars: () => ({}),
    async start(host: WorldHost) { Object.assign(rig.world, { host }); },
    async stop() {},
  };
  const cfg = { ...structuredClone(MINECRAFT_CLIENT_DEFAULTS), host: 'fixture.invalid', username: 'TaskUnified' };
  const client = new MinecraftAgentClient({ cfg, dataDir: directory, log: nullLogger() }, world);
  await client.connect();
  return { client, close: async () => { rig.close(); await client.disconnect(); await rm(directory, { recursive: true, force: true }); } };
}

it('exposes wait and reconcile on the shared task tool', () => {
  const actions = (MINECRAFT_TASK_AGENT_TOOL.parameters.properties.action as { enum: string[] }).enum;
  expect(actions).toEqual(expect.arrayContaining(['start', 'status', 'cancel', 'wait', 'reconcile']));
});

it('runs a hosted goal to a terminal snapshot through MCP wait and publishes lifecycle events on the native cursor', async () => {
  const { client, close } = await fixture();
  let decisions = 0;
  const server = createMinecraftMcpServer(client, 'unified-task-test', { taskAgent: {
    decide: async () => (++decisions === 1
      ? { type: 'call', tool: 'mc_do', args: { steps: [{ skill: 'control', yawDeg: 45, durationMs: 50 }] } }
      : { type: 'finish', summary: 'Turned as requested.' }),
  } });
  const [left, right] = InMemoryTransport.createLinkedPair();
  const host = new Client({ name: 'outside-host', version: '1' });
  try {
    await server.connect(left);
    await host.connect(right);
    const cursor = (await client.events({ after: 0, limit: 1 })).latestCursor ?? 0;
    const started = await host.callTool({ name: 'mc_task_agent', arguments: { action: 'start', goal: 'Turn right a little' } });
    const snapshot = (started.structuredContent as { data?: { id: string; run: string } }).data
      ?? JSON.parse((started.content as Array<{ text: string }>)[0].text);
    expect(snapshot.id).toBeTruthy();
    const waited = await host.callTool({ name: 'mc_task_agent', arguments: { action: 'wait', id: snapshot.id, run: snapshot.run, waitMs: 15000 } });
    const terminal = (waited.structuredContent as { data?: { status: string } }).data
      ?? JSON.parse((waited.content as Array<{ text: string }>)[0].text);
    expect(['reported', 'completed']).toContain(terminal.status);
    await expect.poll(async () => (await client.events({ run: client.journal.run, after: cursor, limit: 64 })).events
      .map(event => event.type)).toEqual(expect.arrayContaining(['minecraft.task_agent.accepted', 'minecraft.task_agent.terminal']));
  } finally {
    await host.close();
    await server.close();
    await close();
  }
});
