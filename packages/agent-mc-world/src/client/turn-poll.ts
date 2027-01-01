/**
 * Advisory read metadata. The host still delivers every result. Compare
 * progress only between matching keys in one uninterrupted single-read turn.
 * An event subscription is not evidence of progress, let alone completion.
 *
 * The agent-mc/v1 projections below are shared with the original client
 * travel-poll contract. Other bodies map their evidence onto the same
 * observation, subscription and distance primitives. The caller
 * supplies a SHA-256 function so the rules have no host runtime dependencies.
 */
import { DecisionReadoutWindow } from './decision-readout.ts';
import {remainingTravelDistance} from '../contracts/travel-distance.ts';

export interface TurnPollSignals {
  backgroundPoll?: {key: string; progress: number};
  repeatReadKey?: string;
  pendingEventKey?: string;
}

export interface TurnPollScope {
  scope: string;
  realm?: string;
  world?: string;
}

export interface RunningTaskRead {
  /** The attachment which owns both the observation and the event stream. */
  run: string;
  scope: TurnPollScope;
  /** True only for a queued job whose terminal result will wake this host. */
  emitsTerminalEvent: boolean;
  observedAt: number;
  id: string | number;
  stepIndex: number;
  skill: string;
  /** Include any additional state that can change the choice of next action. */
  context: unknown;
  travel?: {
    destination: readonly number[];
    position?: {x:number; y?:number; z:number};
  };
}

type Dict = Record<string, unknown>;
function object(value: unknown): Dict | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Dict : undefined;
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  const record = object(value);
  return record ? Object.fromEntries(Object.keys(record).sort().map(k => [k, canonical(record[k])])) : value;
}

function fresh(at: unknown, now: number) {
  return Number.isFinite(now) && typeof at === 'number' && at <= now + 1000 && at >= now - 5000;
}

// A complete page can have zero visible targets. Keep this narrow exception
// separate from ordinary full reads: neighbouring cells can still be useful,
// and a poll key never suppresses or replaces the original observation.
function blindPage(args: Dict, data?: Dict) {
  if (args.mode !== 'sites' || args.detail !== 'full' || args.cursor != null
    || data?.source !== 'client-visible-world' || data.kind !== 'sites' || data.status !== 'partial'
    || data.next_safe_read != null || data.next_cursor != null) return;
  const coverage = object(data.coverage), world = object(data.world)?.key;
  const feet = object(data.frame)?.feet;
  const requested = args.sites, sites = data.sites;
  if (typeof world !== 'string' || !world.trim() || !Array.isArray(feet) || feet.length !== 3
    || !feet.every(Number.isSafeInteger) || !Array.isArray(requested) || requested.length === 0
    || !Array.isArray(sites) || sites.length !== requested.length
    || coverage?.requestedSites !== sites.length || coverage.unknownTargets !== sites.length
    || coverage.observedTargets !== 0 || coverage.remainingCount !== 0) return;
  for (let i=0;i<sites.length;i++) {
    const target = object(sites[i]), at = target?.at, cell = requested[i];
    if (target?.target !== null || !Array.isArray(at) || !Array.isArray(cell) || cell.length !== 3 || at.length !== 3
      || !at.every((n,j)=>Number.isSafeInteger(n) && n===cell[j])) return;
  }
  return {world, feet, requested};
}

function validScope(run: string, scope?: TurnPollScope): scope is TurnPollScope & {world:string} {
  return [run, scope?.scope, scope?.world].every(v => typeof v === 'string' && v.trim().length > 0);
}

export function createTurnPoll(sha256: (data:string) => string) {
  return createPollChecks(sha256).ports;
}

