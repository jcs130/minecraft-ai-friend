import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import type { ToolDef, ToolOutcome, World, WorldHost, WorldWebUiDecl } from 'cortico/core/types.ts';
import { nowIso } from 'cortico/core/util.ts';
import { prepareSkills, skillTools } from './minecraft-skills.ts';
import { dialogueMeta } from './dialogue.ts';
import { describeTools, type WorldDefinition } from 'cortico/world.ts';

import type { TurnPollSignals } from 'agent-mc-world/autonomy';
import type { NumenRecovery } from './autonomy.ts';

interface NumenConfig {
  autonomyRecovery?: boolean;
  enabled: boolean;
  python: string;
  bridgeConfig: string;
  blueprintDirectory?: string;
}
type Row = Record<string, unknown>;
const bridge = fileURLToPath(new URL('../bridge/hosted.py', import.meta.url));
const prompt = fileURLToPath(new URL('./ENV_PROMPT.md', import.meta.url));
const string = (description: string) => ({ type: 'string', description });
const number = (description: string) => ({ type: 'number', description });
const id = string('Original request_id from the action receipt. Never repeat an uncertain action with a new ID.');
const command = string('Player command beginning with /mycli. Start with /mycli list or /mycli help.');
const definition = (
  name: string, description: string, tags: ToolDef['tags'], properties: Row = {}, required = Object.keys(properties),
): Omit<ToolDef, 'handler'> => ({
  name: 'numen_' + name,
  description,
  tags,
  barrierAfter: true,
  parameters: { type: 'object', properties, required, additionalProperties: false },
});

