import type { Bot } from 'mineflayer';
import type { MinecraftGoal } from './goal-board.ts';
import { stockLabels } from './goal-delivery.ts';
import { invalidMiningJudgment, miningOutcome, observedOutput } from './goal-output.ts';
import { dropNamesOf } from './inventory.ts';

type Reports = Parameters<typeof observedOutput>[0];
type Step = MinecraftGoal['plan']['steps'][number];

function exact(ids: Readonly<Record<string,unknown>>, name: string) {
  return Object.hasOwn(ids, name) ? name : stockLabels(ids).get(name);
}

/** Resolve all options or none. A custom recipe the client cannot identify
 * must not silently turn an OR into a requirement to mine. */
function options(bot: Bot, step: Step) {
  const target = miningOutcome(step);
  if (!target) return;
  const {blocksByName: blocks, itemsByName: items} = bot.registry;
  const ore = exact(blocks, target.ore) ?? (target.ore.endsWith('矿') ? exact(blocks, target.ore + '石') : null);
  const product = target.product && exact(items, target.product);
  if (!ore?.endsWith('_ore') || target.product && !product) return;
  const family = new Set([ore]);
  if (Object.hasOwn(blocks, 'deepslate_' + ore)) family.add('deepslate_' + ore);
  const ids = [...family].map(name => blocks[name]!.id);
  return { family, drops: dropNamesOf(bot, ids), product, target };
}

/** Check the action and its measured gain together. Old stock, a withdrawal,
 * a named biome, or a different block's bystander pickup cannot substitute.
 * The mined output need not still be held after a valid craft or deposit. */
export function miningOutputIssue(
  bot: Bot | null | undefined, goal: MinecraftGoal, step: Step, note: string,
  dimension: string, reports: Reports, now: number,
): string | undefined {
  if (step.state !== 'pending' || !miningOutcome(step)) return;
  if (invalidMiningJudgment(step, note)) return '验收条件没有变。按本步采集或合成实收核对；调整要求须先 revise。';
  if (!bot?.registry?.blocksByName || !bot.registry.itemsByName || !bot.registry.blocks || !bot.registry.items)
    return '等待本世界物品表就绪，先保留待办。';
  const required = options(bot, step);
  if (!required) return;
  let minedSince = Math.max(goal.at, goal.revisionStartedAt ?? 0), craftedSince = minedSince;
  for (const prior of goal.plan.steps) {
    if (prior.state !== 'judged' || prior.completedAt == null) continue;
    const used = options(bot, prior);
    if (!used) continue;
    if ([...used.family].some(id => required.family.has(id))) minedSince = Math.max(minedSince, prior.completedAt + 1);
    if (required.product && used.product === required.product) craftedSince = Math.max(craftedSince, prior.completedAt + 1);
  }
  for (const report of reports) {
    if (!Number.isFinite(report.at) || report.at > now) continue;
    if (required.product && observedOutput([report], craftedSince, dimension, required.product, 'craft')) return;
    for (const action of report.steps ?? []) {
      if (!action.skill || !['harvest','collect','dig','tunnel','excavate'].includes(action.skill)) continue;
      const effect = action.observedEffect;
      if (!effect?.after.inventory || !effect.changed.inventory) continue;
      // An exact single-block reading has stronger provenance than a bulk
      // sweep. Never credit an unrelated break beside dropped ore.
      if (effect.before.target && (action.skill === 'harvest' || action.skill === 'dig') &&
          (!required.family.has(effect.before.target.name) || !effect.changed.target ||
           effect.after.target?.name === effect.before.target.name)) continue;
      for (const item of required.drops) {
        if (observedOutput([{at:report.at, steps:[action]}], minedSince, dimension, item, 'acquire')) return;
      }
    }
  }
  return '缺少本次同世界的' + required.target.ore + '开采入包'
    + (required.product ? '或 ' + required.product + ' 合成' : '') + '增量。地标、取箱和其他物资不算。先核对回执，受阻用 block 保留进度。';
}
