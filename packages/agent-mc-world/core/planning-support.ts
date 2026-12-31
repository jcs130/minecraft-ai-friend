import { isStepReady } from './goal-plan.ts';
import type { MinecraftGoal } from './goal-board.ts';
import { merchantInspection } from './merchant-interaction.ts';
import type { TaskReport } from './executor.ts';
import type { MinecraftAnalysisJobs } from './analysis-jobs.ts';
import type { MinecraftPlanAdvice, MinecraftPlanningPort, MinecraftPlanningRequest } from '../src/contracts/planning.ts';

type Position = MinecraftPlanningRequest['position'];
type Attempt = MinecraftPlanningRequest['attempts'][number];
type Focus = {
  scope: string;
  position: Position;
  goal?: MinecraftGoal;
  inventoryRegistry?: Readonly<Record<string,unknown>>;
  /** Complete, aggregated and settled. Undefined means unknown, never empty. */
  stock?(): [string, number][] | undefined;
};
export type PlanningEvidence = { goal: MinecraftGoal } | { report: TaskReport }
  | { refused: { skill: string; reason: string; code?: string; goalSlot?:number } };

const TEMPORARY = /queue\.pending|already-engaging|already-escaping|\.cooldown|respawn_pending|inventory\.unconfirmed|RATE_LIMITED|AUTH_|busy/i;
const PRIVATE_OR_URGENT = /^(?:chat|tell|control|attack|shoot|flee|eat|drink|wait|observe|probe|look|escape|command|respawn|stop)$/;
const INTERACTION = new Set(['use', 'menu_click', 'menu_close', 'interact']);
const family = (s:string) => INTERACTION.has(s) ? 'interact' : s;
const near = (a:Position,b:Position) => Math.hypot(a[0]-b[0],a[2]-b[2]) <= 24 && Math.abs(a[1]-b[1]) <= 12;

function clean(value: string, max: number): string {
  return value.replace(/§./g, '').replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/(?:player:[a-z0-9_]{2,32}|@[a-z0-9_]{3,32})/gi,'目标玩家')
    .replace(/(?:私聊|私信|密钥|凭证码|密码|口令|验证码|聊天记录|sessionid|authorization|sessdata)\s*[:：= ].*$/gi,'…')
    .replace(/(?:https?:\/\/|(?:^|\s)\/(?:msg|tell|login|register|auth|w)\b|(?:secret|password|token|bearer|api[_-]?key)\s*[:= ]|sk-)[^\n]*/gi, '…')
    .replace(/\b(?:[0-9]{1,3}\.){3}[0-9]{1,3}(?::\d+)?\b|\b[\w-]{28,}\b/g,'…')
    .replace(/\s+/g,' ').trim().slice(0,max);
}
function attemptOf(event: PlanningEvidence): Attempt | undefined {
  if ('goal' in event) return;
  if ('report' in event) {
    const task = event.report;
    if (task.hurt) return;
    if (task.kind==='done') {
      const last=task.steps?.at(-1);
      const observed=last?.observation;
      if (last?.skill==='use' && last.outcome==='ok' && merchantInspection(observed)) {
        return {id:task.taskId,skill:'use',code:'merchant.inspection-only',
          blocked:'只打开并关闭交易窗口，未提交交易。菜单槽与报价序号不能互换，重复查看不能证明成交。'};
      }
      return;
    }
    if (task.kind !== 'blocked' && task.kind !== 'partial') return;
    const failed = task.steps?.find(s=>s.outcome==='fail'||s.outcome==='partial');
    const skill = failed?.skill ?? task.lastSkill;
    if (!skill || PRIVATE_OR_URGENT.test(skill) || TEMPORARY.test(failed?.code ?? '')) return;
    const reason = failed?.why || failed?.detail?.text || task.text;
    return { id:task.taskId, skill, blocked:clean(reason, 188), code:failed?.code ? clean(failed.code,42) : undefined };
  }
  const {skill,reason,code} = event.refused;
  if (PRIVATE_OR_URGENT.test(skill) || TEMPORARY.test(code ?? '') || !/^[a-z_]{2,32}$/.test(skill)) return;
  return { skill, blocked:clean(reason, 188), code:code ? clean(code,42) : undefined };
}

