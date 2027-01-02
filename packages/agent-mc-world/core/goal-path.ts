import type { ObservedEffect } from '../src/contracts/observed-effect.ts';
import type { MinecraftGoal } from './goal-board.ts';
import type { GoalPlan } from './goal-plan.ts';
import type { PathProbe } from './path-proof.ts';

type GoalPlanStep=GoalPlan['steps'][number];

const connection=/(?:连通|连接|接通|贯通|通往|铺通|修通|打通|接到|通到|直达|连续(?:可走的?|的?)?(?:路面|步道|小径)|\bconnect(?:ed|ing|s)?\b)/iu;
const route=/(?:小径|步道|步行道|栈道|道路|路面|通路|通道|小路|石路|桥面|铺路|修路|筑路|\b(?:road|path|walkway|trail)\b)/iu;
const construct=/(?:铺设?|修建|修通|建造|搭建|修筑|铺砌|修好|修路|筑路|搭桥|\b(?:build|pave|construct|lay)\b)/iu;
// "Fix a missing span" is a delivery even if the plan avoids "build".
// Keep partial maintenance, passive surveys and ordinary hiking separate.
const repairSpan=/(?:修复|抢修|修补|填补|补齐|补路|补(?:上|好)?(?:圆石|石砖|木板)?路面|恢复通行|\b(?:repair|restore|reconnect)\b)/iu;
const traverse=/(?:逐格(?:实地)?(?:走通|验走|验证通行|实走)|全程(?:步行验收|实走|验走)|连续(?:实走|验走)|沿(?:蓝图|铺面|路面)(?:逐格|连续)?(?:实走|走通|验走)|分段(?:逐格)?(?:验走|实走)|\bwalk (?:the )?(?:entire|full) (?:path|road|trail)\b)/iu;
const question=/(?:是否|能否|可否|能不能|有没有|勘测|勘察|选址|可行性|\b(?:whether|survey|check if)\b)/iu;
const quota=/(?:铺|搭建|修建|放置|铺砌|搭设|建造)[^\d，。；]{0,14}(\d{1,3})\s*格/u;
const fieldGuide='道路用 verify:{source:"path",dimension:"当前世界键",at:[x,y,z],to:[x,y,z],is:"cobblestone",minCells:5}，填实际两端路面与铺材。先勘察实际地点。窄路可用 mc_blueprint plan:{kind:"road",key:"trail",width:1,from:起点,to:终点} 沿坡规划。';

export function pathProbes(plan:GoalPlan):PathProbe[] {
  return plan.steps.flatMap(s=>s.verify?.filter((p):p is PathProbe=>p.source==='path') ?? []);
}

// A previous read may have been copied verbatim into a later revision.
// Recognize only our own exact trailing label, not arbitrary user notes.
export function stepIntent(step:GoalPlanStep):string {
  const p=step.verify?.[0];
  if (step.verify?.length!==1 || p?.source!=='path') return step.do;
  const label=' · '+pathContract(p);
  const suffix=label+' · 先到起点核实铺材和净空';
  const extra=step.do.endsWith(suffix) ? suffix : step.do.endsWith(label) ? label : '';
  return extra && step.do.length>extra.length ? step.do.slice(0,-extra.length) : step.do;
}

/** A path is a surface test and never observes the traveller. Only intercept
 * new, unambiguous mismatches. Do not reinterpret a survey, a walk or an
 * existing route commitment as a mere visit. */
export function arrivalPathStep(title:string, step:GoalPlanStep):PathProbe|undefined {
  const p=step.verify?.[0];
  if (step.verify?.length!==1 || p?.source!=='path' || p.walk) return;
  const action=stepIntent(step).trim();
  if (!/^(?:先|再|然后|接着|步行|跑步|沿途)?(?:赶往|赶到|前往|抵达|到达|走到|移动到|返回|回到|去往|(?:go to|walk to|travel to|arrive at|reach|return to)\b)/iu.test(action)) return;
  const subject=objectiveTitle(title).split(/[。；;！!\n]/u,1)[0]!;
  const intent=subject+' '+action;
  if (route.test(intent) || connection.test(intent) || construct.test(intent) || traverse.test(intent) ||
      /桥|路段|铺材|实走|验走|起点|终点|勘察|勘测|通行|检查沿途|\b(?:bridge|surface|route|survey|paving)\b/iu.test(intent)) return;
  return p;
}

