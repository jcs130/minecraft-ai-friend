import type { MinecraftGoal } from './goal-board.ts';
import { pathProbes, walkCheckHint } from './goal-path.ts';
import type { PathProbe } from './path-proof.ts';
import type { CheckResult } from './check.ts';

export type RoadNote = { summary:string; content:string; source:{kind:string} };
export type RoadNoteReview = (note:RoadNote, writing:boolean)=>string|undefined;

// Narrative is used only to identify which evidence to ask for. Neither a
// coordinate in a note nor a matching phrase supplies the evidence itself.
const walk = /实走(?:到|至|完|通过|了|过)|(?:验走|徒步|实走|走通|走完|实测通行).{0,9}(?:成功|已过|通过|完成|全程|到达)|全程.{0,8}(?:实走|走完|脚下|踩|落脚|沿路|圆石|路面)|(?:走完|走通|走完全程|沿.{0,10}路走到)|\b(?:walked|crossed|traversed) (?:the |this )?(?:whole |entire |full )?(?:trail|path|route|road)\b/iu;
const connected = /(?:连通|铺路|道路|路面|小径|步道|铺通|修路|路段|栈道|通路).{0,9}(?:已通|核验通过|验收通过|完成|走通|通过验收|全线贯通|已连通)|(?:已|成功)(?:铺通|修通|连通|贯通)|\b(?:path|trail|road) (?:is )?(?:complete|connected)\b/iu;
const route = /路面|铺面|步道|小路|石路|道路|通路|小径|栈道|路径|验走|窄路|\b(?:route|road|trail|path)\b/iu;
const notClaim = /(?:尚未|没有|未能|未曾|未实走|未通过|未走|未完成|未验收|未连通|待核|待验|需复核|没走|没能|未证实|缺少|证据不足|还不能|误将|误写|误记|原以为|并非|无法确认|是否|计划|打算|准备|下一步|争取|如果|[?？]|\b(?:not|never|failed|plan to|whether)\b)/iu;

// A finished gap repair is a claim about the deck, unlike an incremental
// observation such as "I added a support". Scope it to one unambiguous plan.
const gapFixed=/(?:路面|小径|步道|通路|石路|道路|栈道|窄路|路段).{0,18}(?:缺口|断点|缺块)(?:现已|已经|已|成功)(?:填平|修复|补好|补齐|补上|补完|补牢|补回|补[，,。；;！!\n]|补$)/iu;
function asserts(text:string, predicate:RegExp): boolean {
  return text.split(/[。；;!?！？\n]/u).some(part=>predicate.test(part) && !notClaim.test(part));
}

export function roadNoteConflict(note:RoadNote, writing:boolean, goals:readonly MinecraftGoal[], dimension:string,
  proof:(probe:PathProbe)=>CheckResult, guide:(goal:MinecraftGoal,p:PathProbe)=>string=(_,p)=>walkCheckHint(p),
  reviewGap?:(p:PathProbe,coords:string[],writing:boolean)=>string|undefined): string|undefined {
  if (note.source.kind==='user_report') return;
  const text=note.summary+'\n'+note.content;
  const walked=asserts(text,walk);
  const connectedClaim=asserts(text,connected);
  const patchOnly=!walked && !connectedClaim;
  if (patchOnly && (!reviewGap || !asserts(text,gapFixed))) return;
  const locations=[...text.matchAll(/[(（\[]\s*(-?\d+)\s*[,，]\s*(-?\d+)\s*[,，]\s*(-?\d+)\s*[)）\]]/gu)];
  const coords=locations.map(m=>m.slice(1).map(Number).join(','));
  if (!coords.length && !route.test(text)) return;
  const candidates=goals.flatMap(g=>pathProbes(g.plan).filter(p=>p.dimension===dimension).map(p=>({g,p})));
  if (patchOnly) {
    if (!coords.length || coords.length>8) return;
    const rows=new Map(candidates.map(({p})=>[[p.is,...[p.at.join(),p.to.join()].sort()].join(':'),p]));
    // If the writer explicitly distinguishes the placement from a
    // neighbouring reference, do not use the latter as placement evidence.
    const placed=locations.flatMap((loc,i)=>{
      const prefix=text.slice(Math.max(0,loc.index-40),loc.index);
      return /(?:放在|放置在|放到|补在|补到|补回|填到|placed (?:at|on))\s*[:：]?\s*$/iu.test(prefix)
        && !notClaim.test(prefix.split(/[，,。；;！!\n]/u).at(-1)!) ? [coords[i]!] : [];
    });
    if (rows.size===1) return reviewGap?.(rows.values().next().value!,placed.length ? placed : coords,writing);
    return;
  }
  const matches=candidates.filter(({p})=>!coords.length || [p.at,p.to].some(([x,y,z])=>coords.includes([x,y,z].join()) || coords.includes([x,y+1,z].join())));
  const anchors=new Set(matches.map(({p})=>[p.at.join(),p.to.join()].sort().join('→')));
  if (anchors.size!==1) return;
  const {g,p}=matches.find(x=>!!x.p.walk===walked) ?? matches[0]!;
  // A built path need not have been walked. Conversely, an independent walking
  // contract cannot be bypassed by citing another goal with identical endpoints.
  const check={...p, walk:walked ? true as const : undefined};
  const need=walked?'按起终点连续实走':'逐格连通';
  if (!writing) return '历史描述不替代 #'+g.slot+' 的'+need+'实证，以当前目标核验为准。';
  const result=proof(check);
  if (result.verdict==='ok') return;
  return '未写入：#'+g.slot+' 尚无'+need+'实证。'+result.text+(walked?' '+guide(g,check):'')+' 只记已见事实，补证前不要重试。';
}
