import type { TaskReport } from './executor.ts';
import type { MinecraftGoal } from './goal-board.ts';
import { observedOutput } from './goal-output.ts';
import { goalPlanSummary, type GoalProbeContext } from './goal-plan.ts';

type Readback = Pick<TaskReport, 'taskId' | 'steps'> & { at: number; kind: string };
type Review = {
  step: number; task: number; at: number; revision: number; attempt?: string;
  epoch: number; realm: string; dimension: string; notified: boolean;
};

function eligible(goal: MinecraftGoal, step: number) {
  const row = goal.plan.steps[step - 1];
  return (!goal.status || goal.status === 'active') && !goal.recheckHold
    && row?.state === 'pending' && !row.verify?.length && !row.blocker
    && goalPlanSummary(goal.plan).next === row;
}

/** Report changes during recent steps, never infer intent, progress or
 * receipt of a particular commission. Product attribution requires its own
 * craft decision. Current counts are independent of the historical delta. */
function changes(reports: ReadonlyMap<number, Readback>, review: Review, since: number, ctx: GoalProbeContext) {
  const lines: string[] = [];
  const held = ctx.inventoryReady?.() === true && ctx.world.inventoryReady?.() === true
    ? ctx.world.inventory() : null;
  for (const [id, report] of reports) {
    if (id > review.task || report.taskId !== id || report.at > ctx.observedAt || report.at < since
        || !['done', 'partial', 'blocked'].includes(report.kind)) continue;
    for (const step of report.steps ?? []) {
      if (!step.skill || !['collect','pickup','harvest','fish','take','craft'].includes(step.skill)) continue;
      const effect = step.observedEffect;
      if (!effect?.after.inventory || !effect.before.inventory) continue;
      const craft = step.skill === 'craft';
      // Budget by step. A coincidental pickup alongside a requested stack
      // must not evict the preceding work step from a multi-recipe review.
      const gain: string[] = [];
      for (const [item, count] of Object.entries(effect.after.inventory)) {
        if (!/^[a-z0-9_.:-]{1,64}$/.test(item) || !Number.isSafeInteger(count)
            || !Number.isSafeInteger(effect.before.inventory[item] ?? 0)) continue;
        if (!observedOutput([{at: report.at, steps:[step]}], since, ctx.dimension, item, craft ? 'craft' : 'acquire')) continue;
        const delta = count - (effect.before.inventory[item] ?? 0);
        gain.push(item+'+'+delta+'(现'+(held ? held.get(item) ?? 0 : '待核')+')');
      }
      if (gain.length) lines.push('#'+id+' '+step.skill+' '+gain.slice(0, 3).join('、')+(gain.length>3?'等':''));
    }
  }
  return lines.slice(-4).join('；');
}

/** A rejected judgment is never replayed. Keep only the coordinates of the
 * interrupted check. It may resurface once on the existing goal event lane
 * and stays inspectable on demand while the same step is still pending. */
export class GoalTaskReviews {
  private readonly pending = new WeakMap<MinecraftGoal, Review>();

  wait(goal: MinecraftGoal, step: number, task: number, ctx: GoalProbeContext) {
    if (!eligible(goal, step) || !ctx.dimension || !ctx.realm) return;
    this.pending.set(goal, {step, task, at:ctx.observedAt, revision:goal.revision ?? 1, attempt:goal.evidenceScope,
      realm:ctx.realm, dimension:ctx.dimension, epoch:ctx.connectionGeneration, notified:false});
  }

  forget(goal: MinecraftGoal) { this.pending.delete(goal); }
  has(goal: MinecraftGoal) { return this.pending.has(goal); }

  read(goal: MinecraftGoal, ctx: GoalProbeContext, reports: ReadonlyMap<number, Readback>, notify: boolean) {
    const r = this.pending.get(goal);
    if (!r) return;
    if (ctx.realm !== r.realm || ctx.dimension !== r.dimension || r.epoch !== ctx.connectionGeneration
        || (goal.revision ?? 1) !== r.revision || r.attempt !== goal.evidenceScope || !eligible(goal,r.step)
        || ctx.observedAt < r.at || ctx.observedAt - r.at > 600_000) {
      if (notify) this.forget(goal);
      return;
    }
    if (notify && r.notified) return;
    const report = reports.get(r.task);
    if (report?.taskId !== r.task || !Number.isFinite(report.at) || report.at < r.at || report.at > ctx.observedAt
        || !['done','partial','blocked','cancelled','superseded'].includes(report.kind)) return;
    const since = Math.max(goal.at, goal.revisionStartedAt ?? 0, r.at - 120_000);
    const facts = changes(reports, r, since, ctx);
    if (notify) r.notified = true;
    return '#'+goal.slot+' v'+r.revision+' 第'+r.step+'步登记曾等任务#'+r.task+'（'+report.kind+'），仍未登记。'
      + (facts ? '同期背包变化：'+facts+'。' : '')
      + '对照原条件，证据齐再用 mc_goal milestone(slot='+goal.slot+',step='+r.step+',judgment)，勿重复做已完成动作。';
  }
}
