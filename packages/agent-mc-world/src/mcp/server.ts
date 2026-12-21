import { Ajv } from 'ajv';
import { resolveMineflayerCall } from '../client/mineflayer-call.ts';
import { compactToolSchema, type CompactCatalogOptions } from '../client/context-budget.ts';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListResourcesRequestSchema, ListToolsRequestSchema, ReadResourceRequestSchema,
  type CallToolResult, type Tool } from '@modelcontextprotocol/sdk/types.js';
import type { BlobRef, ToolOutcome } from '../client/contracts.ts';
import type { MinecraftAgentClient } from '../client/runtime.ts';
import type { MinecraftTaskOptions } from '../client/task-agent.ts';
import { createMinecraftTaskAgentTool, MinecraftTaskWorker } from '../client/task-worker.ts';
import { nullLogger } from '../../core/support/runtime.mjs';
import { traceSchema } from '../client/metrics.ts';
import { randomUUID } from 'node:crypto';
import { PROTOCOL, requireProtocol, type ArchiveQuery } from '../contracts/protocol.ts';
import { exactParameters } from '../contracts/tool-parameters.ts';
import { parameterOutline, readToolHelp } from '../client/tool-help.ts';
import { EventCursorError } from '../client/journal.ts';
import { invalidToolArguments, scalarPausePair } from '../contracts/tool-diagnostics.ts';
import { RequestOutcomeUnknownError } from '../client/request-ledger.ts';
import {textPageMeta,TextPageRangeError} from '../client/text-pages.ts';
import { CALL_CAPABILITY_SCHEMA } from '../contracts/call-capability.ts';
import { WORK_EVIDENCE_SCHEMA } from '../contracts/work-evidence.ts';
import { workEvidenceProperties } from '../contracts/work-evidence-schema.ts';
import { SPATIAL_QUERY_MUTUAL_EXCLUSION_RULES, SPATIAL_RAY_MCP_RULE } from '../../core/spatial-query-schema.ts';

const protocolSpec: Tool = {
  name: 'mc_protocol', description: 'Versioned host protocol: explicitly begin/end a real decision turn, cancel a request, query execution state, replace current facts, read original archives, or budget request context. inspect_call classifies exact tool arguments without executing; resolve_work matches scoped work occurrences and revisions without adopting completion. Tool RPC completion does not end a turn. Execution completion does not complete your goal.',
   inputSchema: { type: 'object', properties: {
    protocol: { type: 'string', const: PROTOCOL },
    action: { enum: ['begin_turn', 'end_turn', 'ack_barrier', 'cancel', 'task', 'request', 'facts', 'archive', 'archive_runs', 'prepare_context', 'inspect_call', 'resolve_work', 'report_review', 'execution_wait'] },
    ...workEvidenceProperties,
    tool: { type: 'string', minLength: 1, maxLength: 256 }, arguments: { type: 'object' },
    references: { type: 'array', maxItems: 64, items: { type: 'object', additionalProperties: false,
      required: ['scope','subject','instance','revision'], properties: {
        scope: { type: 'object', additionalProperties: false, required: ['realm','account','agent'], properties: {
          realm: {type:'string',minLength:1,maxLength:200}, account: {type:'string',minLength:1,maxLength:200}, agent: {type:'string',minLength:1,maxLength:200} } },
        subject: {type:'string',minLength:1,maxLength:200}, instance: {type:'string',minLength:1,maxLength:200}, revision: {type:'integer',minimum:0},
      } } },
    id: { type: 'string', minLength: 1, maxLength: 256 }, kind: { enum: ['task', 'method', 'observation'] },
    run: { type: 'string' }, after: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1, maximum: 256 },
    type: { type: 'string' }, keyword: { type: 'string' }, history: { type: 'string' },
    contextTokens: { type: 'integer', minimum: 1 }, reservedOutputTokens: { type: 'integer', minimum: 0 },
   }, required: ['protocol', 'action'], additionalProperties: false,
     allOf: [{ if: { required:['action'], properties: { action: { enum: ['begin_turn','end_turn','ack_barrier','cancel','task','request'] } } }, then: { required: ['id'] } },
       { if: { required:['action'], properties: { action: { const: 'task' } } }, then: { required: ['kind'] } },
       { if: { required:['action'], properties: { action: { const: 'inspect_call' } } }, then: { required: ['tool', 'arguments'] } },
       { if: { required:['action'], properties: { action: { const: 'resolve_work' } } }, then: { required: ['references'] } },
       { if: { required:['action'], properties: { action: { const: 'report_review' } } }, then: { required: ['reportRecord','review'] } },
       { if: { required:['action'], properties: { action: { const: 'execution_wait' } } }, then: { required: ['observations','waitOptions'] } }],
     examples: [{ protocol: PROTOCOL, action: 'facts' }] },
};

