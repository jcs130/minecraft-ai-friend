import type { MinecraftGoal } from './goal-board.ts';
import { harvestScope, harvestWindow, matchesHarvest, offsiteHarvest, type HarvestScope } from './goal-harvest.ts';
import type { ObservedEffect } from '../src/contracts/observed-effect.ts';
import type { ProductionReport } from './goal-production.ts';

/** Only a single declared material action with a separate bag check. A trip,
 * recipe lookup, audit, handoff or optional list is not a duty to produce. */
type Step = { do:string; judgment:string|null; verify?:readonly unknown[]|null };
export type MaterialOutput = { action:'acquire'|'craft'; label:string };

/** Only an explicit ore extraction, optionally with one concrete recipe as
 * an alternative. Surveys, counts, conditional and multi-item criteria stay
 * with their existing verifiers. Never infer the ore from a broad title. */
export function miningOutcome(step: Step): { ore: string; product?: string } | undefined {
  if (!step.judgment || step.verify?.length) return;
  const text = step.judgment.normalize('NFKC').trim().toLowerCase().replace(/[。.]$/u, '').trim();
  const branches = text.split(/\s*,?\s*(?:或者?|\bor\b)\s*/u);
  if (branches.length > 2 || branches.some(b => !b)) return;
  let ore: string | undefined, product: string | undefined;
  for (const b of branches) {
    const target = /^(?:找到|发现)\s*(?:minecraft:)?([a-z][a-z0-9_]*_ore|[\u3400-\u9fff]{1,15}矿石?)\s*(?:并|后)(?:采集|采掘|开采|挖取)$/u.exec(b)
      ?? /^(?:采集|开采|挖取|(?:find and )?mine\s+)\s*(?:minecraft:)?([a-z][a-z0-9_]*_ore|[\u3400-\u9fff]{1,15}矿石?)$/u.exec(b);
    if (target && !ore) { ore = target[1]; continue; }
    const craft = /^(?:合成|制作|craft\s+)\s*(?:minecraft:)?([a-z][a-z0-9_]{1,63}|[\u3400-\u9fff]{1,20})$/u.exec(b);
    if (!craft || product) return;
    product = craft[1];
  }
  if (ore) return product ? { ore, product } : { ore };
}

/** Do not grandfather a biome as a mining receipt, or let a statement
 * that the model has relaxed the test stand in for an actual revision. */
export function invalidMiningJudgment(step: Step, note: string, observation?: unknown): boolean {
  return !!miningOutcome(step) && (!!observation ||
    /(?:放宽|降[级低]|降低了|改用其他|替代)(?:后的?)?(?:核验|验收|标准|条件|目标)|\b(?:waived|relaxed) (?:criterion|criteria|requirement)\b/iu.test(note));
}

export function materialOutput(step:Step): MaterialOutput | undefined {
  if (!step.judgment || step.verify?.length) return;
  const check=step.judgment.normalize('NFKC').trim().replace(/[。.]$/u,'').trim();
  const m=/^(?:实际|亲自|成功)?(取得|获得|拿到|拾取|合成|制作)\s*(?:minecraft:)?([a-z][a-z0-9_]{0,63}|[\u3400-\u9fff]{1,20}?)\s*(?:并|后|,|、)\s*(?:核对|核实|检查|确认)(?:随身|背包)?(?:库存|数量|入包|背包)$/iu.exec(check)
    ?? /^背包(?:中)?(获得|取得|拿到|拾取)\s*(?:minecraft:)?([a-z][a-z0-9_]{0,63})$/iu.exec(check)
    ?? /^(acquire|obtain|collect|craft|make)\s+(?:minecraft:)?([a-z][a-z0-9_]{0,63})\s+(?:and|then)\s+(?:check|verify)\s+(?:my |the )?inventory$/iu.exec(check);
  if (!m || /或|若|如果|任意|任选|替代|是否|能否|他人|队友|交付|上交|转交|归还|预演|测试配方|(?:^|\s)(?:or|if|deliver|test|preview)\b/iu.test(step.do)) return;
  const label=m[2]!.toLowerCase();
  if (/以及|或者|[并与和或]|再去|库存|材料清单/u.test(label)) return;
  return {action:/^(?:合成|制作|craft|make)$/iu.test(m[1]!)?'craft':'acquire',label};
}