export function addedArrivalPathIssue(title:string, plan:GoalPlan, previous?:GoalPlan) {
  const old=previous ? pathProbes(previous) : [];
  for (const [i,step] of plan.steps.entries()) {
    const p=arrivalPathStep(title,step);
    if (!p || old.some(prior=>sameEndpoints(prior,p))) continue;
    return '第 '+(i+1)+' 步只说到达。path 验铺材连通，不能证明本人到场。当前站位用 source:"position"、region:[[x1,y1,z1],[x2,y2,z2]] 和 dimension；离开后保留到场回执用 judgment。确需查路面请说明路段。';
  }
}

function span(p:PathProbe) {
  return Math.max(p.minCells,1+Math.abs(p.at[0]-p.to[0])+Math.abs(p.at[2]-p.to[2]));
}
export function sameEndpoints(a:PathProbe,b:PathProbe) {
  const eq=(x:number[],y:number[])=>x.every((v,i)=>v===y[i]);
  return a.dimension===b.dimension && ((eq(a.at,b.at)&&eq(a.to,b.to)) || (eq(a.at,b.to)&&eq(a.to,b.at)));
}
export function lostPathProbe(previous:GoalPlan,next:GoalPlan) {
  const requested=pathProbes(next);
  return pathProbes(previous).find(p=>!requested.some(n=>sameEndpoints(n,p) && n.is===p.is && n.minCells>=p.minCells &&
      (!p.walk || (n.walk && n.at.join(',')===p.at.join(',')))));
}
/** A stand-alone survey inherited by a mixed plan may move behind the
 * independent work when the owner explicitly revises it. Treat an omitted
 * check as deferred, never as permission to delete it or to carry its result.
 * Unknown dependency, construction, changed path and walk contracts fail closed. */
export function deferredSurvey(goal: MinecraftGoal, title: string, next: GoalPlan, world: string): GoalPlanStep | undefined {
  const previous = goal.plan.steps;
  if (previous.length < 2 || !next.steps.length || next.steps.some(s => s.verify?.length)) return;
  const measured = previous.filter(s => s.verify?.length);
  const audit = measured[0];
  if (!audit || measured.length !== 1 || audit.verify?.length !== 1) return;
  const p = audit.verify[0];
  if (p?.source !== 'path' || p.walk || p.dimension !== world) return;
  // Only a single unqualified survey. A promise to fix the road, reach
  // an endpoint or certify a journey must never move implicitly.
  if (!/^(?:(?:再|重新)?(?:核验|验证|复核|核对|检查|确认)(?:旧|原|现有)?(?:[\p{Script=Han}]{0,6})(?:路|径|道|桥)(?:是否)?连通(?:性)?|(?:verify|check) (?:the )?(?:road|path|trail) connectivity)$/iu.test(audit.do.trim())
      || /建|修|补|改|拆|铺|造|搭|绕|走|通过|到达/u.test(audit.do)) return;
  // A direction of travel is not a dependency on a constructed road.
  // Remove only generic route-choice phrases. Named roads, contracts or
  // explicit sequencing still veto rescheduling an independent inspection.
  const withoutTransit=(text:string)=>text.replace(/(?:沿|循|选择|另寻|换用)(?:安全|可达|可行){1,2}路线/gu,'');
  for (const text of [goal.text, title]) {
    const primary = withoutTransit(text).split(/[。；;！!\n]/u,1)[0]!;
    if (!primary.trim() || route.test(primary) || connection.test(primary) || /路|桥/u.test(primary) || commitsConstruction(text)) return;
  }
  const steps = [...previous, ...next.steps];
  for (const s of steps) {
    if (s.id || s.dependsOn?.length || s.state !== 'pending') return;
    if (s === audit) continue;
    const text = withoutTransit(s.do + ' ' + (s.judgment ?? ''));
    if (route.test(text) || connection.test(text) || construct.test(text)
        || /路|桥|起点|终点|前置|第[一二三四五六七八九十\d]+步|(?:核验|复核|验收|检查)后/u.test(text)) return;
  }
  if (!next.steps.some(n => previous.some(s => s !== audit && s.do === n.do))) return;
  return {do:audit.do, verify:[structuredClone(p)], state:'pending', judgment:null, evidence:null, completedAt:null};
}

export function overlapsPath(a:GoalPlan,b:GoalPlan,previous?:GoalPlan) {
  const old=previous ? pathProbes(previous) : [];
  const added=pathProbes(b).filter(n=>!old.some(p=>sameEndpoints(p,n)));
  return added.length>0 && pathProbes(a).some(p=>added.some(n=>sameEndpoints(p,n)));
}

