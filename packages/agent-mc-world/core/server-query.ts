import { createHash, randomUUID } from 'node:crypto';
import type { ToolDef, ToolOutcome } from './support/host-contract.ts';
import { readTextPage, TextPageRangeError } from '../src/client/text-pages.ts';

/** Server packages define a finite read-only protocol; callers cannot supply commands. */
export type ServerQueryDefinition = {
  id: string;
  description: string;
  /** Public argument contract for discovery; command() remains the dispatch authority. */
  argumentsSchema?: { type: 'array'; minItems: number; maxItems: number;
    items: { type: 'string'; pattern?: string; maxLength?: number; description?: string } };
  command(arguments_: readonly string[]): string | null;
  /** Reverse lookup for typed read commands. A pack may declare a final
   * formatting flag optional on input. Only command() can produce the wire
   * form. Set false on discovery aliases to avoid competing for one command. */
  commandRoute?: false | { optionalFormatFlag: string;
    /** Exact, argument-free, read-only spellings mapped to command([]). Never transmitted. */
    fixedReadAliases?: readonly string[] };
  /** Volatile previews (inventory, costs) cannot authorize even a second
   * preview from an old success. Identical pending reads, failed/unknown
   * receipts and explicit ID lookups still use the original record. */
  reuseSuccessful?: false;
  /** Opt-in bounded multi-message replies. Partial rows never settle a query. */
  maxReplyParts?: number;
  /** Optional deterministic view of a successful reply. Receives a detached
   * copy once, before any text pagination. The archive and SDK data stay native;
   * routing, outcome, truncation and proof fields are never taken from this view. */
  presentReply?(reply: Readonly<NonNullable<ServerQueryReceipt['reply']>>):
    { text: string; data?: unknown } | undefined;
  /** A custom display normally owns its text. Opt in to folding an exact
   * JSON echo after projection, or on a reply the projector leaves alone. */
  foldProjectedEcho?: boolean;
  matchReply(text: string, args: readonly string[], username: string, parts?: readonly unknown[]):
    { data?: unknown; ok?: boolean; partial?: boolean } | null;
};

/** Resolve only an unambiguous round trip through active, allowlisted query encoders.
 * Never derive permission from a path suffix or from model-authored metadata. */
export function exactServerRead(command: string, definitions: readonly ServerQueryDefinition[]):
  { query: string; arguments: string[] } | null {
  if (command.length > 256 || !/^\/[^\s]+(?: [^\s]+)*$/u.test(command) || /[\p{Cc}]/u.test(command)) return null;
  const words = command.split(' ');
  let match: { query: string; arguments: string[] } | null = null;
  for (const def of definitions) {
    if (def.commandRoute === false) continue;
    const flag = def.commandRoute?.optionalFormatFlag;
    if (flag !== undefined && !/^--[a-z][a-z0-9-]{0,31}$/.test(flag)) continue;
    const suffix = flag ? ' ' + flag : '';
    const explicit = !!flag && words.at(-1) === flag;
    const end = words.length - Number(explicit);
    const { minItems = 0, maxItems = 0 } = def.argumentsSchema ?? {};
    for (let n = minItems; n <= Math.min(maxItems, end - 1, 16); n++) {
      const args = words.slice(end - n, end);
      try {
        const wire = def.command(Object.freeze([...args]));
        if (!wire) continue;
        if (wire !== command && !(flag && !explicit && wire === command + suffix)) {
          // An alias cannot drop an argument, confirmation, preview or safety flag.
          if (n || minItems || maxItems || !def.commandRoute?.fixedReadAliases?.some(alias =>
            typeof alias === 'string' && /^\/[a-z0-9:_-]+(?: [a-z0-9_]+)+$/.test(alias)
              && alias + (explicit ? suffix : '') === command)) continue;
        }
      } catch { continue; }
      if (match) return null;
      match = { query: def.id, arguments: args };
    }
  }
  return match;
}

/** An offline index, never a server completion or permission grant. Use only
 * canonical zero-argument commands at token boundaries. Do not echo prefixes. */
export function matchingReadIds(prefix: string, definitions: readonly ServerQueryDefinition[]): string[] {
  if (!/^\/[a-z0-9:_-]+(?: [a-z0-9_-]+)* ?$/.test(prefix) || prefix.length > 128) return [];
  const key = prefix.trimEnd();
  const safe = (id:string) => /^[a-zA-Z0-9._-]{1,80}$/.test(id);
  const exact = exactServerRead(key, definitions);
  if (exact && safe(exact.query)) return [exact.query];
  const ids = new Set<string>();
  for (const def of definitions) {
    if (def.commandRoute === false || def.argumentsSchema?.minItems || !safe(def.id)) continue;
    try {
      const wire = def.command([]);
      if (wire?.startsWith(key + ' ') && exactServerRead(wire, definitions)?.query === def.id) ids.add(def.id);
      if (ids.size >= 5) break;
    } catch { /* a pack without a no-argument form cannot supply a hint */ }
  }
  return [...ids];
}

