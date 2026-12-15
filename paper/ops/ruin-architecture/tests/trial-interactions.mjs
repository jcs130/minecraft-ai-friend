// Only an isolated copy with sanitized empty block entities and the installed public lobby.
import {create,cmd,assert,Vec3,sleep} from '../../companion-1215/it/qa-helpers.mjs'
const name=process.argv[3]
assert(/^QA[a-zA-Z0-9]{2,12}$/.test(name))
const a=create(name,'trial-interactions')
const {bot,data,check,wait,ask,put}=a
const up=new Vec3(0,1,0)
async function move(x,y,z){
  if(bot.currentWindow){
    bot.closeWindow(bot.currentWindow)
    await sleep(450)
  }
  const here=new Vec3(x+.5,y,z+.5)
  cmd('minecraft:tp '+name+' '+here.toArray().join(' '))
  await wait(()=>bot.entity.position.distanceTo(here)<.65,12000)
  await sleep(560)
}
async function use(where,from,type,slots,mode){
  await move(...from)
  const p=new Vec3(...where)
  await wait(()=>bot.blockAt(p)?.name===type,4500)
  const block=bot.blockAt(p)
  const eye=bot.entity.position.offset(0,bot.entity.eyeHeight,0)
  const ray=p.offset(.5,.5,.5).minus(eye)
  const seen=bot.world.raycast(eye,ray.clone().normalize(),ray.norm()+.01)
  check(ray.norm()<=4.5&&seen?.position.equals(p),'interactable and in reach '+where)
  const offset=data.messages.length
  await bot.activateBlock(block,up)
  await wait(()=>bot.currentWindow,5000)
  await sleep(430)
  const w=bot.currentWindow
  const event=JSON.stringify([w?.type,w?.inventoryStart,w?.title])
  console.log('menu',type,where,event.slice(0,125))
  if(slots)check(w?.inventoryStart===slots,mode+' window '+where+' size '+slots)
  if(mode==='private')check(event.includes('个人仓库')&&event.includes('10页'),'personal ten-page selector')
  if(mode==='public')check(data.messages.slice(offset).some(m=>m.text.includes('公共共享箱')),'public supply receipt')
  if(mode==='crafting')check(w?.type==='minecraft:crafting','workbench usable')
  check(bot.blockAt(p)?.name===type,'interaction leaves fixture intact '+where)
}
try{
  await a.ready()
  cmd('minecraft:effect give '+name+' resistance 160 4 true')
  await use([-594,91,-313],[-594,91,-311],'chest',27,'private')
  for(const z of [-314,-311,-308])await use([-583,91,z],[-585,91,z],'chest',54,'public')
  await use([-599,69,-314],[-599,69,-312],'chest',27,'private')
  await use([-515,-3,-305],[-513,-3,-305],'crafting_table',0,'crafting')
  await move(-580,69,-305)
  cmd('minecraft:give '+name+' minecraft:dirt 3')
  await wait(()=>bot.inventory.items().some(i=>i.name==='dirt'))
  await bot.equip(bot.inventory.items().find(i=>i.name==='dirt'),'hand')
  const wall=new Vec3(-578,70,-305), facing=new Vec3(-1,0,0), cell=wall.plus(facing)
  const checkAt=cell.toArray().join(' ')
  const v=await ask('/mycli protect place '+checkAt+' --verbose --json','MC_PROTECTION')
  check(v.status==='deny'&&v.reason==='dungeon'&&v.allowed===false,'no scaffolding in the dungeon')
  check(bot.blockAt(cell)?.name==='air','real air cell in front of a wall')
  const cursor=data.wire.length
  await bot.activateBlock(bot.blockAt(wall),facing)
  await sleep(880)
  const replies=data.wire.slice(cursor).filter(e=>e.channel==='mcagent:protection'&&!e.v.readOnly&&e.v.action==='place')
  check(replies.length===1&&replies[0].v.reason==='dungeon'&&replies[0].v.x===cell.x&&replies[0].v.eventId,'actual placement cancelled once')
  check(bot.heldItem?.name==='dirt'&&bot.heldItem.count===3,'no placement item loss')
  cmd('minecraft:execute if block '+checkAt+' minecraft:air run minecraft:tellraw '+name+' {"text":"fixture-air"}')
  await wait(()=>data.messages.some(m=>m.text==='fixture-air'))
  check(bot.blockAt(cell)?.name==='air','no placed or ghost block')
}catch(e){console.error(e);process.exitCode=1}
finally{put();bot.quit();await sleep(600);process.exit(process.exitCode||0)}
