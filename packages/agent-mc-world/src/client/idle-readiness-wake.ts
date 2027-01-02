import { stockCheckpointHint } from '../../core/action-feedback.ts';
import { constructionChoice, prerequisiteAdvice, stockRecheckNote } from './idle-work.ts';
import type { WorldRequestFacts } from './contracts.ts';

const INITIAL_IDLE_MS = 90_000;
const RETRY_AFTER_CUE_MS = 180_000;

function leisureChoice(w: NonNullable<WorldRequestFacts['idleWork']>) {
  const solo = w.parked ?? w.solo;
  if (solo?.night) return 'night' as const;
  if (solo?.item==='fishing_rod') return 'fish' as const;
  if (solo?.item==='filled_map') return 'map' as const;
  if (solo?.item==='writable_book') return 'book' as const;
  return 'independent' as const;
}

export interface IdleReadinessSample {
  nowMs: number;
  /** This connection can receive normal body work. */
  ready: boolean;
  /** The native body owns or has accepted work. Chat and model activity do not count. */
  busy: boolean;
  /** The host has an unresolved body outcome worth checking again. */
  recheck?: boolean;
  /** A fresh preparationOpportunity is available at this sample. */
  preparation?: boolean;
  /** A host-attested bounded wait which currently owns the activity. A
   * background timer, such as a furnace ETA, is not an exclusive wait. */
  waitingUntilMs?: number;
}

export type IdleReadinessCue = 'initial' | 'retry' | 'recheck';

export interface IdleReadinessWakeOptions {
  /** Time without native body work before the first cue. Defaults to 90 seconds. */
  initialIdleMs?: number;
  /** Time after the first cue before the single retry. Defaults to 180 seconds. */
  retryAfterCueMs?: number;
  /** Minimum interval for further cues when the host requests a recheck. */
  recheckAfterRetryMs?: number;
  /** Keep a recheck bounded in hosts which cannot establish repeated progress. */
  maxRechecks?: number;
}

/** Measures one quiet period per ready connection. The host chooses what to do with a cue. */
export class IdleReadinessWakePolicy {
  /** One extra decision per quiet period, backed by current item evidence. Never dispatches work. */
  preparationOpportunity(facts: WorldRequestFacts | null | undefined, now: number): string | undefined {
    const w=facts?.idleWork, r=facts?.readiness, q=facts?.liveQueue, b=facts?.performanceActivity;
    if (!w?.preparation || r?.stockCheckpoint || this.preparationIssued || !this.retryIssued || this.idleSinceMs == null
        || !Number.isFinite(now) || now-this.idleSinceMs<80_000 || !facts?.world?.key
        || b?.mode!=='idle' || !b.scopeId || b.inventoryRecovery || b.parkedBoatId!=null
        || !Number.isFinite(b.observedAt) || b.observedAt<this.idleSinceMs || b.observedAt>now || now-b.observedAt>10_000
        || w.sampledAtMs!==b.observedAt || r?.at!==b.observedAt || q?.observedAt!==b.observedAt
        || q.running!==null || q.hold!==null || q.waiting?.length!==0 || r.engaging || r.escaping
        || r.commandBusy || r.windowId!=null || r.submerged || r.pausedGoalsOnly || r.collaboration
        || r.meal || w.meal || w.furnace || w.project || w.goal?.isBuild || w.blockedBuild || w.parked
        || w.intention || w.bodyReady || w.collaborationWait || w.projectHold || w.recheck) return;
    const p=w.preparation;
    const focus=w.goal ? '保留原目标 #'+w.goal.slot+'，' : '';
    const example=p.steps.length ? '可选 mc_do 步骤 '+JSON.stringify(p.steps.slice(0,2))+'。' : '';
    return focus+'条件未变不重查。若有持续自主授权且无等待约定，优先解决可验证的前提。'+p.note+example+
      '若条件不符换一件能独立收尾的事，按实际结果再续原目标。';
  }

