import type { LiveQueueSample, ToolDef, ToolOutcome } from '../src/contracts/host.ts';

export type ActionOutcomeKind = 'ok' | 'ok_reused' | 'ok_repeat_warn' | 'fail_schema' | 'fail_cooldown'
  | 'fail_busy' | 'fail_duplicate' | 'fail_precondition' | 'fail_auth_guard' | 'fail_exec';

export type ActionFeedback = {
  outcomeKind: ActionOutcomeKind;
  code?: string;
  /** This observation repeated an admission receipt, not an explicit historical read. */
  redundantPoll?: true;
  /** This draft or identical invocation has no further retries until fresh input. */
  terminalNoRetry?: true;
  throttled?: true;
  /** Shared failure history does not establish equality of queued actions. */
  repeatedAdmission?: true;
  sameShapeCount?: number;
};
export type ActionGate = { tool: string; until?: number; busy?: true; occupied?: true; repeated?: true };
export type ActionReadiness = {
  at: number;
  gates: ActionGate[];
  /** At sample time, only a registered read could bypass the body guard on command.run. */
  commandBusy?: true;
  /** A visible server window can block commands even with an empty action queue. */
  windowId?: number;
  /** A wet breathing point was observed. Missing air is unknown. Enabled is not execution. */
  submerged?: { oxygen: number | null; rescue: 'off' | 'enabled' | 'active' };
  /** Same non-stalled retreat predicate as the admission guard. */
  escaping?: true;
  /** Visible hostile species matching the current reflex target. No user labels. */
  engaging?: string;
  goalBoardFull?: true;
  /** Projected holds awaiting proof, never actionable assignments. */
  admissionReview?: readonly {slot: number; revision: number}[];
  /** A stationary arrival is useful position evidence but not goal completion. */
  stationaryArrival?: number;
  /** Current pending checkpoint with a settled item count. No free-form goal or blocker text. */
  stockCheckpoint?: { slot:number; revision:number; step:number; count:number; required:number };
  /** Exact board state, independent of the availability of a co-op partner. */
  pausedGoalsOnly?: true;
  /** Last native failure and current open slot are separate facts; no task/goal link inferred. */
  afterBlock?: { slot:number; at:number };
  /** All goals explicitly blocked. Slots only, never free text from notes. */
  blockedGoalsOnly?: readonly number[];
  /** Board has a mix of paused and blocked goals with zero active goals. */
  inactiveMixGoals?: { paused: readonly number[]; blocked: readonly number[] };
  /** Current co-operation prerequisite, independent of player names and text.
   * No attendance, permission, progress or departure is implied. */
  collaboration?: { slot: number; other?: number; phase: 'invite'|'waiting'|'defer'; expiresAt: number };
  recentDenial?: 'mc_command'|'mc_goal';
  routineItem?: string;
  noRoutineFood?: true;
  checkFooting?: true;
  meal?: { food: number; candidates: number; paused: number; pending?: boolean; optionsChecked?: true };
};

function field(value: unknown, key: string): unknown {
  return value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;
}

