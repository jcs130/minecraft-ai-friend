// An ordinary test account at the actual room surface. This script will only
// run in the isolated, loopback, credential-free world enforced by qa-helpers.
import {create,cmd,Vec3,assert,sleep} from '../../companion-1215/it/qa-helpers.mjs'
import {readFileSync} from 'node:fs'
const [name,mode,...selected]=process.argv.slice(3)
assert(/^QA[a-zA-Z0-9]{2,12}$/.test(name))
assert(['core','legacy','walls','tower'].includes(mode))
const {sites}=JSON.parse(readFileSync('next.json','utf8'))
assert(Object.keys(sites).length===15)
const wallMode=mode==='walls'||mode==='tower'
const rule=mode==='tower'?'dungeon':'site_dungeon'
// Mirrors DungeonManager's floor layout, including challenge wing.
if(mode==='tower'){
  assert.equal(selected.length,0)
  selected.push('tower')
  sites.tower={world:'world',rooms:[68,56,44,32,20,8,-4,-16,-28,-40,-40,-28,-16,-4,8].map((y,i)=>({
    center:[i<6?-590:i<10?-510:-350,y+1,-305],
    radius:[12,12,12,12,12,12,16,18,18,20,22,22,22,22,24][i]}))}
}
const user=create(name,'room-protection')
const {bot,check,wait,ask,data,put}=user
const blocks=['chest','button','lever','sign','bed','door','portal','water','air','lava','barrier','spawner']
const blocksNear=p=>bot.blockAt(p)
const suitable=b=>b&&b.boundingBox==='block'&&b.hardness>0&&b.hardness<=50&&!blocks.some(s=>b.name.includes(s))
const canSee=(eye,b)=>{
  const ray=b.position.offset(.5,.5,.5).minus(eye)
  return ray.norm()<=4.5&&bot.world.raycast(eye,ray.clone().normalize(),ray.norm()+.03)?.position.equals(b.position)
}
async function wall(world,{center,radius:r}){
  const centerPt=new Vec3(...center)
  // Prioritize a vertical wall face at the room's listed radius. The observer is
  // placed in a real walkable cell, with no terrain changes or forced reach.
  for(const d of [0,1,-1,2,-2,3,-3,-4,-5,-6]){
    if(mode==='tower'&&d!==0)continue
    const distance=r+d
    if(distance<3)continue
    for(const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1]]){
      for(let lateral=0;lateral<=Math.min(distance-2,7);lateral++){
        for(const step of lateral?[lateral,-lateral]:[0]){
          const face=centerPt.offset(dx*distance+dz*step,0,dz*distance+dx*step)
          const target=blocksNear(face.offset(0,1,0))
          if(!suitable(target)||!suitable(blocksNear(face)))continue
          for(const back of [2,1,3]){
            const base=face.offset(-dx*back,0,-dz*back)
            if(!suitable(blocksNear(base.offset(0,-1,0))))continue
            if(![0,1].every(y=>['air','cave_air'].includes(blocksNear(base.offset(0,y,0))?.name)))continue
            const slot=base.offset(.5,0,.5)
            if(!canSee(slot.offset(0,bot.entity.eyeHeight,0),target))continue
            cmd('minecraft:execute in '+world+' run minecraft:tp '+name+' '+slot.toArray().join(' '))
            await wait(()=>bot.entity.position.distanceTo(slot)<.75,5500)
            await sleep(400)
            return blocksNear(target.position)
          }
        }
      }
    }
  }
}
async function testSurface(id,world,room,i){
  const [x,y,z]=room.center
  assert([x,y,z].every(Number.isInteger))
  assert(/^minecraft:(overworld|aincrad)$/.test(world))
  const stand=new Vec3(x+.5,y,z+.5)
  cmd('minecraft:execute in '+world+' run minecraft:tp '+name+' '+stand.toArray().join(' '))
  await wait(()=>bot.entity.position.distanceTo(stand)<1.6&&blocksNear(stand)?.boundingBox==='empty',11000)
  await sleep(660)
  const floor=stand.floored().offset(0,-1,0)
  const candidates=[[1,0],[-1,0],[0,-1],[0,1],[1,1],[1,-1],[-1,-1],[-1,1],[0,0]]
  const target=wallMode?await wall(world,room):candidates.map(([a,b])=>blocksNear(floor.offset(a,0,b))).find(b=>{
    return suitable(b)&&bot.canDigBlock(b)&&canSee(bot.entity.position.offset(0,bot.entity.eyeHeight,0),b)
  })
  assert(target,'no reachable, solid room surface '+id+' '+i)
  const [bx,by,bz]=target.position.toArray(), xyz=[bx,by,bz].join(' '), type=target.name
  assert(bot.canDigBlock(target)&&canSee(bot.entity.position.offset(0,bot.entity.eyeHeight,0),target),'real reach '+id)
  const label=id+' #'+(i+1)+' '+xyz+' '+type
  const q=await ask('/mycli protect break '+xyz+' --verbose --json','MC_PROTECTION',5000,310)
  data.visits??=[]
  data.visits.push({id,world,xyz,type,before:q.status,reason:q.reason})
  if(mode!=='legacy'){
    check(q.status==='deny'&&q.allowed===false&&q.reason===rule,'preflight '+label)
    check(q.x===bx&&q.y===by&&q.z===bz&&q.world===world,'location '+label)
    check(q.nextAction?.includes('禁止挖掘'),'hint '+label)
  }
  const marker='confirmed-'+id+'-'+i
  const offset=data.wire.length
  const old=bot.inventory.items().reduce((n,a)=>n+a.count,0)
  const visit=data.visits.at(-1)
  visit.tool=bot.heldItem?.name??null
  visit.onGround=bot.entity.onGround
  visit.digTime=bot.digTime(target)
  console.log('probe',label,q.status,q.reason,visit.tool,visit.onGround,visit.digTime)
  await bot.dig(target,true)
  await sleep(680)
  cmd('minecraft:execute in '+world+' if loaded '+xyz+' if block '+xyz+' minecraft:'+type+' run minecraft:tellraw '+name+' {"text":"'+marker+'"}')
  await wait(()=>data.messages.some(m=>m.text===marker),3200)
  check(true,'server intact '+label)
  const visible=blocksNear(target.position)?.name
  data.visits.at(-1).client=visible
  data.visits.at(-1).server=type
  if(visible===type)check(true,'client intact '+label)
  else console.error('client mismatch',label,visible)
  if(mode!=='legacy'){
    const denials=data.wire.slice(offset).filter(e=>e.channel==='mcagent:protection'&&!e.v.readOnly&&e.v.x===bx&&e.v.y===by&&e.v.z===bz)
    const e=denials[0]?.v
    check(denials.length===1&&!!e.eventId&&e.status==='deny'&&e.cancelled===true&&e.retrySameAction===false&&e.reason===rule,'receipt '+label)
    data.visits.at(-1).eventId=e.eventId
  }
  check(bot.inventory.items().reduce((n,a)=>n+a.count,0)===old,'no loot '+label)
}
try{
  await user.ready()
  cmd('minecraft:gamerule doMobSpawning false','minecraft:effect give '+name+' minecraft:resistance 600 4 true',
      'minecraft:effect give '+name+' minecraft:haste 600 1 true','minecraft:give '+name+' minecraft:diamond_pickaxe')
  if(mode==='legacy')cmd('papi parse '+name+' %conditionalevents_is_enabled_qd_shield_undead_crypt_1% %conditionalevents_is_enabled_qd_shield_trial_15% %conditionalevents_is_enabled_qd_shield_undefined%')
  await wait(()=>bot.inventory.items().find(i=>i.name==='diamond_pickaxe'))
  await bot.equip(bot.inventory.items().find(i=>i.name==='diamond_pickaxe'),'hand')
  await sleep(1100)
  for(const id of selected.length?selected:Object.keys(sites)){
    const site=sites[id]
    assert(/^[a-z0-9_]+$/.test(id)&&['world','aincrad'].includes(site.world))
    const world=site.world==='world'?'minecraft:overworld':'minecraft:aincrad'
    for(const [i,room] of site.rooms.entries())await testSurface(id,world,room,i)
  }
  if(mode!=='legacy')check(new Set(data.visits.map(p=>p.eventId)).size===data.visits.length,'one distinct receipt per dig')
  if(mode==='tower')check(data.visits.length===15,'all 15 trial floors')
  if(!selected.length)check(data.visits.length===43,'all 15 ruins and 43 rooms')
  check(data.visits.every(v=>v.client===v.server),'every client block agrees with authoritative state')
}catch(e){console.error(e);process.exitCode=1}
finally{put();bot.quit();await sleep(600);process.exit(process.exitCode||0)}
