import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { NumenTurnPoll, emptyRecycleList } from './turn-poll.ts';
import { NumenVerticalRoute } from './vertical-route.ts';
import { ActionMonitor, currentIdleWork, type ProgressSignal } from 'agent-mc-world/autonomy';
import type { World, WorldHost } from 'cortico/core/types.ts';

import { SeatActivities, type SeatCheck } from './activities.ts';
type Row = Record<string, unknown>;
type Tap = NonNullable<ReturnType<NonNullable<World['outputTap']>>>;
const guidance = {
  inspect: '相同计划反复出现，尚无新进展证据。先确认是否有明确等待或停止要求。有未决动作只按原编号查回执。否则按需用 numen_status 核对现场，或用 numen_command 只读查询 /mycli journal mine --json，确认当前在办目标和前置。已有新鲜证据时不要重复查询。',
  replan: '上一条路线尚无新进展。依据原任务条件，指出缺失的证据或阻碍。条件不变时保留任务，改选已有授权且可核验的另一条路线或独立小目标。若没有安全选项，明确等待什么事件。不要自行弃单、重接、领奖或重放动作。',
  wait: '重复计划仍无新结果，本次停止重复提醒。保留在办目标和未知回执，等待条件变化。不要用重复发言、轮询或更换请求编号代替执行。',
};
const terminal=new Set(['completed','failed','blocked_by_safety','rejected','cancelled','expired']);
const digest = (s:string) => createHash('sha256').update(s).digest('hex');

// Match the direct bridge schema. A goto step, a 3-D waypoint or a move
// with extra arguments cannot inherit the two-block column arrival rule.
function directColumn(op:Row) {
  if (op.op!=='act' || op.verb!=='move' || op.name!==undefined || op.steps!==undefined ||
      typeof op.request_id!=='string' || !/^[\w-]{8,48}$/.test(op.request_id)) return;
  const args=op.args as Row | undefined;
  if (!args || args.column!==true || Object.keys(args).length!==4) return;
  const {x,z,dimension}=args;
  if (typeof x!=='number' || typeof z!=='number' || !Number.isSafeInteger(x) || !Number.isSafeInteger(z) ||
      Math.max(Math.abs(x),Math.abs(z))>30_000_000 || typeof dimension!=='string' ||
      dimension.length>128 || !/^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(dimension)) return;
  return {x,z,dimension,column:true};
}
type Column = NonNullable<ReturnType<typeof directColumn>>;

// Only for comparing the horizontal footprint. Keep the original 3-D
// destination, walking policy and arrival check in the skill sequence.
function walkingWaypoint(op:Row) {
  if (op.op!=='skill_submit' || Object.keys(op).length!==3 || typeof op.request_id!=='string' ||
      !/^[\w-]{8,48}$/.test(op.request_id) || !Array.isArray(op.steps) || op.steps.length!==1) return;
  const step=op.steps[0];
  if (step?.skill!=='goto' || step.walkOnly!==true || !Array.isArray(step.at) || step.at.length!==3 ||
      !step.at.every((v:unknown)=>typeof v==='number' && Number.isSafeInteger(v) && Math.abs(v)<=30_000_000) ||
      Object.keys(step).some(k=>!['skill','at','walkOnly','dimension','radius'].includes(k)) ||
      ('radius' in step && (!Number.isSafeInteger(step.radius) || step.radius<1 || step.radius>4)) ||
      ('dimension' in step && (typeof step.dimension!=='string' || step.dimension.length>128 ||
        !/^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(step.dimension)))) return;
  return {x:step.at[0],y:step.at[1],z:step.at[2],dimension:step.dimension,margin:Number(step.radius ?? 0)};
}