/** A terse sighting check can omit the species when the search action
 * names exactly one. A route, an alternative or an absence survey is not
 * a requirement to see a particular block. */
export function naturalSearchLabel(step: Step): string | undefined {
  if (step.verify?.length || !/^(?:确认|找到|看见|看到|发现|见到|定位)天然(?:原木|树干)[。.]?$/u.test(step.judgment?.trim() ?? '')) return;
  const target = /(?:寻找|查找|搜寻|搜索|定位)天然([\u3400-\u9fff]{1,12}?)(?:树干|原木)[。.]?$/u.exec(step.do.trim());
  if (!target || /或|是否|若|任意|任选|能否|无需|不要求|[与及和、]/u.test(step.do)) return;
  return target[1];
}

/** A reported miss remains a miss after restoring a saved plan. Only look
 * at sightings of the requested species, not progress on the next pickup. */
export function sightingDenied(step:Step,note:string): boolean {
  const label = naturalSearchLabel(step);
  if (!label) return false;
  let missing=false;
  for(const clause of note.normalize('NFKC').split(/[,。;!?\n]|(?:但是?|不过|后来|随后|最终)/u)) {
    const sight = /(未能|未|没有|没能|没|已|确实)?(?:成功)?(?:见到|见|发现|看到|看见|找到|定位到)(?:了)?(?:可采集的?)?(?:天然(?:生成的?)?)?([\u3400-\u9fff]{1,20})/u.exec(clause);
    if (!sight || !(sight[2]===label || sight[2]!.startsWith(label+'原木') || sight[2]!.startsWith(label+'树干'))) continue;
    missing = /^(未|没)/u.test(sight[1] ?? '');
  }
  return missing;
}

/** Explicit counterevidence also invalidates an old, persisted judgment.
 * A copy of the instruction is not a recovery. A later, measured correction
 * for this output can supersede an earlier shortage. Do not infer success. */
export function unresolvedOutput(step:Step, note:string):boolean {
  const output=materialOutput(step);
  if (!output) return false;
  let missing=false, observed=false;
  const clauses=note.normalize('NFKC').toLowerCase().split(/[，,。;；!！\n]|(?:但是?|不过|后来|随后|最终|\bbut\b)/iu);
  for (const part of clauses) {
    const named=part.includes(output.label);
    // A shortage *for the next task* cannot undo this output's receipt.
    // A direct retraction of this action still wins.
    const retract = output.action==='craft' ? /(?:未|没)(?:有|能)?合成|仍需合成[。.]?$|did not craft/iu
      : /(?:未|没)(?:有|能)?取得|did not (?:obtain|acquire)/iu;
    if (observed && !named && !retract.test(part)) continue;
    if (/(?:需|得|要)(?:先|再)(?:去|重新)?(?:取得|寻找|收集|获得|探查|探路|补齐)|(?:待|仍需|尚需|还需|需要)(?:先)?(?:采集|合成|制作)|(?:未|没(?:有)?|没能|仍需|还需|尚需|还缺|仍缺)(?:能|实际|成功|真正)?(?:发现|找到|取得|获得|合成|制作|捡到|拾取)|(?:还需|仍需|尚需|还缺|仍缺).{0,20}[×x]\s*[1-9]|\b(?:still need|not yet (?:found|crafted)|did not (?:find|craft)|could not (?:find|craft))\b/iu.test(part)
        || named && /(?:背包|库存|身上)(?:里|内|中)?(?:没有|无|为零)|[×x]\s*0(?!\d)|(?:仍缺|尚缺|还缺|还需|不够|不足|暂缺|仍需)/u.test(part)) {
      missing=true;
    } else if (named && (output.action==='craft'
      ? /(?:已|实际|成功|新)(?:经|成功)?(?:制作|合成)|合成出|制作出|\bcrafted\b/iu
      : /(?:已|实际|成功|新)(?:经|成功)?(?:取得|拿到|拾取|获得|捡到|入包)|实收|拾取到|\b(?:acquired|obtained|collected)\b/iu).test(part)) { missing=false; observed=true; }
  }
  return missing;
}

