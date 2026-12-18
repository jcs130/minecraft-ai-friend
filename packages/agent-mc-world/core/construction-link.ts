import type { MinecraftGoal } from './goal-board.ts';
import type { BlueprintStep } from './blueprint-plan.ts';
import type { PositionXYZ } from './blueprint.ts';

type Intent = Pick<MinecraftGoal,'kind'|'text'|'target'|'blueprint'> & Partial<Pick<MinecraftGoal,'plan'|'progress'|'evidenceScope'|'siteId'|'structureId'|'projectId'>>;
type Site = {anchor: PositionXYZ; startedAt:number|null; protectExisting?:boolean};
type LocalDesigns = {
  get(key:string): {plan:{steps: readonly BlueprintStep[]}} | undefined;
  binding(key:string): Site | null | undefined;
};
const building = /建造|施工|续建|盖完|搭建|竣工|建好|补填|补齐|补完|完工|盖好|搭好|继续建|建成|finish building|complete construction/iu;
const other = /参观|寻找|考察|选址|探索|备料|设计|供应|清单|拆除|拆掉|放弃|取消|路过|复测|验收|核对|检查|不要|禁止|暂不|不再|避免|inspect|scout|demolish/iu;
const placement = /补填|补齐|补建|放置|补放|铺设|搭建|安装|砌上|\b(?:place|install|build)\b/iu;
const ids = (s:string) => s.match(/[A-Za-z0-9_.-]+/gu) ?? [];
const points = (s:string) => [...s.matchAll(/[（(\[]\s*(-?\d+)\s*[,，]\s*(-?\d+)\s*[,，]\s*(-?\d+)\s*[）)\]]/gu)]
  .map(m=>m.slice(1,4).map(Number)).filter(p=>p.every(Number.isSafeInteger));
const occupies = (step:BlueprintStep, origin:PositionXYZ, p:number[]) =>
  p.every((v,i)=>v-origin[i]>=step.from[i] && v-origin[i]<=step.to[i]);

/** Only the currently scoped design book may be supplied. Never infer a
 * project from slot, distance, order, nickname, blocker history or a dig.
 * Linking supplies identity; it does not resume work or certify a milestone. */
export function resolveConstructionLink(g:Intent, keys:readonly string[], book:LocalDesigns):string|undefined {
  if (g.blueprint || g.evidenceScope || g.projectId || g.siteId || g.structureId) return;
  const typed = g.kind==='build' || g.kind==='建造';
  if (typed && g.target && keys.includes(g.target)) return g.target;
  if (!g.text || (!typed && (g.target || g.progress))) return;
  const explore = /^(?:explore|exploration|探索)$/iu.test(g.kind ?? '');
  if ((!typed && g.kind && !explore) || (!typed && !explore && !building.test(g.text)) ||
      other.test(g.text.split(/[（(，。]/u,1)[0])) return;
  if (explore && !/^(?:完成|建好|盖好|搭好|建造|继续施工|继续建造|完工|finish building|complete construction)/iu.test(g.text.trim())) return;
  const words = new Set(ids(g.text));
  // Exact tokens only. Never bind a prefix of a missing revision.
  const cited = keys.filter(key=>words.has(key));
  if (cited.length) {
    if(cited.length!==1 || (!typed && !book.binding?.(cited[0]))) return;
    return cited[0];
  }
  if(explore || g.target || [...words].some(x=>/-v\d+$/iu.test(x))) return;
  const targets = new Map<string,number[]>();
  for (const step of g.plan?.steps ?? []) {
    if (step.state!=='pending' || !placement.test(step.do) || other.test(step.do)) continue;
    for (const p of points(step.do)) targets.set(p.join(','),p);
  }
  if (targets.size<2) return;
  const matches = keys.filter(key=>{
    const b=book.binding?.(key);
    if(!b || (b.startedAt==null && !b.protectExisting)) return false;
    const steps=book.get(key)?.plan?.steps;
    return steps && [...targets.values()].every(p=>steps.some(step=>occupies(step,b.anchor,p)));
  });
  return matches.length===1 ? matches[0] : undefined;
}

/** Don't manufacture a site or an inventory obligation from a catalogue query.
 * A design/import task may refer to a template that does not exist locally yet. */
export function unavailableBuildKey(g:Intent, loaded:readonly string[]):string|undefined {
  if (g.siteId || g.evidenceScope || g.projectId || g.structureId || g.blueprint || g.target ||
      !/蓝图|blueprint/iu.test(g.text) || !/(?:建成|施工|搭建|建造|从蓝图变成|落地|完工|补建)/u.test(g.text)
      || /设计|构思|导入|加载|装载|编写|寻找|查找|生成|选图/u.test(g.text)) return;
  const keys=ids(g.text).filter(id=>/^[a-z][\w-]+-v\d+$/iu.test(id));
  return keys.length===1 && !loaded.includes(keys[0]) ? keys[0] : undefined;
}