// A recovery_check is the bridge's lease-scoped read, never a model/tool payload.
// The shared SDK applies its freshness budget to the *native* sample time.
type Waypoint = NonNullable<ReturnType<typeof walkingWaypoint>>;
type Landing = {target:Waypoint;released:boolean;currentWorldKey?:string};
type ReadySeat = SeatCheck & {recheckColumns?:unknown;releasedWaypoints?:unknown;idleWork:{bodyReady:true;sampledAtMs:number;worldKey:string}};
export function verifiedSeatCheck(raw:unknown, now=Date.now()):ReadySeat | false {
  const gate=raw as ReadySeat | undefined;
  if (gate?.idle!==true || typeof gate.idleWork?.worldKey!=='string' ||
      !/^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(gate.idleWork.worldKey) ||
      gate.idleWork.bodyReady!==true ||
      currentIdleWork({text:'',snapshotTypes:[],idleWork:gate.idleWork},now)!==gate.idleWork) return false;
  return gate;
}

/** One controller per attachment. Only the host may schedule an inference. */
export class NumenRecovery {
  readonly polls=new NumenTurnPoll();
  readonly vertical=new NumenVerticalRoute();
  private readonly monitor=new ActionMonitor();
  private timer?:ReturnType<typeof setInterval>;
  private sampling=false;
  private epochReadback=0;
  // Unverified effects keep their original IDs, independently of the finite
  // automatic readback budget. A stale watch must not own a live job slot.
  private readonly uncertain=new Map<string,string[]>();
  private readonly parked=new Set<string>();
  private body?:string;
  private readonly columns=new Map<string,{target:Column;released:boolean;latest?:symbol;rechecked?:symbol;currentWorldKey?:string}>();
  // A skill waypoint is never evidence about a direct column, or vice versa.
  private readonly landings=new Map<string,Landing>();
  private readonly lookups=new WeakMap<Row,symbol>();
  private actions(op:Row):string[] {
    const names=op.op==='skill_submit' && Array.isArray(op.steps) ? op.steps.map(s=>s?.skill) :
      op.op==='act' ? [op.verb==='native'?op.name:op.verb] : [];
    return names.map(name=>name==='goto'?'move':name==='craft_torches'?'craft':String(name));
  }

  conflict(op:Row) {
    const actions=this.actions(op);
    // The bridge independently verifies the lease and native idle before dispatch.
    const proposal=walkingWaypoint(op);
    const next=directColumn(op) ?? proposal;
    for(const [id,held] of this.uncertain) {
      // A timed-out merchant menu can still be running in the native body.
      // Let original result reads and explicit stops through. While probing,
      // don't send fresh work into a busy Lua call.
      if (held.includes('trade') && this.monitor.has(id) && id!==op.request_id
          && actions.length && op.verb!=='stop') return id;
      if (held.includes('move') && actions.includes('move')) {
        const walk=this.columns.get(id) ?? this.landings.get(id);
        // A stopped radius walk keeps its entire footprint. When testing
        // against it, a direct column has an implicit two-block arrival radius.
        const prior=walk && 'margin' in walk.target ? walk.target.margin : 0;
        const margin=prior+(proposal?.margin ?? (prior ? 2 : 0));
        // Do not spend the last slot on an untrackable write, or waive
        // another unresolved movement when a previous walk was stopped.
        if (this.active && walk?.released && next && id!==op.request_id && this.uncertain.size<64 &&
            (next.dimension===undefined || next.dimension===(walk.currentWorldKey ?? walk.target.dimension)) &&
            Math.max(Math.abs(next.x-walk.target.x),Math.abs(next.z-walk.target.z))>4+margin) continue;
        return id;
      }
      if(id!==op.request_id && actions.some(action=>held.includes(action))) return id;
    }
  }
  private readonly issuedIn=new Map<string,string>();
  private scope() {
    const goal=this.session.focus(Date.now());
    return goal ? JSON.stringify([goal.instance,goal.progress,goal.target,goal.phase]) : '';
  }
  private get session() { return this.activities.session; }

  bind(body:unknown) {
    // Rebinding never transfers stop evidence. Within the same body a
    // fresh result can prove the same target again, even after retirement.
    this.epochReadback++;
    if (this.body && body===this.body) {
      for (const walk of this.landings.values()) {
        walk.released=false;
        walk.currentWorldKey=undefined;
      }
      for (const walk of this.columns.values()) {
        walk.released=false;
        walk.latest=undefined;
        walk.currentWorldKey=undefined;
      }
    } else {
      this.columns.clear();
      this.landings.clear();
    }
    this.body=typeof body==='string' && body.trim() ? body : undefined;
    this.polls.bind(body);
  }

