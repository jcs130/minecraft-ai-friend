// Isolated navigation proof. Spawn only at an authored gate. Travel to the other rooms via ordinary controls.
import {create,sleep,Vec3,cmd,phase,assert,req} from '../../companion-1215/it/qa-helpers.mjs'
import {readFileSync,writeFileSync} from 'node:fs'
const {pathfinder,Movements,goals}=req('mineflayer-pathfinder')
const [name,...keys]=process.argv.slice(3)
assert(/^QA[A-Za-z0-9]+$/.test(name))
const sites=JSON.parse(readFileSync('next.json')).sites,meta=JSON.parse(readFileSync('review.json'))
const {bot,wait,check,data,put,pos,ready}=create(name,'walk')
assert(keys.length && new Set(keys).size===keys.length)
const trace={}
let moved=[],routed=[]
bot.loadPlugin(pathfinder)
bot.on('move',()=>{const p=pos();if(p&&(!moved.length||moved.at(-1).some((t,i)=>Math.abs(t-p[i])>.32)))moved.push(p)})
bot.on('path_update',e=>routed.push([e.status,e.path.length]))
const out=()=>writeFileSync(phase+'-'+name+'-traces.json',JSON.stringify(trace,null,1))
try{
 await ready()
 const policy=new Movements(bot)
 policy.canDig=false;policy.allowParkour=false;policy.allowSprinting=false;policy.allow1by1towers=false;policy.scafoldingBlocks=[];policy.allowFreeMotion=false;policy.maxDropDown=2
 bot.pathfinder.setMovements(policy)
 bot.pathfinder.thinkTimeout=7000
 cmd('minecraft:gamerule doMobSpawning false','minecraft:effect give '+name+' minecraft:resistance 3000 4 true')
 for(const key of keys){
    const [id,mode]=key.split(':')
    const m=meta.sites.find(a=>a.id===id)
    assert(m)
    assert(['world','aincrad'].includes(m.world))
    const w='minecraft:'+(m.world==='world'?'overworld':'aincrad')
    const site=sites[id]
    const rooms=site.rooms.map(r=>r.center)
    if(mode==='seal')rooms[1]=site['seal-room'][0].center
    const segments=mode?.startsWith('p')?m.paths.filter(p=>p.name===m.paths[Number(mode.slice(1))]?.name):[]
    if(mode?.startsWith('p'))assert(segments.length)
    const at=segments[0]?.points[0]??(mode==='hoist'?site.approach.entry:rooms[0])
    const [x,y,z]=at
    cmd('minecraft:execute in '+w+' run minecraft:tp '+name+' '+(x+.5)+' '+y+' '+(z+.5))
    await wait(()=>bot.entity.position.distanceTo(new Vec3(x+.5,y,z+.5))<1,10000)
    await sleep(850)
    await Promise.race([bot.waitForChunksToLoad().catch(()=>{}),sleep(1250)])
    if(bot.currentWindow){bot.closeWindow(bot.currentWindow);await sleep(420)}
    const points=segments.length?segments.map(p=>p.points.at(-1)):mode==='hoist'?[m.survey.hoist_window]:mode==='service'?m.paths.filter(p=>p.name==='运矿检修廊').map(p=>p.points.at(-1)):rooms.slice(1)
    trace[key]={start:pos(),legs:[]}
    for(const point of points){
       const [ix,iy,iz]=point
       const then=Date.now()
       moved=[pos()];routed=[]
       const leg={point,moved,routed}
       trace[key].legs.push(leg)
       try{
         await Promise.race([bot.pathfinder.goto(new goals.GoalNear(ix,iy,iz,1)),sleep(42000,undefined,{ref:false}).then(()=>{throw Error('walking timeout')})])
         await sleep(450)
         leg.result=pos()
         leg.ms=Date.now()-then
         leg.jump=Math.max(0,...moved.slice(1).map((p,i)=>Math.hypot(...p.map((v,j)=>v-moved[i][j]))))
         check(leg.jump<2.85&&bot.entity.position.distanceTo(new Vec3(ix+.5,iy,iz+.5))<2.1,'walk '+key+' '+point+' '+leg.ms+'ms '+moved.length+' samples')
       }catch(e){leg.error=e.message;console.log('FAIL',key,point,pos(),e.message.slice(0,180),routed.slice(-2));process.exitCode=1;break}
       finally{bot.pathfinder.setGoal(null);bot.clearControlStates();out()}
    }
 }
} catch(e){console.log(e.stack?.slice(0,420));process.exitCode=1}
finally{out();put();bot.quit();await sleep(250)}
