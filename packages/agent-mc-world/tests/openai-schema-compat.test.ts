import Ajv from 'ajv';
import Ajv2020 from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import { CONTEXT_SCHEMA_ANNOTATIONS, omitContextSchemaAnnotations } from '../src/client/schema-reading.ts';
import { compactToolSchema } from '../src/client/context-budget.ts';
import { TOOL_HELP_TOOL, withToolHelp } from '../src/client/tool-help.ts';
import { MINECRAFT_TOOL_DECLS } from '../core/world-declarations.ts';
import { MinecraftClientWorld } from '../src/client/world.ts';

function collectSchemaViolations(node: unknown, path = '$', skipAnnotationKeys = false): string[] {
  if (typeof node === 'boolean') return [`${path}: boolean subschema is not OpenAI-compatible`];
  if (!node || typeof node !== 'object' || Array.isArray(node)) return [];
  const obj = node as Record<string, unknown>;
  const errors: string[] = [];

  if ('$schema' in obj) errors.push(`${path}: nested $schema is forbidden`);
  if ('prefixItems' in obj) errors.push(`${path}: prefixItems is not supported in OpenAI-compatible schemas`);
  if ('if' in obj || 'then' in obj || 'else' in obj) errors.push(`${path}: if/then/else is not supported in OpenAI-compatible schemas`);
  if (Array.isArray(obj.type)) errors.push(`${path}: array-form type ${JSON.stringify(obj.type)} must use string or anyOf`);
  if (Array.isArray(obj.items)) errors.push(`${path}: tuple-array items is invalid in Draft-2020-12 and OpenAI schemas`);
  if (obj.type === 'array' && (!obj.items || typeof obj.items !== 'object' || Array.isArray(obj.items))) {
    errors.push(`${path}: type="array" must define an object items schema`);
  }

  for (const [key, value] of Object.entries(obj)) {
    if (skipAnnotationKeys && CONTEXT_SCHEMA_ANNOTATIONS.includes(key)) continue;
    if (!skipAnnotationKeys && CONTEXT_SCHEMA_ANNOTATIONS.includes(key)) {
      errors.push(`${path}.${key}: context annotation should be stripped before sending to providers`);
      continue;
    }
    if (['const', 'enum', 'default', 'examples'].includes(key)) continue;
    if (key === 'properties' && value && typeof value === 'object' && !Array.isArray(value)) {
      for (const [prop, child] of Object.entries(value as Record<string, unknown>)) {
        errors.push(...collectSchemaViolations(child, `${path}.properties.${prop}`, skipAnnotationKeys));
      }
      continue;
    }
    if ((key === 'anyOf' || key === 'oneOf' || key === 'allOf') && Array.isArray(value)) {
      value.forEach((branch, index) => {
        errors.push(...collectSchemaViolations(branch, `${path}.${key}[${index}]`, skipAnnotationKeys));
      });
      continue;
    }
    if (key === 'items' || key === 'additionalProperties') {
      if (typeof value === 'boolean') continue;
      errors.push(...collectSchemaViolations(value, `${path}.${key}`, skipAnnotationKeys));
    }
  }
  return errors;
}

