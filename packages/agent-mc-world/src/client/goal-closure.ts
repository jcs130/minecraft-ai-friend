import type { ToolOutcome } from './contracts.ts';

export const GOAL_CLOSURE_CONTRACT = ' Rejected done requests are marked failed and include the missing evidence. Every request checks current conditions. Repeated rejection does not close the host decision turn or change the goal.';

/** An optional reference to an existing goal, never a replacement write. */
export type MarkGoalRejection = (existing?: {slot:number; revision?:number}) => void;

export interface GoalClosureState {
  slot: number;
  identity: string;
  phase: string;
}

/** Recheck every closure and leave the next decision to the host. */
export function createGoalClosureHandler(options: {
  state(args: Record<string, unknown>): GoalClosureState | null;
  invoke(args: Record<string, unknown>, markPackRejection?: MarkGoalRejection): string | { text: string; accepted: boolean; waitingTaskId?: number };
  log(args: Record<string, unknown>, text: string): string;
}): (args: Record<string, unknown>, markPackRejection?: MarkGoalRejection) => string | ToolOutcome {
  const rejected = new Map<number, { identity: string; fingerprint: string }>();
  return (args,markPackRejection) => {
    const before = options.state(args);
    const response = markPackRejection ? options.invoke(args,markPackRejection) : options.invoke(args);
    const receipt = typeof response === 'string' ? response : response.text;
    const after = options.state(args);
    // A pending action is neither failed verification nor a reminder to
    // rewrite the claim. Do not poison the repeated-rejection fingerprint.
    if (typeof response !== 'string' && !response.accepted && response.waitingTaskId!==undefined) {
      return {text:options.log(args,receipt),failed:true,
        data:{status:'waiting_for_task',waitingTaskId:response.waitingTaskId,executed:false,changed:false}};
    }
    if (!before || !after || before.identity !== after.identity) {
      if (before) rejected.delete(before.slot);
      // Only legacy, string-only adapters need a text fallback. The board
      // reports acceptance independently of wording and unrelated plan updates.
      const refused = typeof response !== 'string' ? !response.accepted
        : /^\[mc_goal 失败\]|^判断未登记|^#\d+ 第 \d+ 步(?:判断自相矛盾|暂不能登记完成判断)|^#\d+ (?:没有重开|未修订|未标记阻塞|判断没登记|验收未通过|尚在等待验收|住所尚未验收|蓝图尚未验收|那一格本来就空着)/u.test(receipt);
      if (refused) {
        return {text: options.log(args, receipt), failed: true};
      }
      return options.log(args, receipt);
    }
    const fingerprint = `${after.phase}\n${receipt}`;
    const previous = rejected.get(after.slot);
    const repeated = previous?.identity === after.identity && previous.fingerprint === fingerprint;
    rejected.set(after.slot, { identity: after.identity, fingerprint });
    const hint = repeated
      ? '\n[目标结案] 同一拒绝结果。条件改变前勿重复 done，可继续其他活动。'
      : '\n[目标结案] 未完成结案。done 只核验并关闭目标，不会执行步骤或代填判断；判断型里程碑用 milestone 登记真实依据，机械条件按现场结果处理。';
    return { text: options.log(args, receipt + hint), failed: true };
  };
}
