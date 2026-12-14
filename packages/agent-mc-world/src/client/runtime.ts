import { appearanceTool, compareSelfSkin } from '../appearance.ts';
import { operatorPlaySteps } from './operator-play.ts';
import { nativeInvocation, nativeCallSource } from '../../core/mineflayer-call.ts';
import { resolveMineflayerCall } from './mineflayer-call.ts';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { outlineError } from '../contracts/tool-parameters.ts';
import { readToolHelp, TOOL_HELP_TOOL } from './tool-help.ts';
import { inspectToolCall } from '../contracts/call-capability.ts';
import { resolveWorkReferences, type WorkReference } from '../contracts/work-state.ts';
import { inspectReportReview, selectExecutionWait, type ReportRecord, type ReviewProposal,
  type ExecutionObservation, type ExecutionWait } from '../contracts/work-evidence.ts';
import { createMinecraftChoiceTool } from './choice.ts';
import { runtimeExecutionState } from './execution-state.ts';
import { currentIdleWork } from './idle-work.ts';
import { communicationFacts, type CompanionPolicy } from './companion-turn.ts';
import {readTextPage} from './text-pages.ts';
import { familiarStepAction } from './familiar-action.ts';
import { ClientOperationLearning } from './operation-learning.ts';
import { operationObservation, type OperationAttribution } from '../../core/operation-experience.ts';
import { appendFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { EventEnvelope, Logger, ModelFacts, ToolDef, ToolOutcome, World, WorldHost, WorldRequestFacts } from './contracts.ts';
import { MinecraftClientWorld } from './world.ts';
import { JavaClientWorld, JAVA_CLIENT_ENVIRONMENT } from './java-client.ts';
import { assertMinecraftReady } from './config.ts';
import type { MinecraftClientConfig } from './config.ts';
import { renderTemplate } from '../../core/support/runtime.mjs';
import { AgentJournal } from './journal.ts';
import type { MinecraftTaskEvent } from './task-worker.ts';
import { AgentConnectionLease } from './connection-lease.ts';
import { AgentMetrics } from './metrics.ts';
import { createHash } from 'node:crypto';
import { PROTOCOL, type CallOptions, type ContextBudget, type ExecutionReceipt, type TurnReceipt } from '../contracts/protocol.ts';
import { CurrentFacts, prepareContext } from './context.ts';
import { RequestLedger } from './request-ledger.ts';
import { MineflayerHandoffSession, type MineflayerHandoffPort } from './body-handoff.ts';
import { GameMemoryBook } from '../../core/game-memory.ts';
import { GameMemoryService } from '../../core/game-memory-service.ts';
import { TrajectoryScoreError } from '../../core/jitrl-trajectory.ts';
import { mountServerProfile } from '../../core/server-profiles.ts';
import { KNOWLEDGE_TOOL, compactMinecraftKnowledgeForText, queryMinecraftKnowledge } from '../../core/knowledge.ts';
import { worldIdentityOf } from '../../core/server-config.ts';
import { readRealmMarker } from '../../core/server.ts';
import { CommandRepetitionGuard } from './command-repetition.ts';
import { MotionReviewGate } from './motion-review.ts';
import { isEnvironmentReflexPolicy } from '../../core/policy.ts';
import {Harness2PracticeService,HARNESS2_PRACTICE_TOOL,type Harness2PracticeOptions} from '../learning/harness2-service.ts';
import {parseProcedure} from '../../core/support/procedure.ts';
import type { QueueMode, SkillCall } from '../../core/skills.ts';

export type MinecraftPracticeOptions=Omit<Harness2PracticeOptions,'source'|'readMethod'|'stageCandidate'|'directory'> & {directory?:string};

export interface MinecraftActionBatch {
  steps: readonly [SkillCall, ...SkillCall[]];
  queue?: QueueMode;
}

export interface MinecraftClientOptions {
  cfg: MinecraftClientConfig;
  /** Opt-in, scoped advice only. Does not enable chat, grant movement or run a planner. */
  companions?: CompanionPolicy;
  dataDir: string;
  timezone?: string;
  agentName?: string;
  modelFacts?: ModelFacts;
  reviewScene?: WorldHost['reviewMinecraftScene'];
  cognition?: WorldHost['designMinecraftBlueprint'];
  draftChat?: WorldHost['draftMinecraftChat'];
  decisions?: WorldHost['decisions'];
  /** Opt out when the configured decision endpoint must not receive recalled text. */
  decisionHistoricalContext?: boolean;
  /** Host-owned model and dedicated practice body. No experiment runs until mc_practice start. */
  practice?:MinecraftPracticeOptions;
  /** Explicit script mode; releases a barrier only after its call has settled. */
  autoAcknowledgeBarriers?: boolean;
  /** Consecutive opaque command submissions before a deliberate inspection; 0 explicitly disables this guard. */
  commandRepetitionLimit?: number;
  /** Identical control-only requests require inspection when measured motion repeats or stays still; 0 disables. */
  motionRepetitionLimit?: number;
  /** Optional passive observers of each stored host event (e.g. agent-mc-memory). Absent by default.
   * Called after the journal write; `facts` is lazy. Observers cannot alter, block or reorder delivery,
   * and their exceptions are isolated and logged. */
  eventObservers?: readonly MinecraftEventObserver[];
  /** Resolve an explicitly selected host artifact when it is not in the local journal. */
  resolveBlob?: WorldHost['blob'];
  /** Optional host-supplied body-independent tools appended after the core tools; a name already
   * provided by the core is skipped, so these can never shadow a game tool. Absent by default. */
  extraTools?: readonly ToolDef[];
  /** Optional exclusive body control (e.g. a harness that alone drives the body). Tools for which `expose(name)` is false
   * are hidden from tools()/MCP/context and refused by call() unless CallOptions.bodyKey is this exact `key` object.
   * Absent by default (everything exposed). */
  bodyGate?: MinecraftBodyGate;
  /** Optional private, generation-bound port for switching this Mineflayer character's controller. */
  bodyHandoff?: MineflayerHandoffPort;
  log: Logger;
}

export interface MinecraftBodyGate { key: object; expose: (toolName: string) => boolean }

export type MinecraftEventObserver = (event: EventEnvelope, facts: () => WorldRequestFacts | null) => void;

export type ClientEnvironment = World & {
  /** Exact, trusted adapter identity for body-local evidence, absent on ordinary clients. */
  bodyEvidenceScope?(): string | null;
  sendHandoffWitness?(playerUuid:string,channel:string,nonce:string):Promise<void>;
  publishAgentActivity?(value: unknown): void;
  requestFacts?(): unknown;
  disclosureSceneHint?(): 'mc-building' | null | undefined;
  bodyExecutionId?(requestId: string, verb?: string): string | null;
  pollTaskTerminal?(kind: ExecutionReceipt['kind'], id: string, signal: AbortSignal): Promise<ExecutionReceipt | null>;
  refreshFacts?(signal: AbortSignal): Promise<void>;
  connectionReadiness?(): { ready: boolean; phase: string; disconnectStopsBody?: boolean } | null;
};

/** The caller owns reasoning, personal memory and wakeups. The client owns game receipts and an optional game notebook. */
export class MinecraftAgentClient {
  /** Read-only activity projection for spectators. Never submits game actions. */
  publishAgentActivity(value: unknown): void { this.world.publishAgentActivity?.(value); }
  /** Read the current game toolset hint without calling tools or rendering facts. */
  disclosureSceneHint(): 'mc-building' | null {
    if (this.phase !== 'started' || this.world.connectionReadiness?.()?.ready === false) return null;
    return this.world.disclosureSceneHint?.() ?? null;
  }

  /** Inspect a durable original request, including across reconnects; never resubmit it. */
  request(requestId: string) { return this.requests.inspect(requestId, this.world.bodyEvidenceScope?.()); }
  /** Publish hosted-task lifecycle events on the same cursor as native game events. */
  publishTaskEvent({ type, taskId, bodyRun, id, ts, text, meta }: MinecraftTaskEvent): Promise<EventEnvelope> {
    return this.host.pushEvent({ type, nativeId: id, ts, text, source: 'minecraft.task_agent', origin: 'internal',
      meta: { ...meta, taskId, bodyRun } }, { trigger: type === 'minecraft.task_agent.terminal' ? 'flush' : 'piggyback' });
  }
  readonly journal: AgentJournal;
  readonly metrics: AgentMetrics;
  readonly learning: ClientOperationLearning;
  private phase: 'disconnected' | 'starting' | 'started' | 'stopping' = 'disconnected';
  private transition?: Promise<void>;
  private startupPending = false;
  private readonly host: WorldHost;
  private lifetime = new AbortController();
  private epoch = 0;
  private round = 0;
  private turn: TurnReceipt | null = null;
  private barrier: string | null = null;
  private endRequested = false;
  private closingTurn = false;
  private readonly endedTurns = new Map<string, TurnReceipt>();
  private readonly requests: RequestLedger;
  private taskBodyOwner?: object;
  private handoff?: MineflayerHandoffSession;
  private readonly calls = new Map<string, { signature: string; controller: AbortController; promise: Promise<ToolOutcome>; pending: boolean; outOfTurn: boolean; ownedTaskCall: boolean }>();
  private readonly executions = new Map<string, ExecutionReceipt>();
  private readonly executionGenerations = new Map<string, number>();
  private readonly workerExecutions = new Set<string>();
  private activeWorkerDispatchCount = 0;
  private readonly facts: CurrentFacts;
  private readonly commandRepetition: CommandRepetitionGuard;
  private readonly motionReview: MotionReviewGate;
  private readonly lease: AgentConnectionLease;
  private practiceService:Harness2PracticeService|null=null;
  private offlineMemoryCalls = 0;
  private readonly tacticCalls = new Map<string, { signature: string; pending: boolean; controller: AbortController; promise: Promise<ToolOutcome> }>();
  private readonly hostChoice = createMinecraftChoiceTool(() => this.host,
    () => this.phase === 'started' ? (this.world.requestFacts?.() as WorldRequestFacts | null) ?? null : null);

  private readonly world: ClientEnvironment;
  constructor(protected readonly options: MinecraftClientOptions, world?: ClientEnvironment,
    readonly binding: { profile: string; toolPrefix: 'mc' | 'mymc' } = { profile: 'minecraft', toolPrefix: 'mc' }) {
    const cfg = mountServerProfile(options.cfg);
    this.options = options = { ...options, cfg };
    this.world = world ?? (cfg.provider === 'java-client' ? new JavaClientWorld(cfg, undefined,
      { dataDir: options.dataDir, agentName: options.agentName })
      : new MinecraftClientWorld({ cfg, dataDir: options.dataDir,
        timezone: options.timezone ?? 'UTC', botName: options.agentName ?? cfg.username }));
    if (options.bodyHandoff) {
      if (options.cfg.provider === 'java-client') throw Error('Body handoff requires a Mineflayer client');
      this.handoff = new MineflayerHandoffSession(options.bodyHandoff);
    }
    const journalScope = createHash('sha256').update(JSON.stringify([
      cfg.activeServer ?? null, (cfg.host ?? '').toLowerCase(), cfg.port, cfg.fakeHost ?? null, cfg.connectAddresses ?? [],
      cfg.local?.serverDir ? resolve(cfg.local.serverDir) : null,
      cfg.provider ?? 'mineflayer', cfg.javaClient?.expectedServer || null, cfg.javaClient?.expectedUuid || null,
      cfg.auth ?? 'offline', cfg.username, cfg.memoryAgentId ?? options.agentName ?? cfg.username,
      options.bodyHandoff?.characterId ?? null,
    ])).digest('hex');
    this.journal = new AgentJournal(options.dataDir, 1024, this.world.id, journalScope);
    this.commandRepetition = new CommandRepetitionGuard(options.commandRepetitionLimit);
    this.motionReview = new MotionReviewGate(options.motionRepetitionLimit);
    this.learning = new ClientOperationLearning(options.dataDir, this.journal.run,
      () => this.world.requestFacts?.() as WorldRequestFacts | null,
      () => ({realm:`weak:${options.cfg.host}:${options.cfg.port}|`,account:`${options.cfg.auth??'offline'}:${options.cfg.username}`,
        agent:options.cfg.memoryAgentId??options.agentName??options.cfg.username}));
    this.facts = new CurrentFacts(this.journal);
    this.requests = new RequestLedger(this.journal);
    setTimeout(() => {
      void this.requests.pruneAsync({ maxFiles: 4000, maxAgeMs: 48 * 3600_000, maxDelete: 500 }).catch(() => {});
    }, 15_000).unref();
    this.metrics = new AgentMetrics(this.journal.run, options.dataDir, handle => this.journal.blob(handle) !== null);
    this.lease = new AgentConnectionLease(options.dataDir, this.journal.run);
    this.host = {
      pushEvent: async (event, opts) => {
        let enriched = event;
        if (event.execution) {
          this.recordExecution(event.execution);
          const execKey = `${event.execution.kind}:${event.execution.id}`;
          if (this.activeWorkerDispatchCount > 0) this.markWorkerExecution(execKey);
          if (this.workerExecutions.has(execKey)) {
            enriched = { ...event, meta: { ...event.meta, workerOwnedExecution: true } };
          }
        }
        const stored = this.journal.appendEvent(enriched, opts);
        if (stored.appended) {
          this.motionReview.book.recordEvents([stored.event]);
          this.notifyEventObservers(stored.event);
        }
        return stored.event;
      },
      pushDeferred: (event, opts) => this.journal.pushDeferred(event, opts),
      drainPendingEvents: filter => this.journal.drainPendingEvents(filter),
      store: this.journal.store,
      blob: handle => this.journal.blob(handle) ?? options.resolveBlob?.(handle) ?? null,
      modelFacts: options.modelFacts ?? { model: () => '', accepts: () => false, contextWindow: () => undefined },
      reviewMinecraftScene: options.reviewScene,
      designMinecraftBlueprint: options.cognition,
      draftMinecraftChat: options.draftChat,
      decisions: options.decisions,
      recallGameLessons: options.decisionHistoricalContext === false ? undefined : query => this.learning.recall(query),
      reportUsage: (usage, metadata) => appendFileSync(join(options.dataDir, 'usage.jsonl'), JSON.stringify({
        at: new Date().toISOString(), run: this.journal.run, usage, metadata }) + '\n'),
      log: options.log,
    };
    this.initializePractice();
  }

  private initializePractice():void {
    const options=this.options.practice;if(!options||this.practiceService)return;
    this.practiceService=new Harness2PracticeService({...options,directory:options.directory??join(this.options.dataDir,'harness2'),
      source:()=>{
        if(this.phase!=='started')return null;
        const scope=(this.world.requestFacts?.() as WorldRequestFacts|null)?.experience?.scope;
        return scope?{instanceId:this.journal.run,scope}:null;
      },
      readMethod:async(id,revision,signal)=>{
        const tool=this.world.tools().find(t=>t.name===`${this.toolPrefix}_script`);
        if(!tool)throw Error('This Minecraft body has no method library');
        const reply=await tool.handler({library:{op:'read',id,revision}},{role:this.options.agentName??'agent',log:this.options.log,signal});
        if(typeof reply!=='string'&&reply.failed)throw Error(reply.text);
        return parseProcedure(JSON.parse(typeof reply==='string'?reply:reply.text));
      },
      settled:async event=>{
        await this.journal.pushEvent({type:'minecraft.practice',source:'minecraft',origin:'internal',ts:new Date().toISOString(),
          text:JSON.stringify({id:event.id,status:event.status,eligible:event.eligible,adopted:false}),meta:{practice:true}},{trigger:'flush'});
        await options.settled?.(event);
      }});
  }
  /** Same core monitor used by SDK, console and optional read-only Lab source. */
  experiments(){return this.practiceService?.snapshot()??{schema:'agent-mc.experiments/v1',sampledAt:Date.now(),enabled:false,scope:'isolated-practice-only',jobs:[]};}
  private requestFacts():WorldRequestFacts|null {
    let facts=this.world.requestFacts?.() as WorldRequestFacts|null;
    // Engine IPC caches a sample between pushes. Do not carry reply authority
    // through a stalled refresh, a reconnect or the end of its original window.
    const turn=facts?.socialRequest;
    const now=Date.now();
    if(facts && turn && (!(turn.observedAt<=now && now<turn.expiresAt) || this.world.connectionReadiness?.()?.ready===false)){
      const {socialRequest:_,...rest}=facts;
      const parts=(rest.parts??[]).filter(p=>p.key!=='socialRequest');
      facts={...rest,parts,text:parts.map(p=>p.text).join('\n')};
    }
    if (facts && (facts.socialRequest || this.options.companions)
        && this.phase === 'started' && this.world.connectionReadiness?.()?.ready === true) {
      const ex = this.executionState();
      const available = !this.pendingBarrier() && !ex.activeCount && !ex.detachedCount && !ex.pendingCalls && !ex.pendingTactics;
      facts = communicationFacts(facts, this.options.companions, available, now, this.toolPrefix);
    }
    if(!facts||!this.practiceService)return facts;
    const practice=this.practiceService.context();
    return {...facts,parts:[...(facts.parts??[]),{key:'practice',text:JSON.stringify(practice)}]};
  }

  get profile() { return this.binding.profile; }
  private recordExecution(receipt: ExecutionReceipt, generation = this.epoch): void {
    if (this.handoff && receipt.kind !== 'observation' && receipt.terminal)
      this.requests.recordBodyTerminal(this.executionScope(generation),receipt);
    this.learning.execution(receipt);
    const key = `${receipt.kind}:${receipt.id}`, previous = this.executions.get(key);
    // A very fast background operation can finish before its admission RPC returns.
    if (previous?.terminal && !receipt.terminal) return;
    this.executions.delete(key);this.executions.set(key, receipt);
    this.executionGenerations.set(key,generation);
  }
  get toolPrefix() { return this.binding.toolPrefix; }
  private get bodyScope() { return JSON.stringify([this.handoff!.characterId,this.handoff!.generation]); }
  private executionScope(epoch: number) { return JSON.stringify([this.bodyScope,this.journal.run,epoch]); }
  private managedPlayerFacts() {
    const facts=this.world.requestFacts?.() as WorldRequestFacts | null;
    const identity=facts?.decisionStability?.identity;
    const state=facts?.decision?.state;
    const age=Date.now()-(facts?.decision?.sampledAtMs??NaN);
    if (!this.handoff || !Array.isArray(identity) || identity[1]!==this.handoff.playerUuid ||
        !state || (state.connection as {ready?:boolean}|undefined)?.ready!==true ||
        !Number.isFinite(age) || Math.abs(age)>10_000) return null;
    return state;
  }
  private async waitForManagedPlayer(signal:AbortSignal) {
    for (let i=0;i<100;i++) {
      if (this.managedPlayerFacts()) return;
      const identity=(this.world.requestFacts?.() as WorldRequestFacts|null)?.decisionStability?.identity;
      if (Array.isArray(identity) && typeof identity[1]==='string' && /^[\da-f-]{36}$/i.test(identity[1]) &&
          identity[1]!==this.handoff!.playerUuid) break;
      await delay(200,undefined,{signal});
    }
    throw Error('Could not verify original player UUID after connecting');
  }
  private assertManagedAction() {
    if (!this.handoff) return;
    this.handoff.assertOpen();
    if (!this.managedPlayerFacts()) throw Error('Current Mineflayer player UUID and connection must be confirmed before acting');
  }
  async readyForHandoff(requestId:string, targetGeneration:number):Promise<boolean> {
    if (!this.handoff || this.phase!=='disconnected' || this.startupPending) return false;
    this.validateConfig();
    return this.handoff.preflight(requestId,targetGeneration);
  }

  /** A trusted host may prepare a new generation while the original body is disconnected. */
  async prepareTargetBodyHandoff(port: MineflayerHandoffPort, requestId: string): Promise<boolean> {
    const previous = this.handoff;
    if (!previous || port.characterId !== previous.characterId || port.playerUuid !== previous.playerUuid ||
        port.generation < previous.generation || this.phase !== 'disconnected' || this.startupPending) return false;
    if (port.generation === previous.generation) return this.readyForHandoff(requestId, port.generation);
    this.validateConfig();
    const target = new MineflayerHandoffSession(port);
    if (!await target.preflight(requestId, port.generation) || this.handoff !== previous ||
        this.phase !== 'disconnected' || this.startupPending) return false;
    this.handoff = target;
    return true;
  }
  async refreshBodyHandoff(requestId:string) {
    if (!this.handoff) throw Error('This client has no managed player body');
    return this.handoff.refresh(requestId);
  }
  /** Host-only nonce. This goes through the original Minecraft connection, outside chat, tools and journals. */
  async witnessBodyHandoff(input: { requestId:string; generation:number; nonce:string }):Promise<void> {
    if (!this.handoff || this.phase!=='started' || !this.world.sendHandoffWitness ||
        !/^[A-Za-z0-9_-]{32,64}$/.test(input.nonce)) throw Error('Private Mineflayer witness unavailable');
    const channel=await this.handoff.witnessChannelFor(input.requestId,input.generation);
    if (!this.managedPlayerFacts()) throw Error('Could not verify the original Mineflayer connection');
    await this.world.sendHandoffWitness(this.handoff.playerUuid,channel,input.nonce);
  }

  /** Host source hook. The server must still independently verify this UUID is offline and saved. */
  async releaseForBodyHandoff(context: { requestId: string; generation: number }) {
    if (!this.handoff || this.handoff.generation !== context.generation) throw Error('Unexpected Mineflayer controller generation');
    this.handoff.freeze(context.requestId);
    if (this.phase !== 'started') throw Error('Cannot confirm currently connected source body');
    const facts=this.managedPlayerFacts();
    if (!facts) throw Error('Cannot confirm original Mineflayer UUID and current connection');
    const action=facts.action as {fighting?:boolean;task?:unknown;queued?:number} | undefined;
    const state=this.executionState();
    const uncertain=this.requests.unresolvedBodyAction(this.bodyScope);
    if (!action || action.fighting!==false || action.task!==null || action.queued!==0 ||
        uncertain || state.activeCount || state.detachedCount || state.pendingTactics)
      return { state:'blocked' as const, reason:'source_not_drained', ...(uncertain?{requestId:uncertain}:{}) };
    await this.disconnect();
    this.handoff.markDetached();
    return { state:'disconnected' as const };
  }

  /** Used only for the target phase. Gameplay stays fenced until a read confirms this exact transfer completed. */
  async connectForBodyHandoff(requestId: string) {
    if (!this.handoff || this.phase !== 'disconnected') throw Error('A fresh Mineflayer target session is required');
    await this.connectInternal(requestId);
    return {state:'connected' as const,playerUuid:this.handoff.playerUuid};
  }
  /** Inspect argument-specific capabilities without dispatching or acquiring the body. */
  inspectCall(name: string, args: unknown) {
    const mapped=resolveMineflayerCall(name,args as Record<string,unknown>,this.toolPrefix);
    if(mapped){name=mapped.name;args=mapped.args;}
    return inspectToolCall(this.tools().find(tool => tool.name === name), name, args);
  }
  /** Server observations matched by exact scope/occurrence/revision; host adoption stays explicit. */
  resolveWork(references: readonly WorkReference[]) {
    const current = this.phase === 'started' && this.world.connectionReadiness?.()?.ready !== false ? this.requestFacts() : null;
    return { protocol: PROTOCOL, run: this.journal.run, adopted: false as const,
      resolutions: structuredClone(resolveWorkReferences(references, current?.workStates ?? [])) };
  }
  /** Pure caller-supplied report inspection; does not adopt or schedule a decision. */
  inspectReportReview(record: ReportRecord, review: ReviewProposal) { return inspectReportReview(record, review); }
  /** Pure native-receipt reduction. The host authenticates and supplies its lifetime boundary. */
  selectExecutionWait(observations: readonly ExecutionObservation[], options: {world: string; after: number; settled?: readonly ExecutionWait[]}) {
    return selectExecutionWait(observations, options);
  }
  /** Pure preparation on the selected tool; preserves backend-specific validation and exact IDs. */
  prepareFastAction(name: string, args: Record<string, unknown>) {
    if (this.phase !== 'started' || this.status().connection?.ready === false || name !== `${this.toolPrefix}_do`) return null;
    const tool = this.tools().find(t => t.name === name); if (!tool) return null;
    if (tool.familiarAction) return tool.familiarAction(structuredClone(args));
    return this.options.cfg.provider === 'java-client' ? null : familiarStepAction(args);
  }
  protected validateConfig(): void { assertMinecraftReady(this.options.cfg); }

  private markWorkerExecution(execKey: string): void {
    this.workerExecutions.add(execKey);
    if (this.workerExecutions.size > 512) {
      const oldest = this.workerExecutions.values().next().value;
      if (oldest !== undefined) this.workerExecutions.delete(oldest);
    }
  }

  /** Returns true if an execution ID was submitted by an isolated background worker call. */
  isWorkerExecution(kind: string, id: string): boolean {
    return this.workerExecutions.has(`${kind}:${id}`);
  }

  private notifyEventObservers(event: EventEnvelope): void {
    const observers = this.options.eventObservers;
    if (!observers?.length) return;
    const facts = () => this.phase === 'started' ? (this.world.requestFacts?.() as WorldRequestFacts | null) ?? null : null;
    for (const observer of observers) {
      try { observer(event, facts); }
      catch (error) { this.options.log.warn('event observer failed', { type: event.type, err: String(error).slice(0, 200) }); }
    }
  }

  tools() {
    const all = this.allTools(), gate = this.options.bodyGate;
    const exposed=gate ? all.filter(tool => gate.expose(tool.name)) : all;
    if (!this.handoff) return exposed;
    return exposed.map(tool=>({...tool,handler:(args:Record<string,unknown>,ctx:import('./contracts.ts').ToolCallContext)=>
      this.call(tool.name,args,{requestId:ctx.callId,signal:ctx.signal,turnId:ctx.turnId,attribution:ctx.attribution})}));
  }

  private allTools(): ToolDef[] {
    const tools = this.mountedTools();
    const gate = this.options.bodyGate;
    if (!gate) return tools;
    return tools.map(tool => tool.name !== this.toolPrefix + '_tool_help' || tool.helpFor !== TOOL_HELP_TOOL.helpFor ? tool : {
      ...tool, handler: async (args, ctx) => {
        ctx.signal?.throwIfAborted();
        return readToolHelp(this.mountedTools().filter(t => gate.expose(t.name)), args);
      },
    });
  }

  private mountedTools() {
    const base = this.coreTools(), extra = this.options.extraTools;
    const core = this.handoff ? [this.handoff.tool(`${this.toolPrefix}_character_body`),...base.filter(tool=>tool.name!==`${this.toolPrefix}_character_body`)] : base;
    if (!extra?.length) return core;
    const names = new Set(core.map(tool => tool.name));
    return [...core, ...extra.filter(tool => !names.has(tool.name))];
  }

  private coreTools() {
    const native = this.world.tools();
    const appearanceName = this.toolPrefix + '_appearance';
    const tools = native.some(tool => tool.name === appearanceName) ? native : [...native, appearanceTool(
      () => this.phase === 'started' && this.world.connectionReadiness?.()?.ready !== false ? this.requestFacts() : null, appearanceName)];
    const name = `${this.toolPrefix}_choose`;
    const choices=this.options.decisions && !tools.some(tool => tool.name === name || tool.name === 'mc_choose')
      ? [...tools, { ...this.hostChoice, name }] : tools;
    const practiceName=`${this.toolPrefix}_practice`;
    if(choices.some(t=>t.name===practiceName))return choices;
    return [...choices,{...HARNESS2_PRACTICE_TOOL,name:practiceName,
      handler:async(args:Record<string,unknown>,context:import('./contracts.ts').ToolCallContext)=>{
        if(this.practiceService)return this.practiceService.tool(practiceName).handler(args,context);
        const unavailable={available:false,reason:'Host has not configured a practice model, worker and dedicated execution port.',
          setup:'Supply MinecraftClientOptions.practice with the existing Harness2PracticeService ports. Import/connect/tool discovery never launches an experiment.',adopted:false};
        return args.op==='help'||args.op==='status'?{text:JSON.stringify(unavailable)}:{text:JSON.stringify(unavailable),failed:true as const};
      }}];
  }

  /** Owner notebook port; no body action, model call or decision-turn mutation. Uses the Agent's same notebook. */
  async notebook(args: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    signal?.throwIfAborted();
    if (!['help','search','get','remember','revise','archive','capture'].includes(String(args.action ?? 'help')))
      throw new Error('Notebook port supports local note operations only; service workflows use mc_memory explicitly.');
    if (this.phase === 'starting' || this.phase === 'stopping') throw new Error('Notebook connection is transitioning; retry after it settles.');
    const name = `${this.toolPrefix}_memory`;
    const memory = this.allTools().find(tool => tool.name === name);
    if (!memory) throw new Error('Notebook unavailable for this body');
    const result = this.phase === 'disconnected'
      ? await this.call(`${this.toolPrefix}_memory`, args, { signal })
      : await memory.handler(args,
        { role: 'operator', log: this.options.log, signal });
    if (typeof result === 'string' || result.failed || !result.meta?.gameMemory)
      throw new Error(typeof result === 'string' ? result : result.text || 'Notebook operation failed');
    return result.meta.gameMemory as Record<string, unknown>;
  }

  async connect(): Promise<void> {
    return this.connectInternal();
  }
  private async connectInternal(acquireRequest?: string): Promise<void> {
    if (!acquireRequest) this.handoff?.assertOpen();
    if (this.phase === 'started') return;
    if (this.phase === 'starting') return this.transition;
    if (this.phase === 'stopping') throw new Error('Game runtime is stopping.');
    if (this.startupPending) throw new Error('Previous engine startup is still draining');
    if (this.offlineMemoryCalls) throw new Error('Wait for pending offline memory calls before connecting');
    this.initializePractice();
    this.validateConfig();
    this.lease.acquire();
    this.motionReview.reset();
    const epoch = ++this.epoch;
    this.lifetime = new AbortController();
    this.phase = 'starting';
    this.transition = (async () => {
      try {
        if (this.handoff) {
          await cancellable(this.handoff.verifyConnect(acquireRequest), this.lifetime.signal);
          if (this.epoch !== epoch) throw Error('Startup cancelled');
        }
        this.startupPending = true;
        const startup = this.world.start({ ...this.host,
          ...(this.world.bodyEvidenceScope
            ? { bodyGameMemory: new GameMemoryBook(join(this.options.dataDir, 'minecraft-memory')) } : {}),
          pushEvent: (event, opts) => this.epoch === epoch ? this.host.pushEvent(event, opts)
            : this.journal.pushEvent({ ...event, meta: { ...event.meta, staleEpoch: true } }, { ...opts, deliver: false }),
          pushDeferred: (event, opts) => { if (this.epoch === epoch) this.host.pushDeferred(event, opts); },
        });
        void startup.then(async () => { if (this.epoch !== epoch) await this.world.stop(); }, () => {}).finally(() => { this.startupPending = false; }).catch(() => {});
        await cancellable(startup, this.lifetime.signal);
        if (this.handoff) await this.waitForManagedPlayer(this.lifetime.signal);
        if (this.epoch !== epoch || this.phase !== 'starting') { await this.world.stop(); throw new Error('Startup cancelled'); }
        this.phase = 'started';
      }
      catch (error) {
        try { await this.world.stop(); } finally { if (this.epoch === epoch) { this.phase = 'disconnected'; this.lease.release(); } }
        throw error;
      }
    })();
    return this.transition;
  }

  async disconnect(): Promise<void> {
    if (this.phase === 'stopping') return this.transition;
    const practice=this.practiceService;this.practiceService=null;
    if (this.phase === 'disconnected') {
      this.lifetime.abort(new Error('Runtime stopped'));
      this.journal.clearDeferred();
      try { await practice?.close(); } finally { await this.learning.flushSnapshots(); }
      return;
    }
    ++this.epoch;
    this.phase = 'stopping';
    this.lifetime.abort(new Error('Runtime stopped'));
    this.turn = null; this.barrier = null; this.endRequested = false;
    this.journal.clearDeferred();
    this.transition = Promise.resolve().then(() => practice?.close()).finally(() => this.world.stop())
      .finally(() => this.learning.flushSnapshots()).finally(() => { this.phase = 'disconnected'; this.lease.release(); });
    return this.transition;
  }

  status() {
    const console = this.world.console?.();
    const connection = this.world.connectionReadiness?.() ?? console?.connection ?? null;
    return { profile: this.profile, toolPrefix: this.toolPrefix, phase: this.phase, run: this.journal.run, latestCursor: this.journal.store.latestCursor(),
      learning:this.learning.status(),
      connection: connection && typeof connection.ready === 'boolean' && typeof connection.phase === 'string'
        ? { ready: connection.ready, phase: connection.phase,
          ...('disconnectStopsBody' in connection && connection.disconnectStopsBody === false ? {disconnectStopsBody:false} : {}) } : null,
      lamps: console?.lamps ?? [], links: console?.links ?? [],
      facts: this.phase === 'started' ? this.requestFacts() : null };
  }

  /** Human/operator surface only. Device codes must not enter mc://status, MCP events or model facts. */
  async operatorState() {
    const cfg = this.options.cfg;
    const console = this.world.console?.();
    const connection = ['starting', 'started'].includes(this.phase) && console?.invoke
      ? await console.invoke('connection', 'state', []) : {
        server: { host: cfg.host, port: cfg.port, requestedVersion: cfg.version, actualVersion: null, username: null },
        accounts: null, clients: null,
      };
    return { schema: 'minecraft-client-console/v1', runtime: { phase: this.phase, run: this.journal.run },
      connection, links: this.status().links, facts: this.phase === 'started' ? this.requestFacts() : null,
      configuredAccounts: { agent: cfg.username, observer: cfg.client.username, player: cfg.player.username },
      configuredAuthentication: { agent: cfg.auth ?? 'offline', observer: cfg.client.auth ?? 'offline', player: cfg.player.auth ?? 'offline' },
      viewerAssetNote: 'Modern viewer assets must match the action connection version; the bundled version and hashes are pinned in release-sources.json.',
    };
  }

  async operatorAction(action: string, input?: unknown): Promise<void> {
    if (action === 'connect') return this.connect();
    if (action === 'disconnect') return this.disconnect();
    if (this.handoff) this.assertManagedAction();
    if (this.phase !== 'started') throw new Error('Connect the client environment first.');
    if (action === 'play.window') {
      // Read-only: the open server window/menu slots with names and lore; clicks nothing.
      const outcome = await this.call(`${this.toolPrefix}_window`, {});
      if ((outcome as { failed?: boolean } | undefined)?.failed) throw new Error('Window read failed.');
      return;
    }
    if (action === 'play.command') {
      // Operator diagnosis: only a fixed set of harmless server commands, through the normal chat skill
      // (receipts and the repeat-command guard still apply). No arguments beyond the allowlist.
      const text = (input as { command?: unknown } | undefined)?.command;
      const allowed = ['/stats', '/home home', '/spawn', '/menu', '/linggen', '/back'];
      if (typeof text !== 'string' || !allowed.includes(text)) throw new Error(`Command not allowed; allowed: ${allowed.join(', ')}`);
      const outcome = await this.call(`${this.toolPrefix}_do`, { steps: [{ skill: 'chat', text }], queue: 'append' });
      if ((outcome as { failed?: boolean } | undefined)?.failed) throw new Error('Command failed.');
      return;
    }
    if (action === 'play.inspect') {
      // Read-only inspection through the sanctioned inventory/state read tool. It is the explicit
      // inspection the command-repetition guard asks for; it moves nothing and queues nothing.
      if (input !== undefined && (typeof input !== 'object' || input === null || Array.isArray(input) || Object.keys(input).length))
        throw new Error('Inspect takes no arguments');
      const outcome = await this.call(`${this.toolPrefix}_bag`, {});
      if ((outcome as { failed?: boolean } | undefined)?.failed) throw new Error('Inspection failed.');
      return;
    }
    const steps = operatorPlaySteps(action, input);
    if (steps) {
      if (!steps.length) { await this.world.console?.().invoke?.('connection','play.close',[]); return; }
      await this.call(`${this.toolPrefix}_do`, { steps, queue:'append' }); return;
    }

    const method = ({ 'observer.start': 'observer.start', 'observer.stop': 'observer.stop',
      'player.start': 'player.start', 'player.stop': 'player.stop', 'viewer.retry':'viewer.retry' } as Record<string, string>)[action];
    if (!method) throw new Error('Unknown operator action.');
    const invoke = this.world.console?.().invoke;
    if (!invoke) throw new Error('This environment has no launcher interface.');
    await invoke('connection', method, []);
  }

  /** Model-safe resource metadata, without account authentication or device codes. */
  async viewerResources(action:'status'|'retry'='status'):Promise<unknown> {
    if(!['status','retry'].includes(action))throw Error('Unknown viewer resource action');
    if(this.phase!=='started')throw Error('Connect the existing Minecraft environment first.');
    const invoke=this.world.console?.().invoke;
    if(!invoke)throw Error('This backend has no web-viewer resource interface.');
    return invoke('connection',action==='retry'?'viewer.retry':'viewer.state',[]);
  }

  async environment(options: { turnOwnership?: 'caller' | 'host' } = {}): Promise<string> {
    const { readFileSync } = await import('node:fs');
    let text = this.world.environment?.() ?? (this.options.cfg.provider === 'java-client' ? JAVA_CLIENT_ENVIRONMENT
      : readFileSync(new URL('./ENV_PROMPT.md', import.meta.url), 'utf8')
      + (this.options.cfg.perception?.mineralVision === true
        ? '\nMineral vision is explicitly enabled: bounded block queries may include occluded loaded mineral cells. This is chunk data, not firsthand sight; label it accordingly. Physical actions retain their safety checks.\n'
        : '\nMineral vision is disabled. Occluded mineral cells remain unknown; do not infer a vein from received chunk data.\n'));
    if (options.turnOwnership === 'host') {
      const caller = 'Use mc_protocol to mark actual decision turns and read current facts.';
      const host = 'Your host opens/closes decision turns and acknowledges tool barriers. Do not call begin_turn, end_turn or ack_barrier, invent another turn id, or repair a host turn yourself. Use mc_protocol for the advertised reads and cancellations; select game tools for game actions.';
      text = text.includes(caller) ? text.replace(caller, host) : text + '\n' + host;
    }
    return text.replaceAll('mc_', this.toolPrefix + '_');
  }

  beginTurn(id: string = randomUUID()): TurnReceipt {
    if (this.phase !== 'started') throw new Error('Runtime is disconnected');
    if (!id || id.length > 256) throw new Error('Invalid turn id');
    if (this.closingTurn) throw new Error('Decision turn is ending');
    if (this.endedTurns.has(id)) throw new Error('Decision turn has already ended');
    if (this.turn) { if (this.turn.id === id) return { ...this.turn }; throw new Error('A decision turn is already open'); }
    this.turn = { protocol: PROTOCOL, id, round: ++this.round, phase: 'open' };
    return { ...this.turn };
  }

  async endTurn(id: string): Promise<TurnReceipt> {
    const previous = this.endedTurns.get(id);
    if (previous) return { ...previous };
    if (this.closingTurn) throw new Error('Decision turn is ending');
    if (!this.turn || this.turn.id !== id) throw new Error('Unknown decision turn');
    if ([...this.calls.values()].some(call => call.pending && !call.outOfTurn && !call.ownedTaskCall))
      throw new Error('Wait for or cancel pending calls before ending the turn');
    const ended: TurnReceipt = { ...this.turn, phase: 'ended' };
    this.closingTurn = true;
    try { await this.world.onTurnEnded?.(); } finally { this.closingTurn = false; }
    this.endedTurns.set(id, ended);
    this.turn = null;
    if (!this.barrier || !this.calls.get(this.barrier)?.ownedTaskCall) this.barrier = null;
    this.endRequested = false;
    return ended;
  }

  pendingBarrier(): string | null { return this.barrier; }

  reserveTaskBody(owner: object): (() => void) | null {
    if (this.taskBodyOwner) return null;
    this.taskBodyOwner = owner;
    return () => { if (this.taskBodyOwner === owner) this.taskBodyOwner = undefined; };
  }

  taskConnectionSignal(): AbortSignal { return this.lifetime.signal; }

  acknowledgeBarrier(requestId: string): void {
    if (this.barrier !== requestId) throw new Error('Unknown tool barrier');
    if (this.calls.get(requestId)?.pending) throw new Error('Barrier call is still pending');
    this.barrier = null;
  }

  cancel(requestId: string): { requestId: string; cancelled: boolean } {
    const call = this.calls.get(requestId);
    if (!call?.pending) return { requestId, cancelled: false };
    call.controller.abort(new Error('Tool call cancelled'));
    return { requestId, cancelled: true };
  }

  task(kind: ExecutionReceipt['kind'], id: string) { return this.executions.get(`${kind}:${id}`) ?? null; }

  bodyExecutionId(requestId: string, verb?: string) { return this.world.bodyExecutionId?.(requestId, verb) ?? null; }

  /** Read-only adapter lookup, also for bodies with no push transport. */
  async pollTaskTerminal(kind: ExecutionReceipt['kind'], id: string, signal: AbortSignal): Promise<ExecutionReceipt | null> {
    const previous = this.task(kind, id);
    if (previous?.terminal) return previous;
    if (!this.world.pollTaskTerminal || this.phase !== 'started') return null;
    const epoch = this.epoch;
    const result = await this.world.pollTaskTerminal(kind, id, signal);
    signal.throwIfAborted();
    if (!result?.terminal || result.id !== id || result.kind !== kind || this.epoch !== epoch) return null;
    this.recordExecution(result, epoch);
    return result;
  }

  /** Recover an exact original native receipt from this body's scoped event journal. */
  async readTaskTerminal(run: string, kind: ExecutionReceipt['kind'], id: string, signal: AbortSignal): Promise<ExecutionReceipt | null> {
    let after = 0;
    do {
      const page = await this.journal.replay(run, after, 256, true, signal);
      if (!page) return null;
      const terminal = page.events.find(event => event.execution?.kind === kind && event.execution.id === id && event.execution.terminal)?.execution;
      if (terminal) return terminal;
      if (!page.hasMore || page.nextCursor <= after) return null;
      after = page.nextCursor;
    } while (!signal.aborted);
    signal.throwIfAborted();
    return null;
  }

  /** Last native queue sample, independent of accepted or unresolved requests.
   * The child updates facts on its status tick and tool/terminal delivery. Never
   * issue another tool call or infer a running action from the receipt ledger. */
  liveQueue(): NonNullable<WorldRequestFacts['liveQueue']> | null {
    if (this.phase !== 'started' || this.world.connectionReadiness?.()?.ready === false) return null;
    const sample = (this.world.requestFacts?.() as WorldRequestFacts | null | undefined)?.liveQueue;
    if (!sample || !Number.isFinite(sample.observedAt)) return null;
    const age = Date.now() - sample.observedAt;
    return age < -1000 || age > 5000 ? null : structuredClone(sample);
  }

  /** Registered execution evidence only. Unresolved earlier generations are not silently cleared. */
  executionState() {
    return runtimeExecutionState(this.journal.run,this.epoch,this.phase,[...this.executions].map(([key,receipt])=>({
      generation:this.executionGenerations.get(key)!,receipt})),{
        calls:[...this.calls.values()].filter(x=>x.pending&&!x.outOfTurn).length,tactics:[...this.tacticCalls.values()].filter(x=>x.pending).length});
  }

  /** Immutable local text read; never re-executes the tool that produced it. */
  readTextArtifact(handle:string,options:{offset?:number;maxChars?:number}={}) {
    const saved=this.journal.blob(handle);if(!saved)throw new Error('Execution artifact not found');
    if(saved.mime!=='application/json'&&!saved.mime.startsWith('text/'))throw new Error('Only UTF-8 text artifacts support paging');
    return readTextPage(Buffer.from(saved.bytes).toString('utf8'),handle,{...options,mime:saved.mime});
  }

  async refreshFacts(signal: AbortSignal) {
    if(this.phase==='started')await this.world.refreshFacts?.(signal);
  }

  currentFacts() {
    const current = this.phase === 'started' ? this.requestFacts() : null;
    const workCurrent = this.world.connectionReadiness?.()?.ready !== false ? current : null;
    const idleWork = currentIdleWork(workCurrent, Date.now());
    const connection = { key: 'connection', text: JSON.stringify({ phase: this.phase, host: this.options.cfg.host,
      port: this.options.cfg.port, username: this.options.cfg.username, version: this.options.cfg.version }) };
    return { protocol: PROTOCOL, run: this.journal.run,
      ...(workCurrent?.socialRequest ? { socialRequest: structuredClone(workCurrent.socialRequest) } : {}),
      ...(workCurrent?.socialPeers ? { socialPeers: structuredClone(workCurrent.socialPeers) } : {}),
      ...(workCurrent?.socialQuietUntil && workCurrent.socialQuietUntil > Date.now()
        ? { socialQuietUntil: workCurrent.socialQuietUntil } : {}),
      ...(idleWork ? { idleWork: structuredClone(idleWork) } : {}),
      ...(workCurrent?.performanceActivity ? { performanceActivity: structuredClone(workCurrent.performanceActivity) } : {}),
      ...(workCurrent?.workStates ? { workStates: structuredClone(workCurrent.workStates) } : {}),
      ...(workCurrent?.workBindings ? { workBindings: structuredClone(workCurrent.workBindings) } : {}),
      ...(workCurrent?.world ? { world: structuredClone(workCurrent.world) } : {}),
      selfSkin: compareSelfSkin(workCurrent).observed,
      ...(current?.decisionStability ? { decisionStability: structuredClone(current.decisionStability) } : {}),
      ...(current?.decisionBoundary !== undefined ? {decisionBoundary:current.decisionBoundary} : {}),
      ...(current?.partKeys ? {partKeys:['connection','executionState',...current.partKeys]} : {}),
      ...(current?.executionPartKeys ? {executionPartKeys:['connection','executionState',...current.executionPartKeys]} : {}),
      ...(current?.partDependencies ? {partDependencies:structuredClone(current.partDependencies)} : {}),
      observation: operationObservation(current?.experience?.observation), parts: this.facts.replace({ text: '', snapshotTypes: [],
      parts: [connection,{key:'executionState',text:JSON.stringify(this.executionState())},
        ...(current?.parts ?? (current?.text ? [{key:'world',text:current.text}] : []))] }) };
  }

  async prepareContext(budget: ContextBudget, history = '', countTokens?: (text: string) => number, tools?: import('./contracts.ts').ToolSchema[]) {
    return prepareContext(await this.environment(), this.currentFacts().parts,
      tools ?? this.tools().map(({ name, description, parameters }) => ({ name, description, parameters })), budget, history, countTokens,
      countTokens ? 'host-tokenizer' : 'utf8-byte-upper-bound');
  }

  /** An explicit caller inspection returned; it does not verify a server effect.
   * Background event/fact polling must not acknowledge an inspection.
   */
  noteCommandInspection(): void { this.commandRepetition.inspected(); }
  /** A successful deliberate spatial/tool-help read; event polling alone is not reconsideration. */
  noteMotionInspection(): void { this.motionReview.inspected(); }

  async events(options: { after?: number; run?: string; limit?: number; waitMs?: number; includeArchived?: boolean } = {}, signal?: AbortSignal) {
    const { after = 0, run, limit = 64, waitMs = 0, includeArchived = false } = options;
    if (!Number.isFinite(waitMs) || waitMs < 0 || waitMs > 30000) throw new Error('Invalid event wait');
    signal?.throwIfAborted();
    const readout = (page: Pick<ReturnType<AgentJournal['read']>, 'events' | 'nextCursor' | 'latestCursor' | 'gap' | 'hasMore'>) => ({
      protocol: 'agent-mc-event-read/v1' as const, returnedCount: page.events.length,
      cursor: { after, nextCursor: page.nextCursor, latestCursor: page.latestCursor, gap: page.gap, hasMore: page.hasMore },
      execution: this.executionState(),
    });
    if (run && run !== this.journal.run) {
      const page = await this.journal.replay(run, after, limit, includeArchived, signal);
      if (page) return { ...page, readout: readout(page) };
    }
    const combined = AbortSignal.any([
      ...(this.phase === 'disconnected' ? [] : [this.lifetime.signal]), ...(signal ? [signal] : []),
    ]);
    this.journal.read(after, limit, run);
    const deadline = Date.now() + waitMs;
    do {
      combined.throwIfAborted();
      await cancellable(this.journal.renderDeferred(combined), combined);
      if (this.journal.store.latestCursor() > after || Date.now() >= deadline) break;
      await this.journal.waitAfter(after, deadline - Date.now(), combined);
    } while (true);
    const recent = this.journal.read(after, limit, run, includeArchived);
    const page = recent.gap ? await this.journal.replay(this.journal.run, after, limit, includeArchived, combined) ?? recent : recent;
    return { historical: false, ...page, readout: readout(page) };
  }

  /** Submit known steps to the native MC queue. Read the returned execution ID for a terminal. */
  submitActionBatch(batch: MinecraftActionBatch, options: CallOptions = {}): Promise<ToolOutcome> {
    return this.call(`${this.toolPrefix}_do`, {
      steps: batch.steps,
      ...(batch.queue === undefined ? {} : { queue: batch.queue }),
    }, options);
  }

  async call(name: string, args: Record<string, unknown>, options: string | CallOptions = {}, legacySignal?: AbortSignal): Promise<ToolOutcome> {
    const mapped=resolveMineflayerCall(name,args,this.toolPrefix);
    if(mapped){name=mapped.name;args=mapped.args;}
    const { requestId: callId = randomUUID(), turnId, signal = legacySignal, attribution, taskOwner, callerRole, workerCall } = typeof options === 'string' ? { requestId: options } : options;
    const ownedTaskCall = taskOwner !== undefined && taskOwner === this.taskBodyOwner;
    const isTaskManaged = ownedTaskCall || workerCall === true;
    const environmentalPolicy = name === `${this.toolPrefix}_policy` && Object.keys(args).every(isEnvironmentReflexPolicy);
    const dreamMemoryCall = callerRole === 'dream' && name === `${this.toolPrefix}_memory`;
    const outOfTurn = turnId === undefined && (environmentalPolicy || dreamMemoryCall
      || ['chat', 'voice', 'svc', 'blueprint_submit', 'analyze', 'review_view', 'options']
        .some(suffix => name === this.toolPrefix + '_' + suffix));
    const gate = this.options.bodyGate;
    if (gate && !gate.expose(name) && (typeof options === 'string' || options.bodyKey !== gate.key))
      throw new Error(`Tool ${name} is reserved for the body owner (exclusive body control); use the harness instead.`);
    const offlineMemory = this.phase === 'disconnected' && name === `${this.toolPrefix}_memory`;
    const scopedRead = this.world.bodyEvidenceScope && [`${this.toolPrefix}_memory`, `${this.toolPrefix}_review_view`].includes(name);
    const evidenceScope = scopedRead ? this.world.bodyEvidenceScope?.() : undefined;
    if (scopedRead && (!evidenceScope || offlineMemory)) throw Error('Connect to the body and confirm its actual world before using this tool.');
    const offlineKnowledge = this.phase === 'disconnected' && name === `${this.toolPrefix}_knowledge`;
    const offlinePractice = this.phase === 'disconnected' && name === `${this.toolPrefix}_practice` && ['help','status'].includes(String(args.op));
    const offlineCall = offlineMemory || offlineKnowledge || offlinePractice;
    const characterTool = this.handoff !== undefined && name === `${this.toolPrefix}_character_body`;
    if (this.phase !== 'started' && !offlineCall && !characterTool) throw new Error(`Game runtime is disconnected; call ${this.toolPrefix}_connection action:connect first.`);
    if (typeof callId !== 'string' || !callId || callId.length > 256) throw new Error('Invalid request id');
    // A retry may arrive after upgrading from the original one-line script representation.
    const native=name===this.toolPrefix+'_script' && args.native!==undefined ? nativeInvocation(args) : undefined;
    const keyArgs=native && Object.keys(args).length===2 && args.waitMs===1000
      ? {code:nativeCallSource(native.name),params:{args:native.args},waitMs:1000} : args;
    const signature = createHash('sha256').update(JSON.stringify([name, keyArgs, characterTool || outOfTurn || isTaskManaged ? null : turnId ?? this.turn?.id, ...(attribution ? [attribution] : []), ...(evidenceScope ? [evidenceScope] : [])])).digest('hex');
    const prior = this.calls.get(callId);
    if (prior) { if (prior.signature !== signature) throw new Error('Request id reused with different arguments'); return prior.promise; }
    const replay = this.requests.read(callId, signature);
    if (replay) return replay;
    if (characterTool && args.action==='switch') this.assertManagedAction();
    const stopping = name === this.toolPrefix + '_stop' || (name === this.toolPrefix + '_body' && args.op === 'stop');
    const tactics = [...this.tacticCalls.values()].filter(c => c.pending);
    if (tactics.length && !stopping && !characterTool && !outOfTurn) throw new Error('Wait for or cancel the pending host tactic before a planner tool');
    if (this.closingTurn && !stopping && !outOfTurn && !isTaskManaged) throw new Error('Decision turn is ending');
    if (turnId && this.turn?.id !== turnId) throw new Error('Unknown decision turn');
    if (this.barrier && !stopping && !outOfTurn && !(characterTool && args.action !== 'switch')) throw new Error(`Acknowledge tool barrier ${this.barrier} before the next call`);
    if (this.turn && this.endRequested && !stopping && !outOfTurn && !isTaskManaged && !(characterTool && args.action !== 'switch')) throw new Error('Host must end the current decision turn before submitting more calls');
    const tool = this.allTools().find(candidate => candidate.name === name)
      ?? (offlineKnowledge ? { ...KNOWLEDGE_TOOL, name, handler: async () => '' } : undefined);
    if (!tool) throw new Error(`Unknown game tool: ${name}`);
    const invalid = outlineError(tool, args);
    if (invalid) return invalid;
    const requiresBody = (this.taskBodyOwner || this.handoff) && inspectToolCall(tool, name, args).requiresBody !== false;
    if (this.taskBodyOwner && !ownedTaskCall && requiresBody)
      throw new Error('A managed goal owns the body; cancel it before issuing another body action.');
    const managedAction = this.handoff && !characterTool && !offlineCall && requiresBody;
    if (managedAction) this.assertManagedAction();
    if (stopping) for (const tactic of tactics) tactic.controller.abort(new Error('Planner stopped the body'));
    const bodyRecord = managedAction ? {bodyScope:this.bodyScope,executionScope:this.executionScope(this.epoch)} : evidenceScope ? { evidenceScope } : {};
    if (signal?.aborted) throw new Error('Tool call cancelled before submission.');
    if (tool.barrierAfter && [...this.calls.values()].some(call => call.pending && !call.outOfTurn)) throw new Error('Drain pending calls before a barrier tool');
    if (tool.barrierAfter) this.barrier = callId;
    if (offlineCall) {
      this.lease.acquire();
      if (!this.offlineMemoryCalls && this.lifetime.signal.aborted) this.lifetime = new AbortController();
      this.offlineMemoryCalls++;
    }
    try { this.requests.write({ requestId: callId, signature, phase: 'pending', ...bodyRecord }); }
    catch (error) {
      if (offlineCall && --this.offlineMemoryCalls === 0) this.lease.release();
      if (this.barrier === callId) this.barrier = null;
      throw error;
    }
    const controller = new AbortController();
    const combined = characterTool && args.action==='switch' ? new AbortController().signal :
      AbortSignal.any([...(characterTool?[]:[this.lifetime.signal]), controller.signal, ...(signal ? [signal] : [])]);
    const turn = outOfTurn || isTaskManaged ? null : this.turn, executionGeneration=this.epoch;
    const state = { signature, controller, pending: true, outOfTurn, ownedTaskCall: isTaskManaged, promise: null as unknown as Promise<ToolOutcome> };
    this.calls.set(callId, state);
    state.promise = Promise.resolve().then(async () => {
    const queued: EventEnvelope[] = [];
    const experience = this.learning.begin(tool,args,callId,attribution);
    try {
      this.metrics.toolStarted(callId, name);
      if (evidenceScope && this.world.bodyEvidenceScope?.() !== evidenceScope) throw Error('Body level changed before dispatch.');
      combined.throwIfAborted();
      const command = this.commandRepetition.admit(name, args, callId, this.journal.read(0, 1).latestCursor);
      const motion = this.motionReview.admit(name, args, callId, this.journal.run);
      const denied: ToolOutcome | null = command && !command.admitted ? {
        text: 'The same opaque server command was submitted repeatedly without an intervening inspection. '
          + 'Sending or completing its chat task does not verify the requested game effect. '
          + 'Read the original receipts and server feedback, then inspect prerequisites or choose another plan. No command was sent by this request.',
        failed: true, data: { status: 'blocked', reason: 'command_repetition_requires_inspection', retryable: false,
          next_safe_read: { tool: `${this.toolPrefix}_events`, arguments: { run: this.journal.run, after: command.after, limit: 16 } } },
        meta: { commandRepetition: command, admission: { accepted: false, dispatched: false, kind: 'repeat', rule: 'command_feedback_inspection' } },
      } : motion&&!motion.admitted ? {
        text:'The same control plan was repeated while measured recent motion stayed still or returned within a compact area. '
          +'No new controls were dispatched. Existing work is untouched. Inspect current surroundings or control tool help before repeating; '
          +'control.yawDeg is a relative turn on EACH call, not an absolute heading. A completed key press is not destination progress. '
          +'Circling may be intentional; choose the next action from the objective and actual receipts.',
        failed:true,data:{status:'blocked',reason:'observed_motion_requires_review',retryable:false,
          next_safe_read:{tool:`${this.toolPrefix}_tool_help`,arguments:{name:`${this.toolPrefix}_do`}}},
        meta:{motionReview:motion.review,admission:{accepted:false,dispatched:false,kind:'repeat',rule:'observed_motion_review'}},
      } : null;
      if (isTaskManaged) this.activeWorkerDispatchCount++;
      let result: string | ToolOutcome;
      try {
        result = denied ?? await cancellable<string | ToolOutcome>(offlineKnowledge
          ? queryMinecraftKnowledge(args, this.options.cfg.version, this.options.cfg.knowledge, combined,
            this.options.cfg.activeServer, undefined, { embeddings: this.options.cfg.retrievalEmbeddings })
            .then(value => {
              const textData = compactMinecraftKnowledgeForText(value);
              return { text: JSON.stringify(textData), ...(textData !== value ? { meta: { knowledge: value } } : {}) };
            })
          : offlineMemory && this.options.cfg.provider !== 'java-client' ? this.callOfflineMemory(args, combined) : tool.handler(args, {
          role: callerRole ?? this.options.agentName ?? 'agent', log: this.options.log, callId, signal: combined, attribution,
          ...(turn ? { turnId: turn.id, round: turn.round } : {}), queueExternalEvents: events => queued.push(...events) }), combined);
      } finally {
        if (isTaskManaged) this.activeWorkerDispatchCount = Math.max(0, this.activeWorkerDispatchCount - 1);
      }
      const outcome: ToolOutcome = typeof result === 'string' ? { text: result } : { ...result };
      if (evidenceScope && this.world.bodyEvidenceScope?.() !== evidenceScope) throw Error('Body level changed during tool call.');
      if (isTaskManaged && outcome.execution) {
        this.markWorkerExecution(`${outcome.execution.kind}:${outcome.execution.id}`);
      }
      if (command) outcome.meta = { ...outcome.meta, commandRepetition: command };
      if (!outcome.failed && /_(?:observe|state|bag|window|tool_help|help|protocol|query|knowledge|read_text)$/.test(name))
        this.commandRepetition.inspected();
      if(!outcome.failed&&outcome.execution?.terminal!==false&&/_(?:observe|scout|state|tool_help)$/.test(name))this.motionReview.inspected();
      const recorded = this.learning.finish(experience,outcome);
      // Observation artifacts have immutable metadata shared by capture and later reads.
      if(recorded&&outcome.execution?.kind!=='observation') {
        outcome.meta={...outcome.meta,experience:recorded};
        if(recorded.counterexamples?.length) outcome.text += '\n[Comparable operation evidence]\n'+JSON.stringify(recorded);
      }
      if(name.endsWith('_choose')) {
        // Only schema-owned choice metadata; never retain candidate prose or the model request.
        try { const chosen=JSON.parse(outcome.text), candidates=Array.isArray(args.candidates)?args.candidates:[];
          const decisionId=chosen.decisionId??callId;
          const decision=this.learning.recordDecision({id:decisionId,category:String(args.category),selected:chosen.choice??null,status:chosen.status??'unknown',
            candidates:[...candidates.map(c=>({id:c.id,ready:c.ready,probability:chosen.probabilities?.[c.id]??(c.id===chosen.choice?chosen.probability:null)})),
              ...(chosen.probabilities?._inspect!==undefined?[{id:'_inspect',ready:true,probability:chosen.probabilities._inspect}]:[])],
            model:chosen.model??null,elapsedMs:chosen.elapsedMs??null,inputTokens:chosen.inputTokens??null,outputTokens:chosen.outputTokens??null,recalledMemoryRefs:chosen.recalledMemoryRefs??[],
            sessionId:attribution?.sessionId,policy:attribution?.policy});
          if(decision) outcome.meta={...outcome.meta,decisionId,experience:{id:decision.id,protocol:decision.schema}};
        } catch { /* Unrecognized advice stays unknown; no inferred decision. */ }
      }
      outcome.control = { protocol: PROTOCOL, requestId: callId, ...(turn ? { turnId: turn.id } : {}),
        barrierAfter: tool.barrierAfter === true, endTurnRequested: outcome.endsTurn === true || tool.endsTurn === true, turnEnded: false };
      if (turn && outcome.control.endTurnRequested) this.endRequested = true;
      if (outcome.execution) this.recordExecution(outcome.execution,executionGeneration);
      if (queued.length) outcome.events = [...(outcome.events ?? []), ...queued];
      if (queued.length) outcome.text += '\n[Game events returned with this call]\n' + JSON.stringify(queued);
      this.requests.write({ requestId: callId, signature, phase: 'returned', outcome, ...bodyRecord });
      this.metrics.toolEnded(callId, outcome.failed === true);
      appendFileSync(join(this.options.dataDir, 'tools.jsonl'), JSON.stringify({ at: new Date().toISOString(),
        run: this.journal.run, callId, name, failed: outcome.failed === true, text: outcome.text }) + '\n');
      return outcome;
    } catch (error) {
      this.learning.finish(experience,null);
      this.requests.write({ requestId: callId, signature, phase: 'failed', error: String(error), ...bodyRecord, ...(combined.aborted ? {cancelled:true} : {}) });
      this.metrics.toolEnded(callId, true);
      appendFileSync(join(this.options.dataDir, 'tools.jsonl'), JSON.stringify({ at: new Date().toISOString(),
        run: this.journal.run, callId, name, failed: true, error: String(error) }) + '\n');
      throw error;
    } finally {
      state.pending = false;
      if (offlineCall && --this.offlineMemoryCalls === 0) this.lease.release();
      if ((ownedTaskCall || this.options.autoAcknowledgeBarriers) && this.barrier === callId) this.acknowledgeBarrier(callId);
      if (this.calls.size > 1024) for (const [id, call] of this.calls) {
        if (!call.pending && id !== this.barrier) this.calls.delete(id);
        if (this.calls.size <= 512) break;
      }
    }
    });
    return state.promise;
  }

  /** Explicit host fast-control port, independent of a planner's open reasoning turn.
   * Sampling is read-only and does not fill the action journal. Choices retain request identities;
   * the engine revalidates ownership, connection, target and geometry before applying them.
   */
  async hostTactics(args: { battlefield: true } | { choice: Record<string, unknown> },
    options: { requestId?: string; signal?: AbortSignal; attribution?: OperationAttribution } = {}): Promise<ToolOutcome> {
    if (this.phase !== 'started') throw new Error('Game runtime is disconnected');
    const sample = Object.keys(args).length === 1 && 'battlefield' in args && args.battlefield === true;
    const choice = Object.keys(args).length === 1 && 'choice' in args && args.choice && typeof args.choice === 'object';
    if (!sample && !choice) throw new Error('Host tactics accepts only a battlefield sample or an exact choice');
    const name = `${this.toolPrefix}_combat_tactic`, tool = this.allTools().find(t => t.name === name && (!this.options.bodyGate || this.options.bodyGate.expose(t.name)));
    if (!tool) throw new Error('Host tactics unavailable');
    const controller = new AbortController();
    const signal = AbortSignal.any([this.lifetime.signal, controller.signal, ...(options.signal ? [options.signal] : [])]);
    signal.throwIfAborted();
    const callId = options.requestId ?? randomUUID();
    if (!callId || callId.length > 256) throw new Error('Invalid request id');
    const invoke = async () => {
      const result = await cancellable(tool.handler(args, { role: 'host-decision', log: this.options.log, callId, signal }), signal);
      return typeof result === 'string' ? { text: result } : result;
    };
    if (sample) return invoke();
    if (this.taskBodyOwner) throw new Error('A managed goal owns the body.');
    this.assertManagedAction();
    const bodyRecord=this.handoff ? {bodyScope:this.bodyScope,executionScope:this.executionScope(this.epoch)} : {};
    const signature = createHash('sha256').update(JSON.stringify(['host-tactics', args,...(options.attribution?[options.attribution]:[])])).digest('hex');
    const prior = this.tacticCalls.get(callId);
    if (prior) { if (prior.signature !== signature) throw new Error('Request id reused with different arguments'); return prior.promise; }
    const replay = this.requests.read(callId, signature); if (replay) return replay;
    const experience=this.learning.begin(tool,args,callId,{controller:'system1',...options.attribution});
    if (this.closingTurn || this.barrier || [...this.calls.values()].some(call => call.pending && !call.outOfTurn)
      || [...this.tacticCalls.values()].some(call => call.pending)) {
      const outcome:ToolOutcome={ text: 'Planner tool owns admission; refresh the battlefield before another choice.', failed: true,
        meta: { protocol: 'agent-mc-tactics/v1', receipt: { accepted: false, meaning: 'planner-tool-active', goalCompleted: false } } };
      this.learning.finish(experience,outcome);this.requests.write({requestId:callId,signature,phase:'returned',outcome});return outcome;
    }
    this.requests.write({ requestId: callId, signature, phase: 'pending', ...bodyRecord });
    const state = { signature, controller, pending: true, promise: null as unknown as Promise<ToolOutcome> };
    this.tacticCalls.set(callId, state);
    const promise = Promise.resolve().then(() => { signal.throwIfAborted(); return invoke(); }).then(outcome => {
      const recorded=this.learning.finish(experience,outcome);if(recorded){
        outcome.meta={...outcome.meta,experience:recorded};
        if(recorded.counterexamples?.length)outcome.text+='\n[Comparable operation evidence]\n'+JSON.stringify(recorded);
      }
      this.requests.write({ requestId: callId, signature, phase: 'returned', outcome, ...bodyRecord });
      return outcome;
    }, error => { this.learning.finish(experience,null);this.requests.write({ requestId: callId, signature, phase: 'failed', error: String(error), ...bodyRecord }); throw error; })
      .finally(() => { state.pending = false; });
    state.promise = promise;
    if (this.tacticCalls.size > 256) this.tacticCalls.delete(this.tacticCalls.keys().next().value!);
    return promise;
  }

  /** Same core service without starting the game engine, reconnect loop, launcher or a model. */
  private async callOfflineMemory(args: Record<string, unknown>, signal: AbortSignal): Promise<ToolOutcome> {
    const cfg = this.options.cfg, address = `${cfg.host}:${cfg.port}`;
    const world = worldIdentityOf(cfg.local.serverDir, address);
    const marker = world.local ? readRealmMarker(join(cfg.local.serverDir, world.key)) : null;
    // Do not create a world identity or silently bind local notes to a temporary address.
    if (world.local && !marker && args.action !== 'help' && args.action !== undefined)
      throw new Error('Local world identity is not initialized; connect explicitly before using its notebook');
    const directory = join(this.options.dataDir, 'minecraft-memory');
    const memory = new GameMemoryService(new GameMemoryBook(directory), directory);
    try {
      const result = await memory.execute(args, { scope: {
        realm: marker ? `uuid:${marker.uuid}` : `weak:${address}|`,
        account: `${cfg.auth ?? 'offline'}:${cfg.username}`, agent: cfg.memoryAgentId ?? this.options.agentName ?? cfg.username,
      }, dimension: null }, cfg.memory, signal);
      return { text: JSON.stringify(result), meta: { gameMemory: result } };
    } catch (error) {
      signal.throwIfAborted();
      if(error instanceof TrajectoryScoreError)return error.toolOutcome();
      // A failed evidence read has no action outcome to reconcile. Preserve its
      // contract error through the request ledger/MCP instead of hiding it as
      // request_outcome_unknown. Mutating and remote-service uncertainty stays.
      if (args.action === 'experience' && ['help', 'list', 'get', 'stats'].includes(String(args.operation ?? 'help')))
        return { text: `[mc_memory] ${String(error)}`, failed: true };
      throw error;
    }
  }
}

function cancellable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => { signal.removeEventListener('abort', abort); reject(signal.reason ?? new Error('Cancelled')); };
    signal.addEventListener('abort', abort, { once: true });
    work.then(value => { signal.removeEventListener('abort', abort); if (signal.aborted) reject(signal.reason); else resolve(value); },
      error => { signal.removeEventListener('abort', abort); reject(error); });
    if (signal.aborted) abort();
  });
}