// Checking whether a span exists is not a personal traversal. Permit
// a strictly stronger, stand-alone inspection next to a physical check
// embedded in another job. Both retain their own evidence and revision.
export function separateWalkCheck(title:string, plan:GoalPlan) {
  const step=plan.steps[0], p=step?.verify?.[0];
  return plan.steps.length===1 && step?.verify?.length===1 && p?.source==='path' && p.walk &&
    !commitsConstruction(objectiveTitle(title)) && !commitsConstruction(step.do) ? p : undefined;
}

/**
 * A walk can require preparation. Admit it alongside a legacy mixed job
 * only when the caller commits to the entire unique existing deck, in
 * order, and cannot gain construction or delivery credit. Never copy the
 * survey's status or weaken either contract.
 */
export function maintenanceWalk(existing: readonly MinecraftGoal[], plan: GoalPlan, dimension: string,
  length: (p:PathProbe)=>number|undefined): PathProbe|undefined {
  const terminal=plan.steps.at(-1);
  const p=terminal?.verify?.[0];
  if (plan.steps.length<2 || terminal?.verify?.length!==1 || p?.source!=='path' || !p.walk ||
      p.dimension!==dimension || plan.steps.some(s=>s.id || s.dependsOn?.length ||
        (s!==terminal && (!s.judgment || s.verify?.length)))) return;
  const overlaps=existing.filter(g=>overlapsPath(g.plan,plan));
  if (overlaps.length!==1) return;
  const job=overlaps[0]!;
  if (job.blueprint || job.projectId || job.siteId || job.structureId || job.evidenceScope ||
      job.delivery || job.progress || job.kind==='build' || job.kind==='建造' ||
      job.plan.steps.length===1 || !job.plan.steps.some(s=>!s.verify?.length) ||
      !roadPlanIssue(job.text,job.plan)) return;
  const previous=pathProbes(job.plan);
  const prior=previous[0];
  if (previous.length!==1 || !prior || prior.walk || prior.is!==p.is || prior.minCells>p.minCells ||
      prior.at.join()!==p.at.join() || length(p)!==p.minCells) return;
  return p;
}

// Older boards may have a declaration-only walk and a connectivity
// survey buried in another task. Permit *strengthening* the former, never
// importing progress. Only an explicit ordered pair in that original job
// can identify the single survey. No fuzzy project or title association.
export function legacyWalkContract(g:MinecraftGoal, list:readonly MinecraftGoal[], world?:string|null):PathProbe|undefined {
  if (!world || g.blueprint || g.projectId || g.siteId || g.structureId || g.evidenceScope ||
      g.delivery || g.progress || g.target || g.plan.steps.some(s=>s.verify?.length) ||
      !route.test(g.text) || !traverse.test(g.text) || !roadPlanIssue(g.text,g.plan)) return;
  const pairs=new Set<string>();
  for(const s of [g.text,...g.plan.steps.map(s=>s.do)]) {
    const pts=[...s.matchAll(/[（(\[]\s*(-?\d+)[，,\s]+(-?\d+)[，,\s]+(-?\d+)\s*[）)\]]/gu)];
    if(pts.length===2) pairs.add(pts.map(m=>m.slice(1).map(Number).join(',')).join('>'));
  }
  if(pairs.size!==1) return;
  const matches=list.filter(other=>other.slot!==g.slot).flatMap(other=>
    pathProbes(other.plan).filter(p=>world===p.dimension && pairs.has(p.at.join(',')+'>'+p.to.join(',')))
      .map(p=>({other,walk:{...p,walk:true as const}})));
  if(matches.length!==1) return;
  const {other,walk}=matches[0]!;
  if (other.blueprint || other.siteId || other.structureId || other.projectId || other.evidenceScope ||
      other.plan.steps.length===1 || !other.plan.steps.some(s=>!s.verify?.some(v=>v.source==='path')) ||
      pathProbes(other.plan).some(p=>sameEndpoints(p,walk) && p.walk)) return;
  return walk;
}

export function pathConflict(existing:GoalPlan, incoming:GoalPlan, walk?:PathProbe) {
  if (!overlapsPath(existing,incoming)) return false;
  if (!walk || existing.steps.length===1 || !existing.steps.some(step=>!step.verify?.some(p=>p.source==='path'))) return true;
  return pathProbes(existing).some(p=>sameEndpoints(p,walk) &&
    (p.walk || p.is!==walk.is || walk.minCells<p.minCells));
}

