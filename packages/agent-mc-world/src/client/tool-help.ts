import { exactParameters, fullParameterSchemas, outlineError, registerOutline } from '../contracts/tool-parameters.ts';
import type { ToolDef, ToolOutcome, ToolSchema } from './contracts.ts';
import { mineflayerCallHelp } from './mineflayer-call.ts';
import { omitContextSchemaAnnotations, withSkillInputSignatures } from './schema-reading.ts';
import { rankHybridDocuments } from '../../core/unified-retrieval.ts';

/** Opt-in, bounded per-reader delivery. Never share between callers or sessions.
 * Leave complete schema reads, search, errors and the SDK's structural result untouched. */
export class ToolHelpWindow {
  private readonly seen = new Map<string, { text: string; at: number }>();
  private scope?: string;
  present(scope: string, args: Record<string, unknown>, outcome: ToolOutcome, now = Date.now()): ToolOutcome {
    if (this.scope !== scope) { this.seen.clear(); this.scope = scope; }
    if (!scope || outcome.failed || !outcome.text || typeof args.name !== 'string' ||
        args.full || args.query !== undefined || outcome.text.length > 8192) return outcome;
    const key = JSON.stringify([args.name, args.path ?? '']);
    const prior = this.seen.get(key);
    if (prior && prior.text === outcome.text && now >= prior.at && now - prior.at < 30000) {
      return { ...outcome, text: JSON.stringify({
        protocol: 'agent-mc-tool-help/v1', name: args.name, path: args.path ?? '', status: 'unchanged',
        next: '同一参数说明刚读过。直接调用目标工具，或指定更细的 path；需要完整约束时传 full:true。'
      }) };
    }
    this.seen.delete(key);
    if (this.seen.size >= 16) this.seen.delete(this.seen.keys().next().value!);
    this.seen.set(key, { text: outcome.text, at: now });
    return outcome;
  }
}

const TOOL_HELP_INLINE_CHARS = 3_000;

export const TOOL_HELP_TOOL = {
  name: 'mc_tool_help', tags: ['read'],
  helpFor: (args: Record<string, unknown>) => typeof args.name === 'string' ? args.name : null,
  description: 'Read the Minecraft tool catalogue or a parameter schema by JSON pointer. full:true returns the exact selected node in structured data if it is too large to show inline. For an action call mc_help {"skill":"use"} directly. Never combine name and query. For bot.* or mineflayer_* calls, name describes the native arguments and canonical tool. Read-only.',
  parameters: { type: 'object', additionalProperties: false, properties: {
    name: { type: 'string', minLength: 1 },
    path: { type: 'string', description: 'JSON pointer into the advertised input schema, e.g. /properties/steps/items. Empty means root. Use only returned child pointers.' },
    full: { type: 'boolean', description: 'Include the exact node in structured data when too large for text. Expand a smaller child path for inline details.' },
    query: { type: 'string', minLength: 1, maxLength: 200, description: 'Natural-language intent query (zh/en) to find matching Minecraft tools.' },
    limit: { type: 'integer', minimum: 1, maximum: 8, description: 'Max tools for query (default 5). An exact name selects at most one.' },
  } },
} satisfies Omit<ToolDef, 'handler'>;

type CatalogTool = ToolSchema & Partial<Pick<ToolDef, 'tags'>>;
class HelpInputError extends Error {}
const pointer = (base: string, key: string) => `${base}/${key.replaceAll('~', '~0').replaceAll('/', '~1')}`;
const container = (value: unknown): value is Record<string, unknown> | unknown[] => value !== null && typeof value === 'object';

// A field path can only stand for a field this schema actually advertises.
// Never reinterpret a real schema keyword, traverse prototypes or treat
// an instance index as an alternative in a homogeneous array schema.
function fieldPointer(schema: unknown, requested: string) {
  if (!requested.startsWith('/') || !container(schema) || Array.isArray(schema)) return requested;
  const field = requested.slice(1).split('/', 1)[0].replaceAll('~1','/').replaceAll('~0','~');
  if (Object.hasOwn(schema, field) || !Object.hasOwn(schema,'properties') ||
      !container(schema.properties) || Array.isArray(schema.properties) ||
      !Object.hasOwn(schema.properties,field)) return requested;
  return '/properties' + requested;
}

