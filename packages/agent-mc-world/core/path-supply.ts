import type { LandscapeTerrainSampler } from './blueprint-landscape.ts';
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