function createPollChecks(sha256:(data:string)=>string) {
  const keyOf = (parts: unknown[]) => sha256(JSON.stringify(parts));

  function observationKey(run: string, scope: TurnPollScope, args: Dict, anchor: unknown) {
    if (!validScope(run, scope) || !Array.isArray(anchor) || anchor.length !== 3 ||
        !anchor.every(Number.isSafeInteger)) return;
    return keyOf([run, scope.scope, scope.realm, scope.world, canonical(args), anchor]);
  }

  // Exclude motion/time fields from the subscription. Keep the entire
  // remaining step, waiting list and last result as part of its identity.
  function subscription(run: string, scope: TurnPollScope, step: Dict, waiting: unknown[], last: unknown) {
    return keyOf([run, scope.scope, scope.realm, scope.world, canonical(step), canonical(waiting), canonical(last)]);
  }

  function distancePoll(identity: unknown[], target: unknown, pos?: Dict) {
    if (!validTarget(target) || typeof pos?.x !== 'number' || typeof pos.z !== 'number') return;
    const sample=remainingTravelDistance(target,pos.x,pos.y,pos.z);
    if (!sample || !Number.isFinite(sample.distance) || sample.distance < 8) return;
    const key=keyOf(sample.metric==='xz' ? identity : [...identity,'xyz']);
    return {key, progress: -Math.floor(sample.distance / 2)};
  }

  function validTarget(target: unknown): target is number[] {
    return Array.isArray(target) && [2, 3].includes(target.length) && target.every(Number.isFinite);
  }

  /** Only call for a verified read of the currently running step. A backend
   * with no guaranteed terminal event must keep its original result visible
   * without registering a background wait, even when position is changing. */
  function runningTaskPoll(read: RunningTaskRead, now = Date.now()): TurnPollSignals | undefined {
    const {run, scope, id, stepIndex, skill, context, travel} = read;
    if (!validScope(run, scope) || read.emitsTerminalEvent !== true || !fresh(read.observedAt, now)
        || !(typeof id === 'string' ? id.trim() : Number.isSafeInteger(id) && id >= 0)
        || !Number.isSafeInteger(stepIndex) || stepIndex < 0 || typeof skill !== 'string' || !skill.trim()
        || (travel && !validTarget(travel.destination))) return;
    const step = {id, stepIndex, skill, context, destination: travel?.destination};
    const key = subscription(run, scope, step, [], null);
    if (travel?.position) {
      if (!Number.isFinite(travel.position.x) || !Number.isFinite(travel.position.z)
          || (travel.position.y!==undefined&&!Number.isFinite(travel.position.y))) return;
      const backgroundPoll = distancePoll([key, 'distance'], travel.destination, travel.position);
      if (backgroundPoll) return {backgroundPoll};
    }
    return {pendingEventKey: key};
  }

  // The host compares *two* matching reads within one wake. A single observation,
  // elapsed time, or an old receipt cannot establish that the body is advancing.
  function travelPoll(run: string, name: string, args: Dict, reply: {
    failed?: boolean; data?: unknown; meta?: unknown;
  }, readQueue: () => unknown, now = Date.now()) {
    if (!run || reply.failed || args.cursor != null) return;
    const data = object(reply.data);
    const blind = name === 'mc_observe' ? blindPage(args, data) : undefined;
    if (args.detail === 'full' && !blind) return;
    let fingerprint: unknown;
    if (name === 'mc_queue') {
      if (args.taskId != null || data?.protocol !== 'agent-mc/task-queue-read/v1') return;
      fingerprint = data.last;
    } else if (blind) {
      fingerprint = ['blind-sites', canonical(args)];
    } else if (name === 'mc_observe') {
      if (data?.changed !== false || data.next_safe_read || data.next_cursor || data.status === 'invalid_arguments') return;
      fingerprint = [args, data.query_anchor];
    } else if (name === 'mc_memory' && (args.action === 'get' || args.action === 'search')) {
      const memory = object(object(reply.meta)?.gameMemory);
      if (!memory?.scopeKey || memory.nextOffset != null) return;
      const entries = args.action === 'get' ? [memory.entry] : memory.entries;
      if (!Array.isArray(entries) || entries.some(e => typeof e?.id !== 'string' || !Number.isInteger(e.revision))) return;
      fingerprint = [args, memory.scopeKey, memory.total, entries.map(e => [e.id, e.revision])];
    } else return;

    const queue = object(name === 'mc_queue' ? data?.current : readQueue());
    const active = object(queue?.running);
    const travel = object(active?.travel), pos = object(active?.pos);
    const target = travel?.destination;
    if (!queue || queue.hold || !fresh(queue.observedAt, now)
        || !active || !Number.isSafeInteger(active.id) || !Number.isSafeInteger(active.stepIndex)
        || !Array.isArray(queue.waiting)) return;
    // Compare verified units only within one unchanged task, step and target count.
    // The host requires a strict increase over a prior sample before yielding.
    const count = object(active.count);
    if (name === 'mc_queue' && (active.skill === 'tunnel' || active.skill === 'collect')
        && typeof count?.done === 'number' && Number.isSafeInteger(count.done)
        && typeof count.total === 'number' && Number.isSafeInteger(count.total)
        && count.done >= 0 && count.done < count.total) {
      const key = keyOf([run, 'count', active.id,
        active.stepIndex, active.skill, count.total, queue.waiting, fingerprint]);
      return { key, progress: count.done };
    }
    if (!travel?.dimension) return;
    if (blind) {
      // Do not treat a distant, unrelated order or a stale position as
      // progress towards the inspected cells. The host still needs two
      // samples of this exact step and an improvement in distance.
      if (active.skill !== 'goto' || travel.dimension !== blind.world || !validTarget(target)
        || typeof data?.observedAt !== 'string' || !fresh(Date.parse(data.observedAt), now)
        || !pos || typeof pos.x !== 'number' || typeof pos.z !== 'number'
        || Math.hypot(pos.x-blind.feet[0],pos.z-blind.feet[2]) > 3
        || !blind.requested.every(at=>Math.hypot(at[0]-target[0]!,at[2]-target[target.length-1]!)<=3
          && (target.length===2 || Math.abs(at[1]-target[1]!)<=3))) return;
    }
    return distancePoll([run, active.id, active.stepIndex, travel.dimension, target, queue.waiting, fingerprint], target, pos);
  }

  // This key identifies a read scope, never equivalence of its contents. The
  // original observations and every changed field remain available to the host.
  function repeatReadKey(run:string,name:string,args:Dict,reply:{failed?:boolean;data?:unknown},
    scope?:TurnPollScope) {
    if (!run || name!=='mc_observe' || reply.failed || !scope?.world?.trim() || !scope.scope || args.cursor!=null) return;
    const data=object(reply.data), anchor=data?.query_anchor;
    const blind=blindPage(args,data);
    if (blind && blind.world===scope.world) return observationKey(run,scope,args,blind.feet);
    if ((args.detail ?? 'summary')!=='summary') return;
    if (!data || (data.detail ?? 'summary')!=='summary' || data.next_safe_read!=null || data.next_cursor!=null
      || !['complete','partial','unchanged','throttled','reused','ok'].includes(String(data.status))
      || !Array.isArray(anchor) || anchor.length!==3 || !anchor.every(Number.isSafeInteger)) return;
    return observationKey(run, scope, {...args, detail:'summary'}, anchor);
  }

  // Only queued native view jobs produce a later minecraft.analysis terminal
  // event. Cached frames, completed analyses and free-form messages do not.
  function pendingEventKey(run:string,name:string,reply:{failed?:boolean;meta?:unknown}) {
    if (!run || name!=='mc_review_view' || reply.failed) return;
    const a=object(object(reply.meta)?.analysis);
    if (!a || a.kind!=='view' || (a.status!=='accepted' && a.status!=='running') || a.endedAt!=null
      || typeof a.acceptedAt!=='string' || !Number.isFinite(Date.parse(a.acceptedAt))
      || typeof a.jobId!=='string' || !a.jobId.trim()) return;
    return keyOf([run,a.jobId]);
  }

  // Moving summary windows usually change every block. Preserve their complete
  // replies, but let the host compare distance across reads of one safe route.
  function movingSummaryPoll(run:string, args:Dict, reply:{failed?:boolean;data?:unknown},
    facts:unknown, now=Date.now()) {
    if (!run || reply.failed || Object.keys(args).some(k=>!['mode','detail'].includes(k) || args[k]!=='summary')) return;
    const d=object(reply.data);
    if (!d || d.mode!=='summary' || d.detail!=='summary' || !['complete','partial','unchanged'].includes(String(d.status))) return;
    return movingRead(run,d,facts,now);
  }

  function movingRead(run:string,d:Dict,facts:unknown,now:number) {
    const read=object(d.readout), anchor=d.query_anchor;
    if (d.next_safe_read || d.next_cursor || read?.scanComplete!==true || read.remainingCount!==0) return;
    return travelMotion(run,read.worldKey,anchor,object(d.footing ?? object(d.focus)?.footing),facts,now);
  }

  function travelMotion(run:string,worldKey:unknown,anchor:unknown,foot:Dict|undefined,facts:unknown,now:number) {
    if (!Array.isArray(anchor) || anchor.length!==3 || !anchor.every(Number.isSafeInteger)) return;
    const f=object(facts), world=object(f?.world), q=object(f?.liveQueue), a=object(q?.running);
    const decision=object(f?.decision), state=object(decision?.state), danger=object(state?.danger);
    const stability=object(f?.decisionStability), route=object(stability?.route), travel=object(a?.travel), pos=object(a?.pos);
    const fresh=(t:unknown)=>typeof t==='number' && t<=now+1000 && t>=now-2500;
    if (!world?.key || world.key!==worldKey || !fresh(q?.observedAt) || !fresh(decision?.sampledAtMs)
        || !fresh(stability?.sampledAtMs) || !route || !q || !a || !travel || !pos || !state || !danger
        || q.hold || !Array.isArray(q.waiting) || !Number.isSafeInteger(a.id) || !Number.isSafeInteger(a.stepIndex)
        || !Number.isSafeInteger(route.generation) || !Number.isSafeInteger(route.positionEpoch)
        || !Array.isArray(route.risks) || route.risks.length || route.fighting!==false || route.environment!==null
        || route.windowOpen!==false || route.cursorOccupied!==false || route.hold || route.journeyReason==='cue'
        || object(state.connection)?.ready!==true || object(state.constraints)?.body!==null || danger.hostileCount!==0
        || typeof state.health!=='number' || !(state.health>10) || typeof state.food!=='number' || !(state.food>6)
        || typeof route.speedBlocksPerSec!=='number' || !(route.speedBlocksPerSec>0)) return;
    // Core exposes swim.travel only on a verified breathable, horizontal leg.
    if (a.skill==='goto') {
      if (danger.water!==false || foot?.kind!=='support' || foot.grounded!==true || object(route.task)?.id!==a.id) return;
    } else if (a.skill!=='swim' || route.surfaceWater!==true) return;
    const target=travel.destination;
    if (travel.dimension!==world.key || ![pos.x,pos.y,pos.z].every((v,i)=>typeof v==='number' && Math.abs(v-anchor[i])<=2)) return;
    return distancePoll([run,'moving-summary',world.key,route.generation,route.positionEpoch,a.id,
      a.stepIndex,a.skill,travel.dimension,target,q.waiting], target, pos);
  }

  // Non-navigation jobs (e.g. fetching materials) may walk for a long time.
  // Register a subscription, not a progress claim. Only a second matching
  // single-tool request may yield, after delivering its current position.
  function runningQueueSubscription(run:string,scope:TurnPollScope,
    args:Dict,result:unknown,now=Date.now()) {
    const d=object(result), q=object(d?.current), r=object(q?.running);
    if (!validScope(run, scope) || args.cursor!=null || args.taskId!=null || (args.detail??'summary')!=='summary'
        || d?.protocol!=='agent-mc/task-queue-read/v1' || d.requestedId!==null || !('last' in d)
        || !q || q.hold || !Array.isArray(q.waiting) || !r || !Number.isSafeInteger(r.id)
        || !Number.isSafeInteger(r.stepIndex) || !fresh(q.observedAt, now)) return;
    const {pos,elapsedMs,taskElapsedMs,...step}=r;
    return subscription(run, scope, step, q.waiting, d.last);
  }

  return {ports:{observationKey, runningTaskPoll, travelPoll, repeatReadKey, pendingEventKey,
    movingSummaryPoll, runningQueueSubscription},movingRead,travelMotion};
}

