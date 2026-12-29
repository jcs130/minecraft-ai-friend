import type {MinecraftGoal} from './goal-board.ts';
import {confirmsDelivery, goalPlanSummary, judgmentNeedsReview} from './goal-plan.ts';
import {zhName} from './names.ts';

const lexicons = new WeakMap<object, Map<string,string|null>>();

/** Index exact translations once per registry. Ambiguous labels are never usable. */
export function stockLabels(registry:Readonly<Record<string,unknown>>) {
  let ids = lexicons.get(registry);
  if (ids) return ids;
  ids = new Map();
  for (const id of Object.keys(registry)) {
    if (!/^[a-z0-9_]{2,64}$/u.test(id)) continue;
    const label = zhName(id);
    if (!/^[\u3400-\u9fff]{1,20}$/u.test(label)) continue;
    ids.set(label, ids.has(label) ? null : id);
  }
  lexicons.set(registry, ids);
  return ids;
}

export type Delivery = { item:string; required:number };

/** Only an explicit quantified collect-then-deliver target, never a title,
 * observation, shortage, chat quote or proximity to the recipient. */
export function deliveryTarget(text:string|null|undefined, registry?:Readonly<Record<string,unknown>>):Delivery|undefined {
  if(!registry||!text)return;
  const hit=/^(?:凑足|凑齐|备齐|集齐|备足|攒够|收集)\s*([1-9]\d{0,5})\s*(?:根|个|块|件|枚|份|张|颗|支|条|只|本)\s*(?:minecraft:)?([a-z][a-z0-9_]{1,63}|[\u3400-\u9fff]{1,20}?)\s*(?:后|再|并|，)\s*(.{1,64})$/u.exec(text?.trim()??'');
  if(!hit || !/交付|交接|交给|递交|移交/iu.test(hit[3]!) || /(?:无需|不必|不用|是否|能否|取消|暂不|不再|不交|失败|拒绝|箱|仓库|若|如果|[?？])/u.test(hit[3]!)) return;
  const label=hit[2]!;
  const item=/^[a-z][a-z0-9_]{1,63}$/u.test(label)&&Object.hasOwn(registry,label)?label:stockLabels(registry).get(label);
  if(item && /^[a-z][a-z0-9_]{1,63}$/u.test(item)) return {item,required:Number(hit[1])};
}

export function outstandingDelivery(goal:MinecraftGoal,registry?:Readonly<Record<string,unknown>>):Delivery|undefined {
  if(goal.blueprint)return;
  const line=goal.delivery??deliveryTarget(goal.target,registry);
  if(!line)return;
  const matches=goal.plan.steps.some(step=>{
    if(step.state!=='judged'||!step.evidence||!('note' in step.evidence)||
        !/交付|交接|交给|移交|递交|签收|hand over|deliver/iu.test(step.do+' '+(step.judgment??'')))return false;
    const note=step.evidence.note;
    if(!confirmsDelivery(note))return false;
    // Do not let a separate count from the inventory or a different item
    // prove the handoff. Only a judged receipt can release this floor.
    const qty=/(?<![\d.])([1-9]\d{0,5})\s*(?:根|个|块|件|枚|份|张|颗|支|条|只|本)?\s*(?:minecraft:)?([a-z][a-z0-9_]{1,63}|[\u3400-\u9fff]{1,20})/gu;
    return note.split(/[，,。;；!！\n]/u).some(part=>{
      if(!confirmsDelivery(part)||/仍缺|少了|并非|并未|还差|只收到|没有|未收到|尚未|背包|箱里|仓库/u.test(part))return false;
      const clause=part.replace(/(?:已(?:经)?(?:确认)?(?:收到|签收|接收|收货|交接|交付)|确认(?:收到|签收|收货|接收)|交付完成|交接完成|交接成功)(?:了)?$/u,'');
      return [...clause.matchAll(qty)].some(m=>Number(m[1])===line.required
        && (m[2]===line.item||m[2]===zhName(line.item)));
    });
  });
  if(!matches)return line;
}

/** Old plans can have a measured stock check followed by a separate handoff,
 * without a formal delivery target. Protect what is still carried. This is
 * never a procurement request, an amount owed or proof of a delivery. */