const tools = [
  definition('status', 'Read your live Numen body position, dimension, health, hunger and nearby threats.', ['read', 'snapshot']),
  definition('inventory', 'Read carried items. Before a fight check fieldKit for melee or bow and arrows. Check your personal stash before buying. Keep a working loadout.', ['read']),
  definition('container', 'Read the current native menu. Close only the observed menu when canClose is true. Never moves cursor or temporary slot items. Query numen_result if the close is unconfirmed.', ['read', 'act'], {
    operation: {type: 'string', enum: ['status', 'close']},
    expectedMenu: string('Required for close. Copy the exact menu returned by status.'),
    requestId: id,
  }, ['operation']),
  definition('trade', 'Preview offers or execute bounded native trades (1..4) with a nearby visible villager or Shopkeeper.', ['read', 'act'], {
    operation: {type: 'string', enum: ['preview', 'buy']},
    target: string('Optional entity ID (villager@...) or visible name such as 村庄补给商. Auto-selects when one merchant is nearby.'),
    offer: {type: 'integer', minimum: 1, maximum: 32, description: '1-based offer index from preview (required for buy).'},
    count: {type: 'integer', minimum: 1, maximum: 4, description: 'Number of trades to execute (1..4, default 1).'},
    requestId: id,
  }, ['operation']),
  definition('backpack', 'Use your owned Minepacks backpack for practice. Status shows proofs and carried plain items. Deposit moves one plain item, closes the real backpack, and records the original receipt. Retrieve reopens it and returns the deposited item. Query numen_result after accepted or unknown.', ['act'], {
    operation: {type: 'string', enum: ['status', 'deposit', 'retrieve']},
    itemId: string('Exact namespaced plain Minecraft item ID. Required for deposit and retrieve.'),
    requestId: id,
  }, ['operation']),
  definition('survey', 'Read your nearby ground or sample nearby continuous ladders without moving.', ['read'], {
    ladders: {type: 'boolean', description: 'If true, sample same-facing ladders and possible approaches within 12 blocks instead of the ground map.'},
  }, []),
  definition('move', 'Walk without digging or placing. Supply x,y,z for a known waypoint. For a horizontal reference supply integer x,z, column:true and your exact current dimension, omitting y. Max 64 blocks per horizontal axis. Column arrival within 2 blocks proves horizontal approach only. Survey the entrance and verify progress separately.', ['act'], {
    x: number('World X'), y: number('Feet Y for a known waypoint only'), z: number('World Z'),
    column: {type:'boolean',enum:[true],description:'Set true only when the reference has no known height.'},
    dimension: string('Required for column mode only. Copy the exact dimension from numen_status.'),
  }, ['x','z']),
  definition('nourish', 'Eat one carried ordinary food. If no_ordinary_food, seek provisions before trying again.', ['act']),
  definition('equip', 'Equip an existing item from your inventory.', ['act'], {
    item: string('Namespaced Minecraft item ID'), hand: string('main, off, head, chest, legs, feet or auto'),
  }),
  definition('attack', 'Attack the first visible hostile among up to 8 nearest in range. Check weapon and health. If blocked, survey and walk to an open side inside the room before retrying. Changing radius alone cannot clear a wall. A kill is not a room clear.', ['act'], {
    radius: {type: 'number', minimum: 1, maximum: 32, description: 'Maximum distance in blocks.'},
  }),
  definition('chat', 'Start or join nearby Minecraft chat. Use numen_reply for a message with a conversationId.', ['speak'], {text: string('Plain chat message.')}),
  definition('voice', 'Speak with your in-game SVC voice. Use numen_reply for a message with a conversationId. A queued receipt only confirms submission.', ['speak'], {
    text: {type: 'string', minLength: 1, maxLength: 180, description: 'A short line to say aloud.'},
  }),
  definition('reply', 'Answer an addressed Minecraft conversation. Use its original conversationId and one of its offered reply modes. The server delivers to that conversation audience.', ['speak'], {
    conversationId: string('Conversation ID from numen.dialogue.'),
    text: {type: 'string', maxLength: 140, description: 'A short reply, empty for silent.'},
    mode: {type: 'string', enum: ['text', 'speech', 'native', 'silent']},
  }),
  definition('dialogue_result', 'Read the server outcome for an addressed Minecraft conversation.', ['read'], {
    conversationId: string('Original conversation ID.'),
  }),
  definition('catalogue', 'Read the current typed Numen gameplay options, supported kinds and allowed use-item IDs.', ['read']),
  definition('skills', 'Read skill listings, your skill status or a specific skill explanation.', ['read'], {
    kind: {type: 'string', enum: ['list', 'status', 'info']}, skillId: string('Required for info only.'),
  }, ['kind']),
  definition('cast', 'Use a discovered native skill by ID. Check the receipt and live state for the actual effect.', ['act'], {
    skillId: string('Exact ID from skills or server help.'),
  }),
  definition('adventure_query', 'Read a typed game query. Inspect numen_catalogue for its current kinds.', ['read'], {
    kind: string('Kind from the live catalogue.'), id: string('An exact returned ID if needed by this query.'),
    page: {type: 'integer', minimum: 1}, target: string('Exact character name or UUID for locate_character.'),
  }, ['kind']),
  definition('adventure_action', 'Run a typed adventure action after reading its live catalogue and prerequisites.', ['act'], {
    kind: string('Kind from the live catalogue.'), id: string('An exact returned quest or site ID if needed.'),
    targetUuid: string('Exact character UUID for meet_character.'), slot: string('Equipment slot for prepare_armor.'),
    allowPurchase: {type: 'boolean'}, expectedProgress: {type: 'integer', minimum: 0},
    partyId: string('Current party identifier when required.'), text: string('Message when required.'),
  }, ['kind']),
  definition('craft_torches', 'Craft the active verified torch commission batch. Copy expectedProgress from quest status.', ['act'], {
    expectedProgress: {type: 'integer', minimum: 0},
  }),
  definition('craft', 'Craft one bounded batch by exact recipe ID. For recipes such as paper or bread, open a 3x3 grid first, or set useNearbyTable:true while standing by an existing crafting table.', ['act'], {
    recipeId: string('Exact namespaced recipe ID, such as minecraft:bread.'),
    count: {type: 'integer', minimum: 1, maximum: 64, description: 'Requested output item count.'},
    useNearbyTable: {type: 'boolean', description: 'With empty hands, open a visible existing table within reach. A busy menu or cursor stays untouched.'},
  }, ['recipeId','count']),
  definition('use_item', 'Use a server-advertised item. Golden apples are eaten from inventory even when full. Other items require the main hand. Read numen_catalogue first.', ['act'], {
    item: string('An exact namespaced ID allowed for this deployment.'),
  }),
  definition('command', 'Run an allowed player /mycli command and return its response.', ['act'], {line: command}),
  definition('stop', 'Stop the active Numen action while keeping this body attached.', ['act']),
  definition('result', 'Read the original action outcome. Unknown means the effect is unverified.', ['read'], {requestId: id}),
] as const;