  restoreColumns(body:unknown, rows:unknown) {
    if (!this.active || !this.body || body!==this.body || !Array.isArray(rows)) return;
    for (const item of rows.slice(0,64)) {
      const id=item?.requestId;
      const target=directColumn({op:'act',verb:'move',request_id:id,args:item?.target});
      if (!target || this.uncertain.has(id) || this.uncertain.size>=64) continue;
      this.columns.set(id,{target,released:false});
      this.trackUnknown(id,'move');
    }
  }

  blockedAdvice(id:string) {
    const walk=this.columns.get(id) ?? this.landings.get(id);
    if (walk?.released) return {nextCheck:'旧动作已停但结果未知。禁止重试同一目标。在当前世界选择横向间隔超过4格加新旧两处到达半径的新位置，可用单步绝对坐标 goto 并指定 walkOnly:true。执行前会再次核对身体是否空闲。'};
    if (walk || this.parked.has(id)) return {nextCheck:'原单无终态。不要再循环查询或尝试派发。先整理已有记忆和计划，等待原生回执或控制状态变化。'};
    return {next_safe_read:'numen_result'};
  }

  private beginLookup(id:string) {
    const token=Symbol();
    const walk=this.columns.get(id);
    if (walk) walk.latest=token;
    return token;
  }

  // Only a result lookup can separate occupancy from effects. Never read
  // the action response, native data, event text or a skill queue as proof.
  private stoppedColumn(id:string,r:Row | undefined,token:symbol) {
    const walk=this.columns.get(id);
    if (!walk || walk.latest!==token) return false;
    walk.released=false;
    const held=this.uncertain.get(id);
    if (!this.active || held?.length!==1 || held[0]!=='move' ||
        r?.request_id!==id || r.dispatch_skipped===true || r.status!=='unknown' ||
        r.terminal!==false || r.retry_allowed!==false || (r.verb!==undefined && r.verb!=='move')) return false;
    const proof=r.walkOccupancy as Row | undefined;
    if (proof?.requestId!==id || proof.state!=='released' || proof.reason!=='confirmed_stop' ||
        proof.effects!=='unknown' || !isDeepStrictEqual(proof.target,walk.target)) return false;
    const current=proof.currentWorldKey;
    if (current!==undefined && (typeof current!=='string' || current.length>128 ||
        !/^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(current))) return false;
    this.park(id,'move');
    walk.currentWorldKey=current as string | undefined;
    walk.released=true;
    return true;
  }

  /** Host owns the wake source. Sample only after a full quiet period and
   * revalidate ownership and the native queue before rendering each wake. */
  startObserving(read:(id:string)=>Promise<unknown>, available:()=>boolean) {
    if (!this.active || this.timer) return;
    this.timer=setInterval(()=>{ if (available()) void this.observeIdle(read).catch(()=>undefined); },5000);
    this.timer.unref();
  }