/** Keep mounted tools and offline discovery on the configured protocol's same facts. */
export function serverQueryTool(definitions: readonly ServerQueryDefinition[]): Omit<ToolDef, 'handler'> {
  if (!definitions.length) return SERVER_QUERY_TOOL;
  const groups = new Map<string, { ids: string[]; schema: Record<string, unknown> }>();
  const ids = new Set<string>();
  for (const definition of definitions) {
    // Dispatch selects the first registered definition of an ID as well.
    if (ids.has(definition.id)) continue;
    ids.add(definition.id);
    const declared = definition.argumentsSchema;
    const schema = declared ? { type: 'array', minItems: declared.minItems, maxItems: declared.maxItems,
      items: { type: 'string', ...(declared.items.pattern ? { pattern: declared.items.pattern } : {}),
        ...(declared.items.maxLength !== undefined ? { maxLength: declared.items.maxLength } : {}) } }
      : SERVER_QUERY_TOOL.parameters.properties.arguments;
    const key = JSON.stringify(schema);
    const group = groups.get(key);
    if (group) group.ids.push(definition.id);
    else groups.set(key, { ids: [definition.id], schema });
  }
  return { ...SERVER_QUERY_TOOL, parameters: { ...SERVER_QUERY_TOOL.parameters,
    properties: { ...SERVER_QUERY_TOOL.parameters.properties,
      query: { ...SERVER_QUERY_TOOL.parameters.properties.query,
        enum: [...ids] },
    },
    // Keep flat fields for decoders that ignore nested properties. The union
    // additionally binds each query to its declared arguments and separates
    // receipt reads from sends, including after catalogue compaction.
    anyOf: [
      { maxProperties: 0 },
      SERVER_QUERY_RECEIPT_TOOL.parameters,
      ...[...groups.values()].map(group => ({ type: 'object', additionalProperties: false,
        required: ['query', ...(Number(group.schema.minItems) > 0 ? ['arguments'] : [])],
        properties: { query: { type: 'string', enum: group.ids }, arguments: group.schema } })),
    ],
  } };
}

function queryContract({ id, description, argumentsSchema }: ServerQueryDefinition) {
  return { id, description: description.slice(0, 1024), ...(argumentsSchema ? { argumentsSchema } : {}) };
}

function queryArgumentFailure(message: string, definition: ServerQueryDefinition): ToolOutcome {
  const queryDefinition = queryContract(definition);
  const next_safe_read = { tool: 'mc_query', arguments: {} };
  return { text: message + '\n' + JSON.stringify({ queryDefinition, next_safe_read }), failed: true,
    data: { status:'invalid_arguments',code:'query_arguments',sent:false,goal_completed: false, queryDefinition, next_safe_read } };
}

export type ServerQueryContext = {
  generation: string;
  username: string;
  /** Last server-message arrival observed before sending; prevents queued old replies being reused. */
  afterSequence?: number;
  send(command: string): void;
};

export type ServerQueryReceipt = {
  requestId: string;
  query: string;
  arguments: string[];
  command: string;
  generation: string;
  username: string;
  afterSequence?: number;
  phase: 'sent' | 'replied' | 'timeout' | 'cancelled' | 'send_failed';
  sentAt: string;
  sentAtMs: number;
  endedAt?: string;
  requestNonce: false;
  goal_completed: false;
  outcomeUnknown: boolean;
  /** Incomplete observations are retained on timeout/cancel, never reported as a full list. */
  partialReply?: { parts: unknown[]; complete: false };
  reply?: { text: string; textTruncated: boolean; data?: unknown; dataTruncated?: boolean; ok?: boolean };
  reason?: string;
};

export const SERVER_QUERY_RECEIPT_TOOL = {
  name: 'mc_query_receipt',
  tags: ['read'],
  description: 'Read a previously returned server query receipt by exact requestId. For oversized results follow next_safe_read with the returned offset. Reads never send a command. Unknown IDs have unknown results.',
  parameters: { type: 'object', additionalProperties: false, required: ['requestId'],
    properties: { requestId: { type: 'string', minLength: 1, maxLength: 128 },
      offset: { type: 'integer', minimum: 0, description: 'Optional continuation offset from next_safe_read. Omit for the first page.' } } },
} satisfies Omit<ToolDef, 'handler'>;

