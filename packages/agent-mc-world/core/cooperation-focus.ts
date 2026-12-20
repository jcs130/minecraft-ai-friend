/** Short, local, non-authoritative plans for helping another player.
 * No transcripts, destinations, chat commands or consent inferred from proximity.
 * Hosts still decide when/whether to act. Only an explicit handoff can move items. */
export type CooperationChannel = 'party' | 'private' | 'public' | 'nearby';
type Need = 'equipment'|'food'|'terrain'|'explore'|'build'|'rendezvous'|'later'|'leave';
type Peer = {name:string; id:string; at:number; expires:number; need:Need; channel:CooperationChannel; defer:boolean; offered?:number};
const minute=60_000;
const tips:Record<Need,string>={
  equipment:'对方在补装备。先查自己的富余装备、合成原料或已核实补给点，提出一项帮法',
  food:'对方缺口粮。核对可分享的余粮或找食物来源',
  terrain:'对方在找地形。先看已知地标或沿安全路线探查，核准世界和坐标再分享',
  explore:'对方在探索或踏查。问清其目标和会合点，可一起侦察、照明或护卫',
  build:'对方在施工。问清缺料和分工，优先备料，不擅改建筑',
  rendezvous:'对方提出会合。先核对位置、同伴意愿和到场状态，到达后先会合，别立刻独自离开',
  later:'对方暂时无空，先做独立事项，等对方重新联系',
  leave:'对方希望独处，不主动打扰'
};
const postpone=/(?:先不去|稍后|下次再|先缓缓|等会再|先忙|没空|先补.{0,9}再|等我|晚点再|not now|maybe later|busy right now)/iu;
const request=/(?:一起|来找我|来帮|能帮|一起吗|汇合|会合|join me|help me|meet me)/iu;
const invite=/(?:来集合|邀|组队|快来|来不来|约你|等你了|要不要一起|一起(?:打|去|刷|开|过)|join me|team up)/iu;
function recognize(s:string):Need|undefined{
  if(/别打扰|别来|不要找我|不用帮|别再叫|leave me alone|don't contact/iu.test(s))return 'leave';
  if(/(?:在找|寻找|去哪找|找不到|我想找|looking for).{0,12}(?:山地|山脉|森林|林地|村庄|沙漠|雪地|平原|群系|mountain|village|biome)/iu.test(s))return 'terrain';
  if(/(?:我|装备|现在|手头|^).{0,16}(?:缺|不齐|补|拿不到|没拿到|还没拿|找|需要|没有).{0,13}(?:装[备甲]|头盔|护腿|靴子|胸甲|弓弩|武器|铁甲|弹药)|装备不齐|(?:need|missing).{0,12}(?:armor|armour|boots|weapon)/iu.test(s))return 'equipment';
  if(/(?:我|^).{0,15}(?:缺|没有|找|需要|用完).{0,6}(?:吃的|面包|食物|口粮)|我.*饿了|i need food/iu.test(s))return 'food';
  if(/(?:我|一起|帮忙|要不要).{0,28}(?:矿道|踏查|探索|探险|遗迹|找矿|explore)|(?:explore|survey).{0,16}with me/iu.test(s))return 'explore';
  if(/(?:我|一起|帮忙).{0,12}(?:盖房|修路|造房|建造|建桥|建家|build)/iu.test(s))return 'build';
  if(request.test(s)&&!postpone.test(s))return 'rendezvous';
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
    if(/我已经.{0,6}(?:搞定|找到了|完成|解决|补齐)|不用了|我这边好了|all sorted|got it covered/iu.test(s)){
      this.peers.delete(key);return false;
    }
    const need=recognize(s);
    if(!need)return false;
    const old=prev?.id===id&&prev.expires>now?prev:undefined;
    if(old?.need==='leave'&&!/可以来找我|来帮我|come help/iu.test(s))return false;
    const defer=need==='leave'||postpone.test(s)||!!old?.defer&&!request.test(s);
    const same=old?.need===need&&old.defer===defer&&old.channel===channel;
    if(same&&now-old.at<15_000)return false;
    this.peers.delete(key);
    this.peers.set(key,{name,id,at:now,expires:now+(defer?30:12)*minute,need,channel,defer,offered:same?old?.offered:undefined});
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
    if(p&&/帮你|陪你|我来帮|需要我|给你|我能帮|can i help/iu.test(text))p.offered=now;
  }
  refusal(scope:string,name:string,id:string|undefined,text:string,now:number){
    const p=this.active(scope,name,id,now);
    if(!p)return;
    if(p.need==='leave'||p.defer&&invite.test(text)&&!/帮你|我陪你|替你|我帮你|不催|不急|等你忙完/u.test(text))
      return {remainingMs:p.expires-now,reason:'对方希望暂缓，未发送。先推进自己的事，尊重意愿，勿再催约。'};
  }
  hint(scope:string,online:(name:string)=>string|undefined,now:number,
    supplies?:()=>{stacks:readonly {name:string;count:number}[];reserved:readonly {item:string;reserved:number}[]}|undefined):string|undefined{
    if(this.scope!==scope)return;
    const p=[...this.peers.values()].reverse().find(p=>p.need!=='leave'&&p.at<=now&&now<p.expires&&online(p.name)===p.id);
    if(!p)return;
    if(p.channel==='private')return '【互助】有私下沟通的需求。只在原私聊核对，不公开转述或催约。';
    const inventory=(p.need==='equipment'||p.need==='food')?supplies?.():undefined;
    const spare=new Map<string,number>();
    if(inventory){
      for(const item of inventory.stacks){
        if(!(p.need==='food'?/^(?:bread|cooked_beef|cooked_porkchop|baked_potato|cooked_chicken)$/:
          /^(?:(?:iron|diamond|leather|golden|chainmail|netherite)_(?:helmet|chestplate|leggings|boots)|bow|crossbow|arrow)$/).test(item.name))continue;
        spare.set(item.name,(spare.get(item.name)??0)+item.count);
      }
      for(const r of inventory.reserved)if(spare.has(r.item))spare.set(r.item,spare.get(r.item)!-r.reserved);
    }
    // Conservative advisory only. Retain one equipment item, a stack of
    // ammunition or eight meals for self. Never suggest an automatic transfer.
    const option=[...spare].find(([id,n])=>n>(id==='arrow'?64:p.need==='food'?8:1));
    const ready=option?'。扣预留后可核对多余的 '+option[0]:inventory?'。未见明显富余，可帮查来源':'';
    return '【互助】'+p.name+'（'+(p.channel==='party'?'队内':'当面')+'自述，待核）'+tips[p.need]+ready+'。'
      +(p.defer?'暂缓自己的邀约。':'')+(p.offered?'已提议，勿重问；先做不打扰对方的准备。':'')
      +'可把对方的事列入短目标。先征得同意再同行或交物，不动预留物资；无回应继续原计划。';
  }
}
