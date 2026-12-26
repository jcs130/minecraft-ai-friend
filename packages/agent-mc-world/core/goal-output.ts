import type { ObservedEffect } from '../src/contracts/observed-effect.ts';
import type { StepDecision } from './step-decision.ts';

/** Only a single declared material action with a separate bag check. A trip,
 * recipe lookup, audit, handoff or optional list is not a duty to produce. */
type Step = { do:string; judgment:string|null; verify?:readonly unknown[]|null };
export type MaterialOutput = { action:'acquire'|'craft'; label:string };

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

type Readback = { at:number; steps?: readonly {
  skill?: string; outcome:string; observedEffect?:ObservedEffect; decision?:StepDecision;
}[] };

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
