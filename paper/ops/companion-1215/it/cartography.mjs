// Disposable localhost only: QA account opens real trade windows. No calls to a live RCON.
import {cmd,create,sleep,Vec3,phase} from './qa-helpers.mjs'
const frozen=process.argv.includes('static');const a=create('ag_QAtrade',frozen?'offers-fixed':'offers')
const {bot,wait,check}=a
const tag='qaTrade'+phase
const sell='Offers:{Recipes:[{buy:{id:"minecraft:paper",count:24},sell:{id:"minecraft:emerald",count:3},uses:7,maxUses:24,xp:3}]}'
const packets=[]
bot._client.on('trade_list',p=>packets.push(p))
try{
 await a.ready()
 cmd('minecraft:fill -591 126 -309 -579 126 -303 minecraft:stone',
     'minecraft:fill -588 127 -309 -586 128 -309 minecraft:glass',
     'minecraft:fill -588 127 -307 -586 128 -307 minecraft:glass',
     'minecraft:fill -587 127 -308 -587 128 -308 minecraft:glass',
     'minecraft:tp ag_QAtrade -589.5 127 -307.5','minecraft:time set 3000')
 await wait(()=>bot.entity.position.distanceTo(new Vec3(-589.5,127,-307.5))<1)
 await sleep(1800);bot.setQuickBarSlot(8)
 for(const [job,lv,has] of [['cartographer',2,false],['cartographer',5,true],['librarian',4,true],['none',1,false]]){
  const p=new Vec3(-587.5,127,-307.5)
  const label=job+' '+lv
  const now=Date.now()
  cmd('minecraft:summon minecraft:villager -587.5 127 -307.5 {PersistenceRequired:1b,NoAI:'+(frozen?1:0)+'b,Silent:1b,Attributes:[{Name:"minecraft:generic.movement_speed",Base:0.0d}],Tags:["'+tag+'"],VillagerData:{profession:"minecraft:'+job+'",level:'+lv+',type:"minecraft:plains"},Xp:13'+(has?','+sell:'')+'}')
  const who=()=>bot.nearestEntity(e=>e.name==='villager'&&e.position.distanceTo(p)<.55)
  await wait(who,7000)
  const v=who()
  if(has) await sleep(1600)
  let initial
  for(let round=0;round<2;round++){
   const count=packets.length,begin=Date.now()
   const actual=bot.entities[v.id]
   check(actual?.uuid===v.uuid&&actual?.name==='villager'&&bot.entity.position.distanceTo(actual.position)<3,label+' same reachable merchant #'+round)
   await bot.lookAt(actual.position.offset(0,1.5,0),true)
   const w=await Promise.race([bot.openVillager(v),sleep(6000,undefined,{ref:false}).then(()=>{throw Error('trade timeout '+label)})])
   const elapsed=Date.now()-begin
   const packet=packets.at(-1)
   check(packets.length>count&&packet.villagerLevel===lv&&packet.experience===13,label+' keeps tier and xp #'+round)
   check(w.trades?.length>=1&&w.trades.every(t=>t.maximumNbTradeUses>=1024),label+' real offers #'+round)
   const items=w.trades.map(t=>[t.inputItem1.name,t.inputItem1.count,t.outputItem.name,t.outputItem.count,t.nbTradeUses,t.maximumNbTradeUses])
   if(has)check(items.length===1&&items[0].slice(0,5).join()==='paper,18,emerald,3,7',label+' preserves output and uses, one discount #'+round)
   else if(job==='cartographer') check(!items.some(t=>t[2]==='filled_map'),'no synchronous explorer generation #'+round)
   if(!round)initial=JSON.stringify(items)
   else check(JSON.stringify(items)===initial,label+' idempotent reread')
   a.data.wire.push({label,round,level:packet.villagerLevel,xp:packet.experience,items,latencyMs:elapsed,fromSpawnMs:Date.now()-now})
   a.put()
   bot.closeWindow(w)
   await sleep(450)
   if(!round){cmd('mycli admin villagers');await sleep(750)}
  }
  cmd('minecraft:kill @e[type=minecraft:villager,tag='+tag+']')
  await wait(()=>!who())
 }
}finally{cmd('minecraft:kill @e[type=minecraft:villager,tag='+tag+']');a.put();bot.quit()}
