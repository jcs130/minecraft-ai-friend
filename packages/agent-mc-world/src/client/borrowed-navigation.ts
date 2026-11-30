import type { Bot } from 'mineflayer';
import { breathingReadout, installBreathingReadings } from '../../core/breathing.ts';
import { wetContainerApproach } from '../../core/container-water-footing.ts';
import { onConnectionEnd } from '../../core/connection-end.ts';
import { Aborted, SkillBlocked } from '../../core/skill-context.ts';
import { movementReadout } from '../../core/skills-control.ts';
import { observeStatusEffects, remainingWaterBreathingMs } from '../../core/status-effects.ts';
import { lastSwimResult, progressingSwim, skillSwim, type SwimBlockedSegment } from '../../core/swim-route.ts';
import { installTreadWater, unwedgeBody } from '../../core/travel.ts';

export interface BorrowedWaterNavigationOptions {
  passiveAscent?(): boolean;
  isEnvironmentOwner?(): boolean;
}

/** Install after pathfinder. The host retains the body queue and emergency reflex. */
export function installBorrowedWaterNavigation(bot: Bot, options: BorrowedWaterNavigationOptions = {}): () => void {
  const detachBreathing = installBreathingReadings(bot);
  const detachTreading = installTreadWater(bot, options.passiveAscent, options.isEnvironmentOwner);
  observeStatusEffects(bot);
  return () => { detachTreading(); detachBreathing(); };
}

export interface BorrowedWaterStatus {
  headWet: boolean | null;
  bodyWet: boolean | null;
  dryFooting: boolean;
  oxygen: number | null;
  oxygenFresh: boolean;
  progressingSwim: boolean;
}

/** Use the already installed observation session. A numeric air reading alone is not proof of a fresh refill. */
export function readBorrowedWaterStatus(bot: Bot, nowMs = Date.now()): BorrowedWaterStatus {
  const breath = breathingReadout(bot, { attach: false });
  const entity = bot.entity as (Bot['entity'] & { isInLava?: boolean }) | undefined;
  const riding = (bot as Bot & { vehicle?: unknown }).vehicle != null;
  const age = nowMs - Date.parse(breath.oxygenUpdatedAt ?? '');
  return {
    headWet: breath.headWet,
    bodyWet: breath.bodyWet,
    dryFooting: entity?.onGround === true && entity.isInLava !== true && breath.bodyWet === false && !riding,
    oxygen: breath.oxygen,
    oxygenFresh: breath.oxygen !== null && age >= 0 && age <= 2_000,
    progressingSwim: progressingSwim(bot, nowMs),
  };
}

/** Shared wet approach start for a station or a container. It never starts movement. */
export { wetContainerApproach as readBorrowedWetApproachPosition };

export interface BorrowedBankRecoveryOptions {
  aborted(): boolean;
  taskId?: number;
  maxDurationMs?: number;
}

export interface BorrowedBankRecovery {
  outcome: 'arrived' | 'unavailable' | 'blocked' | 'aborted';
  reason: string | null;
  from: { x: number; y: number; z: number } | null;
  position: { x: number; y: number; z: number } | null;
  failedSegments: readonly SwimBlockedSegment[];
}

/** The host calls this while its current task owns the body. Uses loaded geometry and ordinary inputs. */
export async function swimBorrowedBodyToBank(bot: Bot, options: BorrowedBankRecoveryOptions): Promise<BorrowedBankRecovery> {
  const prior = lastSwimResult(bot);
  const start = bot.entity?.position;
  const from = start ? { x: start.x, y: start.y, z: start.z } : null;
  const result = (outcome: BorrowedBankRecovery['outcome'], reason: string | null): BorrowedBankRecovery => {
    const p = bot.entity?.position;
    const evidence = lastSwimResult(bot);
    return { outcome, reason, from, position: p ? { x: p.x, y: p.y, z: p.z } : null,
      failedSegments: evidence !== prior ? evidence?.failedSegments ?? [] : [] };
  };
  if (options.aborted()) return result('aborted', 'cancelled');
  if (!start || !bot.physicsEnabled) return result('unavailable', 'body_not_ready');
  const reading = readBorrowedWaterStatus(bot);
  if ((bot as Bot & { vehicle?: unknown }).vehicle != null) return result('unavailable', 'vehicle_attached');
  if (reading.bodyWet !== true || reading.headWet === null) return result('unavailable', 'water_state_unconfirmed');
  if (reading.headWet && remainingWaterBreathingMs(bot) === 0) {
    if (!reading.oxygenFresh || reading.oxygen === null) return result('unavailable', 'oxygen_unconfirmed');
    if (reading.oxygen <= 6) return result('unavailable', 'low_oxygen');
  }

  let invalidated = false;
  const invalidate = (): void => { invalidated = true; };
  const aborted = (): boolean => invalidated || options.aborted();
  const detachEnd = onConnectionEnd(bot, invalidate);
  bot.on('death', invalidate);
  bot.on('respawn', invalidate);
  bot.on('forcedMove', invalidate);
  try {
    await skillSwim(bot, {
      at: [Math.floor(start.x), Math.floor(start.y), Math.floor(start.z)], seekBank: true,
      maxDurationMs: options.maxDurationMs,
    }, { aborted, taskId: options.taskId });
    return result('arrived', null);
  } catch (error) {
    if (aborted() || error instanceof Aborted) return result('aborted', 'cancelled');
    if (error instanceof SkillBlocked) return result('blocked', error.message);
    throw error;
  } finally {
    detachEnd();
    bot.off('death', invalidate);
    bot.off('respawn', invalidate);
    bot.off('forcedMove', invalidate);
  }
}

/** Uses only short sneak movements on verified stable footing. The host first drops its pathfinder goal. */
export async function unwedgeBorrowedBody(bot: Bot, options: Pick<BorrowedBankRecoveryOptions, 'aborted' | 'taskId'>): Promise<number> {
  if (options.aborted() || !bot.entity?.position || !bot.physicsEnabled) return 0;
  const reading = movementReadout(bot);
  if (reading.bodyWet !== false || reading.vehicleAttached || reading.onGround !== true) return 0;
  try { return await unwedgeBody(bot, options); }
  catch (error) {
    if (error instanceof Aborted) return 0;
    throw error;
  }
}