function schemaAt(schema: unknown, path: string): unknown {
  if (path === '') return schema;
  if (!path.startsWith('/') || /~(?![01])/u.test(path)) throw new HelpInputError('path must be a JSON pointer returned by this tool');
  let value = schema;
  for (const encoded of path.slice(1).split('/')) {
    const key = encoded.replaceAll('~1', '/').replaceAll('~0', '~');
    if (!container(value) || !Object.hasOwn(value, key)
      || Array.isArray(value) && !/^(?:0|[1-9]\d*)$/.test(key))
      throw new HelpInputError(`No schema node at ${path}; expand a returned child path first`
        + (/^\/properties\/steps\/items\/\d+(?:\/|$)/.test(path)
          ? '. All steps share /properties/steps/items. Use its returned child pointers, not instance indices.' : ''));
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

function summarize(value: unknown, path: string) {
  if (!container(value)) return { value, complete: true, children: [] };
  const scalars: Record<string, unknown> = {};
  const children: { path: string; kind: string; keys: string[]; omittedKeys: number }[] = [];
  for (const [key, child] of Object.entries(value)) {
    if (!container(child) || Array.isArray(child) && child.every(item => !container(item))) {
      scalars[key] = child;
      continue;
    }
    const keys = Object.keys(child);
    children.push({ path: pointer(path, key), kind: Array.isArray(child) ? 'array' : 'object',
      keys: keys.slice(0, 32), omittedKeys: Math.max(0, keys.length - 32) });
  }
  return { scalarFields: scalars, complete: children.length === 0, children };
}

function boundedSchemaSummary(node: unknown, path: string) {
  const summary = summarize(node, path);
  if ('value' in summary) {
    return { valueExcerpt: String(summary.value).slice(0, 500), complete: false };
  }
  const children = summary.children.slice(0, 6).map(child => ({
    ...child, keys: child.keys.slice(0, 8), omittedKeys: child.omittedKeys + Math.max(0, child.keys.length - 8),
  }));
  const fields = Object.entries(summary.scalarFields);
  const scalarFields = Object.fromEntries(fields.filter(entry => JSON.stringify(entry).length <= 180).slice(0, 8));
  return {
    scalarFields, childValuePaths: fields.filter(([key]) => !Object.hasOwn(scalarFields, key))
      .slice(0, 6).map(([key]) => pointer(path, key)),
    complete: false, children, omittedChildren: summary.children.length - children.length,
  };
}

/** Uses effective definitions, never a second handwritten schema or host registry. */
export function readToolHelp(tools: readonly CatalogTool[], args: Record<string, unknown>): ToolOutcome {
  const protocol = 'agent-mc-tool-help/v1';
  try {
    if (Object.keys(args).some(key => !['name', 'path', 'full', 'query', 'limit'].includes(key))) {
      const manual = (args.skill !== undefined || args.skills !== undefined)
        && tools.find(t => /^(?:my)?mc_help$/.test(t.name));
      throw new HelpInputError('Only name, path, full, query and limit are accepted'
        + (manual ? '. Read an action directly with ' + manual.name + ' {"skill":"use"} or {"skills":["eat","take"]}' : ''));
    }
    const limit = args.limit === undefined ? 5 : args.limit;
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 8)
      throw new HelpInputError('limit must be an integer 1..8');
    if (args.query !== undefined) {
      if (args.name !== undefined || args.path !== undefined || args.full !== undefined) {
        throw new HelpInputError('query cannot be combined with name, path or full. Use query alone to find tools; name alone to read a known schema.');
      }
      if (typeof args.query !== 'string' || !args.query.trim() || args.query.length > 200) {
        throw new HelpInputError('query must be 1..200 non-whitespace characters');
      }
      const ranked = rankHybridDocuments(
        tools.map(tool => ({ id: tool.name, title: tool.name, text: tool.description, tags: tool.tags ?? [], tool })),
        args.query,
        { limit, exactBoost: (doc, q) => (doc.id.toLowerCase() === q ? 10 : 0) },
      );
      return {
        text: JSON.stringify({
          protocol,
          query: args.query.trim(),
          total: ranked.length,
          tools: ranked.map(({ doc, score }) => ({
            name: doc.tool.name,
            descriptionExcerpt: doc.tool.description.slice(0, 180),
            tags: doc.tool.tags ?? [],
            score: Number(score.toFixed(4)),
          })),
        }),
      };
    }
    // An exact name already selects at most one record. Respect a valid
    // upper bound without losing the spelling diagnostic on an unknown name.
    if (args.limit !== undefined && args.name === undefined) throw new HelpInputError('limit requires query or name');
    if (args.name === undefined) {
      if (args.path !== undefined || args.full !== undefined) throw new HelpInputError('name is required with path/full');
      return { text: JSON.stringify({ protocol, tools: tools.map(tool => ({ name: tool.name,
        descriptionExcerpt: tool.description.slice(0, 160), tags: tool.tags ?? [] })) }) };
    }
    if (typeof args.name !== 'string' || !args.name) throw new HelpInputError('name must be an advertised tool name');
    if (args.path !== undefined && typeof args.path !== 'string') throw new HelpInputError('path must be a JSON pointer string');
    if (args.full !== undefined && typeof args.full !== 'boolean') throw new HelpInputError('full must be boolean');
    const prefix=tools.find(t=>t.name.endsWith('_script'))?.name.slice(0,-7) ?? tools.find(t=>t.name.endsWith('_bag'))?.name.slice(0,-4);
    const alias=prefix ? mineflayerCallHelp(args.name,prefix) : undefined;
    const tool = tools.find(tool => tool.name === (alias?.canonicalTool ?? args.name));
    if (!tool) {
      // Correct a pluralization typo using only this reader's current tools.
      // Never substitute the suggested call or enumerate a hidden catalogue.
      const name = args.name;
      const similar = tools.filter(t => t.name === name + 's' || name === t.name + 's');
      const suggestion = similar.length === 1 ? {name:similar[0].name} : undefined;
      return {failed:true, data:{status:'invalid_arguments',code:'invalid_tool_name',executed:false},
        text:JSON.stringify({protocol, error:`Unknown Minecraft tool ${name.slice(0,96)}; omit name for the actual catalogue`,
          ...(suggestion ? {suggestedHelp:suggestion} : {}), executed:false})};
    }
    const requested = args.path as string ?? '';
    const parameters = exactParameters(tool.parameters);
    const path = fieldPointer(parameters, requested);
    const node = schemaAt(parameters, path);
    const identity = { protocol, name: tool.name, path, ...(requested !== path ? {requestedPath:requested} : {}) };
    const selected = { ...identity, ...(alias ? { alias } : {}), ...(path === '' ? { description: tool.description } : {}), tags: tool.tags ?? [],
      ...(args.full ? { schema: node, complete: true } : { schemaSummary: summarize(node, path) }) };
    const text = JSON.stringify(selected);
    if (text.length <= TOOL_HELP_INLINE_CHARS) return { text };
    const skillTool = prefix && tools.find(tool => tool.name === prefix + '_help')?.name;
    const guidance = skillTool && (tool.name === `${prefix}_do` || tool.name === `${prefix}_scout`)
      ? `For one action, use ${skillTool} with its skill name. For schema constraints, read a narrower child path.`
      : 'Read a narrower child path for exact inline constraints.';
    const page = { ...identity, ...(alias ? { alias } : {}), complete: false, guidance, ...(args.full ? { exactSchema: 'data.schema' } : {}) };
    const preview = JSON.stringify({ ...page, schemaSummary: boundedSchemaSummary(node, path) });
    const pageText = JSON.stringify(page);
    return { text: preview.length <= TOOL_HELP_INLINE_CHARS ? preview
      : pageText.length <= TOOL_HELP_INLINE_CHARS ? pageText : JSON.stringify({ protocol, complete: false, guidance }),
      ...(args.full ? { data: selected } : {}) };
  } catch (error) {
    return { text: JSON.stringify({ protocol, error: String(error), executed: false }), failed: true,
      ...(error instanceof HelpInputError ? {data:{status:'invalid_arguments',code:'invalid_tool_help',executed:false}} : {}) };
  }
}

export function createToolHelpTool(catalogue: () => readonly CatalogTool[], name = TOOL_HELP_TOOL.name): ToolDef {
  return { ...TOOL_HELP_TOOL, name, handler: async (args, ctx) => {
    ctx.signal?.throwIfAborted(); return readToolHelp(catalogue(), args);
  } };
}

export interface ToolHelpOptions {
  /** Keep every parameter constraint; move prose annotations to the exact on-demand schema. */
  parameterDescriptions?: 'inline' | 'on-demand';
  /** Explicit mounted names only. Keep native dispatch and validate the complete schema. */
  deferParametersFor?: readonly string[];
}

function withoutParameterDescriptions(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutParameterDescriptions);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).flatMap(([key, child]) => {
    if (key === 'description' && typeof child === 'string') return [];
    // These values are application data, including objects with a field named description.
    return [[key, ['const', 'enum', 'default', 'examples'].includes(key) ? child : withoutParameterDescriptions(child)]];
  }));
}