  async observeIdle(read:(id:string)=>Promise<unknown>) {
    if (this.sampling || !this.active) return;
    this.sampling=true;
    const epoch=this.epoch;
    try {
      const now=Date.now();
      const query=this.monitor.take(now);
      if (query) {
        const generation=this.epochReadback;
        const token=this.beginLookup(query.id);
        const receipt=await read(query.id).catch(()=>undefined) as Row | undefined;
        if (!this.active || generation!==this.epochReadback || !this.monitor.has(query.id)) return;
        if (this.stoppedColumn(query.id,receipt,token)) {
          this.host.pushDeferred({
            type:'numen.recovery',origin:'internal',senderKey:'numen',
            meta:{stage:'walk_released',requestId:query.id},
            render:()=>this.active && generation===this.epochReadback && this.columns.get(query.id)?.released
              ? '原步行 '+query.id+' 已确认停步，实际效果仍未知，不得重发。可在当前世界选择与原坐标不重合的新水平目标。' : null,
          },{trigger:'piggyback'});
        } else if (receipt && this.isTerminal(query.id,receipt)) {
          if (!this.settled(query.id,receipt)) return;
          // Expose only the exact terminal status. Native detail remains in
          // numen_result, including any untrusted server text.
          this.host.pushDeferred({
            type:'numen.recovery', origin:'internal', senderKey:'numen',
            meta:{stage:'receipt',requestId:query.id},
            render:()=>this.active && generation===this.epochReadback ?
              '原身体请求 '+query.id+' ('+query.kind+') 已返回 '+receipt.status+'。以实际效果核对目标，勿重发。' : null,
          },{trigger:'piggyback'});
        } else if (query.last) {
          this.park(query.id,query.kind);
          this.host.pushDeferred({
            type:'numen.recovery',origin:'internal',senderKey:'numen',
            meta:{stage:'reconcile',requestId:query.id},
            render:()=>this.active && generation===this.epochReadback && this.uncertain.has(query.id) && !this.columns.get(query.id)?.released
              ? '身体请求 '+query.id+' 尚无终态，已停止自动查询。只整理已有记忆或计划，等新证据后按原编号核对。不要轮询或重发。' : null,
          },{trigger:'flush'});
        }
        return;
      }
      if ((this.session.waiting && !this.parked.size) || this.calls || this.hasText) return;
      const generation=this.epochReadback;
      const gate=await this.check();
      if (!this.active || this.epoch!==epoch || generation!==this.epochReadback || this.calls || this.hasText) return;
      // A later travel may have changed the live level without changing
      // the original request or its result. The bridge verifies it again
      // before dispatch. This hint alone can never release a blocked walk.
      const ready=verifiedSeatCheck(gate);
      // An explicit old-ID lookup can overlap a live job and revoke a prior
      // release. Only a new, lease-checked idle observation after that lookup
      // can request one more original read. Never restore from the hint itself.
      if (ready && Array.isArray(ready.recheckColumns)) {
        for (const id of ready.recheckColumns.slice(0,64)) {
          if (typeof id!=='string') continue;
          const walk=this.columns.get(id);
          if (!walk?.latest || walk.rechecked===walk.latest || walk.released ||
              !this.parked.has(id) || this.monitor.has(id)) continue;
          const token=this.beginLookup(id);
          walk.rechecked=token;
          const receipt=await read(id).catch(()=>undefined) as Row | undefined;
          if (!this.active || generation!==this.epochReadback || this.epoch!==epoch ||
              this.columns.get(id)!==walk || token!==walk.latest || !this.parked.has(id)) return;
          if (receipt && this.isTerminal(id,receipt)) this.settled(id,receipt);
          else this.stoppedColumn(id,receipt,token);
          return;
        }
      }
      if (ready) for (const walk of this.columns.values()) {
        if (walk.released) walk.currentWorldKey=ready.idleWork.worldKey;
      }
      // Only a fresh, native, lease-scoped read can release a *single*
      // walkOnly waypoint. No tool response or model message can do so.
      const evidence=ready && this.body && Array.isArray(ready.releasedWaypoints)
        ? ready.releasedWaypoints.slice(0,64) : [];
      for (const [id,walk] of this.landings) {
        const proof=evidence.filter(p=>p?.requestId===id);
        const target=walk.target;
        walk.released=!!ready && proof.length===1 && proof[0].state==='released' && proof[0].effects==='unknown'
          && (target.margin ? proof[0].radius===target.margin : !('radius' in proof[0]))
          && isDeepStrictEqual(proof[0].at,[target.x,target.y,target.z])
          && isDeepStrictEqual(this.uncertain.get(id),['move']);
        walk.currentWorldKey=ready && walk.released ? ready.idleWork.worldKey : undefined;
      }
      // The host independently checks the lease, native queue and journal
      // head. A parked request itself is never converted to success.
      if (gate && gate.idle && this.parked.size) {
        for (const id of this.parked) {
          const walk=this.columns.get(id) ?? this.landings.get(id);
          if (walk && !walk.released) continue;
          this.session.resolve(id);
          this.parked.delete(id);
        }
      }
      const cue=this.session.idle(now,!!gate,!gate || !gate.idle);
      if (cue) this.suggest(cue==='initial'?'inspect':'replan','native_idle_'+cue,0,epoch,
        this.uncertain.size ? '身体当前空闲。保留未决动作，不要重复查询或重派。仅按现有授权推进独立目标。'
          : '当前没有排队或执行中的身体工作。遵从明确的等待或停止要求。','flush');
    } finally { this.sampling=false; }
  }

