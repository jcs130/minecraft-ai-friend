import {cmd,create,sleep,assert,Vec3} from '../../companion-1215/it/qa-helpers.mjs'
import {readFileSync} from 'node:fs'

const [leader,second,site]=process.argv.slice(3)
const config=JSON.parse(readFileSync('next.json')).sites[site]
assert(config&&['world','aincrad'].includes(config.world))
assert(/^QA[A-Za-z0-9]+$/.test(leader)&&/^ag_QA[A-Za-z0-9]+$/.test(second))
const w='minecraft:'+(config.world==='world'?'overworld':'aincrad')
const place=config.approach.entry
const f=config.rooms[0].center
const a=create(leader,'muster-first')
let b
const near=(peer,q)=>peer.bot.entity.position.distanceTo(new Vec3(q[0]+.5,q[1],q[2]+.5))<3
const at=(name,[x,y,z],dx=0)=>cmd('minecraft:execute in '+w+' run minecraft:tp '+name+' '+(x+.5+dx)+' '+y+' '+(z+.5))
const request=async(peer,line)=>peer.ask(line+' --json','MC_SITE_DUNGEON_RESULT',8000,500)
try {
 await a.ready()
 b=create(second,'muster-second')
 await b.ready()
 cmd('minecraft:gamerule doMobSpawning false')
 at(leader,place)
 at(second,place,1)
 await a.wait(()=>near(a,place)&&near(b,place),12000)
 await sleep(950)
 const denied=await request(a,'/mycli dungeon enter '+site)
 const warning=(f,name)=>f.equipmentWarnings.some(w=>w.name===name&&w.missing.length>0)
 console.log('offer',JSON.stringify(denied).slice(0,600))
 a.check(denied.requiresConfirmation && !denied.success && warning(denied,leader)&& warning(denied,second),'individual gear warning for both human-style name and agent')
 a.check(near(a,place)&&near(b,place),'no premature passage')
 const valid=r=>r.nextCommand==='/mycli dungeon enter '+site+' --confirm '+r.confirmationId&&/^[a-f0-9-]{36}$/.test(r.confirmationId)
 assert(valid(denied))
 // Change readiness after the offer. A stale confirmation must not change either player's location.
 cmd('minecraft:item replace entity '+second+' armor.head with minecraft:iron_helmet')
 await sleep(550)
 const changed=await request(a,denied.nextCommand)
 a.check(valid(changed)&&changed.confirmationId!==denied.confirmationId && !changed.success && near(a,place)&&near(b,place),'changed equipment invalidates the stale confirmation')
 a.check(warning(changed,second)&&warning(changed,leader),'replacement warning still names each missing loadout')
 const result=await request(a,changed.nextCommand)
 console.log('arrival',JSON.stringify(result).slice(0,350))
 await a.wait(()=>near(a,f)&&near(b,f),6000)
 a.check(result.success && result.companionsEntered?.includes(second) && !Object.keys(result.companionsStayed??{}).length,'confirmed roster entered together')
 a.check(a.bot.entity.position.distanceTo(b.bot.entity.position)>.65,'separate safe landings')
 const closed=await request(a,changed.nextCommand)
 a.check(!closed.success&&near(a,f)&&near(b,f),'duplicate passage refused')
 for (const q of [a,b]){
   const out=await request(q,'/mycli dungeon exit '+site)
   q.check(out.success && near(q,place),'free exit without starting a session')
 }
 a.check(near(a,place)&&near(b,place)&&a.bot.entity.position.distanceTo(b.bot.entity.position)>.65,'two safe ground returns')
} catch(e) {
 console.log(a.data.messages.slice(-5).map(m=>m.text.slice(0,120)))
 console.error(e.stack?.slice(0,350));process.exitCode=1
} finally {
 for(const q of [a,b]){if(q){q.put();q.bot.quit()}}
 await sleep(350)
}
