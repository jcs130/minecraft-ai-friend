/// <reference path="../../core/pathfinder-lib.d.ts" />
export { validateMinecraftDoneChecks } from './done-checks.ts';
export * from './body-contract.ts';
export { createBodyHearing, localWhisperTranscriber, localWavTranscriber, type BodyHearingPort, type BodyHearingCapture,
  type BodyTranscript, type BodyTranscriber } from './body-hearing.ts';
export { createBodyAdapterWorld, type BodyWorldSelection } from './body-world.ts';
export { compareSelfSkin, type SkinSelection } from '../appearance.ts';
export { skinsRestorerCommandKind, skinsRestorerRestoreCommand } from '../skinsrestorer.ts';
export { resolveMineflayerCall, mineflayerCallHelp } from './mineflayer-call.ts';
export { NutritionNeedObserver, nutritionNeedText, type NutritionNeed } from '../../core/nutrition.ts';
export { readFallRecoverySurface, type FallRecoverySurface } from '../../core/fall-recovery.ts';
export { MinecraftAgentClient, type MinecraftActionBatch, type MinecraftClientOptions, type MinecraftPracticeOptions, type ClientEnvironment, type MinecraftEventObserver, type MinecraftBodyGate } from './runtime.ts';
export * from './task-agent.ts';
export { createMinecraftTaskChatModel } from './task-model.ts';
export { MinecraftTaskWorker, MINECRAFT_TASK_AGENT_TOOL, createMinecraftTaskAgentTool,
  type MinecraftTaskActiveSummary, type MinecraftTaskTicketSummary, type MinecraftTaskSnapshot, type MinecraftTaskEvent } from './task-worker.ts';
