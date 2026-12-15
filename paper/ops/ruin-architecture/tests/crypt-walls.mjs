// Use a sanitized copy of the original crypt only. No online commands or remote hosts.
import {create,cmd,Vec3,assert,sleep} from '../../companion-1215/it/qa-helpers.mjs'
const name=process.argv[3], id='undead_crypt'
assert(/^QA[A-Za-z0-9]{2,12}$/.test(name))
const user=create(name,'crypt-walls')
const {bot,check,wait,ask,data,put,pos}=user
const front=[[-593,35,-196,'pearlescent_froglight'],[-593,34,-196,'bone_block'],[-596,35,-196,'pearlescent_froglight']]
const rear=[[-528,24,-192,'pearlescent_froglight'],[-528,23,-192,'bone_block'],[-527,24,-192,'stone'],[-527,23,-192,'stone'],[-526,24,-192,'stone'],[-526,23,-192,'stone']]
const status=()=>ask('/mycli dungeon status '+id+' --json','MC_SITE_DUNGEON_STATE',7000,300)
const inventory=()=>bot.inventory.items().filter(i=>['bone_block','pearlescent_froglight','cobblestone','stone'].includes(i.name)).reduce((n,i)=>n+i.count,0)
async function move([x,y,z]){
  cmd('minecraft:tp '+name+' '+(x+.5)+' '+y+' '+(z+.5))
  await wait(()=>bot.entity.position.distanceTo(new Vec3(x+.5,y,z+.5))<.6,10000)
  await sleep(560)
}
async function wave(run,stage){
  for(let i=0;i<20;i++){
    const v=await status()
    if(stage===3&&v.phase==='moving'&&i%3===0)await move([-535,22,-187])
    if(v.phase==='fighting'&&v.remainingMobs>0&&v.stage===stage&&v.run===run&&v.participant)return
    await sleep(550)
  }
  throw Error('not the original live wave '+stage)
}
async function probe(points,stage){
  for(const [x,y,z,type] of points){
    const xyz=[x,y,z].join(' ')
    const p=new Vec3(x,y,z)
    await wait(()=>bot.blockAt(p)?.name===type,3500)
    const q=await ask('/mycli protect break '+xyz+' --verbose --json','MC_PROTECTION',5000,240)
    console.log('check',xyz,q.status,q.reason)
    check(q.status==='deny'&&q.reason==='site_dungeon'&&q.allowed===false&&q.x===x&&q.y===y&&q.z===z,'protected '+xyz)
    check(q.nextAction?.includes('禁止挖掘')&&!q.nextAction.includes('临时搭建'),'clear instruction '+xyz)
    if(stage===3&&x>-528)continue // The original wall remains between the player and its backing.
    await move(stage===1?[x,33,-194]:[-530,22,z])
    const target=bot.blockAt(p)
    const eye=bot.entity.position.offset(0,bot.entity.eyeHeight,0)
    const dir=p.offset(.5,.5,.5).minus(eye)
    const seen=bot.world.raycast(eye,dir.clone().normalize(),dir.norm()+.01)
    console.log('line',xyz,eye.toArray(),seen?.name,seen?.position.toArray(),dir.norm())
    check(bot.canDigBlock(target)&&dir.norm()<=4.5&&seen?.position.equals(p),'in reach and visible '+xyz)
    const offset=data.wire.length
    const old=inventory()
    await bot.dig(target,true)
    await sleep(620)
    const deliveries=data.wire.slice(offset).filter(e=>e.channel==='mcagent:protection'&&e.v.action==='break'
      &&e.v.status==='deny'&&e.v.x===x&&e.v.y===y&&e.v.z===z&&!e.v.readOnly)
    console.log('denials',xyz,deliveries.map(e=>e.v.reason),bot.blockAt(p)?.name)
    const row=deliveries.find(e=>e.v.reason==='site_dungeon')?.v
    check(row?.cancelled===true&&row.allowed===false&&row.retrySameAction===false&&!!row.eventId,'server refusal with unique ID '+xyz)
    check(deliveries.length===1,'single dig, single receipt '+xyz)
    await wait(()=>bot.blockAt(p)?.name===type,2100)
    check(true,'predicted AIR corrected '+xyz)
    check(deliveries.some(e=>e.v.reason==='site_dungeon'),'real dig rejected '+xyz)
    check(inventory()===old,'no material awarded '+xyz)
    await verify('direct-'+x+'-'+y,[[x,y,z,type]])
    put()
  }
}
async function verify(label,points){
  for(const [i,[x,y,z,block]] of points.entries()){
    const mark='fixture-'+label+'-'+i
    const xyz=[x,y,z].join(' ')
    cmd('minecraft:execute if loaded '+xyz+' if block '+xyz+' minecraft:'+block+' run minecraft:tellraw '+name+' {"text":"'+mark+'"}')
    await wait(()=>data.messages.some(m=>m.text===mark),3200)
    check(true,'server block intact '+xyz)
  }
}
try{
  await user.ready()
  cmd('minecraft:gamerule doMobSpawning false','minecraft:effect give '+name+' minecraft:resistance 180 4 true',
     'minecraft:attribute '+name+' minecraft:generic.knockback_resistance base set 1',
     ...['head helmet','chest chestplate','legs leggings','feet boots'].map(s=>'minecraft:item replace entity '+name+' armor.'+s.split(' ')[0]+' with minecraft:diamond_'+s.split(' ')[1]),
     ...['diamond_sword','bow','arrow 32','diamond_pickaxe'].map(s=>'minecraft:give '+name+' minecraft:'+s))
  await sleep(800)
  if(!process.argv.includes('resume')){
  await move([-568,78,-187])
  const click=async (p)=>{
    const t=new Vec3(...p)
    await wait(()=>bot.blockAt(t)?.name==='stone_button',4200)
    await bot.activateBlock(bot.blockAt(t),new Vec3(0,1,0))
  }
  await click([-568,78,-185])
  await wait(()=>Math.abs(pos()[1]-33)<1,10000)
  await sleep(550)
  await click([-593,33,-185])
  await wait(()=>bot.currentWindow,5000)
  await sleep(450)
  await bot.clickWindow(12,0,0)
  await sleep(1000)
  if(bot.currentWindow)bot.closeWindow(bot.currentWindow)
  }else{
    const earlier=await status()
    console.log('reconnect',earlier.phase,earlier.stage,earlier.run,earlier.nextAction,pos())
    if(earlier.paused)await ask('/mycli dungeon resume',null,3200,770)
  }
  const first=await status()
  assert(first.active&&first.participant&&first.run)
  const run=first.run
  cmd('minecraft:effect give '+name+' minecraft:absorption 110 40 true')
  if(bot.heldItem?.name!=='diamond_pickaxe')await bot.equip(bot.inventory.items().find(i=>i.name==='diamond_pickaxe'),'hand')
  for(const [i,location] of [[-594,33,-194],[-567,28,-187],[-530,22,-192]].entries()){
    if(i+1<first.stage)continue
    if(i!==0)await move(i===2?[-535,22,-187]:location)
    await wave(run,i+1)
    if(i!==1){
      await move(location)
      await probe(i===0?front:rear,i+1)
      await wave(run,i+1)
      await verify('fighting'+i,i===0?front:rear)
    }
    cmd('minecraft:kill @e[tag=afu_site_undead_crypt]')
    await sleep(2200)
  }
  const last=await status()
  check(!last.active&&last.lastOutcome?.reason==='completed'&&last.lastOutcome?.run===run,'same run completed through protected rooms')
  await verify('cleared',[...front,...rear])
  check(inventory()===0,'no wall loot after settlement')
}catch(e){console.error(e);process.exitCode=1}
finally{put();bot.quit();await sleep(600);process.exit(process.exitCode||0)}
