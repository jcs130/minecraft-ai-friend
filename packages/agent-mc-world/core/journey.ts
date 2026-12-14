/** Bounded observations along an existing journey. No model, movement or new goal is started here. */
export interface JourneyCue {
  kind:'npc'|'sign'|'landmark'; key:string; label:string; position:[number,number,number];
  source:'visible-entity'|'visible-block'|'server-event'; observedAtMs:number;
  /** Positive observation of water directly above the landmark. Height alone is insufficient. */
  submerged?:boolean;
}
export interface JourneyIntent {taskId:number;stepIndex:number;destination:number[];dimension:string}
/** Short-lived route advice expiry; never overrides navigation or checkpoint safety. */
export interface JourneyChoicePolicy { choiceMinBlocks:number;choiceMaxBlocks:number;dangerChoiceMaxBlocks:number }
export const DEFAULT_JOURNEY_CHOICE_POLICY: Readonly<JourneyChoicePolicy> = {
  choiceMinBlocks:10,choiceMaxBlocks:20,dangerChoiceMaxBlocks:5,
};
export function journeyChoicePolicy(value?:Partial<JourneyChoicePolicy>):JourneyChoicePolicy {
  const finite=(value:unknown,fallback:number)=>typeof value==='number'&&Number.isFinite(value)?Math.max(1,Math.min(64,value)):fallback;
  const choiceMinBlocks=finite(value?.choiceMinBlocks,10);
  const choiceMaxBlocks=Math.max(choiceMinBlocks,finite(value?.choiceMaxBlocks,20));
  return {choiceMinBlocks,choiceMaxBlocks,dangerChoiceMaxBlocks:Math.min(choiceMaxBlocks,finite(value?.dangerChoiceMaxBlocks,5))};
}
export interface JourneySample {
  scope:string;generation:string;atMs:number;dimension:string;position:[number,number,number];
  intent:JourneyIntent|null;safeToConsider:boolean;cues:readonly JourneyCue[];
  /** Actual body medium, not a biome name or a complete navigable sea route. */
  surfaceWater?:boolean;
  /** Separates a brief submerged head from actually leaving the water. */
  bodyWater?:boolean;
  /** Local observed crossing scale; 'ditch' suppresses unnecessary boat interrupts. */
  waterCrossing?:'none'|'ditch'|'long_water';
  /** Carried boat item name if already available in inventory. */
  carriedBoat?:string|null;
  /** Confirmed dry shore for safe regrouping if in water without a boat. */
  confirmedShore?:{at:[number,number,number];distanceBlocks:number;direction:string}|null;
}
export interface JourneyOpportunity {
  schema:'agent-mc-journey-observation/v1';reason:'cue'|'progress'|'water';
  id:string;atMs:number;scope:string;generation:string;dimension:string;position:[number,number,number];
  journey:JourneyIntent;remainingBlocks:number;observations:JourneyCue[];
  /** Novel to this bounded notification index; not proof that the agent has never visited. */
  novelty:'not-recently-announced'|'progress-sample';choices:readonly ['continue','inspect'];goalCompleted:false;
  elapsedMs?:number;netProgressBlocks?:number;
  carriedBoat?:string|null;
  confirmedShore?:{at:[number,number,number];distanceBlocks:number;direction:string}|null;
  waterCrossing?:'none'|'ditch'|'long_water';
  continuousWaterMs?:number;
}
const finite=(p:readonly number[])=>p.length===3&&p.every(Number.isFinite);
export class JourneyObserver {
  private route:{key:string;long:boolean;startedAt:number;noticeAt:number;noticePosition:[number,number,number];waterSince:number|null;waterNoticeAt:number|null}|null=null;
  /** 跨短途 goto 航段累计连续入水时长，防止 10-30 格碎片水步不断重置 route.waterSince。 */
  private continuousWater:{scope:string;generation:string;dimension:string;since:number;noticeAt:number|null}|null=null;
  private readonly seen=new Map<string,number>();
  private lastAt=-Infinity;
  private serial=0;
  private latest:JourneyOpportunity|null=null;
  constructor(private readonly options:{minTripBlocks?:number;minIntervalMs?:number;progressIntervalMs?:number;sustainedWaterMs?:number;sustainedWaterCooldownMs?:number}={}){}
  observe(sample:JourneySample):JourneyOpportunity|null {
    const {intent,position,dimension,atMs}=sample;
    const inWater=(sample.bodyWater??sample.surfaceWater)===true;
    // Boarding, reaching land or diving invalidates the old surface-swim fact,
    // even when the notice cooldown suppresses the next sample.
    if(this.latest?.reason==='water' && (!inWater || !sample.surfaceWater))this.latest=null;
    const deferSubmerged=(c:JourneyCue)=>sample.surfaceWater===true&&c.source==='visible-block'
      &&c.submerged===true&&position[1]-c.position[1]>=4;
    // A cue sampled just before entering water can outlive its own wake-up.
    // Prune cached facts before the cadence gate while preserving nearby dry cues.
    if(this.latest?.reason==='cue'&&sample.surfaceWater){
      this.latest.observations=this.latest.observations.filter(c=>!deferSubmerged(c));
      if(!this.latest.observations.length)this.latest=null;
    }
    if(inWater&&Number.isFinite(atMs)){
      if(!this.continuousWater||this.continuousWater.scope!==sample.scope||this.continuousWater.generation!==sample.generation||this.continuousWater.dimension!==dimension){
        this.continuousWater={scope:sample.scope,generation:sample.generation,dimension,since:atMs,noticeAt:null};
      }
    } else {
      this.continuousWater=null;
    }
    if(!intent||!finite(position)||!Number.isFinite(atMs)||intent.dimension!==dimension
      ||![2,3].includes(intent.destination.length)||!intent.destination.every(Number.isFinite)){this.route=null;this.latest=null;return null;}
    const at=intent.destination,dx=at[0]!-position[0],dz=at.at(-1)!-position[2],remaining=Math.hypot(dx,dz);
    const key=JSON.stringify([sample.scope,sample.generation,dimension,intent.taskId,intent.stepIndex,at]);
    if(this.route?.key!==key){this.route={key,long:remaining>=(this.options.minTripBlocks??48),startedAt:atMs,noticeAt:atMs,noticePosition:[...position],waterSince:null,waterNoticeAt:null};this.latest=null;}
    if(inWater){this.route.waterSince??=atMs;}
    else {this.route.waterSince=null;this.route.waterNoticeAt=null;}
    if(!sample.safeToConsider||atMs-this.lastAt<(this.options.minIntervalMs??20_000))return null;
    for(const [key,time] of this.seen)if(atMs-time>600_000)this.seen.delete(key);
    const cues=sample.cues.filter(c=>finite(c.position)&&atMs>=c.observedAtMs&&atMs-c.observedAtMs<=10_000
      &&Math.hypot(...c.position.map((v,i)=>v-position[i]!))<=32&&c.key.length<=160&&c.label.length<=100
      // 未乘船在水面游泳时，不拿水下 ≥4 格深的海底遗迹/箱子方块去打断回岸或航行。
      &&!deferSubmerged(c));
    const noveltyKey=(c:JourneyCue)=>JSON.stringify([sample.scope,dimension,c.kind,
      // Different villagers/sign boards in the same small area form one encounter, not a wake-up each.
      Math.floor(c.position[0]/32),Math.floor(c.position[2]/32),c.kind==='npc'?c.label:c.key]);
    const isDitch=sample.waterCrossing==='ditch';
    const longWater=!isDitch&&sample.surfaceWater===true&&remaining>=40&&this.route.waterSince!==null&&atMs-this.route.waterSince>=10_000
      &&(this.route.waterNoticeAt===null||atMs-this.route.waterNoticeAt>=120_000);
    const sustainedWater=!isDitch&&sample.surfaceWater===true&&remaining>=12&&this.continuousWater!==null
      &&atMs-this.continuousWater.since>=(this.options.sustainedWaterMs??20_000)
      &&(this.continuousWater.noticeAt===null||atMs-this.continuousWater.noticeAt>=(this.options.sustainedWaterCooldownMs??90_000));
    const water=longWater||sustainedWater;
    const fresh=!water&&this.route.long?cues.filter(c=>!this.seen.has(noveltyKey(c))).slice(0,3):[];
    const elapsedMs=atMs-this.route.startedAt,netProgressBlocks=Math.hypot(position[0]-this.route.noticePosition[0],position[2]-this.route.noticePosition[2]);
    const progress=!fresh.length&&atMs-this.route.noticeAt>=(this.options.progressIntervalMs??60_000)&&netProgressBlocks>=16;
    if(!water&&!fresh.length&&!progress)return null;
    if(water){
      this.route.waterNoticeAt=atMs;
      if(this.continuousWater)this.continuousWater.noticeAt=atMs;
    }
    for(const c of fresh)this.seen.set(noveltyKey(c),atMs);
    while(this.seen.size>128)this.seen.delete(this.seen.keys().next().value!);
    this.lastAt=atMs;
    this.route.noticeAt=atMs;this.route.noticePosition=[...position];
    this.latest={schema:'agent-mc-journey-observation/v1',reason:water?'water':progress?'progress':'cue',
      id:`journey:${sample.generation}:${intent.taskId}:${intent.stepIndex}:${++this.serial}`,atMs,scope:sample.scope,
      generation:sample.generation,dimension,position:[...position],journey:structuredClone(intent),remainingBlocks:Math.round(remaining),
      observations:structuredClone(fresh),novelty:progress?'progress-sample':'not-recently-announced',choices:['continue','inspect'],goalCompleted:false,
      ...(progress?{elapsedMs,netProgressBlocks:Math.round(netProgressBlocks)}:{}),
      ...(water&&sample.carriedBoat!==undefined?{carriedBoat:sample.carriedBoat}:{}),
      ...(water&&sample.confirmedShore!==undefined?{confirmedShore:sample.confirmedShore?{...sample.confirmedShore,at:[...sample.confirmedShore.at]}:null}:{}),
      ...(water&&sample.waterCrossing!==undefined?{waterCrossing:sample.waterCrossing}:{}),
      ...(water&&this.continuousWater?{continuousWaterMs:Math.max(0,atMs-this.continuousWater.since)}:{})};
    return structuredClone(this.latest);
  }
  reading(scope:string,generation:string,atMs=Date.now()):JourneyOpportunity|null {
    return this.latest&&this.latest.scope===scope&&this.latest.generation===generation&&atMs>=this.latest.atMs&&atMs-this.latest.atMs<=60_000
      ?structuredClone(this.latest):null;
  }
}
export function journeyOpportunityText(value:JourneyOpportunity,options:{guidance?:boolean;supplies?:{canCraftBoat:boolean;summary:string;needsCraftingTable:boolean}}={}):string {
  if(value.reason==='water'){
    const shoreText=value.confirmedShore
      ?`已确认干燥岸点 [${value.confirmedShore.at.join(',')}]（${value.confirmedShore.direction}约${value.confirmedShore.distanceBlocks}格）`
      :'最近干燥岸点';
    const boatPart=value.carriedBoat
      ?`随身已有 ${value.carriedBoat}，切勿重复造船；直接在身旁开阔水面 use item:${value.carriedBoat} 放船并按回执编号 ride。`
      :value.carriedBoat===null
        ?`当前在水中且身上无船，严禁在水里放工作台造船；先回${shoreText}站稳，或继续游向近岸。`
          +(options.supplies?.canCraftBoat===false
            ? `目前不足以制船（${options.supplies.summary}${options.supplies.needsCraftingTable?'，未见工作台':''}），沿岸找可用同种木料或绕行，勿空手反复合成。`
            : '确认工作台与同种木料齐备后再造一条。')
        :'若仍未乘船、无可复用船且前方长段通航，可用随身船在开阔水面放置并按回执编号 ride；无船时先回干燥岸点再核对配方与材料，切勿在水中造船。';
    const isShortWaterLeg=value.remainingBlocks<40&&value.waterCrossing!=='long_water'&&(value.continuousWaterMs??0)<40_000;
    return `[水路交通复核 ${value.id}｜采样 ${new Date(value.atMs).toISOString()}] `
      +`原任务#${value.journey.taskId}仍在前往 [${value.journey.destination.join(',')}]，约余${value.remainingBlocks}格；采样时持续经过水域、在水面且未乘坐载具。`
      +'这是局部接触水的实测，不证明整段海域可通航。当时 goto 正在游泳，不会自动造船或驾驶。先核对现在的乘坐与附近船，已乘船就继续 ride.to，能复用先复用。'
      +(options.guidance===false?'':(isShortWaterLeg
        ?`短段水路先核对实际进度与近岸落脚点，可用二维 goto [x, z] 稳步上岸（${shoreText}）。小水沟直接游过，不要折腾造船；若前方仍是大片可通航水域，用 mc_options {"intent":"water"} 核对船与材料。`
        :`${boatPart}也可 mc_options {"intent":"water"} 读取现有船、材料和工具或 mc_script routine:{op:"read",id:"boat_trip"} 读取放船→上船→分段驾驶流程。`
          +'选择乘船是替换行进方式，保留原目的地，不能把放船排到整条长途 goto 结束之后。身体转交用明确的 queue:"now"，先核对当前状态与被替换的队列；普通短暂进食可用 afterCheckpoint。'));
  }
  if(value.reason==='progress')return `[旅途进度 ${value.id}｜采样 ${new Date(value.atMs).toISOString()}] `
    +`原任务#${value.journey.taskId}仍在执行。已观察这段任务约${Math.floor((value.elapsedMs??0)/1000)}秒，`
    +`自上次提示位置净移约${value.netProgressBlocks??0}格，当前位置 [${value.position.map(n=>Math.round(n*10)/10).join(',')}]，采样时约余${value.remainingBlocks}格。未宣称到达。`
    +(options.guidance===false?'':'【P2 常规推进】大脑保持清醒但无新紧急危险或高价值发现时，勿用 mc_stop 或 queue:"replace" 掐断顺畅旅途；可在不停止移动的情况下核对身体与补给、读取信息、使用当前可用的交流工具边走边聊，然后结束本轮继续赶路；独立普通 chat 使用默认队列且不带 needs/expect，可即时发送。需要身体短行动才用 afterCheckpoint，保留原任务。');
  const facts=value.observations.map(c=>`${c.label} (${c.position.map(Math.floor).join(',')})，来源 ${c.source}`).join('；');
  const reading=`[旅途发现 ${value.id}｜采样 ${new Date(value.atMs).toISOString()}] ${facts}。这些线索不证明村庄边界、入口可达或探索已完成。`
    +`原任务#${value.journey.taskId}第${value.journey.stepIndex+1}步仍是前往 [${value.journey.destination.join(',')}]，采样时约余${value.remainingBlocks}格。`;
  return reading+(options.guidance===false?'':'【P1 高价值发现】赶路时可主动权衡是否值得停下来看：若选择顺路短途探索（如查看村庄/箱子/遗迹），用 mc_do 的 queue:"afterCheckpoint" 插入一小段；安全落脚后让位，之后按原任务ID自动续程。若当前目标更紧迫，可记下坐标继续赶路；不要用 stop/now 撤掉原旅途，也不要把这些线索当成新的强制目标。');
}
