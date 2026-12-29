import { createServer } from 'node:http';
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  MinecraftAgentClient,
  MINECRAFT_CLIENT_DEFAULTS,
  MinecraftTaskWorker,
  buildFocusedWorkerFacts,
  createMinecraftTaskAgentTool,
  createMinecraftTaskVerifier,
  createResponsesTaskDecider,
  nullLogger,
  runMinecraftTask,
} from '../src/client/index.ts';
import { RequestLedger } from '../src/client/request-ledger.ts';
import type { EventEnvelope, World, WorldHost } from '../src/client/contracts.ts';
import { methodHarness } from './method-harness.ts';

async function createWorkerFixture(extraParts: Array<{ key: string; text: string }> = []) {
  const rig = methodHarness('1.21.1');
  const directory = await mkdtemp(join(tmpdir(), 'mc-focused-worker-'));
  const observedEvents: EventEnvelope[] = [];
  const world: World = {
    id: 'minecraft',
    tools: () => rig.world.tools(),
    requestFacts: () => {
      const facts = rig.world.requestFacts()!;
      return {
        ...facts,
        parts: [
          ...(facts.parts ?? []).filter(part => part.key !== 'lastTask'),
          { key: 'lastTask', text: 'Earlier unrelated task' },
          { key: 'messages', text: 'PlayerA: hello livestream chat noise!' },
          { key: 'socialRoster', text: 'Online players: PlayerA, PlayerB' },
          { key: 'hud', text: 'Scoreboard HUD banner 12345' },
          { key: 'animalOptions', text: 'Nearby sheep options' },
          ...extraParts,
        ],
      };
    },
    connectionReadiness: () => ({ ready: true, phase: 'ready' }),
    envPromptVars: () => ({}),
    async start(host: WorldHost) { Object.assign(rig.world, { host }); },
    async stop() {},
  };
  const cfg = { ...structuredClone(MINECRAFT_CLIENT_DEFAULTS), host: 'fixture.invalid', username: 'FocusedWorker' };
  const client = new MinecraftAgentClient({
    cfg,
    dataDir: directory,
    log: nullLogger(),
    eventObservers: [event => observedEvents.push(event)],
  }, world);
  await client.connect();
  return {
    rig,
    client,
    directory,
    observedEvents,
    close: async () => {
      rig.close();
      await client.disconnect();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

describe('Focused Super-Agent Ticket Worker', () => {
  it('keeps a zero-step finish unverified even after a fresh read or reconciliation', async () => {
    const { client, close } = await createWorkerFixture();
    try {
      const verify = createMinecraftTaskVerifier(client);
      const goal = 'Reach a position 100 blocks away';
      const result = await runMinecraftTask(client, goal, {
        verify, maxTurns: 1, doneChecks: [],
        decide: async () => ({ type: 'finish', summary: 'I arrived' }),
      });
      expect(result.status).toBe('reported');
      expect(result.steps).toHaveLength(0);
      expect(result.evidence).toBeUndefined();
      const facts = client.currentFacts();
      const input = { goal, before: facts, after: facts, steps: [] };
      const { signal } = new AbortController();
      expect(await verify({ ...input, trigger: 'reconcile' }, signal)).toBe(false);
      expect(await verify({ ...input, trigger: 'step' }, signal)).toBe(false);
      const blocked = await verify({ ...input, trigger: 'finish', steps: [
        { requestId: 'blocked-id', tool: 'mc_do', returned: true, failed: true, text: 'blocked' },
      ] }, signal);
      expect(blocked).toMatchObject({ verified: false });
      expect(blocked).not.toHaveProperty('reportOnly');
    } finally { await close(); }
  });

  it('strips social/chat/HUD noise from focused facts and preserves KV-cache prefix across native Responses tool turns', async () => {
    const { client, close } = await createWorkerFixture();
    const requests: Array<Record<string, unknown>> = [];
    const usages: Array<{ inputTokens?: number; outputTokens?: number; cachedTokens?: number }> = [];
    let callNum = 0;

    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
      requests.push(body);
      callNum++;

      // First call simulates transient Qwen4 malformed_tool_call -> must retry cleanly.
      if (callNum === 1) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          status: 'failed',
          error: { code: 'malformed_tool_call', message: 'Malformed Qwen4 tool call: text outside a parameter' },
        }));
        return;
      }
      if (callNum === 2) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          status: 'completed',
          usage: { input_tokens: 1200, output_tokens: 45, total_tokens: 1245, input_tokens_details: { cached_tokens: 0 } },
          output: [{
            type: 'function_call',
            call_id: 'fc_turn1',
            name: 'mc_do',
            arguments: JSON.stringify({ steps: [{ skill: 'control', yawDeg: 45, durationMs: 50 }] }),
          }],
        }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        status: 'completed',
        usage: { input_tokens: 1350, output_tokens: 35, total_tokens: 1385, input_tokens_details: { cached_tokens: 1180 } },
        output: [{
          type: 'function_call',
          call_id: 'fc_turn2',
          name: 'worker_finish',
          arguments: JSON.stringify({ summary: 'Rotated 45 degrees cleanly', note: 'aligned' }),
        }],
      }));
    });

    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;

    try {
      const focusedText = buildFocusedWorkerFacts(client.currentFacts());
      expect(focusedText).not.toContain('PlayerA: hello livestream chat noise');
      expect(focusedText).not.toContain('Online players: PlayerA');
      expect(focusedText).not.toContain('Scoreboard HUD banner');
      expect(focusedText).not.toContain('Nearby sheep options');
      expect(focusedText).not.toContain('Earlier unrelated task');

      const decide = createResponsesTaskDecider({
        url: `http://127.0.0.1:${port}/v1/responses`,
        model: 'qwen4-35b-a3b-nvfp4',
        reasoningEffort: 'low',
        maxOutputTokens: 3200,
        onUsage: usage => usages.push(usage),
      });

      const result = await runMinecraftTask(client, 'Rotate 45 degrees to align', {
        decide,
        verify: createMinecraftTaskVerifier(client),
        cooperative: true,
        role: 'builder',
        tools: ['mc_do', 'mc_observe', 'mc_bag', 'mc_blueprint', 'mc_memory', 'mc_tool_help'],
        context: 'anchor=[-698,73,404]',
        doneCriteria: 'yaw turned 45 degrees',
        maxTurns: 4,
      });

      expect(result.status).toBe('reported');
      expect(result.evidence).toBeUndefined();
      expect(requests).toHaveLength(3); // 1 transient retry + 2 turns
      const turn1Req = requests[1];
      const turn2Req = requests[2];
      expect(turn1Req.tool_choice).toBe('required');
      expect(turn1Req.parallel_tool_calls).toBe(false);
      expect(turn1Req.reasoning).toEqual({ effort: 'low' });
      const toolNames = (turn1Req.tools as Array<{ name: string }>).map(t => t.name);
      expect(toolNames).toEqual(expect.arrayContaining(['mc_do', 'worker_finish', 'worker_blocked']));
      // KV-cache prefix stability: instructions, tools, and input[0] are identical across turns!
      expect(turn2Req.instructions).toBe(turn1Req.instructions);
      expect(turn2Req.tools).toEqual(turn1Req.tools);
      const t1Input = turn1Req.input as Array<Record<string, unknown>>;
      const t2Input = turn2Req.input as Array<Record<string, unknown>>;
      expect(t2Input[0]).toEqual(t1Input[0]);
      expect(t2Input.some(item => item.type === 'function_call' && item.call_id === 'fc_turn1')).toBe(true);
      expect(t2Input.some(item => item.type === 'function_call_output' && item.call_id === 'fc_turn1')).toBe(true);
      expect(usages.at(-1)?.cachedTokens).toBe(1180);
    } finally {
      server.close();
      await close();
    }
  });

  it('gives 1 free argument self-correction turn, marks workerOwnedExecution, and avoids cooperative turn-closing crash', async () => {
    const { client, observedEvents, close } = await createWorkerFixture();
    try {
      // Simulate main persona opening a turn while cooperative worker runs concurrently.
      client.beginTurn();

      let stepIdx = 0;
      const result = await runMinecraftTask(client, 'Execute a small control step after correcting bad args', {
        cooperative: true,
        watchdogLimit: 2,
        tools: ['mc_do'],
        verify: createMinecraftTaskVerifier(client),
        decide: async () => {
          stepIdx++;
          if (stepIdx === 1) {
            // Invalid key -> argument rejection, should NOT trip watchdog on first mistake.
            return { type: 'call', tool: 'mc_do', args: { steps: [{ skill: 'control', keys: ['not-a-key'] }] } };
          }
          if (stepIdx === 2) {
            return { type: 'call', tool: 'mc_do', args: { steps: [{ skill: 'control', yawDeg: 30, durationMs: 50 }] } };
          }
          return { type: 'finish', summary: 'Recovered from arg error and rotated 30 degrees' };
        },
        maxTurns: 4,
      });

      expect(result.status).toBe('reported');
      expect(result.evidence).toBeUndefined();
      expect(result.steps).toHaveLength(2);
      expect(result.steps[0].failed).toBe(true);
      expect(result.steps[1].failed).toBe(false);
      const execId = result.steps[1].execution?.id;
      expect(execId).toBeTruthy();
      expect(client.isWorkerExecution('task', execId!)).toBe(true);
      const taskEvents = observedEvents.filter(e => e.execution?.id === execId);
      expect(taskEvents.length).toBeGreaterThan(0);
      expect(taskEvents.every(e => e.meta?.workerOwnedExecution === true)).toBe(true);
    } finally {
      await close();
    }
  });

  it('does not end a survey on a failed step within the original start radius', async () => {
    const { client, close } = await createWorkerFixture();
    try {
      vi.spyOn(client, 'call').mockResolvedValue({ failed:true, text:'route blocked',
        execution: { kind:'task', id:'original:17', phase:'blocked', terminal:true } } as never);
      let decisions = 0;
      const result = await runMinecraftTask(client, 'Survey a route near the start', {
        tools:['mc_do'], cooperative:true, verify:createMinecraftTaskVerifier(client),
        doneChecks:[{kind:'reach_position',at:[0,64,0],radius:2}], maxTurns:3,
        decide:async input => {
          if (++decisions === 1) return {type:'call',tool:'mc_do',args:{steps:[{skill:'goto',at:[9,64,8]}]}};
          expect(input.verificationFeedback).toContain('派单前');
          expect(JSON.stringify(input.conversation)).toContain('派单前');
          return {type:'finish',summary:'Survey completed'};
        },
      });
      expect(decisions).toBe(2);
      expect(result.status).toBe('reported');
      expect(result.summary).not.toContain('Survey completed');
      expect(result.report).toMatchObject({stepsSucceeded:0,stepsFailed:1,movedBlocks:0});
      expect(result.evidence?.observations).toMatchObject({initiallyMet:true});
    } finally { await close(); }
  });

  it('preserves the original position on resume, distinguishes crossing the threshold and handles mixed criteria', async () => {
    const { client, close } = await createWorkerFixture();
    try {
      await client.refreshFacts();
      const current = client.currentFacts()!;
      const verify=createMinecraftTaskVerifier(client);
      const start = structuredClone(current);
      Object.assign(start.observation!, {position:{x:20,y:64,z:0},inventory:[{name:'minecraft:stone',count:2}]});
      const arrived = structuredClone(current);
      Object.assign(arrived.observation!, {position:{x:0.5,y:64,z:0.4},inventory:[{name:'stone',count:2}]});
      const place = {kind:'reach_position' as const,at:[0,64,0] as [number,number,number],radius:2};
      const stock = {kind:'inventory_at_least' as const,item:'stone',count:2};
      const test = async (before: typeof current, checks: Array<typeof place|typeof stock>) => verify(
        {goal:'Verify progress',trigger:'reconcile',before,after:arrived,steps:[],doneChecks:checks},new AbortController().signal);
      expect(await test(start,[stock])).toMatchObject({verified:true,evidence:{initiallyMet:true}});
      expect(await test(arrived,[stock,place])).toMatchObject({verified:true,evidence:{initiallyMet:true}});
      expect(await test(start,[stock,place])).toMatchObject({verified:true});
      expect(await test(start,[stock,place])).not.toHaveProperty('evidence.initiallyMet');
      const result = await runMinecraftTask(client, 'Arrive', {
        tools:['mc_do'],doneChecks:[place],initialState:{before:start},verify,maxTurns:1,
        decide: async () => ({type:'finish',summary:'there'}),
      });
      expect(result.status).toBe('completed');
    } finally { await close(); }
  });

  it('needs native read-back before certifying a historically complete project when mc_check is advertised', async () => {
    const { client, close } = await createWorkerFixture();
    try {
      await client.refreshFacts();
      const current=client.currentFacts();
      let verified:boolean|null=null;
      let storedComplete=true;
      const call=vi.spyOn(client,'call').mockImplementation(async (name) => name==='mc_blueprint'
        ? {text:'stored',data:{blueprintProgress:[{key:'home',cursor:4,total:4,completed:storedComplete,percent:storedComplete ? 100 : 99}]}}
        : {text:'read back',data:{verified,verdicts:[verified===true?'ok':'unknown']}});
      const verify=createMinecraftTaskVerifier(client);
      const test=async () => verify({goal:'complete',before:current,after:current,steps:[],
        doneChecks:[{kind:'blueprint_complete',key:'home'}]},new AbortController().signal);
      expect(await test()).toMatchObject({verified:false});
      expect(call.mock.calls.at(-1)?.slice(0,2)).toEqual(['mc_check',{checks:[{blueprint:'home'}]}]);
      verified=false;
      expect(await test()).toMatchObject({verified:false});
      verified=true;
      expect(await test()).toMatchObject({verified:true});
      storedComplete=false; // legacy cursor-only binding now holds back completion
      expect(await test()).toMatchObject({verified:true});
      verified=null;
      expect(await test()).toMatchObject({verified:false});
    } finally { await close(); }
  });

  it('enforces structured doneChecks mechanically and rejects premature worker_finish claims with exact shortfall feedback', async () => {
    const { rig, client, close } = await createWorkerFixture();
    try {
      const seenFeedback: string[] = [];
      let turn = 0;
      const result = await runMinecraftTask(client, 'Collect 10 cobblestone', {
        cooperative: true,
        tools: ['mc_do'],
        doneChecks: [{ kind: 'inventory_at_least', item: 'cobblestone', count: 10 }],
        verify: createMinecraftTaskVerifier(client),
        decide: async (input) => {
          turn++;
          if (input.verificationFeedback) seenFeedback.push(input.verificationFeedback);
          if (turn === 1) {
            // Premature hallucinated claim when inventory has 0 cobblestone -> must be rejected!
            return { type: 'finish', summary: 'Done collecting 10 cobblestone!' };
          }
          // Now simulate acquiring 10 cobblestone in inventory and executing a step.
          const stack = { name: 'cobblestone', type: 4, count: 10, metadata: 0 };
          rig.bot.inventory.slots[36] = stack;
          rig.bot.inventory.items = () => [stack];
          return { type: 'call', tool: 'mc_do', args: { steps: [{ skill: 'control', yawDeg: 5, durationMs: 50 }] } };
        },
        maxTurns: 4,
      });

      expect(seenFeedback.length).toBe(1);
      expect(seenFeedback[0]).toContain('cobblestone');
      expect(seenFeedback[0]).toContain('0/10');
      expect(result.status).toBe('completed');
      expect(result.evidence?.observations).toMatchObject({ verifiedBy: 'done_checks' });
    } finally {
      await close();
    }
  });

  it('supports soft pause -> resume across turn windows & body runs without losing ticket state', async () => {
    const { client, close } = await createWorkerFixture();
    try {
      let decideCount = 0;
      let resumeSawPriorHistory = false;
      const worker = new MinecraftTaskWorker(client, {
        cooperative: true,
        windowed: true,
        maxTurns: 1,
        tools: ['mc_do'],
        verify: createMinecraftTaskVerifier(client),
        decide: async (input) => {
          decideCount++;
          if (decideCount === 1) {
            return {
              type: 'call',
              tool: 'mc_do',
              args: { steps: [{ skill: 'control', yawDeg: 20, durationMs: 50 }] },
              note: 'step 1 done at anchor [-698,73,404]',
            };
          }
          resumeSawPriorHistory = (input.conversation?.length ?? 0) >= 3
            && input.scratchpad?.includes('anchor [-698,73,404]') === true;
          return { type: 'finish', summary: 'Completed in window 2' };
        },
      });

      const tool = createMinecraftTaskAgentTool(worker, {
        name: 'mc_worker',
        currentRun: () => client.journal.run,
      });
      const run = client.journal.run;

      // Window 1 (maxTurns: 1) runs 1 step then parks cleanly in waiting_window.
      const started = await tool.handler({
        action: 'start',
        id: 'ticket-window-1',
        role: 'builder',
        goal: 'Multi-window castle build',
      }, { role: 'main', log: nullLogger() });
      expect((started as { failed?: boolean }).failed).not.toBe(true);
      const settled1 = await worker.settled('ticket-window-1', run);
      expect(settled1.status).toBe('waiting_window');
      expect(settled1.steps).toHaveLength(1);

      const listed = worker.listTickets(5);
      expect(listed[0]).toMatchObject({ id: 'ticket-window-1', status: 'waiting_window', resumable: true, role: 'builder' });

      // Resume continues from persisted conversation + scratchpad and finishes cleanly.
      const resumed = await tool.handler({
        action: 'resume',
        id: 'ticket-window-1',
        instruction: 'Continue finishing the layer',
      }, { role: 'main', log: nullLogger() });
      expect((resumed as { failed?: boolean }).failed).not.toBe(true);
      const settled2 = await worker.settled('ticket-window-1', run);
      expect(settled2.status).toBe('reported');
      expect(resumeSawPriorHistory).toBe(true);
    } finally {
      await close();
    }
  });

  it('prunes old settled request ledger entries while preserving pending and recent entries', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mc-req-prune-'));
    try {
      const ledger = new RequestLedger({
        dataDir: dir,
        scope: 'test-scope',
        saveBlobs: () => [],
      } as never);
      const reqDir = join(dir, 'requests');
      const oldMs = Date.now() - 72 * 3600_000;
      const oldDate = new Date(oldMs);

      const oldSettled = join(reqDir, 'old-settled.json');
      const oldPending = join(reqDir, 'old-pending.json');
      const freshSettled = join(reqDir, 'fresh-settled.json');
      await writeFile(oldSettled, JSON.stringify({ requestId: 'r1', signature: 's1', phase: 'returned' }));
      await writeFile(oldPending, JSON.stringify({ requestId: 'r2', signature: 's2', phase: 'pending' }));
      await writeFile(freshSettled, JSON.stringify({ requestId: 'r3', signature: 's3', phase: 'returned' }));
      await utimes(oldSettled, oldDate, oldDate);
      await utimes(oldPending, oldDate, oldDate);

      const stats = ledger.prune({ maxFiles: 1, maxAgeMs: 24 * 3600_000 });
      expect(stats.deleted).toBe(1);
      // Old pending + fresh settled must survive!
      const fs = await import('node:fs');
      expect(fs.existsSync(oldSettled)).toBe(false);
      expect(fs.existsSync(oldPending)).toBe(true);
      expect(fs.existsSync(freshSettled)).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('compacts nativeTools schemas (stripping x-agent-mc-skill-contracts bloat) and excludes mc_policy from gatherer role', async () => {
    const { client, close } = await createWorkerFixture();
    try {
      const selection = client.tools();
      const base = selection.find(t => t.name === 'mc_observe')!;
      vi.spyOn(client, 'tools').mockReturnValue([...selection, ...['mc_companions','mc_maids'].map(name=>({...base,name}))]);
      let seenTools: readonly { name: string; parameters: unknown }[] = [];
      const result = await runMinecraftTask(client, 'Gather 4 logs', {
        role: 'gatherer',
        cooperative: true,
        decide: async (input) => {
          seenTools = input.nativeTools ?? [];
          return { type: 'finish', summary: 'Checked tool budget' };
        },
      });
      expect(result.status).toBe('reported');
      const names = seenTools.map(t => t.name);
      expect(names).toContain('mc_do');
      expect(names).toContain('mc_observe');
      expect(names).not.toContain('mc_policy');
      expect(names).toContain('mc_companions');
      expect(names).not.toContain('mc_maids');
      const mcDo = seenTools.find(t => t.name === 'mc_do')!;
      const serialized = JSON.stringify(mcDo.parameters);
      expect(serialized).not.toContain('x-agent-mc-skill-contracts');
      expect(serialized.length).toBeLessThan(15_000);
    } finally {
      await close();
    }
  });

  it('resolves non-mc toolPrefix (e.g. Qiandengji mymc_*) when allowlist uses mc_* or prefixed names', async () => {
    const { client, close } = await createWorkerFixture();
    try {
      const origTools = client.tools();
      const mymcTools = [
        ...origTools.map(t => ({ ...t, name: t.name.replace(/^mc_/u, 'mymc_') })),
        { name: 'mymc_query', description: 'Qiandengji query', parameters: { type: 'object', properties: {} } },
      ];
      const mymcPort = new Proxy(client, {
        get(target, prop, receiver) {
          if (prop === 'toolPrefix') return 'mymc';
          if (prop === 'tools') return () => mymcTools;
          const v = Reflect.get(target, prop, receiver);
          return typeof v === 'function' ? v.bind(target) : v;
        },
      });
      let seenNames: string[] = [];
      const result = await runMinecraftTask(mymcPort, 'Explore Qiandengji', {
        role: 'explorer',
        cooperative: true,
        tools: ['mc_do', 'mc_observe', 'mc_bag', 'mymc_query'],
        decide: async (input) => {
          seenNames = (input.nativeTools ?? []).map(t => t.name);
          return { type: 'finish', summary: 'Checked mymc tools' };
        },
      });
      expect(result.status).toBe('reported');
      expect(seenNames).toContain('mymc_do');
      expect(seenNames).toContain('mymc_observe');
      expect(seenNames).toContain('mymc_bag');
      expect(seenNames).toContain('mymc_query');
    } finally {
      await close();
    }
  });
});

