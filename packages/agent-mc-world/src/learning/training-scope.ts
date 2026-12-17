/**
 * Offline decision attribution. The caller authenticates run / tool-schema coverage
 * and binds the optional pack to an exact recorded scope. Neither player text nor
 * a server name in a prompt supplies that binding. Never returns args or receipt text.
 */
export type MinecraftTraceLayer = 'common' | 'pack' | 'runtime' | 'unknown';
export type MinecraftTraceBucket = MinecraftTraceLayer | 'mixed';
export interface MinecraftTraceDecision {
  tool: string;
  args?: unknown;
  failed?: boolean;
  outcomeKind?: string;
  code?: string;
  /** A validated operation / refusal, never a substring of untrusted dialogue. */
  gate?: 'input' | 'queue' | 'busy' | 'pacing' | 'policy' | 'pack-rule' | 'transport';
  /** Scope observed in a trusted run record, never inferred from arguments. */
  scope?: string;
}
type Dict = Readonly<Record<string, unknown>>;
export interface MinecraftTracePack {
  /** Trusted catalog entries. Replays may include retired tool names. */
  readonly tools: readonly string[];
  readonly commandRoots: readonly string[];
  readonly failureCodes?: readonly string[];
  /** Only structural values such as a contract key; no unbounded free-text grep. */
  hasRuleReference?(tool: string, args: Dict): boolean;
}
export interface ScopeBoundTracePack {
  readonly scope: string;
  readonly rules: MinecraftTracePack;
}
export interface MinecraftTraceAttribution {
  /** Which layer handled or rejected this operation. */
  layer: MinecraftTraceLayer;
  /** Which rules are required by the action, separately from a failure of its admission gate. */
  dependency: 'common' | 'pack' | 'unknown';
  bucket: MinecraftTraceBucket;
  reason: 'unknown-tool' | 'invalid-evidence' | 'missing-args' | 'unresolved-command' | 'transport'
    | 'generic-gate' | 'pack-rule' | 'tool-contract' | 'unresolved-result' | 'execution-code' | 'runtime-state';
}

const sharedTools = new Set([
  'mc_do','mc_scout','mc_policy','mc_goal','mc_map','mc_blueprint','mc_check','mc_view_map','mc_bag',
  'mc_window','mc_queue','mc_blocked','mc_stop','mc_escape','mc_svc','mc_voice','mc_chat','mc_knowledge',
  'mc_memory','mc_social','mc_options','mc_command','mc_observe','mc_script','mc_help','mc_tool_help',
  'mc_review_view','mc_analyze','mc_blueprint_submit','mc_worker',
]);
const commandTools = new Set(['mc_command', 'mc_do', 'mc_chat']);
const transportCodes = new Set(['respawn_pending','MC_AUTH_UNAVAILABLE','SVC_NOT_READY','ASR_TIMEOUT','send_failed','receipt_missing',
  'execution-context-changed','completion_unconfirmed','request_history_unavailable','PROVIDER_TIMEOUT','NETWORK_ERROR','DISCONNECTED','CONNECTION_CLOSED','INTERNAL_ERROR','LOCAL_COMMAND_PACING']);
const gateCodes = new Set(['body_busy','queue.pending','VOICE_BUSY','CHAT_RATE_LIMITED','PUBLIC_CHAT_SUPPRESSED',
  'combat.already-escaping','combat.already-engaging','memory_write_budget','throttled','goal_arguments',
  'worker_ticket_unavailable','analysis_job_unavailable','memory_arguments','memory_absent_in_scope','invalid_spatial_query','invalid_tool_help','redundant_poll']);
const asDict = (v: unknown): Dict | undefined =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Dict : undefined;
const normalize = (s: string) => s.replace(/^mymc_/u,'mc_');
type Dependency = MinecraftTraceAttribution['dependency'];

