import { join } from 'node:path';
import { AgentMemory, createMinecraftMemory, type MinecraftMemoryIntegration } from 'agent-mc-memory';
import { HarnessRuntime, type HarnessRuntimeOptions } from './harness.ts';
import { MineflayerBodyAdapter, type MineflayerClientLike } from './body/mineflayer.ts';
import type { BodyAdapterOptions } from './body/base.ts';
import { guardBody, type GuardedBody, type SafetyOptions } from './body/safety.ts';
import { createHarnessTools, type HarnessToolDef } from './tools.ts';

export interface AgentHarnessConfig {
  /** Master switch. OFF unless AGENT_HARNESS_ENABLED=1. */
  enabled: boolean;
  /** Let the harness drive the body for intents. OFF unless AGENT_HARNESS_EXECUTE=1 (tracking/summary/events still work). */
  execute: boolean;
  /** Exclusive body control: hide/refuse direct body tools (mc_*) for every host; only the harness drives the body.
   * AGENT_HARNESS_EXCLUSIVE, default = execute. Requires execute. */
  exclusive: boolean;
  dataDir?: string;
  memory: { enabled: boolean; backend: 'local' | 'hybrid'; graphitiUrl: string; graphitiTokenEnv?: string };
  /** Also expose memory_* tools to the host (default off; get_summary already carries relevant memory). */
  exposeMemoryTools: boolean;
}

const on = (v: string | undefined) => /^(1|true|yes|on)$/i.test(v ?? '');

export function harnessConfigFromEnv(env: NodeJS.ProcessEnv = process.env): AgentHarnessConfig {
  const tokenEnv = env.AGENT_MEMORY_GRAPHITI_TOKEN_ENV;
  return {
    enabled: on(env.AGENT_HARNESS_ENABLED),
    execute: on(env.AGENT_HARNESS_EXECUTE),
    exclusive: env.AGENT_HARNESS_EXCLUSIVE === undefined ? on(env.AGENT_HARNESS_EXECUTE) : on(env.AGENT_HARNESS_EXCLUSIVE),
    dataDir: env.AGENT_HARNESS_DIR || undefined,
    memory: {
      enabled: env.AGENT_HARNESS_MEMORY === undefined ? true : on(env.AGENT_HARNESS_MEMORY),
      backend: env.AGENT_MEMORY_BACKEND === 'hybrid' ? 'hybrid' : 'local',
      graphitiUrl: env.AGENT_MEMORY_GRAPHITI_URL || 'http://127.0.0.1:8765',
      ...(tokenEnv && /^[A-Za-z_][A-Za-z0-9_]*$/.test(tokenEnv) ? { graphitiTokenEnv: tokenEnv } : {}),
    },
    exposeMemoryTools: on(env.AGENT_HARNESS_MEMORY_TOOLS),
  };
}

/** Structural subset of agent-mc-world `MinecraftClientOptions`. */
export interface HarnessClientOptionsLike {
  cfg: { username: string };
  dataDir: string;
  /** Observers of the client (structural; the harness appends its own `MemoryEventObserver`). */
  eventObservers?: readonly unknown[];
  extraTools?: readonly unknown[];
  bodyGate?: { key: object; expose: (toolName: string) => boolean };
}

export interface AgentHarnessIntegration {
  harness: HarnessRuntime;
  memory: MinecraftMemoryIntegration | null;
  tools: HarnessToolDef[];
  /** Call after constructing MinecraftAgentClient: binds it to the unified Mineflayer body adapter (drives it only with config.execute). */
  attachClient(client: MineflayerClientLike): void;
  /** The unified (safety-guarded) body the harness uses. */
  body: GuardedBody;
  /** True when direct body tools are hidden from hosts (bodyGate installed). */
  exclusive: boolean;
  close(): Promise<void>;
}

/**
 * Opt-in wiring of the harness (and its memory) into MinecraftAgentClient options.
 * Disabled → returns the very same options object and null; nothing is created, nothing changes.
 */
export function withAgentHarness<T extends HarnessClientOptionsLike>(clientOptions: T, config: AgentHarnessConfig = harnessConfigFromEnv(),
  extra: Partial<Omit<HarnessRuntimeOptions, 'self' | 'memory'>> & Pick<BodyAdapterOptions, 'hearing'>
    & { memoryDataDir?: string; safety?: SafetyOptions; serverId?: string } = {}):
  { options: T; integration: AgentHarnessIntegration | null } {
  if (!config.enabled) return { options: clientOptions, integration: null };
  if (config.exclusive && !config.execute) throw new Error('AGENT_HARNESS_EXCLUSIVE requires AGENT_HARNESS_EXECUTE=1 (otherwise nothing could drive the body)');
  const dir = config.dataDir ?? join(clientOptions.dataDir, 'agent-harness');
  const self = clientOptions.cfg.username;
  const memory = config.memory.enabled ? createMinecraftMemory({ self, onWarning: extra.log,
    memory: new AgentMemory({ dataDir: extra.memoryDataDir ?? join(dir, 'memory'), backend: config.memory.backend, onWarning: extra.log,
      ...(config.memory.backend === 'hybrid' ? { graphiti: { url: config.memory.graphitiUrl, tokenEnv: config.memory.graphitiTokenEnv } } : {}) }) }) : null;
  const { hearing, ...runtime } = extra;
  const harness = new HarnessRuntime({ ...runtime, self, memory, dataDir: extra.dataDir ?? dir });
  const tools = createHarnessTools(harness);
  const hostTools = [...tools, ...(config.exposeMemoryTools && memory ? memory.tools : [])];
  const exposed = new Set(hostTools.map(t => t.name));
  const bodyKey = config.exclusive ? Object.freeze({ owner: 'agent-mc-harness' }) : undefined;
  // Unified body: the client's events reach the harness through the adapter (single path), actions through bodyAdapterPort.
  const adapter = new MineflayerBodyAdapter({ username: self, bodyKey, serverId: extra.serverId, hearing });
  const body = guardBody(adapter, extra.safety);
  harness.attachBody(body, { execute: false });
  const options = { ...clientOptions, eventObservers: [...(clientOptions.eventObservers ?? []), adapter.observer],
    extraTools: [...(clientOptions.extraTools ?? []), ...hostTools],
    ...(bodyKey ? { bodyGate: { key: bodyKey, expose: (name: string) => exposed.has(name) } } : {}) };
  return {
    options,
    integration: { harness, memory, tools, exclusive: !!bodyKey, body,
      attachClient(client) { adapter.attach(client); if (config.execute) harness.attachBody(body, { execute: true }); },
      close: () => harness.close() },
  };
}
