import type { ToolDef } from 'cortico/core/types.ts';
import type { Row } from './seat.ts';

const observationId={type:'string',description:'Copy the latest Paper observationId for this body and world.'};
const requestId={type:'string',description:'Original server-host request ID. Never use a new ID to retry an unknown write.'};
const uuid={type:'string',description:'Visible entity UUID, not a nickname.'};
const generation={type:'integer',minimum:1,description:'Positive bodyGeneration from this resident sighting.'};
const itemId={type:'string',pattern:'^minecraft:[a-z0-9_]+$'};
const revision={type:'integer',minimum:1,description:'Use facts.menuRevision from this observation.'};
const slot={type:'integer',minimum:0,maximum:35};
const at={type:'array',items:{type:'integer'},minItems:3,maxItems:3,description:'Integer x,y,z in the observed world.'};
const make=(name:string,description:string,props:Row,tags:ToolDef['tags']=['act']): Omit<ToolDef,'handler'> => ({
  name:'qideng_'+name,description,tags,barrierAfter:true,
  parameters:{type:'object',properties:props,required:Object.keys(props),additionalProperties:false},
});
export const tools=[
  make('observe','查看本人背包、所在世界、视野、伙伴和最近事件。接下来的一个动作使用返回的 observationId。',{},['read','snapshot']),
  make('result','只读查询原操作结果。没有确认时保留原编号。',{requestId},['read']),
  make('pause','暂停主动唤醒至明确恢复。不会清除未决操作。',{},['flow']),
  make('move','从 walkCells 选择一格短程步行。允许跨一级安全地面，走到高处再观察另一侧。',{observationId,at}),
  make('follow','靠近眼前的同伴或居民，结果用 reached 和实际落点判断。途中看不见原角色或身体代次变化时停步。',{observationId,uuid}),
  make('look','看向附近一格，读回视线命中的方块。',{observationId,at}),
  make('say','普通附近频道发给眼前的玩家，周围人也能看到。复制视野内玩家的 UUID，回复一条刚收到的点名时填原 messageId，主动招呼填空串。只发一句，不要指令、口令、私事或重复追问。',{
    observationId,uuid,text:{type:'string',minLength:1,maxLength:80},replyTo:{type:'string',maxLength:36}},['speak']),
  make('consult','向本人在场的伙伴问路、问近况或商量需求。仅当 canConsultCompanion 为真时使用，复制 companion.actorId 至 companionId，bodyUuid 至 uuid，及当前 generation。',{
    observationId,uuid,generation,companionId:{type:'string',pattern:'^buddy_[a-f0-9]{32}$'},
    topic:{type:'string',enum:['hello','work','care','direction','health','safety','food','teach','memory']}},['speak']),
  make('talk','向附近登记居民打招呼或询问工作。读取同一居民的真实回复。',{
    observationId,uuid,generation,topic:{type:'string',enum:['hello','work']}},['speak']),
  make('equip','选择自己的快捷栏物品。选择空槽时填 minecraft:air。',{observationId,slot:{type:'integer',minimum:0,maximum:8},itemId}),
  make('hotbar','将本人背包中的一整叠普通物品移至空快捷栏。',{observationId,revision,slot,itemId,
    hotbar:{type:'integer',minimum:0,maximum:8}}),
  make('open','空手打开眼前的工作台、自己的末影箱或获准的物资箱。',{observationId,at,itemId}),
  make('close','关闭已核对的物品界面。',{observationId,revision}),
  make('transfer','在指定的材料箱和个人背包之间存取一整叠。存入用背包槽，取出用 pane.slots 的槽。',{
    observationId,revision,slot,itemId,direction:{type:'string',enum:['deposit','withdraw']},
    count:{type:'integer',minimum:1,maximum:99}}),
  make('craft','按 craftOptions 中的成品 ID 在当前界面合成一批。',{observationId,revision,itemId}),
  make('trade','按当前可见商人的一份报价交易一次。原样复制 pane.offers 中的 index、priceTag 与 sell.itemId。',{
    observationId,revision,uuid,index:{type:'integer',minimum:0,maximum:255},itemId,
    priceTag:{type:'string',pattern:'^offer_[0-9a-f]{24}$'}}),
  make('eat','吃手中已确认可食用的食物。',{observationId,itemId}),
  make('greet','用空手潜行右键问候眼前店主。实收回答后才能用其身份继续交流。',{observationId,uuid},['speak']),
  make('interact','与可见村民普通右键交易。问候后重新观察同一店主，超过 2.95 格先跟近再观察。换人、换身体或没有路就停下。',{observationId,uuid}),
  make('attack','只对可见且可达的敌对生物发动普通近身攻击。',{observationId,uuid}),
  make('place','只在有建造授权的场地放置手上的普通方块，目标须是空格。',{observationId,at,itemId}),
  make('mine','只在有采集授权的场地采集可见的普通方块。',{observationId,at,itemId}),
  make('respawn','在确认死亡后走原生复活路径。',{observationId}),
];
export function splitAction(verb:string,input:Row) {
  const target:Row={},args:Row={};
  const tool=tools.find(t=>t.name==='qideng_'+verb);
  if(!tool || !tool.tags.some(tag=>tag==='act'||tag==='speak'))return;
  const fields=tool.parameters.required as string[];
  if(Object.keys(input).length!==fields.length||!fields.every(key=>Object.hasOwn(input,key)))return;
  for(const [k,v] of Object.entries(input)){
    if(k==='observationId')continue;
    if(['at','uuid','generation','companionId','slot','revision','index'].includes(k))target[k]=v;
    else args[k]=v;
  }
  return {target,args};
}