type Readback = ProductionReport;

/** Existing task readbacks are bounded and cleared at a realm change. Never
 * credit a coincidental pickup to a different recipe, a no-op, another
 * dimension or an earlier plan. A later blocked step cannot undo real gains. */
export function observedOutput(
  reports: Iterable<Readback>, since:number, dimension:string, item:string, action:MaterialOutput['action'],
): boolean {
  if (!dimension || !Number.isFinite(since)) return false;
  for (const report of reports) {
    if (!Number.isFinite(report.at) || report.at<since) continue;
    for (const step of report.steps??[]) {
      const effect=step.observedEffect;
      if ((step.outcome!=='ok' && step.outcome!=='partial') || effect?.schema!=='agent-mc-observed-effect/v1' ||
          effect.dimension!==dimension || effect.skill!==step.skill || !effect.changed.inventory) continue;
      const start=Date.parse(effect.before.at), end=Date.parse(effect.after.at);
      if (!(start>=since && end>=start && report.at>=end)) continue;
      const a=effect.before.inventory, b=effect.after.inventory;
      if (!a || !b || !Object.hasOwn(b,item) || !((b[item]??0)>(a[item]??0))) continue;
      if (action==='acquire') return true;
      if (step.skill==='craft' && step.decision?.producedItem===item && step.decision.unit==='items'
          && (step.decision.completed??0)>0) return true;
    }
  }
  return false;
}

/** Only checkpoints explicitly requiring a positive bag or catch delta.
 * A trial, survey or optional branch is allowed to report a zero yield. */
export function netYieldAction(step: Step): 'fish' | 'harvest' | undefined {
  if (!step.judgment || step.verify?.length) return;
  const check = step.judgment.normalize('NFKC');
  if (!/(?:背包|随身|鱼获|收获|库存)(?:物品|数量)?净增|\bnet (?:inventory |catch )?gain\b/iu.test(check)) return;
  if (/是否|能否|无需|不要求|可选|若有|不必|允许.{0,6}(?:零|为0)|\b(?:whether|optional|if any|no need|not required)\b/iu.test(check)) return;
  const action = step.do.normalize('NFKC').replace(/钓鱼竿|钓竿|\bfishing rod\b/giu, '');
  if (/是否|能否|任选|或者|若有|不必|\b(?:whether|optional|or)\b/iu.test(action)) return;
  const fishing = /钓|抛竿|\bfish(?:ing)?\b/iu.test(action);
  const harvesting = /收割|收获|采收|\bharvest(?:ing)?\b/iu.test(action);
  if (fishing === harvesting) return;
  return fishing ? 'fish' : 'harvest';
}

/** A coordinate, duration or old stack count is not a measured gain.
 * Used for both live claims and old checkpoints without access to a bot. */
export function reportedNetYield(note: string): number {
  let gain = 0;
  for (const part of note.normalize('NFKC').split(/[,。;!?\n]|后来|随后|最终|\bthen\b/iu)) {
    if (/(?:没|未|无)(?:有|能)?(?:收获|收割|成熟|鱼获|钓到|咬钩|净增|实收)|\b(?:no (?:bites?|catch|gain)|not ripe)\b/iu.test(part)) {
      gain = 0;
      continue;
    }
    const change = /(?:随身|背包|库存|鱼获|\b(?:inventory|catch)\b)[^0-9]{0,18}(\d{1,6})\s*(?:→|->|到|至|to)\s*(\d{1,6})(?!\d)/iu.exec(part);
    const total = /(?:净增(?:加)?|实收|钓上(?:来)?|入包|背包\s*\+|\bnet (?:inventory |catch )?gain)\s*(?:了|为|:)?\s*(?:(?:[a-z_]+|[\u3400-\u9fff]{1,12})\s*[×x+]|\+)?\s*(\d{1,6})(?!\d|秒|分钟|格)/iu.exec(part);
    if (change) gain = Number(change[2]) - Number(change[1]);
    else if (total) gain = Number(total[1]);
  }
  return Math.max(0, gain);
}

