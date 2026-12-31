/** Opt-in one-shot planning. The host chooses the provider and the cost
 * ceiling. No credentials, tool list, personal memory or action authority. */
export interface MinecraftPlanningRequest {
  trigger: 'complex-goal' | 'repeated-block';
  goal?: {
    slot: number;
    revision: number;
    description: string;
    pending: string[];
    checks: string[];
    progress?: { current:number; total:number|null };
  };
  attempts: { id?: number; skill: string; blocked: string; code?: string }[];
  position: [number, number, number];
  /** Local signal that conflicting work is still in flight. Never sent to a provider. */
  unresolvedAction?: boolean;
  /** Absent while a click is unresolved. The list may omit carried items. */
  sampledStock?: [string, number][];
}
export interface MinecraftPlanAdvice {
  next: string;
  verify: string;
  alternative: string;
}
export type MinecraftPlanningPort =
  (input: MinecraftPlanningRequest, signal: AbortSignal) => Promise<MinecraftPlanAdvice>;
