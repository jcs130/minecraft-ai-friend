// Use the test-only SignalProbe, never a publicly bound server. Both logins are unprivileged.
import {create,sleep,assert} from './qa-helpers.mjs'
const who=process.argv[3]
assert(['ag_QAHover','QAHoverHuman'].includes(who))
const isAgent=who.startsWith('ag_')
const {bot:b,check,data,wait,put,ready}=create(who,'hover')
let item
try{
 b.on('message',m=>{
   if(m.toString().includes('QA_HOVER_ITEM_MESSAGE')) item=JSON.stringify(m.json??m)
 })
 await ready()
 await wait(()=>data.messages.some(e=>e.text.startsWith('MC_STATUS ')&&e.text.includes('"qa":"hover"')),12000)
 await sleep(420)
 const has=s=>data.messages.some(e=>e.text.includes(s))
 check(has('QA_HOVER_ITEM_MESSAGE'),'hover visible')
 check(/show_item/i.test(item)&&item.includes('bread'),'client received actual item data')
 check(has('QA_DECOY'),'plain links did not silence text')
 check(has('QA_LAUNCHER_NOTICE')===!isAgent,'exact click target filtered for agent only')
 const v=data.events.find(e=>e.type==='MC_STATUS' && e.v.qa==='hover')
 check(v.v.value==='ok' && (isAgent? !Object.hasOwn(v.v,'sequence'):v.v.sequence===8765),'MC_STATUS presentation scoped to recipient')
}finally{put();b.quit();await sleep(340)}