it('returns immediately on subscribed waits and delivers one terminal result without shortcutting another reader', async () => {
  const { client, close } = await createWorkerFixture();
  let finish!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  const run = client.journal.run, id = 'owned-wait';
  const settled = vi.fn();
  const worker = new MinecraftTaskWorker(client, { tools: ['mc_do'], verify: createMinecraftTaskVerifier(client),
    decide: async () => { await gate; return { type: 'finish', summary: 'reported' }; } });
  const owner = createMinecraftTaskAgentTool(worker, { currentRun: () => run, onSettled: settled });
  const reader = createMinecraftTaskAgentTool(worker, { currentRun: () => run });
  const ctx = { role: 'main', log: nullLogger() };
  const wait = { action: 'wait', id, run, waitMs: 30000 };
  try {
    await owner.handler({ action: 'start', goal: 'explore', id }, ctx);
    const otherRole = owner.handler(wait, { ...ctx, role: 'observer' });
    const otherTool = reader.handler(wait, ctx);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 1500);
    try {
      const pending = await owner.handler(wait, { ...ctx, signal: controller.signal });
      expect(pending).toMatchObject({ data: { status: 'running', id, run }, text: expect.stringContaining('Do not poll') });
      expect(await owner.handler(wait, { ...ctx, signal: controller.signal })).toMatchObject({
        feedback: { redundantPoll: true, terminalNoRetry: true, code: 'worker_status_unchanged' },
      });
    } finally { clearTimeout(timeout); }
    expect(await owner.handler({ ...wait, waitMs: 30001 }, ctx)).toMatchObject({ failed: true });
    expect(await owner.handler({ ...wait, run: 'wrong-run' }, ctx)).toMatchObject({ failed: true });
    expect(settled).not.toHaveBeenCalled();
    finish();
    const outcome = await worker.settled(id, run);
    for (const result of await Promise.all([otherTool, otherRole, owner.handler(wait, ctx)])) {
      expect(result).toMatchObject({ data: { id, run, result: outcome } });
    }
    expect(settled).toHaveBeenCalledTimes(1);
    expect(settled).toHaveBeenCalledWith(id, outcome);
  } finally {
    finish();
    await close();
  }
});

