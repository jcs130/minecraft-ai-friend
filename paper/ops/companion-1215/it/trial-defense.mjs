import {cmd,create,sleep,assert} from './qa-helpers.mjs'
const mode=process.argv[3]||'revive'
assert(['revive','depleted'].includes(mode))
const name=mode==='revive'?'ag_QArescue':'ag_QAstand'
const a=create(name,'rescue-'+mode)
const match=(pattern)=>a.data.messages.filter(x=>pattern.test(x.text))
const status=async()=>a.ask('/mycli arena status --json','MC_TRIAL_RESCUE_STATE',5000,410)
const hit=()=>cmd('minecraft:damage '+name+' 1000 minecraft:generic')
const prep=(slot,mat)=>'minecraft:item replace entity '+name+' '+slot+' with minecraft:'+mat
let died=false
a.bot.on('death',()=>{died=true})
try{
 await a.ready()
 cmd(prep('armor.head','iron_helmet'),prep('armor.chest','iron_chestplate'),prep('armor.legs','iron_leggings'),
     prep('armor.feet','iron_boots'),prep('hotbar.0','iron_sword'),prep('hotbar.1','bow'),prep('hotbar.2','arrow 16'),
     'minecraft:tp '+name+' -589.5 91 -307.5')
 await a.wait(()=>Math.abs(a.pos()[1]-91)<.1,12000)
 await sleep(2200)
 const ix=a.data.messages.length;await a.ask('/qdcompanion guide status',null,5000,450)
 const rawGuide=a.data.messages.slice(ix).find(x=>x.text.startsWith('QD_GUIDE '))
 const gid=JSON.parse(rawGuide.text.slice(9)).guide.companionId
 assert(/^[0-9a-f-]{36}$/.test(gid))
 const damagePartner=()=>cmd('minecraft:damage '+gid+' 1000 minecraft:mob_attack by @e[tag=afu_dungeon_mob,limit=1]')
 await a.ask('/mycli arena difficulty adventure',null,3000,600)
 let assembly=await a.ask('/mycli arena start','MC_TRIAL_ASSEMBLY',6700,550)
 if(assembly.requiresConfirmation)assembly=await a.ask(assembly.nextCommand,'MC_TRIAL_ASSEMBLY',6000,600)
 a.check(assembly.enteredCount===1&&assembly.runStarted&&!assembly.onboardingPractice,'single enrolled adventurer')
 await a.wait(()=>Math.abs(a.pos()[1]-69)<2,16000)
 await sleep(3050)
 let raw=await status()
 a.check(raw.companionPresent&&raw.companionHealth>0&&!raw.companionVulnerable&&raw.rescueActive,'companion verified and protected')
 // Move enemies in this isolated room away, without granting a kill/clear.
 cmd('minecraft:tp @e[tag=afu_dungeon_mob] -597.5 69 -310.5','minecraft:effect give @e[tag=afu_dungeon_mob] slowness 48 255 true')
 await sleep(450)
 cmd("minecraft:data get entity "+gid+" Invulnerable","minecraft:data get entity "+gid+" Pos")
 damagePartner()
 await sleep(515)
 const shield=await status()
 a.check(shield.companionHealth===raw.companionHealth&&!shield.companionVulnerable,'partner health unchanged while owner stands')
 hit()
 await a.wait(()=>died||match(/^MC_TRIAL_RESCUE status=downed /).length>0,4000)
 a.check(!died,'lethal damage triggered down, not death')
 raw=await status()
 console.log('down',JSON.stringify(raw).slice(0,770))
 a.check(raw.downed&&raw.companionVulnerable&&raw.companionRevivesRemaining===1,'only confirmed party wipe opens one last stand')
 if(mode==='revive'){
  // No damage from out-of-band sources, no double charge within 10 server ticks.
  cmd('minecraft:damage '+gid+' 10 minecraft:generic')
  await sleep(350)
  const illegal=await status()
  a.check(illegal.companionHealth===raw.companionHealth,'non-encounter damage cannot drain rescue life')
  const test='minecraft:damage '+gid+' 2 minecraft:mob_attack by @e[tag=afu_dungeon_mob,limit=1]'
  cmd(test,test)
  await sleep(350)
  const defended=await status()
  console.log('hp after simultaneous hits',raw.companionHealth,defended.companionHealth)
  a.check(defended.companionHealth===raw.companionHealth-2,'two simultaneous valid hits count once')
  await a.wait(()=>died||match(/^MC_TRIAL_RESCUE status=revived reason=native_companion/).length,27000)
  a.check(!died&&(await status()).companionRevivesRemaining===0,'single revival consumed by actual body')
  await sleep(4000)
  hit()
 }else{
  damagePartner()
  await a.wait(()=>match(/^MC_TRIAL_RESCUE status=companion_down health=0/).length,4200)
  a.check(!died,'depleted rescue pool, original protected body')
 }
 await a.wait(()=>died||a.data.events.some(x=>x.type==='MC_TRIAL_RESULT'&&x.v.outcome==='failed'),13000)
 a.check(!died&&match(/^MC_TRIAL_RESCUE status=revived reason=native_companion/).length===(mode==='revive'?1:0),'wipe returns party, no infinite revives')
 a.check(Math.abs(a.pos()[1]-91)<1,'party returned to trial lobby')
 const marker=a.data.messages.length
 await a.ask('/qdcompanion guide status',null,3500,620)
 const final=a.data.messages.slice(marker).find(m=>m.text.startsWith('QD_GUIDE '))
 a.check(JSON.parse(final.text.slice(9)).guide.companionId===gid,'same companion UUID after defeat')
 console.log(a.pos(),match(/^MC_TRIAL_RESCUE /).map(x=>x.text.slice(0,88)))
}catch(e){console.error(e);process.exitCode=1}
finally{a.put(); if(a.bot.entity)await a.ask('/mycli arena leave',null,1800,440);a.bot.quit();await sleep(650);process.exit(process.exitCode||0)}