export function pendingHandoffStock(goal:MinecraftGoal,registry:Readonly<Record<string,unknown>>):Delivery[] {
  if(goal.status==='paused'||goal.blueprint||goal.delivery||!goal.plan?.steps)return [];
  const measured=new Map<string,number>();
  const holds=new Map<string,number>();
  for(const [index,step] of goal.plan.steps.entries()){
    // An outstanding threshold can revert to pending on recheck or on
    // reconnect. Reserve just the carried share, never infer possession.
    // An invalidated completed check still needs its original evidence.
    if ((step.state==='pending' && step.verify?.length) ||
        (step.state==='verified'&&!step.blocker&&step.evidence&&'verdict' in step.evidence&&step.evidence.verdict==='ok')) {
      for(const v of step.verify??[]){
        if(v.source!=='inventory'||v.count.op==='<='||!Number.isSafeInteger(v.count.n)||v.count.n<=0)continue;
        const id=v.item.replace(/^minecraft:/u,'');
        if(/^[a-z][a-z0-9_]{1,63}$/u.test(id)&&Object.hasOwn(registry,id))measured.set(id,v.count.n);
      }
      continue;
    }
    if(!measured.size||step.verify?.length||!(step.state==='pending'||judgmentNeedsReview(step,index)))continue;
    const action=step.do.trim();
    if(!action||/取消|放弃|拒绝|无需|不必|不用|不要|不再|不交|暂不|(?:能|是)否|如果|若|备选|改为|箱|仓库|[?？]|\b(?:cancel|not|skip|instead|if|without|storage)\b/iu.test(action))continue;
    for(const [item,required] of measured){
      const label=zhName(item);
      // Keep the item adjacent to the handoff verb. Do not classify
      // other inventory checks, names inside longer items or titles.
      const zh=stockLabels(registry).get(label)===item ? '|'+label : '';
      const noun='(?:(?:minecraft:)?'+item+'(?![a-z0-9_])'+zh+')';
      if(new RegExp('(?:^|确认|当面|等待|安排|完成|进行|准备|把|将|[\\s，,：:])'+noun+'\\s*(?:的)?(?:当面)?(?:交接|交付|移交|交给|递交|签收)|(?:交接|交付|移交|交给|递交|签收|\\bdeliver\\s+|\\bhand\\s+over\\s+)\\s*'+noun+'(?=$|给|并|后|[\\s，。,:;；])','iu').test(action))holds.set(item,required);
    }
  }
  return [...holds].map(([item,required])=>({item,required}));
}

/** A final, in-person transfer can be unready even at 100% stock.
 * Use a positive plan condition and the current player list only for
 * choosing the next activity. Never infer "offline", completion, identity
 * or permission to hand goods to a name. No writes to the board. */
export function pendingRecipientHold(goal:MinecraftGoal, registry:Readonly<Record<string,unknown>>,
  stacks:readonly {name:string;count:number}[], listed:Readonly<Record<string,unknown>>,
  visible:readonly {kind:string;visible?:boolean;name?:string}[]) {
  if (goal.blueprint || goal.evidenceScope || goal.recheckHold || !goal.plan?.steps?.length ||
      (goal.status && goal.status!=='active')) return;
  const {next,total,completed}=goalPlanSummary(goal.plan);
  if (!next || next.blocker || next.state!=='pending' || total!==completed+1 || next.verify?.length) return;
  const match=/^(?:与|和|等|等待)\s*([a-zA-Z0-9_]{3,16})\s*(?:上线|到场)(?:后)?(?:确认)?(?:并|再|，)?(?:当面)?(?:交付|递交|移交)\s*[a-zA-Z0-9_:\u3400-\u9fff]+[。.]?$/u.exec(next.do.trim());
  if (!match || /原地|等在|留在|守在|不要离开|不许离开|别走|别离开|stay here|wait here/iu.test(goal.text)) return;
  const account=match[1].toLowerCase();
  if (Object.keys(listed).some(name=>name.toLowerCase()===account) ||
      visible.some(e=>e.kind==='player' && e.visible && e.name?.toLowerCase()===account)) return;
  const supply=outstandingDelivery(goal,registry);
  const lines=supply?[supply]:pendingHandoffStock(goal,registry);
  if (lines.length!==1) return;
  const {item,required}=lines[0];
  const carried=stacks.reduce((n,s)=>n+(s.name===item?s.count:0),0);
  if (!Number.isSafeInteger(carried) || carried<required) return;
  return '随身已备齐，未见约定收件人。保留物资，等对方出现再确认交接，勿结单。';
}
