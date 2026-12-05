import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { MinecraftAgentClient, MINECRAFT_CLIENT_DEFAULTS, nullLogger, withToolHelp } from '../src/client/index.ts';
import { createMinecraftMcpServer } from '../src/mcp/server.ts';
import type { World } from '../src/contracts/host.ts';

it.each([false, true, 'sdk'] as const)('serves exact notes through MCP with nested disclosure %s', async deferred => {
  const dir = await mkdtemp(join(tmpdir(), 'compact-tool-help-'));
  const parameters = { type: 'object', required: ['value'], properties: {
    nested: { type: 'object', properties: { x: { type: 'integer', maximum: 8 } } },
    value: { type: 'string', enum: ['one', 'two'], description: 'Complete original parameter notes'.repeat(8) },
  } };
  const tools = withToolHelp([{ name: 'mc_echo', tags: ['read'], description: 'Read the supplied value', parameters,
    handler: async args => ({ text: String(args.value) }) }], 'mc_tool_help', { parameterDescriptions: deferred ? 'inline' : 'on-demand', deferParametersFor: deferred === 'sdk' ? ['mc_echo'] : [] });
  const world: World = { id: 'minecraft', tools: () => tools, envPromptVars: () => null,
    start: async () => { throw new Error('Help must not connect a game'); }, stop: async () => {} };
  let visible = true;
  const runtime = new MinecraftAgentClient({ bodyGate: { key: {}, expose: name => visible || name !== 'mc_echo' }, cfg: structuredClone(MINECRAFT_CLIENT_DEFAULTS), dataDir: dir, log: nullLogger() }, world);
  const server = createMinecraftMcpServer(runtime, 'fixture', { deferParametersFor: deferred === true ? ['mc_echo'] : [] }), client = new Client({ name: 'schema-reader', version: '1' });
  const [left, right] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(left); await client.connect(right);
    const advertised = (await client.listTools()).tools.find(tool => tool.name === 'mc_echo')!;
    expect((advertised.inputSchema.properties as any).value.description).toBeUndefined();
    if (deferred) {
      expect(advertised.description).toContain('mc_tool_help');
      const invalid = { value: 'one', nested: { x: 9 } };
      const inspection = await client.callTool({ name: 'mc_protocol', arguments: {
        protocol: 'agent-mc/v1', action: 'inspect_call', tool: 'mc_echo', arguments: invalid,
      } });
      expect(JSON.parse((inspection.structuredContent as { text: string }).text))
        .toMatchObject({ valid: false, reason: 'invalid_arguments', dispatched: false });
      const bad = await client.callTool({ name: 'mc_echo', arguments: invalid });
      expect(bad.isError).toBe(true);
      expect(bad.structuredContent).toMatchObject({ data: { executed: false } });
    }
    const result = await client.callTool({ name: 'mc_tool_help', arguments: {
      name: 'mc_echo', path: '/properties/value', full: true,
    } });
    expect(result.isError).not.toBe(true);
    expect(JSON.parse((result.structuredContent as { text: string }).text).schema).toEqual(parameters.properties.value);
    const help = runtime.tools().find(tool => tool.name === 'mc_tool_help')!;
    visible = false;
    expect(await help.handler({ name: 'mc_echo', full: true }, { role: 'test', log: nullLogger() }))
      .toMatchObject({ failed: true });
    expect(runtime.status().phase).toBe('disconnected');
  } finally {
    await client.close(); await server.close(); await runtime.disconnect();
    await rm(dir, { recursive: true, force: true });
  }
});
