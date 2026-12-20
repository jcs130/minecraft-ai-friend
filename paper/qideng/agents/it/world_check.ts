/** Run under the normal Cortico framework resolver and pinned agent-mc-world. */
import assert from 'node:assert/strict';
import type { ToolCallContext, WorldHost } from 'cortico/core/types.ts';
import type { WorldContext } from 'cortico/world.ts';
import qideng from '../world/index.ts';
import { validReceipt, validScene, type Config, type Row, type Scene } from '../world/seat.ts';
import { directed } from '../world/nearby.ts';
import { Continuity } from '../world/continuity.ts';

const uid='52cc0b8a-a0e0-4793-9387-6ccdeca4c629';
const scene:Scene={
  serverId:'lab',bodyUuid:uid,actorId:'local',leaseId:uid,bootId:uid,generation:1,sequence:1,
  worldKey:'minecraft:overworld',worldUuid:uid,sampledAt:1_000_000,events:[],
  facts:{alive:true,health:20,food:20,fireTicks:-20,menu:'CRAFTING',onGround:true,
    position:[0.5,70,0.5],walkCells:[[1,70,0],[0,70,1]],entities:[],inventory:[]},
};
const packet={...scene,schemaVersion:1,type:'snapshot'};
const viewer={...scene,sequence:3,facts:{...scene.facts,nearbyChat:true}};
const guest='c5003fed-7d77-4adf-97b6-1bd03b9872fa';
const line={type:'nearby_chat',scope:'nearby',speakerName:'Guest',text:'@QdCity 在吗？',messageId:guest,
  speakerKind:'player',listenerUuid:uid,speakerUuid:guest,seq:2,cancelled:false,worldKey:scene.worldKey,
  worldUuid:scene.worldUuid,addressed:true,occurredAt:scene.sampledAt,expiresAt:scene.sampledAt+30000,depth:0};
assert.equal(directed(viewer,line,scene.sampledAt)?.senderKey,'player/'+guest);
for(const bad of [{text:'!@QdCity hello'},{text:'/msg Example'},{addressed:false},{listenerUuid:guest},
  {worldKey:'demo:other'},{speakerUuid:uid},{speakerUuid:null},{speakerKind:'npc'},{worldUuid:guest},
  {occurredAt:scene.sampledAt+1000},{expiresAt:scene.sampledAt+31000},{seq:3},{messageId:'not_an_id'},
  {scope:'private'},{cancelled:true},{depth:3},{replyTo:uid}])
  assert(!directed(viewer,{...line,...bad},scene.sampledAt));
assert(!directed(viewer,line,scene.sampledAt+30001));
assert(!directed(scene,line,scene.sampledAt));
assert.equal(directed(viewer,{...line,depth:2,replyTo:uid,speakerKind:'hosted_player'},scene.sampledAt)?.meta.canWake,false);
console.log('PASS directed nearby, external identity, listener, channel, clock and bounded social turns');
assert(validScene(packet,scene,0,scene.sampledAt));
for(const changed of [{bootId:'other'},{bodyUuid:'other'},{generation:0},{actorId:'other'},
  {worldKey:'overworld'},{worldUuid:undefined},{sampledAt:scene.sampledAt-1501},{sequence:0}]){
  assert(!validScene({...packet,...changed},scene,0,scene.sampledAt));
}
const id='original_123';
const receipt={...packet,action:'move',evidence:{sequence:3,before:[0.5,70,.5],after:[1.5,70,.5],steps:1},
  status:'completed',requestId:id,reason:'verified',verified:true,terminal:true,retryAllowed:false};
assert(validReceipt(receipt,id,scene));
for(const changed of [{requestId:'other_12345'},{leaseId:'other'},{verified:false},{terminal:false},
  {worldKey:'none'},{retryAllowed:true},{evidence:{}}]){
  assert(!validReceipt({...receipt,...changed},id,scene));
}
const core=new Continuity();
const time=scene.sampledAt;
let read;
for(let i=0;i<6;i++) read=core.read(scene,'read_'+i,time+i);
assert(read?.streak && read.streak>=4);
assert(read?.advice?.stage);
const changed=core.read({...scene,worldKey:'demo:valley'},'view_7',time+11);
assert.equal(changed.streak,0);
assert.notEqual(read?.repeatReadKey,changed.repeatReadKey);
const watch=new Continuity();
watch.pending(id,'move',time);
assert.equal(watch.idle(time+50000,true),null);
let t=time,tries=0;
while(t<time+100_000){
  if(watch.due(t))tries++;
  t+=1000;
}
assert.equal(tries,4);
assert.deepEqual(watch.blocked,[id]);
assert(watch.resolved(receipt));
assert.equal(watch.idle(t,true),null);
assert.equal(watch.idle(t+10000,true),'initial');
watch.hold();
assert.equal(watch.idle(t+100000,true),null);
assert.equal(qideng.defaults().enabled,false);
assert.equal(qideng.defaults().continuous,false);
console.log('PASS Cortico + shared Core, identity, read streak, world change, four bounded probes, wake and hold');

