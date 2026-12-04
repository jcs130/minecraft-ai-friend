import type { EventEnvelope, ToolOutcome, WorldRequestFacts } from './contracts.ts';

const nonProgressSkills = new Set(['observe', 'probe', 'check', 'look', 'menu_close', 'chat', 'wait']);

/** Small, current facts for idle cues. Simulator estimates never hold the body. */
export interface IdleWorkFacts {
  sampledAtMs: number;
  goal?: { slot: number; revision: number; text: string; next: string; completed: number; total: number };
  furnace?: { at: readonly [number, number, number]; loadedAtMs: number; estimatedDoneAtMs: number };
}

/** Only an admitted physical task restarts the pre-poll idle window. Immediate
 * receipts, chat, preview, and game queries lack start/ownership evidence. */
export function acceptedIdleWork(name: string, args: Record<string, unknown>, result: ToolOutcome): boolean {
  const receipt = result.execution;
  if (result.failed || !receipt || receipt.terminal || !['accepted', 'running'].includes(receipt.phase)) return false;
  if (name === 'mc_script') return receipt.kind === 'method';
  return receipt.kind === 'task' && name === 'mc_do' && Array.isArray(args.steps)
    && args.steps.some(step => step && typeof step.skill === 'string' && step.dryRun !== true
      && !nonProgressSkills.has(step.skill));
}

/** A terminal by itself isn't evidence of physical progress. A blocked parent
 * may nevertheless have validated effects from its earlier successful steps. */
export function idleTaskEffect(event: Pick<EventEnvelope, 'execution'>): boolean {
  const receipt = event.execution;
  const steps = receipt?.evidence?.steps;
  return receipt?.kind === 'task' && receipt.terminal && Array.isArray(steps)
    && steps.some(step => {
      const effect = step?.observedEffect;
      if (nonProgressSkills.has(step?.skill) || effect?.schema !== 'agent-mc-observed-effect/v1'
        || !['ok', 'partial'].includes(step?.outcome)) return false;
      return effect.changed?.target === true || effect.changed?.inventory === true || effect.changed?.position === true;
    });
}

export function currentIdleWork(facts: WorldRequestFacts | null, nowMs: number): IdleWorkFacts | undefined {
  const work = facts?.idleWork;
  if (!work || !Number.isFinite(work.sampledAtMs) || work.sampledAtMs > nowMs || nowMs - work.sampledAtMs > 10_000) return;
  return work;
}

export function describeIdleWork(work: IdleWorkFacts | undefined): string[] {
  const lines: string[] = [];
  if (work?.goal) {
    const { slot, revision, text, next, completed, total } = work.goal;
    lines.push(`当前未完目标 #${slot} v${revision}（${completed}/${total}）：${text}。下一步：${next}。`);
  }
  if (work?.furnace) {
    const remaining = Math.max(0, Math.ceil((work.furnace.estimatedDoneAtMs - work.sampledAtMs) / 1000));
    lines.push(`炉子 (${work.furnace.at.join(', ')}) 有已记录的后台烧炼，预计剩 ${remaining} 秒，实际成品须核对输出槽；身体可以同时做别的事。`);
  }
  return lines;
}
