import {cmd,create,sleep,assert} from './qa-helpers.mjs'
const seats=[]
const login=async name=>{
 const c=create(name,'companion-'+seats.length)
 c.buf=[]
 c.bot._client.on('custom_payload',({channel,data})=>{
 if(channel==='qiandengji:maids'){
  let p
  try {p=JSON.parse(data.toString('utf8'))}catch{return}
  c.buf.push(p);c.data.wire.push({channel,at:Date.now(),v:p})
 }})
 seats.push(c)
 await c.ready()
 return c
}
const prefix=(c,s,index)=>c.data.messages.slice(index).find(m=>m.text.startsWith(s))?.text?.slice(s.length)
async function plain(c,s,head){
 const ix=c.data.messages.length
 await c.ask('/'+s,null,5000,450)
 await c.wait(()=>!!prefix(c,head,ix))
 return JSON.parse(prefix(c,head,ix))
}
async function sub(c){
 c.bot._client.write('custom_payload',{channel:'minecraft:register',data:Buffer.from('qiandengji:maid_request\0qiandengji:maids')})
 await c.wait(()=>c.buf.some(x=>x.action==='transport'))
 const msg=c.buf.find(x=>x.action==='transport')
 c.check(msg?.data?.companionFields&&msg.data.companionCommand==='/qdcompanion','handshake announces companion semantics')
}
let q=0
async function request(c,label,verb,tgt='',args='',mode='native',ident=''){
 const requestId=ident||'smoke_'+(++q)+'_'+Date.now()
 const command=['/'+label,verb,tgt,requestId,args].filter(Boolean).join(' ')
 const start=c.buf.length
 if(mode==='native')c.bot._client.write('custom_payload',{channel:'qiandengji:maid_request',data:Buffer.from(JSON.stringify({schema:1,protocol:'qiandengji-maids/v1',command}))})
 else await c.ask(command,null,5000,180)
 const arrivals=()=>c.buf.slice(start).filter(x=>x.requestId===requestId&&x.action===verb)
 await c.wait(()=>arrivals().length>0)
 const m=arrivals()[0]
 assert(m.protocol==='qiandengji-maids/v1'&&m.recipientUuid===c.bot.player.uuid)
 await sleep(150)
 assert.equal(arrivals().length,1)
 c.put()
 return m
}
async function run(){
 const a=await login('ag_QAcomp'), b=await login('ag_QAvisit')
 const check=a.check
 cmd('minecraft:tp ag_QAcomp -589.5 91 -307.5','minecraft:tp ag_QAvisit -587.5 91 -307.5')
 await sleep(1550)
 const status=()=>plain(a,'qdcompanion guide status','QD_GUIDE ')
 let st=await status()
 check(st.enabled,'owner sees active Partner guide under new command')
 if(!st.guide)await plain(a,'qdcompanion guide claim','QD_GUIDE ')
 await sleep(1400)
 st=await status()
 const body=st.guide?.companionId
 check(body&&st.guide.confirmed&&!st.guide.maidId&&st.loaded,'guide claimed original body and confirmed')
 const old=await plain(a,'qdmaid guide status','QD_GUIDE ')
 check(old.guide.maidId===body&&old.guide.companionId===body,'old guide and new guide agree')
 const fast=await plain(a,'qdcompanion list qa_text','QD_MAID ')
 check(fast.data.companions.length===1&&fast.data.companions[0].companionId===body,'unsubscribed standard JSON')
 await sub(a);await sub(b)
 const reply=await request(a,'qdcompanion','list'),prior=await request(a,'qdmaid','list')
 const peer=reply.data.companions[0]
 check(reply.ok&&prior.ok&&peer.companionId===body&&!peer.maidId&&!reply.data.maids&&prior.data.maids[0].maidId===body&&prior.data.maids[0].companionId===body,'same native body, separate standard and legacy list')
 const ctx=await request(a,'qdcompanion','context',body),oldCtx=await request(a,'qdmaid','context',body,'','command')
 check(ctx.data?.companionId===body&&!ctx.data.maidId&&oldCtx.data.maidId===body&&oldCtx.data.companionId===body,'old slash command and standard native context refer to same body')
 check(ctx.data?.projectedEntityUuid===oldCtx.data?.projectedEntityUuid&&ctx.data?.generationSha256===oldCtx.data?.generationSha256,'existing projection and generation preserved')
 const near=await request(b,'qdcompanion','nearby')
 const other=near.data.companions.find(r=>r.companionId===body)
 check(!!other&&!other.maidId&&!other.owned&&!other.ownerId&&!other.ownerUuid&&!other.inventory&&!other.speech,'visitor can correlate visible body without owner data')
 const denied=await request(b,'qdcompanion','inventory',body)
 check(!denied.ok&&!denied.data?.slots,'visitor still denied inventory')
 const alone=await request(b,'qdmaid','list')
 check(!alone.data.maids.some(r=>r.maidId===body),'visitor has no ownership')
 const op='partnerqa_'+Date.now()
 const f=await request(a,'qdcompanion','follow',body,'','native',op)
 const rr=await request(a,'qdmaid','receipt',body+' '+op)
 const standard=await request(a,'qdcompanion','receipt',body+' '+op)
 check(f.ok&&rr.ok&&standard.ok&&rr.data.operationId===op&&standard.data.operationId===op&&rr.data.status===standard.data.status&&standard.data.companionId===body&&rr.data.maidId===body,'same operation ID query without repeating original request')
 check(!JSON.stringify(standard.data).includes('"maidId":'),'new receipt omits legacy identity from nested body')
 const foreign=await request(b,'qdcompanion','receipt',body+' '+op)
 check(!foreign.ok&&!foreign.data?.observation,'visitor cannot view owner receipts')
 const first=await a.ask('/mycli arena status --json','MC_TRIAL_STATE')
 console.log('fields',Object.keys(first).filter(k=>/companion|maid|present/i.test(k)))
 check(!b.buf.some(pkt=>pkt.requestId===op),'no cross-listener response')
}
try{await run()}catch(e){console.error(e);process.exitCode=1}
finally{for(const s of seats){s.put();s.bot.quit()}await sleep(400);process.exit(process.exitCode||0)}