export { createMinecraftTaskVerifier } from './task-verifier.ts';
export { createResponsesTaskDecider, type MinecraftTaskResponsesOptions } from './task-model.ts';
export type { MinecraftPlanningRequest, MinecraftPlanAdvice, MinecraftPlanningPort } from '../contracts/planning.ts';
export { MinecraftPlanningSupport, complexMinecraftGoal, renderPlanAdvice, type PlanningEvidence } from '../../core/planning-support.ts';
export { TaskReceiptWindow, type ReceiptFrame } from '../../core/task-receipt-window.ts';
export { DecisionReadoutWindow } from './decision-readout.ts';
export { createMinecraftPlanner, type MinecraftPlannerOptions } from './planning-model.ts';
export { createMinecraftSceneModel, type MinecraftSceneModelOptions } from './scene-model.ts';
export { MINECRAFT_CHOICE_DECL } from './choice.ts';
export { createMinecraftChatModel, type MinecraftChatModelOptions } from './game-chat-model.ts';
export type { CharacterBodyKind, CharacterBodyRequest, MineflayerHandoffPort } from './body-handoff.ts';
export { NumenClientWorld, type NumenBodyFacts, type NumenBodyPort } from './numen-client.ts';
export type { NumenBattlefieldSample } from './numen-battlefield.ts';
export { JavaClientWorld, validateJavaClientConfiguration, JAVA_CLIENT_ENVIRONMENT } from './java-client.ts';
export type { JavaClientServices } from './java-memory.ts';
export * from '../contracts/java-client.ts';
export { villagerProfessions, tradingProfession } from '../contracts/villager-profession.ts';
export { offlineUuid, buildClientLaunch } from '../../core/client-launch.ts';
/** Transport/authentication hooks for hosts retaining an existing Mineflayer body. */
export { installConfigurationPhaseGuard, installConfigurationRoundCleanup, configurationTransportReady } from '../../core/configuration-round.ts';
export { installNativeBodyReadiness, nativeBodyReadiness, nativeBodyBlockedReason, type NativeBodyReadiness } from '../../core/body-readiness.ts';
export { installServerLogin, serverLoginFailureText, normalizeAuthReceipt } from '../../core/server-login.mjs';
export type { ServerAuthState } from '../../core/server-login.mjs';
export { MINECRAFT_CLIENT_DEFAULTS, assertMinecraftReady, parseMinecraftServerAddress, type MinecraftClientConfig } from './config.ts';
export { loadMinecraftClientConfig } from './config-file.ts';
export { prepareMinecraftViewerAssets, type ViewerAssetBase, type ViewerAssetProgress, type ViewerAssetOptions } from './viewer-assets.ts';
export { AgentJournal, EventCursorError } from './journal.ts';
export { PlanReviewBook, type FailedPlanEpisode, type RecentPlanEffect } from './plan-review.ts';
/** Shared evidence/dependency helpers for hosts retaining their sole native body queue. */
export { causalNeeds, type StepOutcome } from '../../core/executor.ts';
/** Driver preflight shares the execution registry and warning policy without importing host or server adapters. */
export { parseSteps, SKILL_NAMES, SKILL_STEP_SCHEMA, type SkillCall, type Expectation } from '../../core/skills.ts';
export { isMiningWarningText, MINING_LIMIT_DEFAULTS, type MiningLimits } from '../../core/mining-limiter.ts';
export { sampleEffect, observedEffect, type EffectSampleOptions } from '../../core/observed-effect.ts';
export type { EffectSample, ObservedEffect } from '../contracts/observed-effect.ts';
export { CommandRepetitionGuard, type CommandSubmission } from './command-repetition.ts';
export { MotionReviewBook, MotionReviewGate, type MotionReview, type MotionAdmission } from './motion-review.ts';
export { DecisionReviewBook, type DecisionReview, type DecisionRound } from './decision-review.ts';
export { AutonomyRecoveryPolicy, type AutonomyCue, type AutonomyTurn, type ProgressSignal } from './autonomy.ts';
export { BlockedWorkFeedback, type BlockedWorkCue } from './blocked-work.ts';
export { IdleReadinessWakePolicy, type IdleReadinessSample, type IdleReadinessCue, type IdleReadinessWakeOptions } from './idle-readiness-wake.ts';
export { acceptedIdleWork, currentIdleWork, describeIdleWork, idleTaskEffect, type IdleWorkFacts } from './idle-work.ts';
export * from './context-reading.ts';
export * from './execution-reading.ts';
export { runtimeExecutionState, type RuntimeExecutionState, type ExecutionIdentity } from './execution-state.ts';
export {readTextPage,textPageMeta,referenceToolText,renderToolTextPage,TextPageRangeError,TextReadRecoveryBook,type TextPage,type TextPageFailure,type TextToolResult} from './text-pages.ts';
export {ReadProgressBook,readOnlyToolResult,type ReadProgressEvidence} from './read-progress.ts';
export {taskEffectProgress,type TaskEffectProgress,type TaskEffectStep} from '../../core/task-effect-progress.ts';
export {NoEffectPlanBook,type NoEffectPlanReview} from '../../core/no-effect-plans.ts';
export {TaskRecoveryBook,type TaskRecoveryEvidence} from '../../core/task-recovery.ts';
export * from './schema-reading.ts';
export { spatialReadout, type SpatialReadout } from '../../core/spatial-readout.ts';
export { withFactState, type FactState } from '../../core/fact-state.ts';
export { EXPLORATION_ACTION_OUTLINE } from './exploration.ts';
export { TOOL_HELP_TOOL, GOAL_PLAN_OUTLINE, ToolHelpWindow, readToolHelp, createToolHelpTool, deferToolParameters, withToolHelp, mapToolRecovery } from './tool-help.ts';
export type { ToolHelpOptions } from './tool-help.ts';
export { createServerToolRouter, SERVER_TOOL_PORT_TOOL } from './server-tools.ts';
export { evidenceExcerpt } from '../contracts/evidence-text.ts';
export { consumedPreparation, type DeliveredInventory } from '../contracts/consumed-preparation.ts';
export { classifyWake, WAKE_DEFAULT, WAKE_ACTIVE_GOAL, compactEvents, clockTime, capModelText, condenseText, compactToolSchema, compactFacts, observationDigest, terseField, type CompactFacts,
  type WakeCategory, type WakeOptions, type WakeDecision, type CompactEvent, type CompactCatalogOptions,
  MovementProgress, isIdleControlStep, type MovementProgressOptions, type MovementVerdict } from './context-budget.ts';
