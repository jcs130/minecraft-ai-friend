import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { Logger } from '../client/contracts.ts';
import { MinecraftAgentClient } from '../client/runtime.ts';
import { createMinecraftMcpServer } from './server.ts';
import type { MinecraftTaskOptions } from '../client/task-agent.ts';
import { createMinecraftTaskChatModel, createResponsesTaskDecider } from '../client/task-model.ts';
import { loadMinecraftClientConfig } from '../client/config-file.ts';
import { serveAgentMetrics } from '../client/metrics.ts';
import { serveClientConsole } from '../client/console-server.ts';

function logger(area: string): Logger {
  const emit: Logger['emit'] = (level, msg, options) => process.stderr.write(JSON.stringify({ level, area, msg, ...options }) + '\n');
  return { emit, child: name => logger(`${area}.${name}`),
    trace: (msg, data) => emit('trace', msg, { data }), debug: (msg, data) => emit('debug', msg, { data }),
    info: (msg, data) => emit('info', msg, { data }), warn: (msg, data) => emit('warn', msg, { data }),
    error: (msg, data) => emit('error', msg, { data }) };
}
export interface McStdioRuntime { runtime: MinecraftAgentClient; metricsPort: number; consolePort?: number; operatorBinding?: { directory: string; identity: string }; taskAgent?: MinecraftTaskOptions; close?: () => void | Promise<void> }
export type McStdioFactory = (configPath: string, log: Logger) => McStdioRuntime | Promise<McStdioRuntime>;
const nativeClient: McStdioFactory = async (path, log) => {
  const options = loadMinecraftClientConfig(path);
  const { MC_TASK_MODEL_URL: url, MC_TASK_MODEL: model, MC_TASK_MODEL_KEY: key,
    MC_TASK_MODEL_API: api = 'chat', MC_TASK_VERIFIER_MODULE: verifier } = process.env;
  let taskAgent: MinecraftTaskOptions | undefined;
  if (url || model || verifier) {
    if (!url || !model) throw new Error('Set both MC_TASK_MODEL_URL and MC_TASK_MODEL to enable managed goals.');
    if (api !== 'chat' && api !== 'responses') throw new Error('MC_TASK_MODEL_API must be chat or responses.');
    taskAgent = { decide: api === 'responses' ? createResponsesTaskDecider({ url, model, apiKey: key })
      : createMinecraftTaskChatModel({ url, model, key }) };
    if (verifier) {
      const module = await import(pathToFileURL(resolve(dirname(resolve(path)), verifier)).href);
      if (typeof module.verify !== 'function') throw new Error('MC_TASK_VERIFIER_MODULE must export verify(input, signal).');
      taskAgent.verify = module.verify;
    }
  }
  return { taskAgent, metricsPort: options.metricsPort, consolePort: options.consolePort, operatorBinding: options.operatorBinding, runtime: new MinecraftAgentClient({ ...options, agentName: options.cfg.username, log,
    modelFacts: { model: () => '', accepts: mime => options.acceptsImages && mime.startsWith('image/'), contextWindow: () => undefined } }) };
};
/** Integrations may supply an assembly factory; core transport never imports them. */
export async function startMcpStdio(factory: McStdioFactory = nativeClient, command = 'minecraft-agent-mcp'): Promise<void> {
const configPath = process.argv[2];
if (!configPath || process.argv.length !== 3) throw new Error(`Usage: ${command} <private-config.json>`);
const { runtime, metricsPort, consolePort, operatorBinding, taskAgent, close: closeIntegration } = await factory(configPath, logger(command));
const manifest = JSON.parse(readFileSync(createRequire(import.meta.url).resolve('agent-mc-world/package.json'), 'utf8'));
const server = createMinecraftMcpServer(runtime, manifest.version, { taskAgent });
let operator: Awaited<ReturnType<typeof serveClientConsole>> | null = null;
let monitor: Awaited<ReturnType<typeof serveAgentMetrics>> | null = null;
let closing: Promise<void> | undefined;
const onSignal = () => { void close(); };
const close = () => closing ??= Promise.resolve().then(() => closeIntegration?.()).finally(() => runtime.disconnect()).finally(async () => {
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.removeListener(signal, onSignal);
  await Promise.allSettled([monitor?.close(), operator?.close()]);
  await server.close();
});
server.onclose = () => { void close(); };
try {
  operator = consolePort ? await serveClientConsole(consolePort, runtime, undefined, operatorBinding) : null;
  monitor = metricsPort && metricsPort !== consolePort ? await serveAgentMetrics(metricsPort, () => runtime.metrics.snapshot(runtime.status().phase)) : null;
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, onSignal);
  await server.connect(new StdioServerTransport());
} catch (error) { await close(); throw error; }
}
