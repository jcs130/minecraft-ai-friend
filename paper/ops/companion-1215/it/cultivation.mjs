import {cmd,create,sleep,Vec3,assert} from './qa-helpers.mjs'
const accounts=[]
async function login(n){const a=create(n,'farm-'+accounts.length);accounts.push(a);await a.ready();return a}
async function run(){
 const a=await login('ag_QAhome'),{check,bot,ask,pos,wait,data}=a
 const b=await login('QAtester'),n=bot.username,bb=b.bot.username
 const house=await ask('/mycli housing status --json','MC_HOUSING',6000,720)
 check(house.status==='assigned'&&house.plotId==='qa_home'&&house.ownerUuid===bot.player.uuid&&house.max[0]===1030,'real assigned owner UUID')
 cmd('minecraft:effect give '+n+' minecraft:slow_falling 15 0 true','minecraft:tp '+n+' 1029.5 88 1020.5')
 await sleep(1750)
 // Remove any prior crop before its support so it does not drop a seed.
 cmd('minecraft:fill 1025 71 1013 1038 79 1023 air','minecraft:fill 1025 70 1013 1038 70 1023 stone',
     'minecraft:fill 1028 70 1019 1032 70 1019 dirt','minecraft:setblock 1030 70 1018 water',
     'minecraft:tp '+n+' 1030.5 71 1020.5','minecraft:tp '+bb+' 1032.5 71 1021.5')
 await wait(()=>Math.abs(pos()[1]-71)<.5&&Math.abs(b.pos()[1]-71)<.5,8500)
 await sleep(1450)
 cmd(
     'minecraft:clear '+n,'minecraft:give '+n+' iron_hoe','minecraft:give '+n+' wheat_seeds 8')
 const seeds=()=>bot.inventory.items().filter(i=>i.name==='wheat_seeds').reduce((n,i)=>n+i.count,0)
 await wait(()=>seeds()===8&&bot.inventory.items().some(i=>i.name==='iron_hoe'))
 await sleep(550)
 check(house.boundsInclusive&&house.placementScope==='assigned_plot_or_active_project_or_editable_dungeon'
  &&house.placementAcrossWorlds&&house.tillTarget==='soil'&&house.sowTarget==='above_soil','declared scope and distinct target heights')
 const unassigned=await b.ask('/mycli housing status --json','MC_HOUSING',6000,720)
 check(unassigned.placementScope==='not_housing_managed'&&!unassigned.placementAcrossWorlds,'unmanaged guest has no assignment claims')
 const outside=new Vec3(1031,70,1019),inside=new Vec3(1030,70,1019)
 const top=new Vec3(0,1,0)
 const read=(v)=>b.bot.blockAt(v)?.name
 const rows=[]
 const exercise=async(seed,cell)=>{
  const item=seed?'wheat_seeds':'iron_hoe'
  const v=seed?cell.plus(top):cell
  const obj=bot.inventory.items().find(i=>i.name===item)
  assert(obj);await bot.equip(obj,'hand');await sleep(310)
  const forecast=await ask('/mycli protect place '+v.toArray().join(' ')+' --verbose --json','MC_PROTECTION',5000,690)
  const from=data.events.length,seedsBefore=seeds()
  await bot.activateBlock(bot.blockAt(cell),top)
  await sleep(900)
  const receipt=data.events.slice(from).filter(e=>e.type==='MC_PROTECTION').map(e=>e.v)
  const result={item,x:v.x,y:v.y,preview:forecast.reason??forecast.status,name:read(v),denials:receipt.length,seedsBefore,seedsAfter:seeds(),actual:receipt[0]?.reason,actualX:receipt[0]?.x,actualY:receipt[0]?.y}
  rows.push(result);console.log(JSON.stringify(result))
  data.farm=rows
  if(receipt.length)check(receipt[0].cancelled&&receipt[0].eventId&&!b.data.events.some(e=>e.v.eventId===receipt[0].eventId),'one private interaction denial')
 }
 await exercise(false,outside);await exercise(false,inside)
 cmd('minecraft:fill 1030 70 1019 1031 70 1019 farmland[moisture=7]')
 await sleep(630)
 await exercise(true,outside);await exercise(true,inside)
 for(const r of rows){
  if(r.x===1031)check(r.preview==='housing_outside_assigned_plot'&&r.actual===r.preview&&r.denials===1&&r.name===(r.item==='iron_hoe'?'dirt':'air')&&r.actualX===r.x&&r.actualY===r.y,'outside '+r.item+' consistent prohibition and position')
  else check(r.denials===0&&r.name===(r.item==='iron_hoe'?'farmland':'wheat'),'inside '+r.item+' confirmed from second client')
 }
 check(rows.every((r,i)=>r.seedsBefore===8&&r.seedsAfter===(i===3?7:8)),'only authorized sow paid one seed')
}
try{await run()}catch(e){console.error(e);process.exitCode=1}finally{for(const a of accounts){a.put();a.bot.quit()}await sleep(450);process.exit(process.exitCode||0)}