export { EventCondenser, DEFAULT_CONDENSE_RULES, type CondenseRule, type CondenseAction, type EventCondenserOptions, type CondenserStats } from './event-condenser.ts';
export { GameMemoryBook, GAME_MEMORY_TOOL, type GameMemoryScope, type GameMemorySource, type GameMemoryContext } from '../../core/game-memory.ts';
export { GameMemoryService, GAME_MEMORY_DEFAULTS, type GameMemoryConfig } from '../../core/game-memory-service.ts';
export { SceneKnowledgeLibrary, SCENE_KNOWLEDGE_PROTOCOL, validateSceneCard, type SceneKnowledgeCard } from '../../core/scene-knowledge.ts';
export { CPU_MEMORY_VECTOR_VERSION, cpuMemoryVector, cpuMemorySimilarity } from '../../core/memory-cpu-vector.ts';
export { configuredPlayerSkin, type LocalPlayerSkin } from '../../core/viewer-local-skin.ts';
export { setStoredSkin, storedSkinInfo } from '../../core/client-skins.ts';
export { configureObservationPolicy, entityObservationScope, entityAwareness, OBSERVATION_DEFAULTS, type ObservationPolicy, type EntityAwareness } from '../../core/perception-sight.ts';
export { KNOWLEDGE_TOOL, readMinecraftKnowledge, queryMinecraftKnowledge } from '../../core/knowledge.ts';
export { MINEDOJO_SOURCE, REFERENCE_INDEX_SCHEMA, buildReferenceIndex, readReferenceIndex, validateReferenceConfig,
  type MinecraftKnowledgeConfig, type ReferenceIndexConfig, type ReferenceEmbeddingConfig } from '../../core/reference-index.ts';
export { AgentMetrics, serveAgentMetrics, type HarnessTrace } from './metrics.ts';
export type { ToolDef, ToolOutcome, ToolCallContext, EventEnvelope, WorldRequestFacts, Logger, ModelFacts } from './contracts.ts';
export type { FamiliarAction } from '../contracts/host.ts';
export { familiarStepAction, nativeFamiliarAction } from './familiar-action.ts';
export { nullLogger } from '../../core/support/runtime.mjs';
export { preferExistingRoute, type TravelRoutePreference } from '../../core/travel.ts';
export { createDefensiveWeaponSelector, type DefensiveWeaponFrame } from '../../core/defensive-weapon.ts';
export { bossBarChange, classifyBossBarTitle, readBossBarHud, renderBossBarHud, type BossBarChange, type BossBarReading } from '../../core/boss-bar.ts';
export { displaySlotName, installServerDisplay, readServerDisplay, renderServerDisplayHud, statsFromChatText, statsFromLoreLines, viewerScoreboardState, type ServerDisplaySnapshot, type LabeledStat } from '../../core/server-display.ts';
export { advertisedPluginChannels, classifyPluginChannels, parseRegisterChannelList, readVoicechatRequestSecretVersion, readVoicechatSecretUdpPort, type PluginChannelKinds } from '../../core/plugin-channel-facts.ts';
export { commandEntryHints, commandTreeFacts } from '../../core/command-tree-facts.ts';
export { itemComponentEvidence, itemComponentTypes, itemCustomDataKeys, itemCustomModelData, itemEvidenceFields } from '../../core/item-display.ts';

export type { RouteProbe } from '../../core/skill-context.ts';
export { MessageInbox, MESSAGE_TOOL, MESSAGE_PARAMETERS, MESSAGE_LIMIT, MESSAGE_CHANNELS, messageChannel,
  messageInboxHost, messageInboxFacts, type MessageInboxOptions, type ReceivedMessage, type MessageChannel } from './message-inbox.ts';
export { serveClientConsole, type ClientConsolePort, type ClientConsolePresentation } from './console-server.ts';
export type { PublicAccountState, AuthenticationMode } from './authentication.ts';

export { planLegacyConfiguration, copyLegacyData } from './migration.ts';
export * from './world-storage.ts';
export * from './event-memory.ts';
export { FactUpdateStream, applyFactUpdate, FACT_UPDATE_GUIDANCE,
  type FactUpdate, type FactUpdateState, type FactValue, type FactValues } from './fact-updates.ts';