const queryFields = {
  query: { type: 'string', minLength: 1, maxLength: 128 },
  arguments: { type: 'array', maxItems: 16, items: { type: 'string', maxLength: 256 } },
};

export const SERVER_QUERY_TOOL = {
  name: 'mc_query',
  tags: ['read'],
  description: '{} lists registered read-only queries and their argument contracts. '
    + '{query,arguments?:string[]} sends one; omit requestId. Read an existing result through mc_query_receipt. '
    + 'Required subject IDs must come from observed server data. No body slot or chat wait is used. '
    + 'A fast matched reply returns directly; otherwise sent means awaiting a reply, not completed. Only listed queries are supported. '
    + 'At most one query is pending; identical requests reuse its receipt and terminal receipts for five seconds. '
    + 'Timeout means the result is unknown; there is no automatic retry. Replies have no request nonce and are only correlated server feedback, '
    + 'not proof of a uniquely identified request or completion of a gameplay goal.',
  parameters: {
    type: 'object', properties: queryFields,
    // Close each variant separately. Old clients can still read with {requestId},
    // without advertising that field as an input to a new query.
    anyOf: [{ maxProperties: 0 }, SERVER_QUERY_RECEIPT_TOOL.parameters,
      { type: 'object', additionalProperties: false, required: ['query'], properties: queryFields }],
  },
} satisfies Omit<ToolDef, 'handler'>;

/** Full replies remain in the query receipt and event ledger. Broadcast only a source-bound
 * lookup notice to other readers; failures/incomplete reads keep their full diagnostics. */
export function serverQueryContextNotice(data: Record<string, unknown> | undefined, receiptTool = 'mc_query_receipt'): string | null {
  const reply=data?.reply as {ok?:boolean;dataTruncated?:boolean}|undefined;
  if(data?.phase!=='replied'||data.outcomeUnknown!==false||reply?.ok!==true||reply.dataTruncated)return null;
  const notice=JSON.stringify({source:'server-query-notice',requestId:data.requestId,query:data.query,
    arguments:data.arguments,phase:data.phase,observedAt:data.endedAt,requestNonce:false,goal_completed:false,
    next_safe_read:receiptRead(data.requestId, receiptTool),
    detail:'Full result belongs to the original query receipt. This notice is not current inventory or goal completion.'});
  return notice.length<=2000?notice:null;
}

const TIMEOUT_MS = 5000;
const REUSE_MS = 5000;
const HISTORY_LIMIT = 32;
const REPLY_LIMIT = 4096;
const DATA_LIMIT = 8192;
const MULTIPART_LIMIT = 65536;
const RECEIPT_TEXT_LIMIT = 7000;

// prismarine-chat truncates toString() at 4096 UTF-16 units. Only recover a
// machine reply *after* provenance checks. Never mine arbitrary metadata for
// text or pass a possibly valid-looking truncated prefix to a matcher.
export function structuredServerReply(component: unknown, rendered: string): string | null {
  const chunks: string[] = [];
  let remaining = MULTIPART_LIMIT, nodes = 512;
  function visit(value: unknown, depth: number): boolean {
    if (depth > 8 || --nodes < 0 || !value || typeof value !== 'object') return false;
    const node = value as Record<string, unknown>;
    const raw = (node.json ?? node) as Record<string, unknown>;
    // A literal NBT string goes through MessageBuilder.fromString(), which
    // initializes an empty "with" array even when there is no translation.
    if (typeof raw !== 'object' || !raw || node.unsigned || raw.unsigned
      || [node, raw].some(part => 'with' in part && (!Array.isArray(part.with) || part.with.length !== 0))
      || ['translate', 'selector', 'keybind', 'score', 'nbt', 'hoverEvent', 'clickEvent',
        'hover_event', 'click_event', 'insertion'].some(key => key in raw || key in node)
      || raw.obfuscated || node.obfuscated) return false;
    if (node.text !== undefined) {
      if (typeof node.text !== 'string' || (remaining -= node.text.length) < 0) return false;
      chunks.push(node.text);
    }
    if (node.extra === undefined) return node.text !== undefined;
    if (!Array.isArray(node.extra) || node.extra.length > nodes) return false;
    for (const child of node.extra) if (!visit(child, depth + 1)) return false;
    return true;
  }
  if (!visit(component, 0)) return null;
  const text = chunks.join('').replace(/§[0-9a-flnmokr]/g, '').replace(/\0/g, '');
  if (!text.startsWith(rendered)) return null;
  return text.trim();
}

type Record_ = {
  receipt: ServerQueryReceipt;
  presentation?: string;
  definition: ServerQueryDefinition;
  key: string;
  endedAtMs?: number;
  dispatching: boolean;
  parts: unknown[];
  partBytes: number;
  lastSequence?: number;
  synchronousReply?: NonNullable<ServerQueryReceipt['reply']>;
  timer?: ReturnType<typeof setTimeout>;
  waiters?: Set<() => void>;
};

