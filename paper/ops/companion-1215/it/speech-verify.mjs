import {randomUUID} from 'node:crypto'
import {createServer} from 'node:http'
import {create,cmd,sleep,assert} from './qa-helpers.mjs'
import {receiver} from '../../../integrations/touhou-maids/tests/svc-receiver.mjs'
import {readFileSync} from 'node:fs'
const dir='game/plugins/qiandeng-villager-quests/'
const cfg=JSON.parse(readFileSync(dir+'villager-body-port.json','utf8'))
const binding=cfg.bindings[0]
const {bodyId}=binding
assert.equal(bodyId,'64131d0f-cb6d-4d57-8821-93e8200633ee')
assert.equal(cfg.port,29770)
assert.equal(cfg.tokenFile,'bridge.tmp')
const api=async (operation,args={})=>{
 const r=await fetch('http://127.0.0.1:29770/villager-body',{method:'POST',redirect:'error',headers:{'content-type':'application/json','authorization':'Bearer '+readFileSync(dir+'bridge.tmp','utf8').trim()},body:JSON.stringify({...binding,operation,...args}),signal:AbortSignal.timeout(6500)})
 const x=await r.json()
 if(!r.ok)throw new Error('port '+r.status+' '+(x.code||x.error?.code||x.reason||JSON.stringify(x).slice(0,140)))
 assert(x.protocol==='qiandengji-villager-body/v1')
 return x
}
let plays=0
const synth=createServer((req,res)=>{
 if(req.headers.authorization!=='Bearer '+readFileSync('game/plugins/QiandengVoice/bridge.token','utf8').trim()||req.url!='/v1/tts/stream')return res.writeHead(404).end()
 req.resume()
 res.writeHead(200,{'Content-Type':'application/octet-stream','X-Qiandeng-PCM':'s16le-mono-48000','Transfer-Encoding':'chunked'})
 plays++
 const a=Buffer.alloc(960*2)
 for(let i=0;i<960;i++)a.writeInt16LE(Math.round(2300*Math.sin(i*Math.PI/48)),i*2)
 for(let i=0;i<96;i++)res.write(a)
 res.end()
})
await new Promise(r=>synth.listen(29769,'127.0.0.1',r))
const peers=[]
const hex=s=>s.replaceAll('-','').toLowerCase()
let generation
async function login(name,target,subscribe=true){
 const who=create(name,'spoke')
 peers.push(who)
 who.raw=[]
 who.bot._client.on('system_chat',pk=>{let line=JSON.stringify(pk.content,(_,v)=>typeof v==='bigint'?v.toString():v);if(line.includes('qdv:')||line.includes('麦田的青禾'))who.raw.push({line,at:Date.now()})})
 await who.ready()
 cmd('minecraft:tp '+name+' '+target)
 await sleep(1000)
 who.rx=await receiver(who.bot,{port:29767})
 if(subscribe){
 const requestId=randomUUID()
 who.bot._client.write('custom_payload',{channel:'mcagent:voice',data:Buffer.concat([Buffer.from([1]),Buffer.from(JSON.stringify({op:'subscribe',requestId,captions:'events'}))])})
 await who.wait(()=>who.data.wire.some(({v})=>v.requestId===requestId&&v.state==='subscribed'),4800)
 }
 who.proofs=()=>who.data.wire.filter(({v})=>v.type==='npc_spoken_text').map(({at,v})=>({...v,at}))
 who.store=()=>{who.data.captions=who.raw;who.data.headers=who.rx.state.entityHeaders;who.put()}
 return who
}
async function say(requestId,text){
 const r=await api('call',{generation,tool:'mc_villager',requestId,arguments:{action:'speak',text,requestId}})
 const inner=JSON.parse(r.result.content[0].text)
 assert(inner.ok&&inner.data.operationId===requestId)
 console.log('receipt',inner.data.status,inner.data.data?.voice?.status?.state)
 return inner.data
}
try{
 const a=await login('ag_QAhear','-589.5 111 -307.5')
 cmd('minecraft:fill -595 109 -312 -563 109 -302 minecraft:stone','minecraft:tp ag_QAhear -589.5 110 -307.5','minecraft:time set 4000')
 await sleep(800)
 if(!(await api('roster')).villagers[0]?.loaded)
  cmd('minecraft:summon minecraft:villager -586.5 110 -307.5 {UUID:[I;1678974223,-882029225,-2011065368,537277422],PersistenceRequired:1b,Invulnerable:1b,Silent:1b,Tags:["qa-voice"],Attributes:[{Name:"minecraft:generic.movement_speed",Base:0.0}]}')
 await sleep(800)
 cmd('minecraft:tp '+bodyId+' -586.5 110 -307.5')
 await sleep(500)
 assert((await api('roster')).villagers.some(v=>v.bodyId===bodyId&&v.loaded))
 generation=(await api('bind')).generation
 await sleep(2150)
 if(process.argv[3]==='reconnect'){
 const op1='lab_disconnect_'+randomUUID().replaceAll('-','')
 const thing=await say(op1,'我去田里看看。')
 const id=thing.data.textDelivery.messageId
 await a.wait(()=>a.proofs().some(x=>x.state==='active'&&x.messageId===id))
 await a.wait(()=>a.rx.state.audio>0)
 a.store()
 a.rx.close();a.bot.quit()
 await sleep(550)
 const again=await login('ag_QAhear','-589.5 110 -307.5')
 await sleep(380)
 again.check(!again.raw.length&&!again.proofs().length&&!again.rx.state.audio,'new connection gets no queued transcript or old evidence')
 const query=await say(op1,'我去田里看看。')
 await sleep(380)
 again.check(query.data.textDelivery.messageId===id&&!again.raw.length&&plays===1,'re-query after listener reconnection returns only the existing record')
 const op2='lab_second_'+randomUUID().replaceAll('-','')
 const dialogue=await say(op2,'我去田里看看。')
 const fresh=dialogue.data.textDelivery.messageId
 await again.wait(()=>again.proofs().some(x=>x.state==='revoked'&&x.messageId===fresh))
 again.check(again.raw.length===1&&again.proofs().length===2&&again.rx.state.audio===96&&id!==fresh,'new receipt and sound only on the new connection')
 }else{
 const b=await login('ag_QAnear','-585.5 110 -309.5',false)
 const c=await login('ag_QAaway','-566.5 110 -307.5')
 cmd('minecraft:tp '+bodyId+' -586.5 110 -307.5')
 await sleep(1850)
 const text='田里麦子长得怎么样？'
 const operation=()=> 'qa_talk_'+randomUUID().replaceAll('-','')
 const stepA=operation()
 const x=await say(stepA,text)
 const proof=(v,op,key='active')=>v.proofs().find(row=>row.state===key&&row.messageId===op)
 const msg=x.data.textDelivery.messageId
 a.check(!!msg&&msg==='qdv:'+x.data.voice.status.requestId,'VQ caption matches the voice ledger')
 await a.wait(()=>proof(a,msg,'revoked'),5000)
 const first=proof(a,msg)
 a.check(!!first&&first.channelId&&first.actorUuid===bodyId&&first.recipientUuid===a.bot.player.uuid&&first.text===text,'binding ties actor and receiving connection to exact caption')
 a.check(first.scope==='nearby'&& first.speakerKind==='villager'&&first.transport==='simple_voice_chat_entity'&&first.worldKey==='minecraft:overworld'&&first.expiresAt-first.issuedAt===35000,'scope, world and lifetime')
 a.check(a.raw.length===1&&a.raw[0].line.includes('"insertion"')&&a.raw[0].line.includes(msg)&&a.raw[0].at<=first.at,'one original caption with insertion')
 const headers=a.rx.state.entityHeaders
 a.check(headers.length===96&&headers.every(([ch,who])=>ch===hex(first.channelId)&&who===hex(first.senderUuid)),'every SVC frame matches the channel and sender from the binding')
 const vis=Object.values(a.bot.entities).find(x=>x.uuid===first.senderUuid)
 a.check(!!vis,'sender exists in receiving client entity list')
 if(process.argv[3]==='avatar')a.check(first.senderUuid!==bodyId&&vis.type==='player','actual Citizens projection')
 const end=proof(a,msg,'revoked')
 a.check(!end.text&&!end.speakerName&&end.endedAt>=first.issuedAt&&end.endedAt<=first.expiresAt&&end.channelId===first.channelId,'revocation contains no transcript')
 a.check(b.raw.length===1&&b.rx.state.entityHeaders.length===96&&!b.proofs().length,'connected, captions not subscribed: former speech and text only')
 a.check(!c.raw.length&&!c.rx.state.audio&&!c.proofs().length,'out-of-range subscriber receives nothing')
 await say(stepA,text)
 await sleep(380)
 a.check(plays===1&&a.rx.state.audio===96&&a.raw.length===1&&a.proofs().length===2,'original operation replay does not emit again')
 const stepB=operation()
 const y=await say(stepB,text)
 const msgB=y.data.textDelivery.messageId
 await a.wait(()=>proof(a,msgB),5000)
 a.check(msg!==msgB&&proof(a,msgB).channelId!==first.channelId,'same phrase with another operation is distinct')
 await a.wait(()=>a.rx.state.audio>=103,3000)
 cmd('minecraft:tp ag_QAhear -565.5 110 -306.5')
 await a.wait(()=>proof(a,msgB,'revoked'),1450)
 const revoked=proof(a,msgB,'revoked')
 a.check(revoked.endedAt-proof(a,msgB).issuedAt<1500,'listener left mid-utterance, binding closed early')
 await sleep(1800)
 a.check(a.rx.state.audio<192&&b.rx.state.audio===192&&plays===2,'remaining listener finishes sound, departed listener stops')
 a.check(!a.rx.state.errors&&!b.rx.state.errors&&!c.rx.state.errors,'valid SVC packets only')
 console.log('RESULT',first.actorUuid,first.senderUuid,first.channelId,vis.type,
  'frames',a.rx.state.audio,b.rx.state.audio,c.rx.state.audio,'leaving revoked in',revoked.endedAt-proof(a,msgB).issuedAt)
 }
} finally {
 if(generation)await api('release',{generation}).catch(()=>{})
 for(const p of peers){p.store?.();p.rx?.close();if(!p.bot._client.ended)p.bot.quit()}
 synth.closeAllConnections();synth.close()
}