function stamp(goal?: MinecraftGoal): string {
  return goal ? JSON.stringify([goal.slot, goal.at, goal.revision??1, goal.evidenceScope, goal.status??'active',
    goal.progress?.current,goal.lastProgressAt,goal.plan.steps.map(s=>s.state)]) : '';
}
export function complexMinecraftGoal(goal:MinecraftGoal):boolean {
  if ((goal.status && goal.status!=='active') || goal.recheckHold) return false;
  const steps = goal.plan.steps.filter(s=>s.state==='pending');
  return steps.length>=3 || (steps.length>=2 && (!!goal.blueprint || !!goal.evidenceScope ||
    steps.some(step=>step.dependsOn?.length || step.verify?.some(v=>v.source==='path' || v.source==='blueprint'))));
}
/** Read the first actionable exact lower bound against the complete local
 * inventory, before selecting samples for the advisor. No chest / aggregate
 * inference and no promotion of an inventory check to a completed task. */
function carriedCheck(focus: Focus, stock: [string,number][] | undefined): string | undefined {
  const plan = focus.goal?.plan;
  if (!plan || !focus.inventoryRegistry) return;
  const i = plan.steps.findIndex(step => step.state === 'pending');
  const verify = plan.steps[i]?.verify;
  const probe = verify?.length === 1 ? verify[0] : undefined;
  if (probe?.source !== 'inventory' || probe.count.op !== '>=' || !isStepReady(plan, i)) return;
  const item = probe.item.replace(/^minecraft:/u, '');
  const floor = probe.count.n;
  if (!Number.isSafeInteger(floor) || floor < 1 || !/^[a-z][a-z0-9_]{0,63}$/u.test(item) ||
      !Object.hasOwn(focus.inventoryRegistry, item)) return;
  const count = stock?.find(([id]) => id === item)?.[1] ?? 0;
  if (!stock || !Number.isSafeInteger(count) || count < 0)
    return item+' 随身未核实，目标至少'+floor;
  return item+' 实有'+count+'，目标至少'+floor+'，'+(count < floor ? '还差'+(floor-count) : '已够');
}
function goalSummary(g: MinecraftGoal, carried?: string): MinecraftPlanningRequest['goal'] {
  const pending = g.plan.steps.filter(s=>s.state==='pending').slice(0,4);
  return { slot:g.slot,revision:g.revision??1,description:clean(g.text,160),
    pending:pending.map(step=>clean(step.do,88)),
    checks:pending.map((step,i)=>i===0 && carried
      ? (carried+'。数量由本地核算，建议只说做法。').slice(0,108)
      : clean(step.verify?.length ? JSON.stringify(step.verify) : step.judgment || '待验',108)),
    ...(g.progress ? {progress:{current:g.progress.current,total:g.progress.total}} : {}) };
}
export function renderPlanAdvice(plan:MinecraftPlanAdvice, carried?:string): string {
  const line=(s:string) => {
    if (typeof s !== 'string' || !s.trim() || s.length>340 || /(?:https?:\/\/|^\s*\/|<\|[a-z]|[\u0000-\u0008])/i.test(s))
      throw Error('Invalid planning reply');
    const safe=clean(s,190);
    if (!safe || safe==='…') throw Error('Empty planning reply');
    if (carried) {
      // Keep tactics and independent checks, not quantities guessed by a model.
      const qualitative = safe.split(/(?<=[，。！？；])/u).filter(part =>
        !/(?:缺[口少]?|还差|尚差|还需|需补|余量|实有|随身有|库存有|补齐|不足|shortfall|missing|deficit)\s*(?:为|有|是|约|只剩|[:：])?\s*[0-9０-９零〇一二三四五六七八九十百千万两]/iu.test(part)
      ).join('').trim();
      return qualitative || '按随身读数复核。';
    }
    return safe;
  };
  const observed = carried ? '[首步随身核对] '+carried+'。' : '';
  return observed+'[备选方案，未执行、未验收] '+line(plan.next)+' 核验：'+line(plan.verify)+' 若不通：'+line(plan.alternative);
}