  handoff() {
    // Cortico compacted its context. The same lease and requests survive.
    this.interrupt();
    this.polls.reset();
  }

  private suspend() {
    this.interrupt();
    this.epochReadback++;
    this.columns.clear();
    this.landings.clear();
    this.polls.reset();
    this.monitor.reset();
    this.session.hold();
  }

  /** Applied only to new, implicit-ID autonomous proposals. A read of any
   * earlier request always reaches the authoritative bridge unchanged. */
  guard(line:unknown,now=Date.now()) {
    if (!this.active || typeof line!=='string') return;
    const words=line.trim().toLowerCase().split(/\s+/);
    if (!/^\/?mycli$/.test(words[0]) || !['guild','公会','工会'].includes(words[1])) return;
    const key=words[3] && 'contract:'+words[3];
    if (['accept','接单'].includes(words[2]) && key) return this.session.reconsider(key,now);
    if (['abandon','放弃'].includes(words[2]) && (!key || words[3]==='--json')) return 'verify_exact_active_contract';
  }

  private isTerminal(id:string,r:Row) {
    return r.request_id===id && r.dispatch_skipped!==true && r.terminal===true &&
      typeof r.status==='string' && terminal.has(r.status) &&
      (!this.columns.has(id) || r.verb===undefined || r.verb==='move');
  }

  private settled(id:string,r:Row) {
    this.columns.delete(id);
    this.landings.delete(id);
    this.parked.delete(id);
    const kind=this.monitor.finish(id);
    if (this.uncertain.delete(id)) this.session.resolve(id);
    const scope=this.issuedIn.get(id);
    this.issuedIn.delete(id);
    if (!kind) return false;
    this.session.resolve(id);
    if (scope!==this.scope()) return false;
    if (r.status!=='completed' && kind==='trade') this.activities.note(id,'stock','blocked');
    if (r.status!=='completed' && kind==='move') this.activities.note(id,'local','blocked');
    return true;
  }

  private park(id:string,kind:string) {
    this.monitor.finish(id);
    this.issuedIn.delete(id);
    if (!this.uncertain.has(id) && this.uncertain.size<64)
      this.uncertain.set(id,[kind]);
    if (this.uncertain.has(id)) this.parked.add(id);
  }

  private trackUnknown(id:string,kind:string,actions=[kind]) {
    if (this.uncertain.has(id) || !/^[\w-]{8,48}$/.test(id)) return;
    if (this.uncertain.size<64) this.uncertain.set(id,actions);
    if (!this.monitor.has(id)) {
      if (this.monitor.watch(id,kind,Date.now())) this.issuedIn.set(id,this.scope());
      else this.park(id,kind);
    }
    this.session.pending(id);
  }

