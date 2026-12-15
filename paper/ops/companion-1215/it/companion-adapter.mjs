// Exercises the exact checked-in agent adapter, no mocked login or role binding.
import {createCompanionPort,createMaidPort} from '../../../integrations/touhou-maids/agent/maid-port.mjs'
import {cmd,create,sleep} from './qa-helpers.mjs'

const c=create('ag_QAcomp','joint')
const {check}=c
const accounts=[c],ports=[]
async function port(a,legacy=false) {
 const api=(legacy?createMaidPort:createCompanionPort)(a.bot)
 ports.push(api)
 await a.wait(()=>api.companionFields===true)
 return api
}
async function run(){
 await c.ready()
 const guest=create('ag_QAvisit','joint-other')
 accounts.push(guest)
 await guest.ready()
 cmd('minecraft:tp ag_QAcomp -589.5 91 -307.5','minecraft:tp ag_QAvisit -587.5 91 -307.5')
 await sleep(1700)
 const wire=[]
 const receive=(a)=>a.bot._client.on('custom_payload',p=>{
  if(p.channel==='qiandengji:maids'){
   let value=JSON.parse(p.data.toString('utf8'))
   wire.push({recipient:a.bot.player.uuid,action:value.action,id:value.requestId,to:value.recipientUuid})
  }
 })
 for(const a of accounts)receive(a)
 const api=await port(c)
 const v=await port(guest)
 const list=await api.request({action:'list'})
 check(list.ok&&list.data?.companions?.length===1&&!list.data.maids,'#685 negotiated one owned companion')
 const owned=list.data.companions[0],id=owned.companionId
 check(id&&owned.owned!==false&&!owned.maidId,'canonical id no duplicate')
 const ctx=await api.request({action:'context',companionId:id})
 check(ctx.ok&&ctx.data.companionId===id&&!ctx.data.maidId,'#685 context binds exact body')
 c.data.contextSummary=Object.keys(ctx.data)
 const near=await v.request({action:'nearby'})
 check(near.ok&&near.data.companions.some(x=>x.companionId===id&&!x.owned),'second authenticated viewer sees public row')
 const op='adapter_'+Date.now()
 const sent=await api.request({action:'follow',companionId:id,requestId:op})
 check(sent.ok&&sent.requestId===op,'owner request sent once')
 const proof=await api.request({action:'receipt',companionId:id,operationId:op,operationAction:'follow'})
 check(proof.ok&&proof.data.operationId===op&&proof.data.companionId===id,'retained original request key')
 const denied=await v.request({action:'receipt',companionId:id,operationId:op,operationAction:'follow'})
 check(!denied.ok&&!denied.data?.observation,'foreign receipt not disclosed')
 api.close()
 const originalPlayerUuid=c.bot.player.uuid
 const disconnected=new Promise(resolve=>c.bot.once('end',resolve))
 c.bot.quit()
 await disconnected
 await sleep(1100)
 const resumed=create('ag_QAcomp','joint-resumed')
 accounts.push(resumed)
 await resumed.ready()
 check(resumed.bot.player.uuid===originalPlayerUuid,'fresh connection same player')
 receive(resumed)
 const old=await port(resumed,true)
 const read=await old.request({action:'receipt',maidId:id,operationId:op,operationAction:'follow'})
 check(read.ok&&read.data.operationId===op&&read.data.maidId===id&&read.data.status===proof.data.status,'legacy tool reads original canonical operation')
 c.data.wire=wire;c.put()
 check(wire.filter(r=>r.id===op&&r.action==='follow').length===1&&wire.every(r=>r.recipient===r.to),'single delivery, no cross-listener copy')
 c.data.wire=wire
 c.data.proof={op,id,status:read.data.status}
 c.put()
}
try{await run()}finally{for(const p of ports)p.close();for(const a of accounts){a.put();a.bot.quit()}}
