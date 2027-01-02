import {deliveryTarget, outstandingDelivery, pendingHandoffStock, stockLabels} from './goal-delivery.ts';
import {resolveInventoryLabel} from './goal-acquisition.ts';
import {materialOutput, naturalSearchLabel} from './goal-output.ts';
import type { PathProbe } from './path-proof.ts';
import type { PositionXYZ } from './blueprint.ts';
import {zhName} from './names.ts';
import {isNaturalLogName} from './navigation-stewardship.ts';

/** Recognize an explicit missing item only. Never turn a narrative into a
 * bill of materials, inferred quantity, automatic resume or completion. */
export function namedPauseShortage(reason:string, registry:Readonly<Record<string,unknown>>): string|undefined {
  const match=/(?:^|[^不无没])(?:还缺|缺少|缺|还差|missing\s+|out of\s+)\s*(?:minecraft:)?([a-z_]{2,64}|[\u4e00-\u9fff]{2,15})(?=$|[\s，,。.;；、!！])/iu.exec(reason);
  if(!match)return;
  const label=match[1]!.toLowerCase().replace(/材料$/u,'');
  if(!label)return;
  if(Object.hasOwn(registry,label))return label;
  if((label==='红石'||label==='红石粉')&&Object.hasOwn(registry,'redstone'))return 'redstone';
  const ids=Object.keys(registry).filter(id=>zhName(id)===label);
  return ids.length===1?ids[0]:undefined;
}
import { alternateBlockId, goalInventory, validStockLimit, personalCountHint, pickupThreshold, goalPlanSummary, judgmentNeedsReview, goalRegionIssue, isPendingStepWithMetDependencies, isStepReady, type GoalProbeContext } from './goal-plan.ts';
import type { MinecraftGoal } from './goal-board.ts';
import type { WorldSnapshot } from './terrain.ts';
import { CHEST_BLOCKS, deduplicateDoubleChests, type ChestRecord } from './chests.ts';

export interface MaterialStockSample { item:string; count:number; source:string; checkedAt:number; at?:[number,number,number] }
/** A location to verify, never authorization, a withdrawal, or credit against the bill. */
export interface GoalChestLead {
  at:[number,number,number]; seenCount:number; checkedAt:number;
  stale:boolean; ownership:'self'|'unverified';
  lastDeposit?:{at:number;count:number};
  anotherDeposit?:{at:[number,number,number];count:number};
}
export interface GoalMaterialRow {
  qualified?: true;
  item:string; slots:number[]; required:number; carried:number; reserved:number;
  stored:number; retrieve:number; missing:number; sources:MaterialStockSample[];
  lead?:GoalChestLead;
  recipeChange?:RecipeStockChange;
  /** Display only, never counted as available stock. */
  depositReview?:string;
}
export interface RecipeStockChange {
  taskId:number; before:number; after:number; product:string; produced:number;
}
type Receipt = Pick<import('./executor.ts').TaskReport, 'steps'|'taskId'> & { at:number; kind:string };

/** A stock level before a confirmed recipe isn't stock on hand. Show both
 * measurements when an intermediate check would otherwise send the owner
 * back for materials. Do not infer a recipe from names, credit a delivery,
 * mutate a reservation or convert a live predicate to a historical one. */
export function recipeStockChange(
  goals:readonly MinecraftGoal[], item:string, required:number, carried:number,
  reports:ReadonlyMap<number,Receipt>, dimension:string, now:number,
  registry:Readonly<Record<string,unknown>>,
):RecipeStockChange|undefined {
  if (!reports?.size || !dimension || !Number.isSafeInteger(carried) || carried<0 || carried>=required) return;
  const owners=goals.filter(g=>g.status!=='paused' && g.plan?.steps.some(s=>s.verify?.some(
    p=>p.source==='inventory' && p.item.replace(/^minecraft:/u,'')===item)));
  if (owners.length!==1) return;
  const g=owners[0]!;
  if ((g.status && g.status!=='active') || g.target || g.blueprint || g.projectId || g.siteId || g.structureId || g.evidenceScope ||
      g.recheckHold || g.materialHold || g.delivery || g.progress ||
      goals.some(o=>outstandingDelivery(o,registry)?.item===item || pendingHandoffStock(o,registry).some(d=>d.item===item))) return;
  const next=goalPlanSummary(g.plan).next;
  if (!next || next.blocker || next.verify?.length!==1 || next.state!=='pending' ||
      next===g.plan.steps.at(-1) || g.plan.steps.some(s=>s.dependsOn?.length ||
        s.state==='pending' && /交付|交接|递交|送给|交给|移交|签收|留存|保留|hand (?:over|off)|deliver|reserve/iu.test(s.do+' '+(s.judgment??'')))) return;
  const p=next.verify[0]!;
  if (p.source!=='inventory' || p.item.replace(/^minecraft:/u,'')!==item ||
      p.count.op!=='>=' || p.count.n!==required) return;
  const since=Math.max(g.at,g.revisionStartedAt??0,g.resumedAt??0,g.recoveredAt??0,now-15*60_000);
  // The execution-scoped terminal cache is capped at 64. Newer changes,
  // including a stow or loss bringing us back to the same number, win.
  for (const [taskId,r] of [...reports].reverse()) {
    if (r.at<since) return;
    const steps=r.steps??[];
    for (let k=steps.length-1;k>=0;k--) {
      const s=steps[k]!, e=s.observedEffect;
      if (!e) continue;
      if (e.dimension!==dimension) return;
      const a=e.before.inventory, b=e.after.inventory;
      if (!a || !b) return;
      const before=a[item]??0, after=b[item]??0;
      if (before===after) {
        if (after!==carried) return;
        continue;
      }
      const d=s.decision, product=d?.producedItem;
      if (r.taskId!==taskId || !(r.at<=now) || !['done','partial','blocked'].includes(r.kind) ||
          !Number.isSafeInteger(taskId) || !(taskId>0) || !Number.isSafeInteger(before) || before<required || after!==carried ||
          !['ok','partial'].includes(s.outcome) || s.skill!=='craft' || e.skill!==s.skill ||
          e.schema!=='agent-mc-observed-effect/v1' || e.changed.inventory!==true ||
          !d || d.interruptedStock || !['completed','partial'].includes(d.status) || d.unit!=='items' ||
          !product || product===item || !Object.hasOwn(registry,product) ||
          !Number.isSafeInteger(d.completed) || !d.completed || d.completed<1 ||
          (b[product]??0)-(a[product]??0)!==d.completed) return;
      const start=Date.parse(e.before.at), end=Date.parse(e.after.at);
      if (!(since<=start && start<=end && end<=r.at)) return;
      return {taskId,before,after,product,produced:d.completed};
    }
  }
}

export function recipeStockText(change:RecipeStockChange) {
  return '#'+change.taskId+' 合成 '+change.product+'×'+change.produced+' 时随身 '+change.before+'→'+change.after+
    '。留存才需补足。若只需曾备齐，核实后用 revise 改为 judgment，勿重复采。';
}

type Bill = (key:string) => readonly {item:string; need:number}[] | undefined;

/** Only a literal inventory threshold can be checked this way. A storage
 * sample or an account of another action cannot prove a carried count. */
export function carriedCriterion(judgment:string|null) {
  const floor=personalCountHint(judgment);
  return floor && /^[a-z][a-z0-9_]+$/u.test(floor.label) ? {item:floor.label,required:floor.required} : null;
}

/** Resolve only against the current client's registry. No approximate
 * matches, groups or container quantities may satisfy a collection step. */
export function pickupRequirement(step: MinecraftGoal['plan']['steps'][number], registry?:Readonly<Record<string,unknown>>) {
  if (!registry || step.verify?.length) return;
  const target=pickupThreshold(step);
  if (!target) return;
  const item=exactOutputItem(target.label,registry);
  if(item) return {item,required:target.required};
}

// Resolve the whole label once. Neither an ambiguous translation nor a
// missing registry item is a zero count.
function exactOutputItem(name:string, registry:Readonly<Record<string,unknown>>, labels = stockLabels(registry)) {
  return resolveInventoryLabel(registry,labels,name);
}

/** A positive bag count is necessary but not sufficient for 'acquire/craft X
 * and check inventory'. Only match a single material in the local registry. */
