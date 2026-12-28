import type { GoalPlan } from './goal-plan.ts';
import type { PathProbe } from './path-proof.ts';

type GoalPlanStep=GoalPlan['steps'][number];

const connection=/(?:连通|连接|接通|贯通|通往|铺通|修通|打通|接到|通到|直达|连续(?:可走的?|的?)?(?:路面|步道|小径)|\bconnect(?:ed|ing|s)?\b)/iu;
const route=/(?:小径|步道|步行道|栈道|道路|路面|通路|通道|小路|石路|桥面|铺路|修路|筑路|\b(?:road|path|walkway|trail)\b)/iu;
const construct=/(?:铺设?|修建|修通|建造|搭建|修筑|铺砌|修好|修路|筑路|搭桥|\b(?:build|pave|construct|lay)\b)/iu;
const question=/(?:是否|能否|可否|能不能|有没有|勘测|勘察|选址|可行性|\b(?:whether|survey|check if)\b)/iu;
const quota=/(?:铺|搭建|修建|放置|铺砌|搭设|建造)[^\d，。；]{0,14}(\d{1,3})\s*格/u;
const fieldGuide='道路用 verify:{source:"path",dimension:"当前世界键",at:[x,y,z],to:[x,y,z],is:"cobblestone",minCells:5}，填实际两端路面与铺材。先勘察实际地点。窄路可用 mc_blueprint plan:{kind:"road",key:"trail",width:1,from:起点,to:终点} 沿坡规划。';

export function pathProbes(plan:GoalPlan):PathProbe[] {
  return plan.steps.flatMap(s=>s.verify?.filter((p):p is PathProbe=>p.source==='path') ?? []);
}

function span(p:PathProbe) {
  return Math.max(p.minCells,1+Math.abs(p.at[0]-p.to[0])+Math.abs(p.at[2]-p.to[2]));
}
function sameEndpoints(a:PathProbe,b:PathProbe) {
  const eq=(x:number[],y:number[])=>x.every((v,i)=>v===y[i]);
  return a.dimension===b.dimension && ((eq(a.at,b.at)&&eq(a.to,b.to)) || (eq(a.at,b.to)&&eq(a.to,b.at)));
}
export function retainsPaths(previous:GoalPlan,next:GoalPlan) {
  return pathProbes(previous).every(p=>pathProbes(next).some(n=>sameEndpoints(n,p) && span(n)>=span(p)));
}
export function overlapsPath(a:GoalPlan,b:GoalPlan) {
  return pathProbes(a).some(p=>pathProbes(b).some(n=>sameEndpoints(p,n)));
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

export function roadPlanIssue(title:string, plan:GoalPlan):string|undefined {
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
  const required=built || spanWork || (roadTask && steps.some(commitsConstruction) && steps.some(s=>connection.test(s))) ||
    steps.some(s=>route.test(s) && commitsConstruction(s) && connection.test(s));
  const weak=plan.steps.find(incompleteBlockCheck);
  if (weak) return '一处读数不能证明整段或多格成果。'+(required ? fieldGuide : '逐格 verify，或以实际施工回执核对数量。');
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
    for (const s of words) {
      for (const m of s.matchAll(/(?:从|起点|终点|铺到|铺至|接到|通到)\s*[:：]?\s*[（(\[]\s*(-?\d+)[，,\s]+(-?\d+)[，,\s]+(-?\d+)\s*[）)\]]/gu)) {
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