function* confirmedYields(
  reports: Iterable<Readback>, since: number, now: number, dimension: string,
  action:'fish'|'harvest',
) {
  for (const report of reports) {
    if (!Number.isFinite(report.at) || report.at < since || report.at > now) continue;
    for (const step of report.steps ?? []) {
      if (step.skill !== action && !(action === 'harvest' && step.skill === 'collect')) continue;
      const effect = step.observedEffect;
      if (!effect?.before.inventory || !effect.after.inventory) continue;
      for (const [item, count] of Object.entries(effect.after.inventory)) {
        const delta = count - (effect.before.inventory[item] ?? 0);
        if (!Number.isSafeInteger(delta) || delta <= 0) continue;
        if (!observedOutput([{ at: report.at, steps: [step] }], since, dimension, item, 'acquire')) continue;
        yield {effect,item,delta};
      }
    }
  }
}

/** Aggregate only disjoint, completed observation intervals for this crop.
 * Replaying a readout or taking the crop from storage cannot add to the yield.
 * A later use of the crop does not invalidate its historical acquisition. */
export function measuredHarvest(scope:HarvestScope, reports:Iterable<Readback>, since:number, now:number, dimension:string){
  if(!dimension || !Number.isFinite(since) || !Number.isFinite(now))return;
  const samples=[];
  for(const {effect,item,delta} of confirmedYields(reports,since,now,dimension,'harvest')){
    if(!matchesHarvest(scope,item,effect) || effect.before.window!==null || effect.after.window!==null ||
       (!effect.before.target && effect.skill!=='harvest'))continue;
    const before=effect.before.inventory?.[item]??0;
    if(!Number.isSafeInteger(before) || before<0 || !Number.isSafeInteger(before+delta))continue;
    samples.push({start:Date.parse(effect.before.at),end:Date.parse(effect.after.at),delta});
  }
  samples.sort((a,b)=>a.end-b.end || a.start-b.start);
  let count=0, startedAt:number|undefined, observedAt=-1;
  for(const {start,end,delta} of samples){
    if(start<observedAt || end<=observedAt)continue;
    startedAt??=start;
    observedAt=end;
    count+=delta;
  }
  if(startedAt!==undefined && Number.isSafeInteger(count))
    return {via:'harvest' as const,dimension,startedAt,observedAt,item:scope.item,count};
}

export function harvestReadbackIssue(
  scope:HarvestScope, reports:Iterable<Readback>, since:number, now:number, dimension:string,
):string|undefined {
  if (!scope.plot) return;
  const crops:ObservedEffect[]=[];
  for (const {effect,item} of confirmedYields(reports,since,now,dimension,'harvest')) {
    if (item===scope.item) crops.push(effect);
  }
  return offsiteHarvest(scope,crops,now);
}

// Warn on the actual harvest receipt. Never infer a goal owner when two
// independent projects are active, and never change inventory or goal state.
export function harvestReportHint(goals:readonly MinecraftGoal[],report:Readback,world:string):string|undefined {
  const active=goals.filter(g=>(!g.status||g.status==='active') && !g.projectId && !g.evidenceScope && !g.blueprint);
  if (active.length!==1) return;
  const goal=active[0]!;
  const next=goal.plan.steps.find(s=>s.state==='pending');
  const scope=next && !next.blocker ? harvestScope(goal.target,next) : undefined;
  if (!scope?.plot) return;
  const issue=harvestReadbackIssue(scope,[report],harvestWindow(goal),report.at,world);
  if (issue) return '目标 #'+goal.slot+'：'+issue;
}

/** Bind the amount to a confirmed skill in the current plan. Cooking,
 * chest transfers and unrelated pickups cannot prove fishing or harvest. */
export function observedNetYield(
  reports: Iterable<Readback>, since: number, now: number, dimension: string,
  action: 'fish' | 'harvest', required: number, harvest?:HarvestScope,
): boolean {
  if (!Number.isSafeInteger(required) || required <= 0) return false;
  const totals = new Map<string, number>();
  for (const {item,effect,delta} of confirmedYields(reports,since,now,dimension,action)) {
    if (action==='harvest' && harvest && !matchesHarvest(harvest,item,effect)) continue;
    const total = (totals.get(item) ?? 0) + delta;
    if (total >= required) return true;
    totals.set(item, total);
  }
  return false;
}