if(process.argv[2]==='--fixture'||process.argv[2]==='--social'){
  const social=process.argv[2]==='--social';
  // Profiles here are generated only by the guarded process_player fixture, not supplied by the model.
  const [profile,python,bodyUuid]=process.argv.slice(3);
  const cfg:Config={...qideng.defaults(),enabled:true,continuous:social,python,profile,realm:'test-city',actor:'kirito_test',bodyUuid};
  const ctx={id:'qideng',timezone:'Asia/Shanghai',cfg} as WorldContext<Config>;
  const world=qideng.create(ctx);
  const events:Row[]=[];
  const triggers:Array<unknown>=[];
  const host={pushEvent:async (e:Row,o:Row)=>{events.push(e);triggers.push(o?.trigger);return e;}} as unknown as WorldHost;
  const toolList=world.tools();
  let serial=0;
  async function invoke(name:string,input:Row={},failure=false, callId='step_'+(++serial),signal?:AbortSignal){
    const tool=toolList.find(t=>t.name==='qideng_'+name);
    assert(tool);
    const req={role:'main',callId,signal} as ToolCallContext;
    const result=await tool.handler(input,req);
    assert(typeof result==='object');
    const r=JSON.parse(result.text);
    assert.strictEqual(!!result.failed,failure,name+' '+r.reason);
    assert(!('leaseId' in r));
    return r;
  }
  await world.start(host);
  try{
    assert.equal(events[0].type,'qideng.ready');
    assert(!toolList.some(t=>t.name.includes('command')));
    console.log('ONLINE');
    for await (const _ of process.stdin){break;}
    if(social){
      const peer=process.argv[6];
      const delay=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
      assert(world.onRunPhase);
      world.onRunPhase({state:'idle',running:[],enteredAt:new Date().toISOString()});
      const letters=()=>events.filter(e=>e.type==='qideng.nearby');
      for(let i=0;i<90&&!letters().length;i++)await delay(100);
      world.onRunPhase({state:'model',running:[],enteredAt:new Date().toISOString()});
      assert.equal(letters().length,1);
      const ev=letters()[0];
      assert.equal(triggers[events.indexOf(ev)],'debounce');
      assert.equal(ev.origin,'external');
      assert.equal(ev.senderKey,'player/'+peer);
      const meta=ev.meta as Row;
      assert.equal(meta.listenerUuid,bodyUuid);
      assert.equal(meta.speakerUuid,peer);
      assert.equal(meta.scope,'nearby');
      assert.equal(ev.text,'@QdCity 要去看桥吗？');
      await delay(200);
      const before=await invoke('observe');
      assert(!JSON.stringify(before).includes('要去看桥'));
      assert(before.facts.entities.some((e:Row)=>e.uuid===peer&&e.type==='minecraft:player'));
      const sent=await invoke('say',{observationId:before.observationId,uuid:peer,
        text:'好，一起去看桥。',replyTo:meta.messageId});
      assert.equal(sent.evidence.event.listenerUuid,peer);
      assert.equal(sent.evidence.event.replyTo,meta.messageId);
      assert.equal(sent.evidence.event.operationId,sent.requestId);
      const check=await invoke('result',{requestId:sent.requestId});
      assert(check.replayed);
      assert(!JSON.stringify(check).includes('一起去看桥'));
      await invoke('observe');
      assert.equal(letters().length,1);
      assert.equal((await invoke('pause')).autonomousWake,false);
      console.log('PASS idle subscription, attributed single event, nearby speech, durable ID, hold');
    }else{
    let home=await invoke('observe');
    for(let i=0;i<20&&home.facts.companion?.state!=='present';i++){
      await new Promise(resolve=>setTimeout(resolve,250));
      home=await invoke('observe');
    }
    assert.equal(home.facts.canConsultCompanion,true);
    const partner=home.facts.companion;
    assert.equal(partner.state,'present');
    assert.equal(partner.careConsent,false);
    const guidance=await invoke('consult',{observationId:home.observationId,uuid:partner.bodyUuid,
      companionId:partner.actorId,generation:partner.generation,topic:'direction'});
    assert.equal(guidance.evidence.event.operationId,guidance.requestId);
    assert.equal(guidance.externalSpeechEvent,true);
    assert(!('text' in guidance.evidence.event));
    const adviceReceipt=await invoke('result',{requestId:guidance.requestId});
    assert(adviceReceipt.replayed);
    const start=await invoke('observe');
    const advice=events.filter(e=>e.type==='qideng.conversation'&&(e.meta as Row)?.speakerKind==='companion');
    assert.equal(advice.length,1);
    assert.equal(advice[0].origin,'external');
    assert.equal(advice[0].senderKey,'companion/'+partner.actorId);
    assert.equal((advice[0].meta as Row)?.scope,'self');
    assert.equal((advice[0].meta as Row)?.operationId,guidance.requestId);
    assert.equal(triggers[events.indexOf(advice[0])],'piggyback');
    assert(!JSON.stringify([start,adviceReceipt,guidance]).includes(String(advice[0].text)));
    console.log('PASS owner opt-in, consultation, single external event, no self-wake or repeated line');
    const move={at:[9,-60,8],observationId:start.observationId};
    const cancelled=await invoke('move',move,true,'preabort',AbortSignal.abort());
    assert(cancelled.dispatchSkipped);
    const changed=await invoke('move',move,false,'first-step');
    assert.deepEqual(changed.evidence.after,[9.5,-60,8.5]);
    const replay=await invoke('move',move,true,'first-step');
    assert.equal(replay.reason,'observe_current_world');
    const receipt=await invoke('result',{requestId:changed.requestId});
    assert.equal(receipt.replayed,true);
    assert.deepEqual(receipt.evidence,changed.evidence);
    console.log('PASS official World actual move, pre-abort, stale view and original ID');
    const craft=await invoke('observe');
    assert(craft.facts.craftOptions.some((c:Row)=>c.itemId==='minecraft:oak_planks'));
    const produced=await invoke('craft',{observationId:craft.observationId,revision:craft.facts.menuRevision,
      itemId:'minecraft:oak_planks'});
    assert.equal(produced.evidence.crafted,4);
    assert.equal(produced.evidence.event.type,'craft');
    const current=await invoke('observe');
    assert.equal(current.facts.inventory.find((i:Row)=>i.itemId==='minecraft:oak_planks').count,4);
    console.log('PASS official World craft, actual ingredients and output');
    console.log('TRAVEL');
    // No stdin reuse; the fixture uses an isolated barrier file, never a timestamp guess.
    const { readFile }=await import('node:fs/promises');
    const marker=profile+'.travel';
    for(let i=0;i<240 && await readFile(marker,'utf8').catch(()=>'')!=='ready';i++)
      await new Promise(resolve=>setTimeout(resolve,50));
    const denied=await invoke('move',{at:[10,-60,8],observationId:current.observationId},true);
    assert.equal(denied.reason,'body_or_world_changed');
    const next=await invoke('observe');
    assert.equal(next.worldKey,'minecraft:the_end');
    console.log('PASS regular action rejected across worlds');
    for(let i=0;i<240 && await readFile(marker,'utf8').catch(()=>'')!=='talk';i++)
      await new Promise(resolve=>setTimeout(resolve,50));
    const atHome=await invoke('observe');
    const who=atHome.facts.entities.find((e:Row)=>e.characterId==='r01');
    assert(who);
    const answer=await invoke('talk',{uuid:who.uuid,generation:who.bodyGeneration,
      observationId:atHome.observationId,topic:'work'});
    assert.equal(answer.evidence.event.operationId,answer.requestId);
    assert.equal(answer.externalSpeechEvent,true);
    const after=await invoke('observe');
    assert.equal(events.filter(e=>e.type==='qideng.conversation').length,2);
    const message=events.find(e=>e.type==='qideng.conversation'&&(e.meta as Row)?.speakerKind==='resident');
    assert.equal(message?.origin,'external');
    assert.equal(message?.senderKey,'resident/r01');
    assert(!JSON.stringify(after).includes(String(message?.text)));
    assert(!('text' in answer.evidence.event));
    assert.equal((await invoke('pause')).autonomousWake,false);
    console.log('PASS correct resident, single external speech event, no duplicate text, explicit pause');
    }
  }finally{
    await world.stop();
  }
}