  private preparationIssued = false;
  private recoveryIndex = 0;
  private recoveryScope?:string;
  /**
   * Use an existing host decision, including a regular tick, without starting
   * another timer, another model call or any body action. Time spent with an
   * explicit hold does not count. Only return a closed, non-executable hint.
   */
  continuingChoice(facts: WorldRequestFacts | null | undefined, now=Date.now()) {
    const b = facts?.performanceActivity, w = facts?.idleWork, q = facts?.liveQueue, r = facts?.readiness;
    if (!this.retryIssued || this.idleSinceMs == null || this.recoveryIndex < 1 || !b || !w || !r || !q
        || !this.recoveryScope || this.recoveryScope !== JSON.stringify([facts?.world?.key,b.scopeId])
        || b.mode!=='idle' || b.inventoryRecovery || b.parkedBoatId!=null || !Number.isFinite(now-b.observedAt)
        || now<b.observedAt || now-b.observedAt>10_000 || b.observedAt-this.idleSinceMs<120_000
        || b.observedAt!==r.at || r.at!==w.sampledAtMs || r.at!==q.observedAt
        || r.windowId!=null || r.engaging || r.escaping || r.commandBusy || r.meal || r.submerged
        || r.gates?.some(g=>(g.tool==='mc_do'||g.tool==='do')&&(g.busy||g.occupied||(g.until??0)>now))
        || q.hold!==null || q.running!==null || q.waiting?.length!==0 || w.furnace || w.meal
        || w.admissionReview?.length || w.projectHold || w.recheck) return;
    const partner = w.collaborationWait ?? r.collaboration;
    if (partner && partner.phase!=='defer') return;
    if (w.goal && !r.pausedGoalsOnly && !partner) return w.preparation ? 'prepare' as const : 'progress' as const;
    if (!w.inactiveMix && !w.parked && !w.obstacle && !partner && !w.independentWhileDeferred?.length) return;
    return leisureChoice(w);
  }
  /**
   * Optional autonomous host escalation after routine reminders stop. Spend a
   * bounded budget on the *body* clock, not on changing prompts or goal edits.
   * Caller must respect operator stops, exclusive waits and worker ownership.
   */
  takeIdleRecovery(facts: WorldRequestFacts | null | undefined, now: number, canExplore = false, continuous = false) {
    // One-shot consumers keep the original three attempts. Persistent owners
    // may re-evaluate on an existing heartbeat, at most once per 12 minutes.
    const renewal = this.recoveryIndex >= 3 && continuous ? this.continuingChoice(facts,now) : undefined;
    const delay = renewal ? 720_000 : [120_000, 300_000, 600_000][this.recoveryIndex];
    const b=facts?.performanceActivity, w=facts?.idleWork, r=facts?.readiness, q=facts?.liveQueue;
    if (!delay || !this.retryIssued || this.recheckAfterRetryMs===undefined || this.maxRechecks===0 ||
        this.idleSinceMs==null || this.lastCueAtMs==null || !Number.isFinite(now) ||
        !facts?.world?.key || !b?.scopeId || b.mode!=='idle' || b.inventoryRecovery || b.parkedBoatId!=null ||
        !Number.isFinite(b.observedAt) || now<b.observedAt || now-b.observedAt>10_000 ||
        b.observedAt-this.idleSinceMs<delay || b.observedAt-this.lastCueAtMs<(renewal ? delay : 60_000) ||
        !w || w.sampledAtMs!==b.observedAt || w.furnace || w.meal ||
        !r || r.at!==b.observedAt || r.engaging || r.escaping || r.commandBusy || r.submerged ||
        r.meal || r.windowId!=null || r.gates?.some(g=>(g.tool==='mc_do'||g.tool==='do') && (g.busy || g.occupied || (g.until??0)>now)) ||
        !q || q.observedAt!==b.observedAt || q.running!==null || q.hold!==null || q.waiting?.length!==0) return;
    const partner=w.collaborationWait ?? r.collaboration;
    if (partner && partner.phase!=='defer') return;
    if (r.stockCheckpoint && !partner) {
      const review=stockCheckpointHint(r,now);
      if (!review || !w.goal || r.stockCheckpoint.slot!==w.goal.slot || r.stockCheckpoint.revision!==w.goal.revision
          || r.pausedGoalsOnly || r.blockedGoalsOnly?.length || r.inactiveMixGoals || w.admissionReview?.length) return;
      this.lastCueAtMs=b.observedAt;
      this.recoveryScope=JSON.stringify([facts.world.key,b.scopeId]);
      return {attempt:++this.recoveryIndex, note:'遵守停手和等候约定。'+review};
    }
    // Absence of a goal in filtered facts proves nothing. Only a positive
    // same-sample empty-board reading can extend continuous play. Share the
    // existing 120/300 s budget. No polling, no dispatch, no renewal.
    const after=w.solo?.afterTask;
    const free=after!==undefined;
    if (free && (!continuous || !Number.isSafeInteger(after) || after<=0 || this.recoveryIndex>=2
        || (this.recoveryScope && this.recoveryScope!==JSON.stringify([facts.world.key,b.scopeId]))
        || partner || w.goal || w.preparation || w.recheck || w.intention || w.project || w.bodyReady
        || w.blockedBuild || w.projectHold || w.parked || w.obstacle || w.inactiveMix
        || w.admissionReview?.length || w.independentWhileDeferred?.length || r.afterBlock
        || r.goalBoardFull || r.pausedGoalsOnly || r.blockedGoalsOnly?.length
        || r.admissionReview?.length || r.inactiveMixGoals)) return;
    // A verified comparison can inform the existing bounded recovery pulses
    // without equating a revised, still-blocked goal with free time.
    if (w.recheck?.stock && !w.project) {
      const note = stockRecheckNote(w);
      if (!note || partner || r.pausedGoalsOnly || w.parked || w.goal || w.admissionReview?.length
        || w.intention || w.bodyReady || w.blockedBuild || w.projectHold || w.obstacle || w.inactiveMix
        || w.independentWhileDeferred?.length || w.preparation) return;
      this.lastCueAtMs=b.observedAt;
      this.recoveryScope=JSON.stringify([facts.world.key,b.scopeId]);
      return {attempt:++this.recoveryIndex, note:'遵守停手和等候约定。'+note+
        '若被困，先换路线或核实本服允许的返程方式，按实际位移确认。'};
    }
    if (!free && !w.goal && !w.project && !w.obstacle && !w.inactiveMix && !w.preparation && !w.parked &&
        !w.admissionReview?.length && !w.independentWhileDeferred?.length && !w.blockedBuild && !partner && !w.bodyReady) return;
    const prep=w.preparation;
    const steps=prep?.steps.slice(0,2);
    const focus=free?'任务 #'+after+' 已结束，当前目标板为空，不自动恢复已撤销目标。':
      partner?'队友尚未就绪，保留约定，不重发邀请。':
      w.goal?'保留 #'+w.goal.slot+'，同一步没有身体进展。':
      w.inactiveMix?'保留暂停与受阻项。补前提无须新开或恢复目标，槽位占用不代表约好等人。':
      '保留暂缓事项，未见变化不重复验收。';
    const choice = renewal ?? (!w.goal && !partner ? leisureChoice(w) : undefined);
    const option=steps?.length && !partner && !r.pausedGoalsOnly
      ? '按当前库存可选 mc_do '+JSON.stringify({steps})+'。'
      : choice==='night'?'天黑了，若有可用床先睡，或在安全处整理补给。'
      : choice==='map'?'手边有地图，补绘一处空白，按实际新增像素验收。'
      : choice==='book'?'手边有书与笔，记一条亲自走通的路，保留原页。'
      : choice==='progress'?'先做当前目标下一步；前提不符就解决一个前提，不重登记。'
      : choice==='fish'?'有钓竿，可在安全水边补一份口粮。'
      : canExplore && this.recoveryIndex%2===0
        ? '可选 mc_do {"explore":{"distance":24,"goal":"核实一条安全返程路线"}}，按实到位置验收。'
        : '从最近确认的安全地标选一个，按 walkOnly 实走一段或就近补齐一项缺料。';
    this.lastCueAtMs=b.observedAt;
    this.recoveryScope=JSON.stringify([facts.world.key,b.scopeId]);
    return {attempt:++this.recoveryIndex, note:focus+'若有持续自主权限且无停手或原地等候约定，换一件可独立验收的事。'+option};
  }
  private workSample?: {key:string;at:number;count:number;measurement?:string};
  private idleStreak?: {scope:string;at:number;count:number;goalCompleted?:string;measurement?:string};

