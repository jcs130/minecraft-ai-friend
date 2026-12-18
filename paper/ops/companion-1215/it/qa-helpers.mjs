import {createRequire} from 'node:module'
import {readFileSync,writeFileSync,appendFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {setTimeout as sleep} from 'node:timers/promises'
import {installRecipePacketBypass} from '../../mineflayer-client-compat.mjs'
import {resolve} from 'node:path'
import {existsSync} from 'node:fs'
const req=createRequire(resolve('package.json'))
const {createBot}=req('mineflayer'),{Vec3}=req('vec3')
const phase=process.argv[2]
const props=readFileSync('game/server.properties','utf8')
const lines=props.split(/\r?\n/)
for(const expected of ['motd=REPAIR-LAB-ISOLATED-29765','server-ip=127.0.0.1','server-port=29765','enable-rcon=false','enable-query=false']){
 const key=expected.split('=')[0]
 assert.deepEqual(lines.filter(l=>l.trim().startsWith(key+'=')),[expected])
}
assert(/^r[0-9]+$/.test(phase)&&existsSync(phase+'.stdin')&&existsSync(phase+'.pid'))
assert(process.env.QD_ISOLATED_RUN===phase)
const cmd=(...lines)=>appendFileSync(phase+'.stdin',lines.join('\n')+'\n')
const flatten=(j)=>typeof j==='string'?j:typeof j==='object'&&j!==null? (Array.isArray(j)?j.map(flatten).join(''):String(j.text??'')+(j.extra??[]).map(flatten).join('')):''
export {sleep,Vec3,cmd,phase,assert,req}
export function create(player,tag){
 assert(/^ag_QA[A-Za-z0-9]{1,10}$|^QA[A-Za-z0-9]{1,12}$/.test(player))
 const bot=createBot({host:'127.0.0.1',port:29765,username:player,version:'1.21.1',auth:'offline',hideErrors:true})
 installRecipePacketBypass(bot._client)
 const data={player,phase,tag,checks:[],messages:[],events:[],wire:[],commands:[],position:[]}
 const put=()=>writeFileSync(phase+'-'+tag+'-'+player+'.json',JSON.stringify(data,null,2))
 const check=(x,id)=>{if(!x)put();assert(x,id);data.checks.push(id);console.log('PASS',id);put()}
 const pos=()=>bot.entity?.position?.toArray().map(x=>+x.toFixed(2))
 const wait=async(f,timeout=5000)=>{let start=Date.now();while(!f()){if(Date.now()-start>timeout){put();throw Error(String(f).slice(0,120)+' at '+pos()+' msg '+data.messages.slice(-2).map(e=>e.text.slice(0,95)).join(' ').slice(0,180))}await sleep(50)}}
 bot.on('message',(m,position)=>{const a=flatten(m.json||m),b=m.toString();const text=(a.length>b.length?a:b).replace(/§./g,'');for(const s of text.split('\n')){
 if(!s.trim())continue
 data.messages.push({text:s,at:Date.now(),position})
 if(!/^MC_[A-Z_]+ \{/.test(s))continue
 const i=s.indexOf(' '),type=s.slice(0,i)
 try{const v=JSON.parse(s.slice(i+1));data.events.push({type,v,len:s.length,at:Date.now()})}
 catch(e){console.log('parse error',type,e.message.slice(0,75));data.events.push({type:'parse_error',len:s.length})}
 }})
 bot._client.on('custom_payload',({channel,data:buf})=>{if(!channel?.startsWith('mcagent:'))return;try{let v=JSON.parse(buf.toString('utf8',buf[0]===1?1:0));data.wire.push({channel,at:Date.now(),v})}catch{}})
 bot.on('kicked',s=>console.log('kicked',String(s).slice(0,140)));bot.on('error',e=>console.log('err',e.message));bot.on('end',r=>console.log('end',r))
 const ask=async(command,type,timeout=5000,interval=390)=>{
 const i=data.events.length;data.commands.push({cmd:command,at:Date.now()});bot.chat(command)
 if(!type){await sleep(interval);return}
 await wait(()=>data.events.slice(i).some(v=>v.type===type),timeout)
 const ev=data.events.slice(i).find(v=>v.type===type);put();await sleep(interval);return ev.v
 }
 const ready=async()=>{
 await Promise.race([new Promise((r,j)=>{bot.once('spawn',r);bot.once('error',j);bot.once('kicked',s=>j(Error(String(s))))}),sleep(30000,undefined,{ref:false}).then(()=>{throw Error('ready timeout')})])
 bot._client.write('custom_payload',{channel:'minecraft:register',data:Buffer.from('mcagent:protection\0mcagent:board\0mcagent:voice\0mcagent:party')})
 await sleep(2200)
 check(bot.game.gameMode==='survival','ordinary survival spawned');data.position.push(pos())
 }
 return {bot,data,put,check,pos,wait,ask,ready}
}