const allTools = [...tools, ...skillTools];
class NumenWorld implements World {
  readonly id = 'numen';
  private child?: ChildProcessWithoutNullStreams;
  private ready = false;
  private control = 'offline';
  private serial = 0;
  private recovery?: NumenRecovery;

  outputTap() { return this.recovery?.tap; }
  onTurnEnded(context?: unknown) { this.recovery?.end(context !== undefined); }
  onHandoffEnded() { this.recovery?.handoff(); }
  private waiting = new Map<number, (outcome: Row) => void>();

  constructor(private readonly cfg: NumenConfig, private readonly timezone: string) {}

  envPromptVars(): Record<string, string> {
    return {};
  }

  webUi(): WorldWebUiDecl {
    return {
      lamps: [{label: 'Numen', state: this.control === 'ready' ? 'online' : this.ready ? 'loading' : 'offline'}],
      config: [{
        id: 'world:numen', owner: 'world:numen',
        schema: { type: 'object', title: 'Numen', properties: {
          'worlds.numen.autonomyRecovery': {type:'boolean',title:'Bounded autonomy hints on existing turns', 'x-hot':false},
          'worlds.numen.python': { type: 'string', title: 'Python', 'x-hot': false, 'x-path': {kind: 'file'} },
          'worlds.numen.bridgeConfig': { type: 'string', title: 'Numen body binding', 'x-hot': false, 'x-path': {kind: 'file'} },
          'worlds.numen.blueprintDirectory': { type: 'string', title: 'Approved blueprint directory', 'x-hot': false, 'x-path': {kind: 'directory'} },
        }},
      }],
      promptDocs: [{
        key: 'worlds.numen.envPrompt', path: prompt, title: 'Numen · Environment', role: 'envPrompt', description: 'Tools, coordinates and action receipts for your hosted Minecraft body.',
      }],
    };
  }

