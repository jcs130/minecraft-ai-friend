import {cmd,create,sleep} from './qa-helpers.mjs'
const seats=[]
const login=async(name)=>{const c=create(name,'leaving-'+seats.length);seats.push(c);await c.ready();return c}
const party=(c,s)=>c.ask('/mycli social party '+s+' --json',s==='status'?'MC_PARTY_STATE':'MC_RPG',6000,600)
const n=c=>c.bot.username, pos=(c,x=0)=>'minecraft:tp '+n(c)+' '+(-589.5+x)+' 91 -307.5'
function equip(c){
 const item=(slot,id)=>'minecraft:item replace entity '+n(c)+' '+slot+' with minecraft:'+id
 cmd(item('armor.head','iron_helmet'),item('armor.chest','iron_chestplate'),item('armor.legs','iron_leggings'),item('armor.feet','iron_boots'),item('hotbar.0','iron_sword'),item('hotbar.1','bow'),item('hotbar.2','arrow 16'))
}
async function run(){
 const a=await login('ag_QAfirst'),b=await login('ag_QAaway'),c=await login('QAlast')
 const ask=command=>a.ask(command,'MC_TRIAL_ASSEMBLY',5000,620)
 const preview=()=>a.ask('/mycli arena status --json','MC_TRIAL_STATE',5000,610)
 const check=a.check
 const pre=await party(a,'status')
 if(pre.inParty)await party(a,'disband')
 check((await party(a,'create')).verified,'party created')
 const invite=async q=>{
  const i=await party(a,'invite '+n(q))
  const r=await q.ask('/mycli social party accept '+i.inviteId+' --json','MC_RPG',5500,720)
  check(r.verified&&r.action==='accept','native membership confirmed')
 }
 await invite(b)
 equip(a);equip(b);equip(c)
 // Ordinary players. Keep them healthy long enough to assert the leaver is not a death.
 cmd('minecraft:effect give '+n(a)+' resistance 180 10 true','minecraft:effect give '+n(c)+' resistance 180 10 true')
 cmd(pos(a),pos(c,1))
 await a.wait(()=>Math.abs(a.pos()[1]-91)<.1&&Math.abs(c.pos()[1]-91)<.1,10000)
 await sleep(1000)
 const pref=(await preview()).assembly
 check(pref?.registeredCount===2&&pref.absentCount===1&&pref.members.length===1&&pref.members[0].name===n(a)&&pref.members[0].status==='ready','absent teammate warns before start even if equipped with a bystander present')
 const first=await ask('/mycli arena start')
 check(first.phase==='confirmation_required'&&first.requiresConfirmation&&first.enteredCount===0&&first.absentCount===1&&first.confirmationId&&a.pos()[1]===91,'never silently start an unintended solo run')
 check((await preview()).assembly.confirmationId===first.confirmationId,'query confirms same pending offer')
 await party(a,'kick '+n(b))
 cmd('minecraft:tp '+n(c)+' '+n(b))
 await sleep(650)
 await invite(c)
 const second=await ask(first.nextCommand)
 check(!second.runStarted&&second.confirmationId!==first.confirmationId&&second.absentCount===1,'changed away player invalidates old confirmation')
 cmd(pos(c,2));await a.wait(()=>Math.abs(c.pos()[1]-91)<.1,7000);await sleep(600)
 const lobby=await preview()
 check(!lobby.assembly.requiresConfirmation&&lobby.assembly.registeredCount===2&&lobby.assembly.absentCount===0&&lobby.assembly.members.length===2,'arrival restores team eligibility without stale prompt')
 const third=await ask(second.nextCommand)
 check(third.enteredCount===0&&third.confirmationId&&third.absentCount===0&&third.confirmationId!==second.confirmationId,'late confirmation refused after real arrival')
 const final=await ask(third.nextCommand)
 check(final.enteredCount===2&&final.runStarted&&final.members.length===2&&!final.members.some(m=>m.name===n(b)),'actual roster enters, outsider never pulled')
 check((await preview()).participant&&((await c.ask('/mycli arena status --json','MC_TRIAL_STATE')).participant),'both server participants')
 const key='MC_TRIAL_RESULT'
 const left=new Map()
 for(const q of [a,c]) {
   const r=await q.ask('/mycli arena leave',key,5000,500)
   left.set(q,r)
   console.log('withdrawal',JSON.stringify(r))
   check(r.recipient===n(q)&&r.outcome==='cancelled'&&r.status==='cancelled'&&r.reason==='player_left'&&!r.returnPending&&r.floor===1,'own explicit leave with original run and reason')
   check(Math.abs(q.pos()[1]-91)<1,'leaver reached safe lobby')
   if(q===a){
     check(!c.data.events.some(e=>e.type===key),'no terminal event sent to continuing player')
     check((await c.ask('/mycli arena status --json','MC_TRIAL_STATE')).participant,'remaining player still in this run')
   }
 }
 check(left.get(c).run===left.get(a).run&&left.get(c).revision>left.get(a).revision,'single session with increasing revision')
 for(const q of [a,c]){
   await q.ask('/mycli arena leave',null,3500,400)
   const snap=await q.ask('/mycli arena status --json','MC_TRIAL_STATE')
   const before=left.get(q)
   check(!snap.participant&&snap.lastOutcome?.reason==='player_left'&&snap.lastOutcome?.revision===before.revision&&snap.lastOutcome?.run===before.run,'persistent end result after repeated withdrawal')
   check(q.data.events.filter(e=>e.type===key).length===1,'single terminal for each leaver')
 }
 check(!b.data.events.some(e=>e.type===key),'no terminal leak to absent player')

 await party(a,'disband')
 check(!b.data.events.some(e=>e.type==='MC_TRIAL_ASSEMBLY'),'no late roster broadcast to former party member')
}
try{await run()}catch(e){console.error(e);process.exitCode=1}
finally{for(const actor of seats){actor.put();actor.bot.quit()}await sleep(480);process.exit(process.exitCode||0)}