// The key does not escape this predicate; the actual host subscriptions
// still use a host-supplied digest in createTurnPoll.
const checks=createPollChecks(key=>key);
const verifiedTravel=checks.ports.movingSummaryPoll;

// A pending follow-up should not force polling throughout a long walk.
// Accept only one simple navigation/search request behind this goto.
// travelMotion binds the entire queue to the series. A replacement, hold,
// new task, stale reading, risk or absence of progress breaks continuity.
function simpleTravelTail(queue:unknown,task:Dict|undefined):boolean {
  if(!Array.isArray(queue)) return false;
  if(!queue.length) return true;
  const next=object(queue[0]);
  return queue.length===1 && task?.skill==='goto' && !!next && Number.isSafeInteger(next.id)
    && typeof task.id==='number' && Number(next.id)>task.id && !next.nextSkill
    && (next.skill==='find'||next.skill==='goto'||next.skill==='follow_route');
}

// The server may stream a different origin every frame. Compare remaining
// distance on one healthy route, never the content or apparent similarity of
// pictures. Only an identical broad terrain sweep qualifies. In particular
// a new target, entities, unknown columns or a page break are not polls.
// Repeated wide scans use the *task* as identity, not the moving feet
// coordinate. Never label newly sampled terrain "unchanged". A yield only
// subscribes to an already advancing task, after the current result was sent.
function broadTravel(run:string,args:Dict,d:Dict,facts:unknown,now:number) {
  const read=object(d.readout), f=object(facts), q=object(f?.liveQueue), task=object(q?.running);
  if ((args.detail??'summary')!=='summary' || d.detail!=='summary' ||
    !['complete','partial','unchanged','reused'].includes(String(d.status)) ||
    !read || read.historical!==false || read.continuationAvailable!==false || d.headWet===true ||
    !simpleTravelTail(q?.waiting,task) || (task?.skill!=='goto' && task?.skill!=='swim')) return;
  const summary=object(d.summary);
  if (!summary || (Array.isArray(summary.entities)&&summary.entities.length) ||
    (Array.isArray(summary.landmarks)&&summary.landmarks.length)) return;
  const fan=args.mode==='rays' && d.mode==='rays';
  if (fan) {
    if (Object.keys(args).some(k=>!['mode','rays','detail'].includes(k)) || d.status!=='complete' ||
        !Array.isArray(args.rays) || args.rays.length<3 || args.rays.length>16 ||
        summary.entityHits!==0 || summary.unknownRays!==0 || summary.checked!==args.rays.length) return;
    // Count distinct bearings, not rounded quadrants. Rounding used to
    // merge -45° with forward, yet split two rays straddling a sector edge.
    // Find any sufficiently wide triple, independent of order and wrap.
    const bearings:number[]=[];
    for (const r of args.rays) {
      if (!Array.isArray(r)||r.length!==3||!r.every(Number.isFinite)) return;
      if (Math.abs(r[0])<=45 && Math.abs(r[1])<=180 && r[2]>=6) bearings.push((r[1]+360)%360);
    }
    bearings.sort((a,b)=>a-b);
    if (!bearings.some((a,i)=> {
      const j=bearings.findIndex((b,n)=>n>i && b-a>=45);
      return j!==-1 && bearings.some((c,k)=>k>j && c-bearings[j]!>=45 && a+360-c>=45);
    })) return;
  } else if (d.mode!=='summary'||(args.mode??'summary')!=='summary'||
    Object.keys(args).some(k=>k!=='mode'&&k!=='detail')) return;
  if (task.skill==='swim') {
    const air=object(object(f?.decision)?.state)?.air;
    if (typeof air!=='number'||!Number.isFinite(air)||air<15) return;
  }
  const motion=checks.movingRead(run,d,facts,now);
  if (motion && motion.key.length<=1024) return {...motion,key:JSON.stringify([motion.key,fan?args.rays:'summary'])};
}

