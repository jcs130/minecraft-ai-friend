import type { Bot } from 'mineflayer';
import { breathingReadout, installBreathingReadings } from '../../core/breathing.ts';
import { wetContainerApproach } from '../../core/container-water-footing.ts';
import { onConnectionEnd } from '../../core/connection-end.ts';
import { Aborted, SkillBlocked } from '../../core/skill-context.ts';
import { movementReadout } from '../../core/skills-control.ts';
import { observeStatusEffects, remainingWaterBreathingMs } from '../../core/status-effects.ts';
import { cancelSwimInput, lastSwimResult, planSwim, progressingSwim, skillSwim, type SwimBlockedSegment,
  type SwimPlan, type SwimResult } from '../../core/swim-route.ts';
import { installTreadWater, passiveWaterAscentBlocked, unwedgeBody } from '../../core/travel.ts';
import { swimWaterlineCell } from '../../core/water-observation.ts';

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
  passiveAscentBlocked: boolean;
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
    dryFooting: entity?.onGround === true && entity.isInLava !== true && breath.bodyWet === false && !riding && !swimWaterlineCell(bot),
    oxygen: breath.oxygen,
    oxygenFresh: breath.oxygen !== null && age >= 0 && age <= 2_000,
    progressingSwim: progressingSwim(bot, nowMs),
    passiveAscentBlocked: passiveWaterAscentBlocked(bot),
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

export interface BorrowedTargetSwimOptions extends BorrowedBankRecoveryOptions {
  at: [number, number, number];
  reserveOxygen?: number;
  dryRun?: boolean;
}

export interface BorrowedTargetSwim {
  outcome: BorrowedBankRecovery['outcome'] | 'preview';
  reason: string | null;
  position: BorrowedBankRecovery['position'];
  swim: SwimResult | null;
  plan: SwimPlan | null;
}

const currentBorrowedSwims = new WeakMap<Bot, (reason: string) => void>();

/** Relinquish borrowed input before a higher-priority rescue starts. */
export function cancelBorrowedWaterControl(bot: Bot, reason: string): void {
  currentBorrowedSwims.get(bot)?.(reason);
}

function waterReadiness(bot: Bot, reserve: number): string | null {
  if (!bot.entity?.position || !bot.physicsEnabled) return 'body_not_ready';
  const reading = readBorrowedWaterStatus(bot);
  if ((bot as Bot & { vehicle?: unknown }).vehicle != null) return 'vehicle_attached';
  if ((reading.bodyWet !== true && !swimWaterlineCell(bot)) || reading.headWet === null) return 'water_state_unconfirmed';
  if (reading.headWet && remainingWaterBreathingMs(bot) === 0) {
    if (!reading.oxygenFresh || reading.oxygen === null) return 'oxygen_unconfirmed';
    if (reading.oxygen <= reserve) return 'low_oxygen';
  }
  return null;
}

function borrowSwimLife(bot: Bot, options: BorrowedBankRecoveryOptions, ownsInput: boolean) {
  let reason: string | null = null;
  const invalidate = (why: string): void => {
    if (reason !== null) return;
    reason = why;
    if (ownsInput) cancelSwimInput(bot, why);
  };
  const invalidateLife = (): void => invalidate('cancelled');
  const aborted = (): boolean => reason !== null || options.aborted();
  if (ownsInput) currentBorrowedSwims.set(bot, invalidate);
  const detachEnd = onConnectionEnd(bot, invalidateLife);
  bot.on('death', invalidateLife);
  bot.on('respawn', invalidateLife);
  bot.on('forcedMove', invalidateLife);
  return {
    context: { aborted, taskId: options.taskId },
    cancelReason: () => reason ?? 'cancelled',
    dispose() {
      if (currentBorrowedSwims.get(bot) === invalidate) currentBorrowedSwims.delete(bot);
      detachEnd();
      bot.off('death', invalidateLife);
      bot.off('respawn', invalidateLife);
      bot.off('forcedMove', invalidateLife);
    },
  };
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
  if (!start) return result('unavailable', 'body_not_ready');
  if (currentBorrowedSwims.has(bot)) return result('unavailable', 'water_control_busy');
  const readiness = waterReadiness(bot, 6);
  if (readiness) return result('unavailable', readiness);

  const life = borrowSwimLife(bot, options, true);
  try {
    await skillSwim(bot, {
      at: [Math.floor(start.x), Math.floor(start.y), Math.floor(start.z)], seekBank: true,
      maxDurationMs: options.maxDurationMs,
    }, life.context);
    return result('arrived', null);
  } catch (error) {
    if (life.context.aborted() || error instanceof Aborted) return result('aborted', life.cancelReason());
    if (error instanceof SkillBlocked) return result('blocked', error.message);
    throw error;
  } finally {
    life.dispose();
  }
}

/** Plan or perform a bounded three-dimensional route on the host's already connected body. */
export async function swimBorrowedBodyToTarget(bot: Bot, options: BorrowedTargetSwimOptions): Promise<BorrowedTargetSwim> {
  const prior = lastSwimResult(bot);
  let plan: SwimPlan | null = null;
  const result = (outcome: BorrowedTargetSwim['outcome'], reason: string | null): BorrowedTargetSwim => {
    const p = bot.entity?.position;
    const swim = lastSwimResult(bot);
    return { outcome, reason, position: p ? { x: p.x, y: p.y, z: p.z } : null,
      swim: options.dryRun || swim === prior ? null : swim, plan };
  };
  if (options.aborted()) return result('aborted', 'cancelled');
  if (!options.dryRun && currentBorrowedSwims.has(bot)) return result('unavailable', 'water_control_busy');
  const reserveOxygen = options.reserveOxygen ?? 6;
  const maxDurationMs = options.maxDurationMs ?? 45_000;
  if (!Number.isInteger(maxDurationMs) || maxDurationMs < 1_000 || maxDurationMs > 90_000
    || !Number.isInteger(reserveOxygen) || reserveOxygen < 6 || reserveOxygen > 16) return result('blocked', 'invalid_parameters');
  const readiness = waterReadiness(bot, reserveOxygen);
  if (readiness) return result('unavailable', readiness);

  const life = borrowSwimLife(bot, options, !options.dryRun);
  try {
    if (options.dryRun) {
      plan = await planSwim(bot, options.at, reserveOxygen, life.context.aborted);
      if (life.context.aborted()) return result('aborted', life.cancelReason());
      return result('preview', plan.reason);
    }
    await skillSwim(bot, { at: options.at, reserveOxygen, maxDurationMs }, life.context);
    return result('arrived', null);
  } catch (error) {
    if (life.context.aborted() || error instanceof Aborted) return result('aborted', life.cancelReason());
    if (error instanceof SkillBlocked) {
      const evidence = lastSwimResult(bot);
      return result('blocked', (evidence !== prior ? evidence?.reason : null) ?? error.message);
    }
    throw error;
  } finally {
    life.dispose();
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
