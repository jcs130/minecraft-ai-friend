import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { World, WorldHost, ToolDef, ToolOutcome, ToolCallContext, RunPhase } from 'cortico/core/types.ts';
import { nowIso } from 'cortico/core/util.ts';
import { describeTools, type WorldDefinition } from 'cortico/world.ts';
import { Seat, record, hash, shortId, preflight, type Config, type Scene, type Row, type Receipt } from './seat.ts';
import { Continuity, visible } from './continuity.ts';
import { directed } from './nearby.ts';
import { splitAction, tools } from './tools.ts';

const environment=fileURLToPath(new URL('./ENV_PROMPT.md',import.meta.url));
const fail=(reason:string,original?:string):ToolOutcome=>({
  failed:true,text:JSON.stringify({status:'rejected',dispatchSkipped:true,reason,requestId:original,retryAllowed:false})
});
const cold=()=>({enabled:false,continuous:false,python:'',profile:'',actor:'',realm:'',bodyUuid:''});

class PlayerWorld implements World {
  readonly id='qideng';
  private seat?:Seat;
  private core=new Continuity();
  private host?:WorldHost;
  private phase?:RunPhase;
  private token?:{row:Scene;id:string};
  private lastEvent=0;
  private nextListen=0;
  private timer?:NodeJS.Timeout;
  private checking=false;
  private busy=false;
  private notice=false;
  constructor(private cfg:Config,private timezone:string) {}
  envPromptVars(){return {};}
  webUi(){
    return {
      lamps:[{label:'Paper',state:this.seat?.binding?'online' as const:'offline' as const}],
      promptDocs:[{key:'worlds.qideng.envPrompt',path:environment,title:'栖灯 · 玩家身体',
        role:'envPrompt' as const,description:'原版动作、观察与授权边界'}],
    };
  }
  onRunPhase(phase:RunPhase){this.phase=phase;}
  onHandoffEnded(){this.token=undefined;}
  private async push(type:string,data:Row,wake:boolean) {
    const host=this.host;
    if(!host)return;
    await host.pushEvent({type:'qideng.'+type,source:this.id,origin:'internal',senderKey:this.id,
      ts:nowIso(this.timezone),text:JSON.stringify(data)},{trigger:wake?'flush':'piggyback'});
  }
  private async external(s:Scene,expectedSeq?:unknown):Promise<boolean>{
    let delivered=false;
    if(!this.host||s.leaseId!==this.seat?.binding?.leaseId)return false;
    for(const e of s.events){
      if(!Number.isSafeInteger(e.seq)||Number(e.seq)<=this.lastEvent||Number(e.seq)>=s.sequence)continue;
      this.lastEvent=Number(e.seq);
      if(e.type==='nearby_chat'){
        const heard=directed(s,e,Date.now());
        if(!heard)continue;
        const wake=this.cfg.continuous&&!this.core.muted&&!this.core.blocked.length&&heard.meta.canWake;
        await this.host.pushEvent({type:'qideng.nearby',origin:'external',ts:nowIso(this.timezone),
            source:this.id,senderKey:heard.senderKey,text:heard.text,meta:heard.meta},
            {trigger:wake?'debounce':'piggyback'}).catch(()=>{});
        if(!this.host||s.leaseId!==this.seat?.binding?.leaseId)return delivered;
        if(wake)this.nextListen=Date.now()+2000;
        continue;
      }
      if(!['resident_reply','partner_reply'].includes(String(e.type))||e.cancelled!==false
        ||typeof e.text!=='string'||e.text.length>500 ||!e.text.trim() || typeof e.uuid!=='string'
        ||!Number.isSafeInteger(e.occurredAt)||Number(e.occurredAt)>s.sampledAt
        ||Date.now()-Number(e.occurredAt)>30000||!Number.isSafeInteger(e.bodyGeneration)
        ||Number(e.bodyGeneration)<=0) continue;
      // This speech is external, regardless of whether another agent or an authored line produced it.
      const companion=e.type==='partner_reply';
      const speaking=String(companion?e.actorId??'':e.characterId??'');
      if(!/^[A-Za-z0-9_-]{2,48}$/.test(speaking))continue;
      if(companion) {
        const partner=s.facts.companion;
        if(s.facts.canConsultCompanion!==true||!record(partner)||partner.state!=='present'
            || partner.actorId!==speaking||partner.generation!==e.bodyGeneration||partner.bodyUuid!==e.uuid
            || !/^buddy_[a-f0-9]{32}$/.test(speaking))continue;
      }
      const accepted=await this.host.pushEvent({type:'qideng.conversation',origin:'external',ts:nowIso(this.timezone),source:this.id,
        senderKey:(companion?'companion/':'resident/')+speaking, text:e.text,
        meta:{...(companion?{speakerKind:'companion',companionId:speaking}:{speakerKind:'resident',characterId:speaking}),
          bodyUuid:e.uuid,generation:e.bodyGeneration,
          eventId:hash([s.bootId,s.actorId,s.generation,e.seq]),scope:'self',worldKey:s.worldKey,
          occurredAt:e.occurredAt,operationId:e.operationId,topic:e.topic??e.intent}},
          // A reply to our own question cannot start another conversation on its own.
          {trigger:!companion&&this.cfg.continuous&&!this.core.muted&&!this.core.blocked.length?'debounce':'piggyback'}).then(()=>true,()=>false);
      if(accepted&&e.seq===expectedSeq)delivered=true;
      if(!this.host||s.leaseId!==this.seat?.binding?.leaseId)return delivered;
    }
    return delivered;
  }
  async start(host:WorldHost){
    if(this.seat)throw Error('Already attached');
    const seat:Seat=new Seat(this.cfg,()=>{
      if(this.seat!==seat)return;
      this.token=undefined;
      if(this.timer)clearInterval(this.timer);
      void this.push('offline',{reason:'body_disconnected',unresolved:this.core.blocked},false).catch(()=>{});
    });
    this.seat=seat;
    this.host=host;
    this.phase=undefined;
    this.lastEvent=0;
    this.nextListen=0;
    this.notice=false;
    try {
      await seat.start();
      if(this.seat!==seat||!seat.binding)throw Error('Attachment ended');
      this.core=new Continuity(seat.unresolved);
      await this.push('ready',{kind:'paper_player',actor:seat.binding.actorId,unresolved:this.core.blocked},
        this.cfg.continuous && this.core.blocked.length===0);
      if(this.seat===seat&&seat.binding){
        this.timer=setInterval(()=>void this.tick().catch(()=>{}),1000);
        this.timer.unref();
      }
    }catch{
      await this.stop();
      throw Error('Qideng did not confirm the selected local player');
    }
  }
  async stop(){
    const seat=this.seat;
    this.seat=undefined;
    this.host=undefined;
    this.token=undefined;
    if(this.timer)clearInterval(this.timer);
    this.timer=undefined;
    await seat?.close();
  }

