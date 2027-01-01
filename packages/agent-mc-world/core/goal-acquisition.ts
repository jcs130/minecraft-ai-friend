import type { GoalPlan, GoalProbeContext } from './goal-plan.ts';
import type { ProductionReport } from './goal-production.ts';
import { harvestRequirement, harvestScope } from './goal-harvest.ts';
import { measuredHarvest } from './goal-output.ts';
import { zhName, zhLegacyItemId } from './names.ts';

function inventoryAlias(label:string) {
  return label==='箭矢' ? 'arrow' : zhLegacyItemId(label);
}

/** A direct id or unique exact translation wins. Never use an alias to
 * break a tie between registered names or infer a category of items. */
export function resolveInventoryLabel(registry:Readonly<Record<string,unknown>>,labels:ReadonlyMap<string,string|null>,name:string) {
  if (Object.hasOwn(registry,name)) return name;
  if (labels.has(name)) return labels.get(name);
  const alias=inventoryAlias(name);
  return alias && Object.hasOwn(registry,alias) ? alias : undefined;
}

type Step = Pick<GoalPlan['steps'][number], 'do'|'verify'|'judgment'>;
interface DropReceipt {
  via:'drop';
  dimension:string;
  startedAt:number;
  observedAt:number;
  items:{item:string;before:number;after:number}[];
}

// An explicit acquisition AND a comparison of named inventory changes. Do
// not infer a bill from the overall goal, alternatives or a hunting survey.
function dropRequest(step:Step):string[]|undefined {
  if (!step.judgment || step.verify?.length) return;
  const action=step.do.normalize('NFKC').toLowerCase();
  const criterion=step.judgment.normalize('NFKC').toLowerCase().trim().replace(/[.。]$/u,'');
  if (!/(?:击杀|猎杀|打死|狩猎|击败).{0,35}(?:获取|收集|拿到|拾取|获得|带回)|\b(?:kill|hunt|defeat)\b.{0,45}\b(?:collect|get|obtain|gather|pick up)\b/u.test(action)
    || /选做|如果|是否|能否|不要求|无需|尝试|可以不|可选|或|任一|任选|\b(?:or|optional|whether|try|if)\b/u.test(action+' '+criterion)) return;
  const list=/^(?:核对|核实|确认|检查|记录|报告)(?:当前|实际)?(?:背包|随身|库存)(?:里|中)?(?:的)?\s*(.{1,130}?)\s*(?:的)?(?:数量变化|前后数量|增减|净增)$/u.exec(criterion)?.[1]
    ?? /^(?:check|verify|report|confirm) (?:the )?inventory (?:changes?|deltas?) (?:of|for) (.{1,130})$/u.exec(criterion)?.[1];
  if (!list) return;
  const names=list.split(/\s*(?:、|,|与|和|及|\band\b)\s*/u).map(v=>v.trim().replace(/^minecraft:/u,''));
  const hasName=(s:string)=>/^[\u3400-\u9fff]{1,20}$/u.test(s) ? action.includes(s)
    : /^[a-z][a-z0-9_]{1,63}$/u.test(s) && action.split(/[^a-z0-9_]/u).includes(s);
  if (names.length<=4 && new Set(names).size===names.length && names.every(hasName)) return names;
}


// Revalidate on restore and projection. Keep a short, measured historical
// observation, never an asserted kill, a live inventory or an attribution.
function validDrop(step:Step,proof:DropReceipt|undefined):proof is DropReceipt {
  if (!proof || proof.via!=='drop' || !Number.isSafeInteger(proof.startedAt) || !Number.isSafeInteger(proof.observedAt)
      || proof.startedAt<0 || proof.observedAt<proof.startedAt || typeof proof.dimension!=='string' || !proof.dimension
      || !Array.isArray(proof.items)) return false;
  const names=dropRequest(step);
  return !!names && proof.items.length===names.length && new Set(proof.items.map(x=>x?.item)).size===names.length
    && proof.items.every((x,i)=>!!x && typeof x.item==='string' && /^[a-z][a-z0-9_]{1,63}$/u.test(x.item)
      && (x.item===names[i] || zhName(x.item)===names[i] || inventoryAlias(names[i]!)===x.item)
      && Number.isSafeInteger(x.before) && Number.isSafeInteger(x.after) && x.before>=0 && x.after>x.before);
}

