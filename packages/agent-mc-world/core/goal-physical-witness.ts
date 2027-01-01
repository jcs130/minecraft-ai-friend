import type { GoalPlan, GoalProbeContext } from './goal-plan.ts';
import { arrivalHeight } from './goal-measurements.ts';
import { zhName } from './names.ts';
import { stockActionIssue, withdrawalHint, withdrawalRequest, type Withdrawal, type WithdrawalProof } from './goal-stock-actions.ts';

// A request for directions is not a request to meet. Only bind an explicit,
// single account, meal or container item. Never infer a player from a quote.
type Step = {do:string; judgment?:string|null};
type Action = Withdrawal | {kind:'meeting'; account:string} | {kind:'meal'; label:string};
export type PhysicalWitness = {observedAt:number; dimension:string} & (
  {kind:'meeting'; account:string; distance:number} |
  WithdrawalProof | {kind:'meal'; item:string; before:number; after:number}
);

const optional = /(?:是否|可否|能否|无需|不必|取消|择一|或者|或是|待定|[?？]|\b(?:or|whether|if|optional)\b)/iu;
// The obligation is a meeting, even if its first action is locating the
// player. Bind only a named participant in the step, never an account in a
// model-written progress note or a place name at a rendezvous point.
function meetingParticipant(text:string):string|undefined {
  const english=/^meet(?:\s+up)?(?:\s+with)?\s+([a-z0-9_]{3,16})(?:\s+in person)?[.!]?$/iu.exec(text);
  if(english) return english[1];
  const end=/\s*(?:当面|现场)?(?:会合|汇合|碰头|见面)[。.!]?$/u.exec(text);
  if(!end) return;
  const lead=text.slice(0,end.index).trim();
  const direct=/^(?:亲自|前去|过去|到场)?(?:与|跟|和)\s*([a-z0-9_]{3,16})$/iu.exec(lead);
  if(direct) return direct[1];
  const lookup=/^(?:查询|查明|确认|核实|核对|查看)\s*([a-z0-9_]{3,16})\s*的?(?:(?:当前|现在|最新|实时)的?)?(?:公开)?(?:位置|坐标)/iu;
  const located=lookup.exec(lead);
  if(located) {
    const travel=lead.slice(located[0].length);
    if (/^[, ]*(?:并|然后|后|再)[, ]*(?:再)?(?:前往|去|到场|赶去)?$/u.test(travel)) return located[1];
    return;
  }
  // The place following "所在" must be a location, not another addressee.
  const destination=/^(?:前往|赶到|去往|到达)\s*([a-z0-9_]{3,16})\s*所在的?/iu.exec(lead);
  if(!destination) return;
  const place=lead.slice(destination[0].length).trim().replace(/(?:后|并)?(?:与其|同其)?$/u,'').trim();
  if (/^(?:位置|地方|坐标|地点)$/u.test(place)) return destination[1];
  if (/^[\p{Script=Han}]{0,16}\s*\(\s*-?\d+\s*,\s*-?\d+\s*,\s*-?\d+\s*\)$/u.test(place) &&
      !/[与跟和替]/u.test(place)) return destination[1];
}

// Presence alone cannot turn "about to go meet" into completed work.
// Limit prospective wording to the meeting clause, not the next activity.
function stillOnWayToMeeting(note:string) {
  const parts=note.normalize('NFKC').split(/[。!?,;\n]/u);
  for(let i=parts.length-1;i>=0;i--) {
    const clause=parts[i]!.trim();
    if(!/(?:会合|汇合|碰头|见面|\bmeet(?:ing)?\b)/iu.test(clause))continue;
    return /(?:现去|现在去|正(?:在)?(?:前往|去|赶往|动身)|准备|打算|计划|下一步|接下来|稍后|马上去|这就去|将要).{0,64}(?:会合|汇合|碰头|见面)|\b(?:about to|on (?:my|the) way to|going to|will|planning to)\s+meet\b/iu.test(clause);
  }
  return false;
}