  private async tick(){
    const seat=this.seat;
    if(!seat?.binding||this.checking||this.busy)return;
    const core=this.core;
    this.checking=true;
    try{
      const now=Date.now();
      const due=core.due(now);
      if(due){
        const result=await seat.original(due.id).catch(()=>undefined);
        if(seat!==this.seat)return;
        if(result&&core.resolved(result)){
          await this.push('receipt',{requestId:due.id,status:result.status,action:result.action},
                          this.cfg.continuous&&!core.muted);
        }else if(due.last){
          await this.push('receipt',{requestId:due.id,status:'unknown',retryAllowed:false},false);
        }
        return;
      }
      if(!this.cfg.continuous || core.muted || core.blocked.length)return;
      const idle=this.phase?.state==='idle' && !this.phase.running.length;
      if(idle&&seat.methods.has('say')&&now>=this.nextListen){
        this.nextListen=now+2000;
        const eventView=await seat.sample(true);
        if(seat!==this.seat||!seat.binding||this.busy||core.muted)return;
        const cursor=this.lastEvent;
        await this.external(eventView);
        if(cursor!==this.lastEvent||seat!==this.seat||this.phase?.state!=='idle'||this.phase.running.length)return;
      }
      if(this.notice)return;
      const cue=core.idle(now,!!idle);
      if(!cue||!idle)return;
      // An idle clock is advisory. Recheck the actual body and the host phase before waking.
      const sample=await seat.sample();
      if(seat!==this.seat||!seat.binding||this.busy||this.phase?.state!=='idle'||this.phase.running.length
         ||sample.facts.alive!==true||sample.facts.menu!=='CRAFTING'||sample.facts.cursor||sample.sceneIncomplete)return;
      this.notice=true;
      await this.push('opportunity',{cue,worldKey:sample.worldKey,observedAt:sample.sampledAt,
        reason:'自主生活已授权，身体空闲。按当前情况决定下一步或休息。'},true);
    } finally {this.checking=false;}
  }

  tools():ToolDef[]{
    return tools.map(t=>({...t,endsTurn:t.name==='qideng_pause',interruptible:t.tags.includes('act'),
      handler:(input:Row,ctx:ToolCallContext)=>this.invoke(t.name.slice('qideng_'.length),input,ctx)}));
  }