/** Only look at command positions. A mention inside chat, player names or memories is not a command. */
function commandDependency(tool: string, args: Dict, pack?: MinecraftTracePack): Dependency {
  if (!commandTools.has(tool)) return 'common';
  const nodes = tool === 'mc_do' && Array.isArray(args.steps) ? args.steps : [args];
  if (nodes.length > 256) return 'unknown';
  let dep: Dependency = 'common';
  for (const value of nodes) {
    const s = asDict(value);
    if (!s) return 'unknown';
    const isChat = tool === 'mc_chat' || s.skill === 'chat';
    const text = isChat ? s.text ?? s.message : s.command;
    if (typeof text !== 'string' || !text.trimStart().startsWith('/')) {
      if (s.skill === 'server_travel' || s.skill === 'command') return 'unknown';
      continue;
    }
    const root = /^\/([a-z0-9_:-]+)(?:[ \t]|$)/iu.exec(text.trim())?.[1]?.toLowerCase();
    if (!root || /[\r\n\u0000]/u.test(text) || !pack?.commandRoots.includes(root)) return 'unknown';
    dep = 'pack';
  }
  return dep;
}
function classify(layer: MinecraftTraceLayer, dependency: Dependency, reason: MinecraftTraceAttribution['reason']): MinecraftTraceAttribution {
  const bucket = layer === 'runtime' ? 'runtime' :
    layer === 'unknown' || dependency === 'unknown' ? 'unknown' :
    layer === dependency ? layer : 'mixed';
  return { layer, dependency, bucket, reason };
}

export function classifyMinecraftTrace(
  d: MinecraftTraceDecision, binding?: ScopeBoundTracePack,
): MinecraftTraceAttribution {
  const tool = normalize(d.tool);
  let args = asDict(d.args);
  if (binding && (!binding.scope?.trim() || binding.scope !== d.scope)) return classify('unknown','unknown','invalid-evidence');
  const pack = binding?.rules;
  const common = sharedTools.has(tool);
  const native = !!pack?.tools.includes(tool) && !common;
  const kind = d.outcomeKind ?? '', code = d.code ?? '';
  if ((kind.startsWith('fail_') && d.failed === false) || (kind.startsWith('ok') && d.failed === true)) {
    return classify('unknown','unknown','invalid-evidence');
  }
  const failed = d.failed ?? kind.startsWith('fail_');
  const packGate = d.gate === 'pack-rule' || (failed && /^goal\.pack\.[a-z_]+$/u.test(code));
  const packRule = !!pack && (packGate || !!(failed && code && pack.failureCodes?.includes(code)));
  // The action parser permits exactly one serialization layer. A command
  // inside that layer has the same scope as one in ordinary structured steps.
  let malformedSteps = false;
  if (args && tool==='mc_do' && Object.hasOwn(args,'steps') && !Array.isArray(args.steps)) {
    let steps: unknown;
    if (typeof args.steps==='string' && args.steps.length<=65536) {
      try { steps=JSON.parse(args.steps); } catch { /* invalid data has no confirmed command scope */ }
    }
    if (Array.isArray(steps)) args={...args,steps};
    else malformedSteps = true;
  }
  const cmd = args && !malformedSteps ? commandDependency(tool,args,pack) : 'unknown';
  const lookup = args && (tool === 'mc_tool_help' || tool === 'mc_help') ? args.tool ?? args.name : undefined;
  const referenced = !!(common && pack && args && (pack.hasRuleReference?.(tool,args) ||
    (typeof lookup === 'string' && pack.tools.includes(normalize(lookup)))));
  const dependency: Dependency = native ? 'pack' : !common || !args || cmd === 'unknown' ? 'unknown' :
    packRule || referenced || cmd === 'pack' ? 'pack' : 'common';
  if (d.gate === 'transport' || (failed && (transportCodes.has(code) || kind === 'fail_auth_guard'))) {
    return classify('runtime',dependency,'transport');
  }
  if (!common && !native) return classify('unknown','unknown','unknown-tool');
  if (packGate && !pack) return classify('unknown','unknown','invalid-evidence');
  if (!args) return classify('unknown',dependency,'missing-args');
  if (packRule) return classify('pack',dependency,'pack-rule');
  if (failed && (d.gate === 'queue' || d.gate === 'busy' || d.gate === 'pacing' ||
      gateCodes.has(code) || /^arguments\./u.test(code))) {
    return classify('common',dependency,'generic-gate');
  }
  if (cmd === 'unknown' && !native) return classify('unknown','unknown','unresolved-command');
  if (failed && (kind === 'fail_exec' || kind === 'fail_auth_guard' || code === 'not_dispatched' ||
      code === 'command_admission' || code === 'extension.admission' || (kind === 'fail_precondition' && !native && !code)) && !d.gate) return classify('unknown',dependency,'unresolved-result');
  if (failed && !d.gate && !/^fail_(?:schema|cooldown|busy|duplicate|precondition)$/u.test(kind)) return classify('unknown',dependency,'unresolved-result');
  if (!failed && !/^ok(?:_reused|_repeat_warn)?$/u.test(kind)) return classify('unknown',dependency,'unresolved-result');
  // A shared movement or planning contract with pack-specific arguments is mixed
  // unless a pack rule itself produced the rejection. No training permission implied.
  return classify(native || (tool === 'mc_command' && cmd === 'pack' && !failed) ? 'pack' : 'common',
    dependency,'tool-contract');
}

