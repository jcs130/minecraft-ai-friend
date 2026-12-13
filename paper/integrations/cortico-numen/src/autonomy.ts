import { createHash } from 'node:crypto';
import { AutonomyRecoveryPolicy, type ProgressSignal } from 'agent-mc-world/autonomy';
import type { World, WorldHost } from 'cortico/core/types.ts';

import { SeatActivities, type SeatCheck } from './activities.ts';
type Row = Record<string, unknown>;
type Tap = NonNullable<ReturnType<NonNullable<World['outputTap']>>>;
const guidance = {
  inspect: '相同计划反复出现，尚无新进展证据。先确认是否有明确等待或停止要求。有未决动作只按原编号查回执。否则按需用 numen_status 核对现场，或用 numen_command 只读查询 /mycli journal mine --json，确认当前在办目标和前置。已有新鲜证据时不要重复查询。',
  replan: '上一条路线尚无新进展。依据原任务条件，指出缺失的证据或阻碍。条件不变时保留任务，改选已有授权且可核验的另一条路线或独立小目标。若没有安全选项，明确等待什么事件。不要自行弃单、重接、领奖或重放动作。',
  wait: '重复计划仍无新结果，本次停止重复提醒。保留在办目标和未知回执，等待条件变化。不要用重复发言、轮询或更换请求编号代替执行。',
};
const digest = (s:string) => createHash('sha256').update(s).digest('hex');

/** The World does not own a timer or call a model. One instance per attachment. */
export class NumenRecovery {
  private policy = new AutonomyRecoveryPolicy();
  private turn = 0;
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
  close() { this.active = false; this.interrupt(); }

  // The native bridge can deliver a sequence event before its submit promise
  // resolves. Record only the requested skill names, scoped to this attachment.
  private sequences = new Map<string,string[]>();

  submitted(op:Row) {
    if (!this.active || op.op!=='skill_submit' || typeof op.request_id!=='string' ||
        !/^[A-Za-z0-9_-]{8,48}$/.test(op.request_id) || !Array.isArray(op.steps) ||
        !op.steps.length || op.steps.length>6 || this.sequences.size>=16 || this.sequences.has(op.request_id)) return;
    this.sequences.set(op.request_id,op.steps.map(s=>s?.skill));
  }

  sequence(raw:unknown, nativeEvent=false) {
    const r=raw as Row | undefined;
    if (!this.active || !r || typeof r.request_id!=='string' || r.terminal!==true) return;
    const expected=this.sequences.get(r.request_id);
    if (!expected) return;
    this.sequences.delete(r.request_id);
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
            const current=()=>this.active && this.epoch===epoch && Date.now()>=issued && Date.now()-issued<=15000;
            if (!current()) return null;
            const check=await this.check().catch(()=>false as const);
            if (!check || !current()) return null;
            return this.activities.afterArrival(check,id,dimension,start,end) || null;
          },
        },{trigger:'piggyback'});
      } else if (option==='stock') this.activities.note(r.request_id,option,'advanced');
      if (option==='stock') this.policy.sample({turn:++this.turn,signal:{kind:'progress', evidenceId:r.request_id}});
    }
  }

  receipt(op:Row, raw:unknown) {
    const r=raw as Row | undefined;
    if (op.op==='skill_submit' && r?.request_id===op.request_id) this.sequence(r);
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
    if (op.op === 'status' || op.op === 'catalogue' ||
        (op.verb === 'command' && typeof args?.line === 'string' &&
          /^\/mycli (?:journal|help|guild status|skills info)(?: |$)/.test(args.line))) {
      this.tool = {kind:'read', fingerprint:signature};
    } else if (r.terminal === true && ['failed','rejected','blocked_by_safety'].includes(String(r.status))) {
      if (op.op==='act' && typeof op.request_id==='string' && r.request_id===op.request_id) {
        if (op.verb==='move') this.activities.note(op.request_id,'local','blocked');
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
    const cue=this.policy.sample({turn:++this.turn,signal});
    if (!cue || cue.stage==='reconcile') return;
    this.suggest(cue.stage, cue.reason, cue.repeats, epoch, guidance[cue.stage]);
  }

  private suggest(stage:'initial'|'inspect'|'replan'|'wait',reason:string,repeats:number,epoch:number,text:string) {
    // Piggyback never schedules extra inference. Recheck the seat, queue
    // and native control at delivery; invalidate on handoff or a newer event.
    this.host.pushDeferred({
      type:'numen.recovery', origin:'internal', senderKey:'numen',
      meta:{stage,reason,repeats},
      render:async()=>{
        if (!this.active || this.epoch!==epoch) return null;
        const ok=await this.check().catch(()=>false as const);
        if (!ok || !ok.idle || !this.active || this.epoch!==epoch) return null;
        return [text,this.activities.describe(ok,stage)].filter(Boolean).join('\n') || null;
      },
    }, {trigger:'piggyback'});
  }
}