export function inventoryOutput(step: MinecraftGoal['plan']['steps'][number], registry?:Readonly<Record<string,unknown>>) {
  if (!registry || step.verify?.length) return;
  const output=materialOutput(step);
  if (!output) return;
  const item=exactOutputItem(output.label,registry);
  if (item) return {action:output.action,item};
}

/** Bind only explicit sightings tied to a single, positive material check.
 * A general survey, a choice of materials, or a stock check alone is free-form. */
export function naturalSightingTarget(plan: MinecraftGoal['plan'], index: number): string | undefined {
  const step = plan.steps[index], next = plan.steps[index + 1];
  if (step?.state !== 'pending' || !step.judgment || step.verify?.length || !next) return;
  let id: string;
  if (next.verify?.length) {
    const check=next.verify[0];
    if (next.verify.length !== 1 || check?.source !== 'inventory' || check.count.op === '<=' || check.count.n < 1) return;
    id=check.item.replace(/^minecraft:/, '');
  } else {
    const output=materialOutput(next);
    if (output?.action !== 'acquire') return;
    id=output.label;
  }
  if (!isNaturalLogName(id)) return;
  const species=naturalSearchLabel(step);
  if (species) return zhName(id) === species + '原木' ? id : undefined;
  const rule = step.judgment.normalize('NFKC').trim().toLowerCase();
  if (!/天然|自然生成|\bnatural(?:ly)?\b/u.test(rule) || /或|是否|能否|若|无需|不要求|任选|\b(?:or|if|whether)\b/u.test(rule)) return;
  // Match the stated target exactly (oak and dark oak are different).
  const target = /^(?:亲眼|现场|实际)?(?:看到|见到|看见|发现|目击|找到|定位)(?:了)?(?:可(?:采集|砍伐)的?)?(?:天然(?:生成的?)?|自然生成的?)?(?:的)?\s*(?:minecraft:)?([\u3400-\u9fff]{1,20}?)(?=并|[,。;、\s]|$)/u.exec(rule)?.[1];
  const display = zhName(id);
  if (target && (target === display || target === display.replace(/原木$/u, '树干'))) return id;
  if (/^(?:亲眼|现场|实际)?(?:看到|见到|看见|发现|目击|找到|定位)|^(?:see|spot|find|locate)\b/u.test(rule)
    && rule.split(/[^a-z0-9_]+/u).includes(id)) return id;
}

/** A collection-then-handoff instruction reserves a floor only while
 * pending. It is not an inventory check at handoff time: after delivery the
 * items should already be gone. Require both halves and an exact name. */
function handoffFloor(step:MinecraftGoal['plan']['steps'][number], registry?:Readonly<Record<string,unknown>>) {
  if (!registry || !step.judgment || !/交付|交接|签收/u.test(step.judgment)) return;
  const line=deliveryTarget(step.do,registry);
  if(line&&(step.judgment.includes(line.item)||step.judgment.includes(zhName(line.item))))return line;
}

/** The bill is a projection. It never edits goals or confuses a storage sample with receipt of a delivery. */
export function goalRequirements(goals: readonly MinecraftGoal[], known:(id:string)=>boolean, bill:Bill, activeProjects:readonly string[] = [],
  remaining:readonly {item:string; need:number}[] = [], registry?:Readonly<Record<string,unknown>>,
  projection:'supply'|'reserve'|'handoff'='supply') {
  const needs = new Map<string,{slots:number[]; floor:number; planned:number}>();
  const projects = new Set<string>();
  function add(item:string, n:number, project:boolean, slot?:number) {
    item = item.replace(/^minecraft:/u,'');
    if (!Number.isSafeInteger(n) || n <= 0 || !known(item)) return;
    const line = needs.get(item) ?? {slots:[],floor:0,planned:0};
    if (slot !== undefined && !line.slots.includes(slot)) line.slots.push(slot);
    if (project) line.planned += n;
    else line.floor = Math.max(line.floor,n);
    needs.set(item,line);
  }
  for (const g of goals) {
    if (g.status === 'paused') continue;
    const pending = g.plan?.steps?.filter((s,i)=>s.state === 'pending' || judgmentNeedsReview(s,i)) ?? [];
    // An intermediate route is not the delivery. Only a matching handover,
    // pause/removal or explicit rescope releases the committed quantity.
    const delivery = outstandingDelivery(g,registry);
    if (delivery) add(delivery.item,delivery.required,false,g.slot);
    else if (projection!=='supply' && registry) {
      for (const hold of pendingHandoffStock(g,registry)) add(hold.item,hold.required,false,g.slot);
    }
    // Ingredients held for a build can be spent on the build itself.
    // Only a pending delivery is a restriction on converting the item.
    if (projection==='handoff' || !pending.length) continue;
    const include=(item:string,n:number,project=false)=>add(item,n,project,g.slot);
    // Older procurement goals can have a literal design key but no binding. Resolve
    // only one exact local design, never a substring, nickname or another world's plan.
    let key = g.blueprint || (g.kind === 'build' && g.target) || undefined;
    if (!key && /(?:备料|筹料|收集材料|stockpile|gather supplies)/iu.test(g.text) && /蓝图|blueprint/iu.test(g.text)) {
      const keys = [...new Set(g.text.match(/[A-Za-z][A-Za-z0-9_.-]*/gu))].filter(k=>bill(k) !== undefined);
      if (keys.length === 1) key = keys[0];
    }
    const lines = key ? bill(key) : undefined;
    // A supply hold cannot itself release the materials needed to unblock a build.
    // Pausing or dropping the project explicitly does release them.
    if (g.status==='blocked' && !lines && g.blockerKind !== 'material_shortage') continue;
    if (key && lines && !projects.has(key)) {
      projects.add(key);
      for (const line of lines) include(line.item,line.need,true);
    }
    const gathering = /^(?:gather|collect|supply|采集|收集|备料)$/iu.test(g.kind ?? '');
    if (gathering && g.target && g.progress?.total) include(g.target,g.progress.total);
    for (const step of pending) {
      for (const p of step.verify ?? []) {
        if (p.source === 'inventory' && p.count.op !== '<=') include(p.item,p.count.n);
      }
      // Narrow migration for old unstructured goals. Never parse narrative, coordinates,
      // previous stock, or arbitrary numbers as requirements.
      if (lines || step.verify?.length || !step.judgment) continue;
      const m = (gathering ? carriedCriterion(step.judgment) : null) ?? pickupRequirement(step,registry) ?? handoffFloor(step,registry);
      if (m) include(m.item,m.required);
      else {
        // Protect the last acquired item until the explicit inventory check.
        // A crafted output belongs to the recipe, not a shopping list.
        const output=inventoryOutput(step,registry);
        if (output?.action==='acquire') include(output.item,1);
      }
    }
  }
  // A current application may select a design before the persona creates or
  // revises a goal. Count that project once, never infer a slot or modify a goal.
  if (projection==='handoff') return [...needs].map(([item,n])=>({item,slots:n.slots,required:n.floor}));
  for (const key of activeProjects) {
    if (!key || projects.has(key)) continue;
    projects.add(key);
    for (const line of bill(key) ?? []) add(line.item,line.need,true);
  }
  // A pack may contribute server-confirmed outstanding items. These are a
  // floor, not another charge for the same plan or permission to spend.
  for (const line of remaining) add(line.item, line.need, false);
  return [...needs].map(([item,n])=>({item,slots:n.slots,required:Math.max(n.floor,n.planned)}));
}

/** A plank threshold describes a floor across interchangeable items. Bind
 * it to real carried stacks first, then known supply leads. Never create
 * phantom "planks" stacks or charge a specific reservation twice. */