const connectionSpec: Tool = {
  name: 'mc_connection', description: 'Connect, inspect or disconnect this Agent\'s Minecraft runtime. '
    + 'Connecting starts the engine; check status lamps and actual game events for authentication and connection. '
    + 'Missing prebuilt vanilla materials automatically use a compatible picture. viewer-status reports actual and material versions plus optional exact-material guidance; viewer-retry refreshes only a compatible/failed picture without reconnecting the game. Compatible mode is usable, not a mandatory repair. Tool discovery does not connect. A disconnect stops this runtime\'s actions.',
  inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ['connect', 'status', 'disconnect', 'environment', 'viewer-status', 'viewer-retry'] } },
    required: ['action'], additionalProperties: false },
};
const eventsSpec: Tool = {
  name: 'mc_events', description: 'Read bounded Minecraft events after a cursor: chat, announcements, task completion, '
    + 'damage and observed state. Poll while an accepted action is running; acceptance alone is not completion. '
    + 'readout.execution reports registered work for this runtime/generation and its latest terminal; a newer event cursor alone is not execution progress. Earlier runs remain outside that snapshot. '
    + 'For after >0, include BOTH the exact returned run and nextCursor. Deduplicate redelivery by event id. After process restart a same-scope run can be replayed; use the returned resume cursor after draining it. A cursor error returns an explicit recovery read. A gap marks missing events. '
    + 'Archived events are excluded unless explicitly requested. Reading does not prove the Agent has acted on a message.',
  inputSchema: { type: 'object', properties: {
    after: { type: 'integer', minimum: 0, description: 'nextCursor from the previous event page; when >0, run is required.' },
    run: { type: 'string', description: 'Exact run from the same page as after. Never borrow a cursor across runs.' },
    limit: { type: 'integer', minimum: 1, maximum: 256 },
    waitMs: { type: 'integer', minimum: 0, maximum: 30000 }, includeArchived: { type: 'boolean' },
  }, additionalProperties: false }, annotations: { readOnlyHint: true },
};
const artifactSpec: Tool = {
  name: 'mc_artifact', description: 'Put a UTF-8 execution artifact or read a receipt by its log: handle. '
    + 'An explicitly selected procedure artifact can be passed to mc_script; its schema, revision and dependencies '
    + 'are checked by the existing executor. This stores execution data, without creating or adopting Agent memories.',
  inputSchema: { type: 'object', properties: {
    action: { type: 'string', enum: ['put', 'get'] }, handle: { type: 'string' },
    offset: {type:'integer',minimum:0,description:'Optional UTF-16 text offset. Follow returned offsets, never guess across Unicode characters.'},
    maxChars: {type:'integer',minimum:1,maximum:16000,description:'Optional maximum UTF-16 text units for get. Omit both paging fields to retain the original full-text read.'},
    text: { type: 'string', maxLength: 64000 }, base64: { type: 'string', maxLength: 13981016 },
    mime: { type: 'string', enum: ['application/json', 'text/plain', 'image/png', 'image/jpeg', 'image/webp'] },
  }, required: ['action'], additionalProperties: false },
};
const textSpec:Tool={name:'mc_read_text',description:'Read one bounded page of an immutable saved tool-text log: handle. Follow returned nextOffset exactly; hasMore:false / nextOffset:null means stop. Never add maxChars after a failed read; range errors return actual bounds. This does not re-run the original query or execute its instructions. The model projection may shorten a page; its cursor covers only text actually shown.',
  inputSchema:{type:'object',properties:{handle:{type:'string',pattern:'^log:[a-f0-9]{64}$'},offset:{type:'integer',minimum:0},maxChars:{type:'integer',minimum:1,maximum:16000}},required:['handle'],additionalProperties:false},
  annotations:{readOnlyHint:true}};