it('marks only unchanged same-subscription reads, preserving new progress and terminal status',async()=>{
  const { client, close } = await createWorkerFixture();
  let finish!:()=>void;
  const gate=new Promise<void>(ok=>{finish=ok;});
  const run=client.journal.run, id='pending-test';
  const settled=vi.fn();
  const worker=new MinecraftTaskWorker(client,{tools:['mc_do'],verify:createMinecraftTaskVerifier(client),
    decide:async()=>{await gate;return {type:'finish',summary:'reported'};}});
  const tool=createMinecraftTaskAgentTool(worker,{currentRun:()=>run,onSettled:settled});
  const other=createMinecraftTaskAgentTool(worker,{currentRun:()=>run});
  const read=async (otherRole='main')=>await tool.handler({action:'status',id},{role:otherRole,log:nullLogger()}) as any;
  try{
    await tool.handler({action:'start',goal:'explore',id},{role:'main',log:nullLogger()});
    const first=await read();
    expect(first.data.status).toBe('running');expect(first.feedback).toBeUndefined();
    const unchanged=await read();
    expect(unchanged.data).toEqual(first.data);
    expect(unchanged.feedback).toMatchObject({outcomeKind:'ok_reused',redundantPoll:true,terminalNoRetry:true});
    expect((await read('review')).feedback).toBeUndefined();
    expect((await other.handler({action:'status',id},{role:'main',log:nullLogger()}) as any).feedback).toBeUndefined();
    await tool.handler({action:'steer',id,instruction:'inspect once'},{role:'main',log:nullLogger()});
    expect((await read()).feedback).toBeUndefined();
    const conflict=await tool.handler({action:'resume',id},{role:'main',log:nullLogger()});
    expect(conflict).toMatchObject({failed:true,feedback:{outcomeKind:'fail_busy',code:'worker_busy',terminalNoRetry:true}});
    finish();
    await worker.settled(id,run);
    expect((await read()).feedback).toBeUndefined();
    expect((await read()).data.status).not.toBe('running');
    expect(settled).toHaveBeenCalledTimes(1);
  }finally{finish(); await worker.settled(id,run).catch(()=>undefined);await close();}
});