  private activity(op:Row,r:Row) {
    const id=op.request_id;
    if (!this.active || typeof id!=='string' || r.request_id!==id || r.dispatch_skipped===true) return;
    const now=Date.now();
    if (op.op==='result' || op.op==='skill_status') {
      if (op.op==='skill_status' && this.columns.has(id)) return;
      if (this.isTerminal(id,r)) this.settled(id,r);
      return;
    }
    if (op.op==='act' && op.verb==='native' && op.name==='trade'
        && ['accepted','unknown'].includes(String(r.status))) {
      this.trackUnknown(id,'trade');
    }
    if (op.op==='act' && r.status==='unknown' && ['attack','move','craft','equip','backpack','use_item','cast','craft_torches'].includes(String(op.verb))) {
      this.trackUnknown(id,String(op.verb),this.actions(op));
    }
    if (op.op==='skill_submit' && this.sequences.has(id) && r.status==='accepted' && Array.isArray(op.steps)) this.session.admitted(op.steps);
    if (op.op!=='act') return;
    if (op.verb==='stop') { this.session.hold(); return; }
    if (op.verb==='move' || op.verb==='attack') {
      if (r.status==='accepted' && r.terminal===false && !this.monitor.has(id)) {
        if (this.monitor.watch(id,op.verb,now)) this.issuedIn.set(id,this.scope());
        else this.park(id,op.verb);
        this.session.admitted([{skill:op.verb}]);
        this.session.pending(id);
      }
      if (op.verb==='move' && r.terminal===true && terminal.has(String(r.status)) && r.status!=='completed')
        this.activities.note(id,'local','blocked',now);
    }
    if (r.status==='completed' && r.terminal===true) {
      const view=r.objectiveFrame as Row | undefined;
      const survey=op.name==='survey' && (r.data as Row | undefined)?.survey;
      if (survey || view) {
        const facts=view?.kind==='journal' && Array.isArray(view.objectives)
          ? view.objectives.map(g=>[g.instance,g.phase,g.progress,g.target,g.missing]) : view ?? survey;
        this.session.inspected(digest(JSON.stringify([op.verb,op.name,op.args])),digest(JSON.stringify(facts)),id,now);
      }
    }
    if (op.verb!=='command' || r.terminal!==true) return;
    const data=r.data as Row|undefined;
    if (r.status==='completed') {
      if (emptyRecycleList(op,r)) {
        this.session.inspected('recycle.list','empty',id,now);
        this.activities.note(id,'stock','unchanged',now);
      }
      this.activities.observe(r.objectiveFrame,id,now);
      const contract=data?.receipt as Row|undefined;
      if (contract?.type==='guild_contract') {
        if (data?.reason==='contract_abandoned' && typeof contract.id==='string' && contract.id)
          this.session.released('contract:'+contract.id,now);
        else this.session.invalidate(now);
      }
    } else if (r.status==='rejected' && data?.kind==='gameplay_command' && data.reason!=='cooldown') {
      const stock=(data.receipt as Row|undefined)?.type==='MC_ARENA_ECONOMY';
      this.activities.note(id,stock?'stock':'local','blocked',now);
    }
  }


  private epoch = 0;
  private output = createHash('sha256');
  private hasText = false;
  private skip = false;
  private tool: ProgressSignal | undefined;
  private calls = 0;
  private active = true;
  private readonly activities = new SeatActivities();
  constructor(private host: Pick<WorldHost,'pushDeferred'>, private check:()=>Promise<SeatCheck | false>) {}

  attach() {
    // Join the existing ready event, never start a second model loop.
    this.suggest('initial', 'attached', 0, this.epoch, '');
  }

  readonly tap: Tap = {
    externalizes: () => false,
    onAbort: () => this.interrupt(),
    onEvent: e => {
      if (e.type === 'response.output_text.delta' && typeof e.delta === 'string' && e.delta.length) {
        this.output.update(e.delta);
        this.hasText = true;
      } else if (e.type === 'response.output_item.added' && e.item?.type === 'function_call') {
        this.calls++;
      } else if (e.type === 'response.refusal.delta' || e.type === 'response.incomplete' || e.type === 'response.failed') {
        this.interrupt();
      }
    },
  };

  interrupt() { this.skip = true; this.epoch++; }
  close() { this.active=false; clearInterval(this.timer); this.suspend(); }

  // The native bridge can deliver a sequence event before its submit promise
  // resolves. Keep the requested skill names and a bounded walk footprint.
  private sequences = new Map<string,{expected:string[];scope:string;waypoint?:Waypoint}>();

  private holdSequence(id:string, actions:string[], waypoint?:Waypoint) {
    if (waypoint && this.body && !this.columns.has(id) && !this.uncertain.has(id)
        && this.uncertain.size<64 && actions.length===1 && actions[0]==='move') {
      this.landings.set(id,{target:waypoint,released:false});
    }
    this.trackUnknown(id,'sequence',actions);
  }