/** A temporary placement is a real inventory change but not arrival at a
 * requested site. Only reject an explicit contradiction. In particular,
 * two coordinates alone can describe the origin and a successful arrival.
 * Re-evaluate the same evidence on restore without reading today's world. */
export function pendingSiteDelivery(step: Step, note: string): boolean {
  if (!step.judgment || step.verify?.length) return false;
  const instruction = step.do.normalize('NFKC');
  if (!/(?:送|运|搬|带|移)(?:送|回)?(?:至|到|往|回)|\b(?:carry|bring|deliver|move|transport)\b.{0,70}\bto\b/iu.test(instruction)
    || !/放置|摆放|安放|安置|安装|放好|架设|\b(?:place|install|set up)\b/iu.test(instruction)) return false;
  if (/调查|规划|勘察|是否|能否|不必|无需|任选|或|替代|\b(?:whether|or|optional|survey|plan)\b/iu.test(instruction + ' ' + step.judgment)) return false;

  const text = note.normalize('NFKC');
  // A later explicit delivery supersedes an earlier detour. Do not accept
  // "尚未送到", "准备送达" or a new trip to retrieve it as a correction.
  const delivered = /(?:已(?:经)?|终于|成功)(?:绕路|绕行)?(?:送达|送到|送至|运抵|搬到|带到)|\b(?:finally|successfully) delivered\b/giu;
  const last = [...text.matchAll(delivered)].at(-1);
  const remaining = last ? text.slice(last.index! + last[0].length) : text;
  if (!last && /(?:还没|未|没有|没能|无法|待)(?:能|成功)?(?:送达|送到|送至|运到|运抵|搬到)|\b(?:not yet delivered|delivery still pending)\b/iu.test(remaining)) return true;
  if (!/(?:仍?需|还要|还得|尚待|得先).{0,10}(?:找.{0,4}路|绕路|绕行|另寻路线|再运送)|\bstill needs? (?:a |another )?(?:route|path)\b/iu.test(remaining)) return false;

  const targetText = (instruction + ' ' + step.judgment).toLowerCase();
  const stages = new Set<string>();
  const destinations = new Set<string>();
  // Split between clauses, leaving the commas inside XYZ triples intact.
  for (const clause of remaining.split(/[,。;!?\n.](?!\s*-?\d)/u)) {
    const at = /[\[(]\s*(-?\d{1,8})\s*,\s*(-?\d{1,4})\s*,\s*(-?\d{1,8})\s*[\])]/u.exec(clause);
    if (!at) continue;
    const label = clause.slice(0, at.index).trim();
    const pos = at.slice(1).map(Number).join(',');
    if (/留在|暂放|暂存|寄放|中转|临时放|\b(?:left at|staged at|stored at)\b/iu.test(label)) {
      stages.add(pos);
      continue;
    }
    if (/返程|回程|另一个|下一站|支撑|脚下|\b(?:return|next|another)\b/iu.test(label)) continue;
    const named = label.toLowerCase().match(/[\u3400-\u9fff]{2,}|[a-z]{3,}/gu)?.some(word => {
      const name = word.replace(/(?:坐标|位于|在)$/u, '');
      if (/^(?:the|near|there|for|and)$/u.test(name)) return false;
      return name.length >= 2 && targetText.includes(name);
    });
    if (named || /目的地|目标点|目标位置|\bdestination\b/iu.test(label)) destinations.add(pos);
  }
  // Ambiguous lists, a matching position or a single point don't establish
  // a conflict. The order the two positions were reported in is irrelevant.
  return stages.size === 1 && destinations.size === 1 && !stages.has([...destinations][0]!);
}

/**
 * Progress notes can mention other milestones. Bind an explicit pending
 * status to the step being judged, including on restore. A negative survey
 * ("searched, no village") can itself satisfy an inspection; it is the
 * explicit decision to leave this step open that precludes completion.
 */