  async start(host: WorldHost): Promise<void> {
    if (!this.cfg.python || !this.cfg.bridgeConfig) throw new Error('Numen requires Python and a binding file.');
    const recoveryModule = this.cfg.autonomyRecovery === true
      ? await import('./autonomy.ts') : undefined;
    const child = spawn(this.cfg.python, ['-B', '-X', 'utf8', bridge, this.cfg.bridgeConfig], { windowsHide: true });
    this.child = child;
    child.stderr.resume();
    child.stdin.on('error', () => undefined);
    const lines = createInterface({input: child.stdout, crlfDelay: Infinity});
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Numen startup timed out.')), 30000);
      const finish = (error?: Error) => {
        clearTimeout(timer);
        if (error) reject(error);
        else { this.ready = true; resolve(); }
      };
      child.on('error', () => finish(new Error('Numen bridge process failed.')));
      child.on('close', () => {
        this.recovery?.close();
        this.recovery = undefined;
        this.ready = false;
        this.control = 'offline';
        finish(new Error('Numen bridge exited.'));
        for (const done of this.waiting.values()) done({});
        this.waiting.clear();
      });
      lines.on('line', (line) => {
        let row: Row;
        try { row = JSON.parse(line) as Row; } catch { return; }
        if (row.ready !== undefined) {
          if (row.ready === true) finish();
          else finish(new Error('Numen attach failed: ' + String(row.reason)));
        } else if (typeof row.control === 'string') {
          this.recovery?.close();
          this.recovery = undefined;
          this.control = row.control;
          if (recoveryModule && this.control === 'ready') {
            this.recovery = new recoveryModule.NumenRecovery(host, async () => {
              if (!this.ready || this.child !== child || this.control !== 'ready' || this.waiting.size) return false;
              const gate = await this.call({op:'recovery_check'});
              if (this.control !== 'ready' || this.waiting.size) return false;
              return recoveryModule.verifiedSeatCheck(gate.result);
            });
            const seat=this.recovery;
            seat.bind(row.body);
            seat.restoreColumns(row.body,row.pendingColumns);
            seat.attach();
            seat.startObserving(async id=>{
              return (await this.call({op:'result',request_id:id},true)).result;
            },()=>this.ready && this.child===child && this.recovery===seat && !this.waiting.size);
          }
          if (row.control === 'ready') {
            void host.pushEvent({
              type: 'numen.ready', ts: nowIso(this.timezone), source: this.id,
              origin: 'internal', senderKey: this.id,
              text: 'Numen body attached. ' + JSON.stringify({name: row.name, body: row.body, snapshot: row.snapshot}),
            }, {trigger: 'flush'}).catch(() => undefined);
          }
        } else if (typeof row.id === 'number') {
          this.waiting.get(row.id)?.(row);
        } else if (row.event && this.ready) {
          this.recovery?.interrupt();
          const event = row.event as Row;
          if (['death','respawn','connection'].includes(String(event.kind))) this.recovery?.polls.reset();
          if (event.kind === 'skill_sequence') {
            this.recovery?.polls.ended(event.receipt);
            this.recovery?.sequence(event.receipt, true);
            void host.pushEvent({
              type: 'numen.skill_result', ts: nowIso(this.timezone), source: this.id,
              origin: 'internal', senderKey: this.id, text: JSON.stringify(event.receipt),
            }, {trigger: 'debounce'}).catch(() => undefined);
            return;
          }
          const voice = event.kind === 'voice';
          const dialogue = event.kind === 'social_dialogue';
          const nearby = event.kind === 'nearby_chat';
          const meta = voice || dialogue || nearby ? dialogueMeta(event) : {kind: event.kind};
          const words = String(event.text ?? '').slice(0, 1200);
          const text = dialogue ? '[游戏内对话] ' + JSON.stringify({
            speaker: event.speaker, scope: event.scope, medium: event.medium,
            conversationId: event.eventId, replyModes: event.replyModes, text: words,
          }) + '。用 numen_reply 回复该对话。'
            : voice || nearby ? (voice ? '[游戏内语音] ' : '[游戏内附近] ') +
              JSON.stringify({speaker:event.speaker,text:words})+
              '。这是附近发言，无对话工单。确实在和你说话时才考虑 numen_chat 或 numen_voice，不要用 numen_reply。' : words;
          void host.pushEvent({
            type: dialogue ? 'numen.dialogue' : voice ? 'numen.voice' : nearby ? 'numen.chat' : 'numen.event',
            ts: String(event.at ?? nowIso(this.timezone)), source: this.id,
            origin: 'external', senderKey: this.id, text, meta,
          }, voice || dialogue || nearby ? {trigger: event.quiet ? 'debounce' : 'flush'} : undefined).catch(() => undefined);
        }
      });
    }).catch(async (error: Error) => {
      await this.stop();
      throw error;
    });

  }

  async stop(): Promise<void> {
    this.recovery?.close();
    this.recovery = undefined;
    const child = this.child;
    this.child = undefined;
    this.ready = false;
    this.control = 'offline';
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        child.kill();
        resolve();
      }, 26000);
      child.once('close', () => {
        clearTimeout(timer);
        resolve();
      });
      child.stdin.end();
    });
  }

  tools(): ToolDef[] {
    return allTools.map((tool) => ({
      ...tool,
      handler: async (input, context): Promise<ToolOutcome> => {
        if (!this.ready || !this.child || context.signal?.aborted)
          return {text: 'Numen body unavailable; action not dispatched.', failed: true};
        const verb = tool.name.slice('numen_'.length);
        const request = context.callId
          ? 'cd_' + createHash('sha256').update(context.role + '\0' + context.callId).digest('hex').slice(0, 36)
          : 'cd_' + randomUUID().replaceAll('-', '');
        if (tool.name === 'numen_do' || tool.name === 'numen_queue') {
          try {
            const allowed = tool.name === 'numen_do' ? ['requestId', 'steps'] : ['requestId'];
            if (Object.keys(input).some(key => !allowed.includes(key))) {
              return {text: 'Use the advertised Numen arguments. Submit one sequence at a time.', failed: true};
            }
            const details = tool.name === 'numen_do'
              ? {op: 'skill_submit', request_id: input.requestId ?? request, steps: prepareSkills(input.steps, this.cfg.blueprintDirectory)}
              : {op: 'skill_status', request_id: input.requestId};
            const wire = await this.call(details);
            const sequence = wire.result as Row | undefined;
            return sequence
              ? {text: JSON.stringify(sequence), ...(wire.pollSignals as TurnPollSignals | undefined), ...(['failed', 'rejected', 'unknown'].includes(String(sequence.status)) ? {failed: true as const} : {})}
              : {text: JSON.stringify({status: details.op==='skill_submit' && wire.error && wire.error !== 'body_request_failed' ? 'rejected' : 'unknown',
                  reason: wire.error ?? 'bridge_response_unavailable_query_numen_queue', request_id: details.request_id}), failed: true};
          } catch (error) {
            return {text: error instanceof Error ? error.message : 'Skill request rejected.', failed: true};
          }
        }
        if (verb==='command' || (verb==='adventure_action' && input.kind==='accept_quest' && typeof input.id==='string')) {
          const reason=this.recovery?.guard(verb==='command' ? input.line : '/mycli guild accept '+input.id);
          if (reason) return {failed:true,text:JSON.stringify({status:'rejected',terminal:true,
            reason,dispatch_skipped:true,retry_allowed:false,next_safe_command:'/mycli journal mine --json'})};
        }
        if (verb === 'move') {
          const column = input.column === true;
          const fields = column ? ['x','z','column','dimension'] : ['x','y','z'];
          const axes = column ? ['x','z'] : fields;
          if (Object.keys(input).some(k => !fields.includes(k)) ||
              axes.some(k => typeof input[k] !== 'number' || !Number.isFinite(input[k]) ||
                Math.abs(input[k]) > 30_000_000 || (column && !Number.isInteger(input[k]))) ||
              (column && (typeof input.dimension !== 'string' || input.dimension.length > 128 ||
                !/^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(input.dimension)))) {
            return {failed:true, text:JSON.stringify({request_id:request, status:'rejected', terminal:true,
              dispatch_skipped:true, retry_allowed:false, reason:'invalid_waypoint',
              text:'Use x,y,z or integer x,z with column:true and your exact current dimension. Never guess Y.'})};
          }
        }
        const explicitRequest = verb === 'backpack' || verb === 'container' || verb === 'trade';
        if (explicitRequest && ('requestId' in input) &&
            (typeof input.requestId !== 'string' || !/^[A-Za-z0-9_-]{8,48}$/.test(input.requestId))) {
          return {text: verb === 'backpack' ? 'Invalid original Minepacks request ID.' : verb === 'trade' ? 'Invalid original trade request ID.' : 'Invalid original container request ID.', failed: true};
        }
        const {requestId: explicitId, ...actionArgs} = input;
        const native = ['nourish', 'survey', 'container', 'trade'].includes(verb);
        const details = verb === 'status' || verb === 'catalogue' ? {op: verb}
          : verb === 'result' ? {op: 'result', request_id: input.requestId}
          : verb === 'reply' ? {op: 'social_reply', conversation_id: input.conversationId, text: input.text, mode: input.mode}
          : verb === 'dialogue_result' ? {op: 'social_result', conversation_id: input.conversationId}
          : {op: 'act', verb: native ? 'native' : verb, name: native ? verb : undefined, request_id: explicitRequest ? explicitId ?? request : request,
              args: verb === 'attack' ? {...input, target: 'hostile'} : explicitRequest ? actionArgs : input};
        const wire = await this.call(details);
        const result = wire.result as Row | undefined;
        if (!result) {
          return {failed: true, text: JSON.stringify({
            status: verb!=='result' && wire.error && wire.error !== 'body_request_failed' ? 'failed' : 'unknown', reason: wire.error ?? 'bridge_response_unavailable',
            request_id: details.request_id, conversationId: details.conversation_id, retry_allowed: false,
          })};
        }
        const failed = ['rejected', 'failed', 'unsupported', 'unknown', 'cancelled', 'expired', 'blocked_by_safety'].includes(String(result.status));
        // The poll signal can only cover a verified, fresh read. Keep the
        // original lookup and its IDs; don't claim arrival or schedule a retry.
        const shown = !failed && (wire.pollSignals as TurnPollSignals | undefined)?.repeatReadKey
            && verb === 'command' && typeof input.line === 'string' && input.line.startsWith('/mycli goto result ')
          ? {...result, nextCheck:'完成的是查询。服务器查不到原传送单，是否抵达仍未知。保留原编号，本轮不再轮询或重发传送。先做无关的小事，等新证据再核对。'}
          : result;
        return {text: JSON.stringify(shown), ...(wire.pollSignals as TurnPollSignals | undefined), ...(failed ? {failed: true as const} : {})};
      },
    }));
  }

  private call(input: Row, readback=false): Promise<Row> {
    const call = ++this.serial;
    const observer = readback || input.op === 'recovery_check' ? undefined : this.recovery;
    const conflict=observer?.conflict(input);
    if (conflict) return Promise.resolve({result:{request_id:input.request_id,status:'rejected',
      reason:'original_action_still_unverified',terminal:true,dispatch_skipped:true,retry_allowed:false,
      original_request_id:conflict,...observer!.blockedAdvice(conflict)}});
    observer?.submitted(input);
    return new Promise((resolve) => {
      const timer = setTimeout(() => settle({}), input.op === 'recovery_check' ? 1000 : 45000);
      const settle = (row: Row) => {
        clearTimeout(timer);
        if (!this.waiting.delete(call)) return;
        if (observer && observer === this.recovery) {
          try {
            row.pollSignals=observer.polls.receipt(input,row.result);
            // Failure to look up an original ID is not a rejection of the write.
            const lookup=input.op==='result' || input.op==='skill_status';
            observer.receipt(input,row.result ?? (!lookup && row.error && row.error!=='body_request_failed' ?
              {request_id:input.request_id,status:'rejected',terminal:true} : undefined));
            row.result=observer.vertical.receipt(input,row.result);
          } catch {
            // A projection failure must never lose the original receipt or re-submit.
            observer.interrupt();
          }
        }
        resolve(row);
      };
      this.waiting.set(call, settle);
      this.child?.stdin.write(JSON.stringify({id: call, ...input}) + '\n', (error) => {
        if (error) settle({});
      });
    });
  }
}