// A moving layout survey is never a cache hit. Let the caller see every
// fresh pad and origin. Only yield further polls on an advancing, empty
// stretch of the same walk. Any entity, facility or discovery breaks it.
function travelLayout(run:string,args:Dict,d:Dict,facts:unknown,now:number) {
  if (d.protocol!=='agent-mc-scene-graph/v1' || (args.detail??'summary')!=='summary'
      || Object.keys(args).some(k=>!['mode','radius','detail'].includes(k))
      || typeof d.observedAt!=='string' || !fresh(Date.parse(d.observedAt),now)
      || typeof d.radius!=='number' || !Number.isInteger(d.radius) || d.radius<8 || d.radius>28
      || (args.radius!=null && args.radius!==d.radius)) return;
  const f=object(facts), q=object(f?.liveQueue), route=object(object(f?.decisionStability)?.route);
  const danger=object(object(object(f?.decision)?.state)?.danger);
  const coverage=object(d.coverage), facilities=object(d.facilities), light=object(d.lighting);
  if (!route || !Array.isArray(q?.waiting) || q.waiting.length || object(q.running)?.skill!=='goto'
      || danger?.unreportedEntities!==0 || !Array.isArray(route.entities) || route.entities.length
      || !Array.isArray(d.structures) || d.structures.length || !Array.isArray(d.relations) || d.relations.length
      || !Array.isArray(d.buildablePads) || object(d.storage)?.total!==0 || light?.countWithin12!==0
      || coverage?.unloadedColumns!==0 || typeof coverage.loadedBlocks!=='number' || !(coverage.loadedBlocks>0)
      || !facilities || !['beds','workstations','doors','signs','visibleContainers'].every(k=>k in facilities)
      || Object.values(facilities).some(v=>object(v)?.total!==0)) return;
  const motion=checks.travelMotion(run,object(d.world)?.worldKey,d.origin,object(route.footing),facts,now);
  if (motion && motion.key.length<=1024)
    return {...motion,key:JSON.stringify(['layout',motion.key,route.worldRevision,route.journeyId,d.radius])};
}