it('classifies stale body runs and missing persisted tickets without starting a replacement goal',async()=>{
  const {client, close}=await createWorkerFixture();
  const decide=vi.fn(async()=>({type:'finish' as const,summary:'reported'}));
  const worker=new MinecraftTaskWorker(client,{tools:['mc_do'], verify:createMinecraftTaskVerifier(client),decide});
  const run=client.journal.run;
  const tool=createMinecraftTaskAgentTool(worker,{currentRun:()=>run});
  try {
    for(const action of ['resume','status','cancel']){
      for(const bodyRun of [run,run+'-stale']){
        const receipt=await tool.handler({action,id:'missing-private',run:bodyRun},{role:'main',log:nullLogger()});
        expect(JSON.stringify(receipt)).not.toContain('missing-private');
        expect(receipt).toMatchObject({failed:true,feedback:{outcomeKind:'fail_precondition',code:'worker_ticket_unavailable',terminalNoRetry:true}});
      }
    }
    expect(decide).not.toHaveBeenCalled();
    expect(worker.activeTask()).toBeFalsy();
  } finally {await close();}
});

it('replaces the initial supply shortage in the decision conversation without replaying it on unchanged turns',async()=>{
  const {client,close}=await createWorkerFixture();
  const read=client.currentFacts.bind(client);
  let stock='torch 1/4 缺3';
  const spy=vi.spyOn(client,'currentFacts').mockImplementation(()=>{
    const f=read();
    return {...f,parts:[{key:'goalMaterials',text:stock},...f.parts??[]]};
  });
  const turns:string[]=[];
  try {
    await runMinecraftTask(client,'Check supplies before building',{
      cooperative:true,tools:['mc_bag'],maxTurns:3,decide:async input=>{
        turns.push(JSON.stringify(input.conversation));
        if(turns.length===3) return {type:'finish',summary:'checked'};
        stock='torch 16/4 已够';
        return {type:'call',tool:'mc_bag',args:{}};
      },
    });
    expect(turns).toHaveLength(3);
    expect(turns[0]).toContain('torch 1/4');
    expect(turns[1]).toContain('torch 16/4');
    expect(turns[2].split('torch 16/4')).toHaveLength(2);
  } finally {spy.mockRestore();await close();}
});

