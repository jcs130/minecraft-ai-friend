import { nativeEngageIntent, type CombatDecisionFrame } from '../../core/combat-decision-types.ts';

/** Thin *passive* telemetry, never reuse a decision. No live execution,
 * abstention feedback, tactic program, or emergency uses this sampler. */
export class ShadowSampling {
  private last?: {key:string; at:number; origin:number[]; skipped:number};
  reset(){ this.last=undefined; }
  /** null means skip this duplicate sample. Otherwise return how many
   * redundant requests were avoided before this new sample. */
  sample(frame:CombatDecisionFrame, policy:string, now:number):number|null {
    const f=frame.battlefield, a=f.action, self=f.self, pos=self.position;
    if (!Number.isFinite(now) || !pos?.every(Number.isFinite) || a.emergency ||
        frame.program || frame.policy || !frame.candidates.length ||
        frame.candidates.some(c=>c.kind==='cast' || c.kind==='method')) { this.reset(); return 0; }
    const actors=f.actors.filter(e=>e.relation!=='neutral'||e.entityId===a.targetEntityId||
      e.targetEntityId!=null).map(e=>[
        e.entityId,e.uuid,e.type,e.relation,e.lineOfSight,e.targetEntityId,
        e.distance==null ? null : e.distance<=3 ? 'reach':e.distance<=8?'near':'far',
        e.health.current==null ? null : e.health.current<=0 ? 'dead':'alive',
      ]).sort((l,r)=>String(l[0]).localeCompare(String(r[0])));
    const key=JSON.stringify([policy,f.connectionGeneration,f.dimension,f.world?.key,f.world?.revision,
      frame.tacticRevision,frame.survival,frame.loadout,self.entityId,self.health.current,self.health.max,
      self.food,self.equipment,a.taskId,a.step,a.targetEntityId,a.followTarget,a.fighting,a.tracking,a.canStep,
      a.sinceHitMs!=null && a.sinceHitMs<1000,actors,f.omitted,
      frame.candidates.map(c => {
        if (c.kind === 'search') return [c.kind,c.clueKey,c.source,c.sidestep,c.destination.map(Math.floor)];
        // Only a native long-range description embeds the sampled distance.
        // Keep the actual intent intact for the next request and for live play.
        if (c.kind !== 'engage' || c.id !== 'engage_' + c.targetId) return c;
        const actor = f.actors.find(e => e.entityId === c.targetId && e.uuid === c.uuid);
        if (!actor || actor.relation !== 'hostile' || !actor.lineOfSight || actor.distance == null
          || !Number.isFinite(actor.distance) || actor.distance <= 8 || c.intent !== nativeEngageIntent(actor)) return c;
        return [c.kind, c.id, c.targetId, c.uuid, actor.health.current, Math.floor(actor.distance / 4)];
      }),
      frame.skills.map(s=>[s.spell,s.available,s.manaCost,s.block,s.cooldownRemainingMs===null?null:s.cooldownRemainingMs>0])]);
    const old=this.last;
    const busy=a.fighting||a.tracking||a.targetEntityId!=null;
    const interval=busy ? 3500 : 12000;
    if (old && old.key===key && now>=old.at && now-old.at<interval &&
        Math.hypot(...pos.map((n,i)=>n-old.origin[i]!))<(busy?3:8)) {
      old.skipped++;
      return null;
    }
    this.last={key,at:now,origin:[...pos],skipped:0};
    return old?.skipped??0;
  }
}