function travelRays(run:string,args:Dict,d:Dict,facts:unknown,now:number){
  if(args.mode!=='rays'||args.detail!=='full'||Object.keys(args).some(k=>!['mode','detail','rays'].includes(k))
      ||!Array.isArray(args.rays)||args.rays.length<3||args.rays.length>16
      ||(d.mode!=null&&d.mode!=='rays')||d.kind!=='rays'||d.status!=='complete'||d.complete!==true
      ||!Array.isArray(d.unreadEntityIds)||d.unreadEntityIds.length!==0
      ||!Array.isArray(d.rays)||d.rays.length!==args.rays.length
      ||!d.rays.every(hit=>!hit?.entity&&(hit?.first==='clear'||hit?.first==='block')))return;
  const read=object(d.readout),q=object(object(facts)?.liveQueue),task=object(q?.running);
  if(!read||read.historical!==false||read.continuationAvailable!==false||task?.skill!=='goto'||
     !Array.isArray(q?.waiting)||q.waiting.length!==0)return;
  const angles=new Set<string>();
  for(const v of args.rays){
    if(!Array.isArray(v)||v.length!==3||!v.every(Number.isFinite)||v[2]<6)return;
    angles.add(Math.round(v[0]/30)+','+Math.round(v[1]/30));
  }
  if(angles.size<3)return;
  // Full observations report frame.feet, summaries use query_anchor.
  // Normalize only in the predicate, leaving SDK evidence untouched.
  const anchor=d.query_anchor??object(d.frame)?.feet;
  const motion=checks.movingRead(run,{...d,query_anchor:anchor},facts,now);
  if(motion&&motion.key.length<=1024)return {key:JSON.stringify([motion.key,args.rays]),progress:motion.progress};
}

// This governs the next model request only. The SDK still serves every read,
// including any other calls already issued in the same batch.
export class ObservationDisclosure {
  private readonly readouts = new DecisionReadoutWindow();

  /** Optional final foreground projection. May never replace structured evidence. */
  decisionText(epoch:number, scope:string|undefined, name:string, args:Dict,
    reply:{text?:string;data?:unknown;failed?:boolean;execution?:unknown},
    digest:(text:string)=>string, now=Date.now()) {
    if (epoch!==this.epoch || !scope) return;
    return this.readouts.text(scope,name,args,reply,digest,now);
  }

  private evidence?: {scope:string;at:number;round:number;reads:number;keys:Map<string,number>};
  private completion?: {revision:string;round:number;hits:number};
  private travelReads?:{key:string;progress:number;start:number;at:number;round:number;hits:number;hp:number};
  private scans?: {scope:string;world:string;views:Map<string,{revision:string;round:number;hits:number}>};

  private board?: {scope:string;at:number;round:number;key:string;hits:number};

  finishEvidence() { this.evidence=undefined; this.completion=undefined; this.board=undefined; this.scans=undefined; this.travelReads=undefined; }