const failure = (message: string): ToolOutcome => ({ text: message, failed: true, data: { goal_completed: false } });
const receiptRead = (requestId: unknown, tool = SERVER_QUERY_RECEIPT_TOOL.name, offset?: number) =>
  ({ tool, arguments: { requestId, ...(offset === undefined ? {} : { offset }) } });
const isReceiptRead = (keys: string[]) => keys.includes('requestId') && keys.every(key => key === 'requestId' || key === 'offset');
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** Fold only an exact wire echo, never a paraphrase or independent status.
 * The prefix is kept separately so the original line is reconstructible.
 * The model can still read every value in reply.data. */
function exactEchoView(reply: NonNullable<ServerQueryReceipt['reply']>) {
  if (reply.ok !== true || reply.textTruncated || (!object(reply.data) && !Array.isArray(reply.data))) return;
  const json = JSON.stringify(reply.data);
  if (json.length < 160 || !reply.text.endsWith(json)) return;
  const prefix = reply.text.slice(0, -json.length);
  if (prefix && !/^[A-Z][A-Z0-9_.:-]{0,63} $/.test(prefix)) return;
  return { ...reply, text: prefix + '[same JSON as reply.data]', textPrefix: prefix };
}

/** Freeze the model view once for all readers of this request. The callback
 * has no reference to the archive and cannot replace the receipt envelope. */
function presentation(record: Record_): string | undefined {
  const { receipt, definition } = record;
  const reply = receipt.reply;
  if (receipt.phase !== 'replied' || !reply || reply.ok === false || reply.dataTruncated) return;
  try {
    if (!definition.presentReply) {
      const projected = exactEchoView(reply);
      if (projected) return JSON.stringify({ ...receipt, reply: projected });
      return;
    }
    const view = definition.presentReply(JSON.parse(JSON.stringify(reply)));
    if (view !== undefined && typeof view?.text !== 'string') return;
    const projected = view ? { ...reply, text: view.text } : reply;
    if (view && reply.data !== undefined && view.data !== undefined) projected.data = view.data;
    // A pack can rename fields or remove private data. Compare only the
    // two halves of the final display, never fold against the raw archive.
    const folded = definition.foldProjectedEcho === true ? exactEchoView(projected) : undefined;
    if (!view && !folded) return;
    const json = JSON.stringify({ ...receipt, reply: folded ?? projected });
    if (Buffer.byteLength(json, 'utf8') <= MULTIPART_LIMIT) return json;
  } catch { /* Invalid presentation must never strand a waiter or hide a server response. */ }
}

/** Page only the model's text. The SDK result and archived terminal retain the original data. */
function receiptPageText(header: string, data: Record<string, unknown>, original: string, offset: number, presented: boolean): string | null {
  const render = (value: Record<string, unknown>) => header + '\n' + JSON.stringify(value);
  const details = object(data.reply) ? data.reply : {};
  const native = object(details.data) ? details.data : {};
  const items = native.items;
  if (Array.isArray(items) && items.length) {
    const page = (start: number, rows: unknown[], returned = rows.length, forceContinuation = false) => {
      const next = start + returned, hasMore = next < items.length;
      return render({ ...data, reply: { ...details, data: { ...native, items: rows } },
        receiptView: { unit: 'items', offset: start, returned, total: items.length, hasMore,
          note: 'Only these rows are shown. Server completeness fields describe the original reply.' },
        ...(hasMore || forceContinuation ? { next_safe_read: receiptRead(data.requestId, undefined, next) } : {}) });
    };
    // Reserve the longest pagination metadata. Choose one unit for this receipt,
    // even if a later native item is too large to display as a whole row.
    const budget = RECEIPT_TEXT_LIMIT - page(items.length, [], items.length, true).length - 8;
    const sizes = items.map(row => JSON.stringify(row).length + 1);
    if (sizes.every(size => size <= budget)) {
      if (offset >= items.length) return null;
      const rows: unknown[] = [];
      let used = 0;
      for (let index = offset; index < items.length && used + sizes[index] <= budget; index++) {
        used += sizes[index];
        rows.push(items[index]);
      }
      return page(offset, rows);
    }
  }
  // Some servers return one very large row or an object without a row list.
  // Expose exact JSON as bounded UTF-16 chunks without splitting a character.
  const handle = 'log:' + createHash('sha256').update(original).digest('hex');
  try {
    const page = readTextPage(original, handle, { offset, maxChars: 2400 });
    return render({ requestId: data.requestId, query: data.query, phase: data.phase,
      outcomeUnknown: data.outcomeUnknown, requestNonce: false, goal_completed: false,
      receiptView: { unit: page.unit, offset, returned: page.returnedChars, total: page.totalChars, hasMore: page.hasMore,
        note: presented ? 'Join the jsonChunk strings in offset order to recover the complete display JSON.'
          : 'Join the jsonChunk strings in offset order to recover the exact original JSON.' },
      jsonChunk: page.text,
      ...(page.nextOffset === null ? {} : { next_safe_read: receiptRead(data.requestId, undefined, page.nextOffset) }) });
  } catch (error) {
    if (error instanceof TextPageRangeError) return null;
    throw error;
  }
}
/** Return a bounded repair path in the failed receipt itself; never infer or send a command. */
function queryInputFailure(message: string, definitions: readonly ServerQueryDefinition[],
  next_safe_read: {tool:string;arguments:Record<string,unknown>} = { tool: 'mc_help', arguments: { skill: 'chat' } }): ToolOutcome {
  const ids = [...new Set(definitions.map(item => item.id))];
  const recovery = {
    supportedQueryIds: ids.slice(0, 32).map(id => id.slice(0, 128)),
    moreQueries: Math.max(0, ids.length - 32),
    index: {},
    callForms: ['{}', '{"query":"listed query ID","arguments":["argument token"]}', '{"requestId":"returned requestId"}'],
    rule: 'Choose one form. arguments is optional and query-specific. requestId is returned by a sent query; never invent it or combine it with query. Only registered queries are supported. For the suggested read, use next_safe_read directly.',
  };
  return { text: message + '\n' + JSON.stringify({ recovery, next_safe_read }), failed: true,
    data: { status:'invalid_arguments',code:'query_input',sent:false,goal_completed: false, recovery, next_safe_read } };
}
const scopeKey = (context: Pick<ServerQueryContext, 'generation' | 'username'>) => JSON.stringify([context.generation, context.username]);