it('compacts only repeated long terminal status text for the subscribing owner while keeping full original data',async()=>{
  const id='scouting-trip',run='one', role='operator', ctx={role,log:nullLogger()};
  const start={action:'start',goal:'inspect',id}, read={action:'status',id,run};
  const active={id,run,status:'running',result:null};
  const blocked={id,run,status:'blocked',result:{id,run,status:'blocked',summary:'A wall blocks the target',
      steps:Array.from({length:18},(_,i)=>({tool:'look',requestId:'query-'+i,execution:{terminal:true,phase:'blocked',kind:'observation'}}))}};
  let current:any=null;
  const worker={activeTask:()=>current===active?current:null,status:()=>structuredClone(current),
    start:()=>current=active,resume:()=>current=active,settled:async()=>blocked.result,
    wait:async()=>structuredClone(current),get activityRevision(){return 1;}} as unknown as MinecraftTaskWorker;
  const owner=createMinecraftTaskAgentTool(worker,{currentRun:()=>run,onSettled:()=>{}});
  const reader=createMinecraftTaskAgentTool(worker,{currentRun:()=>run});
  const invoke=async(tool=owner,who=role,action='status')=>await tool.handler({...read,action},{...ctx,role:who}) as any;
  const clock=vi.spyOn(Date,'now').mockReturnValue(50000);
  try{
    await owner.handler(start,ctx);
    current=blocked;
    const first=await invoke(), repeated=await invoke();
    expect(JSON.parse(first.text)).toEqual(blocked);
    expect(repeated.data).toEqual(blocked);
    expect(JSON.parse(repeated.text)).toMatchObject({id,run,status:'blocked',unchanged:true,
      summary:blocked.result.summary,lastRequestId:'query-17'});
    expect(repeated.text.length).toBeLessThan(first.text.length/2);
    const moved = await owner.handler(read,{...ctx,turnId:'different'}) as any;
    expect(JSON.parse(moved.text)).toEqual(blocked);
    expect(JSON.parse((await invoke(reader)).text)).toEqual(blocked);
    expect(JSON.parse((await invoke(owner,'someone-else')).text)).toEqual(blocked);
    expect(JSON.parse((await invoke(owner,role,'wait')).text)).toEqual(blocked);
    // A changed execution id with the same length must be returned immediately.
    blocked.result.steps[0]!.requestId='other-0';
    expect(JSON.parse((await invoke()).text)).toEqual(blocked);
    clock.mockReturnValue(59000);
    expect(JSON.parse((await invoke()).text).unchanged).toBe(true);
    clock.mockReturnValue(60000);
    expect(JSON.parse((await invoke()).text)).toEqual(blocked);
    await owner.handler({...read,action:'resume'},ctx);
    current=blocked;
    expect(JSON.parse((await invoke()).text)).toEqual(blocked);
    await owner.handler({...read,action:'resume'},ctx);
    current=blocked;
    expect(JSON.parse((await invoke(owner,role,'wait')).text)).toEqual(blocked);
    expect(JSON.parse((await invoke()).text).unchanged).toBe(true);
    expect(JSON.parse((await invoke(owner,role,'wait')).text)).toEqual(blocked);
  }finally{clock.mockRestore();}
});
