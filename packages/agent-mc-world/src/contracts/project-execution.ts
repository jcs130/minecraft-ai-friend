import type { WorkReference } from './work-state.ts';

/** Identity of a specific construction attempt. Never a client authorization token. */
export interface ProjectExecution extends WorkReference {
  world: string;
  generation: number;
  slot: number;
  step: number;
  blueprint: string;
  version: string;
  anchor: [number, number, number];
  siteStartedAt: number;
}
export interface ProjectReceipt {
  reference: ProjectExecution;
  task: string;
  observedAt: number;
  /** Optional, only for comparable surveys of this exact binding. */
  measurement?: { matched: number; total: number; delta: number };
  /** Observed positions, not a permission to clear or an exhaustive diff. */
  conflicts: Array<{ at: [number, number, number]; expected: string; actual: string }>;
}

export function sameProjectAttempt(a: ProjectExecution, b: ProjectExecution): boolean {
  return a.scope.realm === b.scope.realm && a.scope.agent === b.scope.agent && a.scope.account === b.scope.account
    && a.instance === b.instance && a.subject === b.subject && a.revision === b.revision && a.slot === b.slot
    && a.step === b.step && a.world === b.world && a.generation === b.generation
    && a.blueprint === b.blueprint && a.version === b.version && a.siteStartedAt === b.siteStartedAt
    && a.anchor.every((n,i)=>n===b.anchor[i]);
}