/** Records only unresolved game observations. A passive read, a timeout, or
 * an accepted order is never evidence that the obstacle has cleared. */
export class MinecraftPlanningSupport {
  private attempts = new Map<string, { at:number; atFeet:Position; stamp:string; rows:Attempt[]; episode:symbol }>();
  private scope = '';
  private recent = new Map<string, number>();
  private lastRequest?: number;

  reset(): void { this.scope=''; this.attempts.clear(); this.recent.clear(); }

  consider(event: PlanningEvidence, jobs: MinecraftAnalysisJobs, port: MinecraftPlanningPort,
    read:()=>Focus|undefined, now=Date.now()) {
    const attempt=attemptOf(event);
    if (!attempt && 'report' in event && event.report.kind==='done') {
      if (event.report.progress?.workObservation==='changed' || event.report.steps?.some(step=>step.outcome==='ok')) {
        for(const step of event.report.steps??[]) if(step.skill && step.outcome==='ok')this.attempts.delete(family(step.skill));
      }
      return;
    }
    if (!attempt && (!('goal' in event) || !complexMinecraftGoal(event.goal))) return;
    const sample=read();
    if (!sample?.scope) return;
    const {scope,position,goal}=sample;
    if ('refused' in event && event.refused.goalSlot!==undefined && event.refused.goalSlot!==goal?.slot) return;
    if (!goal && attempt?.code==='merchant.inspection-only') return;
    if(this.scope!==scope){this.reset();this.scope=scope;}
    const anchor=stamp(goal);
    let rows: Attempt[]=[];
    let group: string|undefined;
    let episode=Symbol();
    if (attempt) {
      group=family(attempt.skill);
      const prev=this.attempts.get(group);
      if (prev && now>=prev.at && now-prev.at<120_000 && prev.stamp===anchor && near(prev.atFeet,position)) {
        if (attempt.id!==undefined && prev.rows.some(r=>r.id===attempt.id)) return;
        episode=prev.episode;
        rows=prev.rows.slice(-2);
      }
      rows.push(attempt);
      this.attempts.set(group,{at:now,atFeet:position,stamp:anchor,rows,episode});
      if (this.attempts.size>64) this.attempts.delete(this.attempts.keys().next().value!);
      if(rows.length<2) return;
    } else if (!('goal' in event) || !goal || stamp(event.goal)!==anchor) return;
    // Reading offers is useful work. Escalate only if the episode also
    // contains a real obstacle, not just two successful inspections.
    if (attempt && rows.every(row=>row.code==='merchant.inspection-only')) return;
    const trigger=attempt ? 'repeated-block' : 'complex-goal';
    // A new id/error string must not repeatedly bill for the same local problem.
    const key=JSON.stringify([trigger,goal?.slot,goal?.at,group??goal?.revision]);
    if (jobs.hasActive('planning') || (this.lastRequest !== undefined && now-this.lastRequest<60_000)
        || now-(this.recent.get(key)??-Infinity)<300_000) return;
    const stock=sample.stock?.();
    const carried=carriedCheck(sample,stock);
    const bucket=group;
    const current=()=>{
      try {
        const snap=read();
        return !!snap && this.scope===scope && snap.scope===scope && stamp(snap.goal)===anchor &&
          near(position,snap.position) && (!bucket || this.attempts.get(bucket)?.episode===episode) &&
          (!carried || carriedCheck(snap,snap.stock?.())===carried);
      } catch { return false; }
    };
    const input:MinecraftPlanningRequest={ trigger,position, attempts:rows,
      ...(goal ? {goal:goalSummary(goal,carried)} : {}), sampledStock:stock?.slice(0,16) };
    const job=jobs.submit({kind:'planning',scope,subject:trigger,deadlineMs:24_000,current,
      run:async signal=>{
        try { return renderPlanAdvice(await port(input,signal),carried); }
        catch { throw Error('本次规划不可用，保留原目标和现场回执。'); }
      }});
    if ('error' in job || job.reused) return;
    this.lastRequest=now;
    this.recent.set(key,now);
    if (this.recent.size>32) this.recent.delete(this.recent.keys().next().value!);
    return {jobId:job.receipt.jobId,trigger,from:attempt?.id};
  }
}
