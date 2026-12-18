import {billForSteps, type BlueprintStep} from './blueprint-plan.ts';
import {zhName} from './names.ts';

/** A pending slot operation invalidates the stock count, not the measured build.
 * Only the carried inventory can prove that the next placements are supplied.
 * Absence from the backpack does not prove a shortage across all storage. */
export function projectSupply(remaining:readonly BlueprintStep[] | null, carried?:Record<string,number>) {
  if (!remaining) return {state:'unknown' as const, text:'材料待原址复测，勿按旧清单或游标补采。'};
  if (!remaining.length) return {state:'ready' as const, text:'材料就绪: 无剩余放置材料'};
  const lines=billForSteps(remaining,{carried}).lines;
  const water=lines.some(row=>row.item==='water_bucket');
  const needs=lines.filter(row=>row.item!=='water_bucket');
  const sample=needs.slice(0,5).map(row=>row.item+'×'+row.need).join('、');
  const total=sample ? '当前图纸余需 '+sample+(needs.length>5?' 等':'')+'。' : '';
  if (!carried) return {state:'unknown' as const, text:total+'背包待同步，不能判断缺料或已齐，勿按旧计划取料。'};
  const gaps=needs.filter(row=>row.need>row.carried);
  if (gaps.length) {
    const missing=gaps.slice(0,4).map(row=>zhName(row.item)+'×'+(row.need-row.carried));
    const held=needs.filter(row=>row.carried>=row.need).slice(0,5).map(row=>row.item+'×'+row.carried);
    return {state:'short' as const,text:'随身还缺 '+missing.join('、')+(gaps.length>4?' 等':'')+
      (held.length?'；已带够 '+held.join('、'):'')+'；先核实储物，再决定补采。'};
  }
  if (water) return {state:'unknown' as const,text:'先核实水源和可复用的桶，补水格数不等于缺桶数。'};
  return {state:'ready' as const,text:'清单材料已随身备够，仍须按现场验收。'};
}