/** Goal hints for hosts projecting the current SDK's compact tool menu.
 * Preserve one complete example per evidence family when nested step
 * parameters are deferred. Exact help and dispatch validation stay native. */
export const GOAL_PLAN_OUTLINE = "{} lists slots. 顶层无 status/action。One op. {\"add\":{\"text\":\"备粮\",\"plan\":[{\"do\":\"备面包\",\"verify\":{\"source\":\"inventory\",\"item\":\"bread\",\"count\":\">=3\"}}]}} 或 {\"add\":{\"text\":\"交货\",\"plan\":[{\"do\":\"交货\",\"judgment\":\"核对收货回执\"}]}}。verify 用对象，另有 {\"source\":\"block\",\"at\":[1,64,2],\"is\":\"chest\"} 或 {\"source\":\"position\",\"dimension\":\"minecraft:overworld\",\"region\":[[1,64,2],[3,66,4]]}。inventory 不含穿戴和副手。装备按 mc_bag 槽名，如 {\"source\":\"equipment\",\"slot\":\"head\",\"item\":\"iron_helmet\"}。verify 自动核验，verify.source=status 限自身。事件、交付、命令、任务状态和 mc_map 登记用步骤内 judgment。revise:{slot,expectedRevision,text,plan,reason?}，reason 写在 revise 内。milestone:{slot,step,judgment} 仅判断步，序号从 1 起。evidenceId 仅本步地标的16位小写十六进制编号，平时省略。block:{slot,reason,step?}，暂缓用 pause:slot，恢复 resume:slot，验收后 done:slot。永久撤销才用 drop:{slot,expectedRevision,reason}。新场次核实后同槽 revise 带 target、restartAttempt:true、新 plan，重置进度。";

