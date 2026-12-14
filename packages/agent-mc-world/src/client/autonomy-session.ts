import { ReadStreak } from './read-streak.ts';
import { ActivityPlanner, type ActivityOption, type ActivityAdvice } from './activity-planner.ts';
import { AutonomyRecoveryPolicy, type ProgressSignal } from './recovery-policy.ts';
import { IdleReadinessWakePolicy } from './idle-readiness-wake.ts';
import { includesBodyWork } from './idle-work.ts';

/** A host creates one instance per world connection and control lease.
 * The driver supplies only verified, scoped facts. No game commands, raw
 * speech, tool names, timers or model calls are interpreted here. */
export interface ObjectiveSample {
  key: string;
  instance: string;
  observedAt: number;
  expiresAt?: number;
  phase: 'active' | 'blocked' | 'deliver' | 'paused';
  progress?: number;
  target?: number;
}
export interface WorkAdvice extends ActivityAdvice {
  objective?: ObjectiveSample;
  alternative?: ObjectiveSample;
}
type Result = 'blocked' | 'unchanged' | 'advanced';
type Point = readonly number[];
const ident = (x: string) => typeof x === 'string' && /^[\w.:/#-]{1,150}$/.test(x);
const validTime = (x:number) => Number.isSafeInteger(x) && x >= 0;
const cell = (p: Point) => Array.isArray(p) && p.length === 3 &&
  p.every(x => Number.isSafeInteger(x) && Math.abs(x) <= 30_000_000);
const current = (item:ObjectiveSample, now:number) => validTime(item.observedAt)
  && now >= item.observedAt && now - item.observedAt <= 120_000
  && (item.expiresAt === undefined || (validTime(item.expiresAt) && item.expiresAt > now));
const sound = (item:ObjectiveSample, now:number) => !!item && ident(item.key) && ident(item.instance)
  && current(item,now) && ['active','blocked','deliver','paused'].includes(item.phase)
  && ((item.progress === undefined && item.target === undefined) ||
    (Number.isSafeInteger(item.progress) && Number.isSafeInteger(item.target)
      && item.progress! >= 0 && item.target! > 0 && item.progress! <= item.target!));

export class AutonomySession {
  private readonly reads=new ReadStreak({ttlMs:120_000});
  private wake = new IdleReadinessWakePolicy({initialIdleMs:10_000, retryAfterCueMs:20_000,
    recheckAfterRetryMs:25_000, maxRechecks:1});
  private policy = new AutonomyRecoveryPolicy();
  private planner = new ActivityPlanner();
  private turn = 0;
  private latest = -1;
  private scope?: string;
  private tasks: ObjectiveSample[] = [];
  private best?: number;
  private steps = 0;
  private readonly unsettled = new Set<string>();
  private readonly seen = new Set<string>();
  private readonly arrivals: number[] = [];
  private readonly positions: string[] = [];
  private route?: string;
  private lastTrip = -Infinity;
  private changedRoute = false;
  private lastAdvice?: string;
  private paused = false;
  private exhausted = false;
  private readonly recentlyReleased = new Map<string, number>();

  private renew() {
    this.reads.reset();
    this.steps = 0;
    this.lastAdvice = undefined;
    this.positions.length = 0;
    this.changedRoute = false;
    this.planner = new ActivityPlanner();
    this.policy = new AutonomyRecoveryPolicy();
    this.wake.reset();
  }

  /** Never let an older sample or another execution of the same task earn credit. */
  observe(items: readonly ObjectiveSample[], observedAt:number, now:number, partial=false, total?:number) {
    if (!validTime(observedAt) || !validTime(now) || observedAt <= this.latest ||
        observedAt > now || now-observedAt > 120_000 || items.length > 16 ||
        new Set(items.map(item=>item?.instance)).size !== items.length ||
        items.some(item=>!sound(item,now) || item.observedAt !== observedAt)) return false;
    this.latest = observedAt;
    // An absent task on a paginated page is not evidence of cancellation.
    if (partial && (!items.length || (this.focus(now) && !items.some(g=>g.instance===this.scope)))) return false;
    const retained=partial && total===this.tasks.length && items.every(g=>this.tasks.some(t=>g.instance===t.instance))
      ? this.tasks.filter(t=>current(t,now) && !items.some(g=>g.instance===t.instance)) : [];
    // Keep original sample times. A prior alternative can only be inspected.
    this.tasks = [...items.map(item=>({...item})),...retained];
    const active = this.tasks.filter(t=>t.phase !== 'paused');
    const next = active.find(t=>t.phase==='deliver') ?? active.find(t=>t.instance===this.scope) ?? active[0];
    if (next && this.scope===next.instance) {
      if (next.progress !== undefined && this.best !== undefined && next.progress > this.best) this.renew();
      if (next.progress !== undefined) this.best = Math.max(this.best ?? 0, next.progress);
    } else if (this.scope!==next?.instance) {
      this.renew();
      this.scope = next?.instance;
      this.best = next?.progress;
    }
    return true;
  }

  invalidate(now:number) {
    this.scope = this.best = undefined;
    this.tasks = [];
    this.latest = Math.max(this.latest,now);
    this.renew();
  }

  focus(now:number) {
    const goal = this.tasks.find(g=>g.instance===this.scope);
    return goal && current(goal,now) ? {...goal} : undefined;
  }

  /** A confirmed cancellation must not cause automatic re-enrolment. */
  released(key:string, now:number) {
    if (!ident(key) || !validTime(now)) return;
    this.invalidate(now);
    for (const [id,until] of this.recentlyReleased) if (until<=now) this.recentlyReleased.delete(id);
    if (this.recentlyReleased.size<64) this.recentlyReleased.set(key, now+300_000);
  }
  reconsider(key:string, now:number) {
    return this.tasks.some(t=>t.key===key && current(t,now)) ? 'already_active'
      : (this.recentlyReleased.get(key) ?? 0)>now ? 'just_released' : undefined;
  }

  inspected(selector:string,revision:string,requestId:string,now:number) {
    if (this.waiting) return;
    const state=this.reads.observe(selector,revision,requestId,now);
    if (state?.repetitive && state.streak===4) this.changedRoute=true;
    return state;
  }

  hold() { this.paused = true; this.wake.reset(); }
  get waiting() { return this.paused || this.exhausted || this.unsettled.size>0; }
  admitted(steps: readonly unknown[]) {
    if (includesBodyWork(steps)) { this.reads.reset(); this.wake.reset(); this.paused=false; }
  }
  pending(id:string) {
    if (!ident(id) || this.unsettled.size>=64) this.exhausted = true;
    else this.unsettled.add(id);
    this.wake.reset();
  }
  resolve(id:string) { this.unsettled.delete(id); }
  idle(nowMs:number, ready:boolean, busy:boolean, waitingUntilMs?:number) {
    return this.wake.sample({nowMs,ready,busy:busy || this.waiting,
      recheck:!!this.focus(nowMs) || this.steps>0,waitingUntilMs});
  }
  sample(signal:ProgressSignal) {
    return this.policy.sample({turn:++this.turn,signal:this.waiting ? {kind:'waiting'} : signal});
  }

  /** Physical effect is separate from objective progress. Independent IDs
   * prevent repeated queue lookups from changing the budget. */
  outcome(id:string, optionId:string, result:Result, now:number) {
    if (!ident(id) || !ident(optionId) || !validTime(now) || this.seen.has(id)) return;
    this.seen.add(id);
    if (this.seen.size>512) this.seen.delete(this.seen.values().next().value!);
    const focus = this.focus(now);
    if (result==='advanced') {
      this.wake.reset();
      if (!focus) this.sample({kind:'progress',evidenceId:id});
    }
    if (result!=='advanced') this.steps++;
    const advice=this.planner.plan({nowMs:now,ready:true,goal:focus && {
      id:focus.instance,progress:focus.progress,target:focus.target
    },options:[],evidence:{id,optionId,outcome:result}});
    if (advice.reason==='refresh_evidence_scope') this.planner=new ActivityPlanner();
  }

  routeReview(id:string, dimension:string, start:Point, end:Point, now:number) {
    if (!ident(id) || this.seen.has(id) || !validTime(now) ||
        !/^[a-z0-9_.-]+:[a-z0-9_./-]{1,80}$/.test(dimension) || !cell(start) || !cell(end)) return;
    if (now<this.lastTrip) return;
    if (this.route!==dimension || now-this.lastTrip>=480_000) {
      this.route=dimension;
      this.positions.length=0;
      this.changedRoute=false;
    }
    this.lastTrip=now;
    const key=end.join(',');
    const moved=start.some((x,i)=>x!==end[i]);
    const cycle=!moved || this.positions.includes(key);
    this.positions.push(key);
    if (this.positions.length>6) this.positions.shift();
    if (moved) this.wake.reset();
    if (cycle) this.changedRoute=true;
    this.outcome(id,'local',cycle?'unchanged':'advanced',now);
    if (!moved || this.waiting) return;
    while (this.arrivals.length && this.arrivals[0] <= now-480_000) this.arrivals.shift();
    if (this.arrivals.length>=2) return;
    this.arrivals.push(now);
    return cycle || this.arrivals.length>1 ? 'reassess' : 'survey';
  }

  /** Option availability comes from bodies. The ranker owns order and replan
   * criteria. Paused, expired and historical tasks never join the active set. */
  advise(now:number, options:readonly ActivityOption[], replan=false):WorkAdvice {
    const goal=this.focus(now);
    const alternative = goal && this.tasks.find(t=>t.instance!==goal.instance && current(t,now)
      && (t.phase==='active' || t.phase==='deliver'));
    if (goal?.phase==='deliver') return this.waiting
      ? {stage:'wait',reason:'occupied',stagnant:0}
      : {stage:'inspect',reason:'verify_completion_and_delivery',objective:goal,stagnant:0};
    const blocked=replan || this.steps>=2 || this.changedRoute || goal?.phase==='blocked';
    const candidates=options.map(o=>o.id==='alternative' ? {...o,available:o.available && !!alternative && blocked} : o);
    const plan = this.planner.plan({nowMs:now,ready:!this.waiting,
      goal:goal && {id:goal.instance,progress:goal.progress,target:goal.target,blocked}, options:candidates});
    return {...plan,objective:goal,alternative:alternative && {...alternative}};
  }

  /** Notify once per escalation even when the model alternates failed routes
   * and queries or uses several tools in one host turn. */
  changeNeeded(now:number) {
    if (this.waiting) return false;
    const stage=this.steps>=5 ? 'pause' : this.changedRoute || this.steps>=2 ? 'replan' : undefined;
    if (!stage || stage===this.lastAdvice || !validTime(now)) return false;
    this.lastAdvice=stage;
    return stage;
  }
}