  /** Separate from the wake timer. Dispatch, a short walk, chat and a
   * transient busy sample cannot by themselves prove a construction effect.
   * Called only when a host has already elected to deliver a cue. */
  followThrough(facts:WorldRequestFacts | undefined | null, now:number) {
    const body=facts?.performanceActivity, r=facts?.readiness, w=facts?.idleWork, q=facts?.liveQueue;
    if (!facts?.world?.key || body?.mode!=='idle' || !body.scopeId || body.inventoryRecovery || body.parkedBoatId!=null
      || !Number.isFinite(now) || !Number.isFinite(body.observedAt) || now<body.observedAt || now-body.observedAt>10000
      || !w || w.sampledAtMs!==body.observedAt || w.meal || w.parked || w.furnace || w.intention || w.bodyReady
      || r?.at!==body.observedAt || r.pausedGoalsOnly || r.collaboration || r.engaging || r.submerged || r.escaping
      || r.meal || r.commandBusy || r.windowId!=null || q?.observedAt!==body.observedAt
      || q.hold!==null || q.running!==null || q.waiting?.length!==0) return;
    const goal=w.goal ?? w.projectHold ?? w.recheck ?? w.obstacle ?? w.blockedBuild;
    if (!goal || !Number.isSafeInteger(goal.slot) || !Number.isSafeInteger(goal.revision)) return;
    const p=w.project;
    if (p && (p.slot!==goal.slot || p.revision!==goal.revision)) return;
    const scope=JSON.stringify([facts.world.key,body.scopeId]);
    const key=JSON.stringify([facts.world.key,body.scopeId,goal.slot,goal.revision,w.goal?.completed,w.goal?.next,!!w.goal]);
    const measurement=p?.measurement && JSON.stringify(p.measurement);
    const last=this.workSample;
    if (last && body.observedAt<=last.at) return;
    const measuredProgress=Boolean(measurement && last?.measurement && measurement!==last.measurement);
    const same=Boolean(last && key===last.key && body.observedAt-last.at<=300_000 && !measuredProgress);
    const count=same?last!.count+1:1;
    this.workSample={key,at:body.observedAt,count,measurement:measurement??(same?last?.measurement:undefined)};

    // Also track continuous zero-body-progress idle streaks across goal edits/slot switches
    // so rewriting goal text or toggling slots without dispatching body work cannot hide a stall.
    const prevStreak=this.idleStreak;
    const goalCompleted=w.goal ? `${goal.slot}:${w.goal.completed}` : undefined;
    const completedAdvanced=Boolean(
      w.goal && prevStreak?.goalCompleted?.startsWith(`${goal.slot}:`)
      && w.goal.completed > Number(prevStreak.goalCompleted.slice(prevStreak.goalCompleted.indexOf(':') + 1)),
    );
    const streakMeasuredProgress=Boolean(measurement && prevStreak?.measurement && measurement!==prevStreak.measurement);
    const sameScope=Boolean(prevStreak && scope===prevStreak.scope && body.observedAt-prevStreak.at<=300_000
      && !completedAdvanced && !streakMeasuredProgress);
    const streakCount=sameScope?prevStreak!.count+1:1;
    this.idleStreak={scope,at:body.observedAt,count:streakCount,goalCompleted,
      measurement:measurement??(sameScope?prevStreak?.measurement:undefined)};

    if (r.stockCheckpoint) {
      const note=stockCheckpointHint(r,now);
      if (!note || !w.goal || goal.slot!==r.stockCheckpoint.slot || goal.revision!==r.stockCheckpoint.revision
          || (count===1 && streakCount<2)) return;
      return {slot:goal.slot,revision:goal.revision,observations:count===1?streakCount:count,note};
    }
    if (count===1) {
      if (streakCount<2) return;
      return {
        slot: goal.slot,
        revision: goal.revision,
        observations: streakCount,
        note: '连续空闲期间多次调整目标或只读观察，身体仍还没有推进凭证。若无需原地死等未响应的同伴或外部消息，立即用 mc_do 执行一个当前可独立推进并验收的身体动作；若确需等待，请记录恢复条件后转做其他可执行事项。',
      };
    }
    const waitingForPartner = Boolean(w.goal && /等待.*(?:到达|确认|回应|会合)|等.*队友|结伴|共同/u.test(`${w.goal.next} ${w.goal.text}`));
    const note=p
      ? (count===2?'同一工程尚无新的进度确认，换施工面或解决缺料。'+p.other
        :'保留工程与验收点。先换可达缺格或备料，现场未变勿原样重试。')
      : waitingForPartner
        ? '协作搭档迟迟未到且身体尚无推进凭证。若未与真人明确约定原地死等，不要继续蹲在集合点空等；先用 mc_goal block 或 pause 记录恢复条件，立即用 mc_do 转做一件可独立完成并验收的单人事项。'
      : (count===2
        ? '同一步还没有推进凭证。选一个可验证的前置动作，受阻则记录恢复条件，换具体方法。'
        : '同一步还没有推进凭证。不要继续原地等待或只做只读观察；立即换具体方法用 mc_do 推进可验证动作，或记录恢复条件后改做另一项可独立完成的事。');
    return {slot:goal.slot, revision:goal.revision, observations:count, note};
  }