export function reportsPendingStep(note:string, number:number):boolean {
  let pending=false;
  for (const raw of note.normalize('NFKC').split(/[,;。!?\n]|(?:随后|后来|最终|但是?)/u)) {
    const part=raw.trim();
    if (!part || /^(?:若|如果|此前|之前|上次|曾经|原本|原来|假如|previously\b|if\b)/iu.test(part)) continue;
    const subject=/^(?:#\d+\s*)?(?:(?:第\s*(\d+)\s*步|本步|这一步|当前(?:步[骤]?|里程碑)|此步|本项|(?:this|current) step|step\s*#?(\d+))\s*[:=]?\s*)/iu.exec(part);
    if (subject) {
      const n=subject[1] ?? subject[2];
      if (n && Number(n)!==number) continue;
    }
    const state=subject ? part.slice(subject[0].length) : part;
    if (/^(?:(?:仍然?|依然|暂时|暂|先|继续|现在|目前|还|请|应|状态|维持|保持|保留|改为|标记为|列为|视为|作为|为|是|[:=])\s*)*(?:待办|待完成|未完成|未达标|未达成|待核验|尚未完成|尚未达成)(?:$|\s|中|[(:、]|并继续)/u.test(state)
        || /^(?:(?:is|still|remains?|keep|leave|it|as)\s+)*(?:pending|incomplete|not yet done)\b/iu.test(state)) pending=true;
    else if (subject && /^(?:(?:现已|已|已经)(?:完成|达成|核验通过)|(?:is )?(?:now )?(?:done|complete))$/iu.test(state)) pending=false;
  }
  return pending;
}

/**
 * A location/reference and the thing requested by a discovery goal are
 * different facts. Read a positive objective from the action as well as
 * the criterion: "locate A or B; verify using the observed position".
 * Decline ambiguous or open surveys. Only a contradiction can fail this
 * check, never certify a find from prose.
 */
export function discoverySubjects(step:Step):string[] {
  if (!step.judgment || step.verify?.length) return [];
  const action=step.do.normalize('NFKC').trim().toLowerCase();
  const criterion=step.judgment.normalize('NFKC').trim().toLowerCase();
  const either=action+' '+criterion;
  if (/(?:是否|有无|有没有|能否|可否|不要求|不必|无需|未见也|未找到也|允许无|无论|即使|(?:若|如果).{0,12}(?:未|没)|(?:只需|只要)(?:记录|勘察|探查)|\b(?:whether|if|optional|absence|regardless)\b)/iu.test(either)) return [];
  if (!/(?:看到|看见|目击|位置|坐标|定位|实地|地标|实际发现|来源|采集点|补给点|\b(?:sight|sighting|spot|locat\w*|coordinates?|position|source)\b)/iu.test(criterion)) return [];
  const match=/(?:找到|定位到|发现|找出)(?:一[处个座]|可用的?|可靠的?|新的?)?\s*([\p{Script=Han}a-z0-9_]{2,42})(?:[。.!]|$)/u.exec(action)
    ?? /\b(?:find|locate|discover)\s+(?:an? |the )?([a-z][a-z0-9_]{1,24}(?: or (?:an? )?[a-z][a-z0-9_]{1,24})?)[.!]?$/u.exec(action);
  if (!match || /(?:未能?|没有|没|不必|(?:拿到|获取|收集|获得).{0,18}或|(?:^| )or )$/u.test(action.slice(0,match.index))
    || /[与且并后及再]|以及|或者说|附近|是否|然后|能否|必须|及其/u.test(match[1]!)) return [];
  const labels=match[1]!.split(/或者?| or (?:an? )?/u).map(x=>x.replace(/(?:来源|产地|采集点|补给点)$/u,''));
  return labels.length<=3 && labels.every(x=>x.length>=2&&x.length<=24) ? [...new Set(labels)] : [];
}

function discoveryDenied(step:Step,note:string):boolean {
  const labels=discoverySubjects(step);
  if (!labels.length) return false;
  // Scope each negative/positive report to named alternatives. An exclusion
  // of only one option, an unrelated denial, a later find, or a survey of
  // a previously checked area must not contradict the overall result.
  const missing=new Set<string>();
  for (const raw of note.normalize('NFKC').toLowerCase().split(/[,。;!?\n]|但是?|不过|后来|随后|最终|\b(?:but|then|later)\b/u)) {
    const c=raw.trim();
    if (!c || /^(?:如果|假如|若|上次|过去|曾经|之前|此前|原本|原来|下一步|准备|打算|计划|(?:if|previously|earlier|next)\b)/u.test(c)) continue;
    const denied=/(?:未|没(?:有)?)(?:能|曾|能成功|真正|实际)?(?:找到|发现|看到|看见|观察到|见到|见|定位到)|\b(?:(?:did not|could not|haven't|didn't|not) (?:find|see|found|seen)|no)\b/u;
    const found=/(?:找到|发现|看到|看见|观察到|见到|定位到)|\b(?:found|saw|seen|located|discovered)\b/u;
    for(const label of labels) {
      const at=c.indexOf(label);
      if(at<0)continue;
      const before=c.slice(0,at),after=c.slice(at+label.length);
      if(/^[a-z]/u.test(label)&&(/[a-z0-9_]$/u.test(before)||/^[a-z0-9_]/u.test(after)))continue;
      if (denied.test(before) || /^(?:来源|产地|补给点|采集点)?(?:都|也|仍|还|暂|尚|依然|目前)*(?:未找到|未发现|没找到|没看见|未见|未能定位|\s+not (?:seen|found))/u.test(after)) {
        missing.add(label);
      } else if(found.test(before)&&!/(?:准备|打算|计划|可能|猜|需要|应该|待|希望|争取|试图|要|将|线索|听说)/u.test(before) ||
        /^(?:已找到|已确认位置|已定位|已发现|就在|位于|\s+(?:found|seen|located)\b)/u.test(after)) missing.delete(label);
    }
  }
  return labels.every(x=>missing.has(x));
}

/** Only a positive requirement to locate a specific supply source. An
 * absence survey can succeed, and the source of a different item is not
 * evidence either way. Look at the final explicit result for this subject. */
export function sourceStillMissing(step:Step, note:string):boolean {
  if(discoveryDenied(step,note))return true;
  if (!step.judgment || step.verify?.length) return false;
  const check=step.judgment.normalize('NFKC').toLowerCase();
  if (!/来源|产地|补给点|采集点/u.test(check)
      || /(?:是否|有无|有没有|能否|不要求|不必|未见也|未找到也|即使没找到|允许无)/u.test(check)) return false;
  const claims=Array.from(check.matchAll(/(?:找到|取得|发现|确定|确认|定位|观察到|看见|看到|拿到)(?:了|可用的?|可靠的?|其他的?)*\s*([\p{Script=Han}a-z0-9_]{1,24}?)(来源|产地|补给点|采集点)/gu));
  if (claims.length!==1) return false;
  const [,label,kind]=claims[0]!;
  if (!label || /(?:或|与|以及|其他|附近|不能|有无|能否)/u.test(label)) return false;
  const subject=label+kind;
  let missing=false;
  for(const part of note.normalize('NFKC').toLowerCase().split(/[,。;!?\n]|但是?|不过|后来|随后|最终/u)) {
    const c=part.trim();
    if (!c || /^(?:如果|假如|若|上次|过去|曾经|之前|此前|原本|原来)/u.test(c)) continue;
    const pos=c.indexOf(subject);
    if (pos>=0) {
      const before=c.slice(0,pos), after=c.slice(pos+subject.length);
      if (/(?:仍|还|尚|暂|依然|仍然)?(?:缺少?|没能?|没有|尚未|未)(?:能|确认|找到|发现|观察到|见到|定位到|获得|落实|可用的?)*$/u.test(before)
          || /^(?:仍然?|还|尚|暂|依然)?(?:缺少?|没找到|未找到|没发现|未发现|未确定|未确认|待确认|未落实|不明|未知|未解决)/u.test(after)) missing=true;
      else if (/(?:已|实际|成功)(?:找到|确认|发现|观察到|定位到)(?:了|可用的?)*$/u.test(before)
          || /^(?:已找到|已确认|已解决|已落实)/u.test(after)) missing=false;
    }
    // A reported pickup is also valid for an explicit either/or objective.
    if (missing && /(?:拾取|实收|取得|拿到|获得).{0,8}或/u.test(check) &&
        /^(?:现已|已|成功|实际)(?:拾取|取得|获得|拿到|收集)(?:了|[0-9]+个)?$/u.test(c.split(label)[0]!) &&
        c.includes(label) && pos<0) missing=false;
  }
  return missing;
}
