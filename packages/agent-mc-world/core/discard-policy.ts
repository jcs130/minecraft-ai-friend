import type { SkillCall } from './skills.ts';

/** Each ground drop needs its own chance for the server to reconcile and report
 * immediate pickup. Bound the unattended sequence, never the wait per item. */
export const TOSS_SETTLE_MS = 4_000;
export const MAX_LOOSE_TOSSES = 6;

export function looseTossIssue(steps: readonly SkillCall[]): string | null {
  let n = 0;
  for (const step of steps) {
    // pick narrows the item, not the recipient. Do not count named delivery,
    // explicit ground destinations, or returning control of a held cursor.
    if (step.skill === 'toss' && !step.target && step.at === undefined && !step.cursor) n++;
  }
  if (n <= MAX_LOOSE_TOSSES) return null;
  return `本单含 ${n} 步未指定去向的 toss，仅核对回拾就需 ${n * TOSS_SETTLE_MS / 1000} 秒，最多 ${MAX_LOOSE_TOSSES} 步。整单未执行，原队列保留。`
    + '先保留目标材料，优先 stow。只为腾格时选一整堆确实不需要的物品，核对 mc_bag { "detail":"slots" } 的 freeSlots 再决定，勿拆单照抄。';
}
