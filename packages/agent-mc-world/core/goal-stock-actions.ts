// A count measures possession. Picking up supplies at a particular source
// or consuming them are events, and a stock snapshot cannot prove either.
type Cell = [number,number,number];
export type Withdrawal = {kind:'withdrawal'; label:string; source:'chest'|'barrel'; at?:Cell};
export type WithdrawalProof = Omit<Withdrawal,'label'|'at'> & {at:Cell; item:string; before:number; after:number};

const optional = /或|任选|是否|能否|询问|讨论|约定|无需|不必|不用|不要|不够|如果|若|留给|备用|计划|建议|考虑|[?？]|\b(?:or|if|whether|optional|discuss|ask|plan|don't|avoid|later)\b/iu;
const fromContainer = /(?:从|到|去|在|前往)[^\n，。;；]{0,34}?(?:箱子?|木桶|容器)(?:里|中|内|处)?\s*(?:\[[\d\s,+-]+\]\s*)?(?:领取|取出?|拿出?|拿走|领走)|\b(?:take|get|withdraw|fetch)\b.{1,60}\bfrom\b.{0,30}\b(?:chest|barrel|container)\b/iu;
const taking = /取出|领取|拿出|拿走|取回|\b(?:take|withdraw|fetch|get)\b/iu;
const followedByMeal = /(?:并且?|然后|接着|随后|后再?|再|[，,;；、])\s*(?:自己|当场|立即|本人|再)?(?:吃|进食|食用)|\b(?:and|then)\s+(?:then\s+)?eat\b/iu;
const compoundHint='请分开核对取出和进食。库存仅能证明持有。用独立 judgment 步骤核对取物回执和进食消耗；只求吃饱可用 status.food。已经做过不要重做。';
export const withdrawalHint='请按实际箱位、物品和随身净增核对取出。用 judgment 步骤如“从箱子 [x,y,z] 取出面包”。已有库存只证明持有，取不到就保留阻碍，改了来源请修订。';

// Only single, concrete container/one-item instructions have an automatic
// witness. Do not guess a location from a nickname or parse unrelated numbers.
export function withdrawalRequest(text:string):Withdrawal|undefined {
  if (optional.test(text)) return;
  const zh=/^(?:先)?从(箱子?|木桶)(?:里|中|内)?\s*(\[[\d\s,+-]+\])?\s*(?:取出?|拿出?|领取)\s*(?:[一1][个块份片只颗瓶本把根])?\s*([\p{Script=Han}]{1,10}|[a-z][a-z0-9_]{1,63})[。.!]?$/iu.exec(text);
  const en=/^(?:take|withdraw|fetch|get)\s+(?:(?:a|an|one|1)\s+)?([a-z][a-z0-9_]{1,63})\s+from\s+(?:(?:the|a)\s+)?(chest|barrel)(?:\s+(?:at\s+)?(\[[\d\s,+-]+\]))?[.!]?$/iu.exec(text);
  const label=zh?.[3]??en?.[1];
  if (!label || /并|再|后|备用|食物|物资|所有|全部|每个|一些|几|[两二三四五六七八九十]|^food$/iu.test(label)) return;
  const coord=zh?.[2]??en?.[3];
  const source=zh?.[1]==='木桶'||en?.[2]?.toLowerCase()==='barrel'?'barrel':'chest';
  if (!coord) return {kind:'withdrawal',label:label.toLowerCase(),source};
  const parts=coord.slice(1,-1).split(',').map(v=>v.trim());
  if(parts.length!==3 || !parts.every(v=>/^[+-]?\d{1,8}$/u.test(v))) return;
  return {kind:'withdrawal',label:label.toLowerCase(),source,at:parts.map(Number) as Cell};
}

export function stockActionIssue(raw:string,stockOnly:boolean) {
  if (!/取|领|拿|take|get|withdraw|fetch/iu.test(raw)) return;
  const text=raw.normalize('NFKC');
  if (optional.test(text)) return;
  if (followedByMeal.test(text) && (taking.test(text) || fromContainer.test(text))) return compoundHint;
  if (stockOnly && fromContainer.test(text)) return withdrawalHint;
}