// Only the advertised copy changes. Keep field names, simple bounds and required
// keys visible. A host must still validate against the original before dispatch.
export function parameterOutline(name: string, description: string, schema: Record<string, unknown>, help: string) {
  if (schema.$async || schema.type !== 'object' || !schema.properties || typeof schema.properties !== 'object') return;
  const fields = Object.entries(schema.properties).map(([key, value]) => {
    if (!value || typeof value !== 'object') return [key, value];
    const field = value as Record<string, unknown>;
    // Keep the compact read selector visible. Losing its required key leads
    // callers to put key alongside inspect and to overrun the cell budget.
    if ((name === 'mc_blueprint' || name === 'mymc_blueprint') && key === 'inspect'
        && field.type === 'object' && field.properties) {
      return [key, withoutParameterDescriptions(field)];
    }
    const short = Object.fromEntries(Object.entries(field).filter(([k]) =>
      ['type', 'enum', 'const', 'minimum', 'maximum', 'minItems', 'maxItems', 'minLength', 'maxLength'].includes(k)));
    if (short.type === 'array') short.items = {};
    return [key, short];
  });
  const parameters = { type: 'object', properties: Object.fromEntries(fields),
    ...(Array.isArray(schema.required) ? { required: schema.required } : {}),
    ...(schema.additionalProperties === false && !schema.patternProperties ? { additionalProperties: false } : {}) };
  const hint = ' Nested constraints and examples: ' + help + ' ' + JSON.stringify({ name }) + '.';
  if (JSON.stringify(parameters).length + hint.length >= JSON.stringify(schema).length) return;
  return { description: description + hint, parameters };
}