// Historical boards can contain a verified single cell for a multi-cell build.
// It is not a progress witness, even if the inspected cell already existed.
export function incompleteBlockCheck(step:GoalPlanStep):boolean {
  const checks=step.verify;
  if (!checks?.length || !checks.every(p=>p.source==='block')) return false;
  const n=Number(quota.exec(step.do)?.[1]);
  return n>new Set(checks.map(p=>p.at.join(','))).size;
}

// A survey qualifies only the work in its own clause. Otherwise adding
// "check whether ..." after a construction commitment silently waives proof.
function commitsConstruction(text: string): boolean {
  return text.split(/[，,。；;！!\n]|\band then\b/iu).some(clause =>
    construct.test(clause) && !question.test(clause));
}

/** Do not let a progress narrative move either endpoint of a registered road.
 * Only the title may carry an appended historical report. Require both exact
 * anchors together before it; steps and explicit new promises remain strict. */
function pastCheckpoint(title:string, offset:number, paths:PathProbe[]) {
  const start=title.lastIndexOf('。',offset)+1;
  if (!start) return false;
  const clause=title.slice(start,offset);
  if (/(?:目标|起点|终点|新路|支线|另|准备|计划|继续|接下来|再|将|要|应|需|须|务必|请|从|到达)/u.test(clause)) return false;
  const sentence=title.slice(start).split(/[。；;！!\n]/u,1)[0]!;
  if (!/(?:已经|已铺|铺完|已到|实测|进度|目前|曾经|已修|有踏点|已走)/u.test(sentence)) return false;
  return title.slice(0,start).split(/[。；;！!\n]/u).some(s=>{
    const coords=new Set(Array.from(s.matchAll(/[（(\[]\s*(-?\d+)[，,\s]+(-?\d+)[，,\s]+(-?\d+)\s*[）)\]]/gu),
      m=>m.slice(1).map(Number).join(',')));
    return paths.some(p=>coords.has(p.at.join(',')) && coords.has(p.to.join(',')));
  });
}

// A separate, closed aside following a non-construction objective does
// not create a second project. Never drop an actual step or a registered
// path probe. Standalone claims and mixed/new commitments still need proof.
const closedRoadAside = /^(?:原有?|旧|此前的?|之前的?|上次的?)?(?:修路|铺路|(?:圆石|石砖|木板)?(?:小径|道路|小路|石路|步道|栈道|路面|路))已(?:经)?(?:验收(?:通过)?并?)?(?:完成|完工|结案|收尾|验收通过)$/u;
function objectiveTitle(title:string):string {
  const clauses=title.split(/[。；;！!\n]/u);
  const primary=clauses[0]!.trim();
  if (!primary || route.test(primary) || construct.test(primary) || connection.test(primary)) return title;
  const current=clauses.filter((c,i)=>i===0 || !closedRoadAside.test(c.trim()));
  if (current.length===clauses.length) return title;
  const stripped=current.join('。');
  return route.test(stripped) || construct.test(stripped) ? title : stripped;
}