function dropUnconfirmed(note:string):boolean {
  const last=note.split(/(?:后来|之后|随后|最终|现已|finally|subsequently)/iu).at(-1)!;
  return /待核(?:对|实|验)?|待确认|暂未核|尚未核|未确认|未核实|未核对|未拾取|未入包|未增加|未增|未见.{0,6}变化|没有变化|无变化|没有增加|\b(?:unconfirmed|unverified|pending|not collected|no change)\b/iu.test(last);
}

/** Pickup packets may follow the attack terminal. Permit one short live
 * comparison only for the last step with no intervening report, pending
 * transfer, open window, displacement or unconfirmed player inventory. */
function observeDrop(step:Step, names:readonly string[], labels:ReadonlyMap<string,string|null>,
    ctx:GoalProbeContext,since:number,now:number):DropReceipt|undefined {
  const registry=ctx.inventoryRegistry;
  if (!registry || !ctx.productionReports || !Number.isFinite(since) || !Number.isFinite(now) || !ctx.dimension) return;
  const ids:string[]=[];
  for (const name of names) {
    const id=resolveInventoryLabel(registry,labels,name);
    if (!id || ids.includes(id)) return;
    ids.push(id);
  }
  let report:ProductionReport|undefined;
  for(const r of ctx.productionReports()) if(!report || r.at>=report.at) report=r;
  const stepResult=report?.steps?.at(-1);
  const e=stepResult?.observedEffect;
  if (!report || !(report.at>=since && report.at<=now) || stepResult?.skill!=='attack' || stepResult.outcome!=='ok'
      || e?.schema!=='agent-mc-observed-effect/v1' || e.skill!=='attack' || e.dimension!==ctx.dimension
      || !e.before.inventory || !e.after.inventory || e.before.window!==null || e.after.window!==null) return;
  const start=Date.parse(e.before.at),end=Date.parse(e.after.at);
  if (!(start>=since && end>=start && end<=report.at)) return;
  const compare=(at:number,count:(id:string)=>number)=>{
    const result:DropReceipt={via:'drop',dimension:e.dimension,startedAt:start,observedAt:at,
      items:ids.map(item=>({item,before:e.before.inventory![item]??0,after:count(item)}))};
    return validDrop(step,result) ? result : undefined;
  };
  const immediate=e.changed.inventory===true && compare(end,id=>e.after.inventory![id]??0);
  if (immediate) return immediate;
  if (ctx.mayReadLatePickup?.()!==true || !(ctx.observedAt>=end && ctx.observedAt<=now && ctx.observedAt-end<=5000)
      || ctx.inventoryInFlight || ctx.inventoryReady?.()!==true || ctx.cursorClear?.()!==true
      || ctx.world.inventoryReady?.()===false || !e.after.position) return;
  if (e.after.position.length!==3 || !e.after.position.every(Number.isFinite)) return;
  const at=ctx.position();
  if (!(Math.hypot(...e.after.position.map((p,i)=>p-at[i]!))<=4)) return;
  const held=ctx.world.inventory();
  return compare(ctx.observedAt,id=>held.get(id)??0);
}

type Source = {via:'item'; item:string; count:number} | {via:'block';block:string;at:[number,number,number]};
export type AcquisitionReceipt = DropReceipt | NonNullable<ReturnType<typeof measuredHarvest>> | (Source & { dimension:string; observedAt:number });
type Request = NonNullable<ReturnType<typeof harvestRequirement>> | {via:'drop';names:string[]} | {via:'source';item:string;block:string}
  | {via:'minimum';item:string;required:number};

/** One standalone personal floor, shared by the reservation, current
 * read and receipt paths. Do not derive it from a goal title, arithmetic
 * in a report, a container total, or a choice between two alternatives. */