  /** Invalidate across an explicit stop, different body, or verified effect. */
  clearFollowThrough() { this.workSample=undefined; this.idleStreak=undefined; }

  private idleSinceMs: number | null = null;
  private lastCueAtMs: number | null = null;
  private retryIssued = false;
  private rechecks = 0;
  private firstRefusal: number | null = null;
  private retryEdge: number | null = null;
  private lastRecovery: number | null = null;
  private readonly initialIdleMs: number;
  private readonly retryAfterCueMs: number;
  private readonly recheckAfterRetryMs: number | undefined;
  private readonly maxRechecks: number;

  constructor(options: IdleReadinessWakeOptions = {}) {
    this.initialIdleMs = options.initialIdleMs ?? INITIAL_IDLE_MS;
    this.retryAfterCueMs = options.retryAfterCueMs ?? RETRY_AFTER_CUE_MS;
    this.recheckAfterRetryMs = options.recheckAfterRetryMs;
    this.maxRechecks = options.maxRechecks ?? Infinity;
    if (!Number.isSafeInteger(this.initialIdleMs) || this.initialIdleMs < 1) {
      throw new RangeError('initialIdleMs must be a positive integer');
    }
    if (!Number.isSafeInteger(this.retryAfterCueMs) || this.retryAfterCueMs < 1) {
      throw new RangeError('retryAfterCueMs must be a positive integer');
    }
    if (this.recheckAfterRetryMs !== undefined
      && (!Number.isSafeInteger(this.recheckAfterRetryMs) || this.recheckAfterRetryMs < this.retryAfterCueMs)) {
      throw new RangeError('recheckAfterRetryMs must be an integer at least as large as retryAfterCueMs');
    }
    if (options.maxRechecks !== undefined && (!Number.isSafeInteger(this.maxRechecks) || this.maxRechecks < 0)) {
      throw new RangeError('maxRechecks must be a nonnegative integer');
    }
  }