export function reserveMeasuredPlanks(
  needs: ReturnType<typeof goalRequirements>, goals: readonly Pick<MinecraftGoal,'slot'|'status'|'plan'>[],
  ids: readonly string[] | undefined, stacks: readonly {name:string;count:number}[],
  stock: readonly {item:string;count:number}[],
) {
  if (!ids?.length) return;
  const floors = new Map<number,number>();
  for (const g of goals) {
    if (g.status === 'paused') continue;
    for (const s of g.plan?.steps ?? []) {
      if (s.state !== 'pending') continue;
      for (const p of s.verify ?? []) {
        if (p.source === 'inventory' && p.item === 'planks' && p.count.op !== '<=' && p.count.n > 0)
          floors.set(g.slot,Math.max(floors.get(g.slot) ?? 0,p.count.n));
      }
    }
  }
  if (!floors.size) return;
  const allowed = new Set(ids);
  const held = new Map<string,number>();
  const seen = new Map<string,number>();
  const add = (table:Map<string,number>, id:string, n:number) => {
    if (allowed.has(id) && Number.isSafeInteger(n) && n>0) table.set(id,(table.get(id) ?? 0)+n);
  };
  for (const s of stacks) add(held,s.name,s.count);
  for (const s of stock) add(seen,s.item,s.count);
  const assigned = new Map<string,number>();
  let used=0;
  const allocate = (id:string,available:number) => {
    const take=Math.min(available,Math.max(...floors.values())-used);
    if (take<=0) return;
    let row=needs.find(n=>n.item===id);
    if (!row) {row={item:id,required:0,slots:[]}; needs.push(row);}
    const total=(assigned.get(id) ?? 0)+take;
    assigned.set(id,total);
    row.required=Math.max(row.required,total);
    for (const [slot,n] of floors) if (n>used && !row.slots.includes(slot)) row.slots.push(slot);
    used+=take;
  };
  for (const source of [held,seen]) {
    // Prefer stacks another exact minimum already protects. Allocate a
    // shortfall only once, even if the same species also exists in a chest.
    for (const row of needs) {
      const n = Math.min(source.get(row.item) ?? 0, row.required - (assigned.get(row.item) ?? 0));
      if (n<=0) continue;
      allocate(row.item,n);
      source.set(row.item,(source.get(row.item) ?? 0)-n);
    }
    for (const [name,n] of source) allocate(name,n);
  }
}

/** Scope a wait to its own slot. A different pending construction or an extension's
 * preferred material is not evidence for this goal. Stored units are leads, not carried. */
export function goalSupplyRows(rows: readonly GoalMaterialRow[], slot: number) {
  return rows.filter(r => r.slots.includes(slot) && r.required > 0);
}

/** Remember the exact positive thresholds that were short when the hold began.
 * Never turn a smaller revised bill or a stale chest observation into a resume. */
export function blockedSupplyBill(rows: readonly GoalMaterialRow[], slot: number) {
  const bill = goalSupplyRows(rows, slot);
  if (!bill.some(r => r.carried < r.required)) return;
  return bill.map(({item,required}) => ({item, required})).sort((a,b)=>a.item.localeCompare(b.item));
}

export function carriedSupplyReady(goal: MinecraftGoal, rows: readonly GoalMaterialRow[]): boolean {
  const hold = goal.materialHold;
  if (!hold || goal.status !== 'blocked' || goal.blockerKind !== 'material_shortage'
    || goal.recheckHold || goal.evidenceScope || (goal.revision ?? 1) !== hold.revision
    || !hold.bill.length || goal.plan.steps.some(s => s.blocker && s.blocker.reason !== goal.blockerReason)) return false;
  const own = goalSupplyRows(rows,goal.slot);
  return own.length === hold.bill.length && hold.bill.every(({item,required}) =>
    own.some(r => r.item === item && r.required === required && r.carried >= required));
}

const SAMPLE_LIFETIME = 30 * 60_000;
const LEAD_LIFETIME = 6 * 60 * 60_000;
const storageNames = new Set<string>(CHEST_BLOCKS);
const ownStorage = (c:ChestRecord) => c.owner === 'self' || (!c.owner && !!c.placedAt);

/** Collapse superseded observations before testing contents. An empty observation
 * of the other half of a double chest also invalidates its previous contents. */
function observedStorage(chests:readonly ChestRecord[]) {
  const latest = new Map<string,ChestRecord>();
  for (const c of chests) {
    const key = c.dimension+':'+c.x+','+c.y+','+c.z;
    const old = latest.get(key);
    if (!old || (c.observedAt ?? 0) >= (old.observedAt ?? 0)) latest.set(key,c);
  }
  return deduplicateDoubleChests([...latest.values()]).filter((c):c is ChestRecord & {observedAt:number} =>
    c.observedAt !== undefined && Number.isSafeInteger(c.observedAt) && c.observedAt > 0
    && (c.placedAt === undefined || (c.placedAt > 0 && c.placedAt <= c.observedAt))
    && [c.x,c.y,c.z].every(Number.isSafeInteger) && !c.furnace && c.name !== 'ender_chest'
    && storageNames.has(c.name ?? 'chest') && (c.slots === 27 || c.slots === 54));
}
/** Input has already been scoped by realm and account. Only personally owned
 * storage or the server pack's explicit personal stock can offset a shortage. */
export function goalStockSamples(chests:readonly ChestRecord[], personal:readonly MaterialStockSample[], now:number) {
  const out = [...personal];
  for (const c of observedStorage(chests)) {
    if (!ownStorage(c)) continue;
    for (const it of c.items) out.push({item:it.name,count:it.count,checkedAt:c.observedAt,at:[c.x,c.y,c.z],source:'箱['+[c.x,c.y,c.z].join(',')+']'});
  }
  return out.filter(s=>s.checkedAt <= now && now - s.checkedAt <= SAMPLE_LIFETIME && Number.isSafeInteger(s.count) && s.count > 0);
}

interface StorageScope {
  realm:string; dimension:string; now:number; position?:{x:number;y:number;z:number};
  lastDeposit?:(cell:{x:number;y:number;z:number},item:string,checkedAt:number)=>{at:number;count:number}|undefined;
}

/** Null demand means a location lookup only. It needs a matching personal
 * transfer and must not turn an unquantified source into a material bill. */
function rankChestLeads(missing:ReadonlyMap<string,number|null>, chests:readonly ChestRecord[], scope:StorageScope) {
  const {realm,dimension,now,position}=scope;
  type Candidate={lead:GoalChestLead;distance:number;coverage:number};
  const best=new Map<string,Candidate>();
  const alternatives=new Map<string,Candidate>();
  // If more than one box has transfer evidence, don't send a player to
  // recheck a few units when another box can cover most of the deficit.
  // Cap at the need so nearby sufficient boxes still win. No accounting
  // uses this ranking: even a perfect match remains an unconfirmed lead.
  const better=(a:Candidate,b:Candidate)=>a.lead.stale!==b.lead.stale?!a.lead.stale:
    a.coverage!==b.coverage?a.coverage>b.coverage:
    a.distance!==b.distance?a.distance<b.distance:
    a.lead.checkedAt!==b.lead.checkedAt?a.lead.checkedAt>b.lead.checkedAt:
    a.lead.at.join(',')<b.lead.at.join(',');
  const local=realm && dimension && missing.size && Number.isFinite(now)
    ? chests.filter(c=>c.realm===realm && c.dimension===dimension) : [];
  for (const c of observedStorage(local)) {
    const checkedAt=c.observedAt;
    const age=now-checkedAt;
    if (age<0 || age>LEAD_LIFETIME || c.owner==='other_player' || c.owner==='protected') continue;
    const stale=age>SAMPLE_LIFETIME, self=ownStorage(c);
    const distance=position ? Math.hypot(c.x-position.x,c.y-position.y,c.z-position.z) : 0;
    const seen=new Map<string,number>();
    for (const it of c.items) {
      if (missing.has(it.name) && Number.isSafeInteger(it.count) && it.count>0)
        seen.set(it.name,(seen.get(it.name)??0)+it.count);
    }
    for (const [item,seenCount] of seen) {
      const demand=missing.get(item);
      if (demand===undefined) continue;
      // Current owned stock is already accounted for on a formal bill.
      if (demand!==null && self && !stale) continue;
      // Match the actual window at transfer time. A later reading of the
      // same coordinates, the other half of an invalidated chest, or a new
      // account is not evidence that our old transfer is still present.
      const d=scope.lastDeposit?.(c,item,checkedAt)??(c.slots===54&&c.partner?scope.lastDeposit?.(c.partner,item,checkedAt):undefined);
      const lastDeposit=d&&Number.isSafeInteger(d.at)&&d.at<=now&&now-d.at<=LEAD_LIFETIME&&Math.abs(checkedAt-d.at)<=2000
        &&Number.isSafeInteger(d.count)&&d.count>0&&d.count<=seenCount?d:undefined;
      if (demand===null&&!lastDeposit) continue;
      const lead:GoalChestLead={at:[c.x,c.y,c.z],seenCount,checkedAt,stale,ownership:self?'self':'unverified',
        ...(lastDeposit?{lastDeposit}:{})};
      const candidate={lead,distance,coverage:Math.min(demand??Infinity,lastDeposit?.count??0)};
      const prior=best.get(item);
      if(prior){
        const prefer=better(candidate,prior);
        const other=prefer?prior:candidate,second=alternatives.get(item);
        if(other.lead.lastDeposit&&(!second||better(other,second)))alternatives.set(item,other);
        if(!prefer)continue;
      }
      best.set(item,candidate);
    }
  }
  return {best,alternatives};
}

