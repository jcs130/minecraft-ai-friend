import {create,sleep,cmd,phase,assert} from '../../companion-1215/it/qa-helpers.mjs'
import {readFileSync} from 'node:fs'
const [name,id]=process.argv.slice(3)
assert(id==='undead_crypt'&&/^QA[A-Za-z0-9]+$/.test(name))
const expected=JSON.parse(readFileSync(phase+'-'+name+'-results.json'))[id]
assert(expected?.run)
const a=create(name,'reconnect')
const status=()=>a.ask('/mycli dungeon status '+id+' --json','MC_SITE_DUNGEON_STATE')
try{
 await a.ready()
 const before=await status()
 console.log('status',before.active,before.phase,before.failures,before.stage,before.target,before.lastOutcome?.reason,a.pos(),before.nextAction)
 a.check(before.run===expected.run && before.active && before.participant,'original restored')
 cmd('minecraft:effect give '+name+' minecraft:absorption 100 40 true')
 let sent=false,cleared=false
 for(let i=0;i<22;i++){
   const s=await status()
   if(!s.active){a.check(s.lastOutcome.run===expected.run && s.lastOutcome.rewardStatus==='ready','single receipt after checkpoint');break}
   a.check(s.run===expected.run&&s.stage===3,'third room retained')
   console.log(s.phase,s.paused,s.target,a.pos())
   if(s.phase==='moving'&&!sent){
      sent=true
      assert(String(s.target)==='-535,22,-187')
      cmd('minecraft:tp '+name+' -534.5 22 -186.5')
   }
   if(s.phase==='fighting'&&!cleared){
     cleared=true
     cmd('minecraft:kill @e[tag=afu_site_undead_crypt]')
   }
   await sleep(780)
 }
 const result=await status()
 a.check(!result.active && result.lastOutcome?.run===expected.run && result.lastOutcome?.rewardStatus==='ready','resumed and ready for original')
 const claim=await a.ask('/mycli dungeon claim undead_crypt --json','MC_SITE_DUNGEON_RESULT')
 a.check(claim.success&&claim.run===expected.run,'claim after reconnect')
 const after=await status()
 a.check(after.lastOutcome?.rewardStatus==='claimed' && after.lastOutcome?.rewardDelivery==='personal_stash','stored')
}finally{a.put();a.bot.quit();await sleep(330)}
