export * from './client/index.ts';
export { residentialAnchor, type ResidentialGrade } from '../core/blueprint-ground.ts';
export { roomLayout } from '../core/room-layout.ts';
export { goalRequirements, goalStockReadings, goalStockText, type GoalStockReading, goalStockSamples, goalMaterialRows, goalChestLeads, goalMaterialsText, type GoalChestLead, type GoalMaterialRow, type MaterialStockSample } from '../core/goal-materials.ts';
export { CampStockBook, campScopeKey, bedFoot, type AssetScope } from '../core/camp-stock.ts';
export * from './contracts/protocol.ts';
export { getResourceActionContract } from './collect-contract.ts';
export type { WorldIdentityObservation } from './contracts/world-scope.ts';
export { installNavigationBoundaryGuard, navigationBoundaryFailureOf } from '../core/navigation-boundary.ts';
export type { NavigationBoundaryFailure } from '../core/navigation-boundary.ts';
export { combatLoadout, type CombatLoadout } from '../core/combat-loadout.ts';
export { foodRiskReference, type FoodRiskReference } from '../core/nutrition.ts';
export { independentMinecraftSpeechPrefix } from '../core/request-intent.ts';
export { assessScaffoldMaterials, isStableScaffoldMaterial } from '../core/scaffold-material.ts';
export { navigationFallBudget, estimateFallDamage, installNavigationFallCosts, setNavigationFallMode } from '../core/navigation-fall.ts';
export type { FallMode, NavigationFallBudget } from '../core/navigation-fall.ts';

export {attachProximityVoice, inspectVoiceWav, readNearbySpeaker} from './proximity-voice.ts';
export {attachSimpleVoiceChat, parseVoicechatSecret, createOfficialOpusCodec, inspectVoiceWav as inspectSvcWav, SVC_COMPATIBILITY_VERSION} from './simple-voice-chat.ts';
export type {ProximityVoiceClient, ProximityVoiceOptions, ProximityVoiceBot, ProximityVoiceResult, NearbyVoiceHearing, NearbySpeakerOrigin} from './proximity-voice.ts';

export { GoalFeasibility, type GoalAdjustment, type GoalPartner, type GoalRequirement } from '../core/goal-feasibility.ts';
