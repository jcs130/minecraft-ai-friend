import {createRequire} from 'node:module'
import {readFileSync,writeFileSync,appendFileSync,existsSync} from 'node:fs'
import assert from 'node:assert/strict'
import {setTimeout as sleep} from 'node:timers/promises'
import {installRecipePacketBypass} from '../../../ops/mineflayer-client-compat.mjs'
import {resolve} from 'node:path'
const req=createRequire(resolve('package.json'))
const {createBot}=req('mineflayer')
const phase=process.argv[2], name='ag_QAForest'
const props=readFileSync('game/server.properties','utf8')
assert(/^r[0-9a-z]+$/.test(phase)&&process.env.QD_ISOLATED_RUN===phase)
assert(existsSync(phase+'.pid')&&existsSync(phase+'.stdin')&&!existsSync(phase+'.outcome.json'))
for(const line of ['motd=ENCOUNTER-LAB-ISOLATED-29715','server-ip=127.0.0.1','server-port=29715','enable-rcon=false']){
 const key=line.split('=')[0]+'='
 assert.deepEqual(props.split(/\r?\n/).filter(l=>l.trim().startsWith(key)),[line])
}
for(let i=0;i<120;i++){
 if(readFileSync(phase+'.log','utf8').includes('Done (')) break
 if(i===119)throw Error('timeout');await sleep(1000)
}
const cmd=(...lines)=>appendFileSync(phase+'.stdin',lines.join('\n')+'\n')
const bot=createBot({host:'127.0.0.1',port:29715,username:name,version:'1.21.1',auth:'offline',hideErrors:true})
installRecipePacketBypass(bot._client)
const evidence=[]
bot.on('message',m=>{let s=m.toString().replace(/§./g,'');if(s.includes('MC_WORLD ')||s.includes('遭遇')||s.includes('巡逻')||s.includes('即将出现')||s.includes('已退出')){evidence.push(s);console.log(s);writeFileSync(phase+'.qa.json',JSON.stringify(evidence,null,2))}})
bot.on('error',err=>console.error(err.message))
bot.on('kicked',k=>console.log(String(k).slice(0,120)))
bot.once('spawn',async()=>{
 console.log('spawn',bot.entity.position)
 cmd('time set day','gamerule doDaylightCycle false','effect give '+name+' minecraft:resistance 330 4 true','effect give '+name+' minecraft:saturation 330 2 true')
 cmd('minecraft:kill @e[type=minecraft:slime]','minecraft:effect give '+name+' minecraft:regeneration 330 8 true','minecraft:tp '+name+' -80.5 -60 220.5','effect give '+name+' minecraft:strength 330 12 true','gamerule doMobSpawning false')
 await sleep(1300);bot.chat('/mycli world events status')
 for(let i=0;i<300;i++){
  await sleep(1000)
  const log=readFileSync(phase+'.log','utf8')
  if(log.includes('Encounter search ')||existsSync(phase+'.exit'))break
 }
 await sleep(3200);bot.chat('/mycli world events status --json');await sleep(1300)
 if(evidence.some(x=>x.startsWith('MC_WORLD ')&&x.includes('"phase"'))){
  const selected=evidence.findLast(x=>x.startsWith('MC_WORLD ')&&x.includes('"phase"'))
  const {id,x,y,z,profile}=JSON.parse(selected.slice(9)).encounters[0]
  const counts=()=>['bread','iron_ingot','emerald'].map(t=>bot.inventory.items().filter(it=>it.name===t).reduce((sum,it)=>sum+it.count,0))
  const before=counts()
  console.log('encounter',id,profile,x,y,z,before)
  const active=JSON.parse(selected.slice(9))
  assert.equal(active.nextAction,'approach')
  assert(!active.nextCommand&&!active.encounters[0].canJoin)
  bot.chat('/mycli world events join '+id);await sleep(850)
  cmd('minecraft:tp '+name+' '+(x+.5)+' '+y+' '+(z+.5));await sleep(2700)
  bot.chat('/mycli world events status --json');await sleep(850)
  const ready=JSON.parse(evidence.findLast(s=>s.startsWith('MC_WORLD ')&&s.includes('"phase"')).slice(9))
  assert.equal(ready.nextCommand,'/mycli world events join '+id)
  bot.chat('/mycli world events join 00000000-0000-0000-0000-000000000000');await sleep(850)
  bot.chat(ready.nextCommand);await sleep(850)
  bot.chat(ready.nextCommand);await sleep(850)
  bot.chat('/mycli world events leave '+id);await sleep(850)
  bot.chat('/mycli world events join');await sleep(750)
  cmd('minecraft:tp '+name+' '+(x+.5)+' '+y+' '+(z+.5))
  await sleep(1500)
  const types=new Set(['zombie','skeleton','pillager','vindicator'])
  let hits=0, seen={}
  for (let i=0;i<200;i++){
   if(evidence.some(s=>s.includes('encounter_end')))break
   let mob=bot.nearestEntity(e=>types.has(e.name)&&e.position.distanceTo(bot.entity.position)<25&&e.isValid)
   if(!mob){bot.clearControlStates();await sleep(240);continue}
   if(!seen[mob.id]){seen[mob.id]=mob.name;console.log('seen',mob.name,mob.id)}
   await bot.lookAt(mob.position.offset(0,1,0),true)
   let distance=bot.entity.position.distanceTo(mob.position)
   if(distance>2.75){bot.setControlState('forward',true);await sleep(100);continue}
   bot.clearControlStates();bot.attack(mob);hits++;await sleep(660)
  }
  bot.clearControlStates();await sleep(1400)
  bot.chat('/mycli world events status --json');await sleep(900)
  bot.chat('/mycli world events join');await sleep(1200)
  const after=counts(),delta=after.map((v,i)=>v-before[i])
  console.log('results',{hits,seen,before,after,delta})
  writeFileSync(phase+'.outcome.json',JSON.stringify({id,profile,x,y,z,hits,seen,before,after,delta,evidence},null,2))
 }
 assert(existsSync(phase+'.outcome.json'))
 bot.quit()
})
bot.on('end',()=>process.exit(existsSync(phase+'.outcome.json')?0:1))
setTimeout(()=>{bot.quit();process.exit(1)},350000)