/** For hosts that own dispatch and help. Advertise the returned schema only
 * while retaining exact help. Call validate before any side effect and return
 * its rejection if present. Undefined projection means keep the original. */
export function deferToolParameters(tool: ToolSchema, helpName = TOOL_HELP_TOOL.name) {
  if (!helpName || tool.name === helpName) return;
  const original = exactParameters(tool.parameters);
  const outline = parameterOutline(tool.name, tool.description, original, helpName);
  if (!outline) return;
  registerOutline(outline.parameters, original);
  const target = { name: tool.name, parameters: outline.parameters };
  return { ...outline, validate: (args: unknown) => outlineError(target, args) };
}

/** Rebuild after a host renames/mounts tools, so advertised names stay callable. */
export function withToolHelp(tools: readonly ToolDef[], name = TOOL_HELP_TOOL.name, options: ToolHelpOptions = {}): ToolDef[] {
  const result = tools.filter(tool => tool.name !== name);
  result.push(createToolHelpTool(() => result, name));
  const deferred = new Set(options.deferParametersFor);
  return result.map(tool => {
    if (tool.name === name) return tool;
    const original = exactParameters(tool.parameters);
    const outline = deferred.has(tool.name) && deferToolParameters(tool, name);
    if (outline) {
      const { validate, ...advertised } = outline;
      return { ...tool, ...advertised, handler: async (args, ctx) => {
        ctx.signal?.throwIfAborted();
        return validate(args) ?? tool.handler(args, ctx);
      } };
    }
    if (options.parameterDescriptions !== 'on-demand') return tool;
    const parameters = omitContextSchemaAnnotations(withoutParameterDescriptions(original)) as ToolDef['parameters'];
    fullParameterSchemas.set(parameters, original);
    return { ...tool,
      description: `${tool.description}\nParameter notes: ${name} {"name":${JSON.stringify(tool.name)}}.`, parameters };
  });
}

/** Keep input field relationships after prose compaction, including deferred full schemas. */
export function preserveToolInputSignatures(source: Record<string, unknown>, projected: Record<string, unknown>): Record<string, unknown> {
  return withSkillInputSignatures(exactParameters(source), projected) as Record<string, unknown>;
}

/** Map callable recovery identities at a host mount boundary, without editing action arguments. */
export function mapToolRecovery(
  outcome: ToolOutcome,
  mapName: (name: string) => string,
  mapText: (text: string) => string = text => text,
): ToolOutcome {
  const record = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);
  const safe = outcome.data?.next_safe_read;
  const mapped = record(safe) && typeof safe.tool === 'string'
    ? { ...outcome, data: { ...outcome.data, next_safe_read: { ...safe, tool: mapName(safe.tool) } } } : outcome;
  const meta = outcome.meta, admission = record(meta) ? meta.admission : undefined;
  if (!record(admission) || !Array.isArray(admission.recovery)) return mapped;
  const recovery = admission.recovery.map(value => {
    if (!record(value) || typeof value.tool !== 'string') return value;
    const args = value.arguments;
    // name identifies a tool only in the tool-help selector. In an ordinary
    // recovery it may be a real player or object name and must stay untouched.
    const mappedArgs = value.tool === TOOL_HELP_TOOL.name && record(args) && typeof args.name === 'string'
      ? { ...args, name: mapName(args.name) } : args;
    return { ...value, tool: mapName(value.tool),
      ...(mappedArgs === undefined ? {} : { arguments: mappedArgs }),
      ...(typeof value.text === 'string' ? { text: mapText(value.text) } : {}) };
  });
  return { ...mapped, meta: { ...meta, admission: { ...admission, recovery } } };
}
