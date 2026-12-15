// Isolated loopback only. Console places two *test* players, never moves the companion.
import {readFileSync,realpathSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {createCompanionPort} from '../../../integrations/touhou-maids/agent/maid-port.mjs'
import {cmd,create,sleep,assert} from './qa-helpers.mjs'
const dir='game/plugins/QiandengjiMaidBridge/'
const conf=JSON.parse(readFileSync(dir+'native-body-port.json','utf8'))
assert(conf.enabled && conf.port===29768 && conf.guideCompanions && conf.onePartnerPerPlayer && conf.bindings.length===1 && conf.bindings[0].controller==="unified")
assert.equal(realpathSync('game/'+conf.tokenFile),realpathSync(dir+'qa.tmp'))
const name='ag_QATrek',friend='QAramble'
const a=create(name,'social-track')
let b,api,lease
const request=async(operation,args={})=>{
 const answer=await fetch('http://127.0.0.1:29768/maid-body',{
  method:'POST',redirect:'error',signal:AbortSignal.timeout(6000),
  headers:{'content-type':'application/json','authorization':'Bearer '+readFileSync(dir+'qa.tmp','utf8').trim()},
  body:JSON.stringify({operation,...lease,...args})})
 const row=await answer.json()
 if(!answer.ok)throw Error(operation+' '+answer.status+' '+(row.error??'unconfirmed'))
 return row
}
async function call(action,args={}){
 const row=await request('call',{name:'mc_maids',arguments:{action,...args},...(args.requestId?{requestId:args.requestId}:{})})
 const res=JSON.parse(row.result.content[0].text)
 if(!res.data)throw Error(action+' '+(res.error||'unknown'))
 return res.data
}
async function stopAfter(row){
 const id=row.requestId
 const until=Date.now()+33000
 while(!row.terminal&&Date.now()<until){
  await sleep(220)
  row=await call('receipt',{operationId:id})
  assert.equal(row.operationId,id)
  if(row.status==='unknown')throw Error('tracked walk did not have verifiable evidence')
 }
 assert(row.terminal && row.operationId===id)
 console.log('settled',row.status,row.observation?.reason,'redirects',row.observation?.redirects,'distance',row.observation?.distance,'travel',row.observation?.distanceMoved)
 return row
}
async function test(){
 await a.ready()
 b=create(friend,'social-target')
 await b.ready()
 cmd('minecraft:tp '+name+' -11.5 -60 8.5','minecraft:tp '+friend+' 7.5 -60 8.5')
 await a.wait(()=>Math.abs(a.pos()[0]+11.5)<1 && Math.abs(b.pos()[0]-7.5)<1,8000)
 await a.ask('/qdcompanion guide recall',null,7000,1500)
 await sleep(2100)
 api=createCompanionPort(a.bot)
 await a.wait(()=>api.companionFields===true)
 const listed=await api.request({action:'list'})
 const id=listed.data?.companions?.[0]?.companionId
 assert(id && listed.data.companions.length===1 && id===conf.bindings[0].maidId && a.bot.player.uuid===conf.bindings[0].ownerId)
 lease={ownerId:a.bot.player.uuid,maidId:id,controllerId:randomUUID()}
 const bound=await request('bind')
 lease.generation=bound.generation
 const ctx=await call('context')
 assert(ctx.dimension==='minecraft:overworld' && ctx.canTrackCharacter===true &&
        ctx.characterDirectory?.some(p=>p.uuid===b.bot.player.uuid))
 const walk=(x,track=true)=>call('walk',{requestId:randomUUID(),x,y:-60,z:8.5,dimension:ctx.dimension,targetUuid:b.bot.player.uuid,...(track?{trackCharacter:true}:{})})
 const first=await walk(7.5)
 assert(!first.terminal && first.requestId && first.operationId===first.requestId)
 await sleep(610)
 cmd('minecraft:tp '+friend+' 13.5 -60 8.5')
 const done=await stopAfter(first)
 const evidence=done.observation
 assert(done.status==='completed' && done.goalCompleted && evidence.arrived && evidence.trackedCharacter && evidence.targetUuid===b.bot.player.uuid)
 assert(evidence.redirects>=1 && evidence.distance<=3 && evidence.lineOfSight && !evidence.arrivedAtRequestedPoint)
 assert(Math.abs(evidence.targetPosition.x-13.5)<.1&&evidence.actualPosition.dimension===ctx.dimension)
 const reread=await call('receipt',{operationId:done.operationId})
 assert.deepEqual(reread.observation,evidence)
 a.check(true,'retargeted inside the same verified walk and replayed its receipt only')
 cmd('minecraft:tp '+friend+' -10.5 -60 8.5')
 await sleep(500)
 const fixed=await walk(-10.5,false)
 assert(!fixed.terminal)
 cmd('minecraft:tp '+friend+' -4.5 -60 8.5')
 const result=await stopAfter(fixed)
 assert(!result.goalCompleted && result.status==='cancelled' && result.observation.reason==='team_target_moved_or_unavailable')
 a.check(true,'one-time, fixed navigation still cancels on moved target')
 const leap=await walk(-4.5)
 assert(!leap.terminal)
 cmd('minecraft:tp '+friend+' -30.5 -60 8.5')
 const jumped=await stopAfter(leap)
 assert(jumped.status==='cancelled' && !jumped.goalCompleted)
 a.check(true,'movement beyond the supported correction distance does not cause blind pursuit')
 cmd('minecraft:tp '+friend+' -4.5 -60 8.5')
 await sleep(500)
 const loss=await walk(-4.5)
 assert(!loss.terminal)
 b.bot.quit()
 const cancelled=await stopAfter(loss)
 assert(!cancelled.goalCompleted && cancelled.status==='cancelled')
 a.check(true,'target disconnect cancels without changing identity')
}
try{await test()}
catch(err){console.error(err.message,err.stack?.split('\n').slice(1,4));process.exitCode=1}
finally{
 if(lease?.generation)await request('release').catch(()=>{process.exitCode=1})
 api?.close?.()
 b?.bot.quit()
 a.bot.quit()
 await sleep(500)
}