export function inventoryMinimum(judgment:string|null) {
  if (!judgment || typeof judgment !== 'string') return;
  const text=judgment.normalize('NFKC').trim().toLowerCase();
  const prefix=/^(?:(?:自己(?:的)?|我的)?(?:随身|身上|背包[里中内]?)|mc_bag(?:\s*中)?|(?:my )?inventory\b)\s*(?:实测\s*)?(?:(?:现有|已有|持有|出现了?|实收|有)\s*|(?:has|contains)\s+)?/u.exec(text);
  const body=prefix ? text.slice(prefix[0].length) : text;
  const match=/^(?:minecraft:)?([a-z][a-z0-9_]{1,63}|[\u3400-\u9fff]{1,20}?)\s*(?:的?数量|总数|实收数?)?\s*(?:且\s*)?(?:达到|至少|>=|≥|不少于|at least)\s*([1-9]\d{0,5})\s*(?:根|个|块|件|枚|份|张|颗|支|条|只|本)?[.。]?$/u.exec(body);
  if (!match) return;
  const label=match[1]!;
  if (/^(?:空位|空格|剩余空[格位]|可用空[格位]|曾有|曾经|没有|不含|是否|上次|同伴|队友|他人|箱中|仓库|历史|累计|估算|总共|共有|至少|不需要|无需)|.[或与及和且]./u.test(label)) return;
  return {label,required:Number(match[2]),personal:!!prefix};
}

/** Possession OR the observed position of one block. Do not equate one
 * with the other, and never infer a conversion, recipe or mining yield. */
export function acquisitionRequest(step:Step):Request|undefined {
  if (!step.judgment || step.verify?.length) return;
  const harvest=harvestRequirement(step);
  if (harvest) return harvest;
  const floor=inventoryMinimum(step.judgment);
  if (floor?.personal) return {via:'minimum',item:floor.label,required:floor.required};
  const check=step.judgment.normalize('NFKC').trim().toLowerCase().replace(/[.。]$/u,'');
  const pair=/^(?:背包(?:中|里)?(?:出现|已有|有)|随身(?:已有|有))\s*(?:minecraft:)?([a-z][a-z0-9_]{1,63}|[\u3400-\u9fff]{1,20}?)\s*,?\s*或者?\s*(?:确认|定位|找到|记录|核实)\s*(?:minecraft:)?([a-z][a-z0-9_]{1,63}|[\u3400-\u9fff]{1,20}?)(?:的)?(?:位置|坐标)$/u.exec(check)
    ?? /^(?:have |hold )?(?:minecraft:)?([a-z][a-z0-9_]{1,63}) in (?:the )?inventory or (?:locate|confirm|record) (?:the (?:position|coordinates) of )?(?:minecraft:)?([a-z][a-z0-9_]{1,63})(?: (?:coordinates|location))?$/u.exec(check);
  if (pair && !/是否|不要|无需|或.*或|足够|任意|其他|至少/u.test(check)) return {via:'source',item:pair[1]!,block:pair[2]!};
  const names=dropRequest(step);
  if (names) return {via:'drop',names};
}

export function acquisitionSummary(r:AcquisitionReceipt):string {
  if (r.via==='harvest') return '收割回执实测 '+r.item+' 入包净增 '+r.count;
  if (r.via==='item') return '实测随身 '+r.item+' ×'+r.count;
  if (r.via==='block') return '现场可见 '+r.block+' ['+r.at.join(',')+']';
  return '行动前后实测入包 '+r.items.map(s=>s.item+' '+s.before+'→'+s.after).join('、')+'（仅证明净增）';
}