/** A single-flight non-body lane. receive() must only be called for provenance-filtered server messages. */
export class ServerQueryLane {
  private readonly now: () => number;
  private readonly onTerminal?: (outcome: ToolOutcome) => void;
  private readonly records = new Map<string, Record_>();
  private pending?: Record_;
  private scope?: string;
  private scopeEpoch = 0;

  constructor(options: { now?: () => number; onTerminal?: (outcome: ToolOutcome) => void } = {}) {
    this.now = options.now ?? Date.now;
    this.onTerminal = options.onTerminal;
  }

  readReceipt(args: Record<string, unknown>): ToolOutcome {
    this.expire();
    if (!args || !isReceiptRead(Object.keys(args)) || typeof args.requestId !== 'string' ||
        !args.requestId.length || args.requestId.length > 128 ||
        (args.offset !== undefined && (typeof args.offset !== 'number' || !Number.isSafeInteger(args.offset) || args.offset < 0))) {
      return failure('Provide the original requestId and optional non-negative integer offset from next_safe_read. No query was sent.');
    }
    const record = this.records.get(args.requestId);
    return record ? this.outcome(record, {}, typeof args.offset === 'number' ? args.offset : 0) : { text: 'Unknown or expired requestId; its server result is unknown. No query was sent.',
      data: { requestId: args.requestId, found: false, outcomeUnknown: true, requestNonce: false, goal_completed: false } };
  }

  /** Optional short read window, independent of the body queue and the query's
   * original deadline. Legacy call() stays synchronous; no request is resent. */
  async callAndWait(args: Record<string, unknown>, definitions: readonly ServerQueryDefinition[],
    context: ServerQueryContext | null, options: { waitMs?: number; signal?: AbortSignal } = {}): Promise<ToolOutcome> {
    const waitMs=options.waitMs??350;
    if(!Number.isSafeInteger(waitMs)||waitMs<0||waitMs>1000)throw new RangeError('Query read window must be 0..1000 ms');
    options.signal?.throwIfAborted();
    const outcome=this.call(args,definitions,context),id=outcome.data?.requestId;
    // A busy response belongs to another query; waiting must not replace its
    // explicit busy identity with an apparently successful requested read.
    if(waitMs===0||outcome.data?.busy===true||outcome.data?.phase!=='sent'||typeof id!=='string')return outcome;
    const record=this.records.get(id);
    if(!record||record.receipt.phase!=='sent')return record?this.outcome(record):outcome;
    const reused=outcome.data?.reused===true?{reused:true}:{};
    return new Promise(resolve=>{
      let timer:ReturnType<typeof setTimeout>|undefined,finished=false;
      const finish=(aborted=false)=>{
        if(finished)return;finished=true;clearTimeout(timer);record.waiters?.delete(settled);
        options.signal?.removeEventListener('abort',abort);
        resolve(this.outcome(record,{...reused,...(aborted?{readWaitAborted:true}:{})}));
      };
      const settled=()=>finish(),abort=()=>finish(true);
      (record.waiters??=new Set()).add(settled);
      options.signal?.addEventListener('abort',abort,{once:true});
      timer=setTimeout(settled,waitMs);
      if(options.signal?.aborted)abort();
      else if(record.receipt.phase!=='sent')settled();
    });
  }