  /** Called immediately after reviewRead in a foreground turn. The query must
   * have completed every time. Never suppress the first delivery, a changed
   * receipt, another turn or an urgent body state. Keep only the digest. */
  goalReadback(epoch:number, scope:string|undefined, round:number|undefined, args:Dict,
    reply:{text?:string;data?:unknown;failed?:boolean;execution?:unknown}, facts:unknown,
    digest:(payload:string)=>string, now=Date.now()):{text:string;terminalNoRetry?:true}|undefined {
    const e=this.evidence;
    if (!e || epoch!==this.epoch || !scope || e.scope!==scope || e.round!==round
        || !Number.isSafeInteger(round) || typeof round!=='number') return;
    const data=object(reply.data), f=object(facts), q=object(f?.liveQueue), ready=object(f?.readiness);
    const running=object(q?.running);
    if (Object.keys(args).length || !reply.text?.trim() || reply.execution || reply.failed
        || data?.next_cursor!=null || data?.next_safe_read!=null
        || !q || !ready || !fresh(q.observedAt,now) || ready.at!==q.observedAt || q.hold
        || !Array.isArray(q.waiting) || q.waiting.length || ready.engaging || ready.escaping
        || ready.submerged || ready.meal || ready.windowId!=null
        || (running ? running.skill!=='goto' || !Number.isSafeInteger(running.stepIndex)
          || !(typeof running.id==='string' && running.id || Number.isSafeInteger(running.id))
          : q.running!=null || ready.commandBusy)) {
      this.board=undefined;
      return;
    }
    const previous=this.board;
    const key=digest(JSON.stringify([scope,reply.text,data??null,running?.id,running?.stepIndex]));
    if (!key) { this.board=undefined; return; }
    const same=previous?.key===key && previous.scope===scope && now>=previous.at && now-previous.at<=12000;
    if (same && previous.round===round) return;
    const hits=same ? previous.hits+1 : 1;
    this.board={scope,at:now,round,key,hits};
    if (hits===1) return;

    // A held comparison is not a reservation or proof of completion. Keep
    // its goal number even in a short, repeated readback.
    const counts=(values:unknown,held=false)=>Array.isArray(values)?values.flatMap(v=>{
      const r=object(v);
      if (!r || typeof r.item!=='string' || !/^[a-z0-9_]{1,64}$/u.test(r.item)
          || !Number.isSafeInteger(r.carried) || Number(r.carried)<0 ||
          !Number.isSafeInteger(r.required) || Number(r.required)<=0 ||
          (held && (!Number.isSafeInteger(r.slot) || Number(r.slot)<=0))) return [];
      return [(held?'#'+r.slot+' ':'')+r.item+' '+r.carried+'/'+r.required];
    }).slice(0,held?2:3):[];
    const rows=counts(data?.goalMaterials), checks=counts(data?.heldInventory,true);
    const stock=(rows.length ? '随身/需 '+rows.join('、')+'。':'')+
      (checks.length ? '受阻待复核 '+checks.join('、')+'。':'');
    // Hand back the turn only for active travel. A free body still needs a
    // chance to act; stop sterile polling there only after six read rounds.
    const yieldNow=hits>=3 && (!!running || e.reads>=6);
    return {text:'已重查，目标板与上次相同。'+stock+(running
      ? '正在赶路，等动作回执，不重复查板或交单。'
      : '以最近实测为准，推进未满足的前提。进度变化前勿反复结案。'),
      ...(yieldNow?{terminalNoRetry:true as const}:{})};
  }