  submitted(op:Row) {
    this.polls.submitted(op);
    if (this.active && op.op==='result' && typeof op.request_id==='string')
      this.lookups.set(op,this.beginLookup(op.request_id));
    if (!this.active || op.op!=='skill_submit' || typeof op.request_id!=='string' ||
        !/^[A-Za-z0-9_-]{8,48}$/.test(op.request_id) || !Array.isArray(op.steps) ||
        !op.steps.length || op.steps.length>6 || this.sequences.size>=16 || this.sequences.has(op.request_id)) return;
    this.sequences.set(op.request_id,{expected:op.steps.map(s=>s?.skill),scope:this.scope(),waypoint:walkingWaypoint(op)});
  }

  sequence(raw:unknown, nativeEvent=false) {
    const r=raw as Row | undefined;
    if (!this.active || !r || typeof r.request_id!=='string') return;
    const tracked=this.sequences.get(r.request_id);
    if (!tracked) return;
    const {expected,scope}=tracked;
    if (r.terminal!==true) {
      // An ended sequence can still have an unknown native effect. It no
      // longer owns an event slot. Its children stay in the durable journal.
      if (nativeEvent && r.status==='unknown') {
        this.sequences.delete(r.request_id);
        this.holdSequence(r.request_id,this.actions({op:'skill_submit',steps:expected.map(skill=>({skill}))}),tracked.waypoint);
      }
      return;
    }
    this.sequences.delete(r.request_id);
    if (scope!==this.scope()) return;
    const outcomes=r.outcomes;
    if (!Array.isArray(outcomes) || !outcomes.length || outcomes.length>expected.length ||
        outcomes.some((step,i)=>!step || step.skill!==expected[i] ||
          step.request_id!=='csk_'+digest(r.request_id+':'+(i+1)).slice(0,36))) return;
    const last=outcomes[outcomes.length-1];
    const option=last.skill==='goto' ? 'local' : ['craft','craft_torches'].includes(last.skill) ? 'stock' : undefined;
    if (!option) return;
    if (r.status==='failed' && ['failed','rejected','blocked_by_safety'].includes(last.status)) {
      this.activities.note(r.request_id,option,'blocked');
    } else if (r.status==='completed' && r.steps_completed===expected.length &&
        outcomes.length===expected.length && outcomes.every(s=>s.status==='completed')) {
      // Arrival is evidence for route selection only, not quest completion.
      if (nativeEvent && option==='local' && last.arrival) {
        const {dimension,start,end}=last.arrival;
        const id=r.request_id;
        const epoch=this.epoch;
        const issued=Date.now();
        this.host.pushDeferred({
          type:'numen.recovery', origin:'internal', senderKey:'numen',
          meta:{stage:'arrival',reason:'verified_goto',requestId:id},
          render:async()=>{
            const current=()=>this.active && this.epoch===epoch && this.scope()===scope && Date.now()>=issued && Date.now()-issued<=15000;
            if (!current()) return null;
            const check=await this.check().catch(()=>false as const);
            if (!check || !current()) return null;
            return this.activities.afterArrival(check,id,dimension,start,end) || null;
          },
        },{trigger:'piggyback'});
      } else if (option==='stock') this.activities.note(r.request_id,option,'advanced');

    }
  }