export function acquisitionValid(step:Step,note:string,r?:AcquisitionReceipt):boolean {
  const req=acquisitionRequest(step);
  if (!req) return r===undefined;
  if (!r || !Number.isSafeInteger(r.observedAt) || r.observedAt<0 || typeof r.dimension!=='string' || !r.dimension) return false;
  const named=(id:string,name:string)=>typeof id==='string' && /^[a-z][a-z0-9_]{1,63}$/u.test(id)
    && (name===id || zhName(id)===name || inventoryAlias(name)===id);
  if (req.via==='harvest') {
    if (r.via!=='harvest' || r.item!==req.item || !Number.isSafeInteger(r.count) || r.count<req.required
        || !Number.isSafeInteger(r.startedAt) || r.startedAt<0 || r.startedAt>r.observedAt)return false;
  } else if (req.via==='drop') {
    if (r.via!=='drop' || !validDrop(step,r)) return false;
  } else if (r.via==='item') {
    if (!named(r.item,req.item) || !Number.isSafeInteger(r.count) || r.count < (req.via==='minimum' ? req.required : 1)) return false;
  } else if (req.via!=='source' || r.via!=='block' || !named(r.block,req.block) || !Array.isArray(r.at) || r.at.length!==3 || !r.at.every(Number.isSafeInteger)) return false;
  return note===acquisitionSummary(r);
}

export function readAcquisition(step:Step,request:Request,note:string,ctx:GoalProbeContext,
    since:number,now:number,labels:(registry:Readonly<Record<string,unknown>>)=>ReadonlyMap<string,string|null>,
    target?:string|null):AcquisitionReceipt|undefined {
  const {inventoryRegistry:items,blockRegistry:blocks,observedAt,dimension}=ctx;
  if (!dimension || !(observedAt>=since && observedAt<=now)) return;
  if (request.via==='harvest') {
    if(!ctx.productionReports)return;
    const sample=measuredHarvest(harvestScope(target,step)??request,ctx.productionReports(),since,now,dimension);
    return sample && sample.item===request.item && sample.count>=request.required ? sample : undefined;
  }
  if (request.via==='drop') {
    if (!items) return;
    return observeDrop(step,request.names,labels(items),ctx,since,now);
  }
  const item=items && resolveInventoryLabel(items,labels(items),request.item);
  if (item && !ctx.inventoryInFlight && ctx.cursorClear?.()===true && ctx.inventoryReady?.()===true
      && ctx.world.inventoryReady?.()!==false) {
    const count=ctx.world.inventory().get(item);
    if (count && count >= (request.via==='minimum' ? request.required : 1) && Number.isSafeInteger(count))
      return {via:'item',item,count,dimension,observedAt};
  }
  if (request.via==='minimum') return;
  const block=blocks && resolveInventoryLabel(blocks,labels(blocks),request.block);
  if (!block || !ctx.visibleCell) return;
  const positions=Array.from(note.normalize('NFKC').matchAll(/(?:\[|\()\s*([+-]?\d{1,8})\s*,\s*([+-]?\d{1,5})\s*,\s*([+-]?\d{1,8})\s*(?:\]|\))/gu));
  if (positions.length!==1) return;
  const at=positions[0]!.slice(1).map(Number) as [number,number,number];
  if (!ctx.visibleCell(...at) || ctx.world.cell(...at)?.state.split('[')[0]!==block) return;
  return {via:'block',block,at,dimension,observedAt};
}

export function acquisitionPending(step:Step,note:string):boolean {
  // Keep an unsupported/pending result out of progress even for less
  // structured stock milestones. A completed observation of absence is valid.
  if (!step.judgment || /是否|尝试|调查|可选|无变化也|\b(?:optional|whether|survey)\b/iu.test(step.judgment)) return false;
  if (harvestRequirement(step)) {
    const claim=note.normalize('NFKC');
    return dropUnconfirmed(claim) || /(?:未|没)(?:有|能)?(?:收割|采收|成熟|收获)|\b(?:not harvested|unripe)\b/iu.test(claim);
  }
  return /(?:背包|入包|库存|随身|inventory|stock)/iu.test(step.judgment)
    && /(?:数量变化|前后数量|增减|净增|变化|changes?|deltas?)/iu.test(step.judgment)
    && /获取|取得|拿到|收集|采集|拾取|获得|带回|\b(?:obtain|acquire|collect|get|gather|pick up)\b/iu.test(step.do)
    && dropUnconfirmed(note.normalize('NFKC').split(/[。;!]/u).filter(c=>c.trim()).at(-1)??'');
}