  call(args: Record<string, unknown>, definitions: readonly ServerQueryDefinition[], context: ServerQueryContext | null): ToolOutcome {
    // A new connection is a new correlation domain, even when it has the same player name.
    if (context && this.scope !== scopeKey(context)) {
      this.reset('Connection scope changed; the previous query result is unknown.');
      this.scope = scopeKey(context);
    }
    this.expire();
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      return queryInputFailure('Use {}, {query,arguments?:string[]}, or {requestId} separately. No query was sent.', definitions);
    }
    const keys = Object.keys(args);
    if (keys.length === 0) {
      const data = { queries: definitions.map(queryContract),
        pendingRequestId: this.pending?.receipt.requestId ?? null, requestNonce: false, goal_completed: false };
      return { text: 'Available read-only server queries. The observed phase and original requestId identify the read; it does not complete a goal. '
        + 'If still sent, read that requestId later. Timeout is unknown, with no automatic retry.\n' + JSON.stringify(data), data };
    }
    if (isReceiptRead(keys)) return this.readReceipt(args);
    if ('requestId' in args && typeof args.query === 'string' && keys.every(k => ['query','arguments','requestId'].includes(k))) {
      const known = typeof args.requestId === 'string' && this.records.has(args.requestId);
      const definition = definitions.find(item => item.id === args.query);
      const recovery = { goal_completed: false, requestedQuerySent: false,
        ...(known ? {next_safe_read: receiptRead(args.requestId)} : {}),
        ...(definition ? {queryDefinition: queryContract(definition)} : {next_discovery: {tool: 'mc_query', arguments: {}}}) };
      const message = known ? 'A stored receipt and a query were supplied together. Read the original result with next_safe_read, or send a fresh query with query and its arguments only.'
        : 'This requestId has no stored receipt. For a new query send query and its arguments only; never generate an ID.';
      return {text: message + ' No query was sent.\n' + JSON.stringify(recovery), failed: true, data: recovery};
    }
    if (keys.some(key => key !== 'query' && key !== 'arguments') || typeof args.query !== 'string'
      || args.query.length === 0 || args.query.length > 128 || (args.arguments !== undefined
        && (!Array.isArray(args.arguments) || args.arguments.length > 16
          || args.arguments.some(value => typeof value !== 'string' || value.length > 256 || /[\r\n\0]/u.test(value))))) {
      return queryInputFailure('Use {}, {query,arguments?:string[]}, or {requestId} separately. No query was sent.', definitions);
    }
    const matches = definitions.filter(definition => definition.id === args.query);
    if (!matches.length && args.query === 'mc_bag')
      return queryInputFailure('Inventory is a native read tool. Call mc_bag directly. No query was sent.', definitions,
        {tool:'mc_bag',arguments:{detail:'slots'}});
    if (matches.length !== 1) return queryInputFailure('Unknown or ambiguous query. Read {} for the available protocol definitions. No query was sent.', definitions);
    if (!context) return failure('Server connection is unavailable. No query was sent; reconnect before submitting a query.');
    if (context.afterSequence !== undefined && (!Number.isSafeInteger(context.afterSequence) || context.afterSequence < 0)) {
      return failure('Server reply arrival sequence is invalid. No query was sent.');
    }
    const arguments_ = [...(args.arguments as string[] | undefined ?? [])];
    const definition = matches[0];
    const key = JSON.stringify([this.scopeEpoch, scopeKey(context), definition.id, arguments_]);
    if (this.pending) {
      if (this.pending.key === key) return this.outcome(this.pending, { reused: true });
      // Text-only consumers cannot see data.next_safe_read. Name the pending
      // read explicitly so it cannot be mistaken for the unsent request.
      const {query:pendingQuery,requestId}=this.pending.receipt;
      const next=receiptRead(requestId);
      return { text: 'Another server query is awaiting its reply ('+pendingQuery+'). No new query was sent. Wait for its receipt or read '+JSON.stringify(next),
        data: { busy:true, sent:false, pendingQuery, requestId, next_safe_read:next,
          phase:'sent', goal_completed:false, requestNonce:false } };
    }
    for (const record of [...this.records.values()].reverse()) {
      if (record.key === key && record.endedAtMs !== undefined && this.now() - record.endedAtMs < REUSE_MS) {
        // Stop at the latest record. Older denials must not shadow a more
        // recent success when a volatile read requires fresh evidence.
        if ((definition.reuseSuccessful===false || record.definition.reuseSuccessful===false)
            && record.receipt.phase==='replied' && record.receipt.reply?.ok===true) break;
        return this.outcome(record, { reused: true });
      }
    }
    let command: string | null;
    try { command = definition.command(Object.freeze([...arguments_])); }
    catch { return queryArgumentFailure('The query definition rejected its arguments. No query was sent.', definition); }
    if (typeof command !== 'string' || command.length === 0 || command.length > 1024 || /[\r\n\0]/u.test(command)) {
      return queryArgumentFailure('Invalid arguments for this server query. Read the selected definition below and correct its arguments. No query was sent.', definition);
    }
    const sentAtMs = this.now();
    const record: Record_ = { definition, key, dispatching: true, parts: [], partBytes: 0, receipt: {
      requestId: `query-${randomUUID()}`, query: definition.id, arguments: arguments_, command,
      generation: context.generation, username: context.username, phase: 'sent',
      ...(context.afterSequence !== undefined ? { afterSequence: context.afterSequence } : {}),
      sentAt: new Date(sentAtMs).toISOString(), sentAtMs, requestNonce: false, goal_completed: false, outcomeUnknown: true,
    } };
    // Publish before send: fake transports and in-process adapters may reply synchronously.
    this.records.set(record.receipt.requestId, record);
    this.pending = record;
    this.trim();
    try { context.send(command); }
    catch (error) {
      record.dispatching = false;
      record.synchronousReply = undefined;
      if (record.receipt.phase === 'sent') this.finish(record, 'send_failed', String(error).slice(0, 512));
      return this.outcome(record);
    }
    record.dispatching = false;
    if (record.receipt.phase !== 'sent') return this.outcome(record);
    if (record.synchronousReply) {
      record.receipt.reply = record.synchronousReply;
      record.synchronousReply = undefined;
      this.finish(record, 'replied');
    } else if (this.now() >= sentAtMs + TIMEOUT_MS) {
      this.finish(record, 'timeout', 'No matching reply was observed before the deadline; the server result remains unknown.');
    } else {
      record.timer = setTimeout(() => {
        if (this.pending === record) this.finish(record, 'timeout', 'No matching reply was observed before the deadline; the server result remains unknown.');
      }, Math.max(0, sentAtMs + TIMEOUT_MS - this.now()));
      record.timer.unref?.();
    }
    return this.outcome(record);
  }

  receive(text: string, generation: string, username: string, sequence?: number): boolean {
    this.expire();
    const record = this.pending;
    if (!record || scopeKey({ generation, username }) !== this.scope || typeof text !== 'string') return false;
    if (record.receipt.afterSequence !== undefined && (!Number.isFinite(sequence)
      || (sequence as number) <= record.receipt.afterSequence)) return false;
    if (record.lastSequence !== undefined && (!Number.isFinite(sequence) || sequence! <= record.lastSequence)) return false;
    if (record.synchronousReply) return false;
    let matched: ReturnType<ServerQueryDefinition['matchReply']>;
    // Reject oversized messages before invoking an extension parser; do not match a truncated prefix.
    if (text.length > 65536) return false;
    try { matched = record.definition.matchReply(text, Object.freeze([...record.receipt.arguments]), username,
      Object.freeze(JSON.parse(JSON.stringify(record.parts)))); }
    catch { return false; }
    if (!matched || typeof matched !== 'object') return false;
    if (matched.partial === true) {
      const limit = record.definition.maxReplyParts;
      if (!Number.isSafeInteger(limit) || limit! < 1 || limit! > 64 || matched.data === undefined) return false;
      let json: string | undefined;
      try { json = JSON.stringify(matched.data); } catch { return false; }
      if (json === undefined) return false;
      const bytes = Buffer.byteLength(json, 'utf8');
      if (record.parts.length >= limit! || record.partBytes + bytes > MULTIPART_LIMIT) {
        this.finish(record, 'cancelled', 'Multipart reply exceeded its bounded capacity; the list is incomplete. No retry was sent.');
        return true;
      }
      record.parts.push(JSON.parse(json)); record.partBytes += bytes;
      if (Number.isFinite(sequence)) record.lastSequence = sequence;
      return true;
    }
    const reply: NonNullable<ServerQueryReceipt['reply']> = { text: text.slice(0, REPLY_LIMIT), textTruncated: text.length > REPLY_LIMIT };
    if (typeof matched.ok === 'boolean') reply.ok = matched.ok;
    if (matched.data !== undefined) {
      try {
        const json = JSON.stringify(matched.data);
        if (json !== undefined && (record.definition.maxReplyParts
          ? Buffer.byteLength(json, 'utf8') <= MULTIPART_LIMIT : json.length <= DATA_LIMIT)) reply.data = JSON.parse(json);
        else reply.dataTruncated = true;
      } catch { reply.dataTruncated = true; }
    }
    if (reply.dataTruncated && record.definition.maxReplyParts) {
      this.finish(record, 'cancelled', 'Multipart result could not be retained within its bound; the list is incomplete. No retry was sent.');
      return true;
    }
    if (record.dispatching) record.synchronousReply ??= reply;
    else {
      record.receipt.reply = reply;
      this.finish(record, 'replied');
    }
    return true;
  }

  reset(reason: string): void {
    // Respawn may keep the same connection generation. Its earlier receipts remain readable,
    // but neither pending nor completed observations may be reused across this lifecycle boundary.
    this.scopeEpoch++;
    this.scope = undefined;
    if (this.pending) this.finish(this.pending, 'cancelled', reason.slice(0, 512));
  }

  private expire(): void {
    const record = this.pending;
    if (record && this.now() >= record.receipt.sentAtMs + TIMEOUT_MS) {
      this.finish(record, 'timeout', 'No matching reply was observed before the deadline; the server result remains unknown.');
    }
  }

  private finish(record: Record_, phase: Exclude<ServerQueryReceipt['phase'], 'sent'>, reason?: string): void {
    if (record.receipt.phase !== 'sent') return;
    if (record.timer) clearTimeout(record.timer);
    record.timer = undefined;
    record.receipt.phase = phase;
    record.endedAtMs = this.now();
    record.receipt.endedAt = new Date(record.endedAtMs).toISOString();
    record.receipt.outcomeUnknown = phase !== 'replied';
    if (phase !== 'replied' && record.parts.length) record.receipt.partialReply = { parts: record.parts, complete: false };
    record.parts = []; record.partBytes = 0;
    if (reason) record.receipt.reason = reason;
    if (this.pending === record) this.pending = undefined;
    record.presentation = presentation(record);
    for(const settle of record.waiters??[])settle();
    record.waiters?.clear();
    try { this.onTerminal?.(this.outcome(record, {}, null)); } catch { /* A consumer's event sink cannot strand the query lane. */ }
  }

  private outcome(record: Record_, extra: Record<string, unknown> = {}, offset: number | null = 0): ToolOutcome {
    const archived = JSON.stringify(record.receipt);
    const original: ServerQueryReceipt = JSON.parse(archived);
    const data: Record<string, unknown> = { ...original, ...extra,
      ...(record.receipt.phase === 'sent' ? {next_safe_read: receiptRead(record.receipt.requestId)} : {}) };
    const messages: Record<ServerQueryReceipt['phase'], string> = {
      sent: '已发送，待回复。Read requestId later; sending does not prove completion.',
      replied: 'A matching server reply was observed. Correlation has no request nonce and does not prove a unique request or a gameplay goal.',
      timeout: 'Reply deadline expired; the server result is unknown. No automatic retry was sent.',
      cancelled: 'Query observation was cancelled; the server result is unknown. No automatic retry was sent.',
      send_failed: 'The send operation failed; delivery and server result are unknown. No automatic retry was sent.',
    };
    const header = messages[record.receipt.phase];
    const json = record.presentation ?? archived;
    const shown: ServerQueryReceipt = record.presentation === undefined ? original : JSON.parse(json);
    let text = header + '\n' + JSON.stringify(shown === original ? data : { ...shown, ...extra });
    if (offset !== null) {
      const pageable = header.length + 1 + json.length > RECEIPT_TEXT_LIMIT &&
        record.receipt.phase === 'replied' && record.receipt.reply?.ok !== false;
      if (pageable) {
        const page = receiptPageText(header, shown, json, offset, record.presentation !== undefined);
        if (page === null) return failure('Receipt offset is outside the original result. Read the same requestId without an offset or follow next_safe_read. No query was sent.');
        text = page;
      } else if (offset !== 0) {
        return failure('This receipt has no continuation. Read the same requestId without an offset. No query was sent.');
      }
    }
    // Extensions can route an exact command alias straight to the typed query lane.
    return { text, data, meta: { serverCommandRead: true },
      ...(record.receipt.phase === 'send_failed' || record.receipt.reply?.ok === false ? { failed: true as const } : {}) };
  }

  private trim(): void {
    while (this.records.size > HISTORY_LIMIT) {
      const oldest = this.records.keys().next().value;
      if (oldest === undefined) break;
      this.records.delete(oldest);
    }
  }
}