  receipt(op:Row, raw:unknown) {
    const r=raw as Row | undefined;
    const id=op.request_id;
    if (this.active && typeof id==='string') {
      if (op.op==='result') {
        this.stoppedColumn(id,r,this.lookups.get(op) ?? this.beginLookup(id));
        this.lookups.delete(op);
      }
      const target=directColumn(op);
      if (target && !this.sequences.has(id) && !this.uncertain.has(id) && !this.monitor.has(id) &&
          this.uncertain.size<64 && (!r || (r.request_id===id && r.dispatch_skipped!==true &&
            (r.verb===undefined || r.verb==='move') &&
            (r.status==='unknown' || (r.status==='accepted' && r.terminal===false))))) {
        this.columns.set(id,{target,released:false});
        // Keep a newly admitted column locked until its own result arrives.
        if (r?.status==='accepted') this.uncertain.set(id,['move']);
      }
    }
    if (op.op==='skill_submit' && typeof op.request_id==='string' &&
        (!r || r.request_id!==op.request_id || !['accepted','running','pending'].includes(String(r.status)) && r.terminal!==true)) {
      const tracked=this.sequences.get(op.request_id);
      if (this.sequences.delete(op.request_id) && (!r || (r.request_id===op.request_id && r.status==='unknown')))
        this.holdSequence(op.request_id,this.actions(op),tracked?.waypoint);
    }
    if (op.op==='act' && op.verb==='native' && op.name==='trade' && typeof op.request_id==='string'
        && (!r || r.request_id!==op.request_id)) this.trackUnknown(op.request_id,'trade');
    if (!r && op.op==='act' && typeof op.request_id==='string' &&
        ['attack','move','craft','equip','backpack','use_item','cast','craft_torches'].includes(String(op.verb)))
      this.trackUnknown(op.request_id,String(op.verb),this.actions(op));
    if (r) this.activity(op,r);
    if (op.op==='skill_submit' && r?.request_id===op.request_id && r?.terminal===true && typeof op.request_id==='string') {
      // A synchronous terminal can be the old ledger answering a duplicate ID.
      this.sequences.delete(op.request_id);
    }
    if (op.op==='skill_status' && r?.request_id===op.request_id) this.sequence(r);
    // Count only an isolated read or a rejected operation. A write, social
    // reply, mixed tool batch or outstanding request cannot be a quiet turn.
    if (!r || this.tool || ['accepted','running','unknown','pending'].includes(String(r.status))) {
      this.interrupt();
      return;
    }
    if (op.op === 'skill_status' || op.op === 'result' || op.op === 'social_result') {
      this.interrupt();
      return;
    }
    const args=op.args as Row | undefined;
    const signature = digest(JSON.stringify([op.op,op.verb,op.name,args,op.steps]));
    if (emptyRecycleList(op,r) || op.op === 'status' || op.op === 'catalogue' ||
        (op.verb === 'command' && typeof args?.line === 'string' &&
          /^\/mycli (?:journal|help|guild status|skills info)(?: |$)/.test(args.line))) {
      this.tool = {kind:'read', fingerprint:signature};
    } else if (r.terminal === true && ['failed','rejected','blocked_by_safety'].includes(String(r.status))) {
      if (op.op==='act' && typeof op.request_id==='string' && r.request_id===op.request_id) {
        if (op.verb==='craft' || op.verb==='craft_torches') this.activities.note(op.request_id,'stock','blocked');
      }
      this.tool = {kind:'blocked', fingerprint:signature};
    } else this.interrupt();
  }

  end(incomplete=false) {
    const interrupted = incomplete || this.skip || this.calls > (this.tool ? 1 : 0);
    const signal: ProgressSignal = interrupted ? {kind:'interrupted'} : this.tool ??
      (this.hasText ? {kind:'idle', fingerprint:this.output.digest('hex')} : {kind:'waiting'});
    this.output=createHash('sha256');
    this.hasText=false;
    this.tool=undefined;
    this.calls=0;
    this.skip=false;
    const epoch=++this.epoch;
    if (!this.active) return;
    const cue=this.session.sample(signal);
    const change=!incomplete && this.session.changeNeeded(Date.now());
    if (change) {
      this.suggest('replan','route_'+change,0,epoch,guidance.replan);
      return;
    }
    if (!cue || cue.stage==='reconcile') return;
    this.suggest(cue.stage, cue.reason, cue.repeats, epoch, guidance[cue.stage]);
  }

  private suggest(stage:'initial'|'inspect'|'replan'|'wait',reason:string,repeats:number,epoch:number,text:string,trigger:'piggyback'|'flush'='piggyback') {
    // Only the bounded idle policy may wake the host. Recheck at delivery.
    const issued=Date.now();
    this.host.pushDeferred({
      type:'numen.recovery', origin:'internal', senderKey:'numen',
      meta:{stage,reason,repeats},
      render:async()=>{
        if (!this.active || this.epoch!==epoch || this.session.waiting || Date.now()-issued>15000) return null;
        const ok=await this.check().catch(()=>false as const);
        if (!ok || !ok.idle || !this.active || this.epoch!==epoch || this.session.waiting || Date.now()-issued>15000) return null;
        return [text,this.activities.describe(ok,stage)].filter(Boolean).join('\n') || null;
      },
    }, {trigger});
  }
}
