import {create,sleep,Vec3,cmd,phase,assert,req} from '../../companion-1215/it/qa-helpers.mjs'
import {readFileSync,writeFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
const [name,mode,...keys]=process.argv.slice(3)
assert(/^QA[a-zA-Z0-9]{2,13}$/.test(name))
assert(['normal','adventure','apocalypse'].includes(mode))
const sites=JSON.parse(readFileSync('next.json')).sites,meta=JSON.parse(readFileSync('review.json')),idx=JSON.parse(readFileSync('index.json'))
assert(meta.config===createHash('sha256').update(readFileSync('game/plugins/AgentFriend/dungeons.yml')).digest('hex'))
assert(keys.length>0 && keys.every(k=>/^[a-z0-9_]+(?::(?:seal|escort))?$/.test(k)))
const all={}, b=create(name,'tour')
const {bot:a,wait,check,ask,data,put,pos}=b
const out=()=>writeFileSync(phase+'-'+name+'-results.json',JSON.stringify(all,null,2))
const close=async()=>{if(a.currentWindow){a.closeWindow(a.currentWindow);await sleep(260)}}
const near=([x,y,z],d=1.5)=>a.entity.position.distanceTo(new Vec3(x+.5,y,z+.5))<=d
let site,id,log,world
const move=async ([x,y,z])=>{
 await close()
 assert([x,y,z].every(Number.isInteger))
 cmd('minecraft:execute in '+world+' run minecraft:tp '+name+' '+(x+.5)+' '+y+' '+(z+.5))
 await wait(()=>near([x,y,z]),10500)
 await sleep(600)
 data.position.push(pos());put()
}
const push=async p=>{
 await close()
 const pt=new Vec3(...p)
 await wait(()=>a.blockAt(pt),3500)
 const block=a.blockAt(pt)
 check(block?.name==='stone_button',id+' 实体按钮 '+p+' '+block?.name)
 await a.activateBlock(block,new Vec3(0,1,0))
}
const status=()=>ask('/mycli dungeon status '+id+' --json','MC_SITE_DUNGEON_STATE',6500,260)
const clear=()=>cmd('minecraft:execute in '+world+' run minecraft:kill @e[tag=afu_site_'+id+']')
const summon=async(first=false)=>{
 let cutoff=Date.now()+(first?22500:13000),result
 while(Date.now()<cutoff){
   result=await status()
   if(result?.phase==='fighting'&&result.remainingMobs>0){
     log.waves.push({room:result.stage,enemies:result.remainingMobs,remaining:result.remainingMobs,run:result.run,difficulty:result.difficulty})
     check(result.run===log.run && result.difficulty===mode && !result.paused && result.participant,
       id+' 真实场次 '+result.stage+' · '+result.remainingMobs+' 只 '+result.difficulty)
     return result
   }
   if(result?.paused || !result?.active)throw Error(JSON.stringify(result).slice(0,260))
   await sleep(730)
 }
 throw Error(JSON.stringify(result).slice(0,420))
}
const tracking=[]
a.on('entityMoved',e=>{if(e.name==='minecart'){tracking.push([e.uuid,e.position.x,e.position.y,e.position.z])}})
a.on('messagestr',m=>{if(/^MC_/.test(m))return;if(/试车|金灯|金轨|到站|已攻克|通关|投票|故障|拒绝|无法|需要|选择职业|被占用|冷却|套装|未开启|权限|试炼等级|证书|票数/.test(m))console.log('notice',m.slice(0,150))})
try {
 await b.ready()
 cmd('minecraft:gamerule doMobSpawning false','minecraft:effect give '+name+' minecraft:resistance 3600 4 true',
 ...['head helmet','chest chestplate','legs leggings','feet boots'].map(s=>'minecraft:item replace entity '+name+' armor.'+s.split(' ')[0]+' with minecraft:diamond_'+s.split(' ')[1]),
 ...['diamond_sword','bow','arrow 32'].map(s=>'minecraft:give '+name+' minecraft:'+s))
 await sleep(850)
 for(const item of keys){
   const [label,route]=item.split(':')
   id=label
   assert(meta.sites.some(m=>m.id===id)&&/^[a-z0-9_]+$/.test(id))
   const plan=meta.sites.find(m=>m.id===id)
   site=sites[id]
   assert(['world','aincrad'].includes(site.world))
   world='minecraft:'+(site.world==='world'?'overworld':'aincrad')
   const m=idx[id]
   log=all[item]={mode,route,world,started:Date.now(),waves:[],rooms:[],awards:[]}
   if(id==='aincrad_01'){a.chat('/mycli profession choose knight');await sleep(1200)}
   // Fixture protection for native damage types which bypass Resistance. This is a
   // protocol/lifecycle run, never a balance or unassisted combat measurement.
   if(mode!=='normal')cmd('minecraft:effect give '+name+' minecraft:absorption 120 40 true')
   await move(m.station)
   const result=await ask('/mycli dungeon info '+id+' --json','MC_SITE_DUNGEON_INFO')
   check(result.architectureRevision===1,id+' 现场规则')
   {
     const station=result.arrival?.station
     check(site.approach && station && result.arrival.platformGroup===true && result.arrival.autoReturnSeconds===30,id+' 服务端集结与自动返回')
     assert.deepEqual(station.landing,m.station)
     assert.deepEqual(station.button,site.approach.station.button)
     assert.deepEqual(station.board,site.approach.station.board)
     assert.deepEqual(station.challengeButton,m.control)
     assert.deepEqual(station.roomCenters,m.rooms)
     const marker=new Vec3(...station.board)
     await wait(()=>a.blockAt(marker),4200)
     const board=a.blockAt(marker)
     check(board?.name==='spruce_sign',id+' 路牌实体')
     if(id==='illager_camp'||id==='sunken_dynasty') {
       const expected=id==='illager_camp'?'黑旗林营':'失落王朝陵墓'
       await wait(()=>JSON.stringify(a.blockAt(marker)?.entity??{}).includes(expected),5000)
       check(true,id+' 双面路牌文字已到客户端')
     }
     await push(station.button)
     await wait(()=>near(station.firstRoom,4),12000)
     await sleep(580)
     log.arrived=pos()
   }
   if(id==='sunken_dynasty')await move([-262,63,385])
   await push(m.control);await wait(()=>a.currentWindow,5000)
   log.menu=true;await sleep(490)
   await a.clickWindow(mode==='normal'?12:mode==='adventure'?13:14,0,0)
   await sleep(960);await close()
   const active=await status()
   console.log('attempt',active.phase,active.run,active.fault,active.status)
   check(active.active && active.participant && active.run && active.architectureRevision===1,id+' 本人已登记')
   log.run=active.run
   if(route){
     const v=await ask('/mycli dungeon choose '+route+' '+log.run+' --json','MC_SITE_DUNGEON_RESULT')
     log.ballot=v
     check(v.run===log.run&&v.ballot==='recorded',route+' 本人一票')
   }
   for(let i=0;i<m.rooms.length;i++){
     const goal=i===1&&route==='seal'?site['seal-room'][0].center:m.rooms[i]
     if(i>0){
       const moving=await status()
       check(String(moving.target)===String(goal) && moving.stage===i+1,id+' 服务器下室 '+goal)
       if(i===1&&route){
          check(moving.adventure?.route===route && String(moving.adventure?.routeCenter)===String(goal),route+' 已决定实际房间')
          log.routeCenter=moving.target
       }
       await move(goal)
     }
     const waves=id==='void_citadel'&&i>0?2:1
     for(let k=0;k<waves;k++){
       const f=await summon(i===0)
       if(i===0 && id==='deep_mineworks'){
           const gates=f.adventure.shuttle.switchFeet
           check(gates.length===2,'轨道双闸')
           await move(gates[mode==='normal'?0:1])
           const cutoff=Date.now()+11500
           let rc
           while(Date.now()<cutoff){
             rc=await status();log.shuttle=rc.adventure?.shuttle
             if(log.shuttle?.state==='arrived')break
             await sleep(390)
           }
           log.track=tracking
           out()
           console.log('shuttle',JSON.stringify(log.shuttle),tracking.length)
           check(log.shuttle?.state==='arrived'&&log.shuttle.travelled>=10,'本场独立回执已到站')
           let xs=tracking.filter(t=>t[0]===log.shuttle.vehicleUuid).map(t=>t[1])
           check(xs.length>4&&Math.max(...xs)-Math.min(...xs)>7.5,'客户端同一矿车真实轨迹')
       }
       if(i===1&&route==='escort'){
           for(const x of [-4,4]){await move([goal[0]+x,goal[1],goal[2]]);await sleep(1800)}
           const rc=await status();log.bridge=rc.adventure?.bridgeComplete; check(log.bridge===true,'护送双闸')
       }
       if(i===1&&route==='seal'){
           cmd('minecraft:execute in '+world+' run minecraft:kill @e[type=minecraft:skeleton,tag=afu_site_'+id+']')
           await sleep(800)
           await move([goal[0],goal[1],goal[2]-4]);a.setControlState('sneak',true);await sleep(2150)
           const rc=await status();log.bridge=rc.adventure?.bridgeComplete;a.setControlState('sneak',false);check(log.bridge===true,'骷髅掉印后北侧验印')
       }
       if(i===m.rooms.length-1&&k===waves-1)await sleep(3050)
       await sleep(620);clear();await sleep(1750)
     }
     log.rooms.push(i+1);out()
   }
   const receipt=await status()
   log.finished=receipt.lastOutcome
   log.rewards=receipt.pendingRewardDetails
   log.pending=receipt.pendingRewards
   out()
   check(!receipt.active&&receipt.outcomeKnown===true&&receipt.lastOutcome?.reason==='completed'&&receipt.lastOutcome?.run===log.run&&receipt.lastOutcome.clearedRooms===m.rooms.length,id+' 原场次全室通关终态')
   check(receipt.lastOutcome.rewardStatus==='ready'&&receipt.pendingRewardDetails.some(r=>r.id===id&&r.run===log.run&&r.status==='ready'),id+' 原场次待领')
   check(receipt.lastOutcome.rewardDelivery==='personal_stash' && receipt.lastOutcome.nextCommands?.[0]==='/mycli dungeon claim '+id,id+' 待领奖指向本单')
   check(receipt.lastOutcome.exitPolicy==='victory_return_to_station' && receipt.lastOutcome.returnDelaySeconds===30,id+' 回程政策')
   const claim=await ask('/mycli dungeon claim '+id+' --json','MC_SITE_DUNGEON_RESULT')
   log.claim=claim
   check(claim.success===true&&claim.run===log.run,id+' 本人领取入队')
   const second=await ask('/mycli dungeon claim '+id+' --json','MC_SITE_DUNGEON_RESULT')
   log.second=second
   const after=await status()
   log.after=after?.lastOutcome
   check(!second.success && after?.pendingRewardDetails?.every(r=>r.run!==log.run),id+' 重复领取未再入队')
   check(after.lastOutcome?.run===log.run && after.lastOutcome.rewardStatus==='claimed'
      && after.lastOutcome.rewardDelivery==='personal_stash' && after.lastOutcome.nextCommands.includes('/mycli arena stash')
      && !after.lastOutcome.nextCommands.some(v=>v.includes('dungeon claim')),id+' 领取后只指向个人箱')
   {
      if(process.env.QD_LEAVE_TEST===id) {
         const destination=Object.keys(idx).find(k=>k!==id&&sites[k].world===site.world)
         check(!!after.returnToGround?.autoReturnAt, '原场次有自动返回期限')
         await move(idx[destination].station)
         await sleep(2200)
         check(!(await status()).returnToGround,'主动离开后无原场次返回指引')
         await sleep(30250)
         check(near(idx[destination].station,3),'已离开者不被旧计时拉回')
         log.cancelledReturn=true
         log.ended=Date.now();out()
         continue
      }
      if(process.env.QD_RETURN_TEST?.split(',').includes(id)) {
         const t=Date.now()
         if(process.env.QD_WALK_RETURN===id){
           assert(id==='sunken_dynasty')
           const {pathfinder,Movements,goals}=req('mineflayer-pathfinder')
           a.loadPlugin(pathfinder)
           const policy=new Movements(a)
           policy.canDig=false;policy.allowParkour=false;policy.allowSprinting=false
           policy.allow1by1towers=false;policy.scafoldingBlocks=[];policy.allowFreeMotion=false
           a.pathfinder.setMovements(policy)
           await close()
           await a.pathfinder.goto(new goals.GoalNear(-225,44,369,1))
           log.waitingInPassage=pos();out()
           await sleep(1880)
           const guidance=(await status()).returnToGround
           console.log('return passage',pos(),JSON.stringify(guidance??null))
           check(guidance?.autoReturnAt>0 && guidance.autoReturnAt===after.returnToGround?.autoReturnAt,'长阶保留原场次倒计时')
           check(near([-225,44,369],2),'步行到湖底长阶')
         }
         await wait(()=>near(m.station,4),40000)
         log.waitMs=Date.now()-t
         check(log.waitMs>=20000,id+' 定时免费回到原集结地')
      }else{
         a.chat('/mycli dungeon exit '+id);await wait(()=>near(m.station,4),9000)
      }
      check(near(m.station,4),id+' 返回原集结地')
      log.returned=true
   }
   log.lastPos=pos();log.ended=Date.now();out()
 }
} catch(err){
 console.log(data.messages.slice(-5).map(e=>e.text.slice(0,178)).join('\n'));console.error(err.stack?.slice(0,490));process.exitCode=1
}finally{out();put();a.quit();await sleep(350)}