/** Actual realm plus protocol dimension scope both storage observations and transfers. */
export function goalChestLeads(rows:readonly GoalMaterialRow[], chests:readonly ChestRecord[], scope:StorageScope):GoalMaterialRow[] {
  const missing=new Map(rows.filter(r=>r.missing>0&&!r.qualified).map(r=>[r.item,r.missing]));
  const {best,alternatives}=rankChestLeads(missing,chests,scope);
  return rows.map(({lead:_,...row})=>{
    const hit=best.get(row.item);
    const lead=hit?.lead,other=alternatives.get(row.item)?.lead;
    if(lead?.lastDeposit&&other?.lastDeposit&&row.missing>lead.lastDeposit.count)
      lead.anotherDeposit={at:other.at,count:other.lastDeposit.count};
    return lead?{...row,lead}:row;
  });
}

/** Historical transfer, not ownership, current stock, or permission to take. */
export interface PersonalDepositHint {
  item:string; at:[number,number,number]; deposited:number; depositedAt:number;
}
export function personalDepositHints(readings:readonly {item:string;carried:number}[], chests:readonly ChestRecord[],
  scope:StorageScope): PersonalDepositHint[] {
  return personalTransferHints(readings.filter(r=>r.carried===0).map(r=>r.item),chests,scope);
}

/** Resolve only personal transfer evidence, including a partially held input.
 * No caller may add it to carried quantities without a fresh withdrawal. */
export function personalTransferHints(items:readonly string[], chests:readonly ChestRecord[],
  scope:StorageScope): PersonalDepositHint[] {
  if (!scope.lastDeposit || !items.length) return [];
  const lookup=new Map(items.map(item=>[item,null] as const));
  const {best}=rankChestLeads(lookup,chests,scope);
  const hints:PersonalDepositHint[]=[];
  for (const item of lookup.keys()) {
    const lead=best.get(item)?.lead;
    if (lead?.lastDeposit) hints.push({item,at:lead.at,deposited:lead.lastDeposit.count,depositedAt:lead.lastDeposit.at});
  }
  return hints;
}

export function personalDepositText(hints:readonly PersonalDepositHint[]):string {
  if (!hints.length) return '';
  const text=hints.slice(0,2).map(h=>zhName(h.item)+'×'+h.deposited+'@['+h.at.join(',')+']').join('、');
  return '本人曾存'+text+'。先核箱内现量和权限，未计入库存。';
}

/** Share verified inventory with the recipe planner. Remote slots have no
 * block coordinates and must never be handed to a physical take action. */
export function materialPrepStock(stock:readonly MaterialStockSample[]) {
  const stored:Record<string,number> = Object.create(null);
  const chests = new Map<string,{at:[number,number,number];items:Record<string,number>}>();
  for (const sample of stock) {
    const {item,count,at} = sample;
    stored[item]=(stored[item] ?? 0)+count;
    if (!at) continue;
    const key=at.join(',');
    const chest=chests.get(key) ?? {at,items:Object.create(null) as Record<string,number>};
    chest.items[item]=(chest.items[item] ?? 0)+count;
    chests.set(key,chest);
  }
  return {stored,chests:[...chests.values()]};
}

type Withdrawal = {item:string;count:number};
export function personalWithdrawals(stock:readonly MaterialStockSample[], summary:readonly Withdrawal[], local:readonly Withdrawal[]) {
  const rest = new Map<string,number>();
  for (const w of summary) rest.set(w.item,(rest.get(w.item) ?? 0)+w.count);
  for (const w of local) rest.set(w.item,(rest.get(w.item) ?? 0)-w.count);
  const rows:(Withdrawal & {source:string;checkedAt:number})[] = [];
  const sources:string[] = [];
  for (const s of stock) {
    if (s.at) continue;
    const needed=rest.get(s.item) ?? 0;
    if (needed<=0) continue;
    const count=Math.min(s.count,needed);
    rest.set(s.item,needed-count);
    rows.push({item:s.item,count,source:s.source,checkedAt:s.checkedAt});
    sources.push(s.source+' '+s.item+'×'+count);
  }
  return {rows, text:sources.length ? '个人储物先核取（非方块坐标，已从缺口扣除）：'+sources.slice(0,6).join('、')+(sources.length>6?'，其余见物资明细':'')+'\n' : ''};
}

export function goalMaterialRows(needs:ReturnType<typeof goalRequirements>, stacks:readonly {name:string;count:number}[], stock:readonly MaterialStockSample[], eligible?:ReadonlyMap<string,number>):GoalMaterialRow[] {
  return needs.map(n=>{
    const physical = stacks.reduce((sum,s)=>sum+(s.name === n.item ? s.count : 0),0);
    const qualified = eligible?.has(n.item);
    const carried = qualified ? Math.min(physical,validStockLimit(eligible?.get(n.item))) : physical;
    // Item-ID-only chest observations cannot establish component or slot eligibility.
    const sources = qualified ? [] : stock.filter(s=>s.item === n.item);
    const stored = sources.reduce((sum,s)=>sum+s.count,0);
    const reserved = Math.min(carried,n.required);
    const retrieve = Math.min(n.required-reserved,stored);
    return {...n,...(qualified ? {qualified:true as const} : {}),carried,reserved,stored,retrieve,missing:n.required-reserved-retrieve,sources};
  });
}

export function goalMaterialsText(rows:readonly GoalMaterialRow[], limit=4):string {
  if (!rows.length) return '';
  const rank=(r:GoalMaterialRow)=>r.retrieve ? 0 : r.lead ? 1 : r.missing ? 2 : 3;
  const shown=[...rows].sort((a,b)=>rank(a)-rank(b)).slice(0,limit);
  const lines = shown.map(r=>{
    const counts=r.item+(r.qualified?' 合格候选 ':' ')+r.carried+'/'+r.required;
    if (r.depositReview) return counts+' '+r.depositReview;
    if (r.recipeChange) return counts+' '+recipeStockText(r.recipeChange);
    return counts+(r.retrieve ? ' 箱'+r.stored+' 先核取'+Math.min(r.retrieve,r.sources[0].count,64)+'@'+r.sources[0].source : '')+
    (r.lead ? ' 缺'+r.missing+'，'+(r.lead.stale?'旧':'')+'箱['+r.lead.at.join(',')+']曾见×'+r.lead.seenCount
      +(r.lead.lastDeposit?'（本人当次存×'+r.lead.lastDeposit.count+'）':'')
      +(r.lead.anotherDeposit?'，另曾存×'+r.lead.anotherDeposit.count+'到['+r.lead.anotherDeposit.at+']':'')
      : r.missing ? ' 再补'+r.missing : r.retrieve ? '' : ' 数量已够'+(r.carried>r.required?' 余'+(r.carried-r.required):''));
  });
  return '当前用料(随身/需，箱为上次实测，优先于旧清单，勿存走) '+lines.join('；')
    +(shown.some(r=>r.lead && !r.recipeChange && !r.depositReview)?'。曾见未计入，先核归属和余量，未授权勿取，只补差额':'')
    +(rows.length>limit?'，其余见 mc_bag':'');
}

/** A completed inventory probe leaves the reservation list. Keep its current
 * reading visible while its successor is pending, without renewing a hold. */