/** Classify at source from the native result, never by matching translated receipt prose. */
export function actionFeedback(outcome: ToolOutcome): ActionFeedback {
  if (outcome.feedback) return outcome.feedback;
  const { data, meta, failed } = outcome;
  const admission = meta?.admission;
  const status = data?.status, kind = field(admission, 'kind');
  const code = [data?.code, data?.reason, field(admission, 'rule'), meta?.reason, status]
    .find((v): v is string => typeof v === 'string' && /^[a-zA-Z0-9._-]{1,100}$/.test(v)) ?? '';
  const flag = (outcomeKind: ActionOutcomeKind): ActionFeedback =>
    ({ outcomeKind, ...(code ? { code } : {}) });
  // A throttle can be informational on the first call and a refusal on the
  // second. Never label either one as a fresh observation or execution error.
  if (status === 'throttled') return {
    ...flag(failed ? 'fail_cooldown' : 'ok_reused'), throttled:true,
    ...(failed && data?.next_safe_read == null ? {terminalNoRetry:true as const} : {}),
  };
  if (!failed && data?.summaryPoll === 'restarted_below_feet') return flag('ok_repeat_warn');
  if (!failed && (status === 'unchanged' || data?.summaryPoll === 'same_ray_hits'
      || data?.summaryPoll === 'same_site_samples')) return flag('ok_reused');
  if (!failed) {
    if (data?.redundantPoll === true) return { ...flag('ok_reused'), redundantPoll: true };
    if (status === 'reused' || status === 'reused-public-speech' || data?.reused === true
      || data?.unchanged === true || data?.deduplicated === true || status === 'noop') return flag('ok_reused');
    if (data?.repeatWarning === true) return flag('ok_repeat_warn');
    // Transport success is neither a server receipt nor an executed task.
    if (status==='client_submitted' && data?.effect==='unverified')
      return {outcomeKind:'ok',code:'client_submitted'};
    return { outcomeKind: 'ok' };
  }
  // "correction" is also the executor's hint for a missing physical
  // precondition (stock, permission, landing). It is not a schema rejection.
  if (status === 'invalid_arguments' || (kind === 'correction' && !status && !code) || data?.validationErrors ||
    /^(?:arguments\.|invalid_(?:arguments|spatial_query|parameters)|BAD_ARGUMENTS|SCHEMA_)/.test(code)) return flag('fail_schema');
  if (code === 'inventory.duplicate') return { ...flag('fail_duplicate'), terminalNoRetry:true };
  if (code === 'inventory.unconfirmed') return { ...flag('fail_precondition'), terminalNoRetry:true };
  if (code === 'LOCAL_COMMAND_TIMEOUT') return { ...flag('fail_cooldown'), terminalNoRetry:true };
  if ((code === 'CHAT_RATE_LIMITED' || code === 'PUBLIC_CHAT_SUPPRESSED')
    && data?.terminal === true && data.retryable === false) return { ...flag('fail_cooldown'), terminalNoRetry: true };
  if (/^(?:CHAT_RATE_LIMITED|PUBLIC_CHAT_SUPPRESSED|LOCAL_COMMAND_PACING|CAST_COOLDOWN|cooldown|rate_limit)/i.test(code))
    return flag('fail_cooldown');
  // The preflight already made a final decision for this call. Yield
  // to a state change on the first refusal. This does not cache a future denial.
  if (code === 'body_busy' && status === 'not_dispatched' && data?.sent === false &&
      data.terminal === true && data.retryable === false) return { ...flag('fail_busy'), terminalNoRetry:true };
  if (/^(?:VOICE_BUSY|body_busy|window_busy|busy|queue\.full|BODY_IN_USE)/i.test(code)) return flag('fail_busy');
  // Admission proved an equivalent action is still owned. Wait for its
  // next event, rather than provoking a second refusal to trigger the guard.
  if (['queue.pending','combat.already-engaging','combat.already-escaping'].includes(code))
    return { ...flag('fail_duplicate'), terminalNoRetry: true };
  if (['CHAT_DUPLICATE','command_repetition_requires_inspection',
    'navigation.already-satisfied'].includes(code)) return flag('fail_duplicate');
  if (/^(?:MC_AUTH|[A-Z_]*AUTH_|not_authenticated|login_required|policy_denied|forbidden|restricted_world|permission_denied)/i.test(code))
    return flag('fail_auth_guard');
  // A repeat can be a new coordinate with the same missing permit or stock.
  // Keep the rate guard and separate that signal from actual duplicate tasks.
  if (kind === 'repeat') return { ...flag('fail_precondition'), repeatedAdmission:true };
  if (status === 'blocked' || status === 'not_dispatched' || status === 'noop' || admission || status === 'precondition')
    return flag('fail_precondition');
  return flag('fail_exec');
}

const WINDOW_MS = 10_000;
type Block = { first: number; strikes: number; until: number; feedback: ActionFeedback; failed: boolean };

/** Short-lived and scoped to one connection, body and actual dimension. Blocked
 * repeats never extend a window. A fresh live predicate always overrides history. */
export class ActionWindow {
  private blocks = new Map<string, Block>();
  private scope = '';
  private admitted?: { at: number; stamp: string; id: number };
  private footing?: { at: number; scope: string };

  recordFootingMiss(scope: string, at: number) {
    this.footing = { scope, at };
  }

  recentFootingMiss(scope: string, at: number) {
    const miss = this.footing;
    return !!miss && miss.scope === scope && at >= miss.at && at - miss.at < 90_000;
  }
  private prune(scope: string, now: number) {
    if (this.scope !== scope) { this.blocks.clear(); this.denials.clear(); this.admitted = undefined; this.scope = scope; }
    for (const [id, entry] of this.blocks) if (now < entry.first || now >= entry.until) this.blocks.delete(id);
  }

  check(scope: string, key: string, evidence: boolean | { queueOccupied: boolean }, now = Date.now()): ToolOutcome | null {
    this.prune(scope, now);
    const prior = this.blocks.get(key);
    // Queue occupancy cannot prove or clear a physical precondition. Always let
    // the executor recheck stock, geometry and policy. Only count actual denials.
    if (typeof evidence !== 'boolean' && prior?.feedback.repeatedAdmission) return null;
    const stillBlocked = typeof evidence === 'boolean' ? evidence : evidence.queueOccupied;
    if (!stillBlocked) { this.blocks.delete(key); return null; }
    if (!prior || prior.strikes < 2) return null;
    return {
      text: '相同请求连续受阻，本次未再次发送或排队。原任务保留，等新状态或继续其他行动。',
      ...(prior.failed ? { failed: true as const } : {}),
      feedback: { ...prior.feedback, terminalNoRetry: true, throttled: true },
      data: { status: 'noop', code: prior.feedback.code, sent: false, executed: false, terminal: true,
        retryable: false, goal_completed: false },
    };
  }

