/** Short, local, non-authoritative plans for helping another player.
 * No transcripts, destinations, chat commands or consent inferred from proximity.
 * Hosts still decide when/whether to act. Only an explicit handoff can move items. */
import { VILLAGER_PROFESSION_ZH } from './names.ts';

export type CooperationChannel = 'party' | 'private' | 'public' | 'nearby';
type Need = 'equipment'|'food'|'terrain'|'explore'|'build'|'preparation'|'rendezvous'|'later'|'leave';
type Support = 'requested'|'prepared'|'joining'|'nearby'|'blocked';
type Supplies = {stacks:readonly {name:string;count:number}[];reserved:readonly {item:string;reserved:number}[]};
type Peer = {profession?:string; nextLook?:number; terrain?:string; found?:boolean; work?:Support; ready?:string; item?:RegExp; meetUntil?:number; committedUntil?:number; task?:number; name:string; id:string; at:number; expires:number; need:Need; channel:CooperationChannel; defer:boolean; offered?:number};
const minute=60_000;
// Neither overheard conversation nor a guess about the speaker can authorize
// travel. Require a concrete invitation AND a first-person commitment we sent.
const approach=/(?:来找我|来我这|来帮我|来跟我|过来帮|来和我|跟我一起|到我这|come (?:help|join|meet) me|meet me here)/iu;
const accepted=/(?:我(?:这就|马上|现在|这便|就)?(?:来找你|过去帮你|来帮你|去找你|来和你汇合|这就过去|过去找你)|i(?:'ll| will) (?:come help|come to|join) you)/iu;
const negative=/(?:不要|不用|不必|别来|别过来|别帮|取消|算了|改天|先别|不去|没法|无法|不能|暂时|等会|假如|如果|要不要|能不能|[?？]|do not|don't|never mind)/iu;
const terrainFamilies:Record<string,RegExp>={
  mountain:/mountain|peaks|windswept_hills|snowy_slopes/,
  forest:/forest|taiga|jungle/,desert:/desert/,plains:/plains/,snow:/snowy|ice_spikes/
};
function wantedProfession(s:string){
  if(!/(?:找|哪[里儿]|位置|线索|带路|looking for|where)/iu.test(s))return;
  return VILLAGER_PROFESSION_ZH.slice(1).find(title=>s.includes(title));
}
function wantedTerrain(s:string){
  if(/山地|山脉|mountain/iu.test(s))return 'mountain';
  if(/森林|林地|forest/iu.test(s))return 'forest';
  if(/沙漠|desert/iu.test(s))return 'desert';
  if(/平原|plains/iu.test(s))return 'plains';
  if(/雪地|snow/iu.test(s))return 'snow';
}
function wanted(s:string):RegExp|undefined {
  for(const [match,item] of [
    [/靴子|鞋子|boots/iu,/_boots$/], [/护腿|裤子|leggings/iu,/_leggings$/],
    [/头盔|helmet/iu,/_helmet$/], [/胸甲|chestplate/iu,/_chestplate$/],
    [/石剑|stone sword/iu,/^stone_sword$/], [/弓弩|弓箭|弓|弩|bow/iu,/^(?:bow|crossbow)$/],
    [/面包|bread/iu,/^bread$/], [/牛排|熟牛肉|steak/iu,/^cooked_beef$/], [/箭|arrow/iu,/^arrow$/],
  ] as const) if(match.test(s))return item;
}
function surplus(p:Peer,inventory:Supplies){
  const spare=new Map<string,number>();
  for(const item of inventory.stacks){
    if(!(p.need==='food'?/^(?:bread|cooked_beef|cooked_porkchop|baked_potato|cooked_chicken)$/:
      /^(?:(?:iron|diamond|leather|golden|chainmail|netherite)_(?:helmet|chestplate|leggings|boots)|stone_sword|bow|crossbow|arrow)$/).test(item.name)
      || (p.item&&!p.item.test(item.name)))continue;
    spare.set(item.name,(spare.get(item.name)??0)+item.count);
  }
  for(const r of inventory.reserved)if(spare.has(r.item))spare.set(r.item,spare.get(r.item)!-r.reserved);
  for(const [id,n] of spare){
    const amount=n-(id==='arrow'?64:p.need==='food'?8:1);
    if(Number.isSafeInteger(amount)&&amount>0)return id+'×'+amount;
  }
}
const tips:Record<Need,string>={
  equipment:'对方在补装备。先查自己的富余装备、合成原料或已核实补给点，提出一项帮法',
  food:'对方缺口粮。核对可分享的余粮或找食物来源',
  terrain:'对方在找地形。先看已知地标或沿安全路线探查，核准世界和坐标再分享',
  explore:'对方提到探索，核对是否邀约。可商量会合点、侦察、照明或护卫',
  build:'对方在施工。问清缺料和分工，优先备料，不擅改建筑',
  preparation:'对方提议先核对补给。先看随身食物和所需物品，缺什么就核对来源。未确认见面或交付，别原地等人',
  rendezvous:'对方提出会合。先核对位置、同伴意愿和到场状态，到达后先会合，别立刻独自离开',
  later:'对方暂时无空，先做独立事项，等对方重新联系',
  leave:'对方希望独处，不主动打扰'
};
const postpone=/(?:先不去|稍后|下次再|先缓缓|等会再|先忙|没空|先补.{0,9}再|等我|晚点再|not now|maybe later|busy right now)/iu;
const request=/(?:一起|来找我|来帮|能帮|一起吗|汇合|会合|join me|help me|meet me)/iu;
const invite=/(?:来集合|邀|组队|快来|来不来|约你|等你了|要不要一起|一起(?:打|去|刷|开|过)|join me|team up)/iu;
function recognize(s:string):Need|undefined{
  if(/别打扰|别来|不要找我|不用帮|别再叫|leave me alone|don't contact/iu.test(s))return 'leave';
  // A shared stock check supersedes an old meeting cue. This never
  // commits a trip, reserves goods or treats an arrival claim as proof.
  if(!postpone.test(s)&&!approach.test(s)&&!negative.test(s.replace(/[?？]/gu,''))
    && /(?:一起|共同)(?:先)?(?:核对|检查|确认|清点|准备|补充)[^。！？!?；;，,]{0,14}(?:补给|口粮|食物|干粮|物资)|(?:check|prepare) (?:our )?supplies together/iu.test(s))return 'preparation';
  if(wantedProfession(s))return 'terrain';
  if(/(?:在找|寻找|去哪找|找不到|我想找|looking for).{0,12}(?:山地|山脉|森林|林地|村庄|沙漠|雪地|平原|群系|mountain|village|biome)/iu.test(s))return 'terrain';
  if(/(?:我|装备|现在|手头|^).{0,16}(?:缺|不齐|补|拿不到|没拿到|还没拿|找|需要|没有).{0,13}(?:装[备甲]|头盔|护腿|靴子|胸甲|弓弩|武器|石剑|铁甲|弹药)|装备不齐|(?:need|missing).{0,12}(?:armor|armour|boots|weapon)/iu.test(s))return 'equipment';
  if(/(?:我|^).{0,15}(?:缺|没有|找|需要|用完).{0,6}(?:吃的|面包|食物|口粮)|我.*饿了|i need food/iu.test(s))return 'food';
  if(/(?:我|一起|帮忙|要不要).{0,28}(?:矿道|踏查|探索|探险|遗迹|找矿|explore)|(?:explore|survey).{0,16}with me/iu.test(s))return 'explore';
  if(/(?:我|一起|帮忙).{0,12}(?:盖房|修路|造房|建造|建桥|建家|build)/iu.test(s))return 'build';
  if((request.test(s)||approach.test(s))&&!postpone.test(s))return 'rendezvous';
  if(postpone.test(s))return 'later';
}
export class CooperationFocus {
  private readonly peers=new Map<string,Peer>();
  private scope='';
  observe(scope:string,name:string,id:string,channel:CooperationChannel,text:string,now:number):boolean{
    if(!scope||!id||!/^[\w]{1,16}$/.test(name)||!Number.isFinite(now))return false;
    const s=text.slice(0,320);
    const key=name.toLowerCase();
    if(this.scope!==scope){this.scope=scope;this.peers.clear();}
    const prev=this.peers.get(key);
    if(prev && now<prev.at)return false;
    if(prev&&prev.id!==id)this.peers.delete(key);
    if(/不用来|不用帮我了|取消会合|取消汇合|别过来|不用过来|不用找我|不用再来|别跟我|不用了|算了|never mind|cancel|stop following/iu.test(s)){this.peers.delete(key);return false;}
    if(/我已经.{0,6}(?:搞定|找到了|完成|解决|补齐)|不用了|我这边好了|all sorted|got it covered/iu.test(s)){
      this.peers.delete(key);return false;
    }
    const need=recognize(s);
    if(!need){
      if(prev?.id===id&&negative.test(s)&&!/\?|？/u.test(s)) {prev.meetUntil=undefined;prev.committedUntil=undefined;}
      return false;
    }
    const old=prev?.id===id&&prev.expires>now?prev:undefined;
    if(old?.need==='leave'&&!/可以来找我|来帮我|come help/iu.test(s))return false;
    const defer=need==='leave'||postpone.test(s)||!!old?.defer&&!request.test(s);
    const profession=need==='terrain'?wantedProfession(s):undefined;
    const item=wanted(s),terrain=need==='terrain'&&!profession?wantedTerrain(s):undefined;
    const same=old?.need===need&&old.defer===defer&&old.channel===channel&&old.item?.source===item?.source&&old.terrain===terrain&&old.profession===profession;
    const requested=!defer&&approach.test(s)&&!negative.test(s.replace(/[?？]/gu,''))&&!/[“”「」"『』]/u.test(s)&&!/他说|她说|转告|比如|别跟|别去/u.test(s);
    if(same&&requested&&(!old.meetUntil||old.meetUntil<now)&&old.work!=='joining')old.meetUntil=now+90_000;
    if(same&&now-old.at<15_000)return false;
    this.peers.delete(key);
    this.peers.set(key,{...(same?old:{}),name,id,item,terrain,profession,at:now,
      ...(requested?{meetUntil:now+90_000}:{}),
      ...(!same&&need!=='leave'&&need!=='later'?{work:'requested' as const}:{}),expires:now+(defer?30:12)*minute,need,channel,defer,offered:same?old?.offered:undefined});
    if(this.peers.size>24)this.peers.delete(this.peers.keys().next().value!);
    return !same;
  }
  private active(scope:string,name:string,id:string|undefined,now:number){
    const peer=this.peers.get(name.toLowerCase());
    return this.scope===scope&&peer&&peer.id===id&&now>=peer.at&&now<peer.expires?peer:undefined;
  }
  availableAt(scope:string,name:string,id:string,now:number){
    const p=this.active(scope,name,id,now);
    return p?.defer ? p.expires : 0;
  }
  sent(scope:string,name:string,id:string|undefined,text:string,now:number){
    const p=this.active(scope,name,id,now);
    // A peer's self-report is not a standing invitation. Retire the suggestion
    // after an actual decline to that peer. Never cancel a trip or weaken a
    // request to be left alone. A new request may open a fresh conversation.
    if(p&&!p.defer&&(p.need==='explore'||p.need==='rendezvous')&&p.task===undefined
      &&p.work!=='joining'&&!p.committedUntil&&!accepted.test(text)&&!/[?？“”「」"『』]/u.test(text)
      &&!/(?:如果|假如|要是|他说|她说|转告|开玩笑)/u.test(text)
      &&/(?:^|[，。！,!\s])(?:我(?:这次|现在|今天|这回)?(?:先|暂时)?|先|这次)不(?:跟去|跟你去|去了|同行|参加|一起去)(?:了|啦)?(?:$|[，。！,!～~\s])/u.test(text)){
      this.peers.delete(name.toLowerCase());
      return;
    }
    if(p&&!p.defer&&p.meetUntil&&now<=p.meetUntil&&accepted.test(text)&&!negative.test(text)&&!/[“”「」"『』]/u.test(text))p.committedUntil=Math.min(p.meetUntil,now+60_000);
    if(p&&/帮你|陪你|我来帮|需要我|给你|我能帮|can i help/iu.test(text))p.offered=now;
  }
  refusal(scope:string,name:string,id:string|undefined,text:string,now:number){
    const p=this.active(scope,name,id,now);
    if(!p)return;
    if(p.need==='leave'||p.defer&&invite.test(text)&&!/帮你|我陪你|替你|我帮你|不催|不急|等你忙完/u.test(text))
      return {remainingMs:p.expires-now,reason:'对方希望暂缓，未发送。先推进自己的事，尊重意愿，勿再催约。'};
  }
  /** Body-independent work is sampled from real inventory. Only a bilateral
   * meeting enters the body queue. An attempted dispatch is never replayed. */
  service(scope:string,now:number,ports:{
    villager?:(job:string)=>number[]|undefined;
    online:(name:string)=>string|undefined;
    distance:(name:string,id:string)=>number|undefined;
    inventory:()=>Supplies|undefined;
    terrain?:()=>{biome:string;at:[number,number,number]}|undefined;
    canJoin:()=>boolean;
    join:(name:string)=>void;
    publish:(kind:Support,detail:string,privateOnly:boolean)=>void;
  }){
    if(!scope||scope!==this.scope)return;
    for(const [key,p] of this.peers){
      if(now<p.at||now>=p.expires||ports.online(p.name)!==p.id){this.peers.delete(key);continue;}
      if(!p.work||p.work==='blocked'||p.work==='joining'||p.work==='nearby')continue;
      const emit=(detail:string)=>ports.publish(p.work!,p.channel==='private'?'有私下协作进展，仅在原私聊继续。':p.name+'：'+detail+(p.defer?' 对方暂缓，只准备，不催问。':''),p.channel==='private');
      if(p.work==='requested'){
        if(p.need==='food'||p.need==='equipment'){
          const inv=ports.inventory();
          if(!inv)continue;
          p.ready=surplus(p,inv);
          p.work='prepared';
          emit(p.ready?'实查背包扣除自留和任务预留后有 '+p.ready+' 可商量，尚未交给对方。':'实查无符合要求的余量，改查补给来源，不承诺物品。');
        }else{
          const d=ports.distance(p.name,p.id);
          p.work='prepared';
          emit((p.profession?'沿途留意可见的'+p.profession:tips[p.need])+(d===undefined?'。暂未核实同场位置。':'。同场实测相距 '+Math.ceil(d)+' 格。'));
        }
      }
      if(p.profession&&!p.found&&(!p.nextLook||now>=p.nextLook)){
        p.nextLook=now+2500;
        const pos=ports.villager?.(p.profession);
        if(pos?.length===3&&pos.every(Number.isSafeInteger)){
          p.found=true;
          emit('刚亲眼看见'+p.profession+'，位置 ['+pos.join(',')+']。村民会移动，核准世界后可报线索，不能当作交易已完成。');
        }
      }
      if(p.terrain&&!p.found){
        const cell=ports.terrain?.();
        if(cell&&terrainFamilies[p.terrain]?.test(cell.biome)&&cell.at.every(Number.isSafeInteger)){
          p.found=true;
          emit('沿途找到对应群系 '+cell.biome+'，实测脚位 ['+cell.at.join(',')+']。核实同世界后可报路，不代表对方的任务完成。');
        }
      }
      if(p.defer||!p.committedUntil||p.committedUntil<now)continue;
      const d=ports.distance(p.name,p.id);
      if(d===undefined||!Number.isFinite(d)||d>32)continue;
      if(d<=4){p.work='nearby';emit('已在身边，核对所需的下一步。');continue;}
      if(!ports.canJoin())continue;
      p.committedUntil=undefined;
      p.work='blocked';
      ports.join(p.name); // link() records only an accepted task, synchronously.
      emit(p.task!==undefined?'已按双方约定前往会合，待实际到场。':'会合未受理，保留原计划，不重复派发。');
      return;
    }
  }
  link(scope:string,name:string,id:string|undefined,task:number,now:number){
    const p=this.active(scope,name,id,now);
    if(p?.work&&!p.defer){p.task=task;p.work='joining';p.committedUntil=undefined;}
  }
  settle(scope:string,task:number,now:number,near:(name:string,id:string)=>boolean){
    if(!scope||scope!==this.scope)return;
    for(const p of this.peers.values())if(p.work==='joining'&&p.task===task&&p.expires>now){
      p.work=near(p.name,p.id)?'nearby':'blocked';
      p.task=undefined;
      return p.work;
    }
  }
  get pending(){return this.peers.size>0;}
  hint(scope:string,online:(name:string)=>string|undefined,now:number,
    supplies?:()=>{stacks:readonly {name:string;count:number}[];reserved:readonly {item:string;reserved:number}[]}|undefined):string|undefined{
    if(this.scope!==scope)return;
    const p=[...this.peers.values()].reverse().find(p=>p.need!=='leave'&&p.need!=='later'&&p.at<=now&&now<p.expires&&online(p.name)===p.id);
    if(!p)return;
    if(p.channel==='private')return '【互助】有私下沟通的需求。只在原私聊核对，不公开转述或催约。';
    const inventory=(p.need==='equipment'||p.need==='food')?supplies?.():undefined;
    const option=inventory&&surplus(p,inventory);
    const ready=option?'。扣预留后可核对多余的 '+option:inventory?'。未见明显富余，可帮查来源':'';
    if(p.found)return '【互助】已实地找到 '+p.name+' 所需的'+(p.profession??'地形')+'。'+(p.defer?'对方暂缓，先不打扰。':'核对同世界后再问是否带路。');
    if(p.work==='joining')return '【互助】正在去找 '+p.name+'，保留当前会合任务，未到达。';
    if(p.work==='nearby')return '【互助】已核对过与 '+p.name+' 近距离会合，接着核对对方需求。会合不代表已交付。';
    if(p.work==='blocked')return '【互助】与 '+p.name+' 会合受阻。先确认对方位置，换可达地点再约，不重派原动作。';
    return '【互助】'+p.name+'（'+(p.channel==='party'?'队内':'当面')+'自述，待核）'+tips[p.need]+ready+'。'
      +(p.defer?'暂缓自己的邀约。':'')+(p.offered?'已提议，勿重问；先做不打扰对方的准备。':'')
      +'短时互助无需登记目标。先征得同意再同行或交物，不动预留物资；无回应继续原计划。';
  }
}
