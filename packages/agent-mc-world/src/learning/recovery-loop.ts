import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { procedureHash } from '../../core/support/procedure.ts';
import { preferred, selectProbe, type Probe, type FailureKind, type RecoveryTrainer, type ReplayFrame } from './recovery-replay.ts';
import { RecoveryHistory, changedApproach, confirmedPlacement, matchesPlan, verifiedEffect, type RecoveryStep, type RecoveryPlan, type Incident } from './recovery-method.ts';

type Sample=ReplayFrame & {at:number};
interface Method {
  id:string; order:Probe[]; revision:string; created:number; wins:number; losses:number;
  trials:number; calls:number; adopted:boolean;
}
interface Slot {
  samples:Sample[]; next:number; excluded:Probe[]; excludedUntil?:number; method?:Method;
}
interface RecordEntry {
  at:number; kind:FailureKind; event:string; job?:string; ref?:string; probe?:Probe; source?:string;
}
interface Ledger {
  schema:'recovery-v1'; key:string; seen:string[]; starts:number[];
  events:RecordEntry[]; slots:Partial<Record<FailureKind,Slot>>;
}
export interface RecoveryReceipt {
  id:string; kind:string; terminal:boolean; phase:string; evidence?:{steps?:unknown};
}
export interface RecoveryOptions {
  directory:string;
  scope:{server:string; agent:string; world:string};
  train:RecoveryTrainer;
  /** Host decision, separate from sandbox eligibility and game-method promotion. */
  adopt:(review:{kind:FailureKind;method:Readonly<Method>})=>boolean;
  now?:()=>number;
  notify?:(entry:RecordEntry)=>void;
}
export interface RecoveryDelivery {
  kind:FailureKind; job:string; applied:Probe; adopted:boolean; text:string;
}
interface Pending {
  plan:RecoveryPlan; source:string; opened:number; job:string; kind:FailureKind;
  before:RecoveryStep;
}
const minute=60_000;
const withdrawalBackoff=10*minute, exclusionWindow=60*minute;
const keyOf=(scope:RecoveryOptions['scope'])=>procedureHash([scope.server,scope.agent,scope.world]);
function validOrder(kind:FailureKind,order:Probe[]){
  return Array.isArray(order)&&order.length>0&&order.length<=5&&new Set(order).size===order.length&&order.every(p=>preferred[kind].includes(p));
}

/**
 * Opt-in host policy driver for evidence retrieval methods. Never issues an action,
 * changes permission, stages arbitrary code, or promotes a gameplay script.
 * Only new terminal receipts are input. New trials require a later, independently issued task.
 */