  note(scope: string, key: string, value: ToolOutcome, now = Date.now()): ActionFeedback {
    this.prune(scope, now);
    const feedback = actionFeedback(value);
    if (!feedback.repeatedAdmission && !['fail_cooldown', 'fail_busy', 'fail_duplicate', 'ok_reused'].includes(feedback.outcomeKind)) {
      this.blocks.delete(key);
      return feedback;
    }
    return this.strike(key, value, feedback, now);
  }

  // A bad dense request has no continuation to protect. Count rejections by
  // tool even when the caller toggles output format or removes another field.
  // Recheck corrected requests normally. Never reuse a validation failure.
  noteArguments(scope:string, tool:string, value:ToolOutcome, now=Date.now()): ActionFeedback|undefined {
    this.prune(scope,now);
    const key = 'arguments:' + tool;
    if (value.failed && value.data?.status === 'invalid_arguments') {
      const feedback = actionFeedback(value);
      if (feedback.outcomeKind === 'fail_schema') return this.strike(key, value, feedback, now);
    }
    this.blocks.delete(key);
  }

  private strike(key:string, value:ToolOutcome, feedback:ActionFeedback, now:number): ActionFeedback {
    const prior = this.blocks.get(key);
    // The same arguments can hit a different gate on the next dispatch.
    const same = prior?.feedback.repeatedAdmission === feedback.repeatedAdmission
      && (!feedback.repeatedAdmission || prior?.feedback.code === feedback.code);
    const first = same ? prior : undefined;
    const strikes = (first?.strikes ?? 0) + 1;
    this.blocks.set(key, { first: first?.first ?? now, strikes, until: (first?.first ?? now) + WINDOW_MS,
      feedback, failed: value.failed === true });
    if (this.blocks.size > 128) this.blocks.delete(this.blocks.keys().next().value!);
    return strikes >= 2 ? { ...feedback, terminalNoRetry: true } : feedback;
  }

  // Failed changes can hop between writes (e.g. revise -> drop -> add)
  // without obtaining the missing evidence. This budget yields to new events
  // after two denials. It is *never* permission to skip a live re-check.
  private denials = new Map<'mc_command'|'mc_goal', {first:number; strikes:number}>();
  noteChange(scope:string, tool:'mc_command'|'mc_goal', result:ToolOutcome, now=Date.now()): ActionFeedback | undefined {
    this.prune(scope,now);
    const feedback=actionFeedback(result);
    const refused=result.failed && (tool==='mc_command'
      ? result.data?.sent===false && (feedback.code==='command_admission'||feedback.code==='body_busy')
      : feedback.outcomeKind==='fail_precondition' &&
        (feedback.code==='GOAL_BOARD_FULL'||feedback.code?.startsWith('goal.')));
    if (!refused) { this.denials.delete(tool); return; }
    const previous=this.denials.get(tool);
    const first=previous && now>=previous.first && now-previous.first<WINDOW_MS ? previous:undefined;
    const row={first:first?.first??now,strikes:(first?.strikes??0)+1};
    this.denials.set(tool,row);
    return row.strikes>=2 ? {...feedback,terminalNoRetry:true} : undefined;
  }

  recentDeniedChange(scope:string,now:number) {
    if(scope!==this.scope)return;
    let latest: 'mc_command'|'mc_goal'|undefined;
    for(const [key,d] of this.denials){
      if(now>=d.first&&now-d.first<WINDOW_MS&&(!latest||this.denials.get(latest)!.first<d.first))latest=key;
    }
    return latest;
  }

  rememberAdmission(scope: string, id: number, stamp: string, now = Date.now()) {
    this.prune(scope, now);
    this.admitted = { id, stamp, at: now };
  }

  recentAdmission(scope: string, stamp: string, now = Date.now()) {
    this.prune(scope, now);
    const cached = this.admitted;
    if (!cached || now < cached.at || now - cached.at >= 5_000 || stamp !== cached.stamp) {
      this.admitted = undefined;
      return null;
    }
    return cached.id;
  }
}

/** Optional projection for SDK clients. Never suppress reads, maintenance or
 * validation. A stale sample cannot restrict a new world or agent. */
export function unavailableNoteChoices(readiness: ActionReadiness | undefined, now = Date.now()) {
  if (readiness && now >= readiness.at && now - readiness.at < 10_000 &&
      readiness.gates.some(g => g.tool === 'memory:write' && g.busy && g.repeated))
    return { property: 'action', values: ['remember','revise'] as const };
  return undefined;
}

/** Hide only incompatible writes on a fresh sample. Request-ID lookups use
 * status and the runtime still validates any already generated commands. */
export function unavailableVoiceChoices(readiness: ActionReadiness | undefined, now = Date.now()) {
  if (readiness && now >= readiness.at && now - readiness.at < 1500 &&
      readiness.gates.some(g => g.tool === 'voice' && g.busy))
    return { property: 'action', values: ['speak','upload'] as const };
  return undefined;
}