export function verifiedStock(goals:readonly MinecraftGoal[], ctx?:GoalProbeContext) {
  const verified=new Map<string,number>();
  if (!ctx) return [];
  for (const g of goals) {
    if ((g.status && g.status!=='active') || g.recheckHold || !g.plan?.steps.some(s=>s.state==='pending')) continue;
    for (const step of g.plan.steps) {
      const e=step.evidence;
      if (step.state!=='verified'||step.blocker||!e||!('verdict' in e)||e.verdict!=='ok'
        ||e.realm!==ctx.realm||e.dimension!==ctx.dimension||e.connectionGeneration!==ctx.connectionGeneration
        ||!(e.observedAt<=ctx.observedAt)) continue;
      for (const v of step.verify??[]) {
        if (v.source==='inventory' && v.count.op==='>=' && v.count.n>0)
          verified.set(v.item,Math.max(verified.get(v.item)??0,v.count.n));
      }
    }
  }
  if (!verified.size || ctx.inventoryReady?.()===false || ctx.world.inventoryReady?.()===false) return [];
  const inv=goalInventory(ctx);
  return Array.from(verified,([item,required])=>({item,required,carried:inv.get(item)??0}))
    .filter(r=>Number.isSafeInteger(r.carried)&&r.carried>=r.required);
}

export function currentSupplySummary(rows:readonly GoalMaterialRow[], verified:ReturnType<typeof verifiedStock>, held:readonly HeldInventoryCheck[]=[]) {
  // A bigger bill must never be hidden by a smaller, already checked threshold.
  const live=verified.filter(r=>!rows.some(b=>b.item===r.item && b.required>r.required)
    && !held.some(b=>b.item===r.item && b.missing>0)).slice(0,3);
  const header=live.length ? '当前已满足 '+live.map(r=>zhName(r.item)+' '+r.carried+'/'+r.required).join('、')+
    '。本步够用，勿重复求料；待交付的仍须保留、核收。' : '';
  return header+goalMaterialsText(rows.filter(b=>!live.some(r=>r.item===b.item)),8);
}

/** One per held step. These are comparisons only: they neither reserve
 * materials nor certify how an item was acquired or what it was used for. */
export interface HeldInventoryCheck {
  slot:number; step:number; item:string; carried:number; required:number; missing:number;
}

export function heldInventoryChecks(goals: readonly MinecraftGoal[], ctx?: GoalProbeContext): HeldInventoryCheck[] {
  const registry=ctx?.inventoryRegistry;
  if (!registry || !ctx?.realm || !ctx.dimension || ctx.inventoryReady?.()!==true || ctx.world.inventoryReady?.()===false) return [];
  const result:HeldInventoryCheck[]=[];
  let carried: ReadonlyMap<string,number> | undefined;
  for (const goal of goals) {
    if (goal.status!=='blocked' || goal.recheckHold || goal.evidenceScope || goal.materialHold
      || goal.blueprint || goal.projectId || goal.siteId || goal.structureId) continue;
    if (goal.target?.includes(':') && goal.target!==ctx.dimension &&
      !Object.hasOwn(registry,goal.target.replace(/^minecraft:/u,''))) continue;
    for (const [index,step] of goal.plan.steps.entries()) {
      if (step.state!=='pending' || step.verify?.length) continue;
      const threshold=personalCountHint(step.judgment);
      if (!threshold) continue;
      const {label,required}=threshold;
      const item=exactOutputItem(label,registry);
      if (!item) continue;
      carried ??= goalInventory(ctx);
      const n=carried.get(item) ?? 0;
      if (!Number.isSafeInteger(n) || n<0) continue;
      result.push({slot:goal.slot,step:index+1,item,carried:n,required,missing:Math.max(0,required-n)});
    }
  }
  return result;
}

export function heldInventoryText(rows:readonly HeldInventoryCheck[]):string {
  return rows.slice(0,3).map(r=>zhName(r.item)+r.carried+'/'+r.required+(r.missing?'差'+r.missing:'')).join('、');
}

/** Only nudge on an explicitly named sourcing obstacle. The item could
 * have come from a different route, and possession cannot reopen a hold. */
export function heldSourceReview(goal:MinecraftGoal, checks: readonly HeldInventoryCheck[]) {
  if (goal.status!=='blocked' || goal.blockerKind!=='other' || !goal.blockerReason) return;
  const labels=new Set<string>();
  for (const part of goal.blockerReason.split(/[,，。;；、\n]/u)) {
    const label=/^(?:(?:还没找到|没找到|找不到|缺少|缺)\s*(.+?)(?:来源)?|(.+?)来源(?:受阻|未找到|不明|不足))$/u.exec(part.trim());
    if (label) labels.add((label[1] ?? label[2]).replace(/^minecraft:/u,'').trim());
  }
  return checks.find(row=>row.slot===goal.slot && row.carried>0 &&
    (labels.has(row.item)||labels.has(zhName(row.item))));
}

export interface GoalStockReading {
  qualified?: true;
  item: string;
  carried: number;
  slots: number[];
  /** Read-only provenance. Never infer one item's ID from a substring of another. */
  blockerSlots?: number[];
  /** Read-only match for a placement title, scoped to its own slot. */
  placementSlots?: number[];
}

/** View-only metadata. Do not parse a current inventory fraction as a
 * historical shortage when composing the short multi-goal line. */
export const heldBlockerView = Symbol('heldBlockerView');
type StockGoal = Pick<MinecraftGoal,'slot'|'status'|'text'|'target'|'plan'|'blockerReason'> & {
  [heldBlockerView]?: {reason: string; current: string; items: readonly string[]};
};

/** A revised material wait still belongs to its author. Offer one comparison
 * even when other goals are also blocked. Do not infer supply from prose, use
 * later steps, claim a source or release the hold. Inputs are the current
 * scoped board and the same confirmed player-slot projection used by the HUD. */
export function revisedStockCheck(goals: readonly MinecraftGoal[], readings: readonly GoalStockReading[]) {
  if (!readings.length || !goals.length || goals.some(g => g.status !== 'blocked')) return;
  const holds = goals.filter(g => g.recheckHold);
  if (holds.length !== 1) return;
  const g = holds[0];
  if (g.recheckHold !== true || g.blockerKind !== 'material_shortage' || !Number.isSafeInteger(g.revision)
    || (g.revision ?? 0) < 2 || g.blueprint || g.projectId || g.siteId || g.structureId
    || g.evidenceScope || g.delivery || g.materialHold || g.target?.includes(':')) return;
  const next = g.plan.steps.find(s => s.state === 'pending');
  if (!next || next.verify?.length !== 1) return;
  const probe = next.verify[0];
  if (probe.source !== 'inventory' || probe.count.op !== '>=' || !Number.isSafeInteger(probe.count.n)
    || probe.count.n < 1) return;
  const item = probe.item.replace(/^minecraft:/u, '');
  const row = readings.find(r => r.item === item && r.slots.includes(g.slot));
  if (!row || !Number.isSafeInteger(row.carried) || row.carried < 0) return;
  return {slot:g.slot, revision:g.revision!, stock:{item, carried:row.carried, required:probe.count.n}};
}

/** A single, unambiguous collection label is a lookup key. A number from the
 * title can only corroborate an existing probe, never create stock or a bill. */
export function namedCollection(text:string, registry:Readonly<Record<string,unknown>>) {
  const clause=text.trim().split(/[：:](?![a-z0-9_]+[。.]?$)/u).at(-1)!;
  if (/不用|不要|无需|不必|停止|取消|放弃|是否|能否|尝试|如果|假如|计划改为|交付|他人|别人|队友|同伴|仓库|箱子/u.test(clause)) return;
  const match=/^\s*(?:沿(?:着)?[\u3400-\u9fff]{1,24}?\s*)?(?:收集|寻找|找|采集|凑齐|集齐|备齐|补齐|备足|攒够)\s*([1-9]\d{0,5})\s*(?:根|个|块|件|枚|份|张|颗|支|条|只|本)\s*(?:minecraft:)?([a-z][a-z0-9_]{1,63}|[\u3400-\u9fff]{1,20})[。.]?$/u.exec(clause);
  if (!match) return;
  const item=Object.hasOwn(registry,match[2]) ? match[2] : stockLabels(registry).get(match[2]);
  if (item) return {item, required:Number(match[1])};
}