function action(step:Step):Action|undefined {
  const raw=step.do.trim();
  if (/箱|木桶|chest|barrel/iu.test(raw)) {
    const withdrawal=withdrawalRequest(raw.normalize('NFKC'));
    if (withdrawal) return withdrawal;
  }
  if (!/(?:会合|汇合|碰头|见面|吃|食用|进食|\b(?:meet|eat)\b)/iu.test(raw)) return;
  const text=raw.normalize('NFKC');
  if (optional.test(text) || /或|(?:备好|准备|约定|约好|商量|询问|讨论|记录|计划|尝试|安排)|\b(?:plan|arrange|prepare)\b/iu.test(text)) return;
  const account=meetingParticipant(text);
  if (account && !/^(?:npc|someone|the|party|friend|player|team)$/iu.test(account)) {
    return {kind:'meeting',account};
  }
  const meal=/^(?:自己|本人|先)?(?:吃掉?|食用|进食|eat\s+)\s*(?:[一1][个块份片只]|(?:one|a|an)\s+)?\s*([\p{Script=Han}]{2,9}?|[a-z][a-z0-9_]{1,63})(?:[ ,]*(?:补充?|恢复)(?:饱食度?|饥饿值?|体力))?[。.!]?$/iu.exec(text);
  if (meal && !/饱|东西|食物|口粮|饭|后|之前|然后|再|给|剩|完|需要|足够|备用|用完|[两三四五六七八九十]|^(?:something|food)$/iu.test(meal[1]!)) {
    return {kind:'meal',label:meal[1]!.toLowerCase()};
  }
}

const mealHint='要核实本人进食。背包只证明持有。吃指定食物用 judgment 核对成功进食和扣减；只求饱食度则改写为恢复饱食度，verify 用 status 的 food，已吃饱不要再吃。';
const meetingHint='要核实同世界会合。坐标、邀请和组队只说明意向。用 judgment 在可见且相距 6 格内登记，暂时找不到用 block 保留约定。';

export function physicalProbeIssue(step:Step):string|undefined {
  const request=action(step);
  return request?.kind==='meeting'?meetingHint:request?.kind==='withdrawal'?withdrawalHint:request?mealHint:undefined;
}

function validSample(w:PhysicalWitness|undefined,since:number,at:number) {
  return !!w && typeof w.dimension==='string' && !!w.dimension.trim() &&
    Number.isSafeInteger(w.observedAt) && w.observedAt>=since && w.observedAt<=at;
}

// Project just the witnessed fact. No packet UUID, player position, chat
// contents or arbitrary properties from a checkpoint are carried forward.
export function checkedWitness(step:Step,w:PhysicalWitness|undefined,since:number,at:number):PhysicalWitness|undefined {
  if (!w || !validSample(w,since,at)) return;
  const request=action(step);
  const {observedAt,dimension}=w;
  if (w.kind==='meeting' && request?.kind==='meeting' && w.account===request.account &&
      Number.isFinite(w.distance) && w.distance>=0 && w.distance<=6 && observedAt===at) {
    return {kind:'meeting',account:w.account,distance:w.distance,observedAt,dimension};
  }
  if (w.kind==='withdrawal' && request?.kind==='withdrawal' && w.source===request.source &&
      Array.isArray(w.at) && w.at.length===3 && w.at.every(Number.isSafeInteger) &&
      (!request.at || request.at.every((n,i)=>w.at[i]===n)) && typeof w.item==='string' &&
      /^[a-z][a-z0-9_]{0,63}$/u.test(w.item) && (request.label===w.item || request.label===zhName(w.item)) &&
      Number.isSafeInteger(w.before) && Number.isSafeInteger(w.after) && w.before>=0 && w.before<w.after) {
    return {kind:'withdrawal',source:w.source,at:[...w.at],item:w.item,before:w.before,after:w.after,observedAt,dimension};
  }
  if (w.kind==='meal' && request?.kind==='meal' && typeof w.item==='string' &&
      /^[a-z][a-z0-9_]{0,63}$/u.test(w.item) && (request.label===w.item || request.label===zhName(w.item)) &&
      Number.isSafeInteger(w.before) && Number.isSafeInteger(w.after) && w.after>=0 && w.before===w.after+1) {
    return {kind:'meal',item:w.item,before:w.before,after:w.after,observedAt,dimension};
  }
}