  /** Also call when a connection changes, or when body work begins between samples. */
  reset(): void {
    this.idleSinceMs = null;
    this.lastCueAtMs = null;
    this.retryIssued = false;
    this.rechecks = 0;
    this.preparationIssued = false;
    this.recoveryIndex = 0;
    this.recoveryScope = undefined;
    this.clearRefusals();
    this.lastRecovery = null;
  }

  /** A new directed conversation invalidates the previous outbound draft. */
  clearRefusals(): void {
    this.firstRefusal = this.retryEdge = null;
  }

  /** A rejected retry is new evidence of a stuck plan, not body work.
   * Two refusals can buy one fresh decision, never a timer-driven poll. */
  noteRefusal(nowMs: number): void {
    if (!Number.isFinite(nowMs) || this.idleSinceMs == null || nowMs < this.idleSinceMs
      || this.lastRecovery != null && nowMs - this.lastRecovery < 120_000) return;
    if (this.firstRefusal == null || nowMs < this.firstRefusal || nowMs - this.firstRefusal > 90_000) {
      this.firstRefusal = nowMs;
      this.retryEdge = null;
    } else if (this.retryEdge == null) this.retryEdge = nowMs;
  }

  /**
   * An optional host decision, never a command. A paused project alone isn't
   * enough. Require simultaneous native, readiness, board and empty queue
   * readings. The first retry can already offer a concrete choice. A single
   * later check uses the existing sample budget, not a recurring timer.
   */
  parkedOpportunity(facts: WorldRequestFacts | null | undefined, nowMs: number, canExplore = false) {
    if (this.lastCueAtMs === null || this.idleSinceMs === null
      || !Number.isFinite(nowMs) || nowMs < this.lastCueAtMs || this.rechecks > 0) return;
    const body = facts?.performanceActivity, work = facts?.idleWork, q = facts?.liveQueue, r = facts?.readiness;
    if (!facts?.world?.key || body?.mode !== 'idle' || !body.scopeId || body.inventoryRecovery || body.parkedBoatId != null
      || !Number.isFinite(body.observedAt) || nowMs < body.observedAt || nowMs - body.observedAt > 10_000
      || !work || work.sampledAtMs !== body.observedAt || work.meal || work.goal || work.furnace
      || work.intention || work.bodyReady
      || !r || r.at !== body.observedAt || r.afterBlock
      || r.collaboration || r.meal || r.engaging || r.submerged || r.escaping || r.commandBusy || r.windowId != null
      || q?.observedAt !== body.observedAt || q.hold !== null || q.running !== null || q.waiting?.length !== 0) return;
    // One re-evaluation on the existing budget. Do not repeat the original
    // failure or require another state change just to check a prerequisite.
    const ids = r.blockedGoalsOnly;
    const multi = ids && ids.length>1 && ids.length<=5 && new Set(ids).size===ids.length
      && ids.every(n=>Number.isSafeInteger(n) && n>0 && n<100)
      && work.projectHold && work.obstacle && ids.includes(work.projectHold.slot) && ids.includes(work.obstacle.slot);
    if (!r.pausedGoalsOnly && work.project && (work.recheck && !ids?.length
      || !work.recheck && (multi || !work.projectHold && ids?.length===1 && ids[0]===work.project.slot))) {
      const advice = constructionChoice(work, true);
      if (advice) return {advice, due:this.retryIssued && body.observedAt-this.idleSinceMs>=120_000};
    }
    if (work.blockedBuild) return;
    // No recorded failure is a pause. A different route is eligible only
    // when every slot is explicitly blocked/paused with zero active goals.
    const blocked = !work.parked && !r.pausedGoalsOnly && work.obstacle && r.blockedGoalsOnly;
    const parked = !work.obstacle && r.pausedGoalsOnly && !r.blockedGoalsOnly?.length && work.parked;
    const mixed = !work.parked && !work.obstacle && !r.pausedGoalsOnly && !r.blockedGoalsOnly?.length
      && work.inactiveMix && r.inactiveMixGoals;
    if (!blocked && !parked && !mixed) return;
    const due = this.retryIssued && body.observedAt-this.idleSinceMs >= 120_000;
    if (mixed) {
      const { paused, blocked: blk } = mixed;
      const all = [...paused, ...blk];
      if (!paused.length || !blk.length || all.length > 5
        || !all.every(n => Number.isSafeInteger(n) && n > 0 && n < 100)) return;
      const lead = `${paused.map(n => '#' + n).join('/')} 暂停、${blk.map(n => '#' + n).join('/')} 受阻`;
      const ob = work.inactiveMix!.obstacle;
      const obHint = ob && blk.includes(ob.slot) && Number.isSafeInteger(ob.revision) && ob.revision >= 1
        ? `先核对 #${ob.slot} v${ob.revision} 是否有新变化；${prerequisiteAdvice(ob.reason)}`
        : '';
      return {
        due,
        advice: `${lead}，当前无进行中目标，先保留原目标。${obHint}若条件未变且无停手或等候约定，另选一件可独立验收的小事开始做（缺方向可查一次 mc_options {"intent":"inspire"}）。`,
      };
    }
    const slots = blocked || work.parked!.slots;
    const { item, night } = work.parked ?? {};
    if (!Array.isArray(slots) || !slots.length || slots.length > 5 ||
      !slots.every(n => Number.isSafeInteger(n) && n > 0 && n < 100)) return;
    const lead = slots.map(n => '#' + n).join('/');
    // On retries the host can send only this advice, without the original
    // context. A blocked goal is not a request to start a new journey.
    if (blocked) {
      const b = work.obstacle!;
      if (!slots.includes(b.slot) || !Number.isSafeInteger(b.revision) || b.revision < 1) return;
      return { due, advice: lead + ' 受阻，先保留。没新证据不重复结案或原地重扫。'
        + `先核对 #${b.slot} v${b.revision} 的阻碍。${prerequisiteAdvice(b.reason)}`
        + '已试过且条件没变时，可推进另一项可验收的小事，保留恢复条件。' };
    }
    const advice = night
      ? '现在是夜里。若有床且允许睡觉，可安全入睡，或在掩体内备好下一次出门的口粮和工具。按实际结果核对。'
      : item === 'fishing_rod' ? '有钓竿。若附近有安全水边，可钓一份口粮，按渔获验收。'
      : item === 'filled_map' ? '有地图。可补绘一段安全边界，按实际新增的图面核对。'
      : item === 'writable_book' ? '有书与笔。可把亲自确认的地标和返程线索写入游戏内的书。'
      : canExplore ? '可选一条不破坏建筑的返程路线，找出入口。适合短探时可用 mc_do {"explore":{"distance":24,"goal":"核实附近一处可通行的路口作为返程地标"}}，按实到位置和所见验收。'
      : '可从已知地标选一处，用 walkOnly 实走一段安全的返程路，按实际到达的位置验收。';
    return { advice: lead + ' 继续暂存。' + advice, due };
  }

