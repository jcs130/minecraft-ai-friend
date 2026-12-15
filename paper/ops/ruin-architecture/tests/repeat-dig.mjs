// Real abort, repeat and a successful edit outside the dungeon. Disposable flat world only.
import {create,cmd,assert,Vec3,sleep} from '../../companion-1215/it/qa-helpers.mjs'
const name=process.argv[3]
assert(/^QA[A-Za-z0-9]{2,12}$/.test(name))
const a=create(name,'repeat-dig')
const {bot,check,wait,ask,data,put}=a
async function move(x,y,z){
  const feet=new Vec3(x+.5,y,z+.5)
  cmd('minecraft:tp '+name+' '+feet.toArray().join(' '))
  await wait(()=>bot.entity.position.distanceTo(feet)<.65&&bot.entity.onGround,15000)
  await sleep(420)
}
async function intact(p,type,marker){
  const xyz=p.toArray().join(' ')
  cmd('minecraft:execute if loaded '+xyz+' if block '+xyz+' minecraft:'+type+' run minecraft:tellraw '+name+' {"text":"'+marker+'"}')
  await wait(()=>data.messages.some(m=>m.text===marker)&&bot.blockAt(p)?.name===type,3500)
  check(true,'client and server agree '+marker)
}
try{
  await a.ready()
  cmd('minecraft:effect give '+name+' minecraft:resistance 90 4 true')
  await move(-580,69,-305)
  const face=new Vec3(-578,70,-305), type='mossy_stone_bricks'
  check(bot.blockAt(face)?.name===type&&bot.canDigBlock(bot.blockAt(face)),'normal reach')
  if(bot.heldItem)await bot.unequip('hand')
  await wait(()=>!bot.heldItem)
  check(!bot.heldItem,'empty hand for abort')
  const start=data.wire.length
  const digging=bot.dig(bot.blockAt(face),true).then(()=>null,err=>err.message)
  await wait(()=>bot.targetDigBlock?.position.equals(face),1800)
  await sleep(140)
  bot.stopDigging()
  check(await digging==='Digging aborted','client abort')
  await intact(face,type,'aborted')
  cmd('minecraft:give '+name+' minecraft:diamond_pickaxe')
  await wait(()=>bot.inventory.items().some(i=>i.name==='diamond_pickaxe'))
  await bot.equip(bot.inventory.items().find(i=>i.name==='diamond_pickaxe'),'hand')
  for(let i=0;i<3;i++){
    await bot.dig(bot.blockAt(face),true)
    await intact(face,type,'repeat-'+i)
  }
  const denied=data.wire.slice(start).filter(e=>e.channel==='mcagent:protection'&&e.v.readOnly===false&&e.v.x===face.x&&e.v.y===face.y&&e.v.z===face.z)
  check(denied.length===4&&denied.every(e=>e.v.reason==='dungeon'&&e.v.status==='deny'&&e.v.cancelled&&e.v.eventId)
        &&new Set(denied.map(e=>e.v.eventId)).size===4,'one receipt per attempt including abort')
  check(!bot.inventory.items().some(i=>i.name===type),'no loot')
  await move(131,-60,128)
  const outside=new Vec3(133,-60,128)
  check(bot.blockAt(outside)?.name==='air','empty control cell in disposable flat world')
  const xyz=outside.toArray().join(' ')
  cmd('minecraft:setblock '+xyz+' minecraft:mossy_stone_bricks keep')
  await wait(()=>bot.blockAt(outside)?.name===type)
  const q=await ask('/mycli protect break '+xyz+' --json','MC_PROTECTION')
  console.log('control',q.status,q.reason)
  check(q.allowed===true&&q.status==='allow_likely','unrelated wilderness still editable')
  await bot.dig(bot.blockAt(outside),true)
  await intact(outside,'air','unrelated-block-broken')
  await sleep(600)
  check(bot.blockAt(outside)?.name==='air','no stale repair in wilderness')
}catch(e){console.error(e);process.exitCode=1}
finally{put();bot.quit();await sleep(500);process.exit(process.exitCode||0)}