/** Scope identifies the actual world as well as the server. Each side must be
 * derived independently. Never fill missing terminal fields from the submission. */
export interface MinecraftTraceIdentity {
  run: string;
  scope: string;
  source: string;
  callId: string;
  taskId: string;
  operationId?: string;
  decisionId?: string;
}
export interface MinecraftTerminalTrace extends MinecraftTraceIdentity {
  terminalStatus: 'done' | 'cancelled' | 'partial' | 'blocked' | 'failed';
  /** Machine code from an authenticated execution event. Never use prose or a chat line. */
  code?: string;
}
export type MinecraftTerminalReview =
  | { status: 'unverified'; reason: 'not-submitted' | 'missing-or-conflicting' | 'scope-mismatch' }
  | { status: 'done' | 'cancelled' | 'partial'; decision: MinecraftTraceAttribution }
  | { status: 'blocked' | 'failed'; decision: MinecraftTraceAttribution; failure: MinecraftTraceAttribution };

const executionCodes = new Set([
  'inventory-selector-unmatched', 'container-selector-unmatched', 'no-loaded-container', 'container-full', 'craft-grid-shortage', 'book-not-writable',
  'noSupport', 'noStand', 'sealed', 'pathfinder-no-path', 'pathfinder-planning-stalled',
  'target-not-ready', 'target-not-visible', 'route-obstructed', 'route-timeout', 'control-no-progress',
  'food-consumption-unconfirmed', 'interaction-hand-unavailable',
  'attack-target-unconfirmed', 'shore-boat-prep-required', 'water-open-sea-no-boat', 'fishing-no-bite',
]);
const runtimeCodes = new Set(['inventory-read-unconfirmed','inventory-click-sync',
  'container-window-changed','container-window-rollback','container-transfer-unconfirmed', 'navigation-location-changed', 'execution-context-changed']);
const nonempty = (value: unknown): boolean => typeof value === 'string' && value.trim().length > 0;

/** Classify the outcome of one accepted action separately from its admission.
 * The caller verifies the source event, original request/menu and uniqueness.
 * Partial work, cancellation and successful execution are never failure labels.
 * A completed action does not establish goal progress or permit training. */
export function classifyMinecraftTerminal(
  submission: MinecraftTraceIdentity & MinecraftTraceDecision & { submitted: boolean },
  terminal: MinecraftTerminalTrace | undefined, binding?: ScopeBoundTracePack,
): MinecraftTerminalReview {
  if (submission.submitted !== true || submission.failed || !/^ok(?:_repeat_warn)?$/u.test(submission.outcomeKind ?? '')) {
    return { status:'unverified', reason:'not-submitted' };
  }
  if (!terminal || !['done','cancelled','partial','blocked','failed'].includes(terminal.terminalStatus) ||
      (['run','source','callId','taskId'] as const).some(k => !nonempty(terminal[k]) || submission[k] !== terminal[k]) ||
      (['decisionId','operationId'] as const).some(k => submission[k] !== terminal[k] ||
        (terminal[k] !== undefined && !nonempty(terminal[k])))) {
    return {status:'unverified', reason:'missing-or-conflicting'};
  }
  if (!nonempty(terminal.scope) || submission.scope !== terminal.scope || (binding && binding.scope !== terminal.scope)) {
    return {status:'unverified', reason:'scope-mismatch'};
  }
  const decision = classifyMinecraftTrace(submission,binding);
  const status = terminal.terminalStatus;
  if (status !== 'blocked' && status !== 'failed') return {status,decision};
  const code = terminal.code ?? '';
  const runtime = runtimeCodes.has(code) || transportCodes.has(code);
  const shared = executionCodes.has(code);
  const pack = !!code && !!binding?.rules.failureCodes?.includes(code);
  let failure = classify('unknown',decision.dependency,'unresolved-result');
  if (runtime) failure = classify('runtime',decision.dependency,'runtime-state');
  else if (pack && shared) failure = classify('unknown',decision.dependency,'invalid-evidence');
  else if (pack && decision.dependency !== 'unknown') failure = classify('pack','pack','pack-rule');
  else if (shared && decision.dependency !== 'unknown') failure = classify('common',decision.dependency,'execution-code');
  return {status, decision, failure};
}