export { LandmarkCheckpointBook } from '../../core/landmark-checkpoint.ts';
export { GoalCheckpointBook, createGoalCheckpoint, restoreGoalCheckpoint,
  type GoalCheckpoint, type GoalCheckpointScope } from '../../core/goal-checkpoint.ts';
export * from './world-namespace.ts';

export { GameMemoryLearning } from '../../core/game-memory-learning.ts';
export { ClientOperationLearning } from './operation-learning.ts';
export { WorldOperationLearning } from './world-learning.ts';
export { MethodLibrary, METHOD_LIBRARY_SCHEMA, type MethodReview } from '../../core/method-library.ts';
export { OperationExperienceBook, experienceHash, operationObservation, operationScopeKey,
  type OperationExperience, type OperationObservation, type OperationDecision, type OperationAttribution } from '../../core/operation-experience.ts';
export { PhotographyService, PHOTO_TOOL, PHOTO_PLANNER_SYSTEM, preparePhotoContext, type PhotographyOptions } from '../../core/photography.ts';
export { renderVoxelPhoto } from '../../core/voxel-photo.ts';
export * from '../contracts/photography.ts';
export * from '../../core/voxel-scene.ts';
export { learningHelp, type ArtifactRef, type SourceRef } from '../../core/game-memory-learning-contract.ts';
export { planInventoryOrganization, inventoryOrganizationPlanView, planInventoryShortcutExchange, inventoryOrganizationKey, inventoryOrganizationLimit, inventoryOrganizationTotals,
  type InventoryOrganization, type InventoryDisposition, type OrganizationStack, type OrganizationMove,
  type InventoryOrganizationPlan, type InventoryOrganizationPlanView, type InventoryShortcutExchange } from '../../core/inventory-organization.ts';

export { PHOTOGRAPHY_DEFAULTS } from '../../core/photo-image.ts';

export {attachProximityVoice, inspectVoiceWav, readNearbySpeaker} from '../proximity-voice.ts';
export { MINECRAFT_CHAT_TOOL, minecraftCommunicationEvent, type MinecraftCommunicationEvent } from '../contracts/communication.ts';
export { PROXIMITY_VOICE_TOOL, type GameVoiceReceipt } from '../../core/proximity-voice-lane.ts';
export { SIMPLE_VOICE_CHAT_TOOL } from '../../core/simple-voice-chat-lane.ts';
export {attachSimpleVoiceChat, parseVoicechatSecret, createOfficialOpusCodec, inspectVoiceWav as inspectSvcWav, SVC_COMPATIBILITY_VERSION} from '../simple-voice-chat.ts';

export type {ProximityVoiceClient, ProximityVoiceOptions, ProximityVoiceBot, ProximityVoiceResult, NearbyVoiceHearing, NearbySpeakerOrigin} from '../proximity-voice.ts';

export { applyServerProfile, mountServerProfile, selectedServerId, type MinecraftServerProfile } from '../../core/server-profiles.ts';
export { configuredViewerServerJoin, formatViewerServerJoinAddress, resolvedPublicServerAddress, type ViewerServerJoin } from '../../core/viewer-server-join.ts';
export { validateServerGuide, type MinecraftServerGuide } from '../../core/server-guide.ts';
export * from '../../core/spatial-contracts.ts';
export { ActivityPlanner, type ActivityOption, type ActivityFrame, type ActivityAdvice } from './activity-planner.ts';
export type { BodyVisionMode, BodyVisionFrame, BodyVisionPort } from './body-vision.ts';

export { ObservationDisclosure, createTurnPoll, type TurnPollScope, type TurnPollSignals, type RunningTaskRead } from './turn-poll.ts';
export { actionFeedback, actionStateText, stableActionStateText, unavailableNoteChoices, unavailableVoiceChoices, type ActionOutcomeKind, type ActionFeedback, type ActionReadiness } from '../../core/action-feedback.ts';
export { exactServerRead } from '../../core/server-query.ts';
