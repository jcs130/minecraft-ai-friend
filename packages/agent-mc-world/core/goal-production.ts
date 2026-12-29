import type { ObservedEffect } from '../src/contracts/observed-effect.ts';
import { FURNACE_BLOCKS } from './block-facilities.ts';
import { furnaceSources, furnaceProducts } from './craft-product.ts';
import { zhName } from './names.ts';

type Step = { do:string; judgment:string|null };
type Operation = 'craft'|'cook';
export type ProductionChange = {
  operation:Operation; item:string; before:number; after:number; observedAt:number; dimension:string;
};
export type ProductionReport = {
  at:number; steps?:readonly {
    skill?:string; outcome:string; observedEffect?:ObservedEffect;
    decision?:{furnaceOutput?:{item:string;count:number}; producedItem?:string; completed?:number|null; unit?:string|null};
  }[];
};

/** Only the explicit contract "produce, then report how inventory changed".
 * A possession check, comparison, survey or optional experiment stays separate. */
export function productionRequest(step:Step):Operation|undefined {
  if (!step.judgment) return;
  const instruction=step.judgment.normalize('NFKC');
  if (!/(?:报告|汇报|记录|写明|说明).{0,20}(?:数量变化|增减|前后数量|库存变化)|\b(?:report|record|show) (?:the )?(?:inventory|stock) (?:delta|change)\b/iu.test(instruction)
      || /(?:是否|可选|无变化也|无需|不要求|视情况|\b(?:optional|whether|if any)\b)/iu.test(instruction)) return;
  const text=step.do+' '+instruction;
  const cook=/烤制|烧炼|冶炼|熔炼|烤熟|\b(?:smelt|cook)(?:ed|ing)?\b/iu.test(text);
  const craft=/合成|\bcraft(?:ed|ing)?\b/iu.test(text);
  if (cook === craft) return;
  if (cook) return furnaceProducts.some(item=>relevant(step,'cook',item)) ? 'cook' : undefined;
  // Require a named recipe. Do not guess what an open-ended crafting goal meant.
  if (/(?:合成|craft(?:ed|ing)?\s+)\s*(?:minecraft:)?[a-z][a-z0-9_]{1,63}(?![a-z0-9_])/iu.test(text)) return 'craft';
}

function named(text:string, id:string) {
  const label=zhName(id);
  return text.toLowerCase().split(/[^a-z0-9_]/u).includes(id) || (label!==id && text.includes(label));
}

function relevant(step:Step, op:Operation, item:string) {
  const text=step.do+' '+step.judgment;
  return named(text,item) || op==='cook' && furnaceSources(item).some(raw=>named(text,raw));
}

/** The note is historical. Never load its numbers as the current backpack. */
export function attestedChange(step:Step,note:string,proof?:ProductionChange):boolean {
  const op=productionRequest(step);
  if (!op) return proof===undefined;
  if (!proof || proof.operation!==op || typeof proof.item!=='string' || !/^[a-z][a-z0-9_]{0,63}$/u.test(proof.item)
      || !Number.isSafeInteger(proof.before) || !Number.isSafeInteger(proof.after)
      || proof.before<0 || proof.after<=proof.before || !Number.isFinite(proof.observedAt)
      || typeof proof.dimension!=='string' || !proof.dimension || !relevant(step,op,proof.item)) return false;
  const text=note.normalize('NFKC').toLowerCase();
  for (const pair of text.matchAll(/(?<![0-9.+-])(\d{1,7})\s*(?:→|->|到|至|变为|to)\s*(\d{1,7})(?![0-9]|\.\d)/gu)) {
    if (Number(pair[1])!==proof.before || Number(pair[2])!==proof.after) continue;
    const label=text.slice(0,pair.index).trimEnd().replace(/[从由:×]$/u,'').trimEnd();
    if ((zhName(proof.item)!==proof.item && label.endsWith(zhName(proof.item))) || label.split(/[^a-z0-9_]/u).at(-1)===proof.item) return true;
  }
  return false;
}

/** Use real terminal samples for the same action and active world. In
 * particular, smelt only loads the furnace. Stock in a chest is not output. */
export function observedProduction(step:Step, reports:Iterable<ProductionReport>, dimension:string,
    since:number,now:number,note:string):ProductionChange|undefined {
  const op=productionRequest(step);
  if (!op || !dimension || !Number.isFinite(since) || !Number.isFinite(now)) return;
  let latest:ProductionChange|undefined;
  const fires:{time:number; at:number[]; raw:string}[]=[];
  for(const report of reports) {
    if (!(report.at>=since && report.at<=now)) continue;
    for(const row of report.steps??[]) {
      const e=row.observedEffect;
      if (!e || e.schema!=='agent-mc-observed-effect/v1' || e.dimension!==dimension || e.skill!==row.skill
          || !e.changed.inventory || (row.outcome!=='ok' && row.outcome!=='partial')) continue;
      const start=Date.parse(e.before.at),end=Date.parse(e.after.at);
      if (!(start>=since && end>=start && end<=report.at)) continue;
      const a=e.before.inventory,b=e.after.inventory;
      if (!a || !b) continue;
      const station=e.before.target?.name;
      if (op==='cook' && e.skill==='use' && e.at && (station==='campfire'||station==='soul_campfire')) {
        for(const [raw,n] of Object.entries(a)) if ((b[raw]??0)<n) fires.push({time:end,at:e.at,raw});
      }
      if (op==='cook' ? !['take','pickup'].includes(e.skill) : e.skill!=='craft') continue;
      for(const [item,after] of Object.entries(b)) {
        const before=a[item]??0;
        if (after<=before || !relevant(step,op,item)) continue;
        if (op==='craft') {
          if (row.decision?.producedItem!==item || row.decision.unit!=='items' || Number(row.decision.completed)!==after-before) continue;
        } else {
          const sources=furnaceSources(item);
          if (!sources.length) continue;
          if (e.skill==='take') {
            const output=row.decision?.furnaceOutput;
            if (!station || !FURNACE_BLOCKS.some(block=>block===station) ||
                output?.item!==item || output.count!==after-before) continue;
          } else {
            const p=e.after.position;
            if (!p || !fires.some(f=>sources.includes(f.raw)&&start>=f.time&&start-f.time<=120_000&&
                Math.hypot(p[0]-f.at[0],p[1]-f.at[1],p[2]-f.at[2])<=4)) continue;
          }
        }
        const hit={operation:op,item,before,after,observedAt:end,dimension};
        if(attestedChange(step,note,hit)) return hit;
        if(!latest || latest.observedAt<end) latest=hit;
      }
    }
  }
  return latest;
}