export class RecoveryLoop {
  private readonly state:Ledger;
  private readonly file:string;
  private readonly clock:()=>number;
  private readonly history=new RecoveryHistory();
  private pending:Pending[]=[];
  private busy?:Promise<void>;
  private readonly controller=new AbortController();
  constructor(private readonly options:RecoveryOptions){
    if(!options.scope.server||!options.scope.agent||!options.scope.world)throw Error('Recovery requires a resolved game identity');
    const key=keyOf(options.scope);
    this.file=join(options.directory,key+'.json');
    this.clock=options.now??Date.now;
    this.state=existsSync(this.file)?JSON.parse(readFileSync(this.file,'utf8')):
      {schema:'recovery-v1',key,seen:[],starts:[],events:[],slots:{}};
    if(this.state.schema!=='recovery-v1'||this.state.key!==key||!Array.isArray(this.state.seen)
      || !Array.isArray(this.state.starts)||!Array.isArray(this.state.events)||!this.state.slots)throw Error('Invalid scoped recovery ledger');
    for(const [kind,slot] of Object.entries(this.state.slots)){
      if(!Object.hasOwn(preferred,kind)||!slot||!Array.isArray(slot.samples)||!Array.isArray(slot.excluded)
        ||slot.method&&!validOrder(kind as FailureKind,slot.method.order))throw Error('Invalid recovery program');
      // Older v1 ledgers only recorded the retry deadline. Freeze a conservative
      // bound before a later launch can move that deadline again.
      if(slot.excluded.length)slot.excludedUntil??=slot.next+exclusionWindow-withdrawalBackoff;
    }
  }
  private save(){
    mkdirSync(this.options.directory,{recursive:true});
    const temp=this.file+'.'+randomUUID()+'.tmp';
    writeFileSync(temp,JSON.stringify(this.state),{flag:'wx',mode:0o600});renameSync(temp,this.file);
  }
  private note(kind:FailureKind,event:string,fields:Partial<RecordEntry>={}){
    const entry={at:this.clock(),kind,event,...fields};
    this.state.events.push(entry);this.state.events=this.state.events.slice(-128);
    try{this.options.notify?.({...entry});}catch{/* telemetry is optional */}
  }
  snapshot(){return structuredClone(this.state);}
  close(){this.controller.abort();this.pending=[];}
  async idle(){await this.busy;}
  private review(steps:RecoveryStep[],receipt:RecoveryReceipt,ref:string,now:number){
    const remaining:Pending[]=[];
    for(const trial of this.pending){
      const {kind,plan,job,source}=trial,slot=this.state.slots[kind]!,method=slot.method;
      if(!method||method.id!==job)continue;
      const details={job,ref,source,probe:plan.probe};
      if(now-trial.opened>5*minute||now<trial.opened){this.note(kind,'expired',details);continue;}
      const step=steps.find(s=>matchesPlan(plan,s));
      if(!step){remaining.push(trial);continue;}
      const observed=step.observedEffect!;
      // Do not attribute queued work that started before the proposed fix, or evidence from another world.
      if(!(Date.parse(observed.before.at)>trial.opened)||!(Date.parse(observed.after.at)>=Date.parse(observed.before.at))){
        remaining.push(trial);continue;
      }
      const raw=receipt.evidence?.steps;
      // Compare against the original, unfiltered list: never promote a
      // transient placement followed by an unobserved or destructive step.
      const finalPlacement=(receipt.phase==='blocked'||receipt.phase==='partial')&&Array.isArray(raw)
        &&raw.length>1&&raw.at(-1)===step&&confirmedPlacement(plan,step);
      if(finalPlacement||receipt.phase==='completed' && verifiedEffect(plan,step)){
        // For generic inspection, an unchanged retry with no new supporting evidence is not credit.
        if(!changedApproach(plan,trial.before,step)){
          this.note(kind,'unconfirmed',details);continue;
        }
        method.wins++;method.losses=0;
        this.note(kind,'verified',details);
        if(!method.adopted&&method.wins>=2&&this.options.adopt({kind,method:structuredClone(method)})){
          method.adopted=true;this.note(kind,'adopted',details);
        }
      }else if(step.outcome==='fail'){
        method.losses++;method.wins=0;
        this.note(kind,'negative',details);
        if(method.losses>=2){
          this.note(kind,'withdrawn',details);
          slot.excluded=[plan.probe];slot.excludedUntil=now+exclusionWindow;
          delete slot.method;slot.samples=[];slot.next=now+withdrawalBackoff;
        }
      }else this.note(kind,'unconfirmed',details);
    }
    this.pending=remaining;
  }
  private launch(kind:FailureKind,slot:Slot,now:number){
    const prior=slot.method;
    const available=(prior?slot.samples.slice(-2):slot.samples).filter(s=>s.options.some(p=>!slot.excluded.includes(p)));
    if(available.length<2||this.busy||slot.next>now)return;
    // A candidate can pass replay with just one probe and then encounter only
    // scenes where that probe is unavailable. Refit on two new misses, never
    // evict a verified method or interrupt an outstanding field comparison.
    if(prior && (prior.adopted||prior.wins||this.pending.some(t=>t.kind===kind)
      ||available.some(s=>s.at<prior.created||selectProbe(prior.order,s))))return;
    this.state.starts=this.state.starts.filter(t=>now-t<60*minute);
    if(this.state.starts.length>=3||this.state.starts.some(t=>now-t<2*minute))return;
    const id='recover-'+randomUUID();
    const [first,last]=available.slice(-2);
    const samples:[ReplayFrame,ReplayFrame]=[first,last];
    const excluded=[...slot.excluded],previousLosses=prior?.losses;
    this.state.starts.push(now);slot.next=now+15*minute;slot.samples=[];
    this.note(kind,'training',{job:id,ref:last.ref,source:first.ref});
    this.save();
    const signal=this.controller.signal;
    this.busy=Promise.resolve().then(async()=>{
      signal.throwIfAborted();
      const result=await this.options.train({id,scopeKey:this.state.key,samples,excluded},signal);
      signal.throwIfAborted();
      if(!validOrder(kind,result.order)||result.order.some(p=>excluded.includes(p))
        ||samples.some(s=>!selectProbe(result.order,s))
        ||!/^[a-f0-9]{64}$/.test(result.revision))throw Error('Invalid candidate');
      if(slot.method!==prior||prior?.wins||prior?.losses!==previousLosses||this.pending.some(t=>t.kind===kind)){
        this.note(kind,'superseded',{job:id});this.save();return;
      }
      if(prior)this.note(kind,'unavailable',{job:prior.id});
      slot.method={id,...result,created:this.clock(),wins:0,losses:0,adopted:false};
      this.note(kind,'candidate',{job:id});
      this.save();
    }).catch(()=>{
      if(slot.method?.id===id)slot.method=prior;
      if(!signal.aborted){
        this.note(kind,'declined',{job:id});
        try{this.save();}catch{/* preserve old ledger */}
      }
    }).finally(()=>{this.busy=undefined;});
  }
  private apply(incident:Incident,step:RecoveryStep,now:number):RecoveryDelivery|undefined{
    const {frame,plans}=incident,{kind,ref}=frame;
    const slot=this.state.slots[kind]??={samples:[],next:0,excluded:[]};
    if(slot.excluded.length && slot.excludedUntil!==undefined && now>=slot.excludedUntil){
      for(const probe of slot.excluded)this.note(kind,'cooldown-ended',{probe,ref});
      slot.excluded=[];delete slot.excludedUntil;slot.samples=[];
    }
    slot.samples=slot.samples.filter(s=>now>=s.at&&now-s.at<=15*minute).slice(-5);
    slot.samples.push({...frame,at:now});
    this.note(kind,'observed',{ref});
    if(slot.method&&now-slot.method.created>7*24*60*minute){
      delete slot.method;
    }
    const method=slot.method;
    if(!method){this.launch(kind,slot,now);return;}
    const probe=selectProbe(method.order,frame),plan=plans.find(p=>p.probe===probe);
    if(!plan){this.launch(kind,slot,now);return;}
    if(this.pending.some(t=>t.kind===kind && now-t.opened<45_000))return;
    this.pending=this.pending.filter(t=>t.kind!==kind);
    this.pending.push({kind,job:method.id,plan,opened:now,source:ref,before:step});
    this.note(kind,method.adopted?'reused':'field-test',{job:method.id,ref,probe});
    return {kind,job:method.id,applied:plan.probe,adopted:method.adopted,text:plan.text};
  }
  observe(receipt:RecoveryReceipt):RecoveryDelivery|undefined{
    if(this.controller.signal.aborted||!receipt?.terminal||receipt.kind!=='task'||!receipt.id
      ||!['completed','blocked','partial'].includes(receipt.phase)||!Array.isArray(receipt.evidence?.steps))return;
    const ref=procedureHash(receipt.id);
    if(this.state.seen.includes(ref))return;
    const steps=(receipt.evidence.steps as RecoveryStep[]).filter(s=>s?.practiceInput&&s.observedEffect?.dimension===this.options.scope.world
      && s.observedEffect.schema==='agent-mc-observed-effect/v1'&&s.skill===s.observedEffect.skill);
    if(!steps.length)return;
    this.state.seen.push(ref);this.state.seen=this.state.seen.slice(-512);
    const now=this.clock(),old=this.state.events.at(-1);
    this.review(steps,receipt,ref,now);
    for(const step of steps)this.history.record(step,now);
    let answer:RecoveryDelivery|undefined;
    if(receipt.phase!=='completed'){
      for(const step of steps){
        const incident=this.history.incident(step,receipt.id,now);
        if(incident){answer=this.apply(incident,step,now);break;}
      }
    }
    if(old!==this.state.events.at(-1))this.save();
    return answer;
  }
}