/** A placement phrase can select a bag reading for display. The number is
 * intentionally discarded: it may describe the entire build, not a shortfall. */
function placementNames(title:string, labels:ReadonlyMap<string,string|null>):string[] {
  if (!title || title.length > 640 || /队友|同伴|别人|他人|如果|假如|是否|能否|[?？]/u.test(title)) return [];
  const ids=new Set<string>();
  for (const part of title.split(/[，,。；;：:、]/u)) {
    const label=/^(?:先|再|然后|接着)?(?:铺设|铺上|铺|放置|放|摆放|插上|插|补齐|补上)\s*[1-9]\d{0,5}\s*(?:块|个|支|根|片|盏|张|扇)\s*([\u3400-\u9fff]{1,20})$/u.exec(part.trim())?.[1];
    if (!label) continue;
    // Some versions have no translation for ground litter. Never map it
    // to tree leaves or override an ambiguous registry translation.
    const id=labels.has(label) ? labels.get(label) : /^(?:枯叶|落叶)$/u.test(label) ? 'leaf_litter' : undefined;
    if (id) ids.add(id);
  }
  return [...ids];
}

/** A warning for an unspecified bulk transfer only. Pending instructions may
 * name real stacks without assigning any amount. Never turn those mentions
 * into a bill, a restriction on deliberate transfers or proof of completion. */
export function pendingTransferReview(
  goals: readonly MinecraftGoal[], dimension:string,
  registry:Readonly<Record<string,unknown>>, carried:ReadonlyMap<string,number>,
) {
  const review=new Map<string,{item:string;carried:number;slot:number}>();
  if (!dimension || !carried.size || !goals.length) return [];
  const names=stockLabels(registry);
  for(const g of goals){
    if((g.status && g.status!=='active') || g.recheckHold || !g.plan?.steps ||
        (g.signAnchor && g.signAnchor.dimension!==dimension) || goalRegionIssue(g.plan,dimension)) continue;
    const note=(item?:string|null)=>{
      if(!item || !Object.hasOwn(registry,item) || review.has(item)) return;
      const count=carried.get(item);
      if(count && Number.isSafeInteger(count) && count>0)review.set(item,{item,carried:count,slot:g.slot});
    };
    for(const step of g.plan.steps){
      if(step.state!=='pending' || step.verify?.length || !step.judgment) continue;
      const action=step.do.trim();
      if(!/(?:合成|制作|做成|砍成|加工|铺设|放置|安装|搭建|接到|布线|修复|\b(?:craft|smelt|make|place|wire|build|repair)\b)/iu.test(action)
        || /(?:存入|存放|存箱|丢弃|放回|清理|交付|捐赠|不再|不用|无需|\b(?:deposit|stow|discard|donate|deliver|without)\b)/iu.test(action)) continue;
      for(const m of action.matchAll(/(?:[a-z0-9_.-]+:)?[a-z0-9_]+|[\u3400-\u9fff]+/giu)){
        const token=m[0];
        if(/^[a-z0-9_.-]/iu.test(token)){
          note(token.toLowerCase().replace(/^minecraft:/u,''));
          continue;
        }
        // Consume the longest registered name even when ambiguous or absent
        // from the bag. A torch must not match the end of a redstone torch.
        for(let i=0;i<token.length;){
          let end=Math.min(token.length,i+20);
          while(end>i+1 && !names.has(token.slice(i,end)))--end;
          if(end>i+1)note(names.get(token.slice(i,end)));
          i=end;
        }
      }
    }
  }
  return [...review.values()];
}

export function goalStockReadings(
  goals: readonly StockGoal[],
  registry: Readonly<Record<string,unknown>>,
  // Absence means no usable observation. Only a confirmed empty map means zero.
  carried: ReadonlyMap<string,number> | undefined,
  purpose: 'plan' | 'display' = 'plan',
): GoalStockReading[] {
  if (!carried || !goals.length) return [];
  const rows = new Map<string,GoalStockReading>();
  const labels = stockLabels(registry);
  for (const goal of goals) {
    if (goal.status === 'paused') continue;
    const include = (id?: string | null, fromBlocker = false) => {
      const item = id?.replace(/^minecraft:/u,'');
      if (!item || !Object.hasOwn(registry,item)) return;
      const count = carried.get(item) ?? 0;
      if (!Number.isSafeInteger(count) || count < 0) return;
      const row: GoalStockReading = rows.get(item) ?? { item, carried:count, slots:[] };
      if (!row.slots.includes(goal.slot)) row.slots.push(goal.slot);
      if (fromBlocker && !row.blockerSlots?.includes(goal.slot)) (row.blockerSlots ??= []).push(goal.slot);
      rows.set(item,row);
    };
    if (purpose === 'display') {
      for (const id of placementNames(goal.text,labels)) {
        include(id);
        const row = rows.get(id);
        if (row?.slots.includes(goal.slot)) (row.placementSlots ??= []).push(goal.slot);
      }
    }
    include(goal.target);
    for (const step of goal.plan?.steps ?? []) {
      for (const v of step.verify ?? []) if (v.source === 'inventory') include(v.item);
      const pickup=pickupRequirement(step,registry);
      if(pickup) include(pickup.item);
      // Exact sourcing labels are read-only selectors, never quantities.
      if (step.state==='pending' && !step.verify?.length && step.do) {
        const label=/^(?:寻找|找)\s*(?:minecraft:)?([a-z0-9_]{2,64}|[\u3400-\u9fff]{1,20})\s*来源(?:[：:，,。；;]|$)/u.exec(step.do.trim())?.[1];
        if (label) include(Object.hasOwn(registry,label)?label:labels.get(label));
        // A reminder to find a source is not a production requirement.
        if (purpose==='display' && !label) {
          const source=/^(?:补齐|补足|补充)\s*(?:minecraft:)?([a-z0-9_]{2,64}|[\u3400-\u9fff]{1,20})\s*来源(?:[：:，,。；;]|$)/u.exec(step.do.trim())?.[1];
          if (source) include(exactOutputItem(source,registry,labels));
        }
      }
    }
    // Legacy textual cards often disagree about current stock. Only exact
    // registry ids or an unambiguous quantity-adjacent name identify a read.
    // No number in these strings is copied into the structured projection.
    // A stale blocker can identify a read for the UI, never an objective, a
    // missing-item signal, a reservation or a condition to resume the goal.
    const reason = goal[heldBlockerView]?.reason ?? goal.blockerReason;
    const old = purpose === 'display' && goal.status === 'blocked' && /\d/u.test(reason ?? '') ? reason : undefined;
    for (const [part,fromBlocker] of [[goal.text,false],[goal.target,false],[old,true]] as const) {
      if (!part) continue;
      include(namedCollection(part,registry)?.item, fromBlocker);
      for (const m of part.slice(0,640).matchAll(/(?:^|[^a-z0-9_])(?:minecraft:)?([a-z][a-z0-9_]{1,63})(?![a-z0-9_])/gu))
        include(m[1], fromBlocker);
      for (const m of part.slice(0,640).matchAll(/([\u3400-\u9fff]{1,32})\s*(?:[≥≤=×x:+：]|>=|<=)?\s*\d+/gu)) {
        const label = fromBlocker ? m[1]!.replace(/(?:仅剩|只剩)$/u, '') : m[1]!;
        const name = label.replace(/(?:还缺|缺少|现有|缺|还差|剩余|剩|约有|共|需|约)$/u,'');
        for (let i = Math.max(0,name.length-20); i < name.length; ++i) {
          const suffix = name.slice(i);
          if (!labels.has(suffix)) continue;
          if (i === 0 || (purpose==='display' && /(?:获得|取到|制得|合成)$/u.test(name.slice(0,i)))
            || /(?:随身|背包|包中|身上|带有|手上|现有|收集|需|还差|缺|有|补|带|留|余|备|取|存|剩|凑齐|备足)$/u.test(name.slice(0,i)))
            include(labels.get(suffix), fromBlocker);
          break; // never fall back to a shorter ambiguous suffix
        }
      }
    }
  }
  return [...rows.values()].slice(0,24);
}