export function roadPlanIssue(title:string, plan:GoalPlan):string|undefined {
  title=objectiveTitle(title);
  const paths=pathProbes(plan);
  const steps=plan.steps.map(s=>s.do+' '+(s.judgment??''));
  // "Stepped onto the next block" is route history, not a one-block
  // construction contract. An exception must be the actual one-cell job.
  const single=plan.steps.length===1 && !connection.test(title) && !connection.test(steps[0]!) &&
    /(?:补|铺|修|放置|铺设|修补|替换|修复)(?:好|齐|上|最后)?\s*(?:一|单|1)\s*格/u.test(title);
  const built=route.test(title) && commitsConstruction(title) && !single;
  // A collaboration title such as “共同搭桥” alone describes no specific
  // span. Checking a settlement receipt is distinct from certifying a road.
  const roadTask=route.test(title) || /(?:搭桥|桥梁|\bbridge\b)/iu.test(title);
  // Classify the work separately from its narrative or later survey.
  // A diagnostic subtask ("check whether...") cannot downgrade a build.
  const spanWork = plan.steps.some(s => commitsConstruction(s.do)
    && (route.test(s.do) || roadTask) && !single && (connection.test(s.do) || connection.test(title) ||
      /(?:分段|两端|整段|全段|沿途|起点|终点|折返|连续铺)/u.test(s.do)));
  const clauses=[title,...steps].flatMap(s=>s.split(/[，,。；;！!\n]/u));
  const promised=(re:RegExp)=>clauses.some(c=>re.test(c) && !question.test(c) &&
    !/(?:无需|不必|不需|不用|暂不|放弃|不要|不要求|不执行|跳过|取消|禁止)[^，,。；;！!\n]{0,8}(?:验走|走通|实走|follow_route|修复|修补|补路)/iu.test(c));
  const journey=(roadTask || steps.some(s=>route.test(s))) && promised(traverse);
  const repair=roadTask && !single && promised(repairSpan) &&
    (connection.test(title) || steps.some(s=>connection.test(s)) || /(?:两端|低端.*高端|起点.*终点)/u.test(title));
  const required=built || spanWork || repair || journey || (roadTask && steps.some(commitsConstruction) && steps.some(s=>connection.test(s))) ||
    steps.some(s=>route.test(s) && commitsConstruction(s) && connection.test(s));
  const weak=plan.steps.find(incompleteBlockCheck);
  if (weak) return '一处读数不能证明整段或多格成果。'+(required ? fieldGuide : '逐格 verify，或以实际施工回执核对数量。');
  if (journey && (!paths.length || paths.some(p=>!p.walk))) return '承诺逐格验走须用 walk:true，检查连通或文字判定不算走通。'+fieldGuide.replace('minCells:5','minCells:5,walk:true');
  if (required && !paths.length) return fieldGuide;
  if (paths.length>4) return '每个目标最多核对 4 段路面，长距离按阶段推进。';
  if (required && paths.length) {
    // Segment proofs are composable only at a shared, identically
    // scoped surface block. Disjoint work orders need separate goals.
    const connected=new Set([paths[0]!]);
    for (const a of connected) for (const b of paths) {
      if (a.dimension===b.dimension && a.is===b.is && [a.at,a.to].some(p=>
        [b.at,b.to].some(q=>p.every((v,i)=>q[i]===v)))) connected.add(b);
    }
    if (connected.size!==paths.length)
      return '分段铺路须共享实际路面端点（含高度和铺材）。不相连的片段不能合计为通路。';
    const words=[title,...steps];
    const min=Math.max(...words.map(s=>Number(quota.exec(s)?.[1]??0)));
    if (min>0 && !paths.some(p=>span(p)>=min)) return '单段验收不足 '+min+' 格。'+fieldGuide;
    // A supplied surface anchor cannot be exchanged for a parallel route on another floor.
    for (const [index,s] of words.entries()) {
      for (const m of s.matchAll(/(?:从(?:低端|高端)?|起点|终点|低端|高端|铺到|铺至|接到|通到)\s*[:：]?\s*[（(\[]\s*(-?\d+)[，,\s]+(-?\d+)[，,\s]+(-?\d+)\s*[）)\]]/gu)) {
        if (index===0 && /^铺[至到]/u.test(m[0]) && pastCheckpoint(title,m.index,paths)) continue;
        if (!paths.some(p=>[p.at,p.to].some(end=>end.every((n,i)=>n===Number(m[1+i])))))
          return '声明的路面端点 '+m[0]+' 与实际核验坐标不符。'+fieldGuide;
      }
    }
  }
}