export function physicalJudgmentIssue(step:Step,note:string,at:number,w?:PhysicalWitness):string|undefined {
  const compound=stockActionIssue(step.do,false);
  if (compound) return compound;
  const request=action(step);
  if (!request) return;
  if (request.kind==='withdrawal') {
    if (!checkedWitness(step,w,0,at) || /没取|未取|没拿|未拿|取出失败|准备取|打算取|\b(?:not taken|will take)\b/iu.test(note)) return withdrawalHint;
    return;
  }
  if (request.kind==='meeting' && (stillOnWayToMeeting(note) ||
      /还没|尚未|未能|没见到|未会合|没碰头|未抵达|\bnot (?:yet )?met\b/iu.test(note))) return meetingHint;
  if (request.kind==='meal' && /没吃|未吃|未进食|未扣减|进食失败|\bnot eaten\b/iu.test(note)) return mealHint;
  if (!checkedWitness(step,w,0,at)) return request.kind==='meal'?mealHint:meetingHint;
}

// Look only at successful steps from the active body's readback history.
// Taking an item out of a chest, tossing it or claiming it was eaten never counts.
export function observePhysicalAction(step:Step,ctx:GoalProbeContext,since:number,at:number):PhysicalWitness|undefined {
  const request=action(step);
  if (!request) return;
  const dimension=ctx.dimension;
  if (request.kind==='meeting') {
    if (!Number.isFinite(ctx.observedAt) || Math.abs(at-ctx.observedAt)>1500 || ctx.observedAt<since) return;
    const distance=ctx.visiblePeerDistance?.(request.account);
    if (distance===undefined) return;
    return checkedWitness(step,{...request,distance,observedAt:at,dimension},since,at);
  }
  const skill=request.kind==='withdrawal'?'take':'eat';
  for (const report of ctx.productionReports?.()??[]) {
    if (!(report.at>=since && report.at<=at)) continue;
    for (const row of report.steps??[]) {
      const e=row.observedEffect;
      if (row.skill!==skill || row.outcome!=='ok' || !e || e.skill!==skill || e.dimension!==dimension ||
          e.schema!=='agent-mc-observed-effect/v1' || !e.changed.inventory || !e.before.inventory || !e.after.inventory) continue;
      const start=Date.parse(e.before.at),observedAt=Date.parse(e.after.at);
      if (!(start>=since && start<=observedAt && observedAt<=report.at)) continue;
      if (request.kind==='withdrawal') {
        if (!e.at || e.before.target?.name!==request.source || e.after.target?.name!==request.source) continue;
        const gained=Object.entries(e.after.inventory).filter(([id,n])=>n>(e.before.inventory![id]??0));
        if (gained.length!==1) continue;
        const [item,after]=gained[0]!;
        const witness=checkedWitness(step,{kind:'withdrawal',item,before:e.before.inventory[item]??0,after,
          source:request.source,at:e.at,observedAt,dimension},since,at);
        if (witness) return witness;
        continue;
      }
      const removed=Object.entries(e.before.inventory).filter(([id,n])=>n>(e.after.inventory![id]??0));
      if (removed.length!==1) continue;
      const [item,before]=removed[0]!;
      const witness=checkedWitness(step,{kind:'meal',item,before,after:e.after.inventory[item]??0,observedAt,dimension},since,at);
      if (witness) return witness;
    }
  }
}

// An explicit ascent in the goal title must survive decomposition into
// steps. Do not infer bounds from a survey, alternative, coordinate or range.
export function missingAscent(plan:GoalPlan,title:string):string|undefined {
  if (!/登高|登顶|攀登|登上|爬上|\b(?:ascend|climb)\b/iu.test(title) || optional.test(title) ||
      /或|寻找|勘察|调查|无需|计划|不要求|记录|拍摄地点|登高前|准备|估计|预计|打听/u.test(title)) return;
  const normalized=title.normalize('NFKC');
  const bounds=[...normalized.matchAll(/(?:^|[^A-Za-z0-9_])Y\s*(?:>=|≥)\s*(-?\d{1,5})(?![.\d])/giu)];
  if (bounds.length!==1 || /≤|<=|(?:\d)\s*[-~至到]\s*\d/u.test(normalized)) return;
  const y=Number(bounds[0]![1]);
  for (const step of plan.steps) {
    const threshold=arrivalHeight(step);
    if ((threshold?.atLeast && threshold.y>=y) ||
        step.verify?.some(p=>p.source==='position' && p.region.min[1]>=y)) return;
  }
  return '登高目标 Y≥'+y+' 缺高度核验。保留先前步骤，补一步 {"do":"登高","judgment":"到达 Y≥'+y+'"}，或用 position 核对目标区域。';
}