const numen: WorldDefinition<NumenConfig> = {
  id: 'numen',
  label: 'Numen',
  defaults: () => ({enabled: false, autonomyRecovery:false, python: '', bridgeConfig: '', blueprintDirectory: ''}),
  create: (ctx) => new NumenWorld(ctx.cfg, ctx.timezone),
  describe: {
    tools: describeTools(allTools, Object.fromEntries(allTools.map(tool => [tool.name, {zh: tool.description, en: tool.description}]))),
    events: [
      {type: 'numen.recovery', description: {zh:'只读的重复计划提醒。', en:'Advisory repeated-plan cue.'}},
      {type: 'numen.ready', description: {zh:'已接管指定身体。', en:'The assigned body is ready.'}},
      {type: 'numen.dialogue', description: {zh:'服务器送给本角色的点名或私密对话。', en:'An addressed conversation for this body.'}},
      {type: 'numen.chat', description: {zh:'附近的具名游戏聊天。', en:'Attributed nearby game chat.'}},
      {type: 'numen.voice', description: {zh:'附近玩家通过游戏语音说话。', en:'Nearby player speech via SVC.'}},
      {type: 'numen.skill_result', description: {zh:'技能序列终态。按原编号读取。', en:'Terminal skill sequence outcome. Read by its original ID.'}},
      {type: 'numen.event', description: {zh:'身体收到的游戏事件。', en:'A game event observed by the body.'}},
    ],
  },
};
export default numen;