export function goalStockText(readings: readonly GoalStockReading[], accounted: readonly { item:string }[], limit=5): string {
  const names = new Set(accounted.map(r => r.item));
  const shown = readings.filter(r => !names.has(r.item)).slice(0,limit);
  return shown.length ? '当前背包（目标原文为旧记录）'+shown.map(r=>zhName(r.item)+(r.qualified?'符合条件':'')+'×'+r.carried).join('、') : '';
}

/** Numeric stock in an old title is not an observation. Only project it for
 * display, leaving goal identity, wording, checks and all authority unchanged.
 * Never turn a threshold from another slot into this goal's requirement. */
export function stockTitleView(
  goals: readonly MinecraftGoal[], readings:readonly GoalStockReading[],
  pending:readonly {slot:number;item:string;carried:number;qualified?:boolean}[]=[],
) {
  const titles=new Map<number,string>();
  const reasons=new Map<number,string>();
  for (const g of goals) {
    const held = (g as StockGoal)[heldBlockerView];
    const reason = held?.reason ?? g.blockerReason;
    if (g.status === 'blocked' && reason && /\d/u.test(reason)) {
      const live = readings.filter(r=>r.blockerSlots?.includes(g.slot) && !held?.items.includes(r.item)).slice(0,2);
      const now = live.map(r=>zhName(r.item)+(r.qualified?'符合条件':'')+'×'+r.carried).join('、');
      const prefix = [held?.current, now && '随身'+now].filter(Boolean).join('，');
      reasons.set(g.slot, (prefix ? prefix+'；' : '') + '受阻时：' + reason);
    }
    // A manually judged "make and install" step has no quantity probe. Show
    // already held items before the historical title, including on handoff.
    // Keep these selections out of bills, progress tests and the item ledger.
    const heldNow=pending.filter(r=>r.slot===g.slot && r.carried>0);
    if (!heldNow.length && !/\d/u.test(g.text)) continue;
    const seen=[...heldNow,...readings.filter(r=>r.slots.includes(g.slot) && !heldNow.some(h=>h.item===r.item) &&
      (r.placementSlots?.includes(g.slot) || [zhName(r.item),r.item].some(n => g.text.includes(n))))];
    if (!seen.length) continue;
    const compact=seen.slice(0,3).map(r=>zhName(r.item)+(r.qualified?'符合条件':'')+'×'+r.carried).join('、');
    // Mark the *whole* narrative as historical. It may also mention chest
    // contents, recipients, deadlines or prior gaps that are not measurable.
    titles.set(g.slot,'随身'+compact+'；登记时：'+g.text);
  }
  return (g:MinecraftGoal)=>titles.has(g.slot) || reasons.has(g.slot)
    ? {...g, text:titles.get(g.slot) ?? g.text, blockerReason:reasons.get(g.slot) ?? g.blockerReason} : g;
}

/** A visible drop can be investigated, but it is neither a credit, a source
 * of ownership nor permission to interrupt a task. Do not expose hidden loot. */
export function goalDropLead(rows:readonly GoalMaterialRow[],
  scene:Pick<WorldSnapshot,'entities'|'invSynced'|'cursorItem'>,
  goals:readonly MinecraftGoal[]):string {
  if (!scene.invSynced || !rows.length || scene.cursorItem || !scene.entities?.length) return '';
  const needed=rows.filter(r=>r.carried<r.required && r.slots.some(slot=>goals.some(g=>g.slot===slot
    && (!g.status || g.status==='active') && !g.recheckHold)));
  if(!needed.length) return '';
  const near=scene.entities.filter(e=>e.visible===true && e.distance>=0 && e.distance<=8 && Math.abs(e.dy)<=3
    && e.item && !e.item.displayName && (e.item.count==null || e.item.count>0)
    && needed.some(r=>r.item===e.item!.name)).sort((a,b)=>a.distance-b.distance)[0];
  if(!near?.item) return '';
  const item=near.item.name;
  const threat=scene.entities.some(e=>e.kind==='hostile' && e.distance<=10);
  return '近处看见所需 '+item+(near.item.count==null?'':'×'+near.item.count)+'，未入包。'
    +(threat?'先避险，安全后重看。':'')+'确认可取再 pickup item:'+item+'，按背包净增核对。';
}

/**
 * A registered target may be any future quantity. Only contradict a claim
 * when it purports to be a measurement and the same number is being promoted
 * to a mechanical stock check. Never derive a goal, debit or grant from prose.
 */