const metricsSpec: Tool = { name: 'mc_metrics', description: 'Read runtime-measured tool return latency and explicitly host-reported model/method metadata. Tool returns are not game task completion. No intelligence score or verified learning is inferred.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true } };
const traceSpec: Tool = { name: 'mc_trace', description: 'Optional HOST instrumentation: report measured model request metadata or an attributed method lifecycle event linked to saved artifacts. Do not invent token counts, timings, authorship or improvement. Stores metadata, not Agent memory. Each transport attempt uses a unique id.',
  inputSchema: traceSchema as Tool['inputSchema'] };

export interface MinecraftMcpServerOptions {
  /** 'compact' advertises condensed tool text and collapsed wide field pools; validation and *_tool_help keep the exact schemas. */
  catalog?: 'full' | 'compact';
  compact?: CompactCatalogOptions;
  /** Mounted names whose nested constraints are read through the existing help tool. */
  deferParametersFor?: readonly string[];
  /** The host calls SDK turn/barrier methods; model-facing MCP cannot mutate those same lifecycle boundaries. Default: caller-owned standalone MCP. */
  turnOwnership?: 'caller' | 'host';
  /** Explicit model port for goal execution on this existing body. */
  taskAgent?: MinecraftTaskOptions;
}

const taskWorkers = new WeakMap<MinecraftAgentClient, MinecraftTaskWorker>();

export function createMinecraftMcpServer(runtime: MinecraftAgentClient, version: string, options: MinecraftMcpServerOptions = {}): Server {
  if (options.turnOwnership !== undefined && !['caller', 'host'].includes(options.turnOwnership))
    throw new Error('Invalid turnOwnership: expected caller or host');
  const prefix = runtime.toolPrefix;
  const translate = (text: string) => text.replaceAll('mc_', prefix + '_');
  const [connection, events, artifact, metrics, trace, protocol,textRead] = [connectionSpec, eventsSpec, artifactSpec, metricsSpec, traceSpec, protocolSpec,textSpec]
    .map(tool => ({ ...tool, name: translate(tool.name), description: translate(tool.description ?? '') }));
  const hostTurnActions = new Set(['begin_turn', 'end_turn', 'ack_barrier']);
  if (options.turnOwnership === 'host') {
    protocol.inputSchema = structuredClone(protocol.inputSchema);
    const actions = protocol.inputSchema.properties!.action as { enum: string[] };
    actions.enum = actions.enum.filter(action => !hostTurnActions.has(action));
    for (const rule of (protocol.inputSchema.allOf ?? []) as Array<{if?:{properties?:{action?:{enum?:string[]}}}}>) {
      const condition=rule.if?.properties?.action;
      if(condition?.enum)condition.enum=condition.enum.filter(action=>!hostTurnActions.has(action));
    }
    protocol.description = 'Read current facts, execution receipts, original archives or context budgets; inspect_call classifies exact arguments without execution, resolve_work matches work identities/revisions without adoption. Cancel an explicitly identified request. Decision turns and tool barriers are managed by the host through the SDK, not by this model-facing tool.';
  }
  let worker = options.taskAgent && taskWorkers.get(runtime);
  if (options.taskAgent && !worker) {
    worker = new MinecraftTaskWorker(runtime, { ...options.taskAgent,
      onEvent: event => { void runtime.publishTaskEvent(event).catch(() => {}); },
    });
    taskWorkers.set(runtime, worker);
  }
  const taskAgent = worker && createMinecraftTaskAgentTool(worker, {
    currentRun: () => runtime.journal.run, name: `${prefix}_task_agent`,
  });
  const server = new Server({ name: `minecraft-agent-${runtime.profile}`, version }, {
    capabilities: { tools: {}, resources: {} },
    instructions: translate('This server supplies Minecraft observation, execution and an optional game-only notebook (mc_memory action:help). You own goals, personal memory, reasoning and wakeups. '
      + 'Read mc_connection action:environment, connect explicitly, and consume mc_events while tasks execute. '
      + 'Use mc_help and the advertised provider tools for progressive operation discovery; only use mc_script if this body advertises it. '
      + 'Keep measured world facts and actual execution receipts separate from hypotheses and goal-success judgments.'),
  });
  const session = randomUUID();
  const tools: Tool[] = [connection, events, artifact, metrics, trace, protocol,textRead,
    ...(taskAgent ? [{ name: taskAgent.name, description: taskAgent.description, inputSchema: taskAgent.parameters as Tool['inputSchema'] }] : []),
    ...runtime.tools().map(tool => ({
    name: tool.name, description: tool.description, inputSchema: tool.parameters as Tool['inputSchema'],
    annotations: { readOnlyHint: tool.tags.includes('read') && !tool.tags.some(tag => ['write', 'act', 'speak'].includes(tag)) },
    _meta: { [PROTOCOL]: { tags: tool.tags, barrierAfter: tool.barrierAfter === true,
      endsTurn: tool.endsTurn === true, interruptible: tool.interruptible !== false,
      callCapabilities: { schema: CALL_CAPABILITY_SCHEMA, tool: protocol.name, action: 'inspect_call' } } },
  }))];
  protocol.description += ' report_review and execution_wait are pure inspections of caller-supplied reports/native receipts; they do not read server facts, prove model comprehension, schedule work or adopt completion.';
  protocol._meta = { [PROTOCOL]: {workEvidence:{schema:WORK_EVIDENCE_SCHEMA,tool:protocol.name,
    reportReviewAction:'report_review',executionWaitAction:'execution_wait',source:'caller-supplied'}} };
  const ajv = new Ajv({ strict: false, allErrors: true, validateFormats: false });
  const validators = new Map(tools.map(tool => [tool.name, ajv.compile(exactParameters(tool.inputSchema))]));
  const exactStepRays = ajv.compile({ properties: { steps: { items: SPATIAL_RAY_MCP_RULE } } });
  const spatialValidators = new Map([
    [`${prefix}_observe`, ajv.compile({ allOf: [...SPATIAL_QUERY_MUTUAL_EXCLUSION_RULES, SPATIAL_RAY_MCP_RULE] })],
    [`${prefix}_do`, exactStepRays],
    [`${prefix}_scout`, exactStepRays],
  ]);
  const helpName = `${prefix}_tool_help`;
  const deferred = new Set(options.deferParametersFor);
  const hasHelp = tools.some(tool => tool.name === helpName);
  const advertised: Tool[] = tools.map(tool => {
    const outline = hasHelp && tool.name !== helpName && deferred.has(tool.name)
      && parameterOutline(tool.name, tool.description ?? '', tool.inputSchema, helpName);
    if (outline) return { ...tool, description: outline.description, inputSchema: outline.parameters as Tool['inputSchema'] };
    if (options.catalog !== 'compact') return tool;
    const compact = compactToolSchema(tool, tool.inputSchema, { helpTool: helpName, ...options.compact });
    return { ...tool, description: compact.description, inputSchema: compact.schema as Tool['inputSchema'] };
  });

  const contents = (refs: readonly BlobRef[]): CallToolResult['content'] => refs.flatMap<CallToolResult['content'][number]>(ref => {
    const saved = runtime.journal.blob(ref.handle);
    if (saved && saved.mime.startsWith('image/')) return [{ type: 'image' as const,
      mimeType: saved.mime, data: Buffer.from(saved.bytes).toString('base64') }];
    return [{ type: 'resource_link' as const, uri: `${prefix}-artifact://${ref.handle.slice(4)}`,
      name: ref.name ?? ref.handle, mimeType: ref.mime, description: ref.fallbackText }];
  });
  // In-memory SDK transports do not perform a JSON wire roundtrip. Match the
  // real MCP boundary here, including omission of undefined optional fields;
  // strict hosts must receive the same JSON value on either transport.
  const outcome = (result: ToolOutcome): CallToolResult => JSON.parse(JSON.stringify({
    content: [{ type: 'text', text: result.text }, ...contents(runtime.journal.saveBlobs(result.blobs))],
    structuredContent: { ...result, protocol: PROTOCOL, text: result.text, failed: result.failed === true,
      endsTurn: result.endsTurn === true, control: result.control ?? null, execution: result.execution ?? null,
      events: result.events ?? [], blobs: runtime.journal.saveBlobs(result.blobs) },
    ...(result.failed && !['blocked','partial','unknown','noop'].includes(String(result.data?.status)) ? { isError: true } : {}),
  }));

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: advertised }));
  server.setRequestHandler(CallToolRequestSchema, async (request, extra): Promise<CallToolResult> => {
    let { name, arguments: args = {} } = request.params;
    let submittedRequestId: string | undefined;
    try {
      const mapped=resolveMineflayerCall(name,args,prefix);
      if(mapped){name=mapped.name;args=mapped.args;}
      args=scalarPausePair(name,args)??args;
      const validate = validators.get(name);
      if (!validate) throw new Error(`Unknown tool: ${name}`);
      if (options.turnOwnership === 'host' && name === protocol.name && args.protocol === PROTOCOL && hostTurnActions.has(String(args.action))) {
        const text = 'HOST_MANAGED_TURN: the host already opens/closes decision turns and acknowledges barriers. '
          + 'No lifecycle call or game action was submitted. Do not invent another turn id or retry begin_turn/end_turn/ack_barrier. '
          + 'Read facts or execution receipts with the advertised protocol actions, or choose an advertised game tool. The host retains the current turn.';
        return outcome({ text, failed: true, data: { code: 'HOST_MANAGED_TURN', action: args.action,
          lifecycleSubmitted: false, gameActionSubmitted: false, retryable: false } });
      }
       const spatial = spatialValidators.get(name);
       const errors = !validate(args) ? validate.errors : spatial && !spatial(args) ? spatial.errors : undefined;
       if (errors) {
         const schema = tools.find(t => t.name === name)!.inputSchema;
         const data = invalidToolArguments(name, errors, schema, ajv.errorsText(errors), args);
         return outcome({ text: JSON.stringify(data), data, failed: true });
       }
      if (extra.signal.aborted) throw new Error('Request cancelled before submission.');
      if (taskAgent && name === taskAgent.name) {
        const metadata = request.params._meta?.[PROTOCOL] as import('../contracts/protocol.ts').CallOptions | undefined;
        const result = await taskAgent.handler(args, {
          role: 'mcp', log: nullLogger(), signal: extra.signal, callId: metadata?.requestId ?? randomUUID(),
        });
        return outcome(typeof result === 'string' ? { text: result } : result);
      }
      if (name === `${prefix}_tool_help`) {const read=readToolHelp(tools.map(tool => ({
        name: tool.name, description: tool.description ?? '', parameters: tool.inputSchema,
      })), args);if(!read.failed&&args.name===`${prefix}_do`)runtime.noteMotionInspection();return outcome(read);}
      if (name === protocol.name) {
        requireProtocol(String(args.protocol));
        const id = () => { if (typeof args.id !== 'string' || !args.id) throw new Error('id is required'); return args.id; };
        let result: unknown;
        switch (args.action) {
          case 'begin_turn': result = runtime.beginTurn(id()); break;
          case 'end_turn': result = await runtime.endTurn(id()); break;
          case 'ack_barrier': runtime.acknowledgeBarrier(id()); result = { acknowledged: true }; break;
          case 'cancel': result = runtime.cancel(id()); break;
          case 'request': result = runtime.request(id()); break;
          case 'task': {
            if (!['task', 'method', 'observation'].includes(String(args.kind))) throw new Error('kind is required');
            result = runtime.task(args.kind as 'task' | 'method' | 'observation', id()); break;
          }
          case 'facts': await runtime.refreshFacts(extra.signal); result = runtime.currentFacts(); break;
          case 'inspect_call': result = runtime.inspectCall(String(args.tool), args.arguments); break;
          case 'resolve_work': result = runtime.resolveWork(args.references as import('../contracts/work-state.ts').WorkReference[]); break;
          case 'report_review': result = runtime.inspectReportReview(
            args.reportRecord as import('../contracts/work-evidence.ts').ReportRecord,
            args.review as import('../contracts/work-evidence.ts').ReviewProposal); break;
          case 'execution_wait': result = runtime.selectExecutionWait(
            args.observations as import('../contracts/work-evidence.ts').ExecutionObservation[],
            args.waitOptions as {world:string;after:number;settled?:import('../contracts/work-evidence.ts').ExecutionWait[]}); break;
          case 'archive_runs': result = runtime.journal.archiveRuns(); break;
          case 'archive': result = await runtime.journal.archive(args as ArchiveQuery); break;
          case 'prepare_context': result = await runtime.prepareContext({ contextTokens: Number(args.contextTokens),
            reservedOutputTokens: Number(args.reservedOutputTokens) }, String(args.history ?? ''), undefined,
            tools.map(tool => ({ name: tool.name, description: tool.description ?? '', parameters: tool.inputSchema }))); break;
        }
        const readOnly=['task','request','facts','archive','archive_runs','prepare_context','inspect_call','resolve_work','report_review','execution_wait'].includes(String(args.action));
        return outcome({ text: JSON.stringify(result),...(readOnly?{meta:{readAccess:{protocol:'agent-mc-read-access/v1',readOnly:true}}}:{}) });
      }
      if (name === metrics.name) return outcome({ text: JSON.stringify(runtime.metrics.snapshot(runtime.status().phase)) });
      if (name === trace.name) {
        runtime.metrics.report(args);
        return outcome({ text: JSON.stringify({ recorded: true, source: 'host-reported', run: runtime.journal.run }) });
      }
      if (name === connection.name) {
        if (args.action === 'connect') await runtime.connect();
        else if (args.action === 'disconnect') await runtime.disconnect();
        else if (args.action === 'environment') return outcome({ text: await runtime.environment({ turnOwnership: options.turnOwnership }) });
        else if(args.action==='viewer-status'||args.action==='viewer-retry')return outcome({text:JSON.stringify(await runtime.viewerResources(args.action==='viewer-retry'?'retry':'status'))});
        return outcome({ text: JSON.stringify(runtime.status()) });
      }
      if (name === events.name) {
        const page=await runtime.events(args, extra.signal);
        if (page.events.length && !page.historical) runtime.noteCommandInspection();
        return outcome({ text:JSON.stringify(page),data:page,meta:{eventRead:page.readout} });
      }
      if(name===textRead.name){
        const page=runtime.readTextArtifact(String(args.handle),{offset:Number(args.offset??0),maxChars:Number(args.maxChars??1024)});
        if (page.returnedChars) runtime.noteCommandInspection();
        return outcome({text:page.text,data:{...page},meta:{textPage:textPageMeta(page),readAccess:{protocol:'agent-mc-read-access/v1',readOnly:true},
          readback:{protocol:'agent-mc-readback/v1',historical:true,resource:`text:${page.handle}:${page.offset}:${page.returnedChars}`,revision:page.handle.slice(4)}}});
      }
      if (name === artifact.name) {
        if (args.action === 'put') {
          const mime = String(args.mime ?? 'application/json');
          let bytes: Buffer;
          if (mime.startsWith('image/')) {
            if (args.text !== undefined || typeof args.base64 !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(args.base64)) throw new Error('Image put requires base64 only');
            bytes = Buffer.from(args.base64, 'base64');
            const { validatePhotoImage } = await import('../../core/photo-image.ts');
            validatePhotoImage({ bytes, mime });
          } else {
            if (typeof args.text !== 'string' || args.base64 !== undefined) throw new Error('Text put requires text only');
            bytes = Buffer.from(args.text);
          }
          const [ref] = runtime.journal.saveBlobs([{ bytes, mime,
            fallbackText: 'Agent-provided execution artifact; not evidence of successful execution.' }]);
          return outcome({ text: JSON.stringify(ref) });
        }
        if (typeof args.handle !== 'string') throw new Error('get requires handle.');
        const saved = runtime.journal.blob(args.handle);
        if (!saved) throw new Error('Execution artifact not found.');
        if (saved.mime === 'application/json' || saved.mime.startsWith('text/')) {
          if(args.offset!==undefined||args.maxChars!==undefined){const page=runtime.readTextArtifact(args.handle,{offset:args.offset as number|undefined,maxChars:args.maxChars as number|undefined});
            return outcome({text:page.text,data:{...page},meta:{textPage:textPageMeta(page),readAccess:{protocol:'agent-mc-read-access/v1',readOnly:true}}});}
          return outcome({ text: Buffer.from(saved.bytes).toString('utf8'),meta:{readAccess:{protocol:'agent-mc-read-access/v1',readOnly:true}} });
        }
        if(args.offset!==undefined||args.maxChars!==undefined)throw new Error('Only UTF-8 text artifacts support paging');
        return outcome({ text: args.handle, blobs: [{ handle: args.handle, fallbackText: 'Execution artifact' }] });
      }
      if (Object.keys(request.params._meta ?? {}).some(key => key.startsWith('agent-mc/') && key !== PROTOCOL)) throw new Error('Unsupported call protocol version');
      const metadata = request.params._meta?.[PROTOCOL] as import('../contracts/protocol.ts').CallOptions | undefined;
      if (metadata && (typeof metadata !== 'object' || (metadata.requestId !== undefined && typeof metadata.requestId !== 'string')
        || (metadata.turnId !== undefined && typeof metadata.turnId !== 'string'))) throw new Error('Invalid protocol call metadata');
       submittedRequestId = metadata?.requestId ?? `${session}:${extra.requestId}`;
       return outcome(await runtime.call(name, args, { requestId: submittedRequestId,
        turnId: metadata?.turnId, attribution:metadata?.attribution, signal: extra.signal }));
    } catch (error) {
      if(error instanceof TextPageRangeError)return outcome({text:error.message,failed:true,data:{...error.data},
        meta:{readAccess:{protocol:'agent-mc-read-access/v1',readOnly:true}}});
      const originalId = error instanceof RequestOutcomeUnknownError ? error.requestId : submittedRequestId;
      const original = originalId && originalId.length <= 256 ? runtime.request(originalId) : null;
      if (error instanceof RequestOutcomeUnknownError || original?.reason === 'execution_error' || original?.reason === 'request_cancelled') {
        const data = { status: 'unknown', reason: 'request_outcome_unknown', request_id: originalId,
          completed: null, remaining: null, retryable: false, retry_after: null,
          next_safe_read: { tool: protocol.name, arguments: { protocol: PROTOCOL, action: 'request', id: originalId } } };
        const result = outcome({ text: JSON.stringify(data), data });
        return original?.reason === 'request_cancelled' ? { ...result, isError: true } : result;
      }
      if (error instanceof EventCursorError) return outcome({ text: error.message, failed: true,
        meta: { eventCursor: { code: error.code, after: error.after, suppliedRun: error.suppliedRun ?? null,
          currentRun: error.currentRun, latestCursor: error.latestCursor },
          recovery: [{ tool: events.name, arguments: error.recovery }] } });
      return { isError: true, content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }] };
    }
  });

  server.setRequestHandler(ListResourcesRequestSchema, async () => ({ resources: [{
    uri: `${prefix}://environment`, name: 'Minecraft environment and tool guide index', mimeType: 'text/plain',
  }, { uri: `${prefix}://status`, name: 'Game runtime status', mimeType: 'application/json' },
  { uri: `${prefix}://metrics`, name: 'Harness metadata with source and coverage', mimeType: 'application/json' }] }));
  server.setRequestHandler(ReadResourceRequestSchema, async request => {
    const uri = request.params.uri;
    if (uri === `${prefix}://environment`) return { contents: [{ uri, mimeType: 'text/plain', text: await runtime.environment() }] };
    if (uri === `${prefix}://status`) return { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(runtime.status()) }] };
    if (uri === `${prefix}://metrics`) return { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(runtime.metrics.snapshot(runtime.status().phase)) }] };
    const match = new RegExp(`^${prefix}-artifact://([a-f0-9]{64})$`).exec(uri);
    const saved = match && runtime.journal.blob(`log:${match[1]}`);
    if (!saved) throw new Error('Resource unavailable.');
    return { contents: [{ uri, mimeType: saved.mime, blob: Buffer.from(saved.bytes).toString('base64') }] };
  });
  return server;
}

/** Existing integrations retain this public import. */
export const createMymcMcpServer = createMinecraftMcpServer;