  sample({ nowMs, ready, busy, recheck, preparation, waitingUntilMs }: IdleReadinessSample): IdleReadinessCue | null {
    if (!ready || busy) {
      this.reset();
      return null;
    }
    if (!Number.isFinite(nowMs)) return null;
    if (typeof waitingUntilMs === 'number' && Number.isFinite(waitingUntilMs) && waitingUntilMs > nowMs) {
      this.reset();
      return null;
    }
    this.idleSinceMs ??= nowMs;
    if (this.lastCueAtMs === null) {
      if (nowMs - this.idleSinceMs < this.initialIdleMs) return null;
      this.lastCueAtMs = nowMs;
      return 'initial';
    }
    const elapsedMs = nowMs - this.lastCueAtMs;
    if (this.retryIssued) {
      if (this.retryEdge != null && this.recheckAfterRetryMs !== undefined
        && nowMs >= this.retryEdge && nowMs - this.retryEdge < 90_000
        && elapsedMs >= this.recheckAfterRetryMs) {
        this.lastRecovery = this.lastCueAtMs = nowMs;
        this.clearRefusals();
        return 'recheck';
      }
      const prepare = preparation && !this.preparationIssued && nowMs-this.idleSinceMs>=80_000;
      if ((!recheck && !prepare) || this.rechecks >= this.maxRechecks || this.recheckAfterRetryMs === undefined
        || elapsedMs < this.recheckAfterRetryMs) return null;
      this.lastCueAtMs = nowMs;
      this.rechecks++;
      if (prepare) this.preparationIssued = true;
      return 'recheck';
    }
    if (elapsedMs < this.retryAfterCueMs) return null;
    this.retryIssued = true;
    this.lastCueAtMs = nowMs;
    return 'retry';
  }
}