  private async invoke(verb:string,input:Row,ctx:ToolCallContext):Promise<ToolOutcome>{
    const seat=this.seat;
    if(!seat?.binding||ctx.signal?.aborted)return fail('offline_or_cancelled');
    if(this.busy||this.checking)return fail('busy');
    const identity=seat.binding;
    const id='qd_'+hash([identity.serverId,identity.actorId,identity.bodyUuid,ctx.role,ctx.callId??randomUUID()]);
    const core=this.core;
    this.busy=true;
    let submitted=false;
    try{
      if(verb==='pause'){
        if(Object.keys(input).length)return fail('unexpected_arguments');
        core.hold();
        this.token=undefined;
        return {text:JSON.stringify({autonomousWake:false,unresolved:core.blocked})};
      }
      if(verb==='result'){
        if(!shortId(input.requestId)||Object.keys(input).length!==1)return fail('original_number_required');
        const r=await seat.original(input.requestId);
        if(seat!==this.seat)return fail('attachment_ended',input.requestId);
        core.resolved(r);
        return output(r);
      }
      if(verb==='observe'){
        if(Object.keys(input).length)return fail('unexpected_arguments');
        const s=await seat.sample();
        if(seat!==this.seat||ctx.signal?.aborted)return fail('observation_cancelled');
        const observationId='view_'+hash([s.leaseId,s.worldUuid,s.sequence,s.sampledAt]);
        this.token={row:s,id:observationId};
        const feedback=core.read(s,id);
        await this.external(s);
        return {text:JSON.stringify(visible(s,observationId,feedback)),...{repeatReadKey:feedback.repeatReadKey}};
      }
      const action=splitAction(verb,input);
      if(!action||!seat.methods.has(verb))return fail('unsupported_parameters');
      if(core.blocked.length)return fail('prior_effect_unknown',core.blocked[0]);
      const view=this.token;
      if(!view||view.id!==input.observationId||Date.now()-view.row.sampledAt>30000)return fail('observe_current_world');
      if(!ctx.callId)return fail('host_call_id_required');
      if(ctx.signal?.aborted||seat!==this.seat)return fail('cancelled');
      if(['follow','interact','greet'].includes(verb)){
        const entities=view.row.facts.entities;
        const seen=Array.isArray(entities)?entities.find(e=>record(e)&&e.uuid===action.target.uuid):undefined;
        if(!record(seen))return fail('entity_not_visible');
        if(seen.characterId!==undefined){
          if(typeof seen.characterId!=='string'||!seen.characterId||!Number.isSafeInteger(seen.bodyGeneration)
              ||Number(seen.bodyGeneration)<=0)return fail('resident_changed');
          action.target.characterId=seen.characterId;
          action.target.generation=seen.bodyGeneration;
        }
      }
      this.token=undefined;
      submitted=true;
      const r=await seat.submit(view.row,id,verb,action.target,action.args,ctx.signal);
      const feedback=core.result(r);
      if(r.status==='completed'&&!r.replayed&&['move','follow','place','mine','eat','respawn','craft','transfer','trade'].includes(verb)
           &&(Number(r.evidence.steps)>0||!['move','follow'].includes(verb)))this.notice=false;
      if((verb==='talk'||verb==='consult')&&r.status==='completed'&&!r.replayed){
        const spoken=await seat.sample().catch(()=>undefined);
        const event=spoken && spoken.worldUuid===view.row.worldUuid && spoken.worldKey===view.row.worldKey ?
          spoken.events.find(e=>(verb==='talk'?e.type==='resident_reply'&&e.topic===action.args.topic:
            e.type==='partner_reply'&&e.actorId===action.target.companionId&&e.intent===action.args.topic)
            && e.cancelled===false && e.operationId===id &&
            e.uuid===action.target.uuid && e.bodyGeneration===action.target.generation):undefined;
        if(event&&spoken){
          // The original action can be verified even if the host rejected the external
          // event. Do not reissue the question and do not claim delivery in that case.
          const delivered=await this.external(spoken,event.seq).catch(()=>false);
          return output(r,feedback,{externalSpeechEvent:delivered});
        }
      }
      if(verb==='greet' && r.status==='completed'&&!r.replayed && r.evidence.heard===true){
        const heard=await seat.sample().catch(()=>undefined);
        if(heard)await this.external(heard);
      }
      return output(r,feedback);
    }catch{
      if(!submitted)return fail('observation_or_receipt_unavailable',shortId(input.requestId)?input.requestId:undefined);
      core.pending(id,verb);
      return {text:JSON.stringify({status:'unknown',terminal:false,verified:false,requestId:id,retryAllowed:false}),failed:true};
    }finally{this.busy=false;}
  }
}

function output(r:Receipt,feedback?:Row,side?:Row):ToolOutcome{
  // Never include the control lease in prompts. A receipt retains the observed realm for comparison.
  const {leaseId:_lease,bootId:_boot,...report}=r;
  return {text:JSON.stringify({...report,...side,feedback}),...(r.status!=='completed'?{failed:true as const}:{})};
}

const paper:WorldDefinition<Config>={
  id:'qideng',label:'栖灯 · Paper',defaults:cold,
  preflight:ctx=>{if(ctx.cfg.enabled)preflight(ctx.cfg);},
  create:ctx=>new PlayerWorld({...ctx.cfg},ctx.timezone),
  describe:{
    tools:describeTools(tools,Object.fromEntries(tools.map(t=>[t.name,t.description]))),
    events:[
      {type:'qideng.nearby',description:'已认证的玩家在附近频道明确叫到本角色。正文来自外部。'},
      {type:'qideng.conversation',description:'当前连接收到的居民或本人伙伴回答。伙伴的答复不会单独唤醒。'},
      {type:'qideng.ready',description:'当前本地普通玩家已认证。'},
      {type:'qideng.offline',description:'身体已离线，没有自动重连。'},
      {type:'qideng.receipt',description:'原请求状态或核对上限。'},
      {type:'qideng.opportunity',description:'授权的持续生活模式中出现空闲机会。'},
    ],
  },
};
export default paper;
