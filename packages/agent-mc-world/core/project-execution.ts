import type { MinecraftGoal } from './goal-board.ts';
import type { BlueprintDiff } from './blueprint-plan.ts';
import type { PositionXYZ } from './blueprint.ts';
import type { BuildObservation } from './build-evidence.ts';
import { sameProjectAttempt, type ProjectExecution, type ProjectReceipt } from '../src/contracts/project-execution.ts';

type Goal = Pick<MinecraftGoal,'slot'|'at'|'revision'|'status'|'blueprint'|'target'|'kind'|'plan'|'recheckHold'>;

/** A recent job or a nearby building never wins an ambiguous selection. */
export function selectConstruction(goals: readonly Goal[], loaded: readonly string[], activeOnly=false) {
  const named = goals.flatMap(goal=>{
    const key = goal.blueprint || (goal.kind === 'build' ? goal.target : null);
    return key ? [{goal,key}] : [];
  });
  const active = named.filter(({goal:g})=>!g.recheckHold && (!g.status || g.status==='active'));
  const candidates = active.length || activeOnly ? active : named;
  if (candidates.length!==1 || !loaded.includes(candidates[0].key)) return null;
  return candidates[0];
}

export function executionReference(g:Goal, key:string, scope:ProjectExecution['scope'], world:string, generation:number,
  design:{versionId:string}, site:{anchor:PositionXYZ;startedAt:number|null;continuedFrom?:number}):ProjectExecution|null {
  const step=g.plan.steps.findIndex(s=>s.state==='pending');
  const siteStartedAt=site.continuedFrom ?? site.startedAt;
  if (!world || !design.versionId || step<0 || siteStartedAt==null || !Number.isSafeInteger(siteStartedAt) || !Number.isSafeInteger(g.at)) return null;
  return { scope, world, generation, subject:'blueprint:'+key, instance:g.slot+':'+g.at, slot:g.slot,
    revision:g.revision??1, step:step+1, blueprint:key, version:design.versionId, anchor:[...site.anchor], siteStartedAt };
}

/** Only the executor can settle a dispatch. Unmatched jobs don't overwrite remembered evidence. */
export class ProjectExecutions {
  private pending=new Map<string,ProjectExecution>();
  private latest=new Map<number, ProjectReceipt>();
  submit(task:string, ref:ProjectExecution) {
    this.pending.set(task,ref);
    if(this.pending.size>128) this.pending.delete(this.pending.keys().next().value!);
  }
  settle(task:string, ref:ProjectExecution|null, observations:readonly unknown[], now:number) {
    const expected=this.pending.get(task);
    this.pending.delete(task);
    if(!expected || !ref || !sameProjectAttempt(expected,ref)) return;
    const receipt:ProjectReceipt={reference:expected,task,observedAt:now,conflicts:[]};
    let found=false;
    for(const value of observations) {
      const obs=value as BuildObservation|undefined, p=obs?.project;
      if(!p || obs?.kind!=='build' || obs.mode==='temporary' || obs.effect==='trial' || p.key!==ref.blueprint
        || p.versionId!==ref.version || p.world!==ref.world || !p.anchor.every((n,i)=>n===ref.anchor[i])) continue;
      found=true;
      if (obs.mode==='blueprint' && p.matchedAfter!=null && p.totalCells!=null && p.matchedDelta!=null
        && p.matchedBefore!=null && p.matchedBefore+p.matchedDelta===p.matchedAfter
        && p.matchedAfter>=0 && p.matchedAfter<=p.totalCells) {
        receipt.measurement={matched:p.matchedAfter,total:p.totalCells,delta:p.matchedDelta};
      }
      // A later step can change an earlier obstruction. Never merge stale blockers back into it.
      receipt.conflicts=(p.conflicts??[]).slice(0,8);
    }
    if(!found) { this.latest.delete(ref.slot); return; }
    this.latest.set(ref.slot,receipt);
    return receipt;
  }
  current(ref:ProjectExecution|null, now:number) {
    const r=ref && this.latest.get(ref.slot);
    if(r && ref && sameProjectAttempt(r.reference,ref) && now>=r.observedAt && now-r.observedAt<=90_000) return r;
  }
}

const point=(at:readonly number[])=>'['+at.join(',')+']';
const short=(id:string)=>id.replace(/^minecraft:/,'').split('[')[0];
export function conflictLine(cells:ProjectReceipt['conflicts']) {
  return cells.slice(0,3).map(c=>point(c.at)+short(c.actual)+'→'+short(c.expected)).join('、');
}

/** Reject a corrupted transcription instead of silently replacing a player's unrelated instruction. */
export function checkedBlockerReason(reason:string, receipt:ProjectReceipt|undefined) {
  if (!receipt?.conflicts.length) return {reason};
  const cells=receipt.conflicts, summary=conflictLine(cells);
  const coords=[...reason.matchAll(/[(（\[]\s*(-?\d+)\s*[,，]\s*(-?\d+)\s*[,，]\s*(-?\d+)\s*[)）\]]/gu)].map(x=>x.slice(1,4).map(Number));
  const known=coords.map(at=>cells.some(c=>c.at.every((x,i)=>at[i]===x)));
  if (known.some(Boolean) && !known.every(Boolean)) {
    return {error:'坐标与原施工回执不一致。'+summary+'。本次未改目标。记录该占格只写原因，不要重抄坐标；另有阻碍请复测。'};
  }
  if (coords.length) return {reason};
  return {reason:('上次占格 '+summary+'。'+reason).slice(0,2000)};
}

/** Diff coordinates are local; every action candidate below is in absolute world coordinates.
 * Do not disclose the material of an unseen obstacle, infer permission, or call a cell reachable. */
export function projectGapPage(diff:BlueprintDiff, anchor:PositionXYZ, offset=0, limit=16) {
  if(diff.unknown) return;
  const cells:{at:number[];item:string;conflict:boolean}[]=[];
  let listed=0;
  for(const step of diff.remaining) {
    for(const p of diff.placements[step.index] ?? []) {
      if(listed++ < offset || cells.length>=limit) continue;
      const at=p.map((v,i)=>v+anchor[i]);
      const conflict=diff.conflicts.some(c=>c.pos.every((v,i)=>v===at[i]));
      cells.push({at,item:short(step.item),conflict});
    }
  }
  const missing=Number.isFinite(diff.total-diff.matched)?diff.total-diff.matched:listed;
  return {missing, listed, offset, cells, nextOffset:offset+cells.length<listed?offset+cells.length:null,
    airConflicts:diff.conflictCounts['should-be-air']};
}

export function describeGapPage(page:ReturnType<typeof projectGapPage>):string {
  if(!page) return '';
  const {missing,listed,offset,cells,nextOffset,airConflicts}=page;
  const range=cells.length && (offset || nextOffset!=null) ? '（仅列第'+(offset+1)+'–'+(offset+cells.length)+'格）' : '';
  const points=cells.map(c=>point(c.at)+c.item+(c.conflict?'(冲突)':'')).join('、');
  const more=nextOffset!=null?'，续查 inspect.gapOffset='+nextOffset:'';
  return (missing?'全图还差'+missing+'格'+range+(points?'，按图待核世界格 '+points:'')
    +(listed<missing?'，另核多格结构或附属部分':'')+more+'。':'')+(airConflicts?'另有设计净空占格×'+airConflicts+'。':'');
}

export function remainingCandidates(diff: BlueprintDiff, anchor:PositionXYZ):string {
  return describeGapPage(projectGapPage(diff,anchor,0,4));
}