// A negative answer is valid for a survey, not for a promise to make a
// connection. Read the final result, not an earlier failed attempt.
export function unresolvedConnection(step:GoalPlanStep,note:string):boolean {
  const criterion=step.judgment??'';
  const expects=connection.test(criterion) && !question.test(criterion) ||
    connection.test(step.do) && !question.test(step.do) && !question.test(criterion);
  if (!expects) return false;
  let open=false;
  for (const part of note.normalize('NFKC').split(/[，,。;！!\n]|(?:但是?|随后|后来|最终|\bbut\b)/iu)) {
    if (/(?:未|没(?:有)?|不能|无法|还差|尚缺|不)(?:能|与|和|到|完全|成功|实际|真正|直接|顺利|把|将|接上|铺到|修到)?.{0,24}(?:连通|连接|接通|贯通|通往|铺通|修通|打通|接上|抵达|接到|通到)|(?:仍|还|尚)(?:有|剩|差).{0,8}(?:断点|缺口|没铺)|(?:道路|路面|小径|路线|中间)(?:仍|还)?(?:未通|断开|不通)|\b(?:disconnected|incomplete|(?:not|never|doesn't|cannot|failed to) (?:yet )?(?:connected|connect|reach|joined))\b/iu.test(part)) open=true;
    else if (/(?:现已|已经|已|成功|终于)(?:经|完全|顺利)?(?:连通|连接|接通|贯通|铺通|修通|打通|接上|通到)|\bnow connected\b/iu.test(part)) open=false;
  }
  return open;
}

/** Same binding on reads and handoffs. The text of a step is not its proof. */
export function pathContract(p: PathProbe) {
  return 'path ' + p.dimension + ' [' + p.at.join(',') + ']→[' + p.to.join(',') + '] ' + p.is + ' ≥' + p.minCells + '格' + (p.walk?'，需沿铺面验走':'');
}

/** A deliberate trip to a registered endpoint changes which project is
 * in focus. It never verifies a route or advances a milestone. Keep at most
 * one recent visit; ambiguous anchors, provisional targets and other worlds
 * cannot take focus. */
export type PathVisit = {
  scope:string; at:number; slot:number; revision:number; created:number;
  path:PathProbe; end:0|1; crossed:boolean;
};
type Arrival = {skill?:string; outcome:string; observedEffect?:ObservedEffect};

export function bindPathVisit(
  previous:PathVisit|undefined, goals:readonly MinecraftGoal[], steps:readonly Arrival[],
  scope:string, dimension:string, now:number,
): PathVisit|undefined {
  if (!scope || !dimension || !Number.isFinite(now)) return;
  let last=previous && previous.scope===scope && now>=previous.at && now-previous.at<600_000 ? previous : undefined;
  for(const step of steps) {
    const e=step.observedEffect;
    if (!e || step.skill!=='goto' || step.outcome!=='ok' || e.skill!==step.skill ||
        e.schema!=='agent-mc-observed-effect/v1' || e.dimension!==dimension || !e.at ||
        !e.changed.position || e.status!=='changed' || !e.after.position) continue;
    const destination=e.at, feet=e.after.position;
    const matches:PathVisit[]=[];
    for (const g of goals) {
      if (g.status==='blocked'||g.status==='paused' || !g.plan?.steps.length) continue;
      for (const s of g.plan.steps) {
        if (s.state!=='pending'||s.blocker) continue;
        for (const p of s.verify ?? []) {
          if (p.source!=='path'||p.dimension!==dimension) continue;
          for (const i of [0,1] as const) {
            const [x,y,z]=i===0?p.at:p.to;
            if (x!==destination[0] || z!==destination[2] || ![y,y+1].includes(destination[1]) ||
               !(Math.hypot(feet[0]-x-.5,feet[1]-y-1,feet[2]-z-.5)<=2.5)) continue;
            const revision=g.revision ?? 1;
            const same=last && last.slot===g.slot && last.created===g.at && last.revision===revision &&
              last.path.is===p.is && sameEndpoints(last.path,p);
            matches.push({scope,at:now,slot:g.slot,created:g.at,revision,path:p,end:i,
              crossed:!!(same && last && (last.crossed||last.end!==i))});
          }
        }
      }
    }
    if (matches.length) last=matches.length===1 ? matches[0] : undefined;
  }
  return last;
}

export function matchingVisit(g:MinecraftGoal, visit:PathVisit|undefined, now:number) {
  if (!visit || visit.slot!==g.slot || visit.revision!==(g.revision??1) || visit.created!==g.at ||
      !(now>=visit.at && now-visit.at<600_000) || g.status==='blocked'||g.status==='paused') return;
  return g.plan.steps.some(s=>s.state==='pending' && !s.blocker && s.verify?.some(p=>p.source==='path' &&
    p.is===visit.path.is && sameEndpoints(p,visit.path))) ? visit : undefined;
}

/** Only offer a narrow road on surfaces the planner knows how to emit. */
export function trailStyle(p: PathProbe) {
  if (p.at.some((v,i)=>Math.abs(v-p.to[i]!)>48)) return null;
  return p.is==='cobblestone' ? 'cobble' : p.is==='stone_bricks' ? 'stone' : p.is==='spruce_planks' ? 'wood' : null;
}
export function walkCheckHint(p:PathProbe) {
  return '先抵达起点脚位 ['+[p.at[0],p.at[1]+1,p.at[2]].join(',')+']（goto exact:true），再用 follow_route 传已绑定的 blueprint、at 和 to 路面坐标；普通赶路不能证明验走。';
}
export function trailPlanHint(p: PathProbe) {
  const style=trailStyle(p);
  if (!style) return '';
  return '；可用 mc_blueprint plan(kind=road,width=1,style='+style+',key=新键,from/to=上述路面端点)勘测';
}
