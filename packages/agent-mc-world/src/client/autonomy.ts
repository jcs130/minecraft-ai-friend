/** A host-local decision aid. No timer, model, game connection or action queue. */
export { IdleReadinessWakePolicy } from './idle-readiness-wake.ts';
export { companionTurn, companionGuidance, visibleCompanions, type CompanionContext, type CompanionPolicy,
  type CompanionContact, type CompanionTurn } from './companion-turn.ts';
export { acceptedIdleWork, currentIdleWork, describeIdleWork, idleTaskEffect } from './idle-work.ts';

export { ActivityPlanner, type ActivityOption, type ActivityFrame, type ActivityAdvice } from './activity-planner.ts';
export * from './recovery-policy.ts';
export * from './autonomy-session.ts';
export * from './turn-poll.ts';
export * from './vertical-route.ts';
export {ActionMonitor} from './action-monitor.ts';