describe('OpenAI / DashScope / JSON Schema 2020-12 tool schema compatibility', () => {
  const world = new MinecraftClientWorld({
    cfg: { host: '127.0.0.1', port: 25565, username: 'SchemaBot', auth: 'offline', local: { enabled: false } },
    botName: 'SchemaBot',
  });
  const worldTools = world.tools();
  const onDemandTools = withToolHelp(worldTools, TOOL_HELP_TOOL.name, { parameterDescriptions: 'on-demand' });

  it('compiles all raw and client tool schemas under both Draft-07 and Draft-2020-12 without structural incompatibilities', () => {
    const ajv7 = new Ajv({ strict: false });
    const ajv2020 = new Ajv2020({ strict: false });

    expect(worldTools.length).toBeGreaterThanOrEqual(MINECRAFT_TOOL_DECLS.length);

    for (const tool of worldTools) {
      expect(() => ajv7.compile(tool.parameters), `Draft-07 compile failed for ${tool.name}`).not.toThrow();
      expect(() => ajv2020.compile(tool.parameters), `Draft-2020-12 compile failed for ${tool.name}`).not.toThrow();
      expect(collectSchemaViolations(tool.parameters, tool.name, true)).toEqual([]);

      const stripped = omitContextSchemaAnnotations(tool.parameters);
      expect(() => ajv2020.compile(stripped as Record<string, unknown>), `Stripped Draft-2020-12 compile failed for ${tool.name}`).not.toThrow();
      expect(collectSchemaViolations(stripped, `${tool.name}(stripped)`, false)).toEqual([]);
    }
  });

  it('keeps on-demand tool-help and compacted schemas valid for OpenAI-compatible providers', () => {
    const ajv7 = new Ajv({ strict: false });
    const ajv2020 = new Ajv2020({ strict: false });

    for (const tool of onDemandTools) {
      expect(() => ajv7.compile(tool.parameters), `on-demand Draft-07 compile failed for ${tool.name}`).not.toThrow();
      expect(() => ajv2020.compile(tool.parameters), `on-demand Draft-2020-12 compile failed for ${tool.name}`).not.toThrow();
      expect(collectSchemaViolations(tool.parameters, `${tool.name}(on-demand)`, false)).toEqual([]);

      const compactedDefault = compactToolSchema(tool, tool.parameters);
      expect(() => ajv7.compile(compactedDefault.schema as Record<string, unknown>), `compact Draft-07 failed for ${tool.name}`).not.toThrow();
      expect(() => ajv2020.compile(compactedDefault.schema as Record<string, unknown>), `compact Draft-2020-12 failed for ${tool.name}`).not.toThrow();
      expect(collectSchemaViolations(compactedDefault.schema, `${tool.name}(compact)`, false)).toEqual([]);

      const compactedHosted = compactToolSchema(tool, tool.parameters, {
        parameterChars: 350, collapseProperties: Infinity, nestedCollapseProperties: Infinity,
      });
      expect(() => ajv2020.compile(compactedHosted.schema as Record<string, unknown>), `hosted compact Draft-2020-12 failed for ${tool.name}`).not.toThrow();
      expect(collectSchemaViolations(compactedHosted.schema, `${tool.name}(hosted)`, false)).toEqual([]);
    }
  });

  it('validates representative payloads for mc_do, mc_observe, mc_scout, mc_goal, and mc_memory under Draft-2020-12', () => {
    const ajv2020 = new Ajv2020({ strict: false });
    const byName = new Map(onDemandTools.map(t => [t.name, ajv2020.compile(t.parameters)]));

    expect(byName.get('mc_do')!({
      queue: 'now',
      steps: [
        { skill: 'goto', at: ['~', 64, '~5'] },
        { skill: 'observe', mode: 'rays', rays: [[0, 0, 24]] },
        { skill: 'craft', grid: [['oak_planks', null], ['oak_planks', null]] },
      ],
    })).toBe(true);
    expect(byName.get('mc_do')!({ steps: [{ skill: 'craft', grid: [[123]] }] })).toBe(false);

    expect(byName.get('mc_observe')!({ mode: 'rays', rays: [[0, 0, 24]] })).toBe(true);
    expect(byName.get('mc_observe')!({ mode: 'voxels', bounds: [-1, -1, -1, 1, 2, 1] })).toBe(true);
    expect(byName.get('mc_observe')!({ mode: 'rays', rays: [[0, 270, 24]] })).toBe(false);

    expect(byName.get('mc_scout')!({ steps: [{ skill: 'observe', mode: 'sites', sites: [[1, 64, 2]] }] })).toBe(true);

    // parseGoal rejects the legacy 'action' discriminator. Keep the wire contract aligned.
    expect(byName.get('mc_goal')!({ action: 'add', add: { text: 'Gather oak logs' } })).toBe(false);
    expect(byName.get('mc_goal')!({
      add: {
        text: 'Gather oak logs',
        plan: [
          { do: 'Cut trees', verify: { source: 'inventory', item: 'oak_log', count: '>=4' } },
          { do: 'Confirm', verify: null, judgment: 'Verified visually' },
        ],
      },
    })).toBe(true);

    expect(byName.get('mc_memory')!({
      action: 'remember', kind: 'note', summary: 'Base camp', content: 'Bed at [10,64,10]', expiresAt: null,
    })).toBe(true);
  });
});