  /**
   * Called after delivering a main-decision read. Count read-only rounds, not
   * calls in a parallel wave. The cue is advisory; only end a poll with typed
   * evidence of the same reading or measurable safe travel on this very task.
   * Neither a network error nor a write can serve as such evidence.
   */
  reviewRead(epoch:number, scope:string|undefined, round:number|undefined, name:string, args:Dict,
    reply:{data?:unknown;failed?:boolean;execution?:unknown}, facts:unknown, reused=false,
    now=Date.now()):'normal'|'decide'|'yield' {
    if (epoch!==this.epoch || typeof round!=='number' || !Number.isSafeInteger(round)) return 'normal';
    const d=object(reply.data),read=object(d?.readout);
    const observed=name==='mc_observe';
    const completion=name==='mc_command' && args.action==='suggest' && typeof args.command==='string'
      && d?.protocol==='agent-mc-command-suggestion/v1' && d.executes===false
      && typeof d.revision==='string' && /^[0-9a-f]{64}$/u.test(d.revision) ? d.revision : undefined;
    const readOnly=observed || !!completion || name==='mc_bag' || name==='mc_queue' || name==='mc_options'
      || name==='mc_guide' || name==='mc_help' || name==='mc_tool_help' || name==='mc_knowledge'
      || (name==='mc_goal' && !Object.keys(args).length)
      || (name==='mc_query' && Object.keys(args).every(k=>k==='requestId'))
      || (name==='mc_memory' && ['get','search','list'].includes(String(args.action)));
    const page=d?.next_safe_read!=null || d?.next_cursor!=null || read?.continuationAvailable===true;
    const detailed=args.format==='dense' || args.detail==='full' || !!args.full;
    // A deliberate continuation is progress. Starting another detailed scan
    // still consumes a planning round, even if its result offers more pages.
    if (!scope || !readOnly || reply.failed || reply.execution || args.cursor!=null
        || ((detailed||page)&&!observed) || !Number.isFinite(now)) {
      this.finishEvidence(); return 'normal';
    }
    const current=this.evidence;
    if (current?.scope===scope && round<current.round) return 'normal';
    const e=current && current.scope===scope && now>=current.at && now-current.at<=30_000
      ? current : {scope,at:now,round:-1,reads:0,keys:new Map<string,number>()};
    this.evidence=e;
    const firstInRound=round!==e.round;
    if (firstInRound) { e.round=round; e.reads++; }
    e.at=now;
    const f=object(facts), q=object(f?.liveQueue), task=object(q?.running);
    const sample=object(d?.travelSample);
    const older=this.travelReads;
    this.travelReads=undefined;
    if(firstInRound&&observed&&d&&!page&&scope.length<=1024&&(task?.skill==='goto'||task?.skill==='swim')){
      const sample=detailed ? travelRays(scope,args,d,facts,now)
        : args.mode==='scene_graph' ? travelLayout(scope,args,d,facts,now) : broadTravel(scope,args,d,facts,now);
      const hp=object(object(f?.decision)?.state)?.health;
      if(sample&&typeof hp==='number'&&Number.isFinite(hp)){
        const prev=current===e&&older?.key===sample.key&&older.round+1===round&&now>=older.at&&
          now-older.at<=12_000&&hp>=older.hp&&sample.progress>=older.progress?older:undefined;
        const start=prev?.start??sample.progress,hits=(prev?.hits??0)+1;
        this.travelReads={...sample,start,at:prev?.at??now,round,hits,hp};
        if(prev&&hits>=(detailed?4:3)&&sample.progress>=start+2&&sample.progress>prev.progress){
          this.scans=undefined;
          return 'yield';
        }
      }
    }
    const ready=object(f?.readiness);
    const safe=q && ready && fresh(q.observedAt,now) && ready.at===q.observedAt && !q.hold
      && q.running===null && Array.isArray(q.waiting) && !q.waiting.length && !ready.engaging
      && !ready.escaping && !ready.submerged && !ready.meal && !ready.commandBusy && ready.windowId==null;
    const lastCompletion=this.completion;
    this.completion=undefined;
    if (completion) {
      this.scans=undefined;
      if (!firstInRound || !safe) return 'normal';
      const hits=current===e && lastCompletion?.revision===completion && lastCompletion.round+1===round
        ? lastCompletion.hits+1 : 1;
      this.completion={revision:completion,round,hits};
      // Suggestions are not actions. Always deliver the full fresh result.
      return hits>=3 ? 'yield' : hits===2 ? 'decide' : 'normal';
    }
    if (observed) {
      // Compare at most three interleaved complete surveys (e.g. exact cells
      // and a volume). The selection digest includes the origin and bounds.
      // A changed revision, world, pagination or unsafe state breaks the
      // evidence. No scan payloads are retained or suppressed.
      const hash=(x:unknown):x is string=>typeof x==='string' && /^[a-f0-9]{64}$/u.test(x);
      if (!page && safe && read?.protocol==='agent-mc-spatial-read/v1' && read.historical===false
          && read.scanComplete===true && read.continuationAvailable===false
          && typeof read.worldKey==='string' && read.worldKey && hash(read.selection) && hash(read.revision)) {
        const old=this.scans;
        const views=old?.scope===scope && old.world===read.worldKey && current===e
          ? old.views : new Map<string,{revision:string;round:number;hits:number}>();
        const previous=views.get(read.selection);
        const same=previous?.revision===read.revision;
        if (!same && (previous || views.size>=3)) views.clear();
        const hits=same ? previous.hits+Number(previous.round<round) : 1;
        views.set(read.selection,{revision:read.revision,round,hits});
        this.scans={scope,world:read.worldKey,views};
        if (firstInRound && hits>=3 && e.reads>=6 && [...views.values()].every(v=>v.hits>=2)) return 'yield';
      } else this.scans=undefined;
      if(detailed||page)return firstInRound && (e.reads===4 || e.reads===8) && safe ? 'decide':'normal';
    }
    if (observed && d?.summaryPoll==='advancing_travel' && task?.skill==='goto' && sample
        && sample.task===task.id && sample.step===task.stepIndex && d.changed===true
        && verifiedTravel(scope,args,reply,facts,now)) return 'yield';
    // No player text, commands or memory contents are retained. A repeated
    // request alone is not sufficient. The engine must also confirm reuse.
    if (observed && d && Array.isArray(d.query_anchor) && d.query_anchor.length===3
        && d.query_anchor.every(Number.isSafeInteger) && (d.detail??'summary')==='summary'
        && ['summary','sites','rays','voxels'].includes(String(d.mode))
        && Object.keys(args).every(k=>['mode','detail','at','rays','radius','sites'].includes(k))) {
      const key=JSON.stringify([d.mode,d.query_anchor,canonical(args)]);
      const last=e.keys.get(key);
      if (key.length<=2048 && (last!==undefined || e.keys.size<16)) e.keys.set(key,e.round);
      const unchanged=d.changed===false && ['unchanged','throttled','reused'].includes(String(d.status));
      const repeat=unchanged || (read?.scanComplete===true &&
        (d.summaryPoll==='same_ray_hits' || d.summaryPoll==='same_site_samples'));
      const ready=object(f?.readiness);
      if (last!==undefined && last<e.round && e.reads>=6 && repeat &&
          (reused || d.redundantPoll===true || d.status==='throttled')
          && q && ready && fresh(q.observedAt,now) && ready.at===q.observedAt && !q.hold
          && !ready.engaging && !ready.escaping && !ready.submerged && !ready.meal
          && !ready.commandBusy && ready.windowId==null && !task) return 'yield';
    }
    return firstInRound && (e.reads===4 || e.reads===8) && !object(f?.readiness)?.engaging ? 'decide' : 'normal';
  }

  private key = '';
  private samples: { at: number; same: boolean; freshSummary: boolean }[] = [];
  private until = 0;
  private pausedForRepeat = false;
  epoch = 0;

  available(now=Date.now()) { return now >= this.until; }

  reset() {
    this.epoch++;
    this.readouts.reset();
    this.finishEvidence();
    this.resetMenu();
  }

  private resetMenu() {
    this.key = '';
    this.pausedForRepeat = false;
    this.until = 0;
    this.samples = [];
  }

