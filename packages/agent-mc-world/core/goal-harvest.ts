import type { MinecraftGoal } from './goal-board.ts';
import type { ObservedEffect } from '../src/contracts/observed-effect.ts';
import { CROP_SCAN_DISTANCE } from './crop-evidence.ts';

type Step = { do:string; judgment:string|null; verify?:readonly unknown[]|null };
type Plot = { at: number[]; radius:number };
export type HarvestScope = { block:string; item:string; plot?:Plot };

export function harvestWindow(goal:MinecraftGoal) {
  return Math.max(goal.at,goal.revisionStartedAt??0,goal.recoveredAt??0,goal.resumedAt??0);
}

const cropNames = [
  ['wheat','wheat',/小麦|\bwheat\b/iu],
  ['carrots','carrot',/胡萝卜|\bcarrots?\b/iu],
  ['potatoes','potato',/马铃薯|土豆|\bpotato(?:es)?\b/iu],
  ['beetroots','beetroot',/甜菜|\bbeetroots?\b/iu],
] as const;

const locations = (s:string) => [...s.matchAll(/(?:\[|\()\s*([+-]?\d{1,8})\s*,\s*([+-]?\d{1,5})\s*,\s*([+-]?\d{1,8})\s*(?:\]|\))/gu)];

/** Only a named crop and a single declared plot constrain harvest evidence.
 * This is a negative check. Near a point, two disjoint observation windows
 * can disprove attribution; a close receipt alone cannot prove ownership. */
export function harvestScope(target:string|null|undefined, step:Step):HarvestScope|undefined {
  if (!step.judgment || step.verify?.length || !/收割|采收|收获|\bharvest(?:ing)?\b/iu.test(step.do)) return;
  const site=(target??'').normalize('NFKC');
  const action=(step.do+' '+step.judgment).normalize('NFKC');
  const text=site+' '+action;
  if (/是否|能否|任选|任意|或|取箱|调查|方式|无需|不必|种子|多处|别处|改在|另找|异地|\b(?:anywhere|either|elsewhere|optional|whether|survey|seeds?|or)\b/iu.test(text)) return;
  const crops=cropNames.filter(([, ,name])=>name.test(text));
  if (crops.length!==1) return;
  const [block,item]=crops[0]!;
  const result:HarvestScope={block,item};
  const anchors=locations(site);
  // A separate step location is not the overall project location.
  if (anchors.length!==1 || locations(action).length ||
      !/种植|种下|播种|种(?=小麦|胡萝卜|土豆|马铃薯|甜菜)|耕地|农田|麦田|田地|收割|采收|\b(?:plot|field|plant|harvest)\b/iu.test(site)) return result;
  const point=anchors[0]!;
  const before=site.slice(0,point.index);
  const after=site.slice(point.index!+point[0].length);
  const explicit=/^\s*(?:半径|范围|within)\s*(\d{1,4})\s*(?:格|blocks?\b)/iu.exec(after);
  const near=/^\s*(?:附近|周围|周边)(?!\s*(?:\d|半径|范围))/u.test(after) || /\bnear\s*$/iu.test(before);
  if (explicit || (near && !/半径|范围|方圆|\b(?:radius|within)\b/iu.test(site))) {
    result.plot={at:point.slice(1).map(Number),radius:explicit?Number(explicit[1]):2*CROP_SCAN_DISTANCE};
  }
  return result;
}

// A named minimum tied explicitly to harvest receipts is an action
// requirement. An inventory floor, an optional trial or "harvest or take"
// is a different contract. Do not infer a crop from the overall goal.
export function harvestRequirement(step:Step) {
  if(!step.judgment || step.verify?.length) return;
  const text=step.judgment.normalize('NFKC').trim().toLowerCase();
  const match=/^(?:收割|采收|收获)(?:回执|记录)(?:显示|确认|中)?\s*([\p{L}_]+?)\s*(?:入包|实收|净增)\s*(?:≥|>=|至少|不少于)\s*([1-9]\d{0,5})(?:个|份)?[。.]?$/u.exec(text)
    ?? /^harvest receipt(?: shows)? ([a-z_]+) (?:net gain|received) (?:≥|>=|at least)\s*([1-9]\d{0,5})[.]?$/u.exec(text);
  if(!match) return;
  const crop=harvestScope(undefined,step);
  if(!crop || !cropNames.some(([,item,name])=>item===crop.item && name.exec(match[1]!)?.[0]===match[1]))return;
  return {via:'harvest' as const,item:crop.item,block:crop.block,required:Number(match[2])};
}

function outside(plot:Plot,at:readonly number[]) {
  return Math.hypot(at[0]!-plot.at[0]!,at[2]!-plot.at[2]!)>plot.radius;
}

function conflict(plot:Plot,at:readonly number[]) {
  return '收割格 ('+at.join(',')+') 远离原田 ('+plot.at.join(',')+')。实收仍计入背包，不能抵这块田的收割。核对原田，未熟先做别的。确已换田用 revise 更新地点和原因，勿重做已有收成';
}

/** Also check saved judgments when closing an older, restored plan.
 * Never treat a separate storage, delivery or travel coordinate as a crop. */
export function harvestClaimIssue(scope:HarvestScope|undefined,note:string):string|undefined {
  if (!scope?.plot) return;
  const clauses=note.normalize('NFKC').split(/[;。!\n]/u);
  const claims=clauses.filter(c=>/(?:已|实际|完成|成功)(?:经)?(?:收割|采收|收获)|\bharvested\b/iu.test(c));
  if (claims.length!==1 || /箱|存|送|交付|取出|搬|路过|回到|到达|仓库|上次|此前|对比|\b(?:chest|delivery|storage|arrived|previously)\b/iu.test(claims[0]!)) return;
  const sites=locations(claims[0]!);
  const plot=scope.plot;
  if (!sites.length || !sites.every(x=>outside(plot,x.slice(1).map(Number)))) return;
  return conflict(scope.plot,sites[0]!.slice(1).map(Number));
}

export function matchesHarvest(scope:HarvestScope,item:string,effect:ObservedEffect):boolean {
  if (item!==scope.item || (effect.before.target && effect.before.target.name!==scope.block)) return false;
  return !scope.plot || (!!effect.at && effect.at.length===3 && effect.at.every(Number.isSafeInteger) && !outside(scope.plot,effect.at));
}

/** A recent real gain at a different plot is a reason to check the field,
 * even if the new text omits coordinates. Never invent a gain or a task. */
export function offsiteHarvest(scope:HarvestScope, effects:Iterable<ObservedEffect>,now:number):string|undefined {
  if (!scope.plot) return;
  let recent:ObservedEffect|undefined;
  for (const effect of effects) {
    const at=effect.at;
    if (!at || at.length!==3 || !at.every(Number.isSafeInteger) || effect.before.target?.name!==scope.block) continue;
    if (!outside(scope.plot,at)) return;
    if (Date.parse(effect.after.at)>=now-120_000) recent=effect;
  }
  if (recent?.at) return conflict(scope.plot,recent.at);
}
