import { randomBytes } from 'node:crypto';
import type { DepositWindowBalance } from './chests.ts';
import type { MinecraftGoal } from './goal-board.ts';
import type { GoalPlan, GoalProbeContext } from './goal-plan.ts';
import { zhName } from './names.ts';

/**
 * An inventory predicate is live. A confirmed transfer can prove what was in
 * the player's slots when the window opened, but it must not add those items
 * to current stock. Only the owner can accept the NEXT, storage judgment.
 * A single physical receipt is consumable once, even across overlapping plans.
 */
type Scope = Pick<GoalProbeContext,'realm'|'dimension'|'connectionGeneration'>;
type Transfer = Scope & DepositWindowBalance & {
  id:string; item:string; count:number; at:readonly number[]; confirmedAt:number; claimed:boolean;
};
type Link = { receipt:Transfer; plan:GoalPlan; revision:number };
const pending=new WeakMap<MinecraftGoal,Link>();
const excluded=/继续持有|保留|留下|维持|留在背包|携带|预留|新采|新挖|指定|至少另|不要|不许|不得|给他人|交付|交接|上交|签收|交易|出售|禁止|不能存|不要存|\b(?:keep|reserve|carry|retain|deliver|handoff|trade)\b/iu;

function applicable(g:MinecraftGoal,r:Transfer):boolean {
  if (g.status && g.status!=='active' || g.target || g.blueprint || g.siteId || g.projectId || g.structureId
      || g.evidenceScope || g.delivery || g.progress || g.materialHold || g.recheckHold || g.signAnchor
      || g.plan.steps.length!==2 || g.plan.steps.some(s=>s.blocker || s.dependsOn?.length || s.id)
      || Math.max(g.at,g.recoveredAt??0,g.resumedAt??0,g.revisionStartedAt??0)>r.openedAt) return false;
  const [first,last]=g.plan.steps;
  const probe=first!.verify?.[0];
  if (first!.verify?.length!==1 || probe?.source!=='inventory' || probe.item!==r.item || probe.count.op!=='>=' ||
      probe.count.n<=0 || probe.count.n>r.count || probe.count.n<=r.after || first!.judgment ||
      !last!.judgment || last!.verify || last!.state!=='pending') return false;
  const task=last!.do+' '+last!.judgment;
  const text=g.text+' '+first!.do+' '+task;
  // A transfer cannot certify a specified location or a different requested amount.
  if (/-?\d+\s*[,，]\s*-?\d+/.test(text) || [...task.matchAll(/\d+/g)].some(m=>Number(m[0])!==r.count)) return false;
  const translated=zhName(r.item);
  const i=last!.do.indexOf(translated);
  const localized=translated!==r.item && i>=0 && (!i || /[把将的回用存放入进\s0-9个块]/u.test(last!.do[i-1]!)) &&
    /^(?:$|存|放|入库|[，。\s])/u.test(last!.do.slice(i+translated.length));
  return !excluded.test(text) &&
    /收集|采集|采石|获取|备齐|备料|挖取|攒|\b(?:gather|collect|obtain|prepare|stockpile)\b/iu.test(first!.do) &&
    /存进|存入|放入|放进|入库|\b(?:stow|deposit|store)\b/iu.test(last!.do) &&
    /箱|仓库|木桶|\b(?:barrel|chest|storage)\b/iu.test(task) &&
    (new RegExp('(?:^|[^a-zA-Z0-9_])'+r.item+'(?![a-zA-Z0-9_])').test(last!.do) ||
      localized);
}

export function linkDeposit(goals:readonly MinecraftGoal[], scope:Scope, cell:{x:number;y:number;z:number},
  item:string, count:number, confirmedAt:number, balance:DepositWindowBalance):string|undefined {
  const at=[cell.x,cell.y,cell.z];
  if (!goals.length || !scope.realm || !scope.dimension || !/^[a-z0-9_]+$/.test(item) ||
      ![...at,count,balance.before,balance.after,balance.openedAt,confirmedAt,scope.connectionGeneration].every(Number.isSafeInteger) ||
      count<=0 || balance.before-balance.after!==count || balance.after<0 || balance.openedAt>confirmedAt) return;
  const receipt:Transfer={realm:scope.realm,dimension:scope.dimension,connectionGeneration:scope.connectionGeneration,
    ...balance,item,count,confirmedAt,at,id:randomBytes(8).toString('hex'),claimed:false};
  const matches: MinecraftGoal[]=[];
  for (const g of goals) {
    if (pending.get(g)?.receipt.item===item) pending.delete(g);
    if (!applicable(g,receipt)) continue;
    pending.set(g,{receipt,plan:g.plan,revision:g.revision??1});
    matches.push(g);
  }
  if (!matches.length) return;
  return describe(receipt,matches.map(g=>'#'+g.slot).join('/'));
}

function describe(r:Transfer,slots:string) {
  return slots+' 入箱前随身 '+r.item+'×'+r.before+'，存×'+r.count+'到['+r.at+']，余'+r.after+
    '。不证明新采。核对用途和地点，仅一项目标可用 mc_goal milestone 第2步，附 judgment 和 evidenceId:"'+r.id+'"。勿重复采存。';
}

function current(g:MinecraftGoal,ctx:GoalProbeContext) {
  const link=pending.get(g),r=link?.receipt;
  if (!link || !r || r.claimed || link.plan!==g.plan || link.revision!==(g.revision??1) ||
      ctx.realm!==r.realm || ctx.dimension!==r.dimension || ctx.connectionGeneration!==r.connectionGeneration ||
      !(ctx.observedAt>=r.confirmedAt && ctx.observedAt-r.confirmedAt<=15*60_000) ||
      !applicable(g,r) || ctx.inventoryReady?.()!==true || ctx.world.inventoryReady?.()===false ||
      (ctx.world.inventory().get(r.item)??0)!==r.after) return;
  return r;
}

export function depositHint(g:MinecraftGoal,ctx:GoalProbeContext,item?:string) {
  const receipt=current(g,ctx);
  if (receipt && (!item || item===receipt.item)) return describe(receipt,'#'+g.slot);
}

/** Stage both steps on a copy. Failed, missing or unrelated judgments never
 * finalize the historical checkpoint. The real bag and live probe are untouched. */
export function prepareDepositJudgment(g:MinecraftGoal,id:string,ctx:GoalProbeContext,note:string) {
  const r=current(g,ctx);
  if (!r || r.id!==id || /未完成|未存|没存|尚未|等待|失败|\b(?:failed|pending|not yet)\b/iu.test(note)) return;
  for (const m of note.matchAll(/(?:存入|放入|存进|转存|入箱|存了|存×|\b(?:deposited|stored|stowed)\s+)\s*(\d+)/giu)) {
    if (Number(m[1])!==r.count) return;
  }
  const plan=structuredClone(g.plan), first=plan.steps[0]!;
  first.state='verified';
  first.completedAt=r.openedAt;
  first.evidence={observedAt:r.openedAt,realm:r.realm,dimension:r.dimension,connectionGeneration:r.connectionGeneration,
    verdict:'ok',results:[{verdict:'ok',text:'入箱前实测 '+r.item+'×'+r.before+'，非当前库存'}]};
  return {plan,commit(){
    r.claimed=true;
    g.plan=plan;
  }};
}