  /** A retired read is not an idle body's only possible tool. Offer one
   * different decision on the first menu rotation, never on late polls.
   * The three samples are produced together by one native facts read.
   * No deadline, retry permission, world action or progress is implied. */
  recordForTurn(epoch:number, scope:string|undefined, args:Dict, result:unknown, facts:unknown,
                now=Date.now()): 'normal'|'yield'|'alternative' {
    const visible=this.available(now);
    const rotated = this.record(epoch,scope,args,result,now);
    const fallback = rotated ? 'yield' : 'normal';
    const d=object(result);
    if (epoch!==this.epoch || !scope || !visible || !d) return fallback;
    const sites = rotated && d.mode==='sites' && args.mode==='sites' && d.summaryPoll==='same_site_samples'
      && d.siteEvidenceChanged===false && object(d.readout)?.scanComplete===true;
    if (!sites && (d.mode!=='summary' || d.changed!==false || d.summaryPoll==='active_combat'
        || (d.status!=='unchanged' && d.status!=='reused')
        || Object.keys(args).some(k=>(k!=='mode' && k!=='detail') || args[k]!=='summary'))) return fallback;
    // Two observations suffice only for a fully read baseline followed immediately by
    // verified reuse at the same anchor. Never infer reuse from the arguments alone.
    if (!rotated) {
      const baseline = this.samples.at(-2);
      if (!baseline?.freshSummary || now-baseline.at > 5000 || !this.samples.at(-1)?.same
          || d.next_safe_read!=null || d.next_cursor!=null || object(d.readout)?.continuationAvailable===true) return 'normal';
    }
    const f=object(facts), q=object(f?.liveQueue), ready=object(f?.readiness), body=object(f?.performanceActivity);
    const at=q?.observedAt;
    if (!q || !ready || !body || typeof at!=='number' || !Number.isFinite(now-at)
        || now<at || now-at>2000 || body.observedAt!==at || ready.at!==at || body.mode!=='idle'
        || q.running!==null || q.hold!==null || !Array.isArray(q.waiting) || q.waiting.length
        || ready.commandBusy || ready.escaping || ready.engaging || ready.submerged || ready.meal
        || ready.windowId!=null) return fallback;
    if (!rotated) {
      // Offer one decision, never end this turn for the first duplicate. Keep the short
      // rotation distinct from the longer backoff for repeated polling.
      this.pausedForRepeat=true;
      this.until=now+3000;
      this.samples=[];
    }
    return 'alternative';
  }

  record(epoch:number, scope:string|undefined, args:Dict, result:unknown, now=Date.now()) {
    if (epoch !== this.epoch || !scope) return false;
    const data=object(result), anchor=data?.query_anchor;
    if (!data || args.cursor!=null || args.format==='dense' || (args.detail??'summary')!=='summary'
        || (data.detail??'summary')!=='summary' || !Array.isArray(anchor) || anchor.length!==3
        || !anchor.every(Number.isSafeInteger)) {
      // A detail read rotates the menu but does not mean a new decision
      // turn. Its fresh selection/revision has already reached reviewRead.
      // Only reset() on an external event may invalidate the whole epoch.
      this.resetMenu();
      return false;
    }
    const key=JSON.stringify([scope,anchor]);
    if (key!==this.key) { this.samples=[]; this.until=0; this.pausedForRepeat=false; this.key=key; }
    // The engine has already sampled the moving scene. Offer actions on the
    // next request without claiming an unchanged read or hiding a continuation.
    const plain = data.mode==='summary' && Object.keys(args).every(k=>(k==='mode'||k==='detail') && args[k]==='summary');
    const fan = data.mode==='rays' && data.status==='complete' && args.mode==='rays'
      && Array.isArray(args.rays) && args.rays.length>=3 && Object.keys(args).every(k=>k==='mode'||k==='detail'||k==='rays')
      && object(data.summary)?.entityHits===0 && object(data.summary)?.unknownRays===0;
    if (data.summaryPoll==='active_combat' && (plain || fan) && data.changed===true
        && (data.status==='complete'||data.status==='partial') && data.next_safe_read==null
        && data.next_cursor==null && object(data.readout)?.continuationAvailable!==true) {
      this.samples=[]; this.pausedForRepeat=false; this.until=now+1500;
      return false;
    }
    const repeated=(data.changed===false && ['unchanged','throttled','reused'].includes(String(data.status)))
      || (data.mode==='rays' && data.status==='complete' && data.summaryPoll==='same_ray_hits')
      || (data.mode==='sites' && data.summaryPoll==='same_site_samples'
        && (data.status==='complete'||data.status==='partial') && object(data.readout)?.scanComplete===true);
    this.samples=this.samples.filter(s=>now>=s.at && now-s.at<=30000).slice(-15);
    const freshSummary=plain && data.status==='complete' && data.changed===true
      && data.summaryPoll!=='active_combat' && data.next_safe_read==null && data.next_cursor==null
      && object(data.readout)?.scanComplete!==false && object(data.readout)?.continuationAvailable!==true;
    this.samples.push({at:now,same:repeated,freshSummary});
    // Never retire the tool on a page boundary or on fresh evidence.
    if (data.next_safe_read!=null || data.next_cursor!=null || object(data.readout)?.continuationAvailable===true
        || !repeated) {
      this.pausedForRepeat=false;
      this.until=0;
      return false;
    }
    // Concurrent calls and cached tool lists can outlive menu rotation.
    // A verified repeat must still yield, without extending the original pause.
    if (this.pausedForRepeat && now<this.until) return true;
    const recent=this.samples.slice(-2);
    const hot=recent.length===2 && recent.every(v=>v.same && now-v.at<10_000);
    if (!hot && (this.samples.length<8 || (data.status!=='throttled' && this.samples.filter(s=>s.same).length<2))) return false;
    this.pausedForRepeat=true;
    this.until=now+25000;
    this.samples=[];
    return true;
  }
}