const species = (name:unknown):name is string => typeof name==='string' && name!=='unknown'
  && /^[a-z][a-z0-9_]{0,31}$/.test(name);

/** Use only the already projected sight sample. Do not re-scan the world,
 * expose hidden actors or substitute another mob of a matching species. */
export function visibleEngagement(id:number|null|undefined,
  observations:readonly {entityId?:number; kind:string; name:string; visible:boolean}[]) {
  if (id == null || !Number.isSafeInteger(id) || id < 0) return undefined;
  const seen=observations.find(e=>e.visible && e.kind==='hostile' && e.entityId===id);
  return species(seen?.name) ? seen.name : undefined;
}

// A character cap alone misses number-heavy coordinates and CJK hints.
// Count digits and punctuation singly, grouping short Latin fragments. Leave
// room for role framing; this is a portable estimate, not a model tokenizer.
function compactState(s: string) {
  return s.length <= 148 && (s.match(/[A-Za-z]{1,5}|[^A-Za-z ]/gu)?.length ?? 0) <= 68;
}

/** Never create a timer or revive a completed, suspended or explicitly blocked goal. */
export function focusAfterBlock(
  goal: { slot:number; at:number; status?:string; lastProgressAt?:number; resumedAt?:number } | undefined,
  receipt: { kind:string; at:number; taskId?:number } | null | undefined, now:number,
): ActionReadiness['afterBlock'] {
  if (!goal || !Number.isSafeInteger(goal.slot) || goal.slot<1 || goal.slot>99 ||
      goal.status==='paused' || goal.status==='blocked' || !receipt || receipt.kind!=='blocked'
      || !Number.isSafeInteger(receipt.taskId) || receipt.taskId!<1 || !Number.isFinite(receipt.at)) return;
  const activity=Math.max(goal.at,goal.lastProgressAt??0,goal.resumedAt??0);
  if (!(activity<=receipt.at && now-receipt.at>=60_000 && now-receipt.at<15*60_000)) return;
  return { slot:goal.slot,at:receipt.at };
}

/** A pending quantity check takes precedence over generic advice to find another prerequisite. */
export function stockCheckpointHint(ready: ActionReadiness, now:number, prefix='mc') {
  const c=ready.stockCheckpoint;
  if (!c || !(now>=ready.at && now-ready.at<3000) ||
      ![c.slot,c.revision,c.step,c.count,c.required].every(n=>Number.isSafeInteger(n) && n>0)
      || c.slot>99 || c.step>99 || c.count<c.required) return;
  return '当前 #'+c.slot+' 第'+c.step+'步库存 '+c.count+'/'+c.required+' 已够，里程碑未验收。下一步只核对本目标的 '+prefix+'_goal milestone。其他受阻项另计。';
}

export function breathingCue(state: ActionReadiness['submerged']): string | undefined {
  if (!state || !['off','enabled','active'].includes(state.rescue)) return;
  const n = state.oxygen;
  if (n !== null && (!Number.isInteger(n) || n < 0 || n > 20 || (n >= 10 && state.rescue !== 'active'))) return;
  const measured = n === null ? '氧气未知' : '氧气'+n+'/20';
  return '水下'+measured+(state.rescue === 'active' ? ' 正在自救，勿重派'
    : state.rescue === 'off' ? ' emergencyDrown=off，先换气' : ' 先换气，勿连查');
}

/** Model-facing state is regenerated per request from a live sample, never put in history. */
export function actionStateText(
  sample: LiveQueueSample | undefined, readiness: ActionReadiness | undefined, now = Date.now(), prefix = 'mc',
  activePlan?: {stepCount:number},
  menu?: { observationPaused?: boolean; continuingChoice?: string },
): string | null {
  return renderActionState(sample, readiness, now, prefix, activePlan, menu);
}

/** Use with an immutable tool catalog and a fresh, ephemeral request suffix.
 * This is a presentation choice only. Existing validation, subscriptions, rate
 * limits and terminal receipts remain authoritative. An invitation or reply
 * is independent of a temporary pause in unsolicited outreach. */
export function stableActionStateText(
  sample: LiveQueueSample | undefined, readiness: ActionReadiness | undefined,
  options: {
    now?: number; prefix?: 'mc' | 'mymc'; activePlan?: {stepCount:number};
    observationPaused?: boolean; continuingChoice?: string; outreachQuietUntil?: number;
  } = {},
): string | null {
  return renderActionState(sample, readiness, options.now ?? Date.now(), options.prefix ?? 'mc',
    options.activePlan, options, true);
}

