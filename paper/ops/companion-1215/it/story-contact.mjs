// Real Mineflayer in the isolated flat world. The terrain here is synthetic.
import {cmd,create,sleep} from './qa-helpers.mjs'
const player=process.argv[3]||'ag_QAEmber'
const a=create(player,'contact')
const story=(query='status')=>a.ask('/mycli world story '+query+' --json','MC_STORY',8000,580)
const journal=page=>a.ask('/mycli journal '+page+' --json','MC_JOURNAL',8000,620)
const shape=rec=>JSON.stringify(rec).slice(0,430)
try {
 await a.ready()
 cmd('minecraft:effect give '+player+' slow_falling 60 0 true','minecraft:effect give '+player+' resistance 100 4 true',
     'minecraft:tp '+player+' -1113 73 -599')
 await a.wait(()=>Math.abs(a.pos()[0]+1113)<2,15000)
 await sleep(800)
 cmd('minecraft:fill -1118 63 -605 -1107 63 -594 smooth_stone','minecraft:fill -1118 64 -605 -1107 70 -594 air')
 await sleep(650)
 cmd('minecraft:tp '+player+' -544 74 -440')
 await a.wait(()=>Math.abs(a.pos()[0]+544)<2,14000)
 await sleep(850)
 cmd('minecraft:fill -548 66 -444 -539 66 -435 smooth_stone','minecraft:fill -548 67 -444 -539 73 -435 air')
 await sleep(550)
 cmd('minecraft:tp '+player+' -589.5 91 -307.5')
 await a.wait(()=>Math.abs(a.pos()[1]-91)<.08,12000)
 await sleep(2200)
 await a.ask('/qdcompanion guide status',null,6000,800)
 let st=await story()
 console.log('begin',shape(st))
 if(!JSON.stringify(st).includes('meet_dengya')){
   await a.ask('/mycli world story start act1_first_flame --json',null,6000,1900)
   st=await story()
   console.log('selected',shape(st))
 }
 const mine=await journal('mine'),chapters=await journal('story')
 const route='/mycli goto wayfarer',talk='/mycli world story talk dengya'
 a.check(st.nextCommand===route&&st.contactState==='travel'&&st.interactionCommand===talk,
       'far from Dengya, travel before talking')
 a.check(mine.items.some(r=>r.nextCommand===route)&&chapters.tree.nextCommand===route&&chapters.tree.nodes.some(r=>r.sourceId==='meet_dengya'&&r.current&&r.nextCommand===route),'same route from mine and story')
 await a.ask(talk+' --json',null,5400,600)
 a.check((await story()).nextCommand===route,'no progress for a remote talk')
 await a.ask(route,null,7200,700)
 await a.wait(()=>Math.abs(a.pos()[0]+1112.5)<2&&Math.abs(a.pos()[1]-64)<.1,16000)
 const near=await story()
 a.check(near.target.nearby&&near.contactState==='in_range'&&near.nextCommand===talk&&!near.travelCommand,'walkable arrival, in range')
 await story('talk dengya')
 const next=await story()
 a.check(next.stages.some(r=>r.id==='meet_dengya'&&r.done)&&next.stages.some(r=>r.id==='first_spell'&&(r.current||r.done))&&next.nextCommand!==talk,'native story advanced after contact')
 const kit=()=>a.bot.inventory.items().filter(t=>t.name==='bread').reduce((n,t)=>n+t.count,0)
 const count=kit()
 a.check(count>=12&&a.bot.inventory.items().some(i=>i.name==='shield'),'starter supplies actually delivered')
 await story('talk dengya')
 a.check(kit()===count,'repeat contact did not grant a second kit')
 const ride=next.nextCommand
 a.check(next.stages.some(r=>r.id==='arrive_village'&&r.current)&&ride===talk+' village',
        'free carriage offered at the original story site, real waypoint spell counted')
 a.check(next.target?.talkRange===8&&next.target?.nearby===true&&next.destination?.world==='world'&&
     next.destination.x===-543&&next.destination.z===-439&&next.destination.radius===45,
     'different boarding point and chapter visit area')
 const debt=(await journal('mine')).items.find(r=>r.itemId==='story:act1_first_flame')
 const response=await journal('story')
 const page=response.tree
 for(let i=2;i<=response.pages&&!page.nodes.some(r=>r.sourceId==='arrive_village');i++){
   const more=await journal('story '+i)
   a.check(more.page===i&&more.tree.nextCommand===ride&&more.counts.accepted===response.counts.accepted,'mainline remains stable across page '+i)
   page.nodes.push(...more.tree.nodes)
 }
 a.check(debt?.nextCommand===ride&&debt.destination?.x===-543&&page.nextCommand===ride&&
   page.nodes.some(r=>r.sourceId==='arrive_village'&&r.nextCommand===ride&&r.destination?.z===-439),'same free ride in both journals')
 const offset=a.data.messages.length
 await a.ask(ride+' --json','MC_STORY',8000,550)
 await a.wait(()=>Math.abs(a.pos()[0]+543)<5&&Math.abs(a.pos()[2]+439)<5,12000)
 a.check(a.data.messages.slice(offset).some(e=>e.text.includes('已免费抵达千灯主城')),'actual carriage arrival')
 await sleep(2850)
 const status=await story()
 a.check(status.stages.some(s=>s.id==='arrive_village'&&s.done)&&status.stages.some(s=>s.id==='first_hunt'&&s.current),
    'visit is not credited until actual arrival')
 console.log('end',status.stages.filter(r=>r.done).map(r=>r.id),status.nextCommand)
} catch(error) {console.error(error);process.exitCode=1}
finally{a.put(); a.bot.quit();await sleep(600); process.exit(process.exitCode||0)}
