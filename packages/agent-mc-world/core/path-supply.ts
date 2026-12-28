import type { BlueprintBook } from './blueprint-book.ts';
import type { PositionXYZ } from './blueprint.ts';
import type { LandscapePlanRequest, LandscapeTerrainSampler } from './blueprint-landscape.ts';
import { routePavedTrail } from './blueprint-trail.ts';
import type { GoalProbeContext } from './goal-plan.ts';
import { trailStyle, type PathVisit } from './goal-path.ts';

/**
 * A cost estimate at a verified destination, never a construction receipt.
 * Read only the same local surface as narrow road planning. Results are
 * disposable: neither inferred blocks nor these numbers enter path proof,
 * memory, the material ledger, or the persistent goal.
 */
export class PathSupplySurvey {
  private last?: {scope:string; slot:number; created:number; revision:number; at:number};
  private cost?:{visit:PathVisit;need:number};
  clearEstimate(){this.cost=undefined;}
  estimate(v:PathVisit,now:number) {
    return this.cost?.visit===v && now>=v.at && now-v.at<60_000 ? this.cost.need : undefined;
  }
  constructor(private readonly clock=()=>performance.now()) {}

  brief(visit:PathVisit, ctx:GoalProbeContext, terrain:()=>LandscapeTerrainSampler):string|undefined {
    const p=visit.path;
    const style=trailStyle(p);
    if (!style || !visit.scope || ctx.dimension!==p.dimension || ctx.inventoryInFlight ||
        ctx.inventoryReady?.()!==true || ctx.cursorClear?.()!==true) return;
    const prev=this.last;
    if (prev && prev.scope===visit.scope && prev.slot===visit.slot && prev.created===visit.created &&
        prev.revision===visit.revision && visit.at>=prev.at && visit.at-prev.at<60_000) return;
    const sampler=terrain();
    const read=sampler.blockNameAt;
    if (!read) return;
    this.last={scope:visit.scope,slot:visit.slot,created:visit.created,revision:visit.revision,at:visit.at};
    // The estimator is optional on a hot path. Abandon it when the next
    // chunk is expensive rather than delaying the completion event.
    const start=this.clock(), budget=Symbol('budget');
    let reads=0;
    try {
      const route=routePavedTrail(p.at,p.to,p.is,{...sampler,blockNameAt:(x,y,z)=>{
        if (++reads>8192 || ((reads&63)===0 && this.clock()-start>=20)) throw budget;
        return read(x,y,z);
      }});
      const label='目标 #'+visit.slot+' 到端点≠铺通。';
      if ('error' in route) return label+'本地试算未成路，核实支撑和净空后改线或分段。';
      this.cost={visit,need:route.missing.length};
      if (!route.missing.length) return label+'候选线无需补块，仍需核验原段连通与实际通行。';
      const have=ctx.world.inventory().get(p.is)??0;
      if (!Number.isSafeInteger(have)||have<0) return;
      const need=route.missing.length, gap=Math.max(0,need-have);
      return label+'沿坡候选 '+route.path.length+' 格，含支撑估需另铺 '+p.is+'×'+need+
        '，随身 '+have+(gap?'，估缺 '+gap:'，数量够')+'。可用 mc_blueprint plan(kind=road,width=1,style='+style+
        ',key=新键,from=['+p.at.join(',')+'],to=['+p.to.join(',')+'])。先核对权限与现场。';
    } catch (e) {
      if (e!==budget) throw e;
      return;
    }
  }
}

/** Remember one scoped design through model handoffs. It is a reference, never
 * proof of what the builder placed. Existing placements are read from the
 * current binding only. Discard on transfer, rebind, unload or replacement. */
type TrailRequest = Pick<LandscapePlanRequest,'from'|'to'|'kind'|'style'|'width'>;
type TrailDraft = {scope:string; key:string; versionId:string; from:string; to:string;
  style:string; anchor: PositionXYZ; created:number; estimate?:number};
export interface TrailCue {label:string; initial?:number}

export class RecentTrail {
  private pending?:TrailDraft;

  remember(req:TrailRequest, scope:string, key:string, versionId:string,
    anchor: PositionXYZ, estimate:number|undefined, now:number) {
    if (!scope || req.kind!=='road'||req.width!==1 ||
        !Array.isArray(req.from)||req.from.length!==3 || !Array.isArray(req.to)||req.to.length!==3) return;
    this.pending={scope,key,versionId,from:req.from.join(','),to:req.to.join(','),
      style:req.style??'cobble',anchor:[...anchor],created:now,estimate};
  }

  find(p: PathVisit['path'], scope:string, book:BlueprintBook,
    anchors:ReadonlyMap<string, PositionXYZ>, now:number):TrailCue|undefined {
    const d=this.pending;
    if (!d || d.scope!==scope || now<d.created || now-d.created>=30*60_000 ||
        d.style!==trailStyle(p) || !((d.from===p.at.join(',') && d.to===p.to.join(',')) ||
          (d.to===p.at.join(',') && d.from===p.to.join(','))) || book.get(d.key)?.versionId!==d.versionId) return;
    const bound=book.binding(d.key);
    if ((bound?.anchor??anchors.get(d.key))?.join(',')!==d.anchor.join(',')) return;
    const counts=bound?.totalCells && bound.matchedCells!=null
      ? ' 上次核对'+bound.matchedCells+'/'+bound.totalCells : '';
    return {label:'沿用蓝图 '+d.key+' ['+d.anchor.join(',')+']'+counts,
      initial:!bound && now-d.created<60_000 ? d.estimate : undefined};
  }
}

/** A compact live cue shared by the next snapshot and handoff. Never reuse a
 * previous bag count or substitute a similarly named material. */
export function pathStockLine(p:PathVisit['path'],ctx?:GoalProbeContext,need?:number,draft?:TrailCue) {
  const style=trailStyle(p);
  const suffix=draft ? '；'+draft.label : style && need!==0 ? '；mc_blueprint plan road width=1 style='+style : '';
  if(draft) need=draft.initial;
  if(!ctx || ctx.dimension!==p.dimension || ctx.inventoryInFlight ||
     ctx.inventoryReady?.()!==true || ctx.cursorClear?.()!==true) return '库存待确认'+suffix;
  const bag=ctx.world.inventory();
  const n=bag.get(p.is)??0;
  if(!Number.isSafeInteger(n)||n<0) return '库存待确认'+suffix;
  const gap=need===undefined?'':(draft?'，设计估需':'，到达时估需')+need+'，按现包估缺'+Math.max(0,need-n);
  return '随身同材×'+n+gap+'，异材不计'+suffix;
}