function renderActionState(
  sample: LiveQueueSample | undefined, readiness: ActionReadiness | undefined, now: number, prefix: string,
  activePlan?: {stepCount:number},
  menu?: { observationPaused?: boolean; continuingChoice?: string; outreachQuietUntil?: number },
  stable = false,
): string | null {
  const live = (at: number) => now >= at && now - at < 10_000;
  const q = sample && live(sample.observedAt) ? sample : undefined;
  const ready = readiness && live(readiness.at) ? readiness : undefined;
  const steps = activePlan && Number.isSafeInteger(activePlan.stepCount) && activePlan.stepCount>=0
    ? Math.min(activePlan.stepCount,9999) : undefined;
  if (!q && !ready && steps===undefined) return null;
  const running = q?.running;
  const target = running?.travel?.destination;
  const where = target && (target.length===2 || target.length===3) && target.every(n=>Number.isFinite(n)&&Math.abs(n)<=30_000_000)
    ? '(' + target.map(n => Math.round(n)).join(',') + ')' : '';
  const seconds = (n: number) => Math.max(0, Math.ceil(n / 1000)) + 's';
  const skill = running?.skill && /^[a-z_]{1,20}$/.test(running.skill) ? running.skill : 'task';
  // An admitted bundle is one task. Show its immediate next action by name,
  // never by label, arguments, or inferred completion. Only when space allows.
  const following = (next?:string) => typeof next==='string' && /^[a-z_]{1,20}$/.test(next) ? '→'+next : '';
  const successor = running?.skill && running.stepIndex+1 < running.stepCount ? following(running.nextSkill) : '';
  // Hold reasons may contain entity or player text. Expose a category only.
  const held = q?.hold && /^(?:正在跟怪打$|战斗[:：])/u.test(q.hold) ? 'held(自动战斗)' : 'held';
  const runningLabel = (next = '') => '#' + running!.id + ' ' + skill + where + next + ' ' + seconds(running!.taskElapsedMs + now - q!.observedAt);
  const busy = running ? runningLabel()
    : q?.hold ? held : q?.waiting.length ? 'queued' : q ? (steps!==undefined?'分步中(身体空闲)':'none') : '?';
  const lines = ['[STATE] busy_task=' + busy + (q?.waiting.length ? ' +' + q.waiting.length : '')];
  if (!compactState(lines[0]!) && where) lines[0] = lines[0]!.replace(where,'');
  const escaping = ready?.escaping && now - ready.at < 1500;
  if (escaping && compactState(lines[0]+' 自动撤离中，勿重复 flee')) lines[0]+=' 自动撤离中，勿重复 flee';
  // A cached low-air reading must not follow a newer queue sample onto dry land.
  const breath = ready && now-ready.at < 2_000 && (!q || q.observedAt === ready.at) ? breathingCue(ready.submerged) : undefined;
  if (breath && !compactState(lines[0]+'\n'+breath)) {
    lines[0] = '[STATE] busy_task=' + (running ? '#'+running.id : busy);
  }
  const meal = ready?.meal;
  const urgent = meal && Number.isInteger(meal.food) && meal.food >= 0 && meal.food <= 6
    && [meal.candidates, meal.paused].every(n => Number.isSafeInteger(n) && n >= 0);
  const reserve = breath ? '\n'+breath : urgent ? '\n饥饿'+meal.food+'/20' : '';
  const joinFirst = (value:string) => {
    if (!compactState(lines[0]+value+reserve)) return false;
    lines[0]+=value;
    return true;
  };
  // A reflex may hold all work, leaving no running step to identify it.
  // Keep the queue glance bounded and never render the user-supplied label.
  const pending: Array<{entry:string;where:string;next:string;escape:boolean}> = [];
  for (const w of q?.waiting.slice(0, 2) ?? []) {
    if (!Number.isSafeInteger(w.id) || w.id < 1 || typeof w.skill !== 'string' || !/^[a-z_]{1,20}$/.test(w.skill)) continue;
    const entry = ' #' + w.id + ':' + w.skill;
    const dest=w.destination;
    const where = w.skill==='goto' && Array.isArray(dest) && (dest.length===2||dest.length===3) &&
      dest.every(n=>Number.isFinite(n)&&Math.abs(n)<=30_000_000)
      ? '('+dest.map(n=>Math.round(n)).join(',')+')':'';
    pending.push({entry,where,next:following(w.nextSkill),escape:w.skill==='flee'});
  }
  // Under combat pressure the held destination is more useful than a
  // second cooldown or a longer nutrition tip. Reserve the critical reading.
  const suspended = !running && held==='held(自动战斗)' && pending.length>0;
  // Don't let a third cooldown displace a pending emergency or turn a
  // multi-step task into an apparent single action. A *different* emergency
  // still follows the ordinary admission rules.
  const head = pending[0];
  let warned = false;
  if (head && (suspended || head.escape)) {
    const {entry,where,next}=head;
    if (joinFirst(entry+where+next) || joinFirst(entry+where) || joinFirst(entry)) {
      pending.shift();
      if (urgent || head.escape || next) warned = joinFirst(' 勿重交');
    }
  }
  if (successor) {
    const start = '[STATE] busy_task=';
    const marked = start + runningLabel(successor) + lines[0]!.slice(start.length+busy.length);
    if (lines[0]!.startsWith(start+busy) && compactState(marked+reserve)) {
      lines[0]=marked;
      if (!warned) warned=joinFirst(' 整单勿重交');
    }
  }
  const windowId = ready?.commandBusy && Number.isSafeInteger(ready.windowId) && ready.windowId! >= 0 && ready.windowId! <= 65535
    ? ready.windowId : undefined;
  if (windowId !== undefined && compactState(lines[0]+' 窗口#'+windowId+reserve)) lines[0]+=' 窗口#'+windowId;
  const gates: string[] = [];
  for (const gate of ready?.gates ?? []) {
    if (!/^[a-z_]{1,16}(?::[a-z0-9_.-]{1,20})?$/.test(gate.tool)) continue;
    const left = (gate.until ?? 0) - now;
    if (!gate.busy && left <= 0) continue;
    // Only a recent voice sample can describe playback. Do not carry a
    // busy label from a previous utterance into the next one.
    const playing = stable && gate.tool === 'voice' && gate.busy;
    if (playing && !unavailableVoiceChoices(ready, now)) continue;
    const label = prefix + '_' + gate.tool + '(' + (playing ? '播音中' : gate.occupied ? '已占用' : gate.busy ? 'busy' : seconds(left)) + ')';
    const next = [...gates,label].join(',');
    if (next.length < (urgent ? 55 : 75) && compactState(lines[0]+'\ncooldown: '+next+reserve)) gates.push(label);
    if (gates.length === 3) break;
  }
  const casts = gates.filter(label => label.startsWith(prefix + '_cast:'));
  if (gates.length) {
    // A chat cooldown need not cover replies. Scope "unavailable" only
    // to the exact spell IDs. A crowded header keeps all original timers.
    const others = gates.filter(label => !label.startsWith(prefix + '_cast:'));
    const line = (others.length ? '冷却: ' + others.join(',') + ' | ' : '') + '暂不可用: ' + casts.join(',');
    lines.push(casts.length && compactState(lines[0]+'\n'+line+reserve) ? line : 'cooldown: ' + gates.join(','));
  }
  // The immediate safety cue displaces optional advice such as a paused goal.
  if (breath) return [...lines,breath].join('\n');
  if (urgent) {
    const units = (v: number) => v > 999 ? '999+' : v;
    const advice = meal.pending ? '进食待核' : meal.candidates ? '先核对口粮'
      : meal.optionsChecked ? '已查补给，先取食或求援，勿复查' : '先找补给 ' + prefix + '_options food';
    const critical = '饥饿' + meal.food + '/20';
    const full = critical + ' 常规候选' + units(meal.candidates)
      + (meal.paused ? ' 暂停' + units(meal.paused) : '') + ' ' + advice;
    const message=[full,critical+' '+advice,critical].find(t=>compactState(lines.join('\n')+'\n'+t));
    if(message) lines.push(message);
  }
  for (const {entry,where,next} of pending) {
    const size=lines.join('\n')+entry;
    if (!compactState(size)) break;
    lines[0] += entry + (compactState(size+where+next) ? where+next : compactState(size+where) ? where : '');
  }
  const hint = (line: string) => {
    if (!compactState(lines.join('\n')+'\n'+line)) return false;
    if (lines.length < 3) lines.push(line);
    else lines[2] += ' ' + line;
    return true;
  };
  // An existing cooldown already has a timer. Use remaining space for
  // the task owner before repeating it. Never evict a gate or destination.
  const preserveOrder = () => {
    if (warned) return;
    const copy = [...lines];
    copy[0] += ' 勿重交';
    if (!compactState(copy.join('\n')) && copy[1]?.startsWith('cooldown: '))
      copy[1] = copy[1].replace(/^cooldown: /,'CD: ');
    if (!compactState(copy.join('\n'))) return;
    lines.splice(0,lines.length,...copy);
    warned = true;
  };
  // A real read may have returned a new position during autonomous work.
  // Surface the current menu BEFORE the hold/escape returns. Do not announce
  // an unchanged scene or suppress a fresh emergency, gate or page cursor.
  const outreach = menu?.outreachQuietUntil;
  const quiet = stable && typeof outreach === 'number' && Number.isSafeInteger(outreach)
    && outreach > now && outreach - now <= 600_000;
  if (menu?.observationPaused) {
    const paused = (stable ? '勿重复查 ' : '本轮暂收起 ') + prefix + '_observe';
    if ((escaping || q?.hold || running) && !urgent) {
      if (!hint(paused+'，无新情况 end_turn')) hint(paused) || hint('暂不连查');
    } else hint(paused);
  }
  if (escaping) return lines.join('\n');
  if (q?.hold && held === 'held(自动战斗)') {
    if (ready && ready.at === q.observedAt && now-ready.at < 1500 && species(ready.engaging)
      && hint('已接战 '+ready.engaging+'，勿重发同目标 attack。'+(q.waiting.length?'原队列保留。':''))) return lines.join('\n');
    if (!hint(q.waiting.length ? '已接战，队列保留。勿重发同目标攻击或原任务。' : '已接战，勿重发同目标攻击。'))
      preserveOrder();
    return lines.join('\n');
  }
  if (!urgent && !q?.waiting.length && running?.stepCount===1 && skill==='goto' && where)
    preserveOrder();
  if (!urgent && !warned && casts.length) hint('上方技能尚未就绪。');
  if (steps!==undefined) hint('多步任务进行中，动作计数'+steps+'，等回执，无需连查或重开');
  // A blocked group goal cannot be advanced by writing notes or changing
  // turns. Preserve its prerequisite before repeating generic cooldown advice.
  let groupShown = false;
  const group = ready?.collaboration;
  const available = q && !running && !q.waiting.length && !q.hold && !urgent && steps===undefined
    && ready?.windowId==null && !ready?.commandBusy && !ready?.escaping && !menu?.observationPaused;
  // This replaces, rather than appends to, generic parked-goal text. Do not
  // interpolate model/player text or offer actions while another owner holds.
  const choice = menu?.continuingChoice;
  const next = choice==='fish' ? '就近安全水边钓一份口粮'
    : choice==='map' ? '用随身地图补绘一处空白'
    : choice==='book' ? '把走通的路记到随身书里'
    : choice==='night' ? '能睡则睡，或在安全处补给'
    : choice==='prepare' ? '用已有物资准备下一步'
    : choice==='progress' ? '续当前目标或补一个前提'
    : choice==='independent' ? '先单独补给或实地探路' : undefined;
  // An inactive slot records project status only. The caller owns permission
  // to act or wait. Under pressure drop the whole suggestion, never its condition.
  const canSuggest = available && ready && q.observedAt===ready.at && !ready.engaging && !ready.meal
    && !ready.submerged && !ready.gates?.some(g=>(g.tool==='do'||g.tool==='mc_do'||g.tool===prefix+'_do')
        && (g.busy || g.occupied || (g.until??0)>now));
  // The final request suffix must not undo the current handoff by suggesting
  // another goal's prerequisite. Drop optional advice in a crowded header.
  if (canSuggest && ready.stockCheckpoint && !group && !ready.pausedGoalsOnly
      && !ready.blockedGoalsOnly?.length && !ready.inactiveMixGoals && !ready.admissionReview?.length) {
    const review=stockCheckpointHint(ready, now, prefix);
    if (review) hint(review) || hint('库存数量已够，里程碑未验收，先核对当前步骤。');
    groupShown = true;
  } else if (canSuggest && next && (!group || group.phase==='defer')) {
    const keep = choice==='progress'||choice==='prepare' ? '' : '保留挂起事项。';
    groupShown = hint(keep+'已空闲多轮。允许自主且无停等约定时，本轮用 '+prefix+'_do '+next+'。');
  }
  if (!groupShown && available && ready?.pausedGoalsOnly) {
    const head = '表内目标均暂停。';
    groupShown = (canSuggest && hint(head+'获准自主且无停等约定，可做独立短事。')) || hint(head);
  } else if (!groupShown && group && available && now<group.expiresAt
      && Number.isSafeInteger(group.slot) && group.slot>0 && group.slot<100) {
    const other = group.other;
    const wait = group.phase==='waiting' ? '邀约待答' : '协作条件待核';
    const task = other!==undefined && other!==group.slot && Number.isSafeInteger(other) && other>0 && other<100
      ? '可先核对 #'+other : '可先做独立事项';
    const head = '#'+group.slot+' '+wait;
    groupShown = hint(head+'。未约定原地等时，'+task+'，保留约定。') ||
      hint(head+'，未约定等时'+task) || hint(head+'，'+task) || hint(head);
  }
  const blocked = ready?.blockedGoalsOnly;
  if (!groupShown && available && !ready?.pausedGoalsOnly && !group && blocked?.length && blocked.length<=5
      && blocked.every(id=>Number.isSafeInteger(id) && id>0 && id<100)) {
    const head=blocked.map(id=>'#'+id).join('/')+' 受阻';
    groupShown = (canSuggest && hint(head+'。可补前提或做独立事项，须获准自主且无停等约定。')) || hint(head);
  }
  const mix = ready?.inactiveMixGoals;
  if (!groupShown && available && !ready?.pausedGoalsOnly && !blocked?.length && !group
      && mix && mix.paused.length && mix.blocked.length
      && mix.paused.length + mix.blocked.length <= 5
      && [...mix.paused, ...mix.blocked].every(id => Number.isSafeInteger(id) && id > 0 && id < 100)) {
    const head = `${mix.paused.map(id => '#' + id).join('/')} 暂停、${mix.blocked.map(id => '#' + id).join('/')} 受阻`;
    groupShown = (canSuggest && hint(head+'。获准自主且无停等约定，用 '+prefix+'_do 做独立小事。'))
      || hint(head);
  }
  const prior = ready?.afterBlock;
  // A quiet body after a failure is not necessarily waiting on the original
  // action. Preserve all explicit waits and let the owner decide if/when to act.
  if (!groupShown && available && prior && q.observedAt===ready.at && !breath && !group && !blocked?.length
      && !ready.pausedGoalsOnly && !ready.meal?.pending && Number.isSafeInteger(prior.slot)
      && prior.slot>=1 && prior.slot<=99 && ready.at-prior.at>=60_000 && now-prior.at<15*60_000) {
    groupShown = hint('上次受阻已'+Math.floor((now-prior.at)/60_000)+'分。#'+prior.slot+' 未完。无停等约定时可换办法补前提。');
  }
  if (gates.includes(prefix + '_memory:write(busy)')) {
    hint(groupShown || ready?.pausedGoalsOnly ? '暂停写笔记，换轮不恢复。' : '暂停写笔记，换轮不恢复。可读，先推进当前目标。');
  } else if (!urgent && !gates.some(g => g.startsWith(prefix + '_cast:')) && gates.some(g => g.startsWith(prefix + '_chat('))) {
    hint('暂停主动公聊，勿补发或换频道。');
  }
  if (quiet && !urgent && !gates.some(g => g.startsWith(prefix + '_chat('))) {
    hint('暂缓主动搭话，仍可回应。');
  }
  // Reuse the queue sample, not an inference from a translated task label.
  // Never turn a forecast into admission, a timer, or an exclusion of fresh replies.
  const eating = running?.skill === 'eat' || q?.waiting.some(w => w.skill === 'eat');
  if (ready && eating && !meal?.pending && !warned) hint('进食已受理，等结果。');
  if (q?.waiting.some(w=>w.skill==='goto'&&w.destination))hint('已排队，勿用 now 重交');
  if (ready?.recentDenial==='mc_command' && !ready.commandBusy) hint('指令未发，先用 '+prefix+'_query 查前提，勿连发');
  if (ready?.recentDenial==='mc_goal') hint('目标未改。缺物或验收证据时先补缺口；仅在原槽或版本不明时查一次 '+prefix+'_goal {}');
  const review = ready?.admissionReview;
  const stationary = ready?.stationaryArrival;
  if (available && !review && stationary && q.observedAt===ready.at && !ready.engaging && !ready.submerged &&
      !group && !blocked?.length && !ready.pausedGoalsOnly && !mix && !ready.meal &&
      Number.isSafeInteger(stationary) && stationary > 0 && stationary <= 5) {
    hint('上次到点未位移。#'+stationary+' 未完，无停等约定就接下一步，勿重发原路。');
  }
  if (available && review && q.observedAt===ready.at && !ready.engaging && !ready.submerged &&
      !group && !blocked?.length && !ready.pausedGoalsOnly && !mix && !ready.meal &&
      review.length > 0 && review.length <= 5 && review.every(r =>
      Number.isSafeInteger(r.slot) && r.slot > 0 && r.slot <= 5 &&
      Number.isSafeInteger(r.revision) && r.revision > 0)) {
    hint(review.map(r=>'#'+r.slot).join('/')+' 前提待核。保留原槽，勿重接或结案；可先做独立准备。');
  }
  if (ready?.goalBoardFull) hint('目标已满，核对原槽，勿 add。');
  if (windowId !== undefined && !running && !q?.hold && !q?.waiting.length)
    hint('改动受阻，用完窗口且光标空再 menu_close，查询用 '+prefix+'_query');
  else if (ready?.commandBusy) hint(prefix + '_command 改动等空闲，查询用 ' + prefix + '_query');
  if (!meal?.pending && !eating) {
    if (ready?.routineItem && /^[a-z_]{1,26}$/.test(ready.routineItem)) hint('口粮候选 ' + ready.routineItem);
    else if (ready?.noRoutineFood && !urgent) hint('可用常规口粮 0');
  }
  if (windowId===undefined && steps===undefined && ready?.checkFooting && !running && !q?.waiting.length && !q?.hold) hint('赶路 goto.at 填 [x,z]，高度需实测');
  return lines.join('\n');
}

/** Accept exactly one accidental JSON string wrapper for these read selectors.
 * Leave the recorded call intact and mark the repaired receipt for replay filters.
 * Never coerce a write, free text, task, target or command. */
export function withReadSelectorRepair(name: string, handler: ToolDef['handler']): ToolDef['handler'] {
  const field = name === 'mc_help' ? 'skill' : name === 'mc_memory' ? 'action' : undefined;
  if (!field) return handler;
  const expected = field === 'skill' ? /^"[a-z][a-z0-9_]{0,55}"$/ : /^"(?:help|search|get)"$/;
  return async (args, ctx) => {
    const raw = args[field];
    if (typeof raw !== 'string' || !expected.test(raw)) return handler(args, ctx);
    const result = await handler({...args, [field]:raw.slice(1,-1)}, ctx);
    const out = typeof result === 'string' ? { text:result } : result;
    if (out.failed) return result;
    const feedback = actionFeedback(out);
    if (feedback.outcomeKind !== 'ok' && feedback.outcomeKind !== 'ok_reused') return result;
    return { ...out, feedback:{ ...feedback, code:'arguments.adjusted' } };
  };
}