export function measuredStockConflict(text:string,plan:MinecraftGoal['plan'],
  registry:Readonly<Record<string,unknown>>,stock:ReadonlyMap<string,number>) {
  const checked=plan.steps[0]?.verify;
  if(!checked?.length || !/(?:清点|实测|核实|现有|当前背包|当前随身)/u.test(text))return;
  for(const v of checked) {
    if(v.source!=='inventory'||v.count.op!=='>=')continue;
    const item=v.item.replace(/^minecraft:/u,''),expected=v.count.n;
    if(!Object.hasOwn(registry,item))continue;
    const current=stock.get(item)??0;
    if(!Number.isSafeInteger(current)||current<0||current===expected)continue;
    for(const clause of text.slice(0,640).split(/[，,。；;！!\n]+/u)){
      if(/上次|之前|此前|曾经|历史|当时|昨天|昨晚|上回|回忆|预计|计划|目标是|打算|若|希望|至少|至多|不超过|别人|队友|同伴|箱中|箱内|仓库/u.test(clause))continue;
      const hit=/(?:^|[：:\s])(?:刚刚?|已)?(?:清点|实测|核实|现有|当前)(?:了|确认)?\s*(?:自己(?:的)?|我的)?(?:背包(?:里|内|中)?|随身|身上)\s*(?:已有|现有|合计|有)?\s*(?:minecraft:)?([a-z0-9_]+|[\u3400-\u9fff]{2,20})\s*(?:[×x=：:]\s*)?([1-9]\d{0,5})(?:\s*(?:根|个|块|件|枚|份|张|颗|支|条|只|本))?\s*(?=$|[（(])/iu.exec(clause);
      if(!hit||Number(hit[2])!==expected)continue;
      const label=hit[1]!.toLowerCase();
      if(label!==item && stockLabels(registry).get(label)!==item)continue;
      return {item,carried:current,claimed:expected};
    }
  }
}

/** A 2-D waypoint may finish lower than it started. It cannot establish
 * access to a resource, much less credit it to the bag. Derive one reading
 * from the active predicate and the visible first obstruction only. */
export function timberSearchReading(goals: readonly MinecraftGoal[], ctx: GoalProbeContext | undefined) {
  if (!ctx?.blockRegistry || !ctx.inventoryRegistry || ctx.cursorClear?.() !== true ||
      ctx.inventoryReady?.() !== true || ctx.world.inventoryReady?.() === false) return;
  for (const goal of goals) {
    if ((goal.status && goal.status !== 'active') || goal.recheckHold || goal.evidenceScope ||
        goal.delivery || goal.projectId || goal.siteId || goal.structureId || goal.blueprint ||
        goalRegionIssue(goal.plan,ctx.dimension,true)) continue;
    const next=goalPlanSummary(goal.plan).next;
    if (next?.verify?.length!==1 || !isStepReady(goal.plan,goal.plan.steps.indexOf(next))) continue;
    const p=next.verify[0];
    if (p.source!=='inventory' || p.count.op!=='>=' || p.count.n<1) continue;
    const item=p.item.replace(/^minecraft:/,'');
    if (!item.endsWith('_log') || !isNaturalLogName(item) ||
        !Object.hasOwn(ctx.inventoryRegistry,item) || !Object.hasOwn(ctx.blockRegistry,item)) continue;
    // A supply receipt or permission to draw from a container is a different
    // activity. Do not turn its inventory criterion into harvesting advice.
    if (!/(?:天然|伐木|砍树|砍伐|树木|森林|\b(?:natural|trees?|fell|forest)\b)/iu.test(next.do)
        || /箱|仓库|领取|转存|交付|禁止|不要砍|\b(?:chest|withdraw|deposit|deliver)\b/iu.test(next.do)) continue;
    const bag=ctx.world.inventory(),carried=bag.get(item)??0;
    if (!Number.isSafeInteger(carried) || carried<0 || carried>=p.count.n) continue;
    const [x,y,z]=ctx.position().map(Math.floor);
    if (![x,y,z].every(Number.isSafeInteger)) return;
    let ceilingY: number | undefined;
    for (let dy=2;dy<=7;dy++) {
      let cell;
      try { cell=ctx.world.cell(x,y+dy,z); }
      catch { break; } // An unavailable overhead cell must never swallow the task receipt.
      if (!cell) break;
      if (cell.solid) { ceilingY=y+dy; break; }
      if (!/^(?:air|cave_air|void_air)$/u.test(cell.state)) break;
    }
    return {slot:goal.slot,revision:goal.revision??1,item,carried,required:p.count.n,
      missing:p.count.n-carried,feetY:y,...(ceilingY===undefined?{}:{ceilingY}),
      find:{skill:'find' as const,target:item}};
  }
}

export function timberSearchText(r: ReturnType<typeof timberSearchReading>, fromY?:number) {
  if (!r) return '';
  const drop=Number.isFinite(fromY) ? Math.floor(fromY!)-r.feetY : 0;
  const delta=drop>=4 ? '这段低了'+drop+'格，' : '';
  const cover=r.ceilingY===undefined ? '' : '上方Y='+r.ceilingY+'有遮挡，';
  const route=delta||cover||r.feetY<0 ? '脚下Y='+r.feetY+'，'+delta+cover+'水平赶路不保证出洞。若在地下先沿来路找上坡，确认安全且可开挖垫脚才考虑 surface。' : '';
  return '#'+r.slot+' '+r.item+' 随身'+r.carried+'/'+r.required+'，还缺'+r.missing+'。'+route+
    '找天然树用 '+JSON.stringify(r.find)+'，可加 direction 边走边找。走到不算采到。';
}

/** An old plan can be readable and still be impossible to verify. Offer
 * a spelling to check on the next step, never changing the predicate or
 * treating the candidate's stock as placement evidence. */
export function pendingBlockCorrections(goals: readonly MinecraftGoal[], ctx?: GoalProbeContext) {
  const rows: {slot:number;revision:number;step:number;requested:string;candidate:string;carried:number}[]=[];
  if (!ctx?.blockRegistry || !ctx.inventoryRegistry || ctx.cursorClear?.() === false ||
      ctx.inventoryReady?.() !== true || ctx.world.inventoryReady?.() === false) return rows;
  let bag: ReadonlyMap<string,number> | undefined;
  for (const goal of goals) {
    if (goal.recheckHold || goal.evidenceScope || goal.delivery || goal.projectId || goal.siteId ||
        goal.structureId || goal.blueprint || goalRegionIssue(goal.plan,ctx.dimension,true)) continue;
    const step=goalPlanSummary(goal.plan).next;
    // The saved predicate itself may have caused the hold. Explaining
    // its registry ID never grants permission to resume or claim the step.
    if (!step?.verify || !isPendingStepWithMetDependencies(goal.plan,goal.plan.steps.indexOf(step))) continue;
    for (const p of step.verify) {
      if (p.source!=='block') continue;
      const candidate=alternateBlockId(p.is,ctx.blockRegistry,ctx.inventoryRegistry);
      if (!candidate) continue;
      bag??=ctx.world.inventory();
      const carried=bag.get(candidate)??0;
      if (!Number.isSafeInteger(carried) || carried<0) continue;
      rows.push({slot:goal.slot,revision:goal.revision??1,step:goal.plan.steps.indexOf(step)+1,
        requested:p.is,candidate,carried});
      break;
    }
  }
  return rows;
}

export function blockCorrectionText(rows: ReturnType<typeof pendingBlockCorrections>) {
  return rows.map(r=>'#'+r.slot+' v'+r.revision+' 第'+r.step+'步：当前没有方块 '+r.requested+
    '，可核对 '+r.candidate+'（随身 '+r.carried+'）。重复施工或登记不能修正名称。核实原意后用 revise（slot='+r.slot+'、expectedRevision='+r.revision+'，附 text 和完整 plan）修订核验名，保留地点和实际要求。').join('\n');
}

/** Explain one rejected placement check from the same filtered view used
 * by the goal verifier. A matching item count is descriptive only: block
 * states are not recipes and an occupied cell is not permission to dig. */
export function pendingPlacementReading(goal: MinecraftGoal, ctx?: GoalProbeContext) {
  if (!ctx?.inventoryRegistry || ctx.inventoryReady?.()!==true || ctx.world.inventoryReady?.()===false ||
      (goal.status && goal.status!=='active') || goal.recheckHold || goal.evidenceScope ||
      goal.delivery || goal.projectId || goal.siteId || goal.structureId || goal.blueprint ||
      goalRegionIssue(goal.plan,ctx.dimension,true)) return;
  const next=goalPlanSummary(goal.plan).next;
  if (next?.verify?.length!==1 || !isStepReady(goal.plan,goal.plan.steps.indexOf(next))) return;
  const p=next.verify[0];
  if (p.source!=='block' || !Object.hasOwn(ctx.inventoryRegistry,p.is)) return;
  const cell=ctx.world.cell(...p.at);
  if (!cell) return;
  const actual=cell.state.split('[',1)[0];
  const carried=ctx.world.inventory().get(p.is)??0;
  if (!actual || !Number.isSafeInteger(carried) || carried<0) return;
  const data={at:[...p.at],expected:p.is,actual,carried};
  const hint=actual===p.is ? '此格已相符，不代表整项完工'
    : !/^(?:(?:cave|void)_)?air$/.test(actual) ? '先核对占格和目标位置'
    : carried===0 ? '先备料或换方案' : '此格尚未达标';
  return {data,text:'。当前格 ('+p.at.join(',')+') 是 '+actual+'，要求 '+p.is+'，随身 '+p.is+' '+carried+'。'+hint+'。'};
}

/** A pending surface proof names a paving material but is not a bill. Hold
 * at most one carried working stack, bounded by the planned span. Never ask
 * to mine its length or infer the number of absent blocks. A linked design
 * already has a measured bill. A hold does not prevent construction.
 * A sighted opening is an actual shortfall: include it in the supply view
 * and protect that much even during a detour. Never infer a hole from text. */
export function reserveCarriedPathMaterials(
  needs: ReturnType<typeof goalRequirements>,
  goals: readonly Pick<MinecraftGoal,'slot'|'status'|'plan'|'blueprint'>[],
  world: string,
  registry: Readonly<Record<string,{stackSize?:number}>>,
  stacks: readonly {name:string;count:number}[],
  gaps?: (p:PathProbe)=>readonly PositionXYZ[],
  reserve=true,
): void {
  if (!world) return;
  const measured=new Map<string,Set<string>>();
  for (const g of goals) {
    if (g.blueprint || g.status === 'paused') continue;
    for (const step of g.plan?.steps ?? []) {
      if (step.state !== 'pending') continue;
      for (const p of step.verify ?? []) {
        if (p.source !== 'path' || p.dimension !== world || !Object.hasOwn(registry,p.is)) continue;
        const held = stacks.reduce((n,s)=>s.name === p.is ? n+s.count : n,0);
        const cap = registry[p.is]?.stackSize ?? 64;
        const span = 1+Math.max(Math.abs(p.at[0]-p.to[0])+Math.abs(p.at[2]-p.to[2]),Math.abs(p.at[1]-p.to[1]));
        const missing=gaps?.(p) ?? [];
        if (missing.length) {
          const cells=measured.get(p.is) ?? new Set<string>();
          for (const at of missing) cells.add(at.join(','));
          measured.set(p.is,cells);
        }
        const heldForWork = reserve && g.status!=='blocked' && !step.blocker
          ? Math.min(held,cap,Math.max(span,p.minCells)) : 0;
        const required=Math.max(heldForWork,missing.length ? measured.get(p.is)!.size : 0);
        if (!Number.isSafeInteger(required) || required<=0) continue;
        const existing = needs.find(n=>n.item === p.is);
        if (!existing) needs.push({item:p.is,required,slots:[g.slot]});
        else {
          existing.required = Math.max(existing.required,required);
          if (!existing.slots.includes(g.slot)) existing.slots.push(g.slot);
        }
      }
    }
  }
}
