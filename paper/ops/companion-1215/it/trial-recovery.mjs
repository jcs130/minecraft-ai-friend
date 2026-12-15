// Isolated trial only. Production monsters must never be manipulated by this fixture.
import {readFileSync} from 'node:fs'
import {cmd,create,sleep,assert} from './qa-helpers.mjs'
const name=process.argv[3]||'QARecovery'
const mode=process.argv[4] || 'stall'
assert(['resume','stall','solo','keep'].includes(mode))
const release=mode==='resume'
const solo=mode==='solo'||mode==='keep'
const a=create(name,'mob-'+mode)
const prep=(slot,material)=>'minecraft:item replace entity '+name+' '+slot+' with minecraft:'+material
const watch=()=>Object.values(a.bot.entities).filter(e=>e.position?.y>68.5&&e.position.y<71&&e.position.x>-602&&e.position.x<-578&&e.position.z>-317&&e.position.z<-293&&['zombie','spider','skeleton','cave_spider'].includes(e.name))
const record=entities=>entities.map(e=>[e.id,e.name,...e.position.toArray().map(n=>+n.toFixed(2))])
try{
 await a.ready()
 const logPath='game/logs/latest.log'
 if(solo)cmd('minecraft:gamerule keepInventory '+(mode==='keep'?'true':'false'))
 const startByte=readFileSync(logPath).length
 cmd(prep('armor.head','iron_helmet'),prep('armor.chest','iron_chestplate'),prep('armor.legs','iron_leggings'),
     prep('armor.feet','iron_boots'),prep('hotbar.0','iron_sword'),prep('hotbar.1','bow'),prep('hotbar.2','arrow 16'),
     'minecraft:effect give '+name+' resistance 120 4 true','minecraft:tp '+name+' -589.5 91 -307.5')
 await a.wait(()=>Math.abs(a.pos()[1]-91)<.1,15000)
 await sleep(1800)
 await a.ask('/mycli arena difficulty adventure',null,3000,600)
 let assembly=await a.ask('/mycli arena start','MC_TRIAL_ASSEMBLY',6700,600)
 if(assembly.requiresConfirmation)assembly=await a.ask(assembly.nextCommand,'MC_TRIAL_ASSEMBLY',6000,650)
 a.check(assembly.enteredCount===1&&assembly.runStarted&&!assembly.onboardingPractice,'single survival actor, F1')
 await a.wait(()=>Math.abs(a.pos()[1]-69)<2,16000)
 const recent=()=>readFileSync(logPath).subarray(startByte).toString()
 const spawned=()=>new Set([...recent().matchAll(/Dungeon mob spawned: floor=1, id=([0-9a-f-]{36}),/g)].map(m=>m[1]))
 await a.wait(()=>spawned().size===6&&watch().filter(e=>spawned().has(e.uuid)).length===6,15000)
 const ids=spawned()
 const wave=watch().filter(e=>ids.has(e.uuid))
 const extras=watch().filter(e=>!ids.has(e.uuid))
 console.log('extra mobs',extras.map(e=>e.uuid))
 a.check(!extras.length,'only the original six mobs from this encounter')
 if(solo){
   const state=await a.ask('/mycli arena status --json','MC_TRIAL_STATE',5600,300)
   a.check(state.active&&state.participant&&state.run&&state.floor===1,'personal first-floor run is committed')
   cmd('minecraft:effect clear '+name,'minecraft:damage '+name+' 250 minecraft:generic_kill')
   await a.wait(()=>a.data.messages.some(m=>m.text.includes('[死亡结果]')),8000)
   await a.wait(()=>a.data.messages.some(m=>m.text.includes('[回城指引]')),8000)
   await a.wait(()=>a.data.messages.some(m=>m.text.includes('MC_TRIAL_RESULT ')&&m.text.includes('party_defeated')),8000)
   const rows=a.data.messages.map(m=>m.text)
   const verdict=rows.find(x=>x.includes('[死亡结果]'))
   console.log('result',verdict)
   const kept=mode==='keep'
   a.check(kept?verdict.includes('装备保留'):verdict.includes('确有物品掉落'),'actual death policy keepInventory='+kept)
   a.check(a.bot.inventory.items().some(i=>i.name==='iron_sword')===kept,'observed sword after respawn follows actual gamerule')
   a.check(rows.find(x=>x.includes('[回城指引]')).includes('[死亡结果]')&&!rows.some(x=>x.includes('背包与装备已保留')),'no invented respawn inventory')
   const failed=a.data.events.filter(e=>e.type==='MC_TRIAL_RESULT'&&e.v.reason==='party_defeated')
   a.check(failed.length===1,'single defeat receipt on native fast respawn')
   a.check(failed[0].v.run===state.run,'defeat belongs to the very same encounter')
   a.check(!rows.some(x=>x.includes('party_outside_floor')||x.includes('已离开本层范围')),'no mistaken outside grace')
 }else{
 console.log('spawn',a.pos(),JSON.stringify(record(watch())))
 const slots=[[-603.5,69,-310.5],[-598.5,69,-310.5],[-597.5,69,-297.5],[-581.5,69,-310.5],[-582.5,69,-297.5],[-589.5,69,-312.5]]
 assert(wave.every(e=>/^[a-f0-9-]{36}$/.test(e.uuid)))
 // Keep the observer alive after the lone moving mob regains control.
 if(release)cmd('minecraft:effect give '+name+' minecraft:absorption 80 40 true',
     'minecraft:effect give '+name+' minecraft:regeneration 80 5 true')
 const start=Date.now()
 cmd(...wave.map(e=>'minecraft:effect give '+e.uuid+' slowness 65 255 true'),
     ...wave.map((e,i)=>'minecraft:tp '+e.uuid+' '+slots[i].join(' ')))
 const moved=new Map()
 const escaped=wave[0].id
 let free,firstPos,freeAt,travel=0,motionReads=0

 a.data.samples=[]
 for(let i=0;i<210;i++){
    const list=watch().filter(e=>wave.some(v=>v.id===e.id)), t=Date.now()-start
    a.data.samples.push([t,a.pos(),record(list)])
    if(release&&!free&&t>=11000){
      const report=recent()
      free=wave.slice(1).find(e=>e.name==='zombie'&&list.includes(e)&&report.split('\n').some(l=>l.includes(e.uuid)&&l.includes('result=WALKING')))
      if(free){
        cmd('minecraft:effect clear '+free.uuid+' slowness')
        firstPos=free.position.clone()
        freeAt=t
      }
    }
    if(free&&t-freeAt<5500&&list.includes(free)){
      let now=free.position.distanceTo(firstPos)
      if(now>travel+.05)motionReads++
      travel=Math.max(travel,now)
    }
    if(t<320) {await sleep(200);continue}
    for(const e of list){
      if(e===free)continue
      const d=e.position.distanceTo(a.bot.entity.position)
      if(d>6.1||moved.has(e.id))continue
      const p=e.position
      // The ring's landings have exact half-centres, unlike movement or knockback.
      if([p.x,p.z].some(n=>Math.abs(n-Math.floor(n)-.5)>.002))continue
      moved.set(e.id,{t,pos:p.clone(),distance:d})
      console.log('landed',e.id,'at',t,'ms',p.toArray())
    }
    if(moved.size===wave.length||(release&&free&&t-freeAt>12000&&moved.size>=3))break
    await sleep(200)
 }
 a.put()
 const all=[...moved.values()]
 a.check(moved.has(escaped),'outside mob returned to correct floor')
 a.check(moved.get(escaped).distance>=4,'outside mob did not fall onto a player')
 const stuck=[...moved.entries()].filter(([id])=>id!==escaped).map(([,v])=>v)
 a.check(stuck.length>=2,'stationary recovery possible in the actual arena')
 a.check(stuck.every(m=>m.t>=17000),'AI could try walking before timed fallback')
 a.check(all.every(({distance})=>distance>=4),'nobody landed on a player at the instant of recovery')
 a.check(all.every(({pos,t},i)=>all.slice(i+1).every(p=>p.pos.distanceTo(pos)>=1.25&&p.t>t)),'separate landings and different ticks')
 const logs=recent()
 if(release){
   console.log('native movement released',free?.id,'travel',travel,'samples',motionReads)
   a.check(free&&travel>=2&&motionReads>=3,'same mob walked when navigation was unblocked')
   a.check(!logs.includes('Dungeon stationary mob repositioned: floor=1, id='+free.uuid),'movement canceled timed fallback')
 }
 a.check(!/LinkageError|NoSuchMethodError|Incompatible mob navigation API|generated an exception/i.test(logs),'no link or plugin task failure')
 const walked=wave.filter(e=>logs.includes('Dungeon mob recovery path: floor=1, id='+e.uuid)
                   &&logs.split('\n').some(l=>l.includes(e.uuid)&&l.includes('result=WALKING')))
 const relocated=wave.filter(e=>logs.includes('Dungeon stationary mob repositioned: floor=1, id='+e.uuid))
 a.check(walked.length>=2,'native AI accepted at least two safe recovery paths')
 a.check(relocated.length>=2&&relocated.every(e=>logs.includes('Dungeon mob recovery path: floor=1, id='+e.uuid)&&
    logs.split('\n').some(l=>l.includes(e.uuid)&&/priorPath=(WALKING|NO_ROUTE|OUTSIDE)/.test(l))),
    'each relocated stationary mob has matching path evidence')
 a.check(all.every(({pos})=>Math.abs(pos.x+590)<12&&Math.abs(pos.z+305)<12&&Math.abs(pos.y-69)<1.1),'remained on F1')
 }
}catch(e){console.error(e); process.exitCode=1}
finally{a.put();if(a.bot.entity)await a.ask('/mycli arena leave',null,1800,500);a.bot.quit();await sleep(650);process.exit(process.exitCode||0)}
